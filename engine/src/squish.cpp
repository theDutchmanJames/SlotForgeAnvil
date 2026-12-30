#define _USE_MATH_DEFINES
// Squish: the lower body pressed up onto the floor line.
//
// Only where the body hangs below the line is it pressed, and only as far as it hangs there.
// Its lowest edge goes up whole, so a sill or a lip keeps its shape and its thickness; the
// panel above it takes up the difference, gently at both ends. Heights move, and one thing
// more: the lip of a wheel arch follows its own old curve down to the line, so that the arch
// stays round and only gets shorter.
//
// No corner ever passes another one, so nothing can fold: heights keep their order. Large
// triangles are divided where they would cut a corner of the bend. A wall that lies slanted or
// flat gets thinner when it is pressed; it gets its thickness back on the inside, which nobody
// sees. What is under masking tape stays, and the metal round it eases down to the rest.
#include "squish.h"

#include <algorithm>
#include <array>
#include <cmath>
#include <optional>
#include <tuple>
#include <unordered_map>

#include <tbb/parallel_for.h>

#include "intersect.h"
#include "queries.h"
#include "rays.h"
#include "stopjob.h"
#include "tapesolid.h"

namespace anvil {
namespace {

using P3 = std::array<double, 3>;
constexpr double kCell = 0.5;    // mm: of the map of how far to press
constexpr double kRound = 3;     // mm: round a place that is pressed all goes up as far
constexpr double kFall = 0.5;    // and from there on less, by so much per mm
constexpr double kLongest = 250; // mm: a body longer than this is no slot car yet (one of 1:24 is some 200)
constexpr double kUsual = 130;   // mm: and is pressed at this length, as one of 1:32
constexpr double kTrue = 0.01;   // mm: how far a divided triangle may lie off the bend

double smooth(double t) { return t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t); }

// How far up the body goes, by place, looked at from below.
class Depths {
 public:
  Depths(const Mesh& m, const FloorAt& line) {
    const Bounds b = boundsOf(m.pos);
    x0_ = b.min[0] - 2 * kCell, y0_ = b.min[1] - 2 * kCell;
    nx_ = int(b.size[0] / kCell) + 6, ny_ = int(b.size[1] / kCell) + 6;
    std::vector<double> below(size_t(nx_) * size_t(ny_), 0);
    const double top = std::max(line.front, line.rear);
    const auto mark = [&](const P3& p) {
      const double d = line.at(p[0]) - p[2];
      if (d <= 0) return;
      most_ = std::max(most_, d);
      const int i = int((p[0] - x0_) / kCell), j = int((p[1] - y0_) / kCell);
      for (int a = 0; a < 2; ++a)
        for (int c = 0; c < 2; ++c) below[index(i + a, j + c)] = std::max(below[index(i + a, j + c)], d);
    };
    for (size_t f = 0; f < m.faceCount(); ++f) {
      P3 c[3];
      for (size_t k = 0; k < 3; ++k)
        for (size_t a = 0; a < 3; ++a) c[k][a] = m.pos[size_t(m.idx[f * 3 + k]) * 3 + a];
      if (std::min({c[0][2], c[1][2], c[2][2]}) >= top) continue;
      double l = 0;
      for (int k = 0; k < 3; ++k) l = std::max(l, std::hypot(c[k][0] - c[(k + 1) % 3][0], c[k][1] - c[(k + 1) % 3][1], c[k][2] - c[(k + 1) % 3][2]));
      const int n = std::clamp(int(std::ceil(l / (0.6 * kCell))), 1, 600);
      for (int i = 0; i <= n; ++i)
        for (int j = 0; j <= n - i; ++j) {
          P3 p;
          for (size_t a = 0; a < 3; ++a) p[a] = (c[0][a] * i + c[1][a] * j + c[2][a] * (n - i - j)) / n;
          mark(p);
        }
    }
    at_.assign(below.size(), 0);
    if (!(most_ > 0)) return;
    stopPoint();
    // Round every place that hangs below, and then falling off.
    const int far = int(std::ceil((kRound + most_ / kFall) / kCell));
    std::vector<double> raised(below.size(), 0);
    tbb::parallel_for(0, nx_, [&](int i) {
      for (int j = 0; j < ny_; ++j) {
        double v = 0;
        for (int a = std::max(0, i - far); a <= std::min(nx_ - 1, i + far); ++a)
          for (int c = std::max(0, j - far); c <= std::min(ny_ - 1, j + far); ++c) {
            const double d = below[index(a, c)];
            if (d <= v) continue;
            v = std::max(v, d - kFall * std::max(0.0, std::hypot(a - i, c - j) * kCell - kRound));
          }
        raised[index(i, j)] = v;
      }
    });
    stopPoint();
    // (evened out over 1.5 mm: less than the round that was kept, so nothing is left hanging)
    const int r = int(std::lround(1.5 / kCell));
    for (int axis = 0; axis < 2; ++axis) {
      std::vector<double> out(raised.size(), 0);
      for (int i = 0; i < nx_; ++i)
        for (int j = 0; j < ny_; ++j) {
          double sum = 0, all = 0;
          for (int k = -r; k <= r; ++k) {
            const int a = axis ? i : std::clamp(i + k, 0, nx_ - 1), c = axis ? std::clamp(j + k, 0, ny_ - 1) : j;
            const double w = r + 1 - std::abs(k);
            sum += w * raised[index(a, c)], all += w;
          }
          out[index(i, j)] = sum / all;
        }
      raised.swap(out);
    }
    at_.swap(raised);
  }
  double most() const { return most_; }
  double at(double x, double y) const {
    const double u = std::clamp((x - x0_) / kCell, 0.0, nx_ - 1.001), v = std::clamp((y - y0_) / kCell, 0.0, ny_ - 1.001);
    const int i = int(u), j = int(v);
    const double s = u - i, t = v - j;
    return (at_[index(i, j)] * (1 - s) + at_[index(i + 1, j)] * s) * (1 - t) + (at_[index(i, j + 1)] * (1 - s) + at_[index(i + 1, j + 1)] * s) * t;
  }

 private:
  size_t index(int i, int j) const { return size_t(std::clamp(i, 0, nx_ - 1)) * size_t(ny_) + size_t(std::clamp(j, 0, ny_ - 1)); }
  double x0_ = 0, y0_ = 0, most_ = 0;
  int nx_ = 0, ny_ = 0;
  std::vector<double> at_;
};

// How far everything goes up: by place, and by height over the line. At the bottom all of what
// hangs below; from `blend` over the line on nothing. The difference is taken up between, most
// where the walls stand upright, as those lose no thickness by it, and least where something
// lies flat: a sill's underside, a ledge, the edge of a lip. Up is always up: no height passes another.
class Rise {
 public:
  Rise(const Mesh& m, const FloorAt& line, const Depths& depths, double blend) {
    const Bounds b = boundsOf(m.pos);
    x0_ = b.min[0] - 2 * kWide, y0_ = b.min[1] - 2 * kWide, low_ = -depths.most() - 2 * kHigh;
    nx_ = int(b.size[0] / kWide) + 6, ny_ = int(b.size[1] / kWide) + 6, nz_ = int(std::ceil((blend - low_) / kHigh)) + 1;
    high_ = (blend - low_) / (nz_ - 1);
    std::vector<double> flat(size_t(nx_) * size_t(ny_) * size_t(nz_), 0);
    for (size_t f = 0; f < m.faceCount(); ++f) {
      P3 c[3];
      for (size_t k = 0; k < 3; ++k)
        for (size_t a = 0; a < 3; ++a) c[k][a] = m.pos[size_t(m.idx[f * 3 + k]) * 3 + a];
      const double over = std::min({c[0][2] - line.at(c[0][0]), c[1][2] - line.at(c[1][0]), c[2][2] - line.at(c[2][0])});
      if (over >= blend) continue;
      const FaceFrame fr = faceFrame(m.pos, m.idx, uint32_t(f));
      if (!fr.hasNormal) continue;
      double l = 0;
      for (int k = 0; k < 3; ++k) l = std::max(l, std::hypot(c[k][0] - c[(k + 1) % 3][0], c[k][1] - c[(k + 1) % 3][1], c[k][2] - c[(k + 1) % 3][2]));
      const int n = std::clamp(int(std::ceil(l / 0.4)), 1, 400);
      const double part = fr.area * fr.normal[2] * fr.normal[2] / (n * n);
      for (int i = 0; i < n; ++i)
        for (int j = 0; j < n - i; ++j)
          for (int up = 0; up < (j < n - i - 1 ? 2 : 1); ++up) {
            const double s = (i + (up ? 2.0 : 1.0) / 3) / n, q = (j + (up ? 2.0 : 1.0) / 3) / n;
            P3 p;
            for (size_t a = 0; a < 3; ++a) p[a] = c[0][a] + (c[1][a] - c[0][a]) * s + (c[2][a] - c[0][a]) * q;
            const int k = int(std::lround((p[2] - line.at(p[0]) - low_) / high_));
            if (k >= 0 && k < nz_) flat[index(int(std::lround((p[0] - x0_) / kWide)), int(std::lround((p[1] - y0_) / kWide)), k)] += part;
          }
    }
    // (evened out over some 5 mm each way, and half a millimetre up and down)
    even(flat, 0, 4), even(flat, 1, 4), even(flat, 0, 4), even(flat, 1, 4), even(flat, 2, 2);
    stopPoint();
    up_.assign(flat.size(), 0);
    tbb::parallel_for(0, nx_, [&](int i) {
      std::vector<double> take(static_cast<size_t>(nz_));
      for (int j = 0; j < ny_; ++j) {
        const double q = depths.at(x0_ + i * kWide, y0_ + j * kWide);
        if (q < 1e-5) continue;
        for (int k = 0; k < nz_; ++k) {
          const double z = low_ + k * high_, lies = flat[index(i, j, k)] / (kWide * kWide * high_);
          take[size_t(k)] = z < -q ? 0 : (0.02 + 1 / (1 + 150 * lies * lies)) * (0.1 + 0.9 * smooth((z + q) / 1.0)) * (0.05 + 0.95 * smooth((blend - z) / std::min(1.5, 0.3 * blend)));
        }
        // Just so much of it that all of q is taken up, and never more than nearly all of a height.
        double lo = 0, hi = 1;
        const auto sum = [&](double by) {
          double s = 0;
          for (int k = 0; k + 1 < nz_; ++k) s += high_ * (std::min(kFlat, by * take[size_t(k)]) + std::min(kFlat, by * take[size_t(k) + 1])) / 2;
          return s;
        };
        while (sum(hi) < q && hi < 1e6) hi *= 2;
        for (int n = 0; n < 50; ++n) {
          const double mid = (lo + hi) / 2;
          (sum(mid) < q ? lo : hi) = mid;
        }
        double left = 0;
        for (int k = nz_ - 1; k-- > 0;) {
          left += high_ * (std::min(kFlat, hi * take[size_t(k)]) + std::min(kFlat, hi * take[size_t(k) + 1])) / 2;
          up_[index(i, j, k)] = left;
        }
      }
    });
  }
  /** over: the height over the line. */
  double at(double x, double y, double over) const {
    const double u = std::clamp((x - x0_) / kWide, 0.0, nx_ - 1.001), v = std::clamp((y - y0_) / kWide, 0.0, ny_ - 1.001), w = std::clamp((over - low_) / high_, 0.0, double(nz_ - 1));
    const int i = int(u), j = int(v), k = std::min(nz_ - 2, int(w));
    const double s = u - i, t = v - j, r = w - k;
    const auto layer = [&](int l) { return (up_[index(i, j, l)] * (1 - s) + up_[index(i + 1, j, l)] * s) * (1 - t) + (up_[index(i, j + 1, l)] * (1 - s) + up_[index(i + 1, j + 1, l)] * s) * t; };
    return layer(k) * (1 - r) + layer(k + 1) * r;
  }

 private:
  static constexpr double kWide = 1, kHigh = 0.2, kFlat = 0.9;
  size_t index(int i, int j, int k) const { return (size_t(std::clamp(i, 0, nx_ - 1)) * size_t(ny_) + size_t(std::clamp(j, 0, ny_ - 1))) * size_t(nz_) + size_t(std::clamp(k, 0, nz_ - 1)); }
  void even(std::vector<double>& a, int axis, int r) const {
    const std::vector<double> b = a;
    tbb::parallel_for(0, nx_, [&](int i) {
      for (int j = 0; j < ny_; ++j)
        for (int k = 0; k < nz_; ++k) {
          double sum = 0;
          for (int d = -r; d <= r; ++d) sum += b[index(axis == 0 ? i + d : i, axis == 1 ? j + d : j, axis == 2 ? k + d : k)];
          a[index(i, j, k)] = sum / (2 * r + 1);
        }
    });
  }
  double x0_ = 0, y0_ = 0, low_ = 0, high_ = kHigh;
  int nx_ = 0, ny_ = 0, nz_ = 0;
  std::vector<double> up_;
};

// The curve of a wheel arch's lip on one side of the car: x by height, at its front or its rear.
struct Lip {
  double z0 = 0, step = 0.25, y = 0;
  std::vector<double> x;  // empty: there is none
  double at(double z) const {
    if (x.empty()) return NAN;
    const double u = std::clamp((z - z0) / step, 0.0, double(x.size() - 1));
    const size_t i = std::min(x.size() - 1, size_t(u)), j = std::min(x.size() - 1, i + 1);
    return x[i] + (x[j] - x[i]) * (u - double(i));
  }
};
struct Arch {
  Lip lip[2][2];  // front and rear, left and right
  double x0 = 0, x1 = 0;    // the whole width of its opening
  double steep = INFINITY;  // the height up to which its lip stands steeply everywhere: above it it bends over to its top
};
constexpr double kSteep = 0.6;  // of an arch's half width: where the lip has come in so far, it bends over
std::vector<Arch> archesOf(const Mesh& mesh, double top) {
  std::vector<Arch> out;
  const Bounds b = boundsOf(mesh.pos);
  const nlohmann::json found = findArchesNew(mesh, nlohmann::json::object()).value;
  const RayCaster cast(mesh.pos, mesh.idx);
  const double far = std::max(std::fabs(b.min[1]), std::fabs(b.max[1])) + 5;
  for (const auto& a : found.value("arches", nlohmann::json::array())) {
    const double cx = a["x"], width = a["width"], half = a["halfWidth"];
    if (a["top"].get<double>() < b.min[2] + 0.5) continue;
    // Is the side of the body here, near its outside?
    const double deep = half - 0.14 * b.size[1];
    Arch arch;
    bool some = false;
    for (int e = 0; e < 2; ++e)
      for (int s = 0; s < 2; ++s) {
        const double way = e ? 1 : -1, sy = s ? 1 : -1;
        Lip& lip = arch.lip[e][s];
        lip.y = sy * (half - 0.03 * b.size[1]), lip.z0 = b.min[2] + 0.02, lip.x.assign(size_t(std::max(2.0, std::ceil((top - lip.z0) / lip.step) + 1)), NAN);
        tbb::parallel_for(size_t(0), lip.x.size(), [&](size_t k) {
          const double z = lip.z0 + double(k) * lip.step;
          const auto body = [&](double x) { return far - cast.first({x, sy * far, z}, {0, -sy, 0}) > deep; };
          double was = cx;
          if (body(was)) return;
          for (double x = 0.25; x < width / 2 + 4; x += 0.25) {
            double now = cx + way * x;
            if (!body(now)) { was = now; continue; }
            for (int i = 0; i < 12; ++i) {
              const double mid = (was + now) / 2;
              (body(mid) ? now : was) = mid;
            }
            lip.x[k] = now;
            return;
          }
        });
        // (a single height that jumps is something that stands in the opening)
        std::vector<double> clean = lip.x;
        for (size_t k = 1; k + 1 < lip.x.size(); ++k) {
          std::array<double, 3> t{lip.x[k - 1], lip.x[k], lip.x[k + 1]};
          if (std::isnan(t[0] + t[1] + t[2])) continue;
          std::sort(t.begin(), t.end()), clean[k] = t[1];
        }
        // (above and below what there is of it the lip runs on straight: no height may jump)
        const auto known = [](double v) { return !std::isnan(v); };
        const auto first = std::find_if(clean.begin(), clean.end(), known);
        if (first == clean.end()) clean.clear();
        else {
          std::fill(clean.begin(), first, *first);
          size_t from = size_t(first - clean.begin());
          for (size_t k = from + 1; k < clean.size(); ++k) {
            if (std::isnan(clean[k])) continue;
            for (size_t i = from + 1; i < k; ++i) clean[i] = clean[from] + (clean[k] - clean[from]) * double(i - from) / double(k - from);
            from = k;
          }
          std::fill(clean.begin() + long(from), clean.end(), clean[from]);
        }
        lip.x = clean, some = some || !clean.empty();
      }
    if (!some) continue;
    arch.x0 = arch.x1 = cx;
    for (const auto& side : arch.lip)
      for (const Lip& lip : side) {
        double wide = 0;
        for (const double x : lip.x) wide = std::max(wide, std::fabs(x - cx)), arch.x0 = std::min(arch.x0, x), arch.x1 = std::max(arch.x1, x);
        for (size_t k = lip.x.size(); k-- > 0 && std::fabs(lip.x[k] - cx) < kSteep * wide;) arch.steep = std::min(arch.steep, lip.z0 + double(k) * lip.step);
      }
    out.push_back(arch);
  }
  return out;
}

class Press {
 public:
  Press(const Mesh& m, const FloorAt& line, double blend, const Tape& tape) : line_(line), depths_(m, line), blend_(blend) {
    const double q = depths_.most();
    top_ = std::max(line.front, line.rear) + blend;
    if (!(q > 0)) return;
    // Beside a wheel arch the press ends where its lip still stands steeply: it can then slide down
    // along its own curve, and the top of the arch stays as it is. The same all along the car, so
    // that a line in the panels stays straight.
    std::vector<Arch> arches;
    for (Arch& a : archesOf(m, top_)) {
      const double over = a.steep - std::max(line.at(a.x0), line.at(a.x1));
      double hangs = 0;
      for (const auto& side : a.lip)
        for (const Lip& lip : side)
          if (!lip.x.empty()) hangs = std::max(hangs, depths_.at(lip.at(lip.z0), lip.y));
      // (pressed nearly up to its top it cannot stay round: then it goes up as the panel round it does)
      if (over < std::max(1.0, 0.5 * hangs)) {
        ++flat_;
        continue;
      }
      blend_ = std::min(blend_, over), arches.push_back(std::move(a));
    }
    top_ = std::max(line.front, line.rear) + blend_;
    rise_.emplace(m, line, depths_, blend_);
    // Where the lip of each arch comes when all is pressed, by its new height, and how far it
    // is from its old curve there. That goes by the new height alone, so it folds nothing.
    for (const Arch& a : arches) {
      Moved n;
      for (int e = 0; e < 2; ++e)
        for (int s = 0; s < 2; ++s) {
          const Lip& lip = a.lip[e][s];
          Lip &at = n.at[e][s], &go = n.go[e][s];
          if (lip.x.empty()) continue;
          at.z0 = go.z0 = std::min(line.front, line.rear) - 0.5, at.step = go.step = 0.1;
          for (double z = at.z0; z < top_ + at.step; z += at.step) {
            double lo = lip.z0 - 0.1, hi = std::max(z, lo);
            for (int i = 0; i < 40; ++i) {
              const double mid = (lo + hi) / 2, x = lip.at(mid);
              (mid + rise_->at(x, lip.y, mid - line_.at(x)) < z ? lo : hi) = mid;
            }
            at.x.push_back(lip.at(hi)), go.x.push_back(std::clamp(lip.at(z) - lip.at(hi), -2.5, 2.5));
          }
          // (gently from the top down: a lip that bends away at its foot does not drag the panel along)
          go.x.back() = 0;
          for (size_t k = go.x.size() - 1; k-- > 0;) go.x[k] = std::clamp(go.x[k], go.x[k + 1] - kDrag * go.step, go.x[k + 1] + kDrag * go.step);
          at.y = go.y = lip.y;
        }
      arches_.push_back(n);
    }
    if (!tape.empty()) {
      // So wide a way down that heights keep their order there too.
      const double less = std::min(0.9, 1.3 * q / (blend_ + q)), ease = std::clamp(1.5 * q / (0.6 * (1 - less)), 2.0, 40.0);
      Tape wide;
      for (const TapeSpot& t : tape)
        if (t.at[2] - t.r - ease < top_) wide.push_back({t.at, t.r + kRim});
      if (!wide.empty()) hold_.emplace(wide, ease), taped_ = wide;
    }
  }
  static constexpr double kRim = 0.2;  // mm: round the tape, so that a triangle that only reaches under it stays too
  double most() const { return depths_.most(); }
  double top() const { return top_; }
  double reach() const { return blend_; }
  size_t arches() const { return arches_.size(); }
  int flat() const { return flat_; }
  double held(const P3& p) const { return hold_ ? hold_->at(p[0], p[1], p[2]) : 1; }
  const Tape& taped() const { return taped_; }
  double line(double x) const { return line_.at(x); }

  P3 operator()(const P3& p) const {
    if (p[2] >= line_.at(p[0]) + blend_) return p;
    const double up = rise_->at(p[0], p[1], p[2] - line_.at(p[0]));
    if (up < 1e-6) return p;
    const double z = p[2] + up, h = held(p);
    if (h <= 0) return p;
    return {p[0] + aside(p, z) * h, p[1], p[2] + (z - p[2]) * h};
  }

 private:
  // How far a corner goes along the car, so that the lip of an arch stays on its curve: all of
  // it at the lip, from the one lip to the other inside the arch, and less and less beside it.
  double aside(const P3& p, double z) const {
    double sum = 0;
    for (const Moved& a : arches_) {
      double by[2];
      for (int s = 0; s < 2; ++s) {
        by[s] = 0;
        // (only in the sides of the car, as deep as a wheel is wide)
        const double side = std::max(std::fabs(a.at[0][s].y), std::fabs(a.at[1][s].y)), in = 1 - smooth((side - 6 - (s ? p[1] : -p[1])) / 6);
        if (in <= 0) continue;
        double x[2], go[2];
        for (int e = 0; e < 2; ++e) x[e] = a.at[e][s].at(z), go[e] = a.go[e][s].at(z);
        if (std::isnan(x[0]) || std::isnan(x[1]) || x[1] - x[0] < 1) {
          for (int e = 0; e < 2; ++e)
            if (!std::isnan(x[e])) by[s] += go[e] * fade(std::fabs(p[0] - x[e]), go[e]);
        } else if (p[0] < x[0]) by[s] = go[0] * fade(x[0] - p[0], go[0]);
        else if (p[0] > x[1]) by[s] = go[1] * fade(p[0] - x[1], go[1]);
        else by[s] = go[0] + (go[1] - go[0]) * (p[0] - x[0]) / (x[1] - x[0]);
        by[s] *= in;
      }
      sum += by[0] + by[1];
    }
    return sum;
  }
  static double fade(double far, double go) { return 1 - smooth(far / std::max(6.0, 4 * std::fabs(go))); }

  FloorAt line_;
  Depths depths_;
  double blend_, top_ = 0;
  int flat_ = 0;  // arches that cannot stay round
  std::optional<Rise> rise_;
  static constexpr double kDrag = 1;  // how fast that may change with the height
  struct Moved {
    Lip at[2][2], go[2][2];
  };
  std::vector<Moved> arches_;
  std::optional<TapeHold> hold_;
  Tape taped_;
};

// Places where surfaces lie so close on each other (folded grain, a crack) that the least
// difference in how each is divided lets them touch. A small round of the body goes up there as
// one: moved, turned and drawn out evenly, which lets nothing in it meet that did not before.
class Even {
 public:
  void add(const P3& c, const Press& press) {
    constexpr double kBy = 0.05;
    for (const Spot& s : spots_)
      if (std::hypot(s.c[0] - c[0], s.c[1] - c[1], s.c[2] - c[2]) < 0.5 * kAll) return;
    Spot s{c, press(c), {}};
    for (size_t k = 0; k < 3; ++k) {
      P3 a = c, b = c;
      a[k] -= kBy, b[k] += kBy;
      const P3 p = press(a), q = press(b);
      for (size_t i = 0; i < 3; ++i) s.by[k][i] = (q[i] - p[i]) / (2 * kBy);
    }
    spots_.push_back(s);
  }
  P3 operator()(const P3& p, const P3& pressed, const Press& press) const {
    double sum = 0, most = 0;
    P3 to{0, 0, 0};
    for (const Spot& s : spots_) {
      const P3 d{p[0] - s.c[0], p[1] - s.c[1], p[2] - s.c[2]};
      const double w = 1 - smooth((std::hypot(d[0], d[1], d[2]) - kAll) / kAll);
      if (w <= 0) continue;
      for (size_t i = 0; i < 3; ++i) to[i] += w * (s.at[i] + s.by[0][i] * d[0] + s.by[1][i] * d[1] + s.by[2][i] * d[2]);
      sum += w, most = std::max(most, w);
    }
    if (!(sum > 0) || press.held(p) < 1) return pressed;
    return {pressed[0] + (to[0] / sum - pressed[0]) * most, pressed[1] + (to[1] / sum - pressed[1]) * most, pressed[2] + (to[2] / sum - pressed[2]) * most};
  }
  bool empty() const { return spots_.empty(); }

 private:
  static constexpr double kAll = 0.4;  // mm: so far round the place all of it, twice as far nothing
  struct Spot {
    P3 c, at;
    P3 by[3];
  };
  std::vector<Spot> spots_;
};

// The mesh with every edge halved that would lie off the bend. The new corners are on the old
// edges, so by itself this changes no shape. only: not all triangles, but these, and those finer.
void divide(std::vector<P3>& at, std::vector<uint32_t>& idx, const Press& press, const std::vector<uint8_t>* only = nullptr) {
  const double off = only ? kTrue / 20 : kTrue, least = only ? 0.015 : 0.12;
  const auto length = [](const P3& a, const P3& b) { return std::hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]); };
  std::vector<P3> to;  // where each corner goes
  const auto needs = [&](uint32_t a, uint32_t b) {
    P3 p = at[a], q = at[b];
    if (std::min(p[2], q[2]) >= press.top()) return false;
    if (q < p) std::swap(p, q), std::swap(a, b);  // (the same answer from both sides)
    const double l = length(p, q);
    if (l < least) return false;
    const P3 &s = to[a], &t = to[b];
    for (const double f : {0.5, 0.25, 0.75}) {
      P3 m, n;
      for (size_t k = 0; k < 3; ++k) m[k] = p[k] + (q[k] - p[k]) * f, n[k] = s[k] + (t[k] - s[k]) * f;
      if (length(press(m), n) > off) return true;
    }
    // (one that runs under the tape from beside it)
    if (l > 0.18 && !press.taped().empty() && length(p, s) + length(q, t) > 1e-6)
      for (const TapeSpot& c : press.taped()) {
        const P3 d{q[0] - p[0], q[1] - p[1], q[2] - p[2]}, e{c.at[0] - p[0], c.at[1] - p[1], c.at[2] - p[2]};
        const double k = std::clamp((d[0] * e[0] + d[1] * e[1] + d[2] * e[2]) / (l * l), 0.0, 1.0);
        if (std::hypot(e[0] - d[0] * k, e[1] - d[1] * k, e[2] - d[2] * k) < c.r - Press::kRim) return true;
      }
    return false;
  };
  const auto key = [](uint32_t a, uint32_t b) { return a < b ? (uint64_t(a) << 32) | b : (uint64_t(b) << 32) | a; };
  std::vector<uint8_t> look = only ? *only : std::vector<uint8_t>(idx.size() / 3, 1);  // (a triangle whose edges were all good is done)
  for (int pass = 0; pass < 14; ++pass) {
    stopPoint();
    const size_t F = idx.size() / 3, had = to.size();
    to.resize(at.size());
    tbb::parallel_for(had, at.size(), [&](size_t v) { to[v] = press(at[v]); });
    std::vector<uint8_t> want(F * 3, 0);
    tbb::parallel_for(size_t(0), F, [&](size_t f) {
      if (look[f])
        for (size_t k = 0; k < 3; ++k) want[f * 3 + k] = needs(idx[f * 3 + k], idx[f * 3 + (k + 1) % 3]);
    });
    std::unordered_map<uint64_t, uint32_t> mid;
    for (size_t e = 0; e < want.size(); ++e) {
      if (!want[e]) continue;
      const uint32_t a = idx[e], b = idx[e - e % 3 + (e + 1) % 3];
      if (a == b || !mid.emplace(key(a, b), uint32_t(at.size())).second) continue;
      at.push_back({(at[a][0] + at[b][0]) / 2, (at[a][1] + at[b][1]) / 2, (at[a][2] + at[b][2]) / 2});
    }
    if (mid.empty()) return;
    std::vector<uint32_t> next;
    std::vector<uint8_t> again;
    next.reserve(idx.size() + mid.size() * 6);
    for (size_t f = 0; f < F; ++f) {
      const uint32_t* c = &idx[f * 3];
      int64_t h[3];
      int n = 0;
      for (int k = 0; k < 3; ++k) {
        const auto it = mid.find(key(c[k], c[(k + 1) % 3]));
        h[k] = it == mid.end() ? -1 : int64_t(it->second), n += h[k] >= 0;
      }
      const auto put = [&](int64_t a, int64_t b, int64_t d) { next.push_back(uint32_t(a)), next.push_back(uint32_t(b)), next.push_back(uint32_t(d)), again.push_back(n > 0); };
      if (n == 0) put(c[0], c[1], c[2]);
      else if (n == 3) put(c[0], h[0], h[2]), put(h[0], c[1], h[1]), put(h[2], h[1], c[2]), put(h[0], h[1], h[2]);
      else if (n == 1) {
        const int k = h[0] >= 0 ? 0 : h[1] >= 0 ? 1 : 2;
        put(c[k], h[k], c[(k + 2) % 3]), put(h[k], c[(k + 1) % 3], c[(k + 2) % 3]);
      } else {
        const int k = h[0] < 0 ? 0 : h[1] < 0 ? 1 : 2;  // the edge that stays whole
        const uint32_t a = c[k], b = c[(k + 1) % 3], d = c[(k + 2) % 3];
        const int64_t q = h[(k + 1) % 3], r = h[(k + 2) % 3];
        put(q, d, r);
        if (length(at[a], at[size_t(q)]) < length(at[b], at[size_t(r)])) put(a, b, q), put(a, q, r);
        else put(a, b, r), put(b, q, r);
      }
    }
    idx.swap(next), look.swap(again);
  }
}

// Near these triangles: one that is as good as flat, a corner almost on the edge across from it,
// is taken out by turning that edge to go to the corner. As it was, the least bend of the edge
// put the corner on the wrong side of it, and what lies on both sides ran into each other.
void turnFlat(const std::vector<P3>& at, std::vector<uint32_t>& idx, const std::vector<uint8_t>& near) {
  constexpr double kFlat = 0.004;  // mm: how high such a triangle is at most
  const auto across = [&](uint32_t a, uint32_t b, uint32_t c) {
    const P3 &p = at[a], &q = at[b], &r = at[c];
    const P3 u{q[0] - p[0], q[1] - p[1], q[2] - p[2]}, v{r[0] - p[0], r[1] - p[1], r[2] - p[2]};
    return P3{u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]};
  };
  const auto size = [](const P3& v) { return std::hypot(v[0], v[1], v[2]); };
  const auto length = [&](uint32_t a, uint32_t b) { return size({at[a][0] - at[b][0], at[a][1] - at[b][1], at[a][2] - at[b][2]}); };
  const auto high = [&](uint32_t a, uint32_t b, uint32_t c) { return size(across(a, b, c)) / std::max({length(a, b), length(b, c), length(c, a), 1e-12}); };
  const auto key = [](uint32_t a, uint32_t b) { return a < b ? (uint64_t(a) << 32) | b : (uint64_t(b) << 32) | a; };
  const size_t F = idx.size() / 3;
  std::vector<uint8_t> mark(at.size(), 0), here = near;
  for (int ring = 0; ring < 2; ++ring) {
    for (size_t f = 0; f < F; ++f)
      if (here[f])
        for (size_t k = 0; k < 3; ++k) mark[idx[f * 3 + k]] = 1;
    for (size_t f = 0; f < F; ++f) here[f] = mark[idx[f * 3]] || mark[idx[f * 3 + 1]] || mark[idx[f * 3 + 2]];
  }
  for (int pass = 0; pass < 4; ++pass) {
    std::unordered_map<uint64_t, std::array<int64_t, 3>> sides;  // how many, and the first two
    for (size_t f = 0; f < F; ++f)
      if (here[f])
        for (size_t k = 0; k < 3; ++k) {
          auto& s = sides.emplace(key(idx[f * 3 + k], idx[f * 3 + (k + 1) % 3]), std::array<int64_t, 3>{0, -1, -1}).first->second;
          if (s[0] < 2) s[size_t(s[0]) + 1] = int64_t(f);
          ++s[0];
        }
    std::vector<uint8_t> done(F, 0);
    bool some = false;
    for (size_t f = 0; f < F; ++f) {
      if (!here[f] || done[f]) continue;
      size_t k = 0;
      for (size_t e = 1; e < 3; ++e)
        if (length(idx[f * 3 + e], idx[f * 3 + (e + 1) % 3]) > length(idx[f * 3 + k], idx[f * 3 + (k + 1) % 3])) k = e;
      const uint32_t b = idx[f * 3 + k], c = idx[f * 3 + (k + 1) % 3], a = idx[f * 3 + (k + 2) % 3];
      const double h = high(a, b, c);
      if (h > kFlat || std::min(length(a, b), length(a, c)) < 3 * h) continue;
      const auto it = sides.find(key(b, c));
      if (it == sides.end() || it->second[0] != 2) continue;
      const size_t g = size_t(it->second[1] == int64_t(f) ? it->second[2] : it->second[1]);
      if (g == f || done[g]) continue;
      size_t l = 0;
      while (l < 3 && !(idx[g * 3 + l] == c && idx[g * 3 + (l + 1) % 3] == b)) ++l;
      if (l == 3) continue;
      const uint32_t d = idx[g * 3 + (l + 2) % 3];
      if (d == a || !mark[a] || !mark[d] || sides.count(key(a, d))) continue;  // (of the marked corners every triangle is known)
      const P3 n = across(b, d, c), n1 = across(a, b, d), n2 = across(a, d, c);
      const auto same = [&](const P3& m) { return m[0] * n[0] + m[1] * n[1] + m[2] * n[2] > 0.95 * size(m) * size(n); };
      if (high(b, d, c) < h || !same(n1) || !same(n2) || std::min(high(a, b, d), high(a, d, c)) < h) continue;
      idx[f * 3] = a, idx[f * 3 + 1] = b, idx[f * 3 + 2] = d;
      idx[g * 3] = a, idx[g * 3 + 1] = d, idx[g * 3 + 2] = c;
      sides.emplace(key(a, d), std::array<int64_t, 3>{3, -1, -1});
      done[f] = done[g] = 1, some = true;
    }
    if (!some) return;
  }
}

Mesh meshOf(const std::vector<P3>& at, const std::vector<uint32_t>& idx) {
  Mesh m;
  m.pos.reserve(at.size() * 3), m.idx = idx;
  for (const P3& p : at)
    for (const double v : p) m.pos.push_back(float(v));
  return m;
}
std::vector<P3> normalsOf(const Mesh& m, double turned, std::vector<uint8_t>* sharp) {
  std::vector<P3> n(m.vertexCount(), P3{0, 0, 0});
  std::vector<P3> of(m.faceCount(), P3{0, 0, 0});
  for (size_t f = 0; f < m.faceCount(); ++f) {
    const FaceFrame fr = faceFrame(m.pos, m.idx, uint32_t(f));
    if (!fr.hasNormal) continue;
    for (size_t a = 0; a < 3; ++a) of[f][a] = fr.normal[a] * turned;
    for (size_t k = 0; k < 3; ++k)
      for (size_t a = 0; a < 3; ++a) n[m.idx[f * 3 + k]][a] += of[f][a] * fr.area;
  }
  for (P3& v : n) {
    const double l = std::hypot(v[0], v[1], v[2]);
    for (double& c : v) c = l > 0 ? c / l : 0;
  }
  if (sharp) {
    sharp->assign(m.vertexCount(), 0);
    for (size_t f = 0; f < m.faceCount(); ++f)
      for (size_t k = 0; k < 3; ++k) {
        const P3& v = n[m.idx[f * 3 + k]];
        if ((of[f][0] || of[f][1] || of[f][2]) && of[f][0] * v[0] + of[f][1] * v[1] + of[f][2] * v[2] < 0.75) (*sharp)[m.idx[f * 3 + k]] = 1;
      }
  }
  return n;
}

// Values in small cells round some corners, to even them out in space.
class Cloud {
 public:
  Cloud(const std::vector<P3>& at, const std::vector<uint8_t>& those, double cell) : cell_(cell) {
    P3 lo{INFINITY, INFINITY, INFINITY}, hi{-INFINITY, -INFINITY, -INFINITY};
    for (size_t v = 0; v < at.size(); ++v)
      if (those[v])
        for (size_t k = 0; k < 3; ++k) lo[k] = std::min(lo[k], at[v][k]), hi[k] = std::max(hi[k], at[v][k]);
    for (size_t k = 0; k < 3; ++k) lo_[k] = lo[k] - 3 * cell, n_[k] = hi[k] >= lo[k] ? int((hi[k] - lo[k]) / cell) + 8 : 1;
    sum_.assign(size_t(n_[0]) * size_t(n_[1]) * size_t(n_[2]), 0), count_ = sum_;
  }
  void put(const P3& p, double v) {
    const size_t i = index(cellOf(p, 0), cellOf(p, 1), cellOf(p, 2));
    sum_[i] += v, count_[i] += 1;
  }
  void fill(double v) { std::fill(sum_.begin(), sum_.end(), v), std::fill(count_.begin(), count_.end(), 1.0); }
  /** What was put, as the mean in each cell, evened out; cells with nothing count for nothing. */
  void settle(int times) {
    for (size_t i = 0; i < sum_.size(); ++i)
      if (count_[i] > 0) sum_[i] /= count_[i], count_[i] = 1;
    even(times);
  }
  void even(int times) {
    for (int t = 0; t < times; ++t)
      for (int axis = 0; axis < 3; ++axis) blur(sum_, axis), blur(count_, axis);
  }
  void clear(const P3& p, int round) {
    for (int a = -round; a <= round; ++a)
      for (int b = -round; b <= round; ++b)
        for (int c = -round; c <= round; ++c) sum_[index(cellOf(p, 0) + a, cellOf(p, 1) + b, cellOf(p, 2) + c)] = 0;
  }
  double at(const P3& p) const {
    int i[3];
    double f[3], s = 0, c = 0;
    for (size_t k = 0; k < 3; ++k) {
      const double u = std::clamp((p[k] - lo_[k]) / cell_ - 0.5, 0.0, std::max(0.0, n_[k] - 1.001));
      i[k] = int(u), f[k] = u - i[k];
    }
    for (int k = 0; k < 8; ++k) {
      const double w = (k & 1 ? f[0] : 1 - f[0]) * (k & 2 ? f[1] : 1 - f[1]) * (k & 4 ? f[2] : 1 - f[2]);
      const size_t q = index(i[0] + (k & 1), i[1] + (k >> 1 & 1), i[2] + (k >> 2 & 1));
      s += w * sum_[q], c += w * count_[q];
    }
    return c > 1e-9 ? s / c : 0;
  }

 private:
  int cellOf(const P3& p, size_t k) const { return int(std::floor((p[k] - lo_[k]) / cell_)); }
  size_t index(int a, int b, int c) const { return (size_t(std::clamp(a, 0, n_[0] - 1)) * size_t(n_[1]) + size_t(std::clamp(b, 0, n_[1] - 1))) * size_t(n_[2]) + size_t(std::clamp(c, 0, n_[2] - 1)); }
  void blur(std::vector<double>& a, int axis) const {
    const std::vector<double> b = a;
    tbb::parallel_for(0, n_[0], [&](int i) {
      for (int j = 0; j < n_[1]; ++j)
        for (int k = 0; k < n_[2]; ++k) a[index(i, j, k)] = 0.5 * b[index(i, j, k)] + 0.25 * (b[index(i - (axis == 0), j - (axis == 1), k - (axis == 2))] + b[index(i + (axis == 0), j + (axis == 1), k + (axis == 2))]);
    });
  }
  double cell_;
  P3 lo_{};
  int n_[3];
  std::vector<double> sum_, count_;
};

// What the press took off the wall put back on, from the inside. Returns the most it added.
double thicken(const std::vector<P3>& was, std::vector<P3>& now, const std::vector<uint32_t>& idx, const Press& press) {
  constexpr double kWall = 3.5, kMost = 1.5;  // mm: more is no wall
  const Mesh before = meshOf(was, idx);
  double volume = 0;
  for (size_t f = 0; f < before.faceCount(); ++f) {
    const P3 &a = was[idx[f * 3]], &b = was[idx[f * 3 + 1]], &c = was[idx[f * 3 + 2]];
    volume += a[0] * (b[1] * c[2] - b[2] * c[1]) + a[1] * (b[2] * c[0] - b[0] * c[2]) + a[2] * (b[0] * c[1] - b[1] * c[0]);
  }
  const double turned = volume < 0 ? -1 : 1;
  std::vector<uint8_t> asked(was.size(), 0);
  bool some = false;
  for (size_t v = 0; v < was.size(); ++v) asked[v] = was[v][2] != now[v][2], some = some || asked[v];
  if (!some) return 0;
  const RayCaster cast0(before.pos, before.idx);
  // (An open edge stays the edge it was.)
  const std::vector<int32_t> twins = pairEdges(before.idx, before.vertexCount(), &before.pos).twins;
  for (size_t e = 0; e < twins.size(); ++e)
    if (twins[e] < 0) asked[idx[e]] = asked[idx[e - e % 3 + (e + 1) % 3]] = 0;
  std::vector<uint8_t> sharp;
  const std::vector<P3> n0 = normalsOf(before, turned, &sharp);
  const auto wall = [&](const RayCaster& cast, const Mesh& m, const P3& p, const P3& n) {
    const RayCaster::Hit h = cast.firstHit({p[0] - n[0] * 1e-3, p[1] - n[1] * 1e-3, p[2] - n[2] * 1e-3}, {-n[0], -n[1], -n[2]});
    if (h.face < 0 || h.t > kWall) return -1.0;
    const FaceFrame f = faceFrame(m.pos, m.idx, uint32_t(h.face));
    return (f.normal[0] * n[0] + f.normal[1] * n[1] + f.normal[2] * n[2]) * turned < 0 ? h.t + 1e-3 : -1.0;
  };
  // Only corners of the inside go: from there hardly a look to the side comes out of the car, and
  // from the other side of the wall many do.
  const auto outside = [&](const P3& p, const P3& n) {
    int out = 0;
    for (int i = 0; i < 16 && out < 4; ++i) {
      const double a = M_PI * i / 8;
      const P3 d{std::cos(a), std::sin(a), 0.03};
      if (d[0] * n[0] + d[1] * n[1] + d[2] * n[2] < -0.2) continue;
      out += !cast0.anyHit({p[0] + n[0] * 0.03, p[1] + n[1] * 0.03, p[2] + n[2] * 0.03}, d);
    }
    return out >= 4;
  };
  std::vector<double> thick(was.size(), -1);
  tbb::parallel_for(size_t(0), was.size(), [&](size_t v) {
    if (!asked[v]) return;
    const P3& n = n0[v];
    const double t = wall(cast0, before, was[v], n);
    if (outside(was[v], n) || (t > 0 && !outside({was[v][0] - n[0] * t, was[v][1] - n[1] * t, was[v][2] - n[2] * t}, {-n[0], -n[1], -n[2]}))) asked[v] = 2;
    else if (!sharp[v]) thick[v] = t;
  });
  for (uint8_t& a : asked) a = a == 1;
  // As thick as the wall mostly is will do: in an inside corner it is more only because it is a corner.
  std::vector<double> all;
  for (const double t : thick)
    if (t > 0) all.push_back(t);
  if (all.size() < 20) return 0;
  std::nth_element(all.begin(), all.begin() + long(all.size() / 2), all.end());
  const double enough = all[all.size() / 2];
  const Mesh after = meshOf(now, idx);
  const RayCaster cast1(after.pos, after.idx);
  std::vector<P3> way = normalsOf(after, turned, nullptr);
  std::vector<double> add(was.size(), -1);  // (below 0: not known)
  tbb::parallel_for(size_t(0), was.size(), [&](size_t v) {
    const double t = thick[v] > 0 ? wall(cast1, after, now[v], way[v]) : -1;
    if (t > 0) add[v] = std::clamp(std::min(thick[v], enough) - t, 0.0, kMost);
  });
  // How much, evened out in space, so that the inside stays as smooth as it was.
  Cloud much(now, asked, 0.7);
  for (size_t v = 0; v < was.size(); ++v)
    if (add[v] >= 0) much.put(now[v], add[v]);
  much.settle(2);
  std::vector<std::pair<uint32_t, uint32_t>> edges;
  for (size_t e = 0; e < idx.size(); ++e) {
    const uint32_t a = idx[e], b = idx[e - e % 3 + (e + 1) % 3];
    if (a < b && asked[a] && asked[b]) edges.push_back({a, b});
  }
  for (int pass = 0; pass < 10; ++pass) {
    std::vector<P3> sum = way;
    for (const auto& [a, b] : edges)
      for (size_t k = 0; k < 3; ++k) sum[a][k] += way[b][k], sum[b][k] += way[a][k];
    for (P3& s : sum) {
      const double l = std::hypot(s[0], s[1], s[2]);
      for (double& c : s) c = l > 0 ? c / l : 0;
    }
    way.swap(sum);
  }
  const std::vector<P3> plain = now;
  std::vector<P3> by(was.size(), P3{0, 0, 0});
  Cloud free(now, asked, 0.7);  // 1: it can go all the way, 0: not at all
  free.fill(1);
  const std::vector<uint8_t> had = crossingTriangles(after.pos, idx);
  std::vector<std::pair<P3, int>> stuck;  // where it cannot go as far, and how wide round it
  std::vector<uint8_t> last(idx.size() / 3, 0);
  std::vector<P3> then = now;
  for (int pass = 0; pass < 12; ++pass) {
    stopPoint();
    tbb::parallel_for(size_t(0), was.size(), [&](size_t v) {
      if (!asked[v]) return;
      const double a = std::min(kMost, 1.2 * much.at(plain[v])) * free.at(plain[v]) * press.held(was[v]);
      by[v] = a < 1e-3 ? P3{0, 0, 0} : P3{way[v][0] * a, way[v][1] * a, way[v][2] * a};
      by[v][2] = std::max(by[v][2], std::min(0.0, press.line(plain[v][0]) - plain[v][2]));  // (never under the line)
      for (size_t k = 0; k < 3; ++k) now[v][k] = plain[v][k] + by[v][k];
    });
    // (only what moved since the last look can run into something new)
    std::vector<uint8_t> from = last;
    for (size_t f = 0; f < from.size(); ++f)
      for (size_t k = 0; k < 3; ++k) from[f] |= uint8_t(now[idx[f * 3 + k]] != then[idx[f * 3 + k]]);
    then = now;
    // Where the inside would run into itself it goes less far there, and gently less round it.
    const std::vector<uint8_t> cross = crossingTriangles(meshOf(now, idx).pos, idx, &from);
    std::vector<P3> at;
    for (size_t f = 0; f < cross.size(); ++f) {
      last[f] = cross[f] && !had[f];
      if (last[f]) at.push_back(plain[idx[f * 3]]);
    }
    if (at.empty()) break;
    if (pass == 11) {  // (not to be had: then as the press alone made it)
      now = plain;
      return 0;
    }
    // (every place once found stays, and one that is found again gets wider: so this comes to an end)
    const size_t known = stuck.size();
    std::vector<uint8_t> wider(known, 0);
    for (const P3& p : at) {
      bool here = false;
      for (size_t i = 0; i < stuck.size(); ++i) {
        const P3& c = stuck[i].first;
        if (std::hypot(c[0] - p[0], c[1] - p[1], c[2] - p[2]) > 0.7 * std::max(1, i < known ? stuck[i].second : 1)) continue;
        here = true;
        if (i < known) wider[i] = 1;
      }
      if (!here) stuck.push_back({p, 1});
    }
    for (size_t i = 0; i < known; ++i) stuck[i].second += wider[i];
    free.fill(1);
    for (const auto& [p, r] : stuck) free.clear(p, r);
    free.even(1);
    for (const auto& [p, r] : stuck) free.clear(p, r - 1);
  }
  double most = 0;
  for (const P3& d : by) most = std::max(most, std::hypot(d[0], d[1], d[2]));
  return most;
}

}  // namespace

Pressed pressUp(const Mesh& mesh, const FloorAt& line, double blend, const Tape& tape) {
  // All sizes here are those of a slot car. A body that is far larger, a file that is not scaled down yet, is
  // pressed as the slot car it will be and made large again: at its own size the maps would take minutes and
  // gigabytes. What does not move stays exactly.
  const Bounds b = boundsOf(mesh.pos);
  const double longest = std::max({b.size[0], b.size[1], b.size[2]}), large = longest / kUsual;
  if (longest > kLongest) {
    Mesh small = mesh;
    for (float& v : small.pos) v = float(v / large);
    Tape spots = tape;
    for (TapeSpot& s : spots) {
      for (double& v : s.at) v /= large;
      s.r /= large;
    }
    Pressed out = pressUp(small, {line.x0 / large, line.x1 / large, line.front / large, line.rear / large}, blend / large, spots);
    for (size_t i = 0; i < out.mesh.pos.size(); ++i) out.mesh.pos[i] = i < mesh.pos.size() && out.mesh.pos[i] == small.pos[i] ? mesh.pos[i] : float(out.mesh.pos[i] * large);
    out.most *= large, out.thick *= large, out.reach *= large, out.large = large;
    return out;
  }
  Pressed out;
  const Press press(mesh, line, blend, tape);
  if (!(press.most() > 1e-4)) {
    out.mesh = mesh;
    return out;
  }
  out.most = press.most(), out.arches = int(press.arches()), out.flat = press.flat(), out.reach = press.reach();
  std::vector<P3> was(mesh.vertexCount());
  for (size_t v = 0; v < was.size(); ++v) was[v] = {mesh.pos[v * 3], mesh.pos[v * 3 + 1], mesh.pos[v * 3 + 2]};
  std::vector<uint32_t> idx = mesh.idx;
  divide(was, idx, press);
  std::vector<P3> now;
  // Two surfaces that lie almost on each other could still touch, each divided in its own way: those are divided finer.
  const std::vector<uint8_t> had = crossingTriangles(meshOf(was, idx).pos, idx);
  const bool before = std::find(had.begin(), had.end(), 1) != had.end();
  Even even;
  for (int pass = 0; pass < 8; ++pass) {
    now.resize(was.size());
    tbb::parallel_for(size_t(0), was.size(), [&](size_t v) {
      now[v] = press(was[v]);
      if (!even.empty()) now[v] = even(was[v], now[v], press);
    });
    if (pass == 7) break;
    std::vector<uint8_t> cross = crossingTriangles(meshOf(now, idx).pos, idx);
    if (before) {
      const std::vector<uint8_t> old = pass == 0 ? had : crossingTriangles(meshOf(was, idx).pos, idx);
      for (size_t f = 0; f < cross.size(); ++f) cross[f] = cross[f] && !old[f];
    }
    if (std::find(cross.begin(), cross.end(), 1) == cross.end()) break;
    const size_t count = was.size();
    turnFlat(was, idx, cross);
    divide(was, idx, press, &cross);
    if (was.size() == count && pass > 1)
      for (size_t f = 0; f < cross.size(); ++f)
        if (cross[f]) {
          P3 c{0, 0, 0};
          for (size_t k = 0; k < 9; ++k) c[k % 3] += was[idx[f * 3 + k / 3]][k % 3] / 3;
          even.add(c, press);
        }
  }
  out.thick = thicken(was, now, idx, press);
  out.mesh = meshOf(now, idx);
  return out;
}

}  // namespace anvil
