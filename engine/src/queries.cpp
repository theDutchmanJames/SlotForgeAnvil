// Repair's reports, ported from src/geometry/repair.ts (checkModel,
// listOpenings) with the same results; the symmetry report is Anvil 2.0's
// (symmetry.cpp, bestMirrorPlane).
#include "queries.h"
#include "windowglass.h"

#include <algorithm>
#include <cmath>

#include "bvh.h"
#include "intersect.h"
#include "masteropen.h"
#include "rays.h"
#include "skins.h"
#include "rays.h"
#include "openings.h"
#include "repair.h"
#include "steps.h"

namespace anvil {

namespace {

// Check: what is wrong with the body, and what kind of model it is.
QueryOut checkModel(const Mesh& mesh, const nlohmann::json&) {
  const std::vector<float>& positions = mesh.pos;
  const std::vector<uint32_t>& indices = mesh.idx;
  const size_t vcount = positions.size() / 3;
  const double diag = diagonal(positions);
  const Cleaned cl = cleanFaces(indices);
  const EdgePairs ep = pairEdges(indices, vcount, &positions);
  const Flips fl = consistentFlips(indices, ep.twins);
  int flipped = 0;
  for (uint8_t f : fl.flip) flipped += f;
  std::vector<int32_t> part;
  std::vector<PartInfo> parts = partList(positions, indices, ep.twins, part);
  std::vector<std::vector<uint32_t>> byPart(parts.size());
  for (size_t f = 0; f < part.size(); ++f) byPart[part[f]].push_back((uint32_t)f);
  const RayCaster cast(positions, indices);
  const double eps = diag * 1e-5;
  const size_t total = indices.size() / 3;
  struct Extra {
    bool speck, closed, insideOut;
  };
  std::vector<Extra> extra(parts.size());
  int insideOutParts = 0;
  for (const PartInfo& p : parts) {
    Extra& x = extra[p.id];
    x.speck = jsHypot(p.size[0], p.size[1], p.size[2]) < diag * kSpeck;
    x.closed = p.open == 0;
    x.insideOut = false;
    if (p.triangles > total * 0.002 && !x.speck) x.insideOut = insideOut(positions, indices, byPart[p.id], x.closed, cast, eps);
    if (x.insideOut) insideOutParts++;
  }
  std::stable_sort(parts.begin(), parts.end(), [](const PartInfo& a, const PartInfo& b) { return b.triangles < a.triangles; });

  // Wall: from the outside of the biggest part, how far to the next surface inwards.
  if (parts.empty()) throw StepError("The body is empty.");
  const PartInfo& main = parts[0];
  std::vector<double> walls;
  for (uint32_t f : sampleFaces(byPart[main.id], 400)) {
    const FaceFrame fr = faceFrame(positions, indices, f);
    if (!fr.hasNormal) continue;
    const double sign = extra[main.id].insideOut ? -1 : 1;
    const Vec3& c = fr.centre;
    const Vec3& n = fr.normal;
    const double ahead = cast.first({c[0] + sign * n[0] * eps, c[1] + sign * n[1] * eps, c[2] + sign * n[2] * eps}, {sign * n[0], sign * n[1], sign * n[2]});
    if (!std::isinf(ahead)) continue;
    const double d = cast.first({c[0] - sign * n[0] * eps, c[1] - sign * n[1] * eps, c[2] - sign * n[2] * eps}, {-sign * n[0], -sign * n[1], -sign * n[2]});
    if (!std::isinf(d)) walls.push_back(d + eps);
  }
  std::stable_sort(walls.begin(), walls.end());
  const nlohmann::json wall = walls.empty() ? nlohmann::json(nullptr) : nlohmann::json(walls[walls.size() / 2]);

  const std::vector<double> dpos(positions.begin(), positions.end());
  nlohmann::json loops = nlohmann::json::array();
  int smallHoles = 0;
  int li = 0;
  for (const auto& loop : boundaryLoops(indices, ep.twins)) {
    const double length = loopLength(dpos, loop);
    const bool crack = loopArea(dpos, loop) <= diag * diag * 1e-9;
    loops.push_back({{"id", li++}, {"length", length}, {"edges", loop.size()}, {"crack", crack}});
    if (length < diag * kSmallHole && !crack) smallHoles++;
  }
  int specks = 0, speckTriangles = 0;
  for (const PartInfo& p : parts)
    if (extra[p.id].speck) specks++, speckTriangles += p.triangles;
  const double height = boundsOf(positions).size[2];

  // What kind of model is this?
  std::vector<const PartInfo*> big;
  for (const PartInfo& p : parts)
    if (p.triangles > total * 0.02 && !extra[p.id].speck) big.push_back(&p);
  std::string kind;
  if (big.size() >= 3) kind = "many";
  else if (!wall.is_null() && wall.get<double>() < height * 0.2) kind = "shell";
  else if (extra[main.id].closed) kind = "solid";
  else kind = "skin";
  // Do they overlap, or lie side by side?
  bool overlap = false;
  if (big.size() >= 2) {
    std::vector<int> slot(parts.size(), -1);
    std::vector<std::array<double, 6>> box;
    for (const PartInfo* p : big) slot[p->id] = (int)box.size(), box.push_back({INFINITY, INFINITY, INFINITY, -INFINITY, -INFINITY, -INFINITY});
    for (size_t f = 0; f < part.size(); ++f) {
      if (slot[part[f]] < 0) continue;
      auto& b = box[slot[part[f]]];
      for (int k = 0; k < 3; ++k) {
        const size_t v = size_t(indices[f * 3 + k]) * 3;
        for (int c = 0; c < 3; ++c) {
          const double x = positions[v + c];
          if (x < b[c]) b[c] = x;
          if (x > b[c + 3]) b[c + 3] = x;
        }
      }
    }
    const double gap = diag * 1e-4;
    for (size_t a = 0; a < box.size() && !overlap; ++a)
      for (size_t b = a + 1; b < box.size() && !overlap; ++b) {
        bool all = true;
        for (int c = 0; c < 3; ++c)
          if (!(box[a][c] < box[b][c + 3] - gap && box[b][c] < box[a][c + 3] - gap)) all = false;
        overlap = all;
      }
  }
  int openEdges = 0;
  for (int32_t t : ep.twins) openEdges += t < 0;
  nlohmann::json jparts = nlohmann::json::array();
  for (const PartInfo& p : parts)
    jparts.push_back({{"id", p.id}, {"triangles", p.triangles}, {"size", {p.size[0], p.size[1], p.size[2]}}, {"closed", extra[p.id].closed}, {"speck", extra[p.id].speck}, {"insideOut", extra[p.id].insideOut}});
  QueryOut out;
  out.value = {{"triangles", total}, {"kind", kind}, {"overlap", overlap}, {"wall", wall}, {"collapsed", cl.collapsed}, {"doubled", cl.doubled},
               {"crowded", ep.crowded}, {"flipped", flipped}, {"insideOutParts", insideOutParts}, {"parts", jparts}, {"specks", specks},
               {"speckTriangles", speckTriangles}, {"loops", loops}, {"smallHoles", smallHoles}, {"openEdges", openEdges}};
  out.buffers.push_back(bufferOf(part));  // partOf
  // Anvil 2.0: triangles that cut through other surfaces.
  const auto crossing = crossingTriangles(positions, indices);
  int crossingCount = 0;
  for (uint8_t c : crossing) crossingCount += c;
  out.value["crossing"] = crossingCount;
  out.buffers.push_back(bufferOf(crossing));  // crossingFaces
  return out;
}

// The openings, with their outline points, for the list and for drawing.
QueryOut listOpenings(const Mesh& mesh, const nlohmann::json&) {
  const auto twins = pairEdges(mesh.idx, mesh.vertexCount(), &mesh.pos).twins;
  const double diag = diagonal(mesh.pos);
  const std::vector<double> dpos(mesh.pos.begin(), mesh.pos.end());
  QueryOut out;
  out.value = nlohmann::json::array();
  std::vector<float> points;
  int id = 0;
  for (const auto& loop : boundaryLoops(mesh.idx, twins)) {
    const int this_id = id++;
    // A crack along a detached edge has no area: nothing to close.
    if (loopArea(dpos, loop) <= diag * diag * 1e-9) continue;
    for (uint32_t v : loop)
      for (int k = 0; k < 3; ++k) points.push_back(mesh.pos[size_t(v) * 3 + k]);
    const double length = loopLength(dpos, loop);
    out.value.push_back({{"id", this_id}, {"edges", loop.size()}, {"length", length}, {"small", length < diag * kSmallHole}});
  }
  out.buffers.push_back(bufferOf(points));  // every outline after the other, edges × 3 floats each
  return out;
}

// The stepped Hollow's openings and their blocks (openings.cpp), as the page's steppedOpeningsForEngine.
QueryOut steppedOpeningsQuery(const Mesh& mesh, const nlohmann::json& params) {
  int leftOut = 0;
  QueryOut out;
  out.value = {{"openings", steppedOpenings(mesh, params.value("wall", 1.0), params.contains("openings") ? params["openings"] : nlohmann::json::object(), params.value("only", std::string()), &leftOut)},
               {"leftOut", leftOut}};
  return out;
}

}  // namespace

QueryOut orientGuess(const Mesh& mesh, const nlohmann::json& params);  // place.cpp
QueryOut solidPreview(const Mesh& mesh, const nlohmann::json& params);  // solid.cpp

const std::map<std::string, QueryFn>& engineQueries() {
  static const std::map<std::string, QueryFn> q = {
      {"check", checkModel},
      {"steppedopenings", steppedOpeningsQuery},  // Anvil 2.0 (openings.cpp)
      {"steppedpreview", steppedPreview},  // Anvil 2.0 (steppedwrap.cpp)
      {"openings", listOpenings},
      {"orientguess", orientGuess},  // which way a file is turned (place.cpp)
      {"solidpreview", solidPreview},  // what Make solid takes away (solid.cpp)
      {"arches", findArchesNew},  // Anvil 2.0 (arches.cpp)
      {"slicebest", sliceBest},  // Anvil 2.0 (cuts.cpp)
      {"cutview", cutView},  // what a Slice or Cut off will do, and its glue tabs (cuts.cpp)
      {"neck", findPart},  // Anvil 2.0 (windowcut.cpp)
      {"windowat", windowAt},  // Anvil 2.0 (windowfind.cpp)
      {"windowset", windowSet},  // the car's windows, for the Windows panel (masteropen.cpp)
      {"lampset", lampSet},  // its lamps (lampfind.cpp; told in masteropen.cpp)
      {"picturecheck", pictureCheck},  // for the tests (windowfind.cpp)
      {"masteropenings", masterOpeningsQuery},  // Master Hollow's windows, arches and lower edge (masteropen.cpp)
      {"windowglass", windowGlass},  // the glass shown for an outline (windowglass.cpp)
      {"cleanoutline", cleanEdge},
      {"lay", layOnBody},  // points and outlines on the body (windowlay.cpp)
      {"carry", carryOutlines},  // they go along when the body changes (windowcarry.cpp)
      {"along", alongSurface},  // Anvil 2.0 (windowcut.cpp)
      {"tyrefit", tyreFit},  // the largest tyres and the lowest ride (tyrefit.cpp)
      {"clearance", clearanceOf},  // the body against the chassis (clearance.cpp)
      {"chassiskeep", chassisKeep},  // the chassis's file, sent once (chassisbody.cpp)
      {"panelgrooves", panelGroovesQuery},  // Anvil 2.0 (details.cpp)
      {"wallspots", wallSpots},  // the wall by its surface, and its thin spots (wallthick.cpp)
      {"walls", wallThicknessMap},  // on every core (wallthick.cpp)
      {"lampglass", lampGlass},  // the lamps (lampmake.cpp)
      {"lampfit", lampFit},
      {"glasscurve", glassCurve},  // the Glass panel (glasscar.cpp and beside it)
      {"glasscar", glassCar},
      {"glassfacts", glassFacts},
      {"glasscabin", glassCabin},
      {"glassbuck", glassBuck},
      {"glassflat", glassFlat},
      {"glassprint", glassPrint},
      {"glasswindow", glassWindow},
      {"glassgoes", glassGoes},
      {"glasslayout", glassLayout},
      {"shellwall", shellWallQuery},  // Anvil 2.0 (shellwall.cpp)
      {"shelloutside", shellOutsideQuery},  // Anvil 2.0 (shelloutside.cpp)
      // Outer and inner skin per face (skins.cpp, the same as src/geometry/shell.ts classifySkins).
      {"skins", [](const Mesh& m, const nlohmann::json&) {
         QueryOut r;
         r.value = nlohmann::json::object();
         r.buffers.push_back(bufferOf(classifySkins(m.pos, m.idx, RayCaster(m.pos, m.idx))));
         return r;
       }},
      // Anvil 2.0: the best mirror plane, turned and tilted too (symmetry.cpp).
      {"symmetry", [](const Mesh& m, const nlohmann::json& p) {
         const size_t count = p.is_object() && p.contains("count") && p["count"].is_number() ? (size_t)p["count"].get<double>() : 3000;
         return QueryOut{bestMirrorPlane(m, count), {}};
       }},
  };
  return q;
}

const std::set<std::string>& quickQueries() {
  static const std::set<std::string> q = {"lay"};
  return q;
}

}  // namespace anvil
