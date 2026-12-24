#define _USE_MATH_DEFINES
// The Cuts, Anvil 2.0: Slice, Cut off and Cut along a line as exact solids.
//
// Anvil 1 clipped the triangles away and stitched each cut closed with a ring
// joining the outer and inner skins, which is where faults crept in on an odd
// wall. Here the body is one closed solid and each cut is exact: the cut
// faces are made by the solid library, so every piece comes out closed, wall
// and all. A cut left open (Slice without Close the cut, Cut off with Leave
// the cut open, a line cut without Close the cut edge) is the same cut with
// its cut faces taken away again.
//
// And what each tool works out for you is new too:
//   slicebest: where along the car a slice cuts the least, and simplest, section
//   neck:      the narrowest neck joining a clicked part (a mirror) to the body
// A body that is not one closed solid is handed back (info.fallback), and the
// page cuts it the Anvil 1 way.
#include <algorithm>
#include <array>
#include <cmath>
#include <vector>

#include <manifold/cross_section.h>
#include <manifold/manifold.h>

#include "queries.h"
#include "rays.h"
#include "steps.h"

namespace anvil {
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
V3 v3(const nlohmann::json& j) { return {j[0].get<double>(), j[1].get<double>(), j[2].get<double>()}; }

// The body as one closed solid (empty when it is not), with its own id so its
// faces can be told from the cut faces afterwards.
Manifold solidOf(const Mesh& mesh) {
  MeshGL64 gl;
  gl.numProp = 3;
  gl.vertProperties.assign(mesh.pos.begin(), mesh.pos.end());
  gl.triVerts.assign(mesh.idx.begin(), mesh.idx.end());
  gl = gl.Merge();  // (it hands back the joined mesh)
  Manifold m(gl);
  if (m.Status() != Manifold::Error::NoError || m.IsEmpty() || !(m.Volume() > 0)) return Manifold();
  return m.AsOriginal();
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

// A solid as a mesh. dropCut: take away the faces the cuts made (an open cut).
Mesh meshOf(const Manifold& m, bool dropCut, uint32_t bodyId) {
  const MeshGL64 out = m.GetMeshGL64();
  Mesh r;
  r.pos.resize(out.NumVert() * 3);
  for (size_t v = 0; v < out.NumVert(); ++v)
    for (int k = 0; k < 3; ++k) r.pos[v * 3 + k] = (float)out.vertProperties[v * out.numProp + k];
  if (!dropCut) {
    r.idx.assign(out.triVerts.begin(), out.triVerts.end());
    return r;
  }
  for (size_t run = 0; run + 1 < out.runIndex.size(); ++run) {
    if (out.runOriginalID[run] != bodyId) continue;
    for (size_t t = out.runIndex[run]; t < out.runIndex[run + 1]; ++t) r.idx.push_back((uint32_t)out.triVerts[t]);
  }
  // (The corners only the cut faces used stay unused: the page's checks do not mind.)
  return r;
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

Manifold moved(const Manifold& m, const V3& by) { return m.Translate({by[0], by[1], by[2]}); }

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

// Pins on `onA` (sticking into the other side, along +n of the frame) and their
// holes in `onB`, at the given places on the frame's plane. Each gets a boss
// round it on both sides, kept inside the outer skin (`fill`, the section's
// outer outlines filled), so a pin fits on a wall thinner than the pin.
void addPins(Manifold& onA, Manifold& onB, const CutFrame& f, const std::vector<vec2>& spots, double dia, double len, double clr, bool intoPlus, const CrossSection& fill) {
  const double rb = dia / 2 + clr + 0.6;
  for (const vec2& s : spots) {
    const CrossSection boss = CrossSection::Circle(rb).Translate(s) ^ fill;
    if (boss.Area() > 0) {
      const Manifold bA = Manifold::Extrude(boss.ToPolygons(), 1.2).Translate({0, 0, intoPlus ? -1.2 : 0.0});
      const Manifold bB = Manifold::Extrude(boss.ToPolygons(), len + clr + 0.6).Translate({0, 0, intoPlus ? 0.0 : -(len + clr + 0.6)});
      onA = onA + bA.Transform(f.toWorld());
      onB = onB + bB.Transform(f.toWorld());
    }
    const double z0 = intoPlus ? 0 : -len, zh0 = intoPlus ? 0 : -(len + clr);
    Manifold pin = Manifold::Cylinder(len, dia / 2, dia / 2).Translate({s.x, s.y, z0});
    Manifold hole = Manifold::Cylinder(len + clr, dia / 2 + clr, dia / 2 + clr).Translate({s.x, s.y, zh0});
    // The pin reaches a little back into its own side, so it joins it.
    pin = pin + Manifold::Cylinder(0.6, dia / 2, dia / 2).Translate({s.x, s.y, intoPlus ? -0.6 : 0.0});
    onA = onA + pin.Transform(f.toWorld());
    onB = onB - hole.Transform(f.toWorld());
  }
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

// Crumbs a cut cut loose (under a cubic millimetre) go; the model's own small
// parts (the same box before the cut) stay. Returns how many went.
int dropCrumbs(Manifold& out, const Manifold& before) {
  const std::vector<Manifold> pieces = out.Decompose();
  if (pieces.size() < 2) return 0;
  std::vector<manifold::Box> own;
  for (const Manifold& p : before.Decompose()) own.push_back(p.BoundingBox());
  const auto same = [&](const manifold::Box& b) {
    for (const manifold::Box& o : own)
      if (std::fabs(o.min.x - b.min.x) < 0.01 && std::fabs(o.min.y - b.min.y) < 0.01 && std::fabs(o.min.z - b.min.z) < 0.01 && std::fabs(o.max.x - b.max.x) < 0.01 && std::fabs(o.max.y - b.max.y) < 0.01 && std::fabs(o.max.z - b.max.z) < 0.01) return true;
    return false;
  };
  std::vector<Manifold> keep;
  int dropped = 0;
  for (const Manifold& p : pieces)
    if (p.Volume() < 1.0 && !same(p.BoundingBox())) ++dropped;
    else keep.push_back(p);
  if (dropped) out = Manifold::BatchBoolean(keep, manifold::OpType::Add);
  return dropped;
}

StepOut handBack(const Mesh& mesh, const char* why) { return {mesh, {{"fallback", true}, {"why", why}}}; }

}  // namespace

// ------------------------------------------------------------ Floor line

namespace {
// A slice of the body filled the way it is seen from outside along the floor:
// each row (along x) filled from its first wall to its last, each column (along
// y) the same, and the two kept where they meet. A recess (the face behind a
// splitter, a sill tucked in) stays outside; a wheel arch open at the side does
// not let the outline in, as its liner closes it from the front and back.
CrossSection seenOutline(const Polygons& sec, double cell) {
  if (sec.empty()) return CrossSection();
  double lo[2] = {INFINITY, INFINITY}, hi[2] = {-INFINITY, -INFINITY};
  for (const auto& poly : sec)
    for (const vec2& p : poly)
      for (int k = 0; k < 2; ++k) lo[k] = std::min(lo[k], p[k]), hi[k] = std::max(hi[k], p[k]);
  CrossSection fill[2];
  for (int a = 0; a < 2; ++a) {  // a: the axis the rows run along
    const int b = 1 - a;
    Polygons rects;
    for (double t = lo[b] + cell / 2; t < hi[b]; t += cell) {
      double mn = INFINITY, mx = -INFINITY;
      for (const auto& poly : sec)
        for (size_t i = 0; i < poly.size(); ++i) {
          const vec2 &p = poly[i], &q = poly[(i + 1) % poly.size()];
          if ((p[b] <= t) == (q[b] <= t)) continue;
          const double x = p[a] + (q[a] - p[a]) * (t - p[b]) / (q[b] - p[b]);
          mn = std::min(mn, x), mx = std::max(mx, x);
        }
      if (!(mx > mn)) continue;
      const double t0 = t - cell / 2 - 1e-4, t1 = t + cell / 2 + 1e-4;
      SimplePolygon r(4);
      r[0][a] = mn, r[0][b] = t0;
      r[1][a] = mx, r[1][b] = t0;
      r[2][a] = mx, r[2][b] = t1;
      r[3][a] = mn, r[3][b] = t1;
      if (a == 1) std::reverse(r.begin(), r.end());  // counter-clockwise either way
      rects.push_back(r);
    }
    fill[a] = CrossSection(rects);
  }
  return fill[0] ^ fill[1];
}
}  // namespace

// The underside opened (Anvil 2.0): everything below the floor line cut away
// exactly, the wall left square along the cut. The line may rake: at at the
// front, atRear at the back. With a lip, a body with a floor pan keeps the full
// depth of its sides: only what lies inside the bottom outline, less the lip, is
// opened, up to openTo (the floor pan), as well as everything below the line.
// Squish is the step's own code.
StepOut applyFloorExact(const Mesh& mesh, const nlohmann::json& params, const Tape& tape) {
  if (params.value("mode", std::string("cut")) != "cut") return handBack(mesh, "squish");
  if (!tape.empty()) return handBack(mesh, "masking tape");
  if (!params.contains("at")) return handBack(mesh, "no line");
  Manifold body = solidOf(mesh);
  if (body.IsEmpty()) return handBack(mesh, "the body is not one closed solid");
  const uint32_t id = body.OriginalID();
  const manifold::Box bb = body.BoundingBox();
  const double zF = params["at"].get<double>(), zR = params.value("atRear", zF);
  const double xF = bb.min.x, xR = bb.max.x, slope = (zR - zF) / std::max(1e-9, xR - xF);
  // Kept: above the line (the plane's normal points up into what stays).
  const V3 n = unit({-slope, 0, 1});
  const double off = dot(n, {xF, 0, zF});
  auto [above, below] = body.SplitByPlane({n[0], n[1], n[2]}, off);
  if (above.IsEmpty()) throw StepError("The floor line is above the whole car: lower it.");
  if (below.IsEmpty()) throw StepError("The floor line is below the car: raise it to open the underside.");
  Manifold out = above;
  double opened = 0;
  const double lip = params.value("lip", 0.0);
  if (lip > 0) {
    // The bottom outline: the body just above the line, seen from above, less the lip.
    // The lip follows the body's outline at every height up to openTo, as seen
    // from outside: a band at a time, the outline at its foot and at its top
    // (whichever is the smaller), less the lip, is opened. A face set back above
    // a splitter, or a sill tucked in at the bottom, keeps its lip behind it.
    const double zMid = (zF + zR) / 2, openTo = params.value("openTo", zMid + 3.0);
    const double zTop = std::max(zF, zR) + 0.05, band = 0.1, cell = 0.1;
    std::vector<Manifold> slabs;
    CrossSection foot = seenOutline(out.Slice(zTop), cell);
    for (double z = zTop; z < openTo - 1e-6; z += band) {
      const double z1 = std::min(openTo, z + band);
      const CrossSection top = seenOutline(out.Slice(std::min(z1, openTo - 0.01)), cell);
      const CrossSection inner = (foot ^ top).Offset(-lip, CrossSection::JoinType::Round);
      if (inner.Area() > 0) {
        const double zb = z == zTop ? bb.min.z - 1 : z - 0.01;
        slabs.push_back(Manifold::Extrude(inner.ToPolygons(), z1 - zb).Translate({0, 0, zb}));
      }
      foot = top;
    }
    if (!slabs.empty()) {
      const double v0 = out.Volume();
      out = out - Manifold::BatchBoolean(slabs, manifold::OpType::Add);
      opened = v0 - out.Volume();
    }
  }
  const int crumbs = dropCrumbs(out, body);
  // Pieces the cut set free go, and are listed: of each piece the body had
  // before, only its biggest remainder stays. An inside box hung from the floor
  // pan (a front compartment, a fuel tank) comes loose when the floor opens;
  // a body made of separate pieces keeps every one of them.
  nlohmann::json loose = nlohmann::json::array(), looseAt = nlohmann::json::array();
  {
    const std::vector<Manifold> parts = out.Decompose();
    if (parts.size() > 1) {
      const std::vector<Manifold> before = body.Decompose();
      std::vector<int> owner(parts.size(), -1);
      for (size_t i = 0; i < parts.size(); ++i) {
        if (before.size() == 1) { owner[i] = 0; continue; }
        double best = 0;
        for (size_t k = 0; k < before.size(); ++k) {
          const double v = (parts[i] ^ before[k]).Volume();
          if (v > best) { best = v; owner[i] = (int)k; }
        }
      }
      std::vector<int> biggest(before.size(), -1);
      for (size_t i = 0; i < parts.size(); ++i) {
        const int o = owner[i];
        if (o < 0) continue;
        if (biggest[o] < 0 || parts[i].Volume() > parts[biggest[o]].Volume()) biggest[o] = (int)i;
      }
      std::vector<Manifold> keep;
      for (size_t i = 0; i < parts.size(); ++i) {
        const int o = owner[i];
        if (o >= 0 && biggest[o] == (int)i) { keep.push_back(parts[i]); continue; }
        const manifold::Box pb = parts[i].BoundingBox();
        loose.push_back(parts[i].Volume());
        looseAt.push_back({(pb.min.x + pb.max.x) / 2, (pb.min.y + pb.max.y) / 2, (pb.min.z + pb.max.z) / 2});
      }
      if (!loose.empty()) out = Manifold::BatchBoolean(keep, manifold::OpType::Add);
    }
  }
  const bool closeWalls = params.value("closeWalls", true);
  return {meshOf(out, !closeWalls, id), {{"how", "exact"}, {"pressed", 0}, {"walls", closeWalls ? 1 : 0}, {"opened", opened}, {"crumbs", crumbs}, {"loose", loose}, {"looseAt", looseAt}}};
}

// ------------------------------------------------------------ Wheel arches and Guide cut

// Shape › Wheel arches and the guide's room (Anvil 2.0): each cut taken out exactly, a
// cylinder across the car (an arch) or upright round the guide post up to its top. The
// wall along the cut is closed by the cut itself on a closed body; nothing under masking
// tape is cut. A model that is not one closed solid: the step's own code.
namespace {
int roundSegments(double r) { return std::clamp(int(std::ceil(2 * M_PI * r / 0.1)), 48, 720); }
StepOut cutAway(const Mesh& mesh, const std::vector<Manifold>& cuts, const Tape& tape, bool closeWalls, const char* what) {
  Manifold body = solidOf(mesh);
  if (body.IsEmpty()) return handBack(mesh, "the body is not one closed solid");
  if (cuts.empty()) return {mesh, {{"removed", 0}, {"walls", 0}, {"how", "exact"}}};
  const uint32_t id = body.OriginalID();
  Manifold away = Manifold::BatchBoolean(cuts, manifold::OpType::Add);
  if (!tape.empty()) {
    std::vector<Manifold> spots;
    for (const auto& t : tape) spots.push_back(Manifold::Sphere(t.r, manifold::CircularQuality{48}).Translate(vec3(t.at[0], t.at[1], t.at[2])));
    away = away - Manifold::BatchBoolean(spots, manifold::OpType::Add);
  }
  const double v0 = body.Volume();
  const Manifold out = body - away;
  const double removed = v0 - out.Volume();
  if (removed <= 1e-9) return {mesh, {{"removed", 0}, {"walls", 0}, {"how", "exact"}}};
  (void)what;
  // (a wall closed for each cut that met the body; one beside it closes nothing)
  int met = 0;
  for (const auto& c : cuts)
    if ((body ^ c).Volume() > 1e-9) ++met;
  return {meshOf(out, !closeWalls, id), {{"removed", 1}, {"walls", closeWalls ? met : 0}, {"cutsMet", met}, {"volume", removed}, {"how", "exact"}}};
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
  return cutAway(mesh, cuts, tape, params.value("closeWalls", true), "arch");
}

StepOut applyGuideCutExact(const Mesh& mesh, const nlohmann::json& params, const Tape& tape) {
  const double x = params.value("x", NAN), y = params.value("y", 0.0), r = params.value("r", 0.0), top = params.value("top", NAN);
  if (!(r > 0) || !std::isfinite(x) || !std::isfinite(top)) throw StepError("The guide cut is damaged. Remove the step and cut again.");
  double zlo = INFINITY;
  for (size_t v = 0; v < mesh.vertexCount(); ++v) zlo = std::min(zlo, double(mesh.pos[v * 3 + 2]));
  if (!(top > zlo)) return {mesh, {{"removed", 0}, {"walls", 0}, {"how", "exact"}}};
  const Manifold cup = Manifold::Cylinder(top - (zlo - 1), r, r, manifold::CircularQuality{roundSegments(r)}).Translate(vec3(x, y, zlo - 1));
  return cutAway(mesh, {cup}, tape, params.value("closeWalls", true), "guide");
}

// ------------------------------------------------------------ Chop top

// Shape › Chop top and rake (as src/geometry/chop.ts, to the same numbers): the window band
// squeezed so the roof comes down by front .. rear mm, the roof keeping its shape, the
// windscreen its angle when asked (lean); then the body turned about the rear axle so the
// nose comes down by rake mm. The corners move, the triangles stay: no remeshing, a flat
// panel stays flat (the squeeze is straight within the band).
StepOut applyChopExact(const Mesh& mesh, const nlohmann::json& params, const Tape&) {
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
  StepOut out;
  out.mesh = mesh;
  size_t moved = 0;
  for (size_t v = 0; v < mesh.vertexCount(); ++v) {
    float* q = &out.mesh.pos[v * 3];
    const double x = q[0];
    double z = q[2];
    const double t = std::clamp((x - noseX) / len, 0.0, 1.0), drop = front + (rear - front) * t;
    const double z0 = z;
    if (drop != 0 && z > belt) z = z >= top ? z - drop : belt + ((z - belt) * (band - drop)) / band;
    double x1 = lean != 0 ? x - (z0 - z) * lean : x;
    if (angle != 0) {
      const double dx = x1 - pivot;
      x1 = pivot + dx * c - z * sn;
      z = dx * sn + z * c;
    }
    const float nx = float(x1), nz = float(z);
    if (nx != q[0] || nz != q[2]) ++moved;
    q[0] = nx, q[2] = nz;
  }
  out.info = {{"moved", moved}};
  return out;
}

// ------------------------------------------------------------ Slice

StepOut applySliceExact(const Mesh& mesh, const nlohmann::json& params, const Tape& tape) {
  if (!tape.empty()) return handBack(mesh, "masking tape");
  if (!params.contains("planeN")) return handBack(mesh, "no plane");
  // Glue tabs are made the Anvil 1 way (with the step's own code).
  const std::string joint = params.value("joint", std::string(""));
  if (params.contains("glue") && params["glue"].is_object() && joint.empty()) return handBack(mesh, "glue tabs");
  Manifold body = solidOf(mesh);
  if (body.IsEmpty()) return handBack(mesh, "the body is not one closed solid");
  const uint32_t id = body.OriginalID();
  const V3 n = unit(v3(params["planeN"]));
  const double c = params.value("planeC", 0.0);
  const std::string keep = params.value("keep", std::string("below"));
  const bool cap = params.value("cap", false);
  const auto [above, below] = body.SplitByPlane({n[0], n[1], n[2]}, c);
  if (keep == "below" || keep == "above") {
    Manifold k = keep == "below" ? below : above;
    if (k.IsEmpty()) throw StepError("This cut would remove the whole model. Keep the other side.");
    const int crumbs = dropCrumbs(k, body);
    return {meshOf(k, !cap, id), {{"how", "exact"}, {"changed", 1}, {"capped", cap ? 1 : 0}, {"crumbs", crumbs}}};
  }
  if (keep != "both") throw StepError("Choose which side to keep.");
  if (above.IsEmpty() || below.IsEmpty()) throw StepError("The plane does not cut the body: move it onto the body.");
  Manifold lo = below, hi = above;
  const CutFrame f = frameOf(n, {n[0] * c, n[1] * c, n[2] * c});
  nlohmann::json warnings = nlohmann::json::array();
  int pins = 0;
  if (joint == "lap" || joint == "pins") {
    const CrossSection sec = sectionAt(body, f);
    if (joint == "lap") {
      // A lip on the lower piece, the inner half of the wall, into a rebate in the upper one.
      const double t = params.value("wall", 1.0), depth = params.value("lapDepth", std::max(1.5, 2 * t)), clr = params.value("clearance", 0.15);
      // The outside: the section's hull (a body open underneath has no inside to
      // fill); the lip is the wall more than half the wall in from it.
      const CrossSection lip = sec ^ (outerFill(sec) + sec.Hull()).Offset(-t / 2, CrossSection::JoinType::Round);
      if (lip.Area() > 0) {
        lo = lo + Manifold::Extrude(lip.ToPolygons(), depth + 0.3).Translate({0, 0, -0.3}).Transform(f.toWorld());
        // (The lip reaches 0.3 back into the lower piece so it joins it.)
        hi = hi - Manifold::Extrude(lip.Offset(clr, CrossSection::JoinType::Round).ToPolygons(), depth + clr).Transform(f.toWorld());
      } else warnings.push_back("The wall is too thin here for a lap joint.");
    } else {
      const double dia = params.value("pinDiameter", 1.0), len = params.value("pinLength", 2.0), clr = params.value("clearance", 0.15);
      const auto spots = pinSpots(sec.ToPolygons(), params.value("pins", 2), 0.15);
      if ((int)spots.size() < params.value("pins", 2)) warnings.push_back("Not room for all the pins.");
      addPins(lo, hi, f, spots, dia, len, clr, true, outerFill(sec));
      pins = (int)spots.size();
    }
  }
  // Slivers a joint cut loose go.
  const int crumbs = dropCrumbs(lo, below) + dropCrumbs(hi, above);
  // The two moved apart along the slice's own direction.
  const double gap = params.value("gap", 10.0);
  const int k = params.value("axisIndex", 0);
  V3 by{0, 0, 0};
  by[k] = gap;
  hi = moved(hi, by);
  // (left open unless Close the cut is on; a joint needs its faces, so it closes them)
  const bool closeIt = cap || !joint.empty();
  Mesh out = joinMeshes({meshOf(lo, !closeIt, id), meshOf(hi, !closeIt, id)});
  return {std::move(out), {{"how", "exact"}, {"changed", 1}, {"capped", closeIt ? 2 : 0}, {"joint", joint.empty() ? "plain" : joint}, {"pins", pins}, {"crumbs", crumbs}, {"warnings", warnings}}};
}

// Where to slice: the section along the car (or across, or by height) at
// `steps` places, its area and how many outlines it has (a simple section is
// one ring of wall; windows, wings and details add outlines).
QueryOut sliceBest(const Mesh& mesh, const nlohmann::json& params) {
  Manifold body = solidOf(mesh);
  QueryOut q;
  if (body.IsEmpty()) {
    q.value = {{"error", "The body is not one closed solid yet: hollow it first."}};
    return q;
  }
  const int k = params.value("axisIndex", 0), steps = std::clamp(params.value("steps", 120), 10, 400);
  // The axis to z.
  manifold::mat3x4 T;
  for (int i = 0; i < 4; ++i)
    for (int j = 0; j < 3; ++j) T[i][j] = 0;
  // new z = old axis k; new x, y = the other two.
  const int a = (k + 1) % 3, b = (k + 2) % 3;
  T[k][2] = 1, T[a][0] = 1, T[b][1] = 1;
  const Manifold m = body.Transform(T);
  const manifold::Box box = m.BoundingBox();
  const double lo = box.min.z, hi = box.max.z, span = hi - lo;
  nlohmann::json at = nlohmann::json::array(), area = nlohmann::json::array(), rings = nlohmann::json::array();
  std::vector<double> A(steps), R(steps), Z(steps);
  for (int i = 0; i < steps; ++i) {
    const double z = lo + span * (i + 0.5) / steps;
    const CrossSection s = m.Slice(z);
    Z[i] = z, A[i] = s.Area(), R[i] = (double)s.ToPolygons().size();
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

StepOut applyCutoffExact(const Mesh& mesh, const nlohmann::json& params, const Tape& tape) {
  if (!tape.empty()) return handBack(mesh, "masking tape");
  const nlohmann::json split = params.value("split", nlohmann::json());
  if (split.is_object() && split.contains("glue") && split["glue"].is_object()) return handBack(mesh, "glue tabs");
  Manifold body = solidOf(mesh);
  if (body.IsEmpty()) return handBack(mesh, "the body is not one closed solid");
  const uint32_t id = body.OriginalID();
  const double total = body.Volume();
  struct Cut {
    V3 at, n, up;
    double w, h;
  };
  std::vector<Cut> cuts;
  for (const auto& j : params.value("cuts", nlohmann::json::array())) {
    Cut c{v3(j["at"]), unit(v3(j["normal"])), j.contains("up") ? v3(j["up"]) : V3{0, 0, 1}, j.value("w", 10.0), j.value("h", 10.0)};
    cuts.push_back(c);
    if (params.value("mirror", false)) cuts.push_back({{c.at[0], -c.at[1], c.at[2]}, {c.n[0], -c.n[1], c.n[2]}, {c.up[0], -c.up[1], c.up[2]}, c.w, c.h});
  }
  if (cuts.empty()) throw StepError("Place a cutting plane first.");
  Manifold rest = body, part;
  int missed = 0;
  std::vector<CutFrame> frames;
  for (size_t ci = 0; ci < cuts.size(); ++ci) {
    const Cut& c = cuts[ci];
    const CutFrame f = frameOf(c.n, c.at, &c.up);
    const auto [front, back] = rest.SplitByPlane({c.n[0], c.n[1], c.n[2]}, dot(c.n, c.at));
    // What the rectangle frees: the pieces in front whose cut lies inside it.
    Manifold freed, other = back;
    for (const Manifold& piece : front.Decompose()) {
      const CrossSection s = sectionAt(piece, f, 1e-4);
      bool inside = s.Area() > 0;
      if (inside) {
        const manifold::Rect r = s.Bounds();
        // (As the page draws it: the width runs along `up` (local y), the height across it (local x).)
        inside = r.min.y >= -c.w / 2 - 0.05 && r.max.y <= c.w / 2 + 0.05 && r.min.x >= -c.h / 2 - 0.05 && r.max.x <= c.h / 2 + 0.05;
      }
      (inside ? freed : other) = (inside ? freed : other) + piece;
    }
    if (freed.IsEmpty()) {
      ++missed;
      continue;
    }
    rest = other, part = part + freed;
    frames.push_back(f);
  }
  if (part.IsEmpty()) throw StepError("Nothing is cut off. Turn the plane round with Flip side.");
  if (part.Volume() > total * 0.5) throw StepError("This would cut off most of the model: make the plane bigger, so it cuts the part free, or flip it.");
  nlohmann::json info = {{"how", "exact"}, {"changed", 1}, {"capped", frames.size()}};
  if (missed) info["missed"] = missed;
  if (!split.is_object()) {
    // Cut off: the part goes; the cut closed, or left open.
    info["crumbs"] = dropCrumbs(rest, body);
    return {meshOf(rest, params.value("open", false), id), info};
  }
  // Split off: the part kept as its own piece, pins between them, moved apart.
  const int count = split.value("count", 0);
  const double dia = split.value("diameter", 1.0), len = split.value("length", 2.0), clr = split.value("clearance", 0.15), gap = split.value("gap", 5.0);
  const std::string on = split.value("on", std::string("auto"));
  nlohmann::json warnings = nlohmann::json::array();
  int pins = 0;
  if (count > 0)
    for (const CutFrame& f : frames) {
      const CrossSection s = sectionAt(part, f, 1e-4);
      const auto spots = pinSpots(s.ToPolygons(), count, 0.15);
      if ((int)spots.size() < count) warnings.push_back("Not room for all the pins on a cut.");
      // Auto: the hole in the piece with more behind it (the bigger, usually the body),
      // so the pins stand on the other (as the page's own code chooses).
      const bool onBody = on == "body" || (on == "auto" && part.Volume() > rest.Volume());
      if (onBody) addPins(rest, part, f, spots, dia, len, clr, true, outerFill(s));  // pins from the body out into the part
      else addPins(part, rest, f, spots, dia, len, clr, false, outerFill(s));
      pins += (int)spots.size();
    }
  // Each piece of the part moves away along its own cut (a mirrored pair, or two cuts
  // facing different ways, each goes its own way, not into the body).
  if (frames.size() == 1) {
    const CutFrame& f0 = frames.front();
    part = moved(part, {f0.n[0] * gap, f0.n[1] * gap, f0.n[2] * gap});
  } else {
    std::vector<Manifold> pieces = part.Decompose(), out;
    for (const Manifold& pc : pieces) {
      const CutFrame* best = &frames.front();
      double most = -1;
      for (const CutFrame& f : frames) {
        const double a = sectionAt(pc, f, 1e-4).Area();
        if (a > most) most = a, best = &f;
      }
      out.push_back(moved(pc, {best->n[0] * gap, best->n[1] * gap, best->n[2] * gap}));
    }
    if (!out.empty()) part = Manifold::BatchBoolean(out, manifold::OpType::Add);
  }
  info["split"] = true, info["pins"] = pins, info["warnings"] = warnings;
  return {joinMeshes({meshOf(rest, false, id), meshOf(part, false, id)}), info};
}

// ------------------------------------------------------------ Cut along a line

StepOut applyLineCutExact(const Mesh& mesh, const nlohmann::json& params, const Tape& tape) {
  if (!tape.empty()) return handBack(mesh, "masking tape");
  if (!params.contains("regions")) return handBack(mesh, "no regions");
  Manifold body = solidOf(mesh);
  if (body.IsEmpty()) return handBack(mesh, "the body is not one closed solid");
  const uint32_t id = body.OriginalID();
  // The view: across the screen (ia), up it (ib), into it (depth).
  const int ia = params["axes"][0].get<int>(), ib = params["axes"][1].get<int>(), id2 = params["axes"][2].get<int>();
  Polygons polys;
  for (const auto& r : params["regions"]) {
    SimplePolygon ring;
    for (const auto& q : r) ring.push_back({q[0].get<double>(), q[1].get<double>()});
    if (ring.size() >= 3) polys.push_back(ring);
  }
  if (polys.empty()) throw StepError("The line is damaged: draw it again.");
  const manifold::Box bb = body.BoundingBox();
  const double lo = std::min({bb.min.x, bb.min.y, bb.min.z}) - 10, hi = std::max({bb.max.x, bb.max.y, bb.max.z}) + 10;
  // The region swept through the body along the view: local x, y, z = across, up, into.
  Manifold prism = Manifold::Extrude(CrossSection::NonZero(polys).ToPolygons(), hi - lo).Translate({0, 0, lo});
  manifold::mat3x4 T;
  for (int i = 0; i < 4; ++i)
    for (int j = 0; j < 3; ++j) T[i][j] = 0;
  T[0][ia] = 1, T[1][ib] = 1, T[2][id2] = 1;
  // (A view's axes may make a left-handed frame: the solid library turns the faces round for it.)
  prism = prism.Transform(T);
  const bool keepInside = params.value("keepInside", false);
  Manifold out = keepInside ? body ^ prism : body - prism;
  if (out.IsEmpty()) throw StepError("This would take away the whole body. Swap the side that goes, or draw the line again.");
  const double removed = body.Volume() - out.Volume();
  if (!(removed > 1e-6)) throw StepError("The line does not cut the body. Draw it right across the body, starting and ending outside it.");
  if (out.Volume() < body.Volume() * 0.2) throw StepError("This would take away most of the body. Swap the side that goes, or draw the line again.");
  const bool rim = params.value("rim", true);
  const int crumbs = dropCrumbs(out, body);
  return {meshOf(out, !rim, id), {{"how", "exact"}, {"removed", removed}, {"rims", rim ? 1 : 0}, {"caps", 0}, {"open", rim ? 0 : 1}, {"crumbs", crumbs}}};
}

}  // namespace anvil
