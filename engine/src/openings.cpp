// The body's openings as the stepped Hollow finds them (Anvil 2.0), ported from
// src/geometry/shellwall.ts (findOpenings, pits, rimFacing, archPit, place,
// outlineLoops, traceHalf, steppedOpeningsForEngine) and chassis.ts findArches.
// The car is looked at from both true sides, the front, the rear and the top: in
// each picture, what is seen deeper than the body round it is an opening; one not
// square to its view is looked at again along its own facing. Each opening's
// block is its smoothed outline, pushed from in front of the car to its depth.
// The underside (opened by the Wrap wall itself) is not among them.
#include "openings.h"

#include <tbb/parallel_for.h>

#include <algorithm>
#include <cmath>
#include <map>
#include <memory>
#include <optional>
#include <set>
#include <string>
#include <unordered_map>

#include "rays.h"

namespace anvil {

namespace {

using V3 = std::array<double, 3>;
inline V3 norm3(const V3& v) {
  const double l = std::sqrt(v[0] * v[0] + v[1] * v[1] + v[2] * v[2]);
  return {v[0] / l, v[1] / l, v[2] / l};
}
inline V3 cross3(const V3& a, const V3& b) { return {a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]}; }
inline double dot3(const V3& a, const V3& b) { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; }

struct Box {
  V3 min, max, size;
};

struct DepthMap {
  V3 d, r, u, origin;
  double h = 0;
  int W = 0, H = 0;
  std::vector<float> D;  // depth from the start plane (infinity: nothing)
  std::vector<float> N;  // facing of the surface seen, turned to the viewer
  std::vector<int> T;    // triangle seen (-1: nothing)
};

DepthMap depthMap(const RayCaster& cast, const std::vector<float>& pos, const std::vector<uint32_t>& idx, const Box& box, const V3& dIn, const V3& upIn, double h,
                  const Box* clip = nullptr) {
  DepthMap m;
  m.d = norm3(dIn), m.r = norm3(cross3(m.d, upIn)), m.u = cross3(m.r, m.d);
  const auto corners = [](const Box& b) {
    std::vector<V3> out;
    for (double x : {b.min[0], b.max[0]})
      for (double y : {b.min[1], b.max[1]})
        for (double z : {b.min[2], b.max[2]}) out.push_back({x, y, z});
    return out;
  };
  const auto cs = corners(clip ? *clip : box), bc = corners(box);
  double a0 = INFINITY, a1 = -INFINITY, b0 = INFINITY, b1 = -INFINITY, s0 = INFINITY;
  for (const V3& c : cs) a0 = std::min(a0, dot3(c, m.r)), a1 = std::max(a1, dot3(c, m.r)), b0 = std::min(b0, dot3(c, m.u)), b1 = std::max(b1, dot3(c, m.u));
  for (const V3& c : bc) s0 = std::min(s0, dot3(c, m.d));
  a0 -= 3 * h, a1 += 3 * h, b0 -= 3 * h, b1 += 3 * h, s0 -= 1;
  m.W = int(std::ceil((a1 - a0) / h)), m.H = int(std::ceil((b1 - b0) / h));
  m.h = h;
  for (int k = 0; k < 3; ++k) m.origin[k] = m.r[k] * a0 + m.u[k] * b0 + m.d[k] * s0;
  const size_t N = size_t(m.W) * m.H;
  m.D.assign(N, INFINITY), m.N.assign(N * 3, 0.f), m.T.assign(N, -1);
  tbb::parallel_for(0, m.H, [&](int j) {
    for (int i = 0; i < m.W; ++i) {
      V3 o;
      for (int k = 0; k < 3; ++k) o[k] = m.origin[k] + m.r[k] * (i + 0.5) * h + m.u[k] * (j + 0.5) * h;
      const auto hit = cast.firstHit(o, m.d);
      if (hit.face < 0) continue;
      const size_t p = size_t(j) * m.W + i;
      m.D[p] = float(hit.t);
      m.T[p] = hit.face;
      const FaceFrame fr = faceFrame(pos, idx, uint32_t(hit.face));
      const V3 n = fr.hasNormal ? fr.normal : V3{0, 0, 0};
      const double s = dot3(n, m.d) > 0 ? -1 : 1;
      for (int k = 0; k < 3; ++k) m.N[p * 3 + k] = float(n[k] * s);
    }
  });
  return m;
}
V3 pixelPoint(const DepthMap& m, double i, double j, double t) {
  V3 p;
  for (int k = 0; k < 3; ++k) p[k] = m.origin[k] + m.r[k] * (i + 0.5) * m.h + m.u[k] * (j + 0.5) * m.h + m.d[k] * t;
  return p;
}
struct Proj {
  double i, j, t;
};
Proj project(const DepthMap& m, const V3& p) {
  const V3 q{p[0] - m.origin[0], p[1] - m.origin[1], p[2] - m.origin[2]};
  return {dot3(q, m.r) / m.h - 0.5, dot3(q, m.u) / m.h - 0.5, dot3(q, m.d)};
}
std::vector<std::vector<int>> components(const std::vector<uint8_t>& mask, int W, int H) {
  std::vector<uint8_t> seen(size_t(W) * H, 0);
  std::vector<std::vector<int>> out;
  for (int s = 0; s < W * H; ++s) {
    if (!mask[s] || seen[s]) continue;
    std::vector<int> list{s};
    seen[s] = 1;
    for (size_t k = 0; k < list.size(); ++k) {
      const int p = list[k], i = p % W;
      for (int q : {i > 0 ? p - 1 : -1, i < W - 1 ? p + 1 : -1, p - W, p + W})
        if (q >= 0 && q < W * H && mask[q] && !seen[q]) seen[q] = 1, list.push_back(q);
    }
    out.push_back(std::move(list));
  }
  return out;
}
std::vector<uint8_t> reachEdge(const std::vector<uint8_t>& blocked, int W, int H) {
  std::vector<uint8_t> out(size_t(W) * H, 0);
  std::vector<int> st;
  const auto go = [&](int p) {
    if (!blocked[p] && !out[p]) out[p] = 1, st.push_back(p);
  };
  for (int i = 0; i < W; ++i) go(i), go((H - 1) * W + i);
  for (int j = 0; j < H; ++j) go(j * W), go(j * W + W - 1);
  while (!st.empty()) {
    const int p = st.back(), i = p % W;
    st.pop_back();
    if (i > 0) go(p - 1);
    if (i < W - 1) go(p + 1);
    if (p >= W) go(p - W);
    if (p < (H - 1) * W) go(p + W);
  }
  return out;
}

struct Pit {
  std::string view;
  const DepthMap* map = nullptr;
  std::vector<uint8_t> mask;
  double rim = -INFINITY, rimNear = -INFINITY;
  std::vector<int> px;
  bool touchesFloor = false, touchesEnd = false;
};

double quantile(std::vector<double>& v, double at) { return v[size_t(std::floor(at))]; }

// What is seen deeper than the rim round it, in one view (shellwall.ts pits).
std::vector<Pit> pits(const DepthMap& m, const std::string& view, const Box& box, bool sealFloor) {
  const int W = m.W, H = m.H;
  const auto& D = m.D;
  const double h = m.h, jump = 2.5;
  std::vector<uint8_t> seal(size_t(W) * H, 0);
  if (sealFloor) {
    for (int j = 0; j < H; ++j)
      for (int i = 0; i < W; ++i) {
        const V3 p = pixelPoint(m, i, j, 0);
        if (p[2] < box.min[2] + h * 1.5) seal[size_t(j) * W + i] = 1;
        else if (p[0] < box.min[0] + h * 0.5 || p[0] > box.max[0] - h * 0.5) seal[size_t(j) * W + i] = 2;
      }
    std::vector<double> low(W, INFINITY), zAt(H);
    for (int j = 0; j < H; ++j) zAt[j] = pixelPoint(m, 0, j, 0)[2];
    for (int j = 0; j < H; ++j)
      for (int i = 0; i < W; ++i)
        if (std::isfinite(D[size_t(j) * W + i]) && zAt[j] < low[i]) low[i] = zAt[j];
    for (int i = 0; i < W; ++i)
      if (low[i] < box.min[2] + 3)
        for (int j = 0; j < H; ++j)
          if (zAt[j] < low[i] && !seal[size_t(j) * W + i]) seal[size_t(j) * W + i] = 1;
  }
  std::vector<float> tn(size_t(W) * H, 0.f);
  for (int p = 0; p < W * H; ++p) {
    if (!std::isfinite(D[p])) continue;
    const double c = std::fabs(m.N[size_t(p) * 3] * m.d[0] + m.N[size_t(p) * 3 + 1] * m.d[1] + m.N[size_t(p) * 3 + 2] * m.d[2]);
    tn[p] = float(std::sqrt(std::max(0.0, 1 - c * c)) / std::max(c, 0.08));
  }
  std::vector<int> parent(size_t(W) * H);
  for (int p = 0; p < W * H; ++p) parent[p] = p;
  const auto find = [&](int p) {
    while (parent[p] != p) parent[p] = parent[parent[p]], p = parent[p];
    return p;
  };
  for (int j = 0; j < H; ++j)
    for (int i = 0; i < W; ++i) {
      const int p = j * W + i;
      if (seal[p] || !std::isfinite(D[p])) continue;
      for (int q : {i + 1 < W ? p + 1 : -1, j + 1 < H ? p + W : -1}) {
        if (q < 0 || seal[q] || !std::isfinite(D[q])) continue;
        if (std::fabs(double(D[p]) - D[q]) <= h * std::min(tn[p], tn[q]) * 1.5 + 0.25) {
          const int a = find(p), b = find(q);
          if (a != b) parent[a] = b;
        }
      }
    }
  // the main body: the biggest joined surface (the first of the biggest, in the order first met)
  std::unordered_map<int, int> count;
  std::vector<int> order;
  for (int p = 0; p < W * H; ++p)
    if (!seal[p] && std::isfinite(D[p])) {
      const int r = find(p);
      if (!count.count(r)) order.push_back(r);
      count[r]++;
    }
  int main = -1, best = 0;
  for (int r : order)
    if (count[r] > best) best = count[r], main = r;
  std::vector<uint8_t> body(size_t(W) * H, 0);
  for (int p = 0; p < W * H; ++p)
    if (seal[p] || (std::isfinite(D[p]) && find(p) == main)) body[p] = 1;
  const std::vector<uint8_t> outE = reachEdge(body, W, H);
  std::vector<uint8_t> mask(size_t(W) * H, 0);
  for (int p = 0; p < W * H; ++p)
    if (!body[p] && !outE[p]) mask[p] = 1;
  for (const auto& list : components(mask, W, H)) {
    std::set<int> own(list.begin(), list.end());
    std::vector<double> rimD;
    for (int p : list)
      for (int q : {p - 1, p + 1, p - W, p + W})
        if (q >= 0 && q < W * H && !own.count(q) && body[q] && !seal[q]) rimD.push_back(D[q]);
    std::sort(rimD.begin(), rimD.end());
    const double rim = rimD.empty() ? -INFINITY : rimD[size_t(std::floor(rimD.size() * 0.75))];
    size_t deep = 0;
    for (int p : list)
      if (!std::isfinite(D[p]) || D[p] > rim + jump) ++deep;
    if (double(deep) < list.size() * 0.5)
      for (int p : list) mask[p] = 0;
  }
  // thin strips are not openings: opened by a couple of pixels
  const int R = std::max(2, int(std::round(0.35 / h)));
  const auto morph = [&](const std::vector<uint8_t>& src, bool erode) {
    std::vector<uint8_t> tmp(size_t(W) * H), res(size_t(W) * H);
    for (int j = 0; j < H; ++j)
      for (int i = 0; i < W; ++i) {
        uint8_t v = erode ? 1 : 0;
        for (int d = -R; d <= R; ++d) {
          const int x = i + d;
          const uint8_t s = x >= 0 && x < W ? src[size_t(j) * W + x] : 0;
          if (erode ? !s : s) {
            v = erode ? 0 : 1;
            break;
          }
        }
        tmp[size_t(j) * W + i] = v;
      }
    for (int j = 0; j < H; ++j)
      for (int i = 0; i < W; ++i) {
        uint8_t v = erode ? 1 : 0;
        for (int d = -R; d <= R; ++d) {
          const int y = j + d;
          const uint8_t s = y >= 0 && y < H ? tmp[size_t(y) * W + i] : 0;
          if (erode ? !s : s) {
            v = erode ? 0 : 1;
            break;
          }
        }
        res[size_t(j) * W + i] = v;
      }
    return res;
  };
  const std::vector<uint8_t> opened = morph(morph(mask, true), false);
  for (int p = 0; p < W * H; ++p) mask[p] &= opened[p];
  const double minPx = std::max(6.0, (1.5 / h) * (1.5 / h));
  std::vector<Pit> found;
  for (auto list : components(mask, W, H)) {
    if (double(list.size()) < minPx) continue;
    std::vector<uint8_t> own(size_t(W) * H, 0);
    for (int p : list) own[p] = 1;
    bool touchesFloor = false, touchesEnd = false;
    std::vector<double> rimD;
    for (int p : list) {
      const int i = p % W, j = p / W;
      for (const auto& dd : {std::array<int, 2>{1, 0}, {-1, 0}, {0, 1}, {0, -1}}) {
        const int x = i + dd[0], y = j + dd[1];
        if (x < 0 || y < 0 || x >= W || y >= H) continue;
        const int q = y * W + x;
        if (own[q]) continue;
        if (seal[q]) {
          if (seal[q] == 1) touchesFloor = true;
          else touchesEnd = true;
        } else if (std::isfinite(D[q])) rimD.push_back(D[q]);
      }
    }
    if (touchesFloor && sealFloor) {
      // an arch: the columns at least a quarter as tall as its tallest, in one run round the tallest
      std::vector<std::pair<int, int>> colOrder;
      std::unordered_map<int, size_t> colAt;
      for (int p : list) {
        const int i = p % W;
        auto it = colAt.find(i);
        if (it == colAt.end()) colAt[i] = colOrder.size(), colOrder.push_back({i, 1});
        else colOrder[it->second].second++;
      }
      const auto col = [&](int i) { const auto it = colAt.find(i); return it == colAt.end() ? 0 : colOrder[it->second].second; };
      int top = -1, tall = 0;
      for (const auto& [i, n] : colOrder)
        if (n > tall) tall = n, top = i;
      int a = top, b = top;
      while (col(a - 1) >= tall * 0.25) --a;
      while (col(b + 1) >= tall * 0.25) ++b;
      std::vector<int> kept;
      for (int p : list) {
        const int i = p % W;
        if (i >= a && i <= b) kept.push_back(p);
        else own[p] = 0;
      }
      list.swap(kept);
      touchesEnd = false;
      for (int p : list)
        for (int q : {p - 1, p + 1})
          if (q >= 0 && q < W * H && seal[q] == 2) touchesEnd = true;
    }
    std::sort(rimD.begin(), rimD.end());
    Pit f;
    f.view = view, f.map = &m, f.mask = std::move(own), f.px = std::move(list), f.touchesFloor = touchesFloor, f.touchesEnd = touchesEnd;
    if (!rimD.empty()) f.rim = rimD[size_t(std::floor((rimD.size() - 1) * 0.95))], f.rimNear = rimD[size_t(std::floor((rimD.size() - 1) * 0.25))];
    found.push_back(std::move(f));
  }
  return found;
}

struct Facing {
  V3 facing, centre;
  std::vector<V3> pts;
};
// The way an opening faces: a plane fitted to the rim round it, turned towards the viewer.
Facing rimFacing(const DepthMap& m, const std::vector<uint8_t>& mask) {
  const int W = m.W, H = m.H;
  Facing out;
  for (int p = 0; p < W * H; ++p) {
    if (mask[p] || !std::isfinite(m.D[p])) continue;
    const int i = p % W, j = p / W;
    bool edge = false;
    for (int dj = -2; dj <= 2 && !edge; ++dj)
      for (int di = -2; di <= 2 && !edge; ++di) {
        const int x = i + di, y = j + dj;
        if (x >= 0 && y >= 0 && x < W && y < H && mask[size_t(y) * W + x]) edge = true;
      }
    if (edge) out.pts.push_back(pixelPoint(m, i, j, m.D[p]));
  }
  V3 c{0, 0, 0};
  for (int k = 0; k < 3; ++k) {
    double s = 0;
    for (const V3& q : out.pts) s += q[k];
    c[k] = s / std::max<size_t>(1, out.pts.size());
  }
  double C[3][3] = {{0, 0, 0}, {0, 0, 0}, {0, 0, 0}};
  for (const V3& q : out.pts)
    for (int a = 0; a < 3; ++a)
      for (int b = 0; b < 3; ++b) C[a][b] += (q[a] - c[a]) * (q[b] - c[b]);
  double tr = C[0][0] + C[1][1] + C[2][2];
  if (!tr) tr = 1;
  for (int a = 0; a < 3; ++a) C[a][a] += tr * 1e-6;
  const double a = C[0][0], b = C[0][1], cc = C[0][2], d = C[1][0], e = C[1][1], f = C[1][2], g = C[2][0], hh = C[2][1], i = C[2][2];
  const double A = e * i - f * hh, B = -(d * i - f * g), Cf = d * hh - e * g;
  double det = a * A + b * B + cc * Cf;
  if (!det) det = 1e-30;
  const double inv[3][3] = {{A / det, -(b * i - cc * hh) / det, (b * f - cc * e) / det},
                            {B / det, (a * i - cc * g) / det, -(a * f - cc * d) / det},
                            {Cf / det, -(a * hh - b * g) / det, (a * e - b * d) / det}};
  V3 v{-m.d[0], -m.d[1], -m.d[2]};
  for (int it = 0; it < 30; ++it) {
    V3 w;
    for (int r = 0; r < 3; ++r) w[r] = inv[r][0] * v[0] + inv[r][1] * v[1] + inv[r][2] * v[2];
    v = norm3(w);
  }
  if (dot3(v, m.d) > 0) v = {-v[0], -v[1], -v[2]};
  out.facing = v, out.centre = c;
  return out;
}

struct View {
  const char* name;
  V3 d, up;
  bool floor;
};
const View VIEWS[5] = {
    {"right", {0, -1, 0}, {0, 0, 1}, true}, {"left", {0, 1, 0}, {0, 0, 1}, true}, {"front", {1, 0, 0}, {0, 0, 1}, false}, {"rear", {-1, 0, 0}, {0, 0, 1}, false}, {"top", {0, 0, -1}, {-1, 0, 0}, false},
};
const double SNAP = 10;

bool pitCovers(const Pit& p, const V3& c) {
  const Proj q = project(*p.map, c);
  const int i = int(std::floor(q.i + 0.5)), j = int(std::floor(q.j + 0.5));
  for (int dj = -3; dj <= 3; ++dj)
    for (int di = -3; di <= 3; ++di) {
      const int x = i + di, y = j + dj;
      if (x >= 0 && y >= 0 && x < p.map->W && y < p.map->H && p.mask[size_t(y) * p.map->W + x]) return true;
    }
  return false;
}

struct Arch {
  double x, width, top, halfWidth = 0;
  bool open = false;
};
// The wheel arches from the body's lower edge (chassis.ts findArches).
std::vector<Arch> findArches(const std::vector<float>& p, const Box& b) {
  const double L = b.size[0], W = b.size[1], H = b.size[2];
  const int bins = 240;
  std::vector<double> low(bins, INFINITY);
  for (size_t i = 0; i < p.size(); i += 3) {
    if (std::fabs(p[i + 1]) < W * 0.3) continue;
    const int k = std::min(bins - 1, int(std::floor((p[i] - b.min[0]) / L * bins)));
    if (p[i + 2] < low[k]) low[k] = p[i + 2];
  }
  const double z0 = b.min[2];
  std::vector<double> rise(bins);
  for (int k = 0; k < bins; ++k) rise[k] = std::isfinite(low[k]) ? low[k] - z0 : H;
  std::vector<std::array<int, 2>> runs;
  int start = -1;
  for (int k = 0; k <= bins; ++k) {
    const bool open = k < bins && rise[k] > H * 0.12;
    if (open && start < 0) start = k;
    if (!open && start >= 0) {
      if (k - start >= bins * 0.05) runs.push_back({start, k - 1});
      start = -1;
    }
  }
  const auto archOf = [&](const std::array<int, 2>& r, const std::vector<double>& rr) {
    const double x0 = b.min[0] + double(r[0]) / bins * L, x1 = b.min[0] + double(r[1] + 1) / bins * L;
    double top = 0;
    for (int k = r[0]; k <= r[1]; ++k) top = std::max(top, rr[k]);
    return Arch{(x0 + x1) / 2, x1 - x0, z0 + top};
  };
  const auto likely = [&](const std::vector<Arch>& a) { return a.size() == 2 && a[1].x - a[0].x > L * 0.35 && a[1].x - a[0].x < L * 0.85; };
  std::vector<std::array<int, 2>> inner;
  for (const auto& r : runs)
    if (r[0] > 0 && r[1] < bins - 1) inner.push_back(r);
  std::stable_sort(inner.begin(), inner.end(), [](const auto& x, const auto& y) { return (y[1] - y[0]) < (x[1] - x[0]); });
  std::vector<Arch> arches;
  for (size_t k = 0; k < std::min<size_t>(2, inner.size()); ++k) arches.push_back(archOf(inner[k], rise));
  std::stable_sort(arches.begin(), arches.end(), [](const Arch& a, const Arch& c) { return a.x < c.x; });
  if (!likely(arches)) {
    std::vector<double> lowAll(bins, INFINITY);
    for (size_t i = 0; i < p.size(); i += 3) {
      const int k = std::min(bins - 1, int(std::floor((p[i] - b.min[0]) / L * bins)));
      if (p[i + 2] < lowAll[k]) lowAll[k] = p[i + 2];
    }
    std::vector<double> lift(bins);
    for (int k = 0; k < bins; ++k) lift[k] = std::isfinite(lowAll[k]) ? lowAll[k] - z0 : 0;
    std::vector<std::array<int, 2>> slots;
    int s0 = -1;
    for (int k = 0; k <= bins; ++k) {
      const bool open = k < bins && lift[k] > H * 0.2;
      if (open && s0 < 0) s0 = k;
      if (!open && s0 >= 0) {
        if (k - s0 >= bins * 0.01 && s0 > 0 && k < bins) slots.push_back({s0, k - 1});
        s0 = -1;
      }
    }
    const double mid = b.min[0] + L / 2;
    const auto widest = [&](bool lower) -> std::optional<Arch> {
      std::vector<Arch> c;
      for (const auto& r : slots) {
        const Arch a = archOf(r, lift);
        if (lower ? a.x < mid : a.x >= mid) c.push_back(a);
      }
      std::stable_sort(c.begin(), c.end(), [](const Arch& a, const Arch& b2) { return b2.width < a.width; });
      if (c.empty()) return std::nullopt;
      return c[0];
    };
    std::vector<Arch> pair;
    for (bool lower : {true, false})
      if (auto a = widest(lower)) pair.push_back(*a);
    if (likely(pair)) arches = pair;
    else if (arches.size() == 2) arches = {arches[1].width > arches[0].width ? arches[1] : arches[0]};
  }
  const auto halfIn = [&](double x, double reach) {
    double w = 0;
    for (size_t i = 0; i < p.size(); i += 3)
      if (std::fabs(p[i] - x) < reach) w = std::max(w, double(std::fabs(p[i + 1])));
    return w;
  };
  for (auto& a : arches) {
    a.halfWidth = halfIn(a.x, a.width * 0.6);
    if (2 * a.halfWidth < L * 0.32) a.open = true, a.halfWidth = halfIn(a.x, std::max(a.width / 2, L * 0.08));
  }
  return arches;
}

// An arch the pits miss, looked for in its own window of a side view (shellwall.ts archPit).
std::optional<Pit> archPit(const DepthMap& m, const std::string& view, const Arch& a, const Box& box) {
  const int W = m.W, H = m.H;
  const auto& D = m.D;
  const double x0 = a.x - a.width / 2 - 1, x1 = a.x + a.width / 2 + 1, zTop = a.top + 1;
  std::vector<double> rimD;
  for (int j = 0; j < H; ++j)
    for (int i = 0; i < W; ++i) {
      const V3 p = pixelPoint(m, i, j, 0);
      if (p[0] >= x0 && p[0] <= x1 && p[2] > a.top + 0.5 && p[2] < a.top + 2.5 && std::isfinite(D[size_t(j) * W + i])) rimD.push_back(D[size_t(j) * W + i]);
    }
  if (rimD.size() < 8) return std::nullopt;
  std::sort(rimD.begin(), rimD.end());
  const double rim = rimD[size_t(std::floor(rimD.size() * 0.75))], rimNear = rimD[size_t(std::floor(rimD.size() * 0.25))];
  std::vector<uint8_t> deep(size_t(W) * H, 0);
  int win = 0;
  for (int j = 0; j < H; ++j)
    for (int i = 0; i < W; ++i) {
      const V3 p = pixelPoint(m, i, j, 0);
      if (!(p[0] >= x0 && p[0] <= x1 && p[2] <= zTop) || p[2] < box.min[2]) continue;
      ++win;
      const size_t q = size_t(j) * W + i;
      if (!std::isfinite(D[q]) || D[q] > rim + 2.5) deep[q] = 1;
    }
  std::vector<int> best;
  for (auto& list : components(deep, W, H))
    if (list.size() > best.size()) best = std::move(list);
  if (!win || double(best.size()) < win * 0.3) return std::nullopt;
  Pit f;
  f.view = view, f.map = &m, f.mask.assign(size_t(W) * H, 0);
  for (int q : best) f.mask[q] = 1;
  f.rim = rim, f.rimNear = rimNear, f.px = std::move(best), f.touchesFloor = true, f.touchesEnd = false;
  return f;
}

struct Opening {
  std::string key, kind, view;
  std::shared_ptr<DepthMap> map;
  std::vector<uint8_t> mask;
  double rim, rimNear, front = 0, angle = 0;
  V3 facing, centre;
  int guardBy = 0;
  bool dropped = false;
};

std::vector<Opening> findOpenings(const Mesh& mesh) {
  const auto& P = mesh.pos;
  Box box;
  box.min = {INFINITY, INFINITY, INFINITY}, box.max = {-INFINITY, -INFINITY, -INFINITY};
  for (size_t i = 0; i < P.size(); i += 3)
    for (int k = 0; k < 3; ++k) box.min[k] = std::min(box.min[k], double(P[i + k])), box.max[k] = std::max(box.max[k], double(P[i + k]));
  for (int k = 0; k < 3; ++k) box.size[k] = box.max[k] - box.min[k];
  const RayCaster cast(mesh.pos, mesh.idx);
  const double h = std::max({box.size[0], box.size[1], box.size[2]}) / 700;
  struct Raw {
    Pit pit;
    std::shared_ptr<DepthMap> map;
    V3 facing, centre;
    double angle;
    std::vector<V3> rimPts;
  };
  std::vector<Raw> raw;
  const std::vector<Arch> bodyArches = findArches(P, box);
  for (const View& v : VIEWS) {
    auto m = std::make_shared<DepthMap>(depthMap(cast, mesh.pos, mesh.idx, box, v.d, v.up, h));
    std::vector<Pit> found = pits(*m, v.name, box, v.floor);
    if (v.floor)
      for (const Arch& a : bodyArches) {
        if (a.open) continue;
        bool covered = false;
        for (const Pit& p : found)
          if (pitCovers(p, {a.x, 0, box.min[2] + (a.top - box.min[2]) * 0.4})) covered = true;
        if (covered) continue;
        if (auto p = archPit(*m, v.name, a, box)) found.push_back(std::move(*p));
      }
    for (auto& f : found) {
      Facing rf = rimFacing(*m, f.mask);
      const double ang = std::acos(std::min(1.0, -dot3(rf.facing, m->d))) * 180 / 3.14159265358979323846;
      raw.push_back({std::move(f), m, rf.facing, rf.centre, ang, std::move(rf.pts)});
    }
  }
  const auto inMask = [](const Raw& a, const V3& c) { return pitCovers(a.pit, c); };
  const auto size = [](const Raw& a) { return std::sqrt(double(a.pit.px.size())) * a.map->h; };
  const auto same = [&](const Raw& a, const Raw& b) {
    return std::hypot(a.centre[0] - b.centre[0], a.centre[1] - b.centre[1], a.centre[2] - b.centre[2]) < std::max(size(a), size(b)) * 0.6 && (inMask(a, b.centre) || inMask(b, a.centre));
  };
  const auto isSide = [](const Raw& f) { return f.pit.view == "left" || f.pit.view == "right"; };
  std::vector<size_t> order(raw.size());
  for (size_t k = 0; k < order.size(); ++k) order[k] = k;
  std::stable_sort(order.begin(), order.end(), [&](size_t a, size_t b) {
    const int sa = isSide(raw[a]), sb = isSide(raw[b]);
    if (sa != sb) return sa > sb;
    return raw[a].angle < raw[b].angle;
  });
  std::vector<size_t> kept;
  for (size_t k : order) {
    bool dup = false;
    for (size_t q : kept)
      if (same(raw[k], raw[q])) dup = true;
    if (!dup) kept.push_back(k);
  }
  std::vector<Opening> out;
  const auto bit = [](const char* name) {
    for (int i = 0; i < 5; ++i)
      if (std::string(VIEWS[i].name) == name) return 1 << i;
    return 0;
  };
  for (size_t k : kept) {
    Raw& f = raw[k];
    const bool side = isSide(f);
    std::string kind = side ? (f.pit.touchesFloor && size(f) > box.size[0] * 0.08 ? "arch" : "side window") : f.pit.view;
    std::shared_ptr<DepthMap> map = f.map;
    std::vector<uint8_t> mask = f.pit.mask;
    double rim = f.pit.rim, rimNear = f.pit.rimNear;
    if (!side && f.angle > SNAP) {
      Box clip;
      for (int c = 0; c < 3; ++c) {
        double lo = INFINITY, hi = -INFINITY;
        for (const V3& q : f.rimPts) lo = std::min(lo, q[c]), hi = std::max(hi, q[c]);
        clip.min[c] = lo - 4, clip.max[c] = hi + 4;
      }
      const V3 dir{-f.facing[0], -f.facing[1], -f.facing[2]};
      auto m2 = std::make_shared<DepthMap>(depthMap(cast, mesh.pos, mesh.idx, box, dir, std::fabs(dir[2]) > 0.9 ? V3{-1, 0, 0} : V3{0, 0, 1}, h * 0.75, &clip));
      const Proj c2 = project(*m2, f.centre);
      std::vector<Pit> again = pits(*m2, "own facing", box, false);
      const Pit* best = nullptr;
      double bd = INFINITY;
      for (const Pit& p : again)
        for (int q : p.px) {
          const int i = q % m2->W;
          const double dd = std::hypot(i - c2.i, double(q - i) / m2->W - c2.j);
          if (dd < bd) bd = dd, best = &p;
        }
      if (best && bd * m2->h < 6 && double(best->px.size()) * m2->h * m2->h >= double(f.pit.px.size()) * h * h * 0.5) {
        map = m2, mask = best->mask, rim = best->rim, rimNear = best->rimNear, kind = "angled";
      }
    }
    Opening o;
    o.kind = kind, o.view = kind == "angled" ? "own facing" : f.pit.view, o.map = map, o.mask = std::move(mask), o.rim = rim, o.rimNear = rimNear, o.facing = f.facing, o.angle = f.angle, o.centre = f.centre;
    o.dropped = f.pit.touchesEnd && side;
    if (kind == "angled") {
      for (int vi = 0; vi < 5; ++vi)
        if (std::fabs(dot3(VIEWS[vi].d, o.facing)) < 0.35) o.guardBy |= 1 << vi;
    } else
      o.guardBy = side ? bit("top") : f.pit.view == "top" ? bit("left") | bit("right") | bit("front") | bit("rear") : bit("left") | bit("right") | bit("top");
    out.push_back(std::move(o));
  }
  for (auto& q : out) {
    double lo = INFINITY;
    for (float d : q.map->D) lo = std::min(lo, double(d));
    q.front = lo - 0.3;
  }
  std::set<std::string> used;
  for (auto& q : out) {
    std::string k = q.kind + ":" + q.view + ":";
    for (int c = 0; c < 3; ++c) {
      const double r = std::floor(q.centre[c] + 0.5);
      k += (c ? "," : "") + std::to_string(int(r == 0 ? 0 : r));
    }
    while (used.count(k)) k += "+";
    used.insert(k);
    q.key = k;
  }
  return out;
}

// Traced at one half, between the pixels' middles (shellwall.ts traceHalf).
std::vector<std::vector<std::array<double, 2>>> traceHalf(const std::vector<float>& v, int W, int H) {
  const auto at = [&](int i, int j) { return double(v[size_t(j) * W + i]) - 0.5; };
  std::unordered_map<long long, std::array<double, 2>> pts;
  const auto hKey = [&](int i, int j) { return (static_cast<long long>(j) * W + i) * 2; };
  const auto vKey = [&](int i, int j) { return (static_cast<long long>(j) * W + i) * 2 + 1; };
  const auto cross = [&](long long k, int i, int j, bool horizontal) {
    if (!pts.count(k)) {
      const double a = at(i, j), b = horizontal ? at(i + 1, j) : at(i, j + 1);
      const double t = a / (a - b);
      pts[k] = horizontal ? std::array<double, 2>{i + t, double(j)} : std::array<double, 2>{double(i), j + t};
    }
    return k;
  };
  std::vector<long long> nextOrder;
  std::unordered_map<long long, long long> next;
  const auto seg = [&](long long p, long long q) {
    if (!next.count(p)) nextOrder.push_back(p);
    next[p] = q;
  };
  for (int j = 0; j < H - 1; ++j)
    for (int i = 0; i < W - 1; ++i) {
      const bool a = at(i, j) > 0, b = at(i + 1, j) > 0, c = at(i + 1, j + 1) > 0, d = at(i, j + 1) > 0;
      const auto top = [&] { return cross(hKey(i, j), i, j, true); };
      const auto right = [&] { return cross(vKey(i + 1, j), i + 1, j, false); };
      const auto bottom = [&] { return cross(hKey(i, j + 1), i, j + 1, true); };
      const auto left = [&] { return cross(vKey(i, j), i, j, false); };
      const int code = (a ? 1 : 0) | (b ? 2 : 0) | (c ? 4 : 0) | (d ? 8 : 0);
      const bool centre = (at(i, j) + at(i + 1, j) + at(i + 1, j + 1) + at(i, j + 1)) / 4 > 0;
      // (the crossings made in the order the page makes them: a call's arguments left to right)
      switch (code) {
        case 1: { auto p = left(); auto q = top(); seg(p, q); break; }
        case 2: { auto p = top(); auto q = right(); seg(p, q); break; }
        case 3: { auto p = left(); auto q = right(); seg(p, q); break; }
        case 4: { auto p = right(); auto q = bottom(); seg(p, q); break; }
        case 5:
          if (centre) { auto p = left(); auto q = bottom(); seg(p, q); auto r = right(); auto s = top(); seg(r, s); }
          else { auto p = left(); auto q = top(); seg(p, q); auto r = right(); auto s = bottom(); seg(r, s); }
          break;
        case 6: { auto p = top(); auto q = bottom(); seg(p, q); break; }
        case 7: { auto p = left(); auto q = bottom(); seg(p, q); break; }
        case 8: { auto p = bottom(); auto q = left(); seg(p, q); break; }
        case 9: { auto p = bottom(); auto q = top(); seg(p, q); break; }
        case 10:
          if (centre) { auto p = top(); auto q = left(); seg(p, q); auto r = bottom(); auto s = right(); seg(r, s); }
          else { auto p = top(); auto q = right(); seg(p, q); auto r = bottom(); auto s = left(); seg(r, s); }
          break;
        case 11: { auto p = bottom(); auto q = right(); seg(p, q); break; }
        case 12: { auto p = right(); auto q = left(); seg(p, q); break; }
        case 13: { auto p = right(); auto q = top(); seg(p, q); break; }
        case 14: { auto p = top(); auto q = left(); seg(p, q); break; }
        default: break;
      }
    }
  std::vector<std::vector<std::array<double, 2>>> loops;
  std::set<long long> usedK;
  for (long long start : nextOrder) {
    if (usedK.count(start)) continue;
    std::vector<std::array<double, 2>> loop;
    long long k = start;
    bool has = true;
    while (has && !usedK.count(k)) {
      usedK.insert(k);
      loop.push_back(pts[k]);
      const auto it = next.find(k);
      if (it == next.end()) has = false;
      else k = it->second;
    }
    if (loop.size() >= 3) loops.push_back(std::move(loop));
  }
  return loops;
}

// The smooth outline's loops, in mm in the opening's picture (shellwall.ts outlineLoops).
std::vector<std::vector<std::array<double, 2>>> outlineLoops(const DepthMap& map, const std::vector<uint8_t>& inside) {
  const int W = map.W, H = map.H, W2 = W + 4, H2 = H + 4;
  std::vector<float> soft(size_t(W2) * H2, 0.f), tmp(size_t(W2) * H2, 0.f);
  bool any = false;
  for (int j = 0; j < H; ++j)
    for (int i = 0; i < W; ++i)
      if (inside[size_t(j) * W + i] == 1) soft[size_t(j + 2) * W2 + i + 2] = 1, any = true;
  if (!any) return {};
  for (int pass = 0; pass < 2; ++pass) {
    for (int j = 0; j < H2; ++j)
      for (int i = 0; i < W2; ++i)
        tmp[size_t(j) * W2 + i] = float((double(i > 0 ? soft[size_t(j) * W2 + i - 1] : 0) + double(soft[size_t(j) * W2 + i]) * 2 + double(i < W2 - 1 ? soft[size_t(j) * W2 + i + 1] : 0)) / 4);
    for (int j = 0; j < H2; ++j)
      for (int i = 0; i < W2; ++i)
        soft[size_t(j) * W2 + i] = float((double(j > 0 ? tmp[size_t(j - 1) * W2 + i] : 0) + double(tmp[size_t(j) * W2 + i]) * 2 + double(j < H2 - 1 ? tmp[size_t(j + 1) * W2 + i] : 0)) / 4);
  }
  auto loops = traceHalf(soft, W2, H2);
  for (auto& loop : loops) {
    const size_t n = loop.size();
    std::vector<std::array<double, 2>> pts = loop, nxt(n);
    for (int pass = 0; pass < 700; ++pass) {
      for (size_t k = 0; k < n; ++k) {
        const auto& A = pts[(k + n - 1) % n];
        const auto& B = pts[(k + 1) % n];
        double nx = pts[k][0] + 0.5 * ((A[0] + B[0]) / 2 - pts[k][0]), ny = pts[k][1] + 0.5 * ((A[1] + B[1]) / 2 - pts[k][1]);
        const double d = std::hypot(nx - loop[k][0], ny - loop[k][1]);
        if (d > 1) nx = loop[k][0] + (nx - loop[k][0]) / d, ny = loop[k][1] + (ny - loop[k][1]) / d;
        nxt[k] = {nx, ny};
      }
      pts.swap(nxt);
    }
    for (size_t k = 0; k < n; ++k) loop[k] = {(pts[k][0] - 2 + 0.5) * map.h, (pts[k][1] - 2 + 0.5) * map.h};
  }
  return loops;
}

}  // namespace

nlohmann::json steppedOpenings(const Mesh& mesh, double wall, const nlohmann::json& choices, const std::string& only, int* leftOut) {
  Box box;
  box.min = {INFINITY, INFINITY, INFINITY}, box.max = {-INFINITY, -INFINITY, -INFINITY};
  for (size_t i = 0; i < mesh.pos.size(); i += 3)
    for (int k = 0; k < 3; ++k) box.min[k] = std::min(box.min[k], double(mesh.pos[i + k])), box.max[k] = std::max(box.max[k], double(mesh.pos[i + k]));
  for (int k = 0; k < 3; ++k) box.size[k] = box.max[k] - box.min[k];
  const std::vector<Opening> all = findOpenings(mesh);
  nlohmann::json out = nlohmann::json::array();
  int left = 0;
  for (const Opening& o : all) {
    if (o.dropped || (!only.empty() && o.kind != only)) continue;
    const nlohmann::json* choice = choices.is_object() && choices.contains(o.key) && choices[o.key].is_object() ? &choices[o.key] : nullptr;
    if (choice && choice->value("off", false)) {
      ++left;
      continue;
    }
    // (no rim measured round it: its depth is unknown, so it is left out, not cut endlessly)
    if (!std::isfinite(o.rim) || !std::isfinite(o.rimNear)) {
      ++left;
      continue;
    }
    // how deep its block goes (shellwall.ts place and depthOf)
    const std::string depth = choice && choice->contains("depth") && (*choice)["depth"].is_string() ? (*choice)["depth"].get<std::string>()
                              : (o.kind == "arch" || o.kind == "side window") ? "centre"
                                                                               : "wall";
    double deep;
    if (depth == "centre") deep = project(*o.map, {(box.min[0] + box.max[0]) / 2, (box.min[1] + box.max[1]) / 2, (box.min[2] + box.max[2]) / 2}).t;
    else if (depth == "across") {
      double far = -INFINITY;
      for (double x : {box.min[0], box.max[0]})
        for (double y : {box.min[1], box.max[1]})
          for (double z : {box.min[2], box.max[2]}) far = std::max(far, project(*o.map, {x, y, z}).t);
      deep = far + 0.5;
    } else deep = o.rim + wall + 1;
    const auto loops = outlineLoops(*o.map, o.mask);
    if (loops.empty()) continue;
    nlohmann::json guard = nlohmann::json::array();
    for (int vi = 0; vi < 5; ++vi)
      if (o.guardBy & (1 << vi)) guard.push_back({VIEWS[vi].d[0], VIEWS[vi].d[1], VIEWS[vi].d[2]});
    nlohmann::json jl = nlohmann::json::array();
    for (const auto& loop : loops) {
      nlohmann::json l = nlohmann::json::array();
      for (const auto& p : loop) l.push_back({p[0], p[1]});
      jl.push_back(l);
    }
    const auto& m = *o.map;
    int i0 = m.W, i1 = -1, j0 = m.H, j1 = -1;
    for (int p = 0; p < m.W * m.H; ++p)
      if (o.mask[p]) {
        const int i = p % m.W, j = p / m.W;
        i0 = std::min(i0, i), i1 = std::max(i1, i), j0 = std::min(j0, j), j1 = std::max(j1, j);
      }
    out.push_back({{"key", o.key},
                   {"kind", o.kind},
                   {"view", o.view},
                   {"angle", o.angle},
                   {"widthMM", (i1 - i0 + 1) * m.h},
                   {"heightMM", (j1 - j0 + 1) * m.h},
                   {"depth", depth},
                   {"r", {m.r[0], m.r[1], m.r[2]}},
                   {"u", {m.u[0], m.u[1], m.u[2]}},
                   {"d", {m.d[0], m.d[1], m.d[2]}},
                   {"origin", {m.origin[0], m.origin[1], m.origin[2]}},
                   {"h", m.h},
                   {"from", o.front - 0.5},
                   {"mouth", o.rimNear + wall + 1},
                   {"guard", guard},
                   {"parts", nlohmann::json::array({{{"deep", deep}, {"loops", jl}}})}});
  }
  if (leftOut) *leftOut = left;
  return out;
}

}  // namespace anvil
