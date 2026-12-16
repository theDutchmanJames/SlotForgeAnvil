// Ported from src/geometry/topology.ts (pairEdges, pairAround, partsOf,
// boundaryLoops, splitTouching) and engine.ts (compact).
#include "mesh.h"

#include <algorithm>
#include <array>
#include <cmath>
#include <cstdlib>

namespace anvil {

double jsHypot(const double* values, int count) {
  double max = 0;
  bool nan = false;
  double abs[8];
  for (int i = 0; i < count; ++i) {
    abs[i] = std::fabs(values[i]);
    if (std::isnan(abs[i])) nan = true;
    else if (abs[i] > max) max = abs[i];
  }
  if (std::isinf(max)) return INFINITY;
  if (nan) return NAN;
  if (max == 0) return 0;
  double sum = 0, compensation = 0;
  for (int i = 0; i < count; ++i) {
    const double n = abs[i] / max;
    const double summand = n * n - compensation;
    const double preliminary = sum + summand;
    compensation = (preliminary - sum) - summand;
    sum = preliminary;
  }
  return std::sqrt(sum) * max;
}

namespace {

using V3 = std::array<double, 3>;
V3 cr(const V3& x, const V3& y) { return {x[1] * y[2] - x[2] * y[1], x[2] * y[0] - x[0] * y[2], x[0] * y[1] - x[1] * y[0]}; }
double dt(const V3& x, const V3& y) { return x[0] * y[0] + x[1] * y[1] + x[2] * y[2]; }

// Where more than two triangles meet on an edge, pair them the way they sit
// around it. False if it does not work out.
bool pairAround(const std::vector<int>& group, const std::vector<uint32_t>& idx, const std::vector<float>& p,
                std::vector<std::pair<int, int>>& pairs) {
  const int e0 = group[0];
  const uint32_t a = idx[e0], b = idx[nextEdge(e0)];
  const V3 A = {p[a * 3], p[a * 3 + 1], p[a * 3 + 2]};
  V3 d = {p[b * 3] - A[0], p[b * 3 + 1] - A[1], p[b * 3 + 2] - A[2]};
  const double dl = jsHypot(d[0], d[1], d[2]);
  if (!dl) return false;
  for (double& x : d) x /= dl;
  const V3 pick = std::fabs(d[0]) < 0.9 ? V3{1, 0, 0} : V3{0, 1, 0};
  const V3 u = cr(d, pick);
  const double ul = jsHypot(u[0], u[1], u[2]);
  const V3 U = {u[0] / ul, u[1] / ul, u[2] / ul};
  const V3 W = cr(d, U);
  struct Wing {
    int e;
    double angle;
    bool intoMaterial;
  };
  std::vector<Wing> wings;
  for (int e : group) {
    const uint32_t c = idx[nextEdge(nextEdge(e))];
    const V3 w = {p[c * 3] - A[0], p[c * 3 + 1] - A[1], p[c * 3 + 2] - A[2]};
    const int f = e / 3;
    const uint32_t i0 = idx[f * 3] * 3, i1 = idx[f * 3 + 1] * 3, i2 = idx[f * 3 + 2] * 3;
    const V3 n = cr({(double)p[i1] - p[i0], (double)p[i1 + 1] - p[i0 + 1], (double)p[i1 + 2] - p[i0 + 2]},
                    {(double)p[i2] - p[i0], (double)p[i2 + 1] - p[i0 + 1], (double)p[i2 + 2] - p[i0 + 2]});
    const double ww0 = dt(w, U), ww1 = dt(w, W);
    const V3 sweep = cr(d, w);
    wings.push_back({e, std::atan2(ww1, ww0), dt(sweep, n) < 0});
  }
  std::stable_sort(wings.begin(), wings.end(), [](const Wing& x, const Wing& y) { return x.angle < y.angle; });
  const size_t n = wings.size();
  if (n % 2) return false;
  const size_t offset = wings[0].intoMaterial ? 0 : 1;
  pairs.clear();
  for (size_t i = 0; i < n; i += 2) {
    const int x = wings[(i + offset) % n].e, y = wings[(i + offset + 1) % n].e;
    if (idx[x] == idx[y]) return false;
    pairs.emplace_back(x, y);
  }
  return true;
}

}  // namespace

EdgePairs pairEdges(const std::vector<uint32_t>& idx, size_t vertexCount, const std::vector<float>* pos) {
  EdgePairs out;
  out.twins.assign(idx.size(), -1);
  // Half-edges by their edge, in the order they come (as the old code met them).
  std::unordered_map<uint64_t, std::vector<int>> groups;
  groups.reserve(idx.size());
  std::vector<uint64_t> order;
  for (size_t e = 0; e < idx.size(); ++e) {
    const uint64_t a = idx[e], b = idx[nextEdge((int)e)];
    const uint64_t key = a < b ? a * vertexCount + b : b * vertexCount + a;
    auto& g = groups[key];
    if (g.empty()) order.push_back(key);
    g.push_back((int)e);
  }
  std::vector<std::pair<int, int>> pairs;
  for (uint64_t key : order) {
    const std::vector<int>& g = groups[key];
    if (g.size() == 1) continue;
    if (g.size() == 2) {
      out.twins[g[0]] = g[1];
      out.twins[g[1]] = g[0];
      continue;
    }
    out.crowded++;
    if (pos && pairAround(g, idx, *pos, pairs)) {
      for (auto [x, y] : pairs) out.twins[x] = y, out.twins[y] = x;
      continue;
    }
    std::vector<int> fwd, back;
    for (int e : g) {
      if (idx[e] < idx[nextEdge(e)]) fwd.push_back(e);
      if (idx[e] > idx[nextEdge(e)]) back.push_back(e);
    }
    for (size_t i = 0; i < std::min(fwd.size(), back.size()); ++i) out.twins[fwd[i]] = back[i], out.twins[back[i]] = fwd[i];
  }
  return out;
}

Parts partsOf(size_t faceCount, const std::vector<int32_t>& twins) {
  Parts out;
  out.part.assign(faceCount, -1);
  std::vector<int> stack;
  for (size_t f = 0; f < faceCount; ++f) {
    if (out.part[f] >= 0) continue;
    const int id = (int)out.sizes.size();
    int n = 0;
    out.part[f] = id;
    stack.push_back((int)f);
    while (!stack.empty()) {
      const int g = stack.back();
      stack.pop_back();
      n++;
      for (int e = g * 3; e < g * 3 + 3; ++e) {
        const int t = twins[e];
        if (t < 0) continue;
        const int h = faceOf(t);
        if (out.part[h] < 0) {
          out.part[h] = id;
          stack.push_back(h);
        }
      }
    }
    out.sizes.push_back(n);
  }
  return out;
}

std::vector<std::vector<uint32_t>> boundaryLoops(const std::vector<uint32_t>& idx, const std::vector<int32_t>& twins) {
  // vertex → open half-edges leaving it (reversed direction), in the order met
  std::unordered_map<uint32_t, std::vector<uint32_t>> start;
  for (size_t e = 0; e < idx.size(); ++e) {
    if (twins[e] >= 0) continue;
    const uint32_t a = idx[e], b = idx[nextEdge((int)e)];
    start[b].push_back(a);
  }
  std::vector<uint32_t> keys;
  keys.reserve(start.size());
  for (auto& [k, _] : start) keys.push_back(k);
  std::sort(keys.begin(), keys.end());
  std::unordered_set<uint64_t> used;
  const auto key = [](uint32_t v, uint32_t w) { return (uint64_t(v) << 32) | w; };
  std::vector<std::vector<uint32_t>> loops;
  for (uint32_t v0 : keys) {
    for (uint32_t first : start[v0]) {
      if (used.count(key(v0, first))) continue;
      std::vector<uint32_t> loop = {v0};
      used.insert(key(v0, first));
      uint32_t v = first;
      bool ok = true;
      while (v != v0) {
        loop.push_back(v);
        auto it = start.find(v);
        bool found = false;
        uint32_t w = 0;
        if (it != start.end())
          for (uint32_t c : it->second)
            if (!used.count(key(v, c))) {
              w = c;
              found = true;
              break;
            }
        if (!found || loop.size() > idx.size()) {
          ok = false;
          break;
        }
        used.insert(key(v, w));
        v = w;
      }
      if (ok && loop.size() >= 3) loops.push_back(std::move(loop));
    }
  }
  return loops;
}

Split splitTouching(const std::vector<float>& pos, const std::vector<uint32_t>& idx, const std::vector<int32_t>& twins) {
  const size_t corners = idx.size();
  std::vector<int> root(corners);
  for (size_t c = 0; c < corners; ++c) root[c] = (int)c;
  const auto find = [&](int c) {
    while (root[c] != c) c = root[c] = root[root[c]];
    return c;
  };
  const auto unite = [&](int a, int b) {
    a = find(a);
    b = find(b);
    if (a != b) root[a] = b;
  };
  for (size_t e = 0; e < corners; ++e) {
    const int t = twins[e];
    if (t < (int)e) continue;
    if (idx[e] == idx[nextEdge(t)]) {
      unite((int)e, nextEdge(t));
      unite(nextEdge((int)e), t);
    } else {
      unite((int)e, t);
      unite(nextEdge((int)e), nextEdge(t));
    }
  }
  std::unordered_map<int, uint32_t> vertexOf;
  std::vector<uint8_t> used(pos.size() / 3);
  Split out;
  uint32_t vertexCount = (uint32_t)(pos.size() / 3);
  out.mesh.idx.resize(corners);
  for (size_t c = 0; c < corners; ++c) {
    const int r = find((int)c);
    const uint32_t v = idx[c];
    auto it = vertexOf.find(r);
    uint32_t id;
    if (it == vertexOf.end()) {
      if (!used[v]) {
        used[v] = 1;
        id = v;
      } else {
        id = vertexCount++;
        out.extra.push_back(v);
      }
      vertexOf.emplace(r, id);
    } else id = it->second;
    out.mesh.idx[c] = id;
  }
  out.mesh.pos = pos;
  out.mesh.pos.resize(size_t(vertexCount) * 3);
  for (size_t i = 0; i < out.extra.size(); ++i)
    for (int k = 0; k < 3; ++k) out.mesh.pos[(pos.size() / 3 + i) * 3 + k] = pos[out.extra[i] * 3 + k];
  out.split = (int)out.extra.size();
  return out;
}

Compacted compact(const std::vector<float>& pos, const std::vector<uint32_t>& idx, const std::vector<uint8_t>* flags) {
  std::vector<int32_t> map(pos.size() / 3, -1);
  int32_t n = 0;
  for (uint32_t v : idx)
    if (map[v] < 0) map[v] = n++;
  Compacted out;
  out.mesh.pos.resize(size_t(n) * 3);
  if (flags) out.flags.assign(n, 0);
  for (size_t v = 0; v < map.size(); ++v)
    if (map[v] >= 0) {
      for (int k = 0; k < 3; ++k) out.mesh.pos[size_t(map[v]) * 3 + k] = pos[v * 3 + k];
      if (flags) out.flags[map[v]] = (*flags)[v];
    }
  out.mesh.idx.resize(idx.size());
  for (size_t i = 0; i < idx.size(); ++i) out.mesh.idx[i] = (uint32_t)map[idx[i]];
  return out;
}

Cleaned cleanFaces(const std::vector<uint32_t>& idx) {
  const size_t F = idx.size() / 3;
  std::vector<uint8_t> keep(F, 1);
  Cleaned out;
  struct Key {
    uint32_t a, b, c;
    bool operator==(const Key& o) const { return a == o.a && b == o.b && c == o.c; }
  };
  struct Hash {
    size_t operator()(const Key& k) const { return (size_t(k.a) * 73856093) ^ (size_t(k.b) * 19349663) ^ (size_t(k.c) * 83492791); }
  };
  std::unordered_map<Key, uint32_t, Hash> seen;
  for (size_t f = 0; f < F; ++f) {
    const uint32_t a = idx[f * 3], b = idx[f * 3 + 1], c = idx[f * 3 + 2];
    if (a == b || b == c || a == c) {
      keep[f] = 0;
      out.collapsed++;
      continue;
    }
    uint32_t s[3] = {a, b, c};
    std::sort(s, s + 3);
    auto [it, fresh] = seen.emplace(Key{s[0], s[1], s[2]}, (uint32_t)f);
    if (fresh) continue;
    const uint32_t other = it->second;
    const uint32_t o[3] = {idx[other * 3], idx[other * 3 + 1], idx[other * 3 + 2]};
    const int i = o[0] == a ? 0 : o[1] == a ? 1 : o[2] == a ? 2 : -1;
    const bool same = o[(i + 1) % 3] == b;
    keep[f] = 0;
    out.doubled++;
    if (!same && keep[other]) {
      keep[other] = 0;
      out.doubled++;
    }
  }
  for (size_t f = 0; f < F; ++f)
    if (keep[f]) out.idx.insert(out.idx.end(), idx.begin() + f * 3, idx.begin() + f * 3 + 3);
  return out;
}

Flips consistentFlips(const std::vector<uint32_t>& idx, const std::vector<int32_t>& twins) {
  const size_t n = idx.size() / 3;
  Flips out;
  out.flip.assign(n, 0);
  std::vector<uint8_t> seen(n);
  std::vector<int> stack, members;
  for (size_t root = 0; root < n; ++root) {
    if (seen[root]) continue;
    seen[root] = 1;
    stack.push_back((int)root);
    members.clear();
    while (!stack.empty()) {
      const int f = stack.back();
      stack.pop_back();
      members.push_back(f);
      for (int e = f * 3; e < f * 3 + 3; ++e) {
        const int t = twins[e];
        if (t < 0) continue;
        const int g = faceOf(t);
        const bool sameDir = idx[e] == idx[t];
        const uint8_t want = out.flip[f] ^ (sameDir ? 1 : 0);
        if (!seen[g]) {
          seen[g] = 1;
          out.flip[g] = want;
          stack.push_back(g);
        }
      }
    }
    size_t flipped = 0;
    for (int f : members) flipped += out.flip[f];
    if (flipped * 2 > members.size())
      for (int f : members) out.flip[f] ^= 1;
    for (int f : members) out.changed += out.flip[f];
  }
  return out;
}

std::vector<uint32_t> applyFlips(const std::vector<uint32_t>& idx, const std::vector<uint8_t>& flip) {
  std::vector<uint32_t> out = idx;
  for (size_t f = 0; f < flip.size(); ++f)
    if (flip[f]) std::swap(out[f * 3 + 1], out[f * 3 + 2]);
  return out;
}

std::vector<uint32_t> detachCrowded(const std::vector<uint32_t>& idx, size_t V, int& detached) {
  std::unordered_map<uint64_t, std::vector<int>> groups;
  std::vector<uint64_t> order;
  for (size_t e = 0; e < idx.size(); ++e) {
    const uint64_t a = idx[e], b = idx[nextEdge((int)e)];
    const uint64_t key = a < b ? a * V + b : b * V + a;
    auto& g = groups[key];
    if (g.empty()) order.push_back(key);
    g.push_back((int)e);
  }
  std::unordered_set<int> drop;
  std::vector<int> live;
  for (uint64_t key : order) {
    const auto& g = groups[key];
    if (g.size() <= 2) continue;
    live.clear();
    for (int e : g)
      if (!drop.count(faceOf(e))) live.push_back(e);
    if (live.empty()) continue;
    const int first = live[0];
    int partner = -1;
    for (int e : live)
      if (idx[e] != idx[first]) {
        partner = e;
        break;
      }
    for (int e : live)
      if (e != first && e != partner) drop.insert(faceOf(e));
  }
  detached = (int)drop.size();
  if (drop.empty()) return idx;
  std::vector<uint32_t> out;
  for (size_t f = 0; f < idx.size() / 3; ++f)
    if (!drop.count((int)f)) out.insert(out.end(), idx.begin() + f * 3, idx.begin() + f * 3 + 3);
  return out;
}

Bounds boundsOf(const std::vector<float>& pos) {
  Bounds b;
  for (int k = 0; k < 3; ++k) b.min[k] = INFINITY, b.max[k] = -INFINITY;
  for (size_t i = 0; i < pos.size(); i += 3)
    for (int k = 0; k < 3; ++k) {
      const double v = pos[i + k];
      if (v < b.min[k]) b.min[k] = v;
      if (v > b.max[k]) b.max[k] = v;
    }
  if (pos.empty())
    for (int k = 0; k < 3; ++k) b.min[k] = b.max[k] = 0;
  for (int k = 0; k < 3; ++k) b.size[k] = b.max[k] - b.min[k];
  return b;
}

double loopLength(const std::vector<double>& p, const std::vector<uint32_t>& loop) {
  double s = 0;
  for (size_t i = 0; i < loop.size(); ++i) {
    const size_t a = loop[i] * 3, b = loop[(i + 1) % loop.size()] * 3;
    s += jsHypot(p[a] - p[b], p[a + 1] - p[b + 1], p[a + 2] - p[b + 2]);
  }
  return s;
}

}  // namespace anvil
