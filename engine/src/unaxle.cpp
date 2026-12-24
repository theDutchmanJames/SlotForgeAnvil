// Remove axle ends, Anvil 2.0: the stubs some models carry in their wheel
// wells, right where the chassis's own axle goes.
//
// A wheel well with a back wall shows one flat depth from the side; an axle
// end is a round lump standing off it, near the middle of the opening. It is
// cut off flush with that wall, and on a hollow body the wall is closed
// behind it. Nothing else is touched.
#include <algorithm>
#include <array>
#include <cmath>
#include <string>
#include <vector>

#include <manifold/cross_section.h>
#include <manifold/manifold.h>
#include <tbb/parallel_for.h>

#include "mesh.h"
#include "rays.h"
#include "steps.h"
#include "unaxle.h"

namespace anvil {
Mesh finishedSolid(const manifold::Manifold& body, int& crumbs, const std::vector<manifold::Box>& regions, const Mesh* before);  // windowcut.cpp

using manifold::CrossSection;
using manifold::Manifold;
using manifold::MeshGL64;
using manifold::Polygons;

namespace {
double middle(std::vector<double> v) {
  std::nth_element(v.begin(), v.begin() + v.size() / 2, v.end());
  return v[v.size() / 2];
}
}  // namespace

bool findAxleEnd(const RayCaster& cast, double half, double floorZ, double x, double width, double top, int side, AxleEnd& out) {
  const double g = std::clamp(width / 100, 0.1, 0.4), pad = 5 * g;
  const int nx = int((width + 2 * pad) / g), nz = int((top - floorZ + pad) / g);
  if (nx < 20 || nz < 10) return false;
  const double x0 = x - width / 2 - pad, sy = side ? -1 : 1, from = half + 20;
  const auto X = [&](int i) { return x0 + (i + 0.5) * g; };
  const auto Z = [&](int k) { return floorZ + (k + 0.5) * g; };
  std::vector<double> d(size_t(nx) * nz, -1e9);  // how far out the first thing met is
  const auto id = [&](int i, int k) { return size_t(k) * nx + i; };
  tbb::parallel_for(0, nz, [&](int k) {
    for (int i = 0; i < nx; ++i) {
      const double t = cast.first({X(i), sy * from, Z(k)}, {0, -sy, 0});
      if (std::isfinite(t)) d[id(i, k)] = from - t;
    }
  });
  // The back wall: the depth most of the well shows.
  const double deepest = 0.15 * half, bin = std::max(0.2, 0.01 * half);
  std::vector<int> count(size_t(half / bin) + 2, 0);
  int well = 0;
  for (const double v : d)
    if (v > deepest && v < 0.9 * half) ++count[size_t(v / bin)], ++well;
  if (well < 0.15 * nx * nz) return false;
  size_t at = 0;
  for (size_t i = 0; i + 1 < count.size(); ++i)
    if (count[i] + count[i + 1] > count[at] + count[at + 1]) at = i;
  if (count[at] + count[at + 1] < 0.35 * well) return false;
  // The wall's own plane, |y| = a + b x + c z.
  std::array<double, 3> pl{(at + 1) * bin, 0, 0};
  const auto wall = [&](double px, double pz) { return pl[0] + pl[1] * (px - x) + pl[2] * (pz - floorZ); };
  for (int round = 0; round < 6; ++round) {
    const double lim = round < 2 ? 1.5 * bin : 0.1;
    double A[3][4] = {};
    int n = 0;
    for (int k = 0; k < nz; ++k)
      for (int i = 0; i < nx; ++i) {
        const double v = d[id(i, k)];
        if (std::fabs(v - wall(X(i), Z(k))) > lim) continue;
        const double f[3] = {1, X(i) - x, Z(k) - floorZ};
        for (int p = 0; p < 3; ++p) {
          for (int q = 0; q < 3; ++q) A[p][q] += f[p] * f[q];
          A[p][3] += f[p] * v;
        }
        ++n;
      }
    if (n < 50) return false;
    for (int p = 0; p < 3; ++p) {
      for (int q = 0; q < 3; ++q) {
        if (q == p || std::fabs(A[p][p]) < 1e-12) continue;
        const double m = A[q][p] / A[p][p];
        for (int r = p; r < 4; ++r) A[q][r] -= m * A[p][r];
      }
    }
    for (int p = 0; p < 3; ++p) pl[p] = std::fabs(A[p][p]) < 1e-12 ? 0 : A[p][3] / A[p][p];
  }
  // What stands off it, in one patch: near the middle, clear of the opening's edge.
  const double off = std::max(0.15, 0.006 * half);
  std::vector<uint8_t> seen(d.size(), 0);
  std::vector<size_t> stub;
  double far = 0;
  for (size_t s = 0; s < d.size(); ++s) {
    if (seen[s] || d[s] < wall(X(int(s % nx)), Z(int(s / nx))) + off) continue;
    std::vector<size_t> patch{s};
    seen[s] = 1;
    bool edge = false;
    int i0 = nx, i1 = 0, k0 = nz, k1 = 0;
    double most = 0;
    for (size_t p = 0; p < patch.size(); ++p) {
      const int i = int(patch[p] % nx), k = int(patch[p] / nx);
      i0 = std::min(i0, i), i1 = std::max(i1, i), k0 = std::min(k0, k), k1 = std::max(k1, k);
      most = std::max(most, d[patch[p]] - wall(X(i), Z(k)));
      if (i == 0 || i == nx - 1 || k == nz - 1) edge = true;
      for (const auto& [a, b] : {std::pair{i - 1, k}, {i + 1, k}, {i, k - 1}, {i, k + 1}}) {
        if (a < 0 || b < 0 || a >= nx || b >= nz) continue;
        const size_t q = id(a, b);
        if (!seen[q] && d[q] >= wall(X(a), Z(b)) + off) seen[q] = 1, patch.push_back(q);
      }
    }
    const double w = (i1 - i0 + 1) * g, h = (k1 - k0 + 1) * g, mid = (X(i0) + X(i1)) / 2;
    if (edge || w > 0.75 * width || h > 0.75 * width || w < 0.04 * width || h < 0.04 * width || std::fabs(mid - x) > 0.25 * width || most < 0.08 * width) continue;
    stub.insert(stub.end(), patch.begin(), patch.end());
    far = std::max(far, most);
  }
  if (stub.empty()) return false;
  out = {};
  out.side = side, out.g = g, out.far = far, out.plane = pl, out.x = x, out.floorZ = floorZ;
  std::vector<uint8_t> on(d.size(), 0);
  for (const size_t s : stub) on[s] = 1;
  // Where the wall ends below (an axle end may hang under it), and how thick it is.
  std::vector<double> ends, thick;
  for (int i = 0; i < nx; ++i) {
    bool beside = false;
    for (int a = std::max(0, i - 12); a <= std::min(nx - 1, i + 12) && !beside; ++a)
      for (int k = 0; k < nz && !beside; ++k) beside = on[id(a, k)];
    if (!beside) continue;
    for (int k = 0; k < nz; ++k) {
      if (on[id(i, k)]) break;
      if (std::fabs(d[id(i, k)] - wall(X(i), Z(k))) > off) continue;
      ends.push_back(floorZ + k * g);
      break;
    }
    for (int k = 0; k < nz; k += 4) {
      if (std::fabs(d[id(i, k)] - wall(X(i), Z(k))) > off) continue;
      const double t = cast.first({X(i), sy * (d[id(i, k)] - 1e-3), Z(k)}, {0, -sy, 0});
      thick.push_back(std::isfinite(t) ? t : 1e9);
    }
  }
  out.wallEnd = ends.empty() ? floorZ : middle(ends);
  out.thick = thick.empty() ? 1e9 : middle(thick);
  // How far down the closed wall goes, per column: to the underside of the
  // floor just behind it, else to where the wall beside it ends.
  std::vector<double> low(nx, out.wallEnd);
  if (out.thick < 3)
    for (int i = 0; i < nx; ++i) {
      const double y = wall(X(i), floorZ) - out.thick - 0.5, t = cast.first({X(i), sy * y, floorZ - 5}, {0, 0, 1});
      if (std::isfinite(t) && floorZ - 5 + t < out.wallEnd + 1.5) low[i] = floorZ - 5 + t;
    }
  // Its outline, in rows, and the part of it to close.
  const auto rowsOf = [&](std::vector<std::array<double, 3>>& rows, auto has) {
    for (int k = 0; k < nz; ++k)
      for (int i = 0; i < nx; ++i) {
        if (!has(i, k)) continue;
        int e = i;
        while (e + 1 < nx && has(e + 1, k)) ++e;
        rows.push_back({x0 + i * g, x0 + (e + 1) * g, floorZ + k * g});
        i = e;
      }
  };
  rowsOf(out.rows, [&](int i, int k) { return on[id(i, k)] != 0; });
  rowsOf(out.shut, [&](int i, int k) { return on[id(i, k)] && Z(k) >= low[i]; });
  return true;
}

StepOut applyUnaxle(const Mesh& mesh, const nlohmann::json& params, const Tape&) {
  const RayCaster cast(mesh.pos, mesh.idx);
  MeshGL64 gl;
  gl.numProp = 3;
  gl.vertProperties.assign(mesh.pos.begin(), mesh.pos.end());
  gl.triVerts.assign(mesh.idx.begin(), mesh.idx.end());
  gl = gl.Merge();  // (it hands back the joined mesh)
  const Manifold body(gl);
  if (body.Status() != Manifold::Error::NoError || body.IsEmpty()) throw StepError("This body is not closed yet: close its holes first (Repair), then remove the axle ends.");
  const manifold::Box b = body.BoundingBox();
  const double half = std::max(std::fabs(b.min.y), std::fabs(b.max.y));
  std::vector<Manifold> cuts{body}, plates;
  std::vector<manifold::Box> regions;
  int removed = 0;
  for (const auto& a : params.value("arches", nlohmann::json::array()))
    for (int side = 0; side < 2; ++side) {
      AxleEnd e;
      if (!findAxleEnd(cast, half, b.min.z, a["x"].get<double>(), a["width"].get<double>(), a["top"].get<double>(), side, e)) continue;
      const bool hollow = e.thick < 3;
      std::vector<CrossSection> all, shut;
      const auto bar = [&](const std::array<double, 3>& r) { return CrossSection::Square({r[1] - r[0], e.g * 1.001}).Translate({r[0], r[2]}); };
      for (const auto& r : e.rows) all.push_back(bar(r));
      for (const auto& r : e.shut) shut.push_back(bar(r));
      // Built lying down (x, z, out), then stood up on its side of the car.
      const auto slab = [&](const CrossSection& s, double lo, double hi) {
        const double sy = side ? -1 : 1;
        return Manifold::Extrude(s.ToPolygons(), hi - lo)
            .Warp([&](manifold::vec3& p) { p.z += lo + e.plane[0] + e.plane[1] * (p.x - e.x) + e.plane[2] * (p.y - e.floorZ); })
            .Transform(manifold::mat3x4({1, 0, 0}, {0, 0, 1}, {0, sy, 0}, {0, 0, 0}));
      };
      const CrossSection outline = CrossSection::BatchBoolean(all, manifold::OpType::Add);
      const Manifold cut = slab(outline.Offset(1.5 * e.g + 0.1, CrossSection::JoinType::Round), 0.01, e.far + 1);
      if (cut.IsEmpty()) continue;
      cuts.push_back(cut);
      regions.push_back(cut.BoundingBox());
      if (!shut.empty()) {
        const Manifold plate = slab(CrossSection::BatchBoolean(shut, manifold::OpType::Add), -(hollow ? std::max(e.thick, 0.6) : 0.6), 0);
        if (!plate.IsEmpty()) plates.push_back(plate), regions.push_back(plate.BoundingBox());
      }
      ++removed;
    }
  if (!removed) throw StepError("No axle ends were found in the wheel wells.");
  Manifold all = Manifold::BatchBoolean(cuts, manifold::OpType::Subtract);
  plates.insert(plates.begin(), all);
  all = Manifold::BatchBoolean(plates, manifold::OpType::Add);
  if (all.Status() != Manifold::Error::NoError || all.IsEmpty()) throw StepError("The axle ends could not be cut away.");
  int crumbs = 0;
  Mesh m = finishedSolid(all, crumbs, regions, &mesh);
  return {std::move(m), {{"removed", removed}, {"crumbs", crumbs}, {"warnings", nlohmann::json::array()}}};
}

}  // namespace anvil
