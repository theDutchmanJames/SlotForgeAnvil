// The Eraser, through the whole wall (wallcut.h).
//
//   shape     what was drawn, as it was seen: the line, in perspective as a cone; a stroke of the brush square to
//             the wall under it, on a panel that bends in more than one direction; picked triangles the same way.
//   looks     at every 0.1 to 0.3 mm inside of it one look along the way it is cut: where does the material
//             start, where does it end, and what comes behind it. A sheet close behind the first is the same wall.
//   far side  what is seen through a window is not this wall, and stays.
//   floor     how deep the solid goes: behind the wall and before what comes next, as smooth as those allow. Where
//             the wall runs on along the way he looked (a door under the roof, the foot of a pillar) there is no
//             end to find: the floor goes on there from what is beside it, no deeper than was asked.
//
// The sides of the solid are the line itself, so the cut has clean sides whatever the wall does there; and as its
// floor lies in the air behind the wall, no bits of the wall are left.
#include "wallcut.h"

#include <algorithm>
#include <array>
#include <cmath>
#include <functional>
#include <limits>
#include <map>
#include <memory>

#include <manifold/cross_section.h>
#include <tbb/parallel_for.h>

#include "bvh.h"
#include "drawnarea.h"
#include "rays.h"
#include "skins.h"
#include "stopjob.h"

namespace anvil {
namespace drawn {

namespace {

using manifold::CrossSection;
using manifold::Manifold;
using manifold::vec2;
using manifold::vec3;

constexpr double kFar = std::numeric_limits<double>::infinity();
constexpr double kPi = 3.14159265358979323846;
constexpr double kAir = 0.2;     // mm: how far behind the wall the floor lies, where there is room
constexpr double kDouble = 0.6;  // mm: a sheet this close behind the wall belongs to it
constexpr double kSmall = 25;    // mm2: what lies behind it and is no larger is no wall of its own
constexpr double kNarrow = 3;    // mm: nor what is no wider
constexpr double kThin = 0.4;    // mm: what would stay beside the line thinner than this is no wall any more, and goes along
constexpr double kLean = 1;      // how much the floor may lean: so much deeper for each mm along
constexpr double kOneWay = 25;   // degrees: a stroke is cut in one direction as long as the wall turns no more than this from it
const char* const kGone = "The area does not lie on the body any more, because an earlier step changed it there. Remove this step and select the area again.";

double dot(const V3& a, const V3& b) { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; }
V3 cross(const V3& a, const V3& b) { return {a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]}; }
V3 plus(const V3& a, const V3& b, double k = 1) { return {a[0] + b[0] * k, a[1] + b[1] * k, a[2] + b[2] * k}; }
V3 times(const V3& a, double k) { return {a[0] * k, a[1] * k, a[2] * k}; }
double length(const V3& a) { return std::sqrt(dot(a, a)); }
V3 unit(const V3& a) {
  const double l = length(a);
  return l > 0 ? times(a, 1 / l) : V3{0, 0, 0};
}

/** The body, for looking at it. */
struct Seen {
  Mesh m;
  std::unique_ptr<RayCaster> cast;
  std::unique_ptr<MeshBVH> near1;
  Bounds box;
  explicit Seen(const Manifold& body) {
    const manifold::MeshGL64 g = body.GetMeshGL64();
    m.pos.resize(g.NumVert() * 3);
    for (size_t v = 0; v < g.NumVert(); ++v)
      for (size_t k = 0; k < 3; ++k) m.pos[v * 3 + k] = float(g.vertProperties[v * g.numProp + k]);
    m.idx.assign(g.triVerts.begin(), g.triVerts.end());
    cast = std::make_unique<RayCaster>(m.pos, m.idx), box = boundsOf(m.pos);
  }
  const MeshBVH& tree() {
    if (!near1) near1 = std::make_unique<MeshBVH>(m.pos, m.idx);
    return *near1;
  }
  V3 corner(uint32_t v) const { return {m.pos[size_t(v) * 3], m.pos[size_t(v) * 3 + 1], m.pos[size_t(v) * 3 + 2]}; }
  V3 facing(size_t f) const {
    const V3 a = corner(m.idx[f * 3]);
    return cross(plus(corner(m.idx[f * 3 + 1]), a, -1), plus(corner(m.idx[f * 3 + 2]), a, -1));
  }
};

/** What is cut in one direction. (a, b) lies on a plane before the user, d is how deep behind it, along w. */
struct Shape {
  V3 o{0, 0, 0}, u, v, w;
  double flat = 0;  // above 0: seen from o, and a, b are as they are this far from it
  CrossSection outline;
  bool cut = false;
  V3 over{0, 0, 0};
  double from = 0;
  std::function<double(double, double, double&)> on;  // how deep the painted surface lies, and how far off it may be found; NaN: not there

  void look(const V3& way) {
    w = unit(way), u = unit(cross(std::fabs(w[2]) < 0.9 ? V3{0, 0, 1} : V3{1, 0, 0}, w)), v = cross(w, u);
  }
  V3 way(double a, double b) const { return flat > 0 ? plus(plus(w, u, a / flat), v, b / flat) : w; }
  V3 at(double a, double b, double d) const {
    return flat > 0 ? plus(o, way(a, b), d) : plus(plus(plus(o, u, a), v, b), w, d);
  }
  vec2 seen(const V3& p) const {
    const V3 q = plus(p, o, -1);
    const double k = flat > 0 ? flat / std::max(dot(q, w), 1e-6) : 1;
    return {dot(q, u) * k, dot(q, v) * k};
  }
};

/** How the wall lies at one place of the grid. */
struct Spot {
  double before = -kFar;             // what is before it all, and stays, ends here
  double first = kFar;               // a thing on the painted wall, as a wiper: it goes along. Else the same as start
  double start = kFar, end = kFar;  // the material that was seen
  double next = kFar;                // and where the next starts
  std::vector<std::pair<double, double>> behind;  // all that comes after it, the last first
  bool any() const { return start < kFar; }
};

struct Grid {
  double a0 = 0, b0 = 0, cell = 0.25;
  int na = 0, nb = 0;
  size_t size() const { return size_t(na) * size_t(nb); }
  double a(int i) const { return a0 + i * cell; }
  double b(int k) const { return b0 + k * cell; }
  double read(const std::vector<double>& h, double x, double y) const {
    const double p = std::clamp((x - a0) / cell, 0.0, na - 1.001), q = std::clamp((y - b0) / cell, 0.0, nb - 1.001);
    const size_t i = size_t(p), k = size_t(q), at = k * size_t(na) + i;
    const double s = p - double(i), t = q - double(k);
    return (h[at] * (1 - s) + h[at + 1] * s) * (1 - t) + (h[at + size_t(na)] * (1 - s) + h[at + size_t(na) + 1] * s) * t;
  }
};

/** Nowhere less deep than what it is given, and leaning no more than so. -infinity: nothing asked there. */
std::vector<double> leaning(const Grid& g, std::vector<double> v, double lean) {
  const double one = lean * g.cell, across = one * std::sqrt(2.0);
  const auto at = [&](int i, int k) -> double& { return v[size_t(k) * size_t(g.na) + size_t(i)]; };
  for (const int way : {1, -1})
    for (int k = way > 0 ? 0 : g.nb - 1; k >= 0 && k < g.nb; k += way)
      for (int i = way > 0 ? 0 : g.na - 1; i >= 0 && i < g.na; i += way) {
        double& x = at(i, k);
        if (i - way >= 0 && i - way < g.na) x = std::max(x, at(i - way, k) - one);
        if (k - way < 0 || k - way >= g.nb) continue;
        x = std::max(x, at(i, k - way) - one);
        for (const int s : {-1, 1})
          if (i + s >= 0 && i + s < g.na) x = std::max(x, at(i + s, k - way) - across);
      }
  return v;
}

/** A height over the grid between lo and hi, as smooth as they allow: a skin drawn over what sticks out. */
std::vector<double> stretched(const Grid& g, const std::vector<double>& lo, const std::vector<double>& hi) {
  const size_t N = g.size();
  std::vector<double> h = leaning(g, lo, kLean);  // (a good guess to start from)
  if (std::none_of(h.begin(), h.end(), [](double v) { return std::isfinite(v); })) {
    h.assign(N, kFar);
    for (size_t i = 0; i < N; ++i) h[i] = -hi[i];
    h = leaning(g, h, kLean);
    for (double& v : h) v = -v;
  }
  for (size_t i = 0; i < N; ++i) h[i] = std::min(h[i], hi[i]);
  constexpr double kMore = 1.85;
  for (int pass = 0; pass < 200; ++pass) {
    if (pass % 50 == 0) stopPoint();
    double most = 0;
    for (int k = 0; k < g.nb; ++k)
      for (int i = 0; i < g.na; ++i) {
        const size_t at = size_t(k) * size_t(g.na) + size_t(i);
        double sum = 0;
        int n = 0;
        if (i > 0) sum += h[at - 1], ++n;
        if (i + 1 < g.na) sum += h[at + 1], ++n;
        if (k > 0) sum += h[at - size_t(g.na)], ++n;
        if (k + 1 < g.nb) sum += h[at + size_t(g.na)], ++n;
        const double to = std::clamp(h[at] + kMore * (sum / n - h[at]), lo[at], hi[at]);
        most = std::max(most, std::fabs(to - h[at])), h[at] = to;
      }
    if (most < 5e-3) break;
  }
  return h;
}

/** Of a surface that lies this deep, the bits that hang together, each its own number; -1: nothing there. */
std::vector<int> bitsOf(const Grid& g, const std::vector<double>& deep, int& count) {
  std::vector<int> bit(g.size(), -1);
  count = 0;
  const double step = std::max(1.5, 6 * g.cell);
  std::vector<uint32_t> run;
  for (size_t s = 0; s < bit.size(); ++s) {
    if (bit[s] >= 0 || std::isnan(deep[s])) continue;
    run.assign(1, uint32_t(s)), bit[s] = count;
    for (size_t r = 0; r < run.size(); ++r) {
      const int i = int(run[r] % uint32_t(g.na)), k = int(run[r] / uint32_t(g.na));
      for (const auto& d : {std::array<int, 2>{1, 0}, {-1, 0}, {0, 1}, {0, -1}}) {
        const int x = i + d[0], y = k + d[1];
        if (x < 0 || y < 0 || x >= g.na || y >= g.nb) continue;
        const size_t j = size_t(y) * size_t(g.na) + size_t(x);
        if (bit[j] >= 0 || std::isnan(deep[j]) || std::fabs(deep[j] - deep[run[r]]) > step) continue;
        bit[j] = count, run.push_back(uint32_t(j));
      }
    }
    ++count;
  }
  return bit;
}

/** How wide each of these bits is, in mm: over most of it, along the grid or across, whichever is less. */
std::vector<double> widthsOf(const Grid& g, const std::vector<int>& bit, int count) {
  std::vector<int> least(bit.size(), std::numeric_limits<int>::max());
  for (const bool across : {false, true}) {
    const int lines = across ? g.na : g.nb, long1 = across ? g.nb : g.na;
    const size_t step = across ? size_t(g.na) : 1, next = across ? 1 : size_t(g.na);
    for (int l = 0; l < lines; ++l)
      for (int i = 0, j = 0; i < long1; i = j) {
        const auto at = [&](int x) { return size_t(l) * next + size_t(x) * step; };
        for (j = i + 1; j < long1 && bit[at(j)] == bit[at(i)];) ++j;
        for (int x = i; x < j; ++x) least[at(x)] = std::min(least[at(x)], j - i);
      }
  }
  std::vector<std::vector<int>> all(static_cast<size_t>(count));
  for (size_t n = 0; n < bit.size(); ++n)
    if (bit[n] >= 0) all[size_t(bit[n])].push_back(least[n]);
  std::vector<double> out;
  for (auto& w : all) std::nth_element(w.begin(), w.begin() + std::ptrdiff_t(w.size() / 2), w.end()), out.push_back(w[w.size() / 2] * g.cell);
  return out;
}

/**
 * What lies close behind it: a second sheet of the same wall, or a small or narrow thing on it (a strip in a pillar, a
 * rib, the lower part of a side seen from above), goes along. A broad sheet with air before it is another wall.
 */
void joinBehind(const Grid& g, std::vector<Spot>& spot, double most) {
  const size_t N = g.size();
  for (int layer = 0; layer < 6; ++layer) {
    std::vector<double> deep(N, NAN);
    for (size_t n = 0; n < N; ++n)
      if (const Spot& p = spot[n]; !p.behind.empty()) deep[n] = p.behind.back().first;
    int count = 0;
    const std::vector<int> bit = bitsOf(g, deep, count);
    if (!count) break;
    std::vector<size_t> size(static_cast<size_t>(count), 0), close(static_cast<size_t>(count), 0);
    for (size_t n = 0; n < N; ++n)
      if (bit[n] >= 0) ++size[size_t(bit[n])], close[size_t(bit[n])] += deep[n] - spot[n].end < kDouble;
    const std::vector<double> wide1 = widthsOf(g, bit, count);
    bool any = false;
    for (size_t n = 0; n < N; ++n) {
      if (bit[n] < 0) continue;
      const size_t b = size_t(bit[n]);
      if (double(size[b]) * g.cell * g.cell > kSmall && wide1[b] > kNarrow && close[b] * 2 < size[b] && deep[n] - spot[n].end >= kDouble) continue;
      // (further off than the cut may go it only does not hold the floor up)
      if (deep[n] - spot[n].start <= most && spot[n].end - spot[n].start <= most) spot[n].end = spot[n].behind.back().second;
      spot[n].behind.pop_back(), any = true;
    }
    if (!any) break;
  }
  for (Spot& p : spot)
    if (!p.behind.empty()) p.next = p.behind.back().first;
}

/**
 * Seen through a window: the inside of the car's other side. It is no part of this wall, unless he saw nothing else.
 * face: the triangle he saw at each place.
 */
std::vector<uint8_t> otherSide(const Shape& s, const Seen& body, const Grid& g, const std::vector<Spot>& spot, const std::vector<int>& face) {
  const size_t N = g.size(), A = size_t(g.na);
  std::vector<uint8_t> away(N, 0);
  int count = 0;
  std::vector<double> deep(N, NAN);
  for (size_t n = 0; n < N; ++n)
    if (spot[n].any()) deep[n] = spot[n].start;
  const std::vector<int> bit = bitsOf(g, deep, count);
  std::vector<std::vector<uint32_t>> of(static_cast<size_t>(count));
  for (size_t n = 0; n < N; ++n)
    if (bit[n] >= 0) of[size_t(bit[n])].push_back(uint32_t(n));
  std::vector<double> inner(of.size(), 0);
  parallelFor(size_t(0), of.size(), [&](size_t i) {
    const size_t step = std::max<size_t>(1, of[i].size() / 40);
    int asked = 0, in1 = 0;
    for (size_t k = step / 2; k < of[i].size(); k += step) {
      const size_t n = of[i][k];
      const V3 p = s.at(g.a(int(n % A)), g.b(int(n / A)), spot[n].start), up = unit(body.facing(size_t(face[n]))), down = times(up, -1);
      ++asked;
      // (its other side has more of the sky)
      const double through = body.cast->first(plus(p, down, 0.03), down);
      if (!std::isfinite(through)) continue;
      const auto here = openAir(*body.cast, p, up, 0.03, true), there = openAir(*body.cast, plus(p, down, 0.03 + through), down, 0.03, true);
      in1 += here && there && *there - *here > 0.2;
    }
    inner[i] = double(in1) / std::max(asked, 1);
  });
  size_t outside = 0, all = 0;
  for (size_t i = 0; i < of.size(); ++i) all += of[i].size(), outside += inner[i] <= 0.5 ? of[i].size() : 0;
  if (outside * 20 >= all)
    for (size_t i = 0; i < of.size(); ++i)
      if (inner[i] > 0.5)
        for (const uint32_t n : of[i]) away[n] = 1;
  return away;
}

/**
 * Beside the line: where the wall falls away steeply there (a leaning pillar), or ends (the edge of a window), a blade or
 * a thread of it would stay. That goes too, down to where it is a wall again. first: nothing of the body lies before this.
 */
std::vector<Manifold> bladesOf(const Shape& s, const manifold::Polygons& polys, const Grid& g, const std::vector<Spot>& spot, const std::vector<uint8_t>& away, const std::vector<double>& floor, double first) {
  const size_t A = size_t(g.na);
  struct Step {
    vec2 at, out;
    double start = NAN, more = 0;
  };
  const auto startAt = [&](const vec2& p) {
    const int i = int(std::floor((p.x - g.a0) / g.cell + 0.5)), k = int(std::floor((p.y - g.b0) / g.cell + 0.5));
    if (i < 0 || k < 0 || i >= g.na || k >= g.nb) return double(NAN);
    const size_t n = size_t(k) * A + size_t(i);
    return spot[n].any() && !away[n] ? spot[n].start : double(NAN);
  };
  std::vector<Manifold> some;
  for (const auto& poly : polys) {
    std::vector<Step> steps;
    for (size_t i = 0; i < poly.size(); ++i) {
      const vec2 p = poly[i], e = poly[(i + 1) % poly.size()] - p;
      const double l = std::hypot(e.x, e.y);
      if (!(l > 1e-9)) continue;
      const int n = std::max(1, int(std::ceil(l / g.cell)));
      for (int k = 0; k <= n; ++k) steps.push_back({p + e * (double(k) / n), vec2(e.y, -e.x) / l});
    }
    const size_t n = steps.size();
    if (n < 3) continue;
    bool any = false;
    for (Step& t : steps) {
      t.start = startAt(t.at + t.out * (0.6 * g.cell));
      if (std::isnan(t.start)) continue;
      const double floor2 = g.read(floor, t.at.x, t.at.y), then = startAt(t.at + t.out * kThin);
      if (std::isnan(then) || then > floor2) t.more = floor2 - t.start;
      else if (then - t.start > 2 * kThin) t.more = then - t.start;
      t.more = std::max(t.more, 0.0), any = any || t.more > 0;
    }
    if (!any) continue;
    // (evenly along the line)
    const int reach = std::max(2, int(0.5 / g.cell));
    for (const bool most1 : {true, false}) {
      const std::vector<Step> was = steps;
      for (size_t i = 0; i < n; ++i) {
        double best = 0, sum = 0;
        for (int k = -reach; k <= reach; ++k) {
          const double x = was[(i + n + size_t(k + int(n))) % n].more;
          best = std::max(best, x), sum += x;
        }
        steps[i].more = most1 ? best : sum / (2 * reach + 1);
      }
    }
    for (size_t i = 0; i < n; ++i) {
      const Step &p = steps[i], &q = steps[(i + 1) % n];
      if (std::isnan(p.start) || std::isnan(q.start) || std::min(p.more, q.more) < 0.05 || std::hypot(p.at.x - q.at.x, p.at.y - q.at.y) > 2 * g.cell || std::fabs(p.start - q.start) > 2) continue;
      std::vector<vec3> hull;
      for (const Step* t : {&p, &q})
        for (const double r : {-0.02, kThin})
          for (const double d : {std::max(first, t->start - 1), t->start + t->more}) {
            const vec2 at = t->at + t->out * r + (t->at - (p.at + q.at) * 0.5) * 0.02;
            const V3 w = s.at(at.x, at.y, d);
            hull.push_back(vec3(w[0], w[1], w[2]));
          }
      Manifold m = Manifold::Hull(hull);
      if (m.Status() == Manifold::Error::NoError && m.Volume() > 0) some.push_back(std::move(m));
    }
  }
  return some;
}

struct Cut {
  Manifold solid;
  size_t seen = 0, thick = 0;   // looks that met the wall, and those that met more than a wall
  std::vector<double> walls;    // how thick it was at each
};

/** One shape, as a solid from before the wall to behind it. onlyLook: how thick the wall is, and no solid. */
Cut cutOf(const Shape& s, const Seen& body, double most, bool onlyLook = false) {
  Cut out;
  const manifold::Rect box = s.outline.Bounds();
  Grid g;
  g.cell = std::clamp(std::sqrt(s.outline.Area() / 40000), 0.08, 0.3);
  g.cell = std::max(g.cell, std::sqrt((box.max.x - box.min.x) * (box.max.y - box.min.y) / 4e6));
  const int beside = int(std::ceil(1.5 * kThin / g.cell)) + 2;
  g.a0 = box.min.x - (beside + 1.37) * g.cell, g.b0 = box.min.y - (beside + 1.41) * g.cell;
  g.na = int((box.max.x - g.a0) / g.cell) + beside + 3, g.nb = int((box.max.y - g.b0) / g.cell) + beside + 3;
  const size_t N = g.size(), A = size_t(g.na);

  // Where to look: inside the outline and a little round it.
  std::vector<uint8_t> in(N, 0);
  const manifold::Polygons polys = s.outline.ToPolygons();
  {
    parallelFor(0, g.nb, [&](int k) {
      const double y = g.b(k);
      std::vector<double> cross1;
      for (const auto& p : polys)
        for (size_t i = 0, j = p.size() - 1; i < p.size(); j = i++)
          if ((p[i].y > y) != (p[j].y > y)) cross1.push_back((p[j].x - p[i].x) * (y - p[i].y) / (p[j].y - p[i].y) + p[i].x);
      std::sort(cross1.begin(), cross1.end());
      for (size_t c = 0; c + 1 < cross1.size(); c += 2)
        for (int i = std::max(0, int(std::ceil((cross1[c] - g.a0) / g.cell))); i < g.na && g.a(i) <= cross1[c + 1]; ++i) in[size_t(k) * A + size_t(i)] = 1;
    });
  }
  std::vector<uint8_t> near2 = in;
  for (int round = 0; round < beside; ++round) {
    const std::vector<uint8_t> was = near2;
    for (int k = 0; k < g.nb; ++k)
      for (int i = 0; i < g.na; ++i)
        for (int y = std::max(0, k - 1); y <= std::min(g.nb - 1, k + 1); ++y)
          for (int x = std::max(0, i - 1); x <= std::min(g.na - 1, i + 1); ++x) near2[size_t(k) * A + size_t(i)] |= was[size_t(y) * A + size_t(x)];
  }

  // The body from its nearest to its furthest, along the way it is cut.
  double first = kFar, last = -kFar;
  for (int c = 0; c < 8; ++c) {
    const double d = dot(plus({c & 1 ? body.box.max[0] : body.box.min[0], c & 2 ? body.box.max[1] : body.box.min[1], c & 4 ? body.box.max[2] : body.box.min[2]}, s.o, -1), s.w);
    first = std::min(first, d), last = std::max(last, d);
  }
  first = s.flat > 0 ? std::max(first - 1, 0.02 * s.flat) : first - 1;
  if (!(last > first)) return out;

  std::vector<Spot> spot(N);
  std::vector<int> face(N, -1);
  parallelFor(size_t(0), N, [&](size_t n) {
    if (!near2[n]) return;
    const double a = g.a(int(n % A)), b = g.b(int(n / A));
    const V3 way = s.way(a, b);
    const double scale = length(way);  // (depth is measured along w)
    const V3 d = times(way, 1 / scale), o = s.at(a, b, first);
    double begin = first, ends = kFar;
    if (s.cut) {
      const double here = dot(s.over, o) + s.from, slope = dot(s.over, way);
      if (std::fabs(slope) < 1e-9) {
        if (here < 0) return;
      } else if (slope > 0) begin = std::max(begin, first - here / slope);
      else ends = first - here / slope;
      if (!(ends > begin)) return;
    }
    // All the material on the way.
    std::vector<std::pair<double, double>> all;
    std::vector<int> faces;
    int deep = 0, met = -1;
    double at = 0, start = 0;
    for (int hits = 0; hits < 400; ++hits) {
      const RayCaster::Hit h = body.cast->firstHit(plus(o, d, at), d);
      if (h.face < 0) break;
      const double t = first + (at + h.t) / scale;
      at += h.t + 1e-5;
      const bool goesIn = dot(body.facing(size_t(h.face)), d) < 0;
      if (goesIn && deep++ == 0) start = t, met = h.face;
      if (!goesIn && deep > 0 && --deep == 0) {
        if (t <= begin || start >= ends) continue;
        if (!all.empty() && start - all.back().second < 1e-3) all.back().second = t;
        else all.push_back({std::max(start, begin), t}), faces.push_back(met);
      }
    }
    if (all.empty()) return;
    size_t i = 0, on = 0;  // the wall, and the first thing on it
    if (s.on) {
      double off = 0;
      const double want = s.on(a, b, off);
      if (std::isnan(want)) return;
      for (size_t k = 1; k < all.size(); ++k)
        if (std::fabs(all[k].first - want) < std::fabs(all[i].first - want)) i = k;
      on = i;
      if (std::fabs(all[i].first - want) > off) return;
      while (on > 0 && all[on - 1].first >= want - off) --on;
    }
    Spot& p = spot[n];
    p.start = all[i].first, p.end = all[i].second, p.first = all[on].first, face[n] = faces[i];
    if (on > 0) p.before = all[on - 1].second;
    p.behind.assign(all.rbegin(), all.rend() - std::ptrdiff_t(i) - 1);
  });
  joinBehind(g, spot, most);

  const std::vector<uint8_t> away = s.on ? std::vector<uint8_t>(N, 0) : otherSide(s, body, g, spot, face);

  // Between what the floor and the top of the solid have to lie.
  std::vector<double> lo(N, -kFar), hi(N, kFar), topLo(N, -kFar), topHi(N, kFar);
  std::vector<uint8_t> thick(N, 0);
  for (size_t n = 0; n < N; ++n) {
    const Spot& p = spot[n];
    if (!p.any()) continue;
    if (away[n]) {
      hi[n] = p.start - kAir;
      continue;
    }
    const double gap = std::min(kAir, (p.first - p.before) / 2);
    topLo[n] = p.before + gap, topHi[n] = p.first - gap;
    if (in[n]) ++out.seen, out.walls.push_back(p.end - p.start);
    if (p.end - p.start > most) {
      thick[n] = 1, out.thick += in[n];
      continue;
    }
    const double room = std::min(kAir, (p.next - p.end) / 2);
    lo[n] = p.end + room, hi[n] = p.next - room;
  }
  if (!out.seen || onlyLook) return out;
  std::vector<double> sorted = out.walls;
  std::nth_element(sorted.begin(), sorted.begin() + std::ptrdiff_t(sorted.size() / 2), sorted.end());
  const double usual = sorted[sorted.size() / 2];

  // The floor never leans as much as a wall that he sees from the side: it goes straight through that, and all along at one
  // height. Where the wall runs on the way he looked there is no end to find: there it goes as deep as beside it, so a
  // pillar is cut where the wall it stands on is cut.
  {
    std::vector<double> start(N, -kFar);
    for (size_t n = 0; n < N; ++n)
      if (spot[n].any() && !away[n]) start[n] = spot[n].start;
    const std::vector<double> from = leaning(g, start, kLean), even = leaning(g, lo, kLean);
    for (size_t n = 0; n < N; ++n) {
      if (start[n] == -kFar) continue;
      if (thick[n]) hi[n] = std::min(from[n] + most, spot[n].next - std::min(kAir, (spot[n].next - spot[n].end) / 2));
      lo[n] = std::min(std::max({lo[n], even[n], from[n] + std::min(most, std::max(usual, 0.5))}), hi[n]);
    }
  }

  // (Between two looks the wall goes on: the floor is behind it there too.)
  const auto wide = [&](std::vector<double>& low, std::vector<double>& high) {
    const std::vector<double> l = low, h = high;
    parallelFor(0, g.nb, [&](int k) {
      for (int i = 0; i < g.na; ++i) {
        const size_t n = size_t(k) * A + size_t(i);
        double a = l[n], b = h[n];
        for (int y = std::max(0, k - 1); y <= std::min(g.nb - 1, k + 1); ++y)
          for (int x = std::max(0, i - 1); x <= std::min(g.na - 1, i + 1); ++x) {
            const size_t j = size_t(y) * A + size_t(x);
            if (!thick[j]) a = std::max(a, l[j]), b = std::min(b, h[j]);
          }
        low[n] = std::min(a, h[n]), high[n] = std::max(std::min(b, h[n]), low[n]);
      }
    });
  };
  wide(lo, hi);
  const std::vector<double> floor1 = stretched(g, lo, hi);
  stopPoint();
  std::vector<double> top;
  if (s.on) {
    for (size_t n = 0; n < N; ++n)
      if (std::isfinite(topHi[n])) topLo[n] = std::max(topLo[n], topHi[n] - 2);
    top = stretched(g, topLo, topHi);
  } else {
    // (Nothing lies before what he saw: a little before it will do. A solid that begins at his eye is slow to cut with.)
    top.assign(N, -kFar);
    for (size_t n = 0; n < N; ++n)
      if (std::isfinite(topHi[n])) top[n] = 1 - spot[n].start;
    top = leaning(g, top, kLean);
    for (double& d : top) d = -d;
  }

  // The solid. (Its sides are the outline to the last bit.)
  const double tall = g.cell / 10;
  out.solid = Manifold::Extrude(s.outline.ToPolygons(), tall).RefineToLength(g.cell).WarpBatch([&](manifold::VecView<vec3> all) {
    tbb::parallel_for(size_t(0), all.size(), [&](size_t i) {
      vec3& p = all[i];
      const double d = p.z > tall / 2 ? g.read(floor1, p.x, p.y) : std::min(g.read(top, p.x, p.y), g.read(floor1, p.x, p.y) - 1e-3);
      const V3 q = s.at(p.x, p.y, std::max(d, first + 1e-3 * (p.z > tall / 2)));
      p = vec3(q[0], q[1], q[2]);
    });
  });
  std::vector<Manifold> all = bladesOf(s, polys, g, spot, away, floor1, first);
  if (!all.empty()) all.push_back(out.solid), out.solid = Manifold::BatchBoolean(all, manifold::OpType::Add);
  if (s.cut) {
    const double l = length(s.over);
    if (l > 0) out.solid = out.solid.TrimByPlane(vec3(s.over[0], s.over[1], s.over[2]) / l, -s.from / l);
  }
  return out;
}

// ------------------------------------------------------------ what was drawn, as shapes

/** The lines of one view. */
void shapesOfLines(const Drawing& g, const Seen& body, std::vector<Shape>& out) {
  if (g.lines.empty()) return;
  const Mark& k = g.lines[0];
  Shape s;
  s.look(k.view), s.cut = k.cut, s.over = k.over, s.from = k.from;
  if (k.near1) {
    s.o = k.eye;
    const V3 mid{(body.box.min[0] + body.box.max[0]) / 2, (body.box.min[1] + body.box.max[1]) / 2, (body.box.min[2] + body.box.max[2]) / 2};
    s.flat = std::max(dot(plus(mid, s.o, -1), s.w), 1.0);
  }
  std::vector<CrossSection> all;
  for (const Mark& l : g.lines) {
    manifold::SimplePolygon p;
    for (const V3& q : l.at) p.push_back(s.seen(q));
    all.push_back(CrossSection::EvenOdd(p));
  }
  s.outline = all.size() == 1 ? all[0] : CrossSection::BatchBoolean(all, manifold::OpType::Add);
  if (!s.outline.IsEmpty() && s.outline.Area() > 1e-6) out.push_back(std::move(s));
}

/** Strokes of the brush: each place square to the wall there, places that face nearly the same way in one. */
void shapesOfStrokes(const Drawing& g, Seen& body, std::vector<Shape>& out) {
  struct Place {
    V3 p, n;
    double r;
    bool on;     // goes on from the one before it
    bool there;  // the body is there
  };
  std::vector<Place> all;
  for (const Mark& k : g.strokes)
    for (size_t i = 0; i < k.at.size(); ++i) all.push_back({k.at[i], times(k.view, -1), k.r, i > 0 && length(plus(k.at[i], k.at[i - 1], -1)) <= 2 * k.r, true});
  if (all.empty()) return;
  const MeshBVH& tree = body.tree();
  const auto facingAt = [&](const V3& p, double most, V3& n) {
    const auto h = tree.closestPointToPoint(p, most);
    if (!h || h->distance > most) return false;
    const auto c = tree.corners(h->face);
    n = unit(cross(plus(body.corner(c[1]), body.corner(c[0]), -1), plus(body.corner(c[2]), body.corner(c[0]), -1)));
    return true;
  };
  parallelFor(size_t(0), all.size(), [&](size_t i) {
    Place& a = all[i];
    V3 n;
    if (!(a.there = facingAt(a.p, std::max(0.3, a.r * 0.5), n))) return;
    for (int again = 0; again < 2; ++again) {
      Shape f;
      f.look(n);
      V3 sum = times(n, 1);
      for (int k = 0; k < 18; ++k) {
        const double r = a.r * (k < 6 ? 0.4 : 0.85), t = k * kPi / (k < 6 ? 3 : 6);
        V3 m;
        if (facingAt(plus(plus(a.p, f.u, r * std::cos(t)), f.v, r * std::sin(t)), a.r * 0.5, m) && dot(m, n) > 0.3) sum = plus(sum, m, k < 6 ? 0.7 : 1);
      }
      n = unit(sum);
    }
    a.n = n;
  });
  std::vector<int> way(all.size(), -1);
  const double same = std::cos(kOneWay * kPi / 180);
  for (int d = 0; d < 40; ++d) {
    // The direction that the most of what is left has.
    size_t best = 0, seed = all.size();
    const size_t step = std::max<size_t>(1, all.size() / 300);
    for (size_t i = 0; i < all.size(); i += way[i] < 0 && all[i].there ? step : 1) {
      if (way[i] >= 0 || !all[i].there) continue;
      size_t n = 0;
      for (size_t k = 0; k < all.size(); k += step) n += way[k] < 0 && all[k].there && dot(all[k].n, all[i].n) > same;
      if (n > best) best = n, seed = i;
    }
    if (seed == all.size()) break;
    V3 sum{0, 0, 0};
    for (size_t k = 0; k < all.size(); ++k)
      if (way[k] < 0 && all[k].there && dot(all[k].n, all[seed].n) > same) sum = plus(sum, all[k].n, all[k].r * all[k].r);
    const V3 to = unit(sum);
    way[seed] = d;
    for (size_t k = 0; k < all.size(); ++k)
      if (way[k] < 0 && all[k].there && dot(all[k].n, to) > same) way[k] = d;
    Shape s;
    s.look(times(to, -1)), s.cut = g.strokes[0].cut, s.over = g.strokes[0].over, s.from = g.strokes[0].from;
    // Each place a round, as it lies on the wall.
    const auto round = [&](const Place& a, manifold::SimplePolygon& poly) {
      Shape f;
      f.look(a.n);
      const int n = std::clamp(int(std::ceil(kPi / std::acos(1 - std::min(0.01 / a.r, 0.5)))), 24, 160);
      for (int k = 0; k < n; ++k) poly.push_back(s.seen(plus(plus(a.p, f.u, a.r * std::cos(2 * kPi * k / n)), f.v, a.r * std::sin(2 * kPi * k / n))));
    };
    std::vector<CrossSection> bits;
    auto mine = std::make_shared<std::vector<Place>>();
    for (size_t k = 0; k < all.size(); ++k) {
      const bool here = way[k] == d, prev = all[k].on && k > 0 && all[k - 1].there && all[k].there;
      if (!here && !(prev && way[k - 1] == d)) continue;
      // (from one direction into the next they overlap by one place)
      if (!here && dot(all[k].n, to) < 0.5) continue;
      manifold::SimplePolygon poly;
      round(all[k], poly), mine->push_back(all[k]);
      if (prev && (way[k - 1] == d || dot(all[k - 1].n, to) >= 0.5)) round(all[k - 1], poly), mine->push_back(all[k - 1]);
      bits.push_back(CrossSection::Hull(poly));
    }
    s.outline = CrossSection::BatchBoolean(bits, manifold::OpType::Add);
    if (s.outline.IsEmpty() || !(s.outline.Area() > 1e-6)) continue;
    // The painted surface: at each place its own plane.
    const Shape frame = s;
    struct Flat {
      vec2 at;
      double d, r;
      double da, db;
    };
    auto flats = std::make_shared<std::vector<Flat>>();
    for (const Place& a : *mine) {
      const double nw = dot(a.n, frame.w);
      flats->push_back({frame.seen(a.p), dot(plus(a.p, frame.o, -1), frame.w), a.r, -dot(a.n, frame.u) / nw, -dot(a.n, frame.v) / nw});
    }
    s.on = [flats](double a, double b, double& off) {
      double least = kFar, d = NAN;
      for (const Flat& f : *flats) {
        const double x = a - f.at.x, y = b - f.at.y, l = std::hypot(x, y) - f.r;
        if (l < least) least = l, d = f.d + f.da * x + f.db * y, off = 0.8 * f.r + 0.5;
      }
      return d;
    };
    out.push_back(std::move(s));
  }
}

/** Triangles that were picked one by one or as a panel: the same, in as many directions as they need. */
void shapesOfTriangles(const std::vector<V3>& t, const Seen& body, std::vector<Shape>& out) {
  (void)body;
  const size_t F = t.size() / 3;
  std::vector<V3> n(F);
  std::vector<double> size(F);
  std::vector<int> way(F, -1);
  double left = 0;
  for (size_t f = 0; f < F; ++f) {
    const V3 c = cross(plus(t[f * 3 + 1], t[f * 3], -1), plus(t[f * 3 + 2], t[f * 3], -1));
    n[f] = unit(c), size[f] = length(c) / 2, left += size[f];
    if (!(size[f] > 0)) way[f] = -2;
  }
  std::map<std::array<float, 3>, uint32_t> number;
  std::vector<uint32_t> corner(t.size());
  for (size_t i = 0; i < t.size(); ++i) corner[i] = number.try_emplace({float(t[i][0]), float(t[i][1]), float(t[i][2])}, uint32_t(number.size())).first->second;
  const double all = left;
  for (int d = 0; d < 26 && left > 1e-3 * all; ++d) {
    // The direction that sees the most of what is left.
    V3 best{0, 0, 1};
    double most = -1;
    for (int c = 1; c < 27; ++c) {
      const int k = c < 14 ? c - 1 : c;
      const V3 e = unit({double(k % 3 - 1), double(k / 3 % 3 - 1), double(k / 9 - 1)});
      if (!(length(e) > 0)) continue;
      double sum = 0;
      for (size_t f = 0; f < F; ++f)
        if (const double q = way[f] == -1 ? dot(n[f], e) : 0; q > 0.64) sum += size[f] * q;
      if (sum > most) most = sum, best = e;
    }
    for (int again = 0; again < 3; ++again) {
      V3 sum{0, 0, 0};
      for (size_t f = 0; f < F; ++f)
        if (way[f] == -1 && dot(n[f], best) > 0.64) sum = plus(sum, n[f], size[f]);
      if (length(sum) > 0) best = unit(sum);
    }
    Shape s;
    s.look(times(best, -1));
    std::vector<uint32_t> mine;
    double got = 0;
    for (size_t f = 0; f < F; ++f)
      if (const double q = dot(n[f], best); size[f] > 0 && q > 0.3) {
        mine.push_back(uint32_t(f));
        if (way[f] == -1 && q > 0.64) way[f] = d, got += size[f];
      }
    left -= got;
    if (!(got > 0)) break;
    // Their outline: the edges with one of them, as rings. (Where they lie over each other it goes round both.)
    std::map<std::pair<uint32_t, uint32_t>, int> use;
    for (const uint32_t f : mine)
      for (size_t k = 0; k < 3; ++k) {
        const uint32_t a = corner[size_t(f) * 3 + k], b = corner[size_t(f) * 3 + (k + 1) % 3];
        if (const auto back = use.find({b, a}); back != use.end()) {
          if (--back->second == 0) use.erase(back);
        } else ++use[{a, b}];
      }
    std::map<uint32_t, vec2> place;
    for (const uint32_t f : mine)
      for (size_t k = 0; k < 3; ++k) place.try_emplace(corner[size_t(f) * 3 + k], s.seen(t[size_t(f) * 3 + k]));
    manifold::Polygons rings;
    while (!use.empty()) {
      manifold::SimplePolygon ring;
      const uint32_t begin = use.begin()->first.first;
      for (uint32_t at = begin;;) {
        const auto e = use.lower_bound({at, 0});
        if (e == use.end() || e->first.first != at) break;
        const uint32_t to = e->first.second;
        if (--e->second == 0) use.erase(e);
        ring.push_back(place.at(at)), at = to;
        if (at == begin) break;
      }
      if (ring.size() > 2) rings.push_back(std::move(ring));
      else if (ring.empty()) break;
    }
    for (auto& r : rings) std::reverse(r.begin(), r.end());  // (they were seen from the other side)
    s.outline = CrossSection(rings);
    if (s.outline.IsEmpty() || !(s.outline.Area() > 1e-6)) continue;
    // How deep they lie, on a grid of its own.
    const manifold::Rect box = s.outline.Bounds();
    struct Depths {
      double a0, b0, cell;
      int na, nb;
      std::vector<float> d;
    };
    auto deep = std::make_shared<Depths>();
    deep->cell = std::max(0.1, std::sqrt((box.max.x - box.min.x) * (box.max.y - box.min.y) / 2e6));
    deep->a0 = box.min.x - deep->cell, deep->b0 = box.min.y - deep->cell;
    deep->na = int((box.max.x - deep->a0) / deep->cell) + 3, deep->nb = int((box.max.y - deep->b0) / deep->cell) + 3;
    deep->d.assign(size_t(deep->na) * size_t(deep->nb), NAN);
    for (const uint32_t f : mine) {
      vec2 p[3];
      double z[3];
      for (size_t k = 0; k < 3; ++k) p[k] = s.seen(t[size_t(f) * 3 + k]), z[k] = dot(plus(t[size_t(f) * 3 + k], s.o, -1), s.w);
      const double twice = (p[1].x - p[0].x) * (p[2].y - p[0].y) - (p[1].y - p[0].y) * (p[2].x - p[0].x);
      if (std::fabs(twice) < 1e-12) continue;
      const int i0 = int((std::min({p[0].x, p[1].x, p[2].x}) - deep->a0) / deep->cell), i1 = int((std::max({p[0].x, p[1].x, p[2].x}) - deep->a0) / deep->cell) + 1;
      const int k0 = int((std::min({p[0].y, p[1].y, p[2].y}) - deep->b0) / deep->cell), k1 = int((std::max({p[0].y, p[1].y, p[2].y}) - deep->b0) / deep->cell) + 1;
      for (int k = std::max(0, k0); k <= std::min(deep->nb - 1, k1); ++k)
        for (int i = std::max(0, i0); i <= std::min(deep->na - 1, i1); ++i) {
          const double x = deep->a0 + i * deep->cell - p[0].x, y = deep->b0 + k * deep->cell - p[0].y;
          const double e1 = (x * (p[2].y - p[0].y) - y * (p[2].x - p[0].x)) / twice, e2 = ((p[1].x - p[0].x) * y - (p[1].y - p[0].y) * x) / twice;
          // (a look beside them has the depth of the nearest: half a cell over the edge)
          const double slack = 0.7 * deep->cell / std::sqrt(std::fabs(twice));
          if (e1 < -slack || e2 < -slack || e1 + e2 > 1 + slack) continue;
          float& d1 = deep->d[size_t(k) * size_t(deep->na) + size_t(i)];
          const float v1 = float(z[0] + (z[1] - z[0]) * e1 + (z[2] - z[0]) * e2);
          if (std::isnan(d1) || v1 < d1) d1 = v1;
        }
    }
    s.on = [deep](double a, double b, double& off) {
      off = 0.4 + 4 * deep->cell;
      const int i = int(std::floor((a - deep->a0) / deep->cell + 0.5)), k = int(std::floor((b - deep->b0) / deep->cell + 0.5));
      if (i < 0 || k < 0 || i >= deep->na || k >= deep->nb) return double(NAN);
      return double(deep->d[size_t(k) * size_t(deep->na) + size_t(i)]);
    };
    out.push_back(std::move(s));
  }
}

}  // namespace

WallCut throughWall(const Manifold& body, const Mesh& mesh, const nlohmann::json& params, double most) {
  const std::vector<Drawing> all = drawingsIn(params, mesh);
  if (all.empty()) throw StepError("Select an area first.");
  Seen seen(body);
  WallCut out;
  // First only a look: where most of it is too thick that is said at once, and no solid is made for nothing.
  size_t looks = 0, thick = 0;
  std::vector<double> walls;
  std::vector<std::vector<Shape>> shapes(all.size());
  for (size_t i = 0; i < all.size(); ++i) {
    const Drawing& g = all[i];
    shapesOfLines(g, seen, shapes[i]), shapesOfStrokes(g, seen, shapes[i]);
    if (!g.area.empty()) shapesOfTriangles(g.area, seen, shapes[i]);
    if (g.off) continue;
    for (const Shape& s : shapes[i]) {
      stopPoint();
      const Cut c = cutOf(s, seen, most, true);
      looks += c.seen, thick += c.thick, walls.insert(walls.end(), c.walls.begin(), c.walls.end());
    }
  }
  if (!walls.empty()) {
    std::nth_element(walls.begin(), walls.begin() + std::ptrdiff_t(walls.size() / 2), walls.end());
    out.wall = walls[walls.size() / 2], out.thick = double(thick) / double(looks);
    if (out.thick > 0.5) return out;
  }
  for (size_t i = 0; i < all.size(); ++i) {
    const Drawing& g = all[i];
    if (out.solid.IsEmpty() && g.off && !g.rest) continue;  // (nothing yet to take it away from)
    std::vector<Manifold> some;
    for (const Shape& s : shapes[i]) {
      stopPoint();
      Cut c = cutOf(s, seen, most);
      if (!c.solid.IsEmpty()) some.push_back(std::move(c.solid));
    }
    stopPoint();
    const Manifold here = some.empty() ? Manifold() : some.size() == 1 ? some[0] : Manifold::BatchBoolean(some, manifold::OpType::Add);
    if (g.rest) {
      const Manifold whole = Manifold::Cube(vec3(seen.box.size[0] + 4, seen.box.size[1] + 4, seen.box.size[2] + 4)).Translate(vec3(seen.box.min[0] - 2, seen.box.min[1] - 2, seen.box.min[2] - 2));
      out.solid = g.off ? out.solid ^ here : whole - here;
    } else if (g.off) out.solid = out.solid - here;
    else out.solid = out.solid.IsEmpty() ? here : out.solid + here;
  }
  if (out.solid.IsEmpty() || walls.empty()) throw StepError(kGone);
  return out;
}

}  // namespace drawn
}  // namespace anvil
