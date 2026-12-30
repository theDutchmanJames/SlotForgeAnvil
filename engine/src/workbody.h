// A body as something every cut can be made in exactly, closed or not.
//
// A body with open rings (an underside that is open, a missing triangle, a single
// skin) gets a lid on each ring, only for as long as the work takes. The lids go into
// the solid under a name of their own, the cuts are made exactly, and finish() takes
// the lids away again. Every triangle a cut did not reach comes back as it was: the
// same corners to the last bit, the same order, the same way round. (One exception: where
// triangles without height lie close beside a cut, the surface there can come back divided
// into other triangles, on the same corners.)
//
// A lid is a guess of the missing shape, only while the work takes. Rims that have the
// body's material between them get one lid, whatever the wall's thickness. When rims do
// not fit each other, or it is not clear what is solid, Body::notes says so.
//
//   const work::Body body = work::bodyOf(mesh);
//   if (!body.ok()) throw StepError(body.why);
//   work::Change c;
//   c.through.push_back({plug, "Window 3"});
//   work::Done d = work::applyChange(body, c, tape);
//
// Two rules for whoever works on body.solid himself:
//   - never call AsOriginal on it, or on anything made from it: that wipes the names;
//   - Simplify keeps the names but moves corners all over the body. finish() clears
//     the hairlines a cut leaves, and only those.
#pragma once
#include <cstdint>
#include <memory>
#include <optional>
#include <string>
#include <vector>

#include <manifold/manifold.h>

#include "mesh.h"
#include "tape.h"

namespace anvil {
namespace work {

/**
 * Wall: there is material behind the surface, so a cut leaves a face.
 * Skin: one surface with air behind it, shut by a wide lid. A cut's own faces would hang
 * in the air there. A solid model with its whole underside open is the same mesh to a
 * computer and counts as a skin too: notes says that it was cut as a skin, and
 * Options::force says otherwise.
 */
enum class Kind : uint8_t { Wall, Skin };

struct Options {
  double flat = 1e-3;         // mm: a ring this flat is shut in its own plane
  std::optional<Kind> force;  // what every piece is, when the user knows better
};

/** One closed piece of the body, its lids with it. */
struct Piece {
  double volume = 0;   // below 0: a hollow inside another piece
  double area = 0;     // of its own surface
  double lids = 0;     // of its lids
  Kind kind = Kind::Wall;
  bool aside = false;  // a flat sheet with nothing inside: kept as it is, never cut
};

struct Body {
  manifold::Manifold solid;
  std::string why;      // not empty: no solid could be made, and this says why
  bool closed = false;  // it had no open rings
  bool turned = false;  // it was inside out; finish() turns it back
  int rings = 0;        // open rings that got a lid
  int misfits = 0;      // triangles that faced the other way than their neighbours (kept so)
  double lidArea = 0;
  std::vector<Piece> pieces;
  std::vector<std::string> notes;  // for the user, in plain words
  uint32_t bodyId = 0, lidId = 0;  // the names in solid; lidId 0: no lids
  bool ok() const { return why.empty(); }
  bool anySkin() const;
  /** Is there material behind the surface nearest to this point? */
  Kind kindAt(const manifold::vec3& p) const;

  // What finish() needs to put things back.
  const Mesh* mesh = nullptr;     // the user's own mesh: it has to outlive this
  std::vector<int32_t> pieceOf;   // per triangle of the mesh, -1 for one without size
  std::vector<uint8_t> flipped;   // per triangle: turned for the solid
  std::vector<uint32_t> folded;   // triangles that lie on each other and so are not in solid
};

/** The body as a solid. Never throws and never makes up a shape: without a solid, why says what is wrong. */
Body bodyOf(const Mesh& mesh, const Options& options = {});

/** A cut or an added part, with the name the user knows it by. */
struct Named {
  manifold::Manifold solid;
  std::string name;
  manifold::Manifold free = {};  // where tape does not count for it, as there is nothing under it: an opening that is closed
};

struct Change {
  std::vector<Named> adds;     // joined to a wall; on a skin a piece of its own
  std::vector<Named> pockets;  // cut away; the faces they leave stay, on a skin too
  std::vector<Named> through;  // cut away; the faces they leave go on a skin
  std::vector<Named> last;     // cut after everything else, as through
  bool cutsFirst = false;      // cut, then add
  bool openCut = false;        // no face at all where something was cut
  double tidy = 1e-3;          // mm: the tools themselves simplified this much first (0: not at all)
};

struct FinishOptions {
  std::vector<uint32_t> airy;  // names of tools whose faces go on a skin
  std::vector<uint32_t> parts;  // names of added parts: told in Done::apart when they hold on to nothing
  std::vector<uint32_t> bound;  // of those, the ones that go when they hold on to nothing
  bool openCut = false;        // every face that is not the body's own goes
  double crumb = 1.0;          // mm3: smaller pieces a cut left loose go
  double clean = 1e-3;         // mm: hairlines along the cuts up to this are cleared; 0: none
};

/** A part of the body that hung on to the rest and is loose after the work. */
struct Bit {
  manifold::Box box;
  double volume = 0;
  std::vector<uint32_t> by;  // names of the tools that left a face on it
};

struct Done {
  Mesh mesh;
  std::vector<int32_t> from;  // per triangle: the body's own triangle it is, or is a part of; -1: new
  int crumbs = 0;             // loose bits that went
  int cleaned = 0;            // hairlines cleared along the cuts
  size_t untouched = 0;       // triangles that are exactly as they were
  std::vector<uint32_t> met;    // names of the tools that left a face
  std::vector<uint32_t> apart;  // names of added parts that hold on to nothing
  std::vector<Bit> bits;        // loose now, larger than a crumb and so still there (applyChange says it in notes)
  std::vector<std::string> missed;  // tools that met nothing, or lay wholly under the tape
  std::vector<std::string> loose;   // added parts that do not hold on to the body
  std::vector<std::string> notes;   // for the user, in plain words
};

/** The change made exactly, nothing under the tape touched, the lids off again. */
Done applyChange(const Body& body, const Change& change, const Tape& tape = {});

struct Halves {
  manifold::Manifold in, rest;  // both for finish()
  uint32_t cutId = 0;           // the name of the faces the cut left (FinishOptions::airy, when a skin has to stay open)
  int scraps = 0;               // taped bits that no longer hung on to anything: they went to rest
  bool over = false;            // taped wall that stays outside the side that is kept,
  manifold::Box overAt;         // and where
};
/**
 * The body parted: what lies in `side`, and the rest. The faces the cut leaves are `side`'s own.
 * keepTaped: taped wall that still hangs on to the kept side stays with it. Without that the
 * cut goes straight through the tape, so that two halves can always come apart.
 */
Halves divide(const Body& body, const manifold::Manifold& side, const Tape& tape = {}, bool keepTaped = false);

/** A solid made from body.solid as a mesh: lids off, loose bits gone, everything else as it was. */
Done finish(const Body& body, const manifold::Manifold& solid, const FinishOptions& options = {});
/** The same for a solid made from several bodies. The first one's triangles keep their order and numbers. */
Done finish(const std::vector<const Body*>& bodies, const manifold::Manifold& solid, const FinishOptions& options = {});

/**
 * After corners were moved: those an edge apart that fell into one place are made one, and the triangles between
 * them go. Two that no edge joins, as on both sides of a slit, are put a hair apart again: in a file they would be one.
 * from: something per triangle, kept in step.
 */
void partOrJoin(Mesh& m, std::vector<int32_t>& from);

}  // namespace work
}  // namespace anvil
