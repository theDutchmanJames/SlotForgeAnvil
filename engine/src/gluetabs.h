// Glue tabs: strips on the inside of the wall at a cut, one with their own piece and
// sticking out past the cut, so that the other piece slides over them (gluetabs.cpp).
// Slice, Cut off and the view all ask for them here: what is shown is what is made.
#pragma once
#include <array>
#include <memory>
#include <optional>
#include <string>
#include <vector>

#include <manifold/cross_section.h>
#include <manifold/manifold.h>

#include "tape.h"

namespace anvil {
namespace glue {

using P3 = std::array<double, 3>;

/**
 * The plane of a cut: u and v along it (v away from where the edge begins to count), n from the piece the tabs
 * are on to the other one (u x v = n), o a point on it. hand: 1 or -1, which way round the edge counts.
 */
struct Plane {
  P3 u, v, n, o;
  double hand = 1;
};
/** mm: how wide along the cut, how far past it, how thick, and the room to the other piece's wall. */
struct Shape {
  double width = 6, reach = 4, thick = 0.8, room = 0.15;
};
/** Where a tab goes: s (0..1) along all of the inside edge that can hold one, or the place on it nearest to a point. */
struct Ask {
  double s = 0.5;
  std::optional<P3> near;
};
struct Tab {
  manifold::Manifold solid;  // in the car's own space; it reaches a little into its wall
  P3 at{};                   // on the edge, in its middle
  double s = 0;              // where it came to be
  double wide = 0, reach = 0;
  bool loose = false;        // on a single skin: a piece of its own that lies against it
};
struct Made {
  std::vector<Tab> tabs;
  std::vector<std::string> notes;
  double edge = 0;  // mm: how much of the inside edge can hold a tab
};
/** The inside edge of a cut, felt all along: where it can hold a tab, and what lies in the way there. */
struct Edge;
/**
 * walls: what has material behind its surface. skins: single skins, shut by lids (named
 * `lid`), with the air inside them counted as solid. inside: what lies within the outside of
 * the car in the plane, in (u, v). Both bodies whole, as they were before the cut.
 */
std::shared_ptr<const Edge> edgeOf(const manifold::Manifold& walls, const manifold::Manifold& skins, uint32_t lid, const manifold::CrossSection& inside, const Plane& plane, const Shape& shape, const Tape& tape);
/** Is there any place on it for a tab? */
bool holds(const Edge& edge);
/** The tabs on it. */
Made make(const Edge& edge, const std::vector<Ask>& asks);

}  // namespace glue
}  // namespace anvil
