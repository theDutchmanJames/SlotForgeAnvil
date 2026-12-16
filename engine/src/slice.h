// Cutting with a plane (ported from src/geometry/engine.ts sliceOne): keep
// the side where dist <= 0 ('below') or >= 0 ('above'), the cut left open.
#pragma once
#include <functional>
#include <string>

#include "mesh.h"

namespace anvil {

/** A cutting plane: k, the axis it crosses; tilted planes give their own distance. */
struct SlicePlane {
  int k;
  bool tilted;
  std::function<double(double, double, double)> dist;
};

/** The plane axis = at, square to the axis (slicePlane without a tilt). */
SlicePlane squarePlane(int k, double at);

/** sliceOne: the kept side, and how many triangles the cut changed. */
Mesh sliceOne(const Mesh& mesh, const SlicePlane& plane, double at, const std::string& keep, int& changed);

}  // namespace anvil
