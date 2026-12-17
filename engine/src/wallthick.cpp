// Wall thickness at every corner (Thickness view, Paint thickness, the
// Hollow panels): inwards along the corner's facing to the far side of the
// wall. Anvil 1's way (src/geometry/shell.ts wallThickness), on every core:
// - the far side is the first surface facing the way the ray goes (where it
//   leaves the material); a surface facing back is a fold of the same side
//   and is looked through;
// - where inner walls meet in the middle of a solid part, the ray looks
//   through the meeting point;
// - on a sharp edge (a rim) straight in from each face round it too, and the
//   larger of their middle and the corner's own facing.
#include <algorithm>
#include <cmath>
#include <vector>

#include <tbb/parallel_for.h>

#include "mesh.h"
#include "protocol.h"
#include "queries.h"
#include "rays.h"

namespace anvil {

namespace {
constexpr double kMeeting = 0.06;  // two inner walls closer than this have met in the middle of a solid part
}

QueryOut wallThicknessMap(const Mesh& mesh, const nlohmann::json&) {
  const std::vector<float>& P = mesh.pos;
  const std::vector<uint32_t>& T = mesh.idx;
  const size_t V = P.size() / 3, F = T.size() / 3;
  std::vector<Vec3> fn(F, Vec3{0, 0, 0});
  std::vector<double> normals(V * 3, 0);
  std::vector<uint32_t> start(V + 1, 0);
  for (size_t f = 0; f < F; ++f) {
    const float* a = &P[size_t(T[f * 3]) * 3];
    const float* b = &P[size_t(T[f * 3 + 1]) * 3];
    const float* c = &P[size_t(T[f * 3 + 2]) * 3];
    const double u[3] = {double(b[0]) - a[0], double(b[1]) - a[1], double(b[2]) - a[2]}, w[3] = {double(c[0]) - a[0], double(c[1]) - a[1], double(c[2]) - a[2]};
    const double n[3] = {u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]};
    const double l = std::sqrt(n[0] * n[0] + n[1] * n[1] + n[2] * n[2]);
    if (l > 0) {
      fn[f] = {n[0] / l, n[1] / l, n[2] / l};
      // Area-weighted (the cross product is twice the area times the unit normal).
      for (int k = 0; k < 3; ++k)
        for (int c2 = 0; c2 < 3; ++c2) normals[size_t(T[f * 3 + k]) * 3 + c2] += fn[f][c2] * l / 2;
    }
    for (int k = 0; k < 3; ++k) start[T[f * 3 + k] + 1]++;
  }
  for (size_t v = 0; v < V; ++v) start[v + 1] += start[v];
  std::vector<uint32_t> ring(F * 3), at(start.begin(), start.end() - 1);
  for (size_t f = 0; f < F; ++f)
    for (int k = 0; k < 3; ++k) ring[at[T[f * 3 + k]]++] = (uint32_t)f;
  const RayCaster cast(P, T);
  const Bounds bb = boundsOf(P);
  const double eps = std::sqrt(bb.size[0] * bb.size[0] + bb.size[1] * bb.size[1] + bb.size[2] * bb.size[2]) * 1e-5;
  const auto dot = [](const Vec3& a, const Vec3& b) { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; };
  // A hit, and whether its surface faces the way the ray goes.
  struct Seen {
    double t;
    bool leaves;
  };
  const auto look = [&](const Vec3& q, const Vec3& d, Seen& s) {
    const RayCaster::Hit h = cast.firstHit(q, d);
    if (h.face < 0 || !std::isfinite(h.t)) return false;
    s = {h.t, dot(fn[h.face], d) > 0};
    return true;
  };
  const auto through = [&](const Vec3& p, const Vec3& d) {
    Vec3 q{p[0] + d[0] * eps, p[1] + d[1] * eps, p[2] + d[2] * eps};
    double total = eps;
    const auto step = [&](double t) {
      total += t + eps;
      for (int c = 0; c < 3; ++c) q[c] += d[c] * (t + eps);
    };
    for (int i = 0; i < 8; ++i) {
      Seen hit;
      if (!look(q, d, hit)) return i ? total : INFINITY;
      step(hit.t);
      if (!hit.leaves) continue;
      Seen behind;
      if (!look(q, d, behind)) return total;
      if (behind.t > kMeeting && !behind.leaves) return total;
      if (behind.leaves && behind.t > 4) return total;
      step(behind.t);
      if (behind.leaves) {
        Seen next;
        if (!look(q, d, next) || !next.leaves || next.t > kMeeting) return total;
      }
    }
    return total;
  };
  std::vector<float> out(V, INFINITY);
  tbb::parallel_for(size_t(0), V, [&](size_t v) {
    const double l = std::sqrt(normals[v * 3] * normals[v * 3] + normals[v * 3 + 1] * normals[v * 3 + 1] + normals[v * 3 + 2] * normals[v * 3 + 2]);
    if (!(l > 0)) return;
    const Vec3 d{-normals[v * 3] / l, -normals[v * 3 + 1] / l, -normals[v * 3 + 2] / l};
    const Vec3 p{P[v * 3], P[v * 3 + 1], P[v * 3 + 2]};
    bool sharp = false;
    for (uint32_t a = start[v]; a < start[v + 1] && !sharp; ++a)
      if (-dot(fn[ring[a]], d) < 0.7) sharp = true;
    std::vector<double> each;
    if (sharp) {
      std::vector<Vec3> seen;
      for (uint32_t a = start[v]; a < start[v + 1]; ++a) {
        const Vec3 m{-fn[ring[a]][0], -fn[ring[a]][1], -fn[ring[a]][2]};
        if (!(m[0] || m[1] || m[2])) continue;
        bool same = false;
        for (const Vec3& s2 : seen) same |= dot(s2, m) > 0.98;
        if (same) continue;
        seen.push_back(m);
        each.push_back(through(p, m));
      }
    }
    const double straight = through(p, d);
    if (!each.empty()) {
      std::sort(each.begin(), each.end());
      out[v] = (float)std::max(straight, each[(each.size() - 1) / 2]);
    } else out[v] = (float)straight;
  });
  QueryOut r;
  r.value = nlohmann::json::object();
  r.buffers.push_back(bufferOf(out));
  return r;
}

}  // namespace anvil
