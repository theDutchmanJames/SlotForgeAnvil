// The Shell Hollow as an engine step (Anvil 2.0): src/geometry/shellhollow/index.ts
// (applyShellHollow) on the engine's ports of its stages: the outside, the parts, the
// arches over the chassis's tyres, the wall; then the body kept as one printable piece and
// every other piece listed. Another Hollow (Stepped, Clay, Classic) falls back to the page.

#include <algorithm>
#include <array>
#include <chrono>
#include <cstdio>
#include <cmath>
#include <string>
#include <unordered_map>
#include <unordered_set>
#include <vector>

#include <manifold/manifold.h>

#include "masterhollow.h"
#include "shellarches.h"
#include "shelloutside.h"
#include "shellparts.h"
#include "shellwall.h"
#include "steps.h"
#include "stoplong.h"

#ifdef _WIN32
#define NOMINMAX
#include <windows.h>
#include <psapi.h>
#endif

namespace anvil {

using manifold::Manifold;
namespace {
#ifdef _WIN32
double memNowMB() {
  PROCESS_MEMORY_COUNTERS c{};
  GetProcessMemoryInfo(GetCurrentProcess(), &c, sizeof(c));
  return double(c.WorkingSetSize) / 1048576.0;
}
double memPeakMB() {
  PROCESS_MEMORY_COUNTERS c{};
  GetProcessMemoryInfo(GetCurrentProcess(), &c, sizeof(c));
  return double(c.PeakWorkingSetSize) / 1048576.0;
}
#else
double memNowMB() { return 0; }
double memPeakMB() { return 0; }
#endif
}  // namespace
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

StepOut applyFieldHollow(const Mesh& mesh, const nlohmann::json& params);
StepOut applyScanHollow(const Mesh& mesh, const nlohmann::json& params);
StepOut applySteppedWrap(const Mesh& mesh, const nlohmann::json& params, const Tape& tape);
StepOut applyClayNative(const Mesh& mesh, const nlohmann::json& params, const Tape& tape);
StepOut applyClassicJoin(const Mesh& mesh);
StepOut applyClassicOffset(const Mesh& mesh, const nlohmann::json& params);
StepOut keepUnderTape(const Mesh& original, StepOut out, const Tape& tape);
double wallAtPoint(const nlohmann::json& params, double T, double zmin, double zmax, const std::array<double, 3>& p);

// The Classic Hollow in the engine (Anvil 2.0): the Wrap Hollow's wall, with the outside
// taken from the model's own skin as Classic always took it (every face, as wound; a
// model already hollow keeps its outer skin) instead of found by wrapping. Every hole in
// the mesh is an opening, and so is the underside (as Wrap opens it). Clean out first: the outside is
// found by wrapping, and what is not it goes (the Wrap Hollow's own way).
StepOut applyClassicNative(const Mesh& mesh, const nlohmann::json& params) {
  const bool clean = params.value("clean", false);
  // a closed model: kept as it is, the hollow an exact offset inside it
  if (!clean && params.value("classicWay", std::string("offset")) == "offset") {
    StepOut o = applyClassicOffset(mesh, params);
    if (!o.mesh.pos.empty()) return o;
  }
  nlohmann::json p2 = params;
  p2["method"] = "field";
  p2["outsideFrom"] = clean ? "wrap" : "skin";
  // Classic's settings in the Wrap wall's own terms: detail a grid size, Inside › Smoothed
  // (1, 2) a rounding of half a wall or a whole one
  p2.erase("detail");
  {
    const double T = std::max(0.2, params.value("wall", 1.0));
    const std::string d = params.contains("detail") && params["detail"].is_string() ? params["detail"].get<std::string>() : "normal";
    if (d == "fine") p2["detail"] = T / 16;
    else if (d == "fast") p2["detail"] = T / 5;
  }
  p2.erase("smooth");
  if (params.contains("smooth") && params["smooth"].is_number()) p2["smooth"] = 0.5 * params["smooth"].get<double>();
  StepOut o = applyFieldHollow(mesh, p2);
  o.info["method"] = "classic";
  o.info["builtOn"] = "wrap";
  return o;
}

StepOut applyShellNative(const Mesh& mesh, const nlohmann::json& params, const Tape& tape) {
  const Stoppable yes;  // (every Hollow)
  // (Stepped cuts round taped spots; the wall under them is put back here too)
  if (params.value("method", std::string()) == "stepped") return keepUnderTape(mesh, applySteppedWrap(mesh, params, tape), tape);
  if (params.value("method", std::string()) == "clay") return applyClayNative(mesh, params, tape);
  if (params.value("method", std::string()) == "classicjoin") return applyClassicJoin(mesh);
  if (params.value("method", std::string()) == "field") return keepUnderTape(mesh, applyFieldHollow(mesh, params), tape);
  if (params.value("method", std::string()) == "scan") return keepUnderTape(mesh, applyScanHollow(mesh, params), tape);
  if (params.value("method", std::string()) == "master") return keepUnderTape(mesh, applyMasterHollow(mesh, params), tape);
  if (params.value("method", std::string("classic")) == "classic") return keepUnderTape(mesh, applyClassicNative(mesh, params), tape);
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
  const auto t0 = std::chrono::steady_clock::now();
  const auto say = [&](const char* what) { stopPoint(), std::fprintf(stderr, "[shell] %.1f s %s (%.0f MB, peak %.0f MB)\n", std::chrono::duration<double>(std::chrono::steady_clock::now() - t0).count(), what, memNowMB(), memPeakMB()); };
  const auto& I = mesh.idx;
  const size_t F = I.size() / 3;
  // 1. the outside
  const ShellOutside s1 = shellOutside(mesh);
  say("outside");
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
  say("parts");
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
  say("arches");
  // 4. the arch blocks and the wall
  const std::vector<Manifold> blocks = hasChassis ? archBlocks(mesh, keep3, s1.side, A, wall) : std::vector<Manifold>{};
  ShellWallOptions opt;
  opt.wall = wall;
  // Lighten the top and painted strokes (Paint thickness, Clearance's "thin the wall
  // here"): the wall read at the skin, the grid sized for the thickest
  {
    double zlo = INFINITY, zhi = -INFINITY;
    for (size_t v = 0; v < mesh.vertexCount(); ++v) zlo = std::min(zlo, double(mesh.pos[v * 3 + 2])), zhi = std::max(zhi, double(mesh.pos[v * 3 + 2]));
    const bool varies = (params.contains("top") && params["top"].is_number()) || (params.contains("strokes") && params["strokes"].is_array() && !params["strokes"].empty());
    if (varies) {
      double most = wall;
      if (params.contains("top") && params["top"].is_number()) most = std::max(most, params["top"].get<double>());
      if (params.contains("strokes") && params["strokes"].is_array())
        for (const auto& st : params["strokes"]) most = std::max(most, st.value("wall", wall));
      opt.wall = most;
      const nlohmann::json pcopy = params;
      opt.wallAt = [pcopy, wall, zlo, zhi, most](const std::array<double, 3>& p) { return std::min(most, wallAtPoint(pcopy, wall, zlo, zhi, p)); };
    }
  }
  opt.h = shellCell(mesh, wall);
  opt.layer = std::max(0.2, opt.h + 0.05);
  opt.thinT = 2.2 * wall;
  // a dense model (100,000 triangles or more) has its outside laid on the original from the
  // wall's own surface: joining an exact layer under every one of its faces takes minutes
  const std::string outsideHow = params.value("outside", std::string("auto"));
  opt.wrapOutside = outsideHow == "wrap" || (outsideHow == "auto" && F >= 100000);
  opt.missTol = params.value("missTol", opt.missTol);
  opt.tol = params.value("coreTol", opt.tol);
  opt.refineRounds = params.value("refineRounds", opt.refineRounds);
  opt.refineFine = params.value("refineFine", opt.refineFine);
  opt.allowed.resize(F);
  for (size_t f = 0; f < F; ++f) opt.allowed[f] = keep3[f] || (!s1.side[f] && hiddenOk[f]) ? 1 : 0;
  say("arch blocks");
  const Manifold solid = shellWall(mesh, keep3, s1.side, opt, blocks);
  say("wall");
  // one printable piece: the body (the biggest); every other piece goes, listed when more than a sliver
  // one printable piece: the body (the biggest); every other piece goes, listed when more
  // than a sliver. The pieces found from the mesh (corners shared), as index.ts does.
  const MeshGL all = finished(solid).GetMeshGL();
  say("mesh");
  const size_t NV = all.NumVert(), AF = all.NumTri();
  std::vector<uint32_t> par(NV);
  for (size_t v = 0; v < NV; ++v) par[v] = uint32_t(v);
  const auto findV = [&](uint32_t x) {
    while (par[x] != x) x = par[x] = par[par[x]];
    return x;
  };
  for (size_t f = 0; f < AF; ++f)
    for (int k = 1; k < 3; ++k) {
      const uint32_t a = findV(all.triVerts[f * 3]), c = findV(all.triVerts[f * 3 + k]);
      if (a != c) par[a] = c;
    }
  const auto AP = [&](uint32_t v, int k) { return double(all.vertProperties[size_t(v) * all.numProp + k]); };
  std::unordered_map<uint32_t, double> vol;
  for (size_t f = 0; f < AF; ++f) {
    const uint32_t a = all.triVerts[f * 3], b = all.triVerts[f * 3 + 1], c = all.triVerts[f * 3 + 2];
    vol[findV(a)] += (AP(a, 0) * (AP(b, 1) * AP(c, 2) - AP(b, 2) * AP(c, 1)) - AP(a, 1) * (AP(b, 0) * AP(c, 2) - AP(b, 2) * AP(c, 0)) + AP(a, 2) * (AP(b, 0) * AP(c, 1) - AP(b, 1) * AP(c, 0))) / 6;
  }
  uint32_t bodyR = UINT32_MAX;
  double big = -INFINITY;
  for (const auto& [r, v] : vol)
    if (v > big) big = v, bodyR = r;
  std::unordered_map<uint32_t, std::array<double, 6>> boxes;
  for (size_t f = 0; f < AF; ++f) {
    const uint32_t r = findV(all.triVerts[f * 3]);
    if (r == bodyR || !(vol[r] > big * 1e-4)) continue;
    auto it = boxes.find(r);
    if (it == boxes.end()) it = boxes.emplace(r, std::array<double, 6>{INFINITY, INFINITY, INFINITY, -INFINITY, -INFINITY, -INFINITY}).first;
    for (int k = 0; k < 3; ++k)
      for (int c = 0; c < 3; ++c) {
        const double x = AP(all.triVerts[f * 3 + k], c);
        it->second[c] = std::min(it->second[c], x), it->second[c + 3] = std::max(it->second[c + 3], x);
      }
  }
  std::vector<std::pair<double, std::array<double, 6>>> ls;
  for (const auto& [r, bx] : boxes) ls.push_back({vol[r], bx});
  std::sort(ls.begin(), ls.end(), [](const auto& a, const auto& b) { return a.first > b.first; });
  nlohmann::json loose = nlohmann::json::array();
  for (const auto& [v, bx] : ls) loose.push_back({{"volume", std::round(v * 100) / 100}, {"from", {r1(bx[0]), r1(bx[1]), r1(bx[2])}}, {"to", {r1(bx[3]), r1(bx[4]), r1(bx[5])}}});
  StepOut o;
  {
    std::vector<int64_t> remap(NV, -1);
    for (size_t f = 0; f < AF; ++f) {
      if (findV(all.triVerts[f * 3]) != bodyR) continue;
      for (int k = 0; k < 3; ++k) {
        const uint32_t v = all.triVerts[f * 3 + k];
        if (remap[v] < 0) {
          remap[v] = int64_t(o.mesh.pos.size() / 3);
          for (int c = 0; c < 3; ++c) o.mesh.pos.push_back(float(AP(v, c)));
        }
        o.mesh.idx.push_back(uint32_t(remap[v]));
      }
    }
  }
  say("pieces");
  nlohmann::json arches = nlohmann::json::array();
  for (const auto& sd : A.sides) {
    for (const auto& ar : sd.arches) arches.push_back({{"side", sd.s}, {"x0", ar.x0}, {"x1", ar.x1}});
    for (const auto& ar : sd.open)
      if (!ar.closed) arches.push_back({{"side", sd.s}, {"x0", ar.axle - ar.r}, {"x1", ar.axle + ar.r}, {"open", true}});
  }
  size_t outer = 0;
  for (size_t f = 0; f < F; ++f) outer += keep3[f] ? 1 : 0;
  o.info = {{"method", "shell"}, {"outer", outer}, {"triangles", F}, {"arches", arches}, {"chassis", hasChassis}, {"loose", loose}, {"sections", 1}, {"cell", opt.h}, {"native", true}, {"outsideLaid", opt.wrapOutside}};
  return keepUnderTape(mesh, std::move(o), tape);
}

}  // namespace anvil
