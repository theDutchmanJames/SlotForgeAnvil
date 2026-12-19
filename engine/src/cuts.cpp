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
  gl.Merge();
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
  for (const auto& [d, i] : c) {
    if ((int)out.size() >= count) break;
    const vec2 p{r.x0 + (i % r.nx) * r.g, r.y0 + (i / r.nx) * r.g};
    bool far = true;
    for (const vec2& q : out) far = far && std::hypot(p.x - q.x, p.y - q.y) > std::max(4 * rNeed + 2, spacingOf(polys));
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
  Mesh out = joinMeshes({meshOf(lo, false, id), meshOf(hi, false, id)});
  return {std::move(out), {{"how", "exact"}, {"changed", 1}, {"capped", 2}, {"joint", joint.empty() ? "plain" : joint}, {"pins", pins}, {"crumbs", crumbs}, {"warnings", warnings}}};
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
        inside = r.min.x >= -c.w / 2 - 0.05 && r.max.x <= c.w / 2 + 0.05 && r.min.y >= -c.h / 2 - 0.05 && r.max.y <= c.h / 2 + 0.05;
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
      // Auto: the pin on the side with more behind it (the part is usually the smaller).
      const bool onBody = on == "body" || (on == "auto" && part.Volume() < rest.Volume());
      if (onBody) addPins(rest, part, f, spots, dia, len, clr, true, outerFill(s));  // pins from the body out into the part
      else addPins(part, rest, f, spots, dia, len, clr, false, outerFill(s));
      pins += (int)spots.size();
    }
  const CutFrame& f0 = frames.front();
  part = moved(part, {f0.n[0] * gap, f0.n[1] * gap, f0.n[2] * gap});
  info["split"] = true, info["pins"] = pins, info["warnings"] = warnings;
  return {joinMeshes({meshOf(rest, false, id), meshOf(part, false, id)}), info};
}

// The narrowest neck joining a clicked part to the body: planes through the
// line from the click towards the body's middle (and round it, up to 50°),
// each moved in from the click; the section round that line grows little
// while still in the part and much once in the body. The first plane after
// which it more than doubles, in the direction where it is smallest, is the cut.
QueryOut findNeck(const Mesh& mesh, const nlohmann::json& params) {
  QueryOut q;
  Manifold body = solidOf(mesh);
  if (body.IsEmpty()) {
    q.value = {{"error", "The body is not one closed solid yet: hollow it first."}};
    return q;
  }
  const V3 p = v3(params["at"]);
  const manifold::Box bb = body.BoundingBox();
  const V3 mid{(bb.min.x + bb.max.x) / 2, 0, (bb.min.z + bb.max.z) / 2};
  V3 toward{mid[0] - p[0], mid[1] - p[1], mid[2] - p[2]};
  const double dist = std::sqrt(dot(toward, toward));
  toward = unit(toward);
  if (params.contains("normal")) {
    // From a click on the part's surface, the way into the body is against its facing, mostly.
    const V3 nn = unit(v3(params["normal"]));
    toward = unit({toward[0] - 0.7 * nn[0], toward[1] - 0.7 * nn[1], toward[2] - 0.7 * nn[2]});
  }
  // Only what is near the click matters.
  const double reach = std::max(std::min(1.5 * dist, std::max(bb.max.x - bb.min.x, bb.max.y - bb.min.y) * 0.4), 2.0);
  // (Made simpler, to a hundredth of a millimetre: many sections are cut.)
  const Manifold near = (body ^ Manifold::Cube({2 * reach, 2 * reach, 2 * reach}, true).Translate({p[0], p[1], p[2]})).Simplify(0.01);
  std::vector<V3> dirs{toward};
  const CutFrame f0 = frameOf(toward, p);
  for (double tilt : {25.0, 50.0})
    for (int k = 0; k < 8; ++k) {
      const double a = k * 3.141592653589793 / 4, t = tilt * 3.141592653589793 / 180;
      dirs.push_back(unit({toward[0] * std::cos(t) + (f0.u[0] * std::cos(a) + f0.v[0] * std::sin(a)) * std::sin(t), toward[1] * std::cos(t) + (f0.u[1] * std::cos(a) + f0.v[1] * std::sin(a)) * std::sin(t), toward[2] * std::cos(t) + (f0.u[2] * std::cos(a) + f0.v[2] * std::sin(a)) * std::sin(t)}));
    }
  double bestA = INFINITY;
  nlohmann::json best;
  const int steps = 28;
  for (const V3& d : dirs) {
    std::vector<double> A(steps, 0);
    std::vector<manifold::Rect> box(steps);
    for (int i = 0; i < steps; ++i) {
      const double s = reach * 0.9 * (i + 1) / steps;
      const CutFrame f = frameOf(d, {p[0] + d[0] * s, p[1] + d[1] * s, p[2] + d[2] * s});
      // The outline round the line only (other parts the plane cuts do not count).
      double a = 0;
      manifold::Rect r;
      r.min = {INFINITY, INFINITY}, r.max = {-INFINITY, -INFINITY};
      for (const CrossSection& piece : sectionAt(near, f).Decompose()) {
        const manifold::Rect pr = piece.Bounds();
        const double cx = std::clamp(0.0, pr.min.x, pr.max.x), cy = std::clamp(0.0, pr.min.y, pr.max.y);
        if (std::hypot(cx, cy) < 0.5) {
          a += piece.Area();
          r.min = {std::min(r.min.x, pr.min.x), std::min(r.min.y, pr.min.y)}, r.max = {std::max(r.max.x, pr.max.x), std::max(r.max.y, pr.max.y)};
        }
      }
      A[i] = a, box[i] = r;
    }
    // The first place, coming in from the click, after which the section more than doubles.
    int at = -1;
    for (int i = 1; i + 2 < steps && at < 0; ++i)  // (not at the very tip, which always grows at first)
      if (A[i] > 0 && (A[i + 1] > 2 * A[i] || A[i + 2] > 2.5 * A[i])) at = i;
    for (int i = at; i >= 0 && i == at; --i) {
      {
        if (A[i] < bestA) {
          bestA = A[i];
          const double s = reach * 0.9 * (i + 1) / steps;
          const CutFrame f = frameOf(d, {p[0] + d[0] * s, p[1] + d[1] * s, p[2] + d[2] * s});
          const vec2 c2{(box[i].min.x + box[i].max.x) / 2, (box[i].min.y + box[i].max.y) / 2};
          const V3 at{f.o[0] + f.u[0] * c2.x + f.v[0] * c2.y, f.o[1] + f.u[1] * c2.x + f.v[1] * c2.y, f.o[2] + f.u[2] * c2.x + f.v[2] * c2.y};
          // The cut's normal points to the side that goes: back towards the click.
          best = {{"at", {at[0], at[1], at[2]}}, {"normal", {-d[0], -d[1], -d[2]}}, {"up", {f.v[0], f.v[1], f.v[2]}}, {"w", (box[i].max.x - box[i].min.x) * 1.4 + 1}, {"h", (box[i].max.y - box[i].min.y) * 1.4 + 1}, {"area", A[i]}};
        }
        break;
      }
    }
  }
  if (best.is_null()) q.value = {{"error", "No neck found: place the plane by hand."}};
  else q.value = best;
  return q;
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
