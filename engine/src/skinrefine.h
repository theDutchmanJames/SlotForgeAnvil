// Edges of the outside laid on the original (Anvil 2.0): the Hollows that rebuild
// their surface from a field put its outer corners back on the model, then split
// every edge whose middle lies off the model and put the new corner on it, a few
// rounds, so creases, panel lines and curved panels come back true. A split that would
// turn a triangle over, or push it through another, is not made: beside a crease the
// nearest point can lie round the corner, and the skin would fold over itself there.
// Shared by the Wrap, Scan and Shell Hollows.
#pragma once

#include <algorithm>
#include <array>
#include <cmath>
#include <cstdint>
#include <unordered_map>
#include <vector>

#include "intersect.h"
#include "mesh.h"
#include "stopjob.h"

namespace anvil {

// Corners put on the original (moved) whose triangles then cross others go back to where
// they were: they stay a hair off the model instead of folding the skin over itself.
inline size_t unfoldSnapped(Mesh& m, const std::vector<float>& before, std::vector<uint8_t>& moved) {
  size_t back = 0;
  std::vector<uint8_t> look;  // (after the first round only what changed)
  for (int round = 0; round < 8; ++round) {
    stopPoint();
    const auto wrong = crossingTriangles(m.pos, m.idx, round ? &look : nullptr);
    std::vector<uint8_t> put(m.vertexCount(), 0);
    size_t n = 0;
    for (size_t f = 0; f < wrong.size(); ++f)
      if (wrong[f])
        for (int k = 0; k < 3; ++k) {
          const uint32_t v = m.idx[f * 3 + k];
          if (!moved[v]) continue;
          moved[v] = 0, put[v] = 1, ++n;
          for (int c = 0; c < 3; ++c) m.pos[size_t(v) * 3 + c] = before[size_t(v) * 3 + c];
        }
    if (!n) break;
    back += n;
    look.assign(m.faceCount(), 0);
    for (size_t f = 0; f < look.size(); ++f) look[f] = put[m.idx[f * 3]] | put[m.idx[f * 3 + 1]] | put[m.idx[f * 3 + 2]];
  }
  return back;
}

// closest(p, maxDistance) -> optional hit with .distance and .point (as MeshBVH's).
// moved: one flag per corner, set for the corners already on the original; grows
// with the corners added. Returns the corners added per round.
template <class Closest>
std::vector<size_t> refineOntoSkin(Mesh& m, std::vector<uint8_t>& moved, Closest closest, double reach, double fine, int rounds) {
  const auto ekey = [](uint32_t a, uint32_t b) { return a < b ? (uint64_t(a) << 32) | b : (uint64_t(b) << 32) | a; };
  std::vector<size_t> addedPer;
  for (int round = 0; round < rounds && fine > 0; ++round) {
    stopPoint();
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
    parallelFor(size_t(0), want.size(), [&](size_t e) {
      const uint32_t a = uint32_t(want[e] >> 32), b = uint32_t(want[e] & 0xffffffffu);
      const std::array<double, 3> p{(double(m.pos[a * 3]) + m.pos[b * 3]) / 2, (double(m.pos[a * 3 + 1]) + m.pos[b * 3 + 1]) / 2, (double(m.pos[a * 3 + 2]) + m.pos[b * 3 + 2]) / 2};
      const auto hit = closest(p, reach);
      if (!hit || hit->distance <= fine) return;
      split[e] = 1;
      at[e] = {float(hit->point[0]), float(hit->point[1]), float(hit->point[2])};
    });
    // (the new corners, one per edge that may be split; the edges by their two corners)
    const uint32_t V0 = uint32_t(m.pos.size() / 3);
    std::unordered_map<uint64_t, uint32_t> mid;
    std::vector<float> tryPos = m.pos;
    tryPos.resize((V0 + want.size()) * 3);
    size_t added = 0;
    for (size_t e = 0; e < want.size(); ++e) {
      const uint32_t v = V0 + uint32_t(e);
      for (int c = 0; c < 3; ++c) tryPos[size_t(v) * 3 + c] = split[e] ? at[e][c] : m.pos[size_t(want[e] >> 32) * 3 + c];
      if (split[e]) mid[want[e]] = uint32_t(e), ++added;
    }
    if (!added) {
      addedPer.push_back(0);
      break;
    }
    std::vector<uint32_t> edgeOf(NF * 3, UINT32_MAX);  // each face's edges that may be split
    parallelFor(size_t(0), NF, [&](size_t f) {
      for (int k = 0; k < 3; ++k) {
        const auto it = mid.find(ekey(m.idx[f * 3 + k], m.idx[f * 3 + (k + 1) % 3]));
        if (it != mid.end()) edgeOf[f * 3 + k] = it->second;
      }
    });
    std::vector<uint32_t> nidx, from;  // the triangles after the splits, and the one each came from
    const auto cut = [&] {
      nidx.clear(), from.clear();
      nidx.reserve(m.idx.size() + added * 6);
      for (size_t f = 0; f < NF; ++f) {
        const uint32_t t[3] = {m.idx[f * 3], m.idx[f * 3 + 1], m.idx[f * 3 + 2]};
        uint32_t mv[3];
        int n = 0;
        for (int k = 0; k < 3; ++k) {
          const uint32_t e = edgeOf[f * 3 + k];
          mv[k] = e == UINT32_MAX || !split[e] ? UINT32_MAX : V0 + e;
          n += mv[k] != UINT32_MAX;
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
        from.resize(nidx.size() / 3, uint32_t(f));
      }
    };
    const auto normal = [&](const uint32_t* t) {
      const float *a = &tryPos[size_t(t[0]) * 3], *b = &tryPos[size_t(t[1]) * 3], *c = &tryPos[size_t(t[2]) * 3];
      const double u[3] = {double(b[0]) - a[0], double(b[1]) - a[1], double(b[2]) - a[2]}, w[3] = {double(c[0]) - a[0], double(c[1]) - a[1], double(c[2]) - a[2]};
      return std::array<double, 3>{u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]};
    };
    // The splits round a triangle that came out wrong are taken back, and looked at again.
    std::vector<uint8_t> undone(want.size(), 0);  // since the last look for crossings
    bool looked = false;
    const auto takeBack = [&](const std::vector<uint8_t>& wrong) {
      size_t n = 0;
      for (size_t t = 0; t < wrong.size(); ++t) {
        if (!wrong[t]) continue;
        for (int k = 0; k < 3; ++k) {
          const uint32_t e = edgeOf[size_t(from[t]) * 3 + k];
          if (e != UINT32_MAX && split[e]) split[e] = 0, undone[e] = 1, ++n;
        }
      }
      added -= n;
      return n;
    };
    for (int again = 0; again < 12; ++again) {
      cut();
      std::vector<uint8_t> wrong(from.size(), 0);
      parallelFor(size_t(0), from.size(), [&](size_t t) {
        const uint32_t *n = &nidx[t * 3], *o = &m.idx[size_t(from[t]) * 3];
        if (n[0] < V0 && n[1] < V0 && n[2] < V0) return;
        const auto a = normal(n), b = normal(o);
        const double la = std::sqrt(a[0] * a[0] + a[1] * a[1] + a[2] * a[2]), lb = std::sqrt(b[0] * b[0] + b[1] * b[1] + b[2] * b[2]);
        wrong[t] = !(a[0] * b[0] + a[1] * b[1] + a[2] * b[2] > 0.1 * la * lb) || la < 1e-3 * lb;
      });
      if (takeBack(wrong)) continue;
      // (looked at from the triangles that are new, or since the last look came out differently)
      std::vector<uint8_t> look(from.size(), 0);
      for (size_t t = 0; t < look.size(); ++t) {
        const size_t f = from[t];
        for (int k = 0; k < 3; ++k) {
          const uint32_t e = edgeOf[f * 3 + k];
          if (e != UINT32_MAX && (looked ? undone[e] != 0 : split[e] != 0)) look[t] = 1;
        }
      }
      std::fill(undone.begin(), undone.end(), uint8_t(0));
      looked = true;
      if (!takeBack(crossingTriangles(tryPos, nidx, &look))) break;
    }
    cut();
    addedPer.push_back(added);
    if (!added) break;
    // the corners that are used, after the old ones
    std::vector<uint32_t> name(want.size(), UINT32_MAX);
    for (size_t e = 0; e < want.size(); ++e)
      if (split[e]) {
        name[e] = uint32_t(m.pos.size() / 3);
        m.pos.insert(m.pos.end(), {at[e][0], at[e][1], at[e][2]});
        moved.push_back(1);
      }
    for (uint32_t& v : nidx)
      if (v >= V0) v = name[v - V0];
    m.idx.swap(nidx);
  }
  return addedPer;
}

}  // namespace anvil
