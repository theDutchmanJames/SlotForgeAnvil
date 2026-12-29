// Windows: where the windows of a smooth body most likely go (Anvil 2.0).
//
// A body without window lines still shows where its windows belong: the
// windscreen on the slope between bonnet and roof, the rear window on the slope
// behind the roof, the side windows over the belt line. The proportions of a
// cabin are laid on those places, so an outline is what a person would draw
// there, not a car's own design, which the smooth skin no longer tells.
//
// Everything is worked out in parts of the car's length: x 0 (nose) .. 1 (tail),
// y from the middle, z from the underside. Both halves count as one.
//   1. The middle line: is there a bonnet, a slope up, a whole roof?
//   2. The belt line: where the flank stops leaning in above the shoulder.
//   3. Windscreen and rear window: the stretch of the middle line that suits
//      the proportions best; as wide as a share of the cabin, and never past
//      where the skin turns away to the side.
//   4. The side windows: from the front pillar to the rear one, split by length.
//      The last one ends by the car itself: beside the rear window's side, a
//      pillar before it, on a flat back running out in a point.
// Where one of these gives no sense there is no suggestion; without a place for
// side windows there is no closed cabin, so nothing at all.
#include "windowguess.h"
#include "stopjob.h"

#include <algorithm>
#include <cmath>
#include <functional>
#include <numeric>
#include <optional>


#undef near
#undef far

namespace anvil {
namespace {

using V2 = std::array<double, 2>;
using Row = std::vector<double>;
constexpr int N = 400;            // cells over the length
constexpr double h = 1.0 / N;
constexpr double kNo = -9;        // nothing met there (on the maps that keep a height for it)
constexpr double kRad = 3.14159265358979323846 / 180;

/** No window here; why, for who reads along in a debugger. */
struct No { const char* why; };

/** The proportions: heights from the belt line (0) to the roof (1), each with how far it may stray. */
struct Proportions {
  double top, topBy, bottom, bottomBy;
  double length, lengthBy, longer;  // over the car's length; by how much more it may be longer than shorter
  double flattest, steepest;        // degrees
  double wide;                      // over the cabin's width
  double yaw;                       // the skin has turned away to the side (degrees)
};
constexpr Proportions kFront{.87, .07, .04, .05, .15, .6, 1, 16, 78, .90, 50};
constexpr Proportions kRear{.80, .09, .17, .10, .14, .45, 1.6, 8, 92, .82, 38};
constexpr double kHatch = .93;    // the rear window's width on a steep back
constexpr double kBehind = .020, kBehindHatch = .055;  // the pillar between the last side window and the rear window: on a flat back, on a steep one
constexpr double kPoint = .30;    // how far down the rear window a side window that runs out in a point goes
constexpr double kLevel = .026;   // the last side window's top keeps at least this much before it turns down
constexpr double kTwo = .25, kThree = .48;  // side glass from this length on: two windows, three

double degrees(double rise, double run) { return std::atan2(rise, run) / kRad; }
double clampTo(double v, double a, double b) { return std::min(std::max(v, a), b); }
double quantile(Row v, double part) {
  v.erase(std::remove_if(v.begin(), v.end(), [](double x) { return !std::isfinite(x); }), v.end());
  if (v.empty()) return NAN;
  std::sort(v.begin(), v.end());
  const double at = part * (v.size() - 1);
  const size_t i = size_t(at);
  return i + 1 < v.size() ? v[i] + (v[i + 1] - v[i]) * (at - i) : v[i];
}
double median(Row v) { return quantile(std::move(v), .5); }

/** Values over a grid of nx by ny cells; NaN: nothing there. */
struct Map {
  int nx = 0, ny = 0;
  Row v;
  Map() = default;
  Map(int x, int y, double fill = NAN) : nx(x), ny(y), v(size_t(x) * y, fill) {}
  double& operator()(int i, int j) { return v[size_t(i) * ny + j]; }
  double operator()(int i, int j) const { return v[size_t(i) * ny + j]; }
  /** Between the cells; x and y in cells. */
  double at(double x, double y) const {
    x = clampTo(x, 0, nx - 1.001), y = clampTo(y, 0, ny - 1.001);
    const int i = int(x), j = int(y);
    const double u = x - i, w = y - j;
    return (*this)(i, j) * (1 - u) * (1 - w) + (*this)(i + 1, j) * u * (1 - w) + (*this)(i, j + 1) * (1 - u) * w + (*this)(i + 1, j + 1) * u * w;
  }
  /** How it rises along x or y, in degrees. */
  Map slope(bool alongX) const {
    Map o(nx, ny);
    for (int i = 0; i < nx; ++i)
      for (int j = 0; j < ny; ++j) {
        const int a = alongX ? std::max(0, i - 1) : i, b = alongX ? std::min(nx - 1, i + 1) : i, c = alongX ? j : std::max(0, j - 1), d = alongX ? j : std::min(ny - 1, j + 1);
        o(i, j) = std::atan(((*this)(b, d) - (*this)(a, c)) / ((b - a + d - c) * h)) / kRad;
      }
    return o;
  }
};
/** Smoothed over k cells; what is not there does not count. */
Map soft(const Map& m, int k) {
  Row g(6 * k + 1);
  for (int e = -3 * k; e <= 3 * k; ++e) g[e + 3 * k] = std::exp(-.5 * e * e / double(k * k));
  Map a(m.nx, m.ny), w(m.nx, m.ny), o(m.nx, m.ny);
  parallelFor(0, m.nx, [&](int i) {
    for (int j = 0; j < m.ny; ++j) {
      double s = 0, n = 0;
      for (int e = std::max(-3 * k, -j); e <= std::min(3 * k, m.ny - 1 - j); ++e)
        if (std::isfinite(m(i, j + e))) s += g[e + 3 * k] * m(i, j + e), n += g[e + 3 * k];
      a(i, j) = s, w(i, j) = n;
    }
  });
  parallelFor(0, m.nx, [&](int i) {
    for (int j = 0; j < m.ny; ++j) {
      if (!std::isfinite(m(i, j))) continue;
      double s = 0, n = 0;
      for (int e = std::max(-3 * k, -i); e <= std::min(3 * k, m.nx - 1 - i); ++e) s += g[e + 3 * k] * a(i + e, j), n += g[e + 3 * k] * w(i + e, j);
      o(i, j) = s / n;
    }
  });
  return o;
}
/** The same along a line, its ends running on. */
Row soft(const Row& v, int k) {
  const int n = int(v.size());
  Row o(v.size());
  for (int i = 0; i < n; ++i) {
    double s = 0, w = 0;
    for (int e = -3 * k; e <= 3 * k; ++e) {
      const double g = std::exp(-.5 * e * e / double(k * k));
      s += g * v[size_t(std::clamp(i + e, 0, n - 1))], w += g;
    }
    o[i] = s / w;
  }
  return o;
}
/** The least (or the most) within k of each spot; past the ends lies `past`. */
Row reach(const Row& v, int k, bool least, double past) {
  const int n = int(v.size());
  Row o(v.size());
  for (int i = 0; i < n; ++i) {
    double b = i - k < 0 || i + k >= n ? past : v[i];
    for (int e = std::max(0, i - k); e <= std::min(n - 1, i + k); ++e) b = least ? std::min(b, v[e]) : std::max(b, v[e]);
    o[i] = b;
  }
  return o;
}
/** y at x on a line of points, x rising. */
double between(const Row& x, const Row& y, double at) {
  if (at <= x.front()) return y.front();
  if (at >= x.back()) return y.back();
  const size_t i = std::upper_bound(x.begin(), x.end(), at) - x.begin();
  const double d = x[i] - x[i - 1];
  return d > 0 ? y[i - 1] + (y[i] - y[i - 1]) * (at - x[i - 1]) / d : y[i];
}

/** A curve through points, of the least squares: c[0] + c[1] t + ..., t from the points' middle. */
struct Curve {
  double mid = 0;
  std::array<double, 4> c{0, 0, 0, 0};
  double operator()(double x) const {
    const double t = x - mid;
    return c[0] + t * (c[1] + t * (c[2] + t * c[3]));
  }
};
Curve through(const Row& x, const Row& y, int degree) {
  Curve o;
  if (x.empty()) return o;
  o.mid = std::accumulate(x.begin(), x.end(), 0.0) / x.size();
  double span = 1e-9;
  for (const double q : x) span = std::max(span, std::fabs(q - o.mid));
  const int n = degree + 1;
  std::array<std::array<double, 5>, 4> m{};
  for (size_t i = 0; i < x.size(); ++i) {
    std::array<double, 4> p{1, 0, 0, 0};
    for (int a = 1; a < n; ++a) p[a] = p[a - 1] * (x[i] - o.mid) / span;
    for (int a = 0; a < n; ++a) {
      for (int b = 0; b < n; ++b) m[a][b] += p[a] * p[b];
      m[a][4] += p[a] * y[i];
    }
  }
  for (int a = 0; a < n; ++a) {
    int best = a;
    for (int b = a + 1; b < n; ++b)
      if (std::fabs(m[b][a]) > std::fabs(m[best][a])) best = b;
    std::swap(m[a], m[best]);
    if (std::fabs(m[a][a]) < 1e-12) return Curve{o.mid, {std::accumulate(y.begin(), y.end(), 0.0) / y.size(), 0, 0, 0}};
    for (int b = 0; b < n; ++b) {
      if (b == a) continue;
      const double f = m[b][a] / m[a][a];
      for (int c = a; c < 5; ++c) m[b][c] -= f * m[a][c];
    }
  }
  double by = 1;
  for (int a = 0; a < n; ++a, by *= span) o.c[a] = m[a][4] / m[a][a] / by;
  return o;
}

bool within(const std::vector<V2>& l, double x, double y) {
  bool in = false;
  for (size_t i = 0, j = l.size() - 1; i < l.size(); j = i++)
    if ((l[i][1] > y) != (l[j][1] > y) && x < (l[j][0] - l[i][0]) * (y - l[i][1]) / (l[j][1] - l[i][1]) + l[i][0]) in = !in;
  return in;
}
/** Every cell of a map that lies in an outline (in cells). */
void inside(const Map& m, const std::vector<V2>& l, const std::function<void(int, int)>& each) {
  V2 a{1e9, 1e9}, b{-1e9, -1e9};
  for (const V2& p : l)
    for (int k = 0; k < 2; ++k) a[k] = std::min(a[k], p[k]), b[k] = std::max(b[k], p[k]);
  for (int i = std::max(0, int(a[0])); i <= std::min(m.nx - 1, int(b[0]) + 1); ++i)
    for (int j = std::max(0, int(a[1])); j <= std::min(m.ny - 1, int(b[1]) + 1); ++j)
      if (within(l, i, j)) each(i, j);
}
/** Whether an outline hangs over an edge or an arch: skin missing under it, or turned away. */
bool hangs(const Map& m, const std::vector<V2>& l) {
  int all = 0, bad = 0;
  inside(m, l, [&](int i, int j) {
    ++all;
    if (i < 1 || j < 1 || i + 1 >= m.nx || j + 1 >= m.ny) { ++bad; return; }
    const double steep = std::hypot(m(i + 1, j) - m(i - 1, j), m(i, j + 1) - m(i, j - 1)) / (2 * h);
    bad += !(steep < std::tan(72 * kRad));
  });
  return !all || bad > .02 * all;
}

// ---------------------------------------------------------------- the body

/** The body seen from above and from its sides, the nose at x = 0. */
struct Body {
  const RayCaster& cast;
  double L, x0, way;     // the length; the nose; which way the tail lies
  double W, H, z0;       // over the length (z0 in mm: the underside)
  int ny, nz;
  Map top;               // heights from above; y = (j - ny) h
  Map side;              // how far out the flank is, both sides' middle, without what stands on it; z = j h
  Map lean, turn;        // of it: how it leans in towards the roof, how it turns in towards the tail (degrees)
  Map knob;              // 1 where something stands on a flank (a mirror)
  Row line;              // the middle line's height

  Vec3 world(const Vec3& p) const { return {x0 + way * p[0] * L, p[1] * L, z0 + p[2] * L}; }
  Vec3 turned(const Vec3& d) const { return {way * d[0], d[1], d[2]}; }
  /** How far a ray goes (over the length); infinity: past everything. */
  double shoot(const Vec3& from, const Vec3& dir) const { return cast.first(world(from), turned(dir)) / L; }
  /** The same past what floats before `least` (a wing over the rear window): through it, and on to the next skin. */
  double shoot(const Vec3& from, const Vec3& dir, double least) const {
    const Vec3 o = world(from), d = turned(dir);
    double t = 0;
    for (int n = 0; n < 24; ++n) {
      t += cast.first({o[0] + d[0] * t, o[1] + d[1] * t, o[2] + d[2] * t}, d);
      // (the way out of something is no skin)
      if (!std::isfinite(t) || (t / L > least && n % 2 == 0)) break;
      t += 1e-5 * L;
    }
    return t / L;
  }

  Body(const RayCaster& c, const Vec3& lo, const Vec3& hi, double width, bool flip) : cast(c) {
    L = hi[0] - lo[0], x0 = flip ? hi[0] : lo[0], way = flip ? -1 : 1, z0 = lo[2];
    W = width / L, H = (hi[2] - lo[2]) / L;
    const double half = std::max(hi[1], -lo[1]) / L;
    ny = int(std::ceil(half / h)) + 2, nz = int(std::ceil(H / h)) + 3;
    const auto X = [](int i) { return clampTo(i * h, 2e-5, 1 - 2e-5); };  // (on the car's very ends a ray may slip past)
    top = Map(N + 1, 2 * ny + 1, kNo);
    Map left(N + 1, nz), right(N + 1, nz);
    parallelFor(0, N + 1, [&](int i) {
      for (int j = 0; j <= 2 * ny; ++j) {
        const double t = shoot({X(i), (j - ny) * h, H + .01}, {0, 0, -1});
        if (std::isfinite(t)) top(i, j) = H + .01 - t;
      }
      for (int j = 0; j < nz; ++j)
        for (const double s : {-1.0, 1.0}) {
          const double t = shoot({X(i), s * (half + .01), j * h}, {0, -s, 0});
          if (std::isfinite(t)) (s < 0 ? left : right)(i, j) = half + .01 - t;
        }
    });
    knob = Map(N + 1, nz, 0);
    bare(left), bare(right);
    side = Map(N + 1, nz);
    for (size_t k = 0; k < side.v.size(); ++k) side.v[k] = (left.v[k] + right.v[k]) / 2;
    side = soft(side, 2);
    for (double& v : side.v)
      if (v < 0) v = NAN;
    lean = side.slope(false), turn = side.slope(true);
    for (double& v : lean.v) v = -v;
    Row m(N + 1);
    for (int i = 0; i <= N; ++i) m[i] = median(Row(&top(i, ny - 12), &top(i, ny + 12) + 1));
    line = lineOf(std::move(m));
  }
  /** Takes away what stands on a flank and is small both ways (mirrors, handles), and marks where it was. */
  void bare(Map& m) {
    constexpr int k = 17;  // half of 11 mm on a car of 128
    Map a(m.nx, m.ny), b(m.nx, m.ny);
    const auto open = [&](Row r) {
      for (double& v : r)
        if (!std::isfinite(v)) v = kNo;
      return reach(reach(r, k, true, kNo), k, false, kNo);
    };
    parallelFor(0, m.nx, [&](int i) {
      const Row o = open(Row(&m(i, 0), &m(i, 0) + m.ny));
      for (int j = 0; j < m.ny; ++j) a(i, j) = o[j];
    });
    parallelFor(0, m.ny, [&](int j) {
      Row r(m.nx);
      for (int i = 0; i < m.nx; ++i) r[i] = m(i, j);
      r = open(std::move(r));
      for (int i = 0; i < m.nx; ++i) b(i, j) = r[i];
    });
    for (int i = 0; i < m.nx; ++i)
      for (int j = 0; j < m.ny; ++j) {
        const double o = std::max(a(i, j), b(i, j));
        if (!(m(i, j) - o > 1.0 / 128) || o < .03) continue;
        m(i, j) = o;
        for (int p = std::max(0, i - 3); p <= std::min(m.nx - 1, i + 3); ++p)
          for (int q = std::max(0, j - 3); q <= std::min(m.ny - 1, j + 3); ++q) knob(p, q) = 1;
      }
  }
  // A wing, a scoop, a tail lip or a roll bar is shorter than any roof: what stands up for less than a tenth of the length goes.
  static Row lineOf(Row m) {
    Row x, z;
    for (int i = 0; i <= N; ++i)
      if (m[i] > -1) x.push_back(i), z.push_back(m[i]);
    if (x.empty()) throw No{"nothing along the middle"};
    for (int i = 0; i <= N; ++i) m[i] = between(x, z, i);
    constexpr int k = N / 20;
    Row o = reach(reach(m, k, true, kNo), k, false, kNo);
    const double a = o[k], b = o[N - k];
    for (int i = 0; i < k; ++i) o[i] = std::min(m[i], a), o[N - i] = std::min(m[N - i], b);
    for (int i = 0; i <= N; ++i)
      if (m[i] - o[i] > .012) m[i] = o[i];
    return soft(m, 2);
  }
};

/** What the middle line and the flank tell of the cabin. */
struct Cabin {
  double top = 0;               // the roof's height
  double foot = 0, footz = 0;   // where the windscreen's slope begins
  double head = 0;              // where it would meet the roof
  double angle = 0;             // its steepness
  int f = 0, r = 0;             // the roof, from cell to cell
  bool shoulder = false;
  double belt = 0, high = 0;    // the belt line; from there to the roof
  double least = 5;             // how much the flank leans in at its most upright
};
// No bonnet to be seen: bonnet and windscreen in one line, as on a people carrier. The foot then lies at the usual height of a belt line.
Cabin oneBox(const Body& b, Cabin c) {
  const Row& P = b.line;
  const double z = .60 * b.H;
  const auto over = [&](double v) {
    for (int i = 0; i <= c.f; ++i)
      if (P[i] >= v) return i;
    throw No{"no slope up to the roof"};
  };
  if (c.top - z < .07) throw No{"no bonnet with a slope behind it"};
  const int i = over(z), j = over(z + .75 * (c.top - z));
  const double a = degrees(P[j] - P[i], std::max(j - i, 1) * h);
  if (!(a > 20 && a < 62) || i < .05 * N || (c.r - c.f) * h < .12) throw No{"no bonnet with a slope behind it"};
  c.foot = i * h, c.footz = z, c.head = i * h + (c.top - z) / std::tan(a * kRad), c.angle = a;
  return c;
}
/** Bonnet, foot of the windscreen, roof. */
Cabin profile(Body& b, bool scoop = false) {
  const Row& P = b.line;
  Cabin c;
  c.top = *std::max_element(P.begin() + int(.15 * N), P.begin() + int(.97 * N));
  c.f = -1;
  for (int i = N / 10 + 1; i <= N; ++i)
    if (P[i] >= c.top - .02 * b.H) c.f = c.f < 0 ? i : c.f, c.r = i;
  if (c.f < 0) throw No{"no roof"};
  // The deepest hollow under the straight lines from the bonnet to the front of the roof (not the one before the nose of a
  // car that stands on a plate).
  std::vector<int> hull{0};
  for (int i = 1; i <= c.f; ++i) {
    while (hull.size() > 1) {
      const int p = hull[hull.size() - 2], q = hull.back();
      if ((P[q] - P[p]) * (i - q) > (P[i] - P[q]) * (q - p)) break;
      hull.pop_back();
    }
    hull.push_back(i);
  }
  double deep = 0;
  int at = 0;
  for (size_t k = 0; k + 1 < hull.size(); ++k) {
    const int a = hull[k], e = hull[k + 1];
    if (e - a < 8) continue;
    const double lie = std::cos(std::atan2(P[e] - P[a], (e - a) * h));
    double most = -1;
    int best = a;
    for (int i = a; i <= e; ++i) {
      const double g = (P[a] + (P[e] - P[a]) * (i - a) / (e - a) - P[i]) * lie;
      if (g > most) most = g, best = i;
    }
    if (most > deep && c.top - P[best] > .05 && best > .06 * N && P[best] > .25 * b.H) deep = most, at = best;
  }
  if (deep < .006) return oneBox(b, c);
  if (*std::max_element(P.begin(), P.begin() + at + 1) - P[at] > .03) {
    if (scoop) throw No{"a deep dip before the slope: an open car"};
    // A scoop stands in the middle of the bonnet only, the edge of a cockpit runs right across: beside it the bonnet tells.
    const int a = int(.2 * b.W / h), e = int(.3 * b.W / h);
    for (int i = 0; i <= at; ++i) {
      const double beside = (median(Row(&b.top(i, b.ny - e), &b.top(i, b.ny - a) + 1)) + median(Row(&b.top(i, b.ny + a), &b.top(i, b.ny + e) + 1))) / 2;
      if (beside > 0 && b.line[i] - beside > .012) b.line[i] = beside;
    }
    return profile(b, true);
  }
  // The slope, and where its line meets the bonnet and the roof.
  Row z, x;
  for (int i = at; i <= c.f; ++i)
    if (P[i] > P[at] + .25 * (c.top - P[at]) && P[i] < P[at] + .72 * (c.top - P[at])) z.push_back(P[i]), x.push_back(i * h);
  if (z.size() < 2) {
    z.clear(), x.clear();
    for (int i = std::max(at, c.f - 2); i <= c.f; ++i) z.push_back(P[i]), x.push_back(i * h);
  }
  const Curve up = through(z, x, 1);
  c.angle = degrees(1, std::max(up.c[1], 1e-3));
  Row bx, bz;
  for (int i = std::max(0, at - N / 10); i < std::max(2, at - N / 50); ++i) bx.push_back(i * h), bz.push_back(P[i]);
  const Curve bonnet = bx.size() > 4 ? through(bx, bz, 1) : Curve{0, {P[at], 0, 0, 0}};
  double v = P[at];
  for (int k = 0; k < 20; ++k) v = clampTo(bonnet(up(v)), P[at] - .02, P[at] + .02);
  c.foot = clampTo(up(v), at * h - .03, at * h + .03);
  c.footz = P[size_t(std::lround(clampTo(c.foot, 0, 1) * N))];
  c.head = up(c.top);
  return c;
}
/** Checks that there is a whole roof as wide as a car's, and finds the belt line. */
Cabin cabinOf(Body& b) {
  Cabin c = profile(b);
  const Row& P = b.line;
  const double rise = c.top - c.footz;
  if ((c.r - c.f) * h < .03) throw No{"no roof"};
  if (*std::min_element(P.begin() + c.f, P.begin() + c.r + 1) < c.top - .05 * b.H - .01) throw No{"the roof is broken: an open car"};
  if (rise < .055) throw No{"too low for a cabin"};
  const int k = std::min(b.ny, int(.27 * b.W / h));
  int low = 0, all = 0;
  for (int i = c.f; i <= c.r; ++i)
    for (int j = b.ny - k; j <= b.ny + k; ++j) ++all, low += c.top - b.top(i, j) > .35 * rise;
  if (low > .12 * all) throw No{"nothing as wide as a roof up there"};
  const int x0 = int((c.head + .02) * N), x1 = std::min(N, std::max(int(std::min({c.head + .30, c.r * h + .05, .9}) * N), x0 + 8));
  if (x0 < 0 || x0 >= x1) throw No{"no roof behind the slope"};
  // How the flank leans in, height by height: most at the shoulder, least where the glass goes.
  Row lean(b.nz, 90);
  for (int j = 0; j < b.nz; ++j) {
    Row l;
    for (int i = x0; i < x1; ++i) l.push_back(std::isfinite(b.lean(i, j)) ? b.lean(i, j) : 90);
    lean[j] = median(l);
  }
  int s0 = -1, s1 = -1, u1 = -1;
  c.least = 90;
  bool upright = false;
  for (int j = 0; j < b.nz; ++j) {
    const double z = j * h;
    if (z > c.footz - .3 * rise && z < c.footz + .35 * rise) s0 = s0 < 0 ? j : s0, s1 = j;
    if (z > c.footz + .1 * rise && z < c.top - .25 * rise) u1 = j, upright = true, c.least = std::min(c.least, lean[j]);
  }
  if (!upright || s0 < 0) throw No{"too low for a cabin"};
  c.belt = c.footz + .08 * rise;
  const int j = int(std::max_element(lean.begin() + s0, lean.begin() + s1 + 1) - lean.begin());
  const double least = *std::min_element(lean.begin() + std::min(j, u1), lean.begin() + u1 + 1);
  if (j < s1 && lean[j] - least > 8) {
    int n = j;
    while (lean[n] > least + .6 * (lean[j] - least)) ++n;
    c.shoulder = true, c.belt = n * h;
  }
  c.belt = clampTo(c.belt, c.footz - .22 * rise, c.footz + .25 * rise), c.high = c.top - c.belt;
  Row half;
  for (int i = x0; i < x1; ++i) half.push_back(b.side(i, int((c.belt + .35 * c.high) / h)));
  if (!(median(half) >= .27 * b.W)) throw No{"the cabin is too narrow"};
  return c;
}

// ---------------------------------------------------------------- outlines

/** An outline with rounded corners. */
struct Outline {
  std::vector<V2> line;   // as it is drawn
  std::vector<V2> point;  // each corner, and the middle of the side after it
  Row round;              // per point: how far before and past a corner its rounding starts; 0 at a middle
};
/** Corners in turn, how far the side after each bows out at its middle, and the rounding at each. */
Outline rounded(const std::vector<V2>& corner, const Row& bow, const Row& round) {
  const size_t k = corner.size();
  constexpr int kStep = 40;
  std::vector<std::vector<V2>> side(k);
  std::vector<Row> run(k);
  for (size_t i = 0; i < k; ++i) {
    const V2 &a = corner[i], &c = corner[(i + 1) % k];
    const V2 d{c[0] - a[0], c[1] - a[1]};
    const double l = std::max(1e-9, std::hypot(d[0], d[1]));
    for (int s = 0; s <= kStep; ++s) {
      const double u = double(s) / kStep, o = bow[i] * 4 * u * (1 - u) / l;
      side[i].push_back({a[0] + d[0] * u + d[1] * o, a[1] + d[1] * u - d[0] * o});
      run[i].push_back(s ? run[i].back() + std::hypot(side[i][s][0] - side[i][s - 1][0], side[i][s][1] - side[i][s - 1][1]) : 0);
    }
  }
  const auto on = [&](size_t i, double at) {
    Row x, y;
    for (const V2& p : side[i]) x.push_back(p[0]), y.push_back(p[1]);
    return V2{between(run[i], x, at), between(run[i], y, at)};
  };
  Row cut(k);
  for (size_t i = 0; i < k; ++i) {
    const size_t p = (i + k - 1) % k;
    const V2 &c = corner[i], &a = side[p][kStep - 4], &e = side[i][4];
    const V2 u{a[0] - c[0], a[1] - c[1]}, v{e[0] - c[0], e[1] - c[1]};
    const double cs = (u[0] * v[0] + u[1] * v[1]) / std::max(1e-12, std::hypot(u[0], u[1]) * std::hypot(v[0], v[1]));
    cut[i] = std::min({round[i] / std::tan(std::max(.05, std::acos(clampTo(cs, -1, 1)) / 2)), .42 * run[p].back(), .42 * run[i].back()});
  }
  Outline o;
  std::vector<V2>& out = o.line;
  for (size_t i = 0; i < k; ++i) {
    o.point.insert(o.point.end(), {corner[i], side[i][kStep / 2]}), o.round.insert(o.round.end(), {cut[i], 0});
    const size_t p = (i + k - 1) % k;
    const V2 a = on(p, run[p].back() - cut[i]), e = on(i, cut[i]), &c = corner[i];
    for (int s = 0; s <= 8; ++s) {
      const double u = s / 8.0, wa = (1 - u) * (1 - u), wc = 1.5 * u * (1 - u), we = u * u;
      out.push_back({(wa * a[0] + wc * c[0] + we * e[0]) / (wa + wc + we), (wa * a[1] + wc * c[1] + we * e[1]) / (wa + wc + we)});
    }
    const double from = cut[i], to = run[i].back() - cut[(i + 1) % k];
    const int steps = std::max(4, int(std::ceil((to - from) / .004)));
    for (int s = 1; s < steps; ++s) out.push_back(on(i, from + (to - from) * s / steps));
  }
  return o;
}

// ---------------------------------------------------------------- the windscreen and the rear window

/** The middle line as points at even steps, always running down away from the roof, with its fall in degrees. */
struct Path {
  std::vector<V2> p;
  Row fall;
};
Path pathOf(const Body& b, int from, int to, bool forwards) {
  std::vector<V2> q;
  for (int i = from; i <= to; ++i) q.push_back({i * h, b.line[i]});
  if (to == N) q.push_back({1, 0});  // (and down the tail)
  if (forwards) std::reverse(q.begin(), q.end());
  Row run{0}, x{q[0][0]}, z{q[0][1]};
  for (size_t i = 1; i < q.size(); ++i) run.push_back(run.back() + std::hypot(q[i][0] - q[i - 1][0], q[i][1] - q[i - 1][1])), x.push_back(q[i][0]), z.push_back(q[i][1]);
  Path o;
  Row sx, sz;
  for (double s = 0; s < run.back(); s += h) o.p.push_back({between(run, x, s), between(run, z, s)}), sx.push_back(o.p.back()[0]), sz.push_back(o.p.back()[1]);
  sx = soft(sx, 3), sz = soft(sz, 3);
  const int n = int(o.p.size());
  for (int i = 0; i < n; ++i) {
    const int a = std::max(0, i - 1), e = std::min(n - 1, i + 1);
    o.fall.push_back(degrees(sz[a] - sz[e], std::fabs(sx[e] - sx[a])));
  }
  return o;
}
/** The stretch of the path that suits the proportions best. */
struct Stretch {
  double cost = 1e9;
  V2 a{}, b{};       // its upper and its lower end
  double angle = 0;
};
Stretch fit(const Path& s, const Proportions& F, const Cabin& c, double foot) {
  Stretch best;
  const auto sq = [](double x) { return x * x; };
  const auto high = [&](int i) { return (s.p[i][1] - foot) / (c.top - foot); };
  const int n = int(s.p.size());
  for (int i = 0; i < n; ++i) {
    if (!(high(i) > .5 && high(i) < .985)) continue;
    for (int j = i + 9; j < n; ++j) {
      if (!(high(j) > -.12 && high(j) < .55)) continue;
      const V2 &a = s.p[i], &e = s.p[j], d{e[0] - a[0], e[1] - a[1]};
      const double l = std::hypot(d[0], d[1]), t = degrees(-d[1], std::fabs(d[0]));
      if (!(t >= F.flattest && t <= F.steepest) || l > 2 * F.length) continue;
      const double g = std::log(l / F.length);
      double cost = sq((high(i) - F.top) / F.topBy) + sq((high(j) - F.bottom) / F.bottomBy) + sq(g / (g > 0 ? F.lengthBy * F.longer : F.lengthBy));
      // (its ends still on the slope, and no break to a much steeper tail)
      cost += sq(std::max(0.0, .55 - s.fall[i] / t) / .2) + sq(std::max(0.0, .55 - s.fall[j] / t) / .2) + sq(std::max(0.0, s.fall[j] - t - 12) / 8);
      // (and straight in between)
      double bow = 0;
      for (const double f : {.25, .5, .75}) {
        const V2& q = s.p[size_t(std::lround(i + (j - i) * f))];
        bow = std::max(bow, std::fabs(d[0] * (a[1] + d[1] * f - q[1]) - d[1] * (a[0] + d[0] * f - q[0])) / l);
      }
      cost += sq(bow / l / .05);
      if (cost < best.cost) best = {cost, a, e, t};
    }
  }
  if (best.cost > 60) throw No{"no slope that suits"};
  return best;
}

struct Pane {
  WindowGuess w;
  std::vector<Vec3> at;   // the outline in parts of the length
  double headHalf = 0;    // half its width at the top
};
Vec3 middleOf(const std::vector<Vec3>& l) {
  Vec3 m{0, 0, 0};
  for (const Vec3& p : l)
    for (int k = 0; k < 3; ++k) m[k] += p[k] / l.size();
  return m;
}
/** Square to a closed line, twice its area long; the line runs counter-clockwise seen from there. */
Vec3 squareTo(const std::vector<Vec3>& l) {
  Vec3 n{0, 0, 0};
  for (size_t i = 0, j = l.size() - 1; i < l.size(); j = i++)
    for (int e = 0; e < 3; ++e) n[e] += l[j][(e + 1) % 3] * l[i][(e + 2) % 3] - l[j][(e + 2) % 3] * l[i][(e + 1) % 3];
  return n;
}
/** A windscreen or a rear window: its plane through the two ends of the stretch, its sides from the cabin's width. */
Pane centrePane(const Body& b, const Cabin& c, const Stretch& s, const Proportions& F, bool rear) {
  const V2 &A = s.a, &B = s.b;
  const double l = std::hypot(A[0] - B[0], A[1] - B[1]), dx = (A[0] - B[0]) / l, dz = (A[1] - B[1]) / l;
  V2 n{dz, -dx};
  if (n[0] * (rear ? 1 : -1) + n[1] < 0) n = {-n[0], -n[1]};
  // Looked at squarely: v up the slope from its lower end, u = y.
  const int m = int(.05 / h), nv = int(l / h) + 2 * m + 2;
  const double far = 1;
  Map seen(2 * b.ny + 1, nv);
  const auto spot = [&](double y, double v, double w) { return Vec3{B[0] + v * dx + w * n[0], y, B[1] + v * dz + w * n[1]}; };
  parallelFor(0, seen.nx, [&](int i) {
    for (int j = 0; j < nv; ++j) {
      const double w = far - b.shoot(spot((i - b.ny) * h, (j - m) * h, far), {-n[0], 0, -n[1]}, far - .06);
      if (w > -.12) seen(i, j) = w;
    }
  });
  Map even(seen.nx, nv);
  for (int i = 0; i < seen.nx; ++i)
    for (int j = 0; j < nv; ++j) even(i, j) = (seen(i, j) + seen(seen.nx - 1 - i, j)) / 2;
  const Map skin = soft(even, 2), yaw = skin.slope(true);
  // Half its width at a height: a share of the cabin's there, but not past where the skin turns away to the side.
  const double wide = rear ? F.wide + (kHatch - F.wide) * clampTo((s.angle - 32) / 10, 0, 1) : F.wide;
  const int x0 = std::max(0, int((A[0] - (rear ? .12 : -.03)) * N)), x1 = std::min(N, int((A[0] + (rear ? 0 : .18)) * N));
  const auto half = [&](double f) {
    const double z = clampTo(B[1] + (A[1] - B[1]) * f, c.belt + .06 * c.high, c.top - (rear ? .35 : .18) * c.high);
    Row q;
    for (int i = x0; i <= x1; ++i) q.push_back(b.side(i, int(std::lround(z / h))));
    const double cabin = median(q), w = std::isfinite(cabin) ? wide * cabin : .3 * b.W;
    const int j = int(std::lround(m + l * f / h));
    for (int i = 0; i <= b.ny; ++i)
      if (i * h > .35 * w && !(std::fabs(yaw(b.ny + i, j)) <= F.yaw)) return std::min(w, i * h * .97);
    return w;
  };
  const double w0 = half(.08), w1 = half(.92), wm = half(.5);
  double wb = w0 + (w0 - w1) * .095, wt = w1 - (w0 - w1) * .095;
  wt = std::min(wt, wb * 1.02), wb = std::min(wb, wt * 1.45);
  if (std::min(wt, wb) < .05) throw No{"too narrow"};
  // Its edges run level round the body: towards the sides they fall a little. (On a flat slope a level line runs off sideways: there an edge goes straight across.)
  const double much = clampTo((degrees(std::fabs(dz), std::fabs(dx)) - 20) / 25, 0, 1);
  const auto cell = [&](double y, double v) { return V2{y / h + b.ny, v / h + m}; };
  const auto height = [&](double y, double v) { const V2 q = cell(y, v); return skin.at(q[0], q[1]) * n[1] + v * dz; };
  const auto level = [&](double v, double w, double drop) {
    Row x, z;
    for (double q = v - .035; q <= v + .0351; q += h / 2)
      if (const double e = height(w, q); std::isfinite(e)) x.push_back(q), z.push_back(e);
    if (x.size() < 5) return v;
    const Curve k = through(x, z, 1);
    if (!(k.c[1] > .1)) return v;
    const double r = k.mid + (height(0, v) - drop - k.c[0]) / k.c[1];
    return std::isfinite(r) ? v + much * clampTo(r - v, -.02, .02) : v;
  };
  const double ct = level(l, .9 * wt, .035 * c.high), cb = level(.15 * l, .9 * wb, .03 * c.high) - .15 * l, bulge = clampTo(wm - (wb + wt) / 2, -.004, .006);
  // (a flat rear window's lower corners stay over the belt line: past it they run down the haunches, or into a spoiler's feet)
  double up = 0;
  if (rear && s.angle < 60)
    while (up < .25 * l && spot(wb, cb + up, skin.at(cell(wb, cb + up)[0], cell(wb, cb + up)[1]))[2] < c.belt + .06 * c.high) up += .001;
  const Outline flat = rounded({{-wb, cb + up}, {wb, cb + up}, {wt, ct}, {-wt, ct}}, {cb, bulge, l - ct, bulge}, rear ? Row{.018, .018, .018, .018} : Row{.014, .014, .017, .017});
  std::vector<V2> cells;
  Pane o;
  const auto laid = [&](const V2& q) {
    const V2 e = cell(q[0], q[1]);
    const double w = skin.at(e[0], e[1]);
    if (!std::isfinite(w)) throw No{"it hangs over an edge"};
    return spot(q[0], q[1], w);
  };
  for (const V2& q : flat.line) cells.push_back(cell(q[0], q[1])), o.at.push_back(laid(q));
  for (const V2& q : flat.point) o.w.clean.points.push_back(laid(q));
  o.w.clean.rounds = flat.round;
  if (hangs(skin, cells)) throw No{"it hangs over an edge"};
  o.w.kind = rear ? 'b' : 'f', o.w.normal = {n[0], 0, n[1]}, o.headHalf = wt;
  return o;
}

// ---------------------------------------------------------------- the side windows

/** An edge that stands up: x at a height. */
struct Post {
  double x = 0, z = 0, by = 0;  // at z it is at x, and it goes back `by` for each part up
  double operator()(double at) const { return x + by * (at - z); }
};
std::vector<Pane> sidePanes(const Body& b, const Cabin& c, const Pane& screen, const std::optional<Stretch>& rear, const Pane* back, const GuessRules& rules) {
  const double zb = c.belt, Hc = c.high, pillar = rules.pillar;
  // The front edge: beside the windscreen's own side.
  double lo = 1e9, hi = -1e9, wide = 0;
  for (const Vec3& p : screen.at) lo = std::min(lo, p[2]), hi = std::max(hi, p[2]), wide = std::max(wide, -p[1]);
  Row ez, ex;
  for (const Vec3& p : screen.at)
    if (p[1] < 0 && p[1] < -wide + (wide - screen.headHalf) * (p[2] - lo) / (hi - lo) + .012) ez.push_back(p[2]), ex.push_back(p[0]);
  if (ez.size() < 2) throw No{"the front pillar makes no sense"};
  const Curve edge = through(ez, ex, 1);
  Post front{edge.c[0] + 1.75 * std::min(pillar, rules.usual), edge.mid, edge.c[1]};
  if (!(front.by >= 0 && front.by < 6 && front(zb) > 0 && front(zb) < .9)) throw No{"the front pillar makes no sense"};
  // The rear edge: half way down the rear window, a pillar before it.
  double xe = std::min(c.r * h, .97) - .07, lean = .15, run = 0, head = 0;
  if (rear) head = rear->a[0], xe = head + .5 * (rear->b[0] - head) - .040, run = xe - head, lean = std::min(.45, .5 / std::tan(std::min(rear->angle, 88.0) * kRad));
  // The top edge: where the flank turns over into the roof, always a rail below the roof (on a fastback the rail grows towards the tail).
  const int i0 = int(front(zb) * N), i1 = std::min(N, int(std::min(xe + .03, .97) * N));
  const auto under = [&](int i) {
    const double rail = .15 + std::max(0.0, pillar - rules.usual) / Hc + (rear && rear->angle < 45 ? .17 * clampTo((i * h - head + .10) / std::max(run + .10, .02), 0, 1) : 0);
    int j = int((zb + .3 * Hc) / h);
    while (j < b.nz && b.lean(i, j) < c.least + 27) ++j;
    return std::max(std::min({j * h - .01 * Hc, b.line[i] - rail * Hc, zb + .86 * Hc}), zb + .12 * Hc);
  };
  Row tx, tz;
  for (int i = i0; i <= i1; ++i)
    if (i * h > front(zb + .6 * Hc)) tx.push_back(i * h), tz.push_back(under(i));
  if (tx.size() < 12) throw No{"no room for side windows"};
  const Curve rail = through(tx, tz, 3);
  const auto T = [&](double x) { return rail(clampTo(x, tx.front(), tx.back())); };
  // They end where the flank turns in towards the tail, and where half their height is left.
  for (int i = i0; i <= i1; ++i)
    if (i * h > front(zb + .3 * Hc) + .08 && !(std::fabs(b.turn(i, int((zb + .3 * Hc) / h))) < 32)) { xe = std::min(xe, i * h - .01); break; }
  size_t most = 0;
  for (size_t k = 0; k < tx.size(); ++k)
    if (T(tx[k]) > T(tx[most])) most = k;
  for (size_t k = most; k < tx.size(); ++k)
    if (T(tx[k]) - zb < .5 * (T(tx[most]) - zb)) { xe = std::min(xe, tx[k]); break; }
  // The belt under them follows the shoulder where there is one.
  double slope = 0;
  if (c.shoulder) {
    Row px, pz;
    const int a = int((zb - .12 * Hc) / h), e = int((zb + .16 * Hc) / h), u = int((zb + .5 * Hc) / h);
    for (int i = i0; i <= i1; i += 4) {
      int j = -1;
      for (int k = a; k < e; ++k)
        if (std::isfinite(b.lean(i, k)) && (j < 0 || b.lean(i, k) > b.lean(i, j))) j = k;
      if (j < 0) continue;
      double least = 90;
      for (int k = j; k < u; ++k)
        if (std::isfinite(b.lean(i, k))) least = std::min(least, b.lean(i, k));
      if (b.lean(i, j) - least < 6) continue;
      int n = j;
      while (n < u && b.lean(i, n) > least + .6 * (b.lean(i, j) - least)) ++n;
      px.push_back(i * h), pz.push_back(n * h);
    }
    if (px.size() > 8) {
      const Curve all = through(px, pz, 1);
      Row off;
      for (size_t k = 0; k < px.size(); ++k) off.push_back(std::fabs(all(px[k]) - pz[k]));
      const double usual = 2 * median(off) + 1e-9;
      Row qx, qz;
      for (size_t k = 0; k < px.size(); ++k)
        if (off[k] <= usual) qx.push_back(px[k]), qz.push_back(pz[k]);
      slope = clampTo(through(qx, qz, 1).c[1], -.03, .05);
    }
  }

  // Each window from its front and its rear edge, foot and top; none when they do not fit.
  const auto split = [&](int n, const auto& belt, const auto& onTop, const V2& a0, const V2& a1, double length) {
    std::vector<std::array<V2, 2>> edges{{a0, a1}};
    for (const double part : n == 1 ? Row{} : n == 2 ? Row{.60} : Row{.40, .76}) {
      const double x = a0[0] + length * part, z = belt(x), up = T(x) - z, gap = pillar / 2 + .0005;
      const V2 foot{x, z}, over{x + .1 * up, T(x + .1 * up)};
      for (const double s : {-gap, gap}) edges.push_back({V2{foot[0] + s, foot[1]}, V2{over[0] + s, over[1]}});
    }
    edges.push_back({V2{xe - lean * (belt(xe) - zb), belt(xe)}, onTop({xe, zb, -lean})});
    std::vector<Outline> out;
    for (size_t k = 0; k + 1 < edges.size(); k += 2) {
      const auto &[p, tp] = edges[k];
      const auto &[q, tq] = edges[k + 1];
      if (q[0] - p[0] < .02 || tq[1] - q[1] < .012) return std::vector<Outline>{};
      if (tq[0] < tp[0] + .012) {
        out.push_back(rounded({p, q, tp}, {0, 0, 0}, {.008, .008, .008}));
        continue;
      }
      const double mx = (tp[0] + tq[0]) / 2, l = std::hypot(tq[0] - tp[0], tq[1] - tp[1]);
      const double bow = clampTo((T(mx) - (tp[1] + tq[1]) / 2) * (tq[0] - tp[0]) / l, -.012, .02), r = std::min(.012, .35 * std::min(tq[1] - q[1], tp[1] - p[1]));
      out.push_back(rounded({p, q, tq, tp}, {0, 0, bow, 0}, {.7 * r, k + 2 == edges.size() ? r : .7 * r, r, r}));
    }
    return out;
  };
  const auto build = [&](const Post& f) {
    const double xm = (f(zb) + xe) / 2;
    const auto belt = [&](double x) { return zb + slope * (x - xm); };
    const auto onTop = [&](const Post& p) {
      double z = zb + .7 * Hc;
      for (int k = 0; k < 30; ++k) z = (z + T(p(z))) / 2;
      return V2{p(z), z};
    };
    const V2 a0{f(belt(f(zb))), belt(f(zb))}, a1 = onTop(f);
    const double length = xe - a0[0];
    if (length < .07 || a1[1] - a0[1] < .03) throw No{"no room for side windows"};
    // (too tight for so many: one less)
    for (int n = rules.sides ? rules.sides : length < kTwo ? 1 : length < kThree ? 2 : 3; n > 0; --n)
      if (const auto l = split(n, belt, onTop, a0, a1, length); !l.empty()) return l;
    throw No{"no room for side windows"};
  };
  const auto cells = [](std::vector<V2> l) {
    for (V2& p : l) p = {p[0] / h, p[1] / h};
    return l;
  };
  std::vector<Outline> flat;
  // The front and the rear pillar are never slimmer than asked.
  const auto apart = [&](const Outline& l, const Pane& o) {
    double least = 1e9;
    for (const V2& p : l.line) {
      const double y = -b.side.at(p[0] / h, p[1] / h);
      for (const Vec3& q : o.at) least = std::min(least, std::hypot(p[0] - q[0], y - q[1], p[1] - q[2]));
    }
    return least;
  };
  for (const double last = front.x + 2 * pillar;; front.x += .001) {
    try {
      flat = build(front);
      if (apart(flat.front(), screen) >= pillar) break;
    } catch (const No&) {
      // (under a lowered top there may be room further back only)
      if (pillar <= rules.usual || front.x > last) throw;
    }
  }
  while (back && apart(flat.back(), *back) < pillar) xe -= .001, flat = build(front);
  const auto knobs = [&](const Outline& l) {
    int n = 0;
    inside(b.knob, cells(l.line), [&](int i, int j) { n += b.knob(i, j) > 0; });
    return n;
  };
  const auto covered = [&] { return std::accumulate(flat.begin(), flat.end(), 0, [&](int n, const Outline& l) { return n + knobs(l); }) > 5; };
  // A mirror on the front corner: the front window starts behind it. (One further back stands where the window goes: no suggestion.)
  const double latest = front.x + .3 * (xe - front(zb));
  while (covered()) {
    if (front.x > latest) return {};
    front.x += .004;
    try {
      flat = build(front);
    } catch (const No&) {
      return {};
    }
  }
  // The last window's own end. Its top runs on under the roof, then beside the rear window's side, a pillar before it: on a steep back
  // down to the belt, on a flat one towards a point, cut off short and square.
  if (back) {
    double top = -1e9, foot = 1e9, most = 0;
    for (const Vec3& p : back->at) top = std::max(top, p[2]), foot = std::min(foot, p[2]), most = std::max(most, -p[1]);
    Row sz, sx;
    for (const Vec3& p : back->at)
      if (p[1] < 0 && p[1] < -most + (most - back->headHalf) * (p[2] - foot) / (top - foot) + .012) sz.push_back(p[2]), sx.push_back(p[0]);
    const Curve side = through(sz, sx, 1);
    const double steep = clampTo((rear->angle - 32) / 10, 0, 1), by = std::min(side.c[1], -.02);  // (it goes back `by` for each part up)
    const double before = std::max(pillar, (kBehind + (kBehindHatch - kBehind) * steep) * std::min(1.0, pillar / rules.usual)) * std::hypot(1, by);
    const V2 p = flat.back().point.front(), tp = flat.back().point[flat.back().point.size() - 2];
    const auto belt = [&](double x) { return zb + slope * (x - (front(zb) + xe) / 2); };
    const int from = int(tp[0] / h), till = std::min(N, std::max(from + 2, int(.97 * N)));
    // Where its rear edge would cut the top off at the very front, a short piece of top stays: the edge leans less, the pillar a little slimmer
    // up there, never slimmer than asked. (Else the window is a triangle, its top under the next one's.)
    const auto ahead = [&](double z, double gap) { return side.c[0] + by * (z - side.mid) - gap; };
    const double kz = under(std::min(N, int((tp[0] + kLevel) / h))), kx = std::min(tp[0] + kLevel, ahead(kz, pillar * std::hypot(1, by)));
    const double fx = ahead(p[1], before), more = std::max(0.0, kx - ahead(kz, before));
    const double leans = std::min((fx - ahead(kz, before) - more) / std::max(kz - p[1], .01), -by);
    const auto edge = [&](double x) { return more > 0 && leans > .02 ? p[1] + (fx - x) / leans : side.mid + (x + before - side.c[0]) / by; };
    Row high;
    for (int i = from; i <= till; ++i) high.push_back(std::max(std::min(under(i), edge(i * h)), zb - .1 * Hc));
    high = soft(high, 2);
    const auto C = [&](double x) {
      const double at = clampTo(x / h - from, 0, high.size() - 1.001);
      return high[size_t(at)] + (high[size_t(at) + 1] - high[size_t(at)]) * (at - int(at));
    };
    const double last = std::min(till * h, rear->a[0] + (kPoint + (1 - kPoint) * steep) * (rear->b[0] - rear->a[0]));
    double end = tp[0];  // (no sliver: on a flat back a short end stays)
    while (end < last && C(end) - belt(end) > .003 + .011 * (1 - steep) && std::fabs(b.turn(int(end / h), int((belt(end) + .2 * Hc) / h))) < 25) end += h / 2;
    for (; end > std::max(tp[0], p[0]) + .02; end -= h / 2) {
      const V2 k{end, C(end)};
      const double up = k[1] - belt(end), fall = clampTo((C(end - .01) - k[1]) / .01, 0, .6) * (1 - steep);
      std::vector<V2> corner{p, {up > .012 ? end - fall * up : end, belt(end)}};
      if (up > .012) corner.push_back(k);
      const V2 a = corner.back();
      // (a corner more where the top turns down, or bends too much for one curve)
      const double l = std::hypot(a[0] - tp[0], a[1] - tp[1]);
      const auto off = [&](double x) { return ((C(x) - tp[1]) * (a[0] - tp[0]) - (x - tp[0]) * (a[1] - tp[1])) / l; };
      const double mid = off((a[0] + tp[0]) / 2);
      double most = 0, bend = tp[0], rest = 0;
      for (double x = tp[0]; x < a[0]; x += h / 2) {
        const double u = (x - tp[0]) / (a[0] - tp[0]);
        if (off(x) > most) most = off(x), bend = x;
        rest = std::max(rest, std::fabs(off(x) - 4 * u * (1 - u) * mid));
      }
      const double turn = degrees(tp[1] - C(bend), bend - tp[0]), then = degrees(C(bend) - a[1], a[0] - bend);
      if (bend > tp[0] + .02 && (rest > .004 || then - turn > 20)) corner.push_back({bend, C(bend)});
      corner.push_back(tp);
      Row bow(corner.size(), 0), round(corner.size(), std::min(.012, .35 * (tp[1] - p[1])));
      round.front() *= .7;
      for (size_t i = up > .012 ? 2 : 1; i + 1 < corner.size(); ++i) {
        const V2 &c0 = corner[i], &c1 = corner[i + 1];
        bow[i] = clampTo((C((c0[0] + c1[0]) / 2) - (c0[1] + c1[1]) / 2) * (c0[0] - c1[0]) / std::hypot(c0[0] - c1[0], c0[1] - c1[1]), 0, .02);
      }
      Outline o = rounded(corner, bow, round);
      if (apart(o, *back) < pillar || hangs(b.side, cells(o.line)) || knobs(o) > 5) continue;
      flat.back() = std::move(o);
      break;
    }
  }
  std::vector<Pane> out;
  for (const Outline& l : flat) {
    if (hangs(b.side, cells(l.line))) throw No{"it hangs over an edge"};
    Pane o;
    const auto laid = [&](const V2& p) {
      const double y = b.side.at(p[0] / h, p[1] / h);
      if (!std::isfinite(y)) throw No{"it hangs over an edge"};
      return Vec3{p[0], -y, p[1]};
    };
    for (const V2& p : l.line) o.at.push_back(laid(p));
    for (const V2& p : l.point) o.w.clean.points.push_back(laid(p));
    o.w.clean.rounds = l.round;
    // (its facing: square to the outline's own plane)
    const Vec3 n = squareTo(o.at);
    const double s = std::sqrt(n[0] * n[0] + n[1] * n[1] + n[2] * n[2]) * (n[1] > 0 ? -1 : 1);
    o.w.kind = 's', o.w.normal = {n[0] / s, n[1] / s, n[2] / s};
    out.push_back(std::move(o));
  }
  return out;
}

// ---------------------------------------------------------------- all together

struct Guess {
  std::vector<Pane> panes;
  double nose = 0;  // how much this way round looks like nose first
};
Guess guessOf(Body& b, const GuessRules& rules) {
  const Cabin c = cabinOf(b);
  Guess g;
  const Path up = pathOf(b, std::max(0, int((c.foot - .05) * N)), std::min(N, int(std::max(c.head + .05, c.f * h + .03) * N)), true);
  Stretch front = fit(up, kFront, c, c.footz);
  // (a wide pillar leaves as much more over them)
  const auto lower = [&](Stretch& s) {
    const double l = std::hypot(s.b[0] - s.a[0], s.b[1] - s.a[1]), d = clampTo(rules.pillar - rules.usual, 0, std::max(0.0, l - .07)) / l;
    for (int k = 0; k < 2; ++k) s.a[k] += (s.b[k] - s.a[k]) * d;
  };
  std::optional<Stretch> rear;
  std::optional<Pane> back;
  const double behind = std::max(c.head + .02, front.a[0] + .03);
  lower(front);
  const Pane screen = centrePane(b, c, front, kFront, false);
  g.panes.push_back(screen);
  try {
    Stretch s = fit(pathOf(b, std::min(N - 1, int(behind * N)), N, false), kRear, c, c.belt);
    lower(s);
    back = centrePane(b, c, s, kRear, true);
    g.panes.push_back(*back);
    rear = s;
  } catch (const No&) {}
  const auto sides = [&](double pillar) {
    GuessRules r = rules;
    r.pillar = pillar;
    return sidePanes(b, c, screen, rear, back ? &*back : nullptr, r);
  };
  // A pillar of the user's that leaves no good side windows: a slim one as little wider as it must be, for a wide one none.
  std::vector<Pane> flanks;
  for (double pillar = rules.pillar;; pillar = std::min(rules.usual, pillar + rules.usual / 8)) {
    try {
      flanks = sides(pillar);
      break;
    } catch (const No&) {
      if (pillar == rules.usual) throw;
      if (pillar < rules.usual) continue;
      sides(rules.usual);  // (none there either: no cabin)
      break;
    }
  }
  for (Pane& p : flanks) g.panes.push_back(std::move(p));
  const Row& P = b.line;
  const auto mean = [&](double from, double to) { return std::accumulate(P.begin() + int(from * N), P.begin() + int(to * N), 0.0) / (int(to * N) - int(from * N)); };
  // A low nose, a cabin behind the middle, a windscreen that suits and is not upright, a bonnet that falls to the front.
  g.nose = clampTo((mean(.8, .95) - mean(.05, .2)) / .05, -2, 2) + clampTo(((c.foot + c.r * h) / 2 - .5) / .08, -1.5, 1.5) + clampTo((60 - front.cost) / 40, -1, 1.5) -
           1.2 * clampTo((front.angle - 56) / 8, 0, 1.5) + .5 * clampTo((P[size_t(clampTo(c.foot, 0, 1) * N)] - P[int(.04 * N)]) / .08, -.5, 1);
  return g;
}
}  // namespace

std::vector<WindowGuess> guessWindows(const RayCaster& cast, const Vec3& lo, const Vec3& hi, double width, const GuessRules& rules) {
  std::array<std::optional<Guess>, 2> way;
  std::vector<WindowGuess> out;
  const int ways = rules.judgeNose ? 2 : 1;
  // (a slab, a stick or a tower is no car)
  const double L = hi[0] - lo[0], wide = (hi[1] - lo[1]) / L, high = (hi[2] - lo[2]) / L;
  if (!(L > 0 && wide > .2 && wide < 1 && high > .1 && high < 1)) return out;
  parallelFor(0, ways, [&](int k) {
    try {
      Body b(cast, lo, hi, width, k == 1);
      Guess g = guessOf(b, rules);
      for (Pane& p : g.panes) {
        WindowGuess& w = p.w;
        for (const Vec3& q : p.at) w.loop.push_back(b.world(q));
        for (Vec3& q : w.clean.points) q = b.world(q);
        for (double& r : w.clean.rounds) r *= b.L;
        w.clean.within = 1, w.clean.sure = true;
        w.normal = b.turned(w.normal), w.centre = middleOf(w.loop);
        // (counter-clockwise from outside, as every window is told, a corner first)
        const Vec3 n = squareTo(w.loop);
        w.area = std::sqrt(n[0] * n[0] + n[1] * n[1] + n[2] * n[2]) / 2;
        if (n[0] * w.normal[0] + n[1] * w.normal[1] + n[2] * w.normal[2] < 0)
          std::reverse(w.loop.begin() + 1, w.loop.end()), std::reverse(w.clean.points.begin() + 1, w.clean.points.end()), std::reverse(w.clean.rounds.begin() + 1, w.clean.rounds.end());
      }
      way[k] = std::move(g);
    } catch (const No&) {}
  });
  const std::optional<Guess>& best = way[1] && (!way[0] || way[1]->nose > way[0]->nose) ? way[1] : way[0];
  if (best)
    for (const Pane& p : best->panes) out.push_back(p.w);
  return out;
}

}  // namespace anvil
