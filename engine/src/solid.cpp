// Repair > Make solid: a hollow body made one solid.
//
// The inside goes, everything that shows from outside stays exactly as it is, and the openings that
// leaves are closed: a window with a patch stretched over its edge, the underside with walls straight
// down from its edge to a flat bottom. A body of one single skin, or a solid with an open underside, has
// no inside to take away: its openings are closed all the same. Only a body that is solid already is
// refused.
//
// Which triangles are the inside: thousands of places on the surface say whether they, or the other side
// of the wall there, see more of the open sky. The surface is then parted in two along the line that
// goes against the fewest of them and is as short and as sharp as can be: the crease round a window, the
// lower edge of the body. (Judged one by one, triangles beside a window went the wrong way, and the inside
// got a torn edge there.) A dent in the outside, a grille or a vent, hangs on to the outside alone and stays.
#include <algorithm>
#include <array>
#include <cmath>
#include <map>
#include <optional>
#include <queue>
#include <string>
#include <vector>

#include <manifold/manifold.h>
#include <manifold/polygon.h>
#include <tbb/parallel_for.h>

#include "fill.h"
#include "mesh.h"
#include "queries.h"
#include "rays.h"
#include "repair.h"
#include "skins.h"
#include "steps.h"
#include "stopjob.h"
#include "workbody.h"

namespace anvil {

StepOut applyRebuild(const Mesh& mesh, const nlohmann::json& params, const Tape& tape);

namespace {

using manifold::Manifold;
using manifold::vec3;

constexpr const char* kSolidAlready = "No inner skin found: this body is solid already.";

struct Inside {
  std::vector<uint8_t> goes;  // per triangle
  size_t gone = 0;
  double wall = 0;   // mm; 0: no wall (a single skin, or a solid that is open below)
  double share = 0;  // of the area
};

double sizeOf(const Mesh& m) {
  const Bounds b = boundsOf(m.pos);
  return std::hypot(b.size[0], b.size[1], b.size[2]);
}

/** The wall of a hollow body: from triangles that look outside, how far the next surface inwards is (the middle of 500). None: not hollow. */
std::optional<double> wallOf(const Mesh& m, const RayCaster& cast, double diag) {
  const double eps = diag * 1e-5;
  std::vector<uint32_t> all(m.faceCount());
  for (uint32_t f = 0; f < all.size(); ++f) all[f] = f;
  std::vector<double> d;
  for (uint32_t f : sampleFaces(all, 500)) {
    const FaceFrame q = faceFrame(m.pos, m.idx, f);
    if (!q.hasNormal) continue;
    const auto from = [&](double t) { return Vec3{q.centre[0] + q.normal[0] * t, q.centre[1] + q.normal[1] * t, q.centre[2] + q.normal[2] * t}; };
    if (cast.anyHit(from(eps), q.normal)) continue;
    const double t = cast.first(from(-eps), {-q.normal[0], -q.normal[1], -q.normal[2]});
    if (std::isfinite(t)) d.push_back(t + eps);
  }
  if (d.empty()) return std::nullopt;
  std::sort(d.begin(), d.end());
  return d[d.size() / 2];
}

/**
 * Is there a second surface close behind most of what looks outside? A place with nothing behind it counts as
 * well, by area: one single skin has the far side of the car behind it, or the open underside. (Looked at only
 * where something is behind, a skin with deep lamps and vents seemed to have an inside.)
 */
bool walled(const std::vector<FaceFrame>& q, double all, const RayCaster& cast, double diag, double near) {
  const double eps = diag * 1e-5, each = all / 2000;
  double run = 0, next = each / 2;
  int with = 0, without = 0;
  for (const FaceFrame& f : q) {
    run += f.area;
    if (run < next || !f.hasNormal) continue;
    const int n = int((run - next) / each) + 1;  // (a big triangle counts for all of its area)
    next += n * each;
    const auto from = [&](double t) { return Vec3{f.centre[0] + f.normal[0] * t, f.centre[1] + f.normal[1] * t, f.centre[2] + f.normal[2] * t}; };
    if (cast.anyHit(from(eps), f.normal)) continue;
    (cast.first(from(-eps), {-f.normal[0], -f.normal[1], -f.normal[2]}) < near ? with : without) += n;
  }
  return with > without;
}

/** The smallest cut between two sides (Dinic): first the links, then side(i) says which side a point is on. */
class Cut {
 public:
  explicit Cut(size_t n) : first_(n + 2, -1), n_(n) {}
  /** against: what it costs to put this point on the first side; f: on the other. */
  void point(size_t i, double against, double f) {
    const double k = std::min(against, f);
    if (f > k) link(n_, i, f - k, 0);
    if (against > k) link(i, n_ + 1, against - k, 0);
  }
  void link(size_t a, size_t b, double ab, double ba) {
    arcs_.push_back({b, first_[a], ab}), first_[a] = int(arcs_.size()) - 1;
    arcs_.push_back({a, first_[b], ba}), first_[b] = int(arcs_.size()) - 1;
  }
  std::vector<uint8_t> solve() {
    const size_t s = n_, e = n_ + 1;
    std::vector<int> at;
    std::vector<size_t> way;
    while (levels(s, e)) {
      stopPoint();
      at = first_;
      way.clear();
      for (size_t v = s;;) {
        if (v == e) {
          double most = INFINITY;
          for (size_t a : way) most = std::min(most, arcs_[a].room);
          size_t back = 0;
          for (size_t k = way.size(); k-- > 0;) {
            arcs_[way[k]].room -= most, arcs_[way[k] ^ 1].room += most;
            if (arcs_[way[k]].room <= kNone) back = k;
          }
          v = arcs_[way[back] ^ 1].to;
          way.resize(back);
          continue;
        }
        int& a = at[v];
        while (a >= 0 && !(arcs_[size_t(a)].room > kNone && level_[arcs_[size_t(a)].to] == level_[v] + 1)) a = arcs_[size_t(a)].next;
        if (a >= 0) way.push_back(size_t(a)), v = arcs_[size_t(a)].to;
        else if (v == s) break;
        else {
          level_[v] = -1;
          v = arcs_[way.back() ^ 1].to;
          way.pop_back();
        }
      }
    }
    std::vector<uint8_t> out(n_);
    for (size_t i = 0; i < n_; ++i) out[i] = level_[i] >= 0;
    return out;
  }

 private:
  static constexpr double kNone = 1e-9;
  struct Arc {
    size_t to;
    int next;
    double room;
  };
  bool levels(size_t s, size_t e) {
    level_.assign(first_.size(), -1);
    std::vector<size_t> q{s};
    level_[s] = 0;
    for (size_t k = 0; k < q.size(); ++k)
      for (int a = first_[q[k]]; a >= 0; a = arcs_[size_t(a)].next)
        if (arcs_[size_t(a)].room > kNone && level_[arcs_[size_t(a)].to] < 0) level_[arcs_[size_t(a)].to] = level_[q[k]] + 1, q.push_back(arcs_[size_t(a)].to);
    return level_[e] >= 0;
  }
  std::vector<int> first_;
  std::vector<Arc> arcs_;
  std::vector<int> level_;
  size_t n_;
};

/** Does a place that looks this way see the sky from below alone? (Looked at in 96 ways, evenly spread.) */
bool onlyFromBelow(const RayCaster& cast, const Vec3& p, const Vec3& n, double gap) {
  const Vec3 from{p[0] + n[0] * gap, p[1] + n[1] * gap, p[2] + n[2] * gap};
  bool below = false;
  for (int i = 0; i < 96; ++i) {
    const double z = 1 - (2 * i + 1) / 96.0, r = std::sqrt(1 - z * z), a = 2.399963229728653 * i;
    const Vec3 d{r * std::cos(a), r * std::sin(a), z};
    if (d[0] * n[0] + d[1] * n[1] + d[2] * n[2] < 0.05 || cast.anyHit(from, d)) continue;
    if (z > -0.25) return false;
    below = true;
  }
  return below;
}

/** The rooms for the wheels, one behind each side of each wheel arch: which one a surface is a part of, if any. */
class Wells {
 public:
  Wells(const Mesh& m, const Bounds& b, const RayCaster& cast) : cast_(cast), low_(b.min[2]), middle_((b.min[1] + b.max[1]) / 2) {
    for (const auto& a : findArchesNew(m, nlohmann::json::object()).value.value("arches", nlohmann::json::array()))
      for (double side : {-1.0, 1.0}) {
        const Arch arch{a.at("x").get<double>(), a.at("width").get<double>() / 2, a.at("top").get<double>() - low_, a.at("halfWidth").get<double>(), side};
        // Looked in through the arch: does the model have a wall there, between the wheel and the inside of the car?
        int in = 0, all = 0;
        for (double u = -0.7; u < 0.75; u += 0.1)
          for (double w = 0.35; w < 0.85; w += 0.1) {
            if (std::hypot(u, w) > 0.85) continue;
            ++all;
            in += cast.first({arch.x + u * arch.across, middle_ + side * (arch.half + 1), low_ + w * arch.high}, {0, -side, 0}) < kDeep * arch.across + 1;
          }
        lined_ += in > 0.5 * all;
        arches_.push_back(arch);
      }
  }
  size_t size() const { return arches_.size(); }
  /** At least one of them has a wall towards the inside of the car. */
  bool lined() const { return lined_ > 0; }
  /** Does this place look out into the room for the wheel? (Not the back of the wall round it, nor the back of the car's side.) */
  bool shown(int i, const Vec3& p, const Vec3& n) const {
    const Arch& a = arches_[size_t(i)];
    Vec3 d{a.x - p[0], middle_ + a.side * (a.half - 0.15 * a.across) - p[1], low_ + 0.5 * a.high - p[2]};
    const double l = std::hypot(d[0], d[1], d[2]);
    for (double& v : d) v /= std::max(l, 1e-9);
    return d[0] * n[0] + d[1] * n[1] + d[2] * n[2] > 0.05 && cast_.first({p[0] + n[0] * 1e-3, p[1] + n[1] * 1e-3, p[2] + n[2] * 1e-3}, d) > l;
  }
  /** The number of the well this place is in, -1: none. (The side of the car round the arch is not a part of it.) */
  int at(const Vec3& p) const {
    const double side = p[1] < middle_ ? -1 : 1;
    for (size_t i = 0; i < arches_.size(); ++i) {
      const Arch& a = arches_[i];
      const double in = a.half - std::fabs(p[1] - middle_), k = std::hypot((p[0] - a.x) / a.across, (p[2] - low_) / a.high);
      if (a.side != side || in < 0.12 * a.across || in > kDeep * a.across || k > 1.35) continue;
      // (Round the opening a well is a little larger than its arch: there the side of the car stands before it.)
      if (k < 1 || cast_.anyHit(p, {0, side, 0})) return int(i);
    }
    return -1;
  }

 private:
  static constexpr double kDeep = 2.2;  // half arches in from the side
  struct Arch {
    double x, across, high, half, side;
  };
  const RayCaster& cast_;
  double low_, middle_;
  int lined_ = 0;
  std::vector<Arch> arches_;
};

/** Which triangles are the inside of a hollow body. */
Inside insideOf(const Mesh& m, const std::vector<int32_t>& twins, bool closed) {
  Inside r;
  const size_t F = m.faceCount();
  r.goes.assign(F, 0);
  const double diag = sizeOf(m), gap = diag * 2e-4;
  const RayCaster cast(m.pos, m.idx);
  const Bounds b = boundsOf(m.pos);
  const auto none = [&] {
    if (closed) throw StepError(kSolidAlready);
    return r;
  };
  const auto wall = wallOf(m, cast, diag);
  if (!wall || *wall >= b.size[2] * 0.2) return none();
  std::vector<FaceFrame> q(F);
  tbb::parallel_for(size_t(0), F, [&](size_t f) { q[f] = faceFrame(m.pos, m.idx, uint32_t(f)); });
  double all = 0;
  for (const FaceFrame& f : q) all += f.area;
  if (!walled(q, all, cast, diag, b.size[2] * 0.2)) return none();

  // Places all over the surface, each with the patch round it. A patch ends at a crease rather than cross it.
  const double each = all / 16000;
  std::vector<uint32_t> places;
  double run = 0, next = each / 2;
  for (size_t f = 0; f < F; ++f) {
    run += q[f].area;
    if (run < next || !q[f].hasNormal) continue;
    places.push_back(uint32_t(f));
    next = run + each / 2 + std::fmod(double(f) * 0.618, 1.0) * each;
  }
  // (how sharp the edge between two triangles is: 1 flat, to nearly 0 at a crease)
  const auto smooth = [&](size_t f, size_t g) {
    if (!q[f].hasNormal || !q[g].hasNormal) return 1.0;
    const double c = std::clamp(q[f].normal[0] * q[g].normal[0] + q[f].normal[1] * q[g].normal[1] + q[f].normal[2] * q[g].normal[2], -1.0, 1.0), a = std::acos(c) / 0.45;
    return std::max(0.01, std::exp(-a * a));
  };
  std::vector<int32_t> of(F, -1);
  std::vector<double> way(F, INFINITY);
  using Item = std::pair<double, uint32_t>;
  std::priority_queue<Item, std::vector<Item>, std::greater<Item>> open;
  const auto grow = [&] {
    while (!open.empty()) {
      const auto [d, f] = open.top();
      open.pop();
      if (d > way[f]) continue;
      for (size_t e = size_t(f) * 3; e < size_t(f) * 3 + 3; ++e) {
        if (twins[e] < 0) continue;
        const uint32_t g = uint32_t(twins[e] / 3);
        const double l = std::hypot(q[f].centre[0] - q[g].centre[0], q[f].centre[1] - q[g].centre[1], q[f].centre[2] - q[g].centre[2]);
        const double nd = d + l + 0.2 * *wall * (1 / smooth(f, g) - 1);
        if (nd < way[g]) way[g] = nd, of[g] = of[f], open.push({nd, g});
      }
    }
  };
  for (size_t i = 0; i < places.size(); ++i) way[places[i]] = 0, of[places[i]] = int32_t(i), open.push({0.0, places[i]});
  grow();
  for (size_t f = 0; f < F; ++f)  // (small loose parts without a place)
    if (of[f] < 0) way[f] = 0, of[f] = int32_t(places.size()), places.push_back(uint32_t(f)), open.push({0.0, uint32_t(f)}), grow();
  stopPoint();

  // What each place says: the open sky it sees, against what the other side of the wall sees there.
  const size_t N = places.size();
  std::vector<double> says(N, 0), area(N, 0);
  for (size_t f = 0; f < F; ++f) area[size_t(of[f])] += q[f].area;
  // (The middle of the car, slice by slice along it: a wall's outside looks away from it.)
  std::array<double, 21> mid{}, much{};
  const auto slice = [&](double x) { return size_t(std::clamp((x - b.min[0]) / std::max(b.size[0], 1e-9) * 20, 0.0, 20.0)); };
  for (const FaceFrame& f : q) mid[slice(f.centre[0])] += f.area * f.centre[2], much[slice(f.centre[0])] += f.area;
  for (size_t k = 0; k < mid.size(); ++k) mid[k] = much[k] > 0 ? mid[k] / much[k] : (b.min[2] + b.max[2]) / 2;
  const double centre = (b.min[1] + b.max[1]) / 2;
  tbb::parallel_for(size_t(0), N, [&](size_t i) {
    const FaceFrame& p = q[places[i]];
    if (!p.hasNormal) return;
    const auto own = openAir(cast, p.centre, p.normal, gap, true);
    if (!own) return;
    const Vec3 back{-p.normal[0], -p.normal[1], -p.normal[2]};
    const double t = cast.first({p.centre[0] + back[0] * gap, p.centre[1] + back[1] * gap, p.centre[2] + back[2] * gap}, back);
    const auto other = t < 3 * *wall ? openAir(cast, {p.centre[0] + back[0] * (t + gap), p.centre[1] + back[1] * (t + gap), p.centre[2] + back[2] * (t + gap)}, back, gap, true) : std::nullopt;
    // (A slim pillar between two windows sees nearly as much sky from inside as from outside: there the way it looks tells.)
    const double y = p.centre[1] - centre, z = p.centre[2] - mid[slice(p.centre[0])], away = (p.normal[1] * y + p.normal[2] * z) / std::max(std::hypot(y, z), 1e-9);
    says[i] = other ? std::clamp(std::clamp((*own - *other) * 3, -0.7, 0.7) + 0.7 * away, -1.0, 1.0) : std::clamp((*own - 0.3) * 2, -0.5, 0.5);
  });
  stopPoint();
  // The inside and the outside: every place on the side it says, parted along as short and as sharp a line as can be.
  std::map<std::pair<int32_t, int32_t>, double> lines;
  for (size_t e = 0; e < twins.size(); ++e) {
    if (twins[e] < 0 || size_t(twins[e]) < e) continue;
    const size_t f = e / 3, g = size_t(twins[e]) / 3;
    if (of[f] == of[g]) continue;
    const uint32_t a = m.idx[e], c = m.idx[size_t(nextEdge(int(e)))];
    lines[std::minmax(of[f], of[g])] += smooth(f, g) * std::hypot(double(m.pos[a * 3]) - m.pos[c * 3], double(m.pos[a * 3 + 1]) - m.pos[c * 3 + 1], double(m.pos[a * 3 + 2]) - m.pos[c * 3 + 2]);
  }
  const auto parted = [&] {
    Cut cut(N);
    for (size_t i = 0; i < N; ++i) cut.point(i, says[i] < 0 ? -says[i] * area[i] * 1.5 : 0, says[i] > 0 ? says[i] * area[i] * 1.5 : 0);
    for (const auto& [ij, l] : lines) cut.link(size_t(ij.first), size_t(ij.second), l, l);
    return cut.solve();
  };
  std::vector<uint8_t> outside = parted();
  // The wells for the wheels all go the same way. When some would stay and others go, or one of them in part, they all
  // go, and with them what is seen from below alone: the underside is then closed as one.
  if (const Wells wells(m, b, cast); wells.lined()) {
    std::vector<int> in(N);
    tbb::parallel_for(size_t(0), N, [&](size_t i) { in[i] = q[places[i]].hasNormal ? wells.at(q[places[i]].centre) : -1; });
    std::vector<double> stays(wells.size(), 0), whole(wells.size(), 0);
    for (size_t i = 0; i < N; ++i)
      if (in[i] >= 0 && wells.shown(in[i], q[places[i]].centre, q[places[i]].normal)) whole[size_t(in[i])] += area[i], stays[size_t(in[i])] += outside[i] ? area[i] : 0;
    size_t kept = 0, gone = 0;
    for (size_t k = 0; k < stays.size(); ++k) kept += stays[k] > 0.75 * whole[k], gone += stays[k] <= 0.25 * whole[k];
    if (kept < stays.size() && gone < stays.size()) {
      tbb::parallel_for(size_t(0), N, [&](size_t i) {
        const FaceFrame& p = q[places[i]];
        if (in[i] >= 0 || (p.hasNormal && onlyFromBelow(cast, p.centre, p.normal, gap))) says[i] = -1;
      });
      outside = parted();
    }
  }
  for (size_t f = 0; f < F; ++f) r.goes[f] = !outside[size_t(of[f])];
  // Small islands go with what lies round them: a dent in the outside, a lump on the inside. (Twice, as
  // one can lie in the other.) A loose part of the model has nothing round it and stays what it is.
  for (int pass = 0; pass < 2; ++pass)
    for (uint8_t side : {uint8_t(1), uint8_t(0)}) {
      std::vector<int32_t> isle(F, -1);
      std::vector<double> size;
      std::vector<uint8_t> beside;
      std::vector<uint32_t> list;
      for (size_t f0 = 0; f0 < F; ++f0) {
        if (isle[f0] >= 0 || r.goes[f0] != side) continue;
        const int32_t id = int32_t(size.size());
        size.push_back(0), beside.push_back(0);
        list.assign(1, uint32_t(f0)), isle[f0] = id;
        for (size_t k = 0; k < list.size(); ++k) {
          size.back() += q[list[k]].area;
          for (size_t e = size_t(list[k]) * 3; e < size_t(list[k]) * 3 + 3; ++e) {
            if (twins[e] < 0) continue;
            const size_t g = size_t(twins[e]) / 3;
            if (r.goes[g] != side) beside.back() = 1;
            else if (isle[g] < 0) isle[g] = id, list.push_back(uint32_t(g));
          }
        }
      }
      if (size.empty()) continue;
      const double most = *std::max_element(size.begin(), size.end());
      for (size_t f = 0; f < F; ++f)
        if (isle[f] >= 0 && beside[size_t(isle[f])] && size[size_t(isle[f])] < std::min(most, all * 0.04)) r.goes[f] = !side;
    }
  double gone = 0;
  for (size_t f = 0; f < F; ++f) r.gone += r.goes[f], gone += r.goes[f] ? q[f].area : 0;
  if (gone < all * 0.02) {
    r.goes.assign(F, 0), r.gone = 0;
    return none();
  }
  r.wall = *wall, r.share = gone / all;
  return r;
}

Manifold solidOf(const Mesh& m) {
  manifold::MeshGL64 gl;
  gl.numProp = 3;
  gl.vertProperties.assign(m.pos.begin(), m.pos.end());
  gl.triVerts.assign(m.idx.begin(), m.idx.end());
  gl = gl.Merge();
  const Manifold s(gl);
  return s.Status() == Manifold::Error::NoError ? s : Manifold();
}
Mesh meshOf(const Manifold& m) {
  const manifold::MeshGL64 g = m.GetMeshGL64();
  std::vector<uint64_t> to(g.NumVert());
  for (size_t v = 0; v < to.size(); ++v) to[v] = v;
  for (size_t i = 0; i < g.mergeFromVert.size(); ++i) to[g.mergeFromVert[i]] = g.mergeToVert[i];
  Mesh r;
  std::vector<uint32_t> id(to.size(), 0);
  for (size_t v = 0; v < to.size(); ++v) {
    while (to[to[v]] != to[v]) to[v] = to[to[v]];
    if (to[v] != v) continue;
    id[v] = uint32_t(r.vertexCount());
    for (size_t k = 0; k < 3; ++k) r.pos.push_back(float(g.vertProperties[v * g.numProp + k]));
  }
  for (uint64_t v : g.triVerts) r.idx.push_back(id[to[v]]);
  return r;
}

/**
 * A window shut by a skin stretched over its edge, as a soap film is. (A patch that goes on the way its
 * rim goes would follow the edge of the window into the car.) Seen square on, the opening is filled with
 * points and good triangles; then each point goes where the points round it pull it. An edge that crosses
 * itself, seen square on, is drawn smoother first, and at last as a circle: that only says which point
 * lies beside which. False: too small an edge to stretch anything over.
 */
bool film(std::vector<double>& pos, std::vector<uint32_t>& tri, const std::vector<uint32_t>& loop) {
  using V = std::array<double, 3>;
  const size_t n = loop.size();
  if (n < 9) return false;
  const auto at = [&](size_t i) { return V{pos[size_t(loop[i]) * 3], pos[size_t(loop[i]) * 3 + 1], pos[size_t(loop[i]) * 3 + 2]}; };
  V c{0, 0, 0}, a{0, 0, 0};
  for (size_t i = 0; i < n; ++i) {
    const V u = at(i), w = at((i + 1) % n);
    for (size_t k = 0; k < 3; ++k) c[k] += u[k] / double(n);
    a[0] += (u[1] - w[1]) * (u[2] + w[2]), a[1] += (u[2] - w[2]) * (u[0] + w[0]), a[2] += (u[0] - w[0]) * (u[1] + w[1]);
  }
  const double l = std::hypot(a[0], a[1], a[2]);
  if (!(l > 0)) return false;
  for (double& x : a) x /= l;
  V u = std::fabs(a[0]) < 0.6 ? V{0, a[2], -a[1]} : V{-a[2], 0, a[0]};
  const double ul = std::hypot(u[0], u[1], u[2]);
  for (double& x : u) x /= ul;
  const V v{a[1] * u[2] - a[2] * u[1], a[2] * u[0] - a[0] * u[2], a[0] * u[1] - a[1] * u[0]};
  // Seen square on: x and y in p. Where each point really is: real.
  std::vector<std::array<double, 2>> p;
  std::vector<V> real;
  for (size_t i = 0; i < n; ++i) {
    const V q = at(i), d{q[0] - c[0], q[1] - c[1], q[2] - c[2]};
    p.push_back({d[0] * u[0] + d[1] * u[1] + d[2] * u[2], d[0] * v[0] + d[1] * v[1] + d[2] * v[2]});
    real.push_back(q);
  }
  const auto turn = [&](uint32_t i, uint32_t j, uint32_t k) { return (p[j][0] - p[i][0]) * (p[k][1] - p[i][1]) - (p[j][1] - p[i][1]) * (p[k][0] - p[i][0]); };
  std::vector<std::array<uint32_t, 3>> T;
  const auto fits = [&] {
    T.clear();
    manifold::SimplePolygon line;
    double whole = 0, sum = 0;
    for (size_t i = 0; i < n; ++i) line.push_back({p[i][0], p[i][1]}), whole += (p[i][0] * p[(i + 1) % n][1] - p[(i + 1) % n][0] * p[i][1]) / 2;
    try {
      for (const auto& t : manifold::Triangulate({line}, 1e-9)) {
        T.push_back({uint32_t(t[0]), uint32_t(t[1]), uint32_t(t[2])});
        const double s = turn(T.back()[0], T.back()[1], T.back()[2]);
        if (s < -1e-9 * l) return false;
        sum += s / 2;
      }
    } catch (...) { return false; }
    return T.size() == n - 2 && std::fabs(sum - whole) < 1e-6 * l;
  };
  bool good = fits();
  for (int k = 0, done = 0; !good && k < 6; ++k) {
    for (const int to = 2 << (2 * k); done < to; ++done) {
      const auto was = p;
      for (size_t i = 0; i < n; ++i)
        for (size_t c2 = 0; c2 < 2; ++c2) p[i][c2] = (was[(i + n - 1) % n][c2] + 2 * was[i][c2] + was[(i + 1) % n][c2]) / 4;
    }
    good = fits();
  }
  if (!good) {
    std::vector<double> run(n + 1, 0);
    for (size_t i = 0; i < n; ++i) {
      const V &q = real[i], &w = real[(i + 1) % n];
      run[i + 1] = run[i] + std::hypot(q[0] - w[0], q[1] - w[1], q[2] - w[2]) + 1e-6;
    }
    for (size_t i = 0; i < n; ++i) {
      const double r = run[n] / 6.283185307, w = 6.283185307 * run[i] / run[n];
      p[i] = {r * std::cos(w), r * std::sin(w)};
    }
    if (!fits()) return false;
  }

  // Neighbours over each edge (edge k: from corner k to the next), kept while triangles are split and turned.
  std::vector<std::array<int32_t, 3>> N(T.size(), {-1, -1, -1});
  {
    std::map<std::pair<uint32_t, uint32_t>, int32_t> open;
    for (size_t t = 0; t < T.size(); ++t)
      for (size_t k = 0; k < 3; ++k) open[{T[t][k], T[t][(k + 1) % 3]}] = int32_t(t);
    for (size_t t = 0; t < T.size(); ++t)
      for (size_t k = 0; k < 3; ++k)
        if (const auto it = open.find({T[t][(k + 1) % 3], T[t][k]}); it != open.end()) N[t][k] = it->second;
  }
  const auto edgeTo = [&](int32_t t, int32_t to) { return N[size_t(t)][0] == to ? 0 : N[size_t(t)][1] == to ? 1 : 2; };
  const auto relink = [&](int32_t t, int32_t was, int32_t now) {
    if (t >= 0) N[size_t(t)][size_t(edgeTo(t, was))] = now;
  };
  // An edge is turned when the corner across lies in the circle round the triangle.
  std::vector<std::pair<int32_t, uint32_t>> doubt;
  const auto settle = [&] {
    for (size_t left = 200 * (T.size() + 100); !doubt.empty() && left > 0; --left) {
      const auto [t, k] = doubt.back();
      doubt.pop_back();
      const int32_t o = N[size_t(t)][k];
      if (o < 0) continue;
      const size_t j = size_t(edgeTo(o, t));
      const uint32_t A = T[size_t(t)][k], B = T[size_t(t)][(k + 1) % 3], C = T[size_t(t)][(k + 2) % 3], D = T[size_t(o)][(j + 2) % 3];
      const double ax = p[A][0] - p[D][0], ay = p[A][1] - p[D][1], bx = p[B][0] - p[D][0], by = p[B][1] - p[D][1], cx = p[C][0] - p[D][0], cy = p[C][1] - p[D][1];
      const double in = (ax * ax + ay * ay) * (bx * cy - cx * by) - (bx * bx + by * by) * (ax * cy - cx * ay) + (cx * cx + cy * cy) * (ax * by - bx * ay);
      const double size = ax * ax + ay * ay + bx * bx + by * by + cx * cx + cy * cy;
      if (!(in > 1e-9 * size * size) || turn(A, D, C) <= 1e-12 || turn(D, B, C) <= 1e-12) continue;
      const int32_t tb = N[size_t(t)][(k + 1) % 3], tc = N[size_t(t)][(k + 2) % 3], oa = N[size_t(o)][(j + 1) % 3], ob = N[size_t(o)][(j + 2) % 3];
      T[size_t(t)] = {A, D, C}, N[size_t(t)] = {oa, o, tc};
      T[size_t(o)] = {D, B, C}, N[size_t(o)] = {ob, tb, t};
      relink(oa, o, t), relink(tb, t, o);
      doubt.insert(doubt.end(), {{t, 0u}, {t, 2u}, {o, 0u}, {o, 1u}});
    }
    doubt.clear();
  };
  for (size_t t = 0; t < T.size(); ++t)
    for (uint32_t k = 0; k < 3; ++k) doubt.push_back({int32_t(t), k});
  settle();
  // Points inside, on a grid of triangles.
  double x0 = INFINITY, x1 = -INFINITY, y0 = INFINITY, y1 = -INFINITY;
  for (const auto& q : p) x0 = std::min(x0, q[0]), x1 = std::max(x1, q[0]), y0 = std::min(y0, q[1]), y1 = std::max(y1, q[1]);
  const double step = std::max(0.4, std::sqrt(l / 2) / 28), rise = step * 0.866;
  int row = 0;
  size_t last = 0;
  for (double y = y0 + rise / 2; y < y1; y += rise, ++row)
    for (double x = x0 + (row % 2 ? step : step / 2); x < x1; x += step) {
      bool near = false;
      for (size_t i = 0; i < n && !near; ++i) near = std::hypot(p[i][0] - x, p[i][1] - y) < step * 0.6;
      if (near) continue;
      // (Walked to from the last one; looked for everywhere when the walk ends at the edge.)
      const auto inside = [&](size_t t) {
        for (size_t k = 0; k < 3; ++k) {
          const auto &q = p[T[t][k]], &r = p[T[t][(k + 1) % 3]];
          if ((r[0] - q[0]) * (y - q[1]) - (r[1] - q[1]) * (x - q[0]) <= 1e-9) return int(k);
        }
        return -1;
      };
      int out = inside(last);
      for (int tries = 0; out >= 0 && tries < 400 && N[last][size_t(out)] >= 0; ++tries) last = size_t(N[last][size_t(out)]), out = inside(last);
      if (out >= 0) {
        size_t t = 0;
        while (t < T.size() && inside(t) >= 0) ++t;
        if (t == T.size()) continue;
        last = t;
      }
      const uint32_t m = uint32_t(p.size());
      p.push_back({x, y}), real.push_back(c);
      const auto [A, B, C] = T[last];
      const auto [ab, bc, ca] = N[last];
      const int32_t t0 = int32_t(last), t1 = int32_t(T.size()), t2 = t1 + 1;
      T[last] = {A, B, m}, N[last] = {ab, t1, t2};
      T.push_back({B, C, m}), N.push_back({bc, t2, t0});
      T.push_back({C, A, m}), N.push_back({ca, t0, t1});
      relink(bc, t0, t1), relink(ca, t0, t2);
      doubt.insert(doubt.end(), {{t0, 0u}, {t1, 0u}, {t2, 0u}});
      settle();
    }
  // Where they go: a stretched skin.
  std::vector<std::vector<std::pair<uint32_t, double>>> pull(p.size());
  for (const auto& t : T)
    for (size_t k = 0; k < 3; ++k) {
      const uint32_t A = t[k], B = t[(k + 1) % 3], C = t[(k + 2) % 3];
      const double dot = (p[A][0] - p[C][0]) * (p[B][0] - p[C][0]) + (p[A][1] - p[C][1]) * (p[B][1] - p[C][1]);
      const double w = std::clamp(dot / std::max(turn(A, B, C), 1e-12), 0.02, 20.0);
      pull[A].push_back({B, w}), pull[B].push_back({A, w});
    }
  for (int pass = 0; pass < 2000; ++pass) {
    double most = 0;
    for (size_t i = n; i < p.size(); ++i) {
      V sum{0, 0, 0};
      double w = 0;
      for (const auto& [j, x] : pull[i]) {
        for (size_t k = 0; k < 3; ++k) sum[k] += x * real[j][k];
        w += x;
      }
      for (size_t k = 0; k < 3; ++k) {
        const double by = 1.6 * (sum[k] / w - real[i][k]);
        real[i][k] += by, most = std::max(most, std::fabs(by));
      }
    }
    if (most < 1e-5) break;
  }
  const uint32_t first = uint32_t(pos.size() / 3);
  for (size_t i = n; i < p.size(); ++i) pos.insert(pos.end(), real[i].begin(), real[i].end());
  const auto id = [&](uint32_t i) { return i < n ? loop[i] : first + i - uint32_t(n); };
  for (const auto& t : T) tri.insert(tri.end(), {id(t[0]), id(t[1]), id(t[2])});
  return true;
}

/** Is this the underside: a long edge that looks down and reaches to the bottom of the car? */
bool isUnderside(const std::vector<double>& pos, const std::vector<uint32_t>& loop, double lowest, double diag) {
  double a[3] = {0, 0, 0}, length = 0, low = INFINITY;
  for (size_t i = 0; i < loop.size(); ++i) {
    const double *u = &pos[size_t(loop[i]) * 3], *w = &pos[size_t(loop[(i + 1) % loop.size()]) * 3];
    a[0] += (u[1] - w[1]) * (u[2] + w[2]), a[1] += (u[2] - w[2]) * (u[0] + w[0]), a[2] += (u[0] - w[0]) * (u[1] + w[1]);
    length += std::hypot(w[0] - u[0], w[1] - u[1], w[2] - u[2]);
    low = std::min(low, u[2]);
  }
  return a[2] < -0.5 * std::hypot(a[0], a[1], a[2]) && length > diag * 0.04 && low - lowest < diag * 0.02;
}

/** Do two triangles, seen from above, lie over each other by more than a hair? */
bool overlap(const std::array<std::array<double, 2>, 3>& s, const std::array<std::array<double, 2>, 3>& o) {
  for (int turn = 0; turn < 2; ++turn) {
    const auto &a = turn ? o : s, &b = turn ? s : o;
    for (size_t k = 0; k < 3; ++k) {
      const auto &u = a[k], &w = a[(k + 1) % 3];
      const double x = w[0] - u[0], y = w[1] - u[1], l = std::hypot(x, y);
      bool apart = true;
      for (size_t i = 0; i < 3 && apart; ++i) apart = x * (b[i][1] - u[1]) - y * (b[i][0] - u[0]) <= 1e-5 * l;
      if (apart) return false;
    }
  }
  return true;
}

/**
 * What lies between the skin over the underside and the ground: straight down from the skin to the lowest
 * point of its edge, flat there. A body of its own, joined on after. (Walls that were part of the car's
 * surface ran through a bumper or a lip that comes in further below its edge.)
 *
 * Seen from above that edge crosses itself where an arch stands out over the sill, so it cannot be filled as
 * one outline: that gave a floor as thin as nothing sticking out beside the sills. Each triangle of the skin
 * goes down by itself instead. Those that lie beside each other from above are taken as one piece, the few that
 * lie over another one are joined on, and what is at the ground already gets nothing.
 */
Manifold plinth(const std::vector<double>& pos, const std::vector<uint32_t>& loop, const std::vector<uint32_t>& skin) {
  using P2 = std::array<double, 2>;
  double low = INFINITY;
  for (uint32_t v : loop) low = std::min(low, pos[size_t(v) * 3 + 2]);
  const auto ground = [&](uint32_t v) { return pos[size_t(v) * 3 + 2] - low < 1e-4; };
  struct Tri {
    std::array<uint32_t, 3> v;  // anticlockwise from above
    std::array<P2, 3> p;
    double area;
  };
  std::vector<Tri> all;
  P2 lo{INFINITY, INFINITY}, hi{-INFINITY, -INFINITY};
  for (size_t f = 0; f + 2 < skin.size(); f += 3) {
    Tri t{{skin[f], skin[f + 2], skin[f + 1]}, {}, 0};
    if (ground(t.v[0]) && ground(t.v[1]) && ground(t.v[2])) continue;
    for (size_t k = 0; k < 3; ++k) t.p[k] = {double(float(pos[size_t(t.v[k]) * 3])), double(float(pos[size_t(t.v[k]) * 3 + 1]))};
    t.area = ((t.p[1][0] - t.p[0][0]) * (t.p[2][1] - t.p[0][1]) - (t.p[1][1] - t.p[0][1]) * (t.p[2][0] - t.p[0][0])) / 2;
    if (t.area < 1e-7) continue;  // (it stands upright, or looks up where the skin folds back under itself)
    for (const P2& q : t.p)
      for (size_t c = 0; c < 2; ++c) lo[c] = std::min(lo[c], q[c]), hi[c] = std::max(hi[c], q[c]);
    all.push_back(t);
  }
  if (all.empty()) return Manifold();
  std::stable_sort(all.begin(), all.end(), [](const Tri& a, const Tri& b) { return a.area > b.area; });
  constexpr size_t kCells = 80;
  std::vector<std::vector<uint32_t>> grid(kCells * kCells);
  const auto cell = [&](double v, size_t c) { return size_t(std::clamp((v - lo[c]) / std::max(hi[c] - lo[c], 1e-9) * double(kCells), 0.0, double(kCells - 1))); };
  std::vector<uint32_t> flat, over;
  for (uint32_t i = 0; i < all.size(); ++i) {
    const Tri& t = all[i];
    const auto [x0, x1] = std::minmax({t.p[0][0], t.p[1][0], t.p[2][0]});
    const auto [y0, y1] = std::minmax({t.p[0][1], t.p[1][1], t.p[2][1]});
    const size_t cx0 = cell(x0, 0), cx1 = cell(x1, 0), cy0 = cell(y0, 1), cy1 = cell(y1, 1);
    bool on = false;
    for (size_t x = cx0; x <= cx1 && !on; ++x)
      for (size_t y = cy0; y <= cy1 && !on; ++y)
        for (uint32_t j : grid[x * kCells + y])
          if (overlap(t.p, all[j].p)) {
            on = true;
            break;
          }
    (on ? over : flat).push_back(i);
    if (on) continue;
    for (size_t x = cx0; x <= cx1; ++x)
      for (size_t y = cy0; y <= cy1; ++y) grid[x * kCells + y].push_back(i);
  }
  // These triangles, walls down from their edge, and the same triangles at the ground.
  const auto down = [&](const std::vector<uint32_t>& list) {
    Mesh m;
    std::map<uint32_t, std::array<uint32_t, 2>> id;
    const auto at = [&](uint32_t v) {
      const auto [it, fresh] = id.try_emplace(v);
      if (fresh) {
        const uint32_t n = uint32_t(m.vertexCount());
        const float x = float(pos[size_t(v) * 3]), y = float(pos[size_t(v) * 3 + 1]);
        it->second = {n, ground(v) ? n : n + 1};
        m.pos.insert(m.pos.end(), {x, y, ground(v) ? float(low) : float(pos[size_t(v) * 3 + 2])});
        if (!ground(v)) m.pos.insert(m.pos.end(), {x, y, float(low)});
      }
      return it->second;
    };
    const auto add = [&](uint32_t x, uint32_t y, uint32_t z) {
      if (x != y && y != z && x != z) m.idx.insert(m.idx.end(), {x, y, z});
    };
    std::map<std::pair<uint32_t, uint32_t>, int> sides;
    for (uint32_t i : list) {
      const auto& v = all[i].v;
      const auto a = at(v[0]), b = at(v[1]), c = at(v[2]);
      add(a[0], b[0], c[0]), add(a[1], c[1], b[1]);
      for (size_t k = 0; k < 3; ++k) ++sides[{v[k], v[(k + 1) % 3]}];
    }
    for (const auto& [e, n] : sides) {
      if (sides.count({e.second, e.first})) continue;
      const auto a = at(e.first), b = at(e.second);
      add(a[0], a[1], b[1]), add(a[0], b[1], b[0]);
    }
    return solidOf(splitTouching(m.pos, m.idx, pairEdges(m.idx, m.vertexCount(), &m.pos).twins).mesh);
  };
  std::vector<Manifold> l;
  if (Manifold one = down(flat); !one.IsEmpty()) l.push_back(std::move(one));
  else over.insert(over.end(), flat.begin(), flat.end());
  for (uint32_t i : over)
    if (Manifold one = down({i}); !one.IsEmpty()) l.push_back(std::move(one));
  return l.empty() ? Manifold() : l.size() == 1 ? l[0] : Manifold::BatchBoolean(l, manifold::OpType::Add);
}

}  // namespace

/** For the panel: which triangles Make solid takes away (one byte each), how many, the wall, and their share of the area. Or why it cannot. */
QueryOut solidPreview(const Mesh& mesh, const nlohmann::json&) {
  const auto twins = pairEdges(mesh.idx, mesh.vertexCount(), &mesh.pos).twins;
  const bool closed = std::none_of(twins.begin(), twins.end(), [](int32_t t) { return t < 0; });
  try {
    const Inside r = insideOf(mesh, twins, closed);
    QueryOut out;
    out.value = {{"wall", r.wall}, {"gone", r.gone}, {"share", r.share}};
    out.buffers.push_back(bufferOf(r.goes));
    return out;
  } catch (const StepError& e) {
    return {{{"error", e.what()}}, {}};
  }
}

/**
 * Make solid. params.bottom: a height to cut the underside off flat at (left out: closed at the lowest
 * point of its edge). info.how: exact, or rebuilt when the closed surface was too torn to be a solid as
 * it stood. (Tape has nothing to keep here: the outside stays as it is.)
 */
StepOut applyMakeSolid(const Mesh& given, const nlohmann::json& params, const Tape&) {
  const bool flat = params.contains("bottom") && !params["bottom"].is_null();
  const double bottom = flat ? (params["bottom"].is_number() ? params["bottom"].get<double>() : NAN) : 0;
  if (flat && !std::isfinite(bottom)) throw StepError("Enter the height of the flat bottom.");
  Mesh mesh = given;
  const Bounds box = boundsOf(mesh.pos);
  if (flat && bottom >= box.max[2]) throw StepError("The flat bottom is above the car: lower it.");
  const double diag = sizeOf(mesh);
  std::vector<int32_t> twins = pairEdges(mesh.idx, mesh.vertexCount(), &mesh.pos).twins;
  const bool closed = std::none_of(twins.begin(), twins.end(), [](int32_t t) { return t < 0; });
  // A body that is inside out is turned first.
  bool turned = false;
  {
    std::vector<uint32_t> all(mesh.faceCount());
    for (uint32_t f = 0; f < all.size(); ++f) all[f] = f;
    if (insideOut(mesh.pos, mesh.idx, all, closed, RayCaster(mesh.pos, mesh.idx), diag * 1e-5)) {
      turned = true;
      for (size_t f = 0; f < mesh.idx.size(); f += 3) std::swap(mesh.idx[f + 1], mesh.idx[f + 2]);
      twins = pairEdges(mesh.idx, mesh.vertexCount(), &mesh.pos).twins;
    }
  }
  const Inside in = insideOf(mesh, twins, closed);
  std::vector<uint32_t> keep;
  for (size_t f = 0; f < mesh.faceCount(); ++f)
    if (!in.goes[f]) keep.insert(keep.end(), {mesh.idx[f * 3], mesh.idx[f * 3 + 1], mesh.idx[f * 3 + 2]});
  // Openings that touch at one corner each get a corner of their own.
  Mesh shell = splitTouching(mesh.pos, keep, pairEdges(keep, mesh.vertexCount(), &mesh.pos).twins).mesh;
  std::vector<double> pos(shell.pos.begin(), shell.pos.end());
  const size_t own = shell.idx.size();
  std::vector<Manifold> more;
  size_t shutCount = 0;
  for (int round = 0; round < 4; ++round) {
    // (After the first round only small gaps are left, where an outline folds back on itself.)
    const auto loops = boundaryLoops(shell.idx, pairEdges(shell.idx, shell.vertexCount(), &shell.pos).twins);
    if (loops.empty()) break;
    std::vector<uint32_t> add;
    for (const auto& loop : loops) {
      shutCount += !round && loopArea(pos, loop) > diag * diag * 2e-9;
      std::vector<uint32_t> skin;
      if (round || !film(pos, skin, loop))
        for (const Face& t : fillLoop(pos, loop, FillMode::Flat)) skin.insert(skin.end(), {t[0], t[1], t[2]});
      add.insert(add.end(), skin.begin(), skin.end());
      if (isUnderside(pos, loop, box.min[2], diag)) more.push_back(plinth(pos, loop, skin));
    }
    shell.idx.insert(shell.idx.end(), add.begin(), add.end());
    shell.pos.assign(pos.begin(), pos.end());
    stopPoint();
  }
  std::string how = "exact";
  Manifold solid;
  // The body as it is, and what fills it: the room between its inside and the skins over its openings. A
  // skin that runs through a slim pillar somewhere is then of no consequence.
  if (in.gone) {
    Mesh room{shell.pos, {shell.idx.begin() + int64_t(own), shell.idx.end()}};
    const uint32_t base = uint32_t(room.vertexCount());
    room.pos.insert(room.pos.end(), mesh.pos.begin(), mesh.pos.end());
    for (size_t f = 0; f < mesh.faceCount(); ++f)
      if (in.goes[f]) room.idx.insert(room.idx.end(), {base + mesh.idx[f * 3], base + mesh.idx[f * 3 + 2], base + mesh.idx[f * 3 + 1]});
    const auto made = [](const Mesh& m) {
      const Manifold s = solidOf(m);
      if (!s.IsEmpty()) return s;
      const work::Body b = work::bodyOf(m);  // (with a lid on every gap)
      return b.ok() ? b.solid : Manifold();
    };
    const Manifold body = made(compact(mesh.pos, mesh.idx).mesh), fill = made(compact(room.pos, room.idx).mesh);
    if (!body.IsEmpty() && !fill.IsEmpty() && fill.Volume() > 0) solid = body + fill;
    // (Much less than the outside holds: a room was left in it. Then the closed outside alone is the solid.)
    std::vector<uint32_t> every(shell.faceCount());
    for (uint32_t f = 0; f < every.size(); ++f) every[f] = f;
    if (!solid.IsEmpty() && solid.Volume() < 0.9 * signedVolume(shell.pos, shell.idx, every)) solid = Manifold();
  }
  if (solid.IsEmpty()) {
    solid = solidOf(shell);
    if (solid.IsEmpty() || solid.Volume() <= 0) {
      // (Edges with more than two triangles, a fold turned over: the core knows what to do with most of those.)
      const work::Body b = work::bodyOf(shell);
      if (b.ok()) solid = b.solid;
      else {
        how = "rebuilt";
        solid = solidOf(applyRebuild(shell, {{"snap", true}, {"thin", 0.0}, {"cell", std::clamp(diag / 800, 0.04, 0.3)}}, {}).mesh);
      }
    }
  }
  if (solid.IsEmpty() || solid.Volume() <= 0) throw StepError("This body could not be closed into one solid. Close its openings with Repair first, or use Rebuild.");
  if (!more.empty()) {
    more.push_back(solid);
    solid = Manifold::BatchBoolean(more, manifold::OpType::Add);
  }
  stopPoint();
  if (flat && bottom > box.min[2]) solid = solid.TrimByPlane(vec3(0, 0, 1), bottom);
  // Loose parts inside it (seats, a dashboard) are taken up into it, crumbs go.
  std::vector<Manifold> body;
  for (const Manifold& p : solid.Decompose())
    if (std::fabs(p.Volume()) >= 0.5) body.push_back(p);
  if (body.empty()) throw StepError("Nothing solid is left of this body.");
  solid = body.size() > 1 ? Manifold::BatchBoolean(body, manifold::OpType::Add) : body[0];
  StepOut out;
  out.mesh = meshOf(solid);
  // Air shut in (behind a dashboard) is filled: its surface goes. So do crumbs that hold on by one corner.
  size_t air = 0, left = 0;
  {
    const Parts ps = partsOf(out.mesh.faceCount(), pairEdges(out.mesh.idx, out.mesh.vertexCount(), &out.mesh.pos).twins);
    std::vector<std::vector<uint32_t>> faces(ps.sizes.size());
    for (size_t f = 0; f < ps.part.size(); ++f) faces[size_t(ps.part[f])].push_back(uint32_t(f));
    std::vector<double> v;
    for (const auto& l : faces) v.push_back(signedVolume(out.mesh.pos, out.mesh.idx, l));
    const double most = *std::max_element(v.begin(), v.end());
    std::vector<uint32_t> stay;
    for (size_t k = 0; k < faces.size(); ++k) {
      if (v[k] < std::max(0.5, most * 0.002)) {
        air += v[k] < -0.5;
        continue;
      }
      ++left;
      for (uint32_t f : faces[k]) stay.insert(stay.end(), {out.mesh.idx[f * 3], out.mesh.idx[f * 3 + 1], out.mesh.idx[f * 3 + 2]});
    }
    out.mesh = compact(out.mesh.pos, stay).mesh;
  }
  const size_t came = partsOf(mesh.faceCount(), twins).sizes.size(), inside = came > left ? came - left : 0;
  out.info = {{"removed", in.gone}, {"wall", in.wall}, {"closed", shutCount}, {"inside", inside}, {"pocketsFilled", air}, {"how", how}};
  if (turned) out.info["turned"] = true;
  return out;
}

}  // namespace anvil
