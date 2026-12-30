// Shell › Hammer in the engine (Anvil 2.0), from src/geometry/hammer.ts.
//
// Each blow pushes the panel in or out along its facing, strongest under the
// middle of the head and fading to nothing at its edge; planish smooths,
// flatten files to the panel's own crown (or a flat plane), ridge and groove
// pinch the panel into a crease, move carries the panel under the head. A
// dolly holds what it covers. Where blows land, long edges are split first and
// slivers flipped, so a stretched panel bends smoothly.
//
// The same blows give the same panel as the page: the steps, their order and
// their numbers are kept. What is new is the speed: the distance along the
// surface is found with a proper queue, and the whole stroke runs natively,
// so a long Hammer step no longer holds up the build.
#define _USE_MATH_DEFINES
#include <algorithm>
#include <array>
#include <cmath>
#include <queue>
#include <string>
#include <unordered_map>
#include <unordered_set>
#include <vector>

#include <tbb/parallel_for.h>

#include "mesh.h"
#include "steps.h"
#include "tapetouch.h"

namespace anvil {
namespace {

using D3 = std::array<double, 3>;
enum class Kind { In, Out, Planish, Flatten, Ridge, Groove, Move };
struct Blow {
  D3 at;
  double radius, depth;
  Kind kind;
  D3 move{0, 0, 0};
  bool mirror = false, curve = true;
};
struct Dolly {
  D3 at;
  double radius;
};

bool within(const double* p, const D3& q, double r) {
  const double dx = p[0] - q[0], dy = p[1] - q[1], dz = p[2] - q[2];
  return dx * dx + dy * dy + dz * dz < r * r;
}
D3 cross3(const D3& a, const D3& b) { return {a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]}; }
D3 sub(const D3& a, const D3& b) { return {a[0] - b[0], a[1] - b[1], a[2] - b[2]}; }
double dot(const D3& a, const D3& b) { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; }
double norm(const D3& a) { return std::sqrt(dot(a, a)); }

// A 6 × 6 linear system by elimination with pivoting; false when singular.
bool solve6(std::array<std::array<double, 7>, 6>& M, std::array<double, 6>& out) {
  for (int c = 0; c < 6; ++c) {
    int p = c;
    for (int r = c + 1; r < 6; ++r)
      if (std::fabs(M[r][c]) > std::fabs(M[p][c])) p = r;
    if (std::fabs(M[p][c]) < 1e-12) return false;
    std::swap(M[c], M[p]);
    for (int r = 0; r < 6; ++r) {
      if (r == c) continue;
      const double f = M[r][c] / M[c][c];
      for (int k = c; k < 7; ++k) M[r][k] -= f * M[c][k];
    }
  }
  for (int i = 0; i < 6; ++i) out[i] = M[i][6] / M[i][i];
  return true;
}

uint64_t ekey(uint32_t a, uint32_t b) { return a < b ? (uint64_t(a) << 32) | b : (uint64_t(b) << 32) | a; }

// Longest-edge bisection near the blows, until the panel there is fine enough to bend.
size_t refine(std::vector<double>& pos, std::vector<uint32_t>& tri, const std::vector<Blow>& blows) {
  size_t added = 0;
  double maxR = 0;
  for (const auto& b : blows) maxR = std::max(maxR, b.radius);
  const double reach = maxR * 1.3;
  auto len2 = [&](uint32_t a, uint32_t b) {
    const double x = pos[a * 3] - pos[b * 3], y = pos[a * 3 + 1] - pos[b * 3 + 1], z = pos[a * 3 + 2] - pos[b * 3 + 2];
    return x * x + y * y + z * z;
  };
  for (int pass = 0; pass < 12; ++pass) {
    const size_t F = tri.size() / 3;
    std::unordered_map<uint64_t, std::vector<uint32_t>> edges;
    edges.reserve(F * 2);
    for (size_t f = 0; f < F; ++f)
      for (int k = 0; k < 3; ++k) edges[ekey(tri[f * 3 + k], tri[f * 3 + (k + 1) % 3])].push_back(uint32_t(f));
    std::vector<uint8_t> used(F, 0);
    size_t splits = 0;
    for (size_t f = 0; f < F; ++f) {
      if (used[f]) continue;
      const uint32_t t3[3] = {tri[f * 3], tri[f * 3 + 1], tri[f * 3 + 2]};
      int best = 0;
      double bl = -1;
      for (int k = 0; k < 3; ++k) {
        const double l = len2(t3[k], t3[(k + 1) % 3]);
        if (l > bl) best = k, bl = l;
      }
      const uint32_t a = t3[best], b = t3[(best + 1) % 3];
      const double len = std::sqrt(bl);
      const double M[3] = {(pos[a * 3] + pos[b * 3]) / 2, (pos[a * 3 + 1] + pos[b * 3 + 1]) / 2, (pos[a * 3 + 2] + pos[b * 3 + 2]) / 2};
      bool hit = false;
      for (const auto& bw : blows)
        if (len > bw.radius / 3 && within(M, bw.at, std::min(reach, bw.radius * 1.15 + len / 2))) { hit = true; break; }
      if (!hit) continue;
      const auto& faces = edges[ekey(a, b)];
      if (faces.size() > 2) continue;
      bool busy = false;
      for (uint32_t g : faces) busy = busy || used[g];
      if (busy) continue;
      const uint32_t m = uint32_t(pos.size() / 3);
      pos.insert(pos.end(), {M[0], M[1], M[2]});
      for (uint32_t g : faces) {
        used[g] = 1;
        const uint32_t s[3] = {tri[g * 3], tri[g * 3 + 1], tri[g * 3 + 2]};
        int i = 0;
        while (!((s[i] == a && s[(i + 1) % 3] == b) || (s[i] == b && s[(i + 1) % 3] == a))) ++i;
        const uint32_t x = s[i], y = s[(i + 1) % 3], z = s[(i + 2) % 3];
        tri[g * 3] = x, tri[g * 3 + 1] = m, tri[g * 3 + 2] = z;
        tri.insert(tri.end(), {m, y, z});
      }
      ++splits;
    }
    added += splits;
    if (!splits) break;
  }
  return added;
}

// Where blows land, flip the shared edge of two nearly flat neighbours when that
// gives better-shaped triangles: slivers fold over at the slightest push. (Not between corners that are
// held: turning an edge moves the surface a little, and under tape it stays exactly. Nor along `rim`, the
// line beside the tape where the blows are whole again.)
size_t tidy(std::vector<double>& pos, std::vector<uint32_t>& tri, const std::vector<Blow>& blows, const std::vector<uint8_t>& held, const std::vector<uint8_t>& rim) {
  auto P = [&](uint32_t v) { return D3{pos[v * 3], pos[v * 3 + 1], pos[v * 3 + 2]}; };
  auto angle = [&](uint32_t o, uint32_t a, uint32_t b) {
    const D3 u = sub(P(a), P(o)), w = sub(P(b), P(o));
    const double l = norm(u) * norm(w);
    return l ? std::acos(std::clamp(dot(u, w) / l, -1.0, 1.0)) : M_PI;
  };
  double maxR = 0;
  for (const auto& b : blows) maxR = std::max(maxR, b.radius);
  const double reach = maxR * 1.3;
  size_t total = 0;
  for (int pass = 0; pass < 6; ++pass) {
    const size_t F = tri.size() / 3;
    std::vector<uint8_t> zone(F, 0);
    for (size_t f = 0; f < F; ++f) {
      double c[3];
      for (int k = 0; k < 3; ++k) c[k] = (pos[tri[f * 3] * 3 + k] + pos[tri[f * 3 + 1] * 3 + k] + pos[tri[f * 3 + 2] * 3 + k]) / 3;
      for (const auto& b : blows)
        if (within(c, b.at, std::min(reach, b.radius * 1.3))) { zone[f] = 1; break; }
    }
    // the zone's edges, in the order they are first met (the page's Map order)
    std::unordered_map<uint64_t, size_t> slot;
    std::vector<std::vector<std::pair<uint32_t, int>>> lists;
    for (size_t f = 0; f < F; ++f) {
      if (!zone[f]) continue;
      for (int k = 0; k < 3; ++k) {
        const uint64_t kk = ekey(tri[f * 3 + k], tri[f * 3 + (k + 1) % 3]);
        auto it = slot.find(kk);
        if (it == slot.end()) it = slot.emplace(kk, lists.size()).first, lists.emplace_back();
        lists[it->second].push_back({uint32_t(f), k});
      }
    }
    std::unordered_set<uint64_t> exists;
    exists.reserve(F * 2);
    for (size_t f = 0; f < F; ++f)
      for (int k = 0; k < 3; ++k) exists.insert(ekey(tri[f * 3 + k], tri[f * 3 + (k + 1) % 3]));
    std::vector<uint8_t> used(F, 0);
    size_t flips = 0;
    for (const auto& list : lists) {
      if (list.size() != 2) continue;
      const auto [f, kf] = list[0];
      const auto [g, kg] = list[1];
      if (used[f] || used[g]) continue;
      const auto stays = [&](uint32_t x) { return held[tri[x * 3]] && held[tri[x * 3 + 1]] && held[tri[x * 3 + 2]]; };
      if (stays(f) || stays(g)) continue;
      const uint32_t a = tri[f * 3 + kf], b = tri[f * 3 + (kf + 1) % 3], c = tri[f * 3 + (kf + 2) % 3];
      if (tri[g * 3 + kg] != b || tri[g * 3 + (kg + 1) % 3] != a || (rim[a] && rim[b])) continue;
      const uint32_t d = tri[g * 3 + (kg + 2) % 3];
      if (c == d || exists.count(ekey(c, d))) continue;
      const D3 n1 = cross3(sub(P(b), P(a)), sub(P(c), P(a))), n2 = cross3(sub(P(a), P(b)), sub(P(d), P(b)));
      const double l1 = norm(n1), l2 = norm(n2);
      const double ab = norm(sub(P(b), P(a)));
      const bool sliver = std::min(l1, l2) / std::max(ab, 1e-12) < ab * 0.04;
      const bool flat = !l1 || !l2 || sliver || dot(n1, n2) > 0.995 * l1 * l2;
      if (!flat) continue;
      if (angle(c, a, b) + angle(d, b, a) <= M_PI + 1e-6) continue;
      const D3 m1 = cross3(sub(P(a), P(c)), sub(P(d), P(c))), m2 = cross3(sub(P(b), P(d)), sub(P(c), P(d)));
      const D3& ref = l1 >= l2 ? n1 : n2;
      if (dot(m1, ref) <= 0 || dot(m2, ref) <= 0) continue;
      tri[f * 3] = c, tri[f * 3 + 1] = a, tri[f * 3 + 2] = d;
      tri[g * 3] = d, tri[g * 3 + 1] = b, tri[g * 3 + 2] = c;
      used[f] = used[g] = 1;
      exists.erase(ekey(a, b));
      exists.insert(ekey(c, d));
      ++flips;
    }
    total += flips;
    if (!flips) break;
  }
  return total;
}

D3 vec3Of(const nlohmann::json& j) {
  if (!j.is_array() || j.size() != 3) throw StepError("A hammer blow is damaged. Remove the step and hammer again.");
  D3 r;
  for (int k = 0; k < 3; ++k) {
    if (!j[k].is_number()) throw StepError("A hammer blow is damaged. Remove the step and hammer again.");
    r[k] = j[k].get<double>();
  }
  return r;
}

}  // namespace

StepOut applyHammerNative(const Mesh& mesh, const nlohmann::json& params, const Tape& tape) {
  std::vector<Blow> blows;
  std::vector<Dolly> dollies;
  if (params.contains("blows") && params["blows"].is_array())
    for (const auto& j : params["blows"]) {
      Blow b;
      static const std::unordered_map<std::string, Kind> kinds = {{"in", Kind::In}, {"out", Kind::Out}, {"planish", Kind::Planish}, {"flatten", Kind::Flatten}, {"ridge", Kind::Ridge}, {"groove", Kind::Groove}, {"move", Kind::Move}};
      const auto k = kinds.find(j.value("kind", std::string()));
      b.radius = j.value("radius", 0.0);
      if (k == kinds.end() || !(b.radius > 0) || !j.contains("at")) throw StepError("A hammer blow is damaged. Remove the step and hammer again.");
      b.kind = k->second;
      b.at = vec3Of(j["at"]);
      b.depth = j.contains("depth") && j["depth"].is_number() ? j["depth"].get<double>() : 0.0;
      if (b.kind == Kind::Move) {
        if (!j.contains("move")) throw StepError("A hammer blow is damaged. Remove the step and hammer again.");
        b.move = vec3Of(j["move"]);
      }
      b.mirror = j.value("mirror", false);
      b.curve = !(j.contains("curve") && j["curve"].is_boolean() && !j["curve"].get<bool>());
      blows.push_back(b);
    }
  if (params.contains("dollies") && params["dollies"].is_array())
    for (const auto& j : params["dollies"]) dollies.push_back({vec3Of(j.at("at")), j.value("radius", 0.0)});
  if (blows.empty()) return {mesh, {{"blows", 0}}};

  std::vector<double> pos(mesh.pos.begin(), mesh.pos.end());
  std::vector<uint32_t> tri = mesh.idx;
  const size_t added = refine(pos, tri, blows);
  const auto struck = [&](const double* p) {
    for (const auto& b : blows)
      if (within(p, b.at, b.radius * 1.3) || (b.mirror && within(p, {b.at[0], -b.at[1], b.at[2]}, b.radius * 1.3))) return true;
    return false;
  };
  // Beside masking tape the panel goes down in one even slope: a line of corners along the tape, where nothing
  // moves yet, and one a little further, where the blows are whole. (From the tape to whatever corner came
  // next, it was a row of teeth.) Half as wide as the step gets high, so a light blow is whole right beside it.
  double high = 0;
  if (!tape.empty())
    for (const auto& b : blows) {
      double sum = 0;  // of the blows that land on the same place
      for (const auto& o : blows) {
        const double g = std::min(1.0, norm(sub(o.at, b.at)) / o.radius), by = o.kind == Kind::Move ? norm(o.move) : o.kind == Kind::Planish || o.kind == Kind::Flatten ? 0 : std::fabs(o.depth);
        sum += by * (1 - g * g) * (1 - g * g);
      }
      high = std::max(high, sum);
    }
  const double slope = std::clamp(0.5 * high, 0.15, 1.5);
  Tape wide = tape;
  for (TapeSpot& s : wide) s.r += slope;
  tapeSplit(pos, tri, tape, struck);
  tapeSplit(pos, tri, wide, struck);
  const size_t V = pos.size() / 3;
  // Masking tape: nothing under it moves (the edges split for the blows included).
  const std::vector<uint8_t> held = tapeTouched(pos, tri, tape);
  std::vector<double> loose(V, 1.0);  // how much of a blow the tape lets through at each corner
  std::vector<uint8_t> rim(V, 0);
  if (!tape.empty())
    tbb::parallel_for(size_t(0), V, [&](size_t v) {
      double in = INFINITY, out = INFINITY;  // how far past the one line and the other
      for (const TapeSpot& s : tape) {
        const double d = std::hypot(pos[v * 3] - s.at[0], pos[v * 3 + 1] - s.at[1], pos[v * 3 + 2] - s.at[2]);
        in = std::min(in, d - tapeEdge(s.r)), out = std::min(out, d - tapeEdge(s.r + slope));
      }
      loose[v] = held[v] || in <= 0 ? 0.0 : out >= 0 ? 1.0 : in / (in - out);
      rim[v] = std::fabs(out) < 0.03;
    });
  const size_t flipped = tidy(pos, tri, blows, held, rim);

  // neighbours, each list in the order the page's Set has it
  std::vector<std::vector<uint32_t>> nb(V);
  {
    auto link = [&](uint32_t a, uint32_t b) {
      if (std::find(nb[a].begin(), nb[a].end(), b) == nb[a].end()) nb[a].push_back(b);
    };
    for (size_t f = 0; f < tri.size(); f += 3)
      for (int k = 0; k < 3; ++k) {
        const uint32_t a = tri[f + k], b = tri[f + (k + 1) % 3];
        link(a, b), link(b, a);
      }
  }
  auto P = [&](uint32_t v) { return D3{pos[v * 3], pos[v * 3 + 1], pos[v * 3 + 2]}; };

  // corners near any blow, through a coarse grid
  double maxR = 0;
  for (const auto& b : blows) maxR = std::max(maxR, b.radius);
  const double cell = maxR;
  auto cellKey = [&](long long x, long long y, long long z) { return uint64_t((x + 1048576) & 0x1FFFFF) << 42 | uint64_t((y + 1048576) & 0x1FFFFF) << 21 | uint64_t((z + 1048576) & 0x1FFFFF); };
  std::unordered_map<uint64_t, std::vector<uint32_t>> grid;
  for (uint32_t v = 0; v < V; ++v)
    grid[cellKey((long long)std::floor(pos[v * 3] / cell), (long long)std::floor(pos[v * 3 + 1] / cell), (long long)std::floor(pos[v * 3 + 2] / cell))].push_back(v);
  auto around = [&](const D3& c, double r) {
    std::vector<uint32_t> out;
    const long long span = (long long)std::ceil(r / cell);
    const long long gx = (long long)std::floor(c[0] / cell), gy = (long long)std::floor(c[1] / cell), gz = (long long)std::floor(c[2] / cell);
    for (long long i = -span; i <= span; ++i)
      for (long long j = -span; j <= span; ++j)
        for (long long k = -span; k <= span; ++k) {
          const auto it = grid.find(cellKey(gx + i, gy + j, gz + k));
          if (it == grid.end()) continue;
          for (uint32_t v : it->second)
            if (within(&pos[v * 3], c, r)) out.push_back(v);
        }
    return out;
  };
  auto freeOf = [&](uint32_t v) {
    if (held[v]) return 0.0;
    const D3 p = P(v);
    double f = loose[v];
    for (const auto& d : dollies) {
      const double dist = norm(sub(p, d.at));
      if (dist >= d.radius) continue;
      const double x = dist / d.radius;
      f = std::min(f, x * x * (3 - 2 * x));
    }
    return f;
  };
  // the facing at each corner (area-weighted), worked out once
  std::vector<double> normals(V * 3, 0.0);
  for (size_t f = 0; f < tri.size(); f += 3) {
    const D3 n = cross3(sub(P(tri[f + 1]), P(tri[f])), sub(P(tri[f + 2]), P(tri[f])));
    for (int k = 0; k < 3; ++k)
      for (int c = 0; c < 3; ++c) normals[tri[f + k] * 3 + c] += n[c];
  }
  auto facing = [&](const std::vector<uint32_t>& verts) {
    D3 n{0, 0, 0};
    for (uint32_t v : verts)
      for (int c = 0; c < 3; ++c) n[c] += normals[v * 3 + c];
    double l = norm(n);
    if (!l) l = 1;
    return D3{n[0] / l, n[1] / l, n[2] / l};
  };
  // distance along the surface from the head, out to its edge (round a thin panel's edge is far)
  auto alongSurface = [&](uint32_t start, double r) {
    std::vector<std::pair<uint32_t, double>> order;  // in the order the page's Map has them
    std::unordered_map<uint32_t, size_t> at;
    order.push_back({start, 0.0});
    at[start] = 0;
    using Item = std::pair<double, uint32_t>;
    std::priority_queue<Item, std::vector<Item>, std::greater<Item>> open;
    open.push({0.0, start});
    while (!open.empty()) {
      const auto [d, v] = open.top();
      open.pop();
      if (d > order[at[v]].second) continue;
      for (uint32_t w : nb[v]) {
        const double nd = d + norm(sub(P(v), P(w)));
        if (nd >= r) continue;
        const auto it = at.find(w);
        if (it != at.end() && nd >= order[it->second].second) continue;
        if (it == at.end()) at[w] = order.size(), order.push_back({w, nd});
        else order[it->second].second = nd;
        open.push({nd, w});
      }
    }
    return order;
  };

  for (size_t bi = 0; bi < blows.size(); ++bi) {
    const Blow& blow = blows[bi];
    const double r = blow.radius;
    if (blow.kind == Kind::Move) {
      std::vector<std::pair<D3, D3>> heads = {{blow.at, blow.move}};
      if (blow.mirror) heads.push_back({{blow.at[0], -blow.at[1], blow.at[2]}, {blow.move[0], -blow.move[1], blow.move[2]}});
      std::vector<uint32_t> seen;
      std::unordered_set<uint32_t> got;
      for (const auto& h : heads)
        for (uint32_t v : around(h.first, r))
          if (got.insert(v).second) seen.push_back(v);
      for (uint32_t v : seen) {
        const D3 p = P(v);
        double best = 0;
        D3 by = blow.move;
        for (const auto& [c, m] : heads) {
          const double g = norm(sub(p, c)) / r;
          if (g >= 1) continue;
          const double w = (1 - g * g) * (1 - g * g);
          if (w > best) best = w, by = m;
        }
        const double w = best * freeOf(v);
        for (int k = 0; k < 3; ++k) pos[v * 3 + k] += by[k] * w;
      }
      continue;
    }
    const std::vector<uint32_t> candidates = around(blow.at, r);
    if (candidates.empty()) continue;
    uint32_t start = candidates[0];
    double sd = INFINITY;
    for (uint32_t v : candidates) {
      const double d = norm(sub(P(v), blow.at));
      if (d < sd) start = v, sd = d;
    }
    const auto dist = alongSurface(start, r);
    std::vector<uint32_t> verts;
    std::unordered_map<uint32_t, double> dOf;
    for (const auto& [v, d] : dist) verts.push_back(v), dOf[v] = d;
    auto weight = [&](uint32_t v) {
      const double g = dOf[v] / r;
      return (1 - g * g) * (1 - g * g) * freeOf(v);
    };
    if (blow.kind == Kind::Planish) {
      for (int it = 0; it < 3; ++it) {
        std::vector<D3> next(verts.size());
        for (size_t i = 0; i < verts.size(); ++i) {
          const uint32_t v = verts[i];
          D3 s{0, 0, 0};
          for (uint32_t w : nb[v])
            for (int c = 0; c < 3; ++c) s[c] += pos[w * 3 + c];
          const double m = nb[v].empty() ? 1 : double(nb[v].size());
          const double k = 0.5 * weight(v) * std::min(1.0, blow.depth > 0 ? blow.depth : 1.0);
          for (int c = 0; c < 3; ++c) next[i][c] = pos[v * 3 + c] + k * (s[c] / m - pos[v * 3 + c]);
        }
        for (size_t i = 0; i < verts.size(); ++i)
          for (int c = 0; c < 3; ++c) pos[verts[i] * 3 + c] = next[i][c];
      }
      continue;
    }
    std::vector<uint32_t> core;
    for (uint32_t v : verts)
      if (dOf[v] < r * 0.5) core.push_back(v);
    const D3 n = facing(core);
    if (blow.kind == Kind::Flatten) {
      // only the face of the panel under the head
      std::vector<uint32_t> up;
      for (uint32_t v : verts) {
        const D3 a{normals[v * 3], normals[v * 3 + 1], normals[v * 3 + 2]};
        double l = norm(a);
        if (!l) l = 1;
        if (dot(a, n) / l > 0.3) up.push_back(v);
      }
      if (up.size() < 6) continue;
      D3 m{0, 0, 0};
      double ws = 0;
      for (uint32_t v : up) {
        const double w = weight(v);
        for (int c = 0; c < 3; ++c) m[c] += pos[v * 3 + c] * w;
        ws += w;
      }
      if (!(ws > 0)) continue;
      for (int c = 0; c < 3; ++c) m[c] /= ws;
      D3 t1 = std::fabs(n[0]) < 0.9 ? cross3(n, {1, 0, 0}) : cross3(n, {0, 1, 0});
      const double l1 = norm(t1);
      for (int c = 0; c < 3; ++c) t1[c] /= l1;
      const D3 t2 = cross3(n, t1);
      auto local = [&](uint32_t v) {
        const D3 d = sub(P(v), m);
        return D3{dot(d, t1), dot(d, t2), dot(d, n)};
      };
      bool fitted = false;
      std::array<double, 6> co{};
      if (blow.curve) {
        std::array<std::array<double, 7>, 6> A{};
        for (uint32_t v : up) {
          const D3 q3 = local(v);
          const double u = q3[0] / r, w = q3[1] / r, h = q3[2];
          const double q[6] = {1, u, w, u * u, u * w, w * w}, wt = weight(v);
          for (int i = 0; i < 6; ++i) {
            A[i][6] += wt * q[i] * h;
            for (int j = 0; j < 6; ++j) A[i][j] += wt * q[i] * q[j];
          }
        }
        fitted = solve6(A, co);
      }
      auto fit = [&](double u, double w) {
        if (!fitted) return 0.0;
        u /= r, w /= r;
        return co[0] + co[1] * u + co[2] * w + co[3] * u * u + co[4] * u * w + co[5] * w * w;
      };
      const double k = std::min(1.0, blow.depth > 0 ? blow.depth : 1.0);
      std::vector<double> moves(up.size());
      for (size_t i = 0; i < up.size(); ++i) {
        const D3 q3 = local(up[i]);
        moves[i] = weight(up[i]) * k * (q3[2] - fit(q3[0], q3[1]));
      }
      for (size_t i = 0; i < up.size(); ++i)
        for (int c = 0; c < 3; ++c) pos[up[i] * 3 + c] -= n[c] * moves[i];
      continue;
    }
    if (blow.kind == Kind::Ridge || blow.kind == Kind::Groove) {
      const double sign = blow.kind == Kind::Ridge ? 1 : -1;
      const D3 c = blow.at;
      auto alongLine = [&](int dir) -> D3 {
        long long j = (long long)bi + dir;
        for (int k = 0; k < 4 && j >= 0 && j < (long long)blows.size(); j += dir, ++k) {
          const Blow& o = blows[size_t(j)];
          if (o.kind == blow.kind && norm(sub(o.at, c)) < r * 1.5) return o.at;
        }
        return c;
      };
      const D3 a0 = alongLine(-1), a1 = alongLine(1);
      D3 t = sub(a1, a0);
      const double tn = dot(t, n);
      for (int k = 0; k < 3; ++k) t[k] -= tn * n[k];
      const double tl = norm(t);
      if (tl > 1e-9)
        for (auto& x : t) x /= tl;
      else
        t = {0, 0, 0};
      for (uint32_t v : verts) {
        const double w = weight(v);
        const D3 d = sub(c, P(v));
        const double dn = dot(d, n), dt = dot(d, t);
        const double pinch = 0.35 * w, lift = w * w * w * blow.depth * sign;
        for (int k = 0; k < 3; ++k) pos[v * 3 + k] += pinch * (d[k] - dn * n[k] - dt * t[k]) + lift * n[k];
      }
      continue;
    }
    const double sign = blow.kind == Kind::Out ? 1 : -1;
    for (uint32_t v : verts) {
      const double w = weight(v) * blow.depth * sign;
      for (int c = 0; c < 3; ++c) pos[v * 3 + c] += n[c] * w;
    }
  }

  StepOut out;
  out.mesh.pos.assign(pos.begin(), pos.end());
  out.mesh.idx = std::move(tri);
  out.info = {{"blows", blows.size()}, {"added", added}, {"flipped", flipped}};
  return out;
}

}  // namespace anvil
