// Shell, step 3, in the engine (Anvil 2.0): ports of src/geometry/shellhollow/arches.ts
// (archesOf, throughArches) and archblocks.ts (archBlocks, guardFor), step for step.
//
// Each side of the car is looked at straight on; along the car, the lowest point of the
// skin seen near the surface is the body's lower edge; over each tyre, as far as that
// edge is lifted off the sill line, is the arch. Its block is the opening under the lip
// pushed from outside the car to its centre line, cut out of the finished body; the
// outer skin seen across the block is guarded (a wall under it stays).

#include "shellarches.h"

#include <algorithm>
#include <array>
#include <cmath>
#include <map>
#include <vector>

#include <manifold/cross_section.h>
#include <tbb/parallel_for.h>

#include "rays.h"
#include "shelloutside.h"
#include "shellgrid.h"

namespace anvil {

using manifold::CrossSection;
using manifold::Manifold;
using manifold::MeshGL;
using V3 = std::array<double, 3>;

namespace {
struct Bx {
  V3 min{INFINITY, INFINITY, INFINITY}, max{-INFINITY, -INFINITY, -INFINITY}, size{0, 0, 0};
};
Bx bxOf(const std::vector<float>& P) {
  Bx b;
  for (size_t i = 0; i < P.size(); i += 3)
    for (int k = 0; k < 3; ++k) b.min[k] = std::min(b.min[k], double(P[i + k])), b.max[k] = std::max(b.max[k], double(P[i + k]));
  for (int k = 0; k < 3; ++k) b.size[k] = b.max[k] - b.min[k];
  return b;
}
inline int sgn(double x) { return x > 0 ? 1 : x < 0 ? -1 : 0; }
}  // namespace

bool ShellArches::inTunnel(const V3& p, double depth, double under) const {
  for (const auto& sd : sides) {
    if (sgn(p[1] - yMid) != sd.s) continue;
    const long i = long(std::floor((p[0] - x0) / h));
    if (i < 0 || i >= nx) continue;
    bool in = false;
    for (const auto& a : sd.arches)
      if (i >= a.a && i <= a.e) in = true;
    if (!in) continue;
    if (p[2] < double(sd.edge[size_t(i)]) - under && sd.s * p[1] < double(sd.yOut[size_t(i)]) - depth) return true;
  }
  return false;
}

ShellArches archesOf(const Mesh& mesh, const std::vector<uint8_t>& keep, const ShellChassisIn& chassis, double h, double shallow, double below) {
  const auto& P = mesh.pos;
  const auto& I = mesh.idx;
  const size_t F = I.size() / 3;
  std::vector<uint32_t> kept;
  for (size_t f = 0; f < F; ++f)
    if (keep[f]) kept.insert(kept.end(), {I[f * 3], I[f * 3 + 1], I[f * 3 + 2]});
  const RayCaster cast(P, kept);
  const Bx b = bxOf(P);
  const int nx = int(std::ceil(b.size[0] / h)), nz = int(std::ceil(b.size[2] / h));
  ShellArches A;
  A.h = h, A.x0 = b.min[0], A.nx = nx, A.shallow = shallow, A.below = below, A.yMid = (b.min[1] + b.max[1]) / 2;
  for (int s : {1, -1}) {
    std::vector<float> hy(size_t(nx) * nz, NAN);
    tbb::parallel_for(0, nx, [&](int i) {
      for (int k = 0; k < nz; ++k) {
        const V3 o{b.min[0] + (i + 0.5) * h, s * (b.max[1] + 5), b.min[2] + (k + 0.5) * h};
        const auto r = cast.firstHit(o, {0, double(-s), 0});
        if (r.face >= 0) hy[size_t(k) * nx + i] = float(s * (o[1] - s * r.t));
      }
    });
    ShellArchSide sd;
    sd.s = s;
    sd.yOut.assign(size_t(nx), NAN);
    for (int i = 0; i < nx; ++i) {
      double m = -INFINITY;
      for (int k = 0; k < nz * 0.6; ++k)
        if (hy[size_t(k) * nx + i] > m) m = hy[size_t(k) * nx + i];
      if (m > -INFINITY) sd.yOut[size_t(i)] = float(m);
    }
    sd.edge.assign(size_t(nx), NAN);
    for (int i = 0; i < nx; ++i)
      for (int k = 0; k < nz; ++k) {
        const float y = hy[size_t(k) * nx + i];
        if (y >= 0 && y >= sd.yOut[size_t(i)] - shallow) {
          sd.edge[size_t(i)] = float(b.min[2] + k * h);
          break;
        }
      }
    std::vector<float> es;
    for (float x : sd.edge)
      if (!std::isnan(x)) es.push_back(x);
    std::sort(es.begin(), es.end());
    sd.base = es.empty() ? NAN : double(es[size_t(std::floor(es.size() * 0.3))]);
    const double ym = (b.min[1] + b.max[1]) / 2;
    const auto halfAt = [&](double xa, double xb) {
      double m = 0;
      for (uint32_t v : kept) {
        const double x = P[size_t(v) * 3];
        if (x >= xa && x <= xb) m = std::max(m, std::fabs(double(P[size_t(v) * 3 + 1]) - ym));
      }
      return m;
    };
    const std::pair<const ShellTyresIn*, double> axles[2] = {{&chassis.front, chassis.frontX}, {&chassis.rear, chassis.frontX + chassis.wheelbase}};
    for (const auto& [t, ax] : axles) {
      const double r = t->diameter / 2, m = std::max(1.0, 0.15 * r);
      if (t->inOut - t->width / 2 >= halfAt(ax - r, ax + r) - 0.5) {
        sd.open.push_back({s, ax, r, false});
        continue;
      }
      // (an axle past the body's end, a wheelbase set too long: no arch to find there)
      if (ax < b.min[0] || ax > b.max[0]) {
        sd.open.push_back({s, ax, r, true});
        continue;
      }
      const auto lifted = [&](int q) { return std::isnan(sd.edge[size_t(q)]) || sd.edge[size_t(q)] > sd.base + 0.3; };
      const int ia = std::clamp(int(std::floor((ax - b.min[0]) / h)), 0, nx - 1);
      const int lo = std::max(0, int(std::floor((ax - r - m - b.min[0]) / h)));
      const int hi = std::min(nx - 1, int(std::floor((ax + r + m - b.min[0]) / h)));
      if (!lifted(ia)) {
        sd.open.push_back({s, ax, r, true});
        continue;
      }
      int a = ia, e = ia;
      while (a - 1 >= lo && lifted(a - 1)) a--;
      while (e + 1 <= hi && lifted(e + 1)) e++;
      const auto fill = [&](std::vector<float>& arr) {
        for (int q = a; q <= e; ++q)
          if (std::isnan(arr[size_t(q)])) {
            int l = q, u = q;
            while (l > 0 && std::isnan(arr[size_t(l)])) l--;
            while (u < nx - 1 && std::isnan(arr[size_t(u)])) u++;
            const float x = arr[size_t(l)], y = arr[size_t(u)];
            arr[size_t(q)] = std::isnan(x) ? y : std::isnan(y) ? x : std::max(x, y);
          }
      };
      fill(sd.edge);
      fill(sd.yOut);
      double top = 0;
      for (int q = a; q <= e; ++q) top = std::max(top, double(sd.edge[size_t(q)]));
      sd.arches.push_back({s, ax, r, a, e, b.min[0] + a * h, b.min[0] + (e + 1) * h, top});
    }
    A.sides.push_back(std::move(sd));
  }
  return A;
}

std::vector<uint8_t> throughArches(const Mesh& mesh, const std::vector<uint8_t>& keep, const std::vector<int8_t>& side, const ShellArches& A, const std::vector<float>& tablePos,
                                   const std::vector<uint32_t>& tableIdx, const std::vector<int>& partOf, int body, int dirs) {
  const auto& P = mesh.pos;
  const auto& I = mesh.idx;
  const size_t F = I.size() / 3;
  std::vector<float> allP = P;
  allP.insert(allP.end(), tablePos.begin(), tablePos.end());
  std::vector<uint32_t> keptIdx;
  for (size_t f = 0; f < F; ++f)
    if (keep[f]) keptIdx.insert(keptIdx.end(), {I[f * 3], I[f * 3 + 1], I[f * 3 + 2]});
  const uint32_t base = uint32_t(P.size() / 3);
  for (uint32_t v : tableIdx) keptIdx.push_back(v + base);
  const RayCaster cast(allP, keptIdx);
  const Bx b = bxOf(P);
  const auto D = fibDirs(dirs);
  const double eps = std::max({b.size[0], b.size[1], b.size[2]}) * 2e-5;
  std::vector<uint8_t> out(F, 0);
  const auto nearArch = [&](const V3& c) {
    for (const auto& sd : A.sides) {
      const long i = long(std::floor((c[0] - A.x0) / A.h));
      if (sgn(c[1]) != sd.s) continue;
      bool in = false;
      for (const auto& a : sd.arches)
        if (i >= a.a - 8 && i <= a.e + 8) in = true;
      if (!in) continue;
      float yo = sd.yOut[size_t(std::min(long(A.nx - 1), std::max(0L, i)))];
      const double y0 = std::isnan(yo) || yo == 0 ? 0.0 : double(yo);
      if (sd.s * c[1] < y0 - A.shallow) return true;
    }
    return false;
  };
  tbb::parallel_for(size_t(0), F, [&](size_t f) {
    if (!keep[f] || !side[f]) return;
    V3 v[3];
    for (int k = 0; k < 3; ++k)
      for (int j = 0; j < 3; ++j) v[k][j] = P[size_t(I[f * 3 + k]) * 3 + j];
    const V3 c{(v[0][0] + v[1][0] + v[2][0]) / 3, (v[0][1] + v[1][1] + v[2][1]) / 3, (v[0][2] + v[1][2] + v[2][2]) / 3};
    if (!nearArch(c)) return;
    const V3 e1{v[1][0] - v[0][0], v[1][1] - v[0][1], v[1][2] - v[0][2]}, e2{v[2][0] - v[0][0], v[2][1] - v[0][1], v[2][2] - v[0][2]};
    const V3 nn{e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]};
    const double l = std::hypot(nn[0], nn[1], nn[2]);
    if (!l) return;
    const V3 no{nn[0] / l * side[f], nn[1] / l * side[f], nn[2] / l * side[f]};
    V3 pts[4] = {c};
    for (int t = 0; t < 3; ++t)
      for (int k = 0; k < 3; ++k) pts[t + 1][k] = c[k] + (v[t][k] - c[k]) * 0.6;
    int seen = 0, other = 0;
    for (const auto& d : D) {
      if (d[0] * no[0] + d[1] * no[1] + d[2] * no[2] < 0.08) continue;
      for (const V3& p : pts) {
        const V3 o{p[0] + no[0] * eps, p[1] + no[1] * eps, p[2] + no[2] * eps};
        if (cast.firstHit(o, d).face >= 0) continue;
        seen++;
        bool via = false;
        for (double t = 0.25; t < 80 && !via; t += 0.25) {
          const V3 q{o[0] + d[0] * t, o[1] + d[1] * t, o[2] + d[2] * t};
          if (q[0] < b.min[0] || q[0] > b.max[0] || q[1] < b.min[1] || q[1] > b.max[1] || q[2] < b.min[2] || q[2] > b.max[2]) break;
          if (A.inTunnel(q, -0.5, 0)) via = true;
        }
        if (!via) other++;
      }
    }
    if (seen && !other) out[f] = 1;
  });
  std::vector<uint8_t> drop(F, 0);
  std::map<int, int> tot, thr;
  std::map<int, std::pair<double, double>> xr;
  for (size_t f = 0; f < F; ++f)
    if (keep[f] && partOf[f] >= 0) {
      tot[partOf[f]]++;
      if (out[f]) thr[partOf[f]]++;
      auto it = xr.find(partOf[f]);
      if (it == xr.end()) it = xr.emplace(partOf[f], std::make_pair(INFINITY, -INFINITY)).first;
      for (int k = 0; k < 3; ++k) {
        const double x = P[size_t(I[f * 3 + k]) * 3];
        it->second.first = std::min(it->second.first, x), it->second.second = std::max(it->second.second, x);
      }
    }
  const auto spans = [&](int p) {
    const auto [a, b2] = xr.at(p);
    for (const auto& sd : A.sides)
      for (const auto& ar : sd.arches)
        if (std::min(b2, ar.x1) - std::max(a, ar.x0) >= 0.6 * (ar.x1 - ar.x0)) return true;
    return false;
  };
  for (size_t f = 0; f < F; ++f) {
    const int p = partOf[f];
    if (!keep[f] || p < 0 || p == body) continue;
    const int th = thr.count(p) ? thr[p] : 0;
    if (th >= 0.5 * tot[p] && spans(p)) drop[f] = 1;
  }
  return drop;
}

namespace {
// The skin seen across the block, deeper than the arch's mouth: kept a wall (and 0.3 mm) thick under it.
Manifold guardFor(const Mesh& mesh, const std::vector<uint8_t>& keep, const std::vector<int8_t>& side, const ShellArchSide& sd, const ShellArch& ar, const std::vector<double>& xs,
                  const std::vector<double>& lip, double wall, const ShellArches& A, double yc, const Bx& b, const RayCaster& cast) {
  using namespace shellgrid;
  const auto& P = mesh.pos;
  const auto& I = mesh.idx;
  const size_t F = I.size() / 3;
  const int s = sd.s;
  const double h = std::max(0.15, wall / 4), pad = wall + 1;
  const double lipTop = *std::max_element(lip.begin(), lip.end());
  const auto mouth = [&](double x) {
    const float yo = sd.yOut[size_t(std::min(long(A.nx - 1), std::max(0L, long(std::floor((x - A.x0) / A.h)))))];
    return (std::isnan(yo) ? 0.0 : double(yo)) - (A.shallow + wall + 1);
  };
  const auto lipAt = [&](double x) {
    double step = xs.size() > 1 ? xs[1] - xs[0] : 0;
    if (!step) step = 1;
    const long k = long(std::round((x - xs[0]) / step));
    return lip[size_t(std::min(long(lip.size()) - 1, std::max(0L, k)))];
  };
  const auto inBlock = [&](const V3& p) { return p[0] >= ar.x0 && p[0] <= ar.x1 && p[2] < lipAt(p[0]) && s * (p[1] - yc) >= 0 && s * (p[1] - yc) < mouth(p[0]); };
  std::vector<uint8_t> seeds(F, 0);
  bool any = false;
  for (size_t f = 0; f < F; ++f) {
    if (!keep[f] || !side[f]) continue;
    V3 c;
    for (int k = 0; k < 3; ++k) c[k] = (double(P[size_t(I[f * 3]) * 3 + k]) + P[size_t(I[f * 3 + 1]) * 3 + k] + P[size_t(I[f * 3 + 2]) * 3 + k]) / 3;
    if (c[0] < ar.x0 - pad || c[0] > ar.x1 + pad || s * (c[1] - yc) < -pad || c[2] > lipTop + pad) continue;
    if (s * (c[1] - yc) > mouth(c[0]) + pad) continue;
    // (the same cross product as archblocks.ts, laid out as it does)
    double e[3][2];
    for (int k = 0; k < 3; ++k)
      e[k][0] = double(P[size_t(I[f * 3 + 1]) * 3 + k]) - P[size_t(I[f * 3]) * 3 + k], e[k][1] = double(P[size_t(I[f * 3 + 2]) * 3 + k]) - P[size_t(I[f * 3]) * 3 + k];
    const V3 nn{e[1][0] * e[2][1] - e[2][0] * e[1][1], e[2][0] * e[0][1] - e[0][0] * e[2][1], e[0][0] * e[1][1] - e[1][0] * e[0][1]};
    double l = std::hypot(nn[0], nn[1], nn[2]);
    if (!l) l = 1;
    const V3 no{nn[0] / l * side[f], nn[1] / l * side[f], nn[2] / l * side[f]};
    bool seen = false;
    for (const V3& dv : {V3{0, 0, 1}, V3{1, 0, 0}, V3{-1, 0, 0}}) {
      if (dv[0] * no[0] + dv[1] * no[1] + dv[2] * no[2] < 0.1) continue;
      if (cast.firstHit({c[0] + no[0] * 1e-3, c[1] + no[1] * 1e-3, c[2] + no[2] * 1e-3}, dv).face < 0) {
        seen = true;
        break;
      }
    }
    if (!seen) continue;
    seeds[f] = 1;
    any = true;
  }
  if (!any) return Manifold();
  Grid G;
  G.o = {ar.x0 - pad - 2 * h, s > 0 ? yc - pad - 2 * h : b.min[1] - 2 * h, b.min[2] - 2 * h};
  const V3 top{ar.x1 + pad + 2 * h, s > 0 ? b.max[1] + 2 * h : yc + pad + 2 * h, lipTop + pad + 2 * h};
  G.h = h;
  G.nx = int(std::ceil((top[0] - G.o[0]) / h)), G.ny = int(std::ceil((top[1] - G.o[1]) / h)), G.nz = int(std::ceil((top[2] - G.o[2]) / h));
  G.sxy = size_t(G.nx) * G.ny, G.N = G.sxy * G.nz;
  std::vector<uint8_t> cells(G.N, 0);
  rasterise(P, I, G, cells, &seeds);
  const auto d = distanceTo([&](size_t g) { return cells[g] == 1; }, G);
  std::vector<float> gf(G.N, -3.0f);
  int cnt = 0;
  for (size_t g = 0; g < G.N; ++g) {
    const double v = (wall + 0.3 - double(d[g]) * h) / h;
    if (v <= -1.5) continue;
    const V3 p = G.centre(g);
    bool near = false;
    for (const auto& dd : {std::array<double, 2>{0, 0}, {1.5 * h, 0}, {-1.5 * h, 0}, {0, 1.5 * h}, {0, -1.5 * h}})
      if (inBlock({p[0] + dd[0], p[1], p[2] + dd[1]})) {
        near = true;
        break;
      }
    if (!near) continue;
    gf[g] = float(std::max(-3.0, std::min(3.0, v)));
    if (v > 0) cnt++;
  }
  if (!cnt) return Manifold();
  MeshGL gl;
  gl.numProp = 3;
  isoSurface(gf, G, gl.vertProperties, gl.triVerts);
  return Manifold(gl);
}
}  // namespace

std::vector<Manifold> archBlocks(const Mesh& mesh, const std::vector<uint8_t>& keep, const std::vector<int8_t>& side, const ShellArches& A, double wall, double step, double clear,
                                 bool guardOn) {
  const auto& P = mesh.pos;
  const auto& I = mesh.idx;
  const size_t F = I.size() / 3;
  const Bx b = bxOf(P);
  const double yc = (b.min[1] + b.max[1]) / 2;
  std::vector<uint32_t> keptIdx;
  for (size_t f = 0; f < F; ++f)
    if (keep[f]) keptIdx.insert(keptIdx.end(), {I[f * 3], I[f * 3 + 1], I[f * 3 + 2]});
  const RayCaster cast(P, keptIdx);
  const auto col = [&](double x) { return std::min(A.nx - 1, std::max(0, int(std::floor((x - A.x0) / A.h)))); };
  std::vector<Manifold> blocks;
  for (const auto& sd : A.sides)
    for (const auto& ar : sd.arches) {
      const int s = sd.s;
      std::vector<double> xs, lip;
      for (double x = ar.x0; x <= ar.x1 + 1e-9; x += step) {
        const int q = col(x);
        const float yo = sd.yOut[size_t(q)];
        double z = INFINITY;
        if (!std::isnan(yo))
          for (int t = 0; t <= 4; ++t) {
            const double y = yc + s * (double(yo) - (t / 4.0) * A.shallow);
            const auto r = cast.firstHit({x, y, b.min[2] - 1}, {0, 0, 1});
            if (r.face >= 0) z = std::min(z, b.min[2] - 1 + r.t);
          }
        if (!std::isfinite(z) || z > double(sd.edge[size_t(q)]) + A.h) z = double(sd.edge[size_t(q)]) - A.h / 2;
        if (!std::isfinite(z)) continue;  // (a column past the arch with no skin: no point there)
        xs.push_back(x);
        lip.push_back(z - clear);
      }
      if (xs.size() < 2) continue;
      const double zb = b.min[2] - 5, Hy = s > 0 ? b.max[1] + 5 - yc : yc - (b.min[1] - 5);
      manifold::SimplePolygon poly{{xs.front(), zb}, {xs.back(), zb}};
      for (long k = long(xs.size()) - 1; k >= 0; --k) poly.push_back({xs[size_t(k)], std::max(lip[size_t(k)], zb + 0.5)});
      const CrossSection cs(manifold::Polygons{poly});
      Manifold block = Manifold::Extrude(cs.ToPolygons(), Hy).Rotate(90, 0, 0).Translate({0, s > 0 ? yc + Hy : yc, 0});
      if (guardOn) {
        const Manifold g = guardFor(mesh, keep, side, sd, ar, xs, lip, wall, A, yc, b, cast);
        if (!g.IsEmpty()) block = block - g;
      }
      blocks.push_back(block);
    }
  return blocks;
}

}  // namespace anvil
