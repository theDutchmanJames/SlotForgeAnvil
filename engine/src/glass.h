// Window glass (Anvil 2.0): the smooth surface a window's glass follows, and
// solids laid between two depths of it. Everything that cuts, fills or fits a
// window works from this one surface.
#pragma once
#include <array>
#include <cmath>
#include <functional>
#include <vector>

#include <manifold/cross_section.h>
#include <manifold/manifold.h>

#include "mesh.h"
#include "rays.h"

namespace anvil::glass {

using V3 = std::array<double, 3>;

/** A window's own frame: u, v across it, w into the body (against its facing). */
struct Frame {
  V3 o, u, v, w;
  manifold::vec2 flat(const V3& p) const;
  double depth(const V3& p) const;
  V3 at(double x, double y, double s) const;
};
Frame frameOf(const std::vector<V3>& pts, const V3& normal);

/** An outline running anticlockwise. */
manifold::Polygons ccw(manifold::SimplePolygon ring);

/** A little round relief past each sharp corner, so square glass seats in a printed pocket. */
manifold::CrossSection withRelief(const manifold::CrossSection& cs, double r);

/** A value over the window's plane on a grid; the nearest cell's outside it. */
struct Map {
  double x0 = 0, y0 = 0, g = 1;
  int nx = 0, ny = 0;
  std::vector<float> v;
  double at(double x, double y) const;      // the nearest cell
  double smooth(double x, double y) const;  // between the cells
};

/**
 * The surface the glass follows, as depth along the frame's w:
 *   Pane      fitted to the glass the model has (what stands on it left out);
 *   Rim       the opening is empty: a thin plate through its rim;
 *   Measured  no smooth surface fits: the body itself, smoothed.
 */
struct Surface {
  enum Source { Pane, Rim, Measured };
  Frame fr;
  manifold::Polygons outline;
  Source source = Rim;
  double cx = 0, cy = 0, R = 1;    // the middle and half size the fit is scaled by
  std::array<double, 15> k{};      // Pane: 4th degree in (x - cx) / R, (y - cy) / R
  std::vector<double> px, py, pw;  // Rim: the thin plate's points and weights
  std::array<double, 3> pa{};
  std::array<double, 15> bow{};    // Rim: how much the glass that was there bulges out of that plate, 4th degree as k
  bool bowed = false;
  Map relief;                      // Measured
  double cover = 0;                // the share of the glass within 0.15 mm of the surface
  double err = 0;                  // the middle miss, mm
  double onBody = 0;               // the share of the outline's edge with the body right beside it
  double open = 0;                 // the share of the outline with nothing in it
  double wall = 0;                 // the wall behind the glass, mm (0: nothing there)
  bool solid = false;              // no wall: the body is solid here
  double standing = 0;             // mm2 of low things on the glass (wipers), inside its edge
  Map back;                        // how deep to go to be through the wall, everywhere
  Map foot;                        // 1 where something tall stands on the glass, joined to it
  Map front;                       // how far out to start: low things go with the glass, high ones stay
  double depth(double x, double y) const;
  /** Rim: follow the curve of the glass that was in the opening, from spots on it. It keeps to the rim at the edge. */
  void follow(const std::vector<V3>& spots);
  /** Into the body, square to the glass (never more than 30 degrees off w), in the frame's own axes. */
  V3 inward(double x, double y) const;

 private:
  double raw(double x, double y) const;
};
/** reach: how deep behind the glass the way through may go, at least (else 2 mm past the wall). outline: one ring.
 *  only: the surface alone, looked at more coarsely, for glass to be shown (no wall, no maps). */
Surface fitGlass(const Mesh& mesh, const RayCaster& cast, const Frame& fr, const std::vector<V3>& rim, const manifold::Polygons& outline, double reach = 0, bool only = false);

using Depth = std::function<double(double, double)>;
/** The solid inside `area` from `front` to `back`, both measured square to the glass, + into the body. */
manifold::Manifold between(const manifold::Polygons& area, const Surface& s, const Depth& front, const Depth& back);

/** The largest ring of an outline; `whole` is false when it fell apart (it crossed itself). */
manifold::CrossSection oneRing(const manifold::CrossSection& cs, bool* whole = nullptr);

/** Signed distance to outlines, below 0 inside. */
double edgeDistance(const manifold::Polygons& polys, double x, double y);

}  // namespace anvil::glass
