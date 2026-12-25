#include "rays.h"

#include <algorithm>
#include <cmath>
#include <limits>
#include <stdexcept>
#include <utility>

#include "mesh.h"

namespace anvil {

RayCaster::RayCaster(const std::vector<float>& pos, const std::vector<uint32_t>& idx) : pos_(pos), idx_(idx) {
  const uint32_t F = (uint32_t)(idx.size() / 3);
  order_.resize(F);
  std::vector<float> centres(size_t(F) * 3);
  for (uint32_t f = 0; f < F; ++f) {
    order_[f] = f;
    for (int k = 0; k < 3; ++k)
      centres[f * 3 + k] = (pos[idx[f * 3] * 3 + k] + pos[idx[f * 3 + 1] * 3 + k] + pos[idx[f * 3 + 2] * 3 + k]) / 3.f;
  }
  nodes_.reserve(F / 2 + 1);
  if (F) build(0, F, centres);
}

uint32_t RayCaster::build(uint32_t start, uint32_t count, std::vector<float>& centres) {
  const uint32_t id = (uint32_t)nodes_.size();
  nodes_.push_back({});
  Node n{};
  for (int k = 0; k < 3; ++k) n.lo[k] = INFINITY, n.hi[k] = -INFINITY;
  float clo[3] = {INFINITY, INFINITY, INFINITY}, chi[3] = {-INFINITY, -INFINITY, -INFINITY};
  for (uint32_t i = start; i < start + count; ++i) {
    const uint32_t f = order_[i];
    for (int c = 0; c < 3; ++c)
      for (int k = 0; k < 3; ++k) {
        const float x = pos_[idx_[f * 3 + c] * 3 + k];
        n.lo[k] = std::min(n.lo[k], x);
        n.hi[k] = std::max(n.hi[k], x);
      }
    for (int k = 0; k < 3; ++k) clo[k] = std::min(clo[k], centres[f * 3 + k]), chi[k] = std::max(chi[k], centres[f * 3 + k]);
  }
  if (count <= 8) {
    n.start = start, n.count = count;
    nodes_[id] = n;
    return id;
  }
  int axis = 0;
  for (int k = 1; k < 3; ++k)
    if (chi[k] - clo[k] > chi[axis] - clo[axis]) axis = k;
  const uint32_t mid = start + count / 2;
  std::nth_element(order_.begin() + start, order_.begin() + mid, order_.begin() + start + count,
                   [&](uint32_t a, uint32_t b) { return centres[a * 3 + axis] < centres[b * 3 + axis]; });
  n.count = 0;
  n.left = build(start, mid - start, centres);
  n.right = build(mid, start + count - mid, centres);
  nodes_[id] = n;
  return id;
}

// three.js Ray.intersectTriangle (watertight, no back-face culling), then the
// distance from the origin to the hit point (Ray.at, Vector3.distanceTo), as
// three-mesh-bvh's raycastFirst reports it. Infinity: no hit.
double RayCaster::triangle(uint32_t f, const Vec3& o, const Vec3& d) const {
  const float* A = &pos_[idx_[f * 3] * 3];
  const float* B = &pos_[idx_[f * 3 + 1] * 3];
  const float* C = &pos_[idx_[f * 3 + 2] * 3];
  const double dx = d[0], dy = d[1], dz = d[2];
  const double aox = A[0] - o[0], aoy = A[1] - o[1], aoz = A[2] - o[2];
  const double box = B[0] - o[0], boy = B[1] - o[1], boz = B[2] - o[2];
  const double cox = C[0] - o[0], coy = C[1] - o[1], coz = C[2] - o[2];
  const double adx = std::fabs(dx), ady = std::fabs(dy), adz = std::fabs(dz);
  double dkx, dky, dkz, akx, aky, akz, bkx, bky, bkz, ckx, cky, ckz;
  if (adx >= ady && adx >= adz) {
    dkz = dx, akz = aox, bkz = box, ckz = cox;
    if (dx >= 0) dkx = dy, dky = dz, akx = aoy, aky = aoz, bkx = boy, bky = boz, ckx = coy, cky = coz;
    else dkx = dz, dky = dy, akx = aoz, aky = aoy, bkx = boz, bky = boy, ckx = coz, cky = coy;
  } else if (ady >= adz) {
    dkz = dy, akz = aoy, bkz = boy, ckz = coy;
    if (dy >= 0) dkx = dz, dky = dx, akx = aoz, aky = aox, bkx = boz, bky = box, ckx = coz, cky = cox;
    else dkx = dx, dky = dz, akx = aox, aky = aoz, bkx = box, bky = boz, ckx = cox, cky = coz;
  } else {
    dkz = dz, akz = aoz, bkz = boz, ckz = coz;
    if (dz >= 0) dkx = dx, dky = dy, akx = aox, aky = aoy, bkx = box, bky = boy, ckx = cox, cky = coy;
    else dkx = dy, dky = dx, akx = aoy, aky = aox, bkx = boy, bky = box, ckx = coy, cky = cox;
  }
  if (dkz == 0) return INFINITY;
  const double sx = dkx / dkz, sy = dky / dkz, sz = 1 / dkz;
  const double ax = akx - sx * akz, ay = aky - sy * akz;
  const double bx = bkx - sx * bkz, by = bky - sy * bkz;
  const double cx = ckx - sx * ckz, cy = cky - sy * ckz;
  const double u = cx * by - cy * bx;
  const double v = ax * cy - ay * cx;
  const double w = bx * ay - by * ax;
  if ((u < 0 || v < 0 || w < 0) && (u > 0 || v > 0 || w > 0)) return INFINITY;
  const double det = u + v + w;
  if (det == 0) return INFINITY;
  const double tScaled = sz * (u * akz + v * bkz + w * ckz);
  if (det > 0 ? tScaled < 0 : tScaled > 0) return INFINITY;
  const double t = tScaled / det;
  const double px = o[0] + d[0] * t, py = o[1] + d[1] * t, pz = o[2] + d[2] * t;
  const double ex = o[0] - px, ey = o[1] - py, ez = o[2] - pz;
  return std::sqrt(ex * ex + ey * ey + ez * ez);
}

RayCaster::Hit RayCaster::firstHit(const Vec3& o, const Vec3& d) const {
  Hit best;
  if (nodes_.empty()) return best;
  // The boxes only choose which triangles to test; they are widened a little,
  // so a triangle the ray meets is never left out.
  double inv[3];
  for (int k = 0; k < 3; ++k) inv[k] = 1.0 / d[k];
  // Where the ray goes into a box; infinity when it does not meet it.
  const auto into = [&](const Node& n) {
    double t0 = 0, t1 = std::numeric_limits<double>::infinity();
    for (int k = 0; k < 3; ++k) {
      const double pad = 1e-6 * (std::fabs(n.lo[k]) + std::fabs(n.hi[k]) + 1);
      const double lo = n.lo[k] - pad, hi = n.hi[k] + pad;
      if (d[k] == 0) {
        if (o[k] < lo || o[k] > hi) return std::numeric_limits<double>::infinity();
        continue;
      }
      double a = (lo - o[k]) * inv[k], b = (hi - o[k]) * inv[k];
      if (a > b) std::swap(a, b);
      t0 = std::max(t0, a);
      t1 = std::min(t1, b * (1 + 1e-9) + 1e-12);
      if (t0 > t1) return std::numeric_limits<double>::infinity();
    }
    return t0;
  };
  // The nearer box first: what lies behind the first surface is then hardly looked at.
  struct Todo { uint32_t node; double t; } stack[128];
  int top = 0;
  uint32_t place = 0;  // of the hit triangle in order_: of two at the same distance the first one there counts
  const double from = into(nodes_[0]);
  if (std::isfinite(from)) stack[top++] = {0, from};
  while (top) {
    const Todo now = stack[--top];
    if (now.t > best.t) continue;
    const Node& n = nodes_[now.node];
    if (n.count) {
      for (uint32_t i = n.start; i < n.start + n.count; ++i) {
        const double t = triangle(order_[i], o, d);
        if (t < best.t || (t == best.t && best.face >= 0 && i < place)) best.t = t, best.face = (int)order_[i], place = i;
      }
      continue;
    }
    if (top + 2 > 128) throw std::runtime_error("ray tree too deep");
    const Todo l{n.left, into(nodes_[n.left])}, r{n.right, into(nodes_[n.right])};
    const Todo &near_ = r.t < l.t ? r : l, &far_ = r.t < l.t ? l : r;
    if (far_.t <= best.t && std::isfinite(far_.t)) stack[top++] = far_;
    if (near_.t <= best.t && std::isfinite(near_.t)) stack[top++] = near_;
  }
  return best;
}

bool RayCaster::anyHit(const Vec3& o, const Vec3& d) const {
  if (nodes_.empty()) return false;
  // the same boxes and test as firstHit, so a ray it would see a hit for is seen here too
  double inv[3];
  for (int k = 0; k < 3; ++k) inv[k] = 1.0 / d[k];
  const double inf = std::numeric_limits<double>::infinity();
  uint32_t stack[128];
  int top = 0;
  stack[top++] = 0;
  while (top) {
    const Node& n = nodes_[stack[--top]];
    double t0 = 0, t1 = inf;
    bool miss = false;
    for (int k = 0; k < 3 && !miss; ++k) {
      const double pad = 1e-6 * (std::fabs(n.lo[k]) + std::fabs(n.hi[k]) + 1);
      const double lo = n.lo[k] - pad, hi = n.hi[k] + pad;
      if (d[k] == 0) {
        if (o[k] < lo || o[k] > hi) miss = true;
        continue;
      }
      double a = (lo - o[k]) * inv[k], b = (hi - o[k]) * inv[k];
      if (a > b) std::swap(a, b);
      t0 = std::max(t0, a);
      t1 = std::min(t1, b * (1 + 1e-9) + 1e-12);
      if (t0 > t1) miss = true;
    }
    if (miss) continue;
    if (n.count) {
      for (uint32_t i = n.start; i < n.start + n.count; ++i)
        if (triangle(order_[i], o, d) < inf) return true;
    } else {
      if (top + 2 > 128) throw std::runtime_error("ray tree too deep");
      stack[top++] = n.right;
      stack[top++] = n.left;
    }
  }
  return false;
}

double RayCaster::first(const Vec3& o, const Vec3& d) const { return firstHit(o, d).t; }

FaceFrame faceFrame(const std::vector<float>& p, const std::vector<uint32_t>& idx, uint32_t f) {
  const size_t a = idx[f * 3] * 3, b = idx[f * 3 + 1] * 3, c = idx[f * 3 + 2] * 3;
  FaceFrame out;
  for (int k = 0; k < 3; ++k) out.centre[k] = ((double)p[a + k] + p[b + k] + p[c + k]) / 3;
  const Vec3 u = {(double)p[b] - p[a], (double)p[b + 1] - p[a + 1], (double)p[b + 2] - p[a + 2]};
  const Vec3 v = {(double)p[c] - p[a], (double)p[c + 1] - p[a + 1], (double)p[c + 2] - p[a + 2]};
  const Vec3 n = {u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]};
  const double l = jsHypot(n[0], n[1], n[2]);
  out.hasNormal = l != 0;
  out.normal = out.hasNormal ? Vec3{n[0] / l, n[1] / l, n[2] / l} : Vec3{0, 0, 0};
  out.area = l / 2;
  return out;
}

std::vector<uint32_t> sampleFaces(const std::vector<uint32_t>& faces, size_t count) {
  if (faces.size() <= count) return faces;
  std::vector<uint32_t> out;
  const double step = (double)faces.size() / count;
  for (size_t i = 0; i < count; ++i) out.push_back(faces[(size_t)std::floor(i * step)]);
  return out;
}

}  // namespace anvil
