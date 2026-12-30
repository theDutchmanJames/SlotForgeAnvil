// Shape > Body shaping: the bend by the outline, and the change by percent. One step, done in one go.
//
// The bend: points of the body dragged to new places. The body follows by a smooth warp, a sum of soft
// bumps (a Gaussian of `reach`) solved so that each dragged point lands exactly where it was put. With
// `keep` the wheel arches, looked for here on the body as this step finds it, stay as they are: every bump
// fades to nothing towards them, so the panel beside an arch is never thrown further than it was dragged.
// (Holding the arch with points that pull back did that: 1 mm asked, 2 mm above an arch, gave 3.5 to 5 mm
// beside it.) Where the triangles are too coarse to follow the bend they are divided first; a divided one
// keeps its number, and the new ones come after all others, so a later step that names triangles still fits.
//
// The percent: a stretch of the car made wider or narrower about the centre line, from the front's
// change to the rear's, and higher or lower above a chosen height. Both ends fade to no change.
//
// With both in one step the bend goes first: its points were picked on the body as this step finds it.
#include <algorithm>
#include <array>
#include <cmath>
#include <string>
#include <unordered_map>
#include <vector>

#include <tbb/parallel_for.h>

#include "mesh.h"
#include "queries.h"
#include "steps.h"

namespace anvil {

namespace {

using P3 = std::array<double, 3>;
double smooth01(double t) {
  t = std::clamp(t, 0.0, 1.0);
  return t * t * (3 - 2 * t);
}
P3 pointOf(const nlohmann::json& j) { return {j.at(0).get<double>(), j.at(1).get<double>(), j.at(2).get<double>()}; }
double apart(const P3& a, const P3& b) { return std::hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]); }

// ------------------------------------------------------------ the arches that stay

/** A wheel arch on one side of the car: half an ellipse over the wheel, and the well behind it. */
struct Arch {
  double x, low, across, high;  // its middle, the height it starts at, half its width, its height
  double y;                     // the side of the body there
};
class Kept {
 public:
  Kept() = default;
  /** The arches of this body, both sides. */
  explicit Kept(const Mesh& mesh) {
    const double low = boundsOf(mesh.pos).min[2];
    for (const auto& a : findArchesNew(mesh, nlohmann::json::object()).value.value("arches", nlohmann::json::array()))
      for (double side : {-1.0, 1.0}) {
        const Arch arch{a.at("x").get<double>(), low, a.at("width").get<double>() / 2, a.at("top").get<double>() - low, side * a.at("halfWidth").get<double>()};
        if (arch.across > 0 && arch.high > 0) arches_.push_back(arch);
      }
  }
  bool none() const { return arches_.empty(); }
  size_t count() const { return arches_.size() / 2; }
  /**
   * How far a point is from what stays: 0 on it, and inside a wheel arch. deep: how much a mm further in from
   * the side of the car counts. (With 1, a steep bend put the well behind the arch through itself.)
   */
  double away(const P3& p, double deep) const {
    double d = INFINITY;
    for (const Arch& a : arches_) {
      if ((p[1] < 0) != (a.y < 0)) continue;
      const double u = p[0] - a.x, w = p[2] - a.low;
      // (Below its feet an arch goes straight down.)
      double out;
      if (w <= 0) out = std::max(0.0, std::fabs(u) - a.across);
      else {
        const double k = std::hypot(u / a.across, w / a.high);
        out = k <= 1 ? 0 : std::hypot(u, w) * (1 - 1 / k);
      }
      // (An arch is seldom quite half an ellipse: a little round it stays too.)
      out = std::max(0.0, out - std::max(0.4, 0.03 * a.across));
      // The well goes in from the side by about the width of a tyre.
      const double in = std::max(0.0, std::fabs(a.y) - std::fabs(p[1]) - 0.8 * a.across);
      d = std::min(d, std::hypot(out, in * deep));
    }
    return d;
  }

 private:
  std::vector<Arch> arches_;
};

// ------------------------------------------------------------ the bend

struct Drag {
  P3 at, by;
  double fade;  // the bump is whole from this far from what stays
  double deep = 1;
};
/**
 * How much of a bump there is at a point, by what stays. The bump is whole at the point that is dragged, however
 * near an arch that is. Away from there nothing asks for it so near the arch, and it comes back over a longer way:
 * as short all along the arch, it left a crease there.
 */
double share(const Kept& kept, const Drag& d, const P3& p) {
  return kept.none() ? 1 : smooth01(kept.away(p, d.deep) / (d.fade + 0.8 * (std::hypot(apart(p, d.at), 2 * d.fade) - 2 * d.fade)));
}

/** The bumps' heights, so that each dragged point lands where it was put. */
std::vector<P3> solve(const std::vector<Drag>& drags, double reach, const Kept& kept) {
  const size_t n = drags.size(), w = n + 3;
  std::vector<double> A(n * w, 0.0);
  for (size_t i = 0; i < n; ++i) {
    for (size_t j = 0; j < n; ++j) {
      const double r = apart(drags[i].at, drags[j].at) / reach;
      A[i * w + j] = std::exp(-r * r) * share(kept, drags[j], drags[i].at) + (i == j ? 1e-9 : 0);
    }
    for (size_t k = 0; k < 3; ++k) A[i * w + n + k] = drags[i].by[k];
  }
  for (size_t c = 0; c < n; ++c) {
    size_t best = c;
    for (size_t r = c + 1; r < n; ++r)
      if (std::fabs(A[r * w + c]) > std::fabs(A[best * w + c])) best = r;
    if (std::fabs(A[best * w + c]) < 1e-7) throw StepError("Two points of the bend are on top of each other: move one.");
    for (size_t k = 0; k < w; ++k) std::swap(A[c * w + k], A[best * w + k]);
    for (size_t r = 0; r < n; ++r) {
      const double f = r == c ? 0 : A[r * w + c] / A[c * w + c];
      if (f != 0)
        for (size_t k = c; k < w; ++k) A[r * w + k] -= f * A[c * w + k];
    }
  }
  std::vector<P3> out(n);
  for (size_t i = 0; i < n; ++i)
    for (size_t k = 0; k < 3; ++k) out[i][k] = A[i * w + n + k] / A[i * w + i];
  return out;
}

/**
 * Triangles divided, edge by edge, until a flat one is nowhere more than `within` from the bend. Only where
 * something moves: `far` from every drag it is less than `within`. Looked at every `each` mm, as a long edge or
 * a large triangle can lie still at both ends and in its middle, and not in between. Returns how many corners
 * came with it.
 */
template <class Move>
size_t divide(Mesh& mesh, std::vector<P3>& by, const Move& move, const std::vector<Drag>& drags, double far, double within, double each) {
  const size_t before = mesh.vertexCount();
  const auto at = [&](uint32_t v) { return P3{mesh.pos[size_t(v) * 3], mesh.pos[size_t(v) * 3 + 1], mesh.pos[size_t(v) * 3 + 2]}; };
  // At this share of the way to the second and the third corner: is the flat triangle off there?
  const auto off = [&](const std::array<uint32_t, 3>& c, double u, double w, const P3* known) {
    const P3 p = at(c[0]), q = at(c[1]), r = at(c[2]);
    const P3 there = known ? *known : move({p[0] + u * (q[0] - p[0]) + w * (r[0] - p[0]), p[1] + u * (q[1] - p[1]) + w * (r[1] - p[1]), p[2] + u * (q[2] - p[2]) + w * (r[2] - p[2])});
    double d = 0;
    for (size_t k = 0; k < 3; ++k) {
      const double x = there[k] - (by[c[0]][k] * (1 - u - w) + by[c[1]][k] * u + by[c[2]][k] * w);
      d += x * x;
    }
    return d > within * within;
  };
  for (int pass = 0; pass < 14; ++pass) {
    // Each edge once: its middle, where the bend puts it, and how far that is from the middle of its bent ends.
    std::unordered_map<uint64_t, uint32_t> id;
    std::vector<std::array<uint32_t, 2>> edges;
    const auto key = [](uint32_t a, uint32_t b) { return a < b ? uint64_t(a) << 32 | b : uint64_t(b) << 32 | a; };
    for (size_t f = 0; f < mesh.idx.size(); f += 3)
      for (size_t k = 0; k < 3; ++k) {
        const uint32_t a = mesh.idx[f + k], b = mesh.idx[f + (k + 1) % 3];
        const P3 p = at(a), q = at(b);
        const P3 m{(p[0] + q[0]) / 2, (p[1] + q[1]) / 2, (p[2] + q[2]) / 2};
        const double half = apart(p, q) / 2;
        if (std::none_of(drags.begin(), drags.end(), [&](const Drag& d) { return apart(m, d.at) < far + half; })) continue;
        if (id.try_emplace(key(a, b), uint32_t(edges.size())).second) edges.push_back({a, b});
      }
    std::vector<uint8_t> cut(edges.size(), 0);
    std::vector<P3> mid(edges.size()), go(edges.size());
    tbb::parallel_for(size_t(0), edges.size(), [&](size_t e) {
      const auto [a, b] = edges[e];
      double l = 0;
      for (size_t k = 0; k < 3; ++k) {
        const double p = mesh.pos[size_t(a) * 3 + k], q = mesh.pos[size_t(b) * 3 + k];
        mid[e][k] = double(float((p + q) / 2)), l += (p - q) * (p - q);
      }
      if (l < 0.01) return;  // (0.1 mm)
      go[e] = move(mid[e]);
      const int n = 2 * std::clamp(int(std::ceil(std::sqrt(l) / each / 2)), 1, 40);
      for (int i = 1; i < n && !cut[e]; ++i) cut[e] = off({a, b, b}, double(i) / n, 0, i * 2 == n ? &go[e] : nullptr);
    });
    // (Inside a large triangle: it is divided at its longest edge.)
    std::vector<uint32_t> longest(mesh.faceCount(), UINT32_MAX);
    tbb::parallel_for(size_t(0), longest.size(), [&](size_t f) {
      const std::array<uint32_t, 3> c{mesh.idx[f * 3], mesh.idx[f * 3 + 1], mesh.idx[f * 3 + 2]};
      double most = 0;
      uint32_t best = 0;
      for (size_t k = 0; k < 3; ++k) {
        const auto it = id.find(key(c[k], c[(k + 1) % 3]));
        if (it == id.end()) continue;
        if (cut[it->second]) return;
        const double l = apart(at(c[k]), at(c[(k + 1) % 3]));
        if (l > most) most = l, best = it->second;
      }
      const int n = std::min(int(std::ceil(most / each)), 40);
      for (int i = 1; i < n; ++i)
        for (int j = 1; i + j < n; ++j)
          if (off(c, double(i) / n, double(j) / n, nullptr)) {
            longest[f] = best;
            return;
          }
    });
    for (uint32_t e : longest)
      if (e != UINT32_MAX) cut[e] = 1;
    std::vector<uint32_t> made(edges.size(), UINT32_MAX);
    size_t n = 0;
    for (size_t e = 0; e < edges.size(); ++e) {
      if (!cut[e]) continue;
      made[e] = uint32_t(mesh.vertexCount()), ++n;
      for (size_t k = 0; k < 3; ++k) mesh.pos.push_back(float(mid[e][k]));
      by.push_back(go[e]);
    }
    if (!n) break;
    for (size_t f = 0, F = mesh.idx.size(); f < F; f += 3) {
      const uint32_t c[3] = {mesh.idx[f], mesh.idx[f + 1], mesh.idx[f + 2]};
      uint32_t m[3];
      int cuts = 0;
      for (size_t k = 0; k < 3; ++k) {
        const auto it = id.find(key(c[k], c[(k + 1) % 3]));
        cuts += (m[k] = it == id.end() ? UINT32_MAX : made[it->second]) != UINT32_MAX;
      }
      if (!cuts) continue;
      const auto put = [&](bool own, uint32_t x, uint32_t y, uint32_t z) {
        if (own) mesh.idx[f] = x, mesh.idx[f + 1] = y, mesh.idx[f + 2] = z;
        else mesh.idx.insert(mesh.idx.end(), {x, y, z});
      };
      if (cuts == 3) {
        put(true, m[0], m[1], m[2]);
        put(false, c[0], m[0], m[2]), put(false, m[0], c[1], m[1]), put(false, m[2], m[1], c[2]);
        continue;
      }
      size_t k = 0;  // (one: the side that is cut; two: the side that is whole)
      while ((m[k] != UINT32_MAX) != (cuts == 1)) ++k;
      const uint32_t a = c[k], b = c[(k + 1) % 3], o = c[(k + 2) % 3];
      if (cuts == 1) {
        put(true, a, m[k], o), put(false, m[k], b, o);
        continue;
      }
      const uint32_t bo = m[(k + 1) % 3], oa = m[(k + 2) % 3];
      put(true, o, oa, bo);
      if (apart(at(a), at(bo)) < apart(at(b), at(oa))) put(false, a, b, bo), put(false, a, bo, oa);
      else put(false, a, b, oa), put(false, b, bo, oa);
    }
  }
  return mesh.vertexCount() - before;
}

nlohmann::json bend(Mesh& mesh, const nlohmann::json& params) {
  const double asked = params.value("reach", 15.0);
  if (!(asked > 0) || !std::isfinite(asked)) throw StepError("Give the bend a reach above 0.");
  // (A step of an earlier Anvil gives points along the arches instead: it kept them too.)
  const bool keep = params.value("keep", false) || (params.contains("pins") && params["pins"].is_array() && !params["pins"].empty());
  const Kept kept = keep ? Kept(mesh) : Kept();
  std::vector<Drag> drags;
  double most = 0, near = INFINITY, steep = 0;  // the furthest drag, the nearest two points, and how steep the bend gets beside an arch
  for (const auto& h : params["handles"]) {
    const P3 from = pointOf(h.at("from")), to = pointOf(h.at("to"));
    Drag d{from, {to[0] - from[0], to[1] - from[1], to[2] - from[2]}, std::max(3.0, asked / 3)};
    const double by = std::hypot(d.by[0], d.by[1], d.by[2]);
    if (!kept.none()) {
      const double away = kept.away(from, 1);
      if (away < 0.3) throw StepError("Point " + std::to_string(drags.size() + 1) + " of the bend lies on a wheel arch, and the arches stay as they are. Turn off Keep the arches round, or drag a point further from the arch.");
      // (All the way from the arch to the point, when that is not too far: the longer the way, the smoother.)
      d.fade = std::min(std::max(d.fade, asked * 0.8), away);
      steep = std::max(steep, by / d.fade);
      d.deep = std::min(1.0, d.fade / std::max(3 * by, 1e-9));
    }
    for (const Drag& o : drags) near = std::min(near, apart(o.at, from));
    most = std::max(most, by);
    drags.push_back(d);
  }
  size_t V = mesh.vertexCount();
  std::vector<P3> by(V), W;
  double reach = asked, furthest = 0;
  const auto moveAt = [&](const P3& p) {
    P3 d{0, 0, 0};
    for (size_t i = 0; i < drags.size(); ++i) {
      const double r = apart(p, drags[i].at) / reach;
      if (r > 4.5) continue;
      const double f = std::exp(-r * r) * share(kept, drags[i], p);
      for (size_t k = 0; k < 3; ++k) d[k] += W[i][k] * f;
    }
    return d;
  };
  // Points close together that go different ways throw the body between them further than any was
  // dragged: then the bumps are made narrower, until it is hardly more.
  for (int tries = 0;; ++tries) {
    W = solve(drags, reach, kept);
    tbb::parallel_for(size_t(0), V, [&](size_t v) { by[v] = moveAt({mesh.pos[v * 3], mesh.pos[v * 3 + 1], mesh.pos[v * 3 + 2]}); });
    furthest = 0;
    for (const P3& d : by) furthest = std::max(furthest, std::hypot(d[0], d[1], d[2]));
    if (furthest <= most * 1.05 + 1e-6 || tries == 12 || reach * 0.85 < near * 0.5) break;
    reach *= 0.85;
  }
  const double within = std::clamp(most * 0.01, 0.005, 0.02);
  double each = reach / 3;
  for (const Drag& d : drags) each = std::min(each, d.fade / 3);
  each = std::max(each, 0.3);
  double tall = most;  // (the bumps together can be higher than any drag)
  for (const P3& w : W) tall = std::max(tall, std::hypot(w[0], w[1], w[2]) * double(W.size()));
  const size_t added = divide(mesh, by, moveAt, drags, reach * std::sqrt(std::log(std::max(tall / within, 1.0))), within, each);
  V = mesh.vertexCount();
  int moved = 0;
  for (size_t v = 0; v < V; ++v) {
    moved += std::hypot(by[v][0], by[v][1], by[v][2]) > 1e-3;
    for (size_t k = 0; k < 3; ++k) mesh.pos[v * 3 + k] = float(mesh.pos[v * 3 + k] + by[v][k]);
  }
  nlohmann::json info = {{"how", "warp"}, {"handles", drags.size()}, {"moved", moved}, {"most", furthest}, {"added", added}};
  if (reach < asked) info["reach"] = reach;
  nlohmann::json warnings = nlohmann::json::array();
  if (keep) {
    info["arches"] = kept.count();
    if (kept.none()) warnings.push_back("No wheel arches were found on this body, so nothing was kept.");
  }
  if (steep > 0.55) warnings.push_back("The bend is steep beside a wheel arch, as the arch itself stays: drag less, or take a point further from the arch.");
  if (!warnings.empty()) info["warnings"] = warnings;
  return info;
}

// ------------------------------------------------------------ the percent

struct Percent {
  double from, to, blend, base, front, rear, height;
};
Percent percentOf(const nlohmann::json& p) {
  const auto num = [&](const char* k) {
    const double v = p.contains(k) && p[k].is_number() ? p[k].get<double>() : NAN;
    if (!std::isfinite(v)) throw StepError("Enter a number in every body shaping field.");
    return v;
  };
  const Percent s{num("from"), num("to"), num("blend"), num("base"), num("front"), num("rear"), num("height")};
  if (s.to - s.from < 0.1) throw StepError("The shaping region must be at least 0.1 mm long, and end after it starts.");
  if (s.blend < 0.05 || s.blend > (s.to - s.from) / 2) throw StepError("The blend must be at least 0.05 mm and no more than half the region.");
  for (double v : {s.front, s.rear, s.height})
    if (v < -75 || v > 100) throw StepError("Width and height changes must be between -75% and +100%.");
  return s;
}
int percent(Mesh& mesh, const Percent& s) {
  int moved = 0;
  for (size_t i = 0; i + 2 < mesh.pos.size(); i += 3) {
    const double x = mesh.pos[i], y = mesh.pos[i + 1], z = mesh.pos[i + 2];
    const double weight = smooth01((x - s.from) / s.blend) * smooth01((s.to - x) / s.blend);
    if (!(weight > 0)) continue;
    const double t = (x - s.from) / (s.to - s.from);
    // Width: the same on both sides of the centre line. Height: only what is above the base.
    mesh.pos[i + 1] = float(y * (1 + (weight * (s.front * (1 - t) + s.rear * t)) / 100));
    if (z > s.base) mesh.pos[i + 2] = float(s.base + (z - s.base) * (1 + (weight * s.height) / 100));
    moved += mesh.pos[i + 1] != float(y) || mesh.pos[i + 2] != float(z);
  }
  return moved;
}

}  // namespace

StepOut applyBodyShape(const Mesh& mesh, const nlohmann::json& params, const Tape&) {
  const bool bent = params.contains("handles") && params["handles"].is_array() && !params["handles"].empty();
  StepOut out{mesh, nlohmann::json::object()};
  // (A bend alone says nothing of percentages, or has them at 0.)
  const auto zero = [&](const char* k) { return !params.contains(k) || (params[k].is_number() && params[k].get<double>() == 0); };
  const bool alone = bent && zero("front") && zero("rear") && zero("height");
  Percent s{};
  if (!alone) s = percentOf(params);
  if (bent) out.info = bend(out.mesh, params);
  if (!alone) {
    const int moved = percent(out.mesh, s);
    out.info["moved"] = std::max(moved, out.info.value("moved", 0));
  }
  return out;
}

}  // namespace anvil
