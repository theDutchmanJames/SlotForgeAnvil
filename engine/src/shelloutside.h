// Shell, step 1, in the engine: a port of src/geometry/shellhollow/outside.ts.
#pragma once

#include <array>
#include <cstdint>
#include <vector>

#include "mesh.h"

namespace anvil {

/** The table under the car: a sheet closing the underside, and how far each point of it is from its edge. */
struct ShellTable {
  std::vector<float> pos;
  std::vector<uint32_t> idx;
  std::vector<float> ed;
  double ox = 0, oy = 0, cell = 0.5;
  int W = 0, H = 0;
  double edge(double x, double y) const;
};
ShellTable shellTable(const Mesh& mesh, double cell = 0.5, bool overhang = true);

/** Step 1's answer per face: kind 0 hidden, 1 outside one way, 2 fin; side +1 / -1 the outside as wound (0 hidden). */
struct ShellOutside {
  std::vector<uint8_t> kind;
  std::vector<int8_t> side;
  std::vector<float> plusF, minusF;
  ShellTable table;
};
ShellOutside shellOutside(const Mesh& mesh, int dirs = 48, double ratio = 2, double pairMax = 3, double edgeNear = 2);
std::vector<std::array<double, 3>> fibDirs(int n);

}  // namespace anvil
