// The grids of the Master Hollow (masterhollow.cpp, masterheal.h): plain arrays of
// distances in a box round the car, worked on all cores, and a closed surface through
// their zero. The distances themselves come from OpenVDB, in a band along the surface.
#pragma once
#include <openvdb/openvdb.h>
#include <openvdb/tools/MeshToVolume.h>
#include <openvdb/tree/LeafManager.h>
#include <tbb/blocked_range.h>
#include <tbb/parallel_for.h>

#include <algorithm>
#include <array>
#include <atomic>
#include <cmath>
#include <cstdint>
#include <numeric>
#include <utility>
#include <vector>

#include "mesh.h"
#include "stoplong.h"

#undef near  // (Windows' own headers, which TBB brings along)
#undef far
#undef small

namespace anvil {
namespace master {

/** A point or direction. */
struct Vec {
  double x = 0, y = 0, z = 0;
  Vec operator+(const Vec& b) const { return {x + b.x, y + b.y, z + b.z}; }
  Vec operator-(const Vec& b) const { return {x - b.x, y - b.y, z - b.z}; }
  Vec operator*(double s) const { return {x * s, y * s, z * s}; }
  double operator[](int k) const { return k == 0 ? x : k == 1 ? y : z; }
};
inline double dot(const Vec& a, const Vec& b) { return a.x * b.x + a.y * b.y + a.z * b.z; }
inline Vec cross(const Vec& a, const Vec& b) { return {a.y * b.z - a.z * b.y, a.z * b.x - a.x * b.z, a.x * b.y - a.y * b.x}; }
inline double length(const Vec& a) { return std::sqrt(dot(a, a)); }
inline Vec unit(const Vec& a) {
  const double l = length(a);
  return l > 0 ? a * (1 / l) : Vec{};
}
inline std::array<double, 3> arr(const Vec& a) { return {a.x, a.y, a.z}; }
inline Vec vec(const std::array<double, 3>& a) { return {a[0], a[1], a[2]}; }
inline Vec cornerOf(const Mesh& m, size_t v) { return {m.pos[v * 3], m.pos[v * 3 + 1], m.pos[v * 3 + 2]}; }

/** 0 below a, 1 above b, smooth between. */
inline double smoothStep(double a, double b, double x) {
  const double t = std::clamp((x - a) / (b - a), 0.0, 1.0);
  return t * t * (3 - 2 * t);
}

/** The nearest point of a triangle (Ericson, Real-Time Collision Detection 5.1.5). */
inline Vec nearestOnTriangle(const Vec& p, const Vec& a, const Vec& b, const Vec& c) {
  const Vec ab = b - a, ac = c - a, ap = p - a;
  const double d1 = dot(ab, ap), d2 = dot(ac, ap);
  if (d1 <= 0 && d2 <= 0) return a;
  const Vec bp = p - b;
  const double d3 = dot(ab, bp), d4 = dot(ac, bp);
  if (d3 >= 0 && d4 <= d3) return b;
  const double vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0 && d1 > d3) return a + ab * (d1 / (d1 - d3));
  const Vec cp = p - c;
  const double d5 = dot(ab, cp), d6 = dot(ac, cp);
  if (d6 >= 0 && d5 <= d6) return c;
  const double vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0 && d2 > d6) return a + ac * (d2 / (d2 - d6));
  const double va = d3 * d6 - d5 * d4;
  if (va <= 0 && d4 >= d3 && d5 >= d6 && d4 - d3 + d5 - d6 > 0) return b + (c - b) * ((d4 - d3) / ((d4 - d3) + (d5 - d6)));
  const double s = va + vb + vc;
  if (!(s > 0)) return a;
  return a + ab * (vb / s) + ac * (vc / s);
}

using Field = std::vector<float>;

/** A box of points, h apart; z runs fastest. */
struct Grid {
  Vec o;
  double h = 1;
  int X = 0, Y = 0, Z = 0;
  size_t size() const { return size_t(X) * Y * Z; }
  size_t at(int x, int y, int z) const { return (size_t(x) * Y + y) * Z + z; }
  Vec point(int x, int y, int z) const { return {o.x + x * h, o.y + y * h, o.z + z * h}; }
  /** The field between the points. */
  double between(const Field& f, const Vec& p) const {
    double a = std::clamp((p.x - o.x) / h, 0.0, X - 1.001), b = std::clamp((p.y - o.y) / h, 0.0, Y - 1.001), c = std::clamp((p.z - o.z) / h, 0.0, Z - 1.001);
    const int i = int(a), j = int(b), k = int(c);
    a -= i, b -= j, c -= k;
    const size_t s = at(i, j, k), dx = size_t(Y) * Z, dy = size_t(Z);
    const auto row = [&](size_t q) { return f[q] * (1 - c) + f[q + 1] * c; };
    return (1 - a) * ((1 - b) * row(s) + b * row(s + dy)) + a * ((1 - b) * row(s + dx) + b * row(s + dx + dy));
  }
};

/** f(x, y) for every upright column of the grid, on all cores. */
template <class F>
void columns(const Grid& g, const F& f) {
  parallelFor(tbb::blocked_range<int>(0, g.X, 1), [&](const tbb::blocked_range<int>& r) {
    for (int x = r.begin(); x != r.end(); ++x)
      for (int y = 0; y < g.Y; ++y) f(x, y);
  });
}

/**
 * The distance to a mesh at every grid point nearer than reach (mm); further off: reach.
 * nearest (optional): the triangle it was measured to, -1 further off.
 */
inline Field distances(const Grid& g, const Mesh& m, double reach, std::vector<int32_t>* nearest = nullptr) {
  Field out(g.size(), float(reach));
  if (nearest) nearest->assign(g.size(), -1);
  if (m.idx.empty()) return out;
  struct Soup {  // (OpenVDB's way of being handed a mesh: in grid units)
    const Grid& g;
    const Mesh& m;
    size_t polygonCount() const { return m.faceCount(); }
    size_t pointCount() const { return m.vertexCount(); }
    size_t vertexCount(size_t) const { return 3; }
    void getIndexSpacePoint(size_t f, size_t k, openvdb::Vec3d& p) const {
      const float* q = &m.pos[size_t(m.idx[f * 3 + k]) * 3];
      p = {(q[0] - g.o.x) / g.h, (q[1] - g.o.y) / g.h, (q[2] - g.o.z) / g.h};
    }
  };
  static const bool ready = (openvdb::initialize(), true);
  (void)ready;
  const Soup soup{g, m};
  const float band = float(reach / g.h + 0.5);
  openvdb::Int32Grid::Ptr tri = openvdb::Int32Grid::create(-1);
  const auto xf = openvdb::math::Transform::createLinearTransform(1.0);
  StopVdb stop;
  const auto udf = openvdb::tools::meshToVolume<openvdb::FloatGrid>(stop, soup, *xf, band, band, openvdb::tools::UNSIGNED_DISTANCE_FIELD, tri.get());
  stopPoint();
  openvdb::tree::LeafManager<openvdb::FloatTree> leaves(udf->tree());
  eachLeaf(leaves, [&](const openvdb::FloatTree::LeafNodeType& leaf) {
    const auto* ids = nearest ? tri->tree().probeConstLeaf(leaf.origin()) : nullptr;
    for (auto it = leaf.cbeginValueOn(); it; ++it) {
      const openvdb::Coord c = it.getCoord();
      if (c.x() < 0 || c.y() < 0 || c.z() < 0 || c.x() >= g.X || c.y() >= g.Y || c.z() >= g.Z) continue;
      const double d = double(*it) * g.h;
      if (d >= reach) continue;
      const size_t i = g.at(c.x(), c.y(), c.z());
      out[i] = float(d);
      if (ids) (*nearest)[i] = ids->getValue(it.pos());
    }
  });
  return out;
}

/** Smoothed by a bell curve sigma wide (mm). */
inline void smooth(const Grid& g, Field& f, double sigma) {
  const int r = int(std::ceil(3 * sigma / g.h));
  if (!(sigma > 0) || r < 1) return;
  std::vector<float> k(size_t(r) + 1);
  float sum = 0;
  for (int i = 0; i <= r; ++i) k[i] = float(std::exp(-0.5 * i * i * g.h * g.h / (sigma * sigma))), sum += i ? 2 * k[i] : k[i];
  for (float& q : k) q /= sum;
  // A sheet of rows at a time: every row of it is added up at once, so the compiler can do eight points together.
  const auto pass = [&](size_t n, size_t across, const auto& start, size_t sheets, size_t step) {
    parallelFor(size_t(0), sheets, [&](size_t s) {
      thread_local std::vector<float> was, now;
      was.resize(n * across), now.resize(across);
      const size_t o = start(s);
      for (size_t i = 0; i < n; ++i) std::copy_n(&f[o + i * step], across, &was[i * across]);
      for (size_t i = 0; i < n; ++i) {
        const float* mid = &was[i * across];
        for (size_t j = 0; j < across; ++j) now[j] = k[0] * mid[j];
        for (int q = 1; q <= r; ++q) {
          const float *a = &was[(i >= size_t(q) ? i - q : 0) * across], *b = &was[std::min(n - 1, i + q) * across];
          const float w = k[q];
          for (size_t j = 0; j < across; ++j) now[j] += w * (a[j] + b[j]);
        }
        std::copy_n(now.data(), across, &f[o + i * step]);
      }
    });
  };
  const size_t Y = g.Y, Z = g.Z, X = g.X;
  pass(X, Z, [&](size_t y) { return y * Z; }, Y, Y * Z);  // along x
  pass(Y, Z, [&](size_t x) { return x * Y * Z; }, X, Z);  // along y
  parallelFor(size_t(0), X * Y, [&](size_t c) {     // along z
    thread_local std::vector<float> was;
    was.resize(Z + 2 * size_t(r));
    float* row = &f[c * Z];
    for (int i = 0; i < r; ++i) was[i] = row[0], was[Z + r + i] = row[Z - 1];
    std::copy_n(row, Z, &was[r]);
    for (size_t z = 0; z < Z; ++z) {
      const float* mid = &was[z + r];
      float s = k[0] * mid[0];
      for (int q = 1; q <= r; ++q) s += k[q] * (mid[-q] + mid[q]);
      row[z] = s;
    }
  });
}

/** The box's own sides outside, so a surface through the field always closes. */
inline void closeBorder(const Grid& g, Field& f, float outside = -0.5f) {
  columns(g, [&](int x, int y) {
    float* c = &f[g.at(x, y, 0)];
    if (!x || !y || x == g.X - 1 || y == g.Y - 1) std::fill(c, c + g.Z, outside);
    else c[0] = c[g.Z - 1] = outside;
  });
}

/** Of everything above zero only the biggest piece is kept (pieces joined by neighbouring grid points). */
inline void keepBiggest(const Grid& g, Field& f, float instead = -0.05f) {
  // runs along z, joined with the runs beside them
  struct Run {
    int from, to;
  };
  const size_t C = size_t(g.X) * g.Y;
  std::vector<std::vector<Run>> runs(C);
  columns(g, [&](int x, int y) {
    const float* c = &f[g.at(x, y, 0)];
    auto& r = runs[size_t(x) * g.Y + y];
    for (int z = 0; z < g.Z; ++z)
      if (c[z] > 0) {
        const int from = z;
        while (z < g.Z && c[z] > 0) ++z;
        r.push_back({from, z});
      }
  });
  std::vector<uint32_t> first(C + 1, 0);
  for (size_t c = 0; c < C; ++c) first[c + 1] = first[c] + uint32_t(runs[c].size());
  std::vector<uint32_t> up(first[C]);
  std::iota(up.begin(), up.end(), 0u);
  const auto root = [&](uint32_t a) {
    while (up[a] != a) a = up[a] = up[up[a]];
    return a;
  };
  const auto join = [&](size_t a, size_t b) {
    size_t i = 0, j = 0;
    while (i < runs[a].size() && j < runs[b].size()) {
      const Run &p = runs[a][i], &q = runs[b][j];
      if (p.from < q.to && q.from < p.to) {
        const uint32_t u = root(first[a] + uint32_t(i)), v = root(first[b] + uint32_t(j));
        if (u != v) up[std::max(u, v)] = std::min(u, v);
      }
      if (p.to < q.to) ++i;
      else ++j;
    }
  };
  for (int x = 0; x < g.X; ++x)
    for (int y = 0; y < g.Y; ++y) {
      const size_t c = size_t(x) * g.Y + y;
      if (x) join(c, c - g.Y);
      if (y) join(c, c - 1);
    }
  std::vector<size_t> n(up.size(), 0);
  for (size_t c = 0; c < C; ++c)
    for (size_t i = 0; i < runs[c].size(); ++i) n[root(first[c] + uint32_t(i))] += size_t(runs[c][i].to - runs[c][i].from);
  if (n.empty()) return;
  const uint32_t best = uint32_t(std::max_element(n.begin(), n.end()) - n.begin());
  for (size_t c = 0; c < C; ++c)
    for (size_t i = 0; i < runs[c].size(); ++i)
      if (root(first[c] + uint32_t(i)) != best) std::fill(&f[c * g.Z] + runs[c][i].from, &f[c * g.Z] + runs[c][i].to, instead);
}

/**
 * The surface where the field passes zero, facing towards the smaller values (surface
 * nets: one corner per cell). Every cell whose corners could be joined in two ways is
 * emptied there first, so the surface is closed and two-sided by construction. The field is
 * changed there, and must be below zero on the box's sides.
 */
inline Mesh surfaceOf(const Grid& g, Field& f) {
  static const int edge[12][2] = {{0, 1}, {2, 3}, {4, 5}, {6, 7}, {0, 2}, {1, 3}, {4, 6}, {5, 7}, {0, 4}, {1, 5}, {2, 6}, {3, 7}};
  static const std::vector<uint8_t> plain = [] {  // the corner patterns that can be joined in one way only
    std::vector<uint8_t> ok(256);
    for (int m = 0; m < 256; ++m) {
      int part[8];
      std::iota(part, part + 8, 0);
      for (int round = 0; round < 8; ++round)
        for (const auto& e : edge)
          if ((m >> e[0] & 1) == (m >> e[1] & 1)) part[e[0]] = part[e[1]] = std::min(part[e[0]], part[e[1]]);
      int in = 0, out = 0;
      for (int i = 0; i < 8; ++i)
        if (part[i] == i) ++(m >> i & 1 ? in : out);
      ok[m] = in <= 1 && out <= 1;
    }
    return ok;
  }();
  const size_t dx = size_t(g.Y) * g.Z, dy = size_t(g.Z);
  const size_t step[8] = {0, dx, dy, dx + dy, 1, dx + 1, dy + 1, dx + dy + 1};  // corner q: x in bit 0, y in bit 1, z in bit 2
  parallelFor(size_t(0), size_t(g.X), [&](size_t x) {
    for (size_t i = x * dx; i < (x + 1) * dx; ++i)
      if (std::fabs(f[i]) < 1e-4f) f[i] = 1e-4f;
  });
  const auto pattern = [&](size_t i) {
    int m = 0;
    for (int q = 0; q < 8; ++q) m |= int(f[i + step[q]] > 0) << q;
    return m;
  };
  std::vector<std::vector<uint32_t>> cells(size_t(g.X));  // per slab: its cells the surface passes through
  std::vector<uint8_t> look(size_t(g.X), 1);
  for (int round = 0; round < 60; ++round) {
    std::vector<std::vector<uint32_t>> unclear(size_t(g.X));
    parallelFor(0, g.X - 1, [&](int x) {
      if (!look[x]) return;
      cells[x].clear();
      for (int y = 0; y < g.Y - 1; ++y) {
        const size_t s = g.at(x, y, 0);
        // (four corners in a row's step at a time: most of the box is far from the surface)
        int low = (f[s] > 0) | (f[s + dx] > 0) << 1 | (f[s + dy] > 0) << 2 | (f[s + dx + dy] > 0) << 3;
        for (int z = 0; z < g.Z - 1; ++z) {
          const size_t i = s + z + 1;
          const int high = (f[i] > 0) | (f[i + dx] > 0) << 1 | (f[i + dy] > 0) << 2 | (f[i + dx + dy] > 0) << 3;
          const int m = low | high << 4;
          low = high;
          if (m == 0 || m == 255) continue;
          cells[x].push_back(uint32_t(size_t(y) * g.Z + z));
          if (!plain[m]) unclear[x].push_back(uint32_t(size_t(y) * g.Z + z));
        }
      }
    });
    std::fill(look.begin(), look.end(), 0);
    bool any = false;
    for (int x = 0; x < g.X - 1; ++x)
      for (uint32_t c : unclear[x]) {
        any = true;
        // (first only the corner nearest to the surface, which leaves no mark; the whole cell when that does not end it)
        int least = -1;
        for (int q = 0; q < 8; ++q) {
          float& v = f[x * dx + c + step[q]];
          if (v <= 0) continue;
          if (round >= 30) v = -0.02f;
          else if (least < 0 || v < f[x * dx + c + step[least]]) least = q;
        }
        if (least >= 0) f[x * dx + c + step[least]] *= -0.1f;
        for (int k = std::max(0, x - 1); k <= x + 1; ++k) look[k] = 1;
      }
    if (!any) break;
  }
  std::vector<uint32_t> first(size_t(g.X) + 1, 0);
  for (int x = 0; x < g.X; ++x) first[x + 1] = first[x] + uint32_t(cells[x].size());
  Mesh out;
  out.pos.resize(size_t(first[g.X]) * 3);
  parallelFor(0, g.X - 1, [&](int x) {
    for (size_t n = 0; n < cells[x].size(); ++n) {
      const uint32_t c = cells[x][n];
      const size_t i = x * dx + c;
      const int m = pattern(i), y = int(c / g.Z), z = int(c % g.Z);
      const Vec lo = g.point(x, y, z);
      Vec sum;
      int count = 0;
      for (const auto& e : edge) {
        if ((m >> e[0] & 1) == (m >> e[1] & 1)) continue;
        const double a = f[i + step[e[0]]], b = f[i + step[e[1]]], t = std::clamp(a / (a - b), 0.03, 0.97);
        const Vec p = g.point(x + (e[0] & 1), y + (e[0] >> 1 & 1), z + (e[0] >> 2)), q = g.point(x + (e[1] & 1), y + (e[1] >> 1 & 1), z + (e[1] >> 2));
        sum = sum + p + (q - p) * t;
        ++count;
      }
      Vec p = sum * (1.0 / count);
      // a few steps down the slope onto the surface itself
      for (int k = 0; k < 4; ++k) {
        const double e = g.h * 0.25, v = g.between(f, p);
        const Vec slope = Vec{g.between(f, p + Vec{e, 0, 0}) - g.between(f, p - Vec{e, 0, 0}), g.between(f, p + Vec{0, e, 0}) - g.between(f, p - Vec{0, e, 0}),
                              g.between(f, p + Vec{0, 0, e}) - g.between(f, p - Vec{0, 0, e})} * (0.5 / e);
        const double s2 = dot(slope, slope);
        if (s2 < 0.05) break;
        Vec d = slope * (-v / s2);
        const double l = length(d);
        if (l > 0.3 * g.h) d = d * (0.3 * g.h / l);
        p = p + d;
      }
      const double slack = 0.06 * g.h;
      float* to = &out.pos[size_t(first[x] + n) * 3];
      to[0] = float(std::clamp(p.x, lo.x - slack, lo.x + g.h + slack));
      to[1] = float(std::clamp(p.y, lo.y - slack, lo.y + g.h + slack));
      to[2] = float(std::clamp(p.z, lo.z - slack, lo.z + g.h + slack));
    }
  });
  // a square across every grid line that crosses the surface, between its four cells
  const auto corner = [&](int x, uint32_t c) {
    const auto it = std::lower_bound(cells[x].begin(), cells[x].end(), c);
    return first[x] + uint32_t(it - cells[x].begin());
  };
  std::vector<std::vector<uint32_t>> tris(size_t(g.X));
  parallelFor(0, g.X - 1, [&](int x) {
    for (uint32_t c : cells[x]) {
      const int y = int(c / g.Z), z = int(c % g.Z);
      const size_t i = x * dx + c;
      const bool in = f[i] > 0;
      for (int ax = 0; ax < 3; ++ax) {
        if (in == (f[i + (ax == 0 ? dx : ax == 1 ? dy : 1)] > 0)) continue;
        // (a line along the box's side never gets here: both its ends are outside)
        const int u = (ax + 1) % 3, v = (ax + 2) % 3;
        uint32_t q[4];
        for (int k = 0; k < 4; ++k) {
          int at[3] = {x, y, z};
          if (k == 0 || k == 3) --at[u];
          if (k < 2) --at[v];
          q[k] = corner(at[0], uint32_t(size_t(at[1]) * g.Z + at[2]));
        }
        if (!in) std::swap(q[1], q[3]);
        const auto far2 = [&](uint32_t a, uint32_t b) {
          const Vec d = cornerOf(out, a) - cornerOf(out, b);
          return dot(d, d);
        };
        if (far2(q[0], q[2]) <= far2(q[1], q[3])) tris[x].insert(tris[x].end(), {q[0], q[1], q[2], q[0], q[2], q[3]});
        else tris[x].insert(tris[x].end(), {q[0], q[1], q[3], q[1], q[2], q[3]});
      }
    }
  });
  for (const auto& t : tris) out.idx.insert(out.idx.end(), t.begin(), t.end());
  return out;
}

}  // namespace master
}  // namespace anvil
