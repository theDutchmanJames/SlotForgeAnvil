// What the panels ask about the built body (worker methods in
// src/geometry/engine.worker.ts), answered here.
#pragma once
#include <functional>
#include <map>
#include <set>
#include <string>
#include <vector>

#include <nlohmann/json.hpp>

#include "mesh.h"
#include "protocol.h"

namespace anvil {

struct QueryOut {
  nlohmann::json value;
  std::vector<Buffer> buffers;
};
using QueryFn = std::function<QueryOut(const Mesh&, const nlohmann::json& params)>;
const std::map<std::string, QueryFn>& engineQueries();
/** The small ones, answered beside a build or a long search (main.cpp): quick, and nothing they use is kept in a place of its own. */
const std::set<std::string>& quickQueries();
/** Scale > Orient: the rotation that squares a roughly placed car up (square.cpp). */
QueryOut squareCar(const Mesh& mesh, const nlohmann::json& params);
/** Chassis: the wheel arches, seen from the sides with rays (arches.cpp). */
QueryOut findArchesNew(const Mesh& mesh, const nlohmann::json& params);
/** Slice: the section along an axis, and the best places to slice (cuts.cpp). */
QueryOut sliceBest(const Mesh& mesh, const nlohmann::json& params);
/** Slice and Cut off: what goes and where the glue tabs come, before the step is made (cuts.cpp). */
QueryOut cutView(const Mesh& mesh, const nlohmann::json& params);
/** Cut off: the narrowest neck joining a clicked part to the body (windowcut.cpp). */
QueryOut findPart(const Mesh& mesh, const nlohmann::json& params);
/** Measure: the shortest way over the body between two points (windowcut.cpp). */
QueryOut alongSurface(const Mesh& mesh, const nlohmann::json& params);
/** Tyres: the largest that fit, and the lowest ride that clears them (tyrefit.cpp). */
QueryOut tyreFit(const Mesh& mesh, const nlohmann::json& params);
/** Clearance: the body measured against the whole chassis (clearance.cpp), whose file is kept by its name (chassisbody.cpp). */
QueryOut clearanceOf(const Mesh& mesh, const nlohmann::json& params);
QueryOut chassisKeep(const Mesh& mesh, const nlohmann::json& params);
/** Panel lines: the faces on the grooves a rolling ball finds (details.cpp). */
QueryOut panelGroovesQuery(const Mesh& mesh, const nlohmann::json& params);
/** The wall thickness at every corner, on every core (wallthick.cpp). */
QueryOut wallThicknessMap(const Mesh& mesh, const nlohmann::json& params);
QueryOut wallSpots(const Mesh& mesh, const nlohmann::json& params);
/** Lamps: their glass, and which LED fits (lampmake.cpp). */
QueryOut lampGlass(const Mesh& mesh, const nlohmann::json& params);
QueryOut lampFit(const Mesh& mesh, const nlohmann::json& params);
/** The Glass panel. glasscar takes the body and keeps it; the others name it (params.car) and come without a mesh. */
QueryOut glassCurve(const Mesh& mesh, const nlohmann::json& params);   // the glass the model had (glasscar.cpp)
QueryOut glassCar(const Mesh& mesh, const nlohmann::json& params);     // look at the body (glasscar.cpp)
QueryOut glassFacts(const Mesh& mesh, const nlohmann::json& params);   // what each way would give (glasscabin.cpp)
QueryOut glassCabin(const Mesh& mesh, const nlohmann::json& params);   // one glass for the cabin (glasscabin.cpp)
QueryOut glassBuck(const Mesh& mesh, const nlohmann::json& params);    // a buck for each window (glassone.cpp)
QueryOut glassFlat(const Mesh& mesh, const nlohmann::json& params);    // flat clear sheet (glassone.cpp)
QueryOut glassPrint(const Mesh& mesh, const nlohmann::json& params);   // printed clear (glassone.cpp)
QueryOut glassWindow(const Mesh& mesh, const nlohmann::json& params);  // every way for one window (glassone.cpp)
QueryOut glassGoes(const Mesh& mesh, const nlohmann::json& params);    // does it go in (glassgoes.cpp)
QueryOut glassLayout(const Mesh& mesh, const nlohmann::json& params);  // on the former, the bed or paper (glasslayout.cpp)
/** Shell's wall, native (shellwall.cpp): keep, side, wall, h, layer, thin, blocks. */
QueryOut shellWallQuery(const Mesh& mesh, const nlohmann::json& params);
/** Shell's step 1, native (shelloutside.cpp): kind and side per face. */
QueryOut shellOutsideQuery(const Mesh& mesh, const nlohmann::json& params);

/** Windows: the edge of the window a click is in (windowfind.cpp); every window of the car: windowSet (masteropen.h). */
QueryOut windowAt(const Mesh& mesh, const nlohmann::json& params);
/** Windows and Lamps: points put on the body, the body under them, how far outlines lie off it (windowlay.cpp). */
QueryOut layOnBody(const Mesh& mesh, const nlohmann::json& params);
/** The same outlines after the body under them changed, and how sure that is (windowcarry.cpp). */
QueryOut carryOutlines(const Mesh& mesh, const nlohmann::json& params);
// params: {loop, normal, centred}: a traced edge as a clean outline (outline.cpp).
QueryOut cleanEdge(const Mesh& mesh, const nlohmann::json& params);

}  // namespace anvil
