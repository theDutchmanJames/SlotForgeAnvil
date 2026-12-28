// Windows: a traced edge as a clean outline (Anvil 2.0).
//
// The edge the rays find carries every flaw of the model: a wiper or a mirror's
// foot takes a bite out of it, a thin slit runs into it, a leak runs out of it,
// and pixels and scan grain roughen it. A window has a few sides, each with one
// bend at most, and rounded corners. So whole sides are fitted, never points:
//   the edge is cut into sides so that what does not lie on them, plus a price
//     for every side, is least (all cuts tried, by dynamic programming);
//   a side is judged on its length, and past a quarter of a millimetre a spot
//     counts as off, however far: a bite costs its width and pulls nothing;
//   where the edge doubles back, only its outermost run counts, for things in
//     the way only ever take away from the glass;
//   the corners are where the sides meet, and their rounding is what fits.
// A windscreen or a rear window takes its cleaner half for both sides.
#include "outline.h"

#include <algorithm>
#include <cmath>
#include <map>
#include <functional>
#include <limits>

#include <tbb/parallel_for.h>

#undef near
#undef far

namespace anvil {
namespace {
using V3 = std::array<double, 3>;
using V2 = std::array<double, 2>;
constexpr double kInf = std::numeric_limits<double>::infinity();
constexpr double kOff = 0.25;  // past this a spot is off its side (mm)

double dot(const V3& a, const V3& b) { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; }
V3 cross(const V3& a, const V3& b) { return {a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]}; }
V3 unit(const V3& a) {
  const double l = std::sqrt(dot(a, a));
  return l > 0 ? V3{a[0] / l, a[1] / l, a[2] / l} : a;
}
double dist(const V2& a, const V2& b) { return std::hypot(a[0] - b[0], a[1] - b[1]); }

struct P {
  double x, y, z;  // z: how far out of the drawing plane
};
V2 flat(const P& p) { return {p.x, p.y}; }

double areaOf(const std::vector<P>& l) {
  double a = 0;
  for (size_t i = 0; i < l.size(); ++i) a += l[i].x * l[(i + 1) % l.size()].y - l[(i + 1) % l.size()].x * l[i].y;
  return a / 2;
}

std::vector<P> evenly(const std::vector<P>& l, double step, double* length = nullptr) {
  double all = 0;
  for (size_t i = 0; i < l.size(); ++i) all += dist(flat(l[i]), flat(l[(i + 1) % l.size()]));
  if (length) *length = all;
  const int n = std::max(24, int(std::lround(all / step)));
  std::vector<P> out;
  double done = 0;
  size_t i = 0;
  for (int k = 0; k < n; ++k) {
    const double want = all * k / n;
    for (;;) {
      const P &a = l[i], &b = l[(i + 1) % l.size()];
      const double d = dist(flat(a), flat(b));
      if (done + d >= want || i + 1 == l.size()) {
        const double t = d > 0 ? std::clamp((want - done) / d, 0.0, 1.0) : 0;
        out.push_back({a.x + t * (b.x - a.x), a.y + t * (b.y - a.y), a.z + t * (b.z - a.z)});
        break;
      }
      done += d, ++i;
    }
  }
  return out;
}

// One side: over its chord (from a, along d) a bend h(t) out to the right, and its depth z(t).
struct Side {
  V2 a{0, 0}, d{1, 0};
  double len = 0;
  std::array<double, 3> h{0, 0, 0}, z{0, 0, 0};
  double cost = kInf;  // mm of it that are off
  double out(double t) const { return h[0] + t * (h[1] + t * h[2]); }
  double deep(double t) const { return z[0] + t * (z[1] + t * z[2]); }
  V2 at(double t) const { return {a[0] + d[0] * t + d[1] * out(t), a[1] + d[1] * t - d[0] * out(t)}; }
  V2 along(double t) const {
    const double s = h[1] + 2 * t * h[2], l = std::hypot(1, s);
    return {(d[0] + d[1] * s) / l, (d[1] - d[0] * s) / l};
  }
  double where(const V2& p) const {
    double t = (p[0] - a[0]) * d[0] + (p[1] - a[1]) * d[1];
    const double o = (p[0] - a[0]) * d[1] - (p[1] - a[1]) * d[0];
    for (int k = 0; k < 4; ++k) {  // to the nearest point of the bend
      const double s = h[1] + 2 * t * h[2];
      t += ((p[0] - a[0]) * d[0] + (p[1] - a[1]) * d[1] - t + s * (o - out(t))) / (1 + s * s);
    }
    return t;
  }
};

bool solve3(std::array<std::array<double, 4>, 3>& m, int n, std::array<double, 3>& x) {
  for (int c = 0; c < n; ++c) {
    int p = c;
    for (int r = c + 1; r < n; ++r)
      if (std::fabs(m[r][c]) > std::fabs(m[p][c])) p = r;
    if (std::fabs(m[p][c]) < 1e-12) return false;
    std::swap(m[p], m[c]);
    for (int r = 0; r < n; ++r)
      if (r != c) {
        const double f = m[r][c] / m[c][c];
        for (int k = c; k < 4; ++k) m[r][k] -= f * m[c][k];
      }
  }
  x = {0, 0, 0};
  for (int c = 0; c < n; ++c) x[c] = m[c][3] / m[c][c];
  return true;
}

struct Spot {
  double t, h, z;
};
// y(t) over the spots with their weights; n: 2 straight, 3 with a bend.
bool fitLine(const std::vector<Spot>& s, const std::vector<double>& w, double len, int n, bool depth, std::array<double, 3>& out) {
  std::array<std::array<double, 4>, 3> m{};
  for (size_t i = 0; i < s.size(); ++i) {
    if (!(w[i] > 0)) continue;
    const double q[3] = {1, s[i].t / len, s[i].t * s[i].t / len / len}, y = depth ? s[i].z : s[i].h;
    for (int r = 0; r < n; ++r) {
      for (int c = 0; c < n; ++c) m[r][c] += w[i] * q[r] * q[c];
      m[r][3] += w[i] * q[r] * y;
    }
  }
  if (!solve3(m, n, out)) return false;
  out[1] /= len, out[2] /= len * len;
  return true;
}

// The side from spot i to spot j of the edge (counter-clockwise: the glass on the left).
// (more: with more starting guesses; full: its depth as well)
Side sideOf(const std::vector<P>& e, int i, int j, bool full, bool more = false) {
  Side s;
  const int n = (int)e.size(), span = (j - i + n) % n;
  s.a = flat(e[i]);
  const V2 b = flat(e[j]);
  s.len = dist(s.a, b);
  if (s.len < 1.2) return s;
  s.d = {(b[0] - s.a[0]) / s.len, (b[1] - s.a[1]) / s.len};
  // The outermost spot over every quarter of a millimetre.
  const double step = 0.25;
  const int bins = std::max(4, int(std::ceil(s.len / step)));
  std::vector<Spot> spots(bins, {0, -kInf, 0});
  std::vector<uint8_t> beyond(16, 0);
  double past = 0;
  for (int k = 0; k <= span; ++k) {
    const P& p = e[(i + k) % n];
    const double t = (p.x - s.a[0]) * s.d[0] + (p.y - s.a[1]) * s.d[1], h = (p.x - s.a[0]) * s.d[1] - (p.y - s.a[1]) * s.d[0];
    if (t < 0 || t > s.len) {
      past = std::max(past, t < 0 ? -t : t - s.len);
      continue;
    }
    Spot& q = spots[std::min(bins - 1, int(t / s.len * bins))];
    if (h > q.h) q = {t, h, p.z};
  }
  double missing = 0;
  std::vector<Spot> f;
  for (const Spot& q : spots)
    if (q.h > -kInf) f.push_back(q);
    else missing += s.len / bins;
  if (f.size() < 4) return s;
  const double each = s.len / bins;
  const auto cost = [&](const std::array<double, 3>& h) {
    double c = missing > 0.75 ? missing : 0;
    // (a side leaves from its ends: what lies between them and it is not explained)
    c += (more || full ? 1.5 : 1.0) * (std::max(0.0, std::fabs(h[0]) - 0.4) + std::max(0.0, std::fabs(h[0] + s.len * (h[1] + s.len * h[2])) - 0.4));
    for (const Spot& q : f) {
      const double r = q.h - (h[0] + q.t * (h[1] + q.t * h[2])), k = r / kOff;
      // (a line that cuts glass off is worse than one that runs over something in its way)
      // (and the more the deeper it cuts: a leak is narrow, a missing piece of window is not)
      c += each * (r > 0 ? std::min(1.5, k * k) + std::clamp(r - 0.75, 0.0, 3.0) : std::min(1.0, k * k));
    }
    // (a bow into the window counts when most of the edge says so, not to dodge a bump)
    if (h[2] * s.len > 0.18 && c > 0.32 * s.len) c += 0.6 * s.len;
    // (and any bend, when most of the edge disagrees with the side: straight is the safe guess)
    if (c > 0.6 * s.len && std::fabs(h[2]) * s.len * s.len / 4 > 0.5) c += 0.15 * s.len;
    return c;
  };
  const int degree = s.len > 4 ? 3 : 2;
  std::vector<double> w(f.size());
  const int pairs[6][2] = {{1, 7}, {1, 5}, {3, 7}, {1, 3}, {3, 5}, {5, 7}};
  for (int start = 0; start < 9; ++start) {
    // From all of it; from its outer spots; straight through all of it; and, while much of
    // it is off (something covers a good part), straight through two spots of it.
    if (start >= 3 && (!(more || full) || s.cost < 0.12 * s.len)) break;
    std::array<double, 3> h{0, 0, 0};
    std::fill(w.begin(), w.end(), 1.0);
    if (start >= 3) {
      const Spot &p = f[f.size() * pairs[start - 3][0] / 8], &q = f[f.size() * pairs[start - 3][1] / 8];
      if (q.t - p.t < 1) continue;
      h[1] = (q.h - p.h) / (q.t - p.t);
      h[0] = p.h - h[1] * p.t;
      const double c = cost(h);
      if (c < s.cost) s.cost = c, s.h = h;
    } else if (!fitLine(f, w, s.len, start == 2 ? 2 : degree, false, h)) continue;
    const int rounds = full ? 12 : 5;
    for (int it = 0; it < rounds; ++it) {
      double wide = start == 1 ? std::max(kOff, 2.0 / (1 + it)) : kOff * std::max(1.0, (start >= 3 ? 2.0 : 4.0) - it);
      for (size_t k = 0; k < f.size(); ++k) {
        const double r = f[k].h - (h[0] + f[k].t * (h[1] + f[k].t * h[2]));
        if (start == 1 && it < rounds / 2) w[k] = r > -0.1 ? 1 : 0.02;
        else w[k] = std::fabs(r) < wide ? std::pow(1 - r * r / wide / wide, 2) : 0;
      }
      std::array<double, 3> g = h;
      if (!fitLine(f, w, s.len, degree, false, g)) break;
      if (std::fabs(g[2]) * s.len * s.len / 4 > 0.35 * s.len) break;
      h = g;
      const double c = cost(h);
      if (c < s.cost) s.cost = c, s.h = h;
    }
  }
  if (std::isfinite(s.cost)) s.cost += std::max(0.0, past - 0.5) + 2 * std::max(0.0, past - 2);
  if (!full || !std::isfinite(s.cost)) return s;
  // A bend too small to see is none.
  if (degree == 3 && std::fabs(s.h[2]) * s.len * s.len / 4 < 0.06) {
    for (size_t k = 0; k < f.size(); ++k) w[k] = std::fabs(f[k].h - s.out(f[k].t)) < kOff ? 1 : 0;
    std::array<double, 3> h{0, 0, 0};
    if (fitLine(f, w, s.len, 2, false, h) && cost(h) < s.cost + 0.5) s.h = h;
  }
  // Its depth, from the spots that lie on it, and then from those that agree.
  for (size_t k = 0; k < f.size(); ++k) w[k] = std::fabs(f[k].h - s.out(f[k].t)) < kOff ? 1 : 0.001;
  fitLine(f, w, s.len, degree, true, s.z);
  for (int it = 0; it < 8; ++it) {
    std::vector<double> v = w;
    for (size_t k = 0; k < f.size(); ++k) v[k] *= 1 / (0.05 + std::fabs(f[k].z - s.deep(f[k].t)));
    if (!fitLine(f, v, s.len, degree, true, s.z)) break;
  }
  return s;
}

// The rounding of a corner: an arc that leaves and joins its sides `r` from it.
std::vector<V2> arcOf(const V2& a, const V2& c, const V2& b) {
  const double la = dist(a, c), lb = dist(b, c);
  std::vector<V2> out;
  if (!(la > 0) || !(lb > 0)) return {c};
  const double k = std::clamp(((a[0] - c[0]) * (b[0] - c[0]) + (a[1] - c[1]) * (b[1] - c[1])) / la / lb, -1.0, 1.0);
  const double w = std::sqrt((1 - k) / 2);  // (half the angle between the sides: a true arc)
  const int n = std::max(6, int(std::ceil((la + lb) / 0.2)));
  for (int i = 0; i <= n; ++i) {
    const double t = double(i) / n, p = (1 - t) * (1 - t), q = 2 * w * t * (1 - t), r = t * t, s = p + q + r;
    out.push_back({(p * a[0] + q * c[0] + r * b[0]) / s, (p * a[1] + q * c[1] + r * b[1]) / s});
  }
  return out;
}

double toLine(const std::vector<V2>& c, const V2& p, bool closed) {
  double best = kInf;
  const size_t n = c.size();
  for (size_t i = 0; i + (closed ? 0 : 1) < n; ++i) {
    const V2 &a = c[i], &b = c[(i + 1) % n];
    const double ex = b[0] - a[0], ey = b[1] - a[1], l = ex * ex + ey * ey, t = l > 0 ? std::clamp(((p[0] - a[0]) * ex + (p[1] - a[1]) * ey) / l, 0.0, 1.0) : 0;
    best = std::min(best, std::hypot(p[0] - a[0] - t * ex, p[1] - a[1] - t * ey));
  }
  return best;
}
bool inside(const std::vector<V2>& c, const V2& p) {
  bool in = false;
  for (size_t i = 0, j = c.size() - 1; i < c.size(); j = i++)
    if ((c[i][1] > p[1]) != (c[j][1] > p[1]) && p[0] < (c[j][0] - c[i][0]) * (p[1] - c[i][1]) / (c[j][1] - c[i][1]) + c[i][0]) in = !in;
  return in;
}
bool crosses(const std::vector<V2>& c) {
  const size_t n = c.size();
  const auto side = [](const V2& a, const V2& b, const V2& p) { return (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]); };
  for (size_t i = 0; i < n; ++i)
    for (size_t j = i + 2; j < n; ++j) {
      if (i == 0 && j == n - 1) continue;
      const V2 &a = c[i], &b = c[(i + 1) % n], &p = c[j], &q = c[(j + 1) % n];
      // (pieces of one straight side lie in line: not a crossing, whatever the last digit says)
      const auto apart = [](double s, double t) { return (s > 1e-9 && t < -1e-9) || (s < -1e-9 && t > 1e-9); };
      if (apart(side(a, b, p), side(a, b, q)) && apart(side(p, q, a), side(p, q, b))) return true;
    }
  return false;
}

struct Shape {
  std::vector<P> corner, middle;
  std::vector<double> round;
  std::vector<V2> curve;
  double cost = kInf, price = 0;
};

// A side between two corners as drawn: the parabola through them and its middle.
P onSide(const P& a, const P& m, const P& b, double t) {
  const double u = 2 * (t - 0.5) * (t - 1), v = 4 * t * (1 - t), w = 2 * t * (t - 0.5);
  return {u * a.x + v * m.x + w * b.x, u * a.y + v * m.y + w * b.y, u * a.z + v * m.z + w * b.z};
}
// From corner `a` along its side, the point `r` away (at most `most` of the way).
double walk(const P& a, const P& m, const P& b, double r, double most) {
  double done = 0;
  P p = a;
  for (int k = 1; k <= 200; ++k) {
    const double t = most * k / 200;
    const P q = onSide(a, m, b, t);
    const double d = dist(flat(p), flat(q));
    if (done + d >= r) return most * (k - 1 + (d > 0 ? (r - done) / d : 0)) / 200;
    done += d, p = q;
  }
  return most;
}
constexpr double kMost = 0.47;  // a rounding takes this much of a side at most

std::vector<V2> cornerOf(const Shape& s, size_t k, double r) {
  const size_t n = s.corner.size(), q = (k + n - 1) % n, x = (k + 1) % n;
  const double tb = walk(s.corner[k], s.middle[k], s.corner[x], r, kMost), ta = walk(s.corner[k], s.middle[q], s.corner[q], r, kMost);
  return arcOf(flat(onSide(s.corner[k], s.middle[q], s.corner[q], ta)), flat(s.corner[k]), flat(onSide(s.corner[k], s.middle[k], s.corner[x], tb)));
}

void draw(Shape& s) {
  s.curve.clear();
  const size_t n = s.corner.size();
  for (size_t k = 0; k < n; ++k) {
    const size_t x = (k + 1) % n;
    if (s.round[k] > 0) {
      const auto arc = cornerOf(s, k, s.round[k]);
      s.curve.insert(s.curve.end(), arc.begin(), arc.end());
    } else s.curve.push_back(flat(s.corner[k]));
    const double from = s.round[k] > 0 ? walk(s.corner[k], s.middle[k], s.corner[x], s.round[k], kMost) : 0;
    const double to = 1 - (s.round[x] > 0 ? walk(s.corner[x], s.middle[k], s.corner[k], s.round[x], kMost) : 0);
    const int m = std::max(2, int(std::ceil(dist(flat(s.corner[k]), flat(s.corner[x])) * (to - from) / 0.4)));
    for (int i = 1; i < m; ++i) s.curve.push_back(flat(onSide(s.corner[k], s.middle[k], s.corner[x], from + (to - from) * i / m)));
  }
}

// What of the edge does not lie on the shape (mm of it, the outermost run counted).
double missOf(const Shape& s, const std::vector<P>& e, double step) {
  double c = 0;
  for (const P& p : e) c += step * std::min(1.0, std::pow(toLine(s.curve, flat(p), true) / kOff, 2));
  return c;
}

// Where two sides meet, near `a`'s end and `b`'s start.
bool meet(const Side& a, const Side& b, V2& c) {
  double ta = a.len, tb = 0;
  for (int it = 0; it < 12; ++it) {
    const V2 p = a.at(ta), q = b.at(tb), u = a.along(ta), v = b.along(tb);
    const double det = u[0] * v[1] - u[1] * v[0];
    if (std::fabs(det) < 0.12) return false;
    const double s = ((q[0] - p[0]) * v[1] - (q[1] - p[1]) * v[0]) / det;
    c = {p[0] + u[0] * s, p[1] + u[1] * s};
    ta = a.where(c), tb = b.where(c);
  }
  return std::isfinite(c[0]) && std::isfinite(c[1]);
}

// Corners, bends and roundings together, moved to where the edge lies on the shape best
// (least squares, the spots that are off left out). A side fitted before the roundings are
// known takes the ends of its arcs along, bends towards them and puts its corners too far
// in; only with the arcs in the shape do both come out right.
void settle(Shape& s, const std::vector<P>& e, double step, const std::vector<Side>& side, const std::vector<int>& pick) {
  const int K = (int)s.corner.size(), N = 4 * K;  // per corner: x, y; the bend of the side after it; its rounding
  const auto wrap = [K](int k) { return (k + K) % K; };
  struct At {
    int piece;  // the arc of corner k: k; the side after it: K + k
    double t;
    V2 p;
  };
  std::vector<V2> out(K);  // which way a side's middle moves
  std::vector<uint8_t> bends(K);
  std::vector<double> start(N), hollow(K);
  for (int k = 0; k < K; ++k) {
    const P &a = s.corner[k], &b = s.corner[wrap(k + 1)], &m = s.middle[k];
    out[k] = {side[k].d[1], -side[k].d[0]};
    bends[k] = side[k].len > 4;
    start[4 * k] = a.x, start[4 * k + 1] = a.y, start[4 * k + 3] = s.round[k];
    start[4 * k + 2] = (m.x - (a.x + b.x) / 2) * out[k][0] + (m.y - (a.y + b.y) / 2) * out[k][1];
    // (no deeper into the window than a side may go without most of the edge saying so)
    hollow[k] = std::min(start[4 * k + 2], -0.045 * side[k].len);
  }
  const auto put = [&](const std::vector<double>& v, Shape& q) {
    for (int k = 0; k < K; ++k) {
      const int x = wrap(k + 1);
      q.corner[k].x = v[4 * k], q.corner[k].y = v[4 * k + 1], q.round[k] = v[4 * k + 3];
      q.middle[k].x = (v[4 * k] + v[4 * x]) / 2 + v[4 * k + 2] * out[k][0];
      q.middle[k].y = (v[4 * k + 1] + v[4 * x + 1]) / 2 + v[4 * k + 2] * out[k][1];
    }
  };
  // The ends of a corner's arc, and a spot on it.
  const auto ends = [&](const Shape& q, int k) {
    const int b = wrap(k - 1), x = wrap(k + 1);
    return std::array<V2, 3>{flat(onSide(q.corner[k], q.middle[b], q.corner[b], walk(q.corner[k], q.middle[b], q.corner[b], q.round[k], kMost))), flat(q.corner[k]),
                             flat(onSide(q.corner[k], q.middle[k], q.corner[x], walk(q.corner[k], q.middle[k], q.corner[x], q.round[k], kMost)))};
  };
  const auto onArc = [](const std::array<V2, 3>& c, double t) {
    const double la = dist(c[0], c[1]), lb = dist(c[2], c[1]);
    if (!(la > 0) || !(lb > 0)) return c[1];
    const double k = std::clamp(((c[0][0] - c[1][0]) * (c[2][0] - c[1][0]) + (c[0][1] - c[1][1]) * (c[2][1] - c[1][1])) / la / lb, -1.0, 1.0);
    const double p = (1 - t) * (1 - t), q = 2 * std::sqrt((1 - k) / 2) * t * (1 - t), r = t * t, w = p + q + r;
    return V2{(p * c[0][0] + q * c[1][0] + r * c[2][0]) / w, (p * c[0][1] + q * c[1][1] + r * c[2][1]) / w};
  };
  Shape q = s;
  const size_t n = e.size();
  std::vector<At> line;
  struct Box {
    size_t from, to;
    double x0, y0, x1, y1;
  };
  std::vector<Box> box;
  std::vector<double> miss(n), best = start;
  std::vector<std::pair<int, double>> where(n);
  std::vector<V2> normal(n);
  // How far each spot of the edge is out from the shape, and what that comes to.
  const auto look = [&](const std::vector<double>& v) {
    put(v, q);
    line.clear();
    for (int k = 0; k < K; ++k) {
      const int x = wrap(k + 1);
      const auto c = ends(q, k);
      const int m = std::max(8, int(std::ceil(q.round[k] / 0.12)));
      for (int i = 0; i <= m; ++i) line.push_back({k, double(i) / m, onArc(c, double(i) / m)});
      const double from = walk(q.corner[k], q.middle[k], q.corner[x], q.round[k], kMost), to = 1 - walk(q.corner[x], q.middle[k], q.corner[k], q.round[x], kMost);
      const int l = std::max(2, int(std::ceil(dist(flat(q.corner[k]), flat(q.corner[x])) * (to - from) / 0.6)));
      for (int i = 0; i <= l; ++i) {
        const double t = from + (to - from) * i / l;
        line.push_back({K + k, t, flat(onSide(q.corner[k], q.middle[k], q.corner[x], t))});
      }
    }
    // (each piece's box: pieces farther off than what was found are passed over)
    box.assign(2 * K, {0, 0, kInf, kInf, -kInf, -kInf});
    for (size_t j = 0; j < line.size(); ++j) {
      Box& b = box[line[j].piece];
      if (!(b.x1 >= b.x0)) b.from = j;
      b.to = j;
      b.x0 = std::min(b.x0, line[j].p[0]), b.x1 = std::max(b.x1, line[j].p[0]), b.y0 = std::min(b.y0, line[j].p[1]), b.y1 = std::max(b.y1, line[j].p[1]);
    }
    double cost = 0;
    int last = 0;
    for (size_t i = 0; i < n; ++i) {
      double least = kInf;
      const int near = last;
      for (int z = 0; z < 2 * K; ++z) {
        const Box& in = box[(near + z) % (2 * K)];
        const double ax = std::max({in.x0 - e[i].x, e[i].x - in.x1, 0.0}), ay = std::max({in.y0 - e[i].y, e[i].y - in.y1, 0.0});
        if (ax * ax + ay * ay >= least) continue;
        for (size_t j = in.from; j < in.to; ++j) {
          const At &a = line[j], &b = line[j + 1];
          const double ex = b.p[0] - a.p[0], ey = b.p[1] - a.p[1], l = ex * ex + ey * ey;
          if (!(l > 0)) continue;
          const double px = e[i].x - a.p[0], py = e[i].y - a.p[1], t = std::clamp((px * ex + py * ey) / l, 0.0, 1.0);
          const double dx = px - t * ex, dy = py - t * ey, d = dx * dx + dy * dy;
          if (d >= least) continue;
          least = d, last = a.piece;
          const double r = std::sqrt(l);
          where[i] = {a.piece, a.t + t * (b.t - a.t)}, normal[i] = {ey / r, -ex / r};
          miss[i] = std::copysign(std::sqrt(d), dx * ey - dy * ex);
        }
      }
      const double c = miss[i] * miss[i] / kOff / kOff;
      cost += step * std::min(miss[i] > 0 ? 1.5 : 1.0, c);  // (glass cut off is worse than something run over)
    }
    return cost;
  };
  // What of the shape the edge does not follow. Where the edge says nothing the shape stays
  // about where the sides had it: else it is no answer at all.
  const std::vector<V2> before = [&] {
    draw(s);
    return s.curve;
  }();
  const auto alone = [&]() {
    double cost = 0;
    for (size_t j = 0; j + 1 < line.size(); ++j) {
      if (line[j].piece != line[j + 1].piece) continue;
      const V2 p{(line[j].p[0] + line[j + 1].p[0]) / 2, (line[j].p[1] + line[j + 1].p[1]) / 2};
      double d = kInf;
      for (const P& o : e) d = std::min(d, (o.x - p[0]) * (o.x - p[0]) + (o.y - p[1]) * (o.y - p[1]));
      d = std::sqrt(std::max(0.0, d - step * step / 4));  // (to the edge between its spots)
      if (d > 2 * kOff && toLine(before, p, true) > 2 * kOff) return kInf;
      cost += dist(line[j].p, line[j + 1].p) * std::min(1.0, d * d / kOff / kOff);
    }
    return cost;
  };
  // How far each corner turns: one that points inwards may not do so more than before.
  const auto turns = [&](const Shape& f, int k) {
    const int b = wrap(k - 1), x = wrap(k + 1);
    const P &c = f.corner[k], &m = f.middle[b], &o = f.corner[b], &w = f.middle[k], &z = f.corner[x];
    const V2 u{3 * c.x - 4 * m.x + o.x, 3 * c.y - 4 * m.y + o.y}, v{4 * w.x - 3 * c.x - z.x, 4 * w.y - 3 * c.y - z.y};
    return (u[0] * v[1] - u[1] * v[0]) / std::max(1e-9, std::hypot(u[0], u[1]) * std::hypot(v[0], v[1]));
  };
  std::vector<double> inward(K);
  for (int k = 0; k < K; ++k) inward[k] = std::min(0.0, turns(s, k)) - 0.01;
  // (nor may more of the edge be off than before, however little of the shape is left alone)
  const double off = look(start);
  double least = off + alone();
  std::vector<double> m(size_t(N) * (N + 1));
  const auto fit = [&](std::vector<double> v, double wide, int rounds, const std::vector<uint8_t>& straight) {
    for (int it = 0; it < rounds; ++it) {
      for (int k = 0; k < K; ++k) v[4 * k + 3] = std::max(v[4 * k + 3], 0.05);  // (none at all has no way to grow)
      look(v);
      // How every arc's ends move with what it hangs on: three corners, two bends, its rounding.
      const double h = 1e-4;
      std::vector<std::array<std::array<V2, 3>, 9>> moved(K);
      std::vector<std::array<int, 9>> of(K);
      for (int k = 0; k < K; ++k) {
        const int b = wrap(k - 1), x = wrap(k + 1);
        of[k] = {4 * b, 4 * b + 1, 4 * b + 2, 4 * k, 4 * k + 1, 4 * k + 2, 4 * k + 3, 4 * x, 4 * x + 1};
        for (int j = 0; j < 9; ++j) {
          std::vector<double> u = v;
          u[of[k][j]] += h;
          put(u, q);
          moved[k][j] = ends(q, k);
        }
      }
      put(v, q);
      std::vector<std::array<V2, 3>> now(K);
      for (int k = 0; k < K; ++k) now[k] = ends(q, k);
      std::fill(m.begin(), m.end(), 0);
      const double w0 = std::max(kOff, wide * (1 - double(it) / (0.6 * rounds)));
      for (size_t i = 0; i < n; ++i) {
        const double f = miss[i] / w0;
        if (!(std::fabs(f) < 1)) continue;
        const double w = (1 - f * f) * (1 - f * f), t = where[i].second;
        const V2& o = normal[i];
        int id[9], c = 0;
        double g[9];
        if (where[i].first < K) {
          const int k = where[i].first;
          const V2 p = onArc(now[k], t);
          for (; c < 9; ++c) {
            const V2 r = onArc(moved[k][c], t);
            id[c] = of[k][c], g[c] = ((r[0] - p[0]) * o[0] + (r[1] - p[1]) * o[1]) / h;
          }
        } else {
          const int k = where[i].first - K, x = wrap(k + 1);
          const double mid = 4 * t * (1 - t), a = 2 * (t - 0.5) * (t - 1) + mid / 2, b = 2 * t * (t - 0.5) + mid / 2;
          id[0] = 4 * k, g[0] = a * o[0], id[1] = 4 * k + 1, g[1] = a * o[1];
          id[2] = 4 * x, g[2] = b * o[0], id[3] = 4 * x + 1, g[3] = b * o[1];
          id[4] = 4 * k + 2, g[4] = mid * (out[k][0] * o[0] + out[k][1] * o[1]);
          c = 5;
        }
        for (int a = 0; a < c; ++a) {
          for (int b = 0; b < c; ++b) m[size_t(id[a]) * (N + 1) + id[b]] += w * g[a] * g[b];
          m[size_t(id[a]) * (N + 1) + N] += w * g[a] * miss[i];
        }
      }
      for (int k = 0; k < K; ++k)
        if (!bends[k] || straight[k]) {
          const int z = 4 * k + 2;
          for (int j = 0; j < N; ++j) m[size_t(z) * (N + 1) + j] = m[size_t(j) * (N + 1) + z] = 0;
          m[size_t(z) * (N + 1) + N] = 0;
        }
      for (int j = 0; j < N; ++j) m[size_t(j) * (N + 1) + j] += j % 4 == 3 ? 0.002 : 0.02;
      // (positive definite: no pivots needed)
      for (int c = 0; c < N; ++c)
        for (int r = 0; r < N; ++r) {
          if (r == c) continue;
          const double f = m[size_t(r) * (N + 1) + c] / m[size_t(c) * (N + 1) + c];
          if (f != 0)
            for (int j = c; j <= N; ++j) m[size_t(r) * (N + 1) + j] -= f * m[size_t(c) * (N + 1) + j];
        }
      double most = 0;
      for (int j = 0; j < N; ++j) {
        const double d = std::clamp(m[size_t(j) * (N + 1) + N] / m[size_t(j) * (N + 1) + j], -0.7, 0.7);
        v[j] += d, most = std::max(most, std::fabs(d));
      }
      for (int k = 0; k < K; ++k) {
        const int b = wrap(k - 1), x = wrap(k + 1);
        const auto gap = [&](int y) { return std::hypot(v[4 * k] - v[4 * y], v[4 * k + 1] - v[4 * y + 1]); };
        v[4 * k + 3] = std::clamp(v[4 * k + 3], 0.0, kMost * std::min(gap(b), gap(x)));
        v[4 * k + 2] = std::max(v[4 * k + 2], hollow[k]);
      }
      if (w0 <= kOff) {
        double c = look(v);
        bool folds = false;
        for (int k = 0; k < K; ++k) folds = folds || turns(q, k) < inward[k];
        c = !folds && c < least && c <= off + 0.02 ? c + alone() : kInf;
        if (c < least - 1e-6) least = c, best = v;
        if (most < 0.003) break;
      }
    }
  };
  // From where it is; from afar, for a large arc is wholly off a small one; and from where the
  // sides meet when each goes by the middle of its run alone, which the arcs leave be.
  std::vector<uint8_t> straight(K, 0);
  fit(start, kOff, 15, straight);
  fit(start, 5 * kOff, 25, straight);
  std::vector<Side> inner;
  for (int k = 0; k < K; ++k) {
    const int run = (pick[wrap(k + 1)] - pick[k] + (int)n) % (int)n;
    inner.push_back(sideOf(e, (pick[k] + run / 4) % (int)n, (pick[k] + run - run / 4) % (int)n, true));
  }
  std::vector<double> v = start;
  std::vector<V2> c(K);
  bool all = true;
  for (int k = 0; k < K && all; ++k) all = std::isfinite(inner[wrap(k - 1)].cost) && std::isfinite(inner[k].cost) && meet(inner[wrap(k - 1)], inner[k], c[k]) && dist(c[k], flat(s.corner[k])) < 5;
  if (all) {
    for (int k = 0; k < K; ++k) {
      const V2 &a = c[k], &b = c[wrap(k + 1)], m = inner[k].at((inner[k].where(a) + inner[k].where(b)) / 2);
      v[4 * k] = a[0], v[4 * k + 1] = a[1];
      v[4 * k + 2] = bends[k] ? std::max(hollow[k], (m[0] - (a[0] + b[0]) / 2) * out[k][0] + (m[1] - (a[1] + b[1]) / 2) * out[k][1]) : 0;
      // (its rounding from how near the edge comes to the corner, as for a true arc)
      double past = kInf;
      for (const P& p : e) past = std::min(past, dist(flat(p), a));
      const double da = dist(a, c[wrap(k - 1)]), db = dist(a, b);
      const double cosine = ((c[wrap(k - 1)][0] - a[0]) * (b[0] - a[0]) + (c[wrap(k - 1)][1] - a[1]) * (b[1] - a[1])) / da / db, half = std::sqrt((1 - std::clamp(cosine, -0.99, 0.99)) / 2);
      v[4 * k + 3] = std::clamp(past * std::sqrt(1 - half * half) / (1 - half), 0.0, kMost * std::min(da, db));
    }
    fit(v, 2 * kOff, 20, straight);
  }
  // Where the roundings take most of a side, what little lies between them fits a strong bend
  // with small ones as well as a straight side with large ones: straight, if that does as well.
  for (int k = 0; k < K; ++k) {
    const int x = wrap(k + 1);
    const double free = 1 - (best[4 * k + 3] + best[4 * x + 3]) / std::max(1e-9, std::hypot(best[4 * k] - best[4 * x], best[4 * k + 1] - best[4 * x + 1]));
    if (free > 0.6 || std::fabs(best[4 * k + 2]) * free * free < 0.06 || std::fabs(best[4 * k + 2]) * free * free > 0.5) continue;
    const std::vector<double> was = best;
    const double had = least;
    v = best, v[4 * k + 2] = 0;
    std::vector<uint8_t> one(K, 0);
    one[k] = 1, least = kInf;
    fit(v, 2 * kOff, 20, one);
    if (!(least < had + 0.01)) best = was, least = had;
  }
  // A bend too small to see between the roundings is none.
  for (const bool strict : {true, false}) {
    const std::vector<double> was = best;
    const double had = least;
    v = best;
    bool any = false;
    for (int k = 0; k < K; ++k) {
      const int x = wrap(k + 1);
      const double seen = strict ? std::max(0.0, 1 - (v[4 * k + 3] + v[4 * x + 3]) / std::max(1e-9, std::hypot(v[4 * k] - v[4 * x], v[4 * k + 1] - v[4 * x + 1]))) : 1;
      straight[k] = std::fabs(v[4 * k + 2]) * seen * seen < 0.06;
      if (straight[k] && v[4 * k + 2] != 0) v[4 * k + 2] = 0, any = true;
    }
    if (!any) break;
    least = kInf;
    fit(v, kOff, 12, straight);
    if (least < had + (strict ? 0.1 : 0.5)) break;
    best = was, least = had;
  }
  for (int k = 0; k < K; ++k)
    if (best[4 * k + 3] < 0.2) best[4 * k + 3] = 0;
  put(best, q);
  draw(q);
  if (crosses(q.curve)) {
    draw(s);
    return;
  }
  // How deep they lie: as the sides do there.
  for (int k = 0; k < K; ++k) {
    const Side &a = side[wrap(k - 1)], &b = side[k];
    const V2 c = flat(q.corner[k]);
    q.corner[k].z = (a.deep(a.where(c)) + b.deep(b.where(c))) / 2;
    q.middle[k].z = b.deep(b.where(flat(q.middle[k])));
  }
  s = std::move(q);
}

Shape shapeOf(const std::vector<P>& edge) {
  Shape best;
  double length = 0;
  std::vector<P> e = evenly(edge, 0.2, &length);
  const int n = (int)e.size();
  // Where a side may begin: every so often.
  const int m = std::min(110, n / 2);
  std::vector<int> cut(m);
  for (int k = 0; k < m; ++k) cut[k] = int((long long)k * n / m);
  std::vector<double> cost(size_t(m) * m, kInf);
  tbb::parallel_for(0, m, [&](int a) {
    for (int s = 1; s <= m * 6 / 10; ++s) {
      const int b = (a + s) % m;
      cost[size_t(a) * m + b] = sideOf(e, cut[a], cut[b], false).cost;
    }
  });
  // Of one more side. (In a slim window the short ends are sides too: about half as high as it.)
  const double high = length > 0 ? 2 * std::fabs(areaOf(e)) / length : 0;
  const double price = std::min(std::max(1.3, 0.03 * length), std::max(0.6, 0.5 * high));
  best.price = price;
  const int most = 10;
  std::vector<int> pick;
  double least = kInf;
  // Every start tried; sides in order round the edge.
  std::vector<double> at(size_t(most + 1) * (m + 1));
  std::vector<int> from(at.size());
  for (int start = 0; start < m; ++start) {
    std::fill(at.begin(), at.end(), kInf);
    at[0] = 0;
    for (int k = 0; k < most; ++k) {
      const double* now = &at[size_t(k) * (m + 1)];
      double* next = &at[size_t(k + 1) * (m + 1)];
      for (int a = 0; a < m; ++a) {
        if (now[a] + price * (k + 1) >= least) continue;
        for (int b = a + 1; b <= m; ++b) {
          const double c = now[a] + cost[size_t((start + a) % m) * m + (start + b) % m];
          if (c < next[b]) next[b] = c, from[size_t(k + 1) * (m + 1) + b] = a;
        }
      }
      const double all = next[m] + price * (k + 1);
      if (k >= 2 && all < least) {
        least = all, pick.clear();
        for (int q = k + 1, b = m; q > 0; --q) b = from[size_t(q) * (m + 1) + b], pick.push_back(cut[(start + b) % m]);
        std::reverse(pick.begin(), pick.end());
      }
    }
    if (start > m / 2 && std::isfinite(least)) break;  // (every way round has a cut in this half)
  }
  if (pick.size() < 3) return best;
  // Glass hardly ever has a corner that points inwards: a wiper or a mirror's foot makes one.
  // Such corners cost extra, and runs of them are left out when that comes out cheaper.
  // (more than what the widest wiper covers, almost half of a long side)
  const double inwards = 0.17 * length;
  std::map<std::pair<int, int>, Side> known;
  const auto fitted = [&](int a, int b) -> const Side& {
    const auto at = known.find({a, b});
    return at != known.end() ? at->second : known.emplace(std::pair<int, int>{a, b}, sideOf(e, a, b, false, true)).first->second;
  };
  // How far a side bows into the window, by its length.
  const auto bowed = [](const Side& s) {
    if (s.len <= 0) return 0.0;
    const V2 u = s.along(0), v = s.along(s.len);
    return -(u[0] * v[1] - u[1] * v[0]) / 8;
  };
  const auto whole = [&](const std::vector<int>& q) {
    const int k = (int)q.size();
    std::vector<Side> s;
    double c = price * k;
    for (int i = 0; i < k; ++i) s.push_back(fitted(q[i], q[(i + 1) % k])), c += s.back().cost;
    if (!std::isfinite(c)) return kInf;
    for (int i = 0; i < k; ++i) {
      const V2 u = s[(i + k - 1) % k].along(s[(i + k - 1) % k].len), v = s[i].along(0);
      const double turn = u[0] * v[1] - u[1] * v[0];
      // A step: the next side runs on beside this one, so no corner joins them. The end of
      // a wiper makes one, and neither side turns there: only the gap between them tells.
      const Side &p = s[(i + k - 1) % k];
      const V2 a = p.at(p.len), b = s[i].at(0), w{u[0] + v[0], u[1] + v[1]};
      const double gap = std::fabs((b[0] - a[0]) * w[1] - (b[1] - a[1]) * w[0]) / std::max(0.1, std::hypot(w[0], w[1]));
      const bool ahead = u[0] * v[0] + u[1] * v[1] > 0;
      if (ahead && gap > 0.5 && turn < std::max(0.25, 0.35 * gap)) {
        c += inwards;
        continue;
      }
      // (as does a side that bows in next to a corner that hardly turns: a wave)
      if (turn < -0.12 || (turn < 0.75 && u[0] * v[0] + u[1] * v[1] > 0 && std::max(bowed(s[(i + k - 1) % k]), bowed(s[i])) > 0.03)) c += inwards;
    }
    return c;
  };
  double total = whole(pick);
  for (bool better = true; better && pick.size() > 3;) {
    better = false;
    const std::vector<int> was = pick;
    const int k = (int)was.size();
    for (int i = 0; i < k; ++i)
      for (int run = 1; run <= std::min(4, k - 3); ++run)
        for (int back = 0; back < 3; ++back) {
          // (left out altogether; or one corner put in their place, at either end of the run)
          std::vector<int> q;
          for (int j = 0; j < k; ++j) {
            const int d = (j - i + k) % k;
            if (d >= run || (back == 1 && d == 0 && run > 1) || (back == 2 && d == run - 1 && run > 1)) q.push_back(was[j]);
          }
          if (q.size() < 3 || q.size() == was.size()) continue;
          const double c = whole(q);
          if (c < total - 1e-6) total = c, pick = q, better = true;
        }
    // Or one put anywhere between its neighbours, in place of one or two (from a wiper's end
    // to the real corner), while something still costs a good deal.
    if (!better && total > price * k + 0.05 * length)
      for (int i = 0; i < k; ++i)
        for (int run = 1; run <= std::min(2, k - 2); ++run)
          for (const int t : cut) {
            const int q = was[(i + k - 1) % k], x = was[(i + run) % k], room = (x - q + n) % n;
            if ((t - q + n) % n < 6 || (t - q + n) % n > room - 6) continue;
            std::vector<int> r;
            for (int j = 0; j < k; ++j) {
              const int d = (j - i + k) % k;
              if (d == 0) r.push_back(t);
              else if (d >= run) r.push_back(was[j]);
            }
            const double c = whole(r);
            if (c < total - 0.05) total = c, pick = r, better = true;
          }
  }
  // Each cut moved to where its two sides fit best.
  const int K = (int)pick.size();
  for (int round = 0; round < 3; ++round)
    for (int k = 0; k < K; ++k) {
      const int q = pick[(k + K - 1) % K], x = pick[(k + 1) % K];
      int b = pick[k];
      double c = sideOf(e, q, b, false).cost + sideOf(e, b, x, false).cost;
      const int reach = std::max(2, n / m);
      for (int d = -reach; d <= reach; d += std::max(1, reach / 3)) {
        const int t = (pick[k] + d + n) % n;
        if ((t - q + n) % n < 6 || (x - t + n) % n < 6) continue;
        const double v = sideOf(e, q, t, false).cost + sideOf(e, t, x, false).cost;
        if (v < c - 1e-9) c = v, b = t;
      }
      pick[k] = b;
    }
  std::vector<Side> side;
  for (int k = 0; k < K; ++k) side.push_back(sideOf(e, pick[k], pick[(k + 1) % K], true));
  for (const Side& s : side)
    if (!std::isfinite(s.cost)) return best;
  // The corners: where the sides meet.
  std::vector<double> begin(K), end(K);
  best.corner.resize(K), best.middle.resize(K), best.round.assign(K, 0);
  for (int k = 0; k < K; ++k) {
    const Side &a = side[(k + K - 1) % K], &b = side[k];
    const V2 here = flat(e[pick[k]]);
    V2 c = here;
    const bool meets = meet(a, b, c);
    if (!meets || dist(c, here) > 0.6 * std::min(a.len, b.len)) {
      const V2 p = a.at(a.where(here)), q = b.at(b.where(here));
      c = {(p[0] + q[0]) / 2, (p[1] + q[1]) / 2};
    }
    end[(k + K - 1) % K] = a.where(c), begin[k] = b.where(c);
    best.corner[k] = {c[0], c[1], (a.deep(a.where(c)) + b.deep(b.where(c))) / 2};
  }
  for (int k = 0; k < K; ++k) {
    const double t = (begin[k] + end[k]) / 2;
    const V2 p = side[k].at(t);
    best.middle[k] = {p[0], p[1], side[k].deep(t)};
  }
  // Each corner's rounding: the one the edge follows best, to begin with.
  const double step = length / n;
  for (int k = 0; k < K; ++k) {
    const int q = (k + K - 1) % K, x = (k + 1) % K;
    const int a = (pick[q] + ((pick[k] - pick[q] + n) % n) / 2) % n, b = (pick[k] + ((pick[x] - pick[k] + n) % n) / 2) % n;
    const double room = std::min(dist(flat(best.corner[k]), flat(best.corner[q])), dist(flat(best.corner[k]), flat(best.corner[x]))) * kMost;
    double least_ = kInf;
    const int tries = 24;
    for (int i = 0; i <= tries; ++i) {
      const double r = room * i / tries;
      std::vector<V2> line;
      for (int t = 0; t <= 20; ++t) {
        const double w = 0.5 + (0.5 - (r > 0 ? walk(best.corner[k], best.middle[q], best.corner[q], r, kMost) : 0)) * t / 20;
        line.push_back(flat(onSide(best.corner[q], best.middle[q], best.corner[k], w)));
      }
      if (r > 0)
        for (const V2& p : cornerOf(best, k, r)) line.push_back(p);
      const double off = r > 0 ? walk(best.corner[k], best.middle[k], best.corner[x], r, kMost) : 0;
      for (int t = 0; t <= 20; ++t) line.push_back(flat(onSide(best.corner[k], best.middle[k], best.corner[x], off + (0.5 - off) * t / 20)));
      double c = 0;
      for (int p = a; p != b; p = (p + 1) % n) c += step * std::min(1.0, std::pow(toLine(line, flat(e[p]), false) / kOff, 2));
      if (c < least_ - 0.02) least_ = c, best.round[k] = r;
    }
  }
  settle(best, e, step, side, pick);
  best.cost = missOf(best, e, step) + price * K + std::max(0.0, whole(pick) - price * K - [&] {
    double c = 0;
    for (int k = 0; k < K; ++k) c += sideOf(e, pick[k], pick[(k + 1) % K], false).cost;
    return c;
  }());
  return best;
}

// The half of a loop on one side of x = 0 (sign), with its mirror image.
std::vector<P> halfOf(const std::vector<P>& l, double sign) {
  std::vector<P> half;
  // The longest run on that side, from crossing to crossing.
  const size_t n = l.size();
  size_t bestAt = 0, bestLen = 0;
  for (size_t i = 0; i < n; ++i) {
    if (l[i].x * sign <= 0 || l[(i + n - 1) % n].x * sign > 0) continue;
    size_t k = 0;
    while (k < n && l[(i + k) % n].x * sign > 0) ++k;
    if (k > bestLen) bestLen = k, bestAt = i;
  }
  if (bestLen < 8) return {};
  for (size_t k = 0; k < bestLen; ++k) half.push_back(l[(bestAt + k) % n]);
  std::vector<P> out = half;
  for (size_t k = half.size(); k-- > 0;) out.push_back({-half[k].x, half[k].y, half[k].z});
  return out;
}

// Both sides alike: every corner and middle with its own mirror image.
void even(Shape& s) {
  const auto pair = [](std::vector<P>& p, std::vector<double>* r) {
    std::vector<int> other(p.size(), -1);
    for (size_t i = 0; i < p.size(); ++i) {
      double best = 1.5;
      for (size_t j = 0; j < p.size(); ++j) {
        const double d = std::hypot(p[i].x + p[j].x, p[i].y - p[j].y);
        if (d < best) best = d, other[i] = (int)j;
      }
    }
    for (size_t i = 0; i < p.size(); ++i)
      if (other[i] < 0 || other[other[i]] != (int)i) return false;
    const std::vector<P> was = p;
    const std::vector<double> round = r ? *r : std::vector<double>();
    for (size_t i = 0; i < p.size(); ++i) {
      const P& o = was[other[i]];
      p[i] = {(was[i].x - o.x) / 2, (was[i].y + o.y) / 2, (was[i].z + o.z) / 2};
      if (r) (*r)[i] = (round[i] + round[other[i]]) / 2;
    }
    return true;
  };
  Shape t = s;
  if (pair(t.corner, &t.round) && pair(t.middle, nullptr)) draw(t), s = std::move(t);
}
}  // namespace

CleanOutline cleanOutline(const std::vector<V3>& loop, const V3& normal, bool centred, double larger) {
  CleanOutline out;
  if (loop.size() < 8) return out;
  const auto sound = [](const V3& p) { return std::isfinite(p[0]) && std::isfinite(p[1]) && std::isfinite(p[2]); };
  if (!sound(normal) || !(dot(normal, normal) > 0) || !std::all_of(loop.begin(), loop.end(), sound)) return out;
  V3 w = unit(normal);
  if (centred) w = unit({w[0], 0, w[2]});
  const V3 u = unit(cross(std::fabs(w[2]) < 0.9 || centred ? V3{0, 0, 1} : V3{1, 0, 0}, w)), v = cross(w, u);
  const V3 across = centred && std::fabs(u[1]) < 0.99 ? V3{0, 1, 0} : u;  // (a roof window: straight up)
  const V3 up = centred && std::fabs(u[1]) < 0.99 ? cross(w, across) : v;
  std::vector<P> l;
  for (const V3& p : loop) l.push_back({dot(p, across) * larger, dot(p, up) * larger, dot(p, w) * larger});
  if (areaOf(l) < 0) std::reverse(l.begin(), l.end());
  const std::vector<P> e = evenly(l, 0.2);
  Shape s;
  if (!centred) s = shapeOf(l);
  else {
    // How far the halves agree, and where glass is seen (on either side: the car is even).
    std::vector<V2> ring, seen;
    double lo = kInf, hi = -kInf, x1 = 0;
    for (const P& p : e) ring.push_back(flat(p)), lo = std::min(lo, p.y), hi = std::max(hi, p.y), x1 = std::max(x1, std::fabs(p.x));
    int both = 0;
    for (int i = 0; i < 30; ++i)
      for (int j = 0; j < 40; ++j) {
        const double x = x1 * (i + 0.5) / 30, y = lo + (hi - lo) * (j + 0.5) / 40;
        const bool a = inside(ring, {x, y}), b = inside(ring, {-x, y});
        both += a && b;
        if (a || b) seen.push_back({x, y});
      }
    // Something in the way may take half of one side; with less in common it is no even window.
    const double agree = seen.empty() ? 0 : double(both) / seen.size();
    const bool alike = agree > 0.45;
    std::array<Shape, 3> tried;
    tbb::parallel_for(0, alike ? 3 : 1, [&](int k) {
      if (k == 0) {
        tried[0] = shapeOf(l);
        return;
      }
      const std::vector<P> half = halfOf(evenly(l, 0.1), k == 1 ? 1.0 : -1.0);
      if (!half.empty()) tried[k] = shapeOf(half);
    });
    s = tried[0];
    // The cleaner half counts for both. The less they agree, the cleaner it must be; and
    // glass seen on either side has to lie in it: things in the way only take away.
    double around = 0;
    evenly(l, 0.2, &around);
    const double gain = 0.2 + std::max(0.0, 0.85 - agree) * 0.1 * around;
    double least = s.cost - gain;
    for (int k = 1; k < 3; ++k) {
      Shape& t = tried[k];
      // (at the same price for a side: a narrower half is not cleaner for being short)
      t.cost += std::max(0.0, s.price - t.price) * t.corner.size();
      if (!(t.cost < least)) continue;
      size_t lost = 0;
      for (const V2& p : seen) lost += !inside(t.curve, p);
      if (lost > 0.06 * seen.size()) continue;
      least = t.cost, s = std::move(t);
    }
    if (alike && std::isfinite(s.cost)) even(s);
  }
  if (!std::isfinite(s.cost) || s.corner.size() < 3) return out;
  if (crosses(s.curve)) {
    std::fill(s.round.begin(), s.round.end(), 0);
    draw(s);
    if (crosses(s.curve)) return out;
  }
  const auto car = [&](const P& p) {
    V3 q;
    for (int k = 0; k < 3; ++k) q[k] = std::round((across[k] * p.x + up[k] * p.y + w[k] * p.z) / larger * 1000) / 1000;
    return q;
  };
  // A rounding is measured flat here, and along the glass itself where it is drawn.
  const auto onGlass = [&](size_t k) {
    if (!(s.round[k] > 0)) return 0.0;
    const size_t n = s.corner.size(), q = (k + n - 1) % n, x = (k + 1) % n;
    double sum = 0;
    for (const auto& [m, b] : {std::pair<const P&, const P&>{s.middle[q], s.corner[q]}, {s.middle[k], s.corner[x]}}) {
      const double to = walk(s.corner[k], m, b, s.round[k], kMost);
      P p = s.corner[k];
      for (int i = 1; i <= 20; ++i) {
        const P o = onSide(s.corner[k], m, b, to * i / 20);
        sum += std::sqrt((o.x - p.x) * (o.x - p.x) + (o.y - p.y) * (o.y - p.y) + (o.z - p.z) * (o.z - p.z)) / 2;
        p = o;
      }
    }
    return sum;
  };
  for (size_t k = 0; k < s.corner.size(); ++k) {
    out.points.push_back(car(s.corner[k])), out.points.push_back(car(s.middle[k]));
    out.rounds.push_back(std::round(onGlass(k) / larger * 100) / 100), out.rounds.push_back(0);
  }
  // Where the edge runs elsewhere for more than a millimetre: to look at.
  size_t on = 0;
  std::vector<double> d(e.size());
  for (size_t i = 0; i < e.size(); ++i) d[i] = toLine(s.curve, flat(e[i]), true), on += d[i] < 0.3 * larger;
  out.within = double(on) / e.size();
  out.sure = out.within > 0.95;
  const size_t n = e.size();
  size_t first = 0;
  while (first < n && d[first] >= 0.4 * larger) ++first;
  for (size_t i = 0; i < n && first < n;) {
    if (d[(first + i) % n] < 0.4 * larger) {
      ++i;
      continue;
    }
    size_t k = i, top = i;
    while (k < n && d[(first + k) % n] >= 0.4 * larger) {
      if (d[(first + k) % n] > d[(first + top) % n]) top = k;
      ++k;
    }
    if ((k - i) * 0.2 > larger && d[(first + top) % n] > 0.6 * larger) out.doubt.push_back(car(e[(first + top) % n]));
    i = k;
  }
  return out;
}

nlohmann::json tellOutline(const CleanOutline& o) {
  return {{"points", o.points}, {"rounds", o.rounds}, {"doubt", o.doubt}, {"within", std::round(o.within * 1000) / 1000}, {"sure", o.sure}};
}

}  // namespace anvil
