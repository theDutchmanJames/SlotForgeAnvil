// The lamps of a car body, found by themselves (lampfind.cpp).
#pragma once
#include <nlohmann/json.hpp>
#include <string>
#include <vector>

#include "depthview.h"
#include "mesh.h"
#include "outline.h"
#include "rays.h"
#include "windowfind.h"

namespace anvil {

/** Another edge at a lamp: "wider", "narrower", or "whole" (the lamp and the parts beside it as one). */
struct LampEdge {
  std::string what;
  WindowEdge left, right;
  CleanOutline cleanLeft, cleanRight;
};
/** A lamp, or a pair of them. left is at -y; one in the middle or on one side only has just one of the two. */
struct FoundLamp {
  bool front = true;
  bool main = false;   // a headlight or a taillight; else a smaller one beside or below it
  bool middle = false;
  bool hasLeft = false, hasRight = false;
  bool round = false;
  bool hollow = false;  // already a hollow or a hole on the model
  double worth = 0;    // how much it is like a lamp, 0 .. 1
  std::string name, why;  // why: empty when it is surely a lamp
  WindowEdge left, right;
  CleanOutline cleanLeft, cleanRight;  // of a pair one outline and its mirror image, each at its side's place
  double uneven = 0;   // how far the edge of the one side is from the other's mirror image, mm
  double even = 0;     // how well the outline fits the edge on the worse side, 0 .. 1
  std::vector<LampEdge> more;
};
/** What the finder must know of the car: at the working size (masteropen.cpp), nose to -x, its middle at y = 0, standing on 0. */
struct LampCar {
  double L = 128, H = 0, half = 0;  // half: half the body's width without its mirrors
};
/** edges: with the other edges there (more); without them only the headlights and taillights get their clean outlines. The car may be turned up to 5 degrees.
 *  The lamps of the car last looked at are kept, for the panels ask for them one after the other. */
std::vector<FoundLamp> findLamps(const Mesh& mesh, const PictureCaster& cast, const LampCar& car, bool edges = true, nlohmann::json* log = nullptr);

}  // namespace anvil
