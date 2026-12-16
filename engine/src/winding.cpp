#include "winding.h"

#include <algorithm>
#include <cmath>

namespace anvil {

namespace {
constexpr double kFourPi = 12.566370614359172;
}

WindingNumber::WindingNumber(const std::vector<float>& pos, const std::vector<uint32_t>& idx, double accuracy)
    : pos_(pos), idx_(idx), beta_(accuracy) {
  const uint32_t F = (uint32_t)(idx.size() / 3);
  order_.resize(F);
  std::vector<double> centres(size_t(F) * 3);
  for (uint32_t f = 0; f < F; ++f) {
    order_[f] = f;
    for (int k = 0; k < 3; ++k)
      centres[size_t(f) * 3 + k] = ((double)pos[size_t(idx[f * 3]) * 3 + k] + pos[size_t(idx[f * 3 + 1]) * 3 + k] + pos[size_t(idx[f * 3 + 2]) * 3 + k]) / 3;
  }
  if (F) build(0, F, centres);
}

uint32_t WindingNumber::build(uint32_t start, uint32_t count, std::vector<double>& centres) {
  const uint32_t id = (uint32_t)nodes_.size();
  nodes_.push_back({});
  Node n{};
  double area = 0, lo[3] = {INFINITY, INFINITY, INFINITY}, hi[3] = {-INFINITY, -INFINITY, -INFINITY};
  for (uint32_t i = start; i < start + count; ++i) {
    const uint32_t f = order_[i];
    const float* a = &pos_[size_t(idx_[f * 3]) * 3];
    const float* b = &pos_[size_t(idx_[f * 3 + 1]) * 3];
    const float* c = &pos_[size_t(idx_[f * 3 + 2]) * 3];
    const double u[3] = {(double)b[0] - a[0], (double)b[1] - a[1], (double)b[2] - a[2]};
    const double v[3] = {(double)c[0] - a[0], (double)c[1] - a[1], (double)c[2] - a[2]};
    const double nx = 0.5 * (u[1] * v[2] - u[2] * v[1]), ny = 0.5 * (u[2] * v[0] - u[0] * v[2]), nz = 0.5 * (u[0] * v[1] - u[1] * v[0]);
    const double ar = std::sqrt(nx * nx + ny * ny + nz * nz);
    n.normal[0] += nx, n.normal[1] += ny, n.normal[2] += nz;
    for (int k = 0; k < 3; ++k) {
      n.centre[k] += ar * centres[size_t(f) * 3 + k];
      lo[k] = std::min(lo[k], centres[size_t(f) * 3 + k]);
      hi[k] = std::max(hi[k], centres[size_t(f) * 3 + k]);
    }
    area += ar;
  }
  for (int k = 0; k < 3; ++k) n.centre[k] = area > 0 ? n.centre[k] / area : (lo[k] + hi[k]) / 2;
  for (uint32_t i = start; i < start + count; ++i)
    for (int c = 0; c < 3; ++c) {
      const float* p = &pos_[size_t(idx_[order_[i] * 3 + c]) * 3];
      const double dx = p[0] - n.centre[0], dy = p[1] - n.centre[1], dz = p[2] - n.centre[2];
      n.radius = std::max(n.radius, std::sqrt(dx * dx + dy * dy + dz * dz));
    }
  if (count <= 8) {
    n.start = start, n.count = count;
    nodes_[id] = n;
    return id;
  }
  int axis = 0;
  for (int k = 1; k < 3; ++k)
    if (hi[k] - lo[k] > hi[axis] - lo[axis]) axis = k;
  const uint32_t mid = start + count / 2;
  std::nth_element(order_.begin() + start, order_.begin() + mid, order_.begin() + start + count,
                   [&](uint32_t a, uint32_t b) { return centres[size_t(a) * 3 + axis] < centres[size_t(b) * 3 + axis]; });
  n.count = 0;
  n.left = build(start, mid - start, centres);
  n.right = build(mid, start + count - mid, centres);
  nodes_[id] = n;
  return id;
}

double WindingNumber::at(const std::array<double, 3>& q) const {
  if (nodes_.empty()) return 0;
  double w = 0;
  uint32_t stack[96];
  int top = 0;
  stack[top++] = 0;
  while (top) {
    const Node& n = nodes_[stack[--top]];
    const double dx = n.centre[0] - q[0], dy = n.centre[1] - q[1], dz = n.centre[2] - q[2];
    const double d2 = dx * dx + dy * dy + dz * dz;
    if (d2 > beta_ * beta_ * n.radius * n.radius) {
      // Far off: the whole group as one dipole.
      w += (n.normal[0] * dx + n.normal[1] * dy + n.normal[2] * dz) / (d2 * std::sqrt(d2));
      continue;
    }
    if (n.count) {
      for (uint32_t i = n.start; i < n.start + n.count; ++i) {
        const uint32_t f = order_[i];
        double a[3], b[3], c[3];
        for (int k = 0; k < 3; ++k) {
          a[k] = pos_[size_t(idx_[f * 3]) * 3 + k] - q[k];
          b[k] = pos_[size_t(idx_[f * 3 + 1]) * 3 + k] - q[k];
          c[k] = pos_[size_t(idx_[f * 3 + 2]) * 3 + k] - q[k];
        }
        const double la = std::sqrt(a[0] * a[0] + a[1] * a[1] + a[2] * a[2]);
        const double lb = std::sqrt(b[0] * b[0] + b[1] * b[1] + b[2] * b[2]);
        const double lc = std::sqrt(c[0] * c[0] + c[1] * c[1] + c[2] * c[2]);
        const double det = a[0] * (b[1] * c[2] - b[2] * c[1]) - a[1] * (b[0] * c[2] - b[2] * c[0]) + a[2] * (b[0] * c[1] - b[1] * c[0]);
        const double ab = a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
        const double bc = b[0] * c[0] + b[1] * c[1] + b[2] * c[2];
        const double ca = c[0] * a[0] + c[1] * a[1] + c[2] * a[2];
        // The triangle's solid angle (Van Oosterom & Strackee), twice the half angle.
        w += 2 * std::atan2(det, la * lb * lc + ab * lc + bc * la + ca * lb);
      }
    } else {
      if (top + 2 > 96) continue;
      stack[top++] = n.left;
      stack[top++] = n.right;
    }
  }
  return w / kFourPi;
}

}  // namespace anvil
