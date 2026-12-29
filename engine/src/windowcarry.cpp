// "carry": the outlines of windows and lamps go along when the body under them changes. One question is
// about one step of the change: `from` (a body kept by "lay" or by the carry before this one) and the body
// after it (`car`, sent with its mesh unless it is kept). The page's worker asks once for each step that
// matters; most changes are one.
//
// Most tools that move the body (Chop, Scale, Orient, Stretch, Body shape, Smooth) keep its triangles and
// only move their corners. Then no rule of any tool is needed: every spot of an outline lies on a triangle
// of the old body, and goes where that triangle went. Tools that make other triangles (Repair, Reduce,
// Rebuild, Delete) leave the body where it is: there the outline stays, is put on the new surface when it
// came off it a little, and it is measured how well the body still lies under it.
//
// outlines: [{points, rounds, normal}]: a corner and the middle of a side in turn, as the page keeps them.
//   -> outlines: [{points, rounds, normal, off, edge, how, sure, why}]
//   off, edge: how far its spots, and the line through them, lie off the new body (mm); how: moved, stays, laid
//   why, when it is not sure: off (the body is not there any more, or it was not there before), squeezed (less than
//   half as high or wide for its size), crossed (its line runs through itself), unknown (no body to compare with)
// spots: [{at, normal}] -> spots: [{at, normal, off, size, sure}]; size: how much larger the body got there
// turned: {about, crossed, aside}: the front is the back now, left is right now, or the car's length lies another way
#include <algorithm>
#include <array>
#include <cmath>
#include <cstddef>
#include <cstdint>
#include <memory>
#include <string>
#include <utility>
#include <vector>

#include <nlohmann/json.hpp>

#include "bvh.h"
#include "mesh.h"
#include "queries.h"
#include "rays.h"
#include "windowglass.h"
#include "windowlay.h"

namespace anvil {

namespace {

// An outline, and each point of it, may lie so much further off the new body than it did off the old one (mm).
constexpr double kAway = 0.3;
// Closer than this a point is left as it is.
constexpr double kClose = 0.1;
// An outline that lies further than this off the body it was made on (mm) was never on it.
constexpr double kNotOn = 1;

Vec3 operator+(const Vec3& a, const Vec3& b) { return {a[0] + b[0], a[1] + b[1], a[2] + b[2]}; }
Vec3 operator-(const Vec3& a, const Vec3& b) { return {a[0] - b[0], a[1] - b[1], a[2] - b[2]}; }
Vec3 operator*(const Vec3& a, double f) { return {a[0] * f, a[1] * f, a[2] * f}; }
double dot(const Vec3& a, const Vec3& b) { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; }
Vec3 cross(const Vec3& a, const Vec3& b) { return {a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]}; }
double length(const Vec3& a) { return std::sqrt(dot(a, a)); }
Vec3 unit(const Vec3& a) {
  const double l = length(a);
  return l > 0 ? a * (1 / l) : a;
}
Vec3 at(const Mesh& m, uint32_t v) { return {m.pos[size_t(v) * 3], m.pos[size_t(v) * 3 + 1], m.pos[size_t(v) * 3 + 2]}; }

/** How a small patch turned and grew: x -> turn · x · grown. */
struct Turn {
  std::array<Vec3, 3> row{Vec3{1, 0, 0}, Vec3{0, 1, 0}, Vec3{0, 0, 1}};
  double grown = 1;
  double alike = 0;  // how well it lays the one on the other: 1 is exactly
  Vec3 operator()(const Vec3& v) const { return {dot(row[0], v), dot(row[1], v), dot(row[2], v)}; }
};

/** The turn that lays a on b best (Horn 1987, by quaternions), both about their middle. */
Turn turnOf(const std::vector<Vec3>& a, const std::vector<Vec3>& b) {
  Turn t;
  if (a.size() < 3) return t;
  Vec3 ma{0, 0, 0}, mb{0, 0, 0};
  for (size_t i = 0; i < a.size(); ++i) ma = ma + a[i], mb = mb + b[i];
  ma = ma * (1.0 / a.size()), mb = mb * (1.0 / a.size());
  double S[3][3] = {}, wide = 0, wideB = 0;
  for (size_t i = 0; i < a.size(); ++i) {
    const Vec3 p = a[i] - ma, q = b[i] - mb;
    wide += dot(p, p), wideB += dot(q, q);
    for (int r = 0; r < 3; ++r)
      for (int c = 0; c < 3; ++c) S[r][c] += p[r] * q[c];
  }
  if (!(wide > 0) || !(wideB > 0)) return t;
  t.grown = std::sqrt(wideB / wide);
  double N[4][4] = {{S[0][0] + S[1][1] + S[2][2], S[1][2] - S[2][1], S[2][0] - S[0][2], S[0][1] - S[1][0]},
                    {0, S[0][0] - S[1][1] - S[2][2], S[0][1] + S[1][0], S[2][0] + S[0][2]},
                    {0, 0, -S[0][0] + S[1][1] - S[2][2], S[1][2] + S[2][1]},
                    {0, 0, 0, -S[0][0] - S[1][1] + S[2][2]}};
  for (int r = 0; r < 4; ++r)
    for (int c = 0; c < r; ++c) N[r][c] = N[c][r];
  // Its largest own direction, by turning the off-diagonal away (Jacobi).
  double V[4][4] = {{1, 0, 0, 0}, {0, 1, 0, 0}, {0, 0, 1, 0}, {0, 0, 0, 1}};
  for (int sweep = 0; sweep < 30; ++sweep) {
    double off = 0, on = 0;
    for (int r = 0; r < 4; ++r)
      for (int c = 0; c < 4; ++c) (r == c ? on : off) += N[r][c] * N[r][c];
    if (off <= 1e-24 * on) break;
    for (int p = 0; p < 3; ++p)
      for (int q = p + 1; q < 4; ++q) {
        if (N[p][q] == 0) continue;
        const double th = (N[q][q] - N[p][p]) / (2 * N[p][q]), tn = (th >= 0 ? 1 : -1) / (std::fabs(th) + std::sqrt(th * th + 1)), c = 1 / std::sqrt(tn * tn + 1), s = tn * c;
        for (int k = 0; k < 4; ++k) {
          const double x = N[k][p], y = N[k][q];
          N[k][p] = c * x - s * y, N[k][q] = s * x + c * y;
        }
        for (int k = 0; k < 4; ++k) {
          const double x = N[p][k], y = N[q][k];
          N[p][k] = c * x - s * y, N[q][k] = s * x + c * y;
        }
        for (int k = 0; k < 4; ++k) {
          const double x = V[k][p], y = V[k][q];
          V[k][p] = c * x - s * y, V[k][q] = s * x + c * y;
        }
      }
  }
  int best = 0;
  for (int k = 1; k < 4; ++k)
    if (N[k][k] > N[best][best]) best = k;
  t.alike = N[best][best] / std::sqrt(wide * wideB);
  const double w = V[0][best], x = V[1][best], y = V[2][best], z = V[3][best];
  t.row = {Vec3{w * w + x * x - y * y - z * z, 2 * (x * y - w * z), 2 * (x * z + w * y)},
           Vec3{2 * (x * y + w * z), w * w - x * x + y * y - z * z, 2 * (y * z - w * x)},
           Vec3{2 * (x * z - w * y), 2 * (y * z + w * x), w * w - x * x - y * y + z * z}};
  return t;
}

/** The way a closed line faces, by its own points; its length is twice the area. */
Vec3 facingOf(const std::vector<Vec3>& l) {
  Vec3 n{0, 0, 0};
  for (size_t i = 0; i < l.size(); ++i) n = n + cross(l[i] - l[0], l[(i + 1) % l.size()] - l[0]);
  return n;
}

/** v, turned as a was turned into b by the shortest way. */
Vec3 turnedAlong(const Vec3& v, const Vec3& a, const Vec3& b) {
  const Vec3 axis = cross(a, b);
  const double c = dot(a, b);
  if (c < -0.999999) return v * -1;
  return v * c + cross(axis, v) + axis * (dot(axis, v) / (1 + c));
}

/** Whether the triangles of one body are those of another with their corners moved. */
struct Same {
  bool yes = false, all = false;
};
Same sameTriangles(const Mesh& a, const Mesh& b) {
  Same s;
  const size_t F = a.faceCount(), G = b.faceCount();
  if (!F || !G || b.vertexCount() < a.vertexCount()) return s;
  // (Wound either way: a mirrored body has them the other way round, and so has one that was inside out.)
  const auto alike = [](const uint32_t* p, const uint32_t* q) {
    for (int k = 0; k < 3; ++k)
      if (p[0] == q[k]) return (p[1] == q[(k + 1) % 3] && p[2] == q[(k + 2) % 3]) || (p[1] == q[(k + 2) % 3] && p[2] == q[(k + 1) % 3]);
    return false;
  };
  if (F == G) {
    size_t f = 0;
    while (f < F && alike(&a.idx[f * 3], &b.idx[f * 3])) ++f;
    if (f == F) return {true, true};
  }
  // Some were divided or taken away: the others still have their numbers. (By their lowest corner, to find them.)
  std::vector<uint32_t> start(b.vertexCount() + 1, 0), list(G);
  const auto low = [](const uint32_t* t) { return std::min({t[0], t[1], t[2]}); };
  for (size_t f = 0; f < G; ++f) ++start[low(&b.idx[f * 3]) + 1];
  for (size_t v = 1; v < start.size(); ++v) start[v] += start[v - 1];
  std::vector<uint32_t> next(start.begin(), start.end() - 1);
  for (size_t f = 0; f < G; ++f) list[next[low(&b.idx[f * 3])]++] = uint32_t(f);
  size_t same = 0;
  for (size_t f = 0; f < F; ++f) {
    const uint32_t v = low(&a.idx[f * 3]);
    for (uint32_t i = start[v]; i < start[v + 1]; ++i)
      if (alike(&a.idx[f * 3], &b.idx[size_t(list[i]) * 3])) {
        ++same;
        break;
      }
  }
  s.yes = same * 10 >= F * 6;
  return s;
}

/** Where the spots of the old body are on the new one. */
class Moved {
 public:
  Moved(const LayBody& from, const LayBody& to) : from_(from), to_(to), same_(sameTriangles(from.mesh, to.mesh)) {
    if (!same_.yes) return;
    // All corners together tell how the whole car turned, and whether it was mirrored: which of the two lays them on
    // their new places best. (Not the way the triangles are wound: Repair turns those over where they stand.)
    std::vector<Vec3> a, b, over;
    for (size_t v = 0; v < from.mesh.vertexCount(); ++v) {
      const Vec3 n = at(to.mesh, uint32_t(v));
      a.push_back(at(from.mesh, uint32_t(v))), b.push_back(n), over.push_back({n[0], -n[1], n[2]});
    }
    const Turn plain = turnOf(a, b), mirror = turnOf(a, over);
    mirrored_ = mirror.alike > plain.alike + 1e-6;
    const Turn& t = mirrored_ ? mirror : plain;
    // Where the back and the right of the car went.
    const double back = t({1, 0, 0})[0], right = t({0, 1, 0})[1] * (mirrored_ ? -1 : 1);
    about_ = back < -0.7, crossed_ = right < -0.7, aside_ = std::fabs(back) <= 0.7 || std::fabs(right) <= 0.7;
  }
  bool known() const { return same_.yes; }
  bool mirrored() const { return mirrored_; }
  nlohmann::json turned() const { return {{"about", about_}, {"crossed", crossed_}, {"aside", aside_}}; }
  Vec3 operator()(const Vec3& p) const {
    if (!same_.yes) return p;
    const auto hit = from_.near->closestPointToPoint(p);
    if (!hit) return p;
    const auto c = from_.near->corners(hit->face);
    const Vec3 q = hit->point, A = at(from_.mesh, c[0]), B = at(from_.mesh, c[1]), C = at(from_.mesh, c[2]);
    // Its place in the triangle.
    const Vec3 u = B - A, v = C - A, w = q - A;
    const double uu = dot(u, u), uv = dot(u, v), vv = dot(v, v), uw = dot(u, w), vw = dot(v, w), det = uu * vv - uv * uv;
    double s = 0, t = 0;
    if (det > 1e-14 * uu * vv) s = (vv * uw - uv * vw) / det, t = (uu * vw - uv * uw) / det;
    else if (uu >= vv && uu > 0) s = uw / uu;  // (a sliver: along its longest side)
    else if (vv > 0) t = vw / vv;
    const Vec3 a = at(to_.mesh, c[0]), b = at(to_.mesh, c[1]), d = at(to_.mesh, c[2]);
    Vec3 out = a + (b - a) * s + (d - a) * t;
    // (Divided near a spot: the finer triangles may bend where the old one was flat.)
    if (!same_.all)
      if (const auto on = to_.near->closestPointToPoint(out)) out = on->point;
    const Vec3 above = p - q;
    if (length(above) < 1e-4) return out;
    // It lay a little off the body, over a hole say: as far off, the way the body round it turned.
    const Turn r = turnRound(q, std::max(1.0, 2 * length(above)));
    Vec3 o = r(above) * r.grown;
    if (mirrored_) o = {o[0], -o[1], o[2]};
    return out + o;
  }

 private:
  const LayBody &from_, &to_;
  const Same same_;
  bool mirrored_ = false, about_ = false, crossed_ = false, aside_ = false;
  Turn turnRound(const Vec3& q, double reach) const {
    std::vector<Vec3> a, b;
    const size_t V = from_.mesh.vertexCount();
    // Wider until there are some corners round it, on coarse models.
    for (int i = 0; i < 12 && a.size() < 12; ++i, reach *= 2) {
      a.clear(), b.clear();
      for (size_t v = 0; v < V; ++v) {
        const Vec3 p = at(from_.mesh, uint32_t(v));
        if (std::fabs(p[0] - q[0]) > reach || std::fabs(p[1] - q[1]) > reach || std::fabs(p[2] - q[2]) > reach) continue;
        Vec3 n = at(to_.mesh, uint32_t(v));
        if (mirrored_) n[1] = -n[1];
        a.push_back(p), b.push_back(n);
      }
    }
    return turnOf(a, b);
  }
};

struct Line {
  std::vector<Vec3> points;
  std::vector<double> rounds;
  Vec3 normal;
};
/** The same line gone round the other way, a corner still first. */
template <class T>
std::vector<T> flipped(const std::vector<T>& l) {
  std::vector<T> out(l.size());
  for (size_t i = 0; i < l.size(); ++i) out[i] = l[(l.size() - i) % l.size()];
  return out;
}

Line lineMoved(const Line& o, const Moved& move) {
  Line n;
  for (const Vec3& p : o.points) n.points.push_back(move(p));
  // It faces the other way as far as its points turned: that turn first, then what it leans more or less than before.
  std::vector<Vec3> seen = n.points;
  if (move.mirrored())
    for (Vec3& p : seen) p[1] = -p[1];
  const Turn t = turnOf(o.points, seen);
  const Vec3 a = unit(t(facingOf(o.points))), b = unit(facingOf(seen));
  n.normal = unit(length(a) > 0 && length(b) > 0 ? turnedAlong(t(o.normal), a, b) : t(o.normal));
  // A rounding gets longer or shorter with the two sides it lies between.
  const size_t N = o.points.size();
  for (size_t i = 0; i < N; ++i) {
    const auto grown = [&](size_t j) {
      const double was = length(o.points[i] - o.points[j]);
      return was > 0 ? length(n.points[i] - n.points[j]) / was : 1.0;
    };
    n.rounds.push_back(i < o.rounds.size() ? o.rounds[i] * std::sqrt(grown((i + 1) % N) * grown((i + N - 1) % N)) : 0);
  }
  if (move.mirrored()) n.normal[1] = -n.normal[1], n.points = flipped(n.points), n.rounds = flipped(n.rounds);
  return n;
}

std::vector<Vec3> drawn(const Line& l, double step) {
  std::vector<uint8_t> corners(l.points.size());
  for (size_t i = 0; i < corners.size(); ++i) corners[i] = i % 2 == 0;
  return drawnOutline(l.points, corners, l.rounds, step);
}

using P2 = std::array<double, 2>;
std::vector<P2> flat(const std::vector<Vec3>& l, const Vec3& normal) {
  const Vec3 n = unit(normal), u = unit(std::fabs(n[2]) < 0.9 ? cross({0, 0, 1}, n) : cross({1, 0, 0}, n)), v = cross(n, u);
  std::vector<P2> out;
  for (const Vec3& p : l) out.push_back({dot(p, u), dot(p, v)});
  return out;
}
/** How narrow a line is for how long it is, seen along its facing (0 to 1). */
double narrow(const std::vector<P2>& l) {
  double least = INFINITY, most = 0;
  for (int i = 0; i < 36; ++i) {
    const double c = std::cos(i * 3.14159265358979 / 36), s = std::sin(i * 3.14159265358979 / 36);
    double lo = INFINITY, hi = -INFINITY;
    for (const P2& p : l) lo = std::min(lo, p[0] * c + p[1] * s), hi = std::max(hi, p[0] * c + p[1] * s);
    least = std::min(least, hi - lo), most = std::max(most, hi - lo);
  }
  return most > 0 ? least / most : 0;
}
bool crossesItself(const std::vector<P2>& l) {
  const size_t n = l.size();
  const auto side = [&](size_t a, size_t b, size_t c) { return (l[b][0] - l[a][0]) * (l[c][1] - l[a][1]) - (l[b][1] - l[a][1]) * (l[c][0] - l[a][0]); };
  for (size_t i = 0; i < n; ++i)
    for (size_t j = i + 2; j < n; ++j) {
      const size_t i2 = (i + 1) % n, j2 = (j + 1) % n;
      if (j2 == i) continue;
      if (side(i, i2, j) * side(i, i2, j2) < 0 && side(j, j2, i) * side(j, j2, i2) < 0) return true;
    }
  return false;
}

nlohmann::json listed(const std::vector<Vec3>& l) {
  nlohmann::json out = nlohmann::json::array();
  for (const Vec3& p : l) out.push_back({p[0], p[1], p[2]});
  return out;
}

}  // namespace

QueryOut carryOutlines(const Mesh& mesh, const nlohmann::json& params) {
  QueryOut out;
  const std::string was = params.value("from", std::string());
  // (Looked up first: the new body may push it out of what is kept.)
  const auto from = was.empty() ? nullptr : keptLayBody(was);
  const auto to = layBody(mesh, params);
  if (!to || (!was.empty() && !from)) {
    out.value = {{"gone", !to ? params.value("car", std::string()) : was}};
    return out;
  }
  const std::unique_ptr<Moved> move = from ? std::make_unique<Moved>(*from, *to) : nullptr;
  const bool known = move && move->known();
  const double step = 0.5 / glassScale(to->mesh);

  nlohmann::json outlines = nlohmann::json::array(), spots = nlohmann::json::array();
  for (const auto& o : params.value("outlines", nlohmann::json::array())) {
    Line old;
    old.points = pointsOf(o.at("points"));
    old.normal = facingWay(pointOf(o.at("normal")));
    for (const auto& r : o.value("rounds", nlohmann::json::array())) old.rounds.push_back(r.is_number() ? r.get<double>() : 0);
    old.rounds.resize(old.points.size(), 0);
    if (old.points.size() < 3) throw StepError("The outline of a window or lamp is damaged. Take it away and make it again.");
    Line now = known ? lineMoved(old, *move) : old;
    const std::vector<Vec3> oldLine = drawn(old, step);
    const double wasOff = from ? liesOff(*from, old.points) : 0, wasEdge = from ? liesOff(*from, oldLine) : 0;
    const double off = liesOff(*to, now.points);
    std::string how = known ? "moved" : "stays", why;
    if (off > wasOff + kAway || wasOff > kNotOn) why = "off";
    if (!known)
      // The body stands where it stood, with another skin over it: each point goes to the nearest place on that, so never
      // further than it came off. (Not along the facing: beside a mirror or a step that ends on top of it.)
      for (Vec3& p : now.points) {
        const double had = from ? liesOff(*from, {p}) : 0;
        const auto hit = to->near->closestPointToPoint(p);
        if (!hit || hit->distance <= had + kClose) continue;
        if (hit->distance > had + kAway) why = "off";  // (the skin is gone there: it stays)
        else p = hit->point, how = "laid";
      }
    const std::vector<Vec3> line = drawn(now, step);
    const double edge = liesOff(*to, line);
    if (why.empty() && edge > wasEdge + std::max(kAway, 0.01 * boundsOf(to->mesh.pos).size[0])) why = "off";
    if (why.empty() && known) {
      const auto a = flat(oldLine, old.normal), b = flat(line, now.normal);
      if (crossesItself(b) && !crossesItself(a)) why = "crossed";
      else if (narrow(b) < 0.5 * narrow(a)) why = "squeezed";
    }
    if (!from) why = "unknown";
    outlines.push_back({{"points", listed(now.points)}, {"rounds", now.rounds}, {"normal", {now.normal[0], now.normal[1], now.normal[2]}}, {"off", off}, {"edge", edge}, {"how", how}, {"sure", why.empty()}, {"why", why}});
  }
  for (const auto& s : params.value("spots", nlohmann::json::array())) {
    // A small ring round it, on the body, tells how the body turned and grew there.
    const Vec3 p = pointOf(s.at("at")), n = facingWay(pointOf(s.at("normal")));
    const Vec3 u = unit(std::fabs(n[2]) < 0.9 ? cross({0, 0, 1}, n) : cross({1, 0, 0}, n)), v = cross(n, u);
    Line ring;
    ring.normal = n;
    for (int i = 0; i < 12; ++i) {
      const double t = i * 3.14159265358979 / 6;
      Vec3 q = p + u * (0.5 * std::cos(t)) + v * (0.5 * std::sin(t));
      if (known)
        if (const auto hit = from->near->closestPointToPoint(q)) q = hit->point;
      ring.points.push_back(q);
    }
    const Line now = known ? lineMoved(ring, *move) : ring;
    Vec3 there = known ? (*move)(p) : p;
    const double off = liesOff(*to, {there}), wasOff = from ? liesOff(*from, {p}) : 0;
    if (!known && off >= 1e-4)
      if (const auto hit = to->near->closestPointToPoint(there)) there = hit->point;
    double a = 0, b = 0;
    for (size_t i = 0; i < ring.points.size(); ++i) a += length(ring.points[i] - ring.points[(i + 1) % ring.points.size()]), b += length(now.points[i] - now.points[(i + 1) % now.points.size()]);
    spots.push_back({{"at", {there[0], there[1], there[2]}}, {"normal", {now.normal[0], now.normal[1], now.normal[2]}}, {"off", off}, {"size", a > 0 && b > 0 ? b / a : 1.0}, {"sure", from && off <= wasOff + kAway}});
  }
  out.value = {{"outlines", outlines}, {"spots", spots}, {"same", known}};
  if (known) out.value["turned"] = move->turned();
  return out;
}

}  // namespace anvil
