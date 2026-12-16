// Ported from src/geometry/fill.ts, step for step (the same visiting order,
// so the same patches).
#include "fill.h"

#include <algorithm>
#include <cmath>
#include <optional>
#include <string>

#include "mesh.h"

namespace anvil {

namespace {

using P3 = std::array<double, 3>;
P3 sub(const P3& a, const P3& b) { return {a[0] - b[0], a[1] - b[1], a[2] - b[2]}; }
double dot(const P3& a, const P3& b) { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; }
P3 cross(const P3& a, const P3& b) { return {a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]}; }
double len(const P3& a) { return jsHypot(a[0], a[1], a[2]); }
P3 at(const std::vector<double>& pos, uint32_t v) { return {pos[v * 3], pos[v * 3 + 1], pos[v * 3 + 2]}; }

using P2 = std::array<double, 2>;
constexpr double kPi = 3.141592653589793; // Math.PI

// Ear clipping of a simple polygon given counter-clockwise or clockwise.
std::optional<std::vector<Face>> earClip(const std::vector<P2>& poly) {
  const size_t n = poly.size();
  if (n < 3) return std::nullopt;
  double area = 0;
  for (size_t i = 0; i < n; ++i) {
    const P2 &a = poly[i], &b = poly[(i + 1) % n];
    area += a[0] * b[1] - b[0] * a[1];
  }
  const bool ccw = area > 0;
  std::vector<uint32_t> idx(n);
  for (size_t i = 0; i < n; ++i) idx[i] = (uint32_t)i;
  std::vector<Face> out;
  const auto cr = [](const P2& a, const P2& b, const P2& c) { return (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]); };
  const auto inTri = [&](const P2& p, const P2& a, const P2& b, const P2& c) {
    const double d1 = cr(a, b, p), d2 = cr(b, c, p), d3 = cr(c, a, p);
    return ccw ? d1 > 0 && d2 > 0 && d3 > 0 : d1 < 0 && d2 < 0 && d3 < 0;
  };
  size_t guard = 0;
  while (idx.size() > 3 && guard++ < n * n + 10) {
    bool clipped = false;
    for (size_t i = 0; i < idx.size(); ++i) {
      const uint32_t ia = idx[(i + idx.size() - 1) % idx.size()], ib = idx[i], ic = idx[(i + 1) % idx.size()];
      const P2 &a = poly[ia], &b = poly[ib], &c = poly[ic];
      const double turn = cr(a, b, c);
      if (ccw ? turn <= 1e-14 : turn >= -1e-14) continue;
      bool blocked = false;
      for (uint32_t j : idx) {
        if (j == ia || j == ib || j == ic) continue;
        if (inTri(poly[j], a, b, c)) {
          blocked = true;
          break;
        }
      }
      if (blocked) continue;
      out.push_back({ia, ib, ic});
      idx.erase(idx.begin() + i);
      clipped = true;
      break;
    }
    if (!clipped) return std::nullopt;
  }
  if (idx.size() == 3) out.push_back({idx[0], idx[1], idx[2]});
  return out;
}

// Flip inner edges where the two opposite angles add up to more than 180°.
void flipEdges(const std::vector<double>& pos, std::vector<Face>& faces, const std::unordered_set<uint32_t>& rim) {
  const auto P = [&](uint32_t v) { return at(pos, v); };
  const auto angle = [&](uint32_t o, uint32_t a, uint32_t b) {
    const P3 u = sub(P(a), P(o)), w = sub(P(b), P(o));
    double l = len(u) * len(w);
    if (l == 0 || std::isnan(l)) l = 1; // as JavaScript's (… || 1)
    return std::acos(std::max(-1.0, std::min(1.0, dot(u, w) / l)));
  };
  for (int pass = 0; pass < 4; ++pass) {
    OrderedMap<uint64_t, std::vector<std::pair<size_t, int>>> edges;
    for (size_t i = 0; i < faces.size(); ++i)
      for (int k = 0; k < 3; ++k) {
        const uint32_t a = faces[i][k], b = faces[i][(k + 1) % 3];
        const uint64_t key = a < b ? (uint64_t(a) << 32 | b) : (uint64_t(b) << 32 | a);
        edges[key].emplace_back(i, k);
      }
    int flipped = 0;
    std::unordered_set<size_t> dirty;
    for (auto& [_, list] : edges.items) {
      if (list.size() != 2) continue;
      const auto [i, ki] = list[0];
      const auto [j, kj] = list[1];
      if (dirty.count(i) || dirty.count(j)) continue;
      const Face fi = faces[i], fj = faces[j];
      const uint32_t a = fi[ki], b = fi[(ki + 1) % 3], c = fi[(ki + 2) % 3];
      const uint32_t d = fj[(kj + 2) % 3];
      if (fj[kj] != b || fj[(kj + 1) % 3] != a) continue;
      if (rim.count(a) && rim.count(b) && rim.count(c) && rim.count(d)) continue;
      if (angle(c, a, b) + angle(d, a, b) <= kPi + 1e-9) continue;
      const P3 n0 = cross(sub(P(b), P(a)), sub(P(c), P(a)));
      const P3 n1 = cross(sub(P(a), P(c)), sub(P(d), P(c)));
      const P3 n2 = cross(sub(P(b), P(d)), sub(P(c), P(d)));
      if (dot(n0, n1) <= 0 || dot(n0, n2) <= 0) continue;
      faces[i] = {c, a, d};
      faces[j] = {d, b, c};
      flipped++;
      dirty.insert(i);
      dirty.insert(j);
    }
    if (!flipped) break;
  }
}

// Split large patch triangles, even out their shapes by flipping edges, and
// relax the new points towards the average of their neighbours.
std::vector<Face> refine(std::vector<double>& pos, const std::vector<uint32_t>& loop, std::vector<Face> faces) {
  const auto P = [&](uint32_t v) { return at(pos, v); };
  double edgeSum = 0;
  for (size_t i = 0; i < loop.size(); ++i) edgeSum += len(sub(P(loop[i]), P(loop[(i + 1) % loop.size()])));
  const double target = edgeSum / loop.size();
  const double maxArea = 0.433 * target * target * 2;
  std::unordered_set<uint32_t> rim(loop.begin(), loop.end());
  std::unordered_set<uint32_t> fresh;
  const auto area = [&](const Face& f) { return len(cross(sub(P(f[1]), P(f[0])), sub(P(f[2]), P(f[0])))) / 2; };
  for (int round = 0; round < 10; ++round) {
    bool split = false;
    std::vector<Face> nextFaces;
    for (const Face& f : faces) {
      if (area(f) <= maxArea) {
        nextFaces.push_back(f);
        continue;
      }
      const uint32_t a = f[0], b = f[1], c = f[2];
      double m[3];
      for (int k = 0; k < 3; ++k) m[k] = (pos[a * 3 + k] + pos[b * 3 + k] + pos[c * 3 + k]) / 3;
      const uint32_t id = (uint32_t)(pos.size() / 3);
      pos.insert(pos.end(), m, m + 3);
      fresh.insert(id);
      nextFaces.push_back({a, b, id});
      nextFaces.push_back({b, c, id});
      nextFaces.push_back({c, a, id});
      split = true;
    }
    faces = std::move(nextFaces);
    flipEdges(pos, faces, rim);
    if (!split) break;
  }
  // Relax: each new point moves to the middle of its neighbours (in the order
  // the old code met them, as it moves them one after another).
  OrderedMap<uint32_t, OrderedSet<uint32_t>> nb;
  for (const Face& f : faces)
    for (int i = 0; i < 3; ++i) {
      const uint32_t v = f[i];
      if (!fresh.count(v)) continue;
      OrderedSet<uint32_t>& s = nb[v];
      s.add(f[(i + 1) % 3]);
      s.add(f[(i + 2) % 3]);
    }
  for (int it = 0; it < 60; ++it)
    for (auto& [v, s] : nb.items) {
      double m[3] = {0, 0, 0};
      for (uint32_t w : s.items)
        for (int k = 0; k < 3; ++k) m[k] += pos[w * 3 + k];
      for (int k = 0; k < 3; ++k) pos[v * 3 + k] = m[k] / s.size();
    }
  return faces;
}

}  // namespace

std::vector<Face> fillLoop(std::vector<double>& pos, const std::vector<uint32_t>& loop, FillMode mode) {
  std::vector<P3> pts;
  pts.reserve(loop.size());
  for (uint32_t v : loop) pts.push_back(at(pos, v));
  // Newell normal of the outline: the patch's facing.
  P3 n = {0, 0, 0};
  for (size_t i = 0; i < pts.size(); ++i) {
    const P3 &a = pts[i], &b = pts[(i + 1) % pts.size()];
    n[0] += (a[1] - b[1]) * (a[2] + b[2]);
    n[1] += (a[2] - b[2]) * (a[0] + b[0]);
    n[2] += (a[0] - b[0]) * (a[1] + b[1]);
  }
  const double nl = len(n);
  std::optional<std::vector<Face>> tris;
  if (nl > 1e-12) {
    for (double& x : n) x /= nl;
    const P3 u0 = std::fabs(n[0]) < 0.9 ? P3{1, 0, 0} : P3{0, 1, 0};
    const P3 u = cross(n, u0);
    const double ul = len(u);
    const P3 U = {u[0] / ul, u[1] / ul, u[2] / ul};
    const P3 V = cross(n, U);
    std::vector<P2> flat;
    flat.reserve(pts.size());
    for (const P3& p : pts) flat.push_back({dot(p, U), dot(p, V)});
    tris = earClip(flat);
  }
  std::vector<Face> faces;
  if (tris) {
    for (const Face& t : *tris) faces.push_back({loop[t[0]], loop[t[1]], loop[t[2]]});
  } else {
    // Outline folds over itself seen from any side: fan from its middle.
    P3 c = {0, 0, 0};
    for (const P3& p : pts) c = {c[0] + p[0], c[1] + p[1], c[2] + p[2]};
    for (double& x : c) x /= pts.size();
    const uint32_t id = (uint32_t)(pos.size() / 3);
    pos.insert(pos.end(), c.begin(), c.end());
    for (size_t i = 0; i < loop.size(); ++i) faces.push_back({id, loop[i], loop[(i + 1) % loop.size()]});
  }
  if (mode == FillMode::Smooth) faces = refine(pos, loop, std::move(faces));
  return faces;
}

}  // namespace anvil
