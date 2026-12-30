// Outer and inner skin (ported from src/geometry/shell.ts classifySkins and
// openAir): which triangles face the world outside the car.
#pragma once
#include <cstdint>
#include <optional>
#include <vector>

#include "mesh.h"
#include "rays.h"

namespace anvil {

/** How much of the sky a point sees past normal (LOOK, or LOOK_ALL when all round); none: too few directions. */
std::optional<double> openAir(const RayCaster& cast, const Vec3& centre, const Vec3& normal, double gap, bool allRound = false);

/** 1: outer skin, 0: inner skin, per triangle. shell: a model already hollow (see shell.ts). */
std::vector<int8_t> classifySkins(const std::vector<float>& pos, const std::vector<uint32_t>& idx, const RayCaster& cast, bool shell = false);

/**
 * Which side of the box round a hollow body its open side is on: down, unless the car stands on its roof or lies on its
 * side. (There the body shuts in what lies under its surface; on every other side one looks away over it.)
 */
Vec3 openSide(const RayCaster& cast, const Bounds& box);

}  // namespace anvil
