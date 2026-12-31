// Tyres that fit, on the same measurement as Clearance (clearance.h).
//
// params: as for "clearance" (only its tyres count here), and mode:
//   "largest": per pair the largest diameter that keeps the gap, standing on the track, its width as set;
//     at most 1.6 times and at least 0.3 times as large as now.
//   "lowest": how far the body can go down (up is more than 0: has to go up) with all four tyres still
//     keeping the gap; down: the furthest it may go.
// Parts of the model lying wholly in a tyre's room (its own wheels) are left out.
#include <algorithm>
#include <atomic>
#include <cmath>

#include "clearance.h"
#include "queries.h"
#include "stopjob.h"

namespace anvil {

QueryOut tyreFit(const Mesh& body, const nlohmann::json& params) {
  using namespace chassis;
  const Stoppable yes;
  nlohmann::json asked = params;
  asked.erase("file"), asked.erase("deck"), asked.erase("guide");
  const Chassis c = chassisOf(asked);
  if (c.shapes.size() != 4) throw StepError("Set up the chassis's tyres first.");
  const std::string mode = params.value("mode", std::string("largest"));
  const std::vector<uint8_t> wheels = ownWheels(Loose(body), c);
  QueryOut out;
  if (mode == "lowest") {
    const double down = std::max(0.0, params.value("down", 0.0));
    std::vector<std::vector<Piece>> near;
    for (const Shape& s : c.shapes) {
      Box low = s.box(0);
      low.lo[2] = -1e30;
      near.push_back(piecesOf(body, facesNear(body, wheels, low, c.gap + down), nullptr));
    }
    std::vector<Pair> pairs;
    for (size_t i = 0; i < c.shapes.size(); ++i) pairs.push_back({&near[i], &c.shapes[i], nullptr});
    out.value = {{"up", liftOf(pairs, -down, c.gap)}};
    return out;
  }
  out.value = nlohmann::json::object();
  for (bool front : {true, false}) {
    std::vector<Shape> pair;
    for (const Shape& s : c.shapes)
      if (s.front == front) pair.push_back(s);
    if (pair.empty()) throw StepError("Set up the chassis's tyres first.");
    const double was = pair[0].r, track = pair[0].z - was;
    const auto sized = [&](Shape s, double r) {
      s.r = r, s.z = track + r;
      return s;
    };
    std::vector<std::vector<Piece>> near;
    for (const Shape& s : pair) near.push_back(piecesOf(body, facesNear(body, wheels, sized(s, was * 1.6).box(0), c.gap), nullptr));
    // (A smaller tyre on the same track lies wholly in a larger one, so once it is in the way it stays so.)
    const auto fits = [&](double r) {
      std::atomic<bool> hit{false};
      for (size_t i = 0; i < pair.size(); ++i) {
        const Shape s = sized(pair[i], r);
        const Box b = s.box(0);
        parallelFor(size_t(0), near[i].size(), [&](size_t k) {
          if (!hit && boxOf(near[i][k].t).meets(b, c.gap) && nearestOn(s, near[i][k].t, c.gap, c.gap) < c.gap) hit = true;
        });
      }
      return !hit;
    };
    double lo = was * 0.3, hi = was * 1.6;
    if (fits(hi)) lo = hi;
    else if (fits(lo))
      while (hi - lo > 2e-4) {
        const double m = (lo + hi) / 2;
        (fits(m) ? lo : hi) = m;
      }
    out.value[front ? "front" : "rear"] = {{"diameter", 2 * lo}};
  }
  return out;
}

}  // namespace anvil
