// Raise or sink, the part that works on the surface itself (the solid part is in adds.cpp).
//
//   tidyArea   picked triangles, made into an area with a clean outline. The picked triangles are spread
//              out over the surface as warmth would spread, and where it is half warm the outline
//              runs: the teeth of the triangles go, small gaps close. An outline that follows a
//              crease or a shut line stays on it, as no warmth goes across there; an outline that
//              is clean already (a few straight sides) stays as it is.
//   wayOut     which way, and how far for each mm asked, a place of an area goes: an even distance from
//              the large faces round it. Small things on a panel (a handle, a panel line) go along
//              with the panel, in one piece.
//   softMove   the body with a soft area ready to move: fine triangles where it bends, and how far
//              every corner goes. Nothing else of the body is touched.
//   behindMove what lies behind the outside goes along with it: the face at the edge of the wall in one
//              piece, and the inside as far as it must to leave the wall as thick as asked, measured
//              square to the new outside. No solids are joined for it, so nothing can tear.
//   settle     no two corners of a triangle in one place: the next cut would lose such a triangle.
#include <algorithm>
#include <array>
#include <cmath>
#include <cstddef>
#include <cstdint>
#include <functional>
#include <limits>
#include <map>
#include <memory>
#include <numeric>
#include <optional>
#include <set>
#include <unordered_map>
#include <unordered_set>
#include <utility>
#include <vector>

#include <tbb/blocked_range.h>
#include <tbb/parallel_for.h>
#include <tbb/parallel_sort.h>

#include "bvh.h"
#include "intersect.h"
#include "mesh.h"
#include "rays.h"
#include "stopjob.h"
#include "tape.h"
#include "tapesolid.h"

namespace anvil {
namespace raising {

using V3 = std::array<double, 3>;
/** Triangles in space, three corners each. */
using Soup = std::vector<V3>;
/** How far a place goes for each mm asked, as a direction with a length. */
using Way = std::function<V3(const V3&)>;
/** How thick the wall is, from a place just before it, this way. */
using Thick = std::function<double(const V3&, const V3&)>;
Way wayOut(const Soup& area, double by);

namespace {

constexpr double kFar = std::numeric_limits<double>::infinity(), kPi = 3.14159265358979323846;
constexpr uint32_t kNone = 0xffffffffu;
constexpr double kCrease = 20;  // degrees: an edge this sharp is a line of the car, which an outline may follow

double dot(const V3& a, const V3& b) { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; }
V3 cross(const V3& a, const V3& b) { return {a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]}; }
V3 plus(const V3& a, const V3& b, double k = 1) { return {a[0] + b[0] * k, a[1] + b[1] * k, a[2] + b[2] * k}; }
V3 times(const V3& a, double k) { return {a[0] * k, a[1] * k, a[2] * k}; }
double length(const V3& a) { return std::sqrt(dot(a, a)); }
V3 unit(const V3& a) {
  const double l = length(a);
  return l > 0 ? times(a, 1 / l) : V3{0, 0, 0};
}
V3 mid(const V3& a, const V3& b) { return times(plus(a, b), 0.5); }
double ease(double t) { return t = std::clamp(t, 0.0, 1.0), t * t * (3 - 2 * t); }
uint64_t edgeKey(uint32_t a, uint32_t b) { return a < b ? uint64_t(a) << 32 | b : uint64_t(b) << 32 | a; }

V3 cornerOf(const Mesh& m, uint32_t v) { return {m.pos[size_t(v) * 3], m.pos[size_t(v) * 3 + 1], m.pos[size_t(v) * 3 + 2]}; }
std::array<V3, 3> triangleOf(const Mesh& m, size_t f) { return {cornerOf(m, m.idx[f * 3]), cornerOf(m, m.idx[f * 3 + 1]), cornerOf(m, m.idx[f * 3 + 2])}; }
/** Square to a triangle, twice its size long. */
V3 facingOf(const std::array<V3, 3>& t) { return cross(plus(t[1], t[0], -1), plus(t[2], t[0], -1)); }

/** The side of a hairline step: many cars are put together of strips a hundredth of a mm apart. */
bool thin(const std::array<V3, 3>& t) {
  const double l = std::max({length(plus(t[1], t[0], -1)), length(plus(t[2], t[1], -1)), length(plus(t[0], t[2], -1))});
  return length(facingOf(t)) < 0.02 * l;
}

struct Union {
  std::vector<uint32_t> up;
  explicit Union(size_t n) : up(n) { std::iota(up.begin(), up.end(), 0u); }
  uint32_t root(uint32_t v) {
    while (up[v] != v) v = up[v] = up[up[v]];
    return v;
  }
  void join(uint32_t a, uint32_t b) {
    a = root(a), b = root(b);
    if (a != b) up[std::max(a, b)] = std::min(a, b);
  }
};

// ------------------------------------------------------------ places, found by where they are

struct Boxes {
  double cell = 1;
  std::array<int64_t, 3> at(const V3& p) const { return {int64_t(std::floor(p[0] / cell)), int64_t(std::floor(p[1] / cell)), int64_t(std::floor(p[2] / cell))}; }
  static uint64_t key(int64_t x, int64_t y, int64_t z) { return (uint64_t(x + 0x100000) & 0x1fffff) << 42 | (uint64_t(y + 0x100000) & 0x1fffff) << 21 | (uint64_t(z + 0x100000) & 0x1fffff); }
};

/** Points of a surface, each for a bit of it. */
struct Cloud {
  struct Dot {
    V3 p, n;
    double size;
  };
  std::vector<Dot> dots;
  Boxes box;
  std::unordered_map<uint64_t, std::pair<uint32_t, uint32_t>> where;

  /** Ready to be asked for what lies within `reach`. */
  void sort(double reach) {
    box.cell = reach;
    std::vector<std::pair<uint64_t, uint32_t>> order(dots.size());
    for (size_t i = 0; i < dots.size(); ++i) {
      const auto c = box.at(dots[i].p);
      order[i] = {Boxes::key(c[0], c[1], c[2]), uint32_t(i)};
    }
    tbb::parallel_sort(order.begin(), order.end());
    std::vector<Dot> now(dots.size());
    where.clear();
    for (size_t i = 0, j = 0; i < order.size(); i = j) {
      for (j = i; j < order.size() && order[j].first == order[i].first; ++j) now[j] = dots[order[j].second];
      where[order[i].first] = {uint32_t(i), uint32_t(j)};
    }
    dots.swap(now);
  }
  /** each(dot, distance squared) for all within the reach. */
  template <class Each>
  void round(const V3& p, const Each& each) const {
    const auto c = box.at(p);
    const double r2 = box.cell * box.cell;
    for (int64_t x = c[0] - 1; x <= c[0] + 1; ++x)
      for (int64_t y = c[1] - 1; y <= c[1] + 1; ++y)
        for (int64_t z = c[2] - 1; z <= c[2] + 1; ++z) {
          const auto it = where.find(Boxes::key(x, y, z));
          if (it == where.end()) continue;
          for (uint32_t i = it->second.first; i < it->second.second; ++i) {
            const V3 d = plus(dots[i].p, p, -1);
            const double l = dot(d, d);
            if (l < r2) each(dots[i], l);
          }
        }
  }
};

/** Points over a triangle, no further apart than `gap`: each(point, size). */
template <class Each>
void spread(const std::array<V3, 3>& t, double gap, const Each& each) {
  std::array<double, 3> l{length(plus(t[1], t[0], -1)), length(plus(t[2], t[1], -1)), length(plus(t[0], t[2], -1))};
  const size_t k = size_t(std::max_element(l.begin(), l.end()) - l.begin());
  const V3 &a = t[k], &b = t[(k + 1) % 3], &c = t[(k + 2) % 3];
  const double size = length(facingOf(t)) / 2;
  if (!(size > 0)) return;
  const int rows = std::clamp(int(std::ceil(2 * size / l[k] / gap)), 1, 2000);
  for (int j = 0; j < rows; ++j) {
    const double f0 = 1 - double(j) / rows, f1 = 1 - double(j + 1) / rows, f = 1 - (j + 0.5) / rows;
    const V3 p = plus(times(a, f), c, 1 - f), q = plus(times(b, f), c, 1 - f);
    const int n = std::clamp(int(std::ceil(l[k] * f / gap)), 1, 4000);
    for (int i = 0; i < n; ++i) each(plus(p, plus(q, p, -1), (i + 0.5) / n), size * (f0 * f0 - f1 * f1) / n);
  }
}
/** Many small triangles that face alike in one small box count as one point. */
struct Gather {
  double gap;
  std::unordered_map<uint64_t, uint32_t> at;
  Cloud cloud;
  void add(const std::array<V3, 3>& t, double weight = 1) {
    const V3 n = unit(facingOf(t));
    if (!(dot(n, n) > 0) || !(weight > 0)) return;
    const uint64_t way = uint64_t(std::llround(n[0] * 3) + 3) * 49 + uint64_t(std::llround(n[1] * 3) + 3) * 7 + uint64_t(std::llround(n[2] * 3) + 3);
    const Boxes b{gap};
    spread(t, gap, [&](const V3& p, double size) {
      const auto c = b.at(p);
      const auto put = at.emplace(Boxes::key(c[0], c[1], c[2]) * 1000003u ^ way, uint32_t(cloud.dots.size()));
      size *= weight;
      if (put.second) {
        cloud.dots.push_back({times(p, size), times(n, size), size});
        return;
      }
      Cloud::Dot& d = cloud.dots[put.first->second];
      d.p = plus(d.p, p, size), d.n = plus(d.n, n, size), d.size += size;
    });
  }
  Cloud done(double reach) {
    for (Cloud::Dot& d : cloud.dots) d.p = times(d.p, 1 / d.size), d.n = unit(d.n);
    cloud.sort(reach);
    return std::move(cloud);
  }
};

/** How far a place lies from some triangles, and their nearest point. */
class Near {
 public:
  explicit Near(const Soup& s) {
    for (const V3& p : s)
      for (const double x : p) m_.pos.push_back(float(x));
    m_.idx.resize(s.size());
    std::iota(m_.idx.begin(), m_.idx.end(), 0u);
    tree_ = std::make_unique<MeshBVH>(m_.pos, m_.idx);
  }
  std::optional<MeshBVH::ClosestHit> at(const V3& p, double most = kFar) const {
    const auto hit = tree_->closestPointToPoint(p, most);
    return hit && hit->distance <= most ? hit : std::nullopt;  // (the tree looks no further than `most`, but may answer with more)
  }
  double away(const V3& p, double most = kFar) const {
    const auto hit = at(p, most);
    return hit ? hit->distance : most;
  }
  /** Which triangle that was, of those given. */
  size_t which(const MeshBVH::ClosestHit& hit) const { return tree_->corners(hit.face)[0] / 3; }
  /** Which way the triangle that was hit faces. */
  V3 facing(const MeshBVH::ClosestHit& hit) const {
    const auto c = tree_->corners(hit.face);
    return unit(facingOf({cornerOf(m_, c[0]), cornerOf(m_, c[1]), cornerOf(m_, c[2])}));
  }

 private:
  Mesh m_;
  std::unique_ptr<MeshBVH> tree_;
};

// ------------------------------------------------------------ which way out

/** The middle facing of a surface round a place. */
V3 middleFacing(const Cloud& c, const V3& p) {
  V3 sum{0, 0, 0};
  const double r2 = c.box.cell * c.box.cell;
  c.round(p, [&](const Cloud::Dot& d, double l) {
    const double k = 1 - l / r2;
    sum = plus(sum, d.n, d.size * k * k);
  });
  return sum;
}

// The way m for which m . n = 1 for the faces round a place, as near as it can be: 1 long over a
// panel, longer in a corner between two. Faces that stand steep on the middle one hardly count.
Way wayFrom(std::shared_ptr<const Cloud> cloud, std::shared_ptr<const Near> own) {
  return [cloud, own](const V3& p) {
    const double r2 = cloud->box.cell * cloud->box.cell;
    V3 at = p, w = unit(middleFacing(*cloud, at));
    if (!(dot(w, w) > 0)) {
      const auto hit = own->at(p);
      if (!hit) return V3{0, 0, 0};
      at = hit->point, w = unit(middleFacing(*cloud, at));
      if (!(dot(w, w) > 0)) return own->facing(*hit);
    }
    double A[6] = {0, 0, 0, 0, 0, 0}, all = 0;
    V3 b{0, 0, 0};
    cloud->round(at, [&](const Cloud::Dot& d, double l) {
      const double c = dot(d.n, w);
      if (c <= 0) return;
      double k = 1 - l / r2;
      k *= k * d.size * c * c * c * c;
      A[0] += k * d.n[0] * d.n[0], A[1] += k * d.n[1] * d.n[1], A[2] += k * d.n[2] * d.n[2];
      A[3] += k * d.n[0] * d.n[1], A[4] += k * d.n[1] * d.n[2], A[5] += k * d.n[0] * d.n[2];
      b = plus(b, d.n, k), all += k;
    });
    if (!(all > 0)) return w;
    const double hold = 0.03 * all;
    for (int k = 0; k < 3; ++k) A[k] += hold;
    b = plus(b, w, hold);
    const V3 x{A[0], A[3], A[5]}, y{A[3], A[1], A[4]}, z{A[5], A[4], A[2]};
    const double det = dot(x, cross(y, z));
    if (!(det > 0)) return w;
    V3 m = times(plus(plus(times(cross(y, z), b[0]), cross(z, x), b[1]), cross(x, y), b[2]), 1 / det);
    const double l = length(m);
    return l > 1.6 ? times(m, 1.6 / l) : m;
  };
}
double reachFor(double by) { return 1 + 3 * std::fabs(by); }

// ------------------------------------------------------------ the surface near an area

/**
 * The body's own triangles near an area, on its side of the wall, joined to it. carry: also the
 * underside of what stands over the panel (a handle, a lip over a groove), which looks at the panel
 * from near by. The other side of the wall looks into the car.
 */
constexpr uint8_t kBeside = 2, kOther = 4, kRim = 5;  // cut along with it; on the other side of the wall; the face at the edge of the wall
struct Zone {
  std::vector<uint32_t> faces;
  std::vector<uint8_t> in;  // per triangle of the body: 1 in it, or one of these
  Soup other;               // the triangles on the other side of the wall
};
Zone zoneOf(const Mesh& m, bool turned, const Soup& area, const Near& near, const Way& way, double reach, bool carry = false) {
  const size_t F = m.faceCount();
  Zone z;
  z.in.assign(F, 0);
  // (the boxes the area comes near)
  const Boxes box{std::max(reach, 1.0)};
  std::unordered_set<uint64_t> some;
  const auto cells = [&](const std::array<V3, 3>& t, double more, const auto& each) {
    V3 lo = t[0], hi = t[0];
    for (const V3& p : t)
      for (size_t k = 0; k < 3; ++k) lo[k] = std::min(lo[k], p[k]), hi[k] = std::max(hi[k], p[k]);
    const auto a = box.at(plus(lo, {more, more, more}, -1)), b = box.at(plus(hi, {more, more, more}));
    for (int64_t x = a[0]; x <= b[0]; ++x)
      for (int64_t y = a[1]; y <= b[1]; ++y)
        for (int64_t w = a[2]; w <= b[2]; ++w)
          if (!each(Boxes::key(x, y, w))) return;
  };
  for (size_t i = 0; i + 2 < area.size(); i += 3) cells({area[i], area[i + 1], area[i + 2]}, reach, [&](uint64_t k) { return some.insert(k), true; });
  constexpr double kAway = -0.25;
  std::vector<uint8_t> may(F, 0);
  std::vector<float> looks1(F, 1);
  tbb::parallel_for(size_t(0), F, [&](size_t f) {
    const auto t = triangleOf(m, f);
    bool any = false;
    cells(t, 0, [&](uint64_t k) { return !(any = some.count(k) > 0); });
    if (!any) return;
    const V3 c = times(plus(plus(t[0], t[1]), t[2]), 1.0 / 3), n = times(unit(facingOf(t)), turned ? -1 : 1);
    const double r = std::max({length(plus(t[0], c, -1)), length(plus(t[1], c, -1)), length(plus(t[2], c, -1))});
    const auto hit = near.at(c, reach + r);
    if (!hit) return;
    // (a large triangle comes near in some place of it only)
    if (r > reach / 2 && hit->distance > reach) {
      double least = kFar;
      spread(t, reach / 2, [&](const V3& p, double) { least = std::min(least, near.away(p, least)); });
      if (least > reach * 1.3) return;
    }
    const V3 out = unit(way(hit->point));
    if (dot(n, n) > 0 && !thin(t)) looks1[f] = float(dot(n, out));
    may[f] = looks1[f] > kAway ? 1 : 2;
  });
  // From the triangles the area lies on, on over their edges.
  std::vector<uint32_t> list;
  for (size_t f = 0; f < F; ++f)
    if (may[f]) list.push_back(uint32_t(f));
  std::vector<std::pair<uint64_t, uint32_t>> edges;
  for (const uint32_t f : list)
    for (size_t k = 0; k < 3; ++k) edges.push_back({edgeKey(m.idx[size_t(f) * 3 + k], m.idx[size_t(f) * 3 + (k + 1) % 3]), f});
  std::sort(edges.begin(), edges.end());
  {
    // One flat wall that stands just about so is one thing: all of it or nothing.
    std::unordered_map<uint32_t, uint32_t> to;
    std::vector<uint32_t> even;
    for (const uint32_t f : list)
      if (std::fabs(looks1[f] - kAway) < 0.2) to[f] = uint32_t(even.size()), even.push_back(f);
    Union flat(even.size());
    for (size_t i = 0; i + 1 < edges.size(); ++i) {
      if (edges[i].first != edges[i + 1].first) continue;
      const auto a = to.find(edges[i].second), b = to.find(edges[i + 1].second);
      if (a != to.end() && b != to.end() && dot(unit(facingOf(triangleOf(m, a->first))), unit(facingOf(triangleOf(m, b->first)))) > 0.985) flat.join(a->second, b->second);
    }
    std::vector<double> sum(even.size(), 0), size(even.size(), 0);
    for (uint32_t i = 0; i < even.size(); ++i) {
      const double l = length(facingOf(triangleOf(m, even[i])));
      sum[flat.root(i)] += l * looks1[even[i]], size[flat.root(i)] += l;
    }
    for (uint32_t i = 0; i < even.size(); ++i) may[even[i]] = sum[flat.root(i)] > kAway * size[flat.root(i)] ? 1 : 2;
  }
  Mesh some3;
  std::unordered_map<uint32_t, uint32_t> place;
  for (uint32_t i = 0; i < list.size(); ++i) place[list[i]] = i;
  {
    // What faces away is the other side of the wall. But a few triangles that do, with the area's
    // side all round them, are the side of a groove that hangs over: they belong to it.
    Union bit(list.size());
    std::vector<double> size(list.size(), 0);
    std::vector<uint8_t> on(list.size(), 0);
    for (size_t i = 0, j = 0; i < edges.size(); i = j) {
      for (j = i; j < edges.size() && edges[j].first == edges[i].first; ++j)
        if (may[edges[i].second] == 2 && may[edges[j].second] == 2) bit.join(place[edges[i].second], place[edges[j].second]);
      if (j - i == 1) on[place[edges[i].second]] = 1;
    }
    std::vector<uint8_t> goesOn(list.size(), 0), over(list.size(), 0);
    if (carry) {
      Mesh all;
      all.pos = m.pos;
      for (const uint32_t f : list) all.idx.insert(all.idx.end(), {m.idx[size_t(f) * 3], m.idx[size_t(f) * 3 + 1], m.idx[size_t(f) * 3 + 2]});
      const RayCaster cast(all.pos, all.idx);
      std::vector<double> looks(list.size(), 0), whole(list.size(), 0);
      std::vector<uint8_t> sees(list.size(), 0);
      tbb::parallel_for(size_t(0), list.size(), [&](size_t i) {
        if (may[list[i]] != 2) return;
        const auto t = triangleOf(m, list[i]);
        const V3 n = times(unit(facingOf(t)), turned ? -1 : 1);
        const auto h = cast.firstHit(plus(times(plus(plus(t[0], t[1]), t[2]), 1.0 / 3), n, 1e-4), n);
        sees[i] = h.face >= 0 && h.t < 3 && may[list[size_t(h.face)]] == 1 ? 1 : 0;
      });
      for (uint32_t i = 0; i < list.size(); ++i)
        if (may[list[i]] == 2) {
          const double a = length(facingOf(triangleOf(m, list[i])));
          whole[bit.root(i)] += a, looks[bit.root(i)] += sees[i] ? a : 0;
        }
      for (uint32_t i = 0; i < list.size(); ++i) over[i] = whole[i] > 0 && looks[i] > 0.5 * whole[i] ? 1 : 0;
    }
    for (uint32_t i = 0; i < list.size(); ++i)
      if (may[list[i]] == 2) size[bit.root(i)] += length(facingOf(triangleOf(m, list[i]))) / 2, goesOn[bit.root(i)] |= on[i];
    for (uint32_t i = 0; i < list.size(); ++i)
      if (may[list[i]] == 2 && !over[bit.root(i)]) on[i] = size[bit.root(i)] > 2 || goesOn[bit.root(i)] ? 1 : 0;
      else on[i] = 0;
    std::vector<uint32_t> left;
    for (uint32_t i = 0; i < list.size(); ++i)
      if (!on[i]) left.push_back(list[i]);
      else {
        const auto t = triangleOf(m, list[i]);
        z.other.insert(z.other.end(), t.begin(), t.end()), may[list[i]] = 0, z.in[list[i]] = kOther;
      }
    edges.erase(std::remove_if(edges.begin(), edges.end(), [&](const auto& e) { return !may[e.second]; }), edges.end());
    list = std::move(left), place.clear();
    for (uint32_t i = 0; i < list.size(); ++i) place[list[i]] = i;
  }
  Union with(list.size());
  for (size_t i = 0, j = 0; i < edges.size(); i = j)
    for (j = i; j < edges.size() && edges[j].first == edges[i].first; ++j) with.join(place[edges[i].second], place[edges[j].second]);
  some3.pos = m.pos;
  for (const uint32_t f : list) some3.idx.insert(some3.idx.end(), {m.idx[size_t(f) * 3], m.idx[size_t(f) * 3 + 1], m.idx[size_t(f) * 3 + 2]});
  std::vector<uint8_t> hit(list.size(), 0);
  if (!list.empty()) {
    const RayCaster cast(some3.pos, some3.idx);
    for (size_t i = 0; i + 2 < area.size(); i += 3) {
      const V3 n = unit(facingOf({area[i], area[i + 1], area[i + 2]})), c = times(plus(plus(area[i], area[i + 1]), area[i + 2]), 1.0 / 3);
      if (!(dot(n, n) > 0)) continue;
      const auto h = cast.firstHit(plus(c, n, 0.05), times(n, -1));
      if (h.face >= 0 && h.t < 0.1) hit[with.root(uint32_t(h.face))] = 1;
    }
  }
  for (uint32_t i = 0; i < list.size(); ++i)
    if (hit[with.root(i)]) z.faces.push_back(list[i]), z.in[list[i]] = 1;
  return z;
}

/**
 * Edges in the zone cut in half, round after round, while split(a, b) says so of two corners, of the triangles
 * that come near enough. A triangle beside the zone goes along with the edge it shares. New corners lie on the old edges. lines: edges that are
 * followed (their halves take their place).
 */
void refine(Mesh& m, Zone& z, std::unordered_set<uint64_t>& lines, const std::function<bool(const std::array<V3, 3>&, uint32_t)>& nears, const std::function<bool(uint32_t, uint32_t)>& split, size_t most, const std::function<void()>& ready = nullptr, std::unordered_set<uint64_t>* before = nullptr, const std::function<bool(uint32_t, uint32_t)>& longer = nullptr, const std::function<bool(uint32_t)>& single = nullptr) {
  std::unordered_set<uint64_t> own;
  std::unordered_set<uint64_t>& kept = before ? *before : own;  // looked at, and long enough as it is
  for (int round = 0; round < 24; ++round) {
    stopPoint();
    if (ready) ready();
    std::vector<uint64_t> want;
    std::vector<uint8_t> close(z.faces.size(), 0);
    tbb::parallel_for(size_t(0), close.size(), [&](size_t i) { close[i] = nears(triangleOf(m, z.faces[i]), z.faces[i]) ? 1 : 0; });
    for (size_t i = 0; i < z.faces.size(); ++i)
      for (size_t k = 0; k < 3 && close[i]; ++k) {
        const uint32_t f = z.faces[i];
        const uint64_t e = edgeKey(m.idx[size_t(f) * 3 + k], m.idx[size_t(f) * 3 + (k + 1) % 3]);
        if (!kept.count(e)) want.push_back(e);
      }
    tbb::parallel_sort(want.begin(), want.end());
    want.erase(std::unique(want.begin(), want.end()), want.end());
    std::vector<uint8_t> cut(want.size(), 0);
    tbb::parallel_for(size_t(0), want.size(), [&](size_t e) { cut[e] = split(uint32_t(want[e] >> 32), uint32_t(want[e])) ? 1 : 0; });
    std::unordered_map<uint64_t, uint32_t> half;
    std::vector<uint8_t> wait(want.size(), 0);
    if (longer) {
      // The longest edge of a triangle first, so that no needles come of it.
      std::unordered_map<uint64_t, uint8_t> asked;
      for (size_t e = 0; e < want.size(); ++e)
        if (cut[e]) asked[want[e]] = 1;
      const auto far = [&](uint64_t e) { return length(plus(cornerOf(m, uint32_t(e >> 32)), cornerOf(m, uint32_t(e)), -1)); };
      std::unordered_set<uint64_t> first, later, kept1;
      for (size_t i = 0; i < z.faces.size() && !asked.empty(); ++i) {
        uint64_t e[3];
        double l[3];
        size_t k = 3;
        bool any = false;
        for (size_t c = 0; c < 3; ++c) {
          const uint32_t f = z.faces[i];
          e[c] = edgeKey(m.idx[size_t(f) * 3 + c], m.idx[size_t(f) * 3 + (c + 1) % 3]), any = any || asked.count(e[c]);
        }
        if (!any) continue;
        if (single && single(z.faces[i])) {  // (each edge for itself, as on the other side of a hairline step)
          for (size_t c = 0; c < 3; ++c)
            if (asked.count(e[c])) first.insert(e[c]), kept1.insert(e[c]);
          continue;
        }
        for (size_t c = 0; c < 3; ++c) l[c] = far(e[c]);
        for (size_t c = 0; c < 3; ++c)
          if ((k == 3 || l[c] > l[k]) && (asked.count(e[c]) || longer(uint32_t(e[c] >> 32), uint32_t(e[c])))) k = c;
        first.insert(e[k]);
        for (size_t c = 0; c < 3; ++c)
          if (c != k && l[c] < 0.7 * l[k]) later.insert(e[c]);
      }
      for (size_t e = 0; e < want.size(); ++e) {
        if (first.count(want[e])) cut[e] = 1, first.erase(want[e]);
        else if (cut[e] && later.count(want[e]) && !kept1.count(want[e])) cut[e] = 0, wait[e] = 1;
      }
      const size_t had = want.size();
      std::vector<uint64_t> more(first.begin(), first.end());  // (the longest one of a triangle that was looked at before)
      std::sort(more.begin(), more.end());
      want.insert(want.end(), more.begin(), more.end()), cut.resize(want.size(), 1), wait.resize(want.size(), 0);
      for (size_t e = had; e < want.size(); ++e) kept.erase(want[e]);
    }
    for (size_t e = 0; e < want.size(); ++e) {
      if (wait[e]) continue;
      if (!cut[e]) {
        kept.insert(want[e]);
        continue;
      }
      const uint32_t a = uint32_t(want[e] >> 32), b = uint32_t(want[e]), v = uint32_t(m.vertexCount());
      half[want[e]] = v;
      for (size_t k = 0; k < 3; ++k) m.pos.push_back(float((double(m.pos[size_t(a) * 3 + k]) + double(m.pos[size_t(b) * 3 + k])) / 2));
      if (lines.erase(want[e])) lines.insert(edgeKey(a, v)), lines.insert(edgeKey(v, b));
    }
    if (half.empty() || z.faces.size() > most) break;
    std::vector<uint32_t> hits;  // the triangles with such an edge
    {
      std::vector<uint8_t> has(m.faceCount(), 0);
      tbb::parallel_for(size_t(0), has.size(), [&](size_t f) {
        for (size_t k = 0; k < 3; ++k)
          if (half.count(edgeKey(m.idx[f * 3 + k], m.idx[f * 3 + (k + 1) % 3]))) has[f] = 1;
      });
      for (size_t f = 0; f < has.size(); ++f) {
        if (!has[f]) continue;
        if (!z.in[f]) z.in[f] = kBeside;
        hits.push_back(uint32_t(f));
      }
    }
    for (const uint32_t f : hits) {
      const uint32_t t[3] = {m.idx[size_t(f) * 3], m.idx[size_t(f) * 3 + 1], m.idx[size_t(f) * 3 + 2]};
      uint32_t h[3];
      int n = 0;
      for (size_t k = 0; k < 3; ++k) {
        const auto it = half.find(edgeKey(t[k], t[(k + 1) % 3]));
        h[k] = it == half.end() ? kNone : it->second, n += h[k] != kNone;
      }
      if (!n) continue;
      const auto put = [&](bool first, uint32_t a, uint32_t b, uint32_t c) {
        if (first) {
          m.idx[size_t(f) * 3] = a, m.idx[size_t(f) * 3 + 1] = b, m.idx[size_t(f) * 3 + 2] = c;
          return;
        }
        if (z.in[f] == 1) z.faces.push_back(uint32_t(m.faceCount()));
        z.in.push_back(z.in[f]);
        m.idx.insert(m.idx.end(), {a, b, c});
      };
      if (n == 3) {
        put(true, h[0], h[1], h[2]), put(false, t[0], h[0], h[2]), put(false, h[0], t[1], h[1]), put(false, h[2], h[1], t[2]);
        continue;
      }
      if (n == 1) {
        const size_t k = h[0] != kNone ? 0 : h[1] != kNone ? 1 : 2;
        put(true, t[k], h[k], t[(k + 2) % 3]), put(false, h[k], t[(k + 1) % 3], t[(k + 2) % 3]);
        continue;
      }
      const size_t k = h[0] == kNone ? 0 : h[1] == kNone ? 1 : 2;  // the edge that stays: a to b
      const uint32_t a = t[k], b = t[(k + 1) % 3], c = t[(k + 2) % 3], hb = h[(k + 1) % 3], ha = h[(k + 2) % 3];
      put(true, ha, hb, c);
      // (the shorter way across)
      if (length(plus(cornerOf(m, a), cornerOf(m, hb), -1)) < length(plus(cornerOf(m, b), cornerOf(m, ha), -1))) put(false, a, b, hb), put(false, a, hb, ha);
      else put(false, a, b, ha), put(false, b, hb, ha);
    }
  }
}

/**
 * Triangles cut from one another lie in one plane: they share it out better between them (each round of refine), as needles
 * halved again and again would never end. The body's own triangles that nobody cut stay as they are.
 */
struct Even {
  Mesh& m;
  Zone& z;
  const size_t F0;
  const std::vector<uint32_t> first;
  Even(Mesh& mesh, Zone& zone, const Mesh& body) : m(mesh), z(zone), F0(body.faceCount()), first(body.idx) {}
  template <class Changed, class Skip>
  void share(const Changed& changed, const Skip& skip, const std::vector<uint32_t>* these = nullptr) {
    if (m.faceCount() == F0) return;
    const auto mine = [&](uint32_t f) { return f >= F0 || m.idx[size_t(f) * 3] != first[size_t(f) * 3] || m.idx[size_t(f) * 3 + 1] != first[size_t(f) * 3 + 1] || m.idx[size_t(f) * 3 + 2] != first[size_t(f) * 3 + 2]; };
    std::unordered_map<uint64_t, std::array<uint32_t, 2>> at;
    std::vector<uint32_t> list1;
    for (const uint32_t f : these ? *these : z.faces)
      if (mine(f) && !skip(f)) list1.push_back(f);
    const auto put = [&](uint32_t f) {
      for (size_t k = 0; k < 3; ++k) {
        auto& e = at.try_emplace(edgeKey(m.idx[size_t(f) * 3 + k], m.idx[size_t(f) * 3 + (k + 1) % 3]), std::array<uint32_t, 2>{kNone, kNone}).first->second;
        (e[0] == kNone ? e[0] : e[1]) = f;
      }
    };
    const auto take = [&](uint32_t f) {
      for (size_t k = 0; k < 3; ++k) {
        const auto e = at.find(edgeKey(m.idx[size_t(f) * 3 + k], m.idx[size_t(f) * 3 + (k + 1) % 3]));
        if (e == at.end()) continue;
        if (e->second[0] == f) e->second[0] = e->second[1];
        e->second[1] = kNone;
        if (e->second[0] == kNone) at.erase(e);
      }
    };
    for (const uint32_t f : list1) put(f);
    std::vector<uint64_t> now;
    for (const auto& e : at)
      if (e.second[1] != kNone) now.push_back(e.first);
    std::sort(now.begin(), now.end());
    for (size_t i = 0, most1 = now.size() * 6; i < now.size() && i < most1; ++i) {
      const auto it = at.find(now[i]);
      if (it == at.end() || it->second[1] == kNone) continue;
      const uint32_t f = it->second[0], g = it->second[1];
      size_t k = 0, j = 0;
      while (k < 3 && edgeKey(m.idx[size_t(f) * 3 + k], m.idx[size_t(f) * 3 + (k + 1) % 3]) != now[i]) ++k;
      while (j < 3 && edgeKey(m.idx[size_t(g) * 3 + j], m.idx[size_t(g) * 3 + (j + 1) % 3]) != now[i]) ++j;
      if (k == 3 || j == 3) continue;
      const uint32_t p = m.idx[size_t(f) * 3 + k], q = m.idx[size_t(f) * 3 + (k + 1) % 3], c = m.idx[size_t(f) * 3 + (k + 2) % 3], d = m.idx[size_t(g) * 3 + (j + 2) % 3];
      if (m.idx[size_t(g) * 3 + j] != q || c == d || at.count(edgeKey(c, d))) continue;
      const V3 P = cornerOf(m, p), Q = cornerOf(m, q), C = cornerOf(m, c), D = cornerOf(m, d);
      const V3 whole = plus(facingOf({P, Q, C}), facingOf({Q, P, D})), n = unit(whole), n1 = facingOf({C, P, D}), n2 = facingOf({D, Q, C});
      const double wide = length(plus(P, Q, -1));
      // (in one plane, and with four corners that turn the same way)
      if (std::fabs(dot(plus(D, C, -1), n)) > 1e-4 || std::fabs(dot(plus(P, C, -1), n)) > 1e-4 || std::fabs(dot(plus(Q, C, -1), n)) > 1e-4) continue;
      if (!(dot(n1, n) > 1e-4 * wide) || !(dot(n2, n) > 1e-4 * wide)) continue;
      const auto angle = [](const V3& at1, const V3& u, const V3& v) { const V3 x = unit(plus(u, at1, -1)), y = unit(plus(v, at1, -1)); return std::acos(std::clamp(dot(x, y), -1.0, 1.0)); };
      if (angle(C, P, Q) + angle(D, P, Q) < kPi + 1e-3) continue;
      take(f), take(g);
      m.idx[size_t(f) * 3] = c, m.idx[size_t(f) * 3 + 1] = p, m.idx[size_t(f) * 3 + 2] = d;
      m.idx[size_t(g) * 3] = d, m.idx[size_t(g) * 3 + 1] = q, m.idx[size_t(g) * 3 + 2] = c;
      put(f), put(g), changed(f), changed(g);
      for (const auto& e : {std::array<uint32_t, 2>{p, c}, std::array<uint32_t, 2>{c, q}, std::array<uint32_t, 2>{q, d}, std::array<uint32_t, 2>{d, p}}) now.push_back(edgeKey(e[0], e[1]));
    }
  }
};

// ------------------------------------------------------------ the area's outline

struct Rim {
  std::vector<std::array<V3, 2>> soft, hard;  // the outline: what is only where triangles end, and what follows a line of the car
  double turns = 0;                           // the most one ring turns to and fro, in rounds, the lines of the car not counted
};

/** Triangles with one corner for each place. */
struct Welded {
  std::vector<V3> P;
  std::vector<uint32_t> T;
};
std::array<int64_t, 3> placeOf(const V3& p, double fine = 1e4) { return {std::llround(p[0] * fine), std::llround(p[1] * fine), std::llround(p[2] * fine)}; }
/** fine: places nearer than this (in 1/mm) are one. */
Welded weld(const Soup& s, double fine = 1e4) {
  Welded w;
  std::map<std::array<int64_t, 3>, uint32_t> at;
  for (size_t i = 0; i + 2 < s.size(); i += 3) {
    uint32_t t[3];
    for (size_t k = 0; k < 3; ++k) {
      const auto put = at.try_emplace(placeOf(s[i + k], fine), uint32_t(w.P.size()));
      if (put.second) w.P.push_back(s[i + k]);
      t[k] = put.first->second;
    }
    if (t[0] != t[1] && t[1] != t[2] && t[2] != t[0]) w.T.insert(w.T.end(), t, t + 3);
  }
  return w;
}

using Line = std::array<std::array<int64_t, 3>, 2>;
Line lineOf(const V3& a, const V3& b) {
  const auto p = placeOf(a), q = placeOf(b);
  return p < q ? Line{p, q} : Line{q, p};
}

double sizeOf(const Soup& s) {
  double all = 0;
  for (size_t i = 0; i + 2 < s.size(); i += 3) all += length(facingOf({s[i], s[i + 1], s[i + 2]})) / 2;
  return all;
}

Rim rimOf(const Soup& area, const std::map<Line, double>& sharp, const Near& near) {
  const Welded w = weld(area);
  std::unordered_map<uint64_t, int> use;
  for (size_t i = 0; i < w.T.size(); ++i) ++use[edgeKey(w.T[i], w.T[i / 3 * 3 + (i + 1) % 3])];
  struct Edge {
    uint32_t a, b;
    bool hard;
  };
  std::vector<Edge> rim;
  std::unordered_map<uint32_t, std::vector<uint32_t>> at;
  for (size_t i = 0; i < w.T.size(); ++i) {
    const uint32_t a = w.T[i], b = w.T[i / 3 * 3 + (i + 1) % 3];
    if (use[edgeKey(a, b)] != 1) continue;
    const auto s = sharp.find(lineOf(w.P[a], w.P[b]));
    bool hard = s != sharp.end() && s->second > kCrease;
    if (hard) {
      const V3 &p = w.P[a], &q = w.P[b], &r = w.P[w.T[i / 3 * 3 + (i + 2) % 3]], e = unit(plus(q, p, -1)), c = mid(p, q);
      const V3 out = unit(plus(plus(c, r, -1), e, -dot(plus(c, r, -1), e)));  // (away from the area, along its surface)
      for (const double far : {0.7, 1.2}) hard = hard && near.away(plus(c, out, far), 1) > 0.55 * far;
    }
    at[a].push_back(uint32_t(rim.size())), at[b].push_back(uint32_t(rim.size()));
    rim.push_back({a, b, hard});
  }
  // (a short break in one is none)
  {
    Union gap(rim.size());
    for (const auto& v : at)
      for (const uint32_t i : v.second)
        for (const uint32_t j : v.second)
          if (!rim[i].hard && !rim[j].hard) gap.join(i, j);
    std::unordered_map<uint32_t, double> long1;
    std::unordered_map<uint32_t, int> ends;
    for (uint32_t i = 0; i < rim.size(); ++i)
      if (!rim[i].hard) long1[gap.root(i)] += length(plus(w.P[rim[i].a], w.P[rim[i].b], -1));
    for (const auto& v : at) {
      const auto soft1 = std::find_if(v.second.begin(), v.second.end(), [&](uint32_t i) { return !rim[i].hard; });
      if (soft1 != v.second.end() && std::any_of(v.second.begin(), v.second.end(), [&](uint32_t i) { return rim[i].hard; })) ++ends[gap.root(*soft1)];
    }
    std::vector<uint8_t> next(rim.size(), 0);
    for (uint32_t i = 0; i < rim.size(); ++i) next[i] = rim[i].hard || (long1[gap.root(i)] < 0.6 && ends[gap.root(i)] == 2);
    for (uint32_t i = 0; i < rim.size(); ++i) rim[i].hard = next[i] != 0;
  }
  // A line of the car counts when the outline is there to follow it: when most of a ring lies on
  // such lines (a whole panel), or a good part of it in one stretch. Where a brush only crosses a
  // line, the bits of its edge that happen to lie on it do not count; nor does the side of a
  // groove with the area on both sides of it.
  Union run(rim.size()), ring(rim.size());
  for (const auto& v : at)
    for (const uint32_t i : v.second)
      for (const uint32_t j : v.second) {
        ring.join(i, j);
        if (rim[i].hard && rim[j].hard) run.join(i, j);
      }
  std::unordered_map<uint32_t, double> far, lined, about;
  for (uint32_t i = 0; i < rim.size(); ++i) {
    const double l = length(plus(w.P[rim[i].a], w.P[rim[i].b], -1));
    about[ring.root(i)] += l;
    if (rim[i].hard) far[run.root(i)] += l, lined[ring.root(i)] += l;
  }
  double all = 1e-9;  // mm of outline
  for (const auto& q : about) all += q.second;
  Rim r;
  std::unordered_map<uint32_t, double> turn;
  for (uint32_t i = 0; i < rim.size(); ++i) {
    const double whole = about[ring.root(i)];
    // (a stretch as long as the area is wide, more or less)
    const double least = lined[ring.root(i)] > 0.5 * whole ? 0.03 * whole : std::min(0.25 * whole, std::max(3.0, 3 * sizeOf(area) / all));
    if (rim[i].hard && far[run.root(i)] < least) rim[i].hard = false;
    (rim[i].hard ? r.hard : r.soft).push_back({w.P[rim[i].a], w.P[rim[i].b]});
  }
  for (const auto& v : at) {
    if (v.second.size() != 2) continue;
    const Edge &e = rim[v.second[0]], &g = rim[v.second[1]];
    if (e.hard && g.hard) continue;
    const V3 p = unit(plus(w.P[v.first], w.P[e.a == v.first ? e.b : e.a], -1)), q = unit(plus(w.P[g.a == v.first ? g.b : g.a], w.P[v.first], -1));
    turn[ring.root(v.second[0])] += std::acos(std::clamp(dot(p, q), -1.0, 1.0)) / (2 * kPi);
  }
  for (const auto& t : turn) r.turns = std::max(r.turns, t.second);
  return r;
}

/**
 * The picked triangles as the body's own: small gaps in them closed, real crumbs beside them left out.
 * What the user left out or took out of the area stays out. What goes along though it was not picked:
 * gaps no wider than a triangle; strips that are parted from the area by a hairline step only (One
 * panel stops at those); what faces away and so cannot be picked in one go (the sides of a groove);
 * and, when the area is a panel up to its own lines, the things that stand on it (a handle, a lock).
 * sharp: how sharp each edge of the body near them is, in degrees. along: mm2 of what goes along but
 * for the gaps. partly: the area ends somewhere along a hairline step. Empty when the area is not made of the body's triangles.
 */
Soup ownTriangles(const Mesh& m, bool turned, const Soup& area, std::map<Line, double>& sharp, double& along, bool& partly) {
  // The triangles near it.
  const Boxes box{4};
  std::unordered_set<uint64_t> some;
  for (const V3& p : area) {
    const auto c = box.at(p);
    for (int64_t x = c[0] - 1; x <= c[0] + 1; ++x)
      for (int64_t y = c[1] - 1; y <= c[1] + 1; ++y)
        for (int64_t w = c[2] - 1; w <= c[2] + 1; ++w) some.insert(Boxes::key(x, y, w));
  }
  const size_t F = m.faceCount();
  std::vector<uint8_t> close(F, 0);
  tbb::parallel_for(size_t(0), F, [&](size_t f) {
    for (size_t k = 0; k < 3; ++k) {
      const auto c = box.at(cornerOf(m, m.idx[f * 3 + k]));
      if (some.count(Boxes::key(c[0], c[1], c[2]))) close[f] = 1;
    }
  });
  std::vector<uint32_t> list;
  for (size_t f = 0; f < F; ++f)
    if (close[f]) list.push_back(uint32_t(f));
  const size_t L = list.size();
  // Which of them were picked.
  using Three = std::array<std::array<int64_t, 3>, 3>;
  const auto three = [](const V3& a, const V3& b, const V3& c) {
    Three t{placeOf(a), placeOf(b), placeOf(c)};
    std::sort(t.begin(), t.end());
    return t;
  };
  std::map<Three, bool> asked;
  for (size_t i = 0; i + 2 < area.size(); i += 3) asked[three(area[i], area[i + 1], area[i + 2])] = false;
  std::vector<uint8_t> picked(L, 0), hair(L, 0);
  std::vector<double> size(L), low(L);  // mm2, and how high it is over its longest side
  std::vector<V3> facing(L);
  double got = 0;
  for (size_t i = 0; i < L; ++i) {
    const auto t = triangleOf(m, list[i]);
    const double l = std::max({length(plus(t[1], t[0], -1)), length(plus(t[2], t[1], -1)), length(plus(t[0], t[2], -1))});
    facing[i] = facingOf(t), size[i] = length(facing[i]) / 2, low[i] = 2 * size[i] / std::max(l, 1e-9), facing[i] = unit(facing[i]);
    hair[i] = thin(t);  // (the side of a hairline step is no line of the car)
    const auto it = asked.find(three(t[0], t[1], t[2]));
    if (it != asked.end()) picked[i] = 1, got += size[i];
  }
  if (got < 0.9 * sizeOf(area)) return {};
  struct Edge {
    uint64_t key;
    uint32_t f, g;  // the two triangles, g kNone at an end
    double l;
    bool line;  // a line of the car
  };
  std::vector<Edge> edges;
  std::vector<std::array<uint32_t, 3>> of(L, {kNone, kNone, kNone});  // each triangle's edges
  {
    std::vector<std::pair<uint64_t, uint32_t>> all;
    for (uint32_t i = 0; i < L; ++i)
      for (uint32_t k = 0; k < 3; ++k) all.push_back({edgeKey(m.idx[size_t(list[i]) * 3 + k], m.idx[size_t(list[i]) * 3 + (k + 1) % 3]), i * 3 + k});
    tbb::parallel_sort(all.begin(), all.end());
    const double level = std::cos(kCrease * kPi / 180);
    for (size_t i = 0, j = 0; i < all.size(); i = j) {
      for (j = i; j < all.size() && all[j].first == all[i].first;) ++j;
      const double l = length(plus(cornerOf(m, uint32_t(all[i].first >> 32)), cornerOf(m, uint32_t(all[i].first)), -1));
      const uint32_t f = all[i].second / 3, g = j - i == 2 ? all[i + 1].second / 3 : kNone;
      for (size_t k = i; k < j; ++k) of[all[k].second / 3][all[k].second % 3] = uint32_t(edges.size());
      edges.push_back({all[i].first, f, g, l, g != kNone && dot(facing[f], facing[g]) < level});
    }
  }
  const auto across = [&](uint32_t f, const Edge& e) { return e.g == kNone ? kNone : e.f == f ? e.g : e.f; };
  // What lies behind a hairline step: the panel that goes on there, if one does. (Its own triangles are often
  // fans from end to end, so they do not say it.)
  std::vector<uint32_t> plain;
  Soup panels;
  for (uint32_t i = 0; i < L; ++i)
    if (!hair[i] && size[i] > 0) {
      plain.push_back(i);
      for (const V3& p : triangleOf(m, list[i])) panels.push_back(p);
    }
  if (plain.empty()) return {};
  const Near wide(panels);
  const auto behind = [&](uint32_t f, const Edge& e) {
    const V3 a = cornerOf(m, uint32_t(e.key >> 32)), b = cornerOf(m, uint32_t(e.key)), c = mid(a, b), w = unit(plus(b, a, -1));
    const auto t = triangleOf(m, list[f]);
    const V3 in = plus(times(plus(plus(t[0], t[1]), t[2]), 1.0 / 3), c, -1), out = unit(plus(times(in, -1), w, dot(in, w)));
    const auto hit = wide.at(plus(c, out, 0.04), 0.035);
    const uint32_t g = hit ? plain[wide.which(*hit)] : kNone;
    return g == f ? kNone : g;
  };
  std::vector<uint8_t> loose(L, 0);  // hairlines: neither in nor out for now
  for (size_t i = 0; i < L; ++i) loose[i] = hair[i];
  double most = 0;
  {
    Union with(L);
    for (const Edge& e : edges)
      if (e.g != kNone && picked[e.f] && picked[e.g]) with.join(e.f, e.g);
    std::vector<double> sum(L, 0);
    for (uint32_t i = 0; i < L; ++i)
      if (picked[i]) most = std::max(most, sum[with.root(i)] += size[i]);
  }
  Cloud red;  // which way the picked surface faces near a place
  {
    Gather g{0.7, {}, {}};
    for (uint32_t i = 0; i < L; ++i)
      if (picked[i] && !hair[i]) g.add(triangleOf(m, list[i]));
    red = g.done(4);
  }
  // What stands higher over the area than this (a mirror) is no part of it: it stays where it is.
  std::vector<uint8_t> tall(L, 0);
  {
    Soup s;
    for (uint32_t i = 0; i < L; ++i)
      if (picked[i] && !hair[i])
        for (const V3& p : triangleOf(m, list[i])) s.push_back(p);
    if (s.empty()) return {};
    const Near own(s);
    tbb::parallel_for(size_t(0), L, [&](size_t i) {
      if (picked[i] || hair[i]) return;
      for (const V3& p : triangleOf(m, list[i]))
        if (const auto hit = own.at(p, 8); hit && std::fabs(dot(plus(p, hit->point, -1), own.facing(*hit))) > 1.5) tall[i] = 1;
    });
  }
  along = 0;
  for (int again = 0; again < 6; ++again) {
    // The bits that are not picked, each up to the lines of the car.
    Union with(L);
    for (const Edge& e : edges) {
      if (e.g == kNone) continue;
      for (const uint32_t f : {e.f, e.g}) {
        if (picked[f] || loose[f]) continue;
        const uint32_t g = loose[across(f, e)] ? behind(f, e) : across(f, e);
        if (g != kNone && !picked[g] && !loose[g] && dot(facing[f], facing[g]) >= std::cos(kCrease * kPi / 180)) with.join(f, g);
      }
    }
    struct Bit {
      double size = 0, smooth = 0, line = 0, step = 0, end = 0, steep = 0;  // mm2; mm of edge to the area: plain, over a line of the car, over a hairline; mm of edge where the surface ends; mm2 that faces away
      std::map<uint32_t, double> beside;                                  // mm of edge to other bits
      std::vector<double> low;
      bool tall = false;
    };
    std::map<uint32_t, Bit> bits;
    for (uint32_t i = 0; i < L; ++i)
      if (!picked[i] && !loose[i]) {
        Bit& b = bits[with.root(i)];
        b.size += size[i], b.low.push_back(low[i]), b.tall = b.tall || tall[i];
      }
    double lined = 0, rim = 0;
    for (const Edge& e : edges)
      for (const uint32_t f : {e.f, e.g}) {
        if (f == kNone || picked[f] || loose[f]) continue;
        Bit& b = bits[with.root(f)];
        uint32_t g = across(f, e);
        const bool step = g != kNone && loose[g];
        if (step) g = behind(f, e);
        if (g == kNone) {
          if (!step) b.end += e.l;
        } else if (picked[g]) (step ? b.step : e.line ? b.line : b.smooth) += e.l;
        else if (with.root(g) != with.root(f)) b.beside[with.root(g)] += e.l;
      }
    const auto large = [&](const Bit& b) { return b.end > 0 || b.size > 0.3 * most; };
    for (const auto& b : bits)
      if (large(b.second)) lined += b.second.line, rim += b.second.line + b.second.smooth + b.second.step;
    const bool panel = lined > 0.6 * rim;  // the area goes up to lines of the car: One panel
    std::set<uint32_t> take;
    for (auto& q : bits) {
      Bit& b = q.second;
      const double near = b.smooth + b.line + b.step;
      if (!(near > 0) || take.count(q.first)) continue;
      // What only this bit and the area lie round goes along with it.
      std::vector<uint32_t> inside;
      std::set<uint32_t> stays;
      bool high = b.tall;
      if (b.beside.size() && b.size < 0.3 * most) {
        std::set<uint32_t> seen{q.first};
        for (const auto& start : b.beside) {
          if (seen.count(start.first)) continue;
          std::vector<uint32_t> now{start.first};
          seen.insert(start.first);
          bool out = false, up = false;
          for (size_t i = 0; i < now.size(); ++i) {
            const Bit& c = bits.at(now[i]);
            up |= c.tall;
            if (large(c) || now.size() > 300) {
              out = true;
              continue;
            }
            for (const auto& n : c.beside)
              if (seen.insert(n.first).second) now.push_back(n.first);
          }
          high = high || up;
          if (out) continue;
          if (up) stays.insert(now.begin(), now.end());
          else inside.insert(inside.end(), now.begin(), now.end());
        }
      }
      double rest = b.end, all = b.size;
      for (const auto& n : b.beside)
        if (!stays.count(n.first) && std::find(inside.begin(), inside.end(), n.first) == inside.end()) rest += n.second;
      for (const uint32_t i : inside) all += bits.at(i).size;
      if (all > 0.3 * most || near < (b.end > 0 ? 5 : 1.5) * rest) continue;
      std::nth_element(b.low.begin(), b.low.begin() + std::ptrdiff_t(b.low.size() / 2), b.low.end());
      const bool gap = !inside.size() && 2 * b.size / (near + rest) < 1.05 * b.low[b.low.size() / 2];
      bool goes = gap || (b.step > 0.4 * near && !b.tall) || (panel && !high && b.line + b.step > 0.6 * near);
      if (!goes && !high) {  // faces away?
        double steep = 0;
        for (uint32_t i = 0; i < L; ++i)
          if (!picked[i] && !loose[i] && with.root(i) == q.first) {
            const V3 c = times(plus(plus(cornerOf(m, m.idx[size_t(list[i]) * 3]), cornerOf(m, m.idx[size_t(list[i]) * 3 + 1])), cornerOf(m, m.idx[size_t(list[i]) * 3 + 2])), 1.0 / 3);
            if (dot(facing[i], unit(middleFacing(red, c))) < 0.25) steep += size[i];
          }
        goes = steep > 0.6 * b.size;
      }
      if (!goes) continue;
      take.insert(q.first), take.insert(inside.begin(), inside.end());
      if (!gap) along += all;
    }
    if (take.empty()) break;
    for (uint32_t i = 0; i < L; ++i)
      if (!picked[i] && !loose[i] && take.count(with.root(i))) picked[i] = 1;
  }
  // A hairline step goes with the panels on both sides of it. partly: some of it only.
  if (std::find(hair.begin(), hair.end(), 1) != hair.end()) {
    Soup s[2];
    for (const uint32_t i : plain)
      for (const V3& p : triangleOf(m, list[i])) s[picked[i] ? 0 : 1].push_back(p);
    const Near in(s[0]);
    const std::unique_ptr<const Near> out = s[1].empty() ? nullptr : std::make_unique<const Near>(s[1]);
    std::vector<uint8_t> half(L, 0);
    tbb::parallel_for(size_t(0), L, [&](size_t i) {
      if (!hair[i]) return;
      const auto t = triangleOf(m, list[i]);
      int yes = 0, no = 0;
      size_t k = 0;
      for (size_t j = 1; j < 3; ++j)
        if (length(plus(t[(j + 1) % 3], t[j], -1)) > length(plus(t[(k + 1) % 3], t[k], -1))) k = j;
      const V3 c = times(plus(plus(t[0], t[1]), t[2]), 1.0 / 3);
      for (const double q : {0.04, 0.2, 0.4, 0.6, 0.8, 0.96}) {
        const V3 p = plus(plus(t[k], plus(t[(k + 1) % 3], t[k], -1), q), plus(c, plus(t[k], plus(t[(k + 1) % 3], t[k], -1), 0.5), -1), 0.5);
        if (in.away(p, 0.03) >= 0.03) continue;
        ++(!out || out->away(p, 0.03) >= 0.03 ? yes : no);
      }
      picked[i] = yes > no ? 1 : 0, half[i] = yes && no ? 1 : 0;
    });
    partly = std::find(half.begin(), half.end(), 1) != half.end();
  }
  // Crumbs: a triangle or a sliver just beside a larger bit.
  {
    Union with(L);
    for (const Edge& e : edges)
      if (e.g != kNone && picked[e.f] && picked[e.g]) with.join(e.f, e.g);
    struct Bit {
      double size = 0, rim = 0, low = 0;
      int count = 0;
    };
    std::vector<Bit> all(L);
    double top = 0;
    for (uint32_t i = 0; i < L; ++i)
      if (picked[i]) {
        Bit& b = all[with.root(i)];
        b.size += size[i], b.low += low[i], ++b.count, top = std::max(top, b.size);
      }
    for (const Edge& e : edges)
      for (const uint32_t f : {e.f, e.g})
        if (f != kNone && picked[f] && (across(f, e) == kNone || !picked[across(f, e)])) all[with.root(f)].rim += e.l;
    const auto maybe = [&](const Bit& b) { return b.size < 0.05 * top && (b.count < 3 || 2 * b.size / std::max(b.rim, 1e-9) < 1.05 * b.low / b.count); };
    std::set<uint32_t> small;
    Soup main;
    for (uint32_t i = 0; i < L; ++i)
      if (picked[i]) {
        if (maybe(all[with.root(i)])) small.insert(with.root(i));
        else
          for (const V3& p : triangleOf(m, list[i])) main.push_back(p);
      }
    if (!small.empty() && !main.empty()) {
      const Near large(main);
      std::map<uint32_t, double> away;
      for (uint32_t i = 0; i < L; ++i)
        if (picked[i] && small.count(with.root(i))) {
          double& d = away.try_emplace(with.root(i), kFar).first->second;
          for (const V3& p : triangleOf(m, list[i])) d = std::min(d, large.away(p, 1.5));
        }
      std::vector<uint32_t> off;
      for (uint32_t i = 0; i < L; ++i)
        if (picked[i])
          if (const auto it = away.find(with.root(i)); it != away.end() && it->second < 1.5) off.push_back(i);
      for (const uint32_t i : off) picked[i] = 0;
    }
  }
  for (const Edge& e : edges) {
    if (e.g == kNone || (hair[e.f] && hair[e.g])) continue;
    if (hair[e.f] || hair[e.g]) {  // (a line of the car can have one along it)
      const uint32_t f = hair[e.f] ? e.g : e.f, g = behind(f, e);
      sharp[lineOf(cornerOf(m, uint32_t(e.key >> 32)), cornerOf(m, uint32_t(e.key)))] = g == kNone ? 90 : std::acos(std::clamp(dot(facing[f], facing[g]), -1.0, 1.0)) * 180 / kPi;
      continue;
    }
    sharp[lineOf(cornerOf(m, uint32_t(e.key >> 32)), cornerOf(m, uint32_t(e.key)))] = std::acos(std::clamp(dot(facing[e.f], facing[e.g]), -1.0, 1.0)) * 180 / kPi;
  }
  Soup out;
  for (uint32_t i = 0; i < L; ++i) {
    if (!picked[i] || !(size[i] > 0)) continue;
    auto t = triangleOf(m, list[i]);
    if (turned) std::swap(t[1], t[2]);
    out.insert(out.end(), t.begin(), t.end());
  }
  return out;
}

// ------------------------------------------------------------ warmth over a surface

struct Warm {
  std::vector<uint32_t> of;  // per corner of a triangle: its place in the sums (two sides of a line of the car have each their own)
  size_t n = 0;
  std::vector<double> size;                             // mm2 of each place
  std::vector<std::pair<uint32_t, uint32_t>> beside;    // places joined by an edge
  std::vector<double> flow;                             // and how well it lets through
  std::vector<double> start;                            // 1 where the area is, 0 beside it
};
Warm warmOf(const Mesh& m, const std::vector<uint32_t>& faces, const std::vector<uint8_t>& in, const std::unordered_set<uint64_t>& lines) {
  Warm w;
  const size_t F = faces.size();
  std::vector<std::pair<uint64_t, uint32_t>> edges;  // the edge, and the corner it starts at
  for (uint32_t i = 0; i < F; ++i)
    for (uint32_t k = 0; k < 3; ++k) edges.push_back({edgeKey(m.idx[size_t(faces[i]) * 3 + k], m.idx[size_t(faces[i]) * 3 + (k + 1) % 3]), i * 3 + k});
  tbb::parallel_sort(edges.begin(), edges.end());
  Union one(F * 3);
  const auto cornerAt = [&](uint32_t c) { return m.idx[size_t(faces[c / 3]) * 3 + c % 3]; };
  const auto after = [](uint32_t c) { return c / 3 * 3 + (c + 1) % 3; };
  for (size_t i = 0, j = 0; i < edges.size(); i = j)
    for (j = i; j < edges.size() && edges[j].first == edges[i].first; ++j) {
      if (j == i || lines.count(edges[i].first)) continue;
      const uint32_t a = edges[i].second, b = edges[j].second;
      const bool same = cornerAt(a) == cornerAt(b);
      one.join(a, same ? b : after(b)), one.join(after(a), same ? after(b) : b);
    }
  w.of.assign(F * 3, kNone);
  std::vector<uint32_t> name(F * 3, kNone);
  for (uint32_t c = 0; c < F * 3; ++c) {
    uint32_t& n = name[one.root(c)];
    if (n == kNone) n = uint32_t(w.n++);
    w.of[c] = n;
  }
  w.size.assign(w.n, 1e-9), w.start.assign(w.n, 0);
  std::vector<std::pair<uint64_t, double>> flows;
  for (uint32_t i = 0; i < F; ++i) {
    const auto t = triangleOf(m, faces[i]);
    const double twice = length(facingOf(t));
    for (uint32_t k = 0; k < 3; ++k) {
      w.size[w.of[i * 3 + k]] += twice / 6, w.start[w.of[i * 3 + k]] += in[i] ? twice / 6 : 0;
      const V3 a = plus(t[(k + 1) % 3], t[k], -1), b = plus(t[(k + 2) % 3], t[k], -1);
      flows.push_back({edgeKey(w.of[i * 3 + (k + 1) % 3], w.of[i * 3 + (k + 2) % 3]), dot(a, b) / std::max(twice, 1e-9) / 2});
    }
  }
  for (size_t v = 0; v < w.n; ++v) w.start[v] /= w.size[v];
  tbb::parallel_sort(flows.begin(), flows.end(), [](const auto& a, const auto& b) { return a.first < b.first; });
  for (size_t i = 0, j = 0; i < flows.size(); i = j) {
    double sum = 0;
    for (j = i; j < flows.size() && flows[j].first == flows[i].first; ++j) sum += flows[j].second;
    w.beside.push_back({uint32_t(flows[i].first >> 32), uint32_t(flows[i].first)}), w.flow.push_back(std::clamp(sum, 1e-4, 20.0));
  }
  return w;
}
/** The warmth spread as far as a smooth bell `wide` mm wide would spread it. */
std::vector<double> spreadWarmth(const Warm& w, std::vector<double> u, double wide) {
  constexpr int kSteps = 3;
  const double t = wide * wide / 2 / kSteps;
  const size_t n = w.n;
  // Row by row: what each place takes from those beside it.
  std::vector<uint32_t> row(n + 1, 0), to(w.beside.size() * 2);
  std::vector<double> take(to.size()), whole = w.size;
  for (const auto& e : w.beside) ++row[e.first + 1], ++row[e.second + 1];
  for (size_t v = 0; v < n; ++v) row[v + 1] += row[v];
  {
    std::vector<uint32_t> next(row.begin(), row.end() - 1);
    for (size_t e = 0; e < w.beside.size(); ++e) {
      const uint32_t a = w.beside[e].first, b = w.beside[e].second;
      const double k = t * w.flow[e];
      whole[a] += k, whole[b] += k;
      to[next[a]] = b, take[next[a]++] = k, to[next[b]] = a, take[next[b]++] = k;
    }
  }
  const auto range = tbb::blocked_range<size_t>(0, n, 2048);
  const auto times1 = [&](const std::vector<double>& x, std::vector<double>& out) {
    tbb::parallel_for(range, [&](const tbb::blocked_range<size_t>& r) {
      for (size_t v = r.begin(); v < r.end(); ++v) {
        double sum = whole[v] * x[v];
        for (uint32_t i = row[v]; i < row[v + 1]; ++i) sum -= take[i] * x[to[i]];
        out[v] = sum;
      }
    });
  };
  std::vector<double> r(n), z(n), p(n), q(n);
  for (int step = 0; step < kSteps; ++step) {
    times1(u, q);
    double rz = 0;
    for (size_t v = 0; v < n; ++v) r[v] = w.size[v] * u[v] - q[v], z[v] = r[v] / whole[v], p[v] = z[v], rz += r[v] * z[v];
    const double first = rz;
    for (int round = 0; round < 300 && rz > 1e-8 * first && rz > 0; ++round) {
      times1(p, q);
      double pq = 0;
      for (size_t v = 0; v < n; ++v) pq += p[v] * q[v];
      if (!(pq > 0)) break;
      const double a = rz / pq;
      double next = 0;
      for (size_t v = 0; v < n; ++v) u[v] += a * p[v], r[v] -= a * q[v], z[v] = r[v] / whole[v], next += r[v] * z[v];
      const double k = next / rz;
      rz = next;
      for (size_t v = 0; v < n; ++v) p[v] = z[v] + k * p[v];
    }
    stopPoint();
  }
  return u;
}

/** How much of the surface is warmer than `level`, in mm2. */
double sizeWarmer(const std::vector<double>& area, const Warm& w, const std::vector<double>& u, double level) {
  double sum = 0;
  for (size_t i = 0; i < area.size(); ++i) {
    double a = u[w.of[i * 3]] - level, b = u[w.of[i * 3 + 1]] - level, c = u[w.of[i * 3 + 2]] - level;
    const int n = (a > 0) + (b > 0) + (c > 0);
    if (n == 0) continue;
    if (n == 3) {
      sum += area[i];
      continue;
    }
    // (the corner that is alone on its side of the line)
    if ((b > 0) == (n == 1)) std::swap(a, b);
    else if ((c > 0) == (n == 1)) std::swap(a, c);
    const double tip = area[i] * (a / (a - b)) * (a / (a - c));
    sum += n == 1 ? tip : area[i] - tip;
  }
  return sum;
}

/** The part of the surface where u is more than `level`, cut along the line where it is just that. */
struct Part {
  Soup tris;
  std::vector<std::vector<V3>> rims;  // the new outline, the part on its left; what follows a line of the car is not in it. A ring ends where it starts
};
Part moreThan(const Mesh& m, const std::vector<uint32_t>& faces, const Warm& w, std::vector<double> u, double level) {
  // A corner that is all but on the line is on it: no slivers.
  std::vector<uint8_t> snap(u.size(), 0);
  for (size_t i = 0; i < faces.size(); ++i) {
    const auto t = triangleOf(m, faces[i]);
    for (size_t k = 0; k < 3; ++k) {
      const uint32_t a = w.of[i * 3 + k], b = w.of[i * 3 + (k + 1) % 3];
      if ((u[a] < level) == (u[b] < level)) continue;
      const double l = std::max(length(plus(t[(k + 1) % 3], t[k], -1)), 1e-9), f = (level - u[a]) / (u[b] - u[a]), least = std::min(0.4, std::max(0.04, 0.01 / l));
      if (f < least) snap[a] = 1;
      if (1 - f < least) snap[b] = 1;
    }
  }
  for (size_t v = 0; v < u.size(); ++v)
    if (snap[v]) u[v] = level;
  using Name = std::pair<uint32_t, uint32_t>;  // a corner (twice), or a place between two
  struct Bit {
    V3 p, q;
    Name a, b;
  };
  Part part;
  std::map<Name, V3> on;
  std::vector<Bit> line;
  std::map<uint64_t, Bit> whole;
  for (size_t i = 0; i < faces.size(); ++i) {
    const auto t = triangleOf(m, faces[i]);
    const uint32_t o[3] = {w.of[i * 3], w.of[i * 3 + 1], w.of[i * 3 + 2]};
    if (u[o[0]] <= level && u[o[1]] <= level && u[o[2]] <= level) continue;
    std::vector<V3> ring;
    std::vector<Name> edge;
    for (size_t k = 0; k < 3; ++k) {
      const uint32_t a = o[k], b = o[(k + 1) % 3];
      if (u[a] >= level) ring.push_back(t[k]), edge.push_back({a, u[a] == level ? a : kNone});
      if ((u[a] > level && u[b] < level) || (u[a] < level && u[b] > level)) {
        const auto key = std::minmax(a, b);
        const auto put = on.try_emplace(key, V3{});
        if (put.second) put.first->second = plus(t[k], plus(t[(k + 1) % 3], t[k], -1), (level - u[a]) / (u[b] - u[a]));
        ring.push_back(put.first->second), edge.push_back(key);
      }
    }
    for (size_t k = 2; k < ring.size(); ++k) part.tris.insert(part.tris.end(), {ring[0], ring[k - 1], ring[k]});
    for (size_t k = 0; k < ring.size(); ++k) {
      const size_t j = (k + 1) % ring.size();
      if (edge[k].second == kNone || edge[j].second == kNone) continue;
      const Bit bit{ring[k], ring[j], edge[k], edge[j]};
      if (edge[k].first == edge[k].second && edge[j].first == edge[j].second) {
        // (an edge of the triangle itself: part of the outline only where nothing warm lies behind it)
        const auto put = whole.emplace(edgeKey(edge[k].first, edge[j].first), bit);
        if (!put.second) whole.erase(put.first);
      } else line.push_back(bit);
    }
  }
  for (const auto& e : whole) line.push_back(e.second);
  // One after the other. (Always from the same place on, so that the answer is always the same.)
  std::multimap<Name, uint32_t> from;
  std::map<Name, int> comes;
  for (uint32_t i = 0; i < line.size(); ++i) from.insert({line[i].a, i}), --comes[line[i].a], ++comes[line[i].b];
  std::vector<uint32_t> order(line.size());
  std::iota(order.begin(), order.end(), 0u);
  std::sort(order.begin(), order.end(), [&](uint32_t a, uint32_t b) {
    const bool x = comes[line[a].a] < 0, y = comes[line[b].a] < 0;
    return x != y ? x : line[a].p < line[b].p;
  });
  std::vector<uint8_t> done(line.size(), 0);
  for (const uint32_t first : order) {
    if (done[first]) continue;
    std::vector<V3> path{line[first].p};
    for (uint32_t e = first; e != kNone;) {
      done[e] = 1, path.push_back(line[e].q);
      const auto next = from.equal_range(line[e].b);
      e = kNone;
      for (auto it = next.first; it != next.second; ++it)
        if (!done[it->second]) e = it->second;
    }
    part.rims.push_back(std::move(path));
  }
  return part;
}

// ------------------------------------------------------------ a clean line

using V2 = std::array<double, 2>;
/** Places along a path, evenly far apart. */
std::vector<V3> evenly(const std::vector<V3>& path, double gap) {
  std::vector<double> at(path.size(), 0);
  for (size_t i = 1; i < path.size(); ++i) at[i] = at[i - 1] + length(plus(path[i], path[i - 1], -1));
  const double all = at.back();
  const size_t n = std::max<size_t>(1, size_t(std::llround(all / gap)));
  std::vector<V3> out;
  for (size_t i = 0, k = 1; i <= n; ++i) {
    const double t = all * double(i) / double(n);
    while (k + 1 < path.size() && at[k] < t) ++k;
    const double l = at[k] - at[k - 1];
    out.push_back(plus(path[k - 1], plus(path[k], path[k - 1], -1), l > 0 ? std::clamp((t - at[k - 1]) / l, 0.0, 1.0) : 0));
  }
  return out;
}
/** The straight line nearest to some points: a place on it, which way (as the points go), and how far they lie off it. */
struct Straight {
  V2 at{0, 0}, way{0, 0};
  double off = 0;
};
Straight straightOf(const std::vector<V2>& p) {
  Straight s;
  for (const V2& q : p) s.at[0] += q[0] / double(p.size()), s.at[1] += q[1] / double(p.size());
  double xx = 0, xy = 0, yy = 0;
  for (const V2& q : p) {
    const double x = q[0] - s.at[0], y = q[1] - s.at[1];
    xx += x * x, xy += x * y, yy += y * y;
  }
  const double turn = std::atan2(2 * xy, xx - yy) / 2;
  s.way = {std::cos(turn), std::sin(turn)};
  if (s.way[0] * (p.back()[0] - p.front()[0]) + s.way[1] * (p.back()[1] - p.front()[1]) < 0) s.way = {-s.way[0], -s.way[1]};
  for (const V2& q : p) {
    const double d = (q[0] - s.at[0]) * s.way[1] - (q[1] - s.at[1]) * s.way[0];
    s.off += d * d;
  }
  s.off = std::sqrt(s.off / double(p.size()));
  return s;
}
/** How far points lie off the round that fits them best. */
double offRound(const std::vector<V2>& p) {
  double x = 0, y = 0;
  for (const V2& q : p) x += q[0] / double(p.size()), y += q[1] / double(p.size());
  double uu = 0, uv = 0, vv = 0, ur = 0, vr = 0, rr = 0;
  for (const V2& q : p) {
    const double u = q[0] - x, v = q[1] - y, r = u * u + v * v;
    uu += u * u, uv += u * v, vv += v * v, ur += u * r, vr += v * r, rr += r / double(p.size());
  }
  const double det = uu * vv - uv * uv;
  if (!(det > 1e-9)) return 0;
  const double a = (ur * vv - vr * uv) / det / 2, b = (vr * uu - ur * uv) / det / 2, r = std::sqrt(a * a + b * b + rr);
  double sum = 0;
  for (const V2& q : p) {
    const double d = std::hypot(q[0] - x - a, q[1] - y - b) - r;
    sum += d * d;
  }
  return std::sqrt(sum / double(p.size()));
}

/**
 * An outline without the teeth of the triangles. tooth: how large those are. Straight sides stay
 * straight and the corners between them stay corners (a lasso, a number plate); all else becomes
 * one flowing line (a brush). The ends of a path that is no ring stay where they are.
 * on: the place on the surface nearest to one; up: which way out it is there.
 */
std::vector<V3> cleanLine(const std::vector<V3>& path, double tooth, const std::function<V3(const V3&)>& on, const std::function<V3(const V3&)>& up) {
  double all = 0;
  for (size_t i = 1; i < path.size(); ++i) all += length(plus(path[i], path[i - 1], -1));
  if (all < 2.5) return path;
  const bool ring = length(plus(path.front(), path.back(), -1)) < 1e-9;
  const double gap = std::clamp(tooth / 6, 0.08, 0.2);
  std::vector<V3> p = evenly(path, gap);
  if (ring) p.pop_back();
  const int n = int(p.size());
  // The corners: two straight lines fit there clearly better than a round.
  struct Corner {
    int i;
    V3 at;
    double sure;
  };
  std::vector<Corner> corners;
  const double round = std::max(0.5, 0.8 * tooth);  // (the teeth and the first smoothing hide what is nearer to it)
  for (const double reach : {3 * tooth + round, 5 * tooth + round, 9 * tooth + round}) {
    if (reach < 1.6 || (ring ? 2 * reach > 0.7 * all : reach > 0.6 * all)) continue;
    const int far = int(reach / gap), near = std::max(1, int(round / gap));
    std::vector<Corner> some(static_cast<size_t>(n), Corner{-1, {}, 0});
    tbb::parallel_for(0, n, [&](int i) {
      if (!ring && (i < near + (far - near) / 2 || n - 1 - i < near + (far - near) / 2)) return;
      const V3& c = p[size_t(i)];
      const V3 w = up(c);
      const V3 e = unit(std::fabs(w[0]) < 0.6 ? cross(w, {1, 0, 0}) : cross(w, {0, 1, 0})), g = cross(w, e);
      std::vector<V2> a, b, both;
      for (int k = far; k >= near; --k)
        for (const int j : {i - k, i + k}) {
          if (!ring && (j < 0 || j >= n)) continue;
          const V3 d = plus(p[size_t((j + n) % n)], c, -1);
          (j < i ? a : b).push_back({dot(d, e), dot(d, g)});
        }
      std::reverse(b.begin(), b.end());
      if (a.size() < 4 || b.size() < 4) return;
      both = a, both.insert(both.end(), b.begin(), b.end());
      const Straight x = straightOf(a), y = straightOf(b);
      const double turn = x.way[0] * y.way[1] - x.way[1] * y.way[0], along = x.way[0] * y.way[0] + x.way[1] * y.way[1];
      if (std::fabs(std::atan2(turn, along)) < 40 * kPi / 180 || std::fabs(turn) < 0.2) return;
      const double off = std::max(x.off, y.off), other = offRound(both);
      if (other < 1.6 * off || other < 0.05 || off > 0.3 * tooth + 0.05) return;
      const double t = ((y.at[0] - x.at[0]) * y.way[1] - (y.at[1] - x.at[1]) * y.way[0]) / turn;
      const V2 q{x.at[0] + x.way[0] * t, x.at[1] + x.way[1] * t};
      if (std::hypot(q[0], q[1]) > round) return;
      some[size_t(i)] = {i, on(plus(plus(c, e, q[0]), g, q[1])), other / (off + 0.03) - std::hypot(q[0], q[1])};
    });
    std::vector<Corner> best;
    for (const Corner& c : some)
      if (c.i >= 0) best.push_back(c);
    std::stable_sort(best.begin(), best.end(), [](const Corner& a, const Corner& b) { return a.sure > b.sure; });
    for (const Corner& c : best) {
      const auto apart = [&](const Corner& d) { const int k = std::abs(c.i - d.i); return std::min(k, ring ? n - k : k) * gap; };
      if (std::all_of(corners.begin(), corners.end(), [&](const Corner& d) { return apart(d) > 2 * round; })) corners.push_back(c);
    }
  }
  std::sort(corners.begin(), corners.end(), [](const Corner& a, const Corner& b) { return a.i < b.i; });
  // How far some places lie off the straight line between two others, along the surface: on the whole, and at most.
  const auto bend = [&](const std::vector<V3>& q, const V3& a, const V3& b) {
    const V3 along = plus(b, a, -1), side = unit(cross(unit(plus(plus(up(a), up(b)), up(q[q.size() / 2]))), along));
    double sum = 0, most = 0;
    for (const V3& c : q) {
      const double d = dot(plus(c, a, -1), side);
      sum += d * d / double(q.size()), most = std::max(most, std::fabs(d));
    }
    return std::array<double, 2>{std::sqrt(sum), most};
  };
  const auto between = [&](const V3& a, int from, int to, const V3& b, bool cornerA, bool cornerB) {
    std::vector<V3> q{a};
    const int off = int(round / gap);
    for (int i = from + (cornerA ? off : 1); i <= to - (cornerB ? off : 1); ++i) q.push_back(p[size_t((i + n) % n)]);
    q.push_back(b);
    return evenly(q, gap);
  };
  const auto straight = [&](const std::vector<V3>& q) {
    const auto off = bend(q, q.front(), q.back());
    return length(plus(q.back(), q.front(), -1)) > 2.5 * tooth && off[0] < 0.3 * tooth + 0.03 && off[1] < 0.8 * tooth + 0.05;
  };
  // Corners count when the line is one of straight sides, each much longer than the teeth. (The
  // edge of a brush stroke over large triangles has straight bits too, but they are the triangles'.)
  struct Fit {
    double even = 0;  // which share of the line is straight sides
    int brief = 0;    // sides that are too short
  };
  const auto fits = [&](const std::vector<Corner>& c) {
    Fit f;
    double sum = 0;
    const auto look = [&](const std::vector<V3>& q, bool whole) {
      const double l = gap * double(q.size());
      sum += l, f.even += straight(q) ? l : 0;
      f.brief += whole && length(plus(q.back(), q.front(), -1)) < 3.5 * tooth;
    };
    if (!ring) look(between(p.front(), 0, c[0].i, c[0].at, false, true), false), look(between(c.back().at, c.back().i, n - 1, p.back(), true, false), false);
    for (size_t k = 0; k + (ring ? 0 : 1) < c.size(); ++k) {
      const Corner &a = c[k], &b = c[(k + 1) % c.size()];
      look(between(a.at, a.i, k + 1 < c.size() ? b.i : b.i + n, b.at, true, true), true);
    }
    f.even /= std::max(sum, 1e-9);
    return f;
  };
  if (!corners.empty()) {
    Fit now = fits(corners);
    while (now.brief && corners.size() > 3) {  // (the last tooth beside a corner can look like one more)
      std::vector<Corner> best;
      Fit then = now;
      for (size_t k = 0; k < corners.size(); ++k) {
        std::vector<Corner> less = corners;
        less.erase(less.begin() + std::ptrdiff_t(k));
        const Fit f = fits(less);
        if (f.brief < now.brief && (best.empty() || f.brief < then.brief || (f.brief == then.brief && f.even > then.even))) best = less, then = f;
      }
      if (best.empty()) break;
      corners = best, now = then;
    }
    if (now.brief || now.even < 0.75 || (ring && corners.size() < 3)) corners.clear();
  }
  // Smooth between them.
  const auto bell = [&](std::vector<V3> q, bool closed) {
    const int m = int(q.size());
    const double l = gap * m, wide = std::min({1.3 * tooth, 3.0, closed ? 0.4 * l / (2 * kPi) : l / 5});
    const int r = int(std::ceil(3 * wide / gap));
    if (m < 3 || r < 1) return q;
    const auto at = [&](const std::vector<V3>& f, int i) {
      if (closed) return f[size_t(((i % m) + m) % m)];
      if (i < 0) return plus(times(f.front(), 2), f[size_t(std::min(-i, m - 1))], -1);
      if (i >= m) return plus(times(f.back(), 2), f[size_t(std::max(2 * m - 2 - i, 0))], -1);
      return f[size_t(i)];
    };
    const auto once = [&](const std::vector<V3>& f) {
      std::vector<V3> out(f.size());
      tbb::parallel_for(0, m, [&](int i) {
        V3 sum{0, 0, 0};
        double k = 0;
        for (int j = -r; j <= r; ++j) {
          const double h = std::exp(-0.5 * (j * gap / wide) * (j * gap / wide));
          sum = plus(sum, at(f, i + j), h), k += h;
        }
        out[size_t(i)] = times(sum, 1 / k);
      });
      return out;
    };
    // (twice, so that a round keeps its size)
    const std::vector<V3> a = once(q), b = once(a);
    for (int i = 0; i < m; ++i) q[size_t(i)] = plus(times(a[size_t(i)], 2), b[size_t(i)], -1);
    return q;
  };
  std::vector<V3> out;
  if (corners.empty() && ring) {
    out = bell(p, true);
    for (V3& q : out) q = on(q);
    out.push_back(out.front());
    return out;
  }
  const auto stretch = [&](const V3& a, int from, int to, const V3& b, bool cornerA, bool cornerB) {  // from p[from] on to p[to]
    std::vector<V3> q = between(a, from, to, b, cornerA, cornerB);
    if (straight(q)) {
      const V3 along = plus(b, a, -1), side = unit(cross(unit(plus(plus(up(a), up(b)), up(q[q.size() / 2]))), along));
      for (V3& c : q) c = plus(c, side, -dot(plus(c, a, -1), side));
    } else q = bell(std::move(q), false);
    q.front() = a, q.back() = b;
    for (size_t i = out.empty() ? 0 : 1; i < q.size(); ++i) out.push_back(i == 0 || i + 1 == q.size() ? q[i] : on(q[i]));
  };
  if (ring) {
    const size_t k = corners.size();
    for (size_t c = 0; c < k; ++c) {
      const Corner &a = corners[c], &b = corners[(c + 1) % k];
      stretch(a.at, a.i, c + 1 < k ? b.i : b.i + n, b.at, true, true);
    }
  } else {
    V3 a = p.front();
    int i = 0;
    for (size_t c = 0; c <= corners.size(); ++c) {
      const bool last = c == corners.size();
      stretch(a, i, last ? n - 1 : corners[c].i, last ? p.back() : corners[c].at, c > 0, !last);
      if (!last) a = corners[c].at, i = corners[c].i;
    }
  }
  return out;
}

/**
 * Bits that hang together: grains go. So do hairlines: a scan or a
 * drawing often has grooves and steps a hundredth of a millimetre wide between its panels,
 * and a cut made of them would leave fins as thin. own: the triangles are the car's own, not cut fine.
 */
Soup withoutCrumbs(const Soup& s, const Way& way, bool own = false) {
  Welded w = weld(s, own ? 1e7 : 1e4);
  {
    constexpr double kHair = 0.012;
    std::unordered_map<uint64_t, int> use;
    for (size_t i = 0; i < w.T.size(); ++i) ++use[edgeKey(w.T[i], w.T[i / 3 * 3 + (i + 1) % 3])];
    std::vector<uint8_t> rim(w.P.size(), 0);  // (the outline stays where it is)
    for (const auto& u : use)
      if (u.second == 1) rim[u.first >> 32] = 1, rim[uint32_t(u.first)] = 1;
    std::vector<uint32_t> to(w.P.size());
    std::iota(to.begin(), to.end(), 0u);
    const auto root = [&](uint32_t v) {
      while (to[v] != v) v = to[v];
      return v;
    };
    // The side of such a step: as thin as that, and in a car's own triangles not lying flat in the panel (long flat slivers beside each other would fold).
    const auto step = [&](uint32_t a, uint32_t b, uint32_t c) {
      const std::array<V3, 3> q{w.P[a], w.P[b], w.P[c]};
      const V3 n = facingOf(q);
      const double l = std::max({length(plus(q[1], q[0], -1)), length(plus(q[2], q[1], -1)), length(plus(q[0], q[2], -1))});
      return length(n) < kHair * l && (!own || std::fabs(dot(unit(n), unit(way(times(plus(plus(q[0], q[1]), q[2]), 1.0 / 3))))) < 0.8);
    };
    std::vector<uint8_t> side1(w.T.size() / 3, 0);
    tbb::parallel_for(size_t(0), side1.size(), [&](size_t t) { side1[t] = step(w.T[t * 3], w.T[t * 3 + 1], w.T[t * 3 + 2]) ? 1 : 0; });
    for (size_t i = 0; i < w.T.size(); ++i) {
      if (own && !side1[i / 3]) continue;
      uint32_t a = root(w.T[i]), b = root(w.T[i / 3 * 3 + (i + 1) % 3]);
      if (a == b || (rim[a] && rim[b]) || length(plus(w.P[a], w.P[b], -1)) > kHair) continue;
      if (rim[b] || (!rim[a] && b < a)) std::swap(a, b);
      to[b] = a;
    }
    std::vector<uint32_t> T;
    std::map<std::array<uint32_t, 3>, std::vector<size_t>> twice;
    for (size_t i = 0; i < w.T.size(); i += 3) {
      std::array<uint32_t, 3> t{root(w.T[i]), root(w.T[i + 1]), root(w.T[i + 2])};
      if (t[0] == t[1] || t[1] == t[2] || t[2] == t[0]) continue;
      T.insert(T.end(), t.begin(), t.end());
      std::sort(t.begin(), t.end());
      twice[t].push_back(T.size() / 3 - 1);
    }
    std::vector<uint8_t> off(T.size() / 3, 0);  // (two that lie on each other, back to back)
    for (const auto& q : twice)
      for (size_t k = 0; k + 1 < q.second.size(); k += 2) off[q.second[k]] = off[q.second[k + 1]] = 1;
    // What is still as thin as that has no short side: its far corner lies all but on its longest
    // side. The triangle behind that side gets the corner, and the thin one is gone.
    {
      std::unordered_map<uint64_t, std::vector<uint32_t>> at;
      const auto corner = [&](uint32_t t, size_t k) -> uint32_t& { return T[size_t(t) * 3 + k % 3]; };
      const auto put = [&](uint32_t t) {
        for (size_t k = 0; k < 3; ++k) at[edgeKey(corner(t, k), corner(t, k + 1))].push_back(t);
      };
      const auto take = [&](uint32_t t) {
        for (size_t k = 0; k < 3; ++k) {
          auto& v = at[edgeKey(corner(t, k), corner(t, k + 1))];
          v.erase(std::remove(v.begin(), v.end(), t), v.end());
        }
      };
      const auto shape = [&](uint32_t t) {  // which side is the longest, and how high it stands on that
        std::pair<size_t, double> s{0, 0};
        double l = 0;
        for (size_t k = 0; k < 3; ++k)
          if (const double d = length(plus(w.P[corner(t, k + 1)], w.P[corner(t, k)], -1)); d > l) l = d, s.first = k;
        s.second = length(facingOf({w.P[corner(t, 0)], w.P[corner(t, 1)], w.P[corner(t, 2)]})) / std::max(l, 1e-12);
        return s;
      };
      std::vector<uint32_t> now;
      for (uint32_t t = 0; t < off.size(); ++t)
        if (!off[t]) {
          put(t);
          if (step(corner(t, 0), corner(t, 1), corner(t, 2))) now.push_back(t);
        }
      for (int round = 0; round < 60 && !now.empty(); ++round) {
        std::vector<uint32_t> next;
        bool any = false;
        for (const uint32_t t : now) {
          if (off[t]) continue;
          const auto [k, high] = shape(t);
          if (high >= kHair) continue;
          const uint32_t a = corner(t, k), b = corner(t, k + 1), x = corner(t, k + 2);
          const std::vector<uint32_t> on = at[edgeKey(a, b)];
          if (on.size() == 1) {  // (at the outline: that goes along the corner then)
            take(t), off[t] = 1, any = true;
            continue;
          }
          if (on.size() != 2) continue;
          const uint32_t g = on[0] == t ? on[1] : on[0];
          if (step(corner(g, 0), corner(g, 1), corner(g, 2))) {  // (after the one behind it)
            next.push_back(t);
            continue;
          }
          size_t j = 0;
          while (j < 3 && corner(g, j) != b) ++j;
          if (j == 3 || corner(g, j + 1) != a) continue;
          const uint32_t c = corner(g, j + 2);
          if (c == x || at[edgeKey(x, c)].size() > 0) continue;
          const V3 n = facingOf({w.P[b], w.P[a], w.P[c]});
          if (!(dot(facingOf({w.P[a], w.P[c], w.P[x]}), n) > 0) || !(dot(facingOf({w.P[c], w.P[b], w.P[x]}), n) > 0)) continue;
          take(t), take(g);
          corner(t, 0) = a, corner(t, 1) = c, corner(t, 2) = x;
          corner(g, 0) = c, corner(g, 1) = b, corner(g, 2) = x;
          put(t), put(g), any = true;
          for (const uint32_t f : {t, g})
            if (step(corner(f, 0), corner(f, 1), corner(f, 2))) next.push_back(f);
        }
        if (!any) break;
        now = std::move(next);
      }
    }
    // The side of a hairline step that runs on along the edge of the area, where the panels beside it
    // are not in it, is no part of it either.
    use.clear();
    for (size_t t = 0; t < off.size(); ++t)
      for (size_t k = 0; k < 3 && !off[t]; ++k) ++use[edgeKey(T[t * 3 + k], T[t * 3 + (k + 1) % 3])];
    std::vector<uint8_t> steep(off.size(), 0);
    tbb::parallel_for(size_t(0), off.size(), [&](size_t t) {
      const std::array<V3, 3> q{w.P[T[t * 3]], w.P[T[t * 3 + 1]], w.P[T[t * 3 + 2]]};
      const V3 n = facingOf(q);
      const double l = std::max({length(plus(q[1], q[0], -1)), length(plus(q[2], q[1], -1)), length(plus(q[0], q[2], -1))});
      steep[t] = !off[t] && length(n) / l < 0.03 && std::fabs(dot(n, unit(way(times(plus(plus(q[0], q[1]), q[2]), 1.0 / 3))))) < 0.15 * length(n) ? 1 : 0;
    });
    Union strip(off.size());
    std::unordered_map<uint64_t, uint32_t> first;
    std::vector<double> bare(off.size(), 0), about(off.size(), 0);
    for (uint32_t t = 0; t < off.size(); ++t)
      for (size_t k = 0; k < 3 && steep[t]; ++k) {
        const auto put = first.emplace(edgeKey(T[size_t(t) * 3 + k], T[size_t(t) * 3 + (k + 1) % 3]), t);
        if (!put.second) strip.join(t, put.first->second);
      }
    for (uint32_t t = 0; t < off.size(); ++t)
      for (size_t k = 0; k < 3 && steep[t]; ++k) {
        const uint32_t a = T[size_t(t) * 3 + k], b = T[size_t(t) * 3 + (k + 1) % 3];
        const double l = length(plus(w.P[a], w.P[b], -1));
        about[strip.root(t)] += l, bare[strip.root(t)] += use[edgeKey(a, b)] == 1 ? l : 0;
      }
    for (uint32_t t = 0; t < off.size(); ++t)
      if (steep[t] && bare[strip.root(t)] > 0.1 * about[strip.root(t)]) off[t] = 1;
    w.T.clear();
    for (size_t t = 0; t < off.size(); ++t)
      if (!off[t]) w.T.insert(w.T.end(), T.begin() + std::ptrdiff_t(t * 3), T.begin() + std::ptrdiff_t(t * 3 + 3));
  }
  Union with(w.P.size());
  for (size_t i = 0; i < w.T.size(); i += 3) with.join(w.T[i], w.T[i + 1]), with.join(w.T[i], w.T[i + 2]);
  std::unordered_map<uint32_t, double> size;
  double most = 0;
  const auto tri = [&](size_t i) { return std::array<V3, 3>{w.P[w.T[i]], w.P[w.T[i + 1]], w.P[w.T[i + 2]]}; };
  for (size_t i = 0; i < w.T.size(); i += 3) most = std::max(most, size[with.root(w.T[i])] += length(facingOf(tri(i))) / 2);
  Soup out;
  for (size_t i = 0; i < w.T.size(); i += 3)
    if (size[with.root(w.T[i])] >= std::min(0.3, 0.05 * most)) {
      const auto t = tri(i);
      out.insert(out.end(), t.begin(), t.end());
    }
  return out;
}

// ------------------------------------------------------------ no two corners in one place

/**
 * Edges without length cleared: where a car has hairline steps the halves of two long edges can lie in one place, once they are
 * rounded to the numbers a mesh is kept in. The body is closed then, but the next cut loses the triangle between them, and
 * the surface opens there. may: the corners that may go (new ones, and those that moved).
 */
void settle(Mesh& m, const std::vector<uint8_t>& may) {
  constexpr double kOne = 3e-5;  // mm: a few times what the numbers can tell apart
  const auto brief = [&](uint32_t a, uint32_t b) { return a != b && (may[a] || may[b]) && length(plus(cornerOf(m, a), cornerOf(m, b), -1)) < kOne; };
  const size_t F = m.faceCount();
  std::vector<uint8_t> has(F, 0), gone(F, 0);
  tbb::parallel_for(size_t(0), F, [&](size_t f) {
    for (size_t k = 0; k < 3; ++k)
      if (brief(m.idx[f * 3 + k], m.idx[f * 3 + (k + 1) % 3])) has[f] = 1;
  });
  std::unordered_map<uint32_t, std::vector<uint32_t>> round;  // the triangles at a corner
  std::vector<uint32_t> list;
  for (uint32_t f = 0; f < F; ++f)
    if (has[f]) {
      list.push_back(f);
      for (size_t k = 0; k < 3; ++k) round[m.idx[size_t(f) * 3 + k]];
    }
  if (list.empty()) return;
  for (uint32_t f = 0; f < F; ++f)
    for (size_t k = 0; k < 3; ++k)
      if (const auto it = round.find(m.idx[size_t(f) * 3 + k]); it != round.end()) it->second.push_back(f);
  const auto corner = [&](uint32_t f, size_t k) -> uint32_t& { return m.idx[size_t(f) * 3 + k % 3]; };
  const auto at = [&](uint32_t v) -> std::vector<uint32_t>& {
    std::vector<uint32_t>& r = round[v];
    r.erase(std::remove_if(r.begin(), r.end(), [&](uint32_t f) { return gone[f] || (corner(f, 0) != v && corner(f, 1) != v && corner(f, 2) != v); }), r.end());
    return r;
  };
  const auto beside = [&](uint32_t v) {  // (each once for every triangle it shares with it)
    std::vector<uint32_t> n;
    for (const uint32_t f : at(v))
      for (size_t k = 0; k < 3; ++k)
        if (corner(f, k) != v) n.push_back(corner(f, k));
    std::sort(n.begin(), n.end());
    return n;
  };
  const auto open = [](const std::vector<uint32_t>& n) {
    for (size_t i = 0, j = 0; i < n.size(); i = j) {
      for (j = i; j < n.size() && n[j] == n[i];) ++j;
      if (j - i != 2) return true;
    }
    return false;
  };
  std::vector<std::pair<uint32_t, uint32_t>> stuck;
  for (int pass = 0; pass < 6; ++pass) {
    bool any = false;
    stuck.clear();
    for (size_t i = 0; i < list.size(); ++i) {
      const uint32_t f = list[i];
      for (size_t k = 0; k < 3 && !gone[f]; ++k) {
        uint32_t u = corner(f, k), v = corner(f, k + 1);
        if (!brief(u, v)) continue;
        if (!may[u] || (may[v] && u < v)) std::swap(u, v);  // (u goes)
        std::vector<uint32_t> nu = beside(u), nv = beside(v);
        const auto both = std::count(nu.begin(), nu.end(), v);
        const bool rimU = open(nu);
        nu.erase(std::unique(nu.begin(), nu.end()), nu.end()), nv.erase(std::unique(nv.begin(), nv.end()), nv.end());
        std::vector<uint32_t> shared;
        std::set_intersection(nu.begin(), nu.end(), nv.begin(), nv.end(), std::back_inserter(shared));
        // (joined, the surface may not touch itself there, and an open rim stays the rim it was)
        if (both > 2 || std::ptrdiff_t(shared.size()) != both || (both == 2 && rimU)) {
          stuck.push_back({u, v});
          continue;
        }
        const std::vector<uint32_t> mine = at(u);
        for (const uint32_t g : mine) {
          if (corner(g, 0) == v || corner(g, 1) == v || corner(g, 2) == v) gone[g] = 1;
          else {
            for (size_t c = 0; c < 3; ++c)
              if (corner(g, c) == u) corner(g, c) = v;
            round[v].push_back(g), list.push_back(g);
            for (size_t c = 0; c < 3; ++c)
              if (!round.count(corner(g, c))) round[corner(g, c)];
          }
        }
        any = true;
      }
    }
    if (!any) break;
    // (corners that came near a joined one only now)
    std::unordered_set<uint32_t> bare;
    for (auto& r : round)
      if (r.second.empty()) bare.insert(r.first);
    if (!bare.empty())
      for (uint32_t f = 0; f < F; ++f)
        for (size_t k = 0; k < 3 && !gone[f]; ++k)
          if (bare.count(corner(f, k))) round[corner(f, k)].push_back(f);
  }
  // What cannot be joined is pulled apart, by less than anyone can measure.
  for (const auto& s : stuck) {
    const uint32_t u = s.first;
    if (!may[u] || !brief(u, s.second)) continue;
    V3 sum{0, 0, 0};
    const std::vector<uint32_t> n = beside(u);
    for (const uint32_t v : n) sum = plus(sum, cornerOf(m, v), 1.0 / double(n.size()));
    const V3 to = plus(cornerOf(m, u), unit(plus(sum, cornerOf(m, u), -1)), 3 * kOne);
    for (size_t k = 0; k < 3; ++k) m.pos[size_t(u) * 3 + k] = float(to[k]);
  }
  std::vector<uint32_t> to(m.vertexCount(), 0);
  for (uint32_t f = 0; f < F; ++f)
    for (size_t k = 0; k < 3 && gone[f]; ++k) to[corner(f, k)] = 1;  // (perhaps nobody's now)
  size_t left = 0;
  for (uint32_t f = 0; f < F; ++f)
    if (!gone[f]) {
      for (size_t k = 0; k < 3; ++k) to[corner(f, k)] = 0;
      for (size_t k = 0; k < 3; ++k) m.idx[left * 3 + k] = corner(f, k);
      ++left;
    }
  m.idx.resize(left * 3);
  uint32_t count = 0;
  for (uint32_t v = 0; v < to.size(); ++v) {
    if (to[v]) continue;
    for (size_t k = 0; k < 3; ++k) m.pos[size_t(count) * 3 + k] = m.pos[size_t(v) * 3 + k];
    to[v] = count++;
  }
  m.pos.resize(size_t(count) * 3);
  for (uint32_t& v : m.idx) v = to[v];
}

// ------------------------------------------------------------ what lies behind it

/**
 * The faces at the edge of the wall (a wheel arch, the rim of an opening) taken out of the zone: they
 * run from the outside to the other side of the wall. The sides of a groove run back to the outside: those stay in it.
 */
void rimsApart(const Mesh& m, bool turned, Zone& z, const Near& near, const Way& way, const Thick& thick) {
  if (z.other.empty()) return;
  const size_t N = z.faces.size();
  std::vector<uint8_t> side(N, 0);
  tbb::parallel_for(size_t(0), N, [&](size_t i) {
    const auto t = triangleOf(m, z.faces[i]);
    const V3 n = times(unit(facingOf(t)), turned ? -1 : 1);
    const auto hit = near.at(times(plus(plus(t[0], t[1]), t[2]), 1.0 / 3));
    side[i] = hit && dot(n, n) > 0 && dot(n, unit(way(hit->point))) < 0.5 ? 1 : 0;
  });
  {
    // (the side of a hairline step runs from the outside to the outside)
    std::unordered_map<uint64_t, int> outside;
    for (uint32_t i = 0; i < N; ++i)
      for (size_t k = 0; k < 3 && !side[i]; ++k) ++outside[edgeKey(m.idx[size_t(z.faces[i]) * 3 + k], m.idx[size_t(z.faces[i]) * 3 + (k + 1) % 3])];
    // Strips of such: with the outside on both long sides of the whole strip.
    std::unordered_map<uint64_t, uint32_t> at;
    Union strip(N);
    std::vector<uint8_t> hair(N, 0);
    std::vector<double> about(N, 0), touch(N, 0);
    for (uint32_t i = 0; i < N; ++i) hair[i] = side[i] && thin(triangleOf(m, z.faces[i]));
    for (uint32_t i = 0; i < N; ++i)
      for (size_t k = 0; k < 3 && hair[i]; ++k) {
        const auto put = at.emplace(edgeKey(m.idx[size_t(z.faces[i]) * 3 + k], m.idx[size_t(z.faces[i]) * 3 + (k + 1) % 3]), i);
        if (!put.second) strip.join(i, put.first->second);
      }
    std::unordered_map<uint64_t, int> use;
    for (uint32_t i = 0; i < N; ++i)
      for (size_t k = 0; k < 3 && hair[i]; ++k) ++use[edgeKey(m.idx[size_t(z.faces[i]) * 3 + k], m.idx[size_t(z.faces[i]) * 3 + (k + 1) % 3])];
    for (uint32_t i = 0; i < N; ++i)
      for (size_t k = 0; k < 3 && hair[i]; ++k) {
        const uint32_t a = m.idx[size_t(z.faces[i]) * 3 + k], c = m.idx[size_t(z.faces[i]) * 3 + (k + 1) % 3];
        if (use[edgeKey(a, c)] != 1) continue;
        const double l = length(plus(cornerOf(m, a), cornerOf(m, c), -1));
        about[strip.root(i)] += l, touch[strip.root(i)] += outside.count(edgeKey(a, c)) ? l : 0;
      }
    for (uint32_t i = 0; i < N; ++i)
      if (hair[i] && touch[strip.root(i)] > 0.7 * about[strip.root(i)]) side[i] = 0;
  }
  std::unordered_map<uint64_t, uint32_t> first;
  Union with(N);
  for (uint32_t i = 0; i < N; ++i)
    for (size_t k = 0; k < 3 && side[i]; ++k) {
      const auto put = first.emplace(edgeKey(m.idx[size_t(z.faces[i]) * 3 + k], m.idx[size_t(z.faces[i]) * 3 + (k + 1) % 3]), i);
      if (!put.second) with.join(i, put.first->second);
    }
  // (The underside of a handle or of a lip is no other side of the wall: that is large, or goes on past the zone.)
  std::vector<uint32_t> back;
  for (uint32_t f = 0; f < m.faceCount(); ++f)
    if (z.in[f] == kOther) back.push_back(f);
  Union bit(back.size());
  std::vector<double> size(back.size(), 0);
  {
    std::unordered_map<uint64_t, uint32_t> edge;
    std::vector<uint8_t> beside(back.size(), 0);  // edges that another triangle of these or of the zone shares
    for (uint32_t i = 0; i < back.size(); ++i)
      for (size_t k = 0; k < 3; ++k) {
        const auto put = edge.emplace(edgeKey(m.idx[size_t(back[i]) * 3 + k], m.idx[size_t(back[i]) * 3 + (k + 1) % 3]), i);
        if (!put.second) bit.join(i, put.first->second), ++beside[i], ++beside[put.first->second];
      }
    for (const uint32_t f : z.faces)
      for (size_t k = 0; k < 3; ++k)
        if (const auto it = edge.find(edgeKey(m.idx[size_t(f) * 3 + k], m.idx[size_t(f) * 3 + (k + 1) % 3])); it != edge.end()) ++beside[it->second];
    for (uint32_t i = 0; i < back.size(); ++i) size[bit.root(i)] += beside[i] < 3 ? 1e3 : length(facingOf(triangleOf(m, back[i]))) / 2;
  }
  std::vector<uint8_t> rim(N, 0);
  for (uint32_t i = 0; i < back.size(); ++i)
    for (size_t k = 0; k < 3 && size[bit.root(i)] > 25; ++k)
      if (const auto it = first.find(edgeKey(m.idx[size_t(back[i]) * 3 + k], m.idx[size_t(back[i]) * 3 + (k + 1) % 3])); it != first.end()) rim[with.root(it->second)] = 1;
  // And it is the edge of a plate: thin the way the outside looks, and long the other way.
  if (thick) {
    std::vector<double> yes(N, 0), all(N, 0), size1(N, 0);
    std::vector<uint8_t> plate(N, 0);
    tbb::parallel_for(size_t(0), N, [&](size_t i) {
      if (!side[i] || !rim[with.root(uint32_t(i))]) return;
      const auto t = triangleOf(m, z.faces[i]);
      const V3 g = facingOf(t), n = times(unit(g), turned ? -1 : 1), c = times(plus(plus(t[0], t[1]), t[2]), 1.0 / 3), o = plus(c, n, -0.06);
      size1[i] = length(g);
      const auto hit = near.at(c);
      if (!hit) return;
      const V3 w = unit(way(hit->point)), up = unit(plus(w, n, -dot(w, n)));
      const double wide = thick(o, up) + thick(o, times(up, -1));
      plate[i] = wide < 3.5 && thick(o, times(n, -1)) > 1.3 * wide ? 1 : 0;
    });
    for (uint32_t i = 0; i < N; ++i) all[with.root(i)] += size1[i], yes[with.root(i)] += plate[i] ? size1[i] : 0;
    for (uint32_t i = 0; i < N; ++i)
      if (rim[i] && yes[i] < 0.5 * all[i]) rim[i] = 0;
  }
  std::vector<uint32_t> left;
  for (uint32_t i = 0; i < N; ++i)
    if (side[i] && rim[with.root(i)]) z.in[z.faces[i]] = kRim;
    else left.push_back(z.faces[i]);
  z.faces = std::move(left);
}

/**
 * Everything behind the outside goes along with it, as if the car were of rubber there: a place as deep under
 * the outside as the wall is thick goes to where the wall must end, what lies between goes evenly, and what lies
 * behind that gives way a little less. Deeper places always stay deeper, so nothing runs into something else.
 * The face at the edge of the wall is drawn evenly between its two edges. kind: per triangle, 1 of the outside, kRim at the edge of the wall. goes: how far a place of the outside goes (moved: it does; else it is cut away to there later). way:
 * of each corner of m; those of the outside are filled in already. body: as it was before anything was cut.
 */
void behindMove(const Mesh& body, Mesh& m, bool turned, const std::vector<uint8_t>& kind, const Near& area, double by, double soft, const Way& axis, const std::function<V3(const V3&)>& goes, bool moved, const Thick& thick, double keep, const std::function<double(const V3&)>& held, const Tape& tape, std::vector<V3>& way, double& pushed) {
  const double a = std::fabs(by), sign = by < 0 ? 1 : -1;  // (depths: more is further in)
  if (by > 0 && !moved) return;
  const double reach = soft + 3 * (1.6 * a + keep) + 2;
  // The outside near by, and the edges where it ends.
  Soup sheet;
  std::vector<uint32_t> list;
  for (uint32_t f = 0; f < kind.size(); ++f)
    if (kind[f] == 1) {
      list.push_back(f);
      for (const V3& p : triangleOf(m, f)) sheet.push_back(p);
    }
  if (sheet.empty()) return;
  const Near outside(sheet);
  Cloud ends;
  {
    std::unordered_map<uint64_t, int> use;
    for (const uint32_t f : list)
      for (size_t k = 0; k < 3; ++k) ++use[edgeKey(m.idx[size_t(f) * 3 + k], m.idx[size_t(f) * 3 + (k + 1) % 3])];
    std::vector<uint64_t> one;
    for (const auto& u : use)
      if (u.second == 1 && std::min(area.away(cornerOf(m, uint32_t(u.first >> 32)), reach), area.away(cornerOf(m, uint32_t(u.first)), reach)) < reach) one.push_back(u.first);
    std::sort(one.begin(), one.end());
    for (const uint64_t e : one) {
      const V3 p = cornerOf(m, uint32_t(e >> 32)), q = cornerOf(m, uint32_t(e));
      const int n = std::max(1, int(std::ceil(length(plus(p, q, -1)) / 0.3)));
      for (int i = 0; i <= n; ++i) ends.dots.push_back({plus(p, plus(q, p, -1), double(i) / n), V3{0, 0, 0}, 1});
    }
    ends.sort(0.8);
  }
  // Places all over it: where the new outside comes, and how thick the wall is.
  Cloud floor, walls;               // size: which of these
  std::vector<double> deep, layer;  // of floor: how far it goes in, and how thick the wall must be there
  std::vector<double> wall;
  double most = 0;
  {
    double all = 0;
    for (const uint32_t f : list) all += length(facingOf(triangleOf(m, f))) / 2;
    const double gap = std::clamp(std::sqrt(all / 40000), std::clamp(keep / 7, 0.05, 0.1), 0.3);
    std::vector<V3> p;
    if (by < 0) for (const uint32_t f : list) spread(triangleOf(m, f), gap, [&](const V3& q, double) { p.push_back(q); });
    std::vector<V3> n(p.size());
    std::vector<double> d(p.size(), 0), t(p.size(), 0);
    parallelFor(size_t(0), p.size(), [&](size_t i) {
      if (area.away(p[i], soft + 0.5) >= soft + 0.5) return;
      d[i] = length(goes(p[i]));
      if (d[i] < 5e-3) return;
      n[i] = unit(axis(p[i]));
      t[i] = std::min(keep, thick(plus(p[i], n[i], 0.1), times(n[i], -1)) + d[i]);
    });
    for (size_t i = 0; i < p.size(); ++i)
      if (d[i] >= 5e-3) floor.dots.push_back({p[i], n[i], double(deep.size())}), deep.push_back(d[i]), layer.push_back(t[i]), most = std::max(most, d[i]);
    floor.sort(keep + most / 4 + 0.15);
    p.clear();
    for (const uint32_t f : list) spread(triangleOf(m, f), std::max(0.3, gap), [&](const V3& q, double) { p.push_back(q); });
    n.assign(p.size(), V3{0, 0, 0}), t.assign(p.size(), -1);
    parallelFor(size_t(0), p.size(), [&](size_t i) {
      if (area.away(p[i], reach) >= reach) return;
      bool sound = true;
      ends.round(p[i], [&](const Cloud::Dot&, double) { sound = false; });
      if (!sound) return;
      n[i] = unit(axis(p[i]));
      t[i] = thick(plus(p[i], n[i], 0.1), times(n[i], -1));
    });
    for (size_t i = 0; i < p.size(); ++i)
      if (t[i] >= 0) walls.dots.push_back({p[i], n[i], double(wall.size())}), wall.push_back(t[i]);
    walls.sort(2);
  }
  stopPoint();
  const double cap = by < 0 ? 3 * (1.6 * a + keep) + 1 : 2 * 1.6 * a + 1;
  // How far a place behind it goes. inner: it is of a face that looks into the car.
  // p: the place of the outside that it lies behind.
  const auto behind = [&](const V3& p, const V3& q, const V3& facing) -> V3 {
    const V3 w = unit(axis(p)), v = plus(q, p, -1);
    double h = -dot(v, w);
    if (h < 0 && h > -0.3) h = 0;
    if (h < 0 || h >= cap) return {0, 0, 0};
    const double aside = length(plus(v, w, -dot(v, w))), fade = 1 - ease((aside - 0.7 * h - 0.4) / (0.7 * h + 0.6));
    if (!(fade > 0)) return {0, 0, 0};
    const double d = moved ? sign * length(goes(p)) : 0;
    double T = kFar, near1 = 4;
    walls.round(p, [&](const Cloud::Dot& e, double l) {
      const double t = wall[size_t(e.size)];
      if (l < 0.36) T = near1 < 0.36 ? std::min(T, t) : t, near1 = 0;
      else if (l < near1) near1 = l, T = t;
    });
    if (near1 == 4) T = thick(plus(p, w, 0.1), times(w, -1));
    if (dot(facing, w) < (by > 0 ? 0.3 : -0.05) && (by > 0 || T < cap / 1.5)) {  // the inside of this very wall, when nothing lies between
      const V3 o = plus(p, w, 0.1), to1 = plus(q, o, -1), u = unit(std::fabs(w[0]) < 0.6 ? cross(w, {1, 0, 0}) : cross(w, {0, 1, 0})), s = cross(w, u);
      // (at the very edge of the wall a look runs along the face there: a little beside it then)
      const auto same = [&](const V3& by1) { return thick(plus(o, by1), unit(to1)) > length(to1) - 0.25; };
      if (same({0, 0, 0}) || same(times(u, 0.06)) || same(times(u, -0.06)) || same(times(s, 0.06)) || same(times(s, -0.06))) T = h;
    }
    T = std::max(T, 1e-3);
    double need = -kFar;
    // Where the wall must end: as far behind the new outside as it is to be thick, square to it.
    if (T < 1.1 * most + keep + 0.3) floor.round(p, [&](const Cloud::Dot& e, double) {
      const size_t i = size_t(e.size);
      const V3 u = plus(plus(e.p, e.n, -deep[i]), p, -1);
      const double along = -dot(u, w), r2 = std::max(0.0, dot(u, u) - along * along), k = layer[i] + 0.005;
      const double r = std::sqrt(r2);
      need = std::max(need, along + (r < 0.97 * k ? std::sqrt(k * k - r2) : 0.243 * k - 4 * (r - 0.97 * k)));  // (then steep, but no step)
    });
    double from = T, to = std::max(T, need);
    if (T > cap / 1.5) from = to = cap;
    if (to < d + 1e-3) to = d + 1e-3;
    double now = h;
    if (h <= from) now = d + h * (to - d) / from;
    else if (const double end = from + 3 * (to - from); h < end) now = to + (h - from) * (end - to) / (end - from);
    return std::fabs(now - h) < 1e-6 ? V3{0, 0, 0} : times(w, -(now - h) * fade * held(q));
  };
  const auto at = [&](const V3& q, const V3& facing) -> V3 {
    const auto hit = outside.at(q, cap + 2);
    if (!hit) return {0, 0, 0};
    const V3 one = behind(hit->point, q, facing);
    if (by > 0) return one;
    // The inside of a side wall lies nearer to its own outside, and still under an area on top of it: it goes in with that then.
    const auto other = area.at(q, cap);
    if (!other || length(plus(other->point, hit->point, -1)) < 0.05) return one;
    const V3 w = unit(axis(other->point)), v = plus(q, other->point, -1);
    if (dot(w, unit(plus(hit->point, q, -1))) > 0.8) return one;
    const double k = 1 - ease((length(plus(v, w, -dot(v, w))) - 0.1) / 0.3);
    if (!(k > 0) || !(dot(v, w) < 0)) return one;
    const V3 two = times(behind(other->point, q, facing), k);
    return length(two) > length(one) ? two : one;
  };
  Zone b;
  b.in.assign(m.faceCount(), 0);
  std::vector<uint8_t> may(m.faceCount(), 0);
  tbb::parallel_for(size_t(0), may.size(), [&](size_t f) {
    if (kind[f] == 1) return;
    const auto t = triangleOf(m, f);
    const V3 c = times(plus(plus(t[0], t[1]), t[2]), 1.0 / 3);
    const double r = std::max({length(plus(t[0], c, -1)), length(plus(t[1], c, -1)), length(plus(t[2], c, -1))});
    may[f] = area.away(c, reach + r) < reach + r ? 1 : 0;
  });
  // (b.in: 1 and in b.faces what may go along; the outside and the faces at the edge of the wall keep their own names)
  for (uint32_t f = 0; f < may.size(); ++f) {
    b.in[f] = kind[f] == 1 ? 3 : kind[f] == kRim ? kRim : may[f] ? 1 : 0;
    if (b.in[f] == 1) b.faces.push_back(f);
  }
  enum : uint8_t { Off = 0, Rim = 1, In = 2, Top = 3 };
  std::vector<uint8_t> what;  // of each corner; one of two kinds of face is of the higher one
  std::vector<uint8_t> edge1;  // corners of the face at the edge of the wall
  std::vector<V3> faces;      // which way the surface looks at a corner
  std::vector<int8_t> still(m.faceCount(), 0);  // triangles that were looked at and do not move
  size_t known = 0;
  Even even2(m, b, body);
  std::vector<uint8_t> flat;  // triangles with nothing left to do inside them
  const auto ready = [&] {
    still.resize(m.faceCount(), 0);
    even2.share([&](uint32_t f) {
      still[f] = 0;
      if (f < flat.size()) flat[f] = 0;
    }, [](uint32_t) { return false; });
    std::vector<uint32_t> rims;
    for (uint32_t f = 0; f < b.in.size(); ++f)
      if (b.in[f] == kRim) rims.push_back(f);
    if (!rims.empty()) even2.share([](uint32_t) {}, [](uint32_t) { return false; }, &rims);
    const size_t V = m.vertexCount(), had = way.size();
    way.resize(V, V3{0, 0, 0}), what.assign(V, Off), edge1.assign(V, 0), faces.assign(V, V3{0, 0, 0}), still.resize(m.faceCount(), 0);
    for (size_t f = 0; f < b.in.size(); ++f) {
      const uint8_t w = b.in[f] == 3 ? Top : b.in[f] == kRim ? Rim : b.in[f] ? In : Off;
      if (w == Off) continue;
      const V3 n = w == In ? times(facingOf(triangleOf(m, f)), turned ? -1 : 1) : V3{0, 0, 0};
      for (size_t k = 0; k < 3; ++k) {
        const uint32_t v = m.idx[f * 3 + k];
        what[v] = std::max(what[v], uint8_t(w)), faces[v] = plus(faces[v], n), edge1[v] |= w == Rim;
      }
    }
    parallelFor(known, V, [&](size_t v) {
      if (what[v] == Top) {
        if (v >= had && moved) way[v] = goes(cornerOf(m, uint32_t(v)));
      } else if (what[v] == In) way[v] = at(cornerOf(m, uint32_t(v)), unit(faces[v]));
    });
    known = V;
    // The face at the edge of the wall: between its edge on the outside and its edge on the inside.
    Soup edge[2];
    std::vector<std::array<uint32_t, 2>> of[2];
    std::vector<uint32_t> between;
    std::vector<uint8_t> seen(V, 0);
    for (size_t f = 0; f < b.in.size(); ++f)
      for (size_t k = 0; k < 3 && b.in[f] == kRim; ++k) {
        const uint32_t v = m.idx[f * 3 + k], w = m.idx[f * 3 + (k + 1) % 3];
        if (what[v] == Rim && !seen[v]) seen[v] = 1, between.push_back(v);
        if (what[v] != what[w] || what[v] == Rim) continue;
        const int side = what[v] == Top ? 0 : 1;
        edge[side].insert(edge[side].end(), {cornerOf(m, v), cornerOf(m, w), cornerOf(m, w)}), of[side].push_back({v, w});
      }
    if (between.empty()) return;
    const std::unique_ptr<const Near> one = edge[0].empty() ? nullptr : std::make_unique<const Near>(edge[0]), two = edge[1].empty() ? nullptr : std::make_unique<const Near>(edge[1]);
    tbb::parallel_for(size_t(0), between.size(), [&](size_t i) {
      const V3 p = cornerOf(m, between[i]);
      double off[2] = {cap, cap};
      V3 go[2] = {{0, 0, 0}, {0, 0, 0}};
      for (int side = 0; side < 2; ++side) {
        const Near* const n = (side ? two : one).get();
        const auto hit = n ? n->at(p, cap) : std::nullopt;
        if (!hit) continue;
        const auto& e = of[side][n->which(*hit)];
        const V3 a1 = cornerOf(m, e[0]), l = plus(cornerOf(m, e[1]), a1, -1);
        const double k = std::clamp(dot(plus(hit->point, a1, -1), l) / std::max(dot(l, l), 1e-18), 0.0, 1.0);
        off[side] = hit->distance, go[side] = plus(times(way[e[0]], 1 - k), way[e[1]], k);
      }
      const double k = off[0] / std::max(off[0] + off[1], 1e-12);
      const V3 g = plus(times(go[0], 1 - k), go[1], k);
      way[between[i]] = length(g) < 1e-6 ? V3{0, 0, 0} : g;
    });
  };
  std::unordered_set<uint64_t> none, even1;
  const double fine = std::clamp(keep / 5, 0.1, 0.2), round1 = soft + keep;
  // Whether an edge comes near the area somewhere.
  const auto comes = [&](const V3& p, const V3& q, double l, double how) {
    for (double t = 0;;) {
      const double d = area.away(plus(p, plus(q, p, -1), t / l), l + how);
      if (d < how) return true;
      if (t >= l) return false;
      t = std::min(l, t + std::max(d - how, 0.2));
    }
  };
  const auto cut = [&] { refine(m, b, none, [&](const std::array<V3, 3>& t, uint32_t f) {
    for (size_t k = 0; k < 3; ++k)
      if (length(way[m.idx[size_t(f) * 3 + k]]) > 1e-3) return true;
    // (its inner edge gets as many corners as its outer one, or it would fold)
    for (size_t k = 0; k < 3; ++k)
      if (edge1[m.idx[size_t(f) * 3 + k]] && edge1[m.idx[size_t(f) * 3 + (k + 1) % 3]])
        if (const double l = length(plus(t[(k + 1) % 3], t[k], -1)); l > 0.8 && comes(t[k], t[(k + 1) % 3], l, round1 + 1)) return true;
    if (still[f]) return false;
    const double l = std::max({length(plus(t[1], t[0], -1)), length(plus(t[2], t[1], -1)), length(plus(t[0], t[2], -1))});
    const V3 n = times(unit(facingOf(t)), turned ? -1 : 1);
    bool any = false;
    if (l > 0.5) spread(t, std::max(0.5, l / 40), [&](const V3& p, double) { any = any || length(at(p, n)) > 1e-3; });
    still[f] = any ? 0 : 1;
    return any;
  }, [&](uint32_t i, uint32_t j) {
    const V3 p = cornerOf(m, i), q = cornerOf(m, j);
    const double l = length(plus(p, q, -1));
    if (l <= fine || what[i] != In || what[j] != In) return false;
    if (l > 0.8 && comes(p, q, l, edge1[i] && edge1[j] ? round1 + 1 : round1)) return true;
    const V3 n = unit(plus(faces[i], faces[j]));
    const auto off = [&](double k) { return length(plus(at(plus(p, plus(q, p, -1), k), n), plus(way[i], plus(way[j], way[i], -1), k), -1)); };
    const double most1 = std::clamp(0.02 * l, 0.015, 0.03);
    return off(0.5) > most1 || (l > 0.6 && (off(0.25) > most1 || off(0.75) > most1)) || (l > 2 && (off(0.1) > most1 || off(0.9) > most1));
  }, 400000, ready, &even1, [&](uint32_t i, uint32_t j) {
    const V3 p = cornerOf(m, i), q = cornerOf(m, j);
    const double l = length(plus(p, q, -1));
    return l < 8 || comes(p, q, l, round1 + 1);
  }); };
  cut();
  // A large triangle can move in its middle only, with its edges far off: it gets a corner there.
  for (int round = 0; round < 8 && b.faces.size() < 400000; ++round) {
    stopPoint();
    ready();
    flat.resize(m.faceCount(), 0);
    std::vector<std::pair<uint32_t, V3>> more(b.faces.size(), {kNone, V3{0, 0, 0}});
    parallelFor(size_t(0), b.faces.size(), [&](size_t i) {
      const uint32_t f = b.faces[i];
      if (flat[f]) return;
      const auto t = triangleOf(m, f);
      const double l = std::max({length(plus(t[1], t[0], -1)), length(plus(t[2], t[1], -1)), length(plus(t[0], t[2], -1))});
      const V3 g = facingOf(t), n = times(unit(g), turned ? -1 : 1);
      double worst = 0.03;
      if (l > 0.5) spread(t, std::max(0.25, l / 60), [&](const V3& p, double) {
        V3 even{0, 0, 0};
        double least = 1;
        for (size_t k = 0; k < 3; ++k) {
          const double share = dot(cross(plus(t[(k + 1) % 3], p, -1), plus(t[(k + 2) % 3], p, -1)), g) / std::max(dot(g, g), 1e-18);
          even = plus(even, way[m.idx[size_t(f) * 3 + k]], share), least = std::min(least, share);
        }
        if (least < 0.05) return;  // (too near an edge: no slivers)
        if (const double off = length(plus(at(p, n), even, -1)); off > worst) worst = off, more[i] = {f, p};
      });
      if (more[i].first == kNone) flat[f] = 1;
    });
    bool any = false;
    for (const auto& q : more) {
      if (q.first == kNone) continue;
      any = true;
      const uint32_t f = q.first, v = uint32_t(m.vertexCount()), t[3] = {m.idx[size_t(f) * 3], m.idx[size_t(f) * 3 + 1], m.idx[size_t(f) * 3 + 2]};
      for (size_t k = 0; k < 3; ++k) m.pos.push_back(float(q.second[k]));
      m.idx[size_t(f) * 3 + 2] = v;
      for (const auto& e : {std::array<uint32_t, 2>{t[1], t[2]}, std::array<uint32_t, 2>{t[2], t[0]}}) {
        b.faces.push_back(uint32_t(m.faceCount())), b.in.push_back(1);
        m.idx.insert(m.idx.end(), {e[0], e[1], v});
      }
    }
    if (!any) break;
    cut();
  }
  ready();
  // In a corner of the wall the inside gets smaller as it goes in, and could fold: there it goes as its surroundings do.
  {
    std::vector<std::vector<uint32_t>> next(m.vertexCount());
    for (const uint32_t f : b.faces)
      for (size_t k = 0; k < 3; ++k)
        if (const uint32_t v = m.idx[size_t(f) * 3 + k]; what[v] == In)
          for (const size_t j : {1, 2}) next[v].push_back(m.idx[size_t(f) * 3 + (k + j) % 3]);
    int late = 0;
    for (int round = 0; round < 40; ++round) {
      std::vector<uint32_t> bad;
      std::vector<uint8_t> marked(m.vertexCount(), 0);
      std::vector<uint8_t> folds(b.faces.size(), 0);
      tbb::parallel_for(size_t(0), folds.size(), [&](size_t i) {
        const auto t = triangleOf(m, b.faces[i]);
        std::array<V3, 3> q;
        double most1 = 0;
        for (size_t k = 0; k < 3; ++k) q[k] = plus(t[k], way[m.idx[size_t(b.faces[i]) * 3 + k]]), most1 = std::max(most1, length(way[m.idx[size_t(b.faces[i]) * 3 + k]]));
        if (most1 < 1e-3) return;
        const V3 n = facingOf(t), g = facingOf(q);
        folds[i] = dot(n, g) < 0 ? 1 : 0;
      });
      for (size_t i = 0; i < folds.size(); ++i)
        for (size_t k = 0; k < 3 && folds[i]; ++k) {
          const uint32_t v = m.idx[size_t(b.faces[i]) * 3 + k];
          if (what[v] == In && !marked[v]) marked[v] = 1, bad.push_back(v);
        }
      if (bad.empty() || round > 25) {
        // None is turned over any more; two can still go through each other.
        std::unordered_map<uint32_t, uint32_t> to;
        Mesh inside;
        std::vector<uint8_t> goes1;
        for (const uint32_t f : b.faces) {
          bool any = false;
          for (size_t k = 0; k < 3; ++k) {
            const uint32_t v = m.idx[size_t(f) * 3 + k];
            const auto put = to.emplace(v, uint32_t(to.size()));
            if (put.second)
              for (size_t c = 0; c < 3; ++c) inside.pos.push_back(float(double(m.pos[size_t(v) * 3 + c]) + way[v][c]));
            inside.idx.push_back(put.first->second), any = any || length(way[v]) > 1e-3;
          }
          goes1.push_back(any);
        }
        if (round && std::count(goes1.begin(), goes1.end(), uint8_t(1)) == 0) break;
        const std::vector<uint8_t> cross1 = crossingTriangles(inside.pos, inside.idx, &goes1);
        for (size_t i = 0; i < cross1.size(); ++i)
          for (size_t k = 0; k < 3 && cross1[i]; ++k)
            if (const uint32_t v = m.idx[size_t(b.faces[i]) * 3 + k]; what[v] == In && !marked[v]) marked[v] = 1, bad.push_back(v);
        // (what crossed before anything moved does so still: a few rounds, and no more)
        if (bad.empty() || ++late > 10) break;
      }
      for (int ring = 0; ring < 2; ++ring)
        for (size_t i = 0, n = bad.size(); i < n; ++i)
          for (const uint32_t w : next[bad[i]])
            if (what[w] == In && !marked[w] && length(plus(cornerOf(m, w), cornerOf(m, bad[i]), -1)) < 0.4) marked[w] = 1, bad.push_back(w);
      std::vector<V3> now(bad.size());
      tbb::parallel_for(size_t(0), bad.size(), [&](size_t i) {
        V3 sum{0, 0, 0};
        double all = 0;
        for (const uint32_t w : next[bad[i]]) {
          const double k = 1 / (0.05 + length(plus(cornerOf(m, w), cornerOf(m, bad[i]), -1)));
          sum = plus(sum, way[w], k), all += k;
        }
        now[i] = plus(times(way[bad[i]], 0.3), sum, all > 0 ? 0.7 / all : 0);
      });
      for (size_t i = 0; i < bad.size(); ++i) way[bad[i]] = now[i];
    }
  }
  // What is under the tape stays to the last bit: no triangle that comes there moves with a corner.
  if (!tape.empty()) {
    const auto off = [](const std::array<V3, 3>& t, const V3& p) {
      const V3 n = facingOf(t);
      double least = kFar;
      bool in = dot(n, n) > 0;
      for (size_t k = 0; k < 3; ++k) {
        const V3 e = plus(t[(k + 1) % 3], t[k], -1), d = plus(p, t[k], -1);
        least = std::min(least, length(plus(d, e, -std::clamp(dot(d, e) / std::max(dot(e, e), 1e-18), 0.0, 1.0)))), in = in && dot(cross(e, d), n) >= 0;
      }
      return in ? std::min(least, std::fabs(dot(plus(p, t[0], -1), unit(n)))) : least;
    };
    for (size_t f = 0; f < b.in.size(); ++f) {
      if (b.in[f] != 1 && b.in[f] != kRim) continue;
      const auto t = triangleOf(m, f);
      if (std::none_of(tape.begin(), tape.end(), [&](const TapeSpot& s) { return off(t, s.at) < s.r; })) continue;
      for (size_t k = 0; k < 3; ++k)
        if (what[m.idx[f * 3 + k]] != Top) way[m.idx[f * 3 + k]] = {0, 0, 0};
    }
  }
  // How much wall that is.
  for (const uint32_t f : b.faces) {
    const auto t = triangleOf(m, f);
    const V3 n = times(facingOf(t), turned ? -0.5 : 0.5);
    double sum = 0;
    for (size_t k = 0; k < 3; ++k) sum += dot(way[m.idx[size_t(f) * 3 + k]], n) / 3;
    if (by < 0 && sum > 0) pushed += sum;
  }
}

// ------------------------------------------------------------ what was drawn

/**
 * The part of a zone that a drawn line can take: what looks at the user, and small things inside the line that do not (the sides of
 * a groove, a handle). Where that ends the outline follows the edge there (lines).
 */
void drawnPart(const Mesh& m, bool turned, Zone& z, std::unordered_set<uint64_t>& lines, const std::function<double(const V3&)>& drawn, const std::function<bool(const V3&, const V3&)>& seen) {
  const size_t N = z.faces.size();
  std::vector<uint8_t> away(N, 0);
  std::vector<double> size(N, 0);
  tbb::parallel_for(size_t(0), N, [&](size_t i) {
    const auto t = triangleOf(m, z.faces[i]);
    const V3 n = facingOf(t);
    size[i] = length(n) / 2;
    away[i] = thin(t) || seen(times(plus(plus(t[0], t[1]), t[2]), 1.0 / 3), times(unit(n), turned ? -1 : 1)) ? 0 : 1;
  });
  std::unordered_map<uint64_t, uint32_t> first;
  Union with(N);
  std::vector<std::array<uint64_t, 3>> edges(N);
  for (uint32_t i = 0; i < N; ++i)
    for (size_t k = 0; k < 3; ++k) {
      edges[i][k] = edgeKey(m.idx[size_t(z.faces[i]) * 3 + k], m.idx[size_t(z.faces[i]) * 3 + (k + 1) % 3]);
      if (!away[i]) continue;
      const auto put = first.emplace(edges[i][k], i);
      if (!put.second) with.join(i, put.first->second);
    }
  std::vector<double> whole(N, 0);
  std::vector<uint8_t> out(N, 0);
  double inside = 0;
  for (uint32_t i = 0; i < N; ++i) {
    const auto t = triangleOf(m, z.faces[i]);
    const bool in = drawn(t[0]) > 0 && drawn(t[1]) > 0 && drawn(t[2]) > 0;
    if (!away[i]) {
      if (in) inside += size[i];
      continue;
    }
    whole[with.root(i)] += size[i], out[with.root(i)] |= !in;
  }
  std::vector<uint32_t> left;
  std::vector<uint64_t> cut;
  for (uint32_t i = 0; i < N; ++i)
    if (away[i] && (out[with.root(i)] || whole[with.root(i)] > std::max(3.0, 0.3 * inside))) z.in[z.faces[i]] = kOther, cut.insert(cut.end(), edges[i].begin(), edges[i].end());
    else left.push_back(z.faces[i]);
  z.faces = std::move(left), lines.insert(cut.begin(), cut.end());
}
/** The pieces of an area that come near the triangles that were picked. */
Soup touching(const Soup& s, const Near& picked) {
  const Welded w = weld(s);
  Union with(w.P.size());
  for (size_t i = 0; i < w.T.size(); i += 3) with.join(w.T[i], w.T[i + 1]), with.join(w.T[i], w.T[i + 2]);
  std::vector<uint8_t> on(w.P.size(), 0);
  for (uint32_t v = 0; v < w.P.size(); ++v)
    if (!on[with.root(v)] && picked.away(w.P[v], 0.05) < 0.03) on[with.root(v)] = 1;
  Soup out;
  for (size_t i = 0; i < w.T.size(); i += 3)
    if (on[with.root(w.T[i])]) out.insert(out.end(), {w.P[w.T[i]], w.P[w.T[i + 1]], w.P[w.T[i + 2]]});
  return out.empty() ? s : out;
}

}  // namespace

// ------------------------------------------------------------ what adds.cpp asks for

Way wayOut(const Soup& area, double by) {
  const double reach = reachFor(by);
  Gather g{reach / 9, {}, {}};
  for (size_t i = 0; i + 2 < area.size(); i += 3) g.add({area[i], area[i + 1], area[i + 2]});
  return wayFrom(std::make_shared<const Cloud>(g.done(reach)), std::make_shared<const Near>(area));
}

/**
 * An area as it was saved, laid on the body as it is now: an earlier step may have moved the body a
 * little under it. lost: which share of it is not there any more, or too far off.
 */
Soup layOn(const Mesh& body, const Soup& area, double& lost) {
  constexpr double kOff = 0.5;  // mm
  lost = 0;
  const double all = sizeOf(area);
  if (!(all > 0)) return area;
  const Boxes box{1};
  std::unordered_set<uint64_t> some;
  for (size_t i = 0; i + 2 < area.size(); i += 3)
    spread({area[i], area[i + 1], area[i + 2]}, 0.9, [&](const V3& p, double) {
      const auto c = box.at(p);
      for (int64_t x = c[0] - 1; x <= c[0] + 1; ++x)
        for (int64_t y = c[1] - 1; y <= c[1] + 1; ++y)
          for (int64_t w = c[2] - 1; w <= c[2] + 1; ++w) some.insert(Boxes::key(x, y, w));
    });
  // The same triangles again, if they are still there.
  const size_t F = body.faceCount();
  std::vector<uint8_t> close(F, 0);
  tbb::parallel_for(size_t(0), F, [&](size_t f) {
    const auto t = triangleOf(body, f);
    const auto c = box.at(times(plus(plus(t[0], t[1]), t[2]), 1.0 / 3));
    close[f] = some.count(Boxes::key(c[0], c[1], c[2])) ? 1 : 0;
  });
  Cloud middles;
  for (size_t f = 0; f < F; ++f)
    if (close[f]) {
      const auto t = triangleOf(body, f);
      middles.dots.push_back({times(plus(plus(t[0], t[1]), t[2]), 1.0 / 3), V3{0, 0, 0}, double(f)});
    }
  middles.sort(kOff);
  const size_t N = area.size() / 3;
  std::vector<uint32_t> same(N, kNone);
  std::vector<double> off(N, 0);
  tbb::parallel_for(size_t(0), N, [&](size_t i) {
    const std::array<V3, 3> t{area[i * 3], area[i * 3 + 1], area[i * 3 + 2]};
    const V3 n = facingOf(t);
    double least = kFar;
    middles.round(times(plus(plus(t[0], t[1]), t[2]), 1.0 / 3), [&](const Cloud::Dot& d, double) {
      const uint32_t f = uint32_t(d.size);
      const auto q = triangleOf(body, f);
      const V3 g = facingOf(q);
      const double a = length(n), b = length(g);
      if (std::fabs(a - b) > 0.1 * std::max(a, b) + 2e-4 || (std::min(a, b) > 1e-2 && std::fabs(dot(n, g)) < 0.95 * a * b)) return;  // (or the other way round: the body was inside out)
      for (size_t k = 0; k < 6; ++k) {
        double far = 0;
        for (size_t j = 0; j < 3; ++j) far = std::max(far, length(plus(t[j], q[k < 3 ? (j + k) % 3 : (5 + k - j) % 3], -1)));
        if (far < least || (far == least && f < same[i])) least = far, same[i] = f;
      }
    });
    if (!(least < kOff)) same[i] = kNone;
    off[i] = least;
  });
  double found = 0, most = 0;
  for (size_t i = 0; i < N; ++i)
    if (same[i] != kNone) found += length(facingOf({area[i * 3], area[i * 3 + 1], area[i * 3 + 2]})) / 2, most = std::max(most, off[i]);
  if (found > 0.9 * all) {
    lost = 1 - found / all;
    if (lost < 1e-6 && most < 2e-4) return area;
    std::sort(same.begin(), same.end());
    Soup out;
    for (size_t i = 0; i < N && same[i] != kNone; ++i)
      if (!i || same[i] != same[i - 1])
        for (const V3& p : triangleOf(body, same[i])) out.push_back(p);
    return out;
  }
  // Other triangles now: each corner to the nearest place.
  Soup near1;
  for (size_t f = 0; f < F; ++f) {
    bool any = close[f];
    const auto t = triangleOf(body, f);
    for (size_t k = 0; k < 3 && !any; ++k) {
      const auto c = box.at(t[k]);
      any = some.count(Boxes::key(c[0], c[1], c[2])) > 0;
    }
    if (!any && std::max({length(plus(t[1], t[0], -1)), length(plus(t[2], t[1], -1)), length(plus(t[0], t[2], -1))}) > 1)
      spread(t, 0.8, [&](const V3& p, double) { const auto c = box.at(p); any = any || some.count(Boxes::key(c[0], c[1], c[2])) > 0; });
    if (any) near1.insert(near1.end(), t.begin(), t.end());
  }
  if (near1.empty()) return lost = 1, Soup();
  const Near ground(near1);
  std::vector<uint8_t> good(N, 0);
  Soup out = area;
  tbb::parallel_for(size_t(0), N, [&](size_t i) {
    const std::array<V3, 3> t{area[i * 3], area[i * 3 + 1], area[i * 3 + 2]};
    const V3 n = unit(facingOf(t));
    const auto mid1 = ground.at(times(plus(plus(t[0], t[1]), t[2]), 1.0 / 3), kOff);
    if (!mid1 || std::fabs(dot(ground.facing(*mid1), n)) < 0.5) return;
    for (size_t k = 0; k < 3; ++k) {
      const auto hit = ground.at(t[k], kOff);
      if (!hit) return;
      out[i * 3 + k] = hit->point;
    }
    good[i] = length(facingOf({out[i * 3], out[i * 3 + 1], out[i * 3 + 2]})) > 0;
  });
  Soup left;
  for (size_t i = 0; i < N; ++i)
    if (good[i]) left.insert(left.end(), out.begin() + std::ptrdiff_t(i * 3), out.begin() + std::ptrdiff_t(i * 3 + 3));
  lost = std::max(0.0, 1 - sizeOf(left) / all);
  return left;
}

/**
 * The area to move, on the body's own surface: its outline clean, its triangles fine near it.
 * area: triangles that lie on the body, facing out. turned: the body is inside out. by: how far it will go.
 * drawn: how far a place lies inside of what the user drew himself with the brush or the lasso (below 0: outside of it), and seen: whether
 * a triangle there looks at him. Given on large triangles only: the outline is that very line then, as their teeth would hide it.
 */
Soup tidyArea(const Mesh& body, bool turned, const Soup& area, double by, double& along, const std::function<double(const V3&)>& drawn, const std::function<bool(const V3&, const V3&)>& seen) {
  std::map<Line, double> sharp;
  bool partly = false;
  Soup own = ownTriangles(body, turned, area, sharp, along, partly);
  const bool same = !own.empty();  // it is made of the body's own triangles
  if (!same) own = area;
  const auto near = std::make_unique<const Near>(own);
  const Rim rim = rimOf(own, sharp, *near);
  const Way way = wayOut(own, by);
  Mesh m = body;
  std::unordered_set<uint64_t> lines;
  // How large the teeth are: as the triangles along the outline, for half its length.
  double tooth = 0.5;
  bool line = false;  // the outline is the line that was drawn
  {
    std::set<Line> soft;
    for (const auto& e : rim.soft) soft.insert(lineOf(e[0], e[1]));

    std::vector<std::pair<double, double>> some;  // how large, and mm of outline
    double all = 0;
    for (size_t i = 0; i + 2 < own.size(); i += 3) {
      const std::array<V3, 3> t{own[i], own[i + 1], own[i + 2]};
      if (thin(t)) continue;
      for (size_t k = 0; k < 3; ++k)
        if (soft.count(lineOf(t[k], t[(k + 1) % 3]))) some.push_back({std::sqrt(1.15 * length(facingOf(t))), length(plus(t[(k + 1) % 3], t[k], -1))}), all += some.back().second;
    }
    std::sort(some.begin(), some.end());
    double sum = 0;
    for (const auto& q : some)
      if ((sum += q.second) >= all / 2) {
        tooth = std::clamp(q.first, 0.25, 4.0);
        break;
      }
  }
  if (drawn) line = true, tooth = 0.3;  // (a hand is not steady to a tenth of a millimetre)
  if (!line && rim.turns <= 1.6 && !partly) {
    // Clean already. Only its bending places get more triangles.
    Mesh a;
    const Welded w = weld(own);
    for (const V3& p : w.P)
      for (const double x : p) a.pos.push_back(float(x));
    a.idx = w.T;
    Zone z;
    z.in.assign(a.faceCount(), 1), z.faces.resize(a.faceCount());
    std::iota(z.faces.begin(), z.faces.end(), 0u);
    const double least = std::max(0.3, reachFor(by) / 12);
    refine(a, z, lines, [](const std::array<V3, 3>&, uint32_t) { return true; }, [&](uint32_t i, uint32_t j) { const V3 p = cornerOf(a, i), q = cornerOf(a, j); return length(plus(p, q, -1)) > least && length(plus(way(mid(p, q)), mid(way(p), way(q)), -1)) * std::fabs(by) > 0.02; }, 200000);
    Soup out;
    for (size_t f = 0; f < a.faceCount(); ++f) {
      const auto t = triangleOf(a, f);
      out.insert(out.end(), t.begin(), t.end());
    }
    return withoutCrumbs(out, way, true);
  }
  // Fine triangles along the outline.
  double round = 0;
  for (const auto& e : rim.soft) round += length(plus(e[0], e[1], -1));
  for (const auto& e : rim.hard) round += length(plus(e[0], e[1], -1));
  const double half = 2 * sizeOf(own) / std::max(round, 1e-9);  // (about half as wide as the area is)
  const double fine = line ? 0.2 : std::clamp(half / 8, 0.18, 0.35);
  const double kRound = std::clamp(1.5 * tooth, 3.0, 5.0);  // mm: how far beside the line its own distance counts
  double wide = kRound + 1;
  if (line)  // (triangles whose middle was outside of it are in it too, partly)
    for (size_t i = 0; i + 2 < own.size(); i += 3) wide = std::max(wide, std::min(15.0, std::max({length(plus(own[i], own[i + 1], -1)), length(plus(own[i + 1], own[i + 2], -1)), length(plus(own[i + 2], own[i], -1))})));
  Zone z = zoneOf(m, turned, own, *near, way, wide, line);
  if (line) rimsApart(m, turned, z, *near, way, nullptr), drawnPart(m, turned, z, lines, drawn, seen);
  std::unique_ptr<const Near> ground;
  {
    Soup s;
    for (const uint32_t f : z.faces)
      for (const V3& p : triangleOf(m, f)) s.push_back(p);
    if (s.empty()) return own;
    ground = std::make_unique<const Near>(s);
  }
  if (!line) {
    std::unordered_map<uint64_t, uint8_t> use;
    std::map<Line, bool> hard;
    for (const auto& e : rim.hard) hard[lineOf(e[0], e[1])] = true;
    for (const uint32_t f : z.faces)
      for (size_t k = 0; k < 3; ++k) {
        const uint32_t a = m.idx[size_t(f) * 3 + k], b = m.idx[size_t(f) * 3 + (k + 1) % 3];
        if (hard.count(lineOf(cornerOf(m, a), cornerOf(m, b)))) lines.insert(edgeKey(a, b));
      }
  }
  Cloud edge;
  for (const auto& e : rim.soft) {
    const double l = length(plus(e[1], e[0], -1));
    const int n = std::max(1, int(std::ceil(l / 0.5)));
    for (int i = 0; i <= n; ++i) edge.dots.push_back({plus(e[0], plus(e[1], e[0], -1), double(i) / n), V3{0, 0, 0}, 1});
  }
  edge.sort(6);
  Even even2(m, z, body);
  if (line) refine(m, z, lines, [](const std::array<V3, 3>&, uint32_t) { return true; }, [&](uint32_t i, uint32_t j) {
    const V3 p = cornerOf(m, i), q = cornerOf(m, j);
    const double l = length(plus(p, q, -1));
    if (l <= fine) return false;
    double far2 = std::fabs(drawn(mid(p, q)));
    if (l > 2) for (double t = 1; t < l; t += 1) far2 = std::min(far2, std::fabs(drawn(plus(p, plus(q, p, -1), t / l))) + l / 2);
    return l > fine + 0.3 * std::max(0.0, far2 - l / 2 - 2.2);
  }, 600000, [&] { even2.share([](uint32_t) {}, [](uint32_t) { return false; }); }, nullptr, [&](uint32_t i, uint32_t j) { return length(plus(cornerOf(m, i), cornerOf(m, j), -1)) < 60; });
  else refine(m, z, lines, [](const std::array<V3, 3>&, uint32_t) { return true; }, [&](uint32_t i, uint32_t j) {
    const V3 p = cornerOf(m, i), q = cornerOf(m, j);
    const double l = length(plus(p, q, -1));
    if (l <= fine) return false;
    double far2 = 36;
    edge.round(mid(p, q), [&](const Cloud::Dot&, double d) { far2 = std::min(far2, d); });
    return l > fine + 0.3 * std::max(0.0, std::sqrt(far2) - l / 2 - 2.2);
  }, 600000);
  std::vector<uint8_t> in(z.faces.size(), 0);
  if (!line) tbb::parallel_for(size_t(0), in.size(), [&](size_t i) {
    const auto t = triangleOf(m, z.faces[i]);
    const V3 n = times(unit(facingOf(t)), turned ? -1 : 1);
    const V3 c = times(plus(plus(t[0], t[1]), t[2]), 1.0 / 3);
    const auto hit = near->at(c, same ? 0.02 : 0.15);
    if (!hit) return;
    // (over or under the area, not beside it)
    const V3 g = near->facing(*hit), d = plus(c, hit->point, -1);
    in[i] = dot(n, g) > (same && !thin(t) ? 0.9 : -0.2) && length(plus(d, g, -dot(d, g))) < 0.02 ? 1 : 0;
  });
  const Warm w = warmOf(m, z.faces, in, lines);
  std::vector<double> size(z.faces.size());
  for (size_t i = 0; i < size.size(); ++i) size[i] = length(facingOf(triangleOf(m, z.faces[i]))) / 2;
  double picked = 0;
  for (size_t v = 0; v < w.n; ++v) picked += w.start[v] * w.size[v];
  // Spread a little first: the points and notches of single triangles go. The outline lies where the
  // area keeps its size.
  std::vector<double> u;
  if (line) {
    u.assign(w.n, -1);
    std::vector<uint32_t> spot(w.n, 0);
    for (size_t i = 0; i < w.of.size(); ++i) spot[w.of[i]] = m.idx[size_t(z.faces[i / 3]) * 3 + i % 3];
    tbb::parallel_for(size_t(0), w.n, [&](size_t v) { u[v] = drawn(cornerOf(m, spot[v])); });
  } else u = spreadWarmth(w, w.start, std::clamp(0.6 * tooth, 0.25, std::clamp(0.35 * half, 0.25, 0.7)));
  double lo = 0.2, hi = 0.8;
  for (int again = 0; again < 10; ++again) {
    const double l = (lo + hi) / 2;
    (sizeWarmer(size, w, u, l) > picked ? lo : hi) = l;
  }
  const double level = line ? 0 : (lo + hi) / 2;
  const Part rough = moreThan(m, z.faces, w, u, level);
  stopPoint();
  // Then the outline itself, made a clean line, and the surface cut along that.
  std::vector<V3> spots(w.n);
  std::vector<uint8_t> held(w.n, 0);  // places on a line of the car: in or out as they are
  for (size_t i = 0; i < z.faces.size(); ++i)
    for (size_t k = 0; k < 3; ++k) {
      const uint32_t a = m.idx[size_t(z.faces[i]) * 3 + k], b = m.idx[size_t(z.faces[i]) * 3 + (k + 1) % 3];
      spots[w.of[i * 3 + k]] = cornerOf(m, a);
      if (lines.count(edgeKey(a, b))) held[w.of[i * 3 + k]] = held[w.of[i * 3 + (k + 1) % 3]] = 1;
    }
  std::vector<std::vector<V3>> rims;
  Cloud marks;  // size: which place of all of them
  std::vector<std::pair<uint32_t, uint32_t>> mark;
  for (const std::vector<V3>& r : rough.rims) {
    rims.push_back(cleanLine(r, tooth, [&](const V3& p) { const auto h = ground->at(p, 2); return h ? h->point : p; }, [&](const V3& p) { return unit(way(p)); }));
    std::vector<V3>& q = rims.back();
    if (q.size() < 2) continue;
    const bool closed = length(plus(q.front(), q.back(), -1)) < 1e-9;
    std::vector<V3> fine1{q[0]};
    for (size_t i = 1; i < q.size(); ++i) {
      const int n = std::max(1, int(std::ceil(length(plus(q[i], q[i - 1], -1)) / 0.2)));
      for (int k = 1; k <= n; ++k) fine1.push_back(plus(q[i - 1], plus(q[i], q[i - 1], -1), double(k) / n));
    }
    q = std::move(fine1);
    for (uint32_t i = 0; i < q.size() - (closed ? 1 : 0); ++i) marks.dots.push_back({q[i], V3{0, 0, 0}, double(mark.size())}), mark.push_back({uint32_t(rims.size() - 1), i});
  }
  marks.sort(kRound);
  // Bits of the surface that lines of the car part from the outline are in or out as a whole.
  Union sheet1(w.n);
  std::vector<uint8_t> cut(w.n, 0);
  for (const auto& e : w.beside) sheet1.join(e.first, e.second);
  for (const auto& e : w.beside)
    if ((u[e.first] > level) != (u[e.second] > level)) cut[sheet1.root(e.first)] = 1;
  for (uint32_t v = 0; v < w.n; ++v) cut[v] = cut[sheet1.root(v)];
  std::vector<double> far(w.n);
  tbb::parallel_for(size_t(0), w.n, [&](size_t v) {
    const bool in1 = u[v] > level;
    far[v] = in1 ? kRound : -kRound;
    if (!cut[v]) return;
    double least = kRound * kRound;
    uint32_t best = kNone;
    marks.round(spots[v], [&](const Cloud::Dot& d, double l) {
      const uint32_t i = uint32_t(d.size);
      if (l < least || (l == least && i < best)) least = l, best = i;
    });
    if (best == kNone) return;
    const std::vector<V3>& q = rims[mark[best].first];
    const bool closed = length(plus(q.front(), q.back(), -1)) < 1e-9;
    const size_t n = q.size() - 1, i = mark[best].second;  // n lines
    // The nearest place on the two lines that meet there, and which side of them this is.
    double near1 = kFar;
    V3 to{0, 0, 0}, side{0, 0, 0};
    bool end = false;
    const V3 out = times(unit(way(spots[v])), turned ? -1 : 1);
    const auto look = [&](size_t a) {
      const V3 e = plus(q[a + 1], q[a], -1), d = plus(spots[v], q[a], -1);
      const double t = std::clamp(dot(d, e) / std::max(dot(e, e), 1e-18), 0.0, 1.0);
      const V3 c = plus(d, e, -t);
      const double l = length(c);
      const V3 s = unit(cross(out, e));
      const bool last = !closed && ((a == 0 && t <= 0) || (a + 1 == n && t >= 1));
      if (std::fabs(l - near1) < 1e-9) side = plus(side, s), end = end && last;
      else if (l < near1) near1 = l, to = c, side = s, end = last;
    };
    if (closed || i > 0) look((i + n - 1) % n);
    if (closed || i < n) look(i % n);
    bool left = end || held[v] ? in1 : dot(to, side) > 0;
    // (the clean line lies near the rough one: what is further off, or stands over it, is as it was)
    if (left != in1 && (near1 > 1.2 * tooth + 0.3 || std::fabs(dot(to, out)) > 0.5 * near1 + 0.05)) left = in1;
    far[v] = std::max(near1, held[v] ? 1e-3 : 0.0) * (left ? 1 : -1);
  });
  const Part best = moreThan(m, z.faces, w, far, 0);
  if (best.tris.empty()) return own;
  Soup out = withoutCrumbs(best.tris, way);
  if (line) out = touching(out, *near);
  if (turned)
    for (size_t i = 0; i + 2 < out.size(); i += 3) std::swap(out[i + 1], out[i + 2]);
  return out;
}

/**
 * The body made ready for a soft move. back: the same body, with more triangles where it will bend.
 * way: per corner of it, how far it goes. deep: the same at any place near the area. moving: the
 * triangles of the outside that move. thick: how thick the wall is, from just before a place of the outside
 * this way in (none: a body without a wall); keep: how thick it stays. pushed: mm3 the inside went in for that.
 */
Mesh softMove(const Mesh& body, bool turned, const Soup& area, double by, double soft, const Tape& tape, std::vector<V3>& way, std::function<V3(const V3&)>& deep, std::vector<uint32_t>& moving, const Thick& thick, double keep, double& pushed) {
  const double fine = std::clamp(soft / 9, soft < 0.5 ? 0.05 : 0.1, 0.5), reach = soft * 1.5 + 0.5, ring = soft / 2;
  const auto near = std::make_shared<const Near>(area);
  const Way own = wayOut(area, by);
  constexpr double kFree = 0.35;  // mm round the tape where nothing moves either: as long as an edge there
  const double off = std::clamp(soft, 0.5, 2.0);
  Mesh m = body;
  Zone z = zoneOf(m, turned, area, *near, own, thick ? std::max(reach, soft + keep + 1) : reach, true);
  if (thick) rimsApart(m, turned, z, *near, own, thick);
  const auto facing = [turned](const std::array<V3, 3>& t) {
    std::array<V3, 3> q = t;
    if (turned) std::swap(q[1], q[2]);
    return q;
  };
  // Which way: the area and the panel round it, but not what stands square to it.
  const double wide = reachFor(by), gap = std::clamp(soft / 16, 0.03, 0.4);
  Way all;
  auto round = std::make_shared<Cloud>(), blend = std::make_shared<Cloud>();
  {
    Gather go{wide / 9, {}, {}}, look{0.12, {}, {}};
    for (size_t i = 0; i + 2 < z.other.size(); i += 3) look.add(facing({z.other[i], z.other[i + 1], z.other[i + 2]}));
    const double see = 1;
    for (const uint32_t f : z.faces) {
      const auto t = facing(triangleOf(m, f));
      const V3 n = unit(facingOf(t));
      if (!(dot(n, n) > 0)) continue;
      // (large triangles bit by bit)
      const auto hit = near->at(times(plus(plus(t[0], t[1]), t[2]), 1.0 / 3));
      const double k = !hit ? 0 : hit->distance < 1e-3 ? 1 : ease((dot(n, unit(own(hit->point))) - 0.2) / 0.4);
      go.add(t, k);
      if (!hit || dot(n, unit(own(hit->point))) > -0.25) look.add(t);  // (not the underside of a handle)
    }
    all = wayFrom(std::make_shared<const Cloud>(go.done(wide)), near);
    *round = look.done(see);
  }
  // How far each place goes along: 1 in the area, 0 from `soft` beside it on, and the same smooth
  // bend all round, also where two sides of the outline are near each other: the area made wider
  // by half the edge, then spread out evenly over as much.
  {
    for (const uint32_t f : z.faces) {
      const auto t = facing(triangleOf(m, f));
      spread(t, gap, [&](const V3& p, double size) { blend->dots.push_back({p, V3{0, 0, 0}, size}); });
    }
    tbb::parallel_for(size_t(0), blend->dots.size(), [&](size_t i) {
      Cloud::Dot& d = blend->dots[i];
      d.n[0] = std::clamp(0.5 - (near->away(d.p, reach) - ring) / gap, 0.0, 1.0);
    });
    blend->sort(ring);
  }
  auto hold = std::make_shared<std::unique_ptr<TapeHold>>();
  if (!tape.empty()) {
    Tape more = tape;
    for (TapeSpot& s : more) s.r += kFree;
    *hold = std::make_unique<TapeHold>(more, off);
  }
  const auto share = [=](const V3& p) {
    const double away = near->away(p, reach);
    if (away >= soft + gap) return 0.0;
    double k = 1;
    if (away > 1e-3) {
      const double r2 = ring * ring;
      double sum = 0, on = 0;
      blend->round(p, [&](const Cloud::Dot& d, double l) {
        double q = 1 - l / r2;
        q *= q * d.size, sum += q, on += q * d.n[0];
      });
      k = sum > 0 ? on / sum : 0;
      // What faces away from the area is the other side of the wall: it stays.
      const auto hit = near->at(p);
      const V3 n = unit(middleFacing(*round, p));
      if (hit) k *= ease((dot(n, unit(own(hit->point))) - 0.05) / 0.4);
    }
    return *hold ? k * (*hold)->at(p[0], p[1], p[2]) : k;
  };
  deep = [=](const V3& p) { return times(all(p), by * share(p)); };
  // How far the corners go, and how far they lie from the area, once for each.
  std::vector<V3> goes;
  std::vector<double> beside;
  std::vector<uint8_t> step;  // on a hairline step: the two sides of it must bend alike, or they go through each other
  Even even2(m, z, body);
  const auto ready = [&] {
    const size_t was = goes.size();
    goes.resize(m.vertexCount()), beside.resize(m.vertexCount(), kFar);
    std::vector<uint8_t> asked(m.vertexCount(), 0);
    step.assign(m.vertexCount(), 0);
    for (const uint32_t f : z.faces)
      if (thin(triangleOf(m, f)))
        for (size_t k = 0; k < 3; ++k) step[m.idx[size_t(f) * 3 + k]] = 1;
    even2.share([](uint32_t) {}, [](uint32_t) { return false; });
    for (const uint32_t f : z.faces)
      for (size_t k = 0; k < 3; ++k) asked[m.idx[size_t(f) * 3 + k]] = 1;
    tbb::parallel_for(was, goes.size(), [&](size_t v) {
      if (!asked[v]) return;
      const V3 p = cornerOf(m, uint32_t(v));
      beside[v] = near->away(p, reach);
      goes[v] = beside[v] < soft + gap ? deep(p) : V3{0, 0, 0};
    });
  };
  std::unordered_set<uint64_t> lines;
  refine(m, z, lines, [&](const std::array<V3, 3>& t, uint32_t) {
    // (a large one may come near with its middle only, or not at all)
    const double l = std::max({length(plus(t[1], t[0], -1)), length(plus(t[2], t[1], -1)), length(plus(t[0], t[2], -1))});
    if (l < 1) return true;
    const double step = std::max(0.4, l / 60);
    double least = kFar;
    spread(t, step, [&](const V3& p, double) { least = std::min(least, near->away(p, std::min(least, soft + step))); });
    return least < soft + 0.75 * step;
  }, [&](uint32_t i, uint32_t j) {
    const V3 p = cornerOf(m, i), q = cornerOf(m, j);
    const double l = length(plus(p, q, -1));
    if (l <= std::min(fine, 0.35)) return false;
    const V3 c = mid(p, q);
    const double away = near->away(c, reach + l) - l / 2;
    if (away > soft) return false;
    double here = kFar;
    for (const TapeSpot& s : tape) here = std::min(here, kFree + 0.5 * std::max(0.0, std::fabs(length(plus(c, s.at, -1)) - s.r) - l / 2 - off));
    if (l > here) return true;
    if (l <= fine) return false;
    const double bent = length(plus(deep(c), mid(goes[i], goes[j]), -1));
    // (in the soft edge: fine where it bends, longer along it. A bend of 5 degrees shows.)
    constexpr double kOn = 0.013;  // (the area has the car's hairline steps closed: it can lie as far off as those)
    if (beside[i] > kOn || beside[j] > kOn || near->away(c, reach) > kOn) return l > 2 * fine || bent > (step[i] && step[j] ? (soft < 0.5 ? 0.01 : 0.001) : 0.01 * l);
    return l > std::max(fine, wide / 10) && bent > 0.01;
  }, 900000, ready, nullptr, [&](uint32_t i, uint32_t j) {
    const V3 p = cornerOf(m, i), q = cornerOf(m, j);
    const double l = length(plus(p, q, -1));
    for (double t = 0;;) {
      const double d = near->away(plus(p, plus(q, p, -1), t / l), l + soft + 1);
      if (d < soft + 1 || l < 8) return true;
      if (t >= l) return false;
      t = std::min(l, t + std::max(d - soft - 1, 0.2));
    }
  });
  // How far every corner goes.
  std::vector<uint8_t> used(m.vertexCount(), 0);
  for (const uint32_t f : z.faces)
    for (size_t k = 0; k < 3; ++k) used[m.idx[size_t(f) * 3 + k]] = 1;
  if (!thick && !z.other.empty()) {
    // (a corner the other side of the wall shares does not move)
    const Near far(z.other);
    tbb::parallel_for(size_t(0), used.size(), [&](size_t v) {
      if (used[v] && near->away(cornerOf(m, uint32_t(v)), 1e-3) >= 1e-3 && far.away(cornerOf(m, uint32_t(v)), 1e-5) < 1e-5) used[v] = 0;
    });
  }
  way.assign(m.vertexCount(), V3{0, 0, 0});
  tbb::parallel_for(size_t(0), used.size(), [&](size_t v) {
    if (used[v]) way[v] = v < goes.size() ? goes[v] : deep(cornerOf(m, uint32_t(v)));
  });
  moving.clear();
  for (const uint32_t f : z.faces)
    if (std::max({length(way[m.idx[size_t(f) * 3]]), length(way[m.idx[size_t(f) * 3 + 1]]), length(way[m.idx[size_t(f) * 3 + 2]])}) > 1e-6) moving.push_back(f);
  std::sort(moving.begin(), moving.end());
  pushed = 0;
  if (thick) {
    std::vector<uint8_t> kind(m.faceCount(), 0);
    for (size_t f = 0; f < kind.size(); ++f) kind[f] = z.in[f] == kRim ? kRim : 0;
    for (const uint32_t f : z.faces) kind[f] = 1;
    const auto held = [hold](const V3& p) { return *hold ? (*hold)->at(p[0], p[1], p[2]) : 1.0; };
    behindMove(body, m, turned, kind, *near, by, soft, all, deep, true, thick, keep, held, tape, way, pushed);
  }
  return m;
}

/**
 * The same body with its inside pushed in where a sunk area with a hard edge will leave less than `keep` of the wall. The outside stays:
 * it is cut away later. pushed: mm3.
 */
Mesh wallBehind(const Mesh& body, bool turned, const Soup& area, double by, const Tape& tape, const Thick& thick, double keep, double& pushed) {
  const Near near(area);
  const Way way = wayOut(area, by);
  Mesh m = body;
  Zone z = zoneOf(m, turned, area, near, way, 2 * std::fabs(by) + keep + 2, true);
  rimsApart(m, turned, z, near, way, thick);
  std::vector<uint8_t> kind = z.in;
  std::vector<V3> goes(m.vertexCount(), V3{0, 0, 0});
  std::unique_ptr<TapeHold> hold;
  if (!tape.empty()) hold = std::make_unique<TapeHold>(tape, 0.5);
  behindMove(body, m, turned, kind, near, by, 0, way, [&](const V3& p) { return near.away(p, 0.01) < 2e-3 ? times(way(p), by) : V3{0, 0, 0}; }, false, thick, keep, [&](const V3& p) { return hold ? hold->at(p[0], p[1], p[2]) : 1.0; }, tape, goes, pushed);
  std::vector<uint8_t> may(m.vertexCount(), 0);
  for (size_t v = 0; v < goes.size(); ++v) {
    may[v] = v >= body.vertexCount() || length(goes[v]) > 0;
    for (size_t k = 0; k < 3; ++k)
      if (goes[v][k] != 0) m.pos[v * 3 + k] = float(double(m.pos[v * 3 + k]) + goes[v][k]);
  }
  settle(m, may);
  return m;
}

/** Moved: every corner of a body from softMove as far as it goes. first: how many corners the body had before. */
void moveAll(Mesh& m, const std::vector<V3>& way, size_t first) {
  std::vector<uint8_t> may(m.vertexCount(), 0);
  for (size_t v = 0; v < may.size(); ++v) {
    may[v] = v >= first || length(way[v]) > 0;
    for (size_t k = 0; k < 3; ++k)
      if (way[v][k] != 0) m.pos[v * 3 + k] = float(double(m.pos[v * 3 + k]) + way[v][k]);
  }
  settle(m, may);
}

}  // namespace raising
}  // namespace anvil
