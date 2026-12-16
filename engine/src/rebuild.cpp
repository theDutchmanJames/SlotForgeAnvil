// Rebuild (ported from src/geometry/rebuild.ts): a broken or overlapping model
// made again as one clean, closed surface, from what space it fills on a grid.
#include <algorithm>
#include <array>
#include <cmath>
#include <numeric>

#include "bvh.h"
#include "mesh.h"
#include "steps.h"

namespace anvil {

namespace {

struct Grid {
  double o[3];
  int64_t n[3];
  double h;
};

Grid rebuildGrid(const Bounds& b, double h) {
  const double pad = 2;
  Grid g;
  g.h = h;
  for (int k = 0; k < 3; ++k) {
    g.o[k] = b.min[k] - pad * h;
    g.n[k] = (int64_t)(std::ceil(b.size[k] / h) + 2 * pad + 1);
  }
  return g;
}

// How many of the six guesses say inside, per grid point (0..6).
std::vector<uint8_t> insideVotes(const Mesh& mesh, const Grid& grid) {
  const double* o = grid.o;
  const int64_t* n = grid.n;
  const double h = grid.h;
  const std::vector<float>& P = mesh.pos;
  const std::vector<uint32_t>& T = mesh.idx;
  const double total = (double)n[0] * n[1] * n[2];
  if (total > 120e6) throw StepError("This detail needs too fine a grid for this model. Choose a coarser detail.");
  std::vector<uint8_t> votes((size_t)total, 0);
  const int64_t stride[3] = {1, n[0], n[0] * n[1]};
  const double shift[3] = {h * 1.37e-4, h * 2.11e-4, h * 3.03e-4};
  for (int a = 0; a < 3; ++a) {
    const int b = (a + 1) % 3, c = (a + 2) % 3;
    const int64_t nb = n[b], nc = n[c];
    const int64_t lines = nb * nc;
    std::vector<int32_t> count(size_t(lines) + 1, 0);
    std::vector<int32_t> fill;
    std::vector<double> at;
    std::vector<int8_t> sign;
    const auto visit = [&](bool store) {
      for (size_t f = 0; f < T.size(); f += 3) {
        const size_t i0 = size_t(T[f]) * 3, i1 = size_t(T[f + 1]) * 3, i2 = size_t(T[f + 2]) * 3;
        const double ab = P[i0 + b], ac = P[i0 + c], bb = P[i1 + b], bc = P[i1 + c], cb = P[i2 + b], cc = P[i2 + c];
        const double na = (bb - ab) * (cc - ac) - (bc - ac) * (cb - ab);
        if (na == 0) continue;
        const int64_t j0 = (int64_t)std::max(0.0, std::ceil((std::min({ab, bb, cb}) - o[b] - shift[b]) / h));
        const int64_t j1 = (int64_t)std::min((double)(nb - 1), std::floor((std::max({ab, bb, cb}) - o[b] - shift[b]) / h));
        const int64_t k0 = (int64_t)std::max(0.0, std::ceil((std::min({ac, bc, cc}) - o[c] - shift[c]) / h));
        const int64_t k1 = (int64_t)std::min((double)(nc - 1), std::floor((std::max({ac, bc, cc}) - o[c] - shift[c]) / h));
        if (j0 > j1 || k0 > k1) continue;
        for (int64_t k = k0; k <= k1; ++k) {
          const double pc = o[c] + k * h + shift[c];
          for (int64_t j = j0; j <= j1; ++j) {
            const double pb = o[b] + j * h + shift[b];
            const double w0 = (bb - pb) * (cc - pc) - (bc - pc) * (cb - pb);
            const double w1 = (cb - pb) * (ac - pc) - (cc - pc) * (ab - pb);
            const double w2 = (ab - pb) * (bc - pc) - (ac - pc) * (bb - pb);
            if (na > 0 ? w0 < 0 || w1 < 0 || w2 < 0 : w0 > 0 || w1 > 0 || w2 > 0) continue;
            const int64_t line = j + nb * k;
            if (!store) count[line + 1]++;
            else {
              const int32_t slot = fill[line]++;
              at[slot] = (w0 * P[i0 + a] + w1 * P[i1 + a] + w2 * P[i2 + a]) / na;
              sign[slot] = na > 0 ? 1 : -1;
            }
          }
        }
      }
    };
    visit(false);
    for (int64_t l = 0; l < lines; ++l) count[l + 1] += count[l];
    at.assign(count[lines], 0);
    sign.assign(count[lines], 0);
    fill.assign(count.begin(), count.begin() + lines);
    visit(true);
    std::vector<int32_t> order;
    for (int64_t l = 0; l < lines; ++l) {
      const int32_t s = count[l], e = count[l + 1];
      const int64_t j = l % nb, k = (l - j) / nb;
      const int64_t base = j * stride[b] + k * stride[c];
      if (s == e) continue;
      order.resize(e - s);
      std::iota(order.begin(), order.end(), s);
      std::stable_sort(order.begin(), order.end(), [&](int32_t x, int32_t y) { return at[x] < at[y]; });
      int all = 0;
      for (int32_t i : order) all += sign[i];
      int passed = 0;
      size_t next = 0;
      for (int64_t i = 0; i < n[a]; ++i) {
        const double p = o[a] + i * h + shift[a];
        while (next < order.size() && at[order[next]] < p) passed += sign[order[next++]];
        const int fromStart = -passed, fromEnd = all - passed;
        const int v = (fromStart > 0 ? 1 : 0) + (fromEnd > 0 ? 1 : 0);
        if (v) votes[size_t(base + i * stride[a])] += (uint8_t)v;
      }
    }
  }
  return votes;
}

const int kCellEdges[12][2] = {{0, 1}, {2, 3}, {4, 5}, {6, 7}, {0, 2}, {1, 3}, {4, 6}, {5, 7}, {0, 4}, {1, 5}, {2, 6}, {3, 7}};

// SPLIT[mask]: corner patterns that hold two sheets of surface through one point.
std::array<uint8_t, 256> splitTable() {
  std::array<uint8_t, 256> t{};
  const auto groups = [](int mask, int want) {
    int root[8] = {0, 1, 2, 3, 4, 5, 6, 7};
    const auto find = [&](int a) {
      while (root[a] != a) a = root[a];
      return a;
    };
    for (const auto& e : kCellEdges)
      if (((mask >> e[0]) & 1) == want && ((mask >> e[1]) & 1) == want) root[find(e[0])] = find(e[1]);
    bool seen[8] = {};
    int count = 0;
    for (int k = 0; k < 8; ++k)
      if (((mask >> k) & 1) == want && !seen[find(k)]) seen[find(k)] = true, count++;
    return count;
  };
  for (int m = 0; m < 256; ++m) t[m] = groups(m, 1) > 1 || groups(m, 0) > 1 ? 1 : 0;
  return t;
}

void wellComposed(std::vector<uint8_t>& s, const int64_t* n) {
  static const std::array<uint8_t, 256> SPLIT = splitTable();
  const int64_t nx = n[0], ny = n[1], nz = n[2];
  const int64_t sx = 1, sy = nx, sz = nx * ny;
  const int64_t offs[8] = {0, sx, sy, sx + sy, sz, sx + sz, sy + sz, sx + sy + sz};
  for (int round = 0; round < 30; ++round) {
    int changed = 0;
    for (int64_t z = 0; z + 1 < nz; ++z)
      for (int64_t y = 0; y + 1 < ny; ++y)
        for (int64_t x = 0; x + 1 < nx; ++x) {
          const int64_t p = x + nx * (y + ny * z);
          int mask = 0;
          for (int k = 0; k < 8; ++k)
            if (s[p + offs[k]]) mask |= 1 << k;
          if (!SPLIT[mask]) continue;
          for (int k = 0; k < 8; ++k) s[p + offs[k]] = 1;
          changed++;
        }
    if (!changed) return;
  }
}

Mesh surfaceNets(const std::vector<uint8_t>& s, const Grid& g) {
  const int64_t nx = g.n[0], ny = g.n[1], nz = g.n[2];
  std::vector<double> pos;
  std::vector<uint32_t> idx;
  const int64_t cx = nx - 1, cy = ny - 1;
  std::vector<int32_t> prev(size_t(cx * cy), -1), cur(size_t(cx * cy), -1);
  const auto at = [&](int64_t x, int64_t y, int64_t z) { return s[size_t(x + nx * (y + ny * z))]; };
  const auto quad = [&](int32_t a, int32_t b, int32_t c, int32_t d) {
    const auto dist = [&](int32_t u, int32_t v) {
      const double dx = pos[u * 3] - pos[v * 3], dy = pos[u * 3 + 1] - pos[v * 3 + 1], dz = pos[u * 3 + 2] - pos[v * 3 + 2];
      return dx * dx + dy * dy + dz * dz;
    };
    if (dist(a, c) <= dist(b, d)) idx.insert(idx.end(), {(uint32_t)a, (uint32_t)b, (uint32_t)c, (uint32_t)a, (uint32_t)c, (uint32_t)d});
    else idx.insert(idx.end(), {(uint32_t)a, (uint32_t)b, (uint32_t)d, (uint32_t)b, (uint32_t)c, (uint32_t)d});
  };
  for (int64_t z = 0; z < nz - 1; ++z) {
    std::swap(prev, cur);
    std::fill(cur.begin(), cur.end(), -1);
    for (int64_t y = 0; y < ny - 1; ++y)
      for (int64_t x = 0; x < nx - 1; ++x) {
        int mask = 0;
        for (int k = 0; k < 8; ++k)
          if (at(x + (k & 1), y + ((k >> 1) & 1), z + ((k >> 2) & 1))) mask |= 1 << k;
        if (mask == 0 || mask == 255) continue;
        double px = 0, py = 0, pz = 0;
        int m = 0;
        for (const auto& e : kCellEdges) {
          if (!((mask >> e[0]) & 1) == !((mask >> e[1]) & 1)) continue;
          px += double((e[0] & 1) + (e[1] & 1)) / 2;
          py += double(((e[0] >> 1) & 1) + ((e[1] >> 1) & 1)) / 2;
          pz += double(((e[0] >> 2) & 1) + ((e[1] >> 2) & 1)) / 2;
          m++;
        }
        const int32_t id = (int32_t)(pos.size() / 3);
        pos.push_back(g.o[0] + (x + px / m) * g.h);
        pos.push_back(g.o[1] + (y + py / m) * g.h);
        pos.push_back(g.o[2] + (z + pz / m) * g.h);
        cur[size_t(x + cx * y)] = id;
        const int inside0 = mask & 1;
        if (y > 0 && z > 0 && inside0 != ((mask >> 1) & 1)) {
          const int32_t a = id, b = cur[size_t(x + cx * (y - 1))], c = prev[size_t(x + cx * (y - 1))], d = prev[size_t(x + cx * y)];
          inside0 ? quad(a, b, c, d) : quad(a, d, c, b);
        }
        if (z > 0 && x > 0 && inside0 != ((mask >> 2) & 1)) {
          const int32_t a = id, b = prev[size_t(x + cx * y)], c = prev[size_t(x - 1 + cx * y)], d = cur[size_t(x - 1 + cx * y)];
          inside0 ? quad(a, b, c, d) : quad(a, d, c, b);
        }
        if (x > 0 && y > 0 && inside0 != ((mask >> 4) & 1)) {
          const int32_t a = id, b = cur[size_t(x - 1 + cx * y)], c = cur[size_t(x - 1 + cx * (y - 1))], d = cur[size_t(x + cx * (y - 1))];
          inside0 ? quad(a, b, c, d) : quad(a, d, c, b);
        }
      }
  }
  Mesh out;
  out.pos.resize(pos.size());
  for (size_t i = 0; i < pos.size(); ++i) out.pos[i] = (float)pos[i];
  out.idx = std::move(idx);
  // Facing: the volume must come out positive; else turn every triangle round.
  double vol = 0;
  const auto& p = out.pos;
  auto& t = out.idx;
  for (size_t f = 0; f < t.size(); f += 3) {
    const size_t a = size_t(t[f]) * 3, b = size_t(t[f + 1]) * 3, c = size_t(t[f + 2]) * 3;
    const double pa0 = p[a], pa1 = p[a + 1], pa2 = p[a + 2], pb0 = p[b], pb1 = p[b + 1], pb2 = p[b + 2], pc0 = p[c], pc1 = p[c + 1], pc2 = p[c + 2];
    vol += pa0 * (pb1 * pc2 - pb2 * pc1) - pa1 * (pb0 * pc2 - pb2 * pc0) + pa2 * (pb0 * pc1 - pb1 * pc0);
  }
  if (vol < 0)
    for (size_t f = 0; f < t.size(); f += 3) std::swap(t[f + 1], t[f + 2]);
  return out;
}

}  // namespace

StepOut applyRebuild(const Mesh& mesh, const nlohmann::json& params, const Tape&) {
  const double cell = params.is_object() && params.contains("cell") && params["cell"].is_number() ? params["cell"].get<double>() : NAN;
  if (!(cell > 0)) throw StepError("Choose a detail level.");
  const Bounds b = boundsOf(mesh.pos);
  const Grid grid = rebuildGrid(b, cell);
  std::vector<uint8_t> s = insideVotes(mesh, grid);
  // Inside: most of the six guesses agree.
  size_t inside = 0;
  for (uint8_t& v : s) {
    v = v >= 4 ? 1 : 0;
    inside += v;
  }
  if (!inside) throw StepError("Nothing to rebuild: this model encloses no space. A single surface needs a wall first (Shell \xE2\x80\xBA Hollow).");
  wellComposed(s, grid.n);
  Mesh out = surfaceNets(s, grid);
  // Each new corner back onto the old surface, if that is near.
  {
    const MeshBVH bvh(mesh.pos, mesh.idx);
    for (size_t v = 0; v < out.pos.size(); v += 3) {
      const auto hit = bvh.closestPointToPoint({out.pos[v], out.pos[v + 1], out.pos[v + 2]}, cell * 1.2);
      if (!hit) continue;
      for (int k = 0; k < 3; ++k) out.pos[v + k] = (float)hit->point[k];
    }
  }
  const size_t before = out.faceCount();
  // Thin out: the surface may move a fifth of a grid cell at most.
  StepOut thin = applyReduce(out, {{"target", 0.02}, {"tolerance", cell * 0.2}}, {});
  Mesh& m = thin.mesh;
  // Specks: lone bits of grid the rays got wrong.
  const auto twins = pairEdges(m.idx, m.vertexCount(), &m.pos).twins;
  const Parts parts = partsOf(m.faceCount(), twins);
  const int big = parts.sizes.empty() ? 0 : *std::max_element(parts.sizes.begin(), parts.sizes.end());
  std::vector<uint8_t> keepPart(parts.sizes.size());
  int specks = 0;
  for (size_t i = 0; i < parts.sizes.size(); ++i) {
    keepPart[i] = parts.sizes[i] >= std::max(24.0, big * 0.002);
    if (!keepPart[i]) specks++;
  }
  if (specks) {
    std::vector<uint32_t> keep;
    for (size_t f = 0; f < parts.part.size(); ++f)
      if (keepPart[parts.part[f]]) keep.insert(keep.end(), m.idx.begin() + f * 3, m.idx.begin() + f * 3 + 3);
    Compacted c = compact(m.pos, keep);
    m = std::move(c.mesh);
  }
  const size_t triangles = m.faceCount();
  return {std::move(m), {{"cell", cell}, {"made", before}, {"triangles", triangles}, {"specks", specks}}};
}

}  // namespace anvil
