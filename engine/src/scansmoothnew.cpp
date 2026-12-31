// Smooth scan (Anvil 2.0): takes the grain out of a scanned surface without
// rounding creases or shrinking the body, and straightens ragged rims.
// Anvil 1 treated every crease sharper than 30° as a rim and moved its points
// up to the rim limit, which on a car (panel edges, window frames, the facets
// of a low-poly model) made a grainy model worse. Here:
// 1. Bilateral normal filtering: each triangle's facing becomes the average of
//    its neighbours' weighted by how near they are and how alike they face, so
//    grain goes and a crease keeps its two sides apart.
// 2. The corners move to fit the cleaned facings (Sun et al. 2007), all at
//    once on every core, never further than the limit from where they were,
//    and never so that a triangle turns over.
// 3. Only the rims of openings and cut edges (open edges) are straightened,
//    across the rim, within the rim limit; the surface beside follows.
//
// params: strength (1-10), tolerance (mm), rim (mm), edges (straighten rims),
// protect (keep the outer skin still).
#include <algorithm>
#include <cmath>

#include <tbb/parallel_for.h>

#include "drawnarea.h"
#include "mesh.h"
#include "rays.h"
#include "skins.h"
#include "steps.h"
#include "stopjob.h"
#include "tapetouch.h"

namespace anvil {

namespace {
using V3 = std::array<double, 3>;

// only: the triangles of the area that was picked, on a body cut along its line (none: all of it).
StepOut smoothed(const Mesh& mesh, const nlohmann::json& params, const Tape& tape, const std::vector<uint8_t>* only) {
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
  const std::vector<float>& P0f = mesh.pos;
  const std::vector<uint32_t>& T = mesh.idx;
  const size_t V = P0f.size() / 3, F = T.size() / 3;
  std::vector<V3> P0(V), P(V);
  for (size_t v = 0; v < V; ++v) P0[v] = P[v] = {P0f[v * 3], P0f[v * 3 + 1], P0f[v * 3 + 2]};
  const int rounds = (int)std::floor(strength + 0.5);

  // Triangles round each corner, and each triangle's neighbours (sharing a corner).
  std::vector<std::vector<uint32_t>> vf(V);
  for (size_t f = 0; f < F; ++f)
    for (int k = 0; k < 3; ++k) vf[T[f * 3 + k]].push_back((uint32_t)f);
  std::vector<std::vector<uint32_t>> ff(F);
  tbb::parallel_for(size_t(0), F, [&](size_t f) {
    auto& n = ff[f];
    for (int k = 0; k < 3; ++k)
      for (uint32_t g : vf[T[f * 3 + k]])
        if (std::find(n.begin(), n.end(), g) == n.end()) n.push_back(g);
  });

  // What may not move: corners on open edges (they follow the rim step), and
  // the outside when protected.
  const auto twins = pairEdges(T, V, &P0f).twins;
  std::vector<uint8_t> fixed(V), onRim(V);
  for (size_t e = 0; e < T.size(); ++e)
    if (twins[e] < 0) fixed[T[e]] = onRim[T[e]] = fixed[T[e % 3 == 2 ? e - 2 : e + 1]] = onRim[T[e % 3 == 2 ? e - 2 : e + 1]] = 1;
  if (protect) {
    const RayCaster cast(P0f, T);
    const auto outer = classifySkins(P0f, T, cast);
    for (size_t f = 0; f < F; ++f)
      if (outer[f] == 1)
        for (int k = 0; k < 3; ++k) fixed[T[f * 3 + k]] = 1;
  }

  std::vector<V3> N(F), C(F), N0(F);
  std::vector<double> A(F), A0(F);
  const auto faces = [&]() {
    tbb::parallel_for(size_t(0), F, [&](size_t f) {
      const V3 &a = P[T[f * 3]], &b = P[T[f * 3 + 1]], &c = P[T[f * 3 + 2]];
      const V3 u = {b[0] - a[0], b[1] - a[1], b[2] - a[2]}, w = {c[0] - a[0], c[1] - a[1], c[2] - a[2]};
      const V3 n = {u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]};
      const double l = std::sqrt(n[0] * n[0] + n[1] * n[1] + n[2] * n[2]);
      A[f] = l / 2;
      if (l > 0) N[f] = {n[0] / l, n[1] / l, n[2] / l};
      for (int k = 0; k < 3; ++k) C[f][k] = (a[k] + b[k] + c[k]) / 3;
    });
  };
  faces();
  N0 = N, A0 = A;
  // The typical spacing of the triangles, for the nearness weight.
  double spacing = 0;
  for (size_t f = 0; f < F; ++f) spacing += std::sqrt(A[f]);
  spacing = F ? spacing / F * 1.5 : 1;

  // 1. Cleaned facings.
  // (the brush with Keep sharp edges off: facings mix across creases too, so edges soften)
  const bool keepEdges = params.is_object() && params.contains("keepEdges") ? flag("keepEdges", true) : true;
  const double sr2 = keepEdges ? 2 * 0.35 * 0.35 : 2 * 0.9 * 0.9, ss2 = 2 * spacing * spacing;
  std::vector<V3> M = N, out(F);
  for (int r = 0; r < rounds * 2; ++r) {
    stopPoint();
    tbb::parallel_for(size_t(0), F, [&](size_t f) {
      V3 s = {0, 0, 0};
      for (uint32_t g : ff[f]) {
        const double dn = (M[g][0] - M[f][0]) * (M[g][0] - M[f][0]) + (M[g][1] - M[f][1]) * (M[g][1] - M[f][1]) + (M[g][2] - M[f][2]) * (M[g][2] - M[f][2]);
        const double dc = (C[g][0] - C[f][0]) * (C[g][0] - C[f][0]) + (C[g][1] - C[f][1]) * (C[g][1] - C[f][1]) + (C[g][2] - C[f][2]) * (C[g][2] - C[f][2]);
        const double w = A[g] * std::exp(-dn / sr2 - dc / ss2);
        for (int k = 0; k < 3; ++k) s[k] += w * M[g][k];
      }
      const double l = std::sqrt(s[0] * s[0] + s[1] * s[1] + s[2] * s[2]);
      out[f] = l > 0 ? V3{s[0] / l, s[1] / l, s[2] / l} : M[f];
    });
    std::swap(M, out);
  }

  // A corner's move, clamped to its limit from where it was.
  std::vector<double> allow(V, tolerance);
  // The brush Smooth (Shape): only what was brushed (soft towards the brush's
  // edge) or selected moves; the rest is held.
  if (params.contains("strokes") || only) {
    std::vector<double> w(V, 0.0);
    if (params.contains("strokes") && params["strokes"].is_array())
      for (const auto& st : params["strokes"]) {
        const double r = st.value("radius", 0.0);
        if (!(r > 0) || !st.contains("at")) continue;
        const double ax = st["at"][0].get<double>(), ay = st["at"][1].get<double>(), az = st["at"][2].get<double>();
        for (size_t v = 0; v < V; ++v) {
          const double d2 = (P0[v][0] - ax) * (P0[v][0] - ax) + (P0[v][1] - ay) * (P0[v][1] - ay) + (P0[v][2] - az) * (P0[v][2] - az);
          if (d2 < r * r) w[v] = std::max(w[v], (1 - d2 / (r * r)) * (1 - d2 / (r * r)));
        }
      }
    if (only) {
      // (A corner on the line stays: with it a triangle outside of the area would tilt.)
      std::vector<uint8_t> beside(V, 0);
      for (size_t e = 0; e < T.size(); ++e)
        if (!(*only)[e / 3]) beside[T[e]] = 1;
      for (size_t e = 0; e < T.size(); ++e)
        if ((*only)[e / 3] && !beside[T[e]]) w[T[e]] = 1;
    }
    for (size_t v = 0; v < V; ++v) allow[v] = tolerance * w[v];
  }
  // Keep sharp edges (the brush): corners on an edge sharper than 35 degrees stay put.
  if (params.is_object() && params.contains("keepEdges") && keepEdges) {
    const double c35 = std::cos(35 * 3.14159265358979 / 180);
    for (size_t e = 0; e < T.size(); ++e) {
      const int64_t t = twins[e];
      if (t < 0 || size_t(t) < e) continue;
      const size_t f = e / 3, g = size_t(t) / 3;
      if (N0[f][0] * N0[g][0] + N0[f][1] * N0[g][1] + N0[f][2] * N0[g][2] < c35) allow[T[e]] = 0, allow[T[e % 3 == 2 ? e - 2 : e + 1]] = 0;
    }
  }
  // Masking tape: nothing under it moves (so the turned-over guard sees the real result).
  const std::vector<uint8_t> tapedV = tapeTouched(std::vector<double>(P0f.begin(), P0f.end()), T, tape);
  for (size_t v = 0; v < V; ++v)
    if (tapedV[v]) allow[v] = 0;
  const auto clamp = [&](size_t v, V3 x) {
    V3 d = {x[0] - P0[v][0], x[1] - P0[v][1], x[2] - P0[v][2]};
    const double l = std::sqrt(d[0] * d[0] + d[1] * d[1] + d[2] * d[2]);
    if (l > allow[v]) for (double& c : d) c *= allow[v] / l;
    return V3{P0[v][0] + d[0], P0[v][1] + d[1], P0[v][2] + d[2]};
  };
  // Triangles that turned over or collapsed: their corners go back a step.
  int refused = 0;
  const auto guard = [&](const std::vector<V3>& before) {
    for (int pass = 0; pass < 6; ++pass) {
      stopPoint();
      faces();
      std::vector<uint8_t> back(V);
      int bad = 0;
      for (size_t f = 0; f < F; ++f) {
        if (!(A0[f] > 0)) continue;
        if (A[f] > A0[f] * 0.05 && N[f][0] * N0[f][0] + N[f][1] * N0[f][1] + N[f][2] * N0[f][2] >= 0.26) continue;
        for (int k = 0; k < 3; ++k) back[T[f * 3 + k]] = 1;
        bad++;
      }
      if (!bad) return;
      for (size_t v = 0; v < V; ++v)
        if (back[v] && P[v] != before[v]) P[v] = before[v], refused++;
    }
  };

  // 3 (first, so the surface beside follows). Rims: chains of open edges,
  // straightened across the line only (Taubin: in and a little out).
  int rimPoints = 0;
  if (edges) {
    std::vector<std::array<int64_t, 2>> link(V, {-1, -1});
    std::vector<uint8_t> count(V);
    for (size_t e = 0; e < T.size(); ++e) {
      if (twins[e] >= 0) continue;
      const uint32_t a = T[e], b = T[e % 3 == 2 ? e - 2 : e + 1];
      for (auto [p, q] : {std::pair<uint32_t, uint32_t>{a, b}, {b, a}}) {
        if (count[p] < 2) link[p][count[p]] = q;
        if (count[p] < 255) count[p]++;
      }
    }
    std::vector<uint32_t> chain;
    for (uint32_t v = 0; v < V; ++v)
      if (count[v] == 2) chain.push_back(v), allow[v] = tapedV[v] ? 0 : rim;
    rimPoints = (int)chain.size();
    std::vector<V3> next(chain.size());
    const auto pass = [&](double factor) {
      tbb::parallel_for(size_t(0), chain.size(), [&](size_t i) {
        const uint32_t v = chain[i];
        const V3 &a = P[link[v][0]], &b = P[link[v][1]];
        V3 d = {(a[0] + b[0]) / 2 - P[v][0], (a[1] + b[1]) / 2 - P[v][1], (a[2] + b[2]) / 2 - P[v][2]};
        const V3 t = {b[0] - a[0], b[1] - a[1], b[2] - a[2]};
        const double tt = t[0] * t[0] + t[1] * t[1] + t[2] * t[2];
        const double along = tt > 0 ? (d[0] * t[0] + d[1] * t[1] + d[2] * t[2]) / tt : 0;
        for (int k = 0; k < 3; ++k) d[k] -= along * t[k];
        next[i] = clamp(v, {P[v][0] + factor * d[0], P[v][1] + factor * d[1], P[v][2] + factor * d[2]});
      });
      const std::vector<V3> before = P;
      for (size_t i = 0; i < chain.size(); ++i) P[chain[i]] = next[i];
      guard(before);
    };
    for (int r = 0; r < rounds * 25; ++r) pass(0.5), pass(-0.53);
  }

  // 2. Corners follow the cleaned facings, all at once.
  std::vector<V3> nextP(V);
  for (int r = 0; r < rounds * 4; ++r) {
    stopPoint();
    faces();
    tbb::parallel_for(size_t(0), V, [&](size_t v) {
      nextP[v] = P[v];
      if (fixed[v] || vf[v].empty()) return;
      V3 d = {0, 0, 0};
      for (uint32_t f : vf[v]) {
        const V3& m = M[f];
        const double s = m[0] * (C[f][0] - P[v][0]) + m[1] * (C[f][1] - P[v][1]) + m[2] * (C[f][2] - P[v][2]);
        for (int k = 0; k < 3; ++k) d[k] += m[k] * s;
      }
      const double n = (double)vf[v].size();
      nextP[v] = clamp(v, {P[v][0] + d[0] / n, P[v][1] + d[1] / n, P[v][2] + d[2] / n});
    });
    const std::vector<V3> before = P;
    P = nextP;
    guard(before);
  }

  Mesh outMesh;
  outMesh.pos.resize(V * 3);
  outMesh.idx = T;
  double most = 0, sum = 0;
  int moved = 0;
  for (size_t v = 0; v < V; ++v) {
    for (int k = 0; k < 3; ++k) outMesh.pos[v * 3 + k] = (float)P[v][k];
    const double d = std::sqrt((P[v][0] - P0[v][0]) * (P[v][0] - P0[v][0]) + (P[v][1] - P0[v][1]) * (P[v][1] - P0[v][1]) + (P[v][2] - P0[v][2]) * (P[v][2] - P0[v][2]));
    if (d > 1e-6) moved++;
    sum += d;
    most = std::max(most, d);
  }
  return {std::move(outMesh), {{"moved", moved}, {"most", most}, {"mean", V ? sum / V : 0.0}, {"creasePoints", rimPoints}, {"refused", refused}, {"restored", 0}}};
}
}  // namespace

StepOut applyScanSmoothNew(const Mesh& mesh, const nlohmann::json& params, const Tape& tape) {
  if (!params.is_object() || !drawn::given(params)) return smoothed(mesh, params, tape, nullptr);
  const drawn::Laid area = drawn::lay(mesh, params);
  StepOut out = smoothed(area.mesh, params, tape, &area.in);
  out.info["picked"] = std::count(area.in.begin(), area.in.end(), uint8_t(1));
  return out;
}

}  // namespace anvil
