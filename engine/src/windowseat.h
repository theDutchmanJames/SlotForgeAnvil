// A level edge round the windows, inside (windowseat.cpp): Master Hollow and the Windows step make it,
// each for the windows it opens.
#pragma once
#include <array>
#include <string>
#include <vector>

#include <nlohmann/json.hpp>

#include "mesh.h"
#include "steps.h"
#include "tape.h"

namespace anvil {

/** An open window: its outline on the glass, and its facing. Left and right of a pair share a name but for the last + or -. */
struct EdgeWindow {
  std::string id;
  std::vector<std::array<double, 3>> points;
  std::array<double, 3> normal;
};
/** seat, mm: width (1.8), wall (0.8: the thinnest wall it leaves), depth (behind the glass; none: as shallow as the wall allows).
 *  model: the body before its windows were cut; it tells the glass and the outside. Info: windows [{id, made, bent, depth, taken, put}]. */
StepOut levelEdges(const Mesh& body, const Mesh& model, const std::vector<EdgeWindow>& windows, const nlohmann::json& seat, const Tape& tape = {});

}  // namespace anvil
