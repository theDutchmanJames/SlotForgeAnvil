#define _USE_MATH_DEFINES
// The cuts, all exact: Slice, Cut off, Cut along a line, Floor line, Wheel arches and Guide
// room. (Chop top, which moves corners and cuts nothing, is here too.)
//
// Every cut is one solid that covers what stays (or what goes), and work::divide parts the
// body along it: a closed body, one with open edges, or a single skin (workbody.h). The cut
// closes itself on a wall, a skin keeps an open edge there, and every triangle the cut did
// not reach stays as it was. A cut left open is the same cut with its faces taken away.
// What lies under masking tape stays, as long as it hangs on to something. In two halves the
// cut goes straight through the tape, as they could not come apart otherwise.
//
// What each tool works out for you:
//   slicebest: where along the car a slice cuts the least, and simplest, section
//   cutview: what a Slice or Cut off will do, and its glue tabs, for the view
// The glue tabs themselves are in gluetabs.cpp, the pressing of the floor's Squish in squish.cpp.
#include <algorithm>
#include <array>
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <functional>
#include <map>
#include <numeric>
#include <optional>
#include <string>
#include <tuple>
#include <unordered_map>
#include <utility>
#include <vector>

#include <manifold/cross_section.h>
#include <manifold/manifold.h>

#include "bodies.h"
#include "intersect.h"
#include "gluetabs.h"
#include "queries.h"
#include "squish.h"
#include "steps.h"
#include "tapesolid.h"
#include "workbody.h"

namespace anvil {

// windowseat.cpp: what folds over its neighbour by a hair where the surface changed is untangled.
void cleanAtCut(Mesh& m, const std::vector<int32_t>& from, const Mesh& before);

namespace {

using manifold::CrossSection;
using manifold::Manifold;
using manifold::MeshGL64;
using manifold::Polygons;
using manifold::SimplePolygon;
using manifold::vec2;
using manifold::vec3;
using V3 = std::array<double, 3>;

double dot(const V3& a, const V3& b) { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; }
V3 cross(const V3& a, const V3& b) { return {a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]}; }
V3 unit(const V3& a) {
  const double l = std::sqrt(dot(a, a));
  return l > 0 ? V3{a[0] / l, a[1] / l, a[2] / l} : V3{0, 0, 0};
}
double dot3(const vec3& a, const vec3& b) { return a.x * b.x + a.y * b.y + a.z * b.z; }
double long3(const vec3& a) { return std::sqrt(dot3(a, a)); }
V3 v3(const nlohmann::json& j) { return {j[0].get<double>(), j[1].get<double>(), j[2].get<double>()}; }

// The body as a solid that can be cut, open or not; without one, why not.
work::Body bodyFor(const Mesh& mesh) {
  work::Body body = work::bodyOf(mesh);
  if (!body.ok()) throw StepError(body.why);
  return body;
}

std::string mm(double v) {
  char s[32];
  std::snprintf(s, sizeof s, "%.*f mm", v < 1 ? 2 : 1, v);
  return s;
}

// A plane's frame: u, v across it, n its normal, o a point on it. local(p) =
// (u·(p-o), v·(p-o), n·(p-o)); toLocal and toWorld as the solid library's transforms.
struct CutFrame {
  V3 u, v, n, o;
  manifold::mat3x4 toLocal() const {
    manifold::mat3x4 T;
    for (int k = 0; k < 3; ++k) T[k][0] = u[k], T[k][1] = v[k], T[k][2] = n[k];
    T[3][0] = -dot(u, o), T[3][1] = -dot(v, o), T[3][2] = -dot(n, o);
    return T;
  }
  manifold::mat3x4 toWorld() const {
    manifold::mat3x4 T;
    for (int k = 0; k < 3; ++k) T[0][k] = u[k], T[1][k] = v[k], T[2][k] = n[k], T[3][k] = o[k];
    return T;
  }
};
CutFrame frameOf(const V3& n0, const V3& o, const V3* up = nullptr) {
  CutFrame f;
  f.n = unit(n0), f.o = o;
  V3 a = up ? *up : (std::fabs(f.n[2]) < 0.9 ? V3{0, 0, 1} : V3{1, 0, 0});
  const double k = dot(a, f.n);
  a = unit({a[0] - k * f.n[0], a[1] - k * f.n[1], a[2] - k * f.n[2]});
  if (!(dot(a, a) > 0)) a = unit(cross(f.n, {1, 0, 0}));
  f.v = a;
  f.u = cross(f.v, f.n);  // u × v = n
  return f;
}

// The solid's section by its frame's plane (z = 0 locally).
CrossSection sectionAt(const Manifold& m, const CutFrame& f, double z = 0) { return m.Transform(f.toLocal()).Slice(z); }

// All that lies ahead of a frame's plane (along n), or behind it, as far as the body goes.
Manifold beside(const CutFrame& f, const manifold::Box& bb, bool ahead) {
  vec3 lo(INFINITY, INFINITY, INFINITY), hi(-INFINITY, -INFINITY, -INFINITY);
  for (int i = 0; i < 8; ++i) {
    const V3 p{(i & 1 ? bb.max : bb.min).x - f.o[0], (i & 2 ? bb.max : bb.min).y - f.o[1], (i & 4 ? bb.max : bb.min).z - f.o[2]};
    const vec3 q(dot(f.u, p), dot(f.v, p), dot(f.n, p));
    for (int k = 0; k < 3; ++k) lo[k] = std::min(lo[k], q[k]), hi[k] = std::max(hi[k], q[k]);
  }
  const double z0 = ahead ? 0 : std::min(lo.z, 0.0) - 10, z1 = ahead ? std::max(hi.z, 0.0) + 10 : 0;
  return Manifold::Cube(vec3(hi.x - lo.x + 20, hi.y - lo.y + 20, z1 - z0)).Translate(vec3(lo.x - 10, lo.y - 10, z0)).Transform(f.toWorld());
}
// All there is round the body but this: what a cut that takes `away` leaves.
Manifold allBut(const manifold::Box& bb, const Manifold& away) {
  manifold::Box all = bb;
  all.Union(away.BoundingBox());
  const vec3 size = all.max - all.min;
  return Manifold::Cube(size + vec3(20, 20, 20)).Translate(all.min - vec3(10, 10, 10)) - away;
}

// ------------------------------------------------------------ the pieces of a solid

struct Lump {
  manifold::Box box;
  double volume = 0;
};
// A solid's separate pieces (a closed hollow is one by itself, its volume below 0), and any
// of them as a solid of their own with every name and number kept.
class Lumps {
 public:
  explicit Lumps(const Manifold& m) : g_(m.GetMeshGL64()) {
    const size_t N = g_.NumVert(), T = g_.NumTri();
    std::vector<uint32_t> up(N);
    for (size_t v = 0; v < N; ++v) up[v] = uint32_t(v);
    const auto root = [&](uint32_t v) {
      while (up[v] != v) v = up[v] = up[up[v]];
      return v;
    };
    for (size_t t = 0; t < T; ++t)
      for (int k = 1; k < 3; ++k) {
        const uint32_t a = root(uint32_t(g_.triVerts[t * 3])), b = root(uint32_t(g_.triVerts[t * 3 + k]));
        if (a != b) up[std::max(a, b)] = std::min(a, b);
      }
    std::vector<int> number(N, -1);
    of_.resize(T);
    for (size_t t = 0; t < T; ++t) {
      int& n = number[root(uint32_t(g_.triVerts[t * 3]))];
      if (n < 0) n = int(all.size()), all.emplace_back();
      of_[t] = n;
      const vec3 a = at(g_.triVerts[t * 3]), b = at(g_.triVerts[t * 3 + 1]), c = at(g_.triVerts[t * 3 + 2]);
      Lump& l = all[size_t(n)];
      l.box.Union(a), l.box.Union(b), l.box.Union(c);
      l.volume += (a.x * (b.y * c.z - b.z * c.y) + a.y * (b.z * c.x - b.x * c.z) + a.z * (b.x * c.y - b.y * c.x)) / 6;
    }
  }
  Manifold pick(const std::function<bool(size_t)>& wanted) const {
    MeshGL64 m;
    m.numProp = 3;
    std::vector<int64_t> to(g_.NumVert(), -1);
    for (size_t r = 0; r + 1 < g_.runIndex.size() && r < g_.runOriginalID.size(); ++r) {
      m.runIndex.push_back(m.triVerts.size()), m.runOriginalID.push_back(g_.runOriginalID[r]);
      for (size_t t = g_.runIndex[r] / 3; t < g_.runIndex[r + 1] / 3; ++t) {
        if (!wanted(size_t(of_[t]))) continue;
        for (int k = 0; k < 3; ++k) {
          const size_t v = size_t(g_.triVerts[t * 3 + k]);
          if (to[v] < 0) {
            to[v] = int64_t(m.vertProperties.size() / 3);
            const vec3 p = at(v);
            m.vertProperties.insert(m.vertProperties.end(), {p.x, p.y, p.z});
          }
          m.triVerts.push_back(uint64_t(to[v]));
        }
        m.faceID.push_back(g_.faceID[t]);
      }
    }
    m.runIndex.push_back(m.triVerts.size());
    return m.triVerts.empty() ? Manifold() : Manifold(m);
  }
  int lumpOf(size_t t) const { return of_[t]; }
  // What of each lies in the plane z = 0: the face a cut there left on it.
  struct Cap {
    manifold::Rect box;
    double area = 0;
  };
  std::vector<Cap> caps() const {
    std::vector<Cap> out(all.size());
    for (size_t t = 0; t < g_.NumTri(); ++t) {
      const vec3 a = at(g_.triVerts[t * 3]), b = at(g_.triVerts[t * 3 + 1]), c = at(g_.triVerts[t * 3 + 2]);
      if (std::max({std::fabs(a.z), std::fabs(b.z), std::fabs(c.z)}) > 1e-6) continue;
      Cap& k = out[size_t(of_[t])];
      for (const vec3& p : {a, b, c}) k.box.Union(vec2(p.x, p.y));
      k.area += std::fabs((b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x)) / 2;
    }
    return out;
  }
  // The numbers of the triangles of these that come from the solid with this name.
  void faces(uint32_t id, const std::function<bool(size_t)>& wanted, const std::function<void(size_t)>& each) const {
    for (size_t r = 0; r + 1 < g_.runIndex.size() && r < g_.runOriginalID.size(); ++r)
      if (g_.runOriginalID[r] == id)
        for (size_t t = g_.runIndex[r] / 3; t < g_.runIndex[r + 1] / 3; ++t)
          if (wanted(size_t(of_[t]))) each(size_t(g_.faceID[t]));
  }
  std::vector<Lump> all;

 private:
  vec3 at(uint64_t v) const { return vec3(g_.vertProperties[v * g_.numProp], g_.vertProperties[v * g_.numProp + 1], g_.vertProperties[v * g_.numProp + 2]); }
  MeshGL64 g_;
  std::vector<int> of_;
};
bool holds(const manifold::Box& a, const manifold::Box& b, double give) {
  for (int k = 0; k < 3; ++k)
    if (b.min[k] < a.min[k] - give || b.max[k] > a.max[k] + give) return false;
  return true;
}
// A solid without the bits that hang loose (and without what they are hollow with).
Manifold withoutBits(const Manifold& solid, const std::vector<work::Bit>& bits) {
  const Lumps lumps(solid);
  return lumps.pick([&](size_t i) {
    const Lump& l = lumps.all[i];
    for (const work::Bit& b : bits)
      if (holds(b.box, l.box, 1e-9) && (l.volume > 0 ? holds(l.box, b.box, 1e-9) && std::fabs(l.volume - b.volume) < 1e-6 : -l.volume < b.volume)) return false;
    return true;
  });
}

// What hangs loose in a solid made from the body: of each piece the body had, all but the
// largest that is left of it, unless it runs through another. (work::Done::bits does not see
// what stood on the inside of a closed hollow, as a box on the floor pan does.)
std::vector<work::Bit> looseIn(const Manifold& before, const Manifold& after) {
  const Lumps now(after);
  std::vector<size_t> here;
  for (size_t i = 0; i < now.all.size(); ++i)
    if (now.all[i].volume > 0) here.push_back(i);
  if (here.size() < 2) return {};
  const Lumps was(before);
  std::vector<size_t> there;
  for (size_t i = 0; i < was.all.size(); ++i)
    if (was.all[i].volume > 0) there.push_back(i);
  std::map<size_t, Manifold> made;
  const auto solidOf = [&](size_t i) -> const Manifold& {
    const auto it = made.find(i);
    return it != made.end() ? it->second : made.emplace(i, now.pick([i](size_t j) { return j == i; })).first->second;
  };
  // Whose part each is: a piece the cut did not reach is itself, any other a part of what it lies in.
  std::map<size_t, std::vector<size_t>> parts;
  for (const size_t i : here) {
    const Lump& l = now.all[i];
    size_t of = there.empty() ? 0 : there.front();
    bool same = there.size() < 2;
    for (size_t k = 0; k < there.size() && !same; ++k) {
      const Lump& w = was.all[there[k]];
      if (std::fabs(w.volume - l.volume) < 1e-9 * std::max(1.0, l.volume) && holds(w.box, l.box, 1e-9) && holds(l.box, w.box, 1e-9)) of = there[k], same = true;
    }
    double most = 0;
    for (size_t k = 0; k < there.size() && !same; ++k) {
      if (!was.all[there[k]].box.DoesOverlap(l.box)) continue;
      const size_t t = there[k];
      const double v = (solidOf(i) ^ was.pick([t](size_t j) { return j == t; })).Volume();
      if (v > most) most = v, of = t;
    }
    parts[of].push_back(i);
  }
  std::vector<work::Bit> out;
  for (const auto& p : parts) {
    const size_t main = *std::max_element(p.second.begin(), p.second.end(), [&](size_t a, size_t b) { return now.all[a].volume < now.all[b].volume; });
    for (const size_t i : p.second) {
      bool held = i == main;
      if (there.size() > 1)
        for (const size_t j : here) held = held || (j != i && now.all[j].box.DoesOverlap(now.all[i].box) && (solidOf(i) ^ solidOf(j)).Volume() > 1e-6);
      if (!held) out.push_back({now.all[i].box, now.all[i].volume, {}});
    }
  }
  return out;
}

// ------------------------------------------------------------ a cut

nlohmann::json wordsOf(const std::vector<std::string>& notes) {
  nlohmann::json out = nlohmann::json::array();
  for (const std::string& n : notes) out.push_back(n);
  return out;
}
bool newFaces(const work::Done& d) { return std::find(d.from.begin(), d.from.end(), -1) != d.from.end(); }
bool changed(const work::Done& d, const Mesh& mesh) { return d.mesh.faceCount() != mesh.faceCount() || d.untouched != mesh.faceCount(); }
void tellLoose(size_t loose, std::vector<std::string>& notes) {
  if (loose) notes.push_back(loose == 1 ? "This cut leaves one piece hanging loose." : "This cut leaves " + std::to_string(loose) + " pieces hanging loose.");
}

struct Kept {
  work::Halves halves;
  work::Done done;
  std::vector<work::Bit> loose;  // larger than a crumb
  std::vector<std::string> notes;
};
std::vector<work::Bit> looseBits(const work::Body& body, const Manifold& solid) {
  std::vector<work::Bit> all = looseIn(body.solid, solid);
  all.erase(std::remove_if(all.begin(), all.end(), [](const work::Bit& b) { return b.volume < 1.0; }), all.end());
  return all;
}
// The tape that touches what stays. Tape wholly on what goes was put there for another tool.
Tape touching(const Tape& tape, const Manifold& stays) {
  Tape out;
  for (const TapeSpot& s : tape) {
    const Manifold ball = tapeSolid({s});
    if (!ball.IsEmpty() && ball.BoundingBox().DoesOverlap(stays.BoundingBox()) && (ball ^ stays).Volume() > 1e-6) out.push_back(s);
  }
  return out;
}
// What is left of the body where the solid `side` is, and what the tape holds on to it.
// open: the cut left open. A skin keeps an open edge there in any case.
Kept keepSide(const work::Body& body, const Manifold& side, const Tape& tape, bool open) {
  Kept k;
  k.halves = work::divide(body, side, tape, true);
  if (k.halves.in.Status() != Manifold::Error::NoError) throw StepError("The cut could not be made here. Move it a little and try again.");
  if (k.halves.in.IsEmpty()) return k;
  work::FinishOptions o;
  o.openCut = open;
  if (body.anySkin()) o.airy = {k.halves.cutId};
  k.done = work::finish(body, k.halves.in, o);
  k.notes = k.done.notes;
  k.loose = looseBits(body, k.halves.in);
  if (k.halves.scraps)
    k.notes.push_back(k.halves.scraps == 1 ? "A piece under the masking tape held on to nothing after the cut, so it was taken off too." : std::to_string(k.halves.scraps) + " pieces under the masking tape held on to nothing after the cut, so they were taken off too.");
  return k;
}
// How far the wall under the tape reaches past a frame's plane, against n.
double pastPlane(const Kept& k, const CutFrame& f, const manifold::Box& bb) {
  if (!k.halves.over) return 0;
  const Manifold out = (k.halves.in ^ beside(f, bb, false)).Transform(f.toLocal());
  return out.IsEmpty() || out.Volume() < 1e-6 ? 0 : std::max(0.0, -out.BoundingBox().min.z);
}

Mesh joinMeshes(const std::vector<Mesh>& ms) {
  Mesh r;
  for (const Mesh& m : ms) {
    const uint32_t off = (uint32_t)r.vertexCount();
    r.pos.insert(r.pos.end(), m.pos.begin(), m.pos.end());
    for (uint32_t i : m.idx) r.idx.push_back(i + off);
  }
  return r;
}

void moveMesh(Mesh& m, const V3& by) {
  for (size_t v = 0; v < m.pos.size(); ++v) m.pos[v] = float(m.pos[v] + by[v % 3]);
}

// A 2D signed distance to a section (negative inside), on a raster, for pin places.
struct Raster {
  double x0, y0, g;
  int nx, ny;
  std::vector<float> d;
};
Raster rasterOf(const Polygons& polys, double g) {
  Raster r;
  double lo[2] = {INFINITY, INFINITY}, hi[2] = {-INFINITY, -INFINITY};
  for (const auto& ring : polys)
    for (const vec2& q : ring) lo[0] = std::min(lo[0], q.x), lo[1] = std::min(lo[1], q.y), hi[0] = std::max(hi[0], q.x), hi[1] = std::max(hi[1], q.y);
  r.g = g, r.x0 = lo[0], r.y0 = lo[1];
  r.nx = std::max(2, (int)std::ceil((hi[0] - lo[0]) / g) + 1), r.ny = std::max(2, (int)std::ceil((hi[1] - lo[1]) / g) + 1);
  r.d.assign(size_t(r.nx) * r.ny, 1e3f);
  for (int j = 0; j < r.ny; ++j)
    for (int i = 0; i < r.nx; ++i) {
      const double x = r.x0 + i * g, y = r.y0 + j * g;
      bool in = false;
      double best = INFINITY;
      for (const auto& ring : polys)
        for (size_t a = 0, b = ring.size() - 1; a < ring.size(); b = a++) {
          const vec2 p = ring[b], q = ring[a];
          if ((q.y > y) != (p.y > y) && x < (p.x - q.x) * (y - q.y) / (p.y - q.y) + q.x) in = !in;
          const double ex = q.x - p.x, ey = q.y - p.y, l2 = ex * ex + ey * ey;
          const double t = l2 > 0 ? std::clamp(((x - p.x) * ex + (y - p.y) * ey) / l2, 0.0, 1.0) : 0;
          best = std::min(best, std::hypot(x - p.x - t * ex, y - p.y - t * ey));
        }
      r.d[size_t(j) * r.nx + i] = (float)(in ? -best : best);
    }
  return r;
}

// Pins spread round the section: a quarter of its larger size apart at least.
double spacingOf(const Polygons& polys) {
  double lo[2] = {INFINITY, INFINITY}, hi[2] = {-INFINITY, -INFINITY};
  for (const auto& ring : polys)
    for (const vec2& q : ring) lo[0] = std::min(lo[0], q.x), lo[1] = std::min(lo[1], q.y), hi[0] = std::max(hi[0], q.x), hi[1] = std::max(hi[1], q.y);
  return std::max(hi[0] - lo[0], hi[1] - lo[1]) / 4;
}

// Where pins go on a section: the points furthest inside it (on a thin wall,
// along its middle), spread apart. rNeed: how far inside a point must be.
std::vector<vec2> pinSpots(const Polygons& polys, int count, double rNeed) {
  if (polys.empty() || count <= 0) return {};
  double lo = INFINITY, hi = -INFINITY;
  for (const auto& ring : polys)
    for (const vec2& q : ring) lo = std::min({lo, q.x, q.y}), hi = std::max({hi, q.x, q.y});
  const Raster r = rasterOf(polys, std::clamp((hi - lo) / 200, 0.05, 0.5));
  std::vector<std::pair<float, size_t>> c;
  for (size_t i = 0; i < r.d.size(); ++i)
    if (r.d[i] < -rNeed) c.push_back({r.d[i], i});
  std::sort(c.begin(), c.end());
  std::vector<vec2> out;
  const double apart = std::max(4 * rNeed + 2, spacingOf(polys));  // (worked out once, not for every spot)
  for (const auto& [d, i] : c) {
    if ((int)out.size() >= count) break;
    const vec2 p{r.x0 + (i % r.nx) * r.g, r.y0 + (i / r.nx) * r.g};
    bool far = true;
    for (const vec2& q : out) far = far && std::hypot(p.x - q.x, p.y - q.y) > apart;
    if (far) out.push_back(p);
  }
  return out;
}

// A section's outside, filled: the gaps between its pieces (windows) closed with
// a 4 mm ball first, then its holes (the inside of a hollow body) filled.
CrossSection outerFill(const CrossSection& sec0) {
  const CrossSection sec = sec0.Offset(4, CrossSection::JoinType::Round).Offset(-4, CrossSection::JoinType::Round) + sec0;
  Polygons outer;
  for (const SimplePolygon& ring : sec.ToPolygons()) {
    double a = 0;
    for (size_t i = 0; i < ring.size(); ++i) a += ring[i].x * ring[(i + 1) % ring.size()].y - ring[(i + 1) % ring.size()].x * ring[i].y;
    if (a > 0) outer.push_back(ring);
  }
  return CrossSection(outer);
}

}  // namespace

// ------------------------------------------------------------ Floor line

namespace {
// A slice of the body filled the way it is seen from outside along the floor:
// each row (along x) filled from its first wall to its last, each column (along
// y) the same, and the two kept where they meet. A recess (the face behind a
// splitter, a sill tucked in) stays outside; a wheel arch open at the side does
// not let the outline in, as its liner closes it from the front and back.
// openBelow: the slice stands upright through a body that is open underneath, so its
// columns are filled from the very bottom up to the last wall.
CrossSection seenOutline(const Polygons& sec, double cell, bool openBelow = false) {
  if (sec.empty()) return CrossSection();
  double lo[2] = {INFINITY, INFINITY}, hi[2] = {-INFINITY, -INFINITY};
  for (const auto& poly : sec)
    for (const vec2& p : poly)
      for (int k = 0; k < 2; ++k) lo[k] = std::min(lo[k], p[k]), hi[k] = std::max(hi[k], p[k]);
  CrossSection fill[2];
  for (int a = 0; a < 2; ++a) {  // a: the axis the rows run along
    const int b = 1 - a;
    const int rows = std::max(1, int(std::ceil((hi[b] - lo[b]) / cell - 0.5)));
    const auto at = [&](int i) { return lo[b] + cell * (i + 0.5); };
    std::vector<double> mn(size_t(rows), INFINITY), mx(size_t(rows), -INFINITY);
    for (const auto& poly : sec)
      for (size_t i = 0; i < poly.size(); ++i) {
        const vec2 &p = poly[i], &q = poly[(i + 1) % poly.size()];
        const double t0 = std::min(p[b], q[b]), t1 = std::max(p[b], q[b]);
        for (int r = std::max(0, int(std::floor((t0 - lo[b]) / cell - 0.5))); r < rows && at(r) < t1; ++r) {
          if (at(r) < t0) continue;
          const double x = p[a] + (q[a] - p[a]) * (at(r) - p[b]) / (q[b] - p[b]);
          mn[size_t(r)] = std::min(mn[size_t(r)], x), mx[size_t(r)] = std::max(mx[size_t(r)], x);
        }
      }
    // Rows on end that overlap are one shape: up its one side and down the other.
    Polygons shapes;
    for (int r = 0; r < rows;) {
      if (openBelow && a == 1 && mx[size_t(r)] > mn[size_t(r)]) mn[size_t(r)] = lo[1];
      if (!(mx[size_t(r)] > mn[size_t(r)])) { ++r; continue; }
      SimplePolygon up, down;
      const auto point = [&](double x, double t) {
        vec2 v;
        v[a] = x, v[b] = t;
        return v;
      };
      up.push_back(point(mn[size_t(r)], at(r) - cell / 2)), down.push_back(point(mx[size_t(r)], at(r) - cell / 2));
      int e = r;
      for (;; ++e) {
        up.push_back(point(mn[size_t(e)], at(e))), down.push_back(point(mx[size_t(e)], at(e)));
        if (e + 1 >= rows) break;
        if (openBelow && a == 1 && mx[size_t(e) + 1] > mn[size_t(e) + 1]) mn[size_t(e) + 1] = lo[1];
        if (!(std::min(mx[size_t(e)], mx[size_t(e) + 1]) > std::max(mn[size_t(e)], mn[size_t(e) + 1]))) break;
      }
      up.push_back(point(mn[size_t(e)], at(e) + cell / 2)), down.push_back(point(mx[size_t(e)], at(e) + cell / 2));
      SimplePolygon ring = down;
      ring.insert(ring.end(), up.rbegin(), up.rend());
      if (a == 1) std::reverse(ring.begin(), ring.end());  // counter-clockwise either way
      shapes.push_back(ring);
      r = e + 1;
    }
    fill[a] = CrossSection::NonZero(shapes);
  }
  return (fill[0] ^ fill[1]).Simplify(0.01);
}
// A shape without its specks: each would be a bubble in the wall, or a crumb on it.
CrossSection noSpecks(const CrossSection& s, double least) {
  Polygons keep;
  bool some = false;
  for (const CrossSection& c : s.Decompose()) {
    if (c.Area() < least) { some = true; continue; }
    const Polygons rings = c.ToPolygons();
    keep.insert(keep.end(), rings.begin(), rings.end());
  }
  return some ? CrossSection::NonZero(keep) : s;
}
// The lower body pressed up onto the line, and what still hangs below it then (beside the
// masking tape) cut off, as the floor line cuts it.
StepOut squished(const Mesh& mesh, const nlohmann::json& params, const Tape& tape) {
  const double blend = params.contains("blend") && params["blend"].is_number() ? params["blend"].get<double>() : 6;
  if (!(blend > 0)) throw StepError("Enter how high the squish reaches.");
  const Bounds b = boundsOf(mesh.pos);
  const double at = params["at"].get<double>(), rear = params.contains("atRear") && params["atRear"].is_number() ? params["atRear"].get<double>() : at;
  if (std::min(at, rear) >= b.max[2]) throw StepError("The floor line is above the whole car: lower it.");
  const FloorAt line{b.min[0], std::max(b.max[0], b.min[0] + 1e-6), at, rear};
  Pressed p = pressUp(mesh, line, blend, tape);
  const bool closeWalls = params.value("closeWalls", true);
  nlohmann::json info = {{"how", "exact"}, {"pressed", int(std::lround(100 * p.most / ((p.reach > 0 ? p.reach : blend) + p.most)))}, {"walls", 0}, {"arches", p.arches}, {"crumbs", 0}, {"loose", nlohmann::json::array()}, {"looseAt", nlohmann::json::array()}, {"warnings", nlohmann::json::array()}};
  if (!(p.most > 0)) {
    info["warnings"] = {"The body does not hang below the floor line anywhere, so nothing was pressed. Raise the line."};
    return {std::move(p.mesh), info};
  }
  if (p.reach < 0.9 * blend) {
    char s[160];
    std::snprintf(s, sizeof s, "The squish reaches up %.1f mm, not %.1f mm. Any higher and the wheel arches would lose their shape.", p.reach, blend);
    info["warnings"].push_back(s);
  }
  if (p.flat > 0) info["warnings"].push_back("The line lies so near the top of a wheel arch that the arch gets flatter. Use a lower line to keep it round.");
  double under = 0;
  for (size_t v = 0; v < p.mesh.vertexCount(); ++v) under = std::max(under, line.at(p.mesh.pos[v * 3]) - p.mesh.pos[v * 3 + 2]);
  if (closeWalls && under < 0.01 * p.large) return {std::move(p.mesh), info};
  // (left open: the cut goes just over the line, where the pressed edge lies flat)
  const double over = closeWalls ? 0 : 0.02;
  StepOut cut = applyFloorExact(p.mesh, {{"mode", "cut"}, {"at", at + over}, {"atRear", rear + over}, {"closeWalls", closeWalls}}, tape);
  cut.info["pressed"] = info["pressed"], cut.info["arches"] = info["arches"];
  for (const auto& w : info["warnings"]) cut.info["warnings"].push_back(w);
  return cut;
}
}  // namespace

// The underside opened (Anvil 2.0): everything below the floor line cut away
// exactly, the wall left square along the cut. The line may rake: at at the
// front, atRear at the back. With a lip, a body with a floor pan keeps the full
// depth of its sides: only what lies inside the bottom outline, less the lip, is
// opened, up to openTo (the floor pan), as well as everything below the line.
// Wall under masking tape stays where it hangs on to the rest, and the user is told how
// far it hangs below the line. Squish presses the lower body up onto the line first (squish.cpp).
StepOut applyFloorExact(const Mesh& mesh, const nlohmann::json& params, const Tape& tape) {
  if (!params.contains("at") || !params["at"].is_number()) throw StepError("Enter a height for the floor line.");
  if (params.value("mode", std::string("cut")) == "squish") return squished(mesh, params, tape);
  const work::Body body = bodyFor(mesh);
  const manifold::Box bb = body.solid.BoundingBox();
  const double zF = params["at"].get<double>(), zR = params.contains("atRear") && params["atRear"].is_number() ? params["atRear"].get<double>() : zF;
  const double xF = bb.min.x, xR = bb.max.x, slope = (zR - zF) / std::max(1e-9, xR - xF);
  // Kept: above the line (the plane's normal points up into what stays).
  const CutFrame line = frameOf({-slope, 0, 1}, {xF, 0, zF});
  Manifold side = beside(line, bb, true);
  const double below = (body.solid ^ beside(line, bb, false)).Volume();
  if (!(below < body.solid.Volume() - 1e-9)) throw StepError("The floor line is above the whole car: lower it.");
  if (!(below > 1e-9)) throw StepError("The floor line is below the car: raise it to open the underside.");
  const double lip = params.contains("lip") && params["lip"].is_number() ? params["lip"].get<double>() : 0.0;
  bool slabbed = false;
  if (lip > 0) {
    // The lip follows the body's outline at every height up to openTo, as seen
    // from outside: a band at a time, the outline at its foot and at its top
    // (whichever is the smaller), less the lip, is opened. A face set back above
    // a splitter, or a sill tucked in at the bottom, keeps its lip behind it.
    const double zMid = (zF + zR) / 2, openTo = params.contains("openTo") && params["openTo"].is_number() ? params["openTo"].get<double>() : zMid + 3.0;
    const double zTop = std::max(zF, zR) + 0.05, band = 0.1, cell = 0.1;
    std::vector<Manifold> slabs;
    CrossSection foot = seenOutline(body.solid.Slice(zTop), cell);
    for (double z = zTop; z < openTo - 1e-6; z += band) {
      const double z1 = std::min(openTo, z + band);
      const CrossSection top = seenOutline(body.solid.Slice(std::min(z1, openTo - 0.01)), cell);
      const CrossSection inner = noSpecks((foot ^ top).Offset(-lip, CrossSection::JoinType::Round), 0.1);
      if (inner.Area() > 0) {
        const double zb = z == zTop ? bb.min.z - 1 : z - 0.01;
        slabs.push_back(Manifold::Extrude(inner.ToPolygons(), z1 - zb).Translate({0, 0, zb}));
      }
      foot = top;
    }
    if (!slabs.empty()) side = side - Manifold::BatchBoolean(slabs, manifold::OpType::Add), slabbed = true;
  }
  const bool closeWalls = params.value("closeWalls", true);
  Kept k = keepSide(body, side, tape, !closeWalls);
  if (k.done.mesh.idx.empty()) throw StepError("The floor line leaves nothing of the car: lower it.");
  const double opened = slabbed ? std::max(0.0, body.solid.Volume() - below - k.halves.in.Volume()) : 0;
  // Pieces the cut set free go, and are listed: of each piece the body had
  // before, only its biggest remainder stays. An inside box hung from the floor
  // pan (a front compartment, a fuel tank) comes loose when the floor opens;
  // a body made of separate pieces keeps every one of them.
  nlohmann::json loose = nlohmann::json::array(), looseAt = nlohmann::json::array();
  if (!k.loose.empty()) {
    for (const work::Bit& b : k.loose) {
      loose.push_back(b.volume);
      looseAt.push_back({(b.box.min.x + b.box.max.x) / 2, (b.box.min.y + b.box.max.y) / 2, (b.box.min.z + b.box.max.z) / 2});
    }
    k.halves.in = withoutBits(k.halves.in, k.loose);
    work::FinishOptions o;
    o.openCut = !closeWalls;
    if (body.anySkin()) o.airy = {k.halves.cutId};
    k.done = work::finish(body, k.halves.in, o);
  }
  const double hangs = pastPlane(k, line, bb);
  if (hangs > 0.005) k.notes.push_back("The wall under the masking tape stays: it hangs " + mm(hangs) + " below the floor line.");
  return {std::move(k.done.mesh), {{"how", "exact"}, {"pressed", 0}, {"walls", closeWalls && newFaces(k.done) ? 1 : 0}, {"opened", opened}, {"crumbs", k.done.crumbs}, {"loose", loose}, {"looseAt", looseAt}, {"warnings", wordsOf(k.notes)}}};
}

// ------------------------------------------------------------ Wheel arches and Guide cut

// Shape › Wheel arches and the guide's room: each cut taken out exactly, a cylinder across
// the car (an arch) or upright round the guide post up to its top. On a wall the cut closes
// itself, on a single skin it leaves an open edge. Nothing under masking tape is cut.
namespace {
int roundSegments(double r) { return std::clamp(int(std::ceil(2 * M_PI * r / 0.1)), 48, 720); }
StepOut cutAway(const Mesh& mesh, const std::vector<Manifold>& cuts, const Tape& tape, bool closeWalls) {
  const StepOut same{mesh, {{"removed", 0}, {"walls", 0}, {"how", "exact"}}};
  if (cuts.empty()) return same;
  const work::Body body = bodyFor(mesh);
  std::vector<Manifold> met;
  for (const Manifold& c : cuts)
    if ((body.solid ^ c).Volume() > 1e-9) met.push_back(c);
  if (met.empty()) return same;
  Kept k = keepSide(body, allBut(body.solid.BoundingBox(), Manifold::BatchBoolean(met, manifold::OpType::Add)), tape, !closeWalls);
  if (k.done.mesh.idx.empty()) throw StepError("This would cut the whole body away. Make the cut smaller.");
  if (!changed(k.done, mesh)) {
    StepOut out = same;
    if (k.halves.over) out.info["warnings"] = {"All there was to cut lies under the masking tape, so nothing was cut."};
    return out;
  }
  const double removed = body.solid.Volume() - k.halves.in.Volume();
  tellLoose(k.loose.size(), k.notes);
  const int walls = closeWalls && newFaces(k.done) ? int(met.size()) : 0;
  return {std::move(k.done.mesh), {{"removed", 1}, {"walls", walls}, {"cutsMet", met.size()}, {"volume", removed}, {"how", "exact"}, {"warnings", wordsOf(k.notes)}}};
}
}  // namespace

StepOut applyArchCutExact(const Mesh& mesh, const nlohmann::json& params, const Tape& tape) {
  const manifold::Box bb = [&] {
    manifold::Box b;
    for (size_t v = 0; v < mesh.vertexCount(); ++v) b.Union(vec3(mesh.pos[v * 3], mesh.pos[v * 3 + 1], mesh.pos[v * 3 + 2]));
    return b;
  }();
  std::vector<Manifold> cuts;
  if (params.contains("cuts") && params["cuts"].is_array())
    for (const auto& c : params["cuts"]) {
      const double x = c.value("x", NAN), z = c.value("z", NAN), r = c.value("r", 0.0);
      if (!(r > 0) || !std::isfinite(x) || !std::isfinite(z)) throw StepError("An arch cut is damaged. Remove the step and cut again.");
      const double len = (bb.max.y - bb.min.y) + 10;
      // (a cylinder along y, right across the car)
      cuts.push_back(Manifold::Cylinder(len, r, r, manifold::CircularQuality{roundSegments(r)}).Rotate(-90, 0, 0).Translate(vec3(x, bb.min.y - 5, z)));
    }
  return cutAway(mesh, cuts, tape, params.value("closeWalls", true));
}

StepOut applyGuideCutExact(const Mesh& mesh, const nlohmann::json& params, const Tape& tape) {
  const double x = params.value("x", NAN), y = params.value("y", 0.0), r = params.value("r", 0.0), top = params.value("top", NAN);
  if (!(r > 0) || !std::isfinite(x) || !std::isfinite(top)) throw StepError("The guide cut is damaged. Remove the step and cut again.");
  double zlo = INFINITY;
  for (size_t v = 0; v < mesh.vertexCount(); ++v) zlo = std::min(zlo, double(mesh.pos[v * 3 + 2]));
  if (!(top > zlo)) return {mesh, {{"removed", 0}, {"walls", 0}, {"how", "exact"}}};
  const Manifold cup = Manifold::Cylinder(top - (zlo - 1), r, r, manifold::CircularQuality{roundSegments(r)}).Translate(vec3(x, y, zlo - 1));
  return cutAway(mesh, {cup}, tape, params.value("closeWalls", true));
}

// ------------------------------------------------------------ Chop top

namespace {
// Corners with how far each is to move, made finer round some places: every edge that comes
// within `reach` of a spot halved until it is no longer than `most` there. The new corners lie
// on the old edges and move as far as those do, so by itself this changes no shape.
struct Around {
  vec3 at;
  double reach, most;
};
struct Moving {
  std::vector<vec3> at, by;
  std::vector<uint32_t> idx;
};
void finerAround(Moving& m, const std::vector<Around>& spots) {
  const auto distance = [](const vec3& p, const vec3& a, const vec3& b) {
    const vec3 d = b - a;
    const double l2 = dot3(d, d), t = l2 > 0 ? std::clamp(dot3(p - a, d) / l2, 0.0, 1.0) : 0.0;
    return long3(p - a - d * t);
  };
  const auto tooLong = [&](uint32_t a, uint32_t b) {
    vec3 p = m.at[a], q = m.at[b];
    if (std::make_tuple(q.x, q.y, q.z) < std::make_tuple(p.x, p.y, p.z)) std::swap(p, q);  // (the same answer from both sides)
    const double l = long3(q - p);
    for (const Around& s : spots)
      if (l > s.most && distance(s.at, p, q) < s.reach) return true;
    return false;
  };
  manifold::Box all;
  for (const Around& s : spots) all.Union(s.at - vec3(s.reach, s.reach, s.reach)), all.Union(s.at + vec3(s.reach, s.reach, s.reach));
  for (int pass = 0; pass < 14; ++pass) {
    std::unordered_map<uint64_t, uint32_t> mid;
    const auto key = [](uint32_t a, uint32_t b) { return a < b ? (uint64_t(a) << 32) | b : (uint64_t(b) << 32) | a; };
    const size_t F = m.idx.size() / 3;
    for (size_t f = 0; f < F; ++f) {
      const uint32_t* q = &m.idx[f * 3];
      manifold::Box b;
      for (int k = 0; k < 3; ++k) b.Union(m.at[q[k]]);
      if (!b.DoesOverlap(all)) continue;
      for (int k = 0; k < 3; ++k) {
        const uint32_t v = q[k], w = q[(k + 1) % 3];
        if (v == w || mid.count(key(v, w)) || !tooLong(v, w)) continue;
        mid.emplace(key(v, w), uint32_t(m.at.size()));
        const vec3 at = (m.at[v] + m.at[w]) / 2.0, by = (m.by[v] + m.by[w]) / 2.0;
        m.at.push_back(at), m.by.push_back(by);
      }
    }
    if (mid.empty()) return;
    std::vector<uint32_t> next;
    next.reserve(m.idx.size() + mid.size() * 6);
    for (size_t f = 0; f < F; ++f) {
      const uint32_t* c = &m.idx[f * 3];
      int64_t h[3];
      int n = 0;
      for (int k = 0; k < 3; ++k) {
        const auto it = mid.find(key(c[k], c[(k + 1) % 3]));
        h[k] = it == mid.end() ? -1 : int64_t(it->second), n += h[k] >= 0;
      }
      const auto put = [&](int64_t a, int64_t b, int64_t d) { next.push_back(uint32_t(a)), next.push_back(uint32_t(b)), next.push_back(uint32_t(d)); };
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
        // (the shorter way across)
        if (long3(m.at[a] - m.at[size_t(q)]) < long3(m.at[b] - m.at[size_t(r)])) put(a, b, q), put(a, q, r);
        else put(a, b, r), put(b, q, r);
      }
    }
    m.idx.swap(next);
  }
}
}  // namespace

// Shape › Chop top and rake (as src/geometry/chop.ts, to the same numbers): the window band
// squeezed so the roof comes down by front .. rear mm, the roof keeping its shape, the
// windscreen its angle when asked (lean); then the body turned about the rear axle so the
// nose comes down by rake mm. The corners move, the triangles stay: no remeshing, a flat
// panel stays flat (the squeeze is straight within the band).
// Under masking tape the roof stays where it is, and the metal round it eases down to the
// rest; the triangles are made finer there, and only there. The rake turns the whole car
// as one, so what is under the tape turns with it and keeps its shape.
StepOut applyChopExact(const Mesh& mesh, const nlohmann::json& params, const Tape& tape) {
  for (const char* k : {"belt", "top", "front", "rear", "rake", "pivot"})
    if (!params.contains(k) || !params[k].is_number()) throw StepError("Enter a number in every Chop top field.");
  const double belt = params["belt"], top = params["top"], front = params["front"], rear = params["rear"], rake = params["rake"], pivot = params["pivot"];
  const double lean = params.contains("lean") && params["lean"].is_number() ? params["lean"].get<double>() : 0.0;
  if (top - belt < 1) throw StepError("The roof edge must be at least 1 mm above the window line.");
  const double room = top - belt - 0.5;
  for (const double v : {front, rear})
    if (v < -20 || v > room) throw StepError("The roof can come down by at most " + std::to_string(std::max(0.0, std::floor(room * 10) / 10)).substr(0, 5) + " mm here (0.5 mm less than the window band), or go up by 20 mm.");
  if (std::fabs(rake) > 20) throw StepError("Rake the nose by no more than 20 mm up or down.");
  if (std::fabs(lean) > 5) throw StepError("The windscreen lean is damaged: find the lines again.");
  double noseX = INFINITY, tailX = -INFINITY;
  for (size_t v = 0; v < mesh.vertexCount(); ++v) noseX = std::min(noseX, double(mesh.pos[v * 3])), tailX = std::max(tailX, double(mesh.pos[v * 3]));
  const double band = top - belt, len = std::max(1e-6, tailX - noseX), arm = std::max(1.0, pivot - noseX);
  const double angle = std::asin(std::clamp(rake / arm, -1.0, 1.0)), c = std::cos(angle), sn = std::sin(angle);
  // How far each corner goes down, and forward or back with the windscreen.
  Moving m;
  m.at.resize(mesh.vertexCount()), m.by.resize(mesh.vertexCount());
  for (size_t v = 0; v < mesh.vertexCount(); ++v) {
    const double x = mesh.pos[v * 3], z0 = mesh.pos[v * 3 + 2];
    const double t = std::clamp((x - noseX) / len, 0.0, 1.0), drop = front + (rear - front) * t;
    double z = z0;
    if (drop != 0 && z > belt) z = z >= top ? z - drop : belt + ((z - belt) * (band - drop)) / band;
    m.at[v] = vec3(x, mesh.pos[v * 3 + 1], z0), m.by[v] = vec3(lean != 0 ? -(z0 - z) * lean : 0.0, 0, z - z0);
  }
  m.idx = mesh.idx;
  int held = 0;
  std::vector<std::string> notes;
  const double most = std::max(std::fabs(front), std::fabs(rear));
  if (!tape.empty() && most > 0) {
    // As wide a way down that it stays gentle, and that nothing in a band squeezed flat folds over.
    const double ease = std::clamp(2 * most * std::hypot(1.0, lean) / (1 - std::max({0.0, front, rear}) / band), 1.5, 25.0), fine = std::clamp(ease / 8, 0.2, 0.8);
    std::vector<Around> near;
    Tape wide;
    for (const TapeSpot& s : tape)
      if (s.at[2] + s.r + fine > belt) {
        near.push_back({vec3(s.at[0], s.at[1], s.at[2]), s.r + fine + ease, fine});
        wide.push_back({s.at, s.r + fine});  // (so that a triangle that only reaches under the tape stays too)
      }
    if (!near.empty()) {
      finerAround(m, near);
      const TapeHold hold(wide, ease);
      for (size_t v = 0; v < m.at.size(); ++v)
        if (m.by[v].x != 0 || m.by[v].z != 0) m.by[v] = m.by[v] * hold.at(m.at[v].x, m.at[v].y, m.at[v].z);
      held = int(near.size());
    }
  }
  if (!tape.empty() && angle != 0) notes.push_back("The whole car turned with the rake, and what is under the masking tape turned with it. The tape itself stayed where it was: put it on again for the tools after this one.");
  StepOut out;
  out.mesh.pos.resize(m.at.size() * 3);
  size_t moved = 0;
  for (size_t v = 0; v < m.at.size(); ++v) {
    double x1 = m.at[v].x + m.by[v].x, z = m.at[v].z + m.by[v].z;
    if (angle != 0) {
      const double dx = x1 - pivot;
      x1 = pivot + dx * c - z * sn;
      z = dx * sn + z * c;
    }
    const float nx = float(x1), nz = float(z);
    if (nx != float(m.at[v].x) || nz != float(m.at[v].z)) ++moved;
    out.mesh.pos[v * 3] = nx, out.mesh.pos[v * 3 + 1] = float(m.at[v].y), out.mesh.pos[v * 3 + 2] = nz;
  }
  out.mesh.idx = std::move(m.idx);
  if (moved) {
    // Squeezed flat, corners can fall together and a hairline can fold over its neighbour: put right.
    std::vector<int32_t> from(out.mesh.faceCount());
    std::iota(from.begin(), from.end(), 0);
    work::partOrJoin(out.mesh, from);
    std::vector<uint8_t> now = crossingTriangles(out.mesh.pos, out.mesh.idx);
    if (std::count(now.begin(), now.end(), uint8_t(1))) {
      const std::vector<uint8_t> was = crossingTriangles(mesh.pos, mesh.idx);
      Mesh rest = out.mesh;  // (the same without those that cross only now: just there it is looked at)
      std::iota(from.begin(), from.end(), 0);
      bool any = false;
      for (size_t t = 0; t < now.size(); ++t)
        if (now[t] && !(now.size() == was.size() && was[t])) rest.idx[t * 3 + 1] = rest.idx[t * 3 + 2] = rest.idx[t * 3], from[t] = -1, any = true;
      if (any) cleanAtCut(out.mesh, from, rest);
    }
  }
  out.info = {{"moved", moved}, {"held", held}, {"warnings", wordsOf(notes)}};
  return out;
}

// ------------------------------------------------------------ Laps and pins

namespace {
constexpr double kByWall = 0.6;  // mm: how far from the wall a joint may go
constexpr double kStep = 0.2;    // mm: how high a band of a joint is

// Where in a cut's plane a joint may be, at any height along the frame's n: inside the
// outside of the car, so that nothing of a joint ever shows. With the walls themselves (in the
// frame) it also knows where a joint would stand free, or in sight of whoever looks along n.
class Room {
 public:
  explicit Room(std::function<CrossSection(double)> outline, std::optional<Manifold> walls = std::nullopt) : outline_(std::move(outline)), walls_(std::move(walls)) {}
  // That room, `under` mm inside the outside.
  const CrossSection& at(double z, double under) const {
    const auto key = std::make_pair(std::llround(z * 1e4), std::llround(under * 1e4));
    const auto it = known_.find(key);
    if (it != known_.end()) return it->second;
    if (key.second == 0) return known_.emplace(key, outline_(z).Simplify(0.05)).first->second;
    return known_.emplace(key, at(z, 0).Offset(-under, CrossSection::JoinType::Round).Simplify(0.01)).first->second;
  }
  // The same in every direction, so also below a bonnet or a sill that lies right over the cut:
  // the outside looked at over the whole height of a ball of `under` mm, and one step on.
  const CrossSection& deep(double z, double under) const {
    const auto key = std::make_pair(std::llround(z * 1e4), std::llround(under * 1e4));
    const auto it = deep_.find(key);
    if (it != deep_.end()) return it->second;
    CrossSection all = at(z, under);
    for (const double h : heights(z - under, z + under)) all = all ^ at(h, std::sqrt(std::max(0.0, under * under - (h - z) * (h - z))));
    return deep_.emplace(key, all).first->second;
  }
  // The heights to look at between two: the steps, one past each end too.
  static std::vector<double> heights(double lo, double hi) {
    std::vector<double> out;
    for (long long i = std::llround(std::floor(lo / kStep + 1e-6)); i <= std::llround(std::ceil(hi / kStep - 1e-6)); ++i) out.push_back(double(i) * kStep);
    return out;
  }

  bool walled() const { return walls_.has_value(); }
  // The wall at this height, `by` mm wider.
  const CrossSection& wall(double z, double by = 0) const {
    const auto key = std::make_pair(std::llround(z * 1e4), std::llround(by * 1e4));
    const auto it = wall_.find(key);
    if (it != wall_.end()) return it->second;
    if (key.second == 0) return wall_.emplace(key, CrossSection(walls_->Slice(z)).Simplify(0.02)).first->second;
    return wall_.emplace(key, wall(z).Offset(by, CrossSection::JoinType::Round).Simplify(0.02)).first->second;
  }
  // A shape without what lies further than `by` mm from any wall at this height (a joint must
  // not stand in a wheel arch or a window, where the wall it goes to has ended).
  CrossSection byWall(const CrossSection& s, double z, double by) const { return !walls_ || s.IsEmpty() ? s : s ^ wall(z, by); }

  // A shape without what whoever looks along n, from ahead, would see of it at this height: what
  // has no wall ahead of it any more (it would stand on a sill, in the open), and what comes
  // within `beside` mm of wall that ends less than `cover` mm on (a groove, a ledge). The slices
  // of a flat outline do not tell that: a groove across the roof is shut to them.
  CrossSection covered(const CrossSection& s, double z, double cover, double beside) const {
    if (!walls_ || s.IsEmpty()) return s;
    const CrossSection thin = noSpecks(wall(z) - over(z + cover), 0.002);
    const CrossSection hid = s ^ over(z);
    return thin.IsEmpty() ? hid : hid - thin.Offset(beside, CrossSection::JoinType::Round);
  }
  // Where inside the car, at this height, one can be seen from ahead: along n, or (slanted) up
  // to 45 degrees beside it too, as through a rear window that lies back.
  CrossSection inView(double z, bool slanted) const {
    if (!walls_) return CrossSection();
    const Manifold ahead = walls_->TrimByPlane({0, 0, 1}, z);
    CrossSection seen;
    for (const vec2 by : {vec2(0, 0), vec2(1, 0), vec2(-1, 0), vec2(0, 1), vec2(0, -1)}) {
      manifold::mat3x4 lean;  // what lies along that way comes to lie along n
      lean[0] = {1, 0, 0}, lean[1] = {0, 1, 0}, lean[2] = {-by.x, -by.y, 1}, lean[3] = {by.x * z, by.y * z, 0};
      const CrossSection hid = CrossSection::NonZero(ahead.Transform(lean).Project()).Simplify(0.02);
      seen = seen + noSpecks((at(z, 0) - hid).Offset(-0.1, CrossSection::JoinType::Round).Offset(0.1, CrossSection::JoinType::Round), 0.1);
      if (!slanted) break;
    }
    return seen;
  }
  // All that has wall ahead of it from this height on.
  const CrossSection& over(double z) const {
    const long long i = std::llround(std::ceil(z / kStep - 1e-6));
    if (over_.empty()) {
      // (Beyond where joints come, once for all; from there down a step at a time.)
      top_ = i + 30;
      over_.emplace(top_, CrossSection::NonZero(walls_->TrimByPlane({0, 0, 1}, double(top_) * kStep).Project()).Simplify(0.02));
    }
    if (i >= top_) return over_.at(top_);
    for (long long k = over_.begin()->first - 1; k >= i; --k) over_.emplace(k, (over_.at(k + 1) + wall(double(k) * kStep)).Simplify(0.01));
    return over_.at(i);
  }

 private:
  std::function<CrossSection(double)> outline_;
  std::optional<Manifold> walls_;
  mutable std::map<std::pair<long long, long long>, CrossSection> known_, deep_, wall_;
  mutable std::map<long long, CrossSection> over_;
  mutable long long top_ = 0;
};
// A shape in the plane carried along n from z0 to z1, a band at a time, kept `under` mm
// inside the outside everywhere. onward: each band also lies within the one before it, so
// that what is made can be drawn out along n. grown: that much larger all round, and higher.
Manifold carried(const CrossSection& shape, const Room& room, double under, double z0, double z1, bool onward, double grown = 0) {
  std::vector<Manifold> bands;
  CrossSection now = shape;
  for (double a = z0; a < z1 - 1e-9;) {
    double b = std::min(z1, (std::floor(a / kStep + 1e-6) + 1) * kStep);  // (the same heights for a pin and its hole)
    if (z1 - b < 0.02) b = z1;
    CrossSection here = (onward ? now : shape) ^ room.deep(a, under) ^ room.deep(b, under);
    if (onward) {
      for (const double z : {a, b}) here = room.covered(room.byWall(here, z, kByWall), z, under, 0.15);
      // (No hair of it: that would break off, and open the wall it goes into for nothing.)
      const double hair = std::min(0.1, under / 5);
      here = here ^ here.Offset(-hair, CrossSection::JoinType::Round).Offset(hair + 0.01, CrossSection::JoinType::Round);
    }
    here = noSpecks(here, 0.02);
    if (here.Area() > 1e-6) bands.push_back(Manifold::Extrude((grown > 0 ? here.Offset(grown, CrossSection::JoinType::Round) : here).ToPolygons(), b - a + grown + (b < z1 ? 1e-3 : 0)).Translate(vec3(0, 0, a)));
    now = here, a = b;
  }
  return bands.empty() ? Manifold() : Manifold::BatchBoolean(bands, manifold::OpType::Add);
}
// Masking tape with a rim round it.
Tape widened(Tape tape, double by) {
  for (TapeSpot& s : tape) s.r += by;
  return tape;
}
struct Part {
  Manifold solid;
  std::vector<uint32_t> added;  // names of what the joint put on it
};
// A piece of a joint (in the frame) without what comes within `beside` mm of the tape.
// ahead: it sticks out along n into the other half, so it keeps out of the way of taped wall
// there as the two are drawn apart, not only of the tape itself.
Manifold offTape(Manifold m, const CutFrame& f, const Tape& tape, double beside, bool ahead) {
  if (m.IsEmpty() || tape.empty()) return m;
  if (ahead) {
    const manifold::Box b = m.BoundingBox();
    std::vector<Manifold> all{m};
    for (const TapeSpot& s : tape) {
      const V3 d{s.at[0] - f.o[0], s.at[1] - f.o[1], s.at[2] - f.o[2]};
      const double z = dot(f.n, d), r = (s.r + beside) * 1.002;
      if (z >= b.max.z) continue;
      const Manifold way = Manifold::Cylinder(b.max.z + 1 - z, r, r, manifold::CircularQuality{96}).Translate(vec3(dot(f.u, d), dot(f.v, d), z));
      if (way.BoundingBox().DoesOverlap(b)) all.push_back(way);
    }
    if (all.size() > 1) m = Manifold::BatchBoolean(all, manifold::OpType::Subtract);
    if (m.IsEmpty()) return m;
  }
  const Manifold there = m.Transform(f.toWorld());
  return m - tapeSolid(widened(tape, beside), {there.BoundingBox()}).Transform(f.toLocal());
}
void put(Part& p, const Manifold& piece, const CutFrame& f, const Tape& tape, double beside, bool ahead) {
  Manifold m = offTape(piece, f, tape, beside, ahead);
  if (m.IsEmpty() || !(m.Volume() > 0)) return;
  m = m.Transform(f.toWorld()).AsOriginal();
  p.added.push_back(uint32_t(m.OriginalID()));
  p.solid = p.solid + m;
}
void take(Part& p, Manifold m, const CutFrame& f, const Tape& tape) {
  if (m.IsEmpty()) return;
  m = m.Transform(f.toWorld());
  if (!tape.empty()) m = m - tapeSolid(tape, {m.BoundingBox()});
  if (!m.IsEmpty()) p.solid = p.solid - m;
}
// A half without the bubbles a joint left shut up in its wall, and without the specks that it
// cut loose. What was hollow before, or as small, stays. Returns how many specks went.
int tidied(Part& p, const Manifold& before) {
  const Lumps now(p.solid);
  std::vector<size_t> odd;
  const auto small = [](const Lump& l) { return l.volume < 1.0; };  // (a hollow's volume is below 0)
  for (size_t i = 0; i < now.all.size(); ++i)
    if (small(now.all[i])) odd.push_back(i);
  if (odd.empty()) return 0;
  const Lumps was(before);
  for (const Lump& old : was.all)
    if (small(old)) odd.erase(std::remove_if(odd.begin(), odd.end(), [&](size_t i) { return (now.all[i].volume < 0) == (old.volume < 0) && holds(old.box, now.all[i].box, 1e-6); }), odd.end());
  if (odd.empty()) return 0;
  int specks = 0;
  for (const size_t i : odd) specks += now.all[i].volume > 0;
  p.solid = now.pick([&](size_t i) { return std::find(odd.begin(), odd.end(), i) == odd.end(); });
  return specks;
}

// Pins on `from`, along +n of the frame into `into`, and their holes there. Each gets a boss
// round it on both sides, so that a pin fits on a wall thinner than itself. Nothing of it
// comes nearer to the outside than a quarter of a millimetre, or under the masking tape.
// inSight: there was more room, or only room, where their bosses are seen from ahead. Returns how many there was room for.
int pinned(Part& from, Part& into, const CutFrame& f, const CrossSection& sec, const Room& behind, const Room& ahead, int count, double dia, double len, double clr, const Tape& tape, bool* inSight = nullptr) {
  const double rb = dia / 2 + clr + 0.6, z0 = -1.2, z1 = len + clr + 0.6, skin = 0.25;
  // (where the tape reaches into a pin's place there is none)
  Polygons under;
  for (const TapeSpot& s : tape) {
    const V3 d{s.at[0] - f.o[0], s.at[1] - f.o[1], s.at[2] - f.o[2]};
    const double z = dot(f.n, d), off = std::max({0.0, z0 - z, z - z1}), r2 = (s.r + rb) * (s.r + rb) - off * off;
    if (r2 > 0) under.push_back(CrossSection::Circle(std::sqrt(r2)).Translate({dot(f.u, d), dot(f.v, d)}).ToPolygons().front());
  }
  // Best where the whole pin has room, up to its tip and past it, else where half of it has,
  // else its middle. Whatever the place, there is wall beside it over the whole height of the
  // bosses, or they would stand by themselves in a window or a wheel arch.
  const CrossSection free = under.empty() ? sec : sec - CrossSection::NonZero(under);
  const double round = skin + clr;
  std::vector<vec2> spots;
  const auto places = [&](double share, const CrossSection& open) {
    CrossSection good = free - open;
    for (const double z : Room::heights(0, len + round)) {
      const double past = std::max(0.0, z - len);
      good = good ^ ahead.at(z, share * dia / 2 + std::sqrt(std::max(0.0, round * round - past * past)));
    }
    for (const double z : Room::heights(0, z1)) good = ahead.byWall(good, std::min(z, z1), kByWall);
    for (const double z : Room::heights(z0, 0)) good = behind.byWall(good, std::min(std::max(z, z0), 0.0), kByWall);
    return pinSpots(good.ToPolygons(), count, share > 0 ? 0.03 : 0.1);
  };
  // Out of sight before all else, then out of sight from straight ahead, then anywhere.
  for (const int sight : {0, 1, 2}) {
    const CrossSection open = sight == 2 ? CrossSection() : ahead.inView(z1, sight == 0).Offset(rb, CrossSection::JoinType::Round);
    for (const double share : {1.0, 0.5, 0.0}) {
      if (int(spots.size()) >= count || (sight == 2 && !spots.empty())) break;
      const std::vector<vec2> got = places(share, open);
      if (got.size() <= spots.size()) continue;
      spots = got;
      if (inSight) *inSight = sight > 0;
    }
    if (int(spots.size()) >= count || !ahead.walled()) break;
  }
  for (const vec2& s : spots) {
    const CrossSection boss = CrossSection::Circle(rb).Translate(s), pin = CrossSection::Circle(dia / 2).Translate(s), hole = CrossSection::Circle(dia / 2 + clr).Translate(s);
    put(from, carried(boss, behind, 0.1, z0, 0, false), f, tape, 0, false);
    put(into, carried(boss, ahead, 0.1, 0, z1, false), f, tape, 0, false);
    take(into, carried(hole, ahead, skin, 0, len + clr, true), f, tape);
    // The pin reaches a little back into its own side, so it joins it.
    put(from, carried(pin, behind, skin + clr, -0.6, 0, false), f, tape, clr, false);
    put(from, carried(pin, ahead, skin + clr, 0, len, true), f, tape, clr, true);
  }
  return int(spots.size());
}
}  // namespace

// ------------------------------------------------------------ Glue tabs

namespace {
// The body's pieces that have a wall, or the single skins among them.
Manifold only(const work::Body& body, work::Kind kind) {
  if (!body.anySkin()) return kind == work::Kind::Wall ? body.solid : Manifold();
  const Lumps lumps(body.solid);
  const MeshGL64 g = body.solid.GetMeshGL64();
  std::vector<bool> is(lumps.all.size(), false), asked(lumps.all.size(), false);
  for (size_t t = 0; t < g.NumTri(); ++t) {
    const size_t l = size_t(lumps.lumpOf(t));
    if (asked[l]) continue;
    const size_t v = size_t(g.triVerts[t * 3]);
    asked[l] = true, is[l] = body.kindAt(vec3(g.vertProperties[v * g.numProp], g.vertProperties[v * g.numProp + 1], g.vertProperties[v * g.numProp + 2])) == kind;
  }
  return lumps.pick([&](size_t i) { return is[i]; });
}
// What a view of the tabs asks for: the tabs themselves, before anything is cut.
struct GlueView {
  std::vector<std::pair<glue::Tab, int>> tabs;  // and the plane each is on
  std::vector<std::string> notes;
  std::map<std::string, std::shared_ptr<const glue::Edge>>* edges = nullptr;  // those felt before on this body
};
glue::Shape shapeOf(const nlohmann::json& g) {
  const glue::Shape o;
  const auto num = [&](const char* k, double other) { return g.contains(k) && g[k].is_number() ? g[k].get<double>() : other; };
  return {num("width", o.width), num("reach", o.reach), num("thick", o.thick), num("clearance", o.room)};
}
bool hasTabs(const nlohmann::json& g) { return g.is_object() && g.contains("tabs") && g["tabs"].is_array() && !g["tabs"].empty(); }
// How the car was turned (Orient) since the tabs were given their places: glue.turned, three rows. A tab is kept
// as how far along the edge it lies, from the bottom of the car round, and the car is open underneath: where that was
// then, it is still, whichever way up the car is now. So those go by the car as it lay.
class Lay {
 public:
  Lay() = default;
  explicit Lay(const nlohmann::json& g) {
    const nlohmann::json t = g.is_object() ? g.value("turned", nlohmann::json()) : nlohmann::json();
    if (!t.is_array() || t.size() != 3) return;
    std::array<V3, 3> m{};
    for (size_t r = 0; r < 3; ++r) {
      if (!t[r].is_array() || t[r].size() != 3) return;
      for (size_t k = 0; k < 3; ++k) {
        if (!t[r][k].is_number()) return;
        m[r][k] = t[r][k].get<double>();
      }
    }
    m_ = m, turned_ = true;
  }
  bool turned() const { return turned_; }
  /** A direction on the car now, as it was then. */
  V3 then(const V3& d) const { return {m_[0][0] * d[0] + m_[1][0] * d[1] + m_[2][0] * d[2], m_[0][1] * d[0] + m_[1][1] * d[1] + m_[2][1] * d[2], m_[0][2] * d[0] + m_[1][2] * d[1] + m_[2][2] * d[2]}; }
  V3 now(const V3& d) const { return {dot(m_[0], d), dot(m_[1], d), dot(m_[2], d)}; }
  /** The way up a plane across n, as frameOf takes it. */
  V3 up(const V3& n) const { return now(std::fabs(then(n)[2]) < 0.9 ? V3{0, 0, 1} : V3{1, 0, 0}); }
  glue::Plane plane(const CutFrame& f) const {
    const V3 n = then(f.n);
    size_t main = 0;
    for (size_t k = 1; k < 3; ++k)
      if (std::fabs(n[k]) > std::fabs(n[main]) + 1e-6) main = k;
    return {f.u, f.v, f.n, f.o, (n[main] < 0) == (dot(cross(m_[0], m_[1]), m_[2]) < 0) ? 1.0 : -1.0};
  }

 private:
  std::array<V3, 3> m_{V3{1, 0, 0}, V3{0, 1, 0}, V3{0, 0, 1}};
  bool turned_ = false;
};
// The edge for the tabs of a cut. When there is none for the car as it lay, the tabs were asked for while it lay
// upside down or on its side: then as it lies now.
template <class Make>
std::shared_ptr<const glue::Edge> edgeAsLaid(const nlohmann::json& g, const Make& make) {
  const Lay lay(g);
  const std::shared_ptr<const glue::Edge> e = make(lay);
  if (!lay.turned() || glue::holds(*e)) return e;
  const std::shared_ptr<const glue::Edge> now = make(Lay());
  return glue::holds(*now) ? now : e;
}
// The edge of a cut; for a view the one it had, when only the places of the tabs changed.
std::shared_ptr<const glue::Edge> edgeKept(const GlueView* view, const CutFrame& f, const nlohmann::json& g, const Tape& tape, const std::function<std::shared_ptr<const glue::Edge>()>& make) {
  if (!view || !view->edges) return make();
  const glue::Shape s = shapeOf(g);
  nlohmann::json key = {f.o, f.n, f.v, s.width, s.reach, s.thick, s.room, g.value("turned", nlohmann::json()), g.value("on", nlohmann::json())};
  for (const TapeSpot& t : tape) key.push_back(t.at), key.push_back(t.r);
  std::shared_ptr<const glue::Edge>& e = (*view->edges)[key.dump()];
  if (!e) e = make();
  return e;
}
Mesh meshOf(const Manifold& m) {
  const MeshGL64 g = m.GetMeshGL64();
  Mesh out;
  for (size_t v = 0; v < g.NumVert(); ++v)
    for (int k = 0; k < 3; ++k) out.pos.push_back(float(g.vertProperties[v * g.numProp + size_t(k)]));
  out.idx.assign(g.triVerts.begin(), g.triVerts.end());
  return out;
}
// The tabs put on their piece: one with its wall, or beside it on a single skin.
void glued(Part& own, const std::vector<glue::Tab>& tabs, std::vector<Mesh>& loose) {
  std::vector<Manifold> all{own.solid};
  for (const glue::Tab& t : tabs) {
    if (t.loose) {
      loose.push_back(meshOf(t.solid));
      continue;
    }
    Manifold m = t.solid.AsOriginal();
    own.added.push_back(uint32_t(m.OriginalID())), all.push_back(m);
  }
  if (all.size() > 1) own.solid = Manifold::BatchBoolean(all, manifold::OpType::Add);
}
}  // namespace

// ------------------------------------------------------------ Slice

namespace {
struct SlicePlane {
  V3 n;
  double c;  // what lies on it: n . p = c
  int axis;  // the direction it is set along
};
// Where axis = at; with a tilt turned by so many degrees, so that it slopes along `lean`, about
// the line where lean = pivot. (Or as a normal and an offset: planeN, planeC, axisIndex.)
SlicePlane slicePlaneOf(const nlohmann::json& p) {
  if (p.contains("planeN")) return {unit(v3(p["planeN"])), p.value("planeC", 0.0), std::clamp(p.value("axisIndex", 0), 0, 2)};
  const auto axisOf = [&](const char* k) {
    const std::string s = p.contains(k) && p[k].is_string() ? p[k].get<std::string>() : std::string();
    return s.size() == 1 && s[0] >= 'x' && s[0] <= 'z' ? s[0] - 'x' : -1;
  };
  const auto num = [&](const char* k) { return p.contains(k) && p[k].is_number() ? p[k].get<double>() : NAN; };
  if (!p.contains("axis") && !p.contains("at")) throw StepError("The slice is damaged. Remove the step and slice again.");
  const int k = axisOf("axis"), i = axisOf("lean");
  const double at = num("at"), tilt = p.contains("tilt") && !p["tilt"].is_null() ? num("tilt") : 0.0, pivot = std::isfinite(num("pivot")) ? num("pivot") : 0.0;
  if (k < 0) throw StepError("Choose the direction of the cut.");
  if (!std::isfinite(at)) throw StepError("Enter where to cut.");
  V3 n{0, 0, 0};
  if (tilt == 0) {
    n[size_t(k)] = 1;
    return {n, at, k};
  }
  if (i < 0 || i == k) throw StepError("Choose which way the cut slopes.");
  if (!std::isfinite(tilt) || std::fabs(tilt) > 80) throw StepError("Enter a tilt between -80 and 80 degrees.");
  const double a = tilt * M_PI / 180;
  n[size_t(k)] = std::cos(a), n[size_t(i)] = -std::sin(a);
  return {n, std::cos(a) * at - std::sin(a) * pivot, k};
}
StepOut sliced(const Mesh& mesh, const work::Body& body, const nlohmann::json& params, const Tape& tape, GlueView* view) {
  const std::string joint = params.contains("joint") && params["joint"].is_string() ? params["joint"].get<std::string>() : std::string();
  const nlohmann::json glueOn = params.value("glue", nlohmann::json());
  const SlicePlane plane = slicePlaneOf(params);
  const V3 n = plane.n;
  const double c = plane.c;
  const std::string keep = params.value("keep", std::string("below"));
  const bool cap = params.value("cap", false);
  if (keep != "below" && keep != "above" && keep != "both") throw StepError("Choose which side to keep.");
  const manifold::Box bb = body.solid.BoundingBox();
  const CutFrame f = frameOf(n, {n[0] * c, n[1] * c, n[2] * c});
  if (keep != "both") {
    // (the frame looks into the side that stays)
    const CutFrame g = keep == "above" ? f : frameOf({-n[0], -n[1], -n[2]}, f.o);
    const Manifold stays = beside(g, bb, true);
    Kept k = keepSide(body, stays, touching(tape, stays), !cap);
    if (k.done.mesh.idx.empty()) throw StepError("This cut would remove the whole model. Keep the other side.");
    const bool cut = changed(k.done, mesh);
    if (!cut) k.notes.push_back("The plane does not cut the body, so nothing went. Move it onto the body.");
    const double past = pastPlane(k, g, bb);
    if (past > 0.005) k.notes.push_back("The wall under the masking tape stays: it reaches " + mm(past) + " past the cut.");
    tellLoose(k.loose.size(), k.notes);
    const int crumbs = k.done.crumbs, capped = cut && cap && newFaces(k.done) ? 1 : 0;
    return {std::move(k.done.mesh), {{"how", "exact"}, {"changed", cut ? 1 : 0}, {"capped", capped}, {"crumbs", crumbs}, {"warnings", wordsOf(k.notes)}}};
  }
  // Glue tabs: found on the whole body, the same for the cut and for the view of them.
  std::vector<glue::Tab> tabs;
  std::vector<std::string> notes;
  bool tabsOnTop = false;
  if (joint.empty() && hasTabs(glueOn)) {
    tabsOnTop = glueOn.value("on", std::string("below")) == "above";
    std::vector<glue::Ask> asks;
    for (const auto& t : glueOn["tabs"]) asks.push_back({t.is_object() && t.contains("s") && t["s"].is_number() ? t["s"].get<double>() : 0.5, std::nullopt});
    const auto edge = edgeKept(view, f, glueOn, tape, [&] {
      const Manifold walls = only(body, work::Kind::Wall), skins = only(body, work::Kind::Skin);
      return edgeAsLaid(glueOn, [&](const Lay& lay) {
        const V3 up = lay.up(n);
        const CutFrame g = frameOf(tabsOnTop ? V3{-n[0], -n[1], -n[2]} : n, f.o, &up);
        return glue::edgeOf(walls, skins, body.lidId, seenOutline(sectionAt(body.solid, g).ToPolygons(), 0.1, std::fabs(lay.then(n)[2]) < 0.9), lay.plane(g), shapeOf(glueOn), tape);
      });
    });
    glue::Made m = glue::make(*edge, asks);
    tabs = std::move(m.tabs), notes = std::move(m.notes);
    if (view) {
      for (glue::Tab& t : tabs) view->tabs.push_back({std::move(t), 0});
      view->notes = notes;
    }
  }
  if (view) return {};
  // Two halves: straight through any tape, so that they come apart.
  const work::Halves h = work::divide(body, beside(f, bb, false));
  if (h.in.IsEmpty() || h.rest.IsEmpty()) throw StepError("The plane does not cut the body: move it onto the body.");
  Part lo{h.in, {}}, hi{h.rest, {}};
  int pins = 0, specks = 0;
  std::string made = "plain";
  if (joint == "lap" || joint == "pins") {
    // Only where there is a wall: a single skin has nothing to hold a joint.
    const Manifold walls = only(body, work::Kind::Wall);
    const CrossSection sec = walls.IsEmpty() ? CrossSection() : sectionAt(walls, f);
    // (a cut that stands upright: the car is open underneath)
    const bool upright = std::fabs(n[2]) < 0.9;
    const Manifold local = walls.Transform(f.toLocal());
    const Room room([&](double z) { return seenOutline(local.Slice(z), 0.1, upright); }, local);
    if (sec.IsEmpty()) notes.push_back(std::string("No ") + (joint == "lap" ? "lap joint" : "pins") + ": the body is a single skin here, with no wall to make " + (joint == "lap" ? "it" : "them") + " in. Give the body a wall first.");
    else if (joint == "lap") {
      // A lip on the lower piece, the inner half of the wall, into a rebate in the upper one.
      const double t = params.value("wall", 1.0), depth = params.value("lapDepth", std::max(1.5, 2 * t)), clr = params.value("clearance", 0.15);
      // (The lip reaches 0.3 back into the lower piece so it joins it.)
      // (That much of it as there is wall for: under a pillar's foot it would hang in the window.)
      const Manifold root = carried(sec ^ room.wall(-0.3) ^ room.wall(-0.2) ^ room.wall(-0.1), room, t / 2, -0.3, 0, false), lip = carried(sec, room, t / 2, 0, depth, true);
      const double asked = (sec ^ room.at(0, t / 2)).Area() * depth, high = lip.IsEmpty() ? 0 : lip.Volume(), clear = high > 0 ? offTape(lip, f, tape, clr, true).Volume() : 0;
      if (!(high > 0.02 * asked)) notes.push_back("No lap joint: there is too little wall past the cut to hide it in.");
      else if (clear < 0.05 * high) notes.push_back("No lap joint: the masking tape covers the whole cut.");
      else {
        // (The lip grown by the clearance: sideways, and over it too.)
        Manifold rebate = carried(sec, room, t / 2, 0, depth, true, clr);
        // Where the wall runs inwards a thin sheet of it would be left on the inside of the
        // rebate. It is looked for in the wall as it really is there, right beside the rebate:
        // so it always lies between that and the air, and no hole is made inside the wall.
        std::vector<Manifold> sheets;
        const Manifold cut = local - rebate;
        for (double z = 0; z < depth + clr - 1e-6; z += kStep) {
          const double top = std::min(z + kStep, depth + clr), mid = (z + top) / 2;
          const CrossSection by = CrossSection(rebate.Slice(mid));
          if (by.IsEmpty()) continue;
          const CrossSection left = CrossSection(cut.Slice(mid));
          const CrossSection thin = noSpecks((left - left.Offset(-0.15, CrossSection::JoinType::Round).Offset(0.16, CrossSection::JoinType::Round)) ^ by.Offset(0.32, CrossSection::JoinType::Round) ^ room.deep(z, t / 2 - clr) ^ room.deep(top, t / 2 - clr), 0.02);
          if (!thin.IsEmpty()) sheets.push_back(Manifold::Extrude(thin.Offset(0.01).ToPolygons(), top - z + 1e-3).Translate(vec3(0, 0, z)));
        }
        if (!sheets.empty()) sheets.push_back(rebate), rebate = Manifold::BatchBoolean(sheets, manifold::OpType::Add);
        put(lo, root + lip, f, tape, clr, true), take(hi, rebate, f, tape);
        made = "lap";
        if (high < 0.8 * asked) notes.push_back("In places the lap is lower than you asked, or left out: there it would come too near the outside.");
        if (clear < 0.999 * high) notes.push_back("There is no lap where the masking tape is.");
      }
    } else {
      const double dia = params.value("pinDiameter", 1.0), len = params.value("pinLength", 2.0), clr = params.value("clearance", 0.15);
      const int count = params.value("pins", 2);
      bool inSight = false;
      pins = pinned(lo, hi, f, sec, room, room, count, dia, len, clr, tape, &inSight);
      if (inSight) notes.push_back("Some of the pins may be seen through a window or another opening: there was too little room out of sight.");
      if (pins < count) notes.push_back("There was room for " + std::to_string(pins) + " of the " + std::to_string(count) + " pins." + (!tape.empty() ? " The masking tape and the shape of the wall leave no more." : len > 1 ? " Shorter pins need less room." : ""));
      if (pins) made = "pins";
    }
    if (made != "plain") specks = tidied(lo, h.in) + tidied(hi, h.rest);
  }
  std::vector<Mesh> loose;
  if (!tabs.empty()) glued(tabsOnTop ? hi : lo, tabs, loose), made = "tabs";
  // (left open unless Close the cut is on; a joint needs its faces, so it closes them)
  const bool closeIt = cap || made != "plain";
  work::FinishOptions o;
  o.openCut = !closeIt;
  if (body.anySkin()) o.airy = {h.cutId};
  o.parts = o.bound = lo.added;
  work::Done a = work::finish(body, lo.solid, o);
  o.parts = o.bound = hi.added;
  work::Done b = work::finish(body, hi.solid, o);
  for (const std::string& s : body.notes) notes.push_back(s);
  const size_t bits = looseBits(body, lo.solid).size() + looseBits(body, hi.solid).size();
  if (bits) notes.push_back(bits == 1 ? "One of the halves has a piece that hangs loose." : std::to_string(bits) + " pieces of the halves hang loose.");
  // The two moved apart along the slice's own direction.
  const double gap = params.value("gap", 10.0);
  V3 by{0, 0, 0};
  by[size_t(plane.axis)] = gap;
  if (!loose.empty()) {
    Mesh& half = tabsOnTop ? b.mesh : a.mesh;
    loose.insert(loose.begin(), std::move(half));
    half = joinMeshes(loose);
  }
  moveMesh(b.mesh, by);
  const int capped = closeIt ? int(newFaces(a)) + int(newFaces(b)) : 0;
  nlohmann::json info = {{"how", "exact"}, {"changed", 1}, {"capped", capped}, {"joint", made}, {"pins", pins}, {"crumbs", a.crumbs + b.crumbs + specks}, {"warnings", wordsOf(notes)}};
  if (joint.empty() && hasTabs(glueOn)) info["glue"] = tabs.size();
  return {joinMeshes({a.mesh, b.mesh}), info};
}
}  // namespace

// Where to slice: the section along the car (or across, or by height) at
// `steps` places, its area and how many outlines it has (a simple section is
// one ring of wall; windows, wings and details add outlines). Of a single skin it is the
// length of the cut that counts, as there is no wall to measure.
QueryOut sliceBest(const Mesh& mesh, const nlohmann::json& params) {
  const work::Body body = work::bodyOf(mesh);
  QueryOut q;
  if (!body.ok()) {
    q.value = {{"error", body.why}};
    return q;
  }
  const int k = std::clamp(params.value("axisIndex", 0), 0, 2), steps = std::clamp(params.value("steps", 120), 10, 400);
  // The axis to z.
  manifold::mat3x4 T;
  for (int i = 0; i < 4; ++i)
    for (int j = 0; j < 3; ++j) T[i][j] = 0;
  // new z = old axis k; new x, y = the other two.
  const int a = (k + 1) % 3, b = (k + 2) % 3;
  T[k][2] = 1, T[a][0] = 1, T[b][1] = 1;
  const Manifold m = body.solid.Transform(T);
  const manifold::Box box = m.BoundingBox();
  const double lo = box.min.z, hi = box.max.z, span = hi - lo;
  nlohmann::json at = nlohmann::json::array(), area = nlohmann::json::array(), rings = nlohmann::json::array();
  std::vector<double> A(steps), R(steps), Z(steps);
  for (int i = 0; i < steps; ++i) {
    const double z = lo + span * (i + 0.5) / steps;
    const CrossSection s = m.Slice(z);
    const Polygons polys = s.ToPolygons();
    A[i] = s.Area();
    if (body.anySkin()) {
      A[i] = 0;
      for (const auto& ring : polys)
        for (size_t p = 0; p < ring.size(); ++p) A[i] += std::hypot(ring[(p + 1) % ring.size()].x - ring[p].x, ring[(p + 1) % ring.size()].y - ring[p].y);
    }
    Z[i] = z, R[i] = (double)polys.size();
    at.push_back(z), area.push_back(A[i]), rings.push_back(R[i]);
  }
  // A score: small area, few outlines; the ends (where nothing would be left) are out.
  double maxA = 0;
  for (double v : A) maxA = std::max(maxA, v);
  std::vector<std::pair<double, int>> score;
  for (int i = 0; i < steps; ++i) {
    const double t = (i + 0.5) / steps;
    if (t < 0.15 || t > 0.85 || A[i] <= 0) continue;
    score.push_back({A[i] / maxA + 0.08 * R[i], i});
  }
  std::sort(score.begin(), score.end());
  nlohmann::json best = nlohmann::json::array();
  for (const auto& [s, i] : score) {
    bool apart = true;
    for (const auto& b2 : best) apart = apart && std::fabs(b2["at"].get<double>() - Z[i]) > span * 0.08;
    if (!apart) continue;
    best.push_back({{"at", Z[i]}, {"area", A[i]}, {"rings", R[i]}});
    if (best.size() >= 3) break;
  }
  q.value = {{"at", at}, {"area", area}, {"rings", rings}, {"best", best}, {"lo", lo}, {"hi", hi}};
  return q;
}

// ------------------------------------------------------------ Cut off

namespace {
// What the view of a cut asks for: which triangles go, what share of the body that is, and the tabs.
struct CutView : GlueView {
  std::vector<uint8_t> goes;
  double share = 0;
  // Each plane that frees something, felt for its tabs.
  struct Side {
    std::shared_ptr<const glue::Edge> edge;
    int no;
    bool copy;
  };
  std::vector<Side> sides;
  bool several = false;
};
std::vector<glue::Made> tabsOn(const std::vector<CutView::Side>& sides, const nlohmann::json& glueOn, bool several, std::vector<std::string>& notes) {
  std::vector<glue::Made> out;
  std::map<int, std::vector<glue::Tab>> mine;  // by plane, for its copy
  for (const CutView::Side& s : sides) {
    std::vector<glue::Ask> asks;
    if (s.copy)
      for (const glue::Tab& t : mine[s.no]) asks.push_back({t.s, V3{t.at[0], -t.at[1], t.at[2]}});
    else
      for (const auto& t : glueOn["tabs"])
        if (t.is_object() && int(t.value("k", 0.0)) == s.no) asks.push_back({t.value("s", 0.5), std::nullopt});
    out.push_back(glue::make(*s.edge, asks));
    for (const std::string& n : out.back().notes) notes.push_back(several ? "Plane " + std::to_string(s.no + 1) + (s.copy ? ", other side: " : ": ") + n : n);
    if (!s.copy) mine[s.no] = out.back().tabs;
  }
  return out;
}
StepOut cutOff(const Mesh& mesh, const work::Body& body, const nlohmann::json& params, const Tape& tape, CutView* view) {
  const nlohmann::json split = params.value("split", nlohmann::json());
  const nlohmann::json glueOn = split.is_object() ? split.value("glue", nlohmann::json()) : nlohmann::json();
  struct Cut {
    V3 at, n, up;
    double w, h;
    int no;     // the plane's number
    bool copy;  // its mirror image
  };
  std::vector<Cut> cuts;
  int numbers = 0;
  for (const auto& j : params.value("cuts", nlohmann::json::array())) {
    Cut c{v3(j["at"]), unit(v3(j["normal"])), j.contains("up") ? v3(j["up"]) : V3{0, 0, 1}, j.value("w", 10.0), j.value("h", 10.0), numbers++, false};
    cuts.push_back(c);
    if (params.value("mirror", false)) cuts.push_back({{c.at[0], -c.at[1], c.at[2]}, {c.n[0], -c.n[1], c.n[2]}, {c.up[0], -c.up[1], c.up[2]}, c.w, c.h, c.no, true});
  }
  if (cuts.empty()) throw StepError("Place a cutting plane first.");
  const manifold::Box bb = body.solid.BoundingBox();
  const double total = body.solid.Volume();
  // What each plane frees, looked at on the body without its tape: the pieces ahead of it
  // whose cut lies inside the plane's rectangle. `away` covers those and nothing else.
  struct Freed {
    CutFrame f;
    Manifold away;
    CrossSection neck;
    int no;
    bool copy;
  };
  std::vector<Freed> freed;
  int missed = 0;
  bool wider = false;
  double gone = 0;
  Tape held = tape;  // the tape that counts
  std::vector<std::string> notes;
  const bool tabbed = hasTabs(glueOn);
  // For the view, what goes can be told without cutting it out, unless two planes free the same
  // piece between them.
  for (const bool light : {true, false}) {
    if (light && !view) continue;
    Manifold now = body.solid;
    std::vector<manifold::Box> boxes;
    if (view) view->goes.assign(mesh.faceCount(), 0);
    freed.clear(), notes.clear(), missed = 0, wider = false, gone = 0, held = tape;
    for (const Cut& c : cuts) {
      const CutFrame f = frameOf(c.n, c.at, &c.up);
      const Manifold front = now.SplitByPlane({c.n[0], c.n[1], c.n[2]}, dot(c.n, c.at)).first.Transform(f.toLocal());
      const Lumps lumps(front);
      const std::vector<Lumps::Cap> caps = lumps.caps();
      std::vector<bool> free(lumps.all.size(), false);
      manifold::Box reach;
      double volume = 0;
      for (size_t i = 0; i < free.size(); ++i) {
        if (!(caps[i].area > 0)) continue;
        const manifold::Rect& r = caps[i].box;
        // (As the page draws it: the width runs along `up` (local y), the height across it (local x).)
        free[i] = r.min.y >= -c.w / 2 - 0.05 && r.max.y <= c.w / 2 + 0.05 && r.min.x >= -c.h / 2 - 0.05 && r.max.x <= c.h / 2 + 0.05;
        wider = wider || (!free[i] && r.min.y < c.w / 2 && r.max.y > -c.w / 2 && r.min.x < c.h / 2 && r.max.x > -c.h / 2);
        if (free[i]) reach.Union(lumps.all[i].box.min), reach.Union(lumps.all[i].box.max), volume += lumps.all[i].volume;
      }
      if (std::find(free.begin(), free.end(), true) == free.end()) {
        ++missed;
        continue;
      }
      // (a hollow shut up inside what goes, goes with it)
      for (size_t i = 0; i < free.size(); ++i)
        if (!free[i] && lumps.all[i].volume < 0 && !(caps[i].area > 0) && holds(reach, lumps.all[i].box, 0)) {
          const vec3 in = lumps.all[i].box.Center();
          for (size_t k = 0; k < free.size() && !free[i]; ++k) free[i] = free[k] && lumps.all[k].volume > 0 && holds(lumps.all[k].box, lumps.all[i].box, 0) && !(lumps.pick([k](size_t j) { return j == k; }) ^ Manifold::Cube({0.02, 0.02, 0.02}, true).Translate(in)).IsEmpty();
          if (free[i]) volume += lumps.all[i].volume;
        }
      const auto goes = [&](size_t i) { return bool(free[i]); };
      if (view) lumps.faces(body.bodyId, goes, [&](size_t k) { view->goes[k] = 1; });
      CrossSection neck;
      if (!light || tabbed || !tape.empty()) neck = CrossSection(lumps.pick(goes).Slice(1e-4));
      Manifold away;
      if (!light) {
        // A block round what goes; what else reaches into it is left out of it.
        const vec3 lo(reach.min.x - 0.5, reach.min.y - 0.5, 0), hi = reach.max + vec3(0.5, 0.5, 0.5);
        away = Manifold::Cube(hi - lo).Translate(lo);
        const manifold::Box all = away.BoundingBox();
        const Manifold other = lumps.pick([&](size_t i) { return !free[i] && lumps.all[i].box.DoesOverlap(all); });
        if (!other.IsEmpty() && (other ^ away).Volume() > 1e-9) away = away - other;
        away = away.Transform(f.toWorld());
        const Manifold after = now - away;
        if (after.Status() != Manifold::Error::NoError || std::fabs(now.Volume() - after.Volume() - volume) > 1e-3 + volume * 1e-3) throw StepError("The part cannot be cut free cleanly here. Move the plane a little.");
        now = after;
      }
      gone += volume;
      // Tape all over the cut would only leave a lump of the part: there the cut goes through it.
      if (!split.is_object() && !tape.empty()) {
        const manifold::Rect r = neck.Bounds();
        manifold::Box there;
        for (const vec2& p : {r.min, r.max, vec2(r.min.x, r.max.y), vec2(r.max.x, r.min.y)}) there.Union(f.toWorld() * manifold::vec4(p.x, p.y, 0, 1));
        const Manifold cover = tapeSolid(tape, {there});
        if (!cover.IsEmpty() && (neck - sectionAt(cover, f, 1e-4)).Area() < 0.02 * neck.Area()) {
          held.erase(std::remove_if(held.begin(), held.end(), [&](const TapeSpot& s) {
            const V3 d{s.at[0] - f.o[0], s.at[1] - f.o[1], s.at[2] - f.o[2]};
            const double x = dot(f.u, d), y = dot(f.v, d), z = dot(f.n, d);
            return std::hypot(std::max({r.min.x - x, 0.0, x - r.max.x}), std::max({r.min.y - y, 0.0, y - r.max.y}), z) < s.r;
          }), held.end());
          notes.push_back("The masking tape covers the whole cut, so the part was cut off straight through the tape.");
        }
      }
      freed.push_back({f, away, neck, c.no, c.copy}), boxes.push_back(reach.Transform(f.toWorld()));
    }
    bool shared = false;
    for (size_t i = 0; i < boxes.size(); ++i)
      for (size_t k = 0; k < i; ++k) shared = shared || boxes[i].DoesOverlap(boxes[k]);
    if (!light || !shared) break;
  }
  if (freed.empty()) throw StepError(wider ? "Nothing is cut off: the plane does not go all the way through the part. Make it bigger, or turn it round with Flip side." : "Nothing is cut off. Turn the plane round with Flip side.");
  if (gone > total * 0.5) throw StepError("This would cut off most of the model: make the plane bigger, so it cuts the part free, or flip it.");
  if (missed) notes.push_back(missed == 1 ? "One of the planes cut nothing off." : std::to_string(missed) + " of the planes cut nothing off.");
  nlohmann::json info = {{"how", "exact"}, {"changed", 1}, {"capped", freed.size()}};
  if (missed) info["missed"] = missed;
  if (view) {
    view->share = gone / total, view->notes = notes;
    // (what the tape holds on to does not go)
    if (!split.is_object() && !held.empty()) {
      const std::vector<uint8_t> under = tapedFaces(mesh.pos, mesh.idx, held);
      for (size_t f = 0; f < under.size(); ++f)
        if (under[f]) view->goes[f] = 0;
    }
    if (!tabbed) return {};
  }
  // The glue tabs of each plane, on the body or on the part. A mirrored copy of a plane gets those
  // of its own plane at the same places, each fitted to the wall on its own side.
  const bool onPart = glueOn.is_object() && glueOn.value("on", std::string("body")) == "part", several = numbers > 1 || params.value("mirror", false);
  std::vector<CutView::Side> sides;
  if (tabbed) {
    const Manifold walls = only(body, work::Kind::Wall), skins = only(body, work::Kind::Skin);
    for (const Freed& p : freed) {
      const CutFrame& f = p.f;
      const CutFrame g = onPart ? frameOf({-f.n[0], -f.n[1], -f.n[2]}, f.o, &f.v) : f;
      const CrossSection neck = onPart ? p.neck.Mirror({1, 0}) : p.neck, filled = outerFill(neck);
      sides.push_back({edgeAsLaid(glueOn, [&](const Lay& lay) { return glue::edgeOf(walls, skins, body.lidId, filled + seenOutline(neck.ToPolygons(), 0.1, lay.then(f.v)[2] > 0.9), lay.plane(g), shapeOf(glueOn), tape); }), p.no, p.copy});
    }
  }
  if (view) {
    view->sides = std::move(sides), view->several = several;
    return {};
  }
  const std::vector<glue::Made> made = tabsOn(sides, glueOn, several, notes);
  std::vector<Manifold> all;
  for (const Freed& p : freed) all.push_back(p.away);
  const Manifold side = allBut(bb, Manifold::BatchBoolean(all, manifold::OpType::Add));
  if (!split.is_object()) {
    // Cut off: the part goes; the cut closed, or left open.
    const bool open = params.value("open", false);
    Kept k = keepSide(body, side, touching(held, side), open);
    notes.insert(notes.end(), k.notes.begin(), k.notes.end());
    if (k.halves.over) notes.push_back("The masking tape kept a piece of the part. Take the tape off there for a flat cut.");
    tellLoose(k.loose.size(), notes);
    info["crumbs"] = k.done.crumbs, info["warnings"] = wordsOf(notes);
    if (open || !newFaces(k.done)) info["capped"] = 0;
    return {std::move(k.done.mesh), info};
  }
  // Split off: the part kept as its own piece, straight through any tape, pins between
  // them, moved apart.
  const work::Halves h = work::divide(body, side);
  const int count = split.value("count", 0);
  const double dia = split.value("diameter", 1.0), len = split.value("length", 2.0), clr = split.value("clearance", 0.15), gap = split.value("gap", 5.0);
  const std::string on = split.value("on", std::string("auto"));
  Part rest{h.in, {}};
  std::vector<Part> parts;
  // (each piece with the plane that freed it)
  {
    const Lumps lumps(h.rest);
    std::vector<size_t> by(lumps.all.size(), 0);
    if (freed.size() > 1)
      for (size_t i = 0; i < by.size(); ++i) {
        const Manifold piece = lumps.pick([&](size_t j) { return j == i; });
        double most = -1;
        for (size_t c = 0; c < freed.size(); ++c) {
          const double v = std::fabs((piece ^ freed[c].away).Volume());
          if (v > most) most = v, by[i] = c;
        }
      }
    for (size_t c = 0; c < freed.size(); ++c) parts.push_back({freed.size() == 1 ? h.rest : lumps.pick([&](size_t i) { return by[i] == c; }), {}});
  }
  int pins = 0;
  std::vector<Mesh> meshes;
  if (count > 0) {
    if (body.anySkin()) notes.push_back("No pins: the body is a single skin, with no wall to make them in. Give the body a wall first.");
    else
      for (size_t c = 0; c < freed.size(); ++c) {
        const CutFrame& f = freed[c].f;
        // Auto: the hole in the piece with more behind it (the bigger, usually the body),
        // so the pins stand on the other (as the page's own code chooses).
        const bool onBody = on == "body" || (on == "auto" && parts[c].solid.Volume() > rest.solid.Volume());
        const Manifold part = parts[c].solid;
        const CrossSection neck = outerFill(freed[c].neck);
        // (clear of the glue tabs, with the boss round a pin)
        CrossSection room = freed[c].neck;
        if (!made.empty())
          for (const glue::Tab& t : made[c].tabs) room = room - CrossSection::NonZero(t.solid.Transform(f.toLocal()).Project()).Offset(dia / 2 + clr + 0.7, CrossSection::JoinType::Round);
        // The frame looks the way the pins stick out; the part itself fills its own side, and in
        // the body a pin stays within the neck carried on.
        const auto outline = [&, onBody](double z) { return outerFill(sectionAt(part, f, std::max(1e-4, onBody ? z : -z))); };
        if (onBody) pins += pinned(rest, parts[c], f, room, Room([&](double) { return neck; }), Room(outline), count, dia, len, clr, tape);
        else {
          const CutFrame g = frameOf({-f.n[0], -f.n[1], -f.n[2]}, f.o, &f.v);  // (its u runs the other way)
          const auto turned = [](const CrossSection& s) { return s.Mirror({1, 0}); };
          const CrossSection back = turned(neck);
          pins += pinned(parts[c], rest, g, turned(room), Room([&](double z) { return turned(outline(z)); }), Room([&](double) { return back; }), count, dia, len, clr, tape);
        }
      }
    if (!body.anySkin() && pins < count * int(freed.size())) notes.push_back("There was room for " + std::to_string(pins) + " of the " + std::to_string(count * int(freed.size())) + " pins.");
  }
  int glues = 0;
  std::vector<std::vector<Mesh>> loose(parts.size() + 1);  // (the body's own last)
  for (size_t c = 0; c < made.size(); ++c) {
    glued(onPart ? parts[c] : rest, made[c].tabs, loose[onPart ? c : parts.size()]);
    glues += int(made[c].tabs.size());
  }
  // Each piece of the part moves away along its own cut (a mirrored pair, or two cuts
  // facing different ways, each goes its own way, not into the body).
  work::FinishOptions o;
  if (body.anySkin()) o.airy = {h.cutId};
  o.parts = o.bound = rest.added;
  const work::Done d = work::finish(body, rest.solid, o);
  meshes.push_back(d.mesh);
  for (Mesh& m : loose.back()) meshes.push_back(std::move(m));
  int crumbs = d.crumbs;
  for (size_t c = 0; c < parts.size(); ++c) {
    if (parts[c].solid.IsEmpty()) continue;
    o.parts = o.bound = parts[c].added;
    work::Done p = work::finish(body, parts[c].solid, o);
    const V3& n = freed[c].f.n;
    moveMesh(p.mesh, {n[0] * gap, n[1] * gap, n[2] * gap});
    crumbs += p.crumbs, meshes.push_back(std::move(p.mesh));
    for (Mesh& m : loose[c]) moveMesh(m, {n[0] * gap, n[1] * gap, n[2] * gap}), meshes.push_back(std::move(m));
  }
  for (const std::string& s : body.notes) notes.push_back(s);
  tellLoose(looseBits(body, rest.solid).size(), notes);
  if (!newFaces(d)) info["capped"] = 0;
  if (hasTabs(glueOn)) info["glue"] = glues;
  info["split"] = true, info["pins"] = pins, info["crumbs"] = crumbs, info["warnings"] = wordsOf(notes);
  return {joinMeshes(meshes), info};
}

// The body a view was last asked about, kept as a solid: the panels ask again at every change.
struct KeptBody {
  work::Body body;
  std::map<std::string, std::shared_ptr<const glue::Edge>> edges;
  std::string key;  // and what the last planes of a cut off freed
  CutView cut;
};
constexpr const char* kView = "cut view";
std::shared_ptr<KeptBody> keptBody(const bodies::Kept& of) {
  const auto k = of->with<KeptBody>(kView, [&] {
    auto made = std::make_shared<KeptBody>();
    made->body = work::bodyOf(of->mesh);
    return made;
  }, [n = of->mesh.faceCount()](const KeptBody&) { return n * 260; });
  if (k->edges.size() > 6) k->edges.clear();
  return k;
}
}  // namespace

StepOut applyCutoffExact(const Mesh& mesh, const nlohmann::json& params, const Tape& tape) {
  bodies::of(mesh)->forget(kView);  // (the cut is made: that view is over)
  return cutOff(mesh, bodyFor(mesh), params, tape, nullptr);
}
StepOut applySliceExact(const Mesh& mesh, const nlohmann::json& params, const Tape& tape) {
  bodies::of(mesh)->forget(kView);
  return sliced(mesh, bodyFor(mesh), params, tape, nullptr);
}

// For the view, before a Slice or a Cut off is made: what goes (cut off), and the glue tabs. It is
// the step itself, up to where it would cut. params: type, params (the step's own), tape.
// Buffers: a flag per triangle that goes; the tabs' triangles, corner by corner.
QueryOut cutView(const Mesh& mesh, const nlohmann::json& asked) {
  CutView view;
  QueryOut out;
  out.value = {{"error", nullptr}, {"share", 0}, {"tabs", nlohmann::json::array()}, {"warnings", nlohmann::json::array()}};
  try {
    const bodies::Kept of = bodies::of(mesh);
    const std::shared_ptr<KeptBody> own = keptBody(of);
    KeptBody& kept = *own;
    const work::Body& body = kept.body;
    view.edges = &kept.edges;
    if (!body.ok()) throw StepError(body.why);
    const nlohmann::json params = asked.value("params", nlohmann::json::object());
    const Tape tape = tapeOf(asked.value("tape", nlohmann::json::array()));
    if (asked.value("type", std::string()) == "slice") sliced(mesh, body, params, tape, &view);
    else {
      // (only the places of the tabs changed: what the planes free is known)
      nlohmann::json same = params;
      const nlohmann::json glueOn = params.contains("split") && params["split"].is_object() ? params["split"].value("glue", nlohmann::json()) : nlohmann::json();
      if (hasTabs(glueOn)) same["split"]["glue"]["tabs"] = true;
      const std::string key = same.dump() + asked.value("tape", nlohmann::json::array()).dump();
      if (kept.key != key) kept.key.clear(), kept.cut = CutView(), cutOff(mesh, body, params, tape, &kept.cut), kept.key = key;
      view = kept.cut;
      if (hasTabs(glueOn)) {
        const std::vector<glue::Made> made = tabsOn(view.sides, glueOn, view.several, view.notes);
        for (size_t c = 0; c < made.size(); ++c)
          for (const glue::Tab& t : made[c].tabs) view.tabs.push_back({t, view.sides[c].no});
      }
    }
  } catch (const StepError& e) {
    view = CutView(), out.value["error"] = e.what();
  }
  std::vector<float> corners;
  for (const auto& [t, k] : view.tabs) {
    const Mesh m = meshOf(t.solid);
    out.value["tabs"].push_back({{"at", t.at}, {"s", t.s}, {"k", k}, {"width", t.wide}, {"reach", t.reach}, {"loose", t.loose}, {"triangles", m.faceCount()}});
    for (const uint32_t v : m.idx)
      for (int c = 0; c < 3; ++c) corners.push_back(m.pos[size_t(v) * 3 + size_t(c)]);
  }
  out.value["share"] = view.share, out.value["warnings"] = wordsOf(view.notes);
  out.buffers.push_back(bufferOf(view.goes)), out.buffers.push_back(bufferOf(corners));
  return out;
}

// ------------------------------------------------------------ Cut along a line

StepOut applyLineCutExact(const Mesh& mesh, const nlohmann::json& params, const Tape& tape) {
  if (!params.contains("regions") || !params.contains("axes")) throw StepError("The line is damaged: draw it again.");
  // The view: across the screen (ia), up it (ib), into it (depth).
  const int ia = params["axes"][0].get<int>(), ib = params["axes"][1].get<int>(), id2 = params["axes"][2].get<int>();
  Polygons polys;
  for (const auto& r : params["regions"]) {
    SimplePolygon ring;
    for (const auto& q : r) ring.push_back({q[0].get<double>(), q[1].get<double>()});
    if (ring.size() >= 3) polys.push_back(ring);
  }
  if (polys.empty()) throw StepError("The line is damaged: draw it again.");
  const work::Body body = bodyFor(mesh);
  const manifold::Box bb = body.solid.BoundingBox();
  const double lo = std::min({bb.min.x, bb.min.y, bb.min.z}) - 10, hi = std::max({bb.max.x, bb.max.y, bb.max.z}) + 10;
  // The region swept through the body along the view: local x, y, z = across, up, into.
  Manifold prism = Manifold::Extrude(CrossSection::NonZero(polys).ToPolygons(), hi - lo).Translate({0, 0, lo});
  manifold::mat3x4 T;
  for (int i = 0; i < 4; ++i)
    for (int j = 0; j < 3; ++j) T[i][j] = 0;
  T[0][ia] = 1, T[1][ib] = 1, T[2][id2] = 1;
  // (A view's axes may make a left-handed frame: the solid library turns the faces round for it.)
  prism = prism.Transform(T);
  const bool rim = params.value("rim", true);
  const double before = body.solid.Volume();
  Kept k = keepSide(body, params.value("keepInside", false) ? prism : allBut(bb, prism), tape, !rim);
  if (k.done.mesh.idx.empty()) throw StepError("This would take away the whole body. Swap the side that goes, or draw the line again.");
  const double removed = before - k.halves.in.Volume();
  if (!(removed > 1e-6)) throw StepError(k.halves.over ? "All that this line cuts lies under the masking tape. Take the tape off there first." : "The line does not cut the body. Draw it right across the body, starting and ending outside it.");
  if (before - removed < before * 0.2) throw StepError("This would take away most of the body. Swap the side that goes, or draw the line again.");
  tellLoose(k.loose.size(), k.notes);
  const int rims = rim && newFaces(k.done) ? 1 : 0, crumbs = k.done.crumbs;
  return {std::move(k.done.mesh), {{"how", "exact"}, {"removed", removed}, {"rims", rims}, {"caps", 0}, {"open", rim ? 0 : 1}, {"crumbs", crumbs}, {"warnings", wordsOf(k.notes)}}};
}

}  // namespace anvil
