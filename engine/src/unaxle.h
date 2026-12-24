// Axle ends that are part of a body model, standing in its wheel wells (unaxle.cpp).
#pragma once
#include <array>
#include <vector>

#include "rays.h"

namespace anvil {
struct AxleEnd {
  int side = 0;                            // 0: +y, 1: -y
  double g = 0.2, far = 0;                 // the grid it was seen on; how far it stands off the wall
  std::array<double, 3> plane{0, 0, 0};    // the well's back wall, |y| = a + b (px - x) + c (pz - floorZ)
  double x = 0, floorZ = 0;
  double wallEnd = 0, thick = 0;           // where that wall ends below; how thick it is
  std::vector<std::array<double, 3>> rows; // its outline: from x, to x, at z (each one grid step high)
  std::vector<std::array<double, 3>> shut; // the part of it where the wall is closed
};
/** The axle end in one wheel well, seen from its side; false when there is none. */
bool findAxleEnd(const RayCaster& cast, double half, double floorZ, double x, double width, double top, int side, AxleEnd& out);
}  // namespace anvil
