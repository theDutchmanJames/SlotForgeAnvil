// Masking tape for tools that cut solids: a solid that really covers each spot, what was
// under the tape put back after a tool that makes the whole body anew, and how much a tool
// that moves the surface may move it near the tape. (tape.h: the spots themselves.)
#pragma once
#include <string>
#include <vector>

#include <manifold/manifold.h>

#include "mesh.h"
#include "tape.h"

namespace anvil {

/**
 * Every spot as a many-sided ball that holds its true ball wholly inside it (a plain ball of
 * flat sides lies inside the true one, and leaves a sliver under the tape to be cut). It
 * reaches at most 0.04 mm further; only when the radii of all spots together come to more
 * than 4500 mm it is more, in proportion (301 spots of 30 mm: 0.07 mm). near: only the spots that come
 * near one of these boxes; empty: all of them.
 */
manifold::Manifold tapeSolid(const Tape& tape, const std::vector<manifold::Box>& near = {});

struct PutBack {
  Mesh mesh;
  int spots = 0;     // spots where something had changed, and was put back
  std::string why;   // not empty: it could not be done, mesh is as it was given, and this says why
};
/** What the body had under the tape, put back into what a tool made of it. */
PutBack putBackUnderTape(const Mesh& before, const Mesh& after, const Tape& tape);

/** How far a tool may move a point: 0 under the tape, 1 from `ease` mm beside it on, smooth between. */
double tapeHold(const Tape& tape, const manifold::vec3& p, double ease);
/** The same for many points, made ready once. */
class TapeHold {
 public:
  TapeHold(const Tape& tape, double ease);
  double at(double x, double y, double z) const;

 private:
  double ease_ = 0;
  Tape spots_;  // by their left edge
  double widest_ = 0;
};
/** After a tool that only moved corners (the same corners in the same order): those under the tape back where they were, those beside it part of the way. */
void holdTaped(const Mesh& before, Mesh& after, const Tape& tape, double ease = 0);

}  // namespace anvil
