// The stepped Hollow on the Wrap Hollow's wall (Anvil 2.0): the wall is the Wrap
// Hollow's (the outside found by wrapping the car, the wall built inwards from it,
// its outside laid on the original); then every opening the stepped Hollow found
// (placed by the page with the user's choices, handed over as smooth outlines) is
// pushed through as a square block, as deep as chosen, and cut exactly. A block
// keeps clear of the outside skin seen across its opening (beside a front arch,
// the bonnet seen from above): a wall deep under that skin stays, past the
// opening's mouth. Nothing under masking tape is cut by a block. Loose bits the
// cuts set free go, and are listed. The checks: every opening empty, the outside
// where it was.
#include <algorithm>
#include <array>
#include <atomic>
#include <chrono>
#include <cmath>
#include <functional>
#include <map>
#include <optional>
#include <unordered_map>
#include <string>
#include <vector>

#include <manifold/cross_section.h>
#include <manifold/manifold.h>
#include <manifold/polygon.h>
#include <openvdb/openvdb.h>
#include <openvdb/tools/LevelSetFilter.h>
#include <openvdb/tools/MeshToVolume.h>
#include <openvdb/tools/VolumeToMesh.h>
#include <openvdb/tree/LeafManager.h>
#include <tbb/parallel_for.h>

#include "bvh.h"
#include "fill.h"
#include "mesh.h"
#include "rays.h"
#include "openings.h"
#include "queries.h"
#include "skins.h"
#include "steps.h"
#include "tape.h"

namespace anvil {

StepOut applyFieldHollow(const Mesh& mesh, const nlohmann::json& params);

namespace {
using manifold::CrossSection;
using manifold::Manifold;
using manifold::MeshGL64;
using manifold::Polygons;
using manifold::SimplePolygon;
using manifold::vec2;
using manifold::vec3;
using V3 = std::array<double, 3>;

double dot(const V3& a, const V3& b) { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; }
V3 cross(const V3& a, const V3& b) { return {a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]}; }
V3 unit(const V3& a) {
  const double l = std::sqrt(dot(a, a));
  return l > 0 ? V3{a[0] / l, a[1] / l, a[2] / l} : V3{0, 0, 0};
}
V3 v3(const nlohmann::json& j) { return {j[0].get<double>(), j[1].get<double>(), j[2].get<double>()}; }

Manifold solidOfMesh(const Mesh& mesh) {
  MeshGL64 gl;
  gl.numProp = 3;
  gl.vertProperties.assign(mesh.pos.begin(), mesh.pos.end());
  gl.triVerts.assign(mesh.idx.begin(), mesh.idx.end());
  gl = gl.Merge();  // (it hands back the joined mesh)
  Manifold m(gl);
  if (m.Status() != Manifold::Error::NoError || m.IsEmpty()) return Manifold();
  if (m.Volume() < 0) {
    for (size_t t = 0; t < gl.triVerts.size(); t += 3) std::swap(gl.triVerts[t + 1], gl.triVerts[t + 2]);
    m = Manifold(gl);
  }
  return m;
}
// (Corners the solid library keeps twice along a seam between pieces made apart, the
// model and a grid surface, are merged: the result is one connected surface.)
Mesh meshOfSolid(const Manifold& m) {
  const MeshGL64 out = m.GetMeshGL64();
  std::vector<uint64_t> to(out.NumVert());
  for (size_t v = 0; v < to.size(); ++v) to[v] = v;
  for (size_t i = 0; i < out.mergeFromVert.size(); ++i) to[out.mergeFromVert[i]] = out.mergeToVert[i];
  std::vector<uint32_t> id(out.NumVert(), UINT32_MAX);
  Mesh r;
  for (size_t v = 0; v < to.size(); ++v) {
    uint64_t t = v;
    while (to[t] != t) t = to[t];
    to[v] = t;
  }
  for (size_t v = 0; v < to.size(); ++v) {
    if (to[v] != v) continue;
    id[v] = uint32_t(r.pos.size() / 3);
    for (int k = 0; k < 3; ++k) r.pos.push_back(float(out.vertProperties[v * out.numProp + k]));
  }
  r.idx.reserve(out.triVerts.size());
  for (uint64_t v : out.triVerts) r.idx.push_back(id[to[v]]);
  return r;
}
Manifold levelToSolid(openvdb::FloatGrid& grid, double iso) {
  std::vector<openvdb::Vec3s> pts;
  std::vector<openvdb::Vec3I> tris;
  std::vector<openvdb::Vec4I> quads;
  openvdb::tools::volumeToMesh(grid, pts, tris, quads, iso, 0.0);
  if (pts.empty()) return Manifold();
  MeshGL64 gl;
  gl.numProp = 3;
  for (const auto& q : pts) gl.vertProperties.insert(gl.vertProperties.end(), {q.x(), q.y(), q.z()});
  for (const auto& q : quads) gl.triVerts.insert(gl.triVerts.end(), {uint64_t(q[0]), uint64_t(q[1]), uint64_t(q[2]), uint64_t(q[0]), uint64_t(q[2]), uint64_t(q[3])});
  for (const auto& t : tris) gl.triVerts.insert(gl.triVerts.end(), {uint64_t(t[0]), uint64_t(t[1]), uint64_t(t[2])});
  gl = gl.Merge();  // (it hands back the joined mesh)
  Manifold m(gl);
  if (m.Status() != Manifold::Error::NoError) return Manifold();
  if (m.Volume() < 0) {
    for (size_t t = 0; t < gl.triVerts.size(); t += 3) std::swap(gl.triVerts[t + 1], gl.triVerts[t + 2]);
    m = Manifold(gl);
  }
  return m;
}

struct Opening {
  std::string kind;
  V3 r, u, d, origin;
  double h = 0.2, from = 0, mouth = 0;
  std::vector<V3> guard;
  struct Part {
    double deep;
    Polygons loops;
  };
  std::vector<Part> parts;
  double x0 = 1e300, x1 = -1e300, y0 = 1e300, y1 = -1e300, deepMost = -1e300;  // the outline's extent in its own picture
  manifold::mat3x4 toWorld(double t0) const {
    manifold::mat3x4 T;
    for (int k = 0; k < 3; ++k) T[0][k] = r[k], T[1][k] = u[k], T[2][k] = d[k], T[3][k] = origin[k] + d[k] * t0;
    return T;
  }
  // Within its outline's box (grown by e) and between where its block starts and its depth.
  bool around(const V3& p, double e) const {
    const V3 q{p[0] - origin[0], p[1] - origin[1], p[2] - origin[2]};
    const double x = dot(q, r), y = dot(q, u), t = dot(q, d);
    return x >= x0 - e && x <= x1 + e && y >= y0 - e && y <= y1 + e && t >= from - e && t <= deepMost + e;
  }
};

// The faces seen first from each of the given directions (rays every `step` across the car).
std::vector<uint8_t> seenFrom(const Mesh& mesh, const RayCaster& rc, const std::vector<V3>& dirs, double step) {
  // (set from several threads at once: atomic flags, copied out at the end)
  std::vector<std::atomic<uint8_t>> seenA(mesh.faceCount());
  for (auto& x : seenA) x.store(0, std::memory_order_relaxed);
  double lo[3] = {1e300, 1e300, 1e300}, hi[3] = {-1e300, -1e300, -1e300};
  for (size_t v = 0; v < mesh.vertexCount(); ++v)
    for (int k = 0; k < 3; ++k) lo[k] = std::min(lo[k], double(mesh.pos[v * 3 + k])), hi[k] = std::max(hi[k], double(mesh.pos[v * 3 + k]));
  for (const V3& d0 : dirs) {
    const V3 d = unit(d0);
    const V3 up = std::fabs(d[2]) > 0.9 ? V3{1, 0, 0} : V3{0, 0, 1};
    const V3 a = unit(cross(d, up)), b = cross(a, d);
    double a0 = 1e300, a1 = -1e300, b0 = 1e300, b1 = -1e300, s0 = 1e300;
    for (int c = 0; c < 8; ++c) {
      const V3 p{c & 1 ? hi[0] : lo[0], c & 2 ? hi[1] : lo[1], c & 4 ? hi[2] : lo[2]};
      a0 = std::min(a0, dot(p, a)), a1 = std::max(a1, dot(p, a)), b0 = std::min(b0, dot(p, b)), b1 = std::max(b1, dot(p, b)), s0 = std::min(s0, dot(p, d));
    }
    const int W = int((a1 - a0) / step) + 2, H = int((b1 - b0) / step) + 2;
    tbb::parallel_for(0, H, [&](int j) {
      for (int i = 0; i < W; ++i) {
        const double x = a0 + (i + 0.5) * step, y = b0 + (j + 0.5) * step;
        const V3 o{a[0] * x + b[0] * y + d[0] * (s0 - 1), a[1] * x + b[1] * y + d[1] * (s0 - 1), a[2] * x + b[2] * y + d[2] * (s0 - 1)};
        const auto hit = rc.firstHit(o, d);
        if (hit.face >= 0) seenA[size_t(hit.face)].store(1, std::memory_order_relaxed);
      }
    });
  }
  std::vector<uint8_t> seen(seenA.size());
  for (size_t f = 0; f < seen.size(); ++f) seen[f] = seenA[f].load(std::memory_order_relaxed);
  return seen;
}

// ---------------------------------------------------------------- the Clay Hollow's grid tools

struct Grid3 {
  int nx, ny, nz;
  size_t N() const { return size_t(nx) * ny * nz; }
  size_t at(int i, int j, int k) const { return (size_t(k) * ny + j) * nx + i; }
};
// The triangles (all, or those keep marks) sampled onto the grid, finely enough that nothing slips through.
void rasterise(const Mesh& m, const std::vector<uint8_t>* keep, const V3& o, double h, const Grid3& g, std::vector<uint8_t>& out) {
  const size_t F = m.faceCount();
  // (several threads may mark the same cell: atomic flags, copied out at the end)
  std::vector<std::atomic<uint8_t>> mark(out.size());
  for (size_t q = 0; q < out.size(); ++q) mark[q].store(out[q], std::memory_order_relaxed);
  tbb::parallel_for(size_t(0), F, [&](size_t f) {
    if (keep && !(*keep)[f]) return;
    const float *a = &m.pos[size_t(m.idx[f * 3]) * 3], *b = &m.pos[size_t(m.idx[f * 3 + 1]) * 3], *c = &m.pos[size_t(m.idx[f * 3 + 2]) * 3];
    const double l = std::max({std::hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]), std::hypot(c[0] - a[0], c[1] - a[1], c[2] - a[2]), std::hypot(c[0] - b[0], c[1] - b[1], c[2] - b[2])});
    const int s = std::max(1, int(std::ceil(l / (h * 0.4))));
    for (int u = 0; u <= s; ++u)
      for (int v = 0; v <= s - u; ++v) {
        const int w = s - u - v;
        const int i = int(std::floor(((a[0] * double(w) + b[0] * double(u) + c[0] * double(v)) / s - o[0]) / h));
        const int j = int(std::floor(((a[1] * double(w) + b[1] * double(u) + c[1] * double(v)) / s - o[1]) / h));
        const int k = int(std::floor(((a[2] * double(w) + b[2] * double(u) + c[2] * double(v)) / s - o[2]) / h));
        if (i < 0 || j < 0 || k < 0 || i >= g.nx || j >= g.ny || k >= g.nz) continue;
        mark[g.at(i, j, k)].store(1, std::memory_order_relaxed);
      }
  });
  for (size_t q = 0; q < out.size(); ++q) out[q] = mark[q].load(std::memory_order_relaxed);
}
// Euclidean distance (in cells) from each cell to the nearest seed cell (Felzenszwalb & Huttenlocher), lines in parallel.
std::vector<float> distanceTo(const std::vector<uint8_t>& seed, const Grid3& g) {
  const size_t N = g.N();
  std::vector<float> d(N);
  for (size_t p = 0; p < N; ++p) d[p] = seed[p] ? 0.f : INFINITY;
  const auto pass = [&](int len, size_t stride, size_t lines, const std::function<size_t(size_t)>& start) {
    tbb::parallel_for(size_t(0), lines, [&](size_t L) {
      std::vector<double> f(len), dd(len), z(len + 1);
      std::vector<int> v(len);
      const size_t s0 = start(L);
      for (int q = 0; q < len; ++q) f[q] = d[s0 + q * stride];
      int k = 0;
      v[0] = 0, z[0] = -INFINITY, z[1] = INFINITY;
      for (int q = 1; q < len; ++q) {
        if (std::isinf(f[q])) continue;
        if (std::isinf(f[v[k]])) {
          v[k] = q;
          continue;
        }
        double sx = (f[q] + double(q) * q - (f[v[k]] + double(v[k]) * v[k])) / (2.0 * q - 2.0 * v[k]);
        while (sx <= z[k]) {
          --k;
          sx = (f[q] + double(q) * q - (f[v[k]] + double(v[k]) * v[k])) / (2.0 * q - 2.0 * v[k]);
        }
        ++k;
        v[k] = q, z[k] = sx, z[k + 1] = INFINITY;
      }
      if (std::isinf(f[v[0]])) {
        for (int q = 0; q < len; ++q) d[s0 + q * stride] = INFINITY;
        return;
      }
      k = 0;
      for (int q = 0; q < len; ++q) {
        while (z[k + 1] < q) ++k;
        d[s0 + q * stride] = float((q - v[k]) * double(q - v[k]) + f[v[k]]);
      }
    });
  };
  const int nx = g.nx, ny = g.ny, nz = g.nz;
  const size_t sxy = size_t(nx) * ny;
  pass(nx, 1, size_t(ny) * nz, [&](size_t L) { return L * nx; });
  pass(ny, nx, size_t(nx) * nz, [&](size_t L) { return (L / nx) * sxy + (L % nx); });
  pass(nz, sxy, sxy, [&](size_t L) { return L; });
  tbb::parallel_for(size_t(0), N, [&](size_t p) { d[p] = std::sqrt(d[p]); });
  return d;
}
// A closed surface round the cells where val > 0 (values at cell centres), by
// marching tetrahedra (each cube cut the same way into six): always closed, never
// folded over itself. Cells on the grid's edge count as outside.
Mesh isoSurface(const std::vector<float>& val, const Grid3& g, const V3& o, double h) {
  const int nx = g.nx, ny = g.ny, nz = g.nz;
  const size_t sxy = size_t(nx) * ny, N = g.N();
  const auto vv = [&](size_t q) {
    const int i = int(q % nx), j = int((q / nx) % ny), k = int(q / sxy);
    return i == 0 || j == 0 || k == 0 || i == nx - 1 || j == ny - 1 || k == nz - 1 ? -1.f : val[q];
  };
  const auto at = [&](size_t q, int c) {
    const int ijk[3] = {int(q % nx), int((q / nx) % ny), int(q / sxy)};
    return o[c] + (ijk[c] + 0.5) * h;
  };
  const auto ekey = [&](size_t a, size_t b) { return a < b ? uint64_t(a) * N + b : uint64_t(b) * N + a; };
  // Each layer of cubes on its own thread: its triangles as the grid edges their
  // corners lie on; the corners are numbered once all are known.
  std::vector<std::vector<uint64_t>> part(size_t(std::max(0, nz - 1)));
  const size_t off[3] = {1, size_t(nx), sxy};
  const int perms[6][2] = {{0, 1}, {0, 2}, {1, 0}, {1, 2}, {2, 0}, {2, 1}};
  tbb::parallel_for(0, std::max(0, nz - 1), [&](int k) {
    std::vector<uint64_t>& out = part[size_t(k)];
    const auto mid = [&](const std::array<size_t, 2>& e, int c) { return (at(e[0], c) + at(e[1], c)) / 2; };
    const auto tri = [&](const std::array<size_t, 2>& e1, const std::array<size_t, 2>& e2, const std::array<size_t, 2>& e3, const std::vector<size_t>& ins, const std::vector<size_t>& outs) {
      V3 A, B, C;
      for (int c = 0; c < 3; ++c) A[c] = mid(e1, c), B[c] = mid(e2, c), C[c] = mid(e3, c);
      const V3 nrm = cross({B[0] - A[0], B[1] - A[1], B[2] - A[2]}, {C[0] - A[0], C[1] - A[1], C[2] - A[2]});
      double sgn = 0;
      for (int c = 0; c < 3; ++c) {
        double po = 0, pi = 0;
        for (size_t q : outs) po += at(q, c);
        for (size_t q : ins) pi += at(q, c);
        sgn += nrm[c] * (po / outs.size() - pi / ins.size());
      }
      const uint64_t a = ekey(e1[0], e1[1]), b = ekey(e2[0], e2[1]), c2 = ekey(e3[0], e3[1]);
      if (sgn < 0) out.insert(out.end(), {a, c2, b});
      else out.insert(out.end(), {a, b, c2});
    };
    for (int j = 0; j < ny - 1; ++j)
      for (int i = 0; i < nx - 1; ++i) {
        const size_t g0 = g.at(i, j, k), g7 = g0 + 1 + nx + sxy;
        int inside = 0;
        for (size_t q : {g0, g0 + 1, g0 + nx, g0 + 1 + nx, g0 + sxy, g0 + 1 + sxy, g0 + nx + sxy, g7})
          if (vv(q) > 0) ++inside;
        if (inside == 0 || inside == 8) continue;
        for (const auto& pr : perms) {
          const size_t t4[4] = {g0, g0 + off[pr[0]], g0 + off[pr[0]] + off[pr[1]], g7};
          std::vector<size_t> ins, outs;
          for (size_t q : t4) (vv(q) > 0 ? ins : outs).push_back(q);
          if (ins.empty() || outs.empty()) continue;
          if (ins.size() != 2) {
            const size_t lone = ins.size() == 1 ? ins[0] : outs[0];
            const std::vector<size_t>& rest = ins.size() == 1 ? outs : ins;
            tri({lone, rest[0]}, {lone, rest[1]}, {lone, rest[2]}, ins, outs);
          } else {
            const size_t p = ins[0], q = ins[1], r = outs[0], s2 = outs[1];
            tri({p, r}, {p, s2}, {q, s2}, ins, outs);
            tri({p, r}, {q, s2}, {q, r}, ins, outs);
          }
        }
      }
  });
  size_t total = 0;
  for (const auto& p : part) total += p.size();
  std::vector<uint64_t> keys;
  keys.reserve(total);
  for (const auto& p : part) keys.insert(keys.end(), p.begin(), p.end());
  std::vector<uint64_t> corners = keys;
  std::sort(corners.begin(), corners.end());
  corners.erase(std::unique(corners.begin(), corners.end()), corners.end());
  Mesh m;
  m.pos.resize(corners.size() * 3);
  tbb::parallel_for(size_t(0), corners.size(), [&](size_t v) {
    const size_t a = size_t(corners[v] / N), b = size_t(corners[v] % N);
    // (Never right on a grid point: corners of different edges would meet there and pinch the surface.)
    const double va = vv(a), t = std::min(0.999, std::max(0.001, va / (va - vv(b))));
    for (int c = 0; c < 3; ++c) m.pos[v * 3 + c] = float(at(a, c) + (at(b, c) - at(a, c)) * t);
  });
  m.idx.resize(keys.size());
  tbb::parallel_for(size_t(0), keys.size(), [&](size_t i) { m.idx[i] = uint32_t(std::lower_bound(corners.begin(), corners.end(), keys[i]) - corners.begin()); });
  return m;
}
Manifold gridSolid(const Mesh& m) {
  MeshGL64 gl;
  gl.numProp = 3;
  gl.vertProperties.assign(m.pos.begin(), m.pos.end());
  gl.triVerts.assign(m.idx.begin(), m.idx.end());
  Manifold s(gl);
  if (s.Status() != Manifold::Error::NoError) return Manifold();
  return s;
}
// Grown by a cube of r cells each way.
std::vector<uint8_t> boxDilate(const std::vector<uint8_t>& src, const Grid3& g, int r) {
  std::vector<uint8_t> cur = src;
  const size_t sxy = size_t(g.nx) * g.ny;
  const std::array<std::pair<size_t, int>, 3> axes{{{1, g.nx}, {size_t(g.nx), g.ny}, {sxy, g.nz}}};
  for (const auto& [stride, len] : axes) {
    std::vector<uint8_t> next(cur.size(), 0);
    const size_t lines = cur.size() / len;
    tbb::parallel_for(size_t(0), lines, [&](size_t L) {
      const size_t base = stride == 1 ? L * len : stride == size_t(g.nx) ? (L / g.nx) * sxy + (L % g.nx) : L;
      std::vector<int> pre(len + 1, 0);
      for (int t = 0; t < len; ++t) pre[t + 1] = pre[t] + (cur[base + t * stride] ? 1 : 0);
      for (int t = 0; t < len; ++t)
        if (pre[std::min(len, t + r + 1)] - pre[std::max(0, t - r)] > 0) next[base + t * stride] = 1;
    });
    cur.swap(next);
  }
  return cur;
}
// The cells closed in all round by the surface (thickened a cell): from none of them
// does a straight line up, to either side or to either end leave the grid unmet.
std::vector<uint8_t> closedIn(const std::vector<uint8_t>& surf, const Grid3& g) {
  const std::vector<uint8_t> thick = boxDilate(surf, g, 1);
  std::vector<uint8_t> open(g.N(), 0);
  for (int k = 0; k < g.nz; ++k)
    for (int i = 0; i < g.nx; ++i) {
      for (int j = g.ny - 1; j >= 0 && !thick[g.at(i, j, k)]; --j) open[g.at(i, j, k)] = 1;
      for (int j = 0; j < g.ny && !thick[g.at(i, j, k)]; ++j) open[g.at(i, j, k)] = 1;
    }
  for (int k = 0; k < g.nz; ++k)
    for (int j = 0; j < g.ny; ++j) {
      for (int i = 0; i < g.nx && !thick[g.at(i, j, k)]; ++i) open[g.at(i, j, k)] = 1;
      for (int i = g.nx - 1; i >= 0 && !thick[g.at(i, j, k)]; --i) open[g.at(i, j, k)] = 1;
    }
  for (int j = 0; j < g.ny; ++j)
    for (int i = 0; i < g.nx; ++i)
      for (int k = g.nz - 1; k >= 0 && !thick[g.at(i, j, k)]; --k) open[g.at(i, j, k)] = 1;
  for (auto& x : open) x = x ? 0 : 1;
  return open;
}
// Closed (every edge once each way) and its faces turned outwards.
bool closedOutwards(const Mesh& m) {
  std::unordered_map<uint64_t, int> e;
  const size_t V = m.vertexCount();
  for (size_t t = 0; t < m.idx.size(); t += 3)
    for (int k = 0; k < 3; ++k) {
      const uint64_t key = uint64_t(m.idx[t + k]) * V + m.idx[t + (k + 1) % 3];
      if (!e.emplace(key, 1).second) return false;
    }
  for (const auto& [key, x] : e)
    if (!e.count((key % V) * V + key / V)) return false;
  double vol = 0;
  for (size_t t = 0; t < m.idx.size(); t += 3) {
    const float *a = &m.pos[size_t(m.idx[t]) * 3], *b = &m.pos[size_t(m.idx[t + 1]) * 3], *c = &m.pos[size_t(m.idx[t + 2]) * 3];
    vol += double(a[0]) * (double(b[1]) * c[2] - double(b[2]) * c[1]) - double(a[1]) * (double(b[0]) * c[2] - double(b[2]) * c[0]) + double(a[2]) * (double(b[0]) * c[1] - double(b[1]) * c[0]);
  }
  return vol > 0;
}

// A model that is already hollow, a thin shell closed all round and turned the
// right way out: which of its triangles are its inner skin (1). Empty for
// anything else (a solid, a single skin, a model with open edges). (Ported from
// shellwall.ts innerSkinOf, with shell.ts wallEstimate.)
// The wall of an already hollow model: from outward-looking faces, how far the next surface
// inwards is (the middle of 500 samples), as shell.ts wallEstimate. None: not a shell.
std::optional<double> shellWall(const Mesh& mesh, const RayCaster& cast) {
  const size_t F = mesh.faceCount();
  double lo[3] = {INFINITY, INFINITY, INFINITY}, hi[3] = {-INFINITY, -INFINITY, -INFINITY};
  for (size_t v = 0; v < mesh.vertexCount(); ++v)
    for (int k = 0; k < 3; ++k) lo[k] = std::min(lo[k], double(mesh.pos[v * 3 + k])), hi[k] = std::max(hi[k], double(mesh.pos[v * 3 + k]));
  // already hollow? from outward-looking faces the next surface inwards is close by
  const double eps = std::hypot(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]) * 1e-5;
  std::vector<uint32_t> all(F);
  for (uint32_t f = 0; f < F; ++f) all[f] = f;
  std::vector<double> walls;
  for (uint32_t f : sampleFaces(all, 500)) {
    const float *a = &mesh.pos[size_t(mesh.idx[f * 3]) * 3], *b = &mesh.pos[size_t(mesh.idx[f * 3 + 1]) * 3], *c = &mesh.pos[size_t(mesh.idx[f * 3 + 2]) * 3];
    const Vec3 u{double(b[0]) - a[0], double(b[1]) - a[1], double(b[2]) - a[2]}, w{double(c[0]) - a[0], double(c[1]) - a[1], double(c[2]) - a[2]};
    Vec3 n{u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]};
    const double l = std::sqrt(n[0] * n[0] + n[1] * n[1] + n[2] * n[2]);
    if (!(l > 0)) continue;
    for (auto& x : n) x /= l;
    const Vec3 ctr{(double(a[0]) + b[0] + c[0]) / 3, (double(a[1]) + b[1] + c[1]) / 3, (double(a[2]) + b[2] + c[2]) / 3};
    if (std::isfinite(cast.first({ctr[0] + n[0] * eps, ctr[1] + n[1] * eps, ctr[2] + n[2] * eps}, n))) continue;
    const double d = cast.first({ctr[0] - n[0] * eps, ctr[1] - n[1] * eps, ctr[2] - n[2] * eps}, {-n[0], -n[1], -n[2]});
    if (std::isfinite(d)) walls.push_back(d + eps);
  }
  if (walls.empty()) return {};
  if (walls.empty()) return std::nullopt;
  std::sort(walls.begin(), walls.end());
  return walls[walls.size() / 2];
}

std::vector<uint8_t> innerSkinOf(const Mesh& mesh) {
  if (!closedOutwards(mesh)) return {};
  const RayCaster cast(mesh.pos, mesh.idx);
  const size_t F = mesh.faceCount();
  double lo[3] = {INFINITY, INFINITY, INFINITY}, hi[3] = {-INFINITY, -INFINITY, -INFINITY};
  for (size_t v = 0; v < mesh.vertexCount(); ++v)
    for (int k = 0; k < 3; ++k) lo[k] = std::min(lo[k], double(mesh.pos[v * 3 + k])), hi[k] = std::max(hi[k], double(mesh.pos[v * 3 + k]));
  // already hollow? from outward-looking faces the next surface inwards is close by
  const double eps = std::hypot(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]) * 1e-5;
  std::vector<uint32_t> all(F);
  for (uint32_t f = 0; f < F; ++f) all[f] = f;
  std::vector<double> walls;
  for (uint32_t f : sampleFaces(all, 500)) {
    const float *a = &mesh.pos[size_t(mesh.idx[f * 3]) * 3], *b = &mesh.pos[size_t(mesh.idx[f * 3 + 1]) * 3], *c = &mesh.pos[size_t(mesh.idx[f * 3 + 2]) * 3];
    const Vec3 u{double(b[0]) - a[0], double(b[1]) - a[1], double(b[2]) - a[2]}, w{double(c[0]) - a[0], double(c[1]) - a[1], double(c[2]) - a[2]};
    Vec3 n{u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]};
    const double l = std::sqrt(n[0] * n[0] + n[1] * n[1] + n[2] * n[2]);
    if (!(l > 0)) continue;
    for (auto& x : n) x /= l;
    const Vec3 ctr{(double(a[0]) + b[0] + c[0]) / 3, (double(a[1]) + b[1] + c[1]) / 3, (double(a[2]) + b[2] + c[2]) / 3};
    if (std::isfinite(cast.first({ctr[0] + n[0] * eps, ctr[1] + n[1] * eps, ctr[2] + n[2] * eps}, n))) continue;
    const double d = cast.first({ctr[0] - n[0] * eps, ctr[1] - n[1] * eps, ctr[2] - n[2] * eps}, {-n[0], -n[1], -n[2]});
    if (std::isfinite(d)) walls.push_back(d + eps);
  }
  if (walls.empty()) return {};
  std::sort(walls.begin(), walls.end());
  const double wall = walls[walls.size() / 2];
  if (!(wall < (hi[2] - lo[2]) * 0.2)) return {};
  const std::vector<int8_t> label = classifySkins(mesh.pos, mesh.idx, cast, true);
  std::vector<uint8_t> inner(F, 0);
  bool any = false;
  for (size_t f = 0; f < F; ++f)
    if (label[f] == 0) inner[f] = 1, any = true;
  if (!any) return {};
  return inner;
}

// The openings the page placed (its list of blocks), each made a solid: its outline
// pushed along its view from in front of the car to its depth, keeping a wall (and a
// bit) of the skin seen across it past its mouth, and nothing under masking tape.
struct BlockSet {
  std::vector<Opening> ops;
  std::vector<Manifold> blocks;
  int guarded = 0;
};
BlockSet blocksOf(const Mesh& mesh, const nlohmann::json& list, double T, const Tape& tape, const RayCaster& rc, bool guard = true) {
  std::vector<Opening> ops;
  for (const auto& j : list) {
    Opening o;
    o.kind = j.value("kind", std::string("front"));
    if (!j.is_object() || !j.contains("r") || !j.contains("u") || !j.contains("d") || !j.contains("origin")) throw StepError("An opening of this Hollow step is damaged.");
    o.r = v3(j.at("r")), o.u = v3(j.at("u")), o.d = v3(j.at("d")), o.origin = v3(j.at("origin"));
    o.h = j.value("h", 0.2), o.from = j.value("from", 0.0), o.mouth = j.value("mouth", 0.0);
    for (const auto& g : j.value("guard", nlohmann::json::array())) o.guard.push_back(v3(g));
    for (const auto& pj : j.value("parts", nlohmann::json::array())) {
      Opening::Part part{pj.value("deep", 0.0), {}};
      for (const auto& lj : pj.value("loops", nlohmann::json::array())) {
        SimplePolygon loop;
        for (const auto& pt : lj) {
          const double x = pt[0].get<double>(), y = pt[1].get<double>();
          loop.push_back(vec2(x, y));
          o.x0 = std::min(o.x0, x), o.x1 = std::max(o.x1, x), o.y0 = std::min(o.y0, y), o.y1 = std::max(o.y1, y);
        }
        if (loop.size() >= 3) part.loops.push_back(std::move(loop));
      }
      o.deepMost = std::max(o.deepMost, part.deep);
      if (!part.loops.empty()) o.parts.push_back(std::move(part));
    }
    if (!o.parts.empty()) ops.push_back(std::move(o));
  }
  // The blocks: each outline (grown by most of a pixel, so it covers every sealed
  // spot) pushed along its view from in front of the car to its depth.
  std::vector<Manifold> blocks(ops.size());
  tbb::parallel_for(size_t(0), ops.size(), [&](size_t i) {
    const Opening& o = ops[i];
    std::vector<Manifold> ps;
    for (const auto& part : o.parts) {
      const CrossSection cs = CrossSection::EvenOdd(part.loops).Offset(o.h * 0.8, CrossSection::JoinType::Round);
      if (cs.IsEmpty()) continue;
      ps.push_back(Manifold::Extrude(cs.ToPolygons(), part.deep - o.from + 0.3).Transform(o.toWorld(o.from)));
    }
    blocks[i] = ps.empty() ? Manifold() : Manifold::BatchBoolean(ps, manifold::OpType::Add);
  });
  // The skin seen across an opening stays, a wall (and a bit) deep, past its mouth.
  int guardedBlocks = 0;
  {
    std::map<std::string, std::vector<size_t>> groups;
    for (size_t i = 0; i < ops.size(); ++i) {
      if (!guard || ops[i].guard.empty() || blocks[i].IsEmpty()) continue;
      std::string key;
      for (const V3& g : ops[i].guard) key += std::to_string(int(std::round(g[0]))) + std::to_string(int(std::round(g[1]))) + std::to_string(int(std::round(g[2]))) + ";";
      groups[key].push_back(i);
    }
    const double vox = std::clamp(T / 8, 0.05, 0.15);
    for (const auto& [key, members] : groups) {
      const std::vector<uint8_t> seen = seenFrom(mesh, rc, ops[members[0]].guard, std::min(0.15, vox));
      std::vector<openvdb::Vec3I> tris;
      for (size_t f = 0; f < mesh.faceCount(); ++f) {
        if (!seen[f]) continue;
        V3 c{0, 0, 0};
        for (int k = 0; k < 3; ++k)
          for (int a = 0; a < 3; ++a) c[a] += mesh.pos[size_t(mesh.idx[f * 3 + k]) * 3 + a] / 3.0;
        bool by = false;
        for (size_t i : members) by = by || ops[i].around(c, T + 1.5);
        if (by) tris.push_back(openvdb::Vec3I(mesh.idx[f * 3], mesh.idx[f * 3 + 1], mesh.idx[f * 3 + 2]));
      }
      if (tris.empty()) continue;
      std::vector<openvdb::Vec3s> pts(mesh.vertexCount());
      for (size_t v = 0; v < pts.size(); ++v) pts[v] = openvdb::Vec3s(mesh.pos[v * 3], mesh.pos[v * 3 + 1], mesh.pos[v * 3 + 2]);
      const auto xf = openvdb::math::Transform::createLinearTransform(vox);
      auto grid = openvdb::tools::meshToUnsignedDistanceField<openvdb::FloatGrid>(*xf, pts, tris, {}, float((T + 0.3) / vox + 3));
      const Manifold G = levelToSolid(*grid, T + 0.3);
      if (G.IsEmpty()) continue;
      for (size_t i : members) {
        const Opening& o = ops[i];
        const Manifold beyond = G.TrimByPlane(vec3(o.d[0], o.d[1], o.d[2]), dot(o.d, o.origin) + o.mouth);
        if (beyond.IsEmpty()) continue;
        blocks[i] = blocks[i] - beyond;
        ++guardedBlocks;
      }
    }
  }
  // Nothing under masking tape is cut by a block.
  if (!tape.empty()) {
    std::vector<Manifold> spots;
    for (const auto& s : tape) spots.push_back(Manifold::Sphere(s.r).Translate(vec3(s.at[0], s.at[1], s.at[2])));
    const Manifold spot = Manifold::BatchBoolean(spots, manifold::OpType::Add);
    for (auto& b : blocks)
      if (!b.IsEmpty()) b = b - spot;
  }
  return {std::move(ops), std::move(blocks), guardedBlocks};
}
}  // namespace

StepOut applySteppedWrap(const Mesh& mesh, const nlohmann::json& params, const Tape& tape) {
  const auto t0 = std::chrono::steady_clock::now();
  const auto secs = [&] { return std::round(std::chrono::duration<double>(std::chrono::steady_clock::now() - t0).count() * 10) / 10; };
  const double T = std::max(0.2, params.value("wall", 1.0));
  // 1. The wall: the Wrap Hollow's.
  nlohmann::json p2 = params;
  p2["method"] = "field";
  p2.erase("openings");
  p2.erase("blocks");
  p2.erase("detail");
  {
    const std::string d = params.value("detail", std::string("normal"));
    if (d == "fine") p2["detail"] = T / 16;
    else if (d == "fast") p2["detail"] = T / 5;
  }
  // Fine-tune: the closed floor kept, the inside rounded (smooth: a share of the wall)
  if (params.contains("floor") && params["floor"].is_boolean()) p2["keepFloor"] = !params["floor"].get<bool>();
  StepOut w = applyFieldHollow(mesh, p2);
  const double tWall = secs();
  Manifold R = solidOfMesh(w.mesh);
  if (R.IsEmpty()) throw StepError("The wall did not come out as one closed solid, so the openings could not be cut.");
  // 2. The openings, as the page placed them.
  const RayCaster rc(mesh.pos, mesh.idx);
  // the openings: the page's (when it sends them) or found here, with the user's choices
  int leftOut = params.value("leftOut", 0);
  const nlohmann::json blockList = params.contains("blocks") ? params["blocks"] : steppedOpenings(mesh, T, params.contains("openings") ? params["openings"] : nlohmann::json::object(), "", &leftOut);
  BlockSet bs = blocksOf(mesh, blockList, T, tape, rc);
  std::vector<Opening>& ops = bs.ops;
  std::vector<Manifold>& blocks = bs.blocks;
  const int guardedBlocks = bs.guarded;
  // 3. One cut.
  std::vector<Manifold> live;
  for (const auto& b : blocks)
    if (!b.IsEmpty()) live.push_back(b);
  Manifold cut = live.empty() ? R : R - Manifold::BatchBoolean(live, manifold::OpType::Add);
  // Pieces the cuts set free go, listed: of each piece the wall had, only its
  // biggest remainder stays (an inside wall the blocks cut loose is no part of the body).
  nlohmann::json loose = nlohmann::json::array(), looseAt = nlohmann::json::array();
  {
    std::vector<Manifold> parts = cut.Decompose();
    if (parts.size() > 1) {
      const std::vector<Manifold> before = R.Decompose();
      std::vector<int> owner(parts.size(), 0);
      if (before.size() > 1)
        for (size_t i = 0; i < parts.size(); ++i) {
          double best = 0;
          for (size_t k = 0; k < before.size(); ++k) {
            const double v = (parts[i] ^ before[k]).Volume();
            if (v > best) best = v, owner[i] = int(k);
          }
        }
      std::vector<int> biggest(before.size(), -1);
      for (size_t i = 0; i < parts.size(); ++i)
        if (biggest[owner[i]] < 0 || parts[i].Volume() > parts[biggest[owner[i]]].Volume()) biggest[owner[i]] = int(i);
      std::vector<Manifold> keep;
      for (size_t i = 0; i < parts.size(); ++i) {
        if (biggest[owner[i]] == int(i)) {
          keep.push_back(parts[i]);
          continue;
        }
        const manifold::Box bb = parts[i].BoundingBox();
        loose.push_back(parts[i].Volume());
        looseAt.push_back({(bb.min.x + bb.max.x) / 2, (bb.min.y + bb.max.y) / 2, (bb.min.z + bb.max.z) / 2});
      }
      cut = Manifold::BatchBoolean(keep, manifold::OpType::Add);
    }
  }
  // 4. The checks: every opening empty; the outside where it was (away from the cuts).
  int blockLeft = 0;
  for (const auto& b : blocks)
    if (!b.IsEmpty() && (cut ^ b).Volume() > 1e-3) ++blockLeft;
  Mesh out = meshOfSolid(cut);
  double skinKept = 1;
  {
    const std::vector<uint8_t> outer = seenFrom(mesh, rc, {V3{0, -1, 0}, V3{0, 1, 0}, V3{1, 0, 0}, V3{-1, 0, 0}, V3{0, 0, -1}}, 0.25);
    const MeshBVH tree(out.pos, out.idx);
    size_t skin = 0, kept = 0;
    const size_t every = std::max<size_t>(1, mesh.faceCount() / 40000);
    for (size_t f = 0; f < mesh.faceCount(); f += every) {
      if (!outer[f]) continue;
      V3 c{0, 0, 0};
      for (int k = 0; k < 3; ++k)
        for (int a = 0; a < 3; ++a) c[a] += mesh.pos[size_t(mesh.idx[f * 3 + k]) * 3 + a] / 3.0;
      bool atCut = false;
      for (const auto& o : ops) atCut = atCut || o.around(c, 3 * o.h);
      if (atCut) continue;
      ++skin;
      const auto hit = tree.closestPointToPoint(c, 1.0);
      if (hit && hit->distance <= 0.01) ++kept;
    }
    if (skin) skinKept = double(kept) / double(skin);
  }
  nlohmann::json kinds = nlohmann::json::object();
  for (const auto& o : ops) kinds[o.kind] = kinds.value(o.kind, 0) + 1;
  kinds["underside"] = 1;
  StepOut o;
  o.mesh = std::move(out);
  o.info = {{"method", "stepped"},
            {"builtOn", "wrap"},
            {"openings", kinds},
            {"leftOut", leftOut},
            {"removed", w.info.value("leftOut", 0)},
            {"blockPoints", int(ops.size())},
            {"blockLeft", blockLeft},
            {"skinKept", skinKept},
            {"loose", int(loose.size())},
            {"looseVolumes", loose},
            {"looseAt", looseAt},
            {"guarded", guardedBlocks},
            {"wrap", w.info},
            {"times", {{"wall", tWall}, {"done", secs()}}}};
  return o;
}

}  // namespace anvil

namespace anvil {

// The painted wall at a point (the Hollow's base wall, Lighten the top, painted strokes), as thicknessAt.
// (Shell's wall reads it too: shellstep.cpp)
double wallAtPoint(const nlohmann::json& params, double T, double zmin, double zmax, const V3& p) {
  double t = T;
  if (params.contains("top") && params["top"].is_number()) {
    const double top = params["top"].get<double>();
    t = T + (top - T) * std::clamp((p[2] - zmin) / std::max(zmax - zmin, 1e-6), 0.0, 1.0);
  }
  if (params.contains("strokes") && params["strokes"].is_array())
    for (const auto& s : params["strokes"]) {
      if (!s.contains("at") || !s["at"].is_array() || s["at"].size() != 3) continue;
      const double r = s.value("radius", 0.0);
      if (!(r > 0)) continue;
      const double d = std::sqrt(std::pow(p[0] - s["at"][0].get<double>(), 2) + std::pow(p[1] - s["at"][1].get<double>(), 2) + std::pow(p[2] - s["at"][2].get<double>(), 2));
      if (d >= r) continue;
      const double x = d / r, w = 1 - x * x * (3 - 2 * x);
      t = t + (s.value("wall", T) - t) * w;
    }
  return t;
}

// The Clay Hollow in the engine (Anvil 2.0), its own steps as the page's: the car on
// a table that fills the space under it; a big slab of clay rolled round it says
// which side of the skin is the outside, a small ball of the set size presses into
// every gap wider than itself; every face the clay touches is outer skin; the wall
// carved behind it; the wheel arches cut right across to the centre line (the
// stepped Hollow's arch blocks); nothing under masking tape changes.
double thinShellShare(const Mesh& mesh, double limit);
StepOut applyScanHollow(const Mesh& mesh, const nlohmann::json& params);
Manifold partJoins(const Mesh& mesh, double gap, int& joined);
StepOut keepUnderTape(const Mesh& original, StepOut out, const Tape& tape);

StepOut applyClayNative(const Mesh& mesh, const nlohmann::json& params, const Tape& tape) {
  const auto t0 = std::chrono::steady_clock::now();
  nlohmann::json times = nlohmann::json::object();
  const auto lap = [&](const char* what) { times[what] = std::round(std::chrono::duration<double>(std::chrono::steady_clock::now() - t0).count() * 10) / 10; };
  const double wall = params.value("wall", 1.0);
  if (!(wall > 0)) throw StepError("Enter a wall thickness above 0.");
  // A model that is already a thin open shell (a scan, a game rip) is built the Scan
  // Hollow's way, as Wrap and Classic build it: the clay would find both faces of every
  // sheet outside and barely hollow it.
  {
    const std::string how = params.value("thinShell", std::string("auto"));
    const double share = how == "scan" ? 1.0 : how == "clay" ? 0.0 : thinShellShare(mesh, 0.6 * std::max(0.2, wall));
    if (share > params.value("thinShellShare", 0.4)) {
      nlohmann::json p2 = params;
      p2["method"] = "scan";
      p2["detail"] = std::max(0.2, wall) / 6;
      StepOut o = keepUnderTape(mesh, applyScanHollow(mesh, p2), tape);
      o.info["method"] = "clay";
      o.info["builtAs"] = "scan";
      o.info["thinShare"] = share;
      return o;
    }
  }
  const double R = std::max(0.5, params.value("clay", 6.0) / 2);
  const size_t F = mesh.faceCount();
  const auto P = [&](uint32_t v) { return V3{mesh.pos[size_t(v) * 3], mesh.pos[size_t(v) * 3 + 1], mesh.pos[size_t(v) * 3 + 2]}; };
  V3 bmin{1e300, 1e300, 1e300}, bmax{-1e300, -1e300, -1e300};
  for (size_t v = 0; v < mesh.vertexCount(); ++v)
    for (int k = 0; k < 3; ++k) bmin[k] = std::min(bmin[k], double(mesh.pos[v * 3 + k])), bmax[k] = std::max(bmax[k], double(mesh.pos[v * 3 + k]));
  const V3 size{bmax[0] - bmin[0], bmax[1] - bmin[1], bmax[2] - bmin[2]};
  const double big = std::max({size[0], size[1], size[2]});
  // The grid: a 500th of the car (Fast and Fine: coarser and finer), never more than
  // about 8 million cells (Fine 12), as on the page: a finer grid opens slits in a
  // skin thinner than its cells.
  double h = big / 500 * params.value("detailScale", 1.0);
  const double mostCells = params.value("maxCells", 8e6) * (params.value("detailScale", 1.0) < 1 ? 1.5 : 1.0);
  const auto cellsFor = [&](double hh) {
    double c = 1;
    for (int k = 0; k < 3; ++k) c *= std::ceil(size[k] / hh) + 2 * (std::ceil(R / hh) + 4);
    return c;
  };
  while (cellsFor(h) > mostCells) h *= 1.05;
  const int pd = int(std::ceil(R / h)) + 4;
  const V3 o{bmin[0] - pd * h, bmin[1] - pd * h, bmin[2] - pd * h};
  const Grid3 g{int(std::ceil(size[0] / h)) + 2 * pd, int(std::ceil(size[1] / h)) + 2 * pd, int(std::ceil(size[2] / h)) + 2 * pd};
  const int nx = g.nx, ny = g.ny, nz = g.nz;
  const size_t sxy = size_t(nx) * ny, N = g.N();
  const auto centre = [&](size_t q) { return V3{o[0] + (int(q % nx) + 0.5) * h, o[1] + (int((q / nx) % ny) + 0.5) * h, o[2] + (int(q / sxy) + 0.5) * h}; };
  const auto cellOf = [&](const V3& p) -> long long {
    const int i = int(std::floor((p[0] - o[0]) / h)), j = int(std::floor((p[1] - o[1]) / h)), k = int(std::floor((p[2] - o[2]) / h));
    return i >= 0 && j >= 0 && k >= 0 && i < nx && j < ny && k < nz ? (long long)g.at(i, j, k) : -1;
  };
  // 1. The surface, and the table.
  std::vector<uint8_t> surf(N, 0);
  rasterise(mesh, nullptr, o, h, g, surf);
  std::vector<uint8_t> blocked = surf, underCar(N, 0);
  {
    const int lowK = int(std::floor((bmin[2] + size[2] * 0.25 - o[2]) / h));
    std::vector<uint8_t> edge(sxy, 0);
    std::vector<int> lowest(sxy, -1);
    for (int j = 0; j < ny; ++j)
      for (int i = 0; i < nx; ++i)
        for (int k = 0; k < nz; ++k)
          if (surf[g.at(i, j, k)]) {
            lowest[size_t(j) * nx + i] = k;
            if (k <= lowK) edge[size_t(j) * nx + i] = 1;
            break;
          }
    // the outline at the floor: its lower edge with gaps up to 12% of the car bridged
    const double rc = big * 0.12 / h;
    const int P2 = int(std::ceil(rc)) + 3, W2 = nx + 2 * P2, H2 = ny + 2 * P2;
    const Grid3 g2{W2, H2, 1};
    std::vector<uint8_t> edge2(size_t(W2) * H2, 0);
    for (int j = 0; j < ny; ++j)
      for (int i = 0; i < nx; ++i)
        if (edge[size_t(j) * nx + i]) edge2[size_t(j + P2) * W2 + i + P2] = 1;
    const std::vector<float> dE = distanceTo(edge2, g2);
    std::vector<uint8_t> away(size_t(W2) * H2, 0);
    std::vector<size_t> q;
    for (size_t p = 0; p < away.size(); ++p) {
      const int i = int(p % W2), j = int(p / W2);
      if ((i == 0 || j == 0 || i == W2 - 1 || j == H2 - 1) && dE[p] > rc) away[p] = 1, q.push_back(p);
    }
    for (size_t s2 = 0; s2 < q.size(); ++s2) {
      const size_t p = q[s2];
      const int i = int(p % W2);
      for (long long r : {i > 0 ? (long long)p - 1 : -1LL, i < W2 - 1 ? (long long)p + 1 : -1LL, (long long)p - W2, (long long)p + W2})
        if (r >= 0 && r < (long long)away.size() && !away[size_t(r)] && dE[size_t(r)] > rc) away[size_t(r)] = 1, q.push_back(size_t(r));
    }
    const std::vector<float> dO = distanceTo(away, g2);
    for (int j = 0; j < ny; ++j)
      for (int i = 0; i < nx; ++i) {
        const size_t c = size_t(j) * nx + i;
        const float dd = dO[size_t(j + P2) * W2 + i + P2];
        if (lowest[c] < 0 || dd <= rc) continue;
        for (int k = 0; k < lowest[c]; ++k) underCar[size_t(k) * sxy + c] = 1;
        if (dd <= rc + (R + 1) / h) continue;
        for (int k = 0; k < lowest[c] - 1; ++k) blocked[size_t(k) * sxy + c] = 1;
      }
  }
  lap("table");
  // 2. The clay: where a ball's middle can be (further than its radius from anything),
  // reached from outside; and what it covers.
  std::vector<float> dB = distanceTo(blocked, g);
  const auto ballReach = [&](double rc) {
    std::vector<uint8_t> reached(N, 0);
    std::vector<size_t> q;
    for (int k = 0; k < nz; ++k)
      for (int j = 0; j < ny; ++j)
        for (int i = 0; i < nx; ++i) {
          if (!(i == 0 || j == 0 || k == 0 || i == nx - 1 || j == ny - 1 || k == nz - 1)) continue;
          const size_t c = g.at(i, j, k);
          if (dB[c] > rc) reached[c] = 1, q.push_back(c);
        }
    for (size_t s2 = 0; s2 < q.size(); ++s2) {
      const size_t c = q[s2];
      const int i = int(c % nx), j = int((c / nx) % ny), k = int(c / sxy);
      const long long nb[6] = {i > 0 ? (long long)c - 1 : -1, i < nx - 1 ? (long long)c + 1 : -1, j > 0 ? (long long)(c - nx) : -1, j < ny - 1 ? (long long)(c + nx) : -1, k > 0 ? (long long)(c - sxy) : -1, k < nz - 1 ? (long long)(c + sxy) : -1};
      for (long long r : nb)
        if (r >= 0 && !reached[size_t(r)] && dB[size_t(r)] > rc) reached[size_t(r)] = 1, q.push_back(size_t(r));
    }
    return distanceTo(reached, g);
  };
  const double RbC = big * 0.08 / h, Rc = R / h;
  std::vector<float> dBig = ballReach(RbC);
  const std::vector<float> dC = ballReach(Rc);
  dB.clear(), dB.shrink_to_fit();
  lap("clay");
  const auto edgeDist = [&](size_t c) {
    const int i = int(c % nx), j = int((c / nx) % ny), k = int(c / sxy);
    return std::min({i, j, k, nx - 1 - i, ny - 1 - j, nz - 1 - k});
  };
  std::vector<uint8_t> open(N, 0);
  for (size_t c = 0; c < N; ++c)
    if (dBig[c] <= RbC + 0.5 || edgeDist(c) < pd - 0.5) open[c] = 1;
  const auto touched = [&](const std::vector<float>& d, double rc, const V3& p) {
    const long long c = cellOf(p);
    return c >= 0 && d[size_t(c)] <= rc + 1.5;
  };
  const auto slabGap = [&](const V3& p) {
    const long long c = cellOf(p);
    return c >= 0 ? double(dBig[size_t(c)]) : INFINITY;
  };
  // The outer skin: the triangles the clay touches, and its outside (+1 as wound, -1 the other way, 2 both: a fin).
  std::vector<int8_t> side(F, 0);
  const RayCaster sideRays(mesh.pos, mesh.idx);
  std::vector<V3> skyDirs;
  for (int i = 0; i < 96; ++i) {
    const double z = 1 - 2 * (i + 0.5) / 96, r = std::sqrt(std::max(0.0, 1 - z * z)), an = i * 2.399963229728653;
    skyDirs.push_back({r * std::cos(an), r * std::sin(an), z});
  }
  tbb::parallel_for(size_t(0), F, [&](size_t f) {
    const V3 a = P(mesh.idx[f * 3]), c1 = P(mesh.idx[f * 3 + 1]), c2 = P(mesh.idx[f * 3 + 2]);
    const V3 e1{c1[0] - a[0], c1[1] - a[1], c1[2] - a[2]}, e2{c2[0] - a[0], c2[1] - a[1], c2[2] - a[2]};
    const V3 nn = cross(e1, e2);
    const double l = std::sqrt(dot(nn, nn));
    if (!(l > 0)) return;
    const V3 nv{nn[0] / l * h, nn[1] / l * h, nn[2] / l * h};
    const int s = std::max(1, std::min(6, int(std::ceil(std::max(std::sqrt(dot(e1, e1)), std::sqrt(dot(e2, e2))) / h))));
    bool plus = false, minus = false, bigPlus = false, bigMinus = false;
    double nearPlus = INFINITY, nearMinus = INFINITY;
    for (int u = 0; u <= s; ++u)
      for (int v = 0; v <= s - u; ++v) {
        const int ww = s - u - v;
        V3 p;
        for (int c = 0; c < 3; ++c) p[c] = (a[c] * ww + c1[c] * u + c2[c] * v) / s;
        for (double k : {1.0, 1.7}) {
          const V3 fwd{p[0] + nv[0] * k, p[1] + nv[1] * k, p[2] + nv[2] * k}, back{p[0] - nv[0] * k, p[1] - nv[1] * k, p[2] - nv[2] * k};
          if (!plus && touched(dC, Rc, fwd)) plus = true;
          if (!minus && touched(dC, Rc, back)) minus = true;
          if (!bigPlus && touched(dBig, RbC, fwd)) bigPlus = true;
          if (!bigMinus && touched(dBig, RbC, back)) bigMinus = true;
          nearPlus = std::min(nearPlus, slabGap(fwd)), nearMinus = std::min(nearMinus, slabGap(back));
        }
      }
    int tie = nearPlus < nearMinus ? 1 : nearMinus < nearPlus ? -1 : 0;
    if (!bigPlus && !bigMinus && plus && minus && tie == 0) {
      // the big slab reached neither side (it rarely fits in the grid's border): the side
      // that sees the sky is the outside, as wound when neither (or both) does
      const V3 nu{nv[0] / h, nv[1] / h, nv[2] / h};
      const V3 ctr{(a[0] + c1[0] + c2[0]) / 3, (a[1] + c1[1] + c2[1]) / 3, (a[2] + c1[2] + c2[2]) / 3};
      int up = 0, down = 0;
      for (const V3& d : skyDirs) {
        const double dn = dot(d, nu);
        if (std::fabs(dn) < 0.05) continue;
        const int sg = dn > 0 ? 1 : -1;
        if ((sg > 0 ? up : down)) continue;
        if (d[2] < -0.2 && ctr[2] < bmin[2] + 0.25 * (bmax[2] - bmin[2])) continue;
        if (!std::isfinite(sideRays.first({ctr[0] + nu[0] * sg * 1e-4, ctr[1] + nu[1] * sg * 1e-4, ctr[2] + nu[2] * sg * 1e-4}, d))) (sg > 0 ? up : down) = 1;
        if (up && down) break;
      }
      tie = up && !down ? 1 : down && !up ? -1 : 1;
    }
    if (tie == 0) tie = 1;
    side[f] = bigPlus && bigMinus ? 2 : bigPlus ? 1 : bigMinus ? -1 : plus && minus ? tie : plus ? 1 : minus ? -1 : 0;
  });
  dBig.clear(), dBig.shrink_to_fit();
  if (closedOutwards(mesh))
    for (auto& x : side)
      if (x) x = 1;
  std::vector<uint8_t> innerFace(F, 0);
  bool shellModel = false;
  std::vector<size_t> innerListed;
  if (params.contains("inner") && params["inner"].is_array()) {  // (the page's, when it sends one)
    for (const auto& x : params["inner"]) innerListed.push_back(x.get<size_t>());
  } else {
    const std::vector<uint8_t> in = innerSkinOf(mesh);
    for (size_t f = 0; f < in.size(); ++f)
      if (in[f]) innerListed.push_back(f);
  }
  if (!innerListed.empty()) {
    // The page's inner skin of a closed shell. A true inner face is shut in all
    // round: it sees no sky. One that does (a big panel the page's sampling took
    // for inside) is outer skin, and stays it: carved behind, it would be holed.
    const RayCaster skyRays(mesh.pos, mesh.idx);
    std::vector<V3> dirs;
    for (int i = 0; i < 32; ++i) {
      const double z = 1 - 2 * (i + 0.5) / 32, r = std::sqrt(std::max(0.0, 1 - z * z)), an = i * 2.399963229728653;
      if (z > 0.05) dirs.push_back({r * std::cos(an), r * std::sin(an), z});
    }
    std::vector<size_t> listed;
    for (const size_t f : innerListed)
      if (f < F) listed.push_back(f);
    std::vector<uint8_t> seesSky(listed.size(), 0);
    tbb::parallel_for(size_t(0), listed.size(), [&](size_t i) {
      const size_t f = listed[i];
      const V3 a = P(mesh.idx[f * 3]), c1 = P(mesh.idx[f * 3 + 1]), c2 = P(mesh.idx[f * 3 + 2]);
      const V3 nn = unit(cross({c1[0] - a[0], c1[1] - a[1], c1[2] - a[2]}, {c2[0] - a[0], c2[1] - a[1], c2[2] - a[2]}));
      const V3 fc{(a[0] + c1[0] + c2[0]) / 3, (a[1] + c1[1] + c2[1]) / 3, (a[2] + c1[2] + c2[2]) / 3};
      for (const V3& d : dirs)
        if (dot(d, nn) > 0.1 && !std::isfinite(skyRays.first({fc[0] + d[0] * 1e-4, fc[1] + d[1] * 1e-4, fc[2] + d[2] * 1e-4}, d))) {
          seesSky[i] = 1;
          return;
        }
    });
    for (size_t i = 0; i < listed.size(); ++i)
      if (!seesSky[i]) innerFace[listed[i]] = 1, side[listed[i]] = 0, shellModel = true;
  }
  size_t outerN = 0;
  std::vector<uint32_t> keepT;
  std::vector<int8_t> keepSide;
  for (size_t f = 0; f < F; ++f)
    if (side[f]) {
      ++outerN;
      keepT.insert(keepT.end(), {mesh.idx[f * 3], mesh.idx[f * 3 + 1], mesh.idx[f * 3 + 2]});
      keepSide.push_back(side[f]);
    }
  if (keepT.empty()) throw StepError("The clay found no outside on this model.");
  lap("outer skin");
  // 3. The wall, carved.
  const bool varies = (params.contains("top") && params["top"].is_number()) || (params.contains("strokes") && params["strokes"].is_array() && !params["strokes"].empty());
  double thickest = wall;
  if (params.contains("top") && params["top"].is_number()) thickest = std::max(thickest, params["top"].get<double>());
  if (params.contains("strokes") && params["strokes"].is_array())
    for (const auto& st : params["strokes"]) thickest = std::max(thickest, st.value("wall", wall));
  std::vector<float> wallNear;
  if (varies) wallNear.assign(N, NAN);
  const auto wallAt = [&](size_t c) {
    if (!varies) return wall;
    if (!std::isnan(wallNear[c])) return double(wallNear[c]);
    return wallAtPoint(params, wall, bmin[2], bmax[2], centre(c));
  };
  const auto outsideC = [&](size_t c) { return dC[c] <= Rc + 0.5 || underCar[c] == 1; };
  std::vector<uint8_t> skinCells(N, 0);
  {
    std::vector<uint8_t> keepTri(F, 0);
    for (size_t f = 0; f < F; ++f) keepTri[f] = side[f] ? 1 : 0;
    rasterise(mesh, &keepTri, o, h, g, skinCells);
  }
  std::vector<float> dS = distanceTo(skinCells, g);
  std::vector<uint8_t> behind(N, 0);
  const double bandC = (thickest + 2 * h) / h;
  {
    const MeshBVH skinTree(mesh.pos, keepT);
    // (the tree's faces are in its own order: their side found by their corners)
    struct TriHash {
      size_t operator()(const std::array<uint32_t, 3>& t) const { return (size_t(t[0]) * 73856093u) ^ (size_t(t[1]) * 19349663u) ^ (size_t(t[2]) * 83492791u); }
    };
    std::unordered_map<std::array<uint32_t, 3>, int8_t, TriHash> sideOf;
    const auto key3 = [](uint32_t a, uint32_t b, uint32_t c) {
      std::array<uint32_t, 3> x{a, b, c};
      std::sort(x.begin(), x.end());
      return x;
    };
    for (size_t t = 0; t < keepSide.size(); ++t) sideOf[key3(keepT[t * 3], keepT[t * 3 + 1], keepT[t * 3 + 2])] = keepSide[t];
    tbb::parallel_for(size_t(0), N, [&](size_t c) {
      if (dS[c] > bandC) return;
      const V3 p = centre(c);
      const auto r = skinTree.closestPointToPoint(p, (bandC + 1) * h);
      if (!r) return;
      dS[c] = float(r->distance / h);
      if (varies) wallNear[c] = float(wallAtPoint(params, wall, bmin[2], bmax[2], {r->point[0], r->point[1], r->point[2]}));
      const auto cn = skinTree.corners(r->face);
      const auto it = sideOf.find(key3(cn[0], cn[1], cn[2]));
      const int sd = it == sideOf.end() ? 0 : it->second;
      const V3 a = P(cn[0]), b = P(cn[1]), cc = P(cn[2]);
      const V3 n = unit(cross({b[0] - a[0], b[1] - a[1], b[2] - a[2]}, {cc[0] - a[0], cc[1] - a[1], cc[2] - a[2]}));
      const double dd = (p[0] - r->point[0]) * n[0] + (p[1] - r->point[1]) * n[1] + (p[2] - r->point[2]) * n[2];
      if (sd == 1 ? dd < 0 : sd == -1 ? dd > 0 : false) behind[c] = 1;
    });
  }
  std::vector<uint8_t> filled(N, 0);
  if (shellModel) {
    const std::vector<uint8_t> shut = closedIn(surf, g);
    for (size_t c = 0; c < N; ++c)
      if (behind[c] && dS[c] * h <= wallAt(c) + 0.3 && outsideC(c) && shut[c] && !open[c]) filled[c] = 1;
  }
  std::vector<uint8_t> frontOfSeen(N, 0);
  // Faces seen from outside, even ones the clay could not reach (the back of a gap
  // narrower than the clay, under a bonnet's lip), each with the side the sky is on.
  // In front of one, nothing is filled in (the gap stays the model's own, smooth, not the
  // clay's rough edge); behind one, the hollow keeps a wall's distance. Both only follow
  // the model's own faces: no hole opens, no piece comes loose.
  int seenFaces = 0;
  std::vector<float> dV;
  std::vector<int8_t> skySide(F, 0);
  if (params.value("keepSeen", true)) {
    const RayCaster seeRays(mesh.pos, mesh.idx);
    std::vector<V3> dirs;
    for (int i = 0; i < 96; ++i) {
      const double z = 1 - 2 * (i + 0.5) / 96, r = std::sqrt(std::max(0.0, 1 - z * z)), an = i * 2.399963229728653;
      dirs.push_back({r * std::cos(an), r * std::sin(an), z});
    }
    tbb::parallel_for(size_t(0), F, [&](size_t f) {
      if (side[f]) return;  // (the clay's own outer skin is measured already)
      const V3 a = P(mesh.idx[f * 3]), b = P(mesh.idx[f * 3 + 1]), c = P(mesh.idx[f * 3 + 2]);
      V3 nn = cross({b[0] - a[0], b[1] - a[1], b[2] - a[2]}, {c[0] - a[0], c[1] - a[1], c[2] - a[2]});
      const double l = std::sqrt(dot(nn, nn));
      if (l < 1e-12) return;
      for (auto& x : nn) x /= l;
      const V3 ctr{(a[0] + b[0] + c[0]) / 3, (a[1] + b[1] + c[1]) / 3, (a[2] + b[2] + c[2]) / 3};
      for (const V3& d : dirs) {
        const double dn = dot(d, nn);
        if (std::fabs(dn) < 0.05) continue;
        const int sg = dn > 0 ? 1 : -1;
        // (not from under the car's floor line: the ground is not sky)
        if (d[2] < -0.2 && ctr[2] < bmin[2] + 0.25 * (bmax[2] - bmin[2])) continue;
        if (!std::isfinite(seeRays.first({ctr[0] + nn[0] * sg * 1e-4, ctr[1] + nn[1] * sg * 1e-4, ctr[2] + nn[2] * sg * 1e-4}, d))) {
          skySide[f] = int8_t(sg);
          return;
        }
      }
    });
    std::vector<uint8_t> seen(F, 0);
    std::vector<uint32_t> seenT;
    for (size_t f = 0; f < F; ++f)
      if (skySide[f]) {
        seen[f] = 1, ++seenFaces;
        if (skySide[f] > 0) seenT.insert(seenT.end(), {mesh.idx[f * 3], mesh.idx[f * 3 + 1], mesh.idx[f * 3 + 2]});
        else seenT.insert(seenT.end(), {mesh.idx[f * 3], mesh.idx[f * 3 + 2], mesh.idx[f * 3 + 1]});
      }
    if (seenFaces) {
      std::vector<uint8_t> seenCells(N, 0);
      rasterise(mesh, &seen, o, h, g, seenCells);
      dV = distanceTo(seenCells, g);
      // in front of a seen face (on its sky side), close to it: not inside
      const MeshBVH seenTree(mesh.pos, seenT);
      tbb::parallel_for(size_t(0), N, [&](size_t c) {
        if (dV[c] > Rc / h + 2 || outsideC(c)) return;
        const V3 p = centre(c);
        const auto r = seenTree.closestPointToPoint(p, Rc + 2 * h);
        if (!r) return;
        const auto cn = seenTree.corners(r->face);
        const V3 a = P(cn[0]), b = P(cn[1]), cc = P(cn[2]);
        const V3 n = cross({b[0] - a[0], b[1] - a[1], b[2] - a[2]}, {cc[0] - a[0], cc[1] - a[1], cc[2] - a[2]});
        const double dd = (p[0] - r->point[0]) * n[0] + (p[1] - r->point[1]) * n[1] + (p[2] - r->point[2]) * n[2];
        if (dd > 0) frontOfSeen[c] = 1;
      });
    }
  }
  const auto isOut = [&](size_t c) { return (outsideC(c) || frontOfSeen[c]) && !filled[c]; };
  std::vector<float> field(N);
  tbb::parallel_for(size_t(0), N, [&](size_t c) {
    field[c] = isOut(c) || open[c] || dS[c] > bandC ? -3.f
               : behind[c] ? float(std::min(3.0, std::min(dS[c] * h - 0.05, wallAt(c) + h - dS[c] * h) / h))
                           : float(-std::min(3.0, dS[c] + 0.2));
  });
  lap("measured");
  const Mesh insideMesh = isoSurface(field, g, o, h);
  Manifold inside = gridSolid(insideMesh);
  // (a surface there that is no closed solid would leave the inside out silently)
  if (inside.IsEmpty() && !insideMesh.idx.empty()) throw StepError("The car's inside did not come out as one closed solid.");
  // The body: the model as one closed solid; an open model (a skin) closed flat for it.
  bool skin = false;
  Manifold body = solidOfMesh(mesh);
  if (body.IsEmpty()) {
    skin = true;
    std::vector<double> pd2(mesh.pos.begin(), mesh.pos.end());
    std::vector<uint32_t> idx = mesh.idx;
    const EdgePairs ep = pairEdges(mesh.idx, mesh.vertexCount(), &mesh.pos);
    for (const auto& loop : boundaryLoops(mesh.idx, ep.twins))
      for (const Face& t : fillLoop(pd2, loop, FillMode::Flat)) idx.insert(idx.end(), {t[0], t[1], t[2]});
    Mesh closed;
    closed.pos.assign(pd2.begin(), pd2.end());
    closed.idx = std::move(idx);
    body = solidOfMesh(closed);
  }
  // The grid's fill never stands in front of a face seen from outside: a thin wedge in
  // front of each such face (0.8 mm, more than a grid cell's error) is cut from the fill
  // exactly, before it joins the model, so the model's own face shows in a narrow gap.
  int wedges = 0;
  Manifold wedgeAll;
  if (seenFaces && params.value("frontWedges", true)) {
    std::vector<Manifold> pieces;
    std::vector<uint8_t> fromSkin;
    const double depth = params.value("wedgeDepth", 0.8);
    for (size_t f = 0; f < F; ++f) {
      // (the clay's own outer skin too, turned the way the clay found it)
      const int sd = skySide[f] ? skySide[f] : params.value("wedgeSkin", true) && (side[f] == 1 || side[f] == -1) ? side[f] : 0;
      if (!sd) continue;
      const V3 a = P(mesh.idx[f * 3]), b = P(mesh.idx[f * 3 + 1]), c = P(mesh.idx[f * 3 + 2]);
      V3 nn = cross({b[0] - a[0], b[1] - a[1], b[2] - a[2]}, {c[0] - a[0], c[1] - a[1], c[2] - a[2]});
      const double l = std::sqrt(dot(nn, nn));
      if (l < 1e-6) continue;  // (a needle of a face: no wedge)
      const double sg = sd > 0 ? 1 : -1;
      {
        // (where the clay reaches right up to the face, nothing is ever filled in front of it)
        const V3 ctr{(a[0] + b[0] + c[0]) / 3 + nn[0] / l * sg * 0.4, (a[1] + b[1] + c[1]) / 3 + nn[1] / l * sg * 0.4, (a[2] + b[2] + c[2]) / 3 + nn[2] / l * sg * 0.4};
        const long long cc = cellOf(ctr);
        if (params.value("wedgeSkipReached", false) && cc >= 0 && outsideC(size_t(cc))) continue;
      }
      if (params.value("wedgeOnlyFilled", true)) {
        // (only where the fill comes there: some point in front of the face, at its corners
        // or its middle, within 0.8 mm, lies in a grid cell the fill takes)
        bool fills = false;
        for (int k = 0; k < 4 && !fills; ++k) {
          const V3 q = k < 3 ? (k == 0 ? a : k == 1 ? b : c) : V3{(a[0] + b[0] + c[0]) / 3, (a[1] + b[1] + c[1]) / 3, (a[2] + b[2] + c[2]) / 3};
          for (double t : {0.15, 0.4, 0.75}) {
            const long long cq = cellOf({q[0] + nn[0] / l * sg * t, q[1] + nn[1] / l * sg * t, q[2] + nn[2] / l * sg * t});
            if (cq >= 0 && field[size_t(cq)] > -1.0f) { fills = true; break; }
          }
        }
        if (!fills) continue;
      }
      std::vector<vec3> pts;
      for (const V3& p : {a, b, c}) {
        pts.push_back(vec3(p[0] - nn[0] / l * sg * 0.01, p[1] - nn[1] / l * sg * 0.01, p[2] - nn[2] / l * sg * 0.01));
        pts.push_back(vec3(p[0] + nn[0] / l * sg * depth, p[1] + nn[1] / l * sg * depth, p[2] + nn[2] / l * sg * depth));
      }
      pieces.push_back(Manifold::Hull(pts));
      fromSkin.push_back(skySide[f] ? 0 : 1);
    }
    // (a very dense model: the clay's own skin gives too many to join; the faces seen
    // through a gap the clay could not enter are the ones that matter most)
    if (pieces.size() > size_t(params.value("maxWedges", 30000))) {
      std::vector<Manifold> keepP;
      for (size_t i = 0; i < pieces.size(); ++i)
        if (!fromSkin[i]) keepP.push_back(std::move(pieces[i]));
      pieces.swap(keepP);
    }
    wedges = int(pieces.size());
    if (!pieces.empty()) {
      // (joined a few thousand at a time, then those few: one join of tens of thousands
      // of small overlapping solids is slow and can run the library out of stack)
      std::vector<Manifold> groups;
      const size_t per = 3000;
      for (size_t i = 0; i < pieces.size(); i += per)
        groups.push_back(Manifold::BatchBoolean(std::vector<Manifold>(pieces.begin() + i, pieces.begin() + std::min(pieces.size(), i + per)), manifold::OpType::Add));
      wedgeAll = groups.size() == 1 ? groups[0] : Manifold::BatchBoolean(groups, manifold::OpType::Add);
      inside = inside - wedgeAll;
    }
  }
  Manifold solid = body.IsEmpty() ? inside : body + inside;
  // Parts of the model that sit a hair off the body (a headlamp, a bumper): joined where
  // each comes closest, as in Wrap (nothing is filled in front of a seen face any more,
  // so the clay no longer joins them by chance).
  int joinedParts = 0;
  if (params.value("joinParts", true)) {
    const Manifold fills = partJoins(mesh, params.value("joinGap", 2.0), joinedParts);
    if (!fills.IsEmpty()) solid = solid + fills;
  }
  // Where the skin is thinner than the hair the inside keeps behind it (a bonnet
  // modelled as a sheet), the slit between them is closed with thin slabs.
  {
    const RayCaster rcm(mesh.pos, mesh.idx);
    std::vector<std::pair<size_t, V3>> picked;
    for (size_t f = 0; f < F; ++f) {
      if (!side[f]) continue;
      const V3 a = P(mesh.idx[f * 3]), b = P(mesh.idx[f * 3 + 1]), c = P(mesh.idx[f * 3 + 2]);
      V3 nn = cross({b[0] - a[0], b[1] - a[1], b[2] - a[2]}, {c[0] - a[0], c[1] - a[1], c[2] - a[2]});
      const double l = std::sqrt(dot(nn, nn));
      if (l < 1e-9) continue;
      const double sgn = side[f] == -1 ? -1 : 1;
      const V3 nv{nn[0] / l * sgn, nn[1] / l * sgn, nn[2] / l * sgn};
      const V3 ctr{(a[0] + b[0] + c[0]) / 3, (a[1] + b[1] + c[1]) / 3, (a[2] + b[2] + c[2]) / 3};
      const double back = rcm.first({ctr[0] - nv[0] * 1e-4, ctr[1] - nv[1] * 1e-4, ctr[2] - nv[2] * 1e-4}, {-nv[0], -nv[1], -nv[2]});
      if (!(back < 0.45)) continue;
      const double dd = 0.5 + 0.05 + h;
      const long long cc = cellOf({ctr[0] - nv[0] * dd, ctr[1] - nv[1] * dd, ctr[2] - nv[2] * dd});
      if (cc < 0 || isOut(size_t(cc)) || open[size_t(cc)] || !(field[size_t(cc)] > 0)) continue;
      picked.push_back({f, nv});
      if (picked.size() > 10000) break;
    }
    if (!picked.empty() && picked.size() <= 10000) {
      std::vector<Manifold> slabs(picked.size());
      tbb::parallel_for(size_t(0), picked.size(), [&](size_t i) {
        const auto& [f, nv] = picked[i];
        std::vector<vec3> pts;
        for (int k = 0; k < 3; ++k) {
          const V3 p = P(mesh.idx[f * 3 + k]);
          pts.push_back(vec3(p[0], p[1], p[2]));
          pts.push_back(vec3(p[0] - nv[0] * 0.5, p[1] - nv[1] * 0.5, p[2] - nv[2] * 0.5));
        }
        slabs[i] = Manifold::Hull(pts);
      });
      {
        Manifold slabAll = Manifold::BatchBoolean(slabs, manifold::OpType::Add);
        // (a slab under a thin lip pokes out of its underside: trimmed like the fill)
        if (!wedgeAll.IsEmpty()) slabAll = slabAll - wedgeAll;
        solid = solid + slabAll;
      }
    }
  }
  lap("solid");
  // The cavity: further than the wall from the outer skin, never into the clay's outside.
  tbb::parallel_for(size_t(0), N, [&](size_t c) {
    field[c] = !skin && dC[c] <= Rc + 0.5 && !filled[c] && !(shellModel && behind[c]) ? -3.f : float(std::max(-3.0, std::min(3.0, (dS[c] * h - wallAt(c)) / h)));
  });
  // ...and never within the wall of a face seen from outside (see seenSky above).
  if (seenFaces) {
    tbb::parallel_for(size_t(0), N, [&](size_t c) {
      if (dV[c] * h < wallAt(c) + h) field[c] = std::min(field[c], float(std::max(-3.0, (dV[c] * h - wallAt(c)) / h)));
    });
  }
  const double smooth = params.value("smooth", 0.0);
  if (smooth > 0) {
    const int passes = std::max(1, int(std::round(smooth * wall / h)));
    std::vector<float> a = field, b2(N);
    for (int pass = 0; pass < passes; ++pass) {
      tbb::parallel_for(size_t(0), N, [&](size_t c) {
        const int i = int(c % nx), j = int((c / nx) % ny), k = int(c / sxy);
        double s2 = a[c] * 2;
        int m = 2;
        if (i > 0) s2 += a[c - 1], ++m;
        if (i < nx - 1) s2 += a[c + 1], ++m;
        if (j > 0) s2 += a[c - nx], ++m;
        if (j < ny - 1) s2 += a[c + nx], ++m;
        if (k > 0) s2 += a[c - sxy], ++m;
        if (k < nz - 1) s2 += a[c + sxy], ++m;
        b2[c] = float(s2 / m);
      });
      a.swap(b2);
    }
    for (size_t c = 0; c < N; ++c) field[c] = std::min(field[c], a[c]);
  }
  const Mesh cavMesh = isoSurface(field, g, o, h);
  lap("cavity surface");
  Manifold cavity = gridSolid(cavMesh);
  if (cavity.IsEmpty() && !cavMesh.idx.empty()) throw StepError("The hollow did not come out as one closed solid: try another clay size or detail.");
  lap("cavity solid");
  if (params.value("simplify", false)) cavity = cavity.Simplify(1e-3);
  lap("cavity");
  // The wheel arches, cut right across to the centre line.
  const RayCaster rc(mesh.pos, mesh.idx);
  // the arches: the page's blocks (when it sends them) or found here
  const nlohmann::json archBlocks = params.contains("blocks") ? params["blocks"] : params.value("arches", true) ? steppedOpenings(mesh, wall, nlohmann::json::object(), "arch", nullptr) : nlohmann::json::array();
  BlockSet bs = blocksOf(mesh, archBlocks, wall, tape, rc);
  std::vector<Manifold> away{cavity};
  for (const auto& b : bs.blocks)
    if (!b.IsEmpty()) away.push_back(b);
  Manifold cut = solid - Manifold::BatchBoolean(away, manifold::OpType::Add);
  // Under masking tape the body stays exactly as it was.
  if (!tape.empty() && !body.IsEmpty()) {
    std::vector<Manifold> spots;
    for (const auto& s : tape) spots.push_back(Manifold::Sphere(s.r).Translate(vec3(s.at[0], s.at[1], s.at[2])));
    const Manifold spot = Manifold::BatchBoolean(spots, manifold::OpType::Add);
    cut = (cut - spot) + (body ^ spot);
  }
  lap("cut");
  // Nothing under the car's lowest point, and no loose crumbs; a small loose bit
  // seen from nowhere above it, at its sides or ends (what an arch's cut leaves of
  // a wheel tub) goes too. A part of its own (a wing, a mirror) is seen, or bigger.
  const Manifold trimmed = cut.TrimByPlane(vec3(0, 0, 1), bmin[2]);
  std::vector<Manifold> parts = trimmed.Decompose();
  double biggest = 0;
  for (const auto& p : parts) biggest = std::max(biggest, p.Volume());
  std::vector<Manifold> kept;
  for (const auto& p : parts)
    if (p.Volume() > std::max(0.05, biggest * 2e-4)) kept.push_back(p);
  if (kept.size() > 1) {
    const Mesh all = meshOfSolid(trimmed);
    const RayCaster ra(all.pos, all.idx);
    const V3 dirs[5] = {{0, 0, 1}, {1, 0, 0}, {-1, 0, 0}, {0, 1, 0}, {0, -1, 0}};
    std::vector<Manifold> seenParts;
    for (const auto& part : kept) {
      if (part.Volume() > biggest * 2e-3) {
        seenParts.push_back(part);
        continue;
      }
      const Mesh pm = meshOfSolid(part);
      const size_t FF = pm.faceCount();
      bool seen = false;
      for (size_t f = 0; f < FF && !seen; f += std::max<size_t>(1, FF / 200)) {
        const float *a = &pm.pos[size_t(pm.idx[f * 3]) * 3], *b = &pm.pos[size_t(pm.idx[f * 3 + 1]) * 3], *c = &pm.pos[size_t(pm.idx[f * 3 + 2]) * 3];
        const V3 nn = cross({double(b[0]) - a[0], double(b[1]) - a[1], double(b[2]) - a[2]}, {double(c[0]) - a[0], double(c[1]) - a[1], double(c[2]) - a[2]});
        const double l = std::sqrt(dot(nn, nn));
        if (!(l > 0)) continue;
        const V3 at{(double(a[0]) + b[0] + c[0]) / 3 + nn[0] / l * 0.02, (double(a[1]) + b[1] + c[1]) / 3 + nn[1] / l * 0.02, (double(a[2]) + b[2] + c[2]) / 3 + nn[2] / l * 0.02};
        for (const V3& d : dirs)
          if (dot(d, nn) / l > 0 && std::isinf(ra.first(at, d))) {
            seen = true;
            break;
          }
      }
      if (seen) seenParts.push_back(part);
    }
    kept.swap(seenParts);
  }
  const int loose = int(parts.size() - kept.size());
  const Manifold shell = Manifold::BatchBoolean(kept, manifold::OpType::Add);
  lap("done");
  StepOut out;
  out.mesh = meshOfSolid(shell);
  // Bubbles shut in the wall (surfaces turned inside out, joined to the rest only at a
  // corner) are filled: they would only trap resin.
  int bubbles = 0;
  {
    Mesh& m = out.mesh;
    const EdgePairs ep = pairEdges(m.idx, m.vertexCount(), nullptr);
    const Parts pp = partsOf(m.faceCount(), ep.twins);
    std::vector<double> vol(pp.sizes.size(), 0);
    for (size_t f = 0; f < m.faceCount(); ++f) {
      const float *a = &m.pos[size_t(m.idx[f * 3]) * 3], *b = &m.pos[size_t(m.idx[f * 3 + 1]) * 3], *c = &m.pos[size_t(m.idx[f * 3 + 2]) * 3];
      vol[size_t(pp.part[f])] += (double(a[0]) * (double(b[1]) * c[2] - double(b[2]) * c[1]) - double(a[1]) * (double(b[0]) * c[2] - double(b[2]) * c[0]) + double(a[2]) * (double(b[0]) * c[1] - double(b[1]) * c[0])) / 6;
    }
    double total = 0;
    for (double v : vol) total += std::max(0.0, v);
    std::vector<uint8_t> drop(vol.size(), 0);
    for (size_t p = 0; p < vol.size(); ++p)
      if ((vol[p] < 0 && -vol[p] < 0.01 * total) || std::fabs(vol[p]) < 1e-3) drop[p] = 1, ++bubbles;  // (and slivers with no room inside)
    if (bubbles) {
      std::vector<uint32_t> idx;
      idx.reserve(m.idx.size());
      for (size_t f = 0; f < m.faceCount(); ++f)
        if (!drop[size_t(pp.part[f])]) idx.insert(idx.end(), {m.idx[f * 3], m.idx[f * 3 + 1], m.idx[f * 3 + 2]});
      m.idx.swap(idx);
    }
  }
  out.info = {{"method", "clay"}, {"native", true}, {"bubbles", bubbles}, {"outer", outerN}, {"triangles", F}, {"shell", shellModel}, {"loose", loose}, {"cell", h}, {"arches", int(bs.ops.size())}, {"seenKept", seenFaces}, {"frontWedges", wedges}, {"joinedParts", joinedParts}, {"times", times}};
  return out;
}

}  // namespace anvil

namespace anvil {
// The Classic Hollow's result (built by the page) made one solid: the pieces not
// joined to the body (bits of wall left in a wheel well, under the car) left out and
// listed. A result the solid library cannot take is handed back as it is.
StepOut applyClassicJoin(const Mesh& mesh) {
  StepOut out;
  Manifold m = solidOfMesh(mesh);
  if (m.IsEmpty()) {
    out.mesh = mesh;
    out.info = {{"joined", false}};
    return out;
  }
  std::vector<Manifold> parts = m.Decompose();
  nlohmann::json loose = nlohmann::json::array(), looseAt = nlohmann::json::array();
  if (parts.size() > 1) {
    // (A piece goes only if it is small, a 500th of the body or less, and seen from
    // nowhere above it, at its sides or ends: a fender or a bumper of its own is seen.)
    double most = 0;
    for (const auto& p : parts) most = std::max(most, p.Volume());
    const Mesh all = meshOfSolid(m);
    const RayCaster ra(all.pos, all.idx);
    const V3 dirs[5] = {{0, 0, 1}, {1, 0, 0}, {-1, 0, 0}, {0, 1, 0}, {0, -1, 0}};
    std::vector<Manifold> keep;
    for (const auto& p : parts) {
      bool stays = p.Volume() > most * 2e-3;
      if (!stays) {
        const Mesh pm = meshOfSolid(p);
        const size_t FF = pm.faceCount();
        for (size_t f = 0; f < FF && !stays; f += std::max<size_t>(1, FF / 200)) {
          const float *a = &pm.pos[size_t(pm.idx[f * 3]) * 3], *b = &pm.pos[size_t(pm.idx[f * 3 + 1]) * 3], *c = &pm.pos[size_t(pm.idx[f * 3 + 2]) * 3];
          const V3 nn = cross({double(b[0]) - a[0], double(b[1]) - a[1], double(b[2]) - a[2]}, {double(c[0]) - a[0], double(c[1]) - a[1], double(c[2]) - a[2]});
          const double l = std::sqrt(dot(nn, nn));
          if (!(l > 0)) continue;
          const V3 at{(double(a[0]) + b[0] + c[0]) / 3 + nn[0] / l * 0.02, (double(a[1]) + b[1] + c[1]) / 3 + nn[1] / l * 0.02, (double(a[2]) + b[2] + c[2]) / 3 + nn[2] / l * 0.02};
          for (const V3& d : dirs)
            if (dot(d, nn) / l > 0 && std::isinf(ra.first(at, d))) {
              stays = true;
              break;
            }
        }
      }
      if (stays) {
        keep.push_back(p);
        continue;
      }
      const manifold::Box bb = p.BoundingBox();
      loose.push_back(p.Volume());
      looseAt.push_back({(bb.min.x + bb.max.x) / 2, (bb.min.y + bb.max.y) / 2, (bb.min.z + bb.max.z) / 2});
    }
    m = Manifold::BatchBoolean(keep, manifold::OpType::Add);
  }
  out.mesh = meshOfSolid(m);
  // (A model the solid library splits up further than it came, overlapping thin sheets
  // taken apart, is handed back as it is.)
  const auto piecesOf = [](const Mesh& x) { return partsOf(x.faceCount(), pairEdges(x.idx, x.vertexCount(), &x.pos).twins).sizes.size(); };
  if (piecesOf(out.mesh) > piecesOf(mesh)) {
    out.mesh = mesh;
    out.info = {{"joined", false}};
    return out;
  }
  out.info = {{"joined", true}, {"loose", loose}, {"looseAt", looseAt}};
  return out;
}

// The Classic Hollow in the engine (Anvil 2.0): the model kept as it is, one exact
// solid, its own triangles its outside; the hollow an exact offset, a wall (as painted)
// inside it, from its distance field: smooth, never folded, and no hollow where a part
// is thinner than two walls; the underside opened straight up from the floor into the
// hollow, only where the car's own bottom is at the floor (a splitter or a valance
// above it is never cut). Null mesh when the model is no closed solid.
Manifold partJoins(const Mesh& mesh, double gap, int& joined);
StepOut applyClassicOffset(const Mesh& mesh, const nlohmann::json& params) {
  StepOut out;
  const auto t0 = std::chrono::steady_clock::now();
  nlohmann::json times = nlohmann::json::object();
  const auto lap = [&](const char* what) { times[what] = std::round(std::chrono::duration<double>(std::chrono::steady_clock::now() - t0).count() * 10) / 10; };
  Manifold body = solidOfMesh(mesh);
  if (body.IsEmpty()) return out;
  const double T = std::max(0.2, params.value("wall", 1.0));
  // parts set a hair off the body (a bumper, a headlamp) joined to it where they come closest
  int joined = 0;
  {
    const Manifold fills = partJoins(mesh, params.value("joinGap", 0.5), joined);
    if (!fills.IsEmpty()) body = body + fills;
  }
  double thickest = T;
  if (params.contains("top") && params["top"].is_number()) thickest = std::max(thickest, params["top"].get<double>());
  if (params.contains("strokes") && params["strokes"].is_array())
    for (const auto& st : params["strokes"]) thickest = std::max(thickest, st.value("wall", T));
  const std::string detail = params.value("detail", std::string("normal"));
  const double vox = std::clamp(T / 6 * (detail == "fine" ? 0.7 : detail == "fast" ? 1.5 : 1.0), 0.04, 0.3);
  const manifold::Box bb = body.BoundingBox();
  const double zlo = bb.min.z, zhi = bb.max.z;
  {
    static bool once = (openvdb::initialize(), true);
    (void)once;
  }
  // the hollow: further in than the wall
  const auto xf = openvdb::math::Transform::createLinearTransform(vox);
  std::vector<openvdb::Vec3s> pts(mesh.vertexCount());
  for (size_t v = 0; v < pts.size(); ++v) pts[v] = {mesh.pos[v * 3], mesh.pos[v * 3 + 1], mesh.pos[v * 3 + 2]};
  std::vector<openvdb::Vec3I> tris(mesh.faceCount());
  for (size_t f = 0; f < tris.size(); ++f) tris[f] = openvdb::Vec3I(mesh.idx[f * 3], mesh.idx[f * 3 + 1], mesh.idx[f * 3 + 2]);
  // Inside › Smoothed (1) or Smoother (2): the hollow's corners and the outside's fine
  // detail rounded off by half a wall or a whole one (the wall grows there, never thins)
  const double roundR = params.contains("smooth") && params["smooth"].is_number() ? 0.5 * T * std::max(0.0, params["smooth"].get<double>()) : 0.0;
  auto grid = openvdb::tools::meshToLevelSet<openvdb::FloatGrid>(*xf, pts, tris, float((thickest + 2 * roundR) / vox + 3));
  {
    openvdb::tree::LeafManager<openvdb::FloatTree> leaves(grid->tree());
    leaves.foreach([&](openvdb::FloatTree::LeafNodeType& leaf, size_t) {
      for (auto it = leaf.beginValueOn(); it; ++it) {
        const openvdb::Vec3d w = xf->indexToWorld(it.getCoord());
        it.setValue(float(*it + wallAtPoint(params, T, zlo, zhi, {w.x(), w.y(), w.z()})));
      }
    });
  }
  if (roundR > 0) {  // the hollow opened by a ball: shrunk, then grown back
    openvdb::tools::LevelSetFilter<openvdb::FloatGrid> filter(*grid);
    filter.offset(float(roundR));
    filter.offset(float(-roundR));
  }
  lap("field");
  std::vector<openvdb::Vec3s> cp;
  std::vector<openvdb::Vec3I> ct;
  std::vector<openvdb::Vec4I> cq;
  openvdb::tools::volumeToMesh(*grid, cp, ct, cq, 0.0, params.value("adaptivity", 0.2));
  MeshGL64 gl;
  gl.numProp = 3;
  for (const auto& p : cp) gl.vertProperties.insert(gl.vertProperties.end(), {p.x(), p.y(), p.z()});
  for (const auto& t : ct) gl.triVerts.insert(gl.triVerts.end(), {uint64_t(t[0]), uint64_t(t[1]), uint64_t(t[2])});
  for (const auto& q : cq) gl.triVerts.insert(gl.triVerts.end(), {uint64_t(q[0]), uint64_t(q[1]), uint64_t(q[2]), uint64_t(q[0]), uint64_t(q[2]), uint64_t(q[3])});
  gl = gl.Merge();  // (it hands back the joined mesh)
  Manifold cavity(gl);
  if (!cavity.IsEmpty() && cavity.Volume() < 0) {
    for (size_t t = 0; t < gl.triVerts.size(); t += 3) std::swap(gl.triVerts[t + 1], gl.triVerts[t + 2]);
    cavity = Manifold(gl);
  }
  lap("hollow");
  // an old shell (the model already hollow): no room for a hollow in its thin material,
  // and its wall goes the other way (the Wrap wall, its outside the model's skin)
  if (cavity.IsEmpty() || cavity.Status() != Manifold::Error::NoError || cavity.Volume() < params.value("solidShare", 0.25) * body.Volume()) return StepOut{};
  std::vector<Manifold> away;
  if (!cavity.IsEmpty() && cavity.Status() == Manifold::Error::NoError) {
    away.push_back(cavity);
    // the floor: the car's own bottom at the floor line, seen from below
    std::vector<CrossSection> feet;
    const double floorBand = params.value("floorBand", 0.3 * T);
    for (size_t f = 0; f < mesh.faceCount(); ++f) {
      const float *a = &mesh.pos[size_t(mesh.idx[f * 3]) * 3], *b = &mesh.pos[size_t(mesh.idx[f * 3 + 1]) * 3], *c = &mesh.pos[size_t(mesh.idx[f * 3 + 2]) * 3];
      if (std::max({a[2], b[2], c[2]}) > zlo + floorBand) continue;
      SimplePolygon tri{{a[0], a[1]}, {b[0], b[1]}, {c[0], c[1]}};
      const double area = (double(b[0]) - a[0]) * (double(c[1]) - a[1]) - (double(b[1]) - a[1]) * (double(c[0]) - a[0]);
      if (std::fabs(area) < 1e-9) continue;
      if (area < 0) std::reverse(tri.begin(), tri.end());
      feet.push_back(CrossSection(tri));
    }
    const CrossSection foot = CrossSection::BatchBoolean(feet, manifold::OpType::Add).Offset(vox, CrossSection::JoinType::Round);
    // from the floor straight up into the hollow: at each height, below every part of the
    // hollow above it (a band at a time, from the top down)
    const manifold::Box cb = cavity.BoundingBox();
    const double band = std::max(0.25, vox);
    CrossSection above, run;
    double runTop = 0, runBottom = 0;
    std::vector<Manifold> slabs;
    // (a stretch of bands with the same outline is one slab: many stacked alike make the
    // solid library crawl)
    const auto flush = [&]() {
      // (pulled in a hair: never right on the hollow's own sides, alike faces make the solid library crawl)
      if (run.Area() > 0) slabs.push_back(Manifold::Extrude(run.Offset(-0.01, CrossSection::JoinType::Miter).ToPolygons(), runTop + 0.01 - runBottom).Translate({0, 0, runBottom}));
      run = CrossSection();
    };
    for (double z = cb.max.z; z > zlo - 1; z -= band) {
      if (z <= cb.max.z && z >= cb.min.z) above = above + CrossSection(cavity.Slice(z));
      const CrossSection here = above ^ foot;
      const double z0 = std::max(zlo - 1, z - band - 0.01);
      if (here.Area() <= 0) {
        flush();
        continue;
      }
      if (run.Area() > 0 && (here - run).Area() < 0.01 * run.Area()) {  // (grown by a sliver: the same slab, its outline as at its top)
        runBottom = z0;
        continue;
      }
      flush();
      run = here, runTop = z, runBottom = z0;
    }
    flush();
    // only the hollows the underside opens are carved: one shut in a thick part (a wing
    // modelled solid) would be a sealed bubble that traps resin, so it stays solid
    away.clear();
    if (!slabs.empty()) {
      const Manifold under = Manifold::BatchBoolean(slabs, manifold::OpType::Add);
      away.push_back(under);
      size_t sealed = 0;
      // (opened: at its lowest the hollow lies over the cut from below)
      for (const Manifold& part : cavity.Decompose()) {
        const manifold::Box pb = part.BoundingBox();
        const double z = pb.min.z + std::min(band, 0.5 * (pb.max.z - pb.min.z));
        if ((CrossSection(part.Slice(z)) ^ CrossSection(under.Slice(z))).Area() > 1e-6) away.push_back(part);
        else ++sealed;
      }
      out.info["sealedLeft"] = sealed;
    }
    // no hollow the underside reaches (the car's lowest faces are sills, its floor higher
    // up): the body would come back solid, so the Wrap wall builds it instead
    if (away.size() < 2) return StepOut{};
  }
  lap("underside");
  Manifold m = away.empty() ? body : body - Manifold::BatchBoolean(away, manifold::OpType::Add);
  lap("cut");
  // one piece: the biggest; small pieces seen from nowhere go, listed (as Classic's join)
  // specks the cut leaves (a paper-thin bit cut free) are no part of a print: they go
  {
    std::vector<Manifold> parts = m.Decompose();
    if (parts.size() > 1) {
      std::vector<Manifold> keepP;
      for (auto& p : parts)
        if (p.Volume() >= params.value("speck", 0.5)) keepP.push_back(std::move(p));
      if (!keepP.empty()) m = Manifold::BatchBoolean(keepP, manifold::OpType::Add);
    }
  }
  const nlohmann::json sealedInfo = out.info.value("sealedLeft", nlohmann::json());
  out = applyClassicJoin(meshOfSolid(m));
  if (!sealedInfo.is_null()) out.info["sealedLeft"] = sealedInfo;
  {  // (specks joined to the body only at a corner: surfaces of their own, as tiny, go too)
    const Parts ps = partsOf(out.mesh.faceCount(), pairEdges(out.mesh.idx, out.mesh.vertexCount(), &out.mesh.pos).twins);
    std::vector<double> vol(ps.sizes.size(), 0.0);
    for (size_t t = 0; t < out.mesh.faceCount(); ++t) {
      const float *a = &out.mesh.pos[size_t(out.mesh.idx[t * 3]) * 3], *b = &out.mesh.pos[size_t(out.mesh.idx[t * 3 + 1]) * 3], *c = &out.mesh.pos[size_t(out.mesh.idx[t * 3 + 2]) * 3];
      vol[size_t(ps.part[t])] += (double(a[0]) * (double(b[1]) * c[2] - double(b[2]) * c[1]) - double(a[1]) * (double(b[0]) * c[2] - double(b[2]) * c[0]) + double(a[2]) * (double(b[0]) * c[1] - double(b[1]) * c[0])) / 6;
    }
    std::vector<uint32_t> kept;
    size_t specks = 0;
    for (size_t t = 0; t < out.mesh.faceCount(); ++t) {
      if (std::fabs(vol[size_t(ps.part[t])]) < params.value("speck", 0.5)) {
        ++specks;
        continue;
      }
      kept.insert(kept.end(), {out.mesh.idx[t * 3], out.mesh.idx[t * 3 + 1], out.mesh.idx[t * 3 + 2]});
    }
    if (specks && !kept.empty()) out.mesh.idx.swap(kept);
  }
  out.info["method"] = "classic";
  out.info["builtAs"] = "offset";
  out.info["joinedParts"] = joined;
  out.info["cell"] = vox;
  out.info["times"] = times;
  return out;
}


std::vector<int8_t> wrapOuter(const Mesh& mesh, const nlohmann::json& params);
// The stepped Hollow's preview (Anvil 2.0): what it will do, as the engine does it: each
// opening's block at each depth (drawn from the opening's mouth), and what of the body goes
// (what the Wrap Hollow's wall does not take as the outer skin).
QueryOut steppedPreview(const Mesh& mesh, const nlohmann::json& params) {
  QueryOut out;
  const double T = std::max(0.2, params.value("wall", 1.0));
  const RayCaster rc(mesh.pos, mesh.idx);
  const Tape noTape;
  const nlohmann::json found = steppedOpenings(mesh, T, nlohmann::json::object(), "", nullptr);
  nlohmann::json list = nlohmann::json::array();
  for (const auto& op : found)
    list.push_back({{"key", op["key"]}, {"kind", op["kind"]}, {"view", op["view"]}, {"angle", op["angle"]}, {"widthMM", op["widthMM"]}, {"heightMM", op["heightMM"]}, {"depth", op["depth"]}, {"blocks", nlohmann::json::object()}});
  // each depth: every opening at it, its blocks made together (the skin seen across them
  // found once)
  for (const char* depth : {"centre", "across", "wall"}) {
    nlohmann::json choice = nlohmann::json::object();
    for (const auto& op : found) choice[op["key"].get<std::string>()] = {{"depth", depth}};
    nlohmann::json at = steppedOpenings(mesh, T, choice, "", nullptr);
    for (auto& q : at) q["from"] = std::min(q["mouth"].get<double>(), q["parts"][0]["deep"].get<double>() - 0.5);  // (drawn from its mouth)
    const BlockSet bs = blocksOf(mesh, at, T, noTape, rc, false);  // (drawn as outlines pushed in: the skin seen across them is kept when cut)
    for (size_t i = 0; i < at.size() && i < bs.blocks.size(); ++i) {
      if (bs.blocks[i].IsEmpty()) continue;
      const manifold::MeshGL gl = bs.blocks[i].GetMeshGL();
      std::vector<float> pos(gl.NumVert() * 3);
      for (size_t v = 0; v < gl.NumVert(); ++v)
        for (int k = 0; k < 3; ++k) pos[v * 3 + k] = gl.vertProperties[v * gl.numProp + k];
      for (auto& e : list)
        if (e["key"] == at[i]["key"]) e["blocks"][depth] = out.buffers.size();
      out.buffers.push_back(bufferOf(pos));
      out.buffers.push_back(bufferOf(gl.triVerts));
    }
  }
  nlohmann::json wp = {{"wall", T}};
  if (params.contains("chassis")) wp["chassis"] = params["chassis"];
  const std::vector<int8_t> outer = wrapOuter(mesh, wp);
  std::vector<uint32_t> goes;
  size_t kept = 0;
  for (size_t f = 0; f < mesh.faceCount(); ++f) {
    if (f < outer.size() && outer[f]) ++kept;
    else goes.insert(goes.end(), {mesh.idx[f * 3], mesh.idx[f * 3 + 1], mesh.idx[f * 3 + 2]});
  }
  out.value = {{"openings", list}, {"kept", kept}, {"removed", mesh.faceCount() - kept}, {"goes", out.buffers.size()}};
  out.buffers.push_back(bufferOf(goes));
  return out;
}

// Masking tape for a Hollow built on the wall field (Wrap, Scan, Classic, Shell): under the
// tape the body stays exactly as it was. The result is cut back to outside the taped
// spots and the model itself is put back inside them, as Clay and Stepped do. A model that
// is not one closed solid cannot be put back: the result stays, and says so.
StepOut keepUnderTape(const Mesh& original, StepOut out, const Tape& tape) {
  if (tape.empty() || out.mesh.pos.empty() || (out.info.is_object() && out.info.value("fallback", false))) return out;
  const Manifold body = solidOfMesh(original);
  const Manifold result = solidOfMesh(out.mesh);
  if (body.IsEmpty() || result.IsEmpty()) {
    if (!out.info.is_object()) out.info = nlohmann::json::object();
    out.info["tapeSkipped"] = body.IsEmpty() ? "the model is not one closed solid" : "the result is not one closed solid";
    return out;
  }
  std::vector<Manifold> spots;
  for (const auto& t : tape) spots.push_back(Manifold::Sphere(t.r, manifold::CircularQuality{48}).Translate(vec3(t.at[0], t.at[1], t.at[2])));
  const Manifold spot = Manifold::BatchBoolean(spots, manifold::OpType::Add);
  Manifold kept = (result - spot) + (body ^ spot);
  // crumbs the spot's edge cuts off (under half a cubic millimetre) go
  {
    std::vector<Manifold> parts = kept.Decompose(), big;
    for (auto& p : parts)
      if (p.Volume() >= 0.5) big.push_back(p);
    if (!big.empty() && big.size() < parts.size()) kept = Manifold::BatchBoolean(big, manifold::OpType::Add);
  }
  out.mesh = meshOfSolid(kept);
  {  // (a crumb joined to the body only at a corner is a surface of its own: it goes too)
    const Parts ps = partsOf(out.mesh.faceCount(), pairEdges(out.mesh.idx, out.mesh.vertexCount(), &out.mesh.pos).twins);
    std::vector<double> vol(ps.sizes.size(), 0.0);
    for (size_t t = 0; t < out.mesh.faceCount(); ++t) {
      const float *a = &out.mesh.pos[size_t(out.mesh.idx[t * 3]) * 3], *b = &out.mesh.pos[size_t(out.mesh.idx[t * 3 + 1]) * 3], *c = &out.mesh.pos[size_t(out.mesh.idx[t * 3 + 2]) * 3];
      vol[size_t(ps.part[t])] += (double(a[0]) * (double(b[1]) * c[2] - double(b[2]) * c[1]) - double(a[1]) * (double(b[0]) * c[2] - double(b[2]) * c[0]) + double(a[2]) * (double(b[0]) * c[1] - double(b[1]) * c[0])) / 6;
    }
    std::vector<uint32_t> keepIdx;
    for (size_t t = 0; t < out.mesh.faceCount(); ++t)
      if (std::fabs(vol[size_t(ps.part[t])]) >= 0.5) keepIdx.insert(keepIdx.end(), {out.mesh.idx[t * 3], out.mesh.idx[t * 3 + 1], out.mesh.idx[t * 3 + 2]});
    if (!keepIdx.empty() && keepIdx.size() < out.mesh.idx.size()) out.mesh.idx.swap(keepIdx);
  }
  if (!out.info.is_object()) out.info = nlohmann::json::object();
  out.info["taped"] = tape.size();
  return out;
}

// ------------------------------------------------------------ Make solid

// Repair › Make solid (Anvil 2.0): a hollow shell made one solid. The inner skin goes (as
// the page finds it); each opening that leaves is closed: the underside with walls
// straight down to a flat bottom (a plinth, never rising into the car round the arches),
// a window with a patch bending with its rim. The solid library then makes it one exact
// solid: seats and dashboards closed in by the body are taken up into it, crumbs are
// dropped, and a flat bottom is cut exactly. A model it cannot close: the page's code.
StepOut applySolidNativeUntaped(const Mesh& mesh, const nlohmann::json& params);
// Masking tape: under it the model stays as it was, where the model is one closed solid
// (otherwise the panel says the tape was not kept).
StepOut applySolidNative(const Mesh& mesh, const nlohmann::json& params, const Tape& tape) {
  return keepUnderTape(mesh, applySolidNativeUntaped(mesh, params), tape);
}

StepOut applySolidNativeUntaped(const Mesh& mesh, const nlohmann::json& params) {
  const bool hasBottom = params.contains("bottom") && params["bottom"].is_number();
  const double bottom = hasBottom ? params["bottom"].get<double>() : 0.0;
  const RayCaster cast(mesh.pos, mesh.idx);
  double lo[3] = {INFINITY, INFINITY, INFINITY}, hi[3] = {-INFINITY, -INFINITY, -INFINITY};
  for (size_t v = 0; v < mesh.vertexCount(); ++v)
    for (int k = 0; k < 3; ++k) lo[k] = std::min(lo[k], double(mesh.pos[v * 3 + k])), hi[k] = std::max(hi[k], double(mesh.pos[v * 3 + k]));
  const auto wall = shellWall(mesh, cast);
  if (!wall || *wall >= (hi[2] - lo[2]) * 0.2) throw StepError("No inner skin found: this model is already solid, or a single surface.");
  const std::vector<int8_t> label = classifySkins(mesh.pos, mesh.idx, cast);
  std::vector<uint32_t> keep;
  size_t gone = 0;
  for (size_t f = 0; f < label.size(); ++f) {
    if (label[f] == 0) { ++gone; continue; }
    keep.insert(keep.end(), {mesh.idx[f * 3], mesh.idx[f * 3 + 1], mesh.idx[f * 3 + 2]});
  }
  if (!gone) throw StepError("No inner skin found: this model is already solid, or a single surface.");
  std::vector<double> pd(mesh.pos.begin(), mesh.pos.end());
  const double diag = std::hypot(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]);
  size_t closed = 0;
  {
    const EdgePairs ep = pairEdges(keep, mesh.vertexCount(), &mesh.pos);
    std::vector<uint32_t> add;
    for (const auto& loop : boundaryLoops(keep, ep.twins)) {
      double n[3] = {0, 0, 0}, len = 0, z0 = INFINITY;
      for (size_t i = 0; i < loop.size(); ++i) {
        const uint32_t u = loop[i], w = loop[(i + 1) % loop.size()];
        n[0] += (pd[u * 3 + 1] - pd[w * 3 + 1]) * (pd[u * 3 + 2] + pd[w * 3 + 2]);
        n[1] += (pd[u * 3 + 2] - pd[w * 3 + 2]) * (pd[u * 3] + pd[w * 3]);
        n[2] += (pd[u * 3] - pd[w * 3]) * (pd[u * 3 + 1] + pd[w * 3 + 1]);
        len += std::hypot(pd[w * 3] - pd[u * 3], pd[w * 3 + 1] - pd[u * 3 + 1], pd[w * 3 + 2] - pd[u * 3 + 2]);
        z0 = std::min(z0, pd[u * 3 + 2]);
      }
      const double nl = std::hypot(n[0], n[1], n[2]);
      if (!(nl > diag * diag * 2e-9)) continue;
      ++closed;
      const bool under = n[2] / nl < -0.5 && len > diag * 0.04 && z0 - lo[2] < diag * 1e-4;
      if (!under) {
        for (const Face& t : fillLoop(pd, loop, FillMode::Smooth)) add.insert(add.end(), {t[0], t[1], t[2]});
        continue;
      }
      // the plinth: walls straight down to the lowest point of the edge, a flat bottom there
      std::vector<uint32_t> low(loop.size());
      for (size_t i = 0; i < loop.size(); ++i) {
        const uint32_t v = loop[i];
        if (pd[v * 3 + 2] - z0 < 1e-4) { low[i] = v; continue; }
        low[i] = uint32_t(pd.size() / 3);
        pd.insert(pd.end(), {pd[v * 3], pd[v * 3 + 1], z0});
      }
      auto tri = [&](uint32_t a, uint32_t b, uint32_t c) { if (a != b && b != c && a != c) add.insert(add.end(), {a, b, c}); };
      for (size_t i = 0; i < loop.size(); ++i) {
        const size_t j = (i + 1) % loop.size();
        tri(loop[i], loop[j], low[j]);
        tri(loop[i], low[j], low[i]);
      }
      manifold::SimplePolygon poly;
      double area = 0;
      for (size_t i = 0; i < low.size(); ++i) {
        poly.push_back(manifold::vec2(pd[low[i] * 3], pd[low[i] * 3 + 1]));
        const size_t j = (i + 1) % low.size();
        area += pd[low[i] * 3] * pd[low[j] * 3 + 1] - pd[low[j] * 3] * pd[low[i] * 3 + 1];
      }
      // (the bottom faces down: wound clockwise seen from above)
      if (area > 0) std::reverse(poly.begin(), poly.end());
      std::vector<manifold::ivec3> tris;
      try { tris = manifold::Triangulate({poly}, 1e-6); } catch (...) { tris.clear(); }
      for (const auto& t : tris) {
        const auto at = [&](int i) { return area > 0 ? low[low.size() - 1 - size_t(i)] : low[size_t(i)]; };
        tri(at(t[0]), at(t[1]), at(t[2]));
      }
    }
    keep.insert(keep.end(), add.begin(), add.end());
  }
  Mesh closedM;
  closedM.pos.assign(pd.begin(), pd.end());
  closedM.idx = std::move(keep);
  // Small gaps the patches left (where an outline folds back on itself): closed too,
  // a couple of rounds, as Anvil 1 did.
  for (int round = 0; round < 3; ++round) {
    const EdgePairs ep3 = pairEdges(closedM.idx, closedM.vertexCount(), &closedM.pos);
    const auto rest = boundaryLoops(closedM.idx, ep3.twins);
    if (rest.empty()) break;
    std::vector<double> p2(closedM.pos.begin(), closedM.pos.end());
    for (const auto& loop : rest)
      for (const Face& t : fillLoop(p2, loop, FillMode::Flat)) closedM.idx.insert(closedM.idx.end(), {t[0], t[1], t[2]});
    closedM.pos.assign(p2.begin(), p2.end());
  }
  Manifold m = solidOfMesh(closedM);
  std::string how = "exact";
  if (m.IsEmpty()) {
    // (closed, but not cleanly enough for an exact solid: edges shared by more than two
    // faces where patches meet the skin, a fold turned over. The closed skin then has a
    // clear inside, so it is rebuilt from its winding, the outside laid back on it.)
    nlohmann::json rp = {{"snap", true}, {"thin", 0.0}, {"cell", std::clamp(diag / params.value("rebuildFine", 800.0), 0.04, 0.3)}};
    m = solidOfMesh(applyRebuild(closedM, rp, Tape{}).mesh);
    how = "rebuilt";
  }
  if (m.IsEmpty()) return {mesh, {{"fallback", true}, {"why", "the shell could not be closed into one solid"}}};
  // pieces closed in by the body taken up into it; crumbs dropped
  size_t inside = 0;
  {
    std::vector<Manifold> parts = m.Decompose(), kept;
    for (auto& p : parts) {
      if (std::fabs(p.Volume()) < 0.5) { ++inside; continue; }
      kept.push_back(p);
    }
    if (kept.empty()) return {mesh, {{"fallback", true}, {"why", "nothing solid was left"}}};
    m = Manifold::BatchBoolean(kept, manifold::OpType::Add);
    inside += parts.size() - m.Decompose().size() - inside;
  }
  if (hasBottom) {
    if (bottom >= hi[2]) throw StepError("The flat bottom is above the car: lower it.");
    if (bottom > lo[2]) m = m.TrimByPlane(vec3(0, 0, 1), bottom);
  }
  StepOut r;
  r.mesh = meshOfSolid(m);
  // Air shut inside the solid (between a seat and the floor, behind a dashboard) and
  // crumbs joined to it only at a corner: surfaces of their own. A pocket of air is
  // filled (its surface goes), a crumb goes: a solid has neither.
  size_t pockets = 0;
  {
    const Parts ps = partsOf(r.mesh.faceCount(), pairEdges(r.mesh.idx, r.mesh.vertexCount(), &r.mesh.pos).twins);
    std::vector<double> vol(ps.sizes.size(), 0.0);
    for (size_t t = 0; t < r.mesh.faceCount(); ++t) {
      const float *a = &r.mesh.pos[size_t(r.mesh.idx[t * 3]) * 3], *b = &r.mesh.pos[size_t(r.mesh.idx[t * 3 + 1]) * 3], *c = &r.mesh.pos[size_t(r.mesh.idx[t * 3 + 2]) * 3];
      vol[size_t(ps.part[t])] += (double(a[0]) * (double(b[1]) * c[2] - double(b[2]) * c[1]) - double(a[1]) * (double(b[0]) * c[2] - double(b[2]) * c[0]) + double(a[2]) * (double(b[0]) * c[1] - double(b[1]) * c[0])) / 6;
    }
    double big = 0;
    for (double v : vol) big = std::max(big, v);
    std::vector<uint8_t> drop(vol.size(), 0);
    for (size_t k = 0; k < vol.size(); ++k)
      if (vol[k] < 0 || vol[k] < std::max(0.5, big * 0.002)) drop[k] = 1, pockets += vol[k] < 0 ? 1 : 0, inside += vol[k] < 0 ? 0 : 1;
    std::vector<uint32_t> keepIdx;
    for (size_t t = 0; t < r.mesh.faceCount(); ++t)
      if (!drop[size_t(ps.part[t])]) keepIdx.insert(keepIdx.end(), {r.mesh.idx[t * 3], r.mesh.idx[t * 3 + 1], r.mesh.idx[t * 3 + 2]});
    if (!keepIdx.empty()) r.mesh.idx.swap(keepIdx);
  }
  r.info = {{"removed", gone}, {"wall", *wall}, {"closed", closed}, {"inside", inside}, {"pocketsFilled", pockets}, {"native", true}, {"how", how}};
  return r;
}

}  // namespace anvil
