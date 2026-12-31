// The corners of a hollow rounded by a ball (Anvil 2.0): the hollow is where a ball of radius r
// can roll without touching the wall. So the wall grows in the corners, never thins, and on a
// flat or gently curved wall nothing changes.
//
// How deep a point then lies in the hollow is r less the way to the nearest place where the
// ball's middle fits. That is worked out point by point from the wall's own distance: exact, and
// only for the points beside the surface. (A level set grown and taken back in half grid steps,
// as it was done before, goes over its whole band again at every step: at Fine that was nearly
// all the work of a Classic Hollow.)
// Shared by the Wrap, Classic and Stepped Hollows.
#pragma once
#include <algorithm>
#include <array>
#include <cmath>
#include <optional>
#include <unordered_set>
#include <vector>

#include <openvdb/openvdb.h>
#include <openvdb/tools/MeshToVolume.h>
#include <openvdb/tools/VolumeToMesh.h>
#include <openvdb/tree/LeafManager.h>

#include "stoplong.h"

namespace anvil {

/** A point against the wall as it was: g above 0, in the open and that far from the wall; 0 or below, in it. */
struct WallSpot {
  double g;
  std::array<double, 3> up;  // the way g grows, and how fast
};

namespace rounding {
using P3 = std::array<double, 3>;
inline double dot(const P3& a, const P3& b) { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; }
inline P3 cross(const P3& a, const P3& b) { return {a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]}; }

/** Half spaces n . x >= b, and the point of all of them together that is nearest to the origin. */
struct Planes {
  static constexpr int kMost = 6;
  std::array<P3, kMost> n;
  std::array<double, kMost> b;
  int count = 0;
  void add(const P3& nn, double bb) {
    if (count == kMost) {  // (the oldest makes room)
      for (int i = 1; i < kMost; ++i) n[i - 1] = n[i], b[i - 1] = b[i];
      --count;
    }
    n[count] = nn, b[count++] = bb;
  }
  std::optional<P3> nearest() const {
    std::optional<P3> best;
    double least = INFINITY;
    const auto look = [&](const P3& y) {
      const double l = dot(y, y);
      if (!(l < least)) return;
      for (int i = 0; i < count; ++i)
        if (dot(n[i], y) < b[i] - 1e-7) return;
      least = l, best = y;
    };
    look({0, 0, 0});
    for (int i = 0; i < count; ++i) {
      const double ii = dot(n[i], n[i]);
      look({n[i][0] * b[i] / ii, n[i][1] * b[i] / ii, n[i][2] * b[i] / ii});
      for (int j = i + 1; j < count; ++j) {
        const double jj = dot(n[j], n[j]), ij = dot(n[i], n[j]), det = ii * jj - ij * ij;
        if (det < 1e-6 * ii * jj) continue;
        const double s = (b[i] * jj - b[j] * ij) / det, t = (b[j] * ii - b[i] * ij) / det;
        look({n[i][0] * s + n[j][0] * t, n[i][1] * s + n[j][1] * t, n[i][2] * s + n[j][2] * t});
        for (int k = j + 1; k < count; ++k) {
          const P3 jk = cross(n[j], n[k]), ki = cross(n[k], n[i]), ijx = cross(n[i], n[j]);
          const double d = dot(n[i], jk);
          if (std::fabs(d) < 1e-4) continue;
          look({(b[i] * jk[0] + b[j] * ki[0] + b[k] * ijx[0]) / d, (b[i] * jk[1] + b[j] * ki[1] + b[k] * ijx[1]) / d, (b[i] * jk[2] + b[j] * ki[2] + b[k] * ijx[2]) / d});
        }
      }
    }
    return best;
  }
};

/** From q on, to the nearest place to p where the ball fits: the wall round q taken as the flat faces it shows. */
template <class At>
std::optional<double> slide(const P3& p, P3 y, WallSpot q, double r, double most, double close, const At& at) {
  Planes planes;
  for (int turn = 0; turn < 8; ++turn) {
    if (dot(q.up, q.up) < 1e-12) return std::nullopt;
    planes.add(q.up, r - q.g + dot(q.up, y) - dot(q.up, p));
    const auto to = planes.nearest();
    if (!to) return std::nullopt;
    const double way = std::sqrt(dot(*to, *to));
    if (way > most) return way;  // (far enough: how far does not matter)
    y = {p[0] + (*to)[0], p[1] + (*to)[1], p[2] + (*to)[2]};
    q = at(y, way);
    if (q.g >= r - close) return way;
  }
  return std::nullopt;
}

}  // namespace rounding

/**
 * How deep p lies in the hollow once its corners are rounded by a ball of radius r; in the wall below 0,
 * down to -deep. here: how p itself lies; cell: the grid's. at(q, off) tells how another point lies, off from p.
 * otherwise() is asked where the faces beside p do not tell, as in a slot (BallGrid).
 */
template <class At, class Otherwise>
double depthRounded(const std::array<double, 3>& p, const WallSpot& here, double r, double cell, double deep, const At& at, const Otherwise& otherwise) {
  if (here.g >= r) return here.g;
  const double most = r + deep, close = 0.02 * cell, u2 = rounding::dot(here.up, here.up);
  if (u2 > 1e-12) {
    // straight away from the wall: does the ball fit there, nothing changes at p
    const double t = (r - here.g) / u2;
    const std::array<double, 3> y{p[0] + here.up[0] * t, p[1] + here.up[1] * t, p[2] + here.up[2] * t};
    const WallSpot q = at(y, std::sqrt(u2) * t);
    if (q.g >= r - close) return here.g;
    if (const auto way = rounding::slide(p, y, q, r, most, close, at)) return std::min(here.g, std::max(-deep, r - *way));
  }
  return std::min(here.g, otherwise());
}

/**
 * The points otherwise() was asked for, by the grid: how far the wall is; where that is the ball's radius its middle
 * can be; and how far those places are. Only round the blocks of eight points that hold such points. (To look for the
 * place of the ball all round each point by itself takes hours in a slot just too narrow for it.)
 */
class BallGrid {
 public:
  /** blocks: their first points. The wall's surface p, t, q is used up. inWall(coord): that point of the grid lies in the wall. */
  template <class InWall>
  BallGrid(const std::vector<openvdb::Coord>& blocks, std::vector<openvdb::Vec3s>& p, std::vector<openvdb::Vec3I>& t, std::vector<openvdb::Vec4I>& q, double r, double cell, const InWall& inWall) : r_(r) {
    if (blocks.empty()) return;
    std::unordered_set<openvdb::Coord> round;
    const int wide = int(std::ceil((2 * r + 6 * cell) / (8 * cell))) + 1;
    for (const openvdb::Coord& b : blocks)
      for (int i = -wide; i <= wide; ++i)
        for (int j = -wide; j <= wide; ++j)
          for (int k = -wide; k <= wide; ++k) round.insert(b.offsetBy(8 * i, 8 * j, 8 * k));
    const auto xf = openvdb::math::Transform::createLinearTransform(cell);
    const auto drop = [&](const auto& which) {
      const auto gone = [&](const auto& face) { return which(xf->worldToIndexCellCentered(openvdb::Vec3d(p[face[0]]))); };
      t.erase(std::remove_if(t.begin(), t.end(), gone), t.end());
      q.erase(std::remove_if(q.begin(), q.end(), gone), q.end());
    };
    const auto away = [&](const openvdb::Coord& c) { return !round.count(c & ~7); };
    StopVdb stop;
    const float band = float(r / cell + 6);
    drop(away);
    wallTo_ = openvdb::tools::meshToUnsignedDistanceField<openvdb::FloatGrid>(stop, *xf, p, t, q, band);
    stopPoint();
    openvdb::tree::LeafManager<openvdb::FloatTree> leaves(wallTo_->tree());
    eachLeaf(leaves, [&](openvdb::FloatTree::LeafNodeType& leaf) {
      for (auto it = leaf.beginValueOn(); it; ++it)
        if (inWall(it.getCoord())) it.setValue(-*it);
    });
    openvdb::tools::volumeToMesh(*wallTo_, p, t, q, r, 0.0);
    stopPoint();
    drop(away), drop(inWall);  // (where the band ends in the wall, no place)
    ballTo_ = openvdb::tools::meshToUnsignedDistanceField<openvdb::FloatGrid>(stop, *xf, p, t, q, band);
    stopPoint();
  }
  /** How deep a point of those blocks lies in the hollow; it lay g deep in it before. */
  double depth(const openvdb::Coord& c, double g) const {
    return wallTo_->tree().getValue(c) >= r_ ? g : std::min(g, r_ - double(ballTo_->tree().getValue(c)));
  }

 private:
  double r_;
  openvdb::FloatGrid::Ptr wallTo_, ballTo_;
};

}  // namespace anvil
