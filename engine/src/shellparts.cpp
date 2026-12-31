// Shell, step 2, in the engine (Anvil 2.0): a port of src/geometry/shellhollow/parts.ts
// (sortParts), step for step. The body is the biggest part of the outer skin; every other
// part is joined (touching or cutting into the body, or within the weld gap), inside (shut
// in by the body), a tyre, a speck, or loose.

#include "shellparts.h"

#include <algorithm>
#include <array>
#include <cmath>
#include <memory>
#include <string>
#include <unordered_map>
#include <unordered_set>
#include <vector>

#include "bvh.h"
#include "rays.h"
#include "stopjob.h"

namespace anvil {

namespace {
using V3 = std::array<double, 3>;
struct Box {
  V3 min{INFINITY, INFINITY, INFINITY}, max{-INFINITY, -INFINITY, -INFINITY};
};
struct Part {
  std::vector<uint32_t> faces, idx;
  double area = 0;
  Box box;
};
inline uint64_t edgeKey(uint32_t a, uint32_t b) { return a < b ? (uint64_t(a) << 32) | b : (uint64_t(b) << 32) | a; }
}  // namespace

ShellParts shellParts(const Mesh& mesh, const std::vector<uint8_t>& kind, const std::vector<float>* tablePos, const std::vector<uint32_t>* tableIdx, double weld) {
  const auto& P = mesh.pos;
  const auto& I = mesh.idx;
  const size_t F = I.size() / 3;
  std::vector<uint32_t> id(P.size() / 3);
  {
    std::unordered_map<std::string, uint32_t> vid;
    for (size_t v = 0; v < id.size(); ++v) {
      const std::string k(reinterpret_cast<const char*>(&P[v * 3]), 12);
      auto it = vid.find(k);
      if (it == vid.end()) it = vid.emplace(k, uint32_t(vid.size())).first;
      id[v] = it->second;
    }
  }
  std::unordered_map<uint64_t, std::vector<uint32_t>> edges;
  for (size_t f = 0; f < F; ++f)
    if (kind[f])
      for (int k = 0; k < 3; ++k) edges[edgeKey(id[I[f * 3 + k]], id[I[f * 3 + (k + 1) % 3]])].push_back(uint32_t(f));
  const auto areaOf = [&](size_t f) {
    const size_t a = size_t(I[f * 3]) * 3, b = size_t(I[f * 3 + 1]) * 3, c = size_t(I[f * 3 + 2]) * 3;
    const V3 e1{double(P[b]) - P[a], double(P[b + 1]) - P[a + 1], double(P[b + 2]) - P[a + 2]};
    const V3 e2{double(P[c]) - P[a], double(P[c + 1]) - P[a + 1], double(P[c + 2]) - P[a + 2]};
    return std::hypot(e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]) / 2;
  };
  ShellParts R;
  R.partOf.assign(F, -1);
  std::vector<Part> parts;
  for (size_t f0 = 0; f0 < F; ++f0) {
    if (!kind[f0] || R.partOf[f0] >= 0) continue;
    Part p;
    p.faces.push_back(uint32_t(f0));
    R.partOf[f0] = int(parts.size());
    for (size_t s = 0; s < p.faces.size(); ++s) {
      if (s % 65536 == 0) stopPoint();
      const uint32_t f = p.faces[s];
      for (int k = 0; k < 3; ++k)
        for (uint32_t g : edges[edgeKey(id[I[size_t(f) * 3 + k]], id[I[size_t(f) * 3 + (k + 1) % 3]])])
          if (R.partOf[g] < 0) R.partOf[g] = int(parts.size()), p.faces.push_back(g);
    }
    for (uint32_t f : p.faces) {
      p.idx.insert(p.idx.end(), {I[size_t(f) * 3], I[size_t(f) * 3 + 1], I[size_t(f) * 3 + 2]});
      p.area += areaOf(f);
    }
    for (uint32_t v : p.idx)
      for (int k = 0; k < 3; ++k) p.box.min[k] = std::min(p.box.min[k], double(P[size_t(v) * 3 + k])), p.box.max[k] = std::max(p.box.max[k], double(P[size_t(v) * 3 + k]));
    parts.push_back(std::move(p));
  }
  std::vector<int> order(parts.size());
  for (size_t i = 0; i < order.size(); ++i) order[i] = int(i);
  std::stable_sort(order.begin(), order.end(), [&](int a, int b) { return parts[size_t(b)].area < parts[size_t(a)].area; });
  R.what.assign(parts.size(), PartKind::Loose);
  if (parts.empty()) return R;
  const int body = order[0];
  R.what[size_t(body)] = PartKind::Body;
  V3 cbMin{INFINITY, INFINITY, INFINITY}, cbMax{-INFINITY, -INFINITY, -INFINITY};
  for (size_t i = 0; i < P.size(); i += 3)
    for (int k = 0; k < 3; ++k) cbMin[k] = std::min(cbMin[k], double(P[i + k])), cbMax[k] = std::max(cbMax[k], double(P[i + k]));
  const V3 cbSize{cbMax[0] - cbMin[0], cbMax[1] - cbMin[1], cbMax[2] - cbMin[2]};
  std::unordered_map<int, std::unique_ptr<MeshBVH>> nearCache;
  const auto near = [&](int i) -> const MeshBVH& {
    auto it = nearCache.find(i);
    if (it == nearCache.end()) it = nearCache.emplace(i, std::make_unique<MeshBVH>(P, parts[size_t(i)].idx)).first;
    return *it->second;
  };
  const auto gap = [&](int a, int b) -> double {
    double d = INFINITY;
    const Part &pa = parts[size_t(a)], &pb = parts[size_t(b)];
    for (int k = 0; k < 3; ++k)
      if (pa.box.min[k] > pb.box.max[k] + weld || pb.box.min[k] > pa.box.max[k] + weld) return INFINITY;
    const std::pair<const Part*, int> pairs[2] = {{&pa, b}, {&pb, a}};
    for (const auto& [x, y] : pairs) {
      std::unordered_set<uint32_t> seen;
      const MeshBVH& tree = near(y);
      for (uint32_t v : x->idx) {
        if (!seen.insert(v).second) continue;
        if (seen.size() % 4096 == 0) stopPoint();
        const auto r = tree.closestPointToPoint({P[size_t(v) * 3], P[size_t(v) * 3 + 1], P[size_t(v) * 3 + 2]}, weld);
        if (r && r->distance < d) d = r->distance;
        if (d == 0) return 0.0;
      }
    }
    return d;
  };
  // (each part's ray tree made once and kept: the same answers, without making it again for every pair)
  std::unordered_map<int, std::unique_ptr<RayCaster>> castCache;
  const auto crossing = [&](int a, int b) {
    const Part &pa = parts[size_t(a)], &pb = parts[size_t(b)];
    for (int k = 0; k < 3; ++k)
      if (pa.box.min[k] > pb.box.max[k] || pb.box.min[k] > pa.box.max[k]) return false;
    auto cit = castCache.find(b);
    if (cit == castCache.end()) cit = castCache.emplace(b, std::make_unique<RayCaster>(P, pb.idx)).first;
    const RayCaster& cast = *cit->second;
    for (size_t t = 0; t < pa.idx.size(); t += 3)
      for (int k = 0; k < 3; ++k) {
        if (t % 12288 == 0) stopPoint();
        const size_t u = size_t(pa.idx[t + k]) * 3, w = size_t(pa.idx[t + (k + 1) % 3]) * 3;
        const V3 d{double(P[w]) - P[u], double(P[w + 1]) - P[u + 1], double(P[w + 2]) - P[u + 2]};
        const double l = std::hypot(d[0], d[1], d[2]);
        if (!l) continue;
        if (cast.first({P[u], P[u + 1], P[u + 2]}, {d[0] / l, d[1] / l, d[2] / l}) <= l) return true;
      }
    return false;
  };
  // tyres first
  for (int i : order) {
    if (i == body) continue;
    const Part& p = parts[size_t(i)];
    const V3 s{p.box.max[0] - p.box.min[0], p.box.max[1] - p.box.min[1], p.box.max[2] - p.box.min[2]};
    if (!(std::fabs(s[0] - s[2]) < 0.15 * std::max(s[0], s[2]) && p.box.min[2] < cbMin[2] + 0.05 * cbSize[2] && s[2] < 0.8 * cbSize[2] && s[2] > 0.15 * cbSize[2] &&
          s[1] < 0.8 * s[2] && p.area > 0.5 * 3.14159265358979323846 * std::pow(s[2] / 2, 2)))
      continue;
    const RayCaster own(P, p.idx);
    const V3 c{(p.box.min[0] + p.box.max[0]) / 2, (p.box.min[1] + p.box.max[1]) / 2, (p.box.min[2] + p.box.max[2]) / 2};
    int round = 0;
    for (int a = 0; a < 16; ++a) {
      const double t = (a / 16.0) * 2 * 3.14159265358979323846;
      if (std::isfinite(own.first(c, {std::cos(t), 0, std::sin(t)}))) round++;
    }
    if (round >= 15) R.what[size_t(i)] = PartKind::Tyre;
  }
  // joined: grown out from the body, part by part
  bool grew = true;
  while (grew) {
    grew = false;
    for (int i : order) {
      if (R.what[size_t(i)] != PartKind::Loose) continue;
      for (size_t j = 0; j < parts.size(); ++j) {
        if (R.what[j] != PartKind::Body && R.what[j] != PartKind::Joined) continue;
        stopPoint();
        if (gap(i, int(j)) <= weld || crossing(i, int(j)) || crossing(int(j), i)) {
          R.what[size_t(i)] = PartKind::Joined;
          grew = true;
          break;
        }
      }
    }
  }
  // shut in
  std::vector<uint32_t> kept;
  for (size_t i = 0; i < parts.size(); ++i)
    if (R.what[i] == PartKind::Body || R.what[i] == PartKind::Joined) kept.insert(kept.end(), parts[i].idx.begin(), parts[i].idx.end());
  const RayCaster castBody(P, kept);
  std::unique_ptr<RayCaster> castTable;
  if (tablePos && tableIdx && !tableIdx->empty()) castTable = std::make_unique<RayCaster>(*tablePos, *tableIdx);
  const V3 dirs[5] = {{0, 0, 1}, {1, 0, 0}, {-1, 0, 0}, {0, 1, 0}, {0, -1, 0}};
  const double L = std::max({cbSize[0], cbSize[1], cbSize[2]});
  for (int i : order) {
    if (R.what[size_t(i)] != PartKind::Loose) continue;
    const Part& p = parts[size_t(i)];
    if (p.area < std::pow(L * 0.004, 2)) {
      R.what[size_t(i)] = PartKind::Speck;
      continue;
    }
    stopPoint();
    int shut = 0, tries = 0;
    std::unordered_set<uint32_t> seenV;
    for (uint32_t v : p.idx) {
      if (seenV.count(v) || tries >= 60) continue;
      seenV.insert(v);
      tries++;
      const V3 o{P[size_t(v) * 3], P[size_t(v) * 3 + 1], P[size_t(v) * 3 + 2]};
      int met = 0;
      for (const V3& d : dirs)
        if (std::isfinite(castBody.first(o, d))) met++;
      if ((castTable && std::isfinite(castTable->first(o, {0, 0, -1}))) || std::isfinite(castBody.first(o, {0, 0, -1}))) met++;
      if (met >= 5) shut++;
    }
    if (shut >= 0.9 * tries) R.what[size_t(i)] = PartKind::Inside;
  }
  return R;
}

}  // namespace anvil
