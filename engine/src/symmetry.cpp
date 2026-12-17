// Symmetrize (ported from src/geometry/symmetry.ts): keep one side of the car
// and mirror it over the other, joined along the centre line.
#include <cmath>
#include <cstdio>
#include <string>
#include <unordered_map>

#include "slice.h"
#include "steps.h"

namespace anvil {

namespace {

// Number.prototype.toFixed(5), as JavaScript writes it: from the number's
// exact decimal value, halves rounded up (away from zero), a minus kept on
// numbers below zero that round to nothing.
std::string jsToFixed5(double x) {
  std::string sign;
  if (x < 0) sign = "-", x = -x;
  char buf[400];
  std::snprintf(buf, sizeof buf, "%.60f", x);  // exact for the numbers a model holds
  std::string s = buf;
  const size_t dot = s.find('.');
  std::string whole = s.substr(0, dot), frac = s.substr(dot + 1, 5);
  const bool up = s[dot + 6] >= '5';
  std::string digits = whole + frac;
  if (up) {
    int i = (int)digits.size() - 1;
    while (i >= 0 && digits[i] == '9') digits[i--] = '0';
    if (i < 0) digits.insert(digits.begin(), '1');
    else digits[i]++;
  }
  return sign + digits.substr(0, digits.size() - 5) + "." + digits.substr(digits.size() - 5);
}

}  // namespace

StepOut applySymmetrize(const Mesh& mesh, const nlohmann::json& params, const Tape&) {
  const std::string keep = params.is_object() && params.contains("keep") && params["keep"].is_string() ? params["keep"].get<std::string>() : "";
  if (keep != "left" && keep != "right") throw StepError("Choose which side to keep.");
  const double at = !params.contains("at") ? 0 : params["at"].is_number() ? params["at"].get<double>() : NAN;
  if (!std::isfinite(at)) throw StepError("Set the centre line.");
  int changed = 0;
  const Mesh half = sliceOne(mesh, squarePlane(1, at), at, keep == "left" ? "below" : "above", changed);
  const std::vector<float>& P = half.pos;
  const std::vector<uint32_t>& T = half.idx;
  const size_t V = P.size() / 3;
  // On the line: the cut, where the two halves join. Those corners are shared.
  const double tol = 1e-5 * std::max(1.0, std::fabs(at)) + 1e-6;
  const auto onLine = [&](size_t v) { return std::fabs(P[v * 3 + 1] - at) <= tol; };
  // Corners on the line in the same place are one corner.
  std::vector<int32_t> same(V);
  std::unordered_map<std::string, int32_t> seen;
  for (size_t v = 0; v < V; ++v) {
    same[v] = (int32_t)v;
    if (!onLine(v)) continue;
    const std::string key = jsToFixed5(P[v * 3]) + "," + jsToFixed5(P[v * 3 + 2]);
    auto [it, fresh] = seen.emplace(key, (int32_t)v);
    if (!fresh) same[v] = it->second;
  }
  std::vector<int32_t> map(V);
  std::vector<double> pos(P.begin(), P.end());
  for (size_t v = 0; v < V; ++v) {
    if (onLine(v)) {
      map[v] = same[v];
      pos[v * 3 + 1] = at;
      continue;
    }
    map[v] = (int32_t)(pos.size() / 3);
    pos.push_back(P[v * 3]);
    pos.push_back(2 * at - P[v * 3 + 1]);
    pos.push_back(P[v * 3 + 2]);
  }
  std::vector<uint32_t> idx;
  const auto tri = [&](int32_t a, int32_t b, int32_t c) {
    if (a != b && b != c && a != c) idx.insert(idx.end(), {(uint32_t)a, (uint32_t)b, (uint32_t)c});
  };
  for (size_t f = 0; f < T.size(); f += 3) tri(same[T[f]], same[T[f + 1]], same[T[f + 2]]);
  for (size_t f = 0; f < T.size(); f += 3) {
    const uint32_t a = T[f], b = T[f + 1], c = T[f + 2];
    if (onLine(a) && onLine(b) && onLine(c)) continue;
    tri(map[a], map[c], map[b]);
  }
  Mesh out;
  out.pos.resize(pos.size());
  for (size_t i = 0; i < pos.size(); ++i) out.pos[i] = (float)pos[i];
  out.idx = std::move(idx);
  return {std::move(out), {{"kept", keep}, {"at", at}}};
}

}  // namespace anvil

// ---------------------------------------------------------------- Anvil 2.0
// Symmetrize about any mirror plane: the centre line turned (about the
// vertical) and tilted (about the length) by small angles, found by the
// report; and a third choice besides keeping one side: the average of both.
#include "bvh.h"

namespace anvil {

namespace {

struct MirrorPlane {
  std::array<double, 3> n;  // unit normal, about +y (towards the right)
  double d;                 // n . p = d on the plane
  double dist(double x, double y, double z) const { return n[0] * x + n[1] * y + n[2] * z - d; }
  std::array<double, 3> mirror(const std::array<double, 3>& p) const {
    const double s = 2 * dist(p[0], p[1], p[2]);
    return {p[0] - s * n[0], p[1] - s * n[1], p[2] - s * n[2]};
  }
};

// The plane y = at, turned by `turn` degrees about the vertical and tilted by
// `tilt` degrees about the length, pivoting on the body's middle.
MirrorPlane mirrorPlane(const Bounds& b, double at, double turn, double tilt) {
  const double t = turn * 3.141592653589793 / 180, f = tilt * 3.141592653589793 / 180;
  MirrorPlane m;
  m.n = {-std::sin(t), std::cos(t) * std::cos(f), std::cos(t) * std::sin(f)};
  const double q[3] = {(b.min[0] + b.max[0]) / 2, at, (b.min[2] + b.max[2]) / 2};
  m.d = m.n[0] * q[0] + m.n[1] * q[1] + m.n[2] * q[2];
  return m;
}

// How well the sides match about a plane: mirrored corners against the surface.
double meanMismatch(const MeshBVH& bvh, const std::vector<float>& P, const MirrorPlane& m, const std::vector<uint32_t>& samples, double* most = nullptr, double* typical = nullptr) {
  std::vector<double> d;
  d.reserve(samples.size());
  for (uint32_t v : samples) {
    const auto hit = bvh.closestPointToPoint(m.mirror({P[size_t(v) * 3], P[size_t(v) * 3 + 1], P[size_t(v) * 3 + 2]}));
    if (hit) d.push_back(hit->distance);
  }
  double s = 0;
  for (double x : d) s += x;
  if (most || typical) {
    std::sort(d.begin(), d.end());
    if (most) *most = d.empty() ? 0 : d[(size_t)std::floor(d.size() * 0.98)];
    if (typical) *typical = d.empty() ? 0 : d[d.size() / 2];
  }
  return d.empty() ? 0 : s / d.size();
}

}  // namespace

// The best mirror plane near the centre line: offset, turn and tilt.
nlohmann::json bestMirrorPlane(const Mesh& mesh, size_t count) {
  const std::vector<float>& P = mesh.pos;
  const MeshBVH bvh(P, mesh.idx);
  const size_t V = P.size() / 3;
  const size_t step = std::max<size_t>(1, V / count);
  std::vector<uint32_t> samples;
  for (size_t v = 0; v < V; v += step) samples.push_back((uint32_t)v);
  const Bounds b = boundsOf(P);
  const auto score = [&](double at, double turn, double tilt) { return meanMismatch(bvh, P, mirrorPlane(b, at, turn, tilt), samples); };
  // The offset first (as before), then turn, tilt and offset together, by a pattern search.
  double at = 0, turn = 0, tilt = 0, best = score(0, 0, 0);
  for (double span = b.size[1] * 0.05; span > b.size[1] * 0.0005; span /= 8)
    for (int i = -8; i <= 8; ++i) {
      const double c = at + span * i / 8, s = score(c, 0, 0);
      if (s < best - 1e-9) best = s, at = c;
    }
  const double lineOnly = at;
  double steps[3] = {b.size[1] * 0.004, 1.0, 1.0};  // offset (mm), turn and tilt (degrees)
  for (int round = 0; round < 60 && (steps[1] > 0.01 || steps[0] > b.size[1] * 1e-5); ++round) {
    bool better = false;
    for (int k = 0; k < 3; ++k)
      for (int sgn : {-1, 1}) {
        double x[3] = {at, turn, tilt};
        x[k] += sgn * steps[k];
        if (std::fabs(x[1]) > 5 || std::fabs(x[2]) > 5) continue;
        const double s = score(x[0], x[1], x[2]);
        if (s < best - 1e-9) best = s, at = x[0], turn = x[1], tilt = x[2], better = true;
      }
    if (!better)
      for (double& s : steps) s /= 2;
  }
  // A turn or tilt counts only when it matches clearly better than the straight
  // line (a model that is not symmetric at all would wander off to the limits).
  if (best > 0.75 * score(lineOnly, 0, 0)) at = lineOnly, turn = 0, tilt = 0;
  const auto report = [&](double a, double tu, double ti) {
    double most = 0, typical = 0;
    const double mean = meanMismatch(bvh, P, mirrorPlane(b, a, tu, ti), samples, &most, &typical);
    return nlohmann::json{{"mean", mean}, {"typical", typical}, {"most", most}};
  };
  return {{"best", at}, {"turn", turn}, {"tilt", tilt}, {"atBest", report(at, turn, tilt)}, {"atZero", report(0, 0, 0)}, {"line", lineOnly}, {"atLine", report(lineOnly, 0, 0)}};
}

StepOut applySymmetrizeNew(const Mesh& mesh, const nlohmann::json& params, const Tape&) {
  const std::string keep = params.is_object() && params.contains("keep") && params["keep"].is_string() ? params["keep"].get<std::string>() : "";
  if (keep != "left" && keep != "right" && keep != "average") throw StepError("Choose which side to keep.");
  const auto num = [&](const char* k, double dflt) { return !params.contains(k) ? dflt : params[k].is_number() ? params[k].get<double>() : NAN; };
  const double at = num("at", 0), turn = num("turn", 0), tilt = num("tilt", 0);
  if (!std::isfinite(at) || !std::isfinite(turn) || !std::isfinite(tilt) || std::fabs(turn) > 20 || std::fabs(tilt) > 20) throw StepError("Set the centre line.");
  const Bounds b = boundsOf(mesh.pos);
  const MirrorPlane m = mirrorPlane(b, at, turn, tilt);
  // Cut on the plane; the left side (below the plane along its normal) stays, or the right.
  const bool right = keep == "right";
  SlicePlane plane{1, true, [&](double x, double y, double z) { return m.dist(x, y, z); }};
  int changed = 0;
  Mesh half = sliceOne(mesh, plane, at, right ? "above" : "below", changed);
  std::vector<float>& P = half.pos;
  const std::vector<uint32_t>& T = half.idx;
  const size_t V = P.size() / 3;
  const double tol = 1e-5 * std::max(1.0, std::fabs(at)) + 1e-6;
  const auto onLine = [&](size_t v) { return std::fabs(m.dist(P[v * 3], P[v * 3 + 1], P[v * 3 + 2])) <= tol; };
  // The average of both sides: each kept corner halfway to where the other side, mirrored, has it.
  if (keep == "average") {
    const MeshBVH bvh(mesh.pos, mesh.idx);
    const double reach = jsHypot(b.size[0], b.size[1], b.size[2]) * 0.01;
    std::vector<float> moved = P;
    for (size_t v = 0; v < V; ++v) {
      if (onLine(v)) continue;
      const std::array<double, 3> p = {P[v * 3], P[v * 3 + 1], P[v * 3 + 2]};
      const auto hit = bvh.closestPointToPoint(m.mirror(p), reach);
      if (!hit || hit->distance > reach || m.dist(hit->point[0], hit->point[1], hit->point[2]) <= 0) continue;
      const auto t = m.mirror(hit->point);
      for (int k = 0; k < 3; ++k) moved[v * 3 + k] = (float)((p[k] + t[k]) / 2);
    }
    P = std::move(moved);
  }
  // On the line: exactly on the plane, and corners there in the same place are one.
  std::vector<int32_t> same(V);
  std::unordered_map<std::string, int32_t> seen;
  for (size_t v = 0; v < V; ++v) {
    same[v] = (int32_t)v;
    if (!onLine(v)) continue;
    const double s = m.dist(P[v * 3], P[v * 3 + 1], P[v * 3 + 2]);
    for (int k = 0; k < 3; ++k) P[v * 3 + k] = (float)(P[v * 3 + k] - s * m.n[k]);
    char key[96];
    std::snprintf(key, sizeof key, "%.5f,%.5f,%.5f", P[v * 3], P[v * 3 + 1], P[v * 3 + 2]);
    auto [it, fresh] = seen.emplace(key, (int32_t)v);
    if (!fresh) same[v] = it->second;
  }
  std::vector<int32_t> map(V);
  std::vector<float> pos = P;
  for (size_t v = 0; v < V; ++v) {
    if (onLine(v)) {
      map[v] = same[v];
      continue;
    }
    map[v] = (int32_t)(pos.size() / 3);
    const auto q = m.mirror({P[v * 3], P[v * 3 + 1], P[v * 3 + 2]});
    pos.insert(pos.end(), {(float)q[0], (float)q[1], (float)q[2]});
  }
  std::vector<uint32_t> idx;
  const auto tri = [&](int32_t a, int32_t b2, int32_t c) {
    if (a != b2 && b2 != c && a != c) idx.insert(idx.end(), {(uint32_t)a, (uint32_t)b2, (uint32_t)c});
  };
  for (size_t f = 0; f < T.size(); f += 3) tri(same[T[f]], same[T[f + 1]], same[T[f + 2]]);
  for (size_t f = 0; f < T.size(); f += 3) {
    const uint32_t a = T[f], b2 = T[f + 1], c = T[f + 2];
    if (onLine(a) && onLine(b2) && onLine(c)) continue;
    tri(map[a], map[c], map[b2]);
  }
  Compacted out = compact(pos, idx);
  return {std::move(out.mesh), {{"kept", keep}, {"at", at}, {"turn", turn}, {"tilt", tilt}}};
}

}  // namespace anvil
