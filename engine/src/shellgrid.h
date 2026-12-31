// Shell's grid helpers (ports of shellwall.ts rasterise, distanceTo, isoSurface), shared
// by the wall and the arch blocks.
#pragma once

#include <algorithm>
#include <array>
#include <cmath>
#include <cstdint>
#include <limits>
#include <unordered_map>
#include <vector>

#include "stopjob.h"

namespace anvil {
namespace shellgrid {

using V3 = std::array<double, 3>;
inline V3 gsub(const V3& a, const V3& b) { return {a[0] - b[0], a[1] - b[1], a[2] - b[2]}; }
inline V3 gcross(const V3& a, const V3& b) { return {a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]}; }

struct Grid {
  V3 o;
  double h;
  int nx, ny, nz;
  size_t sxy, N;
  V3 centre(size_t g) const {
    const size_t i = g % nx, j = (g / nx) % ny, k = g / sxy;
    return {o[0] + (double(i) + 0.5) * h, o[1] + (double(j) + 0.5) * h, o[2] + (double(k) + 0.5) * h};
  }
};

// The triangles sampled onto the grid, finely enough that the air cannot slip through (shellwall.ts rasterise).
inline void rasterise(const std::vector<float>& P, const std::vector<uint32_t>& I, const Grid& G, std::vector<uint8_t>& out, const std::vector<uint8_t>* keep = nullptr) {
  for (size_t f = 0; f < I.size() / 3; ++f) {
    if (keep && !(*keep)[f]) continue;
    const size_t a = size_t(I[f * 3]) * 3, b = size_t(I[f * 3 + 1]) * 3, c = size_t(I[f * 3 + 2]) * 3;
    const double l = std::max({std::hypot(P[b] - P[a], P[b + 1] - P[a + 1], P[b + 2] - P[a + 2]), std::hypot(P[c] - P[a], P[c + 1] - P[a + 1], P[c + 2] - P[a + 2]),
                               std::hypot(P[c] - P[b], P[c + 1] - P[b + 1], P[c + 2] - P[b + 2])});
    const int s = std::max(1, int(std::ceil(l / (G.h * 0.4))));
    for (int u = 0; u <= s; ++u)
      for (int v = 0; v <= s - u; ++v) {
        const int w = s - u - v;
        const long i = long(std::floor(((double(P[a]) * w + double(P[b]) * u + double(P[c]) * v) / s - G.o[0]) / G.h));
        const long j = long(std::floor(((double(P[a + 1]) * w + double(P[b + 1]) * u + double(P[c + 1]) * v) / s - G.o[1]) / G.h));
        const long k = long(std::floor(((double(P[a + 2]) * w + double(P[b + 2]) * u + double(P[c + 2]) * v) / s - G.o[2]) / G.h));
        if (i < 0 || j < 0 || k < 0 || i >= G.nx || j >= G.ny || k >= G.nz) continue;
        out[(size_t(k) * G.ny + size_t(j)) * G.nx + size_t(i)] = 1;
      }
  }
}

// Euclidean distance (in cells) from each cell to the nearest seed cell (Felzenszwalb & Huttenlocher).
template <class Seed>
inline std::vector<float> distanceTo(Seed seed, const Grid& G) {
  const size_t N = G.N;
  std::vector<float> g(N);
  for (size_t p = 0; p < N; ++p) g[p] = seed(p) ? 0.0f : std::numeric_limits<float>::infinity();
  const int nx = G.nx, ny = G.ny, nz = G.nz;
  const size_t sxy = G.sxy;
  const auto pass = [&](int len, size_t stride, const std::vector<size_t>& starts) {
    parallelFor(size_t(0), starts.size(), [&](size_t si) {
      std::vector<double> f(len), d(len), z(len + 1);
      std::vector<int> v(len);
      const size_t s0 = starts[si];
      for (int q = 0; q < len; ++q) f[q] = g[s0 + q * stride];
      const double INF = std::numeric_limits<double>::infinity();
      int k = 0;
      v[0] = 0;
      z[0] = -INF;
      z[1] = INF;
      for (int q = 1; q < len; ++q) {
        if (f[q] == INF) continue;
        if (f[v[k]] == INF) {
          v[k] = q;
          continue;
        }
        double s = (f[q] + double(q) * q - (f[v[k]] + double(v[k]) * v[k])) / (2.0 * q - 2.0 * v[k]);
        while (s <= z[k]) {
          k--;
          s = (f[q] + double(q) * q - (f[v[k]] + double(v[k]) * v[k])) / (2.0 * q - 2.0 * v[k]);
        }
        k++;
        v[k] = q;
        z[k] = s;
        z[k + 1] = INF;
      }
      if (f[v[0]] == INF) {
        for (int q = 0; q < len; ++q) g[s0 + q * stride] = std::numeric_limits<float>::infinity();
        return;
      }
      k = 0;
      for (int q = 0; q < len; ++q) {
        while (z[k + 1] < q) k++;
        d[q] = double(q - v[k]) * double(q - v[k]) + f[v[k]];
      }
      for (int q = 0; q < len; ++q) g[s0 + q * stride] = float(d[q]);
    });
  };
  std::vector<size_t> st;
  for (int k = 0; k < nz; ++k)
    for (int j = 0; j < ny; ++j) st.push_back((size_t(k) * ny + j) * nx);
  pass(nx, 1, st);
  st.clear();
  for (int k = 0; k < nz; ++k)
    for (int i = 0; i < nx; ++i) st.push_back(size_t(k) * sxy + i);
  pass(ny, size_t(nx), st);
  st.clear();
  for (int j = 0; j < ny; ++j)
    for (int i = 0; i < nx; ++i) st.push_back(size_t(j) * nx + i);
  pass(nz, sxy, st);
  for (size_t p = 0; p < N; ++p) g[p] = std::sqrt(g[p]);
  return g;
}

// A closed surface round the cells where val > 0, by marching tetrahedra (shellwall.ts isoSurface).
inline void isoSurface(const std::vector<float>& val, const Grid& G, std::vector<float>& pos, std::vector<uint32_t>& idx) {
  const int nx = G.nx, ny = G.ny, nz = G.nz;
  const size_t sxy = G.sxy, N = G.N;
  std::unordered_map<uint64_t, uint32_t> vid;
  const auto v = [&](size_t g) -> float {
    const size_t i = g % nx, j = (g / nx) % ny, k = g / sxy;
    return i == 0 || j == 0 || k == 0 || int(i) == nx - 1 || int(j) == ny - 1 || int(k) == nz - 1 ? -1.0f : val[g];
  };
  const auto at = [&](size_t g, int c) {
    const size_t i = g % nx, j = (g / nx) % ny, k = g / sxy;
    const size_t ijk[3] = {i, j, k};
    return G.o[c] + (double(ijk[c]) + 0.5) * G.h;
  };
  const auto edgeVert = [&](size_t a, size_t b) {
    const uint64_t key = a < b ? uint64_t(a) * N + b : uint64_t(b) * N + a;
    auto it = vid.find(key);
    if (it != vid.end()) return it->second;
    const double va = v(a), t = std::min(0.999, std::max(0.001, va / (va - double(v(b)))));
    for (int c = 0; c < 3; ++c) pos.push_back(float(at(a, c) + (at(b, c) - at(a, c)) * t));
    const uint32_t id = uint32_t(pos.size() / 3 - 1);
    vid.emplace(key, id);
    return id;
  };
  const auto mid = [&](const std::array<size_t, 2>& e, int c) { return (at(e[0], c) + at(e[1], c)) / 2; };
  const auto tri = [&](const std::array<size_t, 2>& e1, const std::array<size_t, 2>& e2, const std::array<size_t, 2>& e3, const std::vector<size_t>& ins, const std::vector<size_t>& outs) {
    V3 A, B, C;
    for (int c = 0; c < 3; ++c) A[c] = mid(e1, c), B[c] = mid(e2, c), C[c] = mid(e3, c);
    const V3 nrm = gcross(gsub(B, A), gsub(C, A));
    double s = 0;
    for (int k = 0; k < 3; ++k) {
      double so = 0, si = 0;
      for (size_t g : outs) so += at(g, k);
      for (size_t g : ins) si += at(g, k);
      s += nrm[k] * (so / double(outs.size()) - si / double(ins.size()));
    }
    const uint32_t a = edgeVert(e1[0], e1[1]), b = edgeVert(e2[0], e2[1]), c = edgeVert(e3[0], e3[1]);
    if (s < 0) idx.insert(idx.end(), {a, c, b});
    else idx.insert(idx.end(), {a, b, c});
  };
  const size_t off[3] = {1, size_t(nx), sxy};
  const int perms[6][2] = {{0, 1}, {0, 2}, {1, 0}, {1, 2}, {2, 0}, {2, 1}};
  for (int k = 0; k < nz - 1; ++k)
    for (int j = 0; j < ny - 1; ++j)
      for (int i = 0; i < nx - 1; ++i) {
        if (!i && !j) stopPoint();
        const size_t g0 = (size_t(k) * ny + j) * nx + i, g7 = g0 + 1 + nx + sxy;
        int inside = 0;
        for (size_t g : {g0, g0 + 1, g0 + nx, g0 + 1 + nx, g0 + sxy, g0 + 1 + sxy, g0 + nx + sxy, g7})
          if (v(g) > 0) inside++;
        if (inside == 0 || inside == 8) continue;
        for (const auto& pr : perms) {
          const size_t t4[4] = {g0, g0 + off[pr[0]], g0 + off[pr[0]] + off[pr[1]], g7};
          std::vector<size_t> ins, outs;
          for (size_t g : t4) (v(g) > 0 ? ins : outs).push_back(g);
          if (ins.empty() || outs.empty()) continue;
          if (ins.size() != 2) {
            const size_t lone = ins.size() == 1 ? ins[0] : outs[0];
            const std::vector<size_t>& rest = ins.size() == 1 ? outs : ins;
            tri({lone, rest[0]}, {lone, rest[1]}, {lone, rest[2]}, ins, outs);
          } else {
            const size_t p = ins[0], q = ins[1], r = outs[0], s = outs[1];
            tri({p, r}, {p, s}, {q, s}, ins, outs);
            tri({p, r}, {q, s}, {q, r}, ins, outs);
          }
        }
      }
}


}  // namespace shellgrid
}  // namespace anvil
