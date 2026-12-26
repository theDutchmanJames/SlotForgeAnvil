// Windows: the glass shown on the car, one light curved mesh for an outline (windowglass.cpp).
#pragma once
#include <vector>

#include <nlohmann/json.hpp>

#include "mesh.h"
#include "queries.h"
#include "rays.h"

namespace anvil {

/** The size glass is made at, over the model's (a car in metres or a metre long is worked on at the usual length). */
double glassScale(const Mesh& mesh);
/** An outline as the page draws it (src/geometry/curve.ts, roundedClosedCurve): corners, sides that bend once or run on smoothly, rounded corners. */
std::vector<Vec3> drawnOutline(const std::vector<Vec3>& points, const std::vector<uint8_t>& corners, const std::vector<double>& rounds, double step);
/** {v, t}: the glass inside a closed line, `above` mm outside the body, following it. most: about how many triangles at the most. */
nlohmann::json glassOver(const Mesh& mesh, double scale, const std::vector<Vec3>& ring, const Vec3& normal, double above = 0.1, int most = 1200);
/** The same for an edge as tellEdge gives it: its clean outline, or its edge where that gave none. */
nlohmann::json glassOfEdge(const Mesh& mesh, double scale, const nlohmann::json& edge, int most = 1200);
/** "windowglass": the same for outlines the user made or changed. params: {outlines: [{id, points, corners, rounds, normal}]}. */
QueryOut windowGlass(const Mesh& mesh, const nlohmann::json& params);

}  // namespace anvil
