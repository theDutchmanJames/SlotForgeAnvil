// A level edge round the windows, inside: where glass comes to rest, the wall is made to run
// even, a chosen way behind the outside. Its shape is that of a sheet bent one way when the
// window nearly allows it (flat sheet then lies on it all round), else that of the glass.
// Everything is read along the window's own axis: the first way into the body is its outside,
// the first way out the inside of its wall. Only the inside is touched: what is taken off
// stops `least` short of the outside, what is put on is laid against the wall from behind.
// The body may be open or have holes (workbody.h); in a single skin there is no wall for an edge.
// What tidies a cut up afterwards, close to the cut and nowhere else, is here too: windowmake.cpp uses it as well.
// ANVIL_DEBUG tells the times.
#include "windowseat.h"

#include <manifold/manifold.h>
#include <tbb/parallel_for.h>
#include <tbb/parallel_invoke.h>

#include <algorithm>
#include <array>
#include <chrono>
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <functional>
#include <iterator>
#include <limits>
#include <map>
#include <optional>
#include <queue>
#include <random>
#include <set>
#include <string>
#include <tuple>
#include <unordered_map>
#include <utility>
#include <vector>

#include "bvh.h"
#include "glass.h"
#include "glassmesh.h"
#include "intersect.h"
#include "masterheal.h"
#include "queries.h"
#include "rays.h"
#include "stopjob.h"
#include "workbody.h"

#undef near  // (Windows' own headers, which TBB brings along)
#undef far

namespace anvil {

using manifold::Manifold;
using manifold::MeshGL64;
using glass::V3;

namespace {

constexpr double kInf = std::numeric_limits<double>::infinity();
constexpr double kGrid = 0.08;

struct Field {
  int nx = 0, ny = 0;
  std::vector<double> v;
  Field() = default;
  Field(int a, int b, double d) : nx(a), ny(b), v(size_t(a) * b, d) {}
  double& operator()(int i, int j) { return v[size_t(j) * nx + i]; }
  double operator()(int i, int j) const { return v[size_t(j) * nx + i]; }
};

/** A sheet bent one way: straight lines that meet in one point (far off: side by side). */
struct Bent {
  double ax = 0, ay = 0, p0 = 0, m = 1, r0 = 1, off = kInf;
  std::array<double, 6> c{};
  std::array<double, 6> terms(double x, double y) const {
    const double r = std::hypot(x - ax, y - ay);
    double d = std::atan2(y - ay, x - ax) - p0;
    d -= 6.283185307179586 * std::round(d / 6.283185307179586);
    const double q = d / m, k = r / r0;
    return {1, r - r0, k * q, k * q * q, k * q * q * q, k * q * q * q * q};
  }
  double at(double x, double y) const {
    const auto t = terms(x, y);
    double s = 0;
    for (int i = 0; i < 6; ++i) s += c[i] * t[i];
    return s;
  }
};
bool solve6(std::array<double, 36>& M, std::array<double, 6>& b) {
  for (int c = 0; c < 6; ++c) {
    int p = c;
    for (int r = c + 1; r < 6; ++r)
      if (std::fabs(M[r * 6 + c]) > std::fabs(M[p * 6 + c])) p = r;
    if (std::fabs(M[p * 6 + c]) < 1e-14) return false;
    for (int j = 0; j < 6; ++j) std::swap(M[c * 6 + j], M[p * 6 + j]);
    std::swap(b[c], b[p]);
    for (int r = 0; r < 6; ++r) {
      if (r == c) continue;
      const double k = M[r * 6 + c] / M[c * 6 + c];
      for (int j = c; j < 6; ++j) M[r * 6 + j] -= k * M[c * 6 + j];
      b[r] -= k * b[c];
    }
  }
  for (int i = 0; i < 6; ++i) b[i] /= M[i * 7];
  return true;
}
/**
 * The bent sheet nearest to the points at their worst (off: what 99 in 100 keep within).
 * floor (how many of the points, from the first): a sheet that lies on those from above, as low as it can
 * with `share` of them under it; the others only steady it (off: how high it lies then, over the floor's points).
 */
Bent bentThrough(const std::vector<V3>& p, double cx, double cy, size_t floor = 0, double share = 1) {
  std::vector<Bent> tried(36 * 9);
  tbb::parallel_for(size_t(0), tried.size(), [&](size_t n) {
    static const double far[9] = {-60, -100, -180, -400, 5000, 400, 180, 100, 60};
    Bent b;
    const double th = double(n / 9) * 0.0872664626, D = far[n % 9];
    b.ax = cx + D * std::cos(th), b.ay = cy + D * std::sin(th), b.r0 = std::fabs(D), b.p0 = std::atan2(cy - b.ay, cx - b.ax);
    double most = 0, least = kInf;
    for (const V3& q : p) {
      double d = std::atan2(q[1] - b.ay, q[0] - b.ax) - b.p0;
      d -= 6.283185307179586 * std::round(d / 6.283185307179586);
      most = std::max(most, std::fabs(d)), least = std::min(least, std::hypot(q[0] - b.ax, q[1] - b.ay));
    }
    if (least < 15 || most > 1.4) return;
    b.m = most;
    std::vector<std::array<double, 6>> t(p.size());
    std::vector<double> w(p.size(), 1), e(p.size());
    for (size_t i = 0; i < p.size(); ++i) t[i] = b.terms(p[i][0], p[i][1]);
    for (int round = 0; round < 9; ++round) {
      std::array<double, 36> M{};
      std::array<double, 6> r{};
      for (size_t i = 0; i < p.size(); ++i)
        for (int a = 0; a < 6; ++a) {
          r[a] += w[i] * t[i][a] * p[i][2];
          for (int k = 0; k < 6; ++k) M[a * 6 + k] += w[i] * t[i][a] * t[i][k];
        }
      for (int a = 0; a < 6; ++a) M[a * 7] += 1e-9 * double(p.size());
      if (!solve6(M, r)) return;
      b.c = r;
      for (size_t i = 0; i < p.size(); ++i) {
        double z = 0;
        for (int a = 0; a < 6; ++a) z += r[a] * t[i][a];
        e[i] = floor ? p[i][2] - z : std::fabs(z - p[i][2]);
        w[i] = !floor || (i < floor && e[i] > 0) ? (std::fabs(e[i]) + 0.02) * (std::fabs(e[i]) + 0.02) : i < floor ? 0.02 * 0.02 : 1e-5;
      }
      if (floor && round > 1) {  // (the few highest do not count: the seat stays narrow there)
        std::vector<double> high(e.begin(), e.begin() + std::ptrdiff_t(floor));
        const auto k = high.begin() + std::ptrdiff_t(share * double(floor - 1));
        std::nth_element(high.begin(), k, high.end());
        for (size_t i = 0; i < floor; ++i)
          if (e[i] > *k) w[i] = 0;
        double mean = 0;
        for (size_t i = 0; i < floor; ++i) mean += (p[i][2] - e[i]) / double(floor);
        b.off = mean + *k;
      }
    }
    if (!floor) {
      std::nth_element(e.begin(), e.begin() + std::ptrdiff_t(e.size() * 99 / 100), e.end());
      b.off = e[e.size() * 99 / 100];
    }
    tried[n] = b;
  });
  return *std::min_element(tried.begin(), tried.end(), [](const Bent& a, const Bent& b) { return a.off < b.off; });
}

/** Per point the most of f within r of it, raised by a ball of that size: r off the surface f, straight in. Only for the points marked. */
Field ballOver(const Field& f, double r, const std::vector<uint8_t>& where) {
  const int n = int(std::ceil(r / kGrid));
  std::vector<std::array<double, 3>> b;
  for (int j = -n; j <= n; ++j)
    for (int i = -n; i <= n; ++i)
      if (const double q = r * r - (i * i + j * j) * kGrid * kGrid; q >= 0) b.push_back({double(i), double(j), std::sqrt(q)});
  Field out(f.nx, f.ny, -kInf);
  tbb::parallel_for(0, f.ny, [&](int y) {
    for (int x = 0; x < f.nx; ++x) {
      if (!where[size_t(y) * f.nx + x]) continue;
      double most = -kInf;
      for (const auto& q : b) {
        const int i = x + int(q[0]), j = y + int(q[1]);
        if (i >= 0 && j >= 0 && i < f.nx && j < f.ny) most = std::max(most, f(i, j) + q[2]);
      }
      out(x, y) = most;
    }
  });
  return out;
}

/** Cells without a value get the nearest one's. */
void spread(Field& f) {
  std::queue<std::pair<int, int>> q;
  for (int j = 0; j < f.ny; ++j)
    for (int i = 0; i < f.nx; ++i)
      if (std::isfinite(f(i, j))) q.push({i, j});
  while (!q.empty()) {
    const auto [i, j] = q.front();
    q.pop();
    for (const auto& d : {std::pair{1, 0}, {-1, 0}, {0, 1}, {0, -1}}) {
      const int a = i + d.first, b = j + d.second;
      if (a < 0 || b < 0 || a >= f.nx || b >= f.ny || std::isfinite(f(a, b))) continue;
      f(a, b) = f(i, j), q.push({a, b});
    }
  }
}

struct Seat {
  std::string id;
  glass::Surface s;
  double x0 = 0, y0 = 0;
  Field glassAt, skin, wall, next, edge, apart, between;  // depths; from the opening's edge (- inside it); nearer to this window than to the next by; that post's width
  Field keep, base, face;                                       // as deep as the wall has to stay; the seat, still at depth 0
  std::vector<V3> rim;                                     // the opening's edge, on the glass
  Bent bent;
  bool flat = false, laid = false, skin1 = false;  // skin1: the body is a single skin there
  double depth = 0;
  size_t taken = 0, put = 0, taped = 0;  // cells; taped: that would have been, but for the tape
};

/** Points looked up by place: how far the nearest is, when within kReach. */
struct Near {
  static constexpr double kCell = 1.5, kReach = 6;
  std::unordered_map<int64_t, std::vector<V3>> at;
  V3 lo{kInf, kInf, kInf}, hi{-kInf, -kInf, -kInf};
  static int64_t key(int a, int b, int c) { return ((int64_t(a) + 4096) << 40) | ((int64_t(b) + 4096) << 20) | (int64_t(c) + 4096); }
  static int cell(double v) { return int(std::floor(v / kCell)); }
  void add(const V3& p) {
    at[key(cell(p[0]), cell(p[1]), cell(p[2]))].push_back(p);
    for (int k = 0; k < 3; ++k) lo[k] = std::min(lo[k], p[k]), hi[k] = std::max(hi[k], p[k]);
  }
  double from(const V3& p) const {
    double off = 0;  // (to the box round all of them)
    for (int k = 0; k < 3; ++k) {
      const double d = std::max({lo[k] - p[k], 0.0, p[k] - hi[k]});
      off += d * d;
    }
    if (!(off < kReach * kReach)) return kInf;
    const int c[3] = {cell(p[0]), cell(p[1]), cell(p[2])}, far = int(kReach / kCell);
    double best = kReach * kReach;
    for (int ring = 0; ring <= far && (ring - 1) * kCell < std::sqrt(best); ++ring)
      for (int i = -ring; i <= ring; ++i)
        for (int j = -ring; j <= ring; ++j)
          for (int k = -ring; k <= ring; k += std::max(std::abs(i), std::abs(j)) == ring ? 1 : std::max(1, 2 * ring)) {
            const auto it = at.find(key(c[0] + i, c[1] + j, c[2] + k));
            if (it == at.end()) continue;
            for (const V3& r : it->second) best = std::min(best, (r[0] - p[0]) * (r[0] - p[0]) + (r[1] - p[1]) * (r[1] - p[1]) + (r[2] - p[2]) * (r[2] - p[2]));
          }
    return best < kReach * kReach ? std::sqrt(best) : kInf;
  }
};

/** The space between two depths over the cells marked. */
Manifold slab(const Seat& q, const Field& front, const Field& back, std::vector<uint8_t> on) {
  const int nx = front.nx, ny = front.ny;
  const auto at = [&](int i, int j) -> uint8_t& { return on[size_t(j) * nx + i]; };
  for (bool again = true; again;) {  // (no two cells that meet in a corner only)
    again = false;
    for (int j = 0; j + 2 < ny; ++j)
      for (int i = 0; i + 2 < nx; ++i) {
        uint8_t &a = at(i, j), &b = at(i + 1, j), &c = at(i, j + 1), &d = at(i + 1, j + 1);
        if (a && d && !b && !c) a = d = 0, again = true;
        if (b && c && !a && !d) b = c = 0, again = true;
      }
  }
  // Cells side by side become one where both depths run straight there, to 3 thousandths: far fewer triangles for the same shape.
  constexpr int kMost = 16;
  constexpr double kStraight = 0.003;
  std::vector<uint8_t> wide(on.size(), 0);  // of the cell in a block's first corner: how many cells wide it is; 0: in another's block
  for (size_t c = 0; c < on.size(); ++c) wide[c] = on[c] ? 1 : 0;
  const auto size = [&](int i, int j) -> uint8_t& { return wide[size_t(j) * nx + i]; };
  const auto straight = [&](const Field& f, int i, int j, int n) {
    const double a = f(i, j), b = f(i + n, j), c = f(i, j + n), d = f(i + n, j + n);
    for (int y = 0; y <= n; ++y)
      for (int x = 0; x <= n; ++x) {
        const double u = double(x) / n, v = double(y) / n;
        if (!(std::fabs((a * (1 - u) + b * u) * (1 - v) + (c * (1 - u) + d * u) * v - f(i + x, j + y)) < kStraight)) return false;
      }
    return true;
  };
  for (int n = 2; n <= kMost; n *= 2)
    tbb::parallel_for(0, (ny - 1) / n, [&](int r) {
      const int j = r * n, h = n / 2;
      for (int i = 0; i + n < nx; i += n) {
        if (size(i, j) != h || size(i + h, j) != h || size(i, j + h) != h || size(i + h, j + h) != h || !straight(front, i, j, n) || !straight(back, i, j, n)) continue;
        size(i, j) = uint8_t(n), size(i + h, j) = size(i, j + h) = size(i + h, j + h) = 0;
      }
    });
  std::vector<uint8_t> used(on.size(), 0);  // points that are a block's corner
  for (int j = 0; j + 1 < ny; ++j)
    for (int i = 0; i + 1 < nx; ++i)
      if (const int n = size(i, j)) used[size_t(j) * nx + i] = used[size_t(j) * nx + i + n] = used[size_t(j + n) * nx + i] = used[size_t(j + n) * nx + i + n] = 1;
  MeshGL64 m;
  m.numProp = 3;
  std::vector<int64_t> id(size_t(nx) * ny, -1);
  const auto corner = [&](int i, int j) {
    int64_t& k = id[size_t(j) * nx + i];
    if (k < 0) {
      k = int64_t(m.vertProperties.size() / 3);
      for (const double z : {front(i, j), back(i, j)}) {
        const V3 p = q.s.fr.at(q.x0 + i * kGrid, q.y0 + j * kGrid, z);
        m.vertProperties.insert(m.vertProperties.end(), p.begin(), p.end());
      }
    }
    return uint64_t(k);
  };
  const auto tri = [&](uint64_t a, uint64_t b, uint64_t c) { m.triVerts.insert(m.triVerts.end(), {a, b, c}); };
  const auto side = [&](uint64_t a, uint64_t b) { tri(a, b, b + 1), tri(a, b + 1, a + 1); };
  std::vector<std::array<int, 2>> round;  // a block's edge, point by point: also where a smaller one beside it has its corner
  for (int j = 0; j + 1 < ny; ++j)
    for (int i = 0; i + 1 < nx; ++i) {
      const int n = size(i, j);
      if (!n) continue;
      round.clear();
      for (int k = 0; k < 4 * n; ++k) {
        const int e = k / n, t = k % n;
        const int x = e == 0 ? i + t : e == 1 ? i + n : e == 2 ? i + n - t : i, y = e == 0 ? j : e == 1 ? j + t : e == 2 ? j + n : j + n - t;
        if (used[size_t(y) * nx + x]) round.push_back({x, y});
      }
      if (round.size() == 4) {
        const uint64_t a = corner(i, j), b = corner(i + n, j), c = corner(i + n, j + n), d = corner(i, j + n);
        tri(a, c, b), tri(a, d, c), tri(a + 1, b + 1, c + 1), tri(a + 1, c + 1, d + 1);
      } else {
        const uint64_t o = corner(i + n / 2, j + n / 2);
        for (size_t k = 0; k < round.size(); ++k) {
          const uint64_t a = corner(round[k][0], round[k][1]), b = corner(round[(k + 1) % round.size()][0], round[(k + 1) % round.size()][1]);
          tri(o, b, a), tri(o + 1, a + 1, b + 1);
        }
      }
      // Its sides, where no cell lies beside it.
      for (size_t k = 0; k < round.size(); ++k) {
        const auto [x0, y0] = round[k];
        const auto [x1, y1] = round[(k + 1) % round.size()];
        const int cx = y0 == y1 ? std::min(x0, x1) : x0 == i ? i - 1 : i + n, cy = y0 == y1 ? (y0 == j ? j - 1 : j + n) : std::min(y0, y1);
        if (cx < 0 || cy < 0 || cx + 1 >= nx || cy + 1 >= ny || !at(cx, cy)) side(corner(x0, y0), corner(x1, y1));
      }
    }
  if (m.triVerts.empty()) return {};
  Manifold out(m);
  if (out.Status() != Manifold::Error::NoError) return {};
  return out.Simplify(0.008);
}

}  // namespace

namespace {
std::string say(double v) {
  char t[16];
  std::snprintf(t, sizeof t, "%g", v);
  return t;
}
}  // namespace

// ---------------------------------------------------------------- only where a cut was made
// (for this file and windowmake.cpp)
namespace {
/** Which triangles a cut made or cut through. from: per triangle of m the one of `before` it is (a part of), -1 for a new one. */
std::vector<uint8_t> freshOf(const Mesh& m, const std::vector<int32_t>& from, const Mesh& before) {
  std::vector<uint8_t> fresh(m.faceCount(), 0);
  tbb::parallel_for(size_t(0), m.faceCount(), [&](size_t t) {
    const int32_t f = t < from.size() ? from[t] : -1;
    bool is = f < 0 || size_t(f) >= before.faceCount();
    for (int k = 0; k < 3 && !is; ++k)
      for (int c = 0; c < 3; ++c) is = is || m.pos[size_t(m.idx[t * 3 + k]) * 3 + c] != before.pos[size_t(before.idx[size_t(f) * 3 + k]) * 3 + c];
    fresh[t] = is;
  });
  return fresh;
}
/** The space close round some triangles (those of a cut): everywhere else the body is as it was, and nobody has to look. */
class CutSpace {
 public:
  /** fresh: which of m's triangles. */
  CutSpace(const Mesh& m, const std::vector<uint8_t>& fresh) {
    float lo[3] = {INFINITY, INFINITY, INFINITY}, hi[3] = {-INFINITY, -INFINITY, -INFINITY};
    for (size_t t = 0; t < fresh.size(); ++t)
      if (fresh[t])
        for (int k = 0; k < 3; ++k)
          for (int c = 0; c < 3; ++c) lo[c] = std::min(lo[c], m.pos[size_t(m.idx[t * 3 + k]) * 3 + c]), hi[c] = std::max(hi[c], m.pos[size_t(m.idx[t * 3 + k]) * 3 + c]);
    if (!(lo[0] <= hi[0])) return;
    cell_ = std::max(0.4, std::max({double(hi[0]) - lo[0], double(hi[1]) - lo[1], double(hi[2]) - lo[2]}) / 400);
    for (int c = 0; c < 3; ++c) o_[c] = lo[c] - 2 * cell_, n_[c] = int((hi[c] - lo[c]) / cell_) + 5;
    on_.assign(size_t(n_[0]) * n_[1] * n_[2], 0);
    for (size_t t = 0; t < fresh.size(); ++t)
      if (fresh[t])
        walk(m, t, [&](const int (&a)[3], const int (&b)[3]) {
          for (int z = std::max(0, a[2] - 1); z <= std::min(n_[2] - 1, b[2] + 1); ++z)
            for (int y = std::max(0, a[1] - 1); y <= std::min(n_[1] - 1, b[1] + 1); ++y)
              for (int x = std::max(0, a[0] - 1); x <= std::min(n_[0] - 1, b[0] + 1); ++x) on_[at(x, y, z)] = 1;
          return false;
        });
  }
  bool empty() const { return on_.empty(); }
  /** Its separate places: per triangle the number of the one it comes in, -1 for none. count: how many there are. */
  std::vector<int32_t> places(const Mesh& m, size_t& count) const {
    std::vector<int32_t> cell(on_.size(), -1), up;
    std::vector<size_t> go;
    for (size_t c = 0; c < on_.size(); ++c) {
      if (!on_[c] || cell[c] >= 0) continue;
      const int32_t id = int32_t(up.size());
      up.push_back(id), go.assign(1, c), cell[c] = id;
      while (!go.empty()) {
        const size_t q = go.back();
        go.pop_back();
        const int x = int(q % n_[0]), y = int(q / n_[0] % n_[1]), z = int(q / n_[0] / n_[1]);
        for (int k = 0; k < 27; ++k) {
          const int a = x + k % 3 - 1, b = y + k / 3 % 3 - 1, d = z + k / 9 - 1;
          if (a < 0 || b < 0 || d < 0 || a >= n_[0] || b >= n_[1] || d >= n_[2]) continue;
          const size_t e = at(a, b, d);
          if (on_[e] && cell[e] < 0) cell[e] = id, go.push_back(e);
        }
      }
    }
    const auto root = [&](int32_t i) {
      while (up[size_t(i)] != i) i = up[size_t(i)] = up[size_t(up[size_t(i)])];
      return i;
    };
    std::vector<int32_t> of(m.faceCount(), -1);
    for (size_t t = 0; t < of.size(); ++t)  // (a triangle that reaches from one place to another makes them one)
      walk(m, t, [&](const int (&a)[3], const int (&b)[3]) {
        for (int z = std::max(0, a[2]); z <= std::min(n_[2] - 1, b[2]); ++z)
          for (int y = std::max(0, a[1]); y <= std::min(n_[1] - 1, b[1]); ++y)
            for (int x = std::max(0, a[0]); x <= std::min(n_[0] - 1, b[0]); ++x)
              if (const int32_t c = cell[at(x, y, z)]; c >= 0) {
                if (of[t] < 0) of[t] = c;
                else if (root(c) != root(of[t])) up[size_t(root(c))] = root(of[t]);
              }
        return false;
      });
    std::vector<int32_t> name(up.size(), -1);
    count = 0;
    for (int32_t& o : of)
      if (o >= 0) {
        int32_t& n = name[size_t(root(o))];
        o = n = n < 0 ? int32_t(count++) : n;
      }
    return of;
  }
  /** Per triangle: does it come in there? */
  std::vector<uint8_t> meets(const Mesh& m) const {
    std::vector<uint8_t> in(m.faceCount(), 0);
    if (empty()) return in;
    tbb::parallel_for(size_t(0), m.faceCount(), [&](size_t t) {
      in[t] = walk(m, t, [&](const int (&a)[3], const int (&b)[3]) {
        for (int z = std::max(0, a[2]); z <= std::min(n_[2] - 1, b[2]); ++z)
          for (int y = std::max(0, a[1]); y <= std::min(n_[1] - 1, b[1]); ++y)
            for (int x = std::max(0, a[0]); x <= std::min(n_[0] - 1, b[0]); ++x)
              if (on_[at(x, y, z)]) return true;
        return false;
      });
    });
    return in;
  }

 private:
  double cell_ = 0.4, o_[3] = {0, 0, 0};
  int n_[3] = {0, 0, 0};
  std::vector<uint8_t> on_;
  size_t at(int x, int y, int z) const { return (size_t(z) * n_[1] + y) * n_[0] + x; }
  // The cells a triangle runs through, in small pieces (a long one lies in few of the cells its box has).
  template <typename Say>
  bool walk(const Mesh& m, size_t t, const Say& say) const {
    std::array<V3, 3> p;
    for (int k = 0; k < 3; ++k)
      for (int c = 0; c < 3; ++c) p[k][c] = m.pos[size_t(m.idx[t * 3 + k]) * 3 + c];
    return part(p, 0, say);
  }
  template <typename Say>
  bool part(const std::array<V3, 3>& p, int deep, const Say& say) const {
    int a[3], b[3], wide = 0;
    for (int c = 0; c < 3; ++c) {
      const double lo = std::min({p[0][c], p[1][c], p[2][c]}), hi = std::max({p[0][c], p[1][c], p[2][c]});
      if (hi < o_[c] || lo > o_[c] + n_[c] * cell_) return false;
      a[c] = int(std::floor((std::max(lo, o_[c]) - o_[c]) / cell_)), b[c] = int(std::floor((std::min(hi, o_[c] + n_[c] * cell_) - o_[c]) / cell_)), wide += b[c] - a[c];
    }
    if (wide <= 3 || deep > 24) return say(a, b);
    int k = 0;
    double most = -1;
    for (int e = 0; e < 3; ++e) {
      const V3 &u = p[e], &v = p[(e + 1) % 3];
      const double l = (u[0] - v[0]) * (u[0] - v[0]) + (u[1] - v[1]) * (u[1] - v[1]) + (u[2] - v[2]) * (u[2] - v[2]);
      if (l > most) most = l, k = e;
    }
    const V3 &u = p[k], &v = p[(k + 1) % 3], &w = p[(k + 2) % 3], h{(u[0] + v[0]) / 2, (u[1] + v[1]) / 2, (u[2] + v[2]) / 2};
    return part({u, h, w}, deep + 1, say) || part({h, v, w}, deep + 1, say);
  }
};

/**
 * The triangles of one place, to be moved apart where they run through each other: a corner goes a few hundredths aside, or on to
 * the corner next to it. Only a corner that nothing else holds on to moves. A place where nothing helps (two surfaces of the model
 * itself that cross there, or lie on each other) is left as soon as that is clear, and no place takes longer than its share of work.
 */
struct Knot {
  using Vec = master::Vec;
  std::vector<Vec> p;
  std::vector<std::array<uint32_t, 3>> f;
  std::vector<uint8_t> live, fixed;  // of a triangle; of a corner: it has to stay where it is
  std::vector<std::vector<uint32_t>> of;  // the triangles at each corner
  struct Box {
    float lo[3], hi[3];
    bool meets(const Box& b) const { return lo[0] <= b.hi[0] && hi[0] >= b.lo[0] && lo[1] <= b.hi[1] && hi[1] >= b.lo[1] && lo[2] <= b.hi[2] && hi[2] >= b.lo[2]; }
    void add(const Box& b) {
      for (int k = 0; k < 3; ++k) lo[k] = std::min(lo[k], b.lo[k]), hi[k] = std::max(hi[k], b.hi[k]);
    }
  };
  std::vector<Box> box;
  std::vector<Vec> way;  // a triangle's facing
  std::vector<double> size;  // and its area
  static constexpr double kFlat = 1e-10;  // mm2: a triangle this small is a needle only a cut leaves
  size_t work = 0, most = 0;  // boxes looked at, and how many it may be
  bool turns = false;         // whether edges may be turned as well

  void boxOf(uint32_t t) {
    for (int k = 0; k < 3; ++k) {
      const float a = float(p[f[t][0]][k]), b = float(p[f[t][1]][k]), c = float(p[f[t][2]][k]);
      box[t].lo[k] = std::min({a, b, c}), box[t].hi[k] = std::max({a, b, c});
    }
    const Vec n = cross(p[f[t][1]] - p[f[t][0]], p[f[t][2]] - p[f[t][0]]);
    const double l = length(n);
    size[t] = l / 2, way[t] = l > 1e-14 ? n * (1 / l) : Vec{};
  }
  void ready() {
    live.assign(f.size(), 1), box.resize(f.size()), way.resize(f.size()), size.resize(f.size()), of.assign(p.size(), {});
    for (uint32_t t = 0; t < f.size(); ++t) {
      boxOf(t);
      for (const uint32_t v : f[t]) of[v].push_back(t);
    }
  }
  Mesh mesh() const {
    Mesh m;
    for (const Vec& v : p) m.pos.insert(m.pos.end(), {float(v.x), float(v.y), float(v.z)});
    for (size_t t = 0; t < f.size(); ++t)
      if (live[t]) m.idx.insert(m.idx.end(), f[t].begin(), f[t].end());
    return m;
  }
  /** An edge of i runs through the inside of j. (The same measures as master::troubleOf has.) */
  bool through(uint32_t i, uint32_t j) const {
    const Vec& n = way[j];
    if (size[j] < 5e-10) return false;
    const auto& g = f[j];
    const Vec &A = p[g[0]], &B = p[g[1]], &C = p[g[2]];
    for (int e = 0; e < 3; ++e) {
      const uint32_t u = f[i][e], v = f[i][(e + 1) % 3];
      if (u == g[0] || u == g[1] || u == g[2] || v == g[0] || v == g[1] || v == g[2]) continue;
      const double d1 = dot(p[u] - A, n), d2 = dot(p[v] - A, n);
      if (d1 * d2 >= 0 || std::min(std::fabs(d1), std::fabs(d2)) < 1e-6) continue;
      const Vec at = p[u] + (p[v] - p[u]) * (d1 / (d1 - d2));
      if (dot(cross(B - A, at - A), n) > 0 && dot(cross(C - B, at - B), n) > 0 && dot(cross(A - C, at - C), n) > 0) return true;
    }
    return false;
  }
  /** One lies flat on the other. */
  bool onEachOther(uint32_t i, uint32_t j) const {
    const double a = size[i], b = size[j];
    if (2 * a < 1e-9 || 2 * b < 1e-9 || std::fabs(dot(way[i], way[j])) < 0.999999) return false;
    const auto slim = [&](uint32_t t) { return 2 * size[t] / std::max({length(p[f[t][1]] - p[f[t][0]]), length(p[f[t][2]] - p[f[t][1]]), length(p[f[t][0]] - p[f[t][2]])}) < 1.5e-3; };
    if (slim(i) || slim(j)) return false;
    const auto &s = f[a < b ? i : j], &l = f[a < b ? j : i];
    const Vec c = (p[s[0]] + p[s[1]] + p[s[2]]) * (1.0 / 3);
    return length(c - master::nearestOnTriangle(c, p[l[0]], p[l[1]], p[l[2]])) < 1.5e-6;
  }
  /** The triangles whose box meets this one. */
  void close(const Box& b, std::vector<uint32_t>& to) {
    to.clear(), work += f.size();
    for (uint32_t t = 0; t < f.size(); ++t)
      if (box[t].meets(b) && live[t]) to.push_back(t);
  }
  int crossed(uint32_t i, const std::vector<uint32_t>& near, std::vector<uint32_t>* with = nullptr) {
    int n = 0;
    work += near.size();
    if (!live[i]) return 0;
    for (const uint32_t j : near)
      if (j != i && live[j] && box[i].meets(box[j]) && (work += 8, through(i, j) || through(j, i) || onEachOther(i, j))) {
        ++n;
        if (with) with->push_back(j);
      }
    return n;
  }
  std::vector<uint32_t> around(uint32_t v) const {
    std::vector<uint32_t> r;
    for (const uint32_t t : of[v])
      if (live[t]) r.push_back(t);
    return r;
  }
  std::vector<uint32_t> ring(uint32_t v) const {
    std::vector<uint32_t> r;
    for (const uint32_t t : of[v])
      if (live[t])
        for (const uint32_t w : f[t])
          if (w != v) r.push_back(w);
    std::sort(r.begin(), r.end());
    r.erase(std::unique(r.begin(), r.end()), r.end());
    return r;
  }
  /** What is wrong with these triangles: how many others they cross, and needles. No further than `most`. */
  double wrong(const std::vector<uint32_t>& t, const std::vector<uint32_t>& near, double most) {
    double s = 0;
    for (const uint32_t j : t) {
      if (!live[j]) continue;
      s += crossed(j, near) + (size[j] < kFlat ? 0.5 : 0);
      if (s >= most) break;
    }
    return s;
  }
  /**
   * Two triangles beside each other, divided along the other way across, where that ends a crossing: no corner moves, and the
   * surface goes no further than `off` from where it was. The edges of these triangles are tried.
   */
  bool turnEdge(const std::vector<uint32_t>& some, double off) {
    std::vector<uint32_t> near;
    for (const uint32_t t : some)
      for (int e = 0; e < 3 && live[t]; ++e) {
        const uint32_t a = f[t][e], b = f[t][(e + 1) % 3], c = f[t][(e + 2) % 3];
        uint32_t o = UINT32_MAX, d = 0;
        int beside = 0;
        for (const uint32_t s : of[a])
          if (s != t && live[s])
            for (int k = 0; k < 3; ++k)
              if (f[s][k] == b && f[s][(k + 1) % 3] == a) o = s, d = f[s][(k + 2) % 3], ++beside;
              else if (f[s][k] == a && f[s][(k + 1) % 3] == b) beside = 9;
        // (between two corners that others hold on to, one of those may have that edge already)
        if (beside != 1 || c == d || (fixed[c] && fixed[d])) continue;
        const std::vector<uint32_t> rc = ring(c);
        if (std::binary_search(rc.begin(), rc.end(), d)) continue;
        const Vec n = size[t] > size[o] ? way[t] : way[o];
        if (std::fabs(dot(p[d] - p[a], way[t])) > off && std::fabs(dot(p[c] - p[a], way[o])) > off) continue;
        Box room = box[t];
        room.add(box[o]), close(room, near);
        const std::vector<uint32_t> both{t, o};
        const double before = wrong(both, near, kInf);
        if (before <= 0) continue;
        const auto ft = f[t], fo = f[o];
        f[t] = {a, d, c}, f[o] = {d, b, c}, boxOf(t), boxOf(o);
        if (dot(way[t], n) > 0.7 && dot(way[o], n) > 0.7 && wrong(both, near, before) < before) {
          std::vector<uint32_t>&la = of[a], &lb = of[b];
          la.erase(std::remove(la.begin(), la.end(), o), la.end()), lb.erase(std::remove(lb.begin(), lb.end(), t), lb.end());
          of[c].push_back(o), of[d].push_back(t);
          return true;
        }
        f[t] = ft, f[o] = fo, boxOf(t), boxOf(o);
      }
    return false;
  }
  /** faces: the ones that cross something. reach: how far a corner may go to join the next one. patience: after how many rounds without any gain it stops. */
  void loosen(const std::vector<uint32_t>& faces, double reach, int patience) {
    std::mt19937 dice(5);
    const auto roll = [&] { return double(dice()) / 2147483648.0 - 1; };
    const auto rounded = [](const Vec& v) { return Vec{double(float(v.x)), double(float(v.y)), double(float(v.z))}; };
    struct Move {
      double far;
      uint32_t v;
      int64_t onto;  // the corner it is joined to, or -1
      Vec to;
    };
    std::set<uint32_t> open(faces.begin(), faces.end());
    std::vector<uint32_t> near, with;
    std::vector<Move> moves;
    int idle = 0;
    for (int round = 0; round < 24 && !open.empty() && idle < patience; ++round) {
      const std::vector<uint32_t> now(open.begin(), open.end());
      open.clear(), ++idle;
      for (const uint32_t i : now) {
        if (work > most) return;
        if (!live[i]) continue;
        with.clear(), close(box[i], near);
        if (!crossed(i, near, &with) && size[i] >= kFlat) continue;
        with.push_back(i);
        if (turns && turnEdge(with, 0.25 * reach)) {
          idle = 0;
          open.insert(with.begin(), with.end());
          continue;
        }
        std::set<uint32_t> corners;
        for (const uint32_t j : with)
          for (const uint32_t v : f[j])
            if (!fixed[v]) corners.insert(v);
        moves.clear();
        for (const uint32_t v : corners) {
          for (const uint32_t w : ring(v))
            if (const double d = length(p[v] - p[w]); d < reach * (1 + round * 0.05)) moves.push_back({d, v, int64_t(w), p[w]});
          Vec n;
          for (const uint32_t t : around(v)) n = n + way[t];
          for (int q = 0; q < 4; ++q) {
            const double s = (q < 2 ? 0.0375 : 0.15) * reach * (1 + round * 0.15);
            moves.push_back({s, v, -1, rounded(p[v] + unit(n * (q & 1 ? -1.0 : 1.0) + Vec{roll(), roll(), roll()}) * s)});
          }
        }
        // (and right through the triangle it is in, to just past its other side)
        for (const uint32_t j : with)
          for (size_t q = 0; q < with.size() && turns; ++q)
            for (const uint32_t v : f[with[q]]) {
              if (fixed[v] || with[q] == j || size[j] < 1e-6 || f[j][0] == v || f[j][1] == v || f[j][2] == v) continue;
              const double high = dot(p[v] - p[f[j][0]], way[j]);
              if (std::fabs(high) > 0.6 * reach) continue;
              moves.push_back({std::fabs(high), v, -1, rounded(p[v] - way[j] * (high + (high > 0 ? 0.002 : -0.002)))});
            }
        std::stable_sort(moves.begin(), moves.end(), [](const Move& a, const Move& b) { return a.far < b.far; });
        std::unordered_map<uint32_t, double> known;  // what is wrong round a corner that is only moved
        for (const Move& mv : moves) {
          const std::vector<uint32_t> av = around(mv.v);
          if (av.empty()) continue;
          std::vector<Vec> was;
          for (const uint32_t t : av) was.push_back(size[t] < 1e-5 ? Vec{} : way[t]);
          const auto steady = [&](double least) {  // no triangle turned over
            for (size_t q = 0; q < av.size(); ++q)
              if (live[av[q]] && dot(was[q], was[q]) > 0.25 && dot(way[av[q]], was[q]) < least) return false;
            return true;
          };
          std::vector<uint32_t> all = av;
          if (mv.onto >= 0) {
            const uint32_t w = uint32_t(mv.onto);
            const std::vector<uint32_t> rv = ring(mv.v), rw = ring(w);
            if (!std::binary_search(rv.begin(), rv.end(), w)) continue;
            int common = 0, shared = 0;
            for (const uint32_t x : rv) common += std::binary_search(rw.begin(), rw.end(), x);
            for (const uint32_t t : av)
              for (const uint32_t x : f[t]) shared += x == w;
            if (common != 2 || shared != 2) continue;  // (joined they would pinch the surface)
            for (const uint32_t t : around(w))
              if (std::find(all.begin(), all.end(), t) == all.end()) all.push_back(t);
          }
          // All that is near before and after the move.
          Box room = box[av[0]];
          for (const uint32_t t : all) room.add(box[t]);
          for (int k = 0; k < 3; ++k) room.lo[k] = std::min(room.lo[k], float(mv.to[k])), room.hi[k] = std::max(room.hi[k], float(mv.to[k]));
          const Vec old = p[mv.v];
          std::vector<std::array<uint32_t, 3>> held;
          for (const uint32_t t : av) held.push_back(f[t]);
          const auto go = [&] {
            if (mv.onto < 0) p[mv.v] = mv.to;
            for (const uint32_t t : av) {
              if (mv.onto >= 0) {
                if (std::find(f[t].begin(), f[t].end(), uint32_t(mv.onto)) != f[t].end()) live[t] = 0;
                else std::replace(f[t].begin(), f[t].end(), mv.v, uint32_t(mv.onto));
              }
              boxOf(t);
            }
          };
          const auto back = [&] {
            p[mv.v] = old;
            for (size_t q = 0; q < av.size(); ++q) f[av[q]] = held[q], live[av[q]] = 1, boxOf(av[q]);
          };
          go();
          if (!steady(mv.onto < 0 ? 0.3 : 0.5)) {
            back();
            continue;
          }
          back(), close(room, near);
          double before = -1;
          if (const auto k = known.find(mv.v); mv.onto < 0 && k != known.end()) before = k->second;
          if (before < 0) before = wrong(all, near, kInf);
          if (mv.onto < 0) known[mv.v] = before;
          if (before <= 0) continue;
          go();
          if (wrong(all, near, before) >= before) {
            back();
            continue;
          }
          idle = 0, known.clear();
          for (const uint32_t t : all)
            if (live[t]) open.insert(t);
          if (mv.onto >= 0) {
            for (const uint32_t t : av)
              if (live[t]) of[size_t(mv.onto)].push_back(t);
            of[mv.v].clear();
            break;
          }
          close(box[i], near);
          if (!crossed(i, near)) break;
        }
        if (live[i] && (close(box[i], near), crossed(i, near))) open.insert(i);
      }
    }
  }
};

/** Some of a mesh's triangles by themselves. */
Mesh someOf(const Mesh& m, const std::vector<uint8_t>& in) {
  Mesh part;
  std::vector<uint32_t> to(m.vertexCount(), UINT32_MAX);
  for (size_t t = 0; t < in.size(); ++t) {
    if (!in[t]) continue;
    for (int k = 0; k < 3; ++k) {
      const uint32_t v = m.idx[t * 3 + k];
      if (to[v] == UINT32_MAX) {
        to[v] = uint32_t(part.pos.size() / 3);
        part.pos.insert(part.pos.end(), m.pos.begin() + std::ptrdiff_t(v) * 3, m.pos.begin() + std::ptrdiff_t(v) * 3 + 3);
      }
      part.idx.push_back(to[v]);
    }
  }
  return part;
}
}  // namespace

/**
 * A cut leaves corners that say nothing: along a straight line, or in the middle of a flat place, often with triangles between them
 * thinner than a thousandth. Those a cut made (never one the body had) go on to a corner beside them when the surface stays where it
 * is, to a thousandth of a millimetre. from: as freshOf, and kept in step.
 */
void evenAtCut(Mesh& m, std::vector<int32_t>& from, const Mesh& before) {
  constexpr double kOff = 1e-3, kThin = 2e-4;  // mm: how far the surface may move; a triangle this thin does not tell which way it faces
  const std::vector<uint8_t> fresh = freshOf(m, from, before);
  // 0: far from the cut, 1: beside it, 2: made by the cut
  std::vector<uint8_t> kind(m.vertexCount(), 0);
  for (size_t t = 0; t < fresh.size(); ++t)
    if (fresh[t])
      for (int k = 0; k < 3; ++k) kind[m.idx[t * 3 + k]] = 2;
  for (size_t t = 0; t < fresh.size(); ++t)
    for (int k = 0; k < 3; ++k) {
      uint8_t& is = kind[m.idx[t * 3 + k]];
      if (is != 2) continue;
      if (!fresh[t]) is = 1;
      else if (from[t] >= 0)
        for (int c = 0; c < 3 && is == 2; ++c) {
          const float *a = &m.pos[size_t(m.idx[t * 3 + k]) * 3], *b = &before.pos[size_t(before.idx[size_t(from[t]) * 3 + c]) * 3];
          if (a[0] == b[0] && a[1] == b[1] && a[2] == b[2]) is = 1;
        }
    }
  std::vector<std::vector<uint32_t>> of(m.vertexCount());
  for (uint32_t t = 0; t < fresh.size(); ++t)
    for (int k = 0; k < 3; ++k)
      if (const uint32_t v = m.idx[size_t(t) * 3 + k]; kind[v]) of[v].push_back(t);
  std::vector<uint8_t> live(m.faceCount(), 1);
  const auto at = [&](uint32_t v) { return V3{m.pos[size_t(v) * 3], m.pos[size_t(v) * 3 + 1], m.pos[size_t(v) * 3 + 2]}; };
  const auto minus = [](const V3& a, const V3& b) { return V3{a[0] - b[0], a[1] - b[1], a[2] - b[2]}; };
  const auto dot = [](const V3& a, const V3& b) { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; };
  struct Face {
    V3 n;         // its facing
    double high;  // how thin it is
  };
  const auto faceOf = [&](const V3& a, const V3& b, const V3& c) {
    const V3 u = minus(b, a), v = minus(c, a), w = minus(c, b), n{u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]};
    const double l = std::sqrt(dot(n, n)), longest = std::sqrt(std::max({dot(u, u), dot(v, v), dot(w, w)}));
    return l > 0 ? Face{{n[0] / l, n[1] / l, n[2] / l}, l / longest} : Face{{0, 0, 0}, 0};
  };
  const auto ringOf = [&](uint32_t v, std::vector<uint32_t>& ring) {  // the corners round it, each once; false at an open edge
    std::vector<uint32_t>& r = of[v];
    r.erase(std::remove_if(r.begin(), r.end(), [&](uint32_t t) { return !live[t] || (m.idx[size_t(t) * 3] != v && m.idx[size_t(t) * 3 + 1] != v && m.idx[size_t(t) * 3 + 2] != v); }), r.end());
    ring.clear();
    for (const uint32_t t : r)
      for (int k = 0; k < 3; ++k)
        if (const uint32_t w = m.idx[size_t(t) * 3 + k]; w != v) ring.push_back(w);
    std::sort(ring.begin(), ring.end());
    bool whole = ring.size() % 2 == 0;
    for (size_t i = 0; i + 1 < ring.size() && whole; i += 2) whole = ring[i] == ring[i + 1] && (i + 2 >= ring.size() || ring[i + 2] != ring[i]);
    ring.erase(std::unique(ring.begin(), ring.end()), ring.end());
    return whole && ring.size() > 2;
  };
  std::vector<uint32_t> todo, next, ring, other;
  for (uint32_t v = 0; v < kind.size(); ++v)
    if (kind[v] == 2) todo.push_back(v);
  bool any = false;
  std::vector<Face> face;
  for (int pass = 0; pass < 8 && !todo.empty(); ++pass) {
    next.clear();
    for (const uint32_t v : todo) {
      if (!ringOf(v, ring)) continue;
      const V3 p = at(v);
      const std::vector<uint32_t> round = of[v];
      face.clear();
      double thinnest = INFINITY;
      for (const uint32_t t : round) face.push_back(faceOf(at(m.idx[size_t(t) * 3]), at(m.idx[size_t(t) * 3 + 1]), at(m.idx[size_t(t) * 3 + 2]))), thinnest = std::min(thinnest, face.back().high);
      uint32_t best = UINT32_MAX;
      double bestHigh = -1;
      for (const uint32_t w : ring) {
        const V3 q = at(w), step = minus(q, p);
        bool good = true;
        for (const Face& f : face) good = good && (f.high < kThin || std::fabs(dot(f.n, step)) <= kOff);
        if (!good) continue;
        double high = INFINITY;
        for (size_t i = 0; i < round.size() && good; ++i) {
          const uint32_t* c = &m.idx[size_t(round[i]) * 3];
          if (c[0] == w || c[1] == w || c[2] == w) continue;
          const Face now = faceOf(c[0] == v ? q : at(c[0]), c[1] == v ? q : at(c[1]), c[2] == v ? q : at(c[2]));
          high = std::min(high, now.high);
          if (now.high < kThin) continue;
          if (face[i].high >= kThin) good = dot(now.n, face[i].n) > 0.5;
          else good = std::any_of(face.begin(), face.end(), [&](const Face& f) { return f.high >= kThin && dot(now.n, f.n) > 0.5; });
        }
        if (good && high > bestHigh) best = w, bestHigh = high;
      }
      if (best == UINT32_MAX || bestHigh < std::min(thinnest, 0.02)) continue;  // (never thinner triangles than there were)
      if (!kind[best] || !ringOf(best, other)) continue;
      size_t common = 0;
      for (const uint32_t w : ring) common += std::binary_search(other.begin(), other.end(), w);
      if (common != 2) continue;  // (joined they would pinch the surface)
      for (const uint32_t t : round) {
        uint32_t* c = &m.idx[size_t(t) * 3];
        if (c[0] == best || c[1] == best || c[2] == best) live[t] = 0;
        else {
          for (int k = 0; k < 3; ++k)
            if (c[k] == v) c[k] = best;
          of[best].push_back(t);
        }
      }
      of[v].clear(), kind[v] = 0, any = true;
      for (const uint32_t w : ring)
        if (kind[w] == 2) next.push_back(w);
    }
    std::sort(next.begin(), next.end());
    next.erase(std::unique(next.begin(), next.end()), next.end());
    next.erase(std::remove_if(next.begin(), next.end(), [&](uint32_t v) { return kind[v] != 2; }), next.end());
    std::swap(todo, next);
  }
  if (!any) return;
  std::vector<uint32_t> kept;
  std::vector<int32_t> was;
  for (size_t t = 0; t < live.size(); ++t)
    if (live[t]) kept.insert(kept.end(), {m.idx[t * 3], m.idx[t * 3 + 1], m.idx[t * 3 + 2]}), was.push_back(from[t]);
  m = compact(m.pos, kept).mesh, from = std::move(was);
}

/** Loose bits a cut left behind, too small to print or to see (under a cubic millimetre): off. What the body had itself stays.
 *  from: as freshOf, and kept in step. */
int dropDust(Mesh& m, std::vector<int32_t>& from, const Mesh& before) {
  const std::vector<uint8_t> fresh = freshOf(m, from, before);
  std::vector<uint32_t> up(m.vertexCount());
  for (uint32_t i = 0; i < up.size(); ++i) up[i] = i;
  const auto root = [&](uint32_t i) {
    while (up[i] != i) i = up[i] = up[up[i]];
    return i;
  };
  for (size_t i = 0; i < m.idx.size(); i += 3)
    for (int c = 1; c < 3; ++c) up[root(m.idx[i + c])] = root(m.idx[i]);
  struct Bit {
    double volume = 0, area = 0, n[3] = {0, 0, 0};
    float lo[3] = {INFINITY, INFINITY, INFINITY}, hi[3] = {-INFINITY, -INFINITY, -INFINITY};
    bool cut = false;
  };
  std::vector<int32_t> name(up.size(), -1);
  std::vector<Bit> bits;
  std::vector<int32_t> of(m.faceCount());
  for (size_t f = 0; f < of.size(); ++f) {
    const uint32_t r = root(m.idx[f * 3]);
    if (name[r] < 0) name[r] = int32_t(bits.size()), bits.emplace_back();
    Bit& b = bits[size_t(of[f] = name[r])];
    const float *p = &m.pos[size_t(r) * 3], *c[3] = {&m.pos[size_t(m.idx[f * 3]) * 3], &m.pos[size_t(m.idx[f * 3 + 1]) * 3], &m.pos[size_t(m.idx[f * 3 + 2]) * 3]};
    double e[3][3];
    for (int k = 0; k < 3; ++k)
      for (int x = 0; x < 3; ++x) e[k][x] = double(c[k][x]) - p[x], b.lo[x] = std::min(b.lo[x], c[k][x]), b.hi[x] = std::max(b.hi[x], c[k][x]);
    const V3 u{e[1][0] - e[0][0], e[1][1] - e[0][1], e[1][2] - e[0][2]}, v{e[2][0] - e[0][0], e[2][1] - e[0][1], e[2][2] - e[0][2]};
    const V3 n{(u[1] * v[2] - u[2] * v[1]) / 2, (u[2] * v[0] - u[0] * v[2]) / 2, (u[0] * v[1] - u[1] * v[0]) / 2};
    b.volume += (e[0][0] * n[0] + e[0][1] * n[1] + e[0][2] * n[2]) / 3, b.area += std::sqrt(n[0] * n[0] + n[1] * n[1] + n[2] * n[2]), b.cut = b.cut || fresh[f];
    for (int x = 0; x < 3; ++x) b.n[x] += n[x];
  }
  if (bits.size() < 2) return 0;
  std::vector<uint8_t> drop(bits.size(), 0);
  int gone = 0;
  size_t largest = 0;
  for (size_t i = 1; i < bits.size(); ++i)
    if (bits[i].area > bits[largest].area) largest = i;
  for (size_t i = 0; i < bits.size(); ++i) {
    const Bit& b = bits[i];
    // (a closed piece has as much facing one way as the other; a scrap of a single skin has no volume to go by)
    const bool shut = std::sqrt(b.n[0] * b.n[0] + b.n[1] * b.n[1] + b.n[2] * b.n[2]) < 1e-3 * b.area;
    const double wide = std::max({b.hi[0] - b.lo[0], b.hi[1] - b.lo[1], b.hi[2] - b.lo[2]});
    drop[i] = i != largest && b.cut && (shut ? std::fabs(b.volume) < 1 : wide < 1), gone += drop[i];
  }
  if (!gone) return 0;
  std::vector<uint32_t> kept;
  std::vector<int32_t> was;
  for (size_t f = 0; f < of.size(); ++f)
    if (!drop[size_t(of[f])]) kept.insert(kept.end(), {m.idx[f * 3], m.idx[f * 3 + 1], m.idx[f * 3 + 2]}), was.push_back(f < from.size() ? from[f] : -1);
  m = compact(m.pos, kept).mesh, from = std::move(was);
  return gone;
}

/** Is the body a single skin at a window with this rim? (Most of a few points on it say so.) */
bool skinAt(const work::Body& body, const std::vector<V3>& rim) {
  if (!body.anySkin() || rim.empty()) return false;
  int skin = 0;
  for (int k = 0; k < 5; ++k) {
    const V3& p = rim[rim.size() * size_t(k) / 5];
    skin += body.kindAt({p[0], p[1], p[2]}) == work::Kind::Skin;
  }
  return skin > 2;
}
/** applyChange could not make the change, and gave the body back as it was. */
bool cutFailed(const work::Done& d) {
  return !d.notes.empty() && d.notes.back().rfind("The cut could not be made", 0) == 0;
}

/**
 * A change made in a body: of which some parts have a wall and others are a single skin, in each kind by itself (the last argument:
 * is it the skins?), so that the faces a cut leaves in a wall are not taken for faces that hang in the air behind a skin. Any other
 * body gets it whole. A tool that `change` leaves out it tells in Done::missed; missed at the end is what neither kind had a use for.
 */
work::Done changeByKind(const work::Body& body, const Mesh& mesh, const std::function<work::Done(const work::Body&, const Mesh&, bool)>& change) {
  bool wall = false;
  for (const work::Piece& p : body.pieces) wall = wall || (p.kind == work::Kind::Wall && !p.aside && p.volume > 0);
  if (!wall || !body.anySkin()) return change(body, mesh, body.anySkin());
  struct Part {
    Mesh mesh;
    std::vector<int32_t> own;  // of its triangles: the one of the whole
    std::vector<uint32_t> corner;  // of its corners: the one of the whole
    work::Body body;
    work::Done done;
  };
  std::array<Part, 2> part;  // walls, skins
  std::vector<uint32_t> to[2] = {std::vector<uint32_t>(mesh.vertexCount(), UINT32_MAX), std::vector<uint32_t>(mesh.vertexCount(), UINT32_MAX)};
  for (size_t f = 0; f < mesh.faceCount(); ++f) {
    const int32_t of = body.pieceOf[f];
    const size_t k = of < 0 || body.pieces[size_t(of)].aside || body.pieces[size_t(of)].kind == work::Kind::Skin ? 1 : 0;
    for (size_t c = 0; c < 3; ++c) {
      const uint32_t v = mesh.idx[f * 3 + c];
      if (to[k][v] == UINT32_MAX) {
        to[k][v] = uint32_t(part[k].corner.size()), part[k].corner.push_back(v);
        part[k].mesh.pos.insert(part[k].mesh.pos.end(), mesh.pos.begin() + std::ptrdiff_t(v) * 3, mesh.pos.begin() + std::ptrdiff_t(v) * 3 + 3);
      }
      part[k].mesh.idx.push_back(to[k][v]);
    }
    part[k].own.push_back(int32_t(f));
  }
  tbb::parallel_for(size_t(0), size_t(2), [&](size_t k) {
    work::Options as;
    as.force = k ? work::Kind::Skin : work::Kind::Wall;
    part[k].body = work::bodyOf(part[k].mesh, as);
  });
  if (!part[0].body.ok() || !part[1].body.ok()) return change(body, mesh, true);  // (they are no bodies by themselves: a hollow in a skin)
  for (size_t k = 0; k < 2; ++k) {
    part[k].done = change(part[k].body, part[k].mesh, k == 1);
    if (cutFailed(part[k].done)) return part[k].done;
  }
  // Together again, in the order they had.
  work::Done all;
  std::vector<std::array<int64_t, 3>> order;  // the triangle it was, whose, which
  std::vector<uint32_t> first;
  for (size_t k = 0; k < 2; ++k) {
    work::Done& d = part[k].done;
    first.push_back(uint32_t(all.mesh.vertexCount()));
    all.mesh.pos.insert(all.mesh.pos.end(), d.mesh.pos.begin(), d.mesh.pos.end());
    for (size_t t = 0; t < d.mesh.faceCount(); ++t) order.push_back({d.from[t] < 0 ? int64_t(mesh.faceCount()) : int64_t(part[k].own[size_t(d.from[t])]), int64_t(k), int64_t(t)});
    all.crumbs += d.crumbs, all.cleaned += d.cleaned, all.untouched += d.untouched;
    all.bits.insert(all.bits.end(), d.bits.begin(), d.bits.end()), all.loose.insert(all.loose.end(), d.loose.begin(), d.loose.end());
  }
  std::sort(order.begin(), order.end());
  for (const auto& [was, k, t] : order) {
    for (size_t c = 0; c < 3; ++c) all.mesh.idx.push_back(first[size_t(k)] + part[size_t(k)].done.mesh.idx[size_t(t) * 3 + c]);
    all.from.push_back(was < int64_t(mesh.faceCount()) ? int32_t(was) : -1);
  }
  std::vector<std::string> a = part[0].done.missed, b = part[1].done.missed;
  std::sort(a.begin(), a.end()), std::sort(b.begin(), b.end());
  std::set_intersection(a.begin(), a.end(), b.begin(), b.end(), std::back_inserter(all.missed));
  all.notes = body.notes;
  for (const Part& p : part)
    for (const std::string& n : p.done.notes)
      if (!std::count(p.body.notes.begin(), p.body.notes.end(), n) && !std::count(all.notes.begin(), all.notes.end(), n)) all.notes.push_back(n);
  return all;
}

/** Triangles that run through each other close to a cut: now, and before it (from: as freshOf). */
std::pair<size_t, size_t> crossingAtCut(const Mesh& m, const std::vector<int32_t>& from, const Mesh& before) {
  const CutSpace space(m, freshOf(m, from, before));
  const auto count = [&](const Mesh& of) {
    const Mesh part = someOf(of, space.meets(of));
    const std::vector<uint8_t> hit = crossingTriangles(part.pos, part.idx);
    return size_t(std::count(hit.begin(), hit.end(), 1));
  };
  const size_t now = count(m);
  return {now, now ? count(before) : 0};
}

/**
 * After a cut: rounding the corners to the mesh's own precision can fold a hairline over its neighbour. Those that `before` did not
 * have are untangled, by corners moved or joined by hundredths. Only the triangles close to the cut are looked
 * at; all others stay as they are, to the last bit.
 */
void cleanAtCut(Mesh& m, const std::vector<int32_t>& from, const Mesh& before) {
  const CutSpace space(m, freshOf(m, from, before));
  if (space.empty()) return;
  // Which of the triangles there are not in order, and were not so before?
  const Mesh first = someOf(before, space.meets(before));
  const master::Trouble had = master::troubleOf(first);
  const auto middle = [](const Mesh& of, size_t t) {
    const float *a = &of.pos[size_t(of.idx[t * 3]) * 3], *b = &of.pos[size_t(of.idx[t * 3 + 1]) * 3], *c = &of.pos[size_t(of.idx[t * 3 + 2]) * 3];
    return master::Vec{(double(a[0]) + b[0] + c[0]) / 3, (double(a[1]) + b[1] + c[1]) / 3, (double(a[2]) + b[2] + c[2]) / 3};
  };
  std::vector<master::Vec> crossed;  // where triangles went through each other before (elsewhere they only lay on each other)
  {
    const std::vector<uint8_t> hit = crossingTriangles(first.pos, first.idx);
    for (size_t t = 0; t < hit.size(); ++t)
      if (hit[t]) crossed.push_back(middle(first, t));
  }
  const auto farFrom = [](const std::vector<master::Vec>& all, const master::Vec& p, double reach) {
    return std::none_of(all.begin(), all.end(), [&](const master::Vec& q) { return std::hypot(p.x - q.x, p.y - q.y, p.z - q.z) < reach; });
  };
  const auto madeIn = [&](const Mesh& of) {
    const master::Trouble all = master::troubleOf(of);
    master::Trouble o;
    std::vector<uint8_t> hit;
    for (size_t i = 0; i < all.crossing; ++i) {
      bool is = farFrom(had.spots, all.spots[i], 0.1);
      if (!is && farFrom(crossed, all.spots[i], 0.3)) {
        if (hit.empty()) hit = crossingTriangles(of.pos, of.idx);
        is = hit[all.faces[2 * i]] && hit[all.faces[2 * i + 1]];
      }
      if (is) ++o.crossing, o.faces.insert(o.faces.end(), {all.faces[2 * i], all.faces[2 * i + 1]});
    }
    return o;
  };
  const auto through = [&](const Mesh& of) {
    const std::vector<uint8_t> hit = crossingTriangles(of.pos, of.idx);
    size_t n = 0;
    for (size_t t = 0; t < hit.size(); ++t) {
      if (!hit[t]) continue;
      n += farFrom(crossed, middle(of, t), 0.3);
    }
    return n;
  };
  // One way after another, each from the start, until nothing crosses any more. (What only lies flat on its neighbour gets one try.)
  static const std::vector<double> kWays[5] = {{0.04, 0.04, 0.025, 0.06, 0.08}, {0.06, 0.03}, {0.025, 0.05, 0.1}, {0.15}, {0.2, 0.1}};
  for (int pass = 0; pass < 4; ++pass) {  // (what is left of a big knot is a few small ones; the last two times edges are turned too)
    std::vector<uint8_t> bad(m.faceCount(), 0);
    {
      const std::vector<uint8_t> in = space.meets(m);
      std::vector<uint32_t> face;
      for (uint32_t t = 0; t < in.size(); ++t)
        if (in[t]) face.push_back(t);
      const Mesh near = someOf(m, in);
      const master::Trouble all = madeIn(near);
      if (!all.crossing || (pass && !through(near))) return;
      for (const uint32_t f : all.faces) bad[face[f]] = 1;
    }
    // Place by place, all at once: each with the triangles close round it.
    size_t places = 0;
    const std::vector<int32_t> of = CutSpace(m, bad).places(m, places);
    std::vector<int32_t> whose(m.vertexCount(), -1);  // of a corner: the only place that has it, -2 when another part has it too
    for (size_t t = 0; t < of.size(); ++t)
      for (int k = 0; k < 3; ++k) {
        int32_t& w = whose[m.idx[t * 3 + k]];
        w = w == -1 && of[t] >= 0 ? of[t] : w == of[t] && of[t] >= 0 ? w : -2;
      }
    std::vector<std::vector<uint32_t>> list(places);
    for (uint32_t t = 0; t < of.size(); ++t)
      if (of[t] >= 0) list[size_t(of[t])].push_back(t);
    std::vector<Knot> clean(places);                  // without triangles: that place stays as it is
    std::vector<std::vector<uint32_t>> number(places);  // of its corners: the corner of m
    tbb::parallel_for(size_t(0), places, [&](size_t p) {
      const auto t0 = std::chrono::steady_clock::now();
      std::unordered_map<uint32_t, uint32_t> to;
      Knot was;
      for (const uint32_t t : list[p]) {
        std::array<uint32_t, 3> f;
        for (size_t k = 0; k < 3; ++k) {
          const uint32_t v = m.idx[size_t(t) * 3 + k];
          const auto put = to.emplace(v, uint32_t(number[p].size()));
          if (put.second) number[p].push_back(v), was.p.push_back(master::cornerOf(m, v)), was.fixed.push_back(whose[v] == -2);
          f[k] = put.first->second;
        }
        was.f.push_back(f);
      }
      was.ready();
      // (a hundred million take a second or two; all places together get what ten large ones need)
      was.most = std::clamp(size_t(1e9) / places, size_t(5e6), size_t(1.2e8));
      const master::Trouble all = madeIn(was.mesh());
      size_t least = through(was.mesh()), few = all.crossing;
      if (pass && !least) return;
      const size_t began = few;
      const bool small = pass || was.f.size() < 400;  // (there every try is quick)
      size_t work = 0;
      for (int w = pass % 2; w < (pass > 2 ? 5 : pass ? 3 : 1) && work < was.most; ++w) {  // (the second and third way only for what the first left)
        Knot now = was;
        now.turns = pass > 1;
        now.work = work;
        master::Trouble left = all;
        bool first = true, any = false;
        int idle = 0;
        for (const double reach : kWays[w]) {
          if (!left.crossing || now.work > now.most || (idle > 1 && !small) || (!first && !through(now.mesh()))) break;
          first = false;
          Knot trial = now;
          trial.loosen(left.faces, reach, small ? 24 : 4);
          now.work = trial.work;
          std::vector<uint32_t> face;  // (what madeIn numbers: the ones that are left)
          for (uint32_t t = 0; t < trial.f.size(); ++t)
            if (trial.live[t]) face.push_back(t);
          master::Trouble then = madeIn(trial.mesh());
          for (uint32_t& f : then.faces) f = face[f];
          if (then.crossing >= left.crossing) {
            ++idle;
            continue;
          }
          idle = 0;
          now = std::move(trial), left = std::move(then), any = true;
        }
        work = now.work;
        const size_t n = any ? through(now.mesh()) : least;
        if (any && (n < least || (n == least && left.crossing < few))) least = n, few = left.crossing, clean[p] = std::move(now);
        if (!least) break;
      }
      if (std::getenv("ANVIL_DEBUG")) std::fprintf(stderr, "[clean] pass %d, %zu triangles: crossing %zu, then %zu; %.2f s, work %.0f M\n", pass, was.f.size(), began, few, std::chrono::duration<double>(std::chrono::steady_clock::now() - t0).count(), double(work) / 1e6);
    }, tbb::simple_partitioner());
    // (every corner that moved belongs to its place alone)
    bool any = false;
    std::vector<uint32_t> idx;
    for (size_t t = 0; t < of.size(); ++t)
      if (of[t] < 0 || clean[size_t(of[t])].f.empty()) idx.insert(idx.end(), {m.idx[t * 3], m.idx[t * 3 + 1], m.idx[t * 3 + 2]});
    std::vector<float> pos = m.pos;
    for (size_t p = 0; p < places; ++p) {
      const Knot& now = clean[p];
      any = any || !now.f.empty();
      for (size_t v = 0; v < now.p.size(); ++v)
        for (int k = 0; k < 3; ++k) pos[size_t(number[p][v]) * 3 + size_t(k)] = float(now.p[v][k]);
      for (size_t t = 0; t < now.f.size(); ++t)
        if (now.live[t])
          for (const uint32_t v : now.f[t]) idx.push_back(number[p][v]);
    }
    if (!any) return;
    m = compact(pos, idx).mesh;
  }
}

StepOut levelEdges(const Mesh& mesh, const Mesh& model, const std::vector<EdgeWindow>& windows, const nlohmann::json& seat, const Tape& tape) {
  const auto num = [&](const char* k, double d) { return seat.contains(k) && seat[k].is_number() ? seat[k].get<double>() : d; };
  for (const auto& [name, lo, hi] : {std::tuple{"width", 0.8, 5.0}, {"wall", 0.3, 3.0}, {"depth", 0.0, 6.0}})
    if (const double v = num(name, lo); !(v >= lo && v <= hi)) throw StepError("The level edge for the glass cannot be made with this " + std::string(name) + ": it has to be " + say(lo) + " to " + say(hi) + " mm.");
  const double width = num("width", 1.8), least = num("wall", 0.8), asked = num("depth", 0);
  // Posts slimmer than `slim` stay stouter; right at the opening the wall may run out thinner.
  const double post = 1.25 * least, edgeLeast = 0.625 * least, slim = 2.6;
  // Mostly this much of it to rest on, unless that lies too deep; a bent sheet may leave the glass by flatLimit.
  const double enough = 0.8, share = 0.9, deepest = std::max(1.6, 2 * least), flatLimit = 0.6;
  const auto t0 = std::chrono::steady_clock::now();
  const auto lap = [&](const char* what) {
    stopPoint();
    if (std::getenv("ANVIL_DEBUG")) std::fprintf(stderr, "[seat] %.1f s %s\n", std::chrono::duration<double>(std::chrono::steady_clock::now() - t0).count(), what);
  };
  work::Body whole;
  std::optional<RayCaster> ofBody, ofModel;
  tbb::parallel_invoke([&] { whole = work::bodyOf(mesh); }, [&] { ofBody.emplace(mesh.pos, mesh.idx); }, [&] { ofModel.emplace(model.pos, model.idx); });
  if (!whole.ok()) throw StepError(whole.why);
  const RayCaster &cast = *ofBody, &modelCast = *ofModel;
  // The glass the model had: its panes tell it better than the rims do.
  nlohmann::json curves;
  {
    nlohmann::json ask = nlohmann::json::array();
    for (size_t n = 0; n < windows.size(); ++n) ask.push_back({{"key", std::to_string(n)}, {"points", windows[n].points}, {"normal", windows[n].normal}});
    curves = glassCurve(model, {{"windows", ask}}).value.at("curves");
  }
  std::vector<Seat> seats(windows.size());
  lap("glass");

  // ---------------------------------------------------------------- 1. every window read along its axis
  parallelFor(size_t(0), seats.size(), [&](size_t n) {
    Seat& q = seats[n];
    q.id = windows[n].id;
    const std::vector<V3>& pts = windows[n].points;
    if (pts.size() < 3) return;
    if (skinAt(whole, pts)) {  // (one surface with air behind it: there is no wall to make an edge in)
      q.skin1 = true;
      return;
    }
    const glass::Frame fr = glass::frameOf(pts, windows[n].normal);
    manifold::SimplePolygon ring;
    for (const V3& p : pts) ring.push_back(fr.flat(p));
    const auto outline = glass::ccw(ring);
    q.s = glass::fitGlass(model, modelCast, fr, pts, outline, 0, true);
    if (const auto curve = curves[std::to_string(n)].get<std::vector<V3>>(); !curve.empty()) q.s.follow(curve);
    const double pad = width + 1.6;
    double hx = -kInf, hy = -kInf;
    q.x0 = q.y0 = kInf;
    for (const auto& p : ring) q.x0 = std::min(q.x0, p.x - pad), q.y0 = std::min(q.y0, p.y - pad), hx = std::max(hx, p.x + pad), hy = std::max(hy, p.y + pad);
    const int nx = int((hx - q.x0) / kGrid) + 2, ny = int((hy - q.y0) / kGrid) + 2;
    q.glassAt = q.skin = q.wall = q.next = Field(nx, ny, kInf);
    q.edge = Field(nx, ny, kInf), q.apart = Field(nx, ny, 9), q.between = Field(nx, ny, 99);
    const auto facing = [&](int f) {
      const float *a = &mesh.pos[size_t(mesh.idx[size_t(f) * 3]) * 3], *b = &mesh.pos[size_t(mesh.idx[size_t(f) * 3 + 1]) * 3], *c = &mesh.pos[size_t(mesh.idx[size_t(f) * 3 + 2]) * 3];
      const V3 e{double(b[0]) - a[0], double(b[1]) - a[1], double(b[2]) - a[2]}, g{double(c[0]) - a[0], double(c[1]) - a[1], double(c[2]) - a[2]};
      return (e[1] * g[2] - e[2] * g[1]) * fr.w[0] + (e[2] * g[0] - e[0] * g[2]) * fr.w[1] + (e[0] * g[1] - e[1] * g[0]) * fr.w[2];
    };
    // in, out and what comes behind: gaps in the wall under 0.3 mm do not count
    const auto look = [&](double x, double y, double glassAt, double& in, double& out, double& next) {
      in = out = next = kInf;
      double at = glassAt - 5;
      for (int k = 0; k < 16; ++k) {
        const auto h = cast.firstHit(fr.at(x, y, at), fr.w);
        if (h.face < 0 || at + h.t > glassAt + 12) return;
        at += h.t;
        if (facing(h.face) < 0) {
          if (std::isfinite(out) && at - out > 0.3) { next = at; return; }
          if (!std::isfinite(in)) in = at;
          out = kInf;
        } else if (std::isfinite(in)) {
          if (at > glassAt + 0.3 && in < glassAt + 2.6) out = at;
          else in = kInf;  // (a mirror in front)
        }
        at += 1e-4;
      }
    };
    std::vector<uint8_t> open(size_t(nx) * ny, 0);
    // In blocks: what lies too far out for the edge is left alone, and of the middle of the opening a few spots tell enough.
    constexpr int kBlock = 8;
    const double deep = std::max(width, post) + 2.2, far = width + 3.3, half = 0.71 * kBlock * kGrid;
    const int across = (nx + kBlock - 1) / kBlock, down = (ny + kBlock - 1) / kBlock;
    tbb::parallel_for(0, across * down, [&](int b) {
      const int i0 = b % across * kBlock, j0 = b / across * kBlock, i1 = std::min(nx, i0 + kBlock), j1 = std::min(ny, j0 + kBlock);
      const double off = glass::edgeDistance(outline, q.x0 + (i0 + kBlock / 2) * kGrid, q.y0 + (j0 + kBlock / 2) * kGrid);
      if (off - half > far) return;
      if (off + half < -deep) {
        bool free = true;
        for (int j = j0; j < j1 && free; j += kBlock / 2)
          for (int i = i0; i < i1 && free; i += kBlock / 2) {
            double in, out, next;
            const double x = q.x0 + i * kGrid, y = q.y0 + j * kGrid;
            look(x, y, q.s.depth(x, y), in, out, next);
            free = !std::isfinite(out);
          }
        if (free) {
          for (int j = j0; j < j1; ++j)
            for (int i = i0; i < i1; ++i) open[size_t(j) * nx + i] = 1;
          return;
        }
      }
      for (int j = j0; j < j1; ++j)
        for (int i = i0; i < i1; ++i) {
          const double x = q.x0 + i * kGrid, y = q.y0 + j * kGrid;
          q.glassAt(i, j) = q.s.depth(x, y);
          look(x, y, q.glassAt(i, j), q.skin(i, j), q.wall(i, j), q.next(i, j));
          open[size_t(j) * nx + i] = !std::isfinite(q.wall(i, j)) && (off + half < 1 || glass::edgeDistance(outline, x, y) < 1);
        }
    });
    // the opening: the largest open spot; its edge to a hundredth
    std::vector<int> part(open.size(), 0);
    int best = 0;
    size_t most = 0;
    for (size_t c = 0, name = 0; c < open.size(); ++c) {
      if (!open[c] || part[c]) continue;
      std::vector<size_t> go{c};
      part[c] = int(++name);
      for (size_t k = 0; k < go.size(); ++k) {
        const int i = int(go[k] % nx), j = int(go[k] / nx);
        for (const auto& d : {std::pair{1, 0}, {-1, 0}, {0, 1}, {0, -1}}) {
          const int a = i + d.first, b = j + d.second;
          if (a < 0 || b < 0 || a >= nx || b >= ny) continue;
          const size_t o = size_t(b) * nx + a;
          if (open[o] && !part[o]) part[o] = int(name), go.push_back(o);
        }
      }
      if (go.size() > most) most = go.size(), best = int(name);
    }
    if (!best) return;  // (shut)
    std::vector<std::array<double, 2>> rim;
    std::vector<std::array<int, 4>> steps;  // from an open spot to a shut one beside it, or back
    const auto isOpen = [&](int i, int j) { return part[size_t(j) * nx + i] == best; };
    for (int j = 0; j + 1 < ny; ++j)
      for (int i = 0; i + 1 < nx; ++i)
        for (int k = 0; k < 2; ++k) {
          const int a = i + (k == 0), b = j + (k == 1);
          if (isOpen(i, j) != isOpen(a, b)) steps.push_back({i, j, a, b});
        }
    rim.resize(steps.size());
    tbb::parallel_for(size_t(0), steps.size(), [&](size_t s) {
          const auto [i, j, a, b] = steps[s];
          double t0 = isOpen(i, j) ? 0 : 1, t1 = 1 - t0;  // open at t0
          for (int r = 0; r < 4; ++r) {
            const double t = (t0 + t1) / 2, x = q.x0 + (i + t * (a - i)) * kGrid, y = q.y0 + (j + t * (b - j)) * kGrid;
            double in, out, next;
            look(x, y, q.s.depth(x, y), in, out, next);
            (std::isfinite(out) ? t1 : t0) = t;
          }
          const double t = (t0 + t1) / 2;
          rim[s] = {q.x0 + (i + t * (a - i)) * kGrid, q.y0 + (j + t * (b - j)) * kGrid};
    });
    for (const auto& p : rim) {
      q.rim.push_back(fr.at(p[0], p[1], q.s.depth(p[0], p[1])));
      const int reach = int((width + 1.5) / kGrid) + 1, ci = int((p[0] - q.x0) / kGrid), cj = int((p[1] - q.y0) / kGrid);
      for (int j = std::max(0, cj - reach); j < std::min(ny, cj + reach + 2); ++j)
        for (int i = std::max(0, ci - reach); i < std::min(nx, ci + reach + 2); ++i)
          q.edge(i, j) = std::min(q.edge(i, j), std::hypot(q.x0 + i * kGrid - p[0], q.y0 + j * kGrid - p[1]));
    }
    for (int j = 0; j < ny; ++j)
      for (int i = 0; i < nx; ++i)
        if (isOpen(i, j)) q.edge(i, j) = -q.edge(i, j);
  }, tbb::simple_partitioner());

  lap("windows read");

  // ---------------------------------------------------------------- the outside, as dots with their facing: the model's own faces the body still has
  struct Dot { V3 p, n; };
  std::vector<Dot> outside;
  {
    std::vector<V3> lo, hi;
    for (const Seat& q : seats) {
      V3 a{kInf, kInf, kInf}, b{-kInf, -kInf, -kInf};
      for (const V3& p : q.rim)
        for (int k = 0; k < 3; ++k) a[k] = std::min(a[k], p[k] - width - 5), b[k] = std::max(b[k], p[k] + width + 5);
      lo.push_back(a), hi.push_back(b);
    }
    std::vector<uint32_t> close;  // (the body's triangles near a window)
    for (size_t f = 0; f < mesh.idx.size(); f += 3) {
      const float *a = &mesh.pos[size_t(mesh.idx[f]) * 3], *b = &mesh.pos[size_t(mesh.idx[f + 1]) * 3], *c = &mesh.pos[size_t(mesh.idx[f + 2]) * 3];
      bool in = false;
      for (size_t w = 0; w < lo.size() && !in; ++w) {
        in = true;
        for (int d = 0; d < 3; ++d) in = in && std::max({a[d], b[d], c[d]}) > lo[w][d] - 0.05 && std::min({a[d], b[d], c[d]}) < hi[w][d] + 0.05;
      }
      if (in) close.insert(close.end(), {mesh.idx[f], mesh.idx[f + 1], mesh.idx[f + 2]});
    }
    if (close.empty()) close.assign(mesh.idx.begin(), mesh.idx.begin() + 3);
    const MeshBVH onBody(mesh.pos, close);
    std::vector<std::vector<Dot>> part(model.faceCount());
    parallelFor(size_t(0), model.faceCount(), [&](size_t f) {
      V3 c[3];
      for (int k = 0; k < 3; ++k)
        for (int d = 0; d < 3; ++d) c[k][d] = model.pos[size_t(model.idx[f * 3 + k]) * 3 + d];
      const V3 e{c[1][0] - c[0][0], c[1][1] - c[0][1], c[1][2] - c[0][2]}, g{c[2][0] - c[0][0], c[2][1] - c[0][1], c[2][2] - c[0][2]};
      V3 n{e[1] * g[2] - e[2] * g[1], e[2] * g[0] - e[0] * g[2], e[0] * g[1] - e[1] * g[0]};
      const double l = std::sqrt(n[0] * n[0] + n[1] * n[1] + n[2] * n[2]);
      if (!(l > 1e-9)) return;
      for (double& x : n) x /= l;
      bool near = false;
      for (size_t w = 0; w < lo.size() && !near; ++w) {
        near = true;
        for (int d = 0; d < 3; ++d) near = near && std::max({c[0][d], c[1][d], c[2][d]}) > lo[w][d] && std::min({c[0][d], c[1][d], c[2][d]}) < hi[w][d];
      }
      if (!near) return;
      const double longest = std::sqrt(std::max({e[0] * e[0] + e[1] * e[1] + e[2] * e[2], g[0] * g[0] + g[1] * g[1] + g[2] * g[2], (e[0] - g[0]) * (e[0] - g[0]) + (e[1] - g[1]) * (e[1] - g[1]) + (e[2] - g[2]) * (e[2] - g[2])}));
      const int m = std::max(1, int(std::ceil(longest / kGrid)));
      for (int i = 0; i <= m; ++i)
        for (int j = 0; i + j <= m; ++j) {
          const double a = double(i) / m, b = double(j) / m;
          const V3 p{c[0][0] + a * e[0] + b * g[0], c[0][1] + a * e[1] + b * g[1], c[0][2] + a * e[2] + b * g[2]};
          bool in = false;
          for (size_t w = 0; w < lo.size() && !in; ++w) in = p[0] > lo[w][0] && p[1] > lo[w][1] && p[2] > lo[w][2] && p[0] < hi[w][0] && p[1] < hi[w][1] && p[2] < hi[w][2];
          if (!in) continue;
          // Only what a window's edge can ask for: not the glass in the middle of it.
          bool asks = false;
          for (size_t w = 0; w < seats.size() && !asks; ++w) {
            const Seat& q = seats[w];
            if (q.rim.empty()) continue;
            const auto at = q.s.fr.flat(p);
            const int x = int(std::lround((at.x - q.x0) / kGrid)), y = int(std::lround((at.y - q.y0) / kGrid));
            if (x < 0 || y < 0 || x >= q.edge.nx || y >= q.edge.ny || q.edge(x, y) < -(post + 0.5)) continue;
            const double z = q.s.fr.depth(p) - q.glassAt(x, y);
            asks = z < 9.01 && z > -6.01;
          }
          if (!asks) continue;
          const auto h = onBody.closestPointToPoint(p, 0.01);
          if (h && h->distance < 0.003) part[f].push_back({p, n});
        }
    });
    for (const auto& p : part) outside.insert(outside.end(), p.begin(), p.end());
  }

  lap("outside");

  // ---------------------------------------------------------------- 2. how far each window may go, and how deep it has to
  std::vector<Near> posts(seats.size());
  for (size_t n = 0; n < seats.size(); ++n)
    for (size_t i = 0; i < seats[n].rim.size(); i += 2)
      for (double z = 0; z < 1.9; z += 0.3) {  // (as deep as glass on a seat reaches)
        V3 p = seats[n].rim[i];
        for (int k = 0; k < 3; ++k) p[k] += z * seats[n].s.fr.w[k];
        posts[n].add(p);
      }
  parallelFor(size_t(0), seats.size(), [&](size_t n) {
    Seat& q = seats[n];
    if (q.rim.empty()) return;
    const int nx = q.edge.nx, ny = q.edge.ny;
    tbb::parallel_for(0, ny, [&](int j) {
      for (int i = 0; i < nx; ++i) {
        if (!(q.edge(i, j) > 0 && q.edge(i, j) < width + 0.8)) continue;
        const V3 p = q.s.fr.at(q.x0 + i * kGrid, q.y0 + j * kGrid, q.glassAt(i, j) + 1);
        const double own = posts[n].from(p);
        double other = kInf;
        for (size_t o = 0; o < seats.size(); ++o)
          if (o != n) other = std::min(other, posts[o].from(p));
        if (std::isfinite(other)) q.apart(i, j) = other - own, q.between(i, j) = other + own;
      }
    });
    // the outside; in the opening the glass. (At its very edge a column grazes the cut: the outside just beside it counts.)
    Field skin = q.skin;
    for (int j = 0; j < ny; ++j)
      for (int i = 0; i < nx; ++i)
        if (q.edge(i, j) <= 0) skin(i, j) = q.glassAt(i, j);
    spread(skin);
    Field calm = skin;
    const int r = int(0.3 / kGrid);
    for (int j = r; j < ny - r; ++j)
      for (int i = r; i < nx - r; ++i) {
        if (!(q.edge(i, j) > 0 && q.edge(i, j) < 0.35)) continue;
        double low = kInf;
        for (int b = -r; b <= r; ++b)
          for (int a = -r; a <= r; ++a)
            if (a * a + b * b <= r * r) low = std::min(low, skin(i + a, j + b));
        calm(i, j) = std::max(low, std::min(skin(i, j), q.glassAt(i, j)));
      }
    Field lighter = calm;
    if (!outside.empty()) {  // (every face of the outside counts, also one the axis only grazes, or a post's side that faces the next window)
      for (int j = 0; j < ny; ++j)
        for (int i = 0; i < nx; ++i) lighter(i, j) = q.edge(i, j) <= 0 ? q.glassAt(i, j) : -kInf;
      const auto& f = q.s.fr;
      std::vector<std::pair<size_t, double>> high(outside.size(), {SIZE_MAX, 0});  // the cell a dot lies over, and its depth
      tbb::parallel_for(size_t(0), outside.size(), [&](size_t o) {
        const Dot& d = outside[o];
        const auto p = f.flat(d.p);
        const int i = int(std::lround((p.x - q.x0) / kGrid)), j = int(std::lround((p.y - q.y0) / kGrid));
        if (i < 0 || j < 0 || i >= nx || j >= ny) return;
        const double z = f.depth(d.p), away = d.n[0] * f.w[0] + d.n[1] * f.w[1] + d.n[2] * f.w[2];
        if (away > 0.35 || z > q.glassAt(i, j) + 9 || z < q.glassAt(i, j) - 6) return;
        if (away > -0.35 && std::fabs(q.edge(i, j)) < 0.35) return;  // (the opening's own edge)
        if (away <= -0.35 && z > calm(i, j) + 0.15) return;        // (behind the outside: a lining, the rim of an open window)
        if (away > -0.6 && q.edge(i, j) < 1 && i > 1 && j > 1 && i + 2 < nx && j + 2 < ny) {  // a rim that faces the opening
          const double gx = q.edge(i + 2, j) - q.edge(i - 2, j), gy = q.edge(i, j + 2) - q.edge(i, j - 2), l = std::hypot(gx, gy);
          const double u = d.n[0] * f.u[0] + d.n[1] * f.u[1] + d.n[2] * f.u[2], v = d.n[0] * f.v[0] + d.n[1] * f.v[1] + d.n[2] * f.v[2];
          if (l > 0 && (u * gx + v * gy) / l < -0.3) return;
        }
        if (away > -0.6 && lighter(i, j) < z) {  // (a face seen edge on: only if it looks out into the open, not a lining's)
          bool free = false;
          for (int k = 0; k < 15 && !free; ++k) {
            const double a = 0.2 + 0.4 * (k % 3), t = (k / 3) * 1.2566, c = k / 3 ? 0.5 : 0, c1 = c * std::cos(t), c2 = c * std::sin(t);
            V3 out, from;
            for (int x = 0; x < 3; ++x) out[x] = a * d.n[x] - 0.6 * f.w[x] + c1 * f.u[x] + c2 * f.v[x], from[x] = d.p[x] + 0.01 * d.n[x];
            const double on = out[0] * d.n[0] + out[1] * d.n[1] + out[2] * d.n[2];
            free = on > 0.1 && out[2] > -0.3 && cast.firstHit(from, out).face < 0;
          }
          if (!free) return;
        }
        if (q.edge(i, j) > 0 || away < -0.35) high[o] = {size_t(j) * nx + i, z};
      });
      for (const auto& h : high)
        if (h.first != SIZE_MAX) lighter.v[h.first] = std::max(lighter.v[h.first], h.second);
    }
    Field firm = lighter;
    for (int j = 0; j < ny; ++j)  // (at the opening's edge the wall may run out thinner: often its outside is bevelled there)
      for (int i = 0; i < nx; ++i)
        if (q.edge(i, j) > 0 && q.edge(i, j) < 0.7) lighter(i, j) -= std::max(0.0, least - edgeLeast) * (1 - q.edge(i, j) / 0.7);
    std::vector<uint8_t> beside(size_t(nx) * ny, 0), slender = beside;  // (all that is asked below; slender: at a slim post)
    for (size_t c = 0; c < beside.size(); ++c) beside[c] = q.edge.v[c] > -0.4 && q.edge.v[c] < width + 1.8, slender[c] = q.between.v[c] < slim && q.edge.v[c] > 0;
    q.keep = ballOver(lighter, least, beside);
    const Field strong = ballOver(firm, post, slender);
    for (int j = 0; j < ny; ++j)
      for (int i = 0; i < nx; ++i)
        if (q.between(i, j) < slim && q.edge(i, j) > 0) q.keep(i, j) = std::max(q.keep(i, j), std::min(strong(i, j), calm(i, j) + post));
    q.face = Field(nx, ny, -kInf);  // the outside right here, slanting or not: never reached
    for (int j = 1; j + 1 < ny; ++j)
      for (int i = 1; i + 1 < nx; ++i) {
        for (int b = -1; b <= 1; ++b)
          for (int a = -1; a <= 1; ++a)
            if (const double z = q.skin(i + a, j + b); std::isfinite(z) && !(q.edge(i, j) < 0.35 && z > calm(i, j) + 0.4)) q.face(i, j) = std::max(q.face(i, j), z);  // (not the rim of the opening itself)
        if (q.edge(i, j) > 0) q.keep(i, j) = std::max(q.keep(i, j), q.face(i, j) + 0.25);
      }
    // the seat's shape: bent one way when that stays near the glass
    std::vector<V3> glassPts;
    double cx = 0, cy = 0;
    const int every = std::max(5, int(std::ceil(std::sqrt(double(std::count_if(q.edge.v.begin(), q.edge.v.end(), [](double e) { return e < 0; })) / 10000))));  // (ten thousand points tell the shape of any glass)
    for (int j = 0; j < ny; j += every)
      for (int i = 0; i < nx; i += every)
        if (q.edge(i, j) < 0) glassPts.push_back({q.x0 + i * kGrid, q.y0 + j * kGrid, std::isfinite(q.glassAt(i, j)) ? q.glassAt(i, j) : q.s.depth(q.x0 + i * kGrid, q.y0 + j * kGrid)}), cx += glassPts.back()[0], cy += glassPts.back()[1];
    if (glassPts.size() > 60) q.bent = bentThrough(glassPts, cx / double(glassPts.size()), cy / double(glassPts.size()));
    double off = q.bent.off;
    // the same laid on what the wall needs: it may lie shallower than one that follows the glass
    std::vector<V3> low;
    for (int j = 0; j < ny; j += 3)
      for (int i = 0; i < nx; i += 3)
        if (q.edge(i, j) > 0.05 && q.edge(i, j) < enough && q.apart(i, j) > 0.3) low.push_back({q.x0 + i * kGrid, q.y0 + j * kGrid, q.keep(i, j)});
    const size_t floor = low.size();
    if (floor > 60 && glassPts.size() > 60) {
      for (size_t i = 0; i < glassPts.size(); i += 3) low.push_back({glassPts[i][0], glassPts[i][1], glassPts[i][2] + least + 0.1});
      const Bent laid = bentThrough(low, cx / double(glassPts.size()), cy / double(glassPts.size()), floor, share);
      const auto far = [&](const Bent& b) {
        std::vector<double> d;
        for (const V3& p : glassPts) d.push_back(b.at(p[0], p[1]) - p[2]);
        std::sort(d.begin(), d.end());
        return (d[d.size() * 99 / 100] - d[d.size() / 100]) / 2;
      };
      const auto high = [&](const Bent& b) {  // its middle depth there
        std::vector<double> d;
        double mean = 0;
        for (size_t i = 0; i < floor; ++i) d.push_back(low[i][2] - b.at(low[i][0], low[i][1])), mean += b.at(low[i][0], low[i][1]) / double(floor);
        std::nth_element(d.begin(), d.begin() + std::ptrdiff_t(share * double(floor - 1)), d.end());
        return mean + d[size_t(share * double(floor - 1))];
      };
      if (std::isfinite(laid.off) && far(laid) <= flatLimit && (off > flatLimit || (off > 0.2 && high(laid) < high(q.bent) - 0.05))) q.bent = laid, off = far(laid), q.laid = true;
    }
    q.bent.off = off, q.flat = off <= flatLimit;
    q.base = q.glassAt;
    if (q.flat)
      for (int j = 0; j < ny; ++j)
        for (int i = 0; i < nx; ++i) q.base(i, j) = q.bent.at(q.x0 + i * kGrid, q.y0 + j * kGrid);
    // as shallow as leaves `enough` of it to rest on, along `share` of the way round (where a next window leaves room for it)
    std::vector<double> need;
    const auto& f = q.s.fr;
    for (size_t k = 0; k < q.rim.size(); k += 3) {
      const auto p = f.flat(q.rim[k]);
      const int ci = int((p.x - q.x0) / kGrid), cj = int((p.y - q.y0) / kGrid);
      // outwards: up the slope of the distance
      double gx = 0, gy = 0;
      for (int b = -3; b <= 3; ++b)
        for (int a = -3; a <= 3; ++a) {
          const int i = std::clamp(ci + a, 0, nx - 1), j = std::clamp(cj + b, 0, ny - 1);
          gx += a * q.edge(i, j), gy += b * q.edge(i, j);
        }
      const double l = std::hypot(gx, gy);
      if (!(l > 0)) continue;
      double deep = -kInf;
      bool room = true;
      for (double t = kGrid; t <= enough && room; t += kGrid) {
        const int i = std::clamp(int(std::lround((p.x + gx / l * t - q.x0) / kGrid)), 0, nx - 1), j = std::clamp(int(std::lround((p.y + gy / l * t - q.y0) / kGrid)), 0, ny - 1);
        room = q.apart(i, j) > 0.3;
        deep = std::max(deep, q.keep(i, j) - q.base(i, j));
      }
      if (room) need.push_back(deep);
    }
    std::sort(need.begin(), need.end());
    q.depth = asked > 0 ? asked : need.empty() ? least + 0.1 : std::min(need[size_t(share * double(need.size() - 1))], deepest);
  }, tbb::simple_partitioner());
  const auto pairOf = [](const std::string& id) { return !id.empty() && (id.back() == '+' || id.back() == '-') ? id.substr(0, id.size() - 1) : id; };
  for (Seat& a : seats)  // left and right alike: the deeper of the two
    for (Seat& b : seats)
      if (&a != &b && pairOf(a.id) == pairOf(b.id) && a.flat == b.flat) a.depth = b.depth = std::max(a.depth, b.depth);
  lap("shapes");

  // ---------------------------------------------------------------- 3. off and on
  std::vector<Manifold> off, on, air, guard;  // air: the opening and what is in front of the outside, where nothing is put. guard: the wall a window's glass rests on, which the seats of its neighbours leave alone
  off.resize(seats.size()), on.resize(seats.size()), air.resize(seats.size()), guard.resize(seats.size());
  std::vector<nlohmann::json> tells(seats.size());
  parallelFor(size_t(0), seats.size(), [&](size_t n) {
    Seat& q = seats[n];
    if (q.rim.empty()) {
      tells[n] = {{"id", q.id}, {"made", false}};
      if (q.skin1) tells[n]["why"] = "skin";
      return;
    }
    const int nx = q.edge.nx, ny = q.edge.ny;
    Field front(nx, ny, 0), back = front, from = front, to = front, wall = q.wall;
    spread(wall);
    Field next = q.next;
    for (int j = 1; j + 1 < ny; ++j)  // (a column that grazes the opening's edge leaves the wall and comes back: the wall beside it counts, or a sliver stays)
      for (int i = 1; i + 1 < nx; ++i) {
        if (!(q.edge(i, j) > 0 && q.edge(i, j) < 0.5 && next(i, j) - wall(i, j) < 0.6)) continue;
        next(i, j) = kInf;
        for (int b = -1; b <= 1; ++b)
          for (int a = -1; a <= 1; ++a)
            if (std::isfinite(q.wall(i + a, j + b)) && q.wall(i + a, j + b) < wall(i, j) + 3) wall(i, j) = std::max(wall(i, j), q.wall(i + a, j + b));
      }
    // Behind the wall is air: a cut that goes on in it as smooth as it began takes the same off, and is made far quicker.
    // (Not where another wall comes close behind.)
    double most = 0;
    std::vector<uint8_t> alone(size_t(nx) * ny, 0);
    for (int j = 1; j + 1 < ny; ++j)
      for (int i = 1; i + 1 < nx; ++i) {
        if (!(q.edge(i, j) > -0.4 && q.edge(i, j) < width + 1.8)) continue;
        bool free = true;
        for (int b = -1; b <= 1; ++b)
          for (int a = -1; a <= 1; ++a) free = free && !std::isfinite(next(i + a, j + b));
        alone[size_t(j) * nx + i] = free;
      }
    std::vector<uint8_t> cut(size_t(nx) * ny, 0), add = cut, hold = cut, clear = cut;
    Field face(nx, ny, 0), rest = face, before = face, until = face;
    std::vector<double> deep;
    for (int j = 0; j < ny; ++j)
      for (int i = 0; i < nx; ++i) {
        const double e = q.edge(i, j), w = wall(i, j), t = q.base(i, j) + q.depth;
        const double past = 1.7 * std::max({0.0, e - width, -q.apart(i, j) / 2});  // (its outer side leans, so it prints)
        const double face0 = q.face(i, j);
        front(i, j) = std::max({t + past, q.keep(i, j) + past, face0 + 0.25});
        back(i, j) = std::max(front(i, j) + 0.05, std::min(w + 0.12, std::isfinite(next(i, j)) ? (w + next(i, j)) / 2 : w + 0.12));
        const bool real = std::isfinite(q.wall(i, j)) || e < 0;
        cut[size_t(j) * nx + i] = e > -0.2 && e < width + 1.4 && real && front(i, j) < w + 0.1 && w - front(i, j) < 7;
        if (cut[size_t(j) * nx + i]) most = std::max(most, w + 0.12 - front(i, j));
        to(i, j) = std::min(t - past, w + 3 * (e - 0.06));
        from(i, j) = std::max(w - 0.25, std::min(face0 + 0.1, w - 0.05));
        add[size_t(j) * nx + i] = e > 0 && e < width + 1.4 && std::isfinite(q.wall(i, j)) && to(i, j) > w - 0.1 && to(i, j) < w + 1.2 && w - q.skin(i, j) > 0.3 && to(i, j) > from(i, j) + 0.03 &&
                                  (!std::isfinite(next(i, j)) || next(i, j) > to(i, j) + 0.4);
        face(i, j) = std::min(q.glassAt(i, j), t) - 1.5, rest(i, j) = t;
        hold[size_t(j) * nx + i] = e > -0.15 && e < width && q.apart(i, j) > 0;
        before(i, j) = std::min(q.glassAt(i, j) - 2, std::isfinite(q.skin(i, j)) ? q.skin(i, j) - 0.5 : kInf), until(i, j) = e <= 0 ? t + 1 : std::isfinite(q.skin(i, j)) ? q.skin(i, j) : before(i, j) + 0.1;
        clear[size_t(j) * nx + i] = e < 0.6 && e > -(width + 1.7) && (  // (no edge of a window next to it reaches further in)
            e <= 0 || std::isfinite(q.skin(i, j)));
        if (e > 0.1 && e < 0.8) deep.push_back(t - q.glassAt(i, j));
        const bool less = cut[size_t(j) * nx + i] && e > 0 && w > front(i, j) + 0.02, more = add[size_t(j) * nx + i] && to(i, j) > w + 0.02;
        if (less || more) {
          const V3 p = q.s.fr.at(q.x0 + i * kGrid, q.y0 + j * kGrid, less ? (w + front(i, j)) / 2 : (w + to(i, j)) / 2);
          if (std::any_of(tape.begin(), tape.end(), [&](const TapeSpot& t) { return std::hypot(p[0] - t.at[0], p[1] - t.at[1], p[2] - t.at[2]) < t.r; })) ++q.taped;
          else q.taken += less, q.put += more;
        }
      }
    for (size_t c = 0; c < cut.size(); ++c)
      if (cut[c] && alone[c]) back.v[c] = front.v[c] + most;
    const auto cells = [&](const std::vector<uint8_t>& p) {  // a cell counts when its four corners do
      std::vector<uint8_t> c(p.size(), 0);
      for (int j = 0; j + 1 < ny; ++j)
        for (int i = 0; i + 1 < nx; ++i) c[size_t(j) * nx + i] = p[size_t(j) * nx + i] && p[size_t(j) * nx + i + 1] && p[size_t(j + 1) * nx + i] && p[size_t(j + 1) * nx + i + 1];
      return c;
    };
    tbb::parallel_invoke([&] { off[n] = slab(q, front, back, cells(cut)); }, [&] { guard[n] = slab(q, face, rest, cells(hold)); }, [&] { air[n] = slab(q, before, until, cells(clear)); }, [&] { on[n] = slab(q, from, to, cells(add)); });
    std::sort(deep.begin(), deep.end());
    const auto at = [&](double f) { return deep.empty() ? 0.0 : deep[size_t(f * double(deep.size() - 1))]; };
    tells[n] = {{"id", q.id}, {"made", q.taken + q.put > 0}, {"bent", q.flat}, {"depth", at(0.5)}, {"taken", double(q.taken) * kGrid * kGrid}, {"put", double(q.put) * kGrid * kGrid}};
    if (!(q.taken + q.put) && q.taped) tells[n]["why"] = "tape";
  }, tbb::simple_partitioner());
  nlohmann::json tell = tells;
  lap("pieces");
  // (first on, then off: what is put on for one window never ends up in the seat of the next)
  tbb::parallel_for(size_t(0), off.size(), [&](size_t i) {
    std::vector<Manifold> all{off[i]};
    for (size_t k = 0; k < guard.size(); ++k)
      if (k != i && off[i].BoundingBox().DoesOverlap(guard[k].BoundingBox())) all.push_back(guard[k]);
    if (all.size() > 1) off[i] = Manifold::BatchBoolean(all, manifold::OpType::Subtract), (void)off[i].NumTri();  // (made now, side by side)
  }, tbb::simple_partitioner());
  Manifold more, less;
  tbb::parallel_invoke([&] { more = Manifold::BatchBoolean(on, manifold::OpType::Add) - Manifold::BatchBoolean(air, manifold::OpType::Add), (void)more.NumTri(); }, [&] { less = Manifold::BatchBoolean(off, manifold::OpType::Add), (void)less.NumTri(); });
  lap("cutters");
  StepOut out{mesh, {{"windows", tell}}};
  if (more.IsEmpty() && less.IsEmpty()) return out;
  work::Change what;
  what.tidy = 0.002;
  if (!more.IsEmpty()) what.adds.push_back({more, "put"});
  if (!less.IsEmpty()) what.pockets.push_back({less, "taken"});
  // (a single skin beside the wall, or round it, is left alone)
  work::Done made = changeByKind(whole, mesh, [&](const work::Body& part, const Mesh& its, bool skin) { return work::applyChange(part, skin && &its != &mesh ? work::Change() : what, tape); });
  if (cutFailed(made)) throw StepError("The level edge round the windows could not be made. Try another width, or leave it off.");
  out.mesh = std::move(made.mesh);
  lap("cut");
  dropDust(out.mesh, made.from, mesh);
  evenAtCut(out.mesh, made.from, mesh);
  cleanAtCut(out.mesh, made.from, mesh);
  lap("finish");
  return out;
}

}  // namespace anvil
