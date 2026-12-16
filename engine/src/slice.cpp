#include "slice.h"

#include <cmath>
#include <unordered_map>

#include "steps.h"

namespace anvil {

SlicePlane squarePlane(int k, double at) {
  return {k, false, [k, at](double x, double y, double z) { return (k == 0 ? x : k == 1 ? y : z) - at; }};
}

Mesh sliceOne(const Mesh& mesh, const SlicePlane& plane, double at, const std::string& keep, int& changed) {
  if (keep != "below" && keep != "above") throw StepError("Choose which side to keep.");
  const double sign = keep == "below" ? 1 : -1;
  const std::vector<float>& p = mesh.pos;
  const std::vector<uint32_t>& idx = mesh.idx;
  const size_t vcount = p.size() / 3;
  std::vector<double> d(vcount);
  for (size_t v = 0; v < vcount; ++v) d[v] = sign * plane.dist(p[v * 3], p[v * 3 + 1], p[v * 3 + 2]);  // <= 0 is kept
  std::vector<double> pos(p.begin(), p.end());
  std::vector<uint32_t> out;
  std::unordered_map<uint64_t, uint32_t> cutVertex;
  const auto onEdge = [&](uint32_t a, uint32_t b) -> uint32_t {
    // A corner right on the plane is the crossing itself.
    if (d[a] == 0) return a;
    if (d[b] == 0) return b;
    const uint64_t key = a < b ? uint64_t(a) * vcount + b : uint64_t(b) * vcount + a;
    auto it = cutVertex.find(key);
    if (it != cutVertex.end()) return it->second;
    const double t = d[a] / (d[a] - d[b]);
    const uint32_t id = (uint32_t)(pos.size() / 3);
    for (int c = 0; c < 3; ++c) pos.push_back(p[a * 3 + c] + t * ((double)p[b * 3 + c] - p[a * 3 + c]));
    if (!plane.tilted) pos[size_t(id) * 3 + plane.k] = at;
    cutVertex.emplace(key, id);
    return id;
  };
  int removed = 0;
  std::vector<uint32_t> poly;
  for (size_t f = 0; f < idx.size(); f += 3) {
    const uint32_t tri[3] = {idx[f], idx[f + 1], idx[f + 2]};
    const bool inside[3] = {d[tri[0]] <= 0, d[tri[1]] <= 0, d[tri[2]] <= 0};
    const int n = inside[0] + inside[1] + inside[2];
    if (n == 3) {
      out.insert(out.end(), tri, tri + 3);
      continue;
    }
    removed++;
    if (n == 0) continue;
    // Clip the triangle to the kept side, keeping its winding.
    poly.clear();
    const auto add = [&](uint32_t v) {
      if (poly.empty() || poly.back() != v) poly.push_back(v);
    };
    for (int i = 0; i < 3; ++i) {
      const uint32_t a = tri[i], b = tri[(i + 1) % 3];
      if (inside[i]) add(a);
      if (inside[i] != inside[(i + 1) % 3]) add(onEdge(a, b));
    }
    if (poly.size() > 1 && poly.front() == poly.back()) poly.pop_back();
    for (size_t i = 1; i + 1 < poly.size(); ++i) out.insert(out.end(), {poly[0], poly[i], poly[i + 1]});
  }
  std::vector<float> fpos(pos.size());
  for (size_t i = 0; i < pos.size(); ++i) fpos[i] = (float)pos[i];
  Compacted c = compact(fpos, out);
  if (c.mesh.idx.empty()) throw StepError("This cut would remove the whole model. Keep the other side.");
  changed = removed;
  return std::move(c.mesh);
}

}  // namespace anvil
