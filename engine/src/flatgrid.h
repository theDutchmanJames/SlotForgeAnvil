// What the finders of windows and lamps do with a picture once it is taken (masteropen.cpp, windowfind.cpp, lampfind.cpp):
// how far to the nearest marked spot, which marked spots hang together, the least within some way, what lies in an outline.
// Row by row wherever that can be, for a picture lies in the memory row by row.
#pragma once
#include <algorithm>
#include <array>
#include <cmath>
#include <cstddef>
#include <cstdint>
#include <limits>
#include <vector>

#include "stopjob.h"

namespace anvil::flatgrid {

using Marks = std::vector<uint8_t>;

/** body(from, to) over 0 .. n: on every core when the picture is a large one. */
template <class Body>
void rows(int n, size_t spots, const Body& body) {
  constexpr int kStep = 32;
  if (spots < 60000 || n <= kStep) body(0, n);
  else parallelFor(0, (n + kStep - 1) / kStep, [&](int k) { body(k * kStep, std::min(n, (k + 1) * kStep)); });
}

/** From every spot to the nearest marked one, in spots, as the crow flies; 1e6 when none is marked. */
inline std::vector<float> distanceTo(const Marks& mark, int nx, int ny) {
  std::vector<float> f(mark.size());
  if (nx <= 0 || ny <= 0) return f;
  constexpr float big = 1e12f;
  // Up and down first: rows above, then rows below.
  rows(nx, mark.size(), [&](int from, int to) {
    std::vector<int> last(size_t(to - from), -1);
    const auto pass = [&](int j, bool down) {
      const uint8_t* m = &mark[size_t(j) * nx];
      float* o = &f[size_t(j) * nx];
      int* l = last.data() - from;
      for (int i = from; i < to; ++i) {
        l[i] = m[i] ? 0 : l[i] < 0 ? -1 : l[i] + 1;
        const float d = l[i] < 0 ? big : float(l[i]) * float(l[i]);
        o[i] = down || d < o[i] ? d : o[i];
      }
    };
    for (int j = 0; j < ny; ++j) pass(j, true);
    std::fill(last.begin(), last.end(), -1);
    for (int j = ny - 1; j >= 0; --j) pass(j, false);
  });
  // Then along each row the lowest of the bowls that stand on its spots.
  rows(ny, mark.size(), [&](int from, int to) {
    std::vector<float> b(nx), z(size_t(nx) + 1);
    std::vector<int> v(nx);
    for (int j = from; j < to; ++j) {
      float* a = &f[size_t(j) * nx];
      if (std::all_of(a, a + nx, [&](float x) { return x == a[0]; })) {
        std::fill(a, a + nx, std::sqrt(a[0]));
        continue;
      }
      int k = 0;
      v[0] = 0, z[0] = -1e20f, z[1] = 1e20f;
      for (int q = 1; q < nx; ++q) {
        const double at = double(a[q]) + double(q) * q;
        double s;
        for (;; --k) {
          s = (at - (double(a[v[k]]) + double(v[k]) * v[k])) / (2.0 * q - 2.0 * v[k]);
          if (s > z[k] || k == 0) break;
        }
        if (s <= z[k]) { v[0] = q, z[0] = -1e20f, z[1] = 1e20f, k = 0; continue; }
        ++k, v[k] = q, z[k] = float(s), z[k + 1] = 1e20f;
      }
      k = 0;
      for (int q = 0; q < nx; ++q) {
        while (z[k + 1] < q) ++k;
        b[q] = float(double(q - v[k]) * (q - v[k]) + a[v[k]]);
      }
      for (int q = 0; q < nx; ++q) a[q] = std::sqrt(b[q]);
    }
  });
  return f;
}

/** Spots that hang together, numbered in the order in which their first ones come. */
struct Together {
  std::vector<int> of;  // -1: none
  struct Box { int n = 0, i0 = 1 << 30, i1 = -1, j0 = 1 << 30, j1 = -1; };
  std::vector<Box> box;
};
/** in(k): whether spot k counts; beside(a, b): whether a spot and the next one in its row, or the one above it, hang together. */
template <class In, class Beside>
Together togetherOf(int nx, int ny, const In& in, const Beside& beside) {
  Together t;
  t.of.assign(size_t(nx) * ny, -1);
  // Runs along the rows, each a number; what touches in the next row is led to the smaller one.
  std::vector<int> up;
  const auto root = [&](int a) {
    while (up[a] != a) a = up[a] = up[up[a]];
    return a;
  };
  for (int j = 0; j < ny; ++j) {
    const size_t row = size_t(j) * nx;
    int now = -1, last = -1;
    for (int i = 0; i < nx; ++i) {
      const size_t k = row + i;
      if (!in(k)) { now = -1; continue; }
      if (now < 0 || !beside(k - 1, k)) now = int(up.size()), up.push_back(now), last = -1;
      t.of[k] = now;
      if (!j) continue;
      const int o = t.of[k - nx];
      if (o < 0 || o == last || !beside(k - nx, k)) continue;
      last = o;
      const int a = root(o), b = root(now);
      if (a < b) up[b] = a;
      else if (b < a) up[a] = b;
    }
  }
  std::vector<int> id(up.size());
  int all = 0;
  for (size_t a = 0; a < up.size(); ++a) id[a] = up[a] == int(a) ? all++ : id[root(int(a))];
  t.box.resize(all);
  for (int j = 0; j < ny; ++j)
    for (int i = 0; i < nx; ++i) {
      int& a = t.of[size_t(j) * nx + i];
      if (a < 0) continue;
      a = id[a];
      auto& b = t.box[a];
      ++b.n, b.i0 = std::min(b.i0, i), b.i1 = std::max(b.i1, i), b.j0 = std::min(b.j0, j), b.j1 = j;
    }
  return t;
}
inline Together togetherOf(const Marks& ok, int nx, int ny) {
  return togetherOf(nx, ny, [&](size_t k) { return ok[k] != 0; }, [](size_t, size_t) { return true; });
}

/** The least (or the most) within r spots of each, in a square. */
inline std::vector<float> within(const std::vector<float>& f, int nx, int ny, int r, bool least) {
  // In stretches as long as the square: the least from each stretch's start, and to its end; two of these make any square.
  const int w = 2 * r + 1;
  const float none = least ? std::numeric_limits<float>::infinity() : -std::numeric_limits<float>::infinity();
  const auto better = [least](float a, float b) { return least ? (a < b ? a : b) : (a > b ? a : b); };
  std::vector<float> o(f.size());
  rows(ny, f.size(), [&](int from, int to) {
    const int n = nx + 2 * r;
    std::vector<float> a(n, none), g(n), h(n);
    for (int j = from; j < to; ++j) {
      const float* in = &f[size_t(j) * nx];
      std::copy(in, in + nx, a.begin() + r);
      for (int i = 0; i < n; ++i) g[i] = i % w ? better(g[i - 1], a[i]) : a[i];
      for (int i = n - 1; i >= 0; --i) h[i] = i == n - 1 || (i + 1) % w == 0 ? a[i] : better(h[i + 1], a[i]);
      float* out = &o[size_t(j) * nx];
      for (int i = 0; i < nx; ++i) out[i] = better(h[i], g[i + 2 * r]);
    }
  });
  std::vector<float> out(f.size());
  rows(nx, f.size(), [&](int from, int to) {
    const int n = ny + 2 * r, m = to - from;
    std::vector<float> g(size_t(n) * m), h(size_t(n) * m);
    const std::vector<float> empty(m, none);
    const auto row = [&](int j) { return j < r || j >= ny + r ? empty.data() : &o[size_t(j - r) * nx + from]; };
    const auto lay = [&](float* to_, const float* before, const float* a) {
      if (!before) std::copy(a, a + m, to_);
      else if (least) for (int i = 0; i < m; ++i) to_[i] = before[i] < a[i] ? before[i] : a[i];
      else for (int i = 0; i < m; ++i) to_[i] = before[i] > a[i] ? before[i] : a[i];
    };
    for (int j = 0; j < n; ++j) lay(&g[size_t(j) * m], j % w ? &g[size_t(j - 1) * m] : nullptr, row(j));
    for (int j = n - 1; j >= 0; --j) lay(&h[size_t(j) * m], j == n - 1 || (j + 1) % w == 0 ? nullptr : &h[size_t(j + 1) * m], row(j));
    for (int j = 0; j < ny; ++j) lay(&out[size_t(j) * nx + from], &h[size_t(j) * m], &g[size_t(j + 2 * r) * m]);
  });
  return out;
}

/** An outline cut at one height: whether a spot at that height lies in it, for many spots one after the other. */
class Row {
 public:
  Row(const std::vector<std::array<double, 2>>& l, double y) {
    for (size_t i = 0, j = l.size() - 1; i < l.size(); j = i++)
      if ((l[i][1] > y) != (l[j][1] > y)) x_.push_back((l[j][0] - l[i][0]) * (y - l[i][1]) / (l[j][1] - l[i][1]) + l[i][0]);
  }
  bool has(double x) const {
    bool in = false;
    for (const double c : x_) in ^= x < c;
    return in;
  }

 private:
  std::vector<double> x_;
};

}  // namespace anvil::flatgrid
