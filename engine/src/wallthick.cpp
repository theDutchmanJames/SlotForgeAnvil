// Wall thickness at every corner (Thickness view, Paint thickness, the
// Hollow panels): inwards along the corner's facing to the far side of the
// wall. Anvil 1's way (src/geometry/shell.ts wallThickness), on every core:
// - the far side is the first surface facing the way the ray goes (where it
//   leaves the material); a surface facing back is a fold of the same side
//   and is looked through;
// - where inner walls meet in the middle of a solid part, the ray looks
//   through the meeting point;
// - on a sharp edge (a rim) straight in from each face round it too, and the
//   larger of their middle and the corner's own facing.
#include <algorithm>
#include <array>
#include <cmath>
#include <mutex>
#include <unordered_map>
#include <vector>

#include <manifold/manifold.h>
#include <openvdb/openvdb.h>
#include <openvdb/tools/LevelSetUtil.h>
#include <openvdb/tools/ParticlesToLevelSet.h>
#include <openvdb/tools/VolumeToMesh.h>
#include <tbb/parallel_for.h>

#include "mesh.h"
#include "protocol.h"
#include "queries.h"
#include "rays.h"
#include "steps.h"

namespace anvil {
Mesh finishedSolid(const manifold::Manifold& body, int& crumbs, const std::vector<manifold::Box>& regions, const Mesh* before);  // windowcut.cpp

namespace {
constexpr double kMeeting = 0.06;  // two inner walls closer than this have met in the middle of a solid part

double dot(const Vec3& a, const Vec3& b) { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; }

// How far it is through the wall from a point on it, and the face where the ray comes out (-1: none).
struct Through {
  const RayCaster& cast;
  const std::vector<Vec3>& fn;
  double eps;
  struct Out {
    double t;
    int face;
  };
  struct Seen {
    double t;
    bool leaves;  // the surface faces the way the ray goes
    int face;
  };
  bool look(const Vec3& q, const Vec3& d, Seen& s) const {
    const RayCaster::Hit h = cast.firstHit(q, d);
    if (h.face < 0 || !std::isfinite(h.t)) return false;
    s = {h.t, dot(fn[h.face], d) > 0, h.face};
    return true;
  }
  Out operator()(const Vec3& p, const Vec3& d) const {
    Vec3 q{p[0] + d[0] * eps, p[1] + d[1] * eps, p[2] + d[2] * eps};
    double total = eps;
    int last = -1;
    const auto step = [&](double t) {
      total += t + eps;
      for (int c = 0; c < 3; ++c) q[c] += d[c] * (t + eps);
    };
    for (int i = 0; i < 8; ++i) {
      Seen hit;
      if (!look(q, d, hit)) return i ? Out{total, last} : Out{INFINITY, -1};
      step(hit.t);
      last = hit.face;
      if (!hit.leaves) continue;
      Seen behind;
      if (!look(q, d, behind)) return {total, last};
      if (behind.t > kMeeting && !behind.leaves) return {total, last};
      if (behind.leaves && behind.t > 4) return {total, last};
      step(behind.t);
      if (behind.leaves) {
        last = behind.face;
        Seen next;
        if (!look(q, d, next) || !next.leaves || next.t > kMeeting) return {total, last};
      }
    }
    return {total, last};
  }
};

double epsOf(const std::vector<float>& P) {
  const Bounds bb = boundsOf(P);
  return std::sqrt(bb.size[0] * bb.size[0] + bb.size[1] * bb.size[1] + bb.size[2] * bb.size[2]) * 1e-5;
}
constexpr double kStep = 1e-4;

// The wall read by counting every surface on the way as one in or one out.
struct Layers {
  const RayCaster& cast;
  const std::vector<Vec3>& fn;
  using Out = Through::Out;
  // In along d from p: how far until the material ends, and the face there (-1: it never does).
  Out wall(const Vec3& p, const Vec3& d) const {
    double at = kStep, out = 0;
    int in = 1, last = -1;
    for (int i = 0; i < 64; ++i) {
      const RayCaster::Hit h = cast.firstHit({p[0] + d[0] * at, p[1] + d[1] * at, p[2] + d[2] * at}, d);
      const bool none = h.face < 0 || !std::isfinite(h.t);
      // (out of the material: unless the next layer starts right behind it, two inner walls that have met)
      if (in <= 0 && (none || at + h.t - out > kMeeting)) return Out{out, last};
      if (none) break;
      at += h.t;
      const double way = dot(fn[h.face], d);
      if (way > 0 && --in <= 0) out = at, last = h.face;
      if (way < 0) ++in;
      at += kStep;
    }
    return Out{INFINITY, -1};
  }
  // Whether the space just outside a face is inside other material.
  bool buried(const Vec3& p, const Vec3& n) const {
    double at = kStep;
    int in = 0;
    for (int i = 0; i < 64; ++i) {
      const RayCaster::Hit h = cast.firstHit({p[0] + n[0] * at, p[1] + n[1] * at, p[2] + n[2] * at}, n);
      if (h.face < 0 || !std::isfinite(h.t)) break;
      const double way = dot(fn[h.face], n);
      in += way > 0 ? 1 : way < 0 ? -1 : 0;
      at += h.t + kStep;
    }
    return in > 0;
  }
  // A side of a wall thinner than limit: how thick (0: it is not one).
  double thin(const Vec3& p, const Vec3& n, double limit, Out* where = nullptr) const {
    const Out o = wall(p, {-n[0], -n[1], -n[2]});
    if (where) *where = o;
    if (o.face < 0 || o.t >= limit || dot(fn[o.face], n) > -0.7) return 0;
    if (cast.firstHit({p[0] + n[0] * kStep, p[1] + n[1] * kStep, p[2] + n[2] * kStep}, n).t < kMeeting || buried(p, n)) return 0;
    return o.t;
  }
};
}  // namespace

QueryOut wallThicknessMap(const Mesh& mesh, const nlohmann::json&) {
  const std::vector<float>& P = mesh.pos;
  const std::vector<uint32_t>& T = mesh.idx;
  const size_t V = P.size() / 3, F = T.size() / 3;
  std::vector<Vec3> fn(F, Vec3{0, 0, 0});
  std::vector<double> normals(V * 3, 0);
  std::vector<uint32_t> start(V + 1, 0);
  for (size_t f = 0; f < F; ++f) {
    const float* a = &P[size_t(T[f * 3]) * 3];
    const float* b = &P[size_t(T[f * 3 + 1]) * 3];
    const float* c = &P[size_t(T[f * 3 + 2]) * 3];
    const double u[3] = {double(b[0]) - a[0], double(b[1]) - a[1], double(b[2]) - a[2]}, w[3] = {double(c[0]) - a[0], double(c[1]) - a[1], double(c[2]) - a[2]};
    const double n[3] = {u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]};
    const double l = std::sqrt(n[0] * n[0] + n[1] * n[1] + n[2] * n[2]);
    if (l > 0) {
      fn[f] = {n[0] / l, n[1] / l, n[2] / l};
      // Area-weighted (the cross product is twice the area times the unit normal).
      for (int k = 0; k < 3; ++k)
        for (int c2 = 0; c2 < 3; ++c2) normals[size_t(T[f * 3 + k]) * 3 + c2] += fn[f][c2] * l / 2;
    }
    for (int k = 0; k < 3; ++k) start[T[f * 3 + k] + 1]++;
  }
  for (size_t v = 0; v < V; ++v) start[v + 1] += start[v];
  std::vector<uint32_t> ring(F * 3), at(start.begin(), start.end() - 1);
  for (size_t f = 0; f < F; ++f)
    for (int k = 0; k < 3; ++k) ring[at[T[f * 3 + k]]++] = (uint32_t)f;
  const RayCaster cast(P, T);
  const Through wall{cast, fn, epsOf(P)};
  const auto through = [&](const Vec3& p, const Vec3& d) { return wall(p, d).t; };
  std::vector<float> out(V, INFINITY);
  tbb::parallel_for(size_t(0), V, [&](size_t v) {
    const double l = std::sqrt(normals[v * 3] * normals[v * 3] + normals[v * 3 + 1] * normals[v * 3 + 1] + normals[v * 3 + 2] * normals[v * 3 + 2]);
    if (!(l > 0)) return;
    const Vec3 d{-normals[v * 3] / l, -normals[v * 3 + 1] / l, -normals[v * 3 + 2] / l};
    const Vec3 p{P[v * 3], P[v * 3 + 1], P[v * 3 + 2]};
    bool sharp = false;
    for (uint32_t a = start[v]; a < start[v + 1] && !sharp; ++a)
      if (-dot(fn[ring[a]], d) < 0.7) sharp = true;
    std::vector<double> each;
    if (sharp) {
      std::vector<Vec3> seen;
      for (uint32_t a = start[v]; a < start[v + 1]; ++a) {
        const Vec3 m{-fn[ring[a]][0], -fn[ring[a]][1], -fn[ring[a]][2]};
        if (!(m[0] || m[1] || m[2])) continue;
        bool same = false;
        for (const Vec3& s2 : seen) same |= dot(s2, m) > 0.98;
        if (same) continue;
        seen.push_back(m);
        each.push_back(through(p, m));
      }
    }
    const double straight = through(p, d);
    if (!each.empty()) {
      std::sort(each.begin(), each.end());
      out[v] = (float)std::max(straight, each[(each.size() - 1) / 2]);
    } else out[v] = (float)straight;
  });
  QueryOut r;
  r.value = nlohmann::json::object();
  r.buffers.push_back(bufferOf(out));
  return r;
}

// The wall by its surface, and where it is thin (Final check, the status bar, Thinnest
// wall): the surface is sampled evenly, so a dense patch of small triangles counts for no
// more than its size. A sample reads straight in from its own face to where it has left the
// material: every surface on the way counts as one in or one out, so where skins cross or
// lie folded over each other it reads the whole wall there, not the sliver between them. A
// face buried in other material is not a side of the wall.
// Not a thin wall: the edge of a corner (the far face is turned well away) and a fold
// (another layer of the same skin lies right on top). Thin samples that lie together make
// a spot, with its place, size and thinnest wall. min: the thinnest the printer makes.
QueryOut wallSpots(const Mesh& mesh, const nlohmann::json& params) {
  const std::vector<float>& P = mesh.pos;
  const std::vector<uint32_t>& T = mesh.idx;
  const size_t F = T.size() / 3;
  const double least = std::max(0.0, params.value("min", 0.6)), smallest = params.value("area", 1.0);
  std::vector<Vec3> fn(F, Vec3{0, 0, 0});
  std::vector<double> area(F, 0);
  double whole = 0;
  for (size_t f = 0; f < F; ++f) {
    const FaceFrame fr = faceFrame(P, T, (uint32_t)f);
    if (!fr.hasNormal) continue;
    fn[f] = fr.normal, area[f] = fr.area, whole += fr.area;
  }
  const RayCaster cast(P, T);
  const double each = std::max(0.06, whole / 1.5e6);
  const Layers layers{cast, fn};
  std::vector<size_t> start(F + 1, 0);
  for (size_t f = 0; f < F; ++f) start[f + 1] = start[f] + (area[f] > 0 ? (size_t)std::ceil(area[f] / each) : 0);
  struct Sample {
    float at[3], wall = -1, area = 0;  // wall < 0: not a reading of the wall
  };
  std::vector<Sample> S(start[F]);
  tbb::parallel_for(size_t(0), F, [&](size_t f) {
    const size_t n = start[f + 1] - start[f];
    if (!n) return;
    const float *a = &P[size_t(T[f * 3]) * 3], *b = &P[size_t(T[f * 3 + 1]) * 3], *c = &P[size_t(T[f * 3 + 2]) * 3];
    const Vec3 d{-fn[f][0], -fn[f][1], -fn[f][2]};
    for (size_t i = 0; i < n; ++i) {
      // (one: its middle; more: spread evenly over the triangle)
      double u = 1.0 / 3, v = 1.0 / 3;
      if (n > 1) {
        u = std::fmod((i + 0.5) * 0.7548776662466927, 1.0), v = std::fmod((i + 0.5) * 0.5698402909980532, 1.0);
        if (u + v > 1) u = 1 - u, v = 1 - v;
      }
      Vec3 p;
      Sample& s = S[start[f] + i];
      for (int k = 0; k < 3; ++k) p[k] = a[k] + u * (double(b[k]) - a[k]) + v * (double(c[k]) - a[k]), s.at[k] = (float)p[k];
      s.area = (float)(area[f] / n);
      const Through::Out o = layers.wall(p, d);
      if (o.face < 0 || dot(fn[o.face], d) < 0.7) continue;
      if (o.t < least) {
        if (cast.firstHit({p[0] + fn[f][0] * kStep, p[1] + fn[f][1] * kStep, p[2] + fn[f][2] * kStep}, fn[f]).t < kMeeting) continue;
        if (layers.buried(p, fn[f])) continue;
      }
      s.wall = (float)o.t;
    }
  });
  // the wall by area: its middle, and what the thinnest 2% stays under
  std::vector<std::pair<float, float>> w;
  double sum = 0;
  for (const Sample& s : S)
    if (s.wall >= 0) w.push_back({s.wall, s.area}), sum += s.area;
  std::sort(w.begin(), w.end());
  const auto part = [&](double share) {
    double have = 0;
    for (const auto& [t, a] : w)
      if ((have += a) >= share * sum) return (double)t;
    return w.empty() ? 0.0 : (double)w.back().first;
  };
  // thin samples together: cells of 0.6 mm that touch
  constexpr double kCell = 0.6;
  std::unordered_map<uint64_t, uint32_t> cellOf;
  std::vector<std::array<int, 3>> cells;
  std::vector<std::vector<uint32_t>> in;
  const auto key = [](int x, int y, int z) { return (uint64_t(uint32_t(x + (1 << 20))) << 42) | (uint64_t(uint32_t(y + (1 << 20))) << 21) | uint64_t(uint32_t(z + (1 << 20))); };
  for (size_t i = 0; i < S.size(); ++i) {
    if (S[i].wall < 0 || S[i].wall >= least) continue;
    const std::array<int, 3> c{(int)std::floor(S[i].at[0] / kCell), (int)std::floor(S[i].at[1] / kCell), (int)std::floor(S[i].at[2] / kCell)};
    const auto [it, fresh] = cellOf.try_emplace(key(c[0], c[1], c[2]), (uint32_t)cells.size());
    if (fresh) cells.push_back(c), in.emplace_back();
    in[it->second].push_back((uint32_t)i);
  }
  std::vector<uint8_t> done(cells.size(), 0);
  struct Spot {
    double area, thin;
    Vec3 at, lo, hi;
  };
  std::vector<Spot> spots;
  for (size_t c0 = 0; c0 < cells.size(); ++c0) {
    if (done[c0]) continue;
    std::vector<uint32_t> todo{(uint32_t)c0}, own;
    done[c0] = 1;
    while (!todo.empty()) {
      const uint32_t c = todo.back();
      todo.pop_back();
      own.insert(own.end(), in[c].begin(), in[c].end());
      for (int x = -1; x <= 1; ++x)
        for (int y = -1; y <= 1; ++y)
          for (int z = -1; z <= 1; ++z) {
            const auto it = cellOf.find(key(cells[c][0] + x, cells[c][1] + y, cells[c][2] + z));
            if (it != cellOf.end() && !done[it->second]) done[it->second] = 1, todo.push_back(it->second);
          }
    }
    // (both skins of the wall read it: half the samples' area is the spot's)
    Spot s{0, 0, {}, {INFINITY, INFINITY, INFINITY}, {-INFINITY, -INFINITY, -INFINITY}};
    for (uint32_t i : own) {
      s.area += S[i].area / 2;
      for (int k = 0; k < 3; ++k) s.lo[k] = std::min(s.lo[k], (double)S[i].at[k]), s.hi[k] = std::max(s.hi[k], (double)S[i].at[k]);
    }
    if (s.area < smallest) continue;
    std::sort(own.begin(), own.end(), [&](uint32_t a, uint32_t b) { return S[a].wall < S[b].wall; });
    double have = 0;
    uint32_t pick = own[0];
    for (uint32_t i : own)
      if ((have += S[i].area / 2) >= 0.05 * s.area) {
        pick = i;
        break;
      }
    s.thin = S[pick].wall, s.at = {S[pick].at[0], S[pick].at[1], S[pick].at[2]};
    spots.push_back(s);
  }
  std::sort(spots.begin(), spots.end(), [&](const Spot& a, const Spot& b) { return a.area * (least - a.thin) > b.area * (least - b.thin); });
  double thinArea = 0;
  nlohmann::json list = nlohmann::json::array();
  for (const Spot& s : spots) {
    thinArea += s.area;
    if (list.size() < 60) list.push_back({{"area", s.area}, {"wall", s.thin}, {"at", s.at}, {"lo", s.lo}, {"hi", s.hi}});
  }
  QueryOut r;
  r.value = {{"median", part(0.5)}, {"thin", part(0.02)}, {"count", spots.size()}, {"area", thinArea}, {"spots", list}, {"min", least}};
  // the thinnest of the wall that is no thin spot: what `smallest` square mm of it stay under
  double have = 0;
  for (const auto& [wall, share] : w) {
    if (wall < least || (have += share / 2) < smallest) continue;
    for (const Sample& s : S)
      if (s.wall == wall) {
        r.value["lowest"] = {{"wall", wall}, {"at", {s.at[0], s.at[1], s.at[2]}}};
        break;
      }
    break;
  }
  return r;
}

namespace {

// The sealed hollows of a mesh: closed parts that enclose nothing but air (turned inside out).
struct Hollows {
  Parts parts;
  std::vector<double> vol;
  std::vector<std::array<double, 6>> box;
  explicit Hollows(const Mesh& m) : parts(partsOf(m.faceCount(), pairEdges(m.idx, m.vertexCount(), &m.pos).twins)), vol(parts.sizes.size(), 0), box(parts.sizes.size(), {INFINITY, INFINITY, INFINITY, -INFINITY, -INFINITY, -INFINITY}) {
    for (size_t f = 0; f < m.faceCount(); ++f) {
      const int p = parts.part[f];
      const float *a = &m.pos[size_t(m.idx[f * 3]) * 3], *b = &m.pos[size_t(m.idx[f * 3 + 1]) * 3], *c = &m.pos[size_t(m.idx[f * 3 + 2]) * 3];
      vol[p] += (a[0] * (double(b[1]) * c[2] - double(b[2]) * c[1]) - a[1] * (double(b[0]) * c[2] - double(b[2]) * c[0]) + a[2] * (double(b[0]) * c[1] - double(b[1]) * c[0])) / 6;
      for (const float* v : {a, b, c})
        for (int k = 0; k < 3; ++k) box[p][k] = std::min(box[p][k], double(v[k])), box[p][k + 3] = std::max(box[p][k + 3], double(v[k]));
    }
  }
};

// Takes out the sealed hollows that `before` did not have; how much that filled, in cubic mm.
double fillNewHollows(Mesh& m, const Mesh& before) {
  const Hollows now(m);
  if (now.vol.size() < 2) return 0;
  const Hollows old(before);
  double filled = 0;
  std::vector<uint8_t> fill(now.vol.size(), 0);
  for (size_t p = 0; p < now.vol.size(); ++p) {
    if (now.vol[p] >= 0) continue;
    bool had = false;
    for (size_t o = 0; o < old.vol.size() && !had; ++o) {
      if (old.vol[o] >= 0) continue;
      had = true;
      for (int k = 0; k < 3; ++k) had = had && now.box[p][k] >= old.box[o][k] - 0.01 && now.box[p][k + 3] <= old.box[o][k + 3] + 0.01;
    }
    if (!had) fill[p] = 1, filled -= now.vol[p];
  }
  if (!(filled > 0)) return 0;
  std::vector<uint32_t> keep;
  for (size_t f = 0; f < m.faceCount(); ++f)
    if (!fill[now.parts.part[f]]) keep.insert(keep.end(), {m.idx[f * 3], m.idx[f * 3 + 1], m.idx[f * 3 + 2]});
  m = compact(m.pos, keep).mesh;
  return filled;
}

}  // namespace

// Thicken (a step): where the wall is thinner than `min`, wall is added until it is `wall`
// thick, on the side nobody sees; the side you see stays exactly as it is. Which side that
// is: the one the open air above and round the car reaches most. A thin part seen from both
// sides (a mirror, a fin) has no hidden side, so it is left alone, and that is said.
StepOut applyThicken(const Mesh& mesh, const nlohmann::json& params, const Tape& tape) {
  using manifold::Manifold;
  const double least = params.value("min", 0.6), want = std::max(params.value("wall", 0.8), least);
  const std::vector<float>& P = mesh.pos;
  const std::vector<uint32_t>& T = mesh.idx;
  const size_t F = T.size() / 3;
  manifold::MeshGL64 gl;
  gl.numProp = 3;
  gl.vertProperties.assign(P.begin(), P.end());
  gl.triVerts.assign(T.begin(), T.end());
  gl = gl.Merge();
  const Manifold body(gl);
  if (body.Status() != Manifold::Error::NoError || body.IsEmpty()) throw StepError("This body is not closed yet: close its openings or hollow it first, then thicken it.");
  const auto held = tapeField(tape);  // (empty without tape)
  std::vector<Vec3> fn(F, Vec3{0, 0, 0});
  std::vector<Vec3> vn(P.size() / 3, Vec3{0, 0, 0});
  for (size_t f = 0; f < F; ++f) {
    const FaceFrame fr = faceFrame(P, T, (uint32_t)f);
    if (!fr.hasNormal) continue;
    fn[f] = fr.normal;
    for (int k = 0; k < 3; ++k)
      for (int c = 0; c < 3; ++c) vn[T[f * 3 + k]][c] += fr.normal[c] * fr.area;
  }
  for (Vec3& n : vn) {
    const double l = std::sqrt(dot(n, n));
    if (l > 0) n = {n[0] / l, n[1] / l, n[2] / l};
  }
  const RayCaster cast(P, T);
  const Layers layers{cast, fn};
  // the open air a spot sees: directions round the car and above it
  std::vector<Vec3> sky;
  for (int i = 0; i < 48; ++i) {
    const double z = -0.15 + 1.15 * (i + 0.5) / 48, r = std::sqrt(1 - z * z), a = i * 2.399963229728653;
    sky.push_back({r * std::cos(a), r * std::sin(a), z});
  }
  const auto open = [&](const Vec3& p, const Vec3& n) {
    int seen = 0;
    for (const Vec3& d : sky)
      if (dot(d, n) > 0.1 && !cast.anyHit({p[0] + n[0] * 1e-3, p[1] + n[1] * 1e-3, p[2] + n[2] * 1e-3}, d)) ++seen;
    return (float)seen / sky.size();
  };
  // The thin pieces: every face, cut up until it is at most 0.4 mm across.
  struct Piece {
    Vec3 p[3], n[3], mid, normal;
    double thin, room, area;  // how thick it is; how far in new wall may go; its size
    float mine, other;
  };
  std::vector<std::vector<Piece>> found(F);
  tbb::parallel_for(size_t(0), F, [&](size_t f) {
    if (!(fn[f][0] || fn[f][1] || fn[f][2])) return;
    struct Tri {
      Vec3 p[3], n[3];
    };
    Tri t0;
    for (int k = 0; k < 3; ++k) {
      const uint32_t v = T[f * 3 + k];
      t0.p[k] = {P[v * 3], P[v * 3 + 1], P[v * 3 + 2]};
      t0.n[k] = dot(vn[v], fn[f]) > 0.6 ? vn[v] : fn[f];
    }
    std::vector<Tri> todo{t0};
    while (!todo.empty()) {
      const Tri t = todo.back();
      todo.pop_back();
      int longest = 0;
      double most = 0;
      for (int k = 0; k < 3; ++k) {
        const Vec3 &a = t.p[k], &b = t.p[(k + 1) % 3];
        const double l = (a[0] - b[0]) * (a[0] - b[0]) + (a[1] - b[1]) * (a[1] - b[1]) + (a[2] - b[2]) * (a[2] - b[2]);
        if (l > most) most = l, longest = k;
      }
      if (most > 0.16) {
        const int a = longest, b = (longest + 1) % 3;
        Vec3 m, n;
        for (int c = 0; c < 3; ++c) m[c] = (t.p[a][c] + t.p[b][c]) / 2, n[c] = t.n[a][c] + t.n[b][c];
        const double l = std::sqrt(dot(n, n));
        for (int c = 0; c < 3; ++c) n[c] /= l;
        Tri one = t, two = t;
        one.p[b] = m, one.n[b] = n, two.p[a] = m, two.n[a] = n;
        todo.push_back(one), todo.push_back(two);
        continue;
      }
      Piece q;
      for (int k = 0; k < 3; ++k) q.p[k] = t.p[k], q.n[k] = t.n[k];
      for (int c = 0; c < 3; ++c) q.mid[c] = (t.p[0][c] + t.p[1][c] + t.p[2][c]) / 3;
      q.normal = fn[f];
      if (held && held(q.mid.data()) < 0) continue;
      Layers::Out back;
      q.thin = layers.thin(q.mid, fn[f], least, &back);
      if (!(q.thin > 0)) continue;
      const Vec3 in{-fn[f][0], -fn[f][1], -fn[f][2]};
      const Vec3 end{q.mid[0] + in[0] * back.t, q.mid[1] + in[1] * back.t, q.mid[2] + in[2] * back.t};
      // How far in new wall may go: as thick as wanted, but never out at the far side of a
      // layer behind it that can be seen from there.
      q.room = want + 0.05;
      {
        double at = back.t;
        for (int layer = 0; layer < 4 && at < q.room; ++layer) {
          const auto on = [&](double t) { return Vec3{q.mid[0] + in[0] * t, q.mid[1] + in[1] * t, q.mid[2] + in[2] * t}; };
          const double gap = cast.firstHit(on(at + kStep), in).t;
          if (!std::isfinite(gap) || at + gap > q.room) break;
          const Layers::Out o = layers.wall(on(at + gap + 2 * kStep), in);
          if (o.face < 0) break;
          at += gap + o.t;
          if (at < q.room && open(on(at), fn[o.face]) > 0.1) q.room = at - 0.03;
        }
      }
      // (hardly any room: two layers that all but touch, or a fold in the skin, not a wall)
      if (q.room < 0.25) continue;
      {
        const Vec3 u{q.p[1][0] - q.p[0][0], q.p[1][1] - q.p[0][1], q.p[1][2] - q.p[0][2]}, w{q.p[2][0] - q.p[0][0], q.p[2][1] - q.p[0][1], q.p[2][2] - q.p[0][2]};
        const Vec3 x{u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]};
        q.area = std::sqrt(dot(x, x)) / 2;
      }
      q.mine = open(q.mid, fn[f]), q.other = open(end, fn[back.face]);
      found[f].push_back(q);
    }
  });
  // Which side is seen, together with the pieces round it that face the same way.
  std::vector<Piece> all;
  for (auto& l : found) all.insert(all.end(), l.begin(), l.end());
  struct Sum {
    double mine = 0, other = 0, area = 0;
  };
  std::unordered_map<uint64_t, Sum> round;
  const auto cell = [](const Piece& q) {
    int axis = 0;
    for (int c = 1; c < 3; ++c)
      if (std::fabs(q.normal[c]) > std::fabs(q.normal[axis])) axis = c;
    const auto g = [](double x) { return uint64_t(int(std::floor(x / 2)) + (1 << 19)); };
    return (g(q.mid[0]) << 43) | (g(q.mid[1]) << 23) | (g(q.mid[2]) << 3) | uint64_t(axis * 2 + (q.normal[axis] > 0));
  };
  for (const Piece& q : all) {
    Sum& s = round[cell(q)];
    s.mine += q.mine, s.other += q.other, s.area += q.area;
  }
  // The new wall: round blobs as thick as the wall must be, each just under the seen side,
  // close enough together to run into one another, so nothing comes out thinner than a blob.
  double both = 0, grown = 0;
  std::vector<uint32_t> use;
  std::unordered_map<uint64_t, uint8_t> taken;
  for (size_t i = 0; i < all.size(); ++i) {
    const Piece& q = all[i];
    const Sum& s = round[cell(q)];
    if (s.area < 0.1) continue;     // a speck
    if (s.mine <= s.other) continue;  // the hidden side: its other side does the work
    if (s.other > 0.5 * s.mine) {
      both += q.area;
      continue;
    }
    grown += q.area;
    const auto g = [](double x) { return uint64_t(int(std::floor(x / 0.2)) + (1 << 20)); };
    if (taken.emplace((g(q.mid[0]) << 42) | (g(q.mid[1]) << 21) | g(q.mid[2]), 1).second) use.push_back((uint32_t)i);
  }
  struct Blob {
    Vec3 at;
    double r = 0;
  };
  std::vector<Blob> blobs(use.size());
  // Past the car's outline, looked at from above, from the side or from an end.
  const auto beyond = [&](const Vec3& p) {
    for (int c = 0; c < 3; ++c) {
      Vec3 d{0, 0, 0}, e{0, 0, 0};
      d[c] = 1, e[c] = -1;
      if (!cast.anyHit(p, d) && !cast.anyHit(p, e)) return true;
    }
    return false;
  };
  tbb::parallel_for(size_t(0), use.size(), [&](size_t i) {
    const Piece& q = all[use[i]];
    const Vec3 n = q.normal;
    Vec3 a = std::fabs(n[2]) < 0.9 ? Vec3{-n[1], n[0], 0} : Vec3{0, -n[2], n[1]};
    const double l = std::sqrt(dot(a, a));
    a = {a[0] / l, a[1] / l, a[2] / l};
    const Vec3 b{n[1] * a[2] - n[2] * a[1], n[2] * a[0] - n[0] * a[2], n[0] * a[1] - n[1] * a[0]};
    double rad = q.room / 2;
    for (int smaller = 0; smaller < 3; ++smaller, rad *= 0.75) {
      const double sink = rad + std::min(0.02, 0.4 * q.thin);
      Vec3 c{q.mid[0] - n[0] * sink, q.mid[1] - n[1] * sink, q.mid[2] - n[2] * sink};
      for (int tries = 0; tries < 6; ++tries) {
        // Is it covered all round, looked at from the seen side? Else away from where it is not.
        double off[2] = {0, 0};
        int bare = 0;
        for (int k = 0; k < 24; ++k) {
          // (round its middle, above it, and below it)
          const double w = k * 3.141592653589793 / 4 + (k / 8) * 0.39, up = k < 8 ? 0 : k < 16 ? 0.7 : -0.7, side = k < 8 ? 1 : 0.714, x = std::cos(w), y = std::sin(w);
          Vec3 p;
          for (int d = 0; d < 3; ++d) p[d] = c[d] + rad * (side * (x * a[d] + y * b[d]) + up * n[d]);
          // (from the hollow behind, the wall's hidden side is met first: on through it)
          bool covered = false;
          double at = 0;
          for (int k2 = 0; k2 < 6 && !covered; ++k2) {
            const RayCaster::Hit h = cast.firstHit({p[0] + n[0] * at, p[1] + n[1] * at, p[2] + n[2] * at}, n);
            if (h.face < 0 || (at += h.t + kStep) > 1.5 * want) break;
            covered = dot(fn[h.face], n) > 0;
          }
          if (covered && !beyond(p)) continue;
          ++bare, off[0] -= x, off[1] -= y;
        }
        if (!bare) {
          blobs[i] = {c, rad};
          return;
        }
        const double o = std::hypot(off[0], off[1]);
        if (o < 0.1) break;
        for (int d = 0; d < 3; ++d) c[d] += rad * 0.25 * (off[0] * a[d] + off[1] * b[d]) / o;
      }
    }
  });
  const size_t tried = blobs.size();
  blobs.erase(std::remove_if(blobs.begin(), blobs.end(), [](const Blob& x) { return !(x.r > 0); }), blobs.end());
  if (blobs.empty()) return {mesh, {{"grown", 0}, {"both", both}, {"warnings", nlohmann::json::array()}}};
  Manifold extra;
  {
    static std::once_flag once;
    std::call_once(once, [] { openvdb::initialize(); });
    struct List {
      using PosType = openvdb::Vec3R;
      const std::vector<Blob>& l;
      size_t size() const { return l.size(); }
      void getPos(size_t i, openvdb::Vec3R& p) const { p = {l[i].at[0], l[i].at[1], l[i].at[2]}; }
      void getPosRad(size_t i, openvdb::Vec3R& p, openvdb::Real& r) const { getPos(i, p), r = l[i].r; }
    } list{blobs};
    const double h = 0.07;
    const auto grid = openvdb::createLevelSet<openvdb::FloatGrid>(h, 3.0);
    openvdb::tools::ParticlesToLevelSet<openvdb::FloatGrid> raster(*grid);
    raster.setRmin(1.5);
    raster.rasterizeSpheres(list);
    raster.finalize();
    std::vector<openvdb::Vec3s> pts;
    std::vector<openvdb::Vec3I> tri;
    std::vector<openvdb::Vec4I> quad;
    openvdb::tools::volumeToMesh(*grid, pts, tri, quad, 0.0, 0.3);
    manifold::MeshGL64 g;
    g.numProp = 3;
    for (const auto& p : pts) g.vertProperties.insert(g.vertProperties.end(), {p[0], p[1], p[2]});
    for (const auto& t : tri) g.triVerts.insert(g.triVerts.end(), {t[0], t[2], t[1]});
    for (const auto& t : quad) g.triVerts.insert(g.triVerts.end(), {t[0], t[2], t[1], t[0], t[3], t[2]});
    extra = Manifold(g);
    if (extra.Status() == Manifold::Error::NoError && extra.Volume() < 0) {
      for (size_t t = 0; t < g.triVerts.size(); t += 3) std::swap(g.triVerts[t + 1], g.triVerts[t + 2]);
      extra = Manifold(g);
    }
    if (extra.Status() != Manifold::Error::NoError || extra.IsEmpty()) throw StepError("The thin places could not be thickened.");
  }
  const std::vector<manifold::Box> regions{extra.BoundingBox()};
  Manifold out = body + extra;
  if (out.Status() != Manifold::Error::NoError || out.IsEmpty()) throw StepError("The thin places could not be thickened.");
  // What does not touch the body goes.
  {
    const std::vector<Manifold> was = body.Decompose(), now = out.Decompose();
    std::vector<Manifold> keep;
    for (const Manifold& piece : now) {
      if (piece.Volume() <= 0) continue;
      bool own = false;
      const manifold::Box b = piece.BoundingBox();
      for (const Manifold& w : was) own = own || (w.Volume() > 0 && b.Contains(w.BoundingBox()));
      if (own) keep.push_back(piece);
    }
    if (keep.size() < now.size() && !keep.empty()) out = Manifold::BatchBoolean(keep, manifold::OpType::Add);
  }
  int crumbs = 0;
  Mesh m = finishedSolid(out, crumbs, regions, &mesh);
  // A hollow the new wall shut in is filled; one the model already had stays.
  const double filled = fillNewHollows(m, mesh);
  return {std::move(m), {{"grown", grown}, {"both", both}, {"pieces", blobs.size()}, {"tried", tried}, {"added", out.Volume() - body.Volume() + filled}, {"filled", filled}, {"warnings", nlohmann::json::array()}}};
}

}  // namespace anvil
