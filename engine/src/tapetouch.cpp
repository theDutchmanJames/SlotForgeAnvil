// See tapetouch.h.
#include "tapetouch.h"

#include <algorithm>
#include <array>
#include <cmath>
#include <unordered_map>

#include <tbb/parallel_for.h>

namespace anvil {

namespace {

using V3 = std::array<double, 3>;
double dot(const V3& a, const V3& b) { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; }
V3 less(const V3& a, const V3& b) { return {a[0] - b[0], a[1] - b[1], a[2] - b[2]}; }
V3 cross(const V3& a, const V3& b) { return {a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]}; }

bool within(const V3& p, const std::array<V3, 3>& t, double r) {
  for (size_t k = 0; k < 3; ++k) {
    const V3 &a = t[k], &b = t[(k + 1) % 3], d = less(b, a), q = less(p, a);
    const double l = dot(d, d), s = l > 0 ? std::clamp(dot(q, d) / l, 0.0, 1.0) : 0;
    const V3 o{q[0] - s * d[0], q[1] - s * d[1], q[2] - s * d[2]};
    if (dot(o, o) <= r * r) return true;
  }
  const V3 n = cross(less(t[1], t[0]), less(t[2], t[0]));
  const double l = std::sqrt(dot(n, n));
  if (!(l > 0) || std::fabs(dot(less(p, t[0]), n)) > r * l) return false;
  for (size_t k = 0; k < 3; ++k)
    if (dot(cross(less(t[(k + 1) % 3], t[k]), less(p, t[k])), n) < 0) return false;
  return true;
}

}  // namespace

std::vector<uint8_t> tapeTouched(const std::vector<double>& pos, const std::vector<uint32_t>& idx, const Tape& tape) {
  std::vector<uint8_t> out(pos.size() / 3, 0);
  if (tape.empty()) return out;
  std::vector<uint8_t> hit(idx.size() / 3, 0);
  tbb::parallel_for(size_t(0), hit.size(), [&](size_t f) {
    std::array<V3, 3> t;
    V3 lo{INFINITY, INFINITY, INFINITY}, hi{-INFINITY, -INFINITY, -INFINITY};
    for (size_t k = 0; k < 3; ++k)
      for (size_t c = 0; c < 3; ++c) t[k][c] = pos[size_t(idx[f * 3 + k]) * 3 + c], lo[c] = std::min(lo[c], t[k][c]), hi[c] = std::max(hi[c], t[k][c]);
    for (const TapeSpot& s : tape) {
      bool near = true;
      for (size_t c = 0; c < 3 && near; ++c) near = s.at[c] + s.r >= lo[c] && s.at[c] - s.r <= hi[c];
      if (near && within(s.at, t, s.r)) {
        hit[f] = 1;
        break;
      }
    }
  });
  for (size_t f = 0; f < hit.size(); ++f)
    if (hit[f])
      for (size_t k = 0; k < 3; ++k) out[idx[f * 3 + k]] = 1;
  return out;
}

double tapeEdge(double r) { return r + std::clamp(0.05 * r, 0.03, 0.15); }

size_t tapeSplit(std::vector<double>& pos, std::vector<uint32_t>& idx, const Tape& tape, const std::function<bool(const double*)>& near) {
  const size_t before = pos.size() / 3;
  for (const TapeSpot& s : tape) {
    // (A side of a triangle on the edge of the tape cuts a little inside it: room for that.)
    const double r = tapeEdge(s.r);
    // Twice: an edge can go in and out again.
    for (int pass = 0; pass < 2; ++pass) {
      std::unordered_map<uint64_t, uint32_t> cut;
      const auto at = [&](uint32_t a, uint32_t b) -> int64_t {
        if (a > b) std::swap(a, b);
        const uint64_t key = uint64_t(a) << 32 | b;
        if (const auto it = cut.find(key); it != cut.end()) return it->second;
        const V3 p{pos[size_t(a) * 3], pos[size_t(a) * 3 + 1], pos[size_t(a) * 3 + 2]}, d = less({pos[size_t(b) * 3], pos[size_t(b) * 3 + 1], pos[size_t(b) * 3 + 2]}, p), q = less(p, s.at);
        const double A = dot(d, d), B = dot(q, d), root = B * B - A * (dot(q, q) - r * r);
        if (!(A > 0) || !(root > 0)) return -1;
        const double l = std::sqrt(A), first = (-B - std::sqrt(root)) / A, last = (-B + std::sqrt(root)) / A;
        const auto inside = [&](double t) { return t * l > 0.02 && (1 - t) * l > 0.02; };
        if (!inside(first) && !inside(last)) return -1;
        const double t = inside(first) ? first : last, mid[3] = {p[0] + d[0] / 2, p[1] + d[1] / 2, p[2] + d[2] / 2};
        if (!near(mid)) return -1;
        const uint32_t v = uint32_t(pos.size() / 3);
        for (size_t k = 0; k < 3; ++k) pos.push_back(p[k] + t * d[k]);
        cut.emplace(key, v);
        return v;
      };
      const size_t F = idx.size() / 3;
      for (size_t f = 0; f < F; ++f) {
        const uint32_t c[3] = {idx[f * 3], idx[f * 3 + 1], idx[f * 3 + 2]};
        int64_t m[3];
        int n = 0;
        for (size_t k = 0; k < 3; ++k) n += (m[k] = at(c[k], c[(k + 1) % 3])) >= 0;
        if (!n) continue;
        const auto put = [&](bool own, int64_t x, int64_t y, int64_t z) {
          if (own) idx[f * 3] = uint32_t(x), idx[f * 3 + 1] = uint32_t(y), idx[f * 3 + 2] = uint32_t(z);
          else idx.insert(idx.end(), {uint32_t(x), uint32_t(y), uint32_t(z)});
        };
        if (n == 3) {
          put(true, m[0], m[1], m[2]);
          put(false, c[0], m[0], m[2]), put(false, m[0], c[1], m[1]), put(false, m[2], m[1], c[2]);
          continue;
        }
        size_t k = 0;  // (one: the side that is cut; two: the side that is whole)
        while ((m[k] >= 0) != (n == 1)) ++k;
        const uint32_t a = c[k], b = c[(k + 1) % 3], o = c[(k + 2) % 3];
        if (n == 1) put(true, a, m[k], o), put(false, m[k], b, o);
        else {
          const int64_t bo = m[(k + 1) % 3], oa = m[(k + 2) % 3];
          put(true, o, oa, bo), put(false, a, b, bo), put(false, a, bo, oa);
        }
      }
      if (cut.empty()) break;
    }
  }
  return pos.size() / 3 - before;
}

}  // namespace anvil
