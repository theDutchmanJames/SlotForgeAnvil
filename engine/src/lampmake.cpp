// Lamps (Anvil 2.0): every lamp made in one cut, and the clear glass that goes in it.
//
// All of them start from the smooth surface the lamp has on the car (glass.h):
//   glass     a pocket from the front in the lamp's own outline, a ledge round its floor to glue
//             the glass on, and the way through behind it
//   glassled  the same pocket, its floor shut but for the hole of an LED, with a holder behind it
//   led       a hole through the outside for the LED itself, and the holder
//   glow      no hole: a thin skin stays on the outside and lights up
//   lens      a round seat with a flat floor for a bought lens
//   dent, line  a mark to paint by, for a lamp without an edge of its own
//   paint, leave  nothing is cut
// The wall behind is made thicker where it needs it, on the inside only, and never through what
// lies behind it. The LED goes in from inside the car until its collar stops against the holder;
// on a solid body, and with the holder's back closed, from the front.
// "lampfit" tells beforehand which LEDs and lenses fit; "lampglass" makes the glass from the very
// pocket the step cuts. A lamp that is a hollow in the model already gets no pocket: its glass fills it, and an LED comes
// through its floor.
#include <algorithm>
#include <array>
#include <atomic>
#include <climits>
#include <cmath>
#include <cstddef>
#include <cstdint>
#include <cstring>
#include <functional>
#include <iterator>
#include <limits>
#include <list>
#include <map>
#include <memory>
#include <mutex>
#include <numeric>
#include <optional>
#include <random>
#include <string>
#include <tuple>
#include <unordered_map>
#include <utility>
#include <vector>

#include <tbb/blocked_range.h>
#include <tbb/parallel_for.h>
#include <tbb/parallel_invoke.h>
#include <tbb/parallel_reduce.h>
#include <tbb/parallel_sort.h>

#include <manifold/cross_section.h>
#include <manifold/manifold.h>

#include "glass.h"
#include "glassmesh.h"
#include "intersect.h"
#include "masterheal.h"
#include "mesh.h"
#include "queries.h"
#include "rays.h"
#include "steps.h"
#undef near
#undef far

namespace anvil {

using glass::V3;
using manifold::CrossSection;
using manifold::JoinType;
using manifold::Manifold;
using manifold::OpType;
using manifold::Polygons;
using manifold::SimplePolygon;
using manifold::vec2;
using manifold::vec3;
using nlohmann::json;

namespace {
constexpr double kInf = std::numeric_limits<double>::infinity();
constexpr double kPi = 3.141592653589793;
constexpr double kLayers = 1;  // mm: parts of the body this close behind each other are one wall
constexpr double kPast = 0.3;    // mm a cut goes on past the wall
constexpr double kSolid = 8;     // mm: a body thicker than this behind the lamp is not hollow there
constexpr double kPrints = 0.4;  // mm: a wall thinner than this does not print well
constexpr double kApart = 0.4;   // mm of wall between the pockets of two lamps beside each other
constexpr double kLegs = 1;      // mm: the least behind an LED for its legs, bent

double dot(const V3& a, const V3& b) { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; }
V3 cross(const V3& a, const V3& b) { return {a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]}; }
V3 unit(const V3& a) {
  const double l = std::sqrt(dot(a, a));
  return l > 0 ? V3{a[0] / l, a[1] / l, a[2] / l} : V3{0, 0, 0};
}
// What is asked comes from a saved project, which may be damaged: a value of the wrong kind is as if it were not there.
bool isSpot(const json& p) {
  return p.is_array() && p.size() == 3 && std::all_of(p.begin(), p.end(), [](const json& x) { return x.is_number() && std::isfinite(x.get<double>()); });
}
V3 v3(const json& p) { return {p[0].get<double>(), p[1].get<double>(), p[2].get<double>()}; }
double numOf(const json& o, const char* k, double d) { return o.is_object() && o.contains(k) && o[k].is_number() && std::isfinite(o[k].get<double>()) ? o[k].get<double>() : d; }
std::string textOf(const json& o, const char* k, const char* d) { return o.is_object() && o.contains(k) && o[k].is_string() ? o[k].get<std::string>() : std::string(d); }
bool flagOf(const json& o, const char* k, bool d) { return o.is_object() && o.contains(k) && o[k].is_boolean() ? o[k].get<bool>() : d; }
json listOf(const json& o, const char* k) { return o.is_object() && o.contains(k) && o[k].is_array() ? o[k] : json::array(); }
json partOf(const json& o, const char* k) { return o.is_object() && o.contains(k) && o[k].is_object() ? o[k] : json::object(); }

// The user's measurements (mm).
double sizeOf(const json& s, const char* key, double usual, double least, double most) { return std::clamp(numOf(s, key, usual), least, most); }
struct Sizes {
  double glass, room, glue, ledge, wall, lensDeep, lensRoom, holder, ledRoom, wires, skin, dent, line, box;
  double wheel;  // how wide a wheel is, with room for it (0: by the car)
  // (the same limits as on the page)
  explicit Sizes(const json& s)
      : glass(sizeOf(s, "glass", 0.8, 0.2, 5)), room(sizeOf(s, "room", 0.1, 0, 1)), glue(sizeOf(s, "glue", 0.1, 0, 1)), ledge(sizeOf(s, "ledge", 0.6, 0, 5)),
        wall(sizeOf(s, "wall", 0.6, 0.2, 5)), lensDeep(sizeOf(s, "lensDeep", 0.8, 0.1, 10)), lensRoom(sizeOf(s, "lensRoom", 0.1, 0, 1)), holder(sizeOf(s, "holder", 0.8, 0.2, 5)),
        ledRoom(sizeOf(s, "ledRoom", 0.1, 0, 1)), wires(sizeOf(s, "wires", 5, 0, 50)), skin(sizeOf(s, "skin", 0.4, 0.1, 3)), dent(sizeOf(s, "dent", 0.3, 0.05, 3)),
        line(sizeOf(s, "line", 0.4, 0.1, 5)), box(sizeOf(s, "box", 4, 0.5, 30)), wheel(sizeOf(s, "wheel", 0, 0, 60)) {}
  double deep() const { return glass + glue; }
};
struct Led {
  double d, length, collar, collarLong;
  explicit Led(const json& l)
      : d(sizeOf(l, "d", 3, 0.5, 30)), length(sizeOf(l, "length", 5.5, 0.5, 60)), collar(std::max(sizeOf(l, "collar", 0, 0, 40), d)), collarLong(std::min(sizeOf(l, "collarLong", 1, 0, 30), length * 0.6)) {}
};

SimplePolygon ringOf(double r, double cx = 0, double cy = 0, int n = 64) {
  SimplePolygon c;
  for (int i = 0; i < n; ++i) c.push_back({cx + r * std::cos(2 * kPi * i / n), cy + r * std::sin(2 * kPi * i / n)});
  return c;
}

using Along = std::function<double(double, double)>;

// ---------------------------------------------------------------- asked often, answered fast
// Each of these gives the very same numbers, to the last bit, as the plain way it stands for.

/** An outline that is asked again and again how far a spot lies from it: glass::edgeDistance, looking only at the edges that
 *  can be the nearest one there. */
class Edge {
 public:
  Edge() = default;
  explicit Edge(const Polygons& of) {
    double lo[2] = {kInf, kInf}, hi[2] = {-kInf, -kInf};
    for (const SimplePolygon& r : of)
      for (size_t a = 0, b = r.size() - 1; a < r.size(); b = a++) {
        const vec2 p = r[b], q = r[a], e{q.x - p.x, q.y - p.y};
        // (one ring after the other from its first edge on: of two as near, the first counts)
        const uint32_t rank = uint32_t(all.size() + (a ? 0 : r.size()));
        all.push_back({p.x, p.y, q.x, q.y, e.x, e.y, e.x * e.x + e.y * e.y, rank});
        lo[0] = std::min(lo[0], q.x), lo[1] = std::min(lo[1], q.y), hi[0] = std::max(hi[0], q.x), hi[1] = std::max(hi[1], q.y);
      }
    if (all.size() < 12 || !std::isfinite(hi[0] - lo[0]) || !std::isfinite(hi[1] - lo[1])) return;
    size = (std::max({hi[0] - lo[0], hi[1] - lo[1], 0.1}) + 2 * kAround) / kSide;
    x0 = lo[0] - kAround, y0 = lo[1] - kAround;
    // Coarse first, then each piece of that finer.
    std::vector<uint32_t> every(all.size()), some, few;
    std::iota(every.begin(), every.end(), 0u);
    std::vector<double> d;
    std::vector<uint32_t> found;
    std::array<std::array<uint32_t, 2>, kSide * kSide> at;
    for (int j = 0; j < kSide; j += kPart)
      for (int i = 0; i < kSide; i += kPart) {
        around(every, i, j, kPart, d, some);
        for (int q = 0; q < kPart; ++q)
          for (int p = 0; p < kPart; ++p) {
            around(some, i + p, j + q, 1, d, few);
            at[size_t(j + q) * kSide + i + p] = {uint32_t(found.size()), uint32_t(few.size())};
            found.insert(found.end(), few.begin(), few.end());
          }
      }
    near.reserve(found.size()), nearAt.reserve(at.size() + 1);
    for (const auto& a : at) nearAt.push_back(uint32_t(near.size())), near.insert(near.end(), found.begin() + a[0], found.begin() + a[0] + a[1]);
    nearAt.push_back(uint32_t(near.size()));
    for (int j = 0; j < kSide; ++j) {
      crossAt.push_back(uint32_t(cross.size()));
      for (uint32_t k = 0; k < all.size(); ++k)
        if (std::min(all[k].py, all[k].qy) < y0 + (j + 1) * size + 1e-6 && std::max(all[k].py, all[k].qy) > y0 + j * size - 1e-6) cross.push_back(k);
    }
    crossAt.push_back(uint32_t(cross.size()));
  }
  /** Below 0 inside. at: the nearest spot on it. */
  double operator()(double x, double y, vec2* at = nullptr) const {
    const int i = near.empty() ? -1 : int(std::floor((x - x0) / size)), j = near.empty() ? -1 : int(std::floor((y - y0) / size));
    bool in = false;
    Best b;
    const auto side = [&](const Line& l) {
      if ((l.qy > y) != (l.py > y) && x < (l.px - l.qx) * (y - l.qy) / (l.py - l.qy) + l.qx) in = !in;
    };
    if (i >= 0 && j >= 0 && i < kSide && j < kSide) {
      const size_t c = size_t(j) * kSide + i;
      for (uint32_t k = nearAt[c]; k < nearAt[c + 1]; ++k) b.look(all[near[k]], x, y);
      for (uint32_t k = crossAt[size_t(j)]; k < crossAt[size_t(j) + 1]; ++k) side(all[cross[k]]);
    } else {
      for (const Line& l : all) b.look(l, x, y), side(l);
    }
    if (at) *at = b.at;
    return in ? -b.d : b.d;
  }

 private:
  static constexpr int kSide = 32, kPart = 4;
  static constexpr double kAround = 3.3;
  struct Line {
    double px, py, qx, qy, ex, ey, l2;
    uint32_t rank;
  };
  struct Best {
    double d = kInf, most = kInf;
    uint32_t rank = 0;
    vec2 at{0, 0};
    void look(const Line& l, double x, double y) {
      const double t = l.l2 > 0 ? std::clamp(((x - l.px) * l.ex + (y - l.py) * l.ey) / l.l2, 0.0, 1.0) : 0;
      const double cx = l.px + t * l.ex, cy = l.py + t * l.ey, dx = x - cx, dy = y - cy, d2 = dx * dx + dy * dy;
      if (d2 > most) return;
      const double now = std::hypot(dx, dy);
      if (now < d || (now == d && l.rank < rank)) d = now, rank = l.rank, at = {cx, cy}, most = d2 * (1 + 1e-12) + 1e-300;
    }
  };
  // Which of them can be the nearest to any spot in a square.
  void around(const std::vector<uint32_t>& of, int i, int j, int wide, std::vector<double>& d, std::vector<uint32_t>& o) const {
    const double half = wide * size / 2, x = x0 + i * size + half, y = y0 + j * size + half;
    double least = kInf;
    d.resize(of.size()), o.clear();
    for (size_t k = 0; k < of.size(); ++k) {
      const Line& l = all[of[k]];
      const double t = l.l2 > 0 ? std::clamp(((x - l.px) * l.ex + (y - l.py) * l.ey) / l.l2, 0.0, 1.0) : 0, dx = x - l.px - t * l.ex, dy = y - l.py - t * l.ey;
      d[k] = dx * dx + dy * dy, least = std::min(least, d[k]);
    }
    const double most = std::sqrt(least) + 2 * std::sqrt(2.0) * half * 1.0001 + 1e-6;
    for (size_t k = 0; k < of.size(); ++k)
      if (d[k] <= most * most) o.push_back(of[k]);
  }
  std::vector<Line> all;
  double x0 = 0, y0 = 0, size = 1;
  std::vector<uint32_t> near, nearAt, cross, crossAt;
};

/** The body's triangles near a place, sorted by where they lie as one looks along one way: a ray that way only meets what lies
 *  in its own bin. Its hits are those of RayCaster::firstHit. */
class Lines {
 public:
  /** lo, hi: how far across the way it goes, along u and v, from the middle of the world. */
  Lines(const Mesh& mesh, const RayCaster& cast, const V3& way, const V3& u, const V3& v, const std::array<double, 2>& lo, const std::array<double, 2>& hi) : m(&mesh), slow(&cast), w(way), u_(u), v_(v), low(lo) {
    size = std::max(0.25, std::sqrt((hi[0] - lo[0]) * (hi[1] - lo[1]) / 2e4));
    nx = int((hi[0] - lo[0]) / size) + 1, ny = int((hi[1] - lo[1]) / size) + 1;
    const double wide = nx * size, tall = ny * size;
    const size_t V = mesh.vertexCount(), F = mesh.faceCount();
    std::vector<std::array<float, 3>> at(V);
    std::vector<uint8_t> past(V);
    for (size_t i = 0; i < V; ++i) {
      const float* p = &mesh.pos[i * 3];
      const double x = p[0] * u[0] + p[1] * u[1] + p[2] * u[2] - lo[0], y = p[0] * v[0] + p[1] * v[1] + p[2] * v[2] - lo[1];
      at[i] = {float(x), float(y), float(p[0] * w[0] + p[1] * w[1] + p[2] * w[2])};
      past[i] = uint8_t((x < -kSlack) | (x > wide + kSlack) << 1 | (y < -kSlack) << 2 | (y > tall + kSlack) << 3);
    }
    std::vector<std::array<int, 4>> span;
    std::vector<uint32_t> count(size_t(nx) * ny + 1, 0);
    for (size_t f = 0; f < F; ++f) {
      const uint32_t a = mesh.idx[f * 3], b = mesh.idx[f * 3 + 1], c = mesh.idx[f * 3 + 2];
      if (past[a] & past[b] & past[c]) continue;
      Tri t;
      t.face = int(f), t.a = at[a], t.b = at[b], t.c = at[c];
      const auto bin = [&](float z, double by, int n) { return std::clamp(int(std::floor((z + by) / size)), 0, n - 1); };
      const std::array<int, 4> s{bin(std::min({t.a[0], t.b[0], t.c[0]}), -2 * kSlack, nx), bin(std::max({t.a[0], t.b[0], t.c[0]}), 2 * kSlack, nx), bin(std::min({t.a[1], t.b[1], t.c[1]}), -2 * kSlack, ny), bin(std::max({t.a[1], t.b[1], t.c[1]}), 2 * kSlack, ny)};
      tris.push_back(t), span.push_back(s);
      for (int j = s[2]; j <= s[3]; ++j)
        for (int i = s[0]; i <= s[1]; ++i) ++count[size_t(j) * nx + i + 1];
    }
    for (size_t k = 1; k < count.size(); ++k) count[k] += count[k - 1];
    from = count, bins.resize(count.back());
    for (uint32_t k = 0; k < tris.size(); ++k)
      for (int j = span[k][2]; j <= span[k][3]; ++j)
        for (int i = span[k][0]; i <= span[k][1]; ++i) bins[count[size_t(j) * nx + i]++] = k;
  }

  /** A spot, and a way, as these triangles lie: across the way, and along it. */
  V3 flat(const V3& p) const { return {dot(p, u_) - low[0], dot(p, v_) - low[1], dot(p, w)}; }
  V3 turned(const V3& d) const { return {dot(d, u_), dot(d, v_), dot(d, w)}; }
  template <typename F>
  void each(const F& f) const {
    for (const Tri& t : tris) f(t.a, t.b, t.c);
  }

  /** One line along the way: what it can meet, in order. */
  class Ray {
   public:
    /** p: any spot on it. */
    Ray(const Lines& l, const V3& p) : on(l) {
      const double x = dot(p, l.u_) - l.low[0], y = dot(p, l.v_) - l.low[1];
      if (!(x >= 0 && y >= 0 && x < l.nx * l.size && y < l.ny * l.size)) return;
      const size_t bin = size_t(std::min(l.ny - 1, int(y / l.size))) * l.nx + std::min(l.nx - 1, int(x / l.size));
      for (uint32_t k = l.from[bin]; k < l.from[bin + 1]; ++k) {
        const Tri& t = l.tris[l.bins[k]];
        const double ax = t.a[0] - x, ay = t.a[1] - y, bx = t.b[0] - x, by = t.b[1] - y, cx = t.c[0] - x, cy = t.c[1] - y;
        const double c = ax * by - ay * bx, a = bx * cy - by * cx, b = cx * ay - cy * ax, all = a + b + c;
        const double lc = std::fabs(ax - bx) + std::fabs(ay - by), la = std::fabs(bx - cx) + std::fabs(by - cy), lb = std::fabs(cx - ax) + std::fabs(cy - ay), longest = std::max({la, lb, lc});
        const auto zs = std::minmax({t.a[2], t.b[2], t.c[2]});
        Meet h{t.face, zs.first - 1e-3, zs.second + 1e-3};
        if (std::fabs(all) * 50 > (zs.second - zs.first + 1e-3) * longest && std::fabs(all) > 1e-3 * longest * longest) {
          // (clearly beside it)
          const double s = all > 0 ? 1 : -1;
          if (a * s < -kSlack * la || b * s < -kSlack * lb || c * s < -kSlack * lc) continue;
          const double z = (a * t.a[2] + b * t.b[2] + c * t.c[2]) / all;
          h.lo = std::max(h.lo, z - 0.02), h.hi = std::min(h.hi, z + 0.02);
        }
        if (n == kMost) return;
        int i = n++;
        for (; i > 0 && meets[size_t(i) - 1].lo > h.lo; --i) meets[size_t(i)] = meets[size_t(i) - 1];
        meets[size_t(i)] = h;
      }
      good = true;
    }
    RayCaster::Hit first(const V3& o) const {
      if (!good) return on.slow->firstHit(o, on.w);
      const double at = dot(o, on.w);
      RayCaster::Hit best;
      bool even = false;
      for (int i = 0; i < n; ++i) {
        const Meet& h = meets[size_t(i)];
        if (h.hi < at) continue;
        if (h.lo > at + best.t) break;
        const double t = on.triangle(h.face, o);
        if (t < best.t) best.t = t, best.face = h.face, even = false;
        else if (t == best.t && best.face >= 0) even = true;
      }
      return even ? on.slow->firstHit(o, on.w) : best;
    }

   private:
    static constexpr int kMost = 96;
    struct Meet {
      int face;
      double lo, hi;  // where along the way it can be met
    };
    const Lines& on;
    std::array<Meet, kMost> meets;
    int n = 0;
    bool good = false;
  };

 private:
  static constexpr double kSlack = 1e-4;  // mm: what is this near an edge is looked at exactly
  struct Tri {
    int face;
    std::array<float, 3> a, b, c;  // across the way, and along it
  };
  const Mesh* m;
  const RayCaster* slow;
  V3 w, u_, v_;
  std::array<double, 2> low;
  double size = 1;
  int nx = 0, ny = 0;
  std::vector<Tri> tris;
  std::vector<uint32_t> from, bins;

  // The distance to one triangle, worked out just as RayCaster does.
  double triangle(int f, const V3& o) const {
    const auto from_ = [&](int k) {
      const float* p = &m->pos[size_t(m->idx[size_t(f) * 3 + k]) * 3];
      return V3{p[0] - o[0], p[1] - o[1], p[2] - o[2]};
    };
    const V3 a = from_(0), b = from_(1), c = from_(2);
    const double x = std::fabs(w[0]), y = std::fabs(w[1]), z = std::fabs(w[2]);
    const int kz = x >= y && x >= z ? 0 : y >= z ? 1 : 2;
    int kx = (kz + 1) % 3, ky = (kz + 2) % 3;
    if (!(w[size_t(kz)] >= 0)) std::swap(kx, ky);
    const double dkx = w[size_t(kx)], dky = w[size_t(ky)], dkz = w[size_t(kz)];
    if (dkz == 0) return kInf;
    const double sx = dkx / dkz, sy = dky / dkz, sz = 1 / dkz, akz = a[size_t(kz)], bkz = b[size_t(kz)], ckz = c[size_t(kz)];
    const double ax = a[size_t(kx)] - sx * akz, ay = a[size_t(ky)] - sy * akz, bx = b[size_t(kx)] - sx * bkz, by = b[size_t(ky)] - sy * bkz, cx = c[size_t(kx)] - sx * ckz, cy = c[size_t(ky)] - sy * ckz;
    const double u = cx * by - cy * bx, v = ax * cy - ay * cx, q = bx * ay - by * ax;
    if ((u < 0 || v < 0 || q < 0) && (u > 0 || v > 0 || q > 0)) return kInf;
    const double det = u + v + q;
    if (det == 0) return kInf;
    const double scaled = sz * (u * akz + v * bkz + q * ckz);
    if (det > 0 ? scaled < 0 : scaled > 0) return kInf;
    const double t = scaled / det;
    const double ex = o[0] - (o[0] + w[0] * t), ey = o[1] - (o[1] + w[1] * t), ez = o[2] - (o[2] + w[2] * t);
    return std::sqrt(ex * ex + ey * ey + ez * ez);
  }
};

/** Is the way out of a small room barred? The triangles close by, in little boxes: most rays end on one of those, and only the
 *  others are asked of the whole body. The answer is that of RayCaster::anyHit. */
class Shade {
 public:
  /** The room between two depths of a frame's grid. */
  Shade(std::shared_ptr<const Lines> of, const RayCaster& cast, const glass::Frame& fr, const glass::Grid& g, double from, double to) : by(std::move(of)), whole(&cast) {
    const Lines& lines = *by;
    std::array<double, 3> hi{-kInf, -kInf, -kInf};
    lo = {kInf, kInf, kInf};
    for (const double x : {g.x0, g.x(g.nx - 1)})
      for (const double y : {g.y0, g.y(g.ny - 1)})
        for (const double z : {from, to}) {
          const V3 p = lines.flat(fr.at(x, y, z));
          for (size_t k = 0; k < 3; ++k) lo[k] = std::min(lo[k], p[k] - 0.2), hi[k] = std::max(hi[k], p[k] + 0.2);
        }
    for (size_t k = 0; k < 3; ++k) n[k] = std::clamp(int((hi[k] - lo[k]) / kSize) + 1, 1, 160);
    std::vector<std::array<int, 6>> span;
    std::vector<uint32_t> count(size_t(n[0]) * n[1] * n[2] + 1, 0);
    const auto each = [&](const std::array<int, 6>& s, const auto& f) {
      for (int k = s[4]; k <= s[5]; ++k)
        for (int j = s[2]; j <= s[3]; ++j)
          for (int i = s[0]; i <= s[1]; ++i) f((size_t(k) * n[1] + j) * n[0] + i);
    };
    lines.each([&](const std::array<float, 3>& a, const std::array<float, 3>& b, const std::array<float, 3>& c) {
      std::array<int, 6> s;
      for (size_t k = 0; k < 3; ++k) {
        const double p = std::min({a[k], b[k], c[k]}) - lo[k] - 1e-3, q = std::max({a[k], b[k], c[k]}) - lo[k] + 1e-3;
        if (q < 0 || p > n[k] * kSize) return;
        s[2 * k] = std::clamp(int(p / kSize), 0, n[k] - 1), s[2 * k + 1] = std::clamp(int(q / kSize), 0, n[k] - 1);
      }
      const V3 e{double(b[0]) - a[0], double(b[1]) - a[1], double(b[2]) - a[2]}, f{double(c[0]) - a[0], double(c[1]) - a[1], double(c[2]) - a[2]}, m = cross(e, f), h{e[0] - f[0], e[1] - f[1], e[2] - f[2]};
      const double twice = std::sqrt(dot(m, m)), high = twice / std::max(1e-9, std::sqrt(std::max({dot(e, e), dot(f, f), dot(h, h)})));
      if (high < 0.004) return;  // (a hairline: the whole body is asked)
      Tri t;
      for (size_t k = 0; k < 3; ++k) t.a[k] = a[k], t.e[k] = float(e[k]), t.f[k] = float(f[k]);
      t.edge = float(std::min(0.3, 2e-4 / high)), t.flat = float(0.05 * twice);
      tris.push_back(t), span.push_back(s);
      each(s, [&](size_t q) { ++count[q + 1]; });
    });
    for (size_t k = 1; k < count.size(); ++k) count[k] += count[k - 1];
    at = count, in.resize(count.back());
    for (uint32_t k = 0; k < tris.size(); ++k) each(span[k], [&](size_t q) { in[count[q]++] = k; });
  }
  /** last: which triangle barred it a little further back, -1 for none. */
  bool barred(const V3& p, const V3& d, int& last) const {
    const V3 o = by->flat(p), w = by->turned(d);
    if (last >= 0 && meets(tris[size_t(last)], o, w)) return true;
    std::array<int, 3> c, step;
    std::array<double, 3> next, each;
    for (size_t k = 0; k < 3; ++k) {
      const double q = (o[k] - lo[k]) / kSize;
      if (!(q >= 0 && q < n[k])) return whole->anyHit(p, d);
      c[k] = int(q), step[k] = w[k] > 0 ? 1 : -1;
      each[k] = std::fabs(w[k]) > 1e-12 ? kSize / std::fabs(w[k]) : kInf;
      next[k] = std::fabs(w[k]) > 1e-12 ? (w[k] > 0 ? c[k] + 1 - q : q - c[k]) * each[k] : kInf;
    }
    for (;;) {
      const size_t q = (size_t(c[2]) * n[1] + c[1]) * n[0] + c[0];
      for (uint32_t k = at[q]; k < at[q + 1]; ++k)
        if (meets(tris[in[k]], o, w)) return last = int(in[k]), true;
      const size_t k = next[0] < next[1] ? (next[0] < next[2] ? 0 : 2) : next[1] < next[2] ? 1 : 2;
      c[k] += step[k], next[k] += each[k];
      if (c[k] < 0 || c[k] >= n[k]) return whole->anyHit(p, d);
    }
  }

 private:
  static constexpr double kSize = 0.25;
  struct Tri {
    std::array<float, 3> a, e, f;
    float edge;  // how far inside its edges a ray surely meets it
    float flat;  // (one that runs along its face)
  };
  // For sure, that is: not so near an edge that rounding could make it miss.
  static bool meets(const Tri& t, const V3& o, const V3& w) {
    const double ex = t.e[0], ey = t.e[1], ez = t.e[2], fx = t.f[0], fy = t.f[1], fz = t.f[2];
    const double px = w[1] * fz - w[2] * fy, py = w[2] * fx - w[0] * fz, pz = w[0] * fy - w[1] * fx;
    const double sx = o[0] - t.a[0], sy = o[1] - t.a[1], sz = o[2] - t.a[2];
    double det = ex * px + ey * py + ez * pz, u = sx * px + sy * py + sz * pz;
    const double way = det < 0 ? -1 : 1, edge = t.edge * (det *= way);
    if ((u *= way) < edge || u > det - edge || det < t.flat) return false;
    const double qx = sy * ez - sz * ey, qy = sz * ex - sx * ez, qz = sx * ey - sy * ex, v = way * (w[0] * qx + w[1] * qy + w[2] * qz);
    return v >= edge && u + v <= det - edge && way * (fx * qx + fy * qy + fz * qz) > 2e-3 * det;
  }
  std::shared_ptr<const Lines> by;
  const RayCaster* whole;
  std::array<double, 3> lo;
  std::array<int, 3> n;
  std::vector<Tri> tris;
  std::vector<uint32_t> at, in;
};

/** One bit for every spot of a grid, in layers. A spot past a side is asked for as `left` or `right` say. */
struct Bits {
  int nx = 0, ny = 0, layers = 0;
  size_t words = 0;
  std::vector<uint64_t> v;
  Bits() = default;
  Bits(int x, int y, int k, bool on) : nx(x), ny(y), layers(k), words(size_t(x + 63) / 64), v(words * size_t(y) * size_t(k), on ? ~uint64_t(0) : 0) {
    if (on && nx % 64)
      for (size_t i = words - 1; i < v.size(); i += words) v[i] = last();
  }
  uint64_t last() const { return nx % 64 ? (uint64_t(1) << (nx % 64)) - 1 : ~uint64_t(0); }
  uint64_t* row(int k, int j) { return &v[(size_t(k) * ny + j) * words]; }
  const uint64_t* row(int k, int j) const { return &v[(size_t(k) * ny + j) * words]; }
  bool at(int k, int i, int j) const { return row(k, j)[i >> 6] >> (i & 63) & 1; }
  void off(int k, int i, int j) { row(k, j)[i >> 6] &= ~(uint64_t(1) << (i & 63)); }
  static bool bit(const uint64_t* r, int i) { return r[i >> 6] >> (i & 63) & 1; }
  /** to[i] = from[i - by]. */
  void shifted(const uint64_t* from, uint64_t* to, int by, bool left, bool right) const {
    const int n = int(words), full = std::min(std::abs(by), nx);
    if (by >= 0) {
      const int w = full >> 6, b = full & 63;
      for (int q = n - 1; q >= 0; --q) {
        const uint64_t hi = q - w >= 0 ? from[q - w] : 0, lo = b && q - w - 1 >= 0 ? from[q - w - 1] >> (64 - b) : 0;
        to[q] = hi << b | lo;
      }
      if (left)
        for (int i = 0; i < full; ++i) to[i >> 6] |= uint64_t(1) << (i & 63);
      to[n - 1] &= last();
    } else {
      const int w = full >> 6, b = full & 63;
      for (int q = 0; q < n; ++q) {
        const uint64_t lo = q + w < n ? from[q + w] : 0, hi = b && q + w + 1 < n ? from[q + w + 1] << (64 - b) : 0;
        to[q] = lo >> b | hi;
      }
      if (right)
        for (int i = nx - full; i < nx; ++i) to[i >> 6] |= uint64_t(1) << (i & 63);
    }
  }
};

/** What an answer hangs on, as bytes. */
struct Key {
  std::string s;
  Key& operator<<(double v) { return s.append(reinterpret_cast<const char*>(&v), sizeof v), *this; }
  Key& operator<<(const V3& p) { return *this << p[0] << p[1] << p[2]; }
  Key& operator<<(const std::string& t) { return *this << double(t.size()), s += t, *this; }
  Key& operator<<(const char* t) { return *this << std::string(t); }
  Key& operator<<(const Polygons& c) {
    *this << double(c.size());
    for (const SimplePolygon& r : c) {
      *this << double(r.size());
      for (const vec2& q : r) *this << q.x << q.y;
    }
    return *this;
  }
};
/** What was worked out before and hangs only on what its key names. The oldest go when it is too much. */
class Memo {
 public:
  template <typename T, typename Make>
  std::shared_ptr<const T> of(const Key& key, size_t bytes, const Make& make) const {
    {
      const std::lock_guard<std::mutex> hold(gate);
      if (const auto it = places.find(key.s); it != places.end()) {
        items.splice(items.begin(), items, it->second);
        return std::static_pointer_cast<const T>(it->second->what);
      }
    }
    // (outside the lock: twice, now and then, and then the same)
    std::shared_ptr<const T> now = std::make_shared<const T>(make());
    const std::lock_guard<std::mutex> hold(gate);
    if (const auto it = places.find(key.s); it != places.end()) return std::static_pointer_cast<const T>(it->second->what);
    items.push_front({key.s, now, bytes + 2 * key.s.size() + 200}), places[key.s] = items.begin(), sum += items.front().bytes;
    while (sum > kMost && items.size() > 1) sum -= items.back().bytes, places.erase(items.back().key), items.pop_back();
    return now;
  }

 private:
  static constexpr size_t kMost = size_t(300) << 20;
  struct Item {
    std::string key;
    std::shared_ptr<const void> what;
    size_t bytes;
  };
  mutable std::mutex gate;
  mutable std::list<Item> items;
  mutable std::unordered_map<std::string, std::list<Item>::iterator> places;
  mutable size_t sum = 0;
};

// The body's solid stretches along a line, by the way its skins face (overlapping parts count as one).
struct Column {
  bool ok = false;               // the body is there
  double in = 0, out = 0;        // its wall
  double next = kInf;            // where the next thing begins behind it
  const char* what = "body";     // what that is: the body itself, the chassis or a wheel
};
// A wheel in its arch: nothing of the body is there, and yet it is not free.
struct Wheel {
  double x, z, r;      // its middle and the arch round it
  double from, to;     // from the middle of the car, on both sides
};
/** What is asked again and again of the same model: its rays, its wheel arches, and what was found at its lamps. Kept from
 *  one call to the next. */
struct Model {
  Mesh mesh;
  std::optional<RayCaster> cast;
  json arches;
  Memo known;
  static std::shared_ptr<const Model> of(const Mesh& m) {
    static std::shared_ptr<const Model> last;  // (the engine answers one request at a time)
    if (last && last->mesh.pos == m.pos && last->mesh.idx == m.idx) return last;
    last.reset();
    auto now = std::make_shared<Model>();
    now->mesh = m;
    tbb::parallel_invoke([&] { now->cast.emplace(now->mesh.pos, now->mesh.idx); }, [&] { now->arches = findArchesNew(now->mesh, json::object()).value.value("arches", json::array()); });
    return last = now;
  }
};
class Body {
 public:
  Body(const Mesh& m, const Mesh* around, double wheelWide) : model(Model::of(m)), mesh(model->mesh), cast(*model->cast), known(model->known) {
    if (around && !around->idx.empty()) {
      Key k;
      k << "chassis" << std::string(reinterpret_cast<const char*>(around->pos.data()), around->pos.size() * 4) << std::string(reinterpret_cast<const char*>(around->idx.data()), around->idx.size() * 4);
      beside = known.of<Chassis>(k, k.s.size() * 3, [&] { return Chassis(*around); });
      others_ << double(beside->no);
    }
    others_ << wheelWide;
    const Bounds b = boundsOf(m.pos);
    bottom = b.min[2];
    const double wide = wheelWide > 0 ? wheelWide : 0.18 * b.size[1];
    for (const json& a : model->arches) {
      const double w = a.value("width", 0.0), top = a.value("top", 0.0), half = a.value("halfWidth", 0.0);
      if (w > 1) wheels.push_back({a.value("x", 0.0), top - w / 2, w / 2, half - wide, half + 1});
    }
  }

 private:
  std::shared_ptr<const Model> model;
  // The chassis, on the car.
  struct Chassis {
    std::shared_ptr<const Mesh> mesh;
    std::shared_ptr<const RayCaster> cast;
    uint64_t no;
    explicit Chassis(const Mesh& m) : mesh(std::make_shared<const Mesh>(m)), cast(std::make_shared<const RayCaster>(mesh->pos, mesh->idx)), no(number()) {}
  };
  Key others_;

 public:
  const Mesh& mesh;
  const RayCaster& cast;
  const Memo& known;
  double bottom = 0;  // its lowest spot
  /** A new number each time. */
  static uint64_t number() {
    static std::atomic<uint64_t> last{0};
    return ++last;
  }
  /** What of the chassis and the wheels an answer hangs on. */
  const std::string& withOthers() const { return others_.s; }
  using Runs = std::vector<std::pair<double, double>>;
  // Where the line along fr.w at (x, y) runs through the solid, from 40 mm before `at` to 60 mm past it.
  // by: the triangles sorted for that way, if there are.
  Runs runs(const glass::Frame& fr, double x, double y, double at, const Lines* by = nullptr) const {
    if (by) {
      const Lines::Ray ray(*by, fr.at(x, y, at));
      return runsOf(fr, x, y, at, [&](const V3& o) { return ray.first(o); });
    }
    return runsOf(fr, x, y, at, [&](const V3& o) { return cast.firstHit(o, fr.w); });
  }
  template <typename First>
  Runs runsOf(const glass::Frame& fr, double x, double y, double at, const First& first) const {
    Runs all;
    double t = at - 40, from = 0;
    int in = 0;
    for (int n = 0; n < 64; ++n) {
      const RayCaster::Hit h = first(fr.at(x, y, t));
      if (h.face < 0) break;
      t += h.t;
      const int turn = facing(mesh, h.face, fr.w) < 0 ? 1 : -1;
      if (turn > 0 && in++ == 0) from = t;
      if (turn < 0 && in > 0 && --in == 0) {
        // (two skins on each other are one)
        if (!all.empty() && from - all.back().second < 0.02) all.back().second = t;
        else all.push_back({from, t});
      }
      if (in == 0 && t > at + 60) break;
      t += 1e-4;
    }
    return all;
  }
  // The wall that is there about depth `at`, and the next part of the body behind it.
  // (Past the edge of a lamp the car may turn away from what `at` tells: the wall that begins closest to it, then.)
  static Column wallIn(const Runs& runs, double at, double groove = 1.2) {
    Column c;
    double near = groove;
    size_t k = runs.size();
    for (size_t i = 0; i < runs.size(); ++i) {
      const bool round = runs[i].first < at + 0.05 && runs[i].second > at + 0.05;
      const double off = round ? 0 : std::fabs(runs[i].first - at);
      if (off < near || (round && k == runs.size())) near = off, k = i;
    }
    if (k == runs.size()) return c;
    c.ok = true, c.in = runs[k].first, c.out = runs[k].second;
    if (k + 1 < runs.size()) c.next = runs[k + 1].first;
    return c;
  }
  // From p along d: how far it is to the chassis or a wheel.
  double others(const V3& p, const V3& d, const char** what = nullptr) const {
    double far = beside ? beside->cast->first(p, d) : kInf;
    if (what && std::isfinite(far)) *what = "chassis";
    for (const Wheel& w : wheels)
      if (const double t = reach(w, p, d); t < far) {
        far = t;
        if (what) *what = "wheel";
      }
    return far;
  }
  // The same with the chassis and the wheels: what an LED has to keep clear of.
  Column column(const glass::Frame& fr, double x, double y, double at, const Lines* by = nullptr) const {
    Column c = wallIn(runs(fr, x, y, at, by), at);
    if (!c.ok) return c;
    const char* what = "body";
    if (const double t = c.out + others(fr.at(x, y, c.out), fr.w, &what); t < c.next) c.next = t, c.what = what;
    return c;
  }

 private:
  std::shared_ptr<const Chassis> beside;
  std::vector<Wheel> wheels;
  // How far along d from p a wheel begins; 0 in it.
  static double reach(const Wheel& w, const V3& p, const V3& d) {
    double best = kInf;
    for (const double side : {-1.0, 1.0}) {
      double a = 0, b = kInf;
      const double y = p[1] * side, dy = d[1] * side;
      if (std::fabs(dy) < 1e-9) {
        if (y < w.from || y > w.to) continue;
      } else {
        const double s = (w.from - y) / dy, t = (w.to - y) / dy;
        a = std::max(a, std::min(s, t)), b = std::min(b, std::max(s, t));
      }
      const double px = p[0] - w.x, pz = p[2] - w.z, q = d[0] * d[0] + d[2] * d[2], h = px * d[0] + pz * d[2], c = px * px + pz * pz - w.r * w.r;
      if (q < 1e-9) {
        if (c > 0) continue;
      } else {
        const double k = h * h - q * c;
        if (k <= 0) continue;
        a = std::max(a, (-h - std::sqrt(k)) / q), b = std::min(b, (-h + std::sqrt(k)) / q);
      }
      if (b > a) best = std::min(best, a);
    }
    return best;
  }

 public:
  static double facing(const Mesh& m, int f, const V3& w) {
    const float *a = &m.pos[size_t(m.idx[size_t(f) * 3]) * 3], *b = &m.pos[size_t(m.idx[size_t(f) * 3 + 1]) * 3], *c = &m.pos[size_t(m.idx[size_t(f) * 3 + 2]) * 3];
    return dot(cross({double(b[0]) - a[0], double(b[1]) - a[1], double(b[2]) - a[2]}, {double(c[0]) - a[0], double(c[1]) - a[1], double(c[2]) - a[2]}), w);
  }
};

// The solid inside `area` from `front` to `back` along the frame's w, straight sided.
Manifold straight(const Polygons& area, const glass::Frame& fr, const Along& front, const Along& back, double step = 0.3) {
  if (area.empty()) return Manifold();
  Manifold m = Manifold::Extrude(area, 1.0).RefineToLength(step);
  m = m.WarpBatch([&](manifold::VecView<vec3> v) {
    // (the layers lie over each other: each spot is asked once)
    std::vector<size_t> order(v.size());
    std::iota(order.begin(), order.end(), size_t(0));
    std::sort(order.begin(), order.end(), [&](size_t i, size_t j) { return v[i].x != v[j].x ? v[i].x < v[j].x : v[i].y < v[j].y; });
    std::vector<size_t> starts;
    for (size_t k = 0; k < order.size(); ++k)
      if (!k || v[order[k]].x != v[order[k - 1]].x || v[order[k]].y != v[order[k - 1]].y) starts.push_back(k);
    starts.push_back(order.size());
    tbb::parallel_for(size_t(0), starts.size() - 1, [&](size_t s) {
      const vec3 q = v[order[starts[s]]];
      const double a = front(q.x, q.y), b = std::max(back(q.x, q.y), a + 0.02);
      for (size_t k = starts[s]; k < starts[s + 1]; ++k) v[order[k]].z = a + v[order[k]].z * (b - a);
    });
  });
  return glass::placed(m, fr);
}

// A depth for every spot of a lamp. (To be asked often; good for as long as the lamp's layers are there.)
struct Face {
  const glass::Grid* grid;
  const glass::Heights* v;
  double operator()(double x, double y) const { return glass::sample(*grid, *v, x, y); }
};

// A ring without its shortest edges: of two corners closer than `least` the one goes that the outline misses the least.
SimplePolygon evened(SimplePolygon r, double least) {
  const auto off = [&](size_t i) {
    const vec2 p = r[(i + r.size() - 1) % r.size()], q = r[i], n = r[(i + 1) % r.size()], e = n - p, d = q - p;
    const double l = std::hypot(e.x, e.y);
    return l > 0 ? std::fabs(e.x * d.y - e.y * d.x) / l : std::hypot(d.x, d.y);
  };
  for (bool again = true; again && r.size() > 3;) {
    again = false;
    SimplePolygon o;
    std::vector<uint8_t> gone(r.size(), 0);
    size_t left = r.size();
    for (size_t i = 0; i < r.size() && left > 3; ++i) {
      const size_t j = (i + 1) % r.size();
      if (gone[i] || gone[j] || std::hypot(r[j].x - r[i].x, r[j].y - r[i].y) >= least) continue;
      gone[off(i) < off(j) ? i : j] = 1, --left, again = true;
    }
    for (size_t i = 0; i < r.size(); ++i)
      if (!gone[i]) o.push_back(r[i]);
    r = std::move(o);
  }
  return r;
}
// A clear piece over one ring, from `front` to `back`: evenly laid triangles, closer together where a face bends, the same ones
// in front and at the back. None of its edges is so short that a file rounds its two ends to one spot.
Manifold pour(const CrossSection& area, const glass::Frame& fr, const Face& front, const Face& back, double step) {
  constexpr double kLeast = 0.03, kTrue = 0.008;  // mm: the shortest edge, and how far a triangle may lie off the face
  const Polygons one = glass::largest(area).ToPolygons();
  if (one.empty()) return Manifold();
  const SimplePolygon ring = glass::spaced(evened(one[0], kLeast), step);
  if (ring.size() < 3) return Manifold();
  const Edge in(Polygons{ring});
  std::vector<vec2> spots;
  // (the two faces need not be known at the same spots: one that lies on another is left out)
  std::map<std::pair<int64_t, int64_t>, std::vector<vec2>> bins;
  for (const Face* f : {&front, &back}) {
    int most = 1;
    while (most * 2 * f->grid->g <= 1.2 * step) most *= 2;
    for (const vec2& p : glass::detail(*f->grid, *f->v, [&](double x, double y) { return in(x, y) < -std::max(kLeast, 0.3 * f->grid->g); }, kTrue, most)) {
      const int64_t i = int64_t(std::floor(p.x / kLeast)), j = int64_t(std::floor(p.y / kLeast));
      bool near = false;
      for (int64_t q = i - 1; q <= i + 1 && !near; ++q)
        for (int64_t r = j - 1; r <= j + 1 && !near; ++r)
          if (const auto it = bins.find({q, r}); it != bins.end()) near = std::any_of(it->second.begin(), it->second.end(), [&](const vec2& o) { return std::hypot(o.x - p.x, o.y - p.y) < kLeast; });
      if (!near) spots.push_back(p), bins[{i, j}].push_back(p);
    }
  }
  const glass::Plan plan = glass::planOf(ring, {}, spots);
  std::vector<V3> a(plan.p.size()), b(plan.p.size());
  tbb::parallel_for(size_t(0), plan.p.size(), [&](size_t i) {
    const double x = plan.p[i].x, y = plan.p[i].y, z = front(x, y);
    a[i] = fr.at(x, y, z), b[i] = fr.at(x, y, std::max(back(x, y), z + 0.05));
  });
  return glass::skin(plan, b, a);  // (w runs into the car: seen from there the back is in front)
}

// The middle of the largest circle that goes in an outline, and its radius.
struct Round {
  vec2 mid{0, 0};
  double r = 0;
};
Round largestCircle(const Polygons& area) {
  double lo[2] = {kInf, kInf}, hi[2] = {-kInf, -kInf};
  for (const SimplePolygon& r : area)
    for (const vec2& q : r) lo[0] = std::min(lo[0], q.x), lo[1] = std::min(lo[1], q.y), hi[0] = std::max(hi[0], q.x), hi[1] = std::max(hi[1], q.y);
  const vec2 centre{(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2};
  Round best;
  best.mid = centre;
  const Edge edge(area);
  double reach = std::max(hi[0] - lo[0], hi[1] - lo[1]) / 2, score = -kInf;
  vec2 about = centre;
  for (int turn = 0; turn < 6; ++turn, reach /= 4) {
    const vec2 from = about;
    for (int a = -10; a <= 10; ++a)
      for (int b = -10; b <= 10; ++b) {
        const vec2 q{from.x + reach * a / 10, from.y + reach * b / 10};
        const double r = -edge(q.x, q.y);
        // (of circles as large, the one nearest the lamp's middle: a long lamp has many)
        const double s = r - 0.01 * std::hypot(q.x - centre.x, q.y - centre.y);
        if (s > score) score = s, about = q, best.mid = q, best.r = r;
      }
  }
  return best;
}

// The depths behind a lamp's outside, each made when it is first asked for. Many threads ask at once: one that is missing
// is worked out outside the lock (twice, now and then: it comes out the same) and what is there never moves again.
struct Layers {
  glass::Grid grid;
  std::vector<uint8_t> inside;
  double least = 0, most = 0;  // the outside, from there to there
  std::list<std::pair<V3, std::shared_ptr<const Lines>>> lines;  // by the way one looks
  std::optional<Shade> shade;
  std::mutex gate;
  std::map<std::pair<double, double>, glass::Heights> made;  // by the glass in front, and how deep
  const glass::Heights* find(const std::pair<double, double>& key) {
    const std::lock_guard<std::mutex> hold(gate);
    const auto it = made.find(key);
    return it == made.end() ? nullptr : &it->second;
  }
  const glass::Heights& put(const std::pair<double, double>& key, glass::Heights v) {
    const std::lock_guard<std::mutex> hold(gate);
    return made.emplace(key, std::move(v)).first->second;
  }
};

// The car's skin over a hole in it: a thin plate laid on the skin just beside the hole, so that it goes on over it with the
// bend it has there. rim: the hole's own edge.
Along skinOver(const Body& body, const glass::Surface& s, const std::vector<V3>& rim) {
  const SimplePolygon ring = glass::spaced(s.outline[0], 0.3);
  const size_t each = std::max<size_t>(1, ring.size() / 48);
  std::vector<std::array<double, 4>> at;  // where, how deep, and how loosely it is held there (its height more than its bend)
  for (size_t i = 0; i < ring.size(); i += each) {
    const vec2 p = ring[(i + ring.size() - 1) % ring.size()], q = ring[(i + 1) % ring.size()], e = q - p;
    const double l = std::max(1e-9, std::hypot(e.x, e.y));
    double own = 0, best = kInf;
    for (const V3& r : rim) {
      const vec2 f = s.fr.flat(r);
      if (const double d = std::hypot(f.x - ring[i].x, f.y - ring[i].y); d < best) best = d, own = s.fr.depth(r);
    }
    double was = 0;
    for (const double away : {0.3, 0.9, 1.6}) {
      const double x = ring[i].x + away * e.y / l, y = ring[i].y - away * e.x / l;
      double near = 0.6 + 0.8 * (away - was), found = kInf;
      for (const auto& r : body.runs(s.fr, x, y, own))
        if (std::fabs(r.first - own) < near) near = std::fabs(r.first - own), found = r.first;
      if (!std::isfinite(found)) break;
      at.push_back({(x - s.cx) / s.R, (y - s.cy) / s.R, found, was > 0 ? 0.15 : 0.05}), own = found, was = away;
    }
  }
  const auto bend = [](double d2) { return d2 > 1e-12 ? d2 * std::log(d2) : 0.0; };
  std::vector<double> w;
  // (what does not lie on a smooth skin, a bumper or a trim, is left out the second time)
  for (int turn = 0; turn < 3 && at.size() >= 8; ++turn) {
    const size_t n = at.size(), N = n + 3;
    std::vector<double> m(N * (N + 1), 0);
    const auto cell = [&](size_t r, size_t c) -> double& { return m[r * (N + 1) + c]; };
    for (size_t i = 0; i < n; ++i) {
      for (size_t j = 0; j < n; ++j) cell(i, j) = bend((at[i][0] - at[j][0]) * (at[i][0] - at[j][0]) + (at[i][1] - at[j][1]) * (at[i][1] - at[j][1]));
      cell(i, i) += at[i][3], cell(i, n) = cell(n, i) = 1, cell(i, n + 1) = cell(n + 1, i) = at[i][0], cell(i, n + 2) = cell(n + 2, i) = at[i][1], cell(i, N) = at[i][2];
    }
    for (size_t k = 0; k < N; ++k) {
      size_t top = k;
      for (size_t r = k + 1; r < N; ++r)
        if (std::fabs(cell(r, k)) > std::fabs(cell(top, k))) top = r;
      if (std::fabs(cell(top, k)) < 1e-12) return [s](double x, double y) { return s.depth(x, y); };
      if (top != k)
        for (size_t c = k; c <= N; ++c) std::swap(cell(k, c), cell(top, c));
      for (size_t r = k + 1; r < N; ++r) {
        const double f = cell(r, k) / cell(k, k);
        if (f != 0)
          for (size_t c = k; c <= N; ++c) cell(r, c) -= f * cell(k, c);
      }
    }
    w.assign(N, 0);
    for (size_t k = N; k-- > 0;) {
      double v = cell(k, N);
      for (size_t c = k + 1; c < N; ++c) v -= cell(k, c) * w[c];
      w[k] = v / cell(k, k);
    }
    std::vector<double> miss(n), order;
    for (size_t i = 0; i < n; ++i) {
      double v = w[n] + w[n + 1] * at[i][0] + w[n + 2] * at[i][1];
      for (size_t j = 0; j < n; ++j) v += w[j] * bend((at[i][0] - at[j][0]) * (at[i][0] - at[j][0]) + (at[i][1] - at[j][1]) * (at[i][1] - at[j][1]));
      miss[i] = std::fabs(v - at[i][2]);
    }
    order = miss;
    std::nth_element(order.begin(), order.begin() + n / 2, order.end());
    const double most = std::max(0.15, 4 * order[n / 2]);
    std::vector<std::array<double, 4>> good;
    for (size_t i = 0; i < n; ++i)
      if (miss[i] < most) good.push_back(at[i]);
    if (turn == 2 || good.size() == n || good.size() < 8) break;
    at = std::move(good);
  }
  if (at.size() < 8 || w.size() != at.size() + 3) return [s](double x, double y) { return s.depth(x, y); };
  return [at, w, bend, cx = s.cx, cy = s.cy, R = s.R](double x, double y) {
    const double a = (x - cx) / R, b = (y - cy) / R;
    double v = w[at.size()] + w[at.size() + 1] * a + w[at.size() + 2] * b;
    for (size_t j = 0; j < at.size(); ++j) v += w[j] * bend((a - at[j][0]) * (a - at[j][0]) + (b - at[j][1]) * (b - at[j][1]));
    return v;
  };
}

// One lamp on the body: its surface, its frame and what lies behind it.
struct Lamp {
  std::string id, name, make;
  bool front = true;       // at the nose
  bool byHand = false;     // an LED put on the car where there is no lamp
  bool hole = false;       // the model has a hole there, or a hollow
  std::shared_ptr<const Lamp> bed;  // the floor of such a hollow, as a lamp of its own; none when the hole goes through into the car
  bool solid = false;      // no hollow behind it
  bool off = false;        // not on the body
  bool truly = false;      // round, and made so
  double wall = 0;         // mm, the usual wall behind it
  glass::Surface s;
  CrossSection cs;         // its outline, flat
  Edge edge;               // the same, to ask how far a spot lies from it
  std::string mark;        // names it among all that was ever asked of this body
  Round round;             // the largest circle in it
  json lit;                // where its LED comes: {tip, dir}; null without one
  json notes = json::array();
  std::vector<Manifold> adds, subs;
  std::vector<Manifold> ways;  // what the lamps beside it have to keep clear of
  Manifold clear;          // its glass
  std::shared_ptr<const Mesh> pane;  // the same, as it is told
  Manifold pocket, seat;   // its pocket, and the same with the wall it needs to another one
  Manifold box, room;      // a light box, and the same with its walls
  Manifold bore, holder;   // the hole of its LED with its way in, and the same with what holds it
  int twin = -1;           // the lamp on the other side of the car, among those asked with it
  double see = 0;          // the share of the lamp one sees through

  const glass::Frame& fr() const { return s.fr; }
  /** Its outline is this from now on (it gave way to the lamp beside it). */
  void outlined(CrossSection to) {
    cs = std::move(to);
    const Polygons p = cs.ToPolygons();
    edge = Edge(p), round = largestCircle(p), mark = (Key() << mark << p).s;
  }
  /** Where anything lies that is no more than `by` beside its outline and `deep` behind its outside. */
  manifold::Box space(double by, double deep) const {
    manifold::Box b;
    const manifold::Rect r = cs.Bounds();
    for (const double x : {r.min.x - by - 0.1, r.max.x + by + 0.1})
      for (const double y : {r.min.y - by - 0.1, r.max.y + by + 0.1})
        for (const double t : {layers->least - 1.5, layers->most + deep + 1.5}) {
          const V3 p = s.fr.at(x, y, t);
          b.Union(vec3(p[0], p[1], p[2]));
        }
    return b;
  }
  /** The body's triangles about this lamp, for looking along w. */
  const Lines* lines(const Body& body, const V3& w) const {
    const std::lock_guard<std::mutex> hold(layers->gate);
    for (const auto& l : layers->lines)
      if (l.first == w) return l.second.get();
    // As wide as the lamp and what goes round it, by the corners of its box, as deep as anything goes behind it.
    const V3 axis = std::fabs(w[1]) < 0.9 ? V3{0, 1, 0} : V3{1, 0, 0}, u = unit(cross(axis, w)), v = cross(w, u);
    std::array<double, 2> lo{kInf, kInf}, hi{-kInf, -kInf};
    const glass::Grid& g = layers->grid;
    const double back = std::fabs(dot(w, s.fr.w)) > 0.99999 ? 0 : 4;
    for (const double x : {g.x0, g.x(g.nx - 1)})
      for (const double y : {g.y0, g.y(g.ny - 1)})
        for (const double z : {layers->least - 0.1, layers->most + back}) {
          const V3 p = s.fr.at(x, y, z);
          lo[0] = std::min(lo[0], dot(p, u)), lo[1] = std::min(lo[1], dot(p, v)), hi[0] = std::max(hi[0], dot(p, u)), hi[1] = std::max(hi[1], dot(p, v));
        }
    for (int k = 0; k < 2; ++k) lo[size_t(k)] -= back > 0 ? 2.5 : 1, hi[size_t(k)] += back > 0 ? 2.5 : 1;
    // (made here and now, on this one thread: the others wait for it)
    layers->lines.emplace_back(w, std::make_shared<const Lines>(body.mesh, body.cast, w, u, v, lo, hi));
    return layers->lines.back().second.get();
  }
  /** The body's triangles about this lamp, for light that comes in from the front. */
  const Shade& shade(const Body& body) const {
    lines(body, s.fr.w);
    const std::lock_guard<std::mutex> hold(layers->gate);
    if (!layers->shade)
      for (const auto& l : layers->lines)
        if (l.first == s.fr.w) layers->shade.emplace(l.second, body.cast, s.fr, layers->grid, layers->least - 2.5, layers->most + 7);
    return *layers->shade;
  }
  /** At least `off` mm behind the outside, measured square to it: as low as a ball of that radius lies over it, with its
   *  folds rounded so that a floor there is smooth. Behind a glass it is measured from the back of the glass. */
  Face behind(double off) const { return {&layers->grid, &layer(off)}; }
  /** The glass between its front and `back` over `area`: how thick it is square to its faces (the usual), and where it is thinnest. */
  struct Thick {
    double usual = 0, least = 0;
    V3 at{0, 0, 0};
  };
  Thick thickness(const Polygons& area, const Along& back) const {
    struct Cell {
      double x, y, f, b;
    };
    std::vector<Cell> all;
    double lo[2] = {kInf, kInf}, hi[2] = {-kInf, -kInf};
    for (const SimplePolygon& r : area)
      for (const vec2& q : r) lo[0] = std::min(lo[0], q.x), lo[1] = std::min(lo[1], q.y), hi[0] = std::max(hi[0], q.x), hi[1] = std::max(hi[1], q.y);
    const double g = std::max(0.06, std::sqrt((hi[0] - lo[0]) * (hi[1] - lo[1]) / 2e4));
    const Face front = behind(0);
    const Edge in(area);
    const auto put = [&](double x, double y) { all.push_back({x, y, front(x, y), back(x, y)}); };
    for (double x = lo[0]; x < hi[0]; x += g)
      for (double y = lo[1]; y < hi[1]; y += g)
        if (in(x, y) < 0) put(x, y);
    for (const vec2& q : glass::spaced(area[0], 0.15)) put(q.x, q.y);
    // (by x, as the first of the thinnest is told)
    std::sort(all.begin(), all.end(), [](const Cell& p, const Cell& q) { return p.x < q.x; });
    // Sorted into bins; from each spot outwards, no further than what was found.
    const double wide = std::max(3 * g, 0.2);
    const int nx = int((hi[0] - lo[0]) / wide) + 1, ny = int((hi[1] - lo[1]) / wide) + 1;
    const auto binX = [&](double x) { return std::clamp(int((x - lo[0]) / wide), 0, nx - 1); };
    const auto binY = [&](double y) { return std::clamp(int((y - lo[1]) / wide), 0, ny - 1); };
    std::vector<std::vector<Cell>> bins(size_t(nx) * ny);
    std::vector<double> shallow(bins.size(), kInf);
    for (const Cell& q : all) {
      const size_t b = size_t(binY(q.y)) * nx + binX(q.x);
      bins[b].push_back(q), shallow[b] = std::min(shallow[b], q.b);
    }
    std::vector<double> t(all.size());
    tbb::parallel_for(size_t(0), all.size(), [&](size_t i) {
      const Cell& p = all[i];
      double d = p.b - p.f, d2 = d > 0 ? d * d * (1 + 1e-12) : 0;
      const int bi = binX(p.x), bj = binY(p.y), far = std::max({bi, nx - 1 - bi, bj, ny - 1 - bj});
      for (int ring = 0; ring <= far && (ring - 1) * wide < d; ++ring)
        for (int j = std::max(0, bj - ring); j <= std::min(ny - 1, bj + ring); ++j)
          for (int k = bi - ring; k <= bi + ring; k += std::abs(j - bj) == ring || !ring ? 1 : 2 * ring) {
            if (k < 0 || k >= nx) continue;
            const size_t b = size_t(j) * nx + k;
            if (shallow[b] - p.f >= d) continue;
            for (const Cell& q : bins[b]) {
              const double x = q.x - p.x, y = q.y - p.y, z = q.b - p.f;
              if (x * x + y * y + z * z < d2 && std::fabs(x) < d && std::fabs(y) < d)
                if (const double now = std::hypot(x, y, z); now < d) d = now, d2 = d * d * (1 + 1e-12);
            }
          }
      t[i] = d;
    });
    Thick o;
    if (t.empty()) return o;
    const size_t k = size_t(std::min_element(t.begin(), t.end()) - t.begin());
    o.least = t[k], o.at = s.fr.at(all[k].x, all[k].y, (all[k].f + all[k].b) / 2);
    std::nth_element(t.begin(), t.begin() + t.size() / 2, t.end());
    o.usual = t[t.size() / 2];
    return o;
  }
  Thick thick;

  /** rim: its edge on the body. */
  void prepare(const Body& body, const std::vector<V3>& rim) {
    layers = std::make_shared<Layers>();
    glass::Grid& grid = layers->grid;
    std::vector<uint8_t>& inside = layers->inside;
    double lo[2] = {kInf, kInf}, hi[2] = {-kInf, -kInf};
    for (const SimplePolygon& r : s.outline)
      for (const vec2& q : r) lo[0] = std::min(lo[0], q.x), lo[1] = std::min(lo[1], q.y), hi[0] = std::max(hi[0], q.x), hi[1] = std::max(hi[1], q.y);
    grid.g = std::max(0.1, std::sqrt((hi[0] - lo[0] + 6) * (hi[1] - lo[1] + 6) / 4e4));
    grid.x0 = lo[0] - 3, grid.y0 = lo[1] - 3, grid.nx = int((hi[0] - lo[0] + 6) / grid.g) + 2, grid.ny = int((hi[1] - lo[1] + 6) / grid.g) + 2;
    glass::Heights top(grid.size());
    inside.assign(grid.size(), 0);
    const Lines* by = nullptr;
    const auto map = [&](const Edge& in, bool none, const Along& depth) { lay(grid, top, in, none, depth); };
    const Edge outline(s.outline);
    map(outline, s.outline.empty(), hole ? skinOver(body, s, rim) : Along([&](double x, double y) { return s.depth(x, y); }));
    for (size_t c = 0; c < grid.size(); ++c) inside[c] = outline(grid.x(int(c % grid.nx)), grid.y(int(c / grid.nx))) <= 0;
    const auto [least, most] = std::minmax_element(top.begin(), top.end());
    layers->least = *least, layers->most = *most, by = lines(body, s.fr.w);
    // A lamp with facets or steps is not smooth: where the smooth surface misses the car's own by too much, that is
    // followed itself. (Not close to its edge: there may be a groove.)
    const CrossSection well = CrossSection(s.outline).Offset(-0.2, JoinType::Round);
    if (!hole && well.Area() > 0.3) {
      const Edge in(glass::oneRing(well).ToPolygons());
      glass::Heights own(grid.size(), glass::kFar);
      tbb::parallel_for(size_t(0), grid.size(), [&](size_t c) {
        const double x = grid.x(int(c % grid.nx)), y = grid.y(int(c / grid.nx));
        if (!inside[c] || in(x, y) > 0.15) return;
        double near = 1;
        for (const auto& [from, to] : body.runs(s.fr, x, y, top[c], by))
          if (std::fabs(from - top[c]) < near) near = std::fabs(from - top[c]), own[c] = float(from);
      });
      std::vector<double> off;
      for (size_t c = 0; c < own.size(); ++c)
        if (inside[c] && glass::there(own[c])) off.push_back(std::fabs(own[c] - top[c]));
      if (off.size() > 20) {
        std::nth_element(off.begin(), off.begin() + off.size() * 9 / 10, off.end());
        if (off[off.size() * 9 / 10] > 0.08) {
          for (size_t c = 0; c < own.size(); ++c)
            if (!glass::there(own[c])) own[c] = top[c];
          const glass::Grid g = grid;
          map(in, false, [&](double x, double y) { return glass::sample(g, own, x, y); });
          glass::soften(grid, top, 0.12);
        }
      }
    }
    layers->put({0, 0}, std::move(top));
  }
  /** A hollow in the model that is closed behind: its floor becomes a lamp of its own (`bed`), for an LED that shines in
   *  through it. One that lets out anywhere but at the front is a hole into the car, and has none. */
  void findBed(const Body& body) {
    constexpr double kDeep = 12;  // mm: further back than this there is no floor
    const glass::Grid& g = layers->grid;
    const Face front = behind(0);
    const Lines* by = lines(body, s.fr.w);
    glass::Heights floor(g.size(), glass::kFar);
    tbb::parallel_for(size_t(0), g.size(), [&](size_t c) {
      if (!layers->inside[c]) return;
      const double d = front(g.x(int(c % g.nx)), g.y(int(c / g.nx)));
      const V3 p = s.fr.at(g.x(int(c % g.nx)), g.y(int(c / g.nx)), d - 1);
      if (const double t = Lines::Ray(*by, p).first(p).t; t < kDeep + 1) floor[c] = float(d - 1 + t);
    });
    size_t all = 0, open = 0;
    std::vector<size_t> deep;
    std::vector<float> under(g.size(), 0), sorted;
    for (size_t c = 0; c < g.size(); ++c) {
      if (!layers->inside[c]) continue;
      ++all, open += !glass::there(floor[c]);
      if (glass::there(floor[c])) under[c] = floor[c] - float(front(g.x(int(c % g.nx)), g.y(int(c / g.nx)))), sorted.push_back(under[c]);
    }
    if (sorted.empty()) return;
    std::nth_element(sorted.begin(), sorted.begin() + sorted.size() / 2, sorted.end());
    // (where its glass lies over it: that ends where the hollow runs out)
    const float shallow = std::clamp(sorted[sorted.size() / 2] / 2, 0.2f, 0.7f);
    for (size_t c = 0; c < g.size(); ++c)
      if (under[c] > shallow) deep.push_back(c);
    if (!all || open > 0.1 * all || deep.size() < 0.2 * all) return;
    // From just before the floor, all ways but out at the front: what gets out there gets into the car.
    std::atomic<int> asked{0}, out{0};
    const size_t each = std::max<size_t>(1, deep.size() / 60);
    const double beside = std::max(3.0, 0.6 * s.R);  // (it may run on a little under the skin round it)
    tbb::parallel_for(size_t(0), deep.size() / each, [&](size_t k) {
      const size_t c = deep[k * each];
      const double x = g.x(int(c % g.nx)), y = g.y(int(c / g.nx)), top = front(x, y), z = std::max(top + 0.15, floor[c] - 0.4);
      const V3 p = s.fr.at(x, y, z);
      for (int i = 0; i < 80; ++i) {
        const double h = 1 - 2 * (i + 0.5) / 80, r = std::sqrt(1 - h * h), a = i * 2.399963;
        const double dx = r * std::cos(a), dy = r * std::sin(a);  // (across; h: into the car)
        const V3 d{s.fr.u[0] * dx + s.fr.v[0] * dy + s.fr.w[0] * h, s.fr.u[1] * dx + s.fr.v[1] * dy + s.fr.w[1] * h, s.fr.u[2] * dx + s.fr.v[2] * dy + s.fr.w[2] * h};
        const double t = body.cast.first(p, d), end = std::min(t, 4 * s.R + kDeep);
        bool past = false;
        for (double q = 0; q < end && !past; q += 0.25) past = z + q * h < front(x + q * dx, y + q * dy) + 0.05;
        if (!past) ++asked, out += t > end || edge(x + end * dx, y + end * dy) > beside;
      }
    });
    if (asked < 100 || out > 0.02 * asked) return;
    glass::Heights miss(g.size(), 1);
    for (const size_t c : deep) miss[c] = -1;
    glass::soften(g, miss, 0.15);
    const CrossSection area = glass::largest(CrossSection(glass::contour(g, miss, 0)).Offset(-0.25, JoinType::Round).Offset(0.15, JoinType::Round) ^ cs);
    if (!(area.Area() > 0.5)) return;
    auto b = std::make_shared<Lamp>(*this);
    b->layers = std::make_shared<Layers>();
    b->layers->grid = g, b->hole = false, b->bed = nullptr, b->s.outline = area.ToPolygons();
    b->outlined(area);
    glass::Heights top(g.size());
    const glass::Grid at = g;
    // (steep walls stay as steep as they are; where nothing was met it goes on from beside)
    glass::Heights known = floor;
    for (size_t c = 0; c < known.size(); ++c)
      if (!glass::there(known[c])) known[c] = 0;
    b->lay(at, top, b->edge, false, [&](double x, double y) { return glass::sample(at, known, x, y); });
    glass::soften(at, top, 0.12);
    const auto [least, most] = std::minmax_element(top.begin(), top.end());
    b->layers->least = *least, b->layers->most = *most;
    b->layers->inside.resize(g.size());
    for (size_t c = 0; c < g.size(); ++c) b->layers->inside[c] = b->edge(g.x(int(c % g.nx)), g.y(int(c / g.nx))) <= 0;
    b->layers->put({0, 0}, std::move(top));
    b->measure(body);
    bed = b, wall = b->wall, solid = b->solid;
  }
  /** The usual wall behind it. */
  void measure(const Body& body) {
    const Face front = behind(0);
    const Lines* by = lines(body, s.fr.w);
    std::vector<double> walls;
    for (int i = -6; i <= 6; ++i)
      for (int j = -6; j <= 6; ++j) {
        const double x = round.mid.x + i / 6.0 * s.R, y = round.mid.y + j / 6.0 * s.R;
        if (edge(x, y) > 0) continue;
        const double d = front(x, y);
        const Column c = body.column(s.fr, x, y, d, by);
        if (c.ok) walls.push_back(c.out - d);
      }
    if (!walls.empty()) std::nth_element(walls.begin(), walls.begin() + walls.size() / 2, walls.end()), wall = walls[walls.size() / 2];
    solid = wall > kSolid;
  }
  double glassed = 0;  // how thick its glass is; 0 for none

 private:
  std::shared_ptr<Layers> layers;
  // A depth known inside an outline, all over a grid.
  static void lay(const glass::Grid& grid, glass::Heights& top, const Edge& in, bool none, const Along& depth) {
    const double back = none ? 0 : 0.3;
    tbb::parallel_for(0, grid.ny, [&](int j) {
      for (int i = 0; i < grid.nx; ++i) {
        // Past its edge the lamp runs straight on, never steeper than 30 degrees: nothing holds a curve there.
        const vec2 p{grid.x(i), grid.y(j)};
        vec2 q = p;
        if (in(p.x, p.y, &q) <= 0) q = p;
        const vec2 d = p - q;
        const double far = std::hypot(d.x, d.y), z = depth(q.x, q.y);
        top[grid.at(i, j)] = float(far > 0 ? z + std::clamp((z - depth(q.x - back * d.x / far, q.y - back * d.y / far)) / back, -0.58, 0.58) * far : z);
      }
    });
  }
  const glass::Heights& layer(double off) const {
    off = std::max(0.0, off);
    const bool past = glassed > 0 && off > glassed;
    const std::pair<double, double> key{past ? glassed : 0, off};
    if (const glass::Heights* v = layers->find(key)) return *v;
    const glass::Grid& grid = layers->grid;
    const std::vector<uint8_t>& inside = layers->inside;
    if (past) return layers->put(key, glass::rollOver(grid, layer(glassed), off - glassed));
    const glass::Heights least = glass::rollOver(grid, layer(0), off);
    constexpr double kFold = 0.6;
    glass::Heights v = glass::rollUnder(grid, glass::rollOver(grid, least, kFold), kFold);
    glass::soften(grid, v, 0.12);
    float miss = 0;
    for (size_t c = 0; c < v.size(); ++c)
      if (inside[c]) miss = std::max(miss, least[c] - v[c]);
    for (float& z : v) z += miss;
    return layers->put(key, std::move(v));
  }
};

Lamp shapeOf(const Body& body, const json& l, double midX);
/** One lamp as it is asked. Where it lies and what its outside is like hang on the body and its outline only: that is kept. */
Lamp lampOf(const Body& body, const json& l, double midX, const Sizes& z) {
  Key k;
  k << "lamp" << double(flagOf(l, "round", true));
  const auto spot = [&](const char* key) {
    if (l.is_object() && l.contains(key) && isSpot(l[key])) k << key << v3(l[key]);
    else k << "none";
  };
  const json ringed = listOf(l, "points");
  if (ringed.size() >= 3 && std::all_of(ringed.begin(), ringed.end(), isSpot)) {
    k << double(ringed.size()), spot("normal");
    for (const json& p : ringed) k << v3(p);
  } else {
    spot("normal"), spot("at"), k << Led(partOf(l, "led")).d;
  }
  Lamp a = *body.known.of<Lamp>(k, size_t(8) << 20, [&] {
    Lamp now = shapeOf(body, l, midX);
    now.mark = (Key() << double(Body::number())).s;
    if (now.bed) {
      auto bed = std::make_shared<Lamp>(*now.bed);
      bed->mark = (Key() << double(Body::number())).s, now.bed = bed;
    }
    return now;
  });
  a.id = textOf(l, "id", ""), a.name = textOf(l, "name", "Lamp"), a.make = textOf(l, "make", "leave");
  a.glassed = a.make == "glass" || a.make == "glassled" ? z.glass : 0;
  return a;
}
Lamp shapeOf(const Body& body, const json& l, double midX) {
  Lamp a;
  std::vector<V3> pts;
  const auto spot = [&](const char* key) { return l.is_object() && l.contains(key) && isSpot(l[key]); };
  const json ringed = listOf(l, "points");
  const bool outlined = ringed.size() >= 3 && std::all_of(ringed.begin(), ringed.end(), isSpot);
  if (!spot("normal") || (!outlined && !spot("at"))) {
    a.off = true;
    return a;
  }
  const V3 normal = v3(l["normal"]);
  if (outlined)
    for (const json& p : ringed) pts.push_back(v3(p));
  else {
    // An LED put where there is no lamp: a circle its size.
    a.byHand = true;
    const V3 at = v3(l["at"]);
    glass::Frame f = glass::frameOf({at}, normal);
    const double r = Led(partOf(l, "led")).d / 2 + 0.3;
    for (const vec2& q : ringOf(r, 0, 0, 32)) {
      const double t = body.cast.first(f.at(q.x, q.y, -3), f.w);
      pts.push_back(f.at(q.x, q.y, std::isfinite(t) && t < 6 ? t - 3 : 0));
    }
  }
  const glass::Frame fr = glass::frameOf(pts, normal);
  a.front = fr.o[0] < midX;
  SimplePolygon ring;
  for (const V3& p : pts) ring.push_back(fr.flat(p));
  a.cs = glass::oneRing(CrossSection(glass::ccw(ring)));
  if (!a.byHand && flagOf(l, "round", true) && a.cs.Area() > 0.2) {
    // A round lamp whose edge wavers a little becomes a circle (as large).
    const double area = a.cs.Area(), rr = std::sqrt(area / kPi);
    vec2 c{0, 0};
    double sum = 0;
    for (const SimplePolygon& q : a.cs.ToPolygons())
      for (size_t i = 0; i < q.size(); ++i) {
        const vec2 u = q[i], v = q[(i + 1) % q.size()];
        const double k = u.x * v.y - v.x * u.y;
        sum += k, c.x += (u.x + v.x) * k, c.y += (u.y + v.y) * k;
      }
    c.x /= 3 * sum, c.y /= 3 * sum;
    double worst = 0;
    for (const SimplePolygon& q : a.cs.ToPolygons())
      for (const vec2& u : q) worst = std::max(worst, std::fabs(std::hypot(u.x - c.x, u.y - c.y) - rr));
    if (worst < std::min(0.35, 0.09 * rr)) a.truly = true, a.cs = CrossSection(ringOf(rr, c.x, c.y));
  }
  if (!(a.cs.Area() > 0.2)) {
    a.off = true;
    return a;
  }
  a.s = glass::fitGlass(body.mesh, body.cast, fr, pts, a.cs.ToPolygons(), 0);
  a.hole = a.s.open > 0.3;
  a.prepare(body, pts);
  if (a.hole && a.s.onBody < 0.3) a.off = true;
  a.round = largestCircle(a.cs.ToPolygons()), a.edge = Edge(a.cs.ToPolygons());
  const Edge outline(a.s.outline);
  const Lines* by = a.lines(body, fr.w);
  std::vector<double> walls;
  for (int i = -6; i <= 6; ++i)
    for (int j = -6; j <= 6; ++j) {
      const double x = a.round.mid.x + i / 6.0 * a.s.R, y = a.round.mid.y + j / 6.0 * a.s.R;
      if (outline(x, y) > 0) continue;
      const Column c = body.column(fr, x, y, a.s.depth(x, y), by);
      if (c.ok) walls.push_back(c.out - a.s.depth(x, y));
    }
  if (!walls.empty()) std::nth_element(walls.begin(), walls.begin() + walls.size() / 2, walls.end()), a.wall = walls[walls.size() / 2];
  a.solid = a.wall > kSolid;
  if (a.hole && !a.off) a.findBed(body);
  return a;
}

// What lies behind a place on the body, on a grid along one frame: the wall, the next thing behind it, and how far
// something may be added there without ever being seen from outside or standing in the open.
class Behind {
 public:
  /** What is added: Wall keeps off the body's next part behind it. Box (a light box) joins on to that or goes through it.
   *  Holder does so too, and it has to be there, also where one can see it through a window or the grille from the side
   *  (`shows`). None of them ever lies on the outside of the car. */
  enum Kind { Wall, Box, Holder };
  /** within: the widest that is asked about; at: the outside; deepest: the furthest anything goes, past `at`. quick: to know
   *  what would come of it, nothing is cut by it. */
  Behind(const Body& body_, const Lines* by, const Shade& shade, const glass::Frame& frame, const Polygons& within, const Along& at, double deepest, Kind kind = Wall, bool quick = false) : fr(frame), cast(&body_.cast) {
    const Body* const body = &body_;
    const bool needed = kind == Holder;
    ground = body_.bottom - 2;
    double lo[2] = {kInf, kInf}, hi[2] = {-kInf, -kInf};
    for (const SimplePolygon& r : within)
      for (const vec2& q : r) lo[0] = std::min(lo[0], q.x), lo[1] = std::min(lo[1], q.y), hi[0] = std::max(hi[0], q.x), hi[1] = std::max(hi[1], q.y);
    const double wide = 2.5;
    const bool rough = kind != Wall || quick;  // (nothing of it is cut to a printed line's width)
    g.g = std::max(rough ? 0.18 : 0.12, std::sqrt((hi[0] - lo[0] + 2 * wide) * (hi[1] - lo[1] + 2 * wide) / 2e4));
    g.x0 = lo[0] - wide, g.y0 = lo[1] - wide, g.nx = int((hi[0] - lo[0] + 2 * wide) / g.g) + 2, g.ny = int((hi[1] - lo[1] + 2 * wide) / g.g) + 2;
    const size_t n = g.size();
    skin.resize(n), in.assign(n, glass::kFar), out.assign(n, -glass::kFar), next.assign(n, glass::kFar), limit.assign(n, -glass::kFar);
    std::vector<Body::Runs> runs(n);
    tbb::parallel_for(size_t(0), n, [&](size_t c) {
      const double x = g.x(int(c % g.nx)), y = g.y(int(c / g.nx)), d = at(x, y);
      skin[c] = float(d), runs[c] = body->runs(fr, x, y, d, by);
    });
    const Edge edge(within);
    // Light from outside, from every way within 70 degrees of straight ahead (30 for a holder), step by step into the air there: where it
    // gets to behind the wall (through a slot, a grille, past the edge of the car) nothing is added.
    float back = -glass::kFar;
    front = glass::kFar;
    for (const float d : skin) front = std::min(front, d - 2), back = std::max(back, float(d + deepest + 0.3));
    step = std::max(rough ? 0.3 : 0.15, (back - front) / 120.0);
    layers = int((back - front) / step) + 1;
    Bits open(g.nx, g.ny, layers, true);
    std::vector<float> first(n, glass::kFar);
    tbb::parallel_for(0, g.ny, [&](int j) {
      for (int i = 0; i < g.nx; ++i) {
        const size_t c = g.at(i, j);
        for (const auto& [a, b] : runs[c]) {
          if (b > front) first[c] = std::min(first[c], float(a));
          for (int k = std::max(0, int(std::ceil((a - front) / step))); k < layers && front + k * step < b; ++k) open.off(k, i, j);
        }
      }
    });
    // (a slit narrower than a printed line lets no light through: nothing gives way to it)
    clear = std::make_shared<const Bits>(roomy(open)), air = std::make_shared<const Bits>(std::move(open));
    const Bits& free_ = needed ? *clear : *air;
    const auto cone = [&](int rings, double angle) {
      std::vector<std::pair<double, double>> o{{0, 0}};
      for (int ring = 1; ring <= rings; ++ring)
        for (int i = 0; i < 8 * ring; ++i) {
          const double t = std::tan(angle * ring / rings * kPi / 180), a = 2 * kPi * (i + 0.5 * (ring % 2)) / (8 * ring);
          // (not from below: that way one looks from under the track, or into the open underside of the body)
          if ((fr.w[2] + t * std::cos(a) * fr.u[2] + t * std::sin(a) * fr.v[2]) / std::hypot(1.0, t) <= 0.3) o.push_back({t * std::cos(a), t * std::sin(a)});
        }
      return o;
    };
    const auto away = [&](const std::vector<std::pair<double, double>>& ways) {
      std::vector<V3> o;
      for (const auto& [x, y] : ways) o.push_back(unit({-fr.w[0] - x * fr.u[0] - y * fr.v[0], -fr.w[1] - x * fr.u[1] - y * fr.v[1], -fr.w[2] - x * fr.u[2] - y * fr.v[2]}));
      return o;
    };
    const std::vector<std::pair<double, double>> ways = cone(needed ? 3 : 5, needed ? 30 : 70);
    // (past the edge of the grid there is light only where that is ahead of the car's skin)
    Bits ahead(g.nx, g.ny, layers, false);
    tbb::parallel_for(1, layers, [&](int k) {
      for (int j = 0; j < g.ny; ++j)
        for (int i = 0; i < g.nx; i += !j || j == g.ny - 1 ? 1 : std::max(1, g.nx - 1))
          if (front + (k - 1) * step < first[g.at(i, j)]) ahead.row(k, j)[i >> 6] |= uint64_t(1) << (i & 63);
    });
    using Words = std::vector<uint64_t>;
    Bits all(g.nx, g.ny, layers, false);
    all.v = tbb::parallel_reduce(tbb::blocked_range<size_t>(0, ways.size(), 8), Words(), [&](const tbb::blocked_range<size_t>& r, Words sum) {
      if (sum.empty()) sum.assign(all.v.size(), 0);
      const size_t m = all.words, layer = m * size_t(g.ny);
      Words now(layer), was(layer);
      for (size_t w = r.begin(); w != r.end(); ++w) {
        int oi = 0, oj = 0;
        for (int k = 0; k < layers; ++k) {
          const int si = int(std::lround(ways[w].first * k * step / g.g)), sj = int(std::lround(ways[w].second * k * step / g.g));
          const int di = si - oi, dj = sj - oj;
          oi = si, oj = sj;
          for (int j = 0; j < g.ny; ++j) {
            uint64_t* to = &now[size_t(j) * m];
            const uint64_t* free = free_.row(k, j);
            if (k == 0) {
              std::copy(free, free + m, to);
            } else {
              const int pj = std::clamp(j - dj, 0, g.ny - 1);
              const uint64_t* edges = ahead.row(k, pj);
              all.shifted(pj == j - dj ? &was[size_t(pj) * m] : edges, to, di, Bits::bit(edges, 0), Bits::bit(edges, g.nx - 1));
              for (size_t q = 0; q < m; ++q) to[q] &= free[q];
            }
            uint64_t* mark = &sum[size_t(k) * layer + size_t(j) * m];
            for (size_t q = 0; q < m; ++q) mark[q] |= to[q];
          }
          std::swap(now, was);
        }
      }
      return sum;
    }, [](Words a, const Words& b) {
      if (a.empty()) return b;
      for (size_t i = 0; i < b.size(); ++i) a[i] |= b[i];
      return a;
    });
    if (all.v.empty()) all = Bits(g.nx, g.ny, layers, false);
    lit = std::make_shared<const Bits>(std::move(all));
    const auto bright = [&](int k, size_t c) { return lit->at(k, int(c % g.nx), int(c / g.nx)); };
    tbb::parallel_for(size_t(0), n, [&](size_t c) {
      Column w = Body::wallIn(runs[c], skin[c], 2);
      if (!w.ok) return;
      // Layers close behind each other are one wall; where light comes in between them, more goes behind the last only.
      for (const auto& [a, b] : runs[c]) {
        if (a <= w.out || a > w.out + kLayers) continue;
        bool open = false;
        for (int k = std::max(0, int(std::floor((w.out - front) / step))); k < layers && front + k * step < a; ++k) open = open || bright(k, c);
        if (open) w.in = a;
        w.out = b;
      }
      w.next = kInf;
      for (const auto& r : runs[c])
        if (r.first > w.out) {
          w.next = r.first;
          break;
        }
      in[c] = float(w.in), out[c] = float(w.out);
      if (std::isfinite(w.next)) next[c] = float(w.next);
      const double x = g.x(int(c % g.nx)), y = g.y(int(c / g.nx));
      // (a holder or a light box may join on to the body's own next part, or go through it)
      limit[c] = float(std::min({kind == Wall ? w.next + 0.05 : kInf, w.out + body->others(fr.at(x, y, w.out), fr.w), double(glass::kFar)}));
    });
    // What lies under the open sky, or beside the car, is outside, however little of it one sees from the lamp's own side.
    // (looked at on every other spot, twice a millimetre)
    glass::Heights sky(n, glass::kFar);
    const int skip = std::max(1, int(0.5 / step));
    tbb::parallel_for(size_t(0), n, [&](size_t c) {
      const int i = int(c % g.nx), j = int(c / g.nx);
      if (out[c] < -1e8f || (i & 1) || (j & 1)) return;
      const double x = g.x(i), y = g.y(j), end = std::min<double>(limit[c], skin[c] + deepest + 0.3);
      if (edge(x, y) > 0.5) return;
      for (int k = std::max(0, int(std::ceil((out[c] - front) / step))); k < layers && front + k * step < end; k += skip)
        if (air->at(k, i, j) && underSky(fr.at(x, y, std::max(out[c] + 0.05, front + k * step)))) {
          sky[c] = float(front + (k - (k > skip ? skip : 1)) * step);
          break;
        }
    });
    const glass::Heights beyond = limit;
    dark.assign(n, 0);
    // Where light may get to is made sure of with real lines, for the grid sees no further than its own edge.
    few = away(ways);
    const std::vector<V3> many = away(cone(needed ? 4 : rough ? 6 : 10, 70));
    shine.assign(n, 0);
    tbb::parallel_for(size_t(0), n, [&](size_t c) {
      if (out[c] < -1e8f) return;
      const double x = g.x(int(c % g.nx)), y = g.y(int(c / g.nx)), end = std::min<double>(limit[c], skin[c] + deepest + 0.3);
      if (rough && ((c % g.nx + c / g.nx) & 1 || edge(x, y) > 0.6)) return;
      std::vector<int> last(few.size(), -1);
      for (int k = std::max(0, int(std::floor((out[c] - front) / step))); k < layers && front + k * step < end; ++k) {
        if (!bright(k, c)) continue;
        const V3 p = fr.at(x, y, std::max(out[c] + 0.03, front + k * step));
        bool seen = false;
        for (size_t w = 0; w < few.size() && !seen; ++w) seen = looked(p, few[w]) && !shade.barred(p, few[w], last[w]);
        if (!seen) continue;
        limit[c] = std::min(limit[c], float(std::max<double>(out[c] - 0.05, front + (k - 1) * step)));
        shine[c] = front + k * step < out[c] + 0.6;
        break;
      }
    });
    if (rough)  // (every other spot was looked at: those between are as the ones beside them)
      for (int j = 1; j + 1 < g.ny; ++j)
        for (int i = 1 + j % 2; i + 1 < g.nx; i += 2) {
          std::array<float, 4> by{limit[g.at(i - 1, j)], limit[g.at(i + 1, j)], limit[g.at(i, j - 1)], limit[g.at(i, j + 1)]};
          std::sort(by.begin(), by.end());
          if (out[g.at(i, j)] > -1e8f) limit[g.at(i, j)] = std::min(limit[g.at(i, j)], std::max(by[1], out[g.at(i, j)] - 0.05f));
        }
    // What one sees from further to the side, past the edge of the grid (through a grille, over the tail): looked at on
    // a coarser grid.
    const int wide2 = std::max(2, int(std::lround((rough ? 0.9 : 0.45) / g.g))), nx = (g.nx - 1) / wide2 + 1, ny = (g.ny - 1) / wide2 + 1;
    std::vector<float> to(size_t(nx) * ny, glass::kFar);
    tbb::parallel_for(size_t(0), to.size(), [&](size_t q) {
      const int i = std::min(g.nx - 1, int(q % nx) * wide2), j = std::min(g.ny - 1, int(q / nx) * wide2);
      const size_t c = g.at(i, j);
      if (out[c] < -1e8f || edge(g.x(i), g.y(j)) > 0.5) return;
      const double end = std::min<double>(limit[c], skin[c] + deepest + 0.1);
      std::vector<int> last(many.size(), -1);
      for (double d = out[c] + 0.03; d < end; d += needed ? 1.0 : rough ? 0.6 : 0.3) {
        const V3 p = fr.at(g.x(i), g.y(j), d);
        for (size_t w = 0; w < many.size(); ++w)
          if (looked(p, many[w]) && !shade.barred(p, many[w], last[w])) {
            to[q] = float(d - (rough ? 0.6 : 0.3));
            return;
          }
      }
    });
    keep_ = needed, shows = std::count_if(to.begin(), to.end(), [](float d) { return d < 1e8f; }) > 2;
    if (!needed)
      for (int j = 0; j < g.ny; ++j)
        for (int i = 0; i < g.nx; ++i) {
          const size_t c = g.at(i, j), q = size_t(std::min(ny - 1, (j + wide2 / 2) / wide2)) * nx + std::min(nx - 1, (i + wide2 / 2) / wide2);
          if (out[c] > -1e8f && to[q] < limit[c]) limit[c] = std::max(to[q], out[c] - 0.05f);
        }
    // (a single line that slips through a seam between two triangles is no opening: three beside it say the same)
    const glass::Heights told = limit;
    for (int j = 1; j + 1 < g.ny; ++j)
      for (int i = 1; i + 1 < g.nx; ++i) {
        std::array<float, 8> by;
        int k = 0;
        for (int q = -1; q <= 1; ++q)
          for (int r = -1; r <= 1; ++r)
            if (q || r) by[size_t(k++)] = told[g.at(i + r, j + q)];
        std::nth_element(by.begin(), by.begin() + 2, by.end());
        limit[g.at(i, j)] = std::max(told[g.at(i, j)], by[2]);
      }
    for (int j = 0; j < g.ny; ++j)
      for (int i = 0; i < g.nx; ++i) {
        const size_t c = g.at(i, j);
        if (out[c] < -1e8f) continue;
        float least = glass::kFar;
        for (int q = std::max(0, j - 1); q <= std::min(g.ny - 1, j + 1); ++q)
          for (int r = std::max(0, i - 1); r <= std::min(g.nx - 1, i + 1); ++r) least = std::min(least, sky[g.at(r, q)]);
        if (least < limit[c]) limit[c] = std::max(least, out[c] - 0.05f), dark[c] = 1;
        if (limit[c] < skin[c] + deepest && limit[c] < beyond[c] - 0.06f) dark[c] = 1;
      }
    outMost = widened(out, 1);
  }
  glass::Frame fr;
  bool shows = false;  // from some way what is added here can be seen
  /** Where the wall ends, at the furthest close by; `none` where there is no wall. */
  double wallOut(double x, double y, double none) const {
    const float v = outMost[g.cell(x, y)];
    return v > -1e8f ? v : none;
  }
  /** To there a way through goes: `past` the wall, never into what lies behind it. least: at least so far. */
  double through(double x, double y, double least, double past) const {
    const size_t c = g.cell(x, y);
    if (!made.empty()) least = std::max<double>(least, made[c]);
    return std::min(std::max(wallOut(x, y, least), least) + past, std::max(next[c] - 0.02, std::max<double>(out[c], least) + 0.05));
  }

  /** How deep one may go from `from` at every spot, no further than `to`, with `t` left to the outside of the car beside it
   *  and behind it (an air intake, the skin over a tail). In front of the lamp itself is not counted. */
  glass::Heights keep(const Polygons& lamp, const Along& from, const Along& to, double t) const {
    const size_t n = g.size();
    const Edge edge(lamp);
    glass::Heights a(n), b(n);
    std::vector<uint8_t> asked(n, 0);  // (in the lamp, or close beside it)
    tbb::parallel_for(size_t(0), n, [&](size_t c) {
      const double x = g.x(int(c % g.nx)), y = g.y(int(c / g.nx)), e = edge(x, y);
      a[c] = float(from(x, y)), b[c] = float(to(x, y)), asked[c] = e < t + 0.1;
    });
    // The edge of the open air there: next to something solid, and with a real line out of it.
    std::vector<std::vector<int>> open(n);
    tbb::parallel_for(size_t(0), n, [&](size_t c) {
      const int i = int(c % g.nx), j = int(c / g.nx);
      if (!asked[c] || !i || !j || i + 1 >= g.nx || j + 1 >= g.ny) return;
      const Bits& now = *air;
      for (int k = std::max(1, int((std::min(std::max(a[c] - t, skin[c] + 0.3), front + 1e6) - front) / step) - 1); k + 1 < layers && front + k * step < b[c] + t; ++k) {
        if (front + k * step < a[c] - t || !lit->at(k, i, j) || !clear->at(k, i, j)) continue;
        if (front + k * step < skin[c] + 0.3) continue;
        if (now.at(k, i - 1, j) && now.at(k, i + 1, j) && now.at(k, i, j - 1) && now.at(k, i, j + 1) && now.at(k - 1, i, j) && now.at(k + 1, i, j)) continue;
        const V3 p = fr.at(g.x(i), g.y(j), front + k * step);
        if (std::any_of(few.begin(), few.end(), [&](const V3& w) { return looked(p, w) && !cast->anyHit(p, w); })) open[c].push_back(k);
      }
    });
    const int reach = int(t / g.g);
    for (size_t c = 0; c < n; ++c)
      for (const int k : open[c]) {
        const int i = int(c % g.nx), j = int(c / g.nx);
        const double z = front + k * step;
        for (int q = std::max(0, j - reach); q <= std::min(g.ny - 1, j + reach); ++q)
          for (int r = std::max(0, i - reach); r <= std::min(g.nx - 1, i + reach); ++r) {
            const double h2 = t * t - g.g * g.g * ((q - j) * (q - j) + (r - i) * (r - i));
            const size_t e = g.at(r, q);
            if (h2 > 0 && z + std::sqrt(h2) > a[e]) b[e] = std::min(b[e], std::max(a[e], float(z - std::sqrt(h2))));
          }
      }
    return b;
  }
  /** Depths with `t` left to the back of the wall that was made, and to where it ends beside it. */
  glass::Heights within(glass::Heights v, double t) const {
    const int reach = int(t / g.g);
    tbb::parallel_for(size_t(0), v.size(), [&](size_t c) {
      const int i = int(c % g.nx), j = int(c / g.nx);
      for (int q = std::max(0, j - reach); q <= std::min(g.ny - 1, j + reach); ++q)
        for (int r = std::max(0, i - reach); r <= std::min(g.nx - 1, i + reach); ++r) {
          const size_t e = g.at(r, q);
          const float back = std::max(out[e], made.empty() ? -glass::kFar : made[e]);
          const double h2 = t * t - g.g * g.g * ((q - j) * (q - j) + (r - i) * (r - i));
          if (h2 > 0) v[c] = std::min(v[c], float(back - std::sqrt(h2)));
        }
    });
    return v;
  }
  double mean(const Polygons& area, const std::function<double(size_t)>& of) const {
    const Edge edge(area);
    double sum = 0;
    size_t all = 0;
    for (size_t c = 0; c < g.size(); ++c)
      if (edge(g.x(int(c % g.nx)), g.y(int(c / g.nx))) <= 0) sum += of(c), ++all;
    return all ? sum / all : 0;
  }
  /** An area without the spots of the grid that `out` names, and without the specks that would leave. */
  CrossSection without(const CrossSection& area, const std::function<bool(size_t)>& gone) const {
    Polygons cells;
    const double h = 0.55 * g.g;
    for (int i = 0; i < g.nx; ++i)
      for (int j = 0; j < g.ny; ++j)
        if (gone(g.at(i, j))) cells.push_back({{g.x(i) - h, g.y(j) - h}, {g.x(i) + h, g.y(j) - h}, {g.x(i) + h, g.y(j) + h}, {g.x(i) - h, g.y(j) + h}});
    if (cells.empty()) return area;
    return (area - CrossSection(cells)).Offset(-0.12, JoinType::Round).Offset(0.12, JoinType::Round) ^ area;
  }
  const glass::Grid& grid() const { return g; }
  /** The part of an area where a way from `floor` through the wall is one: where the wall is as thick as it is elsewhere, and
   *  `t` of it stays to the outside beside it. Where the wall runs on along the way (the side of an air intake) it stays shut. */
  CrossSection passes(const CrossSection& area, const Along& floor, double t) const {
    const Polygons in = area.ToPolygons();
    if (in.empty()) return area;
    const glass::Heights to = keep(in, floor, [&](double x, double y) { return floor(x, y) + 12; }, t);
    const Edge edge(in);
    std::vector<double> thick;
    std::vector<float> left(g.size(), -1);
    for (size_t c = 0; c < g.size(); ++c) {
      const double x = g.x(int(c % g.nx)), y = g.y(int(c / g.nx));
      if (out[c] < -1e8f || edge(x, y) > g.g) continue;
      left[c] = float(std::max(0.0, out[c] - floor(x, y))), thick.push_back(left[c]);
    }
    if (thick.empty()) return area;
    std::nth_element(thick.begin(), thick.begin() + thick.size() / 2, thick.end());
    const double most = std::max(1.5, 2.5 * thick[thick.size() / 2]);
    return without(area, [&](size_t c) { return left[c] >= 0 && (left[c] > most || to[c] < std::max(out[c], made.empty() ? out[c] : made[c]) - 0.03); });
  }

  /** An area without the spots where the wall's back lies in the open (a slot beside the lamp): a way through there
   *  would be a hole in the car that shows. */
  CrossSection shut(const CrossSection& area) const {
    Polygons gone;
    for (int i = 0; i < g.nx; ++i)
      for (int j = 0; j < g.ny; ++j)
        if (shine[g.at(i, j)]) gone.push_back({{g.x(i) - 0.3, g.y(j) - 0.3}, {g.x(i) + 0.3, g.y(j) - 0.3}, {g.x(i) + 0.3, g.y(j) + 0.3}, {g.x(i) - 0.3, g.y(j) + 0.3}});
    if (gone.empty()) return area;
    // (a slit too narrow to look into does not count, and what is left has round corners)
    const CrossSection open = CrossSection(gone).Offset(-0.4, JoinType::Round).Offset(0.4, JoinType::Round);
    if (!(open.Area() > 0)) return area;
    return (area - open).Offset(-0.12, JoinType::Round).Offset(0.12, JoinType::Round) ^ area;
  }
  /** Where in `area` hardly anything is left behind `floor`, and nothing may be added: too thin to print, so it is to go. */
  CrossSection flimsy(const CrossSection& area, const Edge& in, const Along& floor) const {
    Polygons thin;
    const double h = 0.75 * g.g;
    for (int i = 0; i < g.nx; ++i)
      for (int j = 0; j < g.ny; ++j) {
        const size_t c = g.at(i, j);
        const double x = g.x(i), y = g.y(j);
        if (in(x, y) > g.g) continue;
        const double have = std::max(out[c], made.empty() ? -glass::kFar : made[c]) - floor(x, y);
        if (have < 0.25) thin.push_back({{x - h, y - h}, {x + h, y - h}, {x + h, y + h}, {x - h, y + h}});
      }
    if (thin.empty()) return CrossSection();
    const CrossSection all = CrossSection(thin).Offset(-0.15, JoinType::Round).Offset(0.55, JoinType::Round).Offset(-0.35, JoinType::Round) ^ area;
    return all.Area() > 0.15 ? all : CrossSection();
  }
  /** What came of a wall that was asked for: the share of a ring at its edge that could be made (1: all round), and the
   *  shares of it that stop short because one would see them, and because something is in the way. */
  struct Got {
    double rim = 1, seen = 0, met = 0;
  };
  /** The share of an area with less than `least` left behind `floor`. */
  double weak(const Edge& in, const Along& floor, double least) const {
    size_t all = 0, few_ = 0;
    for (size_t c = 0; c < g.size(); ++c) {
      const double x = g.x(int(c % g.nx)), y = g.y(int(c / g.nx));
      if (in(x, y) > 0) continue;
      ++all, few_ += std::max(out[c], made.empty() ? -glass::kFar : made[c]) - floor(x, y) < least;
    }
    return all ? double(few_) / all : 0;
  }
  /** More wall behind an area: from just under the outside to `back`, on the inside only. build: false to know what came of it only. */
  Manifold wall(const Polygons& area, const Along& back, Got* got = nullptr, bool build = true) const {
    const size_t n = g.size();
    // How far it stays behind the wish, in front and at the back: the most close by, evened out, so that what is laid
    // between the spots never reaches into the open and has no steps.
    glass::Heights late(n, 0), short_(n, 0), a(n), b(n);
    for (size_t c = 0; c < n; ++c)
      if (in[c] < 1e8f) late[c] = std::max(0.f, in[c] - skin[c]);
    late = evened(widened(late, 1));
    if (made.empty()) made.assign(n, -glass::kFar);
    for (size_t c = 0; c < n; ++c) {
      // (behind a groove it goes deeper, so that it is there too)
      b[c] = std::max(float(back(g.x(int(c % g.nx)), g.y(int(c / g.nx)))), skin[c] + late[c] + 0.6f);
      short_[c] = std::clamp(b[c] - limit[c], 0.f, std::max(0.f, b[c] - skin[c]));
    }
    // (a holder only gives way where it stands in the open itself)
    short_ = keep_ ? short_ : evened(widened(widened(short_, 1), 1));
    std::vector<uint8_t> bad(n, 0);
    for (size_t c = 0; c < n; ++c) {
      // (it begins inside the wall that is there)
      a[c] = skin[c] + late[c] + 0.25f, b[c] -= short_[c];
      if (out[c] > -1e8f) a[c] = std::min(a[c], std::max(out[c] - 0.08f, in[c] + 0.05f));
      if (b[c] < a[c] + 0.05f) bad[c] = 1, b[c] = a[c] + 0.03f;
      else made[c] = std::max(made[c], b[c]);
    }
    CrossSection cs(area);
    Polygons gone;
    for (int i = 0; i < g.nx; ++i)
      for (int j = 0; j < g.ny; ++j)
        if (bad[g.at(i, j)]) {
          int e = j;
          while (e < g.ny && bad[g.at(i, e)]) ++e;
          const double x0 = g.x(i - 1), x1 = g.x(i + 1), y0 = g.y(j - 1), y1 = g.y(e);
          gone.push_back({{x0, y0}, {x1, y0}, {x1, y1}, {x0, y1}});
          j = e;
        }
    if (got) {
      const Edge edge(area);
      size_t all = 0, seen = 0, met = 0;
      for (size_t c = 0; c < n; ++c) {
        if (out[c] < -1e8f || edge(g.x(int(c % g.nx)), g.y(int(c / g.nx))) > 0) continue;
        ++all;
        if (short_[c] > 0.3f) ++(dark[c] ? seen : met);
      }
      if (all) got->seen = double(seen) / all, got->met = double(met) / all;
      const SimplePolygon ring = glass::spaced(area[0], 0.2);
      size_t there = 0;
      for (const vec2& q : ring) there += !bad[g.cell(q.x, q.y)] && short_[g.cell(q.x, q.y)] < 1;
      got->rim = double(there) / ring.size();
    }
    if (!build) return Manifold();
    // (specks go, and the steps of the grid with them)
    if (!gone.empty()) cs = (cs - CrossSection(gone)).Offset(-0.15, JoinType::Round).Offset(0.15, JoinType::Round) ^ cs;
    if (cs.IsEmpty()) return Manifold();
    return straight(cs.ToPolygons(), fr, [&](double x, double y) { return glass::sample(g, a, x, y); }, [&](double x, double y) { return glass::sample(g, b, x, y); }, 0.15);
  }

 private:
  glass::Grid g;
  glass::Heights skin, in, out, next, limit, outMost;
  mutable glass::Heights made;  // how far what was added goes
  bool keep_ = false;
  std::vector<uint8_t> shine;  // the wall's back lies in the open there
  std::vector<uint8_t> dark;   // what is added stops there because one would see it
  const RayCaster* cast;  // (the body's own, kept with the body)
  // The room in front of the wall and behind it, in layers: is there air, and does light from outside get to it?
  float front = 0;
  double step = 1;
  int layers = 0;
  std::shared_ptr<const Bits> air, clear, lit;  // clear: the air without what is narrower than a printed line
  std::vector<V3> few;  // the ways that light is looked for from
  double ground = 0;    // the track, a little under the body
  /** Can anybody look in at p from out there? Not when the way runs into the track right in front of the car: from under a low
   *  nose one sees the inside of any hollow body. */
  bool looked(const V3& p, const V3& d) const { return -d[2] * 40 <= std::max(0.0, p[2] - ground); }
  // The air without what is narrower than a printed line (three cells).
  static Bits roomy(const Bits& a) {
    Bits o(a.nx, a.ny, a.layers, false);
    const size_t m = a.words;
    tbb::parallel_for(0, a.layers, [&](int k) {
      std::vector<uint64_t> row(m * size_t(a.ny)), core(row.size()), l(m), r_(m);
      // (past the edge of the grid it is as at the edge)
      const auto beside = [&](const uint64_t* of, bool same) { a.shifted(of, l.data(), 1, same && Bits::bit(of, 0), false), a.shifted(of, r_.data(), -1, false, same && Bits::bit(of, a.nx - 1)); };
      for (int j = 0; j < a.ny; ++j) {
        const uint64_t* of = a.row(k, j);
        beside(of, true);
        for (size_t q = 0; q < m; ++q) row[size_t(j) * m + q] = of[q] & l[q] & r_[q];
      }
      for (int j = 0; j < a.ny; ++j)
        for (size_t q = 0; q < m; ++q) core[size_t(j) * m + q] = row[size_t(std::max(0, j - 1)) * m + q] & row[size_t(j) * m + q] & row[size_t(std::min(a.ny - 1, j + 1)) * m + q];
      for (int j = 0; j < a.ny; ++j) {
        const uint64_t* of = &core[size_t(j) * m];
        beside(of, false);
        for (size_t q = 0; q < m; ++q) row[size_t(j) * m + q] = of[q] | l[q] | r_[q];
      }
      for (int j = 0; j < a.ny; ++j)
        for (int i = std::max(0, j - 1); i <= std::min(a.ny - 1, j + 1); ++i)
          for (size_t q = 0; q < m; ++q) o.row(k, j)[q] |= row[size_t(i) * m + q];
    });
    return o;
  }
  // Nothing over a spot, or nothing beside it on its own side of the car: it lies outside.
  bool underSky(const V3& p) const {
    for (const V3& w : {V3{0, 0, 1}, V3{0, p[1] < 0 ? -1.0 : 1.0, 0}}) {
      if (cast->anyHit(p, w)) continue;
      const V3 u = std::fabs(w[2]) > 0.5 ? V3{1, 0, 0} : V3{0, 0, 1}, v = cross(w, u);
      int free = 0;
      for (int i = 0; i < 8; ++i) {
        const double a = i * kPi / 4, s = 0.36;
        free += !cast->anyHit(p, unit({w[0] + s * (std::cos(a) * u[0] + std::sin(a) * v[0]), w[1] + s * (std::cos(a) * u[1] + std::sin(a) * v[1]), w[2] + s * (std::cos(a) * u[2] + std::sin(a) * v[2])}));
      }
      if (free >= 5) return true;
    }
    return false;
  }
  // The middle of what is within two cells.
  glass::Heights evened(const glass::Heights& v) const {
    glass::Heights o(v.size());
    tbb::parallel_for(0, g.ny, [&](int j) {
      for (int i = 0; i < g.nx; ++i) {
        float sum = 0;
        for (int q = -2; q <= 2; ++q)
          for (int p = -2; p <= 2; ++p) sum += v[g.at(std::clamp(i + p, 0, g.nx - 1), std::clamp(j + q, 0, g.ny - 1))];
        o[g.at(i, j)] = sum / 25;
      }
    });
    return o;
  }
  // The most (or least) within two cells.
  glass::Heights widened(const glass::Heights& v, int way) const {
    glass::Heights o(v.size());
    tbb::parallel_for(0, g.ny, [&](int j) {
      for (int i = 0; i < g.nx; ++i) {
        float m = way > 0 ? -glass::kFar : glass::kFar;
        for (int q = std::max(0, j - 2); q <= std::min(g.ny - 1, j + 2); ++q)
          for (int p = std::max(0, i - 2); p <= std::min(g.nx - 1, i + 2); ++p) {
            const float z = v[g.at(p, q)];
            if (way > 0 ? z > m && z < 1e8f : z < m) m = z;
          }
        o[g.at(i, j)] = m;
      }
    });
    return o;
  }
};

// An LED at a lamp: the line it lies on, how deep its tip lies and what is left behind it.
struct Placed {
  glass::Frame fr;          // w: into the car, o: where its line meets the outside
  bool turned = false;      // the lamp faces sideways: along its own facing
  double r = 0;             // its hole
  double tip = 0;           // along w from o
  double wallOut = 0;       // where the wall behind it ends (its furthest)
  double least = kInf;      // the same, its nearest
  double free = kInf;       // from the LED's end to the next thing behind it
  bool wide = false;        // it is wider than the lamp
  bool there = true;        // the body is there all round it
  double bare = 0;          // the share of the wall round its hole that is too thin, where it runs out beside the lamp
  double thin = kInf;       // the thinnest of that wall, a little behind the outside
  vec2 mid{0, 0};           // where in the lamp it is
  const char* meets = "";   // what that next thing is
};
// Where the line through (x, y) of `line` meets `face` (`off` behind the lamp's outside), along its w.
double meets(const Lamp& a, const glass::Frame& line, double x, double y, const Face& face, double off) {
  const glass::Frame& fr = a.fr();
  const auto past = [&](double m) {
    const V3 q = line.at(x, y, m);
    const vec2 f = fr.flat(q);
    return fr.depth(q) - face(f.x, f.y);
  };
  double lo = -12, hi = 25, m = off;
  const double slope = std::max(0.3, dot(line.w, fr.w));
  for (int k = 0; k < 40 && hi - lo > 1e-3; ++k) {
    const double v = past(m);
    if (std::fabs(v) < 1e-3) return m;
    (v < 0 ? lo : hi) = m;
    // (a step by the slope; halving where that leaves the stretch or has not got there in a few)
    m -= v / slope;
    if (k > 8 || m <= lo || m >= hi) m = (lo + hi) / 2;
  }
  return m;
}

// How much wall there is from q along d to the outside of the car; kInf where the inside of the car comes first (a holder is
// added there). 0: q lies outside itself.
double wallBeside(const Body& body, const V3& q, const V3& d, const V3& w) {
  const RayCaster::Hit h = body.cast.firstHit(q, d);
  const bool in = h.face >= 0 && Body::facing(body.mesh, h.face, d) > 0;
  const double t = in ? h.t : 0;
  const V3 e{q[0] + d[0] * (t + 0.02), q[1] + d[1] * (t + 0.02), q[2] + d[2] * (t + 0.02)};
  // (looked at from the front: a hollow body is open below, that is not beside the lamp)
  for (const V3& v : {V3{-w[0], -w[1], -w[2]}, unit({0.4 * d[0] - w[0], 0.4 * d[1] - w[1], 0.4 * d[2] - w[2]})})
    if (!body.cast.anyHit(e, v)) return t;
  return kInf;
}

/** close: with a good look at the wall right round the mouth of its hole, for the spot that was chosen. */
Placed placeAt(const Body& body, const Lamp& a, const vec2& mid, const Led& led, double floorAt, const std::string& aim, double tilt, double room, bool wideAll, double margin, bool all, bool close = false) {
  Placed p;
  p.mid = mid;
  const glass::Frame& fr = a.fr();
  V3 w = fr.w;
  if (aim != "surface") {
    const V3 ahead{a.front ? 1.0 : -1.0, 0, 0};
    if (dot(ahead, fr.w) >= 0.6) w = ahead;
    else p.turned = true;
  }
  // Plus tilts the beam up: into the body that is downwards.
  if (tilt != 0) {
    const double t = std::clamp(tilt, -30.0, 30.0) * kPi / 180;
    w = unit({w[0] * std::cos(t), w[1] * std::cos(t), w[2] * std::cos(t) - std::sin(t)});
  }
  if (dot(w, fr.w) < 0.4) w = fr.w;
  // (in a light box it is the box's floor it has to come through: there it is in the middle)
  const Lines* by = a.lines(body, w);
  const Face outside = a.behind(0), floor = a.behind(floorAt), below = a.behind(0.1);
  p.fr.o = fr.at(mid.x, mid.y, (all ? floor : outside)(mid.x, mid.y)), p.fr.w = w;
  if (all)
    for (int k = 0; k < 3; ++k) p.fr.o[k] -= w[k] * floorAt;
  const V3 axis = std::fabs(w[1]) < 0.9 ? V3{0, 1, 0} : V3{1, 0, 0};
  p.fr.u = unit(cross(axis, w)), p.fr.v = cross(w, p.fr.u);
  p.r = (wideAll ? led.collar : led.d) / 2 + room;
  const Edge& in = a.edge;
  // Where a line of the LED meets the floor (floorAt behind the outside).
  const auto onto = [&](double x, double y, const Face& f, double off) { return meets(a, p.fr, x, y, f, off); };
  // It has to be inside the lamp where it comes out, and at its floor too.
  for (int i = 0; !a.byHand && i < 24; ++i)
    for (const double off : {0.0, floorAt}) {
      if (all && off <= 0) continue;
      const double x = p.r * std::cos(2 * kPi * i / 24), y = p.r * std::sin(2 * kPi * i / 24);
      const vec2 f = fr.flat(p.fr.at(x, y, off > 0 ? onto(x, y, floor, off) : 0));
      if (in(f.x, f.y) > -margin) return p.wide = true, p;
    }
  double tip = -kInf;
  for (int i = 0; i < 24; ++i) tip = std::max(tip, onto(p.r * std::cos(2 * kPi * i / 24), p.r * std::sin(2 * kPi * i / 24), floor, floorAt));
  p.tip = std::max(tip, onto(0, 0, floor, floorAt));
  // (as wide as its way in is made)
  const double end = p.tip + led.length, broad = std::max(led.collar / 2 + room, p.r);
  double next = kInf;
  for (int ring = 0; ring < 5; ++ring)
    for (int i = 0, n = ring == 4 ? 40 : ring ? 8 * ring : 1; i < n; ++i) {
      const double r = broad * ring / 4, x = r * std::cos(2 * kPi * i / n), y = r * std::sin(2 * kPi * i / n);
      const Column c = body.column(p.fr, x, y, onto(x, y, below, 0.1), by);
      if (!c.ok) {
        if (r <= p.r) p.there = false;
        continue;
      }
      p.wallOut = std::max(p.wallOut, c.out), p.least = std::min(p.least, c.out);
      if (c.next < next) next = c.next, p.meets = c.what;
    }
  p.free = next - end;
  // The wall beside its hole all the way down, where that lies along the side of the lamp: from almost nothing at the outside
  // it has to grow, by half of the depth, to one that prints.
  int open = 0, asked = 0;
  double lack = 0;
  // (behind a glass the outside is the floor of its pocket: on a lamp that sweeps round a corner that runs along beside the hole)
  const bool pocket = !all && a.glassed > 0 && floorAt > 0;
  const auto toPocket = [&](const V3& q, const V3& d) {
    double was = 0;
    for (double t = 0; t < 1.05; t += 0.1) {
      const V3 e{q[0] + d[0] * t, q[1] + d[1] * t, q[2] + d[2] * t};
      const vec2 f = fr.flat(e);
      if (in(f.x, f.y) > 0) return kInf;
      const double under = (e[0] - fr.o[0]) * fr.w[0] + (e[1] - fr.o[1]) * fr.w[1] + (e[2] - fr.o[2]) * fr.w[2] - floor(f.x, f.y);
      if (under <= 0) return t > 0 ? t - 0.1 * -under / std::max(1e-9, was - under) : 0.0;
      was = under;
    }
    return kInf;
  };
  for (int i = 0; i < 16; ++i) {
    const double c = std::cos(2 * kPi * i / 16), s = std::sin(2 * kPi * i / 16), x = p.r * c, y = p.r * s;
    const V3 d{c * p.fr.u[0] + s * p.fr.v[0], c * p.fr.u[1] + s * p.fr.v[1], c * p.fr.u[2] + s * p.fr.v[2]};
    const double from = onto(x, y, floorAt > 0 ? floor : outside, floorAt);
    bool out = false;
    for (const double deep : {0.3, 0.7, 1.2, 2.0, 3.0}) {
      if (from + deep > p.tip + led.length - led.collarLong && deep > 0.7) break;
      const V3 q = p.fr.at(x + 0.01 * c, y + 0.01 * s, from + deep);
      const double t = std::min(wallBeside(body, q, d, w), pocket ? toPocket(q, d) : kInf), want = std::min(kPrints, deep / 2);
      ++asked, lack += 1 - std::min(1.0, t / want);
      if (deep > 0.5) p.thin = std::min(p.thin, t), out = out || t < 0.12;
    }
    open += out;
  }
  p.bare = asked ? lack / asked : 0;
  // (a third of a millimetre behind the outside there should be a wall that prints, all round)
  for (int i = 0; close && i < 32; ++i) {
    const double c = std::cos(2 * kPi * i / 32), s = std::sin(2 * kPi * i / 32), x = p.r * c, y = p.r * s;
    const V3 d{c * p.fr.u[0] + s * p.fr.v[0], c * p.fr.u[1] + s * p.fr.v[1], c * p.fr.u[2] + s * p.fr.v[2]};
    const double from = onto(x, y, floorAt > 0 ? floor : outside, floorAt);
    for (const double deep : {0.3, 0.4, 0.5, 0.7}) {
      const V3 q = p.fr.at(x + 0.01 * c, y + 0.01 * s, from + deep);
      p.thin = std::min({p.thin, wallBeside(body, q, d, w), pocket ? toPocket(q, d) : kInf});
    }
  }
  if (open >= 2 && !a.byHand && !all) p.wide = true;  // (it comes out beside the lamp, or hardly leaves a wall there)
  return p;
}

struct Fit {
  std::string verdict;  // fits, tight, no
  std::string why;      // wide, behind, thick, off
  double left = 0;      // behind the LED, less the room for its wires; or behind it at all when tight
  double deep = 0;      // its end behind the outside
};
Fit judge(const Placed& p, const Led& led, const Sizes& z, bool solid, bool byHand) {
  Fit f;
  f.deep = p.tip + led.length;
  if (p.wide) return f.verdict = "no", f.why = "wide", f;
  if (!p.there) return f.verdict = "no", f.why = byHand ? "off" : "wide", f;
  if (solid) {
    // From the front into a blind hole: a wall has to stay behind it.
    f.left = std::min(20.0, p.least - f.deep - z.wall);
    if (f.left < 0) return f.verdict = "no", f.why = "behind", f;
    return f.verdict = "fits", f;
  }
  f.left = std::min(20.0, p.free);
  if (p.free < kLegs) return f.verdict = "no", f.why = "behind", f;
  if (p.free < z.wires) return f.verdict = "tight", f.why = "behind", f;
  f.verdict = "fits", f.left = std::min(20.0, p.free - z.wires);
  return f;
}

// The LED in the middle of the lamp; where that is tight or deep, at the spot in the lamp where it goes best.
// (A lamp that sweeps back round the corner of the car is widest where the side of the car is in the way.)
// twin: the lamp on the other side of the car, or none. The same spot is taken on both sides: the best one for both.
Placed bestSpot(const Body& body, const Lamp& a, const Lamp* twin, const Led& led, const Sizes& z, double floorAt, const std::string& aim, double tilt, bool wideAll, double margin, bool all);
Placed placeLed(const Body& body, const Lamp& a, const Lamp* twin, const Led& led, const Sizes& z, double floorAt, const std::string& aim, double tilt, bool wideAll, double margin, bool all) {
  Key k;
  k << "led" << a.mark << a.glassed << (twin ? twin->mark : std::string()) << (twin ? twin->glassed : 0) << led.d << led.length << led.collar << led.collarLong << z.ledRoom << z.wires << z.wall << floorAt << aim << tilt << margin << double(wideAll) << double(all) << body.withOthers();
  return *body.known.of<Placed>(k, sizeof(Placed), [&] {
    const Placed p = bestSpot(body, a, twin, led, z, floorAt, aim, tilt, wideAll, margin, all);
    return p.wide || !p.there ? p : placeAt(body, a, p.mid, led, floorAt, aim, tilt, z.ledRoom, wideAll, margin, all, true);
  });
}
Placed bestSpot(const Body& body, const Lamp& a, const Lamp* twin, const Led& led, const Sizes& z, double floorAt, const std::string& aim, double tilt, bool wideAll, double margin, bool all) {
  const auto place = [&](const Lamp& l, const vec2& mid) { return placeAt(body, l, mid, led, floorAt, aim, tilt, z.ledRoom, wideAll, margin, all); };
  const auto at = [&](const vec2& mid) { return place(a, mid); };
  // (a spot of this lamp on the other one)
  const Face here = a.behind(0);
  const auto over = [&](const vec2& mid) {
    const V3 q = a.fr().at(mid.x, mid.y, here(mid.x, mid.y));
    return twin->fr().flat({q[0], -q[1], q[2]});
  };
  const auto worth = [&](const Placed& p, const vec2& mid) {
    const Fit f = judge(p, led, z, a.solid, a.byHand);
    const double rank = f.verdict == "fits" ? 200 : f.verdict == "tight" ? 100 : p.wide || !p.there ? -100 : 0;
    return rank + 3 * std::clamp(f.left, -10.0, 3.0) - 2 * std::max(0.0, f.deep - led.length) - 60 * p.bare - std::hypot(mid.x - a.round.mid.x, mid.y - a.round.mid.y);
  };
  // (its own side counts for more: a car need not be the same on both)
  const auto both = [&](const Placed& p, const vec2& mid) {
    const double own = worth(p, mid);
    return twin ? own + 0.4 * std::min(0.0, worth(place(*twin, over(mid)), mid) - own) : own;
  };
  const auto well = [&](const Placed& p) {
    const Fit f = judge(p, led, z, a.solid, a.byHand);
    return f.verdict == "fits" && f.deep < led.length + floorAt + 1.5 && p.bare < 0.02;
  };
  Placed best = at(a.round.mid);
  if (a.byHand || (well(best) && (!twin || well(place(*twin, over(a.round.mid)))))) return best;
  double most = both(best, a.round.mid), lo[2] = {kInf, kInf}, hi[2] = {-kInf, -kInf};
  for (const SimplePolygon& r : a.cs.ToPolygons())
    for (const vec2& q : r) lo[0] = std::min(lo[0], q.x), lo[1] = std::min(lo[1], q.y), hi[0] = std::max(hi[0], q.x), hi[1] = std::max(hi[1], q.y);
  // Coarse over the whole lamp, then fine round the best of those.
  double step = std::max(0.5, std::max(hi[0] - lo[0], hi[1] - lo[1]) / 10);
  vec2 about = a.round.mid;
  const auto look = [&](const std::vector<vec2>& spots) {
    std::vector<Placed> got(spots.size());
    tbb::parallel_for(size_t(0), spots.size(), [&](size_t i) { got[i] = at(spots[i]); });
    for (size_t i = 0; i < spots.size(); ++i) {
      // (what the other side says only ever counts against it: asked for the few that would be the best)
      if (got[i].wide || !got[i].there || !(worth(got[i], spots[i]) > most + 0.05)) continue;
      if (const double v = both(got[i], spots[i]); v > most + 0.05) most = v, best = got[i], about = spots[i];
    }
  };
  const Edge& in = a.edge;
  const double r = (wideAll ? led.collar : led.d) / 2 * 0.8;  // (a slanted ring is a little narrower across)
  std::vector<vec2> spots;
  for (double x = a.round.mid.x - step * std::floor((a.round.mid.x - lo[0]) / step); x < hi[0]; x += step)
    for (double y = a.round.mid.y - step * std::floor((a.round.mid.y - lo[1]) / step); y < hi[1]; y += step)
      if (in(x, y) < -r) spots.push_back({x, y});
  look(spots);
  for (int turn = 0; turn < 2; ++turn) {
    step /= 2, spots.clear();
    const vec2 c = about;
    for (int i = -1; i <= 1; ++i)
      for (int j = -1; j <= 1; ++j)
        if (i || j) spots.push_back({c.x + i * step, c.y + j * step});
    look(spots);
  }
  return best;
}

// How deep the floor lies that an LED's tip comes up to.
double floorFor(const std::string& make, bool whole, const Sizes& z) {
  const double base = make == "glassled" ? z.deep() : make == "glow" ? z.skin : 0;
  return base + (whole ? z.box : 0);
}

// The glass for a lamp that is a hollow or a hole already: it fills the hollow. Its front is level with the car's skin round it,
// it is as wide as goes in straight from the front, lies on the hollow's floor, and is thinner towards an edge that runs out
// into the body. Where there is no floor it is a pane as thick as asked.
Manifold fillHole(const Body& body, Lamp& a, const Sizes& z) {
  constexpr double kEdge = 0.4;   // mm: thinner than this it stops
  constexpr double kRound = 0.4;  // mm: its corners at the hollow's floor
  double lo[2] = {kInf, kInf}, hi[2] = {-kInf, -kInf};
  for (const SimplePolygon& r : a.cs.ToPolygons())
    for (const vec2& q : r) lo[0] = std::min(lo[0], q.x), lo[1] = std::min(lo[1], q.y), hi[0] = std::max(hi[0], q.x), hi[1] = std::max(hi[1], q.y);
  glass::Grid g;
  g.g = std::max(0.06, std::sqrt((hi[0] - lo[0] + 1) * (hi[1] - lo[1] + 1) / 4e4));
  g.x0 = lo[0] - 0.5, g.y0 = lo[1] - 0.5, g.nx = int((hi[0] - lo[0] + 1) / g.g) + 2, g.ny = int((hi[1] - lo[1] + 1) / g.g) + 2;
  const Edge& whole = a.edge;
  const Face front = a.behind(0), back = a.behind(z.glass);
  const Lines* by = a.lines(body, a.fr().w);
  // How far one gets from 6 mm in front of it.
  glass::Heights free(g.size());
  tbb::parallel_for(size_t(0), g.size(), [&](size_t c) {
    const double x = g.x(int(c % g.nx)), y = g.y(int(c / g.nx)), d = front(x, y);
    const V3 p = a.fr().at(x, y, d - 6);
    const double t = Lines::Ray(*by, p).first(p).t;
    free[c] = float(std::isfinite(t) ? d - 6 + t : double(glass::kFar) / 2);
  });
  // (a floor no further in than a printed block is thick; one that is open for a good part has none)
  size_t all = 0, open = 0;
  for (size_t c = 0; c < g.size(); ++c) {
    const double x = g.x(int(c % g.nx)), y = g.y(int(c / g.nx));
    if (whole(x, y) < 0) ++all, open += free[c] > front(x, y) + 12;
  }
  const bool pane = open > 0.1 * all;
  // (the lowest close by, for a steep wall lies between two spots; and with its folds rounded, so that it is smooth)
  const glass::Heights met = free;
  tbb::parallel_for(0, g.ny, [&](int j) {
    for (int i = 0; i < g.nx; ++i)
      for (int q = std::max(0, j - 1); q <= std::min(g.ny - 1, j + 1); ++q)
        for (int r = std::max(0, i - 1); r <= std::min(g.nx - 1, i + 1); ++r) free[g.at(i, j)] = std::min(free[g.at(i, j)], met[g.at(r, q)]);
  });
  free = glass::rollOver(g, glass::rollUnder(g, free, z.room + kRound), kRound);
  glass::Heights to(g.size()), miss(g.size());
  tbb::parallel_for(size_t(0), g.size(), [&](size_t c) {
    const double x = g.x(int(c % g.nx)), y = g.y(int(c / g.nx)), d = front(x, y);
    const double out = whole(x, y) + z.room;
    to[c] = float(std::min<double>(pane ? back(x, y) : std::max(back(x, y), d + 12), free[c]));
    miss[c] = float(std::max(std::clamp(d + kEdge - to[c], -0.05, 0.05), std::clamp(out, -0.05, 0.05)));
  });
  CrossSection area(glass::contour(g, miss, 0));
  area = glass::oneRing(area.Offset(-0.1, JoinType::Round).Offset(0.1, JoinType::Round));
  if (!(area.Area() > 0.2)) return Manifold();
  const Along least = [&](double x, double y) { return glass::sample(g, to, x, y); };
  a.thick = a.thickness(area.ToPolygons(), least);
  return pour(area, a.fr(), front, {&g, &to}, 0.2);
}

// Its glass: from the outside of the car as thick as asked, a little smaller than the pocket.
void glazeNow(const Body& body, Lamp& a, const Sizes& z) {
  if (a.hole) {
    a.clear = fillHole(body, a, z);
    return;
  }
  const CrossSection pane = glass::largest(a.cs.Offset(-z.room, JoinType::Round));
  if (pane.IsEmpty()) return;
  a.clear = pour(pane, a.fr(), a.behind(0), a.behind(z.glass), 0.3), a.thick = a.thickness(pane.ToPolygons(), a.behind(z.glass));
}

/** glass::meshOf, for a large piece: there every triangle is looked at again after each nudge, here only those that moved and
 *  what lies about them. The mesh is the same. */
Mesh pieceOf(const Manifold& solid) {
  const manifold::MeshGL64 g = solid.GetMeshGL64();
  std::vector<uint32_t> up(g.NumVert());
  std::iota(up.begin(), up.end(), 0u);
  const auto root = [&](uint32_t v) {
    while (up[v] != v) v = up[v] = up[up[v]];
    return v;
  };
  const auto at = [&](size_t t, size_t k) { return uint32_t(g.triVerts[t + k]); };
  for (size_t t = 0; t < g.triVerts.size(); t += 3) up[root(at(t, 0))] = root(at(t, 1)), up[root(at(t, 1))] = root(at(t, 2));
  std::vector<uint32_t> count(up.size(), 0), place(up.size(), UINT32_MAX);
  for (size_t t = 0; t < g.triVerts.size(); t += 3) ++count[root(at(t, 0))];
  const uint32_t main = uint32_t(std::max_element(count.begin(), count.end()) - count.begin());
  Mesh out;
  for (size_t t = 0; t < g.triVerts.size(); t += 3) {
    if (root(at(t, 0)) != main) continue;
    for (size_t k = 0; k < 3; ++k) {
      const uint32_t v = at(t, k);
      if (place[v] == UINT32_MAX) {
        place[v] = uint32_t(out.pos.size() / 3);
        for (int c = 0; c < 3; ++c) out.pos.push_back(float(g.vertProperties[size_t(v) * g.numProp + c]));
      }
      out.idx.push_back(place[v]);
    }
  }
  const auto flagged = [](const std::vector<uint8_t>& hit) {
    std::vector<uint32_t> faces;
    for (size_t f = 0; f < hit.size(); ++f)
      if (hit[f]) faces.push_back(uint32_t(f));
    return faces;
  };
  std::vector<uint32_t> faces = flagged(crossingTriangles(out.pos, out.idx));
  std::vector<std::vector<uint32_t>> about(faces.empty() ? 0 : out.vertexCount());
  for (size_t e = 0; !about.empty() && e < out.idx.size(); ++e) about[out.idx[e]].push_back(uint32_t(e / 3));
  const auto boxOf = [](const Mesh& m, uint32_t f) {
    std::array<float, 6> b{INFINITY, INFINITY, INFINITY, -INFINITY, -INFINITY, -INFINITY};
    for (size_t c = 0; c < 3; ++c)
      for (size_t k = 0; k < 3; ++k) {
        const float x = m.pos[size_t(m.idx[size_t(f) * 3 + c]) * 3 + k];
        b[k] = std::min(b[k], x), b[k + 3] = std::max(b[k + 3], x);
      }
    return b;
  };
  std::mt19937 dice(7);
  for (int turn = 0; turn < 24 && !faces.empty(); ++turn) {
    Mesh trial = out;
    const double by = std::array<double, 4>{5e-4, 5e-5, 1e-3, 2e-3}[size_t(turn % 4)];
    std::vector<uint8_t> in(out.faceCount(), 0);
    std::vector<uint32_t> moved;
    for (const uint32_t f : faces) {
      for (int k = 0; k < 9; ++k) trial.pos[size_t(out.idx[size_t(f) * 3 + k / 3]) * 3 + k % 3] += float((double(dice()) / 2147483648.0 - 1) * by);
      for (size_t k = 0; k < 3; ++k)
        for (const uint32_t q : about[out.idx[size_t(f) * 3 + k]])
          if (!in[q]) in[q] = 1, moved.push_back(q);
    }
    // Nothing else crossed before, so only what moved can cross now: those, and all that their boxes touch. (And the triangle
    // that lies furthest out: how finely the corners are kept goes by that.)
    std::vector<std::array<float, 6>> boxes;
    for (const uint32_t f : moved) boxes.push_back(boxOf(trial, f));
    std::sort(boxes.begin(), boxes.end());
    float widest = 0;
    for (const auto& b : boxes) widest = std::max(widest, b[3] - b[0]);
    tbb::parallel_for(size_t(0), in.size(), [&](size_t f) {
      if (in[f]) return;
      const std::array<float, 6> b = boxOf(trial, uint32_t(f));
      for (auto it = std::lower_bound(boxes.begin(), boxes.end(), b[0] - widest - 1e-3f, [](const auto& p, float x) { return p[0] < x; }); it != boxes.end() && (*it)[0] <= b[3]; ++it)
        if ((*it)[3] >= b[0] && (*it)[1] <= b[4] && (*it)[4] >= b[1] && (*it)[2] <= b[5] && (*it)[5] >= b[2]) {
          in[f] = 1;
          break;
        }
    });
    size_t outer = 0;
    for (size_t e = 0; e < out.idx.size(); ++e) {
      const auto far = [&](size_t q) {
        const float* p = &trial.pos[size_t(out.idx[q]) * 3];
        return std::max({std::fabs(p[0]), std::fabs(p[1]), std::fabs(p[2])});
      };
      if (far(e) > far(outer)) outer = e;
    }
    in[outer / 3] = 1;
    Mesh some;
    some.pos = trial.pos;
    const std::vector<uint32_t> which = flagged(in);
    for (const uint32_t f : which) some.idx.insert(some.idx.end(), {out.idx[size_t(f) * 3], out.idx[size_t(f) * 3 + 1], out.idx[size_t(f) * 3 + 2]});
    std::vector<uint32_t> now = flagged(crossingTriangles(some.pos, some.idx));
    for (uint32_t& f : now) f = which[f];
    if (now.size() < faces.size()) out = std::move(trial), faces = std::move(now);
  }
  return out;
}
/** The same, kept for as long as the lamp and its glass stay as they are. */
void glaze(const Body& body, Lamp& a, const Sizes& z) {
  struct Glass {
    Mesh mesh;
    Lamp::Thick thick;
  };
  Key k;
  k << "glass" << a.mark << z.glass << z.room;
  const std::shared_ptr<const Glass> g = body.known.of<Glass>(k, size_t(4) << 20, [&] {
    glazeNow(body, a, z);
    if (a.clear.IsEmpty() || a.clear.Status() != Manifold::Error::NoError) return Glass();
    return Glass{pieceOf(a.clear), a.thick};
  });
  a.pane = std::shared_ptr<const Mesh>(g, &g->mesh), a.thick = g->thick;
}

// A round seat for a bought lens: its ring and its flat floor.
struct Seat {
  SimplePolygon ring;
  double floor = 0, front = 0;
};
std::optional<Seat> seatOf(const Lamp& a, const json& l, const Sizes& z) {
  const double r = sizeOf(l, "lens", 3, 0.5, 40) / 2 + z.lensRoom;
  if (r > a.round.r + 0.02) return std::nullopt;
  Seat s;
  s.ring = ringOf(r, a.round.mid.x, a.round.mid.y);
  const Face skin = a.behind(0);
  std::vector<double> rim;
  for (const vec2& q : s.ring) rim.push_back(skin(q.x, q.y));
  std::sort(rim.begin(), rim.end());
  s.floor = std::max(rim[rim.size() / 2] + z.lensDeep, rim.back() + 0.3), s.front = rim.front();
  return s;
}

// The thin edge that a pocket leaves of a lamp that stands proud, or that has a groove round it: where less than a printed
// line stays between the pocket and the open air beside it, it goes, as deep as that is so. area: the pocket's; floor: how
// deep it is. A rim that only slopes away from the pocket is no thin edge, however sharp its corner: it is wide enough a hair
// further down. (Taken for one, the facets of a round lamp are cut here and there, and stay as a row of teeth.)
std::optional<Manifold> edgeOf(const Body& body, const Lamp& a, const CrossSection& area, const Along& floor) {
  constexpr double kThin = 0.3, kStep = 0.05, kSlope = 0.4, kLow = 0.16, kGap = 1.0;
  const Polygons in = area.ToPolygons();
  if (in.empty()) return std::nullopt;
  const SimplePolygon ring = glass::spaced(in[0], 0.12);
  const size_t n = ring.size();
  const Face skin = a.behind(0);
  const Lines* by = a.lines(body, a.fr().w);
  std::vector<vec2> way(n);
  std::vector<double> deep(n, 0), broad(n, 0);
  tbb::parallel_for(size_t(0), n, [&](size_t i) {
    const vec2 p = ring[(i + n - 1) % n], q = ring[(i + 1) % n], e = q - p;
    const double l = std::max(1e-9, std::hypot(e.x, e.y));
    way[i] = {e.y / l, -e.x / l};
    const double top = skin(ring[i].x, ring[i].y) - 1, end = floor(ring[i].x, ring[i].y);
    // Where the air begins beside it at every depth, from the front in.
    std::vector<Body::Runs> runs;
    for (double s = kStep / 2; s < kThin; s += kStep) runs.push_back(body.runs(a.fr(), ring[i].x + s * way[i].x, ring[i].y + s * way[i].y, top + 1, by));
    double solid = -kInf, tip = kInf, first = 0, last = 0, wide = kInf;
    for (double d = top; d < end; d += 0.04) {
      size_t k = 0;
      while (k < runs.size() && std::any_of(runs[k].begin(), runs[k].end(), [&](const auto& r) { return r.first <= d && r.second > d; })) ++k;
      if (k == runs.size()) {
        wide = d;
        break;
      }
      if (k == 0) continue;
      if (!std::isfinite(tip)) tip = d, first = k * kStep;
      last = k * kStep, broad[i] = std::max(broad[i], (k + 0.5) * kStep), solid = d;
    }
    // (on a slope it comes to its full width step by step; a wall beside a groove is as wide all the way, and then ends)
    if (std::isfinite(wide) && last > kThin - 1.5 * kStep) last = kThin;
    const double high = std::isfinite(wide) ? wide - tip : solid - tip + 0.04;
    if (!(solid > -kInf) || high < kLow - 1e-6 || last - first > kSlope * high + 0.3 * kStep) broad[i] = 0;
    else deep[i] = std::min(end, solid + 0.04);
  });
  // (evened out along the edge: a short gap in it between two thin spots goes too, as deep and as wide as those)
  std::vector<uint8_t> on(n, 0);
  for (size_t i = 0; i < n; ++i) on[i] = broad[i] > 0;
  const std::vector<uint8_t> thin = on;
  for (size_t i = 0; i < n; ++i) {
    if (!thin[i] || thin[(i + 1) % n]) continue;
    size_t many = 0;
    double along = 0;
    for (size_t k = i; many < n && along < kGap; ++many, k = (k + 1) % n) {
      const vec2 e = ring[(k + 1) % n] - ring[k];
      along += std::hypot(e.x, e.y);
      if (thin[(k + 1) % n]) break;
    }
    const size_t j = (i + many + 1) % n;
    if (!(along < kGap) || !thin[j]) continue;
    for (size_t k = 1; k <= many; ++k) {
      const size_t at = (i + k) % n;
      const double f = double(k) / double(many + 1);
      on[at] = 1, broad[at] = std::max(broad[i], broad[j]), deep[at] = deep[i] * (1 - f) + deep[j] * f;
    }
  }
  Polygons parts;
  std::vector<std::array<double, 3>> known;  // where, and how deep
  for (size_t i = 0; i < n; ++i) {
    const size_t j = (i + 1) % n;
    if (!on[i] && !on[j]) continue;
    if (on[i]) known.push_back({ring[i].x, ring[i].y, deep[i]});
    const double p = std::max(broad[i], broad[j]);
    parts.push_back({{ring[i].x - 0.05 * way[i].x, ring[i].y - 0.05 * way[i].y}, {ring[i].x + p * way[i].x, ring[i].y + p * way[i].y}, {ring[j].x + p * way[j].x, ring[j].y + p * way[j].y}, {ring[j].x - 0.05 * way[j].x, ring[j].y - 0.05 * way[j].y}});
  }
  if (known.size() < 2) return std::nullopt;
  const CrossSection band = CrossSection(parts).Offset(0.03, JoinType::Round);
  const Along to = [&](double x, double y) {
    double best = kInf, d = 0;
    for (const auto& k : known)
      if (const double e = std::hypot(k[0] - x, k[1] - y); e < best) best = e, d = k[2];
    return d;
  };
  return straight(band.ToPolygons(), a.fr(), [&](double x, double y) { return std::min(skin(x, y) - 1, to(x, y) - 0.1); }, to);
}

/** What came of an LED in a lamp. */
struct Told {
  Placed at;
  Fit fit;
};
/** All that is added and cut for one lamp, with its notes. twin: the same lamp on the other side of the car, or none.
 *  build: false to know what would come of it only. */
Told plan(const Body& body, Lamp& a, const Lamp* twin, const json& l, const Sizes& z, bool build = true) {
  Told told;
  const glass::Frame& fr = a.fr();
  const auto say = [&](const char* what) {
    if (std::find(a.notes.begin(), a.notes.end(), what) == a.notes.end()) a.notes.push_back(what);
  };
  // (left as it is, for this reason)
  const auto stop = [&](const char* what) {
    a.adds.clear(), a.subs.clear(), a.ways.clear(), a.box = a.room = a.bore = a.holder = a.pocket = a.seat = Manifold(), a.see = 0, a.lit = nullptr;
    say(what);
  };
  const auto add = [&](Manifold m) {
    if (!m.IsEmpty()) a.adds.push_back(std::move(m));
  };
  const auto sub = [&](const Polygons& area, const glass::Frame& f, const Along& front, const Along& back) {
    if (build) a.subs.push_back(straight(area, f, front, back));
  };
  const Face skin = a.behind(0);
  const Along before = [skin](double x, double y) { return skin(x, y) - 1.2; };
  const Polygons whole = a.cs.ToPolygons();
  const auto edge = [&](const Along& floor) {
    if (!build) return;
    if (std::optional<Manifold> m = edgeOf(body, a, a.cs, floor)) a.subs.push_back(std::move(*m));
  };
  // What lies behind the lamp, as far as `by` round it and `deepest` behind its outside.
  std::optional<Behind> behind;
  const std::string& make = a.make;
  const bool lit = make == "glassled" || make == "led" || make == "glow";
  const bool all = lit && flagOf(l, "whole", false) && !a.byHand && !a.solid;  // the whole lamp glows
  const auto wider = [&](double by) { return a.cs.Offset(by, JoinType::Round).ToPolygons(); };
  const auto look = [&](double by, double deepest) {
    const Behind::Kind kind = all ? Behind::Box : Behind::Wall;
    Key k;
    k << "behind" << a.mark << by << deepest << double(kind) << double(build) << body.withOthers();
    behind = *body.known.of<Behind>(k, size_t(2) << 20, [&] { return Behind(body, a.lines(body, fr.w), a.shade(body), fr, wider(by), skin, deepest, kind, !build); });
  };
  // Where hardly any wall is left behind a floor and none can be added: too thin to print. All of it: the lamp is left as it
  // is. A part of it: that goes. Told too when it is there, but a good deal thinner than asked.
  const auto thin = [&](const CrossSection& area, const Along& floor, bool ledge, CrossSection& gone) {
    const Edge in(area.ToPolygons());
    gone = behind->flimsy(area, in, floor);
    if (gone.Area() > 0.4 * area.Area()) return true;
    if (!ledge && !gone.IsEmpty()) say("thin");
    if (behind->weak(in, floor, std::min(0.6 * z.wall, kPrints)) > 0.05) say("thin");
    return false;
  };
  if (make == "paint" || make == "leave") return told;
  if (a.bed && lit) {
    // A hollow with a floor: the LED shines in through that. (A glass fills the hollow, so no pocket is cut for it.)
    Lamp b = *a.bed;
    b.id = a.id, b.name = a.name, b.make = make == "glow" ? "glow" : "led", b.notes = a.notes;
    json as = l;
    as["whole"] = false;
    told = plan(body, b, twin && twin->bed ? &*twin->bed : nullptr, as, z, build);
    a.adds = std::move(b.adds), a.subs = std::move(b.subs), a.ways = std::move(b.ways), a.bore = b.bore, a.holder = b.holder, a.lit = b.lit, a.notes = b.notes;
    return told;
  }
  if (make == "dent" || make == "line") {
    if (a.hole) return stop("hole"), told;
    CrossSection area = a.cs;
    if (make == "line") area = a.cs - a.cs.Offset(-z.line, JoinType::Round);
    if (!a.solid) look(0.3, z.dent + z.wall), add(behind->wall(wider(0.3), a.behind(z.dent + z.wall), nullptr, build));
    sub(area.ToPolygons(), fr, before, a.behind(z.dent)), edge(a.behind(z.dent));
    return told;
  }
  if (make == "lens") {
    if (a.hole) return stop("hole"), told;
    const std::optional<Seat> seat = seatOf(a, l, z);
    if (!seat) return stop("lens"), told;
    const double floor = seat->floor;
    const Along flat = [floor](double, double) { return floor; };
    if (!a.solid) {
      look(0.6, floor - seat->front + z.wall), add(behind->wall(CrossSection(seat->ring).Offset(0.6, JoinType::Round).ToPolygons(), [&](double, double) { return floor + z.wall; }, nullptr, build));
      CrossSection gone;
      if (thin(CrossSection(seat->ring), flat, false, gone)) return stop("thin"), told;
      if (!gone.IsEmpty()) sub(gone.ToPolygons(), fr, [&](double, double) { return floor - 0.1; }, [&](double x, double y) { return behind->through(x, y, floor, kPast); });
    }
    sub({seat->ring}, fr, before, flat);
    return told;
  }
  const bool glazed = make == "glass" || make == "glassled";
  if (a.hole) return stop("hole"), told;
  const CrossSection inner = a.cs.Offset(-z.ledge, JoinType::Round);
  const double floorAt = floorFor(make, all, z);
  if (!a.solid && (glazed || all)) look(std::max(0.6, all ? z.holder : 0), std::max(z.deep() + z.wall, all ? floorAt + z.holder : 0));
  if (glazed) {
    const Face floor = a.behind(z.deep());
    if (!a.solid) add(behind->wall(wider(0.6), a.behind(z.deep() + z.wall), nullptr, build));
    if (build && !a.pocket.IsEmpty()) a.subs.push_back(a.pocket);  // (the very one, made before)
    else sub(whole, fr, before, floor);
    edge(floor);
    CrossSection gone;
    if (!a.solid && thin(a.cs, floor, true, gone)) return stop("thin"), told;
    const Along least = a.behind(z.deep() + z.wall), from = a.behind(z.deep() - 0.1);
    if (make == "glass") {
      if (a.solid) return say("solid"), told;
      CrossSection open = behind->passes(behind->shut(inner), floor, std::min(z.wall, 1.0));
      if (!gone.IsEmpty()) {
        say("ledge");
        open = ((open + gone).Offset(0.3, JoinType::Round).Offset(-0.3, JoinType::Round)) ^ a.cs;
      }
      a.see = open.Area() / a.cs.Area();
      if (open.Area() > 0.05) {
        sub(open.ToPolygons(), fr, from, [&](double x, double y) { return behind->through(x, y, least(x, y), kPast); });
        if (build) a.ways.push_back(straight(open.ToPolygons(), fr, from, [&](double x, double y) { return least(x, y) + 2; }));
      }
      // (a lamp so narrow that the ledge fills it, or with no way behind it: one does not see through its glass)
      if (a.see < 0.03) say("shut");
      return told;
    }
    if (!gone.IsEmpty()) say("ledge"), sub(gone.ToPolygons(), fr, from, [&](double x, double y) { return behind->through(x, y, floor(x, y), kPast); });
  }
  // The LED.
  const Led led(partOf(l, "led"));
  const bool fromFront = a.solid || (make == "led" && !all && textOf(l, "back", "open") == "closed");
  if (make == "glow" && a.solid) return told.fit.verdict = "no", told.fit.why = "solid", stop("glow"), told;
  told.at = placeLed(body, a, twin, led, z, floorAt, textOf(l, "aim", "ahead"), numOf(l, "tilt", 0), fromFront, all && make == "glassled" ? z.ledge : 0, all);
  told.fit = judge(told.at, led, z, a.solid, a.byHand);
  const Placed& p = told.at;
  const auto no = [&](const char* why) {
    told.fit.verdict = "no", told.fit.why = why;
    say(why);
  };
  if (p.turned) say("sideways");
  if (told.fit.verdict == "no") return no(told.fit.why == "wide" ? "wide" : told.fit.why == "off" ? "off" : "behind"), told;
  // (where this line of the LED meets the outside)
  const auto near = [&](double x, double y) { return meets(a, p.fr, x, y, skin, 0); };
  const double seat = fromFront ? p.tip + led.length : p.tip + led.length - led.collarLong;
  const double back = seat + (fromFront && !a.solid ? 0.8 : 0);
  std::optional<Behind> along;
  if (!a.solid) {
    const Polygons area{ringOf(p.r + z.holder)};
    const double deepest = std::max(back, p.wallOut) + 1;
    Key k;
    k << "along" << a.mark << p.fr.o << p.fr.w << p.r + z.holder << deepest << body.withOthers();
    along = *body.known.of<Behind>(k, size_t(200) << 10, [&] { return Behind(body, a.lines(body, p.fr.w), a.shade(body), p.fr, area, near, deepest, Behind::Holder); });
    // (what holds the LED of a box stands far behind the lamp: seen through a window or from above, there is no box)
    if (all && along->shows) return no("shows"), told;
  }
  double from = 0;  // where a box begins
  if (all) {
    // A box behind the lamp that its light fills: walls round it, a back with the LED's hole. Where its walls have to stop
    // (one would see them, or a wheel is in the way) it is less deep, so that it is closed all round and keeps a wall to the
    // outside of the car beside it (the skin over a tail). Too little of it left: no box. The pocket for a glass stays.
    from = make == "glassled" ? z.deep() - 0.1 : z.skin;
    const Face floor = a.behind(floorAt), start = a.behind(make == "led" ? 0 : from);
    Behind::Got got;
    Manifold walls = behind->wall(wider(z.holder), a.behind(floorAt + z.holder), &got, build);
    const CrossSection area = make == "glassled" ? inner : a.cs;
    const glass::Grid& g = behind->grid();
    const glass::Heights boxed = behind->within(behind->keep(whole, start, floor, kPrints), 0.8 * z.holder);
    const Polygons core = behind->without(area, [&](size_t c) { return boxed[c] < start(g.x(int(c % g.nx)), g.y(int(c / g.nx))) + 0.3; }).ToPolygons();
    const double full = behind->mean(area.ToPolygons(), [&](size_t c) {
      const double x = g.x(int(c % g.nx)), y = g.y(int(c / g.nx)), s = start(x, y);
      return std::clamp((boxed[c] - s) / std::max(0.1, floor(x, y) - s), 0.0, 1.0);
    });
    if (full < 0.6 || core.empty()) return no(got.seen > got.met ? "shows" : "behind"), told;
    add(std::move(walls));
    if (build) {
      if (make == "led") sub(whole, fr, before, a.behind(0.1)), edge(floor);
      a.box = straight(core, fr, start, [&](double x, double y) { return glass::sample(g, boxed, x, y); });
      a.room = straight(wider(z.holder), fr, skin, a.behind(floorAt + z.holder));
    }
  }
  if (told.fit.deep > 8 && !a.byHand) say("deep");
  if (p.thin < std::min(kPrints, 0.6 * z.holder)) say("holder");
  if (!a.solid) {
    const Polygons area{ringOf(p.r + z.holder)};
    if (along->shows) say("seen");
    Behind::Got got;
    add(along->wall(area, [&](double, double) { return back; }, &got, build));
    if (got.rim < 0.92) say("holder");
  }
  if (!build) return told;
  a.lit = {{"tip", p.fr.at(0, 0, p.tip)}, {"dir", p.fr.w}};
  a.holder = straight({ringOf(p.r + z.holder)}, p.fr, [&](double, double) { return p.tip; }, [&](double, double) { return back; });
  // The hole: from the floor of the pocket (or the outside, or under its thin skin) to the holder's end.
  const double under = all ? std::max(0.2, from + 0.2) : make == "led" ? 0 : make == "glow" ? z.skin : z.deep() - 0.2;
  const Face top = a.behind(under);
  const Along start = [&](double x, double y) { return meets(a, p.fr, x, y, top, under) - (make == "led" && !all ? 1.2 : 0); };
  a.subs.push_back(straight({ringOf(p.r)}, p.fr, start, [&](double, double) { return seat + (fromFront ? 0 : 0.05); }));
  a.bore = a.subs.back();
  // (the way the LED comes in)
  if (!a.solid && !fromFront) {
    a.ways.push_back(straight({ringOf(led.collar / 2 + z.ledRoom)}, p.fr, [&](double, double) { return seat; }, [&](double, double) { return seat + led.length + 2; }));
    for (Manifold& m : a.adds) m -= a.ways.back();
    a.bore += a.ways.back();
  }
  a.holder += a.bore;
  if (fromFront && !a.solid) {
    const double off = std::min(1.27, led.d * 0.3);
    a.subs.push_back(straight({ringOf(0.45, -off, 0, 24), ringOf(0.45, off, 0, 24)}, p.fr, [&](double, double) { return seat - 0.1; }, [&](double, double) { return std::max(back, p.wallOut) + kPast; }));
  } else if (!a.solid && p.wallOut > seat - 0.05) {
    // The wall is thicker than the LED is long: a wider way behind it, for its collar.
    a.subs.push_back(straight({ringOf(led.collar / 2 + z.ledRoom)}, p.fr, [&](double, double) { return seat; }, [&](double x, double y) { return along->through(x, y, seat, kPast); }));
  }
  return told;
}

// ---------------------------------------------------------------- lamps beside each other

// The outline of a solid as one looks along a frame's w.
CrossSection shadowOf(const Manifold& m, const glass::Frame& fr) {
  manifold::mat3x4 t;
  for (int k = 0; k < 3; ++k) t[k] = {fr.u[k], fr.v[k], fr.w[k]};
  t[3] = {-dot(fr.o, fr.u), -dot(fr.o, fr.v), -dot(fr.o, fr.w)};
  return CrossSection(m.Transform(t).Project());
}
bool reaches(const Manifold& a, const Manifold& b, double least) { return !a.IsEmpty() && !b.IsEmpty() && a.BoundingBox().DoesOverlap(b.BoundingBox()) && (a ^ b).Volume() > least; }

/** Two pockets side by side keep a wall between them that prints: the one that loses the least of itself gives way there, glass
 *  only to glass. They are cut each along its own way, so they may meet deeper in. A lamp that lies on another one is left out: 1 in
 *  the answer. kept: what lies under tape. build: false when nothing is cut: a pocket is only made where it may meet another. */
std::vector<uint8_t> settle(const Body& body, std::vector<Lamp>& lamps, const std::vector<const json*>& todo, const Sizes& z, const Manifold& kept, bool build = true) {
  const size_t n = lamps.size();
  std::vector<uint8_t> out(n, 0);
  const auto rank = [](const Lamp& a) { return a.off || a.hole ? 9 : a.make == "glass" || a.make == "glassled" ? 0 : a.make == "lens" ? 1 : a.make == "dent" || a.make == "line" ? 2 : 9; };
  const auto make = [&](size_t i) {
    Lamp& a = lamps[i];
    a.pocket = a.seat = Manifold();
    CrossSection area = a.cs;
    Along floor, deeper;
    if (rank(a) == 1) {
      const std::optional<Seat> s = seatOf(a, *todo[i], z);
      if (!s) return;
      area = CrossSection(s->ring);
      floor = [d = s->floor](double, double) { return d; }, deeper = [d = s->floor + kApart](double, double) { return d; };
    } else {
      const double d = rank(a) == 0 ? z.deep() : z.dent;
      floor = a.behind(d), deeper = a.behind(d + kApart);
    }
    const Face skin = a.behind(0);
    const Along before = [skin](double x, double y) { return skin(x, y) - 1.2; };
    Key k;
    k << "pocket" << a.mark << a.glassed << area.ToPolygons() << double(rank(a)) << z.deep() << z.dent << z.lensDeep;
    std::tie(a.pocket, a.seat) = *body.known.of<std::pair<Manifold, Manifold>>(k, size_t(2) << 20, [&] {
      std::pair<Manifold, Manifold> two;
      tbb::parallel_invoke([&] { two.first = straight(area.ToPolygons(), a.fr(), before, floor); }, [&] { two.second = straight(area.Offset(kApart, JoinType::Round).ToPolygons(), a.fr(), before, deeper); });
      return two;
    });
  };
  // (as far as any of it can lie: two that are not near each other never meet)
  std::vector<manifold::Box> room(n);
  std::vector<uint8_t> needs(n, build);
  for (size_t i = 0; i < n; ++i)
    if (rank(lamps[i]) < 9) room[i] = lamps[i].space(kApart, std::max({z.deep(), z.dent, z.lensDeep + 0.3}) + kApart);
  const auto near = [&](size_t i, size_t j) { return rank(lamps[i]) < 9 && rank(lamps[j]) < 9 && room[i].DoesOverlap(room[j]); };
  for (size_t i = 0; i < n; ++i)
    for (size_t j = i + 1; j < n; ++j)
      if (near(i, j)) needs[i] = needs[j] = 1;
  tbb::parallel_for(size_t(0), n, [&](size_t i) {
    if (needs[i] && rank(lamps[i]) < 9) make(i);
  }, tbb::simple_partitioner());
  // (one under tape is not cut, so nothing gives way to it)
  for (size_t i = 0; i < n; ++i)
    if (!kept.IsEmpty() && !flagOf(*todo[i], "overTape", false) && reaches(lamps[i].pocket, kept, 0)) lamps[i].pocket = lamps[i].seat = Manifold();
  for (size_t i = 0; i < n; ++i)
    for (size_t j = i + 1; j < n; ++j) {
      if (out[i] || out[j] || !near(i, j) || !reaches(lamps[i].pocket, lamps[j].seat, 1e-4)) continue;
      const auto loss = [&](size_t a, size_t b) { return shadowOf(lamps[a].pocket ^ lamps[b].seat, lamps[a].fr()); };
      const CrossSection li = loss(i, j), lj = loss(j, i);
      const double si = li.Area() / lamps[i].cs.Area(), sj = lj.Area() / lamps[j].cs.Area();
      const int ri = rank(lamps[i]), rj = rank(lamps[j]);
      const size_t a = ri != rj ? (ri > rj ? i : j) : si < sj - 1e-3 ? i : j, b = a == i ? j : i;
      Lamp& give = lamps[a];
      const CrossSection rest = glass::oneRing((give.cs - (a == i ? li : lj).Offset(0.02, JoinType::Round)).Offset(-0.15, JoinType::Round).Offset(0.15, JoinType::Round) ^ give.cs);
      if (rank(give) == 1 || rest.Area() < 0.5 * give.cs.Area()) {
        out[a] = 1, give.pocket = give.seat = Manifold();
        if (a == i) break;
        continue;
      }
      (void)b;
      give.outlined(rest);
      make(a);
    }
  return out;
}

/** The same where nothing is cut and no tape lies: kept. */
std::vector<uint8_t> settled(const Body& body, std::vector<Lamp>& lamps, const std::vector<const json*>& todo, const Sizes& z) {
  Key k;
  k << "settled" << z.deep() << z.glass << z.dent << z.lensDeep << z.lensRoom;
  for (size_t i = 0; i < lamps.size(); ++i) k << lamps[i].mark << double(lamps[i].off) << lamps[i].make << (lamps[i].make == "lens" ? sizeOf(*todo[i], "lens", 3, 0.5, 40) : 0);
  struct Done {
    std::vector<uint8_t> out;
    std::vector<std::optional<CrossSection>> gave;
  };
  const std::shared_ptr<const Done> d = body.known.of<Done>(k, size_t(100) << 10, [&] {
    std::vector<Lamp> now = lamps;
    Done o;
    o.out = settle(body, now, todo, z, Manifold(), false), o.gave.resize(now.size());
    for (size_t i = 0; i < now.size(); ++i)
      if (now[i].mark != lamps[i].mark) o.gave[i] = now[i].cs;
    return o;
  });
  for (size_t i = 0; i < lamps.size(); ++i)
    if (d->gave[i]) lamps[i].outlined(*d->gave[i]);
  return d->out;
}

// The lamp on the other side of the car, among those asked: its middle is where this one's is in a mirror, and it is as large.
void pairUp(std::vector<Lamp>& lamps) {
  const auto middle = [](const Lamp& a) { return a.fr().at(a.round.mid.x, a.round.mid.y, a.behind(0)(a.round.mid.x, a.round.mid.y)); };
  for (size_t i = 0; i < lamps.size(); ++i)
    for (size_t j = 0; j < lamps.size() && lamps[i].twin < 0; ++j) {
      if (i == j || lamps[i].off || lamps[j].off || lamps[i].byHand != lamps[j].byHand) continue;
      const V3 p = middle(lamps[i]), q = middle(lamps[j]);
      if (std::hypot(p[0] - q[0], p[1] + q[1], p[2] - q[2]) < 0.5 && std::fabs(p[1]) > 0.5 && std::fabs(lamps[i].cs.Area() / lamps[j].cs.Area() - 1) < 0.1) lamps[i].twin = int(j);
    }
}


// ---------------------------------------------------------------- the cut, near the lamps only
// Only the triangles near a lamp go to the exact solid library; every other one stays as it is, to the last bit. The piece
// taken out is closed by walls that run straight away from the lamp and meet far off, so it is a solid that is the same
// as the car wherever the lamp's tools reach.

// Every edge has its opposite. (Two parts may share one.)
bool closedMesh(const std::vector<uint32_t>& idx) {
  std::vector<uint64_t> to(idx.size()), fro(idx.size());
  tbb::parallel_for(size_t(0), idx.size(), [&](size_t e) {
    const uint64_t a = idx[e], b = idx[size_t(nextEdge(int(e)))];
    to[e] = a << 32 | b, fro[e] = b << 32 | a;
  });
  tbb::parallel_invoke([&] { tbb::parallel_sort(to.begin(), to.end()); }, [&] { tbb::parallel_sort(fro.begin(), fro.end()); });
  return to == fro;
}
double volumeOf(const Mesh& m) {
  return tbb::parallel_reduce(tbb::blocked_range<size_t>(0, m.faceCount()), 0.0, [&](const tbb::blocked_range<size_t>& r, double v) {
    for (size_t f = r.begin(); f != r.end(); ++f) {
      const float *a = &m.pos[size_t(m.idx[f * 3]) * 3], *b = &m.pos[size_t(m.idx[f * 3 + 1]) * 3], *c = &m.pos[size_t(m.idx[f * 3 + 2]) * 3];
      v += dot({a[0], a[1], a[2]}, cross({b[0], b[1], b[2]}, {c[0], c[1], c[2]})) / 6;
    }
    return v;
  }, std::plus<double>());
}
// The body as one closed solid with a corner only once at each place; empty when it is none.
std::optional<Mesh> closedOf(const Mesh& mesh) {
  if (closedMesh(mesh.idx)) {
    if (volumeOf(mesh) > 0) return mesh;
    return std::nullopt;
  }
  const Manifold m = glass::solidOf(mesh);  // (joins what lies on each other)
  if (m.IsEmpty()) return std::nullopt;
  const manifold::MeshGL64 g = m.GetMeshGL64();
  Mesh o;
  for (size_t v = 0; v < g.NumVert(); ++v)
    for (int k = 0; k < 3; ++k) o.pos.push_back(float(g.vertProperties[v * g.numProp + k]));
  o.idx.assign(g.triVerts.begin(), g.triVerts.end());
  return o;
}
// How often a closed surface goes round a point.
template <typename At>
double turnsRound(size_t faces, const At& corner, const V3& p) {
  return tbb::parallel_reduce(tbb::blocked_range<size_t>(0, faces), 0.0, [&](const tbb::blocked_range<size_t>& r, double sum) {
    for (size_t f = r.begin(); f != r.end(); ++f) {
      V3 q[3];
      double l[3];
      for (int k = 0; k < 3; ++k) {
        const V3 c = corner(f, k);
        q[k] = {c[0] - p[0], c[1] - p[1], c[2] - p[2]}, l[k] = std::sqrt(dot(q[k], q[k]));
      }
      sum += std::atan2(dot(q[0], cross(q[1], q[2])), l[0] * l[1] * l[2] + dot(q[0], q[1]) * l[2] + dot(q[1], q[2]) * l[0] + dot(q[2], q[0]) * l[1]);
    }
    return sum;
  }, std::plus<double>()) / (2 * kPi);
}

struct Job {
  manifold::Box box;                  // all its tools lie in it
  std::vector<Manifold> adds, subs;
  std::vector<uint32_t> faces;        // the triangles near it
  Mesh made;                          // what comes in their place
  std::vector<uint8_t> edge;          // its corners that belong to the rest of the body too
  bool good = false;
  int crumbs = 0;
};
using Spot = std::array<float, 3>;

// The same triangles always in the same order, by where they are: the exact cut hands them out as its threads come by, and
// a later step may name triangles by their number.
void inOrder(Mesh& m) {
  const auto spot = [&](uint32_t v) { return Spot{m.pos[size_t(v) * 3], m.pos[size_t(v) * 3 + 1], m.pos[size_t(v) * 3 + 2]}; };
  struct Tri {
    std::array<Spot, 3> p;
    std::array<uint32_t, 3> v;
  };
  std::vector<Tri> t(m.faceCount());
  tbb::parallel_for(size_t(0), t.size(), [&](size_t f) {
    std::array<uint32_t, 3> v{m.idx[f * 3], m.idx[f * 3 + 1], m.idx[f * 3 + 2]};
    int first = 0;
    for (int k = 1; k < 3; ++k)
      if (spot(v[k]) < spot(v[first])) first = k;
    for (int k = 0; k < 3; ++k) t[f].v[k] = v[(first + k) % 3], t[f].p[k] = spot(t[f].v[k]);
  });
  std::sort(t.begin(), t.end(), [](const Tri& a, const Tri& b) { return a.p < b.p; });
  std::vector<uint32_t> to(m.vertexCount(), UINT32_MAX);
  Mesh o;
  for (const Tri& q : t)
    for (int k = 0; k < 3; ++k) {
      if (to[q.v[k]] == UINT32_MAX) to[q.v[k]] = uint32_t(o.pos.size() / 3), o.pos.insert(o.pos.end(), q.p[k].begin(), q.p[k].end());
      o.idx.push_back(to[q.v[k]]);
    }
  m = std::move(o);
}

// The piece of the body near a lamp, cut.
void cutNear(const Mesh& mesh, Job& job, int& crumbs) {
  const vec3 mid = (job.box.min + job.box.max) / 2.0;
  const V3 c{mid.x, mid.y, mid.z};
  const double near = std::hypot(job.box.max.x - mid.x, job.box.max.y - mid.y, job.box.max.z - mid.z);
  // Its corners by their own numbers, and the edges it shares with the rest of the body.
  std::vector<uint32_t> corners;
  for (const uint32_t f : job.faces)
    for (int k = 0; k < 3; ++k) corners.push_back(mesh.idx[size_t(f) * 3 + k]);
  std::vector<uint32_t> tri = corners;
  tbb::parallel_sort(corners.begin(), corners.end());
  corners.erase(std::unique(corners.begin(), corners.end()), corners.end());
  tbb::parallel_for(size_t(0), tri.size(), [&](size_t i) { tri[i] = uint32_t(std::lower_bound(corners.begin(), corners.end(), tri[i]) - corners.begin()); });
  const auto place = [&](uint32_t v) {
    const float* p = &mesh.pos[size_t(corners[v]) * 3];
    return V3{p[0], p[1], p[2]};
  };
  using Edge = std::pair<uint32_t, uint32_t>;
  // (an edge without its opposite)
  const auto rims = [](const std::vector<uint32_t>& t) {
    std::vector<uint64_t> to(t.size()), fro(t.size());
    for (size_t e = 0; e < t.size(); ++e) {
      const uint64_t a = t[e], b = t[size_t(nextEdge(int(e)))];
      to[e] = a << 32 | b, fro[e] = b << 32 | a;
    }
    tbb::parallel_sort(to.begin(), to.end()), tbb::parallel_sort(fro.begin(), fro.end());
    std::vector<uint64_t> only;
    std::set_difference(to.begin(), to.end(), fro.begin(), fro.end(), std::back_inserter(only));
    std::vector<Edge> out;
    for (const uint64_t e : only) out.push_back({uint32_t(e >> 32), uint32_t(e)});
    return out;
  };
  const std::vector<Edge> rim = rims(tri);
  const uint32_t own = uint32_t(corners.size());
  manifold::MeshGL64 gl;
  gl.numProp = 3;
  for (uint32_t v = 0; v < own; ++v) {
    const V3 p = place(v);
    gl.vertProperties.insert(gl.vertProperties.end(), p.begin(), p.end());
  }
  gl.triVerts.assign(tri.begin(), tri.end());
  if (!rim.empty()) {
    double far = 20 * near;
    for (const Edge& e : rim) {
      const V3 p = place(e.first);
      far = std::max(far, 2 * std::hypot(p[0] - c[0], p[1] - c[1], p[2] - c[2]));
    }
    std::map<uint32_t, uint32_t> out;  // a corner on the rim -> the same, far away
    std::vector<V3> ways;
    for (const Edge& e : rim) {
      if (!out.try_emplace(e.first, own + uint32_t(ways.size())).second) continue;
      const V3 p = place(e.first), d = unit({p[0] - c[0], p[1] - c[1], p[2] - c[2]});
      ways.push_back(d);
      for (int k = 0; k < 3; ++k) gl.vertProperties.push_back(c[k] + d[k] * far);
    }
    // They all meet in one point as far away, chosen so that no wall to it comes near the lamp.
    const auto distance = [&](const V3& a, const V3& b, const V3& t) {
      double best = kInf;
      for (int i = 0; i <= 12; ++i)
        for (int j = 0; i + j <= 12; ++j) {
          const double u = i / 12.0, v = j / 12.0, w = 1 - u - v;
          best = std::min(best, std::hypot(a[0] * u + b[0] * v + t[0] * w, a[1] * u + b[1] * v + t[1] * w, a[2] * u + b[2] * v + t[2] * w));
        }
      return best * far;
    };
    V3 top{};
    double most = -1;
    for (int i = -1; i <= 1; ++i)
      for (int j = -1; j <= 1; ++j)
        for (int k = -1; k <= 1; ++k) {
          if (!i && !j && !k) continue;
          const V3 t = unit({i + 0.013, j + 0.027, k + 0.041});
          double least = kInf;
          for (const Edge& e : rim) {
            least = std::min(least, distance(ways[out.at(e.first) - own], ways[out.at(e.second) - own], t));
            if (least <= most) break;
          }
          if (least > most) most = least, top = t;
        }
    if (most < 3 * near) return;
    const uint32_t apex = uint32_t(gl.vertProperties.size() / 3);
    for (int k = 0; k < 3; ++k) gl.vertProperties.push_back(c[k] + top[k] * far);
    for (const Edge& e : rim) {
      const uint32_t a = e.first, b = e.second, A = out.at(a), B = out.at(b);
      for (const uint32_t v : {b, a, A, b, A, B, B, A, apex}) gl.triVerts.push_back(v);
    }
    // Inside and outside have to be the car's own near the lamp: a shell round it all, inside out or not, where they are not.
    const V3 spot{c[0] + 0.0137 * near, c[1] - 0.0211 * near, c[2] + 0.0173 * near};
    const double car = turnsRound(mesh.faceCount(), [&](size_t f, int k) {
      const float* p = &mesh.pos[size_t(mesh.idx[f * 3 + k]) * 3];
      return V3{p[0], p[1], p[2]};
    }, spot);
    const double here = turnsRound(gl.triVerts.size() / 3, [&](size_t f, int k) {
      const double* p = &gl.vertProperties[size_t(gl.triVerts[f * 3 + k]) * 3];
      return V3{p[0], p[1], p[2]};
    }, spot);
    const int miss = int(std::lround(car - here));
    if (std::fabs(car - here - miss) > 0.05 || std::abs(miss) > 8) return;
    for (int n = 0; n < std::abs(miss); ++n) {
      const uint32_t at = uint32_t(gl.vertProperties.size() / 3);
      const double r = far * (4 + n);
      for (int q = 0; q < 8; ++q)
        for (int k = 0; k < 3; ++k) gl.vertProperties.push_back(c[k] + (q >> k & 1 ? r : -r));
      for (const auto& t : std::array<std::array<uint32_t, 3>, 12>{{{0, 2, 1}, {1, 2, 3}, {4, 5, 6}, {5, 7, 6}, {0, 1, 4}, {1, 5, 4}, {2, 6, 3}, {3, 6, 7}, {0, 4, 2}, {2, 4, 6}, {1, 3, 5}, {3, 7, 5}}})
        for (int k = 0; k < 3; ++k) gl.triVerts.push_back(at + t[miss > 0 ? k : 2 - k]);
    }
  }
  const size_t faces = gl.triVerts.size() / 3;
  gl.faceID.resize(faces);
  std::iota(gl.faceID.begin(), gl.faceID.end(), 0u);  // (each its own: none of the car's triangles is joined to another)
  const uint32_t name = Manifold::ReserveIDs(1);
  gl.runOriginalID = {name}, gl.runIndex = {0, faces * 3};
  Manifold solid(gl);
  if (solid.Status() != Manifold::Error::NoError) return;
  std::vector<Manifold> all{solid};
  all.insert(all.end(), job.adds.begin(), job.adds.end());
  Manifold cut = all.size() > 1 ? Manifold::BatchBoolean(all, OpType::Add) : solid;
  all.assign(1, cut), all.insert(all.end(), job.subs.begin(), job.subs.end());
  cut = Manifold::BatchBoolean(all, OpType::Subtract).Simplify(1e-3);
  if (cut.Status() != Manifold::Error::NoError || cut.IsEmpty()) return;
  const manifold::MeshGL64 g = cut.GetMeshGL64();
  Mesh now;
  now.pos.resize(g.NumVert() * 3);
  for (size_t v = 0; v < g.NumVert(); ++v)
    for (int k = 0; k < 3; ++k) now.pos[v * 3 + k] = float(g.vertProperties[v * g.numProp + k]);
  // (without the walls that closed it)
  for (size_t r = 0; r < g.runOriginalID.size(); ++r)
    for (size_t t = g.runIndex[r] / 3; t < g.runIndex[r + 1] / 3; ++t)
      if (g.runOriginalID[r] != name || g.faceID[t] < job.faces.size()) now.idx.insert(now.idx.end(), {uint32_t(g.triVerts[t * 3]), uint32_t(g.triVerts[t * 3 + 1]), uint32_t(g.triVerts[t * 3 + 2])});
  inOrder(now);
  // The piece as it was: what the model has there itself is no speck and no crossing of ours.
  Mesh was;
  was.pos.assign(gl.vertProperties.begin(), gl.vertProperties.begin() + size_t(own) * 3), was.idx = tri;
  {
    const auto partsIn = [](const Mesh& m) {
      struct Part {
        std::array<float, 6> box{INFINITY, INFINITY, INFINITY, -INFINITY, -INFINITY, -INFINITY};
        double volume = 0;
        bool shut = true;
      };
      const EdgePairs e = pairEdges(m.idx, m.vertexCount(), nullptr);
      Parts p = partsOf(m.faceCount(), e.twins);
      std::vector<Part> o(p.sizes.size());
      for (size_t f = 0; f < m.faceCount(); ++f) {
        Part& q = o[size_t(p.part[f])];
        const float* t[3];
        for (int k = 0; k < 3; ++k) {
          t[k] = &m.pos[size_t(m.idx[f * 3 + k]) * 3];
          if (e.twins[f * 3 + k] < 0) q.shut = false;
          for (int i = 0; i < 3; ++i) q.box[i] = std::min(q.box[i], t[k][i]), q.box[i + 3] = std::max(q.box[i + 3], t[k][i]);
        }
        q.volume += dot({t[0][0], t[0][1], t[0][2]}, cross({t[1][0], t[1][1], t[1][2]}, {t[2][0], t[2][1], t[2][2]})) / 6;
      }
      return std::make_pair(std::move(p.part), std::move(o));
    };
    const auto had = partsIn(was).second;
    const auto parts = partsIn(now);
    const std::vector<int>& part = parts.first;
    const auto& have = parts.second;
    std::vector<uint8_t> drop(have.size(), 0);
    for (size_t p = 0; p < have.size(); ++p) {
      if (!have[p].shut || std::fabs(have[p].volume) >= 1) continue;
      drop[p] = std::none_of(had.begin(), had.end(), [&](const auto& q) {
        double d = 0;
        for (int k = 0; k < 6; ++k) d = std::max(d, double(std::fabs(q.box[k] - have[p].box[k])));
        return d < 0.01;
      });
    }
    std::vector<uint32_t> keep;
    for (size_t f = 0; f < now.faceCount(); ++f)
      if (drop[size_t(part[f])]) ++crumbs;
      else keep.insert(keep.end(), {now.idx[f * 3], now.idx[f * 3 + 1], now.idx[f * 3 + 2]});
    now = compact(now.pos, keep).mesh;
  }
  master::cleanCut(now, was);
  inOrder(now);
  // It has to fit the rest of the body again, edge by edge.
  const auto line = [](const Mesh& m, const std::vector<Edge>& e) {
    std::vector<std::array<Spot, 2>> o;
    const auto at = [&](uint32_t v) { return Spot{m.pos[size_t(v) * 3], m.pos[size_t(v) * 3 + 1], m.pos[size_t(v) * 3 + 2]}; };
    for (const Edge& q : e) o.push_back({at(q.first), at(q.second)});
    std::sort(o.begin(), o.end());
    return o;
  };
  const std::vector<Edge> open = rims(now.idx);
  if (line(now, open) != line(was, rim)) return;
  job.edge.assign(now.vertexCount(), 0);
  for (const Edge& e : open) job.edge[e.first] = job.edge[e.second] = 1;
  job.made = std::move(now), job.good = true;
}

/** A mark of a solid: another one only has the same when it is the same, corner by corner. */
std::string sameAs(const Manifold& m) {
  const manifold::MeshGL64 g = m.GetMeshGL64();
  uint64_t a = 0x9e3779b97f4a7c15u, b = 0xc2b2ae3d27d4eb4fu;
  const auto mix = [&](const auto& list) {
    for (const auto& v : list) {
      uint64_t x = 0;
      std::memcpy(&x, &v, sizeof v);
      a = (a ^ x) * 0xff51afd7ed558ccdu, a ^= a >> 32;
      b = (b + x) * 0x9fb21c651e98df25u, b ^= b >> 29;
    }
    a += list.size(), b ^= list.size() << 7;
  };
  mix(g.vertProperties), mix(g.triVerts);
  return (Key() << double(g.vertProperties.size()) << double(g.triVerts.size())).s + std::string(reinterpret_cast<const char*>(&a), sizeof a) + std::string(reinterpret_cast<const char*>(&b), sizeof b);
}

/** Everything added and then taken off, each lamp in its own piece of the body, as far as `wide` round it (0: the whole
 *  body in one). False when a piece does not come out clean; the good ones are kept for the next try. */
bool cutAll(const Mesh& mesh, const Memo& known, std::vector<Job>& jobs, double wide, int& crumbs, Mesh& out) {
  for (Job& j : jobs)
    if (!j.good) j.box.min -= vec3(wide), j.box.max += vec3(wide);
  const auto meet = [](const manifold::Box& a, const manifold::Box& b) { return a.min.x <= b.max.x && b.min.x <= a.max.x && a.min.y <= b.max.y && b.min.y <= a.max.y && a.min.z <= b.max.z && b.min.z <= a.max.z; };
  const auto join = [&](size_t i, size_t j) {
    jobs[i].box = jobs[i].box.Union(jobs[j].box);
    jobs[i].adds.insert(jobs[i].adds.end(), jobs[j].adds.begin(), jobs[j].adds.end()), jobs[i].subs.insert(jobs[i].subs.end(), jobs[j].subs.begin(), jobs[j].subs.end());
    jobs[i].good = false;
    jobs.erase(jobs.begin() + j);
  };
  const size_t F = mesh.faceCount();
  std::vector<int> of(F);
  for (bool again = true; again;) {
    again = false;
    for (size_t i = 0; i < jobs.size() && !again; ++i)
      for (size_t j = i + 1; j < jobs.size() && !again; ++j)
        if (wide <= 0 || meet(jobs[i].box, jobs[j].box)) join(i, j), again = true;
    if (again) continue;
    std::atomic<int> shared{INT_MAX};
    tbb::parallel_for(size_t(0), F, [&](size_t f) {
      manifold::Box b;
      for (int k = 0; k < 3; ++k) {
        const float* p = &mesh.pos[size_t(mesh.idx[f * 3 + k]) * 3];
        b.Union(vec3(p[0], p[1], p[2]));
      }
      of[f] = -1;
      for (size_t j = 0; j < jobs.size(); ++j)
        if (meet(b, jobs[j].box)) {
          if (of[f] >= 0) {
            // (the first of them, whichever thread is first)
            for (int was = shared; int(f) < was && !shared.compare_exchange_weak(was, int(f));) {}
          }
          else of[f] = int(j);
        }
    });
    if (shared < INT_MAX) {
      // (one long triangle reaches two of them: they are one piece then)
      const size_t f = size_t(shared.load());
      manifold::Box b;
      for (int k = 0; k < 3; ++k) {
        const float* p = &mesh.pos[size_t(mesh.idx[f * 3 + k]) * 3];
        b.Union(vec3(p[0], p[1], p[2]));
      }
      for (size_t j = size_t(of[f]) + 1; j < jobs.size(); ++j)
        if (meet(b, jobs[j].box)) {
          join(size_t(of[f]), j), again = true;
          break;
        }
    }
  }
  if (wide <= 0) std::fill(of.begin(), of.end(), 0);
  for (Job& j : jobs) j.faces.clear();
  for (size_t f = 0; f < F; ++f)
    if (of[f] >= 0) jobs[size_t(of[f])].faces.push_back(uint32_t(f));
  tbb::parallel_for(size_t(0), jobs.size(), [&](size_t j) {
    Job& job = jobs[j];
    if (job.good) return;
    // (a lamp that is as it was before is not cut again)
    struct Cut {
      Mesh made;
      std::vector<uint8_t> edge;
      bool good;
      int crumbs;
    };
    Key k;
    k << "cut" << double(wide <= 0) << job.box.min.x << job.box.min.y << job.box.min.z << job.box.max.x << job.box.max.y << job.box.max.z << double(job.adds.size());
    for (const auto* list : {&job.adds, &job.subs})
      for (const Manifold& m : *list) k << sameAs(m);
    const std::shared_ptr<const Cut> cut = known.of<Cut>(k, job.faces.size() * 80, [&] {
      job.crumbs = 0, cutNear(mesh, job, job.crumbs);
      return Cut{std::move(job.made), std::move(job.edge), job.good, job.crumbs};
    });
    job.made = cut->made, job.edge = cut->edge, job.good = cut->good, job.crumbs = cut->crumbs;
  });
  if (std::any_of(jobs.begin(), jobs.end(), [](const Job& j) { return !j.good; })) return false;
  std::vector<uint32_t> at(mesh.vertexCount(), UINT32_MAX);
  for (size_t f = 0; f < F; ++f) {
    if (of[f] >= 0) continue;
    for (int k = 0; k < 3; ++k) {
      const uint32_t v = mesh.idx[f * 3 + k];
      if (at[v] == UINT32_MAX) at[v] = uint32_t(out.pos.size() / 3), out.pos.insert(out.pos.end(), {mesh.pos[size_t(v) * 3], mesh.pos[size_t(v) * 3 + 1], mesh.pos[size_t(v) * 3 + 2]});
      out.idx.push_back(at[v]);
    }
  }
  for (size_t j = 0; j < jobs.size(); ++j) {
    const Job& job = jobs[j];
    crumbs += job.crumbs;
    std::map<Spot, uint32_t> known;  // the corners this piece shares with the rest
    for (const uint32_t f : job.faces)
      for (int k = 0; k < 3; ++k) {
        const uint32_t v = mesh.idx[size_t(f) * 3 + k];
        if (at[v] != UINT32_MAX) known[{mesh.pos[size_t(v) * 3], mesh.pos[size_t(v) * 3 + 1], mesh.pos[size_t(v) * 3 + 2]}] = at[v];
      }
    std::vector<uint32_t> to(job.made.vertexCount());
    for (size_t v = 0; v < to.size(); ++v) {
      const Spot p{job.made.pos[v * 3], job.made.pos[v * 3 + 1], job.made.pos[v * 3 + 2]};
      const auto it = job.edge[v] ? known.find(p) : known.end();
      if (it != known.end()) to[v] = it->second;
      else to[v] = uint32_t(out.pos.size() / 3), out.pos.insert(out.pos.end(), p.begin(), p.end());
    }
    for (const uint32_t v : job.made.idx) out.idx.push_back(to[v]);
  }
  return true;
}
double middleOf(const Mesh& mesh) {
  const Bounds b = boundsOf(mesh.pos);
  return (b.min[0] + b.max[0]) / 2;
}
json rounded(double v) { return std::round(v * 100) / 100; }
Mesh aroundOf(const json& params) {
  Mesh m;
  const json around = partOf(params, "around"), pos = listOf(around, "positions"), idx = listOf(around, "indices");
  if (pos.empty() || idx.empty() || pos.size() % 3 || idx.size() % 3) return m;
  // (one that is damaged is left out, whole)
  for (const json& x : pos)
    if (!x.is_number() || !std::isfinite(x.get<float>())) return Mesh();
    else m.pos.push_back(x.get<float>());
  for (const json& x : idx)
    if (!x.is_number_integer() || x.get<int64_t>() < 0 || x.get<int64_t>() >= int64_t(pos.size() / 3)) return Mesh();
    else m.idx.push_back(x.get<uint32_t>());
  return m;
}
/** All the lamps of a step, ready to be cut: what is added and taken off for each, and its notes. One with nothing to take off
 *  is not made. kept: what lies under tape. */
std::vector<Lamp> planAll(const Body& body, const std::vector<const json*>& todo, double midX, const Sizes& z, const Manifold& kept) {
  std::vector<Lamp> lamps(todo.size());
  tbb::parallel_for(size_t(0), todo.size(), [&](size_t i) { lamps[i] = lampOf(body, *todo[i], midX, z); }, tbb::simple_partitioner());
  pairUp(lamps);
  const std::vector<uint8_t> out = settle(body, lamps, todo, z, kept);
  const auto drop = [](Lamp& a, const char* why) {
    a.adds.clear(), a.subs.clear(), a.ways.clear(), a.box = a.room = a.bore = a.holder = a.pocket = a.seat = Manifold(), a.see = 0, a.lit = nullptr;
    a.notes = json::array({why});
  };
  // (a lamp's twin is only asked where it is, not what comes of it)
  const std::vector<Lamp> as = lamps;
  tbb::parallel_for(size_t(0), todo.size(), [&](size_t i) {
    Lamp& a = lamps[i];
    if (a.off) return a.notes.push_back("off");
    if (out[i]) return drop(a, "beside");
    plan(body, a, a.twin < 0 ? nullptr : &as[size_t(a.twin)], *todo[i], z);
    a.adds.erase(std::remove_if(a.adds.begin(), a.adds.end(), [](const Manifold& m) { return m.IsEmpty(); }), a.adds.end());
    a.subs.erase(std::remove_if(a.subs.begin(), a.subs.end(), [](const Manifold& m) { return m.IsEmpty(); }), a.subs.end());
    if (a.subs.empty()) a.adds.clear(), a.ways.clear(), a.box = a.room = a.bore = a.holder = a.pocket = a.seat = Manifold();
    // (what is added lies on the inside, where no tape is)
    if (!kept.IsEmpty() && !flagOf(*todo[i], "overTape", false))
      for (const Manifold& m : a.subs)
        if (!(m ^ kept).IsEmpty()) return drop(a, "tape");
  }, tbb::simple_partitioner());
  // What one lamp needs never runs into another: those with glass first, then the rest as they were asked. A light box gives
  // way; for anything else the later lamp is left out.
  std::vector<size_t> order(lamps.size());
  std::iota(order.begin(), order.end(), size_t(0));
  std::stable_sort(order.begin(), order.end(), [&](size_t i, size_t j) { return !lamps[i].pocket.IsEmpty() > !lamps[j].pocket.IsEmpty(); });
  for (size_t s = 0; s < order.size(); ++s) {
    Lamp& a = lamps[order[s]];
    if (a.subs.empty()) continue;
    bool beside = false;
    for (size_t t = 0; t < s && !beside; ++t) {
      const Lamp& b = lamps[order[t]];
      if (b.subs.empty()) continue;
      // The LED of one and what is hollow or holds an LED in the other. (A box is not hollow yet where a holder stands in it.)
      beside = reaches(a.bore, b.holder, 0.02) || reaches(a.holder, b.bore, 0.02) || reaches(a.bore, b.pocket, 0.02) || reaches(a.pocket, b.bore, 0.02) || reaches(a.bore, b.seat, 0.3) || reaches(a.seat, b.bore, 0.3);
      beside = beside || reaches(a.bore, b.room, 0.05) || reaches(b.bore, a.room, 0.05);
      beside = beside || reaches(a.box, b.pocket, 0.02) || reaches(a.pocket, b.box, 0.02);
    }
    if (beside) {
      drop(a, "beside");
      continue;
    }
    for (size_t t = 0; t < s; ++t) {
      Lamp& b = lamps[order[t]];
      if (!a.box.IsEmpty())
        for (const Manifold* m : {&b.room, &b.holder, &b.seat})
          if (reaches(a.box, *m, 0)) a.box -= *m;
      if (!b.box.IsEmpty())
        for (const Manifold* m : {&a.holder, &a.seat})
          if (reaches(b.box, *m, 0)) b.box -= *m;
    }
  }
  // (the wall behind one lamp never stands in the way through another)
  for (Lamp& a : lamps) {
    if (!a.box.IsEmpty()) a.subs.push_back(a.box);
    for (const Lamp& other : lamps)
      for (const Manifold& way : other.ways)
        if (&other != &a)
          for (Manifold& m : a.adds)
            if (m.BoundingBox().DoesOverlap(way.BoundingBox())) m -= way;
  }
  return lamps;
}
}  // namespace

/** "lamps": {sizes, lamps: [{id, name, make, points | at, normal, led {d, length, collar, collarLong}, lens, whole, aim, tilt, back}]}.
 *  Info: made, crumbs, warnings, lamps [{id, name, make, made, hole, floor (that hole is a hollow with a closed back: an LED goes through its floor), solid, wall, see, led {tip, dir} (where its LED comes, or null), notes}]. Notes when a lamp is not cut: hole, solid,
 *  lens, wide, behind, off, glow, tape, beside (it runs into a lamp that is made, and then it is the only note), thin (hardly any floor
 *  would be left), shows (one would see its light box from outside). When it is cut all the same: deep, sideways, ledge (a piece of the
 *  ledge too thin to print is left out; with an LED: a piece of the floor behind the glass), seen (the holder or light box can be seen from some side), holder (the wall round the LED is
 *  thin or not whole somewhere), thin (the floor is too thin to print in places), shut (no light gets through behind its glass).
 *  glassled with wide, behind or shows and made true: the pocket for the glass is cut, without an LED. */
StepOut applyLamps(const Mesh& mesh, const json& params, const Tape& tape) {
  const Sizes z(partOf(params, "sizes"));
  json info{{"how", "exact"}, {"made", 0}, {"lamps", json::array()}, {"warnings", json::array()}};
  const json asked = listOf(params, "lamps");
  const auto cuts = [](const json& l) {
    const std::string m = textOf(l, "make", "leave");
    for (const char* k : {"glass", "glassled", "led", "glow", "lens", "dent", "line"})
      if (m == k) return true;
    return false;
  };
  if (std::none_of(asked.begin(), asked.end(), cuts)) return {mesh, info};
  const Mesh around = aroundOf(params);
  const Body body(mesh, &around, z.wheel);
  const std::shared_ptr<const std::optional<Mesh>> closed = body.known.of<std::optional<Mesh>>(Key() << "closed", mesh.pos.size() * 4 + mesh.idx.size() * 4, [&] { return closedOf(mesh); });
  if (!*closed) {
    info["notClosed"] = true;
    info["warnings"].push_back("The body is not one closed solid, so no lamp is cut. Repair it first.");
    return {mesh, info};
  }
  const double midX = middleOf(mesh);
  Manifold kept;
  if (!tape.empty()) {
    std::vector<Manifold> spots;
    for (const auto& t : tape) spots.push_back(Manifold::Sphere(t.r, manifold::CircularQuality{48}).Translate(vec3(t.at[0], t.at[1], t.at[2])));
    kept = Manifold::BatchBoolean(spots, OpType::Add);
  }
  std::vector<const json*> todo;
  for (const json& l : asked)
    if (cuts(l)) todo.push_back(&l);
  std::vector<Lamp> lamps = planAll(body, todo, midX, z, kept);
  std::vector<Job> jobs;
  int made = 0;
  for (Lamp& a : lamps) {
    const bool done = !a.subs.empty();
    if (done) {
      Job job;
      job.adds = a.adds, job.subs = a.subs;
      for (const auto* list : {&job.adds, &job.subs})
        for (const Manifold& m : *list) job.box = job.box.Union(m.BoundingBox());
      jobs.push_back(std::move(job)), ++made;
    }
    info["lamps"].push_back({{"id", a.id}, {"name", a.name}, {"make", a.make}, {"made", done}, {"hole", a.hole}, {"floor", !!a.bed}, {"solid", a.solid}, {"wall", rounded(a.wall)}, {"see", rounded(a.see)}, {"led", a.lit}, {"notes", a.notes}});
  }
  info["made"] = made;
  if (jobs.empty()) return {mesh, info};
  int crumbs = 0;
  // (a piece that does not come out clean is tried wider, and at the last the body whole)
  Mesh out;
  bool cut = false;
  for (const double wide : {0.5, 1.0, 3.0, 0.0})
    if (!cut) cut = cutAll(**closed, body.known, jobs, wide, crumbs, out);
  if (!cut) throw StepError("The lamps could not be cut. Undo the last lamp and try again.");
  info["crumbs"] = crumbs;
  return {std::move(out), info};
}

/** "lampglass": the glass of the same lamps, from the body before they were cut. parts [{id, name, verts, tris, hole, floor, thick (usual), thin (thinnest), least (the same), leastAt, size, frame}], missing [id]; buffers: corners, triangles. */
QueryOut lampGlass(const Mesh& mesh, const json& params) {
  const Sizes z(partOf(params, "sizes"));
  const Body body(mesh, nullptr, z.wheel);
  const double midX = middleOf(mesh);
  json parts = json::array(), missing = json::array();
  std::vector<float> pos;
  std::vector<uint32_t> idx;
  const json asked = listOf(params, "lamps");
  std::vector<const json*> todo;
  for (const json& l : asked)
    if (const std::string make = textOf(l, "make", "leave"); make == "glass" || make == "glassled") todo.push_back(&l);
  std::vector<Lamp> lamps(todo.size());
  tbb::parallel_for(size_t(0), todo.size(), [&](size_t i) { lamps[i] = lampOf(body, *todo[i], midX, z); }, tbb::simple_partitioner());
  const std::vector<uint8_t> out = settled(body, lamps, todo, z);
  tbb::parallel_for(size_t(0), todo.size(), [&](size_t i) {
    if (!lamps[i].off && !out[i]) glaze(body, lamps[i], z);
  }, tbb::simple_partitioner());
  for (const Lamp& a : lamps) {
    if (!a.pane || a.pane->idx.empty()) {
      missing.push_back(a.id);
      continue;
    }
    const Mesh& m = *a.pane;
    const size_t base = pos.size() / 3;
    pos.insert(pos.end(), m.pos.begin(), m.pos.end());
    for (uint32_t i : m.idx) idx.push_back(uint32_t(base + i));
    const glass::Frame& fr = a.fr();
    double lo[2] = {kInf, kInf}, hi[2] = {-kInf, -kInf};
    for (size_t v = 0; v < m.vertexCount(); ++v) {
      const vec2 q = fr.flat({m.pos[v * 3], m.pos[v * 3 + 1], m.pos[v * 3 + 2]});
      lo[0] = std::min(lo[0], q.x), lo[1] = std::min(lo[1], q.y), hi[0] = std::max(hi[0], q.x), hi[1] = std::max(hi[1], q.y);
    }
    parts.push_back({{"id", a.id}, {"name", a.name}, {"verts", m.pos.size() / 3}, {"tris", m.idx.size() / 3}, {"hole", a.hole}, {"floor", !!a.bed}, {"thick", rounded(a.thick.usual)}, {"thin", rounded(a.thick.least)}, {"least", rounded(a.thick.least)}, {"leastAt", a.thick.at},
                     {"size", {rounded(hi[0] - lo[0]), rounded(hi[1] - lo[1])}}, {"frame", {{"o", fr.o}, {"u", fr.u}, {"v", fr.v}, {"w", fr.w}}}});
  }
  QueryOut r;
  r.value = {{"parts", parts}, {"missing", missing}};
  r.buffers.push_back(bufferOf(pos));
  r.buffers.push_back(bufferOf(idx));
  return r;
}

/** "lampfit": what goes in each lamp, before anything is cut. params: {sizes, leds: [{key, d, length, collar, collarLong}], lamps (as the step has them; aim, tilt and whole count), around: {positions, indices} (the chassis, on the car)}.
 *  Each answer comes from the very plan the step cuts by; its notes are the ones the step would give. With together: true the lamps are
 *  also planned beside each other, as the step does, and each has made, led and notes of its own.
 *  lamps [{id, off, hole, floor, solid, wall, size, round, across, area, see, lens: {largest}, leds: [{key, glass, bare, glow: {verdict: fits, tight, no; why: wide, behind, shows, off, hole, solid; notes; meets: wheel, chassis, body (when behind); left (20 at most), deep, tip, dir}}]}]. */
QueryOut lampFit(const Mesh& mesh, const json& params) {
  const Sizes z(partOf(params, "sizes"));
  const Mesh around = aroundOf(params);
  const Body body(mesh, &around, z.wheel);
  const double midX = middleOf(mesh);
  const json asked = listOf(params, "lamps");
  std::vector<Lamp> found(asked.size());
  tbb::parallel_for(size_t(0), asked.size(), [&](size_t n) { found[n] = lampOf(body, asked[n], midX, z); }, tbb::simple_partitioner());
  pairUp(found);
  // (behind a glass it is the outline as it is when it has given way to the lamps beside it, as far as those are asked with it)
  std::vector<Lamp> glazed = found;
  std::vector<const json*> each;
  for (const json& l : asked) each.push_back(&l);
  settled(body, glazed, each, z);
  std::vector<json> lamps(asked.size());
  const json keys = listOf(params, "leds");
  tbb::parallel_for(size_t(0), asked.size(), [&](size_t n) {
    const Lamp& a = found[n];
    if (a.off) {
      lamps[n] = {{"id", a.id}, {"off", true}};
      return;
    }
    double lo[2] = {kInf, kInf}, hi[2] = {-kInf, -kInf}, far = 0;
    for (const SimplePolygon& r : a.cs.ToPolygons())
      for (const vec2& q : r) lo[0] = std::min(lo[0], q.x), lo[1] = std::min(lo[1], q.y), hi[0] = std::max(hi[0], q.x), hi[1] = std::max(hi[1], q.y), far = std::max(far, std::hypot(q.x - a.round.mid.x, q.y - a.round.mid.y));
    const CrossSection inner = a.cs.Offset(-z.ledge, JoinType::Round);
    const std::array<std::pair<const char*, const char*>, 3> ways{{{"glass", "glassled"}, {"bare", "led"}, {"glow", "glow"}}};
    std::vector<json> said(keys.size() * ways.size());
    const auto one = [&](size_t i) {
      const std::string make = ways[i % ways.size()].second;
      if ((a.hole && !a.bed) || (a.solid && make == "glow") || (a.byHand && make == "glassled")) {
        said[i] = {{"verdict", "no"}, {"why", a.hole && !a.bed ? "hole" : a.solid ? "solid" : "wide"}};
        return;
      }
      // The very plan of the step, without the solids: so the two never say different things.
      const std::vector<Lamp>& as = make == "glassled" ? glazed : found;
      Lamp b = as[n];
      b.make = make, b.glassed = make == "glassled" ? z.glass : 0;
      std::optional<Lamp> twin;
      if (a.twin >= 0) twin = as[size_t(a.twin)], twin->glassed = b.glassed;
      json l = asked[n];
      l["make"] = make, l["led"] = keys[i / ways.size()];
      const Told t = plan(body, b, twin ? &*twin : nullptr, l, z, false);
      if (t.fit.verdict.empty()) {
        // (it did not come as far as the LED: the pocket itself is not to be)
        said[i] = {{"verdict", "no"}, {"why", b.notes.empty() ? json("behind") : b.notes.back()}, {"notes", b.notes}};
        return;
      }
      said[i] = {{"verdict", t.fit.verdict}, {"why", t.fit.why}, {"meets", t.fit.why == "behind" ? t.at.meets : ""}, {"left", rounded(t.fit.left)}, {"deep", rounded(t.fit.deep)}, {"tip", t.at.fr.at(0, 0, t.at.tip)}, {"dir", t.at.fr.w}, {"notes", b.notes}};
    };
    // (what lies behind the lamp is the same for every LED: found with the first, and kept)
    tbb::parallel_for(size_t(0), std::min(said.size(), ways.size()), one);
    tbb::parallel_for(std::min(said.size(), ways.size()), said.size(), one);
    json leds = json::array();
    for (size_t k = 0; k < keys.size(); ++k) {
      json one{{"key", textOf(keys[k], "key", "")}};
      for (size_t w = 0; w < ways.size(); ++w) one[ways[w].first] = said[k * ways.size() + w];
      leds.push_back(std::move(one));
    }
    lamps[n] = {{"id", a.id}, {"off", false}, {"hole", a.hole}, {"floor", !!a.bed}, {"solid", a.solid}, {"wall", rounded(a.wall)}, {"size", {rounded(hi[0] - lo[0]), rounded(hi[1] - lo[1])}}, {"across", rounded(2 * a.round.r)},
                     {"round", a.truly || far < a.round.r + 0.25}, {"area", rounded(a.cs.Area())}, {"see", rounded(inner.Area() / a.cs.Area())}, {"lens", {{"largest", std::max(0.0, std::floor((2 * (a.round.r - z.lensRoom)) * 10 + 1e-6) / 10)}}}, {"leds", leds}};
  }, tbb::simple_partitioner());
  // All of them together as the step would make them, each with its own make and LED: what lies in the way of its neighbour.
  if (flagOf(params, "together", false)) {
    std::vector<const json*> todo;
    for (const json& l : asked) todo.push_back(&l);
    const std::vector<Lamp> as = planAll(body, todo, midX, z, Manifold());
    for (size_t n = 0; n < as.size(); ++n) lamps[n]["made"] = !as[n].subs.empty(), lamps[n]["led"] = as[n].lit, lamps[n]["notes"] = as[n].notes;
  }
  QueryOut r;
  r.value = {{"lamps", lamps}};
  return r;
}

}  // namespace anvil
