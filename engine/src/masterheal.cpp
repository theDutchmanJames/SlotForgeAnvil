// The Master Hollow's clean finish: see masterheal.h.
//
// A model can cross itself, and exact cuts rounded to the mesh's own precision can fold a
// hairline over. Each such spot is made again in boxes half a wall wide: what is inside
// and outside there is asked of the winding number, a fine surface is laid round it, and
// it is swapped in for the old one. The rest of the body keeps its own triangles.
#include "masterheal.h"

#include <tbb/parallel_for.h>
#include <tbb/parallel_sort.h>

#include <algorithm>
#include <array>
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <map>
#include <numeric>
#include <random>
#include <set>
#include <unordered_map>
#include <vector>

#include "bvh.h"
#include "mastergrid.h"
#include "stoplong.h"
#include "winding.h"

#undef near  // (Windows' own headers, which TBB brings along)
#undef far
#undef small

namespace anvil {
namespace master {

using manifold::Manifold;
using manifold::MeshGL64;

namespace {

using Cell = std::array<int, 3>;

// The edges with more than two triangles, by their middles.
std::vector<Vec> crowdedEdges(const Mesh& m) {
  std::vector<uint64_t> e;
  e.reserve(m.idx.size());
  for (size_t f = 0; f < m.faceCount(); ++f)
    for (int k = 0; k < 3; ++k) {
      const uint64_t a = m.idx[f * 3 + k], b = m.idx[f * 3 + (k + 1) % 3];
      e.push_back(std::min(a, b) << 32 | std::max(a, b));
    }
  std::sort(e.begin(), e.end());
  std::vector<Vec> out;
  for (size_t i = 0; i < e.size();) {
    size_t j = i;
    while (j < e.size() && e[j] == e[i]) ++j;
    if (j - i > 2) out.push_back((cornerOf(m, e[i] >> 32) + cornerOf(m, e[i] & 0xffffffffu)) * 0.5);
    i = j;
  }
  return out;
}

// Where edge ab runs through the inside of triangle ABC (n its unit normal, twice its area
// at least 1e-9): the point, if it does so by more than a rounding error.
bool runsThrough(const Vec& a, const Vec& b, const Vec& A, const Vec& B, const Vec& C, const Vec& n, Vec& at) {
  const double d1 = dot(a - A, n), d2 = dot(b - A, n);
  if (d1 * d2 >= 0 || std::min(std::fabs(d1), std::fabs(d2)) < 1e-6) return false;
  at = a + (b - a) * (d1 / (d1 - d2));
  return dot(cross(B - A, at - A), n) > 0 && dot(cross(C - B, at - B), n) > 0 && dot(cross(A - C, at - C), n) > 0;
}

// Two triangles lying in one plane, one on the other.
bool lieOnEachOther(const std::array<Vec, 3>& s, const std::array<Vec, 3>& t) {
  const Vec m = cross(s[1] - s[0], s[2] - s[0]), n = cross(t[1] - t[0], t[2] - t[0]);
  const double lm = length(m), ln = length(n);
  if (lm < 1e-9 || ln < 1e-9 || std::fabs(dot(m, n)) < 0.999999 * lm * ln) return false;
  const auto slim = [](const std::array<Vec, 3>& q, double twice) { return twice / std::max({length(q[1] - q[0]), length(q[2] - q[1]), length(q[0] - q[2])}) < 1.5e-3; };
  if (slim(s, lm) || slim(t, ln)) return false;
  const auto &small = lm < ln ? s : t, &large = lm < ln ? t : s;
  const Vec c = (small[0] + small[1] + small[2]) * (1.0 / 3), q = nearestOnTriangle(c, large[0], large[1], large[2]);
  return length(c - q) < 1.5e-6;
}

// A place where the surface is not in order: triangle a crosses b or lies on it, or (a = b) has no size.
struct Tangle {
  uint32_t a, b;
  Vec at;
};

// Every one of them. (crossingTriangles leaves pairs with a common corner out: right for a
// model as it came, not for what cuts leave, where a sliver folds over its neighbour.)
std::vector<Tangle> tangles(const Mesh& m) {
  struct Box {
    float lo[3], hi[3];
    uint32_t f;
  };
  const uint32_t F = uint32_t(m.faceCount());
  std::vector<Box> box(F);
  parallelFor(uint32_t(0), F, [&](uint32_t f) {
    box[f].f = f;
    for (int k = 0; k < 3; ++k) {
      const float a = m.pos[size_t(m.idx[size_t(f) * 3]) * 3 + k], b = m.pos[size_t(m.idx[size_t(f) * 3 + 1]) * 3 + k], c = m.pos[size_t(m.idx[size_t(f) * 3 + 2]) * 3 + k];
      box[f].lo[k] = std::min({a, b, c}), box[f].hi[k] = std::max({a, b, c});
    }
  });
  tbb::parallel_sort(box.begin(), box.end(), [](const Box& a, const Box& b) { return a.lo[0] != b.lo[0] ? a.lo[0] < b.lo[0] : a.f < b.f; });
  std::vector<std::vector<Tangle>> part((F + 1023) / 1024);
  parallelFor(size_t(0), part.size(), [&](size_t c) {
    const auto cornersOf = [&](uint32_t f) { return std::array<Vec, 3>{cornerOf(m, m.idx[size_t(f) * 3]), cornerOf(m, m.idx[size_t(f) * 3 + 1]), cornerOf(m, m.idx[size_t(f) * 3 + 2])}; };
    const auto edgeThrough = [&](uint32_t f, uint32_t g, const std::array<Vec, 3>& s, const std::array<Vec, 3>& t, Vec& at) {
      const uint32_t *u = &m.idx[size_t(f) * 3], *v = &m.idx[size_t(g) * 3];
      const auto of = [&](uint32_t q) { return q == v[0] || q == v[1] || q == v[2]; };
      Vec n = cross(t[1] - t[0], t[2] - t[0]);
      const double l = length(n);
      if (l < 1e-9) return false;
      n = n * (1 / l);
      for (int e = 0; e < 3; ++e)
        if (!of(u[e]) && !of(u[(e + 1) % 3]) && runsThrough(s[e], s[(e + 1) % 3], t[0], t[1], t[2], n, at)) return true;
      return false;
    };
    for (size_t i = c * 1024; i < std::min(size_t(F), (c + 1) * 1024); ++i) {
      const Box& a = box[i];
      const auto s = cornersOf(a.f);
      if (length(cross(s[1] - s[0], s[2] - s[0])) < 2e-10) part[c].push_back({a.f, a.f, (s[0] + s[1] + s[2]) * (1.0 / 3)});
      for (size_t j = i + 1; j < F && box[j].lo[0] <= a.hi[0]; ++j) {
        const Box& b = box[j];
        if (b.lo[1] > a.hi[1] || b.hi[1] < a.lo[1] || b.lo[2] > a.hi[2] || b.hi[2] < a.lo[2]) continue;
        const auto t = cornersOf(b.f);
        Vec at = (t[0] + t[1] + t[2]) * (1.0 / 3);
        if (edgeThrough(a.f, b.f, s, t, at) || edgeThrough(b.f, a.f, t, s, at) || lieOnEachOther(s, t)) part[c].push_back({a.f, b.f, at});
      }
    }
  });
  std::vector<Tangle> out;
  for (const auto& p : part) out.insert(out.end(), p.begin(), p.end());
  return out;
}

Manifold solidOf(const Mesh& m) {
  MeshGL64 gl;
  gl.numProp = 3;
  gl.vertProperties.assign(m.pos.begin(), m.pos.end());
  gl.triVerts.assign(m.idx.begin(), m.idx.end());
  const Manifold s(gl);
  return s.Status() == Manifold::Error::NoError ? s : Manifold();
}

}  // namespace

Trouble troubleOf(const Mesh& m) {
  Trouble t;
  const std::vector<Tangle> all = tangles(m);
  t.crossing = all.size();
  for (const Tangle& q : all) t.spots.push_back(q.at), t.faces.push_back(q.a), t.faces.push_back(q.b);
  const auto e = crowdedEdges(m);
  t.crowded = e.size();
  t.spots.insert(t.spots.end(), e.begin(), e.end());
  return t;
}

Healed healOnce(const Manifold& body, const Mesh& m, const Trouble& trouble, double cell, double h, double shift) {
  Healed out;
  if (body.IsEmpty()) return out;
  const std::vector<Vec>& spots = trouble.spots;
  // the boxes: each spot's, and its neighbours' where it lies near their side
  const Vec o{0.0037 + shift, 0.0071 + shift, 0.0013 + shift};
  const double near = 0.36 * cell;
  const auto cellAt = [&](const Vec& p) { return Cell{int(std::floor((p.x - o.x) / cell)), int(std::floor((p.y - o.y) / cell)), int(std::floor((p.z - o.z) / cell))}; };
  std::set<Cell> cells;
  for (const Vec& x : spots)
    for (int k = 0; k < 8; ++k) cells.insert(cellAt(x + Vec{k & 1 ? near : -near, k & 2 ? near : -near, k & 4 ? near : -near}));
  if (cells.empty()) return out;
  const WindingNumber round(m.pos, m.idx, 2.2);
  // the true surface there: small pieces with material on one side only
  Cell from = *cells.begin(), to = from;
  for (const Cell& c : cells)
    for (int k = 0; k < 3; ++k) from[k] = std::min(from[k], c[k] - 1), to[k] = std::max(to[k], c[k] + 1);
  const size_t nx = size_t(to[0] - from[0] + 1), ny = size_t(to[1] - from[1] + 1), nz = size_t(to[2] - from[2] + 1);
  std::vector<uint8_t> wide(nx * ny * nz, 0);  // the boxes and all round them
  const auto place = [&](int x, int y, int z) -> uint8_t& { return wide[(size_t(x - from[0]) * ny + size_t(y - from[1])) * nz + size_t(z - from[2])]; };
  for (const Cell& c : cells)
    for (int x = -1; x < 2; ++x)
      for (int y = -1; y < 2; ++y)
        for (int z = -1; z < 2; ++z) place(c[0] + x, c[1] + y, c[2] + z) = 1;
  Mesh skin;
  {
    struct Piece {
      Vec a, b, c, n;
    };
    std::vector<Piece> all;
    std::vector<std::array<Vec, 3>> stack;
    const double tiny = 0.24 * cell;
    for (size_t f = 0; f < m.faceCount(); ++f) {
      const Vec a = cornerOf(m, m.idx[f * 3]), b = cornerOf(m, m.idx[f * 3 + 1]), c = cornerOf(m, m.idx[f * 3 + 2]);
      const Vec n = unit(cross(b - a, c - a));
      if (dot(n, n) < 0.5) continue;
      stack.push_back({a, b, c});
      while (!stack.empty()) {
        const auto q = stack.back();
        stack.pop_back();
        const Cell lo = cellAt({std::min({q[0].x, q[1].x, q[2].x}), std::min({q[0].y, q[1].y, q[2].y}), std::min({q[0].z, q[1].z, q[2].z})});
        const Cell hi = cellAt({std::max({q[0].x, q[1].x, q[2].x}), std::max({q[0].y, q[1].y, q[2].y}), std::max({q[0].z, q[1].z, q[2].z})});
        bool meets = false;
        for (int x = std::max(lo[0], from[0]); x <= std::min(hi[0], to[0]) && !meets; ++x)
          for (int y = std::max(lo[1], from[1]); y <= std::min(hi[1], to[1]) && !meets; ++y)
            for (int z = std::max(lo[2], from[2]); z <= std::min(hi[2], to[2]) && !meets; ++z) meets = place(x, y, z) != 0;
        if (!meets) continue;
        const double l[3] = {length(q[1] - q[0]), length(q[2] - q[1]), length(q[0] - q[2])};
        const int k = l[0] >= l[1] && l[0] >= l[2] ? 0 : l[1] >= l[2] ? 1 : 2;
        if (l[k] > tiny) {
          const Vec mid = (q[k] + q[(k + 1) % 3]) * 0.5;
          stack.push_back({q[k], mid, q[(k + 2) % 3]});
          stack.push_back({mid, q[(k + 1) % 3], q[(k + 2) % 3]});
        } else all.push_back({q[0], q[1], q[2], n});
      }
    }
    std::vector<uint8_t> ok(all.size());
    const double step = 0.008 * cell;
    parallelFor(size_t(0), all.size(), [&](size_t i) {
      const Vec p = (all[i].a + all[i].b + all[i].c) * (1.0 / 3), n = all[i].n * step;
      ok[i] = (round.at(arr(p + n)) > 0.5) != (round.at(arr(p - n)) > 0.5);
    });
    for (size_t i = 0; i < all.size(); ++i) {
      if (!ok[i]) continue;
      for (const Vec& q : {all[i].a, all[i].b, all[i].c}) {
        skin.idx.push_back(uint32_t(skin.vertexCount()));
        skin.pos.insert(skin.pos.end(), {float(q.x), float(q.y), float(q.z)});
      }
    }
  }
  if (skin.idx.empty()) return out;
  const MeshBVH tree(skin.pos, skin.idx);
  // boxes that touch are done together
  std::vector<std::vector<Cell>> groups;
  std::set<Cell> left = cells;
  while (!left.empty()) {
    std::vector<Cell> stack{*left.begin()}, group;
    left.erase(left.begin());
    while (!stack.empty()) {
      const Cell q = stack.back();
      stack.pop_back();
      group.push_back(q);
      for (int x = -1; x < 2; ++x)
        for (int y = -1; y < 2; ++y)
          for (int z = -1; z < 2; ++z) {
            const auto it = left.find({q[0] + x, q[1] + y, q[2] + z});
            if (it != left.end()) stack.push_back(*it), left.erase(it);
          }
    }
    groups.push_back(std::move(group));
  }
  std::vector<Manifold> made(groups.size()), boxes, wider;
  parallelFor(size_t(0), groups.size(), [&](size_t n) {
    const std::vector<Cell>& group = groups[n];
    Cell lo = group[0], hi = group[0];
    for (const Cell& c : group)
      for (int k = 0; k < 3; ++k) lo[k] = std::min(lo[k], c[k]), hi[k] = std::max(hi[k], c[k] + 1);
    // which boxes are in it, and which of the grid's points have one within four steps
    const int cx = hi[0] - lo[0] + 2, cy = hi[1] - lo[1] + 2, cz = hi[2] - lo[2] + 2;
    std::vector<uint8_t> in(size_t(cx) * cy * cz, 0);
    for (const Cell& c : group) in[(size_t(c[0] - lo[0] + 1) * cy + c[1] - lo[1] + 1) * cz + c[2] - lo[2] + 1] = 1;
    Grid g;
    g.h = h;
    const double pad = 5 * h;
    g.o = Vec{lo[0] * cell - pad + 0.08 * h, lo[1] * cell - pad + 0.11 * h, lo[2] * cell - pad + 0.14 * h} + o;
    g.X = int(((hi[0] - lo[0]) * cell + 2 * pad) / h) + 2, g.Y = int(((hi[1] - lo[1]) * cell + 2 * pad) / h) + 2, g.Z = int(((hi[2] - lo[2]) * cell + 2 * pad) / h) + 2;
    Field f(g.size(), float(-0.25 * h));
    columns(g, [&](int x, int y) {
      if (!x || !y || x == g.X - 1 || y == g.Y - 1) return;
      int side = 0;  // of the point before this one, while the surface cannot lie between them
      for (int z = 1; z < g.Z - 1; ++z) {
        const Vec p = g.point(x, y, z);
        const int was = side;
        side = 0;
        bool here = false;
        for (int k = 0; k < 8 && !here; ++k) {
          const Cell c = cellAt(p + Vec{k & 1 ? 4 * h : -4 * h, k & 2 ? 4 * h : -4 * h, k & 4 ? 4 * h : -4 * h});
          const int i = c[0] - lo[0] + 1, j = c[1] - lo[1] + 1, l = c[2] - lo[2] + 1;
          here = i >= 0 && j >= 0 && l >= 0 && i < cx && j < cy && l < cz && in[(size_t(i) * cy + j) * cz + l];
        }
        if (!here) continue;
        const auto q = tree.closestPointToPoint(arr(p), 3 * h);
        const double d = std::max(q ? std::min(q->distance, 3 * h) : 3 * h, 0.1 * h);
        const int in2 = was ? was : round.at(arr(p)) > 0.5 ? 1 : -1;
        if (d > 1.05 * h) side = in2;
        f[g.at(x, y, z)] = float(in2 * d);
      }
    });
    const Mesh patch = surfaceOf(g, f);
    if (!patch.idx.empty()) made[n] = solidOf(patch);
  });
  out.places = int(groups.size());
  const double over = 0.024 * cell;
  for (const Cell& c : cells) {
    const manifold::vec3 at(c[0] * cell + o.x, c[1] * cell + o.y, c[2] * cell + o.z);
    boxes.push_back(Manifold::Cube({cell, cell, cell}).Translate(at));
    wider.push_back(Manifold::Cube({cell + 2 * over, cell + 2 * over, cell + 2 * over}).Translate(at - manifold::vec3(over)));
  }
  Manifold b = body - Manifold::BatchBoolean(boxes, manifold::OpType::Add);
  b = finished(b + (finished(Manifold::BatchBoolean(made, manifold::OpType::Add)).Simplify(0.1 * h) ^ Manifold::BatchBoolean(wider, manifold::OpType::Add)));
  out.solid = b;
  return out;
}

// ------------------------------------------------------------------ the last hairlines

namespace {

// The surface with its triangles in a hash of boxes, so one corner can be moved and only
// what lies near it looked at again.
struct Knot {
  std::vector<Vec> p;
  std::vector<std::array<uint32_t, 3>> f;
  std::vector<uint8_t> live;
  std::vector<std::vector<uint32_t>> of;  // the triangles at each corner
  std::unordered_map<uint64_t, std::vector<uint32_t>> box;
  double cell = 0.4;

  static uint64_t key(int x, int y, int z) { return uint64_t(uint32_t(x + (1 << 20))) << 42 ^ uint64_t(uint32_t(y + (1 << 20))) << 21 ^ uint64_t(uint32_t(z + (1 << 20))); }
  Vec lowOf(uint32_t i) const {
    const Vec &a = p[f[i][0]], &b = p[f[i][1]], &c = p[f[i][2]];
    return {std::min({a.x, b.x, c.x}), std::min({a.y, b.y, c.y}), std::min({a.z, b.z, c.z})};
  }
  Vec highOf(uint32_t i) const {
    const Vec &a = p[f[i][0]], &b = p[f[i][1]], &c = p[f[i][2]];
    return {std::max({a.x, b.x, c.x}), std::max({a.y, b.y, c.y}), std::max({a.z, b.z, c.z})};
  }
  template <class F>
  void boxesOf(uint32_t i, const F& fn) const {
    const Vec lo = lowOf(i), hi = highOf(i);
    for (int x = int(std::floor(lo.x / cell)); x <= int(std::floor(hi.x / cell)); ++x)
      for (int y = int(std::floor(lo.y / cell)); y <= int(std::floor(hi.y / cell)); ++y)
        for (int z = int(std::floor(lo.z / cell)); z <= int(std::floor(hi.z / cell)); ++z) fn(key(x, y, z));
  }
  void put(uint32_t i) {
    boxesOf(i, [&](uint64_t k) {
      auto& q = box[k];
      if (std::find(q.begin(), q.end(), i) == q.end()) q.push_back(i);
    });
  }
  Vec normal(uint32_t i, double& area) const {
    const Vec n = cross(p[f[i][1]] - p[f[i][0]], p[f[i][2]] - p[f[i][0]]);
    const double l = length(n);
    area = l / 2;
    return l > 1e-14 ? n * (1 / l) : Vec{};
  }
  /** An edge of i runs through j. */
  bool through(uint32_t i, uint32_t j) const {
    double area;
    const Vec n = normal(j, area);
    if (area < 5e-10) return false;
    const auto& g = f[j];
    Vec at;
    for (int e = 0; e < 3; ++e) {
      const uint32_t u = f[i][e], v = f[i][(e + 1) % 3];
      if (u == g[0] || u == g[1] || u == g[2] || v == g[0] || v == g[1] || v == g[2]) continue;
      if (runsThrough(p[u], p[v], p[g[0]], p[g[1]], p[g[2]], n, at)) return true;
    }
    return false;
  }
  /** How many triangles i crosses (told in `with`). */
  int crossed(uint32_t i, std::vector<uint32_t>* with = nullptr) const {
    if (!live[i]) return 0;
    std::vector<uint32_t> c;
    boxesOf(i, [&](uint64_t k) {
      const auto it = box.find(k);
      if (it != box.end()) c.insert(c.end(), it->second.begin(), it->second.end());
    });
    std::sort(c.begin(), c.end());
    c.erase(std::unique(c.begin(), c.end()), c.end());
    const Vec lo = lowOf(i), hi = highOf(i);
    int n = 0;
    for (uint32_t j : c) {
      if (j == i || !live[j]) continue;
      const Vec l2 = lowOf(j), h2 = highOf(j);
      if (l2.x > hi.x || l2.y > hi.y || l2.z > hi.z || h2.x < lo.x || h2.y < lo.y || h2.z < lo.z) continue;
      if (through(i, j) || through(j, i) || lieOnEachOther({p[f[i][0]], p[f[i][1]], p[f[i][2]]}, {p[f[j][0]], p[f[j][1]], p[f[j][2]]})) {
        ++n;
        if (with) with->push_back(j);
      }
    }
    return n;
  }
  std::vector<uint32_t> around(uint32_t v) const {
    std::vector<uint32_t> r;
    for (uint32_t i : of[v])
      if (live[i]) r.push_back(i);
    return r;
  }
  std::set<uint32_t> ring(uint32_t v) const {
    std::set<uint32_t> s;
    for (uint32_t i : around(v))
      for (uint32_t w : f[i])
        if (w != v) s.insert(w);
    return s;
  }
};

}  // namespace

void untangle(Mesh& m, const Trouble& trouble, double reach) {
  constexpr double kFlat = 1e-10;  // a triangle this small is a needle only a knot leaves
  std::vector<uint8_t> flag(m.faceCount(), 0);
  for (const uint32_t f : trouble.faces) flag[f] = 1;
  Knot k;
  k.cell = 10 * reach;
  k.p.resize(m.vertexCount());
  for (size_t v = 0; v < k.p.size(); ++v) k.p[v] = cornerOf(m, v);
  k.f.resize(m.faceCount()), k.live.assign(m.faceCount(), 1), k.of.resize(k.p.size());
  std::vector<uint32_t> todo;
  for (uint32_t i = 0; i < k.f.size(); ++i) {
    k.f[i] = {m.idx[size_t(i) * 3], m.idx[size_t(i) * 3 + 1], m.idx[size_t(i) * 3 + 2]};
    for (uint32_t v : k.f[i]) k.of[v].push_back(i);
    if (flag[i]) todo.push_back(i);
  }
  if (todo.empty()) return;
  // (only the triangles near the trouble go into the boxes)
  {
    std::vector<std::array<Vec, 2>> spots;
    for (uint32_t i : todo) {
      const Vec e{4 * reach, 4 * reach, 4 * reach};
      spots.push_back({k.lowOf(i) - e, k.highOf(i) + e});
    }
    std::vector<uint8_t> near(k.f.size(), 0);
    parallelFor(uint32_t(0), uint32_t(k.f.size()), [&](uint32_t i) {
      const Vec lo = k.lowOf(i), hi = k.highOf(i);
      for (const auto& s : spots)
        if (lo.x <= s[1].x && hi.x >= s[0].x && lo.y <= s[1].y && hi.y >= s[0].y && lo.z <= s[1].z && hi.z >= s[0].z) {
          near[i] = 1;
          return;
        }
    });
    for (uint32_t i = 0; i < near.size(); ++i)
      if (near[i]) k.put(i);
  }
  std::mt19937 dice(5);
  const auto roll = [&] { return double(dice()) / 2147483648.0 - 1; };
  const auto rounded = [](const Vec& v) { return Vec{double(float(v.x)), double(float(v.y)), double(float(v.z))}; };
  const auto cost = [&](const std::vector<uint32_t>& t) {
    double s = 0;
    for (uint32_t j : t)
      if (k.live[j]) {
        double a;
        k.normal(j, a);
        s += k.crossed(j) + (a < kFlat ? 0.5 : 0);
      }
    return s;
  };
  std::set<uint32_t> open(todo.begin(), todo.end());
  for (int round = 0; round < 24 && !open.empty(); ++round) {
    stopPoint();
    const std::vector<uint32_t> now(open.begin(), open.end());
    open.clear();
    for (uint32_t i : now) {
      std::vector<uint32_t> with;
      double size;
      k.normal(i, size);
      if (!k.live[i] || (!k.crossed(i, &with) && size >= kFlat)) continue;
      with.push_back(i);
      std::set<uint32_t> corners;
      for (uint32_t j : with) corners.insert(k.f[j].begin(), k.f[j].end());
      struct Move {
        double far;
        uint32_t v;
        int64_t onto;  // a neighbour it is joined to, or -1
        Vec to;
      };
      std::vector<Move> moves;
      for (uint32_t v : corners) {
        for (uint32_t w : k.ring(v)) {
          const double d = length(k.p[v] - k.p[w]);
          if (d < reach * (1 + round * 0.05)) moves.push_back({d, v, int64_t(w), k.p[w]});
        }
        for (int q = 0; q < 4; ++q) {
          const double s = (q < 2 ? 0.0375 : 0.15) * reach * (1 + round * 0.15);
          Vec n;
          for (uint32_t t : k.around(v)) {
            double a;
            n = n + k.normal(t, a) * (q & 1 ? -1.0 : 1.0);
          }
          moves.push_back({s, v, -1, rounded(k.p[v] + unit(n + Vec{roll(), roll(), roll()}) * s)});
        }
      }
      std::stable_sort(moves.begin(), moves.end(), [](const Move& a, const Move& b) { return a.far < b.far; });
      for (const Move& mv : moves) {
        const auto av = k.around(mv.v);
        std::vector<Vec> was;
        for (uint32_t t : av) {
          double a;
          const Vec n = k.normal(t, a);
          was.push_back(a < 1e-5 ? Vec{} : n);
        }
        const auto steady = [&](double least) {  // no triangle turned over
          for (size_t q = 0; q < av.size(); ++q) {
            double a;
            if (k.live[av[q]] && dot(was[q], was[q]) > 0.25 && dot(k.normal(av[q], a), was[q]) < least) return false;
          }
          return true;
        };
        if (mv.onto < 0) {
          const double before = cost(av);
          if (before <= 0) continue;
          const Vec old = k.p[mv.v];
          k.p[mv.v] = mv.to;
          for (uint32_t t : av) k.put(t);
          if (steady(0.3) && cost(av) < before) {
            open.insert(av.begin(), av.end());
            if (!k.crossed(i)) break;
          } else k.p[mv.v] = old;
          continue;
        }
        const uint32_t w = uint32_t(mv.onto);
        const auto rv = k.ring(mv.v), rw = k.ring(w);
        if (!rv.count(w)) continue;
        int common = 0, shared = 0;
        for (uint32_t x : rv) common += int(rw.count(x));
        for (uint32_t t : av)
          for (uint32_t x : k.f[t]) shared += x == w;
        if (common != 2 || shared != 2) continue;  // (joining them would pinch the surface)
        std::vector<uint32_t> all = av;
        for (uint32_t t : k.around(w))
          if (std::find(all.begin(), all.end(), t) == all.end()) all.push_back(t);
        const double before = cost(all);
        if (before <= 0) continue;
        std::vector<std::array<uint32_t, 3>> old;
        for (uint32_t t : av) {
          old.push_back(k.f[t]);
          if (std::find(k.f[t].begin(), k.f[t].end(), w) != k.f[t].end()) k.live[t] = 0;
          else std::replace(k.f[t].begin(), k.f[t].end(), mv.v, w), k.put(t);
        }
        if (steady(0.5) && cost(all) < before) {
          for (uint32_t t : all)
            if (k.live[t]) open.insert(t);
          for (uint32_t t : av)
            if (k.live[t]) k.of[w].push_back(t);
          k.of[mv.v].clear();
          break;
        }
        for (size_t q = 0; q < av.size(); ++q) k.f[av[q]] = old[q], k.live[av[q]] = 1;
      }
      if (k.live[i] && k.crossed(i)) open.insert(i);
    }
  }
  Mesh r;
  std::vector<float> pos(k.p.size() * 3);
  for (size_t v = 0; v < k.p.size(); ++v) pos[v * 3] = float(k.p[v].x), pos[v * 3 + 1] = float(k.p[v].y), pos[v * 3 + 2] = float(k.p[v].z);
  std::vector<uint32_t> idx;
  for (uint32_t i = 0; i < k.f.size(); ++i)
    if (k.live[i]) idx.insert(idx.end(), k.f[i].begin(), k.f[i].end());
  m = compact(pos, idx).mesh;
}

void cleanCut(Mesh& m, const Mesh& before, size_t most) {
  Trouble now = troubleOf(m);
  if (!now.crossing) return;
  const Trouble had = troubleOf(before);
  const auto made = [&](const Trouble& all) {
    Trouble o;
    for (size_t i = 0; i < all.crossing; ++i) {
      const Vec& p = all.spots[i];
      if (std::any_of(had.spots.begin(), had.spots.end(), [&](const Vec& q) { return std::hypot(p.x - q.x, p.y - q.y, p.z - q.z) < 0.1; })) continue;
      ++o.crossing, o.faces.insert(o.faces.end(), {all.faces[2 * i], all.faces[2 * i + 1]});
    }
    return o;
  };
  now = made(now);
  for (int turn = 0; turn < 3 && now.crossing && now.crossing < most; ++turn) {
    Mesh trial = m;
    untangle(trial, now, 0.04);
    Trouble left = made(troubleOf(trial));
    if (std::getenv("ANVIL_DEBUG")) std::fprintf(stderr, "[clean] crossing %zu, then %zu\n", now.crossing, left.crossing);
    if (left.crossing >= now.crossing) break;
    m = std::move(trial), now = std::move(left);
  }
}

}  // namespace master
}  // namespace anvil
