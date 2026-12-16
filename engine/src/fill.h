// Closing an opening (ported from src/geometry/fill.ts). Flat: the outline
// triangulated as it is. Smooth: points added inside and relaxed, so the
// patch bends with its rim.
#pragma once
#include <array>
#include <cstdint>
#include <vector>

namespace anvil {

enum class FillMode { Flat, Smooth };
using Face = std::array<uint32_t, 3>;

/**
 * pos: coordinates as doubles (grows when points are added); loop: corner
 * numbers in the order the patch must run. Returns the patch's triangles.
 */
std::vector<Face> fillLoop(std::vector<double>& pos, const std::vector<uint32_t>& loop, FillMode mode = FillMode::Flat);

}  // namespace anvil
