// Reduce (Anvil 2.0): fewer triangles, the same look. Quadric edge collapse
// as in Anvil 1, now with:
// - a real limit: every collapse is checked against the original corners it
//   swallows, so none ends up further from the new surface than the limit;
//   the step reports the largest move it measured afterwards;
// - sharp edges kept: creases sharper than an angle are held like openings;
// - even triangles: collapses that would leave slivers are passed over;
// - masking tape: taped corners are never collapsed;
// - nothing goes through itself: where it would, the corners stay as they were;
// - a target as a share or a triangle count.
//
// params: target (share to keep, 0-1) or count (triangles to keep), tolerance
// (mm), sharp (default true), angle (degrees, default 35).
#include <algorithm>
#include <array>
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <unordered_map>
#include <unordered_set>

#include "bvh.h"
#include "intersect.h"
#include "mesh.h"
#include "steps.h"
#include "stopjob.h"
#include "stopjob.h"

namespace anvil {

namespace {

using V3 = std::array<double, 3>;
V3 sub(const V3& a, const V3& b) { return {a[0] - b[0], a[1] - b[1], a[2] - b[2]}; }
V3 cross(const V3& a, const V3& b) { return {a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]}; }
double dot(const V3& a, const V3& b) { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; }
double len(const V3& a) { return std::sqrt(dot(a, a)); }

// Squared distance from p to triangle abc (Ericson 5.1.5).
double triDist2(const V3& p, const V3& a, const V3& b, const V3& c) {
  const V3 ab = sub(b, a), ac = sub(c, a), ap = sub(p, a);
  const double d1 = dot(ab, ap), d2 = dot(ac, ap);
  V3 q;
  if (d1 <= 0 && d2 <= 0) q = a;
  else {
    const V3 bp = sub(p, b);
    const double d3 = dot(ab, bp), d4 = dot(ac, bp);
    if (d3 >= 0 && d4 <= d3) q = b;
    else {
      const double vc = d1 * d4 - d3 * d2;
      if (vc <= 0 && d1 >= 0 && d3 <= 0) {
        const double t = d1 / (d1 - d3);
        q = {a[0] + ab[0] * t, a[1] + ab[1] * t, a[2] + ab[2] * t};
      } else {
        const V3 cp = sub(p, c);
        const double d5 = dot(ab, cp), d6 = dot(ac, cp);
        if (d6 >= 0 && d5 <= d6) q = c;
        else {
          const double vb = d5 * d2 - d1 * d6;
          if (vb <= 0 && d2 >= 0 && d6 <= 0) {
            const double t = d2 / (d2 - d6);
            q = {a[0] + ac[0] * t, a[1] + ac[1] * t, a[2] + ac[2] * t};
          } else {
            const double va = d3 * d6 - d5 * d4;
            if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
              const double t = (d4 - d3) / ((d4 - d3) + (d5 - d6));
              q = {b[0] + (c[0] - b[0]) * t, b[1] + (c[1] - b[1]) * t, b[2] + (c[2] - b[2]) * t};
            } else {
              const double den = 1 / (va + vb + vc), v = vb * den, w = vc * den;
              q = {a[0] + ab[0] * v + ac[0] * w, a[1] + ab[1] * v + ac[1] * w, a[2] + ab[2] * v + ac[2] * w};
            }
          }
        }
      }
    }
  }
  const V3 d = sub(p, q);
  return dot(d, d);
}

// A triangle's shape: 1 for equilateral, 0 for a sliver.
double quality(const V3& a, const V3& b, const V3& c) {
  const double area2 = len(cross(sub(b, a), sub(c, a)));
  const double s = dot(sub(b, a), sub(b, a)) + dot(sub(c, b), sub(c, b)) + dot(sub(a, c), sub(a, c));
  return s > 0 ? 2 * std::sqrt(3.0) * area2 / s : 0;
}

struct EdgeItem {
  uint32_t a, b, sa, sb;
};
struct Heap {
  std::vector<std::pair<double, EdgeItem>> h;
  static bool less(const std::pair<double, EdgeItem>& x, const std::pair<double, EdgeItem>& y) { return x.first > y.first; }
  void push(double c, EdgeItem e) {
    h.push_back({c, e});
    std::push_heap(h.begin(), h.end(), less);
  }
  std::pair<double, EdgeItem> pop() {
    std::pop_heap(h.begin(), h.end(), less);
    auto t = h.back();
    h.pop_back();
    return t;
  }
};

}  // namespace

static StepOut reduceImpl(const Mesh& mesh, const nlohmann::json& params, const Tape& tape, const std::vector<uint8_t>* keep) {
  const auto num = [&](const char* k, double dflt) {
    if (!params.is_object() || !params.contains(k) || params[k].is_null()) return dflt;
    return params[k].is_number() ? params[k].get<double>() : NAN;
  };
  const uint32_t V = (uint32_t)mesh.vertexCount(), F = (uint32_t)mesh.faceCount();
  const double target = num("target", 0.5), count = num("count", 0), tolerance = num("tolerance", 0.05), angle = num("angle", 35);
  const bool sharp = !params.is_object() || !params.contains("sharp") || params["sharp"] != false;
  if (!(count > 0) && !(target > 0 && target <= 1)) throw StepError("Choose how many triangles to keep.");
  if (!(tolerance > 0)) throw StepError("Enter how far the shape may move.");
  if (!(angle > 0 && angle < 180)) throw StepError("This step's settings are damaged.");
  const uint32_t goal = std::max<uint32_t>(4, count > 0 ? (uint32_t)std::min<double>(count, F) : (uint32_t)std::floor(F * target));

  std::vector<V3> P(V);
  for (uint32_t v = 0; v < V; ++v) P[v] = {mesh.pos[v * 3], mesh.pos[v * 3 + 1], mesh.pos[v * 3 + 2]};
  std::vector<std::array<uint32_t, 3>> tri(F);
  for (uint32_t f = 0; f < F; ++f) tri[f] = {mesh.idx[f * 3], mesh.idx[f * 3 + 1], mesh.idx[f * 3 + 2]};
  std::vector<uint8_t> alive(F, 1);
  std::vector<std::vector<uint32_t>> vf(V);
  for (uint32_t f = 0; f < F; ++f)
    for (uint32_t v : tri[f]) vf[v].push_back(f);
  const auto faceN = [&](uint32_t f) { return cross(sub(P[tri[f][1]], P[tri[f][0]]), sub(P[tri[f][2]], P[tri[f][0]])); };

  // Quadrics: the planes of the triangles round each corner, plus steep planes
  // along open edges and creases that hold them where they are.
  std::vector<std::array<double, 10>> Q(V, std::array<double, 10>{});
  const auto addPlane = [&](uint32_t v, const V3& n, double d, double w) {
    auto& q = Q[v];
    q[0] += w * n[0] * n[0]; q[1] += w * n[0] * n[1]; q[2] += w * n[0] * n[2]; q[3] += w * n[0] * d;
    q[4] += w * n[1] * n[1]; q[5] += w * n[1] * n[2]; q[6] += w * n[1] * d;
    q[7] += w * n[2] * n[2]; q[8] += w * n[2] * d; q[9] += w * d * d;
  };
  for (uint32_t f = 0; f < F; ++f) {
    V3 n = faceN(f);
    const double l = len(n);
    if (!(l > 0)) continue;
    n = {n[0] / l, n[1] / l, n[2] / l};
    const double d = -dot(n, P[tri[f][0]]);
    for (uint32_t v : tri[f]) addPlane(v, n, d, 1);
  }
  std::unordered_map<uint64_t, std::vector<uint32_t>> edgeFaces;
  const auto ekey = [](uint32_t a, uint32_t b) { return a < b ? (uint64_t(a) << 32 | b) : (uint64_t(b) << 32 | a); };
  for (uint32_t f = 0; f < F; ++f)
    for (int k = 0; k < 3; ++k) edgeFaces[ekey(tri[f][k], tri[f][(k + 1) % 3])].push_back(f);
  std::vector<uint8_t> held(V);  // on an opening or a crease
  std::unordered_set<uint64_t> heldEdge;
  const double creaseCos = std::cos(angle * 3.141592653589793 / 180);
  int creases = 0;
  for (const auto& [key, fs] : edgeFaces) {
    const uint32_t a = (uint32_t)(key >> 32), b = (uint32_t)key;
    bool hold = fs.size() == 1;
    if (!hold && fs.size() == 2 && sharp) {
      const V3 n0 = faceN(fs[0]), n1 = faceN(fs[1]);
      const double l = len(n0) * len(n1);
      if (l > 0 && dot(n0, n1) / l < creaseCos) hold = true, creases++;
    }
    if (!hold) continue;
    held[a] = held[b] = 1;
    heldEdge.insert(key);
    for (uint32_t f : fs) {
      const V3 e = sub(P[b], P[a]);
      V3 n = faceN(f);
      V3 p = cross(e, n);
      const double l = len(p);
      if (!(l > 0)) continue;
      p = {p[0] / l, p[1] / l, p[2] / l};
      const double d = -dot(p, P[a]);
      addPlane(a, p, d, 1000);
      addPlane(b, p, d, 1000);
    }
  }
  const std::vector<uint8_t> held0 = held;
  // Masking tape: those corners never move.
  std::vector<uint8_t> locked(V);
  if (!tape.empty()) {
    const auto t = tapedCorners(mesh.pos, tape);
    for (uint32_t v = 0; v < V; ++v) locked[v] = t[v];
  }
  // A piece of a bigger mesh: its cut edges stay exactly where they are.
  if (params.is_object() && params.value("lockOpen", false))
    for (const auto& [key, fs] : edgeFaces)
      if (fs.size() == 1) locked[(uint32_t)(key >> 32)] = locked[(uint32_t)key] = 1;
  // Corners the caller holds (another step's own reasons).
  if (keep)
    for (uint32_t v = 0; v < V && v < keep->size(); ++v)
      if ((*keep)[v]) locked[v] = 1;

  // The original corners each corner stands for (to keep the real limit).
  std::vector<std::vector<V3>> swallowed(V);
  for (uint32_t v = 0; v < V; ++v) swallowed[v].push_back(P[v]);

  double qs[10];
  const auto plan = [&](uint32_t a, uint32_t b, V3& best) {
    for (int i = 0; i < 10; ++i) qs[i] = Q[a][i] + Q[b][i];
    const double q0 = qs[0], q1 = qs[1], q2 = qs[2], q3 = qs[3], q4 = qs[4], q5 = qs[5], q6 = qs[6], q7 = qs[7], q8 = qs[8];
    const double det = q0 * (q4 * q7 - q5 * q5) - q1 * (q1 * q7 - q5 * q2) + q2 * (q1 * q5 - q4 * q2);
    V3 cand[4];
    int nc = 0;
    if (std::fabs(det) > 1e-12) {
      const double x = -(q3 * (q4 * q7 - q5 * q5) - q1 * (q6 * q7 - q5 * q8) + q2 * (q6 * q5 - q4 * q8)) / det;
      const double y = -(q0 * (q6 * q7 - q8 * q5) - q3 * (q1 * q7 - q5 * q2) + q2 * (q1 * q8 - q6 * q2)) / det;
      const double z = -(q0 * (q4 * q8 - q5 * q6) - q1 * (q1 * q8 - q6 * q2) + q3 * (q1 * q5 - q4 * q2)) / det;
      if (std::isfinite(x + y + z)) cand[nc++] = {x, y, z};
    }
    cand[nc++] = P[a];
    cand[nc++] = P[b];
    cand[nc++] = {(P[a][0] + P[b][0]) / 2, (P[a][1] + P[b][1]) / 2, (P[a][2] + P[b][2]) / 2};
    double bestCost = INFINITY;
    for (int i = 0; i < nc; ++i) {
      const V3& p = cand[i];
      const double c = qs[0] * p[0] * p[0] + 2 * qs[1] * p[0] * p[1] + 2 * qs[2] * p[0] * p[2] + 2 * qs[3] * p[0] + qs[4] * p[1] * p[1] +
                       2 * qs[5] * p[1] * p[2] + 2 * qs[6] * p[1] + qs[7] * p[2] * p[2] + 2 * qs[8] * p[2] + qs[9];
      if (c < bestCost) best = p, bestCost = c;
    }
    return std::max(0.0, bestCost) + 1e-9 * len(sub(P[a], P[b]));
  };

  std::vector<uint32_t> stamp(V);
  Heap heap;
  V3 scratch;
  const auto pushEdge = [&](uint32_t a, uint32_t b) {
    if (locked[a] || locked[b]) return;
    heap.push(plan(a, b, scratch), {a, b, stamp[a], stamp[b]});
  };
  for (const auto& [key, fs] : edgeFaces) pushEdge((uint32_t)(key >> 32), (uint32_t)key);

  const auto ring = [&](uint32_t v) {
    std::vector<uint32_t> r;
    for (uint32_t f : vf[v])
      if (alive[f])
        for (uint32_t w : tri[f])
          if (w != v && std::find(r.begin(), r.end(), w) == r.end()) r.push_back(w);
    return r;
  };
  const double tol2 = tolerance * tolerance;
  // The original surface, to keep each merged point within the limit of it too.
  const MeshBVH original(mesh.pos, mesh.idx);
  uint32_t faces = F;
  // The triangles that have both corners.
  std::vector<uint32_t> shared;
  const auto share = [&](uint32_t a, uint32_t b) {
    shared.clear();
    for (uint32_t f : vf[a])
      if (alive[f] && (tri[f][0] == b || tri[f][1] == b || tri[f][2] == b)) shared.push_back(f);
    return !shared.empty();
  };
  // Whether b and a may become one corner at p. (shared: as share left it)
  const auto fits = [&](uint32_t a, uint32_t b, const V3& p) {
    const auto ra = ring(a), rb = ring(b);
    size_t common = 0;
    for (uint32_t v : ra) common += std::find(rb.begin(), rb.end(), v) != rb.end();
    if (common != shared.size()) return false;
    // Two corners on openings or creases merge only along such an edge (else an opening pinches).
    if (held[a] && held[b] && !heldEdge.count(ekey(a, b))) return false;
    // The fan after the collapse: no triangle may turn over, collapse or become a sliver.
    bool ok = true;
    std::vector<uint32_t> fan;
    for (uint32_t v : {a, b})
      for (uint32_t f : vf[v]) {
        if (!alive[f] || std::find(shared.begin(), shared.end(), f) != shared.end() || std::find(fan.begin(), fan.end(), f) != fan.end()) continue;
        fan.push_back(f);
      }
    for (uint32_t f : fan) {
      V3 c[3];
      for (int k = 0; k < 3; ++k) c[k] = (tri[f][k] == a || tri[f][k] == b) ? p : P[tri[f][k]];
      const V3 nb = faceN(f), na = cross(sub(c[1], c[0]), sub(c[2], c[0]));
      const double lb = len(nb), la = len(na);
      if (la < lb * 1e-3 || dot(nb, na) < 0.3 * lb * la) { ok = false; break; }
      const double qa = quality(c[0], c[1], c[2]), qb = quality(P[tri[f][0]], P[tri[f][1]], P[tri[f][2]]);
      if (qa < 0.1 && qa < qb) { ok = false; break; }
    }
    if (!ok) return false;
    // The merged point itself lies within the limit of the original surface.
    {
      const auto hit = original.closestPointToPoint(p, tolerance);
      if (!hit || hit->distance > tolerance) return false;
    }
    // The real limit: every original corner a and b stand for, and those of
    // the corners round them (whose triangles move too), stays within it.
    const auto corner = [&](uint32_t w) { return (w == a || w == b) ? p : P[w]; };
    const auto within = [&](const V3& q, const std::vector<uint32_t>& fs) {
      for (uint32_t f : fs)
        if (triDist2(q, corner(tri[f][0]), corner(tri[f][1]), corner(tri[f][2])) <= tol2) return true;
      return false;
    };
    for (const auto* list : {&swallowed[a], &swallowed[b]}) {
      for (const V3& q : *list)
        if (!within(q, fan)) { ok = false; break; }
      if (!ok) break;
    }
    if (!ok) return false;
    for (const auto& rr : {ra, rb}) {
      for (uint32_t w : rr) {
        if (w == a || w == b) continue;
        std::vector<uint32_t> around;
        for (uint32_t f : vf[w])
          if (alive[f] && std::find(shared.begin(), shared.end(), f) == shared.end()) around.push_back(f);
        for (const V3& q : swallowed[w])
          if (!within(q, around)) { ok = false; break; }
        if (!ok) break;
      }
      if (!ok) break;
    }
    if (!ok) return false;
    return true;
  };
  const auto merge = [&](uint32_t a, uint32_t b, const V3& p) {
    P[a] = p;
    for (uint32_t f : shared) alive[f] = 0, faces--;
    for (uint32_t f : vf[b]) {
      if (!alive[f]) continue;
      for (uint32_t& w : tri[f])
        if (w == b) w = a;
      vf[a].push_back(f);
    }
    vf[b].clear();
    vf[a].erase(std::remove_if(vf[a].begin(), vf[a].end(), [&](uint32_t f) { return !alive[f]; }), vf[a].end());
    held[a] = held[a] | held[b];
    swallowed[a].insert(swallowed[a].end(), swallowed[b].begin(), swallowed[b].end());
    swallowed[b].clear();
    swallowed[b].shrink_to_fit();
  };
  struct Step {
    uint32_t a, b;
    V3 p;
  };
  std::vector<Step> steps;  // what was done, to do it again without the parts that went wrong
  for (size_t turn = 0; faces > goal && !heap.h.empty(); ++turn) {
    if (turn % 1024 == 0) stopPoint();
    stopPoint();
    const auto [cost, e] = heap.pop();
    const uint32_t a = e.a, b = e.b;
    if (stamp[a] != e.sa || stamp[b] != e.sb) continue;
    if (cost > tol2 * 10) break;  // nothing left that could fit the limit (each collapse is checked anyway)
    if (!share(a, b)) continue;
    V3 p;
    plan(a, b, p);
    if (!fits(a, b, p)) continue;
    merge(a, b, p);
    steps.push_back({a, b, p});
    for (int i = 0; i < 10; ++i) Q[a][i] += Q[b][i];
    stamp[a]++, stamp[b]++;
    for (uint32_t v : ring(a)) pushEdge(a, v);
  }

  std::vector<uint32_t> which;  // of the triangles that came out: the one it was
  const auto result = [&] {
    Mesh out;
    std::vector<int32_t> map(V, -1);
    int32_t m = 0;
    which.clear();
    for (uint32_t f = 0; f < F; ++f)
      if (alive[f]) {
        which.push_back(f);
        for (uint32_t v : tri[f]) {
          if (map[v] < 0) map[v] = m++, out.pos.insert(out.pos.end(), {(float)P[v][0], (float)P[v][1], (float)P[v][2]});
          out.idx.push_back((uint32_t)map[v]);
        }
      }
    return out;
  };
  Mesh out = result();
  // Two surfaces that lie closer together than the limit, as the two sides of a line, can go through each other. There the
  // corners stay as they were: the same is done once more without those, and what is beside them is looked at again.
  // (not for the Hollow step's own blocks: those are looked at when they are together)
  if (!steps.empty() && !keep && !params.contains("lockOpen")) {
    const auto middle = [](const Mesh& of, size_t t) {
      V3 c{0, 0, 0};
      for (size_t k = 0; k < 9; ++k) c[k % 3] += double(of.pos[size_t(of.idx[t * 3 + k / 3]) * 3 + k % 3]) / 3;
      return c;
    };
    std::vector<V3> had;  // where the body itself went through itself
    bool asked = false;
    std::vector<uint8_t> stays(V, 0);
    for (int round = 0; round < 6; ++round) {
      stopPoint();
      const std::vector<uint8_t> hit = crossingTriangles(out.pos, out.idx);
      if (!std::count(hit.begin(), hit.end(), uint8_t(1))) break;
      if (!asked) {
        const std::vector<uint8_t> was = crossingTriangles(mesh.pos, mesh.idx);
        for (size_t t = 0; t < was.size(); ++t)
          if (was[t]) had.push_back(middle(mesh, t));
        asked = true;
      }
      std::vector<uint8_t> in(V, 0);
      bool any = false;
      for (size_t t = 0; t < hit.size(); ++t) {
        if (!hit[t]) continue;
        const V3 c = middle(out, t);
        if (std::any_of(had.begin(), had.end(), [&](const V3& q) { return len(sub(q, c)) < 0.3; })) continue;
        for (const uint32_t v : tri[which[t]]) {
          any = true, in[v] = 1;
          if (round > 2)  // (still: what is round them as well)
            for (const uint32_t w : ring(v)) in[w] = 1;
        }
      }
      if (!any) break;
      // All the corners that went into those stay.
      std::vector<uint32_t> into(V);
      for (uint32_t v = 0; v < V; ++v) into[v] = v;
      for (size_t i = steps.size(); i-- > 0;) into[steps[i].b] = into[steps[i].a];
      bool more = false;
      for (uint32_t v = 0; v < V; ++v)
        if (in[into[v]] && !stays[v]) stays[v] = 1, more = true;
      if (!more) break;
      for (uint32_t v = 0; v < V; ++v) P[v] = {mesh.pos[v * 3], mesh.pos[v * 3 + 1], mesh.pos[v * 3 + 2]}, vf[v].clear(), swallowed[v].assign(1, P[v]), held[v] = held0[v];
      for (uint32_t f = 0; f < F; ++f) {
        tri[f] = {mesh.idx[f * 3], mesh.idx[f * 3 + 1], mesh.idx[f * 3 + 2]}, alive[f] = 1;
        for (uint32_t v : tri[f]) vf[v].push_back(f);
      }
      faces = F;
      std::vector<uint8_t> other(stays);  // corners that are not as they were the time before
      std::vector<Step> now;
      for (const Step& s : steps) {
        bool same = !other[s.a] && !other[s.b];
        if (!stays[s.a] && !stays[s.b] && share(s.a, s.b)) {
          for (const uint32_t c : {s.a, s.b})
            if (same)
              for (const uint32_t w : ring(c)) same = same && !other[w];
          if (same || fits(s.a, s.b, s.p)) {
            merge(s.a, s.b, s.p), now.push_back(s);
            other[s.a] = other[s.a] | other[s.b];
            continue;
          }
        }
        other[s.a] = other[s.b] = 1;
      }
      steps = std::move(now), out = result();
      if (std::getenv("ANVIL_DEBUG")) std::fprintf(stderr, "[reduce] again, %zu corners stay, %u triangles\n", size_t(std::count(stays.begin(), stays.end(), uint8_t(1))), faces);
    }
  }
  // The largest move, measured: each original corner to the new surface.
  double most = 0, sum = 0;
  {
    const MeshBVH bvh(out.pos, out.idx);
    for (uint32_t v = 0; v < V; ++v) {
      if (v % 4096 == 0) stopPoint();
      const auto hit = bvh.closestPointToPoint({mesh.pos[v * 3], mesh.pos[v * 3 + 1], mesh.pos[v * 3 + 2]});
      if (!hit) continue;
      most = std::max(most, hit->distance);
      sum += hit->distance;
    }
  }
  const size_t after = out.idx.size() / 3;
  return {std::move(out), {{"before", F}, {"after", after}, {"moved", most}, {"typical", V ? sum / V : 0.0}, {"creases", creases}}};
}

StepOut applyReduceNew(const Mesh& mesh, const nlohmann::json& params, const Tape& tape) { return reduceImpl(mesh, params, tape, nullptr); }
StepOut applyReduceNewHolding(const Mesh& mesh, const nlohmann::json& params, const std::vector<uint8_t>& keep) { return reduceImpl(mesh, params, Tape{}, &keep); }

}  // namespace anvil
