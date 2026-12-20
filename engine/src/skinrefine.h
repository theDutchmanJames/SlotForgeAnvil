// Edges of the outside laid on the original (Anvil 2.0): the Hollows that rebuild
// their surface from a field put its outer corners back on the model, then split
// every edge whose middle lies off the model and put the new corner on it, a few
// rounds, so creases, panel lines and curved panels come back true. Shared by the
// Wrap and Scan Hollows.
#pragma once
#include <tbb/parallel_for.h>

#include <algorithm>
#include <array>
#include <cstdint>
#include <unordered_map>
#include <vector>

#include "mesh.h"

namespace anvil {

// closest(p, maxDistance) -> optional hit with .distance and .point (as MeshBVH's).
// moved: one flag per corner, set for the corners already on the original; grows
// with the corners added. Returns the corners added per round.
template <class Closest>
std::vector<size_t> refineOntoSkin(Mesh& m, std::vector<uint8_t>& moved, Closest closest, double reach, double fine, int rounds) {
  const auto ekey = [](uint32_t a, uint32_t b) { return a < b ? (uint64_t(a) << 32) | b : (uint64_t(b) << 32) | a; };
  std::vector<size_t> addedPer;
  for (int round = 0; round < rounds && fine > 0; ++round) {
    const size_t NF = m.faceCount();
    std::vector<uint64_t> want;
    for (size_t f = 0; f < NF; ++f) {
      const uint32_t* t = &m.idx[f * 3];
      if (!moved[t[0]] || !moved[t[1]] || !moved[t[2]]) continue;
      for (int k = 0; k < 3; ++k) want.push_back(ekey(t[k], t[(k + 1) % 3]));
    }
    std::sort(want.begin(), want.end());
    want.erase(std::unique(want.begin(), want.end()), want.end());
    std::vector<std::array<float, 3>> at(want.size());
    std::vector<uint8_t> split(want.size(), 0);
    tbb::parallel_for(size_t(0), want.size(), [&](size_t e) {
      const uint32_t a = uint32_t(want[e] >> 32), b = uint32_t(want[e] & 0xffffffffu);
      const std::array<double, 3> p{(double(m.pos[a * 3]) + m.pos[b * 3]) / 2, (double(m.pos[a * 3 + 1]) + m.pos[b * 3 + 1]) / 2, (double(m.pos[a * 3 + 2]) + m.pos[b * 3 + 2]) / 2};
      const auto hit = closest(p, reach);
      if (!hit || hit->distance <= fine) return;
      split[e] = 1;
      at[e] = {float(hit->point[0]), float(hit->point[1]), float(hit->point[2])};
    });
    std::unordered_map<uint64_t, uint32_t> mid;
    size_t added = 0;
    for (size_t e = 0; e < want.size(); ++e) {
      if (!split[e]) continue;
      mid[want[e]] = uint32_t(m.pos.size() / 3);
      m.pos.insert(m.pos.end(), {at[e][0], at[e][1], at[e][2]});
      moved.push_back(1);
      ++added;
    }
    addedPer.push_back(added);
    if (!added) break;
    std::vector<uint32_t> nidx;
    nidx.reserve(m.idx.size() + added * 6);
    for (size_t f = 0; f < NF; ++f) {
      const uint32_t t[3] = {m.idx[f * 3], m.idx[f * 3 + 1], m.idx[f * 3 + 2]};
      uint32_t mv[3];
      int n = 0;
      for (int k = 0; k < 3; ++k) {
        const auto it = mid.find(ekey(t[k], t[(k + 1) % 3]));
        mv[k] = it == mid.end() ? UINT32_MAX : it->second;
        n += it != mid.end();
      }
      if (!n) {
        nidx.insert(nidx.end(), {t[0], t[1], t[2]});
      } else if (n == 3) {
        nidx.insert(nidx.end(), {t[0], mv[0], mv[2], mv[0], t[1], mv[1], mv[2], mv[1], t[2], mv[0], mv[1], mv[2]});
      } else if (n == 1) {
        const int k = mv[0] != UINT32_MAX ? 0 : mv[1] != UINT32_MAX ? 1 : 2;
        const uint32_t A = t[k], B = t[(k + 1) % 3], C = t[(k + 2) % 3], M = mv[k];
        nidx.insert(nidx.end(), {A, M, C, M, B, C});
      } else {
        const int k = mv[0] == UINT32_MAX ? 0 : mv[1] == UINT32_MAX ? 1 : 2;  // the edge not split: t[k] -> t[k+1]
        const uint32_t A = t[k], B = t[(k + 1) % 3], C = t[(k + 2) % 3], MB = mv[(k + 1) % 3], MC = mv[(k + 2) % 3];
        nidx.insert(nidx.end(), {A, B, MB, A, MB, MC, MC, MB, C});
      }
    }
    m.idx.swap(nidx);
  }
  return addedPer;
}

}  // namespace anvil
