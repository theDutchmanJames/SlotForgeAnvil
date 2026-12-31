// Light fix (Anvil 2.0): cleans up a model's faults without moving the surface
// you see. As Anvil 1: broken and doubled triangles, surfaces that only touch,
// specks, small holes. New: hairline cracks stitched (corners and T-junctions),
// near-duplicate corners (slivers) merged, inside-out parts told by the winding
// number instead of sample rays, and a size for each fix.
//
// params (each optional): clean, slivers, stitch, winding, untangle, specks,
// holes (on/off); stitchWidth, speckSize, holeSize (mm).
#include <algorithm>
#include <cmath>
#include <unordered_map>
#include <unordered_set>

#include "holefill.h"
#include "mesh.h"
#include "repair.h"
#include "steps.h"
#include "stopjob.h"
#include "winding.h"

namespace anvil {

namespace {

using V3 = std::array<double, 3>;

// A grid of buckets for finding corners near each other.
struct Buckets {
  double cell;
  std::unordered_map<uint64_t, std::vector<uint32_t>> map;
  static uint64_t key(int64_t i, int64_t j, int64_t k) { return (uint64_t(i & 0x1FFFFF) << 42) | (uint64_t(j & 0x1FFFFF) << 21) | uint64_t(k & 0x1FFFFF); }
  int64_t at(double x) const { return (int64_t)std::floor(x / cell); }
  void add(uint32_t id, const V3& p) { map[key(at(p[0]), at(p[1]), at(p[2]))].push_back(id); }
  template <typename F>
  void near(const V3& p, F&& f) const {
    const int64_t i = at(p[0]), j = at(p[1]), k = at(p[2]);
    for (int64_t a = i - 1; a <= i + 1; ++a)
      for (int64_t b = j - 1; b <= j + 1; ++b)
        for (int64_t c = k - 1; c <= k + 1; ++c) {
          auto it = map.find(key(a, b, c));
          if (it != map.end())
            for (uint32_t id : it->second) f(id);
        }
  }
};

V3 at(const std::vector<float>& pos, uint32_t v) { return {pos[size_t(v) * 3], pos[size_t(v) * 3 + 1], pos[size_t(v) * 3 + 2]}; }
double dist(const V3& a, const V3& b) { return std::sqrt((a[0] - b[0]) * (a[0] - b[0]) + (a[1] - b[1]) * (a[1] - b[1]) + (a[2] - b[2]) * (a[2] - b[2])); }

// Corners within tol of each other become one (the lowest numbered keeps its
// place). only: when given, just those corners take part. Returns how many merged.
int mergeNear(std::vector<float>& pos, std::vector<uint32_t>& idx, double tol, const std::vector<uint8_t>* only) {
  const size_t V = pos.size() / 3;
  Buckets g{tol, {}};
  for (uint32_t v = 0; v < V; ++v)
    if (!only || (*only)[v]) g.add(v, at(pos, v));
  // Corners already joined by an edge stay apart (merging them would fold a triangle away).
  std::unordered_set<uint64_t> edge;
  for (size_t f = 0; f < idx.size(); f += 3)
    for (int k = 0; k < 3; ++k) {
      const uint32_t a = idx[f + k], b = idx[f + (k + 1) % 3];
      edge.insert(a < b ? (uint64_t(a) << 32 | b) : (uint64_t(b) << 32 | a));
    }
  std::vector<uint32_t> root(V);
  for (uint32_t v = 0; v < V; ++v) root[v] = v;
  const auto find = [&](uint32_t v) {
    while (root[v] != v) v = root[v] = root[root[v]];
    return v;
  };
  int merged = 0;
  for (uint32_t v = 0; v < V; ++v) {
    if (only && !(*only)[v]) continue;
    const V3 p = at(pos, v);
    g.near(p, [&](uint32_t w) {
      if (w <= v || dist(p, at(pos, w)) > tol) return;
      if (edge.count(v < w ? (uint64_t(v) << 32 | w) : (uint64_t(w) << 32 | v))) return;
      const uint32_t a = find(v), b = find(w);
      if (a == b) return;
      root[std::max(a, b)] = std::min(a, b);
      merged++;
    });
  }
  if (merged)
    for (uint32_t& v : idx) v = find(v);
  return merged;
}

// Slivers: an edge shorter than tol shrinks to a point (a needle triangle
// goes), but only where that cannot fold or cancel anything: the two corners'
// other neighbours may only meet at the triangles on that edge (as Reduce checks).
int collapseShortEdges(std::vector<float>& pos, std::vector<uint32_t>& idx, double tol) {
  const size_t V = pos.size() / 3;
  std::vector<std::vector<uint32_t>> vf(V);
  for (size_t f = 0; f < idx.size() / 3; ++f)
    for (int k = 0; k < 3; ++k) vf[idx[f * 3 + k]].push_back((uint32_t)f);
  std::vector<uint8_t> dead(idx.size() / 3), touched(V);
  std::vector<uint32_t> root(V);
  for (uint32_t v = 0; v < V; ++v) root[v] = v;
  const auto ring = [&](uint32_t v) {
    std::unordered_set<uint32_t> r;
    for (uint32_t f : vf[v])
      if (!dead[f])
        for (int k = 0; k < 3; ++k) r.insert(idx[size_t(f) * 3 + k]);
    r.erase(v);
    return r;
  };
  int collapsed = 0;
  for (size_t f = 0; f < idx.size() / 3; ++f) {
    if (dead[f]) continue;
    for (int k = 0; k < 3; ++k) {
      const uint32_t a = idx[f * 3 + k], b = idx[f * 3 + (k + 1) % 3];
      if (a == b || touched[a] || touched[b] || dist(at(pos, a), at(pos, b)) > tol) continue;
      std::vector<uint32_t> shared;
      for (uint32_t g : vf[a])
        if (!dead[g] && (idx[size_t(g) * 3] == b || idx[size_t(g) * 3 + 1] == b || idx[size_t(g) * 3 + 2] == b)) shared.push_back(g);
      if (shared.empty() || shared.size() > 2) continue;
      const auto ra = ring(a), rb = ring(b);
      size_t common = 0;
      for (uint32_t v : ra) common += rb.count(v);
      if (common != shared.size()) continue;
      // Merge b into a, at a's place (the shape does not move by more than tol).
      for (uint32_t g : shared) dead[g] = 1;
      for (uint32_t g : vf[b]) {
        if (dead[g]) continue;
        for (int c = 0; c < 3; ++c)
          if (idx[size_t(g) * 3 + c] == b) idx[size_t(g) * 3 + c] = a;
        vf[a].push_back(g);
      }
      touched[a] = touched[b] = 1;
      collapsed++;
      break;
    }
  }
  if (collapsed) {
    std::vector<uint32_t> keep;
    for (size_t f = 0; f < idx.size() / 3; ++f)
      if (!dead[f]) keep.insert(keep.end(), idx.begin() + f * 3, idx.begin() + f * 3 + 3);
    idx = std::move(keep);
  }
  return collapsed;
}

// T-junctions: an open corner lying on another open edge (within tol, not at
// its ends) splits that edge's triangle there, so the two sides can meet.
int splitTJunctions(std::vector<float>& pos, std::vector<uint32_t>& idx, double tol) {
  int split = 0;
  for (int pass = 0; pass < 4; ++pass) {
    stopPoint();
    const auto twins = pairEdges(idx, pos.size() / 3, &pos).twins;
    std::vector<uint32_t> openCorners;
    std::vector<uint8_t> isOpen(pos.size() / 3);
    Buckets edges{std::max(tol * 4, 1e-6), {}};
    std::vector<size_t> openEdges;
    for (size_t e = 0; e < idx.size(); ++e) {
      if (twins[e] >= 0) continue;
      openEdges.push_back(e);
      const uint32_t a = idx[e], b = idx[nextEdge((int)e)];
      isOpen[a] = isOpen[b] = 1;
    }
    // Each open edge in the buckets its length crosses.
    for (size_t i = 0; i < openEdges.size(); ++i) {
      const size_t e = openEdges[i];
      const V3 a = at(pos, idx[e]), b = at(pos, idx[nextEdge((int)e)]);
      const double L = dist(a, b);
      const int steps = std::max(1, (int)std::ceil(L / edges.cell));
      std::unordered_set<uint64_t> seen;
      for (int s = 0; s <= steps; ++s) {
        const double t = (double)s / steps;
        const V3 p = {a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t};
        const uint64_t k = Buckets::key(edges.at(p[0]), edges.at(p[1]), edges.at(p[2]));
        if (seen.insert(k).second) edges.map[k].push_back((uint32_t)i);
      }
    }
    std::vector<uint8_t> faceUsed(idx.size() / 3);
    std::vector<uint32_t> add;
    int now = 0;
    for (uint32_t v = 0; v < pos.size() / 3; ++v) {
      if (!isOpen[v]) continue;
      const V3 p = at(pos, v);
      int bestEdge = -1;
      double bestT = 0, bestD = tol;
      edges.near(p, [&](uint32_t i) {
        const size_t e = openEdges[i];
        const uint32_t ia = idx[e], ib = idx[nextEdge((int)e)];
        if (ia == v || ib == v || faceUsed[e / 3]) return;
        // (the edge's own triangle holding v: splitting it there makes two empty triangles)
        if (idx[(e / 3) * 3] == v || idx[(e / 3) * 3 + 1] == v || idx[(e / 3) * 3 + 2] == v) return;
        const V3 a = at(pos, ia), b = at(pos, ib);
        const V3 d = {b[0] - a[0], b[1] - a[1], b[2] - a[2]};
        const double dd = d[0] * d[0] + d[1] * d[1] + d[2] * d[2];
        if (!(dd > 0)) return;
        const double t = ((p[0] - a[0]) * d[0] + (p[1] - a[1]) * d[1] + (p[2] - a[2]) * d[2]) / dd;
        if (t < 0.02 || t > 0.98) return;
        const double dl = dist(p, {a[0] + d[0] * t, a[1] + d[1] * t, a[2] + d[2] * t});
        if (dl < bestD) bestD = dl, bestEdge = (int)e, bestT = t;
      });
      if (bestEdge < 0) continue;
      const size_t f = size_t(bestEdge) / 3;
      const int k = bestEdge % 3;
      const uint32_t a = idx[f * 3 + k], b = idx[f * 3 + (k + 1) % 3], c = idx[f * 3 + (k + 2) % 3];
      // (a, b, c) becomes (a, v, c) and (v, b, c).
      idx[f * 3] = a, idx[f * 3 + 1] = v, idx[f * 3 + 2] = c;
      add.insert(add.end(), {v, b, c});
      faceUsed[f] = 1;
      now++;
    }
    idx.insert(idx.end(), add.begin(), add.end());
    split += now;
    if (!now) break;
  }
  return split;
}

// Does this open part face the wrong way? Just in front of a correctly facing
// surface the winding number is lower than just behind it.
bool insideOutByWinding(const std::vector<float>& pos, const std::vector<uint32_t>& idx, const std::vector<uint32_t>& faces, const WindingNumber& wind, double eps) {
  int right = 0, wrong = 0;
  for (uint32_t f : sampleFaces(faces, 96)) {
    const FaceFrame fr = faceFrame(pos, idx, f);
    if (!fr.hasNormal) continue;
    const V3& c = fr.centre;
    const V3& n = fr.normal;
    const double front = wind.at({c[0] + n[0] * eps, c[1] + n[1] * eps, c[2] + n[2] * eps});
    const double back = wind.at({c[0] - n[0] * eps, c[1] - n[1] * eps, c[2] - n[2] * eps});
    if (std::fabs(front - back) < 0.05) continue;  // no telling here
    if (back > front) right++;
    else wrong++;
  }
  return wrong > right;
}

}  // namespace

StepOut applyLightFix(const Mesh& mesh, const nlohmann::json& params, const Tape&) {
  // (Remove needle triangles and Stitch are new in Anvil 2.0: a Light fix step from Anvil 1
  // has neither, and replays without them, so its triangles come out as they did)
  const auto on = [&](const char* k) {
    if (!params.is_object() || !params.contains(k) || params[k].is_null()) return std::string(k) != "slivers" && std::string(k) != "stitch";
    return params[k].is_boolean() ? params[k].get<bool>() : true;
  };
  const auto size = [&](const char* k, double dflt) {
    if (!params.is_object() || !params.contains(k) || params[k].is_null()) return dflt;
    return params[k].is_number() ? params[k].get<double>() : NAN;
  };
  std::vector<float> pos = mesh.pos;
  std::vector<uint32_t> idx = mesh.idx;
  const double diag = diagonal(pos);
  const double stitchWidth = size("stitchWidth", 0.02), speckSize = size("speckSize", diag * kSpeck), holeSize = size("holeSize", diag * kSmallHole);
  if (!(stitchWidth >= 0) || !(speckSize >= 0) || !(holeSize >= 0)) throw StepError("This step's settings are damaged.");
  int collapsed = 0, doubled = 0, flipped = 0, split = 0, specks = 0, holes = 0, welded = 0, stitched = 0;
  const auto clean = [&]() {
    Cleaned c = cleanFaces(idx);
    idx = std::move(c.idx);
    collapsed += c.collapsed;
    doubled += c.doubled;
  };
  if (on("clean")) clean();
  // Slivers: needle triangles, two corners a hair apart along an edge.
  if (on("slivers")) {
    welded = collapseShortEdges(pos, idx, std::max(stitchWidth * 0.05, diag * 1e-6));
    if (welded) clean();
  }
  // Cracks: open corners across a hairline gap become one; a corner on the
  // other side's edge splits it first, so the two sides meet.
  if (on("stitch") && stitchWidth > 0) {
    stitched += splitTJunctions(pos, idx, stitchWidth);
    const auto twins = pairEdges(idx, pos.size() / 3, &pos).twins;
    std::vector<uint8_t> open(pos.size() / 3);
    for (size_t e = 0; e < idx.size(); ++e)
      if (twins[e] < 0) open[idx[e]] = open[idx[nextEdge((int)e)]] = 1;
    stitched += mergeNear(pos, idx, stitchWidth, &open);
    clean();
  }
  stopPoint();
  if (on("winding")) {
    const auto twins = pairEdges(idx, pos.size() / 3, &pos).twins;
    Flips fl = consistentFlips(idx, twins);
    idx = applyFlips(idx, fl.flip);
    flipped += fl.changed;
    // Whole parts facing inwards: closed ones by their volume, open ones by the winding number.
    const auto t2 = pairEdges(idx, pos.size() / 3, &pos).twins;
    std::vector<int32_t> part;
    const auto parts = partList(pos, idx, t2, part);
    std::vector<std::vector<uint32_t>> byPart(parts.size());
    for (size_t f = 0; f < part.size(); ++f) byPart[part[f]].push_back((uint32_t)f);
    const WindingNumber wind(pos, idx);
    std::vector<uint8_t> flipPart(idx.size() / 3);
    bool any = false;
    for (const PartInfo& p : parts) {
      stopPoint();
      if (jsHypot(p.size[0], p.size[1], p.size[2]) < speckSize) continue;
      const bool wrong = p.open == 0 ? signedVolume(pos, idx, byPart[p.id]) < 0 : insideOutByWinding(pos, idx, byPart[p.id], wind, diag * 2e-4);
      if (!wrong) continue;
      for (uint32_t f : byPart[p.id]) flipPart[f] = 1;
      flipped += (int)byPart[p.id].size();
      any = true;
    }
    if (any) idx = applyFlips(idx, flipPart);
  }
  std::vector<int32_t> twins = pairEdges(idx, pos.size() / 3, &pos).twins;
  stopPoint();
  if (on("untangle")) {
    Split s = splitTouching(pos, idx, twins);
    int detached = 0;
    idx = detachCrowded(s.mesh.idx, s.mesh.vertexCount(), detached);
    pos = std::move(s.mesh.pos);
    split = s.split + detached;
    twins = pairEdges(idx, pos.size() / 3, &pos).twins;
  }
  if (on("specks")) {
    std::vector<int32_t> part;
    const auto parts = partList(pos, idx, twins, part);
    std::unordered_set<int> drop;
    for (const PartInfo& p : parts)
      if (jsHypot(p.size[0], p.size[1], p.size[2]) < speckSize) drop.insert(p.id);
    if (!drop.empty() && drop.size() < parts.size()) {
      std::vector<uint32_t> keep;
      for (size_t f = 0; f < part.size(); ++f)
        if (!drop.count(part[f])) keep.insert(keep.end(), idx.begin() + f * 3, idx.begin() + f * 3 + 3);
      specks = (int)drop.size();
      idx = std::move(keep);
      twins = pairEdges(idx, pos.size() / 3, &pos).twins;
    }
  }
  if (on("holes") && holeSize > 0) {
    // Small, and with some area: a crack along a detached edge stays as it is.
    std::vector<double> dpos(pos.begin(), pos.end());
    std::vector<std::vector<uint32_t>> loops;
    for (auto& l : boundaryLoops(idx, twins))
      if (loopLength(dpos, l) < holeSize && loopArea(dpos, l) > diag * diag * 1e-9) loops.push_back(std::move(l));
    if (!loops.empty()) {
      HoleFiller filler(dpos, idx);
      for (const auto& loop : loops) stopPoint(), filler.fill(loop, holeOptions(loop.size() > 8 ? "smooth" : "flat", "match"));
      pos.assign(dpos.begin(), dpos.end());
      holes = (int)loops.size();
      if (on("untangle")) {
        int d = 0;
        idx = detachCrowded(idx, pos.size() / 3, d);
      }
    }
  }
  Compacted out = compact(pos, idx);
  return {std::move(out.mesh),
          {{"collapsed", collapsed}, {"doubled", doubled}, {"flipped", flipped}, {"split", split}, {"specks", specks}, {"holes", holes}, {"welded", welded}, {"stitched", stitched}}};
}

}  // namespace anvil
