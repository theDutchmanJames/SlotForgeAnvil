#include "intersect.h"
#include "stopjob.h"

#include <algorithm>
#include <array>
#include <atomic>
#include <cmath>

#include <tbb/parallel_for.h>
#include <tbb/parallel_invoke.h>

namespace anvil {

namespace {

using V3 = std::array<double, 3>;
V3 sub(const V3& a, const V3& b) { return {a[0] - b[0], a[1] - b[1], a[2] - b[2]}; }
V3 cross(const V3& a, const V3& b) { return {a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]}; }
double dot(const V3& a, const V3& b) { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; }

// The interval where a triangle meets the other's plane, along the line both planes share.
bool interval(const double p[3], const double d[3], double& t0, double& t1) {
  // The corner alone on its side of the plane, and the two others.
  int lone;
  if ((d[0] > 0) != (d[1] > 0) && (d[0] > 0) != (d[2] > 0)) lone = 0;
  else if ((d[1] > 0) != (d[0] > 0) && (d[1] > 0) != (d[2] > 0)) lone = 1;
  else lone = 2;
  const int a = (lone + 1) % 3, b = (lone + 2) % 3;
  if (d[lone] == d[a] || d[lone] == d[b]) return false;
  t0 = p[lone] + (p[a] - p[lone]) * d[lone] / (d[lone] - d[a]);
  t1 = p[lone] + (p[b] - p[lone]) * d[lone] / (d[lone] - d[b]);
  if (t0 > t1) std::swap(t0, t1);
  return true;
}

// Möller's triangle-triangle test (1997), without the coplanar case. fine: a corner this near the other's plane lies on it.
bool crosses(const V3 A[3], const V3 B[3], double fine) {
  const V3 n2 = cross(sub(B[1], B[0]), sub(B[2], B[0]));
  const double d2 = -dot(n2, B[0]);
  double da[3];
  const double s2 = std::sqrt(dot(n2, n2));
  for (int k = 0; k < 3; ++k) {
    da[k] = dot(n2, A[k]) + d2;
    if (std::fabs(da[k]) < fine * s2) da[k] = 0;
  }
  if ((da[0] > 0 && da[1] > 0 && da[2] > 0) || (da[0] < 0 && da[1] < 0 && da[2] < 0)) return false;
  const V3 n1 = cross(sub(A[1], A[0]), sub(A[2], A[0]));
  const double d1 = -dot(n1, A[0]);
  double db[3];
  const double s1 = std::sqrt(dot(n1, n1));
  for (int k = 0; k < 3; ++k) {
    db[k] = dot(n1, B[k]) + d1;
    if (std::fabs(db[k]) < fine * s1) db[k] = 0;
  }
  if ((db[0] > 0 && db[1] > 0 && db[2] > 0) || (db[0] < 0 && db[1] < 0 && db[2] < 0)) return false;
  if (da[0] == 0 && da[1] == 0 && da[2] == 0) return false;  // flat on each other: doubled, not crossing
  // A corner exactly on the other's plane counts as touching, not crossing.
  int za = (da[0] == 0) + (da[1] == 0) + (da[2] == 0), zb = (db[0] == 0) + (db[1] == 0) + (db[2] == 0);
  if (za || zb) return false;
  const V3 D = cross(n1, n2);
  int ax = 0;
  for (int k = 1; k < 3; ++k)
    if (std::fabs(D[k]) > std::fabs(D[ax])) ax = k;
  const double pa[3] = {A[0][ax], A[1][ax], A[2][ax]}, pb[3] = {B[0][ax], B[1][ax], B[2][ax]};
  double a0, a1, b0, b1;
  if (!interval(pa, da, a0, a1) || !interval(pb, db, b0, b1)) return false;
  return a1 > b0 && b1 > a0;
}

struct Node {
  float lo[3], hi[3];
  uint32_t start, count, left, right;
};

}  // namespace

std::vector<uint8_t> crossingTriangles(const std::vector<float>& pos, const std::vector<uint32_t>& idx) { return crossingTriangles(pos, idx, nullptr); }

std::vector<uint8_t> crossingTriangles(const std::vector<float>& pos, const std::vector<uint32_t>& idx, const std::vector<uint8_t>* from) {
  const uint32_t F = (uint32_t)(idx.size() / 3);
  std::vector<uint8_t> out(F);
  if (F < 2) return out;
  std::vector<std::array<float, 6>> box(F);
  parallelFor(uint32_t(0), F, [&](uint32_t f) {
    auto& b = box[f];
    for (int k = 0; k < 3; ++k) b[k] = INFINITY, b[k + 3] = -INFINITY;
    for (int c = 0; c < 3; ++c)
      for (int k = 0; k < 3; ++k) {
        const float x = pos[size_t(idx[f * 3 + c]) * 3 + k];
        b[k] = std::min(b[k], x), b[k + 3] = std::max(b[k + 3], x);
      }
  });
  // (corners are kept no finer than this: a crossing less deep is only how they were rounded)
  double fine = 1e-12;
  for (const float x : pos) fine = std::max(fine, std::fabs(double(x)) * 1.2e-7);
  std::vector<uint32_t> order(F);
  for (uint32_t f = 0; f < F; ++f) order[f] = f;
  // (a node's place follows from its count alone, so both halves can be built at once)
  const auto sizeOf = [](auto&& self, uint32_t count) -> uint32_t { return count <= 8 ? 1 : 1 + self(self, count / 2) + self(self, count - count / 2); };
  std::vector<Node> nodes(sizeOf(sizeOf, F));
  const auto build = [&](auto&& self, uint32_t start, uint32_t count, uint32_t id) -> uint32_t {
    Node n{};
    for (int k = 0; k < 3; ++k) n.lo[k] = INFINITY, n.hi[k] = -INFINITY;
    for (uint32_t i = start; i < start + count; ++i)
      for (int k = 0; k < 3; ++k) n.lo[k] = std::min(n.lo[k], box[order[i]][k]), n.hi[k] = std::max(n.hi[k], box[order[i]][k + 3]);
    if (count <= 8) {
      n.start = start, n.count = count;
      nodes[id] = n;
      return id;
    }
    int axis = 0;
    for (int k = 1; k < 3; ++k)
      if (n.hi[k] - n.lo[k] > n.hi[axis] - n.lo[axis]) axis = k;
    const uint32_t mid = start + count / 2;
    std::nth_element(order.begin() + start, order.begin() + mid, order.begin() + start + count,
                     [&](uint32_t a, uint32_t b) { return box[a][axis] + box[a][axis + 3] < box[b][axis] + box[b][axis + 3]; });
    n.count = 0;
    n.left = id + 1, n.right = id + 1 + sizeOf(sizeOf, mid - start);
    if (count > 20000) tbb::parallel_invoke([&] { self(self, start, mid - start, n.left); }, [&] { self(self, mid, start + count - mid, n.right); });
    else self(self, start, mid - start, n.left), self(self, mid, start + count - mid, n.right);
    nodes[id] = n;
    return id;
  };
  build(build, 0, F, 0);
  const auto corner = [&](uint32_t v) { return V3{pos[size_t(v) * 3], pos[size_t(v) * 3 + 1], pos[size_t(v) * 3 + 2]}; };
  std::vector<std::atomic<uint8_t>> hit(from ? F : 0);
  parallelFor(uint32_t(0), F, [&](uint32_t f) {
    if (from && !(*from)[f]) return;
    const auto& b = box[f];
    const uint32_t a0 = idx[f * 3], a1 = idx[f * 3 + 1], a2 = idx[f * 3 + 2];
    const V3 A[3] = {corner(a0), corner(a1), corner(a2)};
    uint32_t stack[96];
    int top = 0;
    stack[top++] = 0;
    while (top) {
      const Node& n = nodes[stack[--top]];
      bool overlap = true;
      for (int k = 0; k < 3; ++k)
        if (n.hi[k] < b[k] || n.lo[k] > b[k + 3]) overlap = false;
      if (!overlap) continue;
      if (n.count) {
        for (uint32_t i = n.start; i < n.start + n.count; ++i) {
          const uint32_t g = order[i];
          if (g == f) continue;
          const uint32_t b0 = idx[g * 3], b1 = idx[g * 3 + 1], b2 = idx[g * 3 + 2];
          if (b0 == a0 || b0 == a1 || b0 == a2 || b1 == a0 || b1 == a1 || b1 == a2 || b2 == a0 || b2 == a1 || b2 == a2) continue;
          const auto& c = box[g];
          bool o = true;
          for (int k = 0; k < 3; ++k)
            if (c[k + 3] < b[k] || c[k] > b[k + 3]) o = false;
          if (!o) continue;
          const V3 B[3] = {corner(b0), corner(b1), corner(b2)};
          if (crosses(A, B, fine)) {
            out[f] = 1;
            if (!from) return;
            hit[g].store(1, std::memory_order_relaxed);
          }
        }
      } else if (top + 2 <= 96) {
        stack[top++] = n.left;
        stack[top++] = n.right;
      }
    }
  });
  for (uint32_t f = 0; f < hit.size(); ++f) out[f] |= hit[f].load(std::memory_order_relaxed);
  return out;
}

}  // namespace anvil
