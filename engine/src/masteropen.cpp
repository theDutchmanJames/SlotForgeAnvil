// The windows of a car body, found by themselves, for the Windows panel and the
// Master Hollow alike; and the Master Hollow's wheel arches and lower edge
// (Anvil 2.0).
//
// The body is looked at with rays, as depth pictures (as in windowfind.cpp),
// in a size of its own: every car 128 mm long, whatever its scale, so the
// lengths below mean the same on every model.
//   Panes: seen from the sides, the front, the back and above, smooth patches
//     end at creases and steps. A patch is a pane when it lies in the cabin and
//     sits behind the skin all round it: a roof or a bonnet stands proud of its
//     gaps, glass lies in a frame.
//   Holes: the edges of windowfind.cpp; they are traced here.
//   Every window is then looked at square to its own frame, finer, from just
//     outside it, so a mirror does not hide it. The outline is the car's own
//     edge; where something lies over it (a wiper, an inside mirror) the clean
//     outline of whole sides (outline.cpp) bridges it.
//   Which window it is, the car's roof tells (placeIt), not how steep the glass
//     is: a rear window may lie all but flat, or low in an engine's deck.
//   A screen, a rear window or sides not found so get a second look from many
//     spots (lookAgain).
//   Arches: from their middle outwards, up to where the skin begins.
//   A window that is not surely one is told as such, with why, and not opened;
//     a place that stays empty is told too.
#include "masteropen.h"

#include <algorithm>
#include <chrono>
#include <cmath>
#include <cstdio>
#include <cstdint>
#include <cstring>
#include <functional>
#include <limits>
#include <memory>
#include <mutex>
#include <numeric>
#include <unordered_map>

#include <tbb/blocked_range.h>
#include <tbb/parallel_for.h>
#include <tbb/parallel_for_each.h>
#include <tbb/parallel_invoke.h>

#include <manifold/cross_section.h>

#include "lampfind.h"
#include "outline.h"
#include "queries.h"
#include "rays.h"
#include "windowfind.h"
#include "windowglass.h"
#include "windowguess.h"

#undef near
#undef far

namespace anvil {
namespace {

using V2 = std::array<double, 2>;
constexpr double kInf = std::numeric_limits<double>::infinity();
constexpr float kMiss = 1e6f;
constexpr double kLong = 128;  // every car is worked on at this length (mm)
constexpr double kSlim = 2.65; // a car longer than this many times its body is wide counts as that long: its width tells its scale then
constexpr double kMost = 3;   // ... but never as longer than this many times kLong
constexpr double kStrip = 0.7; // a strip between two panes slimmer than this goes with the glass (mm, at that length)
constexpr double kPillar = 2.2; // left standing between two suggested windows (mm, at that length)

double dot(const Vec3& a, const Vec3& b) { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; }
Vec3 cross(const Vec3& a, const Vec3& b) { return {a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]}; }
Vec3 unit(const Vec3& a) {
  const double l = std::sqrt(dot(a, a));
  return l > 0 ? Vec3{a[0] / l, a[1] / l, a[2] / l} : Vec3{0, 0, 0};
}
Vec3 along(const Vec3& a, const Vec3& d, double t) { return {a[0] + d[0] * t, a[1] + d[1] * t, a[2] + d[2] * t}; }
double middle(std::vector<double> v, double part = 0.5) {
  if (v.empty()) return NAN;
  const size_t k = std::min(v.size() - 1, size_t(part * v.size()));
  std::nth_element(v.begin(), v.begin() + k, v.end());
  return v[k];
}

// ---------------------------------------------------------------- pictures

/** A picture along d: pixel (i, j) is at o + u i g + v j g; z the depth from there, n the skin's facing towards the eye. */
struct Picture {
  Vec3 o{}, u{}, v{}, d{};
  double g = 0.1;
  int nx = 0, ny = 0;
  std::vector<float> z;
  std::vector<std::array<float, 3>> n;
  size_t at(int i, int j) const { return size_t(j) * nx + i; }
  bool has(int i, int j) const { return i >= 0 && j >= 0 && i < nx && j < ny; }
  Vec3 point(double x, double y, double depth) const { return along(along(along(o, u, x), v, y), d, depth); }
};
struct Frame {
  Vec3 u, v, d;
};
Frame frameOf(const Vec3& dir) {
  Frame f;
  f.d = unit(dir);
  f.u = unit(cross(f.d, std::fabs(f.d[2]) < 0.97 ? Vec3{0, 0, 1} : Vec3{f.d[2] > 0 ? 1.0 : -1.0, 0, 0}));
  f.v = cross(f.u, f.d);
  return f;
}
// start (x, y): the depth the ray begins at.
void shoot(const Mesh& mesh, const RayCaster& cast, Picture& p, const std::function<double(double, double)>& start) {
  p.z.assign(size_t(p.nx) * p.ny, kMiss);
  p.n.assign(p.z.size(), {0, 0, 0});
  tbb::parallel_for(tbb::blocked_range<int>(0, p.ny, 4), [&](const tbb::blocked_range<int>& r) {
    for (int j = r.begin(); j < r.end(); ++j)
      for (int i = 0; i < p.nx; ++i) {
        const double x = i * p.g, y = j * p.g, s = start(x, y);
        const auto h = cast.firstHit(p.point(x, y, s), p.d);
        if (h.face < 0 || !std::isfinite(h.t)) continue;
        const FaceFrame f = faceFrame(mesh.pos, mesh.idx, uint32_t(h.face));
        const double w = dot(f.normal, p.d) > 0 ? -1 : 1;
        p.z[p.at(i, j)] = float(s + h.t);
        p.n[p.at(i, j)] = {float(w * f.normal[0]), float(w * f.normal[1]), float(w * f.normal[2])};
      }
  });
}

using Mask = std::vector<uint8_t>;

// Squared-distance transform's root: to the nearest marked pixel, in pixels.
std::vector<float> distanceTo(const Mask& mark, int nx, int ny) {
  std::vector<float> f(mark.size());
  const float big = 1e12f;
  for (size_t k = 0; k < f.size(); ++k) f[k] = mark[k] ? 0.f : big;
  const auto line = [](const std::vector<float>& a, std::vector<float>& out, std::vector<int>& v, std::vector<float>& z, int n) {
    int k = 0;
    v[0] = 0, z[0] = -1e20f, z[1] = 1e20f;
    for (int q = 1; q < n; ++q) {
      double s;
      for (;; --k) {
        s = ((double(a[q]) + double(q) * q) - (double(a[v[k]]) + double(v[k]) * v[k])) / (2.0 * q - 2.0 * v[k]);
        if (s > z[k] || k == 0) break;
      }
      if (s <= z[k]) { v[0] = q, z[0] = -1e20f, z[1] = 1e20f, k = 0; continue; }
      ++k, v[k] = q, z[k] = float(s), z[k + 1] = 1e20f;
    }
    k = 0;
    for (int q = 0; q < n; ++q) {
      while (z[k + 1] < q) ++k;
      out[q] = float(double(q - v[k]) * (q - v[k]) + a[v[k]]);
    }
  };
  tbb::parallel_for(tbb::blocked_range<int>(0, nx, 32), [&](const tbb::blocked_range<int>& r) {
    std::vector<float> a(ny), b(ny), z(ny + 1);
    std::vector<int> v(ny);
    for (int i = r.begin(); i < r.end(); ++i) {
      for (int j = 0; j < ny; ++j) a[j] = f[size_t(j) * nx + i];
      line(a, b, v, z, ny);
      for (int j = 0; j < ny; ++j) f[size_t(j) * nx + i] = b[j];
    }
  });
  tbb::parallel_for(tbb::blocked_range<int>(0, ny, 32), [&](const tbb::blocked_range<int>& r) {
    std::vector<float> a(nx), b(nx), z(nx + 1);
    std::vector<int> v(nx);
    for (int j = r.begin(); j < r.end(); ++j) {
      for (int i = 0; i < nx; ++i) a[i] = f[size_t(j) * nx + i];
      line(a, b, v, z, nx);
      for (int i = 0; i < nx; ++i) f[size_t(j) * nx + i] = std::sqrt(b[i]);
    }
  });
  return f;
}
Mask grown(const Mask& m, int nx, int ny, double r) {
  const auto d = distanceTo(m, nx, ny);
  Mask o(m.size());
  for (size_t k = 0; k < m.size(); ++k) o[k] = d[k] <= r;
  return o;
}
Mask shrunk(const Mask& m, int nx, int ny, double r) {
  Mask no(m.size());
  for (size_t k = 0; k < m.size(); ++k) no[k] = !m[k];
  const auto d = distanceTo(no, nx, ny);
  for (size_t k = 0; k < m.size(); ++k) no[k] = d[k] > r;
  return no;
}
// Bites and slits narrower than 2 r filled (the picture has room round the region).
Mask closed(const Mask& m, int nx, int ny, double r) { return shrunk(grown(m, nx, ny, r), nx, ny, r); }

struct Labels {
  std::vector<int> of;  // -1: none
  std::vector<int> size;
};
Labels labelsOf(const Mask& ok, int nx, int ny) {
  Labels l;
  l.of.assign(ok.size(), -1);
  std::vector<size_t> todo;
  for (size_t s = 0; s < ok.size(); ++s) {
    if (!ok[s] || l.of[s] >= 0) continue;
    const int id = int(l.size.size());
    int n = 0;
    l.of[s] = id, todo.assign(1, s);
    while (!todo.empty()) {
      const size_t c = todo.back();
      todo.pop_back(), ++n;
      const int i = int(c % nx), j = int(c / nx);
      const auto go = [&](int a, int b) {
        if (a < 0 || b < 0 || a >= nx || b >= ny) return;
        const size_t q = size_t(b) * nx + a;
        if (ok[q] && l.of[q] < 0) l.of[q] = id, todo.push_back(q);
      };
      go(i + 1, j), go(i - 1, j), go(i, j + 1), go(i, j - 1);
    }
    l.size.push_back(n);
  }
  return l;
}
void fillHoles(Mask& m, int nx, int ny) {
  Mask no(m.size());
  for (size_t k = 0; k < m.size(); ++k) no[k] = !m[k];
  const Labels l = labelsOf(no, nx, ny);
  std::vector<uint8_t> rim(l.size.size(), 0);
  for (int i = 0; i < nx; ++i)
    for (const size_t k : {size_t(i), size_t(ny - 1) * nx + i})
      if (l.of[k] >= 0) rim[l.of[k]] = 1;
  for (int j = 0; j < ny; ++j)
    for (const size_t k : {size_t(j) * nx, size_t(j) * nx + nx - 1})
      if (l.of[k] >= 0) rim[l.of[k]] = 1;
  for (size_t k = 0; k < m.size(); ++k)
    if (l.of[k] >= 0 && !rim[l.of[k]]) m[k] = 1;
}
bool atRim(const Mask& m, int nx, int ny) {
  for (int i = 0; i < nx; ++i)
    if (m[i] || m[size_t(ny - 1) * nx + i]) return true;
  for (int j = 0; j < ny; ++j)
    if (m[size_t(j) * nx] || m[size_t(j) * nx + nx - 1]) return true;
  return false;
}

// Smooth skin: no crease (turn, degrees) or step (mm) between a pixel and its neighbours.
Mask smoothOf(const Picture& p, double turn, double step) {
  Mask ok(p.z.size());
  const double c = std::cos(turn * 3.141592653589793 / 180);
  const Vec3 e[2] = {p.u, p.v};
  for (size_t k = 0; k < ok.size(); ++k) ok[k] = p.z[k] < kMiss;
  Mask bad(ok.size(), 0);
  for (int j = 0; j < p.ny; ++j)
    for (int i = 0; i < p.nx; ++i)
      for (int k = 0; k < 2; ++k) {
        const int a = i + (k == 0), b = j + (k == 1);
        if (!p.has(a, b)) continue;
        const size_t s = p.at(i, j), t = p.at(a, b);
        if (!ok[s] || !ok[t]) { bad[s] = bad[t] = 1; continue; }
        const auto &x = p.n[s], &y = p.n[t];
        const Vec3 m{(x[0] + y[0]) / 2.0, (x[1] + y[1]) / 2.0, (x[2] + y[2]) / 2.0};
        // How much deeper the next pixel is where the skin just runs on.
        const double run = -dot(m, e[k]) / std::min(-0.1, dot(m, p.d));
        const double want = std::clamp(run, -8.0, 8.0) * p.g;
        if (double(x[0]) * y[0] + double(x[1]) * y[1] + double(x[2]) * y[2] < c || std::fabs(double(p.z[t]) - p.z[s] - want) > step) bad[s] = bad[t] = 1;
      }
  for (size_t k = 0; k < ok.size(); ++k) ok[k] = ok[k] && !bad[k];
  return ok;
}

// The mask's edge evened out over `calm` pixels, as the largest closed line at its half height, the mask on the left (pixels).
std::vector<V2> contourOf(const Mask& m, int nx, int ny, double calm) {
  std::vector<float> f(m.begin(), m.end());
  const int w = int(std::ceil(3 * calm));
  std::vector<float> k(w + 1);
  float all = 0;
  for (int i = 0; i <= w; ++i) k[i] = float(std::exp(-i * double(i) / (2 * calm * calm))), all += (i ? 2 : 1) * k[i];
  for (float& x : k) x /= all;
  std::vector<float> t(f.size());
  for (const bool across : {true, false}) {
    tbb::parallel_for(0, ny, [&](int j) {
      for (int i = 0; i < nx; ++i) {
        float s = k[0] * f[size_t(j) * nx + i];
        for (int q = 1; q <= w; ++q)
          for (const int e : {-q, q}) {
            const int a = across ? i + e : i, b = across ? j : j + e;
            if (a >= 0 && b >= 0 && a < nx && b < ny) s += k[q] * f[size_t(b) * nx + a];
          }
        t[size_t(j) * nx + i] = s;
      }
    });
    f.swap(t);
  }
  const auto F = [&](int i, int j) { const double x = i >= 0 && j >= 0 && i < nx && j < ny ? f[size_t(j) * nx + i] - 0.5 : -0.5; return x == 0 ? 1e-9 : x; };
  // Marching squares: the edges crossed are numbered, each cell leads from one to the next.
  std::unordered_map<long long, long long> next;
  const auto across = [&](int i, int j) { return ((long long)(j + 1) * (nx + 2) + i + 1) * 2; };      // (i, j) - (i + 1, j)
  const auto upward = [&](int i, int j) { return ((long long)(j + 1) * (nx + 2) + i + 1) * 2 + 1; };  // (i, j) - (i, j + 1)
  for (int j = -1; j < ny; ++j)
    for (int i = -1; i < nx; ++i) {
      const bool s[4] = {F(i, j) > 0, F(i + 1, j) > 0, F(i + 1, j + 1) > 0, F(i, j + 1) > 0};
      const long long e[4] = {across(i, j), upward(i + 1, j), across(i, j + 1), upward(i, j)};
      // Going round the cell: the line comes in where outside turns to inside and leaves where inside turns to outside, the mask on its left.
      for (int a = 0; a < 4; ++a) {
        if (!(s[a] && !s[(a + 1) % 4])) continue;
        for (int b = 1; b < 4; ++b) {
          const int q = (a + 4 - b) % 4;
          if (!s[q] && s[(q + 1) % 4]) { next[e[a]] = e[q]; break; }
        }
      }
    }
  std::vector<V2> best;
  double most = 0;
  while (!next.empty()) {
    std::vector<V2> l;
    long long e = next.begin()->first;
    for (auto it = next.find(e); it != next.end(); it = next.find(e)) {
      const long long c = e / 2;
      const int i = int(c % (nx + 2)) - 1, j = int(c / (nx + 2)) - 1;
      const double a = F(i, j), b = e % 2 ? F(i, j + 1) : F(i + 1, j), q = a / (a - b);
      l.push_back(e % 2 ? V2{double(i), j + q} : V2{i + q, double(j)});
      e = it->second;
      next.erase(it);
    }
    double area = 0;
    for (size_t i = 0; i < l.size(); ++i) { const V2 &a = l[i], &b = l[(i + 1) % l.size()]; area += (a[0] * b[1] - b[0] * a[1]) / 2; }
    if (std::fabs(area) > std::fabs(most)) most = area, best = std::move(l);
  }
  if (most < 0) std::reverse(best.begin(), best.end());
  return best;
}
double areaOf(const std::vector<V2>& l) {
  double area = 0;
  for (size_t i = 0; i < l.size(); ++i) { const V2 &a = l[i], &b = l[(i + 1) % l.size()]; area += (a[0] * b[1] - b[0] * a[1]) / 2; }
  return area;
}
std::vector<V2> evenly(const std::vector<V2>& l, double step, bool ring = true) {
  const size_t n = l.size(), m = ring ? n : n - 1;
  std::vector<double> s(m + 1, 0);
  for (size_t i = 0; i < m; ++i) s[i + 1] = s[i] + std::hypot(l[(i + 1) % n][0] - l[i][0], l[(i + 1) % n][1] - l[i][1]);
  const int c = std::max(ring ? 12 : 2, int(std::lround(s[m] / step)));
  std::vector<V2> o;
  size_t i = 0;
  for (int k = 0; k < c + (ring ? 0 : 1); ++k) {
    const double w = s[m] * k / c;
    while (i + 1 < m && s[i + 1] < w) ++i;
    const double t = s[i + 1] > s[i] ? std::clamp((w - s[i]) / (s[i + 1] - s[i]), 0.0, 1.0) : 0;
    const V2 &a = l[i], &b = l[(i + 1) % n];
    o.push_back({a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])});
  }
  return o;
}
bool insideOf(const std::vector<V2>& l, double x, double y) {
  bool in = false;
  for (size_t i = 0, j = l.size() - 1; i < l.size(); j = i++)
    if ((l[i][1] > y) != (l[j][1] > y) && x < (l[j][0] - l[i][0]) * (y - l[i][1]) / (l[j][1] - l[i][1]) + l[i][0]) in = !in;
  return in;
}
// The line stretched round some points.
std::vector<V2> hullOf(std::vector<V2> q) {
  std::sort(q.begin(), q.end());
  std::vector<V2> h;
  for (int way = 0; way < 2; ++way) {
    const size_t from = h.size();
    for (const V2& c : q) {
      while (h.size() > from + 1) {
        const V2 &a = h[h.size() - 2], &b = h.back();
        if ((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]) > 0) break;
        h.pop_back();
      }
      h.push_back(c);
    }
    h.pop_back();
    std::reverse(q.begin(), q.end());
  }
  return h;
}
Mask maskOf(const std::vector<V2>& l, int nx, int ny) {
  Mask m(size_t(nx) * ny, 0);
  tbb::parallel_for(0, ny, [&](int j) {
    std::vector<double> x;
    for (size_t i = 0, k = l.size() - 1; i < l.size(); k = i++)
      if ((l[i][1] > j) != (l[k][1] > j)) x.push_back((l[k][0] - l[i][0]) * (j - l[i][1]) / (l[k][1] - l[i][1]) + l[i][0]);
    std::sort(x.begin(), x.end());
    for (size_t q = 0; q + 1 < x.size(); q += 2)
      for (int i = std::max(0, int(std::ceil(x[q]))); i <= std::min(nx - 1, int(std::floor(x[q + 1]))); ++i) m[size_t(j) * nx + i] = 1;
  });
  return m;
}

// Least squares, a few unknowns (the last column the right side); false when they cannot be told apart.
template <size_t N>
bool solve(std::array<std::array<double, N + 1>, N>& m, std::array<double, N>& x) {
  for (size_t c = 0; c < N; ++c) {
    size_t p = c;
    for (size_t r = c + 1; r < N; ++r)
      if (std::fabs(m[r][c]) > std::fabs(m[p][c])) p = r;
    if (std::fabs(m[p][c]) < 1e-9) return false;
    std::swap(m[p], m[c]);
    for (size_t r = 0; r < N; ++r)
      if (r != c) {
        const double f = m[r][c] / m[c][c];
        for (size_t k = c; k <= N; ++k) m[r][k] -= f * m[c][k];
      }
  }
  for (size_t c = 0; c < N; ++c) x[c] = m[c][N] / m[c][c];
  return true;
}
/** A gently bent surface z(x, y) through points, strays left out. */
struct Bend {
  std::array<double, 6> c{};
  double cx = 0, cy = 0, s = 1;
  double at(double x, double y) const {
    x = (x - cx) / s, y = (y - cy) / s;
    return c[0] + c[1] * x + c[2] * y + c[3] * x * x + c[4] * x * y + c[5] * y * y;
  }
  bool fit(const std::vector<Vec3>& q) {
    if (q.size() < 12) return false;
    double x0 = kInf, x1 = -kInf, y0 = kInf, y1 = -kInf;
    std::vector<double> zs;
    for (const Vec3& p : q) x0 = std::min(x0, p[0]), x1 = std::max(x1, p[0]), y0 = std::min(y0, p[1]), y1 = std::max(y1, p[1]), zs.push_back(p[2]);
    cx = (x0 + x1) / 2, cy = (y0 + y1) / 2, s = std::max({(x1 - x0) / 2, (y1 - y0) / 2, 1e-6});
    c = {middle(zs), 0, 0, 0, 0, 0};
    double off = 4;
    for (int round = 0; round < 8; ++round) {
      std::array<std::array<double, 7>, 6> m{};
      std::vector<double> r;
      for (const Vec3& p : q) {
        const double x = (p[0] - cx) / s, y = (p[1] - cy) / s, h = std::fabs(p[2] - at(p[0], p[1]));
        r.push_back(h);
        if (h > off) continue;
        const double b[6] = {1, x, y, x * x, x * y, y * y};
        for (int i = 0; i < 6; ++i) {
          for (int j = 0; j < 6; ++j) m[i][j] += b[i] * b[j];
          m[i][6] += b[i] * p[2];
        }
      }
      for (int i = 0; i < 6; ++i) m[i][i] += 1e-6 * (1 + m[i][i]);
      std::array<double, 6> n;
      if (!solve<6>(m, n)) return round > 0;
      c = n;
      off = std::max(0.3, 3 * middle(r));
    }
    return true;
  }
};

// ---------------------------------------------------------------- the car

struct Car {
  Mesh mesh;       // at the working size, standing on 0
  double k = 1;    // working size over the model's
  Vec3 t{0, 0, 0}; // the model's point that is the working origin
  double L = kLong, W = 0, H = 0, roof = 0;
  Vec3 back(const Vec3& p) const { return {p[0] / k + t[0], p[1] / k + t[1], p[2] / k + t[2]}; }
};
// How wide the body is, without what stands out in a few places only (mirrors): cut across at 60 places along it. (Its
// corners alone would not do: long flat sides have none, and a slim strip along its middle may have all of them.)
double bodyWidth(const Mesh& m, const Bounds& b) {
  const double my = (b.min[1] + b.max[1]) / 2, low = b.min[2] + 0.3 * b.size[2], each = std::max(1e-9, b.size[0]) / 60;
  std::vector<double> at(60, 0), wide;
  for (size_t f = 0; f + 2 < m.idx.size(); f += 3) {
    std::array<Vec3, 3> p;
    for (int k = 0; k < 3; ++k)
      for (int e = 0; e < 3; ++e) p[k][e] = m.pos[size_t(m.idx[f + k]) * 3 + e];
    const double x0 = std::min({p[0][0], p[1][0], p[2][0]}), x1 = std::max({p[0][0], p[1][0], p[2][0]});
    if (std::max({p[0][2], p[1][2], p[2][2]}) <= low) continue;
    for (int i = std::max(0, int((x0 - b.min[0]) / each - 0.5)); i < 60; ++i) {
      const double x = b.min[0] + (i + 0.5) * each;
      if (x > x1) break;
      if (x < x0) continue;
      std::array<Vec3, 3> q;
      int n = 0;
      for (int k = 0; k < 3 && n < 2; ++k) {
        const Vec3 &u = p[k], &v = p[(k + 1) % 3];
        if ((u[0] < x) == (v[0] < x)) continue;
        q[n++] = along(u, along(v, u, -1), (x - u[0]) / (v[0] - u[0]));
      }
      if (n < 2 || std::max(q[0][2], q[1][2]) <= low) continue;
      for (int k = 0; k < 2; ++k)
        if (q[k][2] < low) q[k] = along(q[k], along(q[1 - k], q[k], -1), (low - q[k][2]) / (q[1 - k][2] - q[k][2]));
      at[i] = std::max({at[i], std::fabs(q[0][1] - my), std::fabs(q[1][1] - my)});
    }
  }
  for (const double w : at)
    if (w > 0) wide.push_back(w);
  return wide.empty() ? b.size[1] : 2 * middle(wide);
}
Car carOf(const Mesh& m) {
  Car c;
  const Bounds b = boundsOf(m.pos);
  // (No longer than kMost times that: the pictures grow with it, and a slim part would fill the memory.)
  c.k = kLong / std::max({1e-9, std::min(b.size[0], kSlim * bodyWidth(m, b)), b.size[0] / kMost});
  c.L = b.size[0] * c.k;
  const double my = (b.min[1] + b.max[1]) / 2;
  // (One mirror more on one side does not move the car's middle.)
  c.t = {(b.min[0] + b.max[0]) / 2, std::fabs(my) < 0.04 * b.size[1] ? 0 : my, b.min[2]};
  c.mesh.idx = m.idx;
  c.mesh.pos.resize(m.pos.size());
  for (size_t i = 0; i < m.pos.size(); ++i) c.mesh.pos[i] = float((m.pos[i] - c.t[i % 3]) * c.k);
  c.W = b.size[1] * c.k, c.H = b.size[2] * c.k;
  return c;
}

/** Wheels that are parts of their own (a round thing at the side on which the car stands, with its rim and hub): per triangle 1. */
std::vector<uint8_t> wheelsOf(const Mesh& m) {
  const size_t nv = m.pos.size() / 3, nt = m.idx.size() / 3;
  std::vector<uint32_t> up(nv);
  std::iota(up.begin(), up.end(), 0u);
  const auto root = [&](uint32_t v) {
    while (up[v] != v) v = up[v] = up[up[v]];
    return v;
  };
  // (points at the same place are one)
  std::vector<uint32_t> by(nv);
  std::iota(by.begin(), by.end(), 0u);
  const auto spot = [&](uint32_t v) { return std::array<float, 3>{m.pos[size_t(v) * 3], m.pos[size_t(v) * 3 + 1], m.pos[size_t(v) * 3 + 2]}; };
  std::sort(by.begin(), by.end(), [&](uint32_t a, uint32_t b) { return spot(a) < spot(b); });
  for (size_t i = 1; i < nv; ++i)
    if (spot(by[i]) == spot(by[i - 1])) up[root(by[i])] = root(by[i - 1]);
  for (size_t t = 0; t < nt; ++t)
    for (int k = 1; k < 3; ++k) up[root(m.idx[t * 3 + k])] = root(m.idx[t * 3]);
  const Bounds all = boundsOf(m.pos);
  const double L = all.size[0], W = all.size[1];
  struct Part { Vec3 lo{kInf, kInf, kInf}, hi{-kInf, -kInf, -kInf}; double far_ = 0; };
  std::unordered_map<uint32_t, Part> part;
  for (const uint32_t v : m.idx) {
    Part& q = part[root(v)];
    for (int k = 0; k < 3; ++k) q.lo[k] = std::min(q.lo[k], double(m.pos[size_t(v) * 3 + k])), q.hi[k] = std::max(q.hi[k], double(m.pos[size_t(v) * 3 + k]));
  }
  for (const uint32_t v : m.idx) {
    Part& q = part[root(v)];
    q.far_ = std::max(q.far_, std::hypot(m.pos[size_t(v) * 3] - (q.lo[0] + q.hi[0]) / 2, m.pos[size_t(v) * 3 + 2] - (q.lo[2] + q.hi[2]) / 2));
  }
  std::vector<Part> tyres;
  for (const auto& [id, q] : part) {
    const double x = q.hi[0] - q.lo[0], y = q.hi[1] - q.lo[1], z = q.hi[2] - q.lo[2];
    if (z > 0.09 * L && z < 0.22 * L && std::fabs(x - z) < 0.06 * z && y < 0.2 * L && q.far_ < 0.53 * z && q.lo[2] < all.min[2] + 0.03 * L &&
        std::fabs(q.lo[1] + q.hi[1] - all.min[1] - all.max[1]) / 2 > 0.2 * W)
      tyres.push_back(q);
  }
  std::vector<uint8_t> out(nt, 0);
  if (tyres.size() < 2) return out;
  std::unordered_map<uint32_t, bool> is;
  for (const auto& [id, q] : part)
    is[id] = std::any_of(tyres.begin(), tyres.end(), [&, &q = q](const Part& t) {
      const double e = 0.01 * L;
      return q.lo[0] > t.lo[0] - e && q.hi[0] < t.hi[0] + e && q.lo[2] > t.lo[2] - e && q.hi[2] < t.hi[2] + e && q.lo[1] > t.lo[1] - 3 * e && q.hi[1] < t.hi[1] + 3 * e;
    });
  for (size_t t = 0; t < nt; ++t) out[t] = is[root(m.idx[t * 3])];
  return out;
}

// ---------------------------------------------------------------- the cabin

/** The car's top along its middle, and the roof in it. In the units of the mesh, heights from its lowest point. */
struct Cabin {
  Vec3 lo{}, mid{};
  double L = 0, H = 0;
  double half = 0;      // half the body's width, without its mirrors
  double top = 0;       // the highest that is wide enough for a roof
  double x0 = 0, x1 = 0;  // from where to where it is all but that high
  double shoulder = 0;  // how high the body is along its sides
  bool roof = false;    // that top is a roof: long, and well above the sides
  std::vector<double> z;  // the top along the car, evenly
  double highest(double a, double b) const {
    double m = 0;
    for (size_t i = 0; i < z.size(); ++i) {
      const double x = lo[0] + (i + 0.5) * L / z.size();
      if (x > a && x < b) m = std::max(m, z[i]);
    }
    return m;
  }
};
Cabin cabinOf(const Mesh& mesh, const RayCaster& cast) {
  Cabin c;
  const Bounds b = boundsOf(mesh.pos);
  c.lo = {b.min[0], b.min[1], b.min[2]}, c.L = b.size[0], c.H = b.size[2];
  c.mid = {b.min[0] + b.size[0] / 2, b.min[1] + b.size[1] / 2, b.min[2]};
  if (std::fabs(c.mid[1]) < 0.04 * b.size[1]) c.mid[1] = 0;
  const int nx = 200, ny = 61;
  std::vector<double> h(size_t(nx) * ny, 0);
  const double reach = b.size[1] / 2;
  const auto Y = [&](int j) { return (j - ny / 2) * reach / (ny / 2); };
  tbb::parallel_for(0, nx, [&](int i) {
    for (int j = 0; j < ny; ++j) {
      const double t = cast.first({b.min[0] + (i + 0.5) * c.L / nx, c.mid[1] + Y(j), b.max[2] + 0.01 * c.H}, {0, 0, -1});
      if (std::isfinite(t)) h[size_t(i) * ny + j] = 1.01 * c.H - t;
    }
  });
  std::vector<double> wide;
  for (int i = 0; i < nx; ++i) {
    double w = 0;
    for (int j = 0; j < ny; ++j)
      if (h[size_t(i) * ny + j] > 0.3 * c.H) w = std::max(w, std::fabs(Y(j)));
    if (w > 0) wide.push_back(w);
  }
  c.half = wide.empty() ? reach : middle(wide);
  std::vector<double> sides;
  c.z.assign(nx, 0);
  for (int i = 0; i < nx; ++i) {
    std::vector<double> in, out;
    for (int j = 0; j < ny; ++j) {
      const double y = std::fabs(Y(j)) / c.half, v = h[size_t(i) * ny + j];
      if (y < 0.4) in.push_back(v);
      if (y > 0.82 && y < 0.98) out.push_back(v);
    }
    c.z[i] = middle(in, 0.25);
    if (!out.empty()) sides.push_back(middle(out));
  }
  c.shoulder = sides.empty() ? 0 : middle(sides, 0.9);
  size_t at = 1;
  std::vector<double> even(c.z);
  for (int i = 1; i + 1 < nx; ++i) even[i] = middle({c.z[i - 1], c.z[i], c.z[i + 1]});
  at = std::max_element(even.begin(), even.end()) - even.begin();
  c.top = even[at];
  size_t a = at, e = at;
  while (a > 0 && even[a - 1] > c.top - 0.08 * c.H) --a;
  while (e + 1 < even.size() && even[e + 1] > c.top - 0.08 * c.H) ++e;
  c.x0 = b.min[0] + a * c.L / nx, c.x1 = b.min[0] + (e + 1) * c.L / nx;
  // (as long as a quarter of the car's width: a screen's own frame standing up alone is no roof)
  c.roof = c.x1 - c.x0 > 0.5 * c.half && c.top > 1.12 * c.shoulder;
  return c;
}

/** Where an edge is on the car. kind: s a side, f the windscreen, b the rear window, r in the roof, o a cockpit, 0 no place for a window. */
struct Place {
  char kind = 0;
  std::string why;
  double front = 0; // where it starts along the car
  double wide = 0;  // across the car, as a part of the body's width
  bool turned = false; // it faces the other way than the window at that place would (a slat of a louvre, the front of a wing)
};
// What tells a flat rear window from a sunroof is the roof: it goes on behind a sunroof, and it has come down
// behind a rear window, however flat that is.
Place placeIt(const Cabin& c, const std::vector<Vec3>& loop, const Vec3& n) {
  Place p;
  Vec3 lo{kInf, kInf, kInf}, hi{-kInf, -kInf, -kInf};
  for (const Vec3& q : loop)
    for (int k = 0; k < 3; ++k) lo[k] = std::min(lo[k], q[k]), hi[k] = std::max(hi[k], q[k]);
  p.front = lo[0];
  p.wide = (hi[1] - lo[1]) / std::max(1e-9, 2 * c.half);
  if (std::fabs(n[1]) > 0.6 && n[2] > -0.15 && n[2] < 0.75) { p.kind = 's'; return p; }
  if (std::fabs(n[1]) > 0.3 || n[2] < -0.15) return p;
  const double x = (lo[0] + hi[0]) / 2;
  // By its facing, but the place counts before that: behind the roof's middle nothing is a windscreen, nor where the car
  // ahead of it is as high as it is.
  const auto facing = [&] {
    p.kind = n[0] < 0 ? 'f' : 'b';
    const bool behind = (c.roof ? x > (c.x0 + c.x1) / 2 : x > c.mid[0] + 0.15 * c.L);
    if (p.kind == 'f' && (behind || c.highest(-kInf, lo[0] - 0.01 * c.L) > hi[2] - c.lo[2] - 0.05 * c.H)) p.kind = behind || x > c.mid[0] ? 'b' : 0, p.turned = true;
    else if (p.kind == 'b' && x < c.mid[0] - 0.15 * c.L && (!c.roof || x < c.x0)) p.kind = 'f', p.turned = true;
  };
  if (n[2] < 0.93 && std::fabs(n[0]) > 0.12) { facing(); return p; }
  // Lying flat: the heights at its two ends, and of the car past them.
  const double part = 0.12 * (hi[0] - lo[0]);
  double zf = 0, zb = 0;
  int nf = 0, nb = 0;
  for (const Vec3& q : loop) {
    if (q[0] < lo[0] + part) zf += q[2] - c.lo[2], ++nf;
    if (q[0] > hi[0] - part) zb += q[2] - c.lo[2], ++nb;
  }
  zf /= std::max(1, nf), zb /= std::max(1, nb);
  if (!c.roof) {
    const double area = (hi[0] - lo[0]) * (hi[1] - lo[1]);
    if (n[2] > 0.93 && area > 0.04 * c.L * 2 * c.half) p.kind = 'o';
    else if (std::fabs(n[0]) > 0.12) facing();
    else p.kind = 'r';
    return p;
  }
  const double s = 0.01 * std::min(c.L, 6 * c.half);
  const double before = c.top - std::max(c.highest(lo[0] - 4 * s, lo[0] - s), zf), after = c.top - std::max(c.highest(hi[0] + s, hi[0] + 4 * s), zb);
  const double low = 0.05 * c.H, sure = 0.1 * c.H;
  if (before < low && after < low) { p.kind = 'r'; return p; }
  const bool back = after > before && x > (c.x0 + c.x1) / 2, front = before > after && x < (c.x0 + c.x1) / 2;
  p.kind = back ? 'b' : front ? 'f' : x > (c.x0 + c.x1) / 2 ? 'b' : 'f';
  if (!back && !front) p.why = "It lies flat, and the car does not fall away from the roof there.";
  else if (std::max(before, after) < sure) p.why = "It lies flat and almost as high as the roof, so it may be a sunroof.";
  return p;
}

/** A screen's own middle where the car stands a little askew: turned back about the vertical, and moved so that its middle is at y = 0. */
struct Askew {
  double turn = 0, off = 0;
  bool any() const { return turn != 0 || off != 0; }
  Vec3 facing(const Vec3& n, double way = 1) const {
    const double c = std::cos(turn), s = way * std::sin(turn);
    return {c * n[0] + s * n[1], c * n[1] - s * n[0], n[2]};
  }
  Vec3 straight(const Vec3& p) const { Vec3 q = facing(p); q[1] -= off; return q; }
  Vec3 back(const Vec3& p) const { return facing({p[0], p[1] + off, p[2]}, -1); }
};

/** A strip between two panes, too slim to stand by itself. */
struct Strip {
  double width = 0;
  Vec3 at{}, n{};          // its middle and facing
  char kind = 's';
  std::vector<Vec3> line;  // round it
};

/** A window as it is being found, all in the working size. */
struct Found {
  Vec3 n{}, c{};             // its facing (out of the car) and middle
  bool open = false;
  std::vector<Vec3> seeds;   // spots on the pane or in the hole
  std::vector<Vec3> fence;   // a pane that runs on smoothly into the skin somewhere: the line round it to stay by
  // After the second look:
  Picture p;                 // (without its pixels)
  std::vector<V2> poly;      // mm in the picture
  std::vector<double> pane, frame;
  double zMin = 0, zMax = 0; // the depths of pane and frame
  double area = 0;
  double step = 0;           // how far the pane lies below the skin round it, in the middle of all
  double sunk = 0;           // the part of the edge where the skin outside stands proud of it
  double groove = 0;         // the part of the edge where only a groove parts it from the skin: level just inside of it
  double within = 0;         // how well a few clean sides follow the edge
  double bridged = 0;        // the part of the edge that was bridged
  double lowZ = 0, highZ = 0;
  bool partner = false;
  Askew askew;
  double joined = 0;         // how wide the strip was that parted it in two
  std::vector<Strip> strips; // and all of them
  char kind = 's';           // s side, f front, b back, r roof; c: across the middle, not placed yet
  bool flush = false;        // left early: it lies level with the skin round it
  bool half = false;         // one of the two halves of a screen in two parts
  std::vector<Vec3> ring;    // the skin round it: x, y in the picture and depth
  bool alone = false;        // a side window in every way, but the other side of the car has none
  std::string why;
  double score = 0;
};

// Whether what faces this way can be at a side (s) or across the middle (c); 0: neither.
char kindOf(const Vec3& n) {
  if (std::fabs(n[1]) > 0.6 && n[2] > -0.15 && n[2] < 0.75) return 's';
  return std::fabs(n[1]) < 0.3 && n[2] > -0.15 ? 'c' : 0;
}

// The first look: smooth patches in the cabin that may be panes.
std::vector<Found> paneCandidates(const Car& car, const RayCaster& cast) {
  struct View { Vec3 d; char kind; };
  const std::vector<View> views{{{0, 1, -0.33}, 's'}, {{0, -1, -0.33}, 's'}, {{0.75, 0, -0.6}, 'c'}, {{0.5, 0, -0.87}, 'c'}, {{-0.5, 0, -0.87}, 'c'}, {{-0.85, 0, -0.52}, 'c'}, {{-0.13, 0, -0.99}, 'c'}};
  std::vector<std::vector<Found>> by(views.size());
  tbb::parallel_for(size_t(0), views.size(), [&](size_t w) {
    const Frame f = frameOf(views[w].d);
    Picture p;
    p.u = f.u, p.v = f.v, p.d = f.d, p.g = 0.1;
    double lo[2] = {kInf, kInf}, hi[2] = {-kInf, -kInf}, near_ = kInf;
    for (size_t i = 0; i < car.mesh.pos.size(); i += 3) {
      const Vec3 q{car.mesh.pos[i], car.mesh.pos[i + 1], car.mesh.pos[i + 2]};
      const double a = dot(q, f.u), b = dot(q, f.v);
      near_ = std::min(near_, dot(q, f.d));
      if (q[2] < 0.42 * car.H) continue;
      lo[0] = std::min(lo[0], a), hi[0] = std::max(hi[0], a), lo[1] = std::min(lo[1], b), hi[1] = std::max(hi[1], b);
    }
    p.o = along(along(along({0, 0, 0}, f.u, lo[0] - 1), f.v, lo[1] - 1), f.d, near_ - 1);
    p.nx = int((hi[0] - lo[0] + 2) / p.g), p.ny = int((hi[1] - lo[1] + 2) / p.g);
    shoot(car.mesh, cast, p, [](double, double) { return 0.0; });
    const Mask ok = smoothOf(p, 13, 0.1);
    const Labels l = labelsOf(ok, p.nx, p.ny);
    struct Sum { Vec3 c{0, 0, 0}, n{0, 0, 0}; double low = kInf, high = -kInf; bool rim = false; std::vector<size_t> px; };
    std::vector<int> slot(l.size.size(), -1);
    std::vector<Sum> sums;
    for (size_t i = 0; i < l.size.size(); ++i)
      if (l.size[i] * p.g * p.g > 8) slot[i] = int(sums.size()), sums.emplace_back();
    for (size_t k = 0; k < l.of.size(); ++k) {
      if (l.of[k] < 0 || slot[l.of[k]] < 0) continue;
      Sum& s = sums[slot[l.of[k]]];
      const int i = int(k % p.nx), j = int(k / p.nx);
      const Vec3 q = p.point(i * p.g, j * p.g, p.z[k]);
      const double foreshort = 1 / std::max(0.2, -(p.n[k][0] * p.d[0] + p.n[k][1] * p.d[1] + p.n[k][2] * p.d[2]));
      for (int e = 0; e < 3; ++e) s.c[e] += q[e], s.n[e] += p.n[k][e] * foreshort;
      s.low = std::min(s.low, q[2]), s.high = std::max(s.high, q[2]);
      s.rim = s.rim || i == 0 || j == 0 || i == p.nx - 1 || j == p.ny - 1;
      s.px.push_back(k);
    }
    for (Sum& s : sums) {
      Found c;
      c.n = unit(s.n);
      for (int e = 0; e < 3; ++e) c.c[e] = s.c[e] / s.px.size();
      if (s.rim || kindOf(c.n) != views[w].kind || c.c[2] < 0.5 * car.roof || s.low < 0.36 * car.roof || s.high < 0.6 * car.roof) continue;
      // Spots well inside it.
      Mask m(l.of.size(), 0);
      for (const size_t k : s.px) m[k] = 1;
      const Mask in = shrunk(m, p.nx, p.ny, 0.35 / p.g);
      std::vector<size_t> px;
      for (const size_t k : s.px)
        if (in[k]) px.push_back(k);
      if (px.size() < 40) continue;
      for (size_t i = 0; i < 160; ++i) {
        const size_t k = px[i * px.size() / 160];
        c.seeds.push_back(p.point(int(k % p.nx) * p.g, int(k / p.nx) * p.g, p.z[k]));
      }
      c.area = s.px.size() * p.g * p.g / std::max(0.2, -dot(c.n, p.d));
      c.kind = views[w].kind;
      by[w].push_back(std::move(c));
    }
  });
  std::vector<Found> all;
  for (auto& v : by)
    for (Found& c : v) {
      // The same patch seen in two pictures: the larger sight of it.
      const auto o = std::find_if(all.begin(), all.end(), [&](const Found& a) {
        const Vec3 d = along(a.c, c.c, -1);
        return a.kind == c.kind && dot(a.n, c.n) > 0.95 && std::sqrt(dot(d, d)) < 2 && std::min(a.area, c.area) > 0.75 * std::max(a.area, c.area);
      });
      if (o == all.end()) all.push_back(std::move(c));
      else if (c.area > o->area) *o = std::move(c);
    }
  return all;
}

// An edge found with rays (windowfind.cpp), for a closer look.
Found foundOf(const WindowEdge& e) {
  Found c;
  c.open = e.opening, c.n = e.normal, c.c = e.centre, c.kind = kindOf(e.normal), c.area = e.area;
  // The loop's spots, drawn towards its middle.
  for (const double part : {0.6, 0.35})
    for (size_t i = 0; i < 80 && (part > 0.5 || !e.opening); ++i) c.seeds.push_back(along(e.centre, along(e.loop[i * e.loop.size() / 80], e.centre, -1), part));
  c.ring = e.loop;
  return c;
}
std::vector<Found> holeCandidates(const Car& car, const RayCaster& cast) {
  std::vector<Found> all;
  for (const WindowEdge& e : findEdges(car.mesh, cast, 4, EdgeKind::openings))
    if (kindOf(e.normal) && e.centre[2] >= 0.45 * car.roof) all.push_back(foundOf(e));
  return all;
}

// The second look: square to the frame, from just outside it. False when there is no edge all round.
// brief: a pane that lies flush with the skin round it (a roof, a bonnet) is left as soon as that shows: f.flush.
// twin: the same window on the other side of the car, where nothing lies over it: its edge is bridged no further than that one goes.
bool trace(const Car& car, const RayCaster& cast, Found& f, bool brief = false, const Found* twin = nullptr) {
  Bend skin;
  bool bent = false;
  Mask m, raw;
  Picture p;
  double half[2] = {0, 0};
  {
    const Frame fr = frameOf({-f.n[0], -f.n[1], -f.n[2]});
    for (const auto* list : {&f.seeds, &f.ring})
      for (const Vec3& s : *list) half[0] = std::max(half[0], std::fabs(dot(along(s, f.c, -1), fr.u))), half[1] = std::max(half[1], std::fabs(dot(along(s, f.c, -1), fr.v)));
    half[0] += f.open && f.ring.empty() ? 12 : 7, half[1] += 7;
  }
  Vec3 n = f.n, c = f.c;
  const double g = 0.05;
  for (int round = 0; round < 3; ++round) {
    const Frame fr = frameOf({-n[0], -n[1], -n[2]});
    p = Picture{};
    p.u = fr.u, p.v = fr.v, p.d = fr.d, p.g = round > 1 ? g : 0.1;
    p.nx = int(2 * half[0] / p.g) + 1, p.ny = int(2 * half[1] / p.g) + 1;
    p.o = along(along(c, p.u, -half[0]), p.v, -half[1]);
    const double before = round ? 1.2 : 5;
    shoot(car.mesh, cast, p, [&](double x, double y) { return bent ? skin.at(x, y) - before : -before; });
    m.assign(p.z.size(), 0);
    const auto pixel = [&](const Vec3& s) -> long long {
      const Vec3 q = along(s, p.o, -1);
      const int i = int(std::lround(dot(q, p.u) / p.g)), j = int(std::lround(dot(q, p.v) / p.g));
      return p.has(i, j) ? (long long)p.at(i, j) : -1;
    };
    Mask ok;
    if (f.open) {
      ok.resize(p.z.size());
      for (int j = 0; j < p.ny; ++j)
        for (int i = 0; i < p.nx; ++i) ok[p.at(i, j)] = p.z[p.at(i, j)] > (bent ? skin.at(i * p.g, j * p.g) : 0) + 2.5;
      if (!round && !f.ring.empty()) {
        // (A bent screen's bonnet lies as far back as the hole does: the first look stays by the hole's own loop.)
        std::vector<V2> line;
        for (const Vec3& s : f.ring) {
          const Vec3 q = along(s, p.o, -1);
          line.push_back({dot(q, p.u) / p.g, dot(q, p.v) / p.g});
        }
        const Mask by = grown(maskOf(line, p.nx, p.ny), p.nx, p.ny, 1 / p.g);
        for (size_t k = 0; k < ok.size(); ++k) ok[k] = ok[k] && by[k];
      }
    } else {
      ok = smoothOf(p, 13, 0.06);
      if (!f.fence.empty()) {
        std::vector<V2> line;
        for (const Vec3& s : f.fence) { const Vec3 q = along(s, p.o, -1); line.push_back({dot(q, p.u) / p.g, dot(q, p.v) / p.g}); }
        const Mask by = grown(maskOf(line, p.nx, p.ny), p.nx, p.ny, 0.3 / p.g);
        for (size_t k = 0; k < ok.size(); ++k) ok[k] = ok[k] && by[k];
      }
    }
    const Labels l = labelsOf(ok, p.nx, p.ny);
    // The patches most of whose seeds hit them.
    std::vector<int> hits(l.size.size(), 0);
    int all = 0;
    for (const Vec3& s : f.seeds) {
      const long long k = pixel(s);
      if (k < 0 || l.of[k] < 0) continue;
      ++all, ++hits[l.of[k]];
    }
    if (!all) return false;
    for (size_t k = 0; k < m.size(); ++k) m[k] = l.of[k] >= 0 && hits[l.of[k]] * 25 >= all;
    if (!f.open) m = grown(m, p.nx, p.ny, 1);
    raw = m;
    m = closed(m, p.nx, p.ny, 3.0 / p.g);
    fillHoles(m, p.nx, p.ny);
    if (atRim(m, p.nx, p.ny)) return false;
    // The skin round it: its bend and its facing.
    const auto d = distanceTo(m, p.nx, p.ny);
    f.ring.clear();
    double x0 = kInf, x1 = -kInf, y0 = kInf, y1 = -kInf;
    std::vector<Vec3> q;
    for (int j = 0; j < p.ny; ++j)
      for (int i = 0; i < p.nx; ++i) {
        const size_t k = p.at(i, j);
        if (m[k]) x0 = std::min(x0, i * p.g), x1 = std::max(x1, i * p.g), y0 = std::min(y0, j * p.g), y1 = std::max(y1, j * p.g);
        if (d[k] * p.g > 0.25 && d[k] * p.g < 0.7 && p.z[k] < kMiss && (i + j) % 3 == 0) q.push_back({i * p.g, j * p.g, p.z[k]});
      }
    if (!skin.fit(q)) return false;
    for (const Vec3& s : q)
      if (std::fabs(s[2] - skin.at(s[0], s[1])) < 1.5) f.ring.push_back(s);
    if (f.ring.size() < q.size() / 2) return false;
    if (!round) {
      double low = kInf, high = -kInf;
      for (const Vec3& s : f.ring) { const double z = p.point(s[0], s[1], s[2])[2]; low = std::min(low, z), high = std::max(high, z); }
      if (high < 0.55 * car.roof || low < 0.33 * car.roof) return false;  // (a door, a bumper)
    }
    if (round == 1 && brief && !f.open) {
      Mask no(m.size());
      for (size_t k = 0; k < m.size(); ++k) no[k] = !m[k];
      const auto in = distanceTo(no, p.nx, p.ny);
      size_t all = 0, deep = 0;
      for (int j = 0; j < p.ny; ++j)
        for (int i = 0; i < p.nx; ++i) {
          const size_t k = p.at(i, j);
          if (raw[k] && in[k] * p.g < 0.6 && p.z[k] < kMiss) ++all, deep += p.z[k] - skin.at(i * p.g, j * p.g) > 0.05;
        }
      if (deep < 0.3 * all) { f.flush = true; return false; }
    }
    if (round == 2) break;
    // The next look: square to the ring's own plane, round the region's middle.
    std::array<std::array<double, 4>, 3> a{};
    for (const Vec3& s : f.ring) {
      const double b[3] = {1, s[0], s[1]};
      for (int i = 0; i < 3; ++i) {
        for (int k = 0; k < 3; ++k) a[i][k] += b[i] * b[k];
        a[i][3] += b[i] * s[2];
      }
    }
    std::array<double, 3> h;
    if (!solve<3>(a, h)) return false;
    std::vector<Vec3> space;
    for (const Vec3& s : f.ring) space.push_back(p.point(s[0], s[1], s[2]));
    const double mx = (x0 + x1) / 2, my = (y0 + y1) / 2;
    c = p.point(mx, my, h[0] + h[1] * mx + h[2] * my);
    n = unit(along(along({-p.d[0], -p.d[1], -p.d[2]}, p.u, h[1]), p.v, h[2]));
    // Its spots for the next look: on the region itself.
    f.seeds.clear();
    const Mask in = shrunk(raw, p.nx, p.ny, 0.3 / p.g);
    std::vector<size_t> px;
    for (size_t k = 0; k < in.size(); ++k)
      if (in[k]) px.push_back(k);
    if (px.empty()) return false;
    for (size_t i = 0; i < 300; ++i) {
      const size_t k = px[i * px.size() / 300];
      const double x = int(k % p.nx) * p.g, y = int(k / p.nx) * p.g;
      f.seeds.push_back(p.point(x, y, f.open ? skin.at(x, y) : p.z[k]));
    }
    const Frame nf = frameOf({-n[0], -n[1], -n[2]});
    half[0] = half[1] = 0;
    for (const Vec3& s : space) half[0] = std::max(half[0], std::fabs(dot(along(s, c, -1), nf.u))), half[1] = std::max(half[1], std::fabs(dot(along(s, c, -1), nf.v)));
    half[0] += 5, half[1] += 5;
    // The bend, told in the next picture.
    const Vec3 o = along(along(c, nf.u, -half[0]), nf.v, -half[1]);
    std::vector<Vec3> told;
    for (const Vec3& s : space) { const Vec3 r = along(s, o, -1); told.push_back({dot(r, nf.u), dot(r, nf.v), dot(r, nf.d)}); }
    // (A bulging pane stands proud of its frame: the look starts outside both.)
    if (!f.open)
      for (const Vec3& s : f.seeds) { const Vec3 r = along(s, o, -1); told.push_back({dot(r, nf.u), dot(r, nf.v), dot(r, nf.d)}); }
    bent = skin.fit(told);
  }
  f.n = {-p.d[0], -p.d[1], -p.d[2]}, f.c = c;

  // A screen is the same on both sides of the car's middle: what lies over it on one side only is told by the other.
  f.askew = {};
  if (f.kind != 's' && std::fabs(f.n[1]) < 0.06 && std::fabs(p.u[1]) > 0.99) {
    double turn = -2 * p.o[1] / (p.u[1] * p.g);  // pixel i mirrors to turn - i
    // On a car that stands askew the screen's own middle lies beside the car's: where its two sides are most alike.
    if (std::fabs(p.u[0]) > 0.004 || std::fabs(p.o[1] + p.u[1] * p.g * p.nx / 2) > 0.3) {
      const auto unlike = [&](double t) {
        size_t n = 0;
        for (int j = 0; j < p.ny; j += 4)
          for (int i = 0; i < p.nx; i += 2) {
            const int q = int(std::lround(t - i));
            n += m[p.at(i, j)] != (p.has(q, j) && m[p.at(q, j)]);
          }
        return n;
      };
      const double from = turn, usual = double(unlike(from));
      double least = usual;
      for (double s = -7 / p.g; s <= 7 / p.g; s += 1)
        if (const double n = double(unlike(from + s)); n < least) least = n, turn = from + s;
      if (least > 0.7 * usual) turn = from;
      if (turn != from) {
        const double w = p.u[1] > 0 ? 1 : -1;
        f.askew.turn = std::atan2(-w * p.u[0], w * p.u[1]);
        f.askew.off = f.askew.facing(p.point(turn / 2 * p.g, p.ny / 2 * p.g, 0))[1];
      }
    }
    Mask both = m;
    size_t all = 0, more = 0;
    for (int j = 0; j < p.ny; ++j)
      for (int i = 0; i < p.nx; ++i) {
        const int q = int(std::lround(turn - i));
        all += m[p.at(i, j)];
        if (!m[p.at(i, j)] && p.has(q, j) && m[p.at(q, j)]) both[p.at(i, j)] = 1, ++more;
      }
    // Only thick differences count, and only small ones: else the two sides are not alike.
    if (more < 0.12 * all) {
      Mask d(m.size());
      for (size_t k = 0; k < m.size(); ++k) d[k] = both[k] && !m[k];
      const Mask core = shrunk(d, p.nx, p.ny, 0.12 / p.g);
      const Labels l = labelsOf(d, p.nx, p.ny);
      std::vector<uint8_t> take(l.size.size(), 0);
      for (size_t k = 0; k < m.size(); ++k)
        if (core[k]) take[l.of[k]] = 1;
      size_t got = 0;
      for (size_t k = 0; k < m.size(); ++k)
        if (l.of[k] >= 0 && take[l.of[k]]) m[k] = 1, ++got;
      if (got) f.bridged = double(got) / all, m = closed(m, p.nx, p.ny, 1.0 / p.g);
    }
  }

  // Where something lies over the edge: whole clean sides bridge it.
  const double calm = (f.open ? 0.16 : 0.07) / p.g;
  std::vector<V2> edge = contourOf(m, p.nx, p.ny, calm);
  if (edge.size() < 12) return false;
  {
    std::vector<Vec3> loop;
    for (const V2& q : evenly(edge, 0.1 / p.g)) loop.push_back(p.point(q[0] * p.g, q[1] * p.g, skin.at(q[0] * p.g, q[1] * p.g)));
    const bool centred = f.kind != 's' && std::fabs(f.n[1]) < 0.12 && std::fabs(f.askew.straight(f.c)[1]) < 1.5;
    for (Vec3& s : loop) s = f.askew.straight(s);
    CleanOutline o = cleanOutline(loop, f.askew.facing(f.n), centred);
    for (Vec3& s : o.points) s = f.askew.back(s);
    f.within = o.within;
    if (o.points.size() >= 6) {
      // Its line: every side as the bend through its middle, corners as the traced edge has them (they are left out below).
      std::vector<V2> line;
      const size_t N = o.points.size();
      const auto flat = [&](const Vec3& s) { const Vec3 r = along(s, p.o, -1); return V2{dot(r, p.u) / p.g, dot(r, p.v) / p.g}; };
      for (size_t i = 0; i < N; i += 2) {
        const V2 a = flat(o.points[i]), b = flat(o.points[i + 1]), e = flat(o.points[(i + 2) % N]);
        for (int s = 0; s < 40; ++s) {
          const double t = s / 40.0, wa = (1 - t) * (1 - 2 * t), wb = 4 * t * (1 - t), we = t * (2 * t - 1);
          line.push_back({wa * a[0] + wb * b[0] + we * e[0], wa * a[1] + wb * b[1] + we * e[1]});
        }
      }
      const Mask whole = maskOf(line, p.nx, p.ny);
      Mask more(m.size());
      for (size_t k = 0; k < m.size(); ++k) more[k] = whole[k] && !m[k];
      if (twin)
        for (size_t k = 0; k < m.size(); ++k) {
          if (!more[k]) continue;
          const double x = double(k % p.nx) * p.g, y = double(k / p.nx) * p.g;
          Vec3 q = p.point(x, y, skin.at(x, y));
          q[1] = -q[1];
          q = along(q, twin->p.o, -1);
          more[k] = insideOf(twin->poly, dot(q, twin->p.u), dot(q, twin->p.v));
        }
      // Beside a hole, past a line stretched round it, what lies level with the skin is the body itself. (Inside that line it bites
      // into the hole: the foot of a mirror.)
      if (f.open) {
        const std::vector<V2> round = hullOf(edge);
        for (size_t k = 0; k < m.size(); ++k) {
          const double x = double(k % p.nx), y = double(k / p.nx);
          if (more[k] && std::fabs(p.z[k] - skin.at(x * p.g, y * p.g)) < 0.3 && !insideOf(round, x, y)) more[k] = 0;
        }
      }
      // Only real bites: thicker than half a millimetre, and not the rounding of a corner.
      const Mask core = shrunk(more, p.nx, p.ny, 0.3 / p.g);
      const Labels l = labelsOf(more, p.nx, p.ny);
      std::vector<uint8_t> take(l.size.size(), 0);
      for (size_t k = 0; k < m.size(); ++k)
        if (core[k] && l.of[k] >= 0) take[l.of[k]] = 1;
      for (size_t i = 0; i < N; i += 2) {
        const V2 a = flat(o.points[i]);
        const int x = int(std::lround(a[0])), y = int(std::lround(a[1])), r = int(0.25 / p.g) + 1;
        for (int j = y - r; j <= y + r; ++j)
          for (int q = x - r; q <= x + r; ++q)
            if (p.has(q, j) && l.of[p.at(q, j)] >= 0) take[l.of[p.at(q, j)]] = 0;
      }
      size_t got = 0, all = 0;
      if (o.within > 0.6)
        for (size_t k = 0; k < m.size(); ++k) {
          if (more[k] && take[l.of[k]]) m[k] = 1, ++got;
          all += m[k];
        }
      if (got) {
        f.bridged += double(got) / all;
        m = closed(m, p.nx, p.ny, 1.0 / p.g);
        edge = contourOf(m, p.nx, p.ny, calm);
      }
    }
  }
  f.poly.clear();
  for (const V2& q : evenly(edge, 0.25 / p.g)) f.poly.push_back({q[0] * p.g, q[1] * p.g});
  f.area = areaOf(f.poly);

  // The depth of the pane at each point of the edge: a small plane through the pane beside it, read at the point; and of the skin outside.
  const size_t N = f.poly.size();
  f.pane.assign(N, NAN), f.frame.assign(N, NAN);
  std::vector<double> proud(N, NAN), level(N, NAN);
  const Mask pane = shrunk(raw, p.nx, p.ny, 2);
  tbb::parallel_for(size_t(0), N, [&](size_t i) {
    const V2 &a = f.poly[(i + N - 1) % N], &b = f.poly[(i + 1) % N], &q = f.poly[i];
    const double l = std::max(1e-9, std::hypot(b[0] - a[0], b[1] - a[1]));
    const V2 out{(b[1] - a[1]) / l, -(b[0] - a[0]) / l};
    const int x = int(std::lround(q[0] / p.g)), y = int(std::lround(q[1] / p.g)), r = int(0.75 / p.g);
    std::array<std::array<double, 4>, 3> s{};
    std::vector<double> skinZ, high;
    double low = kInf, top = -kInf;
    int n = 0;
    for (int j = y - r; j <= y + r; ++j)
      for (int k = x - r; k <= x + r; ++k) {
        if (!p.has(k, j) || p.z[p.at(k, j)] >= kMiss) continue;
        const double dx = k * p.g - q[0], dy = j * p.g - q[1], z = p.z[p.at(k, j)], far_ = dx * out[0] + dy * out[1], side = std::fabs(dx * out[1] - dy * out[0]);
        if (!f.open && pane[p.at(k, j)] && std::hypot(dx, dy) < 0.6) {
          const double e[3] = {1, dx, dy};
          for (int u = 0; u < 3; ++u) {
            for (int v = 0; v < 3; ++v) s[u][v] += e[u] * e[v];
            s[u][3] += e[u] * z;
          }
          low = std::min(low, z), top = std::max(top, z), ++n;
        }
        if (!m[p.at(k, j)] && side < 0.12 && std::fabs(z - skin.at(k * p.g, j * p.g)) < 2.5) {
          if (far_ > 0.2 && far_ < 0.7) skinZ.push_back(z);
          if (far_ > 0.05) high.push_back(z);
        }
      }
    std::array<double, 3> h;
    if (n > 8 && solve<3>(s, h)) f.pane[i] = std::clamp(h[0], low - 0.15, top + 0.15);
    if (skinZ.size() > 2) f.frame[i] = middle(skinZ);
    if (high.size() > 2 && std::isfinite(f.pane[i])) proud[i] = f.pane[i] - middle(high, 0.1);
    // The pane a little further in, run on to the edge: a lid with a groove round it is level with the skin there.
    if (!f.open && std::isfinite(f.pane[i]) && std::isfinite(f.frame[i])) {
      double sx = 0, sz = 0, sxx = 0, sxz = 0;
      int c = 0;
      for (double in = 1.1; in < 2.6; in += p.g) {
        const int a2 = int(std::lround((q[0] - in * out[0]) / p.g)), b2 = int(std::lround((q[1] - in * out[1]) / p.g));
        if (!p.has(a2, b2) || !pane[p.at(a2, b2)]) continue;
        const double z = p.z[p.at(a2, b2)] - skin.at(a2 * p.g, b2 * p.g);
        sx += in, sz += z, sxx += in * in, sxz += in * z, ++c;
      }
      const double d = c * sxx - sx * sx;
      if (c > 15 && d > 0) level[i] = f.pane[i] - f.frame[i] > 0.15 && (sz * sxx - sx * sxz) / d < 0.3 * (f.pane[i] - f.frame[i]) ? 1 : 0;
    }
  });
  int seen = 0, sunk = 0;
  for (const double x : proud)
    if (std::isfinite(x)) ++seen, sunk += x > 0.05;
  f.sunk = seen > int(N) / 3 ? double(sunk) / seen : 0;
  int asked = 0, grooved = 0;
  for (const double x : level)
    if (std::isfinite(x)) ++asked, grooved += x > 0;
  f.groove = asked > int(N) / 3 ? double(grooved) / asked : 0;
  // Gaps filled from both sides, short dips towards the viewer (a wiper on the pane) closed, then evened out.
  const auto even = [&](std::vector<double>& z, bool dips) {
    std::vector<size_t> known;
    for (size_t i = 0; i < N; ++i)
      if (std::isfinite(z[i])) known.push_back(i);
    if (known.empty()) return false;
    std::vector<double> w(N);
    for (size_t k = 0; k < known.size(); ++k) {
      const size_t a = known[k], b = known[(k + 1) % known.size()], run = (b + N - a) % N ? (b + N - a) % N : N;
      for (size_t i = 0; i < run; ++i) w[(a + i) % N] = z[a] + (z[b] - z[a]) * double(i) / run;
    }
    double len = 0;
    for (size_t i = 0; i < N; ++i) len += std::hypot(f.poly[(i + 1) % N][0] - f.poly[i][0], f.poly[(i + 1) % N][1] - f.poly[i][1]) / N;
    const auto wide = [&](const std::vector<double>& a, double mm, bool most) {
      const int r = std::min(int(N) / 4, int(std::lround(mm / len)));
      std::vector<double> o(N);
      for (int i = 0; i < int(N); ++i) {
        double x = a[i];
        for (int e = -r; e <= r; ++e) { const double y = a[(i + e + 2 * N) % N]; x = most ? std::max(x, y) : std::min(x, y); }
        o[i] = x;
      }
      return o;
    };
    if (dips) w = wide(wide(w, 1.5, true), 1.5, false);
    const double soft = 0.5;
    const int r = std::min(int(N) / 4, int(std::ceil(3 * soft / len)));
    for (int i = 0; i < int(N); ++i) {
      double a = 0, b = 0;
      for (int e = -r; e <= r; ++e) { const double q = std::exp(-e * e * len * len / (2 * soft * soft)); a += q * w[(i + e + 2 * N) % N], b += q; }
      z[i] = a / b;
    }
    return true;
  };
  if (!even(f.frame, false)) return false;
  if (f.open || !even(f.pane, true)) f.pane = f.frame;
  f.step = 0;
  if (!f.open) {
    std::vector<double> step(N);
    for (size_t i = 0; i < N; ++i) step[i] = f.pane[i] - f.frame[i];
    f.step = middle(step);
  }
  f.zMin = kInf, f.zMax = -kInf;
  for (const auto* v : {&f.pane, &f.frame})
    for (const double z : *v) f.zMin = std::min(f.zMin, z), f.zMax = std::max(f.zMax, z);
  if (!f.open)
    for (size_t k = 0; k < raw.size(); ++k)
      if (raw[k] && p.z[k] < kMiss) f.zMin = std::min(f.zMin, double(p.z[k])), f.zMax = std::max(f.zMax, double(p.z[k]));
  f.lowZ = kInf, f.highZ = -kInf;
  Vec3 mid{0, 0, 0};
  for (size_t i = 0; i < N; ++i) {
    const Vec3 s = p.point(f.poly[i][0], f.poly[i][1], f.frame[i]);
    f.lowZ = std::min(f.lowZ, s[2]), f.highZ = std::max(f.highZ, s[2]);
    for (int e = 0; e < 3; ++e) mid[e] += s[e] / N;
  }
  f.c = mid;
  p.z.clear(), p.n.clear();
  f.p = p;
  return f.area > 8;
}

// Whether two are the same window (seen from two sides, or a part of each other).
double overlap(const Found& a, const Found& b) {
  if (dot(a.n, b.n) < 0.8) return 0;
  std::vector<V2> q;
  double off = 0;
  for (size_t i = 0; i < b.poly.size(); ++i) {
    const Vec3 s = along(b.p.point(b.poly[i][0], b.poly[i][1], b.frame[i]), a.p.o, -1);
    q.push_back({dot(s, a.p.u), dot(s, a.p.v)}), off += dot(s, a.p.d) / b.poly.size();
  }
  if (off < a.zMin - 4 || off > a.zMax + 4) return 0;
  double both = 0;
  const double g = 0.4;
  double x0 = kInf, x1 = -kInf, y0 = kInf, y1 = -kInf;
  for (const V2& s : a.poly) x0 = std::min(x0, s[0]), x1 = std::max(x1, s[0]), y0 = std::min(y0, s[1]), y1 = std::max(y1, s[1]);
  for (double y = y0; y < y1; y += g)
    for (double x = x0; x < x1; x += g) both += insideOf(a.poly, x, y) && insideOf(q, x, y) ? g * g : 0;
  return both / std::min(a.area, areaOf(q));
}

/** A thin sheet over an outline: held at the skin round it, else as slack-free as a soap film. at(x, y, z): the point in the model. */
Mesh sheetOver(const std::vector<V2>& poly, const std::vector<Vec3>& ring, double g, const std::function<Vec3(double, double, double)>& at, const Vec3& out) {
  double x0 = kInf, x1 = -kInf, y0 = kInf, y1 = -kInf;
  for (const V2& s : poly) x0 = std::min(x0, s[0]), x1 = std::max(x1, s[0]), y0 = std::min(y0, s[1]), y1 = std::max(y1, s[1]);
  x0 -= 2.5 * g, y0 -= 2.5 * g;
  const int nx = int((x1 - x0) / g) + 5, ny = int((y1 - y0) / g) + 5;
  Mask in(size_t(nx) * ny, 0);
  for (int j = 0; j < ny; ++j)
    for (int i = 0; i < nx; ++i) in[size_t(j) * nx + i] = insideOf(poly, x0 + i * g, y0 + j * g);
  const Mask m = grown(in, nx, ny, 1.5);
  std::vector<double> z(m.size(), 0);
  std::vector<size_t> core;
  tbb::parallel_for(0, ny, [&](int j) {
    for (int i = 0; i < nx; ++i) {
      if (!m[size_t(j) * nx + i]) continue;
      double a = 0, b = 0;
      for (const Vec3& s : ring) {
        const double d = std::hypot(s[0] - x0 - i * g, s[1] - y0 - j * g), w = 1 / std::pow(d * d + 0.05, 3);
        a += w * s[2], b += w;
      }
      z[size_t(j) * nx + i] = a / b;
    }
  });
  for (int j = 1; j < ny - 1; ++j)
    for (int i = 1; i < nx - 1; ++i) {
      const size_t k = size_t(j) * nx + i;
      if (in[k] && m[k - 1] && m[k + 1] && m[k - nx] && m[k + nx]) core.push_back(k);
    }
  const double w = 2 / (1 + 3.14159 / std::max(nx, ny));
  for (int round = 0; round < 12 * std::max(nx, ny); ++round) {
    double most = 0;
    for (const size_t k : core) {
      const double e = (z[k - 1] + z[k + 1] + z[k - nx] + z[k + nx]) / 4 - z[k];
      z[k] += w * e, most = std::max(most, std::fabs(e));
    }
    if (most < 1e-5) break;
  }
  Mesh r;
  std::vector<int> id(m.size(), -1);
  const auto put = [&](int i, int j) {
    int& v = id[size_t(j) * nx + i];
    if (v < 0) {
      v = int(r.pos.size() / 3);
      const Vec3 q = at(x0 + i * g, y0 + j * g, z[size_t(j) * nx + i]);
      for (const double e : q) r.pos.push_back(float(e));
    }
    return uint32_t(v);
  };
  for (int j = 0; j + 1 < ny; ++j)
    for (int i = 0; i + 1 < nx; ++i) {
      const size_t k = size_t(j) * nx + i;
      if (!m[k] || !m[k + 1] || !m[k + nx] || !m[k + nx + 1]) continue;
      const uint32_t a = put(i, j), b = put(i + 1, j), c = put(i + 1, j + 1), d = put(i, j + 1);
      for (const uint32_t v : {a, b, c, a, c, d}) r.idx.push_back(v);
    }
  if (!r.idx.empty()) {
    double way = 0;
    for (size_t f = 0; f < r.faceCount(); ++f) way += dot(faceFrame(r.pos, r.idx, uint32_t(f)).normal, out);
    if (way < 0)
      for (size_t f = 0; f < r.idx.size(); f += 3) std::swap(r.idx[f + 1], r.idx[f + 2]);
  }
  return r;
}

bool listed(const nlohmann::json& p, const char* key, const std::string& id) {
  if (!p.is_object() || !p.contains(key) || !p[key].is_array()) return false;
  for (const auto& x : p[key])
    if (x.is_string() && x.get<std::string>() == id) return true;
  return false;
}

// ---------------------------------------------------------------- windows

// Two panes with a mere line between them (a groove, a printed line) are one window; so are two with a strip between them
// too narrow to stand as a post: left in, it would break off. Gives that strip, its width 0 for two windows.
Strip onePane(const RayCaster& cast, const Found& a, const Found& b, double least_) {
  if (a.open || b.open || a.kind != b.kind || dot(a.n, b.n) < 0.985) return {};
  const double reach = std::max(1.2, 1.5 * least_);
  std::vector<double> gap, proud;
  double len = 0;
  Vec3 mid{0, 0, 0};
  std::vector<Vec3> q;
  for (size_t i = 0; i < b.poly.size(); ++i) q.push_back(b.p.point(b.poly[i][0], b.poly[i][1], b.pane[i]));
  for (size_t i = 0; i < a.poly.size(); ++i) {
    const Vec3 s = a.p.point(a.poly[i][0], a.poly[i][1], a.pane[i]);
    double least = kInf;
    size_t at = 0;
    for (size_t k = 0; k < q.size(); ++k) {
      const Vec3 e = along(q[k], s, -1);
      const double d = std::sqrt(dot(e, e));
      if (d < least) least = d, at = k;
    }
    if (least > reach) continue;
    len += 0.25, gap.push_back(least), mid = along(mid, along(s, q[at], 1), 0.5);
    double most = -kInf;
    for (int k = 1; k < 8; ++k) {
      const Vec3 m = along(along(s, along(q[at], s, -1), k / 8.0), a.p.d, -1.0);
      const auto h = cast.firstHit(m, a.p.d);
      if (h.face >= 0 && std::isfinite(h.t)) most = std::max(most, 1.0 - h.t);
    }
    if (std::isfinite(most)) proud.push_back(most);
  }
  const double tall = std::min(a.highZ - a.lowZ, b.highZ - b.lowZ);
  Strip r;
  if (!(len > 0.7 * tall && !proud.empty() && (middle(proud) < 0.12 || middle(gap) < least_))) return r;
  r.width = middle(gap), r.kind = a.kind, r.n = unit(along(a.n, b.n, 1)), r.at = along({0, 0, 0}, mid, 1.0 / gap.size());
  // Its outline: what lies close to both panes and in neither, seen along the first one's picture.
  using manifold::CrossSection;
  const auto flat = [&](const Found& f) {
    manifold::SimplePolygon p;
    for (size_t i = 0; i < f.poly.size(); ++i) {
      const Vec3 s = along(f.p.point(f.poly[i][0], f.poly[i][1], f.pane[i]), a.p.o, -1);
      p.push_back({dot(s, a.p.u), dot(s, a.p.v)});
    }
    return CrossSection::NonZero(p);
  };
  const CrossSection A = flat(a), B = flat(b);
  const double near_ = r.width + 0.25;
  const CrossSection all = (((A.Offset(near_, CrossSection::JoinType::Miter) ^ B.Offset(near_, CrossSection::JoinType::Miter)) ^ CrossSection::Hull({A, B})) - A - B).Simplify(0.03);
  CrossSection best;
  for (const CrossSection& c : all.Decompose())
    if (c.Area() > best.Area()) best = c;
  const double high = std::max(0.0, middle(proud));
  const manifold::Polygons rings = best.ToPolygons();
  if (!rings.empty())
    for (const auto& s : rings[0]) {
      // (as deep as the glass beside it, and the strip stands proud of that)
      double least = kInf, z = 0;
      for (const Found* f : {&a, &b})
        for (size_t i = 0; i < f->poly.size(); ++i) {
          const Vec3 e = along(f->p.point(f->poly[i][0], f->poly[i][1], f->pane[i]), a.p.o, -1);
          if (const double d = std::hypot(dot(e, a.p.u) - s.x, dot(e, a.p.v) - s.y); d < least) least = d, z = dot(e, a.p.d);
        }
      r.line.push_back(a.p.point(s.x, s.y, z - high));
    }
  return r;
}

/** Where a strip is, for its id: along the car, and for one across the middle also from its side. */
const char* baseOf(char kind) { return kind == 'f' ? "screen" : kind == 'b' ? "rear" : kind == 'r' ? "roof" : "side"; }
V2 spotOf(const Car& car, const Strip& s) { return {s.at[0] + car.L / 2, s.kind == 's' ? 0 : s.at[1] + car.W / 2}; }
std::string stripId(const Car& car, const Strip& s, const Strip* twin) {
  V2 p = spotOf(car, s);
  if (twin) p[0] = (p[0] + spotOf(car, *twin)[0]) / 2;
  std::string id = std::string("strip-") + baseOf(s.kind) + "-" + std::to_string(std::lround(p[0]));
  return s.kind == 's' ? id : id + "-" + std::to_string(std::lround(p[1]));
}
/** The user's settings for what is one window. */
struct SplitRule {
  double strip = kStrip;          // working mm
  std::vector<std::string> keep;  // strips that stay, by id
  bool operator==(const SplitRule& o) const { return strip == o.strip && keep == o.keep; }
  // (By place, not by number: another setting, or one strip kept, changes no other's id. Both sides' strips have one id.)
  bool keeps(const Car& car, const Strip& s) const {
    const std::string base = std::string("strip-") + baseOf(s.kind) + "-";
    const V2 p = spotOf(car, s);
    for (const std::string& k : keep) {
      if (k.rfind(base, 0) != 0) continue;
      char* end = nullptr;
      const double x = std::strtod(k.c_str() + base.size(), &end), y = end && *end == '-' ? std::strtod(end + 1, nullptr) : 0;
      if (std::fabs(x - p[0]) < 2.6 && std::fabs(y - p[1]) < 2.6) return true;
    }
    return false;
  }
};

/** The windows of a car, and what is to be told about them. */
struct Windows {
  std::vector<Found> list;
  bool openCar = false;
  std::vector<std::string> missing, notes;
  std::vector<Strip> kept;  // strips that stay because the user said so
};

std::vector<Vec3> loopOf(const Found& f) {
  std::vector<Vec3> l;
  for (size_t i = 0; i < f.poly.size(); ++i) l.push_back(f.p.point(f.poly[i][0], f.poly[i][1], f.frame[i]));
  return l;
}

// What a traced one is, by where it lies: false when it can be no window at all. Sets its kind, and why it is doubtful.
bool judge(const Car& car, const Cabin& cabin, Found& f) {
  const Place at = placeIt(cabin, loopOf(f), f.n);
  // (what was seen across the middle and turned out a side is a part of one, found better from there)
  if (!at.kind || at.kind == 'o' || (at.kind == 's') != (f.kind == 's')) { f.kind = at.kind == 'o' ? 'o' : 0; return false; }
  if (at.turned) { f.kind = 0; return false; }
  f.kind = at.kind, f.why = at.why;
  const double R = car.roof;
  if (f.area < 12 || f.lowZ < 0.4 * R || f.highZ < (f.kind == 'b' ? 0.6 : f.kind == 'r' ? 0.85 : 0.72) * R) return false;
  if (f.kind != 's') {
    if (f.area < 60) return false;
    // Off the middle: the half of a screen in two parts, if the other half is there too (findAll).
    f.half = std::fabs(f.c[1]) > 2 + 0.05 * std::fabs(f.c[0]);
    if (!f.half && std::fabs(f.n[1]) > 0.12) return false;
  }
  // (A wide one with a clean edge is glass even where its frame is level with it for a bit.)
  // (A lid with a wide groove round it looks sunk at its very edge, and is level with the body just inside of that.)
  if (f.groove > 0.5) f.sunk = 0;
  const bool deep = f.open || f.sunk >= 0.9 || (f.kind != 's' && f.sunk >= 0.8 && at.wide > 0.5 && f.within > 0.8);
  // (What stands proud of the body is a slat, a scoop or a panel, no glass.)
  if (!f.open && f.sunk < 0.3 && f.step < -0.6) return false;
  if (f.kind == 'r') {
    if (!f.open && f.sunk < 0.6) return false;  // (the roof itself, a panel in it)
    f.why = "It lies in the roof, so it may be a sunroof.";
  } else if (f.kind == 'b' && f.highZ < 0.75 * R && !deep) {
    return false;  // (the boot lid)
  } else if (!f.open && f.sunk < 0.6) f.why = "It lies flush with the body round it, so it may be a panel.";
  else if (!deep) f.why = "Its frame does not go all the way round it.";
  else if (f.within < 0.6) f.why = "Its edge is ragged.";
  else if (!f.open && f.step > 2.5) f.why = "It lies much deeper than the body round it, so it may be a hollow.";
  // (Glass low in an engine's deck starts close behind the cabin.)
  else if (f.kind == 'b' && f.highZ < 0.75 * R && (f.highZ < 0.66 * R || at.wide < 0.4 || at.front > cabin.x1 + 0.12 * 6 * cabin.half)) f.why = "It lies low behind the roof, so it may be a cover or a vent of the engine.";
  else if (f.kind != 's' && !f.half && at.wide < 0.35) f.why = f.kind == 'f' ? "It is narrow for a windscreen." : "It is narrow for a rear window.";
  f.score = (f.open ? 2 : f.sunk) + 0.2 * f.within + (f.why.empty() ? 1 : 0);
  return true;
}

// An empty place gets a second look: many spots where that window would be, each looked at square to the skin there, as if
// it was clicked. The shape most of them agree on is taken, when it can be such a window.
std::vector<Found> lookAgain(const Car& car, const RayCaster& cast, const Cabin& cabin, char kind, nlohmann::json* log) {
  struct Spot { Vec3 at, out; double back; };
  std::vector<Spot> spots;
  size_t usual = SIZE_MAX;
  const auto add = [&](const Vec3& from, const Vec3& d) {
    const auto h = cast.firstHit(from, d);
    if (h.face < 0 || !std::isfinite(h.t)) return;
    const Vec3 at = along(from, d, h.t);
    if (at[2] < 0.5 * car.roof) return;
    Vec3 n = faceFrame(car.mesh.pos, car.mesh.idx, uint32_t(h.face)).normal;
    if (dot(n, d) > 0) n = {-n[0], -n[1], -n[2]};
    if (kindOf(n) != (kind == 's' ? 's' : 'c')) n = unit(kind == 's' ? Vec3{0, -d[1], 0.4} : Vec3{-d[0], 0, 1});
    // (from outside the skin when it is the floor of a hole, but from under a wing)
    const double up = cast.first(along(at, n, 0.2), n);
    spots.push_back({at, n, std::clamp(up - 0.3, 1.0, 16.0)});
  };
  const double mid = (cabin.x0 + cabin.x1) / 2, end = kind == 'b' ? car.L / 2 : -car.L / 2;
  if (kind == 's') {
    for (int i = 0; i < 9; ++i)
      for (const double z : {0.7, 0.8})
        for (const double s : {-1.0, 1.0}) add({cabin.x0 - 0.05 * car.L + i * (cabin.x1 - cabin.x0 + 0.1 * car.L) / 8, s * (car.W / 2 + 1), z * car.roof}, {0, -s, 0});
  } else {
    for (int i = 0; i < 14; ++i) add({mid + (i + 0.5) / 14 * 0.9 * (end - mid), (i % 3 - 1) * 0.25 * cabin.half, car.H + 1}, {0, 0, -1});
    for (int i = 0; i < 8; ++i) add({end + (end > 0 ? 1 : -1), (i % 3 - 1) * 0.25 * cabin.half, (0.58 + 0.045 * i) * car.roof}, {end > 0 ? -1.0 : 1.0, 0, 0});
    // (A small upright one in the wall behind the cabin takes few of those: these are for it alone.)
    usual = spots.size();
    for (int i = 0; i < 6 && kind == 'b'; ++i) add({end + 1, (i % 3 - 1) * 0.15 * cabin.half, (0.76 + 0.03 * i) * car.roof}, {-1, 0, 0});
  }
  // Every edge round a spot that such a window can have: the pane's own, and that of the wall it lies in.
  std::vector<std::vector<WindowEdge>> by(spots.size());
  tbb::parallel_for(size_t(0), spots.size(), [&](size_t i) {
    const Vec3 in{-spots[i].out[0], -spots[i].out[1], -spots[i].out[2]};
    for (WindowEdge& e : edgesAt(car.mesh, cast, spots[i].at, in, spots[i].back, 300)) {
      const Place at = placeIt(cabin, e.loop, e.normal);
      double low = kInf, high = -kInf;
      for (const Vec3& q : e.loop) low = std::min(low, q[2]), high = std::max(high, q[2]);
      if (at.kind != kind || at.turned || low < 0.4 * car.roof || high < (kind == 'b' ? 0.6 : 0.72) * car.roof) continue;
      const bool upright = kind == 'b' && e.normal[2] < 0.8;
      if (i >= usual && !upright) continue;
      if (kind == 's' ? e.area < 30 : at.wide < (upright ? 0.3 : 0.45) || std::fabs(e.centre[1]) > 2 + 0.05 * std::fabs(e.centre[0])) continue;
      by[i].push_back(std::move(e));
      if (!upright || by[i].size() == 3) break;
    }
  });
  std::vector<WindowEdge> got;
  int said = 0;
  for (auto& l : by) {
    said += !l.empty();
    for (WindowEdge& e : l) got.push_back(std::move(e));
  }
  // The same shape: as large, and at the same place.
  struct Vote { size_t first; int n; };
  std::vector<Vote> votes;
  for (size_t i = 0; i < got.size(); ++i) {
    const auto o = std::find_if(votes.begin(), votes.end(), [&](const Vote& v) {
      const WindowEdge& a = got[v.first];
      const Vec3 d = along(a.centre, got[i].centre, -1);
      return std::min(a.area, got[i].area) > 0.75 * std::max(a.area, got[i].area) && std::sqrt(dot(d, d)) < 0.25 * a.span;
    });
    if (o == votes.end()) votes.push_back({i, 1});
    else ++o->n;
  }
  std::stable_sort(votes.begin(), votes.end(), [](const Vote& a, const Vote& b) { return a.n > b.n; });
  if (log)
    for (const Vote& v : votes) log->push_back({{"votes", v.n}, {"of", spots.size()}, {"open", got[v.first].opening}, {"at", got[v.first].centre}, {"mm2", got[v.first].area}});
  std::vector<Found> out;
  int tries = 0;
  for (const Vote& v : votes) {
    // (across the middle there is one: the first that is glass without a doubt, else the one most like it)
    if (v.n < 3 || (kind != 's' && !out.empty() && (out[0].score > 2 || ++tries > 3))) break;
    Found f = foundOf(got[v.first]);
    bool traced = trace(car, cast, f);
    if (!traced && !f.open) f = foundOf(got[v.first]), f.fence = got[v.first].loop, traced = trace(car, cast, f);
    // (A bare wall behind the cabin stands proud of what is round it: no glass.)
    const bool may = traced && judge(car, cabin, f) && f.kind == kind && (f.open || f.step > -0.3);
    if (log) log->push_back({{"tried", traced}, {"kind", std::string(1, f.kind ? f.kind : '0')}, {"c", f.c}, {"n", f.n}, {"area", f.area}, {"sunk", f.sunk}, {"groove", f.groove}, {"step", f.step}, {"within", f.within}, {"low", f.lowZ / car.roof}, {"high", f.highZ / car.roof}, {"why", f.why}, {"may", may}});
    if (!may) continue;
    if (f.why.empty() && kind != 's' && v.n * 2 < said) f.why = "Its edge is hard to tell from what is round it.";
    if (kind == 's' || out.empty()) out.push_back(std::move(f));
    else if (f.score > out[0].score + 0.3) out[0] = std::move(f);
  }
  return out;
}

/** What is found before the user's settings count: kept, so that another setting is answered at once. */
struct Panes {
  std::vector<Found> list;
  bool openCar = false;
  std::unordered_map<char, std::vector<Found>> again;  // the second looks at empty places
};
Panes panesOf(const Car& car, const RayCaster& cast, const Cabin& cabin, nlohmann::json* log) {
  Panes w;
  auto last = std::chrono::steady_clock::now();
  const auto lap = [&](const char* what) {
    const auto t = std::chrono::steady_clock::now();
    if (log) log->push_back({{"took", what}, {"s", std::chrono::duration<double>(t - last).count()}});
    last = t;
  };
  std::vector<Found> list, holes;
  std::vector<uint8_t> good, goodHoles;
  tbb::parallel_for(0, 2, [&](int k) {
    std::vector<Found>& l = k ? holes : list;
    std::vector<uint8_t>& g = k ? goodHoles : good;
    l = k ? holeCandidates(car, cast) : paneCandidates(car, cast);
    if (!k) lap("panes");
    g.assign(l.size(), 0);
    tbb::parallel_for(size_t(0), l.size(), [&](size_t i) {
      Found f = l[i];
      g[i] = trace(car, cast, f, true);
      if (!g[i] && f.flush) l[i].flush = true;  // (as it was, for a look at it after all)
      else l[i] = std::move(f);
    });
  });
  lap("holes and second looks");
  for (Found& h : holes) list.push_back(std::move(h));
  good.insert(good.end(), goodHoles.begin(), goodHoles.end());
  // What can be a window at all: in the cabin, up under the roof, and across the middle unless it is at a side.
  std::vector<Found> all;
  if (log) log->push_back({{"cabin", {{"roof", cabin.roof}, {"top", cabin.top}, {"x0", cabin.x0}, {"x1", cabin.x1}, {"half", cabin.half}, {"shoulder", cabin.shoulder}, {"H", car.H}, {"R", car.roof}, {"L", car.L}, {"W", car.W}}}});
  const auto take = [&](size_t k) {
    Found& f = list[k];
    const bool may = good[k] && judge(car, cabin, f);
    if (good[k] && f.kind == 'o' && f.open) w.openCar = true;
    if (log) log->push_back({{"traced", bool(good[k])}, {"may", may}, {"open", f.open}, {"kind", std::string(1, f.kind ? f.kind : '0')}, {"c", f.c}, {"n", f.n}, {"area", f.area}, {"sunk", f.sunk}, {"groove", f.groove}, {"step", f.step}, {"within", f.within}, {"bridged", f.bridged}, {"low", f.lowZ / car.roof}, {"high", f.highZ / car.roof}, {"why", f.why}});
    if (may) all.push_back(std::move(f));
  };
  for (size_t k = 0; k < list.size(); ++k)
    if (!list[k].flush) take(k);
  // Panes level with the skin: only where nothing better was found, for they are panels most of the time.
  const auto sure = [&](char k, double y) { return std::any_of(all.begin(), all.end(), [&](const Found& f) { return f.kind == k && f.why.empty() && f.c[1] * y >= 0; }); };
  const bool ends = sure('f', 0) && sure('b', 0), left = sure('s', -1), right = sure('s', 1);
  std::vector<size_t> flush;
  for (size_t k = 0; k < list.size(); ++k)
    if (list[k].flush && (list[k].kind != 's' ? !ends : list[k].c[1] < 0 ? !left : !right)) flush.push_back(k);
  tbb::parallel_for(size_t(0), flush.size(), [&](size_t i) { good[flush[i]] = trace(car, cast, list[flush[i]]); });
  for (const size_t k : flush) take(k);
  // The same one found twice: the better one stays.
  std::stable_sort(all.begin(), all.end(), [](const Found& a, const Found& b) { return a.score > b.score; });
  std::vector<Found> keep;
  for (Found& f : all)
    if (std::none_of(keep.begin(), keep.end(), [&](const Found& k) { return overlap(k, f) > 0.3; })) keep.push_back(std::move(f));
  lap("the better ones");
  w.list = std::move(keep);
  return w;
}

Windows findAll(const Car& car, const RayCaster& cast, const Cabin& cabin, Panes& first, const SplitRule& split, nlohmann::json* log) {
  Windows w;
  w.openCar = first.openCar;
  auto last = std::chrono::steady_clock::now();
  const auto lap = [&](const char* what) {
    const auto t = std::chrono::steady_clock::now();
    if (log) log->push_back({{"took", what}, {"s", std::chrono::duration<double>(t - last).count()}});
    last = t;
  };
  std::vector<Found> keep = first.list;
  // Panes with only a line between them.
  std::vector<std::vector<Found>> parts(3);  // (left, right, across: each by itself, at the same time)
  for (Found& f : keep) parts[f.kind != 's' ? 2 : f.c[1] < 0 ? 0 : 1].push_back(std::move(f));
  std::mutex keptLock;
  tbb::parallel_for_each(parts, [&](std::vector<Found>& l) {
    std::vector<Strip> stay;
    for (size_t i = 0; i < l.size(); ++i)
      for (size_t j = i + 1; j < l.size(); ++j) {
        if (!l[i].why.empty() || !l[j].why.empty()) continue;
        const Strip strip = onePane(cast, l[i], l[j], split.strip);
        if (!(strip.width > 0)) continue;
        if (split.keeps(car, strip)) {
          const auto same = [&](const Strip& s) { const Vec3 d = along(s.at, strip.at, -1); return std::sqrt(dot(d, d)) < 1; };
          if (std::none_of(stay.begin(), stay.end(), same)) stay.push_back(strip);
          continue;
        }
        Found f = l[i];
        f.n = unit(along(f.n, l[j].n, 1));
        f.c = along(along({0, 0, 0}, l[i].c, 0.5), l[j].c, 0.5);
        f.seeds.insert(f.seeds.end(), l[j].seeds.begin(), l[j].seeds.end());
        f.ring.clear();
        if (!trace(car, cast, f) || f.sunk < 0.9 || f.area < 0.95 * (l[i].area + l[j].area)) continue;
        f.half = f.kind != 's' && std::fabs(f.c[1]) > 2 + 0.05 * std::fabs(f.c[0]);
        f.joined = std::max({strip.width, l[i].joined, l[j].joined});
        f.strips.insert(f.strips.end(), l[j].strips.begin(), l[j].strips.end()), f.strips.push_back(strip);
        l[i] = std::move(f);
        l.erase(l.begin() + j);
        j = i;
      }
    const std::lock_guard<std::mutex> hold(keptLock);
    w.kept.insert(w.kept.end(), stay.begin(), stay.end());
  });
  std::stable_sort(w.kept.begin(), w.kept.end(), [](const Strip& a, const Strip& b) { return a.at < b.at; });
  keep.clear();
  for (auto& l : parts)
    for (Found& f : l) keep.push_back(std::move(f));
  lap("one pane");
  // One at each side; a screen and a rear window by themselves, or in two halves. (A car set down a little askew: the further from its middle, the more.)
  const auto mirrored = [&](const Found& a, const Found& b) {
    const Vec3 d{a.c[0] - b.c[0], a.c[1] + b.c[1], a.c[2] - b.c[2]};
    return a.kind == b.kind && a.c[1] * b.c[1] < 0 && std::sqrt(dot(d, d)) < 3 + 0.08 * std::fabs(a.c[0]) && std::min(a.area, b.area) > 0.7 * std::max(a.area, b.area);
  };
  const auto pair = [&] {
    for (Found& a : keep) {
      a.partner = false;
      if (a.kind != 's' && !a.half) continue;
      for (const Found& b : keep) a.partner = a.partner || (&a != &b && (b.kind == 's' || b.half) && mirrored(a, b));
    }
    keep.erase(std::remove_if(keep.begin(), keep.end(), [](const Found& f) { return f.half && !f.partner; }), keep.end());
  };
  pair();
  // Bridged at one side only: the other side tells how far.
  tbb::parallel_for(size_t(0), keep.size(), [&, was = keep](size_t i) {
    if (keep[i].kind != 's' || keep[i].bridged < 0.02) return;
    for (const Found& b : was) {
      if (b.kind != 's' || b.bridged > 0.3 * keep[i].bridged || !mirrored(was[i], b)) continue;
      Found f = was[i];
      f.ring.clear(), f.bridged = 0;
      if (trace(car, cast, f, false, &b)) keep[i] = std::move(f);
      break;
    }
  });
  if (w.openCar) {
    w.notes.push_back("This is an open car: it has no roof, and its cockpit is not counted as a window.");
    // What is left on such a car (a low screen) is told, never taken for granted. Its panels are not.
    keep.erase(std::remove_if(keep.begin(), keep.end(), [](const Found& f) { return !f.why.empty(); }), keep.end());
    for (Found& f : keep) f.why = "This car has no roof, so it may be something else.";
  } else {
    for (const char k : {'f', 'b', 's'}) {
      if (std::any_of(keep.begin(), keep.end(), [&](const Found& f) { return f.kind == k && f.why.empty(); })) continue;
      if (k == 's' && std::any_of(keep.begin(), keep.end(), [&](const Found& f) { return f.kind == k; })) continue;
      if (log || !first.again.count(k)) first.again[k] = lookAgain(car, cast, cabin, k, log);
      for (Found f : first.again[k]) {
        if (log) log->push_back({{"again", std::string(1, k)}, {"c", f.c}, {"n", f.n}, {"area", f.area}, {"sunk", f.sunk}, {"within", f.within}, {"why", f.why}});
        // A sure one takes the place of doubtful ones there; else what the first look says stays.
        if (f.why.empty()) keep.erase(std::remove_if(keep.begin(), keep.end(), [&](const Found& o) { return !o.why.empty() && overlap(o, f) > 0.3; }), keep.end());
        if (std::none_of(keep.begin(), keep.end(), [&](const Found& o) { return overlap(o, f) > 0.3; })) keep.push_back(std::move(f));
      }
    }
    pair();
    lap("again");
  }
  for (Found& a : keep)
    if (a.why.empty() && a.kind == 's' && !a.partner) a.alone = true, a.why = "It was found on one side of the car only.";
  // A car has windows all round. One kind alone is more likely something else.
  int kinds = 0;
  for (const char k : {'s', 'f', 'b'}) kinds += std::any_of(keep.begin(), keep.end(), [&](const Found& f) { return f.kind == k && f.why.empty(); });
  if (kinds < 2)
    for (Found& a : keep)
      if (a.why.empty()) a.why = "No other windows were found to go with it.";
  // Doubtful ones are told where nothing better was found.
  for (Found& f : keep) {
    if (!f.why.empty() && !f.alone) {
      const bool better = std::any_of(keep.begin(), keep.end(), [&](const Found& k) { return k.kind == f.kind && k.why.empty() && k.c[1] * f.c[1] >= (f.kind == 's' ? 0 : -kInf); });
      if (better && !(f.kind == 's' && f.open)) continue;
      if (f.within < (f.kind == 's' ? 0.5 : 0.3) || (f.kind != 's' && !f.open && f.area < 150) || (f.kind == 's' && !f.open && (!f.partner || f.area < 40))) continue;
    }
    w.list.push_back(std::move(f));
  }
  if (!w.openCar)
    for (const char k : {'f', 'b', 's'})
      if (std::none_of(w.list.begin(), w.list.end(), [&](const Found& f) { return f.kind == k; })) w.missing.push_back(k == 'f' ? "windscreen" : k == 'b' ? "rear" : "side");
  return w;
}

/** A window's names: id for the Master Hollow, name and role for every panel. One rule for all. */
struct Named {
  std::string id, name, role, side;  // side: left, right, centre
  int twin = -1;                     // the same window on the other side
};
/** The side windows' names, from the front to the back, by their sizes. The door's glass is the front one and the last one the rear one,
 *  however many there are: a small pane in front of the door's glass is the quarter window. */
std::vector<std::string> sideNames(const std::vector<double>& area) {
  const size_t n = area.size();
  if (n < 2) return std::vector<std::string>(n, "Side window");
  std::vector<std::string> out(n);
  const size_t door = area[0] < 0.4 * area[1] ? 1 : 0;
  if (door) out[0] = "Front quarter window";
  out[door] = "Front side window";
  if (door + 1 < n) out[n - 1] = "Rear side window";
  for (size_t i = door + 1; i + 1 < n; ++i) out[i] = n - door == 3 ? "Middle side window" : "Middle side window " + std::to_string(i - door);
  return out;
}
// Sorts them as well: the screen, the rear window, the sides from the front to the back, the roof.
std::vector<Named> namesOf(std::vector<Found>& windows) {
  std::stable_sort(windows.begin(), windows.end(), [](const Found& a, const Found& b) {
    const auto rank = [](const Found& f) { return f.kind == 'f' ? 0 : f.kind == 'b' ? 1 : f.kind == 'r' ? 4 : f.c[1] < 0 ? 2 : 3; };
    return rank(a) != rank(b) ? rank(a) < rank(b) : a.c[0] < b.c[0];
  });
  std::vector<Named> out(windows.size());
  // The windows of both sides are counted together, so side2- is the one across from side2+.
  std::vector<int> number(windows.size(), 0);
  std::vector<size_t> sides;
  for (size_t i = 0; i < windows.size(); ++i)
    if (windows[i].kind == 's') sides.push_back(i);
  std::stable_sort(sides.begin(), sides.end(), [&](size_t a, size_t b) { return windows[a].c[0] < windows[b].c[0]; });
  int all = 0;
  for (size_t k = 0; k < sides.size(); ++k) {
    const Found& f = windows[sides[k]];
    if (number[sides[k]]) continue;
    number[sides[k]] = ++all;
    for (size_t e = k + 1; e < sides.size(); ++e) {
      const Found& h = windows[sides[e]];
      if (number[sides[e]] || h.c[1] * f.c[1] > 0 || std::fabs(h.c[0] - f.c[0]) > 4 || std::fabs(h.c[2] - f.c[2]) > 4) continue;
      number[sides[e]] = all;
      out[sides[k]].twin = int(sides[e]), out[sides[e]].twin = int(sides[k]);
      break;
    }
  }
  std::vector<double> area(all, 0);
  for (const size_t i : sides) area[size_t(number[i]) - 1] = std::max(area[size_t(number[i]) - 1], windows[i].area);
  const std::vector<std::string> flanks = sideNames(area);
  std::unordered_map<std::string, int> count;
  for (size_t i = 0; i < windows.size(); ++i) {
    const Found& f = windows[i];
    Named& n = out[i];
    const bool flank = f.kind == 's' || f.half;
    n.side = !flank ? "centre" : f.c[1] < 0 ? "left" : "right";
    const std::string base = f.kind == 'f' ? "screen" : f.kind == 'b' ? "rear" : f.kind == 'r' ? "roof" : "side", tail = !flank ? "" : f.c[1] < 0 ? "-" : "+";
    const int no = f.kind == 's' ? number[i] : ++count[base + tail];
    n.id = base + (f.kind == 's' || no > 1 ? std::to_string(no) : "") + tail;
    n.role = f.kind == 'f' ? "windscreen" : f.kind == 'b' ? "rear" : f.kind == 'r' ? "roof" : "side";
    n.name = f.kind == 'f' ? "Windscreen" : f.kind == 'b' ? "Rear window" : f.kind == 'r' ? "Roof window" : flanks[size_t(no) - 1];
    if (f.half)
      for (size_t k = 0; k < windows.size(); ++k)
        if (k != i && windows[k].kind == f.kind && windows[k].half && windows[k].c[1] * f.c[1] < 0) n.twin = int(k);
  }
  return out;
}

// ---------------------------------------------------------------- the lower edge

struct Low {
  double z = 0;
  std::vector<V2> own;  // x, z
  std::vector<MasterHanging> hanging;
};

// from, to: the arches along the car.
Low lowOf(const Car& car, const RayCaster& cast, const std::vector<V2>& arches) {
  Low r;
  const double dx = 0.5, dz = 0.05;
  const int nx = int(car.L / dx), nz = int(0.45 * car.H / dz);
  std::vector<double> low(size_t(nx) * 2, NAN);
  tbb::parallel_for(0, nx * 2, [&](int q) {
    const int i = q / 2;
    const double s = q % 2 ? 1 : -1, x = -car.L / 2 + (i + 0.5) * dx;
    std::vector<double> y(nz, -kInf);
    double out = 0;
    for (int k = 0; k < nz; ++k) {
      const double t = cast.first({x, s * (car.W / 2 + 1), (k + 0.5) * dz}, {0, -s, 0});
      if (std::isfinite(t)) y[k] = car.W / 2 + 1 - t, out = std::max(out, y[k]);
    }
    for (int k = 0; k < nz; ++k)
      if (y[k] > out - 5) { low[q] = k * dz; break; }
  });
  const auto inArch = [&](double x) { for (const V2& a : arches) if (x > a[0] - 0.5 && x < a[1] + 0.5) return true; return false; };
  // The sills: between the arches. Then the height from which the whole edge is there, so the cut leaves one flat rim.
  std::vector<double> sill, edge;
  double from = -0.2 * car.L, to = 0.2 * car.L;
  if (arches.size() > 1) from = arches.front()[1], to = arches.back()[0];
  for (int i = 0; i < nx; ++i) {
    const double x = -car.L / 2 + (i + 0.5) * dx;
    if (inArch(x)) continue;
    for (int s = 0; s < 2; ++s)
      if (std::isfinite(low[i * 2 + s])) {
        if (x > from && x < to) sill.push_back(low[i * 2 + s]);
        edge.push_back(low[i * 2 + s]);
      }
    const double a = low[i * 2], b = low[i * 2 + 1];
    if (std::isfinite(a) || std::isfinite(b)) r.own.push_back({x, std::fmin(a, b)});
  }
  if (sill.empty()) sill = edge;
  if (sill.empty()) return r;
  const double at = middle(sill);
  std::vector<double> near_;
  for (const double z : edge)
    if (z < at + 1.1) near_.push_back(z);
  r.z = std::clamp(middle(near_, 0.95) + 0.05, at + 0.1, at + 1.0);

  // Things that hang below it at the front or the back (an exhaust): seen from below, narrow, and free of what is beside them.
  const double g = 0.15;
  const int mx = int((car.L + 2) / g), my = int((car.W + 2) / g);
  std::vector<float> up(size_t(mx) * my, 1e3f);
  tbb::parallel_for(0, my, [&](int j) {
    for (int i = 0; i < mx; ++i) {
      const double t = cast.first({-car.L / 2 - 1 + i * g, -car.W / 2 - 1 + j * g, -1}, {0, 0, 1});
      if (std::isfinite(t)) up[size_t(j) * mx + i] = float(t - 1);
    }
  });
  // What is narrower than a pipe can be is left when a disc has rolled over all that is low.
  Mask m(up.size());
  for (size_t k = 0; k < m.size(); ++k) m[k] = up[k] < r.z + 0.6;
  const Mask broad = grown(shrunk(m, mx, my, 2.4 / g), mx, my, 2.4 / g);
  for (size_t k = 0; k < m.size(); ++k) m[k] = m[k] && !broad[k];
  const Labels l = labelsOf(m, mx, my);
  struct Box { int x0 = 1 << 30, x1 = -1, y0 = 1 << 30, y1 = -1; double low = 1e9; int rows = 0, free = 0; };
  std::vector<Box> box(l.size.size());
  for (int j = 0; j < my; ++j)
    for (int i = 0; i < mx; ++i) {
      const int id = l.of[size_t(j) * mx + i];
      if (id < 0) continue;
      Box& b = box[id];
      b.x0 = std::min(b.x0, i), b.x1 = std::max(b.x1, i), b.y0 = std::min(b.y0, j), b.y1 = std::max(b.y1, j), b.low = std::min(b.low, double(up[size_t(j) * mx + i]));
      // Free beside it: its side here is a step up of a millimetre, or nothing at all.
      for (const int w : {-1, 1}) {
        const int q = j + w, e = j + w * int(1 / g);
        if (q < 0 || q >= my || l.of[size_t(q) * mx + i] == id) continue;
        ++b.rows, b.free += e < 0 || e >= my || up[size_t(e) * mx + i] > r.z + 1.2;
      }
    }
  for (size_t i = 0; i < box.size(); ++i) {
    const Box& b = box[i];
    const double wx = (b.x1 - b.x0 + 1) * g, wy = (b.y1 - b.y0 + 1) * g, x = -car.L / 2 - 1 + (b.x0 + b.x1) / 2.0 * g, y = -car.W / 2 - 1 + (b.y0 + b.y1) / 2.0 * g;
    if (l.size[i] * g * g < 0.6 * wx * wy || std::min(wx, wy) < 1.2 || wy > 7 || wx > 16 || b.low > r.z - 0.05 || b.free < 0.7 * b.rows) continue;
    const bool end = arches.size() > 1 ? x < arches.front()[0] - 1 || x > arches.back()[1] + 1 : std::fabs(x) > 0.38 * car.L;
    if (!end || std::fabs(y) > 0.45 * car.W) continue;
    r.hanging.push_back({{x - wx / 2 - 0.4, y - wy / 2, b.low}, {x + wx / 2 + 0.4, y + wy / 2, r.z}});  // (its ends are round)
  }
  return r;
}

// ---------------------------------------------------------------- arches

/** An arch seen from one side, in a grid both sides share. */
struct Arch {
  Mask m;
  std::vector<V2> skin;      // angle, |y|
  std::vector<Vec3> ring;    // x, z, |y| of the skin round it
  std::vector<V2> poly;
  double inner = 0, outer = 0;
  double real = 0;           // the part of its edge with skin outside it and none inside
  bool ok = false;
};
// A circle through points, strays left out: x, z, radius.
Vec3 circleOf(const std::vector<V2>& q, Vec3 c) {
  double off = kInf;
  for (int round = 0; round < 6; ++round) {
    std::array<std::array<double, 4>, 3> m{};
    std::vector<double> r;
    for (const V2& p : q) {
      const double h = std::fabs(std::hypot(p[0] - c[0], p[1] - c[1]) - c[2]);
      r.push_back(h);
      if (h > off) continue;
      const double b[3] = {p[0], p[1], 1}, w = p[0] * p[0] + p[1] * p[1];
      for (int i = 0; i < 3; ++i) {
        for (int k = 0; k < 3; ++k) m[i][k] += b[i] * b[k];
        m[i][3] += b[i] * w;
      }
    }
    std::array<double, 3> x;
    if (!solve<3>(m, x)) break;
    c = {x[0] / 2, x[1] / 2, std::sqrt(std::max(0.01, x[2] + x[0] * x[0] / 4 + x[1] * x[1] / 4))};
    r.clear();
    for (const V2& p : q) r.push_back(std::fabs(std::hypot(p[0] - c[0], p[1] - c[1]) - c[2]));
    off = std::max(0.25, 2.5 * middle(r));
  }
  return c;
}

struct Pair {
  Arch side[2];  // -y, +y
  Vec3 circle{0, 0, 0};
  bool axle = false;
  double x0 = 0, z0 = 0;
  std::string why;
};

Pair archPair(const Car& car, const RayCaster& cast, double x, double width, double top, double edge) {
  Pair r;
  const double g = 0.05;
  Vec3 c{x, top - width / 2, width / 2};
  if (c[2] < 3) c[2] = 3;
  const double reach = 0.62 * width + 4;
  r.x0 = x - reach, r.z0 = std::min(-2.0, edge - 2.5);
  const int nx = int(2 * reach / g) + 1, nz = int((top + 5 - r.z0) / g) + 1;
  std::vector<float> y[2];
  for (int s = 0; s < 2; ++s) {
    y[s].assign(size_t(nx) * nz, -1e3f);
    const double w = s ? 1 : -1;
    tbb::parallel_for(0, nz, [&](int j) {
      for (int i = 0; i < nx; ++i) {
        const double t = cast.first({r.x0 + i * g, w * (car.W / 2 + 1), r.z0 + j * g}, {0, -w, 0});
        if (std::isfinite(t)) y[s][size_t(j) * nx + i] = float(car.W / 2 + 1 - t);
      }
    });
  }
  const auto X = [&](int i) { return r.x0 + i * g; };
  const auto Z = [&](int j) { return r.z0 + j * g; };
  const int low = std::clamp(int(std::ceil((edge + 0.15 - r.z0) / g)), 0, nz - 1);
  for (int s = 0; s < 2; ++s) {
    Arch& a = r.side[s];
    Vec3 k = c;
    for (int round = 0; round < 3; ++round) {
      // The skin round it, by direction: from half a millimetre to three outside the circle.
      const int parts = 36;
      std::vector<std::vector<double>> by(parts);
      for (int j = low; j < nz; ++j)
        for (int i = 0; i < nx; ++i) {
          const double dx = X(i) - k[0], dz = Z(j) - k[1], d = std::hypot(dx, dz), v = y[s][size_t(j) * nx + i];
          if (d < k[2] + 0.5 || d > k[2] + (round ? 2.5 : 4) || v < 0) continue;
          by[std::clamp(int((std::atan2(dz, dx) + 3.14159265) / 6.2831853 * parts), 0, parts - 1)].push_back(v);
        }
      std::vector<double> skin(parts, NAN), all;
      for (int i = 0; i < parts; ++i)
        if (by[i].size() > 60) skin[i] = middle(by[i], 0.75), all.push_back(skin[i]);
      if (all.size() < 6) break;
      const double usual = middle(all);
      std::vector<double> even(parts);
      for (int i = 0; i < parts; ++i) {
        std::vector<double> v;
        for (int e = -2; e <= 2; ++e)
          if (std::isfinite(skin[(i + e + parts) % parts])) v.push_back(skin[(i + e + parts) % parts]);
        even[i] = v.empty() ? usual : std::max(middle(v), usual - 4);
      }
      const double deep = 4.5, wide = round ? k[2] + 1.6 : reach - 1;
      Mask m(y[s].size(), 0);
      for (int j = 0; j < nz; ++j)
        for (int i = 0; i < nx; ++i) {
          const double dx = X(i) - k[0], dz = Z(j) - k[1], d = dz > 0 ? std::hypot(dx, dz) : std::fabs(dx);
          const double skinY = even[std::clamp(int((std::atan2(dz, dx) + 3.14159265) / 6.2831853 * parts), 0, parts - 1)];
          m[size_t(j) * nx + i] = (d < wide && y[s][size_t(j) * nx + i] < skinY - deep) || (d < 0.8 * k[2] && dz < 0.7 * k[2] && Z(j) > edge - 1);
        }
      // Where the body ends beside it (a tail that is higher than the sills) and below the lower edge the sides go straight down.
      {
        const int mid = std::clamp(int((k[0] - r.x0) / g), 0, nx - 1);
        const auto edgeAt = [&](int j, int way) {
          int i = mid;
          while (i + way > 0 && i + way < nx - 1 && m[size_t(j) * nx + i + way]) i += way;
          return i;
        };
        const auto skinBy = [&](int j, int i, int way) {
          for (int e = 1; e <= int(1.5 / g); ++e)
            if (i + way * e >= 0 && i + way * e < nx && y[s][size_t(j) * nx + i + way * e] > usual - deep - 1) return true;
          return false;
        };
        int e[2] = {-1, -1};
        for (int j = std::clamp(int((k[1] + 0.6 * k[2] - r.z0) / g), 0, nz - 1); j >= 0; --j) {
          if (!m[size_t(j) * nx + mid]) { if (j > low) continue; }
          for (int w = 0; w < 2; ++w) {
            const int way = w ? 1 : -1, now = edgeAt(j, way);
            if (e[w] < 0 || (j >= low && skinBy(j, now, way))) { e[w] = now; continue; }
            for (int i = now; w ? i > e[w] : i < e[w]; i -= way) m[size_t(j) * nx + i] = 0;
            for (int i = mid; w ? i <= e[w] : i >= e[w]; i += way) m[size_t(j) * nx + i] = 1;
          }
          for (int i = 0; i < e[0]; ++i) m[size_t(j) * nx + i] = 0;
          for (int i = e[1] + 1; i < nx; ++i) m[size_t(j) * nx + i] = 0;
        }
      }
      const Labels l = labelsOf(m, nx, nz);
      const int ci = std::clamp(int((k[0] - r.x0) / g), 0, nx - 1), cj = std::clamp(int((k[1] + 0.4 * k[2] - r.z0) / g), 0, nz - 1);
      const int id = l.of[size_t(cj) * nx + ci];
      if (id < 0) break;
      for (size_t q = 0; q < m.size(); ++q) m[q] = l.of[q] == id;
      fillHoles(m, nx, nz);
      // Hairs left by the grid or a thin thing in the way.
      const std::vector<uint8_t> foot(m.begin(), m.begin() + nx);
      m = closed(m, nx, nz, 0.5 / g);
      for (int j = 0; j < low; ++j)
        for (int i = 0; i < nx; ++i) m[size_t(j) * nx + i] = foot[i];
      // The circle through its upper part.
      std::vector<V2> q;
      for (const V2& p : contourOf(m, nx, nz, 1)) {
        const V2 e{r.x0 + p[0] * g, r.z0 + p[1] * g};
        if (e[1] > edge + 0.3 * (top - edge)) q.push_back(e);
      }
      if (q.size() < 30) break;
      k = circleOf(q, k);
      a.m = std::move(m), a.ok = k[2] > 0.3 * width && k[2] < 0.8 * width, a.outer = *std::max_element(all.begin(), all.end());
      a.inner = usual - deep;
      if (!s && round == 2) r.circle = k;
      if (s && round == 2) for (int e = 0; e < 3; ++e) r.circle[e] = r.side[0].ok ? (r.circle[e] + k[e]) / 2 : k[e];
    }
  }
  if (!r.side[0].ok && !r.side[1].ok) return r;
  if (r.side[0].ok != r.side[1].ok) r.why = "It was found on one side of the car only.";
  const Vec3 k = r.circle;
  if (r.side[0].ok && r.side[1].ok) {
    // Where the sides differ, something is in the way on one (inside the circle), or a piece is broken out of the other.
    Mask &a = r.side[0].m, &b = r.side[1].m, d(a.size());
    for (size_t q = 0; q < d.size(); ++q) d[q] = a[q] != b[q];
    const Mask core = shrunk(d, nx, nz, 0.25 / g);
    const Labels l = labelsOf(d, nx, nz);
    std::vector<int> all(l.size.size(), 0), in(l.size.size(), 0);
    std::vector<uint8_t> real(l.size.size(), 0);
    for (size_t q = 0; q < d.size(); ++q) {
      if (l.of[q] < 0) continue;
      ++all[l.of[q]], real[l.of[q]] = real[l.of[q]] || core[q];
      in[l.of[q]] += std::hypot(X(int(q % nx)) - k[0], Z(int(q / nx)) - k[1]) < k[2] + 0.1;
    }
    double off = 0;
    for (size_t q = 0; q < d.size(); ++q)
      if (l.of[q] >= 0 && real[l.of[q]]) a[q] = b[q] = in[l.of[q]] * 2 > all[l.of[q]], off += g * g;
    if (off > 0.15 * k[2] * k[2]) r.why = "Its two sides do not match.";
  }
  for (int s = 0; s < 2; ++s) {
    Arch& a = r.side[s];
    if (!a.ok) continue;
    for (const V2& p : evenly(contourOf(a.m, nx, nz, 0.12 / g), 0.2 / g)) a.poly.push_back({r.x0 + p[0] * g, r.z0 + p[1] * g});
    const auto d = distanceTo(a.m, nx, nz);
    for (int j = low; j < nz; j += 3)
      for (int i = 0; i < nx; i += 3) {
        const size_t q = size_t(j) * nx + i;
        if (d[q] * g > 0.15 && d[q] * g < 0.5 && y[s][q] > a.inner) a.ring.push_back({X(i), Z(j), y[s][q]});
      }
    // Something of the model stands in it: closer to the outside than a wheel well's wall.
    int stands = 0, seen = 0;
    for (int j = low; j < nz; ++j)
      for (int i = 0; i < nx; ++i)
        if (std::hypot(X(i) - k[0], Z(j) - k[1]) < 0.55 * k[2]) ++seen, stands += y[s][size_t(j) * nx + i] > a.inner - 3;
    if (seen && stands > 0.02 * seen) r.axle = true;
    // Its edge: skin just outside, open just inside. (Where the body ends beside it there is no edge to judge.)
    const auto skinAt = [&](double x, double z) {
      const int i = int(std::lround((x - r.x0) / g)), j = int(std::lround((z - r.z0) / g));
      return i >= 0 && j >= 0 && i < nx && j < nz && y[s][size_t(j) * nx + i] > a.inner;
    };
    int judged = 0, real = 0;
    const size_t n = a.poly.size();
    for (size_t i = 0; i < n; ++i) {
      const V2 &p = a.poly[i], &u = a.poly[(i + n - 2) % n], &v = a.poly[(i + 2) % n];
      const double l = std::hypot(v[0] - u[0], v[1] - u[1]);
      if (p[1] < edge + 0.2 * k[2] || !(l > 0)) continue;
      const double ox = (v[1] - u[1]) / l, oz = -(v[0] - u[0]) / l;
      const bool out = skinAt(p[0] + 0.4 * ox, p[1] + 0.4 * oz) || skinAt(p[0] + 0.8 * ox, p[1] + 0.8 * oz);
      if (!out && p[1] < k[1] + 0.3 * k[2]) continue;
      ++judged, real += out && !skinAt(p[0] - 0.4 * ox, p[1] - 0.4 * oz);
    }
    a.real = judged ? double(real) / judged : 0;
    if (a.ring.size() < 30 || a.real < 0.4) a.ok = false;
    else if (a.real < 0.85 && r.why.empty()) r.why = "Its edge could not be followed all the way round.";
  }
  if (r.why.empty() && (k[2] < 0.045 * car.L || k[2] > 0.14 * car.L || k[1] > 0.45 * car.H)) r.why = "It has not the size of a wheel arch.";
  return r;
}

double roofOf(const Car& car, const RayCaster& cast) {
  std::vector<double> z;
  for (double x = -0.2 * car.L; x < 0.3 * car.L; x += 1)
    for (const double y : {-5.0, -2.5, 0.0, 2.5, 5.0}) {
      const double t = cast.first({x, y, car.H + 1}, {0, 0, -1});
      if (std::isfinite(t)) z.push_back(car.H + 1 - t);
    }
  return z.empty() ? car.H : middle(z, 0.9);
}

// What was found on the model last looked at. The panel asks first and the step comes after
// it, on the same model: looking again would cost as long as the rest of the finding.
struct Seen {
  uint64_t key = 0;
  double roof = 0, edge = NAN;
  nlohmann::json rough;
  Low low;
  std::vector<Pair> pairs;  // the arches, for that edge
};
std::mutex seenLock;
Seen seen;

uint64_t keyOf(const Mesh& m) {
  uint64_t k = 14695981039346656037ull ^ m.pos.size();
  const auto add = [&](uint32_t v) { k = (k ^ v) * 1099511628211ull, k ^= k >> 29; };
  for (float x : m.pos) {
    uint32_t v;
    std::memcpy(&v, &x, sizeof v);
    add(v);
  }
  for (uint32_t v : m.idx) add(v);
  return k;
}

// The windows of the model last looked at, for everything that asks for them: the Windows panel, the Master Hollow's
// panel and its step come after each other on the same model, and must be told the same.
struct SeenWindows {
  uint64_t key = 0, given = 0;  // without its own wheels, and as it came
  SplitRule split;
  Car car;                      // (without its mesh)
  Panes first;
  Windows windows;
};
SeenWindows seenWindows;
/** Everything else with an edge on it (lamps, grilles), which no setting changes. */
struct SeenOthers {
  uint64_t key = 0;
  double least = 0;
  std::vector<WindowEdge> panes;
  std::vector<nlohmann::json> told, lamps;
};
SeenOthers seenOthers;

Windows windowsOf(const Car& car, const RayCaster& cast, uint64_t key, uint64_t given, const SplitRule& split, nlohmann::json* log) {
  Panes first;
  bool have = false;
  if (!log) {
    const std::lock_guard<std::mutex> hold(seenLock);
    if (seenWindows.key == key && seenWindows.split == split) return seenWindows.windows;
    if (seenWindows.key == key) first = seenWindows.first, have = true;
  }
  const Cabin cabin = cabinOf(car.mesh, cast);
  if (!have) first = panesOf(car, cast, cabin, log);
  Windows w = findAll(car, cast, cabin, first, split, log);
  const std::lock_guard<std::mutex> hold(seenLock);
  seenWindows.key = key, seenWindows.given = given, seenWindows.split = split, seenWindows.first = std::move(first), seenWindows.windows = w;
  Car& c = seenWindows.car;
  c.k = car.k, c.t = car.t, c.L = car.L, c.W = car.W, c.H = car.H, c.roof = car.roof;
  return w;
}

// Wheels are looked past: they hide the arches and stand below the lower edge. The model without them; empty when it has none.
Mesh bareOf(const Mesh& given, std::vector<uint8_t>& wheels) {
  Mesh bare;
  wheels = wheelsOf(given);
  if (std::find(wheels.begin(), wheels.end(), 1) == wheels.end()) {
    wheels.clear();
    return bare;
  }
  std::vector<uint32_t> to(given.pos.size() / 3, UINT32_MAX);
  for (size_t i = 0; i < given.idx.size(); ++i) {
    if (wheels[i / 3]) continue;
    const uint32_t v = given.idx[i];
    if (to[v] == UINT32_MAX) {
      to[v] = uint32_t(bare.pos.size() / 3);
      for (int k = 0; k < 3; ++k) bare.pos.push_back(given.pos[size_t(v) * 3 + k]);
    }
    bare.idx.push_back(to[v]);
  }
  return bare;
}

/** A starting value for this car, in its own mm, as the panel shows it. */
double usualMm(const Car& car, double at128) {
  const double mm = at128 / car.k, fine = std::pow(10, std::max(2.0, std::ceil(1 - std::log10(mm))));
  return std::round(mm * fine) / fine;
}
double usualStrip(const Car& car) { return usualMm(car, kStrip); }
SplitRule splitOf(const Car& car, const nlohmann::json& params) {
  SplitRule s;
  if (!params.is_object()) return s;
  if (params.contains("strip") && params["strip"].is_number()) {
    // (the starting value sent back is the starting value)
    const double mm = params["strip"].get<double>();
    if (std::fabs(mm - usualStrip(car)) > 1e-6 * usualStrip(car)) s.strip = std::clamp(mm * car.k, 0.0, 5.0);
  }
  if (params.contains("keepStrips") && params["keepStrips"].is_array())
    for (const auto& k : params["keepStrips"])
      if (k.is_string()) s.keep.push_back(k.get<std::string>());
  std::sort(s.keep.begin(), s.keep.end());
  s.keep.erase(std::unique(s.keep.begin(), s.keep.end()), s.keep.end());
  return s;
}
void notCarLike(const Car& car, const char* what) {
  // (the pictures grow with its width and height beside its length: a part lying the wrong way would fill the memory)
  if (car.W > 3.5 * car.L || car.H > 3.5 * car.L) throw StepError(std::string("This body is much wider or higher than it is long, so it is no whole car with its nose to the front. Turn it first") + what);
}

// What a click that is no window lies on: headlamp, taillamp or other. c: in the units of the edge.
const char* otherRole(const Cabin& c, const Vec3& n, const Vec3& at, double span) {
  const double x = (at[0] - c.mid[0]) / c.L, y = std::fabs(at[1] - c.mid[1]) / c.half, z = (at[2] - c.lo[2]) / c.H;
  if (y < 0.3 || z < 0.2 || z > 0.8 || span > 0.35 * c.half) return "other";
  if (x < -0.32 && n[0] < -0.35) return "headlamp";
  return x > 0.36 && n[0] > 0.5 ? "taillamp" : "other";
}
double slopeOf(const Vec3& n) { return std::round(std::acos(std::clamp(std::fabs(n[2]), 0.0, 1.0)) * 1800 / 3.141592653589793) / 10; }

// How much of the smaller of two edges the other covers, seen along a's facing.
double shared(const WindowEdge& a, const std::vector<Vec3>& b, double areaB) {
  const Frame f = frameOf({-a.normal[0], -a.normal[1], -a.normal[2]});
  const auto flat = [&](const std::vector<Vec3>& l) {
    std::vector<V2> o;
    for (size_t i = 0; i < l.size(); i += std::max<size_t>(1, l.size() / 150)) o.push_back({dot(l[i], f.u), dot(l[i], f.v)});
    return o;
  };
  double za = 0, zb = 0;
  for (const Vec3& q : a.loop) za += dot(q, f.d) / a.loop.size();
  for (const Vec3& q : b) zb += dot(q, f.d) / b.size();
  if (std::fabs(za - zb) > 6) return 0;
  const auto p = flat(a.loop), q = flat(b);
  double x0 = kInf, x1 = -kInf, y0 = kInf, y1 = -kInf;
  for (const V2& s : p) x0 = std::min(x0, s[0]), x1 = std::max(x1, s[0]), y0 = std::min(y0, s[1]), y1 = std::max(y1, s[1]);
  const double g = std::max(x1 - x0, y1 - y0) / 50;
  double both = 0;
  for (double y = y0 + g / 2; y < y1; y += g)
    for (double x = x0 + g / 2; x < x1; x += g) both += insideOf(p, x, y) && insideOf(q, x, y) ? g * g : 0;
  return both / std::max(1e-9, std::min(a.area, areaB));
}

/** An edge at the working size as the page wants it, in the model's own mm. longest: an edge longer than this (mm) is
 *  cleaned as if it was that long, so more roughly: the time grows with the square of it. clean: its outline, when that is known. */
nlohmann::json toldBack(const Car& car, WindowEdge e, bool centred, const Askew& askew = {}, double longest = kInf, const CleanOutline* clean = nullptr) {
  const Vec3 n = e.normal;
  double length = 0;
  for (size_t i = 0; i < e.loop.size(); ++i) { const Vec3 d = along(e.loop[(i + 1) % e.loop.size()], e.loop[i], -1); length += std::sqrt(dot(d, d)); }
  const double s = std::min(1.0, longest / std::max(1e-9, length));
  const auto sized = [&](const Vec3& p) { return along({0, 0, 0}, p, s); };
  for (Vec3& p : e.loop) p = sized(askew.straight(p));
  e.normal = askew.facing(n), e.centre = sized(askew.straight(e.centre));
  e.step *= s, e.off *= s, e.span *= s;
  nlohmann::json j = tellEdge(e, centred, clean);
  if (askew.any()) j["normal"] = n;
  const double small = 1 / car.k / s;
  const auto point = [&](nlohmann::json& p) { p = car.back(askew.back(along({0, 0, 0}, {p[0].get<double>(), p[1].get<double>(), p[2].get<double>()}, 1 / s))); };
  for (auto& p : j["loop"]) point(p);
  for (auto& p : j["clean"]["points"]) point(p);
  for (auto& p : j["clean"]["doubt"]) point(p);
  for (auto& r : j["clean"]["rounds"]) r = r.get<double>() * small;
  point(j["centre"]);
  for (const char* k : {"step", "off", "size"}) j[k] = j[k].get<double>() * small;
  j["area"] = e.area / (car.k * car.k);
  j["slope"] = slopeOf(e.normal);
  return j;
}

std::string joinedNote(const std::string& name, const Found& f, const Car& car) {
  char wide[16];
  std::snprintf(wide, sizeof wide, "%.1f", f.joined / (car.k > 20 || car.k < 0.05 ? 1 : car.k));
  return name + ": the strip across it is " + wide + " mm wide, too slim to stand by itself, so it goes with the glass.";
}

WindowEdge edgeOf(const Found& f) {
  WindowEdge e;
  e.loop = loopOf(f), e.normal = f.n, e.centre = f.c, e.area = f.area, e.opening = f.open;
  e.step = f.step;
  for (const Vec3& q : e.loop) {
    const Vec3 a = along(q, f.c, -1);
    const double h = dot(a, f.n);
    e.off = std::max(e.off, std::fabs(h)), e.span = std::max(e.span, std::sqrt(std::max(0.0, dot(a, a) - h * h)));
  }
  return e;
}

/** The strips that go with the glass, and those that stay: a pair of them, one on each side, is one. In the model's own mm. */
struct ToldStrips { nlohmann::json go = nlohmann::json::array(), stay = nlohmann::json::array(); };
ToldStrips tellStrips(const Mesh& mesh, const Car& car, const Windows& w, const std::vector<Named>& names) {
  ToldStrips out;
  struct One { const Strip* s; std::vector<std::string> ids; };
  const auto tell = [&](std::vector<One>& all, nlohmann::json& to) {
    std::stable_sort(all.begin(), all.end(), [](const One& a, const One& b) { return a.s->at[0] < b.s->at[0]; });
    std::vector<uint8_t> used(all.size(), 0);
    const double scale = glassScale(mesh);
    for (size_t i = 0; i < all.size(); ++i) {
      if (used[i]) continue;
      One a = all[i];
      const One* twin = nullptr;
      for (size_t k = i + 1; k < all.size() && !twin && a.s->kind == 's'; ++k) {
        const Strip& b = *all[k].s;
        if (used[k] || b.kind != 's' || b.at[1] * a.s->at[1] > 0 || std::fabs(b.at[0] - a.s->at[0]) > 4 || std::fabs(b.at[2] - a.s->at[2]) > 4) continue;
        used[k] = 1, twin = &all[k];
      }
      One other = twin ? *twin : One{nullptr, {}};
      if (twin && other.s->at[1] < a.s->at[1]) std::swap(a, other);  // (the left one is drawn, as with the windows)
      nlohmann::json line = nlohmann::json::array();
      nlohmann::json glass = {{"v", nlohmann::json::array()}, {"t", nlohmann::json::array()}};
      for (const One* o : {&a, twin ? &other : nullptr}) {
        if (!o) continue;
        std::vector<Vec3> ring;
        for (const Vec3& p : o->s->line) ring.push_back(car.back(p));
        if (o == &a) for (const Vec3& p : ring) line.push_back(p);
        // (a little further out than the glass, or the two would lie in each other)
        const nlohmann::json g = glassOver(mesh, scale, ring, o->s->n, 0.2, 200);
        const size_t from = glass["v"].size() / 3;
        for (const auto& v : g["v"]) glass["v"].push_back(v);
        for (const auto& t : g["t"]) glass["t"].push_back(t.get<size_t>() + from);
      }
      std::vector<std::string> ids = a.ids;
      ids.insert(ids.end(), other.ids.begin(), other.ids.end());
      const double wide = (a.s->width + (twin ? other.s->width : a.s->width)) / 2 / car.k, fine = car.k > 20 ? 1e4 : 1e2;
      to.push_back({{"id", stripId(car, *a.s, twin ? other.s : nullptr)}, {"windows", ids}, {"width", std::round(wide * fine) / fine}, {"points", line},
                    {"sides", twin ? "both" : a.s->kind != 's' ? "centre" : a.s->at[1] < 0 ? "left" : "right"}, {"normal", a.s->n}, {"glass", glass}});
    }
  };
  std::vector<One> go, stay;
  for (size_t i = 0; i < w.list.size(); ++i)
    for (const Strip& s : w.list[i].strips)
      if (s.width > 0.3) go.push_back({&s, {names[i].id}});
  for (const Strip& s : w.kept) {
    One o{&s, {}};
    for (size_t i = 0; i < w.list.size(); ++i) {
      double least = kInf;
      for (const Vec3& p : loopOf(w.list[i])) { const Vec3 d = along(p, s.at, -1); least = std::min(least, std::sqrt(dot(d, d))); }
      if (w.list[i].kind == s.kind && least < s.width + 1) o.ids.push_back(names[i].id);
    }
    stay.push_back(std::move(o));
  }
  tell(go, out.go), tell(stay, out.stay);
  return out;
}

}  // namespace

MasterOpenings masterOpenings(const Mesh& given, const nlohmann::json& params) {
  MasterOpenings out;
  if (given.idx.empty()) return out;
  const Mesh bare = bareOf(given, out.wheels);
  if (!out.wheels.empty()) out.notes.push_back("The model has wheels of its own. The arches and the lower edge were found as if they were off.");
  const Mesh& mesh = bare.idx.empty() ? given : bare;
  Car car = carOf(mesh);
  notCarLike(car, ", or use another Hollow.");
  const double small = 1 / car.k;  // a length back in the model's size
  const auto flag = [&](const char* key) { return !params.is_object() || !params.contains(key) || !params[key].is_boolean() || params[key].get<bool>(); };
  // (Not from the wall: the windows keep their ids whatever the wall is.)
  const SplitRule split = splitOf(car, params);
  const bool log = params.is_object() && params.value("log", false);
  nlohmann::json told = nlohmann::json::array();

  const uint64_t key = keyOf(mesh);
  Seen now;
  {
    const std::lock_guard<std::mutex> hold(seenLock);
    if (!log && seen.key == key) now = seen;
  }
  const bool known = now.key == key;
  std::unique_ptr<RayCaster> rays;
  const auto cast = [&]() -> const RayCaster& {
    if (!rays) rays = std::make_unique<RayCaster>(car.mesh.pos, car.mesh.idx);
    return *rays;
  };
  car.roof = known ? now.roof : now.roof = roofOf(car, cast());

  // Arches and the lower edge: they need each other, so the edge comes first, from where the arches roughly are.
  if (!known) now.rough = findArchesNew(car.mesh, nlohmann::json::object()).value["arches"];
  const nlohmann::json& rough = now.rough;
  std::vector<V2> spans;
  for (const auto& a : rough) spans.push_back({a["x"].get<double>() - a["width"].get<double>() / 2, a["x"].get<double>() + a["width"].get<double>() / 2});
  std::sort(spans.begin(), spans.end());
  if (!known) now.low = lowOf(car, cast(), spans);
  const Low& low = now.low;
  double edge = low.z;
  if (params.is_object() && params.contains("edgeAt") && params["edgeAt"].is_number()) edge = (params["edgeAt"].get<double>() - car.t[2]) * car.k, out.edge.given = true;
  out.edge.z = edge / car.k + car.t[2], out.edge.lowest = car.t[2];
  for (const V2& p : low.own) out.edge.own.push_back({p[0] / car.k + car.t[0], p[1] / car.k + car.t[2]});
  for (const MasterHanging& h : low.hanging) out.edge.hanging.push_back({car.back(h.lo), car.back(h.hi)});

  Windows windows;
  {
    // (the ray tree is only built when something is to be looked at)
    bool have = false;
    if (!log) {
      const std::lock_guard<std::mutex> hold(seenLock);
      if (seenWindows.key == key && seenWindows.split == split) windows = seenWindows.windows, have = true;
    }
    const bool arches = !known || now.edge != edge;
    if (arches) now.pairs.assign(rough.size(), Pair());
    if (arches || !have) {
      const RayCaster& c = cast();
      const uint64_t whole = out.wheels.empty() ? key : keyOf(given);
      tbb::parallel_for(size_t(0), rough.size() + 1, [&](size_t i) {
        if (i < rough.size()) { if (arches) now.pairs[i] = archPair(car, c, rough[i]["x"], rough[i]["width"], rough[i]["top"], edge); }
        else if (!have) windows = windowsOf(car, c, key, whole, split, log ? &told : nullptr);
      });
    }
    if (arches) {
      now.key = key, now.edge = edge;
      const std::lock_guard<std::mutex> hold(seenLock);
      seen = now;
    }
  }
  const std::vector<Pair>& pairs = now.pairs;
  if (rough.empty()) out.notes.push_back("No wheel arches were found.");
  if (rough.size() == 1) out.notes.push_back("Only one pair of wheel arches was found.");
  for (size_t i = 0; i < pairs.size(); ++i) {
    const Pair& p = pairs[i];
    const bool front = rough[i]["x"].get<double>() < 0;
    for (int s = 0; s < 2; ++s) {
      const Arch& a = p.side[s];
      if (!a.ok) {
        out.notes.push_back(std::string("No open wheel arch was found at the ") + (front ? "front" : "rear") + (s ? ", right." : ", left."));
        continue;
      }
      MasterArch w;
      w.side = s ? 1 : -1;
      w.id = std::string(front ? "front" : "rear") + (s ? "+" : "-");
      w.name = std::string(front ? "Front" : "Rear") + " arch, " + (s ? "right" : "left");
      w.why = p.why, w.sure = p.why.empty(), w.axle = p.axle, w.edge = a.real;
      w.wanted = flag("openArches") && !listed(params, "archesOff", w.id) && (w.sure || listed(params, "archesOn", w.id));
      for (const V2& q : a.poly) w.poly.push_back({q[0] * small + car.t[0], q[1] * small + car.t[2]});
      w.x = p.circle[0] * small + car.t[0], w.z = p.circle[1] * small + car.t[2], w.radius = p.circle[2] * small;
      for (const V2& q : a.poly) {
        const Vec3* best = nullptr;
        double least = kInf;
        for (const Vec3& e : a.ring)
          if (const double d = std::hypot(e[0] - q[0], e[1] - q[1]); d < least) least = d, best = &e;
        w.skin.push_back((best ? (*best)[2] : a.outer) * small + w.side * car.t[1]);
      }
      w.inner = a.inner * small + w.side * car.t[1], w.outer = a.outer * small + w.side * car.t[1], w.grow = 0.02 * small;
      const double sy = w.side;
      w.sheet = sheetOver(a.poly, a.ring, 0.3, [&](double x, double z, double y) { return car.back({x, sy * (y - 0.05), z}); }, {0, sy, 0});
      out.arches.push_back(std::move(w));
    }
  }

  // Windows: the screen, the rear window, the sides from the front to the back.
  std::vector<Found>& list = windows.list;
  const std::vector<Named> names = namesOf(list);
  for (size_t at = 0; at < list.size(); ++at) {
    const Found& f = list[at];
    MasterWindow w;
    w.id = names[at].id;
    w.name = names[at].name + (names[at].side == "centre" ? "" : ", " + names[at].side);
    w.side = f.kind == 'f' ? "front" : f.kind == 'b' ? "back" : f.kind == 'r' ? "top" : names[at].side;
    w.open = f.open, w.why = f.why, w.sure = f.why.empty();
    w.wanted = flag("openWindows") && !listed(params, "windowsOff", w.id) && (w.sure || listed(params, "windowsOn", w.id));
    w.o = car.back(f.p.o), w.u = f.p.u, w.v = f.p.v, w.d = f.p.d;
    for (const V2& q : f.poly) w.poly.push_back({q[0] * small, q[1] * small});
    for (const double z : f.pane) w.pane.push_back(z * small);
    for (const double z : f.frame) w.frame.push_back(z * small);
    w.out = -(f.zMin - 0.6) * small, w.in = (f.zMax + 3) * small;
    w.grow = (f.open ? 0.06 : 0.02) * small, w.area = f.area * small * small;
    if (f.open) w.sheet = sheetOver(f.poly, f.ring, 0.3, [&](double x, double y, double z) { return car.back(f.p.point(x, y, z)); }, f.n);
    out.windows.push_back(std::move(w));
  }
  for (size_t i = 0; i < list.size(); ++i)
    if (list[i].joined > 0.3) out.notes.push_back(joinedNote(out.windows[i].name, list[i], car));
  if (!list.empty())
    for (const std::string& k : windows.missing)
      out.notes.push_back(k == "side" ? "No side windows were found. If the car has them, cut them afterwards with Windows." : std::string("No ") + (k == "rear" ? "rear window" : "windscreen") + " was found. If the car has one, cut it afterwards with Windows.");
  ToldStrips strips = tellStrips(mesh, car, windows, names);
  out.strips = std::move(strips.go), out.kept = std::move(strips.stay), out.usualStrip = usualStrip(car);
  if (list.empty()) out.notes.push_back(windows.openCar ? windows.notes[0] : "No windows were found.");
  if (log) out.log = std::move(told);
  return out;
}

namespace {
// Two shapes that are each other's mirror image (as src/geometry/trace.ts pairs them).
bool mirroredShapes(const nlohmann::json& a, const nlohmann::json& b) {
  const auto at = [](const nlohmann::json& e, int k) { return e["centre"][k].get<double>(); };
  const double size = a["size"].get<double>(), A = a["area"].get<double>(), B = b["area"].get<double>();
  return a["kind"] == b["kind"] && std::fabs(at(a, 1)) > std::max(2.0, size * 0.1) && std::sqrt(std::pow(at(a, 0) - at(b, 0), 2) + std::pow(at(a, 1) + at(b, 1), 2) + std::pow(at(a, 2) - at(b, 2), 2)) < std::max(2.0, size * 0.12) &&
         std::min(A, B) > 0.7 * std::max(A, B);
}

/** Every one its glass. Of a pair the cleaner outline is drawn on both sides (windowFromEdge in src/geometry/trace.ts), so its glass is made for that. */
template <class List>
void giveGlass(const Mesh& mesh, List& list, int most = 1200) {
  const double scale = glassScale(mesh);
  std::vector<nlohmann::json> drawn(list.size());
  for (size_t i = 0; i < list.size(); ++i) {
    drawn[i] = {{"clean", list[i]["clean"]}, {"loop", list[i]["loop"]}, {"normal", list[i]["normal"]}};
    if (!list[i].contains("twin")) continue;
    for (size_t k = 0; k < list.size(); ++k) {
      if (k == i || list[k].value("id", std::string()) != list[i]["twin"]) continue;
      const bool left = list[i]["centre"][1].template get<double>() <= list[k]["centre"][1].template get<double>();
      const nlohmann::json &l = list[left ? i : k]["clean"], &r = list[left ? k : i]["clean"];
      const bool other = !r["points"].empty() && (l["points"].empty() || r["within"].template get<double>() > l["within"].template get<double>() + 0.01);
      if (other != left) break;  // its own
      nlohmann::json c = other ? r : l;
      const auto flip = [](nlohmann::json& a) { std::reverse(a.begin() + 1, a.end()); };
      for (auto& p : c["points"]) p[1] = -p[1].template get<double>();
      if (!c["points"].empty()) flip(c["points"]), flip(c["rounds"]);
      drawn[i]["clean"] = std::move(c);
      break;
    }
  }
  tbb::parallel_for(size_t(0), drawn.size(), [&](size_t i) { list[i]["glass"] = glassOfEdge(mesh, scale, drawn[i], most); });
}

/** Suggested windows for the places where none was found, told as the windows are; the right side is the left one's mirror image. */
nlohmann::json tellGuesses(const Mesh& mesh, const Car& car, const RayCaster& cast, const Windows& w, const nlohmann::json& params) {
  nlohmann::json none = nlohmann::json::array();
  if (w.openCar || w.missing.empty()) return none;
  GuessRules rules;
  rules.pillar = rules.usual = kPillar / car.L;
  if (params.is_object()) {
    if (params.contains("guessPillar") && params["guessPillar"].is_number()) rules.pillar = std::clamp(params["guessPillar"].get<double>() * car.k, 0.3, 10.0) / car.L;
    if (params.contains("guessSides") && params["guessSides"].is_number()) rules.sides = std::clamp(int(params["guessSides"].get<double>()), 0, 3);
  }
  rules.judgeNose = w.list.empty();  // (a window that was found has its name with the nose to -x)
  const Bounds b = boundsOf(car.mesh.pos);
  std::vector<WindowGuess> all = guessWindows(cast, {b.min[0], b.min[1], b.min[2]}, {b.max[0], b.max[1], b.max[2]}, bodyWidth(car.mesh, b), rules);
  const auto asked = [&](const WindowGuess& g) {
    const char* place = g.kind == 'f' ? "windscreen" : g.kind == 'b' ? "rear" : "side";
    WindowEdge e;
    e.loop = g.loop, e.normal = g.normal, e.area = g.area;
    return std::find(w.missing.begin(), w.missing.end(), place) != w.missing.end() &&
           std::none_of(w.list.begin(), w.list.end(), [&](const Found& f) { return dot(f.n, g.normal) > 0.3 && shared(e, loopOf(f), f.area) > 0.02; });
  };
  all.erase(std::remove_if(all.begin(), all.end(), [&](const WindowGuess& g) { return !asked(g); }), all.end());
  std::vector<nlohmann::json> told(all.size());
  tbb::parallel_for(size_t(0), all.size(), [&](size_t i) {
    const WindowGuess& g = all[i];
    WindowEdge e;
    e.loop = g.loop, e.normal = g.normal, e.centre = g.centre, e.area = g.area;
    for (const Vec3& q : g.loop) { const Vec3 d = along(q, g.centre, -1); e.off = std::max(e.off, std::fabs(dot(d, g.normal))), e.span = std::max(e.span, std::sqrt(dot(d, d))); }
    told[i] = toldBack(car, e, g.kind != 's', {}, kInf, &g.clean);
  });
  std::vector<double> area;
  for (const WindowGuess& g : all)
    if (g.kind == 's') area.push_back(g.area);
  const std::vector<std::string> flanks = sideNames(area);
  std::vector<nlohmann::json> out;
  size_t no = 0;
  for (size_t i = 0; i < all.size(); ++i) {
    nlohmann::json& j = told[i];
    const char kind = all[i].kind;
    const std::string id = kind == 'f' ? "guess-screen" : kind == 'b' ? "guess-rear" : "guess-side" + std::to_string(++no);
    j["sure"] = true, j["guess"] = true;
    j["role"] = kind == 'f' ? "windscreen" : kind == 'b' ? "rear" : "side", j["name"] = kind == 'f' ? "Windscreen" : kind == 'b' ? "Rear window" : flanks[no - 1];
    if (kind != 's') {
      j["id"] = id, j["side"] = "centre";
      out.push_back(std::move(j));
      continue;
    }
    j["id"] = id + "-", j["twin"] = id + "+", j["side"] = "left";
    nlohmann::json r = j;
    r["id"] = id + "+", r["twin"] = id + "-", r["side"] = "right";
    const auto over = [&](nlohmann::json& p) { p[1] = 2 * car.t[1] - p[1].get<double>(); };
    for (nlohmann::json* l : {&r["loop"], &r["clean"]["points"], &r["clean"]["doubt"]})
      for (auto& p : *l) over(p);
    over(r["centre"]), r["normal"][1] = -r["normal"][1].get<double>();
    // (the other way round, a corner still first)
    for (nlohmann::json* l : {&r["loop"], &r["clean"]["points"], &r["clean"]["rounds"]}) std::reverse(l->begin() + 1, l->end());
    out.push_back(std::move(j)), out.push_back(std::move(r));
  }
  giveGlass(mesh, out);
  return out;
}
}  // namespace

namespace {
/** The lamps as the page wants them, in the model's own mm. */
std::vector<nlohmann::json> tellLamps(const Car& car, const std::vector<FoundLamp>& lamps, bool log = false) {
  std::vector<nlohmann::json> out;
  for (size_t i = 0; i < lamps.size(); ++i) {
    const FoundLamp& l = lamps[i];
    const std::string id = "lamp" + std::to_string(i + 1);
    for (const bool left : {true, false}) {
      if (!(left ? l.hasLeft : l.hasRight)) continue;
      nlohmann::json j = toldBack(car, left ? l.left : l.right, l.middle, {}, kInf, left ? &l.cleanLeft : &l.cleanRight);
      j["id"] = l.middle ? id : id + (left ? "-" : "+"), j["name"] = l.name, j["sure"] = l.why.empty();
      j["role"] = l.main ? (l.front ? "headlamp" : "taillamp") : (l.front ? "frontlamp" : "rearlamp");
      j["side"] = l.middle ? "centre" : left ? "left" : "right";
      if (l.hasLeft && l.hasRight) j["twin"] = id + (left ? "+" : "-");
      if (!l.why.empty()) j["why"] = l.why;
      nlohmann::json edges = nlohmann::json::array();
      for (const LampEdge& m : l.more) {
        nlohmann::json e = toldBack(car, left ? m.left : m.right, false, {}, kInf, left ? &m.cleanLeft : &m.cleanRight);
        e["what"] = m.what;
        edges.push_back(std::move(e));
      }
      j["edges"] = edges, j["hollow"] = l.hollow;
      if (log) j["worth"] = l.worth, j["uneven"] = l.uneven, j["even"] = l.even;
      out.push_back(std::move(j));
    }
  }
  return out;
}
// Lamps are looked for much finer than windows, and nothing wider or higher than long has them at its ends.
bool lampsLike(const Car& car) { return car.W < 1.2 * car.L && car.H < 1.2 * car.L; }
}  // namespace

QueryOut windowSet(const Mesh& given, const nlohmann::json& params) {
  QueryOut q;
  nlohmann::json list = nlohmann::json::array(), rest = nlohmann::json::array(), told = nlohmann::json::array();
  if (given.idx.empty()) {
    q.value = {{"windows", list}, {"openCar", false}, {"missing", list}, {"notes", list}, {"others", rest}, {"strips", list}, {"kept", list}, {"usual", {{"strip", kStrip}, {"guessPillar", kPillar}}}, {"guesses", list}};
    return q;
  }
  std::vector<uint8_t> wheels;
  const Mesh bare = bareOf(given, wheels);
  const Mesh& mesh = bare.idx.empty() ? given : bare;
  Car car = carOf(mesh);
  notCarLike(car, ".");
  const RayCaster cast(car.mesh.pos, car.mesh.idx);
  car.roof = roofOf(car, cast);
  const bool log = params.is_object() && params.value("log", false);
  const double least = params.is_object() && params.contains("least") && params["least"].is_number() ? params["least"].get<double>() * car.k : 4.0;
  const uint64_t key = keyOf(mesh), whole = wheels.empty() ? key : keyOf(given);
  const auto from = std::chrono::steady_clock::now();
  const auto lap = [&](const char* what) {
    if (log) told.push_back({{"till", what}, {"s", std::chrono::duration<double>(std::chrono::steady_clock::now() - from).count()}});
  };
  Windows w;
  std::vector<WindowEdge> panes;
  std::vector<nlohmann::json> also, lamps;
  tbb::parallel_invoke([&] { w = windowsOf(car, cast, key, whole, splitOf(car, params), log ? &told : nullptr); }, [&] {
    if (!log) {
      const std::lock_guard<std::mutex> hold(seenLock);
      if (seenOthers.key == key && seenOthers.least == least) {
        panes = seenOthers.panes, also = seenOthers.told, lamps = seenOthers.lamps;
        return;
      }
    }
    // Everything else with an edge, each shape once: the larger look at it first.
    std::vector<WindowEdge> found = findEdges(car.mesh, cast, least, EdgeKind::panes);
    std::stable_sort(found.begin(), found.end(), [](const WindowEdge& a, const WindowEdge& b) { return a.area > b.area; });
    for (WindowEdge& e : found)
      if (std::none_of(panes.begin(), panes.end(), [&](const WindowEdge& o) { return dot(o.normal, e.normal) > 0.7 && e.area > 0.3 * o.area && shared(e, o.loop, o.area) > 0.6; })) panes.push_back(std::move(e));
    const Cabin cabin = cabinOf(car.mesh, cast);
    also.resize(panes.size());
    tbb::parallel_for(size_t(0), also.size(), [&](size_t i) {
      const WindowEdge& e = panes[i];
      also[i] = toldBack(car, e, std::fabs(e.normal[1]) < 0.2 && std::fabs(e.centre[1]) < std::max(1.5, 0.1 * e.span), {}, 90);
      also[i]["role"] = "other";
    });
    // The lamps come from their own finder; what lies on one is not told twice.
    std::vector<FoundLamp> seen;
    if (lampsLike(car)) seen = findLamps(car.mesh, cast, {car.L, car.H, cabin.half}, false);
    lamps = tellLamps(car, seen);
    // (the small ones are not shown there; the others keep their numbers)
    seen.erase(std::remove_if(seen.begin(), seen.end(), [](const FoundLamp& l) { return !l.main; }), seen.end());
    lamps.erase(std::remove_if(lamps.begin(), lamps.end(), [](const nlohmann::json& l) { return l["role"] != "headlamp" && l["role"] != "taillamp"; }), lamps.end());
    for (nlohmann::json& l : lamps) l.erase("edges"), l.erase("hollow");
    for (size_t i = 0; i < also.size(); ++i)
      for (const FoundLamp& l : seen)
        for (const bool left : {true, false}) {
          if (!(left ? l.hasLeft : l.hasRight)) continue;
          const WindowEdge& e = left ? l.left : l.right;
          if (dot(panes[i].normal, e.normal) > 0.3 && panes[i].area < 4 * e.area && std::max(shared(panes[i], e.loop, e.area), shared(e, panes[i].loop, panes[i].area)) > 0.5) also[i]["role"] = "lamp";
        }
    const std::lock_guard<std::mutex> hold(seenLock);
    seenOthers = {key, least, panes, also, lamps};
  });
  lap("found");
  const std::vector<Named> names = namesOf(w.list);
  std::vector<nlohmann::json> out(w.list.size());
  tbb::parallel_for(size_t(0), out.size(), [&](size_t i) {
    const Found& f = w.list[i];
    nlohmann::json& j = out[i];
    j = toldBack(car, edgeOf(f), f.kind != 's' && !f.half, f.askew);
    j["id"] = names[i].id, j["role"] = names[i].role, j["side"] = names[i].side, j["name"] = names[i].name, j["sure"] = f.why.empty();
    if (!f.why.empty()) j["why"] = f.why;
    if (names[i].twin >= 0) j["twin"] = names[names[i].twin].id;
  });
  lap("windows told");
  for (size_t i = 0; i < panes.size(); ++i)
    if (std::none_of(w.list.begin(), w.list.end(), [&](const Found& f) { return dot(f.n, panes[i].normal) > 0.5 && shared(panes[i], loopOf(f), f.area) > 0.6; })) rest.push_back(std::move(also[i]));
  // The other shapes in pairs too, each with an id, and the glass for all of them.
  for (size_t i = 0; i < rest.size(); ++i) rest[i]["id"] = "shape" + std::to_string(i + 1);
  for (size_t i = 0; i < rest.size(); ++i)
    for (size_t k = i + 1; k < rest.size() && !rest[i].contains("twin"); ++k)
      if (!rest[k].contains("twin") && mirroredShapes(rest[i], rest[k])) rest[i]["twin"] = rest[k]["id"], rest[k]["twin"] = rest[i]["id"];
  std::vector<nlohmann::json> clear;
  for (const nlohmann::json& l : lamps) clear.push_back(l);
  for (const nlohmann::json& s : rest) {
    if (s["role"] == "lamp") continue;
    if (s.contains("twin") && std::any_of(rest.begin(), rest.end(), [&](const nlohmann::json& o) { return o.value("id", std::string()) == s["twin"] && o["role"] == "lamp"; })) continue;
    clear.push_back(s);
  }
  rest = clear;
  giveGlass(mesh, out), giveGlass(mesh, rest, 500);
  lap("glass");
  ToldStrips strips = tellStrips(mesh, car, w, names);
  for (size_t i = 0; i < w.list.size(); ++i)
    if (w.list[i].joined > 0.3 && names[i].side != "right") w.notes.push_back(joinedNote(names[i].name, w.list[i], car));
  const nlohmann::json guesses = tellGuesses(mesh, car, cast, w, params);
  lap("guesses");
  if (w.list.empty() && !w.openCar) w.notes.push_back("No window lines were found on this car.");
  q.value = {{"windows", out}, {"openCar", w.openCar}, {"missing", w.missing}, {"notes", w.notes}, {"others", rest}, {"strips", strips.go}, {"kept", strips.stay}, {"usual", {{"strip", usualStrip(car)}, {"guessPillar", usualMm(car, kPillar)}}}, {"guesses", guesses}};
  lap("told");
  if (log) q.value["log"] = told;
  return q;
}

QueryOut lampSet(const Mesh& given, const nlohmann::json& params) {
  QueryOut q;
  q.value = {{"lamps", nlohmann::json::array()}};
  if (given.idx.empty()) return q;
  std::vector<uint8_t> wheels;
  const Mesh bare = bareOf(given, wheels);
  const Mesh& mesh = bare.idx.empty() ? given : bare;
  const Car car = carOf(mesh);
  notCarLike(car, ".");
  if (!lampsLike(car)) throw StepError("This body is wider or higher than it is long, so it is no whole car with its nose to the front. Turn it first.");
  const RayCaster cast(car.mesh.pos, car.mesh.idx);
  const Cabin cabin = cabinOf(car.mesh, cast);
  nlohmann::json log = nlohmann::json::array();
  const bool logs = params.is_object() && params.value("log", false);
  q.value["lamps"] = tellLamps(car, findLamps(car.mesh, cast, {car.L, car.H, cabin.half}, true, logs ? &log : nullptr), logs);
  if (logs) q.value["log"] = log, q.value["k"] = car.k, q.value["t"] = car.t, q.value["half"] = cabin.half, q.value["H"] = car.H, q.value["L"] = car.L;
  return q;
}

nlohmann::json placeOf(const Mesh& mesh, const RayCaster& cast, const WindowEdge& e) {
  const Cabin cabin = cabinOf(mesh, cast);
  const Place at = placeIt(cabin, e.loop, e.normal);
  const uint64_t key = keyOf(mesh);
  nlohmann::json j = {{"slope", slopeOf(e.normal)}};
  const double y = e.centre[1] - cabin.mid[1];
  j["side"] = std::fabs(y) < 0.1 * cabin.half ? "centre" : y < 0 ? "left" : "right";
  {
    // One that was found already keeps its name.
    const std::lock_guard<std::mutex> hold(seenLock);
    if (seenWindows.given == key) {
      const Car& car = seenWindows.car;
      std::vector<Found> list = seenWindows.windows.list;
      const std::vector<Named> names = namesOf(list);
      for (size_t i = 0; i < list.size(); ++i) {
        const Vec3 d = along(car.back(list[i].c), e.centre, -1);
        const double area = list[i].area / (car.k * car.k);
        if (std::sqrt(dot(d, d)) < 0.35 * e.span && dot(list[i].n, e.normal) > 0.8 && std::min(area, e.area) > 0.5 * std::max(area, e.area)) {
          j["id"] = names[i].id, j["role"] = names[i].role, j["name"] = names[i].name;
          if (names[i].twin >= 0) j["twin"] = names[names[i].twin].id;
          return j;
        }
      }
    }
  }
  const double low = e.centre[2] - cabin.lo[2], width = 2 * e.span / cabin.half;
  // (the whole roof, running on into the screen on a smooth body, is no window)
  double x0 = kInf, x1 = -kInf;
  for (const Vec3& q : e.loop) x0 = std::min(x0, q[0]), x1 = std::max(x1, q[0]);
  const double part = 0.2 * (cabin.x1 - cabin.x0);
  const bool roof = cabin.roof && at.kind != 's' && x0 < cabin.x0 + part && x1 > cabin.x1 - part;
  const char kind = low < 0.5 * cabin.H || width < 0.2 || roof ? 0 : at.kind;
  const char* other = otherRole(cabin, e.normal, e.centre, e.span);
  const bool lamp = std::string(other) != "other";
  j["role"] = lamp ? other : kind == 's' ? "side" : kind == 'f' ? "windscreen" : kind == 'b' ? "rear" : kind == 'r' ? "roof" : "other";
  j["name"] = lamp ? (other[0] == 'h' ? "Headlight" : "Taillight") : kind == 's' ? "Side window" : kind == 'f' ? "Windscreen" : kind == 'b' ? "Rear window" : kind == 'r' ? "Roof window" : "Window";
  return j;
}

namespace {
// A click with other settings than the car was last looked at with: the windows as those give them.
void settled(const Mesh& given, const nlohmann::json& params) {
  if (!params.is_object() || (!params.contains("strip") && !params.contains("keepStrips"))) return;
  const uint64_t whole = keyOf(given);
  uint64_t key = 0;
  {
    const std::lock_guard<std::mutex> hold(seenLock);
    if (seenWindows.given != whole || seenWindows.split == splitOf(seenWindows.car, params)) return;
    key = seenWindows.key;
  }
  std::vector<uint8_t> wheels;
  const Mesh bare = bareOf(given, wheels);
  Car car = carOf(bare.idx.empty() ? given : bare);
  const RayCaster cast(car.mesh.pos, car.mesh.idx);
  car.roof = roofOf(car, cast);
  windowsOf(car, cast, key, whole, splitOf(car, params), nullptr);
}
}  // namespace

nlohmann::json windowUnder(const Mesh& mesh, const RayCaster& cast, const Vec3& from, const Vec3& dir, double met, const std::vector<WindowEdge>& edges, const nlohmann::json& params) {
  settled(mesh, params);
  // How far away the ray goes through a window; infinity when it goes past it.
  const auto through = [&](const Car& car, const Found& f) {
    const double down = dot(dir, f.n);
    if (down > -0.05) return kInf;
    const double t = dot(along(car.back(f.c), from, -1), f.n) / down;
    // (a bent pane bulges out of its plane; what lies much nearer hides it)
    if (t < 0 || t > met + (f.zMax - f.zMin + 3) / car.k) return kInf;
    const Vec3 q = along(along(from, dir, t), car.back(f.p.o), -1);
    return insideOf(f.poly, dot(q, f.p.u) * car.k, dot(q, f.p.v) * car.k) ? t : kInf;
  };
  const auto tell = [](const Car& car, const Found& f) { return toldBack(car, edgeOf(f), f.kind != 's' && !f.half, f.askew); };
  const uint64_t key = keyOf(mesh);
  Car car;
  std::vector<Found> list;
  bool looked = false;
  {
    const std::lock_guard<std::mutex> hold(seenLock);
    if (seenWindows.given == key) {
      looked = true;
      const Car& c = seenWindows.car;
      car.k = c.k, car.t = c.t, list = seenWindows.windows.list;
    }
  }
  const std::vector<Named> names = namesOf(list);
  double least = kInf;
  size_t at = 0;
  for (size_t i = 0; i < list.size(); ++i)
    if (const double t = list[i].why.empty() ? through(car, list[i]) : kInf; t < least) least = t, at = i;
  if (std::isfinite(least)) {
    nlohmann::json j = tell(car, list[at]);
    j["id"] = names[at].id, j["role"] = names[at].role, j["side"] = names[at].side, j["name"] = names[at].name;
    if (names[at].twin >= 0) j["twin"] = names[names[at].twin].id;
    return j;
  }
  car = carOf(mesh);
  if (car.W > 3.5 * car.L || car.H > 3.5 * car.L) return nullptr;
  const RayCaster rays(car.mesh.pos, car.mesh.idx);
  car.roof = roofOf(car, rays);
  const Cabin cabin = cabinOf(car.mesh, rays);
  const auto sure = [&](Found& f) { return f.kind && trace(car, rays, f) && judge(car, cabin, f) && f.why.empty() && std::isfinite(through(car, f)); };
  const auto told = [&](const Found& f) {
    WindowEdge own = edgeOf(f);
    for (Vec3& q : own.loop) q = car.back(q);
    own.centre = car.back(own.centre), own.span /= car.k, own.area /= car.k * car.k;
    nlohmann::json j = tell(car, f);
    j.update(placeOf(mesh, cast, own));
    return j;
  };
  for (size_t i = 0; i < std::min<size_t>(2, edges.size()); ++i) {
    WindowEdge e = edges[i];
    for (Vec3& q : e.loop) q = along({0, 0, 0}, along(q, car.t, -1), car.k);
    e.centre = along({0, 0, 0}, along(e.centre, car.t, -1), car.k), e.area *= car.k * car.k;
    if (Found f = foundOf(e); sure(f)) return told(f);
  }
  // Through an open window the click meets the floor or a seat, which may have an edge of its own, or it goes out at the
  // other side: the car's holes are looked for, and the first one it goes through is taken.
  // (Not on a car that was looked at whole: its holes are in the list above.)
  if (looked || (edges.empty() && std::isfinite(met))) return nullptr;
  std::vector<Found> holes = holeCandidates(car, rays);
  std::vector<double> far_(holes.size(), kInf);
  tbb::parallel_for(size_t(0), holes.size(), [&](size_t i) {
    if (dot(holes[i].n, dir) < 0 && sure(holes[i])) far_[i] = through(car, holes[i]);
  });
  const size_t first = std::min_element(far_.begin(), far_.end()) - far_.begin();
  return first < holes.size() && std::isfinite(far_[first]) ? told(holes[first]) : nlohmann::json(nullptr);
}

QueryOut masterOpeningsQuery(const Mesh& mesh, const nlohmann::json& params) {
  const MasterOpenings o = masterOpenings(mesh, params);
  QueryOut q;
  const auto r4 = [](double x) { return std::round(x * 1e4) / 1e4; };
  // The outline for the panel: up to 200 points in the model's own mm.
  const auto thin = [](const nlohmann::json& line) {
    const size_t n = line.size(), step = (n + 199) / 200;
    nlohmann::json q = nlohmann::json::array();
    for (size_t i = 0; i < n; i += std::max<size_t>(1, step)) q.push_back(line[i]);
    return q;
  };
  const auto r6 = [](double x) { return std::round(x * 1e6) / 1e6; };
  nlohmann::json windows = nlohmann::json::array(), arches = nlohmann::json::array(), hanging = nlohmann::json::array();
  for (const MasterWindow& w : o.windows) {
    nlohmann::json line = nlohmann::json::array();
    for (size_t i = 0; i < w.poly.size(); ++i) {
      const Vec3 p = along(along(along(w.o, w.u, w.poly[i][0]), w.v, w.poly[i][1]), w.d, w.frame[i]);
      line.push_back({r6(p[0]), r6(p[1]), r6(p[2])});
    }
    windows.push_back({{"id", w.id}, {"name", w.name}, {"side", w.side}, {"kind", w.open ? "open" : "closed"}, {"sure", w.sure}, {"opened", w.wanted}, {"area", w.area}, {"normal", {-w.d[0], -w.d[1], -w.d[2]}}, {"points", thin(line)}});
    if (!w.why.empty()) windows.back()["why"] = w.why;
  }
  for (const MasterArch& a : o.arches) {
    nlohmann::json line = nlohmann::json::array();
    for (size_t i = 0; i < a.poly.size(); ++i) line.push_back({r6(a.poly[i][0]), r6(a.side * a.skin[i]), r6(a.poly[i][1])});
    arches.push_back({{"id", a.id}, {"name", a.name}, {"side", a.side}, {"sure", a.sure}, {"opened", a.wanted}, {"x", r4(a.x)}, {"z", r4(a.z)}, {"radius", r4(a.radius)}, {"inner", a.inner}, {"outer", a.outer}, {"axle", a.axle}, {"edge", a.edge}, {"points", thin(line)}});
    if (!a.why.empty()) arches.back()["why"] = a.why;
  }
  for (const MasterHanging& h : o.edge.hanging) hanging.push_back({{"lo", h.lo}, {"hi", h.hi}});
  if (params.is_object() && params.value("log", false)) {
    // For looking into it: every candidate, the panes' depths and the sheets.
    for (size_t i = 0; i < o.windows.size(); ++i) {
      const MasterWindow& w = o.windows[i];
      nlohmann::json line = nlohmann::json::array();
      for (size_t k = 0; k < w.poly.size(); ++k) line.push_back(along(along(along(w.o, w.u, w.poly[k][0]), w.v, w.poly[k][1]), w.d, w.frame[k]));
      windows[i]["outline"] = line, windows[i]["reach"] = {-w.out, w.in}, windows[i]["depths"] = w.pane, windows[i]["sheet"] = {{"p", w.sheet.pos}, {"i", w.sheet.idx}};
    }
    for (size_t i = 0; i < o.arches.size(); ++i) arches[i]["outline"] = o.arches[i].poly, arches[i]["sheet"] = {{"p", o.arches[i].sheet.pos}, {"i", o.arches[i].sheet.idx}};
  }
  q.value = {{"windows", windows}, {"arches", arches}, {"edge", {{"z", o.edge.z}, {"given", o.edge.given}, {"lowest", o.edge.lowest}, {"own", o.edge.own}, {"hanging", hanging}}}, {"notes", o.notes}, {"strips", o.strips}, {"kept", o.kept}, {"usual", {{"strip", o.usualStrip}}}};
  if (!o.log.is_null()) q.value["log"] = o.log;
  return q;
}

}  // namespace anvil
