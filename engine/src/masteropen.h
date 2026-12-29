// The openings of a car body, found by themselves: the windows for every panel, and the Master Hollow's
// arches and lower edge (masteropen.cpp).
#pragma once
#include <array>
#include <cstdint>
#include <nlohmann/json.hpp>
#include <string>
#include <vector>

#include "mesh.h"
#include "queries.h"
#include "windowfind.h"

namespace anvil {

/** A window. A point of it: o + u x + v y + d z, d looking into the car; u x v = -d (seen from outside, u to the right, v up). */
struct MasterWindow {
  std::string id;            // stays the same from run to run: "screen", "rear", "side1+", ...
  std::string name;          // for the panel
  std::string side;          // "front", "back", "left", "right", "top"
  bool open = false;         // the model has a hole here (else a pane)
  bool sure = true;          // unsure: told, not opened by itself
  std::string why;           // why it is unsure, one plain sentence
  bool wanted = true;        // to be opened: sure (or ticked) and not unticked
  std::array<double, 3> o{0, 0, 0}, u{1, 0, 0}, v{0, 0, 1}, d{0, 1, 0};
  std::vector<std::array<double, 2>> poly;  // the outline (x, y), counter-clockwise, about 0.25 mm apart
  std::vector<double> pane;   // per point: the depth z of the pane there (a hole: of the skin round it); wipers ignored, evened out
  std::vector<double> frame;  // per point: the depth z of the skin just outside it
  double out = 0, in = 0;     // a cutter from z = -out to z = in goes through frame and pane, and meets nothing else
  double grow = 0;            // cut this much wider than poly (a hole: takes the model's own rim along; a pane: 0)
  double area = 0;            // mm2
  Mesh sheet;                 // open windows: a thin sheet over the hole, facing out, a little past its edge
};

/** A wheel arch on one side. */
struct MasterArch {
  std::string id;     // "front+", "front-", "rear+", "rear-"
  std::string name;
  int side = 1;       // 1: +y, -1: -y
  bool sure = true;
  std::string why;
  bool wanted = true;
  std::vector<std::array<double, 2>> poly;  // (x, z), counter-clockwise in x, z; closed below the lower edge
  std::vector<double> skin;                 // per point: side * y of the car's skin beside it
  double x = 0, z = 0, radius = 0;          // the circle that fits the arch
  double inner = 0;   // side * y from which the car's skin round the arch lies further out: the cutter runs from here outwards
  double outer = 0;   // side * y of the outermost skin round it
  double grow = 0;
  double edge = 1;    // the part of its edge that is surely the car's own
  bool axle = false;  // the model has a wheel, an axle end or a stub in it
  Mesh sheet;         // over the arch, flush with the skin round it
};

/** A thing that hangs below the lower edge (an exhaust): the cut goes round it. */
struct MasterHanging {
  std::array<double, 3> lo{0, 0, 0}, hi{0, 0, 0};
};

struct MasterEdge {
  double z = 0;       // the height of the cut
  bool given = false; // the user's own
  double lowest = 0;  // the lowest of the whole model
  std::vector<std::array<double, 2>> own;  // the model's own lower edge along the car (x, z)
  std::vector<MasterHanging> hanging;
};

struct MasterOpenings {
  std::vector<MasterWindow> windows;
  std::vector<MasterArch> arches;
  MasterEdge edge;
  std::vector<uint8_t> wheels;     // per triangle of the model: 1 where it is a wheel (a part of its own); empty: none
  std::vector<std::string> notes;  // plain sentences for the panel
  nlohmann::json strips = nlohmann::json::array(), kept = nlohmann::json::array();  // as windowset gives them
  double usualStrip = 0;           // the starting value of strip for this car, in its own mm
  nlohmann::json log;              // params.log: every candidate looked at
};

/** The nose points to -x, z is up. params: openWindows, openArches, windowsOff [], archesOff [], windowsOn [], archesOn []
 *  (unsure ones to open all the same), edgeAt, strip (a strip in a window slimmer than this goes with the glass; absent: 0.7 on a car of 128 mm),
 *  keepStrips [] (strips that stay all the same, by id), log. Nothing here depends on the wall. */
MasterOpenings masterOpenings(const Mesh& mesh, const nlohmann::json& params);
/** "masteropenings": the same for the panel. */
QueryOut masterOpeningsQuery(const Mesh& mesh, const nlohmann::json& params);
/** "windowset": every window of the car for the Windows panel, by the same finder. params: least (the smallest other shape, mm), strip (as above).
 *  keepStrips (as above). windows [an edge as tellEdge gives it, with id, role, side, name, sure, why, twin, slope, glass {v, t}], openCar, missing,
 *  notes, others [the same for shapes that are no windows], strips [{id, windows, width, points, sides, normal, glass}: they go with the glass],
 *  kept [strips that stay, the same], usual {strip, guessPillar: the starting values in mm for this car}, guesses [suggested windows for the
 *  places in missing, the same as in windows, with guess: true and an id guess-...: only to show, never opened by themselves].
 *  For these: guessPillar (mm, what stays standing between two windows), guessSides (windows a side: 1, 2, 3; 0: by itself). */
QueryOut windowSet(const Mesh& mesh, const nlohmann::json& params);
/** "lampset": {lamps} (lampfind.cpp). Each as an edge (tellEdge) with hollow (it is a hollow or a hole on the model already), id, twin, side (left, right,
 *  centre), role (headlamp, taillamp; frontlamp, rearlamp for a small one: name says what), name, sure, why (when not sure) and
 *  edges: other outlines there, each with what: wider, narrower, whole (with the part beside it). */
QueryOut lampSet(const Mesh& mesh, const nlohmann::json& params);
/** "picturecheck", for the tests: what depthview.h and flatgrid.h promise, on this body. Pictures of it from all sides (params: rounds, seed), every
 *  spot against its own ray, and as many grids against the plain way to do them (windowfind.cpp).
 *  {spots, hits, edges: spots right on the edge of a triangle, wrong, grids, gridsWrong}; wrong and gridsWrong are to be 0. */
QueryOut pictureCheck(const Mesh& mesh, const nlohmann::json& params);
/** One edge from a click: its role, name, side and slope by the same rule (and its id when it was found before). */
nlohmann::json placeOf(const Mesh& mesh, const PictureCaster& cast, const WindowEdge& e);

}  // namespace anvil
