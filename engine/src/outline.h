// Windows: a traced edge as a clean outline (see outline.cpp).
#pragma once
#include <array>
#include <nlohmann/json.hpp>
#include <vector>

namespace anvil {

/** An outline of few sides: corners at the even points, each side's middle after it. */
struct CleanOutline {
  std::vector<std::array<double, 3>> points;
  std::vector<double> rounds;  // per point: how far before and past a corner its rounding starts; 0 at a middle
  std::vector<std::array<double, 3>> doubt;  // where the edge runs elsewhere
  double within = 0;  // the share of the edge within 0.3 mm of it
  bool sure = false;
};

/** loop: the traced edge on the car. centred: a windscreen or rear window, the car's middle at y = 0. larger: fit it as if it was so much larger (a small lamp has its corners closer together than a window). */
CleanOutline cleanOutline(const std::vector<std::array<double, 3>>& loop, const std::array<double, 3>& normal, bool centred, double larger = 1);
nlohmann::json tellOutline(const CleanOutline& o);

}  // namespace anvil
