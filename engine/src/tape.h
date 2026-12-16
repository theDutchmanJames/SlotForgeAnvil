// Masking tape (ported from src/geometry/tape.ts): spots on the body that the
// tools after the Tape step leave alone.
#pragma once
#include <array>
#include <cstdint>
#include <functional>
#include <vector>

#include <nlohmann/json.hpp>

namespace anvil {

struct TapeSpot {
  std::array<double, 3> at;
  double r;
};
using Tape = std::vector<TapeSpot>;

/** The tape a step was given (params "tape": [{at: [x, y, z], r}]), empty without. */
Tape tapeOf(const nlohmann::json& tape);

/** The signed distance to the tape: below 0 inside a taped spot. Empty without tape. */
std::function<double(const double*)> tapeField(const Tape& tape);

/** Which corners lie under the tape, one flag per corner. */
std::vector<uint8_t> tapedCorners(const std::vector<float>& pos, const Tape& tape);

/** Faces wholly under the tape: one flag per face. */
std::vector<uint8_t> tapedFaces(const std::vector<float>& pos, const std::vector<uint32_t>& idx, const Tape& tape);

}  // namespace anvil
