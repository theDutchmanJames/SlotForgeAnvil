// Windows (Anvil 2.0): every window cut, sunk, filled or given a seat, from the
// smooth surface its glass follows (glass.h). Each becomes a thin solid laid on
// that surface: what is added goes on first, then everything is cut at once.
// The body may be closed, open underneath, full of holes or a single skin
// (workbody.h); every triangle the windows do not reach stays as it was.
// On a single skin there is no wall: an opening is only an opening there, without
// a seat or a raised edge, and painted glass is the skin itself, sunk.
//
// Per window (the outlines come from the page, src/geometry/windows.ts):
//   recess  painted glass: the outline sunk a little, the wall behind kept whole
//   fill    a painted pane across an opening, joined to the body
//   open    an opening right through the wall; glass on the outside gets a
//           smaller one (overlap), flush and set-in glass a seat round it too
//   was     the edge of a hole the model has, when the window gets another shape there:
//           that hole is closed first, level with the body
//   seat    {width, wall, depth}: a level edge inside round the open windows (windowseat.h)
//   openedBy "master"  the Master Hollow opened it: not cut again, only told as open
//   band    {width, height}: a raised edge round every window, like a rubber seal (none: no band);
//           a window's own "band" goes first: false, true, or its own sizes
//   A window with state "solid" is not cut; it is only there to get a band, or to keep the next one's off it.
// What stands low on the glass (a wiper) goes with it; what stands high (a door
// mirror) stays. Nothing under masking tape changes; what hangs on to nothing
// but the tape after a cut is taken off, and the user is told.
#include <algorithm>
#include <array>
#include <cctype>
#include <chrono>
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <functional>
#include <limits>
#include <map>
#include <memory>
#include <optional>
#include <string>
#include <utility>
#include <vector>

#include <manifold/cross_section.h>
#include <manifold/manifold.h>
#include <manifold/polygon.h>
#include <tbb/parallel_for.h>
#include <tbb/parallel_sort.h>

#include "glass.h"
#include "intersect.h"
#include "mesh.h"
#include "rays.h"
#include "steps.h"
#include "stopjob.h"
#include "tapesolid.h"
#include "windowseat.h"
#include "workbody.h"
#undef near
#undef far

namespace anvil {

// windowseat.cpp
std::pair<size_t, size_t> crossingAtCut(const Mesh& m, const std::vector<int32_t>& from, const Mesh& before);
void cleanAtCut(Mesh& m, const std::vector<int32_t>& from, const Mesh& before);
void evenAtCut(Mesh& m, std::vector<int32_t>& from, const Mesh& before);
bool skinAt(const work::Body& body, const std::vector<glass::V3>& rim);
bool cutFailed(const work::Done& d);
work::Done changeByKind(const work::Body& body, const Mesh& mesh, const std::function<work::Done(const work::Body&, const Mesh&, bool)>& change);
int dropDust(Mesh& m, std::vector<int32_t>& from, const Mesh& before);

using glass::V3;
using manifold::CrossSection;
using manifold::JoinType;
using manifold::Manifold;
using manifold::OpType;
using manifold::Polygons;
using manifold::SimplePolygon;
using manifold::vec3;
using manifold::MeshGL64;

namespace {
constexpr double kBehind = 6;  // mm: how close behind an opening a skin all over it still closes it
constexpr double kSkinCut = 2;  // mm: how deep behind the glass an opening in a single skin is cut
constexpr double kAir = 8;      // mm: on a single skin what closes a hole reaches this deep, past any lid the hole has
glass::Depth flatDepth(double d) {
  return [d](double, double) { return d; };
}

// ---- The raised edge round a window: a band like a rubber seal ----
//   band   {width, height}: for all windows; a window's own "band" (false, true or its own sizes) goes first
// It is walked along the window's edge. At every step the body beside the edge is looked at, a flat strip is
// laid on what is there (a door line under it is bridged, a frame that stands up is followed), and the band's
// section stands on that strip: the inner side where the opening is cut, the top rounded, its foot in the body.
struct Band {
  double width = 0, height = 0;
  bool on() const { return width > 0 && height > 0; }
};
Band bandOf(const nlohmann::json& of, const char* key, const Band& usual) {
  if (!of.contains(key) || of[key].is_null()) return usual;
  const nlohmann::json& v = of[key];
  Band b = usual.on() ? usual : Band{0.6, 0.25};
  if (v.is_boolean()) return v.get<bool>() ? b : Band{};
  if (!v.is_object()) return usual;
  if (v.contains("width") && v["width"].is_number()) b.width = v["width"].get<double>();
  if (v.contains("height") && v["height"].is_number()) b.height = v["height"].get<double>();
  if (!(b.width > 0) || !(b.height > 0)) return Band{};
  return {std::clamp(b.width, 0.2, 3.0), std::clamp(b.height, 0.05, 1.2)};
}

/** A window that may get a band. */
struct Edged {
  size_t entry = 0;         // its line in info.bands
  Band band;
  glass::Surface surface;
  Polygons edge;            // the band's inner side runs along this
  double room = 0;          // and stays this far off it (glass on the outside lies there)
  bool cut = false;         // this build cuts along the edge, so the band is trimmed by the same cut
  bool open = false;        // the opening is there already and stays as it is
  std::vector<V3> line;     // the edge on the glass
};
V3 plus(const V3& a, const V3& b, double k) { return {a[0] + b[0] * k, a[1] + b[1] * k, a[2] + b[2] * k}; }
double dot3(const V3& a, const V3& b) { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; }
V3 cross3(const V3& a, const V3& b) { return {a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]}; }
V3 unit3(const V3& a) {
  const double l = std::sqrt(dot3(a, a));
  return l > 0 ? V3{a[0] / l, a[1] / l, a[2] / l} : V3{0, 0, 0};
}
double toLine(const std::vector<V3>& ring, const V3& p) {
  double best = INFINITY;
  for (size_t i = 0; i < ring.size(); ++i) {
    const V3 &a = ring[i], &b = ring[(i + 1) % ring.size()];
    const V3 e = plus(b, a, -1), q = plus(p, a, -1);
    const double l2 = dot3(e, e), t = l2 > 0 ? std::clamp(dot3(q, e) / l2, 0.0, 1.0) : 0;
    const V3 d = plus(q, e, -t);
    best = std::min(best, dot3(d, d));
  }
  return std::sqrt(best);
}

/** The edge as points close together: no closer than 0.05, no further than `step`. */
std::vector<manifold::vec2> walked(const Polygons& edge, double step) {
  const Polygons all = glass::oneRing(CrossSection(edge)).Simplify(0.004).ToPolygons();
  std::vector<manifold::vec2> out;
  if (all.empty()) return out;
  const SimplePolygon* ring = &all[0];
  for (const auto& r : all)
    if (r.size() > ring->size()) ring = &r;
  std::vector<manifold::vec2> kept;
  for (const auto& p : *ring)
    if (kept.empty() || std::hypot(p.x - kept.back().x, p.y - kept.back().y) > 0.05) kept.push_back(p);
  while (kept.size() > 3 && std::hypot(kept[0].x - kept.back().x, kept[0].y - kept.back().y) <= 0.05) kept.pop_back();
  if (kept.size() < 3) return out;
  for (size_t i = 0; i < kept.size(); ++i) {
    const auto a = kept[i], b = kept[(i + 1) % kept.size()];
    const int n = std::max(1, int(std::ceil(std::hypot(b.x - a.x, b.y - a.y) / step)));
    for (int k = 0; k < n; ++k) out.push_back(a + (b - a) * (double(k) / n));
  }
  return out;
}

struct BandMade {
  std::vector<Manifold> parts;
  double all = 0, made = 0, narrow = 0;  // mm of the edge
  double tape = 0, ends = 0, tight = 0, high = 0;  // mm without a band, by why
};

/** `deeper`: how much further its foot goes into the body than it has to. */
BandMade bandRound(const Edged& w, const std::vector<Edged>& windows, const Mesh& mesh, const RayCaster& cast, const Tape& tape, double deeper) {
  constexpr int J = 20, K = 15;  // samples across the band; points of its section
  constexpr double kUp = 1.2, kDown = 1.5, kOver = 0.04, kSlot = 0.4, kEdge = 0.7, kLeast = 5;  // (two bands closer than kSlot become one; what hangs over less than kLeast of the edge does not count)
  BandMade out;
  const glass::Surface& s = w.surface;
  const double W = w.band.width, H = w.band.height, far_ = W + kSlot / 2 + 0.1;
  double round = 0;
  for (const auto& r : w.edge)
    for (size_t i = 0; i < r.size(); ++i) round += std::hypot(r[(i + 1) % r.size()].x - r[i].x, r[(i + 1) % r.size()].y - r[i].y);
  const std::vector<manifold::vec2> flat = walked(w.edge, std::max(0.3, round / 1500));
  const size_t M = flat.size();
  if (M < 3) return out;
  struct Corner {
    V3 p, in, t1, t2, n;       // on the glass; the way the opening is cut; the edge before and after it; the body's facing
    double turn = 0, at = 0, up = 0;  // up: the strip above p along n
    int dirs = 1;
    char off = 0;              // the body jumps to another level here: h(igher) or e (lower)
  };
  std::vector<Corner> ring(M);
  for (size_t i = 0; i < M; ++i) {
    // (an opening that is there already runs straight through the window's facing, whichever way its glass leans)
    const V3 n = w.open && !(w.room > 0) ? V3{0, 0, 1} : s.inward(flat[i].x, flat[i].y);
    for (int k = 0; k < 3; ++k) ring[i].in[k] = n[0] * s.fr.u[k] + n[1] * s.fr.v[k] + n[2] * s.fr.w[k];
    ring[i].p = s.fr.at(flat[i].x, flat[i].y, s.depth(flat[i].x, flat[i].y));
  }
  // The glass is a little uneven where a wiper or a groove meets the edge, and the band would go up and down with it:
  // each place moves along the opening's wall onto the curve that runs evenly through the 4 mm on both sides.
  // Not round a corner: there another part of the body begins (a pillar, then a spoiler).
  {
    std::vector<double> way(M), by(M);
    double all = 0;
    for (size_t i = 0; i < M; ++i) way[i] = all, all += std::hypot(flat[(i + 1) % M].x - flat[i].x, flat[(i + 1) % M].y - flat[i].y);
    const auto turned = [&](size_t i) {
      const auto e1 = flat[i] - flat[(i + M - 1) % M], e2 = flat[(i + 1) % M] - flat[i];
      return std::fabs(std::atan2(e1.x * e2.y - e1.y * e2.x, e1.x * e2.x + e1.y * e2.y));
    };
    tbb::parallel_for(size_t(0), M, [&](size_t i) {
      double reach = std::min(4.0, all / 8);
      for (int side = -1; side <= 1; side += 2) {
        double bend = turned(i);
        for (size_t k = 1; k < M; ++k) {
          const size_t q = side < 0 ? (i + M - k) % M : (i + k) % M;
          double x = side < 0 ? way[i] - way[q] : way[q] - way[i];
          if (x < 0) x += all;
          if (x > reach) break;
          bend += turned(q);
          if (bend > 0.5) reach = x;
        }
      }
      if (turned(i) > 0.5 || reach < 1) return;
      double m[5] = {0, 0, 0, 0, 0}, b[3] = {0, 0, 0};
      for (int side = -1; side <= 1; side += 2)
        for (size_t k = side < 0 ? 0 : 1; k < M; ++k) {
          const size_t q = side < 0 ? (i + M - k) % M : (i + k) % M;
          double x = side < 0 ? way[i] - way[q] : way[q] - way[i];
          if (x < 0) x += all;
          if (x > reach) break;
          const double g = std::exp(-2 * (x / reach) * (x / reach)), h = dot3(plus(ring[q].p, ring[i].p, -1), {s.fr.w[0], s.fr.w[1], s.fr.w[2]});
          x *= side;
          double t = g;
          for (int e = 0; e < 5; ++e, t *= x) {
            m[e] += t;
            if (e < 3) b[e] += t * h;
          }
        }
      // The height at 0 of the parabola through them.
      const double c0 = m[2] * m[4] - m[3] * m[3], c1 = m[2] * m[3] - m[1] * m[4], c2 = m[1] * m[3] - m[2] * m[2], D = m[0] * c0 + m[1] * c1 + m[2] * c2;
      by[i] = std::fabs(D) > 1e-9 ? std::clamp((b[0] * c0 + b[1] * c1 + b[2] * c2) / D, -0.4, 0.4) : 0;
    });
    for (size_t i = 0; i < M; ++i) ring[i].p = plus(ring[i].p, ring[i].in, by[i] / std::max(0.5, ring[i].in[0] * s.fr.w[0] + ring[i].in[1] * s.fr.w[1] + ring[i].in[2] * s.fr.w[2]));
  }
  double length = 0;
  for (size_t i = 0; i < M; ++i) {
    const size_t a = (i + M - 1) % M, b = (i + 1) % M;
    Corner& c = ring[i];
    c.t1 = unit3(plus(c.p, ring[a].p, -1)), c.t2 = unit3(plus(ring[b].p, c.p, -1));
    const auto e1 = flat[i] - flat[a], e2 = flat[b] - flat[i];
    c.turn = std::atan2(e1.x * e2.y - e1.y * e2.x, e1.x * e2.x + e1.y * e2.y);
    c.dirs = c.turn > 0.26 ? int(std::ceil(c.turn / 0.26)) + 1 : 1;
    c.n = {-c.in[0], -c.in[1], -c.in[2]};
    c.at = length, length += std::sqrt(dot3(plus(ring[b].p, c.p, -1), plus(ring[b].p, c.p, -1)));
  }
  out.all = length;
  // The way a section goes out from the edge: `t` turns through a corner.
  const auto along = [&](const Corner& c, int d) {
    if (c.dirs == 1) return unit3(plus(c.t1, c.t2, 1));
    const double k = double(d) / (c.dirs - 1), sn = std::sin(c.turn);
    if (std::fabs(sn) < 1e-3) return k < 0.5 ? c.t1 : c.t2;
    V3 t{0, 0, 0};
    t = plus(t, c.t1, std::sin((1 - k) * c.turn) / sn), t = plus(t, c.t2, std::sin(k * c.turn) / sn);
    return unit3(t);
  };
  const auto facing = [&](int f) {
    const float *a = &mesh.pos[size_t(mesh.idx[size_t(f) * 3]) * 3], *b = &mesh.pos[size_t(mesh.idx[size_t(f) * 3 + 1]) * 3], *c = &mesh.pos[size_t(mesh.idx[size_t(f) * 3 + 2]) * 3];
    return cross3({double(b[0]) - a[0], double(b[1]) - a[1], double(b[2]) - a[2]}, {double(c[0]) - a[0], double(c[1]) - a[1], double(c[2]) - a[2]});
  };
  const auto across = [&](int j) { return 0.04 + w.room + (far_ + kEdge - 0.04) * j / (J - 1); };
  struct Seen {
    double z = NAN;     // the body there, above the strip's start
    double wall = 0;    // how thick it is
    bool hangs = false; // an edge that hangs over the window (a roof spoiler's): air under it, then the body again
  };
  // The body under a point beside the edge, the skin nearest the level it is looked for at. High up when it is inside something that stands there.
  const auto look = [&](const V3& p, const V3& n, const V3* in = nullptr) {
    Seen best;
    const V3 d{-n[0], -n[1], -n[2]};
    double at = 0;
    for (int k = 0; k < 8; ++k) {
      const RayCaster::Hit h = cast.firstHit(plus(p, n, kUp - at), d);
      if (k == 0 && h.face >= 0 && dot3(facing(h.face), d) >= 0) best.z = kUp, best.wall = h.t;  // (it starts inside the body)
      if (h.face < 0 || at + h.t > kUp + kDown) break;
      at += h.t;
      if (dot3(facing(h.face), d) < 0) {
        const double z = kUp - at;
        if (!(std::fabs(best.z) <= std::fabs(z))) {
          best.z = z;
          const RayCaster::Hit back = cast.firstHit(plus(p, n, z - 1e-3), d);
          best.wall = back.face >= 0 ? back.t : 5, best.hangs = false;
          if (in && back.face >= 0 && back.t < 3) {
            const RayCaster::Hit under = cast.firstHit(plus(p, n, z - 2e-3 - back.t), *in);
            best.hangs = under.face >= 0 && under.t < 4 && dot3(facing(under.face), *in) < 0 && (back.t < 1.2 ? under.t > 0.15 : under.t > 0.3 && under.t + back.t > 1.5);
          }
        }
      }
      at += 1e-4;
    }
    return best;
  };
  // How far beside the window the body really begins: a model's own opening is a little wider here and there.
  const auto begins = [&](const V3& p, const V3& o, const V3& n) {
    for (double a = 0; a < kEdge; a += 0.03) {
      const Seen it = look(plus(p, o, a), n);
      if (it.z > -0.9 && it.wall > 0.2) return a;
    }
    return kEdge;
  };
  const auto side = [&](const Corner& c) { return unit3(plus(c.t1, c.t2, 1)); };
  const auto outward = [&](const Corner& c) { return unit3(cross3(side(c), c.in)); };  // away from the window, square to the opening
  // The level and the slope the strip has, all the way round at once: at every step the lines that run closest to the
  // body beside the edge (a groove or a step counts for no more than its width), and of those the ones that go on evenly.
  // So a wiper over the edge does not lift the strip, and a frame that rises gently is followed.
  // Under an edge that hangs over the window there is none, and that edge says nothing about the level beside it.
  {
    std::vector<uint8_t> hangs(M);
    tbb::parallel_for(size_t(0), M, [&](size_t i) {
      const Corner& c = ring[i];
      const V3 n{-c.in[0], -c.in[1], -c.in[2]}, o = outward(c);
      int hang = 0, inner = 0;
      for (double a = 0.04; a < 0.36; a += 0.06) ++inner, hang += look(plus(c.p, o, w.room + a), n, &c.in).hangs;
      hangs[i] = 2 * hang > inner;
    });
    for (size_t i = 0; i < M; ++i) {
      double yes = 0, all_ = 0;
      for (int way = -1; way <= 1; way += 2)
        for (size_t k = way < 0 ? 0 : 1; k < M; ++k) {
          const size_t q = way < 0 ? (i + M - k) % M : (i + k) % M;
          const double off = std::fabs(ring[q].at - ring[i].at);
          if (std::min(off, length - off) > 1.5) break;
          ++all_, yes += hangs[q];
        }
      if (2 * yes > all_) ring[i].off = 'h';
    }
    // (a wiper's arm hangs over a few millimetres only: the band runs on under it)
    for (size_t i = 0; i < M; ++i) {
      if (!ring[i].off || ring[(i + M - 1) % M].off) continue;
      size_t e = i;
      while (e - i < M && ring[(e + 1) % M].off) ++e;
      if (std::fmod(ring[e % M].at - ring[i].at + length, length) < kLeast)
        for (size_t k = i; k <= e; ++k) ring[k % M].off = 0;
    }
  }
  constexpr int U = 41, V = 17;
  constexpr double kLevel = 0.05, kSlope = 0.15, kCap = 0.3;
  std::vector<int> best(M);
  {
    std::vector<float> miss(M * U * V);
    tbb::parallel_for(size_t(0), M, [&](size_t i) {
      const Corner& c = ring[i];
      const V3 n{-c.in[0], -c.in[1], -c.in[2]};
      float* to = &miss[i * U * V];
      if (c.off) return;
      int seen = 0;
      for (int d = 0; d < c.dirs; ++d) {
        const V3 o = unit3(cross3(n, along(c, d)));
        for (int j = 0; j < J; ++j, ++seen) {
          const double a = w.room + 0.02 + (W + 0.4) * j / (J - 1);
          const V3 p = plus(c.p, o, a);
          double skin[4];
          int met = 0;
          double at = 0;
          for (int k = 0; k < 8 && met < 4; ++k) {
            const RayCaster::Hit h = cast.firstHit(plus(p, n, kUp - at), c.in);
            if (h.face < 0) break;
            const bool front = dot3(facing(h.face), c.in) < 0;
            if (k == 0 && !front) skin[met++] = kUp;  // (it starts inside the body)
            at += h.t + 1e-4;
            if (at > kUp + kDown) break;
            if (front) skin[met++] = kUp - at;
          }
          for (int u = 0; u < U; ++u)
            for (int v = 0; v < V; ++v) {
              const double z = (u - U / 2) * kLevel + (v - V / 2) * kSlope * (a - w.room);
              double off = kCap;
              for (int k = 0; k < met; ++k) off = std::min(off, std::fabs(skin[k] - z));
              to[u * V + v] += float(off);
            }
        }
      }
      for (int q = 0; q < U * V; ++q) to[q] = to[q] / seen + float(0.02 * std::fabs((q / V - U / 2) * kLevel));
    });
    // Twice round, and the middle of that: so the start does not count.
    std::vector<float> cost(U * V, 0.0f), then(U * V);
    std::vector<uint16_t> from(2 * M * U * V);
    for (size_t r = 0; r < 2 * M; ++r) {
      const size_t i = r % M;
      const double ds = std::max(0.02, std::fmod(ring[i].at - ring[(i + M - 1) % M].at + length, length));
      float step[U];
      for (int u = 0; u < U; ++u) step[u] = float(u * kLevel * std::min(1.6, 0.8 + 1.2 * u * kLevel / ds));
      tbb::parallel_for(0, U, [&](int u) {
        for (int v = 0; v < V; ++v) {
          float least = INFINITY;
          int by = 0;
          for (int e = 0; e < U; ++e)
            for (int f = std::max(0, v - 1); f <= std::min(V - 1, v + 1); ++f) {
              const float x = cost[size_t(e * V + f)] + step[std::abs(u - e)] + (f == v ? 0.0f : 0.05f);
              if (x < least) least = x, by = e * V + f;
            }
          then[size_t(u * V + v)] = least + float(ds) * miss[(i * U + u) * V + v];
          from[(r * U + u) * V + v] = uint16_t(by);
        }
      });
      std::swap(cost, then);
    }
    int q = int(std::min_element(cost.begin(), cost.end()) - cost.begin());
    for (size_t r = 2 * M; r-- > 0;) {
      if (r >= M / 2 && r < M / 2 + M) best[r % M] = q;
      q = from[r * U * V + q];
    }
  }
  const auto lay = [&](Corner& c, double up, double slope) {
    const V3 og = outward(c);
    c.up = up, c.n = unit3(plus(plus({0, 0, 0}, og, -slope), c.in, -1));
  };
  std::vector<double> level(M);  // of the strip's middle
  for (size_t i = 0; i < M; ++i) {
    const double up = (best[i] / V - U / 2) * kLevel, slope = (best[i] % V - V / 2) * kSlope;
    lay(ring[i], up, slope), level[i] = up + slope * W / 2;
  }
  // Where the body jumps to another level within a millimetre (from a pillar onto a spoiler) the band does not climb: it stays on the level it has the longest.
  {
    std::vector<double> rise(M);
    for (size_t i = 0; i < M; ++i) rise[i] = level[(i + 1) % M] - level[i];
    std::vector<size_t> jumps;
    for (;;) {
      double most = 0.5;
      size_t first = M, last = 0;
      for (size_t i = 0; i < M; ++i) {
        double sum = 0;
        for (size_t k = 0; k < M && std::fmod(ring[(i + k) % M].at - ring[i].at + length, length) < 0.9; ++k) {
          sum += rise[(i + k) % M];
          if (std::fabs(sum) > most) most = std::fabs(sum), first = i, last = i + k;
        }
      }
      if (first == M) break;
      size_t at = first;
      for (size_t k = first; k <= last; ++k)
        if (std::fabs(rise[k % M]) > std::fabs(rise[at % M])) at = k;
      jumps.push_back(at % M);
      for (size_t k = first; k <= last; ++k) rise[k % M] = 0;
    }
    std::sort(jumps.begin(), jumps.end());
    const size_t B = jumps.size();
    const auto span = [&](size_t b) {
      const double l = std::fmod(ring[jumps[(b + 1) % B]].at - ring[jumps[b]].at + length, length);
      return l > 0 ? l : length;
    };
    if (B == 1)
      for (Corner& c : ring) {
        const double by = std::fabs(c.at - ring[jumps[0]].at);
        if (std::min(by, length - by) < 0.6) c.off = 'h';
      }
    if (B > 1) {
      size_t main = 0;
      for (size_t b = 1; b < B; ++b)
        if (span(b) > span(main)) main = b;
      double now = level[jumps[(main + 1) % B]];
      for (size_t k = 1; k < B; ++k) {
        const size_t b = (main + k) % B, a = (jumps[b] + 1) % M, e = jumps[(b + 1) % B];
        if (std::fabs(level[a] - now) < 0.4) now = level[e];
        else
          for (size_t i = a;; i = (i + 1) % M) {
            ring[i].off = level[a] > now ? 'h' : 'e';
            if (i == e) break;
          }
      }
    }
  }
  const auto even = [&](double reach, const std::function<double(size_t)>& of, double middle) {
    std::vector<double> to(M);
    for (size_t i = 0; i < M; ++i) {
      double sum = 0, total = 0;
      std::vector<double> near_;
      for (int way = -1; way <= 1; way += 2)
        for (size_t k = way < 0 ? 0 : 1; k < M; ++k) {
          const size_t q = way < 0 ? (i + M - k) % M : (i + k) % M;
          double off = std::fabs(ring[q].at - ring[i].at);
          off = std::min(off, length - off);
          if (off > reach) break;
          if (ring[q].off) continue;
          const double x = of(q);
          if (middle > 0) near_.push_back(x);
          else {
            const double g = std::exp(-4.5 * (off / reach) * (off / reach));
            sum += g * x, total += g;
          }
        }
      const size_t half = size_t(middle * near_.size());
      if (!near_.empty()) std::nth_element(near_.begin(), near_.begin() + half, near_.end()), to[i] = near_[half];
      else to[i] = total > 0 ? sum / total : of(i);
    }
    return to;
  };
  const auto smooth = [&] {
    std::vector<double> slope(M);
    for (size_t i = 0; i < M; ++i) slope[i] = dot3(ring[i].n, outward(ring[i])) / std::min(-0.5, dot3(ring[i].n, ring[i].in));
    const std::vector<double> up = even(1.2, [&, m = even(2.0, [&](size_t q) { return ring[q].up; }, 0.5)](size_t q) { return m[q]; }, 0);
    const std::vector<double> sl = even(1.2, [&, m = even(2.0, [&](size_t q) { return slope[q]; }, 0.5)](size_t q) { return m[q]; }, 0);
    for (size_t i = 0; i < M; ++i) lay(ring[i], up[i], sl[i]);
  };
  smooth();
  // Then laid exactly on what is close to it.
  for (int turn = 0; turn < 2; ++turn) {
    std::vector<std::array<double, 2>> next(M);
    tbb::parallel_for(size_t(0), M, [&](size_t i) {
      const Corner& c = ring[i];
      const V3 og = outward(c), n{-c.in[0], -c.in[1], -c.in[2]};
      const double slope = dot3(c.n, og) / std::min(-0.5, dot3(c.n, c.in));
      next[i] = {c.up, slope};
      double S[3] = {0, 0, 0}, b[2] = {0, 0};
      int met = 0;
      for (int d = 0; d < c.dirs; ++d) {
        const V3 o = unit3(cross3(n, along(c, d)));
        for (int j = 0; j < J; ++j) {
          const double a = 0.02 + (W + 0.35) * j / (J - 1), out_ = a * dot3(o, og);
          const Seen it = look(plus(plus(c.p, o, a + w.room), n, c.up + slope * out_), n);
          if (!(std::fabs(it.z) < 0.2)) continue;
          const double g = 1 - it.z * it.z / 0.04;
          S[0] += g, S[1] += g * out_, S[2] += g * out_ * out_, b[0] += g * it.z, b[1] += g * out_ * it.z, ++met;
        }
      }
      if (met < 4 * c.dirs) return;
      S[0] += 0.5, S[2] += 0.5;  // (few of them do not turn it far)
      const double D = S[0] * S[2] - S[1] * S[1];
      if (!(D > 1e-9)) return;
      next[i] = {c.up + std::clamp((b[0] * S[2] - b[1] * S[1]) / D, -0.2, 0.2), std::clamp(slope + std::clamp((S[0] * b[1] - S[1] * b[0]) / D, -0.4, 0.4), -1.2, 1.2)};
    });
    for (size_t i = 0; i < M; ++i) lay(ring[i], next[i][0], next[i][1]);
    smooth();
  }
  // The sections, one after another round the window.
  struct Section {
    size_t corner;
    int dir;
    V3 q, o, n, t, g;          // where the opening's wall meets the strip, its way out, its facing, along the edge; up the opening's wall
    double start = 0;          // where the body begins: a model's own opening is a little wider here and there
    double reach = 0;
    bool joined = false;       // it meets the band of the next window half way
    bool high = false;         // the body stands higher than the band there
    char off = 0;              // why it has none: t(ape), e(nds: the body ends there), s(mall gap), h(igher, or something hangs over it)
    double tall = 1;           // its share of the height: a loose end goes down into the body
    int fan = -1;              // round a corner that points into the window all sections run to one point: `to`
    V3 to;
    double stretch = 1;        // how much longer that way is than the band is wide
    double z[J], wall[J];
  };
  std::vector<Section> all;
  for (size_t i = 0; i < M; ++i)
    for (int d = 0; d < ring[i].dirs; ++d) {
      Section c{};
      const Corner& r = ring[i];
      const V3 t = along(r, d);
      const double k = 1 / std::min(-0.5, dot3(r.in, r.n));
      c.corner = i, c.dir = d, c.n = r.n, c.g = plus({0, 0, 0}, r.in, k), c.q = plus(r.p, r.in, -r.up), c.off = r.off;
      c.o = unit3(cross3(r.n, t)), c.t = cross3(c.o, r.n);
      all.push_back(c);
    }
  std::vector<const Edged*> others;
  for (const Edged& o : windows) {
    if (&o == &w || o.line.empty()) continue;
    double least = INFINITY;
    for (size_t i = 0; i < M; i += 2) least = std::min(least, toLine(o.line, ring[i].p));
    if (least < 2 * far_ + o.band.width + 1) others.push_back(&o);
  }
  const auto beside = [&](Section& c) {
    for (int j = 0; j < J; ++j) {
      const Seen it = look(plus(c.q, c.o, across(j) * c.stretch), c.n, &ring[c.corner].in);
      c.z[j] = it.z, c.wall[j] = it.wall;
    }
  };
  tbb::parallel_for(size_t(0), all.size(), [&](size_t i) {
    Section& c = all[i];
    int hang = 0, inner = 0;
    if (!w.cut && !(w.room > 0)) c.start = begins(c.q, c.o, c.n);
    for (int j = 0; j < J; ++j) {
      const V3 p = plus(c.q, c.o, across(j));
      const Seen it = look(p, c.n, &ring[c.corner].in);
      c.z[j] = it.z, c.wall[j] = it.wall;
      if (across(j) > w.room + c.start && across(j) < w.room + c.start + 0.35) ++inner, hang += it.hangs;
      for (const TapeSpot& t : tape)
        if (across(j) < W + w.room + 0.1 && std::hypot(p[0] - t.at[0], p[1] - t.at[1], p[2] - t.at[2]) < t.r + H + 0.1) c.off = 't';
    }
    if (!c.off && 2 * hang > inner) c.off = 'h';
  });
  const size_t N = all.size();
  const auto place = [&](size_t i) { return ring[all[i].corner].at; };
  const auto evenly = [&](const std::vector<double>& v, double reach, bool middle) {
    std::vector<double> to(N);
    for (size_t i = 0; i < N; ++i) {
      double sum = 0, total = 0;
      std::vector<double> some;
      for (int way = -1; way <= 1; way += 2)
        for (size_t k = way < 0 ? 0 : 1; k < N; ++k) {
          const size_t q = way < 0 ? (i + N - k) % N : (i + k) % N;
          double off = std::fabs(place(q) - place(i));
          off = std::min(off, length - off);
          if (off > reach) break;
          if (middle) some.push_back(v[q]);
          else {
            const double g = std::exp(-4.5 * (off / reach) * (off / reach));
            sum += g * v[q], total += g;
          }
        }
      if (middle) std::nth_element(some.begin(), some.begin() + some.size() / 2, some.end()), to[i] = some[some.size() / 2];
      else to[i] = sum / total;
    }
    return to;
  };
  {
    std::vector<double> v(N);
    for (size_t i = 0; i < N; ++i) v[i] = all[i].start;
    v = evenly(evenly(v, 0.8, true), 0.8, false);
    for (size_t i = 0; i < N; ++i) all[i].start = v[i];
  }
  tbb::parallel_for(size_t(0), N, [&](size_t i) {
    Section& c = all[i];
    // How far out the body still carries it. A line in the body, narrower than 0.35, is bridged.
    const auto good = [&](int j) { return c.z[j] > -0.2; };
    int first = 0, last = -1;
    while (first < J && !good(first)) ++first;
    if (first < J && across(first) - w.room - c.start < 0.9 * W) {
      for (int j = first; j < J; ++j) {
        if (good(j)) last = j;
        else if (across(j) - across(last) > 0.35) break;
      }
    }
    c.reach = last < 0 ? 0 : last == J - 1 ? far_ + kEdge + w.room : across(last);
    double want = W + w.room + c.start;
    // Beside another window: half way, and one band when the gap is too small for two.
    for (const Edged* o : others) {
      const double most = want + kSlot / 2;
      for (double a = 0; a <= most; a += 0.02) {
        const double off = toLine(o->line, plus(c.q, c.o, a));
        if (o->band.on()) {
          if (off > a) continue;
          if (a <= o->band.width + o->room + kEdge + kSlot / 2 && a + 0.02 <= want + kSlot / 2) want = a + 0.02, c.joined = true;
          break;
        }
        if (off < 0.05) {
          want = std::min(want, a);
          break;
        }
      }
    }
    if (c.reach < want - 1e-6) c.joined = false;
    c.reach = std::min(c.reach, want);
    int over = 0, on = 0;
    for (int j = 0; j < J; ++j)
      if (across(j) > w.room + c.start && across(j) < want) ++on, over += c.z[j] > H;
    c.high = over > 0.5 * on;
  });
  // (what hangs over does so along some length)
  {
    std::vector<double> v(N);
    for (size_t i = 0; i < N; ++i) v[i] = all[i].off == 'h';
    v = evenly(v, 3, true);
    for (size_t i = 0; i < N; ++i)
      if (all[i].off != 't') all[i].off = v[i] > 0.5 || ring[all[i].corner].off == 'h' ? 'h' : all[i].off == 'h' ? 0 : all[i].off;
  }
  for (size_t i = 0; i < N; ++i) {
    if (all[i].off != 'h' || all[(i + N - 1) % N].off == 'h') continue;
    size_t e = i;
    while (e - i < N && all[(e + 1) % N].off == 'h') ++e;
    if (std::fmod(place(e % N) - place(i) + length, length) < kLeast)
      for (size_t k = i; k <= e; ++k)
        if (!ring[all[k % N].corner].off) all[k % N].off = 0;
  }
  // It ends before what hangs over, not on it: back to where nothing of that is under the band any more, and a little further.
  for (const int way : {-1, 1}) {
    const auto after_ = [&](size_t i) { return way < 0 ? (i + N - 1) % N : (i + 1) % N; };
    std::vector<size_t> ends;
    for (size_t i = 0; i < N; ++i)
      if (all[i].off == 'h' && !all[after_(i)].off) ends.push_back(i);
    for (const size_t end : ends) {
      double clear = place(end);
      for (size_t i = after_(end); i != end && !all[i].off; i = after_(i)) {
        double by = std::fabs(place(i) - place(end)), since = std::fabs(place(i) - clear);
        by = std::min(by, length - by), since = std::min(since, length - since);
        if (by > 3 || since > 0.15) break;
        int up = 0;
        for (int j = 0; j < J; ++j) up += across(j) < w.room + all[i].start + W && all[i].z[j] > 0.6 * H;
        if (up > 1) clear = place(i);
        all[i].off = 'h';
      }
    }
  }
  // Where the body dips away under it the band goes on, and its foot goes down to what is there: over a short stretch, or
  // all along a step (a windscreen's foot behind the bonnet) with the body close under all of its width.
  const auto span = [&](size_t i) { return all[i].reach - w.room - all[i].start; };
  const auto thin = [&](size_t i) { return !all[i].off && !all[i].joined && span(i) < std::max(0.2, 0.4 * W); };
  for (size_t i = 0; i < N; ++i) {
    if (!thin(i) || thin((i + N - 1) % N)) continue;
    size_t e = i;
    bool there = true;
    size_t close = 0;
    while (e - i < N && thin(e % N)) {
      const Section& c = all[e % N];
      int some = 0, near_ = 0, of = 0;
      for (int j = 0; j < J; ++j)
        if (across(j) > w.room + c.start && across(j) < w.room + c.start + W) ++of, some += c.z[j] > -1, near_ += c.z[j] > -0.8;
      there = there && some > 2, close += 4 * near_ >= 3 * of, ++e;
    }
    if (there && e - i < N && (std::fmod(place(e % N) - place(i) + length, length) < 3 || 10 * close >= 9 * (e - i)) && !all[e % N].off && !all[(i + N - 1) % N].off)
      for (size_t k = i; k < e; ++k) all[k % N].reach = w.room + all[k % N].start + W;
  }
  // Where it has to be narrower it becomes so gently.
  {
    std::vector<double> r(N);
    for (int pass = 0; pass < 2; ++pass) {
      for (size_t i = 0; i < N; ++i) {
        double v = pass ? 0 : INFINITY;
        int n = 0;
        for (int way = -1; way <= 1; way += 2)
          for (size_t k = way < 0 ? 0 : 1; k < N; ++k) {
            const size_t q = way < 0 ? (i + N - k) % N : (i + k) % N;
            double off = std::fabs(place(q) - place(i));
            off = std::min(off, length - off);
            if (off > 0.35) break;
            if (all[i].joined || all[q].joined) continue;
            if (pass) v += all[q].reach - all[q].start, ++n;
            else v = std::min(v, all[q].reach - all[q].start);
          }
        r[i] = all[i].joined || !(pass ? n > 0 : std::isfinite(v)) ? all[i].reach : all[i].start + (pass ? v / n : v);
      }
      for (size_t i = 0; i < N; ++i) all[i].reach = r[i];
    }
  }
  for (Section& c : all)
    if (!c.off && c.reach - w.room - c.start < (c.joined ? 0.1 : std::max(0.2, 0.4 * W))) c.off = c.joined ? 's' : 'e';
  // A corner that points into the window: the sections beside it would cross further out than the outline's own middle
  // line there. All of them run to one point instead, where the outer sides of the two straight parts meet: a mitre.
  std::vector<double> own(N, INFINITY);  // how far out a section meets one from further along the edge
  tbb::parallel_for(size_t(0), N, [&](size_t i) {
    const Section& c = all[i];
    for (size_t q = 0; q < N; ++q) {
      double off = std::fabs(place(q) - place(i));
      off = std::min(off, length - off);
      if (off > 14 || off < 1e-9) continue;
      const V3 d = plus(all[q].q, c.q, -1);
      const double by = dot3(d, c.o), far2 = dot3(d, d);
      if (by > 0.02 + 1e-9 && far2 < 16 * far_ * far_ * (1 + by)) own[i] = std::min(own[i], std::max(0.0, (far2 - 0.0004) / (2 * by - 0.04)));
    }
  });
  std::vector<uint8_t> apart(N, 0);  // the run breaks after this one
  int fans = 0;
  {
    const auto tight = [&](size_t i) { return own[i % N] < all[i % N].reach; };
    size_t from = 0;
    while (from < N && tight(from)) ++from;
    for (size_t i = from + 1; from < N && i < from + N;) {
      if (!tight(i)) {
        ++i;
        continue;
      }
      size_t e = i;
      while (tight(e + 1)) ++e;
      Section &a = all[i % N], &b = all[e % N];
      double turned = 0;
      for (size_t k = i; k <= e; ++k) turned += all[k % N].dir ? 0 : ring[all[k % N].corner].turn;
      const double R = std::min(a.reach, b.reach);
      // Where the two outer sides meet: the outer line of one, up to the other's.
      const V3 ca = plus(a.q, a.o, R), cb = plus(b.q, b.o, R), gap = plus(cb, ca, -1);
      const double cos_ = dot3(a.t, b.t), D = 1 - cos_ * cos_;
      const double la = D > 1e-9 ? (dot3(gap, a.t) - cos_ * dot3(gap, b.t)) / D : 0, lb = D > 1e-9 ? (cos_ * dot3(gap, a.t) - dot3(gap, b.t)) / D : 0;
      const V3 ma = plus(ca, a.t, la), mb = plus(cb, b.t, lb), C = plus(ma, plus(mb, ma, -1), 0.5);
      // (each next one further round it, the same way)
      bool good = R > w.room + std::max(a.start, b.start) + 0.1 && D > 0.004 && std::fabs(la) < 1 && std::fabs(lb) < 1 && dot3(plus(ma, mb, -1), plus(ma, mb, -1)) < 0.04;
      for (size_t k = i; k < e && good; ++k) {
        const Section &p = all[k % N], &q = all[(k + 1) % N];
        good = p.corner == q.corner || dot3(cross3(plus(p.q, C, -1), plus(q.q, C, -1)), p.n) * dot3(cross3(plus(a.q, C, -1), plus(b.q, C, -1)), p.n) > 0;
      }
      if (good) {
        for (size_t k = i; k <= e; ++k) {
          Section& c = all[k % N];
          const V3 d = plus(C, c.q, -1);
          const double up = dot3(d, c.n), start = c.start + w.room, l = std::sqrt(std::max(1e-9, dot3(d, d) - up * up));
          c.o = unit3(plus(d, c.n, -up)), c.t = cross3(c.o, c.n), c.fan = fans, c.to = C, c.reach = R;
          c.stretch = std::max(0.2, (l - start) / (R - start));
          beside(c);
        }
        ++fans;
      } else if (turned < -0.35) {
        // (two sides too close together for that: each to the middle between them, and none round the tip)
        size_t tip = i;
        for (size_t k = i; k <= e; ++k)
          if (ring[all[k % N].corner].turn < ring[all[tip % N].corner].turn) tip = k;
        apart[tip % N] = 1;
        for (size_t k = i; k <= e; ++k) {
          Section& c = all[k % N];
          double by = std::fabs(place(k % N) - place(tip % N));
          by = std::min(by, length - by);
          c.reach = std::min(c.reach, own[k % N] + 0.04);
          if (by < 1.5 * c.reach || c.reach < 0.2) c.off = c.off ? c.off : 'e';
          c.joined = true;
        }
      }
      i = e + 1;
    }
  }
  // (small dents in the edge do not make neighbours cross)
  for (int pass = 0; pass < 12; ++pass) {
    bool any = false;
    std::vector<V3> to(N);
    for (size_t i = 0; i < N; ++i) to[i] = all[i].o;
    for (size_t i = 0; i < N; ++i) {
      const size_t e = (i + 1) % N;
      const Section &p = all[i], &q = all[e];
      if (p.corner == q.corner || p.fan >= 0 || q.fan >= 0) continue;
      const V3 step = plus(plus(q.q, q.o, q.reach), plus(p.q, p.o, p.reach), -1), along_ = plus(q.q, p.q, -1);
      if (dot3(step, along_) > 0.15 * dot3(along_, along_)) continue;
      any = true;
      const V3 mid = unit3(plus(p.o, q.o, 1));
      if (ring[p.corner].dirs == 1) to[i] = unit3(plus(p.o, mid, 1));
      if (ring[q.corner].dirs == 1) to[e] = unit3(plus(q.o, mid, 1));
    }
    if (!any) break;
    for (size_t i = 0; i < N; ++i) all[i].o = unit3(plus(to[i], all[i].n, -dot3(to[i], all[i].n))), all[i].t = cross3(all[i].o, all[i].n);
  }
  // The section's points: its foot, up the inner side, over the rounded top, down the outer side.
  // `flat` is across and up, `at` where they are: the inner side goes up the way the opening does, and above the body
  // straight ahead when the glass leans inwards there, so that it does not stand in the way of the glass.
  using P2 = std::array<double, 2>;
  constexpr int kInner = 3;  // the points of the inner side
  struct Shape {
    std::array<P2, K> flat;
    std::array<V3, K> at;
  };
  const auto points = [&](const Section& c, const std::array<double, K>* feet, Shape& to) {
    const Corner& r = ring[c.corner];
    const double R = c.reach, start = w.cut ? 0.0 : w.room + c.start + 0.03, span = R - w.room - c.start, h = H * c.tall;
    const double rl = std::min(0.32 * span, H), rv = 0.7 * h;
    const V3 ob = unit3(cross3(r.n, side(r)));
    const auto foot = [&](double a) {
      double z = -0.15;
      for (int j = 0; j < J; ++j)
        if (std::fabs(across(j) - a) < 0.14 && std::isfinite(c.z[j]) && c.z[j] < 0.5) z = std::min(z, c.z[j] - std::min(0.15, 0.5 * c.wall[j]));
      return z - deeper;
    };
    // (in an opening that is there already it goes down to the body, not further: farther in lies the glass)
    const double z0 = feet ? (*feet)[0] : w.cut ? foot(start + 0.05) : std::max(foot(start + 0.05), -0.9);
    V3 ahead = plus(c.g, c.g, 0);
    if (dot3(s.fr.w, c.n) < -0.5) ahead = plus({0, 0, 0}, s.fr.w, 1 / dot3(s.fr.w, c.n));
    const double lean = w.cut ? std::max(0.0, dot3(plus(ahead, c.g, -1), ob)) : 0;
    double edge = 0;
    for (int j = 0; j < J; ++j)
      if (across(j) < start + 0.15 && std::isfinite(c.z[j])) edge = std::min(edge, c.z[j]);
    const double zb = std::clamp(edge, z0 + 0.03, -0.02);
    // The inner side at a level: where it is, and how far inside the edge (what this build cuts goes a hair over it).
    const double over = w.cut ? kOver / std::max(0.5, std::cos(r.turn > 0.26 ? r.turn / 2 : 0.0)) : 0.0;
    const auto inner = [&](double z, double& back) {
      const double up = std::max(0.0, z - zb), out_ = lean * up;
      back = -std::max(0.0, over - out_);
      return plus(plus({0, 0, 0}, c.g, z), ob, std::max(0.0, out_ - over));
    };
    const double z[kInner] = {z0, zb, h - rv};
    int k = 0;
    const bool pivot = w.cut && r.turn > 0.26;  // (a corner turns about one inner point)
    for (; k < kInner; ++k) {
      double back = 0;
      const V3 p = inner(z[k], back);
      to.at[k] = plus(plus(c.q, p, 1), pivot ? ob : c.o, start + back);
      to.flat[k] = {dot3(p, c.o) + start + back, z[k]};
    }
    double none = 0;
    const V3 top = inner(h, none);
    const double from = dot3(top, c.o) + start, shift = dot3(top, c.t);
    std::array<P2, K> a;
    for (const double t : {0.45, 0.9, 1.25}) a[k++] = {from + rl * (1 - std::cos(t)), h - rv + rv * std::sin(t)};
    a[k++] = {from + rl, h};
    const double end = std::max(R, from + 2 * rl + 0.02);
    a[k++] = {end - rl, h};
    if (c.joined) {
      for (const double t : {0.3, 0.55, 0.8}) a[k++] = {end - rl * (1 - t), h};
      a[k++] = {end, h};
    } else {
      for (const double t : {1.25, 0.9, 0.45}) a[k++] = {end - rl * (1 - std::cos(t)), h - rv + rv * std::sin(t)};
      a[k++] = {end, h - rv};
    }
    a[k++] = {end, foot(end)};
    a[k++] = {end - (end - start) / 3, foot(end - (end - start) / 3)};
    a[k++] = {end - (end - start) * 2 / 3, foot(end - (end - start) * 2 / 3)};
    // (round an inward corner all of it is drawn out evenly to the point where the sides meet)
    const double full = c.fan < 0 ? end : std::sqrt(std::max(1e-9, dot3(plus(c.to, c.q, -1), plus(c.to, c.q, -1)) - std::pow(dot3(plus(c.to, c.q, -1), c.n), 2)));
    for (int q = kInner; q < K; ++q) {
      const double part = (a[q][0] - start) / (end - start), x = start + part * (full - start), up = feet && q > 11 ? (*feet)[q] : a[q][1];
      to.flat[q] = {x, up};
      to.at[q] = plus(plus(plus(c.q, c.o, x), c.n, up), c.t, q < 7 ? shift : 0);
    }
  };
  // From section a, `count` of them; closed when it runs all the way round.
  const auto sweep = [&](size_t a, size_t count, bool closed) {
    std::vector<Shape> shape(count);
    std::vector<std::array<double, K>> feet(count);
    for (size_t i = 0; i < count; ++i) {
      points(all[(a + i) % N], nullptr, shape[i]);
      for (int k = 0; k < K; ++k) feet[i][k] = shape[i].flat[k][1];
    }
    // (the foot is no rougher along the edge than across it)
    for (int pass = 0; pass < 2; ++pass) {
      const auto was = feet;
      for (size_t i = 0; i < count; ++i)
        for (const int k : {0, 12, 13, 14})
          for (const int by : {-1, 1}) {
            if (!closed && (i + by >= count)) continue;
            feet[i][k] = std::min(feet[i][k], was[(i + count + by) % count][k]);
          }
    }
    for (size_t i = 0; i < count; ++i) points(all[(a + i) % N], &feet[i], shape[i]);
    // The solid through some of the sections.
    const auto solid = [&](size_t first, size_t many, bool ring_, MeshGL64& gl) {
      gl = MeshGL64();
      gl.numProp = 3;
      std::vector<std::array<uint64_t, K>> id(many);
      for (size_t n = 0; n < many; ++n) {
        const size_t i = (first + n) % count, at = (a + i) % N, was = (a + (i + count - 1) % count) % N;
        const Section &c = all[at], &b = all[was];
        const Corner& r = ring[c.corner];
        for (int k = 0; k < K; ++k) {
          const bool same = n > 0 && ((w.cut && r.turn > 0.26 && k < kInner && b.corner == c.corner) || (c.fan >= 0 && c.fan == b.fan && (k == 11 || k == 12)));
          if (same) {
            id[n][k] = id[n - 1][k];
            continue;
          }
          const V3& p = shape[i].at[k];
          id[n][k] = gl.vertProperties.size() / 3;
          gl.vertProperties.insert(gl.vertProperties.end(), p.begin(), p.end());
        }
      }
      const auto tri = [&](uint64_t p, uint64_t q, uint64_t r) {
        if (p != q && q != r && p != r) gl.triVerts.insert(gl.triVerts.end(), {p, q, r});
      };
      for (size_t n = 0; n + (ring_ ? 0 : 1) < many; ++n) {
        const auto &p = id[n], &q = id[(n + 1) % many];
        for (int k = 0; k < K; ++k) {
          const int e = (k + 1) % K;
          tri(p[k], q[k], q[e]), tri(p[k], q[e], p[e]);
        }
      }
      if (!ring_)
        for (const size_t n : {size_t(0), many - 1}) {
          SimplePolygon face;
          for (const P2& p : shape[(first + n) % count].flat) face.push_back({p[0], p[1]});
          // (the section runs clockwise: up its inner side, then outwards)
          std::reverse(face.begin(), face.end());
          for (const auto& t : manifold::Triangulate({face}, 1e-9)) {
            const auto v = [&](int k) { return id[n][size_t(K - 1 - t[k])]; };
            if (n == 0) tri(v(0), v(2), v(1));
            else tri(v(0), v(1), v(2));
          }
        }
      Manifold m(gl);
      if (m.Status() == Manifold::Error::NoError && m.Volume() < 0) {
        for (size_t t = 0; t + 2 < gl.triVerts.size(); t += 3) std::swap(gl.triVerts[t + 1], gl.triVerts[t + 2]);
        m = Manifold(gl);
      }
      return m.Status() == Manifold::Error::NoError ? m : Manifold();
    };
    MeshGL64 gl;
    Manifold m = solid(0, count, closed, gl);
    // Does it run through itself somewhere? Then piece by piece, joined.
    std::vector<float> pos(gl.vertProperties.begin(), gl.vertProperties.end());
    const std::vector<uint32_t> idx(gl.triVerts.begin(), gl.triVerts.end());
    const std::vector<uint8_t> through = crossingTriangles(pos, idx);
    const size_t bad = size_t(std::count(through.begin(), through.end(), 1));
    if (bad || m.IsEmpty()) {
      std::vector<Manifold> bits;
      for (size_t i = 0; i + (closed ? 0 : 1) < count; ++i) {
        MeshGL64 none;
        const Manifold b = solid(i, 2, false, none);
        if (!b.IsEmpty() && b.Volume() > 0) bits.push_back(b);
      }
      if (!bits.empty()) m = Manifold::BatchBoolean(bits, OpType::Add);
    }
    if (std::getenv("ANVIL_DEBUG")) std::fprintf(stderr, "[band] %zu sections of %zu%s: %.3f mm3, crossing itself %zu, fans %d\n", count, N, closed ? ", closed" : "", m.IsEmpty() ? 0.0 : m.Volume(), bad, fans);
    if (!m.IsEmpty() && m.Volume() > 0) out.parts.push_back(m.Simplify(0.004));
  };
  // Where it has to stop within 2 mm past a corner it stops before that corner: no stub round it.
  {
    std::vector<char> stop(N, 0);
    for (size_t i = 0; i < N; ++i)
      for (int by = -1; by <= 1; by += 2) {
        const size_t gap = by < 0 ? (i + 1) % N : (i + N - 1) % N;
        if (all[i].off || (all[gap].off != 'h' && all[gap].off != 'e')) continue;
        size_t last = N;
        for (size_t k = 0; k < N; ++k) {
          const size_t q = by < 0 ? (i + N - k) % N : (i + k) % N;
          const double away = std::fabs(place(q) - place(i));
          if (all[q].off || std::min(away, length - away) > 2) break;
          if (ring[all[q].corner].turn > 0.5) last = k;
        }
        if (last == N) continue;
        const size_t corner = by < 0 ? (i + N - last) % N : (i + last) % N;
        for (size_t k = 0; k < N; ++k) {
          const size_t q = by < 0 ? (i + N - k) % N : (i + k) % N;
          const double away = std::fabs(place(q) - place(corner));
          if (all[q].off || (k > last && std::min(away, length - away) > 0.3)) break;
          stop[q] = all[gap].off;
        }
      }
    for (size_t i = 0; i < N; ++i)
      if (stop[i]) all[i].off = stop[i];
  }
  // Runs of sections: broken where there is none.
  std::vector<uint8_t> breakAfter(N, 0);
  bool broken = false;
  for (size_t i = 0; i < N; ++i) {
    const size_t e = (i + 1) % N;
    breakAfter[i] = all[i].off || all[e].off || apart[i];
    broken = broken || breakAfter[i];
  }
  if (!broken) sweep(0, N, true);
  else {
    size_t start = 0;
    while (!breakAfter[start]) ++start;
    for (size_t i = 1; i <= N;) {
      size_t e = i;
      while (e < N && !breakAfter[(start + e) % N]) ++e;
      const size_t a = (start + i) % N, count = e - i + 1;
      const double long_ = count == N ? length : std::fmod(place((start + e) % N) - place(a) + length, length);
      if (!all[a].off) {
        if (count > 1 && long_ > std::max(3.0, 4 * W)) {
          // (a loose end goes down into the body, rounded)
          const double nose = std::min(0.8, long_ / 4);
          for (size_t k = 0; k < count; ++k) {
            Section& c = all[(a + k) % N];
            const double by = std::fmod(place((a + k) % N) - place(a) + length, length), left = 1 - std::min({by, long_ - by, nose}) / nose;
            c.tall = std::max(0.12, std::sqrt(std::max(0.0, 1 - left * left)));
          }
          sweep(a, count, false);
        } else  // (a short bit is no seal)
          for (size_t k = 0; k < count; ++k) all[(a + k) % N].off = 'e';
      }
      i = e + 1;
    }
  }
  for (size_t i = 0; i < N; ++i) {
    const size_t e = (i + 1) % N;
    const double step = std::fmod(place(e) - place(i) + length, length);
    const char why = all[i].off ? all[i].off : all[e].off;
    if (why) (why == 't' ? out.tape : why == 's' ? out.tight : why == 'h' ? out.high : out.ends) += step;
    else if (all[i].high) out.high += step;
    else {
      out.made += step;
      if (!all[i].joined && all[i].reach - w.room - all[i].start < 0.85 * W) out.narrow += step;
    }
  }
  return out;
}

// ---- The change made in the body ----
using work::Named;
/** An outline's points and facing, or a plain word about which window has a damaged one. */
std::vector<V3> pointsOf(const nlohmann::json& of, const std::string& name) {
  std::vector<V3> pts;
  bool good = of.contains("points") && of["points"].is_array();
  if (good)
    for (const auto& p : of["points"]) {
      good = good && p.is_array() && p.size() == 3 && p[0].is_number() && p[1].is_number() && p[2].is_number();
      if (good) pts.push_back({p[0].get<double>(), p[1].get<double>(), p[2].get<double>()});
    }
  if (!good) throw StepError(name + ": its outline is damaged. Remove this window and draw it again.");
  return pts;
}
V3 facingOf(const nlohmann::json& of, const std::string& name) {
  if (!of.contains("normal") || !of["normal"].is_array() || of["normal"].size() != 3 || !of["normal"][0].is_number() || !of["normal"][1].is_number() || !of["normal"][2].is_number())
    throw StepError(name + ": its outline is damaged. Remove this window and draw it again.");
  return {of["normal"][0].get<double>(), of["normal"][1].get<double>(), of["normal"][2].get<double>()};
}
/** How deep one side of a plug lies: a depth, as far out as the cut begins, or through the wall and at least that deep. */
struct Side {
  enum { At, Front, Back } kind = At;
  double d = 0;
  double at(const glass::Surface& s, double x, double y) const { return kind == At ? d : kind == Front ? -s.front.at(x, y) : std::max(d, s.back.at(x, y)); }
};
/** A solid still to be made on a window's glass (all of them are made side by side). */
struct Plug {
  Polygons area;
  Side front, back;
  std::shared_ptr<const glass::Surface> on;  // none: the window's own glass
  Manifold make(const glass::Surface& own) const {
    const glass::Surface& s = on ? *on : own;
    return glass::between(area, s, [&](double x, double y) { return front.at(s, x, y); }, [&](double x, double y) { return back.at(s, x, y); });
  }
};
/** On a single skin: how deep what closes a hole may go, and not out again through the other side of a narrow body. */
double airBehind(const glass::Surface& s, const Polygons& hole, const RayCaster& body) {
  double lo[2] = {INFINITY, INFINITY}, hi[2] = {-INFINITY, -INFINITY};
  for (const SimplePolygon& r : hole)
    for (const auto& q : r) lo[0] = std::min(lo[0], q.x), lo[1] = std::min(lo[1], q.y), hi[0] = std::max(hi[0], q.x), hi[1] = std::max(hi[1], q.y);
  std::vector<double> deep;
  for (int a = 0; a < 12; ++a)
    for (int b = 0; b < 12; ++b) {
      const double x = lo[0] + (hi[0] - lo[0]) * (a + 0.5) / 12, y = lo[1] + (hi[1] - lo[1]) * (b + 0.5) / 12;
      if (glass::edgeDistance(hole, x, y) > 0) continue;
      const V3 n = s.inward(x, y);
      V3 in{0, 0, 0};
      for (size_t k = 0; k < 3; ++k) in[k] = n[0] * s.fr.u[k] + n[1] * s.fr.v[k] + n[2] * s.fr.w[k];
      deep.push_back(1 + body.first(plus(s.fr.at(x, y, s.depth(x, y)), in, 1), in));
    }
  if (deep.empty()) return kAir;
  // (a tenth of it: something small that stands inside does not count, a side that comes closer at one end does)
  std::nth_element(deep.begin(), deep.begin() + std::ptrdiff_t(deep.size() / 10), deep.end());
  return std::clamp(deep[deep.size() / 10] - 0.3, 1.5, kAir);
}
struct Tool {
  Manifold solid;
  std::string name;
  bool skin = false;  // for a window in a single skin
  Manifold free = {};  // where tape does not count (work::Named)
};
struct Tools {
  std::vector<Tool> adds, pockets, through;  // put on; cut away with the faces left there; an opening (on a single skin no faces)
  bool empty() const { return adds.empty() && pockets.empty() && through.empty(); }
};
/** A tool's name ends on what it is and whose, so that work::Done::missed tells which ones met nothing; only the window's own name is for the user. */
std::string toolName(const std::string& window, char kind, size_t which) { return window + "\n" + kind + std::to_string(which); }
std::string windowOf(const std::string& tool) { return tool.substr(0, tool.find('\n')); }
/** Windows in a single skin: one line for all of them. */
std::string noSeatFor(const std::vector<std::string>& windows) {
  std::vector<std::string> names;
  for (std::string n : windows) {
    if (const size_t at = n.find(" (mirrored)"); at != std::string::npos) n.erase(at);
    if (std::find(names.begin(), names.end(), n) == names.end()) names.push_back(n);
  }
  std::string all;
  for (size_t i = 0; i < names.size(); ++i) all += (i ? i + 1 == names.size() ? " and " : ", " : "") + (i ? std::string(1, char(std::tolower((unsigned char)names[i][0]))) + names[i].substr(1) : names[i]);
  return all + ": the body is a single skin here, so there is no wall for a seat. Only the opening is made";
}
/**
 * On a single skin what is put on and sunk is made first, as if there were a wall: so a sunk pane becomes part of the
 * skin. The openings come after it, and leave no faces hanging in the air.
 */
work::Done makeIn(const work::Body& body, const Mesh& mesh, work::Change what, const Tape& tape) {
  what.tidy = 0.003;  // (nobody sees that much, and fewer small triangles leave far fewer hairlines along the cuts)
  if (!body.anySkin() || (what.adds.empty() && what.pockets.empty())) return work::applyChange(body, what, tape);
  work::Change open;
  open.tidy = what.tidy, std::swap(open.through, what.through);
  work::Options wall;
  wall.force = work::Kind::Wall;
  const work::Body solid = work::bodyOf(mesh, wall);
  work::Done first = work::applyChange(solid, what, tape);
  if (cutFailed(first) || open.through.empty()) return first;
  const work::Body now = work::bodyOf(first.mesh);
  if (!now.ok()) throw StepError(now.why);
  work::Done done = work::applyChange(now, open, tape);
  for (int32_t& f : done.from) f = f < 0 ? -1 : first.from[size_t(f)];
  done.crumbs += first.crumbs;
  for (auto* list : {&first.missed, &first.loose}) {
    auto& to = list == &first.missed ? done.missed : done.loose;
    to.insert(to.begin(), list->begin(), list->end());
  }
  done.bits.insert(done.bits.begin(), first.bits.begin(), first.bits.end());
  return done;
}
/**
 * All of it in the body. Where a part with a wall stands in a single skin, or beside one, each gets what is meant for it: a window's
 * seat and what is sunk leave their faces in the wall and none in the skin, and the other way round nothing is put on.
 */
work::Done make(const work::Body& body, const Mesh& mesh, const Tools& t, const Tape& tape) {
  return changeByKind(body, mesh, [&](const work::Body& part, const Mesh& its, bool skin) {
    const bool all = &its == &mesh;
    work::Change what;
    std::vector<std::string> out;  // not meant for this part
    for (const Tool& a : t.adds)
      if (all || a.skin == skin) what.adds.push_back({a.solid, a.name, a.free});
      else out.push_back(a.name);
    for (const Tool& p : t.pockets) (all || !skin || p.skin ? what.pockets : what.through).push_back({p.solid, p.name, p.free});
    for (const Tool& w : t.through) what.through.push_back({w.solid, w.name});
    work::Done done = makeIn(part, its, std::move(what), tape);
    done.missed.insert(done.missed.end(), out.begin(), out.end());
    return done;
  });
}
/**
 * Where a window is open there is nothing for the tape to keep: a spot on the narrow pillar beside it only reaches in
 * there because it is a ball. What closes the opening is made whole in it, and a hair past its edge, so that the pane
 * holds on to the frame. outline: the window; deep and pane: where the pane lies. Empty when all of it is under tape.
 */
std::array<Manifold, 2> freeOfTape(const work::Body& body, const glass::Surface& s, const Polygons& outline, double deep, double pane, bool skin, const Tape& tape) {
  const CrossSection cs(outline);
  const auto slab = [&](const CrossSection& at, double from, double to) { return between(at.ToPolygons(), s, [=](double, double) { return from; }, [=](double, double) { return to; }); };
  CrossSection air = cs;
  if (!skin) {  // (a skin's opening has a lid in the solid: there the outline has to say it)
    const Manifold here = body.solid ^ slab(cs.Offset(0.3, JoinType::Round), deep, deep + 0.2);
    const glass::Frame& f = s.fr;
    manifold::mat3x4 flat;
    for (int k = 0; k < 3; ++k) flat[k] = {f.u[k], f.v[k], f.w[k]}, flat[3][k] = 0;
    for (int k = 0; k < 3; ++k) flat[3][0] -= f.o[k] * f.u[k], flat[3][1] -= f.o[k] * f.v[k], flat[3][2] -= f.o[k] * f.w[k];
    if (!here.IsEmpty()) air = cs - CrossSection(here.Transform(flat).Project());
  }
  if (!(air.Area() > 0.05)) return {};
  const Manifold in = slab(air, deep, deep + pane);
  if (!((in - tapeSolid(tape, {in.BoundingBox()})).Volume() > 0.01 * in.Volume())) return {};
  return {slab(air.Offset(0.1, JoinType::Round), -3, deep + pane + 1), slab(air.Offset(0.005, JoinType::Round), -3, deep + pane + 1)};
}
/** One piece of a mesh taken off: the one with this box. False when it is not there. */
bool takeOff(Mesh& m, const manifold::Box& box) {
  const Parts parts = partsOf(m.faceCount(), pairEdges(m.idx, m.vertexCount(), &m.pos).twins);
  std::vector<manifold::Box> all(parts.sizes.size());
  for (size_t i = 0; i < m.idx.size(); ++i) all[size_t(parts.part[i / 3])].Union(vec3(m.pos[size_t(m.idx[i]) * 3], m.pos[size_t(m.idx[i]) * 3 + 1], m.pos[size_t(m.idx[i]) * 3 + 2]));
  int which = -1;
  double best = 0.1;  // (cleaning may have moved its corners by hundredths)
  for (size_t p = 0; p < all.size(); ++p) {
    double off = 0;
    for (int k = 0; k < 3; ++k) off = std::max({off, std::fabs(all[p].min[k] - box.min[k]), std::fabs(all[p].max[k] - box.max[k])});
    if (off < best) best = off, which = int(p);
  }
  if (which < 0 || all.size() < 2) return false;
  std::vector<uint32_t> kept;
  for (size_t f = 0; f < m.faceCount(); ++f)
    if (parts.part[f] != which) kept.insert(kept.end(), {m.idx[f * 3], m.idx[f * 3 + 1], m.idx[f * 3 + 2]});
  m = compact(m.pos, kept).mesh;
  return true;
}
/**
 * Scraps of a single skin that lie wholly under one tape spot and hang on to nothing any more: off. (In a wall work::Done::bits tells
 * them; behind a skin is air that still holds them there.) Gives a point of each. from: as made, and kept in step.
 */
std::vector<V3> takeOffTaped(Mesh& m, std::vector<int32_t>& from, const Mesh& before, const Tape& tape) {
  const Parts parts = partsOf(m.faceCount(), pairEdges(m.idx, m.vertexCount(), &m.pos).twins);
  if (parts.sizes.size() < 2) return {};
  const auto cornerAt = [](const Mesh& of, size_t i) { return V3{of.pos[size_t(of.idx[i]) * 3], of.pos[size_t(of.idx[i]) * 3 + 1], of.pos[size_t(of.idx[i]) * 3 + 2]}; };
  std::vector<uint8_t> under(parts.sizes.size(), 0), cut = under;
  std::vector<V3> spot(parts.sizes.size());
  for (const TapeSpot& t : tape) {
    std::vector<uint8_t> all(under.size(), 1);
    for (size_t i = 0; i < m.idx.size(); ++i) {
      const V3 p = cornerAt(m, i);
      if (std::hypot(p[0] - t.at[0], p[1] - t.at[1], p[2] - t.at[2]) > t.r + 0.06) all[size_t(parts.part[i / 3])] = 0;
    }
    for (size_t p = 0; p < all.size(); ++p)
      if (all[p]) under[p] = 1, spot[p] = {t.at[0], t.at[1], t.at[2]};
  }
  for (size_t f = 0; f < m.faceCount(); ++f) {  // (a small part the body had itself was not cut, and stays)
    bool is = from[f] < 0;
    for (size_t k = 0; k < 3 && !is; ++k) is = cornerAt(m, f * 3 + k) != cornerAt(before, size_t(from[f]) * 3 + k);
    if (is) cut[size_t(parts.part[f])] = 1;
  }
  std::vector<V3> gone;
  for (size_t p = 0; p < under.size(); ++p) {
    under[p] = under[p] && cut[p];
    if (under[p]) gone.push_back(spot[p]);
  }
  if (gone.empty() || gone.size() == under.size()) return {};
  std::vector<uint32_t> kept;
  std::vector<int32_t> was;
  for (size_t f = 0; f < m.faceCount(); ++f)
    if (!under[size_t(parts.part[f])]) kept.insert(kept.end(), {m.idx[f * 3], m.idx[f * 3 + 1], m.idx[f * 3 + 2]}), was.push_back(from[f]);
  m = compact(m.pos, kept).mesh, from = std::move(was);
  return gone;
}
}  // namespace

static StepOut cutWindows(const Mesh& mesh, const nlohmann::json& params, const Tape& tape) {
  if (!params.contains("outlines") || !params["outlines"].is_array()) throw StepError("This step has no windows in it. Open Windows and set them again.");
  const auto num = [&](const char* k, double d) { return params.contains(k) && params[k].is_number() ? params[k].get<double>() : d; };
  const double recess = num("recess", 0.3), minWall = num("minWall", 0.6), relief = num("relief", 0), pane = num("pane", 1);
  const bool widen = params.value("openSeat", std::string("lip")) == "frame";
  auto last = std::chrono::steady_clock::now();
  nlohmann::json times = nlohmann::json::object();
  const auto took = [&](const char* what) {
    const auto now = std::chrono::steady_clock::now();
    times[what] = std::round(std::chrono::duration<double>(now - last).count() * 100) / 100, last = now;
  };
  // Windows the Master Hollow opened stay as it cut them. With nothing else to do the body is handed back as it is.
  const auto byMaster = [](const nlohmann::json& w) { return w.value("openedBy", std::string()) == "master" && w.value("state", std::string("open")) == "open"; };
  const auto& asked = params["outlines"];
  const Band usualBand = bandOf(params, "band", Band{});
  const bool banded = std::any_of(asked.begin(), asked.end(), [&](const nlohmann::json& w) { return bandOf(w, "band", usualBand).on(); });
  // The body as a solid, made when the first window needs it: with every window open already nothing is cut.
  std::optional<work::Body> solid;
  const auto body = [&]() -> const work::Body& {
    if (!solid) {
      const auto t = std::chrono::steady_clock::now();
      solid = work::bodyOf(mesh);
      if (!solid->ok()) throw StepError(solid->why);
      const auto by = std::chrono::steady_clock::now() - t;
      last += by, times["solid"] = std::round(std::chrono::duration<double>(by).count() * 100) / 100;
    }
    return *solid;
  };
  const RayCaster cast(mesh.pos, mesh.idx);
  took("rays");
  nlohmann::json warnings = nlohmann::json::array(), report = nlohmann::json::array();
  int cut = 0, already = 0, passed = 0, shut = 0, rebates = 0, recessed = 0, outside = 0, widened = 0, filled = 0;
  struct Change {
    std::string name;
    std::vector<Plug> toAdd, toCut, toOpen;
    std::vector<Manifold> adds, subs;  // subs: the faces they leave stay
    Manifold way;                      // the opening
    bool skin = false;                 // the body is a single skin here
    double wall = 0;
    glass::Surface surface;
    Polygons hole;  // what must be open afterwards
    double over = 0;  // mm of its edge laid over something that stands up through the glass and stays
    size_t said = 0;  // its line in info.windows
    bool closes = false;  // a pane across an opening
    std::array<Manifold, 2> free;  // where tape does not count: for what is put on, and for what is cut
    std::vector<int*> counted;  // the numbers it is counted in, for when nothing came of it
  };
  std::vector<std::string> seatless;  // windows in a single skin that were to get a seat
  std::vector<Change> changes, opened;  // opened: by the Master Hollow; only their holes count here
  std::vector<Edged> edged;
  nlohmann::json bands = nlohmann::json::array();  // what became of each band asked for
  // The glass of every window whose hole stays as it is, all at once.
  std::vector<std::optional<glass::Surface>> glassOf(asked.size());
  parallelFor(size_t(0), asked.size(), [&](size_t i) {
    const auto& w = asked[i];
    if (w.contains("was") && !byMaster(w)) return;
    const std::string name = w.value("name", std::string("Window"));
    const std::vector<V3> pts = pointsOf(w, name);
    if (pts.size() < 3) return;
    const glass::Frame fr = glass::frameOf(pts, facingOf(w, name));
    SimplePolygon ring;
    for (const V3& p : pts) ring.push_back(fr.flat(p));
    bool one = true;
    const CrossSection cs = glass::oneRing(CrossSection(glass::ccw(ring)), &one);
    const Polygons outline = cs.ToPolygons();
    if (one && !outline.empty() && cs.Area() > 0) glassOf[i] = glass::fitGlass(mesh, cast, fr, pts, outline, num("depth", 0));
  });
  took("glass");
  for (size_t which = 0; which < asked.size(); ++which) {
    stopPoint();
    const auto& w = asked[which];
    Change c;
    c.name = w.value("name", std::string("Window"));
    const std::string state = w.value("state", std::string("open"));
    const std::vector<V3> pts = pointsOf(w, c.name);
    const Band band = banded ? bandOf(w, "band", usualBand) : Band{};
    if (band.on()) bands.push_back({{"id", w.value("id", std::string())}, {"name", c.name}, {"made", false}, {"width", band.width}, {"height", band.height}});
    const auto noBand = [&](const char* why) {
      if (band.on()) bands.back()["why"] = why;
    };
    // (one that is not made has its line in info.windows too: without it the list takes it for open)
    const auto never = [&](const char* says) {
      warnings.push_back(c.name + ": " + says);
      report.push_back({{"id", w.value("id", std::string())}, {"name", c.name}, {"shut", state != "solid"}});
    };
    if (pts.size() < 3) {
      never("its outline has fewer than three points. Draw it again");
      noBand("off");
      continue;
    }
    // Another shape where the model has a hole: the hole is closed, and the window is made in that.
    glass::Surface held;
    bool refit = false;
    if (w.contains("was") && w["was"].contains("points") && !byMaster(w)) {
      const auto& h = w["was"];
      const std::vector<V3> rim = pointsOf(h, c.name);
      if (rim.size() >= 3) {
        const glass::Frame at = glass::frameOf(rim, facingOf(h, c.name));
        SimplePolygon edge;
        for (const V3& p : rim) edge.push_back(at.flat(p));
        const CrossSection hole = glass::oneRing(CrossSection(glass::ccw(edge)));
        if (hole.Area() > 0) held = glass::fitGlass(mesh, cast, at, rim, hole.ToPolygons(), num("depth", 0));
        if (hole.Area() > 0 && held.open > 0.3) {
          refit = true;
          const auto on = std::make_shared<const glass::Surface>(held);
          if (skinAt(body(), rim)) {
            // (a single skin: the hole is closed by the skin going on over it, a hair below the outside)
            c.skin = true;
            c.toAdd.push_back({hole.Offset(0.3, JoinType::Round).ToPolygons(), {Side::At, 0.1}, {Side::At, airBehind(held, hole.ToPolygons(), cast)}, on});
            c.toAdd.push_back({hole.Offset(0.02, JoinType::Round).ToPolygons(), {Side::At, 0.02}, {Side::At, 0.5}, on});
            c.toCut.push_back({hole.Offset(0.05, JoinType::Round).ToPolygons(), {Side::Front}, {Side::At, 0.02}, on});
          } else {
          // (level with the body up to the edge, and a wider ring behind it that holds it in the frame)
          c.toAdd.push_back({hole.Offset(0.15, JoinType::Round).ToPolygons(), {Side::At, 0.02}, {Side::At, pane}, on});
          c.toAdd.push_back({hole.Offset(0.6, JoinType::Round).ToPolygons(), {Side::At, 0.15}, {Side::At, pane}, on});
          }
        }
      }
    }
    const glass::Frame fr = refit ? held.fr : glass::frameOf(pts, facingOf(w, c.name));
    SimplePolygon ring;
    for (const V3& p : pts) ring.push_back(fr.flat(p));
    bool whole = true;
    const CrossSection cs = glass::oneRing(CrossSection(glass::ccw(ring)), &whole);
    const Polygons outline = cs.ToPolygons();
    // (an eight has two halves that run round opposite ways: only one of them would be cut)
    double turns = 0;
    for (size_t i = 0; i < ring.size(); ++i) turns += (ring[i].x * ring[(i + 1) % ring.size()].y - ring[(i + 1) % ring.size()].x * ring[i].y) / 2;
    if (outline.empty() || !(cs.Area() > 0) || !whole || std::fabs(std::fabs(turns) - cs.Area()) > 0.02 * cs.Area()) {
      never("the outline crosses itself");
      noBand("crossed");
      continue;
    }
    if (refit) c.surface = held, c.surface.outline = outline, c.surface.wall = pane;
    else c.surface = glassOf[which] ? std::move(*glassOf[which]) : glass::fitGlass(mesh, cast, fr, pts, outline, num("depth", 0));
    const glass::Surface& s = c.surface;
    const bool open = !refit && s.open > 0.3;
    // The band runs along the outline: where the opening, the pocket or the painted pane ends. Glass laid on the outside gets a little room.
    const bool onTop = w.value("kind", std::string()) == "top" && state == "open";
    const auto bandHere = [&](bool cutToo) {
      if (!banded) return;
      Band here = band;
      if (here.on() && (c.skin || skinAt(body(), pts))) here = Band{}, noBand("skin");
      Edged e;
      e.entry = band.on() ? bands.size() - 1 : 0, e.band = here, e.surface = s, e.edge = outline, e.cut = cutToo && !onTop, e.room = onTop ? 0.15 : 0, e.open = open && state != "solid" && !cutToo;
      for (const auto& p : walked(outline, 0.5)) e.line.push_back(fr.at(p.x, p.y, s.depth(p.x, p.y)));
      edged.push_back(std::move(e));
    };
    report.push_back({{"id", w.value("id", std::string())}, {"name", c.name}, {"surface", s.source == glass::Surface::Pane ? "pane" : s.source == glass::Surface::Rim ? "rim" : "measured"}, {"cover", s.cover}, {"err", s.err}, {"wall", s.wall}, {"open", s.open}, {"standing", s.standing}});
    c.said = report.size() - 1;
    if (byMaster(w)) {
      report.back()["openedBy"] = "master";
      if (!open) {
        warnings.push_back(c.name + ": it is not open in this body. Run Master Hollow again");
        report.back()["shut"] = true;
        noBand("shut");
      } else bandHere(false);
      c.hole = outline;
      opened.push_back(std::move(c));
      ++passed;
      continue;
    }
    if (open && s.onBody < 0.3) {
      warnings.push_back(c.name + ": the outline is not on the body. Move it, or remove it");
      report.back()["shut"] = true;
      noBand("off");
      continue;
    }
    if (state == "solid") {
      bandHere(false);
      continue;
    }

    if (!c.skin) c.skin = skinAt(body(), pts);
    c.wall = c.skin ? 1 : s.wall;
    if (state == "recess" || state == "fill") {
      const Polygons wide = cs.Offset(0.5, JoinType::Round).ToPolygons();
      // What stands high on the glass (a door mirror) keeps its foot: it is not sunk there.
      std::vector<CrossSection> feet;
      const glass::Map& f = s.foot;
      for (int y = 0; y < f.ny; ++y)
        for (int x = 0; x < f.nx;) {
          int e = x;
          while (e < f.nx && f.v[size_t(y) * f.nx + e] > 0) ++e;
          if (e > x) feet.push_back(CrossSection::Square({(e - x) * f.g, f.g * 1.02}).Translate({f.x0 + (x - 0.5) * f.g, f.y0 + (y - 0.51) * f.g}));
          x = std::max(e, x + 1);
        }
      CrossSection sunk = cs;
      if (!feet.empty()) sunk = cs - CrossSection::BatchBoolean(feet, OpType::Add).Offset(0.3, JoinType::Round).Simplify(0.05);
      if (open || (state == "fill" && s.open > 0.02)) {
        // A painted pane across the opening, a little in from the outside, joined all round:
        // the ring round it starts in the frame, so it holds however far the pane sinks.
        // (on a single skin the pane is the skin itself, going on across the opening)
        c.toAdd.push_back({wide, {Side::At, std::min(recess, 0.15)}, {Side::At, c.skin ? airBehind(s, outline, cast) : recess + pane}, {}});
        if (c.skin) sunk = sunk.Offset(0.03, JoinType::Round);
        if (sunk.Area() > 0.01) c.toCut.push_back({sunk.ToPolygons(), {Side::Front}, {Side::At, recess}, {}});
        ++filled, c.counted = {&filled}, c.closes = open && !refit;
        bandHere(true);
      } else if (state == "fill") {
        ++shut;  // (it has its glass)
        bandHere(false);
        continue;
      } else {
        if (!s.solid && !c.skin) c.toAdd.push_back({wide, {Side::At, std::min(recess, 0.15)}, {Side::At, s.wall + recess}, {}});
        if (sunk.Area() > 0.01) c.toCut.push_back({sunk.ToPolygons(), {Side::Front}, {Side::At, recess}, {}});
        ++recessed, c.counted = {&recessed};
        bandHere(true);
      }
      changes.push_back(std::move(c));
      continue;
    }

    const double thick = w.value("thick", 1.0), setback = std::max(0.0, w.value("setback", 0.0)), overlap = w.value("overlap", 0.0);
    const bool rebate = w.value("rebate", false);
    const double seat = thick + setback;
    // An opening the model already has stays as it is, unless its frame is widened for a seat.
    if (open && (c.skin || !(rebate && widen))) {
      if (c.skin && rebate && widen) seatless.push_back(c.name);
      ++already;
      bandHere(false);
      continue;
    }
    if (s.solid && !c.skin) {
      // (an open body may be a single skin too narrow to tell from a solid one: the words have to be true for both)
      warnings.push_back(c.name + (body().closed ? ": the body is solid here. Hollow the body first, then this window can open" : ": the body counts as solid here, so this window stays closed. Hollow it first. If it is a single skin, it is too narrow for a window"));
      report.back()["shut"] = true;
      noBand("solid");
      continue;
    }
    c.hole = outline;
    for (size_t i = 0; i < pts.size(); ++i) {
      const V3 &p = pts[i], &q = pts[(i + 1) % pts.size()];
      const auto at = fr.flat(p);
      if (s.front.at(at.x, at.y) < 1 && s.depth(at.x, at.y) - fr.depth(p) > 1) c.over += std::hypot(q[0] - p[0], q[1] - p[1], q[2] - p[2]);
    }
    if (overlap > 0) {
      const CrossSection smaller = cs.Offset(-overlap, JoinType::Round);
      if (!(smaller.Area() > cs.Area() * 0.1)) {
        warnings.push_back(c.name + ": the window is too small for a " + std::to_string(overlap).substr(0, 4) + " mm overlap: make the overlap smaller");
        report.back()["shut"] = true;
        noBand("small");
        continue;
      }
      c.hole = smaller.ToPolygons();
      ++outside, c.counted.push_back(&outside);
    }
    if (rebate && c.skin) seatless.push_back(c.name);
    else if (rebate) {
      // The wall behind the seat first (at least minWall of it), then the seat.
      const CrossSection pocket = glass::withRelief(cs, relief);
      const Polygons behind = pocket.Offset(open ? 0.5 : 0.3, JoinType::Round).ToPolygons();
      c.toAdd.push_back({behind, {Side::At, 0.05}, {Side::At, seat + minWall}, {}});
      c.toCut.push_back({pocket.ToPolygons(), {Side::Front}, {Side::At, seat}, {}});
      ++rebates, c.counted.push_back(&rebates);
      if (open) ++widened, c.counted.push_back(&widened);
    }
    // (beside the old hole the body's own wall is still there: through that too)
    const double least = std::max(rebate ? seat + minWall + 0.4 : 0.0, refit ? std::max(num("depth", 0), pane + 1.5) : 0.0);
    c.toOpen.push_back({c.hole, {Side::Front}, c.skin ? Side{Side::At, kSkinCut} : Side{Side::Back, least}, {}});
    if (s.standing > 0.5) warnings.push_back(c.name + ": what stood on the glass, such as a wiper, went with it");
    if (s.source == glass::Surface::Measured) warnings.push_back(c.name + ": its glass is not smooth. Check how it came out");
    ++cut, c.counted.push_back(&cut);
    bandHere(true);
    changes.push_back(std::move(c));
  }
  if (!seatless.empty()) warnings.push_back(noSeatFor(seatless));
  const auto counts = [&] {
    return nlohmann::json{{"how", "exact"}, {"cut", cut}, {"alreadyOpen", already}, {"byMaster", passed}, {"alreadyShut", shut}, {"recessed", recessed}, {"rebates", rebates}, {"outside", outside}, {"filled", filled}, {"crumbs", 0}, {"thickened", 0}, {"widened", widened}};
  };
  nlohmann::json info = counts();
  if (banded) info["bands"] = bands;
  if (changes.empty() && std::none_of(edged.begin(), edged.end(), [](const Edged& e) { return e.band.on(); })) {
    info["warnings"] = warnings, info["windows"] = report;
    return {mesh, info};
  }

  std::vector<std::pair<size_t, int>> plugs;  // of which window, which of its plugs
  for (size_t i = 0; i < changes.size(); ++i) {
    Change& c = changes[i];
    c.adds.resize(c.toAdd.size()), c.subs.resize(c.toCut.size());
    for (size_t k = 0; k < c.toAdd.size() + c.toCut.size() + c.toOpen.size(); ++k) plugs.push_back({i, int(k)});
  }
  parallelFor(size_t(0), plugs.size(), [&](size_t n) {
    Change& c = changes[plugs[n].first];
    const size_t k = size_t(plugs[n].second), a = c.toAdd.size(), b = a + c.toCut.size();
    (k < a ? c.adds[k] : k < b ? c.subs[k - a] : c.way) = (k < a ? c.toAdd[k] : k < b ? c.toCut[k - a] : c.toOpen[k - b]).make(c.surface);
  }, tbb::simple_partitioner());
  // What goes behind one window stays out of the opening of the next.
  parallelFor(size_t(0), changes.size(), [&](size_t i) {
    Change& c = changes[i];
    if (c.adds.empty()) return;
    std::vector<const Change*> others;
    for (const auto* list : {&changes, &opened})
      for (const Change& o : *list) others.push_back(&o);
    for (const Change* other : others) {
      const Change& o = *other;
      if (&o == &c || o.hole.empty()) continue;
      Manifold way;
      for (Manifold& m : c.adds) {
        if (way.IsEmpty()) way = between(o.hole, o.surface, flatDepth(-0.3), flatDepth(8));
        if (m.BoundingBox().DoesOverlap(way.BoundingBox())) m = m - way;
      }
    }
    for (const Manifold& m : c.adds) (void)m.NumTri();  // (made now, side by side)
  }, tbb::simple_partitioner());
  // A shape that cannot be made is that window's own trouble: the others go on.
  for (size_t i = 0; i < changes.size();) {
    const Change& c = changes[i];
    bool good = c.way.Status() == Manifold::Error::NoError;
    for (const auto* list : {&c.adds, &c.subs})
      for (const Manifold& m : *list) good = good && m.Status() == Manifold::Error::NoError;
    if (good) {
      ++i;
      continue;
    }
    warnings.push_back(c.name + ": this window cannot be made with this outline, so it is left out. Change its outline a little");
    for (int* n : c.counted) --*n;
    report[c.said]["shut"] = true;
    changes.erase(changes.begin() + std::ptrdiff_t(i));
  }
  if (!tape.empty()) {
    for (Change& c : changes)
      if (c.closes) c.free = freeOfTape(body(), c.surface, c.surface.outline, recess, pane, c.skin, tape);
      else if (c.way.IsEmpty() && !c.subs.empty() && recess > 0) {
        // (tape on the glass itself keeps that part up, as asked: but say so)
        const Manifold in = between(CrossSection(c.surface.outline).Offset(-0.2, JoinType::Round).ToPolygons(), c.surface, flatDepth(0), flatDepth(recess));
        const double all = in.Volume(), kept = in.IsEmpty() ? 0 : (in ^ tapeSolid(tape, {in.BoundingBox()})).Volume();
        if (kept > 0.3 * recess && kept < 0.99 * all) warnings.push_back(c.name + ": masking tape lies on a part of it, so that part stays as it was");
      }
  }
  took("plugs");
  std::vector<Tool> ridges;
  const auto raise = [&](double deeper) {
    ridges.clear();
    // Where a hole is closed first the band stands on what closes it: the body is looked at with that in it.
    Mesh shut;
    Tools fills;
    for (const Change& c : changes) {
      if (!(c.surface.source == glass::Surface::Rim || c.surface.open > 0.3)) continue;
      for (const Manifold& m : c.adds) fills.adds.push_back({m, c.name, c.skin});
      if (c.skin)
        for (const Manifold& m : c.subs) fills.pockets.push_back({m, c.name, c.skin});
    }
    if (!fills.empty()) shut = make(body(), mesh, fills, {}).mesh;
    const Mesh& on = fills.empty() ? mesh : shut;
    const RayCaster over(on.pos, on.idx);
    std::vector<Manifold> ways(edged.size());  // what stays free: an opening that is there already, glass that lies on the outside
    for (const Edged& e : edged) {
      if (!e.band.on()) continue;
      BandMade b = bandRound(e, edged, on, over, tape, deeper);
      for (size_t i = 0; i < edged.size(); ++i) {
        const Edged& o = edged[i];
        if (o.cut) continue;
        for (Manifold& m : b.parts) {
          // (a hair inside its edge, so that the band's own side is not cut again; an opening that is there runs straight through)
          if (ways[i].IsEmpty()) {
            const Polygons in = CrossSection(o.edge).Offset(-0.04, JoinType::Round).ToPolygons();
            if (o.open && !(o.room > 0)) {
              const glass::Frame& f = o.surface.fr;
              double lo = INFINITY, hi = -INFINITY;
              for (const V3& p : o.line) lo = std::min(lo, f.depth(p)), hi = std::max(hi, f.depth(p));
              manifold::mat3x4 T;
              for (int k = 0; k < 3; ++k) T[0][k] = f.u[k], T[1][k] = f.v[k], T[2][k] = f.w[k], T[3][k] = f.o[k] + (lo - 3) * f.w[k];
              ways[i] = Manifold::Extrude(in, hi - lo + 5).Transform(T);
            } else ways[i] = between(in, o.surface, flatDepth(-3), flatDepth(6));
          }
          if (m.BoundingBox().DoesOverlap(ways[i].BoundingBox()) && (m ^ ways[i]).Volume() > 1e-4) m = m - ways[i];
        }
      }
      nlohmann::json& said = bands[e.entry];
      const double part = b.all > 0 ? b.made / b.all : 0;
      said.erase("narrow"), said.erase("why");
      said["made"] = !b.parts.empty() && part > 0;
      said["part"] = std::round(part * 1000) / 1000;
      if (b.narrow > 0) said["narrow"] = std::round(b.narrow / b.all * 1000) / 1000;
      if (part < 0.99 || !said["made"].get<bool>()) {
        const double most = std::max({b.tape, b.ends, b.tight, b.high});
        said["why"] = b.tape == most ? "tape" : b.high == most ? "high" : b.tight == most ? "close" : "edge";
      }
      for (const Manifold& m : b.parts) ridges.push_back({m, said["name"].get<std::string>()});
    }
    info["bands"] = bands;
  };
  if (banded) {
    raise(0);
    took("bands");
    if (changes.empty() && ridges.empty()) {
      info["warnings"] = warnings, info["windows"] = report;
      return {mesh, info};
    }
  }
  const auto toolsOf = [&](const Change& c, Tools& t) {
    const size_t which = size_t(&c - changes.data());
    for (const Manifold& m : c.adds) t.adds.push_back({m, toolName(c.name, 'a', which), c.skin, c.free[0]});
    for (const Manifold& m : c.subs) t.pockets.push_back({m, toolName(c.name, 'p', which), c.skin, c.free[1]});
    if (!c.way.IsEmpty()) t.through.push_back({c.way, toolName(c.name, 'w', which), c.skin});
  };
  const auto all = [&] {
    Tools t;
    for (const Change& c : changes) toolsOf(c, t);
    for (const auto& r : ridges) t.adds.push_back(r);
    return t;
  };
  work::Done made = make(body(), mesh, all(), tape);
  if (cutFailed(made)) {
    // Which one is it?
    for (const Change& c : changes) {
      Tools t;
      toolsOf(c, t);
      if (cutFailed(make(body(), mesh, t, tape))) throw StepError(c.name + ": this window cannot be cut in this body. Change its outline a little, or leave it out.");
    }
    throw StepError("These windows cannot be cut all at once. Leave one of them out and try again.");
  }
  took("cut");
  evenAtCut(made.mesh, made.from, mesh);
  // Where a band's foot runs right along an edge of the body, a few triangles can still pass through each other:
  // then the bands go in a little deeper, the best is kept, and what is left is cleaned.
  if (changes.empty() && !ridges.empty()) {
    const auto [first, had] = crossingAtCut(made.mesh, made.from, mesh);
    size_t least = first;
    for (const double deeper : {0.07, 0.13, 0.19, 0.04}) {
      if (least <= had) break;
      const nlohmann::json was = bands;
      raise(deeper);
      work::Done again = make(body(), mesh, all(), tape);
      evenAtCut(again.mesh, again.from, mesh);
      const size_t now = cutFailed(again) ? least : crossingAtCut(again.mesh, again.from, mesh).first;
      if (now < least) made = std::move(again), least = now;
      else bands = was, info["bands"] = bands;
    }
  }
  Mesh m = std::move(made.mesh);
  std::vector<V3> scraps;
  if (!tape.empty() && std::any_of(changes.begin(), changes.end(), [](const Change& c) { return c.skin; })) scraps = takeOffTaped(m, made.from, mesh, tape);
  const int crumbs = made.crumbs + dropDust(m, made.from, mesh);
  cleanAtCut(m, made.from, mesh);
  for (const std::string& n : made.notes) {  // (what hangs loose is told below, by window; flat sheets elsewhere are not the windows' business)
    const bool other = n.find("hangs loose now") != std::string::npos || n.find("hang loose now") != std::string::npos || n.find("with no thickness") != std::string::npos;
    if (!other && std::find(warnings.begin(), warnings.end(), n) == warnings.end()) warnings.push_back(n);
  }
  // A window of which nothing came: every one of its cuts met nothing, or lay wholly under the tape.
  for (size_t i = 0; i < changes.size(); ++i) {
    const Change& c = changes[i];
    const char kind = !c.way.IsEmpty() ? 'w' : !c.subs.empty() ? 'p' : 'a';
    const size_t had = kind == 'w' ? 1 : kind == 'p' ? c.subs.size() : c.adds.size();
    if (!had || size_t(std::count(made.missed.begin(), made.missed.end(), toolName(c.name, kind, i))) < had) continue;
    manifold::Box room = c.way.BoundingBox();
    for (const Manifold& a : kind == 'p' ? c.subs : c.adds)
      if (kind != 'w') room = room.Union(a.BoundingBox());
    const bool taped = std::any_of(tape.begin(), tape.end(), [&](const TapeSpot& t) {
      const auto to = [&](int k) { return std::max({room.min[k] - t.at[size_t(k)], 0.0, t.at[size_t(k)] - room.max[k]}); };
      return std::hypot(to(0), to(1), to(2)) < t.r;
    });
    const std::string done = kind == 'w' ? "cut" : "painted";
    warnings.push_back(c.name + (taped ? ": masking tape covers it, so it is not " + done : ": there was nothing to " + std::string(kind == 'w' ? "cut" : "paint") + " here. Move its outline onto the body"));
    for (int* n : c.counted) --*n;
    report[c.said]["shut"] = true;
  }
  info.update(counts());
  took("finish");
  // What came out: is every opening clear, and did a piece come loose?
  // (Only what lies near the openings is looked at.)
  Mesh there;
  {
    std::vector<manifold::Box> round;
    for (const Change& c : changes) {
      if (c.way.IsEmpty()) continue;
      manifold::Box b = c.way.BoundingBox();
      const double wide = c.wall + kBehind + 1;
      b.min -= vec3(wide), b.max += vec3(wide);
      round.push_back(b);
    }
    for (size_t f = 0; f < m.faceCount(); ++f) {
      manifold::Box b;
      for (int k = 0; k < 3; ++k) b.Union(vec3(m.pos[size_t(m.idx[f * 3 + k]) * 3], m.pos[size_t(m.idx[f * 3 + k]) * 3 + 1], m.pos[size_t(m.idx[f * 3 + k]) * 3 + 2]));
      if (std::any_of(round.begin(), round.end(), [&](const manifold::Box& r) { return r.DoesOverlap(b); })) there.idx.insert(there.idx.end(), {m.idx[f * 3], m.idx[f * 3 + 1], m.idx[f * 3 + 2]});
    }
  }
  const RayCaster after(m.pos, there.idx);
  for (const Change& c : changes) {
    if (c.hole.empty()) continue;
    const glass::Surface& s = c.surface;
    const Polygons clear = CrossSection(c.hole).Offset(-0.2, JoinType::Round).ToPolygons();
    if (clear.empty()) continue;
    double lo[2] = {INFINITY, INFINITY}, hi[2] = {-INFINITY, -INFINITY};
    for (const SimplePolygon& r : clear)
      for (const auto& q : r) lo[0] = std::min(lo[0], q.x), lo[1] = std::min(lo[1], q.y), hi[0] = std::max(hi[0], q.x), hi[1] = std::max(hi[1], q.y);
    // How far into the glass the first skin lies, from as far out as the cut began (square to it, as the opening's own edges run).
    const auto met = [&](double x, double y) {
      const V3 n = s.inward(x, y), &u = s.fr.u, &v = s.fr.v, &w = s.fr.w;
      const V3 d{n[0] * u[0] + n[1] * v[0] + n[2] * w[0], n[0] * u[1] + n[1] * v[1] + n[2] * w[1], n[0] * u[2] + n[1] * v[2] + n[2] * w[2]};
      const V3 p = s.fr.at(x, y, s.depth(x, y));
      const double from = s.front.at(x, y) - 0.1;
      return after.first({p[0] - from * d[0], p[1] - from * d[1], p[2] - from * d[2]}, d) - from;
    };
    const auto kept = [&](double x, double y) { return s.front.at(x, y) < 1; };  // (a door mirror stays)
    int tried = 0, blocked = 0, behind = 0;
    for (int a = 0; a < 24; ++a)
      for (int b = 0; b < 24; ++b) {
        const double x = lo[0] + (hi[0] - lo[0]) * (a + 0.5) / 24, y = lo[1] + (hi[1] - lo[1]) * (b + 0.5) / 24;
        if (glass::edgeDistance(clear, x, y) > 0 || kept(x, y)) continue;
        ++tried;
        const double t = met(x, y);
        if (t < c.wall) ++blocked;
        if (t < c.wall + kBehind) ++behind;
      }
    // And all along the edge, corners too: more than a millimetre of skin on end is no clean cut.
    double most = 0;
    for (const SimplePolygon& r : CrossSection(c.hole).Offset(-0.35, JoinType::Round).ToPolygons()) {
      double run = 0;
      for (int round = 0; round < 2; ++round)  // (a stretch over its start counts whole)
        for (size_t i = 0; i < r.size(); ++i) {
          const auto &p = r[i], &q = r[(i + 1) % r.size()];
          const double l = std::hypot(q.x - p.x, q.y - p.y);
          const int steps = std::max(1, int(std::ceil(l / 0.2)));
          for (int k = 0; k < steps; ++k) {
            const double x = p.x + (q.x - p.x) * k / steps, y = p.y + (q.y - p.y) * k / steps;
            run = !kept(x, y) && met(x, y) < c.wall ? run + l / steps : 0;
            most = std::max(most, run);
          }
        }
    }
    nlohmann::json& r = report[c.said];
    r["blocked"] = tried ? double(blocked) / tried : 0.0, r["behind"] = tried ? double(behind) / tried : 0.0;
    // Another skin all over the opening, close behind it (louvres cut away over the car's own glass): it is no window yet.
    if (tried && behind > 0.9 * tried) r["shut"] = true;
    if (tape.empty() && tried && (blocked > 0.02 * tried || most > 1)) warnings.push_back(c.name + ": something is left in the opening");
    else if (c.over > 1) warnings.push_back(c.name + ": its edge runs over something that stands up there, which stays. Move the edge off it");
  }
  // What hangs loose now, and by which window. What only the tape kept there is taken off.
  {
    nlohmann::json loose = nlohmann::json::array();
    const auto say = [&](const std::string& what) {
      if (std::find(warnings.begin(), warnings.end(), what) == warnings.end()) warnings.push_back(what);
    };
    const auto windowAt = [&](const V3& p) {
      std::string whose;
      double nearest = INFINITY;
      for (const Change& c : changes) {
        const auto q = c.surface.fr.flat(p);
        const double off = std::max(glass::edgeDistance(c.surface.outline, q.x, q.y), std::fabs(c.surface.fr.depth(p) - c.surface.depth(q.x, q.y)) - 8);
        if (off < nearest) nearest = off, whose = c.name;
      }
      for (const Edged& e : edged) {
        if (!e.band.on()) continue;
        const auto q = e.surface.fr.flat(p);
        const double off = std::max(std::fabs(glass::edgeDistance(e.edge, q.x, q.y)) - e.band.width, std::fabs(e.surface.fr.depth(p) - e.surface.depth(q.x, q.y)) - 3);
        if (off < nearest) nearest = off, whose = bands[e.entry]["name"].get<std::string>();
      }
      return whose;
    };
    const std::string fell = ": a piece under the masking tape held on to nothing any more, so it is taken off";
    for (const V3& p : scraps) say(windowAt(p) + fell);
    for (const work::Bit& b : made.bits) {
      const vec3 mid = (b.box.min + b.box.max) / 2.0;
      const V3 p{mid.x, mid.y, mid.z};
      const std::string whose = windowAt(p);
      bool taped = false;
      for (const TapeSpot& t : tape) {
        const auto to = [&](int k) { return std::max({b.box.min[k] - t.at[size_t(k)], 0.0, t.at[size_t(k)] - b.box.max[k]}); };
        taped = taped || std::hypot(to(0), to(1), to(2)) < t.r;
      }
      if (taped && takeOff(m, b.box)) {
        say(whose + fell);
        continue;
      }
      loose.push_back({{"window", whose}, {"volume", b.volume}, {"at", p}});
      say(whose + ": a loose piece was left behind");
    }
    for (const std::string& n : made.loose) say(windowOf(n) + ": a loose piece was left behind");
    if (!loose.empty()) info["loose"] = loose;
  }
  took("check");
  info["times"] = times;
  info["crumbs"] = crumbs, info["warnings"] = warnings, info["windows"] = report;
  return {std::move(m), info};
}

static StepOut windowsIn(const Mesh& mesh, const nlohmann::json& params, const Tape& tape) {
  StepOut out = cutWindows(mesh, params, tape);
  if (!params.contains("seat") || !params["seat"].is_object()) return out;
  // The level edge, for glass from inside; the Master Hollow made its own windows'.
  std::vector<EdgeWindow> to;
  std::vector<std::string> names;
  for (const auto& w : params["outlines"])
    if (w.value("state", std::string("open")) == "open" && w.value("kind", std::string("inside")) == "inside" && w.value("openedBy", std::string()) != "master")
      to.push_back({w.value("id", std::string()), w["points"].get<std::vector<V3>>(), w["normal"].get<V3>()}), names.push_back(w.value("name", std::string("Window")));
  if (to.empty()) return out;
  StepOut done = levelEdges(out.mesh, mesh, to, params["seat"], tape);
  out.mesh = std::move(done.mesh), out.info["seat"] = done.info["windows"];
  std::vector<std::string> none;
  for (size_t i = 0; i < to.size(); ++i) {
    const std::string why = done.info["windows"][i].value("why", std::string());
    if (why == "skin") none.push_back(names[i]);
    if (why == "tape") out.info["warnings"].push_back(names[i] + ": masking tape covers it inside, so it gets no level edge");
  }
  if (!none.empty()) out.info["warnings"].push_back(noSeatFor(none));
  return out;
}

namespace {
/** Two open edges that lie on each other, end for end, are a crack without width: their corners become one. Nothing when there is none. */
std::optional<Mesh> cracksJoined(const Mesh& m) {
  struct Side {
    uint64_t key;
    uint32_t e;
  };
  const size_t E = m.idx.size(), V = m.vertexCount();
  const auto from = [&](uint32_t e) { return m.idx[e]; };
  const auto to = [&](uint32_t e) { return m.idx[e % 3 == 2 ? e - 2 : e + 1]; };
  std::vector<Side> all(E);
  tbb::parallel_for(size_t(0), E, [&](size_t e) {
    const uint64_t a = from(uint32_t(e)), b = to(uint32_t(e));
    all[e] = {std::min(a, b) * V + std::max(a, b), uint32_t(e)};
  });
  tbb::parallel_sort(all.begin(), all.end(), [](const Side& a, const Side& b) { return a.key != b.key ? a.key < b.key : a.e < b.e; });
  using Place = std::array<float, 6>;
  std::map<Place, std::vector<uint32_t>> open;
  const auto place = [&](uint32_t a, uint32_t b) { return Place{m.pos[size_t(a) * 3], m.pos[size_t(a) * 3 + 1], m.pos[size_t(a) * 3 + 2], m.pos[size_t(b) * 3], m.pos[size_t(b) * 3 + 1], m.pos[size_t(b) * 3 + 2]}; };
  for (size_t i = 0; i < E;) {
    size_t j = i;
    int ways = 0;
    for (; j < E && all[j].key == all[i].key; ++j) ways += from(all[j].e) < to(all[j].e) ? 1 : -1;
    for (size_t k = i; k < j && ways; ++k)
      if ((from(all[k].e) < to(all[k].e)) == (ways > 0)) open[place(from(all[k].e), to(all[k].e))].push_back(all[k].e), ways += ways > 0 ? -1 : 1;
    i = j;
  }
  std::vector<uint32_t> one(V);
  for (uint32_t v = 0; v < V; ++v) one[v] = v;
  const auto root = [&](uint32_t v) {
    while (one[v] != v) v = one[v] = one[one[v]];
    return v;
  };
  bool any = false;
  for (const auto& o : open) {
    if (o.second.size() != 1) continue;
    const uint32_t a = from(o.second[0]), b = to(o.second[0]);
    const auto other = open.find(place(b, a));
    if (other == open.end() || other->second.size() != 1) continue;
    for (const auto& [p, q] : {std::pair{a, to(other->second[0])}, std::pair{b, from(other->second[0])}}) {
      const uint32_t x = root(p), y = root(q);
      if (x != y) one[std::max(x, y)] = std::min(x, y), any = true;
    }
  }
  if (!any) return {};
  Mesh joined = m;
  for (uint32_t& v : joined.idx) v = root(v);
  return joined;
}
/** Is the whole body inside out? (Looked at closely only when its volume says so.) */
bool insideOut(const Mesh& m) {
  const Bounds b = boundsOf(m.pos);
  double volume = 0;
  for (size_t i = 0; i + 2 < m.idx.size(); i += 3) {
    V3 p[3];
    for (size_t k = 0; k < 3; ++k)
      for (size_t c = 0; c < 3; ++c) p[k][c] = m.pos[size_t(m.idx[i + k]) * 3 + c] - (b.min[c] + b.max[c]) / 2;
    volume += dot3(p[0], cross3(p[1], p[2]));
  }
  return volume < 0 && work::bodyOf(m).turned;
}
Mesh turnedRound(Mesh m) {
  for (size_t i = 0; i + 2 < m.idx.size(); i += 3) std::swap(m.idx[i + 1], m.idx[i + 2]);
  return m;
}
}  // namespace

StepOut applyWindowsExact(const Mesh& mesh, const nlohmann::json& params, const Tape& tape) {
  const std::optional<Mesh> joined = cracksJoined(mesh);
  const Mesh& body = joined ? *joined : mesh;
  if (!insideOut(body)) return windowsIn(body, params, tape);
  // (what is outside and what is wall is read from the way the triangles face)
  StepOut out = windowsIn(turnedRound(body), params, tape);
  out.mesh = turnedRound(std::move(out.mesh));
  return out;
}

}  // namespace anvil
