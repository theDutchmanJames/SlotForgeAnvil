// Ray casting for the tools that look along lines (ported from
// src/geometry/rays.ts). A tree of boxes finds the triangles a ray may hit;
// each is tested with three.js's watertight ray/triangle test, worked out
// exactly as three.js does, so the distances are the old code's to the last bit.
#pragma once
#include <array>
#include <cstddef>
#include <cstdint>
#include <limits>
#include <vector>

namespace anvil {

using Vec3 = std::array<double, 3>;

class RayCaster {
 public:
  RayCaster(const std::vector<float>& pos, const std::vector<uint32_t>& idx);
  /** Distance to the first surface along dir (either side of it), or infinity: rays.ts rayCaster. */
  double first(const Vec3& origin, const Vec3& dir) const;
  /** As first, with the hit triangle (-1 when none) and how its winding faces the ray: rays.ts rayCasterFacing. */
  struct Hit {
    double t = std::numeric_limits<double>::infinity();
    int face = -1;
  };
  Hit firstHit(const Vec3& origin, const Vec3& dir) const;
  /** Whether the ray meets any surface at all (stops at the first one found): firstHit(...).face >= 0, faster. */
  bool anyHit(const Vec3& origin, const Vec3& dir) const;

 private:
  struct Node {
    float lo[3], hi[3];
    uint32_t start, count;  // leaf: triangles order[start .. start+count)
    uint32_t left, right;   // inner: children (count == 0)
  };
  const std::vector<float>& pos_;
  const std::vector<uint32_t>& idx_;
  std::vector<uint32_t> order_;
  std::vector<Node> nodes_;
  uint32_t build(uint32_t start, uint32_t count, std::vector<float>& centres);
  double triangle(uint32_t f, const Vec3& o, const Vec3& d) const;
};

/** A triangle's centre, unit normal (valid only when area > 0) and area: rays.ts faceFrame. */
struct FaceFrame {
  Vec3 centre;
  Vec3 normal;
  bool hasNormal;
  double area;
};
FaceFrame faceFrame(const std::vector<float>& pos, const std::vector<uint32_t>& idx, uint32_t f);

/** Spread samples over a list without randomness: rays.ts sampleFaces. */
std::vector<uint32_t> sampleFaces(const std::vector<uint32_t>& faces, size_t count);

}  // namespace anvil
