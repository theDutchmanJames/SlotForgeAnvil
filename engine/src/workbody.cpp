// A body as something every cut can be made in exactly, closed or not: see workbody.h.
//
// Why it works: a body has as many edges running into a corner without a partner as out of
// it, so its open edges always make whole rings, and a lid on each ring always closes it.
// In an exact cut, whether a triangle of the body stays depends on the tool alone, never
// on the lids. So a lid that guesses the missing shape badly can only spoil the faces the
// cut itself makes, close to that lid; the body's own surface comes out right whatever
// the lid looks like. Those new faces are what Kind is about.
#include "workbody.h"

#include <tbb/blocked_range.h>
#include <tbb/parallel_for.h>
#include <tbb/parallel_reduce.h>
#include <tbb/parallel_sort.h>

#include <algorithm>
#include <array>
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <functional>
#include <iterator>
#include <limits>
#include <map>
#include <numeric>
#include <queue>
#include <tuple>
#include <unordered_map>
#include <utility>

#include <manifold/polygon.h>

#include "stopjob.h"
#include "tapesolid.h"

#undef near  // (Windows' own headers, which TBB brings along)
#undef far
#undef small

namespace anvil {
namespace work {

using manifold::Box;
using manifold::Manifold;
using manifold::MeshGL64;
using manifold::OpType;
using manifold::vec2;
using manifold::vec3;

namespace {

constexpr double kInf = std::numeric_limits<double>::infinity();
constexpr double kPi = 3.14159265358979323846;

// A piece is a skin when its wide lids are more than this share of its own surface, and it is
// thicker than any wall would be: this much of the body's height, and at least this many mm.
constexpr double kSkinLids = 0.15, kSkinThick = 0.07, kSkinLeast = 2.0;
// Or, however low it is, when its wide lids are nearly as large as itself: a wall has two sides.
constexpr double kOneSide = 0.6;
constexpr double kWideLid = 3.0;    // mm: a lid between the two sides of a wall is narrower
constexpr double kIsland = 3.0;     // mm: a loose piece of surface this close to the gap round it lies in it
constexpr double kFlatSheet = 0.02;  // mm: thinner than this on average there is no inside

using Tri = std::array<uint32_t, 3>;
using Ring = std::vector<uint32_t>;  // corners, running the way its lid runs: anticlockwise seen from outside

double lengthOf(const vec3& a) { return std::sqrt(manifold::la::dot(a, a)); }
double dotOf(const vec3& a, const vec3& b) { return a.x * b.x + a.y * b.y + a.z * b.z; }
vec3 crossOf(const vec3& a, const vec3& b) { return vec3(a.y * b.z - a.z * b.y, a.z * b.x - a.x * b.z, a.x * b.y - a.y * b.x); }
vec3 unitOf(const vec3& a) {
  const double l = lengthOf(a);
  return l > 0 ? a / l : vec3(0, 0, 0);
}

/** Groups of numbers that belong together. */
struct Joined {
  std::vector<uint32_t> up;
  explicit Joined(size_t n) : up(n) { std::iota(up.begin(), up.end(), 0u); }
  uint32_t of(uint32_t a) {
    while (up[a] != a) a = up[a] = up[up[a]];
    return a;
  }
  void join(uint32_t a, uint32_t b) {
    a = of(a), b = of(b);
    if (a != b) up[std::max(a, b)] = std::min(a, b);
  }
};

// ------------------------------------------------------------ open rings

struct Side {
  uint64_t key;  // its two corners, the lower first
  uint32_t e;    // which side of which triangle
  bool operator<(const Side& o) const { return key != o.key ? key < o.key : e < o.e; }
};
std::vector<Side> sidesOf(const std::vector<Tri>& tri) {
  std::vector<Side> s(tri.size() * 3);
  tbb::parallel_for(size_t(0), tri.size(), [&](size_t f) {
    for (uint32_t k = 0; k < 3; ++k) {
      const uint64_t a = tri[f][k], b = tri[f][(k + 1) % 3];
      s[f * 3 + k] = {a < b ? a << 32 | b : b << 32 | a, uint32_t(f * 3 + k)};
    }
  });
  tbb::parallel_sort(s.begin(), s.end());
  return s;
}

struct Rims {
  std::vector<uint32_t> open;  // sides without a partner
  size_t against = 0;          // edges where two neighbours face opposite ways
};
Rims rimsOf(const std::vector<Tri>& tri, const std::vector<Side>& sides) {
  Rims r;
  std::vector<uint32_t> to, fro;
  for (size_t i = 0; i < sides.size();) {
    size_t j = i;
    while (j < sides.size() && sides[j].key == sides[i].key) ++j;
    if (j - i == 2) {
      const auto low = [&](uint32_t e) { return tri[e / 3][e % 3] < tri[e / 3][(e + 1) % 3]; };
      if (low(sides[i].e) != low(sides[i + 1].e)) {
        i = j;
        continue;
      }
    }
    to.clear(), fro.clear();
    for (size_t k = i; k < j; ++k) {
      const uint32_t e = sides[k].e, a = tri[e / 3][e % 3], b = tri[e / 3][(e + 1) % 3];
      if (a != b) (a < b ? to : fro).push_back(e);
    }
    const auto& more = to.size() > fro.size() ? to : fro;
    const size_t less = std::min(to.size(), fro.size());
    if (more.size() == 2 && less == 0) ++r.against;
    r.open.insert(r.open.end(), more.begin() + std::ptrdiff_t(less), more.end());
    i = j;
  }
  std::sort(r.open.begin(), r.open.end());
  return r;
}

vec3 normalOf(const std::vector<vec3>& at, const Tri& t) { return crossOf(at[t[1]] - at[t[0]], at[t[2]] - at[t[0]]); }

// The open edges as rings that pass each corner once. Where rings share a corner, each goes
// on along the edge next to it across the opening, so none of them jumps to another.
std::vector<Ring> ringsOf(const std::vector<vec3>& at, const std::vector<Tri>& tri, const std::vector<uint32_t>& open) {
  struct Step {
    uint32_t from, to, face;
  };
  std::vector<Step> steps;
  for (const uint32_t e : open) steps.push_back({tri[e / 3][(e + 1) % 3], tri[e / 3][e % 3], e / 3});
  std::sort(steps.begin(), steps.end(), [](const Step& a, const Step& b) { return a.from != b.from ? a.from < b.from : a.to != b.to ? a.to < b.to : a.face < b.face; });
  std::vector<uint8_t> used(steps.size(), 0);
  const auto first = [&](uint32_t v) { return size_t(std::lower_bound(steps.begin(), steps.end(), v, [](const Step& s, uint32_t w) { return s.from < w; }) - steps.begin()); };
  const auto nextOf = [&](uint32_t v, uint32_t prev) {
    const size_t b = first(v);
    std::vector<size_t> can;
    vec3 n(0, 0, 0);
    for (size_t i = b; i < steps.size() && steps[i].from == v; ++i) {
      n += unitOf(normalOf(at, tri[steps[i].face]));
      if (!used[i]) can.push_back(i);
    }
    if (can.size() < 2 || prev == v) return can.empty() ? steps.size() : can[0];
    n = unitOf(n);
    const vec3 back = at[prev] - at[v], u = unitOf(back - n * dotOf(back, n)), w = crossOf(n, u);
    size_t best = can[0];
    double least = kInf;
    for (const size_t i : can) {
      const vec3 d = at[steps[i].to] - at[v];
      double a = -std::atan2(dotOf(d, w), dotOf(d, u));  // clockwise from where it came
      if (!(a > 1e-12)) a += 2 * kPi;
      if (a < least) least = a, best = i;
    }
    return best;
  };
  std::vector<Ring> rings;
  std::unordered_map<uint32_t, size_t> on;
  for (size_t s = 0; s < steps.size(); ++s) {
    if (used[s]) continue;
    Ring path{steps[s].from};
    on.clear();
    on[steps[s].from] = 0;
    used[s] = 1;
    uint32_t v = steps[s].to;
    while (true) {
      const auto seen = on.find(v);
      if (seen != on.end()) {
        const size_t i = seen->second;
        if (path.size() - i >= 3) rings.emplace_back(path.begin() + std::ptrdiff_t(i), path.end());
        for (size_t k = i; k < path.size(); ++k) on.erase(path[k]);
        path.resize(i);
        if (i == 0) {
          // (more edges may still leave from here: they are taken up as a start of their own)
          break;
        }
      }
      const uint32_t prev = path.back();
      on[v] = path.size();
      path.push_back(v);
      const size_t n = nextOf(v, prev);
      if (n == steps.size()) break;  // (cannot happen: as many edges leave a corner as reach it)
      used[n] = 1;
      v = steps[n].to;
    }
  }
  return rings;
}

// ------------------------------------------------------------ lids

struct Shape {
  vec3 mid, normal;     // of the plane it lies in best, seen from outside
  double area = 0, length = 0, off = 0;  // off: how far it leaves that plane
  Box box;
  vec3 u, v;
  vec2 flat(const vec3& p) const { return vec2(dotOf(p - mid, u), dotOf(p - mid, v)); }
};
Shape shapeOf(const std::vector<vec3>& at, const Ring& r) {
  Shape s;
  s.mid = vec3(0, 0, 0);
  for (const uint32_t v : r) s.mid += at[v] / double(r.size()), s.box.Union(at[v]);
  vec3 n(0, 0, 0);
  for (size_t i = 0; i < r.size(); ++i) {
    const vec3 a = at[r[i]] - s.mid, b = at[r[(i + 1) % r.size()]] - s.mid;
    n += crossOf(a, b) / 2.0;
    s.length += lengthOf(b - a);
  }
  s.area = lengthOf(n);
  s.normal = unitOf(n);
  if (!(s.area > 1e-9 * s.length * s.length)) {
    // A slit: any plane through its long side will do.
    vec3 far(0, 0, 0);
    for (const uint32_t v : r)
      if (lengthOf(at[v] - s.mid) > lengthOf(far)) far = at[v] - s.mid;
    s.normal = unitOf(crossOf(far, std::fabs(unitOf(far).x) < 0.9 ? vec3(1, 0, 0) : vec3(0, 1, 0)));
    if (!(lengthOf(s.normal) > 0)) s.normal = vec3(0, 0, 1);
  }
  for (const uint32_t v : r) s.off = std::max(s.off, std::fabs(dotOf(at[v] - s.mid, s.normal)));
  s.u = unitOf(crossOf(std::fabs(s.normal.x) < 0.9 ? vec3(1, 0, 0) : vec3(0, 1, 0), s.normal));
  s.v = crossOf(s.normal, s.u);
  return s;
}

bool inside(const std::vector<vec2>& ring, const vec2& p) {
  bool in = false;
  for (size_t i = 0, j = ring.size() - 1; i < ring.size(); j = i++)
    if ((ring[i].y > p.y) != (ring[j].y > p.y) && p.x < (ring[j].x - ring[i].x) * (p.y - ring[i].y) / (ring[j].y - ring[i].y) + ring[i].x) in = !in;
  return in;
}
double toSegment(const vec3& p, const vec3& a, const vec3& b) {
  const vec3 d = b - a;
  const double l = dotOf(d, d), t = l > 0 ? std::clamp(dotOf(p - a, d) / l, 0.0, 1.0) : 0;
  return lengthOf(p - a - d * t);
}
double toRing(const std::vector<vec3>& at, const Ring& r, const vec3& p) {
  double best = kInf;
  for (size_t i = 0; i < r.size(); ++i) best = std::min(best, toSegment(p, at[r[i]], at[r[(i + 1) % r.size()]]));
  return best;
}

struct Lid {
  std::vector<Tri> tri;
  double area = 0, length = 0;
  bool wall = false;  // between the sides of a wall, most of it
};

// Flat, or nearly: the ring and the rings in it, seen square on. False when it folds over itself.
bool flatLid(const std::vector<vec3>& at, const std::vector<Ring>& rings, const std::vector<size_t>& which, const Shape& s, std::vector<Tri>& out) {
  manifold::PolygonsIdx polys;
  std::unordered_map<uint32_t, vec2> flat;
  double size = 0;
  for (const size_t i : which) {
    manifold::SimplePolygonIdx poly;
    for (const uint32_t v : rings[i]) {
      const vec2 p = s.flat(at[v]);
      flat[v] = p, size = std::max({size, std::fabs(p.x), std::fabs(p.y)});
      poly.push_back({p, int(v)});
    }
    polys.push_back(std::move(poly));
  }
  bool good = true;
  double wrong = 0, right = 0;
  for (const manifold::ivec3& t : manifold::TriangulateIdx(polys)) {
    const vec2 a = flat[uint32_t(t.x)], b = flat[uint32_t(t.y)], c = flat[uint32_t(t.z)];
    const double twice = (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
    (twice < 0 ? wrong : right) += std::fabs(twice);
    out.push_back({uint32_t(t.x), uint32_t(t.y), uint32_t(t.z)});
  }
  good = wrong <= 1e-6 * right + 1e-12 * size * size;
  return good;
}

// Any ring: the corner whose neighbours lie closest together goes first, until three are left.
void bentLid(const std::vector<vec3>& at, const Ring& r, std::vector<Tri>& out) {
  const size_t n = r.size();
  std::vector<size_t> prev(n), next(n);
  std::vector<uint32_t> round(n, 0);
  for (size_t i = 0; i < n; ++i) prev[i] = (i + n - 1) % n, next[i] = (i + 1) % n;
  struct Ear {
    double cost;
    size_t i;
    uint32_t round;
    bool operator<(const Ear& o) const { return cost != o.cost ? cost > o.cost : i > o.i; }
  };
  std::priority_queue<Ear> ears;
  const auto ear = [&](size_t i) { ears.push({lengthOf(at[r[next[i]]] - at[r[prev[i]]]), i, round[i]}); };
  for (size_t i = 0; i < n; ++i) ear(i);
  size_t left = n;
  while (left > 2 && !ears.empty()) {
    const Ear e = ears.top();
    ears.pop();
    if (e.round != round[e.i] || next[e.i] == e.i) continue;
    const size_t a = prev[e.i], b = next[e.i];
    out.push_back({r[a], r[e.i], r[b]});
    next[a] = b, prev[b] = a, next[e.i] = e.i;
    --left;
    ++round[e.i], ++round[a], ++round[b];
    if (left > 2) ear(a), ear(b);
  }
}

// Between the two rims of one wall: a strip, its triangles as small as they can be.
void stripLid(const std::vector<vec3>& at, const Ring& a0, const Ring& b0, std::vector<Tri>& out) {
  // b runs the other way round: turned, the two run side by side.
  Ring a = a0, b(b0.rbegin(), b0.rend());
  size_t ia = 0, ib = 0;
  double best = kInf;
  for (size_t i = 0; i < a.size(); ++i)
    for (size_t j = 0; j < b.size(); ++j) {
      const vec3 d = at[a[i]] - at[b[j]];
      const double l = dotOf(d, d);
      if (l < best) best = l, ia = i, ib = j;
    }
  std::rotate(a.begin(), a.begin() + std::ptrdiff_t(ia), a.end());
  std::rotate(b.begin(), b.begin() + std::ptrdiff_t(ib), b.end());
  const size_t n = a.size(), m = b.size();
  const auto A = [&](size_t i) { return at[a[i % n]]; };
  const auto B = [&](size_t j) { return at[b[j % m]]; };
  const auto cost = [&](const vec3& p, const vec3& q, const vec3& r) { return lengthOf(crossOf(q - p, r - p)) / 2 + 1e-3 * lengthOf(r - q); };
  std::vector<uint8_t> way;  // the last step to each place: along a (1) or along b (0)
  if (double(n + 1) * double(m + 1) <= 3e7) {
    way.assign((n + 1) * (m + 1), 0);
    std::vector<double> row(m + 1, 0), up;
    for (size_t j = 1; j <= m; ++j) row[j] = row[j - 1] + cost(B(j), B(j - 1), A(0));
    for (size_t i = 1; i <= n; ++i) {
      up.swap(row);
      row.assign(m + 1, 0);
      row[0] = up[0] + cost(A(i - 1), A(i), B(0)), way[i * (m + 1)] = 1;
      for (size_t j = 1; j <= m; ++j) {
        const double p = up[j] + cost(A(i - 1), A(i), B(j)), q = row[j - 1] + cost(B(j), B(j - 1), A(i));
        row[j] = std::min(p, q), way[i * (m + 1) + j] = p <= q;
      }
    }
    for (size_t i = n, j = m; i > 0 || j > 0;) {
      if (way[i * (m + 1) + j]) out.push_back({a[(i - 1) % n], a[i % n], b[j % m]}), --i;
      else out.push_back({b[j % m], b[(j - 1) % m], a[i % n]}), --j;
    }
    return;
  }
  for (size_t i = 0, j = 0; i < n || j < m;) {
    if (j == m || (i < n && lengthOf(A(i + 1) - B(j)) <= lengthOf(A(i) - B(j + 1)))) out.push_back({a[i], a[(i + 1) % n], b[j % m]}), ++i;
    else out.push_back({b[(j + 1) % m], b[j], a[i % n]}), ++j;
  }
}

// The two sides of a wall are found by the material between them: from a point on a rim, the
// nearest point on a rim that is reached straight through the material, whatever the wall's
// thickness. (The air inside a hollow lies the other way, so a rim never finds its own other side
// across the hollow.) One outer rim may go round several inner ones, where a cross wall
// stands between them.
struct Dot {
  vec3 at, n;               // n: the way the surface faces there
  uint32_t ring, corner;    // the nearest corner of that ring, by its place in it
  double along, weight;     // how far along the ring, and how much of the ring it stands for
};
constexpr uint32_t kNobody = std::numeric_limits<uint32_t>::max();
struct Across {
  uint32_t to = kNobody;
  double far = kInf;
};

/** For every point on the rims the one across the wall from it. dots: by x. */
std::vector<Across> acrossFor(const std::vector<Dot>& dots, const std::vector<double>& length) {
  std::vector<Across> out(dots.size());
  tbb::parallel_for(size_t(0), dots.size(), [&](size_t i) {
    const Dot& p = dots[i];
    Across best;
    best.far = length[p.ring] / 2;  // (further than that, a lid on each ring is smaller than one between them)
    const auto ask = [&](size_t j) {
      const Dot& q = dots[j];
      const vec3 d = q.at - p.at;
      const double l2 = dotOf(d, d);
      if (l2 >= best.far * best.far || !(l2 > 1e-18)) return;
      const double l = std::sqrt(l2);
      if (dotOf(d, p.n) > -0.2 * l || dotOf(d, q.n) < 0.2 * l) return;
      if (q.ring == p.ring) {  // round a bend of the same side is not across
        const double s = std::fabs(q.along - p.along);
        if (std::min(s, length[p.ring] - s) < 3 * l) return;
      }
      best.to = uint32_t(j), best.far = l;
    };
    for (size_t j = i + 1; j < dots.size() && dots[j].at.x - p.at.x < best.far; ++j) ask(j);
    for (size_t j = i; j-- > 0 && p.at.x - dots[j].at.x < best.far;) ask(j);
    if (best.to != kNobody) out[i] = best;
  });
  return out;
}

// A small closed line of corners, shut by the triangles with the least area.
void leastLid(const std::vector<vec3>& at, const Ring& r, std::vector<Tri>& out) {
  const size_t n = r.size();
  if (n < 3) return;
  if (n == 3) {
    out.push_back({r[0], r[1], r[2]});
    return;
  }
  std::vector<double> cost(n * n, 0);
  std::vector<uint32_t> mid(n * n, 0);
  for (size_t w = 2; w < n; ++w)
    for (size_t i = 0; i + w < n; ++i) {
      const size_t j = i + w;
      const vec3 &a = at[r[i]], &b = at[r[j]];
      const double side = 1e-3 * lengthOf(b - a);
      double best = kInf;
      for (size_t k = i + 1; k < j; ++k) {
        const double c = cost[i * n + k] + cost[k * n + j] + lengthOf(crossOf(at[r[k]] - a, b - a)) / 2 + side;
        if (c < best) best = c, mid[i * n + j] = uint32_t(k);
      }
      cost[i * n + j] = best;
    }
  std::vector<std::pair<size_t, size_t>> todo{{0, n - 1}};
  while (!todo.empty()) {
    const auto [i, j] = todo.back();
    todo.pop_back();
    if (j - i < 2) continue;
    const size_t k = mid[i * n + j];
    out.push_back({r[i], r[k], r[j]});
    todo.emplace_back(i, k), todo.emplace_back(k, j);
  }
}

// One lid between any number of rims: made into one line first (a step across the wall and
// back joins each next ring to it), then parted at every step across the wall that crosses
// no other, and the small bits between those shut with the least area.
void wallLid(const std::vector<vec3>& at, const std::vector<Ring>& rings, const std::vector<size_t>& which, const std::vector<std::array<uint32_t, 4>>& steps, std::vector<Tri>& out) {
  // steps: ring, corner, ring, corner; the shortest first
  constexpr size_t kMost = 250;  // corners in one of those bits; above that the quick way
  std::vector<std::pair<uint32_t, uint32_t>> line;  // ring, corner
  std::vector<uint8_t> in(rings.size(), 0);
  const auto whole = [&](size_t ring, size_t from) {
    std::vector<std::pair<uint32_t, uint32_t>> l;
    for (size_t k = 0; k <= rings[ring].size(); ++k) l.emplace_back(uint32_t(ring), uint32_t((from + k) % rings[ring].size()));
    return l;  // (all round, the first corner again at the end)
  };
  line = whole(which[0], 0);
  line.pop_back();
  in[which[0]] = 1;
  for (size_t left = which.size() - 1; left > 0; --left) {
    std::array<uint32_t, 4> by{kNobody, 0, 0, 0};
    for (const auto& s : steps)
      if (in[s[0]] != in[s[2]]) {
        by = s;
        break;
      }
    if (by[0] == kNobody) {  // (joined by lying in one plane, not across a wall)
      double least = kInf;
      for (const auto& l : line)
        for (const size_t r : which)
          for (size_t k = 0; !in[r] && k < rings[r].size(); ++k) {
            const double d = lengthOf(at[rings[r][k]] - at[rings[l.first][l.second]]);
            if (d < least) least = d, by = {l.first, l.second, uint32_t(r), uint32_t(k)};
          }
    }
    if (!in[by[0]]) std::swap(by[0], by[2]), std::swap(by[1], by[3]);
    const auto spot = std::find(line.begin(), line.end(), std::make_pair(by[0], by[1]));
    std::vector<std::pair<uint32_t, uint32_t>> add = whole(by[2], by[3]);
    add.emplace_back(by[0], by[1]);
    line.insert(spot + 1, add.begin(), add.end());
    in[by[2]] = 1;
  }
  const size_t n = line.size();
  std::unordered_map<uint64_t, uint32_t> place;  // where a corner stands in the line; kNobody: more than once
  for (size_t i = 0; i < n; ++i) {
    const auto put = place.emplace(uint64_t(line[i].first) << 32 | line[i].second, uint32_t(i));
    if (!put.second) put.first->second = kNobody;
  }
  std::vector<std::pair<uint32_t, uint32_t>> cuts;
  std::vector<std::vector<uint32_t>> to(n);
  for (const auto& s : steps) {
    const auto a = place.find(uint64_t(s[0]) << 32 | s[1]), b = place.find(uint64_t(s[2]) << 32 | s[3]);
    if (a == place.end() || b == place.end() || a->second == kNobody || b->second == kNobody) continue;
    const uint32_t i = std::min(a->second, b->second), j = std::max(a->second, b->second);
    if (j - i < 2 || (i == 0 && j == n - 1)) continue;
    const auto inner = [&](uint32_t k) { return k > i && k < j; };
    const auto outer = [&](uint32_t k) { return k < i || k > j; };
    if (std::any_of(cuts.begin(), cuts.end(), [&](const auto& c) { return (c.first == i && c.second == j) || (inner(c.first) && outer(c.second)) || (outer(c.first) && inner(c.second)); })) continue;
    cuts.emplace_back(i, j), to[i].push_back(j), to[j].push_back(i);
  }
  for (uint32_t i = 0; i < n; ++i) {
    to[i].push_back(uint32_t((i + 1) % n)), to[i].push_back(uint32_t((i + n - 1) % n));
    // by how far on from here, so that the one just before where a walk came from is quickly found
    std::sort(to[i].begin(), to[i].end(), [&](uint32_t a, uint32_t b) { return (a + n - i) % n < (b + n - i) % n; });
  }
  // Round each bit: from i to j, on along the last way out of j before the one back to i.
  const auto after = [&](uint32_t i, uint32_t j) {
    const auto me = std::find(to[j].begin(), to[j].end(), i);
    return me == to[j].begin() ? to[j].back() : *(me - 1);
  };
  std::vector<std::vector<uint8_t>> been(n);
  for (uint32_t i = 0; i < n; ++i) been[i].assign(to[i].size(), 0);
  const auto mark = [&](uint32_t i, uint32_t j) -> uint8_t& { return been[i][size_t(std::find(to[i].begin(), to[i].end(), j) - to[i].begin())]; };
  std::vector<Tri> made;
  for (uint32_t s = 0; s < n; ++s)
    for (size_t k = 0; k < to[s].size(); ++k) {
      if (been[s][k] || to[s][k] == (s + n - 1) % n) continue;  // (the line itself, backwards, is the outside)
      Ring bit;
      uint32_t i = s, j = to[s][k];
      while (!mark(i, j)) {
        mark(i, j) = 1;
        bit.push_back(rings[line[i].first][line[i].second]);
        const uint32_t next = after(i, j);
        i = j, j = next;
      }
      if (bit.size() <= kMost) leastLid(at, bit, made);
      else bentLid(at, bit, made);
    }
  // (a triangle with a corner twice: its two other sides lie on each other and close by themselves)
  for (const Tri& t : made)
    if (t[0] != t[1] && t[1] != t[2] && t[2] != t[0]) out.push_back(t);
}

// facing: per ring, -1 where the body's surface there faces into the material (a body that is inside out).
std::vector<Lid> lidsFor(const std::vector<vec3>& at, const std::vector<Tri>& tri, const std::vector<Ring>& rings, const std::vector<int8_t>& facing, const Options& o) {
  const size_t R = rings.size();
  std::vector<Shape> shape(R);
  tbb::parallel_for(size_t(0), R, [&](size_t i) { shape[i] = shapeOf(at, rings[i]); });
  std::vector<size_t> order(R);
  std::iota(order.begin(), order.end(), size_t(0));
  std::sort(order.begin(), order.end(), [&](size_t a, size_t b) { return shape[a].area != shape[b].area ? shape[a].area > shape[b].area : a < b; });
  std::vector<std::vector<size_t>> holes(R);
  std::vector<uint8_t> done(R, 0);  // 1: a hole in another ring's lid, 2: has holes itself, 3: in a wall's lid
  std::vector<std::vector<vec2>> seen(R);
  const auto outline = [&](size_t i) -> const std::vector<vec2>& {
    if (seen[i].empty())
      for (const uint32_t v : rings[i]) seen[i].push_back(shape[i].flat(at[v]));
    return seen[i];
  };
  // Ring i lies inside ring j, seen square on to j, and no further than `off` from its plane.
  const auto lies = [&](size_t i, size_t j, double off) {
    if (off < kInf && !shape[j].box.DoesOverlap(shape[i].box)) return false;
    int in = 0, asked = 0;
    const size_t step = std::max<size_t>(1, rings[i].size() / 5);
    for (size_t k = 0; k < rings[i].size(); k += step) {
      if (std::fabs(dotOf(at[rings[i][k]] - shape[j].mid, shape[j].normal)) > off) return false;
      ++asked, in += inside(outline(j), shape[j].flat(at[rings[i][k]]));
    }
    return 2 * in > asked;
  };
  const auto sizeOf = [&](const std::vector<Tri>& t) {
    double a = 0;
    for (const Tri& q : t) a += lengthOf(normalOf(at, q)) / 2;
    return a;
  };
  // 1. Flat rings: what lies in them in the same plane is a hole in their lid.
  std::vector<size_t> flats;
  for (const size_t i : order) {
    if (shape[i].off > o.flat || !(shape[i].area > 1e-6)) continue;
    for (size_t q = flats.size(); q-- > 0;) {  // the smallest one round it
      const size_t j = flats[q];
      if (std::fabs(dotOf(shape[i].normal, shape[j].normal)) < 0.999 || !lies(i, j, 2 * o.flat)) continue;
      if (done[j] != 1 && dotOf(shape[i].normal, shape[j].normal) < 0) holes[j].push_back(i), done[i] = 1, done[j] = 2;
      break;
    }
    flats.push_back(i);
  }

  // 2. Which rims are the sides of one wall.
  std::vector<double> length(R);
  for (size_t i = 0; i < R; ++i) length[i] = shape[i].length;
  std::vector<int32_t> rimAt(at.size(), -1);
  std::vector<vec3> facingAt;
  for (const Ring& r : rings)
    for (const uint32_t v : r)
      if (rimAt[v] < 0) rimAt[v] = int32_t(facingAt.size()), facingAt.emplace_back(0, 0, 0);
  for (const Tri& t : tri)
    for (const uint32_t v : t)
      if (rimAt[v] >= 0) facingAt[size_t(rimAt[v])] += normalOf(at, t);
  std::vector<Dot> dots;
  for (size_t r = 0; r < R; ++r) {
    const size_t n = rings[r].size(), count = size_t(std::clamp(length[r] / 0.2, 6.0, 1000.0));
    const double gap = length[r] / double(count);
    double gone = 0, next = gap / 2;
    for (size_t k = 0; k < n; ++k) {
      const uint32_t a = rings[r][k], b = rings[r][(k + 1) % n];
      const double l = lengthOf(at[b] - at[a]);
      const vec3 na = unitOf(facingAt[size_t(rimAt[a])]), nb = unitOf(facingAt[size_t(rimAt[b])]);
      for (; next < gone + l; next += gap) {
        const double t = (next - gone) / l;
        dots.push_back({at[a] + (at[b] - at[a]) * t, unitOf(na * (1 - t) + nb * t) * double(facing[r]), uint32_t(r), uint32_t(t < 0.5 ? k : (k + 1) % n), next, gap});
      }
      gone += l;
    }
  }
  std::sort(dots.begin(), dots.end(), [](const Dot& a, const Dot& b) { return a.at.x != b.at.x ? a.at.x < b.at.x : a.ring != b.ring ? a.ring < b.ring : a.along < b.along; });
  const std::vector<Across> across = acrossFor(dots, length);
  struct Link {
    double share;  // of the ring it holds best: how much lies across from the other
    uint32_t a, b;
    double long1;  // that much in mm
  };
  std::vector<Link> links;
  std::vector<double> across1(R, 0);  // of each ring: how much of it lies across from any rim
  {
    std::unordered_map<uint64_t, double> how;
    for (size_t i = 0; i < dots.size(); ++i) {
      if (across[i].to == kNobody) continue;
      const uint32_t a = dots[i].ring, b = dots[across[i].to].ring;
      across1[a] += dots[i].weight;
      // (the other may well have something much nearer across from it, or nothing near enough: then this is no wall between the two)
      const Across& back = across[across[i].to];
      if (a != b && back.to != kNobody && back.far >= 0.6 * across[i].far) how[uint64_t(a) << 32 | b] += dots[i].weight;
    }
    for (const auto& h : how) {
      const uint32_t a = uint32_t(h.first >> 32), b = uint32_t(h.first);
      if (h.second >= 0.2 * length[a]) links.push_back({h.second / length[a], a, b, h.second});
    }
    std::sort(links.begin(), links.end(), [](const Link& x, const Link& y) { return x.share != y.share ? x.share > y.share : x.a != y.a ? x.a < y.a : x.b < y.b; });
  }
  // Every step across, as corners, by its ring; the shortest first.
  std::vector<std::vector<std::pair<double, std::array<uint32_t, 4>>>> stepsOf(R);
  for (size_t i = 0; i < dots.size(); ++i) {
    if (across[i].to == kNobody) continue;
    const Dot &p = dots[i], &q = dots[across[i].to];
    const double l = lengthOf(at[rings[p.ring][p.corner]] - at[rings[q.ring][q.corner]]);
    if (l <= 2 * across[i].far) stepsOf[p.ring].push_back({l, {p.ring, p.corner, q.ring, q.corner}});
  }
  const auto stepsIn = [&](const std::vector<size_t>& which) {
    std::vector<std::pair<double, std::array<uint32_t, 4>>> all;
    for (const size_t r : which)
      for (const auto& s : stepsOf[r])
        if (std::binary_search(which.begin(), which.end(), size_t(s.second[2]))) all.push_back(s);
    std::sort(all.begin(), all.end());
    std::vector<std::array<uint32_t, 4>> steps;
    for (const auto& s : all) steps.push_back(s.second);
    return steps;
  };
  // A lid on one ring, with the holes in it.
  const auto single = [&](size_t i, const std::vector<size_t>& in) {
    std::vector<size_t> which{i};
    which.insert(which.end(), in.begin(), in.end());
    std::vector<Tri> t;
    const bool good = flatLid(at, rings, which, shape[i], t);
    if (good && shape[i].off <= o.flat) return t;
    if (which.size() == 1 && across1[i] > 0.5 * length[i]) {  // it may run along both sides of a wall
      std::vector<Tri> w;
      wallLid(at, rings, which, stepsIn(which), w);
      if (!good || sizeOf(w) < 0.9 * sizeOf(t)) return w;
    }
    if (good) return t;
    // Folded over seen from there: each ring by itself.
    t.clear();
    for (const size_t k : which) bentLid(at, rings[k], t);
    return t;
  };
  std::vector<Lid> lids;
  const auto add = [&](std::vector<Tri>&& t, const std::vector<size_t>& which, bool wall) {
    Lid l;
    l.tri = std::move(t), l.area = sizeOf(l.tri), l.wall = wall;
    for (const size_t k : which) l.length += shape[k].length;
    lids.push_back(std::move(l));
  };
  // The rims that hang together get one lid, as long as that is smaller than a lid on each.
  std::vector<std::pair<std::vector<size_t>, std::vector<Link>>> groups;
  const auto grouped = [&](const std::vector<size_t>& of, const std::vector<Link>& by) {
    std::unordered_map<size_t, uint32_t> num;
    for (const size_t r : of) num.emplace(r, uint32_t(num.size()));
    Joined j(of.size());
    for (const size_t r : of)
      for (const size_t h : holes[r]) j.join(num[r], num[h]);
    for (const Link& l : by) j.join(num[l.a], num[l.b]);
    std::vector<std::pair<std::vector<size_t>, std::vector<Link>>> g(of.size());
    for (const size_t r : of) g[j.of(num[r])].first.push_back(r);
    for (const Link& l : by) g[j.of(num[l.a])].second.push_back(l);
    for (auto& q : g)
      if (!q.second.empty()) std::sort(q.first.begin(), q.first.end()), groups.push_back(std::move(q));
  };
  if (!links.empty()) {
    std::vector<size_t> all(R);
    std::iota(all.begin(), all.end(), size_t(0));
    grouped(all, links);
  }
  while (!groups.empty()) {
    const auto [which, by] = std::move(groups.back());
    groups.pop_back();
    size_t heads = 0;
    for (const size_t r : which) heads += done[r] != 1;
    if (heads == 1) continue;  // one flat ring with its holes: that lid is exact
    std::vector<Tri> t;
    wallLid(at, rings, which, stepsIn(which), t);
    double size = sizeOf(t), apart = 0;
    if (which.size() == 2) {
      std::vector<Tri> s;
      stripLid(at, rings[which[0]], rings[which[1]], s);
      const double other = sizeOf(s);
      if (other <= size) t = std::move(s), size = other;
    }
    for (const size_t r : which)
      if (done[r] != 1) apart += sizeOf(single(r, holes[r]));
    if (size < apart) {
      for (const size_t r : which) done[r] = 3, holes[r].clear();
      // (a small pocket beside a wide opening makes no wall of that opening: most of the rims has to lie across from another)
      double faced = 0, round = 0;
      for (const Link& l : by) faced += l.long1;
      for (const size_t r : which) round += length[r];
      add(std::move(t), which, faced > 0.4 * round);
      continue;
    }
    std::vector<Link> fewer = by;  // the weakest goes, and what then still hangs together is asked again
    fewer.pop_back();
    if (!fewer.empty()) grouped(which, fewer);
  }
  // 3. A bent ring with others in it, close to it all round: a piece of the same surface inside a gap in it.
  for (size_t x = 0; x < order.size(); ++x) {
    const size_t i = order[x];
    if (done[i] || !(shape[i].area > 1e-6)) continue;
    for (size_t y = x; y-- > 0;) {
      const size_t j = order[y];
      if ((done[j] && done[j] != 2) || (shape[j].off <= o.flat && shape[i].off <= o.flat) || dotOf(shape[i].normal, shape[j].normal) > -0.5 || !lies(i, j, kInf)) continue;
      double most = 0;
      for (const uint32_t v : rings[i]) most = std::max(most, toRing(at, rings[j], at[v]));
      if (most > kIsland) continue;
      holes[j].push_back(i), done[i] = 1, done[j] = 2;
      break;
    }
  }
  // 4. Every ring that is left gets a lid, with its holes.
  for (const size_t i : order) {
    if (done[i] == 1 || done[i] == 3) continue;
    std::vector<size_t> which{i};
    which.insert(which.end(), holes[i].begin(), holes[i].end());
    add(single(i, holes[i]), which, false);
  }
  return lids;
}

// How often a closed surface goes round a point.
template <typename Corner>
double turnsRound(size_t n, const Corner& corner, const vec3& p) {
  return tbb::parallel_reduce(tbb::blocked_range<size_t>(0, n), 0.0, [&](const tbb::blocked_range<size_t>& r, double sum) {
    for (size_t t = r.begin(); t != r.end(); ++t) {
      const vec3 a = corner(t, 0) - p, b = corner(t, 1) - p, c = corner(t, 2) - p;
      const double la = lengthOf(a), lb = lengthOf(b), lc = lengthOf(c);
      sum += std::atan2(dotOf(a, crossOf(b, c)), la * lb * lc + dotOf(a, b) * lc + dotOf(b, c) * la + dotOf(c, a) * lb);
    }
    return sum;
  }, std::plus<double>()) / (2 * kPi);
}

double toTriangle(const vec3& p, const vec3& a, const vec3& b, const vec3& c) {
  const vec3 n = crossOf(b - a, c - a);
  const double l = lengthOf(n);
  if (l > 0 && dotOf(crossOf(b - a, p - a), n) >= 0 && dotOf(crossOf(c - b, p - b), n) >= 0 && dotOf(crossOf(a - c, p - c), n) >= 0) return std::fabs(dotOf(p - a, n)) / l;
  return std::min({toSegment(p, a, b), toSegment(p, b, c), toSegment(p, c, a)});
}

std::string many(size_t n, const char* one, const char* more) { return std::to_string(n) + " " + (n == 1 ? one : more); }

}  // namespace

bool Body::anySkin() const {
  return std::any_of(pieces.begin(), pieces.end(), [](const Piece& p) { return p.kind == Kind::Skin && !p.aside; });
}

Kind Body::kindAt(const vec3& p) const {
  if (!mesh || !anySkin()) return Kind::Wall;
  using Best = std::pair<double, size_t>;
  const auto corner = [&](size_t f, int k) {
    const float* q = &mesh->pos[size_t(mesh->idx[f * 3 + size_t(k)]) * 3];
    return vec3(q[0], q[1], q[2]);
  };
  const Best b = tbb::parallel_reduce(tbb::blocked_range<size_t>(0, mesh->faceCount()), Best(kInf, 0), [&](const tbb::blocked_range<size_t>& r, Best best) {
    for (size_t f = r.begin(); f != r.end(); ++f)
      if (pieceOf[f] >= 0 && !pieces[size_t(pieceOf[f])].aside) best = std::min(best, Best(toTriangle(p, corner(f, 0), corner(f, 1), corner(f, 2)), f));
    return best;
  }, [](const Best& x, const Best& y) { return std::min(x, y); });
  return b.first < kInf ? pieces[size_t(pieceOf[b.second])].kind : Kind::Wall;
}

Body bodyOf(const Mesh& mesh, const Options& options) {
  Body body;
  body.mesh = &mesh;
  const size_t F = mesh.faceCount(), V = mesh.vertexCount();
  body.pieceOf.assign(F, -1), body.flipped.assign(F, 0);
  const auto no = [&](const std::string& why) {
    body.solid = Manifold(), body.why = why;
    return std::move(body);
  };
  if (!F || !V) return no("The body is empty.");
  if (!std::all_of(mesh.pos.begin(), mesh.pos.end(), [](float x) { return std::isfinite(x); })) return no("The body is damaged: some of its corners have no place. Run Repair first.");
  if (std::any_of(mesh.idx.begin(), mesh.idx.end(), [&](uint32_t v) { return v >= V; })) return no("The body is damaged: some of its triangles have no corners. Run Repair first.");

  std::vector<vec3> at(V);
  for (size_t v = 0; v < V; ++v) at[v] = vec3(mesh.pos[v * 3], mesh.pos[v * 3 + 1], mesh.pos[v * 3 + 2]);
  std::vector<Tri> tri(F);
  for (size_t f = 0; f < F; ++f) tri[f] = {mesh.idx[f * 3], mesh.idx[f * 3 + 1], mesh.idx[f * 3 + 2]};
  std::vector<Side> sides = sidesOf(tri);
  Rims rims = rimsOf(tri, sides);

  // Corners in the very same place, on open edges only: a file can hold one corner twice, and
  // then there is no hole. (Elsewhere two surfaces may touch, each with a corner of its own.)
  if (!rims.open.empty()) {
    std::vector<uint32_t> on;
    for (const uint32_t e : rims.open) on.push_back(tri[e / 3][e % 3]), on.push_back(tri[e / 3][(e + 1) % 3]);
    std::sort(on.begin(), on.end());
    on.erase(std::unique(on.begin(), on.end()), on.end());
    std::sort(on.begin(), on.end(), [&](uint32_t a, uint32_t b) {
      const vec3 &p = at[a], &q = at[b];
      return p.x != q.x ? p.x < q.x : p.y != q.y ? p.y < q.y : p.z != q.z ? p.z < q.z : a < b;
    });
    std::unordered_map<uint32_t, uint32_t> as;
    for (size_t i = 1; i < on.size(); ++i)
      if (at[on[i]].x == at[on[i - 1]].x && at[on[i]].y == at[on[i - 1]].y && at[on[i]].z == at[on[i - 1]].z) {
        const auto had = as.find(on[i - 1]);
        as[on[i]] = had == as.end() ? on[i - 1] : had->second;
      }
    if (!as.empty()) {
      std::vector<Tri> joined = tri;
      for (Tri& t : joined)
        for (uint32_t& v : t) {
          const auto to = as.find(v);
          if (to != as.end()) v = to->second;
        }
      std::vector<Side> s = sidesOf(joined);
      Rims r = rimsOf(joined, s);
      if (r.open.size() < rims.open.size()) tri.swap(joined), sides.swap(s), rims = std::move(r);
    }
  }
  // Neighbours that face opposite ways: each part made to agree, only for the work.
  if (rims.against) {
    std::vector<uint32_t> idx(F * 3);
    for (size_t f = 0; f < F; ++f) std::copy(tri[f].begin(), tri[f].end(), idx.begin() + std::ptrdiff_t(f * 3));
    const Flips flips = consistentFlips(idx, pairEdges(idx, V, &mesh.pos).twins);
    for (size_t f = 0; f < F; ++f)
      if (flips.flip[f]) std::swap(tri[f][1], tri[f][2]), body.flipped[f] = 1, ++body.misfits;
    sides = sidesOf(tri), rims = rimsOf(tri, sides);
    body.notes.push_back(many(size_t(body.misfits), "triangle faces", "triangles face") + " the wrong way. Repair can turn them.");
  }

  std::vector<Ring> rings;
  std::vector<uint32_t> ringFace;  // a triangle beside each ring
  if (!rims.open.empty()) {
    rings = ringsOf(at, tri, rims.open);
    std::unordered_map<uint32_t, uint32_t> beside;
    for (const uint32_t e : rims.open) beside.emplace(tri[e / 3][(e + 1) % 3], e / 3);
    for (const Ring& r : rings) ringFace.push_back(beside[r[0]]);
  }
  body.rings = int(rings.size());
  std::vector<int8_t> facing(rings.size(), 1);
  std::vector<Tri> lid;
  std::vector<double> wide;  // of a wide lid's triangles: their area
  std::vector<int32_t> pieceAt;
  std::vector<uint8_t> turn;
  Box whole;
  int split = 0;  // parts of which it is not clear whether they are a hollow
  const auto faceAt = [&](size_t t) -> Tri& { return t < F ? tri[t] : lid[t - F]; };
  for (int go = 0; go < 2; ++go) {
    stopPoint();
    // The lids.
    lid.clear(), wide.clear(), at.resize(V);
    body.pieces.clear(), body.lidArea = 0, body.turned = false;
    std::fill(body.pieceOf.begin(), body.pieceOf.end(), -1);
    if (!rims.open.empty()) {
      for (const Lid& l : lidsFor(at, tri, rings, facing, options)) {
        const bool broad = !l.wall && l.length > 0 && 2 * l.area / l.length > kWideLid;
        body.lidArea += l.area;
        for (const Tri& t : l.tri) lid.push_back(t), wide.push_back(broad ? lengthOf(normalOf(at, t)) / 2 : 0);
      }
    }
    body.closed = lid.empty();
    // Where a lid's triangle has the same three corners as one of the body's, the two would
    // cancel each other out and the body's own would be lost. Such a one gets a corner in its middle.
    if (!lid.empty()) {
      std::vector<uint8_t> rim(V, 0);
      for (const Tri& t : lid)
        for (const uint32_t v : t) rim[v] = 1;
      const auto sorted = [](Tri t) {
        std::sort(t.begin(), t.end());
        return t;
      };
      std::vector<Tri> theirs;
      for (const Tri& t : tri)
        if (rim[t[0]] && rim[t[1]] && rim[t[2]]) theirs.push_back(sorted(t));
      std::sort(theirs.begin(), theirs.end());
      const size_t L = lid.size();
      for (size_t i = 0; i < L; ++i) {
        if (!std::binary_search(theirs.begin(), theirs.end(), sorted(lid[i]))) continue;
        const Tri t = lid[i];
        const uint32_t mid = uint32_t(at.size());
        at.push_back((at[t[0]] + at[t[1]] + at[t[2]]) / 3.0);
        lid[i] = {t[0], t[1], mid}, wide[i] /= 3;
        lid.push_back({t[1], t[2], mid}), wide.push_back(wide[i]);
        lid.push_back({t[2], t[0], mid}), wide.push_back(wide[i]);
      }
    }

    // Which triangles make one closed piece, and what each piece is like.
    const size_t all = F + lid.size();
    const auto size0 = [&](size_t t) { return faceAt(t)[0] == faceAt(t)[1] || faceAt(t)[1] == faceAt(t)[2] || faceAt(t)[2] == faceAt(t)[0]; };
    Joined joined(all);
    for (size_t i = 1; i < sides.size(); ++i)
      if (sides[i].key == sides[i - 1].key && !size0(sides[i].e / 3) && !size0(sides[i - 1].e / 3)) joined.join(sides[i].e / 3, sides[i - 1].e / 3);
    if (!lid.empty()) {
      std::unordered_map<uint64_t, uint32_t> of;
      const auto key = [](uint64_t a, uint64_t b) { return a < b ? a << 32 | b : b << 32 | a; };
      for (const uint32_t e : rims.open) of[key(tri[e / 3][e % 3], tri[e / 3][(e + 1) % 3])] = e / 3;
      for (size_t t = 0; t < lid.size(); ++t)
        for (size_t k = 0; k < 3; ++k) {
          const auto put = of.emplace(key(lid[t][k], lid[t][(k + 1) % 3]), uint32_t(F + t));
          if (!put.second) joined.join(put.first->second, uint32_t(F + t));
        }
    }
    std::vector<int32_t> number(all, -1);
    std::vector<Box> box;
    whole = Box();
    pieceAt.assign(all, -1);
    for (size_t t = 0; t < all; ++t) {
      if (size0(t)) continue;
      const uint32_t r = joined.of(uint32_t(t));
      if (number[r] < 0) number[r] = int32_t(body.pieces.size()), body.pieces.emplace_back(), box.emplace_back();
      pieceAt[t] = number[r];
      Piece& p = body.pieces[size_t(number[r])];
      const Tri& q = faceAt(t);
      const double area = lengthOf(normalOf(at, q)) / 2;
      p.volume += dotOf(at[q[0]] - at[tri[0][0]], crossOf(at[q[1]] - at[tri[0][0]], at[q[2]] - at[tri[0][0]])) / 6;
      if (t < F) p.area += area, body.pieceOf[t] = number[r];
      else p.lids += area;
      for (const uint32_t v : q) box[size_t(number[r])].Union(at[v]), whole.Union(at[v]);
    }
    if (body.pieces.empty()) return no("The body is damaged: none of its triangles has a size.");

    // Inside out: the whole body first, then any piece that is no hollow inside another.
    const size_t P = body.pieces.size();
    turn.assign(P, 0);
    split = 0;
    double sum = 0;
    for (const Piece& p : body.pieces) sum += p.volume;
    if (sum < 0) {
      body.turned = true;
      for (size_t p = 0; p < P; ++p) turn[p] = 1, body.pieces[p].volume = -body.pieces[p].volume;
    }
    std::vector<std::vector<uint32_t>> own;  // the triangles of each piece, when they are asked for
    for (size_t p = 0; p < P; ++p) {
      if (!(body.pieces[p].volume < 0)) continue;
      if (own.empty()) {
        own.resize(P);
        for (size_t t = 0; t < all; ++t)
          if (pieceAt[t] >= 0) own[size_t(pieceAt[t])].push_back(uint32_t(t));
      }
      const auto inOther = [&](const vec3& q) {
        double turns = 0;
        for (size_t o = 0; o < P; ++o) {
          if (o == p || !(body.pieces[o].volume > 0) || !box[o].Contains(q)) continue;
          turns += (turn[o] ? -1 : 1) * turnsRound(own[o].size(), [&](size_t t, int k) { return at[faceAt(own[o][t])[size_t(k)]]; }, q);
        }
        return turns > 0.5;
      };
      // (asked of its own surface, not of its lids: those are only a guess)
      std::vector<uint32_t> asked;
      for (const uint32_t t : own[p])
        if (t < F) asked.push_back(t);
      if (asked.empty()) continue;
      int in = 0;
      for (size_t k = 0; k < 9; ++k) {
        const Tri& q = tri[asked[asked.size() * k / 9]];
        in += inOther((at[q[0]] + at[q[1]] + at[q[2]]) / 3.0);
      }
      if (in < 5) turn[p] ^= 1, body.pieces[p].volume = -body.pieces[p].volume;
      split += in > 2 && in < 7;
    }
    // The rims were matched by where the material is. Where that was taken the wrong way round, once more.
    bool again = false;
    for (size_t r = 0; r < rings.size(); ++r) {
      const int32_t p = body.pieceOf[ringFace[r]];
      const int8_t way = p >= 0 && turn[size_t(p)] ? -1 : 1;
      again = again || way != facing[r], facing[r] = way;
    }
    if (!again) break;
  }
  const size_t P = body.pieces.size(), all = F + lid.size();
  for (size_t t = 0; t < all; ++t) {
    if (pieceAt[t] < 0 || !turn[size_t(pieceAt[t])]) continue;
    std::swap(faceAt(t)[1], faceAt(t)[2]);
    if (t < F) body.flipped[t] ^= 1;
  }

  const double height = whole.max.z - whole.min.z;
  if (split) body.notes.push_back("It is not clear which side of " + std::string(split == 1 ? "one part" : std::to_string(split) + " parts") + " of the body is the inside. Look at the cut there.");

  // What each piece is.
  std::vector<double> broad(P, 0);
  for (size_t t = 0; t < lid.size(); ++t)
    if (pieceAt[F + t] >= 0) broad[size_t(pieceAt[F + t])] += wide[t];
  // A narrow one has a small open side however open it is: then its own narrowest side tells. It is a skin when that whole side is
  // open and it is filled from wall to wall (a wall, hollow behind, is thin beside that).
  std::vector<Box> room(P);
  for (size_t t = 0; t < F; ++t)
    if (pieceAt[t] >= 0)
      for (const uint32_t v : tri[t]) room[size_t(pieceAt[t])].Union(at[v]);
  const auto narrowSkin = [&](size_t p, double thick) {
    const vec3 d = room[p].max - room[p].min;
    return broad[p] > 0.5 * std::min({d.x * d.y, d.y * d.z, d.z * d.x}) && thick > std::max(kSkinLeast, 0.3 * std::min({d.x, d.y, d.z}));
  };
  size_t aside = 0, solid = 0, skins = 0, doubt = 0;
  for (size_t p = 0; p < P; ++p) {
    Piece& q = body.pieces[p];
    const double thick = 2 * std::fabs(q.volume) / std::max(1e-12, q.area + q.lids);
    if (q.lids > 0 && q.lids > 0.2 * q.area && thick < kFlatSheet) {
      q.aside = true, aside += q.area > 1;  // (a scrap is not worth a word)
      continue;
    }
    ++solid;
    if (options.force) q.kind = *options.force;
    else if (broad[p] > kOneSide * q.area || (broad[p] > kSkinLids * q.area && thick > std::max(kSkinLeast, kSkinThick * height)) || narrowSkin(p, thick)) q.kind = Kind::Skin, ++skins;
    else doubt += broad[p] > 0.3 * q.area;
  }
  if (!solid) return no("The body is a flat sheet with no inside, so there is nothing to cut into. Give it a thickness first.");
  if (aside) body.notes.push_back(many(aside, "flat sheet with no thickness is", "flat sheets with no thickness are") + " left as " + (aside == 1 ? "it is." : "they are."));
  // (one surface and a solid with an open side are the same triangles: only the user knows which)
  if (skins) body.notes.push_back(skins == solid ? "The body is one surface with an open side, so it is cut as a thin skin." : many(skins, "part is", "parts are") + " one surface with an open side, so " + (skins == 1 ? "it is" : "they are") + " cut as a thin skin.");
  if (doubt) body.notes.push_back("A large side of the body is open. It is cut as solid there.");

  // A wide lid has the body's material behind it. Where there is none, some rims did not find each other.
  // The same when one skin lies inside another, or partly: they may be the two sides of a wall.
  {
    bool nested = false;
    std::vector<size_t> skin;
    for (size_t p = 0; p < P; ++p)
      if (body.pieces[p].kind == Kind::Skin && !body.pieces[p].aside && !options.force) skin.push_back(p);
    for (size_t i = 0; skin.size() > 1 && i < std::min<size_t>(skin.size(), 20) && !nested; ++i) {
      std::vector<uint32_t> own;
      for (size_t t = 0; t < F; ++t)
        if (pieceAt[t] == int32_t(skin[i])) own.push_back(uint32_t(t));
      int in = 0;
      for (size_t k = 0; k < 9; ++k) {
        const Tri& q = tri[own[own.size() * k / 9]];
        const vec3 c = (at[q[0]] + at[q[1]] + at[q[2]]) / 3.0;
        in += turnsRound(all, [&](size_t t, int e) { return pieceAt[t] < 0 || pieceAt[t] == int32_t(skin[i]) || body.pieces[size_t(pieceAt[t])].kind != Kind::Skin ? at[0] : at[faceAt(t)[size_t(e)]]; }, c) > 0.5;
      }
      nested = in >= 2;
    }
    double sum = 0, next = 0;
    std::vector<vec3> asked;
    const auto counts = [&](size_t t) { return wide[t] > 0 && pieceAt[F + t] >= 0 && !body.pieces[size_t(pieceAt[F + t])].aside; };
    for (size_t t = 0; t < lid.size(); ++t) sum += counts(t) ? wide[t] : 0;
    const double step = sum / 32;
    next = step / 2;
    double gone = 0;
    for (size_t t = 0; t < lid.size() && sum > 0; ++t) {
      if (!counts(t)) continue;
      const Piece& q = body.pieces[size_t(pieceAt[F + t])];
      const double deep = std::min(0.3, std::fabs(q.volume) / (q.area + q.lids) / 2);  // (never through a thin one)
      for (gone += wide[t]; next < gone; next += step) asked.push_back((at[lid[t][0]] + at[lid[t][1]] + at[lid[t][2]]) / 3.0 - unitOf(normalOf(at, lid[t])) * deep);
    }
    size_t empty = 0;
    for (const vec3& p : asked) empty += turnsRound(all, [&](size_t t, int k) { return at[faceAt(t)[size_t(k)]]; }, p) < 0.5;
    if (nested || (!asked.empty() && empty > asked.size() * 3 / 10)) body.notes.push_back("The open edges of the body do not all fit each other. Look at the cuts near them, or close the body with Repair first.");
  }

  // The solid: body and lids under names of their own, every triangle by its own number (so
  // that no two of them are ever joined to one).
  stopPoint();
  body.bodyId = Manifold::ReserveIDs(2);
  if (!body.closed) body.lidId = body.bodyId + 1;
  MeshGL64 gl;
  gl.numProp = 3;
  gl.vertProperties.resize(at.size() * 3);
  for (size_t v = 0; v < at.size(); ++v) gl.vertProperties[v * 3] = at[v].x, gl.vertProperties[v * 3 + 1] = at[v].y, gl.vertProperties[v * 3 + 2] = at[v].z;
  gl.triVerts.reserve(all * 3), gl.faceID.reserve(all);
  gl.runOriginalID = {body.bodyId}, gl.runIndex = {0};
  for (size_t t = 0; t < all; ++t) {
    if (t == F && !body.closed) gl.runIndex.push_back(gl.triVerts.size()), gl.runOriginalID.push_back(body.lidId);
    if (pieceAt[t] < 0 || body.pieces[size_t(pieceAt[t])].aside) continue;
    for (const uint32_t v : faceAt(t)) gl.triVerts.push_back(v);
    gl.faceID.push_back(t);
  }
  gl.runIndex.push_back(gl.triVerts.size());
  body.solid = Manifold(gl);
  if (body.solid.Status() != Manifold::Error::NoError) return no(std::string("The body could not be made solid (") + manifold::ToString(body.solid.Status()) + "). Use Repair \xE2\x80\xBA Rebuild first.");
  // Triangles that lie on each other back to back are gone from the solid: remembered, so they come back.
  if (body.solid.NumTri() < gl.faceID.size()) {
    std::vector<uint8_t> there(all, 0);
    for (const uint64_t t : body.solid.GetMeshGL64().faceID) there[size_t(t)] = 1;
    for (size_t t = 0; t < F; ++t)
      if (!there[t] && pieceAt[t] >= 0 && !body.pieces[size_t(pieceAt[t])].aside) body.folded.push_back(uint32_t(t));
  }
  if (body.solid.IsEmpty() || !(body.solid.Volume() > 0)) return no("The body has no inside: its surfaces cancel each other out. Use Repair \xE2\x80\xBA Rebuild first.");
  return body;
}

// ------------------------------------------------------------ the lids off again

namespace {

// The hairlines a cut leaves, cleared: a new corner within `reach` of its neighbour goes to
// it, and a triangle with no height gives its long side to the next one. Only triangles the
// cut made or cut through are touched (own < 0 or part), and no corner the body had moves.
int clearHairlines(std::vector<vec3>& at, std::vector<Tri>& tri, const std::vector<uint8_t>& part, const std::vector<uint8_t>& fresh, std::vector<uint8_t>& gone, double reach) {
  std::vector<uint8_t> near(at.size(), 0);
  for (size_t t = 0; t < tri.size(); ++t)
    if (part[t])
      for (const uint32_t v : tri[t]) near[v] = 1;
  std::unordered_map<uint32_t, std::vector<uint32_t>> round;
  for (uint32_t t = 0; t < tri.size(); ++t)
    for (const uint32_t v : tri[t])
      if (near[v]) round[v].push_back(t);
  const auto has = [&](uint32_t t, uint32_t v) { return tri[t][0] == v || tri[t][1] == v || tri[t][2] == v; };
  const auto alive = [&](uint32_t v) {
    std::vector<uint32_t>& r = round[v];
    r.erase(std::remove_if(r.begin(), r.end(), [&](uint32_t t) { return gone[t] || !has(t, v); }), r.end());
    return r;
  };
  const auto neighbours = [&](const std::vector<uint32_t>& r, uint32_t v) {
    std::vector<uint32_t> n;
    for (const uint32_t t : r)
      for (const uint32_t w : tri[t])
        if (w != v) n.push_back(w);
    std::sort(n.begin(), n.end());
    return n;  // (each inner neighbour twice, one on an open edge once)
  };
  const auto openAt = [](const std::vector<uint32_t>& n) {
    for (size_t i = 0; i < n.size();) {
      size_t j = i;
      while (j < n.size() && n[j] == n[i]) ++j;
      if ((j - i) % 2) return true;
      i = j;
    }
    return false;
  };
  int done = 0;
  for (int pass = 0; pass < 4; ++pass) {
    int now = 0;
    for (uint32_t t = 0; t < tri.size(); ++t) {
      if (gone[t] || !part[t]) continue;
      for (size_t k = 0; k < 3 && !gone[t]; ++k) {
        uint32_t u = tri[t][k], v = tri[t][(k + 1) % 3];
        if (lengthOf(at[u] - at[v]) >= reach) continue;
        if (!fresh[u]) std::swap(u, v);
        if (!fresh[u]) continue;
        const std::vector<uint32_t> ru = alive(u), rv = alive(v);
        std::vector<uint32_t> nu = neighbours(ru, u), nv = neighbours(rv, v);
        const size_t both = size_t(std::count(nu.begin(), nu.end(), v));
        if (openAt(nu) && (both != 1 || !openAt(nv))) {
          if (!openAt(nv) || !fresh[v]) continue;
        }
        if (openAt(nu) && both != 1) continue;  // (both on a rim, the edge between them not: joined they would pinch it)
        nu.erase(std::unique(nu.begin(), nu.end()), nu.end()), nv.erase(std::unique(nv.begin(), nv.end()), nv.end());
        std::vector<uint32_t> shared;
        std::set_intersection(nu.begin(), nu.end(), nv.begin(), nv.end(), std::back_inserter(shared));
        if (shared.size() != both || both > 2) continue;
        bool folds = false;
        for (const uint32_t r : ru) {
          if (has(r, v)) continue;
          Tri q = tri[r];
          const vec3 n0 = normalOf(at, q);
          for (uint32_t& w : q)
            if (w == u) w = v;
          const vec3 n1 = normalOf(at, q);
          if (dotOf(n0, n1) <= 0 && lengthOf(n0) > reach * reach) folds = true;
        }
        if (folds) continue;
        for (const uint32_t r : ru) {
          if (has(r, v)) gone[r] = 1;
          else {
            for (uint32_t& w : tri[r])
              if (w == u) w = v;
            round[v].push_back(r);
          }
        }
        ++now;
      }
    }
    for (uint32_t t = 0; t < tri.size(); ++t) {
      if (gone[t] || !part[t]) continue;
      const vec3 n = normalOf(at, tri[t]);
      size_t k = 0;
      double most = 0;
      for (size_t i = 0; i < 3; ++i) {
        const double l = lengthOf(at[tri[t][(i + 1) % 3]] - at[tri[t][i]]);
        if (l > most) most = l, k = i;
      }
      if (!(most > 0) || lengthOf(n) / most > 1e-5) continue;
      const uint32_t a = tri[t][k], b = tri[t][(k + 1) % 3], c = tri[t][(k + 2) % 3];
      uint32_t o = uint32_t(tri.size());
      int beside = 0;
      for (const uint32_t r : alive(a))
        if (r != t && has(r, b)) o = r, ++beside;
      if (beside != 1 || !part[o]) continue;
      uint32_t d = a;
      for (const uint32_t w : tri[o])
        if (w != a && w != b) d = w;
      if (d == c) continue;
      const std::vector<uint32_t> nc = neighbours(alive(c), c);
      if (std::binary_search(nc.begin(), nc.end(), d)) continue;
      const Tri x{a, d, c}, y{d, b, c};
      const vec3 m = normalOf(at, tri[o]);
      if (dotOf(normalOf(at, x), m) <= 0 || dotOf(normalOf(at, y), m) <= 0) continue;
      tri[t] = x, tri[o] = y;
      round[c].push_back(o), round[d].push_back(t);
      ++now;
    }
    done += now;
    if (!now) break;
  }
  return done;
}

}  // namespace

Done finish(const Body& body, const Manifold& solid, const FinishOptions& options) { return finish(std::vector<const Body*>{&body}, solid, options); }

Done finish(const std::vector<const Body*>& bodies, const Manifold& solid, const FinishOptions& options) {
  Done done;
  stopPoint();
  const MeshGL64 g = solid.GetMeshGL64();
  stopPoint();
  const size_t T = g.NumTri(), N = g.NumVert();
  // Whose each triangle is: body k (>= 0), its lid (-1), an airy tool (-2), another tool (-3).
  std::vector<int32_t> whose(T, -3);
  std::vector<uint32_t> tool(T, 0), name(T, 0);
  for (size_t r = 0; r + 1 < g.runIndex.size() && r < g.runOriginalID.size(); ++r) {
    const uint32_t id = uint32_t(g.runOriginalID[r]);
    int32_t w = std::count(options.airy.begin(), options.airy.end(), id) ? -2 : -3;
    for (size_t b = 0; b < bodies.size(); ++b) {
      if (bodies[b]->bodyId && id == bodies[b]->bodyId) w = int32_t(b);
      if (bodies[b]->lidId && id == bodies[b]->lidId) w = -1;
    }
    if (w < -1 && g.runIndex[r + 1] > g.runIndex[r] && !std::count(done.met.begin(), done.met.end(), id)) done.met.push_back(id);
    const bool added = std::count(options.parts.begin(), options.parts.end(), id) > 0;
    for (size_t t = g.runIndex[r] / 3; t < g.runIndex[r + 1] / 3; ++t) whose[t] = w, tool[t] = added ? id : 0, name[t] = id;
  }
  const auto place = [&](uint64_t v) { return vec3(g.vertProperties[v * g.numProp], g.vertProperties[v * g.numProp + 1], g.vertProperties[v * g.numProp + 2]); };

  // What came out, piece by piece, with the lids still on.
  struct Lump {
    double volume = 0, was = 0;  // was: the largest piece of the body it is a part of
    size_t own = 0, turned = 0, lids = 0, made = 0;
    bool skin = false, drop = false;
    std::vector<uint32_t> parts;  // the added parts in it
    std::vector<uint32_t> by;     // the tools that left a face on it
    std::vector<std::pair<int32_t, int32_t>> of;  // the pieces it comes from: body, piece
    Box box;
  };
  Joined joined(N);
  for (size_t t = 0; t < T; ++t) joined.join(uint32_t(g.triVerts[t * 3]), uint32_t(g.triVerts[t * 3 + 1])), joined.join(uint32_t(g.triVerts[t * 3]), uint32_t(g.triVerts[t * 3 + 2]));
  std::vector<int32_t> lumpOf(N, -1);
  std::vector<Lump> lumps;
  const auto lumpAt = [&](size_t t) -> Lump& {
    const uint32_t r = joined.of(uint32_t(g.triVerts[t * 3]));
    if (lumpOf[r] < 0) lumpOf[r] = int32_t(lumps.size()), lumps.emplace_back();
    return lumps[size_t(lumpOf[r])];
  };
  // Which way each triangle goes back. A part of another body faces as the first body does around it:
  // with that one's own odd triangles kept only where the first body has such triangles as well.
  bool mixed = false;
  for (size_t f = 0; !bodies.empty() && f < bodies[0]->flipped.size(); ++f) mixed = mixed || (bodies[0]->pieceOf[f] >= 0 && (bodies[0]->flipped[f] != 0) != bodies[0]->turned);
  const auto turnedBack = [&](size_t b, size_t f) {
    const bool was = bodies[b]->flipped[f] != 0;
    return b == 0 ? was : mixed ? (was != bodies[b]->turned) != bodies[0]->turned : bodies[0]->turned;
  };
  bool onlySkin = !bodies.empty();
  for (const Body* b : bodies)
    for (const Piece& p : b->pieces) onlySkin = onlySkin && (p.aside || p.kind == Kind::Skin);
  for (size_t t = 0; t < T; ++t) {
    Lump& l = lumpAt(t);
    const vec3 a = place(g.triVerts[t * 3]), b = place(g.triVerts[t * 3 + 1]), c = place(g.triVerts[t * 3 + 2]);
    l.volume += dotOf(a, crossOf(b, c)) / 6;
    l.box.Union(a), l.box.Union(b), l.box.Union(c);
    if (whose[t] >= 0) {
      const Body& from = *bodies[size_t(whose[t])];
      const size_t f = size_t(g.faceID[t]);
      const Piece& p = from.pieces[size_t(from.pieceOf[f])];
      const std::pair<int32_t, int32_t> of{whose[t], from.pieceOf[f]};
      if (l.of.empty() || (l.of.back() != of && !std::count(l.of.begin(), l.of.end(), of))) l.of.push_back(of);
      ++l.own, l.turned += turnedBack(size_t(whose[t]), f), l.was = std::max(l.was, std::fabs(p.volume)), l.skin = l.skin || p.kind == Kind::Skin;
    } else if (whose[t] == -1) ++l.lids;
    else {
      ++l.made;
      if (tool[t] && !std::count(l.parts.begin(), l.parts.end(), tool[t])) l.parts.push_back(tool[t]);
      if (l.by.empty() || (l.by.back() != name[t] && !std::count(l.by.begin(), l.by.end(), name[t]))) l.by.push_back(name[t]);
    }
  }
  for (Lump& l : lumps) {
    // A lump of the air a lid shut in, cut free by the tools.
    if (!l.own && l.lids) l.drop = true;
    // A bit the cut left loose. (The body's own small pieces were small before.)
    if (l.own && l.made && std::fabs(l.volume) < options.crumb && l.was >= options.crumb) l.drop = true, ++done.crumbs;
    if (!l.own && !l.lids && l.volume >= 0 && l.volume < 1e-4) l.drop = true;
    if (!l.own && !l.lids && !l.drop)
      for (const uint32_t id : l.parts) {
        if (!std::count(done.apart.begin(), done.apart.end(), id)) done.apart.push_back(id);
        l.drop = l.drop || std::count(options.bound.begin(), options.bound.end(), id) > 0;
      }
  }

  // What was one piece and is more now: all but the largest hang loose, unless another part of the body runs through them.
  {
    std::map<std::pair<int32_t, int32_t>, std::vector<size_t>> now;
    for (size_t i = 0; i < lumps.size(); ++i)
      if (!lumps[i].drop && lumps[i].volume > 0)
        for (const auto& of : lumps[i].of)
          if (bodies[size_t(of.first)]->pieces[size_t(of.second)].volume > 0) now[of].push_back(i);
    std::vector<uint8_t> held(lumps.size(), 0), free(lumps.size(), 0);
    for (const auto& n : now) {
      held[*std::max_element(n.second.begin(), n.second.end(), [&](size_t a, size_t b) { return lumps[a].volume < lumps[b].volume; })] = 1;
      if (n.second.size() > 1)
        for (const size_t i : n.second) free[i] = 1;
    }
    std::vector<Manifold> parts;
    for (size_t i = 0; i < lumps.size(); ++i) {
      if (!free[i] || held[i] || !lumps[i].made) continue;
      bool through = false;
      if (now.size() > 1) {
        if (parts.empty()) parts = solid.Decompose();
        const auto same = [&](const Manifold& m) {
          const Box b = m.BoundingBox();
          return lengthOf(b.min - lumps[i].box.min) + lengthOf(b.max - lumps[i].box.max) < 1e-9 && std::fabs(m.Volume() - lumps[i].volume) < 1e-6;
        };
        const auto me = std::find_if(parts.begin(), parts.end(), same);
        for (auto p = parts.begin(); me != parts.end() && p != parts.end() && !through; ++p) through = p != me && p->Volume() > 0 && p->BoundingBox().DoesOverlap(lumps[i].box) && (*p ^ *me).Volume() > 1e-6;
      }
      if (!through) done.bits.push_back({lumps[i].box, lumps[i].volume, lumps[i].by});
    }
  }

  // The triangles that stay, in the body's own order, its own corners by their own numbers.
  struct Out {
    size_t key;   // the place in the order
    uint32_t t;
    uint8_t whole = 0;  // the body's own triangle as it was: 1 + the corner it starts at
    bool back = false;  // to be turned back
  };
  std::vector<Out> order;
  size_t base = 0;
  std::vector<size_t> start;
  for (const Body* b : bodies) start.push_back(base), base += b->mesh ? b->mesh->faceCount() : 0;
  for (size_t t = 0; t < T; ++t) {
    const Lump& l = lumpAt(t);
    if (l.drop || whose[t] == -1) continue;
    if (whose[t] < 0 && (options.openCut || (whose[t] == -2 && (l.skin || (!l.own && onlySkin))))) continue;
    order.push_back({whose[t] >= 0 ? start[size_t(whose[t])] + size_t(g.faceID[t]) : base + t, uint32_t(t)});
  }
  // Flat sheets were never in the solid: they go back where they were. So do triangles without
  // size, or lying on each other, but only where no cut came near.
  constexpr uint32_t kSheet = std::numeric_limits<uint32_t>::max(), kNothing = kSheet - 1;
  if (!bodies.empty()) {
    const Body& b = *bodies[0];
    for (size_t f = 0; f < b.pieceOf.size(); ++f)
      if (b.pieceOf[f] < 0) order.push_back({f, kNothing});
      else if (b.pieces[size_t(b.pieceOf[f])].aside) order.push_back({f, kSheet});
    for (const uint32_t f : b.folded) order.push_back({f, kNothing});
  }
  const auto byKey = [](const Out& a, const Out& b) { return a.key != b.key ? a.key < b.key : a.t < b.t; };
  tbb::parallel_sort(order.begin(), order.end(), byKey);

  const Mesh none;
  const Mesh& first = !bodies.empty() && bodies[0]->mesh ? *bodies[0]->mesh : none;
  const size_t V = first.vertexCount();
  std::vector<int64_t> numberOf(N, -1);  // a corner of the solid -> its number in the mesh
  std::vector<std::pair<uint32_t, uint32_t>> one;  // two of the body's corners that lie in one place, and are one in the solid
  tbb::parallel_for(size_t(0), order.size(), [&](size_t i) {
    const uint32_t t = order[i].t;
    if (t >= kNothing || whose[t] < 0) return;
    const Body& from = *bodies[size_t(whose[t])];
    const size_t f = size_t(g.faceID[t]);
    order[i].back = turnedBack(size_t(whose[t]), f);
    const uint32_t* q = &from.mesh->idx[f * 3];
    Tri s{q[0], q[1], q[2]};
    if (from.flipped[f]) std::swap(s[1], s[2]);
    const auto same = [&](size_t k, uint32_t v) {
      const vec3 p = place(g.triVerts[t * 3 + k]);
      return p.x == from.mesh->pos[size_t(v) * 3] && p.y == from.mesh->pos[size_t(v) * 3 + 1] && p.z == from.mesh->pos[size_t(v) * 3 + 2];
    };
    for (size_t k = 0; k < 3; ++k)
      if (same(0, s[k]) && same(1, s[(k + 1) % 3]) && same(2, s[(k + 2) % 3])) order[i].whole = uint8_t(k + 1);
  });
  stopPoint();
  for (int pass = 0; pass < 2; ++pass)  // first from the triangles left whole, then from those cut through
    for (size_t i = 0; i < order.size(); ++i) {
      const uint32_t t = order[i].t;
      if (t >= kNothing || whose[t] != 0 || (order[i].whole != 0) != (pass == 0)) continue;
      const size_t f = size_t(g.faceID[t]);
      const uint32_t* q = &first.idx[f * 3];
      if (pass == 0) {
        Tri s{q[0], q[1], q[2]};
        if (bodies[0]->flipped[f]) std::swap(s[1], s[2]);
        for (size_t k = 0; k < 3; ++k) {
          int64_t& number = numberOf[g.triVerts[t * 3 + k]];
          const uint32_t own = s[(k + order[i].whole - 1u) % 3];
          if (number < 0) number = own;
          else if (number != own) one.emplace_back(uint32_t(number), own);
        }
        continue;
      }
      for (size_t k = 0; k < 3; ++k) {
        const uint64_t v = g.triVerts[t * 3 + k];
        if (numberOf[v] >= 0) continue;
        const vec3 p = place(v);
        for (size_t c = 0; c < 3; ++c)
          if (p.x == first.pos[size_t(q[c]) * 3] && p.y == first.pos[size_t(q[c]) * 3 + 1] && p.z == first.pos[size_t(q[c]) * 3 + 2]) numberOf[v] = q[c];
      }
    }
  // Where the body has triangles without height, an exact cut can divide the surface round them another
  // way, far from the cut too. Such a patch gets its own triangles back when the two have the very same edge.
  if (!bodies.empty() && T) {
    const Body& b = *bodies[0];
    std::vector<uint8_t> state(b.pieceOf.size(), 0);  // of the body's triangles: 1 there as it was, or not to be touched
    for (size_t f = 0; f < state.size(); ++f) state[f] = b.pieceOf[f] < 0 || b.pieces[size_t(b.pieceOf[f])].aside;
    for (const uint32_t f : b.folded) state[f] = 1;
    std::vector<uint32_t> other;  // places in the order: a part of the body with the body's own corners only, but another triangle
    for (size_t t = 0; t < T; ++t)
      if (whose[t] == 0 && lumpAt(t).drop) state[size_t(g.faceID[t])] = 1;
    for (size_t i = 0; i < order.size(); ++i) {
      const uint32_t t = order[i].t;
      if (t >= kNothing || whose[t] != 0) continue;
      const bool old = numberOf[g.triVerts[t * 3]] >= 0 && numberOf[g.triVerts[t * 3 + 1]] >= 0 && numberOf[g.triVerts[t * 3 + 2]] >= 0;
      if (order[i].whole || !old) state[size_t(g.faceID[t])] = 1;
      else other.push_back(uint32_t(i));
    }
    if (!other.empty()) {
      struct Bit {
        Tri q;
        uint32_t of;
        bool own;
      };
      std::vector<Bit> bit;
      std::map<std::array<float, 3>, uint32_t> num;  // (by place: two of the body's corners can lie in one)
      const auto add = [&](std::array<uint32_t, 3> v, uint32_t of, bool own) {
        for (uint32_t& w : v) w = num.emplace(std::array<float, 3>{first.pos[size_t(w) * 3] + 0.0f, first.pos[size_t(w) * 3 + 1] + 0.0f, first.pos[size_t(w) * 3 + 2] + 0.0f}, uint32_t(num.size())).first->second;
        bit.push_back({v, of, own});
      };
      for (const uint32_t i : other) {
        const uint32_t t = order[i].t;
        add({uint32_t(numberOf[g.triVerts[t * 3]]), uint32_t(numberOf[g.triVerts[t * 3 + 1]]), uint32_t(numberOf[g.triVerts[t * 3 + 2]])}, i, false);
      }
      for (size_t f = 0; f < state.size(); ++f)
        if (!state[f]) add({first.idx[f * 3], first.idx[f * 3 + (b.flipped[f] ? 2 : 1)], first.idx[f * 3 + (b.flipped[f] ? 1 : 2)]}, uint32_t(f), true);
      // Patches: what shares an edge. Each edge counted as often as it is there now, less how often it was.
      Joined patch(bit.size());
      std::map<std::pair<uint32_t, uint32_t>, std::pair<uint32_t, int>> edges;
      for (uint32_t i = 0; i < bit.size(); ++i)
        for (size_t k = 0; k < 3; ++k) {
          const uint32_t p = bit[i].q[k], q = bit[i].q[(k + 1) % 3];
          if (p == q) continue;
          const auto put = edges.emplace(std::minmax(p, q), std::make_pair(i, 0));
          patch.join(put.first->second.first, i);
          put.first->second.second += (p < q ? 1 : -1) * (bit[i].own ? -1 : 1);
        }
      std::vector<uint8_t> bad(bit.size(), 0);
      std::vector<int> now(bit.size(), 0);
      for (const auto& e : edges)
        if (e.second.second) bad[patch.of(e.second.first)] = 1;
      for (uint32_t i = 0; i < bit.size(); ++i) now[patch.of(i)] += !bit[i].own;
      std::vector<Out> put;
      for (uint32_t i = 0; i < bit.size(); ++i) {
        const uint32_t p = patch.of(i);
        if (bad[p] || !now[p]) continue;
        if (bit[i].own) put.push_back({bit[i].of, kSheet});
        else order[bit[i].of].key = std::numeric_limits<size_t>::max();
      }
      order.erase(std::remove_if(order.begin(), order.end(), [](const Out& o) { return o.key == std::numeric_limits<size_t>::max(); }), order.end());
      order.insert(order.end(), put.begin(), put.end());
      std::sort(order.begin(), order.end(), byKey);
    }
  }
  std::vector<vec3> at(V);
  for (size_t v = 0; v < V; ++v) at[v] = vec3(first.pos[v * 3], first.pos[v * 3 + 1], first.pos[v * 3 + 2]);
  std::vector<uint8_t> fresh(V, 0), part, gone;
  stopPoint();
  std::vector<uint32_t> nothing;
  std::vector<Tri> tri;
  tri.reserve(order.size()), done.from.reserve(order.size());
  for (size_t i = 0; i < order.size(); ++i) {
    const uint32_t t = order[i].t;
    if (t >= kNothing || (order[i].whole && whose[t] == 0)) {
      if (t == kNothing) nothing.push_back(uint32_t(tri.size()));
      const size_t f = t >= kNothing ? order[i].key : size_t(g.faceID[t]);
      tri.push_back({first.idx[f * 3], first.idx[f * 3 + 1], first.idx[f * 3 + 2]});
      part.push_back(0), done.from.push_back(int32_t(f)), ++done.untouched;
      continue;
    }
    Tri q;
    for (size_t k = 0; k < 3; ++k) {
      const uint64_t v = g.triVerts[t * 3 + k];
      if (numberOf[v] < 0) {
        const vec3 p = place(v);
        numberOf[v] = int64_t(at.size());
        at.push_back(vec3(float(p.x), float(p.y), float(p.z)));
        fresh.push_back(whose[t] <= 0 || !order[i].whole);
      }
      q[k] = uint32_t(numberOf[v]);
    }
    // (where two surfaces share an edge the solid holds it twice, with triangles without size between)
    if (q[0] == q[1] || q[1] == q[2] || q[2] == q[0]) continue;
    const Lump& l = lumpAt(t);
    const bool back = whose[t] >= 0 ? order[i].back : l.own ? 2 * l.turned > l.own : bodies[0]->turned;
    if (back) std::swap(q[1], q[2]);
    tri.push_back(q);
    part.push_back(!order[i].whole);
    done.from.push_back(whose[t] == 0 ? int32_t(g.faceID[t]) : -1);
  }
  gone.assign(tri.size(), 0);
  if (!nothing.empty()) {
    std::vector<uint8_t> state(at.size(), 0);  // of a corner: 1 a whole triangle has it, 2 a cut one
    for (const uint32_t t : nothing) gone[t] = 1;
    for (size_t t = 0; t < tri.size(); ++t)
      if (!gone[t])
        for (const uint32_t v : tri[t]) state[v] = std::max(state[v], uint8_t(part[t] ? 2 : 1));
    for (const uint32_t t : nothing) {
      // (a corner that no other triangle has is no trouble, as long as one of the three is held)
      const uint8_t a = state[tri[t][0]], b = state[tri[t][1]], c = state[tri[t][2]];
      if (std::max({a, b, c}) == 1) gone[t] = 0;
      else --done.untouched;
    }
  }
  // A triangle whose corners fell together is gone from the solid, and its two sides are one edge there. In
  // the mesh the triangles beside it still hold two corners in that place: where that leaves a gap, they get one.
  if (!one.empty()) {
    Joined same(at.size());
    std::vector<uint8_t> near(at.size(), 0);
    for (const auto& [a, b] : one) same.join(a, b), near[a] = near[b] = 1;
    std::map<std::pair<uint32_t, uint32_t>, int> edges;
    for (size_t t = 0; t < tri.size(); ++t)
      for (size_t k = 0; k < 3 && !gone[t]; ++k)
        if (const uint32_t p = tri[t][k], q = tri[t][(k + 1) % 3]; near[p] || near[q]) edges[std::minmax(p, q)] += p < q ? 1 : -1;
    std::vector<uint8_t> gap(at.size(), 0);
    for (const auto& e : edges)
      if (e.second)
        for (const uint32_t v : {e.first.first, e.first.second})
          if (near[v]) gap[same.of(v)] = 1;
    for (size_t t = 0; t < tri.size(); ++t) {
      if (gone[t]) continue;
      for (uint32_t& v : tri[t])
        if (near[v] && gap[same.of(v)]) v = same.of(v);
      gone[t] = tri[t][0] == tri[t][1] || tri[t][1] == tri[t][2] || tri[t][2] == tri[t][0];
    }
  }
  if (options.clean > 0 && std::count(part.begin(), part.end(), uint8_t(1))) done.cleaned = clearHairlines(at, tri, part, fresh, gone, options.clean);

  stopPoint();
  // Corners nobody uses any more go; the others keep their order.
  std::vector<uint8_t> used(at.size(), 0);
  for (size_t t = 0; t < tri.size(); ++t)
    if (!gone[t])
      for (const uint32_t v : tri[t]) used[v] = 1;
  std::vector<uint32_t> to(at.size(), 0);
  uint32_t count = 0;
  done.mesh.pos.reserve(at.size() * 3);
  for (size_t v = 0; v < at.size(); ++v) {
    if (!used[v]) continue;
    to[v] = count++;
    done.mesh.pos.insert(done.mesh.pos.end(), {float(at[v].x), float(at[v].y), float(at[v].z)});
  }
  std::vector<int32_t> from;
  from.reserve(tri.size()), done.mesh.idx.reserve(tri.size() * 3);
  for (size_t t = 0; t < tri.size(); ++t) {
    if (gone[t]) continue;
    for (const uint32_t v : tri[t]) done.mesh.idx.push_back(to[v]);
    from.push_back(done.from[t]);
  }
  done.from = std::move(from);
  for (const Body* b : bodies) done.notes.insert(done.notes.end(), b->notes.begin(), b->notes.end());
  return done;
}

static bool partOrJoinOnce(Mesh& m, std::vector<int32_t>& from) {
  const size_t V = m.vertexCount(), F = m.faceCount();
  std::vector<uint8_t> used(V, 0), gone(F, 0);
  for (const uint32_t v : m.idx) used[v] = 1;
  // The places with more than one corner.
  std::vector<uint32_t> by;
  for (uint32_t v = 0; v < V; ++v)
    if (used[v]) by.push_back(v);
  const auto place = [&](uint32_t v) { return std::array<float, 3>{m.pos[size_t(v) * 3] + 0.0f, m.pos[size_t(v) * 3 + 1] + 0.0f, m.pos[size_t(v) * 3 + 2] + 0.0f}; };
  tbb::parallel_sort(by.begin(), by.end(), [&](uint32_t a, uint32_t b) { const auto p = place(a), q = place(b); return p != q ? p < q : a < b; });
  std::vector<uint32_t> at(V, 0);  // which such place a corner is in, from 1
  uint32_t places = 0;
  for (size_t i = 0, j = 0; i < by.size(); i = j) {
    for (j = i + 1; j < by.size() && place(by[j]) == place(by[i]);) ++j;
    if (j - i < 2) continue;
    ++places;
    for (size_t k = i; k < j; ++k) at[by[k]] = places;
  }
  if (!places) return false;
  std::unordered_map<uint32_t, std::vector<uint32_t>> round;  // the triangles round such a corner
  for (uint32_t t = 0; t < F; ++t)
    for (size_t k = 0; k < 3; ++k)
      if (at[m.idx[size_t(t) * 3 + k]]) round[m.idx[size_t(t) * 3 + k]].push_back(t);
  const auto corners = [&](uint32_t t) { return Tri{m.idx[size_t(t) * 3], m.idx[size_t(t) * 3 + 1], m.idx[size_t(t) * 3 + 2]}; };
  const auto first = [](Tri t) {  // (from its lowest corner on: the same triangle is the same three numbers)
    std::rotate(t.begin(), std::min_element(t.begin(), t.end()), t.end());
    return t;
  };
  // u goes to v, when the surface round it stays one surface.
  const auto join = [&](uint32_t u, uint32_t v) {
    std::map<Tri, std::vector<uint32_t>> now;
    std::vector<uint32_t> all, out;
    for (const uint32_t c : {u, v})
      for (const uint32_t t : round[c])
        if (!gone[t]) all.push_back(t);
    std::sort(all.begin(), all.end()), all.erase(std::unique(all.begin(), all.end()), all.end());
    for (const uint32_t t : all) {
      Tri q = corners(t);
      for (uint32_t& w : q)
        if (w == u) w = v;
      if (q[0] == q[1] || q[1] == q[2] || q[2] == q[0]) {
        out.push_back(t);
        continue;
      }
      // (two that lie back to back now are nothing)
      const auto back = now.find(first({q[0], q[2], q[1]}));
      if (back != now.end() && !back->second.empty()) out.push_back(t), out.push_back(back->second.back()), back->second.pop_back();
      else now[first(q)].push_back(t);
    }
    std::map<std::pair<uint32_t, uint32_t>, int> edges;
    for (const auto& f : now)
      for (size_t n = 0; n < f.second.size(); ++n)
        for (size_t k = 0; k < 3; ++k) ++edges[{f.first[k], f.first[(k + 1) % 3]}];
    for (const auto& e : edges)
      if (e.second > 1) return false;
    for (const uint32_t t : out) gone[t] = 1;
    for (const uint32_t t : all)
      if (!gone[t]) {
        for (size_t k = 0; k < 3; ++k)
          if (m.idx[size_t(t) * 3 + k] == u) m.idx[size_t(t) * 3 + k] = v;
        round[v].push_back(t);
      }
    round[u].clear();
    std::vector<uint32_t>& r = round[v];
    std::sort(r.begin(), r.end()), r.erase(std::unique(r.begin(), r.end()), r.end());
    return true;
  };
  for (bool any = true; any;) {
    any = false;
    for (uint32_t t = 0; t < F; ++t)
      for (size_t k = 0; k < 3 && !gone[t]; ++k) {
        const uint32_t u = m.idx[size_t(t) * 3 + k], v = m.idx[size_t(t) * 3 + (k + 1) % 3];
        if (at[u] && at[u] == at[v]) any = join(u, v) || join(v, u) || any;
      }
  }
  // Those that are left stand apart: each goes in by a hair, away from the way it faces.
  std::fill(used.begin(), used.end(), uint8_t(0));
  for (uint32_t t = 0; t < F; ++t)
    for (size_t k = 0; k < 3 && !gone[t]; ++k) used[m.idx[size_t(t) * 3 + k]] = 1;
  std::vector<uint32_t> many(places + 1, 0);
  for (uint32_t v = 0; v < V; ++v)
    if (at[v] && used[v]) ++many[at[v]];
  const auto corner = [&](uint32_t v) { return vec3(m.pos[size_t(v) * 3], m.pos[size_t(v) * 3 + 1], m.pos[size_t(v) * 3 + 2]); };
  size_t left = 0;
  for (const uint32_t v : by) {
    if (!at[v] || !used[v] || many[at[v]] < 2) continue;
    ++left;
    vec3 n(0, 0, 0);
    for (const uint32_t t : round[v])
      if (!gone[t]) {
        const Tri f = corners(t);
        n += unitOf(crossOf(corner(f[1]) - corner(f[0]), corner(f[2]) - corner(f[0])));
      }
    n = unitOf(n);
    const vec3 to = corner(v) - (lengthOf(n) > 0.5 ? n : vec3(0, 0, double(many[at[v]]))) * 5e-5;
    m.pos[size_t(v) * 3] = float(to.x), m.pos[size_t(v) * 3 + 1] = float(to.y), m.pos[size_t(v) * 3 + 2] = float(to.z);
    --many[at[v]];  // (the last one stays)
  }
  if (std::getenv("ANVIL_DEBUG")) std::fprintf(stderr, "[places] %u with two corners, %zu triangles gone, %zu corners left there\n", places, size_t(std::count(gone.begin(), gone.end(), 1)), left);
  std::vector<uint32_t> idx, to(V, 0);
  std::vector<int32_t> was;
  std::vector<float> pos;
  for (uint32_t v = 0, n = 0; v < V; ++v)
    if (used[v]) to[v] = n++, pos.insert(pos.end(), {m.pos[size_t(v) * 3], m.pos[size_t(v) * 3 + 1], m.pos[size_t(v) * 3 + 2]});
  for (uint32_t t = 0; t < F; ++t)
    if (!gone[t]) {
      for (const uint32_t v : corners(t)) idx.push_back(to[v]);
      was.push_back(from[t]);
    }
  m.pos = std::move(pos), m.idx = std::move(idx), from = std::move(was);
  return left > 0;
}
void partOrJoin(Mesh& m, std::vector<int32_t>& from) {
  for (int k = 0; k < 4 && partOrJoinOnce(m, from); ++k) {}  // (put apart, one can come to lie on another)
}

// ------------------------------------------------------------ the exact change

Done applyChange(const Body& body, const Change& change, const Tape& tape) {
  if (!body.ok()) {
    Done d;
    if (body.mesh) d.mesh = *body.mesh;
    d.from.resize(d.mesh.faceCount());
    std::iota(d.from.begin(), d.from.end(), 0);
    d.untouched = d.mesh.faceCount();
    d.notes.push_back(body.why);
    return d;
  }
  FinishOptions how;
  how.openCut = change.openCut;
  std::vector<std::string> missed, looseNames;
  std::vector<Box> reach;
  for (const auto* list : {&change.adds, &change.pockets, &change.through, &change.last})
    for (const Named& n : *list)
      if (!n.solid.IsEmpty()) reach.push_back(n.solid.BoundingBox());
  const Manifold taped = tape.empty() || reach.empty() ? Manifold() : tapeSolid(tape, reach);
  struct Tool {
    Manifold solid;
    std::string name;
    uint32_t id;
    bool trimmed;
  };
  const auto ready = [&](const std::vector<Named>& list, bool airy) {
    std::vector<Tool> out;
    for (const Named& n : list) {
      stopPoint();
      Manifold m = n.solid;
      if (m.Status() != Manifold::Error::NoError) {
        missed.push_back(n.name);
        continue;
      }
      if (change.tidy > 0) m = m.Simplify(change.tidy);
      bool trimmed = false;
      if (!taped.IsEmpty() && !m.IsEmpty() && m.BoundingBox().DoesOverlap(taped.BoundingBox())) {
        const double v0 = m.Volume();
        m = m - (n.free.IsEmpty() ? taped : taped - n.free);
        trimmed = m.Volume() < v0 - 1e-9;
      }
      if (m.IsEmpty() || !(m.Volume() > 0)) {
        missed.push_back(n.name);
        continue;
      }
      m = m.AsOriginal();  // (one name for the whole tool)
      const uint32_t id = uint32_t(m.OriginalID());
      if (airy) how.airy.push_back(id);
      out.push_back({m, n.name, id, trimmed});
    }
    return out;
  };
  const std::vector<Tool> adds = ready(change.adds, false), pockets = ready(change.pockets, false), through = ready(change.through, true), last = ready(change.last, true);
  Manifold now = body.solid;
  stopPoint();

  // What is added: joined on a wall. On a skin the lid's air would swallow it, so there it
  // stays a piece of its own.
  std::vector<Manifold> join, apart;
  // (asked at its own corners, not in the middle of it: a layer behind lines all over a car has the driver there)
  const auto onSkin = [&](const Tool& t) {
    if (!body.anySkin()) return false;
    const MeshGL64 g = t.solid.GetMeshGL64();
    const size_t n = g.NumVert(), some = std::min<size_t>(n, 15);
    size_t skin = 0;
    for (size_t k = 0; k < some; ++k) {
      const size_t v = (n * k / some) * g.numProp;
      skin += body.kindAt(vec3(g.vertProperties[v], g.vertProperties[v + 1], g.vertProperties[v + 2])) == Kind::Skin;
    }
    return 2 * skin > some;
  };
  for (const Tool& t : adds) {
    if (onSkin(t)) {
      apart.push_back(t.solid), looseNames.push_back(t.name);
      continue;
    }
    join.push_back(t.solid), how.parts.push_back(t.id);
    if (t.trimmed) how.bound.push_back(t.id);  // (what would have held it may be under the tape)
  }
  const auto addAll = [&] {
    if (join.empty()) return;
    std::vector<Manifold> all{now};
    all.insert(all.end(), join.begin(), join.end());
    now = Manifold::BatchBoolean(all, OpType::Add);
  };
  const auto cutAll = [&](const std::vector<const std::vector<Tool>*>& lists, bool besides) {
    std::vector<Manifold> all{now};
    for (const auto* list : lists)
      for (const Tool& t : *list) all.push_back(t.solid);
    if (all.size() > 1) now = Manifold::BatchBoolean(all, OpType::Subtract);
    // (the parts beside a skin are cut too, by themselves)
    if (besides && all.size() > 1)
      for (Manifold& a : apart) {
        all[0] = a, a = Manifold::BatchBoolean(all, OpType::Subtract);
    }
  };
  if (change.cutsFirst) cutAll({&pockets, &through}, false), addAll();
  else addAll(), stopPoint(), cutAll({&pockets, &through}, true);
  stopPoint();
  if (!last.empty()) cutAll({&last}, true);
  if (now.Status() != Manifold::Error::NoError) {
    Body bad;
    bad.mesh = body.mesh, bad.why = std::string("The cut could not be made (") + manifold::ToString(now.Status()) + "). The body is as it was.";
    return applyChange(bad, Change());
  }
  Done d = finish(body, now, how);
  for (const Manifold& a : apart) {
    const MeshGL64 g = a.GetMeshGL64();
    const uint32_t base = uint32_t(d.mesh.vertexCount());
    for (size_t v = 0; v < g.NumVert(); ++v)
      for (size_t k = 0; k < 3; ++k) d.mesh.pos.push_back(float(g.vertProperties[v * g.numProp + k]));
    for (size_t t = 0; t < g.NumTri(); ++t)
      for (const size_t k : {size_t(0), size_t(body.turned ? 2 : 1), size_t(body.turned ? 1 : 2)}) d.mesh.idx.push_back(base + uint32_t(g.triVerts[t * 3 + k]));
    d.from.insert(d.from.end(), g.NumTri(), -1);
  }
  // A tool that left no face met nothing, unless it took a whole piece away.
  for (const auto* list : {&pockets, &through, &last})
    for (const Tool& t : *list)
      if (!std::count(d.met.begin(), d.met.end(), t.id) && !(t.solid.BoundingBox().DoesOverlap(body.solid.BoundingBox()) && (body.solid ^ t.solid).Volume() > 1e-9)) missed.push_back(t.name);
  for (const Tool& t : adds)
    if (std::count(d.apart.begin(), d.apart.end(), t.id)) (t.trimmed ? missed : looseNames).push_back(t.name);
  // Pieces of the wall that hung on to it before.
  std::map<std::pair<std::string, bool>, int> bits;  // where, and whether tape kept it
  for (const Bit& b : d.bits) {
    std::string where;
    for (const auto* list : {&last, &through, &pockets, &adds})
      for (const Tool& t : *list)
        if (where.empty() && std::count(b.by.begin(), b.by.end(), t.id)) where = t.name;
    bool kept = false;
    for (const TapeSpot& s : tape) {
      const auto to = [&](int k) { return std::max({b.box.min[k] - s.at[size_t(k)], 0.0, s.at[size_t(k)] - b.box.max[k]}); };
      kept = kept || std::hypot(to(0), to(1), to(2)) < s.r;
    }
    ++bits[{where, kept}];
  }
  for (const auto& b : bits)
    d.notes.push_back((b.second == 1 ? std::string("A piece of the wall hangs loose now") : std::to_string(b.second) + " pieces of the wall hang loose now") + (b.first.first.empty() ? "" : " at " + b.first.first) + (b.first.second ? ": the tape kept it there." : "."));
  d.missed = std::move(missed), d.loose = std::move(looseNames);
  return d;
}

// Solids side by side as one, every name and number kept. (Added up, parts that run through each
// other would be made one, and lose the surfaces inside.)
static Manifold together(const std::vector<Manifold>& parts) {
  MeshGL64 all;
  all.numProp = 3;
  for (const Manifold& m : parts) {
    const MeshGL64 g = m.GetMeshGL64();
    const size_t base = all.vertProperties.size() / 3, from = all.triVerts.size();
    for (size_t v = 0; v < g.NumVert(); ++v)
      for (size_t k = 0; k < 3; ++k) all.vertProperties.push_back(g.vertProperties[v * g.numProp + k]);
    for (const auto v : g.triVerts) all.triVerts.push_back(v + base);
    all.faceID.insert(all.faceID.end(), g.faceID.begin(), g.faceID.end());
    for (size_t r = 0; r + 1 < g.runIndex.size() && r < g.runOriginalID.size(); ++r) all.runIndex.push_back(from + g.runIndex[r]), all.runOriginalID.push_back(g.runOriginalID[r]);
  }
  all.runIndex.push_back(all.triVerts.size());
  return Manifold(all);
}

Halves divide(const Body& body, const Manifold& side, const Tape& tape, bool keepTaped) {
  Halves h;
  if (!body.ok()) return h;
  stopPoint();
  const Manifold cut = side.AsOriginal();
  h.cutId = uint32_t(cut.OriginalID());
  const Manifold taped = keepTaped ? tapeSolid(tape, {body.solid.BoundingBox()}) : Manifold();
  if (taped.IsEmpty()) {
    std::tie(h.in, h.rest) = body.solid.Split(cut);
    return h;
  }
  const Manifold wide = (cut + taped).AsOriginal();
  h.cutId = uint32_t(wide.OriginalID());
  std::tie(h.in, h.rest) = body.solid.Split(wide);
  // Taped wall that hangs on to nothing on this side goes with the rest.
  std::vector<Manifold> stay, go;
  for (const Manifold& p : h.in.Decompose()) {
    stopPoint();
    bool in = false;
    if (p.Volume() > 0) in = (p ^ cut).Volume() > 1e-6;
    else {  // (a hollow all inside: with what is round it)
      const MeshGL64 g = p.GetMeshGL64();
      std::vector<vec3> some;
      for (size_t v = 0; v < g.NumVert(); v += std::max<size_t>(1, g.NumVert() / 20)) some.push_back(vec3(g.vertProperties[v * g.numProp], g.vertProperties[v * g.numProp + 1], g.vertProperties[v * g.numProp + 2]));
      for (const int w : cut.WindingNumber(some)) in = in || w != 0;
    }
    h.scraps += !in && p.Volume() > 0;
    (in ? stay : go).push_back(p);
  }
  if (!go.empty()) {
    h.in = together(stay);
    if (!h.rest.IsEmpty()) go.push_back(h.rest);
    h.rest = together(go);
  }
  const Manifold out = h.in - cut;
  if (!out.IsEmpty() && out.Volume() > 1e-6) h.over = true, h.overAt = out.BoundingBox();
  return h;
}

}  // namespace work
}  // namespace anvil
