// Rebuild (Anvil 2.0): any broken model (holes, cracks, doubled and
// overlapping parts) made again as one clean, closed body that looks like the
// original. Anvil 1 voted inside or outside with six rays on a fixed grid; this
// asks the winding number (holes barely sway it), works in a sparse distance
// field (OpenVDB: no grid cap), can close gaps on purpose, and puts the new
// corners back on the original surface so edges and detail stay.
//
// params (all but cell optional):
//   cell      grid size in mm (the detail)
//   gap       close gaps and slots narrower than this, mm (0: off)
//   snap      put the corners back on the original surface (default true)
//   smooth    0-3: smoothing for grainy scans (default 0)
//   triangles 'fewer' | 'normal' | 'more' (default 'normal')
//   drop      drop loose bits smaller across than this, mm (default 1% of the body)
//   thin      keep every part at least this thick, mm (default one grid cell; 0: off).
//             A sheet thinner than the grid has no grid point inside it and would
//             vanish; this holds it, and the snap keeps the outside where it was.
#include <algorithm>
#include <cmath>
#include <mutex>

#include <openvdb/openvdb.h>
#include <openvdb/tools/LevelSetFilter.h>
#include <openvdb/tools/LevelSetRebuild.h>
#include <openvdb/tools/MeshToVolume.h>
#include <openvdb/tools/SignedFloodFill.h>
#include <openvdb/tools/VolumeToMesh.h>
#include <openvdb/tree/LeafManager.h>

#include "bvh.h"
#include "mesh.h"
#include "steps.h"
#include "stopjob.h"
#include "winding.h"

namespace anvil {

namespace {

double numParam(const nlohmann::json& p, const char* k, double dflt) {
  if (!p.is_object() || !p.contains(k) || p[k].is_null()) return dflt;
  return p[k].is_number() ? p[k].get<double>() : NAN;
}

void ensureOpenVDB() {
  static std::once_flag once;
  std::call_once(once, [] { openvdb::initialize(); });
}

// Triangles from the distance field's quads and triangles, each quad split
// along its shorter diagonal.
Mesh meshOf(const std::vector<openvdb::Vec3s>& pts, const std::vector<openvdb::Vec3I>& tris, const std::vector<openvdb::Vec4I>& quads) {
  Mesh m;
  m.pos.reserve(pts.size() * 3);
  for (const auto& p : pts) m.pos.insert(m.pos.end(), {p.x(), p.y(), p.z()});
  const auto d2 = [&](uint32_t a, uint32_t b) { return (pts[a] - pts[b]).lengthSqr(); };
  for (const auto& q : quads) {
    if (d2(q[0], q[2]) <= d2(q[1], q[3])) m.idx.insert(m.idx.end(), {q[0], q[1], q[2], q[0], q[2], q[3]});
    else m.idx.insert(m.idx.end(), {q[0], q[1], q[3], q[1], q[2], q[3]});
  }
  for (const auto& t : tris) m.idx.insert(m.idx.end(), {t[0], t[1], t[2]});
  return m;
}

double signedVolumeOf(const Mesh& m) {
  double v = 0;
  for (size_t f = 0; f < m.idx.size(); f += 3) {
    const float *a = &m.pos[size_t(m.idx[f]) * 3], *b = &m.pos[size_t(m.idx[f + 1]) * 3], *c = &m.pos[size_t(m.idx[f + 2]) * 3];
    v += (double)a[0] * ((double)b[1] * c[2] - (double)b[2] * c[1]) - (double)a[1] * ((double)b[0] * c[2] - (double)b[2] * c[0]) +
         (double)a[2] * ((double)b[0] * c[1] - (double)b[1] * c[0]);
  }
  return v / 6;
}

std::array<double, 3> normalOf(const Mesh& m, size_t f) {
  const float *a = &m.pos[size_t(m.idx[f * 3]) * 3], *b = &m.pos[size_t(m.idx[f * 3 + 1]) * 3], *c = &m.pos[size_t(m.idx[f * 3 + 2]) * 3];
  const double u[3] = {(double)b[0] - a[0], (double)b[1] - a[1], (double)b[2] - a[2]}, v[3] = {(double)c[0] - a[0], (double)c[1] - a[1], (double)c[2] - a[2]};
  return {u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]};
}

}  // namespace

StepOut applyRebuild(const Mesh& mesh, const nlohmann::json& params, const Tape&) {
  const double cell = numParam(params, "cell", NAN);
  if (!(cell > 0)) throw StepError("Choose a detail level.");
  const Bounds b = boundsOf(mesh.pos);
  const double diag = jsHypot(b.size[0], b.size[1], b.size[2]);
  const double gap = numParam(params, "gap", 0);
  const double smooth = numParam(params, "smooth", 0);
  const double drop = numParam(params, "drop", diag * 0.01);
  const double thin = numParam(params, "thin", cell);
  const bool snap = !params.is_object() || !params.contains("snap") || params["snap"] != false;
  const std::string tri = params.is_object() && params.contains("triangles") && params["triangles"].is_string() ? params["triangles"].get<std::string>() : "normal";
  if (!(gap >= 0) || !(smooth >= 0 && smooth <= 3) || !(drop >= 0) || !(thin >= 0)) throw StepError("This step's settings are damaged.");
  if (cell < diag / 20000) throw StepError("This detail is too fine for this model. Choose a coarser detail.");
  ensureOpenVDB();

  // 1. Distance to the surface, near it, on a sparse grid (no sign yet).
  const auto xform = openvdb::math::Transform::createLinearTransform(cell);
  std::vector<openvdb::Vec3s> pts(mesh.vertexCount());
  for (size_t v = 0; v < pts.size(); ++v) pts[v] = openvdb::Vec3s(mesh.pos[v * 3], mesh.pos[v * 3 + 1], mesh.pos[v * 3 + 2]);
  std::vector<openvdb::Vec3I> tris(mesh.faceCount());
  for (size_t f = 0; f < tris.size(); ++f) tris[f] = openvdb::Vec3I(mesh.idx[f * 3], mesh.idx[f * 3 + 1], mesh.idx[f * 3 + 2]);
  const float band = (float)std::max(3.0, std::max(gap, thin) / cell + 3);
  openvdb::FloatGrid::Ptr grid = openvdb::tools::meshToUnsignedDistanceField<openvdb::FloatGrid>(*xform, pts, tris, {}, band);

  stopPoint();

  // The distance to the surface as it is, for holding thin parts.
  const openvdb::FloatGrid::Ptr unsignedField = thin > 0 ? grid->deepCopy() : nullptr;

  // 2. Inside or outside, by the winding number, on every core.
  const WindingNumber wind(mesh.pos, mesh.idx);
  const float tiny = (float)(cell * 1e-4);
  {
    openvdb::tree::LeafManager<openvdb::FloatTree> leaves(grid->tree());
    const auto sided = [&](openvdb::FloatTree::LeafNodeType& leaf, size_t) {
      for (auto it = leaf.beginValueOn(); it; ++it) {
        const openvdb::Vec3d w = xform->indexToWorld(it.getCoord());
        if (wind.at({w.x(), w.y(), w.z()}) > 0.5) it.setValue(-std::max(*it, tiny));
      }
    };
    leaves.foreach(roundsOf(sided));
    stopPoint();
  }
  openvdb::tools::signedFloodFill(grid->tree());
  grid->setGridClass(openvdb::GRID_LEVEL_SET);
  // A true distance field again: inner surfaces (doubled and overlapping parts) go.
  grid = openvdb::tools::levelSetRebuild(*grid, 0.0f, band);

  stopPoint();

  // Thin parts: everything within half the least thickness of the surface is
  // inside too, so no sheet is thinner than that.
  if (unsignedField) {
    const float r = (float)(thin / 2);
    auto acc = grid->getAccessor();
    for (auto it = unsignedField->cbeginValueOn(); it; ++it) {
      const float t = *it - r;
      const openvdb::Coord c = it.getCoord();
      if (t < acc.getValue(c)) acc.setValue(c, t);
    }
    grid = openvdb::tools::levelSetRebuild(*grid, 0.0f, band);
    stopPoint();
  }

  // 3. Close gaps (grow, then shrink back), and smooth if asked.
  if (gap > 0 || smooth > 0) {
    openvdb::tools::LevelSetFilter<openvdb::FloatGrid> filter(*grid);
    if (gap > 0) {
      filter.offset((float)-gap / 2);
      filter.offset((float)gap / 2);
    }
    for (int i = 0; i < (int)std::round(smooth); ++i) stopPoint(), filter.gaussian(1);
  }

  // 4. The new surface.
  std::vector<openvdb::Vec3s> outPts;
  std::vector<openvdb::Vec3I> outTris;
  std::vector<openvdb::Vec4I> outQuads;
  openvdb::tools::volumeToMesh(*grid, outPts, outTris, outQuads, 0.0, 0.0);
  stopPoint();
  Mesh out = meshOf(outPts, outTris, outQuads);
  if (out.idx.empty()) throw StepError("Nothing to rebuild: this model encloses no space. A single surface needs a wall first (Shell \xE2\x80\xBA Hollow).");
  if (signedVolumeOf(out) < 0)
    for (size_t f = 0; f < out.idx.size(); f += 3) std::swap(out.idx[f + 1], out.idx[f + 2]);

  // 5. The corners back on the original surface where it is close, unless a
  // triangle would turn over or collapse (that corner then stays put).
  int snapped = 0;
  if (snap) {
    const MeshBVH bvh(mesh.pos, mesh.idx);
    const std::vector<float> before = out.pos;
    std::vector<std::array<double, 3>> n0(out.faceCount());
    for (size_t f = 0; f < n0.size(); ++f) n0[f] = normalOf(out, f);
    std::vector<uint8_t> moved(out.vertexCount());
    for (size_t v = 0; v < out.vertexCount(); ++v) {
      if (v % 1024 == 0) stopPoint();
      const auto hit = bvh.closestPointToPoint({out.pos[v * 3], out.pos[v * 3 + 1], out.pos[v * 3 + 2]}, cell);
      if (!hit || hit->distance > cell) continue;
      for (int k = 0; k < 3; ++k) out.pos[v * 3 + k] = (float)hit->point[k];
      moved[v] = 1;
    }
    for (int round = 0; round < 8; ++round) {
      int back = 0;
      for (size_t f = 0; f < n0.size(); ++f) {
        const auto n = normalOf(out, f);
        const double l0 = std::sqrt(n0[f][0] * n0[f][0] + n0[f][1] * n0[f][1] + n0[f][2] * n0[f][2]);
        const double l1 = std::sqrt(n[0] * n[0] + n[1] * n[1] + n[2] * n[2]);
        if (n[0] * n0[f][0] + n[1] * n0[f][1] + n[2] * n0[f][2] > 0 && l1 > l0 * 0.02) continue;
        for (int k = 0; k < 3; ++k) {
          const uint32_t v = out.idx[f * 3 + k];
          if (!moved[v]) continue;
          moved[v] = 0;
          for (int c = 0; c < 3; ++c) out.pos[size_t(v) * 3 + c] = before[size_t(v) * 3 + c];
          back++;
        }
      }
      if (!back) break;
    }
    for (uint8_t m : moved) snapped += m;
  }
  const size_t made = out.faceCount();
  stopPoint();

  // 6. Fewer triangles where the surface is flat (it may move a share of a grid cell).
  if (tri != "more") {
    StepOut thin = applyReduce(out, {{"target", 0.02}, {"tolerance", cell * (tri == "fewer" ? 0.3 : 0.12)}}, {});
    out = std::move(thin.mesh);
  }

  // 7. Loose bits smaller than drop go (never the whole body).
  int dropped = 0;
  {
    const auto twins = pairEdges(out.idx, out.vertexCount(), &out.pos).twins;
    const Parts parts = partsOf(out.faceCount(), twins);
    std::vector<std::array<double, 6>> box(parts.sizes.size(), {INFINITY, INFINITY, INFINITY, -INFINITY, -INFINITY, -INFINITY});
    for (size_t f = 0; f < parts.part.size(); ++f)
      for (int k = 0; k < 3; ++k)
        for (int c = 0; c < 3; ++c) {
          const double x = out.pos[size_t(out.idx[f * 3 + k]) * 3 + c];
          auto& bx = box[parts.part[f]];
          bx[c] = std::min(bx[c], x), bx[c + 3] = std::max(bx[c + 3], x);
        }
    std::vector<uint8_t> keep(parts.sizes.size(), 1);
    for (size_t i = 0; i < box.size(); ++i)
      if (jsHypot(box[i][3] - box[i][0], box[i][4] - box[i][1], box[i][5] - box[i][2]) < drop) keep[i] = 0, dropped++;
    if (dropped && dropped < (int)keep.size()) {
      std::vector<uint32_t> idx;
      for (size_t f = 0; f < parts.part.size(); ++f)
        if (keep[parts.part[f]]) idx.insert(idx.end(), out.idx.begin() + f * 3, out.idx.begin() + f * 3 + 3);
      out = compact(out.pos, idx).mesh;
    } else dropped = 0;
  }
  const size_t triangles = out.faceCount();
  return {std::move(out), {{"cell", cell}, {"made", made}, {"triangles", triangles}, {"specks", dropped}, {"snapped", snapped}, {"gap", gap}}};
}

}  // namespace anvil
