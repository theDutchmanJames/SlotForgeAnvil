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
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <functional>
#include <queue>
#include <mutex>
#include <string>
#include <vector>

#include <manifold/cross_section.h>
#include <manifold/manifold.h>

#include <openvdb/openvdb.h>
#include <openvdb/tools/VolumeToMesh.h>
#include <tbb/parallel_for.h>

#include "bvh.h"
#include "mesh.h"
#include "rays.h"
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
struct Frame {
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

Frame frameOf(const std::vector<V3>& pts, const V3& normal) {
  Frame f;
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
  double operator()(double x, double y) const {
    const double fx = std::clamp((x - x0) / g, 0.0, nx - 1.0), fy = std::clamp((y - y0) / g, 0.0, ny - 1.0);
    const int i = std::min(nx - 2, (int)fx), j = std::min(ny - 2, (int)fy);
    const double tx = fx - i, ty = fy - j;
    const auto S = [&](int a, int b) { return s[size_t(b) * nx + a]; };
    return (1 - ty) * ((1 - tx) * S(i, j) + tx * S(i + 1, j)) + ty * ((1 - tx) * S(i, j + 1) + tx * S(i + 1, j + 1));
  }
};

Surface surfaceOf(const RayCaster& cast, const Frame& fr, const std::vector<V3>& pts, double margin, double reach) {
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
      for (int k = 0; k < 6; ++k) {
        const double t = cast.first(fr.at(x, y, start + t0), fr.w);
        if (!std::isfinite(t)) break;
        const double hit = start + t0 + t;
        if (std::fabs(hit - plane) < std::max(3 * reach, 2.0)) {
          s = hit;
          break;
        }
        if (hit > plane + 3 * reach) break;
        t0 += t + 1e-4;
      }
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
Manifold fieldSolid(const Frame& fr, const double lo[3], const double hi[3], double h, const FieldFn& F, const Skin& skin, double reach, bool byWindow) {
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
  gl.Merge();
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
std::function<double(double, double)> rimCurve(const Frame& fr, const std::vector<V3>& pts) {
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
Manifold plug(const Polygons& poly, const Frame& fr, const std::function<double(double, double)>& surf, double h, double below, double above = 0) {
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
  gl.Merge();
  Manifold body(gl);
  if (body.Status() != Manifold::Error::NoError || body.IsEmpty()) return fallback("the body is not one closed solid");
  const double volume0 = body.Volume();
  if (!(volume0 > 0)) return fallback("the body is not one closed solid");
  const size_t pieces0 = body.Decompose().size();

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
    const Frame fr = frameOf(pts, normal);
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
    std::vector<uint8_t> near(skin.pos.size() / 3, 0);
    for (uint32_t v : skin.corners) near[v] = 1;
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
  // Crumbs a cut left loose (new pieces smaller than a cubic millimetre) go.
  int crumbs = 0;
  {
    std::vector<Manifold> parts = body.Decompose();
    if (parts.size() > pieces0) {
      std::vector<Manifold> keep;
      for (Manifold& p : parts)
        if (p.Volume() < 1.0) ++crumbs;
        else keep.push_back(std::move(p));
      if (crumbs && !keep.empty()) body = keep.size() == 1 ? keep[0] : Manifold::BatchBoolean(keep, manifold::OpType::Add);
    }
  }
  // Slivers where a cutter met the wall (thinner than a micron) go before the
  // corners are rounded to the mesh's own precision: rounded, a sliver can fold
  // through its neighbours.
  body = body.Simplify(1e-3);
  const MeshGL64 out = body.GetMeshGL64();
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
      // A piece goes when it is tiny: under a cubic millimetre, or a few triangles.
      std::vector<double> vol(parts.sizes.size(), 0);
      for (size_t f = 0; f < m.faceCount(); ++f) {
        const float *A = &m.pos[size_t(m.idx[f * 3]) * 3], *B = &m.pos[size_t(m.idx[f * 3 + 1]) * 3], *C = &m.pos[size_t(m.idx[f * 3 + 2]) * 3];
        vol[parts.part[f]] += (double(A[0]) * (double(B[1]) * C[2] - double(B[2]) * C[1]) - double(A[1]) * (double(B[0]) * C[2] - double(B[2]) * C[0]) + double(A[2]) * (double(B[0]) * C[1] - double(B[1]) * C[0])) / 6;
      }
      size_t biggest = 0;
      for (size_t i = 1; i < parts.sizes.size(); ++i)
        if (parts.sizes[i] > parts.sizes[biggest]) biggest = i;
      for (size_t f = 0; f < m.faceCount(); ++f) {
        const size_t p = parts.part[f];
        if (p != biggest && (parts.sizes[p] < 24 || std::fabs(vol[p]) < 1.0)) drop[f] = 1, ++dropped;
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
  return {std::move(m),
          {{"how", "exact"}, {"cut", cut}, {"alreadyOpen", already}, {"recessed", recessed}, {"rebates", rebates}, {"outside", outside}, {"crumbs", crumbs}, {"thickened", 0}, {"widened", widened}, {"warnings", warnings}}};
}

}  // namespace anvil
