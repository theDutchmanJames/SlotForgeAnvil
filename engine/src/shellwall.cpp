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
#include <chrono>
#include <cmath>
#include <cstdio>
#include <limits>
#include <map>
#include <string>
#include <unordered_map>
#include <unordered_set>
#include <vector>

#include <manifold/manifold.h>
#include <tbb/enumerable_thread_specific.h>
#include <tbb/parallel_for.h>

#include "bvh.h"
#include "rays.h"
#include "shellgrid.h"
#include "skinrefine.h"
#include "stoplong.h"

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

using namespace shellgrid;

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
  const double wall = opt.wall, h = opt.h, layer = opt.layer, tol = opt.tol, seatStep = opt.seatStep;
  // laid on the original, the field reaches the skin itself
  const double eps = opt.wrapOutside ? 0.0 : opt.eps;
  const std::vector<float>& SP = mesh.pos;
  const std::vector<uint32_t>& SI = mesh.idx;
  const size_t SF = SI.size() / 3;
  const auto t0 = std::chrono::steady_clock::now();
  const auto say = [&](const char* what) { stopPoint(), std::fprintf(stderr, "[wall] %.1f s %s\n", std::chrono::duration<double>(std::chrono::steady_clock::now() - t0).count(), what); };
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

  say("layer start");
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
  parallelFor(size_t(0), faces.size(), [&](size_t gi) {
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

  say("layer prisms");
  // ---- 1. the bulk
  if (VP.empty() || faces.empty()) throw StepError("Nothing of this model was kept as its outside: there is no wall to build.");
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
        const uint32_t farV = other->a == v ? other->c : other->a;
        e.reflex[s] = dot(sub(VP[farV], VP[v]), e.m) > 1e-9;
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
  // (each thread's scratch, as big as the face list, made once per thread, not per chunk:
  // the stamps say which entries belong to the cell in hand)
  struct Scratch {
    std::vector<int> seenP, bestF, bestW;
    std::vector<double> bestD;
    std::vector<V3> bestP;
    int stamp = 0;
  };
  tbb::enumerable_thread_specific<Scratch> scratch([&] {
    Scratch s;
    s.seenP.assign(NP, 0), s.bestF.resize(NP), s.bestW.resize(NP), s.bestD.resize(NP), s.bestP.resize(NP);
    return s;
  });
  parallelFor(tbb::blocked_range<size_t>(0, N, 4096), [&](const tbb::blocked_range<size_t>& rg) {
    Scratch& sc = scratch.local();
    std::vector<int>& seenP = sc.seenP;
    std::vector<double>& bestD = sc.bestD;
    std::vector<int>&bestF = sc.bestF, &bestW = sc.bestW;
    std::vector<V3>& bestP = sc.bestP;
    std::vector<int> used;
    int& stamp = sc.stamp;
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
          double slab = std::min(d - eps, (opt.wallAt ? opt.wallAt(at) : wall) - d);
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

  say("bulk field");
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
    parallelFor(size_t(0), N, [&](size_t g) {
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
    parallelFor(size_t(0), N, [&](size_t g) {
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
        parallelFor(size_t(0), N, [&](size_t g) {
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
  say("thin parts and gaps");
  // nothing below the stock's lowest point
  for (size_t g = 0; g < N; ++g) {
    const double z = G.o[2] + (double(g / G.sxy) + 0.5) * h;
    const double v = (z - zGround) / h;
    if (v < field[g]) field[g] = float(std::max(-3.0, v));
  }
  say("ground");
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
    parallelFor(size_t(0), NV, [&](size_t v) {
      const auto r = nearT.closestPointToPoint({ipos[v * 3], ipos[v * 3 + 1], ipos[v * 3 + 2]}, 2 * deep);
      wgt[v] = !r ? 1.0f : float(std::max(0.0, std::min(1.0, (r->distance - deep) / deep)));
    });
    std::vector<int> deg(NV + 1, 0);
    std::unordered_set<uint64_t> ekeys;
    std::vector<uint32_t> pairs;
    for (size_t f = 0; f < iidx.size() / 3; ++f)
      for (int k = 0; k < 3; ++k) {
        if (f % 65536 == 0) stopPoint();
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
      parallelFor(size_t(0), NV, [&](size_t v) {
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
  say("iso and smoothing");
  MeshGL coreGL;
  coreGL.numProp = 3;
  coreGL.vertProperties = ipos;
  coreGL.triVerts = iidx;
  Manifold core = solidFrom(coreGL);
  if (tol > 0) core = simplified(core, tol);
  say("core simplified");
  size_t snappedN = 0, refinedN = 0, missedN = 0;
  if (opt.wrapOutside) {
    // the outside is the field's own surface: its corners within a cell of the skin go
    // onto it (none where a triangle would turn over), then edges whose middles lie off
    // the skin are split onto it, so creases and panel lines come back true
    const MeshGL sg = core.GetMeshGL();
    Mesh m;
    m.pos.resize(size_t(sg.NumVert()) * 3);
    for (size_t v = 0; v < size_t(sg.NumVert()); ++v)
      for (int k = 0; k < 3; ++k) m.pos[v * 3 + k] = sg.vertProperties[v * sg.numProp + k];
    m.idx.assign(sg.triVerts.begin(), sg.triVerts.end());
    const auto normalOf = [&](size_t f) {
      const float *a = &m.pos[size_t(m.idx[f * 3]) * 3], *b = &m.pos[size_t(m.idx[f * 3 + 1]) * 3], *c = &m.pos[size_t(m.idx[f * 3 + 2]) * 3];
      return cross({double(b[0]) - a[0], double(b[1]) - a[1], double(b[2]) - a[2]}, {double(c[0]) - a[0], double(c[1]) - a[1], double(c[2]) - a[2]});
    };
    std::vector<V3> n0(m.faceCount());
    for (size_t f = 0; f < n0.size(); ++f) n0[f] = normalOf(f);
    const std::vector<float> before = m.pos;
    std::vector<uint8_t> moved(m.vertexCount(), 0);
    parallelFor(size_t(0), m.vertexCount(), [&](size_t v) {
      const auto r = nearT.closestPointToPoint({m.pos[v * 3], m.pos[v * 3 + 1], m.pos[v * 3 + 2]}, h);
      if (!r || r->distance > h) return;
      for (int k = 0; k < 3; ++k) m.pos[v * 3 + k] = float(r->point[k]);
      moved[v] = 1;
    });
    for (int round = 0; round < 8; ++round) {
      size_t back = 0;
      for (size_t f = 0; f < n0.size(); ++f) {
        const V3 n = normalOf(f);
        const double l0 = norm(n0[f]), l1 = norm(n);
        if (dot(n, n0[f]) > 0 && l1 > l0 * 0.02) continue;
        for (int k = 0; k < 3; ++k) {
          const uint32_t v = m.idx[f * 3 + k];
          if (!moved[v]) continue;
          moved[v] = 0;
          for (int c = 0; c < 3; ++c) m.pos[size_t(v) * 3 + c] = before[size_t(v) * 3 + c];
          back++;
        }
      }
      if (!back) break;
    }
    unfoldSnapped(m, before, moved);
    for (uint8_t x : moved) snappedN += x;
    const auto per = refineOntoSkin(m, moved, [&](const std::array<double, 3>& p, double r) { return nearT.closestPointToPoint(p, r); }, h, opt.refineFine, opt.refineRounds);
    for (size_t x : per) refinedN += x;
    MeshGL og;
    og.numProp = 3;
    og.vertProperties = m.pos;
    og.triVerts = m.idx;
    core = solidFrom(og);
    // a skin face the field's surface misses (a trim or badge finer than a cell) gets
    // its exact wedge back; every other wedge goes
    {
      const MeshBVH onOut(m.pos, m.idx);
      std::vector<uint8_t> miss(faces.size(), 0);
      parallelFor(size_t(0), faces.size(), [&](size_t g) {
        const V3 &A = VP[faces[g].c[0]], &B = VP[faces[g].c[1]], &C = VP[faces[g].c[2]];
        const V3 pts[4] = {{(A[0] + B[0] + C[0]) / 3, (A[1] + B[1] + C[1]) / 3, (A[2] + B[2] + C[2]) / 3},
                           {(A[0] + B[0]) / 2, (A[1] + B[1]) / 2, (A[2] + B[2]) / 2},
                           {(B[0] + C[0]) / 2, (B[1] + C[1]) / 2, (B[2] + C[2]) / 2},
                           {(C[0] + A[0]) / 2, (C[1] + A[1]) / 2, (C[2] + A[2]) / 2}};
        for (const V3& p : pts) {
          const auto r = onOut.closestPointToPoint(p, opt.missTol);
          if (!r || r->distance > opt.missTol) {
            miss[g] = 1;
            return;
          }
        }
      });
      std::vector<std::vector<V3>> keepH;
      for (size_t g = 0; g < faces.size(); ++g)
        if (miss[g]) keepH.push_back(std::move(hulls[g])), ++missedN;
      hulls.swap(keepH);
    }
    std::fprintf(stderr, "[wall] snapped %zu, refined %zu, wedges back %zu\n", snappedN, refinedN, missedN);
    say("outside on the original");
  }
  // the layer's blocks, made and joined batch by batch on every core (all at once would
  // hold every block at the same time: tens of GB on a big model), then the batches
  // joined in a tree, and the core last
  // (taken along the car, so each batch and each join in the tree is of neighbours: the
  // same union, its pieces far smaller on the way)
  std::vector<uint32_t> byX(hulls.size());
  {
    std::vector<double> cx(hulls.size());
    for (size_t i = 0; i < hulls.size(); ++i) {
      double s = 0;
      for (const V3& p : hulls[i]) s += p[0];
      cx[i] = s / double(hulls[i].size());
      byX[i] = uint32_t(i);
    }
    std::stable_sort(byX.begin(), byX.end(), [&](uint32_t a, uint32_t b) { return cx[a] < cx[b]; });
  }
  const size_t BATCH = 400;
  const size_t nBatch = (hulls.size() + BATCH - 1) / BATCH;
  std::vector<Manifold> level(nBatch);
  size_t nBlocks = 0;
  {
    std::vector<size_t> made(nBatch, 0);
    parallelFor(size_t(0), nBatch, [&](size_t bi) {
      std::vector<Manifold> part;
      for (size_t ii = bi * BATCH; ii < std::min(hulls.size(), (bi + 1) * BATCH); ++ii) {
        const size_t i = byX[ii];
        std::vector<manifold::vec3> pts;
        for (const V3& p : hulls[i]) pts.push_back({p[0], p[1], p[2]});
        Manifold m = Manifold::Hull(pts);
        if (!m.IsEmpty() && m.Volume() >= 1e-10) part.push_back(std::move(m));
      }
      made[bi] = part.size();
      level[bi] = part.empty() ? Manifold() : Manifold::BatchBoolean(part, manifold::OpType::Add);
      level[bi].NumTri();  // worked out now, not left lazy
      stopPoint();
    });
    for (size_t m : made) nBlocks += m;
  }
  hulls.clear();
  hulls.shrink_to_fit();
  while (level.size() > 1) {
    const size_t nNext = (level.size() + 7) / 8;
    std::vector<Manifold> next(nNext);
    parallelFor(size_t(0), nNext, [&](size_t ni) {
      std::vector<Manifold> group;
      for (size_t i = ni * 8; i < std::min(level.size(), (ni + 1) * 8); ++i)
        if (!level[i].IsEmpty()) group.push_back(level[i]);
      next[ni] = group.empty() ? Manifold() : finished(Manifold::BatchBoolean(group, manifold::OpType::Add));
      next[ni].NumTri();
    });
    level.swap(next);
  }
  say("blocks joined");
  Manifold solid = finished(level.empty() || level[0].IsEmpty() ? core : level[0] + core);
  solid.NumTri();
  say("core joined");
  if (!cutBlocks.empty()) solid = finished(solid - Manifold::BatchBoolean(cutBlocks, manifold::OpType::Add));
  if (info) {
    (*info)["skinFaces"] = faces.size();
    (*info)["open"] = open.size();
    (*info)["seated"] = seated.size();
    (*info)["blocks"] = nBlocks;
    (*info)["grid"] = {G.nx, G.ny, G.nz};
    if (opt.wrapOutside) (*info)["snapped"] = snappedN, (*info)["refined"] = refinedN, (*info)["missed"] = missedN;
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
    gl = gl.Merge();  // (it hands back the joined mesh)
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
