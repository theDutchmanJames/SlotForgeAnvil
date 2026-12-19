// Stretch, Anvil 2.0: the body made longer between the wheel arches, or wider,
// without spoiling its shape.
//
// Along the car: Anvil 1 moved everything between the arches evenly, so the
// doors, windows and badges in between got longer with it. Here the length
// goes in where the body is plainest: the body's detail (creases, panel lines,
// window and door edges) is measured along the car, and each slice takes a
// share of the stretch the plainer it is. The ends ease in, so there is no
// kink, and the arches stay exactly their shape: they only move.
//
// Across the car: the whole body (as Anvil 1), only the middle (a strip down
// the centre line: the sides, wings, arches and windows keep their shape), or
// only the wings round the arches (flares; the cabin stays as it is).
//
// A step saved by Anvil 1 (no "where" or "widen") is handed back to the page,
// so an old project builds exactly as before.
#include <algorithm>
#include <array>
#include <cmath>
#include <map>
#include <vector>

#include <tbb/parallel_for.h>

#include "steps.h"

namespace anvil {
namespace {

// Displacement share across a zone, as Anvil 1's blend: eases in and out over
// the first and last fifth, straight in between.
double blend(double s) {
  const double e = 0.2;
  if (s <= 0) return 0;
  if (s >= 1) return 1;
  const double slope = 1 / (1 - e);
  if (s < e) return slope * s * s / (2 * e);
  if (s > 1 - e) return 1 - slope * (1 - s) * (1 - s) / (2 * e);
  return slope * (s - e / 2);
}

// A 0..1 ramp with zero slope at both ends.
double smooth01(double s) {
  s = std::clamp(s, 0.0, 1.0);
  return s * s * (3 - 2 * s);
}

struct V3 {
  double x, y, z;
};
V3 sub(V3 a, V3 b) { return {a.x - b.x, a.y - b.y, a.z - b.z}; }
V3 cross(V3 a, V3 b) { return {a.y * b.z - a.z * b.y, a.z * b.x - a.x * b.z, a.x * b.y - a.y * b.x}; }
double len(V3 a) { return std::sqrt(a.x * a.x + a.y * a.y + a.z * a.z); }

StepOut handBack(const Mesh& mesh, const char* why) { return {mesh, {{"fallback", true}, {"why", why}}}; }

// How much detail the body has along the car, per slice of width `bin` over
// [from, to]: every edge adds its length times how sharply it bends (an open
// edge, such as a window's, counts as a right angle), by how far it runs
// across the car rather than along it.
std::vector<double> detailAlong(const Mesh& m, double from, double to, double bin) {
  const size_t n = std::max<size_t>(1, (size_t)std::ceil((to - from) / bin));
  std::vector<double> d(n, 0.0);
  const auto& p = m.pos;
  const auto& ix = m.idx;
  const size_t F = m.faceCount();
  std::vector<V3> fn(F);
  for (size_t f = 0; f < F; f++) {
    const uint32_t a = ix[3 * f], b = ix[3 * f + 1], c = ix[3 * f + 2];
    const V3 A{p[3 * a], p[3 * a + 1], p[3 * a + 2]}, B{p[3 * b], p[3 * b + 1], p[3 * b + 2]}, C{p[3 * c], p[3 * c + 1], p[3 * c + 2]};
    V3 nn = cross(sub(B, A), sub(C, A));
    const double l = len(nn);
    fn[f] = l > 0 ? V3{nn.x / l, nn.y / l, nn.z / l} : V3{0, 0, 0};
  }
  std::map<uint64_t, std::pair<int64_t, int64_t>> edges;  // (lo, hi) → its two faces
  for (size_t f = 0; f < F; f++)
    for (int k = 0; k < 3; k++) {
      const uint32_t a = ix[3 * f + k], b = ix[3 * f + (k + 1) % 3];
      const uint64_t key = (uint64_t)std::min(a, b) << 32 | std::max(a, b);
      auto [it, fresh] = edges.try_emplace(key, (int64_t)f, -1);
      if (!fresh) it->second.second = (int64_t)f;
    }
  for (const auto& [key, ff] : edges) {
    const uint32_t a = (uint32_t)(key >> 32), b = (uint32_t)key;
    const double xa = p[3 * a], xb = p[3 * b];
    const double xm = (xa + xb) / 2;
    if (xm < from || xm >= to) continue;
    const V3 A{xa, p[3 * a + 1], p[3 * a + 2]}, B{xb, p[3 * b + 1], p[3 * b + 2]};
    const double l = len(sub(B, A));
    double bend;
    if (ff.second < 0) bend = 1.5707963267948966;
    else {
      const V3 n1 = fn[ff.first], n2 = fn[ff.second];
      const double c = std::clamp(n1.x * n2.x + n1.y * n2.y + n1.z * n2.z, -1.0, 1.0);
      bend = std::acos(c);
    }
    // A line running along the car (a waistline, a sill) only gets longer, which
    // does not show; one running across it (a door edge, a window pillar, a
    // badge) changes shape, so it counts by how far it runs across.
    const double across = l > 0 ? std::sqrt(std::max(0.0, 1 - (xb - xa) * (xb - xa) / (l * l))) : 0;
    d[std::min(n - 1, (size_t)((xm - from) / bin))] += l * bend * across;
  }
  // Smoothed over about 2 mm, so one panel line does not make a spike.
  const int r = std::max(1, (int)std::round(2.0 / bin));
  std::vector<double> s(n, 0.0);
  for (size_t i = 0; i < n; i++) {
    double sum = 0, w = 0;
    for (int k = -2 * r; k <= 2 * r; k++) {
      const int64_t j = (int64_t)i + k;
      if (j < 0 || j >= (int64_t)n) continue;
      const double g = std::exp(-0.5 * (double)(k * k) / (double)(r * r));
      sum += g * d[j];
      w += g;
    }
    s[i] = sum / w / bin;
  }
  return s;
}

StepOut stretchAlong(const Mesh& mesh, const nlohmann::json& params) {
  const double amount = params.value("amount", 0.0);
  double from = params.value("from", 0.0), to = params.value("to", 0.0);
  if (!std::isfinite(amount)) throw StepError("Enter how much longer or wider.");
  if (!(to > from)) throw StepError("There is no room between the arches to stretch.");
  // A zone the user picked, inside the room between the arches.
  if (params.contains("zone") && params["zone"].is_array() && params["zone"].size() == 2) {
    const double a = params["zone"][0].get<double>(), b = params["zone"][1].get<double>();
    from = std::max(from, std::min(a, b));
    to = std::min(to, std::max(a, b));
    if (!(to - from > 1)) throw StepError("The zone to stretch is too short: pick at least 1 mm between the arches.");
  }
  const double span = to - from;
  if (amount <= -span * 0.6) throw StepError("That would squeeze the middle of the body too much.");
  const std::string where = params.value("where", "plain");
  const double bin = std::clamp(span / 400, 0.1, 0.5);
  const size_t n = std::max<size_t>(1, (size_t)std::ceil(span / bin));
  std::vector<double> w(n, 1.0);
  if (where == "plain") {
    const std::vector<double> d = detailAlong(mesh, from, to, bin);
    std::vector<double> sorted = d;
    std::sort(sorted.begin(), sorted.end());
    const double med = sorted[sorted.size() / 2];
    const double eps = std::max(med * 0.15, 1e-6);
    for (size_t i = 0; i < n; i++) w[i] = 1 / (d[i] + eps);
  }
  // Ease in and out over the zone's ends (a fifth each), so there is no kink.
  for (size_t i = 0; i < n; i++) {
    const double s = (i + 0.5) / n;
    w[i] *= smooth01(std::min(s, 1 - s) / 0.2);
  }
  // Each slice takes no more than half again its share at the start: a
  // shortening never squeezes a slice to nothing.
  double total = 0;
  for (double v : w) total += v;
  const double mean = total / n;
  const double cap = amount < 0 ? mean * std::min(4.0, 0.9 * span / -amount) : mean * 4.0;
  total = 0;
  for (double& v : w) total += (v = std::min(v, cap));
  std::vector<double> cum(n + 1, 0.0);
  for (size_t i = 0; i < n; i++) cum[i + 1] = cum[i] + w[i] / total;
  Mesh out = mesh;
  auto& p = out.pos;
  for (size_t i = 0; i < p.size(); i += 3) {
    const double x = p[i];
    if (x <= from) continue;
    if (x >= to) {
      p[i] = (float)(x + amount);
      continue;
    }
    const double t = (x - from) / bin;
    const size_t k = std::min(n - 1, (size_t)t);
    const double f = cum[k] + (cum[k + 1] - cum[k]) * (t - k);
    p[i] = (float)(x + amount * f);
  }
  // Where most of it went: the shortest stretch of the zone taking 60% of it,
  // and how much the most stretched slice grew.
  size_t bestA = 0, bestB = n;
  for (size_t a = 0, b = 0; a < n; a++) {
    while (b < n && cum[b] - cum[a] < 0.6) b++;
    if (cum[b] - cum[a] >= 0.6 && b - a < bestB - bestA) bestA = a, bestB = b;
  }
  double most = 0;
  for (size_t i = 0; i < n; i++) most = std::max(most, std::abs(amount) * (cum[i + 1] - cum[i]) / bin);
  return {std::move(out),
          {{"axis", "x"}, {"amount", amount}, {"where", where}, {"from", from}, {"to", to}, {"mostFrom", from + bestA * bin}, {"mostTo", from + bestB * bin}, {"mostStretch", most}}};
}

StepOut widen(const Mesh& mesh, const nlohmann::json& params) {
  const double amount = params.value("amount", 0.0);
  if (!std::isfinite(amount)) throw StepError("Enter how much longer or wider.");
  const std::string how = params.value("widen", "whole");
  float lo[3] = {1e30f, 1e30f, 1e30f}, hi[3] = {-1e30f, -1e30f, -1e30f};
  for (size_t i = 0; i < mesh.pos.size(); i++) lo[i % 3] = std::min(lo[i % 3], mesh.pos[i]), hi[i % 3] = std::max(hi[i % 3], mesh.pos[i]);
  const double W = hi[1] - lo[1], half = W / 2;
  if (!(W + amount > W * 0.5)) throw StepError("That would make the body far too narrow.");
  Mesh out = mesh;
  auto& p = out.pos;
  if (how == "whole") {
    const double k = (W + amount) / W;
    for (size_t i = 1; i < p.size(); i += 3) p[i] = (float)(p[i] * k);
    return {std::move(out), {{"axis", "y"}, {"amount", amount}, {"widen", how}}};
  }
  if (how == "middle") {
    // A strip down the centre line, a fifth of the half width each side, takes it all.
    const double b = std::max(0.2 * half, std::abs(amount));
    for (size_t i = 0; i < p.size(); i += 3) {
      const double y = p[i + 1];
      const double s = std::abs(y) / b;
      p[i + 1] = (float)(y + (y < 0 ? -1 : 1) * amount / 2 * blend(s));
    }
    return {std::move(out), {{"axis", "y"}, {"amount", amount}, {"widen", how}, {"strip", 2 * b}}};
  }
  if (how == "wings") {
    if (!params.contains("arches") || !params["arches"].is_array() || params["arches"].empty()) throw StepError("Anvil needs to find the wheel arches to widen the wings round them.");
    struct A {
      double x, w, top;
    };
    std::vector<A> arches;
    for (const auto& a : params["arches"]) arches.push_back({a.value("x", 0.0), a.value("width", 0.0), a.value("top", 0.0)});
    const double H = hi[2] - lo[2];
    for (size_t i = 0; i < p.size(); i += 3) {
      const double x = p[i], y = p[i + 1], z = p[i + 2];
      double wx = 0, top = lo[2];
      for (const A& a : arches) {
        const double reach = a.w * 0.65, fade = a.w * 0.6;
        const double d = std::abs(x - a.x);
        const double v = d <= reach ? 1 : 1 - smooth01((d - reach) / fade);
        if (v > wx) wx = v, top = a.top;
      }
      if (wx <= 0) continue;
      // Full below the arch's top and a little above it, fading out by the waist.
      const double over = top + 0.1 * H, fadeZ = 0.2 * H;
      const double wz = z <= over ? 1 : 1 - smooth01((z - over) / fadeZ);
      // Only the outer part of the car moves; the middle underneath stays joined.
      const double wy = smooth01((std::abs(y) - 0.25 * half) / (0.35 * half));
      p[i + 1] = (float)(y + (y < 0 ? -1 : 1) * amount / 2 * wx * wz * wy);
    }
    return {std::move(out), {{"axis", "y"}, {"amount", amount}, {"widen", how}}};
  }
  throw StepError("Choose how to widen: the whole body, the middle or the wings.");
}

}  // namespace

StepOut applyStretchNew(const Mesh& mesh, const nlohmann::json& params, const Tape&) {
  const std::string axis = params.value("axis", "");
  if (axis == "x") {
    if (!params.contains("where")) return handBack(mesh, "a stretch from Anvil 1");
    return stretchAlong(mesh, params);
  }
  if (axis == "y") {
    if (!params.contains("widen")) return handBack(mesh, "a widening from Anvil 1");
    return widen(mesh, params);
  }
  throw StepError("Choose along or across the car.");
}

}  // namespace anvil

// ------------------------------------------------------------ Body shaping by the outline (Anvil 2.0)
//
// Points of the body dragged to new places (from the side, the top or the
// front): the body is bent there by a smooth warp, a sum of soft bumps (a
// Gaussian of `reach`) solved so each dragged point lands exactly where it was
// put, and each pinned point (round the wheel arches, with Keep the arches
// round) stays exactly where it is. The warp is smooth at the scale of the
// reach, so panel lines, badges and lights ride along unchanged.
namespace anvil {

StepOut applyWarp(const Mesh& mesh, const nlohmann::json& params, const Tape&) {
  if (!params.contains("handles") || !params["handles"].is_array() || params["handles"].empty()) return {mesh, {{"fallback", true}, {"why", "no handles"}}};
  struct C {
    double p[3], d[3];
  };
  std::vector<C> cs;
  for (const auto& h : params["handles"]) {
    C c{};
    for (int k = 0; k < 3; ++k) c.p[k] = h["from"][k].get<double>(), c.d[k] = h["to"][k].get<double>() - c.p[k];
    cs.push_back(c);
  }
  for (const auto& a : params.value("pins", nlohmann::json::array())) {
    C c{};
    for (int k = 0; k < 3; ++k) c.p[k] = a[k].get<double>(), c.d[k] = 0;
    cs.push_back(c);
  }
  const double s = params.value("reach", 15.0);
  if (!(s > 0)) throw StepError("Give the bend a reach above 0.");
  const size_t n = cs.size();
  const auto phi = [&](const double* a, const double* b) {
    const double r2 = (a[0] - b[0]) * (a[0] - b[0]) + (a[1] - b[1]) * (a[1] - b[1]) + (a[2] - b[2]) * (a[2] - b[2]);
    return std::exp(-r2 / (s * s));
  };
  // (Φ + εI) W = D, by elimination (a few dozen points).
  std::vector<double> A(n * (n + 3), 0.0);
  for (size_t i = 0; i < n; ++i) {
    for (size_t j = 0; j < n; ++j) A[i * (n + 3) + j] = phi(cs[i].p, cs[j].p) + (i == j ? 1e-6 : 0);
    for (int k = 0; k < 3; ++k) A[i * (n + 3) + n + k] = cs[i].d[k];
  }
  const size_t w = n + 3;
  for (size_t c = 0; c < n; ++c) {
    size_t piv = c;
    for (size_t r = c + 1; r < n; ++r)
      if (std::fabs(A[r * w + c]) > std::fabs(A[piv * w + c])) piv = r;
    if (std::fabs(A[piv * w + c]) < 1e-12) throw StepError("Two points of the bend are on top of each other: move one.");
    for (size_t k = 0; k < w; ++k) std::swap(A[c * w + k], A[piv * w + k]);
    for (size_t r = 0; r < n; ++r) {
      if (r == c) continue;
      const double f = A[r * w + c] / A[c * w + c];
      if (f != 0)
        for (size_t k = c; k < w; ++k) A[r * w + k] -= f * A[c * w + k];
    }
  }
  std::vector<std::array<double, 3>> W(n);
  for (size_t i = 0; i < n; ++i)
    for (int k = 0; k < 3; ++k) W[i][k] = A[i * w + n + k] / A[i * w + i];
  Mesh out = mesh;
  const size_t V = out.vertexCount();
  double most = 0;
  std::vector<double> moved(V, 0);
  tbb::parallel_for(size_t(0), V, [&](size_t v) {
    const double p[3] = {out.pos[v * 3], out.pos[v * 3 + 1], out.pos[v * 3 + 2]};
    double d[3] = {0, 0, 0};
    for (size_t i = 0; i < n; ++i) {
      const double f = phi(p, cs[i].p);
      if (f < 1e-9) continue;
      for (int k = 0; k < 3; ++k) d[k] += W[i][k] * f;
    }
    for (int k = 0; k < 3; ++k) out.pos[v * 3 + k] = (float)(p[k] + d[k]);
    moved[v] = std::sqrt(d[0] * d[0] + d[1] * d[1] + d[2] * d[2]);
  });
  int count = 0;
  for (double m : moved) most = std::max(most, m), count += m > 1e-3;
  return {std::move(out), {{"how", "warp"}, {"handles", params["handles"].size()}, {"pins", params.value("pins", nlohmann::json::array()).size()}, {"moved", count}, {"most", most}}};
}

}  // namespace anvil
