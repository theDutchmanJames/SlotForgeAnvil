// Depth pictures of a body, for everything that finds an edge on it (masteropen.cpp, windowfind.cpp, lampfind.cpp).
//
// A picture is a grid of rays, all the same way. Ray by ray through a tree of boxes (rays.h) every one of them starts at
// the top again. Here the triangles are laid on the grid instead: each is tried only at the spots it can cover, the near
// ones first, so what lies behind them is hardly looked at. That is many times faster and gives the same answer to the last
// bit: a spot is decided by the very test of rays.cpp, and where two triangles lie at exactly the same distance the tree
// of boxes is asked, for it is its order that says which of the two counts.
#pragma once
#include <algorithm>
#include <cmath>
#include <cstddef>
#include <cstdint>
#include <limits>
#include <memory>
#include <vector>

#include <tbb/blocked_range.h>
#include <tbb/parallel_sort.h>

#include "rays.h"
#include "stopjob.h"

namespace anvil {

class PictureCaster {
 public:
  PictureCaster(const std::vector<float>& pos, const std::vector<uint32_t>& idx) {
    // (the tree is made on one core, everything else on the others meanwhile)
    parallelFor(0, 2, [&](int k) {
      if (k) rays_ = std::make_unique<RayCaster>(pos, idx);
      else lay(pos, idx);
    });
  }
  /** Single rays. */
  const RayCaster& rays() const { return *rays_; }
  double first(const Vec3& origin, const Vec3& dir) const { return rays_->first(origin, dir); }
  RayCaster::Hit firstHit(const Vec3& origin, const Vec3& dir) const { return rays_->firstHit(origin, dir); }
  /** A triangle's facing: faceFrame(...).normal; has: whether it has one. */
  const Vec3& facing(int face) const { return normal_[size_t(face)]; }
  bool has(int face) const { return normal_[size_t(face)] != Vec3{0, 0, 0}; }

  /** A picture of nx by ny spots. Spot (i, j) lies at o + i u + j v, and u, v and d are square to each other. from(i, j): where
   *  its ray starts, anywhere on the line through it along d. hit(i, j, h), only where there is something: h as firstHit(from(i, j), d). */
  template <class From, class Hit>
  void shoot(int nx, int ny, const Vec3& o, const Vec3& u, const Vec3& v, const Vec3& d, const From& from, const Hit& hit) const {
    if (nx <= 0 || ny <= 0) return;
    const Test test(d);
    const double uu = dot(u, u), vv = dot(v, v);
    // Where a point falls in the picture (a, b, in spots) and how deep.
    const Vec3 U{u[0] / uu, u[1] / uu, u[2] / uu}, V{v[0] / vv, v[1] / vv, v[2] / vv};
    const double ou = dot(o, U), ov = dot(o, V), od = dot(o, d);
    // The heaps of triangles the picture shows, the nearest first.
    struct Seen { double b0, b1, near_, far_; uint32_t heap; };
    std::vector<Seen> seen;
    for (size_t h = 0; h < heaps_.size(); ++h) {
      const Heap& q = heaps_[h];
      const auto range = [&](const Vec3& w, double off, double& lo, double& hi) {
        double mid = -off, wide = 0;
        for (int k = 0; k < 3; ++k) mid += w[k] * q.mid[k], wide += std::fabs(w[k]) * q.half[k];
        lo = mid - wide, hi = mid + wide;
      };
      double a0, a1;
      Seen s{};
      range(U, ou, a0, a1);
      if (a1 < -kPad || a0 > nx - 1 + kPad) continue;
      range(V, ov, s.b0, s.b1);
      if (s.b1 < -kPad || s.b0 > ny - 1 + kPad) continue;
      range(d, od, s.near_, s.far_), s.heap = uint32_t(h);
      seen.push_back(s);
    }
    std::sort(seen.begin(), seen.end(), [](const Seen& a, const Seen& b) { return a.near_ < b.near_; });
    constexpr int kRows = 32;
    parallelFor(0, (ny + kRows - 1) / kRows, [&](int band) {
      const int j0 = band * kRows, j1 = std::min(ny, j0 + kRows) - 1;
      const size_t N = size_t(nx) * (j1 - j0 + 1);
      std::vector<Spot> spot(N);
      double least = std::numeric_limits<double>::infinity();
      for (int j = j0; j <= j1; ++j)
        for (int i = 0; i < nx; ++i) {
          Spot& s = spot[size_t(j - j0) * nx + i];
          s.o = from(i, j), s.start = dot(s.o, d) - od;
          s.t = std::numeric_limits<double>::infinity(), s.face = -1, s.even = false;
          least = std::min(least, s.start);
        }
      // Per 16 spots of a row's whole band: nothing deeper than this counts there any more. Worked out again now and then.
      const int tiles = (nx + kTile - 1) / kTile;
      std::vector<double> deep(tiles, std::numeric_limits<double>::infinity());
      size_t work = 0, due = N;
      for (const Seen& s : seen) {
        if (s.b1 < j0 - kPad || s.b0 > j1 + kPad || s.far_ < least - kPad) continue;
        if (work > due) {
          due = work + 2 * N;
          for (int t = 0; t < tiles; ++t) {
            double most = -std::numeric_limits<double>::infinity();
            for (int j = 0; j <= j1 - j0; ++j)
              for (int i = t * kTile; i < std::min(nx, (t + 1) * kTile); ++i) { const Spot& p = spot[size_t(j) * nx + i]; most = std::max(most, p.start + p.t); }
            deep[t] = most;
          }
          stopPoint();
        }
        const Heap& h = heaps_[s.heap];
        for (uint32_t f = h.first; f < h.first + h.count; ++f) {
          const float* c = &corner_[size_t(f) * 9];
          double a[3], b[3];
          for (int k = 0; k < 3; ++k) {
            const double x = c[k * 3], y = c[k * 3 + 1], z = c[k * 3 + 2];
            a[k] = x * U[0] + y * U[1] + z * U[2] - ou, b[k] = x * V[0] + y * V[1] + z * V[2] - ov;
          }
          ++work;
          const int y0 = std::max(j0, up(std::min(b[0], std::min(b[1], b[2])) - kPad)), y1 = std::min(j1, down(std::max(b[0], std::max(b[1], b[2])) + kPad));
          if (y0 > y1) continue;
          const int x0 = std::max(0, up(std::min(a[0], std::min(a[1], a[2])) - kPad)), x1 = std::min(nx - 1, down(std::max(a[0], std::max(a[1], a[2])) + kPad));
          if (x0 > x1) continue;
          double low = std::numeric_limits<double>::infinity(), high = -low;
          for (int k = 0; k < 3; ++k) {
            const double z = c[k * 3] * d[0] + c[k * 3 + 1] * d[1] + c[k * 3 + 2] * d[2] - od;
            low = std::min(low, z), high = std::max(high, z);
          }
          low -= kPad, high += kPad;
          if (high < least) continue;
          if (x0 / kTile == x1 / kTile && low > deep[x0 / kTile]) continue;
          const typename Test::Corners q = test.corners(c);
          const int face = int(face_[f]);
          const auto look = [&](int i, int j) {
            Spot& p = spot[size_t(j - j0) * nx + i];
            if (low - p.start > p.t || high < p.start) return;
            const double t = test.at(q, p.o, d);
            if (t < p.t) p.t = t, p.face = face, p.even = false;
            else if (t == p.t && p.face >= 0) p.even = true;
          };
          const int cells = (x1 - x0 + 1) * (y1 - y0 + 1);
          work += size_t(cells);
          const double area = (a[1] - a[0]) * (b[2] - b[0]) - (b[1] - b[0]) * (a[2] - a[0]);
          if (cells <= 3 || std::fabs(area) < 1e-6) {
            for (int j = y0; j <= y1; ++j)
              for (int i = x0; i <= x1; ++i) look(i, j);
            continue;
          }
          // Row by row from the one side of it to the other.
          for (int j = y0; j <= y1; ++j) {
            double from_ = x0, to = x1;
            for (int k = 0; k < 3; ++k) {
              // Inside where A x + C >= 0, a hair more.
              const int e = (k + 1) % 3;
              const double way = area > 0 ? 1 : -1, A = -(b[e] - b[k]) * way, B = (a[e] - a[k]) * way;
              const double C = B * (j - b[k]) - A * a[k] + kPad * (std::fabs(A) + std::fabs(B));
              if (A > 1e-9) from_ = std::max(from_, -C / A);
              else if (A < -1e-9) to = std::min(to, -C / A);
              else if (C + 1e-9 * nx < 0) to = -1;
            }
            for (int i = std::max(x0, up(from_ - kPad)); i <= std::min(x1, down(to + kPad)); ++i) look(i, j);
          }
        }
      }
      for (int j = j0; j <= j1; ++j)
        for (int i = 0; i < nx; ++i) {
          const Spot& s = spot[size_t(j - j0) * nx + i];
          if (s.face < 0) continue;
          RayCaster::Hit h;
          h.t = s.t, h.face = s.face;
          if (s.even) h = rays_->firstHit(s.o, d);
          hit(i, j, h);
        }
    });
  }

 private:
  static constexpr double kPad = 1e-5;  // (spots or mm: far more than the last digits, far less than anything seen)
  static constexpr int kTile = 16, kHeap = 32;
  struct Heap {
    double mid[3], half[3];
    uint32_t first, count;
  };
  struct Spot {
    Vec3 o;
    double start, t;
    int face;
    bool even;  // two at that distance
  };
  std::unique_ptr<RayCaster> rays_;
  std::vector<Heap> heaps_;
  std::vector<float> corner_;     // nine per triangle, heap by heap
  std::vector<uint32_t> face_;    // which triangle of the mesh each is
  std::vector<Vec3> normal_;      // by the mesh's own numbers

  static double dot(const Vec3& a, const Vec3& b) { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; }
  static int up(double x) { return x > 1e9 ? 1000000000 : x < -1e9 ? -1000000000 : int(std::ceil(x)); }
  static int down(double x) { return x > 1e9 ? 1000000000 : x < -1e9 ? -1000000000 : int(std::floor(x)); }

  // Triangles that lie together, in heaps: sorted along a line that winds through the body (Morton).
  void lay(const std::vector<float>& pos, const std::vector<uint32_t>& idx) {
    const size_t F = idx.size() / 3;
    float lo[3] = {INFINITY, INFINITY, INFINITY}, hi[3] = {-INFINITY, -INFINITY, -INFINITY};
    for (size_t i = 0; i < pos.size(); ++i) lo[i % 3] = std::min(lo[i % 3], pos[i]), hi[i % 3] = std::max(hi[i % 3], pos[i]);
    const float size = std::max({hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2], 1e-9f});
    std::vector<uint64_t> key(F);
    normal_.resize(F), face_.resize(F), corner_.resize(F * 9), heaps_.resize((F + kHeap - 1) / kHeap);
    parallelFor(tbb::blocked_range<size_t>(0, F, 4096), [&](const tbb::blocked_range<size_t>& r) {
      for (size_t f = r.begin(); f < r.end(); ++f) {
        uint64_t k = 0;
        for (int e = 0; e < 3; ++e) {
          const float c = (pos[size_t(idx[f * 3]) * 3 + e] + pos[size_t(idx[f * 3 + 1]) * 3 + e] + pos[size_t(idx[f * 3 + 2]) * 3 + e]) / 3.f;
          uint64_t x = uint64_t(std::clamp((c - lo[e]) / size * 1023.f, 0.f, 1023.f));
          x = (x | x << 16) & 0x30000ff, x = (x | x << 8) & 0x300f00f, x = (x | x << 4) & 0x30c30c3, x = (x | x << 2) & 0x9249249;
          k |= x << e;
        }
        key[f] = k << 32 | f;
        normal_[f] = faceFrame(pos, idx, uint32_t(f)).normal;
      }
    });
    tbb::parallel_sort(key.begin(), key.end());
    parallelFor(tbb::blocked_range<size_t>(0, heaps_.size(), 256), [&](const tbb::blocked_range<size_t>& r) {
      for (size_t h = r.begin(); h < r.end(); ++h) {
        Heap& q = heaps_[h];
        q.first = uint32_t(h * kHeap), q.count = uint32_t(std::min<size_t>(kHeap, F - h * kHeap));
        double a[3] = {INFINITY, INFINITY, INFINITY}, b[3] = {-INFINITY, -INFINITY, -INFINITY};
        for (size_t k = q.first; k < size_t(q.first) + q.count; ++k) {
          const uint32_t f = uint32_t(key[k]);
          face_[k] = f;
          for (int c = 0; c < 3; ++c)
            for (int e = 0; e < 3; ++e) {
              const float x = pos[size_t(idx[size_t(f) * 3 + c]) * 3 + e];
              corner_[k * 9 + c * 3 + e] = x, a[e] = std::min(a[e], double(x)), b[e] = std::max(b[e], double(x));
            }
        }
        for (int e = 0; e < 3; ++e) q.mid[e] = (a[e] + b[e]) / 2, q.half[e] = (b[e] - a[e]) / 2;
      }
    });
  }

  // RayCaster::triangle, taken apart: what the direction alone gives, what the triangle gives, and the rest, digit by digit the same.
  struct Test {
    int x, y, z;
    double sx, sy, sz;
    bool none;
    struct Corners { double a[3], b[3], c[3]; };
    explicit Test(const Vec3& d) {
      const double ax = std::fabs(d[0]), ay = std::fabs(d[1]), az = std::fabs(d[2]);
      z = ax >= ay && ax >= az ? 0 : ay >= az ? 1 : 2;
      x = (z + 1) % 3, y = (z + 2) % 3;
      if (!(d[z] >= 0)) std::swap(x, y);
      none = d[z] == 0;
      sx = d[x] / d[z], sy = d[y] / d[z], sz = 1 / d[z];
    }
    Corners corners(const float* p) const { return {{p[x], p[y], p[z]}, {p[3 + x], p[3 + y], p[3 + z]}, {p[6 + x], p[6 + y], p[6 + z]}}; }
    double at(const Corners& q, const Vec3& o, const Vec3& d) const {
      constexpr double no = std::numeric_limits<double>::infinity();
      if (none) return no;
      const double akz = q.a[2] - o[z], bkz = q.b[2] - o[z], ckz = q.c[2] - o[z];
      const double ax = (q.a[0] - o[x]) - sx * akz, ay = (q.a[1] - o[y]) - sy * akz;
      const double bx = (q.b[0] - o[x]) - sx * bkz, by = (q.b[1] - o[y]) - sy * bkz;
      const double cx = (q.c[0] - o[x]) - sx * ckz, cy = (q.c[1] - o[y]) - sy * ckz;
      const double u = cx * by - cy * bx;
      const double v = ax * cy - ay * cx;
      const double w = bx * ay - by * ax;
      if ((u < 0 || v < 0 || w < 0) && (u > 0 || v > 0 || w > 0)) return no;
      const double det = u + v + w;
      if (det == 0) return no;
      const double tScaled = sz * (u * akz + v * bkz + w * ckz);
      if (det > 0 ? tScaled < 0 : tScaled > 0) return no;
      const double t = tScaled / det;
      const double ex = o[0] - (o[0] + d[0] * t), ey = o[1] - (o[1] + d[1] * t), ez = o[2] - (o[2] + d[2] * t);
      return std::sqrt(ex * ex + ey * ey + ez * ez);
    }
  };
};

}  // namespace anvil
