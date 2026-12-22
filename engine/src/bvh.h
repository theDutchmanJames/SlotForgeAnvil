// three-mesh-bvh's MeshBVH (0.9.18, default options: centre split, leaves of
// 10, depth 40), built exactly as the library builds it: the same 32-bit float
// boxes, the same Hoare partition (which reorders the triangles) and the same
// visiting order. Searches whose answer depends on the tree (which of two equal
// candidates wins, which boxes are passed over) then give the old code's answer.
#pragma once
#include <array>
#include <cmath>
#include <cstdint>
#include <optional>
#include <vector>

namespace anvil {

class MeshBVH {
 public:
  MeshBVH(const std::vector<float>& pos, const std::vector<uint32_t>& idx);

  struct ClosestHit {
    std::array<double, 3> point;
    double distance;
    uint32_t face;  // in the tree's own (reordered) triangle order
  };
  /** closestPointToPoint(point, target, 0, maxThreshold), as three-mesh-bvh answers it. */
  std::optional<ClosestHit> closestPointToPoint(const std::array<double, 3>& point, double maxThreshold = INFINITY) const;
  /** A hit's triangle, as its three corners (in the mesh's own winding). */
  std::array<uint32_t, 3> corners(uint32_t face) const { return {index_[size_t(face) * 3], index_[size_t(face) * 3 + 1], index_[size_t(face) * 3 + 2]}; }

 private:
  struct Node {
    float box[6];  // min xyz, max xyz
    bool leaf;
    uint32_t offset, count;  // leaf: triangles
    uint32_t right;          // inner: the right child (the left one follows the node)
  };
  const std::vector<float>& pos_;
  std::vector<uint32_t> index_;  // the tree's own copy of the triangles, reordered by the build
  std::vector<Node> nodes_;
  void build(std::vector<float>& bounds, uint32_t offset, uint32_t count, int depth, const float* nodeBounds, const float* centroidBounds);
};

}  // namespace anvil
