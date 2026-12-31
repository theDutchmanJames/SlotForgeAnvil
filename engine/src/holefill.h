// Closing a hole so it looks like it was never there (Anvil 2.0; after Liepa,
// "Filling holes in meshes", 2003):
// 1. the outline triangulated the way that bends least (no slivers),
// 2. triangles added and evened out until they are the size of those round
//    the hole,
// 3. the patch's shape solved so it carries the surrounding surface's curve
//    across (no crease at the rim), or a soap film, or left flat.
#pragma once
#include <array>
#include <cstdint>
#include <string>
#include <vector>

namespace anvil {

struct HoleOptions {
  enum class Shape { Flat, Soft, Smooth } shape = Shape::Smooth;
  double density = 1;  // triangle size against the surroundings' (bigger: coarser)
  bool guard = true;   // a smooth patch that strays far from the soft one falls back to it
};

/** shape: "flat" | "soft" | "smooth"; density: "coarse" | "match" | "fine". */
HoleOptions holeOptions(const std::string& shape, const std::string& density);

/**
 * Fills holes in a mesh one after another. pos (doubles) and idx grow with each
 * patch; later holes see earlier patches as surface.
 */
class HoleFiller {
 public:
  HoleFiller(std::vector<double>& pos, std::vector<uint32_t>& idx);
  /** loop: corners in the order a patch runs (boundaryLoops). Returns the triangles added. */
  size_t fill(const std::vector<uint32_t>& loop, const HoleOptions& opts);
  /** Holes whose smooth patch strayed and that kept the soft one; the largest stray against hole size. */
  int fellBack = 0;
  double worstStray = 0;

 private:
  std::vector<double>& pos_;
  std::vector<uint32_t>& idx_;
  std::vector<std::vector<uint32_t>> vf_;  // faces round each corner
  void addFace(uint32_t a, uint32_t b, uint32_t c);
  std::vector<uint32_t> neighbours(uint32_t v) const;
  /** Beyond a corner of the rim: how the surface faces there, and its share of the area. */
  struct Beyond {
    std::array<double, 3> facing{0, 0, 0};
    double area = 0;
  };
  std::vector<Beyond> beyondRim(const std::vector<uint32_t>& loop, size_t added) const;
  std::array<double, 3> P(uint32_t v) const { return {pos_[size_t(v) * 3], pos_[size_t(v) * 3 + 1], pos_[size_t(v) * 3 + 2]}; }
};

}  // namespace anvil
