// What the panels ask about the built body (worker methods in
// src/geometry/engine.worker.ts), answered here.
#pragma once
#include <functional>
#include <map>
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
/** Scale > Orient: the rotation that squares a roughly placed car up (square.cpp). */
QueryOut squareCar(const Mesh& mesh, const nlohmann::json& params);
/** Chassis: the wheel arches, seen from the sides with rays (arches.cpp). */
QueryOut findArchesNew(const Mesh& mesh, const nlohmann::json& params);
/** Chassis and Tyres: each tyre's gap to the real body; the largest tyres and lowest ride that keep a gap (tyrefit.cpp). */
/** Slice: the section along an axis, and the best places to slice (cuts.cpp). */
QueryOut sliceBest(const Mesh& mesh, const nlohmann::json& params);
/** Cut off: the narrowest neck joining a clicked part to the body (cuts.cpp). */
QueryOut findPart(const Mesh& mesh, const nlohmann::json& params);
/** Measure: the shortest way over the body between two points (windowcut.cpp). */
QueryOut alongSurface(const Mesh& mesh, const nlohmann::json& params);
QueryOut tyreFit(const Mesh& mesh, const nlohmann::json& params);
/** Panel lines: the faces on the grooves a rolling ball finds (windowcut.cpp). */
QueryOut panelGroovesQuery(const Mesh& mesh, const nlohmann::json& params);
/** The wall thickness at every corner, on every core (wallthick.cpp). */
QueryOut wallThicknessMap(const Mesh& mesh, const nlohmann::json& params);
QueryOut wallSpots(const Mesh& mesh, const nlohmann::json& params);
/** Glass: printed clear parts from the same surfaces that cut the windows (windowcut.cpp). */
QueryOut clearParts(const Mesh& mesh, const nlohmann::json& params);
/** The glazing buck: one plug for the whole cabin, from below (glassparts.cpp). */
QueryOut cabinBuck(const Mesh& mesh, const nlohmann::json& params);
/** Whether the insert goes in from below (glassparts.cpp). */
QueryOut buckGoesIn(const Mesh& mesh, const nlohmann::json& params);
/** Shell's wall, native (shellwall.cpp): keep, side, wall, h, layer, thin, blocks. */
QueryOut shellWallQuery(const Mesh& mesh, const nlohmann::json& params);
/** Shell's step 1, native (shelloutside.cpp): kind and side per face. */
QueryOut shellOutsideQuery(const Mesh& mesh, const nlohmann::json& params);

/** Windows: the edge of the window a click is in, and every window of the car (windowfind.cpp). */
QueryOut windowAt(const Mesh& mesh, const nlohmann::json& params);
QueryOut findWindows(const Mesh& mesh, const nlohmann::json& params);
// params: {loop, normal, centred}: a traced edge as a clean outline (outline.cpp).
QueryOut cleanEdge(const Mesh& mesh, const nlohmann::json& params);

}  // namespace anvil
