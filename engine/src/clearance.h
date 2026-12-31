// The body measured against the chassis (chassisbody.h), surface to surface: shared by the
// question (clearance.cpp), the tyres that fit (tyrefit.cpp) and Make room (makeroom.cpp).
#pragma once
#include <vector>

#include "chassisbody.h"
#include "mesh.h"

namespace anvil {
namespace chassis {

/** Closer to the gap than this is right on its edge (a cut made to it): fine. */
constexpr double kEdge = 0.01;

/** The loose parts of the body, corners at the same place joined. */
struct Loose {
  std::vector<int32_t> part;  // per triangle
  std::vector<Box> box;       // per part
  std::vector<P3> corner;     // per part: one of its corners
  explicit Loose(const Mesh& body);
};
/** The model's own wheels: parts of the body that lie wholly in the room of a tyre. One flag per triangle. */
std::vector<uint8_t> ownWheels(const Loose& loose, const Chassis& c);

/** The triangles of the body, without the wheels, that come within reach of a box. */
std::vector<uint32_t> facesNear(const Mesh& body, const std::vector<uint8_t>& leave, const Box& box, double reach);

/** Triangles as they are measured: whole, or cut fine where a part of one is left out. */
struct Piece {
  Tri t;
  uint32_t face;
};
std::vector<Piece> piecesOf(const Mesh& body, const std::vector<uint32_t>& faces, const Chassis* leaveOut);

/** What has to stay clear of what. */
struct Pair {
  const std::vector<Piece>* body;
  const Shape* shape;   // one of the two
  const Placed* file;
};
/**
 * How far the body must go up from `from` until everything is at least `room` apart. Right to 0.001 mm:
 * how high a triangle has to go to be free of another is one stretch, so the end of every stretch that
 * is in the way is a height below which it cannot be free.
 */
double liftOf(const std::vector<Pair>& pairs, double from, double room);

}  // namespace chassis
}  // namespace anvil
