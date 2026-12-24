// Surfaces that cut through each other: triangles crossing other triangles
// they share no corner with (two panels passing through one another, a part
// pushed into the body). A slicer can print these wrong; Rebuild merges them.
#pragma once
#include <cstdint>
#include <vector>

namespace anvil {

/** One flag per triangle: 1 where it crosses another (not counting triangles that lie flat on each other). */
std::vector<uint8_t> crossingTriangles(const std::vector<float>& pos, const std::vector<uint32_t>& idx);
/** The same, looking only from the triangles flagged in `from` (against all of them); a triangle one of those crosses is flagged too. */
std::vector<uint8_t> crossingTriangles(const std::vector<float>& pos, const std::vector<uint32_t>& idx, const std::vector<uint8_t>* from);

}  // namespace anvil
