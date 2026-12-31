// Reduce (ported from src/geometry/reduce.ts): fewer triangles, same shape,
// by quadric edge collapse (Garland & Heckbert). The queue, its ties and the
// order corners are visited in are the old code's, so the result is too.
#include <algorithm>
#include <array>
#include <cmath>

#include "mesh.h"
#include "steps.h"
#include "stopjob.h"

namespace anvil {

namespace {

struct EdgeItem {
  uint32_t a, b, sa, sb;
};

// The old code's binary heap, step for step (its ties decide the order).
struct Heap {
  std::vector<double> cost;
  std::vector<EdgeItem> item;
  size_t size() const { return cost.size(); }
  void push(double c, EdgeItem it) {
    size_t i = cost.size();
    cost.push_back(c);
    item.push_back(it);
    while (i > 0) {
      const size_t p = (i - 1) >> 1;
      if (cost[p] <= c) break;
      cost[i] = cost[p];
      item[i] = item[p];
      i = p;
    }
    cost[i] = c;
    item[i] = it;
  }
  std::pair<double, EdgeItem> pop() {
    const EdgeItem top = item[0];
    const double topCost = cost[0];
    const double lastC = cost.back();
    const EdgeItem lastI = item.back();
    cost.pop_back();
    item.pop_back();
    if (!cost.empty()) {
      size_t i = 0;
      const size_t n = cost.size();
      for (;;) {
        size_t m = 2 * i + 1;
        if (m >= n) break;
        if (m + 1 < n && cost[m + 1] < cost[m]) m++;
        if (cost[m] >= lastC) break;
        cost[i] = cost[m];
        item[i] = item[m];
        i = m;
      }
      cost[i] = lastC;
      item[i] = lastI;
    }
    return {topCost, top};
  }
};

}  // namespace

StepOut applyReduce(const Mesh& mesh, const nlohmann::json& params, const Tape&) {
  const auto opt = [&](const char* k, double dflt) {
    if (!params.is_object() || !params.contains(k) || params[k].is_null()) return dflt;
    return params[k].is_number() ? params[k].get<double>() : NAN;
  };
  const double target = opt("target", 0.5), tolerance = opt("tolerance", 0.05);
  if (!(target > 0 && target <= 1)) throw StepError("Choose how many triangles to keep.");
  if (!(tolerance > 0)) throw StepError("Enter how far the shape may move.");
  const uint32_t V = (uint32_t)mesh.vertexCount(), F = (uint32_t)mesh.faceCount();
  std::vector<double> pos(mesh.pos.begin(), mesh.pos.end());
  std::vector<int32_t> tri(mesh.idx.begin(), mesh.idx.end());
  std::vector<uint8_t> alive(F, 1);
  std::vector<double> Q(size_t(V) * 10, 0.0);
  std::vector<std::vector<uint32_t>> vf(V);
  for (uint32_t f = 0; f < F; ++f)
    for (int k = 0; k < 3; ++k) vf[tri[f * 3 + k]].push_back(f);

  const auto addPlane = [&](uint32_t v, double a, double b, double c, double d, double w) {
    double* q = &Q[size_t(v) * 10];
    q[0] += w * a * a; q[1] += w * a * b; q[2] += w * a * c; q[3] += w * a * d;
    q[4] += w * b * b; q[5] += w * b * c; q[6] += w * b * d;
    q[7] += w * c * c; q[8] += w * c * d; q[9] += w * d * d;
  };
  const auto normalOf = [&](uint32_t f, double* out) {
    const size_t a = size_t(tri[f * 3]) * 3, b = size_t(tri[f * 3 + 1]) * 3, c = size_t(tri[f * 3 + 2]) * 3;
    const double ux = pos[b] - pos[a], uy = pos[b + 1] - pos[a + 1], uz = pos[b + 2] - pos[a + 2];
    const double vx = pos[c] - pos[a], vy = pos[c + 1] - pos[a + 1], vz = pos[c + 2] - pos[a + 2];
    out[0] = uy * vz - uz * vy;
    out[1] = uz * vx - ux * vz;
    out[2] = ux * vy - uy * vx;
  };
  double n[3];
  for (uint32_t f = 0; f < F; ++f) {
    normalOf(f, n);
    const double l = jsHypot(n[0], n[1], n[2]);
    if (!l) continue;
    const double a = n[0] / l, b = n[1] / l, c = n[2] / l;
    const size_t p = size_t(tri[f * 3]) * 3;
    const double d = -(a * pos[p] + b * pos[p + 1] + c * pos[p + 2]);
    for (int k = 0; k < 3; ++k) addPlane(tri[f * 3 + k], a, b, c, d, 1);
  }
  // Open edges: a steep plane along each one keeps the outline where it is.
  OrderedMap<uint64_t, int> edgeFaces;
  const auto ekey = [V](uint64_t a, uint64_t b) { return a < b ? a * V + b : b * V + a; };
  for (uint32_t f = 0; f < F; ++f)
    for (int k = 0; k < 3; ++k) edgeFaces[ekey(tri[f * 3 + k], tri[f * 3 + (k + 1) % 3])] += 1;
  std::vector<uint8_t> border(V);
  for (uint32_t f = 0; f < F; ++f)
    for (int k = 0; k < 3; ++k) {
      const uint32_t a = tri[f * 3 + k], b = tri[f * 3 + (k + 1) % 3];
      if (*edgeFaces.find(ekey(a, b)) != 1) continue;
      border[a] = border[b] = 1;
      normalOf(f, n);
      const double ex = pos[b * 3] - pos[a * 3], ey = pos[b * 3 + 1] - pos[a * 3 + 1], ez = pos[b * 3 + 2] - pos[a * 3 + 2];
      double px = ey * n[2] - ez * n[1], py = ez * n[0] - ex * n[2], pz = ex * n[1] - ey * n[0];
      const double l = jsHypot(px, py, pz);
      if (!l) continue;
      px /= l; py /= l; pz /= l;
      const double d = -(px * pos[a * 3] + py * pos[a * 3 + 1] + pz * pos[a * 3 + 2]);
      addPlane(a, px, py, pz, d, 1000);
      addPlane(b, px, py, pz, d, 1000);
    }

  double qs[10];
  // Best point for merging a and b, and its cost.
  const auto plan = [&](uint32_t a, uint32_t b, std::array<double, 3>& best) {
    for (int i = 0; i < 10; ++i) qs[i] = Q[size_t(a) * 10 + i] + Q[size_t(b) * 10 + i];
    const double q0 = qs[0], q1 = qs[1], q2 = qs[2], q3 = qs[3], q4 = qs[4], q5 = qs[5], q6 = qs[6], q7 = qs[7], q8 = qs[8];
    const double det = q0 * (q4 * q7 - q5 * q5) - q1 * (q1 * q7 - q5 * q2) + q2 * (q1 * q5 - q4 * q2);
    std::array<double, 3> cand[4];
    int nc = 0;
    if (std::fabs(det) > 1e-12) {
      const double x = -(q3 * (q4 * q7 - q5 * q5) - q1 * (q6 * q7 - q5 * q8) + q2 * (q6 * q5 - q4 * q8)) / det;
      const double y = -(q0 * (q6 * q7 - q8 * q5) - q3 * (q1 * q7 - q5 * q2) + q2 * (q1 * q8 - q6 * q2)) / det;
      const double z = -(q0 * (q4 * q8 - q5 * q6) - q1 * (q1 * q8 - q6 * q2) + q3 * (q1 * q5 - q4 * q2)) / det;
      if (std::isfinite(x + y + z)) cand[nc++] = {x, y, z};
    }
    const std::array<double, 3> A = {pos[a * 3], pos[a * 3 + 1], pos[a * 3 + 2]}, B = {pos[b * 3], pos[b * 3 + 1], pos[b * 3 + 2]};
    cand[nc++] = A;
    cand[nc++] = B;
    cand[nc++] = {(A[0] + B[0]) / 2, (A[1] + B[1]) / 2, (A[2] + B[2]) / 2};
    double bestCost = INFINITY;
    for (int i = 0; i < nc; ++i) {
      const auto& p = cand[i];
      const double c = qs[0] * p[0] * p[0] + 2 * qs[1] * p[0] * p[1] + 2 * qs[2] * p[0] * p[2] + 2 * qs[3] * p[0] +
                       qs[4] * p[1] * p[1] + 2 * qs[5] * p[1] * p[2] + 2 * qs[6] * p[1] +
                       qs[7] * p[2] * p[2] + 2 * qs[8] * p[2] + qs[9];
      if (c < bestCost) best = p, bestCost = c;
    }
    // A long thin collapse is never worth it if the points are far apart.
    const double d = jsHypot(A[0] - B[0], A[1] - B[1], A[2] - B[2]);
    return std::max(0.0, bestCost) + 1e-9 * d;
  };

  std::vector<uint32_t> stamp(V);
  Heap heap;
  std::array<double, 3> scratch;
  const auto pushEdge = [&](uint32_t a, uint32_t b) { heap.push(plan(a, b, scratch), {a, b, stamp[a], stamp[b]}); };
  for (auto& [key, _] : edgeFaces.items) pushEdge((uint32_t)(key / V), (uint32_t)(key % V));

  const uint32_t goal = std::max<uint32_t>(4, (uint32_t)std::floor(F * target));
  const double limit = tolerance * tolerance;
  uint32_t faces = F;
  // The corners round v, in the order the old code's Set held them.
  std::vector<uint32_t> ringBuf;
  std::vector<uint32_t> seenAt(V, UINT32_MAX);
  uint32_t ringGen = 0;
  const auto ring = [&](uint32_t v, std::vector<uint32_t>& out) {
    out.clear();
    ++ringGen;
    for (uint32_t f : vf[v])
      if (alive[f])
        for (int k = 0; k < 3; ++k) {
          const uint32_t w = tri[f * 3 + k];
          if (seenAt[w] != ringGen) seenAt[w] = ringGen, out.push_back(w);
        }
    out.erase(std::remove(out.begin(), out.end(), v), out.end());
  };
  std::vector<uint32_t> ra, rb, shared;
  double before[3], after[3];
  double worst = 0;
  std::array<double, 3> p;
  while (faces > goal && heap.size()) {
    stopPoint();
    const auto [cost, e] = heap.pop();
    const uint32_t a = e.a, b = e.b;
    if (stamp[a] != e.sa || stamp[b] != e.sb) continue;
    if (cost > limit) break;
    // Both corners must still be connected by a live triangle.
    shared.clear();
    for (uint32_t f : vf[a])
      if (alive[f] && ((uint32_t)tri[f * 3] == b || (uint32_t)tri[f * 3 + 1] == b || (uint32_t)tri[f * 3 + 2] == b)) shared.push_back(f);
    if (shared.empty()) continue;
    // Keep the surface a surface: the two rings may only share the triangles' third corners.
    ring(a, ra);
    ring(b, rb);
    ++ringGen;
    for (uint32_t v : rb) seenAt[v] = ringGen;
    size_t common = 0;
    for (uint32_t v : ra)
      if (seenAt[v] == ringGen) common++;
    if (common != shared.size()) continue;
    if (border[a] && border[b] && shared.size() != 1) continue;
    plan(a, b, p);
    // No triangle may turn over or collapse.
    bool ok = true;
    for (uint32_t v : {a, b}) {
      for (uint32_t f : vf[v]) {
        if (!alive[f] || std::find(shared.begin(), shared.end(), f) != shared.end()) continue;
        normalOf(f, before);
        struct Saved {
          uint32_t w;
          double x, y, z;
        } saved[3];
        int ns = 0;
        for (int k = 0; k < 3; ++k) {
          const uint32_t w = tri[f * 3 + k];
          if (w == a || w == b) {
            saved[ns++] = {w, pos[w * 3], pos[w * 3 + 1], pos[w * 3 + 2]};
            pos[w * 3] = p[0];
            pos[w * 3 + 1] = p[1];
            pos[w * 3 + 2] = p[2];
          }
        }
        normalOf(f, after);
        for (int i = 0; i < ns; ++i) {
          pos[saved[i].w * 3] = saved[i].x;
          pos[saved[i].w * 3 + 1] = saved[i].y;
          pos[saved[i].w * 3 + 2] = saved[i].z;
        }
        const double lb = jsHypot(before[0], before[1], before[2]), la = jsHypot(after[0], after[1], after[2]);
        if (la < lb * 1e-3 || before[0] * after[0] + before[1] * after[1] + before[2] * after[2] < 0.3 * lb * la) {
          ok = false;
          break;
        }
      }
      if (!ok) break;
    }
    if (!ok) continue;
    // Merge b into a.
    pos[a * 3] = p[0];
    pos[a * 3 + 1] = p[1];
    pos[a * 3 + 2] = p[2];
    for (uint32_t f : shared) {
      alive[f] = 0;
      faces--;
    }
    for (uint32_t f : vf[b]) {
      if (!alive[f]) continue;
      for (int k = 0; k < 3; ++k)
        if ((uint32_t)tri[f * 3 + k] == b) tri[f * 3 + k] = a;
      vf[a].push_back(f);
    }
    vf[b].clear();
    vf[a].erase(std::remove_if(vf[a].begin(), vf[a].end(), [&](uint32_t f) { return !alive[f]; }), vf[a].end());
    for (int i = 0; i < 10; ++i) Q[size_t(a) * 10 + i] += Q[size_t(b) * 10 + i];
    border[a] = border[a] | border[b];
    worst = std::max(worst, cost);
    stamp[a]++;
    stamp[b]++;
    ring(a, ra);
    for (uint32_t v : ra) pushEdge(a, v);
  }

  std::vector<uint32_t> out;
  for (uint32_t f = 0; f < F; ++f)
    if (alive[f]) out.insert(out.end(), {(uint32_t)tri[f * 3], (uint32_t)tri[f * 3 + 1], (uint32_t)tri[f * 3 + 2]});
  std::vector<int32_t> map(V, -1);
  int32_t m = 0;
  for (uint32_t v : out)
    if (map[v] < 0) map[v] = m++;
  Mesh res;
  res.pos.resize(size_t(m) * 3);
  for (uint32_t v = 0; v < V; ++v)
    if (map[v] >= 0)
      for (int k = 0; k < 3; ++k) res.pos[size_t(map[v]) * 3 + k] = (float)pos[v * 3 + k];
  res.idx.resize(out.size());
  for (size_t i = 0; i < out.size(); ++i) res.idx[i] = (uint32_t)map[out[i]];
  return {std::move(res), {{"before", F}, {"after", out.size() / 3}, {"moved", std::sqrt(worst)}}};
}

}  // namespace anvil
