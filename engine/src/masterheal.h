// The Master Hollow's clean finish (masterhollow.cpp): places where a body's surface
// still runs through itself, as the model came or as the exact cuts were rounded.
#pragma once
#include <manifold/manifold.h>

#include <cstdint>
#include <vector>

#include "mastergrid.h"
#include "mesh.h"

namespace anvil {
namespace master {

/** Pairs of triangles that cross or lie on each other (and triangles without size), and edges with more than two triangles. */
struct Trouble {
  size_t crossing = 0, crowded = 0;
  std::vector<Vec> spots;       // where
  std::vector<uint32_t> faces;  // the triangles that cross
};
Trouble troubleOf(const Mesh& m);

struct Healed {
  manifold::Manifold solid;
  int places = 0;  // spots made again
};
/** Every spot (half a wall across) where the surface crosses itself made again from what is inside and outside there. */
Healed healOnce(const manifold::Manifold& body, const Mesh& surface, const Trouble& trouble, double cell, double h, double shift);

/** The last hairline crossings: single corners moved or joined by hundredths. */
void untangle(Mesh& m, const Trouble& trouble, double reach);
/** After a cut: rounding the corners to the mesh's own precision can fold a hairline over its neighbour. Those that
 *  `before` did not have are untangled (no more than `most`); what the model had itself is left as it is. */
void cleanCut(Mesh& m, const Mesh& before, size_t most = 200);

}  // namespace master
}  // namespace anvil
