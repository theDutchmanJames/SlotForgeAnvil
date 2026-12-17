// Shell, step 2, in the engine: a port of src/geometry/shellhollow/parts.ts.
#pragma once

#include <cstdint>
#include <vector>

#include "mesh.h"

namespace anvil {

enum class PartKind : uint8_t { Body, Joined, Inside, Tyre, Speck, Loose };
struct ShellParts {
  std::vector<PartKind> what;  // per part
  std::vector<int> partOf;     // per face (-1: not kept by step 1)
};
ShellParts shellParts(const Mesh& mesh, const std::vector<uint8_t>& kind, const std::vector<float>* tablePos, const std::vector<uint32_t>* tableIdx, double weld = 1);

}  // namespace anvil
