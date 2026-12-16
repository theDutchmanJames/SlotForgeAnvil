// Ported from src/geometry/tape.ts (tapeField, tapedCorners, tapedFaces).
#include "tape.h"

#include <algorithm>
#include <cmath>
#include <memory>
#include <unordered_map>

#include "mesh.h"

namespace anvil {

Tape tapeOf(const nlohmann::json& tape) {
  Tape out;
  if (!tape.is_array()) return out;
  for (const auto& s : tape) {
    if (!s.is_object() || !s.contains("at") || !s.contains("r")) continue;
    const auto& a = s["at"];
    if (!a.is_array() || a.size() != 3) continue;
    out.push_back({{a[0].get<double>(), a[1].get<double>(), a[2].get<double>()}, s["r"].get<double>()});
  }
  return out;
}

std::function<double(const double*)> tapeField(const Tape& tape) {
  if (tape.empty()) return nullptr;
  double big = -INFINITY;
  for (const TapeSpot& s : tape) big = std::max(big, s.r);
  const double cell = std::max(big, 1e-3);
  struct Key {
    long long i, j, k;
    bool operator==(const Key& o) const { return i == o.i && j == o.j && k == o.k; }
  };
  struct Hash {
    size_t operator()(const Key& k) const { return std::hash<long long>()(k.i * 73856093 ^ k.j * 19349663 ^ k.k * 83492791); }
  };
  auto grid = std::make_shared<std::unordered_map<Key, std::vector<TapeSpot>, Hash>>();
  const auto cellOf = [cell](double x) { return (long long)std::floor(x / cell); };
  for (const TapeSpot& s : tape) (*grid)[{cellOf(s.at[0]), cellOf(s.at[1]), cellOf(s.at[2])}].push_back(s);
  return [grid, cell, cellOf](const double* p) {
    const long long i = cellOf(p[0]), j = cellOf(p[1]), k = cellOf(p[2]);
    double best = cell;
    for (long long a = i - 1; a <= i + 1; ++a)
      for (long long b = j - 1; b <= j + 1; ++b)
        for (long long c = k - 1; c <= k + 1; ++c) {
          auto it = grid->find({a, b, c});
          if (it == grid->end()) continue;
          for (const TapeSpot& s : it->second) {
            const double d = jsHypot(p[0] - s.at[0], p[1] - s.at[1], p[2] - s.at[2]) - s.r;
            if (d < best) best = d;
          }
        }
    return best;
  };
}

std::vector<uint8_t> tapedCorners(const std::vector<float>& pos, const Tape& tape) {
  std::vector<uint8_t> out(pos.size() / 3);
  const auto t = tapeField(tape);
  if (!t) return out;
  double p[3];
  for (size_t v = 0; v < out.size(); ++v) {
    p[0] = pos[v * 3];
    p[1] = pos[v * 3 + 1];
    p[2] = pos[v * 3 + 2];
    if (t(p) <= 0) out[v] = 1;
  }
  return out;
}

std::vector<uint8_t> tapedFaces(const std::vector<float>& pos, const std::vector<uint32_t>& idx, const Tape& tape) {
  const std::vector<uint8_t> under = tapedCorners(pos, tape);
  std::vector<uint8_t> out(idx.size() / 3);
  for (size_t f = 0; f < out.size(); ++f)
    if (under[idx[f * 3]] && under[idx[f * 3 + 1]] && under[idx[f * 3 + 2]]) out[f] = 1;
  return out;
}

}  // namespace anvil
