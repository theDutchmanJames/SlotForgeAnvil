// What the tools that cut or join solids share, and two questions about the
// body's surface (Anvil 2.0):
//   finishedSolid, finishedAsIs: a cut solid as a mesh, its slivers and specks
//                                cleared (declared where they are used);
//   alongSurface: Measure's shortest way over the body;
//   findPart:     Cut off's part round a click, and the plane at its joint.
// The windows are cut in windowmake.cpp, the lamps in lampmake.cpp, posts and
// tabs in posts.cpp, text, stamps and panel lines in details.cpp.
#include <algorithm>
#include <array>
#include <cmath>
#include <cstddef>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <functional>
#include <mutex>
#include <queue>
#include <string>
#include <unordered_map>
#include <utility>
#include <vector>

#include <manifold/manifold.h>
#include <nlohmann/json.hpp>

#include <openvdb/openvdb.h>
#include <openvdb/tools/Interpolation.h>
#include <openvdb/tools/LevelSetRebuild.h>
#include <openvdb/tools/MeshToVolume.h>
#include <tbb/parallel_for.h>
// (The level-set headers bring in Windows' old near and far words: not wanted here.)
#undef near
#undef far

#include "bvh.h"
#include "mesh.h"
#include "protocol.h"
#include "queries.h"
#include "rays.h"
#include "skins.h"

namespace anvil {

namespace {

using manifold::Manifold;
using manifold::MeshGL64;

using V3 = std::array<double, 3>;
double dot(const V3& a, const V3& b) { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; }
V3 cross(const V3& a, const V3& b) { return {a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]}; }
V3 unit(const V3& a) {
  const double l = std::sqrt(dot(a, a));
  return l > 0 ? V3{a[0] / l, a[1] / l, a[2] / l} : V3{0, 0, 0};
}

}  // namespace

// A cut solid as a mesh: slivers (under a micron) cleared before the corners are
// rounded to the mesh's own precision (rounded, a sliver can fold through its
// neighbours), and specks a cut left loose dropped (counted in crumbs): only
// inside the regions a cut or join touched, never the model's own small parts.
static Mesh finishSolid(const Manifold& body, int& crumbs, const std::vector<manifold::Box>& regions, const Mesh* before = nullptr, double even = 1e-3) {
  // The model's own small pieces, by their boxes: never taken for specks a cut made.
  std::vector<std::array<double, 6>> own;
  if (before && !regions.empty()) {
    const Parts p0 = partsOf(before->faceCount(), pairEdges(before->idx, before->vertexCount(), &before->pos).twins);
    std::vector<std::array<double, 6>> b0(p0.sizes.size(), {INFINITY, INFINITY, INFINITY, -INFINITY, -INFINITY, -INFINITY});
    for (size_t f = 0; f < before->faceCount(); ++f)
      for (int k = 0; k < 3; ++k)
        for (int c = 0; c < 3; ++c) {
          const double x = before->pos[size_t(before->idx[f * 3 + k]) * 3 + c];
          b0[p0.part[f]][c] = std::min(b0[p0.part[f]][c], x), b0[p0.part[f]][c + 3] = std::max(b0[p0.part[f]][c + 3], x);
        }
    own = std::move(b0);
  }
  const Manifold clean = even > 0 ? body.Simplify(even) : body;
  const MeshGL64 out = clean.GetMeshGL64();
  Mesh m;
  m.pos.resize(out.NumVert() * 3);
  for (size_t v = 0; v < out.NumVert(); ++v)
    for (int k = 0; k < 3; ++k) m.pos[v * 3 + k] = (float)out.vertProperties[v * out.numProp + k];
  m.idx.assign(out.triVerts.begin(), out.triVerts.end());
  // Specks of a few triangles a cut left at an outline's corner go too.
  {
    const Parts parts = partsOf(m.faceCount(), pairEdges(m.idx, m.vertexCount(), &m.pos).twins);
    if (parts.sizes.size() > 1) {
      std::vector<uint8_t> drop(m.faceCount(), 0);
      int dropped = 0;
      // A piece goes when it is tiny: under a cubic millimetre.
      std::vector<double> vol(parts.sizes.size(), 0);
      for (size_t f = 0; f < m.faceCount(); ++f) {
        const float *A = &m.pos[size_t(m.idx[f * 3]) * 3], *B = &m.pos[size_t(m.idx[f * 3 + 1]) * 3], *C = &m.pos[size_t(m.idx[f * 3 + 2]) * 3];
        vol[parts.part[f]] += (double(A[0]) * (double(B[1]) * C[2] - double(B[2]) * C[1]) - double(A[1]) * (double(B[0]) * C[2] - double(B[2]) * C[0]) + double(A[2]) * (double(B[0]) * C[1] - double(B[1]) * C[0])) / 6;
      }
      size_t biggest = 0;
      for (size_t i = 1; i < parts.sizes.size(); ++i)
        if (std::fabs(vol[i]) > std::fabs(vol[biggest])) biggest = i;  // the body is the largest by volume (not by triangles: a finely made socket has more)
      // Each piece's box, to see whether it lies where a cut or join was.
      std::vector<std::array<double, 6>> box(parts.sizes.size(), {INFINITY, INFINITY, INFINITY, -INFINITY, -INFINITY, -INFINITY});
      for (size_t f = 0; f < m.faceCount(); ++f)
        for (int k = 0; k < 3; ++k)
          for (int c = 0; c < 3; ++c) {
            const double x = m.pos[size_t(m.idx[f * 3 + k]) * 3 + c];
            box[parts.part[f]][c] = std::min(box[parts.part[f]][c], x), box[parts.part[f]][c + 3] = std::max(box[parts.part[f]][c + 3], x);
          }
      const auto wasThere = [&](size_t p) {
        for (const auto& o : own) {
          bool same = true;
          for (int c = 0; c < 6; ++c) same = same && std::fabs(o[c] - box[p][c]) < 0.01;
          if (same) return true;
        }
        return false;
      };
      const auto touched = [&](size_t p) {
        for (const manifold::Box& r : regions) {
          bool in = true;
          for (int c = 0; c < 3; ++c) in = in && box[p][c] >= r.min[c] - 0.5 && box[p][c + 3] <= r.max[c] + 0.5;
          if (in) return true;
        }
        return false;
      };
      for (size_t f = 0; f < m.faceCount(); ++f) {
        const size_t p = parts.part[f];
        // (A piece with no volume at all, a few triangles folded flat when the body was
        // rounded to float, goes wherever it is: it is not geometry.)
        // (Nor does a speck under a hundredth of a cubic millimetre that was not the model's own:
        // the solid library makes one where a body's skins cut through each other.)
        if (p != biggest && ((std::fabs(vol[p]) < 1.0 && touched(p) && !wasThere(p)) || (std::fabs(vol[p]) < 1e-4 && parts.sizes[p] <= 16) || (std::fabs(vol[p]) < 0.01 && !wasThere(p)))) drop[f] = 1, ++dropped;
      }
      if (std::getenv("ANVIL_DEBUG")) {
        std::vector<uint8_t> told(parts.sizes.size(), 0);
        for (size_t f = 0; f < m.faceCount(); ++f) {
          const size_t p = parts.part[f];
          if (!drop[f] || told[p]) continue;
          told[p] = 1;
          std::fprintf(stderr, "speck: %d triangles, %.4f mm3, %.2f %.2f %.2f .. %.2f %.2f %.2f\n", parts.sizes[p], vol[p], box[p][0], box[p][1], box[p][2], box[p][3], box[p][4], box[p][5]);
        }  // (by volume only: a real skin can be a few large triangles)
      }
      if (dropped) {
        std::vector<uint32_t> keep;
        for (size_t f = 0; f < m.faceCount(); ++f)
          if (!drop[f]) keep.insert(keep.end(), {m.idx[f * 3], m.idx[f * 3 + 1], m.idx[f * 3 + 2]});
        m = compact(m.pos, keep).mesh;
        crumbs += dropped;
      }
    }
  }
  return m;
}
/** finishSolid, for the other steps that cut solids (unpost.cpp). */
Mesh finishedSolid(const Manifold& body, int& crumbs, const std::vector<manifold::Box>& regions, const Mesh* before) { return finishSolid(body, crumbs, regions, before); }
/** The same with every triangle the cuts did not reach left as it was, to the last bit (windowseat.cpp). */
Mesh finishedAsIs(const Manifold& body, int& crumbs, const std::vector<manifold::Box>& regions, const Mesh* before) { return finishSolid(body, crumbs, regions, before, 0); }

// Measure along the surface (Anvil 2.0): the shortest way over the body from
// one point to another, along the mesh's edges, each cut short by going
// across the triangles beside it (a path along edges alone runs long on a
// coarse mesh: the straightened path is measured). Answers the length and the
// path's points.
QueryOut alongSurface(const Mesh& mesh, const nlohmann::json& params) {
  const V3 a{params["from"][0].get<double>(), params["from"][1].get<double>(), params["from"][2].get<double>()};
  const V3 b{params["to"][0].get<double>(), params["to"][1].get<double>(), params["to"][2].get<double>()};
  const size_t V = mesh.vertexCount(), F = mesh.faceCount();
  const auto P = [&](uint32_t v) { return V3{mesh.pos[v * 3], mesh.pos[v * 3 + 1], mesh.pos[v * 3 + 2]}; };
  const auto dist = [](const V3& p, const V3& q) { return std::sqrt((p[0] - q[0]) * (p[0] - q[0]) + (p[1] - q[1]) * (p[1] - q[1]) + (p[2] - q[2]) * (p[2] - q[2])); };
  // Each corner's facing (area-weighted), so the path keeps to the side clicked.
  std::vector<V3> N(V, V3{0, 0, 0});
  std::vector<double> edgeLens;
  for (size_t f = 0; f < F; ++f) {
    const uint32_t i = mesh.idx[f * 3], j = mesh.idx[f * 3 + 1], k = mesh.idx[f * 3 + 2];
    const V3 pi = P(i), pj = P(j), pk = P(k);
    const V3 n = cross({pj[0] - pi[0], pj[1] - pi[1], pj[2] - pi[2]}, {pk[0] - pi[0], pk[1] - pi[1], pk[2] - pi[2]});
    for (uint32_t v : {i, j, k})
      for (int d = 0; d < 3; ++d) N[v][d] += n[d];
    if (f % 7 == 0) edgeLens.push_back(dist(pi, pj));
  }
  for (V3& n : N) n = unit(n);
  const auto dot3 = [](const V3& p, const V3& q) { return p[0] * q[0] + p[1] * q[1] + p[2] * q[2]; };
  const bool hasNa = params.contains("fromNormal"), hasNb = params.contains("toNormal");
  const V3 na = hasNa ? unit(V3{params["fromNormal"][0].get<double>(), params["fromNormal"][1].get<double>(), params["fromNormal"][2].get<double>()}) : V3{0, 0, 0};
  const V3 nb = hasNb ? unit(V3{params["toNormal"][0].get<double>(), params["toNormal"][1].get<double>(), params["toNormal"][2].get<double>()}) : V3{0, 0, 0};
  uint32_t va = 0, vb = 0;
  double da = INFINITY, db = INFINITY;
  for (uint32_t v = 0; v < V; ++v) {
    const double x = dist(P(v), a), y = dist(P(v), b);
    if (x < da && (!hasNa || dot3(N[v], na) > 0.2)) da = x, va = v;
    if (y < db && (!hasNb || dot3(N[v], nb) > 0.2)) db = y, vb = v;
  }
  std::vector<std::vector<uint32_t>> nbr(V);
  for (size_t f = 0; f < F; ++f)
    for (int k = 0; k < 3; ++k) {
      const uint32_t p = mesh.idx[f * 3 + k], q = mesh.idx[f * 3 + (k + 1) % 3];
      nbr[p].push_back(q), nbr[q].push_back(p);
    }
  // Bridges over seams: a model's surface is often several pieces, or pieces
  // crossing each other, not joined by edges. Close corners facing the same
  // way are linked, so the path can cross a seam instead of going round it.
  // (A wall's other side faces the other way, so it is never linked.)
  if (!edgeLens.empty()) {
    std::nth_element(edgeLens.begin(), edgeLens.begin() + edgeLens.size() / 2, edgeLens.end());
    const double reach = std::max(1e-3, 1.5 * edgeLens[edgeLens.size() / 2]);
    std::unordered_map<int64_t, std::vector<uint32_t>> cells;
    const auto key = [&](int64_t x, int64_t y, int64_t z) { return (x * 73856093) ^ (y * 19349663) ^ (z * 83492791); };
    const auto cellOf = [&](double c) { return (int64_t)std::floor(c / reach); };
    for (uint32_t v = 0; v < V; ++v) cells[key(cellOf(P(v)[0]), cellOf(P(v)[1]), cellOf(P(v)[2]))].push_back(v);
    for (uint32_t v = 0; v < V; ++v) {
      const V3 p = P(v);
      const int64_t cx = cellOf(p[0]), cy = cellOf(p[1]), cz = cellOf(p[2]);
      for (int64_t dx = -1; dx <= 1; ++dx)
        for (int64_t dy = -1; dy <= 1; ++dy)
          for (int64_t dz = -1; dz <= 1; ++dz) {
            const auto it = cells.find(key(cx + dx, cy + dy, cz + dz));
            if (it == cells.end()) continue;
            for (uint32_t w : it->second)
              if (w > v && dist(p, P(w)) <= reach && dot3(N[v], N[w]) > 0.7) nbr[v].push_back(w), nbr[w].push_back(v);
          }
    }
  }
  std::vector<double> d(V, INFINITY);
  std::vector<uint32_t> from(V, UINT32_MAX);
  using QE = std::pair<double, uint32_t>;
  std::priority_queue<QE, std::vector<QE>, std::greater<QE>> pq;
  d[va] = 0, pq.push({0, va});
  while (!pq.empty()) {
    const auto [dv, v] = pq.top();
    pq.pop();
    if (dv > d[v]) continue;
    if (v == vb) break;
    for (uint32_t w : nbr[v]) {
      const double nd = dv + dist(P(v), P(w));
      if (nd < d[w]) d[w] = nd, from[w] = v, pq.push({nd, w});
    }
  }
  QueryOut q;
  if (!std::isfinite(d[vb])) {
    q.value = {{"error", "The two points are not joined over the surface (on different pieces)."}};
    return q;
  }
  std::vector<V3> path;
  for (uint32_t v = vb; v != UINT32_MAX; v = from[v]) path.push_back(P(v));
  std::reverse(path.begin(), path.end());
  path.front() = a, path.back() = b;
  // Straightened: each inner point pulled towards the line between its neighbours, staying
  // on the surface (kept close to where it was), a few times over.
  const MeshBVH bvh(mesh.pos, mesh.idx);
  for (int it = 0; it < 40; ++it)
    for (size_t i = 1; i + 1 < path.size(); ++i) {
      const V3 m{(path[i - 1][0] + path[i + 1][0]) / 2, (path[i - 1][1] + path[i + 1][1]) / 2, (path[i - 1][2] + path[i + 1][2]) / 2};
      const V3 t{path[i][0] * 0.5 + m[0] * 0.5, path[i][1] * 0.5 + m[1] * 0.5, path[i][2] * 0.5 + m[2] * 0.5};
      // (Only a short way: on a thin wall the far skin is near too.)
      const double seg = std::min(dist(path[i], path[i - 1]), dist(path[i], path[i + 1]));
      const auto h = bvh.closestPointToPoint(t, std::max(0.05, 0.5 * seg));
      if (h && dist(h->point, path[i]) < seg) path[i] = h->point;
    }
  double len = 0;
  for (size_t i = 1; i < path.size(); ++i) len += dist(path[i - 1], path[i]);
  std::vector<float> pts;
  for (const V3& p : path) pts.insert(pts.end(), {(float)p[0], (float)p[1], (float)p[2]});
  q.value = {{"length", len}, {"edges", d[vb]}, {"straight", dist(a, b)}};
  q.buffers.push_back(bufferOf(pts));
  return q;
}


// Find the part (Anvil 2.0), for Cut off: a mirror, a wing, a scoop is the
// outer skin round the click up to the crease where it joins the body. The
// creases are where a ball of radius r cannot reach (the body closed with the
// ball, as Panel lines finds its grooves, but every concave corner counts,
// not only long narrow ones). The skin is flooded from the click and stops at
// them; the joint is the crease round what was flooded, and the cut is the
// plane through the joint, facing the part (the side that goes).
QueryOut findPart(const Mesh& mesh, const nlohmann::json& params) {
  {
    static std::once_flag once;
    std::call_once(once, [] { openvdb::initialize(); });
  }
  QueryOut q;
  const double r = std::clamp(params.value("radius", 0.6), 0.2, 3.0), minDepth = params.value("min", 0.05);
  const auto v3 = [](const nlohmann::json& j) { return V3{j[0].get<double>(), j[1].get<double>(), j[2].get<double>()}; };
  const V3 click = v3(params["at"]);
  const bool hasN = params.contains("normal");
  const V3 cn = hasN ? unit(v3(params["normal"])) : V3{0, 0, 0};
  const size_t V = mesh.vertexCount(), F = mesh.faceCount();
  const auto P = [&](uint32_t v) { return V3{mesh.pos[v * 3], mesh.pos[v * 3 + 1], mesh.pos[v * 3 + 2]}; };
  // The creases: corners of the outer skin under the ball's surface.
  const double h = std::clamp(r / 5, 0.03, 0.1);
  const auto xf = openvdb::math::Transform::createLinearTransform(h);
  std::vector<openvdb::Vec3s> pts(V);
  for (size_t v = 0; v < V; ++v) pts[v] = {mesh.pos[v * 3], mesh.pos[v * 3 + 1], mesh.pos[v * 3 + 2]};
  std::vector<openvdb::Vec3I> tris(F);
  for (size_t f = 0; f < F; ++f) tris[f] = openvdb::Vec3I(mesh.idx[f * 3], mesh.idx[f * 3 + 1], mesh.idx[f * 3 + 2]);
  auto grid = openvdb::tools::meshToLevelSet<openvdb::FloatGrid>(*xf, pts, tris, float(r / h + 3));
  auto closed = openvdb::tools::levelSetRebuild(*grid, float(r), 3.0f, float(r / h + 3), xf.get());
  const auto& tree = closed->tree();
  const std::vector<int8_t> skin = classifySkins(mesh.pos, mesh.idx, RayCaster(mesh.pos, mesh.idx));
  std::vector<uint8_t> crease(V, 0);
  tbb::parallel_for(size_t(0), V, [&](size_t v) {
    const openvdb::Vec3d p = xf->worldToIndex(openvdb::Vec3d(mesh.pos[v * 3], mesh.pos[v * 3 + 1], mesh.pos[v * 3 + 2]));
    if (-((double)openvdb::tools::BoxSampler::sample(tree, p) + r) > minDepth) crease[v] = 1;
  });
  // The face clicked: the nearest outer face facing the same way.
  const auto faceNormal = [&](size_t f) {
    const V3 a = P(mesh.idx[f * 3]), b = P(mesh.idx[f * 3 + 1]), c = P(mesh.idx[f * 3 + 2]);
    return cross({b[0] - a[0], b[1] - a[1], b[2] - a[2]}, {c[0] - a[0], c[1] - a[1], c[2] - a[2]});
  };
  int64_t seed = -1;
  double best = INFINITY, outerArea = 0;
  for (size_t f = 0; f < F; ++f) {
    if (skin[f] != 1) continue;
    const V3 n = faceNormal(f);
    outerArea += 0.5 * std::sqrt(dot(n, n));
    if (hasN && dot(unit(n), cn) < 0.2) continue;
    V3 c{0, 0, 0};
    for (int k = 0; k < 3; ++k)
      for (int d = 0; d < 3; ++d) c[d] += mesh.pos[mesh.idx[f * 3 + k] * 3 + d] / 3;
    const double dd = dot({c[0] - click[0], c[1] - click[1], c[2] - click[2]}, {c[0] - click[0], c[1] - click[1], c[2] - click[2]});
    if (dd < best) best = dd, seed = (int64_t)f;
  }
  if (seed < 0) {
    q.value = {{"error", "No outside surface where you clicked: click on the part itself."}};
    return q;
  }
  // The outer skin in panels: flooded between the creases, then each crease
  // face given to the nearest panel, so every outer face is in one panel and
  // the panels meet along the creases.
  const EdgePairs ep = pairEdges(mesh.idx, V, &mesh.pos);
  const auto onCrease = [&](size_t f) { return crease[mesh.idx[f * 3]] || crease[mesh.idx[f * 3 + 1]] || crease[mesh.idx[f * 3 + 2]]; };
  const auto nextFace = [&](size_t f, int e) -> int64_t {
    const int32_t tw = ep.twins[f * 3 + e];
    return tw < 0 ? -1 : tw / 3;
  };
  std::vector<int32_t> label(F, -1);
  std::vector<double> farea(F, 0);
  for (size_t f = 0; f < F; ++f)
    if (skin[f] == 1) {
      const V3 n = faceNormal(f);
      farea[f] = 0.5 * std::sqrt(dot(n, n));
    }
  int panels = 0;
  std::vector<uint32_t> st;
  for (size_t f0 = 0; f0 < F; ++f0) {
    if (skin[f0] != 1 || label[f0] >= 0 || onCrease(f0)) continue;
    label[f0] = panels, st.push_back((uint32_t)f0);
    while (!st.empty()) {
      const uint32_t f = st.back();
      st.pop_back();
      for (int e = 0; e < 3; ++e) {
        const int64_t g = nextFace(f, e);
        if (g < 0 || label[g] >= 0 || skin[g] != 1 || onCrease((size_t)g)) continue;
        label[g] = panels, st.push_back((uint32_t)g);
      }
    }
    ++panels;
  }
  {
    std::queue<uint32_t> bq;
    for (size_t f = 0; f < F; ++f)
      if (label[f] >= 0) bq.push((uint32_t)f);
    while (!bq.empty()) {
      const uint32_t f = bq.front();
      bq.pop();
      for (int e = 0; e < 3; ++e) {
        const int64_t g = nextFace(f, e);
        // (Crease faces whatever skin they are on: a mirror's stalk, shaded by
        // the mirror, may not count as outer skin, but it joins the panels.)
        if (g < 0 || label[g] >= 0 || !(skin[g] == 1 || onCrease((size_t)g))) continue;
        label[g] = label[f], bq.push((uint32_t)g);
      }
    }
  }
  const int seedPanel = label[seed];
  if (seedPanel < 0) {
    q.value = {{"error", "No outside surface where you clicked: click on the part itself."}};
    return q;
  }
  // Each panel's area, and the length of crease it shares with each other panel.
  std::vector<double> parea(panels, 0);
  for (size_t f = 0; f < F; ++f)
    if (label[f] >= 0) parea[label[f]] += farea[f];
  std::vector<std::unordered_map<int, double>> border(panels);
  for (size_t f = 0; f < F; ++f) {
    if (label[f] < 0) continue;
    for (int e = 0; e < 3; ++e) {
      const int64_t g = nextFace(f, e);
      if (g < 0 || label[g] < 0 || label[g] == label[f]) continue;
      const V3 p = P(mesh.idx[f * 3 + e]), r2 = P(mesh.idx[f * 3 + (e + 1) % 3]);
      border[label[f]][label[g]] += 0.5 * std::sqrt(dot({r2[0] - p[0], r2[1] - p[1], r2[2] - p[2]}, {r2[0] - p[0], r2[1] - p[1], r2[2] - p[2]}));
    }
  }
  // The part: panels grown out from the one clicked, each time taking the
  // neighbour that leaves the shortest joint for the size; of all the sets on
  // the way, the one whose joint is shortest for its size (a spoiler's top
  // alone has a long rim; with its sides and underside only its base is left).
  std::vector<uint8_t> inS(panels, 0);
  inS[seedPanel] = 1;
  double A = parea[seedPanel], L = 0;
  for (const auto& [o, len] : border[seedPanel]) L += len;
  const auto ratio = [](double l, double a) { return l / std::sqrt(std::max(a, 1e-9)); };
  double bestR = L > 0 ? ratio(L, A) : INFINITY;
  std::vector<int> order{seedPanel};
  size_t bestN = 1;
  for (int step = 0; step < 200; ++step) {
    int pick = -1;
    double pickR = INFINITY, pickL = 0;
    std::unordered_map<int, uint8_t> seenN;
    for (int s2 : order)
      for (const auto& [o, len] : border[s2]) {
        if (inS[o] || seenN.count(o)) continue;
        seenN[o] = 1;
        if (A + parea[o] > 0.2 * outerArea) continue;
        // The joint after taking it: its own borders, less those with the set.
        double nl = L;
        for (const auto& [o2, l2] : border[o]) nl += inS[o2] ? -l2 : l2;
        const double rr = ratio(nl, A + parea[o]);
        if (rr < pickR) pickR = rr, pick = o, pickL = nl;
      }
    if (pick < 0) break;
    inS[pick] = 1, order.push_back(pick), A += parea[pick], L = pickL;
    if (L <= 1e-9) break;  // (a loose piece: nothing joins it)
    if (ratio(L, A) < bestR) bestR = ratio(L, A), bestN = order.size();
  }
  std::fill(inS.begin(), inS.end(), 0);
  for (size_t i = 0; i < bestN; ++i) inS[order[i]] = 1;
  std::vector<uint8_t> part(F, 0), joint(F, 0);
  double area = 0;
  for (size_t f = 0; f < F; ++f)
    if (label[f] >= 0 && inS[label[f]]) part[f] = 1, area += farea[f];
  // The joint: the part's faces along a neighbour that stays.
  for (size_t f = 0; f < F; ++f) {
    if (!part[f]) continue;
    for (int e = 0; e < 3; ++e) {
      const int64_t g = nextFace(f, e);
      if (g >= 0 && label[g] >= 0 && !part[g]) joint[f] = 1;
    }
  }
  if (!std::isfinite(bestR) || area > 0.2 * outerArea) {
    q.value = {{"error", "No joint found round what you clicked (it runs on into the body): place the plane by hand."}, {"share", area / outerArea}};
    return q;
  }
  // The joint's corners: the plane through them (the two widest ways across it lie in the plane).
  std::vector<V3> ring;
  {
    std::vector<uint8_t> seen(V, 0);
    for (size_t f = 0; f < F; ++f)
      if (joint[f])
        for (int k = 0; k < 3; ++k) {
          const uint32_t v = mesh.idx[f * 3 + k];
          if (!seen[v]) seen[v] = 1, ring.push_back(P(v));
        }
  }
  if (ring.size() < 4) {
    q.value = {{"error", "No joint found round what you clicked: place the plane by hand."}};
    return q;
  }
  V3 m{0, 0, 0};
  for (const V3& p : ring)
    for (int d = 0; d < 3; ++d) m[d] += p[d] / ring.size();
  double C[3][3] = {{0, 0, 0}, {0, 0, 0}, {0, 0, 0}};
  for (const V3& p : ring)
    for (int i = 0; i < 3; ++i)
      for (int j = 0; j < 3; ++j) C[i][j] += (p[i] - m[i]) * (p[j] - m[j]);
  const auto mul = [&](const V3& e) { return V3{C[0][0] * e[0] + C[0][1] * e[1] + C[0][2] * e[2], C[1][0] * e[0] + C[1][1] * e[1] + C[1][2] * e[2], C[2][0] * e[0] + C[2][1] * e[1] + C[2][2] * e[2]}; };
  V3 e1{1, 0.6, 0.3};
  for (int it = 0; it < 60; ++it) e1 = unit(mul(e1));
  V3 e2 = unit(cross(e1, {0.3, 0.5, 1}));
  for (int it = 0; it < 60; ++it) {
    V3 n = mul(e2);
    const double t = dot(n, e1);
    e2 = unit({n[0] - t * e1[0], n[1] - t * e1[1], n[2] - t * e1[2]});
  }
  V3 normal = unit(cross(e1, e2));
  // Facing the part: the side that goes.
  V3 pc{0, 0, 0};
  double pn = 0;
  for (size_t f = 0; f < F; ++f)
    if (part[f])
      for (int k = 0; k < 3; ++k) {
        for (int d = 0; d < 3; ++d) pc[d] += mesh.pos[mesh.idx[f * 3 + k] * 3 + d];
        pn += 1;
      }
  for (double& c : pc) c /= pn;
  const V3 out = unit({pc[0] - m[0], pc[1] - m[1], pc[2] - m[2]});
  if (dot(out, normal) < 0) normal = {-normal[0], -normal[1], -normal[2]};
  // A joint that is not a flat ring (a thin neck all along, a stalk) does not
  // give its plane by itself: then the plane faces from the joint to the part.
  double r1 = 0, r2 = 0, rb = 0;
  for (const V3& p : ring) {
    const V3 d{p[0] - m[0], p[1] - m[1], p[2] - m[2]};
    r1 = std::max(r1, std::abs(dot(d, e1))), r2 = std::max(r2, std::abs(dot(d, e2))), rb = std::max(rb, std::abs(dot(d, normal)));
  }
  if (dot(out, out) > 0 && rb > 0.5 * std::min(r1, r2)) {
    normal = out;
    e1 = unit(cross(normal, std::abs(normal[2]) < 0.9 ? V3{0, 0, 1} : V3{1, 0, 0}));
    e2 = cross(normal, e1);
  }
  // Just past the joint's highest point, on the part's side: the plane cuts
  // the part off all round and never into the body (where the joint is not
  // flat, the low side keeps a short stub).
  double off = 0, top = -INFINITY;
  for (const V3& p : ring) {
    const double t = dot({p[0] - m[0], p[1] - m[1], p[2] - m[2]}, normal);
    off = std::max(off, std::abs(t)), top = std::max(top, t);
  }
  for (int d = 0; d < 3; ++d) m[d] += normal[d] * (top + 0.05);
  // Big enough for the part where the plane cuts it.
  double a1 = 0, a2 = 0;
  const auto widen = [&](const V3& p) {
    const V3 d{p[0] - m[0], p[1] - m[1], p[2] - m[2]};
    a1 = std::max(a1, std::abs(dot(d, e1))), a2 = std::max(a2, std::abs(dot(d, e2)));
  };
  for (const V3& p : ring)
    if (std::abs(dot({p[0] - m[0], p[1] - m[1], p[2] - m[2]}, normal)) <= 0.5) widen(p);
  for (size_t f = 0; f < F; ++f)
    if (part[f])
      for (int k = 0; k < 3; ++k) {
        const V3 p = P(mesh.idx[f * 3 + k]);
        if (std::abs(dot({p[0] - m[0], p[1] - m[1], p[2] - m[2]}, normal)) <= 0.5) widen(p);
      }
  if (!(a1 > 0) || !(a2 > 0))
    for (const V3& p : ring) widen(p);
  q.value = {{"at", {m[0], m[1], m[2]}}, {"normal", {normal[0], normal[1], normal[2]}}, {"up", {e1[0], e1[1], e1[2]}}, {"w", 2 * a1 * 1.15 + 1}, {"h", 2 * a2 * 1.15 + 1},  // (the width along up, as the page has it)
            
             {"faces", (int)std::count(part.begin(), part.end(), 1)}, {"share", area / outerArea}, {"bend", off}};
  return q;
}

}  // namespace anvil
