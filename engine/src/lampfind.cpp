// Lamps: found at the nose and the tail by their edges (Anvil 2.2).
//
// The two ends of the car are looked at with rays from a few sides, as depth
// pictures, each together with its mirror image from the other side of the car.
// In a picture:
//   the bend of the skin is measured at every spot (creases, grooves, steps);
//   the two sides are laid on each other, so a scar or a facet of one side
//     counts for half, and a lamp's edge, which is on both, stands out;
//   patches shut in by bends, at several strengths, and the car's own hollows
//     and holes are the candidates.
// A candidate is judged on its ring: how much of it is a true bend or step, on
// each side by itself. Only then on its size, its place and its form.
// A car that stands a little askew is looked at as if it stood straight.
#include "lampfind.h"

#include <algorithm>
#include <cmath>
#include <cstdint>
#include <cstring>
#include <limits>
#include <mutex>
#include <string>
#include <utility>

#include <tbb/blocked_range.h>

#include "flatgrid.h"
#include "windowglass.h"
#include "stopjob.h"

#undef near
#undef far

namespace anvil {
namespace {

using V2 = std::array<double, 2>;
using Mask = std::vector<uint8_t>;
constexpr double kInf = std::numeric_limits<double>::infinity();
constexpr double kPi = 3.141592653589793;
constexpr float kMiss = 1e6f;
constexpr double kPixel = 0.1;   // of the pictures (mm, on a car of 128 mm, as all lengths here)
constexpr int kArm = 2;          // the bend is measured over this many pixels each way
constexpr double kGrow = 1;      // a patch ends this many pixels short of the bend round it
constexpr float kBend = 0.3f;    // a true crease or step: this much bend (about 17 degrees)

double dot(const Vec3& a, const Vec3& b) { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; }
Vec3 cross(const Vec3& a, const Vec3& b) { return {a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]}; }
Vec3 unit(const Vec3& a) {
  const double l = std::sqrt(dot(a, a));
  return l > 0 ? Vec3{a[0] / l, a[1] / l, a[2] / l} : Vec3{0, 0, 0};
}
Vec3 along(const Vec3& a, const Vec3& d, double t) { return {a[0] + d[0] * t, a[1] + d[1] * t, a[2] + d[2] * t}; }
Vec3 over(const Vec3& a) { return {a[0], -a[1], a[2]}; }
double part(std::vector<double> v, double p) {
  if (v.empty()) return NAN;
  const size_t k = std::min(v.size() - 1, size_t(p * v.size()));
  std::nth_element(v.begin(), v.begin() + k, v.end());
  return v[k];
}

/** Few numbers, put in one by one, and the middle one of them: part(..., 0.5) without a place in the memory of its own. */
template <int Most>
struct Few {
  std::array<double, Most> v;
  int n = 0;
  void add(double x) { v[n++] = x; }
  double middle() {
    const int k = std::min(n - 1, int(0.5 * n));
    std::nth_element(v.begin(), v.begin() + k, v.begin() + n);
    return v[k];
  }
};

// ---------------------------------------------------------------- how the car stands

/** How far the car is turned and off its middle. Everything here is done as if it stood straight, and told as it stands. */
struct Stand {
  double turn = 0, x = 0, y = 0;
  Vec3 way(const Vec3& n, double to = -1) const {
    const double c = std::cos(turn), s = to * std::sin(turn);
    return {c * n[0] + s * n[1], c * n[1] - s * n[0], n[2]};
  }
  Vec3 back(const Vec3& p) const { return way({p[0] + x, p[1] + y, p[2]}); }
};
// The turn at which the left side, seen from above, is the right one's mirror image. L: the length it then has.
Stand standOf(const Mesh& mesh, const PictureCaster& cast, const LampCar& car, double& L) {
  constexpr double g = 0.25;
  const double X = car.L / 2 + 1, Y = 1.15 * car.half + 3;
  const int nx = int(2 * X / g) + 1, ny = int(2 * Y / g) + 1;
  std::vector<float> top(size_t(nx) * ny, 0.f);
  cast.shoot(
      nx, ny, {-X, -Y, car.H + 5}, {g, 0, 0}, {0, g, 0}, {0, 0, -1}, [&](int i, int j) { return Vec3{i * g - X, j * g - Y, car.H + 5}; },
      [&](int i, int j, const RayCaster::Hit& h) {
        if (std::isfinite(h.t)) top[size_t(j) * nx + i] = float(car.H + 5 - h.t);
      });
  const auto at = [&](const Vec3& p) {
    const double a = (p[0] + X) / g, b = (p[1] + Y) / g;
    const int i = int(std::floor(a)), j = int(std::floor(b));
    if (i < 0 || j < 0 || i + 1 >= nx || j + 1 >= ny) return 0.0;
    const float* f = &top[size_t(j) * nx + i];
    return (1 - (b - j)) * ((1 - (a - i)) * f[0] + (a - i) * f[1]) + (b - j) * ((1 - (a - i)) * f[nx] + (a - i) * f[nx + 1]);
  };
  // (what is on one side only, an aerial or a filler cap, counts no more than a millimetre)
  const auto off = [&](double turn, double y, double step) {
    const Stand s{turn, 0, y};
    double sum = 0;
    int n = 0;
    for (double b = step / 2; b < 1.05 * car.half; b += step)
      for (double a = -X; a < X; a += 2 * step) sum += std::min(1.0, std::fabs(at(s.back({a, b, 0})) - at(s.back({a, -b, 0})))), ++n;
    return n ? sum / n : 0;
  };
  Stand s;
  double least = kInf;
  constexpr double one = kPi / 180;
  for (double t = -5; t <= 5; t += 0.5)
    for (double y = -2; y <= 2; y += 0.4)
      if (const double c = off(t * one, y, 1) + 1e-4 * std::fabs(t); c < least) least = c, s.turn = t * one, s.y = y;
  least = off(s.turn, s.y, 0.4);
  for (double t = 0.25 * one, y = 0.2; t > 0.02 * one;) {
    Stand to = s;
    for (int a = -1; a <= 1; ++a)
      for (int b = -1; b <= 1; ++b)
        if (const double c = off(s.turn + a * t, s.y + b * y, 0.4); c < least) least = c, to.turn = s.turn + a * t, to.y = s.y + b * y;
    if (to.turn == s.turn && to.y == s.y) t /= 2, y /= 2;
    s = to;
  }
  // (as good as straight, or no more even than it was: as it stands)
  if ((std::fabs(s.turn) < 0.1 * one && std::fabs(s.y) < 0.1) || least > 0.97 * off(0, 0, 0.4)) s = {};
  if (std::fabs(s.turn) < 0.1 * one) s.turn = 0;
  L = car.L;
  if (s.turn != 0) {
    double x0 = kInf, x1 = -kInf;
    for (size_t i = 0; i + 2 < mesh.pos.size(); i += 3) {
      const double x = s.way({mesh.pos[i], mesh.pos[i + 1], 0}, 1)[0];
      x0 = std::min(x0, x), x1 = std::max(x1, x);
    }
    s.x = (x0 + x1) / 2, L = x1 - x0;
  }
  return s;
}

// ---------------------------------------------------------------- pictures

struct Picture {
  Vec3 o{}, u{}, v{}, d{};
  int nx = 0, ny = 0;
  std::vector<float> z;     // the depth; kMiss: nothing there
  std::vector<float> bend;  // 0 .. 1.5
  size_t at(int i, int j) const { return size_t(j) * nx + i; }
  bool has(int i, int j) const { return i >= 0 && j >= 0 && i < nx && j < ny; }
  Vec3 point(double x, double y, double depth) const { return along(along(along(o, u, x * kPixel), v, y * kPixel), d, depth); }
};

// The part of the car past `deep` (along x, towards the end looked at) seen along d.
void shoot(const PictureCaster& cast, const Stand& stand, Picture& p, double deep, double end) {
  p.z.assign(size_t(p.nx) * p.ny, kMiss);
  std::vector<float> square(p.z.size(), 1.f);
  const Vec3 d = stand.way(p.d);
  const auto step = [&](const Vec3& a) { const Vec3 w = stand.way(a); return Vec3{w[0] * kPixel, w[1] * kPixel, w[2] * kPixel}; };
  cast.shoot(
      p.nx, p.ny, stand.back(p.point(0, 0, 0)), step(p.u), step(p.v), d, [&](int i, int j) { return stand.back(p.point(i, j, 0)); },
      [&](int i, int j, const RayCaster::Hit& h) {
        if (!std::isfinite(h.t) || end * (p.point(i, j, 0)[0] + p.d[0] * h.t) < deep) return;
        p.z[p.at(i, j)] = float(h.t);
        if (cast.has(h.face)) square[p.at(i, j)] = float(std::fabs(dot(cast.facing(h.face), d)));
      });
  // How far the skin is off the line through its neighbours, square to it, over the length of that line's half.
  p.bend.assign(p.z.size(), 0.f);
  parallelFor(tbb::blocked_range<int>(0, p.ny, 8), [&](const tbb::blocked_range<int>& r) {
    const int way[4][2] = {{kArm, 0}, {0, kArm}, {1, 1}, {1, -1}};
    const double slant = std::hypot(1, 1);
    for (int j = std::max(r.begin(), kArm); j < std::min(r.end(), p.ny - kArm); ++j)
      for (int i = kArm; i < p.nx - kArm; ++i) {
        const size_t c = p.at(i, j);
        float most = 0;
        for (const auto& w : way) {
          const size_t a = p.at(i - w[0], j - w[1]), b = p.at(i + w[0], j + w[1]);
          const int gone = (p.z[a] >= kMiss) + (p.z[b] >= kMiss) + (p.z[c] >= kMiss);
          if (gone) {
            if (gone < 3) most = 1.5f;
            continue;
          }
          const double run = 2 * kPixel * (w[0] && w[1] ? slant : kArm), dz = double(p.z[b]) - p.z[a];
          const double off = std::fabs(double(p.z[a]) + p.z[b] - 2.0 * p.z[c]);
          const double sq = std::max(0.25, (square[a] + square[b]) / 2.0);
          most = std::max(most, float(std::min(1.5, 2 * off * sq / std::sqrt(run * run + dz * dz))));
        }
        p.bend[c] = most;
      }
  });
}

// To the nearest marked pixel, in pixels (round, so that a round lamp stays round); the least or the most within some pixels, a square.
using flatgrid::distanceTo;
using flatgrid::within;

// ---------------------------------------------------------------- patches

struct Patch {
  std::vector<V2> ring;  // in pixels, the patch on its left
  double area = 0;       // mm2
};

using Labels = flatgrid::Together;
Labels labelsOf(const Mask& ok, int nx, int ny) { return flatgrid::togetherOf(ok, nx, ny); }

double areaOf(const std::vector<V2>& l) {
  double a = 0;
  for (size_t i = 0; i < l.size(); ++i) { const V2 &p = l[i], &q = l[(i + 1) % l.size()]; a += (p[0] * q[1] - q[0] * p[1]) / 2; }
  return a;
}
std::vector<V2> evenly(const std::vector<V2>& l, double step) {
  const size_t n = l.size();
  std::vector<double> s(n + 1, 0);
  for (size_t i = 0; i < n; ++i) s[i + 1] = s[i] + std::hypot(l[(i + 1) % n][0] - l[i][0], l[(i + 1) % n][1] - l[i][1]);
  const int c = std::max(12, int(std::lround(s[n] / step)));
  std::vector<V2> o;
  size_t i = 0;
  for (int k = 0; k < c; ++k) {
    const double w = s[n] * k / c;
    while (i + 1 < n && s[i + 1] < w) ++i;
    const double t = s[i + 1] > s[i] ? std::clamp((w - s[i]) / (s[i + 1] - s[i]), 0.0, 1.0) : 0;
    const V2 &a = l[i], &b = l[(i + 1) % n];
    o.push_back({a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])});
  }
  return o;
}
std::vector<V2> hullOf(std::vector<V2> q) {
  std::sort(q.begin(), q.end());
  q.erase(std::unique(q.begin(), q.end()), q.end());
  if (q.size() < 3) return q;
  std::vector<V2> h(2 * q.size());
  size_t k = 0;
  const auto turn = [](const V2& o, const V2& a, const V2& b) { return (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]); };
  for (size_t i = 0; i < q.size(); ++i) {
    while (k >= 2 && turn(h[k - 2], h[k - 1], q[i]) <= 0) --k;
    h[k++] = q[i];
  }
  for (size_t i = q.size() - 1, t = k + 1; i-- > 0;) {
    while (k >= t && turn(h[k - 2], h[k - 1], q[i]) <= 0) --k;
    h[k++] = q[i];
  }
  h.resize(k - 1);
  return h;
}
// The outer edge of one patch, evened out. in: whether (i, j) belongs to it.
template <class In>
std::vector<V2> ringOf(const In& in, int i0, int j0, size_t most) {
  // (i0, j0): its first pixel in the lowest row. Along the pixels' edges, the patch on the left.
  std::vector<V2> l;
  int x = i0, y = j0, dx = 1, dy = 0;
  do {
    l.push_back({x + dx * 0.5 - 0.5, y + dy * 0.5 - 0.5});
    x += dx, y += dy;
    const int lx = x + (dx - dy - 1) / 2, ly = y + (dy + dx - 1) / 2, rx = x + (dx + dy - 1) / 2, ry = y + (dy - dx - 1) / 2;
    if (!in(lx, ly)) { const int t = dx; dx = -dy, dy = t; }
    else if (in(rx, ry)) { const int t = dx; dx = dy, dy = -t; }
  } while ((x != i0 || y != j0 || dx != 1 || dy != 0) && l.size() < most);
  // The stairs of the pixels evened out.
  const int n = int(l.size()), w = 4;
  if (n < 24) return {};
  std::vector<V2> o(n);
  double k[w + 1], all = 0;
  for (int q = 0; q <= w; ++q) k[q] = std::exp(-q * q / 6.0), all += (q ? 2 : 1) * k[q];
  for (int i = 0; i < n; ++i)
    for (int q = -w; q <= w; ++q)
      for (int e = 0; e < 2; ++e) o[i][e] += k[std::abs(q)] / all * l[(i + q + n) % n][e];
  return o;
}

struct Size {
  double least, most;    // mm2 in the picture
};

// Patches of `ok`, each grown by `grow` pixels, that lie wholly in the picture.
void patchesOf(const Mask& ok, int nx, int ny, double grow, const Size& size, std::vector<Patch>& out) {
  const Labels l = labelsOf(ok, nx, ny);
  const int pad = int(std::ceil(grow)) + 2;
  for (size_t id = 0; id < l.box.size(); ++id) {
    const auto& b = l.box[id];
    const double pp = kPixel * kPixel;
    if (b.n * pp < 0.1 * size.least || b.n * pp > size.most) continue;
    if (b.i0 - pad < 0 || b.j0 - pad < 0 || b.i1 + pad >= nx || b.j1 + pad >= ny) continue;
    if ((b.i1 - b.i0 + 2 * grow) * (b.j1 - b.j0 + 2 * grow) * pp < size.least) continue;
    const int w = b.i1 - b.i0 + 1 + 2 * pad, h = b.j1 - b.j0 + 1 + 2 * pad, ox = b.i0 - pad, oy = b.j0 - pad;
    Mask m(size_t(w) * h);
    for (int j = b.j0; j <= b.j1; ++j)
      for (int i = b.i0; i <= b.i1; ++i) m[size_t(j - oy) * w + i - ox] = l.of[size_t(j) * nx + i] == int(id);
    if (grow > 0) {
      const auto d = distanceTo(m, w, h);
      for (size_t k = 0; k < m.size(); ++k) m[k] = d[k] <= grow;
    }
    int si = -1, sj = -1;
    for (size_t k = 0; k < m.size() && si < 0; ++k)
      if (m[k]) si = int(k % w), sj = int(k / w);
    // (a patch may hang together by its corners only after it has grown: the outline goes round all of it)
    Patch p;
    p.ring = ringOf([&](int i, int j) { return i >= 0 && j >= 0 && i < w && j < h && m[size_t(j) * w + i]; }, si, sj, m.size() * 4);
    if (p.ring.empty()) continue;
    for (V2& q : p.ring) q[0] += ox, q[1] += oy;
    p.area = areaOf(p.ring) * pp;
    if (p.area < size.least || p.area > size.most) continue;
    p.ring = evenly(p.ring, 1.5);
    out.push_back(std::move(p));
  }
}

// A narrow nick in a ring, deeper than wide, where a scar beside the edge ran into it: straight across.
void bridge(std::vector<V2>& ring) {
  const int n = int(ring.size()), most = std::min(n / 4, 30);
  constexpr double mouth = 1.6 / kPixel;
  const auto crosses = [](const std::vector<V2>& l) {
    const auto side = [](const V2& a, const V2& b, const V2& c) { return (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]) > 0; };
    for (size_t i = 0; i + 1 < l.size(); ++i)
      for (size_t k = i + 2; k + 1 < l.size(); ++k)
        if (side(l[i], l[i + 1], l[k]) != side(l[i], l[i + 1], l[k + 1]) && side(l[k], l[k + 1], l[i]) != side(l[k], l[k + 1], l[i + 1])) return true;
    return false;
  };
  std::vector<double> way_(size_t(most) + 1, 0);
  std::vector<V2> cut;
  for (int i = 0; i < n; ++i) {
    // (how far it is along the ring to each of the next ones)
    const auto at = [&](int q) -> const V2& { return ring[size_t(i + q < n ? i + q : i + q - n)]; };
    int told = 0;
    for (int k = most; k > 3; --k) {
      const V2 a = ring[i], b = at(k);
      const double x = b[0] - a[0], y = b[1] - a[1];
      if (x * x + y * y > 1.0001 * mouth * mouth) continue;
      const double w = std::hypot(x, y);
      if (w > mouth) continue;
      for (; told < most; ++told) way_[told + 1] = way_[told] + std::hypot(at(told + 1)[0] - at(told)[0], at(told + 1)[1] - at(told)[1]);
      const double way = way_[k];
      if (way < 1.6 * w + 0.4 / kPixel) continue;
      cut.clear();
      for (int q = 0; q <= k; ++q) cut.push_back(at(q));
      // (the patch lies on its left: a bay in it runs the other way round, the end of a slim lamp does not; one that crosses itself is a scar too)
      if (areaOf(cut) > 0 && !crosses(cut)) continue;
      for (int q = 1; q < k; ++q) ring[(i + q) % n] = {a[0] + (b[0] - a[0]) * q / k, a[1] + (b[1] - a[1]) * q / k};
      break;
    }
  }
}

void snap(std::vector<V2>& ring, const std::vector<float>& bend, int nx, int ny, bool hollow) {
  const int n = int(ring.size());
  const auto at = [&](double x, double y) {
    const int i = int(std::floor(x)), j = int(std::floor(y));
    if (i < 0 || j < 0 || i + 1 >= nx || j + 1 >= ny) return 0.0;
    const double a = x - i, b = y - j;
    const float* f = &bend[size_t(j) * nx + i];
    return (1 - b) * ((1 - a) * f[0] + a * f[1]) + b * ((1 - a) * f[nx] + a * f[nx + 1]);
  };
  std::vector<V2> way(n);
  std::vector<double> off(n, NAN);
  const int from = -2, to = hollow ? 5 : 7;  // half pixels
  std::vector<double> v;
  for (int k = 0; k < n; ++k) {
    const V2 &p = ring[(k + n - 2) % n], &q = ring[(k + 2) % n];
    const double l = std::max(1e-9, std::hypot(q[0] - p[0], q[1] - p[1]));
    way[k] = {(q[1] - p[1]) / l, -(q[0] - p[0]) / l};
    v.clear();
    for (int s = from; s <= to; ++s) v.push_back(at(ring[k][0] + way[k][0] * s / 2, ring[k][1] + way[k][1] * s / 2));
    const double most = *std::max_element(v.begin(), v.end());
    if (most < kBend / 2) continue;
    size_t best = std::max_element(v.begin(), v.end()) - v.begin();
    if (!hollow)
      for (size_t s = 1; s + 1 < v.size(); ++s)
        if (v[s] >= 0.6 * most && v[s] >= v[s - 1] && v[s] > v[s + 1]) { best = s; break; }
    off[k] = (from + double(best)) / 2;
  }
  std::vector<double> calm(n);
  for (int k = 0; k < n; ++k) {
    Few<7> s;
    for (int q = -3; q <= 3; ++q)
      if (const double x = off[(k + q + 3 * n) % n]; std::isfinite(x)) s.add(x);
    calm[k] = s.n ? s.middle() : 0;
  }
  const std::vector<V2> was(ring);
  for (int k = 0; k < n; ++k) {
    double o = 0;
    for (int q = -2; q <= 2; ++q) o += calm[(k + q + 2 * n) % n] / 5;
    ring[k] = {was[k][0] + way[k][0] * o, was[k][1] + way[k][1] * o};
  }
}

// The ring of one side onto the bend of that very side, where it runs a little elsewhere there.
void settle(std::vector<V2>& ring, const std::vector<float>& bend, int nx, int ny) {
  const int n = int(ring.size()), reach = 6;  // half pixels
  const auto at = [&](double x, double y) {
    const int i = int(std::floor(x)), j = int(std::floor(y));
    if (i < 0 || j < 0 || i + 1 >= nx || j + 1 >= ny) return 0.0;
    const double a = x - i, b = y - j;
    const float* f = &bend[size_t(j) * nx + i];
    return std::min(1.0, (1 - b) * ((1 - a) * f[0] + a * f[1]) + b * ((1 - a) * f[nx] + a * f[nx + 1]));
  };
  std::vector<V2> way(n);
  std::vector<double> off(n, NAN);
  for (int k = 0; k < n; ++k) {
    const V2 &p = ring[(k + n - 2) % n], &q = ring[(k + 2) % n];
    const double l = std::max(1e-9, std::hypot(q[0] - p[0], q[1] - p[1]));
    way[k] = {(q[1] - p[1]) / l, -(q[0] - p[0]) / l};
    double most = 0;
    for (int s = -reach; s <= reach; ++s) {
      const double v = at(ring[k][0] + way[k][0] * s / 2, ring[k][1] + way[k][1] * s / 2), worth = v - 0.07 * std::abs(s);
      if (v >= kBend && worth > most) most = worth, off[k] = s / 2.0;
    }
  }
  std::vector<double> calm(n);
  for (int k = 0; k < n; ++k) {
    Few<7> s;
    for (int q = -3; q <= 3; ++q)
      if (const double x = off[(k + q + 3 * n) % n]; std::isfinite(x)) s.add(x);
    calm[k] = s.n ? s.middle() : 0;
  }
  for (int k = 0; k < n; ++k) {
    double o = 0;
    for (int q = -2; q <= 2; ++q) o += calm[(k + q + 2 * n) % n] / 5;
    ring[k] = {ring[k][0] + way[k][0] * o, ring[k][1] + way[k][1] * o};
  }
  bridge(ring);
}

/** How far the bends round the ring lie elsewhere on the one side than on the other (mm): each run of the ring slid square to itself
 *  until they fit. Most of it: a tenth may be off. r, l: the ring where it lies on each side. */
double unlike(const std::vector<V2>& r, const std::vector<V2>& l, const std::vector<float>& right, const std::vector<float>& left, int nx, int ny) {
  constexpr int reach = 10, all = 2 * reach + 1;  // half pixels
  const int n = int(r.size()), run = std::max(2, n / 24);
  std::vector<std::array<double, 2 * all>> a(n), b(n);  // (the second twice as far)
  const auto at = [&](const std::vector<float>& f, double x, double y) {
    const int i = int(std::floor(x)), j = int(std::floor(y));
    if (i < 0 || j < 0 || i + 1 >= nx || j + 1 >= ny) return 0.0;
    const double p = x - i, q = y - j;
    const float* g = &f[size_t(j) * nx + i];
    return std::min(1.0, (1 - q) * ((1 - p) * g[0] + p * g[1]) + q * ((1 - p) * g[nx] + p * g[nx + 1]));
  };
  for (int k = 0; k < n; ++k) {
    const V2 &p = r[(k + n - 2) % n], &q = r[(k + 2) % n];
    const double w = std::max(1e-9, std::hypot(q[0] - p[0], q[1] - p[1])), x = (q[1] - p[1]) / w, y = -(q[0] - p[0]) / w;
    for (int s = 0; s < all; ++s) a[k][s] = at(right, r[k][0] + x * (s - reach) / 2, r[k][1] + y * (s - reach) / 2);
    for (int s = 0; s < 2 * all - 1; ++s) b[k][s] = at(left, l[k][0] + x * (s - 2 * reach) / 2, l[k][1] + y * (s - 2 * reach) / 2);
  }
  std::vector<std::array<double, all>> one(n);
  for (int k = 0; k < n; ++k)
    for (int t = 0; t < all; ++t) {
      one[k][t] = 0;
      for (int s = 0; s < all; ++s) one[k][t] += std::fabs(a[k][s] - b[k][s + t]) / (all * (2 * run + 1));
    }
  std::vector<double> off;
  for (int k = 0; k < n; ++k) {
    std::array<double, all> miss{};
    for (int q = -run; q <= run; ++q)
      for (int t = 0; t < all; ++t) miss[t] += one[(k + q + n) % n][t];
    int best = reach;
    for (int t = 0; t < all; ++t)
      if (miss[t] + 0.003 * std::abs(t - reach) < miss[best] + 0.003 * std::abs(best - reach)) best = t;
    // (only when it then fits much better: a rough edge fits nowhere)
    off.push_back(miss[best] < 0.6 * miss[reach] ? std::abs(best - reach) * kPixel / 2 : 0);
  }
  return part(off, 0.9);
}

// ---------------------------------------------------------------- one view, both sides

struct View {
  bool front = true;
  double yaw = 0, pitch = 0;  // degrees
};

Vec3 lookOf(const View& v) {
  const double y = v.yaw * kPi / 180, p = v.pitch * kPi / 180;
  return {(v.front ? 1 : -1) * std::cos(y) * std::cos(p), -std::sin(y) * std::cos(p), -std::sin(p)};
}

/** An edge seen in one view, on the right side (+y) and mirrored on the left. */
struct Seen {
  int view = 0;
  char from = 0;            // what it was seen in: b both sides together, r, l, p a hollow
  double have[2] = {0, 0};  // the part of its ring that is a true bend, right and left
  double hard = 0;          // how strong the weakest fifth of its ring is, both sides together
  double alone[2] = {0, 0}; // the same, right and left
  double both = 0;          // the part that is one on both sides
  double full = 0;          // its area over its hull's
  double busy = 0;          // the part of its inside that is bent sharply
  double stands = 0;        // the part of its ring where the skin drops away behind it
  double sunk = 0;          // the part where the inside lies well below the skin round it
  double depth = 0;         // how far, in the middle
  double flush = 0;         // how far the inside is off the skin round it anywhere: a lamp let in with a groove round it lies level
  double down = 0;          // how far the ring itself lies below the skin of the car: the floor of a hole does, its rim does not
  double square = 1;        // how squarely it was seen
  double least = 1;         // the same against the view that looks at it straightest
  Vec3 look{1, 0, 0};       // the way it was looked at, on the right side
  double apart = 0;         // how far the two sides are from each other's mirror image
  double uneven = 0;        // how far their edges are from being alike, laid on each other
  double ends = 1;          // the part of its upright ends that is a true bend on both sides
  double x = 0, y = 0, z = 0, wide = 0, high = 0, off = 0, dent = 0;  // in its own plane: its longest side, the one across, how far from an ellipse, and its deepest dent
  double worth = 0;         // how much it is like a lamp, 0 .. 1
  WindowEdge edge[2];       // right, left (each on its own side)
  double good() const { return std::min(have[0], have[1]); }
};

bool lift(const Picture& p, const std::vector<V2>& ring, double sx, double sy, WindowEdge& e) {
  const size_t n = ring.size();
  std::vector<double> z(n, NAN), known;
  for (size_t k = 0; k < n; ++k) {
    const V2 &a = ring[(k + n - 2) % n], &b = ring[(k + 2) % n];
    double tx = b[0] - a[0], ty = b[1] - a[1];
    const double l = std::hypot(tx, ty);
    if (!(l > 0)) continue;
    tx /= l, ty /= l;
    // The edge itself, not what lies beyond it: at a step the nearer side, at a crease the crease.
    double nearest = kInf;
    for (double s = -1; s <= 1; s += 1) {
      const int i = int(std::lround(ring[k][0] + sx + ty * s)), j = int(std::lround(ring[k][1] + sy - tx * s));
      if (p.has(i, j) && p.z[p.at(i, j)] < kMiss) nearest = std::min(nearest, double(p.z[p.at(i, j)]));
    }
    if (nearest < kInf) z[k] = nearest, known.push_back(z[k]);
  }
  if (known.size() < n / 2) return false;
  constexpr int w = 5;
  const double all = part(known, 0.5);
  e.loop.resize(n);
  Vec3 c{0, 0, 0};
  for (size_t k = 0; k < n; ++k) {
    Few<2 * w + 1> s;
    for (int q = -w; q <= w; ++q)
      if (const double x = z[(k + 4 * n + q) % n]; std::isfinite(x)) s.add(x);
    e.loop[k] = p.point(ring[k][0] + sx, ring[k][1] + sy, s.n ? s.middle() : all);
    for (int q = 0; q < 3; ++q) c[q] += e.loop[k][q] / n;
  }
  Vec3 nn{0, 0, 0};
  for (size_t k = 0; k < n; ++k) {
    const Vec3 x = cross(along(e.loop[k], c, -1), along(e.loop[(k + 1) % n], c, -1));
    for (int q = 0; q < 3; ++q) nn[q] += x[q];
  }
  e.area = std::sqrt(dot(nn, nn)) / 2;
  nn = unit(nn);
  if (dot(nn, p.d) > 0) nn = {-nn[0], -nn[1], -nn[2]};
  e.normal = nn, e.centre = c, e.seed = c;
  e.off = e.span = 0;
  for (const Vec3& q : e.loop) {
    const Vec3 a = along(q, c, -1);
    const double h = dot(a, nn);
    e.off = std::max(e.off, std::fabs(h)), e.span = std::max(e.span, std::sqrt(std::max(0.0, dot(a, a) - h * h)));
  }
  return e.area > 0;
}

double toLine(const std::vector<V2>& l, const V2& p) {
  double best = kInf, bx = kInf, by = 0;
  for (size_t i = 0, j = l.size() - 1; i < l.size(); j = i++) {
    const double dx = l[i][0] - l[j][0], dy = l[i][1] - l[j][1], s = dx * dx + dy * dy;
    const double t = s > 0 ? std::clamp(((p[0] - l[j][0]) * dx + (p[1] - l[j][1]) * dy) / s, 0.0, 1.0) : 0;
    const double x = l[j][0] + t * dx - p[0], y = l[j][1] + t * dy - p[1];
    if (const double d = x * x + y * y; d < best) best = d, bx = x, by = y;
  }
  return std::hypot(bx, by);
}
/** How deep the deepest dent in a line is. */
double dentOf(const std::vector<V2>& l) {
  const std::vector<V2> h = hullOf(l);
  double most = 0;
  if (h.size() > 2)
    for (const V2& p : l) most = std::max(most, toLine(h, p));
  return most;
}

// The least box round it in its own plane, and how far it is from the ellipse in that.
void formOf(Seen& s, const WindowEdge& e) {
  const Vec3 u = unit(cross(std::fabs(e.normal[2]) < 0.9 ? Vec3{0, 0, 1} : Vec3{1, 0, 0}, e.normal)), v = cross(e.normal, u);
  std::vector<V2> q;
  for (const Vec3& p : e.loop) { const Vec3 d = along(p, e.centre, -1); q.push_back({dot(d, u), dot(d, v)}); }
  s.dent = dentOf(q);
  double least = kInf;
  for (int a = 0; a < 90; a += 3) {
    const double c = std::cos(a * kPi / 180), t = std::sin(a * kPi / 180);
    double x0 = kInf, x1 = -kInf, y0 = kInf, y1 = -kInf;
    for (const V2& p : q) {
      const double x = p[0] * c + p[1] * t, y = p[1] * c - p[0] * t;
      x0 = std::min(x0, x), x1 = std::max(x1, x), y0 = std::min(y0, y), y1 = std::max(y1, y);
    }
    const double w = x1 - x0, h = y1 - y0;
    if (w * h >= least) continue;
    least = w * h, s.wide = std::max(w, h), s.high = std::min(w, h), s.off = 0;
    for (const V2& p : q) {
      const double x = p[0] * c + p[1] * t - (x0 + x1) / 2, y = p[1] * c - p[0] * t - (y0 + y1) / 2;
      s.off = std::max(s.off, std::fabs(std::hypot(2 * x / w, 2 * y / h) - 1));
    }
  }
}

nlohmann::json toldSeen(const Seen& s, const std::vector<View>& views) {
  const auto r = [](double x) { return std::round(x * 100) / 100; };
  const WindowEdge& e = s.edge[0].loop.empty() ? s.edge[1] : s.edge[0];
  const View& v = views[s.view];
  nlohmann::json loop = nlohmann::json::array();
  for (const Vec3& p : e.loop) loop.push_back({r(p[0]), r(p[1]), r(p[2])});
  return {{"front", v.front}, {"yaw", v.yaw}, {"pitch", v.pitch}, {"from", std::string(1, s.from)}, {"have", {r(s.have[0]), r(s.have[1])}}, {"hard", r(s.hard)}, {"worth", r(s.worth)}, {"both", r(s.both)}, {"full", r(s.full)},
          {"busy", r(s.busy)}, {"stands", r(s.stands)}, {"sunk", r(s.sunk)}, {"depth", r(s.depth)}, {"flush", r(s.flush)}, {"dent", r(s.dent)}, {"down", r(s.down)}, {"square", r(s.square)}, {"apart", r(s.apart)}, {"uneven", r(s.uneven)}, {"ends", r(s.ends)}, {"wide", r(s.wide)}, {"high", r(s.high)}, {"off", r(s.off)}, {"area", r(e.area)},
          {"at", {r(e.centre[0]), r(e.centre[1]), r(e.centre[2])}}, {"n", {r(e.normal[0]), r(e.normal[1]), r(e.normal[2])}}, {"loop", loop}};
}

std::vector<Seen> lookFrom(const PictureCaster& cast, const LampCar& car, const Stand& stand, const View& v, int no) {
  std::vector<Seen> out;
  const double end = v.front ? -1 : 1, deep = 0.2 * car.L;
  Picture P[2];
  Picture& R = P[0];
  R.d = lookOf(v);
  R.u = unit(cross(R.d, {0, 0, 1})), R.v = cross(R.u, R.d);
  // The end of the car as a box: of a view from the side only this side of the car.
  double u0 = kInf, u1 = -kInf, v0 = kInf, v1 = -kInf, d0 = kInf;
  for (int k = 0; k < 8; ++k) {
    const Vec3 q{k & 1 ? end * deep : end * car.L / 2, (k & 2 ? 1.12 : v.yaw > 0 ? -0.1 : -1.12) * car.half, k & 4 ? 0.95 * car.H : 0};
    u0 = std::min(u0, dot(q, R.u)), u1 = std::max(u1, dot(q, R.u)), v0 = std::min(v0, dot(q, R.v)), v1 = std::max(v1, dot(q, R.v)), d0 = std::min(d0, dot(q, R.d));
  }
  R.o = along(along(along({0, 0, 0}, R.u, u0 - 1), R.v, v0 - 1), R.d, d0 - 0.2 * car.L);
  R.nx = int((u1 - u0 + 2) / kPixel) + 1, R.ny = int((v1 - v0 + 2) / kPixel) + 1;
  P[1] = R;
  P[1].o = over(R.o), P[1].u = over(R.u), P[1].v = over(R.v), P[1].d = over(R.d);
  parallelFor(0, 2, [&](int s) { shoot(cast, stand, P[s], deep, end); });
  const int nx = R.nx, ny = R.ny;
  const size_t N = size_t(nx) * ny;

  // The two laid on each other: the car may stand a little askew or off its middle.
  int rx = 0, ry = 0;
  {
    std::vector<std::array<int, 2>> spots;
    for (int j = 40; j < ny - 40; j += 2)
      for (int i = 40; i < nx - 40; i += 2)
        if (R.bend[R.at(i, j)] > kBend) spots.push_back({i, j});
    const std::vector<float> soft = within(P[1].bend, nx, ny, 2, false);
    const auto fit = [&](const std::vector<float>& f, int a, int b) {
      double s = 0;
      for (const auto& q : spots) s += std::min(1.f, f[P[1].at(q[0] + a, q[1] + b)]);
      return s - 1e-3 * spots.size() * std::hypot(a, b) / 40;
    };
    double best = -kInf;
    for (int b = -12; b <= 12; b += 3)
      for (int a = -30; a <= 30; a += 3)
        if (const double s = fit(soft, a, b); s > best) best = s, rx = a, ry = b;
    const int cx = rx, cz = ry;
    best = -kInf;
    for (int b = cz - 3; b <= cz + 3; ++b)
      for (int a = cx - 3; a <= cx + 3; ++a)
        if (const double s = fit(P[1].bend, a, b); s > best) best = s, rx = a, ry = b;
  }
  std::vector<float> bend[3] = {R.bend, std::vector<float>(N, 0.f), std::vector<float>(N, 0.f)};  // right, left (as the right one lies), both
  std::vector<float> depth[2] = {R.z, std::vector<float>(N, kMiss)};
  for (int j = 0; j < ny; ++j)
    for (int i = 0; i < nx; ++i) {
      const size_t k = R.at(i, j);
      if (P[1].has(i + rx, j + ry)) bend[1][k] = P[1].bend[P[1].at(i + rx, j + ry)], depth[1][k] = P[1].z[P[1].at(i + rx, j + ry)];
      bend[2][k] = (std::min(1.f, bend[0][k]) + std::min(1.f, bend[1][k])) / 2;
    }

  struct Raw { Patch p; char from; };
  constexpr int kLevels = 8;
  std::vector<std::vector<Patch>> raws(kLevels * 4 + 4);
  std::vector<char> from(raws.size());
  const Size size{2.5, 0.16 * car.half * car.H};
  parallelFor(0, kLevels, [&](int t) {
    const int map = t < 4 ? 2 : t % 2;
    const float limit = std::array<float, kLevels>{0.16f, 0.3f, 0.5f, 0.8f, 0.3f, 0.3f, 0.8f, 0.8f}[t];
    Mask bent(N);
    for (size_t k = 0; k < N; ++k) bent[k] = bend[map][k] >= limit;
    const auto room = distanceTo(bent, nx, ny);
    for (int q = 0; q < 4; ++q) {
      const double rad = std::array<double, 4>{0.5, 1.5, 3, 5.5}[q];
      Mask ok(N);
      for (size_t k = 0; k < N; ++k) ok[k] = room[k] > rad;
      patchesOf(ok, nx, ny, rad + kGrow, size, raws[t * 4 + q]);
      from[t * 4 + q] = "rlb"[map];
    }
  });
  // Hollows and holes: where the skin lies below a flat plate that is slid over the car.
  std::vector<float> lids[2];
  parallelFor(0, 4, [&](int t) {
    const std::vector<float>& z = depth[t / 2];
    const int r = t % 2 ? 65 : 25;
    auto lid = within(within(z, nx, ny, r, true), nx, ny, r, false);
    Mask low(N);
    for (size_t k = 0; k < N; ++k) low[k] = z[k] - lid[k] > 0.4;
    patchesOf(low, nx, ny, 0, size, raws[kLevels * 4 + t]);
    from[kLevels * 4 + t] = t / 2 ? 'q' : 'p';
    if (t % 2) lids[t / 2] = std::move(lid);
  });

  const std::vector<float> near[2] = {within(bend[0], nx, ny, 2, false), within(bend[1], nx, ny, 2, false)};
  std::vector<Raw> all;
  for (size_t t = 0; t < raws.size(); ++t)
    for (Patch& p : raws[t]) all.push_back({std::move(p), from[t]});
  // Each ring onto the very line of the bend: the first one outwards, of a hollow the sharpest near it.
  parallelFor(size_t(0), all.size(), [&](size_t k) {
    const char f = all[k].from;
    const bool hollow = f == 'p' || f == 'q';
    snap(all[k].p.ring, bend[f == 'b' ? 2 : f == 'l' || f == 'q' ? 1 : 0], nx, ny, hollow);
  });
  // Many are found at more than one strength: each is looked at once.
  {
    std::vector<size_t> by(all.size());
    for (size_t k = 0; k < by.size(); ++k) by[k] = k;
    const auto kind = [&](size_t k) { const char f = all[k].from; return f == 'b' ? 0 : f == 'l' || f == 'q' ? 1 : 2; };
    std::stable_sort(by.begin(), by.end(), [&](size_t a, size_t b) { return kind(a) != kind(b) ? kind(a) < kind(b) : all[a].p.ring < all[b].p.ring; });
    std::vector<uint8_t> again(all.size(), 0);
    for (size_t k = 1; k < by.size(); ++k) again[by[k]] = kind(by[k]) == kind(by[k - 1]) && all[by[k]].p.ring == all[by[k - 1]].p.ring;
    size_t n = 0;
    for (size_t k = 0; k < all.size(); ++k)
      if (!again[k]) { if (n != k) all[n] = std::move(all[k]); ++n; }
    all.resize(n);
  }
  std::vector<Seen> seen(all.size());
  std::vector<uint8_t> keep(all.size(), 0);
  parallelFor(size_t(0), all.size(), [&](size_t k) {
    const std::vector<V2>& ring = all[k].p.ring;
    const size_t n = ring.size();
    Seen& s = seen[k];
    s.view = no, s.from = all[k].from, s.look = R.d;
    s.full = areaOf(ring) / std::max(1e-9, areaOf(hullOf(ring)));
    if (s.full < 0.72) return;
    const auto at = [&](const std::vector<float>& f, double x, double y, float none) {
      const int i = int(std::lround(x)), j = int(std::lround(y));
      return i >= 0 && j >= 0 && i < nx && j < ny ? f[size_t(j) * nx + i] : none;
    };
    // (enough: how much of it there must be to be told; as soon as that cannot be any more, it is left)
    const auto have = [&](int side, int a, int b, double enough) {
      double c = 0;
      const double most = n - enough * n + 1;
      size_t k = 0;
      for (const V2& q : ring) {
        c += at(near[side], q[0] + a, q[1] + b, 0) >= kBend;
        if (double(++k) - c > most) return -1.0;
      }
      return c / n;
    };
    // The other side's own may lie a little elsewhere.
    const int base = s.from == 'l' || s.from == 'q' ? 1 : 0;
    int shift[2][2] = {{0, 0}, {0, 0}};
    s.have[base] = have(base, 0, 0, 0);
    if (s.have[base] < 0.6) return;
    double best = -1;
    for (int b = -6; b <= 6; ++b)
      for (int a = -8; a <= 8; ++a)
        if (const double h = have(1 - base, a, b, best + 0.004 * std::hypot(a, b)); h - 0.004 * std::hypot(a, b) > best) best = h - 0.004 * std::hypot(a, b), s.have[1 - base] = h, shift[1 - base][0] = a, shift[1 - base][1] = b;
    std::vector<double> hard, sink, level, down, own[2];
    double drop = 0, sunk = 0, both = 0;
    for (size_t i = 0; i < n; ++i) {
      const float a = at(near[0], ring[i][0] + shift[0][0], ring[i][1] + shift[0][1], 0), b = at(near[1], ring[i][0] + shift[1][0], ring[i][1] + shift[1][1], 0);
      hard.push_back((std::min(1.f, a) + std::min(1.f, b)) / 2), both += a >= kBend && b >= kBend;
      own[0].push_back(std::min(1.f, a)), own[1].push_back(std::min(1.f, b));
      const V2 &p = ring[(i + n - 2) % n], &q = ring[(i + 2) % n];
      const double l = std::max(1e-9, std::hypot(q[0] - p[0], q[1] - p[1])), ox = (q[1] - p[1]) / l, oy = -(q[0] - p[0]) / l;
      const double x = ring[i][0] + shift[base][0], y = ring[i][1] + shift[base][1];
      const double zo = std::min<double>(at(depth[base], x + 7 * ox, y + 7 * oy, kMiss), 1e4), zi = std::min<double>(at(depth[base], x - 6 * ox, y - 6 * oy, kMiss), 1e4);
      double top = kMiss;
      for (const double w : {0.0, 2.0}) top = std::min<double>(top, at(depth[base], x + w * ox, y + w * oy, kMiss));
      if (top < kMiss) down.push_back(top - at(lids[base], x, y, 0));
      drop += zo - zi > 1.5, sunk += zi - zo > 0.9, sink.push_back(zi - zo), level.push_back(std::fabs(zi - zo));
    }
    s.alone[0] = part(own[0], 0.2), s.alone[1] = part(own[1], 0.2);
    s.hard = part(hard, 0.2), s.both = both / n, s.stands = drop / n, s.sunk = sunk / n, s.depth = std::clamp(part(sink, 0.5), -99.0, 99.0), s.flush = std::min(99.0, part(level, 0.9));
    s.down = down.empty() ? 0 : std::clamp(part(down, 0.75), 0.0, 99.0);
    // Its inside, away from the ring.
    double x0 = kInf, x1 = -kInf, y0 = kInf, y1 = -kInf;
    for (const V2& q : ring) x0 = std::min(x0, q[0]), x1 = std::max(x1, q[0]), y0 = std::min(y0, q[1]), y1 = std::max(y1, q[1]);
    const double mx = (x0 + x1) / 2, my = (y0 + y1) / 2;
    int cells = 0, bent = 0;
    for (double y = y0; y <= y1; y += 2) {
      // (seen as if it was a fifth smaller)
      const flatgrid::Row row(ring, my + (y - my) * 1.25);
      for (double x = x0; x <= x1; x += 2)
        if (row.has(mx + (x - mx) * 1.25)) ++cells, bent += at(bend[base], x + shift[base][0], y + shift[base][1], 0) >= 0.45f;
    }
    s.busy = cells ? double(bent) / cells : 1;
    std::vector<V2> at_[2] = {ring, ring};
    {
      for (int side = 0; side < 2; ++side)
        for (V2& q : at_[side]) q[0] += shift[side][0], q[1] += shift[side][1];
      // (of a slim one the bends above and below are near its ends too: only what is bent beside the middle of an end counts)
      double lo = kInf, hi = -kInf;
      for (const V2& q : ring) lo = std::min(lo, q[1]), hi = std::max(hi, q[1]);
      int upright = 0, sharp = 0;
      for (size_t i = 0; i < n; ++i) {
        const V2 &p = ring[(i + n - 2) % n], &q = ring[(i + 2) % n];
        if (std::fabs(q[1] - p[1]) < 2 * std::fabs(q[0] - p[0]) || std::fabs(ring[i][1] - (lo + hi) / 2) > 0.25 * (hi - lo)) continue;
        float most[2] = {0, 0};
        for (int side = 0; side < 2; ++side)
          for (int w = -3; w <= 3; ++w) most[side] = std::max(most[side], at(bend[side], at_[side][i][0] + w, at_[side][i][1], 0));
        ++upright, sharp += std::min(most[0], most[1]) >= kBend;
      }
      if (upright) s.ends = double(sharp) / upright;
    }
    bool ok[2];
    const bool alike = s.good() > 0.6;
    for (int side = 0; side < 2; ++side) {
      std::vector<V2> own_ = at_[side];
      if (side != base || s.from == 'b') settle(own_, bend[side], nx, ny);
      ok[side] = s.have[side] >= 0.6 && lift(P[side], own_, side ? rx : 0, side ? ry : 0, s.edge[side]);
    }
    if (!ok[0]) s.edge[0].loop.clear();
    if (!ok[1]) s.edge[1].loop.clear();
    if (!ok[0] && !ok[1]) return;
    const int one = ok[base] ? base : 1 - base;
    s.square = std::fabs(dot(s.edge[one].normal, P[one].d));
    // (less what the whole of the one side is off the other: the car may stand askew)
    if (ok[0] && ok[1]) { const Vec3 d = along(along(along(over(s.edge[1].centre), s.edge[0].centre, -1), R.u, -rx * kPixel), R.v, -ry * kPixel); s.apart = std::sqrt(dot(d, d)); }
    // (seen from straight ahead both sides are in both pictures: the right one is at +y)
    const bool turned = s.edge[one].centre[1] * (one ? -1 : 1) < 0;
    if (turned) std::swap(s.edge[0], s.edge[1]), std::swap(s.have[0], s.have[1]), std::swap(s.alone[0], s.alone[1]);
    const WindowEdge& e = s.edge[turned ? 1 - one : one];
    formOf(s, e);
    // (in the middle of what both sides say)
    const Vec3 &c0 = (ok[0] && ok[1] ? s.edge[0] : e).centre, &c1 = (ok[0] && ok[1] ? s.edge[1] : e).centre;
    s.x = (c0[0] + c1[0]) / 2, s.y = (std::fabs(c0[1]) + std::fabs(c1[1])) / 2, s.z = (c0[2] + c1[2]) / 2;
    // The place: at this end, facing out of it.
    if (end * s.x < 0.28 * car.L || end * e.normal[0] < 0.25 || s.z > 0.92 * car.H || s.z < 0.05 * car.H) return;
    if (s.wide < 1.8 || s.high < 0.7) return;
    for (WindowEdge& q : s.edge) q.step = s.depth, q.opening = s.sunk > 0.7 && s.depth > 1.2;
    // (last, for it takes long, and most are none by now)
    if (alike) s.uneven = unlike(at_[0], at_[1], bend[0], bend[1], nx, ny);
    keep[k] = 1;
  });
  for (size_t k = 0; k < all.size(); ++k)
    if (keep[k]) out.push_back(std::move(seen[k]));
  return out;
}

// ---------------------------------------------------------------- which of them are lamps

const WindowEdge& edgeOf(const Seen& s) { return s.edge[0].loop.empty() ? s.edge[1] : s.edge[0]; }
bool holeOf(const Seen& s) { return s.sunk > 0.5 && s.depth > 0.9; }
double rise(double x, double from, double to) { return std::clamp((x - from) / (to - from), 0.0, 1.0); }

/** With a clean groove all round and level with the skin about it, seen straight. */
bool letIn(const Seen& s) { return s.both > 0.97 && s.hard > 0.85 && s.full > 0.93 && s.busy < 0.1 && s.stands < 0.05 && s.sunk < 0.05 && s.flush < 0.15 && s.uneven < 0.2 && s.square > 0.85; }

enum class Place { main, beside, low, clean };  // beside: next to a lamp like it; clean: low on the flat of the nose
// Its ring, its form and its place, each 0 .. 1. alone: only one side of the car shows it.
double worthOf(const Seen& s, const LampCar& car, Place place, bool alone) {
  const double z = s.z / car.H, y = s.y / car.half, area = edgeOf(s).area, nx = std::fabs(edgeOf(s).normal[0]), nz = edgeOf(s).normal[2];
  const bool hole = holeOf(s);
  const double have = alone ? std::max(s.have[0], s.have[1]) : s.both, hard = alone ? std::max(s.alone[0], s.alone[1]) : s.hard;
  // (a hole's edge may run out somewhere; a pane without all of its edge is just skin)
  const double ring = (hole ? rise(have, 0.65, 0.9) : rise(have, 0.85, 0.97)) * (0.4 + 0.6 * std::min(1.0, hard));
  const double form = rise(s.full, 0.86, 0.96) * (s.wide / std::max(0.1, s.high) < 6 ? 1 : 0.5) * std::max(0.0, 1 - 2 * s.busy) * std::max(0.0, 1 - (hole ? 1.2 : 2) * s.stands) * (hole ? 1 : 0.4 + 0.6 * rise(s.least, 0.7, 0.95)) * rise(s.square, 0.25, hole ? 0.5 : 0.7) *
                      // (a lamp fills the box round it as a disc does, or better: a corner left over between other things does not)
                      (0.2 + 0.8 * rise(area / std::max(0.1, s.wide * s.high), 0.6, 0.72)) * (1 - 0.8 * rise(s.apart, 0.8, 2.4));
  double at = 0, size = 0;
  if (place == Place::main || place == Place::beside) {
    // (beside another it may lie further in, but not across the middle)
    const double out = place == Place::main ? rise(y, 0.27, 0.5) : s.y > 0.5 * s.wide + 0.3 ? 1 : 0;
    at = rise(z, 0.24, 0.33) * (1 - rise(z, 0.62, 0.75)) * out * rise(nx, 0.3, 0.5) * (hole ? 1 : rise(-std::fabs(nz), -0.95, -0.75)) * (nz < -0.45 ? 0.3 : 1) * (y < 1.02 ? 1 : 0);
    size = rise(area, 3, 14) * (1 - rise(area, 90, 140)) * rise(s.high, 0.9, 1.6);
  } else if (place == Place::low) {
    // (a hole down there is an air intake)
    at = hole || s.sunk > 0.3 ? 0 : rise(z, 0.09, 0.13) * (1 - rise(z, 0.24, 0.3)) * rise(y, 0.45, 0.7) * rise(nx, 0.4, 0.6) * rise(-std::fabs(nz), -0.75, -0.5);
    size = rise(area, 3, 5) * (1 - rise(area, 22, 35)) * rise(s.high, 0.9, 1.3);
  } else if (place == Place::clean) {
    // (between the corners there are plates, trim and air intakes too: only level with the skin, with a groove all round)
    at = letIn(s) && nx > 0.8 && s.y > 0.5 * s.wide + 1 && y < 1 ? rise(z, 0.05, 0.09) * (1 - rise(z, 0.24, 0.3)) : 0;
    size = rise(area, 3, 5) * (1 - rise(area, 22, 35)) * rise(s.high, 0.9, 1.3);
  }
  return ring * form * at * size;
}

// How much of b lies in a, seen along a's facing (both as if on the right side). deep: down a hole, as b was seen.
double shared(const Seen& a, const Seen& b, bool deep = false, bool left = false) {
  // (of a hole the side on which they lie together: the one of them may be seen badly on the other)
  if (deep && !left && !a.edge[1].loop.empty() && !b.edge[1].loop.empty()) {
    const double l = shared(a, b, true, true);
    if (l > 0.8 || a.edge[0].loop.empty() || b.edge[0].loop.empty()) return l;
    Seen p = a, q = b;
    p.edge[1].loop.clear(), q.edge[1].loop.clear();
    return std::max(l, shared(p, q, true));
  }
  const WindowEdge &p = left ? a.edge[1] : edgeOf(a), &q = left ? b.edge[1] : edgeOf(b);
  const auto right = [&](const Seen& s, const Vec3& x) { return left || s.edge[0].loop.empty() ? over(x) : x; };
  const Vec3 n = deep ? b.look : right(a, p.normal), u = unit(cross(std::fabs(n[2]) < 0.9 ? Vec3{0, 0, 1} : Vec3{1, 0, 0}, n)), v = cross(n, u);
  std::vector<V2> A, B;
  double za = 0, zb = 0;
  for (const Vec3& x : p.loop) { const Vec3 r = right(a, x); A.push_back({dot(r, u), dot(r, v)}), za += dot(r, n) / p.loop.size(); }
  for (const Vec3& x : q.loop) { const Vec3 r = right(b, x); B.push_back({dot(r, u), dot(r, v)}), zb += dot(r, n) / q.loop.size(); }
  if (std::fabs(za - zb) > (deep ? 16 : 6)) return 0;
  double x0 = kInf, x1 = -kInf, y0 = kInf, y1 = -kInf;
  for (const V2& s : B) x0 = std::min(x0, s[0]), x1 = std::max(x1, s[0]), y0 = std::min(y0, s[1]), y1 = std::max(y1, s[1]);
  int all = 0, in = 0;
  for (int j = 0; j < 24; ++j) {
    const double y = y0 + (j + 0.5) / 24 * (y1 - y0);
    const flatgrid::Row one(A, y), other(B, y);
    for (int i = 0; i < 24; ++i)
      if (const double x = x0 + (i + 0.5) / 24 * (x1 - x0); other.has(x)) ++all, in += one.has(x);
  }
  return all ? double(in) / all : 0;
}
double between(const Seen& a, const Seen& b) { return std::hypot(a.x - b.x, a.y - b.y, a.z - b.z); }

/** Two parts beside each other as one: their outlines and the gap between them, on one side of the car. */
bool joined(const WindowEdge& a, const WindowEdge& b, double gap, WindowEdge& out) {
  const Vec3 n = unit(along(along({0, 0, 0}, a.normal, a.area), b.normal, b.area));
  const Vec3 u = unit(cross(std::fabs(n[2]) < 0.9 ? Vec3{0, 0, 1} : Vec3{1, 0, 0}, n)), v = cross(n, u);
  struct Spot { V2 at; double z; };
  std::vector<Spot> spots;
  std::vector<V2> l[2];
  double x0 = kInf, x1 = -kInf, y0 = kInf, y1 = -kInf;
  for (int k = 0; k < 2; ++k)
    for (const Vec3& p : (k ? b : a).loop) {
      const V2 q{dot(p, u), dot(p, v)};
      l[k].push_back(q), spots.push_back({q, dot(p, n)});
      x0 = std::min(x0, q[0]), x1 = std::max(x1, q[0]), y0 = std::min(y0, q[1]), y1 = std::max(y1, q[1]);
    }
  const double r = (gap / 2 + 0.3) / kPixel, pad = r + 4;
  const int nx = int((x1 - x0) / kPixel + 2 * pad), ny = int((y1 - y0) / kPixel + 2 * pad);
  if (nx < 8 || ny < 8 || nx > 2000 || ny > 2000) return false;
  Mask m(size_t(nx) * ny);
  const auto X = [&](double i) { return x0 + (i - pad) * kPixel; };
  const auto Y = [&](double j) { return y0 + (j - pad) * kPixel; };
  for (int j = 0; j < ny; ++j) {
    const flatgrid::Row one(l[0], Y(j)), other(l[1], Y(j));
    for (int i = 0; i < nx; ++i) m[size_t(j) * nx + i] = one.has(X(i)) || other.has(X(i));
  }
  auto d = distanceTo(m, nx, ny);
  for (size_t k = 0; k < m.size(); ++k) m[k] = d[k] > r;
  d = distanceTo(m, nx, ny);
  for (size_t k = 0; k < m.size(); ++k) m[k] = d[k] > r;
  std::vector<Patch> p;
  patchesOf(m, nx, ny, 0, {0.6 * (a.area + b.area), kInf}, p);
  if (p.size() != 1) return false;
  out = WindowEdge{};
  Vec3 c{0, 0, 0};
  for (const V2& q : p[0].ring) {
    const V2 at{X(q[0]), Y(q[1])};
    double w = 0, z = 0;
    for (const Spot& s : spots) { const double h = 1 / (0.01 + std::pow(std::hypot(s.at[0] - at[0], s.at[1] - at[1]), 4)); w += h, z += h * s.z; }
    out.loop.push_back(along(along(along({0, 0, 0}, u, at[0]), v, at[1]), n, z / w));
    for (int k = 0; k < 3; ++k) c[k] += out.loop.back()[k] / p[0].ring.size();
  }
  out.normal = n, out.centre = out.seed = c, out.opening = a.opening && b.opening;
  Vec3 s{0, 0, 0};
  for (size_t k = 0; k < out.loop.size(); ++k) s = along(s, cross(along(out.loop[k], c, -1), along(out.loop[(k + 1) % out.loop.size()], c, -1)), 0.5);
  out.area = std::sqrt(dot(s, s));
  for (const Vec3& q : out.loop) {
    const Vec3 e = along(q, c, -1);
    const double h = dot(e, n);
    out.off = std::max(out.off, std::fabs(h)), out.span = std::max(out.span, std::sqrt(std::max(0.0, dot(e, e) - h * h)));
  }
  return true;
}
double gapOf(const WindowEdge& a, const WindowEdge& b) {
  double g = kInf;
  for (const Vec3& p : a.loop)
    for (const Vec3& q : b.loop) { const Vec3 d = along(p, q, -1); g = std::min(g, dot(d, d)); }
  return std::sqrt(g);
}

struct Pick {
  Seen s;
  std::vector<Seen> around;  // other edges there, the clearest first
  std::vector<Seen> larger;  // a clear edge round it and what lies beside it, if there is one
};
// The lamps among the candidates, the best first: at each place one edge, the others there beside it.
std::vector<Pick> pickLamps(std::vector<Seen> all, double least) {
  std::vector<Pick> out;
  for (int guard = 0; guard < 6; ++guard) {
    const auto top = std::max_element(all.begin(), all.end(), [](const Seen& a, const Seen& b) { return a.worth < b.worth; });
    if (top == all.end() || top->worth < least) break;
    Seen best = *top;
    const Seen first = best;
    std::vector<Seen> here, rest;
    for (Seen& s : all) {
      const bool larger = edgeOf(s).area > edgeOf(best).area;
      (std::max(shared(best, s), larger ? shared(s, best, holeOf(best) && holeOf(s)) : 0.0) > 0.3 ? here : rest).push_back(s);
    }
    const auto step = [&](const auto& better) {
      const Seen* to = nullptr;
      for (const Seen& s : here)
        if (better(s) && (!to || s.worth > to->worth)) to = &s;
      if (to) best = Seen(*to);
      return to != nullptr;
    };
    const auto A = [](const Seen& s) { return edgeOf(s).area; };
    if (holeOf(best)) {
      // Of a hole the rim, not its floor: it lies level with the skin. Seen aslant the one shows through the
      // other, so what was looked at straight, is on both sides alike and runs evenly all round; of two as good the larger.
      const double had = best.worth, size = A(best);
      const auto rim = [](const Seen& s) { return 1.5 * s.both + 0.5 * s.square + 0.3 * std::min(1.0, s.hard) - 0.5 * s.off - 0.3 * s.apart - 0.1 * std::min(1.5, s.down) - 0.3 * std::max(0.0, s.down - 1.5) + 0.3 * std::log(edgeOf(s).area) - 0.5 * s.dent; };
      const Seen* to = nullptr;
      for (const Seen& s : here)
        if (holeOf(s) && A(s) > 0.6 * size && A(s) < 4 * size && s.both > 0.72 && s.full > 0.9 && (A(s) > size ? shared(s, best, true) : shared(best, s, true)) > 0.7 && (!to || rim(s) > rim(*to))) to = &s;
      if (to && rim(*to) > rim(best)) best = Seen(*to);
      best.worth = had;
    } else {
      // A field of a larger lamp: not in its middle, or only a small part of it, and the ring round all is as clear.
      step([&](const Seen& s) {
        return A(s) > 1.3 * A(best) && A(s) < 6 * A(best) && s.worth > 0.6 * best.worth && s.hard > 0.85 * best.hard && shared(s, best) > 0.85 && (between(s, best) > 0.16 * s.wide || A(best) < 0.4 * A(s));
      });
      // Rings in each other: the innermost that is as clear as any (what is round it is the lamp's frame).
      double hard = 0;
      const auto ring = [&](const Seen& s) { return shared(best, s) > 0.85 && between(s, best) < 0.14 * best.wide && A(s) > 0.4 * A(best) && A(s) < A(best); };
      for (const Seen& s : here)
        if (ring(s)) hard = std::max(hard, std::min(1.0, s.hard));
      hard = std::max(hard, std::min(1.0, best.hard));
      const double had = best.worth;
      const Seen* in = nullptr;
      for (const Seen& s : here)
        if (ring(s) && s.hard > 0.93 * hard && s.worth > 0.6 * had && s.full > 0.94 && (!in || A(s) < A(*in))) in = &s;
      if (in) best = Seen(*in);
      // Dented, and another look at the same edge is not: that one.
      const Seen* even = nullptr;
      if (best.dent > 0.35)
        for (const Seen& s : here)
          if (!holeOf(s) && s.dent < best.dent - 0.15 && s.worth > 0.75 * best.worth && s.hard > 0.85 * std::min(1.0, best.hard) && std::min(A(s), A(best)) > 0.85 * std::max(A(s), A(best)) && std::min(shared(best, s), shared(s, best)) > 0.88 && (!even || s.dent < even->dent)) even = &s;
      if (even) best = Seen(*even);
    }
    Pick p;
    std::sort(here.begin(), here.end(), [](const Seen& a, const Seen& b) { return a.both + 0.3 * a.hard + 0.3 * a.square > b.both + 0.3 * b.hard + 0.3 * b.square; });
    // It at one end of a larger shape with a bend in it, all of its edge as clear: a lamp in parts, and the other part has no edge of its own.
    for (const Seen& s : here)
      if (!holeOf(best) && s.both > 0.95 && s.hard > 0.8 * std::min(1.0, best.hard) && s.full > 0.8 && s.full < 0.92 && s.busy < 0.3 && s.square > 0.7 && A(s) > 1.8 * A(best) && A(s) < 6 * A(best) && s.stands < 0.2 &&
          between(s, best) > 0.2 * s.wide && std::fabs(s.z - best.z) < 0.6 * std::max(s.high, best.high) && s.high < 3 * best.high && shared(s, best) > 0.93 && (p.larger.empty() || A(s) < A(p.larger[0]))) p.larger.assign(1, s);
    // (the edge that looked most like a lamp by itself is always one of them)
    if (A(first) < 0.8 * A(best) || A(first) > 1.25 * A(best)) p.around.push_back(first);
    for (const Seen& s : here) {
      const double r = A(s) / A(best);
      if (r > 0.87 && r < 1.15) continue;
      if (s.both < 0.88 || s.full < 0.92 || s.busy > 0.3 || s.square < 0.35 || r < 0.2 || r > 4 || (r < 1 ? shared(best, s) : shared(s, best)) < 0.9) continue;
      if (std::any_of(p.around.begin(), p.around.end(), [&](const Seen& o) { return std::min(A(s), A(o)) > 0.93 * std::max(A(s), A(o)); })) continue;
      if (p.around.size() < 9) p.around.push_back(s);
    }
    p.s = std::move(best);
    // What lies on the edge that was taken is no lamp of its own either.
    rest.erase(std::remove_if(rest.begin(), rest.end(), [&](const Seen& s) { return std::max(shared(p.s, s), shared(s, p.s)) > 0.2; }), rest.end());
    out.push_back(std::move(p));
    all = std::move(rest);
  }
  return out;
}

void giveEdges(FoundLamp& l, const Seen& s) {
  l.hasRight = !s.edge[0].loop.empty(), l.hasLeft = !s.edge[1].loop.empty();
  l.right = s.edge[0], l.left = s.edge[1];
  l.round = s.off < 0.11, l.worth = s.worth, l.uneven = s.uneven, l.hollow = holeOf(s);
}

// ---------------------------------------------------------------- their outlines

/** Lines laid flat, square to one facing. */
struct Flat {
  Vec3 n, u, v;
  explicit Flat(const Vec3& facing) : n(unit(facing)), u(unit(cross(std::fabs(n[2]) < 0.9 ? Vec3{0, 0, 1} : Vec3{1, 0, 0}, n))), v(cross(n, u)) {}
  V2 of(const Vec3& p) const { return {dot(p, u), dot(p, v)}; }
  std::vector<V2> of(const std::vector<Vec3>& l) const {
    std::vector<V2> o;
    for (const Vec3& p : l) o.push_back(of(p));
    return o;
  }
};
/** Two lines against each other. */
struct Fit {
  double same = 0;       // what both have in it, over what either has
  double held = 0;       // the part of the first that lies in the second
  double far = kInf;     // how far they are apart at all but the worst twentieth
  double most = kInf;    // and at the worst
  double within = 0;     // the part of the second less than 0.3 from the first
};
Fit fitOf(const std::vector<V2>& a, const std::vector<V2>& b) {
  Fit f;
  if (a.size() < 3 || b.size() < 3) return f;
  double x0 = kInf, x1 = -kInf, y0 = kInf, y1 = -kInf;
  for (const auto* l : {&a, &b})
    for (const V2& q : *l) x0 = std::min(x0, q[0]), x1 = std::max(x1, q[0]), y0 = std::min(y0, q[1]), y1 = std::max(y1, q[1]);
  int both = 0, any = 0, one = 0;
  for (int j = 0; j < 80; ++j) {
    const double y = y0 + (j + 0.5) / 80 * (y1 - y0);
    const flatgrid::Row first(a, y), second(b, y);
    for (int i = 0; i < 80; ++i) {
      const double x = x0 + (i + 0.5) / 80 * (x1 - x0);
      const bool p = first.has(x), q = second.has(x);
      both += p && q, any += p || q, one += p;
    }
  }
  f.same = any ? double(both) / any : 0, f.held = one ? double(both) / one : 0;
  std::vector<double> d;
  size_t on = 0;
  const auto e = evenly(b, 0.2);
  for (const V2& q : e) d.push_back(toLine(a, q)), on += d.back() < 0.3;
  f.within = double(on) / e.size();
  for (const V2& q : evenly(a, 0.2)) d.push_back(toLine(b, q));
  f.far = part(d, 0.95), f.most = part(d, 1);
  return f;
}
std::vector<Vec3> drawn(const CleanOutline& c) {
  if (c.points.size() < 6) return {};
  std::vector<uint8_t> corner(c.points.size());
  for (size_t i = 0; i < corner.size(); ++i) corner[i] = i % 2 == 0;
  return drawnOutline(c.points, corner, c.rounds, 0.15);
}
// How deep a spot lies: as the line does near it.
double deepAt(const std::vector<Vec3>& line, const Flat& f, const V2& at) {
  double w = 0, z = 0;
  for (const Vec3& p : line) { const V2 q = f.of(p); const double h = 1 / (0.01 + std::pow(std::hypot(q[0] - at[0], q[1] - at[1]), 4)); w += h, z += h * dot(p, f.n); }
  return w > 0 ? z / w : 0;
}

/** A round lamp as an ellipse, when that is what its edge is. */
bool ellipseOf(const std::vector<Vec3>& line, const Vec3& normal, CleanOutline& out) {
  const Flat f(normal);
  const std::vector<V2> l = evenly(f.of(line), 0.2);
  double least = kInf;
  std::array<double, 5> e{};
  // (the middle and the two halves by steps, from the box round it, at every slant)
  const auto off = [&](const std::array<double, 5>& q) {
    const double c = std::cos(q[4]), s = std::sin(q[4]);
    double sum = 0;
    for (const V2& p : l) {
      const double x = ((p[0] - q[0]) * c + (p[1] - q[1]) * s) / q[2], y = ((p[1] - q[1]) * c - (p[0] - q[0]) * s) / q[3], r = std::sqrt(x * x + y * y);
      // (how far off it, about; a dent or a bulge in one place counts no more than half a millimetre)
      const double kx = x / q[2], ky = y / q[3], k = std::sqrt(kx * kx + ky * ky), d = k > 0 ? (r - 1) * r / k : q[3];
      sum += std::min(0.25, d * d);
    }
    return sum / l.size();
  };
  for (int a = 0; a < 6; ++a) {
    const double t = a * kPi / 12, c = std::cos(t), s = std::sin(t);
    double x0 = kInf, x1 = -kInf, y0 = kInf, y1 = -kInf;
    for (const V2& p : l) { const double x = p[0] * c + p[1] * s, y = p[1] * c - p[0] * s; x0 = std::min(x0, x), x1 = std::max(x1, x), y0 = std::min(y0, y), y1 = std::max(y1, y); }
    const double mx = (x0 + x1) / 2, my = (y0 + y1) / 2;
    std::array<double, 5> q{mx * c - my * s, mx * s + my * c, std::max(0.2, (x1 - x0) / 2), std::max(0.2, (y1 - y0) / 2), t};
    double now = off(q);
    for (double step = 0.4; step > 0.01;) {
      bool any = false;
      for (int k = 0; k < 5; ++k)
        for (const double way : {-1.0, 1.0}) {
          auto to = q;
          to[k] += way * step * (k == 4 ? 0.3 : 1);
          if (to[2] < 0.2 || to[3] < 0.2) continue;
          if (const double v = off(to); v < now - 1e-7) now = v, q = to, any = true;
        }
      if (!any) step /= 2;
    }
    if (now < least) least = now, e = q;
  }
  std::vector<V2> round;
  const auto at = [&](double a) { const double x = e[2] * std::cos(a), y = e[3] * std::sin(a), c = std::cos(e[4]), s = std::sin(e[4]); return V2{e[0] + x * c - y * s, e[1] + x * s + y * c}; };
  for (int i = 0; i < 120; ++i) round.push_back(at(i * kPi / 60));
  std::vector<double> d;
  for (const V2& p : l) d.push_back(toLine(round, p));
  if (part(d, 0.8) > std::min(0.2, 0.08 * std::min(e[2], e[3])) || part(d, 0.95) > std::min(0.45, 0.2 * std::min(e[2], e[3]))) return false;
  out = CleanOutline{};
  for (int i = 0; i < 12; ++i) {
    const V2 p = at((i + 0.5) * kPi / 6);
    out.points.push_back(along(along(along({0, 0, 0}, f.u, p[0]), f.v, p[1]), f.n, deepAt(line, f, p)));
    out.rounds.push_back(i % 2 ? 0 : 0.2 * std::min(e[2], e[3]));
  }
  return true;
}

/** The edge itself with as few corners as follow it closely: for the joined parts of a lamp, that may bend inwards. */
CleanOutline plainOf(const WindowEdge& e) {
  const Flat f(e.normal);
  const std::vector<V2> l = evenly(f.of(e.loop), 0.2);
  const int n = int(l.size());
  int a = 0, b = 0;
  for (int i = 0; i < n; ++i)
    if (std::hypot(l[i][0] - l[0][0], l[i][1] - l[0][1]) > std::hypot(l[a][0] - l[0][0], l[a][1] - l[0][1])) a = i;
  for (int i = 0; i < n; ++i)
    if (std::hypot(l[i][0] - l[a][0], l[i][1] - l[a][1]) > std::hypot(l[b][0] - l[a][0], l[b][1] - l[a][1])) b = i;
  std::vector<int> pick{std::min(a, b), std::max(a, b)};
  while (pick.size() < 12) {
    double far = pick.size() < 3 ? 0 : 0.15;
    int at = -1;
    for (size_t k = 0; k < pick.size(); ++k) {
      const V2 &p = l[pick[k]], &q = l[pick[(k + 1) % pick.size()]];
      const double w = std::max(1e-9, std::hypot(q[0] - p[0], q[1] - p[1]));
      for (int i = (pick[k] + 1) % n; i != pick[(k + 1) % pick.size()]; i = (i + 1) % n)
        if (const double d = std::fabs((q[0] - p[0]) * (l[i][1] - p[1]) - (q[1] - p[1]) * (l[i][0] - p[0])) / w; d > far) far = d, at = i;
    }
    if (at < 0) break;
    pick.insert(std::upper_bound(pick.begin(), pick.end(), at), at);
  }
  CleanOutline c;
  if (pick.size() < 3) return c;
  const auto point = [&](const V2& p) { return along(along(along({0, 0, 0}, f.u, p[0]), f.v, p[1]), f.n, deepAt(e.loop, f, p)); };
  for (size_t k = 0; k < pick.size(); ++k) {
    const V2 &o = l[pick[(k + pick.size() - 1) % pick.size()]], &p = l[pick[k]], &q = l[pick[(k + 1) % pick.size()]];
    c.points.push_back(point(p)), c.points.push_back(point({(p[0] + q[0]) / 2, (p[1] + q[1]) / 2}));
    c.rounds.push_back(0.2 * std::min(std::hypot(o[0] - p[0], o[1] - p[1]), std::hypot(q[0] - p[0], q[1] - p[1]))), c.rounds.push_back(0);
  }
  return c;
}

Vec3 middleOf(const std::vector<Vec3>& l) {
  Vec3 c{0, 0, 0};
  for (const Vec3& p : l) c = along(c, p, 1.0 / l.size());
  return c;
}
// The mirror image, laid on the other side's own edge by its middle.
CleanOutline mirrored(CleanOutline c, const Vec3& by) {
  for (auto* l : {&c.points, &c.doubt})
    for (Vec3& p : *l) p = along(over(p), by, 1);
  // (the other way round, a corner still first)
  if (!c.points.empty()) std::reverse(c.points.begin() + 1, c.points.end()), std::reverse(c.rounds.begin() + 1, c.rounds.end());
  return c;
}

/** One outline for both sides, each at its place. */
struct Outlines {
  Fit right, left;          // against each side's own edge
  double uneven = 0;        // how far the two edges are from each other's mirror image
  double worst() const { return std::min(right.same, left.same); }
};
Outlines outlinesOf(const WindowEdge* right, const WindowEdge* left, bool middle, bool whole, CleanOutline& cr, CleanOutline& cl) {
  Outlines o;
  const auto tried = [&](const WindowEdge& e) {
    std::vector<CleanOutline> l;
    CleanOutline c;
    if (!middle && ellipseOf(e.loop, e.normal, c)) return std::vector<CleanOutline>{c};
    // (as if a slim lamp was as high as a window: else its short end becomes one corner)
    const double most = std::clamp(20 * e.span / std::max(0.1, e.area), 1.0, 4.0);
    for (const double f : {1.0, 0.75, 0.5}) {
      l.push_back(cleanOutline(e.loop, e.normal, middle, std::max(1.0, f * most)));
      if (l.back().within > 0.97 || f * most <= 1) break;
    }
    if (whole) l.push_back(plainOf(e));
    return l;
  };
  const auto fit = [](const CleanOutline& c, const WindowEdge& e) { const Flat f(e.normal); return fitOf(f.of(drawn(c)), f.of(e.loop)); };
  if (!right || !left) {
    const WindowEdge& e = right ? *right : *left;
    CleanOutline& c = right ? cr : cl;
    Fit best;
    for (CleanOutline& t : tried(e))
      if (const Fit f = fit(t, e); f.same > best.same || c.points.empty()) best = f, c = std::move(t);
    c.within = best.within, c.sure = best.within > 0.95;
    o.right = o.left = best;
    return o;
  }
  const Vec3 by = along(middleOf(left->loop), over(middleOf(right->loop)), -1);
  std::vector<Vec3> other;
  for (const Vec3& p : left->loop) other.push_back(over(along(p, by, -1)));
  const Flat f(right->normal);
  o.uneven = std::max(fitOf(f.of(other), f.of(right->loop)).far, std::sqrt(dot(by, by)) - 0.7);
  // The outline of the one side or the other: that which suits both best.
  double least = kInf;
  for (const bool mine : {true, false}) {
    if (!mine && o.uneven < 0.15 && least < 0.5) break;  // (the same on both)
    for (CleanOutline& c : tried(mine ? *right : *left)) {
      if (c.points.empty()) continue;
      // (its mirror image where the other side's edge is, or right across the car: an edge that is not clear may lie wrong)
      for (const Vec3& to : {by, Vec3{0, 0, 0}}) {
        CleanOutline r = mine ? c : mirrored(c, along({0, 0, 0}, over(to), -1)), l = mine ? mirrored(c, to) : c;
        const Fit a = fit(r, *right), b = fit(l, *left);
        const double far = std::max(a.far, b.far) + 2 * (1 - std::min(a.same, b.same));
        if (far < least) least = far, o.right = a, o.left = b, cr = std::move(r), cl = std::move(l);
        if (dot(by, by) < 0.01) break;
      }
    }
  }
  cr.within = o.right.within, cl.within = o.left.within;
  cr.sure = cr.within > 0.95, cl.sure = cl.within > 0.95;
  return o;
}

/** How much a line turns on its way round, in full turns: one when it has no dents. */
double turnsOf(const std::vector<V2>& l) {
  double sum = 0;
  const size_t n = l.size();
  for (size_t i = 0; i < n; ++i) {
    const V2 &a = l[i], &b = l[(i + 1) % n], &c = l[(i + 2) % n];
    const double x = b[0] - a[0], y = b[1] - a[1], u = c[0] - b[0], v = c[1] - b[1];
    if (std::hypot(x, y) > 1e-6 && std::hypot(u, v) > 1e-6) sum += std::fabs(std::atan2(x * v - y * u, x * u + y * v));
  }
  return sum / (2 * kPi);
}
/** Whether another edge can be that of a round lamp: round or oval itself, or all round as far from it. */
bool roundIt(const WindowEdge& edge, const std::vector<V2>& lamp, const std::vector<V2>& line) {
  CleanOutline c;
  const auto mid = [](const std::vector<V2>& l) { V2 m{0, 0}; for (const V2& p : l) m[0] += p[0] / l.size(), m[1] += p[1] / l.size(); return m; };
  const auto l = evenly(line, 0.2);
  const V2 a = mid(evenly(lamp, 0.2)), b = mid(l);
  const double small = std::sqrt(std::min(std::fabs(areaOf(lamp)), std::fabs(areaOf(line))) / kPi);
  if (std::hypot(a[0] - b[0], a[1] - b[1]) < 0.35 * small && ellipseOf(edge.loop, edge.normal, c)) return true;
  std::vector<double> gap;
  for (const V2& p : l) gap.push_back(toLine(lamp, p));
  return part(gap, 0.97) - part(gap, 0.03) < std::max(0.3, 0.35 * part(gap, 0.5));
}

/** The clean outline of a lamp. */
void outline(FoundLamp& l) {
  const WindowEdge *right = l.hasRight ? &l.right : nullptr, *left = l.hasLeft ? &l.left : nullptr;
  Outlines o = outlinesOf(right, left, l.middle, false, l.cleanRight, l.cleanLeft);
  if (right && left) o.uneven = std::max(o.uneven, l.uneven);
  if (l.why.empty() && o.uneven > 0.3) l.why = "Its two sides are not the same on the model.";
  if (l.why.empty() && (o.worst() < 0.93 || std::min(o.right.within, o.left.within) < 0.85)) l.why = "Its edge gives no even outline.";
  if (l.why.empty() && std::max(o.right.most, o.left.most) > 0.4) l.why = "Its edge is not clear all round: the outline leaves it in places.";
  {
    const Flat f((right ? l.right : l.left).normal);
    if (l.why.empty() && turnsOf(f.of(drawn(right ? l.cleanRight : l.cleanLeft))) > 1.35) l.why = "Its edge has dents on the model.";
  }
  l.uneven = o.uneven, l.even = o.worst();
  CleanOutline c;
  const WindowEdge& m = right ? l.right : l.left;
  l.round = l.round || ellipseOf(m.loop, m.normal, c);
}
/** And those of the other edges there: only those that can be used. */
void outlineMore(FoundLamp& l) {
  const WindowEdge *right = l.hasRight ? &l.right : nullptr, *left = l.hasLeft ? &l.left : nullptr;
  std::vector<LampEdge> more;
  {
    // (what does not lie round it or in it need not be looked at)
    const WindowEdge& m = right ? l.right : l.left;
    const Flat f(m.normal);
    const auto lamp = f.of(drawn(right ? l.cleanRight : l.cleanLeft));
    l.more.erase(std::remove_if(l.more.begin(), l.more.end(), [&](const LampEdge& e) {
      const auto edge = f.of((right ? e.right : e.left).loop);
      return (e.what == "narrower" ? fitOf(edge, lamp) : fitOf(lamp, edge)).held < (e.what == "whole" ? 0.9 : 0.96);
    }), l.more.end());
    std::vector<Outlines> fits(l.more.size());
    parallelFor(size_t(0), l.more.size(), [&](size_t k) {
      LampEdge& e = l.more[k];
      fits[k] = outlinesOf(right ? &e.right : nullptr, left ? &e.left : nullptr, false, e.what == "whole", e.cleanRight, e.cleanLeft);
    });
    for (size_t k = 0; k < l.more.size(); ++k) {
      LampEdge& e = l.more[k];
      const WindowEdge& m = right ? e.right : e.left;
      const Flat f(m.normal);
      const auto of = [&](const CleanOutline& r, const CleanOutline& s) { return f.of(drawn(right ? r : s)); };
      const auto lamp = of(l.cleanRight, l.cleanLeft), edge = of(e.cleanRight, e.cleanLeft);
      // A wider one holds the lamp, a narrower one lies in it, and each follows its own edge.
      if (fits[k].worst() < 0.9 || (e.what == "narrower" ? fitOf(edge, lamp) : fitOf(lamp, edge)).held < (e.what == "whole" ? 0.95 : 0.98)) continue;
      if (l.round && e.what != "whole" && !roundIt(m, lamp, edge)) continue;
      const double a = std::fabs(areaOf(edge)), b = std::fabs(areaOf(lamp));
      const auto like = [](double x, double y) { return std::min(x, y) > 0.8 * std::max(x, y); };
      if (e.what != "whole" && (like(a, b) || more.size() > 3 || std::any_of(more.begin(), more.end(), [&](const LampEdge& q) { return like(a, std::fabs(areaOf(of(q.cleanRight, q.cleanLeft)))); }))) continue;
      more.push_back(std::move(e));
    }
  }
  l.more = std::move(more);
}
void turnBack(const Stand& s, WindowEdge& e, CleanOutline& c) {
  for (auto* l : {&e.loop, &c.points, &c.doubt})
    for (Vec3& p : *l) p = s.back(p);
  e.normal = s.way(e.normal), e.centre = s.back(e.centre), e.seed = s.back(e.seed);
}

}  // namespace

namespace {
// The lamps of the car last looked at, as it was looked at (straight), and what was already done for them.
struct Kept {
  uint64_t key = 0;
  LampCar car;
  Stand stand;
  std::vector<FoundLamp> lamps;
  std::vector<uint8_t> outlined;  // per lamp: 1 its own outline, 2 those of the edges beside it too
};
std::mutex keptLock;
Kept kept;
uint64_t keyOf(const Mesh& m) {
  uint64_t k = 14695981039346656037ull ^ m.pos.size();
  const auto add = [&](uint32_t v) { k = (k ^ v) * 1099511628211ull, k ^= k >> 29; };
  for (const float x : m.pos) {
    uint32_t v;
    std::memcpy(&v, &x, sizeof v);
    add(v);
  }
  for (const uint32_t v : m.idx) add(v);
  return k;
}
Kept lookFor(const Mesh& mesh, const PictureCaster& cast, const LampCar& given, nlohmann::json* log);
}  // namespace

std::vector<FoundLamp> findLamps(const Mesh& mesh, const PictureCaster& cast, const LampCar& given, bool edges, nlohmann::json* log) {
  if (mesh.idx.empty() || !(given.L > 0) || !(given.H > 0) || !(given.half > 0)) return {};
  Kept k;
  const uint64_t key = keyOf(mesh);
  if (!log) {
    const std::lock_guard<std::mutex> hold(keptLock);
    if (kept.key == key && kept.car.L == given.L && kept.car.H == given.H && kept.car.half == given.half) k = kept;
  }
  if (k.key != key || log) k = lookFor(mesh, cast, given, log), k.key = key, k.car = given, k.outlined.assign(k.lamps.size(), 0);
  parallelFor(size_t(0), k.lamps.size(), [&](size_t i) {
    FoundLamp& l = k.lamps[i];
    if (!edges && !l.main) return;
    if (!k.outlined[i]) outline(l), k.outlined[i] = 1;
    if (edges && k.outlined[i] < 2) outlineMore(l), k.outlined[i] = 2;
  });
  {
    const std::lock_guard<std::mutex> hold(keptLock);
    kept = k;
  }
  for (FoundLamp& l : k.lamps) {
    if (!edges) l.more.clear();
    turnBack(k.stand, l.right, l.cleanRight), turnBack(k.stand, l.left, l.cleanLeft);
    for (LampEdge& e : l.more) turnBack(k.stand, e.right, e.cleanRight), turnBack(k.stand, e.left, e.cleanLeft);
  }
  return std::move(k.lamps);
}

namespace {
Kept lookFor(const Mesh& mesh, const PictureCaster& cast, const LampCar& given, nlohmann::json* log) {
  std::vector<FoundLamp> lamps;
  LampCar car = given;
  const Stand stand = standOf(mesh, cast, given, car.L);
  if (log) log->push_back({{"turn", stand.turn * 180 / kPi}, {"y", stand.y}, {"L", car.L}});
  std::vector<View> views;
  for (const bool front : {true, false})
    for (const double yaw : {0.0, 30.0, 58.0})
      for (const double pitch : {0.0, 32.0}) views.push_back({front, yaw, pitch});
  std::vector<std::vector<Seen>> by(views.size());
  parallelFor(size_t(0), views.size(), [&](size_t k) { by[k] = lookFrom(cast, car, stand, views[k], int(k)); });
  for (const bool front : {true, false}) {
    // The same edge from the same or another view: the best look at it.
    std::vector<Seen> all, once;
    for (size_t k = 0; k < views.size(); ++k)
      if (views[k].front == front)
        for (Seen& s : by[k]) all.push_back(std::move(s));
    const auto clear = [](const Seen& s) { return std::min(s.good(), 0.97) + 0.2 * std::min(s.square, 0.9) + 0.15 * std::min(1.0, s.hard); };
    std::stable_sort(all.begin(), all.end(), [&](const Seen& a, const Seen& b) { return clear(a) > clear(b); });
    for (Seen& s : all) {
      const bool known = std::any_of(once.begin(), once.end(), [&](const Seen& o) {
        const double a = edgeOf(s).area, b = edgeOf(o).area;
        return between(s, o) < 0.12 * std::sqrt(b) + 0.15 && std::min(a, b) > 0.88 * std::max(a, b);
      });
      if (!known) once.push_back(std::move(s));
    }
    for (Seen& s : once) {
      const Vec3 n = edgeOf(s).normal;
      double best = 0.01;
      for (size_t k = 0; k < views.size(); ++k)
        if (views[k].front == front) best = std::max(best, std::fabs(dot(s.edge[0].loop.empty() ? over(n) : n, lookOf(views[k]))));
      s.least = std::min(1.0, s.square / best);
    }
    const auto scored = [&](Place place, bool alone) {
      std::vector<Seen> l;
      for (Seen& s : once) {
        bool two = !s.edge[0].loop.empty() && !s.edge[1].loop.empty() && s.good() > 0.7;
        // (an edge one side has and the other only in part is no pair, but still that side's)
        if (alone && two && std::max(s.have[0], s.have[1]) > 0.85 && s.both < 0.85) two = false;
        s.worth = two != alone ? worthOf(s, car, place, alone) : 0;
        // (a hole's rim may be hard to see as a lamp, but it is still that hole's rim)
        if (s.worth > 0.02 || (two != alone && place == Place::main && holeOf(s))) l.push_back(s);
      }
      return l;
    };
    std::vector<Pick> main = pickLamps(scored(Place::main, false), 0.36);
    // Of parts right beside each other the largest is the lamp, the others are parts of it.
    const auto parted = [](const Seen& a, const Seen& b) {
      return std::fabs(a.z - b.z) < 0.6 * std::max(a.high, b.high) && std::max(gapOf(a.edge[0], b.edge[0]), gapOf(a.edge[1], b.edge[1])) < 1.8;
    };
    for (size_t i = 1; i < main.size(); ++i)
      if (main[i].s.worth > 0.6 * main[0].s.worth && edgeOf(main[i].s).area > edgeOf(main[0].s).area && parted(main[i].s, main[0].s)) std::swap(main[0], main[i]);
    if (log)
      for (const Seen& s : once) log->push_back(toldSeen(s, views));
    const char* what = front ? "headlight" : "taillight";
    // As large as the first, of the same form and at its height.
    const auto alike = [&](const Seen& s) {
      const Seen& o = main[0].s;
      const auto near = [](double a, double b, double by) { return std::min(a, b) > by * std::max(a, b); };
      if (!near(s.wide, o.wide, 0.8) || !near(s.high, o.high, 0.8) || !near(edgeOf(s).area, edgeOf(o).area, 0.7) || std::fabs(s.z - o.z) > 0.3 * o.high) return false;
      const auto flat = [](const Seen& q) {
        const WindowEdge& e = edgeOf(q);
        const Flat f(q.edge[0].loop.empty() ? over(e.normal) : e.normal);
        std::vector<V2> l;
        for (const Vec3& p : e.loop) l.push_back(f.of(along(q.edge[0].loop.empty() ? over(p) : p, q.edge[0].loop.empty() ? over(e.centre) : e.centre, -1)));
        return l;
      };
      return fitOf(flat(o), flat(s)).same > 0.8;
    };
    std::vector<Pick> told;
    // A second lamp is beside the first, or round like it: what lies above or below is a panel, or it is the lamp and the first is not.
    const auto beside = [&](const Seen& s) { return std::fabs(s.z - main[0].s.z) < 0.6 * std::max(s.high, main[0].s.high) || (s.off < 0.11 && main[0].s.off < 0.11); };
    const bool torn = std::any_of(main.begin(), main.end(), [&](const Pick& p) { return !beside(p.s) && p.s.worth > 0.8 * main[0].s.worth && p.s.hard > 0.85 * main[0].s.hard; });
    const auto free = [&](const Seen& s) { return std::none_of(told.begin(), told.end(), [&](const Pick& p) { return std::max(shared(p.s, s), shared(s, p.s)) > 0.1; }); };
    std::vector<size_t> row;  // the first and those like it beside it, in lamps
    const auto tell = [&](const Pick& p, bool like) {
      const bool i = !told.empty();
      FoundLamp l;
      giveEdges(l, p.s);
      l.front = front, l.main = true, l.name = front ? "Headlight" : "Taillight";
      // (one like the first is judged by its own edge, wherever beside it it lies)
      const double worth = like ? std::max(p.s.worth, worthOf(p.s, car, Place::beside, false)) : p.s.worth;
      if (p.s.good() < 0.95 || p.s.both < 0.93) l.why = "Part of its edge is not clear on the model.";
      else if (holeOf(p.s) && !p.around.empty()) l.why = "It is a hollow, and its edge can be taken in more than one way.";
      else if (worth < 0.55) l.why = std::string("It may be a ") + what + ", but its edge, its form or its place is not quite that of one.";
      else if (torn && (!i || !beside(p.s))) l.why = std::string("Another place on this end looks as much like a ") + what + " as this one.";
      else if (i && !like) l.why = std::string("There is a clearer ") + what + " on this car. This may be a part of it, a second lamp, or trim.";
      for (const Seen& s : p.around) l.more.push_back({edgeOf(s).area > edgeOf(p.s).area ? "wider" : "narrower", s.edge[1], s.edge[0]});
      if (!p.larger.empty() && main.size() == 1) {
        l.more.push_back({"whole", p.larger[0].edge[1], p.larger[0].edge[0]});
        l.why = "It may be only a part of a larger lamp.";
      }
      // Beside the first one: the two as one lamp.
      if (i) {
        const size_t first = lamps.size() - told.size();
        const double g = std::max(gapOf(l.right, lamps[first].right), gapOf(l.left, lamps[first].left));
        LampEdge whole{"whole", {}, {}};
        // (round ones are lamps of their own, however close)
        const bool own = like && l.round && main[0].s.off < 0.11;
        if (!own && parted(p.s, main[0].s) && joined(lamps[first].right, l.right, g, whole.right) && joined(lamps[first].left, l.left, g, whole.left)) {
          const bool inner = p.s.y < main[0].s.y;
          l.name += inner ? ", inner part" : ", outer part";
          l.why = "It lies right beside the " + std::string(what) + ": together they may be one lamp.";
          l.more.push_back(whole), lamps[first].more.push_back(whole);
        } else if (like) row.push_back(lamps.size());
      } else row.push_back(lamps.size());
      lamps.push_back(std::move(l));
      told.push_back(p);
    };
    for (size_t i = 0; i < main.size(); ++i) {
      if (i && main[i].s.worth < 0.42 * main[0].s.worth) break;
      if (!i || beside(main[i].s) || torn) tell(main[i], i && !torn && alike(main[i].s));
    }
    // Four or six lamps: the inner ones lie where a single lamp does not.
    if (!main.empty() && !torn) {
      std::vector<Seen> more = scored(Place::beside, false);
      for (Seen& s : more)
        if (s.worth > 0 && (!free(s) || !alike(s))) s.worth = 0;
      for (const Pick& p : pickLamps(std::move(more), std::max(0.36, 0.6 * main[0].s.worth)))
        if (row.size() < 3 && free(p.s) && alike(p.s)) tell(p, true);
    }
    if (row.size() > 1) {
      const auto out = [&](size_t k) { const FoundLamp& l = lamps[k]; return std::fabs((l.hasRight ? l.right : l.left).centre[1]); };
      std::sort(row.begin(), row.end(), [&](size_t a, size_t b) { return out(a) > out(b); });
      for (size_t k = 0; k < row.size(); ++k) lamps[row[k]].name = std::string(!k ? "Outer " : k + 1 == row.size() ? "Inner " : "Second ") + what;
    }
    // On one side only, or not the same on both.
    {
      const std::vector<Seen> alone = scored(Place::main, true);
      std::vector<Pick> one[2];  // right, left: the clearer side of each
      for (const int side : {0, 1}) {
        std::vector<Seen> its;
        for (Seen s : alone)
          if ((s.have[0] >= s.have[1] ? 0 : 1) == side && !s.edge[side].loop.empty()) s.edge[1 - side].loop.clear(), its.push_back(std::move(s));
        for (Pick& p : pickLamps(std::move(its), 0.55))
          if (free(p.s)) {
            one[side].push_back(std::move(p));
            break;
          }
      }
      const bool two = !one[0].empty() && !one[1].empty() && between(one[0][0].s, one[1][0].s) < 0.3 * std::max(one[0][0].s.wide, one[1][0].s.wide);
      const int side = one[0].empty() || (!one[1].empty() && one[1][0].s.worth > one[0][0].s.worth) ? 1 : 0;
      if (!one[side].empty()) {
        const Pick& p = one[side][0];
        FoundLamp l;
        giveEdges(l, p.s);
        if (two) l.hasLeft = l.hasRight = true, l.right = one[0][0].s.edge[0], l.left = one[1][0].s.edge[1];
        l.front = front, l.main = true, l.name = front ? "Headlight" : "Taillight";
        l.why = two ? "Its two sides are not the same on the model." : std::string("Only the ") + (l.hasLeft ? "left" : "right") + " side of the car shows it.";
        lamps.push_back(std::move(l)), told.push_back(p);
      }
    }
    // In the middle: a slim one high up at the back, a round one at the nose. A badge or a cap looks the same, so never sure.
    const Seen* mid = nullptr;
    for (const Seen& s : once) {
      if (s.edge[0].loop.empty() || views[s.view].yaw > 0 || s.y > 0.04 * car.half || s.both < 0.95 || s.hard < 0.4 || s.full < (front ? 0.93 : 0.85) || s.busy > 0.1 || (front && s.sunk > 0.5) || s.stands > (front ? 0.2 : 0.4) || s.ends < 0.8) continue;
      // (lower down there are number plates and handles: only let in with a groove)
      const double z = s.z / car.H;
      const bool brake = !front && (z > 0.72 || (z > 0.42 && letIn(s) && s.wide < 0.6 * car.half)) && s.wide > 5 * s.high && s.high > 0.5 && s.high < 0.1 * car.half && s.wide > 0.15 * car.half && s.wide < 0.8 * car.half;
      const bool eye = front && s.off < 0.1 && s.wide < 1.15 * s.high && s.high > 4 && s.high < 0.4 * car.half && z > 0.2 && z < 0.65;
      // (of rings in each other the inner one)
      if ((brake || eye) && (!mid || edgeOf(s).area < edgeOf(*mid).area)) mid = &s;
    }
    if (mid && free(*mid)) {
      FoundLamp l;
      l.front = front, l.middle = l.hasRight = true, l.right = edgeOf(*mid), l.round = front;
      l.name = front ? "Middle lamp" : "Third brake light";
      l.why = front ? "It is alone in the middle: a lamp, or a badge or a cap." : "It is alone in the middle: a brake light, or only trim.";
      lamps.push_back(std::move(l));
    }
    bool low = false;
    for (const Place place : {Place::low, Place::clean})
      for (const Pick& p : front && !low ? pickLamps(scored(place, false), 0.42) : std::vector<Pick>{}) {
        if (!free(p.s)) continue;
        FoundLamp l;
        giveEdges(l, p.s);
        l.front = true, l.name = "Low front lamp", l.why = "It sits low on the nose: a fog light or an indicator, or only trim.";
        for (const Seen& s : p.around) l.more.push_back({edgeOf(s).area > edgeOf(p.s).area ? "wider" : "narrower", s.edge[1], s.edge[0]});
        lamps.push_back(std::move(l)), told.push_back(p), low = true;
        break;
      }
  }
  Kept k;
  k.stand = stand, k.lamps = std::move(lamps);
  return k;
}
}  // namespace

}  // namespace anvil
