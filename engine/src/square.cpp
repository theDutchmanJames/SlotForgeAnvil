// Square a car up (Scale > Orient, Anvil 2.0): the fine turn, tilt and lean
// that make it stand straight, for a car already pointing roughly the right
// way (length along X, width along Y, roof up Z).
//  - Sideways: the car's own mirror plane is made the XZ plane (symmetry.cpp).
//  - Pitch: the car rests on a table the way it would really rest: on the
//    bottom of its side outline's convex hull, the edge under its middle.
#include <algorithm>
#include <array>
#include <cmath>
#include <vector>

#include "mesh.h"
#include "queries.h"
#include "steps.h"

namespace anvil {

namespace {

using M3 = std::array<std::array<double, 3>, 3>;
M3 mul(const M3& A, const M3& B) {
  M3 C{};
  for (int r = 0; r < 3; ++r)
    for (int c = 0; c < 3; ++c) C[r][c] = A[r][0] * B[0][c] + A[r][1] * B[1][c] + A[r][2] * B[2][c];
  return C;
}

// The smallest rotation taking unit vector a to unit vector b (Rodrigues).
M3 rotationTo(const std::array<double, 3>& a, const std::array<double, 3>& b) {
  const double k[3] = {a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]};
  const double s = std::sqrt(k[0] * k[0] + k[1] * k[1] + k[2] * k[2]), c = a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  M3 R{{{1, 0, 0}, {0, 1, 0}, {0, 0, 1}}};
  if (s < 1e-12) return R;
  const double x = k[0] / s, y = k[1] / s, z = k[2] / s, t = 1 - c;
  R = {{{c + x * x * t, x * y * t - z * s, x * z * t + y * s},
        {y * x * t + z * s, c + y * y * t, y * z * t - x * s},
        {z * x * t - y * s, z * y * t + x * s, c + z * z * t}}};
  return R;
}

}  // namespace

QueryOut squareCar(const Mesh& mesh, const nlohmann::json& params) {
  const std::vector<float>& P = mesh.pos;
  const size_t V = P.size() / 3;
  // 1. Sideways: the mirror plane's normal to +Y.
  const nlohmann::json plane = bestMirrorPlane(mesh, 4000);
  const double t = plane["turn"].get<double>() * 3.141592653589793 / 180, f = plane["tilt"].get<double>() * 3.141592653589793 / 180;
  const M3 R1 = rotationTo({-std::sin(t), std::cos(t) * std::cos(f), std::cos(t) * std::sin(f)}, {0, 1, 0});
  // 2. Pitch: the side outline (X, Z) after step 1, its lower convex hull, and
  //    the hull edge under the surface's middle.
  std::vector<std::array<double, 2>> pts;
  pts.reserve(V);
  for (size_t v = 0; v < V; ++v) {
    const double x = P[v * 3], y = P[v * 3 + 1], z = P[v * 3 + 2];
    pts.push_back({R1[0][0] * x + R1[0][1] * y + R1[0][2] * z, R1[2][0] * x + R1[2][1] * y + R1[2][2] * z});
  }
  double mid = 0, area = 0;
  for (size_t i = 0; i + 2 < mesh.idx.size(); i += 3) {
    const float* a = &P[size_t(mesh.idx[i]) * 3];
    const float* b = &P[size_t(mesh.idx[i + 1]) * 3];
    const float* c = &P[size_t(mesh.idx[i + 2]) * 3];
    const double u[3] = {b[0] - a[0], b[1] - a[1], b[2] - a[2]}, w[3] = {c[0] - a[0], c[1] - a[1], c[2] - a[2]};
    const double ar = std::sqrt(std::pow(u[1] * w[2] - u[2] * w[1], 2) + std::pow(u[2] * w[0] - u[0] * w[2], 2) + std::pow(u[0] * w[1] - u[1] * w[0], 2)) / 2;
    const double cx = (a[0] + b[0] + c[0]) / 3, cy = (a[1] + b[1] + c[1]) / 3, cz = (a[2] + b[2] + c[2]) / 3;
    mid += ar * (R1[0][0] * cx + R1[0][1] * cy + R1[0][2] * cz);
    area += ar;
  }
  mid = area > 0 ? mid / area : 0;
  // Only the front and rear zones (where the wheels or the ends of the sills
  // are): the line resting on both is the bridge of their lower hull.
  const Bounds b = boundsOf(P);
  const double zone = 0.35 * b.size[0];
  std::vector<std::array<double, 2>> ends;
  double lo = INFINITY, hi = -INFINITY;
  for (const auto& p : pts) lo = std::min(lo, p[0]), hi = std::max(hi, p[0]);
  for (const auto& p : pts)
    if (p[0] <= lo + zone || p[0] >= hi - zone) ends.push_back(p);
  std::sort(ends.begin(), ends.end());
  std::vector<std::array<double, 2>> hull;  // lower hull, left to right
  for (const auto& p : ends) {
    while (hull.size() >= 2) {
      const auto& a = hull[hull.size() - 2];
      const auto& c = hull.back();
      if ((c[0] - a[0]) * (p[1] - a[1]) - (c[1] - a[1]) * (p[0] - a[0]) <= 0) hull.pop_back();
      else break;
    }
    hull.push_back(p);
  }
  double pitch = 0, span = 0;
  for (size_t i = 0; i + 1 < hull.size(); ++i)
    if (hull[i][0] <= lo + zone && hull[i + 1][0] >= hi - zone) {
      span = hull[i + 1][0] - hull[i][0];
      pitch = std::atan2(hull[i + 1][1] - hull[i][1], span);  // the line rises by this towards +X
      break;
    }
  (void)mid;
  if (std::fabs(pitch) > 0.35) pitch = 0;
  const std::string level = params.is_object() && params.contains("level") && params["level"].is_string() ? params["level"].get<std::string>() : "resting";
  if (level == "keep") pitch = 0;
  // Turning about Y by +pitch levels an edge that rises towards +X.
  const double cp = std::cos(pitch), sp = std::sin(pitch);
  const M3 R2{{{cp, 0, sp}, {0, 1, 0}, {-sp, 0, cp}}};
  const M3 R = mul(R2, R1);
  nlohmann::json m = nlohmann::json::array();
  for (const auto& row : R) m.push_back({row[0], row[1], row[2]});
  return {{{"matrix", m}, {"resting", span}, {"mirror", plane["atBest"]["most"]}, {"pitch", pitch * 180 / 3.141592653589793}}, {}};
}

}  // namespace anvil
