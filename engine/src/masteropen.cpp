// Master Hollow: the windows, the wheel arches and the lower edge of a car
// body, found by themselves (Anvil 2.0).
//
// The body is looked at with rays, as depth pictures (as in windowfind.cpp),
// in a size of its own: every car 128 mm long, whatever its scale, so the
// lengths below mean the same on every model.
//   Panes: seen from the sides, the front and the back, smooth patches end at
//     creases and steps. A patch is a pane when it lies in the cabin, faces the
//     right way and sits behind the skin all round it: a roof or a bonnet
//     stands proud of its gaps, glass lies in a frame.
//   Holes: Find windows (windowfind.cpp) finds them; they are traced here.
//   Every window is then looked at square to its own frame, finer, from just
//     outside it, so a mirror does not hide it. The outline is the car's own
//     edge; where something lies over it (a wiper, an inside mirror) the clean
//     outline of whole sides (outline.cpp) bridges it.
//   Arches: from their middle outwards, up to where the skin begins.
//   A window that is not surely one is told as such and not opened.
#include "masteropen.h"

#include <algorithm>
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

#include "outline.h"
#include "queries.h"
#include "rays.h"

#undef near
#undef far

namespace anvil {
namespace {

using V2 = std::array<double, 2>;
constexpr double kInf = std::numeric_limits<double>::infinity();
constexpr float kMiss = 1e6f;
constexpr double kLong = 128;  // every car is worked on at this length (mm)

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
Car carOf(const Mesh& m) {
  Car c;
  const Bounds b = boundsOf(m.pos);
  c.k = kLong / std::max(1e-9, b.size[0]);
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

/** A window as it is being found, all in the working size. */
struct Found {
  Vec3 n{}, c{};             // its facing (out of the car) and middle
  bool open = false;
  std::vector<Vec3> seeds;   // spots on the pane or in the hole
  // After the second look:
  Picture p;                 // (without its pixels)
  std::vector<V2> poly;      // mm in the picture
  std::vector<double> pane, frame;
  double zMin = 0, zMax = 0; // the depths of pane and frame
  double area = 0;
  double sunk = 0;           // the part of the edge where the skin outside stands proud of it
  double within = 0;         // how well a few clean sides follow the edge
  double bridged = 0;        // the part of the edge that was bridged
  double lowZ = 0, highZ = 0;
  bool partner = false;
  double joined = 0;         // how wide the strip was that parted it in two
  char kind = 's';           // s side, f front, b back
  std::vector<Vec3> ring;    // the skin round it: x, y in the picture and depth
  std::string why;
  double score = 0;
};

// Which kind of window faces this way: s, f, b or 0 for none.
char kindOf(const Vec3& n) {
  if (std::fabs(n[1]) > 0.6 && n[2] > -0.15 && n[2] < 0.75) return 's';
  if (std::fabs(n[1]) < 0.3 && n[2] > 0.0 && n[2] < 0.985) return n[0] < -0.12 ? 'f' : n[0] > 0.12 ? 'b' : 0;
  return 0;
}

// The first look: smooth patches in the cabin that may be panes.
std::vector<Found> paneCandidates(const Car& car, const RayCaster& cast) {
  struct View { Vec3 d; char kind; };
  const std::vector<View> views{{{0, 1, -0.33}, 's'}, {{0, -1, -0.33}, 's'}, {{0.75, 0, -0.6}, 'f'}, {{0.5, 0, -0.87}, 'f'}, {{-0.5, 0, -0.87}, 'b'}, {{-0.85, 0, -0.52}, 'b'}};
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
      if (s.rim || kindOf(c.n) != views[w].kind || c.c[2] < 0.5 * car.roof || s.low < 0.36 * car.roof || s.high < 0.7 * car.roof) continue;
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

// The holes Find windows sees.
std::vector<Found> holeCandidates(const Car& car) {
  std::vector<Found> all;
  const QueryOut q = findWindows(car.mesh, nlohmann::json::object());
  for (const auto& w : q.value["found"]) {
    if (w["kind"] != "opening") continue;
    Found c;
    c.open = true;
    for (int e = 0; e < 3; ++e) c.n[e] = w["normal"][e], c.c[e] = w["centre"][e];
    c.kind = kindOf(c.n);
    if (!c.kind) {
      if (c.n[2] < 0.9) continue;
      c.kind = c.n[0] <= 0 ? 'f' : 'b';
    }
    if (c.c[2] < 0.45 * car.roof) continue;
    // The loop's spots, drawn towards its middle: in the hole.
    const auto& loop = w["loop"];
    for (size_t i = 0; i < 80; ++i) {
      const auto& a = loop[i * loop.size() / 80];
      Vec3 s;
      for (int e = 0; e < 3; ++e) s[e] = c.c[e] + 0.6 * (a[e].get<double>() - c.c[e]);
      c.seeds.push_back(s);
    }
    c.area = w["area"];
    for (const auto& a : loop) c.ring.push_back({a[0], a[1], a[2]});
    all.push_back(std::move(c));
  }
  return all;
}

// The second look: square to the frame, from just outside it. False when there is no edge all round.
bool trace(const Car& car, const RayCaster& cast, Found& f) {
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
    p.u = fr.u, p.v = fr.v, p.d = fr.d, p.g = round ? g : 0.1;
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
    } else ok = smoothOf(p, 13, 0.06);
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
  if (f.kind != 's' && std::fabs(f.n[1]) < 0.03 && std::fabs(p.u[1]) > 0.99) {
    const double turn = -2 * p.o[1] / (p.u[1] * p.g);  // pixel i mirrors to turn - i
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
    const bool centred = f.kind != 's' && std::fabs(f.n[1]) < 0.12 && std::fabs(f.c[1]) < 1.5;
    const CleanOutline o = cleanOutline(loop, f.n, centred);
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
  std::vector<double> proud(N, NAN);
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
  });
  int seen = 0, sunk = 0;
  for (const double x : proud)
    if (std::isfinite(x)) ++seen, sunk += x > 0.05;
  f.sunk = seen > int(N) / 3 ? double(sunk) / seen : 0;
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
// too narrow to stand as a post: left in, it would break off. Gives its width, or 0 for two windows.
double onePane(const RayCaster& cast, const Found& a, const Found& b, double least_) {
  if (a.open || b.open || a.kind != b.kind || dot(a.n, b.n) < 0.985) return 0;
  std::vector<double> gap, proud;
  double len = 0;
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
    if (least > 1.2) continue;
    len += 0.25, gap.push_back(least);
    double most = -kInf;
    for (int k = 1; k < 8; ++k) {
      const Vec3 m = along(along(s, along(q[at], s, -1), k / 8.0), a.p.d, -1.0);
      const auto h = cast.firstHit(m, a.p.d);
      if (h.face >= 0 && std::isfinite(h.t)) most = std::max(most, 1.0 - h.t);
    }
    if (std::isfinite(most)) proud.push_back(most);
  }
  const double tall = std::min(a.highZ - a.lowZ, b.highZ - b.lowZ);
  return len > 0.7 * tall && !proud.empty() && (middle(proud) < 0.12 || middle(gap) < least_) ? middle(gap) : 0;
}

std::vector<Found> findAll(const Car& car, const RayCaster& cast, double least, nlohmann::json* log) {
  std::vector<Found> list, holes;
  std::vector<uint8_t> good, goodHoles;
  tbb::parallel_for(0, 2, [&](int k) {
    std::vector<Found>& l = k ? holes : list;
    std::vector<uint8_t>& g = k ? goodHoles : good;
    l = k ? holeCandidates(car) : paneCandidates(car, cast);
    g.assign(l.size(), 0);
    tbb::parallel_for(size_t(0), l.size(), [&](size_t i) { g[i] = trace(car, cast, l[i]); });
  });
  for (Found& h : holes) list.push_back(std::move(h));
  good.insert(good.end(), goodHoles.begin(), goodHoles.end());
  if (log)
    for (size_t k = 0; k < list.size(); ++k) {
      const Found& f = list[k];
      log->push_back({{"ok", bool(good[k])}, {"open", f.open}, {"kind", std::string(1, f.kind)}, {"c", f.c}, {"n", f.n}, {"area", f.area}, {"sunk", f.sunk}, {"within", f.within}, {"bridged", f.bridged}, {"low", f.lowZ / car.roof}, {"high", f.highZ / car.roof}});
    }
  // What can be a window at all: in the cabin, up under the roof, and across the middle unless it is at a side.
  std::vector<Found> all;
  for (size_t k = 0; k < list.size(); ++k) {
    Found& f = list[k];
    if (!good[k] || f.highZ < 0.72 * car.roof || f.lowZ < 0.4 * car.roof || f.area < 12) continue;
    if (f.open ? f.kind != kindOf(f.n) && f.n[2] < 0.97 : f.kind != kindOf(f.n)) continue;
    if (f.kind != 's' && (std::fabs(f.c[1]) > 2 || std::fabs(f.n[1]) > 0.1 || f.area < 60)) continue;
    if (!f.open && f.sunk < 0.6) f.why = "It lies flush with the body round it, so it may be a panel.";
    else if (!f.open && f.sunk < 0.9) f.why = "Its frame does not go all the way round it.";
    else if (f.within < 0.6) f.why = "Its edge is ragged.";
    else if (f.kind != 's' && f.n[2] > 0.975) f.why = "It lies flat, as a cockpit or a sunroof does.";
    f.score = (f.open ? 2 : f.sunk) + 0.2 * f.within + (f.why.empty() ? 1 : 0);
    all.push_back(std::move(f));
  }
  // The same one found twice: the better one stays.
  std::stable_sort(all.begin(), all.end(), [](const Found& a, const Found& b) { return a.score > b.score; });
  std::vector<Found> keep;
  for (Found& f : all)
    if (std::none_of(keep.begin(), keep.end(), [&](const Found& k) { return overlap(k, f) > 0.3; })) keep.push_back(std::move(f));
  // Panes with only a line between them.
  for (size_t i = 0; i < keep.size(); ++i)
    for (size_t j = i + 1; j < keep.size(); ++j) {
      if (!keep[i].why.empty() || !keep[j].why.empty()) continue;
      const double strip = onePane(cast, keep[i], keep[j], least);
      if (!(strip > 0)) continue;
      Found f = keep[i];
      f.n = unit(along(f.n, keep[j].n, 1));
      f.c = along(along({0, 0, 0}, keep[i].c, 0.5), keep[j].c, 0.5);
      f.seeds.insert(f.seeds.end(), keep[j].seeds.begin(), keep[j].seeds.end());
      f.ring.clear();
      if (!trace(car, cast, f) || f.sunk < 0.9 || f.area < 0.95 * (keep[i].area + keep[j].area)) continue;
      f.joined = std::max({strip, keep[i].joined, keep[j].joined});
      keep[i] = std::move(f);
      keep.erase(keep.begin() + j);
      j = i;
    }
  // One at each side; a screen and a rear window by themselves.
  const auto mirrored = [&](const Found& a, const Found& b) {
    const Vec3 d{a.c[0] - b.c[0], a.c[1] + b.c[1], a.c[2] - b.c[2]};
    return a.n[1] * b.n[1] < 0 && std::sqrt(dot(d, d)) < 2.5 && std::min(a.area, b.area) > 0.7 * std::max(a.area, b.area);
  };
  for (Found& a : keep)
    for (const Found& b : keep)
      if (&a != &b && a.kind == 's' && b.kind == 's' && mirrored(a, b)) a.partner = true;
  for (Found& a : keep)
    if (a.why.empty() && a.kind == 's' && !a.partner) a.why = "It was found on one side of the car only.";
  // A car has windows all round. One kind alone is more likely something else.
  int kinds = 0;
  for (const char k : {'s', 'f', 'b'}) kinds += std::any_of(keep.begin(), keep.end(), [&](const Found& f) { return f.kind == k && f.why.empty(); });
  if (kinds < 2)
    for (Found& a : keep)
      if (a.why.empty()) a.why = "No other windows were found to go with it.";
  // Doubtful ones are told where nothing better was found.
  std::vector<Found> out;
  for (Found& f : keep) {
    if (!f.why.empty()) {
      const bool better = std::any_of(keep.begin(), keep.end(), [&](const Found& k) { return k.kind == f.kind && k.why.empty() && k.c[1] * f.c[1] >= (f.kind == 's' ? 0 : -kInf); });
      if (better && !(f.kind == 's' && f.open)) continue;
      if (f.within < 0.5 || (f.kind != 's' && !f.open && f.area < 150) || (f.kind == 's' && !f.open && (!f.partner || f.area < 40))) continue;
    }
    out.push_back(std::move(f));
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
  double strip = 0, edge = NAN;
  nlohmann::json rough;
  Low low;
  std::vector<Found> windows;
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

}  // namespace

MasterOpenings masterOpenings(const Mesh& given, const nlohmann::json& params) {
  MasterOpenings out;
  if (given.idx.empty()) return out;
  // Wheels are looked past: they hide the arches and stand below the lower edge.
  Mesh bare;
  out.wheels = wheelsOf(given);
  if (std::find(out.wheels.begin(), out.wheels.end(), 1) != out.wheels.end()) {
    std::vector<uint32_t> to(given.pos.size() / 3, UINT32_MAX);
    for (size_t i = 0; i < given.idx.size(); ++i) {
      if (out.wheels[i / 3]) continue;
      const uint32_t v = given.idx[i];
      if (to[v] == UINT32_MAX) {
        to[v] = uint32_t(bare.pos.size() / 3);
        for (int k = 0; k < 3; ++k) bare.pos.push_back(given.pos[size_t(v) * 3 + k]);
      }
      bare.idx.push_back(to[v]);
    }
    out.notes.push_back("The model has wheels of its own. The arches and the lower edge were found as if they were off.");
  } else {
    out.wheels.clear();
  }
  const Mesh& mesh = bare.idx.empty() ? given : bare;
  Car car = carOf(mesh);
  // (the pictures below grow with its width and height beside its length: a part lying the wrong way would fill the memory)
  if (car.W > 3.5 * car.L || car.H > 3.5 * car.L) throw StepError("This body is much wider or higher than it is long, so it is no whole car with its nose to the front. Turn it first, or use another Hollow.");
  const double small = 1 / car.k;  // a length back in the model's size
  const auto flag = [&](const char* key) { return !params.is_object() || !params.contains(key) || !params[key].is_boolean() || params[key].get<bool>(); };
  // (Not from the wall: the windows keep their ids whatever the wall is.)
  const double strip = params.is_object() && params.contains("strip") && params["strip"].is_number() ? params["strip"].get<double>() * car.k : 0.9;
  const bool log = params.is_object() && params.value("log", false);
  nlohmann::json told = nlohmann::json::array();

  const uint64_t key = keyOf(mesh);
  Seen now;
  {
    const std::lock_guard<std::mutex> hold(seenLock);
    if (!log && seen.key == key && seen.strip == strip) now = seen;
  }
  const bool known = now.key == key;
  std::unique_ptr<RayCaster> rays;
  const auto cast = [&]() -> const RayCaster& {
    if (!rays) rays = std::make_unique<RayCaster>(car.mesh.pos, car.mesh.idx);
    return *rays;
  };
  if (!known) car.roof = roofOf(car, cast());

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

  if (!known || now.edge != edge) {
    const RayCaster& c = cast();
    now.pairs.assign(rough.size(), Pair());
    tbb::parallel_for(size_t(0), rough.size() + (known ? 0 : 1), [&](size_t i) {
      if (i == rough.size()) now.windows = findAll(car, c, strip, log ? &told : nullptr);
      else now.pairs[i] = archPair(car, c, rough[i]["x"], rough[i]["width"], rough[i]["top"], edge);
    });
    now.key = key, now.strip = strip, now.edge = edge;
    const std::lock_guard<std::mutex> hold(seenLock);
    seen = now;
  }
  const std::vector<Pair>& pairs = now.pairs;
  std::vector<Found> windows = now.windows;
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
  std::stable_sort(windows.begin(), windows.end(), [](const Found& a, const Found& b) {
    const auto rank = [](const Found& f) { return f.kind == 'f' ? 0 : f.kind == 'b' ? 1 : f.c[1] < 0 ? 2 : 3; };
    return rank(a) != rank(b) ? rank(a) < rank(b) : a.c[0] < b.c[0];
  });
  // The windows of both sides are counted together, so side2- is the one across from side2+.
  std::vector<int> number(windows.size(), 0);
  {
    std::vector<size_t> sides;
    for (size_t i = 0; i < windows.size(); ++i)
      if (windows[i].kind == 's') sides.push_back(i);
    std::stable_sort(sides.begin(), sides.end(), [&](size_t a, size_t b) { return windows[a].c[0] < windows[b].c[0]; });
    int no = 0;
    for (size_t k = 0; k < sides.size(); ++k) {
      const Found& f = windows[sides[k]];
      if (number[sides[k]]) continue;
      number[sides[k]] = ++no;
      for (size_t e = k + 1; e < sides.size(); ++e) {
        const Found& h = windows[sides[e]];
        if (number[sides[e]] || h.c[1] * f.c[1] > 0 || std::fabs(h.c[0] - f.c[0]) > 4 || std::fabs(h.c[2] - f.c[2]) > 4) continue;
        number[sides[e]] = no;
        break;
      }
    }
  }
  std::unordered_map<std::string, int> count;
  for (size_t at = 0; at < windows.size(); ++at) {
    const Found& f = windows[at];
    MasterWindow w;
    const std::string base = f.kind == 'f' ? "screen" : f.kind == 'b' ? "rear" : "side", tail = f.kind == 's' ? (f.c[1] < 0 ? "-" : "+") : "";
    const int no = f.kind == 's' ? number[at] : ++count[base];
    w.id = base + (f.kind == 's' || no > 1 ? std::to_string(no) : "") + tail;
    w.name = f.kind == 'f' ? "Windscreen" : f.kind == 'b' ? "Rear window" : "Side window " + std::to_string(no) + (f.c[1] < 0 ? ", left" : ", right");
    w.side = f.kind == 'f' ? "front" : f.kind == 'b' ? "back" : f.c[1] < 0 ? "left" : "right";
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
  for (size_t i = 0; i < windows.size(); ++i)
    if (windows[i].joined > 0.3) {
      char wide[16];
      std::snprintf(wide, sizeof wide, "%.1f", windows[i].joined * (car.k > 20 || car.k < 0.05 ? 1 : small));
      out.notes.push_back(out.windows[i].name + ": the strip across it is " + wide + " mm wide, too slim to stand by itself, so it goes with the glass.");
    }
  if (windows.empty()) out.notes.push_back("No windows were found.");
  if (log) out.log = std::move(told);
  return out;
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
  q.value = {{"windows", windows}, {"arches", arches}, {"edge", {{"z", o.edge.z}, {"given", o.edge.given}, {"lowest", o.edge.lowest}, {"own", o.edge.own}, {"hanging", hanging}}}, {"notes", o.notes}};
  if (!o.log.is_null()) q.value["log"] = o.log;
  return q;
}

}  // namespace anvil
