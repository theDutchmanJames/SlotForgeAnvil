// The chassis under the car, for everything that measures against it (clearance.cpp, makeroom.cpp).
//
// Its numbers (tyres, guide, deck) come with each question. Its file is sent once, as the mesh of the
// question "chassiskeep" with an id, and kept here by that id with its parts on it; after that a question
// only says where it stands, so moving the chassis sends nothing. Of an id that is not here any more
// the answer is {"gone": true}, and it is sent again.
#pragma once
#include <array>
#include <cmath>
#include <memory>
#include <string>
#include <vector>

#include <nlohmann/json.hpp>

#include "mesh.h"
#include "winding.h"

namespace anvil {

struct QueryOut;

namespace chassis {

using P3 = std::array<double, 3>;
struct Tri {
  P3 p[3];
};

inline P3 plus(const P3& a, const P3& b, double s = 1) { return {a[0] + b[0] * s, a[1] + b[1] * s, a[2] + b[2] * s}; }
inline P3 less(const P3& a, const P3& b) { return {a[0] - b[0], a[1] - b[1], a[2] - b[2]}; }
inline double dot(const P3& a, const P3& b) { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; }
inline P3 cross(const P3& a, const P3& b) { return {a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]}; }
inline P3 middle(const Tri& t) { return {(t.p[0][0] + t.p[1][0] + t.p[2][0]) / 3, (t.p[0][1] + t.p[1][1] + t.p[2][1]) / 3, (t.p[0][2] + t.p[1][2] + t.p[2][2]) / 3}; }
inline Tri lifted(Tri t, double z) {
  for (P3& p : t.p) p[2] += z;
  return t;
}
inline Tri triOf(const Mesh& m, size_t f) {
  Tri t;
  for (int k = 0; k < 3; ++k)
    for (int c = 0; c < 3; ++c) t.p[k][c] = m.pos[size_t(m.idx[f * 3 + k]) * 3 + c];
  return t;
}

/** The point of a triangle nearest to p. */
P3 nearestOn(const Tri& t, const P3& p);
double pointTri(const P3& p, const Tri& t);
/** The least distance between two triangles; 0 when they cross. */
double triTri(const Tri& a, const Tri& b);

/** A box, and how far a triangle's box lies from it (squared). */
struct Box {
  P3 lo{1e30, 1e30, 1e30}, hi{-1e30, -1e30, -1e30};
  void add(const P3& p);
  void add(const Box& b);
  double apart2(const Box& b) const;
  bool meets(const Box& b, double reach) const;
};
Box boxOf(const Tri& t);

/** The triangles of a mesh in a tree of boxes. */
class TriTree {
 public:
  explicit TriTree(const Mesh& mesh);
  struct Near {
    double d = 1e30;
    uint32_t face = 0;
    P3 at{};
  };
  /** The nearest point of the surface to p, as far as limit; none: d stays limit. */
  Near nearest(const P3& p, double limit = 1e30) const;
  /** The least distance from the surface to a triangle, as far as limit. It stops at the first one under enough. */
  Near nearest(const Tri& t, double limit, double enough) const;
  const Tri& tri(uint32_t face) const { return tris_[slot_[face]]; }
  const Box& box() const { return nodes_[0].box; }

 private:
  struct Node {
    Box box;
    uint32_t start, count, left, right;  // count 0: inner
  };
  std::vector<Tri> tris_;       // in the order of the leaves
  std::vector<uint32_t> face_;  // their numbers in the mesh
  std::vector<uint32_t> slot_;  // and back
  std::vector<Node> nodes_;
  uint32_t build(uint32_t start, uint32_t count, std::vector<uint32_t>& order, const std::vector<Tri>& all);
  template <class Leaf>
  void search(const Box& from, double& limit2, const Leaf& leaf) const;
};

/** The chassis's file where it stands on the car. */
struct Placed {
  Mesh mesh;
  TriTree tree;
  WindingNumber winding;
  std::vector<P3> parts;  // a corner of every loose part of it
  explicit Placed(Mesh m);
  /** (Also of a file whose triangles are turned inside out.) */
  bool inside(const P3& p) const { return std::fabs(winding.at(p)) > 0.5; }
};

/** What of the chassis has a simple shape. All are rounded shapes without dents, so the distance to them (below 0 inside) has one lowest place on a triangle. */
struct Shape {
  enum Kind { kTyre, kGuide, kDeck } kind = kTyre;
  std::string key;
  bool front = false;
  double x = 0, y = 0, z = 0, r = 0, half = 0;  // tyre: its middle, radius and half its width; guide: middle, radius and top (z)
  double x0 = 0, x1 = 0;                        // deck: from, to; half its width; top (z)
  /** The distance at p, and its slope. */
  double at(const P3& p, P3* slope = nullptr) const;
  Box box(double below) const;
};
/**
 * The least distance of a shape to a triangle, right to 0.001 mm, and where. What is not under limit is
 * given as limit or more; it stops at the first place under enough.
 */
double nearestOn(const Shape& s, const Tri& t, double limit, double enough = -1e30, P3* where = nullptr);

/** The whole chassis, as a question or a step describes it. */
struct Chassis {
  std::vector<Shape> shapes;             // tyres, guide, and the deck when there is no file
  std::shared_ptr<const Placed> file;    // null: none
  bool gone = false;                     // its file is not kept here any more
  double gap = 0.5;
  // Where posts and tabs meet the chassis: left out for its deck and its file.
  struct Spot {
    double x, y, r;
  };
  struct Tab {
    double x, half;
    int side;
  };
  std::vector<Spot> spots;
  std::vector<Tab> tabs;
  bool meant(double x, double y) const;
  /** 0: nothing of the triangle is left out, 2: all of it, 1: a part. */
  int meant(const Tri& t) const;
};
/** params: ground, gap, tyres [{key, pair, x, y, z, r, half}], guide {x, y, r, top}, deck {x0, x1, half, top}, file {id, at, flip, k}, spots, tabs. */
Chassis chassisOf(const nlohmann::json& params);

}  // namespace chassis

/** The chassis's file, to be kept: the mesh as it lies in its own frame. params: id. */
QueryOut chassisKeep(const Mesh& mesh, const nlohmann::json& params);

}  // namespace anvil
