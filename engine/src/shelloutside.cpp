// Shell, step 1, in the engine (Anvil 2.0): a port of src/geometry/shellhollow/outside.ts
// (findOutside, tableOf, closedFaces, fillPinholes, agreeSides), step for step, with the
// faces looked at on every core.
//
// Every face is looked at from both its sides, along 48 straight lines spread over the
// sphere. The side seen from more of them is its outside. Seen about as much from both
// sides: a fin; its outside is the side away from the car's middle. Seen from neither:
// hidden (dropped).

#include "shelloutside.h"

#include <algorithm>
#include <array>
#include <cmath>
#include <string>
#include <unordered_map>
#include <vector>

#include <tbb/parallel_for.h>

#include "rays.h"

namespace anvil {

namespace {

using V3 = std::array<double, 3>;

struct SBounds {
  V3 min, max, size;
};
SBounds sBoundsOf(const std::vector<float>& P) {
  SBounds b{{INFINITY, INFINITY, INFINITY}, {-INFINITY, -INFINITY, -INFINITY}, {0, 0, 0}};
  for (size_t i = 0; i < P.size(); i += 3)
    for (int k = 0; k < 3; ++k) b.min[k] = std::min(b.min[k], double(P[i + k])), b.max[k] = std::max(b.max[k], double(P[i + k]));
  for (int k = 0; k < 3; ++k) b.size[k] = b.max[k] - b.min[k];
  return b;
}

V3 faceNormalRaw(const std::vector<float>& P, const std::vector<uint32_t>& I, size_t f) {
  const size_t a = size_t(I[f * 3]) * 3, c1 = size_t(I[f * 3 + 1]) * 3, c2 = size_t(I[f * 3 + 2]) * 3;
  const V3 e1{double(P[c1]) - P[a], double(P[c1 + 1]) - P[a + 1], double(P[c1 + 2]) - P[a + 2]};
  const V3 e2{double(P[c2]) - P[a], double(P[c2 + 1]) - P[a + 1], double(P[c2 + 2]) - P[a + 2]};
  return {e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]};
}
V3 faceNormal(const std::vector<float>& P, const std::vector<uint32_t>& I, size_t f) {
  const V3 nn = faceNormalRaw(P, I, f);
  double l = std::hypot(nn[0], nn[1], nn[2]);
  if (!l) l = 1;
  return {nn[0] / l, nn[1] / l, nn[2] / l};
}
double faceArea(const std::vector<float>& P, const std::vector<uint32_t>& I, size_t f) {
  const V3 nn = faceNormalRaw(P, I, f);
  return std::hypot(nn[0], nn[1], nn[2]) / 2;
}

// Corners matched by position: each corner's number among the distinct positions.
std::vector<uint32_t> cornerIds(const std::vector<float>& P, uint32_t& count) {
  std::unordered_map<std::string, uint32_t> vid;
  std::vector<uint32_t> id(P.size() / 3);
  for (size_t v = 0; v < id.size(); ++v) {
    const std::string k(reinterpret_cast<const char*>(&P[v * 3]), 12);
    auto it = vid.find(k);
    if (it == vid.end()) it = vid.emplace(k, uint32_t(vid.size())).first;
    id[v] = it->second;
  }
  count = uint32_t(vid.size());
  return id;
}

inline uint64_t edgeKey(uint32_t a, uint32_t b) { return a < b ? (uint64_t(a) << 32) | b : (uint64_t(b) << 32) | a; }

// The edges between faces (corners matched by position): per edge, its faces (in face order).
std::unordered_map<uint64_t, std::vector<uint32_t>> edgeFaces(const std::vector<uint32_t>& I, const std::vector<uint32_t>& id) {
  std::unordered_map<uint64_t, std::vector<uint32_t>> edges;
  for (size_t f = 0; f < I.size() / 3; ++f)
    for (int k = 0; k < 3; ++k) edges[edgeKey(id[I[f * 3 + k]], id[I[f * 3 + (k + 1) % 3]])].push_back(uint32_t(f));
  return edges;
}

// Faces of closed parts (every edge shared by an even number of faces), with some volume.
std::vector<uint8_t> closedFaces(const Mesh& mesh) {
  const auto& P = mesh.pos;
  const auto& I = mesh.idx;
  const size_t F = I.size() / 3;
  uint32_t V = 0;
  const auto id = cornerIds(P, V);
  const auto edges = edgeFaces(I, id);
  std::vector<int> part(F, -1);
  std::vector<std::pair<bool, double>> parts;
  for (size_t f0 = 0; f0 < F; ++f0) {
    if (part[f0] >= 0) continue;
    std::vector<uint32_t> q{uint32_t(f0)};
    part[f0] = int(parts.size());
    bool open = false;
    for (size_t s = 0; s < q.size(); ++s) {
      const uint32_t f = q[s];
      for (int k = 0; k < 3; ++k) {
        const auto& fs = edges.at(edgeKey(id[I[size_t(f) * 3 + k]], id[I[size_t(f) * 3 + (k + 1) % 3]]));
        if (fs.size() % 2) open = true;
        for (uint32_t g : fs)
          if (part[g] < 0) part[g] = int(parts.size()), q.push_back(g);
      }
    }
    double vol = 0;
    for (uint32_t f : q) {
      const size_t a = size_t(I[size_t(f) * 3]) * 3, b = size_t(I[size_t(f) * 3 + 1]) * 3, c = size_t(I[size_t(f) * 3 + 2]) * 3;
      vol += double(P[a]) * (double(P[b + 1]) * P[c + 2] - double(P[b + 2]) * P[c + 1]) - double(P[a + 1]) * (double(P[b]) * P[c + 2] - double(P[b + 2]) * P[c]) +
             double(P[a + 2]) * (double(P[b]) * P[c + 1] - double(P[b + 1]) * P[c]);
    }
    parts.push_back({open, vol / 6});
  }
  std::vector<uint8_t> out(F, 0);
  for (size_t f = 0; f < F; ++f) {
    const auto& p = parts[size_t(part[f])];
    if (!p.first && p.second > 1e-3) out[f] = 1;
  }
  return out;
}

void fillPinholes(const Mesh& mesh, std::vector<uint8_t>& kind, std::vector<int8_t>& side) {
  const auto& P = mesh.pos;
  const auto& I = mesh.idx;
  const size_t F = I.size() / 3;
  const SBounds b = sBoundsOf(P);
  const double lim = std::pow(std::max({b.size[0], b.size[1], b.size[2]}) * 0.02, 2);
  uint32_t V = 0;
  const auto id = cornerIds(P, V);
  const auto edges = edgeFaces(I, id);
  std::vector<uint8_t> seen(F, 0);
  for (size_t f0 = 0; f0 < F; ++f0) {
    if (kind[f0] || seen[f0]) continue;
    std::vector<uint32_t> q{uint32_t(f0)}, nb;
    seen[f0] = 1;
    bool ok = true;
    double A = 0;
    for (size_t s = 0; s < q.size(); ++s) {
      const uint32_t f = q[s];
      A += faceArea(P, I, f);
      for (int k = 0; k < 3; ++k) {
        const auto& fs = edges.at(edgeKey(id[I[size_t(f) * 3 + k]], id[I[size_t(f) * 3 + (k + 1) % 3]]));
        if (fs.size() < 2) ok = false;
        for (uint32_t g : fs) {
          if (g == f) continue;
          if (kind[g]) nb.push_back(g);
          else if (!seen[g]) seen[g] = 1, q.push_back(g);
        }
      }
    }
    if (!ok || A > lim || nb.empty()) continue;
    for (uint32_t f : q) {
      const V3 nf = faceNormal(P, I, f);
      double vote = 0;
      for (uint32_t g : nb) {
        const V3 ng = faceNormal(P, I, g);
        const double d = ng[0] * nf[0] + ng[1] * nf[1] + ng[2] * nf[2];
        vote += (d > 0 ? 1 : d < 0 ? -1 : 0) * side[g];
      }
      kind[f] = 1;
      side[f] = vote >= 0 ? 1 : -1;
    }
  }
}

void agreeSides(const Mesh& mesh, const std::vector<uint8_t>& kind, std::vector<int8_t>& side, const std::vector<float>& plusF, const std::vector<float>& minusF) {
  const auto& P = mesh.pos;
  const auto& I = mesh.idx;
  const size_t F = I.size() / 3;
  uint32_t V = 0;
  const auto id = cornerIds(P, V);
  std::unordered_map<uint64_t, std::vector<std::pair<uint32_t, uint32_t>>> edges;
  for (size_t f = 0; f < F; ++f)
    if (kind[f])
      for (int k = 0; k < 3; ++k) {
        const uint32_t a = id[I[f * 3 + k]], c = id[I[f * 3 + (k + 1) % 3]];
        edges[edgeKey(a, c)].push_back({uint32_t(f), a});
      }
  std::vector<V3> N(F);
  std::vector<float> A(F, 0);
  for (size_t f = 0; f < F; ++f)
    if (kind[f]) N[f] = faceNormal(P, I, f), A[f] = float(faceArea(P, I, f));
  std::vector<int8_t> orient(F, 0);
  std::vector<int> reg(F, -1);
  int R = 0;
  for (size_t f0 = 0; f0 < F; ++f0) {
    if (!kind[f0] || reg[f0] >= 0) continue;
    std::vector<uint32_t> q{uint32_t(f0)};
    reg[f0] = R;
    orient[f0] = 1;
    for (size_t s2 = 0; s2 < q.size(); ++s2) {
      const uint32_t f = q[s2];
      for (int k = 0; k < 3; ++k) {
        const uint32_t a = id[I[size_t(f) * 3 + k]], c = id[I[size_t(f) * 3 + (k + 1) % 3]];
        const auto& list = edges.at(edgeKey(a, c));
        if (list.size() != 2) continue;
        const auto& other = list[0].first == f ? list[1] : list[0];
        const uint32_t g = other.first, ga = other.second;
        if (reg[g] >= 0) continue;
        const double d = N[f][0] * N[g][0] + N[f][1] * N[g][1] + N[f][2] * N[g][2];
        const bool same = ga != a;
        if (std::fabs(d) < 0.9 || (same ? d : -d) < 0) continue;
        reg[g] = R;
        orient[g] = same ? orient[f] : int8_t(-orient[f]);
        q.push_back(g);
      }
    }
    double score = 0, seen = 0, now = 0;
    for (uint32_t f : q) {
      score += double(A[f]) * (double(plusF[f]) - double(minusF[f])) * orient[f];
      seen += double(A[f]) * (double(plusF[f]) + double(minusF[f]));
      now += double(A[f]) * side[f] * orient[f];
    }
    const double sgnNow = now > 0 ? 1 : now < 0 ? -1 : 0;
    const double s0 = std::fabs(score) >= 0.2 * seen && seen > 0 ? (score > 0 ? 1 : score < 0 ? -1 : 0) : (sgnNow != 0 ? sgnNow : 1);
    for (uint32_t f : q) side[f] = int8_t(s0 * orient[f]);
    R++;
  }
}

}  // namespace

// The table: a sheet closing the underside (outside.ts tableOf).
ShellTable shellTable(const Mesh& mesh, double cell, bool overhang) {
  const auto& P = mesh.pos;
  const auto& I = mesh.idx;
  const size_t F = I.size() / 3;
  const SBounds b = sBoundsOf(P);
  ShellTable T;
  const double ox = b.min[0] - 2 * cell, oy = b.min[1] - 2 * cell;
  const int W = int(std::ceil(b.size[0] / cell)) + 4, H = int(std::ceil(b.size[1] / cell)) + 4;
  const size_t WH = size_t(W) * H;
  std::vector<float> low(WH, INFINITY);
  for (size_t f = 0; f < F; ++f) {
    size_t v[3];
    for (int k = 0; k < 3; ++k) v[k] = size_t(I[f * 3 + k]) * 3;
    double l = 0;
    for (int k = 0; k < 3; ++k) l = std::max(l, std::hypot(double(P[v[(k + 1) % 3]]) - P[v[k]], double(P[v[(k + 1) % 3] + 1]) - P[v[k] + 1]));
    const int s = std::max(1, int(std::ceil(l / (cell * 0.4))));
    for (int u = 0; u <= s; ++u)
      for (int w = 0; w <= s - u; ++w) {
        const int t = s - u - w;
        const double x = (double(P[v[0]]) * t + double(P[v[1]]) * u + double(P[v[2]]) * w) / s;
        const double y = (double(P[v[0] + 1]) * t + double(P[v[1] + 1]) * u + double(P[v[2] + 1]) * w) / s;
        const double z = (double(P[v[0] + 2]) * t + double(P[v[1] + 2]) * u + double(P[v[2] + 2]) * w) / s;
        const long g = long(std::floor((y - oy) / cell)) * W + long(std::floor((x - ox) / cell));
        if (z < low[size_t(g)]) low[size_t(g)] = float(z);
      }
  }
  const auto nb4 = [&](long g, long* out) {
    const long i = g % W;
    out[0] = i > 0 ? g - 1 : -1;
    out[1] = i < W - 1 ? g + 1 : -1;
    out[2] = g - W;
    out[3] = g + W;
  };
  std::vector<uint8_t> out(WH, 0);
  std::vector<long> q;
  for (int i = 0; i < W; ++i)
    for (int j : {0, H - 1}) q.push_back(long(j) * W + i);
  for (int j = 0; j < H; ++j)
    for (int i : {0, W - 1}) q.push_back(long(j) * W + i);
  for (long g : q) out[size_t(g)] = 1;
  for (size_t s = 0; s < q.size(); ++s) {
    long nb[4];
    nb4(q[s], nb);
    for (long r : nb)
      if (r >= 0 && r < long(WH) && !out[size_t(r)] && low[size_t(r)] == INFINITY) out[size_t(r)] = 1, q.push_back(r);
  }
  if (overhang) {
    const double Hc = b.size[2], band = std::max(0.5, 0.04 * Hc), reach = std::max(b.size[0], b.size[1]) * 0.1;
    const double half = b.size[1] / 2, cy = (b.min[1] + b.max[1]) / 2, x0 = b.min[0] + half, x1 = b.max[0] - half;
    std::vector<uint8_t> under(WH, 0);
    for (size_t g = 0; g < WH; ++g) {
      if (out[g] || low[g] == INFINITY) continue;
      const long i = long(g % W), jj = long(g / W);
      const double x = ox + (i + 0.5) * cell, y = oy + (jj + 0.5) * cell;
      const double tx = std::min(x1, std::max(x0, x)), dx = tx - x, dy = cy - y, dl = std::hypot(dx, dy);
      if (dl < cell) continue;
      for (double t = cell; t <= std::min(reach, dl); t += cell * 0.5) {
        const long gi = long(std::floor((x + (dx / dl) * t - ox) / cell)), gj = long(std::floor((y + (dy / dl) * t - oy) / cell));
        const long r = gj * W + gi;
        if (gi < 0 || gj < 0 || gi >= W || gj >= H) break;
        if (low[size_t(r)] < low[g] - band) {
          under[g] = 1;
          break;
        }
      }
    }
    std::vector<long> q3;
    for (size_t g = 0; g < WH; ++g) {
      if (!under[g]) continue;
      long nb[4];
      nb4(long(g), nb);
      bool edge = false;
      for (long r : nb)
        if (r < 0 || r >= long(WH) || out[size_t(r)]) edge = true;
      if (edge) q3.push_back(long(g));
    }
    for (long g : q3) out[size_t(g)] = 2;
    for (size_t s = 0; s < q3.size(); ++s) {
      long nb[4];
      nb4(q3[s], nb);
      for (long r : nb)
        if (r >= 0 && r < long(WH) && !out[size_t(r)] && under[size_t(r)]) out[size_t(r)] = 2, q3.push_back(r);
    }
  }
  std::vector<float> zt(WH, NAN);
  std::vector<long> q2;
  for (size_t g = 0; g < WH; ++g) {
    if (out[g]) continue;
    long nb[4];
    nb4(long(g), nb);
    bool edge = false;
    for (long r : nb)
      if (r < 0 || out[size_t(r)]) edge = true;
    if (edge) zt[g] = low[g], q2.push_back(long(g));
  }
  for (size_t s = 0; s < q2.size(); ++s) {
    const long g = q2[s];
    long nb[4];
    nb4(g, nb);
    for (long r : nb)
      if (r >= 0 && r < long(WH) && !out[size_t(r)] && std::isnan(zt[size_t(r)])) zt[size_t(r)] = zt[size_t(g)], q2.push_back(r);
  }
  for (int pass = 0; pass < 4; ++pass) {
    std::vector<float> z2 = zt;
    for (size_t g = 0; g < WH; ++g)
      if ((!out[g] && low[g] == INFINITY) || (!out[g] && zt[g] > low[g] + 0.01)) {
        double s = 0;
        int m = 0;
        long nb[4];
        nb4(long(g), nb);
        const long all[5] = {long(g), nb[0], nb[1], nb[2], nb[3]};
        for (long r : all)
          if (r >= 0 && !out[size_t(r)] && !std::isnan(zt[size_t(r)])) s += zt[size_t(r)], m++;
        if (m) z2[g] = float(std::min(double(low[g]), s / m));
      }
    zt = z2;
  }
  std::unordered_map<long, uint32_t> vid;
  const auto vtx = [&](long i, long j, double z) {
    const long k = j * (W + 1) + i;
    auto it = vid.find(k);
    if (it != vid.end()) return it->second;
    const uint32_t v = uint32_t(T.pos.size() / 3);
    vid.emplace(k, v);
    T.pos.insert(T.pos.end(), {float(ox + i * cell), float(oy + j * cell), float(z)});
    return v;
  };
  for (long j = 0; j < H; ++j)
    for (long i = 0; i < W; ++i) {
      const size_t g = size_t(j) * W + size_t(i);
      if (out[g]) continue;
      const double z = double(zt[g]) - 0.02;
      const uint32_t a = vtx(i, j, z), b2 = vtx(i + 1, j, z), c = vtx(i + 1, j + 1, z), d = vtx(i, j + 1, z);
      T.idx.insert(T.idx.end(), {a, b2, c, a, c, d});
    }
  T.ed.assign(WH, INFINITY);
  std::vector<long> q4;
  for (size_t g = 0; g < WH; ++g) {
    if (out[g]) continue;
    long nb[4];
    nb4(long(g), nb);
    bool edge = false;
    for (long r : nb)
      if (r < 0 || r >= long(WH) || out[size_t(r)]) edge = true;
    if (edge) T.ed[g] = 0, q4.push_back(long(g));
  }
  for (size_t s = 0; s < q4.size(); ++s) {
    const long g = q4[s];
    long nb[4];
    nb4(g, nb);
    for (long r : nb)
      if (r >= 0 && r < long(WH) && !out[size_t(r)] && T.ed[size_t(r)] == INFINITY) T.ed[size_t(r)] = T.ed[size_t(g)] + float(cell), q4.push_back(r);
  }
  T.ox = ox, T.oy = oy, T.cell = cell, T.W = W, T.H = H;
  return T;
}

double ShellTable::edge(double x, double y) const {
  const long i = long(std::floor((x - ox) / cell)), j = long(std::floor((y - oy) / cell));
  return i < 0 || j < 0 || i >= W || j >= H ? 0 : ed[size_t(j) * W + size_t(i)];
}

std::vector<std::array<double, 3>> fibDirs(int n) {
  std::vector<std::array<double, 3>> out;
  const double g = 3.14159265358979323846 * (3 - std::sqrt(5.0));
  for (int i = 0; i < n; ++i) {
    const double z = 1 - (2 * (i + 0.5)) / n, r = std::sqrt(1 - z * z);
    out.push_back({std::cos(g * i) * r, std::sin(g * i) * r, z});
  }
  return out;
}

ShellOutside shellOutside(const Mesh& mesh, int dirs, double ratio, double pairMax, double edgeNear) {
  const auto& P = mesh.pos;
  const auto& I = mesh.idx;
  const size_t F = I.size() / 3;
  const SBounds b = sBoundsOf(P);
  const double eps = std::max({b.size[0], b.size[1], b.size[2]}) * 2e-5;
  ShellOutside R;
  R.table = shellTable(mesh);
  const ShellTable& tb = R.table;
  std::vector<float> allP = P;
  allP.insert(allP.end(), tb.pos.begin(), tb.pos.end());
  std::vector<uint32_t> allI = I;
  const uint32_t base = uint32_t(P.size() / 3);
  for (uint32_t v : tb.idx) allI.push_back(v + base);
  const RayCaster cast(allP, allI);
  const auto D = fibDirs(dirs);
  const V3 mid{(b.min[0] + b.max[0]) / 2, (b.min[1] + b.max[1]) / 2, b.min[2] + b.size[2] * 0.35};
  const double cyM = (b.min[1] + b.max[1]) / 2, cx0 = b.min[0] + b.size[1] / 2, cx1 = b.max[0] - b.size[1] / 2;
  R.side.assign(F, 0);
  R.kind.assign(F, 0);
  R.plusF.assign(F, 0);
  R.minusF.assign(F, 0);
  tbb::parallel_for(size_t(0), F, [&](size_t f) {
    const size_t a = size_t(I[f * 3]) * 3, c1 = size_t(I[f * 3 + 1]) * 3, c2 = size_t(I[f * 3 + 2]) * 3;
    const V3 A{P[a], P[a + 1], P[a + 2]}, B{P[c1], P[c1 + 1], P[c1 + 2]}, C{P[c2], P[c2 + 1], P[c2 + 2]};
    const V3 e1{B[0] - A[0], B[1] - A[1], B[2] - A[2]}, e2{C[0] - A[0], C[1] - A[1], C[2] - A[2]};
    const V3 nn{e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]};
    const double l = std::hypot(nn[0], nn[1], nn[2]);
    if (!l) return;
    const V3 n{nn[0] / l, nn[1] / l, nn[2] / l};
    const V3 ctr{(A[0] + B[0] + C[0]) / 3, (A[1] + B[1] + C[1]) / 3, (A[2] + B[2] + C[2]) / 3};
    V3 pts[4] = {ctr};
    const V3 Vs[3] = {A, B, C};
    for (int t = 0; t < 3; ++t)
      for (int k = 0; k < 3; ++k) pts[t + 1][k] = ctr[k] + (Vs[t][k] - ctr[k]) * 0.6;
    int plus = 0, minus = 0, pn = 0, mn = 0;
    const double oxv = ctr[0] - std::min(cx1, std::max(cx0, ctr[0])), oyv = ctr[1] - cyM;
    double ol = std::hypot(oxv, oyv);
    if (!ol) ol = 1;
    for (const auto& d : D) {
      const double dn = d[0] * n[0] + d[1] * n[1] + d[2] * n[2];
      if (std::fabs(dn) < 0.08) continue;
      const int s = dn > 0 ? 1 : -1;
      const double hl = std::hypot(d[0], d[1]);
      const bool outward = hl > 0.2 && (d[0] * oxv + d[1] * oyv) / (hl * ol) > 0.3;
      int seen = 0;
      for (const V3& p : pts) {
        const V3 o{p[0] + n[0] * eps * s, p[1] + n[1] * eps * s, p[2] + n[2] * eps * s};
        if (!outward) {
          if (!cast.anyHit(o, d)) seen++;
          continue;
        }
        const auto h = cast.firstHit(o, d);
        if (h.face < 0) {
          seen++;
          continue;
        }
        if (outward && size_t(h.face) >= F && tb.edge(o[0] + d[0] * h.t, o[1] + d[1] * h.t) <= edgeNear) seen++;
      }
      if (s > 0) plus += seen, pn += 4;
      else minus += seen, mn += 4;
    }
    const double pf = pn ? double(plus) / pn : 0, mf = mn ? double(minus) / mn : 0;
    R.plusF[f] = float(pf);
    R.minusF[f] = float(mf);
    if (!pf && !mf) return;
    if (pf >= ratio * mf) R.side[f] = 1, R.kind[f] = 1;
    else if (mf >= ratio * pf) R.side[f] = -1, R.kind[f] = 1;
    else {
      R.kind[f] = 2;
      const double t = (mid[0] - ctr[0]) * n[0] + (mid[1] - ctr[1]) * n[1] + (mid[2] - ctr[2]) * n[2];
      R.side[f] = t > 0 ? -1 : 1;
    }
  });
  // thin shells: a closed part's face seen far less than the face just behind it is its old inner skin
  const auto closed = closedFaces(mesh);
  for (size_t f = 0; f < F; ++f) {
    if (!closed[f] || !R.kind[f]) continue;
    const V3 nn = faceNormalRaw(P, I, f);
    const double l = std::hypot(nn[0], nn[1], nn[2]);
    if (!l) continue;
    const V3 n{nn[0] / l, nn[1] / l, nn[2] / l};
    const double vis = R.plusF[f];
    if (vis >= 0.25) continue;
    const size_t a = size_t(I[f * 3]) * 3, c1 = size_t(I[f * 3 + 1]) * 3, c2 = size_t(I[f * 3 + 2]) * 3;
    const V3 ctr{(double(P[a]) + P[c1] + P[c2]) / 3, (double(P[a + 1]) + P[c1 + 1] + P[c2 + 1]) / 3, (double(P[a + 2]) + P[c1 + 2] + P[c2 + 2]) / 3};
    const auto h = cast.firstHit({ctr[0] - n[0] * eps, ctr[1] - n[1] * eps, ctr[2] - n[2] * eps}, {-n[0], -n[1], -n[2]});
    if (h.face < 0 || h.t > pairMax) continue;
    const size_t g = size_t(h.face);
    if (g >= F || !closed[g]) continue;
    const V3 ng = faceNormal(P, I, g);
    if (ng[0] * n[0] + ng[1] * n[1] + ng[2] * n[2] > -0.5) continue;
    if (vis < 0.5 * R.plusF[g]) R.kind[f] = 0, R.side[f] = 0;
  }
  fillPinholes(mesh, R.kind, R.side);
  agreeSides(mesh, R.kind, R.side, R.plusF, R.minusF);
  return R;
}

}  // namespace anvil

// ---- as a query, for checking it against outside.ts
#include "protocol.h"
#include "queries.h"
#include "shellparts.h"

namespace anvil {

QueryOut shellOutsideQuery(const Mesh& mesh, const nlohmann::json& params) {
  const ShellOutside r = shellOutside(mesh);
  QueryOut out;
  out.value = {{"faces", r.kind.size()}};
  out.buffers.push_back(bufferOf(r.kind));
  out.buffers.push_back(bufferOf(r.side));
  if (params.value("parts", false)) {
    const ShellParts sp = shellParts(mesh, r.kind, &r.table.pos, &r.table.idx);
    std::vector<int32_t> partOf(sp.partOf.begin(), sp.partOf.end());
    std::vector<uint8_t> what(sp.what.size());
    for (size_t i = 0; i < what.size(); ++i) what[i] = uint8_t(sp.what[i]);
    out.buffers.push_back(bufferOf(partOf));
    out.buffers.push_back(bufferOf(what));
  }
  return out;
}

}  // namespace anvil
