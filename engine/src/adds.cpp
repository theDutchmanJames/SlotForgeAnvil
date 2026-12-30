// What is added to the body, all of it made here and joined (or cut) exactly: Add or cut a
// shape, Tube, Add a part, Raise or sink an area, Interior.
//
// The page sends the step's own settings and nothing else (for a part also the part's mesh).
// The body may be closed, open or a single skin (workbody.h). Every triangle the change did
// not reach stays as it was, and so does what lies under masking tape.
//
// What each tool works out for you:
//   seat:    a shape or a part is drawn out down to the body where the gap under it is no wider
//            than maxGap, and ends in the wall, never behind it
//   ends:    a tube's ends go on until they stand in the wall all the way round
//   fillet:  a round where the piece meets the body, and only there: the body's own lines and
//            corners beside it stay sharp
//   pocket:  a cut only so deep under the surface, with a layer of wall kept behind it where the
//            wall is too thin for it. A sunk area has the same.
//   tray:    the inside of the side walls at every height of it, so it fits walls that lean
// A single skin has no wall to join to: what comes out of it is joined to it as one surface,
// what stands inside it is a piece of its own, and the user is told.
#include <algorithm>
#include <array>
#include <cmath>
#include <cstddef>
#include <cstdint>
#include <cstdio>
#include <functional>
#include <limits>
#include <map>
#include <memory>
#include <mutex>
#include <set>
#include <string>
#include <unordered_map>
#include <utility>
#include <vector>

#include <manifold/cross_section.h>
#include <manifold/manifold.h>

#include <openvdb/openvdb.h>
#include <openvdb/tools/MeshToVolume.h>
#include <openvdb/tools/VolumeToMesh.h>
#include <tbb/parallel_for.h>
#include <tbb/parallel_invoke.h>
#include <tbb/parallel_sort.h>
#undef near
#undef far

#include "bvh.h"
#include "intersect.h"
#include "rays.h"
#include "skins.h"
#include "steps.h"
#include "stopjob.h"
#include "tapesolid.h"
#include "workbody.h"

namespace anvil {

// The surface part of Raise or sink (raisearea.cpp).
namespace raising {
std::function<std::array<double, 3>(const std::array<double, 3>&)> wayOut(const std::vector<std::array<double, 3>>& area, double by);
std::vector<std::array<double, 3>> layOn(const Mesh& body, const std::vector<std::array<double, 3>>& area, double& lost);
std::vector<std::array<double, 3>> tidyArea(const Mesh& body, bool turned, const std::vector<std::array<double, 3>>& area, double by, double& along,
                                            const std::function<double(const std::array<double, 3>&)>& drawn, const std::function<bool(const std::array<double, 3>&, const std::array<double, 3>&)>& seen);
using Thick = std::function<double(const std::array<double, 3>&, const std::array<double, 3>&)>;
Mesh softMove(const Mesh& body, bool turned, const std::vector<std::array<double, 3>>& area, double by, double soft, const Tape& tape, std::vector<std::array<double, 3>>& way,
              std::function<std::array<double, 3>(const std::array<double, 3>&)>& deep, std::vector<uint32_t>& moving, const Thick& thick, double keep, double& pushed);
Mesh wallBehind(const Mesh& body, bool turned, const std::vector<std::array<double, 3>>& area, double by, const Tape& tape, const Thick& thick, double keep, double& pushed);
void moveAll(Mesh& m, const std::vector<std::array<double, 3>>& way, size_t first);
}  // namespace raising

// The solid between two copies of a sheet of triangles: ends(v) gives a corner's upper and lower
// place. Where triangles only touch in a corner, each has a corner of its own.
manifold::Manifold betweenSheets(const std::vector<uint32_t>& tris, const std::function<std::array<std::array<double, 3>, 2>(uint32_t)>& ends) {
  std::vector<size_t> root(tris.size());
  for (size_t i = 0; i < root.size(); ++i) root[i] = i;
  const auto find = [&](size_t i) {
    while (root[i] != i) i = root[i] = root[root[i]];
    return i;
  };
  const auto after = [](size_t i) { return i / 3 * 3 + (i + 1) % 3; };
  std::map<std::pair<uint32_t, uint32_t>, size_t> edge;
  for (size_t i = 0; i < tris.size(); ++i) edge[{tris[i], tris[after(i)]}] = i;
  std::vector<uint8_t> rim(tris.size(), 0);
  for (size_t i = 0; i < tris.size(); ++i) {
    const auto other = edge.find({tris[after(i)], tris[i]});
    if (other == edge.end() || edge.at({tris[i], tris[after(i)]}) != i) {
      rim[i] = 1;
      continue;
    }
    const size_t k = other->second;
    root[find(i)] = find(after(k)), root[find(after(i))] = find(k);
  }
  manifold::MeshGL64 g;
  g.numProp = 3;
  std::unordered_map<size_t, uint64_t> id;
  const auto corner = [&](size_t i) {
    const auto put = id.emplace(find(i), id.size() * 2);
    if (put.second)
      for (const auto& p : ends(tris[i])) g.vertProperties.insert(g.vertProperties.end(), {p[0], p[1], p[2]});
    return put.first->second;
  };
  for (size_t t = 0; t < tris.size(); t += 3) {
    const std::array<uint64_t, 3> q{corner(t), corner(t + 1), corner(t + 2)};
    g.triVerts.insert(g.triVerts.end(), {q[0], q[1], q[2], q[0] + 1, q[2] + 1, q[1] + 1});
    for (size_t e = 0; e < 3; ++e) {
      const uint64_t a = q[e], c = q[(e + 1) % 3];
      if (rim[t + e]) g.triVerts.insert(g.triVerts.end(), {c, a, a + 1, c, a + 1, c + 1});
    }
  }
  return manifold::Manifold(g);
}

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

constexpr double kPi = 3.14159265358979323846, kFar = std::numeric_limits<double>::infinity();
constexpr double kIn = 0.3;       // mm: how far a piece goes into the wall it stands on (half the wall where that is less)
constexpr double kReach = 40;     // mm: how far a tube's end goes on to meet the body
constexpr double kSag = 0.01;     // mm: how far a round's flat sides may lie inside the true round

double dot(const V3& a, const V3& b) { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; }
V3 cross(const V3& a, const V3& b) { return {a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]}; }
V3 plus(const V3& a, const V3& b, double k = 1) { return {a[0] + b[0] * k, a[1] + b[1] * k, a[2] + b[2] * k}; }
double length(const V3& a) { return std::sqrt(dot(a, a)); }
V3 unit(const V3& a) {
  const double l = length(a);
  return l > 0 ? V3{a[0] / l, a[1] / l, a[2] / l} : V3{0, 0, 0};
}
V3 turned(const V3& a, double k = -1) { return {a[0] * k, a[1] * k, a[2] * k}; }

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
// Three numbers, or an error in the user's words.
V3 three(const json& p, const char* key, const char* wrong) {
  const auto it = p.find(key);
  if (it == p.end() || !it->is_array() || it->size() != 3 || !(*it)[0].is_number() || !(*it)[1].is_number() || !(*it)[2].is_number()) throw StepError(wrong);
  return {(*it)[0].get<double>(), (*it)[1].get<double>(), (*it)[2].get<double>()};
}
std::string mm(double v) {
  char s[32];
  std::snprintf(s, sizeof s, "%.1f mm", v);
  return s;
}

/** Flat sides for a round of this radius: a multiple of 4. */
int sidesOf(double r, int least) { return std::clamp(int(std::ceil(kPi / std::acos(1 - std::min(kSag / std::max(r, 1e-6), 0.5)) / 4)) * 4, least, 128); }

work::Body bodyFor(const Mesh& mesh) {
  work::Body body = work::bodyOf(mesh);
  if (!body.ok()) throw StepError(body.why);
  return body;
}

double volumeOf(const Mesh& m) {
  double v = 0;
  if (m.pos.empty()) return 0;
  const V3 o{m.pos[0], m.pos[1], m.pos[2]};
  const auto at = [&](uint32_t i) { return V3{m.pos[size_t(i) * 3] - o[0], m.pos[size_t(i) * 3 + 1] - o[1], m.pos[size_t(i) * 3 + 2] - o[2]}; };
  for (size_t t = 0; t + 2 < m.idx.size(); t += 3) v += dot(at(m.idx[t]), cross(at(m.idx[t + 1]), at(m.idx[t + 2])));
  return v / 6;
}
double volumeOf(const Manifold& m) { return m.IsEmpty() ? 0 : m.Volume(); }

// ------------------------------------------------------------ frames

// Axes u, v, w at o. Everything made in one stands with its outside up, along w: the body
// lies down, along -w.
struct Frame {
  V3 u{1, 0, 0}, v{0, 1, 0}, w{0, 0, 1}, o{0, 0, 0};
  V3 at(double x, double y, double z) const { return plus(plus(plus(o, u, x), v, y), w, z); }
  V3 down() const { return turned(w); }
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
Frame frameUp(const V3& up, const V3& o = {0, 0, 0}) {
  Frame f;
  f.w = unit(up), f.o = o;
  f.u = unit(cross(std::fabs(f.w[2]) < 0.9 ? V3{0, 0, 1} : V3{1, 0, 0}, f.w));
  f.v = cross(f.w, f.u);
  return f;
}
// The same on the other side of the car.
Frame mirrored(Frame f) {
  for (V3* a : {&f.u, &f.v, &f.w, &f.o}) (*a)[1] = -(*a)[1];
  return f;
}

// ------------------------------------------------------------ looking at the body

struct Wall {
  double t = kFar;      // how far until the material starts
  double thick = kFar;  // and how thick it is there
  bool inside = false;  // the look starts in the material: t is 0, thick what is left of it
  bool found() const { return std::isfinite(t); }
};

// Looks along lines at the body.
class Look {
 public:
  explicit Look(const work::Body& body) : skin(body.anySkin()) {
    const MeshGL64 g = body.solid.GetMeshGL64();
    m_.pos.resize(g.NumVert() * 3);
    for (size_t v = 0; v < g.NumVert(); ++v)
      for (size_t k = 0; k < 3; ++k) m_.pos[v * 3 + k] = float(g.vertProperties[v * g.numProp + k]);
    m_.idx.assign(g.triVerts.begin(), g.triVerts.end());
    lid_.assign(g.NumTri(), 0);
    for (size_t r = 0; body.lidId && r + 1 < g.runIndex.size() && r < g.runOriginalID.size(); ++r)
      if (g.runOriginalID[r] == body.lidId) std::fill(lid_.begin() + std::ptrdiff_t(g.runIndex[r] / 3), lid_.begin() + std::ptrdiff_t(g.runIndex[r + 1] / 3), uint8_t(1));
    cast_ = std::make_unique<RayCaster>(m_.pos, m_.idx);
    const Bounds b = boundsOf(m_.pos);
    for (size_t k = 0; k < 3; ++k) lo_[k] = b.min[k], hi_[k] = b.max[k];
    open_ = openSide(*cast_, b);
  }
  Look(const Look&) = delete;
  Look& operator=(const Look&) = delete;

  /** The first wall along d. In a single skin: its surface, as a wall without thickness. */
  Wall wall(const V3& o, const V3& d) const {
    Wall w;
    int depth = 0;
    double from = 0;
    for (int n = 0; n < 40; ++n) {
      const RayCaster::Hit h = cast_->firstHit(plus(o, d, from), d);
      if (h.face < 0) break;
      const double t = from + h.t;
      from = t + 1e-5;
      if (skin) {
        if (lid_[size_t(h.face)]) continue;  // (a lid across the open side is not there)
        w.t = t, w.thick = 0;
        return w;
      }
      const bool in = dot(facing(size_t(h.face)), d) < 0;
      if (in) {
        if (depth++ == 0) w.t = t;
      } else if (depth == 0) {
        if (w.found()) continue;
        w.t = 0, w.thick = t, w.inside = true;
        return w;
      } else if (--depth == 0) {
        w.thick = t - w.t;
        return w;
      }
    }
    return w;
  }
  /** How far a point is from the surface. */
  double off(const V3& p) const {
    std::call_once(near_, [&] { bvh_ = std::make_unique<MeshBVH>(m_.pos, m_.idx); });
    const auto hit = bvh_->closestPointToPoint(p);
    return hit ? hit->distance : 0;
  }
  /** How much of the outside a place on the surface sees, from 0 to 1. The body's open side (its underside, unless it stands on its roof) counts as closed. */
  double sees(const V3& c, const V3& n) const {
    const V3 o = plus(c, n, 0.05);
    double all = 0, out = 0;
    for (int x = -1; x < 2; ++x)
      for (int y = -1; y < 2; ++y)
        for (int z = -1; z < 2; ++z) {
          const V3 d = unit({double(x), double(y), double(z)});
          const double w = dot(d, n);
          if (w < 0.2) continue;
          all += w;
          if (cast_->anyHit(o, d)) continue;
          bool shut = dot(d, open_) > 0;
          for (size_t k = 0; k < 3 && shut; ++k)
            if (open_[k] != 0) {
              const V3 g = plus(o, d, ((open_[k] < 0 ? lo_[k] : hi_[k]) - o[k]) / d[k]);
              for (const size_t q : {(k + 1) % 3, (k + 2) % 3}) shut = shut && g[q] > lo_[q] && g[q] < hi_[q];
            }
          if (!shut) out += w;
        }
    return all > 0 ? out / all : 0;
  }
  const bool skin;

 private:
  V3 facing(size_t f) const {
    const auto p = [&](size_t k) { const size_t v = size_t(m_.idx[f * 3 + k]) * 3; return V3{m_.pos[v], m_.pos[v + 1], m_.pos[v + 2]}; };
    const V3 a = p(0);
    return cross(plus(p(1), a, -1), plus(p(2), a, -1));
  }
  Mesh m_;
  std::vector<uint8_t> lid_;
  std::unique_ptr<RayCaster> cast_;
  mutable std::once_flag near_;
  mutable std::unique_ptr<MeshBVH> bvh_;
  V3 lo_{0, 0, 0}, hi_{0, 0, 0}, open_{0, 0, -1};
};

// How far a piece goes into a wall as thick as this: half of it at most, so that it never comes out behind.
double into(const Look& look, double thick, double most = kIn) { return look.skin ? most : std::min(most, thick / 2); }

// A value for a column, or where it has none the value of the nearest column that has one, up to 1 mm away.
template <typename T, typename F>
T nearestOf(double x, double y, const F& at, bool& found) {
  T v = at(x, y, found);
  for (const double r : {0.05, 0.15, 0.4, 1.0})
    for (int k = 0; k < 8 && !found; ++k) v = at(x + r * std::cos(k * kPi / 4), y + r * std::sin(k * kPi / 4), found);
  return v;
}

// ------------------------------------------------------------ blocks with a shaped top and bottom

using Height = std::function<double(double, double)>;

double cellOf(const CrossSection& region) { return std::clamp(std::sqrt(std::fabs(region.Area()) / 6000), 0.08, 0.5); }

// A block over a region of a frame's ground, from lo(x, y) up to hi(x, y).
Manifold block(const CrossSection& region, double cell, const Height& lo, const Height& hi) {
  if (region.IsEmpty() || !(region.Area() > 0)) return Manifold();
  const double tall = cell / 10;
  return Manifold::Extrude(region.ToPolygons(), tall).RefineToLength(cell).WarpBatch([&](manifold::VecView<vec3> all) {
    tbb::parallel_for(size_t(0), all.size(), [&](size_t i) {
      vec3& p = all[i];
      p.z = p.z > tall / 2 ? hi(p.x, p.y) : lo(p.x, p.y);
    });
  });
}

// ------------------------------------------------------------ pieces

// One piece to add or cut, in its frame.
struct Piece {
  Frame f;
  Manifold solid;     // in the frame
  CrossSection foot;  // its outline, seen from above
  double top = 0, bottom = 0;
  double base = 0;  // its underside as it was set (it may be drawn out below that)
  std::string name;
  bool filled = false;
};
void measured(Piece& p) {
  const Box b = p.solid.BoundingBox();
  p.top = b.max.z, p.bottom = p.base = b.min.z;
}

// A mesh as one solid: open parts of it closed, parts that run through each other made one.
Manifold closedOf(const json& m, const std::string& name, std::vector<std::string>& notes) {
  Mesh mesh;
  const auto numbers = [&](const char* key, bool whole) {
    const auto it = m.is_object() ? m.find(key) : m.end();
    return m.is_object() && it != m.end() && it->is_array() && it->size() % 3 == 0 && std::all_of(it->begin(), it->end(), [&](const json& v) { return whole ? v.is_number_integer() && v.get<double>() >= 0 : v.is_number() && std::isfinite(v.get<float>()); });
  };
  if (!numbers("positions", false) || !numbers("indices", true)) throw StepError(name + " is damaged. Load it again.");
  mesh.pos.reserve(m["positions"].size()), mesh.idx.reserve(m["indices"].size());
  for (const auto& v : m["positions"]) mesh.pos.push_back(v.get<float>());
  for (const auto& v : m["indices"]) mesh.idx.push_back(v.get<uint32_t>());
  if (mesh.idx.empty()) throw StepError(name + " is empty. Load another file.");
  const work::Body body = work::bodyOf(mesh);
  if (!body.ok()) throw StepError(name + " cannot be joined: its surface cannot be closed. Open it as a model by itself, use Repair, and load it again.");
  if (!body.closed) notes.push_back(name + " was open: its openings were closed, so that it is solid.");
  const std::vector<Manifold> parts = body.solid.Decompose();
  if (parts.size() < 2 || parts.size() > 400 || std::any_of(parts.begin(), parts.end(), [](const Manifold& p) { return !(p.Volume() > 0); })) return body.solid;
  return Manifold::BatchBoolean(parts, OpType::Add);
}

// The turn of a shape or a part: round Z, then Y, then X, in degrees.
Frame turnedFrame(double rx, double ry, double rz, const V3& at) {
  const double k = kPi / 180, cx = std::cos(rx * k), sx = std::sin(rx * k), cy = std::cos(ry * k), sy = std::sin(ry * k), cz = std::cos(rz * k), sz = std::sin(rz * k);
  const auto turn = [&](const V3& p) {
    V3 q{p[0] * cz - p[1] * sz, p[0] * sz + p[1] * cz, p[2]};
    q = {q[0] * cy + q[2] * sy, q[1], -q[0] * sy + q[2] * cy};
    return V3{q[0], q[1] * cx - q[2] * sx, q[1] * sx + q[2] * cx};
  };
  return {turn({1, 0, 0}), turn({0, 1, 0}), turn({0, 0, 1}), at};
}

// ------------------------------------------------------------ down to the body

// The piece drawn out down to the body where the gap under it is no wider than `gap`.
// drawn: the piece already drawn out further than that; base: its own underside.
void seatDrawn(Piece& p, const Manifold& drawn, const Height& base, double gap, const Look& look) {
  const V3 down = p.f.down();
  const double top = p.top + 0.05;
  const Height end = [&](double x, double y) {
    const double b = base(x, y);
    const Wall w = look.wall(p.f.at(x, y, top), down);
    // (The surface lies above the underside there: the piece stands in the body, or went through it.)
    if (!w.found() || w.inside || top - w.t > b + 0.01 || b - (top - w.t) > gap) return b;
    return top - w.t - into(look, w.thick);
  };
  const Box box = drawn.BoundingBox();
  const CrossSection wide = p.foot.Offset(0.3, CrossSection::JoinType::Round);
  const Manifold made = drawn ^ block(wide, cellOf(wide), end, [&](double, double) { return box.max.z + 1; });
  if (made.IsEmpty() || made.Volume() < p.solid.Volume() + 1e-6) return;
  p.solid = made, p.filled = true;
}

// The same for a piece of any form: what is under it is filled, column by column.
void seatAny(Piece& p, double gap, const Look& look) {
  const MeshGL64 g = p.solid.GetMeshGL64();
  std::vector<float> pos(g.NumVert() * 3);
  for (size_t v = 0; v < g.NumVert(); ++v)
    for (size_t k = 0; k < 3; ++k) pos[v * 3 + k] = float(g.vertProperties[v * g.numProp + k]);
  const std::vector<uint32_t> idx(g.triVerts.begin(), g.triVerts.end());
  const RayCaster own(pos, idx);
  const V3 down = p.f.down();
  struct Column {
    double from = 0, to = 0;  // from just in the piece down to in the body
    bool filled = false;
  };
  const auto column = [&](double x, double y, bool& found) {
    Column c;
    const RayCaster::Hit h = own.firstHit({x, y, p.bottom - 1}, {0, 0, 1});
    found = h.face >= 0;
    if (!found) return c;
    const double under = p.bottom - 1 + h.t;
    const double thick = own.first({x, y, under + 1e-5}, {0, 0, 1});
    const double in = std::min(0.1, (std::isfinite(thick) ? thick : 0) / 2);
    c.from = under + in, c.to = under + in / 2;
    const Wall w = look.wall(p.f.at(x, y, under + 0.01), down);
    if (w.found() && !w.inside && w.t <= gap + 0.01) c.to = under + 0.01 - w.t - into(look, w.thick), c.filled = true;
    return c;
  };
  bool any = false;
  std::mutex lock;
  const auto at = [&](double x, double y) {
    bool found = false;
    const Column c = nearestOf<Column>(x, y, column, found);
    if (found && c.filled && !any) {
      const std::lock_guard<std::mutex> hold(lock);
      any = true;
    }
    return found ? c : Column{p.bottom + 0.02, p.bottom + 0.01, false};
  };
  // (a hair inside the outline: at the very edge of a round part there is no underside to start from)
  const CrossSection under = p.foot.Simplify(0.005).Offset(-0.01, CrossSection::JoinType::Miter);
  const Manifold fill = block(under, std::clamp(cellOf(under) / 1.5, 0.08, 0.3), [&](double x, double y) { return at(x, y).to; }, [&](double x, double y) { return at(x, y).from; });
  if (!any || fill.IsEmpty() || fill.Status() != Manifold::Error::NoError) return;
  p.solid = p.solid + fill, p.filled = true;
}

// ------------------------------------------------------------ rounds

using Grid = openvdb::FloatGrid;

// A solid's level set (negative inside), on voxels of h, a band of `band` voxels.
Grid::Ptr levelOf(const Manifold& m, double h, float band) {
  const MeshGL64 gl = m.GetMeshGL64();
  std::vector<openvdb::Vec3s> pts(gl.NumVert());
  for (size_t v = 0; v < pts.size(); ++v) pts[v] = {float(gl.vertProperties[v * gl.numProp]), float(gl.vertProperties[v * gl.numProp + 1]), float(gl.vertProperties[v * gl.numProp + 2])};
  std::vector<openvdb::Vec3I> tris(gl.NumTri());
  for (size_t t = 0; t < tris.size(); ++t) tris[t] = openvdb::Vec3I(openvdb::Index32(gl.triVerts[t * 3]), openvdb::Index32(gl.triVerts[t * 3 + 1]), openvdb::Index32(gl.triVerts[t * 3 + 2]));
  return openvdb::tools::meshToLevelSet<Grid>(*openvdb::math::Transform::createLinearTransform(h), pts, tris, band);
}
Manifold solidOf(const Grid& grid) {
  std::vector<openvdb::Vec3s> pts;
  std::vector<openvdb::Vec3I> tris;
  std::vector<openvdb::Vec4I> quads;
  openvdb::tools::volumeToMesh(grid, pts, tris, quads, 0.0, 0.0);
  if (pts.empty()) return Manifold();
  MeshGL64 gl;
  gl.numProp = 3;
  for (const auto& q : pts) gl.vertProperties.insert(gl.vertProperties.end(), {q.x(), q.y(), q.z()});
  // (openvdb winds its faces the other way round)
  for (const auto& q : quads) gl.triVerts.insert(gl.triVerts.end(), {q[0], q[2], q[1], q[0], q[3], q[2]});
  for (const auto& t : tris) gl.triVerts.insert(gl.triVerts.end(), {t[0], t[2], t[1]});
  gl = gl.Merge();  // (it hands back the joined mesh)
  Manifold m(gl);
  if (m.Status() != Manifold::Error::NoError) return Manifold();
  if (m.Volume() < 0) {
    for (size_t t = 0; t < gl.triVerts.size(); t += 3) std::swap(gl.triVerts[t + 1], gl.triVerts[t + 2]);
    m = Manifold(gl);
  }
  return m;
}

// A round of radius r where `piece` meets `body`: every point that lies nearer than r to
// both goes in, as far as a circle that touches both. It is found on the two distances, so a
// line in the body beside the piece stays open. The round comes with a little of both sides
// in it, just under their surfaces, so that it joins without a film on them.
Manifold filletIn(const Manifold& body, const Manifold& whole, const Box& where, double r) {
  static std::once_flag once;
  std::call_once(once, [] { openvdb::initialize(); });
  const double pad = 1.5 * r + 0.6;
  const Manifold room = Manifold::Cube(where.max - where.min + vec3(2 * pad)).Translate(where.min - vec3(pad)), crop = body ^ room, piece = whole ^ room;
  if (crop.IsEmpty() || piece.IsEmpty()) return Manifold();
  // Fine enough for the round, as long as it stays within some millions of cells: a big round
  // asks no smaller cells for its size than a little one. (Less under the surface than this,
  // and the round's thin edge comes and goes.)
  const double h = std::clamp(std::max({std::min(r / 5, 0.1), r / 25, std::cbrt(2 * (piece.SurfaceArea() + crop.SurfaceArea()) * (r + 0.4) / 1.6e7)}), 0.03, std::max(0.25, r / 25)), under = std::max(0.015, 0.15 * h);
  Grid::Ptr all, own;  // how far it is to the piece, and to the body
  tbb::parallel_invoke([&] { all = levelOf(piece, h, float(r / h + 4)); }, [&] { own = levelOf(crop, h, float(r / h + 4)); });
  const auto body3 = own->getConstAccessor();
  std::unordered_map<openvdb::Coord, bool> out;  // the round's cells outside the body, and whether they were reached from the piece
  std::vector<openvdb::Coord> next;
  for (auto it = all->beginValueOn(); it; ++it) {
    const double a = double(body3.getValue(it.getCoord())), b = double(*it), u = std::max(r - a, 0.0), v = std::max(r - b, 0.0);
    const double value = std::max({std::max(r, std::min(a, b)) - std::sqrt(u * u + v * v) + under, b - r - 2 * h, -b - 3 * h});
    if (value < 0 && a > 0 && b > 0) {
      out.emplace(it.getCoord(), b < 1.2 * h);
      if (b < 1.2 * h) next.push_back(it.getCoord());
    }
    it.setValue(float(value));
  }
  for (auto it = all->beginValueOff(); it; ++it)
    if (*it < 0) it.setValue(-*it);
  // The piece is near to the other side of a thin wall too, but does not come out there: no round on that side.
  while (!next.empty()) {
    const openvdb::Coord c = next.back();
    next.pop_back();
    for (int k = 0; k < 6; ++k) {
      openvdb::Coord d = c;
      d[k / 2] += k % 2 ? 1 : -1;
      const auto at = out.find(d);
      if (at != out.end() && !at->second) at->second = true, next.push_back(d);
    }
  }
  auto put = all->getAccessor();
  for (const auto& c : out)
    if (!c.second) put.setValue(c.first, float(double(body3.getValue(c.first)) + under));
  const Manifold m = solidOf(*all);
  return m.IsEmpty() ? m : m.Simplify(h / 200);
}
// The same all round the piece: only where the surfaces of the two cross, so a long tube asks no
// more than its ends. lid: a lid of the body's, which is not there.
Manifold filletAt(const Manifold& body, uint32_t lid, const Manifold& piece, double r) {
  const Manifold own = piece.AsOriginal();
  const MeshGL64 g = (body ^ own).GetMeshGL64();
  std::vector<uint8_t> of(g.NumVert(), 0);
  std::vector<uint64_t> to(g.NumVert());
  for (size_t v = 0; v < to.size(); ++v) to[v] = v;
  for (size_t k = 0; k < g.mergeFromVert.size(); ++k) to[g.mergeFromVert[k]] = g.mergeToVert[k];
  for (size_t q = 0; q + 1 < g.runIndex.size() && q < g.runOriginalID.size(); ++q) {
    if (lid && g.runOriginalID[q] == lid) continue;
    for (size_t t = g.runIndex[q]; t < g.runIndex[q + 1]; ++t) of[to[g.triVerts[t]]] |= g.runOriginalID[q] == uint32_t(own.OriginalID()) ? 1 : 2;
  }
  // Places so near to each other that their rounds touch are one.
  const double cell = 3 * r + 1;
  std::map<std::array<int, 3>, Box> places;
  const auto corner = [&](uint64_t v) { return vec3(g.vertProperties[v * g.numProp], g.vertProperties[v * g.numProp + 1], g.vertProperties[v * g.numProp + 2]); };
  for (size_t t = 0; t < g.triVerts.size(); ++t) {
    const uint64_t a = to[g.triVerts[t]], b = to[g.triVerts[t / 3 * 3 + (t + 1) % 3]];
    if (of[a] != 3 || of[b] != 3) continue;
    const vec3 p = corner(a), e = corner(b) - p;
    const int n = int(std::ceil(std::sqrt(e.x * e.x + e.y * e.y + e.z * e.z) / cell * 2));
    for (int k = 0; k <= n; ++k) {
      const vec3 q = p + e * (n ? double(k) / n : 0.0);
      places[{int(std::floor(q.x / cell)), int(std::floor(q.y / cell)), int(std::floor(q.z / cell))}].Union(q);
    }
  }
  std::vector<Box> where;
  for (const auto& q : places) {
    Box b = q.second;
    for (size_t i = 0; i < where.size();) {
      const Box wide(where[i].min - vec3(cell), where[i].max + vec3(cell));
      if (!wide.DoesOverlap(b)) {
        ++i;
        continue;
      }
      b = b.Union(where[i]), where.erase(where.begin() + std::ptrdiff_t(i)), i = 0;
    }
    where.push_back(b);
  }
  std::vector<Manifold> made(where.size()), all;
  tbb::parallel_for(size_t(0), where.size(), [&](size_t i) { made[i] = filletIn(body, piece, where[i], r); });
  for (const Manifold& m : made)
    if (!m.IsEmpty()) all.push_back(m);
  return all.empty() ? Manifold() : Manifold::BatchBoolean(all, OpType::Add);
}

// The largest round a piece can carry: a circle that touches both ends on the piece as high up
// as it is big, so not more than the piece stands out of the body.
double roundFor(const Look& look, const Manifold& piece, double r) {
  const MeshGL64 g = piece.GetMeshGL64();
  const size_t n = g.NumVert(), step = std::max<size_t>(1, n / 1500);
  std::vector<double> out(n / step + 1, 0);
  tbb::parallel_for(size_t(0), out.size(), [&](size_t i) {
    const size_t v = i * step;
    if (v >= n) return;
    const V3 p{g.vertProperties[v * g.numProp], g.vertProperties[v * g.numProp + 1], g.vertProperties[v * g.numProp + 2]};
    if (look.skin || !look.wall(p, {0.31, 0.22, 0.925}).inside) out[i] = look.off(p);
  });
  return std::min(r, *std::max_element(out.begin(), out.end()));
}

// ------------------------------------------------------------ the change made

struct Made {
  Mesh mesh;
  int crumbs = 0;
  bool any = false;  // it left a face of its own
  std::vector<std::string> missed, loose, notes;
  std::vector<V3> fresh;  // the middles of its faces
  int shut = 0;           // hollows shut in over the tape
  std::vector<std::pair<Box, double>> hollows;  // surfaces with air inside that it left a face on, and how big they are
  std::vector<Box> lumps;  // pieces that hold on to nothing of the body (a hollow in a part is none)
  /** Whether a face it left lies in this box. */
  bool within(const Box& b) const {
    return std::any_of(fresh.begin(), fresh.end(), [&](const V3& p) { return b.Contains(vec3(p[0], p[1], p[2])); });
  }
};
void also(std::vector<std::string>& all, const std::vector<std::string>& more) {
  for (const std::string& s : more)
    if (std::find(all.begin(), all.end(), s) == all.end()) all.push_back(s);
}
// Where two round surfaces just miss each other an exact join can leave a closed scrap with
// next to nothing in it. Such dust of the change's own goes; what hung loose only by it holds.
// Returns how many hollows the change shut in under a spot of tape.
// Bits: Fill: a gap that the added pieces shut in between them is filled too. Layers: what was
// added is only the wall kept behind a cut, so any of it that holds on to nothing goes as well.
enum class Bits : uint8_t { Keep, Fill, Layers };
int dust(work::Done& d, const Tape& tape, bool turned, Made& m, Bits bits) {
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
    bool own = false, made = false;
    V3 o{0, 0, 0};
    Box box;
  };
  std::map<uint32_t, Lump> lumps;
  const auto at = [&](size_t t, size_t k) { const size_t v = size_t(d.mesh.idx[t * 3 + k]) * 3; return V3{d.mesh.pos[v], d.mesh.pos[v + 1], d.mesh.pos[v + 2]}; };
  for (size_t t = 0; t < F; ++t) {
    const auto put = lumps.try_emplace(root(d.mesh.idx[t * 3]));
    Lump& l = put.first->second;
    if (put.second) l.o = at(t, 0);
    (d.from[t] >= 0 ? l.own : l.made) = true;
    for (size_t k = 0; k < 3; ++k) l.box.Union(vec3(at(t, k)[0], at(t, k)[1], at(t, k)[2]));
    l.volume += dot(plus(at(t, 0), l.o, -1), cross(plus(at(t, 1), l.o, -1), plus(at(t, 2), l.o, -1))) / 6;
  }
  const auto over = [&](const Lump& l) {
    return std::any_of(tape.begin(), tape.end(), [&](const TapeSpot& s) { return Box(vec3(s.at[0], s.at[1], s.at[2]) - vec3(s.r + 0.1), vec3(s.at[0], s.at[1], s.at[2]) + vec3(s.r + 0.1)).Contains(l.box); });
  };
  const auto goes = [&](const Lump& l) { return !l.own && (std::fabs(l.volume) < 1e-3 || ((bits == Bits::Layers || (bits == Bits::Fill && l.volume * (turned ? -1 : 1) < 0)) && !over(l))); };
  int shut = 0;
  bool gone = false, loose = false;
  for (const auto& l : lumps) {
    const double v = (turned ? -1 : 1) * l.second.volume;
    if (l.second.made && v < -1e-3) {
      shut += over(l.second);
      if (l.second.own && !over(l.second)) m.hollows.push_back({l.second.box, -v});
    }
    if (l.second.own) continue;
    (goes(l.second) ? gone : loose) = true;
    if (!goes(l.second) && v > 0) m.lumps.push_back(l.second.box);
  }
  if (!gone) return shut;
  Mesh left;
  std::vector<int32_t> from;
  std::vector<int64_t> to(d.mesh.vertexCount(), -1);
  for (size_t t = 0; t < F; ++t) {
    const Lump& l = lumps.at(root(d.mesh.idx[t * 3]));
    if (goes(l)) continue;
    from.push_back(d.from[t]);
    for (size_t k = 0; k < 3; ++k) {
      const size_t v = d.mesh.idx[t * 3 + k];
      if (to[v] < 0) to[v] = 1;
      left.idx.push_back(uint32_t(v));
    }
  }
  int64_t n = 0;  // (the corners keep their order)
  for (size_t v = 0; v < to.size(); ++v)
    if (to[v] > 0) {
      to[v] = n++;
      for (size_t k = 0; k < 3; ++k) left.pos.push_back(d.mesh.pos[v * 3 + k]);
    }
  for (uint32_t& v : left.idx) v = uint32_t(to[v]);
  d.mesh = std::move(left), d.from = std::move(from);
  if (!loose) d.loose.clear();
  return shut;
}
Made madeOf(work::Done&& d, const Tape& tape, bool turned, Bits bits = Bits::Keep) {
  Made m;
  m.shut = dust(d, tape, turned, m, bits);
  for (size_t t = 0; t < d.from.size(); ++t) {
    if (d.from[t] >= 0) continue;
    V3 mid{0, 0, 0};
    for (size_t k = 0; k < 9; ++k) mid[k % 3] += double(d.mesh.pos[size_t(d.mesh.idx[t * 3 + k / 3]) * 3 + k % 3]) / 3;
    m.fresh.push_back(mid);
  }
  m.any = !m.fresh.empty();
  m.mesh = std::move(d.mesh), m.crumbs = d.crumbs, m.missed = std::move(d.missed), m.loose = std::move(d.loose), m.notes = std::move(d.notes);
  return m;
}

double lidOf(const Manifold& m, uint32_t lid) {
  const MeshGL64 g = m.GetMeshGL64();
  double area = 0;
  const auto at = [&](uint64_t v) { return V3{g.vertProperties[v * g.numProp], g.vertProperties[v * g.numProp + 1], g.vertProperties[v * g.numProp + 2]}; };
  for (size_t r = 0; r + 1 < g.runIndex.size() && r < g.runOriginalID.size(); ++r)
    if (g.runOriginalID[r] == lid)
      for (size_t t = g.runIndex[r]; t < g.runIndex[r + 1]; t += 3) {
        const V3 a = at(g.triVerts[t]);
        area += length(cross(plus(at(g.triVerts[t + 1]), a, -1), plus(at(g.triVerts[t + 2]), a, -1))) / 2;
      }
  return area;
}

// The change, on any body. What stands out of a single skin becomes one surface with it:
// what is behind the skin goes, and the skin under it opens. That needs a piece that comes
// out of the skin itself. One that goes through the open side (a roll bar in an open cockpit)
// or stands inside would lose what the lid shuts in, so there it stays whole, by itself.
Made change(const work::Body& body, const work::Change& c, const Tape& tape, Bits bits = Bits::Keep) {
  if (!body.anySkin() || c.adds.empty()) return madeOf(work::applyChange(body, c, tape), tape, body.turned, bits);
  std::vector<Box> where;
  for (const work::Named& n : c.adds) where.push_back(n.solid.BoundingBox());
  const Manifold taped = tape.empty() ? Manifold() : tapeSolid(tape, where);
  const double lids = lidOf(body.solid, body.lidId);
  work::Change rest = c;
  rest.adds.clear();
  work::FinishOptions how;
  Manifold now = body.solid;
  std::vector<std::pair<uint32_t, std::string>> names;
  std::vector<std::string> missed;
  for (const work::Named& n : c.adds) {
    Manifold m = n.solid.Simplify(c.tidy);
    if (!taped.IsEmpty()) m = m - taped;
    if (m.IsEmpty() || !(m.Volume() > 0)) {
      missed.push_back(n.name);
      continue;
    }
    m = m.AsOriginal();
    const Manifold with = body.solid + m;
    const double out = volumeOf(with) - volumeOf(body.solid);
    if (out < 1e-6 || std::fabs(lidOf(with, body.lidId) - lids) > 1e-6 * std::max(1.0, lids)) {
      rest.adds.push_back(n);
      continue;
    }
    now = now + m, how.parts.push_back(uint32_t(m.OriginalID())), names.emplace_back(uint32_t(m.OriginalID()), n.name);
  }
  if (names.empty()) return madeOf(work::applyChange(body, c, tape), tape, body.turned);
  Made made;
  {
    work::Done d = work::finish(body, now, how);
    for (const auto& n : names)
      if (std::count(d.apart.begin(), d.apart.end(), n.first)) d.loose.push_back(n.second);
    d.missed = missed;
    made = madeOf(std::move(d), tape, body.turned);
  }
  if (rest.adds.empty() && rest.pockets.empty() && rest.through.empty()) return made;
  const work::Body next = work::bodyOf(made.mesh);
  if (!next.ok()) throw StepError(next.why);
  Made last = madeOf(work::applyChange(next, rest, tape), tape, next.turned);
  last.any = last.any || made.any, last.crumbs += made.crumbs, last.shut = std::max(last.shut, made.shut);
  last.fresh.insert(last.fresh.end(), made.fresh.begin(), made.fresh.end());
  also(last.missed, made.missed), also(last.loose, made.loose), also(last.notes, made.notes);
  last.hollows.insert(last.hollows.end(), made.hollows.begin(), made.hollows.end());
  last.lumps.insert(last.lumps.end(), made.lumps.begin(), made.lumps.end());
  return last;
}

json wordsOf(const std::vector<std::string>& notes) {
  json out = json::array();
  for (const std::string& n : notes) out.push_back(n);
  return out;
}

// A name inside a sentence.
std::string inside(std::string name) {
  if (name.rfind("The ", 0) == 0) name[0] = 't';
  return name;
}

// Edges with more than two faces: there the surface only touches itself.
size_t touchesIn(const Mesh& m) {
  std::vector<uint64_t> edges(m.idx.size());
  for (size_t i = 0; i < edges.size(); ++i) {
    const uint32_t a = m.idx[i], b = m.idx[i / 3 * 3 + (i + 1) % 3];
    edges[i] = uint64_t(std::min(a, b)) << 32 | std::max(a, b);
  }
  tbb::parallel_sort(edges.begin(), edges.end());
  size_t n = 0;
  for (size_t i = 0, j = 0; i < edges.size(); i = j) {
    for (j = i; j < edges.size() && edges[j] == edges[i];) ++j;
    n += j - i > 2;
  }
  return n;
}
void tellTouches(const Mesh& was, const Mesh& now, std::vector<std::string>& notes) {
  const size_t a = touchesIn(now), b = a ? touchesIn(was) : 0;
  if (a > b) notes.push_back((a == b + 1 ? std::string("At one spot") : "At " + std::to_string(a - b) + " spots") + " the surface now only touches itself along a line. Change the size or the place a little if your slicer complains about it.");
}

// What the user is told of the pieces that were added: which hold on to nothing, or lie under the tape.
void tellAdded(const work::Body& body, const std::vector<work::Named>& adds, const Made& made, std::vector<std::string>& notes) {
  for (const work::Named& n : adds) {
    if (std::count(made.missed.begin(), made.missed.end(), n.name)) notes.push_back(made.within(n.solid.BoundingBox()) ? "A bit of " + inside(n.name) + " held on to nothing beside the masking tape, so it was left out." : n.name + " lies under the masking tape, or only that held it, so it was left out.");
    // (the inside of a hollow part is a surface of its own too, but nothing loose)
    const Box about(n.solid.BoundingBox().min - vec3(0.01), n.solid.BoundingBox().max + vec3(0.01));
    if (!std::count(made.loose.begin(), made.loose.end(), n.name) || std::none_of(made.lumps.begin(), made.lumps.end(), [&](const Box& b) { return about.DoesOverlap(b); })) continue;
    const bool meets = volumeOf(n.solid ^ body.solid) > 1e-9;
    if (!meets) notes.push_back(n.name + " does not reach the body: it stays a piece of its own. Move it onto the body.");
    else if (body.anySkin()) notes.push_back(n.name + " has no wall to join to, as the body is one thin skin there: it stays a piece of its own.");
    else notes.push_back("A part of " + inside(n.name) + " does not touch the body and hangs loose.");
  }
  Box all;
  for (const work::Named& n : adds) all = all.Union(n.solid.BoundingBox());
  double hollow = 0;
  for (const auto& h : made.hollows)
    if (Box(all.min - vec3(0.01), all.max + vec3(0.01)).Contains(h.first)) hollow += h.second;
  if (hollow > 0.05) {
    char s[32];
    std::snprintf(s, sizeof s, "%.1f", hollow);
    notes.push_back(std::string("A closed hollow of ") + s + " cubic mm is shut in between it and the body. Move it a little if you want it solid there.");
  }
  if (made.shut) notes.push_back("There is masking tape wholly under it: the body stays as it was there, with a hollow shut in over it. Take the tape off there, or move it.");
  if (!made.any && made.missed.empty()) notes.push_back("Nothing changed: it lies wholly inside the body. Move it out.");
}

// ------------------------------------------------------------ a layer kept behind a cut

// The surface under a frame, seen from z = from down.
struct Seen {
  double z = 0, thick = 0;
};
struct Surface {
  const Look& look;
  const Frame& f;
  double from, lowest;  // what lies under lowest is another wall
  Seen at(double x, double y, bool& found) const { return seenFrom(x, y, from, found); }
  Seen seenFrom(double x, double y, double z, bool& found) const {
    const Wall w = look.wall(f.at(x, y, z), f.down());
    if (w.inside) {
      // (the look started in the wall: its surface is behind it)
      const Wall up = look.wall(f.at(x, y, z), f.w);
      found = true;
      return {z + up.thick, up.thick + w.thick};
    }
    found = w.found() && z - w.t >= lowest;
    return found ? Seen{z - w.t, w.thick} : Seen{};
  }
};

// How deep a cut goes at a place of its frame, under the surface at z. lean: how much deeper a
// thing square to the surface is there, seen straight down.
using Deep = std::function<double(double x, double y, double z, double lean)>;

// A layer `keep` thick behind a cut: only where the wall is too thin for both. foot: the cut, in
// the frame. The layer reaches as far past it as it is thick. It starts in the wall, near its
// inside, and nowhere shows on the outside: where the surface jumps, to a ledge below, or ends,
// it stops.
Manifold layerBehind(const Manifold& body, Surface s, const CrossSection& foot, const Deep& deep, double deepest, double keep, const Manifold& cut) {
  if (s.look.skin || foot.IsEmpty() || !(keep > 0)) return Manifold();
  const CrossSection region = foot.Offset(keep, CrossSection::JoinType::Round);
  const double cell = std::min(cellOf(region), 0.25);
  s.lowest -= deepest + keep;  // (beside the cut the surface may lie lower, as at the car's edge)
  const manifold::Rect b = region.Bounds();
  // Only where there is a wall.
  const Manifold slab = Manifold::Cube(vec3(b.max.x - b.min.x, b.max.y - b.min.y, s.from + 1 - s.lowest)).Translate(vec3(b.min.x, b.min.y, s.lowest));
  const Manifold here = body ^ slab.Transform(s.f.toWorld());
  if (here.IsEmpty()) return Manifold();
  const CrossSection there = (CrossSection::NonZero(here.Transform(s.f.toLocal()).Project()) ^ region).Offset(-0.02, CrossSection::JoinType::Miter);
  if (there.IsEmpty() || !(there.Area() > 0)) return Manifold();
  // Beside the cut only the surface that goes on from it counts: not a lip that hangs over it,
  // nor the top of a wall that rises there.
  const Polygons rings = foot.ToPolygons();
  const auto nearest = [&](const vec2& p) {
    vec2 best = p;
    double least = kFar;
    bool in = false;
    for (const SimplePolygon& ring : rings)
      for (size_t i = 0; i < ring.size(); ++i) {
        const vec2 a = ring[i], c = ring[(i + 1) % ring.size()], e = c - a, q = p - a;
        if ((a.y > p.y) != (c.y > p.y) && p.x < a.x + e.x * q.y / e.y) in = !in;
        const double l = e.x * e.x + e.y * e.y, k = l > 0 ? std::clamp((q.x * e.x + q.y * e.y) / l, 0.0, 1.0) : 0;
        const vec2 at = a + e * k, o = p - at;
        const double far2 = o.x * o.x + o.y * o.y;
        if (far2 < least) least = far2, best = at;
      }
    return in ? p : best;
  };
  const auto any = [&](double x, double y, bool& found) { return nearestOf<Seen>(x, y, [&](double p, double q, bool& ok) { return s.at(p, q, ok); }, found); };
  // One place of the layer: the surface there, and the layer's own top and bottom.
  struct Place {
    double z = 0, hi = 0, lo = 0;
    bool found = false, thin = false;
  };
  const auto place = [&](double x, double y) {
    Place r;
    const vec2 p = nearest({x, y});
    bool found = false;
    Seen v = any(p.x, p.y, found);
    if (!found) v = s.seenFrom(p.x, p.y, s.from, found);
    if (!found) return r;
    const auto climb = [&](double dx, double dy) {  // (the gentler side, so that a jump beside the place does not count)
      const double g = 0.2;
      bool one = false, two = false;
      const double a = std::fabs(s.at(p.x + dx * g, p.y + dy * g, one).z - v.z) / g, c = std::fabs(s.at(p.x - dx * g, p.y - dy * g, two).z - v.z) / g;
      return one && two ? std::min(a, c) : one ? a : two ? c : 0;
    };
    const double cx = climb(1, 0), cy = climb(0, 1), lean = std::min(2.0, std::sqrt(1 + cx * cx + cy * cy)), d = deep(p.x, p.y, v.z, lean), k = keep * lean;
    if (p.x != x || p.y != y) {
      const Seen on = s.seenFrom(x, y, v.z + 2 * keep, found);
      if (!found || on.z < v.z - keep - 6 * std::hypot(x - p.x, y - p.y)) return r;  // (the surface ends there)
      if (on.z < v.z + 2 * keep + 1e-6) v = on;
    }
    r.found = true, r.z = v.z, r.thin = d > 0.005 && v.thick < d + k - 0.01;
    r.lo = v.z - std::max(d + k, 0.08);
    r.hi = std::min(std::max(v.z - v.thick + std::min(0.3, v.thick / 2), r.lo + 0.05), v.z - 0.02);
    return r;
  };
  const double tall = cell / 10;
  const MeshGL64 g = Manifold::Extrude(there.ToPolygons(), tall).RefineToLength(cell).GetMeshGL64();
  const size_t V = g.NumVert();
  const auto up = [&](uint64_t v) { return g.vertProperties[v * g.numProp + 2] > tall / 2; };
  std::vector<Place> at(V);
  tbb::parallel_for(size_t(0), V, [&](size_t v) {
    if (up(v)) at[v] = place(g.vertProperties[v * g.numProp], g.vertProperties[v * g.numProp + 1]);
  });
  std::vector<uint32_t> tris;
  for (size_t t = 0; t < g.triVerts.size(); t += 3) {
    const uint64_t a = g.triVerts[t], c = g.triVerts[t + 1], e = g.triVerts[t + 2];
    if (!up(a) || !up(c) || !up(e) || !at[a].found || !at[c].found || !at[e].found || !(at[a].thin || at[c].thin || at[e].thin)) continue;
    if (std::max({at[a].hi, at[c].hi, at[e].hi}) > std::min({at[a].z, at[c].z, at[e].z}) - 0.01) continue;
    tris.insert(tris.end(), {uint32_t(a), uint32_t(c), uint32_t(e)});
  }
  // Cells that hang on by a corner only would leave an edge with four faces: of the bunches of
  // cells round a corner the largest stays.
  for (bool again = true; again;) {
    again = false;
    std::map<uint32_t, std::vector<size_t>> round;
    for (size_t i = 0; i < tris.size(); ++i) round[tris[i]].push_back(i);
    std::vector<uint8_t> off(tris.size() / 3, 0);
    for (const auto& q : round) {
      // Bunches: from each cell on over the edges at this corner.
      const std::vector<size_t>& at1 = q.second;
      std::vector<size_t> bunch(at1.size());
      for (size_t i = 0; i < bunch.size(); ++i) bunch[i] = i;
      const auto next = [&](size_t i) { return tris[i / 3 * 3 + (i + 1) % 3]; };
      const auto prev = [&](size_t i) { return tris[i / 3 * 3 + (i + 2) % 3]; };
      for (size_t i = 0; i < at1.size(); ++i)
        for (size_t j = 0; j < at1.size(); ++j)
          if (i != j && next(at1[i]) == prev(at1[j]) && bunch[i] != bunch[j]) {
            const size_t from = bunch[j], to = bunch[i];
            for (size_t& b : bunch)
              if (b == from) b = to;
          }
      size_t best = bunch[0];
      for (const size_t b : bunch)
        if (std::count(bunch.begin(), bunch.end(), b) > std::count(bunch.begin(), bunch.end(), best)) best = b;
      for (size_t i = 0; i < at1.size(); ++i)
        if (bunch[i] != best) off[at1[i] / 3] = 1, again = true;
    }
    if (!again) break;
    std::vector<uint32_t> left;
    for (size_t t = 0; t < off.size(); ++t)
      if (!off[t]) left.insert(left.end(), tris.begin() + std::ptrdiff_t(t * 3), tris.begin() + std::ptrdiff_t(t * 3 + 3));
    tris = std::move(left);
  }
  if (tris.empty()) return Manifold();
  Manifold m = betweenSheets(tris, [&](uint32_t v) {
    const double x = g.vertProperties[size_t(v) * g.numProp], y = g.vertProperties[size_t(v) * g.numProp + 1];
    return std::array<V3, 2>{V3{x, y, at[v].hi}, V3{x, y, at[v].lo}};
  });
  if (m.Status() != Manifold::Error::NoError || m.IsEmpty()) return Manifold();
  m = m.Transform(s.f.toWorld());
  // What would show after all (nothing of the wall stands before it) comes off again,
  std::vector<Manifold> shows;
  for (const Manifold& q : (m - here).Decompose()) {
    const MeshGL64 c = q.GetMeshGL64();
    const size_t step = std::max<size_t>(1, c.NumVert() / 40);
    int before = 0, open = 0;
    for (size_t v = 0; v < c.NumVert(); v += step) {
      const Wall w = s.look.wall(plus({c.vertProperties[v * c.numProp], c.vertProperties[v * c.numProp + 1], c.vertProperties[v * c.numProp + 2]}, s.f.w, 1e-3), s.f.w);
      ++(w.found() ? before : open);
    }
    if (open > before) shows.push_back(q);
  }
  if (!shows.empty()) m = m - Manifold::BatchBoolean(shows, OpType::Add);
  // and only what holds on to a wall that stays is kept.
  std::vector<Manifold> bits = m.Decompose(), held;
  for (Manifold& q : bits) q = q.AsOriginal();
  const Box area = m.BoundingBox();
  const Manifold grip = (Manifold::BatchBoolean(bits, OpType::Add) ^ here) - (cut ^ Manifold::Cube(area.max - area.min + vec3(1)).Translate(area.min - vec3(0.5)));
  std::map<uint32_t, double> grips;  // (mm2 of each that stays in the wall)
  const MeshGL64 w = grip.GetMeshGL64();
  const auto corner = [&](size_t i) { const size_t v = size_t(w.triVerts[i]) * w.numProp; return V3{w.vertProperties[v], w.vertProperties[v + 1], w.vertProperties[v + 2]}; };
  for (size_t r = 0; r + 1 < w.runIndex.size() && r < w.runOriginalID.size(); ++r)
    for (size_t t = w.runIndex[r]; t < w.runIndex[r + 1]; t += 3) grips[w.runOriginalID[r]] += length(cross(plus(corner(t + 1), corner(t), -1), plus(corner(t + 2), corner(t), -1))) / 2;
  for (const Manifold& q : bits)
    if (const auto it = grips.find(uint32_t(q.OriginalID())); it != grips.end() && it->second > 0.01) held.push_back(q);
  return Manifold::BatchBoolean(held, OpType::Add);
}

// A piece cut only `deep` under the surface, and the layer behind it (empty: the wall is thick enough).
std::pair<Manifold, Manifold> pocketOf(const work::Body& body, const Look& look, const Piece& p, double deep, double keep) {
  const Surface s{look, p.f, p.top + 0.05, p.base};
  const CrossSection wide = p.foot.Offset(0.5, CrossSection::JoinType::Round);
  const Manifold limit = block(wide, cellOf(wide), [&](double x, double y) {
    bool found = false;
    const Seen v = nearestOf<Seen>(x, y, [&](double a, double b, bool& ok) { return s.at(a, b, ok); }, found);
    return found ? std::min(v.z - deep, p.top + 1) : p.top + 1;
  }, [&](double, double) { return p.top + 1.5; });
  const Manifold cut = (p.solid ^ limit).Transform(p.f.toWorld());
  if (look.skin || cut.IsEmpty()) return {cut, Manifold()};
  // How deep it really goes at a place: a duct's floor comes up to the surface.
  const MeshGL64 g = p.solid.GetMeshGL64();
  std::vector<float> pos(g.NumVert() * 3);
  for (size_t v = 0; v < g.NumVert(); ++v)
    for (size_t k = 0; k < 3; ++k) pos[v * 3 + k] = float(g.vertProperties[v * g.numProp + k]);
  const std::vector<uint32_t> idx(g.triVerts.begin(), g.triVerts.end());
  const RayCaster own(pos, idx);
  const auto reaches = [&](double x, double y, double z, double) {
    bool found = false;
    const double under = nearestOf<double>(x, y, [&](double a, double b, bool& ok) {
      const double t = own.first({a, b, p.bottom - 1}, {0, 0, 1});
      ok = std::isfinite(t);
      return ok ? p.bottom - 1 + t : 0;
    }, found);
    return found ? std::clamp(z - under, 0.0, deep) : deep;
  };
  return {cut, layerBehind(body.solid, s, p.foot, reaches, deep, keep, cut)};
}

// ------------------------------------------------------------ shapes

// A piece over an outline, its underside and its top each a flat face.
Manifold prism(const CrossSection& outline, const Height& bottom, const Height& top) {
  return Manifold::Extrude(outline.ToPolygons(), 1.0).Warp([&](vec3& p) { p.z = p.z > 0.5 ? top(p.x, p.y) : bottom(p.x, p.y); });
}

// Half the width of a NACA duct along its length, as the measured curve has it: a smooth line through its points.
double nacaHalf(double t) {
  static const std::array<double, 13> at{0.083, 0.158, 0.236, 0.312, 0.388, 0.464, 0.54, 0.616, 0.692, 0.768, 0.844, 0.92, 1};
  const double s = std::clamp(t, 0.0, 1.0) * 12;
  const int i = std::min(11, int(s));
  const double k = s - i, b = at[size_t(i)], c = at[size_t(i) + 1], a = i ? at[size_t(i) - 1] : 2 * b - c, d = i < 11 ? at[size_t(i) + 2] : 2 * c - b;
  return 0.5 * (2 * b + (c - a) * k + (2 * a - 5 * b + 4 * c - d) * k * k + (3 * b - a - 3 * c + d) * k * k * k);
}

// The shape as set, one or a pair, each drawn out down to the body when it is to sit on it.
std::vector<Piece> shapesOf(const json& p, const Look& look) {
  const std::string kind = word(p, "kind", ""), mode = word(p, "mode", "");
  if (kind != "box" && kind != "round" && kind != "wedge" && kind != "rbox" && kind != "naca") throw StepError("Choose a box, a round, a wedge, a rounded box or a NACA duct.");
  if (mode != "add" && mode != "cut") throw StepError("Choose whether the shape is added or cut.");
  const V3 at = three(p, "at", "Place the shape on the body first."), size = three(p, "size", "Give the shape a length, width and height between 0.2 and 500 mm.");
  for (const double s : size)
    if (!(s >= 0.2 && s <= 500)) throw StepError("Give the shape a length, width and height between 0.2 and 500 mm.");
  V3 turn{0, 0, 0};
  if (p.contains("turn") && !p["turn"].is_null()) turn = three(p, "turn", "The turn of the shape is damaged: set it again.");
  const double hx = size[0] / 2, hy = size[1] / 2, hz = size[2] / 2;
  SimplePolygon ring;
  const auto arc = [&](double cx, double cy, double rx, double ry, double from, double to, int steps, bool last) {
    for (int k = 0; k < steps + (last ? 1 : 0); ++k) {
      const double a = from + (to - from) * k / steps;
      ring.push_back({cx + rx * std::cos(a), cy + ry * std::sin(a)});
    }
  };
  if (kind == "round") arc(0, 0, hx, hy, 0, 2 * kPi, sidesOf(std::max(hx, hy), 48), false);
  else if (kind == "rbox") {
    const double r = std::max(0.0, std::min({num(p, "radius", std::min(hx, hy) * 0.3), hx, hy}) - 1e-3);
    const int n = std::max(8, sidesOf(std::max(r, 0.01), 32) / 4);
    if (r < 1e-3) ring = {{-hx, -hy}, {hx, -hy}, {hx, hy}, {-hx, hy}};
    else {
      const double x = hx - r, y = hy - r;
      arc(x, y, r, r, 0, kPi / 2, n, true), arc(-x, y, r, r, kPi / 2, kPi, n, true), arc(-x, -y, r, r, kPi, 1.5 * kPi, n, true), arc(x, -y, r, r, 1.5 * kPi, 2 * kPi, n, true);
    }
  } else if (kind == "naca") {
    const int n = 48;
    for (int i = 0; i <= n; ++i) ring.push_back({-hx + 2 * hx * i / n, -nacaHalf(double(i) / n) * hy});
    for (int i = n; i >= 0; --i) ring.push_back({-hx + 2 * hx * i / n, nacaHalf(double(i) / n) * hy});
  } else ring = {{-hx, -hy}, {hx, -hy}, {hx, hy}, {-hx, hy}};
  const CrossSection outline(ring);
  // The duct's floor runs from the top at its front down to the bottom at its mouth. The wedge
  // is sharp at its front and full height at the rear.
  const bool naca = kind == "naca", wedge = kind == "wedge";
  const double tip = 1e-4;  // (never quite without height, as two corners would lie in one)
  // As a pocket it is drawn down as far as the pocket is deep, whatever its own height.
  const double deep = mode == "cut" && (word(p, "cut", "through") == "pocket") ? std::max(0.0, num(p, "depth", 0.5)) : 0, mouth = std::max(hz, deep);
  const Height bottom = [=](double x, double) { return naca ? std::min(hz - tip, hz - (x + hx) / (2 * hx) * (hz + mouth)) : -hz - deep; };
  const Height top = [=](double x, double) { return wedge ? std::max(-hz + tip, -hz + (x + hx) / (2 * hx) * 2 * hz) : hz; };
  // Sitting on the surface: its base where it was placed (else its middle).
  const bool seated = mode == "add" && word(p, "seat", "half") == "surface";
  std::vector<Piece> out;
  for (int side = 0; side < (yes(p, "pair") ? 2 : 1); ++side) {
    Piece q;
    q.f = turnedFrame(turn[0], turn[1], turn[2], at);
    if (word(p, "seat", "half") == "surface") q.f.o = plus(q.f.o, q.f.w, hz);
    if (side) q.f = mirrored(q.f);
    q.name = side ? "The shape on the other side" : "The shape";
    q.foot = outline;
    q.solid = prism(outline, bottom, top);
    measured(q);
    q.base = -hz;
    if (seated) {
      const double gap = std::max(size[2], 3.0);
      seatDrawn(q, prism(outline, [=](double, double) { return -hz - gap - 2; }, top), bottom, naca ? gap + size[2] : gap, look);
    }
    out.push_back(std::move(q));
  }
  return out;
}

// ------------------------------------------------------------ tubes

// One stretch of tube along points that bend only gently, its ends flat.
Manifold stretchOf(const std::vector<V3>& path, double r, int sides) {
  const size_t n = path.size();
  MeshGL64 g;
  g.numProp = 3;
  V3 a{0, 0, 0};
  for (size_t i = 0; i < n; ++i) {
    const V3 t = unit(plus(path[std::min(n - 1, i + 1)], path[i ? i - 1 : 0], -1));
    if (!i) a = cross(t, std::fabs(t[2]) < 0.9 ? V3{0, 0, 1} : V3{1, 0, 0});
    a = unit(plus(a, t, -dot(a, t)));  // (carried on without a twist)
    const V3 b = cross(t, a);
    // (at a bend the tube stays as thick as it is)
    const double wide = i && i + 1 < n ? 1 / std::max(0.8, dot(t, unit(plus(path[i + 1], path[i], -1)))) : 1;
    const V3 bend = i && i + 1 < n ? unit(plus(unit(plus(path[i + 1], path[i], -1)), unit(plus(path[i], path[i - 1], -1)), -1)) : V3{0, 0, 0};
    for (int k = 0; k < sides; ++k) {
      const double q = 2 * kPi * k / sides;
      V3 d = plus(turned(a, std::cos(q) * r), b, std::sin(q) * r);
      d = plus(d, bend, dot(d, bend) * (wide - 1));
      const V3 p = plus(path[i], d);
      g.vertProperties.insert(g.vertProperties.end(), {p[0], p[1], p[2]});
    }
  }
  const auto id = [&](size_t i, int k) { return uint64_t(i * size_t(sides) + size_t(k % sides)); };
  for (size_t i = 0; i + 1 < n; ++i)
    for (int k = 0; k < sides; ++k) g.triVerts.insert(g.triVerts.end(), {id(i, k), id(i, k + 1), id(i + 1, k + 1), id(i, k), id(i + 1, k + 1), id(i + 1, k)});
  for (int k = 1; k + 1 < sides; ++k) g.triVerts.insert(g.triVerts.end(), {id(0, 0), id(0, k + 1), id(0, k), id(n - 1, 0), id(n - 1, k), id(n - 1, k + 1)});
  return Manifold(g);
}

std::vector<V3> tubePath(const json& p, double d) {
  const std::string view = word(p, "view", "");
  // The view's axes: across the picture, up it, into it (VIEW_AXES of the page).
  const std::array<size_t, 3> ax = view == "side" ? std::array<size_t, 3>{0, 2, 1} : view == "top" ? std::array<size_t, 3>{0, 1, 2} : std::array<size_t, 3>{1, 2, 0};
  if (view != "side" && view != "top" && view != "front") throw StepError("Choose the view the line is drawn in.");
  if (!p.contains("points") || !p["points"].is_array() || p["points"].size() < 2) throw StepError("A tube needs a line of at least 2 points.");
  if (!p.contains("depth") || !p["depth"].is_number()) throw StepError("Set where the tube lies.");
  std::vector<V3> at;
  for (const auto& q : p["points"]) {
    if (!q.is_array() || q.size() != 2 || !q[0].is_number() || !q[1].is_number()) throw StepError("The line is damaged: draw it again.");
    V3 v{0, 0, 0};
    v[ax[0]] = q[0].get<double>(), v[ax[1]] = q[1].get<double>(), v[ax[2]] = p["depth"].get<double>();
    if (at.empty() || length(plus(v, at.back(), -1)) > 1e-3) at.push_back(v);
  }
  if (at.size() < 2) throw StepError("A tube needs a line of at least 2 points.");
  if (!yes(p, "smooth") || at.size() < 3) return at;
  const double step = std::clamp(d * 0.4, 0.2, 1.0);
  std::vector<V3> out{at[0]};
  for (size_t i = 0; i + 1 < at.size(); ++i) {
    const V3 &a = at[i], &b = at[i + 1], &p0 = at[i ? i - 1 : 0], &p3 = at[std::min(at.size() - 1, i + 2)];
    const int n = std::max(1, int(std::ceil(length(plus(b, a, -1)) / step)));
    for (int k = 1; k <= n; ++k) {
      const double t = double(k) / n, t2 = t * t, t3 = t2 * t;
      V3 q;
      for (size_t c = 0; c < 3; ++c) q[c] = 0.5 * (2 * a[c] + (b[c] - p0[c]) * t + (2 * p0[c] - 5 * a[c] + 4 * b[c] - p3[c]) * t2 + (3 * a[c] - p0[c] - 3 * b[c] + p3[c]) * t3);
      out.push_back(q);
    }
  }
  return out;
}

// The tube as set, one or a pair. At a corner of the line two stretches meet in a ball.
std::vector<Piece> tubesOf(const json& p, const Look& look) {
  const std::string mode = word(p, "mode", "");
  if (mode != "add" && mode != "cut") throw StepError("Choose whether the tube is added or cut.");
  const double d = num(p, "diameter", 0), r = d / 2;
  if (!(d >= 0.2 && d <= 20)) throw StepError("Give the tube a diameter between 0.2 and 20 mm.");
  const std::vector<V3> line = tubePath(p, d);
  const int sides = sidesOf(r, 24);
  const bool rounded = yes(p, "round"), reach = yes(p, "reach");
  std::vector<Piece> out;
  for (int side = 0; side < (yes(p, "pair") ? 2 : 1); ++side) {
    std::vector<V3> path = line;
    if (side)
      for (V3& q : path) q[1] = -q[1];
    std::vector<Manifold> parts;
    // Each end on to the body: drawn out past its surface, and cut off again in the wall.
    std::array<Manifold, 2> beyond;
    std::array<bool, 2> met{false, false};
    if (reach)
      for (const int e : {0, 1}) {
        const V3 end = e ? path.back() : path.front(), dir = unit(plus(end, e ? path[path.size() - 2] : path[1], -1));
        const Wall w = look.wall(end, dir);
        if (!w.found() || w.inside || w.t > kReach) continue;
        const double most = w.t + 3 * r + 1, axis = w.t + into(look, w.thick);
        const Frame f = frameUp(turned(dir), end);
        const CrossSection wide = CrossSection::Circle(r + 0.4, manifold::CircularQuality{sides});
        const Manifold stop = block(wide, cellOf(wide), [&](double, double) { return -most - 2; }, [&](double x, double y) {
          const Wall c = look.wall(f.at(x, y, 0), dir);
          return c.found() && c.t <= most ? -(c.t + into(look, c.thick)) : -axis;
        });
        beyond[size_t(e)] = stop.Transform(f.toWorld()), met[size_t(e)] = true;
        const V3 further = plus(end, dir, most + 1);
        if (e) path.push_back(further);
        else path.insert(path.begin(), further);
      }
    // Stretches between the corners. A bend too tight for the tube is a row of corners.
    const auto ball = [&](const V3& c) { return Manifold::Sphere(r, manifold::CircularQuality{sides}).Translate(vec3(c[0], c[1], c[2])); };
    std::vector<V3> run{path[0]};
    for (size_t i = 1; i < path.size(); ++i) {
      const V3 in = plus(path[i], path[i - 1], -1);
      bool corner = i + 1 == path.size(), flat = false;
      if (!corner) {
        const V3 on = plus(path[i + 1], path[i], -1);
        const double turn = std::acos(std::clamp(dot(unit(in), unit(on)), -1.0, 1.0));
        flat = turn < 1e-6, corner = turn > 0.2 || std::min(length(in), length(on)) < 1.2 * r * 2 * std::tan(turn / 2);
      }
      if (!flat) run.push_back(path[i]);
      if (!corner) continue;
      parts.push_back(stretchOf(run, r, sides));
      if (i + 1 < path.size()) parts.push_back(ball(path[i]));
      run = {path[i]};
    }
    if (rounded) {
      if (!met[0]) parts.push_back(ball(path.front()));
      if (!met[1]) parts.push_back(ball(path.back()));
    }
    if (std::any_of(parts.begin(), parts.end(), [](const Manifold& m) { return m.Status() != Manifold::Error::NoError; })) throw StepError("The tube could not be made: the line folds back on itself. Draw it again.");
    Piece q;
    q.solid = parts.size() == 1 ? parts[0] : Manifold::BatchBoolean(parts, OpType::Add);
    for (const Manifold& b : beyond)
      if (!b.IsEmpty()) q.solid = q.solid - b;
    q.name = side ? "The tube on the other side" : "The tube";
    out.push_back(std::move(q));
  }
  return out;
}

// ------------------------------------------------------------ parts

// A part of the user's own, placed: the middle of its base at 0 first, then its size, its turn and its place.
std::vector<Piece> partsFor(const json& p, const Look& look, std::vector<std::string>& notes) {
  const std::string name = word(p, "name", "The part");
  if (!p.contains("mesh") || !p["mesh"].is_object()) throw StepError("The file of " + (name == "The part" ? "this part" : name) + " is missing. Load it again.");
  const json place = p.contains("place") && p["place"].is_object() ? p["place"] : json::object();
  Manifold m = closedOf(p["mesh"], name, notes);
  // (its place is told by its own corners, open or not)
  vec3 lo(kFar), hi(-kFar);
  {
    const auto& v = p["mesh"]["positions"];
    for (size_t i = 0; i < v.size(); ++i) {
      const double x = v[i].get<double>();
      lo[int(i % 3)] = std::min(lo[int(i % 3)], x), hi[int(i % 3)] = std::max(hi[int(i % 3)], x);
    }
  }
  const double scale = num(place, "scale", 1);
  if (!(scale > 0)) throw StepError("Give " + name + " a size above 0.");
  Frame f = turnedFrame(num(place, "rx", 0), num(place, "ry", 0), num(place, "rz", 0), {num(place, "x", 0), num(place, "y", 0), num(place, "z", 0)});
  m = m.Translate(vec3(-(lo.x + hi.x) / 2, -(lo.y + hi.y) / 2, -lo.z)).Scale(vec3(scale)).Transform(f.toWorld());
  const double fill = num(p, "fill", 0);
  std::vector<Piece> out;
  for (int side = 0; side < (yes(place, "pair") ? 2 : 1); ++side) {
    Piece q;
    q.solid = side ? m.Mirror(vec3(0, 1, 0)) : m;
    q.name = side ? name + " on the other side" : name;
    if (fill > 0) {
      measured(q);
      q.foot = CrossSection::NonZero(q.solid.Project());
      seatAny(q, fill, look);
    }
    out.push_back(std::move(q));
  }
  return out;
}

// Ready pieces, as they are.
std::vector<Piece> piecesOf(const json& p, const Look& look, std::vector<std::string>& notes) {
  std::vector<Piece> out;
  const json seat = p.value("seat", json()), pocket = p.value("pocket", json());
  for (const auto& m : p["pieces"]) {
    Piece q;
    q.name = p["pieces"].size() > 1 ? "Piece " + std::to_string(out.size() + 1) : "The piece";
    q.solid = closedOf(m, q.name, notes);
    const json& about = seat.is_object() ? seat : pocket;
    if (about.is_object()) {
      q.f = frameUp(turned(three(about, "dir", "The direction is damaged: make the step again.")));
      q.solid = q.solid.Transform(q.f.toLocal());
      measured(q);
      q.foot = CrossSection::NonZero(q.solid.Project());
      if (seat.is_object()) seatAny(q, num(seat, "maxGap", 3), look);
    }
    out.push_back(std::move(q));
  }
  if (out.empty()) throw StepError("There is no shape to add. Make the step again.");
  return out;
}

}  // namespace

StepOut applyAttach(const Mesh& mesh, const json& params, const Tape& tape) {
  // A part that stays its own print does not touch the body.
  if (params.contains("join") && !yes(params, "join", true)) {
    if (yes(params, "missing")) throw StepError("The file of " + word(params, "name", "this part") + " is missing. Load it again.");
    return {mesh, {{"separate", true}}};
  }
  std::vector<std::string> notes;
  const work::Body body = bodyFor(mesh);
  const Look look(body);
  std::vector<Piece> pieces;
  if (params.contains("pieces")) pieces = piecesOf(params, look, notes);
  else if (params.contains("part") || params.contains("mesh")) pieces = partsFor(params, look, notes);
  else if (params.contains("view")) pieces = tubesOf(params, look);
  else pieces = shapesOf(params, look);

  const json lining = params.value("pocket", json());
  const bool cut = word(params, "mode", "add") == "cut", pocket = cut && (lining.is_object() || word(params, "cut", "through") == "pocket");
  const double round = cut ? 0 : num(params, "fillet", 0);
  work::Change c;
  bool filled = false, rounded = false, kept = false;
  double size = 0;
  for (Piece& p : pieces) {
    if (p.solid.Status() != Manifold::Error::NoError || p.solid.IsEmpty()) throw StepError(p.name + " could not be made: change its size.");
    size += p.solid.Volume(), filled = filled || p.filled;
    if (pocket) {
      const json& how = lining.is_object() ? lining : params;
      auto made = pocketOf(body, look, p, num(how, "depth", 0.5), num(how, "minWall", 0.5));
      c.pockets.push_back({made.first, p.name});
      if (!made.second.IsEmpty()) c.adds.push_back({made.second, p.name + ", the wall behind it"}), kept = true;
      continue;
    }
    Manifold m = p.solid.Transform(p.f.toWorld());
    if (cut) {
      c.through.push_back({m, p.name});
      continue;
    }
    if (round > 0) {
      const double most = roundFor(look, m, round);
      if (most < round - 0.05) also(notes, {"The round is " + mm(most) + " and not " + mm(round) + ": more does not fit on a piece that stands out so little."});
      const Manifold f = most > 0.02 ? filletAt(body.solid, body.lidId, m, most) : Manifold();
      if (!f.IsEmpty()) m = m + f, rounded = true;
    }
    c.adds.push_back({m, p.name});
  }
  const std::vector<work::Named> cuts = pocket ? c.pockets : c.through;
  Made made = change(body, c, tape, cut ? (kept ? Bits::Layers : Bits::Keep) : params.contains("kind") || params.contains("view") ? Bits::Fill : Bits::Keep);
  if (made.mesh.idx.empty()) throw StepError("This would take away all of the body.");
  if (cut) {
    // What was cut nowhere: beside the body, or under the tape.
    size_t none = 0;
    std::string why;
    for (const work::Named& n : cuts) {
      if (!std::count(made.missed.begin(), made.missed.end(), n.name)) continue;
      const bool there = volumeOf(n.solid ^ body.solid) > 1e-9;
      why = n.name + (there ? " lies under the masking tape, so nothing is cut there." : " does not reach the body. Move it onto the body.");
      notes.push_back(why), ++none;
    }
    if (none == cuts.size()) throw StepError(why);
    if (kept) notes.push_back("The wall was too thin for the pocket: a layer of " + mm(num(lining.is_object() ? lining : params, "minWall", 0.5)) + " was kept behind it.");
  } else tellAdded(body, c.adds, made, notes);
  tellTouches(mesh, made.mesh, notes);
  also(notes, made.notes);
  const double grown = (volumeOf(made.mesh) - volumeOf(mesh)) * (body.turned ? -1 : 1);
  json info = {{"how", "solid"}, {"pieces", int(pieces.size())}, {"filled", filled}, {"rounded", rounded}, {"volume", grown}, {"crumbs", made.crumbs}, {"pieceVolume", size}, {"warnings", wordsOf(notes)}};
  if (params.contains("part")) info["joined"] = true;
  return {std::move(made.mesh), std::move(info)};
}

// ------------------------------------------------------------ Raise or sink
//
// The picked triangles first get a clean outline on the body (raisearea.cpp). With a hard edge the
// area is then an exact solid: from the surface out to `by` (or in to it), its sides square to
// the surface, its top an even distance from the panel. With a soft edge the surface itself moves,
// and the panel round the area follows over that edge. A sunk area keeps its wall: where the
// wall is too thin for it, its inside goes in as well, as one surface (raisearea.cpp, behindMove),
// and so does the face at the edge of a wall. An area picked through a wall holds both faces of
// it: only the outer one is moved. On large triangles the area is what was drawn, not the
// triangles that were red. Where solids would cross each other, the other ways are tried and
// the cleanest is taken.

namespace {

// The picked triangles, their corners made one.
struct Area {
  std::vector<V3> P, N, faces;  // corners, their facing (1 long), each triangle's facing (twice its size long)
  std::vector<uint32_t> T;
  size_t count() const { return T.size() / 3; }
  V3 middle(size_t f) const { return turned(plus(plus(P[T[f * 3]], P[T[f * 3 + 1]]), P[T[f * 3 + 2]]), 1.0 / 3); }
  void measure() {
    N.assign(P.size(), V3{0, 0, 0}), faces.assign(count(), V3{0, 0, 0});
    for (size_t f = 0; f < count(); ++f) {
      const V3 &p = P[T[f * 3]], &q = P[T[f * 3 + 1]], &r = P[T[f * 3 + 2]];
      faces[f] = cross(plus(q, p, -1), plus(r, p, -1));
      for (size_t k = 0; k < 3; ++k) N[T[f * 3 + k]] = plus(N[T[f * 3 + k]], faces[f]);
    }
    for (V3& n : N) n = unit(n);
  }
  /** Its triangles in space. */
  std::vector<V3> soup() const {
    std::vector<V3> s;
    for (const uint32_t v : T) s.push_back(P[v]);
    return s;
  }
  /** Some of its triangles, as an area of their own. */
  Area only(const std::vector<uint32_t>& some) const {
    Area a;
    std::vector<int64_t> to(P.size(), -1);
    for (const uint32_t f : some)
      for (size_t k = 0; k < 3; ++k) {
        const uint32_t v = T[size_t(f) * 3 + k];
        if (to[v] < 0) to[v] = int64_t(a.P.size()), a.P.push_back(P[v]);
        a.T.push_back(uint32_t(to[v]));
      }
    a.measure();
    return a;
  }
};
Area areaFrom(const std::vector<V3>& v) {
  Area a;
  std::map<std::array<long long, 3>, uint32_t> at;
  for (size_t i = 0; i + 2 < v.size(); i += 3) {
    std::array<uint32_t, 3> t{};
    for (size_t k = 0; k < 3; ++k) {
      const V3& p = v[i + k];
      const auto put = at.try_emplace({std::llround(p[0] * 1e6), std::llround(p[1] * 1e6), std::llround(p[2] * 1e6)}, uint32_t(a.P.size()));
      if (put.second) a.P.push_back(p);
      t[k] = put.first->second;
    }
    if (t[0] != t[1] && t[1] != t[2] && t[2] != t[0]) a.T.insert(a.T.end(), t.begin(), t.end());
  }
  a.measure();
  return a;
}

/** The picked triangles as the step has them: in space, or, in an old project, by their numbers. */
std::vector<V3> pickedIn(const json& params, const Mesh& mesh) {
  const char* const damaged = "The area is damaged. Remove the step and select the area again.";
  std::vector<V3> all;
  if (const auto v = params.find("area"); v != params.end() && v->is_array()) {
    if (!std::all_of(v->begin(), v->end(), [](const json& n) { return n.is_number() && std::isfinite(n.get<double>()); })) throw StepError(damaged);
    for (size_t i = 0; i + 8 < v->size(); i += 9)
      for (size_t k = 0; k < 9; k += 3) all.push_back({(*v)[i + k].get<double>(), (*v)[i + k + 1].get<double>(), (*v)[i + k + 2].get<double>()});
    return all;
  }
  const auto runs = params.find("faces");
  if (runs == params.end() || !runs->is_array()) throw StepError(damaged);
  if (!std::all_of(runs->begin(), runs->end(), [](const json& n) { return n.is_number() && n.get<double>() >= 0 && n.get<double>() < 4e9; })) throw StepError(damaged);
  for (size_t i = 0; i + 1 < runs->size(); i += 2) {
    const size_t from = size_t((*runs)[i].get<double>()), to = from + size_t((*runs)[i + 1].get<double>());
    if (to > mesh.faceCount()) throw StepError("The area does not fit the body any more, because an earlier step changed it. Remove this step and select the area again.");
    for (size_t t = from * 3; t < to * 3; ++t) all.push_back({mesh.pos[size_t(mesh.idx[t]) * 3], mesh.pos[size_t(mesh.idx[t]) * 3 + 1], mesh.pos[size_t(mesh.idx[t]) * 3 + 2]});
  }
  return all;
}

// What the user drew himself: strokes of the brush (places on the body, and how wide), and lines drawn
// round something on the screen (as a line in space, and where it was looked at from).
struct Drawn {
  struct Mark {
    std::vector<V3> at;  // the brush's middles, or the line's corners
    double r = 0;        // 0: a line
    V3 view{0, 0, -1}, eye{0, 0, 0}, u{1, 0, 0}, v{0, 1, 0};
    std::vector<vec2> flat;
    bool near1 = false, off = false, both = false;
    /** How far a place is inside of it. */
    double in(const V3& p) const {
      double least = kFar;
      if (r > 0) {
        for (size_t i = 0; i < at.size(); ++i) {
          const V3 d = plus(p, at[i], -1);
          least = std::min(least, dot(d, d));
          if (i == 0) continue;
          const V3 e = plus(at[i - 1], at[i], -1);
          const double l = dot(e, e);
          if (l <= 0 || l > 4 * r * r) continue;  // (it left the body in between)
          const V3 q = plus(d, e, -std::clamp(dot(d, e) / l, 0.0, 1.0));
          least = std::min(least, dot(q, q));
        }
        return r - std::sqrt(least);
      }
      double scale = 1;
      V3 q = plus(p, at[0], -1);
      if (near1) {
        const V3 d = plus(p, eye, -1), to = plus(at[0], eye, -1);
        const double deep = dot(d, view), t = dot(to, view) / std::max(deep, 1e-9);
        if (!(deep > 0)) return -1e3;
        q = plus(plus(eye, d, t), at[0], -1), scale = 1 / std::max(t, 1e-9);
      }
      const vec2 c(dot(q, u), dot(q, v));
      bool inside = false;
      for (size_t i = 0; i < flat.size(); ++i) {
        const vec2 a = flat[i], b = flat[(i + 1) % flat.size()], e = b - a, d = c - a;
        if ((a.y > c.y) != (b.y > c.y) && c.x < a.x + e.x * d.y / e.y) inside = !inside;
        const double l = e.x * e.x + e.y * e.y, k = l > 0 ? std::clamp((d.x * e.x + d.y * e.y) / l, 0.0, 1.0) : 0;
        const vec2 o = d - e * k;
        least = std::min(least, o.x * o.x + o.y * o.y);
      }
      return (inside ? 1 : -1) * std::sqrt(least) * scale;
    }
    double facing(const V3& c, const V3& n) const { return dot(n, near1 && !(r > 0) ? unit(plus(c, eye, -1)) : view); }
  };
  std::vector<Mark> marks;
  double edge = 0.05;  // a face looks at the user when it is turned no further from him than this
  static V3 across(const V3& p) { return {p[0], -p[1], p[2]}; }
  double in(const V3& p) const {
    double all = -1e3;
    for (const Mark& m : marks) {
      const double g = m.both ? std::max(m.in(p), m.in(across(p))) : m.in(p);
      all = m.off ? std::min(all, -g) : std::max(all, g);
    }
    return all;
  }
  bool looks(const V3& c, const V3& n) const {
    return std::any_of(marks.begin(), marks.end(), [&](const Mark& m) { return !m.off && (m.facing(c, n) <= edge || (m.both && m.facing(across(c), across(n)) <= edge)); });
  }
};
/** What the step says of it. (Anything that is not right there: nothing, and the triangles count.) */
Drawn drawnIn(const json& params) {
  Drawn all;
  const auto list = params.find("marks");
  if (list == params.end() || !list->is_array()) return all;
  const auto places = [](const json& m, const char* key) {
    std::vector<V3> out;
    const auto v = m.find(key);
    if (v == m.end() || !v->is_array() || v->size() % 3 || !std::all_of(v->begin(), v->end(), [](const json& n) { return n.is_number() && std::isfinite(n.get<double>()); })) return out;
    for (size_t i = 0; i + 2 < v->size(); i += 3) out.push_back({(*v)[i].get<double>(), (*v)[i + 1].get<double>(), (*v)[i + 2].get<double>()});
    return out;
  };
  for (const json& m : *list) {
    if (!m.is_object()) return {};
    Drawn::Mark k;
    k.r = num(m, "r", 0), k.off = yes(m, "off"), k.both = yes(m, "both"), k.at = places(m, k.r > 0 ? "at" : "line");
    const std::vector<V3> view = places(m, "view"), eye = places(m, "eye");
    if (view.size() != 1 || !(length(view[0]) > 0) || k.at.size() < (k.r > 0 ? 1u : 3u)) return {};
    k.view = unit(view[0]), k.near1 = eye.size() == 1;
    if (k.near1) k.eye = eye[0];
    const Frame f = frameUp(k.view);
    k.u = f.u, k.v = f.v;
    if (!(k.r > 0))
      for (const V3& p : k.at) k.flat.push_back(vec2(dot(plus(p, k.at[0], -1), k.u), dot(plus(p, k.at[0], -1), k.v)));
    all.marks.push_back(std::move(k));
  }
  return all;
}

/** The triangles of the body that a drawing touches, facing out; none when they are small along its outline: then those the user saw in red say it well enough. */
std::vector<V3> touchedBy(const Mesh& mesh, bool turned1, Drawn& drawn) {
  const size_t F = mesh.faceCount();
  std::vector<uint8_t> in(F, 0);  // 1 inside, 2 across the outline
  std::vector<double> size(F, 0), look1(F, 1);  // look1: how it is turned to the user
  const auto corner = [&](size_t f, size_t k) { const size_t v = size_t(mesh.idx[f * 3 + (turned1 && k ? 3 - k : k)]) * 3; return V3{mesh.pos[v], mesh.pos[v + 1], mesh.pos[v + 2]}; };
  tbb::parallel_for(size_t(0), F, [&](size_t f) {
    const V3 p = corner(f, 0), q = corner(f, 1), r = corner(f, 2), n = cross(plus(q, p, -1), plus(r, p, -1)), c = turned(plus(plus(p, q), r), 1.0 / 3);
    const double wide = std::max({length(plus(p, c, -1)), length(plus(q, c, -1)), length(plus(r, c, -1))}), mid = drawn.in(c);
    if (!(length(n) > 0) || !drawn.looks(c, unit(n))) return;
    if (mid < -3 * wide - 0.1) return;  // (seen at a slant a line lies nearer than it is)
    const int steps = std::clamp(int(std::ceil(wide * 2 / 0.4)), 1, 80);
    bool some = false, rest = false;
    for (int i = 0; i <= steps && !(some && rest); ++i)
      for (int k = 0; k <= steps - i && !(some && rest); ++k) (drawn.in(plus(plus(p, plus(q, p, -1), double(i) / steps), plus(r, p, -1), double(k) / steps)) > 0 ? some : rest) = true;
    in[f] = some ? rest ? 2 : 1 : 0, size[f] = std::sqrt(1.15 * length(n));
    for (const Drawn::Mark& m : drawn.marks)
      if (!m.off) look1[f] = std::min({look1[f], m.facing(c, unit(n)), m.both ? m.facing(Drawn::across(c), Drawn::across(unit(n))) : 1.0});
  });
  // What he sees at a very low angle only (the face at the edge of a wheel arch, the wall of the arch behind it) is not what
  // he meant, when there is more that looks at him.
  double well = 0, whole = 0;
  for (size_t f = 0; f < F; ++f)
    if (in[f]) whole += size[f] * size[f], well += look1[f] < -0.2 ? size[f] * size[f] : 0;
  if (well > 0.2 * whole) {
    drawn.edge = -0.2;
    for (size_t f = 0; f < F; ++f)
      if (look1[f] >= -0.2) in[f] = 0;
  }
  std::vector<double> teeth;
  double all = 0, sum = 0;
  for (size_t f = 0; f < F; ++f)
    if (in[f] == 2) teeth.push_back(size[f]), all += size[f];
  std::sort(teeth.begin(), teeth.end());
  double tooth = 0;
  for (const double t : teeth)
    if ((sum += t) >= all / 2) {
      tooth = t;
      break;
    }
  std::vector<V3> out;
  if (tooth > 0.6)
    for (size_t f = 0; f < F; ++f)
      for (size_t k = 0; k < 3 && in[f]; ++k) out.push_back(corner(f, k));
  return out;
}

// Part of an area that hangs together and faces one way, more or less.
struct Patch {
  std::vector<uint32_t> faces;
  V3 w{0, 0, 1};    // its middle facing
  double size = 0;  // mm2
  uint32_t part = 0;  // the piece of the area it is of
};
std::vector<Patch> patchesOf(const Area& a) {
  const size_t F = a.count();
  constexpr uint32_t kNone = 0xffffffffu;
  std::map<std::pair<uint32_t, uint32_t>, uint32_t> first;
  std::vector<std::vector<std::pair<uint32_t, double>>> next(F);  // the triangles beside one, and how long the edge is
  std::vector<uint32_t> part(F);
  for (size_t f = 0; f < F; ++f) part[f] = uint32_t(f);
  const auto root = [&](uint32_t f) {
    while (part[f] != f) f = part[f] = part[part[f]];
    return f;
  };
  std::vector<V3> facing(F);
  std::vector<uint32_t> order(F);
  for (size_t f = 0; f < F; ++f) {
    facing[f] = unit(a.faces[f]), order[f] = uint32_t(f);
    for (size_t k = 0; k < 3; ++k) {
      const uint32_t u = a.T[f * 3 + k], v = a.T[f * 3 + (k + 1) % 3];
      facing[f] = plus(facing[f], a.N[u]);
      const auto put = first.emplace(std::minmax(u, v), uint32_t(f));
      if (put.second) continue;
      const uint32_t g = put.first->second;
      const double l = length(plus(a.P[u], a.P[v], -1));
      next[f].push_back({g, l}), next[g].push_back({uint32_t(f), l}), part[root(uint32_t(f))] = root(g);
    }
    facing[f] = unit(facing[f]);
  }
  std::sort(order.begin(), order.end(), [&](uint32_t p, uint32_t q) { const double x = length(a.faces[p]), y = length(a.faces[q]); return x != y ? x > y : p < q; });
  // Grown from the largest triangle left, over all that faces within 60 degrees of the patch's middle.
  std::vector<uint32_t> of(F, kNone), mark(F, kNone);
  std::vector<Patch> all;
  uint32_t pass = 0;
  for (const uint32_t seed : order) {
    if (of[seed] != kNone) continue;
    V3 w = facing[seed];
    std::vector<uint32_t> got;
    for (int round = 0; round < 2; ++round, ++pass) {
      std::vector<uint32_t> now{seed};
      mark[seed] = pass;
      V3 sum{0, 0, 0};
      for (size_t i = 0; i < now.size(); ++i) {
        sum = plus(sum, a.faces[now[i]]);
        for (const auto& n : next[now[i]])
          if (of[n.first] == kNone && mark[n.first] != pass && dot(facing[n.first], w) > 0.5) mark[n.first] = pass, now.push_back(n.first);
      }
      got = std::move(now);
      if (length(sum) > 0 && dot(unit(sum), facing[seed]) > 0.5) w = unit(sum);
    }
    for (const uint32_t f : got) of[f] = uint32_t(all.size());
    Patch p;
    p.faces = std::move(got), p.part = root(seed);
    all.push_back(std::move(p));
  }
  const auto weigh = [&](Patch& p) {
    V3 sum{0, 0, 0};
    p.size = 0;
    for (const uint32_t f : p.faces) sum = plus(sum, a.faces[f]), p.size += length(a.faces[f]) / 2;
    if (length(sum) > 0) p.w = unit(sum);
  };
  for (Patch& p : all) weigh(p);
  // The flanks of small bumps and lines go with the patch round them.
  std::vector<uint32_t> little;
  for (uint32_t i = 0; i < all.size(); ++i)
    if (all[i].size < 1) little.push_back(i);
  std::sort(little.begin(), little.end(), [&](uint32_t p, uint32_t q) { return all[p].size != all[q].size ? all[p].size < all[q].size : p < q; });
  for (const uint32_t i : little) {
    if (all[i].size >= 1) continue;  // (it took others in)
    std::map<uint32_t, double> beside;
    for (const uint32_t f : all[i].faces)
      for (const auto& n : next[f])
        if (of[n.first] != i) beside[of[n.first]] += n.second;
    if (beside.empty()) continue;
    const uint32_t to = std::max_element(beside.begin(), beside.end(), [](const auto& p, const auto& q) { return p.second < q.second; })->first;
    for (const uint32_t f : all[i].faces) of[f] = to, all[to].faces.push_back(f);
    all[i].faces.clear(), all[i].size = 0;
    weigh(all[to]);
  }
  all.erase(std::remove_if(all.begin(), all.end(), [](const Patch& p) { return p.faces.empty(); }), all.end());
  std::stable_sort(all.begin(), all.end(), [](const Patch& p, const Patch& q) { return p.size > q.size; });
  return all;
}

// The flat copy of some triangles for looking at.
struct Sheet {
  std::vector<float> pos;
  std::vector<uint32_t> idx;
  std::unique_ptr<RayCaster> cast;
};
Sheet sheetOf(const Area& a, const std::vector<uint32_t>& faces, const Frame& f) {
  Sheet s;
  for (const uint32_t t : faces)
    for (size_t k = 0; k < 3; ++k) {
      const V3 p = plus(a.P[a.T[size_t(t) * 3 + k]], f.o, -1);
      s.idx.push_back(uint32_t(s.idx.size()));
      for (const V3& e : {f.u, f.v, f.w}) s.pos.push_back(float(dot(p, e)));
    }
  s.cast = std::make_unique<RayCaster>(s.pos, s.idx);
  return s;
}

// The area may hold both faces of one wall, as a brush goes through it. Which triangles to keep:
// all but those that lie on the inside then. (Empty: it holds no such pair.)
std::vector<uint32_t> outerOf(const Area& a, const std::vector<Patch>& patches, const Look& look) {
  if (look.skin || patches.size() < 2) return {};
  std::vector<uint32_t> every(a.count());
  for (size_t f = 0; f < every.size(); ++f) every[f] = uint32_t(f);
  const Sheet own = sheetOf(a, every, Frame{});
  struct Side {
    double sees = 0, paired = 0;
  };
  std::vector<Side> of(patches.size());
  tbb::parallel_for(size_t(0), patches.size(), [&](size_t i) {
    const Patch& p = patches[i];
    const size_t step = std::max<size_t>(1, p.faces.size() / 40);
    double n = 0;
    for (size_t k = 0; k < p.faces.size(); k += step, n += 1) {
      const V3 c = a.middle(p.faces[k]), out = unit(a.faces[p.faces[k]]);
      of[i].sees += look.sees(c, out);
      const Wall w = look.wall(plus(c, out, 0.1), turned(out));
      if (!w.found() || w.t > 0.2 || !(w.thick < 6)) continue;
      const double in = std::min(0.05, w.thick / 2);
      of[i].paired += std::fabs(own.cast->first(plus(c, out, -in), turned(out)) + in - w.thick) < 0.15 ? 1 : 0;
    }
    of[i].sees /= n, of[i].paired /= n;
  });
  double size = 0, paired = 0;
  std::map<uint32_t, std::pair<double, double>> parts;  // per piece of the area: what it sees, its size
  for (size_t i = 0; i < patches.size(); ++i) {
    size += patches[i].size, paired += patches[i].size * of[i].paired;
    auto& q = parts[patches[i].part];
    q.first += of[i].sees * patches[i].size, q.second += patches[i].size;
  }
  if (paired < 0.05 * size) return {};
  double best = 0;
  for (const auto& q : parts) best = std::max(best, q.second.first / q.second.second);
  std::vector<uint32_t> keep;
  for (size_t i = 0; i < patches.size(); ++i) {
    const auto& q = parts[patches[i].part];
    if (q.first / q.second < 0.5 * best || (of[i].paired > 0.5 && of[i].sees < 0.5 * best)) continue;
    keep.insert(keep.end(), patches[i].faces.begin(), patches[i].faces.end());
  }
  std::sort(keep.begin(), keep.end());
  return keep.size() < a.count() ? keep : std::vector<uint32_t>();
}

/** The faces of an area, up to the edges between them: on large triangles, whose corners say little about how the surface lies. */
std::vector<Patch> facesOf(const Area& a) {
  std::vector<Patch> patches;
  std::vector<uint32_t> up(a.count());
  for (uint32_t f = 0; f < up.size(); ++f) up[f] = f;
  const auto root = [&](uint32_t f) {
    while (up[f] != f) f = up[f] = up[up[f]];
    return f;
  };
  std::map<std::pair<uint32_t, uint32_t>, uint32_t> edge;
  for (uint32_t f = 0; f < a.count(); ++f)
    for (size_t k = 0; k < 3; ++k) {
      const auto put = edge.emplace(std::minmax(a.T[size_t(f) * 3 + k], a.T[size_t(f) * 3 + (k + 1) % 3]), f);
      if (const uint32_t g = put.first->second; !put.second && dot(unit(a.faces[f]), unit(a.faces[g])) > 0.86) up[root(f)] = root(g);
    }
  std::map<uint32_t, uint32_t> number;
  for (uint32_t f = 0; f < a.count(); ++f) {
    const auto put = number.emplace(root(f), uint32_t(patches.size()));
    if (put.second) patches.emplace_back(), patches.back().w = {0, 0, 0};
    Patch& p = patches[put.first->second];
    p.faces.push_back(f), p.w = plus(p.w, a.faces[f]), p.size += length(a.faces[f]) / 2;
  }
  for (Patch& p : patches) p.w = unit(p.w);
  return patches;
}
/**
 * The brush takes what does not face away: along a wheel arch or an opening also the face at the edge of the wall. That
 * goes along with the panel, in one piece, and does not move its own way (the opening would get smaller or larger).
 * Which triangles to keep. (Empty: it holds no such face, or nothing else.)
 */
std::vector<uint32_t> withoutRims(const Area& a, const std::vector<Patch>& patches, const Look& look) {
  constexpr double kPlate = 3.5;  // mm: thicker than this is no wall with an edge
  if (look.skin) return {};
  std::vector<uint32_t> of(a.count(), 0);
  for (uint32_t i = 0; i < patches.size(); ++i)
    for (const uint32_t f : patches[i].faces) of[f] = i;
  if (patches.size() < 2) return {};
  std::map<std::pair<uint32_t, uint32_t>, uint32_t> first;
  std::map<std::pair<uint32_t, uint32_t>, double> beside;  // mm of edge between two patches
  for (uint32_t f = 0; f < a.count(); ++f)
    for (size_t k = 0; k < 3; ++k) {
      const uint32_t u = a.T[size_t(f) * 3 + k], v = a.T[size_t(f) * 3 + (k + 1) % 3];
      const auto put = first.emplace(std::minmax(u, v), f);
      if (const uint32_t g = put.first->second; !put.second && of[g] != of[f]) beside[std::minmax(of[f], of[g])] += length(plus(a.P[u], a.P[v], -1));
    }
  std::vector<uint8_t> rim(patches.size(), 0);
  for (uint32_t i = 0; i < patches.size(); ++i) {
    // The panel beside it: the largest patch that shares a good bit of edge with it.
    double about = 0;
    for (const auto& b : beside)
      if (b.first.first == i || b.first.second == i) about += b.second;
    int64_t panel = -1;
    for (const auto& b : beside) {
      if (b.first.first != i && b.first.second != i) continue;
      const uint32_t j = b.first.first == i ? b.first.second : b.first.first;
      if (b.second > 0.2 * about && patches[j].size > patches[i].size && !rim[j] && (panel < 0 || patches[j].size > patches[size_t(panel)].size)) panel = j;
    }
    if (panel < 0) continue;
    const Patch& p = patches[i];
    const V3 w = patches[size_t(panel)].w;
    double yes1 = 0, all = 0;
    const size_t step = std::max<size_t>(1, p.faces.size() / 60);
    for (size_t k = 0; k < p.faces.size(); k += step) {
      const V3 n = unit(a.faces[p.faces[k]]), o = plus(a.middle(p.faces[k]), n, -0.06);
      const double size = length(a.faces[p.faces[k]]);
      all += size;
      if (std::fabs(dot(n, w)) > 0.6) continue;
      const V3 side = unit(plus(w, n, -dot(w, n)));
      const Wall up = look.wall(o, side), down = look.wall(o, turned(side)), in = look.wall(o, turned(n));
      if (!up.inside || !down.inside || !in.inside) continue;
      const double thick = up.thick + down.thick;
      yes1 += thick < kPlate && in.thick > 1.3 * thick ? size : 0;
    }
    rim[i] = yes1 > 0.5 * all ? 1 : 0;
  }
  std::vector<uint32_t> keep;
  for (uint32_t f = 0; f < a.count(); ++f)
    if (!rim[of[f]]) keep.push_back(f);
  return keep.size() < a.count() ? keep : std::vector<uint32_t>();
}

/** The part of a mesh in a box. old: which corner each of its corners was. */
Mesh within(const Mesh& m, const Box& box, std::vector<uint32_t>* old = nullptr) {
  Mesh out;
  std::unordered_map<uint32_t, uint32_t> to;
  for (size_t t = 0; t < m.idx.size(); t += 3) {
    Box b;
    for (size_t k = 0; k < 3; ++k) {
      const size_t v = size_t(m.idx[t + k]) * 3;
      b.Union(vec3(m.pos[v], m.pos[v + 1], m.pos[v + 2]));
    }
    if (!b.DoesOverlap(box)) continue;
    for (size_t k = 0; k < 3; ++k) {
      const uint32_t v = m.idx[t + k];
      const auto put = to.try_emplace(v, uint32_t(to.size()));
      if (put.second) {
        out.pos.insert(out.pos.end(), m.pos.begin() + std::ptrdiff_t(v) * 3, m.pos.begin() + std::ptrdiff_t(v) * 3 + 3);
        if (old) old->push_back(v);
      }
      out.idx.push_back(put.first->second);
    }
  }
  return out;
}
Box boxOf(const Area& a, double more) {
  Box b;
  for (const V3& p : a.P) b.Union(vec3(p[0], p[1], p[2]));
  return Box(b.min - vec3(more), b.max + vec3(more));
}

// What is left of the wall under a sunk area, looked at on the body as it came out. in: which way a place of it went.
struct Left {
  double thin = kFar;  // the thinnest it is, but for one hundredth of the area
  double open = 0, under = 0;  // shares of the area: where the wall is open, and where it is clearly thinner than asked
};
Left leftOf(const Look& look, const Mesh& now, bool inOut, const Area& a, const std::function<V3(const V3&)>& in, const std::vector<double>& at, double keep) {
  const Mesh here = within(now, boxOf(a, 12));
  const RayCaster ray(here.pos, here.idx);
  const MeshBVH close(here.pos, here.idx);
  std::vector<uint32_t> every(a.count());
  for (size_t f = 0; f < every.size(); ++f) every[f] = uint32_t(f);
  const Sheet own = sheetOf(a, every, Frame{});
  const auto facing = [&](int f) {
    const auto p = [&](size_t k) { const size_t v = size_t(here.idx[size_t(f) * 3 + k]) * 3; return V3{here.pos[v], here.pos[v + 1], here.pos[v + 2]}; };
    const V3 n = unit(cross(plus(p(1), p(0), -1), plus(p(2), p(0), -1)));
    return inOut ? turned(n) : n;
  };
  const size_t F = a.count(), step = std::max<size_t>(1, F / 800);
  std::mutex lock;
  Left l;
  double all = 0;
  std::vector<std::pair<double, double>> seen;  // how thick, and over how much
  // Triangles all over it: some of the small ones, each for as many, and every large one.
  std::vector<std::pair<size_t, double>> some;
  {
    double sum = 0;
    for (const V3& n : a.faces) sum += length(n);
    size_t count = 0;
    for (size_t f = 0; f < F; ++f)
      if (const double s = length(a.faces[f]); s > 0.002 * sum) some.push_back({f, s});
      else if (count++ % step == 0) some.push_back({f, s * double(step)});
  }
  tbb::parallel_for(size_t(0), some.size(), [&](size_t i) {
    const size_t f = some[i].first;
    const V3 n = unit(a.faces[f]), o = plus(a.middle(f), n, 0.05);
    const double was = look.wall(plus(a.middle(f), n, 0.1), turned(n)).thick, size = some[i].second, deep = (at[a.T[f * 3]] + at[a.T[f * 3 + 1]] + at[a.T[f * 3 + 2]]) / 3;
    if (deep < 0.02) return;
    if (const V3 w = unit(in(a.middle(f))); dot(w, w) > 0 && std::fabs(dot(w, n)) < 0.6) return;  // (the side of a panel line: it went along, not in)
    const RayCaster::Hit hit = ray.firstHit(o, turned(n));
    const double t = hit.t;
    if (!std::isfinite(was) || t < 0.05 + deep / 2) return;  // (under the tape it did not go in)
    // Open: nothing until behind the old inside and the layer there, and what lies there is the
    // inside. (Behind a lip or the side of a scoop is the outside again.)
    if (std::fabs(own.cast->first(plus(o, n, -0.1), turned(n)) + 0.05 - was) < 0.15) return;
    const bool open = t > 0.05 + std::max(was, deep) + std::max(1.0, 2 * keep);
    if (open) {
      if (look.sees(plus(a.middle(f), n, -was), turned(n)) >= 0.5 * look.sees(a.middle(f), n)) return;
      // (just beside the new surface, at the edge of the wall)
      if (const auto hit = close.closestPointToPoint(plus(a.middle(f), n, -deep), 0.3); hit && hit->distance < 0.3) return;
    }
    // (At an edge a look can pass by the new surface.)
    if (!open && t > 1.3 * deep + 0.2)
      if (const auto by1 = close.closestPointToPoint(plus(a.middle(f), n, -deep), 0.3); by1 && by1->distance < 0.3) return;
    double left = 0;
    if (!open) {
      // As thick as it is by the shortest way through, not the way it went in: the side of a soft edge leans. (The face at the edge of the wall is no other side.)
      const V3 q = plus(o, n, -t), out = facing(hit.face);
      if (dot(out, n) < 0.3) return;
      const Frame g = frameUp(out);
      left = kFar;
      for (int k = 0; k < (was < 6 ? 17 : 1); ++k) {
        const double lean = (k == 0 ? 0 : k < 9 ? 18 : 36) * kPi / 180, turn = k * kPi / 4;
        const V3 d = plus(plus(turned(turned(out), std::cos(lean)), g.u, std::sin(lean) * std::cos(turn)), g.v, std::sin(lean) * std::sin(turn));
        const RayCaster::Hit h = ray.firstHit(plus(q, d, 1e-4), d);
        if (h.face < 0) continue;
        if (dot(facing(h.face), out) < -0.5 && dot(facing(h.face), d) > 0) left = std::min(left, h.t + 1e-4);
      }
      if (!std::isfinite(left)) left = 100;  // (nothing behind it for a long way)
    }
    const std::lock_guard<std::mutex> hold(lock);
    all += size;
    if (open) l.open += size;
    else {
      if (left < 0.7 * std::min(keep, was)) l.under += size;
      seen.push_back({left, size});
    }
  });
  if (!(all > 0)) return l;
  std::sort(seen.begin(), seen.end());
  double sum = 0;
  for (size_t i = 0; i < seen.size() && sum <= 0.01 * all; ++i) sum += seen[i].second, l.thin = seen[i].first;
  l.open /= all, l.under /= all;
  return l;
}

/**
 * Whether the outside ends at a place of an outline, as at a wheel arch or an opening, and how far a cut can go on there before it
 * meets anything else (at most half a millimetre). out: along the surface, away from the area; w: out of the car. deep: how deep the cut goes. 0: it goes on.
 */
double pastEdge(const Look& look, const V3& c, const V3& out, const V3& w, double deep) {
  const auto falls = [&](double k) {
    const Wall down = look.wall(plus(plus(c, out, k), w, 0.4), turned(w));
    return !down.inside && (!down.found() || down.t > 0.4 + std::max(0.35, 0.5 * deep) + k);
  };
  if (!falls(0.15) && !falls(0.35)) return 0;  // (the edge may be broken a little)
  double room = kFar;
  for (const double h : {0.05, 0.5 * deep, 0.9 * deep}) {
    const Wall beside = look.wall(plus(plus(c, out, 0.03), w, -h), out);
    if (!beside.inside) room = std::min(room, beside.t);
  }
  return std::min(0.5, 0.6 * room);
}

/**
 * Where an area ends at the edge of the wall (a wheel arch, an opening) it goes on into the air there, in one piece,
 * so that a cut takes the whole edge along. hi, lo: of each corner, filled in for the new ones.
 */
Area pastEdges(const Area& area, const Look& look, std::vector<double>& hi, std::vector<double>& lo) {
  Area a = area;
  std::map<std::pair<uint32_t, uint32_t>, int> use;
  for (size_t i = 0; i < a.T.size(); ++i) ++use[std::minmax(a.T[i], a.T[i / 3 * 3 + (i + 1) % 3])];
  struct End {
    uint32_t p, q;
    V3 out;
    double on, l;
  };
  std::vector<End> ends;
  for (size_t i = 0; i < area.T.size(); ++i) {
    const uint32_t p = a.T[i], q = a.T[i / 3 * 3 + (i + 1) % 3], r = a.T[i / 3 * 3 + (i + 2) % 3];
    if (use.at(std::minmax(p, q)) != 1) continue;
    const V3 e = plus(a.P[q], a.P[p], -1), c = turned(plus(a.P[p], a.P[q]), 0.5), in = plus(a.P[r], c, -1), w = unit(plus(a.N[p], a.N[q]));
    V3 out = turned(unit(plus(in, unit(e), -dot(in, unit(e)))));
    out = unit(plus(out, w, -dot(out, w)));
    ends.push_back({p, q, out, 0, length(e)});
  }
  tbb::parallel_for(size_t(0), ends.size(), [&](size_t i) {
    End& e = ends[i];
    e.on = pastEdge(look, turned(plus(a.P[e.p], a.P[e.q]), 0.5), e.out, unit(plus(a.N[e.p], a.N[e.q])), std::max(-lo[e.p], -lo[e.q]));
  });
  // (a short stretch between two that go on goes on too)
  {
    std::map<uint32_t, std::vector<uint32_t>> at;
    for (uint32_t i = 0; i < ends.size(); ++i) at[ends[i].p].push_back(i), at[ends[i].q].push_back(i);
    std::vector<uint8_t> seen(ends.size(), 0);
    for (uint32_t i = 0; i < ends.size(); ++i) {
      if (seen[i] || ends[i].on > 0) continue;
      std::vector<uint32_t> run{i};
      seen[i] = 1;
      double l = 0, least = kFar;
      int met = 0;
      for (size_t k = 0; k < run.size(); ++k) {
        l += ends[run[k]].l;
        for (const uint32_t v : {ends[run[k]].p, ends[run[k]].q})
          for (const uint32_t j : at[v])
            if (ends[j].on > 0) ++met, least = std::min(least, ends[j].on);
            else if (!seen[j]) seen[j] = 1, run.push_back(j);
      }
      if (l < 1.5 && met >= 2)
        for (const uint32_t j : run) ends[j].on = -least;
    }
    for (End& e : ends) e.on = std::fabs(e.on);
    // (and evenly: the outline has short bits that look this way and that)
    for (int pass = 0; pass < 6; ++pass) {
      std::vector<End> now = ends;
      for (uint32_t i = 0; i < ends.size(); ++i) {
        if (!(ends[i].on > 0)) continue;
        V3 out = turned(ends[i].out, ends[i].l);
        double on = ends[i].on * ends[i].l, all = ends[i].l;
        for (const uint32_t v : {ends[i].p, ends[i].q})
          for (const uint32_t j : at[v])
            if (j != i && ends[j].on > 0 && dot(ends[j].out, ends[i].out) > -0.2) out = plus(out, ends[j].out, ends[j].l), on += ends[j].on * ends[j].l, all += ends[j].l;
        now[i].out = unit(out), now[i].on = on / std::max(all, 1e-12);
      }
      ends = std::move(now);
    }
  }
  // One place beyond each corner, for both edges that meet there.
  std::map<uint32_t, std::pair<V3, double>> sum;
  for (const End& e : ends)
    if (e.on > 0)
      for (const uint32_t v : {e.p, e.q}) {
        const auto put = sum.try_emplace(v, V3{0, 0, 0}, kFar);
        put.first->second.first = plus(put.first->second.first, e.out, std::max(e.l, 1e-6)), put.first->second.second = std::isfinite(put.first->second.second) ? (put.first->second.second + e.on) / 2 : e.on;
      }
  std::map<uint32_t, uint32_t> beyond;
  for (const auto& s : sum) {
    beyond[s.first] = uint32_t(a.P.size());
    a.P.push_back(plus(area.P[s.first], unit(s.second.first), s.second.second)), a.N.push_back(area.N[s.first]);
    hi.push_back(hi[s.first]), lo.push_back(lo[s.first]);
  }
  for (const End& e : ends)
    if (e.on > 0) {
      const uint32_t p1 = beyond.at(e.p), q1 = beyond.at(e.q);
      a.T.insert(a.T.end(), {e.p, p1, e.q, e.q, p1, q1});
    }
  const std::vector<V3> N = a.N;
  a.measure(), a.N = N;  // (each corner goes the way it did)
  return a;
}

/**
 * All the places an area passes when each corner goes from `lo` to `hi` along N. Over a sharp line in
 * the panel the far side can fold back through itself (the faces beside it are smaller than the way
 * they go), and the side of a groove can hang over: a triangle that does so is a block of its own,
 * a hair larger, so that nothing stays between it and those beside it.
 */
Manifold sweptOf(const Area& area, const std::vector<double>& hi, const std::vector<double>& lo) {
  constexpr double kSquare = 0.003, kUnder = -0.8;
  const std::vector<V3>&P = area.P, &N = area.N, &faces = area.faces;
  const std::vector<uint32_t>& T = area.T;
  const size_t V = P.size(), F = area.count();
  std::vector<uint32_t> sheet;
  std::vector<Manifold> some;
  const auto corners = [&](size_t f) {
    std::array<std::array<V3, 3>, 2> p;
    for (size_t k = 0; k < 3; ++k) {
      const uint32_t v = T[f * 3 + k];
      p[0][k] = plus(P[v], N[v], hi[v]), p[1][k] = plus(P[v], N[v], lo[v]);
    }
    return p;
  };
  std::vector<Manifold> each(F);
  std::vector<uint8_t> block1(F, 0);
  tbb::parallel_for(size_t(0), F, [&](size_t f) {
    const auto p = corners(f);
    const V3 out = plus(plus(N[T[f * 3]], N[T[f * 3 + 1]]), N[T[f * 3 + 2]]);
    if (dot(out, faces[f]) >= 0.03 * length(faces[f]) && std::none_of(p.begin(), p.end(), [&](const std::array<V3, 3>& q) { return dot(cross(plus(q[1], q[0], -1), plus(q[2], q[0], -1)), faces[f]) <= 0; })) return;
    block1[f] = 1;
    const double c = dot(out, faces[f]) / std::max(length(out) * length(faces[f]), 1e-12);
    if (std::fabs(c) < kSquare || c < kUnder) return;
    std::vector<vec3> all;
    const Frame flat = frameUp(plus(plus(N[T[f * 3]], N[T[f * 3 + 1]]), N[T[f * 3 + 2]]));
    for (const auto& q : p)
      for (const V3& c : q)
        for (const V3& e : {flat.u, flat.v})
          for (const double k : {-5e-4, 5e-4}) {
            const V3 at = plus(c, e, k);
            all.push_back(vec3(at[0], at[1], at[2]));
          }
    each[f] = Manifold::Hull(all);
  });
  for (size_t f = 0; f < F; ++f) {
    if (!block1[f]) sheet.insert(sheet.end(), T.begin() + std::ptrdiff_t(f * 3), T.begin() + std::ptrdiff_t(f * 3 + 3));
    else if (!each[f].IsEmpty() && each[f].Status() == Manifold::Error::NoError && each[f].Volume() > 0) some.push_back(each[f]);
  }
  if (!sheet.empty()) {
    const Manifold most = betweenSheets(sheet, [&](uint32_t v) { return std::array<V3, 2>{plus(P[v], N[v], hi[v]), plus(P[v], N[v], lo[v])}; });
    if (most.Status() != Manifold::Error::NoError) throw StepError("The area could not be moved as one piece. Select a smaller or a simpler area.");
    some.push_back(most);
  }
  // Where two bits of the area touch in a corner only, they would share an edge with four faces: a hair-thin rod joins them there.
  {
    std::map<std::pair<uint32_t, uint32_t>, int> use;
    for (size_t i = 0; i < T.size(); ++i) ++use[std::minmax(T[i], T[i / 3 * 3 + (i + 1) % 3])];
    std::vector<int> ends(V, 0);
    for (const auto& u : use)
      if (u.second == 1) ++ends[u.first.first], ++ends[u.first.second];
    // Some cars are put together of strips with a hairline between them. Where the area ends at one
    // and goes on behind it, a fin as thin as that would stay: a narrow block closes it.
    std::vector<float> pos;
    for (const V3& p : P)
      for (const double x : p) pos.push_back(float(x));
    const MeshBVH here(pos, T);
    for (size_t i = 0; i < T.size(); ++i) {
      const uint32_t p = T[i], q = T[i / 3 * 3 + (i + 1) % 3], r = T[i / 3 * 3 + (i + 2) % 3];
      if (use.at(std::minmax(p, q)) != 1) continue;
      const V3 e = unit(plus(P[q], P[p], -1)), c = turned(plus(P[p], P[q]), 0.5), in = plus(P[r], c, -1), out = unit(plus(in, e, -dot(in, e)));
      const auto hit = here.closestPointToPoint(plus(c, out, -0.02), 0.01);
      if (!(dot(out, out) > 0) || !hit || hit->distance > 5e-3) continue;
      std::vector<vec3> all;
      for (const uint32_t v : {p, q})
        for (const double h : {lo[v], hi[v]})
          for (const double k : {-6e-3, 1e-3}) {
            const V3 at = plus(plus(P[v], N[v], h), out, k);
            all.push_back(vec3(at[0], at[1], at[2]));
          }
      const Manifold strip = Manifold::Hull(all);
      if (strip.Status() == Manifold::Error::NoError && strip.Volume() > 0) some.push_back(strip);
    }
    for (size_t v = 0; v < V; ++v)
      if (ends[v] > 2) some.push_back(stretchOf({plus(P[v], N[v], lo[v] - 0.01), plus(P[v], N[v], hi[v] + 0.01)}, 0.02, 6));
  }
  return some.size() == 1 ? some[0] : Manifold::BatchBoolean(some, OpType::Add);
}
/** mm2 of the triangles in a box that go through another one there. */
double crossedIn(const Mesh& mesh, const Box& box) {
  const Mesh m = within(mesh, box);
  const std::vector<uint8_t> x = crossingTriangles(m.pos, m.idx);
  double size = 0;
  for (size_t t = 0; t < x.size(); ++t)
    if (x[t]) {
      const auto p = [&](size_t k) { const size_t v = size_t(m.idx[t * 3 + k]) * 3; return V3{m.pos[v], m.pos[v + 1], m.pos[v + 2]}; };
      size += length(cross(plus(p(1), p(0), -1), plus(p(2), p(0), -1))) / 2;
    }
  return size;
}

/**
 * The change made. Where the surface only touches itself along a line afterwards, a hair-thin rod
 * along that line joins it, and the change is made again with those.
 */
Made joined(const Mesh& mesh, const work::Body& body, work::Change c, const Tape& tape, Bits bits, const std::string& name) {
  Made made = change(body, c, tape, bits);
  for (int again = 0; again < 2; ++again) {
    const size_t now = touchesIn(made.mesh);
    if (!now || now <= touchesIn(mesh)) break;
    const Mesh& m = made.mesh;
    std::vector<std::pair<uint32_t, uint32_t>> edges(m.idx.size());
    for (size_t i = 0; i < edges.size(); ++i) edges[i] = std::minmax(m.idx[i], m.idx[i / 3 * 3 + (i + 1) % 3]);
    tbb::parallel_sort(edges.begin(), edges.end());
    std::vector<Manifold> rods;
    const auto at = [&](uint32_t v) { return V3{m.pos[size_t(v) * 3], m.pos[size_t(v) * 3 + 1], m.pos[size_t(v) * 3 + 2]}; };
    for (size_t i = 0, j = 0; i < edges.size() && rods.size() < 200; i = j) {
      for (j = i; j < edges.size() && edges[j] == edges[i];) ++j;
      if (j - i < 3) continue;
      const V3 a = at(edges[i].first), b = at(edges[i].second), e = unit(plus(b, a, -1));
      rods.push_back(stretchOf({plus(a, e, -0.02), plus(b, e, 0.02)}, 0.03 + 0.01 * again, 6));
    }
    if (rods.empty()) break;
    work::Change more = c;
    more.adds.push_back({Manifold::BatchBoolean(rods, OpType::Add), name + ", joined"});
    Made next = change(body, more, tape, bits);
    if (touchesIn(next.mesh) >= now) break;
    made = std::move(next), c = std::move(more);
  }
  return made;
}

// rims: what lies at the edge of the wall and was picked moves its own way too. (dropped: there was such a thing, and it did not.)
StepOut raiseOnce(const Mesh& mesh, const json& params, const Tape& tape, bool rims, bool& dropped) {
  const std::vector<V3> picked = pickedIn(params, mesh);
  const double by = num(params, "by", 0), a = std::fabs(by), soft = num(params, "soft", 0), keep = num(params, "minWall", 0.5);
  if (!(a > 0)) throw StepError("Enter how far the area goes out or in.");
  if (a > 50 || soft < 0 || soft > 100) throw StepError("Enter a distance up to 50 mm, and a soft edge from 0 to 100 mm.");
  const work::Body body = bodyFor(mesh);
  const Look look(body);
  std::vector<std::string> notes;
  if (areaFrom(picked).T.empty()) throw StepError("Select an area first.");
  const char* const gone = "The area does not lie on the body any more, because an earlier step changed it there. Remove this step and select the area again.";
  double lost = 0;
  Area area = areaFrom(raising::layOn(mesh, picked, lost));
  if (area.T.empty() || lost > 0.5) throw StepError(gone);
  if (lost > 0.03) notes.push_back("An earlier step changed the body under this area: only the part of it that is still there was moved.");
  // Which way is out: asked of the body, as the mesh the area was picked on may have been
  // inside out. And whether the area still lies on the body.
  {
    size_t out = 0, in = 0, off = 0;
    const size_t step = std::max<size_t>(1, area.count() / 200);
    for (size_t f = 0; f < area.count(); f += step) {
      const V3 n = unit(area.faces[f]), c = area.middle(f);
      const double front = look.wall(plus(c, n, 0.3), turned(n)).t, behind = look.wall(plus(c, n, -0.3), n).t;
      const bool one = std::fabs(front - 0.3) < 0.1, two = std::fabs(behind - 0.3) < 0.1;
      if (look.skin) one ? ++out : ++off;
      else if (one == two) one ? ++out : ++off;
      else ++(one ? out : in);
    }
    if (look.skin && body.turned) std::swap(out, in);
    if (off > out + in) throw StepError(gone);
    if (in > out) {
      for (size_t f = 0; f < area.count(); ++f) std::swap(area.T[f * 3 + 1], area.T[f * 3 + 2]);
      area.measure();
    }
  }
  // Drawn on large triangles: all of them that the drawing touches, not only those with their middle in it.
  Drawn drawn = drawnIn(params);
  if (!drawn.marks.empty()) {
    const std::vector<V3> all = touchedBy(mesh, body.turned, drawn);
    if (all.empty()) drawn.marks.clear();
    else area = areaFrom(all);
  }
  if (const std::vector<uint32_t> outer = outerOf(area, patchesOf(area), look); !outer.empty()) {
    area = area.only(outer);
    notes.push_back("The area held both sides of the wall: only its outer side was moved.");
  }
  if (!rims) {
    double size = 0;
    for (const V3& n : area.faces) size += length(n) / 2;
    const std::vector<uint32_t> panel = withoutRims(area, size > 1.5 * double(area.count()) ? facesOf(area) : patchesOf(area), look);
    if (!panel.empty()) area = area.only(panel), dropped = true;
  }
  stopPoint();
  double along = 0;
  const std::vector<V3> tidy = raising::tidyArea(mesh, body.turned, area.soup(), by, along, drawn.marks.empty() ? std::function<double(const V3&)>() : [&](const V3& p) { return drawn.in(p); },
                                                  [&](const V3& c, const V3& n) { return drawn.looks(c, n); });
  if (along > 1) notes.push_back("Small parts inside the area that were not selected went along with it, like a handle or a groove.");
  if (!tidy.empty()) area = areaFrom(tidy);
  const std::string name = "The area";
  // (A few small triangles that touch at a hairline or a handle's end are nothing to tell; over a whole panel a few more.)
  double wholeSize = 0;
  for (const V3& n : area.faces) wholeSize += length(n) / 2;
  const double tellCross = std::max(1.0, 0.003 * wholeSize);  // mm2
  const auto wallOf = [&](const Area& s) {  // how thick it is at each corner
    std::vector<double> wall(s.P.size(), kFar);
    tbb::parallel_for(size_t(0), wall.size(), [&](size_t v) { const V3 n = unit(s.N[v]); wall[v] = look.wall(plus(s.P[v], n, 0.1), turned(n)).thick; });
    return wall;
  };
  const raising::Thick thick = look.skin ? raising::Thick() : [&](const V3& p, const V3& in) { return look.wall(p, in).thick; };
  const auto tellKept = [&](std::vector<std::string>& notes) { notes.push_back("The wall was too thin for it: a layer of " + mm(keep) + " was kept behind the area."); };
  const auto tellLeft = [&](const Mesh& now, const Area& s, const std::vector<double>& deep, const std::function<V3(const V3&)>& in, std::vector<std::string>& notes) {
    // Looked at again as it came out: a deep fold can still ask more than there is.
    const Left l = leftOf(look, now, body.turned, s, in, deep, keep);
    const bool weak = l.open > 0.005 || l.under > 0.02;
    if (l.open > 0.005) notes.push_back("The wall is open now in places of the area. Sink it less deep, or choose a flatter area.");
    if (l.under > 0.02) notes.push_back((l.thin < 0.05 ? "There is hardly any wall left" : "The wall is only " + mm(l.thin) + " thick") + std::string(" in places of the area. Sink it less deep, or make the wall thicker first."));
    return weak;
  };
  const auto tapedOver = [] { return StepError("The area lies under the masking tape, so nothing changed. Take the tape off there first."); };
  const auto keptOf = [&](double pushed) { return pushed > 0.02 * wholeSize * keep; };  // (a solid car has no wall that could be too thin)
  struct Result {
    Mesh mesh;
    json info;
    double crossed = 0;  // mm2 more than there was
    bool weak = false;   // the wall is open or thin somewhere
    std::vector<std::string> notes;
  };

  const auto softly = [&](double wide, bool alone = false) {  // alone: what lies behind the outside stays
    Result r;
    r.notes = notes;
    std::vector<V3> way;
    std::function<V3(const V3&)> deep;
    std::vector<uint32_t> moving;
    double pushed = 0;
    Mesh now = raising::softMove(mesh, body.turned, area.soup(), by, wide, tape, way, deep, moving, alone ? raising::Thick() : thick, std::max(keep, 0.05), pushed);
    if (moving.empty()) {
      if (!tape.empty()) throw tapedOver();
      throw StepError("The area could not be moved. Select it again.");
    }
    stopPoint();
    // The surface that moves, as it was.
    Area sheet;
    {
      std::unordered_map<uint32_t, uint32_t> to;
      for (const uint32_t f : moving)
        for (size_t k = 0; k < 3; ++k) {
          const uint32_t v = now.idx[size_t(f) * 3 + (body.turned && k ? 3 - k : k)];
          const auto put = to.try_emplace(v, uint32_t(sheet.P.size()));
          if (put.second) sheet.P.push_back({now.pos[size_t(v) * 3], now.pos[size_t(v) * 3 + 1], now.pos[size_t(v) * 3 + 2]});
          sheet.T.push_back(put.first->second);
        }
      sheet.measure();
    }
    size_t whole = 0, part = 0;
    for (const V3& w : way) length(w) > 0.999 * a ? ++whole : length(w) > 1e-6 ? ++part : part;
    std::vector<double> depth;
    if (by < 0 && !look.skin) {
      depth.resize(sheet.P.size());
      tbb::parallel_for(size_t(0), depth.size(), [&](size_t v) { depth[v] = length(deep(sheet.P[v])); });
      if (keptOf(pushed)) tellKept(r.notes);
    }
    const Box near1 = boxOf(sheet, a * 1.6 + keep + 1);
    raising::moveAll(now, way, mesh.vertexCount());
    r.crossed = crossedIn(now, near1) - crossedIn(mesh, near1);
    if (r.crossed > tellCross) r.notes.push_back("The surface folds over itself in places of the area. Move it less far, or give it a wider soft edge.");
    if (by < 0 && !look.skin) r.weak = tellLeft(now, sheet, depth, deep, r.notes);
    const double grown = (volumeOf(now) - volumeOf(mesh)) * (body.turned ? -1 : 1);
    r.mesh = std::move(now);
    r.info = {{"how", "soft"}, {"moved", int(whole)}, {"blended", int(part)}, {"volume", grown}, {"crumbs", 0}, {"kept", keptOf(pushed)}, {"crossed", r.crossed}};
    return r;
  };

  const auto sharply = [&](bool alone = false) {
    Result r;
    r.notes = notes;
    const std::vector<V3>& P = area.P;
    std::vector<V3>& N = area.N;
    const size_t V = P.size();
    const std::vector<double> wall = wallOf(area), depth(V, a);
    // An even distance from every large face: at a crease the corner goes a little further.
    const std::function<V3(const V3&)> way = raising::wayOut(area.soup(), by);
    // The wall behind a sunk area first: its inside goes in as far as it must.
    Mesh prepared;
    double pushed = 0;
    if (by < 0 && !look.skin && keep > 0 && !alone) prepared = raising::wallBehind(mesh, body.turned, area.soup(), by, tape, thick, keep, pushed);
    const bool kept = keptOf(pushed);
    const work::Body ready = kept ? work::bodyOf(prepared) : work::Body();
    if (kept && !ready.ok()) throw StepError(ready.why);
    const Mesh& from = kept ? prepared : mesh;
    const work::Body& on = kept ? ready : body;
    if (kept) tellKept(r.notes);
    tbb::parallel_for(size_t(0), V, [&](size_t v) { N[v] = way(P[v]); });
    // How far the solid goes in under a raised area: not out of the wall behind it.
    std::vector<double> hi(V, by > 0 ? a : 0.2), lo(V, -a);
    if (by > 0)
      tbb::parallel_for(size_t(0), V, [&](size_t v) {
        lo[v] = -(std::isfinite(wall[v]) || look.skin ? into(look, wall[v], 0.2) : 0.05);
      });
    else
      tbb::parallel_for(size_t(0), V, [&](size_t v) {  // (no higher over the surface where something hangs over it: that comes down too)
        const V3 n = unit(N[v]);
        if (const Wall w = look.wall(plus(P[v], n, 0.02), n); w.found()) hi[v] = std::clamp(w.t / 2, 0.03, 0.2);
      });
    stopPoint();
    bool edge = false;  // the area ends at the edge of the wall somewhere
    Manifold moved;
    if (by < 0 && !look.skin) {
      const Area more = pastEdges(area, look, hi, lo);
      edge = more.P.size() > V, moved = sweptOf(more, hi, lo);
    } else moved = sweptOf(area, hi, lo);
    if (!tape.empty()) {
      // A spot of tape smaller than the area goes deep would be left as a cap in the air, and go as a
      // crumb: what is under it stays all the way down. And over tape no raised area closes: the place
      // over a spot stays free all the way up.
      std::vector<Manifold> posts;
      std::vector<float> pos;
      for (const V3& p : P)
        for (const double x : p) pos.push_back(float(x));
      const MeshBVH here(pos, area.T);
      for (const TapeSpot& t : tape) {
        if (by < 0 && t.r > 2 * a) continue;
        const auto hit = here.closestPointToPoint(t.at, t.r + a);
        if (!hit || hit->distance > t.r) continue;
        const Manifold ball = Manifold::Sphere(t.r + 0.02, manifold::CircularQuality{48}).Translate(vec3(t.at[0], t.at[1], t.at[2]));
        const V3 to = turned(way(hit->point), by < 0 ? -a : 1.05 * a + 0.05);
        posts.push_back(Manifold::Hull({ball, ball.Translate(vec3(to[0], to[1], to[2]))}));
      }
      if (!posts.empty()) moved = moved - Manifold::BatchBoolean(posts, OpType::Add);
      if (moved.IsEmpty() && !posts.empty()) throw tapedOver();
    }
    if (moved.IsEmpty() || !(moved.Volume() > 0)) throw StepError("The area could not be moved. Select it again.");

    work::Change c;
    if (by > 0) c.adds.push_back({moved, name});
    else c.pockets.push_back({moved, name});
    Made made = joined(from, on, c, tape, Bits::Keep, name);
    if (made.mesh.idx.empty()) throw StepError("This would take away all of the body.");
    if (by > 0) tellAdded(body, c.adds, made, r.notes);
    else if (std::count(made.missed.begin(), made.missed.end(), name)) throw tapedOver();
    if (by < 0 && !look.skin) r.weak = tellLeft(made.mesh, area, depth, way, r.notes);
    tellTouches(mesh, made.mesh, r.notes);
    const Box round1 = boxOf(area, a * 1.6 + keep + 1);
    r.crossed = crossedIn(made.mesh, round1) - crossedIn(mesh, round1);
    if (r.crossed > tellCross) r.notes.push_back("The surface crosses itself in places of the area. Move it less far, or choose a flatter area.");
    also(r.notes, made.notes);
    const double grown = (volumeOf(made.mesh) - volumeOf(mesh)) * (body.turned ? -1 : 1);
    r.mesh = std::move(made.mesh);
    r.info = {{"how", "exact"}, {"crossed", r.crossed}, {"moved", int(V)}, {"blended", 0}, {"volume", grown}, {"crumbs", made.crumbs}, {"kept", kept}, {"edge", edge}};
    return r;
  };

  const std::vector<V3> facing = area.N;  // (a hard edge fills in its own way out)
  Result best = soft > 0 ? softly(soft) : sharply();
  bool sides = false;
  // (Among small things that stand close together there is no wall, only their backs: those stay where they are then.)
  if (best.crossed > tellCross && !look.skin && (soft > 0 || best.info.value("kept", false))) {
    area.N = facing;
    stopPoint();
    if (Result other = soft > 0 ? softly(soft, true) : sharply(true); other.crossed < 0.5 * best.crossed && (best.weak || !other.weak)) best = std::move(other);
  }
  if (!(soft > 0) && best.crossed > (best.info.value("edge", false) ? 0.01 : tellCross)) {
    // Over a groove in a corner of the car the two sides of it run into each other as solids, and at the edge of the
    // wall a cut can leave fins. As one surface that moves neither happens: the sides of the step lean a little then.
    area.N = facing;
    stopPoint();
    Result other = softly(0.2);
    if (other.crossed < 0.5 * best.crossed) best = std::move(other), best.info["how"] = "steep", sides = true;
    if (sides) best.notes.push_back("The sides of the step lean a little, so that it stays clean over the lines of the car.");
  }
  best.info["warnings"] = wordsOf(best.notes), best.info["much"] = best.crossed > tellCross;
  return {std::move(best.mesh), std::move(best.info)};
}

}  // namespace

StepOut applyRaiseExact(const Mesh& mesh, const json& params, const Tape& tape) {
  const Stoppable yesStop;
  bool dropped = false, no = false;
  StepOut out = raiseOnce(mesh, params, tape, false, dropped);
  if (dropped && out.info.value("much", false)) {
    // (Over a narrow lip the face at its edge does better when it moves its own way.)
    stopPoint();
    StepOut other = raiseOnce(mesh, params, tape, true, no);
    if (other.info.value("crossed", 0.0) < 0.5 * out.info.value("crossed", 0.0)) out = std::move(other);
  }
  out.info.erase("much");
  return out;
}

// ------------------------------------------------------------ Interior
//
// A tray from x0 to x1 at a height, between the side walls: at every height of it the inside
// of the walls is measured on each side, so it fits walls that lean. Joined, it goes into the
// walls and never through them. As its own print it keeps a gap, is nowhere wider than below
// (so it goes in from underneath), rests on ledges on the walls, and lies beside the car.

namespace {

struct Sides {
  std::vector<double> x, z;
  double over = 0;      // mm: how far the highest height stands up over an opening's lower edge
  bool above = false;   // and whether there is a wall over it again (a window)
  // Per side (0: right, 1: left), height and place: the inside of the wall from the middle of the car, and how thick it is.
  std::array<std::vector<std::vector<double>>, 2> in, thick;
  std::vector<std::string> notes;
};

// The side walls' insides from x0 to x1 at some heights (the lowest first). top: how high the car is.
Sides sidesAt(const work::Body& body, const Look& look, double x0, double x1, std::vector<double> heights, double top) {
  Sides s;
  // (looked at further up too, for the wall above a window)
  const size_t asked = heights.size();
  if (asked > 2)
    while (heights.back() + 1 < top) heights.push_back(heights.back() + 1);
  s.z = heights;
  const int n = std::clamp(int(std::ceil((x1 - x0) / 0.5)), 2, 600);
  for (int i = 0; i <= n; ++i) s.x.push_back(x0 + (x1 - x0) * i / n);
  const size_t W = s.x.size();
  // Is the middle of the car free there, or solid?
  std::vector<uint8_t> solid(W, 0);
  std::array<std::vector<uint8_t>, 2> has;
  std::array<std::vector<std::vector<uint8_t>>, 2> met;
  for (size_t side = 0; side < 2; ++side) {
    const double to = side ? -1 : 1;
    s.in[side].assign(heights.size(), std::vector<double>(W, 0)), s.thick[side] = s.in[side];
    for (size_t k = 0; k < heights.size(); ++k) {
      std::vector<uint8_t> ok(W, 0);
      std::vector<double>& in = s.in[side][k];
      tbb::parallel_for(size_t(0), W, [&](size_t i) {
        const Wall w = look.wall({s.x[i], 0, heights[k]}, {0, to, 0});
        if (w.inside) {
          if (!k) solid[i] = 1;
          return;
        }
        if (w.found()) in[i] = w.t, s.thick[side][k][i] = w.thick, ok[i] = 1;
      });
      // A look out through a window or a door can meet a mirror or another part outside: too far out to be the wall.
      const std::vector<double> was = in;
      const std::vector<uint8_t> seen = ok;
      for (size_t i = 0; i < W; ++i) {
        if (!seen[i]) continue;
        std::vector<double> near;
        for (size_t j = i > 12 ? i - 12 : 0; j < std::min(W, i + 13); ++j)
          if (seen[j]) near.push_back(was[j]);
        std::nth_element(near.begin(), near.begin() + std::ptrdiff_t(near.size() / 2), near.end());
        if (was[i] > near[near.size() / 2] + 2 || was[i] < 1.3) ok[i] = 0;
      }
      met[side].push_back(ok);
      if (k) continue;
      has[side] = ok;
      // Places without a wall: straight on between their neighbours.
      if (std::count(ok.begin(), ok.end(), uint8_t(1)) < 2) continue;
      size_t last = W;
      for (size_t i = 0; i < W; ++i) {
        if (!ok[i]) continue;
        for (size_t j = last == W ? 0 : last + 1; j < i; ++j) in[j] = last == W ? in[i] : in[last] + (in[i] - in[last]) * double(j - last) / double(i - last);
        last = i;
      }
      for (size_t j = last + 1; j < W; ++j) in[j] = in[last];
    }
  }
  // An opening higher up: straight on from the wall below it to the wall above it, as the car's
  // side goes there. With nothing above it, on in the way the wall leans (never outwards).
  size_t stands = 0;
  for (size_t side = 0; side < 2; ++side)
    for (size_t i = 0; i < W; ++i) {
      std::vector<std::vector<double>>& in = s.in[side];
      const auto ok = [&](size_t k) { return !k || met[side][k][i]; };
      for (size_t k = 1; k < asked; ++k) {
        if (ok(k)) continue;
        size_t below = k - 1, above = k + 1;
        while (above < heights.size() && !(ok(above) && in[above][i] < in[below][i] + 1)) ++above;
        double lean = 0;
        if (above < heights.size()) lean = (in[above][i] - in[below][i]) / (heights[above] - heights[below]);
        else
          for (size_t j = below; j-- > 0;)
            if (ok(j) && heights[below] - heights[j] > 1.5) {
              lean = (in[below][i] - in[j][i]) / (heights[below] - heights[j]);
              break;
            }
        lean = std::clamp(lean, -2.0, above < heights.size() ? 0.5 : 0.0);
        size_t to = k;
        for (; to < asked && !ok(to); ++to) in[to][i] = std::max(1.0, in[below][i] + lean * (heights[to] - heights[below])), s.thick[side][to][i] = 0;
        if (has[side][i]) s.over = std::max(s.over, heights[to - 1] - heights[below]), s.above = s.above || above < heights.size(), ++stands;
        k = to - 1;
      }
    }
  if (double(stands) * (x1 - x0) / n < 1) s.over = 0;
  heights.resize(asked), s.z.resize(asked);
  for (size_t side = 0; side < 2; ++side) s.in[side].resize(asked), s.thick[side].resize(asked);
  const auto count = [](const std::vector<uint8_t>& v) { return size_t(std::count(v.begin(), v.end(), uint8_t(1))); };
  if (count(solid) * 2 > W && !body.anySkin()) throw StepError("The body is solid at that height, so there is no room for a tray. Make it hollow first (Shell, Hollow), or move the tray.");
  const size_t right = count(has[0]), left = count(has[1]);
  if (right < 2 && left < 2) throw StepError("No side walls at that height to fit a tray between. Move the tray up or down.");
  if (right < 2 || left < 2) throw StepError(std::string("No side wall on the ") + (right < 2 ? "right" : "left") + " at that height to hold the tray. Move the tray up or down.");
  // The tray runs from the first to the last place with a wall on both sides.
  size_t first = 0, last = W - 1;
  while (first < last && !(has[0][first] && has[1][first])) ++first;
  while (last > first && !(has[0][last] && has[1][last])) --last;
  if (last < first + 2) throw StepError("No side walls at that height to fit a tray between. Move the tray up or down.");
  const double cell = (x1 - x0) / n;
  if (double(first) * cell > 0.9) s.notes.push_back("No side walls at the front of the tray: it starts " + mm(double(first) * cell) + " further back.");
  if (double(W - 1 - last) * cell > 0.9) s.notes.push_back("No side walls at the back of the tray: it ends " + mm(double(W - 1 - last) * cell) + " sooner.");
  size_t open = 0;
  for (size_t i = first; i <= last; ++i) open += !(has[0][i] && has[1][i]);
  if (double(open) * cell > 0.9) s.notes.push_back("Over " + mm(double(open) * cell) + " of the tray there is an opening in the side at its height: the tray goes straight on there.");
  const auto trim = [&](std::vector<double>& v) { v = std::vector<double>(v.begin() + std::ptrdiff_t(first), v.begin() + std::ptrdiff_t(last + 1)); };
  for (size_t side = 0; side < 2; ++side)
    for (size_t k = 0; k < heights.size(); ++k) trim(s.in[side][k]), trim(s.thick[side][k]);
  trim(s.x);
  return s;
}

using Across = std::function<double(size_t side, size_t k, size_t i)>;
// A block between two sides that follow walls: over the places x and the heights z.
Manifold between(const std::vector<double>& x, const std::vector<double>& z, const Across& y) {
  const size_t W = x.size(), H = z.size();
  MeshGL64 g;
  g.numProp = 3;
  for (size_t side = 0; side < 2; ++side)
    for (size_t k = 0; k < H; ++k)
      for (size_t i = 0; i < W; ++i) g.vertProperties.insert(g.vertProperties.end(), {x[i], (side ? -1 : 1) * y(side, k, i), z[k]});
  const auto id = [&](size_t side, size_t k, size_t i) { return uint64_t((side * H + k) * W + i); };
  const auto quad = [&](uint64_t a, uint64_t b, uint64_t c, uint64_t d) { g.triVerts.insert(g.triVerts.end(), {a, b, c, a, c, d}); };
  for (size_t i = 0; i + 1 < W; ++i) {
    for (size_t k = 0; k + 1 < H; ++k) {
      quad(id(0, k, i), id(0, k + 1, i), id(0, k + 1, i + 1), id(0, k, i + 1));
      quad(id(1, k, i), id(1, k, i + 1), id(1, k + 1, i + 1), id(1, k + 1, i));
    }
    quad(id(0, 0, i), id(0, 0, i + 1), id(1, 0, i + 1), id(1, 0, i));
    quad(id(0, H - 1, i), id(1, H - 1, i), id(1, H - 1, i + 1), id(0, H - 1, i + 1));
  }
  for (size_t k = 0; k + 1 < H; ++k) {
    quad(id(0, k, 0), id(1, k, 0), id(1, k + 1, 0), id(0, k + 1, 0));
    quad(id(0, k, W - 1), id(0, k + 1, W - 1), id(1, k + 1, W - 1), id(1, k, W - 1));
  }
  Manifold m(g);
  if (m.Status() == Manifold::Error::NoError && m.Volume() < 0) {
    for (size_t t = 0; t < g.triVerts.size(); t += 3) std::swap(g.triVerts[t + 1], g.triVerts[t + 2]);
    m = Manifold(g);
  }
  return m;
}

// A block with its corners taken off: its middle, its size.
Manifold blunt(const V3& c, const V3& size) {
  const double x = size[0] / 2, y = size[1] / 2, k = std::min(x, y) * 0.35;
  const SimplePolygon ring{{-x + k, -y}, {x - k, -y}, {x, -y + k}, {x, y - k}, {x - k, y}, {-x + k, y}, {-x, y - k}, {-x, -y + k}};
  return Manifold::Extrude(Polygons{ring}, size[2]).Translate(vec3(c[0], c[1], c[2] - size[2] / 2));
}
Manifold rod(const V3& a, const V3& b, double r) { return stretchOf({a, b}, r, 16); }

}  // namespace

StepOut applyInteriorExact(const Mesh& mesh, const json& params, const Tape& tape) {
  const double x0 = num(params, "x0", 0), x1 = num(params, "x1", 0), z = num(params, "z", kFar), thick = num(params, "thick", 1), gap = std::max(0.0, num(params, "gap", 0.3)), tub = std::max(0.0, num(params, "tub", 0)), tubWall = std::max(0.4, num(params, "tubWall", 0.8));
  if (!std::isfinite(z)) throw StepError("Set the height of the tray.");
  if (!(x1 > x0)) throw StepError("The tray needs a start in front of its end.");
  if (!(thick > 0)) throw StepError("Enter the tray thickness.");
  const bool joined = word(params, "mount", "ledges") == "joined";
  const work::Body body = bodyFor(mesh);
  const Look look(body);

  // The tray, and the walls of the tub on it.
  std::vector<double> heights{z, z + thick};
  if (tub > 0)
    for (int k = 1, n = std::clamp(int(std::ceil(tub)), 1, 16); k <= n; ++k) heights.push_back(z + thick + tub * k / n);
  const Sides s = sidesAt(body, look, x0, x1, heights, boundsOf(mesh.pos).max[2]);
  std::vector<std::string> notes = s.notes;
  if (tub > 0 && s.over > 0.3) notes.push_back("The sides of the tub stand up to " + mm(s.over) + (s.above ? " into the side windows. Make them lower to keep the windows free." : " higher than the sides of the car. Make them lower if they should not show."));
  const Across edge = [&](size_t side, size_t k, size_t i) {
    if (joined) return s.in[side][k][i] + (look.skin ? 0 : std::min(0.5, s.thick[side][k][i] / 2));
    double least = kFar;  // (nowhere wider than below: it has to go in from underneath)
    for (size_t j = 0; j <= k; ++j) least = std::min(least, s.in[side][j][i]);
    return least - gap;
  };
  for (size_t i = 0; i < s.x.size(); ++i)
    if (edge(0, heights.size() - 1, i) + edge(1, heights.size() - 1, i) < (tub > 0 ? 2 * tubWall + 1 : 1)) throw StepError("The walls stand too close together there for a tray. Move the tray, or make its sides lower.");
  Manifold tray = between(s.x, heights, edge);
  if (tray.Status() != Manifold::Error::NoError || !(tray.Volume() > 0)) throw StepError("The tray could not be made there. Move it a little.");
  double floor = 0;
  for (size_t i = 0; i + 1 < s.x.size(); ++i) floor += (s.x[i + 1] - s.x[i]) * (edge(0, 0, i) + edge(1, 0, i) + edge(0, 0, i + 1) + edge(1, 0, i + 1)) / 2;
  if (tub > 0) {
    const double front = s.x.front() + tubWall, rear = s.x.back() - tubWall;
    if (rear - front < 1) throw StepError("The tray is too short for sides. Make it longer, or leave the sides out.");
    // Its room: as far in from the walls all round.
    std::vector<double> x{front}, up(heights.begin() + 1, heights.end());
    for (const double v : s.x)
      if (v > front + 0.05 && v < rear - 0.05) x.push_back(v);
    x.push_back(rear), up.push_back(heights.back() + 1);
    const Manifold room = between(x, up, [&](size_t side, size_t k, size_t i) {
      const size_t j = size_t(std::upper_bound(s.x.begin(), s.x.end(), x[i]) - s.x.begin()), b = std::min(j, s.x.size() - 1), a = b ? b - 1 : 0, h = std::min(k + 1, heights.size() - 1);
      const double t = b > a ? std::clamp((x[i] - s.x[a]) / (s.x[b] - s.x[a]), 0.0, 1.0) : 0;
      const auto wall = [&](size_t q) { return joined ? s.in[side][h][q] : edge(side, h, q); };
      return wall(a) * (1 - t) + wall(b) * t - tubWall;
    });
    tray = tray - room;
  }

  // The driver on it, and his wheel.
  if (yes(params, "driver", true)) {
    const double h = num(params, "helmet", 7), top = z + thick, sink = std::min(0.3, thick / 2);
    if (!(h >= 1 && h <= 60)) throw StepError("Give the helmet a size between 1 and 60 mm.");
    const double x = s.x.front() + (s.x.back() - s.x.front()) * std::clamp(num(params, "seat", 0.55), 0.0, 1.0);
    const std::string where = word(params, "side", "left");
    const size_t i = size_t(std::min_element(s.x.begin(), s.x.end(), [&](double a, double b) { return std::fabs(a - x) < std::fabs(b - x); }) - s.x.begin()), side = where == "right" ? 0 : 1;
    const double to = side ? -1 : 1, body3 = h * 1.5, wide = h * 1.15, inner = tub > 0 ? edge(side, heights.size() - 1, i) - tubWall : kFar;
    double y = where == "centre" ? 0 : edge(side, 1, i) * 0.45;
    // His shoulders clear the wall, if there is room for it.
    double room = inner;
    for (const double up : {body3 * 0.4, body3 - h * 0.15})
      for (const double along : {-0.35, 0.1, 0.55}) {
        const Wall w = look.wall({x + h * along, 0, top + up}, {0, to, 0});
        if (w.found() && !w.inside) room = std::min(room, w.t);
      }
    const double most = room - wide - 0.3;
    if (y > most && where != "centre") {
      const double was = y;
      y = std::max(0.0, most);
      if (was - y > 0.05) notes.push_back("The driver sits " + mm(was - y) + " nearer to the middle, so that his shoulders clear the wall.");
    }
    if (most < 0) notes.push_back("The driver is wider than the room beside him: make the helmet smaller.");
    const double at = to * y;
    std::vector<Manifold> all{tray};
    all.push_back(blunt({x + h * 0.1, at, top + (body3 - sink) / 2}, {h * 1.1, h * 1.9, body3 + sink}));
    all.push_back(blunt({x + h * 0.1, at, top + body3 - h * 0.15}, {h * 0.9, h * 2.3, h * 0.45}));
    const V3 head{x - h * 0.05, at, top + body3 + h * 0.42};
    all.push_back(Manifold::Sphere(h / 2, manifold::CircularQuality{sidesOf(h / 2, 32)}).Translate(vec3(head[0], head[1], head[2])));
    if (yes(params, "wheel", true)) {
      // It leans back, its top against his chest; the column carries it, on three spokes.
      const double R = h * 0.62, t = h * 0.09, lean = 25 * kPi / 180;
      const V3 c{x - h * 0.62, at, top + body3 * 0.62}, up{std::sin(lean), 0, std::cos(lean)}, out{std::cos(lean), 0, -std::sin(lean)};
      manifold::mat3x4 T;
      T[0] = vec3(up[0], up[1], up[2]), T[1] = vec3(0, 1, 0), T[2] = vec3(out[0], out[1], out[2]), T[3] = vec3(c[0], c[1], c[2]);
      all.push_back(Manifold::Revolve(CrossSection::Circle(t, manifold::CircularQuality{16}).Translate(vec2(R, 0)).ToPolygons(), manifold::CircularQuality{40}).Transform(T));
      all.push_back(rod(plus(c, {0, 1, 0}, -R), plus(c, {0, 1, 0}, R), t * 0.8)), all.push_back(rod(c, plus(c, up, -R), t * 0.8));
      all.push_back(blunt({c[0], at, (top - sink + c[2]) / 2}, {h * 0.16, h * 0.16, c[2] - top + sink}));
    }
    tray = Manifold::BatchBoolean(all, OpType::Add);
    const Wall roof = look.wall({head[0], head[1], top + 0.01}, {0, 0, 1});
    if (roof.found() && roof.t < head[2] + h / 2 + 0.3 - top) notes.push_back("The helmet touches the roof: make it smaller or lower the tray.");
  }

  // Tape on the inside of a wall counts here. A spot on the outside covers the outside only, which nothing here comes near.
  Tape inner;
  for (const TapeSpot& t : tape) {
    const Wall w = look.wall({t.at[0], t.at[1] - (t.at[1] > 0 ? 0.05 : -0.05), t.at[2]}, {0, t.at[1] > 0 ? -1.0 : 1.0, 0});
    if (!look.skin && !w.inside) inner.push_back(t);
  }

  work::Change c;
  if (joined) c.adds.push_back({tray, "The tray"});
  else {
    // Two ledges a side, a fifth in from each end, just under the tray's edge.
    for (const double f : {0.2, 0.8})
      for (const size_t side : {size_t(0), size_t(1)}) {
        const std::string name = std::string("The ledge at the ") + (f < 0.5 ? "front" : "back") + (side ? " on the left" : " on the right");
        const double mid = s.x.front() + (s.x.back() - s.x.front()) * f;
        std::vector<double> x, up{z - 1.2, z};
        std::vector<std::vector<double>> out(2);
        double from = kFar;
        bool wall = true;
        for (int i = 0; i <= 8; ++i) {
          x.push_back(mid - 2 + i * 0.5);
          for (size_t k = 0; k < 2; ++k) {
            const Wall w = look.wall({x.back(), 0, up[k] - 0.02}, {0, side ? -1.0 : 1.0, 0});
            wall = wall && w.found() && !w.inside && w.t > gap + 2;
            out[k].push_back(w.t + (look.skin ? 0 : std::min(0.5, w.thick / 2))), from = std::min(from, w.t - gap - 1.5);
          }
        }
        if (!wall) {
          notes.push_back("No wall for " + inside(name) + ".");
          continue;
        }
        const Manifold m = between(x, up, [&](size_t q, size_t k, size_t i) { return q == side ? out[k][i] : -from; });
        if (m.Status() == Manifold::Error::NoError && m.Volume() > 0) c.adds.push_back({m, name});
      }
  }
  Made made;
  if (c.adds.empty()) made.mesh = mesh, made.any = true;
  else made = madeOf(work::applyChange(body, c, inner), inner, body.turned);
  tellAdded(body, c.adds, made, notes);
  if (!joined) {
    // It fits between the walls, but a post or a cross wall can stand in its way.
    if (!look.skin) {
      const Manifold in = tray ^ body.solid;
      if (volumeOf(in) > 0.02) {
        const std::vector<Manifold> parts = (tray - body.solid).Decompose();
        const auto main = std::max_element(parts.begin(), parts.end(), [](const Manifold& a, const Manifold& b) { return a.Volume() < b.Volume(); });
        if (main == parts.end() || main->Volume() < 1) throw StepError("The tray lies wholly in the body there. Move it.");
        tray = *main;
        notes.push_back("Something of the body stands in the way of the tray, and was cut out of the tray. Move the tray, or give it a wider gap.");
      }
    }
    // Beside the car, past its right side, on the same ground.
    const Box tb = tray.BoundingBox();
    const Bounds b = boundsOf(mesh.pos);
    const MeshGL64 g = tray.Translate(vec3(0, b.max[1] + 8 - tb.min.y, b.min[2] - tb.min.z)).GetMeshGL64();
    const uint32_t base = uint32_t(made.mesh.vertexCount());
    for (size_t v = 0; v < g.NumVert(); ++v)
      for (size_t k = 0; k < 3; ++k) made.mesh.pos.push_back(float(g.vertProperties[v * g.numProp + k]));
    for (size_t t = 0; t < g.NumTri(); ++t)
      for (const size_t k : {size_t(0), size_t(body.turned ? 2 : 1), size_t(body.turned ? 1 : 2)}) made.mesh.idx.push_back(base + uint32_t(g.triVerts[t * 3 + k]));
  }
  also(notes, made.notes);
  return {std::move(made.mesh), {{"warnings", wordsOf(notes)}, {"ledges", joined ? 0 : int(c.adds.size())}, {"joined", joined}, {"tray", floor}, {"crumbs", made.crumbs}, {"how", "exact"}}};
}

}  // namespace anvil
