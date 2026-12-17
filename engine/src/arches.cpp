// Where the wheel arches are (Chassis menu, Anvil 2.0). Anvil 1 took the
// lowest corner near each side along the car, so a wheel-well liner, an
// interior or the underbody seen through an arch hid it. Here the body is
// looked at from each side with rays: on the side panel a ray stops near the
// body's outside; through an arch it goes deep (to the liner, the interior)
// or right through. An arch is a deep region rising from the bottom edge of
// the side; its middle is where a circle fits its outline best.
#include <algorithm>
#include <array>
#include <cmath>
#include <vector>

#include <tbb/parallel_for.h>

#include "mesh.h"
#include "queries.h"
#include "rays.h"

namespace anvil {

namespace {

struct Run {
  int s, e;      // columns
  double top;    // highest point of the opening (mm above the bottom)
};

// Kasa circle fit: the centre x of the circle through the outline points.
double circleX(const std::vector<std::array<double, 2>>& pts, double fallback) {
  if (pts.size() < 5) return fallback;
  double sx = 0, sz = 0, sxx = 0, szz = 0, sxz = 0, sxr = 0, szr = 0, sr = 0;
  const double n = (double)pts.size();
  for (const auto& p : pts) {
    const double r = p[0] * p[0] + p[1] * p[1];
    sx += p[0], sz += p[1], sxx += p[0] * p[0], szz += p[1] * p[1], sxz += p[0] * p[1], sxr += p[0] * r, szr += p[1] * r, sr += r;
  }
  // Solve [sxx sxz sx; sxz szz sz; sx sz n] [a b c] = [sxr szr sr]; centre (a/2, b/2).
  const double A[3][4] = {{sxx, sxz, sx, sxr}, {sxz, szz, sz, szr}, {sx, sz, n, sr}};
  double M[3][4];
  for (int i = 0; i < 3; ++i)
    for (int j = 0; j < 4; ++j) M[i][j] = A[i][j];
  for (int c = 0; c < 3; ++c) {
    int piv = c;
    for (int r = c + 1; r < 3; ++r)
      if (std::fabs(M[r][c]) > std::fabs(M[piv][c])) piv = r;
    if (std::fabs(M[piv][c]) < 1e-12) return fallback;
    for (int j = 0; j < 4; ++j) std::swap(M[c][j], M[piv][j]);
    for (int r = 0; r < 3; ++r) {
      if (r == c) continue;
      const double f = M[r][c] / M[c][c];
      for (int j = 0; j < 4; ++j) M[r][j] -= f * M[c][j];
    }
  }
  const double cx = M[0][3] / M[0][0] / 2;
  return std::isfinite(cx) ? cx : fallback;
}

}  // namespace

QueryOut findArchesNew(const Mesh& mesh, const nlohmann::json&) {
  const std::vector<float>& pos = mesh.pos;
  const Bounds b = boundsOf(pos);
  const double L = b.size[0], W = b.size[1], H = b.size[2];
  const RayCaster cast(pos, mesh.idx);
  const int nx = 360, nz = 140;
  const double zTop = b.min[2] + 0.75 * H;
  const double dx = L / nx, dz = (zTop - b.min[2]) / nz;
  // Depth of the first surface seen from each side, for each column and row.
  std::vector<double> depth[2];
  for (int side = 0; side < 2; ++side) {
    depth[side].assign(size_t(nx) * nz, INFINITY);
    const double sy = side == 0 ? 1 : -1;
    tbb::parallel_for(0, nx, [&](int i) {
      const double x = b.min[0] + (i + 0.5) * dx;
      for (int k = 0; k < nz; ++k) {
        const double z = b.min[2] + (k + 0.5) * dz;
        const double t = cast.first({x, sy * (W / 2 + 1), z}, {0, -sy, 0});
        depth[side][size_t(i) * nz + k] = t;  // from just outside the body's widest point
      }
    });
  }
  nlohmann::json arches = nlohmann::json::array();
  // For each side: the side panel's outside in each column (the least depth
  // over the lower body), and how high the opening rises from the bottom.
  std::vector<double> rise(nx, 0);
  for (int side = 0; side < 2; ++side)
    for (int i = 0; i < nx; ++i) {
      double outside = INFINITY;
      for (int k = 0; k < nz; ++k) outside = std::min(outside, depth[side][size_t(i) * nz + k]);
      if (!std::isfinite(outside)) {
        rise[i] = std::max(rise[i], zTop - b.min[2]);  // nothing of the body here at all
        continue;
      }
      // Open: seen deeper than the side panel by a good part of the half width.
      const double deep = outside + std::max(0.12 * W, 2 * dz);
      // The body's bottom in this column: the lowest row with any surface near the outside.
      int bottom = 0;
      while (bottom < nz && depth[side][size_t(i) * nz + bottom] > deep) ++bottom;
      // From there up: rows that are open (deep). The opening's height over the lowest
      // point of the whole body counts: an arch rises well above the sills.
      int k = 0;
      while (k < nz && depth[side][size_t(i) * nz + k] > deep) ++k;
      (void)bottom;
      rise[i] = std::max(rise[i], k * dz);
    }
  // Runs of columns where the opening rises clearly above the sills.
  double sill = 0;
  {
    std::vector<double> r = rise;
    std::sort(r.begin(), r.end());
    sill = r[r.size() / 4];  // most of the length is sill or bumper
  }
  std::vector<Run> runs;
  const double need = sill + 0.12 * H;
  // An opening that runs on into the open end of a car (a race car's open tail)
  // is split at a deep dip: an arch, then the end.
  const auto addRun = [&](int s0, int e0) {
    std::vector<std::pair<int, int>> parts{{s0, e0}};
    for (bool split = true; split;) {
      split = false;
      for (size_t p = 0; p < parts.size() && !split; ++p) {
        auto [ps, pe] = parts[p];
        for (int i = ps + 2; i <= pe - 2; ++i) {
          if (!(rise[i] <= rise[i - 1] && rise[i] <= rise[i + 1])) continue;
          double left = 0, right = 0;
          for (int j = ps; j < i; ++j) left = std::max(left, rise[j]);
          for (int j = i + 1; j <= pe; ++j) right = std::max(right, rise[j]);
          if (rise[i] < 0.6 * std::min(left, right) && (i - ps) * dx >= 0.04 * L && (pe - i) * dx >= 0.04 * L) {
            parts[p] = {ps, i - 1};
            parts.insert(parts.begin() + p + 1, {i + 1, pe});
            split = true;
            break;
          }
        }
      }
    }
    for (auto [ps, pe] : parts) {
      if ((pe - ps + 1) * dx < 0.05 * L || ps == 0 || pe == nx - 1) continue;  // too short, or the very end of the car
      double top = 0;
      for (int j = ps; j <= pe; ++j) top = std::max(top, rise[j]);
      runs.push_back({ps, pe, top});
    }
  };
  int s = -1;
  for (int i = 0; i <= nx; ++i) {
    const bool open = i < nx && rise[i] > need;
    if (open && s < 0) s = i;
    if (!open && s >= 0) addRun(s, i - 1), s = -1;
  }
  // The two largest openings (width times height) whose axles are a believable wheelbase apart.
  std::sort(runs.begin(), runs.end(), [&](const Run& a, const Run& c) { return (a.e - a.s + 1) * a.top > (c.e - c.s + 1) * c.top; });
  std::vector<Run> pick;
  for (size_t i = 0; i < runs.size() && pick.empty(); ++i)
    for (size_t j = i + 1; j < runs.size(); ++j) {
      const double xi = (runs[i].s + runs[i].e) / 2.0 * dx, xj = (runs[j].s + runs[j].e) / 2.0 * dx;
      if (std::fabs(xi - xj) > 0.35 * L && std::fabs(xi - xj) < 0.85 * L) {
        pick = {runs[i], runs[j]};
        break;
      }
    }
  if (pick.empty() && !runs.empty()) pick = {runs[0]};
  std::sort(pick.begin(), pick.end(), [](const Run& a, const Run& c) { return a.s < c.s; });
  for (const Run& r : pick) {
    const double x0 = b.min[0] + r.s * dx, x1 = b.min[0] + (r.e + 1) * dx;
    // The arch's outline (its top edge in each column, above the sill) and the circle through it.
    std::vector<std::array<double, 2>> outline;
    for (int i = r.s; i <= r.e; ++i)
      if (rise[i] > sill + 0.05 * H) outline.push_back({b.min[0] + (i + 0.5) * dx, b.min[2] + rise[i]});
    double cx = circleX(outline, (x0 + x1) / 2);
    if (cx < x0 || cx > x1) cx = (x0 + x1) / 2;
    // Half the body's width there: the outside of the side panel, either side.
    double half = 0;
    for (int side = 0; side < 2; ++side)
      for (int i = r.s; i <= r.e; ++i)
        for (int k = 0; k < nz; ++k) {
          const double t = depth[side][size_t(i) * nz + k];
          if (std::isfinite(t)) half = std::max(half, W / 2 + 1 - t);
        }
    arches.push_back({{"x", cx}, {"width", x1 - x0}, {"top", b.min[2] + r.top}, {"halfWidth", half}});
  }
  return {{{"arches", arches}, {"sill", sill}}, {}};
}

}  // namespace anvil
