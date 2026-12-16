// Smooth scan (ported from src/geometry/denoise.ts): takes the grain out of a
// scanned surface and straightens ragged rims, without rounding creases or
// shrinking the body. As in the old code the working arrays are 32-bit floats
// and the sums are doubles, so the numbers come out the same.
#include <algorithm>
#include <cmath>
#include <unordered_set>

#include "jsmath.h"
#include "mesh.h"
#include "rays.h"
#include "skins.h"
#include "steps.h"

namespace anvil {

namespace {
constexpr double kCrease = 0.8660254037844387;  // Math.cos(30°), as JavaScript makes it
constexpr double kTurn = 0.25881904510252074;   // Math.cos(75°)
}  // namespace

StepOut applyScanSmooth(const Mesh& mesh, const nlohmann::json& params, const Tape&) {
  // Left out: the default. Present but not a number: not a valid setting.
  const auto num = [&](const char* k, double dflt) {
    if (!params.is_object() || !params.contains(k)) return dflt;
    return params[k].is_number() ? params[k].get<double>() : NAN;
  };
  const auto flag = [&](const char* k, bool dflt) {
    if (!params.is_object() || !params.contains(k)) return dflt;
    const auto& v = params[k];
    return v.is_boolean() ? v.get<bool>() : v.is_number() ? v.get<double>() != 0 : !v.is_null();
  };
  const double strength = num("strength", 4), tolerance = num("tolerance", 0.1), rim = num("rim", tolerance * 4);
  const bool edges = flag("edges", true), protect = flag("protect", false);
  if (!(strength >= 1 && strength <= 10)) throw StepError("Choose a strength from 1 to 10.");
  if (!(tolerance > 0) || !std::isfinite(tolerance)) throw StepError("Enter how far the surface may move, above 0.");
  if (!(rim > 0) || !std::isfinite(rim)) throw StepError("Enter how far the rims may move, above 0.");

  const std::vector<float>& P0 = mesh.pos;
  std::vector<float> P = P0;
  const std::vector<uint32_t>& T = mesh.idx;
  const uint32_t V = (uint32_t)(P.size() / 3), F = (uint32_t)(T.size() / 3);
  const int rounds = (int)jsRound(strength);

  // Triangles around each point.
  std::vector<uint32_t> vfStart(size_t(V) + 1, 0);
  for (uint32_t v : T) vfStart[v + 1]++;
  for (uint32_t v = 0; v < V; ++v) vfStart[v + 1] += vfStart[v];
  std::vector<uint32_t> vf(T.size()), fill(vfStart.begin(), vfStart.begin() + V);
  for (size_t i = 0; i < T.size(); ++i) vf[fill[T[i]]++] = (uint32_t)(i / 3);

  // What may not move: points on open edges, and the outside when protected.
  const auto twins = pairEdges(T, V, &P).twins;
  std::vector<uint8_t> fixed(V);
  for (size_t e = 0; e < T.size(); ++e)
    if (twins[e] < 0) fixed[T[e]] = fixed[T[e % 3 == 2 ? e - 2 : e + 1]] = 1;
  if (protect) {
    const RayCaster cast(P, T);
    const auto outer = classifySkins(P, T, cast);
    for (uint32_t f = 0; f < F; ++f)
      if (outer[f] == 1)
        for (int k = 0; k < 3; ++k) fixed[T[f * 3 + k]] = 1;
  }

  // Direction (unit normal), area and centre of each triangle, as it is now.
  std::vector<float> N(size_t(F) * 3, 0.f), A(F, 0.f), C(size_t(F) * 3, 0.f);
  const auto faceNormal = [&](uint32_t f, float* out) {
    const size_t a = size_t(T[f * 3]) * 3, b = size_t(T[f * 3 + 1]) * 3, c = size_t(T[f * 3 + 2]) * 3;
    const double ux = (double)P[b] - P[a], uy = (double)P[b + 1] - P[a + 1], uz = (double)P[b + 2] - P[a + 2];
    const double vx = (double)P[c] - P[a], vy = (double)P[c + 1] - P[a + 1], vz = (double)P[c + 2] - P[a + 2];
    const double nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const double l = jsHypot(nx, ny, nz);
    if (l > 0) {
      out[0] = (float)(nx / l);
      out[1] = (float)(ny / l);
      out[2] = (float)(nz / l);
    }
    return l / 2;
  };
  const auto faces = [&]() {
    for (uint32_t f = 0; f < F; ++f) {
      A[f] = (float)faceNormal(f, &N[size_t(f) * 3]);
      const size_t a = size_t(T[f * 3]) * 3, b = size_t(T[f * 3 + 1]) * 3, c = size_t(T[f * 3 + 2]) * 3;
      for (int k = 0; k < 3; ++k) C[size_t(f) * 3 + k] = (float)(((double)P[a + k] + P[b + k] + P[c + k]) / 3);
    }
  };
  faces();
  const std::vector<float> N0 = N, A0 = A;

  // Move point v to (x, y, z), or as near as it safely goes.
  std::vector<float> allow(V, (float)tolerance);
  float n1[3] = {0, 0, 0};
  const auto ok = [&](uint32_t v) {
    for (uint32_t i = vfStart[v]; i < vfStart[v + 1]; ++i) {
      const uint32_t f = vf[i];
      if (!(A0[f] > 0)) continue;
      const double area = faceNormal(f, n1);
      if (!(area > (double)A0[f] * 0.05) ||
          (double)n1[0] * N0[f * 3] + (double)n1[1] * N0[f * 3 + 1] + (double)n1[2] * N0[f * 3 + 2] < kTurn)
        return false;
    }
    return true;
  };
  int refused = 0;
  const auto moveTo = [&](uint32_t v, double x, double y, double z) {
    double dx = x - P0[v * 3], dy = y - P0[v * 3 + 1], dz = z - P0[v * 3 + 2];
    const double d = jsHypot(dx, dy, dz);
    if (d > allow[v]) {
      const double k = allow[v] / d;
      dx *= k;
      dy *= k;
      dz *= k;
    }
    const float ox = P[v * 3], oy = P[v * 3 + 1], oz = P[v * 3 + 2];
    double tx = P0[v * 3] + dx, ty = P0[v * 3 + 1] + dy, tz = P0[v * 3 + 2] + dz;
    for (int tries = 0; tries < 3; ++tries) {
      P[v * 3] = (float)tx;
      P[v * 3 + 1] = (float)ty;
      P[v * 3 + 2] = (float)tz;
      if (ok(v)) return;
      tx = (tx + ox) / 2;
      ty = (ty + oy) / 2;
      tz = (tz + oz) / 2;
    }
    P[v * 3] = ox;
    P[v * 3 + 1] = oy;
    P[v * 3 + 2] = oz;
    refused++;
  };

  // 1. Cleaned directions.
  const double sigma2 = 2 * 0.35 * 0.35;
  std::vector<float> M = N;
  for (int r = 0; r < rounds; ++r) {
    std::vector<float> out(size_t(F) * 3, 0.f);
    for (uint32_t f = 0; f < F; ++f) {
      const double mx = M[f * 3], my = M[f * 3 + 1], mz = M[f * 3 + 2];
      double sx = 0, sy = 0, sz = 0;
      for (int k = 0; k < 3; ++k) {
        const uint32_t v = T[f * 3 + k];
        for (uint32_t i = vfStart[v]; i < vfStart[v + 1]; ++i) {
          const uint32_t g = vf[i];
          const double dx = M[g * 3] - mx, dy = M[g * 3 + 1] - my, dz = M[g * 3 + 2] - mz;
          const double w = A[g] * jsExp(-(dx * dx + dy * dy + dz * dz) / sigma2);
          sx += w * M[g * 3];
          sy += w * M[g * 3 + 1];
          sz += w * M[g * 3 + 2];
        }
      }
      double l = jsHypot(sx, sy, sz);
      if (l == 0 || std::isnan(l)) l = 1;
      out[f * 3] = (float)(sx / l);
      out[f * 3 + 1] = (float)(sy / l);
      out[f * 3 + 2] = (float)(sz / l);
    }
    M = std::move(out);
  }

  // 2. Crease lines: points on exactly two crease edges are straightened along them.
  std::vector<uint8_t> creaseCount(V);
  std::vector<int32_t> link(size_t(V) * 2, -1);
  for (size_t e = 0; e < T.size(); ++e) {
    const int t = twins[e];
    if (t < (int)e) continue;
    const size_t f = e / 3, g = t / 3;
    if ((double)M[f * 3] * M[g * 3] + (double)M[f * 3 + 1] * M[g * 3 + 1] + (double)M[f * 3 + 2] * M[g * 3 + 2] >= kCrease) continue;
    const uint32_t a = T[e], b = T[e % 3 == 2 ? e - 2 : e + 1];
    for (const auto [p, q] : {std::pair<uint32_t, uint32_t>{a, b}, {b, a}}) {
      if (creaseCount[p] < 2) link[p * 2 + creaseCount[p]] = q;
      if (creaseCount[p] < 255) creaseCount[p]++;
    }
  }
  std::vector<uint8_t> onCrease(V);
  std::vector<uint32_t> chain;
  for (uint32_t v = 0; v < V; ++v) {
    if (!creaseCount[v]) continue;
    onCrease[v] = 1;
    if (creaseCount[v] == 2 && !fixed[v]) chain.push_back(v);
  }
  if (edges && !chain.empty()) {
    for (uint32_t v : chain) allow[v] = (float)rim;
    std::vector<float> next(chain.size() * 3);
    // Only across the line, never along it.
    const auto pass = [&](double factor) {
      for (size_t i = 0; i < chain.size(); ++i) {
        const uint32_t v = chain[i];
        const int a = link[v * 2], b = link[v * 2 + 1];
        double dx = ((double)P[a * 3] + P[b * 3]) / 2 - P[v * 3], dy = ((double)P[a * 3 + 1] + P[b * 3 + 1]) / 2 - P[v * 3 + 1],
               dz = ((double)P[a * 3 + 2] + P[b * 3 + 2]) / 2 - P[v * 3 + 2];
        const double tx = (double)P[b * 3] - P[a * 3], ty = (double)P[b * 3 + 1] - P[a * 3 + 1], tz = (double)P[b * 3 + 2] - P[a * 3 + 2];
        const double tt = tx * tx + ty * ty + tz * tz;
        const double along = tt > 0 ? (dx * tx + dy * ty + dz * tz) / tt : 0;
        dx -= along * tx;
        dy -= along * ty;
        dz -= along * tz;
        next[i * 3] = (float)(P[v * 3] + factor * dx);
        next[i * 3 + 1] = (float)(P[v * 3 + 1] + factor * dy);
        next[i * 3 + 2] = (float)(P[v * 3 + 2] + factor * dz);
      }
      for (size_t i = 0; i < chain.size(); ++i) moveTo(chain[i], next[i * 3], next[i * 3 + 1], next[i * 3 + 2]);
    };
    for (int r = 0; r < rounds * 25; ++r) {
      pass(0.5);
      pass(-0.53);
    }
    // The surface beside a rim follows it, fading over three rings.
    std::vector<float> shift(size_t(V) * 3, 0.f);
    std::vector<uint8_t> ring(V);
    for (uint32_t v : chain) {
      ring[v] = 1;
      for (int k = 0; k < 3; ++k) shift[v * 3 + k] = (float)((double)P[v * 3 + k] - P0[v * 3 + k]);
    }
    std::vector<uint32_t> front = chain;
    for (const double share : {0.7, 0.45 / 0.7, 0.2 / 0.45}) {
      OrderedMap<uint32_t, std::array<double, 4>> sums;
      for (uint32_t v : front)
        for (uint32_t i = vfStart[v]; i < vfStart[v + 1]; ++i)
          for (int k = 0; k < 3; ++k) {
            const uint32_t u = T[vf[i] * 3 + k];
            if (ring[u] || fixed[u] || onCrease[u]) continue;
            auto& e = sums[u];
            e[0] += shift[v * 3];
            e[1] += shift[v * 3 + 1];
            e[2] += shift[v * 3 + 2];
            e[3]++;
          }
      for (auto& [u, e] : sums.items) {
        ring[u] = 1;
        for (int k = 0; k < 3; ++k) shift[u * 3 + k] = (float)((e[k] / e[3]) * share);
        allow[u] = (float)(tolerance + jsHypot(shift[u * 3], shift[u * 3 + 1], shift[u * 3 + 2]));
        moveTo(u, (double)P0[u * 3] + shift[u * 3], (double)P0[u * 3 + 1] + shift[u * 3 + 1], (double)P0[u * 3 + 2] + shift[u * 3 + 2]);
        for (int k = 0; k < 3; ++k) shift[u * 3 + k] = (float)((double)P[u * 3 + k] - P0[u * 3 + k]);
      }
      front.clear();
      for (auto& [u, _] : sums.items) front.push_back(u);
    }
  }

  // 3. Points follow the cleaned directions; crease points stay where step 2 put them.
  for (int r = 0; r < rounds * 4; ++r) {
    faces();
    for (uint32_t v = 0; v < V; ++v) {
      if (fixed[v] || onCrease[v]) continue;
      const uint32_t n = vfStart[v + 1] - vfStart[v];
      if (!n) continue;
      const double x = P[v * 3], y = P[v * 3 + 1], z = P[v * 3 + 2];
      double dx = 0, dy = 0, dz = 0;
      for (uint32_t i = vfStart[v]; i < vfStart[v + 1]; ++i) {
        const uint32_t f = vf[i];
        const double mx = M[f * 3], my = M[f * 3 + 1], mz = M[f * 3 + 2];
        const double d = mx * (C[f * 3] - x) + my * (C[f * 3 + 1] - y) + mz * (C[f * 3 + 2] - z);
        dx += mx * d;
        dy += my * d;
        dz += mz * d;
      }
      moveTo(v, x + dx / n, y + dy / n, z + dz / n);
    }
  }

  // Backstop: a triangle that still turned over goes back to where it was.
  int folded = 0;
  for (int round = 0; round < 6; ++round) {
    std::unordered_set<uint32_t> back;
    for (uint32_t f = 0; f < F; ++f) {
      if (!(A0[f] > 0)) continue;
      faceNormal(f, n1);
      if ((double)n1[0] * N0[f * 3] + (double)n1[1] * N0[f * 3 + 1] + (double)n1[2] * N0[f * 3 + 2] <= 0)
        for (int k = 0; k < 3; ++k) back.insert(T[f * 3 + k]);
    }
    if (!round) folded = (int)back.size();
    if (back.empty()) break;
    for (uint32_t v : back)
      for (int k = 0; k < 3; ++k) P[v * 3 + k] = P0[v * 3 + k];
  }

  double most = 0, sum = 0;
  int moved = 0;
  for (uint32_t v = 0; v < V; ++v) {
    const double d = jsHypot((double)P[v * 3] - P0[v * 3], (double)P[v * 3 + 1] - P0[v * 3 + 1], (double)P[v * 3 + 2] - P0[v * 3 + 2]);
    if (d > 1e-6) moved++;
    sum += d;
    most = std::max(most, d);
  }
  Mesh out{std::move(P), T};
  return {std::move(out),
          {{"moved", moved}, {"most", most}, {"mean", V ? sum / V : 0.0}, {"creasePoints", edges ? (int)chain.size() : 0}, {"refused", refused}, {"restored", folded}}};
}

}  // namespace anvil
