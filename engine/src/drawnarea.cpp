// The area the user drew, on the body as it is now (drawnarea.h).
//
//   field      how far a place lies inside of what was drawn: round a stroke of the brush, or inside a
//              line as it was seen. Where it is 0 the area ends.
//   sight      what he could see: a triangle that looks at him, with nothing in between. A line on the
//              bonnet does not reach the floor under it.
//   along      small things inside that he could not see go along: the side of a groove, the bonnet under
//              a wiper. They hang on to what he saw. The floor under the bonnet does not.
//   sheet      the body's triangles, halved where the field bends (the corner of a rectangle, a round)
//              and then cut along the line. New corners lie on the old edges, and both triangles at an
//              edge get the same one, so the body stays as closed as it was. Nothing else is touched.
#include "drawnarea.h"

#include <algorithm>
#include <cmath>
#include <map>
#include <string>
#include <unordered_map>

#include <tbb/parallel_for.h>

#include "bvh.h"
#include "rays.h"
#include "skins.h"
#include "stopjob.h"

namespace anvil {
namespace drawn {

namespace {

using manifold::vec2;
using nlohmann::json;

constexpr double kFar = std::numeric_limits<double>::infinity();
constexpr double kOff = 0.03;    // mm: how far the outline may lie off the line that was drawn
constexpr double kLeast = 0.1;   // mm: no edge is halved below this
constexpr double kShade = 1.5;   // mm: how finely the edge of a shadow is followed on large triangles
const char* const kGone = "The area does not lie on the body any more, because an earlier step changed it there. Remove this step and select the area again.";
const char* const kDamaged = "The area is damaged. Remove the step and select the area again.";

double dot(const V3& a, const V3& b) { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; }
V3 cross(const V3& a, const V3& b) { return {a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]}; }
V3 plus(const V3& a, const V3& b, double k = 1) { return {a[0] + b[0] * k, a[1] + b[1] * k, a[2] + b[2] * k}; }
V3 times(const V3& a, double k) { return {a[0] * k, a[1] * k, a[2] * k}; }
double length(const V3& a) { return std::sqrt(dot(a, a)); }
V3 unit(const V3& a) {
  const double l = length(a);
  return l > 0 ? times(a, 1 / l) : V3{0, 0, 0};
}
uint64_t edgeKey(uint32_t a, uint32_t b) { return a < b ? uint64_t(a) << 32 | b : uint64_t(b) << 32 | a; }
V3 cornerOf(const Mesh& m, uint32_t v) { return {m.pos[size_t(v) * 3], m.pos[size_t(v) * 3 + 1], m.pos[size_t(v) * 3 + 2]}; }
std::array<V3, 3> triangleOf(const Mesh& m, size_t f) { return {cornerOf(m, m.idx[f * 3]), cornerOf(m, m.idx[f * 3 + 1]), cornerOf(m, m.idx[f * 3 + 2])}; }
V3 facingOf(const std::array<V3, 3>& t) { return cross(plus(t[1], t[0], -1), plus(t[2], t[0], -1)); }
V3 middleOf(const std::array<V3, 3>& t) { return times(plus(plus(t[0], t[1]), t[2]), 1.0 / 3); }

/** Is the body inside out? (Of an open one the volume depends on where it is measured from: only when it is less than nothing from everywhere. A bonnet by itself is not.) */
bool turnedIn(const Mesh& m) {
  if (m.pos.empty()) return false;
  double v = 0;
  const V3 o = cornerOf(m, 0);
  V3 way{0, 0, 0}, lo{0, 0, 0}, hi{0, 0, 0};
  for (size_t f = 0; f < m.faceCount(); ++f) {
    const auto t = triangleOf(m, f);
    v += dot(plus(t[0], o, -1), cross(plus(t[1], o, -1), plus(t[2], o, -1)));
    way = plus(way, facingOf(t));
    for (const V3& p : t)
      for (size_t k = 0; k < 3; ++k) lo[k] = std::min(lo[k], p[k] - o[k]), hi[k] = std::max(hi[k], p[k] - o[k]);
  }
  for (size_t k = 0; k < 3; ++k) v -= std::min(lo[k] * way[k], hi[k] * way[k]);
  return v < 0;
}

double num(const json& p, const char* key, double otherwise) {
  const auto it = p.find(key);
  return it != p.end() && it->is_number() && std::isfinite(it->get<double>()) ? it->get<double>() : otherwise;
}
bool yes(const json& p, const char* key) {
  const auto it = p.find(key);
  return it != p.end() && it->is_boolean() && it->get<bool>();
}
/** Places, three numbers each; none when it is not that. */
std::vector<V3> places(const json& m, const char* key) {
  std::vector<V3> out;
  const auto v = m.find(key);
  if (v == m.end() || !v->is_array() || v->size() % 3 || !std::all_of(v->begin(), v->end(), [](const json& n) { return n.is_number() && std::isfinite(n.get<double>()); })) return out;
  for (size_t i = 0; i + 2 < v->size(); i += 3) out.push_back({(*v)[i].get<double>(), (*v)[i + 1].get<double>(), (*v)[i + 2].get<double>()});
  return out;
}

/** A stroke or a line, ready to be asked. False: it is damaged. */
bool markOf(const json& m, Mark& k) {
  k.r = num(m, "r", 0), k.off = yes(m, "off"), k.both = yes(m, "both"), k.at = places(m, k.r > 0 ? "at" : "line");
  const std::vector<V3> view = places(m, "view"), eye = places(m, "eye");
  if (view.size() != 1 || !(length(view[0]) > 0) || k.at.size() < (k.r > 0 ? 1u : 3u)) return false;
  k.view = unit(view[0]), k.near1 = eye.size() == 1;
  if (k.near1) k.eye = eye[0];
  k.u = unit(cross(std::fabs(k.view[2]) < 0.9 ? V3{0, 0, 1} : V3{1, 0, 0}, k.view)), k.v = cross(k.view, k.u);
  if (const auto c = m.find("clip"); c != m.end()) {
    if (!c->is_array() || c->size() != 4 || !std::all_of(c->begin(), c->end(), [](const json& n) { return n.is_number() && std::isfinite(n.get<double>()); })) return false;
    k.cut = true, k.over = {(*c)[0].get<double>(), (*c)[1].get<double>(), (*c)[2].get<double>()}, k.from = (*c)[3].get<double>();
  }
  if (k.r > 0) return true;
  k.lo = {kFar, kFar}, k.hi = {-kFar, -kFar};
  for (const V3& p : k.at) {
    const vec2 q(dot(plus(p, k.at[0], -1), k.u), dot(plus(p, k.at[0], -1), k.v));
    k.flat.push_back(q);
    k.lo = {std::min(k.lo.x, q.x), std::min(k.lo.y, q.y)}, k.hi = {std::max(k.hi.x, q.x), std::max(k.hi.y, q.y)};
  }
  return true;
}
/** The same on the other side of the car. */
Mark acrossOf(Mark k) {
  for (V3& p : k.at) p[1] = -p[1];
  for (V3* p : {&k.view, &k.eye, &k.u, &k.v, &k.over}) (*p)[1] = -(*p)[1];
  return k;
}

/** Looks from a place to the eye. */
class Sight {
 public:
  explicit Sight(const Mesh& m) : m_(m), cast_(m.pos, m.idx) {}
  /** The way from a place to the eye that made this mark. */
  static V3 back(const Mark& k, const V3& p) { return k.near1 ? unit(plus(k.eye, p, -1)) : times(k.view, -1); }
  /** Nothing in between? n: out of the surface there. */
  bool clear(const Mark& k, const V3& p, const V3& n) const {
    const V3 d = back(k, p);
    V3 o = plus(plus(p, n, 0.03), d, 0.03);
    double far = k.near1 ? length(plus(k.eye, o, -1)) : kFar;
    for (int i = 0; i < 60; ++i) {
      const RayCaster::Hit h = cast_.firstHit(o, d);
      if (h.face < 0 || h.t >= far) return true;
      const V3 q = plus(o, d, h.t);
      if (!k.cut || dot(k.over, q) + k.from >= 0) return false;
      o = plus(q, d, 1e-4), far -= h.t + 1e-4;  // (what the cut view leaves out hides nothing)
    }
    return false;
  }
  const RayCaster& cast() const { return cast_; }

 private:
  const Mesh& m_;
  RayCaster cast_;
};

/** Places over a triangle, for asking what it is as a whole: its middle and near its corners, on a large one also between those. */
std::vector<V3> askedAt(const std::array<V3, 3>& t, double wide) {
  const V3 c = middleOf(t);
  std::vector<V3> all{c};
  const double k = wide > kShade ? 0.85 : 0.6;
  for (size_t i = 0; i < 3; ++i) all.push_back(plus(c, plus(t[i], c, -1), k));
  if (wide > kShade)
    for (size_t i = 0; i < 3; ++i) all.push_back(plus(c, plus(times(plus(t[i], t[(i + 1) % 3]), 0.5), c, -1), k));
  return all;
}
double widest(const std::array<V3, 3>& t) { return std::max({length(plus(t[0], t[1], -1)), length(plus(t[1], t[2], -1)), length(plus(t[2], t[0], -1))}); }

/**
 * Of what he could not see, the bits that go along with what he saw round them. list: the triangles in question, seen: which of
 * those he saw, in: how far a place lies inside. same: one number for each place, as corners there may be double.
 */
std::vector<uint8_t> goAlong(const Mesh& m, const std::vector<uint32_t>& same, const std::vector<uint32_t>& list, const std::vector<uint8_t>& seen, const std::function<double(const V3&)>& in) {
  const size_t N = list.size();
  std::vector<uint8_t> out(N, 0);
  if (std::all_of(seen.begin(), seen.end(), [](uint8_t s) { return s != 0; })) return out;
  // How much of an edge, and of a triangle, lies inside.
  const auto edgeIn = [&](const V3& a, const V3& b) {
    const double l = length(plus(b, a, -1));
    const int n = std::clamp(int(std::ceil(l / 0.5)), 1, 60);
    int got = 0;
    for (int i = 0; i < n; ++i) got += in(plus(a, plus(b, a, -1), (i + 0.5) / n)) > 0;
    return l * got / n;
  };
  std::vector<double> size(N, 0), rim(N, 0);
  tbb::parallel_for(size_t(0), N, [&](size_t i) {
    const auto t = triangleOf(m, list[i]);
    const int n = std::clamp(int(std::ceil(widest(t) / 0.6)), 1, 24);
    int got = 0, all = 0;
    for (int a = 0; a < n; ++a)
      for (int b = 0; b < n - a; ++b)
        for (int up = 0; up < (b < n - a - 1 ? 2 : 1); ++up) {
          const double x = (a + (up ? 2 : 1) / 3.0) / n, y = (b + (up ? 2 : 1) / 3.0) / n;
          ++all, got += in(plus(plus(t[0], plus(t[1], t[0], -1), x), plus(t[2], t[0], -1), y)) > 0;
        }
    size[i] = length(facingOf(t)) / 2 * got / all;
    if (seen[i]) return;
    // (the stretch of the line over this triangle, straight from edge to edge)
    std::vector<V3> cut;
    double f[3];
    for (size_t k = 0; k < 3; ++k) f[k] = in(t[k]);
    for (size_t k = 0; k < 3; ++k)
      if (const double a = f[k], b = f[(k + 1) % 3]; (a > 0) != (b > 0)) cut.push_back(plus(t[k], plus(t[(k + 1) % 3], t[k], -1), std::clamp(a / (a - b), 0.0, 1.0)));
    if (cut.size() == 2) rim[i] = length(plus(cut[0], cut[1], -1));
  });
  std::vector<uint32_t> up(N);
  for (uint32_t i = 0; i < N; ++i) up[i] = i;
  const auto root = [&](uint32_t i) {
    while (up[i] != i) i = up[i] = up[up[i]];
    return i;
  };
  struct Side {
    uint64_t key;
    uint32_t i;
    uint8_t k;
  };
  std::vector<Side> sides;
  for (uint32_t i = 0; i < N; ++i)
    for (uint8_t k = 0; k < 3; ++k) sides.push_back({edgeKey(same[m.idx[size_t(list[i]) * 3 + k]], same[m.idx[size_t(list[i]) * 3 + (k + 1) % 3]]), i, k});
  std::sort(sides.begin(), sides.end(), [](const Side& a, const Side& b) { return a.key != b.key ? a.key < b.key : a.i < b.i; });
  std::vector<std::pair<uint32_t, double>> shared, open;
  for (size_t a = 0, b = 0; a < sides.size(); a = b) {
    uint32_t hidden = 0;
    bool any = false, saw = false;
    for (b = a; b < sides.size() && sides[b].key == sides[a].key; ++b) {
      if (seen[sides[b].i]) {
        saw = true;
        continue;
      }
      if (any) up[root(sides[b].i)] = root(hidden);
      any = true, hidden = sides[b].i;
    }
    if (!any || (b - a > 1 && !saw)) continue;
    const auto t = triangleOf(m, list[sides[a].i]);
    (saw ? shared : open).push_back({hidden, edgeIn(t[sides[a].k], t[(sides[a].k + 1) % 3])});
  }
  double inside = 0;
  std::vector<double> whole(N, 0), by(N, 0), other(N, 0);
  for (uint32_t i = 0; i < N; ++i)
    if (seen[i]) inside += size[i];
    else whole[root(i)] += size[i], other[root(i)] += rim[i];
  std::vector<double> line = other;
  for (const auto& s : shared) by[root(s.first)] += s.second;
  for (const auto& s : open) other[root(s.first)] += s.second;
  for (uint32_t i = 0; i < N; ++i) {
    if (seen[i]) continue;
    const uint32_t r = root(i);
    if (!(by[r] > 0) || !(whole[r] > 0)) continue;
    const bool small = whole[r] <= 3, held = whole[r] <= 0.3 * inside;
    out[i] = small || (held && (!(line[r] > 0) || by[r] >= 0.6 * (by[r] + other[r])));
  }
  return out;
}

/** One number for each place: corners that lie exactly together share it. */
std::vector<uint32_t> sameOf(const Mesh& m) {
  struct Hash {
    size_t operator()(const std::array<float, 3>& p) const {
      uint64_t h = 1469598103934665603ull;
      for (const float x : p) {
        const double v = double(x) + 0.0;  // (-0 is 0)
        uint64_t b;
        static_assert(sizeof b == sizeof v);
        std::copy_n(reinterpret_cast<const char*>(&v), sizeof b, reinterpret_cast<char*>(&b));
        h = (h ^ b) * 1099511628211ull, h ^= h >> 29;
      }
      return size_t(h);
    }
  };
  std::unordered_map<std::array<float, 3>, uint32_t, Hash> at;
  at.reserve(m.vertexCount() * 2);
  std::vector<uint32_t> same(m.vertexCount());
  for (uint32_t v = 0; v < same.size(); ++v) same[v] = at.try_emplace({m.pos[size_t(v) * 3], m.pos[size_t(v) * 3 + 1], m.pos[size_t(v) * 3 + 2]}, v).first->second;
  return same;
}

// ------------------------------------------------------------ marks that go together

/** Strokes and lines with one view: how far a place is inside of any of them. */
struct Group {
  bool off = false, through = false, inside = false, rest = false, tape = false;
  Mark look;  // whose view it is
  std::vector<Mark> lines, strokes;
  struct Bit {  // some places of a stroke, in a box
    V3 lo, hi;
    double r;
    std::vector<V3> at;
  };
  std::vector<Bit> bits;
  std::vector<V3> area;     // triangles in space
  std::vector<uint8_t> on;  // or triangles of the body, from an old project
  bool triangles() const { return !area.empty() || !on.empty(); }

  void stroke(const Mark& k) {
    for (size_t i = 0; i < k.at.size(); i += 15) {
      Bit b{{kFar, kFar, kFar}, {-kFar, -kFar, -kFar}, k.r, {}};
      for (size_t j = i; j < std::min(k.at.size(), i + 16); ++j) {
        b.at.push_back(k.at[j]);
        for (size_t c = 0; c < 3; ++c) b.lo[c] = std::min(b.lo[c], k.at[j][c]), b.hi[c] = std::max(b.hi[c], k.at[j][c]);
      }
      bits.push_back(std::move(b));
      if (i + 16 >= k.at.size()) break;
    }
  }
  double in(const V3& p) const {
    double best = -1e3;
    for (const Bit& b : bits) {
      double d2 = 0;
      for (size_t c = 0; c < 3; ++c) {
        const double d = std::max({b.lo[c] - p[c], p[c] - b.hi[c], 0.0});
        d2 += d * d;
      }
      if (const double left = b.r - best; left <= 0 || d2 >= left * left) continue;
      double least = kFar;
      for (size_t i = 0; i < b.at.size(); ++i) {
        const V3 d = plus(p, b.at[i], -1);
        least = std::min(least, dot(d, d));
        if (i == 0) continue;
        const V3 e = plus(b.at[i - 1], b.at[i], -1);
        const double l = dot(e, e);
        if (l <= 0 || l > 4 * b.r * b.r) continue;  // (it left the body in between)
        const V3 q = plus(d, e, -std::clamp(dot(d, e) / l, 0.0, 1.0));
        least = std::min(least, dot(q, q));
      }
      best = std::max(best, b.r - std::sqrt(least));
    }
    if (look.cut && !bits.empty()) best = std::min(best, dot(look.over, p) + look.from);
    for (const Mark& k : lines) best = std::max(best, k.in(p, best));
    return best;
  }
};

/** Everything a step has as its area, in order. */
std::vector<Group> groupsOf(const json& params, const Mesh& mesh) {
  std::vector<Group> all;
  const auto list = params.find("marks");
  if (list != params.end() && !list->is_null()) {
    if (!list->is_array()) throw StepError(kDamaged);
    std::map<std::string, size_t> views;  // of the run of marks that all add, or all take away
    bool off = false;
    for (const json& m : *list) {
      if (!m.is_object()) throw StepError(kDamaged);
      if (yes(m, "off") != off) views.clear(), off = !off;
      const auto group = [&](const std::string& key) -> Group& {
        const auto put = views.try_emplace(key, all.size());
        if (put.second) all.emplace_back(), all.back().off = off;
        return all[put.first->second];
      };
      if (m.contains("area")) {
        const std::vector<V3> t = places(m, "area");
        if (t.empty() || t.size() % 3) throw StepError(kDamaged);
        if (yes(m, "rest")) {
          Group g;
          g.off = off, g.rest = true, g.area = t;
          all.push_back(std::move(g));
          continue;
        }
        Group& g = group("area");
        g.area.insert(g.area.end(), t.begin(), t.end());
        continue;
      }
      Mark k;
      if (!markOf(m, k)) throw StepError(kDamaged);
      const bool through = yes(m, "through"), inside = yes(m, "inside");
      const auto put = [&](const Mark& q) {
        json key = json::array({through, inside, q.view, q.near1 ? json(q.eye) : json(), q.cut ? json::array({q.over, q.from}) : json()});
        Group& g = group(key.dump());
        g.through = through, g.inside = inside, g.look = q, g.look.at.clear(), g.look.flat.clear();
        if (q.r > 0) g.stroke(q), g.strokes.push_back(q);
        else g.lines.push_back(q);
      };
      put(k);
      if (k.both) put(acrossOf(k));
    }
    return all;
  }
  const auto runs = params.find("faces");
  if (runs == params.end() || !runs->is_array()) return all;
  // An old project: triangles by their numbers.
  const char* const changed = "This step no longer matches the model, because an earlier step changed it. Remove it and make it again.";
  const double F = double(mesh.faceCount());
  if (const auto of = params.find("facesOf"); of != params.end() && of->is_number() && of->get<double>() != F) throw StepError(changed);
  Group g;
  g.on.assign(mesh.faceCount(), 0);
  for (size_t i = 0; i + 1 < runs->size(); i += 2) {
    if (!(*runs)[i].is_number() || !(*runs)[i + 1].is_number()) throw StepError(kDamaged);
    const double from = (*runs)[i].get<double>(), n = (*runs)[i + 1].get<double>();
    if (!(from >= 0 && n >= 0 && from + n <= F)) throw StepError(changed);
    std::fill(g.on.begin() + std::ptrdiff_t(from), g.on.begin() + std::ptrdiff_t(from + n), uint8_t(1));
  }
  if (!g.on.empty()) all.push_back(std::move(g));
  return all;
}

// ------------------------------------------------------------ the sheet

struct Sheet {
  Mesh m;
  std::vector<uint32_t> from, same;
  std::vector<uint8_t> in;  // the area so far
  // Of the marks that are put on now, per triangle:
  std::vector<uint8_t> near;   // it may have a part in them
  std::vector<uint8_t> seen;   // 0 not asked yet, 1 he saw it, 2 not
  std::vector<uint8_t> goes;   // it can be taken
  std::vector<uint8_t> done;   // looked at, and fine enough

  explicit Sheet(const Mesh& mesh) : m(mesh), from(mesh.faceCount()), same(sameOf(mesh)), in(mesh.faceCount(), 0) {
    for (uint32_t f = 0; f < from.size(); ++f) from[f] = f;
  }
  void next() {
    const size_t F = m.faceCount();
    near.assign(F, 0), seen.assign(F, 0), goes.assign(F, 0), done.assign(F, 0);
  }
  uint64_t edge(size_t f, size_t k) const { return edgeKey(same[m.idx[f * 3 + k]], same[m.idx[f * 3 + (k + 1) % 3]]); }
  /** The longest edge of a triangle; of two as long both triangles at it choose the same. */
  uint64_t longest(size_t f) const {
    uint64_t best = 0;
    double most = -1;
    for (size_t k = 0; k < 3; ++k) {
      const uint64_t e = edge(f, k);
      const V3 d = plus(cornerOf(m, uint32_t(e >> 32)), cornerOf(m, uint32_t(e)), -1);
      if (const double l = dot(d, d); l > most || (l == most && e > best)) most = l, best = e;
    }
    return best;
  }
  /** The triangles with one of these edges. */
  std::vector<uint32_t> at(const std::unordered_map<uint64_t, double>& edges) const {
    std::vector<uint8_t> end(m.vertexCount(), 0), hit(m.faceCount(), 0);
    for (const auto& e : edges) end[e.first >> 32] = end[uint32_t(e.first)] = 1;
    tbb::parallel_for(size_t(0), hit.size(), [&](size_t f) {
      if (end[same[m.idx[f * 3]]] + end[same[m.idx[f * 3 + 1]]] + end[same[m.idx[f * 3 + 2]]] < 2) return;
      for (size_t k = 0; k < 3; ++k) hit[f] |= edges.count(edge(f, k)) ? 1 : 0;
    });
    std::vector<uint32_t> out;
    for (uint32_t f = 0; f < hit.size(); ++f)
      if (hit[f]) out.push_back(f);
    return out;
  }
  /** A new corner on each of these edges, so far along it from its lower corner. */
  void split(const std::unordered_map<uint64_t, double>& edges) {
    std::unordered_map<uint64_t, uint32_t> made, place;
    const auto corner = [&](uint32_t a, uint32_t b) {
      const uint64_t key = edgeKey(same[a], same[b]);
      const auto it = edges.find(key);
      if (it == edges.end() || same[a] == same[b]) return UINT32_MAX;
      const auto put = made.try_emplace(edgeKey(a, b), uint32_t(m.vertexCount()));
      if (put.second) {
        const V3 p = cornerOf(m, uint32_t(key >> 32)), q = cornerOf(m, uint32_t(key));
        for (size_t k = 0; k < 3; ++k) m.pos.push_back(float(p[k] + (q[k] - p[k]) * it->second));
        same.push_back(place.try_emplace(key, put.first->second).first->second);
      }
      return put.first->second;
    };
    for (const uint32_t f : at(edges)) {
      const uint32_t t[3] = {m.idx[size_t(f) * 3], m.idx[size_t(f) * 3 + 1], m.idx[size_t(f) * 3 + 2]};
      const uint32_t h[3] = {corner(t[0], t[1]), corner(t[1], t[2]), corner(t[2], t[0])};
      const int n = (h[0] != UINT32_MAX) + (h[1] != UINT32_MAX) + (h[2] != UINT32_MAX);
      const auto put = [&](bool first, uint32_t a, uint32_t b, uint32_t c) {
        if (first) {
          m.idx[size_t(f) * 3] = a, m.idx[size_t(f) * 3 + 1] = b, m.idx[size_t(f) * 3 + 2] = c, done[f] = 0;
          return;
        }
        m.idx.insert(m.idx.end(), {a, b, c});
        from.push_back(from[f]), in.push_back(in[f]), near.push_back(near[f]), seen.push_back(seen[f]), goes.push_back(goes[f]), done.push_back(0);
      };
      if (n == 3) put(true, h[0], h[1], h[2]), put(false, t[0], h[0], h[2]), put(false, h[0], t[1], h[1]), put(false, h[2], h[1], t[2]);
      else if (n == 1) {
        const size_t k = h[0] != UINT32_MAX ? 0 : h[1] != UINT32_MAX ? 1 : 2;
        put(true, t[k], h[k], t[(k + 2) % 3]), put(false, h[k], t[(k + 1) % 3], t[(k + 2) % 3]);
      } else if (n == 2) {
        const size_t k = h[0] == UINT32_MAX ? 0 : h[1] == UINT32_MAX ? 1 : 2;  // the edge that stays: a to b
        const uint32_t a = t[k], b = t[(k + 1) % 3], c = t[(k + 2) % 3], hb = h[(k + 1) % 3], ha = h[(k + 2) % 3];
        put(true, ha, hb, c);
        // (the shorter way across)
        if (length(plus(cornerOf(m, a), cornerOf(m, hb), -1)) < length(plus(cornerOf(m, b), cornerOf(m, ha), -1))) put(false, a, b, hb), put(false, a, hb, ha);
        else put(false, a, b, ha), put(false, b, hb, ha);
      }
    }
  }
  /** Triangles halved over their longest edge, round after round, while asked(f) says so. A neighbour goes along the same way, so that no needles come of it. */
  void halve(const std::function<bool(size_t)>& asked, int most = 40) {
    for (int round = 0; round < most; ++round) {
      stopPoint();
      const size_t F = m.faceCount();
      if (F > 6000000) return;
      std::vector<uint8_t> want(F, 0);
      tbb::parallel_for(size_t(0), F, [&](size_t f) {
        if (near[f] && !done[f]) want[f] = asked(f) ? 1 : 0, done[f] = 1;
      });
      std::unordered_map<uint64_t, double> edges;
      for (size_t f = 0; f < F; ++f)
        if (want[f]) edges[longest(f)] = 0.5;
      if (edges.empty()) return;
      for (size_t was = 0; was != edges.size();) {
        was = edges.size();
        for (const uint32_t f : at(edges)) edges[longest(f)] = 0.5;
      }
      split(edges);
    }
  }
};

/** The triangles that can be taken (goes) cut along the line where `in` is 0. Gives those that lie inside of it. */
std::vector<uint8_t> cutAlong(Sheet& s, const std::function<double(const V3&)>& in) {
  // Finer where the line bends.
  std::fill(s.done.begin(), s.done.end(), uint8_t(0));
  s.halve([&](size_t f) {
    if (!s.goes[f]) return false;
    const auto t = triangleOf(s.m, f);
    const double wide = widest(t);
    if (wide < kLeast) return false;
    const V3 c = middleOf(t);
    if (std::fabs(in(c)) > 0.8 * wide + 0.05) return false;
    const double a[3] = {in(t[0]), in(t[1]), in(t[2])};
    const int n = wide > 4 ? 8 : 4;
    for (int i = 0; i <= n; ++i)
      for (int k = 0; k <= n - i; ++k) {
        const double x = double(i) / n, y = double(k) / n, even = a[0] + (a[1] - a[0]) * x + (a[2] - a[0]) * y;
        const double is = in(plus(plus(t[0], plus(t[1], t[0], -1), x), plus(t[2], t[0], -1), y));
        if (std::fabs(is - even) > kOff && std::fabs(is) < wide / n + kOff) return true;
      }
    return false;
  });
  // Cut along it. A corner that lies all but on the line is on it.
  std::vector<float> is(s.m.vertexCount(), NAN);
  {
    std::vector<float> least(s.m.vertexCount(), 1e9f);
    for (size_t f = 0; f < s.near.size(); ++f)
      if (s.goes[f])
        for (size_t k = 0; k < 3; ++k) {
          const uint32_t a = s.same[s.m.idx[f * 3 + k]], b = s.same[s.m.idx[f * 3 + (k + 1) % 3]];
          const float l = float(length(plus(cornerOf(s.m, a), cornerOf(s.m, b), -1)));
          least[a] = std::min(least[a], l), least[b] = std::min(least[b], l);
        }
    tbb::parallel_for(size_t(0), is.size(), [&](size_t v) {
      if (least[v] > 1e8f) return;
      const double d = in(cornerOf(s.m, uint32_t(v)));
      is[v] = std::fabs(d) < std::min(kOff, 0.2 * least[v]) ? 0.0f : float(d);
    });
  }
  std::unordered_map<uint64_t, double> edges;
  for (size_t f = 0; f < s.near.size(); ++f)
    for (size_t k = 0; k < 3 && s.goes[f]; ++k) {
      const uint64_t e = s.edge(f, k);
      const uint32_t p = uint32_t(e >> 32), q = uint32_t(e);
      if (is[p] * is[q] < 0) edges.emplace(e, 0.5);
    }
  std::vector<uint64_t> list;
  for (const auto& e : edges) list.push_back(e.first);
  std::vector<double> at(list.size());
  tbb::parallel_for(size_t(0), list.size(), [&](size_t i) {
    const V3 p = cornerOf(s.m, uint32_t(list[i] >> 32)), d = plus(cornerOf(s.m, uint32_t(list[i])), p, -1);
    const bool up = is[uint32_t(list[i])] > 0;
    double lo = 0, hi = 1;
    for (int k = 0; k < 30; ++k) {
      const double t = (lo + hi) / 2;
      ((in(plus(p, d, t)) > 0) == up ? hi : lo) = t;
    }
    at[i] = std::clamp((lo + hi) / 2, 1e-3, 1 - 1e-3);
  });
  for (size_t i = 0; i < list.size(); ++i) edges[list[i]] = at[i];
  if (!edges.empty()) s.split(edges);
  is.resize(s.m.vertexCount(), 0.0f);  // (the new ones lie on it)
  std::vector<uint8_t> hit(s.m.faceCount(), 0);
  tbb::parallel_for(size_t(0), hit.size(), [&](size_t f) {
    if (!s.goes[f]) return;
    double sum = 0;
    for (size_t k = 0; k < 3; ++k) sum += is[s.same[s.m.idx[f * 3 + k]]];
    if (sum == 0) sum = in(middleOf(triangleOf(s.m, f)));
    hit[f] = sum > 0 ? 1 : 0;
  });
  return hit;
}

/** Triangles in space, asked whether a place lies on them. */
struct Ground {
  std::vector<float> pos;
  std::vector<uint32_t> idx;
  std::vector<double> size;  // per triangle, twice
  std::unique_ptr<MeshBVH> tree;
  V3 lo{kFar, kFar, kFar}, hi{-kFar, -kFar, -kFar};
  double all = 0;
  explicit Ground(const std::vector<V3>& t) {
    for (const V3& p : t)
      for (size_t k = 0; k < 3; ++k) pos.push_back(float(p[k])), lo[k] = std::min(lo[k], p[k]), hi[k] = std::max(hi[k], p[k]);
    for (uint32_t i = 0; i < t.size(); ++i) idx.push_back(i);
    for (size_t i = 0; i + 2 < t.size(); i += 3) all += length(facingOf({t[i], t[i + 1], t[i + 2]})) / 2;
    tree = std::make_unique<MeshBVH>(pos, idx);
  }
  /** Their outline: the edges that only one of them has, as triangles without width. */
  std::unique_ptr<Ground> outline() const {
    std::map<std::pair<std::array<float, 3>, std::array<float, 3>>, int> use;
    const auto at = [&](size_t i) { return std::array<float, 3>{pos[i * 3], pos[i * 3 + 1], pos[i * 3 + 2]}; };
    const auto key = [&](size_t i) { return std::minmax(at(i), at(i / 3 * 3 + (i + 1) % 3)); };
    for (size_t i = 0; i < idx.size(); ++i) ++use[key(i)];
    std::vector<V3> edges;
    for (const auto& u : use) {
      if (u.second != 1) continue;
      const auto &a = u.first.first, &b = u.first.second;
      edges.insert(edges.end(), {V3{a[0], a[1], a[2]}, V3{b[0], b[1], b[2]}, V3{b[0], b[1], b[2]}});
    }
    return edges.empty() ? nullptr : std::make_unique<Ground>(edges);
  }
  bool on(const V3& p, const V3& n, double off) const {
    for (size_t k = 0; k < 3; ++k)
      if (p[k] < lo[k] - off || p[k] > hi[k] + off) return false;
    const auto hit = tree->closestPointToPoint(p, off);
    if (!hit || hit->distance > off) return false;
    const auto c = tree->corners(hit->face);
    const auto at = [&](uint32_t v) { return V3{pos[size_t(v) * 3], pos[size_t(v) * 3 + 1], pos[size_t(v) * 3 + 2]}; };
    const V3 g = facingOf({at(c[0]), at(c[1]), at(c[2])});
    return !(dot(g, g) > 0) || !(dot(n, n) > 0) || dot(unit(g), n) > 0.5;
  }
};

/** Triangles in space, on the body as it is now. */
void layTriangles(Sheet& s, const Group& g, bool cut) {
  const auto take = [&](size_t f) { s.in[f] = g.off ? 0 : 1; };
  s.next();
  if (!g.on.empty()) {
    for (size_t f = 0; f < s.from.size(); ++f)
      if (g.on[s.from[f]]) take(f);
    return;
  }
  const Ground ground(g.area);
  // (An earlier step may have moved the surface a little.)
  for (const double off : {0.003, 0.05, 0.3}) {
    const auto share = [&](size_t f) {
      const auto t = triangleOf(s.m, f);
      const V3 n = unit(facingOf(t));
      int got = 0, all = 0;
      for (const V3& p : askedAt(t, 0)) ++all, got += ground.on(p, n, off);
      return double(got) / all;
    };
    s.next();
    std::vector<float> part(s.m.faceCount(), 0);
    tbb::parallel_for(size_t(0), part.size(), [&](size_t f) { part[f] = float(share(f)); });
    double found = 0;
    for (size_t f = 0; f < part.size(); ++f)
      if (part[f] > 0) found += part[f] * length(facingOf(triangleOf(s.m, f))) / 2;
    if (found < 0.9 * ground.all && off < 0.3) continue;
    if (found < 0.5 * ground.all) throw StepError(kGone);
    std::vector<uint8_t> hit;
    if (cut) {
      // Where the body has other triangles there now, they are cut along the edge of the area.
      for (size_t f = 0; f < part.size(); ++f) s.goes[f] = part[f] > 0 && part[f] < 1;
      {
        // (A large one can hold a small piece of the area and none of the places that were asked.)
        const MeshBVH body(s.m.pos, s.m.idx);
        std::map<std::array<uint32_t, 3>, size_t> number;
        std::vector<std::array<uint32_t, 3>> met(ground.idx.size() / 3);
        tbb::parallel_for(size_t(0), met.size(), [&](size_t i) {
          std::array<V3, 3> t;
          for (size_t k = 0; k < 9; ++k) t[k / 3][k % 3] = ground.pos[i * 9 + k];
          const auto h = body.closestPointToPoint(middleOf(t), off);
          if (!h || h->distance > off) return;
          const auto c = body.corners(h->face);
          if (dot(facingOf(t), facingOf({cornerOf(s.m, c[0]), cornerOf(s.m, c[1]), cornerOf(s.m, c[2])})) > 0) met[i] = c;
        });
        std::sort(met.begin(), met.end()), met.erase(std::unique(met.begin(), met.end()), met.end());
        for (const auto& t : met) number[t] = 0;
        for (size_t f = 0; f < part.size(); ++f)
          if (part[f] == 0 && number.count({s.m.idx[f * 3], s.m.idx[f * 3 + 1], s.m.idx[f * 3 + 2]})) s.goes[f] = 1;
      }
      s.near = s.goes;
      for (size_t f = 0; f < part.size(); ++f) s.seen[f] = part[f] == 1;  // (a neighbour of what is cut can be divided too)
      const std::unique_ptr<Ground> rim = std::count(s.goes.begin(), s.goes.end(), uint8_t(1)) ? ground.outline() : nullptr;
      if (rim) {
        const V3 none{0, 0, 0};
        hit = cutAlong(s, [&](const V3& p) {
          const auto e = rim->tree->closestPointToPoint(p);
          const double d = e ? e->distance : 1e3;
          return ground.on(p, none, off) ? d : -d;
        });
        for (size_t f = 0; f < hit.size(); ++f)
          if (!s.goes[f]) hit[f] = s.seen[f];
      }
    }
    if (hit.empty()) {
      hit.assign(s.m.faceCount(), 0);
      for (size_t f = 0; f < hit.size(); ++f) hit[f] = part[f] >= 0.5 ? 1 : 0;
    }
    for (size_t f = 0; f < hit.size(); ++f)
      if ((hit[f] != 0) != g.rest) take(f);
    return;
  }
}

/** Strokes and lines with one view, cut into the sheet. outer: the outer skin of the body, by its own triangles. */
void layDrawn(Sheet& s, const Group& g, const Sight* sight, bool turned, const std::vector<int8_t>& outer) {
  s.next();
  const auto open = [&](size_t f) { return s.in[f] == (g.off ? 1 : 0) && (!g.inside || outer[s.from[f]] != 1); };
  // Triangles that may have a part in it.
  tbb::parallel_for(size_t(0), s.m.faceCount(), [&](size_t f) {
    if (!open(f)) return;
    const auto t = triangleOf(s.m, f);
    const V3 c = middleOf(t);
    const double wide = std::max({length(plus(t[0], c, -1)), length(plus(t[1], c, -1)), length(plus(t[2], c, -1))});
    s.near[f] = g.in(c) > -1.3 * wide - 0.05 ? 1 : 0;
  });
  if (g.through) {
    for (size_t f = 0; f < s.near.size(); ++f) s.goes[f] = s.near[f];
  } else {
    // What he saw. A large triangle that lies partly in a shadow is halved along that.
    const auto look = [&](size_t f, bool& mixed) {
      const auto t = triangleOf(s.m, f);
      const V3 n = times(unit(facingOf(t)), turned ? -1 : 1);
      mixed = false;
      const V3 c = middleOf(t);
      if (!(dot(n, Sight::back(g.look, c)) > 0.02)) return false;
      const std::vector<V3> at = askedAt(t, widest(t));
      size_t got = 0;
      for (const V3& p : at) got += sight->clear(g.look, p, n);
      mixed = got > 0 && got < at.size();
      return got * 2 >= at.size();
    };
    s.halve([&](size_t f) {
      bool mixed = false;
      s.seen[f] = look(f, mixed) ? 1 : 2;
      return mixed && widest(triangleOf(s.m, f)) > kShade;
    });
    std::vector<uint32_t> list;
    std::vector<uint8_t> seen;
    for (uint32_t f = 0; f < s.near.size(); ++f)
      if (s.near[f]) list.push_back(f), seen.push_back(s.seen[f] == 1);
    const std::vector<uint8_t> along = goAlong(s.m, s.same, list, seen, [&](const V3& p) { return g.in(p); });
    for (size_t i = 0; i < list.size(); ++i) s.goes[list[i]] = seen[i] || along[i];
  }
  stopPoint();
  const std::vector<uint8_t> hit = cutAlong(s, [&](const V3& p) { return g.in(p); });
  for (size_t f = 0; f < hit.size(); ++f)
    if (hit[f]) s.in[f] = g.tape ? 2 : g.off ? 0 : 1;
}

std::vector<int8_t> outerOf(const Mesh& mesh, const std::vector<Group>& all, const std::unique_ptr<const Sight>& sight) {
  return sight && std::any_of(all.begin(), all.end(), [](const Group& g) { return g.inside; }) ? classifySkins(mesh.pos, mesh.idx, sight->cast()) : std::vector<int8_t>();
}

}  // namespace

// ------------------------------------------------------------ one mark

double Mark::in(const V3& p, double least1) const {
  const double ends = cut ? dot(over, p) + from : kFar;
  if (ends <= least1) return ends;
  double least = kFar;
  if (r > 0) {
    for (size_t i = 0; i < at.size(); ++i) {
      const V3 d = plus(p, at[i], -1);
      least = std::min(least, dot(d, d));
      if (i == 0) continue;
      const V3 e = plus(at[i - 1], at[i], -1);
      const double l = dot(e, e);
      if (l <= 0 || l > 4 * r * r) continue;  // (it left the body in between)
      const V3 q = plus(d, e, -std::clamp(dot(d, e) / l, 0.0, 1.0));
      least = std::min(least, dot(q, q));
    }
    return std::min(r - std::sqrt(least), ends);
  }
  double scale = 1;
  V3 q = plus(p, at[0], -1);
  if (near1) {
    const V3 d = plus(p, eye, -1), to = plus(at[0], eye, -1);
    const double deep = dot(d, view), t = dot(to, view) / std::max(deep, 1e-9);
    if (!(deep > 0)) return -1e3;
    q = plus(plus(eye, d, t), at[0], -1), scale = 1 / std::max(t, 1e-9);
  }
  const vec2 c(dot(q, u), dot(q, v));
  if (const double x = std::max({lo.x - c.x, c.x - hi.x, 0.0}), y = std::max({lo.y - c.y, c.y - hi.y, 0.0}); (x > 0 || y > 0) && -std::sqrt(x * x + y * y) * scale <= least1) return least1;
  bool inside = false;
  for (size_t i = 0; i < flat.size(); ++i) {
    const vec2 a = flat[i], b = flat[(i + 1) % flat.size()], e = b - a, d = c - a;
    if ((a.y > c.y) != (b.y > c.y) && c.x < a.x + e.x * d.y / e.y) inside = !inside;
    const double l = e.x * e.x + e.y * e.y, k = l > 0 ? std::clamp((d.x * e.x + d.y * e.y) / l, 0.0, 1.0) : 0;
    const vec2 o = d - e * k;
    least = std::min(least, o.x * o.x + o.y * o.y);
  }
  return std::min((inside ? 1 : -1) * std::sqrt(least) * scale, ends);
}
double Mark::facing(const V3& c, const V3& n) const { return dot(n, near1 && !(r > 0) ? unit(plus(c, eye, -1)) : view); }

// ------------------------------------------------------------ Raise or sink

double Drawn::in(const V3& p) const {
  double all = -1e3;
  for (const Mark& m : marks) {
    const double g = m.both ? std::max(m.in(p), m.in(across(p))) : m.in(p);
    all = m.off ? std::min(all, -g) : std::max(all, g);
  }
  return all;
}
bool Drawn::looks(const V3& c, const V3& n) const {
  if (!std::any_of(marks.begin(), marks.end(), [&](const Mark& m) { return !m.off && (m.facing(c, n) <= edge || (m.both && m.facing(across(c), across(n)) <= edge)); })) return false;
  return !shade || !shade(c);
}

Drawn drawnIn(const json& params) {
  Drawn all;
  const auto list = params.find("marks");
  if (list == params.end() || !list->is_array()) return all;
  for (const json& m : *list) {
    Mark k;
    if (!m.is_object() || !markOf(m, k)) return {};
    all.marks.push_back(std::move(k));
  }
  return all;
}

std::vector<V3> touchedBy(const Mesh& mesh, bool turned1, Drawn& drawn) {
  const size_t F = mesh.faceCount();
  std::vector<uint8_t> in(F, 0);  // 1 inside, 2 across the outline
  std::vector<double> size(F, 0), look1(F, 1);  // look1: how it is turned to the user
  const auto corner = [&](size_t f, size_t k) { return cornerOf(mesh, mesh.idx[f * 3 + (turned1 && k ? 3 - k : k)]); };
  tbb::parallel_for(size_t(0), F, [&](size_t f) {
    const V3 p = corner(f, 0), q = corner(f, 1), r = corner(f, 2), n = cross(plus(q, p, -1), plus(r, p, -1)), c = times(plus(plus(p, q), r), 1.0 / 3);
    const double wide = std::max({length(plus(p, c, -1)), length(plus(q, c, -1)), length(plus(r, c, -1))}), mid = drawn.in(c);
    if (!(length(n) > 0) || !drawn.looks(c, unit(n))) return;
    if (mid < -3 * wide - 0.1) return;  // (seen at a slant a line lies nearer than it is)
    const int steps = std::clamp(int(std::ceil(wide * 2 / 0.4)), 1, 80);
    bool some = false, rest = false;
    for (int i = 0; i <= steps && !(some && rest); ++i)
      for (int k = 0; k <= steps - i && !(some && rest); ++k) (drawn.in(plus(plus(p, plus(q, p, -1), double(i) / steps), plus(r, p, -1), double(k) / steps)) > 0 ? some : rest) = true;
    in[f] = some ? rest ? 2 : 1 : 0, size[f] = std::sqrt(1.15 * length(n));
    for (const Mark& m : drawn.marks)
      if (!m.off) look1[f] = std::min({look1[f], m.facing(c, unit(n)), m.both ? m.facing(Drawn::across(c), Drawn::across(unit(n))) : 1.0});
  });
  // What something else hides from him was not meant: the floor under the bonnet, the boot under a wing.
  {
    std::vector<uint32_t> list;
    for (uint32_t f = 0; f < F; ++f)
      if (in[f]) list.push_back(f);
    std::vector<uint8_t> seen(list.size(), 0);
    if (!list.empty()) {
      const Sight sight(mesh);
      std::vector<Mark> ways;  // one for each way he looked
      const auto way = [&](const Mark& m) {
        if (std::none_of(ways.begin(), ways.end(), [&](const Mark& w) { return w.view == m.view && w.near1 == m.near1 && w.eye == m.eye; })) ways.push_back(m);
      };
      for (const Mark& m : drawn.marks) {
        if (m.off) continue;
        way(m);
        if (m.both) way(acrossOf(m));
      }
      tbb::parallel_for(size_t(0), list.size(), [&](size_t i) {
        const std::array<V3, 3> t{corner(list[i], 0), corner(list[i], 1), corner(list[i], 2)};
        const V3 n = unit(facingOf(t));
        const std::vector<V3> at = askedAt(t, widest(t));
        for (const Mark& w : ways) {
          if (w.facing(at[0], n) > drawn.edge) continue;
          size_t got = 0;
          for (const V3& p : at) got += sight.clear(w, p, n);
          if (got * 2 >= at.size()) {
            seen[i] = 1;
            return;
          }
        }
      });
    }
    const std::vector<uint8_t> along = goAlong(mesh, sameOf(mesh), list, seen, [&](const V3& p) { return drawn.in(p); });
    auto away = std::make_shared<std::vector<V3>>();
    for (size_t i = 0; i < list.size(); ++i)
      if (!seen[i] && !along[i]) {
        in[list[i]] = 0;
        for (size_t k = 0; k < 3; ++k) away->push_back(corner(list[i], k));
      }
    if (!away->empty()) {
      const auto ground = std::make_shared<const Ground>(*away);
      drawn.shade = [ground](const V3& p) { return ground->on(p, V3{0, 0, 0}, 1e-3); };
    }
  }
  // What he sees at a very low angle only (the face at the edge of a wheel arch, the wall of the arch behind it) is not what
  // he meant, when there is more that looks at him.
  double well = 0, whole = 0;
  for (size_t f = 0; f < F; ++f)
    if (in[f]) whole += size[f] * size[f], well += look1[f] < -0.2 ? size[f] * size[f] : 0;
  if (well > 0.2 * whole) {
    drawn.edge = -0.2;
    for (size_t f = 0; f < F; ++f)
      if (look1[f] >= -0.2) in[f] = 0;
  }
  std::vector<double> teeth;
  double all = 0, sum = 0;
  for (size_t f = 0; f < F; ++f)
    if (in[f] == 2) teeth.push_back(size[f]), all += size[f];
  std::sort(teeth.begin(), teeth.end());
  double tooth = 0;
  for (const double t : teeth)
    if ((sum += t) >= all / 2) {
      tooth = t;
      break;
    }
  std::vector<V3> out;
  if (tooth > 0.6)
    for (size_t f = 0; f < F; ++f)
      for (size_t k = 0; k < 3 && in[f]; ++k) out.push_back(corner(f, k));
  return out;
}

// ------------------------------------------------------------ all other tools

bool given(const json& params) {
  const auto has = [&](const char* k) { const auto it = params.find(k); return it != params.end() && !it->is_null(); };
  return has("marks") || has("faces");
}

std::vector<Drawing> drawingsIn(const json& params, const Mesh& mesh) {
  std::vector<Drawing> all;
  for (Group& g : groupsOf(params, mesh)) {
    for (size_t f = 0; f < g.on.size(); ++f)
      if (g.on[f])
        for (const V3& p : triangleOf(mesh, f)) g.area.push_back(p);
    all.push_back({g.off, g.rest, std::move(g.lines), std::move(g.strokes), std::move(g.area)});
  }
  return all;
}

Laid lay(const Mesh& mesh, const json& params, const Tape& tape) {
  std::vector<Group> all = groupsOf(params, mesh);
  if (all.empty()) throw StepError("Select an area first.");
  if (!tape.empty()) {
    Group g;
    g.off = g.through = g.tape = true;
    for (const TapeSpot& t : tape) {
      Mark k;
      k.r = t.r, k.at = {t.at};
      g.stroke(k);
    }
    all.push_back(std::move(g));
  }
  Sheet s(mesh);
  const bool turned = turnedIn(mesh);
  std::unique_ptr<const Sight> sight;
  if (std::any_of(all.begin(), all.end(), [](const Group& g) { return !g.triangles() && (!g.through || g.inside); })) sight = std::make_unique<const Sight>(mesh);
  const std::vector<int8_t> outer = outerOf(mesh, all, sight);
  bool any = false;
  for (size_t i = 0; i < all.size(); ++i) {
    const Group& g = all[i];
    if (g.triangles()) layTriangles(s, g, true);
    else layDrawn(s, g, sight.get(), turned, outer);
    if (i + (tape.empty() ? 0 : 1) + 1 == all.size()) any = std::any_of(s.in.begin(), s.in.end(), [](uint8_t v) { return v != 0; });
  }
  if (!any) throw StepError(kGone);
  return {std::move(s.m), std::move(s.in), std::move(s.from)};
}

struct Places::Own {
  std::vector<Group> all;
  std::vector<std::vector<uint8_t>> areas;
  std::vector<size_t> area;  // per group: which of areas
  std::unique_ptr<const Sight> sight;
};
Places::Places(const Mesh& mesh, const json& params) : own_(std::make_unique<Own>()) {
  own_->all = groupsOf(params, mesh);
  own_->sight = std::make_unique<const Sight>(mesh);
  for (const Group& g : own_->all) {
    own_->area.push_back(own_->areas.size());
    if (!g.triangles()) continue;
    Sheet s(mesh);
    Group add = g;
    add.off = false;
    layTriangles(s, add, false);
    own_->areas.push_back(std::move(s.in));
  }
}
Places::~Places() = default;
const std::vector<std::vector<uint8_t>>& Places::areas() const { return own_->areas; }
bool Places::has(const V3& p, const V3& up, const std::function<bool(size_t)>& on) const {
  bool in = false;
  for (size_t i = 0; i < own_->all.size(); ++i) {
    const Group& g = own_->all[i];
    if (in != g.off) continue;
    // (the panel lines lie on the outside: what was picked on the inside only has none)
    if (g.triangles() ? on(own_->area[i]) : !g.inside && g.in(p) > 0 && (g.through || (dot(up, Sight::back(g.look, p)) > 0.02 && own_->sight->clear(g.look, p, up)))) in = !g.off;
  }
  return in;
}

}  // namespace drawn
}  // namespace anvil
