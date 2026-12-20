// The stepped Hollow on the Wrap Hollow's wall (Anvil 2.0): the wall is the Wrap
// Hollow's (the outside found by wrapping the car, the wall built inwards from it,
// its outside laid on the original); then every opening the stepped Hollow found
// (placed by the page with the user's choices, handed over as smooth outlines) is
// pushed through as a square block, as deep as chosen, and cut exactly. A block
// keeps clear of the outside skin seen across its opening (beside a front arch,
// the bonnet seen from above): a wall deep under that skin stays, past the
// opening's mouth. Nothing under masking tape is cut by a block. Loose bits the
// cuts set free go, and are listed. The checks: every opening empty, the outside
// where it was.
#include <algorithm>
#include <array>
#include <chrono>
#include <cmath>
#include <map>
#include <string>
#include <vector>

#include <manifold/cross_section.h>
#include <manifold/manifold.h>
#include <openvdb/openvdb.h>
#include <openvdb/tools/MeshToVolume.h>
#include <openvdb/tools/VolumeToMesh.h>
#include <tbb/parallel_for.h>

#include "bvh.h"
#include "mesh.h"
#include "rays.h"
#include "steps.h"
#include "tape.h"

namespace anvil {

StepOut applyFieldHollow(const Mesh& mesh, const nlohmann::json& params);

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

Manifold solidOfMesh(const Mesh& mesh) {
  MeshGL64 gl;
  gl.numProp = 3;
  gl.vertProperties.assign(mesh.pos.begin(), mesh.pos.end());
  gl.triVerts.assign(mesh.idx.begin(), mesh.idx.end());
  gl.Merge();
  Manifold m(gl);
  if (m.Status() != Manifold::Error::NoError || m.IsEmpty()) return Manifold();
  if (m.Volume() < 0) {
    for (size_t t = 0; t < gl.triVerts.size(); t += 3) std::swap(gl.triVerts[t + 1], gl.triVerts[t + 2]);
    m = Manifold(gl);
  }
  return m;
}
Mesh meshOfSolid(const Manifold& m) {
  const MeshGL64 out = m.GetMeshGL64();
  Mesh r;
  r.pos.resize(out.NumVert() * 3);
  for (size_t v = 0; v < out.NumVert(); ++v)
    for (int k = 0; k < 3; ++k) r.pos[v * 3 + k] = float(out.vertProperties[v * out.numProp + k]);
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
  for (const auto& q : quads) gl.triVerts.insert(gl.triVerts.end(), {uint64_t(q[0]), uint64_t(q[1]), uint64_t(q[2]), uint64_t(q[0]), uint64_t(q[2]), uint64_t(q[3])});
  for (const auto& t : tris) gl.triVerts.insert(gl.triVerts.end(), {uint64_t(t[0]), uint64_t(t[1]), uint64_t(t[2])});
  gl.Merge();
  Manifold m(gl);
  if (m.Status() != Manifold::Error::NoError) return Manifold();
  if (m.Volume() < 0) {
    for (size_t t = 0; t < gl.triVerts.size(); t += 3) std::swap(gl.triVerts[t + 1], gl.triVerts[t + 2]);
    m = Manifold(gl);
  }
  return m;
}

struct Opening {
  std::string kind;
  V3 r, u, d, origin;
  double h = 0.2, from = 0, mouth = 0;
  std::vector<V3> guard;
  struct Part {
    double deep;
    Polygons loops;
  };
  std::vector<Part> parts;
  double x0 = 1e300, x1 = -1e300, y0 = 1e300, y1 = -1e300, deepMost = -1e300;  // the outline's extent in its own picture
  manifold::mat3x4 toWorld(double t0) const {
    manifold::mat3x4 T;
    for (int k = 0; k < 3; ++k) T[0][k] = r[k], T[1][k] = u[k], T[2][k] = d[k], T[3][k] = origin[k] + d[k] * t0;
    return T;
  }
  // Within its outline's box (grown by e) and between where its block starts and its depth.
  bool around(const V3& p, double e) const {
    const V3 q{p[0] - origin[0], p[1] - origin[1], p[2] - origin[2]};
    const double x = dot(q, r), y = dot(q, u), t = dot(q, d);
    return x >= x0 - e && x <= x1 + e && y >= y0 - e && y <= y1 + e && t >= from - e && t <= deepMost + e;
  }
};

// The faces seen first from each of the given directions (rays every `step` across the car).
std::vector<uint8_t> seenFrom(const Mesh& mesh, const RayCaster& rc, const std::vector<V3>& dirs, double step) {
  std::vector<uint8_t> seen(mesh.faceCount(), 0);
  double lo[3] = {1e300, 1e300, 1e300}, hi[3] = {-1e300, -1e300, -1e300};
  for (size_t v = 0; v < mesh.vertexCount(); ++v)
    for (int k = 0; k < 3; ++k) lo[k] = std::min(lo[k], double(mesh.pos[v * 3 + k])), hi[k] = std::max(hi[k], double(mesh.pos[v * 3 + k]));
  for (const V3& d0 : dirs) {
    const V3 d = unit(d0);
    const V3 up = std::fabs(d[2]) > 0.9 ? V3{1, 0, 0} : V3{0, 0, 1};
    const V3 a = unit(cross(d, up)), b = cross(a, d);
    double a0 = 1e300, a1 = -1e300, b0 = 1e300, b1 = -1e300, s0 = 1e300;
    for (int c = 0; c < 8; ++c) {
      const V3 p{c & 1 ? hi[0] : lo[0], c & 2 ? hi[1] : lo[1], c & 4 ? hi[2] : lo[2]};
      a0 = std::min(a0, dot(p, a)), a1 = std::max(a1, dot(p, a)), b0 = std::min(b0, dot(p, b)), b1 = std::max(b1, dot(p, b)), s0 = std::min(s0, dot(p, d));
    }
    const int W = int((a1 - a0) / step) + 2, H = int((b1 - b0) / step) + 2;
    tbb::parallel_for(0, H, [&](int j) {
      for (int i = 0; i < W; ++i) {
        const double x = a0 + (i + 0.5) * step, y = b0 + (j + 0.5) * step;
        const V3 o{a[0] * x + b[0] * y + d[0] * (s0 - 1), a[1] * x + b[1] * y + d[1] * (s0 - 1), a[2] * x + b[2] * y + d[2] * (s0 - 1)};
        const auto hit = rc.firstHit(o, d);
        if (hit.face >= 0) seen[size_t(hit.face)] = 1;
      }
    });
  }
  return seen;
}
}  // namespace

StepOut applySteppedWrap(const Mesh& mesh, const nlohmann::json& params, const Tape& tape) {
  const auto t0 = std::chrono::steady_clock::now();
  const auto secs = [&] { return std::round(std::chrono::duration<double>(std::chrono::steady_clock::now() - t0).count() * 10) / 10; };
  const double T = std::max(0.2, params.value("wall", 1.0));
  // 1. The wall: the Wrap Hollow's.
  nlohmann::json p2 = params;
  p2["method"] = "field";
  p2.erase("openings");
  p2.erase("blocks");
  p2.erase("detail");
  if (params.value("detail", std::string("normal")) == "fine") p2["detail"] = T / 16;
  StepOut w = applyFieldHollow(mesh, p2);
  const double tWall = secs();
  Manifold R = solidOfMesh(w.mesh);
  if (R.IsEmpty()) throw StepError("The wall did not come out as one closed solid, so the openings could not be cut.");
  // 2. The openings, as the page placed them.
  std::vector<Opening> ops;
  for (const auto& j : params["blocks"]) {
    Opening o;
    o.kind = j.value("kind", std::string("front"));
    o.r = v3(j["r"]), o.u = v3(j["u"]), o.d = v3(j["d"]), o.origin = v3(j["origin"]);
    o.h = j.value("h", 0.2), o.from = j.value("from", 0.0), o.mouth = j.value("mouth", 0.0);
    for (const auto& g : j["guard"]) o.guard.push_back(v3(g));
    for (const auto& pj : j["parts"]) {
      Opening::Part part{pj.value("deep", 0.0), {}};
      for (const auto& lj : pj["loops"]) {
        SimplePolygon loop;
        for (const auto& pt : lj) {
          const double x = pt[0].get<double>(), y = pt[1].get<double>();
          loop.push_back(vec2(x, y));
          o.x0 = std::min(o.x0, x), o.x1 = std::max(o.x1, x), o.y0 = std::min(o.y0, y), o.y1 = std::max(o.y1, y);
        }
        if (loop.size() >= 3) part.loops.push_back(std::move(loop));
      }
      o.deepMost = std::max(o.deepMost, part.deep);
      if (!part.loops.empty()) o.parts.push_back(std::move(part));
    }
    if (!o.parts.empty()) ops.push_back(std::move(o));
  }
  // The blocks: each outline (grown by most of a pixel, so it covers every sealed
  // spot) pushed along its view from in front of the car to its depth.
  std::vector<Manifold> blocks(ops.size());
  tbb::parallel_for(size_t(0), ops.size(), [&](size_t i) {
    const Opening& o = ops[i];
    std::vector<Manifold> ps;
    for (const auto& part : o.parts) {
      const CrossSection cs = CrossSection::EvenOdd(part.loops).Offset(o.h * 0.8, CrossSection::JoinType::Round);
      if (cs.IsEmpty()) continue;
      ps.push_back(Manifold::Extrude(cs.ToPolygons(), part.deep - o.from + 0.3).Transform(o.toWorld(o.from)));
    }
    blocks[i] = ps.empty() ? Manifold() : Manifold::BatchBoolean(ps, manifold::OpType::Add);
  });
  // The skin seen across an opening stays, a wall (and a bit) deep, past its mouth.
  const RayCaster rc(mesh.pos, mesh.idx);
  int guardedBlocks = 0;
  {
    std::map<std::string, std::vector<size_t>> groups;
    for (size_t i = 0; i < ops.size(); ++i) {
      if (ops[i].guard.empty() || blocks[i].IsEmpty()) continue;
      std::string key;
      for (const V3& g : ops[i].guard) key += std::to_string(int(std::round(g[0]))) + std::to_string(int(std::round(g[1]))) + std::to_string(int(std::round(g[2]))) + ";";
      groups[key].push_back(i);
    }
    const double vox = std::clamp(T / 8, 0.05, 0.15);
    for (const auto& [key, members] : groups) {
      const std::vector<uint8_t> seen = seenFrom(mesh, rc, ops[members[0]].guard, std::min(0.15, vox));
      std::vector<openvdb::Vec3I> tris;
      for (size_t f = 0; f < mesh.faceCount(); ++f) {
        if (!seen[f]) continue;
        V3 c{0, 0, 0};
        for (int k = 0; k < 3; ++k)
          for (int a = 0; a < 3; ++a) c[a] += mesh.pos[size_t(mesh.idx[f * 3 + k]) * 3 + a] / 3.0;
        bool by = false;
        for (size_t i : members) by = by || ops[i].around(c, T + 1.5);
        if (by) tris.push_back(openvdb::Vec3I(mesh.idx[f * 3], mesh.idx[f * 3 + 1], mesh.idx[f * 3 + 2]));
      }
      if (tris.empty()) continue;
      std::vector<openvdb::Vec3s> pts(mesh.vertexCount());
      for (size_t v = 0; v < pts.size(); ++v) pts[v] = openvdb::Vec3s(mesh.pos[v * 3], mesh.pos[v * 3 + 1], mesh.pos[v * 3 + 2]);
      const auto xf = openvdb::math::Transform::createLinearTransform(vox);
      auto grid = openvdb::tools::meshToUnsignedDistanceField<openvdb::FloatGrid>(*xf, pts, tris, {}, float((T + 0.3) / vox + 3));
      const Manifold G = levelToSolid(*grid, T + 0.3);
      if (G.IsEmpty()) continue;
      for (size_t i : members) {
        const Opening& o = ops[i];
        const Manifold beyond = G.TrimByPlane(vec3(o.d[0], o.d[1], o.d[2]), dot(o.d, o.origin) + o.mouth);
        if (beyond.IsEmpty()) continue;
        blocks[i] = blocks[i] - beyond;
        ++guardedBlocks;
      }
    }
  }
  // Nothing under masking tape is cut by a block.
  if (!tape.empty()) {
    std::vector<Manifold> spots;
    for (const auto& s : tape) spots.push_back(Manifold::Sphere(s.r).Translate(vec3(s.at[0], s.at[1], s.at[2])));
    const Manifold spot = Manifold::BatchBoolean(spots, manifold::OpType::Add);
    for (auto& b : blocks)
      if (!b.IsEmpty()) b = b - spot;
  }
  // 3. One cut.
  std::vector<Manifold> live;
  for (const auto& b : blocks)
    if (!b.IsEmpty()) live.push_back(b);
  Manifold cut = live.empty() ? R : R - Manifold::BatchBoolean(live, manifold::OpType::Add);
  // Pieces the cuts set free go, listed: of each piece the wall had, only its
  // biggest remainder stays (an inside wall the blocks cut loose is no part of the body).
  nlohmann::json loose = nlohmann::json::array(), looseAt = nlohmann::json::array();
  {
    std::vector<Manifold> parts = cut.Decompose();
    if (parts.size() > 1) {
      const std::vector<Manifold> before = R.Decompose();
      std::vector<int> owner(parts.size(), 0);
      if (before.size() > 1)
        for (size_t i = 0; i < parts.size(); ++i) {
          double best = 0;
          for (size_t k = 0; k < before.size(); ++k) {
            const double v = (parts[i] ^ before[k]).Volume();
            if (v > best) best = v, owner[i] = int(k);
          }
        }
      std::vector<int> biggest(before.size(), -1);
      for (size_t i = 0; i < parts.size(); ++i)
        if (biggest[owner[i]] < 0 || parts[i].Volume() > parts[biggest[owner[i]]].Volume()) biggest[owner[i]] = int(i);
      std::vector<Manifold> keep;
      for (size_t i = 0; i < parts.size(); ++i) {
        if (biggest[owner[i]] == int(i)) {
          keep.push_back(parts[i]);
          continue;
        }
        const manifold::Box bb = parts[i].BoundingBox();
        loose.push_back(parts[i].Volume());
        looseAt.push_back({(bb.min.x + bb.max.x) / 2, (bb.min.y + bb.max.y) / 2, (bb.min.z + bb.max.z) / 2});
      }
      cut = Manifold::BatchBoolean(keep, manifold::OpType::Add);
    }
  }
  // 4. The checks: every opening empty; the outside where it was (away from the cuts).
  int blockLeft = 0;
  for (const auto& b : blocks)
    if (!b.IsEmpty() && (cut ^ b).Volume() > 1e-3) ++blockLeft;
  Mesh out = meshOfSolid(cut);
  double skinKept = 1;
  {
    const std::vector<uint8_t> outer = seenFrom(mesh, rc, {V3{0, -1, 0}, V3{0, 1, 0}, V3{1, 0, 0}, V3{-1, 0, 0}, V3{0, 0, -1}}, 0.25);
    const MeshBVH tree(out.pos, out.idx);
    size_t skin = 0, kept = 0;
    const size_t every = std::max<size_t>(1, mesh.faceCount() / 40000);
    for (size_t f = 0; f < mesh.faceCount(); f += every) {
      if (!outer[f]) continue;
      V3 c{0, 0, 0};
      for (int k = 0; k < 3; ++k)
        for (int a = 0; a < 3; ++a) c[a] += mesh.pos[size_t(mesh.idx[f * 3 + k]) * 3 + a] / 3.0;
      bool atCut = false;
      for (const auto& o : ops) atCut = atCut || o.around(c, 3 * o.h);
      if (atCut) continue;
      ++skin;
      const auto hit = tree.closestPointToPoint(c, 1.0);
      if (hit && hit->distance <= 0.01) ++kept;
    }
    if (skin) skinKept = double(kept) / double(skin);
  }
  nlohmann::json kinds = nlohmann::json::object();
  for (const auto& o : ops) kinds[o.kind] = kinds.value(o.kind, 0) + 1;
  kinds["underside"] = 1;
  StepOut o;
  o.mesh = std::move(out);
  o.info = {{"method", "stepped"},
            {"builtOn", "wrap"},
            {"openings", kinds},
            {"leftOut", params.value("leftOut", 0)},
            {"removed", w.info.value("leftOut", 0)},
            {"blockPoints", int(ops.size())},
            {"blockLeft", blockLeft},
            {"skinKept", skinKept},
            {"loose", int(loose.size())},
            {"looseVolumes", loose},
            {"looseAt", looseAt},
            {"guarded", guardedBlocks},
            {"wrap", w.info},
            {"times", {{"wall", tWall}, {"done", secs()}}}};
  return o;
}

}  // namespace anvil
