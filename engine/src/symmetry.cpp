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
