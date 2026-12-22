// Shell's wall, in the engine: a port of src/geometry/shellhollow/wall.ts (buildWall).
#pragma once

#include <array>
#include <cstdint>
#include <functional>
#include <vector>

#include <manifold/manifold.h>
#include <nlohmann/json.hpp>

#include "mesh.h"

namespace anvil {

struct ShellWallDebug {
  std::vector<float> field, isoPos, smoothPos, fieldBulk, fieldThin;
  std::vector<uint32_t> isoIdx, hullCounts;
  std::vector<double> hullPts;
};
struct ShellWallOptions {
  double wall = 1;  // the thickest wall anywhere (wallAt below never goes past it)
  // the wall at a point of the skin, when it varies (Lighten the top, painted strokes): empty, wall everywhere
  std::function<double(const std::array<double, 3>&)> wallAt;
  double h = 0.25;       // the grid cell
  double layer = 0.2;    // the exact layer's depth
  double tol = 0.04;     // the grid surface simplified by this much
  double eps = 0.12;     // the bulk starts this far under the skin
  double seatStep = 0.1;
  double thinT = 0;      // solid parts of the stock thinner than this stay solid (0: off)
  std::vector<uint8_t> allowed;  // per stock face: its part may stay solid
  ShellWallDebug* debug = nullptr;  // filled in when given
  bool wrapOutside = false;      // the outside from the field, laid on the original (no exact layer)
  double refineFine = 0.01;      // with wrapOutside: edges whose middles lie further off are split
  int refineRounds = 3;
  double missTol = 0.03;         // with wrapOutside: skin faces further than this from it get their wedge
};

/** keep: the outer skin's faces; side: which side of each is out (+1 / -1, 0: neither). */
manifold::Manifold shellWall(const Mesh& mesh, const std::vector<uint8_t>& keep, const std::vector<int8_t>& side, const ShellWallOptions& opt,
                             const std::vector<manifold::Manifold>& cutBlocks, nlohmann::json* info = nullptr);

}  // namespace anvil
