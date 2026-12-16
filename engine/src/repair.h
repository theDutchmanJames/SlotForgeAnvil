// What the Repair tools share (ported from src/geometry/repair.ts).
#pragma once
#include <cstdint>
#include <vector>

#include "rays.h"

namespace anvil {

// A speck: a part smaller than 1.5% of the car's diagonal.
constexpr double kSpeck = 0.015;
// A small hole: shorter around than 4% of the car's diagonal.
constexpr double kSmallHole = 0.04;

double diagonal(const std::vector<float>& pos);
double loopArea(const std::vector<double>& p, const std::vector<uint32_t>& loop);

/** A loose part: its triangles, the size of its box, and its open edges. */
struct PartInfo {
  int id;
  int triangles;
  double size[3];
  uint32_t open;
};
std::vector<PartInfo> partList(const std::vector<float>& pos, const std::vector<uint32_t>& idx, const std::vector<int32_t>& twins, std::vector<int32_t>& part);
double signedVolume(const std::vector<float>& p, const std::vector<uint32_t>& idx, const std::vector<uint32_t>& faces);
bool insideOut(const std::vector<float>& pos, const std::vector<uint32_t>& idx, const std::vector<uint32_t>& faces, bool closed, const RayCaster& cast, double eps);

}  // namespace anvil
