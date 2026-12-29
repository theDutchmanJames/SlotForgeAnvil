// The Master Hollow: a car model made into a slot car body the way it was first done by
// hand (a Skoda 130 RS and a Datsun 240Z, December 2026). The visible outside stays the
// model's own triangles, to the last corner; only the inside is new.
//
//  1. The model as one exact solid; its windows, wheel arches and lower edge found
//     (masteropen.cpp), each opening closed with a thin sheet while the outside is read.
//  2. The outer skin: the faces, in small pieces, that see the sky past those sheets.
//  3. The wall, by place: thinner in the roof, thicker at the sills, in the pillars and
//     round the openings, and where the user painted it.
//  4. The inner shape: everywhere a ball fits that stays the wall away from the skin,
//     smoothed, never nearer to the skin than the least wall, and straight down through
//     the floor. Where the ball leaves a lump, a smaller one goes in as well.
//  5. Backing: where the model itself is too thin or torn behind its skin, solid is added
//     from just under the skin inwards.
//  6. Exact cuts: the inner shape, the windows, the arches, the lower edge. One piece
//     stays. Spots where the surface still crosses itself are made again.
//  7. The clean finish; then, when asked for (seat): a level edge inside round the windows, for the glass (windowseat.cpp).
//
// params, in mm of the printed body: wall (1), roof (0.9 wall), sill (1.08 wall), pillar
// (1.35 wall), least (0.88 wall), round (0.8 wall: the ball), edge "flat" | "keep",
// pockets (0: as the model has them, else deep pockets get a floor this far down),
// seat {width, wall, depth} (none: no level edge), edgeAt, openWindows, openArches, windowsOff, archesOff, windowsOn, strokes, detail (the
// grid, wall / 5). Lengths that are no setting go with the wall.
//
// A model that is a thin shell already has no inside to take out: its walls are brought to
// thickness by the Scan Hollow's method, then opened and cut like the others.
// ANVIL_DEBUG tells the steps and their times, ANVIL_MASTER_DUMP (a folder) keeps their shapes.
#include "masterhollow.h"

#include <manifold/cross_section.h>
#include <manifold/manifold.h>
#include <manifold/polygon.h>
#include <tbb/parallel_for.h>
#include <tbb/parallel_invoke.h>

#include <algorithm>
#include <array>
#include <chrono>
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <functional>
#include <memory>
#include <numeric>
#include <string>
#include <unordered_map>
#include <unordered_set>
#include <vector>

#include "bvh.h"
#include "mastergrid.h"
#include "masterheal.h"
#include "masteropen.h"
#include "queries.h"
#include "rays.h"
#include "winding.h"
#include "windowseat.h"

#undef near  // (Windows' own headers, which TBB brings along)
#undef far
#undef small

namespace anvil {

using manifold::CrossSection;
using manifold::Manifold;
using manifold::MeshGL64;
using manifold::Polygons;
using manifold::SimplePolygon;
using manifold::vec2;

Manifold partJoins(const Mesh& mesh, double gap, int& joined);                     // hollowfield.cpp
double thinShellShare(const Mesh& mesh, double limit);                             // hollowfield.cpp
StepOut applyScanHollow(const Mesh& mesh, const nlohmann::json& params);           // scanhollow.cpp
double wallAtPoint(const nlohmann::json& params, double T, double zmin, double zmax, const std::array<double, 3>& p);  // steppedwrap.cpp

namespace {

using namespace master;

// ------------------------------------------------------------------ solids and meshes

// (whole: its corners are joined already, as those of surfaceOf are)
Manifold solidOf(const Mesh& m, bool whole = false) {
  MeshGL64 gl;
  gl.numProp = 3;
  gl.vertProperties.assign(m.pos.begin(), m.pos.end());
  gl.triVerts.assign(m.idx.begin(), m.idx.end());
  if (!whole) gl = gl.Merge();
  Manifold s(gl);
  return s.Status() == Manifold::Error::NoError ? s : Manifold();
}

Manifold turned(const Manifold& m) {  // inside out
  MeshGL64 gl = m.GetMeshGL64();
  for (size_t t = 0; t < gl.triVerts.size(); t += 3) std::swap(gl.triVerts[t + 1], gl.triVerts[t + 2]);
  gl.runIndex.clear(), gl.runOriginalID.clear(), gl.runTransform.clear(), gl.faceID.clear();
  Manifold s(gl);
  return s.Status() == Manifold::Error::NoError ? s : Manifold();
}

Mesh meshOf(const Manifold& m) {
  const MeshGL64 gl = m.GetMeshGL64();
  std::vector<uint64_t> to(gl.NumVert());
  std::iota(to.begin(), to.end(), uint64_t(0));
  for (size_t i = 0; i < gl.mergeFromVert.size(); ++i) to[gl.mergeFromVert[i]] = gl.mergeToVert[i];
  Mesh out;
  std::vector<uint32_t> id(to.size(), UINT32_MAX);
  out.idx.reserve(gl.triVerts.size());
  for (uint64_t v : gl.triVerts) {
    while (to[v] != v) v = to[v];
    if (id[v] == UINT32_MAX) {
      id[v] = uint32_t(out.pos.size() / 3);
      for (int k = 0; k < 3; ++k) out.pos.push_back(float(gl.vertProperties[v * gl.numProp + k]));
    }
    out.idx.push_back(id[v]);
  }
  return out;
}

// The model as one solid: parts pushed into each other joined, a part or an old hollow
// turned inside out made solid (it is hollowed again anyway), parts a hair off bridged.
Manifold wholeOf(const Mesh& mesh, double gap, int& parts, int& joined) {
  const Manifold all = solidOf(mesh);
  if (all.IsEmpty()) return all;
  std::vector<Manifold> each = all.Decompose();
  parts = 0;
  for (Manifold& p : each) {
    if (p.Volume() < 0) p = turned(p);
    if (std::fabs(p.Volume()) > 0.01) ++parts;
  }
  if (each.size() > 1) {
    const Manifold fills = partJoins(mesh, gap, joined);
    if (!fills.IsEmpty()) each.push_back(fills);
  }
  return each.size() == 1 ? each[0] : Manifold::BatchBoolean(each, manifold::OpType::Add);
}

// ------------------------------------------------------------------ outlines seen square on

// An outline in a plane: how far a point lies outside (+) or inside (-) it.
struct Outline {
  std::vector<std::array<double, 2>> p;
  double lo[2] = {INFINITY, INFINITY}, hi[2] = {-INFINITY, -INFINITY};
  explicit Outline(const std::vector<std::array<double, 2>>& pts) : p(pts) {
    for (const auto& q : p)
      for (int k = 0; k < 2; ++k) lo[k] = std::min(lo[k], q[k]), hi[k] = std::max(hi[k], q[k]);
  }
  double outside(double x, double y) const {
    bool in = false;
    double best = INFINITY;
    for (size_t i = 0, j = p.size() - 1; i < p.size(); j = i++) {
      const double x1 = p[i][0], y1 = p[i][1], x2 = p[j][0], y2 = p[j][1];
      if ((y1 > y) != (y2 > y) && x < (x2 - x1) * (y - y1) / (y2 - y1) + x1) in = !in;
      const double ex = x2 - x1, ey = y2 - y1, t = std::clamp(((x - x1) * ex + (y - y1) * ey) / (ex * ex + ey * ey + 1e-12), 0.0, 1.0);
      best = std::min(best, (x - x1 - t * ex) * (x - x1 - t * ex) + (y - y1 - t * ey) * (y - y1 - t * ey));
    }
    return in ? -std::sqrt(best) : std::sqrt(best);
  }
  /** Within g of it, or in it. */
  bool within(double x, double y, double g) const { return x > lo[0] - g && x < hi[0] + g && y > lo[1] - g && y < hi[1] + g && outside(x, y) < g; }
};

// ------------------------------------------------------------------ the settings

struct Settings {
  double wall, roof, sill, pillar, least, round, pockets, h;
  explicit Settings(const nlohmann::json& p) {
    const auto num = [&](const char* k, double d) { return p.contains(k) ? p[k].get<double>() : d; };  // (not a number: said as a damaged setting)
    wall = num("wall", 1.0);
    if (!(wall > 0.1)) throw StepError("Enter a wall thickness above 0.1 mm.");
    roof = std::max(0.2 * wall, num("roof", 0.9 * wall)), sill = std::max(0.2 * wall, num("sill", 1.08 * wall));
    pillar = std::max(0.2 * wall, num("pillar", 1.35 * wall));
    least = std::clamp(num("least", 0.88 * wall), 0.1 * wall, std::min({wall, roof, sill}));
    round = std::max(0.2 * wall, num("round", 0.8 * wall)), h = std::clamp(num("detail", 0.2 * wall), 0.05, 0.5);
    pockets = num("pockets", 0) > 0 ? std::max(0.2 * wall, num("pockets", 0)) : 0;
  }
};

// The lower edge: one height, or the model's own line along the car.
struct LowerEdge {
  std::vector<std::array<double, 2>> line;  // cut along it (empty: flat at z)
  std::vector<std::array<double, 2>> own;   // the model's own, also when the cut is flat
  double z = 0;
  /** Where the cut runs. */
  double at(double x) const { return line.empty() ? z : along(line, x); }
  /** The lowest of the body itself there: a tail may end well above a flat cut. */
  double bodyAt(double x) const { return own.empty() ? at(x) : std::max(at(x), along(own, x)); }
  static double along(const std::vector<std::array<double, 2>>& line, double x) {
    if (x <= line.front()[0]) return line.front()[1];
    for (size_t i = 1; i < line.size(); ++i)
      if (x <= line[i][0]) {
        const double t = (x - line[i - 1][0]) / std::max(1e-9, line[i][0] - line[i - 1][0]);
        return line[i - 1][1] + t * (line[i][1] - line[i - 1][1]);
      }
    return line.back()[1];
  }
  double lowest() const {
    double l = line.empty() ? z : INFINITY;
    for (const auto& p : line) l = std::min(l, p[1]);
    return l;
  }
};

// ------------------------------------------------------------------ the outer skin

// Small triangles, each with corners of its own (three after each other in the mesh).
struct Pieces {
  Mesh mesh;
  std::vector<Vec> n;
  std::vector<float> area;
  size_t size() const { return n.size(); }
  Vec corner(size_t i, int k) const { return cornerOf(mesh, i * 3 + k); }
  Vec middle(size_t i) const { return (corner(i, 0) + corner(i, 1) + corner(i, 2)) * (1.0 / 3); }
  void add(const Vec& a, const Vec& b, const Vec& c, const Vec& normal, double ar) {
    for (const Vec& q : {a, b, c}) {
      mesh.idx.push_back(uint32_t(mesh.pos.size() / 3));
      mesh.pos.insert(mesh.pos.end(), {float(q.x), float(q.y), float(q.z)});
    }
    n.push_back(normal), area.push_back(float(ar));
  }
  void add(const Pieces& o, size_t i) { add(o.corner(i, 0), o.corner(i, 1), o.corner(i, 2), o.n[i], o.area[i]); }
  void add(const Pieces& o) {
    const uint32_t base = uint32_t(mesh.pos.size() / 3);
    mesh.pos.insert(mesh.pos.end(), o.mesh.pos.begin(), o.mesh.pos.end());
    for (uint32_t v : o.mesh.idx) mesh.idx.push_back(base + v);
    n.insert(n.end(), o.n.begin(), o.n.end()), area.insert(area.end(), o.area.begin(), o.area.end());
  }
};
void addSheet(Pieces& to, const Mesh& sheet) {
  for (size_t f = 0; f < sheet.faceCount(); ++f) {
    const Vec a = cornerOf(sheet, sheet.idx[f * 3]), b = cornerOf(sheet, sheet.idx[f * 3 + 1]), c = cornerOf(sheet, sheet.idx[f * 3 + 2]);
    const Vec n = cross(b - a, c - a);
    const double l = length(n);
    if (l > 1e-9) to.add(a, b, c, n * (1 / l), l / 2);
  }
}

struct Car {
  Mesh model;                                // the one solid's surface
  const MasterOpenings& found;
  std::vector<Outline> windows, arches;      // the outlines of found's
  LowerEdge edge;
  double base = 0;                           // the ground while the outside is read: just under the lower edge
  double lo[3], hi[3];
  double half[2], mid[2];                    // half the car's length and width, and its middle
  std::vector<uint8_t> stays;                // the arches left shut whose wheel well is kept
  double wellRim = 0;                        // how far round an arch its well may reach
  bool inWell(const Vec& p) const {
    for (size_t a = 0; a < stays.size(); ++a)
      if (stays[a] && found.arches[a].side * (p.y - mid[1]) > 0.1 * half[1] && arches[a].within(p.x, p.z, wellRim)) return true;
    return false;
  }
};

// A box of grid points round the car, `margin` past its sides (a big car: coarser, rather than out of memory).
Grid gridOf(const Car& car, double h, double w, double margin) {
  Grid g;
  g.h = h;
  for (;;) {
    g.o = {car.lo[0] - margin + 0.07 * w, car.lo[1] - margin + 0.03 * w, car.base - margin - 0.53 * w};
    g.X = int((car.hi[0] + margin - g.o.x) / g.h) + 1, g.Y = int((car.hi[1] + margin - g.o.y) / g.h) + 1, g.Z = int((car.hi[2] + margin - 0.5 * w - g.o.z) / g.h) + 1;
    if (g.size() < size_t(9e7)) return g;
    g.h *= 1.05;
  }
}

// The model's outer faces, cut into pieces small enough to be told apart.
// Looked at again after pockets were filled: before is the skin then, filled what filled them;
// only round those places it can have changed.
Pieces outerSkin(const Car& car, const Settings& s, const Mesh& sheets, const Pieces* before = nullptr, const Mesh* filled = nullptr) {
  const double w = s.wall, size = w * std::max(1.0, gridOf(car, s.h, w, 2 * w).h / s.h);  // (as coarse as the grid of a big model)
  // 1. pieces: about 0.7 of a wall, smaller at the lower edge so the limits there cut clean
  constexpr double kFlat = 0.93, kUnder = 0.45;  // facing down: a floor; tucking under
  const double floorTop = 4 * w;                 // a floor lies below this height over the edge
  const auto& M = car.model;
  constexpr size_t kChunk = 512;
  const size_t F = M.faceCount(), chunks = (F + kChunk - 1) / kChunk;
  std::vector<Pieces> part(chunks);
  tbb::parallel_for(size_t(0), chunks, [&](size_t c) {
    std::vector<std::array<Vec, 3>> stack;
    for (size_t f = c * kChunk; f < std::min(F, (c + 1) * kChunk); ++f) {
      const Vec a = cornerOf(M, M.idx[f * 3]), b = cornerOf(M, M.idx[f * 3 + 1]), d = cornerOf(M, M.idx[f * 3 + 2]);
      const Vec n = unit(cross(b - a, d - a));
      stack.push_back({a, b, d});
      while (!stack.empty()) {
        const auto q = stack.back();
        stack.pop_back();
        const double low = car.edge.at((q[0].x + q[1].x + q[2].x) / 3), top = std::max({q[0].z, q[1].z, q[2].z}), bottom = std::min({q[0].z, q[1].z, q[2].z});
        double l[3], longest = 0;
        for (int k = 0; k < 3; ++k) l[k] = length(q[(k + 1) % 3] - q[k]), longest = std::max(longest, l[k]);
        if (car.edge.line.empty() && (top < low - 0.15 * w || (n.z < -kFlat && top < low + floorTop))) continue;  // cut away, or a floor: never skin
        if (longest > (bottom < low + 0.6 * w ? 0.2 : 0.7) * size) {
          const int k = l[0] >= l[1] && l[0] >= l[2] ? 0 : l[1] >= l[2] ? 1 : 2;
          const Vec m = (q[k] + q[(k + 1) % 3]) * 0.5;
          stack.push_back({q[k], m, q[(k + 2) % 3]});
          stack.push_back({m, q[(k + 1) % 3], q[(k + 2) % 3]});
          continue;
        }
        const double area = 0.5 * length(cross(q[1] - q[0], q[2] - q[0]));
        if (area > 1e-9) part[c].add(q[0], q[1], q[2], n, area);
      }
    }
  });
  // 2. which of them see the sky, past the sheets over the openings and the ground
  Mesh closed = M;
  {
    const uint32_t at = uint32_t(closed.vertexCount());
    closed.pos.insert(closed.pos.end(), sheets.pos.begin(), sheets.pos.end());
    for (uint32_t v : sheets.idx) closed.idx.push_back(at + v);
  }
  const RayCaster own(M.pos, M.idx), all(closed.pos, closed.idx);
  std::vector<Vec> look;
  for (int i = 0; i < 600; ++i) {
    const double z = 1 - (2 * i + 1) / 600.0, q = i * 2.399963, r = std::sqrt(1 - z * z);
    if (z > -0.5) look.push_back({r * std::cos(q), r * std::sin(q), z});
  }
  std::unique_ptr<MeshBVH> was, plugs;
  if (before) was = std::make_unique<MeshBVH>(before->mesh.pos, before->mesh.idx), plugs = std::make_unique<MeshBVH>(filled->pos, filled->idx);
  constexpr int kSee = 8;  // of some 300 directions in front of it: enough to look into a deep pocket, not through a crack
  std::vector<std::vector<uint8_t>> ok(chunks);
  tbb::parallel_for(size_t(0), chunks, [&](size_t c) {
    const Pieces& P = part[c];
    ok[c].assign(P.size(), 0);
    for (size_t i = 0; i < P.size(); ++i) {
      const Vec p = P.middle(i), n = P.n[i], from = p + n * (2e-3 * w);
      if (before && !plugs->closestPointToPoint(arr(p), 6 * w)) {
        const auto q = was->closestPointToPoint(arr(p), 1e-3 * w);
        ok[c][i] = q && q->distance < 1e-3 * w && dot(before->n[was->corners(q->face)[0] / 3], n) > 0.99;
        continue;
      }
      if (p.z < car.edge.at(p.x) - 0.15 * w) continue;  // what the lower edge cuts away
      // (nor the last bit of a side that tucks in there: the wall goes on straight down behind it,
      // so the foot stays square and has no lip pointing inwards)
      const bool well = car.inWell(p);  // (a wheel well that stays: all of it is outside)
      if (!well && n.z < -0.25 && p.z < car.edge.at(p.x) + 0.15 * w) continue;
      // (nor a door's line running down there: it would stand as a rib on the foot inside)
      if (!well && p.z < car.edge.at(p.x) + 2.8 * w) {
        const auto a = own.firstHit(arr(from), {1, 0, 0}), b = own.firstHit(arr(from), {-1, 0, 0});
        if (a.face >= 0 && b.face >= 0 && a.t + b.t < 0.5 * w) continue;
      }
      const double low = car.edge.bodyAt(p.x);
      const Vec side{0, p.y < car.mid[1] ? -1.0 : 1.0, 0}, along{p.x < car.mid[0] ? -1.0 : 1.0, 0, 0};
      const auto outermost = [&](const Vec& d) { return dot(n, d) >= 0.2 && !own.anyHit(arr(from), arr(d)); };
      // a floor is no skin, a side that tucks under is; and low down only the outermost counts
      // (what has the model close under it stands in a pocket of the outside, not under the car)
      if (!well && ((n.z < -kUnder && p.z < low + floorTop) || p.z < low + 2.8 * w)) {
        const bool outside = (n.z > -kFlat || p.z >= low + floorTop) && (outermost(side) || outermost(along));
        if (!outside) {
          const auto under = own.firstHit(arr(from), {0, 0, -1});
          if (under.face < 0 || under.t > 3 * w) continue;
        }
      }
      bool no = false;
      for (size_t a = 0; a < car.arches.size() && !no; ++a) {  // the wheel's room, not the side of the car round it
        const MasterArch& A = car.found.arches[a];
        no = !car.stays[a] && A.side * p.y > A.inner && n.y * A.side < 0.6 && car.arches[a].within(p.x, p.z, 0.12 * w);
      }
      for (size_t a = 0; a < car.windows.size() && !no; ++a) {  // the edge of a hole
        const MasterWindow& W = car.found.windows[a];
        if (!W.open) continue;
        const Vec e = p - vec(W.o);
        const double depth = dot(e, vec(W.d));
        no = depth > -W.out && depth < W.in && car.windows[a].within(dot(e, vec(W.u)), dot(e, vec(W.v)), 0.08 * w + W.grow);
      }
      if (no) continue;
      const auto sees = [&](const Vec& d) {
        if (d.z < 0) {
          const double t = (car.base - from.z) / d.z;
          const Vec g = from + d * t;
          if (t > 0 && std::fabs(g.x - car.mid[0]) < car.half[0] && std::fabs(g.y - car.mid[1]) < car.half[1]) return false;
        }
        return !all.anyHit(arr(from), arr(d));
      };
      int seen = 0;
      // the way it faces first (most see the sky at once), then all round; then, if anything
      // was seen at all, the directions in between
      for (int turn = 0; turn < 4 && seen < kSee && (turn < 2 || seen); ++turn)
        for (size_t k = 0; k < look.size() && seen < kSee; ++k) {
          if ((k % 3 == 0) != (turn < 2)) continue;
          const double c2 = dot(n, look[k]);
          if (c2 >= 0.15 && (c2 > 0.6) == (turn % 2 == 0)) seen += sees(look[k]);
        }
      ok[c][i] = seen >= kSee;
    }
  });
  Pieces skin;
  for (size_t c = 0; c < chunks; ++c)
    for (size_t i = 0; i < part[c].size(); ++i)
      if (ok[c][i]) skin.add(part[c], i);
  // 3. loose crumbs (an inner face seen through a crack) are no skin
  std::vector<uint32_t> up(skin.mesh.vertexCount());
  std::iota(up.begin(), up.end(), 0u);
  const auto root = [&](uint32_t a) {
    while (up[a] != a) a = up[a] = up[up[a]];
    return a;
  };
  {
    struct At {
      float x, y, z;
      bool operator==(const At& o) const { return x == o.x && y == o.y && z == o.z; }
    };
    struct Hash {
      size_t operator()(const At& a) const {
        uint32_t u[3];
        std::memcpy(u, &a, sizeof(u));
        return size_t(u[0]) * 73856093u ^ size_t(u[1]) * 19349663u ^ size_t(u[2]) * 83492791u;
      }
    };
    std::unordered_map<At, uint32_t, Hash> have;
    have.reserve(up.size());
    for (uint32_t v = 0; v < up.size(); ++v) {
      const At a{skin.mesh.pos[size_t(v) * 3] + 0.0f, skin.mesh.pos[size_t(v) * 3 + 1] + 0.0f, skin.mesh.pos[size_t(v) * 3 + 2] + 0.0f};
      const uint32_t o = root(have.emplace(a, v).first->second), m = root(v);
      if (o != m) up[m] = o;
    }
    for (uint32_t i = 0; i < skin.size(); ++i)
      for (uint32_t k = 1; k < 3; ++k) {
        const uint32_t a = root(i * 3), b = root(i * 3 + k);
        if (a != b) up[a] = b;
      }
  }
  // ... nor is a separate patch low down: what hangs under the floor, seen past the sill or the tail
  std::vector<double> area(up.size(), 0), above(up.size(), -INFINITY);
  for (uint32_t i = 0; i < skin.size(); ++i) {
    const uint32_t r = root(i * 3);
    const Vec p = skin.middle(i);
    area[r] += skin.area[i], above[r] = std::max(above[r], p.z - car.edge.bodyAt(p.x));
  }
  Pieces kept;
  for (uint32_t i = 0; i < skin.size(); ++i) {
    const uint32_t r = root(i * 3);
    if (area[r] >= (above[r] < 2 * w ? 40 : 0.3) * w * w) kept.add(skin, i);
  }
  return kept;
}

// ------------------------------------------------------------------ cutters

Polygons ringOf(const std::vector<std::array<double, 2>>& p) {
  SimplePolygon r;
  double a = 0;
  for (size_t i = 0; i < p.size(); ++i) r.push_back({p[i][0], p[i][1]}), a += p[i][0] * p[(i + 1) % p.size()][1] - p[(i + 1) % p.size()][0] * p[i][1];
  if (a < 0) std::reverse(r.begin(), r.end());
  return {r};
}

// An outline in x and z as a block across y, from |y| = a to b on its side.
Manifold sideBlock(const CrossSection& cs, int side, double a, double b) {
  const double top = side > 0 ? b : -a;
  manifold::mat3x4 T;
  T[0] = {1, 0, 0}, T[1] = {0, 0, 1}, T[2] = {0, -1, 0}, T[3] = {0, top, 0};
  return Manifold::Extrude(cs.ToPolygons(), b - a).Transform(T);
}

Manifold windowBlock(const MasterWindow& W) {
  const CrossSection cs = CrossSection(ringOf(W.poly)).Offset(W.grow, CrossSection::JoinType::Round).Simplify(0.003);
  manifold::mat3x4 T;
  for (int k = 0; k < 3; ++k) T[0][k] = W.u[k], T[1][k] = W.v[k], T[2][k] = -W.d[k], T[3][k] = W.o[k] + W.d[k] * W.in;
  return Manifold::Extrude(cs.ToPolygons(), W.in + W.out).Transform(T);
}

// A screen with a pane: the cut goes straight in to the pane, then leans inwards (0.4 mm
// per mm, a quarter of a wall at most), so the frame behind the visible edge is not
// thinner than the wall. The visible edge itself stays.
Manifold leaningBlock(const MasterWindow& W, double wall) {
  const double lean = 0.4, most = 0.25 * wall, step = 0.3 * wall, spread = 0.5 * wall;
  Polygons rings = CrossSection(ringOf(W.poly)).Offset(W.grow, CrossSection::JoinType::Round).Simplify(0.003).ToPolygons();
  if (rings.empty()) return Manifold();
  const SimplePolygon& ring = *std::max_element(rings.begin(), rings.end(), [](const SimplePolygon& a, const SimplePolygon& b) { return a.size() < b.size(); });
  SimplePolygon p;
  for (size_t i = 0; i < ring.size(); ++i) {
    const vec2 a = ring[i], b = ring[(i + 1) % ring.size()];
    const int k = std::max(1, int(std::ceil(std::hypot(b.x - a.x, b.y - a.y) / step)));
    for (int j = 0; j < k; ++j) p.push_back(a + (b - a) * (double(j) / k));
  }
  const size_t n = p.size();
  std::vector<double> depth(n), pos(n + 1, 0);
  for (size_t i = 0; i < n; ++i) {
    double best = INFINITY;
    for (size_t j = 0; j < W.poly.size(); ++j) {
      const size_t j2 = (j + 1) % W.poly.size();
      const auto &a = W.poly[j], &c = W.poly[j2];
      const double ex = c[0] - a[0], ey = c[1] - a[1], t = std::clamp(((p[i].x - a[0]) * ex + (p[i].y - a[1]) * ey) / std::max(1e-12, ex * ex + ey * ey), 0.0, 1.0);
      const double d = std::hypot(a[0] + ex * t - p[i].x, a[1] + ey * t - p[i].y);
      if (d < best) best = d, depth[i] = W.pane[j] * (1 - t) + W.pane[j2] * t;
    }
    pos[i + 1] = pos[i] + std::hypot(p[(i + 1) % n].x - p[i].x, p[(i + 1) % n].y - p[i].y);
  }
  // the way in, evened out along the edge so the leaning face runs on round the corners
  std::vector<vec2> in(n), way(n);
  for (size_t i = 0; i < n; ++i) {
    const vec2 e = p[(i + 1) % n] - p[(i + n - 1) % n];
    const double l = std::max(1e-12, std::hypot(e.x, e.y));
    in[i] = {-e.y / l, e.x / l};
  }
  for (size_t i = 0; i < n; ++i) {
    vec2 s{0, 0};
    for (size_t j = 0; j < n; ++j) {
      double g = std::fabs(pos[i] - pos[j]);
      g = std::min(g, pos[n] - g);
      if (g < 3 * spread) s = s + in[j] * (std::exp(-g * g / (2 * spread * spread)) * (pos[j + 1] - pos[j]));
    }
    const double l = std::max(1e-12, std::hypot(s.x, s.y));
    way[i] = s / l;
  }
  MeshGL64 gl;
  gl.numProp = 3;
  const double top = -W.out;
  const auto row = [&](double shift, const auto& at) {
    for (size_t i = 0; i < n; ++i) {
      const double x = p[i].x + way[i].x * shift, y = p[i].y + way[i].y * shift, z = at(i);
      for (int k = 0; k < 3; ++k) gl.vertProperties.push_back(W.o[k] + W.u[k] * x + W.v[k] * y + W.d[k] * z);
    }
  };
  const auto pane = [&](size_t i) { return std::max(top + 0.05 * wall, depth[i]); };
  const double end = std::max(W.in, *std::max_element(depth.begin(), depth.end()) + most / lean + 0.1 * wall);
  row(0, [&](size_t) { return top; });
  row(0, pane);
  row(most, [&](size_t i) { return pane(i) + most / lean; });
  row(most, [&](size_t) { return end; });
  // (seen from outside the outline runs counter-clockwise: the outer cap keeps that, the sides follow)
  for (size_t r = 0; r < 3; ++r)
    for (size_t i = 0; i < n; ++i) {
      const uint64_t j = (i + 1) % n, a = r * n + i, b = r * n + j;
      gl.triVerts.insert(gl.triVerts.end(), {b, a, a + n, b, a + n, b + n});
    }
  for (int cap = 0; cap < 2; ++cap) {
    SimplePolygon q(n);
    for (size_t i = 0; i < n; ++i) q[i] = p[i] + way[i] * (cap ? most : 0.0);
    for (const auto& t : manifold::Triangulate({q}, 1e-6)) {
      const uint64_t o = cap ? 3 * n : 0;
      if (cap) gl.triVerts.insert(gl.triVerts.end(), {o + t[0], o + t[2], o + t[1]});
      else gl.triVerts.insert(gl.triVerts.end(), {o + t[0], o + t[1], o + t[2]});
    }
  }
  Manifold m(gl);
  if (m.Status() != Manifold::Error::NoError) return Manifold();
  return m.Volume() < 0 ? turned(m) : m;
}

double round2(double x) { return std::round(x * 100) / 100; }

void append(Mesh& to, const Mesh& m) {
  const uint32_t at = uint32_t(to.vertexCount());
  to.pos.insert(to.pos.end(), m.pos.begin(), m.pos.end());
  for (uint32_t v : m.idx) to.idx.push_back(at + v);
}

// ------------------------------------------------------------------ inside or out

// The skin and its sheets, with their mirror image under the ground closing the open
// underside: how far they go round a point tells inside (1) from outside (0).
Mesh roundOf(const Car& car, const Pieces& skin, const Mesh& sheets) {
  Mesh shell = skin.mesh;
  append(shell, sheets);
  const size_t V = shell.vertexCount(), I = shell.idx.size();
  for (size_t v = 0; v < V; ++v) shell.pos.insert(shell.pos.end(), {shell.pos[v * 3], shell.pos[v * 3 + 1], float(2 * car.base - shell.pos[v * 3 + 2])});
  for (size_t i = 0; i < I; i += 3) shell.idx.insert(shell.idx.end(), {uint32_t(shell.idx[i] + V), uint32_t(shell.idx[i + 2] + V), uint32_t(shell.idx[i + 1] + V)});
  return shell;
}

constexpr int kCoarse = 3;
Grid coarseOf(const Grid& g) {
  Grid c = g;
  c.h = kCoarse * g.h, c.X = (g.X - 1) / kCoarse + 2, c.Y = (g.Y - 1) / kCoarse + 2, c.Z = (g.Z - 1) / kCoarse + 2;
  return c;
}

// The same on the coarse grid. d: the distance to the skin on the fine one, at most reach.
Field insideShare(const Grid& g, const Grid& cg, const WindingNumber& round, const Field& d, double reach, double slack) {
  Field cw(cg.size(), 0);
  const auto fineAt = [&](int x, int y, int z) { return g.at(std::min(x * kCoarse, g.X - 1), std::min(y * kCoarse, g.Y - 1), std::min(z * kCoarse, g.Z - 1)); };
  // blocks of four cells first: far from the skin with all corners alike, a block is all in or all out
  constexpr int B = 4;
  const int bx = (cg.X - 1) / B + 2, by = (cg.Y - 1) / B + 2, bz = (cg.Z - 1) / B + 2;
  std::vector<float> at(size_t(bx) * by * bz);
  tbb::parallel_for(0, bx, [&](int x) {
    for (int y = 0; y < by; ++y)
      for (int z = 0; z < bz; ++z) at[(size_t(x) * by + y) * bz + z] = float(round.at(arr(cg.point(x * B, y * B, z * B))));
  });
  const double clear = 0.5 * B * cg.h * std::sqrt(3.0) + slack;
  tbb::parallel_for(0, bx - 1, [&](int x) {
    for (int y = 0; y < by - 1; ++y)
      for (int z = 0; z < bz - 1; ++z) {
        float least = 2, most = -2;
        for (int q = 0; q < 8; ++q) {
          const float v = at[(size_t(x + (q & 1)) * by + y + (q >> 1 & 1)) * bz + z + (q >> 2)];
          least = std::min(least, v), most = std::max(most, v);
        }
        const bool same = (least > 0.7f || most < 0.3f) && d[fineAt(x * B + B / 2, y * B + B / 2, z * B + B / 2)] > std::min(clear, reach - 0.01);
        for (int i = x * B; i < std::min(cg.X, (x + 1) * B); ++i)
          for (int j = y * B; j < std::min(cg.Y, (y + 1) * B); ++j)
            for (int k = z * B; k < std::min(cg.Z, (z + 1) * B); ++k) cw[cg.at(i, j, k)] = same ? least : float(round.at(arr(cg.point(i, j, k))));
      }
  });
  return cw;
}

// ------------------------------------------------------------------ deep pockets levelled

// Small deep holes in the outside (a lamp's, the one behind a door handle) push the wall in
// and stand as bumps inside. What fills them up to `depth` under the surface: the places
// outside where a ball of 1.6 walls cannot come, and further than that from where it can.
// They are filled only when asked; one that goes right through the skin into the car always,
// as it has to be closed anyhow.
struct Floors {
  Mesh mesh;
  int holes = 0, pockets = 0;  // right through; and deep ones with a bottom, filled or not
};
Floors pocketFloors(const Car& car, const Settings& s, const Pieces& skin, const Mesh& sheets, const std::function<void(const char*)>& lap) {
  const double w = s.wall, depth = s.pockets > 0 ? s.pockets : 0.6 * w, r = 1.6 * w, deep = std::max(1.5 * w, depth + 0.7 * w), into = 0.5 * std::min(depth, 0.6 * w), reach = r + w;
  Floors out;
  Mesh near = skin.mesh;
  append(near, sheets);
  const Grid g = gridOf(car, 1.4 * s.h, w, 3 * w), cg = coarseOf(g);
  Field d = distances(g, near, reach);
  const Mesh ring = roundOf(car, skin, sheets);
  const WindingNumber skinRound(ring.pos, ring.idx, 2.2), modelRound(car.model.pos, car.model.idx, 2.2);
  const Field skinShare = insideShare(g, cg, skinRound, d, reach, 0.2 * w);
  // a solid model tells by itself what is a hole in it, down to a bottom nobody sees; one
  // with an inside of its own only by its skin
  size_t in = 0, full = 0;
  for (int x = 0; x < cg.X; x += 3)
    for (int y = 0; y < cg.Y; y += 3)
      for (int z = 0; z < cg.Z; z += 3) {
        const Vec p = cg.point(x, y, z);
        if (p.z > car.edge.at(p.x) + w && skinShare[cg.at(x, y, z)] > 0.9f) ++in, full += modelRound.at(arr(p)) > 0.5;
      }
  const bool solid = full * 2 > in;
  if (solid) {
    near = car.model;
    append(near, sheets);
    d = distances(g, near, reach);
  }
  lap("pockets: inside");
  const WindingNumber& round = solid ? modelRound : skinRound;
  const Field cw = solid ? insideShare(g, cg, round, d, reach, 0.2 * w) : skinShare;
  Field f(g.size());
  columns(g, [&](int x, int y) {
    for (int z = 0; z < g.Z; ++z) {
      const size_t i = g.at(x, y, z);
      f[i] = d[i] > r - 0.7 * w && cg.between(cw, g.point(x, y, z)) < 0.5 ? float(std::min(d[i] - r, w)) : float(-0.7 * w);
    }
  });
  closeBorder(g, f);
  lap("pockets: ball");
  const Field away = distances(g, surfaceOf(g, f), r + deep + 0.2 * w);
  lap("pockets: depth");
  // A hole right through is stopped up as a whole, with what stands behind its edges: there is no telling
  // what is in and what is out among them.
  Field plug(solid ? 0 : g.size());
  columns(g, [&](int x, int y) {
    for (int z = 0; z < g.Z; ++z) {
      const size_t i = g.at(x, y, z);
      const double in = f[i] > 0 ? -r : away[i] - r;
      if (!solid) plug[i] = float(std::clamp(in - depth, -0.5 * w, 0.5 * w));
      const Vec p = g.point(x, y, z);
      f[i] = -0.5f;
      if (in < depth - w || p.z < car.edge.bodyAt(p.x) + 0.2 * w) continue;
      const double share = cg.between(cw, p);
      const bool material = share > 0.95 || (share > 0.05 && round.at(arr(p)) > 0.5);
      if (material && d[i] > into) continue;
      f[i] = float(std::clamp(in - depth, -0.5 * w, 0.5 * w));
      if (material) f[i] = std::min(f[i], float(into - d[i]));
    }
  });
  closeBorder(g, f);
  lap("pockets: floors");
  // Of those only where it is really deep, small, and seen from one side: no panel line, no
  // corner, not the gap behind a mirror or under a wing.
  std::vector<uint8_t> done(g.size(), 0), floor(g.size(), 0);
  std::vector<size_t> stack, all;
  const size_t step[3] = {size_t(g.Y) * g.Z, size_t(g.Z), 1};
  const Mesh& walls = solid ? near : ring;  // (a hollow one's ends below: from a hole right through its skin the ground is not out)
  const RayCaster own(walls.pos, walls.idx);
  struct Pocket {
    int lo[3], hi[3];  // its box, in grid points
    Vec mouth;         // the way out of it
    bool through;
  };
  std::vector<Pocket> found;
  for (size_t i = 0; i < f.size(); ++i) {
    if (done[i] || f[i] <= 0 || away[i] - r < deep) continue;
    stack.assign(1, i), all.clear(), done[i] = 1;
    bool seen = false;
    int lo[3] = {g.X, g.Y, g.Z}, hi[3] = {0, 0, 0};
    while (!stack.empty()) {
      const size_t q = stack.back();
      stack.pop_back(), all.push_back(q);
      const int at[3] = {int(q / step[0]), int(q / step[1] % g.Y), int(q % g.Z)};
      for (int k = 0; k < 3; ++k) lo[k] = std::min(lo[k], at[k]), hi[k] = std::max(hi[k], at[k]);
      seen = seen || cg.between(skinShare, g.point(at[0], at[1], at[2])) < 0.6;
      for (int k = 0; k < 3; ++k)
        for (const size_t n : {q - step[k], q + step[k]})
          if (!done[n] && f[n] > 0 && away[n] - r >= deep) done[n] = 1, stack.push_back(n);
    }
    const double wide = g.h * std::max({hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]});
    if ((solid && !seen) || wide > 12 * w || double(all.size()) * g.h * g.h * g.h < 0.1 * w * w * w) continue;
    Vec way;
    int looks = 0, free = 0, inward = 0;  // looks from it into the open, and through into the car (on the back of the skin there)
    for (size_t k = 0; k < all.size(); k += std::max<size_t>(1, all.size() / 60)) {
      const size_t q = all[k];
      const Vec p = g.point(int(q / step[0]), int(q / step[1] % g.Y), int(q % g.Z));
      if (round.at(arr(p)) > 0.5) continue;
      looks += 150;
      for (int j = 0; j < 150; ++j) {
        const double z = 1 - (2 * j + 1) / 150.0, t = j * 2.399963, c = std::sqrt(1 - z * z);
        const Vec d2{c * std::cos(t), c * std::sin(t), z};
        const auto a = own.firstHit(arr(p), arr(d2));
        if (a.face < 0) way = way + d2, ++free;
        else if (!solid && a.t > 4 * w) {
          const Vec c0 = cornerOf(walls, walls.idx[size_t(a.face) * 3]);
          inward += dot(cross(cornerOf(walls, walls.idx[size_t(a.face) * 3 + 1]) - c0, cornerOf(walls, walls.idx[size_t(a.face) * 3 + 2]) - c0), d2) > 0;
        }
      }
    }
    if (std::getenv("ANVIL_DEBUG")) {
      const Vec a = g.point(lo[0], lo[1], lo[2]), b = g.point(hi[0], hi[1], hi[2]);
      std::fprintf(stderr, "[master] pocket? %.1f %.1f %.1f to %.1f %.1f %.1f, sees %d, one way %.2f, into the car %d of %d, %zu cells, seen %d\n", a.x, a.y, a.z, b.x, b.y, b.z, free, free ? length(way) / free : 0, inward, looks, all.size(), int(seen));
    }
    const bool through = wide < 8 * w && inward > 0.18 * looks && free > 0.002 * looks && length(way) > 0.5 * free;
    if (!through && (!seen || !free || length(way) < 0.88 * free)) continue;
    const Pocket q{{lo[0], lo[1], lo[2]}, {hi[0], hi[1], hi[2]}, way * (1 / length(way)), through};
    // (one hole may show as two spots, at either end of it)
    const auto same = !through ? found.end() : std::find_if(found.begin(), found.end(), [&](const Pocket& o) {
      const double close = 4 * w / g.h;
      bool near = o.through;
      for (int k = 0; k < 3; ++k) near = near && q.lo[k] - o.hi[k] < close && o.lo[k] - q.hi[k] < close;
      return near;
    });
    if (same == found.end()) found.push_back(q);
    else
      for (int k = 0; k < 3; ++k) same->lo[k] = std::min(same->lo[k], q.lo[k]), same->hi[k] = std::max(same->hi[k], q.hi[k]);
  }
  for (const Pocket& p : found) {
    ++(p.through ? out.holes : out.pockets);
    if (!p.through && !(s.pockets > 0)) continue;
    const int more = int(std::ceil((deep - depth + 0.4 * w) / g.h));
    const double beside = p.through ? w / g.h : 0;  // (a torn hole's edge runs on into cracks)
    for (int x = std::max(1, p.lo[0] - more); x < std::min(g.X - 1, p.hi[0] + more + 1); ++x)
      for (int y = std::max(1, p.lo[1] - more); y < std::min(g.Y - 1, p.hi[1] + more + 1); ++y)
        for (int z = std::max(1, p.lo[2] - more); z < std::min(g.Z - 1, p.hi[2] + more + 1); ++z) {
          // (out towards its mouth, not sideways into a slot it opens into)
          const int at[3] = {x, y, z};
          bool in = false;
          for (int t = 0; t <= more && !in; ++t) {
            in = true;
            for (int k = 0; k < 3; ++k) {
              const double c = at[k] - t * p.mouth[k];
              in = in && c >= p.lo[k] - beside && c <= p.hi[k] + beside;
            }
          }
          const size_t i = g.at(x, y, z);
          if (in) floor[i] = 1;
          if (in && p.through) f[i] = std::max(f[i], plug[i]);
        }
  }
  for (size_t i = 0; i < f.size(); ++i)
    if (!floor[i] && f[i] > 0) f[i] = -0.02f;
  if (out.holes || (s.pockets > 0 && out.pockets)) out.mesh = surfaceOf(g, f);
  return out;
}

// ------------------------------------------------------------------ the inside

struct Inside {
  Mesh hollow, backing;  // to take out of the model, and to add to it first
  double grid = 0;
};
using Lap = std::function<void(const char*)>;
using Keep = std::function<void(const char*, const Mesh&)>;

Inside insideOf(const Car& car, const Settings& s, const Pieces& skin, const Mesh& sheets, const nlohmann::json& params, const Lap& lap, const Keep& keep) {
  const double w = s.wall;
  const bool talk = std::getenv("ANVIL_DEBUG") != nullptr;
  // the wall is measured from the skin, from the sheets over open windows, and from the
  // skin carried on straight down below the lower edge (so the edge comes out square)
  Pieces measured = skin;
  for (const auto& W : car.found.windows) addSheet(measured, W.sheet);
  const size_t firstBelow = measured.size();
  std::vector<uint32_t> belowOf;
  {
    const double down = 1.1 * w;
    for (size_t i = 0; i < skin.size(); ++i) {
      const Vec p = skin.middle(i), n = skin.n[i];
      const double low = car.edge.at(p.x);
      if (n.z > 0.6 || n.z < -0.93 || p.z > low + down || p.z < low - 0.25 * w) continue;
      const Vec d{0, 0, -down};
      measured.add(skin.corner(i, 0) + d, skin.corner(i, 1) + d, skin.corner(i, 2) + d, n, skin.area[i]);
      belowOf.push_back(uint32_t(i));
    }
  }
  // (at an arch from the side of the flare, not from the bevel under its edge)
  Pieces fromSides;
  for (size_t i = 0; i < measured.size(); ++i) {
    const Vec p = measured.middle(i), n = measured.n[i];
    bool lip = false;
    for (size_t a = 0; a < car.arches.size() && !lip; ++a) {
      const MasterArch& A = car.found.arches[a];
      lip = !car.stays[a] && A.side * p.y > A.inner && n.y * A.side < 0.85 && car.arches[a].within(p.x, p.z, 0.8 * w);
    }
    if (!lip) fromSides.add(measured, i);
  }

  // ---------------------------------------------------------------- 3. distances, inside or out, the wall by place
  const Grid g = gridOf(car, s.h, w, 2 * w);
  const double thickest = std::max({w, s.roof, s.sill, s.pillar, 1.22 * w}), reach = thickest + s.round + 1.4 * w;
  Field d = distances(g, fromSides.mesh, reach);
  lap("distances");
  const Grid cg = coarseOf(g);
  const auto fineAt = [&](int x, int y, int z) { return g.at(std::min(x * kCoarse, g.X - 1), std::min(y * kCoarse, g.Y - 1), std::min(z * kCoarse, g.Z - 1)); };
  const Mesh ring = roundOf(car, skin, sheets);
  const WindingNumber round(ring.pos, ring.idx, 2.2);
  const Field cw = insideShare(g, cg, round, d, reach, 0.2 * w);
  lap("inside");
  // the wall at every point near the skin
  double belt = INFINITY, roofTop = car.hi[2];
  std::vector<std::vector<Vec>> rims;
  {
    double x0 = INFINITY, x1 = -INFINITY;
    for (const auto& W : car.found.windows) {
      std::vector<Vec> rim;
      for (size_t i = 0; i < W.poly.size(); ++i) {
        const size_t j = (i + 1) % W.poly.size();
        const auto at = [&](size_t k) { return vec(W.o) + vec(W.u) * W.poly[k][0] + vec(W.v) * W.poly[k][1] + vec(W.d) * W.frame[k]; };
        const Vec a = at(i), b = at(j);
        const int n = std::max(1, int(std::ceil(length(b - a) / (0.4 * w))));
        for (int k = 0; k < n; ++k) rim.push_back(a + (b - a) * (double(k) / n));
      }
      for (const Vec& p : rim) belt = std::min(belt, p.z), x0 = std::min(x0, p.x), x1 = std::max(x1, p.x);
      rims.push_back(std::move(rim));
    }
    if (x1 > x0) {  // the roof: the top between the windows (a wing behind may stand higher)
      roofTop = -INFINITY;
      for (size_t i = 0; i < skin.size(); ++i) {
        const Vec p = skin.middle(i);
        if (p.x > x0 && p.x < x1) roofTop = std::max(roofTop, p.z);
      }
    }
  }
  Field ct(cg.size(), float(w));
  tbb::parallel_for(0, cg.X, [&](int x) {
    for (int y = 0; y < cg.Y; ++y)
      for (int z = 0; z < cg.Z; ++z) {
        const Vec p = cg.point(x, y, z);
        const double near = d[fineAt(x, y, z)];
        if (near >= reach - 0.01) continue;
        double t = w;
        t += (s.roof - w) * smoothStep(roofTop - 5.3 * w, roofTop - 1.8 * w, p.z);
        const double low = car.edge.at(p.x);
        t += (s.sill - t) * (1 - smoothStep(low + w, low + 4 * w, p.z));
        for (size_t a = 0; a < car.arches.size(); ++a) {  // a little more along an arch's edge
          const MasterArch& A = car.found.arches[a];
          const Outline& o = car.arches[a];
          if (A.side * p.y < A.inner - w || p.x < o.lo[0] - 3 * w || p.x > o.hi[0] + 3 * w || p.z > o.hi[1] + 3 * w) continue;
          t += (std::max(t, 1.22 * w) - t) * (1 - smoothStep(w, 3 * w, std::fabs(o.outside(p.x, p.z))));
        }
        if (p.z > belt - 3 * w) {  // and round the windows; between two of them a pillar
          double d1 = INFINITY, d2 = INFINITY;
          for (const auto& rim : rims) {
            double b = INFINITY;
            for (const Vec& q : rim) b = std::min(b, dot(q - p, q - p));
            b = std::sqrt(b);
            if (b < d1) d2 = d1, d1 = b;
            else d2 = std::min(d2, b);
          }
          t += (std::max(t, 1.2 * w) - t) * (1 - smoothStep(1.6 * w, 3.2 * w, d1));
          if (std::isfinite(d2)) t += (std::max(t, s.pillar) - t) * (1 - smoothStep(4.5 * w, 7.5 * w, d1 + d2)) * smoothStep(belt - 2 * w, belt + w, p.z);
        }
        ct[cg.at(x, y, z)] = float(t);
      }
  });
  if (params.contains("strokes") && params["strokes"].is_array() && !params["strokes"].empty()) {
    const nlohmann::json painted = {{"strokes", params["strokes"]}};
    const MeshBVH onSkin(skin.mesh.pos, skin.mesh.idx);
    tbb::parallel_for(0, cg.X, [&](int x) {
      for (int y = 0; y < cg.Y; ++y)
        for (int z = 0; z < cg.Z; ++z) {
          float& t = ct[cg.at(x, y, z)];
          // (painted on the outside: what counts is the skin beside the point, not the point itself)
          const auto q = onSkin.closestPointToPoint(arr(cg.point(x, y, z)), 6 * w);
          if (q) t = float(wallAtPoint(painted, t, 0, 1, q->point));
        }
    });
  }
  // the points that may be hollow: inside, in front of an arch, and straight below the hollow
  std::vector<uint8_t> inside(g.size());
  columns(g, [&](int x, int y) {
    const size_t c = g.at(x, y, 0);
    for (int z = 0; z < g.Z; ++z) {
      const Vec p = g.point(x, y, z);
      uint8_t& in = inside[c + z];
      in = cw[cg.at((x + 1) / kCoarse, (y + 1) / kCoarse, (z + 1) / kCoarse)] > 0.5f;
      if (in) continue;
      for (size_t a = 0; a < car.arches.size() && !in; ++a) {
        const MasterArch& A = car.found.arches[a];
        if (A.wanted && A.side * p.y > A.inner - w && car.arches[a].within(p.x, p.z, 0)) in = 2;
      }
    }
    const double pull = car.edge.at(g.o.x + x * g.h) + 7 * w;
    bool on = false;
    for (int z = g.Z - 1; z >= 0; --z) {
      const bool room = d[c + z] > s.least;
      if (inside[c + z] == 1 && room && g.o.z + z * g.h < pull) on = true;
      if (!room) on = false;
      if (on && !inside[c + z]) inside[c + z] = 1;
    }
  });
  lap("wall");

  // ---------------------------------------------------------------- 4. the inner shape
  const auto room = [&](size_t i) { return inside[i] ? double(d[i]) : -double(d[i]); };
  // Where a ball of radius r fits that stays the wall (at most `most`) off the skin: above
  // zero. The shape its middle can reach is smoothed by calm, then grown by the ball.
  Mesh middles;  // that shape's surface
  const auto ballRoom = [&](double r, double calm, double most) {
    Field f(g.size());
    columns(g, [&](int x, int y) {
      const size_t c = g.at(x, y, 0);
      for (int z = 0; z < g.Z; ++z) {
        double t = room(c + z);
        if (t > r + thickest + 1.2 * w) t = 1.2 * w;
        else if (t < 0) t = -0.8 * w;
        else {
          double wall = cg.between(ct, g.point(x, y, z));
          if (most > 0 && wall < w * 1.15) wall = std::min(wall, most);
          t = std::clamp(t - wall - r, -0.8 * w, 1.2 * w);
        }
        f[c + z] = float(t);
      }
    });
    smooth(g, f, calm);
    closeBorder(g, f);
    keepBiggest(g, f);
    middles = surfaceOf(g, f);
    const Field away = distances(g, middles, r + 0.7 * w);
    tbb::parallel_for(size_t(0), size_t(g.X), [&](size_t x) {
      const size_t n = size_t(g.Y) * g.Z;
      for (size_t i = x * n; i < (x + 1) * n; ++i) f[i] = float(f[i] > 0 ? r + std::min(0.3 * w, double(f[i])) : r - away[i]);
    });
    return f;
  };
  Field core = ballRoom(s.round, 0.6 * w, 0);
  lap("ball");
  // where that ball leaves the wall over twice what it should be, a small one goes in as well
  Mesh lumps;
  {
    const MeshBVH tree(middles.pos, middles.idx);
    std::vector<Vec> at(skin.size());
    std::vector<uint8_t> hit(skin.size(), 0);
    tbb::parallel_for(size_t(0), skin.size(), [&](size_t i) {
      const Vec p = skin.middle(i);
      const auto q = tree.closestPointToPoint(arr(p), 5 * w + s.round);
      if (!q) return;
      const double wall = q->distance - s.round;
      if (wall > 2.05 * cg.between(ct, p) && wall < 5 * w && dot(vec(q->point) - p, skin.n[i]) < 0) hit[i] = 1, at[i] = vec(q->point);
    });
    std::vector<uint8_t> have(cg.size(), 0);
    for (size_t i = 0; i < at.size(); ++i) {
      if (!hit[i]) continue;
      const Vec c = (at[i] - cg.o) * (1 / cg.h);
      const size_t k = cg.at(int(std::lround(c.x)), int(std::lround(c.y)), int(std::lround(c.z)));
      if (have[k]) continue;
      have[k] = 1;
      const uint32_t v = uint32_t(lumps.vertexCount());
      for (const Vec& q : {at[i], at[i] + Vec{0.01, 0, 0}, at[i] + Vec{0, 0.01, 0}}) lumps.pos.insert(lumps.pos.end(), {float(q.x), float(q.y), float(q.z)});
      lumps.idx.insert(lumps.idx.end(), {v, v + 1, v + 2});
    }
  }
  if (talk) std::fprintf(stderr, "[master] lumps at %zu spots\n", lumps.faceCount());
  const auto softLeast = [](double a, double b, double k) {
    const double q = std::max(k - std::fabs(a - b), 0.0) / k;
    return std::min(a, b) - q * q * k * 0.25;
  };
  smooth(g, core, 0.3 * w);
  if (!lumps.idx.empty()) {
    Field share = distances(g, lumps, 3 * w);  // how much the small ball counts, coming and going without beads
    tbb::parallel_for(size_t(0), size_t(g.X), [&](size_t x) {
      const size_t n = size_t(g.Y) * g.Z;
      for (size_t i = x * n; i < (x + 1) * n; ++i) share[i] = float(1 - smoothStep(1.6 * w, 3 * w, share[i]));
    });
    smooth(g, share, 0.8 * w);
    Field tight = ballRoom(0.275 * s.round, 0.15 * w, 0.94 * w);
    smooth(g, tight, 0.15 * w);
    tbb::parallel_for(size_t(0), size_t(g.X), [&](size_t x) {
      const size_t n = size_t(g.Y) * g.Z;
      for (size_t i = x * n; i < (x + 1) * n; ++i)
        if (share[i] > 0) core[i] = float(-softLeast(-double(core[i]), -(std::min(w, double(tight[i])) - 1.2 * w * (1 - share[i])), 0.3 * w));
    });
    smooth(g, core, 0.1 * w);
    lap("lumps");
  }
  tbb::parallel_for(size_t(0), size_t(g.X), [&](size_t x) {  // never thinner than the least wall
    const size_t n = size_t(g.Y) * g.Z;
    for (size_t i = x * n; i < (x + 1) * n; ++i) core[i] = float(softLeast(core[i], std::clamp(room(i) - s.least, -w, 1.5 * w), 0.12 * w));
  });
  closeBorder(g, core);
  keepBiggest(g, core);
  const Mesh inner = surfaceOf(g, core);
  Field().swap(core);
  lap("inner shape");
  keep("inner", inner);

  // ---------------------------------------------------------------- 5. backing
  Mesh backing;
  {
    const double enough = 2.4 * w, deep = 1.4 * thickest + 0.3 * w, close = 1.6 * w;
    const RayCaster own(car.model.pos, car.model.idx);
    std::vector<Vec> fn(car.model.faceCount());
    for (size_t f = 0; f < fn.size(); ++f) {
      const Vec a = cornerOf(car.model, car.model.idx[f * 3]);
      fn[f] = unit(cross(cornerOf(car.model, car.model.idx[f * 3 + 1]) - a, cornerOf(car.model, car.model.idx[f * 3 + 2]) - a));
    }
    // how much of the model lies behind each piece: straight in, and up to 30 degrees off.
    // Of a solid model (closed) only what has a hollow of its own behind it counts: where the
    // way in comes out in the open air, the part is that slim by design (a lip, a post).
    std::vector<float> behind(measured.size(), 9e9f), closed(skin.size(), 9e9f);
    const auto openAir = [&](const Vec& p) { return round.at(arr(p)) < 0.5 || own.firstHit(arr(p), {0, 0, -1}).face < 0; };
    tbb::parallel_for(size_t(0), skin.size(), [&](size_t i) {
      const Vec n = skin.n[i], p = skin.middle(i), from = p - n * (1e-4 * w);
      const Vec u = unit(cross(n, std::fabs(n.z) < 0.8 ? Vec{0, 0, 1} : Vec{1, 0, 0})), v = cross(n, u);
      double best = INFINITY, shut = INFINITY;
      for (int k = 0; k < 17 && shut > 0.3 * w; ++k) {
        const double off = k == 0 ? 0 : k < 9 ? 0.2618 : 0.5236, ph = k * 0.785398 + (k > 8 ? 0.39 : 0);
        const Vec r = n * -std::cos(off) + (u * std::cos(ph) + v * std::sin(ph)) * std::sin(off);
        const auto q = own.firstHit(arr(from), arr(r));
        if (q.face < 0 || dot(fn[size_t(q.face)], n) > (k > 0 ? -0.5 : 0.0)) continue;  // (0: the piece itself, by a rounding)
        if (fn[size_t(q.face)].z < -0.5 && p.z < car.edge.bodyAt(p.x) + 3 * w) continue;  // (out through the bottom: that is where the body ends)
        best = std::min(best, q.t);
        if (q.t < std::min(shut, enough) && !openAir(from + r * q.t + fn[size_t(q.face)] * (0.02 * w))) shut = q.t;
      }
      behind[i] = float(best), closed[i] = float(shut);
    });
    const auto boxOf = [&](const Vec& p, int k) {  // of boxes three walls wide: the k'th of the 27 round p's own (13)
      const auto side = [&](double x, double o, int up) { return uint64_t(int64_t(std::floor((x - o) / (3 * w))) + up + 8); };
      return side(p.x, g.o.x, k % 3 - 1) << 42 | side(p.y, g.o.y, k / 3 % 3 - 1) << 21 | side(p.z, g.o.z, k / 9 - 1);
    };
    const size_t slim = size_t(std::count_if(behind.begin(), behind.begin() + std::ptrdiff_t(skin.size()), [&](float b) { return b < enough; }));
    const bool solid = slim * 2 < skin.size();
    if (solid) {
      // (a crumb here and there is a ray that went astray between two lines, no hollow)
      std::copy(closed.begin(), closed.end(), behind.begin());
      std::unordered_map<uint64_t, double> room;
      for (size_t i = 0; i < skin.size(); ++i)
        if (behind[i] < enough) room[boxOf(skin.middle(i), 13)] += skin.area[i];
      for (size_t i = 0; i < skin.size(); ++i) {
        if (behind[i] >= enough) continue;
        double area = 0;
        for (int k = 0; k < 27; ++k)
          if (const auto it = room.find(boxOf(skin.middle(i), k)); it != room.end()) area += it->second;
        if (area < 2 * w * w) closed[i] = 9e9f;
      }
      std::copy(closed.begin(), closed.end(), behind.begin());
    }
    Mesh thin;
    for (size_t i = 0; i < skin.size(); ++i)
      if (behind[i] < enough)
        for (int k = 0; k < 3; ++k) {
          thin.idx.push_back(uint32_t(thin.vertexCount()));
          for (int c = 0; c < 3; ++c) thin.pos.push_back(skin.mesh.pos[(i * 3 + k) * 3 + c]);
        }
    keep("thin", thin);
    if (talk) std::fprintf(stderr, "[master] skin without enough behind it: %zu of %zu pieces\n", thin.faceCount(), skin.size());
    if (!thin.idx.empty()) {
      // the pieces beside a thin one get backing too; what carries the skin on below the edge goes with it
      const MeshBVH tree(thin.pos, thin.idx);
      tbb::parallel_for(size_t(0), skin.size(), [&](size_t i) {
        if (behind[i] < enough) return;
        const auto q = tree.closestPointToPoint(arr(skin.middle(i)), close);
        if (q && q->distance <= close) behind[i] = float(0.99 * enough);
      });
      for (size_t i = 0; i < belowOf.size(); ++i) behind[firstBelow + i] = behind[belowOf[i]];
      // (of a solid model only the skin round those places is looked at)
      if (solid) {
        std::unordered_set<uint64_t> near;
        for (size_t f = 0; f < thin.faceCount(); ++f) {
          const Vec p = cornerOf(thin, f * 3);
          for (int k = 0; k < 27; ++k) {
            const Vec q = p + Vec{(k % 3 - 1) * 3 * w, (k / 3 % 3 - 1) * 3 * w, (k / 9 - 1) * 3 * w};
            for (int j = 0; j < 27; ++j) near.insert(boxOf(q, j));
          }
        }
        Pieces some;
        std::vector<float> back;
        for (size_t i = 0; i < measured.size(); ++i)
          if (near.count(boxOf(measured.middle(i), 13))) some.add(measured, i), back.push_back(behind[i]);
        measured = std::move(some), behind = std::move(back);
      }
      // just under a solid model: that is its own bottom, nothing is added to it
      const auto underIt = [&](const Vec& p) {
        const auto a = own.firstHit(arr(p), {0, 0, 1});
        return a.face >= 0 && a.t < 3 * w && fn[size_t(a.face)].z < 0;
      };
      // skin further out at the same height: there the body goes on, and the nearest skin is
      // only the bottom of a groove or a step in it
      const RayCaster onSkin(skin.mesh.pos, skin.mesh.idx);
      const auto skinBeside = [&](const Vec& p, const Vec& n) {
        const auto out = [&](const Vec& d) {
          const auto a = onSkin.firstHit(arr(p), arr(d));
          return a.face >= 0 && a.t < 8 * w && dot(skin.n[size_t(a.face)], d) > 0;
        };
        const double l = std::hypot(n.x, n.y);
        return (l > 0.3 && out({n.x / l, n.y / l, 0})) || out({0, p.y < car.mid[1] ? -1.0 : 1.0, 0}) || out({p.x < car.mid[0] ? -1.0 : 1.0, 0, 0});
      };
      std::vector<int32_t> nearest;
      Field f = distances(g, measured.mesh, deep + 0.3 * w, &nearest);
      columns(g, [&](int x, int y) {
        const size_t c = g.at(x, y, 0);
        for (int z = 0; z < g.Z; ++z) {
          const int32_t t = nearest[c + z];
          const double k = f[c + z];
          float& to = f[c + z];
          if (t < 0) {
            to = -0.5f;
            continue;
          }
          const Vec p = g.point(x, y, z), q = nearestOnTriangle(p, measured.corner(t, 0), measured.corner(t, 1), measured.corner(t, 2));
          const double off = dot(p - q, measured.n[t]);
          double in = 0;  // 1 inside, -1 outside: by the skin itself where it is clear, at a tear by all of it round the point
          const double rough = p.z < car.base ? 0.5 : cg.between(cw, p);
          if (p.z < car.edge.at(p.x) || (off < 0 ? rough > 0.35 : rough < 0.65)) in = std::fabs(off) > 0.6 * k ? (off < 0 ? 1 : -1) : 0;
          if (in == 0) in = std::clamp((round.at(arr(p)) - 0.5) * 2, -1.0, 1.0);
          double v;
          if (in <= 0) v = std::max(-k - 0.02 * w, in * 2 * w);
          // (where the body itself ends above the cut, backing does not hang out below its rim)
          else if (p.z < q.z - 0.1 * w && std::fabs(off) < 0.8 * k && q.z < car.edge.bodyAt(q.x) + 3 * w && !skinBeside(p, measured.n[t])) v = -0.3 * w;
          else if (behind[t] >= enough) v = -0.3 * w;
          else if (solid && p.z < car.edge.bodyAt(p.x) + 3 * w && underIt(p)) v = -0.3 * w;
          else v = std::min({k - (behind[t] < 0.5 * w ? 0.02 : 0.22) * w, in * 2 * w, deep - k});
          to = float(v);
        }
      });
      closeBorder(g, f);
      backing = surfaceOf(g, f);
      keep("backing", backing);
    }
    lap("backing");
  }
  Field().swap(d);
  return {inner, backing, g.h};
}

}  // namespace

StepOut applyMasterHollow(const Mesh& given, const nlohmann::json& params) {
  const Settings s(params);
  const double w = s.wall;
  const auto t0 = std::chrono::steady_clock::now();
  nlohmann::json times = nlohmann::json::object(), notes = nlohmann::json::array();
  const bool talk = std::getenv("ANVIL_DEBUG") != nullptr;
  const auto lap = [&](const char* what) {
    const double t = std::chrono::duration<double>(std::chrono::steady_clock::now() - t0).count();
    times[what] = std::round(t * 10) / 10;
    if (talk) std::fprintf(stderr, "[master] %.1f s %s\n", t, what);
  };
  const auto keep = [&](const char* name, const Mesh& m) {  // for looking at a stage: ANVIL_MASTER_DUMP names a folder
    const char* dir = std::getenv("ANVIL_MASTER_DUMP");
    if (!dir) return;
    FILE* f = std::fopen((std::string(dir) + "/" + name + ".stl").c_str(), "wb");
    if (!f) return;
    const char head[80] = {0};
    const uint32_t n = uint32_t(m.faceCount());
    std::fwrite(head, 1, 80, f), std::fwrite(&n, 4, 1, f);
    for (size_t t = 0; t < n; ++t) {
      float q[13] = {0};
      for (int k = 0; k < 9; ++k) q[3 + k] = m.pos[size_t(m.idx[t * 3 + k / 3]) * 3 + k % 3];
      std::fwrite(q, 1, 50, f);
    }
    std::fclose(f);
  };

  // ---------------------------------------------------------------- 1. the model and its openings
  int parts = 1, joined = 0;
  const MasterOpenings found = masterOpenings(given, params);
  for (const auto& n : found.notes)  // (nothing on how a window is cut that stays shut)
    if (std::none_of(found.windows.begin(), found.windows.end(), [&](const auto& W) { return !W.wanted && n.rfind(W.name + ":", 0) == 0; })) notes.push_back(n);
  lap("openings");
  Mesh bare;  // without the wheels it came with
  if (!found.wheels.empty()) {
    std::vector<uint32_t> idx;
    for (size_t i = 0; i < given.idx.size(); ++i)
      if (!found.wheels[i / 3]) idx.push_back(given.idx[i]);
    bare = compact(given.pos, idx).mesh;
    notes.push_back("Its wheels were left out of the body.");
  }
  const Mesh& mesh = found.wheels.empty() ? given : bare;
  Manifold whole = wholeOf(mesh, 0.5 * w, parts, joined);
  const bool shell = thinShellShare(mesh, 0.6 * w) > 0.4;
  if (!shell && (whole.IsEmpty() || whole.Volume() < 1)) throw StepError("The Master Hollow needs a closed model: this one has open edges. Run Repair \xE2\x80\xBA Rebuild first, or use the Scan Hollow.");
  if (parts > 1) notes.push_back("The model's " + std::to_string(parts) + " parts were joined into one.");
  lap("solid");
  Car car{whole.IsEmpty() ? mesh : meshOf(whole), found, {}, {}, {}, 0, {}, {}, {}, {}};
  for (const auto& W : found.windows) car.windows.emplace_back(W.poly);
  for (const auto& A : found.arches) car.arches.emplace_back(A.poly);
  {
    for (int k = 0; k < 3; ++k) car.lo[k] = INFINITY, car.hi[k] = -INFINITY;
    for (size_t v = 0; v < car.model.pos.size(); ++v) car.lo[v % 3] = std::min(car.lo[v % 3], double(car.model.pos[v])), car.hi[v % 3] = std::max(car.hi[v % 3], double(car.model.pos[v]));
    for (int k = 0; k < 2; ++k) {  // (a mirror more on one side does not move the middle)
      const double m = (car.lo[k] + car.hi[k]) / 2;
      car.mid[k] = std::fabs(m) < 0.04 * (car.hi[k] - car.lo[k]) ? 0 : m;
      car.half[k] = std::max(car.hi[k] - car.mid[k], car.mid[k] - car.lo[k]);
    }
  }
  car.wellRim = 3 * w;
  car.edge.z = found.edge.z;
  car.edge.own = found.edge.own;
  if (params.value("edge", std::string("flat")) == "keep") car.edge.line = found.edge.own;
  if (car.edge.line.empty() && found.edge.given && car.edge.z > car.hi[2] - 2 * w) throw StepError("The lower edge is set at or above the top of the car. Give it a lower height.");
  car.base = car.edge.lowest() - 0.3 * w;
  Mesh sheets;
  for (const auto& W : found.windows) append(sheets, W.sheet);
  {
    // An arch left shut keeps its wheel well, with a wall round it, if the model has one:
    // most looks into it end on a wall on its own side of the car.
    const RayCaster own(car.model.pos, car.model.idx);
    for (size_t a = 0; a < found.arches.size(); ++a) {
      const MasterArch& A = found.arches[a];
      int hit = 0, all = 0;
      for (int i = 0; i < 400 && !A.wanted; ++i) {
        const double r = 0.9 * A.radius * std::sqrt((i + 0.5) / 400), t = i * 2.399963, x = A.x + r * std::cos(t), z = A.z + r * std::sin(t);
        if (z < car.edge.at(x) + w || car.arches[a].outside(x, z) > -0.5 * w) continue;
        const double y = A.outer + w;
        const auto q = own.firstHit({x, A.side * y, z}, {0, double(-A.side), 0});
        ++all, hit += q.face >= 0 && y - q.t > A.side * car.mid[1] + 0.1 * car.half[1];
      }
      car.stays.push_back(all && hit > 0.6 * all);
      if (!car.stays[a]) append(sheets, A.sheet);
    }
  }

  // ---------------------------------------------------------------- 2. the skin, and its deep pockets
  Pieces skin;
  int levelled = 0;
  Floors floors;
  // Behind a window that is a hole there is nothing to close or to thicken: a floor or backing
  // there would hang in the opening, out of the cut's reach.
  std::vector<Manifold> free;
  for (const auto& W : found.windows)
    if (W.open && W.wanted) {
      MasterWindow deep;
      deep.poly = W.poly, deep.o = W.o, deep.u = W.u, deep.v = W.v, deep.d = W.d, deep.out = W.out, deep.grow = W.grow, deep.in = W.in + 12 * w;
      const Manifold block = windowBlock(deep);
      if (!block.IsEmpty()) free.push_back(block);
    }
  if (!shell) {
    const double h = gridOf(car, s.h, w, 2 * w).h;
    if (h > 0.8 * w) throw StepError("This model is too large for a wall this thin. Scale it to the size you print first.");
    if (h > 1.6 * s.h) notes.push_back("The model is large for this wall, so its inside was worked out more coarsely than usual.");
    skin = outerSkin(car, s, sheets);
    if (!skin.size()) throw StepError("No outside was found on this model, or its wall is too thick for it.");
    lap("skin");
    floors = pocketFloors(car, s, skin, sheets, lap);
    levelled = floors.holes + (s.pockets > 0 ? floors.pockets : 0);
    const auto many = [](int n, const char* one, const char* more) { return std::to_string(n) + (n > 1 ? more : one); };
    if (floors.holes) notes.push_back(many(floors.holes, " small hole right through the outside was closed with a floor.", " small holes right through the outside were closed with a floor."));
    if (s.pockets > 0) notes.push_back(floors.pockets ? many(floors.pockets, " deep pocket in the outside was given a floor.", " deep pockets in the outside were given a floor.") : "No deep pockets were found in the outside.");
    lap("pockets");
    if (levelled) {
      keep("pockets", floors.mesh);
      Manifold floor = solidOf(floors.mesh);
      if (!free.empty()) {
        // (Of a floor that mostly lies there, the rest would hang loose at the opening's edge: it goes whole.)
        const Manifold open = Manifold::BatchBoolean(free, manifold::OpType::Add);
        std::vector<Manifold> stay;
        for (const Manifold& one : floor.Decompose()) {
          const Manifold rest = one - open;
          if (rest.Volume() > 0.6 * one.Volume()) stay.push_back(rest);
        }
        floor = Manifold::BatchBoolean(stay, manifold::OpType::Add);
      }
      whole = whole + floor, car.model = meshOf(whole), floors.mesh = meshOf(floor);
      skin = outerSkin(car, s, sheets, &skin, &floors.mesh);
      lap("skin again");
    }
    keep("skin", skin.mesh);
  }

  // ---------------------------------------------------------------- 2 to 5. the inside
  Manifold hollow, back, body = whole;
  double grid = 0;
  if (shell) {  // walls already: they are brought to thickness, not hollowed
    nlohmann::json p = params;
    p["method"] = "scan", p.erase("detail");
    body = solidOf(applyScanHollow(mesh, p).mesh);
    if (body.IsEmpty()) throw StepError("This model is a thin shell already, and its walls could not be made solid. Try the Scan Hollow, or Rebuild it first.");
    notes.push_back("This model is a thin shell already: its walls were thickened from inside, as the Scan Hollow does. Of the measurements only the wall and the lower edge count for it, not those for the roof, sills, pillars, thinnest spot, roundness or pockets.");
    lap("walls");
  } else {
    const Inside in = insideOf(car, s, skin, sheets, params, lap, keep);
    grid = in.grid;
    tbb::parallel_invoke([&] { hollow = solidOf(in.hollow, true); hollow = hollow.Simplify(0.003 * w); },
                         [&] {
                           if (!in.backing.idx.empty()) back = solidOf(in.backing, true).Simplify(0.004 * w);
                         });
    if (hollow.IsEmpty()) throw StepError("There is no room for a hollow of this wall in this model.");
    lap("inner solid");
  }

  // ---------------------------------------------------------------- 6. the exact cuts
  const double outer = (std::max(car.half[0], car.half[1]) + std::max(std::fabs(car.mid[0]), std::fabs(car.mid[1]))) * 2 + 10;
  std::vector<Manifold> archBlocks, footBlocks, cuts;
  nlohmann::json tellW = nlohmann::json::array(), tellA = nlohmann::json::array();
  for (const auto& A : found.arches) {
    nlohmann::json t = {{"id", A.id}, {"name", A.name}, {"side", A.side}, {"x", round2(A.x)}, {"z", round2(A.z)}, {"radius", round2(A.radius)}, {"opened", A.wanted}};
    if (!A.why.empty()) t["why"] = A.why;
    tellA.push_back(t);
    if (!A.wanted) continue;
    const CrossSection cs = CrossSection(ringOf(A.poly)).Offset(A.grow, CrossSection::JoinType::Round);
    archBlocks.push_back(sideBlock(cs, A.side, std::max(A.side * car.mid[1], A.inner - 2 * w), std::max(A.outer, A.side * car.mid[1] + car.half[1]) + 5 * w));
    // (no backing pokes out at the foot of an arch)
    const double top = car.edge.lowest() + 1.2 * w;
    const CrossSection foot = CrossSection(ringOf(A.poly)).Offset(0.35 * w, CrossSection::JoinType::Round) ^ CrossSection::Square({2 * outer, 2 * outer}, true).Translate({0, top - outer});
    footBlocks.push_back(sideBlock(foot, A.side, std::max(A.side * car.mid[1], A.inner - 2 * w), std::max(A.outer, A.side * car.mid[1] + car.half[1]) + 5 * w));
  }
  int opened = 0;
  for (const auto& W : found.windows) {
    std::string why = W.why;
    bool open = W.wanted;
    if (open) {
      Manifold c = !W.open && (W.side == "front" || W.side == "back") ? leaningBlock(W, w) : windowBlock(W);
      if (c.IsEmpty()) c = windowBlock(W);
      if (c.IsEmpty() || c.Volume() <= 0) open = false, why = "Its outline could not be made into a cut.";
      else cuts.push_back(c), ++opened;
    }
    nlohmann::json t = {{"id", W.id}, {"name", W.name}, {"side", W.side}, {"kind", W.open ? "open" : "closed"}, {"opened", open}};
    if (!why.empty()) t["why"] = why;
    tellW.push_back(t);
  }
  if (!back.IsEmpty()) {
    std::vector<Manifold> off = archBlocks;
    off.insert(off.end(), footBlocks.begin(), footBlocks.end());
    off.insert(off.end(), free.begin(), free.end());
    for (const auto& H : found.edge.hanging) {  // (nor round a pipe that sticks out: it stays as the model has it)
      const double x0 = H.lo[0] + (H.hi[0] > car.mid[0] ? 1.2 * w : -w), x1 = H.hi[0] + (H.hi[0] > car.mid[0] ? w : -1.2 * w);
      if (x1 > x0) off.push_back(Manifold::Cube({x1 - x0, H.hi[1] - H.lo[1] + 2 * w, H.hi[2] - H.lo[2] + 4 * w}).Translate({x0, H.lo[1] - w, H.lo[2] - w}));
    }
    if (!off.empty()) back = back - Manifold::BatchBoolean(off, manifold::OpType::Add);
    body = body + back;
    lap("with backing");
  }
  Manifold below;
  if (car.edge.line.empty()) below = Manifold::Cube({2 * outer, 2 * outer, outer}, true).Translate({0, 0, car.edge.z - outer / 2});
  else {
    SimplePolygon p{{-outer, car.edge.lowest() - outer}, {outer, car.edge.lowest() - outer}, {outer, car.edge.line.back()[1]}};
    for (size_t i = car.edge.line.size(); i-- > 0;) p.push_back({car.edge.line[i][0], car.edge.line[i][1]});
    p.push_back({-outer, car.edge.line.front()[1]});
    below = sideBlock(CrossSection(ringOf([&] {
                        std::vector<std::array<double, 2>> r;
                        for (const vec2& q : p) r.push_back({q.x, q.y});
                        return r;
                      }())),
                      1, -outer, outer);
  }
  cuts.insert(cuts.end(), archBlocks.begin(), archBlocks.end());
  cuts.push_back(below);
  if (!hollow.IsEmpty()) body = body - hollow;
  body = body - Manifold::BatchBoolean(cuts, manifold::OpType::Add);
  // what hangs below the edge and stays whole: the edge goes round it
  std::vector<Manifold> hang;
  for (const auto& H : found.edge.hanging) hang.push_back(Manifold::Cube({H.hi[0] - H.lo[0], H.hi[1] - H.lo[1], H.hi[2] - H.lo[2]}).Translate({H.lo[0], H.lo[1], H.lo[2]}));
  if (!hang.empty() && !whole.IsEmpty()) {
    // (only the thing itself: not a sliver of the valance beside it)
    std::vector<Manifold> bits = (whole ^ Manifold::BatchBoolean(hang, manifold::OpType::Add)).Decompose();
    double most = 0;
    for (const Manifold& b : bits) most = std::max(most, b.Volume());
    bits.erase(std::remove_if(bits.begin(), bits.end(), [&](const Manifold& b) { return b.Volume() < 0.25 * most; }), bits.end());
    if (!bits.empty()) body = body + (Manifold::BatchBoolean(bits, manifold::OpType::Add) - hollow);
  }
  std::vector<Manifold> pieces = body.Decompose();
  if (pieces.empty()) throw StepError("Nothing was left of the body: the wall may be too thick for this model.");
  std::sort(pieces.begin(), pieces.end(), [](const Manifold& a, const Manifold& b) { return a.Volume() > b.Volume(); });
  body = pieces[0];
  nlohmann::json loose = nlohmann::json::array();
  for (size_t i = 1; i < pieces.size(); ++i) {
    if (pieces[i].Volume() < 0.5 * w * w * w) continue;
    const manifold::Box b = pieces[i].BoundingBox();
    loose.push_back({{"volume", round2(pieces[i].Volume())}, {"at", {round2((b.min.x + b.max.x) / 2), round2((b.min.y + b.max.y) / 2), round2((b.min.z + b.max.z) / 2)}}});
  }
  lap("cuts");

  // ---------------------------------------------------------------- 7. the clean finish
  StepOut out;
  out.mesh = meshOf(body.Simplify(0.0008 * w));
  keep("raw", out.mesh);
  int healed = 0;
  Trouble bad = troubleOf(out.mesh);
  if (talk) std::fprintf(stderr, "[master] crossing %zu, crowded %zu\n", bad.crossing, bad.crowded);
  Mesh best;  // (a later round may make it worse again)
  size_t fewest = SIZE_MAX;
  const auto remember = [&] {
    if (bad.crossing + bad.crowded < fewest) fewest = bad.crossing + bad.crowded, best = out.mesh;
  };
  for (int turn = 1; turn <= 6 && (bad.crossing || bad.crowded); ++turn) {
    remember();
    const bool few = bad.crossing + bad.crowded < 60;
    Mesh trial = out.mesh;
    if (few || turn > 3) untangle(trial, bad, 0.04 * w);
    if (few || turn > 3) {
      const Trouble now = troubleOf(trial);
      if (now.crossing + now.crowded < bad.crossing + bad.crowded) out.mesh = trial, bad = now;
      lap("untangled");
    }
    if (!bad.crossing && !bad.crowded) break;
    const Healed h = healOnce(solidOf(out.mesh), out.mesh, bad, 0.5 * w, 0.04 * w, 0.0113 * w * turn);
    if (h.solid.IsEmpty()) break;
    lap("healed");
    healed += h.places;
    std::vector<Manifold> ps = h.solid.Decompose();
    const Manifold& big = *std::max_element(ps.begin(), ps.end(), [](const Manifold& a, const Manifold& b) { return a.Volume() < b.Volume(); });
    trial = meshOf(big.Simplify(0.0008 * w));
    const Trouble now = troubleOf(trial);
    if (talk) std::fprintf(stderr, "[master] healed %d places: crossing %zu, crowded %zu\n", h.places, now.crossing, now.crowded);
    out.mesh = trial, bad = now;
  }
  if (bad.crossing + bad.crowded > fewest) out.mesh = best, bad = troubleOf(out.mesh);
  best = Mesh();
  {  // the surface's own largest piece: a hair's hollow the cuts left inside a wall is filled
    const Parts all = partsOf(out.mesh.faceCount(), pairEdges(out.mesh.idx, out.mesh.vertexCount(), nullptr).twins);
    if (all.sizes.size() > 1) {
      const int32_t big = int32_t(std::max_element(all.sizes.begin(), all.sizes.end()) - all.sizes.begin());
      std::vector<uint32_t> idx;
      for (size_t f = 0; f < all.part.size(); ++f)
        if (all.part[f] == big)
          for (int k = 0; k < 3; ++k) idx.push_back(out.mesh.idx[f * 3 + k]);
      out.mesh = compact(out.mesh.pos, idx).mesh;
    }
  }
  lap("finish");

  // ---------------------------------------------------------------- 8. the level edge round the windows
  nlohmann::json seats;
  if (params.contains("seat") && params["seat"].is_object() && opened) {
    std::vector<EdgeWindow> to;
    for (size_t i = 0; i < found.windows.size(); ++i) {
      const MasterWindow& W = found.windows[i];
      if (!tellW[i]["opened"].get<bool>()) continue;
      EdgeWindow e{W.id, {}, {-W.d[0], -W.d[1], -W.d[2]}};
      for (size_t k = 0; k < W.poly.size(); ++k) {
        const double x = W.poly[k][0], y = W.poly[k][1], z = k < W.pane.size() ? W.pane[k] : 0;
        e.points.push_back({W.o[0] + x * W.u[0] + y * W.v[0] + z * W.d[0], W.o[1] + x * W.u[1] + y * W.v[1] + z * W.d[1], W.o[2] + x * W.u[2] + y * W.v[2] + z * W.d[2]});
      }
      to.push_back(std::move(e));
    }
    StepOut done = levelEdges(out.mesh, car.model, to, params["seat"]);
    out.mesh = std::move(done.mesh), seats = done.info["windows"];
    bad = troubleOf(out.mesh);
    lap("level edge");
  }

  // ---------------------------------------------------------------- what to say about it
  double volume = 0;
  for (size_t f = 0; f < out.mesh.faceCount(); ++f) {
    const Vec a = cornerOf(out.mesh, out.mesh.idx[f * 3]), b = cornerOf(out.mesh, out.mesh.idx[f * 3 + 1]), c = cornerOf(out.mesh, out.mesh.idx[f * 3 + 2]);
    volume += dot(a, cross(b, c)) / 6;
  }
  const nlohmann::json walls = wallSpots(out.mesh, {{"min", 0.8 * s.least}}).value;
  lap("measured");
  if (!loose.empty()) notes.push_back(std::to_string(loose.size()) + " loose piece" + (loose.size() > 1 ? "s that were" : " that was") + " cut free (floor or inner arches, usually) " + (loose.size() > 1 ? "were" : "was") + " left out.");
  if (bad.crossing || bad.crowded) notes.push_back("The surface still crosses itself in a few spots.");
  double thinnest = walls.value("median", w);
  nlohmann::json thinAt;
  if (walls.contains("spots"))
    for (const auto& q : walls["spots"])
      if (q.value("wall", thinnest) < thinnest) thinnest = q.value("wall", thinnest), thinAt = q.value("at", nlohmann::json());
  if (thinAt.is_null() && walls.contains("lowest")) thinnest = walls["lowest"]["wall"].get<double>(), thinAt = walls["lowest"]["at"];
  if (shell && walls.value("area", 0.0) > 100 * w * w) {
    char mm[16];
    std::snprintf(mm, sizeof mm, "%.2f", 0.8 * s.least);
    notes.push_back("About " + std::to_string(int(std::lround(walls.value("area", 0.0) / 10)) * 10) + " square mm of it is still thinner than " + mm + " mm, mostly along the edges of its openings. Look at the thickness before you print it.");
  }
  out.info = {{"method", "master"}, {"wall", w}, {"windows", tellW}, {"arches", tellA}, {"edge", {{"z", round2(car.edge.lowest())}, {"cut", car.edge.line.empty()}}},
              {"median", walls.value("median", 0.0)}, {"thinnest", thinnest}, {"thinArea", walls.value("area", 0.0)}, {"volume", volume}, {"weightG", round2(volume * 1.15e-3)},
              {"crossings", bad.crossing}, {"healed", healed}, {"pockets", levelled}, {"deepPockets", s.pockets > 0 ? 0 : floors.pockets}, {"loose", loose}, {"parts", parts}, {"joinedParts", joined}, {"grid", grid}, {"shell", shell}, {"notes", notes}, {"times", times}};
  if (!thinAt.is_null()) out.info["thinnestAt"] = thinAt;
  if (!seats.is_null()) out.info["seat"] = seats;
  return out;
}

}  // namespace anvil
