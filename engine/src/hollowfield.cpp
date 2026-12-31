// The body-field Hollow (Anvil 2.0, purely in the engine; no link to Stepped, Clay,
// Classic or Shell). For CAD-style bodies first.
//
//  1. The wrap: on a coarse grid round the car, air a ball can reach from outside is
//     outside; air a ball fits in but cannot reach (behind windows, under the floor line)
//     is a hollow of the car. Air in between goes to whichever is nearer. So a cabin seen
//     through a window is the car's inside, while a dip, a crease or the gap under a
//     spoiler stays outside, and a body with no glass and an open top keeps its cockpit.
//  2. The outer skin: the model's faces with outside air in front and the car behind.
//     Its rims are the openings (windows, the underside, the wheel arches as the body has
//     them, vents), listed.
//  3. The wall: every point behind the outer skin less than the wall from it; past an
//     opening's rim it stops on the plane square to the skin there.
//  4. One surface, meshed on a sparse grid, its corners put back on the original outside
//     (within about a grid cell's rounding); no joins.
//  The chassis only checks the tyres fit: it never cuts the body.

#include <algorithm>
#include <array>
#include <functional>
#include <chrono>
#include <cmath>
#include <cstdio>
#include <string>
#include <unordered_map>
#include <vector>

#include <deque>
#include <memory>
#include <mutex>
#include <manifold/manifold.h>
#include <openvdb/openvdb.h>
#include <openvdb/tools/MeshToVolume.h>
#include <openvdb/tools/VolumeToMesh.h>
#include <openvdb/tree/LeafManager.h>

#include "bvh.h"
#include "rays.h"
#include "mesh.h"
#include "roundhollow.h"
#include "skinrefine.h"
#include "skins.h"
#include "steps.h"
#include "stoplong.h"
#include "tape.h"

namespace anvil {

namespace {
using V3 = std::array<double, 3>;
inline V3 vsub(const V3& a, const V3& b) { return {a[0] - b[0], a[1] - b[1], a[2] - b[2]}; }
inline double vdot(const V3& a, const V3& b) { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; }
inline V3 vcross(const V3& a, const V3& b) { return {a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]}; }
inline V3 vunit(const V3& a) {
  const double l = std::sqrt(vdot(a, a));
  return l > 0 ? V3{a[0] / l, a[1] / l, a[2] / l} : V3{0, 0, 0};
}
inline uint64_t ekey(uint32_t a, uint32_t b) { return a < b ? (uint64_t(a) << 32) | b : (uint64_t(b) << 32) | a; }

// Squared distance (in cells) from every cell to the nearest seed: Felzenszwalb and
// Huttenlocher's exact transform, one axis at a time, lines in parallel.
struct Dims {
  int nx, ny, nz;
  size_t at(int i, int j, int k) const { return (size_t(k) * ny + j) * nx + i; }
  size_t count() const { return size_t(nx) * ny * nz; }
};
constexpr float kFar = 1e20f;
void dt1(std::vector<double>& f, std::vector<double>& d, std::vector<int>& v, std::vector<double>& z, int n) {
  int k = 0;
  v[0] = 0, z[0] = -1e30, z[1] = 1e30;
  const auto cross = [&](int q, int p) { return ((f[q] + double(q) * q) - (f[p] + double(p) * p)) / (2.0 * q - 2.0 * p); };
  for (int q = 1; q < n; ++q) {
    double sx = cross(q, v[k]);
    while (sx <= z[k]) --k, sx = cross(q, v[k]);
    ++k;
    v[k] = q, z[k] = sx, z[k + 1] = 1e30;
  }
  k = 0;
  for (int q = 0; q < n; ++q) {
    while (z[k + 1] < q) ++k;
    d[q] = double(q - v[k]) * (q - v[k]) + f[v[k]];
  }
}
std::vector<float> edt(const std::vector<uint8_t>& seed, const Dims& g) {
  std::vector<float> o(g.count());
  for (size_t i = 0; i < o.size(); ++i) o[i] = seed[i] ? 0.f : kFar;
  const auto pass = [&](int n, int la, int lb, auto idxOf) {
    parallelFor(0, la * lb, [&](int line) {
      std::vector<double> f(n), d(n), z(n + 1);
      std::vector<int> v(n);
      const int a = line % la, b = line / la;
      for (int q = 0; q < n; ++q) f[q] = o[idxOf(q, a, b)];
      dt1(f, d, v, z, n);
      for (int q = 0; q < n; ++q) o[idxOf(q, a, b)] = float(std::min(d[q], double(kFar)));
    });
  };
  pass(g.nx, g.ny, g.nz, [&](int q, int a, int b) { return g.at(q, a, b); });
  pass(g.ny, g.nx, g.nz, [&](int q, int a, int b) { return g.at(a, q, b); });
  pass(g.nz, g.nx, g.ny, [&](int q, int a, int b) { return g.at(a, b, q); });
  return o;
}
// Cells reachable from the grid's border through cells that pass ok (six neighbours).
template <class Ok>
std::vector<uint8_t> fromBorder(const Dims& g, Ok ok) {
  std::vector<uint8_t> in(g.count(), 0);
  std::vector<size_t> stack;
  for (int k = 0; k < g.nz; ++k)
    for (int j = 0; j < g.ny; ++j)
      for (int i = 0; i < g.nx; ++i) {
        if (i && j && k && i < g.nx - 1 && j < g.ny - 1 && k < g.nz - 1) continue;
        const size_t c = g.at(i, j, k);
        if (ok(c) && !in[c]) in[c] = 1, stack.push_back(c);
      }
  const long sx = 1, sy = g.nx, sz = long(g.nx) * g.ny;
  for (size_t turn = 0; !stack.empty(); ++turn) {
    if (turn % 1000000 == 0) stopPoint();
    const size_t c = stack.back();
    stack.pop_back();
    const int i = int(c % g.nx), j = int((c / g.nx) % g.ny), k = int(c / sz);
    const auto go = [&](bool inside, long step) {
      if (!inside) return;
      const size_t n = size_t(long(c) + step);
      if (!in[n] && ok(n)) in[n] = 1, stack.push_back(n);
    };
    go(i > 0, -sx), go(i < g.nx - 1, sx), go(j > 0, -sy), go(j < g.ny - 1, sy), go(k > 0, -sz), go(k < g.nz - 1, sz);
  }
  return in;
}
}  // namespace

StepOut applyReduceNew(const Mesh& mesh, const nlohmann::json& params, const Tape& tape);
StepOut applyReduceNewHolding(const Mesh& mesh, const nlohmann::json& params, const std::vector<uint8_t>& keep);
// Fewer triangles where the surface is flat, moving nothing more than a hair (tol); the
// inside, which nobody sees, looser (innerTol), every corner on the outside held (nearSkin:
// whether a point lies within a distance of the outer skin). In slices along the car.
void thinTriangles(Mesh& m, double tol, double innerTol, const std::function<bool(const std::array<double, 3>&, double)>& nearSkin, double holdBelow) {
  const auto ekey = [](uint32_t a, uint32_t b) { return a < b ? (uint64_t(a) << 32) | b : (uint64_t(b) << 32) | a; };
  // separate corners at the very same spot are set a hair apart first, towards their own
  // faces: the slices are joined back by the place of their cut edges' corners, and two such
  // corners would be joined into one (its edges then shared by more than two triangles)
  {
    std::unordered_map<std::string, uint32_t> at;
    std::vector<uint32_t> dup;
    for (uint32_t v = 0; v < m.vertexCount(); ++v)
      if (!at.emplace(std::string(reinterpret_cast<const char*>(&m.pos[size_t(v) * 3]), 12), v).second) dup.push_back(v);
    if (!dup.empty()) {
      std::vector<uint8_t> isDup(m.vertexCount(), 0);
      for (uint32_t v : dup) isDup[v] = 1;
      std::vector<std::array<double, 3>> toward(m.vertexCount(), {0, 0, 0});
      for (size_t t = 0; t < m.faceCount(); ++t)
        for (int k = 0; k < 3; ++k) {
          const uint32_t v = m.idx[t * 3 + k];
          if (!isDup[v]) continue;
          for (int c = 0; c < 3; ++c) toward[v][c] += (double(m.pos[size_t(m.idx[t * 3]) * 3 + c]) + m.pos[size_t(m.idx[t * 3 + 1]) * 3 + c] + m.pos[size_t(m.idx[t * 3 + 2]) * 3 + c]) / 3.0 - m.pos[size_t(v) * 3 + c];
        }
      for (uint32_t v : dup) {
        const double l = std::sqrt(toward[v][0] * toward[v][0] + toward[v][1] * toward[v][1] + toward[v][2] * toward[v][2]);
        if (l > 0)
          for (int c = 0; c < 3; ++c) m.pos[size_t(v) * 3 + c] += float(2e-4 * toward[v][c] / l);
      }
    }
  }
  {
    if (tol > 0) {
      // in slices along the car, side by side; each slice's cut edges stay put, so the
      // slices fit back together exactly
      const size_t NF = m.faceCount();
      double xlo = INFINITY, xhi = -INFINITY;
      for (size_t v = 0; v < m.vertexCount(); ++v) xlo = std::min(xlo, double(m.pos[v * 3])), xhi = std::max(xhi, double(m.pos[v * 3]));
      const int K = std::max(1, std::min(24, int(NF / 150000)));
      std::vector<std::vector<uint32_t>> faces(K);
      for (size_t f = 0; f < NF; ++f) {
        const double cx = (m.pos[size_t(m.idx[f * 3]) * 3] + m.pos[size_t(m.idx[f * 3 + 1]) * 3] + m.pos[size_t(m.idx[f * 3 + 2]) * 3]) / 3.0;
        faces[std::min(K - 1, int((cx - xlo) / std::max(1e-9, xhi - xlo) * K))].push_back(uint32_t(f));
      }
      std::vector<Mesh> parts(K);
      parallelFor(0, K, [&](int k) {
        Mesh sub;
        std::unordered_map<uint32_t, uint32_t> map;
        for (uint32_t f : faces[k])
          for (int j = 0; j < 3; ++j) {
            const uint32_t v = m.idx[size_t(f) * 3 + j];
            auto it = map.find(v);
            if (it == map.end()) {
              it = map.emplace(v, uint32_t(sub.pos.size() / 3)).first;
              sub.pos.insert(sub.pos.end(), {m.pos[size_t(v) * 3], m.pos[size_t(v) * 3 + 1], m.pos[size_t(v) * 3 + 2]});
            }
            sub.idx.push_back(it->second);
          }
        if (sub.idx.empty()) return;
        if (std::isfinite(holdBelow)) {
          // (corners flattened onto the floor stay put: merged, flat bits there would touch)
          std::vector<uint8_t> low(sub.vertexCount(), 0);
          for (size_t v = 0; v < sub.vertexCount(); ++v) low[v] = sub.pos[v * 3 + 2] < holdBelow;
          parts[k] = applyReduceNewHolding(sub, {{"target", 0.02}, {"tolerance", tol}, {"sharp", true}, {"angle", 30}, {"lockOpen", K > 1}}, low).mesh;
        } else
          parts[k] = applyReduceNew(sub, {{"target", 0.02}, {"tolerance", tol}, {"sharp", true}, {"angle", 30}, {"lockOpen", K > 1}}, Tape{}).mesh;
        // the inner surface nobody sees needs no hair's accuracy: thinned again, looser,
        // every corner on the outside held where it is
        if (innerTol > tol) {
          Mesh& q = parts[k];
          std::vector<uint8_t> onSkin(q.vertexCount(), 0);
          for (size_t v = 0; v < q.vertexCount(); ++v) {
            onSkin[v] = nearSkin({q.pos[v * 3], q.pos[v * 3 + 1], q.pos[v * 3 + 2]}, 2 * tol) || q.pos[v * 3 + 2] < holdBelow;
          }
          q = applyReduceNewHolding(q, {{"target", 0.02}, {"tolerance", innerTol}, {"sharp", true}, {"angle", 30}, {"lockOpen", K > 1}}, onSkin).mesh;
        }
      });
      // back together: the cut edges' corners are the same numbers in both slices
      Mesh all;
      std::unordered_map<std::string, uint32_t> at;
      for (const Mesh& p : parts) {
        std::vector<uint32_t> id(p.vertexCount());
        // only the corners on a slice's cut edges are shared with the next slice
        std::unordered_map<uint64_t, int> use;
        for (size_t f = 0; f < p.faceCount(); ++f)
          for (int k = 0; k < 3; ++k) use[ekey(p.idx[f * 3 + k], p.idx[f * 3 + (k + 1) % 3])]++;
        std::vector<uint8_t> seam(p.vertexCount(), 0);
        for (const auto& [e, n] : use)
          if (n == 1) seam[e >> 32] = seam[e & 0xffffffffu] = 1;
        for (size_t v = 0; v < p.vertexCount(); ++v) {
          if (!seam[v] || K == 1) {
            id[v] = uint32_t(all.pos.size() / 3);
            all.pos.insert(all.pos.end(), {p.pos[v * 3], p.pos[v * 3 + 1], p.pos[v * 3 + 2]});
            continue;
          }
          const std::string key(reinterpret_cast<const char*>(&p.pos[v * 3]), 12);
          auto it = at.find(key);
          if (it == at.end()) {
            it = at.emplace(key, uint32_t(all.pos.size() / 3)).first;
            all.pos.insert(all.pos.end(), {p.pos[v * 3], p.pos[v * 3 + 1], p.pos[v * 3 + 2]});
          }
          id[v] = it->second;
        }
        for (uint32_t x : p.idx) all.idx.push_back(id[x]);
      }
      m = std::move(all);
    }
  }
}



// The wall at a point (Anvil 2.0): the set wall, towards `top` at the roof when
// Lighten the top is on, then the painted strokes on top (soft-edged, the last
// one wins), as Classic's thicknessAt does.
namespace {  // (this file's own: scanhollow.cpp has its own copy)
struct WallMap {
  double base, top = NAN, zmin = 0, zmax = 1;
  struct Stroke { double at[3], r, wall; };
  std::vector<Stroke> strokes;
  double most, least;
  WallMap(const nlohmann::json& params, double T, double z0, double z1) : base(T), zmin(z0), zmax(z1), most(T), least(T) {
    if (params.contains("top") && params["top"].is_number()) top = params["top"].get<double>(), most = std::max(most, top), least = std::min(least, top);
    if (params.contains("strokes") && params["strokes"].is_array())
      for (const auto& s : params["strokes"]) {
        if (!s.contains("at") || !s["at"].is_array() || s["at"].size() != 3) continue;
        Stroke k{{s["at"][0].get<double>(), s["at"][1].get<double>(), s["at"][2].get<double>()}, s.value("radius", 0.0), s.value("wall", T)};
        if (!(k.r > 0) || !(k.wall > 0)) continue;
        strokes.push_back(k), most = std::max(most, k.wall), least = std::min(least, k.wall);
      }
  }
  bool varies() const { return std::isfinite(top) || !strokes.empty(); }
  double at(const double* p) const {
    double t = base;
    if (std::isfinite(top)) t = base + (top - base) * std::clamp((p[2] - zmin) / std::max(zmax - zmin, 1e-6), 0.0, 1.0);
    for (const Stroke& s : strokes) {
      const double d = std::sqrt((p[0] - s.at[0]) * (p[0] - s.at[0]) + (p[1] - s.at[1]) * (p[1] - s.at[1]) + (p[2] - s.at[2]) * (p[2] - s.at[2]));
      if (d >= s.r) continue;
      const double x = d / s.r, w = 1 - x * x * (3 - 2 * x);
      t = t + (s.wall - t) * w;
    }
    return t;
  }
};
}  // namespace

StepOut applyScanHollow(const Mesh& mesh, const nlohmann::json& params);

namespace {
// How much of the model (by area) is a sheet thinner than limit: looked at from
// each face, both ways along its facing, the nearest other surface. A model that
// is already a thin open shell (a game rip, a printed-body scan) is mostly such sheets.
double thinSheetShare(const Mesh& mesh, double limit) {
  const RayCaster rc(mesh.pos, mesh.idx);
  const size_t F = mesh.faceCount(), step = std::max<size_t>(1, F / 40000);
  std::vector<double> thin((F + step - 1) / step, 0), all((F + step - 1) / step, 0);
  parallelFor(size_t(0), thin.size(), [&](size_t k) {
    const size_t f = k * step;
    const float *a = &mesh.pos[size_t(mesh.idx[f * 3]) * 3], *b = &mesh.pos[size_t(mesh.idx[f * 3 + 1]) * 3], *c = &mesh.pos[size_t(mesh.idx[f * 3 + 2]) * 3];
    const Vec3 e1{double(b[0]) - a[0], double(b[1]) - a[1], double(b[2]) - a[2]}, e2{double(c[0]) - a[0], double(c[1]) - a[1], double(c[2]) - a[2]};
    Vec3 n{e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]};
    const double L = std::sqrt(n[0] * n[0] + n[1] * n[1] + n[2] * n[2]);
    if (!(L > 1e-12)) return;
    for (double& x : n) x /= L;
    const Vec3 m{(double(a[0]) + b[0] + c[0]) / 3, (double(a[1]) + b[1] + c[1]) / 3, (double(a[2]) + b[2] + c[2]) / 3};
    const double eps = 1e-4;
    const double d1 = rc.first({m[0] + n[0] * eps, m[1] + n[1] * eps, m[2] + n[2] * eps}, n);
    const double d2 = rc.first({m[0] - n[0] * eps, m[1] - n[1] * eps, m[2] - n[2] * eps}, {-n[0], -n[1], -n[2]});
    all[k] = L / 2;
    if (std::min(d1, d2) < limit) thin[k] = L / 2;
  });
  double t = 0, a = 0;
  for (size_t k = 0; k < thin.size(); ++k) t += thin[k], a += all[k];
  return a > 0 ? t / a : 0;
}
}  // namespace

namespace {
// Parts of the model that float just off the body (a bumper, a headlamp set a
// hair away from it): the gap between their facing surfaces is filled, so they
// print joined rather than coming out as loose pieces. Each face of a part
// within gap of the body gives a solid: the face and its corners' nearest
// points on the body, hulled. Returns the model with the fills added (as
// closed shells of their own) and how many parts were joined.
Mesh bridgeParts(const Mesh& mesh, double gap, int& joined, manifold::Manifold* fillsOut = nullptr, bool byEdges = false) {
  joined = 0;
  const size_t NV = mesh.vertexCount(), F = mesh.faceCount();
  if (!F || gap <= 0) return mesh;
  if (byEdges) {
    // parts as surfaces joined by edges: a part that only touches the body along a line
    // or at a corner (a wing set flush on it) is a part of its own; each gets its own corners
    const Parts ps = partsOf(F, pairEdges(mesh.idx, NV, &mesh.pos).twins);
    Mesh split;
    std::unordered_map<uint64_t, uint32_t> id;
    for (size_t f = 0; f < F; ++f)
      for (int k = 0; k < 3; ++k) {
        const uint32_t v = mesh.idx[f * 3 + k];
        const uint64_t key = (uint64_t(ps.part[f]) << 32) | v;
        auto it = id.find(key);
        if (it == id.end()) {
          it = id.emplace(key, uint32_t(split.pos.size() / 3)).first;
          split.pos.insert(split.pos.end(), {mesh.pos[size_t(v) * 3], mesh.pos[size_t(v) * 3 + 1], mesh.pos[size_t(v) * 3 + 2]});
        }
        split.idx.push_back(it->second);
      }
    return bridgeParts(split, gap, joined, fillsOut, false), mesh;
  }
  // the parts: faces joined by corners at the same place
  std::vector<uint32_t> par(NV);
  for (uint32_t v = 0; v < NV; ++v) par[v] = v;
  const auto find = [&](uint32_t a) {
    while (par[a] != a) a = par[a] = par[par[a]];
    return a;
  };
  {
    std::unordered_map<std::string, uint32_t> at;
    for (uint32_t v = 0; v < NV && !fillsOut; ++v) {  // (the offset way's parts are by edges: never welded by place)
      const std::string k(reinterpret_cast<const char*>(&mesh.pos[size_t(v) * 3]), sizeof(float) * 3);
      const auto it = at.emplace(k, v).first;
      if (it->second != v) par[find(v)] = find(it->second);
    }
    for (size_t f = 0; f < F; ++f) {
      const uint32_t a = find(mesh.idx[f * 3]);
      par[find(mesh.idx[f * 3 + 1])] = a, par[find(mesh.idx[f * 3 + 2])] = a;
    }
  }
  // each part's extent: the body is the biggest; a part under half its size may be joined
  std::unordered_map<uint32_t, std::array<double, 6>> box;
  for (size_t f = 0; f < F; ++f)
    for (int k = 0; k < 3; ++k) {
      const uint32_t v = mesh.idx[f * 3 + k];
      auto it = box.find(find(v));
      if (it == box.end()) it = box.emplace(find(v), std::array<double, 6>{INFINITY, INFINITY, INFINITY, -INFINITY, -INFINITY, -INFINITY}).first;
      for (int c = 0; c < 3; ++c) it->second[c] = std::min(it->second[c], double(mesh.pos[size_t(v) * 3 + c])), it->second[c + 3] = std::max(it->second[c + 3], double(mesh.pos[size_t(v) * 3 + c]));
    }
  if (box.size() < 2) return mesh;
  const auto diag = [](const std::array<double, 6>& b) { return std::hypot(b[3] - b[0], b[4] - b[1], b[5] - b[2]); };
  uint32_t body = 0;
  double most = -1;
  for (const auto& [r, b] : box)
    if (diag(b) > most) most = diag(b), body = r;
  std::vector<uint32_t> bodyIdx;
  for (size_t f = 0; f < F; ++f)
    if (find(mesh.idx[f * 3]) == body) bodyIdx.insert(bodyIdx.end(), {mesh.idx[f * 3], mesh.idx[f * 3 + 1], mesh.idx[f * 3 + 2]});
  const MeshBVH bodyTree(mesh.pos, bodyIdx);
  std::vector<size_t> cand;
  for (size_t f = 0; f < F; ++f) {
    const uint32_t r = find(mesh.idx[f * 3]);
    if (r != body && diag(box.at(r)) < 0.5 * most) cand.push_back(f);
  }
  // each part's closest approach to the body: only the faces near it are filled (a
  // small joint where the part comes closest, not the whole gap round it)
  std::vector<double> cornerD(NV, INFINITY);
  std::vector<uint32_t> corners;  // (each corner once: one thread each)
  {
    std::vector<uint8_t> have(NV, 0);
    for (size_t f : cand)
      for (int k = 0; k < 3; ++k) {
        const uint32_t v = mesh.idx[f * 3 + k];
        if (!have[v]) have[v] = 1, corners.push_back(v);
      }
  }
  parallelFor(size_t(0), corners.size(), [&](size_t i) {
    const uint32_t v = corners[i];
    const float* p = &mesh.pos[size_t(v) * 3];
    const auto r = bodyTree.closestPointToPoint({p[0], p[1], p[2]}, gap);
    if (r) cornerD[v] = r->distance;
  });
  std::unordered_map<uint32_t, double> closest;
  for (size_t f : cand)
    for (int k = 0; k < 3; ++k) {
      const uint32_t r = find(mesh.idx[f * 3]);
      const double d = cornerD[mesh.idx[f * 3 + k]];
      const auto it = closest.find(r);
      if (it == closest.end() || d < it->second) closest[r] = d;
    }
  const double joint = 0.15;
  std::vector<manifold::Manifold> fills(cand.size());
  std::vector<uint32_t> partOf(cand.size(), UINT32_MAX);
  parallelFor(size_t(0), cand.size(), [&](size_t i) {
    const size_t f = cand[i];
    const uint32_t part = find(mesh.idx[f * 3]);
    const double reach = std::min(gap, closest.at(part) + joint);
    double dNear = INFINITY;
    for (int k = 0; k < 3; ++k) dNear = std::min(dNear, cornerD[mesh.idx[f * 3 + k]]);
    if (!(dNear <= reach)) return;  // a face at the part's closest approach
    // in pieces about 0.3 mm across (a long bracket's face reaches far past the
    // gap): each piece that lies close to the body all over is filled
    const float *A = &mesh.pos[size_t(mesh.idx[f * 3]) * 3], *B = &mesh.pos[size_t(mesh.idx[f * 3 + 1]) * 3], *C = &mesh.pos[size_t(mesh.idx[f * 3 + 2]) * 3];
    const double len = std::max({std::hypot(B[0] - A[0], B[1] - A[1], B[2] - A[2]), std::hypot(C[0] - B[0], C[1] - B[1], C[2] - B[2]), std::hypot(A[0] - C[0], A[1] - C[1], A[2] - C[2])});
    const int n = std::max(1, std::min(12, int(std::ceil(len / 0.3))));
    // each point of the split looked up once: where it lies on the body, if near
    std::vector<manifold::vec3> grid, onBody;
    std::vector<uint8_t> ok;
    const auto gi = [&](int u, int v) { return size_t(u) * (n + 1) + v; };
    grid.resize(size_t(n + 1) * (n + 1)), onBody.resize(grid.size()), ok.assign(grid.size(), 0);
    for (int u = 0; u <= n; ++u)
      for (int v = 0; u + v <= n; ++v) {
        const double w = double(n - u - v) / n, uu = double(u) / n, vv = double(v) / n;
        const manifold::vec3 p(A[0] * w + B[0] * uu + C[0] * vv, A[1] * w + B[1] * uu + C[1] * vv, A[2] * w + B[2] * uu + C[2] * vv);
        grid[gi(u, v)] = p;
        const auto r = bodyTree.closestPointToPoint({p.x, p.y, p.z}, gap);
        if (r) ok[gi(u, v)] = 1, onBody[gi(u, v)] = {r->point[0], r->point[1], r->point[2]};
      }
    std::vector<manifold::Manifold> mine;
    const auto piece = [&](size_t i0, size_t i1, size_t i2) {
      if (!ok[i0] || !ok[i1] || !ok[i2]) return;
      std::vector<manifold::vec3> pts{grid[i0], grid[i1], grid[i2], onBody[i0], onBody[i1], onBody[i2]};
      if (fillsOut) {  // (to be joined to the part and the body as solids: a hair into each,
        // across the gap, or for a part that touches the body, along the face's facing)
        manifold::vec3 fnrm = manifold::la::cross(grid[i1] - grid[i0], grid[i2] - grid[i0]);
        const double fl = std::sqrt(fnrm.x * fnrm.x + fnrm.y * fnrm.y + fnrm.z * fnrm.z);
        if (fl > 0) fnrm = fnrm / fl;
        for (int k = 0; k < 3; ++k) {
          manifold::vec3 d = pts[3 + k] - pts[k];
          const double l = std::sqrt(d.x * d.x + d.y * d.y + d.z * d.z);
          d = l > 0.01 ? d / l : fnrm;
          d = d * 0.05;
          pts[k] = pts[k] - d, pts[3 + k] = pts[3 + k] + d;
        }
      }
      manifold::Manifold h = manifold::Manifold::Hull(pts);
      if (!h.IsEmpty() && h.Volume() > 1e-9) mine.push_back(std::move(h));
    };
    for (int u = 0; u < n; ++u)
      for (int v = 0; u + v < n; ++v) {
        piece(gi(u, v), gi(u + 1, v), gi(u, v + 1));
        if (u + v + 2 <= n) piece(gi(u + 1, v), gi(u + 1, v + 1), gi(u, v + 1));
      }
    if (mine.empty()) return;
    fills[i] = finished(manifold::Manifold::BatchBoolean(mine, manifold::OpType::Add));
    partOf[i] = part;
  });
  std::vector<manifold::Manifold> keep;
  std::unordered_map<uint32_t, int> parts;
  for (size_t i = 0; i < fills.size(); ++i)
    if (partOf[i] != UINT32_MAX) keep.push_back(std::move(fills[i])), parts[partOf[i]] = 1;
  if (keep.empty()) return mesh;
  joined = int(parts.size());
  if (fillsOut) {
    *fillsOut = finished(manifold::Manifold::BatchBoolean(keep, manifold::OpType::Add));
    return mesh;
  }
  const manifold::MeshGL gl = finished(manifold::Manifold::BatchBoolean(keep, manifold::OpType::Add)).GetMeshGL();
  Mesh out = mesh;
  const uint32_t base = uint32_t(out.vertexCount());
  for (size_t v = 0; v < gl.NumVert(); ++v)
    for (int k = 0; k < 3; ++k) out.pos.push_back(gl.vertProperties[v * gl.numProp + k]);
  for (uint32_t t : gl.triVerts) out.idx.push_back(base + t);
  return out;
}
StepOut applyFieldHollowOn(const Mesh& mesh, const nlohmann::json& params);
}  // namespace

// Which faces the Wrap Hollow takes as the outer skin (+1 / -1 their outside side, 0 not).
std::vector<int8_t> wrapOuter(const Mesh& mesh, const nlohmann::json& params) {
  nlohmann::json p2 = params;
  p2["outsideOnly"] = true;
  p2["thinShell"] = "wrap";
  const StepOut o = applyFieldHollowOn(mesh, p2);
  std::vector<int8_t> out;
  for (const auto& x : o.info["outer"]) out.push_back(int8_t(x.get<int>()));
  return out;
}

// How much of the model (by area) is a sheet thinner than limit (see thinSheetShare).
double thinShellShare(const Mesh& mesh, double limit) { return thinSheetShare(mesh, limit); }

// The fills that join parts floating a hair off the body (see bridgeParts), as one solid.
manifold::Manifold partJoins(const Mesh& mesh, double gap, int& joined) {
  manifold::Manifold fills;
  bridgeParts(mesh, gap, joined, &fills, true);
  return fills;
}

StepOut applyFieldHollow(const Mesh& mesh, const nlohmann::json& params) {
  int joined = 0;
  const Mesh bridged = bridgeParts(mesh, params.value("joinGap", 0.5), joined);
  StepOut o = applyFieldHollowOn(bridged, params);
  o.info["joinedParts"] = joined;
  return o;
}

namespace {
StepOut applyFieldHollowOn(const Mesh& mesh, const nlohmann::json& params) {
  double thinShareSeen = 0;
  // A model that is already a thin open shell is built the Scan Hollow's way: Wrap's
  // outside-finding would take both faces of every sheet as the outside and barely
  // hollow it. Automatic unless asked ("wrap" or "scan").
  {
    const std::string how = params.value("thinShell", std::string("auto"));
    const double share = how == "scan" ? 1.0 : thinSheetShare(mesh, 0.6 * std::max(0.2, params.value("wall", 1.0)));
    if (how == "scan" || (how == "auto" && share > params.value("thinShellShare", 0.4))) {
      nlohmann::json p2 = params;
      p2["method"] = "scan";
      // (Wrap's Fine is a sixteenth of the wall, its Normal an eighth: the Scan way's own Fine and Normal)
      {
        const double T = std::max(0.2, params.value("wall", 1.0));
        p2["detail"] = params.contains("detail") ? T / 10 : T / 6;
      }
      StepOut o = applyScanHollow(mesh, p2);
      o.info["method"] = "field";
      o.info["builtAs"] = "scan";
      o.info["thinShare"] = share;
      return o;
    }
    thinShareSeen = share;
  }
  const auto t0 = std::chrono::steady_clock::now();
  nlohmann::json times = nlohmann::json::object();
  const auto lap = [&](const char* what) { stopPoint(), times[what] = std::round(std::chrono::duration<double>(std::chrono::steady_clock::now() - t0).count() * 10) / 10; };
  const double T = std::max(0.2, params.value("wall", 1.0));
  const double vox = std::clamp(params.value("detail", T / 8), 0.04, 0.4);

  {
    static bool once = (openvdb::initialize(), true);
    (void)once;
  }
  const size_t F = mesh.faceCount();
  if (F == 0) throw StepError("The body is empty: there is nothing to hollow.");
  std::vector<openvdb::Vec3s> mpts(mesh.vertexCount());
  for (size_t v = 0; v < mpts.size(); ++v) mpts[v] = openvdb::Vec3s(mesh.pos[v * 3], mesh.pos[v * 3 + 1], mesh.pos[v * 3 + 2]);
  std::vector<openvdb::Vec3I> mtris(F);
  for (size_t f = 0; f < F; ++f) mtris[f] = openvdb::Vec3I(mesh.idx[f * 3], mesh.idx[f * 3 + 1], mesh.idx[f * 3 + 2]);
  double lo[3] = {INFINITY, INFINITY, INFINITY}, hi[3] = {-INFINITY, -INFINITY, -INFINITY};
  for (size_t v = 0; v < mesh.vertexCount(); ++v)
    for (int k = 0; k < 3; ++k) lo[k] = std::min(lo[k], double(mesh.pos[v * 3 + k])), hi[k] = std::max(hi[k], double(mesh.pos[v * 3 + k]));
  // ---- 1. the wrap, on a coarse grid
  const double Rmax = std::max(2.0, params.value("cavityReach", 0.35 * std::min(hi[1] - lo[1], hi[2] - lo[2])));
  double c = 0.4;
  {
    const auto cells = [&](double cc) { return ((hi[0] - lo[0] + 2 * (Rmax + 3 * cc)) / cc) * ((hi[1] - lo[1] + 2 * (Rmax + 3 * cc)) / cc) * ((hi[2] - lo[2] + 2 * (Rmax + 3 * cc)) / cc); };
    while (cells(c) > 40e6) c *= 1.1;
  }
  const int pad = int(std::ceil((Rmax + 3 * c) / c));
  const openvdb::Coord cmin(int(std::floor(lo[0] / c)) - pad, int(std::floor(lo[1] / c)) - pad, int(std::floor(lo[2] / c)) - pad);
  const Dims g{int(std::ceil(hi[0] / c)) + pad - cmin.x() + 1, int(std::ceil(hi[1] / c)) + pad - cmin.y() + 1, int(std::ceil(hi[2] / c)) + pad - cmin.z() + 1};
  const auto cellOf = [&](const V3& p, int& i, int& j, int& k) {
    i = int(std::lround(p[0] / c)) - cmin.x(), j = int(std::lround(p[1] / c)) - cmin.y(), k = int(std::lround(p[2] / c)) - cmin.z();
    return i >= 0 && j >= 0 && k >= 0 && i < g.nx && j < g.ny && k < g.nz;
  };
  // the floor line: nothing comes in from under the car; a face looking down onto it is seen from outside
  const int kFloor = int(std::lround(lo[2] / c)) - cmin.z();
  std::vector<uint8_t> blocked(g.count(), 0);
  {
    const auto cx = openvdb::math::Transform::createLinearTransform(c);
    StopVdb stop;
    auto nearGrid = openvdb::tools::meshToUnsignedDistanceField<openvdb::FloatGrid>(stop, *cx, mpts, mtris, {}, 2.0f);
    stopPoint();
    for (auto it = nearGrid->cbeginValueOn(); it; ++it) {
      if (*it >= 0.75 * c) continue;
      const openvdb::Coord q = it.getCoord() - cmin;
      if (q.x() >= 0 && q.y() >= 0 && q.z() >= 0 && q.x() < g.nx && q.y() < g.ny && q.z() < g.nz) blocked[g.at(q.x(), q.y(), q.z())] = 1;
    }
    for (int k = 0; k < std::min(kFloor, g.nz); ++k)
      for (int j = 0; j < g.ny; ++j)
        for (int i = 0; i < g.nx; ++i) blocked[g.at(i, j, k)] = 1;
  }
  const std::vector<float> D2 = edt(blocked, g);  // to the model, in cells squared
  lap("wrap: grid");
  std::vector<uint8_t> cavity(g.count(), 0), outside0;
  double rMin = 1.5;  // cells
  std::vector<double> radii;
  for (double r = rMin; r <= Rmax / c * 1.0001; r *= 1.3) radii.push_back(r);
  int cavityRadii = 0;
  for (size_t ri = 0; ri < radii.size(); ++ri) {
    const double r2 = radii[ri] * radii[ri];
    std::vector<uint8_t> e0 = fromBorder(g, [&](size_t q) { return !blocked[q] && D2[q] >= r2; });
    std::vector<uint8_t> seed(g.count(), 0);
    size_t n = 0;
    for (size_t q = 0; q < seed.size(); ++q)
      if (!blocked[q] && D2[q] >= r2 && !e0[q]) seed[q] = 1, ++n;
    if (ri + 1 == radii.size()) outside0 = std::move(e0);  // the biggest ball: it stays out of every hollow
    if (!n) continue;
    ++cavityRadii;
    const std::vector<float> dk = edt(seed, g);
    for (size_t q = 0; q < seed.size(); ++q)
      if (!blocked[q] && dk[q] <= r2) cavity[q] = 1;
  }
  // 1 outside, 2 the car's inside. The air between is shared out from the widest air
  // down (a watershed on the distance to the model), so the two meet where the air is
  // narrowest: in a window, at its tightest point, so the frame round it stays outside.
  std::vector<uint8_t> label(g.count(), 0);
  {
    const std::vector<float> dx = edt(outside0, g);
    const double r2 = radii.back() * radii.back();
    const auto keyOf = [&](size_t q) { return int(std::sqrt(double(D2[q])) * 4); };
    int top = 0;
    for (size_t q = 0; q < label.size(); ++q)
      if (!blocked[q]) top = std::max(top, keyOf(q));
    std::vector<std::vector<size_t>> bucket(size_t(top) + 1);
    for (size_t q = 0; q < label.size(); ++q) {
      if (blocked[q]) continue;
      if (cavity[q]) label[q] = 2, bucket[keyOf(q)].push_back(q);
      else if (dx[q] <= r2) label[q] = 1, bucket[keyOf(q)].push_back(q);
    }
    const long sz = long(g.nx) * g.ny;
    for (int level = top; level >= 0; --level) {
      stopPoint();
      auto& B = bucket[size_t(level)];
      while (!B.empty()) {
        const size_t q = B.back();
        B.pop_back();
        const int i = int(q % g.nx), j = int((q / g.nx) % g.ny), k = int(q / sz);
        const auto go = [&](bool inside, long step) {
          if (!inside) return;
          const size_t m = size_t(long(q) + step);
          if (blocked[m] || label[m]) return;
          label[m] = label[q];
          bucket[size_t(std::min(level, keyOf(m)))].push_back(m);
        };
        go(i > 0, -1), go(i < g.nx - 1, 1), go(j > 0, -long(g.nx)), go(j < g.ny - 1, long(g.nx)), go(k > 0, -sz), go(k < g.nz - 1, sz);
      }
    }
    for (size_t q = 0; q < label.size(); ++q)
      if (!blocked[q] && !label[q]) label[q] = 2;  // shut in
  }
  size_t insideAir = 0;
  for (size_t q = 0; q < label.size(); ++q) insideAir += label[q] == 2;
  lap("wrap: air");
  // ---- 2. the outer skin: outside air in front, the car behind
  std::vector<float> fpos(mesh.pos.begin(), mesh.pos.end());
  const RayCaster rays(fpos, mesh.idx);
  std::vector<uint8_t> front(F, 0), back(F, 0);
  std::vector<V3> fn(F);
  parallelFor(size_t(0), F, [&](size_t f) {
    V3 P[3];
    for (int k = 0; k < 3; ++k)
      for (int cc = 0; cc < 3; ++cc) P[k][cc] = mesh.pos[size_t(mesh.idx[f * 3 + k]) * 3 + cc];
    const V3 n = vunit(vcross(vsub(P[1], P[0]), vsub(P[2], P[0])));
    fn[f] = n;
    if (vdot(n, n) == 0) return;
    const V3 o{(P[0][0] + P[1][0] + P[2][0]) / 3, (P[0][1] + P[1][1] + P[2][1]) / 3, (P[0][2] + P[1][2] + P[2][2]) / 3};
    for (int side = 0; side < 2; ++side) {
      const double sg = side ? -1 : 1;
      const V3 d{n[0] * sg, n[1] * sg, n[2] * sg};
      const double tf = rays.first({o[0] + d[0] * 1e-4, o[1] + d[1] * 1e-4, o[2] + d[2] * 1e-4}, d);
      const double until = std::min(tf, 10 * c);
      for (double t = 0.5 * c; t <= until; t += 0.25 * c) {
        int i, j, k;
        if (!cellOf({o[0] + d[0] * t, o[1] + d[1] * t, o[2] + d[2] * t}, i, j, k)) {
          (side ? back : front)[f] = 1;
          break;
        }
        const uint8_t l = k < kFloor ? 1 : label[g.at(i, j, k)];
        if (l) {
          (side ? back : front)[f] = l;
          break;
        }
      }
    }
  });
  // sides in too narrow a gap to see: as their neighbours
  {
    std::unordered_map<uint64_t, std::vector<uint32_t>> byEdge;
    std::unordered_map<std::string, uint32_t> at;
    std::vector<uint32_t> wv(mesh.vertexCount());
    for (size_t v = 0; v < mesh.vertexCount(); ++v) wv[v] = at.emplace(std::string(reinterpret_cast<const char*>(&mesh.pos[v * 3]), 12), uint32_t(at.size())).first->second;
    for (size_t f = 0; f < F; ++f)
      for (int k = 0; k < 3; ++k) byEdge[ekey(wv[mesh.idx[f * 3 + k]], wv[mesh.idx[f * 3 + (k + 1) % 3]])].push_back(uint32_t(f));
    for (int round = 0; round < 60; ++round) {
      stopPoint();
      bool any = false;
      for (int side = 0; side < 2; ++side) {
        std::vector<uint8_t>& L = side ? back : front;
        std::vector<uint8_t> next = L;
        for (size_t f = 0; f < F; ++f) {
          if (L[f]) continue;
          int votes[3] = {0, 0, 0};
          for (int k = 0; k < 3; ++k)
            for (uint32_t h : byEdge[ekey(wv[mesh.idx[f * 3 + k]], wv[mesh.idx[f * 3 + (k + 1) % 3]])])
              if (h != f && vdot(fn[h], fn[f]) > 0) votes[L[h]]++;
          if (votes[1] || votes[2]) next[f] = votes[1] > votes[2] ? 1 : 2, any = true;
        }
        L.swap(next);
      }
      if (!any) break;
    }
  }
  nlohmann::json sides = nlohmann::json::object();
  {
    size_t cnt[3][3] = {};
    for (size_t f = 0; f < F; ++f) cnt[front[f]][back[f]]++;
    for (int a = 0; a < 3; ++a)
      for (int b = 0; b < 3; ++b) sides[std::to_string(a) + std::to_string(b)] = cnt[a][b];
  }
  // Faces just inside an opening (a window frame's depth, a lip turned in) are seen from
  // outside through it: they are the outer skin too, when outside air is in sight within
  // the frame depth.
  const double frameDepth = std::max(2.0 * c, params.value("frameDepth", std::max(2.5, 2.5 * T)));
  std::vector<V3> look;
  {
    const int N = 48;
    for (int i = 0; i < N; ++i) {
      const double y = 1 - 2 * (i + 0.5) / N, r = std::sqrt(1 - y * y), th = 2.399963229728653 * i;
      look.push_back({r * std::cos(th), y, r * std::sin(th)});
    }
  }
  size_t seenThrough = 0;
  {
    std::vector<uint8_t> seen(F, 0);
    parallelFor(size_t(0), F, [&](size_t f) {
      if (front[f] == 1 || back[f] == 1 || vdot(fn[f], fn[f]) == 0) return;
      V3 o{0, 0, 0};
      for (int k = 0; k < 3; ++k)
        for (int cc = 0; cc < 3; ++cc) o[cc] += mesh.pos[size_t(mesh.idx[f * 3 + k]) * 3 + cc] / 3;
      for (int side = 0; side < 2 && !seen[f]; ++side) {
        if ((side ? back : front)[f] != 2) continue;
        const double sg = side ? -1 : 1;
        for (const V3& d : look) {
          if (vdot(d, fn[f]) * sg < 0.15) continue;
          const double tf = rays.first({o[0] + d[0] * 1e-4, o[1] + d[1] * 1e-4, o[2] + d[2] * 1e-4}, d);
          const double until = std::min(tf, frameDepth);
          bool hit = false;
          for (double t = 0.5 * c; t <= until; t += 0.5 * c) {
            int i, j, k;
            if (!cellOf({o[0] + d[0] * t, o[1] + d[1] * t, o[2] + d[2] * t}, i, j, k) || k < kFloor || label[g.at(i, j, k)] == 1) {
              hit = true;
              break;
            }
          }
          if (hit) {
            seen[f] = uint8_t(side + 1);
            break;
          }
        }
      }
    });
    for (size_t f = 0; f < F; ++f)
      if (seen[f]) (seen[f] == 1 ? front : back)[f] = 1, ++seenThrough;
  }
  // Parts hanging low under the car (a diffuser, a splitter's fins) are seen from the side,
  // the front or the back under the body: an upright face low down that sees outside air
  // across, within a hand's width, is the outer skin too.
  size_t hanging = 0;
  {
    const double low = lo[2] + 0.25 * (hi[2] - lo[2]), across = params.value("hangingDepth", 25.0);
    std::vector<uint8_t> seen(F, 0);
    parallelFor(size_t(0), F, [&](size_t f) {
      if (front[f] == 1 || back[f] == 1 || std::fabs(fn[f][2]) > 0.5 || vdot(fn[f], fn[f]) == 0) return;
      V3 o{0, 0, 0};
      for (int k = 0; k < 3; ++k)
        for (int cc = 0; cc < 3; ++cc) o[cc] += mesh.pos[size_t(mesh.idx[f * 3 + k]) * 3 + cc] / 3;
      if (o[2] > low) return;
      for (int side = 0; side < 2 && !seen[f]; ++side) {
        if ((side ? back : front)[f] != 2) continue;
        const double sg = side ? -1 : 1;
        for (const V3& d : look) {
          if (std::fabs(d[2]) > 0.3 || vdot(d, fn[f]) * sg < 0.3) continue;
          const double tf = rays.first({o[0] + d[0] * 1e-4, o[1] + d[1] * 1e-4, o[2] + d[2] * 1e-4}, d);
          const double until = std::min(tf, across);
          bool hit = false;
          for (double t = 0.5 * c; t <= until; t += 0.5 * c) {
            int i, j, k;
            if (!cellOf({o[0] + d[0] * t, o[1] + d[1] * t, o[2] + d[2] * t}, i, j, k) || (k >= kFloor && label[g.at(i, j, k)] == 1)) {
              hit = true;
              break;
            }
          }
          if (hit) {
            seen[f] = uint8_t(side + 1);
            break;
          }
        }
      }
    });
    for (size_t f = 0; f < F; ++f)
      if (seen[f]) (seen[f] == 1 ? front : back)[f] = 1, ++hanging;
  }
  std::vector<int8_t> out(F, 0);  // +1: outside in front (as wound), -1: behind, 0: not the outer skin
  // (Stepped's Fine-tune › closed floor kept: the underside is skin too, the inside closed)
  const bool keepFloor = params.value("keepFloor", false);
  for (size_t f = 0; f < F; ++f) {
    const uint8_t a = front[f] ? front[f] : 2, b = back[f] ? back[f] : 2;
    if (a == 1) out[f] = 1;
    else if (b == 1) out[f] = -1;
    // the underside: a face looking down onto the floor line, just above it, is where the
    // body is open for the chassis, not its skin
    if (out[f] && fn[f][2] * out[f] < -0.9) {
      double z = 0;
      for (int k = 0; k < 3; ++k) z += mesh.pos[size_t(mesh.idx[f * 3 + k]) * 3 + 2] / 3;
      if (z < lo[2] + 0.3 * T && !keepFloor) out[f] = 0;
    }
  }
  // The Classic Hollow's outside (Anvil 2.0): the model's own skin, as wound, every face of
  // it; a model that is already hollow keeps only its outer skin. Nothing is wrapped.
  size_t oldSkinLeft = 0;
  double oldWall = -1;
  std::vector<uint8_t> innerSide(F, 0);  // (of a model already hollow: no outer skin, also where it is seen through an opening)
  const bool ownSkin = params.value("outsideFrom", std::string("wrap")) == "skin";
  if (ownSkin)
    for (size_t f = 0; f < F; ++f) {
      // which side is out: as the wrap saw it where it saw one (a face wound inside out
      // is turned), else as wound
      out[f] = vdot(fn[f], fn[f]) > 0 ? (front[f] == 1 ? 1 : back[f] == 1 ? -1 : 1) : 0;
      // (the underside, as Wrap's: a face looking down just above the floor line is the opening)
      if (out[f] && fn[f][2] * out[f] < -0.9) {
        double z = 0;
        for (int k = 0; k < 3; ++k) z += mesh.pos[size_t(mesh.idx[f * 3 + k]) * 3 + 2] / 3;
        if (z < lo[2] + 0.3 * T && !keepFloor) out[f] = 0;
      }
    }
  {
    // already hollow? from outward-looking faces the next surface inwards is close by (shell.ts wallEstimate)
    const double eps = std::hypot(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]) * 1e-5;
    std::vector<uint32_t> all(F);
    for (uint32_t f = 0; f < F; ++f) all[f] = f;
    std::vector<double> walls;
    for (uint32_t f : sampleFaces(all, 500)) {
      if (vdot(fn[f], fn[f]) == 0) continue;
      V3 o{0, 0, 0};
      for (int k = 0; k < 3; ++k)
        for (int cc = 0; cc < 3; ++cc) o[cc] += mesh.pos[size_t(mesh.idx[f * 3 + k]) * 3 + cc] / 3.0;
      const V3& n = fn[f];
      if (std::isfinite(rays.first({o[0] + n[0] * eps, o[1] + n[1] * eps, o[2] + n[2] * eps}, n))) continue;
      const double d = rays.first({o[0] - n[0] * eps, o[1] - n[1] * eps, o[2] - n[2] * eps}, {-n[0], -n[1], -n[2]});
      if (std::isfinite(d)) walls.push_back(d + eps);
    }
    std::sort(walls.begin(), walls.end());
    if (!walls.empty() && walls[walls.size() / 2] < (hi[2] - lo[2]) * 0.2) {
      oldWall = walls[walls.size() / 2];
      const std::vector<int8_t> label = classifySkins(fpos, mesh.idx, rays, false);
      stopPoint();
      for (size_t f = 0; f < F; ++f) {
        if (label[f] == 1) continue;
        innerSide[f] = 1;
        if (ownSkin && out[f] && front[f] != 1 && back[f] != 1) out[f] = 0, ++oldSkinLeft;  // (never one the wrap saw from outside)
      }
    }
  }
  if (params.value("outsideOnly", false)) {  // (the stepped Hollow's preview: what is the outer skin)
    StepOut o;
    nlohmann::json outer = nlohmann::json::array();
    for (size_t f = 0; f < F; ++f) outer.push_back(int(out[f]));
    o.info = {{"outer", outer}};
    return o;
  }
  // The wheel wells, with a chassis: behind each arch, what the model has inside the well
  // (tubs, liners, a well roof lower than the tyre) is not the skin, so the well is empty up
  // to the bodywork. The arch itself, as the body has it, and the outer bodywork round it
  // are never cut: where a tyre would touch them, the step only says so.
  nlohmann::json wheels = nlohmann::json::array();
  struct TyreRoom { double x, zc, r, y, hw; };
  std::vector<TyreRoom> tyreRooms;
  if (params.contains("chassis") && params["chassis"].is_object()) {
    const auto& ch = params["chassis"];
    const double clr = params.value("tyreRoom", 0.5);
    const double H = hi[2] - lo[2];
    // how far out the bodywork reaches, along the car, on each side, between two heights
    const double bin = 1.0;
    const int NB = int(std::ceil((hi[0] - lo[0]) / bin)) + 1;
    const auto envelope = [&](double z0, double z1) {
      std::array<std::vector<double>, 2> e{std::vector<double>(NB, 0.0), std::vector<double>(NB, 0.0)};
      for (size_t f = 0; f < F; ++f) {
        if (!out[f]) continue;
        for (int k = 0; k < 3; ++k) {
          const float* p = &mesh.pos[size_t(mesh.idx[f * 3 + k]) * 3];
          if (p[2] < z0 || p[2] > z1) continue;
          const int b2 = std::clamp(int((p[0] - lo[0]) / bin), 0, NB - 1), sd = p[1] > 0 ? 0 : 1;
          e[sd][b2] = std::max(e[sd][b2], double(std::fabs(p[1])));
        }
      }
      return e;
    };
    const double bodyDepth = params.value("bodyworkDepth", 2.5);
    struct Wheel { double x, r, w, y; const char* name; };
    std::vector<Wheel> W;
    const double fx = ch.value("frontX", 0.0), wb = ch.value("wheelbase", 0.0);
    for (int a2 = 0; a2 < 2; ++a2) {
      const auto& t = ch[a2 ? "rear" : "front"];
      if (!t.is_object()) continue;
      W.push_back({a2 ? fx + wb : fx, t.value("diameter", 0.0) / 2, t.value("width", 0.0), t.value("inOut", 0.0), a2 ? "rear" : "front"});
    }
    for (const Wheel& wh : W) tyreRooms.push_back({wh.x, lo[2] + wh.r, wh.r + clr, wh.y, wh.w / 2 + clr});
    for (const Wheel& wh : W) {
      // the bodywork just above the arch, as far out as it reaches there: in the well,
      // anything deeper in than that is the well, not the bodywork
      const double top = lo[2] + 2 * wh.r + clr;
      const auto env = envelope(top, std::max(top + 1, lo[2] + 0.75 * H));
      for (int sd = 0; sd < 2; ++sd) {
        const double sy = sd ? -1 : 1;
        size_t cleared = 0, touch = 0;
        for (size_t f = 0; f < F; ++f) {
          if (!out[f]) continue;
          double o[3] = {0, 0, 0};
          for (int k = 0; k < 3; ++k)
            for (int cc = 0; cc < 3; ++cc) o[cc] += mesh.pos[size_t(mesh.idx[f * 3 + k]) * 3 + cc] / 3;
          if (o[1] * sy <= 0 || std::fabs(o[0] - wh.x) > wh.r + clr || o[2] > lo[2] + 2 * wh.r + clr) continue;
          const int b2 = std::clamp(int((o[0] - lo[0]) / bin), 0, NB - 1);
          const bool bodywork = env[sd][b2] == 0 || std::fabs(o[1]) >= env[sd][b2] - bodyDepth;
          const bool inTyre = std::hypot(o[0] - wh.x, o[2] - (lo[2] + wh.r)) < wh.r + clr && std::fabs(std::fabs(o[1]) - wh.y) < wh.w / 2 + clr;
          // the well: round the tyre, a little wider than its room; a face looking up is a top
          // seen from above (a bonnet, a wing), never the well
          const bool inWell = std::hypot(o[0] - wh.x, o[2] - (lo[2] + wh.r)) < wh.r + clr + params.value("wellMargin", 3.0);
          const bool up = fn[f][2] * out[f] > 0.3;
          if (!bodywork && inWell && !up) out[f] = 0, ++cleared;
          else if (inTyre) ++touch;
        }
        wheels.push_back({{"wheel", std::string(wh.name) + (sd ? " right" : " left")}, {"cleared", cleared}, {"touches", touch}});
      }
    }
  }
  // Thin parts, thickened: the faces nobody sees once the car is on the track (looking down,
  // or into a wheel well at the tyre) are where a part thinner than the wall may grow; the
  // wall then goes in from the faces you see only, so such a part is the wall thick, its
  // seen side untouched.
  const bool thicken = params.value("thinParts", std::string("model")) == "thicken";
  const double wellMargin = params.value("wellMargin", 3.0);
  std::vector<char> hiddenF(F, 0);
  if (thicken)
    for (size_t f = 0; f < F; ++f) {
      if (!out[f]) continue;
      const V3 n{fn[f][0] * out[f], fn[f][1] * out[f], fn[f][2] * out[f]};
      if (n[2] < -0.5) {
        hiddenF[f] = 1;
        continue;
      }
      double o[3] = {0, 0, 0};
      for (int k = 0; k < 3; ++k)
        for (int cc = 0; cc < 3; ++cc) o[cc] += mesh.pos[size_t(mesh.idx[f * 3 + k]) * 3 + cc] / 3;
      for (const TyreRoom& t : tyreRooms) {
        const double dx = t.x - o[0], dz = t.zc - o[2], d = std::hypot(dx, dz);
        if (d < 1e-9 || d > t.r + wellMargin || std::fabs(std::fabs(o[1]) - t.y) > t.hw + wellMargin) continue;
        if ((n[0] * dx + n[2] * dz) / d > 0.5) {
          hiddenF[f] = 1;
          break;
        }
      }
    }
  std::vector<char> skinHidden, skinInner;
  // the skin, welded, each face wound so its front is the outside
  std::vector<double> pos;
  std::vector<uint32_t> idx;
  {
    std::unordered_map<std::string, uint32_t> at;
    std::vector<uint32_t> wid(mesh.vertexCount(), UINT32_MAX);
    for (size_t v = 0; v < mesh.vertexCount(); ++v) {
      const std::string key(reinterpret_cast<const char*>(&mesh.pos[v * 3]), 12);
      auto it = at.find(key);
      if (it == at.end()) {
        it = at.emplace(key, uint32_t(pos.size() / 3)).first;
        pos.insert(pos.end(), {mesh.pos[v * 3], mesh.pos[v * 3 + 1], mesh.pos[v * 3 + 2]});
      }
      wid[v] = it->second;
    }
    for (size_t f = 0; f < F; ++f) {
      if (!out[f]) continue;
      uint32_t a = wid[mesh.idx[f * 3]], b = wid[mesh.idx[f * 3 + 1]], c = wid[mesh.idx[f * 3 + 2]];
      if (a == b || b == c || a == c) continue;
      if (out[f] < 0) std::swap(b, c);
      idx.insert(idx.end(), {a, b, c});
      skinHidden.push_back(hiddenF[f]), skinInner.push_back(innerSide[f]);
    }
  }
  if (idx.empty()) throw StepError("Nothing of this model encloses an inside: there is no body to hollow.");
  const size_t SF = idx.size() / 3;
  lap("outside");
  // rims: edges of the skin with one face
  std::unordered_map<uint64_t, int> edgeUse;
  for (size_t f = 0; f < SF; ++f)
    for (int k = 0; k < 3; ++k) edgeUse[ekey(idx[f * 3 + k], idx[f * 3 + (k + 1) % 3])]++;
  // ---- 3. the wall's field, on a sparse grid round the skin
  std::vector<openvdb::Vec3s> pts(pos.size() / 3);
  for (size_t v = 0; v < pts.size(); ++v) pts[v] = openvdb::Vec3s(float(pos[v * 3]), float(pos[v * 3 + 1]), float(pos[v * 3 + 2]));
  std::vector<openvdb::Vec3I> tris(SF);
  for (size_t f = 0; f < SF; ++f) tris[f] = openvdb::Vec3I(idx[f * 3], idx[f * 3 + 1], idx[f * 3 + 2]);
  const WallMap wmap(params, T, lo[2], hi[2]);
  // Inside rounded off (Fine-tune › Inside): corners of the hollow rounded by this much, so
  // the wall grows there, never thins (a share of the wall).
  const double roundR = std::max(0.0, params.value("smooth", 0.0)) * T;
  std::vector<float> spos(pos.begin(), pos.end());
  const double reach = wmap.most + 5 * vox + roundR;
  const double beside = 3 * vox;  // so near the surface a point counts by its value: the corners of a cell it runs through, and the points beside those
  // One skin's field: behind it, less than the wall from it, is wall; past a rim, the plane
  // square to the skin there. Which side a point is on, at an edge or a corner too, is the
  // normals of the faces meeting there weighted by their angle (a pseudo-normal), so a point
  // just past a sharp outer edge is never taken for inside.
  struct SkinField {
    MeshBVH tree;
    std::vector<V3> vn;
    std::unordered_map<uint64_t, V3> en;
    std::unordered_map<uint64_t, int> use;
    SkinField(const std::vector<float>& sp, const std::vector<double>& P, const std::vector<uint32_t>& I) : tree(sp, I), vn(P.size() / 3, V3{0, 0, 0}) {
      for (size_t f = 0; f < I.size() / 3; ++f) {
        const V3 Q[3] = {{P[size_t(I[f * 3]) * 3], P[size_t(I[f * 3]) * 3 + 1], P[size_t(I[f * 3]) * 3 + 2]},
                         {P[size_t(I[f * 3 + 1]) * 3], P[size_t(I[f * 3 + 1]) * 3 + 1], P[size_t(I[f * 3 + 1]) * 3 + 2]},
                         {P[size_t(I[f * 3 + 2]) * 3], P[size_t(I[f * 3 + 2]) * 3 + 1], P[size_t(I[f * 3 + 2]) * 3 + 2]}};
        const V3 n = vunit(vcross(vsub(Q[1], Q[0]), vsub(Q[2], Q[0])));
        for (int k = 0; k < 3; ++k) {
          const V3 a = vunit(vsub(Q[(k + 1) % 3], Q[k])), b = vunit(vsub(Q[(k + 2) % 3], Q[k]));
          const double ang = std::acos(std::clamp(vdot(a, b), -1.0, 1.0));
          V3& w = vn[I[f * 3 + k]];
          for (int c3 = 0; c3 < 3; ++c3) w[c3] += n[c3] * ang;
          const uint64_t key = ekey(I[f * 3 + k], I[f * 3 + (k + 1) % 3]);
          V3& e = en[key];
          for (int c3 = 0; c3 < 3; ++c3) e[c3] += n[c3];
          use[key]++;
        }
      }
    }
    struct Spot {
      double g = 0, d = 0;  // the wall's field; how far the skin is
      bool front = true;    // on the skin's outside
      bool rim = false;     // nearest to an opening's edge
      V3 up{0, 0, 0};       // the way the field grows
    };
    /** within: looked for so far (nothing there: outside, that far off). */
    Spot at(const V3& p, const std::vector<double>& P, double within, const WallMap& wm) const {
      const auto hit = tree.closestPointToPoint(p, within);
      if (!hit) return {within, within, true, false, {0, 0, 0}};
      const auto cn = tree.corners(hit->face);
      const V3 A{P[size_t(cn[0]) * 3], P[size_t(cn[0]) * 3 + 1], P[size_t(cn[0]) * 3 + 2]};
      const V3 B{P[size_t(cn[1]) * 3], P[size_t(cn[1]) * 3 + 1], P[size_t(cn[1]) * 3 + 2]};
      const V3 C{P[size_t(cn[2]) * 3], P[size_t(cn[2]) * 3 + 1], P[size_t(cn[2]) * 3 + 2]};
      const V3 nrm = vunit(vcross(vsub(B, A), vsub(C, A)));  // outwards (the tree numbers faces its own way)
      const V3 Q3[3] = {A, B, C};
      V3 side = nrm;
      {
        const double tiny = 1e-6 * (1 + std::fabs(A[0]) + std::fabs(A[1]) + std::fabs(A[2]));
        int atc = -1;
        for (int k = 0; k < 3 && atc < 0; ++k)
          if (vdot(vsub(hit->point, Q3[k]), vsub(hit->point, Q3[k])) < tiny * tiny) atc = k;
        if (atc >= 0) side = vn[cn[atc]];
        else
          for (int k = 0; k < 3; ++k) {
            const V3 ab = vsub(Q3[(k + 1) % 3], Q3[k]);
            const double t = std::clamp(vdot(vsub(hit->point, Q3[k]), ab) / std::max(1e-18, vdot(ab, ab)), 0.0, 1.0);
            const V3 on{Q3[k][0] + ab[0] * t, Q3[k][1] + ab[1] * t, Q3[k][2] + ab[2] * t};
            if (vdot(vsub(hit->point, on), vsub(hit->point, on)) < tiny * tiny) {
              const auto e = en.find(ekey(cn[k], cn[(k + 1) % 3]));
              if (e != en.end()) side = e->second;
              break;
            }
          }
      }
      const double d = hit->distance;
      // behind the skin, less than the wall from it; in front: outside
      // (a wall that varies is read at the skin, so a painted spot is as thick all through)
      const double Tl = wm.varies() ? wm.at(hit->point.data()) : wm.base;
      const bool inFront = vdot(vsub(p, hit->point), side) > 0;
      Spot s{inFront ? d : d - Tl, d, inFront, false, {0, 0, 0}};
      if (d > 1e-9) s.up = {(p[0] - hit->point[0]) / d, (p[1] - hit->point[1]) / d, (p[2] - hit->point[2]) / d};
      // past an opening's rim: the plane square to the skin there
      for (int k = 0; k < 3; ++k) {
        const auto u = use.find(ekey(cn[k], cn[(k + 1) % 3]));
        if (u == use.end() || u->second != 1) continue;
        const V3 &ea = Q3[k], &eb = Q3[(k + 1) % 3], &ec = Q3[(k + 2) % 3];
        const V3 ab = vsub(eb, ea);
        const double t = std::clamp(vdot(vsub(hit->point, ea), ab) / std::max(1e-12, vdot(ab, ab)), 0.0, 1.0);
        const V3 on{ea[0] + ab[0] * t, ea[1] + ab[1] * t, ea[2] + ab[2] * t};
        if (vdot(vsub(hit->point, on), vsub(hit->point, on)) > 1e-10) continue;
        V3 m = vunit(vcross(ab, nrm));
        if (vdot(m, vsub(ec, ea)) > 0) m = {-m[0], -m[1], -m[2]};
        s.rim = true;
        const double past = vdot(vsub(p, on), m);
        if (past > s.g) s.g = past, s.up = m;
      }
      return s;
    }
  };
  const SkinField whole(spos, pos, idx);
  std::vector<uint32_t> seenIdx;
  size_t hiddenFaces = 0;
  if (thicken)
    for (size_t f = 0; f < SF; ++f) {
      if (skinHidden[f]) ++hiddenFaces;
      else seenIdx.insert(seenIdx.end(), {idx[f * 3], idx[f * 3 + 1], idx[f * 3 + 2]});
    }
  std::unique_ptr<SkinField> seen;
  if (thicken && hiddenFaces && !seenIdx.empty()) seen = std::make_unique<SkinField>(spos, pos, seenIdx);
  // The inner side of an old shell's wall counts as skin near an opening, as far as it is seen through it. Past
  // the rim it has there, the wall behind the outer skin goes on: that skin is asked by itself.
  std::unique_ptr<SkinField> outer;
  if (std::count(skinInner.begin(), skinInner.end(), 1)) {
    std::vector<uint32_t> own;
    for (size_t f = 0; f < SF; ++f)
      if (!skinInner[f]) own.insert(own.end(), {idx[f * 3], idx[f * 3 + 1], idx[f * 3 + 2]});
    if (!own.empty()) outer = std::make_unique<SkinField>(spos, pos, own);
  }
  using Spot = SkinField::Spot;
  // The wall's field at any point: above 0 outside it, and how far; in it, below 0.
  const auto fieldAt = [&](const V3& p, double within) {
    Spot s = whole.at(p, pos, within, wmap);
    if (outer && s.rim && s.g > 0) {
      const Spot o = outer->at(p, pos, reach, wmap);
      if (!o.front && o.g < s.g) s.g = o.g, s.up = o.up, s.front = false;
    }
    if (seen) {
      // a thin part grows behind its seen side, never into a tyre's room
      Spot b = seen->at(p, pos, reach, wmap);
      for (const TyreRoom& t : tyreRooms)
        if (std::hypot(p[0] - t.x, p[2] - t.zc) < t.r && std::fabs(std::fabs(p[1]) - t.y) < t.hw && b.g < vox) b.g = vox, b.up = {0, 0, 0};
      if (b.g < s.g) s.g = b.g, s.up = b.up;
    }
    if (lo[2] - p[2] > s.g) s.g = lo[2] - p[2], s.up = {0, 0, -1};  // never below the floor line
    return s;
  };
  // The same with the inside rounded off, told down to -deep. Only behind the skin: the outside stays as it is.
  // Behind the skin the field is the way to the wall. In front of it, and past a rim, it only knows the
  // nearest piece of skin, and the wall of another may be nearer: there the wall's own surface is
  // asked too (as it is without the rounding: wallTree). clear: told; else the faces beside p do not tell, as in
  // a slot (below).
  Mesh bare;
  std::unique_ptr<MeshBVH> wallTree;
  const auto rounded = [&](const V3& p, const Spot& s, double deep, bool& clear) {
    if (!wallTree || s.front || s.g <= -2 * vox || s.g >= roundR) return s.g;
    const auto toWall = [&](const V3& q, const Spot& t) {
      WallSpot w{t.g, t.up};
      if (t.g <= 0 || !(t.front || t.rim)) return w;
      const auto hit = wallTree->closestPointToPoint(q, t.g);
      if (hit && hit->distance < t.g) {
        w.g = hit->distance;
        if (w.g > 1e-9) w.up = {(q[0] - hit->point[0]) / w.g, (q[1] - hit->point[1]) / w.g, (q[2] - hit->point[2]) / w.g};
      }
      return w;
    };
    return std::min(s.g, depthRounded(p, toWall(p, s), roundR, vox, deep, [&](const V3& q, double off) { return toWall(q, fieldAt(q, s.d + off + 1e-3 * vox)); }, [&] {
      clear = false;
      return 0.0;
    }));
  };
  // The grid only where the wall's surface can run: the car in blocks of eight points, each looked
  // at from its middle. As the field changes no faster than one goes along, a middle that lies
  // deep enough in the wall, or far enough off it, speaks for its whole block; others are looked at
  // by their eighths, down to the points. Not so beside a rim, at the floor line and where thin
  // parts are thickened: there the field may jump, so every point is asked. It jumps as well between
  // two sheets, half way from the outside of one to the back of the other: a block near enough for
  // that is only taken as one when points all over it lie on the same side of the skin.
  const auto across = [&](int n) { return (n - 1) / 2.0 * std::sqrt(3.0) * vox; };  // from a block's middle to its corner points
  std::vector<openvdb::Coord> blocks;
  {
    auto at8 = openvdb::math::Transform::createLinearTransform(8 * vox);
    at8->postTranslate(openvdb::Vec3d(3.5 * vox));
    StopVdb stop;
    const auto near8 = openvdb::tools::meshToUnsignedDistanceField<openvdb::FloatGrid>(stop, *at8, pts, tris, {}, float((wmap.most + roundR + beside + across(8)) / (8 * vox) + 1));
    stopPoint();
    for (auto it = near8->cbeginValueOn(); it; ++it) blocks.push_back({it.getCoord().x() * 8, it.getCoord().y() * 8, it.getCoord().z() * 8});
  }
  std::vector<uint32_t> rimIdx;  // (as triangles without a width)
  for (const auto& [e, n] : edgeUse)
    if (n == 1) rimIdx.insert(rimIdx.end(), {uint32_t(e >> 32), uint32_t(e), uint32_t(e)});
  const MeshBVH rims(spos, rimIdx);
  using Leaf = openvdb::FloatTree::LeafNodeType;
  const auto xform = openvdb::math::Transform::createLinearTransform(vox);
  struct Unclear {
    int at;      // which point of its block
    float g, d;  // its Spot's
  };
  std::vector<std::vector<Unclear>> unclear(blocks.size());
  openvdb::FloatGrid::Ptr grid;
  const auto build = [&] {
    std::vector<std::unique_ptr<Leaf>> made(blocks.size());
    parallelFor(size_t(0), blocks.size(), [&](size_t b) {
      const openvdb::Coord o = blocks[b];
      const V3 mid{(o.x() + 3.5) * vox, (o.y() + 3.5) * vox, (o.z() + 3.5) * vox};
      const double wide = across(8);
      const bool every = seen || std::fabs(mid[2] - lo[2]) < wide + beside || (!rimIdx.empty() && rims.closestPointToPoint(mid, wmap.most + roundR + wide + beside).has_value());
      float v[512];
      bool wall = false, asked = false;
      const float in = float(-4 * vox), out = float(4 * vox);
      const auto pointAt = [&](double i, double j, double k) { return V3{(o.x() + i) * vox, (o.y() + j) * vox, (o.z() + k) * vox}; };
      const Leaf* bareLeaf = grid ? grid->tree().probeConstLeaf(o) : nullptr;  // (the second time: as it is without the rounding)
      const auto look = [&](auto&& self, int i, int j, int k, int n, double within, bool every) -> void {
        if (n == 1 && bareLeaf) {
          const float g = bareLeaf->getValue((i << 6) | (j << 3) | k);
          if (g <= -2 * vox) {
            v[(i << 6) | (j << 3) | k] = g, asked = wall = true;
            return;
          }
        }
        const double half = (n - 1) / 2.0;
        const V3 p = pointAt(i + half, j + half, k + half);
        const Spot s = fieldAt(p, within);
        if (n == 1) {
          bool clear = true;
          const float g = float(std::min(s.g, std::max(rounded(p, s, beside, clear), s.front ? s.g : -s.d)));  // (never deeper than the skin is near)
          if (!clear) unclear[b].push_back({(i << 6) | (j << 3) | k, float(s.g), float(s.d)});
          v[(i << 6) | (j << 3) | k] = g, asked = true, wall = wall || g < 0;
          return;
        }
        if (!every) {
          const double off = across(n) + beside;
          int all = 0;  // 1 outside it, -1 wall
          if (s.d > off) {
            if (s.front || s.d > wmap.most + roundR + off) all = 1;
            else if (s.d < wmap.least - off) all = -1;
            else if (!wmap.varies()) {
              bool clear = true;
              const double g = rounded(p, s, off + vox, clear);
              all = !clear ? 0 : g > off ? 1 : g < -off ? -1 : 0;
            }
          }
          if (all && n > 2 && s.d < wmap.most + roundR + off)
            for (int q = 0; q < n * n * n / 8 && all; ++q) {
              const int m = n / 2;
              const V3 c = pointAt(i + 2 * (q / m / m) + 0.5, j + 2 * (q / m % m) + 0.5, k + 2 * (q % m) + 0.5);
              if (whole.at(c, pos, s.d + across(n) + 1e-3 * vox, wmap).front != s.front) all = 0, every = true;
            }
          if (all) {
            for (int x = i; x < i + n; ++x)
              for (int y = j; y < j + n; ++y)
                for (int z = k; z < k + n; ++z) v[(x << 6) | (y << 3) | z] = all > 0 ? out : in;
            wall = wall || all < 0;
            return;
          }
        }
        const int h = n / 2;
        const double to = s.d + across(n) + 1e-3 * vox;
        for (int q = 0; q < 8; ++q) self(self, i + (q & 4 ? h : 0), j + (q & 2 ? h : 0), k + (q & 1 ? h : 0), h, to, every);
      };
      look(look, 0, 0, 0, 8, reach + wide, every);
      if (!wall && !asked) return;
      made[b] = std::make_unique<Leaf>(o, out, true);
      for (int q = 0; q < 512; ++q) made[b]->setValueOnly(q, v[q]);
    });
    openvdb::FloatGrid::Ptr to = openvdb::FloatGrid::create(float(4 * vox));
    to->setTransform(xform);
    for (auto& leaf : made)
      if (leaf) to->tree().addLeaf(leaf.release());
    return to;
  };
  grid = build();
  if (roundR > 0) {
    std::vector<openvdb::Vec3s> sheet;  // the wall's surface as it is
    std::vector<openvdb::Vec3I> sheetT;
    std::vector<openvdb::Vec4I> sheetQ;
    openvdb::tools::volumeToMesh(*grid, sheet, sheetT, sheetQ, 0.0, params.value("adaptivity", 0.2));
    stopPoint();
    bare.pos.reserve(sheet.size() * 3), bare.idx.reserve(sheetT.size() * 3 + sheetQ.size() * 6);
    for (const auto& x : sheet) bare.pos.insert(bare.pos.end(), {x.x(), x.y(), x.z()});
    for (const auto& x : sheetT) bare.idx.insert(bare.idx.end(), {x[0], x[1], x[2]});
    for (const auto& x : sheetQ) bare.idx.insert(bare.idx.end(), {x[0], x[1], x[2], x[0], x[2], x[3]});
    wallTree = std::make_unique<MeshBVH>(bare.pos, bare.idx);
    const openvdb::FloatGrid::Ptr flat = grid;
    grid = build();
    wallTree.reset(), Mesh().pos.swap(bare.pos), Mesh().idx.swap(bare.idx);
    // the points the faces beside them did not tell about
    std::vector<openvdb::Coord> round;
    for (size_t b = 0; b < blocks.size(); ++b)
      if (!unclear[b].empty()) round.push_back(blocks[b]);
    const BallGrid ball(round, sheet, sheetT, sheetQ, roundR, vox, [&](const openvdb::Coord& c) { return flat->tree().getValue(c) < 0; });
    parallelFor(size_t(0), blocks.size(), [&](size_t b) {
      if (unclear[b].empty()) return;
      Leaf& leaf = *grid->tree().probeLeaf(blocks[b]);
      for (const Unclear& u : unclear[b]) leaf.setValueOnly(u.at, float(std::min(double(u.g), std::max(ball.depth(leaf.offsetToGlobalCoord(u.at), u.g), -double(u.d)))));
    });
  }
  lap("wall field");
  // ---- 4. one surface, its corners back on the original outside
  std::vector<openvdb::Vec3s> wp;
  std::vector<openvdb::Vec3I> wt;
  std::vector<openvdb::Vec4I> wq;
  // (adaptive: flat stretches of the wall in fewer, larger triangles from the start, a third
  // quicker on a dense car, the outside laid on the original as before)
  openvdb::tools::volumeToMesh(*grid, wp, wt, wq, 0.0, params.value("adaptivity", 0.2));
  stopPoint();
  Mesh m;
  m.pos.resize(wp.size() * 3);
  for (size_t v = 0; v < wp.size(); ++v)
    for (int k = 0; k < 3; ++k) m.pos[v * 3 + k] = wp[v][k];
  for (const auto& t : wt) m.idx.insert(m.idx.end(), {t[0], t[1], t[2]});
  for (const auto& q : wq) m.idx.insert(m.idx.end(), {q[0], q[1], q[2], q[0], q[2], q[3]});
  double sv = 0;
  for (size_t f = 0; f < m.faceCount(); ++f) {
    const float *a = &m.pos[size_t(m.idx[f * 3]) * 3], *b = &m.pos[size_t(m.idx[f * 3 + 1]) * 3], *c = &m.pos[size_t(m.idx[f * 3 + 2]) * 3];
    sv += (double(a[0]) * (double(b[1]) * c[2] - double(b[2]) * c[1]) - double(a[1]) * (double(b[0]) * c[2] - double(b[2]) * c[0]) + double(a[2]) * (double(b[0]) * c[1] - double(b[1]) * c[0])) / 6;
  }
  if (sv < 0)
    for (size_t f = 0; f < m.faceCount(); ++f) std::swap(m.idx[f * 3 + 1], m.idx[f * 3 + 2]);
  lap("surface");
  int snapped = 0;
  std::vector<uint8_t> onSkin;  // corners put on the original outside
  {
    // corners within a grid cell of the outer skin go onto it, unless a triangle would turn over
    std::vector<V3> n0(m.faceCount());
    const auto normalOf = [&](size_t f) {
      const float *a = &m.pos[size_t(m.idx[f * 3]) * 3], *b = &m.pos[size_t(m.idx[f * 3 + 1]) * 3], *c = &m.pos[size_t(m.idx[f * 3 + 2]) * 3];
      return vcross({double(b[0]) - a[0], double(b[1]) - a[1], double(b[2]) - a[2]}, {double(c[0]) - a[0], double(c[1]) - a[1], double(c[2]) - a[2]});
    };
    for (size_t f = 0; f < n0.size(); ++f) n0[f] = normalOf(f);
    const std::vector<float> before = m.pos;
    std::vector<uint8_t> moved(m.vertexCount(), 0);
    parallelFor(size_t(0), m.vertexCount(), [&](size_t v) {
      const auto hit = whole.tree.closestPointToPoint({m.pos[v * 3], m.pos[v * 3 + 1], m.pos[v * 3 + 2]}, vox);
      if (!hit || hit->distance > vox) return;
      for (int k = 0; k < 3; ++k) m.pos[v * 3 + k] = float(hit->point[k]);
      moved[v] = 1;
    });
    for (int round = 0; round < 8; ++round) {
      stopPoint();
      int back = 0;
      for (size_t f = 0; f < n0.size(); ++f) {
        const V3 n = normalOf(f);
        const double l0 = std::sqrt(vdot(n0[f], n0[f])), l1 = std::sqrt(vdot(n, n));
        if (vdot(n, n0[f]) > 0 && l1 > l0 * 0.02) continue;
        for (int k = 0; k < 3; ++k) {
          const uint32_t v = m.idx[f * 3 + k];
          if (!moved[v]) continue;
          moved[v] = 0;
          for (int c = 0; c < 3; ++c) m.pos[size_t(v) * 3 + c] = before[size_t(v) * 3 + c];
          back++;
        }
      }
      if (!back) break;
    }
    unfoldSnapped(m, before, moved);
    for (uint8_t x : moved) snapped += x;
    onSkin = moved;
    // Edges on the outside whose middles lie off the original are split, their new
    // corners put on it, a few rounds: creases and panel lines come back crisp.
    const double fine = params.value("refineTolerance", 0.01);
    const auto per = refineOntoSkin(m, moved, [&](const std::array<double, 3>& p, double r) { return whole.tree.closestPointToPoint({p[0], p[1], p[2]}, r); }, vox, fine, int(params.value("refineRounds", 3)));
    for (size_t r = 0; r < per.size(); ++r) times["refined" + std::to_string(r)] = per[r];
  }
  lap("on the original");
  // pieces: bubbles shut in the wall are filled, crumbs dropped and listed
  nlohmann::json dropped = nlohmann::json::array();
  {
    const size_t NV = m.vertexCount(), NF = m.faceCount();
    std::vector<uint32_t> par(NV);
    for (uint32_t v = 0; v < NV; ++v) par[v] = v;
    const auto find = [&](uint32_t a) {
      while (par[a] != a) a = par[a] = par[par[a]];
      return a;
    };
    for (size_t f = 0; f < NF; ++f) {
      const uint32_t a = find(m.idx[f * 3]);
      par[find(m.idx[f * 3 + 1])] = a, par[find(m.idx[f * 3 + 2])] = a;
    }
    std::unordered_map<uint32_t, double> vol;
    std::unordered_map<uint32_t, V3> where;
    for (size_t f = 0; f < NF; ++f) {
      const float *a = &m.pos[size_t(m.idx[f * 3]) * 3], *b = &m.pos[size_t(m.idx[f * 3 + 1]) * 3], *cc = &m.pos[size_t(m.idx[f * 3 + 2]) * 3];
      const uint32_t r = find(m.idx[f * 3]);
      vol[r] += (double(a[0]) * (double(b[1]) * cc[2] - double(b[2]) * cc[1]) - double(a[1]) * (double(b[0]) * cc[2] - double(b[2]) * cc[0]) + double(a[2]) * (double(b[0]) * cc[1] - double(b[1]) * cc[0])) / 6;
      if (!where.count(r)) where[r] = {a[0], a[1], a[2]};
    }
    double vmax = 0;
    for (const auto& [r, v] : vol) vmax = std::max(vmax, v);
    const double keepFrom = params.value("dropBelow", 0.999) * vmax;  // only the body itself stays: loose pieces are listed
    // a piece with none of the outside on it is something left over inside: it goes too
    std::unordered_map<uint32_t, size_t> skinCorners;
    for (size_t v = 0; v < NV; ++v)
      if (v >= onSkin.size() || onSkin[v]) skinCorners[find(uint32_t(v))]++;
    for (auto& [r, v] : vol)
      if (v > 0 && v < vmax && skinCorners[r] == 0) {
        if (v >= 0.05) dropped.push_back({{"volume", std::round(v * 100) / 100}, {"at", {where[r][0], where[r][1], where[r][2]}}, {"inside", true}});
        v = -1;  // dropped below with the bubbles
      }
    std::vector<uint32_t> kept;
    kept.reserve(m.idx.size());
    int bubbles = 0;
    for (const auto& [r, v] : vol) {
      if (v == -1) continue;
      if (v < 0) ++bubbles;
      else if (v < keepFrom && v >= 0.05) dropped.push_back({{"volume", std::round(v * 100) / 100}, {"at", {where[r][0], where[r][1], where[r][2]}}});
    }
    for (size_t f = 0; f < NF; ++f)
      if (vol[find(m.idx[f * 3])] >= keepFrom) kept.insert(kept.end(), {m.idx[f * 3], m.idx[f * 3 + 1], m.idx[f * 3 + 2]});
    m.idx.swap(kept);
    times["bubbles"] = bubbles;
  }
  // ---- the openings: the skin's rims, as loops
  nlohmann::json openings = nlohmann::json::array();
  {
    const EdgePairs ep = pairEdges(idx, pos.size() / 3, &spos);
    const auto loops = boundaryLoops(idx, ep.twins);
    for (const auto& loop : loops) {
      double len = 0, c[3] = {0, 0, 0}, blo[3] = {INFINITY, INFINITY, INFINITY}, bhi[3] = {-INFINITY, -INFINITY, -INFINITY};
      for (size_t i = 0; i < loop.size(); ++i) {
        const uint32_t a = loop[i], b = loop[(i + 1) % loop.size()];
        len += std::hypot(pos[a * 3] - pos[b * 3], pos[a * 3 + 1] - pos[b * 3 + 1], pos[a * 3 + 2] - pos[b * 3 + 2]);
        for (int k = 0; k < 3; ++k) c[k] += pos[size_t(a) * 3 + k] / double(loop.size()), blo[k] = std::min(blo[k], pos[size_t(a) * 3 + k]), bhi[k] = std::max(bhi[k], pos[size_t(a) * 3 + k]);
      }
      if (len < std::max(4 * T, 6.0)) continue;  // a pinhole, a gap between panels
      const double H = hi[2] - lo[2];
      std::string kind = "opening";
      if (blo[2] < lo[2] + 0.1 * H && bhi[0] - blo[0] > 0.5 * (hi[0] - lo[0])) kind = "underside";
      else if (blo[2] < lo[2] + 0.35 * H && std::fabs(c[1] - (lo[1] + hi[1]) / 2) > 0.3 * (hi[1] - lo[1])) kind = "wheel arch";
      else if (c[2] > lo[2] + 0.5 * H) kind = "window";
      openings.push_back({{"kind", kind}, {"length", std::round(len * 10) / 10}, {"at", {c[0], c[1], c[2]}}, {"size", {bhi[0] - blo[0], bhi[1] - blo[1], bhi[2] - blo[2]}}});
    }
  }
  // fewer triangles where it is flat, moving nothing more than a hair
  size_t before = m.faceCount();
  thinTriangles(m, params.value("reduceTolerance", std::max(0.005, vox * 0.08)), params.value("innerTolerance", 0.05 * T), [&](const std::array<double, 3>& p, double r) {
    const auto h = whole.tree.closestPointToPoint({p[0], p[1], p[2]}, r);
    return bool(h && h->distance <= r);
  }, -INFINITY);
  lap("fewer triangles");
  // Nothing past the model's own extent: a corner the grid left outside the box the
  // model fits in (at a sharp tail, with a coarse grid for a thick wall) stands proud
  // by definition; it goes back onto the model where it is nearest. (Not one on the inside, as at the
  // wall's foot: the nearest skin is a wall away, and moved there it would cut a notch into the wall.)
  int pulledIn = 0;
  {
    double mlo[3] = {INFINITY, INFINITY, INFINITY}, mhi[3] = {-INFINITY, -INFINITY, -INFINITY};
    for (size_t v = 0; v < mesh.vertexCount(); ++v)
      for (int k = 0; k < 3; ++k) mlo[k] = std::min(mlo[k], double(mesh.pos[v * 3 + k])), mhi[k] = std::max(mhi[k], double(mesh.pos[v * 3 + k]));
    const double tol = 1e-3;
    for (size_t v = 0; v < m.vertexCount(); ++v) {
      float* q = &m.pos[v * 3];
      bool out = false;
      for (int k = 0; k < 3; ++k) out = out || q[k] < mlo[k] - tol || q[k] > mhi[k] + tol;
      if (!out) continue;
      const auto h = whole.tree.closestPointToPoint({q[0], q[1], q[2]}, INFINITY);
      if (!h) continue;
      const bool skin = h->distance < 0.5 * wmap.least;
      for (int k = 0; k < 3; ++k) q[k] = float(std::clamp(skin ? h->point[k] : double(q[k]), mlo[k], mhi[k]));
      ++pulledIn;
    }
  }
  StepOut o;
  o.mesh = std::move(m);
  lap("done");
  size_t notSkin = 0;
  for (int8_t x : out) notSkin += x == 0;
  o.info = {{"method", "field"}, {"wall", T}, {"thinParts", thicken ? "thicken" : "model"}, {"thickenedFrom", hiddenFaces}, {"cell", vox}, {"outerFaces", SF}, {"wrapCell", c}, {"insideAir", double(insideAir) * c * c * c}, {"cavityRadii", cavityRadii}, {"sides", sides}, {"seenThrough", seenThrough}, {"hanging", hanging}, {"wheels", wheels}, {"dropped", dropped}, {"leftOut", notSkin}, {"openings", openings}, {"snapped", snapped}, {"beforeReduce", before}, {"thinShare", thinShareSeen}, {"times", times}};
  if (ownSkin && oldWall >= 0) o.info["oldWall"] = oldWall, o.info["oldSkinLeft"] = oldSkinLeft;
  return o;
}

}  // namespace

}  // namespace anvil
