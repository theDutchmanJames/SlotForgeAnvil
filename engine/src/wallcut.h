// The Eraser, through the whole wall: the solid that is taken away (wallcut.cpp).
#pragma once
#include <vector>

#include <manifold/manifold.h>
#include <nlohmann/json.hpp>

#include "mesh.h"

namespace anvil {
namespace drawn {

struct WallCut {
  manifold::Manifold solid;  // what is taken away
  double wall = 0;           // mm: how thick the wall is the way it was looked at, over most of the area
  double thick = 0;          // how much of the area is thicker than it may be, from 0 to 1. Over a half: no solid is made
};
/**
 * What was drawn, as a solid: along the way the user looked, from the surface he saw through that wall and no further.
 * body: closed, facing out. mesh: the body the step was given (an old project names its triangles by number).
 * most: mm the cut may go in, the way he looked. Throws when the area is not there, or damaged.
 */
WallCut throughWall(const manifold::Manifold& body, const Mesh& mesh, const nlohmann::json& params, double most);

}  // namespace drawn
}  // namespace anvil
