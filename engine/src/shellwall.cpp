// Shell's wall, in the engine (Anvil 2.0): a port of src/geometry/shellhollow/wall.ts
// (buildWall) and the grid helpers it uses from shellwall.ts (rasterise, distanceTo,
// isoSurface), step for step, so it gives what Shell gives; the joins are native
// (no 4 GB, every core), so no sections are needed.
//
// The wall in two parts:
//  1. The bulk, from a field on a fine grid. A point is in the wall if it lies behind
//     some face (straight behind it, or behind the edge or corner it shares with its
//     neighbours) from eps to the wall, and never if it lies straight in front of a face
//     (air), except in a gap narrower than the wall between two parts. At an open edge
//     a face's wall stops on the plane through the edge square to the face.
//  2. The outside, from a thin exact layer: a prism under each kept face only `layer`
//     deep, tapered where a neighbour folds back sharper than square, the gap under each
//     valley edge filled, and at an edge seated on another part a short step into it.

#include "shellwall.h"

#include <algorithm>
#include <array>
#include <cmath>
#include <limits>
#include <map>
#include <string>
#include <unordered_map>
#include <unordered_set>
#include <vector>

#include <manifold/manifold.h>
#include <tbb/parallel_for.h>

#include "bvh.h"
#include "rays.h"

namespace anvil {

using manifold::Manifold;
using manifold::MeshGL;
using manifold::MeshGL64;

namespace {

using V3 = std::array<double, 3>;
inline V3 sub(const V3& a, const V3& b) { return {a[0] - b[0], a[1] - b[1], a[2] - b[2]}; }
inline double dot(const V3& a, const V3& b) { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; }
inline V3 cross(const V3& a, const V3& b) { return {a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]}; }
inline double norm(const V3& a) { return std::sqrt(dot(a, a)); }
inline double angleAt(const V3& A, const V3& B, const V3& C) {
  const V3 e1 = sub(B, A), e2 = sub(C, A);
  const double l = norm(e1) * norm(e2);
  return std::acos(std::max(-1.0, std::min(1.0, dot(e1, e2) / (l != 0 ? l : 1))));
}
inline uint64_t ek(uint32_t a, uint32_t b) { return a < b ? (uint64_t(a) << 32) | b : (uint64_t(b) << 32) | a; }

// nearest point on a triangle (into out), and where on it: 0 inside, 1..3 an edge (ab, bc, ca), 4..6 a corner (a, b, c)
int closestOn(const V3& p, const V3& A, const V3& B, const V3& C, V3& out) {
  const V3 ab = sub(B, A), ac = sub(C, A), ap = sub(p, A);
  const double d1 = dot(ab, ap), d2 = dot(ac, ap);
  if (d1 <= 0 && d2 <= 0) {
    out = A;
    return 4;
  }
  const V3 bp = sub(p, B);
  const double d3 = dot(ab, bp), d4 = dot(ac, bp);
  if (d3 >= 0 && d4 <= d3) {
    out = B;
    return 5;
  }
  const double vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) {
    const double v = d1 / (d1 - d3);
    for (int k = 0; k < 3; ++k) out[k] = A[k] + v * ab[k];
    return 1;
  }
  const V3 cq = sub(p, C);
  const double d5 = dot(ab, cq), d6 = dot(ac, cq);
  if (d6 >= 0 && d5 <= d6) {
    out = C;
    return 6;
  }
  const double vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) {
    const double w2 = d2 / (d2 - d6);
    for (int k = 0; k < 3; ++k) out[k] = A[k] + w2 * ac[k];
    return 3;
  }
  const double va = d3 * d6 - d5 * d4;
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
    const double w2 = (d4 - d3) / (d4 - d3 + (d5 - d6));
    for (int k = 0; k < 3; ++k) out[k] = B[k] + w2 * (C[k] - B[k]);
    return 2;
  }
  const double den = 1 / (va + vb + vc), v = vb * den, w2 = vc * den;
  for (int k = 0; k < 3; ++k) out[k] = A[k] + ab[k] * v + ac[k] * w2;
  return 0;
}

struct Grid {
  V3 o;
  double h;
  int nx, ny, nz;
  size_t sxy, N;
  V3 centre(size_t g) const {
    const size_t i = g % nx, j = (g / nx) % ny, k = g / sxy;
    return {o[0] + (double(i) + 0.5) * h, o[1] + (double(j) + 0.5) * h, o[2] + (double(k) + 0.5) * h};
  }
};

// The triangles sampled onto the grid, finely enough that the air cannot slip through (shellwall.ts rasterise).
void rasterise(const std::vector<float>& P, const std::vector<uint32_t>& I, const Grid& G, std::vector<uint8_t>& out) {
  for (size_t f = 0; f < I.size() / 3; ++f) {
    const size_t a = size_t(I[f * 3]) * 3, b = size_t(I[f * 3 + 1]) * 3, c = size_t(I[f * 3 + 2]) * 3;
    const double l = std::max({std::hypot(P[b] - P[a], P[b + 1] - P[a + 1], P[b + 2] - P[a + 2]), std::hypot(P[c] - P[a], P[c + 1] - P[a + 1], P[c + 2] - P[a + 2]),
                               std::hypot(P[c] - P[b], P[c + 1] - P[b + 1], P[c + 2] - P[b + 2])});
    const int s = std::max(1, int(std::ceil(l / (G.h * 0.4))));
    for (int u = 0; u <= s; ++u)
      for (int v = 0; v <= s - u; ++v) {
        const int w = s - u - v;
        const long i = long(std::floor(((double(P[a]) * w + double(P[b]) * u + double(P[c]) * v) / s - G.o[0]) / G.h));
        const long j = long(std::floor(((double(P[a + 1]) * w + double(P[b + 1]) * u + double(P[c + 1]) * v) / s - G.o[1]) / G.h));
        const long k = long(std::floor(((double(P[a + 2]) * w + double(P[b + 2]) * u + double(P[c + 2]) * v) / s - G.o[2]) / G.h));
        if (i < 0 || j < 0 || k < 0 || i >= G.nx || j >= G.ny || k >= G.nz) continue;
        out[(size_t(k) * G.ny + size_t(j)) * G.nx + size_t(i)] = 1;
      }
  }
}

// Euclidean distance (in cells) from each cell to the nearest seed cell (Felzenszwalb & Huttenlocher).
template <class Seed>
std::vector<float> distanceTo(Seed seed, const Grid& G) {
  const size_t N = G.N;
  std::vector<float> g(N);
  for (size_t p = 0; p < N; ++p) g[p] = seed(p) ? 0.0f : std::numeric_limits<float>::infinity();
  const int nx = G.nx, ny = G.ny, nz = G.nz;
  const size_t sxy = G.sxy;
  const auto pass = [&](int len, size_t stride, const std::vector<size_t>& starts) {
    tbb::parallel_for(size_t(0), starts.size(), [&](size_t si) {
      std::vector<double> f(len), d(len), z(len + 1);
      std::vector<int> v(len);
      const size_t s0 = starts[si];
      for (int q = 0; q < len; ++q) f[q] = g[s0 + q * stride];
      const double INF = std::numeric_limits<double>::infinity();
      int k = 0;
      v[0] = 0;
      z[0] = -INF;
      z[1] = INF;
      for (int q = 1; q < len; ++q) {
        if (f[q] == INF) continue;
        if (f[v[k]] == INF) {
          v[k] = q;
          continue;
        }
        double s = (f[q] + double(q) * q - (f[v[k]] + double(v[k]) * v[k])) / (2.0 * q - 2.0 * v[k]);
        while (s <= z[k]) {
          k--;
          s = (f[q] + double(q) * q - (f[v[k]] + double(v[k]) * v[k])) / (2.0 * q - 2.0 * v[k]);
        }
        k++;
        v[k] = q;
        z[k] = s;
        z[k + 1] = INF;
      }
      if (f[v[0]] == INF) {
        for (int q = 0; q < len; ++q) g[s0 + q * stride] = std::numeric_limits<float>::infinity();
        return;
      }
      k = 0;
      for (int q = 0; q < len; ++q) {
        while (z[k + 1] < q) k++;
        d[q] = double(q - v[k]) * double(q - v[k]) + f[v[k]];
      }
      for (int q = 0; q < len; ++q) g[s0 + q * stride] = float(d[q]);
    });
  };
  std::vector<size_t> st;
  for (int k = 0; k < nz; ++k)
    for (int j = 0; j < ny; ++j) st.push_back((size_t(k) * ny + j) * nx);
  pass(nx, 1, st);
  st.clear();
  for (int k = 0; k < nz; ++k)
    for (int i = 0; i < nx; ++i) st.push_back(size_t(k) * sxy + i);
  pass(ny, size_t(nx), st);
  st.clear();
  for (int j = 0; j < ny; ++j)
    for (int i = 0; i < nx; ++i) st.push_back(size_t(j) * nx + i);
  pass(nz, sxy, st);
  for (size_t p = 0; p < N; ++p) g[p] = std::sqrt(g[p]);
  return g;
}

// A closed surface round the cells where val > 0, by marching tetrahedra (shellwall.ts isoSurface).
void isoSurface(const std::vector<float>& val, const Grid& G, std::vector<float>& pos, std::vector<uint32_t>& idx) {
  const int nx = G.nx, ny = G.ny, nz = G.nz;
  const size_t sxy = G.sxy, N = G.N;
  std::unordered_map<uint64_t, uint32_t> vid;
  const auto v = [&](size_t g) -> float {
    const size_t i = g % nx, j = (g / nx) % ny, k = g / sxy;
    return i == 0 || j == 0 || k == 0 || int(i) == nx - 1 || int(j) == ny - 1 || int(k) == nz - 1 ? -1.0f : val[g];
  };
  const auto at = [&](size_t g, int c) {
    const size_t i = g % nx, j = (g / nx) % ny, k = g / sxy;
    const size_t ijk[3] = {i, j, k};
    return G.o[c] + (double(ijk[c]) + 0.5) * G.h;
  };
  const auto edgeVert = [&](size_t a, size_t b) {
    const uint64_t key = a < b ? uint64_t(a) * N + b : uint64_t(b) * N + a;
    auto it = vid.find(key);
    if (it != vid.end()) return it->second;
    const double va = v(a), t = std::min(0.999, std::max(0.001, va / (va - double(v(b)))));
    for (int c = 0; c < 3; ++c) pos.push_back(float(at(a, c) + (at(b, c) - at(a, c)) * t));
    const uint32_t id = uint32_t(pos.size() / 3 - 1);
    vid.emplace(key, id);
    return id;
  };
  const auto mid = [&](const std::array<size_t, 2>& e, int c) { return (at(e[0], c) + at(e[1], c)) / 2; };
  const auto tri = [&](const std::array<size_t, 2>& e1, const std::array<size_t, 2>& e2, const std::array<size_t, 2>& e3, const std::vector<size_t>& ins, const std::vector<size_t>& outs) {
    V3 A, B, C;
    for (int c = 0; c < 3; ++c) A[c] = mid(e1, c), B[c] = mid(e2, c), C[c] = mid(e3, c);
    const V3 nrm = cross(sub(B, A), sub(C, A));
    double s = 0;
    for (int k = 0; k < 3; ++k) {
      double so = 0, si = 0;
      for (size_t g : outs) so += at(g, k);
      for (size_t g : ins) si += at(g, k);
      s += nrm[k] * (so / double(outs.size()) - si / double(ins.size()));
    }
    const uint32_t a = edgeVert(e1[0], e1[1]), b = edgeVert(e2[0], e2[1]), c = edgeVert(e3[0], e3[1]);
    if (s < 0) idx.insert(idx.end(), {a, c, b});
    else idx.insert(idx.end(), {a, b, c});
  };
  const size_t off[3] = {1, size_t(nx), sxy};
  const int perms[6][2] = {{0, 1}, {0, 2}, {1, 0}, {1, 2}, {2, 0}, {2, 1}};
  for (int k = 0; k < nz - 1; ++k)
    for (int j = 0; j < ny - 1; ++j)
      for (int i = 0; i < nx - 1; ++i) {
        const size_t g0 = (size_t(k) * ny + j) * nx + i, g7 = g0 + 1 + nx + sxy;
        int inside = 0;
        for (size_t g : {g0, g0 + 1, g0 + nx, g0 + 1 + nx, g0 + sxy, g0 + 1 + sxy, g0 + nx + sxy, g7})
          if (v(g) > 0) inside++;
        if (inside == 0 || inside == 8) continue;
        for (const auto& pr : perms) {
          const size_t t4[4] = {g0, g0 + off[pr[0]], g0 + off[pr[0]] + off[pr[1]], g7};
          std::vector<size_t> ins, outs;
          for (size_t g : t4) (v(g) > 0 ? ins : outs).push_back(g);
          if (ins.empty() || outs.empty()) continue;
          if (ins.size() != 2) {
            const size_t lone = ins.size() == 1 ? ins[0] : outs[0];
            const std::vector<size_t>& rest = ins.size() == 1 ? outs : ins;
            tri({lone, rest[0]}, {lone, rest[1]}, {lone, rest[2]}, ins, outs);
          } else {
            const size_t p = ins[0], q = ins[1], r = outs[0], s = outs[1];
            tri({p, r}, {p, s}, {q, s}, ins, outs);
            tri({p, r}, {q, s}, {q, r}, ins, outs);
          }
        }
      }
}

struct SkinFace {
  size_t f;
  std::array<uint32_t, 3> c;
  V3 n;  // inwards
  int panel = 0;
  std::array<V3, 3> dir{};
  std::array<double, 3> d{};
};
struct OpenEdge {
  uint32_t a, c;
  V3 A, u;
  double len;
  V3 m, n;
  uint64_t key;
  size_t face;
  int panel;
  std::array<bool, 2> reflex{false, false};
};
struct FaceData {
  V3 A, B, C, n;
  std::array<bool, 3> open, openV;
  std::array<V3, 3> en, vn;
  int panel;
};

}  // namespace

Manifold shellWall(const Mesh& mesh, const std::vector<uint8_t>& keep, const std::vector<int8_t>& side, const ShellWallOptions& opt, const std::vector<Manifold>& cutBlocks,
                   nlohmann::json* info) {
  const double wall = opt.wall, h = opt.h, layer = opt.layer, tol = opt.tol, eps = opt.eps, seatStep = opt.seatStep;
  const std::vector<float>& SP = mesh.pos;
  const std::vector<uint32_t>& SI = mesh.idx;
  const size_t SF = SI.size() / 3;
  double zGround = std::numeric_limits<double>::infinity();
  for (size_t i = 2; i < SP.size(); i += 3) zGround = std::min(zGround, double(SP[i]));

  // ---- the skin (skinOf)
  std::vector<V3> VP;
  std::vector<uint32_t> vidOf(SP.size() / 3);
  {
    std::unordered_map<std::string, uint32_t> vid;
    for (size_t v = 0; v < vidOf.size(); ++v) {
      const std::string k(reinterpret_cast<const char*>(&SP[v * 3]), sizeof(float) * 3);
      auto it = vid.find(k);
      if (it == vid.end()) {
        it = vid.emplace(k, uint32_t(VP.size())).first;
        VP.push_back({SP[v * 3], SP[v * 3 + 1], SP[v * 3 + 2]});
      }
      vidOf[v] = it->second;
    }
  }
  std::vector<SkinFace> faces;
  {
    std::unordered_set<std::string> twice;
    for (size_t f = 0; f < SF; ++f) {
      if (!keep[f] || !side[f]) continue;
      const std::array<uint32_t, 3> c{vidOf[SI[f * 3]], vidOf[SI[f * 3 + 1]], vidOf[SI[f * 3 + 2]]};
      if (c[0] == c[1] || c[1] == c[2] || c[0] == c[2]) continue;
      std::array<uint32_t, 3> s = c;
      std::sort(s.begin(), s.end());
      const std::string key(reinterpret_cast<const char*>(s.data()), sizeof(s));
      if (!twice.insert(key).second) continue;
      const V3 nn = cross(sub(VP[c[1]], VP[c[0]]), sub(VP[c[2]], VP[c[0]]));
      const double l = norm(nn);
      if (l < 1e-9) continue;
      SkinFace q;
      q.f = f;
      q.c = c;
      for (int k = 0; k < 3; ++k) q.n[k] = (-nn[k] / l) * side[f];
      faces.push_back(q);
    }
  }
  // edges, in the order they were met (as a Map keeps them)
  std::vector<uint64_t> edgeOrder;
  std::unordered_map<uint64_t, std::vector<uint32_t>> edges;
  for (size_t g = 0; g < faces.size(); ++g)
    for (int k = 0; k < 3; ++k) {
      const uint64_t e = ek(faces[g].c[k], faces[g].c[(k + 1) % 3]);
      auto it = edges.find(e);
      if (it == edges.end()) it = edges.emplace(e, std::vector<uint32_t>{}).first, edgeOrder.push_back(e);
      it->second.push_back(uint32_t(g));
    }
  std::vector<float> pos(VP.size() * 3);
  for (size_t v = 0; v < VP.size(); ++v)
    for (int k = 0; k < 3; ++k) pos[v * 3 + k] = float(VP[v][k]);
  std::vector<uint32_t> idx;
  idx.reserve(faces.size() * 3);
  for (const auto& q : faces) idx.insert(idx.end(), q.c.begin(), q.c.end());
  const RayCaster cast(pos, idx);
  const MeshBVH nearT(pos, idx);
  std::unordered_map<std::string, uint32_t> fIndex;
  for (size_t g = 0; g < faces.size(); ++g) fIndex.emplace(std::string(reinterpret_cast<const char*>(faces[g].c.data()), 12), uint32_t(g));
  const auto faceOfHit = [&](uint32_t treeFace) -> int {
    const auto cn = nearT.corners(treeFace);
    const std::array<uint32_t, 3> c{cn[0], cn[1], cn[2]};
    const auto it = fIndex.find(std::string(reinterpret_cast<const char*>(c.data()), 12));
    return it == fIndex.end() ? -1 : int(it->second);
  };
  // panels: faces joined by shared edges
  {
    std::vector<int> comp(faces.size());
    for (size_t i = 0; i < comp.size(); ++i) comp[i] = int(i);
    const auto find = [&](int x) {
      while (comp[x] != x) x = comp[x] = comp[comp[x]];
      return x;
    };
    for (const uint64_t e : edgeOrder) {
      const auto& list = edges[e];
      for (size_t i = 1; i < list.size(); ++i) {
        const int a = find(int(list[0])), b = find(int(list[i]));
        if (a != b) comp[a] = b;
      }
    }
    for (size_t g = 0; g < faces.size(); ++g) faces[g].panel = find(int(g));
  }
  // ---- the edges with one face: an opening, a seam, or seated
  std::vector<OpenEdge> open, seated;
  for (const uint64_t e : edgeOrder) {
    const auto& list = edges[e];
    if (list.size() != 1) continue;
    const SkinFace& q = faces[list[0]];
    const uint32_t a = uint32_t(e >> 32), c = uint32_t(e & 0xffffffffu);
    const V3 A = VP[a], C = VP[c], dir = sub(C, A);
    const double len = norm(dir);
    if (len < 1e-9) continue;
    const V3 u{dir[0] / len, dir[1] / len, dir[2] / len};
    V3 m = cross(u, q.n);
    uint32_t third = 0;
    for (uint32_t v : q.c)
      if (v != a && v != c) {
        third = v;
        break;
      }
    if (dot(m, sub(VP[third], A)) > 0) m = {-m[0], -m[1], -m[2]};
    OpenEdge E{a, c, A, u, len, m, q.n, e, list[0], q.panel, {false, false}};
    const double nudge = std::min(0.02, len * 0.2);
    bool onSeam = true;
    for (double t : {0.25, 0.5, 0.75}) {
      const V3 p{A[0] + u[0] * len * t + m[0] * nudge, A[1] + u[1] * len * t + m[1] * nudge, A[2] + u[2] * len * t + m[2] * nudge};
      const auto r = nearT.closestPointToPoint(p, nudge);
      if (!(r && r->distance < nudge * 0.5)) {
        onSeam = false;
        break;
      }
    }
    if (onSeam) continue;
    const auto inside = [&](double t, double s) {
      const V3 p{A[0] + u[0] * len * t + m[0] * s + q.n[0] * 0.01, A[1] + u[1] * len * t + m[1] * s + q.n[1] * 0.01, A[2] + u[2] * len * t + m[2] * s + q.n[2] * 0.01};
      const auto r = nearT.closestPointToPoint(p, 0.5);
      if (!r) return false;
      const int fi = faceOfHit(r->face);
      if (fi < 0 || faces[size_t(fi)].panel == q.panel) return false;
      return dot(sub(p, r->point), faces[size_t(fi)].n) > 0;
    };
    bool isSeated = true;
    for (double t : {0.25, 0.5, 0.75})
      if (!(inside(t, 0.03) && inside(t, seatStep))) {
        isSeated = false;
        break;
      }
    if (isSeated) {
      seated.push_back(E);
      continue;
    }
    open.push_back(E);
  }
  std::unordered_set<uint64_t> isOpenE;
  std::unordered_set<uint32_t> openV;
  for (const auto& e : open) isOpenE.insert(e.key), openV.insert(e.a), openV.insert(e.c);

  // ---- 2. the exact layer
  std::vector<std::vector<uint32_t>> vFaces(VP.size());
  for (size_t g = 0; g < faces.size(); ++g)
    for (uint32_t v : faces[g].c) vFaces[v].push_back(uint32_t(g));
  std::vector<V3> vN(VP.size(), V3{0, 0, 0});
  std::vector<uint8_t> hasVN(VP.size(), 0);
  for (const auto& q : faces)
    for (int k = 0; k < 3; ++k) {
      const uint32_t v = q.c[k];
      const double ang = angleAt(VP[v], VP[q.c[(k + 1) % 3]], VP[q.c[(k + 2) % 3]]);
      hasVN[v] = 1;
      for (int c = 0; c < 3; ++c) vN[v][c] += q.n[c] * ang;
    }
  tbb::parallel_for(size_t(0), faces.size(), [&](size_t gi) {
    SkinFace& q = faces[gi];
    for (int k = 0; k < 3; ++k) {
      const uint32_t v = q.c[k];
      double mm = 1;
      for (uint32_t g : vFaces[v]) mm = std::min(mm, dot(q.n, faces[g].n));
      V3 dir = q.n;
      if (mm < -1e-6) {
        const V3 t = vN[v];
        const double l = norm(t);
        bool ok = l > 1e-9;
        V3 pn{0, 0, 0};
        if (ok) pn = {t[0] / l, t[1] / l, t[2] / l};
        double worst = -1;
        if (ok) {
          worst = std::numeric_limits<double>::infinity();
          for (uint32_t g : vFaces[v]) worst = std::min(worst, dot(pn, faces[g].n));
        }
        if (worst < 0.05 || !ok) {
          q.dir[k] = q.n;
          q.d[k] = 0;
          continue;
        }
        dir = pn;
      }
      q.dir[k] = dir;
      const V3 o{VP[v][0] + dir[0] * 1e-4, VP[v][1] + dir[1] * 1e-4, VP[v][2] + dir[2] * 1e-4};
      double travelled = 0, depth = layer;
      bool done = false;
      for (int tries = 0; tries < 4 && !done; ++tries) {
        const auto r = cast.firstHit({o[0] + dir[0] * travelled, o[1] + dir[1] * travelled, o[2] + dir[2] * travelled}, dir);
        if (r.face < 0 || travelled + r.t > layer) {
          depth = layer;
          done = true;
          break;
        }
        const SkinFace& hit = faces[size_t(r.face)];
        const bool own = hit.c[0] == v || hit.c[1] == v || hit.c[2] == v;
        if (dot(hit.n, dir) < 0 && !own && travelled + r.t > 1e-3) {
          depth = travelled + r.t;
          done = true;
          break;
        }
        travelled += r.t + 1e-4;
      }
      q.d[k] = depth;
    }
  });
  const auto off = [&](uint32_t v, const SkinFace& q, int k) {
    V3 r{VP[v][0] + q.dir[k][0] * q.d[k], VP[v][1] + q.dir[k][1] * q.d[k], VP[v][2] + q.dir[k][2] * q.d[k]};
    r[2] = std::max(r[2], zGround);
    return r;
  };
  const auto kOf = [](const SkinFace& q, uint32_t v) {
    for (int k = 0; k < 3; ++k)
      if (q.c[k] == v) return k;
    return 0;
  };
  std::vector<std::vector<V3>> hulls;
  for (const auto& q : faces) hulls.push_back({VP[q.c[0]], VP[q.c[1]], VP[q.c[2]], off(q.c[0], q, 0), off(q.c[1], q, 1), off(q.c[2], q, 2)});
  for (const uint64_t e : edgeOrder) {
    const auto& list = edges[e];
    if (list.size() != 2) continue;
    const SkinFace &q1 = faces[list[0]], &q2 = faces[list[1]];
    const uint32_t a = uint32_t(e >> 32), b = uint32_t(e & 0xffffffffu);
    uint32_t third = 0;
    for (uint32_t v : q2.c)
      if (v != a && v != b) {
        third = v;
        break;
      }
    if (dot(sub(VP[third], VP[a]), q1.n) >= -1e-6) continue;  // not a valley
    if (dot(q1.n, q2.n) > 0.99999) continue;
    std::vector<V3> pts{VP[a], VP[b]};
    for (const SkinFace* q : {&q1, &q2})
      for (uint32_t v : {a, b}) pts.push_back(off(v, *q, kOf(*q, v)));
    hulls.push_back(pts);
  }
  for (const auto& E : seated) {
    const SkinFace& q = faces[E.face];
    const std::array<V3, 4> quad{VP[E.a], VP[E.c], off(E.a, q, kOf(q, E.a)), off(E.c, q, kOf(q, E.c))};
    std::vector<V3> pts(quad.begin(), quad.end());
    for (const V3& p : quad) pts.push_back({p[0] + E.m[0] * seatStep, p[1] + E.m[1] * seatStep, p[2] + E.m[2] * seatStep});
    hulls.push_back(pts);
  }

  // ---- 1. the bulk
  V3 bmin{INFINITY, INFINITY, INFINITY}, bmax{-INFINITY, -INFINITY, -INFINITY};
  for (const V3& p : VP)
    for (int k = 0; k < 3; ++k) bmin[k] = std::min(bmin[k], p[k]), bmax[k] = std::max(bmax[k], p[k]);
  const int pd = int(std::ceil(wall / h)) + 4;
  Grid G;
  for (int k = 0; k < 3; ++k) G.o[k] = bmin[k] - pd * h;
  G.h = h;
  G.nx = int(std::ceil((bmax[0] - bmin[0]) / h)) + 2 * pd;
  G.ny = int(std::ceil((bmax[1] - bmin[1]) / h)) + 2 * pd;
  G.nz = int(std::ceil((bmax[2] - bmin[2]) / h)) + 2 * pd;
  G.sxy = size_t(G.nx) * G.ny;
  G.N = G.sxy * G.nz;
  const size_t N = G.N;
  std::vector<uint8_t> skinCells(N, 0);
  rasterise(pos, idx, G, skinCells);
  const std::vector<float> dS = distanceTo([&](size_t g) { return skinCells[g] == 1; }, G);
  {
    std::unordered_map<uint32_t, std::vector<size_t>> ends;
    for (size_t i = 0; i < open.size(); ++i)
      for (uint32_t v : {open[i].a, open[i].c}) ends[v].push_back(i);
    for (size_t i = 0; i < open.size(); ++i) {
      OpenEdge& e = open[i];
      const uint32_t vv[2] = {e.a, e.c};
      for (int s = 0; s < 2; ++s) {
        const uint32_t v = vv[s];
        const OpenEdge* other = nullptr;
        for (size_t j : ends[v])
          if (j != i) {
            other = &open[j];
            break;
          }
        if (!other) {
          e.reflex[s] = false;
          continue;
        }
        const uint32_t far = other->a == v ? other->c : other->a;
        e.reflex[s] = dot(sub(VP[far], VP[v]), e.m) > 1e-9;
      }
    }
  }
  const double R = wall + 3 * h, range = 3 * h;
  const double HS = R;
  const auto hk = [](long x, long y, long z) { return (uint64_t(uint32_t(x + 1048576)) << 42) ^ (uint64_t(uint32_t(y + 1048576)) << 21) ^ uint64_t(uint32_t(z + 1048576)); };
  std::unordered_map<uint64_t, std::vector<uint32_t>> hash;
  for (size_t i = 0; i < open.size(); ++i) {
    const OpenEdge& e = open[i];
    const int steps = std::max(1, int(std::ceil(e.len / (HS * 0.5))));
    std::unordered_set<uint64_t> seen;
    for (int t = 0; t <= steps; ++t) {
      const V3 p{e.A[0] + (e.u[0] * e.len * t) / steps, e.A[1] + (e.u[1] * e.len * t) / steps, e.A[2] + (e.u[2] * e.len * t) / steps};
      for (int dx = -1; dx <= 1; ++dx)
        for (int dy = -1; dy <= 1; ++dy)
          for (int dz = -1; dz <= 1; ++dz) {
            const uint64_t key = hk(long(std::floor(p[0] / HS)) + dx, long(std::floor(p[1] / HS)) + dy, long(std::floor(p[2] / HS)) + dz);
            if (!seen.insert(key).second) continue;
            hash[key].push_back(uint32_t(i));
          }
    }
  }
  struct Cut {
    bool ok;
    double c;
    V3 q;
  };
  const auto cutOf = [&](const OpenEdge& e, const V3& p) -> Cut {
    const V3 ap = sub(p, e.A);
    const double along = dot(ap, e.u);
    if (along < 0 && e.reflex[0]) return {false, 0, {}};
    if (along > e.len && e.reflex[1]) return {false, 0, {}};
    const double s = std::max(0.0, std::min(e.len, along));
    const V3 q{e.A[0] + e.u[0] * s, e.A[1] + e.u[1] * s, e.A[2] + e.u[2] * s}, pq = sub(p, q);
    const double depth = dot(pq, e.n);
    if (depth < -range || depth > wall + range) return {false, 0, {}};
    const double lat = dot(pq, e.m);
    if (along >= 0 && along <= e.len) return {true, -lat, q};
    const V3 inPlane{pq[0] - depth * e.n[0], pq[1] - depth * e.n[1], pq[2] - depth * e.n[2]};
    return {true, lat > 0 ? -norm(inPlane) : -lat, q};
  };
  std::unordered_map<uint64_t, V3> eN;
  for (const uint64_t e : edgeOrder) {
    V3 t{0, 0, 0};
    for (uint32_t g : edges[e])
      for (int c = 0; c < 3; ++c) t[c] += faces[g].n[c];
    eN[e] = t;
  }
  std::vector<FaceData> FD(faces.size());
  for (size_t g = 0; g < faces.size(); ++g) {
    const SkinFace& q = faces[g];
    FaceData& t = FD[g];
    t.A = VP[q.c[0]], t.B = VP[q.c[1]], t.C = VP[q.c[2]], t.n = q.n, t.panel = q.panel;
    const uint64_t ke[3] = {ek(q.c[0], q.c[1]), ek(q.c[1], q.c[2]), ek(q.c[2], q.c[0])};
    for (int k = 0; k < 3; ++k) {
      t.open[k] = isOpenE.count(ke[k]) > 0;
      t.openV[k] = openV.count(q.c[k]) > 0;
      t.en[k] = eN[ke[k]];
      t.vn[k] = vN[q.c[k]];
    }
  }
  const double BS = R;
  const auto nk = [](long x, long y, long z) { return (uint64_t(uint32_t(x + 4096)) * 8192 + uint64_t(uint32_t(y + 4096))) * 8192 + uint64_t(uint32_t(z + 4096)); };
  std::unordered_map<uint64_t, std::vector<uint32_t>> buckets;
  for (size_t g = 0; g < FD.size(); ++g) {
    const FaceData& t = FD[g];
    long lo[3], hi[3];
    for (int k = 0; k < 3; ++k) {
      lo[k] = long(std::floor((std::min({t.A[k], t.B[k], t.C[k]}) - R) / BS));
      hi[k] = long(std::floor((std::max({t.A[k], t.B[k], t.C[k]}) + R) / BS));
    }
    for (long x = lo[0]; x <= hi[0]; ++x)
      for (long y = lo[1]; y <= hi[1]; ++y)
        for (long z = lo[2]; z <= hi[2]; ++z) buckets[nk(x, y, z)].push_back(uint32_t(g));
  }
  const double band = wall / h + 3;
  std::vector<float> field(N, -3.0f);
  const double cutIn = 0.06;
  const size_t NP = faces.size();
  tbb::parallel_for(tbb::blocked_range<size_t>(0, N, 4096), [&](const tbb::blocked_range<size_t>& rg) {
    std::vector<int> seenP(NP, 0);
    std::vector<double> bestD(NP);
    std::vector<int> bestF(NP), bestW(NP);
    std::vector<V3> bestP(NP);
    std::vector<int> used;
    int stamp = 0;
    std::vector<std::tuple<int, double, V3>> cuts;
    std::vector<std::tuple<V3, double, V3>> behind;
    std::vector<std::pair<V3, double>> front;
    for (size_t g = rg.begin(); g != rg.end(); ++g) {
      if (dS[g] > band) continue;
      const V3 p = G.centre(g);
      const auto bit = buckets.find(nk(long(std::floor(p[0] / BS)), long(std::floor(p[1] / BS)), long(std::floor(p[2] / BS))));
      if (bit == buckets.end()) continue;
      cuts.clear();
      const auto hit = hash.find(hk(long(std::floor(p[0] / HS)), long(std::floor(p[1] / HS)), long(std::floor(p[2] / HS))));
      if (hit != hash.end())
        for (uint32_t ei : hit->second) {
          const Cut r = cutOf(open[ei], p);
          if (r.ok) cuts.emplace_back(open[ei].panel, r.c - cutIn, r.q);
        }
      ++stamp;
      double dmin = INFINITY;
      used.clear();
      for (uint32_t fi : bit->second) {
        V3 cp;
        const int where = closestOn(p, FD[fi].A, FD[fi].B, FD[fi].C, cp);
        const double d = norm(sub(p, cp));
        if (d > R) continue;
        const int pn = FD[fi].panel;
        if (seenP[size_t(pn)] != stamp) {
          seenP[size_t(pn)] = stamp;
          bestD[size_t(pn)] = INFINITY;
          used.push_back(pn);
        }
        if (d < bestD[size_t(pn)]) bestD[size_t(pn)] = d, bestF[size_t(pn)] = int(fi), bestW[size_t(pn)] = where, bestP[size_t(pn)] = cp;
        if (d < dmin) dmin = d;
      }
      double Bv = -INFINITY;
      behind.clear(), front.clear();
      for (int pn : used) {
        const FaceData& t = FD[size_t(bestF[size_t(pn)])];
        const int where = bestW[size_t(pn)];
        const double d = bestD[size_t(pn)];
        const V3 at = bestP[size_t(pn)], pc = sub(p, at);
        V3 nn = t.n;
        bool onOpen = false;
        if (where >= 1 && where <= 3) {
          onOpen = t.open[where - 1];
          if (!onOpen) nn = t.en[where - 1];
        } else if (where >= 4) {
          onOpen = t.openV[where - 4];
          if (!onOpen) nn = t.vn[where - 4];
        }
        if (onOpen && dot(pc, t.n) < 0.999 * d) continue;
        const double dt = dot(pc, nn);
        if (dt > 0) {
          double slab = std::min(d - eps, wall - d);
          for (const auto& [cpn, c, q] : cuts)
            if (cpn == pn && c < slab && norm(sub(at, q)) < range + h) slab = c;
          if (slab > Bv) Bv = slab;
          behind.emplace_back(at, d, nn);
        } else front.emplace_back(at, d);
      }
      if (dmin == INFINITY) continue;
      double Cv = INFINITY, Gv = -INFINITY;
      for (const auto& [bt, dB] : front) {
        bool counts = true;
        for (const auto& [aa, dA, nA] : behind) {
          (void)dA;
          const bool inA = dot(sub(bt, aa), nA) > 0;
          const bool sameSide = dot(sub(aa, p), sub(bt, p)) > 0;
          if (!inA || !sameSide) {
            counts = false;
            break;
          }
        }
        if (counts && -dB < Cv) Cv = -dB;
        for (const auto& [ct, dC] : front)
          if (&ct != &bt && dot(sub(bt, p), sub(ct, p)) < 0) Gv = std::max(Gv, (wall - dB - dC) / 2);
      }
      double val = std::max(std::min(Bv, Cv), Gv);
      if (!(val > -3 * h)) val = -3 * h;
      field[g] = float(std::max(-3.0, std::min(3.0, val / h)));
    }
  });

  // solid parts of the stock thinner than thin.T stay solid, as in the stock
  const auto nb6 = [&](size_t g, size_t* out) {
    const size_t i = g % G.nx, j = (g / G.nx) % G.ny, k = g / G.sxy;
    out[0] = i > 0 ? g - 1 : SIZE_MAX;
    out[1] = int(i) < G.nx - 1 ? g + 1 : SIZE_MAX;
    out[2] = j > 0 ? g - G.nx : SIZE_MAX;
    out[3] = int(j) < G.ny - 1 ? g + G.nx : SIZE_MAX;
    out[4] = k > 0 ? g - G.sxy : SIZE_MAX;
    out[5] = int(k) < G.nz - 1 ? g + G.sxy : SIZE_MAX;
  };
  if (opt.debug) opt.debug->fieldBulk = field;
  if (opt.thinT > 0) {
    std::vector<uint8_t> surf(N, 0), wallC(N, 0);
    rasterise(SP, SI, G, surf);
    for (size_t g = 0; g < N; ++g)
      if (surf[g]) {
        const long i = long(g % G.nx), j = long((g / G.nx) % G.ny), k = long(g / G.sxy);
        const int six[7][3] = {{0, 0, 0}, {1, 0, 0}, {-1, 0, 0}, {0, 1, 0}, {0, -1, 0}, {0, 0, 1}, {0, 0, -1}};
        for (const auto& s : six) {
          const long ii = i + s[0], jj = j + s[1], kk = k + s[2];
          if (ii >= 0 && jj >= 0 && kk >= 0 && ii < G.nx && jj < G.ny && kk < G.nz) wallC[(size_t(kk) * G.ny + size_t(jj)) * G.nx + size_t(ii)] = 1;
        }
      }
    std::vector<uint8_t> reached(N, 0);
    std::vector<size_t> queue;
    queue.reserve(N / 4);
    for (size_t g = 0; g < N; ++g) {
      const size_t i = g % G.nx, j = (g / G.nx) % G.ny, k = g / G.sxy;
      if ((i == 0 || j == 0 || k == 0 || int(i) == G.nx - 1 || int(j) == G.ny - 1 || int(k) == G.nz - 1) && !wallC[g]) reached[g] = 1, queue.push_back(g);
    }
    for (size_t qh = 0; qh < queue.size(); ++qh) {
      size_t nb[6];
      nb6(queue[qh], nb);
      for (size_t r : nb)
        if (r != SIZE_MAX && !reached[r] && !wallC[r]) reached[r] = 1, queue.push_back(r);
    }
    // the stock's own way out at its edges and corners
    std::vector<V3> svN(SP.size() / 3, V3{0, 0, 0});
    std::unordered_map<uint64_t, V3> seN;
    const auto sN = [&](size_t f, V3& A, V3& B, V3& C) {
      A = {SP[size_t(SI[f * 3]) * 3], SP[size_t(SI[f * 3]) * 3 + 1], SP[size_t(SI[f * 3]) * 3 + 2]};
      B = {SP[size_t(SI[f * 3 + 1]) * 3], SP[size_t(SI[f * 3 + 1]) * 3 + 1], SP[size_t(SI[f * 3 + 1]) * 3 + 2]};
      C = {SP[size_t(SI[f * 3 + 2]) * 3], SP[size_t(SI[f * 3 + 2]) * 3 + 1], SP[size_t(SI[f * 3 + 2]) * 3 + 2]};
      return cross(sub(B, A), sub(C, A));
    };
    for (size_t f = 0; f < SF; ++f) {
      V3 A, B, C;
      const V3 nn = sN(f, A, B, C);
      const double l = norm(nn);
      if (l < 1e-12) continue;
      const V3 u{nn[0] / l, nn[1] / l, nn[2] / l};
      const V3 Vs[3] = {A, B, C};
      for (int k = 0; k < 3; ++k) {
        const uint32_t v = SI[f * 3 + k];
        const double ang = angleAt(Vs[k], Vs[(k + 1) % 3], Vs[(k + 2) % 3]);
        for (int c = 0; c < 3; ++c) svN[v][c] += u[c] * ang;
        const uint32_t w2 = SI[f * 3 + (k + 1) % 3];
        V3& te = seN[ek(v, w2)];
        for (int c = 0; c < 3; ++c) te[c] += u[c];
      }
    }
    const MeshBVH nearAll(SP, SI);
    std::unordered_map<std::string, uint32_t> triF;
    for (size_t f = 0; f < SF; ++f) triF[std::string(reinterpret_cast<const char*>(&SI[f * 3]), 12)] = uint32_t(f);
    const auto stockFace = [&](uint32_t treeFace) -> long {
      const auto cn = nearAll.corners(treeFace);
      const std::array<uint32_t, 3> c{cn[0], cn[1], cn[2]};
      const auto it = triF.find(std::string(reinterpret_cast<const char*>(c.data()), 12));
      return it == triF.end() ? -1 : long(it->second);
    };
    std::vector<uint8_t> inside(N, 0);
    tbb::parallel_for(size_t(0), N, [&](size_t g) {
      if (reached[g]) return;
      if (!wallC[g]) {
        inside[g] = 1;
        return;
      }
      const V3 q = G.centre(g);
      const auto r = nearAll.closestPointToPoint(q, 3 * h);
      if (!r) return;
      const long f = stockFace(r->face);
      if (f < 0) return;
      V3 A, B, C, cq;
      const V3 fn = sN(size_t(f), A, B, C);
      const int where = closestOn(q, A, B, C, cq);
      V3 nn = fn;
      bool has = true;
      if (where >= 1 && where <= 3) {
        const uint32_t v = SI[size_t(f) * 3 + where - 1], w2 = SI[size_t(f) * 3 + (where % 3)];
        const auto it = seN.find(ek(v, w2));
        if (it == seN.end()) has = false;
        else nn = it->second;
      } else if (where >= 4) nn = svN[SI[size_t(f) * 3 + where - 4]];
      if (has && dot(sub(q, cq), nn) < 0) inside[g] = 2;
    });
    {
      std::vector<size_t> q2;
      for (size_t g = 0; g < N; ++g)
        if (inside[g] == 1) q2.push_back(g);
      for (size_t h2 = 0; h2 < q2.size(); ++h2) {
        size_t nb[6];
        nb6(q2[h2], nb);
        for (size_t r : nb)
          if (r != SIZE_MAX && inside[r] == 2) inside[r] = 1, q2.push_back(r);
      }
      for (size_t g = 0; g < N; ++g)
        if (inside[g] == 2) inside[g] = 0;
    }
    const std::vector<float> Din = distanceTo([&](size_t g) { return !inside[g]; }, G);
    const double half = opt.thinT / 2 / h;
    const std::vector<float> Dseed = distanceTo([&](size_t g) { return inside[g] && Din[g] > half; }, G);
    const std::vector<float> Dout = distanceTo([&](size_t g) { return inside[g] == 1; }, G);
    tbb::parallel_for(size_t(0), N, [&](size_t g) {
      if (Din[g] > half + 3 || Dout[g] > 2 || (!inside[g] && field[g] > 0)) return;
      const V3 p = G.centre(g);
      const auto r = nearAll.closestPointToPoint(p, 3 * h + opt.thinT);
      if (!r) return;
      const long f = stockFace(r->face);
      if (f < 0 || !opt.allowed[size_t(f)]) return;
      const double sd = inside[g] ? r->distance : -r->distance;
      if (!inside[g] && r->distance > 3 * h) return;
      const double v = std::min(sd - eps, double(Dseed[g]) * h - opt.thinT / 2);
      const float fv = float(std::max(-3.0, std::min(3.0, v / h)));
      if (fv > field[g]) field[g] = fv;
    });
    // where a part stays solid, its own hidden faces get the exact layer too
    std::vector<uint32_t> sel;
    std::unordered_map<uint32_t, double> selDep;
    std::unordered_map<uint32_t, V3> selN;
    const auto cellOf = [&](const V3& q) -> long {
      const long i = long(std::floor((q[0] - G.o[0]) / h)), j = long(std::floor((q[1] - G.o[1]) / h)), k = long(std::floor((q[2] - G.o[2]) / h));
      return i < 0 || j < 0 || k < 0 || i >= G.nx || j >= G.ny || k >= G.nz ? -1 : long((size_t(k) * G.ny + size_t(j)) * G.nx + size_t(i));
    };
    for (size_t f = 0; f < SF; ++f) {
      if (keep[f] || !opt.allowed[f]) continue;
      V3 A, B, C;
      const V3 nn = sN(f, A, B, C);
      const double l = norm(nn);
      if (l < 1e-9) continue;
      const V3 nin{-nn[0] / l, -nn[1] / l, -nn[2] / l};
      const V3 c{(A[0] + B[0] + C[0]) / 3, (A[1] + B[1] + C[1]) / 3, (A[2] + B[2] + C[2]) / 3};
      const long g = cellOf({c[0] + nin[0] * 0.3, c[1] + nin[1] * 0.3, c[2] + nin[2] * 0.3});
      if (g < 0 || !inside[size_t(g)] || double(Dseed[size_t(g)]) * h <= opt.thinT / 2) continue;
      const double dep = std::min(layer, 0.45 * double(Din[size_t(g)]) * h);
      if (dep < 0.02) continue;
      sel.push_back(uint32_t(f));
      selDep[uint32_t(f)] = dep;
      selN[uint32_t(f)] = nin;
    }
    for (uint32_t f : sel) {
      V3 A, B, C;
      sN(f, A, B, C);
      const V3 nin = selN[f];
      const double dep = selDep[f];
      std::vector<V3> pts{A, B, C};
      for (const V3& p : {A, B, C}) {
        V3 r{p[0] + nin[0] * dep, p[1] + nin[1] * dep, p[2] + nin[2] * dep};
        r[2] = std::max(r[2], zGround);
        pts.push_back(r);
      }
      hulls.push_back(pts);
    }
    if (opt.debug) opt.debug->fieldThin = field;
    // gaps between stacked layers of the skin
    {
      std::vector<uint32_t> kIdx, kIds;
      for (size_t f = 0; f < SF; ++f)
        if (keep[f] && side[f]) kIds.push_back(uint32_t(f)), kIdx.insert(kIdx.end(), SI.begin() + long(f * 3), SI.begin() + long(f * 3 + 3));
      if (!kIdx.empty()) {
        const MeshBVH nearK(SP, kIdx);
        const RayCaster castK(SP, kIdx);
        const auto seenN = [&](size_t f, V3& out) {
          V3 A, B, C;
          const V3 nn = sN(f, A, B, C);
          const double l = norm(nn);
          if (!(l > 0)) return false;
          for (int c = 0; c < 3; ++c) out[c] = (nn[c] / l) * side[f];
          return true;
        };
        tbb::parallel_for(size_t(0), N, [&](size_t g) {
          if (field[g] > 0 || reached[g]) return;
          const V3 q = G.centre(g);
          const auto r = nearK.closestPointToPoint(q, wall);
          if (!r) return;
          const auto cn = nearK.corners(r->face);
          const std::array<uint32_t, 3> ck{cn[0], cn[1], cn[2]};
          const auto fit = triF.find(std::string(reinterpret_cast<const char*>(ck.data()), 12));
          const long f = fit == triF.end() ? -1 : long(fit->second);
          if (f < 0) return;
          V3 nf;
          if (!seenN(size_t(f), nf)) return;
          const double front = dot(sub(q, r->point), nf);
          if (front < -1e-6) return;
          const auto hit = castK.firstHit({r->point[0] + nf[0] * 1e-3, r->point[1] + nf[1] * 1e-3, r->point[2] + nf[2] * 1e-3}, nf);
          if (hit.face < 0 || hit.t >= wall) return;
          V3 n2;
          if (!seenN(kIds[size_t(hit.face)], n2) || dot(n2, nf) <= 0.5) return;
          const double under = hit.t - front;
          if (under < eps) return;
          const float v = float(std::min(3.0, (under - eps) / h));
          if (v > field[g]) field[g] = v;
        });
      }
    }
  }
  // nothing below the stock's lowest point
  for (size_t g = 0; g < N; ++g) {
    const double z = G.o[2] + (double(g / G.sxy) + 0.5) * h;
    const double v = (z - zGround) / h;
    if (v < field[g]) field[g] = float(std::max(-3.0, v));
  }
  // ---- the inner wall
  std::vector<float> ipos;
  std::vector<uint32_t> iidx;
  isoSurface(field, G, ipos, iidx);
  if (opt.debug) {
    opt.debug->field = field;
    opt.debug->isoPos = ipos;
    opt.debug->isoIdx = iidx;
  }
  {
    const double deep = 0.3;
    const int rounds = 12;
    const size_t NV = ipos.size() / 3;
    std::vector<float> wgt(NV);
    tbb::parallel_for(size_t(0), NV, [&](size_t v) {
      const auto r = nearT.closestPointToPoint({ipos[v * 3], ipos[v * 3 + 1], ipos[v * 3 + 2]}, 2 * deep);
      wgt[v] = !r ? 1.0f : float(std::max(0.0, std::min(1.0, (r->distance - deep) / deep)));
    });
    std::vector<int> deg(NV + 1, 0);
    std::unordered_set<uint64_t> ekeys;
    std::vector<uint32_t> pairs;
    for (size_t f = 0; f < iidx.size() / 3; ++f)
      for (int k = 0; k < 3; ++k) {
        const uint32_t a = iidx[f * 3 + k], c = iidx[f * 3 + (k + 1) % 3];
        if (!ekeys.insert(ek(a, c)).second) continue;
        pairs.push_back(a), pairs.push_back(c);
        deg[a + 1]++, deg[c + 1]++;
      }
    for (size_t v = 0; v < NV; ++v) deg[v + 1] += deg[v];
    std::vector<uint32_t> adj(static_cast<size_t>(deg[NV]));
    std::vector<int> fillAt(deg.begin(), deg.begin() + long(NV));
    for (size_t e = 0; e < pairs.size(); e += 2) adj[size_t(fillAt[pairs[e]]++)] = pairs[e + 1], adj[size_t(fillAt[pairs[e + 1]]++)] = pairs[e];
    std::vector<float> tmp(ipos.size());
    for (int it = 0; it < rounds * 2; ++it) {
      const double lam = it % 2 ? -0.53 : 0.5;
      tbb::parallel_for(size_t(0), NV, [&](size_t v) {
        const int m = deg[v + 1] - deg[v];
        if (!wgt[v] || !m) {
          tmp[v * 3] = ipos[v * 3], tmp[v * 3 + 1] = ipos[v * 3 + 1], tmp[v * 3 + 2] = ipos[v * 3 + 2];
          return;
        }
        double sx = 0, sy = 0, sz = 0;
        for (int e = deg[v]; e < deg[v + 1]; ++e) {
          const uint32_t u = adj[size_t(e)];
          sx += ipos[size_t(u) * 3], sy += ipos[size_t(u) * 3 + 1], sz += ipos[size_t(u) * 3 + 2];
        }
        const double t = lam * wgt[v];
        tmp[v * 3] = float(ipos[v * 3] + t * (sx / m - ipos[v * 3]));
        tmp[v * 3 + 1] = float(ipos[v * 3 + 1] + t * (sy / m - ipos[v * 3 + 1]));
        tmp[v * 3 + 2] = float(ipos[v * 3 + 2] + t * (sz / m - ipos[v * 3 + 2]));
      });
      ipos.swap(tmp);
    }
  }
  if (opt.debug) opt.debug->smoothPos = ipos;
  if (opt.debug)
    for (const auto& hl : hulls) {
      opt.debug->hullCounts.push_back(uint32_t(hl.size()));
      for (const V3& p : hl)
        for (int k = 0; k < 3; ++k) opt.debug->hullPts.push_back(p[k]);
    }
  MeshGL coreGL;
  coreGL.numProp = 3;
  coreGL.vertProperties = ipos;
  coreGL.triVerts = iidx;
  Manifold core = Manifold(coreGL).Simplify(tol);
  // the layer's blocks, every core at once (native: no sections needed)
  std::vector<Manifold> blocks(hulls.size());
  tbb::parallel_for(size_t(0), hulls.size(), [&](size_t i) {
    std::vector<manifold::vec3> pts;
    for (const V3& p : hulls[i]) pts.push_back({p[0], p[1], p[2]});
    Manifold m = Manifold::Hull(pts);
    if (!m.IsEmpty() && m.Volume() >= 1e-10) blocks[i] = m;
  });
  std::vector<Manifold> all;
  all.reserve(blocks.size() + 1);
  for (auto& m : blocks)
    if (!m.IsEmpty()) all.push_back(std::move(m));
  const size_t nBlocks = all.size();
  all.push_back(core);
  Manifold solid = Manifold::BatchBoolean(all, manifold::OpType::Add);
  if (!cutBlocks.empty()) solid = solid - Manifold::BatchBoolean(cutBlocks, manifold::OpType::Add);
  if (info) {
    (*info)["skinFaces"] = faces.size();
    (*info)["open"] = open.size();
    (*info)["seated"] = seated.size();
    (*info)["blocks"] = nBlocks;
    (*info)["grid"] = {G.nx, G.ny, G.nz};
  }
  return solid;
}

}  // namespace anvil

// ---- as a query, for the page (and for checking it against wall.ts)
#include "protocol.h"
#include "queries.h"

namespace anvil {

QueryOut shellWallQuery(const Mesh& mesh, const nlohmann::json& params) {
  const size_t F = mesh.faceCount();
  std::vector<uint8_t> keep(F, 0);
  std::vector<int8_t> side(F, 0);
  const auto& K = params.at("keep");
  const auto& S = params.at("side");
  for (size_t f = 0; f < F; ++f) keep[f] = uint8_t(K[f].get<int>()), side[f] = int8_t(S[f].get<int>());
  ShellWallOptions opt;
  opt.wall = params.value("wall", 1.0);
  opt.h = params.value("h", opt.wall / 4);
  opt.layer = params.value("layer", 0.2);
  if (params.contains("thin") && params["thin"].is_object()) {
    opt.thinT = params["thin"].value("T", 0.0);
    const auto& A = params["thin"]["allowed"];
    opt.allowed.resize(F);
    for (size_t f = 0; f < F; ++f) opt.allowed[f] = uint8_t(A[f].get<int>());
  }
  std::vector<Manifold> blocks;
  for (const auto& b : params.value("blocks", nlohmann::json::array())) {
    MeshGL64 gl;
    gl.numProp = 3;
    for (const auto& x : b["p"]) gl.vertProperties.push_back(x.get<double>());
    for (const auto& x : b["i"]) gl.triVerts.push_back(x.get<uint64_t>());
    gl.Merge();
    Manifold m(gl);
    if (m.Status() == Manifold::Error::NoError && !m.IsEmpty()) blocks.push_back(m);
  }
  nlohmann::json info = nlohmann::json::object();
  ShellWallDebug dbg;
  const bool dump = params.value("debug", false);
  if (dump) opt.debug = &dbg;
  const Manifold solid = shellWall(mesh, keep, side, opt, blocks, &info);
  const MeshGL out = solid.GetMeshGL();
  std::vector<float> p(out.NumVert() * 3);
  for (size_t v = 0; v < out.NumVert(); ++v)
    for (int k = 0; k < 3; ++k) p[v * 3 + k] = out.vertProperties[v * out.numProp + k];
  std::vector<uint32_t> i(out.triVerts.begin(), out.triVerts.end());
  info["volume"] = solid.Volume();
  QueryOut r;
  r.value = info;
  r.buffers.push_back(bufferOf(p));
  r.buffers.push_back(bufferOf(i));
  if (dump) {
    r.buffers.push_back(bufferOf(dbg.field));
    r.buffers.push_back(bufferOf(dbg.isoPos));
    r.buffers.push_back(bufferOf(dbg.isoIdx));
    r.buffers.push_back(bufferOf(dbg.smoothPos));
    r.buffers.push_back(bufferOf(dbg.fieldBulk));
    r.buffers.push_back(bufferOf(dbg.fieldThin));
    r.buffers.push_back(bufferOf(dbg.hullCounts));
    r.buffers.push_back(bufferOf(dbg.hullPts));
  }
  return r;
}

}  // namespace anvil
