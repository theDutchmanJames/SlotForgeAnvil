// Text, Detail stamps and Panel lines: small details made as exact solids and joined to the
// body or cut out of it (workbody.h). The body may be closed, open or a single skin; every
// triangle the change did not reach stays as it was, and so does what lies under masking tape.
//
//   letters:  a letter (or a stamp's shape) follows the body's own surface under it, at one even
//             depth. Its sides are its outline, its edges sharp, chamfered or round. Where the
//             body ends, at a window or the edge of the car, a raised letter ends too.
//   stamps:   the page sends the stamp's settings and nothing else; the shapes are made here.
//   lines:    a panel line is a slot that a ball of the given size cannot roll into. Where the
//             ball rests on both its edges, the middle of the two is the middle of the line. All
//             lines are cut to one width and one depth along that, as a V or a U.
//   the wall: behind a cut a layer of wall is kept where the wall is too thin for it. On a
//             single skin a cut is a pocket with a floor, and a raised letter one surface with it.
#include <algorithm>
#include <array>
#include <atomic>
#include <chrono>
#include <cmath>
#include <cstddef>
#include <cstdint>
#include <cstdio>
#include <functional>
#include <initializer_list>
#include <limits>
#include <map>
#include <memory>
#include <mutex>
#include <optional>
#include <queue>
#include <set>
#include <string>
#include <tuple>
#include <unordered_map>
#include <unordered_set>
#include <utility>
#include <vector>

#include <manifold/cross_section.h>
#include <manifold/manifold.h>
#include <manifold/polygon.h>
#include <nlohmann/json.hpp>
#include <tbb/blocked_range.h>
#include <tbb/parallel_for.h>
// (tbb brings in Windows' old near and far words: not wanted here.)
#undef near
#undef far

#include "bvh.h"
#include "look_dirs.h"
#include "mesh.h"
#include "protocol.h"
#include "queries.h"
#include "rays.h"
#include "skins.h"
#include "steps.h"
#include "tapesolid.h"
#include "workbody.h"

namespace anvil {

// windowseat.cpp: rounding the corners to the mesh's own precision can fold a hairline over its neighbour; those the cut left are untangled.
void cleanAtCut(Mesh& m, const std::vector<int32_t>& from, const Mesh& before);
// adds.cpp: the solid between two copies of a sheet of triangles.
manifold::Manifold betweenSheets(const std::vector<uint32_t>& tris, const std::function<std::array<std::array<double, 3>, 2>(uint32_t)>& ends);

namespace {

using manifold::Box;
using manifold::CrossSection;
using manifold::Manifold;
using manifold::MeshGL64;
using manifold::OpType;
using manifold::Polygons;
using manifold::SimplePolygon;
using manifold::vec2;
using manifold::vec3;
using nlohmann::json;
using V3 = std::array<double, 3>;
using Join = CrossSection::JoinType;

constexpr double kPi = 3.14159265358979323846, kFar = std::numeric_limits<double>::infinity();
constexpr double kIn = 0.3;     // mm: how far a raised letter goes into the wall (half the wall where that is less)
constexpr double kOver = 0.5;   // mm: how far a cut starts above the surface
constexpr double kStep = 0.6;   // mm: a jump in the surface up to this is still the same surface
constexpr double kSteep = 1.7;  // a surface that leans this much is a side, where the body ends beyond it (1.7: 54 degrees)
constexpr double kCell = 0.4;   // mm: how fine a sheet over the surface is divided
constexpr double kSag = 0.01;   // mm: how far a round's flat sides may lie inside the true round

double dot(const V3& a, const V3& b) { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; }
V3 cross(const V3& a, const V3& b) { return {a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]}; }
V3 plus(const V3& a, const V3& b, double k = 1) { return {a[0] + b[0] * k, a[1] + b[1] * k, a[2] + b[2] * k}; }
V3 minus(const V3& a, const V3& b) { return plus(a, b, -1); }
V3 times(const V3& a, double k) { return {a[0] * k, a[1] * k, a[2] * k}; }
double length(const V3& a) { return std::sqrt(dot(a, a)); }
V3 unit(const V3& a) {
  const double l = length(a);
  return l > 0 ? times(a, 1 / l) : V3{0, 0, 0};
}
/** What of a lies square to n (a unit vector). */
V3 flatTo(const V3& a, const V3& n) { return plus(a, n, -dot(a, n)); }
vec3 vec(const V3& a) { return vec3(a[0], a[1], a[2]); }

double num(const json& p, const char* key, double otherwise) {
  const auto it = p.find(key);
  return it != p.end() && it->is_number() && std::isfinite(it->get<double>()) ? it->get<double>() : otherwise;
}
bool yes(const json& p, const char* key, bool otherwise = false) {
  const auto it = p.find(key);
  return it != p.end() && it->is_boolean() ? it->get<bool>() : otherwise;
}
std::string word(const json& p, const char* key, const char* otherwise) {
  const auto it = p.find(key);
  return it != p.end() && it->is_string() ? it->get<std::string>() : otherwise;
}
bool isThree(const json& v) { return v.is_array() && v.size() == 3 && std::all_of(v.begin(), v.end(), [](const json& q) { return q.is_number() && std::isfinite(q.get<double>()); }); }
V3 three(const json& p, const char* key, const char* wrong) {
  const auto it = p.find(key);
  if (it == p.end() || !isThree(*it)) throw StepError(wrong);
  return {(*it)[0].get<double>(), (*it)[1].get<double>(), (*it)[2].get<double>()};
}
std::string mm(double v) {
  char s[32];
  std::snprintf(s, sizeof s, "%.2f", v);
  std::string t = s;
  while (t.back() == '0') t.pop_back();
  if (t.back() == '.') t.pop_back();
  return t + " mm";
}
void say(std::vector<std::string>& all, const std::string& s) {
  if (std::find(all.begin(), all.end(), s) == all.end()) all.push_back(s);
}
json wordsOf(const std::vector<std::string>& notes) {
  json out = json::array();
  for (const std::string& n : notes) out.push_back(n);
  return out;
}

work::Body bodyFor(const Mesh& mesh) {
  work::Body body = work::bodyOf(mesh);
  if (!body.ok()) throw StepError(body.why);
  return body;
}

// ------------------------------------------------------------ frames

/** Axes u, v, w at o. w points out of the body. */
struct Axes {
  V3 u{1, 0, 0}, v{0, 1, 0}, w{0, 0, 1}, o{0, 0, 0};
  V3 at(double x, double y, double z) const { return plus(plus(plus(o, u, x), v, y), w, z); }
  V3 down() const { return times(w, -1); }
  manifold::mat3x4 toWorld() const {
    manifold::mat3x4 T;
    for (int k = 0; k < 3; ++k) T[0][k] = u[size_t(k)], T[1][k] = v[size_t(k)], T[2][k] = w[size_t(k)], T[3][k] = o[size_t(k)];
    return T;
  }
  manifold::mat3x4 toLocal() const {
    manifold::mat3x4 T;
    for (int k = 0; k < 3; ++k) T[k][0] = u[size_t(k)], T[k][1] = v[size_t(k)], T[k][2] = w[size_t(k)];
    T[3][0] = -dot(u, o), T[3][1] = -dot(v, o), T[3][2] = -dot(w, o);
    return T;
  }
};

// ------------------------------------------------------------ looking at the body

/** A wall met along a line: how far until it starts, and how thick it is there (a skin: 0). */
struct Wall {
  double t = kFar, thick = kFar;
  double lean = 1;  // how much further a millimetre square to it is along the line (at most 2)
  double back = 1;  // how squarely the line comes out of it again: 1 straight, 0 along its far side
  bool found() const { return std::isfinite(t); }
};

/**
 * Looks along lines at the body, or at the part of it in a box. The lids of an open body are not seen.
 * Each part is what it is by itself: a driver that is open underneath makes no skin of the car he sits in.
 */
class Look {
 public:
  explicit Look(const work::Body& body, const Box* only = nullptr) {
    const MeshGL64 g = body.solid.GetMeshGL64();
    std::vector<int64_t> to(g.NumVert(), -1);
    // (the lids of a skin are known by the corners they share with it)
    std::vector<uint8_t> skins;
    std::vector<uint32_t> up;
    const auto root = [&](uint64_t v) {
      while (up[v] != v) v = up[v] = up[up[v]];
      return v;
    };
    if (body.anySkin()) {
      up.resize(g.NumVert()), skins.assign(g.NumVert(), 0);
      for (size_t v = 0; v < up.size(); ++v) up[v] = uint32_t(v);
      for (size_t t = 0; t < g.triVerts.size(); t += 3)
        for (size_t k = 1; k < 3; ++k) up[root(g.triVerts[t + k])] = uint32_t(root(g.triVerts[t]));
      for (size_t r = 0; r + 1 < g.runIndex.size() && r < g.runOriginalID.size(); ++r)
        if (g.runOriginalID[r] == body.bodyId)
          for (size_t t = g.runIndex[r]; t < g.runIndex[r + 1]; t += 3)
            if (const int32_t p = body.pieceOf[size_t(g.faceID[t / 3])]; p >= 0 && body.pieces[size_t(p)].kind == work::Kind::Skin) skins[root(g.triVerts[t])] = 1;
    }
    for (size_t r = 0; r + 1 < g.runIndex.size(); ++r) {
      const bool lid = body.lidId && r < g.runOriginalID.size() && g.runOriginalID[r] == body.lidId;
      for (size_t t = g.runIndex[r]; t < g.runIndex[r + 1]; t += 3) {
        if (only) {
          Box b;
          for (size_t k = 0; k < 3; ++k) {
            const size_t v = size_t(g.triVerts[t + k]) * g.numProp;
            b.Union(vec3(g.vertProperties[v], g.vertProperties[v + 1], g.vertProperties[v + 2]));
          }
          if (!only->DoesOverlap(b)) continue;
        }
        for (size_t k = 0; k < 3; ++k) {
          const size_t v = g.triVerts[t + k];
          if (to[v] < 0) {
            to[v] = int64_t(m_.pos.size() / 3);
            for (size_t c = 0; c < 3; ++c) m_.pos.push_back(float(g.vertProperties[v * g.numProp + c]));
          }
          m_.idx.push_back(uint32_t(to[v]));
        }
        lid_.push_back(lid), skin_.push_back(!skins.empty() && skins[root(g.triVerts[t])]);
      }
    }
    if (!m_.idx.empty()) cast_ = std::make_unique<RayCaster>(m_.pos, m_.idx);
    if (cast_ && !only) open_ = openSide(*cast_, boundsOf(m_.pos));
  }
  Look(const Look&) = delete;
  Look& operator=(const Look&) = delete;

  /** The walls along d, one after the other, as far as `far`. */
  std::vector<Wall> walls(const V3& o, const V3& d, double far) const {
    std::vector<Wall> out;
    int depth = 0;
    double from = 0;
    bool lid = false;
    for (int n = 0; cast_ && n < 60; ++n) {
      const RayCaster::Hit h = cast_->firstHit(plus(o, d, from), d);
      if (h.face < 0) break;
      const double t = from + h.t;
      if (t > far && depth == 0) break;
      from = t + 1e-5;
      const V3 way = facing(size_t(h.face));
      const bool in = dot(way, d) < 0;
      const double lean = length(way) / std::max(-dot(way, d), 0.5 * length(way) + 1e-300);
      if (skin_[size_t(h.face)]) {
        if (in && depth == 0 && !lid_[size_t(h.face)]) out.push_back({t, 0, lean});
      } else if (in) {
        if (depth++ == 0) out.push_back({t, kFar, lean}), lid = lid_[size_t(h.face)];
      } else if (depth > 0 && --depth == 0) {
        out.back().thick = t - out.back().t, out.back().back = dot(way, d) / std::max(length(way), 1e-300);
        if (lid) out.pop_back();  // (it starts on a lid: there is no surface)
      }
    }
    return out;
  }
  Wall wall(const V3& o, const V3& d, double far) const {
    const std::vector<Wall> all = walls(o, d, far);
    return all.empty() ? Wall{} : all.front();
  }
  const RayCaster* cast() const { return cast_.get(); }
  /** The way the open side of the whole body looks: down, or up when it lies on its roof. */
  const V3& open() const { return open_; }

 private:
  V3 facing(size_t f) const {
    const auto p = [&](size_t k) { const size_t v = size_t(m_.idx[f * 3 + k]) * 3; return V3{m_.pos[v], m_.pos[v + 1], m_.pos[v + 2]}; };
    const V3 a = p(0);
    return cross(minus(p(1), a), minus(p(2), a));
  }
  Mesh m_;
  std::vector<uint8_t> lid_, skin_;
  V3 open_{0, 0, -1};
  std::unique_ptr<RayCaster> cast_;
};

/** How much a place sees of what lies beside and above it, from 0 to 1. (Nobody looks at a car from its open side.) */
double seenAt(const RayCaster& cast, const V3& open, const V3& p, const V3& n) {
  int all = 0, out = 0;
  for (const auto& d : kLookAll) {
    const V3 way{d[0], d[1], d[2]};
    if (dot(way, open) > 0.1 || dot(way, n) < 0.15) continue;
    ++all, out += !cast.anyHit(p, way);
  }
  return all ? double(out) / all : 0;
}
/** Whether a layer on the far side of a wall would be out of sight: under a roof, or inside a side wall. */
bool hidden(const Look& whole, const V3& p, const V3& up, double wall) {
  const RayCaster& cast = *whole.cast();
  if (const double out = -dot(up, whole.open()); std::fabs(out) > 0.3) return out > 0;
  return seenAt(cast, whole.open(), plus(p, up, -wall - 0.05), times(up, -1)) < std::max(0.2, 0.6 * seenAt(cast, whole.open(), plus(p, up, 0.05), up));
}

/** The surface at a place of a frame. Where the body has none (a window): the height it has beside it, not found. */
struct Spot {
  double z = 0, thick = kFar;
  bool found = false;
};

// The body's surface over a piece of a frame's ground. It starts under the middle and goes on from
// place to place, so a mirror in front of a door, or the far side of the car seen through a window,
// is never taken for it.
class Ground {
 public:
  Ground(const Look& look, const Axes& f, vec2 lo, vec2 hi, double reach) : look_(look), f_(f), lo_(lo) {
    const double size = std::max(hi.x - lo.x, hi.y - lo.y);
    g_ = std::clamp(size / 150, 0.1, 0.4);
    nx_ = int(std::ceil((hi.x - lo.x) / g_)) + 1, ny_ = int(std::ceil((hi.y - lo.y) / g_)) + 1;
    nx_ = std::max(nx_, 2), ny_ = std::max(ny_, 2);
    const double far = size * 0.6 + 3 + reach;  // how far above and below the middle the surface may go
    const size_t N = size_t(nx_) * size_t(ny_);
    std::vector<std::vector<std::pair<double, double>>> heights(N);  // and how it leans there
    tbb::parallel_for(size_t(0), N, [&](size_t i) {
      const vec2 p = place(int(i % size_t(nx_)), int(i / size_t(nx_)));
      for (const Wall& w : look.walls(f.at(p.x, p.y, far), f.down(), 2 * far)) heights[i].emplace_back(far - w.t, w.lean);
    });
    // From the place nearest to the middle that has the surface.
    size_t start = N;
    double least = kFar;
    for (size_t i = 0; i < N; ++i) {
      const vec2 p = place(int(i % size_t(nx_)), int(i / size_t(nx_)));
      const double r = std::hypot(p.x, p.y);
      for (const auto& [h, lean] : heights[i])
        if (std::fabs(h) < reach + 0.5 * r && r + 4 * std::fabs(h) < least) least = r + 4 * std::fabs(h), start = i;
    }
    if (start == N) return;
    z_.assign(N, 0), found_.assign(N, 0);
    std::vector<double> tilt(N, 0);
    std::vector<uint8_t> done(N, 0);
    using Next = std::tuple<double, size_t, double>;  // cost, place, the height beside it
    std::priority_queue<Next, std::vector<Next>, std::greater<Next>> open;
    open.push({0, start, 0});
    const double jump = std::max(kStep, 2.5 * g_);
    while (!open.empty()) {
      const auto [cost, i, near] = open.top();
      open.pop();
      if (done[i]) continue;
      done[i] = 1;
      double best = i == start ? reach + 1e6 : jump;
      z_[i] = near;
      for (const auto& [h, lean] : heights[i])
        if (std::fabs(h - near) <= best) best = std::fabs(h - near), z_[i] = h, tilt[i] = lean, found_[i] = 1;
      const int x = int(i % size_t(nx_)), y = int(i / size_t(nx_));
      for (int dy = -1; dy <= 1; ++dy)
        for (int dx = -1; dx <= 1; ++dx) {
          if ((!dx && !dy) || x + dx < 0 || y + dy < 0 || x + dx >= nx_ || y + dy >= ny_) continue;
          const size_t k = size_t(y + dy) * size_t(nx_) + size_t(x + dx);
          if (!done[k]) open.push({cost + std::hypot(dx, dy) * (found_[i] ? 1 : 6), k, z_[i]});
        }
    }
    // The body ends where its surface is missing; the steep side that goes down there, as the side of a window's
    // opening, is not the panel either. (The side of a line is steep too, but the panel goes on beyond it.)
    std::vector<uint32_t> ends;
    for (size_t i = 0; i < N; ++i)
      if (!found_[i]) ends.push_back(uint32_t(i));
    const std::vector<uint8_t> seen = found_;
    const int apart = std::max(1, int(std::lround(0.2 / g_)));
    const auto steep = [&](int x, int y) {  // (a small step in that side has a flat place of its own: what lies round it counts too)
      if (tilt[at(x, y)] > kSteep) return true;
      double rise = 0;
      for (const auto& [dx, dy] : {std::pair{apart, 0}, {0, apart}}) {
        const int x0 = std::max(0, x - dx), x1 = std::min(nx_ - 1, x + dx), y0 = std::max(0, y - dy), y1 = std::min(ny_ - 1, y + dy);
        const bool a = seen[at(x0, y0)], b = seen[at(x1, y1)];
        const double far = ((b ? x1 - x : 0) + (a ? x - x0 : 0) + (b ? y1 - y : 0) + (a ? y - y0 : 0)) * g_;
        if (far > 0) rise += std::pow((z_[b ? at(x1, y1) : at(x, y)] - z_[a ? at(x0, y0) : at(x, y)]) / far, 2);
      }
      return 1 + rise > kSteep * kSteep;
    };
    for (size_t q = 0; q < ends.size(); ++q) {
      const int x = int(ends[q] % size_t(nx_)), y = int(ends[q] / size_t(nx_));
      for (const auto& [dx, dy] : {std::pair{1, 0}, {-1, 0}, {0, 1}, {0, -1}}) {
        if (x + dx < 0 || y + dy < 0 || x + dx >= nx_ || y + dy >= ny_) continue;
        const size_t k = at(x + dx, y + dy);
        if (found_[k] && steep(x + dx, y + dy)) found_[k] = 0, sides_ = true, ends.push_back(uint32_t(k));
      }
    }
    // (past the end it goes on level with the nearest place that has it)
    if (!ends.empty() && ends.size() < N) {
      std::vector<uint8_t> has = found_;
      std::queue<uint32_t> next;
      for (size_t i = 0; i < N; ++i)
        if (has[i]) next.push(uint32_t(i));
      while (!next.empty()) {
        const uint32_t i = next.front();
        next.pop();
        const int x = int(i % size_t(nx_)), y = int(i / size_t(nx_));
        for (const auto& [dx, dy] : {std::pair{1, 0}, {-1, 0}, {0, 1}, {0, -1}}) {
          if (x + dx < 0 || y + dy < 0 || x + dx >= nx_ || y + dy >= ny_) continue;
          const size_t k = at(x + dx, y + dy);
          if (!has[k]) has[k] = 1, z_[k] = z_[i], next.push(uint32_t(k));
        }
      }
    }
    // How the panel leans there: what most of it within three quarters of a millimetre says, so that
    // the sides of a line, a small step or a sliver of a triangle do not count.
    const auto cells = [&](double mm) { return std::max(1, int(std::lround(mm / g_))); };
    std::vector<double> most(N, 1);
    const int r = cells(0.75);
    tbb::parallel_for(0, ny_, [&](int y) {
      std::vector<double> some;
      for (int x = 0; x < nx_; ++x) {
        some.clear();
        for (int j = std::max(0, y - r); j <= std::min(ny_ - 1, y + r); ++j)
          for (int i = std::max(0, x - r); i <= std::min(nx_ - 1, x + r); ++i)
            if (found_[at(i, j)]) some.push_back(tilt[at(i, j)]);
        if (some.empty()) continue;
        const auto mid = some.begin() + std::ptrdiff_t(some.size() / 2);
        std::nth_element(some.begin(), mid, some.end());
        most[at(x, y)] = *mid;
      }
    });
    const int s = cells(0.3);
    lean_ = along(along(most, s, true, Mean), s, false, Mean);
    // The lowest and the highest of what lies close by: for what has to stay under or over all of it.
    const int c = int(std::ceil(kCell * 1.5 / g_)) + 1;
    low_ = square(z_, c, Least), high_ = square(z_, c, Most);
    // The panel as if it had no lines in it. Filled up to where a flat thing comes to lie on it; what
    // fills up more and more when that thing is larger is no line but a hollow of the panel, and stays.
    const std::vector<double> one = square(square(z_, cells(0.6), Most), cells(0.6), Least), two = square(square(z_, cells(1.2), Most), cells(1.2), Least);
    smooth_.resize(N);
    for (size_t i = 0; i < N; ++i) smooth_[i] = z_[i] + std::clamp(2 * (one[i] - z_[i]) - (two[i] - z_[i]), 0.0, one[i] - z_[i]);
  }
  bool any() const { return !z_.empty(); }
  /** Whether the panel ends in a side that goes down from it (then its end is only known to a cell). */
  bool sides() const { return sides_; }
  Spot spot(double x, double y) const {
    Spot s;
    s.z = mix(z_, x, y);
    double best = kStep;
    const double rough = s.z;
    for (const Wall& w : look_.walls(f_.at(x, y, rough + kStep), f_.down(), 2 * kStep))
      if (const double z = rough + kStep - w.t; std::fabs(z - rough) <= best) best = std::fabs(z - rough), s = {z, w.thick, true};
    return s;
  }
  /** The height of the panel, and past its end level with that end. */
  double level(double x, double y) const { return mix(z_, x, y); }
  /** How much deeper a thing square to the surface is there, seen straight down. */
  double lean(double x, double y) const { return mix(lean_, x, y); }
  /** The lowest and the highest that the surface is within a cell of kCell from there. */
  double low(double x, double y) const { return mix(low_, x, y); }
  double high(double x, double y) const { return mix(high_, x, y); }
  /** The height of the panel without its lines and other narrow grooves. */
  double smooth(double x, double y) const { return mix(smooth_, x, y); }
  /** Whether the surface is missing anywhere in this box. */
  bool gapIn(vec2 lo, vec2 hi) const {
    const int x0 = std::clamp(int((lo.x - lo_.x) / g_), 0, nx_ - 1), x1 = std::clamp(int((hi.x - lo_.x) / g_) + 1, 0, nx_ - 1), y0 = std::clamp(int((lo.y - lo_.y) / g_), 0, ny_ - 1), y1 = std::clamp(int((hi.y - lo_.y) / g_) + 1, 0, ny_ - 1);
    for (int y = y0; y <= y1; ++y)
      for (int x = x0; x <= x1; ++x)
        if (!found_[at(x, y)]) return true;
    return false;
  }

 private:
  const Look& look_;
  const Axes& f_;
  vec2 lo_;
  double g_ = 0.2;
  int nx_ = 0, ny_ = 0;
  std::vector<double> z_, lean_, low_, high_, smooth_;
  std::vector<uint8_t> found_;
  bool sides_ = false;
  enum Take { Least, Most, Mean };
  /** For every place the least, the most or the mean of those up to r beside it in one direction. */
  std::vector<double> along(const std::vector<double>& v, int r, bool across, Take take) const {
    std::vector<double> out(v.size());
    tbb::parallel_for(0, ny_, [&](int y) {
      for (int x = 0; x < nx_; ++x) {
        const int here = across ? x : y, end = across ? nx_ - 1 : ny_ - 1;
        double got = take == Least ? kFar : take == Most ? -kFar : 0;
        int n = 0;
        for (int k = std::max(0, here - r); k <= std::min(end, here + r); ++k, ++n) {
          const double q = v[across ? at(k, y) : at(x, k)];
          got = take == Least ? std::min(got, q) : take == Most ? std::max(got, q) : got + q;
        }
        out[at(x, y)] = take == Mean ? got / n : got;
      }
    });
    return out;
  }
  std::vector<double> square(const std::vector<double>& v, int r, Take take) const { return along(along(v, r, true, take), r, false, take); }
  size_t at(int x, int y) const { return size_t(y) * size_t(nx_) + size_t(x); }
  vec2 place(int x, int y) const { return {lo_.x + x * g_, lo_.y + y * g_}; }
  double mix(const std::vector<double>& v, double x, double y) const {
    const double fx = std::clamp((x - lo_.x) / g_, 0.0, nx_ - 1.0), fy = std::clamp((y - lo_.y) / g_, 0.0, ny_ - 1.0);
    const int i = std::min(nx_ - 2, int(fx)), j = std::min(ny_ - 2, int(fy));
    const double a = fx - i, b = fy - j;
    return (1 - b) * ((1 - a) * v[at(i, j)] + a * v[at(i + 1, j)]) + b * ((1 - a) * v[at(i, j + 1)] + a * v[at(i + 1, j + 1)]);
  }
};

// ------------------------------------------------------------ shapes, still flat: z is the height over the surface

/**
 * Longer edges cut in two, and the triangles beside them with them, until `off` says they are good:
 * how far the shape will be from an edge between its ends.
 */
void finer(std::vector<vec3>& at, std::vector<std::array<uint64_t, 3>>& tris, double shortest, double give, const std::function<double(const vec3&, const vec3&)>& off) {
  std::set<std::pair<uint64_t, uint64_t>> good;  // looked at before
  for (int round = 0; round < 10; ++round) {
    std::map<std::pair<uint64_t, uint64_t>, uint64_t> mid;  // 0: this edge is good
    const auto key = [](uint64_t a, uint64_t b) { return std::make_pair(std::min(a, b), std::max(a, b)); };
    std::vector<std::pair<uint64_t, uint64_t>> edges;
    for (const auto& t : tris)
      for (size_t k = 0; k < 3; ++k)
        if (mid.emplace(key(t[k], t[(k + 1) % 3]), 0).second) edges.emplace_back(t[k], t[(k + 1) % 3]);
    std::vector<uint8_t> cut(edges.size(), 0);
    tbb::parallel_for(size_t(0), edges.size(), [&](size_t e) {
      const auto one = good.find(key(edges[e].first, edges[e].second));
      const vec3 p = at[edges[e].first], q = at[edges[e].second];
      cut[e] = one == good.end() && manifold::la::length(q - p) > shortest && off(p, q) > give;
    });
    bool any = false;
    for (size_t e = 0; e < edges.size(); ++e) {
      const auto k = key(edges[e].first, edges[e].second);
      if (cut[e]) mid[k] = at.size(), at.push_back(vec3((at[edges[e].first] + at[edges[e].second]) * 0.5)), any = true;
      else good.insert(k);
    }
    if (!any) return;
    std::vector<std::array<uint64_t, 3>> next;
    for (const auto& t : tris) {
      std::array<uint64_t, 3> m;
      size_t n = 0, first = 0;
      for (size_t k = 0; k < 3; ++k) m[k] = mid.at(key(t[k], t[(k + 1) % 3])), n += m[k] > 0;
      if (n == 1 || n == 2)
        while (!(m[first] > 0 && (n == 1 || m[(first + 1) % 3] > 0))) ++first;
      const uint64_t a = t[first], b = t[(first + 1) % 3], c = t[(first + 2) % 3], ab = m[first], bc = m[(first + 1) % 3], ca = m[(first + 2) % 3];
      if (n == 0) next.push_back(t);
      else if (n == 1) next.push_back({a, ab, c}), next.push_back({ab, b, c});
      else if (n == 2) next.push_back({ab, b, bc}), next.push_back({a, ab, bc}), next.push_back({a, bc, c});
      else next.push_back({a, ab, ca}), next.push_back({ab, b, bc}), next.push_back({ca, bc, c}), next.push_back({ab, bc, ca});
    }
    tris = std::move(next);
  }
}
Manifold solidOf(const std::vector<vec3>& at, const std::vector<std::array<uint64_t, 3>>& tris) {
  MeshGL64 g;
  g.numProp = 3;
  for (const vec3& p : at) g.vertProperties.insert(g.vertProperties.end(), {p.x, p.y, p.z});
  for (const auto& t : tris) g.triVerts.insert(g.triVerts.end(), t.begin(), t.end());
  return Manifold(g);
}

/** The corners and the triangles of a solid. */
void cornersOf(const Manifold& m, std::vector<vec3>& at, std::vector<std::array<uint64_t, 3>>& tris) {
  const MeshGL64 g = m.GetMeshGL64();
  std::vector<uint64_t> same(g.NumVert());
  for (size_t v = 0; v < same.size(); ++v) same[v] = v;
  for (size_t k = 0; k < g.mergeFromVert.size(); ++k) same[g.mergeFromVert[k]] = g.mergeToVert[k];
  for (size_t v = 0; v < same.size(); ++v) at.emplace_back(g.vertProperties[v * g.numProp], g.vertProperties[v * g.numProp + 1], g.vertProperties[v * g.numProp + 2]);
  for (size_t t = 0; t < g.NumTri(); ++t) tris.push_back({same[g.triVerts[t * 3]], same[g.triVerts[t * 3 + 1]], same[g.triVerts[t * 3 + 2]]});
}

/** Outlines without their very short sides: a corner so close to the one before it goes. */
Polygons plainer(const Polygons& all, double shortest = 2e-3) {
  Polygons out;
  for (const SimplePolygon& r : all) {
    SimplePolygon q;
    for (const vec2& p : r)
      if (q.empty() || manifold::la::length(p - q.back()) > shortest) q.push_back(p);
    while (q.size() > 1 && !(manifold::la::length(q.front() - q.back()) > shortest)) q.pop_back();
    if (q.size() > 2) out.push_back(std::move(q));
  }
  return out;
}

/** One height of a shape: its outline there. */
struct Level {
  CrossSection area;
  double z;
  bool same = false;  // the outline of the height before it: a wall straight up
};
/**
 * A solid through outlines that shrink on the way up, joined by slanting faces: what a rounded or
 * chamfered edge needs, with the outline itself kept to the last bit.
 */
Manifold through(const std::vector<Level>& levels, double bottom) {
  MeshGL64 g;
  g.numProp = 3;
  std::vector<Polygons> rings;
  for (const Level& l : levels) {
    if (l.area.IsEmpty() || !(l.area.Area() > 1e-6)) break;
    rings.push_back(l.same ? rings.back() : plainer(l.area.ToPolygons()));
  }
  if (rings.empty()) return Manifold();
  const auto corner = [&](const vec2& p, double h) {
    g.vertProperties.insert(g.vertProperties.end(), {p.x, p.y, h});
    return uint64_t(g.vertProperties.size() / 3 - 1);
  };
  // Each ring's corners, once per height it is used at.
  const auto ids = [&](const Polygons& p, double h) {
    std::vector<uint64_t> out;
    for (const SimplePolygon& r : p)
      for (const vec2& q : r) out.push_back(corner(q, h));
    return out;
  };
  const auto cap = [&](const Polygons& p, const std::vector<uint64_t>& id, bool up) {
    for (const auto& t : manifold::Triangulate(p)) g.triVerts.insert(g.triVerts.end(), {id[size_t(t[0])], id[size_t(up ? t[1] : t[2])], id[size_t(up ? t[2] : t[1])]});
  };
  const auto wall = [&](const Polygons& p, const std::vector<uint64_t>& low, const std::vector<uint64_t>& high) {
    size_t n = 0;
    for (const SimplePolygon& r : p) {
      for (size_t i = 0; i < r.size(); ++i) {
        const size_t a = n + i, b = n + (i + 1) % r.size();
        g.triVerts.insert(g.triVerts.end(), {low[a], low[b], high[b], low[a], high[b], high[a]});
      }
      n += r.size();
    }
  };
  const std::vector<uint64_t> low = ids(rings[0], bottom);
  std::vector<uint64_t> now = ids(rings[0], levels[0].z);
  cap(rings[0], low, false), wall(rings[0], low, now);
  for (size_t k = 1; k < rings.size(); ++k) {
    std::vector<uint64_t> id = now, next = ids(rings[k], levels[k].z);
    if (levels[k].same) {
      wall(rings[k], now, next), now = std::move(next);
      continue;
    }
    // The faces between two outlines, seen from above: the lower one with the higher one as a hole in it.
    Polygons both = rings[k - 1];
    size_t from = 0;
    for (const SimplePolygon& r : rings[k]) {
      both.emplace_back(r.rbegin(), r.rend());
      for (size_t i = 0; i < r.size(); ++i) id.push_back(next[from + r.size() - 1 - i]);
      from += r.size();
    }
    cap(both, id, true);
    now = std::move(next);
  }
  cap(rings.back(), now, true);
  return Manifold(g);
}

/**
 * An outline moved out (or in). Its corners are truly round, so that one outline never runs through
 * the next, and without the tiny pieces that come of that (step: how far the next outline is).
 */
CrossSection moved(const CrossSection& area, double by, double step) { return area.Offset(by, Join::Round, 2, {48}).Simplify(std::min(2e-3, step / 8)); }

/** An edge from its foot to its top: how far in from the outline, and how far up. c high and wide. */
struct Slope {
  double c = 0;
  std::vector<std::pair<double, double>> at;
};
struct Edge {
  std::string kind = "sharp";
  double size = 0;
  /**
   * The edge where there is room for one `most` high. It goes on a little past the surface that will
   * end it, so that the two cut each other cleanly and do not graze. meets: so far in the edges of the
   * narrowest part meet each other in a ridge; from there on small steps come close to that.
   */
  Slope slope(double most, double meets = kFar) const {
    constexpr double more = 0.02;
    Slope s;
    s.c = std::min(size, most);
    if (kind == "sharp" || !(s.c > 1e-3)) return {};
    if (kind == "chamfer") {
      const double under = s.c > most - more ? more : 0;
      s.at = {{-under, -under}, {s.c + more, s.c + more}};
    } else {
      const int n = std::clamp(int(std::ceil(kPi / 4 / std::acos(1 - std::min(0.003 / s.c, 0.5)))), 3, 12);  // (within 0.003 mm of round)
      for (int k = 0; k < n; ++k) s.at.emplace_back(s.c * (1 - std::cos(k * kPi / 2 / n)), s.c * std::sin(k * kPi / 2 / n));
      s.at.emplace_back(s.at.back().first + (s.c + more - s.at.back().second) / 0.6, s.c + more);
    }
    std::vector<std::pair<double, double>> all{s.at[0]};
    const auto go = [&](double x, double y, double step) {
      const auto [x0, y0] = all.back();
      const int n = std::max(1, int(std::ceil((x - x0) / step - 1e-9)));
      for (int i = 1; i <= n; ++i) all.emplace_back(x0 + (x - x0) * i / n, y0 + (y - y0) * i / n);
    };
    const double from = meets - 0.02, fine = std::max(0.02, s.c / 20);
    for (size_t k = 1; k < s.at.size(); ++k) {
      const auto [x0, y0] = s.at[k - 1];
      const auto [x, y] = s.at[k];
      if (from > x0 + 0.01 && from < x - 0.01) go(from, y0 + (y - y0) * (from - x0) / (x - x0), 0.25);
      go(x, y, from < x - 0.01 ? fine : 0.25);
    }
    s.at = std::move(all);
    return s;
  }
};

/** The least there is between two outlines of it. */
double gapIn(const Slope& s) {
  double least = kFar;
  for (size_t k = 1; k < s.at.size(); ++k) least = std::min(least, s.at[k].first - s.at[k - 1].first);
  return least;
}

Manifold upright(const CrossSection& area, double lo, double hi) { return Manifold::Extrude(plainer(area.ToPolygons()), hi - lo).Translate(vec3(0, 0, lo)); }

/** Whether parts of an outline are too narrow for something so wide on both their sides (its corners do not count). */
bool tooNarrow(const CrossSection& area, double c) {
  const CrossSection rest = area - area.Offset(-c, Join::Round, 2, {48}).Offset(c + 2e-3, Join::Round, 2, {48});
  for (const CrossSection& part : rest.Decompose())
    if (part.Area() > 3 * c * c || !part.Offset(-0.35 * c, Join::Round, 2, {48}).IsEmpty()) return true;
  return false;
}

/** What stands out: from lo up to hi, its upper edge as asked, and inside that edge `past` more. */
Manifold raised(const CrossSection& area, double lo, double hi, double past, const Edge& edge, double meets, bool& plain) {
  if (const Slope s = edge.slope(hi - std::max(lo, 0.0), meets); !s.at.empty()) {
    std::vector<Level> all;
    for (const auto& p : s.at) all.push_back({p.first != 0 ? moved(area, -p.first, gapIn(s)) : area, hi - s.c + p.second});
    all.push_back({all.back().area, hi + past, true});
    const Manifold m = through(all, lo);
    if (m.Status() == Manifold::Error::NoError && m.Volume() > 0) return m;
    plain = true;
  }
  return upright(area, lo, hi + past);
}
/** What is cut away: from `past` under lo up to top and on, wider at the top where its edge is not sharp. */
Manifold sunk(const CrossSection& area, double lo, double top, double past, const Edge& edge, double meets, bool& plain) {
  if (const Slope s = edge.slope(top - lo, meets); !s.at.empty()) {
    // Built upside down, from the wide outline over the surface to its floor.
    const CrossSection over = area.Mirror(vec2(0, 1));
    std::vector<Level> all;
    for (size_t k = s.at.size(); k-- > 0;) all.push_back({s.at[k].first != 0 ? moved(over, s.at[k].first, gapIn(s)) : over, s.c - s.at[k].second});
    all.push_back({all.back().area, top - lo + past, true});
    const Manifold m = through(all, -kOver);
    if (m.Status() == Manifold::Error::NoError && m.Volume() > 0) return m.Transform(manifold::mat3x4(vec3(1, 0, 0), vec3(0, -1, 0), vec3(0, 0, -1), vec3(0, 0, top)));
    plain = true;
  }
  return upright(area, lo - past, top + kOver);
}

// ------------------------------------------------------------ letters and stamps

/** A text, or a stamp on one side of the car. */
struct Letters {
  std::string name;
  Axes f;
  CrossSection area;
  bool cut = false;
  double depth = 0.3;
  // A filler cap: this ring goes the other way, so deep from the cap's own top (or up from its floor).
  CrossSection ring;
  double ringDeep = 0;
};

Axes frameOf(const V3& at, const V3& normal, V3 up, double angle) {
  Axes f;
  f.o = at, f.w = unit(normal);
  if (!(dot(f.w, f.w) > 0)) throw StepError("It does not know which way the body faces there. Place it on the body again.");
  f.v = unit(flatTo(up, f.w));
  if (!(length(flatTo(up, f.w)) > 1e-6)) f.v = unit(flatTo(std::fabs(f.w[0]) < 0.9 ? V3{1, 0, 0} : V3{0, 1, 0}, f.w));
  f.u = cross(f.v, f.w);
  const double a = angle * kPi / 180, c = std::cos(a), s = std::sin(a);
  const V3 u = plus(times(f.u, c), f.v, s), v = plus(times(f.v, c), f.u, -s);
  f.u = u, f.v = v;
  return f;
}

std::vector<Letters> textsOf(const json& params) {
  std::vector<Letters> out;
  int i = 0;
  for (const json& t : params["texts"]) {
    ++i;
    if (!t.is_object()) throw StepError("This text step is damaged. Remove it and make it again.");
    Letters l;
    l.name = word(t, "name", ("Text " + std::to_string(i)).c_str());
    l.depth = num(t, "depth", 0.3);
    if (!(l.depth > 0)) throw StepError("Enter how far the text stands out or goes in.");
    l.cut = word(t, "mode", "raise") == "cut";
    const V3 at = three(t, "at", "Place the text on the body first."), n = three(t, "normal", "Place the text on the body first.");
    l.f = frameOf(at, n, t.contains("up") && isThree(t["up"]) ? three(t, "up", "") : V3{0, 0, 1}, num(t, "angle", 0));
    const double side = yes(t, "flip") ? -1 : 1;
    Polygons polys;
    if (t.contains("polys") && t["polys"].is_array())
      for (const json& r : t["polys"]) {
        SimplePolygon ring;
        for (const json& q : r) {
          if (!q.is_array() || q.size() < 2 || !q[0].is_number() || !q[1].is_number()) throw StepError("The letters of " + l.name + " are damaged. Type it again.");
          ring.push_back({side * q[0].get<double>(), q[1].get<double>()});
        }
        if (ring.size() >= 3) polys.push_back(std::move(ring));
      }
    if (polys.empty()) throw StepError("A text has no letters. Type it again.");
    l.area = CrossSection::EvenOdd(plainer(polys)).Simplify(2e-3);  // (a letter and its holes, without the specks that come of drawing them)
    out.push_back(std::move(l));
  }
  return out;
}

CrossSection disc(double r) {
  const int n = std::clamp(int(std::ceil(kPi / std::acos(1 - std::min(kSag / std::max(r, 1e-6), 0.5)) / 4)) * 4, 12, 128);
  SimplePolygon q;
  for (int i = 0; i < n; ++i) q.push_back({r * std::cos(2 * kPi * i / n), r * std::sin(2 * kPi * i / n)});
  return CrossSection(q);
}

/** The stamp's shapes from its settings, on one side of the car or on both. */
std::vector<Letters> stampOf(const json& p) {
  struct Usual {
    double height;
    int count, rows;
    double gap;
  };
  static const std::map<std::string, Usual> kinds{{"louvres", {0.8, 5, 1, 0.8}}, {"rivets", {1, 8, 1, 1.2}}, {"filler", {1, 1, 1, 0}}, {"grille", {0.8, 6, 3, 0.6}}, {"duct", {3, 1, 1, 0}}};
  const std::string kind = word(p, "kind", "");
  const auto k = kinds.find(kind);
  if (k == kinds.end()) throw StepError("Choose a stamp.");
  const auto given = [&](const char* key) { return p.contains(key) && !p[key].is_null(); };
  const V3 at = three(p, "at", "Place the stamp on the body first."), n = three(p, "normal", "Place the stamp on the body first.");
  if (!(length(n) > 0.5)) throw StepError("Place the stamp on the body first.");
  const double size = num(p, "size", 0), height = num(p, "height", given("height") ? -1 : k->second.height), gap = num(p, "gap", given("gap") ? -1 : k->second.gap), depth = num(p, "depth", 0);
  const double count = num(p, "count", given("count") ? -1 : k->second.count), rows = num(p, "rows", given("rows") ? -1 : k->second.rows);
  if (!(size >= 0.2 && size <= 100)) throw StepError("Give the stamp a size between 0.2 and 100 mm.");
  if (!(height >= 0.1 && height <= 50)) throw StepError("Give the stamp a height between 0.1 and 50 mm.");
  if (!(count >= 1 && count <= 60 && count == std::floor(count))) throw StepError("Give a count between 1 and 60.");
  if (!(rows >= 1 && rows <= 30 && rows == std::floor(rows))) throw StepError("Give between 1 and 30 rows.");
  if (!(gap >= 0 && gap <= 50)) throw StepError("Give a gap between 0 and 50 mm.");
  if (!(depth > 0 && depth <= 5)) throw StepError("Give the stamp a depth between 0 and 5 mm.");
  const std::string mode = word(p, "mode", "");
  if (mode != "raise" && mode != "cut") throw StepError("Choose raised or pressed in.");

  Letters l;
  l.name = "The stamp", l.cut = mode == "cut", l.depth = depth;
  const auto row = [](int i, int many, double pitch) { return (i - (many - 1) / 2.0) * pitch; };
  const int many = int(count), lines = int(rows);
  std::vector<CrossSection> parts;
  if (kind == "louvres") {
    // Slots with round ends, one above the other.
    const double r = std::min(height, size) / 2;
    const CrossSection end = disc(r), slot = CrossSection::Hull({end.Translate({size / 2 - r, 0}), end.Translate({r - size / 2, 0})});
    for (int i = 0; i < many; ++i) parts.push_back(slot.Translate({0, row(i, many, height + gap)}));
  } else if (kind == "rivets") {
    const CrossSection head = disc(size / 2);
    for (int i = 0; i < many; ++i) parts.push_back(head.Translate({row(i, many, size + gap), 0}));
  } else if (kind == "filler") {
    // A cap with a groove in it, a little in from its edge: wide enough for a resin printer's finest line.
    const double r = size / 2, groove = std::max(0.3, r * 0.1), out = r * 0.78;
    parts.push_back(disc(r));
    l.ring = disc(out);
    if (out - groove > 0.05) l.ring = l.ring - disc(out - groove);
    l.ringDeep = std::min(depth, 0.3);
  } else if (kind == "grille") {
    const CrossSection hole = CrossSection::Square({size, height}, true);
    for (int j = 0; j < lines; ++j)
      for (int i = 0; i < many; ++i) parts.push_back(hole.Translate({row(i, many, size + gap), row(j, lines, height + gap)}));
  } else {
    // A duct: narrow at its front, opening out in curved sides to its mouth at the rear.
    SimplePolygon q;
    const auto half = [&](int i) { const double t = i / 24.0; return height / 2 * (0.18 + 0.82 * t * t); };
    for (int i = 0; i <= 24; ++i) q.push_back({-size / 2 + size * i / 24, -half(i)});
    for (int i = 24; i >= 0; --i) q.push_back({-size / 2 + size * i / 24, half(i)});
    parts.push_back(CrossSection(q));
  }
  l.area = CrossSection::BatchBoolean(parts, OpType::Add);
  // Shapes with no gap between them would touch along a line only: they are made one.
  if (gap < 0.01 && parts.size() > 1) l.area = l.area.Offset(0.006, Join::Miter).Offset(-0.004, Join::Miter);
  // On a panel facing up its up is along the car, so louvres run across it; on a side, up is up.
  const V3 up = std::fabs(unit(n)[2]) > 0.7 ? V3{1, 0, 0} : V3{0, 0, 1};
  const double angle = num(p, "angle", 0);
  l.f = frameOf(at, n, up, angle);
  std::vector<Letters> out{l};
  if (yes(p, "pair")) {
    Letters m = l;
    m.name = "The stamp on the other side";
    m.f = frameOf({at[0], -at[1], at[2]}, {n[0], -n[1], n[2]}, up, -angle);
    m.area = l.area.Mirror(vec2(1, 0));  // (turned over, as in a mirror)
    out.push_back(std::move(m));
  }
  return out;
}

/** How thick the wall is under a cut, over a grid of places in its outline: the thin end of it, past the odd spot (a skin: far). */
double wallUnder(const Ground& ground, const CrossSection& area) {
  const manifold::Rect b = area.Bounds();
  const double step = std::clamp(std::max(b.max.x - b.min.x, b.max.y - b.min.y) / 40, 0.1, 0.5);
  const MeshGL64 g = Manifold::Extrude(area.ToPolygons(), 0.1).RefineToLength(step).GetMeshGL64();
  std::vector<double> thick(g.NumVert(), kFar);
  tbb::parallel_for(size_t(0), size_t(g.NumVert()), [&](size_t v) {
    if (g.vertProperties[v * g.numProp + 2] < 0.05) return;
    const Spot s = ground.spot(g.vertProperties[v * g.numProp], g.vertProperties[v * g.numProp + 1]);
    if (s.found && s.thick > 0) thick[v] = s.thick;
  });
  std::vector<double> some;
  for (const double t : thick)
    if (std::isfinite(t)) some.push_back(t);
  if (some.empty()) return kFar;
  const size_t k = some.size() / 20;
  std::nth_element(some.begin(), some.begin() + std::ptrdiff_t(k), some.end());
  return some[k];
}

/** The thinnest the wall is anywhere under these places (a skin, or no wall: far). */
double thinnest(const Ground& ground, const manifold::Rect& b) {
  double thin = kFar;
  for (int y = 0; y <= 24; ++y)
    for (int x = 0; x <= 24; ++x)
      if (const Spot s = ground.spot(b.min.x + (b.max.x - b.min.x) * x / 24, b.min.y + (b.max.y - b.min.y) * y / 24); s.found && s.thick > 0) thin = std::min(thin, s.thick);
  return thin;
}

/**
 * The wall under a detail, cut out of the body: moved straight out or in, its own surface is the top
 * of a letter or the floor of a cut. So every crease and line of the panel runs on in it, as sharp
 * as it is, and as sound as the body is: seen from above nothing moves, so nothing can cross.
 * All in the frame: z is the height.
 */
class Panel {
 public:
  Panel(const work::Body& body, const Ground& ground, const Axes& f, const manifold::Rect& b, double deep) : ground_(ground), b_(b) {
    double lo = kFar, hi = -kFar;
    thin_ = kFar;
    for (int y = 0; y <= 40; ++y)
      for (int x = 0; x <= 40; ++x) {
        const double px = b.min.x + (b.max.x - b.min.x) * x / 40, py = b.min.y + (b.max.y - b.min.y) * y / 40;
        const double l = ground.low(px, py), h = ground.high(px, py);
        lo = std::min(lo, l), hi = std::max(hi, h), drop_ = std::max(drop_, h - l);
        if (const Spot s = ground.spot(px, py); s.found && s.thick > 0) thin_ = std::min(thin_, s.thick);
      }
    thin_ = std::max(thin_, 0.05);
    lo -= 3 * deep + 4, hi += 3 * deep + 2;
    const vec3 size(b.max.x - b.min.x + 0.4, b.max.y - b.min.y + 0.4, hi - lo);
    const Manifold all = (body.solid ^ Manifold::Cube(size).Translate(vec3(b.min.x - 0.2, b.min.y - 0.2, lo)).Transform(f.toWorld())).Transform(f.toLocal());
    if (all.Status() != Manifold::Error::NoError || all.IsEmpty()) return;
    cornersOf(all.Simplify(1e-3), at_, tris_);  // (without the body's hairlines: those are new faces here, and get cleared after the change)
    // (a large triangle beside a bend: more corners, so that it is moved the same all over)
    const auto lean = [&](const vec3& p) { return ground.lean(p.x, p.y); };
    finer(at_, tris_, 0.3, 0.01, [&](const vec3& a, const vec3& c) { return std::fabs(lean((a + c) * 0.5) - (lean(a) + lean(c)) / 2); });
  }
  bool any() const { return !tris_.empty(); }
  /** Everything from h over the surface down to `down` lower. foot: it stands in the wall, and does not come out at its back. */
  Manifold under(double h, double down, bool foot) const {
    std::vector<Manifold> parts;
    // One of them is as deep as the wall is thick; the next one goes on where it ends. From `from` over
    // the surface (and h with it, where it leans) as far down as `to`.
    const auto stack = [&](double high, double from, double to) {
      const double step = std::max(0.5 * thin_, (from - to) / 60);
      for (double at = from;; at -= step) {
        parts.push_back(moved(high, at));
        if (at - to <= 0.8 * thin_) break;
      }
    };
    const double near = drop_ + 0.3;
    if (!foot) stack(h, 0, -down - near);
    else if (h < 2 * near) stack(h, 0, std::min(0.0, 0.2 * thin_ - h));
    else {
      // (a high letter on a thin wall: only its top and its foot follow the panel, what is between is plain)
      stack(h, 0, -near), stack(0, near, -0.2 * thin_);
      parts.push_back(sheet([&](double x, double y) { return ground_.high(x, y) + 0.1; }, [&](double x, double y) { return ground_.low(x, y) + h * ground_.lean(x, y) - 0.1; }));
    }
    // Beside a high side that leans over, as at the edge of a roof, those leave stairs: straight down from all that faces up it is one smooth face.
    std::vector<uint32_t> up;
    for (const auto& t : tris_) {
      const vec3 a = at_[t[0]], b = at_[t[1]], c = at_[t[2]];
      const auto high = [&](const vec3& p) { return ground_.high(p.x, p.y) - ground_.low(p.x, p.y) > 0.6 || ground_.gapIn(vec2(p.x, p.y) - vec2(0.3), vec2(p.x, p.y) + vec2(0.3)); };
      if ((b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x) > 1e-12 && (high(a) || high(b) || high(c)))
        for (const uint64_t v : t) up.push_back(uint32_t(v));
    }
    if (!up.empty()) parts.push_back(betweenSheets(up, [&](uint32_t v) {
      const vec3 p = at_[v];
      const double z = p.z + h * ground_.lean(p.x, p.y);
      return std::array<V3, 2>{V3{p.x, p.y, z}, V3{p.x, p.y, foot ? p.z - 0.2 * std::min(thin_, 1.5) : z - down - near}};
    }));
    return Manifold::BatchBoolean(parts, OpType::Add);
  }
  /** A slab from lo under to hi over all that the surface does close by. */
  Manifold slab(double lo, double hi) const {
    return sheet([&](double x, double y) { return ground_.low(x, y) + lo * ground_.lean(x, y) - 0.05; }, [&](double x, double y) { return ground_.high(x, y) + hi * ground_.lean(x, y) + 0.1; });
  }

 private:
  const Ground& ground_;
  manifold::Rect b_;
  std::vector<vec3> at_;
  std::vector<std::array<uint64_t, 3>> tris_;
  double thin_ = kFar, drop_ = 0;
  /** The panel h higher, square to it, and `more` straight up. */
  Manifold moved(double h, double more) const {
    std::vector<vec3> at = at_;
    for (vec3& p : at) p.z += h * ground_.lean(p.x, p.y) + more;
    return solidOf(at, tris_);
  }
  /** What lies between two heights, all over the ground. */
  Manifold sheet(const std::function<double(double, double)>& lo, const std::function<double(double, double)>& hi) const {
    const CrossSection on = CrossSection(SimplePolygon{{b_.min.x - 0.1, b_.min.y - 0.1}, {b_.max.x + 0.1, b_.min.y - 0.1}, {b_.max.x + 0.1, b_.max.y + 0.1}, {b_.min.x - 0.1, b_.max.y + 0.1}});
    return Manifold::Extrude(on.ToPolygons(), 1).RefineToLength(kCell).Warp([&](vec3& p) { p.z = p.z > 0.5 ? hi(p.x, p.y) : lo(p.x, p.y); });
  }
};

/** A flat shape laid on the panel as if it had no lines in it. Still in the frame. */
Manifold laid(const Manifold& flat, const Ground& ground) {
  std::vector<vec3> at;
  std::vector<std::array<uint64_t, 3>> tris;
  cornersOf(flat, at, tris);
  const auto up = [&](const vec3& p) { return ground.smooth(p.x, p.y) + p.z * ground.lean(p.x, p.y); };
  // (more corners only where the panel bends)
  finer(at, tris, 0.15, 0.004, [&](const vec3& a, const vec3& b) {
    double most = 0;
    for (const double k : {0.25, 0.5, 0.75}) most = std::max(most, std::fabs(up(a + (b - a) * k) - up(a) * (1 - k) - up(b) * k));
    return most;
  });
  for (vec3& p : at) p.z = up(p);
  return solidOf(at, tris);
}

/** Where the body has its surface, as an outline on the frame's ground: its outer skin there, seen from above. */
CrossSection surfaceIn(const work::Body& body, const Ground& ground, const Axes& f, const manifold::Rect& b) {
  const Polygons all{{{b.min.x - 0.2, b.min.y - 0.2}, {b.max.x + 0.2, b.min.y - 0.2}, {b.max.x + 0.2, b.max.y + 0.2}, {b.min.x - 0.2, b.max.y + 0.2}}};
  const double cell = std::clamp(std::max(b.max.x - b.min.x, b.max.y - b.min.y) / 80, 0.15, 0.5);
  const Manifold sheet = Manifold::Extrude(all, 0.3).RefineToLength(cell).Warp([&](vec3& p) {
    const Spot s = ground.spot(p.x, p.y);
    p.z = s.z + (p.z > 0.15 ? 0.1 : -std::min(0.2, s.thick > 0 ? s.thick / 2 : 0.2));
  });
  const CrossSection on = CrossSection::NonZero((body.solid ^ sheet.Transform(f.toWorld())).Transform(f.toLocal()).Project());
  if (!ground.sides()) return on;
  // (its end along such a side comes out in small teeth: evened out)
  constexpr double r = 0.3;
  return on.Offset(-r, Join::Round, 2, {32}).Offset(2 * r, Join::Round, 2, {32}).Offset(-r, Join::Round, 2, {32}).Simplify(5e-3);
}

/**
 * How deep under a place on the panel a thing behind it can go before it shows from outside: past a cut-off lower edge that
 * leans away under the panel one looks in at it from the side. floor: as deep as it wants to be. In heights of the frame.
 */
class Sight {
 public:
  Sight(const Look& look, const Axes& f) : look_(look), f_(f) {
    // Straight at the panel, and level with the ground.
    ways_.push_back(f.w);
    const V3 level = V3{f.w[0], f.w[1], 0};
    if (length(level) > 0.3) ways_.push_back(unit(level));
    for (const auto& d : kLookAll)
      if (const V3 way{d[0], d[1], d[2]}; std::fabs(way[2]) < 0.35 && dot(way, f.w) > 0.6) ways_.push_back(way);
  }
  double least(double x, double y, double top, double floor) const {
    if (floor >= top || !shows(x, y, floor)) return floor;
    double good = top;
    for (int k = 0; k < 6; ++k) {
      const double mid = (good + floor) / 2;
      (shows(x, y, mid) ? floor : good) = mid;
    }
    return good;
  }

 private:
  const Look& look_;
  const Axes& f_;
  std::vector<V3> ways_;
  bool shows(double x, double y, double z) const {
    const V3 p = f_.at(x, y, z);
    return std::any_of(ways_.begin(), ways_.end(), [&](const V3& w) { return !look_.cast()->anyHit(p, w); });
  }
};

/** Whether another wall lies less than `far` under the one there: under a lip that hangs over a pane or a panel is the outside again. */
bool moreUnder(const Look& look, const Axes& f, double x, double y, const Spot& s, double far) {
  return std::isfinite(s.thick) && look.walls(f.at(x, y, s.z + 0.05), f.down(), 0.05 + s.thick + far).size() > 1;
}

/** The layer kept behind a cut, only where the wall is too thin for the cut and what has to stay. */
Manifold layerBehind(const Look& look, const CrossSection& on, const Ground& ground, const Axes& f, const CrossSection& area, double deep, double keep) {
  const CrossSection region = area.Offset(keep, Join::Round, 2, {48});
  const manifold::Rect b = region.Bounds();
  const double cell = std::clamp(std::max(b.max.x - b.min.x, b.max.y - b.min.y) / 100, 0.15, 0.4);
  const int nx = int(std::ceil((b.max.x - b.min.x) / cell)) + 1, ny = int(std::ceil((b.max.y - b.min.y) / cell)) + 1;
  std::vector<uint8_t> thin(size_t(nx) * size_t(ny), 0);
  tbb::parallel_for(0, ny, [&](int y) {
    for (int x = 0; x < nx; ++x) {
      const double px = b.min.x + x * cell, py = b.min.y + y * cell;
      const Spot s = ground.spot(px, py);
      thin[size_t(y) * size_t(nx) + size_t(x)] = s.found && s.thick > 0 && s.thick < (deep + keep) * ground.lean(px, py) - 0.01 && !moreUnder(look, f, px, py, s, (deep + keep) * ground.lean(px, py));
    }
  });
  std::vector<CrossSection> strips;  // (runs of cells, a row at a time)
  for (int y = 0; y < ny; ++y)
    for (int x = 0; x < nx; ++x) {
      if (!thin[size_t(y) * size_t(nx) + size_t(x)]) continue;
      const int from = x;
      while (x + 1 < nx && thin[size_t(y) * size_t(nx) + size_t(x) + 1]) ++x;
      strips.push_back(CrossSection::Square({(x - from + 2) * cell, 2 * cell}).Translate({b.min.x + (from - 1) * cell, b.min.y + (y - 1) * cell}));
    }
  if (strips.empty()) return Manifold();
  const CrossSection foot = (CrossSection::BatchBoolean(strips, OpType::Add) ^ region ^ on.Offset(-0.1, Join::Miter)).Simplify(2e-3);
  if (foot.IsEmpty() || !(foot.Area() > 1e-4)) return Manifold();
  // Its top and its bottom at a place, and how high and how deep they may be at most.
  struct Ends {
    double top, floor, most, least, back;  // back: of the wall itself
    bool any() const { return top - floor > 0.011; }
  };
  const Sight sight(look, f);
  const auto ends = [&](double x, double y) {
    const Spot s = ground.spot(x, y);
    Ends e{0, 0, kFar, -kFar, s.z - s.thick};
    // (never down the side where the panel ends: there it would hang in a window)
    e.floor = std::max(s.z, ground.level(x, y) - 0.1) - (deep + keep) * ground.lean(x, y);
    const bool wall = std::isfinite(s.thick);
    e.top = wall ? e.back + std::min(kIn, s.thick / 2) : e.floor + 0.05;
    if (wall && s.found && s.thick > 0)
      if (const double z = sight.least(x, y, e.back, e.floor); z > e.floor) e.least = z;
    // (at the foot of a step it stays under the lower side: it would come out of that)
    constexpr double beside = 0.1;
    for (int k = 0; k < 8; ++k)
      if (const Spot q = ground.spot(x + beside * std::cos(k * kPi / 4), y + beside * std::sin(k * kPi / 4)); q.found) e.most = std::min(e.most, q.z - std::min(0.08, q.thick / 2));
    e.floor = std::max(e.floor, e.least);
    if (e.least > e.back - 0.05) e.floor = e.least = e.top;  // (there is only the edge itself)
    if (wall && moreUnder(look, f, x, y, s, (deep + keep) * ground.lean(x, y))) e.floor = e.least = e.top;
    if (e.floor > e.top - 0.01) e.floor = e.top - 0.01;  // (nothing: it stays in the wall)
    else e.top = std::max(std::min(e.top, e.most), e.floor + 0.01);
    return e;
  };
  std::vector<vec3> at;
  std::vector<std::array<uint64_t, 3>> all, tris;
  cornersOf(Manifold::Extrude(foot.ToPolygons(), 1).RefineToLength(std::max(cell, 0.35)), at, all);
  for (const auto& t : all)  // (its upper face: top and bottom get the same triangles, so that they never meet)
    if (std::min({at[t[0]].z, at[t[1]].z, at[t[2]].z}) > 0.99) tris.push_back(t);
  // (finer only where straight from one corner to the next it would come out of the wall, let go of it, or go on past its end)
  finer(at, tris, 0.07, 0.03, [&](const vec3& a, const vec3& c) {
    const Ends ea = ends(a.x, a.y), ec = ends(c.x, c.y);
    double worst = 0;
    for (const double k : {0.25, 0.5, 0.75}) {
      const Ends e = ends(a.x + (c.x - a.x) * k, a.y + (c.y - a.y) * k);
      const double top = ea.top * (1 - k) + ec.top * k, floor = ea.floor * (1 - k) + ec.floor * k;
      worst = std::max({worst, top - e.most, e.any() ? e.back - top : 0.0, e.least - floor, std::fabs(e.floor - floor) - 0.15});
    }
    return worst;
  });
  std::vector<Ends> high(at.size());
  tbb::parallel_for(size_t(0), at.size(), [&](size_t i) { high[i] = ends(at[i].x, at[i].y); });
  std::vector<uint32_t> sheet;
  for (const auto& t : tris)
    if (std::any_of(t.begin(), t.end(), [&](uint64_t v) { return high[v].any(); }))
      for (const uint64_t v : t) sheet.push_back(uint32_t(v));
  if (sheet.empty()) return Manifold();
  return betweenSheets(sheet, [&](uint32_t v) { return std::array<V3, 2>{V3{at[v].x, at[v].y, high[v].top}, V3{at[v].x, at[v].y, high[v].floor}}; }).Transform(f.toWorld());
}

// ------------------------------------------------------------ after the change

/**
 * Closed bits that hold on to nothing of the body go when they are next to nothing, or when
 * `layers` says that only a layer behind a cut was added. In a body turned inside out as well.
 */
int dust(work::Done& d, bool layers) {
  const size_t F = d.mesh.faceCount();
  std::vector<uint32_t> up(d.mesh.vertexCount());
  for (size_t v = 0; v < up.size(); ++v) up[v] = uint32_t(v);
  const auto root = [&](uint32_t v) {
    while (up[v] != v) v = up[v] = up[up[v]];
    return v;
  };
  for (size_t t = 0; t < F; ++t)
    for (size_t k = 1; k < 3; ++k) {
      const uint32_t a = root(d.mesh.idx[t * 3]), b = root(d.mesh.idx[t * 3 + k]);
      if (a != b) up[std::max(a, b)] = std::min(a, b);
    }
  struct Lump {
    double volume = 0;
    bool own = false;
    V3 o{0, 0, 0};
  };
  std::map<uint32_t, Lump> lumps;
  const auto at = [&](size_t t, size_t k) { const size_t v = size_t(d.mesh.idx[t * 3 + k]) * 3; return V3{d.mesh.pos[v], d.mesh.pos[v + 1], d.mesh.pos[v + 2]}; };
  for (size_t t = 0; t < F; ++t) {
    const auto put = lumps.try_emplace(root(d.mesh.idx[t * 3]));
    Lump& l = put.first->second;
    if (put.second) l.o = at(t, 0);
    l.own = l.own || d.from[t] >= 0;
    l.volume += dot(minus(at(t, 0), l.o), cross(minus(at(t, 1), l.o), minus(at(t, 2), l.o))) / 6;
  }
  const auto goes = [&](const Lump& l) { return !l.own && (layers || std::fabs(l.volume) < 1e-3); };
  int gone = 0;
  for (const auto& l : lumps) gone += goes(l.second);
  if (!gone) return 0;
  Mesh m;
  std::vector<int32_t> from;
  std::vector<uint8_t> used(d.mesh.vertexCount(), 0);
  for (size_t t = 0; t < F; ++t) {
    if (goes(lumps.at(root(d.mesh.idx[t * 3])))) continue;
    from.push_back(d.from[t]);
    for (size_t k = 0; k < 3; ++k) m.idx.push_back(d.mesh.idx[t * 3 + k]), used[d.mesh.idx[t * 3 + k]] = 1;
  }
  std::vector<uint32_t> to(used.size(), 0);  // (the corners keep their order)
  for (size_t v = 0, n = 0; v < used.size(); ++v)
    if (used[v]) {
      to[v] = uint32_t(n++);
      for (size_t k = 0; k < 3; ++k) m.pos.push_back(d.mesh.pos[v * 3 + k]);
    }
  for (uint32_t& v : m.idx) v = to[v];
  d.mesh = std::move(m), d.from = std::move(from);
  return gone;
}

double volumeOf(const Mesh& m) {
  double v = 0;
  if (m.pos.empty()) return 0;
  const V3 o{m.pos[0], m.pos[1], m.pos[2]};
  const auto at = [&](uint32_t i) { return V3{m.pos[size_t(i) * 3] - o[0], m.pos[size_t(i) * 3 + 1] - o[1], m.pos[size_t(i) * 3 + 2] - o[2]}; };
  for (size_t t = 0; t + 2 < m.idx.size(); t += 3) v += dot(at(m.idx[t]), cross(at(m.idx[t + 1]), at(m.idx[t + 2])));
  return v / 6;
}

/** The area of a body's lids in a solid made from it. */
double lidsIn(const Manifold& m, uint32_t lid) {
  const MeshGL64 g = m.GetMeshGL64();
  double area = 0;
  const auto at = [&](uint64_t v) { return V3{g.vertProperties[v * g.numProp], g.vertProperties[v * g.numProp + 1], g.vertProperties[v * g.numProp + 2]}; };
  for (size_t r = 0; r + 1 < g.runIndex.size() && r < g.runOriginalID.size(); ++r)
    if (g.runOriginalID[r] == lid)
      for (size_t t = g.runIndex[r]; t < g.runIndex[r + 1]; t += 3) {
        const V3 a = at(g.triVerts[t]);
        area += length(cross(minus(at(g.triVerts[t + 1]), a), minus(at(g.triVerts[t + 2]), a))) / 2;
      }
  return area;
}

/**
 * What stands out of a single skin becomes one surface with it: what is behind the skin goes, and
 * the skin under it opens. Not where that would change the open side itself: a piece that does is
 * left in c, for the core to put there by itself, and so are those in `walls`: they belong to a wall.
 * The mesh it gives is the body for the rest.
 */
bool onSkin(const work::Body& body, work::Change& c, const Tape& tape, work::Done& done, const std::vector<std::string>& walls) {
  std::vector<Box> where;
  for (const work::Named& n : c.adds) where.push_back(n.solid.BoundingBox());
  const Manifold taped = tape.empty() ? Manifold() : tapeSolid(tape, where);
  const double lids = body.lidId ? lidsIn(body.solid, body.lidId) : 0;
  std::vector<work::Named> rest;
  std::vector<std::string> missed;
  work::FinishOptions how;
  Manifold now = body.solid;
  for (const work::Named& n : c.adds) {
    if (std::count(walls.begin(), walls.end(), n.name)) {
      rest.push_back(n);
      continue;
    }
    Manifold m = c.tidy > 0 ? n.solid.Simplify(c.tidy) : n.solid;
    if (!taped.IsEmpty()) m = m - taped;
    if (m.IsEmpty() || !(m.Volume() > 0)) {
      missed.push_back(n.name);
      continue;
    }
    m = m.AsOriginal();
    if (body.lidId && std::fabs(lidsIn(body.solid + m, body.lidId) - lids) > 1e-6 * std::max(1.0, lids)) {
      rest.push_back(n);
      continue;
    }
    now = now + m, how.parts.push_back(uint32_t(m.OriginalID()));
    if (!taped.IsEmpty()) how.bound.push_back(uint32_t(m.OriginalID()));
  }
  c.adds = std::move(rest);
  if (how.parts.empty() && missed.empty()) return false;
  done = work::finish(body, now, how);
  done.missed = std::move(missed);
  return true;
}

/** The change on any body. walls: the names of the layers kept behind a cut; layers: nothing else is added. */
work::Done change(const work::Body& body, work::Change c, const Tape& tape, const std::vector<std::string>& walls) {
  const bool layers = walls.size() == c.adds.size();
  work::Done first;
  if (!body.anySkin() || layers || !onSkin(body, c, tape, first, walls)) {
    work::Done d = work::applyChange(body, c, tape);
    d.crumbs += dust(d, layers);
    return d;
  }
  if (c.adds.empty() && c.pockets.empty()) {
    for (const std::string& n : body.notes) say(first.notes, n);
    return first;
  }
  const work::Body next = work::bodyOf(first.mesh);
  if (!next.ok()) throw StepError(next.why);
  work::Done d = work::applyChange(next, c, tape);
  d.crumbs += first.crumbs;
  d.met.insert(d.met.end(), first.met.begin(), first.met.end());
  d.missed.insert(d.missed.end(), first.missed.begin(), first.missed.end());
  for (const std::string& n : body.notes) say(d.notes, n);
  for (int32_t& f : d.from) f = f >= 0 ? first.from[size_t(f)] : f;
  return d;
}

/** Whether the change left a face of its own in this box. */
bool madeIn(const work::Done& d, Box b) {
  b.min = b.min - vec3(1e-3), b.max = b.max + vec3(1e-3);
  for (size_t t = 0; t < d.from.size(); ++t) {
    if (d.from[t] >= 0) continue;
    vec3 mid(0.0);
    for (size_t k = 0; k < 3; ++k) {
      const size_t v = size_t(d.mesh.idx[t * 3 + k]) * 3;
      mid = mid + vec3(d.mesh.pos[v], d.mesh.pos[v + 1], d.mesh.pos[v + 2]) / 3.0;
    }
    if (b.Contains(mid)) return true;
  }
  return false;
}

/** Whether any of the tape comes near this. */
bool tapeNear(const Tape& tape, const Manifold& m) {
  const Box b = m.BoundingBox();
  if (std::none_of(tape.begin(), tape.end(), [&](const TapeSpot& s) { return b.DoesOverlap(Box(vec3(s.at[0] - s.r, s.at[1] - s.r, s.at[2] - s.r), vec3(s.at[0] + s.r, s.at[1] + s.r, s.at[2] + s.r))); })) return false;
  return (m ^ tapeSolid(tape, {b})).Volume() > 1e-6;
}

}  // namespace

StepOut applyTextExact(const Mesh& mesh, const json& params, const Tape& tape) {
  const bool stamp = params.contains("kind");
  if (!stamp && (!params.contains("texts") || !params["texts"].is_array())) throw StepError("This text step is damaged. Remove it and make it again.");
  const std::vector<Letters> all = stamp ? stampOf(params) : textsOf(params);
  Edge edge;
  edge.kind = word(params, "edges", "sharp"), edge.size = std::max(0.0, num(params, "edgeSize", 0.1));
  if (edge.kind != "chamfer" && edge.kind != "round") edge.kind = "sharp";
  const double keep = std::max(0.0, num(params, "minWall", 0.5));
  const bool backing = yes(params, "backing", true);
  const work::Body body = bodyFor(mesh);
  std::vector<std::string> notes;
  work::Change c;
  c.tidy = 0;  // (a letter's floor made flatter by a hair runs through its sides there)
  std::vector<std::string> layers;
  std::unique_ptr<Look> whole;  // (the whole body, only where it is needed)
  int made = 0;
  for (const Letters& l : all) {
    if (!(l.area.Area() > 1e-6)) {
      notes.push_back(l.name + " has no letters with a size, so it was left out.");
      continue;
    }
    const manifold::Rect b = l.area.Bounds();
    const double edges = edge.kind == "sharp" ? 0 : edge.size, margin = keep + edges + 1;
    const vec2 lo = b.min - vec2(margin), hi = b.max + vec2(margin);
    const double reach = 3 * (l.depth + 2), far = std::max(hi.x - lo.x, hi.y - lo.y) * 0.6 + 3 + reach;
    // The part of the body under it.
    Box here;
    for (const double x : {lo.x, hi.x})
      for (const double y : {lo.y, hi.y})
        for (const double z : {-far - 10, far}) here.Union(vec(l.f.at(x, y, z)));
    const Look look(body, &here);
    Axes f = l.f;
    // A facing that points into the wall (a body that was inside out when it was placed) is turned round.
    {
      const auto front = [&](const V3& w) { return std::fabs(look.wall(plus(f.o, w, 0.3), times(w, -1), 1).t - 0.3) < 0.1; };
      if (!front(f.w) && front(f.down())) f.w = f.down(), f.u = times(f.u, -1);
    }
    const Ground ground(look, f, lo, hi, reach);
    if (!ground.any()) {
      notes.push_back(l.name + " is not on the body: place it again.");
      continue;
    }
    CrossSection area = l.area;
    CrossSection on;
    const bool gaps = ground.gapIn(b.min - vec2(edges), b.max + vec2(edges));
    // (no layer behind it where that would show, as on the outside of a car behind a dashboard)
    const double wall = l.cut ? wallUnder(ground, l.area) : kFar;
    bool layer = l.cut && backing && keep > 0 && std::isfinite(wall);
    if (layer && wall < l.depth + keep) {
      if (!whole) whole = std::make_unique<Look>(body);
      int yes1 = 0, no1 = 0;
      for (const double x : {0.2, 0.5, 0.8})
        for (const double y : {0.2, 0.5, 0.8}) {
          const vec2 p(b.min.x + (b.max.x - b.min.x) * x, b.min.y + (b.max.y - b.min.y) * y);
          if (const Spot s = ground.spot(p.x, p.y); s.found) ++(hidden(*whole, f.at(p.x, p.y, s.z), f.w, s.thick) ? yes1 : no1);
        }
      layer = yes1 >= no1;
    }
    if (gaps || layer) on = surfaceIn(body, ground, f, l.area.Offset(layer ? keep : edges, Join::Round, 2, {48}).Bounds());
    bool past = false;
    if (gaps) {
      const double full = area.Area(), there = (area ^ on).Area();
      if (!(there > 1e-4)) {
        notes.push_back(l.name + " is not on the body: place it again.");
        continue;
      }
      if (there < full * 0.995) {
        past = true;
        notes.push_back(l.name + " reaches past the edge of the body or over an opening: only what lies on the body was made.");
        if (!l.cut) area = area ^ on.Offset(-0.01, Join::Miter);
      }
    }
    // Its outline goes straight up, or has its slanting or round edges laid on the panel. Between those
    // sides its top (the floor of a cut) is the panel itself, moved out or in.
    const double into = std::min(kIn, thinnest(ground, b) / 2);
    if (l.cut && !past) {
      // Close to an edge that leans away under it a cut comes out through that edge.
      std::atomic<int> out{0};
      const Sight sight(look, f);
      tbb::parallel_for(0, 41 * 41, [&](int k) {
        const vec2 p(b.min.x + (b.max.x - b.min.x) * (k % 41) / 40.0, b.min.y + (b.max.y - b.min.y) * (k / 41) / 40.0);
        if (const Spot s = ground.spot(p.x, p.y); s.found && s.thick > 0 && std::isfinite(s.thick)) {
          const double goes = l.depth * ground.lean(p.x, p.y) - 0.03;
          if (s.thick < goes && sight.least(p.x, p.y, s.z - s.thick, s.z - goes) > s.z - goes && !moreUnder(look, f, p.x, p.y, s, goes)) ++out;
        }
      });
      if (out > 0) notes.push_back(l.name + " lies so close to the edge of the body that it cuts into that edge. Move it a little away from it.");
    }
    const Panel panel(body, ground, f, area.Offset(edges + 0.1, Join::Miter).Bounds(), l.depth);
    if (!panel.any()) {
      notes.push_back(l.name + " is not on the body: place it again.");
      continue;
    }
    const double wide = edge.slope(l.depth).c;
    const CrossSection stands = l.cut ? CrossSection(SimplePolygon{{lo.x, lo.y}, {hi.x, lo.y}, {hi.x, hi.y}, {lo.x, hi.y}}) - area : area;
    double meets = kFar;
    if (wide > 0 && tooNarrow(stands, wide + 0.05)) {
      double least = 0;
      meets = wide + 0.05;
      while (meets - least > 0.01) (tooNarrow(stands, (least + meets) / 2) ? meets : least) = (least + meets) / 2;
    }
    bool plain = false;
    const auto piece = [&](const CrossSection& what, double lo2, double hi2, bool out, const Edge& how) {
      const double past = 0.5;
      Manifold sides;
      if (how.slope(hi2 - (out ? std::max(lo2, 0.0) : lo2)).at.empty()) sides = upright(what, -200, 200);
      else sides = laid(out ? raised(what, lo2 - past - 1, hi2, past, how, meets, plain) : sunk(what, lo2, hi2, past + 1, how, meets, plain), ground);
      const Manifold all = sides ^ panel.slab(lo2, out ? hi2 : hi2 + kOver);
      return out ? all ^ panel.under(hi2, hi2 - lo2, lo2 == -into) : all - panel.under(lo2, 0, false);
    };
    Manifold solid;
    if (l.cut) {
      solid = piece(area, -l.depth, 0, false, edge);
      // (its ring stands on the floor of a cap pressed in, or is cut into the top of one that stands out)
      if (!l.ring.IsEmpty()) solid = solid - piece(l.ring, -l.depth - 0.05, -l.depth + l.ringDeep, true, Edge{});
    } else {
      solid = piece(area, -into, l.depth, true, edge);
      if (!l.ring.IsEmpty()) solid = solid - piece(l.ring ^ area, l.depth - l.ringDeep, l.depth, false, Edge{});
    }
    solid = solid.Transform(f.toWorld());
    if (meets < wide - 0.02) notes.push_back(l.cut ? "The edges of " + l.name + " meet on what is left between its parts, so the body is a little lower there. Make the edge smaller, or the shape larger."
                                      : "The edges of " + l.name + " meet on its narrow parts, so those stand out less than " + mm(l.depth) + ". Make the edge smaller, or the shape larger.");
    if (plain) notes.push_back("The edges of " + l.name + " could not be made that way, so they are sharp.");
    if (solid.Status() != Manifold::Error::NoError || solid.IsEmpty() || !(solid.Volume() > 0)) {
      notes.push_back(l.name + " could not be made on this surface, so it was left out. Make it smaller, or place it on a flatter spot.");
      continue;
    }
    if (l.cut) {
      c.pockets.push_back({solid, l.name});
      if (layer) {
        const Manifold m = layerBehind(look, on, ground, f, area, l.depth, keep);
        if (!m.IsEmpty() && m.Volume() > 0) {
          layers.push_back(l.name + ", the wall behind it");
          c.adds.push_back({m, layers.back()});
          notes.push_back("The wall was too thin for " + l.name + ": a layer of " + mm(keep) + " was kept behind it.");
        }
      } else if (wall < l.depth + 0.05) notes.push_back(l.name + " goes in " + mm(l.depth) + ", deeper than the wall (" + mm(wall) + " there): it breaks through. Make it shallower.");
      else if (wall < l.depth + keep) notes.push_back(l.name + " leaves only " + mm(wall - l.depth) + " of wall behind it. Under " + mm(keep) + " it may break when printed. Make it shallower.");
    } else c.adds.push_back({solid, l.name});
    ++made;
  }
  if (!made) return {mesh, {{"how", "exact"}, {"texts", 0}, {"moved", 0}, {"warnings", wordsOf(notes)}}};
  const std::vector<work::Named> tools = [&] {
    std::vector<work::Named> t = c.pockets;
    for (const work::Named& n : c.adds)
      if (!std::count(layers.begin(), layers.end(), n.name)) t.push_back(n);
    return t;
  }();
  work::Done d = change(body, std::move(c), tape, layers);
  if (d.mesh.idx.empty()) throw StepError("This would take away all of the body.");
  for (const work::Named& n : tools) {
    if (std::count(d.missed.begin(), d.missed.end(), n.name) && !madeIn(d, n.solid.BoundingBox())) notes.push_back(n.name + " lies under the masking tape, so it was left out."), --made;
    else if (!tape.empty() && tapeNear(tape, n.solid)) notes.push_back(n.name + " stops at the masking tape.");
    if (std::count(d.loose.begin(), d.loose.end(), n.name)) notes.push_back("A part of " + n.name + " does not hold on to the body and hangs loose.");
  }
  for (const std::string& n : d.notes) say(notes, n);
  cleanAtCut(d.mesh, d.from, mesh);
  const double grown = (volumeOf(d.mesh) - volumeOf(mesh)) * (body.turned ? -1 : 1);
  return {std::move(d.mesh), {{"how", "exact"}, {"texts", made}, {"moved", made}, {"volume", grown}, {"crumbs", d.crumbs}, {"kept", !layers.empty()}, {"warnings", wordsOf(notes)}}};
}

// ------------------------------------------------------------ Panel lines

namespace {

/** A place in a groove: the middle of it between its two edges, how the panel faces there, and which way the groove runs. */
struct Site {
  V3 s, up, t;
  double wide = 0;
  std::array<uint32_t, 2> v{0, 0};  // the corners of the body it was found from
  V3 p{0, 0, 0};                    // the place on the body itself
  bool faint = false;               // only half as deep as asked: it counts where it joins two that are deep enough
  double deep = 0;                  // how far its floor lies under the panel
  bool rail = false;                // it runs along a rail
  int step = 0;                     // 2: right beside it is a step to another panel, as at the edge of a sunk window; 1: a small dip
};

/** What lies on both sides of a groove, and how far its floor lies under it. */
struct Beside {
  std::array<bool, 2> there{};       // a panel on that side
  std::array<V3, 2> up{};            // how it faces
  std::array<double, 2> deep{};      // how far the floor lies under that panel, went it on straight over the groove
  bool ridge = false;                // the body falls away on both sides: the rim of an opening, no panel
  bool rail = false;                 // the same, but a little wider: a rail, with hardly room for a panel
  int step = 0;                      // 2: on one side the panel goes down a step after less than a millimetre, and on from there, or up a wall; 1: only a small dip
  double both() const { return std::min(there[0] ? deep[0] : kFar, there[1] ? deep[1] : kFar); }
};

// The ball at rest. One tree for the whole body; a ball touches it where it is as far away as the ball is large.
class Ball {
 public:
  Ball(const Mesh& m, double r) : m_(m), r_(r), tree_(m.pos, m.idx), cast_(m.pos, m.idx) {}
  const RayCaster& cast() const { return cast_; }
  /** How much too large a ball laid on the surface here is (0: it has room). */
  double tight(const V3& p, const V3& n) const {
    const auto h = tree_.closestPointToPoint(plus(p, n, r_), r_);
    return h ? std::max(0.0, r_ - h->distance) : 0;
  }
  /**
   * What is on both sides of a groove. A panel is the straight line that most of what lies in half a
   * millimetre next to the groove's edge agrees with: the edge itself may be round, or a step may follow.
   * The floor of a groove lies under both. That tells it from the foot of a step, as round a sunk window:
   * there the floor is the lower panel.
   */
  Beside beside(const Site& g) const {
    constexpr double step = 0.04, top = 1, drop = 0.35;
    constexpr int many = 12;
    const V3 side = cross(g.up, g.t), in = times(g.up, -1);
    const auto height = [&](double x, double faces = 0) {  // (faces: how much of it at least has to face the same way)
      const RayCaster::Hit h = cast_.firstHit(plus(plus(g.s, side, x), g.up, top), in);
      return h.face >= 0 && dot(unit(facing(size_t(h.face))), g.up) > faces ? top - h.t : -kFar;
    };
    // The floor of the groove, from edge to edge. (A gap that is open right through has none.)
    const int across = std::max(3, int(std::ceil(g.wide / step)));
    std::vector<std::pair<double, double>> floor;
    double lowest = kFar;
    for (int i = 0; i < across; ++i)
      if (const double x = g.wide * ((i + 0.5) / across - 0.5), z = height(x); std::isfinite(z)) floor.push_back({x, z}), lowest = std::min(lowest, z);
    // The straight line through most of the places from `from` on, half a millimetre outwards: its height in the middle, and its slope.
    struct Line {
      double at = 0, slope = 0;
      bool there = false;
    };
    const auto lineOf = [&](double way, double from) {
      std::array<std::pair<double, double>, size_t(many)> q;
      size_t n = 0;
      Line l;
      for (int i = 1; i <= many; ++i) {
        const double x = way * (from + step * i), z = height(x);
        if (z > -4 * r_) q[n++] = {x, z};
      }
      if (n < 4) return l;
      std::vector<double> some;
      const auto middle = [&some] {
        std::nth_element(some.begin(), some.begin() + std::ptrdiff_t(some.size() / 2), some.end());
        return some[some.size() / 2];
      };
      for (size_t i = 0; i < n; ++i)
        for (size_t j = i + 1; j < n; ++j) some.push_back((q[j].second - q[i].second) / (q[j].first - q[i].first));
      l.slope = middle(), l.there = true;
      some.clear();
      for (size_t i = 0; i < n; ++i) some.push_back(q[i].second - l.slope * q[i].first);
      l.at = middle();
      return l;
    };
    Beside out;
    std::array<double, 2> falls{kFar, kFar};  // how far from the edge the body falls away
    std::array<Line, 2> lines;
    for (const size_t k : {size_t(0), size_t(1)}) {
      const double way = k ? 1 : -1, edge = g.wide / 2;
      const Line l = lines[k] = lineOf(way, edge);
      // (Down, and gone for good: between two slots side by side it comes up again, facing the same way. A
      // pane beside a rim is no such thing.)
      falls[k] = [&] {
        double crest = -kFar, at = kFar;
        for (int i = 1; i <= 21; ++i) {
          const double x = way * (edge + 0.1 * i);
          if (std::isfinite(at) && height(x, 0.93) > crest - drop) return kFar;
          if (std::isfinite(at)) continue;
          const double z = height(x);
          crest = std::max(crest, z);
          if (!(z > crest - drop)) at = 0.1 * i;
          else if (i > 13) return kFar;
        }
        return at;
      }();
      {
        double rise = 0, was = 0;
        for (int i = 1; i <= 2 * many; ++i) {
          const RayCaster::Hit h = cast_.firstHit(plus(plus(g.s, side, way * (edge + step * i)), g.up, top), in);
          if (h.face < 0) break;
          // (seen from behind: the look started inside the wall)
          const double z = dot(facing(size_t(h.face)), g.up) > 0 ? top - h.t : top;
          rise = z - was > 1.7 * step ? rise + z - was : 0, was = z;
          if (rise > 0.2) out.step = 2;
        }
      }
      if (!l.there) continue;
      {
        constexpr double dip = 0.06;
        double crest = 0, low = 0;  // (from the edge itself on)
        int at = 0;
        for (int i = 1; i <= 9; ++i) {
          const double z = height(way * (edge + 0.1 * i));
          if (z > crest) {
            if (crest - low >= dip) break;  // (down, and up again on a slant)
            crest = low = z, at = i;
          } else if (z < low) low = z, at = i;
        }
        const auto on = [&](double more) { return height(way * (edge + 0.1 * at + more)) > low - 0.05; };
        // (a deep slot beside this one comes up again to where it went down, and stays there)
        const auto level = [&](int i) { return std::fabs(height(way * (edge + 0.1 * i), 0.93) - crest) < 0.1; };
        const auto back = [&] {
          for (int i = 1; i <= 12; ++i)
            if (level(at + i) && level(at + i + 3)) return true;
          return false;
        };
        if (std::isfinite(low) && crest - low >= dip && on(0.3) && on(0.5) && !(crest - low > 0.15 && back())) out.step = std::max(out.step, crest - low >= 0.1 ? 2 : 1);
      }
      const auto under = [&](const Line& p) {
        const double flat = 1 / std::sqrt(1 + p.slope * p.slope);
        double most = -kFar;
        for (const auto& [x, z] : floor) most = std::max(most, (p.at + p.slope * x - z) * flat);
        return most;
      };
      out.there[k] = true, out.up[k] = unit(plus(g.up, side, -l.slope));
      out.deep[k] = std::min(under(l), -lowest);  // (never more than under its own two edges)
      // Steeply down right from the edge: only a ledge stands between the groove and the next step, as between two
      // steps one after the other. A groove goes down from that ledge as well, seen square to what lies beyond it.
      if (height(way * (edge + 4 * step)) < height(way * (edge + step)) - 2.1 * step) {
        double foot = edge + 4 * step;
        while (foot < edge + 1.2 && height(way * (foot + step)) < height(way * foot) - step / 2) foot += step;
        if (const Line next = lineOf(way, foot); foot < edge + 1.2 && next.there) {
          double most = -kFar;
          for (const auto& [x, z] : floor) most = std::max(most, ((x - way * edge) * next.slope - z) / std::sqrt(1 + next.slope * next.slope));
          out.deep[k] = std::min(out.deep[k], most);
        }
      }
    }
    constexpr double narrow = 0.95;
    out.ridge = falls[0] < narrow && falls[1] < narrow;
    out.rail = falls[0] + falls[1] < 2;
    // (and where the one panel lies well below the other, the groove is at the foot of the step itself)
    if (out.there[0] && out.there[1]) {
      const double mean = (lines[0].slope + lines[1].slope) / 2;
      if (std::fabs(lines[0].at - lines[1].at) / std::sqrt(1 + mean * mean) > 0.3) out.step = 2;
    }
    return out;
  }
  /** The ball let down on a place that it cannot reach. False: it can, or this is no groove. */
  bool rest(const V3& p, std::vector<V3> ways, double least, Site& out, const std::function<bool(const V3&, const V3&)>& counts) const {
    // Straight out of the groove first, up to where the ball has room.
    double h = kFar;
    V3 n{0, 0, 0}, c = p;
    const auto goOut = [&](const V3& from, const V3& w, double clear) {
      double k = r_;
      for (int i = 0; i < 24 && k < std::min(clear, 12 * r_); ++i) {
        const V3 at = plus(from, w, k);
        const auto q = tree_.closestPointToPoint(at, r_);
        if (!q || q->distance >= r_ - 1e-4) {
          if (const double far = length(minus(at, p)); far < h) h = far, n = w, c = at;
          return;
        }
        k += std::max(r_ - q->distance, 0.01 * r_);
      }
    };
    struct Side {
      V3 at, face;
    };
    std::vector<Side> sides;  // the other side of the groove, seen from here, and the middle on the way there
    const size_t given = ways.size();
    for (size_t j = 0; j < ways.size() && !std::isfinite(h); ++j) {
      const V3 w = ways[j];
      if (!(dot(w, w) > 0.5)) continue;
      const RayCaster::Hit wall = cast_.firstHit(plus(p, w, 1e-3), w);
      // (against the other side of the groove: then the way out is between the two)
      if (j < given && wall.face >= 0 && wall.t < 4 * r_) {
        const V3 f = unit(facing(size_t(wall.face)));
        ways.push_back(unit(plus(w, f)));
        if (wall.t < 2 * r_) sides.push_back({plus(p, w, wall.t / 2), f});
      }
      goOut(p, w, wall.t);
    }
    // In a groove deeper than it is wide all of those end at its other side. From the middle between its
    // sides the way out runs along them both: the shortest of the ways round that lets the ball out.
    for (const Side& side : sides) {
      if (std::isfinite(h)) break;
      const V3 u = unit(flatTo(std::fabs(side.face[0]) < 0.7 ? V3{1, 0, 0} : V3{0, 1, 0}, side.face)), v = cross(side.face, u);
      constexpr int round = 24;
      for (int k = 0; k < round; ++k) {
        const V3 w = plus(times(u, std::cos(2 * kPi * k / round)), v, std::sin(2 * kPi * k / round));
        if (const double clear = cast_.first(side.at, w); clear > r_) goOut(side.at, w, clear);
      }
    }
    if (!std::isfinite(h) || h - r_ < least / 2 || !counts(plus(c, n, -r_), n)) return false;
    // Then down as near to the place as it goes, pushed out of whatever it runs into.
    double best = h;
    if (judge(c, p, least, out) == Seat::Corner) return false;
    for (double step = std::min(0.3 * r_, h - r_); step > 2e-3 * r_;) {
      V3 q = plus(c, unit(minus(p, c)), step);
      bool free = false;
      for (int i = 0; i < 12; ++i) {
        const auto hit = tree_.closestPointToPoint(q, r_);
        if (!hit || hit->distance >= r_ - 1e-5) {
          free = true;
          break;
        }
        const V3 d = minus(q, hit->point);
        if (!(length(d) > 0.2 * r_)) break;
        q = plus(hit->point, unit(d), r_);
      }
      const double far = length(minus(q, p));
      if (free && far < best - 1e-7) c = q, best = far;
      else step /= 2;
    }
    if (best - r_ < least / 2 || judge(c, p, least, out) != Seat::Groove) return false;
    out.faint = out.faint || best - r_ < least;
    return true;
  }
  V3 facing(size_t f) const {
    const auto p = [&](size_t k) { const size_t v = size_t(m_.idx[f * 3 + k]) * 3; return V3{m_.pos[v], m_.pos[v + 1], m_.pos[v + 2]}; };
    const V3 a = p(0);
    return cross(minus(p(1), a), minus(p(2), a));
  }

 private:
  enum class Seat { Loose, Corner, Groove };
  // Where the ball touches: on both edges of a groove, in a corner between two panels, or neither.
  Seat judge(const V3& c, const V3& p, double least, Site& out) const {
    const auto one = tree_.closestPointToPoint(c, 2 * r_);
    if (!one) return Seat::Loose;
    const auto two = tree_.closestPointToPoint(plus(c, unit(minus(c, one->point)), 0.05 * r_), 2 * r_);
    if (!two || two->distance > r_ * 1.1) return Seat::Loose;
    const V3 over = minus(two->point, one->point);
    out.wide = length(over);
    if (out.wide < 0.02 * r_ || out.wide > 1.9 * r_) return Seat::Loose;
    out.p = p, out.s = times(plus(one->point, two->point), 0.5), out.up = unit(minus(c, out.s));
    if (dot(out.up, minus(p, out.s)) > 0) return Seat::Loose;
    const V3 side = unit(over);
    out.t = unit(cross(out.up, side));
    const Beside on = beside(out);
    // The rim of a window or a wheel arch: the edge of the wall itself, with a dent along its middle.
    if (on.ridge) return Seat::Loose;
    const double deep = on.both();
    // A corner between two panels holds the ball on two sides as well, but both rise beside it.
    const double e = std::max(0.25, 0.5 * out.wide), top = 2 * e;
    double rise = 0;
    for (const double k : {-1.0, 1.0}) {
      const RayCaster::Hit g = cast_.firstHit(plus(plus(out.s, side, k * (out.wide / 2 + e)), out.up, top), times(out.up, -1));
      const bool behind = g.face >= 0 && dot(facing(size_t(g.face)), out.up) < 0;
      rise += behind ? e : g.face < 0 ? -e : std::clamp(top - g.t, -e, e);
    }
    // (a groove may lie at the bottom of such a corner, as under a car's doors: that is one)
    if (!(rise / (2 * e) < 0.35) && !(on.there[0] && on.there[1] && deep > std::max(2 * least, 0.08))) return Seat::Corner;
    // So does a step from a panel down to the next (the edge of a sunk window), or two of them, one after the other.
    if (deep < least / 2) return Seat::Loose;
    out.faint = deep < least, out.step = on.step, out.deep = deep, out.rail = on.rail;
    V3 n{0, 0, 0};
    for (const size_t k : {size_t(0), size_t(1)})
      if (on.there[k]) n = plus(n, on.up[k]);
    if (length(n) > 0.5) out.up = unit(plus(out.up, unit(n)));
    return Seat::Groove;
  }

  const Mesh& m_;
  double r_;
  MeshBVH tree_;
  RayCaster cast_;
};

/** Points by the box they lie in, to find what is near. */
class Boxes {
 public:
  explicit Boxes(double cell) : cell_(cell) {}
  void put(const V3& p, uint32_t i) { all_[key(p, 0, 0, 0)].push_back(i); }
  template <typename F>
  void near(const V3& p, const F& f) const {
    for (int z = -1; z <= 1; ++z)
      for (int y = -1; y <= 1; ++y)
        for (int x = -1; x <= 1; ++x)
          if (const auto it = all_.find(key(p, x, y, z)); it != all_.end())
            for (const uint32_t i : it->second) f(i);
  }

 private:
  double cell_;
  std::unordered_map<uint64_t, std::vector<uint32_t>> all_;
  uint64_t key(const V3& p, int x, int y, int z) const {
    const auto k = [&](size_t a, int d) { return uint64_t(int64_t(std::floor(p[a] / cell_)) + d + (1 << 20)) & 0x1fffff; };
    return k(0, x) << 42 | k(1, y) << 21 | k(2, z);
  }
};

/** One place on a line as it will be cut, and the places it goes on to. */
struct Node {
  V3 s, up, t;
  double wide = 0;     // the groove there now
  std::vector<uint32_t> to;
  double deep = 0;     // how deep it is cut
  bool gone = false;   // not cut here: it is that deep already
  bool faint = false;  // no place in it is as deep as asked
  bool gap = false;    // no place was found here: it joins two parts of one line, and is not counted in the length
  double found = 0;    // how deep the groove is there now
  bool rail = false;   // along a rail with no room for a panel
  int step = 0;        // a step (2) or a small dip (1) is right beside it
  bool past = false;   // past the end of what the ball found: not counted in the length
};
struct Found {
  std::vector<Node> nodes;
  std::vector<uint32_t> of;      // which of them each place found belongs to
  std::vector<uint8_t> corners;  // of the body: 1 in a line
  std::vector<V3> bottoms;       // places on the body in the lines
  int lines = 0;
};

// Faint places stay only where they join two parts of a line that is deep enough. Short twigs beside a line go
// (at a step, as in the corner of a window, all up to the shortest line), and so does the last place of one
// where the ball tipped over the edge at its end.
void tidyLines(std::vector<Node>& nodes, double shortest) {
  constexpr double join = 3, twig = 0.8;  // mm: the longest faint part between two others, the longest twig
  const auto off = [&](uint32_t i) {
    for (const uint32_t j : nodes[i].to) nodes[j].to.erase(std::find(nodes[j].to.begin(), nodes[j].to.end(), i));
    nodes[i].to.clear();
  };
  const auto apart = [&](uint32_t i, uint32_t j) { return length(minus(nodes[i].s, nodes[j].s)); };
  for (uint32_t i = 0; i < nodes.size(); ++i)
    for (uint32_t k = i; nodes[k].to.size() == 1 && (nodes[k].faint || dot(nodes[k].up, nodes[nodes[k].to[0]].up) < 0.85);) {
      const uint32_t j = nodes[k].to[0];
      off(k), k = j;
    }
  std::vector<uint8_t> seen(nodes.size(), 0);
  for (uint32_t i = 0; i < nodes.size(); ++i) {
    if (!nodes[i].faint || seen[i]) continue;
    std::vector<uint32_t> part{i};
    seen[i] = 1;
    double l = 0;
    bool held = false;
    for (size_t k = 0; k < part.size(); ++k)
      for (const uint32_t j : nodes[part[k]].to) {
        l += apart(part[k], j) * (nodes[j].faint ? 0.5 : 1), held = held || !nodes[j].faint;
        if (nodes[j].faint && !seen[j]) seen[j] = 1, part.push_back(j);
      }
    if (!held || l > join)
      for (const uint32_t j : part) off(j);
  }
  for (uint32_t i = 0; i < nodes.size(); ++i) {
    if (nodes[i].to.size() != 1) continue;
    std::vector<uint32_t> part{i};
    double l = 0;
    size_t steps = nodes[i].step > 1;
    const auto most = [&] { return steps ? std::max(twig, shortest) : twig; };
    for (uint32_t at = nodes[i].to[0]; l += apart(part.back(), at), l < std::max(twig, shortest) && nodes[at].to.size() == 2;) {
      const uint32_t on = nodes[at].to[nodes[at].to[0] == part.back()];
      part.push_back(at), steps += nodes[at].step > 1, at = on;
    }
    if (const auto& to = nodes[part.back()].to; l < most() && std::any_of(to.begin(), to.end(), [&](uint32_t j) { return nodes[j].to.size() > 2; }))
      for (const uint32_t j : part) off(j);
  }
}

// The lines through a cloud of places in grooves: evenly spaced places on them, each joined to the next.
// (shortest: they were found by the ball, not given by the user, and are tidied.)
Found linesOf(const std::vector<Site>& sites, std::optional<double> shortest = {}) {
  constexpr double gap = 0.25;  // mm between two places
  Found out;
  if (sites.empty()) return out;
  // Each place moved onto the straight line through those round it.
  const double wide = 0.4;
  Boxes near(wide);
  for (uint32_t i = 0; i < sites.size(); ++i) near.put(sites[i].s, i);
  std::vector<Site> even = sites;
  tbb::parallel_for(size_t(0), sites.size(), [&](size_t i) {
    const Site& a = sites[i];
    V3 mid{0, 0, 0}, up{0, 0, 0}, t{0, 0, 0};
    double n = 0;
    near.near(a.s, [&](uint32_t j) {
      const Site& b = sites[j];
      if (length(minus(b.s, a.s)) > wide || dot(a.up, b.up) < 0.7 || std::fabs(dot(a.t, b.t)) < 0.7) return;
      mid = plus(mid, b.s), up = plus(up, b.up), t = plus(t, b.t, dot(a.t, b.t) < 0 ? -1 : 1), n += 1;
    });
    if (n < 2) return;
    Site& e = even[i];
    mid = times(mid, 1 / n), e.up = unit(up), e.t = unit(flatTo(t, e.up));
    if (!(dot(e.t, e.t) > 0.5)) e = a;
    else e.s = plus(mid, e.t, dot(minus(a.s, mid), e.t));
  });
  // Evenly spaced places.
  std::vector<uint32_t>& of = out.of;
  of.assign(even.size(), 0);
  Boxes taken(gap);
  for (uint32_t i = 0; i < even.size(); ++i) {
    double least = gap;
    uint32_t by = 0;
    taken.near(even[i].s, [&](uint32_t k) {
      const double d = length(minus(out.nodes[k].s, even[i].s));
      if (d < least && dot(out.nodes[k].up, even[i].up) > 0.5) least = d, by = k + 1;
    });
    if (!by) taken.put(even[i].s, uint32_t(out.nodes.size())), out.nodes.push_back({even[i].s, even[i].up, even[i].t, even[i].wide, {}, 0, false, true, false, 0, 0, false, false}), by = uint32_t(out.nodes.size());
    of[i] = by - 1, out.nodes[of[i]].faint = out.nodes[of[i]].faint && even[i].faint, out.nodes[of[i]].rail = out.nodes[of[i]].rail || even[i].rail, out.nodes[of[i]].found = std::max(out.nodes[of[i]].found, even[i].deep), out.nodes[of[i]].step = std::max(out.nodes[of[i]].step, even[i].step);
  }
  // Each joined to the nearest one ahead and the nearest one behind.
  const double hop = 2.6 * gap;
  Boxes all(hop);
  for (uint32_t i = 0; i < out.nodes.size(); ++i) all.put(out.nodes[i].s, i);
  std::vector<std::array<int64_t, 2>> next(out.nodes.size(), {-1, -1});
  tbb::parallel_for(size_t(0), out.nodes.size(), [&](size_t i) {
    const Node& a = out.nodes[i];
    std::array<double, 2> least{hop, hop};
    all.near(a.s, [&](uint32_t j) {
      if (j == i) return;
      const V3 d = minus(out.nodes[j].s, a.s);
      const double l = length(d), k = dot(d, a.t);
      if (l >= hop || std::fabs(k) < 0.7 * l || dot(a.up, out.nodes[j].up) < 0.3) return;
      if (const size_t way = k > 0; l < least[way]) least[way] = l, next[i][way] = j;
    });
  });
  const auto join = [&](uint32_t a, uint32_t b) {
    if (std::count(out.nodes[a].to.begin(), out.nodes[a].to.end(), b)) return;
    out.nodes[a].to.push_back(b), out.nodes[b].to.push_back(a);
  };
  for (uint32_t i = 0; i < next.size(); ++i)
    for (const int64_t j : next[i])
      if (j >= 0) join(i, uint32_t(j));
  // Three that are all joined to each other: the longest of the three goes.
  for (uint32_t i = 0; i < out.nodes.size(); ++i)
    for (size_t k = 0; k < out.nodes[i].to.size();) {
      const uint32_t j = out.nodes[i].to[k];
      const double l = length(minus(out.nodes[i].s, out.nodes[j].s));
      const bool round = std::any_of(out.nodes[i].to.begin(), out.nodes[i].to.end(), [&](uint32_t m) {
        return m != j && std::count(out.nodes[m].to.begin(), out.nodes[m].to.end(), j) && length(minus(out.nodes[m].s, out.nodes[i].s)) < l && length(minus(out.nodes[m].s, out.nodes[j].s)) < l;
      });
      if (!round) {
        ++k;
        continue;
      }
      out.nodes[i].to.erase(out.nodes[i].to.begin() + std::ptrdiff_t(k));
      out.nodes[j].to.erase(std::find(out.nodes[j].to.begin(), out.nodes[j].to.end(), i));
    }
  if (shortest) tidyLines(out.nodes, *shortest);
  // A line's end goes on to the last place that belongs to it.
  std::vector<double> most(out.nodes.size(), 0);
  const auto wayOut = [&](const Node& n) { return n.to.size() == 1 ? unit(minus(n.s, out.nodes[n.to[0]].s)) : V3{0, 0, 0}; };
  for (size_t i = 0; i < even.size(); ++i) {
    const Node& n = out.nodes[of[i]];
    most[of[i]] = std::max(most[of[i]], dot(minus(even[i].s, n.s), wayOut(n)));
  }
  std::vector<V3> ends(out.nodes.size());
  for (size_t i = 0; i < ends.size(); ++i) ends[i] = plus(out.nodes[i].s, wayOut(out.nodes[i]), out.nodes[i].to.size() == 1 ? most[i] + 0.05 : 0);
  for (size_t i = 0; i < ends.size(); ++i) out.nodes[i].s = ends[i];
  return out;
}

// Which of them hang together, and how long each line is: only those at least `shortest` long, and
// that `counts` agrees with on most of their places, stay. One with ends has to reach that far as well:
// what winds about in one small spot, as in the dents round a scanned door catch, is no line. One that runs
// right beside a step has to be three times as long (beside a small dip half as long again): short ones there
// are dents in the edge of a window.
constexpr double kClear = 0.08;   // mm: a groove this deep is seen
void onlyLong(Found& out, const std::vector<Site>& sites, double shortest, size_t corners, const std::function<bool(const Node&)>& counts = {}) {
  std::vector<uint8_t> good(out.nodes.size(), 1);
  if (counts) tbb::parallel_for(size_t(0), good.size(), [&](size_t i) { good[i] = counts(out.nodes[i]); });
  std::vector<int32_t> line(out.nodes.size(), -1);
  std::vector<uint8_t> stays;
  for (uint32_t i = 0; i < out.nodes.size(); ++i) {
    if (line[i] >= 0) continue;
    const int32_t id = int32_t(stays.size());
    std::vector<uint32_t> open{i};
    line[i] = id;
    double long2 = 0;
    bool ends = false;
    V3 lo{kFar, kFar, kFar}, hi{-kFar, -kFar, -kFar};
    for (size_t k = 0; k < open.size(); ++k) {
      const Node& n = out.nodes[open[k]];
      ends = ends || n.to.size() < 2;
      if (!n.past)
        for (size_t q = 0; q < 3; ++q) lo[q] = std::min(lo[q], n.s[q]), hi[q] = std::max(hi[q], n.s[q]);
      for (const uint32_t j : n.to) {
        if (!out.nodes[j].past && !n.past && !out.nodes[j].gap && !n.gap) long2 += length(minus(out.nodes[j].s, out.nodes[open[k]].s));
        if (line[j] < 0) line[j] = id, open.push_back(j);
      }
    }
    size_t for1 = 0, own = 0, dips = 0, steps = 0, rails = 0;
    std::vector<double> found, wide;
    for (const uint32_t j : open) {
      for1 += good[j];
      if (out.nodes[j].past || out.nodes[j].gap) continue;
      ++own, rails += out.nodes[j].rail, found.push_back(out.nodes[j].found), wide.push_back(out.nodes[j].wide), dips += out.nodes[j].step > 0, steps += out.nodes[j].step > 1;
    }
    const double real = std::min(long2 / 2, ends ? length(minus(hi, lo)) : kFar) + 0.25;
    double least = shortest * (2 * steps >= own ? 3 : 2 * dips >= own ? 1.5 : 1);
    if (counts && !found.empty()) {
      // One that is only just long enough is a line when it is clear, and as deep all along: not a run of dents, nor the fine edge of a facet.
      // A shallow wide one along a rail with no room for a panel beside it, as the frame of a window, is a notch of that frame.
      std::sort(found.begin(), found.end()), std::sort(wide.begin(), wide.end());
      const double middle = found[found.size() / 2];
      if (real < 1.2 * shortest && (middle < kClear || found[found.size() * 9 / 10] > 4 * found[found.size() / 10])) least = kFar;
      if (5 * rails > 3 * own && middle < 0.3 * wide[wide.size() / 2]) least = kFar;
    }
    stays.push_back(real >= least && 2 * for1 >= open.size());
    out.lines += stays.back();
  }
  for (uint32_t i = 0; i < out.nodes.size(); ++i) out.nodes[i].gone = !stays[size_t(line[i])];
  out.corners.assign(corners, 0);
  for (size_t i = 0; i < sites.size(); ++i)
    if (!out.nodes[out.of[i]].gone) out.corners[sites[i].v[0]] = out.corners[sites[i].v[1]] = 1, out.bottoms.push_back(sites[i].p);
}

/**
 * Two lines whose ends look at each other, close together, are one line: in between it is only too shallow for the ball,
 * or a step close beside it takes its one edge away. There it goes straight on, as long as the panel does.
 */
void overGaps(Found& found, const Ball& ball) {
  constexpr double most = 2.5, hop = 0.25;  // mm
  const uint32_t N = uint32_t(found.nodes.size());
  std::vector<uint32_t> ends;
  std::vector<V3> way(N, V3{0, 0, 0});
  Boxes all(most);
  for (uint32_t i = 0; i < N; ++i) {
    const Node& n = found.nodes[i];
    if (n.gone || n.to.size() != 1) continue;
    uint32_t back = i, on = n.to[0];  // (which way it goes: over most of a millimetre)
    double l = length(minus(found.nodes[on].s, n.s));
    while (l < 0.8 && found.nodes[on].to.size() == 2) {
      const uint32_t next = found.nodes[on].to[found.nodes[on].to[0] == back];
      l += length(minus(found.nodes[next].s, found.nodes[on].s)), back = on, on = next;
    }
    way[i] = unit(minus(n.s, found.nodes[on].s)), ends.push_back(i), all.put(n.s, i);
  }
  const auto best = [&](uint32_t i) {
    double least = most;
    int64_t to = -1;
    all.near(found.nodes[i].s, [&](uint32_t j) {
      const V3 d = minus(found.nodes[j].s, found.nodes[i].s);
      const double l = length(d);
      if (j == i || !(l < least) || !(l > 0) || found.nodes[i].to[0] == j) return;
      if (dot(way[i], d) < 0.96 * l || -dot(way[j], d) < 0.96 * l || dot(found.nodes[i].up, found.nodes[j].up) < 0.9) return;
      least = l, to = j;
    });
    return to;
  };
  std::vector<std::pair<uint32_t, uint32_t>> pairs;
  for (const uint32_t i : ends)
    if (const int64_t j = best(i); j > int64_t(i) && best(uint32_t(j)) == int64_t(i)) pairs.emplace_back(i, uint32_t(j));
  for (const auto& [i, j] : pairs) {
    const Node a = found.nodes[i], b = found.nodes[j];
    const double l = length(minus(b.s, a.s));
    const int steps = std::max(1, int(std::lround(l / hop)));
    std::vector<Node> between;
    bool good = true;
    for (int k = 1; k < steps && good; ++k) {
      const double q = double(k) / steps;
      Node n = a;
      n.s = plus(times(a.s, 1 - q), b.s, q), n.up = unit(plus(times(a.up, 1 - q), b.up, q)), n.t = unit(flatTo(minus(b.s, a.s), n.up));
      n.wide = a.wide * (1 - q) + b.wide * q, n.gap = true, n.to.clear();
      const V3 side = cross(n.up, n.t);
      const auto under = [&](double x) { return ball.cast().first(plus(plus(n.s, side, x), n.up, 0.5), times(n.up, -1)) - 0.5; };
      const double low = std::min(std::fabs(under(n.wide / 2 + 0.12)), std::fabs(under(-n.wide / 2 - 0.12)));
      const Beside on = ball.beside({n.s, n.up, n.t, n.wide, {}, n.s});
      good = low < 0.2 && on.there[0] && on.there[1] && !on.ridge && std::max(on.deep[0], on.deep[1]) > 0.02 && on.both() > -0.1;
      between.push_back(std::move(n));
    }
    if (!good) continue;
    uint32_t last = i;
    for (Node& n : between) {
      const uint32_t v = uint32_t(found.nodes.size());
      n.to = {last}, found.nodes[last].to.push_back(v), found.nodes.push_back(std::move(n)), last = v;
    }
    found.nodes[last].to.push_back(j), found.nodes[j].to.push_back(last);
  }
}

// Near the open end of a groove, where it runs out at the edge of a panel, the ball drops off it:
// there the line goes on as long as the groove is seen to go on, and out over the edge, or up to
// the next line that it meets.
void toTheEnd(Found& found, const Ball& ball, double r, double least) {
  constexpr double hop = 0.1;
  const size_t N = found.nodes.size();
  Boxes all(0.3);
  for (uint32_t i = 0; i < N; ++i)
    if (!found.nodes[i].gone) all.put(found.nodes[i].s, i);
  for (uint32_t i = 0; i < N; ++i) {
    if (found.nodes[i].gone || found.nodes[i].to.size() != 1) continue;
    const V3 up = found.nodes[i].up, way = unit(flatTo(minus(found.nodes[i].s, found.nodes[found.nodes[i].to[0]].s), up)), side = cross(up, way);
    const double wide = found.nodes[i].wide / 2 + 0.12;
    const auto goesOn = [&](const V3& at) {
      const Beside on = ball.beside({at, up, way, found.nodes[i].wide, {}, at});
      return on.there[0] && on.there[1] && !on.ridge && on.both() >= least;
    };
    uint32_t last = i;
    for (int k = 0; k < int(1.5 * r / hop) + 1; ++k) {
      V3 q = plus(found.nodes[last].s, way, hop);
      const auto under = [&](double x) { return ball.cast().first(plus(plus(q, side, x), up, 0.5), times(up, -1)) - 0.5; };
      const double a = under(wide), b = under(-wide);
      const bool out = !(std::fabs(a) < 0.3) || !(std::fabs(b) < 0.3);
      if (!out) q = plus(q, up, -(a + b) / 2);
      if (out ? k == 0 : !goesOn(q)) break;
      const uint32_t n = uint32_t(found.nodes.size());
      Node next = found.nodes[last];
      next.s = q, next.past = true, next.to = {last}, found.nodes[last].to.push_back(n), found.nodes.push_back(std::move(next));
      last = n;
      if (out) break;
      double close = 0.3;
      int64_t meets = -1;
      all.near(q, [&](uint32_t j) {
        const double l = length(minus(found.nodes[j].s, q));
        if (j != i && l < close && !std::count(found.nodes[i].to.begin(), found.nodes[i].to.end(), j)) close = l, meets = j;
      });
      if (meets >= 0) {
        found.nodes[size_t(meets)].to.push_back(n), found.nodes[n].to.push_back(uint32_t(meets));
        for (size_t m = found.nodes.size() - size_t(k) - 1; m < found.nodes.size(); ++m) found.nodes[m].past = false;
        break;
      }
    }
  }
}

/**
 * The panel lines of a body: slots on its outside that a ball of radius r cannot roll into.
 * m has to be the right way round. only: these triangles alone (empty: all).
 */
Found findLines(const Mesh& m, double r, double least, double shortest, const std::vector<uint8_t>& only, json& times_) {
  const auto start = std::chrono::steady_clock::now();
  const auto ms = [&] { return int(std::chrono::duration_cast<std::chrono::milliseconds>(std::chrono::steady_clock::now() - start).count()); };
  const size_t V = m.vertexCount(), F = m.faceCount();
  std::vector<Site> sites;
  if (!F) {
    Found none;
    none.corners.assign(V, 0);
    return none;
  }
  const Ball ball(m, r);
  times_["tTree"] = ms();
  const auto at = [&](uint32_t v) { return V3{m.pos[size_t(v) * 3], m.pos[size_t(v) * 3 + 1], m.pos[size_t(v) * 3 + 2]}; };
  // How each corner faces, and the triangles round it.
  std::vector<V3> face(F), normal(V, V3{0, 0, 0});
  std::vector<uint32_t> first(V + 1, 0), round(F * 3);
  for (size_t f = 0; f < F; ++f) {
    face[f] = ball.facing(f);
    for (size_t k = 0; k < 3; ++k) normal[m.idx[f * 3 + k]] = plus(normal[m.idx[f * 3 + k]], face[f]), ++first[m.idx[f * 3 + k] + 1];
    face[f] = unit(face[f]);
  }
  for (size_t v = 0; v < V; ++v) normal[v] = unit(normal[v]), first[v + 1] += first[v];
  {
    std::vector<uint32_t> put(first.begin(), first.end() - 1);
    for (size_t e = 0; e < F * 3; ++e) round[put[m.idx[e]]++] = uint32_t(e / 3);
  }
  std::mutex lock;
  const auto keepAll = [&](std::vector<Site>& some) {
    const std::lock_guard<std::mutex> hold(lock);
    sites.insert(sites.end(), some.begin(), some.end());
  };
  // Only on the outside: the inside of a wall has a groove under every ridge.
  const Bounds box = boundsOf(m.pos);
  const auto reach = [&](const V3& p) {
    double q = 0;
    for (size_t k = 0; k < 3; ++k) q += std::pow((p[k] - (box.min[k] + box.max[k]) / 2) / std::max(box.size[k] / 2, 1e-6), 2);
    return q;
  };
  const double skin = 0.03 * std::max({box.size[0], box.size[1], box.size[2]});
  const auto outside = [&](const V3& p, const V3& up) {
    const V3 o = plus(p, up, 0.05), in = times(up, -1);
    if (up[2] > -0.6)
      if (const auto sky = openAir(ball.cast(), o, up, 0.01); sky && *sky > 0.25) return true;
    // Closed in: of the two sides of the wall the one that sees more, or lies further out.
    const double floor = ball.cast().first(o, in), wall = std::isfinite(floor) ? ball.cast().first(plus(o, in, floor + 1e-3), in) : kFar;
    if (!std::isfinite(wall)) return true;
    const V3 other = plus(o, in, floor + wall + 0.05);
    const auto here = wall < skin ? openAir(ball.cast(), o, up, 0.01, true) : std::nullopt, there = here ? openAir(ball.cast(), other, in, 0.01, true) : std::nullopt;
    if (here && there && std::fabs(*here - *there) > 0.3) return *here > *there;
    return reach(o) >= reach(other);
  };
  // The corners where a ball has no room. On a fine mesh one of them in every small box will do: the deepest.
  constexpr double gap = 0.15;
  std::vector<float> tight(V, 0);
  tbb::parallel_for(size_t(0), V, [&](size_t v) {
    if (!(dot(normal[v], normal[v]) > 0.5)) return;
    if (const double t = ball.tight(at(uint32_t(v)), normal[v]); t >= least * 0.5) tight[v] = float(t);
  });
  std::unordered_map<uint64_t, uint32_t> boxes;
  std::vector<uint32_t> by(V, 0);
  const auto boxOf = [&](const V3& p) {
    uint64_t key = 0;
    for (size_t k = 0; k < 3; ++k) key = key << 21 | (uint64_t(int64_t(std::floor(p[k] / gap)) + (1 << 20)) & 0x1fffff);
    return key;
  };
  const auto boxAt = [&](size_t v) { return boxOf(at(uint32_t(v))); };
  for (size_t v = 0; v < V; ++v) {
    if (!(tight[v] > 0)) continue;
    const auto put = boxes.emplace(boxAt(v), uint32_t(v));
    if (!put.second && tight[v] > tight[put.first->second]) put.first->second = uint32_t(v);
  }
  std::vector<uint32_t> some;
  for (size_t v = 0; v < V; ++v)
    if (tight[v] > 0 && (by[v] = boxes.at(boxAt(v))) == v) some.push_back(uint32_t(v));
  std::vector<uint8_t> in(V, 0);
  tbb::parallel_for(tbb::blocked_range<size_t>(0, some.size(), 32), [&](const tbb::blocked_range<size_t>& part) {
    std::vector<Site> mine;
    for (size_t i = part.begin(); i < part.end(); ++i) {
      const uint32_t v = some[i];
      std::vector<V3> ways{normal[v]};
      for (uint32_t k = first[v]; k < first[v + 1]; ++k)
        if (std::all_of(ways.begin(), ways.end(), [&](const V3& w) { return dot(w, face[round[k]]) < 0.97; })) ways.push_back(face[round[k]]);
      Site s;
      if (!ball.rest(at(v), ways, least, s, outside)) continue;
      s.v = {v, v}, in[v] = 1;
      mine.push_back(s);
    }
    keepAll(mine);
  });
  // Along the long edges at the bottom of a groove, or from a corner in one: a straight line has few corners.
  std::unordered_map<uint64_t, uint32_t> edges;
  struct Long {
    uint32_t a, b, f, g;
  };
  std::vector<Long> longs;
  for (size_t f = 0; f < F; ++f)
    for (size_t k = 0; k < 3; ++k) {
      const uint32_t a = m.idx[f * 3 + k], b = m.idx[f * 3 + (k + 1) % 3];
      if (!(length(minus(at(a), at(b))) > 1.5 * gap)) continue;
      const uint64_t key = uint64_t(std::min(a, b)) << 32 | std::max(a, b);
      const auto put = edges.emplace(key, uint32_t(f));
      if (put.second) continue;
      const uint32_t g = put.first->second;
      // (hollow along the edge: the far corner of the one triangle stands above the other)
      double above = 0;
      for (size_t c = 0; c < 3; ++c)
        if (const uint32_t v = m.idx[size_t(g) * 3 + c]; v != a && v != b) above = dot(minus(at(v), at(a)), face[f]);
      if ((dot(face[f], face[g]) < 0.985 && above > 0) || in[a] || in[b]) longs.push_back({a, b, uint32_t(f), g});
    }
  // (here too one place in every small box, where no corner gave one)
  struct Along {
    V3 p;
    uint32_t edge;
    double tight;
  };
  std::vector<std::vector<Along>> found(longs.size());
  tbb::parallel_for(tbb::blocked_range<size_t>(0, longs.size(), 64), [&](const tbb::blocked_range<size_t>& part) {
    for (size_t i = part.begin(); i < part.end(); ++i) {
      const Long& e = longs[i];
      const V3 a = at(e.a), b = at(e.b), n = unit(plus(face[e.f], face[e.g]));
      const int many = std::min(2000, int(std::ceil(length(minus(b, a)) / gap)));
      for (int k = 1; k < many; ++k) {
        const V3 p = plus(a, minus(b, a), double(k) / many);
        if (const double t = ball.tight(p, n); t >= least * 0.5) found[i].push_back({p, uint32_t(i), t});
      }
    }
  });
  std::unordered_map<uint64_t, Along> best;
  for (const auto& all : found)
    for (const Along& q : all) {
      const uint64_t key = boxOf(q.p);
      if (const auto it = boxes.find(key); it != boxes.end() && in[it->second]) continue;
      const auto put = best.emplace(key, q);
      if (!put.second && q.tight > put.first->second.tight) put.first->second = q;
    }
  std::vector<Along> rest;
  for (const auto& q : best) rest.push_back(q.second);
  tbb::parallel_for(tbb::blocked_range<size_t>(0, rest.size(), 32), [&](const tbb::blocked_range<size_t>& part) {
    std::vector<Site> mine;
    for (size_t i = part.begin(); i < part.end(); ++i) {
      const Long& e = longs[rest[i].edge];
      Site s;
      if (!ball.rest(rest[i].p, {unit(plus(face[e.f], face[e.g])), face[e.f], face[e.g]}, least, s, outside)) continue;
      s.v = {e.a, e.b};
      mine.push_back(s);
    }
    keepAll(mine);
  });
  times_["tBall"] = ms();
  // (one order, however the work was shared out)
  std::sort(sites.begin(), sites.end(), [](const Site& a, const Site& b) { return std::tie(a.v, a.p) < std::tie(b.v, b.p); });
  Found out = linesOf(sites, shortest);
  overGaps(out, ball);
  toTheEnd(out, ball, r, least);
  onlyLong(out, sites, shortest, V, [&](const Node& n) { return outside(n.s, n.up); });
  for (size_t v = 0; v < V; ++v)  // (the corners beside one in a line are in it too)
    if (tight[v] > 0 && by[v] != v && out.corners[by[v]] == 1) out.corners[v] = 2;
  // In a selection: only the lines, or the parts of them, that lie in it.
  if (!only.empty()) {
    std::vector<uint8_t> picked(V, 0);
    for (size_t f = 0; f < F; ++f)
      if (only[f])
        for (size_t k = 0; k < 3; ++k) picked[m.idx[f * 3 + k]] = 1;
    Boxes near(0.4);
    for (uint32_t i = 0; i < sites.size(); ++i)
      if (picked[sites[i].v[0]] && picked[sites[i].v[1]]) near.put(sites[i].s, i);
    for (Node& n : out.nodes) {
      bool got = false;
      near.near(n.s, [&](uint32_t i) { got = got || length(minus(sites[i].s, n.s)) < 0.3; });
      n.gone = n.gone || !got;
    }
  }
  times_["tFound"] = ms();
  return out;
}

/** The lines as runs of places, from an end or a crossing to the next. */
std::vector<std::vector<uint32_t>> runsOf(const std::vector<Node>& nodes) {
  std::vector<std::vector<uint32_t>> out;
  std::unordered_set<uint64_t> done;
  const auto key = [](uint32_t a, uint32_t b) { return uint64_t(std::min(a, b)) << 32 | std::max(a, b); };
  std::vector<std::vector<uint32_t>> to(nodes.size());
  for (uint32_t i = 0; i < nodes.size(); ++i)
    if (!nodes[i].gone)
      for (const uint32_t j : nodes[i].to)
        if (!nodes[j].gone) to[i].push_back(j);
  const auto walk = [&](uint32_t from, uint32_t next) {
    std::vector<uint32_t> run{from};
    uint32_t a = from, b = next;
    while (done.insert(key(a, b)).second) {
      run.push_back(b);
      if (to[b].size() != 2) break;
      const uint32_t c = to[b][to[b][0] == a];
      a = b, b = c;
    }
    if (run.size() > 1) out.push_back(std::move(run));
  };
  for (const bool ends : {true, false})  // (rings last: they have no end to start from)
    for (uint32_t i = 0; i < nodes.size(); ++i)
      if (!to[i].empty() && (!ends || to[i].size() != 2))
        for (const uint32_t j : to[i])
          if (!done.count(key(i, j))) walk(i, j);
  return out;
}

/** A place on the way of a tool: rings of points round the line, seen across it. */
struct Station {
  V3 s, up, side;
  std::vector<double> size;  // what makes its shape, to be compared
};
/** Places on a straight stretch, with the same shape, are left out. */
std::vector<size_t> bends(const std::vector<Station>& all, double off) {
  std::vector<uint8_t> stay(all.size(), 0);
  std::vector<std::pair<size_t, size_t>> open{{0, all.size() - 1}};
  stay.front() = stay.back() = 1;
  while (!open.empty()) {
    const auto [a, b] = open.back();
    open.pop_back();
    if (b < a + 2) continue;
    const V3 d = minus(all[b].s, all[a].s);
    const double l2 = dot(d, d);
    double worst = off;
    size_t at = 0;
    for (size_t i = a + 1; i < b; ++i) {
      const double k = l2 > 0 ? std::clamp(dot(minus(all[i].s, all[a].s), d) / l2, 0.0, 1.0) : 0;
      double e = length(minus(all[i].s, plus(all[a].s, d, k)));
      e = std::max(e, 0.3 * length(minus(all[i].up, unit(plus(times(all[a].up, 1 - k), all[b].up, k)))));
      for (size_t q = 0; q < all[i].size.size(); ++q) e = std::max(e, std::fabs(all[i].size[q] - (all[a].size[q] * (1 - k) + all[b].size[q] * k)));
      if (e > worst) worst = e, at = i;
    }
    if (at) stay[at] = 1, open.push_back({a, at}), open.push_back({at, b});
  }
  std::vector<size_t> out;
  for (size_t i = 0; i < stay.size(); ++i)
    if (stay[i]) out.push_back(i);
  return out;
}
using Shape = std::function<void(const Station&, std::vector<vec3>&)>;
void sweep(const std::vector<Station>& way, const Shape& shape, double off, std::vector<Manifold>& out) {
  const std::vector<size_t> at = bends(way, off);
  for (size_t i = 0; i + 1 < at.size(); ++i) {
    std::vector<vec3> pts;
    shape(way[at[i]], pts), shape(way[at[i + 1]], pts);
    Manifold m = Manifold::Hull(pts);
    if (m.Status() == Manifold::Error::NoError && m.Volume() > 0) out.push_back(std::move(m));
  }
}

/** The body's own mesh the right way round, its triangles in their own order. */
Mesh turnedRight(const Mesh& mesh, const work::Body& body) {
  Mesh m = mesh;
  for (size_t f = 0; f < body.flipped.size() && f < m.faceCount(); ++f)
    if (body.flipped[f]) std::swap(m.idx[f * 3 + 1], m.idx[f * 3 + 2]);
  return m;
}

}  // namespace

StepOut applyPanelLinesExact(const Mesh& mesh, const json& params, const Tape& tape) {
  const auto start = std::chrono::steady_clock::now();
  const auto ms = [&] { return int(std::chrono::duration_cast<std::chrono::milliseconds>(std::chrono::steady_clock::now() - start).count()); };
  const double D = num(params, "depth", 0.4), W = num(params, "width", 0.4), keep = std::max(0.0, num(params, "minWall", 0.5)), r = num(params, "radius", 0.5);
  const bool round = word(params, "profile", "v") == "u";
  if (!(D > 0) || !(W > 0)) throw StepError("Enter how deep and how wide the panel lines should be.");
  if (!(r > 0)) throw StepError("Enter how wide a groove may be to count as a panel line.");
  const work::Body body = bodyFor(mesh);
  const bool backing = yes(params, "backing", true) && keep > 0;
  json times_ = json::object();
  times_["tBody"] = ms();
  Found found;
  if (params.contains("points") && params["points"].is_array()) {
    // Places given: x y z on the panel, and its facing there.
    std::vector<Site> sites;
    for (const json& q : params["points"]) {
      if (!q.is_array() || q.size() < 6 || std::any_of(q.begin(), q.end(), [](const json& v) { return !v.is_number(); })) throw StepError("This panel lines step is damaged. Remove it and make it again.");
      Site s;
      for (size_t k = 0; k < 3; ++k) s.s[k] = q[k].get<double>(), s.up[k] = q[k + 3].get<double>();
      s.p = s.s, s.up = unit(s.up), sites.push_back(s);
    }
    for (size_t i = 0; i < sites.size(); ++i) {
      double best = kFar;
      for (size_t j = 0; j < sites.size(); ++j)
        if (const double l = length(minus(sites[j].s, sites[i].s)); l > 1e-9 && l < best) best = l, sites[i].t = unit(flatTo(minus(sites[j].s, sites[i].s), sites[i].up));
    }
    found = linesOf(sites), onlyLong(found, sites, 0, 1);
  } else {
    std::vector<uint8_t> only;
    if (params.contains("faces") && params["faces"].is_array()) {
      const json& f = params["faces"];
      only.assign(mesh.faceCount(), 0);
      if (params.contains("facesOf") && params["facesOf"].is_number() && params["facesOf"].get<double>() != double(mesh.faceCount())) throw StepError("This step no longer matches the model, because an earlier step changed it. Remove it and make it again.");
      for (size_t i = 0; i + 1 < f.size(); i += 2) {
        if (!f[i].is_number() || !f[i + 1].is_number()) throw StepError("This panel lines step is damaged. Remove it and make it again.");
        const double a = f[i].get<double>(), n = f[i + 1].get<double>();
        if (!(a >= 0 && n >= 0 && a + n <= double(only.size()))) throw StepError("This step no longer matches the model, because an earlier step changed it. Remove it and make it again.");
        std::fill(only.begin() + std::ptrdiff_t(a), only.begin() + std::ptrdiff_t(a + n), uint8_t(1));
      }
    }
    found = findLines(turnedRight(mesh, body), r, num(params, "min", 0.04), num(params, "shortest", 3), only, times_);
    if (std::all_of(found.nodes.begin(), found.nodes.end(), [](const Node& n) { return n.gone; }))
      throw StepError(!only.empty() && found.lines ? "There are no panel lines in the selection. Select the triangles in and round a line." : "No panel lines found to deepen. Try a wider search or a smaller minimum depth.");
  }
  std::vector<Node>& nodes = found.nodes;
  // How deep each place may go: with a layer kept behind it all the way, else no deeper than the wall allows.
  const Look look(body);
  constexpr double kSquare = 0.8;
  constexpr size_t kRound = 12;  // ways round a place, in which the layer behind it has a reach of its own
  struct Behind {
    std::array<double, kRound> out{};  // (0: to the side, on to where the line goes)
    double top = 0, floor = 0;
    bool thin = false;
  };
  std::vector<Behind> behind(nodes.size());
  std::vector<uint8_t> why(nodes.size(), 0);  // 1: that deep already, 2: the wall is too thin
  const auto across = [&](const Node& n) { return unit(cross(n.up, n.t)); };
  tbb::parallel_for(size_t(0), nodes.size(), [&](size_t i) {
    Node& n = nodes[i];
    if (n.gone) return;
    const V3 in = times(n.up, -1);
    const Wall w = look.wall(plus(n.s, n.up, 0.5), in, 6);
    if (!w.found()) {
      n.gone = true, why[i] = 3;
      return;
    }
    const double floor = w.t - 0.5, inside = w.thick > 0 ? floor + w.thick : kFar;
    // (straight in from the corner of a step the wall can end at the side of a window: what is put there stands in the window)
    const auto square = [&] {
      int good = 0;
      for (const auto& [x, y] : {std::pair{0.0, 0.0}, {0.15, 0.0}, {-0.15, 0.0}, {0.0, 0.15}, {0.0, -0.15}}) good += look.wall(plus(plus(plus(n.s, across(n), x), n.t, y), n.up, 0.5), in, 6).back > kSquare;
      return good > 2;
    };
    const bool thin = inside < D + keep - 0.01, layer = backing && thin && square() && hidden(look, plus(n.s, n.up, 0.05), n.up, inside + 0.05);
    n.deep = layer ? D : std::min(D, inside - keep);
    if (n.deep < floor + 0.02) {
      n.gone = true, why[i] = D < floor + 0.02 ? 1 : 2;
      return;
    }
    if (!layer) return;
    // The layer behind it: all round as far as the panel goes on there, its top in the wall. (Along the
    // line too: at the end of one, over a sill or beside a window, it would hang out of the body.)
    Behind& b = behind[i];
    const V3 side = across(n), along = cross(side, n.up);
    double under = floor, top = inside - std::min(kIn, w.thick / 2);
    const double most = W / 2 + keep, low = std::max(0.5 * D, floor) + 0.1;
    const int steps = std::clamp(int(std::ceil(most / 0.05)), 4, 40);  // (at most 0.05 mm short of the edge)
    for (size_t k = 0; k < kRound; ++k) {
      const double c = 2 * kPi * double(k) / kRound;
      const V3 way = plus(times(side, std::cos(c)), along, std::sin(c));
      b.out[k] = look.wall(plus(plus(n.s, way, 0.02), n.up, 0.5), in, 2).found() ? 0.02 : 0;
      for (int j = 1, slants = 0; j <= steps; ++j) {
        const double x = most * j / steps;
        const Wall q = look.wall(plus(plus(n.s, way, x), n.up, 0.5), in, 6);
        const double z = q.t - 0.5;
        // (where the wall ends on a slant, as in the side of a pocket, it is over before its edge is)
        if (!q.found() || z > low || z + q.thick < inside - 0.05 - 0.4 * x) break;
        if (q.back > kSquare) slants = 0;
        else if (++slants > 1) break;
        else continue;  // (one alone: the inside is not smooth)
        under = std::max(under, z), top = std::min(top, z + q.thick - std::min(kIn, q.thick / 2)), b.out[k] = std::max(0.02, x);
      }
    }
    b.top = std::max(top, under + 0.05), b.floor = D + keep;
    b.thin = b.top < b.floor - 0.02;
  });
  for (size_t i = 0; i < nodes.size(); ++i)  // (past the edge of the panel: as deep as the place before it)
    if (why[i] == 3 && nodes[i].to.size() == 1 && !nodes[nodes[i].to[0]].gone) nodes[i].gone = false, nodes[i].deep = nodes[nodes[i].to[0]].deep, behind[i].thin = false;
  size_t cutAt = 0, already = 0, walls = 0, less = 0;
  for (size_t i = 0; i < nodes.size(); ++i) cutAt += !nodes[i].gone, less += !nodes[i].gone && nodes[i].deep < D - 0.02, already += why[i] == 1, walls += why[i] == 2;
  if (!cutAt) throw StepError(walls > already ? "The wall is too thin for deeper panel lines: it would be thinner than " + mm(keep) + "." : "The panel lines are as deep as that already.");
  // The tools: along each line one clean groove, and the layer behind it.
  std::vector<Manifold> cuts, backs;
  const int sides = 16;
  const auto ring = [&](const Station& a, double radius, double z, std::vector<vec3>& pts) {
    const V3 along = cross(a.side, a.up);
    for (int k = 0; k < sides; ++k) pts.push_back(vec(plus(plus(plus(a.s, a.side, radius * std::cos(2 * kPi * k / sides)), along, radius * std::sin(2 * kPi * k / sides)), a.up, z)));
  };
  const Shape groove = [&](const Station& a, std::vector<vec3>& pts) {
    const double deep = a.size[0], R = W / 2;
    ring(a, R, 0.25, pts), ring(a, R, 0, pts);
    if (!round) {
      if (const double left = R * (1 - deep / D); left > 1e-3) ring(a, left, -deep, pts);
      else pts.push_back(vec(plus(a.s, a.up, -deep)));
    } else {
      const double arc = std::min(R, deep);
      for (const double q : {0.0, 0.26, 0.52, 0.79, 1.05, 1.31}) ring(a, R * std::cos(q), -(deep - arc) - arc * std::sin(q), pts);
      pts.push_back(vec(plus(a.s, a.up, -deep)));
    }
  };
  const Shape layer = [&](const Station& a, std::vector<vec3>& pts) {
    const V3 along = cross(a.side, a.up);
    for (size_t k = 0; k < kRound; ++k) {
      const double c = 2 * kPi * double(k) / kRound;
      const V3 p = plus(plus(a.s, a.side, a.size[k] * std::cos(c)), along, a.size[k] * std::sin(c));
      pts.push_back(vec(plus(p, a.up, -a.size[kRound]))), pts.push_back(vec(plus(p, a.up, -a.size[kRound + 1])));
    }
  };
  int runs = 0;
  for (const std::vector<uint32_t>& run : runsOf(nodes)) {
    ++runs;
    std::vector<Station> way;
    V3 side{0, 0, 0};
    const auto station = [&](uint32_t i) {
      Station a{nodes[i].s, nodes[i].up, across(nodes[i]), {}};
      if (dot(a.side, side) < 0) a.side = times(a.side, -1);
      side = a.side;
      return a;
    };
    for (const uint32_t i : run) {
      Station a = station(i);
      a.size = {nodes[i].deep};
      way.push_back(std::move(a));
    }
    // (a small tremble across the line goes: each place halfway to the middle of its neighbours)
    for (int k = 0; k < 2; ++k) {
      const std::vector<Station> was = way;
      for (size_t i = 1; i + 1 < way.size(); ++i) {
        const V3 mid = times(plus(was[i - 1].s, was[i + 1].s), 0.5);
        if (length(minus(mid, was[i].s)) < 0.15) way[i].s = plus(was[i].s, minus(mid, was[i].s), 0.5);
      }
    }
    sweep(way, groove, 0.006, cuts);
    side = {0, 0, 0};
    std::vector<Station> thin;
    for (size_t k = 0; k < run.size(); ++k) {
      const uint32_t i = run[k];
      Station a = station(i);
      const bool same = dot(a.side, across(nodes[i])) > 0;
      const Behind& b = behind[i];
      a.s = way[k].s, a.size.resize(kRound + 2);
      const double off = length(minus(a.s, nodes[i].s));  // (it was asked from where the place was before the line was evened out)
      // (no further than at the places before and after it: between a wide one and a narrow one it would cut a corner of the opening)
      std::array<double, kRound> out = b.out;
      for (const size_t j : {k ? run[k - 1] : i, k + 1 < run.size() ? run[k + 1] : i}) {
        if (!behind[j].thin) continue;
        const bool alike = dot(across(nodes[j]), across(nodes[i])) > 0;
        for (size_t q = 0; q < kRound; ++q) out[q] = std::min(out[q], behind[j].out[alike ? q : (q + kRound / 2) % kRound]);
      }
      for (size_t q = 0; q < kRound; ++q) a.size[q] = std::max(0.0, out[same ? q : (q + kRound / 2) % kRound] - off);
      a.size[kRound] = b.top, a.size[kRound + 1] = b.floor;
      if (b.thin) thin.push_back(a);
      if ((!b.thin || k + 1 == run.size()) && !thin.empty()) {
        if (thin.size() == 1) thin.push_back(thin[0]);
        sweep(thin, layer, 0.03, backs), thin.clear();
      }
    }
  }
  if (cuts.empty()) throw StepError("The panel lines found are too short to cut. Try a wider search.");
  work::Change c;
  c.tidy = 0;
  const std::string name = "The panel lines", back = "The wall behind them";
  const Manifold tool = Manifold::BatchBoolean(cuts, OpType::Add);
  c.pockets.push_back({tool, name});
  const bool kept = !backs.empty();
  if (kept) c.adds.push_back({Manifold::BatchBoolean(backs, OpType::Add), back});
  times_["tTools"] = ms();
  std::vector<std::string> notes;
  work::Done d = change(body, std::move(c), tape, kept ? std::vector<std::string>{back} : std::vector<std::string>{});
  if (d.mesh.idx.empty()) throw StepError("This would take away all of the body.");
  if (std::count(d.missed.begin(), d.missed.end(), name) && !madeIn(d, tool.BoundingBox())) throw StepError("The panel lines lie under the masking tape, so nothing changed. Take the tape off there first.");
  if (!tape.empty() && tapeNear(tape, tool)) notes.push_back("The panel lines stop at the masking tape.");
  if (kept) notes.push_back("The wall was too thin in places: a layer of " + mm(keep) + " was kept behind the panel lines there.");
  if (walls || less) notes.push_back("In places the wall is too thin to cut the panel lines as deep as asked.");
  for (const std::string& n : d.notes) say(notes, n);
  cleanAtCut(d.mesh, d.from, mesh);
  times_["tAll"] = ms();
  const double grown = (volumeOf(d.mesh) - volumeOf(mesh)) * (body.turned ? -1 : 1);
  return {std::move(d.mesh), {{"how", "exact"}, {"moved", int(cutAt)}, {"lines", found.lines}, {"times", times_}, {"volume", grown}, {"crumbs", d.crumbs}, {"kept", kept}, {"warnings", wordsOf(notes)}}};
}

// The faces on the grooves the ball finds, as the Panel lines step will cut them.
QueryOut panelGroovesQuery(const Mesh& mesh, const json& params) {
  Mesh m = mesh;
  if (volumeOf(mesh) < 0)
    for (size_t f = 0; f < m.faceCount(); ++f) std::swap(m.idx[f * 3 + 1], m.idx[f * 3 + 2]);
  json times_ = json::object();
  const Found found = findLines(m, std::max(0.05, num(params, "radius", 0.5)), num(params, "min", 0.04), num(params, "shortest", 3), {}, times_);
  std::vector<uint8_t> faces(mesh.faceCount(), 0);
  int count = 0;
  for (const uint8_t k : found.corners) count += k > 0;
  for (size_t f = 0; f < faces.size(); ++f) {
    int in = 0;
    for (size_t k = 0; k < 3; ++k) in += found.corners[mesh.idx[f * 3 + k]] > 0;
    faces[f] = in > 1;  // (one corner alone: a large face of the panel that only comes up to the line)
  }
  QueryOut q;
  q.value = {{"count", count}, {"lines", found.lines}, {"times", times_}};
  q.buffers.push_back(bufferOf(faces));
  // (With points: places in the grooves too, for a line to snap to.)
  if (yes(params, "points")) {
    std::vector<float> pts;
    for (const V3& p : found.bottoms) pts.insert(pts.end(), {float(p[0]), float(p[1]), float(p[2])});
    q.buffers.push_back(bufferOf(pts));
  }
  return q;
}

}  // namespace anvil
