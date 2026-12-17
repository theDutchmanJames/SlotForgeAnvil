// Round an edge (Shape menu, Anvil 2.0): brush along a sharp edge and it gets
// a true round of the radius set (or a flat chamfer), as a ball rolled along
// the edge inside the corner would leave it. Anvil 1 smoothed the edge over
// many passes until it looked about that size.
//  1. The sharp edges in the brushed spots (faces meeting at more than the angle).
//  2. The surface near them is made fine enough for the round (edges split).
//  3. Each corner within the round's reach of an edge is put on the round: its
//     distance from the edge, along its face, maps to a place on the arc
//     between the two tangent lines. The round fades out over the last part
//     of each spot, so it does not end in a step. Open rims stay where they are.
#include <algorithm>
#include <array>
#include <cmath>
#include <cstring>
#include <string>
#include <unordered_map>
#include <vector>

#include "mesh.h"
#include "steps.h"

namespace anvil {

namespace {

using V3 = std::array<double, 3>;
V3 sub(const V3& a, const V3& b) { return {a[0] - b[0], a[1] - b[1], a[2] - b[2]}; }
V3 add(const V3& a, const V3& b) { return {a[0] + b[0], a[1] + b[1], a[2] + b[2]}; }
V3 scale(const V3& a, double s) { return {a[0] * s, a[1] * s, a[2] * s}; }
double dot(const V3& a, const V3& b) { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; }
V3 cross(const V3& a, const V3& b) { return {a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]}; }
double len(const V3& a) { return std::sqrt(dot(a, a)); }
V3 unit(const V3& a) {
  const double l = len(a);
  return l > 0 ? scale(a, 1 / l) : V3{0, 0, 0};
}

struct Spot {
  V3 at;
  double radius;
};

struct Seg {
  V3 a, b, n1, n2;  // the two faces' normals
  V3 u1, u2;        // each face's direction away from the edge, on the face
};

uint64_t pairKey(uint32_t a, uint32_t b) { return a < b ? (uint64_t(a) << 32) | b : (uint64_t(b) << 32) | a; }

// Places: corners at exactly the same place (a model's split corners) get one id.
std::vector<uint32_t> placeIds(const std::vector<float>& pos) {
  struct Key {
    uint32_t x, y, z;
    bool operator==(const Key& o) const { return x == o.x && y == o.y && z == o.z; }
  };
  struct Hash {
    size_t operator()(const Key& k) const { return (size_t(k.x) * 73856093u) ^ (size_t(k.y) * 19349663u) ^ (size_t(k.z) * 83492791u); }
  };
  std::unordered_map<Key, uint32_t, Hash> at;
  at.reserve(pos.size() / 3);
  std::vector<uint32_t> id(pos.size() / 3);
  for (size_t v = 0; v < id.size(); ++v) {
    Key k;
    std::memcpy(&k.x, &pos[v * 3], 4), std::memcpy(&k.y, &pos[v * 3 + 1], 4), std::memcpy(&k.z, &pos[v * 3 + 2], 4);
    id[v] = at.emplace(k, (uint32_t)at.size()).first->second;
  }
  return id;
}

// Faces' unit normals.
std::vector<V3> faceNormals(const std::vector<float>& pos, const std::vector<uint32_t>& idx) {
  std::vector<V3> n(idx.size() / 3);
  for (size_t f = 0; f < n.size(); ++f) {
    const float* a = &pos[size_t(idx[f * 3]) * 3];
    const float* b = &pos[size_t(idx[f * 3 + 1]) * 3];
    const float* c = &pos[size_t(idx[f * 3 + 2]) * 3];
    n[f] = unit(cross({double(b[0]) - a[0], double(b[1]) - a[1], double(b[2]) - a[2]}, {double(c[0]) - a[0], double(c[1]) - a[1], double(c[2]) - a[2]}));
  }
  return n;
}

// The sharp edges with an end in the spots.
std::vector<Seg> sharpEdges(const std::vector<float>& pos, const std::vector<uint32_t>& idx, const std::vector<int32_t>& twins, double cosMax, const std::vector<Spot>& spots) {
  const std::vector<V3> n = faceNormals(pos, idx);
  const auto corner = [&](uint32_t v) { return V3{pos[size_t(v) * 3], pos[size_t(v) * 3 + 1], pos[size_t(v) * 3 + 2]}; };
  const auto inSpots = [&](const V3& p) {
    for (const Spot& s : spots)
      if (len(sub(p, s.at)) <= s.radius) return true;
    return false;
  };
  std::vector<Seg> segs;
  for (size_t e = 0; e < twins.size(); ++e) {
    const int32_t t = twins[e];
    if (t < 0 || t < (int32_t)e) continue;
    const size_t f = e / 3, g = size_t(t) / 3;
    const double c = dot(n[f], n[g]);
    if (c > cosMax || c < -0.85) continue;  // not sharp, or a fold (a paper-thin sheet's edge)
    const V3 a = corner(idx[e]), b = corner(idx[f * 3 + (e % 3 + 1) % 3]);
    if (!inSpots(a) && !inSpots(b)) continue;
    // Away from the edge on each face: towards its third corner, square to the edge.
    const V3 dir = unit(sub(b, a));
    const auto away = [&](size_t face) {
      const V3 c = scale(add(add(corner(idx[face * 3]), corner(idx[face * 3 + 1])), corner(idx[face * 3 + 2])), 1.0 / 3);
      const V3 w = sub(c, a);
      return unit(sub(w, scale(dir, dot(w, dir))));
    };
    segs.push_back({a, b, n[f], n[g], away(f), away(g)});
  }
  return segs;
}

// A grid of segments, for the nearest ones to a point.
struct SegGrid {
  double cell;
  std::unordered_map<uint64_t, std::vector<uint32_t>> cells;
  static uint64_t key(int64_t i, int64_t j, int64_t k) { return (uint64_t(i + (1 << 20)) << 42) | (uint64_t(j + (1 << 20)) << 21) | uint64_t(k + (1 << 20)); }
  SegGrid(const std::vector<Seg>& segs, double c) : cell(c) {
    for (uint32_t n = 0; n < segs.size(); ++n) {
      int64_t lo[3], hi[3];
      for (int k = 0; k < 3; ++k) {
        lo[k] = (int64_t)std::floor(std::min(segs[n].a[k], segs[n].b[k]) / cell);
        hi[k] = (int64_t)std::floor(std::max(segs[n].a[k], segs[n].b[k]) / cell);
      }
      for (int64_t i = lo[0]; i <= hi[0]; ++i)
        for (int64_t j = lo[1]; j <= hi[1]; ++j)
          for (int64_t k = lo[2]; k <= hi[2]; ++k) cells[key(i, j, k)].push_back(n);
    }
  }
  template <class F>
  void near(const V3& p, F&& visit) const {
    const int64_t i = (int64_t)std::floor(p[0] / cell), j = (int64_t)std::floor(p[1] / cell), k = (int64_t)std::floor(p[2] / cell);
    for (int64_t a = i - 1; a <= i + 1; ++a)
      for (int64_t b = j - 1; b <= j + 1; ++b)
        for (int64_t c = k - 1; c <= k + 1; ++c) {
          const auto it = cells.find(key(a, b, c));
          if (it != cells.end())
            for (uint32_t n : it->second) visit(n);
        }
  }
};

double segDistance(const Seg& s, const V3& p) {
  const V3 e = sub(s.b, s.a);
  const double t = std::clamp(dot(sub(p, s.a), e) / std::max(1e-30, dot(e, e)), 0.0, 1.0);
  return len(sub(p, add(s.a, scale(e, t))));
}

// One pass of splitting: edges longer than h with an end near a sharp edge.
// Each triangle is cut by how many of its edges are split (1, 2 or 3).
bool splitPass(std::vector<float>& pos, std::vector<uint32_t>& idx, const SegGrid& grid, const std::vector<Seg>& segs, double band, double h, size_t budget, const V3& lo, const V3& hi) {
  const auto corner = [&](uint32_t v) { return V3{pos[size_t(v) * 3], pos[size_t(v) * 3 + 1], pos[size_t(v) * 3 + 2]}; };
  const auto nearEdge = [&](const V3& p) {
    double best = INFINITY;
    grid.near(p, [&](uint32_t n) { best = std::min(best, segDistance(segs[n], p)); });
    return best < band;
  };
  std::unordered_map<uint64_t, uint32_t> mid;
  const size_t F = idx.size() / 3;
  // Only triangles with a corner in the box of the brushed spots are looked at.
  std::vector<uint8_t> inBox(F);
  for (size_t f = 0; f < F; ++f)
    for (int c = 0; c < 3 && !inBox[f]; ++c) {
      const float* p = &pos[size_t(idx[f * 3 + c]) * 3];
      inBox[f] = p[0] >= lo[0] && p[0] <= hi[0] && p[1] >= lo[1] && p[1] <= hi[1] && p[2] >= lo[2] && p[2] <= hi[2];
    }
  // An edge the model has a fault on (open, or shared by more than two
  // triangles) is left whole: splitting it would only make two faults of one.
  std::unordered_map<uint64_t, int> uses;
  const std::vector<uint32_t> placeOf = placeIds(pos);
  const auto edgeKey = [&](uint32_t a, uint32_t b) { return pairKey(placeOf[a], placeOf[b]); };
  for (size_t f = 0; f < F; ++f)
    if (inBox[f])
      for (int k = 0; k < 3; ++k) ++uses[edgeKey(idx[f * 3 + k], idx[f * 3 + (k + 1) % 3])];
  std::unordered_map<uint64_t, uint8_t> faulty;
  for (size_t f = 0; f < F; ++f)
    for (int k = 0; k < 3 && inBox[f]; ++k) {
      const uint32_t a = idx[f * 3 + k], b = idx[f * 3 + (k + 1) % 3];
      if (uses[edgeKey(a, b)] != 2) faulty[pairKey(a, b)] = 1;
    }
  for (size_t f = 0; f < F; ++f)
    for (int k = 0; k < 3; ++k) {
      const uint32_t a = idx[f * 3 + k], b = idx[f * 3 + (k + 1) % 3];
      const uint64_t key = pairKey(a, b);
      if (!inBox[f] || mid.count(key) || faulty.count(key)) continue;
      const V3 pa = corner(a), pb = corner(b), pm = scale(add(pa, pb), 0.5);
      if (len(sub(pa, pb)) <= h || !(nearEdge(pa) || nearEdge(pb) || nearEdge(pm))) continue;
      mid[key] = UINT32_MAX;
    }
  if (mid.empty() || mid.size() * 2 > budget) return false;
  // (An edge seen from both sides of a seam, split corners, gets the same
  // decision from the same places: both sides are split at the same point.)
  for (auto& [key, v] : mid) {
    const uint32_t a = uint32_t(key >> 32), b = uint32_t(key & 0xffffffffu);
    v = (uint32_t)(pos.size() / 3);
    for (int k = 0; k < 3; ++k) pos.push_back((pos[size_t(a) * 3 + k] + pos[size_t(b) * 3 + k]) / 2);
  }
  std::vector<uint32_t> out;
  out.reserve(idx.size() * 2);
  const auto tri = [&](uint32_t a, uint32_t b, uint32_t c) { out.insert(out.end(), {a, b, c}); };
  for (size_t f = 0; f < F; ++f) {
    const uint32_t v[3] = {idx[f * 3], idx[f * 3 + 1], idx[f * 3 + 2]};
    uint32_t m[3];
    int count = 0;
    for (int k = 0; k < 3; ++k) {
      const auto it = mid.find(pairKey(v[k], v[(k + 1) % 3]));
      m[k] = it == mid.end() ? UINT32_MAX : it->second;
      count += m[k] != UINT32_MAX;
    }
    if (count == 0) tri(v[0], v[1], v[2]);
    else if (count == 3) {
      tri(v[0], m[0], m[2]), tri(m[0], v[1], m[1]), tri(m[2], m[1], v[2]), tri(m[0], m[1], m[2]);
    } else if (count == 1) {
      int k = m[0] != UINT32_MAX ? 0 : m[1] != UINT32_MAX ? 1 : 2;
      tri(v[k], m[k], v[(k + 2) % 3]), tri(m[k], v[(k + 1) % 3], v[(k + 2) % 3]);
    } else {
      // Two split: the unsplit edge is k; cut the quad on its shorter diagonal.
      int k = m[0] == UINT32_MAX ? 0 : m[1] == UINT32_MAX ? 1 : 2;
      const uint32_t a = v[k], b = v[(k + 1) % 3], c = v[(k + 2) % 3];
      const uint32_t mbc = m[(k + 1) % 3], mca = m[(k + 2) % 3];
      tri(mca, mbc, c);
      if (len(sub(corner(a), corner(mbc))) < len(sub(corner(b), corner(mca)))) tri(a, b, mbc), tri(a, mbc, mca);
      else tri(a, b, mca), tri(b, mbc, mca);
    }
  }
  idx = std::move(out);
  return true;
}

}  // namespace

StepOut applyRoundNew(const Mesh& mesh, const nlohmann::json& params, const Tape&) {
  if (!params.is_object() || !params.contains("strokes") || !params["strokes"].is_array() || params["strokes"].empty()) throw StepError("Brush along the edge to round it.");
  std::vector<Spot> spots;
  for (const auto& s : params["strokes"]) {
    if (!s.is_object() || !s.contains("at") || !s["at"].is_array() || s["at"].size() != 3 || !s.contains("radius") || !s["radius"].is_number()) throw StepError("This round is damaged. Remove the step and brush again.");
    spots.push_back({{s["at"][0].get<double>(), s["at"][1].get<double>(), s["at"][2].get<double>()}, s["radius"].get<double>()});
  }
  const double r = params.contains("size") && params["size"].is_number() ? params["size"].get<double>() : NAN;
  if (!(r >= 0.05 && r <= 10)) throw StepError("Give the round a size between 0.05 and 10 mm.");
  const double angle = params.contains("angle") && params["angle"].is_number() ? params["angle"].get<double>() : 40;
  if (!(angle >= 5 && angle <= 170)) throw StepError("Give an angle between 5° and 170°.");
  const bool chamfer = params.contains("profile") && params["profile"] == "chamfer";
  const double cosMax = std::cos(angle * 3.141592653589793 / 180);
  // The round reaches at most r * tan(85°) along a face; the box of the spots and that.
  const double reachMax = r * std::tan(std::min(170.0, 180 - 1e-3) * 3.141592653589793 / 360);
  const double reach = std::min(reachMax, r * 12);
  V3 lo{INFINITY, INFINITY, INFINITY}, hi{-INFINITY, -INFINITY, -INFINITY};
  for (const Spot& s : spots)
    for (int k = 0; k < 3; ++k) lo[k] = std::min(lo[k], s.at[k] - s.radius - reach), hi[k] = std::max(hi[k], s.at[k] + s.radius + reach);

  std::vector<float> pos = mesh.pos;
  std::vector<uint32_t> idx = mesh.idx;
  // Edges paired by place, so a model's split corners count as joined.
  std::vector<int32_t> twins = pairEdges(idx, pos.size() / 3, &pos).twins;
  std::vector<Seg> segs = sharpEdges(pos, idx, twins, cosMax, spots);
  if (segs.empty()) return {mesh, {{"edges", 0}, {"moved", 0}}};
  const size_t edges = segs.size();
  // Fine enough for the round: about 8 pieces across a quarter circle.
  const double h = std::max(r * 3.141592653589793 / 2 / 8, 0.01);
  {
    double setMax = 0;
    for (const Seg& s : segs) setMax = std::max(setMax, r * std::tan(std::acos(std::clamp(dot(s.n1, s.n2), -1.0, 1.0)) / 2));
    const double band = std::min(setMax, reach) + h;
    const SegGrid grid(segs, std::max(band, 1e-3));
    // At most about 150,000 new triangles (as Anvil 1): a faceted model with many
    // sharp edges under the brush keeps larger triangles instead of millions.
    const size_t start = idx.size() / 3, budget = 150000;
    for (int pass = 0; pass < 12; ++pass) {
      const size_t added = idx.size() / 3 - start;
      if (added >= budget || !splitPass(pos, idx, grid, segs, band, h, budget - added, lo, hi)) break;
    }
  }
  // The sharp edges again, on the finer surface (the same lines, cut shorter).
  twins = pairEdges(idx, pos.size() / 3, &pos).twins;
  segs = sharpEdges(pos, idx, twins, cosMax, spots);
  const size_t V = pos.size() / 3, F = idx.size() / 3;
  // Corners at one place move as one: a group per place.
  const std::vector<uint32_t> group = placeIds(pos);
  const size_t G = *std::max_element(group.begin(), group.end()) + 1;
  std::vector<uint8_t> open(G);
  for (size_t e = 0; e < twins.size(); ++e)
    if (twins[e] < 0) open[group[idx[e]]] = 1, open[group[idx[(e / 3) * 3 + (e % 3 + 1) % 3]]] = 1;
  std::vector<V3> P(G);
  for (size_t v = 0; v < V; ++v) P[group[v]] = {pos[v * 3], pos[v * 3 + 1], pos[v * 3 + 2]};
  const SegGrid grid(segs, std::max(reach, 1e-3));
  std::vector<V3> Q = P;
  std::vector<double> weight(G);
  std::vector<uint8_t> state(G);  // 1 put on the round, 2 where edges meet (blended after)
  int count = 0, blended = 0;
  for (size_t g = 0; g < G; ++g) {
    if (open[g]) continue;
    const V3& p = P[g];
    bool box = true;
    for (int k = 0; k < 3; ++k)
      if (p[k] < lo[k] || p[k] > hi[k]) box = false;
    if (!box) continue;
    // How much of the round applies here: all inside a spot, fading out over its rim.
    double fade = 0;
    for (const Spot& s : spots) fade = std::max(fade, std::clamp((s.radius - len(sub(p, s.at))) / (s.radius * 0.3), 0.0, 1.0));
    if (fade <= 0) continue;
    // The sharp edges whose round reaches here.
    int which = -1, others = 0;
    double best = INFINITY;
    grid.near(p, [&](uint32_t n) {
      const Seg& s = segs[n];
      const double d = segDistance(s, p), set = r * std::tan(std::acos(std::clamp(dot(s.n1, s.n2), -1.0, 1.0)) / 2);
      if (d >= set) return;
      if (which >= 0) {
        const Seg& o = segs[which];
        // Another edge of the same two faces (the line cut shorter) is the same edge.
        const bool same = (dot(s.n1, o.n1) > 0.995 && dot(s.n2, o.n2) > 0.995) || (dot(s.n1, o.n2) > 0.995 && dot(s.n2, o.n1) > 0.995);
        if (!same) ++others;
      }
      if (d < best) best = d, which = (int)n;
    });
    if (which < 0) continue;
    weight[g] = fade;
    if (others) {
      // Where edges meet (a corner, or a faceted curve): smoothed in after.
      state[g] = 2, ++blended;
      continue;
    }
    const Seg& s = segs[which];
    const double theta = std::acos(std::clamp(dot(s.n1, s.n2), -1.0, 1.0));
    const double set = r * std::tan(theta / 2);
    const V3 dir = unit(sub(s.b, s.a));
    const V3 e = add(s.a, scale(dir, dot(sub(p, s.a), dir)));  // on the edge's line, level with p
    const V3 w = sub(p, e);
    const double d = len(w);
    const bool onFirst = dot(w, s.u1) >= dot(w, s.u2);
    const bool convex = dot(s.u1, s.n2) < 0;
    const double q = onFirst ? (set - d) / (2 * set) : (set + d) / (2 * set);
    const V3 t1 = add(e, scale(s.u1, set)), t2 = add(e, scale(s.u2, set));
    V3 target;
    if (chamfer) target = add(t1, scale(sub(t2, t1), q));
    else {
      const V3 b = unit(add(s.n1, s.n2));
      const double sg = convex ? 1 : -1;
      const V3 c = sub(e, scale(b, sg * r / std::cos(theta / 2)));
      const double st = std::sin(theta);
      const V3 n = add(scale(s.n1, std::sin((1 - q) * theta) / st), scale(s.n2, std::sin(q * theta) / st));
      target = add(c, scale(n, sg * r));
    }
    const V3 step = sub(target, p);
    // A round never moves a corner further than its set-back: anything else is a bad edge.
    if (!(len(step) <= set * 1.01) || !std::isfinite(len(step))) continue;
    Q[g] = add(p, scale(step, fade));
    state[g] = 1, ++count;
  }
  // Where edges meet: smoothed between the rounds around it (as Anvil 1 did everywhere).
  if (blended) {
    std::vector<std::vector<uint32_t>> nb(G);
    for (size_t f = 0; f < F; ++f)
      for (int k = 0; k < 3; ++k) {
        const uint32_t a = group[idx[f * 3 + k]], b = group[idx[f * 3 + (k + 1) % 3]];
        if (a != b && (state[a] == 2 || state[b] == 2)) nb[a].push_back(b), nb[b].push_back(a);
      }
    const int passes = std::clamp(int(std::lround(4 * std::pow(r / h, 2))), 6, 60);
    for (int it = 0; it < passes; ++it) {
      std::vector<V3> next = Q;
      for (size_t g = 0; g < G; ++g) {
        if (state[g] != 2 || nb[g].empty()) continue;
        V3 avg{0, 0, 0};
        for (uint32_t n : nb[g]) avg = add(avg, Q[n]);
        avg = scale(avg, 1.0 / nb[g].size());
        next[g] = add(Q[g], scale(sub(avg, Q[g]), 0.5 * weight[g]));
      }
      Q = std::move(next);
    }
  }
  // No triangle may turn over: corners of one that does go back, until none does.
  const auto normalOf = [&](const std::vector<V3>& X, size_t f) {
    const V3& a = X[group[idx[f * 3]]];
    return cross(sub(X[group[idx[f * 3 + 1]]], a), sub(X[group[idx[f * 3 + 2]]], a));
  };
  int reverted = 0;
  for (int round = 0; round < 8; ++round) {
    bool any = false;
    for (size_t f = 0; f < F; ++f) {
      bool touched = false;
      for (int k = 0; k < 3; ++k) touched |= state[group[idx[f * 3 + k]]] != 0;
      if (!touched || dot(normalOf(Q, f), normalOf(P, f)) > 0) continue;
      for (int k = 0; k < 3; ++k) {
        const uint32_t g = group[idx[f * 3 + k]];
        if (state[g]) Q[g] = P[g], state[g] = 0, ++reverted, any = true;
      }
    }
    if (!any) break;
  }
  std::vector<float> moved(V * 3);
  for (size_t v = 0; v < V; ++v)
    for (int k = 0; k < 3; ++k) moved[v * 3 + k] = (float)Q[group[v]][k];
  Compacted out = compact(moved, idx);
  return {std::move(out.mesh), {{"edges", (int)edges}, {"moved", count}, {"blended", blended}, {"kept", reverted}}};
}

}  // namespace anvil
