// What the user picked on the car, kept as places on it and never as triangle numbers: an earlier
// step may change every triangle, the car may grow or turn, and the step still finds its area.
//
// A step has it as marks, one after the other. Each adds to the area, or takes away from it (off):
//   at, r    a stroke of the brush: places on the body, and how wide it was
//   line     a line drawn round something on the screen, as a line in space
//   area     triangles in space, nine numbers each: One panel, single triangles, Grow, Shrink
// and with them
//   view, eye    which way he looked, and from where (eye: things further off looked smaller)
//   both         on the other side of the car as well (Mirror)
//   through      also what he could not see from there ("Only surfaces facing me" was off)
//   inside       not the outer skin (Protect the outside was on)
//   clip         only what lies on this side of a plane (the view was cut open)
//   rest         area only: everything but these triangles
#pragma once
#include <array>
#include <cstdint>
#include <functional>
#include <limits>
#include <memory>
#include <vector>

#include <manifold/common.h>
#include <nlohmann/json.hpp>

#include "mesh.h"
#include "tape.h"

namespace anvil {
namespace drawn {

using V3 = std::array<double, 3>;

/** One stroke, or one line. */
struct Mark {
  std::vector<V3> at;  // the brush's middles, or the line's corners
  double r = 0;        // 0: a line
  V3 view{0, 0, -1}, eye{0, 0, 0}, u{1, 0, 0}, v{0, 1, 0};
  std::vector<manifold::vec2> flat;
  manifold::vec2 lo{0, 0}, hi{0, 0};  // the line's box
  bool near1 = false, off = false, both = false;
  bool cut = false;  // there is a plane: what is not over it does not count
  V3 over{0, 0, 0};
  double from = 0;
  /** How far a place is inside of it. least: what is no more than this need not be exact. */
  double in(const V3& p, double least = -std::numeric_limits<double>::infinity()) const;
  double facing(const V3& c, const V3& n) const;
};

/** What was drawn for Raise or sink. */
struct Drawn {
  std::vector<Mark> marks;
  double edge = 0.05;  // a face looks at the user when it is turned no further from him than this
  std::function<bool(const V3&)> shade;  // a place on a part that he could not see, as something hangs over it
  static V3 across(const V3& p) { return {p[0], -p[1], p[2]}; }
  double in(const V3& p) const;
  bool looks(const V3& c, const V3& n) const;
};
/** What the step says of it. (Anything that is not right there: nothing, and the triangles count.) */
Drawn drawnIn(const nlohmann::json& params);
/** The triangles of the body that a drawing touches, facing out; none when they are small along its outline: then those the user saw in red say it well enough. */
std::vector<V3> touchedBy(const Mesh& mesh, bool turned, Drawn& drawn);

/** Does the step have an area at all? (Marks, or in an old project triangle numbers.) */
bool given(const nlohmann::json& params);

/** The body, cut along the outline of the area. */
struct Laid {
  Mesh mesh;
  std::vector<uint8_t> in;     // per triangle: 1 it belongs to the area, 2 it would, but it lies under the tape
  std::vector<uint32_t> from;  // per triangle: the one of the body it is, or is a part of
};
/** tape: what lies under it is never in the area; the cut goes along its edge. */
Laid lay(const Mesh& mesh, const nlohmann::json& params, const Tape& tape = {});

/** Marks that go together, as they were drawn: all from one view, all added or all taken away. The other side of the car (Mirror) has its own. */
struct Drawing {
  bool off = false, rest = false;
  std::vector<Mark> lines, strokes;
  std::vector<V3> area;  // triangles, three corners each
};
/** Everything that was drawn, in order. mesh: the body an old project's triangle numbers belong to. */
std::vector<Drawing> drawingsIn(const nlohmann::json& params, const Mesh& mesh);

/** The same asked of single places, for what lies on the body and is not made of its triangles. */
class Places {
 public:
  Places(const Mesh& mesh, const nlohmann::json& params);
  ~Places();
  /** The triangles of its marks that are triangles, one list for each such mark. */
  const std::vector<std::vector<uint8_t>>& areas() const;
  /** p: a place on the body, up: how it faces, on: whether it lies on that one of areas(). */
  bool has(const V3& p, const V3& up, const std::function<bool(size_t)>& on) const;

 private:
  struct Own;
  std::unique_ptr<Own> own_;
};

}  // namespace drawn
}  // namespace anvil
