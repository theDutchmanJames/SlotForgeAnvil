// The winding number of a surface around a point (Barill et al. 2018, "Fast
// winding numbers for soups and clouds"): about 1 inside a closed body, 0
// outside, and in between near holes, so holes, cracks, doubled and
// overlapping parts barely sway it. Far-off groups of triangles count as one
// (a dipole at their middle); near ones exactly (their solid angle).
#pragma once
#include <array>
#include <cstdint>
#include <vector>

namespace anvil {

class WindingNumber {
 public:
  WindingNumber(const std::vector<float>& pos, const std::vector<uint32_t>& idx, double accuracy = 2.0);
  /** The winding number at q; safe to call from many threads at once. */
  double at(const std::array<double, 3>& q) const;

 private:
  struct Node {
    double centre[3];  // area-weighted middle of the triangles
    double normal[3];  // the triangles' summed area vectors (half the cross products)
    double radius;     // reach of the triangles from the middle
    uint32_t start, count, left, right;  // leaf: order[start .. start+count); inner: children
  };
  const std::vector<float>& pos_;
  const std::vector<uint32_t>& idx_;
  std::vector<uint32_t> order_;
  std::vector<Node> nodes_;
  double beta_;
  uint32_t build(uint32_t start, uint32_t count, std::vector<double>& centres);
};

}  // namespace anvil
