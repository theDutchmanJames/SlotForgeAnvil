// Windows cut exactly (Anvil 2.0). After Hollow the body is a closed solid,
// so each window becomes a solid "cutter" that the engine adds or subtracts:
// the walls close by themselves, with no clipped triangles to stitch.
//
// Every cutter comes from a distance field to the body's outer skin: a point
// belongs to it when the nearest point of the outer skin lies inside the
// window's outline (seen in the window's own plane) and the point lies within
// set depths of the skin, measured square to it. So a rebate sits an even
// depth under the real surface, also on a lip that curls in round an opening
// the model already has; a backing is an even layer behind the glass's seat;
// and an opening's edges run square to the surface. Nothing behind the wall
// (a dashboard behind a windscreen) is ever reached.
//
// Per window (the outlines come from the page, src/geometry/windows.ts):
//   recess:          a shallow pocket inside the outline
//   open, inside:    the opening is the outline
//   open, top:       the opening is the outline made smaller by the overlap
//   open, flush and setin: a backing behind the rebate first (so the wall
//                    there is at least minWall), then the rebate (the glass
//                    thickness plus its set-back deep), then the opening
//                    made smaller by the overlap
// A window the model already has open is left as it is. A body that is not
// one closed solid, or with masking tape, is handed back untouched with
// info.fallback, and the page cuts it the Anvil 1 way.
#include <algorithm>
#include <array>
#include <atomic>
#include <chrono>
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <functional>
#include <queue>
#include <mutex>
#include <string>
#include <unordered_map>
#include <vector>

#include <manifold/cross_section.h>
#include <manifold/manifold.h>

#include <openvdb/openvdb.h>
#include <openvdb/tools/VolumeToMesh.h>
#include <openvdb/tools/Composite.h>
#include <openvdb/tools/Interpolation.h>
#include <openvdb/tools/LevelSetRebuild.h>
#include <openvdb/tools/MeshToVolume.h>
#include <tbb/parallel_for.h>
#include <tbb/blocked_range.h>
#include <tbb/enumerable_thread_specific.h>
// (The level-set headers bring in Windows' old near and far words: not wanted here.)
#undef near
#undef far

#include "bvh.h"
#include "mesh.h"
#include "rays.h"
#include "protocol.h"
#include "queries.h"
#include "skins.h"
#include "steps.h"

namespace anvil {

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

// A window's own frame: u, v across it, w into the body (against its facing).
struct WinFrame {
  V3 o, u, v, w;
  vec2 flat(const V3& p) const {
    const V3 q{p[0] - o[0], p[1] - o[1], p[2] - o[2]};
    return {dot(q, u), dot(q, v)};
  }
  double depth(const V3& p) const { return dot({p[0] - o[0], p[1] - o[1], p[2] - o[2]}, w); }
  V3 at(double x, double y, double s) const {
    return {o[0] + x * u[0] + y * v[0] + s * w[0], o[1] + x * u[1] + y * v[1] + s * w[1], o[2] + x * u[2] + y * v[2] + s * w[2]};
  }
};

WinFrame frameOf(const std::vector<V3>& pts, const V3& normal) {
  WinFrame f;
  f.o = {0, 0, 0};
  for (const V3& p : pts)
    for (int k = 0; k < 3; ++k) f.o[k] += p[k] / pts.size();
  f.w = unit({-normal[0], -normal[1], -normal[2]});
  const V3 axis = std::fabs(f.w[0]) < 0.9 ? V3{1, 0, 0} : V3{0, 1, 0};
  f.u = unit(cross(axis, f.w));
  f.v = cross(f.w, f.u);  // u x v = w: a right-handed frame, so extrusions face outwards
  return f;
}

// The body's surface seen along w over a grid round the outline; where the
// ray finds nothing near the outline's own plane (an opening already there,
// a mirror in front), the plane through the outline is used.
struct Surface {
  double x0, y0, g;
  int nx, ny;
  std::vector<double> s;
  double ax, ay, c;  // the outline's plane: s = ax x + ay y + c
  size_t hits = 0;   // grid points where a ray found the body (none: off the body)
  double operator()(double x, double y) const {
    const double fx = std::clamp((x - x0) / g, 0.0, nx - 1.0), fy = std::clamp((y - y0) / g, 0.0, ny - 1.0);
    const int i = std::min(nx - 2, (int)fx), j = std::min(ny - 2, (int)fy);
    const double tx = fx - i, ty = fy - j;
    const auto S = [&](int a, int b) { return s[size_t(b) * nx + a]; };
    return (1 - ty) * ((1 - tx) * S(i, j) + tx * S(i + 1, j)) + ty * ((1 - tx) * S(i, j + 1) + tx * S(i + 1, j + 1));
  }
};

Surface surfaceOf(const RayCaster& cast, const WinFrame& fr, const std::vector<V3>& pts, double margin, double reach) {
  Surface sf;
  // The outline's plane, by least squares.
  double sxx = 0, sxy = 0, syy = 0, sx = 0, sy = 0, sxs = 0, sys = 0, ss = 0, n = 0;
  double lo[2] = {INFINITY, INFINITY}, hi[2] = {-INFINITY, -INFINITY}, sMin = INFINITY;
  for (const V3& p : pts) {
    const vec2 q = fr.flat(p);
    const double s = fr.depth(p);
    sxx += q.x * q.x, sxy += q.x * q.y, syy += q.y * q.y, sx += q.x, sy += q.y, sxs += q.x * s, sys += q.y * s, ss += s, n += 1;
    lo[0] = std::min(lo[0], q.x), lo[1] = std::min(lo[1], q.y), hi[0] = std::max(hi[0], q.x), hi[1] = std::max(hi[1], q.y);
    sMin = std::min(sMin, s);
  }
  {
    const double M[3][4] = {{sxx, sxy, sx, sxs}, {sxy, syy, sy, sys}, {sx, sy, n, ss}};
    double A[3][4];
    for (int i = 0; i < 3; ++i)
      for (int j = 0; j < 4; ++j) A[i][j] = M[i][j];
    bool ok = true;
    for (int c = 0; c < 3 && ok; ++c) {
      int p = c;
      for (int r = c + 1; r < 3; ++r)
        if (std::fabs(A[r][c]) > std::fabs(A[p][c])) p = r;
      if (std::fabs(A[p][c]) < 1e-12) ok = false;
      else {
        for (int j = 0; j < 4; ++j) std::swap(A[c][j], A[p][j]);
        for (int r = 0; r < 3; ++r)
          if (r != c) {
            const double k = A[r][c] / A[c][c];
            for (int j = 0; j < 4; ++j) A[r][j] -= k * A[c][j];
          }
      }
    }
    sf.ax = ok ? A[0][3] / A[0][0] : 0, sf.ay = ok ? A[1][3] / A[1][1] : 0, sf.c = ok ? A[2][3] / A[2][2] : ss / n;
  }
  const double size = std::max(hi[0] - lo[0], hi[1] - lo[1]);
  sf.g = std::clamp(size / 80, 0.15, 1.0);
  sf.x0 = lo[0] - margin, sf.y0 = lo[1] - margin;
  sf.nx = (int)std::ceil((hi[0] - lo[0] + 2 * margin) / sf.g) + 2, sf.ny = (int)std::ceil((hi[1] - lo[1] + 2 * margin) / sf.g) + 2;
  sf.s.resize(size_t(sf.nx) * sf.ny);
  const double start = sMin - 20 - reach;
  for (int j = 0; j < sf.ny; ++j)
    for (int i = 0; i < sf.nx; ++i) {
      const double x = sf.x0 + i * sf.g, y = sf.y0 + j * sf.g, plane = sf.ax * x + sf.ay * y + sf.c;
      // From well outside, towards the body; the hit nearest the plane is the surface.
      double s = plane, t0 = 0;
      bool found = false;
      for (int k = 0; k < 6; ++k) {
        const double t = cast.first(fr.at(x, y, start + t0), fr.w);
        if (!std::isfinite(t)) break;
        const double hit = start + t0 + t;
        if (std::fabs(hit - plane) < std::max(3 * reach, 2.0)) {
          s = hit, found = true;
          break;
        }
        if (hit > plane + 3 * reach) break;
        t0 += t + 1e-4;
      }
      if (found) ++sf.hits;
      sf.s[size_t(j) * sf.nx + i] = s;
    }
  return sf;
}

// Each convex corner of a rebate gets a little round relief past it, so
// glass with square corners seats in a printed pocket.
CrossSection withRelief(const CrossSection& cs, double r) {
  if (!(r > 0)) return cs;
  CrossSection out = cs;
  for (const SimplePolygon& ring : cs.ToPolygons()) {
    const size_t n = ring.size();
    double area = 0;
    for (size_t i = 0; i < n; ++i) area += ring[i].x * ring[(i + 1) % n].y - ring[(i + 1) % n].x * ring[i].y;
    for (size_t i = 0; i < n; ++i) {
      const vec2 a = ring[(i + n - 1) % n], b = ring[i], c = ring[(i + 1) % n];
      const double turn = (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x);
      const vec2 e1 = b - a, e2 = c - b;
      const double l1 = std::sqrt(e1.x * e1.x + e1.y * e1.y), l2 = std::sqrt(e2.x * e2.x + e2.y * e2.y);
      if (!(l1 > 0 && l2 > 0)) continue;
      const double cosA = (e1.x * e2.x + e1.y * e2.y) / (l1 * l2);
      // A corner turning the same way as the ring (convex) and sharper than 30°.
      if (turn * area <= 0 || cosA > std::cos(30 * 3.141592653589793 / 180)) continue;
      // The relief's middle sits on the corner's bisector, outside it, so the circle clears the corner.
      const vec2 bis = (e2 / l2) - (e1 / l1);
      const double bl = std::sqrt(bis.x * bis.x + bis.y * bis.y);
      if (!(bl > 0)) continue;
      const vec2 out2 = -bis / bl;
      out += CrossSection::Circle(r, {24}).Translate(b + out2 * (r * 0.5));
    }
  }
  return out;
}

// A 2D signed distance to a set of outlines (negative inside), sampled on a
// fine raster once, then looked up.
struct Flat {
  double x0, y0, g;
  int nx, ny;
  std::vector<float> d;
  double operator()(double x, double y) const {
    const double fx = (x - x0) / g, fy = (y - y0) / g;
    if (fx < 0 || fy < 0 || fx > nx - 1 || fy > ny - 1) return 1e3;  // far outside
    const int i = std::min(nx - 2, (int)fx), j = std::min(ny - 2, (int)fy);
    const double tx = fx - i, ty = fy - j;
    const auto D = [&](int a, int b) { return (double)d[size_t(b) * nx + a]; };
    return (1 - ty) * ((1 - tx) * D(i, j) + tx * D(i + 1, j)) + ty * ((1 - tx) * D(i, j + 1) + tx * D(i + 1, j + 1));
  }
};
Flat flatOf(const Polygons& polys, double g, double margin) {
  Flat f;
  double lo[2] = {INFINITY, INFINITY}, hi[2] = {-INFINITY, -INFINITY};
  for (const SimplePolygon& r : polys)
    for (const vec2& q : r) lo[0] = std::min(lo[0], q.x), lo[1] = std::min(lo[1], q.y), hi[0] = std::max(hi[0], q.x), hi[1] = std::max(hi[1], q.y);
  f.g = g, f.x0 = lo[0] - margin, f.y0 = lo[1] - margin;
  f.nx = (int)std::ceil((hi[0] - lo[0] + 2 * margin) / g) + 2, f.ny = (int)std::ceil((hi[1] - lo[1] + 2 * margin) / g) + 2;
  f.d.resize(size_t(f.nx) * f.ny);
  tbb::parallel_for(0, f.ny, [&](int j) {
    const double y = f.y0 + j * g;
    for (int i = 0; i < f.nx; ++i) {
      const double x = f.x0 + i * g;
      double best = INFINITY;
      bool in = false;
      for (const SimplePolygon& r : polys)
        for (size_t a = 0, b = r.size() - 1; a < r.size(); b = a++) {
          const vec2 p = r[b], q = r[a];
          if ((q.y > y) != (p.y > y) && x < (p.x - q.x) * (y - q.y) / (p.y - q.y) + q.x) in = !in;
          const double ex = q.x - p.x, ey = q.y - p.y, l2 = ex * ex + ey * ey;
          const double t = l2 > 0 ? std::clamp(((x - p.x) * ex + (y - p.y) * ey) / l2, 0.0, 1.0) : 0;
          best = std::min(best, std::hypot(x - p.x - t * ex, y - p.y - t * ey));
        }
      f.d[size_t(j) * f.nx + i] = (float)(in ? -best : best);
    }
  });
  return f;
}

// The outer skin: the nearest point of it to any point, and how far that
// point lies outside (+) or under (-) the skin, seen from the window.
struct Skin {
  const std::vector<float>& pos;
  MeshBVH bvh;
  std::vector<uint32_t> corners;          // the outer skin's corners
  std::vector<V3> normal;                 // per corner (of the whole mesh), area-weighted
  std::vector<std::vector<uint32_t>> next;  // per corner: the corners it shares an edge with
  Skin(const std::vector<float>& p, const std::vector<uint32_t>& idx) : pos(p), bvh(p, idx), normal(p.size() / 3, V3{0, 0, 0}), next(p.size() / 3) {
    std::vector<uint8_t> seen(p.size() / 3, 0);
    for (size_t f = 0; f < idx.size(); f += 3) {
      const uint32_t a = idx[f], b = idx[f + 1], c = idx[f + 2];
      const V3 n = cross({double(p[b * 3]) - p[a * 3], double(p[b * 3 + 1]) - p[a * 3 + 1], double(p[b * 3 + 2]) - p[a * 3 + 2]}, {double(p[c * 3]) - p[a * 3], double(p[c * 3 + 1]) - p[a * 3 + 1], double(p[c * 3 + 2]) - p[a * 3 + 2]});
      for (uint32_t v : {a, b, c}) {
        for (int k = 0; k < 3; ++k) normal[v][k] += n[k];
        if (!seen[v]) seen[v] = 1, corners.push_back(v);
      }
      next[a].push_back(b), next[b].push_back(c), next[c].push_back(a);
      next[b].push_back(a), next[c].push_back(b), next[a].push_back(c);
    }
    for (V3& n : normal) n = unit(n);
  }
};

// A solid from a field over a box in a window's frame (inside where F < 0).
// F(c, s, corners, weights): c the nearest point of the outer skin, s how far
// outside (+) or under (-) it, the corners of its triangle and c's weights on them.
using FieldFn = std::function<double(const V3& c, double s, const std::array<uint32_t, 3>& t, const std::array<double, 3>& b)>;
// byWindow: under the skin is told by the window's own direction (a panel facing it),
// else by the nearest triangle's facing (a lip round an opening, which may curl).
Manifold fieldSolid(const WinFrame& fr, const double lo[3], const double hi[3], double h, const FieldFn& F, const Skin& skin, double reach, bool byWindow) {
  // (a big curved window with a fine recess or rebate: the grid coarsened to at most
  // 60 million points, about a quarter of a gigabyte, rather than run out of memory)
  {
    const double cells = (std::ceil((hi[0] - lo[0]) / h) + 1) * (std::ceil((hi[1] - lo[1]) / h) + 1) * (std::ceil((hi[2] - lo[2]) / h) + 1);
    if (cells > 6e7) h *= std::cbrt(cells / 6e7) * 1.01;
  }
  const int nx = (int)std::ceil((hi[0] - lo[0]) / h) + 1, ny = (int)std::ceil((hi[1] - lo[1]) / h) + 1, nz = (int)std::ceil((hi[2] - lo[2]) / h) + 1;
  std::vector<float> val(size_t(nx) * ny * nz, (float)(3 * h));
  tbb::parallel_for(0, nz * ny, [&](int jk) {
    const int k = jk / ny, j = jk % ny;
    for (int i = 0; i < nx; ++i) {
      if (i == 0 || j == 0 || k == 0 || i == nx - 1 || j == ny - 1 || k == nz - 1) continue;  // the box's rim stays outside
      const V3 p = fr.at(lo[0] + i * h, lo[1] + j * h, lo[2] + k * h);
      const auto hit = skin.bvh.closestPointToPoint(p, reach);
      if (!hit) continue;
      const V3 c = hit->point;
      // Under the skin: behind the facing of the outer skin's triangle nearest to it.
      const auto t = skin.bvh.corners(hit->face);
      const float *A = &skin.pos[size_t(t[0]) * 3], *B = &skin.pos[size_t(t[1]) * 3], *C = &skin.pos[size_t(t[2]) * 3];
      const V3 n = cross({double(B[0]) - A[0], double(B[1]) - A[1], double(B[2]) - A[2]}, {double(C[0]) - A[0], double(C[1]) - A[1], double(C[2]) - A[2]});
      const double under = byWindow ? (p[0] - c[0]) * fr.w[0] + (p[1] - c[1]) * fr.w[1] + (p[2] - c[2]) * fr.w[2] : -((p[0] - c[0]) * n[0] + (p[1] - c[1]) * n[1] + (p[2] - c[2]) * n[2]);
      const double s = under > 0 ? -hit->distance : hit->distance;
      // c's weights on the triangle's corners.
      const V3 e0{double(B[0]) - A[0], double(B[1]) - A[1], double(B[2]) - A[2]}, e1{double(C[0]) - A[0], double(C[1]) - A[1], double(C[2]) - A[2]}, e2{c[0] - A[0], c[1] - A[1], c[2] - A[2]};
      const double d00 = dot(e0, e0), d01 = dot(e0, e1), d11 = dot(e1, e1), d20 = dot(e2, e0), d21 = dot(e2, e1), den = d00 * d11 - d01 * d01;
      const double wb = den > 0 ? (d11 * d20 - d01 * d21) / den : 1.0 / 3, wc = den > 0 ? (d00 * d21 - d01 * d20) / den : 1.0 / 3;
      val[(size_t(k) * ny + j) * nx + i] = (float)std::clamp(F(c, s, t, {1 - wb - wc, wb, wc}), -3 * h, 3 * h);
    }
  });
  auto grid = openvdb::FloatGrid::create((float)(3 * h));
  {
    auto acc = grid->getAccessor();
    for (int k = 0; k < nz; ++k)
      for (int j = 0; j < ny; ++j)
        for (int i = 0; i < nx; ++i) {
          const float v = val[(size_t(k) * ny + j) * nx + i];
          if (v < 3 * h) acc.setValue(openvdb::Coord(i, j, k), v);
        }
  }
  const V3 o = fr.at(lo[0], lo[1], lo[2]);
  // OpenVDB maps index to world as a row vector times this: rows are the axes (scaled), then the origin.
  openvdb::math::Mat4d M = openvdb::math::Mat4d::identity();
  for (int k = 0; k < 3; ++k) M(0, k) = fr.u[k] * h, M(1, k) = fr.v[k] * h, M(2, k) = fr.w[k] * h, M(3, k) = o[k];
  grid->setTransform(openvdb::math::Transform::createLinearTransform(M));
  std::vector<openvdb::Vec3s> pts;
  std::vector<openvdb::Vec3I> tris;
  std::vector<openvdb::Vec4I> quads;
  openvdb::tools::volumeToMesh(*grid, pts, tris, quads, 0.0, 0.0);
  if (pts.empty()) return Manifold();
  MeshGL64 gl;
  gl.numProp = 3;
  for (const auto& q : pts) gl.vertProperties.insert(gl.vertProperties.end(), {q.x(), q.y(), q.z()});
  for (const auto& q : quads) gl.triVerts.insert(gl.triVerts.end(), {q[0], q[1], q[2], q[0], q[2], q[3]});
  for (const auto& t : tris) gl.triVerts.insert(gl.triVerts.end(), {t[0], t[1], t[2]});
  gl = gl.Merge();  // (it hands back the joined mesh)
  Manifold m(gl);
  if (m.Status() != Manifold::Error::NoError) return Manifold();
  if (m.Volume() < 0) {
    for (size_t t = 0; t < gl.triVerts.size(); t += 3) std::swap(gl.triVerts[t + 1], gl.triVerts[t + 2]);
    m = Manifold(gl);
  }
  return m;
}

// A smooth surface through an opening's rim, seen from the window: depth along w
// as a quadratic in the window's plane (a curved windscreen keeps its curve).
std::function<double(double, double)> rimCurve(const WinFrame& fr, const std::vector<V3>& pts) {
  // Least squares of s = a x^2 + b xy + c y^2 + d x + e y + f.
  double M[6][7] = {};
  for (const V3& p : pts) {
    const vec2 q = fr.flat(p);
    const double z = fr.depth(p), r[6] = {q.x * q.x, q.x * q.y, q.y * q.y, q.x, q.y, 1};
    for (int i = 0; i < 6; ++i) {
      for (int j = 0; j < 6; ++j) M[i][j] += r[i] * r[j];
      M[i][6] += r[i] * z;
    }
  }
  for (int i = 0; i < 6; ++i) M[i][i] += 1e-9;  // a straight rim leaves the curve unset: keep it flat
  for (int c = 0; c < 6; ++c) {
    int p = c;
    for (int r = c + 1; r < 6; ++r)
      if (std::fabs(M[r][c]) > std::fabs(M[p][c])) p = r;
    for (int j = 0; j < 7; ++j) std::swap(M[c][j], M[p][j]);
    if (std::fabs(M[c][c]) < 1e-15) continue;
    for (int r = 0; r < 6; ++r)
      if (r != c) {
        const double k = M[r][c] / M[c][c];
        for (int j = 0; j < 7; ++j) M[r][j] -= k * M[c][j];
      }
  }
  double k[6];
  for (int i = 0; i < 6; ++i) k[i] = std::fabs(M[i][i]) > 1e-15 ? M[i][6] / M[i][i] : 0;
  return [=](double x, double y) { return k[0] * x * x + k[1] * x * y + k[2] * y * y + k[3] * x + k[4] * y + k[5]; };
}

// The solid inside `poly` from `above` over a surface to `below` under it (along w).
Manifold plug(const Polygons& poly, const WinFrame& fr, const std::function<double(double, double)>& surf, double h, double below, double above = 0) {
  Manifold m = Manifold::Extrude(poly, 1.0).RefineToLength(std::max(h * 4, 0.2));
  m = m.Warp([&](vec3& p) { p.z = surf(p.x, p.y) - above + p.z * (below + above); });
  manifold::mat3x4 T;
  for (int k = 0; k < 3; ++k) T[0][k] = fr.u[k], T[1][k] = fr.v[k], T[2][k] = fr.w[k], T[3][k] = fr.o[k];
  return m.Transform(T);
}

Polygons ccw(Polygons p) {
  for (SimplePolygon& ring : p) {
    double a = 0;
    for (size_t i = 0; i < ring.size(); ++i) a += ring[i].x * ring[(i + 1) % ring.size()].y - ring[(i + 1) % ring.size()].x * ring[i].y;
    if (a < 0) std::reverse(ring.begin(), ring.end());
  }
  return p;
}

}  // namespace

// A cut solid as a mesh: slivers (under a micron) cleared before the corners are
// rounded to the mesh's own precision (rounded, a sliver can fold through its
// neighbours), and specks a cut left loose dropped (counted in crumbs): only
// inside the regions a cut or join touched, never the model's own small parts.
static Mesh finishSolid(const Manifold& body, int& crumbs, const std::vector<manifold::Box>& regions, const Mesh* before = nullptr) {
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
  const Manifold clean = body.Simplify(1e-3);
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

StepOut applyWindowsExact(const Mesh& mesh, const nlohmann::json& params, const Tape& tape) {
  const auto fallback = [&](const std::string& why) { return StepOut{mesh, {{"fallback", true}, {"why", why}}}; };
  if (!tape.empty()) return fallback("masking tape");
  if (!params.contains("outlines") || !params["outlines"].is_array()) return fallback("no outlines");
  const auto num = [&](const char* k, double d) { return params.contains(k) && params[k].is_number() ? params[k].get<double>() : d; };
  const double reach0 = num("depth", 3), recess = num("recess", 0.3), minWall = num("minWall", 0.6), relief = num("relief", 0);
  const std::string openSeat = params.value("openSeat", std::string("lip"));

  // The body as one closed solid, or the Anvil 1 cut.
  MeshGL64 gl;
  gl.numProp = 3;
  gl.vertProperties.assign(mesh.pos.begin(), mesh.pos.end());
  gl.triVerts.assign(mesh.idx.begin(), mesh.idx.end());
  gl = gl.Merge();  // (it hands back the joined mesh)
  Manifold body(gl);
  if (body.Status() != Manifold::Error::NoError || body.IsEmpty()) return fallback("the body is not one closed solid");
  const double volume0 = body.Volume();
  if (!(volume0 > 0)) return fallback("the body is not one closed solid");

  const RayCaster cast(mesh.pos, mesh.idx);
  {
    static std::once_flag once;
    std::call_once(once, [] { openvdb::initialize(); });
  }
  nlohmann::json warnings = nlohmann::json::array();
  int cut = 0, already = 0, rebates = 0, recessed = 0, outside = 0, widened = 0;
  std::vector<Manifold> adds, subs;
  for (const auto& w : params["outlines"]) {
    const std::string name = w.value("name", std::string("Window"));
    const std::string state = w.value("state", std::string("open"));
    const std::string kind = w.value("kind", std::string("inside"));
    std::vector<V3> pts;
    for (const auto& p : w["points"]) pts.push_back({p[0].get<double>(), p[1].get<double>(), p[2].get<double>()});
    const V3 normal{w["normal"][0].get<double>(), w["normal"][1].get<double>(), w["normal"][2].get<double>()};
    if (pts.size() < 3) continue;
    const WinFrame fr = frameOf(pts, normal);
    SimplePolygon ring;
    for (const V3& p : pts) ring.push_back(fr.flat(p));
    const Polygons outline = ccw({ring});
    const CrossSection cs(outline);
    if (!(cs.Area() > 0)) {
      warnings.push_back(name + ": the outline crosses itself");
      continue;
    }
    const double thick = w.value("thick", 1.0), setback = std::max(0.0, w.value("setback", 0.0)), overlap = w.value("overlap", 0.0);
    const bool rebate = w.value("rebate", false);
    const double seatDepth = thick + setback, backDepth = seatDepth + minWall;
    const double reach = rebate ? std::max(reach0, backDepth + 1.5) : reach0;
    const Surface sf = surfaceOf(cast, fr, pts, 2 + overlap, reach);
    // A cutter: points whose nearest outer-skin point lies inside `area` (seen in
    // the window's plane), from `above` over the skin to `below` under it.
    const double h = std::clamp(std::min({seatDepth, rebate ? minWall : reach, state == "recess" ? recess : reach}) / 6, 0.03, 0.1);
    // The window's own skin: the triangles met first looking in along the window,
    // over its outline and round it, near the surface the outline lies on. (Seen
    // from all round, an inner wall seen through an opening counts as outside too;
    // here it never does, and neither does an interior part.)
    std::vector<uint32_t> winIdx;
    {
      std::vector<uint8_t> took(mesh.idx.size() / 3, 0);
      double lo2[2] = {INFINITY, INFINITY}, hi2[2] = {-INFINITY, -INFINITY}, sLow = INFINITY;
      for (const vec2& q : ring) lo2[0] = std::min(lo2[0], q.x), lo2[1] = std::min(lo2[1], q.y), hi2[0] = std::max(hi2[0], q.x), hi2[1] = std::max(hi2[1], q.y);
      for (double v2 : sf.s) sLow = std::min(sLow, v2);
      const double pad = overlap + 3, step = std::max(h, 0.05);
      const int ni = (int)std::ceil((hi2[0] - lo2[0] + 2 * pad) / step), nj = (int)std::ceil((hi2[1] - lo2[1] + 2 * pad) / step);
      std::vector<int32_t> hitFace(size_t(ni) * nj, -1);
      tbb::parallel_for(0, nj, [&](int j) {
        for (int i = 0; i < ni; ++i) {
          const double x = lo2[0] - pad + i * step, y = lo2[1] - pad + j * step, s0 = sLow - 20 - reach;
          const RayCaster::Hit hit = cast.firstHit(fr.at(x, y, s0), fr.w);
          if (hit.face >= 0 && std::fabs(s0 + hit.t - sf(x, y)) < 2.5) hitFace[size_t(j) * ni + i] = hit.face;
        }
      });
      for (int32_t fc : hitFace)
        if (fc >= 0 && !took[fc]) took[fc] = 1, winIdx.insert(winIdx.end(), {mesh.idx[size_t(fc) * 3], mesh.idx[size_t(fc) * 3 + 1], mesh.idx[size_t(fc) * 3 + 2]});
    }
    if (winIdx.empty()) {
      warnings.push_back(name + ": the outline is not on the body");
      continue;
    }
    const Skin skin(mesh.pos, winIdx);
    // The window's own skin: the corners near the surface through its rim (from the
    // outside, no more than a little proud of it; inside, a pane set in its frame).
    // Something standing out in front of the window (a door mirror by its corner, a
    // wiper) is not the window's skin, so its cut does not take it away.
    const auto rimS = rimCurve(fr, pts);
    std::vector<uint8_t> near(skin.pos.size() / 3, 0);
    for (uint32_t v : skin.corners) {
      const V3 p{skin.pos[size_t(v) * 3], skin.pos[size_t(v) * 3 + 1], skin.pos[size_t(v) * 3 + 2]};
      const vec2 q = fr.flat(p);
      const double d = fr.depth(p) - rimS(q.x, q.y);  // + : further in than the rim's surface
      near[v] = d > -params.value("proudOf", 0.8) && d < reach + 4;
    }
    // A cutter: points whose nearest outer-skin point lies in the patch (patch(v) < 0,
    // looked up between a triangle's corners; exact: also inside an outline seen in
    // the window's plane), from `above` over the skin to `below` under it.
    const auto cutter = [&](const std::vector<float>& patch, const Flat* exact, double above, double below) {
      double lo[3] = {INFINITY, INFINITY, INFINITY}, hi[3] = {-INFINITY, -INFINITY, -INFINITY};
      if (exact) {
        // A drawn window: the box round its outline, and the surface there (the skin's
        // corners may all lie far apart on a panel of a few large triangles).
        lo[0] = exact->x0, lo[1] = exact->y0, hi[0] = exact->x0 + exact->nx * exact->g, hi[1] = exact->y0 + exact->ny * exact->g;
        for (int j = 0; j < sf.ny; ++j)
          for (int i = 0; i < sf.nx; ++i) {
            const double x = sf.x0 + i * sf.g, y = sf.y0 + j * sf.g;
            if (x < lo[0] || x > hi[0] || y < lo[1] || y > hi[1]) continue;
            lo[2] = std::min(lo[2], sf.s[size_t(j) * sf.nx + i]), hi[2] = std::max(hi[2], sf.s[size_t(j) * sf.nx + i]);
          }
      } else
        for (uint32_t v : skin.corners)
          if (patch[v] < 2 * h + 0.5) {
            const V3 p{skin.pos[size_t(v) * 3], skin.pos[size_t(v) * 3 + 1], skin.pos[size_t(v) * 3 + 2]};
            const vec2 q = fr.flat(p);
            const double z = fr.depth(p);
            lo[0] = std::min(lo[0], q.x), lo[1] = std::min(lo[1], q.y), lo[2] = std::min(lo[2], z);
            hi[0] = std::max(hi[0], q.x), hi[1] = std::max(hi[1], q.y), hi[2] = std::max(hi[2], z);
          }
      if (!(lo[0] < hi[0])) return Manifold();
      for (int k = 0; k < 2; ++k) lo[k] -= below + above + 1, hi[k] += below + above + 1;
      lo[2] -= above + 2, hi[2] += below + 2;
      return fieldSolid(fr, lo, hi, h, [&](const V3& c, double sd, const std::array<uint32_t, 3>& t, const std::array<double, 3>& b) {
        double in = b[0] * patch[t[0]] + b[1] * patch[t[1]] + b[2] * patch[t[2]];
        if (exact) {
          const vec2 q = fr.flat(c);
          in = std::max(in, std::min((*exact)(q.x, q.y), 1.0));
        }
        return std::max({-sd - below, sd - above, in});
      }, skin, below + above + 4, exact != nullptr);
    };
    // The patch inside an outline drawn on the body (its own skin only): for a
    // drawn window the outline itself decides, exactly.
    const auto inside = [&](const Polygons& area) {
      std::vector<float> patch(near.size(), 1e3f);
      const Flat flat = flatOf(area, h / 2, 2 * h + 0.5);
      for (uint32_t v : skin.corners)
        if (near[v]) patch[v] = -1;  // the window's own skin (near its surface); the outline decides exactly, at every point
      return std::make_pair(patch, flat);
    };
    if (state == "recess") {
      const auto [patch, flat] = inside(outline);
      Manifold m = cutter(patch, &flat, 1.5, recess);
      if (!m.IsEmpty()) subs.push_back(std::move(m)), ++recessed;
      else warnings.push_back(name + ": the outline is not on the body");
      continue;
    }
    // Already open: rays through the middle of the outline meet nothing within reach.
    bool open = false;
    const auto rimAt = rimCurve(fr, pts);
    {
      const CrossSection inner = cs.Offset(-std::min(1.0, std::sqrt(cs.Area()) * 0.05), manifold::JoinType::Round);
      int tried = 0, through = 0;
      double lo[2] = {INFINITY, INFINITY}, hi[2] = {-INFINITY, -INFINITY};
      for (const vec2& q : ring) lo[0] = std::min(lo[0], q.x), lo[1] = std::min(lo[1], q.y), hi[0] = std::max(hi[0], q.x), hi[1] = std::max(hi[1], q.y);
      const Flat in = flatOf(inner.ToPolygons(), 0.1, 0.5);
      for (int a2 = 1; a2 < 20; ++a2)
        for (int b2 = 1; b2 < 20; ++b2) {
          const double x = lo[0] + (hi[0] - lo[0]) * a2 / 20, y = lo[1] + (hi[1] - lo[1]) * b2 / 20;
          if (!(in(x, y) < 0)) continue;
          ++tried;
          // Open where nothing lies on the curve through the rim (within a wall's reach of
          // it): a dashboard behind a curved windscreen is further in than that.
          const double surf = rimAt(x, y), s0 = surf - 5;
          const double t = cast.first(fr.at(x, y, s0), fr.w);
          if (!(s0 + t < surf + 1.0)) ++through;
        }
      // (An outline Find windows grew onto the body round an opening, for glass on the
      // outside, is partly body: a good share open is enough; a drawn window has none.)
      open = tried >= 8 && through >= tried * 0.3;
    }
    // A window the model already has open, with flush or set-in glass: as chosen,
    //   lip:   the glass rests on the opening's own lip from inside; the body stays;
    //   frame: the opening is filled to the body's curve first (a surface fitted
    //          through its rim), then cut as a window drawn on a panel.
    if (open && rebate && openSeat != "frame") {
      ++already;
      continue;
    }
    if (open && !rebate) {
      ++already;
      continue;
    }
    // The outline is the glass's edge; the opening is the outline made smaller by the overlap.
    Polygons hole = outline;
    if (overlap > 0) {
      const CrossSection smaller = cs.Offset(-overlap, manifold::JoinType::Round);
      if (!(smaller.Area() > cs.Area() * 0.1)) {
        warnings.push_back(name + ": the window is too small for a " + std::to_string(overlap).substr(0, 4) + " mm overlap: make the overlap smaller");
        continue;
      }
      hole = smaller.ToPolygons();
      ++outside;
    }
    if (open) {
      // Widen the frame: a plug across the opening, on the curve through its rim, as
      // deep as the seat and the thinnest wall behind it; then rebate and opening as on a panel.
      const auto& curve = rimAt;
      // (A little wider than the traced rim, so it fuses with the lip, which the rim's line only follows.)
      adds.push_back(plug(cs.Offset(0.5, manifold::JoinType::Round).ToPolygons(), fr, curve, h, backDepth));
      subs.push_back(plug(withRelief(cs, relief).ToPolygons(), fr, curve, h, seatDepth, 1.5));
      subs.push_back(plug(hole, fr, curve, h, reach, 1.5));
      ++rebates, ++cut, ++widened;
      continue;
    }
    if (rebate) {
      // The backing: an even layer under the seat, so the wall there is at least
      // the glass's seat depth plus the thinnest wall. Then the seat itself.
      const auto [seatPatch, seatFlat] = inside(cs.ToPolygons());
      Manifold back = cutter(seatPatch, &seatFlat, -0.05, backDepth);
      const auto [pocketPatch, pocketFlat] = inside(withRelief(cs, relief).ToPolygons());
      Manifold r = cutter(pocketPatch, &pocketFlat, 1.5, seatDepth);
      if (!back.IsEmpty()) adds.push_back(std::move(back));
      if (!r.IsEmpty()) subs.push_back(std::move(r)), ++rebates;
    }
    // The opening, its edges square to the surface.
    const auto [holePatch, holeFlat] = inside(hole);
    Manifold m = cutter(holePatch, &holeFlat, 1.5, reach);
    if (m.IsEmpty()) {
      warnings.push_back(name + ": the outline is not on the body");
      continue;
    }
    subs.push_back(std::move(m));
    ++cut;
  }
  // (For looking at: the cutters themselves, as they are, instead of the cut body.)
  if (params.value("debug", std::string()) == "cutters") {
    std::vector<Manifold> all = subs;
    all.insert(all.end(), adds.begin(), adds.end());
    nlohmann::json each = nlohmann::json::array();
    for (const Manifold& m : all) each.push_back({{"volume", m.Volume()}, {"pieces", m.Decompose().size()}, {"tris", m.NumTri()}});
    const Manifold u = all.empty() ? Manifold() : all.size() == 1 ? all[0] : Manifold::BatchBoolean(all, manifold::OpType::Add);
    const MeshGL64 g2 = u.GetMeshGL64();
    Mesh dm;
    for (size_t v = 0; v < g2.NumVert(); ++v)
      for (int k = 0; k < 3; ++k) dm.pos.push_back((float)g2.vertProperties[v * g2.numProp + k]);
    dm.idx.assign(g2.triVerts.begin(), g2.triVerts.end());
    return {std::move(dm), {{"cutters", each}}};
  }
  // Nothing to add or take away (every window already open, glass on the lip): the body as it was.
  if (adds.empty() && subs.empty())
    return {mesh, {{"how", "exact"}, {"cut", cut}, {"alreadyOpen", already}, {"recessed", recessed}, {"rebates", rebates}, {"outside", outside}, {"crumbs", 0}, {"thickened", 0}, {"widened", widened}, {"warnings", warnings}}};
  std::vector<manifold::Box> regions;
  for (const Manifold& c : adds) regions.push_back(c.BoundingBox());
  for (const Manifold& c : subs) regions.push_back(c.BoundingBox());
  // The backings first, then everything taken away at once.
  if (!adds.empty()) {
    adds.insert(adds.begin(), body);
    body = Manifold::BatchBoolean(adds, manifold::OpType::Add);
  }
  if (!subs.empty()) {
    subs.insert(subs.begin(), body);
    body = Manifold::BatchBoolean(subs, manifold::OpType::Subtract);
  }
  if (body.Status() != Manifold::Error::NoError || body.IsEmpty()) return fallback("the exact cut failed");
  int crumbs = 0;
  Mesh m = finishSolid(body, crumbs, regions, &mesh);
  return {std::move(m),
          {{"how", "exact"}, {"cut", cut}, {"alreadyOpen", already}, {"recessed", recessed}, {"rebates", rebates}, {"outside", outside}, {"crumbs", crumbs}, {"thickened", 0}, {"widened", widened}, {"warnings", warnings}}};
}

// ------------------------------------------------------------ LED lights
// A pocket for a real LED behind each headlight and taillight (Anvil 2.0), cut
// exactly once the body is one closed solid:
//   aim:   "ahead" (new lights): a headlight's LED shines straight forward, a
//          taillight's straight back (tilt raises or lowers it); "surface"
//          (lights placed before 2.0): along the body's facing where it was placed;
//   shape: "spot": a round bore the LED's size; "lamp": the lamp's own outline
//          (a window marked as a light in Windows), so the whole lamp glows;
//   mode:  "open": a hole to fill with clear glue or a lens; "window": a skin
//          left on the outside, an even thickness measured square to it;
//   back:  a spot's socket "open" behind, or "closed" with two small holes
//          for the LED's legs, so no light gets into the cabin (the LED goes
//          in from the front). A lamp gets a light box behind it, closed but
//          for a hole the LED pushes into from behind.
// Sockets and boxes are fused to the wall and never reach out of the body.

// A slab inside `poly` (in a frame's plane) from front(x, y) to back(x, y) along w.
static Manifold slab(const Polygons& poly, const WinFrame& fr, double h, const std::function<double(double, double)>& front, const std::function<double(double, double)>& back) {
  Manifold m = Manifold::Extrude(poly, 1.0).RefineToLength(std::max(h * 4, 0.15));
  m = m.Warp([&](vec3& p) {
    // (The back never comes before the front: a slab never turns inside out.)
    const double a = front(p.x, p.y), b = std::max(back(p.x, p.y), a + 0.05);
    p.z = a + p.z * (b - a);
  });
  manifold::mat3x4 T;
  for (int k = 0; k < 3; ++k) T[0][k] = fr.u[k], T[1][k] = fr.v[k], T[2][k] = fr.w[k], T[3][k] = fr.o[k];
  return m.Transform(T);
}

static Polygons circle(double r, double cx = 0, double cy = 0, int n = 48) {
  SimplePolygon c;
  for (int i = 0; i < n; ++i) c.push_back({cx + r * std::cos(2 * 3.141592653589793 * i / n), cy + r * std::sin(2 * 3.141592653589793 * i / n)});
  return {c};
}

StepOut applyLightsExact(const Mesh& mesh, const nlohmann::json& params, const Tape& tape) {
  const auto fallback = [&](const std::string& why) { return StepOut{mesh, {{"fallback", true}, {"why", why}}}; };
  if (!tape.empty()) return fallback("masking tape");
  if (!params.contains("lights") || !params["lights"].is_array()) return fallback("no lights");
  MeshGL64 gl;
  gl.numProp = 3;
  gl.vertProperties.assign(mesh.pos.begin(), mesh.pos.end());
  gl.triVerts.assign(mesh.idx.begin(), mesh.idx.end());
  gl = gl.Merge();  // (it hands back the joined mesh)
  Manifold body(gl);
  if (body.Status() != Manifold::Error::NoError || body.IsEmpty() || !(body.Volume() > 0)) return fallback("the body is not one closed solid");
  const RayCaster cast(mesh.pos, mesh.idx);
  const Bounds bb = boundsOf(mesh.pos);
  const double midX = (bb.min[0] + bb.max[0]) / 2;
  nlohmann::json warnings = nlohmann::json::array();
  std::vector<Manifold> adds, subs, sockets;
  int made = 0, lamps = 0;
  int n = 0;
  for (const auto& L : params["lights"]) {
    ++n;
    const std::string name = "Light " + std::to_string(n);
    const auto num = [&](const char* k, double d) { return L.contains(k) && L[k].is_number() ? L[k].get<double>() : d; };
    const double d = num("d", 3), length = num("length", 5.5), clearance = num("clearance", 0.1), tubeWall = num("tube", 1), skin = num("skin", 0.4), tilt = num("tilt", 0);
    const std::string mode = L.value("mode", std::string("open")), aim = L.value("aim", std::string("surface")), shape = L.value("shape", std::string("spot")), back = L.value("back", std::string("open"));
    if (!(d > 0)) throw StepError("Enter the LED size.");
    const V3 at{L["at"][0].get<double>(), L["at"][1].get<double>(), L["at"][2].get<double>()};
    const V3 normal{L["normal"][0].get<double>(), L["normal"][1].get<double>(), L["normal"][2].get<double>()};
    // Into the body: against the facing, or along the car (the light shines out the other way).
    const V3 into = unit({-normal[0], -normal[1], -normal[2]});
    V3 w = aim == "surface" ? into : V3{at[0] < midX ? 1.0 : -1.0, 0, 0};
    // Straight ahead only where the lamp faces forward or back: a lamp on the side
    // keeps its own facing (along the car its box would reach out of the body).
    if (aim != "surface" && dot(w, into) < 0.5) {
      w = into;
      warnings.push_back(name + " faces sideways: aimed along its own facing.");
    }
    if (tilt != 0) {
      // Plus tilts the beam up: into the body that is downwards.
      const double t = tilt * 3.141592653589793 / 180;
      w = unit({w[0] * std::cos(t), w[1] * std::cos(t), w[2] * std::cos(t) - std::sin(t)});
    }
    WinFrame fr;
    fr.o = at, fr.w = w;
    const V3 axis = std::fabs(w[0]) < 0.9 ? V3{1, 0, 0} : V3{0, 1, 0};
    fr.u = unit(cross(axis, w)), fr.v = cross(w, fr.u);
    // The shape that lights up, in the frame's plane.
    const double r = d / 2 + clearance;
    Polygons hole = circle(r);
    if (shape == "lamp" && L.contains("outline") && L["outline"].is_array() && L["outline"].size() >= 3) {
      SimplePolygon ring;
      for (const auto& p : L["outline"]) ring.push_back(fr.flat({p[0].get<double>(), p[1].get<double>(), p[2].get<double>()}));
      const CrossSection lampCs(ccw({ring}));
      if (lampCs.Area() > 0) hole = lampCs.ToPolygons(), ++lamps;
      else warnings.push_back(name + ": its lamp's outline crosses itself; made a round spot.");
    } else if (shape == "lamp") warnings.push_back(name + ": no lamp outline here (mark the lamp as a light in Windows); made a round spot.");
    const bool lamp = hole.size() && CrossSection(hole).Area() > 3.15 * r * r * 1.2;
    // The body round it, seen along w: the outside, and the wall's inside at the middle.
    std::vector<V3> rim;
    for (const auto& ringP : CrossSection(hole).Offset(tubeWall + 1, manifold::JoinType::Round).ToPolygons())
      for (const vec2& q : ringP) {
        const double t = cast.first(fr.at(q.x, q.y, -20), fr.w);
        if (std::isfinite(t) && t < 25) rim.push_back(fr.at(q.x, q.y, t - 20));
      }
    if (rim.size() < 3) {
      warnings.push_back(name + " is not on the body: place it again.");
      continue;
    }
    const Surface sf = surfaceOf(cast, fr, rim, 1, 6);
    const double s0 = sf(0, 0);
    const double inner = cast.first(fr.at(0, 0, s0 + 0.01), fr.w);
    const bool hollow = std::isfinite(inner) && inner < std::max(4.0, length);
    const double wall = hollow ? inner + 0.01 : 0;
    std::string m2 = mode;
    if (m2 == "window" && !hollow) warnings.push_back(name + ": a thin window needs a hollow body. Made open instead."), m2 = "open";
    if (m2 == "window" && wall <= skin + 0.2) warnings.push_back(name + ": the wall is too thin to leave a window skin. Made open instead."), m2 = "open";
    const double h = 0.1;
    const auto surfAt = [&](double x, double y) { return sf(x, y); };
    // The skin left on the outside, measured square to the surface (deeper along w where it slopes).
    const auto under = [&](double x, double y) {
      const double gx = (sf(x + h, y) - sf(x - h, y)) / (2 * h), gy = (sf(x, y + h) - sf(x, y - h)) / (2 * h);
      // (A slope over 60° is the edge of what was measured, not the panel: capped.)
      return sf(x, y) + skin * std::min(2.0, std::sqrt(1 + gx * gx + gy * gy));
    };
    const double through = s0 + (hollow ? wall + 0.3 : length);
    // The pocket: through the wall (open), or under the skin (window); a blind hole on a solid body.
    if (m2 == "window") subs.push_back(slab(hole, fr, h, under, [&](double, double) { return through; }));
    else subs.push_back(slab(hole, fr, h, [&](double x, double y) { return surfAt(x, y) - 5; }, [&](double, double) { return through; }));
    if (hollow) {
      // The socket (a spot) or light box (a lamp): walls round the pocket, from just
      // under the outside to the LED's length behind the wall.
      const double reachBack = s0 + wall + std::max(1.0, length - wall);
      const CrossSection outer = CrossSection(hole).Offset(tubeWall, manifold::JoinType::Round);
      const Polygons walls = (outer - CrossSection(hole)).ToPolygons();
      Manifold sock = slab(walls, fr, h, [&](double x, double y) { return surfAt(x, y) + 0.3; }, [&](double, double) { return reachBack; });
      // (a spot under a thin window skin: the LED can only go in from behind, so its back
      // stays open whatever was chosen, as the warning says)
      if (!lamp && back == "closed" && m2 == "window") warnings.push_back(name + ": a closed back with a thin window leaves no way to fit the LED; left open.");
      else if (lamp || back == "closed") {
        // The back: a lamp's box closed but for the LED's hole (the LED pushes in from
        // behind); a spot's socket closed but for its two legs (the LED from the front).
        Polygons holes = lamp ? circle(r) : circle(0.45, -std::min(1.27, d * 0.3), 0);
        if (!lamp) holes.push_back(circle(0.45, std::min(1.27, d * 0.3), 0)[0]);
        Manifold plate = slab(outer.ToPolygons(), fr, h, [&](double, double) { return reachBack; }, [&](double, double) { return reachBack + 0.8; });
        plate = plate - slab(holes, fr, h, [&](double, double) { return reachBack - 0.1; }, [&](double, double) { return reachBack + 0.9; });
        sock = sock + plate;
      }
      sockets.push_back(sock);
      adds.push_back(std::move(sock));
    }
    ++made;
  }
  // Sockets running into each other.
  for (size_t i = 0; i < sockets.size(); ++i)
    for (size_t j = i + 1; j < sockets.size(); ++j)
      if ((sockets[i] ^ sockets[j]).Volume() > 0.01) warnings.push_back("Lights " + std::to_string(i + 1) + " and " + std::to_string(j + 1) + ": their sockets run into each other.");
  if (adds.empty() && subs.empty()) return {mesh, {{"how", "exact"}, {"lights", made}, {"lamps", lamps}, {"warnings", warnings}}};
  std::vector<manifold::Box> regions;
  for (const Manifold& c : adds) regions.push_back(c.BoundingBox());
  for (const Manifold& c : subs) regions.push_back(c.BoundingBox());
  // The pockets first, then the sockets (fused to the wall), then the pockets again
  // (a socket's wall never closes its own bore).
  if (!subs.empty()) {
    std::vector<Manifold> all = subs;
    all.insert(all.begin(), body);
    body = Manifold::BatchBoolean(all, manifold::OpType::Subtract);
  }
  if (!adds.empty()) {
    std::vector<Manifold> all = adds;
    all.insert(all.begin(), body);
    body = Manifold::BatchBoolean(all, manifold::OpType::Add);
  }
  if (body.Status() != Manifold::Error::NoError || body.IsEmpty()) return fallback("the exact cut failed");
  int crumbs = 0;
  Mesh out = finishSolid(body, crumbs, regions, &mesh);
  return {std::move(out), {{"how", "exact"}, {"lights", made}, {"lamps", lamps}, {"crumbs", crumbs}, {"warnings", warnings}}};
}

// ------------------------------------------------------------ body posts
// Posts that hold the body on the chassis (Anvil 2.0), joined to the body
// exactly once it is one closed solid. A post's top follows the inside of the
// roof wherever it is, sunk into the wall to a set depth under the outside
// (never closer than `keep`, nor than 40% of the wall), so the contact is full
// and nothing shows through. The flare where it meets the wall follows the
// wall too. Optional gussets: ribs from the post's side up to the wall.

StepOut applyPostsExact(const Mesh& mesh, const nlohmann::json& params, const Tape& tape) {
  const auto fallback = [&](const std::string& why) { return StepOut{mesh, {{"fallback", true}, {"why", why}}}; };
  if (!tape.empty()) return fallback("masking tape");
  const auto& T = params.contains("type") ? params["type"] : nlohmann::json::object();
  const double outer = T.value("outer", 0.0), holeD = T.value("hole", 0.0), depthT = T.value("depth", 0.0), fillet = T.value("fillet", 0.0);
  const std::string kind = T.value("kind", std::string("screw"));
  if (!(outer > 0) || !(holeD >= 0) || holeD >= outer) throw StepError("A post needs a hole smaller than the post.");
  const double base0 = params.value("base", 0.0), length0 = params.value("length", 0.0);
  const double keep = std::max(0.2, params.value("keep", 0.4));
  const int gussets = params.value("gussets", 0);
  MeshGL64 gl;
  gl.numProp = 3;
  gl.vertProperties.assign(mesh.pos.begin(), mesh.pos.end());
  gl.triVerts.assign(mesh.idx.begin(), mesh.idx.end());
  gl = gl.Merge();  // (it hands back the joined mesh)
  Manifold body(gl);
  if (body.Status() != Manifold::Error::NoError || body.IsEmpty() || !(body.Volume() > 0)) return fallback("the body is not one closed solid");
  const RayCaster cast(mesh.pos, mesh.idx);
  double bodyBottom = INFINITY;
  for (size_t i = 2; i < mesh.pos.size(); i += 3) bodyBottom = std::min(bodyBottom, (double)mesh.pos[i]);
  const double R = outer / 2, rh = holeD / 2, f = std::max(0.0, fillet);
  nlohmann::json warnings = nlohmann::json::array();
  std::vector<Manifold> adds, subs, posts;
  int made = 0;
  for (const auto& P : params.value("posts", nlohmann::json::array())) {
    const double px = P.value("x", 0.0), py = P.value("y", 0.0), base = P.contains("base") && P["base"].is_number() ? P["base"].get<double>() : base0;
    const double length = P.contains("length") && P["length"].is_number() ? P["length"].get<double>() : length0;
    char at[64];
    std::snprintf(at, sizeof at, " (at %.1f, %.1f)", px, py);
    // The inside of the roof over (x, y), and how thick the wall is there.
    const auto innerAt = [&](double x, double y, double* wall) -> double {
      const double t = cast.first({px + x, py + y, base}, {0, 0, 1});
      if (!std::isfinite(t)) return NAN;
      const double z = base + t;
      if (wall) {
        const double w = cast.first({px + x, py + y, z + 0.005}, {0, 0, 1});
        *wall = std::isfinite(w) ? std::min(w + 0.005, 3.0) : 0.6;
      }
      return z;
    };
    double wallC = 0;
    const double innerC = innerAt(0, 0, &wallC);
    if (!std::isfinite(innerC)) {
      warnings.push_back(std::string("No body above this post") + at);
      continue;
    }
    // Where (x, y) finds no roof (past the edge of a window), the middle's height.
    const auto inner = [&](double x, double y) { const double z = innerAt(x, y, nullptr); return std::isfinite(z) ? z : innerC; };
    const auto top = [&](double x, double y) {
      double w = 0;
      const double z = innerAt(x, y, &w);
      if (!std::isfinite(z)) return innerC + wallC - std::max(keep, 0.4 * wallC);
      return z + w - std::max(keep, 0.4 * w);  // sunk into the wall, never closer to the outside than keep (or 40% of it)
    };
    const double topC = top(0, 0);
    const double autoLen = topC - base;
    if (autoLen < outer * 0.5) warnings.push_back(std::string("Very short: the body is almost on the chassis here") + at);
    const bool fixed = length > 0;
    if (fixed && length < autoLen) {
      char t[96];
      std::snprintf(t, sizeof t, "Fixed length is %.1f mm too short to reach the chassis", autoLen - length);
      warnings.push_back(t + std::string(at));
    }
    const double zb = fixed ? topC - std::max(length, 1.0) : base;
    if ((topC - zb) / outer > 8) warnings.push_back(std::string("Long and thin: it may snap; give it gussets or a thicker post type") + at);
    WinFrame fr;
    fr.o = {px, py, 0}, fr.u = {1, 0, 0}, fr.v = {0, 1, 0}, fr.w = {0, 0, 1};
    const double h = 0.15;
    // Plain shapes first: the column; where it meets the roof (at the lowest point of
    // the roof's inside under the flare) a flare out to R + f and a collar of that
    // width; gussets. Then all of it trimmed under one surface that follows the roof
    // inside the wall: a surface over a flat base cannot fold.
    double innerLow = innerC, topHigh = topC;
    for (int k = 0; k < 24; ++k) {
      const double a = 2 * 3.141592653589793 * k / 24;
      for (double rr : {R * 0.5, R, R + f}) {
        innerLow = std::min(innerLow, inner(rr * std::cos(a), rr * std::sin(a)));
        topHigh = std::max(topHigh, top(rr * std::cos(a), rr * std::sin(a)));
      }
    }
    const double zHigh = topHigh + 1;
    const auto flat = [](double z) { return [z](double, double) { return z; }; };
    Manifold post = slab(circle(R), fr, h, flat(zb), flat(zHigh));
    if (f > 0) {
      Manifold cone = Manifold::Extrude(circle(R), f, 0, 0, vec2((R + f) / R));
      manifold::mat3x4 Tm;
      for (int k = 0; k < 3; ++k) Tm[0][k] = fr.u[k], Tm[1][k] = fr.v[k], Tm[2][k] = fr.w[k], Tm[3][k] = fr.o[k];
      Tm[3][2] += innerLow - f;
      post = post + cone.Transform(Tm) + slab(circle(R + f), fr, h, flat(innerLow), flat(zHigh));
    }
    if (gussets > 0) {
      const double t = std::max(0.8, R * 0.4), len = std::max(2 * R, 3.0), drop = std::min(4.0, (topC - zb) * 0.4);
      for (int g = 0; g < gussets; ++g) {
        const double a = 3.141592653589793 * 2 * g / gussets + (gussets == 2 ? 3.141592653589793 / 2 : 0), c = std::cos(a), sn = std::sin(a);
        SimplePolygon rib;
        for (const auto& q : {vec2{R * 0.5, -t / 2}, vec2{R + len, -t / 2}, vec2{R + len, t / 2}, vec2{R * 0.5, t / 2}}) rib.push_back({q.x * c - q.y * sn, q.x * sn + q.y * c});
        post = post + slab({rib}, fr, h, flat(innerLow - drop), flat(zHigh));
      }
    }
    // Trimmed: under the roof's own surface sunk into the wall (keep under the outside).
    const double reachOut = R + std::max(f, gussets > 0 ? std::max(2 * R, 3.0) : 0.0) + 0.5;
    post = post ^ slab(circle(reachOut), fr, h, flat(zb - 1), top);
    // The hole: a screw hole from the bottom, or a deep socket closed 0.8 mm under the top.
    if (rh > 0) {
      const double holeFrom = fixed ? std::max(zb, base) : zb;
      const double depth = kind == "socket" || !(depthT > 0) ? std::max(0.0, topC - zb - 0.8) : std::min(depthT + std::max(0.0, holeFrom - zb), topC - zb - 0.6);
      if (depth > 0) subs.push_back(slab(circle(rh), fr, h, [&](double, double) { return zb - 1; }, [&](double, double) { return zb + depth; }));
      if (zb + depth > innerC) warnings.push_back(std::string("The hole reaches into the body's wall") + at);
    }
    // A fixed-length post's cut mark: a shallow groove at the chassis.
    if (fixed && P.value("cutMark", true) && base > zb + 0.3 && base < innerC - 0.3) {
      const double g = std::min(0.15, R * 0.1);
      subs.push_back(slab((CrossSection(circle(R + 1)) - CrossSection(circle(R - g))).ToPolygons(), fr, h, [&](double, double) { return base - g; }, [&](double, double) { return base + g; }));
    }
    posts.push_back(post);
    adds.push_back(std::move(post));
    ++made;
  }
  for (size_t i = 0; i < posts.size(); ++i)
    for (size_t j = i + 1; j < posts.size(); ++j)
      if ((posts[i] ^ posts[j]).Volume() > 0.01) warnings.push_back("Posts " + std::to_string(i + 1) + " and " + std::to_string(j + 1) + " run into each other.");
  if ((outer - holeD) / 2 < 0.8) {
    char t[96];
    std::snprintf(t, sizeof t, "The post wall round the hole is only %.2f mm", (outer - holeD) / 2);
    warnings.push_back(t);
  }
  if (adds.empty()) return {mesh, {{"how", "exact"}, {"made", 0}, {"bodyBottom", bodyBottom}, {"warnings", warnings}}};
  if (params.value("debug", std::string()) == "pieces") {
    const Manifold u = adds.size() == 1 ? adds[0] : Manifold::BatchBoolean(adds, manifold::OpType::Add);
    int c0 = 0;
    return {finishSolid(u, c0, {}), {{"debug", true}}};
  }
  std::vector<manifold::Box> regions;
  for (const Manifold& c : adds) regions.push_back(c.BoundingBox());
  for (const Manifold& c : subs) regions.push_back(c.BoundingBox());
  adds.insert(adds.begin(), body);
  body = Manifold::BatchBoolean(adds, manifold::OpType::Add);
  if (!subs.empty()) {
    subs.insert(subs.begin(), body);
    body = Manifold::BatchBoolean(subs, manifold::OpType::Subtract);
  }
  if (body.Status() != Manifold::Error::NoError || body.IsEmpty()) return fallback("the exact join failed");
  int crumbs = 0;
  Mesh out = finishSolid(body, crumbs, regions, &mesh);
  return {std::move(out), {{"how", "exact"}, {"made", made}, {"bodyBottom", bodyBottom}, {"crumbs", crumbs}, {"warnings", warnings}}};
}

// ------------------------------------------------------------ tabs
// Screw tabs, clip tabs and AFX mounts (Anvil 2.0): their shapes come from the
// page (src/geometry/mounts.ts), the outer side reaching well into the side
// wall. Here each is trimmed under the outside, along the real side wall seen
// from outside (never closer than keep, nor than 40% of the wall), and joined.

StepOut applyMountsExact(const Mesh& mesh, const nlohmann::json& params, const Tape& tape) {
  const auto fallback = [&](const std::string& why) { return StepOut{mesh, {{"fallback", true}, {"why", why}}}; };
  if (!tape.empty()) return fallback("masking tape");
  MeshGL64 gl;
  gl.numProp = 3;
  gl.vertProperties.assign(mesh.pos.begin(), mesh.pos.end());
  gl.triVerts.assign(mesh.idx.begin(), mesh.idx.end());
  gl = gl.Merge();  // (it hands back the joined mesh)
  Manifold body(gl);
  if (body.Status() != Manifold::Error::NoError || body.IsEmpty() || !(body.Volume() > 0)) return fallback("the body is not one closed solid");
  const RayCaster cast(mesh.pos, mesh.idx);
  const double keep = std::max(0.2, params.value("keep", 0.4));
  nlohmann::json warnings = nlohmann::json::array();
  std::vector<Manifold> adds;
  int made = 0, n = 0;
  for (const auto& P : params.value("pieces", nlohmann::json::array())) {
    ++n;
    MeshGL64 pg;
    pg.numProp = 3;
    for (const auto& v : P["positions"]) pg.vertProperties.push_back(v.get<double>());
    for (const auto& v : P["indices"]) pg.triVerts.push_back(v.get<uint32_t>());
    pg = pg.Merge();  // (it hands back the joined mesh)
    Manifold piece(pg);
    if (piece.Status() != Manifold::Error::NoError || piece.IsEmpty()) {
      warnings.push_back("Tab " + std::to_string(n) + " could not be made.");
      continue;
    }
    if (piece.Volume() < 0) {
      for (size_t t = 0; t < pg.triVerts.size(); t += 3) std::swap(pg.triVerts[t + 1], pg.triVerts[t + 2]);
      piece = Manifold(pg);
    }
    // The side wall seen from outside: looking in towards the centre line.
    const double side = P.value("side", 1.0) > 0 ? 1.0 : -1.0;
    const manifold::Box b = piece.BoundingBox();
    WinFrame fr;
    // (from just outside the widest point of the body: a body wider than 160 mm would
    // otherwise be looked at from inside itself)
    double yMost = 0;
    for (size_t v = 0; v < mesh.vertexCount(); ++v) yMost = std::max(yMost, double(std::fabs(mesh.pos[v * 3 + 1])));
    fr.o = {b.min.x, side * std::max(80.0, yMost + 5), b.min.z};
    fr.w = {0, -side, 0}, fr.u = {1, 0, 0}, fr.v = cross(fr.w, fr.u);
    const auto under = [&](double x, double y) {
      // (x, y): along the car and up (y runs with v, which points up or down with the side).
      const V3 p = fr.at(x, y, 0);
      const double t = cast.first(p, fr.w);
      if (!std::isfinite(t)) return 200.0;  // no wall here: nothing of the tab stays
      const double w = cast.first(fr.at(x, y, t + 0.005), fr.w);
      const double wall = std::isfinite(w) ? std::min(w + 0.005, 3.0) : 0.6;
      return t + std::max(keep, 0.4 * wall);
    };
    SimplePolygon rect;
    const double x0 = -0.5, x1 = b.max.x - b.min.x + 0.5;
    const double y0 = fr.v[2] > 0 ? -0.5 : -(b.max.z - b.min.z) - 0.5, y1 = fr.v[2] > 0 ? b.max.z - b.min.z + 0.5 : 0.5;
    rect = {{x0, y0}, {x1, y0}, {x1, y1}, {x0, y1}};
    const Manifold allowed = slab({rect}, fr, 0.15, under, [](double, double) { return 200.0; });
    Manifold trimmed = piece ^ allowed;
    if (trimmed.IsEmpty() || trimmed.Volume() < piece.Volume() * 0.2) {
      warnings.push_back("Tab " + std::to_string(n) + ": hardly any of it fits under the outside here.");
      if (trimmed.IsEmpty()) continue;
    }
    adds.push_back(std::move(trimmed));
    ++made;
  }
  if (adds.empty()) return {mesh, {{"how", "exact"}, {"made", 0}, {"warnings", warnings}}};
  std::vector<manifold::Box> regions;
  for (const Manifold& c : adds) regions.push_back(c.BoundingBox());
  adds.insert(adds.begin(), body);
  body = Manifold::BatchBoolean(adds, manifold::OpType::Add);
  if (body.Status() != Manifold::Error::NoError || body.IsEmpty()) return fallback("the exact join failed");
  int crumbs = 0;
  Mesh out = finishSolid(body, crumbs, regions, &mesh);
  return {std::move(out), {{"how", "exact"}, {"made", made}, {"crumbs", crumbs}, {"warnings", warnings}}};
}

// ------------------------------------------------------------ clear parts
// Printed glass for every window and light (Anvil 2.0), made from the same
// surfaces that cut its opening (the window's own skin and its distance field
// for a window drawn on a panel; the curve through the rim for an opening the
// model already has), a fit clearance smaller all round, so each part fits its
// cut by construction:
//   inside: a plug that fills the opening, face level with the outside, and a
//           lip behind the wall so it cannot be pushed through;
//   flush:  a pane in the rebate, face level with the body (or set back);
//   top:    a pane on the body over the opening, standing proud;
//   setin:  the flush pane with a plug that fills the opening below it.
// Returns each part on the car, and its window's frame (to lay it out to print).

// An opening the model came with: rays through the outline (shrunk a little) meet
// nothing near the curve through its rim, at 30% of a grid of points or more.
static bool openAlready(const RayCaster& cast, const WinFrame& fr, const SimplePolygon& ring, const CrossSection& cs, const std::function<double(double, double)>& rimAt) {
  double lo[2] = {INFINITY, INFINITY}, hi[2] = {-INFINITY, -INFINITY};
  for (const vec2& q : ring) lo[0] = std::min(lo[0], q.x), lo[1] = std::min(lo[1], q.y), hi[0] = std::max(hi[0], q.x), hi[1] = std::max(hi[1], q.y);
  const Flat in = flatOf(cs.Offset(-std::min(1.0, std::sqrt(cs.Area()) * 0.05), manifold::JoinType::Round).ToPolygons(), 0.1, 0.5);
  int tried = 0, through = 0;
  for (int a = 1; a < 20; ++a)
    for (int b = 1; b < 20; ++b) {
      const double x = lo[0] + (hi[0] - lo[0]) * a / 20, y = lo[1] + (hi[1] - lo[1]) * b / 20;
      if (!(in(x, y) < 0)) continue;
      ++tried;
      const double surf = rimAt(x, y), s0 = surf - 5;
      const double t = cast.first(fr.at(x, y, s0), fr.w);
      if (!(s0 + t < surf + 1.0)) ++through;
    }
  return tried >= 8 && through >= tried * 0.3;
}

QueryOut clearParts(const Mesh& mesh, const nlohmann::json& params) {
  const RayCaster cast(mesh.pos, mesh.idx);
  {
    static std::once_flag once;
    std::call_once(once, [] { openvdb::initialize(); });
  }
  const auto num = [&](const char* k, double d) { return params.contains(k) && params[k].is_number() ? params[k].get<double>() : d; };
  const double clr = num("clearance", 0.1), lipT = num("lip", 0.6), lipW = num("lipWidth", 0.8), minPrint = num("minThick", 0.4);
  const std::string openSeat = params.value("openSeat", std::string("lip"));
  nlohmann::json parts = nlohmann::json::array(), warnings = nlohmann::json::array();
  std::vector<float> allPos;
  std::vector<uint32_t> allIdx;
  // The body as the window step cuts it: every part is trimmed to it, so no part can
  // run into the body anywhere, whatever the curve does.
  Manifold cutBody;
  bool trim = false;
  {
    const StepOut cut = applyWindowsExact(mesh, params, {});
    if (!cut.info.value("fallback", false)) {
      MeshGL64 gl;
      gl.numProp = 3;
      gl.vertProperties.assign(cut.mesh.pos.begin(), cut.mesh.pos.end());
      gl.triVerts.assign(cut.mesh.idx.begin(), cut.mesh.idx.end());
      gl = gl.Merge();  // (it hands back the joined mesh)
      cutBody = Manifold(gl);
      trim = cutBody.Status() == Manifold::Error::NoError && !cutBody.IsEmpty();
    }
  }
  int trimmed = 0;
  for (const auto& w : params.value("outlines", nlohmann::json::array())) {
    const std::string name = w.value("name", std::string("Window"));
    const std::string kind = w.value("kind", std::string("inside"));
    std::vector<V3> pts;
    for (const auto& p : w["points"]) pts.push_back({p[0].get<double>(), p[1].get<double>(), p[2].get<double>()});
    if (pts.size() < 3) continue;
    const V3 normal{w["normal"][0].get<double>(), w["normal"][1].get<double>(), w["normal"][2].get<double>()};
    const WinFrame fr = frameOf(pts, normal);
    SimplePolygon ring;
    for (const V3& p : pts) ring.push_back(fr.flat(p));
    const CrossSection cs(ccw({ring}));
    if (!(cs.Area() > 0)) {
      warnings.push_back(name + ": the outline crosses itself, so it has no clear part");
      continue;
    }
    const double thick = w.value("thick", 1.0), setback = std::max(0.0, w.value("setback", 0.0)), overlap = w.value("overlap", 0.0);
    const double h = std::clamp(std::min(thick, lipT) / 6, 0.03, 0.1);
    const auto rimAt = rimCurve(fr, pts);
    // Open already (an opening the model came with): rays through the outline meet nothing near the rim's curve.
    const bool open = openAlready(cast, fr, ring, cs, rimAt);
    // The wall where the window is: the outline's own middle, or round it for an opening.
    double wall = 0;
    {
      std::vector<double> ws;
      for (const V3& p : pts) {
        const V3 q{p[0] - fr.w[0] * 0.5, p[1] - fr.w[1] * 0.5, p[2] - fr.w[2] * 0.5};
        const double t = cast.first(q, fr.w);
        if (!std::isfinite(t) || t > 1.5) continue;
        const double t2 = cast.first({q[0] + fr.w[0] * (t + 0.01), q[1] + fr.w[1] * (t + 0.01), q[2] + fr.w[2] * (t + 0.01)}, fr.w);
        if (std::isfinite(t2) && t2 < 4) ws.push_back(t2 + 0.01);
      }
      std::sort(ws.begin(), ws.end());
      wall = ws.empty() ? 1.0 : ws[ws.size() / 2];
    }
    // The surface the glass follows: the body's own outside where there is one (the
    // first surface looking in, near the curve through the outline), and across an
    // opening the curve through its rim.
    const auto surfAt = [&](double x, double y) {
      const double c = rimAt(x, y), s0 = c - 6;
      const double t = cast.first(fr.at(x, y, s0), fr.w);
      return std::isfinite(t) && std::fabs(s0 + t - c) < 2.5 ? s0 + t : c;
    };
    const auto deeper = [&](double by) { return [&, by](double x, double y) { return surfAt(x, y) + by; }; };
    // The wall's inside: the next surface past the outside, where there is wall; across
    // an opening, a curve fitted through the inside of the wall round its rim.
    std::vector<V3> insidePts;
    for (const V3& p : pts) {
      const vec2 q = fr.flat(p);
      const double o0 = surfAt(q.x, q.y);
      const double t = cast.first(fr.at(q.x, q.y, o0 + 0.01), fr.w);
      if (std::isfinite(t) && t < 4) insidePts.push_back(fr.at(q.x, q.y, o0 + 0.01 + t));
    }
    const auto backCurve = insidePts.size() >= 6 ? rimCurve(fr, insidePts) : std::function<double(double, double)>([&](double x, double y) { return rimAt(x, y) + wall; });
    const auto insideAt = [&](double x, double y) {
      const double o0 = surfAt(x, y), c = rimAt(x, y);
      if (std::fabs(o0 - c) > 1e-9 || true) {
        const double t = cast.first(fr.at(x, y, o0 + 0.01), fr.w);
        if (std::isfinite(t) && t < 4 && std::fabs(o0 - c) < 2.5) return o0 + 0.01 + t;
      }
      return backCurve(x, y);
    };
    const auto behind = [&](double by) { return [&, by](double x, double y) { return std::max(insideAt(x, y), backCurve(x, y)) + by; }; };
    const auto onCurve = [&](double by) { return [&, by](double x, double y) { return rimAt(x, y) + by; }; };
    // The hole (the opening as cut) and the outline, each the clearance smaller.
    const CrossSection hole = overlap > 0 ? cs.Offset(-overlap, manifold::JoinType::Round) : cs;
    const Polygons holeIn = hole.Offset(-clr, manifold::JoinType::Round).ToPolygons(), paneIn = cs.Offset(-clr, manifold::JoinType::Round).ToPolygons();
    const Polygons lipPoly = hole.Offset(lipW, manifold::JoinType::Round).ToPolygons();
    Manifold part;
    if (open && kind != "top" && !(kind != "inside" && openSeat == "frame")) {
      // An opening the model came with, glass inside or on the lip: a pane glued on just
      // behind the wall, over the opening and the overlap round it (it rests on the lip).
      part = plug(cs.ToPolygons(), fr, behind(clr), h, kind == "inside" ? lipT : thick);
      if (kind != "inside") warnings.push_back(name + ": glass on the lip: a pane glued on behind the opening, resting on its lip");
    } else if (kind == "inside") {
      // A plug that fills the opening, its face the outside; a lip behind the wall.
      part = plug(holeIn, fr, surfAt, h, wall) + plug(lipPoly, fr, behind(clr), h, lipT);
    } else if (kind == "top") {
      // On the body over the opening: its underside the outside, standing proud by its thickness.
      part = plug(cs.ToPolygons(), fr, deeper(-thick - clr), h, thick);
    } else {
      // flush / setin: the pane in the rebate (face set back as set); set in adds a plug in the opening.
      // (Round an opening the model came with, widened: on the curve the frame was cut to.)
      const auto at = [&](double by) { return open ? std::function<double(double, double)>(onCurve(by)) : std::function<double(double, double)>(deeper(by)); };
      part = plug(paneIn, fr, at(setback), h, thick);
      if (kind == "setin") part = part + plug(holeIn, fr, at(setback + thick - 0.05), h, std::max(0.1, wall - setback - thick + 0.05));
    }
    if (part.IsEmpty() || part.Status() != Manifold::Error::NoError) {
      warnings.push_back(name + ": no clear part could be made");
      continue;
    }
    if (trim) {
      const double v0 = part.Volume();
      const Manifold t = part - cutBody;
      if (!t.IsEmpty() && t.Status() == Manifold::Error::NoError) {
        if (v0 - t.Volume() > 1e-3) ++trimmed;
        part = t;
      }
    }
    if (std::min(thick, kind == "inside" ? std::min(wall, lipT) : thick) < minPrint) warnings.push_back(name + ": its part is thinner than " + std::to_string(minPrint).substr(0, 4) + " mm in places: hard to print");
    int c0 = 0;
    const Mesh m = finishSolid(part, c0, {});
    const size_t base = allPos.size() / 3;
    allPos.insert(allPos.end(), m.pos.begin(), m.pos.end());
    for (uint32_t i : m.idx) allIdx.push_back(uint32_t(base + i));
    parts.push_back({{"name", name}, {"kind", kind}, {"open", open}, {"verts", m.pos.size() / 3}, {"tris", m.idx.size() / 3},
                     {"frame", {{"o", fr.o}, {"u", fr.u}, {"v", fr.v}, {"w", fr.w}}}});
  }
  QueryOut r;
  r.value = {{"parts", parts}, {"warnings", warnings}, {"trimmed", trimmed}, {"fitted", trim}};
  r.buffers.push_back(bufferOf(allPos));
  r.buffers.push_back(bufferOf(allIdx));
  return r;
}

// ------------------------------------------------------------ glazing buck
// The body seen from above on the buck's grid (Anvil 2.0), on every core: for each
// cell the highest point of the body straight below, or -inf where a ray meets
// nothing. Across each opening the model came with (a window drawn round it), the
// glass's own curve through its rim is laid in, as high as the glass is there, so
// the buck follows the glass (the same curve the clear parts follow), not a film
// stretched flat, and does not drop into an interior seen through the opening.
QueryOut buckHeights(const Mesh& mesh, const nlohmann::json& params) {
  const RayCaster cast(mesh.pos, mesh.idx);
  const auto& g = params.at("grid");
  const double x0 = g.at("x0").get<double>(), y0 = g.at("y0").get<double>(), cell = g.at("cell").get<double>(), top = g.at("top").get<double>();
  const int nx = g.at("nx").get<int>(), ny = g.at("ny").get<int>();
  // inside: the inside of the wall instead (the next surface down, within 4 mm; else
  // the outside less the wall), so the buck follows the real wall, thick or thin.
  const bool insideWall = params.value("inside", false);
  const double wall = params.value("wall", 1.0);
  std::vector<float> H(size_t(nx) * ny, -INFINITY);
  std::atomic<int> measured{0};
  tbb::parallel_for(0, nx, [&](int i) {
    int m = 0;
    for (int j = 0; j < ny; ++j) {
      const double t = cast.first({x0 + i * cell, y0 + j * cell, top}, {0, 0, -1});
      if (!std::isfinite(t)) continue;
      double h = top - t;
      if (insideWall) {
        const double t2 = cast.first({x0 + i * cell, y0 + j * cell, h - 1e-3}, {0, 0, -1});
        if (std::isfinite(t2) && t2 < 4) h -= t2 + 1e-3, ++m;
        else h -= wall;
      }
      H[size_t(i) * ny + j] = float(h);
    }
    measured += m;
  });
  // The glass across the openings the model came with.
  std::vector<float> G(H.size(), -INFINITY);
  nlohmann::json spanned = nlohmann::json::array();
  for (const auto& w : params.value("outlines", nlohmann::json::array())) {
    if (w.value("state", std::string("open")) != "open") continue;
    std::vector<V3> pts;
    for (const auto& p : w["points"]) pts.push_back({p[0].get<double>(), p[1].get<double>(), p[2].get<double>()});
    if (pts.size() < 3) continue;
    const V3 normal{w["normal"][0].get<double>(), w["normal"][1].get<double>(), w["normal"][2].get<double>()};
    const WinFrame fr = frameOf(pts, normal);
    SimplePolygon ring;
    for (const V3& p : pts) ring.push_back(fr.flat(p));
    const CrossSection cs(ccw({ring}));
    if (!(cs.Area() > 0)) continue;
    const auto rimAt = rimCurve(fr, pts);
    if (!openAlready(cast, fr, ring, cs, rimAt)) continue;
    const Flat in = flatOf(cs.ToPolygons(), 0.05, 0.5);
    double lo[2] = {INFINITY, INFINITY}, hi[2] = {-INFINITY, -INFINITY};
    for (const vec2& q : ring) lo[0] = std::min(lo[0], q.x), lo[1] = std::min(lo[1], q.y), hi[0] = std::max(hi[0], q.x), hi[1] = std::max(hi[1], q.y);
    const double st = cell / 3;
    int cells = 0;
    for (double x = lo[0]; x <= hi[0]; x += st)
      for (double y = lo[1]; y <= hi[1]; y += st) {
        if (!(in(x, y) <= 0)) continue;
        V3 p = fr.at(x, y, rimAt(x, y));
        if (insideWall) p[2] -= wall;  // (the glass carried on as the inside of the wall)
        const int i = int(std::lround((p[0] - x0) / cell)), j = int(std::lround((p[1] - y0) / cell));
        if (i < 0 || j < 0 || i >= nx || j >= ny) continue;
        float& c = G[size_t(i) * ny + j];
        if (!(c > -INFINITY)) ++cells;
        c = std::max(c, float(p[2]));
      }
    spanned.push_back({{"name", w.value("name", std::string("Window"))}, {"cells", cells}});
  }
  // Only where the ray from above falls through the opening, or meets something well
  // inside (an interior seen through it): the opening's own lip, just under the glass,
  // stays, so the buck (and the sheet formed on it) passes under the lip.
  const double deep = params.value("deep", 3.0);
  int raised = 0;
  std::vector<uint8_t> glass(H.size(), 0);
  for (size_t q = 0; q < H.size(); ++q)
    if (G[q] > -INFINITY && (!(H[q] > -INFINITY) || H[q] < G[q] - deep)) H[q] = G[q], glass[q] = 1, ++raised;
  QueryOut r;
  r.value = {{"spanned", spanned}, {"raised", raised}, {"inside", insideWall}, {"measured", measured.load()}};
  r.buffers.push_back(bufferOf(H));
  // The faces on the inside of the wall: looking out from the face, most rays meet the
  // body again (the cabin), where from the outside they leave into the open air.
  if (insideWall) {
    std::vector<uint8_t> inner(mesh.faceCount(), 0);
    tbb::parallel_for(size_t(0), mesh.faceCount(), [&](size_t f) {
      const float *A = &mesh.pos[size_t(mesh.idx[f * 3]) * 3], *B = &mesh.pos[size_t(mesh.idx[f * 3 + 1]) * 3], *C = &mesh.pos[size_t(mesh.idx[f * 3 + 2]) * 3];
      const V3 e1{double(B[0]) - A[0], double(B[1]) - A[1], double(B[2]) - A[2]}, e2{double(C[0]) - A[0], double(C[1]) - A[1], double(C[2]) - A[2]};
      V3 n{e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]};
      const double L = std::sqrt(n[0] * n[0] + n[1] * n[1] + n[2] * n[2]);
      if (!(L > 0)) return;
      for (double& x : n) x /= L;
      const V3 c{(A[0] + B[0] + C[0]) / 3.0 + n[0] * 1e-3, (A[1] + B[1] + C[1]) / 3.0 + n[1] * 1e-3, (A[2] + B[2] + C[2]) / 3.0 + n[2] * 1e-3};
      // Three directions round the facing.
      const V3 t = std::fabs(n[2]) < 0.9 ? V3{0, 0, 1} : V3{1, 0, 0};
      V3 a{n[1] * t[2] - n[2] * t[1], n[2] * t[0] - n[0] * t[2], n[0] * t[1] - n[1] * t[0]};
      const double La = std::sqrt(a[0] * a[0] + a[1] * a[1] + a[2] * a[2]);
      for (double& x : a) x /= La;
      int hits = 0;
      for (int k = 0; k < 3; ++k) {
        const double ang = k * 2.0943951;
        const V3 d{n[0] * 0.8 + 0.6 * a[0] * std::cos(ang), n[1] * 0.8 + 0.6 * a[1] * std::cos(ang), n[2] * 0.8 + 0.6 * a[2] * std::cos(ang)};
        if (std::isfinite(cast.first(c, d))) ++hits;
      }
      if (std::isfinite(cast.first(c, n))) ++hits;
      inner[f] = hits >= 3;
    });
    r.buffers.push_back(bufferOf(inner));
    r.buffers.push_back(bufferOf(glass));
  }
  return r;
}


// ------------------------------------------------------------ details (Anvil 2.0)
//
// Text, Detail stamps and Panel lines as exact solids. Anvil 1 split the
// body's triangles under a letter and moved them, so the edges followed the
// triangles and a cut letter on a hollow body moved the outside into the wall.
// Here each letter (or stamp shape) is a solid that follows the body's real
// surface, an even depth from it, joined to the body or cut out of it; its
// edges are the outline itself, square to the surface, sharp, chamfered or
// rounded. A cut letter gets an even backing on the inside first, so the wall
// behind it stays at least minWall. A panel line is cut as a clean V or U
// groove of a set width and depth along the groove the model has. A body
// that is not one closed solid is handed back (info.fallback): the page then
// does it the Anvil 1 way.

namespace {

// A solid from a dense field over a box in a frame (inside where < 0).
Manifold gridSolid(const std::vector<float>& val, int nx, int ny, int nz, const WinFrame& fr, const double lo[3], double h, float outside) {
  auto grid = openvdb::FloatGrid::create(outside);
  {
    auto acc = grid->getAccessor();
    for (int k = 0; k < nz; ++k)
      for (int j = 0; j < ny; ++j)
        for (int i = 0; i < nx; ++i) {
          const float v = val[(size_t(k) * ny + j) * nx + i];
          if (v < outside) acc.setValue(openvdb::Coord(i, j, k), v);
        }
  }
  const V3 o = fr.at(lo[0], lo[1], lo[2]);
  openvdb::math::Mat4d M = openvdb::math::Mat4d::identity();
  for (int k = 0; k < 3; ++k) M(0, k) = fr.u[k] * h, M(1, k) = fr.v[k] * h, M(2, k) = fr.w[k] * h, M(3, k) = o[k];
  grid->setTransform(openvdb::math::Transform::createLinearTransform(M));
  std::vector<openvdb::Vec3s> pts;
  std::vector<openvdb::Vec3I> tris;
  std::vector<openvdb::Vec4I> quads;
  openvdb::tools::volumeToMesh(*grid, pts, tris, quads, 0.0, 0.0);
  if (pts.empty()) return Manifold();
  MeshGL64 gl;
  gl.numProp = 3;
  for (const auto& q : pts) gl.vertProperties.insert(gl.vertProperties.end(), {q.x(), q.y(), q.z()});
  for (const auto& q : quads) gl.triVerts.insert(gl.triVerts.end(), {q[0], q[1], q[2], q[0], q[2], q[3]});
  for (const auto& t : tris) gl.triVerts.insert(gl.triVerts.end(), {t[0], t[1], t[2]});
  gl = gl.Merge();  // (it hands back the joined mesh)
  Manifold m(gl);
  if (m.Status() != Manifold::Error::NoError) return Manifold();
  if (m.Volume() < 0) {
    for (size_t t = 0; t < gl.triVerts.size(); t += 3) std::swap(gl.triVerts[t + 1], gl.triVerts[t + 2]);
    m = Manifold(gl);
  }
  return m;
}

// How far in from its outline a letter's side lies at height t (raised, from
// the surface up) for an edge of size c: sharp (none), chamfer (45°) or round.
double insetAt(const std::string& edge, double c, double depth, double t) {
  if (edge == "sharp" || !(c > 0)) return 0;
  const double from = depth - c;
  if (t <= from) return 0;
  const double e = std::min(t - from, c);
  return edge == "round" ? c - std::sqrt(std::max(0.0, c * c - e * e)) : e;
}

Manifold bodySolid(const Mesh& mesh) {
  MeshGL64 gl;
  gl.numProp = 3;
  gl.vertProperties.assign(mesh.pos.begin(), mesh.pos.end());
  gl.triVerts.assign(mesh.idx.begin(), mesh.idx.end());
  gl = gl.Merge();  // (it hands back the joined mesh)
  Manifold body(gl);
  if (body.Status() != Manifold::Error::NoError || body.IsEmpty() || !(body.Volume() > 0)) return Manifold();
  return body;
}

}  // namespace

StepOut applyTextExact(const Mesh& mesh, const nlohmann::json& params, const Tape& tape) {
  const auto fallback = [&](const std::string& why) { return StepOut{mesh, {{"fallback", true}, {"why", why}}}; };
  if (!tape.empty()) return fallback("masking tape");
  if (!params.contains("texts") || !params["texts"].is_array()) return fallback("no texts");
  Manifold body = bodySolid(mesh);
  if (body.IsEmpty()) return fallback("the body is not one closed solid");
  {
    static std::once_flag once;
    std::call_once(once, [] { openvdb::initialize(); });
  }
  const double minWall = params.value("minWall", 0.5);
  // ("edges": Anvil 1 already has "edge", a number: how fine along the outline.)
  const std::string edge = params.contains("edges") && params["edges"].is_string() ? params["edges"].get<std::string>() : std::string("sharp");
  const double edgeSize = params.value("edgeSize", 0.1);
  const bool backing = params.value("backing", true);
  const RayCaster cast(mesh.pos, mesh.idx);
  nlohmann::json warnings = nlohmann::json::array();
  std::vector<Manifold> adds, backs, subs;
  std::vector<manifold::Box> regions;
  int made = 0, i = 0;
  for (const auto& t : params["texts"]) {
    ++i;
    const std::string name = t.value("name", std::string("Text ") + std::to_string(i));
    const double depth = t.value("depth", 0.3);
    if (!(depth > 0)) throw StepError("Enter how far the text stands out or goes in.");
    const bool cut = t.value("mode", std::string("raise")) == "cut";
    // The text's own frame: u across the letters, v up them, w into the body.
    const V3 at{t["at"][0].get<double>(), t["at"][1].get<double>(), t["at"][2].get<double>()};
    const V3 n = unit({t["normal"][0].get<double>(), t["normal"][1].get<double>(), t["normal"][2].get<double>()});
    V3 up{0, 0, 1};
    if (t.contains("up") && t["up"].is_array()) up = {t["up"][0].get<double>(), t["up"][1].get<double>(), t["up"][2].get<double>()};
    V3 v = unit({up[0] - n[0] * dot(up, n), up[1] - n[1] * dot(up, n), up[2] - n[2] * dot(up, n)});
    if (!(dot(v, v) > 0)) v = unit({1 - n[0] * n[0], -n[0] * n[1], -n[0] * n[2]});
    V3 u = cross(v, n);
    const double ang = t.value("angle", 0.0) * 3.141592653589793 / 180;
    if (ang != 0) {
      const double ca = std::cos(ang), sa = std::sin(ang);
      const V3 u2{u[0] * ca + v[0] * sa, u[1] * ca + v[1] * sa, u[2] * ca + v[2] * sa}, v2{v[0] * ca - u[0] * sa, v[1] * ca - u[1] * sa, v[2] * ca - u[2] * sa};
      u = u2, v = v2;
    }
    WinFrame fr;
    fr.o = at, fr.u = u, fr.v = v, fr.w = {-n[0], -n[1], -n[2]};
    // (u × v = -n here: turned so the frame is right-handed with w into the body.)
    fr.u = {-u[0], -u[1], -u[2]};
    const bool flip = t.value("flip", false);
    Polygons polys;
    for (const auto& r : t["polys"]) {
      SimplePolygon ring;
      for (const auto& q : r) ring.push_back({(flip ? 1 : -1) * q[0].get<double>(), q[1].get<double>()});
      if (ring.size() >= 3) polys.push_back(ring);
    }
    if (polys.empty()) throw StepError("A text has no letters. Type it again.");
    // Even-odd outlines (a letter and its holes) as one area.
    const CrossSection letters = CrossSection::EvenOdd(polys);
    if (!(letters.Area() > 0)) continue;
    const Polygons area = letters.ToPolygons();
    std::vector<V3> pts;
    for (const SimplePolygon& r : area)
      for (const vec2& q : r) pts.push_back(fr.at(q.x, q.y, 0));
    const Surface sf = surfaceOf(cast, fr, pts, 1 + edgeSize, depth + 2);
    double lo2[2] = {INFINITY, INFINITY}, hi2[2] = {-INFINITY, -INFINITY};
    for (const SimplePolygon& r : area)
      for (const vec2& q : r) lo2[0] = std::min(lo2[0], q.x), lo2[1] = std::min(lo2[1], q.y), hi2[0] = std::max(hi2[0], q.x), hi2[1] = std::max(hi2[1], q.y);
    // Did the surface come out under the letters? (A text placed off the body.)
    // (the plane stands in where no ray finds the body, so only real hits count)
    const bool onBody = sf.hits > 0;
    if (!onBody) {
      warnings.push_back(name + " is not on the body");
      continue;
    }
    const double overlap = 0.3;
    Manifold solid;
    if (edge == "sharp" || !(edgeSize > 0)) {
      const double h = std::clamp(std::min(hi2[0] - lo2[0], hi2[1] - lo2[1]) / 40, 0.05, 0.3);
      solid = cut ? plug(area, fr, sf, h, depth, 0.5) : plug(area, fr, sf, h, overlap, depth);
    } else {
      // Chamfered or rounded edges: the letter from a field over a fine grid.
      const double c = std::min(edgeSize, depth);
      const double h = std::clamp(std::min(c, depth) / 3, 0.02, 0.05);
      const Flat flat = flatOf(area, h, c + 4 * h);
      double sLo = INFINITY, sHi = -INFINITY;
      for (double s2 : sf.s) sLo = std::min(sLo, s2), sHi = std::max(sHi, s2);
      const double lo[3] = {lo2[0] - c - 3 * h, lo2[1] - c - 3 * h, sLo - (cut ? 0.6 : depth + 3 * h)}, hi[3] = {hi2[0] + c + 3 * h, hi2[1] + c + 3 * h, sHi + (cut ? depth + 3 * h : overlap + 3 * h)};
      const int nx = (int)std::ceil((hi[0] - lo[0]) / h) + 1, ny = (int)std::ceil((hi[1] - lo[1]) / h) + 1, nz = (int)std::ceil((hi[2] - lo[2]) / h) + 1;
      if (double(nx) * ny * nz > 6e7) throw StepError(name + " is too large for rounded or chamfered edges: make it sharp, or smaller.");
      const float out = (float)(3 * h);
      std::vector<float> val(size_t(nx) * ny * nz, out);
      tbb::parallel_for(0, ny, [&](int j) {
        for (int i2 = 1; i2 < nx - 1; ++i2) {
          const double x = lo[0] + i2 * h, y = lo[1] + j * h;
          if (j == 0 || j == ny - 1) continue;
          const double fl = flat(x, y), s0 = sf(x, y);
          for (int k = 1; k < nz - 1; ++k) {
            const double z = lo[2] + k * h;
            double f;
            if (cut) {
              const double s = z - s0;  // under the surface
              const double outset = s < c ? (edge == "round" ? c - std::sqrt(std::max(0.0, c * c - (c - s) * (c - s))) : c - std::max(s, 0.0)) : 0;
              f = std::max({fl - outset, s - depth, -s - 0.5});
            } else {
              const double tt = s0 - z;  // above the surface
              f = std::max({fl + insetAt(edge, c, depth, tt), tt - depth, -tt - overlap});
            }
            val[(size_t(k) * ny + j) * nx + i2] = (float)std::clamp(f, -3 * h, 3 * h);
          }
        }
      });
      solid = gridSolid(val, nx, ny, nz, fr, lo, h, out);
    }
    if (solid.IsEmpty()) {
      warnings.push_back(name + " could not be made");
      continue;
    }
    regions.push_back(solid.BoundingBox());
    if (cut) {
      subs.push_back(solid);
      // The backing: an even layer behind the cut, the outline grown by the wall.
      if (backing && minWall > 0) {
        const Polygons wide = letters.Offset(minWall, CrossSection::JoinType::Round).ToPolygons();
        const double h = std::clamp(std::min(hi2[0] - lo2[0], hi2[1] - lo2[1]) / 40, 0.05, 0.3);
        backs.push_back(plug(wide, fr, sf, h, depth + minWall, -depth * 0.5));
      }
    } else adds.push_back(solid);
    ++made;
  }
  if (!made) return {mesh, {{"how", "exact"}, {"texts", 0}, {"warnings", warnings}}};
  const double v0 = body.Volume();
  if (!backs.empty()) body = Manifold::BatchBoolean({body, Manifold::BatchBoolean(backs, manifold::OpType::Add)}, manifold::OpType::Add);
  if (!adds.empty()) body = Manifold::BatchBoolean({body, Manifold::BatchBoolean(adds, manifold::OpType::Add)}, manifold::OpType::Add);
  if (!subs.empty()) body = body - Manifold::BatchBoolean(subs, manifold::OpType::Add);
  int crumbs = 0;
  Mesh out = finishSolid(body, crumbs, regions, &mesh);
  return {std::move(out), {{"how", "exact"}, {"texts", made}, {"moved", made}, {"volume", body.Volume() - v0}, {"crumbs", crumbs}, {"warnings", warnings}}};
}

namespace {

// A groove point: where the groove runs on the panel round it, and the panel's facing.
struct GroovePoint {
  V3 s, up;
};

// Panel lines found with a rolling ball (Anvil 2.0). A panel line is a slot
// too narrow for a ball of radius r to roll into; a wide dip, a curved panel
// or a crease the ball rolls through is not one. The body as a level set is
// closed with the ball (grown by r, then shrunk by r): the closed surface is
// the panel the ball rolls on, and how far a point of the outer skin lies
// under it is the groove's depth there. The deepest points of each groove,
// joined into long narrow chains, are its bottom line; each is put on the
// panel (s), with the panel's facing (up).
std::vector<GroovePoint> ballGrooves(const Mesh& mesh, double r, double minDepth, double shortest, double spacing, nlohmann::json& info, std::vector<uint8_t>* keptCorners = nullptr) {
  const auto clk = std::chrono::steady_clock::now();
  const auto ms = [&] { return (int)std::chrono::duration_cast<std::chrono::milliseconds>(std::chrono::steady_clock::now() - clk).count(); };
  const double h = std::clamp(r / 5, 0.03, 0.1);
  const auto xf = openvdb::math::Transform::createLinearTransform(h);
  std::vector<openvdb::Vec3s> pts(mesh.vertexCount());
  for (size_t v = 0; v < pts.size(); ++v) pts[v] = {mesh.pos[v * 3], mesh.pos[v * 3 + 1], mesh.pos[v * 3 + 2]};
  std::vector<openvdb::Vec3I> tris(mesh.faceCount());
  for (size_t f = 0; f < tris.size(); ++f) tris[f] = openvdb::Vec3I(mesh.idx[f * 3], mesh.idx[f * 3 + 1], mesh.idx[f * 3 + 2]);
  // The body grown by the ball (its distance field, r out), measured again from
  // that grown surface, and taken back by r: what the ball cannot reach stays filled.
  auto body = openvdb::tools::meshToLevelSet<openvdb::FloatGrid>(*xf, pts, tris, float(r / h + 3));
  auto closed = openvdb::tools::levelSetRebuild(*body, float(r), 3.0f, float(r / h + 3), xf.get());
  for (auto it = closed->beginValueOn(); it; ++it) it.setValue(*it + float(r));
  info["tClosed"] = ms();
  const auto& tree = closed->tree();
  const auto phi = [&](const V3& p) {
    const openvdb::Vec3d q = xf->worldToIndex(openvdb::Vec3d(p[0], p[1], p[2]));
    return (double)openvdb::tools::BoxSampler::sample(tree, q);
  };
  // The outer skin's corners.
  const std::vector<int8_t> skin = classifySkins(mesh.pos, mesh.idx, RayCaster(mesh.pos, mesh.idx));
  const size_t V = mesh.vertexCount(), F = mesh.faceCount();
  std::vector<uint8_t> outer(V, 0);
  for (size_t f = 0; f < F; ++f)
    if (skin[f] == 1)
      for (int k = 0; k < 3; ++k) outer[mesh.idx[f * 3 + k]] = 1;
  info["tSkins"] = ms();
  // Depth under the panel, and the panel's facing (the closed surface's gradient).
  std::vector<float> depth(V, 0);
  std::vector<V3> up(V, V3{0, 0, 0});
  tbb::parallel_for(size_t(0), V, [&](size_t v) {
    if (!outer[v]) return;
    const V3 p{mesh.pos[v * 3], mesh.pos[v * 3 + 1], mesh.pos[v * 3 + 2]};
    const double d = -phi(p);
    if (d < minDepth) return;
    const double e = h;
    const V3 g{phi({p[0] + e, p[1], p[2]}) - phi({p[0] - e, p[1], p[2]}), phi({p[0], p[1] + e, p[2]}) - phi({p[0], p[1] - e, p[2]}), phi({p[0], p[1], p[2] + e}) - phi({p[0], p[1], p[2] - e})};
    if (!(dot(g, g) > 0)) return;
    depth[v] = (float)d;
    up[v] = unit(g);
  });
  // The bottom: as deep as its neighbours, nearly.
  std::vector<float> deep(V, 0);
  for (size_t f = 0; f < F; ++f)
    for (int k = 0; k < 3; ++k) {
      const uint32_t a = mesh.idx[f * 3 + k], b = mesh.idx[f * 3 + (k + 1) % 3];
      deep[a] = std::max(deep[a], depth[b]), deep[b] = std::max(deep[b], depth[a]);
    }
  const auto isBottom = [&](uint32_t v) { return depth[v] > 0 && depth[v] >= 0.6 * std::max(deep[v], depth[v]); };
  // Chains of bottom corners; only long, narrow ones are panel lines.
  std::vector<uint32_t> parent(V);
  for (size_t v = 0; v < V; ++v) parent[v] = (uint32_t)v;
  const std::function<uint32_t(uint32_t)> find = [&](uint32_t x) { while (parent[x] != x) x = parent[x] = parent[parent[x]]; return x; };
  for (size_t f = 0; f < F; ++f)
    for (int k = 0; k < 3; ++k) {
      const uint32_t a = mesh.idx[f * 3 + k], b = mesh.idx[f * 3 + (k + 1) % 3];
      if (isBottom(a) && isBottom(b)) parent[find(a)] = find(b);
    }
  std::unordered_map<uint32_t, std::vector<uint32_t>> groups;
  for (uint32_t v = 0; v < V; ++v)
    if (isBottom(v)) groups[find(v)].push_back(v);
  std::vector<uint8_t> keep(V, 0);
  int lines = 0;
  for (const auto& [root, vs] : groups) {
    if (vs.size() < 3) continue;
    V3 m{0, 0, 0};
    for (uint32_t v : vs)
      for (int k = 0; k < 3; ++k) m[k] += mesh.pos[v * 3 + k] / vs.size();
    double C[6] = {0, 0, 0, 0, 0, 0};
    for (uint32_t v : vs) {
      const V3 d{mesh.pos[v * 3] - m[0], mesh.pos[v * 3 + 1] - m[1], mesh.pos[v * 3 + 2] - m[2]};
      C[0] += d[0] * d[0], C[1] += d[0] * d[1], C[2] += d[0] * d[2], C[3] += d[1] * d[1], C[4] += d[1] * d[2], C[5] += d[2] * d[2];
    }
    V3 e{1, 0.7, 0.3};
    for (int it = 0; it < 40; ++it) {
      const V3 n{C[0] * e[0] + C[1] * e[1] + C[2] * e[2], C[1] * e[0] + C[3] * e[1] + C[4] * e[2], C[2] * e[0] + C[4] * e[1] + C[5] * e[2]};
      if (!(dot(n, n) > 0)) break;
      e = unit(n);
    }
    double lo = INFINITY, hi = -INFINITY, along = 0, across = 0;
    for (uint32_t v : vs) {
      const V3 d{mesh.pos[v * 3] - m[0], mesh.pos[v * 3 + 1] - m[1], mesh.pos[v * 3 + 2] - m[2]};
      const double t = dot(d, e);
      lo = std::min(lo, t), hi = std::max(hi, t), along += t * t, across += dot(d, d) - t * t;
    }
    // (A line that bends, round a wheel arch, is long by its corners too.)
    const double length = std::max(hi - lo, vs.size() * spacing * 0.5);
    if (length >= shortest && along >= 25 * across) {
      for (uint32_t v : vs) keep[v] = 1;
      ++lines;
    }
  }
  if (keptCorners) *keptCorners = keep;
  std::vector<GroovePoint> out;
  const auto onPanel = [&](uint32_t v) { return V3{mesh.pos[v * 3] + up[v][0] * depth[v], mesh.pos[v * 3 + 1] + up[v][1] * depth[v], mesh.pos[v * 3 + 2] + up[v][2] * depth[v]}; };
  for (uint32_t v = 0; v < V; ++v)
    if (keep[v]) out.push_back({onPanel(v), up[v]});
  // Between bottom corners joined by an edge, points no more than `spacing` apart.
  std::unordered_map<uint64_t, uint8_t> seen;
  for (size_t f = 0; f < F; ++f)
    for (int k = 0; k < 3; ++k) {
      const uint32_t a = mesh.idx[f * 3 + k], b = mesh.idx[f * 3 + (k + 1) % 3];
      if (!keep[a] || !keep[b]) continue;
      const uint64_t key = (uint64_t)std::min(a, b) << 32 | std::max(a, b);
      if (!seen.emplace(key, 1).second) continue;
      const V3 pa = onPanel(a), pb = onPanel(b);
      const int n = (int)std::ceil(std::sqrt(dot({pb[0] - pa[0], pb[1] - pa[1], pb[2] - pa[2]}, {pb[0] - pa[0], pb[1] - pa[1], pb[2] - pa[2]})) / spacing);
      for (int i = 1; i < n; ++i) {
        const double t = double(i) / n;
        out.push_back({{pa[0] + (pb[0] - pa[0]) * t, pa[1] + (pb[1] - pa[1]) * t, pa[2] + (pb[2] - pa[2]) * t}, unit({up[a][0] * (1 - t) + up[b][0] * t, up[a][1] * (1 - t) + up[b][1] * t, up[a][2] * (1 - t) + up[b][2] * t})});
      }
    }
  info["lines"] = lines;
  info["tFound"] = ms();
  return out;
}

}  // namespace

StepOut applyPanelLinesExact(const Mesh& mesh, const nlohmann::json& params, const Tape& tape) {
  const auto fallback = [&](const std::string& why) { return StepOut{mesh, {{"fallback", true}, {"why", why}}}; };
  if (!tape.empty()) return fallback("masking tape");
  const bool byBall = params.value("find", std::string("")) == "ball";
  if (!byBall && (!params.contains("points") || !params["points"].is_array())) return fallback("no grooves");
  Manifold body = bodySolid(mesh);
  if (body.IsEmpty()) return fallback("the body is not one closed solid");
  {
    static std::once_flag once;
    std::call_once(once, [] { openvdb::initialize(); });
  }
  const double D = params.value("depth", 0.4), W = params.value("width", 0.4), minWall = params.value("minWall", 0.5);
  const std::string shape = params.value("profile", std::string("v"));
  const bool backing = params.value("backing", true);
  if (!(D > 0) || !(W > 0)) throw StepError("Enter how deep and how wide the panel lines should be.");
  // The groove's bottom points: where each runs (on the surface round it) and the surface's facing.
  struct G {
    V3 s, up, t{0, 0, 0};  // where, the surface's facing, the line's direction
    double D = 0;          // how deep it is cut here
  };
  std::vector<G> gs;
  nlohmann::json found = nlohmann::json::object();
  if (byBall) {
    for (const GroovePoint& g : ballGrooves(mesh, params.value("radius", 0.5), params.value("min", 0.04), params.value("shortest", 3.0), params.value("spacing", 0.15), found)) gs.push_back({g.s, g.up});
  } else
    for (const auto& q : params["points"]) gs.push_back({{q[0].get<double>(), q[1].get<double>(), q[2].get<double>()}, unit({q[3].get<double>(), q[4].get<double>(), q[5].get<double>()})});
  if (gs.empty()) throw StepError("No panel lines found to deepen. Try a wider search or a smaller minimum depth.");
  // Each point's line direction, from its neighbours (within two steps): so each
  // point makes a short piece of groove along the line, and the pieces join
  // without narrowing between them.
  const double step = params.value("spacing", 0.15);
  {
    const double cell = 2 * step;
    std::unordered_map<int64_t, std::vector<uint32_t>> hash;
    const auto key = [&](const V3& p, int dx, int dy, int dz) { return ((int64_t)(std::floor(p[0] / cell) + dx) * 73856093) ^ ((int64_t)(std::floor(p[1] / cell) + dy) * 19349663) ^ ((int64_t)(std::floor(p[2] / cell) + dz) * 83492791); };
    for (uint32_t i = 0; i < gs.size(); ++i) hash[key(gs[i].s, 0, 0, 0)].push_back(i);
    tbb::parallel_for(size_t(0), gs.size(), [&](size_t i) {
      G& g = gs[i];
      double C[6] = {0, 0, 0, 0, 0, 0};
      V3 farOff{0, 0, 0};  // the farthest neighbour's offset: where the power iteration starts
      for (int dz = -1; dz <= 1; ++dz)
        for (int dy = -1; dy <= 1; ++dy)
          for (int dx = -1; dx <= 1; ++dx) {
            const auto it = hash.find(key(g.s, dx, dy, dz));
            if (it == hash.end()) continue;
            for (uint32_t j : it->second) {
              V3 d{gs[j].s[0] - g.s[0], gs[j].s[1] - g.s[1], gs[j].s[2] - g.s[2]};
              if (dot(d, d) > cell * cell) continue;
              const double k = dot(d, g.up);
              d = {d[0] - k * g.up[0], d[1] - k * g.up[1], d[2] - k * g.up[2]};
              C[0] += d[0] * d[0], C[1] += d[0] * d[1], C[2] += d[0] * d[2], C[3] += d[1] * d[1], C[4] += d[1] * d[2], C[5] += d[2] * d[2];
              if (dot(d, d) > dot(farOff, farOff)) farOff = d;
            }
          }
      V3 e = dot(farOff, farOff) > 0 ? unit(farOff) : unit(cross(g.up, std::fabs(g.up[0]) < 0.9 ? V3{1, 0, 0} : V3{0, 1, 0}));
      for (int it = 0; it < 30; ++it) {
        const V3 n{C[0] * e[0] + C[1] * e[1] + C[2] * e[2], C[1] * e[0] + C[3] * e[1] + C[4] * e[2], C[2] * e[0] + C[4] * e[1] + C[5] * e[2]};
        if (!(dot(n, n) > 0)) break;
        e = unit(n);
      }
      g.t = e;
    });
  }
  const double halfLen = 0.75 * step;
  // How deep each point may be cut: no deeper than the wall behind it less
  // minWall, measured looking in from the panel (the groove's floor, then the
  // inside of the wall). A point already as deep as that is left out.
  {
    const RayCaster cast(mesh.pos, mesh.idx);
    std::vector<uint8_t> drop(gs.size(), 0);
    tbb::parallel_for(size_t(0), gs.size(), [&](size_t i) {
      G& g = gs[i];
      const V3 in{-g.up[0], -g.up[1], -g.up[2]};
      const double t0 = cast.first({g.s[0] + g.up[0] * 0.5, g.s[1] + g.up[1] * 0.5, g.s[2] + g.up[2] * 0.5}, in);
      if (!std::isfinite(t0)) {
        drop[i] = 1;
        return;
      }
      const double d0 = t0 - 0.5, e = 1e-3;
      const double t1 = cast.first({g.s[0] - g.up[0] * (d0 + e), g.s[1] - g.up[1] * (d0 + e), g.s[2] - g.up[2] * (d0 + e)}, in);
      const double d1 = std::isfinite(t1) ? d0 + e + t1 : INFINITY;
      g.D = std::min(D, d1 - minWall);
      if (g.D < d0 + 0.02) drop[i] = 1;
    });
    size_t k = 0;
    for (size_t i = 0; i < gs.size(); ++i)
      if (!drop[i]) gs[k++] = gs[i];
    gs.resize(k);
    if (gs.empty()) throw StepError("The panel lines are as deep as the wall allows already.");
  }
  const double h = std::clamp(W / 10, 0.02, 0.06);
  const double back = backing ? minWall : 0;
  const double R = W / 2 + back + 2 * h, Dd = D + back;
  const openvdb::math::Transform::Ptr xf = openvdb::math::Transform::createLinearTransform(h);
  // Each core fills its own grids from a share of the points; then they are merged, the least value kept.
  const int chunks = std::max(1, std::min<int>(64, (int)gs.size() / 200));
  std::vector<openvdb::FloatGrid::Ptr> cuts(chunks), backs(chunks);
  tbb::parallel_for(0, chunks, [&](int ci) {
    auto cg = openvdb::FloatGrid::create((float)(3 * h));
    auto bg = openvdb::FloatGrid::create((float)(3 * h));
    cg->setTransform(xf), bg->setTransform(xf);
    auto ca = cg->getAccessor();
    auto ba = bg->getAccessor();
    const size_t from = gs.size() * ci / chunks, to = gs.size() * (ci + 1) / chunks;
    for (size_t gi = from; gi < to; ++gi) {
      const G& g = gs[gi];
      const openvdb::Coord c0((int)std::lround(g.s[0] / h), (int)std::lround(g.s[1] / h), (int)std::lround(g.s[2] / h));
      // The piece's reach along each axis: across it (R), along the line, and in and out along up.
      int rk[3];
      for (int k = 0; k < 3; ++k) rk[k] = (int)std::ceil((R + halfLen + std::fabs(g.up[k]) * (Dd + 0.3)) / h) + 1;
      for (int dz = -rk[2]; dz <= rk[2]; ++dz)
        for (int dy = -rk[1]; dy <= rk[1]; ++dy)
          for (int dx = -rk[0]; dx <= rk[0]; ++dx) {
            const openvdb::Coord ck = c0.offsetBy(dx, dy, dz);
            const V3 p{ck.x() * h, ck.y() * h, ck.z() * h}, d{p[0] - g.s[0], p[1] - g.s[1], p[2] - g.s[2]};
            const double below = -dot(d, g.up);  // depth under the surface
            if (below > Dd + 2 * h || below < -0.3) continue;
            V3 lat{d[0] + below * g.up[0], d[1] + below * g.up[1], d[2] + below * g.up[2]};
            // Along the line: a short piece, half a step and a bit each way.
            const double along = dot(lat, g.t);
            if (std::fabs(along) > halfLen + h) continue;
            lat = {lat[0] - along * g.t[0], lat[1] - along * g.t[1], lat[2] - along * g.t[2]};
            const double l = std::sqrt(dot(lat, lat));
            if (l > R + 2 * h) continue;
            double f;
            if (shape == "u") f = std::max({std::hypot(l, std::max(0.0, below - (D - W / 2))) - W / 2, below - g.D, -below - 0.2});
            else f = std::max({l - (W / 2) * (1 - below / D), below - g.D, -below - 0.2});
            if (f < 3 * h && f < ca.getValue(ck)) ca.setValue(ck, (float)std::max(f, -3 * h));
            if (back > 0) {
              const double fb = std::max({l - (W / 2 + back) * (1 - std::max(0.0, below) / (Dd + back)), below - Dd, D * 0.3 - below});
              if (fb < 3 * h && fb < ba.getValue(ck)) ba.setValue(ck, (float)std::max(fb, -3 * h));
            }
          }
    }
    cuts[ci] = cg, backs[ci] = bg;
  });
  openvdb::FloatGrid::Ptr cutGrid = cuts[0], backGrid = backs[0];
  for (int ci = 1; ci < chunks; ++ci) {
    openvdb::tools::compMin(*cutGrid, *cuts[ci]);
    openvdb::tools::compMin(*backGrid, *backs[ci]);
  }
  const auto toSolid = [&](openvdb::FloatGrid& grid) {
    std::vector<openvdb::Vec3s> pts;
    std::vector<openvdb::Vec3I> tris;
    std::vector<openvdb::Vec4I> quads;
    openvdb::tools::volumeToMesh(grid, pts, tris, quads, 0.0, 0.1);  // (flat stretches in fewer, larger triangles)
    if (pts.empty()) return Manifold();
    MeshGL64 gl;
    gl.numProp = 3;
    for (const auto& q : pts) gl.vertProperties.insert(gl.vertProperties.end(), {q.x(), q.y(), q.z()});
    for (const auto& q : quads) gl.triVerts.insert(gl.triVerts.end(), {q[0], q[1], q[2], q[0], q[2], q[3]});
    for (const auto& t : tris) gl.triVerts.insert(gl.triVerts.end(), {t[0], t[1], t[2]});
    gl = gl.Merge();  // (it hands back the joined mesh)
    Manifold m(gl);
    if (m.Status() != Manifold::Error::NoError) return Manifold();
    if (m.Volume() < 0) {
      for (size_t t = 0; t < gl.triVerts.size(); t += 3) std::swap(gl.triVerts[t + 1], gl.triVerts[t + 2]);
      m = Manifold(gl);
    }
    return m;
  };
  const auto clk2 = std::chrono::steady_clock::now();
  const Manifold cutter = toSolid(*cutGrid);
  found["tMesh"] = (int)std::chrono::duration_cast<std::chrono::milliseconds>(std::chrono::steady_clock::now() - clk2).count();
  if (cutter.IsEmpty()) throw StepError("The panel lines could not be cut.");
  const double v0 = body.Volume();
  if (back > 0) {
    const Manifold b = toSolid(*backGrid);
    if (!b.IsEmpty()) body = body + b;
  }
  body = body - cutter;
  int crumbs = 0;
  Mesh out = finishSolid(body, crumbs, {cutter.BoundingBox()}, &mesh);
  return {std::move(out), {{"how", "exact"}, {"moved", (int)gs.size()}, {"lines", found.value("lines", 0)}, {"times", found}, {"volume", body.Volume() - v0}, {"crumbs", crumbs}}};
}


// Panel lines' preview (Anvil 2.0): the faces on the grooves the rolling ball
// finds, as the Panel lines step will cut them.
QueryOut panelGroovesQuery(const Mesh& mesh, const nlohmann::json& params) {
  {
    static std::once_flag once;
    std::call_once(once, [] { openvdb::initialize(); });
  }
  nlohmann::json info = nlohmann::json::object();
  std::vector<uint8_t> keep;
  ballGrooves(mesh, params.value("radius", 0.5), params.value("min", 0.04), params.value("shortest", 3.0), params.value("spacing", 0.15), info, &keep);
  std::vector<uint8_t> faces(mesh.faceCount(), 0);
  int count = 0;
  for (uint8_t k : keep) count += k;
  for (size_t f = 0; f < faces.size(); ++f)
    if (keep[mesh.idx[f * 3]] || keep[mesh.idx[f * 3 + 1]] || keep[mesh.idx[f * 3 + 2]]) faces[f] = 1;
  QueryOut q;
  q.value = {{"count", count}, {"lines", info.value("lines", 0)}};
  q.buffers.push_back(bufferOf(faces));
  // (With points: the grooves' corners too, for a line to snap to.)
  if (params.value("points", false)) {
    std::vector<float> pts;
    for (size_t v = 0; v < keep.size(); ++v)
      if (keep[v]) pts.insert(pts.end(), {mesh.pos[v * 3], mesh.pos[v * 3 + 1], mesh.pos[v * 3 + 2]});
    q.buffers.push_back(bufferOf(pts));
  }
  return q;
}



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
