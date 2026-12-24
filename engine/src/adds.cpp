// The Adds, Anvil 2.0: shapes, tubes and parts joined to the body (or cut
// from it) exactly, in the engine, so they look and print as if moulded on.
//
// The page makes the pieces (a box, a NACA duct, a tube along a line, a part
// from an STL, placed); here, on a closed body:
//   seat:    the gap under a piece, along a direction, filled down to the
//            body where it is no wider than maxGap (a scoop or a mirror's
//            foot sits flush; a wing's blade, far above, is left alone)
//   fillet:  a round where the piece meets the body, of a set size: the
//            body and the piece closed with a ball near the piece
//   pocket:  a cut only so deep under the surface, along a direction, with
//            an even layer of wall kept behind it
// A body that is not one closed solid is handed back (info.fallback): the
// page then does it the Anvil 1 way.
#include <algorithm>
#include <array>
#include <map>
#include <cmath>
#include <vector>

#include <manifold/cross_section.h>
#include <manifold/manifold.h>

#include <openvdb/openvdb.h>
#include <openvdb/tools/LevelSetRebuild.h>
#include <openvdb/tools/MeshToVolume.h>
#include <openvdb/tools/VolumeToMesh.h>
#include <tbb/parallel_for.h>
#undef near
#undef far
#include <mutex>

#include "bvh.h"
#include "rays.h"
#include "steps.h"

namespace anvil {
namespace {

using manifold::CrossSection;
using manifold::Manifold;
using manifold::MeshGL64;
using manifold::Polygons;
using manifold::vec2;
using manifold::vec3;
using V3 = std::array<double, 3>;

double dot(const V3& a, const V3& b) { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; }
V3 cross(const V3& a, const V3& b) { return {a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]}; }
V3 unit(const V3& a) {
  const double l = std::sqrt(dot(a, a));
  return l > 0 ? V3{a[0] / l, a[1] / l, a[2] / l} : V3{0, 0, 0};
}

Manifold solidOf(const std::vector<float>& pos, const std::vector<uint32_t>& idx) {
  MeshGL64 gl;
  gl.numProp = 3;
  gl.vertProperties.assign(pos.begin(), pos.end());
  gl.triVerts.assign(idx.begin(), idx.end());
  gl = gl.Merge();  // (it hands back the joined mesh)
  Manifold m(gl);
  if (m.Status() != Manifold::Error::NoError || m.IsEmpty()) return Manifold();
  if (m.Volume() < 0) {
    for (size_t t = 0; t < gl.triVerts.size(); t += 3) std::swap(gl.triVerts[t + 1], gl.triVerts[t + 2]);
    m = Manifold(gl);
  }
  return m;
}

Mesh meshOf(const Manifold& m) {
  const MeshGL64 out = m.GetMeshGL64();
  Mesh r;
  r.pos.resize(out.NumVert() * 3);
  for (size_t v = 0; v < out.NumVert(); ++v)
    for (int k = 0; k < 3; ++k) r.pos[v * 3 + k] = (float)out.vertProperties[v * out.numProp + k];
  r.idx.assign(out.triVerts.begin(), out.triVerts.end());
  return r;
}


Manifold levelToSolid(openvdb::FloatGrid& grid, double iso) {
  std::vector<openvdb::Vec3s> pts;
  std::vector<openvdb::Vec3I> tris;
  std::vector<openvdb::Vec4I> quads;
  openvdb::tools::volumeToMesh(grid, pts, tris, quads, iso, 0.0);
  if (pts.empty()) return Manifold();
  MeshGL64 gl;
  gl.numProp = 3;
  for (const auto& q : pts) gl.vertProperties.insert(gl.vertProperties.end(), {q.x(), q.y(), q.z()});
  for (const auto& q : quads) gl.triVerts.insert(gl.triVerts.end(), {q[0], q[1], q[2], q[0], q[2], q[3]});
  for (const auto& t : tris) gl.triVerts.insert(gl.triVerts.end(), {t[0], t[1], t[2]});
  gl = gl.Merge();  // (it hands back the joined mesh)
  Manifold m(gl);
  if (m.Status() != Manifold::Error::NoError) return Manifold();
  if (m.Volume() < 0) {
    for (size_t t = 0; t < gl.triVerts.size(); t += 3) std::swap(gl.triVerts[t + 1], gl.triVerts[t + 2]);
    m = Manifold(gl);
  }
  return m;
}

// A solid's level set (negative inside), on voxels of h, a band of `band` voxels.
openvdb::FloatGrid::Ptr levelOf(const Manifold& m, double h, float band) {
  const MeshGL64 gl = m.GetMeshGL64();
  std::vector<openvdb::Vec3s> pts(gl.NumVert());
  for (size_t v = 0; v < pts.size(); ++v) pts[v] = {(float)gl.vertProperties[v * gl.numProp], (float)gl.vertProperties[v * gl.numProp + 1], (float)gl.vertProperties[v * gl.numProp + 2]};
  std::vector<openvdb::Vec3I> tris(gl.NumTri());
  for (size_t t = 0; t < tris.size(); ++t) tris[t] = openvdb::Vec3I((int)gl.triVerts[t * 3], (int)gl.triVerts[t * 3 + 1], (int)gl.triVerts[t * 3 + 2]);
  const auto xf = openvdb::math::Transform::createLinearTransform(h);
  return openvdb::tools::meshToLevelSet<openvdb::FloatGrid>(*xf, pts, tris, band);
}

// A frame with w along `dir`: local (x, y) across it, z along it.
struct DirFrame {
  V3 u, v, w;
  manifold::mat3x4 toLocal() const {
    manifold::mat3x4 T;
    for (int k = 0; k < 3; ++k) T[k][0] = u[k], T[k][1] = v[k], T[k][2] = w[k];
    T[3][0] = T[3][1] = T[3][2] = 0;
    return T;
  }
  manifold::mat3x4 toWorld() const {
    manifold::mat3x4 T;
    for (int k = 0; k < 3; ++k) T[0][k] = u[k], T[1][k] = v[k], T[2][k] = w[k], T[3][k] = 0;
    return T;
  }
};
DirFrame dirFrame(const V3& dir) {
  DirFrame f;
  f.w = unit(dir);
  const V3 a = std::fabs(f.w[2]) < 0.9 ? V3{0, 0, 1} : V3{1, 0, 0};
  f.u = unit(cross(a, f.w));
  f.v = cross(f.w, f.u);
  return f;
}

// The gap under the pieces along `dir`, filled down into the body where it is
// no wider than maxGap: columns from the pieces' underside to 0.3 into the body.
Manifold seatFill(const Manifold& body, const Manifold& pieces, const V3& dir, double maxGap, double h) {
  const DirFrame f = dirFrame(dir);
  const Manifold P = pieces.Transform(f.toLocal()), B = body.Transform(f.toLocal());
  const Mesh pm = meshOf(P), bm = meshOf(B);
  const RayCaster castP(pm.pos, pm.idx), castB(bm.pos, bm.idx);
  const manifold::Box pb = P.BoundingBox();
  const int nx = (int)std::ceil((pb.max.x - pb.min.x) / h) + 1, ny = (int)std::ceil((pb.max.y - pb.min.y) / h) + 1;
  // Per cell: the pieces' underside (the last exit along +z) and the body under it.
  std::vector<double> top(size_t(nx) * ny, NAN), bot(size_t(nx) * ny, NAN);
  tbb::parallel_for(0, ny, [&](int j) {
    for (int i = 0; i < nx; ++i) {
      const double x = pb.min.x + i * h, y = pb.min.y + j * h;
      // z runs along dir, so the pieces' underside is their largest z: from beyond it, back along -z.
      const double far = pb.max.z + maxGap + 50;
      const double tFromBelow = castP.first({x, y, far}, {0, 0, -1});
      if (!std::isfinite(tFromBelow)) continue;
      const double zUnder = far - tFromBelow;
      const double tb = castB.first({x, y, zUnder - 0.05}, {0, 0, 1});
      if (!std::isfinite(tb) || tb > maxGap) continue;
      top[size_t(j) * nx + i] = zUnder - 0.1, bot[size_t(j) * nx + i] = zUnder - 0.05 + tb + 0.3;
    }
  });
  // As boxes per cell column, merged: a dense field over the cells.
  double zlo = INFINITY, zhi = -INFINITY;
  for (size_t c = 0; c < top.size(); ++c)
    if (!std::isnan(top[c])) zlo = std::min(zlo, top[c]), zhi = std::max(zhi, bot[c]);
  if (!std::isfinite(zlo)) return Manifold();
  const int nz = (int)std::ceil((zhi - zlo) / h) + 3;
  auto grid = openvdb::FloatGrid::create(float(3 * h));
  {
    auto acc = grid->getAccessor();
    for (int j = 0; j < ny; ++j)
      for (int i = 0; i < nx; ++i) {
        const double t0 = top[size_t(j) * nx + i], b0 = bot[size_t(j) * nx + i];
        if (std::isnan(t0)) continue;
        for (int k = 0; k < nz; ++k) {
          const double z = zlo - h + k * h;
          const double v = std::max(t0 - z, z - b0);
          if (v < 3 * h) acc.setValue(openvdb::Coord(i, j, k), (float)std::max(v, -3 * h));
        }
      }
  }
  openvdb::math::Mat4d M = openvdb::math::Mat4d::identity();
  // index → local: x = min.x + i h, y = min.y + j h, z = zlo - h + k h; local → world by the frame.
  for (int k = 0; k < 3; ++k) M(0, k) = f.u[k] * h, M(1, k) = f.v[k] * h, M(2, k) = f.w[k] * h;
  for (int k = 0; k < 3; ++k) M(3, k) = f.u[k] * pb.min.x + f.v[k] * pb.min.y + f.w[k] * (zlo - h);
  grid->setTransform(openvdb::math::Transform::createLinearTransform(M));
  return levelToSolid(*grid, 0.0);
}

// A round of radius r where `piece` meets `body`: (body ∪ piece) closed with a
// ball of r, near the piece only (within 1.5 r of it).
Manifold filletAt(const Manifold& body, const Manifold& piece, double r) {
  const manifold::Box pb = piece.BoundingBox();
  const double pad = 3 * r + 1;
  const Manifold crop = (body + piece) ^ Manifold::Cube({pb.max.x - pb.min.x + 2 * pad, pb.max.y - pb.min.y + 2 * pad, pb.max.z - pb.min.z + 2 * pad}).Translate({pb.min.x - pad, pb.min.y - pad, pb.min.z - pad});
  const double h = std::clamp(r / 5, 0.03, 0.1);
  const float band = float(r / h + 4);
  auto ls = levelOf(crop, h, band);
  // Grown by r and measured again from there, then taken back by r: the closing.
  auto grown = openvdb::tools::levelSetRebuild(*ls, float(r), 3.0f, band, nullptr);
  const Manifold closed = levelToSolid(*grown, -r);
  if (closed.IsEmpty()) return Manifold();
  // Near the piece: within 1.5 r of it.
  auto lp = levelOf(piece, h, float(1.5 * r / h + 3));
  const Manifold nearPiece = levelToSolid(*lp, 1.5 * r);
  return (closed ^ nearPiece) - body - piece;
}

// Crumbs (under a cubic millimetre) the joins break off where the body's skins
// cut through each other go; the model's own small parts (the same box before) stay.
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

StepOut applyAttach(const Mesh& mesh, const nlohmann::json& params, const Tape& tape) {
  if (!tape.empty()) return handBack(mesh, "masking tape");
  if (!params.contains("pieces")) return handBack(mesh, "no pieces");
  Manifold body = solidOf(mesh.pos, mesh.idx);
  if (body.IsEmpty()) return handBack(mesh, "the body is not one closed solid");
  {
    static std::once_flag once;
    std::call_once(once, [] { openvdb::initialize(); });
  }
  std::vector<Manifold> list;
  for (const auto& p : params["pieces"]) {
    std::vector<float> pos;
    for (const auto& v : p["positions"]) pos.push_back(v.get<float>());
    std::vector<uint32_t> idx;
    for (const auto& v : p["indices"]) idx.push_back(v.get<uint32_t>());
    const Manifold m = solidOf(pos, idx);
    if (!m.IsEmpty()) list.push_back(m);
  }
  if (list.empty()) throw StepError("The shape could not be made: change its size.");
  const Manifold pieces = Manifold::BatchBoolean(list, manifold::OpType::Add);
  const std::string mode = params.value("mode", std::string("add"));
  nlohmann::json warnings = nlohmann::json::array();
  const double v0 = body.Volume();
  Manifold out;
  bool filled = false, rounded = false;
  if (mode == "add") {
    Manifold all = pieces;
    if (params.contains("seat") && params["seat"].is_object()) {
      const auto& s = params["seat"];
      const V3 dir{s["dir"][0].get<double>(), s["dir"][1].get<double>(), s["dir"][2].get<double>()};
      const Manifold fill = seatFill(body, pieces, dir, s.value("maxGap", 3.0), std::clamp(s.value("grid", 0.08), 0.03, 0.3));
      if (!fill.IsEmpty()) all = all + fill, filled = true;
    }
    // (A piece that does not touch the body stays a piece of its own: warned.)
    if ((all ^ body).IsEmpty()) warnings.push_back("It does not reach the body: it stays a piece of its own. Move it onto the body.");
    out = body + all;
    const double r = params.value("fillet", 0.0);
    if (r > 0) {
      const Manifold f = filletAt(body, all, r);
      if (!f.IsEmpty()) out = out + f, rounded = true;
    }
  } else {
    const nlohmann::json pocket = params.value("pocket", nlohmann::json());
    if (pocket.is_object()) {
      // Only so deep under the surface along dir, with a layer of wall behind.
      const V3 dir{pocket["dir"][0].get<double>(), pocket["dir"][1].get<double>(), pocket["dir"][2].get<double>()};
      const double depth = pocket.value("depth", 0.5), minWall = pocket.value("minWall", 0.5);
      const DirFrame f = dirFrame(dir);
      const Manifold P = pieces.Transform(f.toLocal());
      const CrossSection foot = P.Project();
      const Mesh bm = meshOf(body.Transform(f.toLocal()));
      const RayCaster cast(bm.pos, bm.idx);
      const manifold::Box pb = P.BoundingBox();
      const double zFrom = pb.min.z - 50;
      // The surface along dir over the footprint (where nothing is hit, the shape's own top).
      const auto surf = [&](double x, double y) {
        const double t = cast.first({x, y, zFrom}, {0, 0, 1});
        return std::isfinite(t) ? zFrom + t : pb.min.z;
      };
      const double g = std::clamp(std::max(pb.max.x - pb.min.x, pb.max.y - pb.min.y) / 60, 0.1, 0.5);
      const auto plug = [&](const CrossSection& cs, double from, double to) {
        Manifold m = Manifold::Extrude(cs.ToPolygons(), 1.0).RefineToLength(g);
        m = m.Warp([&](vec3& p) { const double s = surf(p.x, p.y); p.z = s + from + p.z * (to - from); });
        return m.Transform(f.toWorld());
      };
      const Manifold cutter = pieces ^ plug(foot.Offset(0.5, CrossSection::JoinType::Round), -50, depth);
      const Manifold backing = plug(foot.Offset(minWall, CrossSection::JoinType::Round), depth * 0.5, depth + minWall);
      out = (body + backing) - cutter;
    } else out = body - pieces;
  }
  if (out.IsEmpty()) throw StepError("This would take away all of the body.");
  const int crumbs = dropCrumbs(out, body);
  return {meshOf(out), {{"how", "solid"}, {"pieces", (int)list.size()}, {"filled", filled}, {"rounded", rounded}, {"volume", out.Volume() - v0}, {"crumbs", crumbs}, {"pieceVolume", pieces.Volume()}, {"warnings", warnings}}};
}

}  // namespace anvil

// ------------------------------------------------------------ Raise or sink, a real step (Anvil 2.0)
//
// With no soft edge, the area raised (or sunk) as an exact solid: every point
// whose nearest point on the body lies in the area, from the surface out to
// `by` (or in to it), so the step's sides stand square to the surface and the
// top follows the panel's curve, an even distance from it. Joined to the body,
// or cut from it.
namespace anvil {

StepOut applyRaiseExact(const Mesh& mesh, const nlohmann::json& params, const Tape& tape) {
  const auto back = [&](const char* why) { return StepOut{mesh, {{"fallback", true}, {"why", why}}}; };
  if (!tape.empty()) return back("masking tape");
  if (params.value("soft", 0.0) > 0) return back("a soft edge");
  if (!params.contains("area") || !params["area"].is_array()) return back("no area");
  Manifold body = solidOf(mesh.pos, mesh.idx);
  if (body.IsEmpty()) return back("the body is not one closed solid");
  const double by = params.value("by", 0.0), a = std::fabs(by);
  if (!(a > 0)) throw StepError("Enter how far the area goes out or in.");
  // The area as a patch: its corners welded, each with the area's facing there.
  std::vector<double> P;
  std::vector<uint32_t> T;
  {
    std::map<std::array<long long, 3>, uint32_t> at;
    const auto& v = params["area"];
    for (size_t i = 0; i + 2 < v.size(); i += 3) {
      const std::array<long long, 3> key{std::llround(v[i].get<double>() * 1e5), std::llround(v[i + 1].get<double>() * 1e5), std::llround(v[i + 2].get<double>() * 1e5)};
      auto [it, fresh] = at.try_emplace(key, (uint32_t)(P.size() / 3));
      if (fresh) P.insert(P.end(), {v[i].get<double>(), v[i + 1].get<double>(), v[i + 2].get<double>()});
      T.push_back(it->second);
    }
  }
  if (T.size() < 3) throw StepError("Select an area first.");
  const size_t V = P.size() / 3, F = T.size() / 3;
  std::vector<V3> N(V, V3{0, 0, 0});
  for (size_t f = 0; f < F; ++f) {
    const uint32_t i = T[f * 3], j = T[f * 3 + 1], k = T[f * 3 + 2];
    const V3 n = cross({P[j * 3] - P[i * 3], P[j * 3 + 1] - P[i * 3 + 1], P[j * 3 + 2] - P[i * 3 + 2]}, {P[k * 3] - P[i * 3], P[k * 3 + 1] - P[i * 3 + 1], P[k * 3 + 2] - P[i * 3 + 2]});
    for (uint32_t q : {i, j, k})
      for (int d = 0; d < 3; ++d) N[q][d] += n[d];
  }
  for (V3& n : N) n = unit(n);
  // Its border: edges used once.
  std::map<std::pair<uint32_t, uint32_t>, int> use;
  for (size_t f = 0; f < F; ++f)
    for (int e = 0; e < 3; ++e) {
      const uint32_t i = T[f * 3 + e], j = T[f * 3 + (e + 1) % 3];
      use[{std::min(i, j), std::max(i, j)}]++;
    }
  // The solid: the patch pushed out along each corner's facing to `hi`, and in to `lo`, its sides along the border.
  const double hi = by > 0 ? a : 0.2, lo = by > 0 ? -0.2 : -a;
  MeshGL64 gl;
  gl.numProp = 3;
  for (size_t q = 0; q < V; ++q)
    for (double o : {hi, lo})
      for (int d = 0; d < 3; ++d) gl.vertProperties.push_back(P[q * 3 + d] + N[q][d] * o);
  const auto top = [](uint32_t q) { return q * 2; };
  const auto bot = [](uint32_t q) { return q * 2 + 1; };
  for (size_t f = 0; f < F; ++f) {
    const uint32_t i = T[f * 3], j = T[f * 3 + 1], k = T[f * 3 + 2];
    gl.triVerts.insert(gl.triVerts.end(), {top(i), top(j), top(k), bot(i), bot(k), bot(j)});
    for (int e = 0; e < 3; ++e) {
      const uint32_t u = T[f * 3 + e], w = T[f * 3 + (e + 1) % 3];
      if (use[{std::min(u, w), std::max(u, w)}] != 1) continue;
      gl.triVerts.insert(gl.triVerts.end(), {top(w), top(u), bot(u), top(w), bot(u), bot(w)});
    }
  }
  Manifold step(gl);
  if (step.Status() != Manifold::Error::NoError || step.IsEmpty()) throw StepError("The area could not be raised as one piece: select a simpler area (one panel, no holes through it touching).");
  if (step.Volume() < 0) {
    for (size_t t = 0; t < gl.triVerts.size(); t += 3) std::swap(gl.triVerts[t + 1], gl.triVerts[t + 2]);
    step = Manifold(gl);
  }
  Manifold out = by > 0 ? body + step : body - step;
  const int crumbs = dropCrumbs(out, body);
  return {meshOf(out), {{"how", "exact"}, {"moved", (int)V}, {"blended", 0}, {"volume", out.Volume() - body.Volume()}, {"crumbs", crumbs}}};
}


// The interior (Anvil 2.0), in a closed hollow body: the tray is the inside of
// the walls at its height (the body's section there, the hollow inside its
// wall), from x0 to x1, less the gap (clip-in) or into the walls (joined); an
// optional tub rises round it; the driver and wheel (made by the page) stand on
// it. Joined, all of it becomes one solid with the body; clip-in, ledges are
// joined to the walls under the tray's edge and the tray is set down beside
// the car to print on its own.
StepOut applyInteriorExact(const Mesh& mesh, const nlohmann::json& params, const Tape&) {
  Manifold body = solidOf(mesh.pos, mesh.idx);
  if (body.IsEmpty()) return {mesh, {{"fallback", true}, {"why", "the body is not one closed solid"}}};
  const double x0 = params.value("x0", 0.0), x1 = params.value("x1", 0.0), z = params.value("z", 0.0);
  const double thick = std::max(0.2, params.value("thick", 1.0)), gap = params.value("gap", 0.3), tub = params.value("tub", 0.0), tubWall = std::max(0.4, params.value("tubWall", 0.8));
  const bool joined = params.value("mount", std::string("ledges")) == "joined";
  if (!(x1 > x0)) throw StepError("The tray needs a start in front of its end.");
  nlohmann::json warnings = nlohmann::json::array();
  // The inside between the walls at the tray's height: the outline the page found
  // (from the middle of the car out to each side wall, all along the tray, so a
  // seam in the wall does not let it out), already the gap in from the walls.
  const manifold::Box bb = body.BoundingBox();
  if (!params.contains("outline")) return {mesh, {{"fallback", true}, {"why", "no outline"}}};
  manifold::SimplePolygon ring;
  for (const auto& q : params["outline"]) ring.push_back({q[0].get<double>(), q[1].get<double>()});
  CrossSection inside = CrossSection::NonZero(ring);
  if (inside.Area() <= 0) throw StepError("No inside between the walls at that height to fit a tray: move the tray up or down.");
  const CrossSection trayShape = inside;  // (the outline has the gap in it, or reaches into the walls when joined)
  if (trayShape.Area() <= 0) throw StepError("The tray comes out too narrow with that gap.");
  Manifold tray = Manifold::Extrude(trayShape.ToPolygons(), thick).Translate({0, 0, z});
  // The tub: walls round the tray, up from it, kept inside the body's walls.
  if (tub > 0) {
    const CrossSection ringShape = trayShape - trayShape.Offset(-tubWall, CrossSection::JoinType::Round);
    Manifold walls = Manifold::Extrude(ringShape.ToPolygons(), tub).Translate({0, 0, z + thick});
    if (!joined) {
      const double v = walls.Volume();
      walls = walls - body;
      if (walls.Volume() < v - 1e-3) warnings.push_back("The tub's sides touch the body's walls: lower the tub or widen the gap");
    }
    tray = tray + walls;
  }
  if (params.contains("figure") && params["figure"].is_object()) {
    std::vector<float> fp;
    for (const auto& v : params["figure"]["p"]) fp.push_back(v.get<float>());
    std::vector<uint32_t> fi;
    for (const auto& v : params["figure"]["i"]) fi.push_back(v.get<uint32_t>());
    // The pieces one by one (a figure is several closed parts).
    MeshGL64 gl;
    gl.numProp = 3;
    gl.vertProperties.assign(fp.begin(), fp.end());
    gl.triVerts.assign(fi.begin(), fi.end());
    gl = gl.Merge();  // (it hands back the joined mesh)
    Manifold fig(gl);
    // (each part on its own, then joined: helmet, torso, shoulders and wheel overlap)
    if (fig.Status() == Manifold::Error::NoError && !fig.IsEmpty()) {
      std::vector<Manifold> parts = fig.Decompose();
      parts.push_back(tray);
      tray = Manifold::BatchBoolean(parts, manifold::OpType::Add);
    }
    else warnings.push_back("The driver could not be joined to the tray exactly");
  }
  Manifold out = body;
  int ledges = 0;
  if (joined) out = out + tray;
  else {
    // Ledges: two a side, a fifth in from each end, just under the tray's edge.
    const RayCaster rays(mesh.pos, mesh.idx);
    for (double f : {0.2, 0.8}) {
      const double x = x0 + (x1 - x0) * f;
      for (int side : {1, -1}) {
        const double w = rays.first({x, 0, z - 0.6}, {0, double(side), 0});
        if (!std::isfinite(w)) {
          warnings.push_back("No wall for a ledge there");
          continue;
        }
        const double yIn = side * (w - gap - 1.5), yOut = side * (w + 0.5);
        const double ylo = std::min(yIn, yOut), yhi = std::max(yIn, yOut);
        out = out + Manifold::Cube({4, yhi - ylo, 1.2}).Translate({x - 2, ylo, z - 1.2});
        ++ledges;
      }
    }
    // The tray beside the car, past its right side, on the same ground.
    const manifold::Box tb = tray.BoundingBox();
    tray = tray.Translate({0, bb.max.y + 8 - tb.min.y, bb.min.z - tb.min.z});
    out = out + tray;
  }
  const int crumbs = dropCrumbs(out, body);
  // The helmet against the roof, measured.
  if (params.contains("helmetTop")) {
    const auto& ht = params["helmetTop"];
    const RayCaster rays(mesh.pos, mesh.idx);
    const double up = rays.first({ht[0].get<double>(), ht[1].get<double>(), ht[2].get<double>() - 0.01}, {0, 0, 1});
    if (std::isfinite(up) && up < 0.3) warnings.push_back("The helmet touches the roof: make it smaller or lower the tray");
  }
  return {meshOf(out), {{"warnings", warnings}, {"ledges", ledges}, {"joined", joined}, {"tray", trayShape.Area()}, {"crumbs", crumbs}, {"how", "exact"}}};
}

}  // namespace anvil
