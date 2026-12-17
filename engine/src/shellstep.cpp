// The Shell Hollow as an engine step (Anvil 2.0): src/geometry/shellhollow/index.ts
// (applyShellHollow) on the engine's ports of its stages: the outside, the parts, the
// arches over the chassis's tyres, the wall; then the body kept as one printable piece and
// every other piece listed. Another Hollow (Stepped, Clay, Classic) falls back to the page.

#include <algorithm>
#include <cmath>
#include <string>
#include <unordered_map>
#include <unordered_set>
#include <vector>

#include <manifold/manifold.h>

#include "shellarches.h"
#include "shelloutside.h"
#include "shellparts.h"
#include "shellwall.h"
#include "steps.h"

namespace anvil {

using manifold::Manifold;
using manifold::MeshGL;

namespace {
// The grid cell for a wall: a quarter of it, made coarser where the car is too big for the grid (index.ts shellCell).
double shellCell(const Mesh& mesh, double wall) {
  double lo[3] = {INFINITY, INFINITY, INFINITY}, hi[3] = {-INFINITY, -INFINITY, -INFINITY};
  for (size_t i = 0; i < mesh.pos.size(); i += 3)
    for (int k = 0; k < 3; ++k) lo[k] = std::min(lo[k], double(mesh.pos[i + k])), hi[k] = std::max(hi[k], double(mesh.pos[i + k]));
  const double s[3] = {hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]};
  double h = wall / 4;
  for (int k = 0; k < 6; ++k) h = std::max(wall / 4, std::cbrt(((s[0] + 8 * h) * (s[1] + 8 * h) * (s[2] + 8 * h)) / 14e6));
  return h;
}
inline double r1(double x) { return std::round(x * 10) / 10; }
}  // namespace

StepOut applyShellNative(const Mesh& mesh, const nlohmann::json& params, const Tape&) {
  if (params.value("method", std::string()) != "shell") {
    StepOut o;
    o.mesh = mesh;
    o.info = {{"fallback", true}, {"why", "another Hollow"}};
    return o;
  }
  const double wall = params.value("wall", 1.0);
  const bool hasChassis = params.contains("chassis") && params["chassis"].is_object();
  ShellChassisIn chassis;
  if (hasChassis) {
    const auto& c = params["chassis"];
    chassis.frontX = c.value("frontX", 0.0), chassis.wheelbase = c.value("wheelbase", 0.0);
    for (auto [key, t] : {std::pair<const char*, ShellTyresIn*>{"front", &chassis.front}, {"rear", &chassis.rear}})
      if (c.contains(key)) t->diameter = c[key].value("diameter", 0.0), t->width = c[key].value("width", 0.0), t->inOut = c[key].value("inOut", 0.0);
  }
  const auto& I = mesh.idx;
  const size_t F = I.size() / 3;
  // 1. the outside
  const ShellOutside s1 = shellOutside(mesh);
  // 2. the parts
  const ShellParts s2 = shellParts(mesh, s1.kind, &s1.table.pos, &s1.table.idx);
  std::vector<uint8_t> keep2(F, 0);
  for (size_t f = 0; f < F; ++f) {
    const int p = s2.partOf[f];
    if (s1.kind[f] && p >= 0 && (s2.what[size_t(p)] == PartKind::Body || s2.what[size_t(p)] == PartKind::Joined || s2.what[size_t(p)] == PartKind::Loose)) keep2[f] = 1;
  }
  int bodyPart = -1;
  for (size_t p = 0; p < s2.what.size(); ++p)
    if (s2.what[p] == PartKind::Body) {
      bodyPart = int(p);
      break;
    }
  // 3. the arches (only with a chassis)
  ShellArches A;
  std::vector<uint8_t> keep3 = keep2;
  if (hasChassis) {
    A = archesOf(mesh, keep2, chassis);
    const auto drop = throughArches(mesh, keep2, s1.side, A, s1.table.pos, s1.table.idx, s2.partOf, bodyPart);
    for (size_t f = 0; f < F; ++f) keep3[f] = keep2[f] && !drop[f] ? 1 : 0;
  }
  // a hidden face counts as the body's only if it is joined (by shared edges) to the body or a joined part
  std::vector<uint8_t> hiddenOk(F, 0);
  {
    std::vector<uint32_t> id(mesh.vertexCount());
    {
      std::unordered_map<std::string, uint32_t> vid;
      for (size_t v = 0; v < id.size(); ++v) {
        const std::string k(reinterpret_cast<const char*>(&mesh.pos[v * 3]), 12);
        auto it = vid.find(k);
        if (it == vid.end()) it = vid.emplace(k, uint32_t(vid.size())).first;
        id[v] = it->second;
      }
    }
    std::vector<uint32_t> par(F);
    for (size_t f = 0; f < F; ++f) par[f] = uint32_t(f);
    const auto find = [&](uint32_t x) {
      while (par[x] != x) x = par[x] = par[par[x]];
      return x;
    };
    std::unordered_map<uint64_t, uint32_t> eOwner;
    for (size_t f = 0; f < F; ++f)
      for (int k = 0; k < 3; ++k) {
        const uint32_t a = id[I[f * 3 + k]], b = id[I[f * 3 + (k + 1) % 3]];
        const uint64_t e = a < b ? (uint64_t(a) << 32) | b : (uint64_t(b) << 32) | a;
        const auto it = eOwner.find(e);
        if (it != eOwner.end()) {
          const uint32_t x = find(it->second), y = find(uint32_t(f));
          if (x != y) par[x] = y;
        } else eOwner.emplace(e, uint32_t(f));
      }
    std::unordered_set<uint32_t> good;
    for (size_t f = 0; f < F; ++f) {
      const int p = s2.partOf[f];
      if (keep3[f] && p >= 0 && (s2.what[size_t(p)] == PartKind::Body || s2.what[size_t(p)] == PartKind::Joined)) good.insert(find(uint32_t(f)));
    }
    for (size_t f = 0; f < F; ++f) hiddenOk[f] = good.count(find(uint32_t(f))) ? 1 : 0;
  }
  // 4. the arch blocks and the wall
  const std::vector<Manifold> blocks = hasChassis ? archBlocks(mesh, keep3, s1.side, A, wall) : std::vector<Manifold>{};
  ShellWallOptions opt;
  opt.wall = wall;
  opt.h = shellCell(mesh, wall);
  opt.layer = std::max(0.2, opt.h + 0.05);
  opt.thinT = 2.2 * wall;
  opt.allowed.resize(F);
  for (size_t f = 0; f < F; ++f) opt.allowed[f] = keep3[f] || (!s1.side[f] && hiddenOk[f]) ? 1 : 0;
  const Manifold solid = shellWall(mesh, keep3, s1.side, opt, blocks);
  // one printable piece: the body (the biggest); every other piece goes, listed when more than a sliver
  auto pieces = solid.Decompose();
  std::sort(pieces.begin(), pieces.end(), [](const Manifold& a, const Manifold& b) { return a.Volume() > b.Volume(); });
  nlohmann::json loose = nlohmann::json::array();
  const double big = pieces.empty() ? 0 : pieces[0].Volume();
  for (size_t i = 1; i < pieces.size(); ++i) {
    const double v = pieces[i].Volume();
    if (!(v > big * 1e-4)) continue;
    const auto bb = pieces[i].BoundingBox();
    loose.push_back({{"volume", std::round(v * 100) / 100}, {"from", {r1(bb.min.x), r1(bb.min.y), r1(bb.min.z)}}, {"to", {r1(bb.max.x), r1(bb.max.y), r1(bb.max.z)}}});
  }
  StepOut o;
  if (!pieces.empty()) {
    const MeshGL out = pieces[0].GetMeshGL();
    o.mesh.pos.resize(out.NumVert() * 3);
    for (size_t v = 0; v < out.NumVert(); ++v)
      for (int k = 0; k < 3; ++k) o.mesh.pos[v * 3 + k] = out.vertProperties[v * out.numProp + k];
    o.mesh.idx.assign(out.triVerts.begin(), out.triVerts.end());
  }
  nlohmann::json arches = nlohmann::json::array();
  for (const auto& sd : A.sides) {
    for (const auto& ar : sd.arches) arches.push_back({{"side", sd.s}, {"x0", ar.x0}, {"x1", ar.x1}});
    for (const auto& ar : sd.open)
      if (!ar.closed) arches.push_back({{"side", sd.s}, {"x0", ar.axle - ar.r}, {"x1", ar.axle + ar.r}, {"open", true}});
  }
  size_t outer = 0;
  for (size_t f = 0; f < F; ++f) outer += keep3[f] ? 1 : 0;
  o.info = {{"method", "shell"}, {"outer", outer}, {"triangles", F}, {"arches", arches}, {"chassis", hasChassis}, {"loose", loose}, {"sections", 1}, {"cell", opt.h}, {"native", true}};
  return o;
}

}  // namespace anvil
