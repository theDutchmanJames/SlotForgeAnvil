// Masking tape for tools that move the surface: which corners have to stay where they are.
#pragma once
#include <cstdint>
#include <functional>
#include <vector>

#include "tape.h"

namespace anvil {

/**
 * One flag per corner: it belongs to a triangle that lies, however little, under a taped spot. (To hold
 * only the corners under the spot is not enough: a triangle with one corner outside it still tilts.)
 * pos: three numbers per corner.
 */
std::vector<uint8_t> tapeTouched(const std::vector<double>& pos, const std::vector<uint32_t>& idx, const Tape& tape);

/** How far from the middle of a spot of this radius tapeSplit divides. */
double tapeEdge(double r);
/**
 * Triangles divided a hair outside the edge of the tape, so that what is held ends where the tape does and
 * not a whole triangle further. Only edges whose middle is `near`. The surface stays where it is. Returns
 * how many corners came with it.
 */
size_t tapeSplit(std::vector<double>& pos, std::vector<uint32_t>& idx, const Tape& tape, const std::function<bool(const double*)>& near);

}  // namespace anvil
