#include "bvh.h"

#include <algorithm>
#include <cmath>

namespace anvil {

namespace {

constexpr int kTargetLeafSize = 10;
constexpr int kMaxDepth = 40;
constexpr double kFloat32Epsilon = 5.9604644775390625e-08;  // Math.pow(2, -24)

// getBounds (computeBoundsUtils.js): the box and the centres' box of a range, as float32.
void getBounds(const std::vector<float>& b, uint32_t offset, uint32_t count, float* target, float* centroid) {
  double mn[3] = {INFINITY, INFINITY, INFINITY}, mx[3] = {-INFINITY, -INFINITY, -INFINITY};
  double cmn[3] = {INFINITY, INFINITY, INFINITY}, cmx[3] = {-INFINITY, -INFINITY, -INFINITY};
  for (size_t i = size_t(offset) * 6, end = size_t(offset + count) * 6; i < end; i += 6)
    for (int d = 0; d < 3; ++d) {
      const double c = b[i + 2 * d], h = b[i + 2 * d + 1];
      const double l = c - h, r = c + h;
      if (l < mn[d]) mn[d] = l;
      if (r > mx[d]) mx[d] = r;
      if (c < cmn[d]) cmn[d] = c;
      if (c > cmx[d]) cmx[d] = c;
    }
  for (int d = 0; d < 3; ++d) {
    target[d] = (float)mn[d], target[d + 3] = (float)mx[d];
    centroid[d] = (float)cmn[d], centroid[d + 3] = (float)cmx[d];
  }
}

int longestEdge(const float* b) {
  int axis = -1;
  double dist = -INFINITY;
  for (int i = 0; i < 3; ++i) {
    const double d = (double)b[i + 3] - b[i];
    if (d > dist) dist = d, axis = i;
  }
  return axis;
}

using V3 = std::array<double, 3>;

// three.js Triangle.closestPointToPoint (Ericson 5.1.5, with three.js's guard on AB).
V3 closestOnTriangle(const V3& a, const V3& b, const V3& c, const V3& p) {
  const auto sub = [](const V3& x, const V3& y) { return V3{x[0] - y[0], x[1] - y[1], x[2] - y[2]}; };
  const auto dot = [](const V3& x, const V3& y) { return x[0] * y[0] + x[1] * y[1] + x[2] * y[2]; };
  const auto along = [](const V3& o, const V3& d, double s) { return V3{o[0] + d[0] * s, o[1] + d[1] * s, o[2] + d[2] * s}; };
  const V3 vab = sub(b, a), vac = sub(c, a), vap = sub(p, a);
  const double d1 = dot(vab, vap), d2 = dot(vac, vap);
  if (d1 <= 0 && d2 <= 0) return a;
  const V3 vbp = sub(p, b);
  const double d3 = dot(vab, vbp), d4 = dot(vac, vbp);
  if (d3 >= 0 && d4 <= d3) return b;
  const double vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0 && d1 - d3 > 0) return along(a, vab, d1 / (d1 - d3));
  const V3 vcp = sub(p, c);
  const double d5 = dot(vab, vcp), d6 = dot(vac, vcp);
  if (d6 >= 0 && d5 <= d6) return c;
  const double vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) return along(a, vac, d2 / (d2 - d6));
  const double va = d3 * d6 - d5 * d4;
  if (va <= 0 && (d4 - d3) >= 0 && (d5 - d6) >= 0) return along(b, sub(c, b), (d4 - d3) / ((d4 - d3) + (d5 - d6)));
  const double denom = 1 / (va + vb + vc);
  const double v = vb * denom, w = vc * denom;
  return along(along(a, vab, v), vac, w);
}

}  // namespace

MeshBVH::MeshBVH(const std::vector<float>& pos, const std::vector<uint32_t>& idx) : pos_(pos), index_(idx) {
  const uint32_t F = (uint32_t)(idx.size() / 3);
  // computePrimitiveBounds: centre and half size per axis, widened a hair, as float32.
  std::vector<float> bounds(size_t(F) * 6);
  for (uint32_t t = 0; t < F; ++t) {
    const size_t ai = size_t(idx[t * 3]) * 3, bi = size_t(idx[t * 3 + 1]) * 3, ci = size_t(idx[t * 3 + 2]) * 3;
    for (int el = 0; el < 3; ++el) {
      const double a = pos[ai + el], b = pos[bi + el], c = pos[ci + el];
      double mn = a;
      if (b < mn) mn = b;
      if (c < mn) mn = c;
      double mx = a;
      if (b > mx) mx = b;
      if (c > mx) mx = c;
      const double half = (mx - mn) / 2;
      bounds[size_t(t) * 6 + el * 2] = (float)(mn + half);
      bounds[size_t(t) * 6 + el * 2 + 1] = (float)(half + (std::fabs(mn) + half) * kFloat32Epsilon);
    }
  }
  float nodeBounds[6], centroidBounds[6];
  getBounds(bounds, 0, F, nodeBounds, centroidBounds);
  nodes_.reserve(size_t(F) / 4 + 1);
  build(bounds, 0, F, 0, nodeBounds, centroidBounds);
}

void MeshBVH::build(std::vector<float>& b, uint32_t offset, uint32_t count, int depth, const float* nodeBounds, const float* centroidBounds) {
  const size_t id = nodes_.size();
  nodes_.push_back({});
  Node n{};
  std::copy(nodeBounds, nodeBounds + 6, n.box);
  const auto leaf = [&]() {
    n.leaf = true, n.offset = offset, n.count = count;
    nodes_[id] = n;
  };
  if (count <= (uint32_t)kTargetLeafSize || depth >= kMaxDepth) return leaf();
  // Centre split: the middle of the centres' box along its longest side.
  const int axis = longestEdge(centroidBounds);
  uint32_t splitOffset = 0;
  if (axis != -1) {
    const double posSplit = ((double)centroidBounds[axis] + centroidBounds[axis + 3]) / 2;
    // Hoare partition, swapping the triangles and their bounds (sortUtils.js).
    int64_t left = offset, right = int64_t(offset) + count - 1;
    for (;;) {
      while (left <= right && b[size_t(left) * 6 + axis * 2] < posSplit) left++;
      while (left <= right && b[size_t(right) * 6 + axis * 2] >= posSplit) right--;
      if (left < right) {
        for (int i = 0; i < 3; ++i) std::swap(index_[size_t(left) * 3 + i], index_[size_t(right) * 3 + i]);
        for (int i = 0; i < 6; ++i) std::swap(b[size_t(left) * 6 + i], b[size_t(right) * 6 + i]);
        left++, right--;
      } else {
        splitOffset = (uint32_t)left;
        break;
      }
    }
  }
  if (axis == -1 || splitOffset == offset || splitOffset == offset + count) return leaf();
  n.leaf = false;
  nodes_[id] = n;
  const uint32_t leftCount = splitOffset - offset;
  float nb[6], cb[6];
  getBounds(b, offset, leftCount, nb, cb);
  build(b, offset, leftCount, depth + 1, nb, cb);
  nodes_[id].right = (uint32_t)nodes_.size();
  getBounds(b, splitOffset, count - leftCount, nb, cb);
  build(b, splitOffset, count - leftCount, depth + 1, nb, cb);
}

std::optional<MeshBVH::ClosestHit> MeshBVH::closestPointToPoint(const V3& point, double maxThreshold) const {
  if (nodes_.empty()) return std::nullopt;
  const double maxSq = maxThreshold * maxThreshold;
  double closestSq = INFINITY;
  uint32_t closestFace = 0;
  V3 closest{};
  // boundsTraverseOrder: the squared distance from the point to the box.
  const auto score = [&](const Node& nd) {
    double s = 0;
    for (int k = 0; k < 3; ++k) {
      const double t = std::max((double)nd.box[k], std::min((double)nd.box[k + 3], point[k]));
      const double d = t - point[k];
      s += d * d;  // dx*dx + dy*dy + dz*dz, in that order
    }
    return s;
  };
  const auto leafRange = [&](const Node& nd) {
    for (uint32_t i = nd.offset; i < nd.offset + nd.count; ++i) {
      const auto P = [&](uint32_t v) { return V3{pos_[size_t(v) * 3], pos_[size_t(v) * 3 + 1], pos_[size_t(v) * 3 + 2]}; };
      const V3 c = closestOnTriangle(P(index_[i * 3]), P(index_[i * 3 + 1]), P(index_[i * 3 + 2]), point);
      const double dx = point[0] - c[0], dy = point[1] - c[1], dz = point[2] - c[2];
      const double distSq = dx * dx + dy * dy + dz * dz;
      if (distSq < closestSq) closestSq = distSq, closestFace = i, closest = c;
    }
  };
  // shapecastTraverse: the nearer child first (by score), each only if nearer than the best so far.
  const auto traverse = [&](auto&& self, uint32_t ni) -> void {
    const Node& nd = nodes_[ni];
    if (nd.leaf) return leafRange(nd);
    uint32_t c1 = ni + 1, c2 = nd.right;
    double s1 = score(nodes_[c1]), s2 = score(nodes_[c2]);
    if (s2 < s1) std::swap(c1, c2), std::swap(s1, s2);
    if (s1 < closestSq && s1 < maxSq) self(self, c1);
    if (s2 < closestSq && s2 < maxSq) self(self, c2);
  };
  traverse(traverse, 0);
  if (std::isinf(closestSq)) return std::nullopt;
  return ClosestHit{closest, std::sqrt(closestSq), closestFace};
}

}  // namespace anvil
