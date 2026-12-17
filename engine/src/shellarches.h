// Shell, step 3, in the engine: ports of src/geometry/shellhollow/arches.ts and archblocks.ts.
#pragma once

#include <array>
#include <cstdint>
#include <vector>

#include <manifold/manifold.h>

#include "mesh.h"

namespace anvil {

struct ShellTyresIn {
  double diameter = 0, width = 0, inOut = 0;
};
/** Where the wheels are (car frame, mm), as the project's chassis has them. */
struct ShellChassisIn {
  double frontX = 0, wheelbase = 0;
  ShellTyresIn front, rear;
};
/** One arch over a tyre: its run along the car in columns (a..e) and in mm (x0..x1), and the top of its lower edge. */
struct ShellArch {
  int side;
  double axle, r;
  int a, e;
  double x0, x1, top;
};
/** A tyre with no arch to cut: beside the body (an open wheel), or (closed) under skin that comes down over it. */
struct ShellNoArch {
  int side;
  double axle, r;
  bool closed;
};
struct ShellArchSide {
  int s;
  std::vector<float> edge, yOut;
  double base;
  std::vector<ShellArch> arches;
  std::vector<ShellNoArch> open;
};
struct ShellArches {
  std::vector<ShellArchSide> sides;
  double h = 0.25, x0 = 0, shallow = 1, below = 0.3, yMid = 0;
  int nx = 0;
  /** A point in an arch's tunnel: in an arch's run, below the lower edge there, on that side and deeper than the outer skin at the lip. */
  bool inTunnel(const std::array<double, 3>& p, double depth, double under) const;
};

ShellArches archesOf(const Mesh& mesh, const std::vector<uint8_t>& keep, const ShellChassisIn& chassis, double h = 0.25, double shallow = 1.0, double below = 0.3);
/** What is seen only through an arch goes (a wheel tub, a liner), decided per part, never the body. */
std::vector<uint8_t> throughArches(const Mesh& mesh, const std::vector<uint8_t>& keep, const std::vector<int8_t>& side, const ShellArches& A, const std::vector<float>& tablePos,
                                   const std::vector<uint32_t>& tableIdx, const std::vector<int>& partOf, int body, int dirs = 48);
/** Per arch, its block: the opening under the lip pushed from outside to the centre line, the skin seen across it guarded. */
std::vector<manifold::Manifold> archBlocks(const Mesh& mesh, const std::vector<uint8_t>& keep, const std::vector<int8_t>& side, const ShellArches& A, double wall, double step = 0.1,
                                           double clear = 0.05, bool guardOn = true);

}  // namespace anvil
