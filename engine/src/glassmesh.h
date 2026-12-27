// What the Glass panel's shapes are made with (glasscar.h and beside it): height maps, a ball
// rolled over them, and closed skins laid over a triangulated plan. Every glass and buck is a
// height over a plan, front and back on the same triangles, so it cannot run through itself.
#pragma once
#include <array>
#include <cstdint>
#include <functional>
#include <vector>

#include <manifold/cross_section.h>
#include <manifold/manifold.h>

#include "glass.h"
#include "mesh.h"

namespace anvil::glass {

constexpr float kFar = 1e9f;  // nothing there
inline bool there(double z) { return z > -1e8 && z < 1e8; }

struct Grid {
  double x0 = 0, y0 = 0, g = 0.1;
  int nx = 0, ny = 0;
  size_t size() const { return size_t(nx) * ny; }
  double x(int i) const { return x0 + i * g; }
  double y(int j) const { return y0 + j * g; }
  size_t at(int i, int j) const { return size_t(j) * nx + i; }
  /** The nearest cell, held inside. */
  size_t cell(double x, double y) const;
};
using Heights = std::vector<float>;
using Mask = std::vector<uint8_t>;

/** Between the cells. */
double sample(const Grid& g, const Heights& v, double x, double y);
/** The highest a ball of radius r can lie under v, by its middle: min of v - sqrt(r2 - d2). Cells without a height do not count. */
Heights rollUnder(const Grid& g, const Heights& v, double r);
/** The lowest it can lie over v: max of v + sqrt(r2 - d2). */
Heights rollOver(const Grid& g, const Heights& v, double r);
/** mm to the nearest marked cell (kFar when there is none); `from`: which cell that is. */
Heights distanceTo(const Grid& g, const Mask& to, std::vector<uint32_t>* from = nullptr);
/** Below 0 inside the marked cells, above 0 outside, smoothed by `soft` mm. */
Heights signedDistance(const Grid& g, const Mask& in, double soft);
void soften(const Grid& g, Heights& v, double sigma);
/** Pieces of the marked cells, 1.. ; sizes[k - 1] cells. */
std::vector<int> pieces(const Grid& g, const Mask& in, std::vector<size_t>& sizes);
void fillHoles(const Grid& g, Mask& in);
/** The largest ring where v runs under `level`. */
manifold::Polygons contour(const Grid& g, const Heights& v, double level);
/** The rings without their holes. */
manifold::CrossSection filled(const manifold::CrossSection& c);
/** The largest piece, without its holes. */
manifold::CrossSection largest(const manifold::CrossSection& c);

/** A ring with a point at least every `step` mm. */
manifold::SimplePolygon spaced(const manifold::SimplePolygon& ring, double step);
double lengthOf(const manifold::SimplePolygon& ring);
/** n points evenly along a ring. */
std::vector<manifold::vec2> along(const manifold::SimplePolygon& ring, int n);

struct Plan {
  std::vector<manifold::vec2> p;
  std::vector<std::array<uint32_t, 3>> t;       // anticlockwise
  std::vector<std::array<uint32_t, 2>> border;  // as its triangle runs
  std::vector<uint32_t> from;                   // each corner as given: the ring's points, then each line's, then the points
};
/** The area of one ring as triangles that keep to the ring and to `lines` (closed, inside it) and use `points`. */
Plan planOf(const manifold::SimplePolygon& ring, const std::vector<manifold::SimplePolygon>& lines, const std::vector<manifold::vec2>& points);
/** Points for a plan where v bends: none of its triangles lies further than `tol` off v. in: the cells that matter. */
std::vector<manifold::vec2> detail(const Grid& g, const Heights& v, const std::function<bool(double, double)>& in, double tol, int most = 32);
/** The closed skin between two faces over a plan. front is the face the plan is seen from (above). */
manifold::Manifold skin(const Plan& plan, const std::vector<V3>& front, const std::vector<V3>& back);

/** The mesh of a solid as Anvil keeps it: one piece, no two triangles crossing. crossing: what could not be helped. */
Mesh meshOf(const manifold::Manifold& m, size_t* crossing = nullptr);
manifold::Manifold solidOf(const Mesh& mesh);
manifold::Manifold placed(const manifold::Manifold& m, const Frame& fr);

/** A mesh cut by a plane through o with axes u and v: its closed lines, in u and v. open: ends that met nothing. */
manifold::Polygons sliceOf(const Mesh& mesh, const V3& o, const V3& u, const V3& v, size_t* open = nullptr);

}  // namespace anvil::glass
