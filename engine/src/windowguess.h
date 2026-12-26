// Windows: where the windows of a smooth body most likely go (windowguess.cpp).
#pragma once
#include <vector>

#include "outline.h"
#include "rays.h"

namespace anvil {

/** A suggested window. Of a side window the left one (-y); the right one is its mirror image. */
struct WindowGuess {
  char kind = 0;  // f the windscreen, b the rear window, s a side window
  std::vector<Vec3> loop;  // on the skin, closed, no more than about 0.4 % of the car's length apart
  CleanOutline clean;      // the same as its corners and the middles of its sides
  Vec3 normal{0, 0, 0}, centre{0, 0, 0};
  double area = 0;
};
struct GuessRules {
  double pillar = 2.2 / 128;  // what stays standing between two windows at least, over the car's length
  double usual = 2.2 / 128;   // its starting value: a wider one lowers the tops too
  int sides = 0;              // side windows a side: 1, 2 or 3; 0: as the cabin's length suggests
  bool judgeNose = true;      // the nose may point to +x too; else it points to -x
};
/** The windscreen, the rear window and the side windows from front to back, each only where the body's form shows its place; none on an
 *  open car or on what is no car. lo, hi: the body's bounds, its middle at y = 0. width: how wide it is without its mirrors. */
std::vector<WindowGuess> guessWindows(const RayCaster& cast, const Vec3& lo, const Vec3& hi, double width, const GuessRules& rules);

}  // namespace anvil
