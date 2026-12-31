// One glass for the whole cabin (Glass panel): a plug to form clear sheet over; the glass is
// glued in from inside.
//
// It is one map. From the cut line, look straight up to the first inside surface; where a
// window lets you out, stop at the glass's own surface. Then roll a ball as big as the sheet
// plus its room under all that. What remains cannot hang over anything, so the sheet comes off,
// and keeps its distance to the wall on steep sides as well as on the roof.
//
// A window's glass comes forward when enough of it can get there from below; a pair decides
// together, on the lower number. Else the whole window stays further in, so no glass gets a slope.
#include <algorithm>
#include <cmath>
#include <functional>

#include <manifold/cross_section.h>
#include <manifold/manifold.h>
#include "glasscar.h"
#include "glasstext.h"
#include "stopjob.h"
#undef near
#undef far

namespace anvil {
namespace glass {

using manifold::CrossSection;
using manifold::JoinType;
using manifold::Manifold;
using manifold::OpType;
using manifold::Polygons;
using manifold::SimplePolygon;
using manifold::vec2;
using manifold::vec3;

struct CabinRoll {
  std::string why;
  Grid g;
  double line[2] = {0, 0}, from = 0, to = 0;  // the cut line it was looked up from; the cabin's ends
  Heights first, up, h;                       // the first inside surface, with the glass in it, and the plug under that
  Mask by;                                    // whose glass that is, 1..
  struct Seat {
    bool forward = false;
    double follows = 0, own = 0, deep = 0, clear = 1, depth = 0;
    json dent;
  };
  std::vector<Seat> seats;  // for each window of the car
};

namespace {
double lineAt(const Car& car, const double line[2], double x) { return line[0] + (line[1] - line[0]) * (x - car.lo[0]) / (car.hi[0] - car.lo[0]); }

// Where the upright line at (x, y) comes out through the glass, `deep` under its outer face; kFar: nowhere.
double crossing(const Win& w, double x, double y, double deep) {
  const Frame& fr = w.s.fr;
  constexpr double pad = 4;
  if (x < w.lo[0] - pad || x > w.hi[0] + pad || y < w.lo[1] - pad || y > w.hi[1] + pad || fr.w[2] > -0.05) return kFar;
  const auto within = [&](double z) {
    const V3 p{x, y, z};
    const vec2 q = fr.flat(p);
    return fr.depth(p) - sample(w.grid, w.skin, q.x, q.y) - deep * sample(w.grid, w.lean, q.x, q.y);
  };
  const double z0 = w.lo[2] - pad, z1 = w.hi[2] + pad;
  constexpr int steps = 16;
  double a = z0, fa = within(a);
  for (int k = 1; k <= steps; ++k) {
    const double b = z0 + (z1 - z0) * k / steps, fb = within(b);
    if (fa > 0 && fb <= 0) {
      double lo = a, hi = b, fl = fa, fh = fb;
      for (int it = 0; it < 12 && hi - lo > 1e-4; ++it) {
        // (nearly straight: aimed at, and halved when that does not help)
        const double m = it % 3 == 2 ? (lo + hi) / 2 : lo + (hi - lo) * std::clamp(fl / (fl - fh), 0.02, 0.98), f = within(m);
        (f > 0 ? lo : hi) = m, (f > 0 ? fl : fh) = f;
      }
      const vec2 q = fr.flat({x, y, lo});
      const double i = (q.x - w.grid.x0) / w.grid.g, j = (q.y - w.grid.y0) / w.grid.g;
      if (i > 0 && j > 0 && i < w.grid.nx - 1 && j < w.grid.ny - 1 && sample(w.grid, w.side, q.x, q.y) < 0) return lo;
    }
    a = b, fa = fb;
  }
  return kFar;
}

// Openings no window was drawn for: carried across from their edges, then evened out.
void carryAcross(const Grid& g, Heights& up) {
  std::vector<size_t> sky, now, next;
  for (size_t c = 0; c < up.size(); ++c)
    if (up[c] > 1e8f) sky.push_back(c);
  if (sky.empty() || sky.size() == up.size()) return;
  now = sky;
  Heights was = up;
  const auto mean = [&](size_t c) {
    double sum = 0;
    int n = 0;
    const int i = int(c % g.nx), j = int(c / g.nx);
    for (const auto& [di, dj] : {std::pair{1, 0}, {-1, 0}, {0, 1}, {0, -1}}) {
      if (i + di < 0 || j + dj < 0 || i + di >= g.nx || j + dj >= g.ny) continue;
      const float v = was[c + di + dj * g.nx];
      if (there(v)) sum += v, ++n;
    }
    return n ? float(sum / n) : kFar;
  };
  while (!now.empty()) {
    stopPoint();
    next.clear();
    for (const size_t c : now)
      if (!there(up[c] = mean(c))) next.push_back(c);
    if (next.size() == now.size()) break;
    for (const size_t c : now) was[c] = up[c];
    now.swap(next);
  }
  for (int pass = 0; pass < 200; ++pass) {
    was = up;
    parallelFor(size_t(0), sky.size(), [&](size_t s) {
      if (const float m = mean(sky[s]); there(m)) up[sky[s]] = m;
    });
  }
}

struct Ask {
  std::vector<int> keys;
  double sheet, room, glue, warn, forward, share, line[2], from, to, cell;
};

CabinRoll rolled(Car& car, const Ask& q) {
  CabinRoll r;
  r.line[0] = q.line[0], r.line[1] = q.line[1], r.from = q.from, r.to = q.to;
  r.seats.resize(car.wins.size());
  if (q.to - q.from > 500) return r.why = "too-long", r;
  const double R = q.sheet + q.room, ground = (q.to - q.from) * (car.hi[1] - car.lo[1]);
  Grid& g = r.g;
  // (a long cabin gets more cells, not much coarser ones, or the sheet comes too close at an opening's edge)
  g.g = std::clamp(q.cell > 0 ? q.cell : std::max({0.08, std::min(0.12, std::sqrt(ground / 4.5e5)), std::sqrt(ground / 1e6)}), 0.05, 0.5);
  g.x0 = q.from - R - 2 * g.g, g.y0 = car.lo[1] - g.g;
  g.nx = (int)std::ceil((q.to + R - g.x0) / g.g) + 3, g.ny = (int)std::ceil((car.hi[1] - g.y0) / g.g) + 3;
  const size_t N = g.size();
  const auto trim = [&](double x) { return lineAt(car, r.line, x); };
  std::vector<Win*> wins;
  for (const int k : q.keys) wins.push_back(&car.wins[k]);
  std::vector<int8_t> pane(N, -1);  // the window whose own glass is still there
  r.first.resize(N);
  parallelFor(size_t(0), N, [&](size_t c) {
    const double x = g.x(int(c % g.nx)), y = g.y(int(c / g.nx)), z0 = trim(x);
    const RayCaster::Hit h = car.cast->firstHit({x, y, z0}, {0, 0, 1});
    if (h.face < 0) {
      r.first[c] = kFar;
      return;
    }
    const uint32_t* t = &car.mesh.idx[size_t(h.face) * 3];
    const float *a = &car.mesh.pos[size_t(t[0]) * 3], *b = &car.mesh.pos[size_t(t[1]) * 3], *d = &car.mesh.pos[size_t(t[2]) * 3];
    const bool wall = (double(b[0]) - a[0]) * (double(d[1]) - a[1]) - (double(b[1]) - a[1]) * (double(d[0]) - a[0]) > 0;
    r.first[c] = wall ? -kFar : float(z0 + h.t);
    if (wall) return;
    const V3 p{x, y, z0 + h.t};
    for (size_t k = 0; k < wins.size(); ++k) {
      const Win& w = *wins[k];
      if (w.open > 0.3 || x < w.lo[0] - 4 || x > w.hi[0] + 4 || y < w.lo[1] - 4 || y > w.hi[1] + 4) continue;
      const vec2 f = w.s.fr.flat(p);
      const double in = w.s.fr.depth(p) - sample(w.grid, w.skin, f.x, f.y);
      if (in > w.thickWall - 0.6 && in < w.thickWall * 1.2 + 1.5 && edgeDistance(w.opening, f.x, f.y) < 0) pane[c] = (int8_t)k;
    }
  });
  size_t blocked = 0, sky = 0;
  for (const float z : r.first) blocked += z < -1e8f, sky += z > 1e8f;
  if (blocked > 0.9 * (N - sky)) return r.why = "solid", r;
  // What hangs down into the cabin past the cut line (a scuttle, a dashboard) is wall to go round too: looked
  // at from lower down. The body's own sides are not: they are the footprint's.
  {
    Mask shut(N);
    for (size_t c = 0; c < N; ++c) shut[c] = r.first[c] < -1e8f;
    std::vector<size_t> sizes;
    const std::vector<int> of = pieces(g, shut, sizes);
    std::vector<uint8_t> side(sizes.size() + 1, 0);
    for (size_t c = 0; c < N; ++c) {
      const int i = int(c % g.nx), j = int(c / g.nx);
      if (of[c] && (i < 2 || j < 2 || i > g.nx - 3 || j > g.ny - 3)) side[of[c]] = 1;
    }
    for (size_t k = 1; k < side.size(); ++k) side[k] = side[k] || sizes[k - 1] > 0.1 * N;
    parallelFor(size_t(0), N, [&](size_t c) {
      if (!of[c] || side[of[c]]) return;
      const double x = g.x(int(c % g.nx)), y = g.y(int(c / g.nx)), z0 = trim(x) - 4;
      const RayCaster::Hit h = car.cast->firstHit({x, y, z0}, {0, 0, 1});
      if (h.face < 0 || h.t > 4) return;
      const uint32_t* t = &car.mesh.idx[size_t(h.face) * 3];
      const float *a = &car.mesh.pos[size_t(t[0]) * 3], *b = &car.mesh.pos[size_t(t[1]) * 3], *d = &car.mesh.pos[size_t(t[2]) * 3];
      if ((double(b[0]) - a[0]) * (double(d[1]) - a[1]) - (double(b[1]) - a[1]) * (double(d[0]) - a[0]) < 0) r.first[c] = float(z0 + h.t);
    });
  }

  // Each window's glass over the map, `deep` under the skin.
  std::vector<Heights> glassZ(wins.size());
  const auto lay = [&](size_t k, double deep) {
    const Win& w = *wins[k];
    glassZ[k].assign(N, kFar);
    const int i0 = std::max(0, int((w.lo[0] - 4 - g.x0) / g.g)), i1 = std::min(g.nx - 1, int((w.hi[0] + 4 - g.x0) / g.g) + 1);
    parallelFor(0, g.ny, [&](int j) {
      if (g.y(j) < w.lo[1] - 4 || g.y(j) > w.hi[1] + 4) return;
      for (int i = i0; i <= i1; ++i) glassZ[k][g.at(i, j)] = (float)crossing(w, g.x(i), g.y(j), deep);
    });
  };
  std::vector<uint8_t> ahead(wins.size(), 1);
  const auto wayUp = [&] {
    r.up.resize(N), r.by.assign(N, 0);
    parallelFor(size_t(0), N, [&](size_t c) {
      double z = r.first[c];
      if (z < -1e8) {
        r.up[c] = -kFar;
        return;
      }
      const double z0 = trim(g.x(int(c % g.nx)));
      int by = 0;
      for (size_t k = 0; k < wins.size(); ++k) {
        const bool own = pane[c] == (int)k;
        if (!own && pane[c] >= 0) continue;  // (another window's pane is in the way)
        const double at = glassZ[k][c];
        if (at > 1e8 || at < z0) continue;
        if (own ? (ahead[k] || std::fabs(at - z) < 1.5) : at < z) z = at, by = int(k) + 1;
      }
      r.up[c] = (float)z, r.by[c] = (uint8_t)by;
    });
    carryAcross(g, r.up);
    // Where the surface jumps from one cell to the next (an opening's edge, a rib), the edge itself is
    // somewhere between them: taken at the far cell, so never too close.
    const Heights was = r.up;
    parallelFor(2, g.ny - 2, [&](int j) {
      for (int i = 2; i < g.nx - 2; ++i) {
        const size_t c = g.at(i, j);
        if (!there(was[c])) continue;
        for (const int d : {1, -1, g.nx, -g.nx}) {
          const float v = was[c + d], past = was[c + 2 * d], back = was[c - d], drop = was[c] - v;
          if (!there(v) || drop < 3 * g.g) continue;
          // (a steep wall falls as much in the cells round it: that is no jump)
          if ((there(past) && v - past > drop * 0.5f) || (there(back) && back - was[c] > drop * 0.5f)) continue;
          r.up[c] = std::min(r.up[c], v);
        }
      }
    });
  };
  // How deep the glass can lie at spots all over a window, square to it: where the plug is reached, less the sheet.
  struct Spot { double x, y, deep; V3 at; };
  const auto reach = [&](const Win& w, double from, int n) {
    double lo[2] = {kFar, kFar}, hi[2] = {-kFar, -kFar};
    for (const vec2& p : w.opening[0]) lo[0] = std::min(lo[0], p.x), lo[1] = std::min(lo[1], p.y), hi[0] = std::max(hi[0], p.x), hi[1] = std::max(hi[1], p.y);
    std::vector<Spot> all(size_t(n) * n, {0, 0, -1, {}}), out;
    parallelFor(0, n * n, [&](int c) {
      const double x = lo[0] + (hi[0] - lo[0]) * (c % n + 0.5) / n, y = lo[1] + (hi[1] - lo[1]) * (c / n + 0.5) / n;
      if (sample(w.grid, w.side, x, y) > -(R + 0.3)) return;
      const V3 in = w.s.inward(x, y), top = w.on(x, y, w.s.depth(x, y));
      if (top[0] < r.from + R || top[0] > r.to - R) return;  // (outside a cabin set by hand)
      V3 d;
      for (int k = 0; k < 3; ++k) d[k] = in[0] * w.s.fr.u[k] + in[1] * w.s.fr.v[k] + in[2] * w.s.fr.w[k];
      double was = -1;
      for (double t = from; t < 12; t += 0.05) {
        const V3 p{top[0] + t * d[0], top[1] + t * d[1], top[2] + t * d[2]};
        if (p[2] < trim(p[0])) break;  // (below the cut line there is no glass)
        const double i = (p[0] - g.x0) / g.g, j = (p[1] - g.y0) / g.g;
        if (i < 0 || j < 0 || i > g.nx - 1 || j > g.ny - 1) break;
        const float z = r.h[g.cell(p[0], p[1])];
        if (there(z) && sample(g, r.h, p[0], p[1]) >= p[2]) {
          was = t;
          break;
        }
      }
      all[c] = {x, y, was < 0 ? 99 : was - q.sheet, top};
    });
    for (const Spot& s : all)
      if (s.deep >= 0) out.push_back(s);
    return out;
  };

  // Tried with all of them forward; then without those that cannot follow.
  const double aim = std::max(0.0, q.forward - q.room);
  for (size_t k = 0; k < wins.size(); ++k) lay(k, aim);
  wayUp();
  r.h = rollUnder(g, r.up, R);
  stopPoint();
  std::vector<double> can(wins.size(), 0);
  for (size_t k = 0; k < wins.size(); ++k) {
    CabinRoll::Seat& s = r.seats[q.keys[k]];
    std::vector<double> deep;
    size_t near2 = 0, clear = 0;
    for (const Spot& p : reach(*wins[k], std::max(0.0, q.forward - 0.1) + q.sheet, 60)) deep.push_back(p.deep), near2 += p.deep < q.forward + 0.15, clear += p.deep < wins[k]->thickWall + 0.6;
    s.own = s.follows = deep.empty() ? 0 : double(near2) / deep.size();
    s.clear = deep.empty() ? 1 : double(clear) / deep.size();
    can[k] = shareOf(deep, std::min(q.share, 0.75));
  }
  for (size_t k = 0; k < wins.size(); ++k)
    for (size_t o = 0; o < wins.size(); ++o)
      if (wins[k]->pair == wins[o]->key) {
        r.seats[q.keys[k]].follows = std::min(r.seats[q.keys[k]].own, r.seats[q.keys[o]].own);
        can[k] = std::max(can[k], can[o]);
      }
  bool again = false;
  for (size_t k = 0; k < wins.size(); ++k) {
    CabinRoll::Seat& s = r.seats[q.keys[k]];
    s.forward = s.follows >= q.share, s.deep = q.forward;
    if (s.forward) continue;
    // As far forward as three quarters of it can follow, and no deeper than just behind the wall.
    s.deep = std::clamp(can[k], q.forward, wins[k]->thickWall + q.room);
    ahead[k] = 0, again = true;
    lay(k, s.deep - q.room);
  }
  if (again) wayUp(), r.h = rollUnder(g, r.up, R);
  stopPoint();
  // Teeth and thin ridges standing out of the plug (from ribs, grooves and wiper stubs in the wall) would
  // print into the sheet: only what a larger ball reaches stays. It only ever goes down; glass that came
  // forward keeps its edge.
  {
    const Heights calm = rollOver(g, rollUnder(g, r.h, 1.5), 1.5);
    parallelFor(size_t(0), N, [&](size_t c) {
      const int k = r.by[c];
      if ((k && ahead[k - 1]) || !there(r.h[c]) || !there(calm[c])) return;
      r.h[c] = std::min(r.h[c], calm[c]);
    });
  }
  // The inside corner of a groove is no sharper than the sheet can go: filled round. Where that would press
  // the sheet against the body, the plug lies lower round there instead.
  {
    const double round = q.sheet + 0.5, keep = std::max(0.02, q.room / 2);
    const Heights most = rollUnder(g, r.up, q.sheet + keep), was = r.h;
    Heights down(N, 0), h;
    for (int turn = 0; turn < 5; ++turn) {
      stopPoint();
      Heights low(N);
      for (size_t c = 0; c < N; ++c) low[c] = there(was[c]) ? was[c] - down[c] : was[c];
      h = rollUnder(g, rollOver(g, low, round), round);
      Heights over(N, 0);
      double worst = 0;
      for (size_t c = 0; c < N; ++c)
        if (there(h[c]) && there(most[c]) && there(was[c])) over[c] = std::max(0.f, h[c] - most[c]), worst = std::max<double>(worst, over[c]);
      if (worst < 0.01) break;
      // (lowered as much, evenly for a millimetre round it)
      Heights wide(N);
      const int n = int(1.0 / g.g);
      for (int pass = 0; pass < 2; ++pass) {
        parallelFor(0, g.ny, [&](int j) {
          for (int i = 0; i < g.nx; ++i) {
            float m = 0;
            for (int d = -n; d <= n; ++d) m = std::max(m, over[pass ? g.at(i, std::clamp(j + d, 0, g.ny - 1)) : g.at(std::clamp(i + d, 0, g.nx - 1), j)]);
            wide[g.at(i, j)] = m;
          }
        });
        over = wide;
      }
      soften(g, over, 0.3);
      for (size_t c = 0; c < N; ++c) down[c] += 1.15f * over[c];
    }
    for (size_t c = 0; c < N; ++c)
      if (there(was[c]) && there(h[c])) r.h[c] = there(most[c]) ? std::min(h[c], std::max(most[c], was[c] - down[c])) : h[c];
  }
  // Ribs and steps the map has no cells for: measured, and gone round.
  for (int turn = 0; turn < 3; ++turn) {
    const Heights by = giveWay(car, g, q.sheet + std::min(0.05, 0.7 * q.room), [&](size_t c) { return there(r.h[c]) && r.first[c] > -1e8f && r.h[c] > trim(g.x(int(c % g.nx))) - 4; }, [&](size_t c) { return V3{g.x(int(c % g.nx)), g.y(int(c / g.nx)), double(r.h[c])}; }, &r.h);
    for (size_t c = 0; c < N; ++c)
      if (there(r.h[c])) r.h[c] -= 1.15f * by[c];
  }
  // The sheet shows every tooth of the map's cells on a steep edge: evened out, and a little lower, evenly for a
  // millimetre round it, where that would take room from the body.
  {
    const double sigma = 0.3;
    const Heights was = r.h;
    Heights part(N), sum(N), over(N, 0);
    for (size_t c = 0; c < N; ++c) part[c] = there(was[c]) ? 1.f : 0.f, sum[c] = there(was[c]) ? was[c] : 0.f;
    soften(g, part, sigma), soften(g, sum, sigma);
    parallelFor(size_t(0), N, [&](size_t c) {
      if (there(was[c])) r.h[c] = sum[c] / part[c];
    });
    parallelFor(0, g.ny, [&](int j) {
      for (int i = 0; i < g.nx; ++i) {
        const size_t c = g.at(i, j), l = g.at(std::max(i - 1, 0), j), e = g.at(std::min(i + 1, g.nx - 1), j), u = g.at(i, std::max(j - 1, 0)), d = g.at(i, std::min(j + 1, g.ny - 1));
        if (!there(was[c]) || !there(was[l]) || !there(was[e]) || !there(was[u]) || !there(was[d])) continue;
        const double sx = (r.h[e] - r.h[l]) / (2 * g.g), sy = (r.h[d] - r.h[u]) / (2 * g.g), lean = std::sqrt(1 + sx * sx + sy * sy);
        over[c] = float(std::max(0.0, (r.h[c] - was[c]) / lean - 0.1 * q.room) * std::min(lean, 3.0));
      }
    });
    Heights wide(N);
    const int n = int(1.0 / g.g);
    for (int pass = 0; pass < 2; ++pass) {
      parallelFor(0, g.ny, [&](int j) {
        for (int i = 0; i < g.nx; ++i) {
          float m = 0;
          for (int d = -n; d <= n; ++d) m = std::max(m, over[pass ? g.at(i, std::clamp(j + d, 0, g.ny - 1)) : g.at(std::clamp(i + d, 0, g.nx - 1), j)]);
          wide[g.at(i, j)] = m;
        }
      });
      over = wide;
    }
    soften(g, over, 0.5);
    for (size_t c = 0; c < N; ++c)
      if (there(r.h[c])) r.h[c] -= over[c];
  }
  // How deep each window's glass comes, and where something small of the body dents it.
  for (size_t k = 0; k < wins.size(); ++k) {
    const Win& w = *wins[k];
    CabinRoll::Seat& s = r.seats[q.keys[k]];
    const int n = std::clamp(int(std::max(w.size[0], w.size[1]) / 0.3), 40, 160);
    const std::vector<Spot> all = reach(w, q.sheet, n);
    std::vector<double> d;
    for (const Spot& p : all)
      if (p.deep < 90) d.push_back(p.deep);
    s.depth = shareOf(d, 0.5);
    double lo[2] = {kFar, kFar}, hi[2] = {-kFar, -kFar};
    for (const vec2& p : w.opening[0]) lo[0] = std::min(lo[0], p.x), lo[1] = std::min(lo[1], p.y), hi[0] = std::max(hi[0], p.x), hi[1] = std::max(hi[1], p.y);
    Grid m;
    m.nx = m.ny = n;
    Mask deep(m.size(), 0);
    std::vector<const Spot*> at(m.size(), nullptr);
    for (const Spot& p : all) {
      const size_t c = m.at(std::clamp(int((p.x - lo[0]) / (hi[0] - lo[0]) * n), 0, n - 1), std::clamp(int((p.y - lo[1]) / (hi[1] - lo[1]) * n), 0, n - 1));
      at[c] = &p, deep[c] = p.deep > s.depth + 0.8 && p.deep < 90;
    }
    std::vector<size_t> sizes;
    const std::vector<int> of = pieces(m, deep, sizes);
    const double each = (hi[0] - lo[0]) * (hi[1] - lo[1]) / m.size();
    double worst = 0;
    for (size_t c = 0; c < of.size(); ++c) {
      // (less is only the round-off at the rim)
      if (!of[c] || !s.forward || sizes[of[c] - 1] * each < 3 || at[c]->deep < s.depth + 2 || at[c]->deep <= worst) continue;
      worst = at[c]->deep;
      s.dent = {{"deep", worst - s.depth}, {"area", sizes[of[c] - 1] * each}, {"at", at3(at[c]->at)}};
    }
  }
  return r;
}

struct Asked {
  Ask q;
  double own[4], asked[2];
  double used[2];  // the cut line, front and rear
  bool moved = false, low = false;  // off its asked height: under a window, or up to the body
};
Asked askOf(const Car& car, const json& p) {
  Asked a;
  Ask& q = a.q;
  q.keys = chosen(car, p);
  q.sheet = sizeOf(p, "sheet", 0.5), q.room = std::max(kRoom, sizeOf(p, "room", 0.1)), q.glue = sizeOf(p, "glue", "cabin", 3), q.warn = sizeOf(p, "glueWarn", 1);
  q.forward = sizeOf(p, "forward", 0.2), q.share = sizeOf(p, "forwardShare", 0.9), q.cell = sizeOf(p, "cell", 0);
  if (!(q.sheet > 0 && sizeOf(p, "room", 0.1) >= 0 && q.glue >= 0)) throw StepError("Check the sheet, the room and the glue edge: they cannot be below zero.");
  if (q.keys.empty()) return a;
  const std::array<double, 2> own = ownLine(car, q.keys, q.glue);
  double from = kFar, to = -kFar;
  for (const int k : q.keys) from = std::min(from, car.wins[k].lo[0] - q.glue - car.wins[k].thickWall), to = std::max(to, car.wins[k].hi[0] + q.glue + car.wins[k].thickWall);
  a.own[0] = own[0], a.own[1] = own[1], a.own[2] = from, a.own[3] = to;
  const json cut = p.contains("cut") && p["cut"].is_object() ? p["cut"] : json::object();
  a.used[0] = a.asked[0] = sizeOf(cut, "front", own[0]), a.used[1] = a.asked[1] = sizeOf(cut, "rear", own[1]);
  // (a line or an end outside the body is taken to its edge)
  for (double& z : a.used)
    if (z < car.lo[2]) z = car.lo[2], a.low = true;
  q.from = std::clamp(sizeOf(cut, "from", from), car.lo[0] - 1, car.hi[0]), q.to = std::clamp(sizeOf(cut, "to", to), car.lo[0], car.hi[0] + 1);
  if (q.to < q.from + 2) q.from = from, q.to = to;
  // A line set by hand stays under the windows.
  double over = 0;
  for (const int k : q.keys)
    for (const V3& e : car.wins[k].line) over = std::max(over, lineAt(car, a.used, e[0]) - (e[2] - std::min(q.warn, q.glue)));
  if (over > 1e-6) a.used[0] -= over, a.used[1] -= over, a.moved = true;
  // Looked up from the lower of its own line and the one that is used, so another height needs no new look.
  for (int k = 0; k < 2; ++k) q.line[k] = std::min(own[k], a.used[k]);
  return a;
}
std::shared_ptr<const CabinRoll> rollOf(Car& car, Said& said, const Ask& q) {
  std::string key = keyOf({q.sheet, q.room, q.forward, q.share, q.line[0], q.line[1], q.from, q.to, q.cell});
  for (const int k : q.keys) key += std::to_string(k) + ",";
  return stage<CabinRoll>(car, said, "roll", key, "roll", [&] { return rolled(car, q); });
}
}  // namespace

double cabinDepth(Car& car, int win, double otherwise) {
  std::lock_guard<std::mutex> hold(car.lock);
  const auto it = car.kept.find("roll");
  if (it == car.kept.end()) return otherwise;
  const auto r = std::any_cast<std::shared_ptr<const CabinRoll>>(it->second.what);
  return r->why.empty() && size_t(win) < r->seats.size() && r->seats[win].depth > 0 ? r->seats[win].depth : otherwise;
}

// ------------------------------------------------------------ the glue edge
double Glue::share(double under) const {
  size_t n = 0;
  for (const double w : wide) n += w < under - 1e-6;
  return wide.empty() ? 0 : double(n) / wide.size();
}
json runsOf(const std::vector<V3>& at, const std::function<bool(size_t)>& is, size_t least) {
  json all = json::array();
  const size_t n = at.size();
  size_t start = 0;
  while (start < n && is(start)) ++start;
  if (start == n && n) all.push_back(lineOf(at));
  else
    for (size_t i = start; i < start + n; ++i) {
      std::vector<V3> run;
      for (; i < start + n && is(i % n); ++i) run.push_back(at[i % n]);
      if (run.size() >= least) all.push_back(lineOf(run));
    }
  return all;
}
json Glue::told(double warn, bool lines) const {
  std::vector<double> v = wide;
  json j{{"least", shareOf(v, 0)}, {"p5", shareOf(v, 0.05)}, {"median", shareOf(v, 0.5)}, {"weak", share(warn)}, {"bare", share(0.3)}};
  if (!lines) return j;
  j["lines"] = runsOf(at, [&](size_t i) { return wide[i] < warn - 1e-6; });
  j["why"] = {{"noWall", why[0]}, {"steep", why[1]}, {"neighbour", why[2]}, {"noRoom", why[3]}};
  return j;
}

json Glue::warns(const std::string& key, double under) const {
  constexpr double none = 0.3;
  const bool bare = share(none) > 0.2;
  if (!bare && share(under) <= 0.1) return nullptr;
  // (where: the middle of the longest such stretch)
  const size_t n = wide.size();
  size_t best = 0, long_ = 0;
  for (size_t i = 0, run = 0; i < 2 * n; ++i) {
    run = wide[i % n] < (bare ? none : under) - 1e-6 ? run + 1 : 0;
    if (run > long_ && run <= n) long_ = run, best = (i - run / 2) % n;
  }
  return {{"code", bare ? "no-edge" : "weak-edge"}, {"keys", {key}}, {"weak", share(under)}, {"bare", share(none)}, {"at", at3(at[best])}};
}

Glue glueOf(const Win& w, double asked, const std::function<int(size_t, double, double)>& ok) {
  Glue g;
  const SimplePolygon& ring = w.opening[0];
  const std::vector<vec2> p = along(ring, std::max(16, int(lengthOf(ring) / 0.25)));
  const size_t n = p.size();
  g.wide.resize(n), g.at.resize(n);
  std::vector<int> why(n, 0);
  parallelFor(size_t(0), n, [&](size_t i) {
    const vec2 t = p[(i + 1) % n] - p[(i + n - 1) % n];
    const double l = std::max(1e-9, std::hypot(t.x, t.y));
    const vec2 out{t.y / l, -t.x / l};
    double got = 0;
    // (past the first 0.15 mm, where the edge itself is rounded)
    for (double d = 0.15; d <= asked + 1e-6; d += 0.05) {
      const double x = p[i].x + out.x * d, y = p[i].y + out.y * d;
      if ((why[i] = ok(w.grid.cell(x, y), x, y))) break;
      got = d;
    }
    g.wide[i] = std::min(asked, got);
    g.at[i] = w.on(p[i].x, p[i].y, w.s.depth(p[i].x, p[i].y));
  });
  for (const int k : why)
    if (k) g.why[k - 1] += 1.0 / n;
  return g;
}

// ------------------------------------------------------------ a buck
namespace {
// The height of the nearest of some points.
struct Nearest {
  const SimplePolygon& p;
  const std::vector<double>& z;
  double at(const vec2& q) const {
    double best = 1e18, v = 0;
    for (size_t i = 0; i < p.size(); ++i) {
      const vec2 a = p[i], e = p[(i + 1) % p.size()] - a;
      const double l = e.x * e.x + e.y * e.y, t = l > 0 ? std::clamp(((q.x - a.x) * e.x + (q.y - a.y) * e.y) / l, 0.0, 1.0) : 0;
      const double d = (a.x + t * e.x - q.x) * (a.x + t * e.x - q.x) + (a.y + t * e.y - q.y) * (a.y + t * e.y - q.y);
      if (d < best) best = d, v = z[i] + t * (z[(i + 1) % p.size()] - z[i]);
    }
    return v;
  }
};
// Whether a spot lies inside an outline: only near the edge is that worked out exactly.
struct Around {
  Grid g;
  Heights d;
  Polygons in;
  Around(const Grid& fine, Polygons p) : in(std::move(p)) {
    g = {fine.x0, fine.y0, fine.g * 8, fine.nx / 8 + 2, fine.ny / 8 + 2};
    d.resize(g.size());
    parallelFor(size_t(0), d.size(), [&](size_t c) { d[c] = (float)edgeDistance(in, g.x(int(c % g.nx)), g.y(int(c / g.nx))); });
  }
  bool within(double x, double y, double by = 0) const {
    const double e = sample(g, d, x, y);
    return e < -0.8 * g.g - by || (e < 0.8 * g.g && edgeDistance(in, x, y) < -by);
  }
};
SimplePolygon offsetRing(const SimplePolygon& r, double by, double step) {
  const CrossSection o = largest(CrossSection(Polygons{r}).Offset(by, JoinType::Round, 2, {32})).Simplify(0.004);
  const Polygons p = o.ToPolygons();
  return p.empty() ? SimplePolygon{} : spaced(p[0], step);
}
constexpr double kStep = 0.5;  // the small step at a buck's cut line, where its skirt begins

// A name, 0.4 mm deep in the skirt's side that faces `to`: letters through that side, less the skirt a little
// smaller. The skirt lies under the cut line, so they never touch what shapes the glass.
Manifold nameIn(const BuckPlan& p, const SimplePolygon& rim, const SimplePolygon& ledge, const std::string& name, const vec2& to) {
  const double high = std::min(4.0, p.skirt - 1.5);
  const CrossSection text = high > 1.5 ? letters(name, high) : CrossSection();
  if (text.IsEmpty()) return {};
  const Nearest level{p.cut, p.level};
  const double base = *std::min_element(p.level.begin(), p.level.end()) - p.skirt, half = text.Bounds().max.x + 1;
  const vec2 d = to / std::hypot(to.x, to.y), u{-d.y, d.x};
  const manifold::Rect box = CrossSection(Polygons{rim}).Bounds();
  const vec2 c{(box.min.x + box.max.x) / 2, (box.min.y + box.max.y) / 2};
  // (as far out as the skirt is right there: beside a wheel arch it may lie well further in than elsewhere)
  double out = -kFar;
  for (const vec2& q : rim)
    if (std::fabs((q.x - c.x) * u.x + (q.y - c.y) * u.y) < half) out = std::max(out, (q.x - c.x) * d.x + (q.y - c.y) * d.y);
  const SimplePolygon r = offsetRing(rim, -0.4, 0.6), l = offsetRing(ledge, -0.4, 0.35);
  if (out < 0 || r.empty() || l.empty()) return {};
  // Seen from outside, u runs to the right and v up.
  const Frame at{{c.x + d.x * (out + 1), c.y + d.y * (out + 1), base + p.skirt / 2}, {u.x, u.y, 0}, {0, 0, 1}, {d.x, d.y, 0}};
  const Manifold cut = placed(Manifold::Extrude(text.ToPolygons(), 9).Translate({0, 0, -9}), at);
  const Plan q = planOf(r, {l}, {});
  std::vector<V3> f(q.p.size()), k(q.p.size());
  for (size_t v = 0; v < q.p.size(); ++v) f[v] = {q.p[v].x, q.p[v].y, q.from[v] < r.size() ? base - 0.1 : level.at(q.p[v])}, k[v] = {q.p[v].x, q.p[v].y, base - 5};
  return cut - skin(q, f, k);
}
}  // namespace

Buck buckOf(const BuckPlan& p) {
  Buck b;
  constexpr double step = kStep, sunk = 0.6;
  const Grid& g = *p.grid;
  const Nearest level{p.cut, p.level};
  double least = kFar, most = -kFar;
  for (const double z : p.level) least = std::min(least, z), most = std::max(most, z);
  b.base = least - p.skirt;
  const double out = step + std::max(0.03, std::tan(p.draft * 3.14159265358979 / 180) * (most - b.base));
  // Seen from above every ring lies outside the one before, so one map over them is the whole buck.
  const SimplePolygon rim = offsetRing(p.cut, out + 0.02, 0.6), ledge = offsetRing(p.cut, step, 0.35), edge = offsetRing(p.cut, -0.015, 0.3);
  if (rim.empty() || ledge.empty() || edge.empty()) return b;
  const Polygons in{edge};
  const Around round(g, in);
  const auto inside = [&](double x, double y) { return round.within(x, y, 0.04); };
  std::vector<vec2> pts = detail(g, *p.top, inside, p.detail);
  stopPoint();
  for (const vec2& q : p.points)
    if (inside(q.x, q.y)) pts.push_back(q);
  const Plan plan = planOf(rim, {p.cut, ledge, edge}, pts);
  stopPoint();
  const size_t n0 = rim.size(), n1 = n0 + p.cut.size(), n2 = n1 + ledge.size(), n3 = n2 + edge.size();
  std::vector<V3> front(plan.p.size()), back(plan.p.size());
  parallelFor(size_t(0), plan.p.size(), [&](size_t v) {
    const vec2 q = plan.p[v];
    const uint32_t f = plan.from[v];
    double z;
    if (f < n0) z = b.base - 0.1;
    else if (f < n1) z = p.level[f - n0];
    else if (f < n2) z = level.at(q);
    else if (p.exact) z = std::max(p.exact(q.x, q.y), (f < n3 ? level.at(q) : -kFar) + 0.002);
    else {
      double h = 0, w = 0;
      const double fx = std::clamp((q.x - g.x0) / g.g, 0.0, g.nx - 1.001), fy = std::clamp((q.y - g.y0) / g.g, 0.0, g.ny - 1.001);
      const int i = int(fx), j = int(fy);
      for (int k = 0; k < 4; ++k) {
        const float t = (*p.top)[g.at(i + (k & 1), j + (k >> 1))];
        const double m = (k & 1 ? fx - i : 1 - fx + i) * (k >> 1 ? fy - j : 1 - fy + j);
        if (there(t)) h += m * t, w += m;
      }
      z = w > 1e-6 ? h / w : -kFar;
      // (never under its own cut line, where the glass is not cut anyway)
      z = std::max(z, f < n3 ? level.at(q) + 0.002 : b.base + 1);
    }
    front[v] = {q.x, q.y, z}, back[v] = {q.x, q.y, b.base - sunk};
  });
  b.plug = skin(plan, front, back);
  b.plug.NumTri();
  b.foot = {rim};
  if (!p.label.empty()) b.cuts = nameIn(p, rim, ledge, p.label, p.labelSide);
  // Air out of the groove: a fine hole from its lowest line into a wide one from below.
  std::vector<Manifold> bores;
  for (const vec2& q : p.airGroove > 0.05 ? p.groove : std::vector<vec2>{}) {
    stopPoint();
    const double r = p.airBelow / 2;
    if (edgeDistance({ledge}, q.x, q.y) > -(r + 0.4) || edgeDistance(in, q.x, q.y) > -p.airGroove) {
      ++b.shut, b.shutAt.push_back(q);
      continue;
    }
    double low = kFar;
    for (int k = 0; k < 24; ++k)
      for (const double e : {0.0, 0.5, 1.0}) {
        const double x = q.x + (r + 0.6) * e * std::cos(k * 0.2618), y = q.y + (r + 0.6) * e * std::sin(k * 0.2618);
        const double z = edgeDistance(in, x, y) < 0 ? (*p.top)[g.cell(x, y)] : level.at({x, y});
        if (there(z)) low = std::min(low, z);
      }
    const float own = (*p.top)[g.cell(q.x, q.y)];
    if (!there(low) || !there(own) || low - 1.2 < b.base) {
      ++b.shut, b.shutAt.push_back(q);
      continue;
    }
    ++b.holes;
    const double from = b.base - 20;
    if (r > 0.05) bores.push_back(Manifold::Cylinder(low - 1.2 - from, r, r, {24}).Translate({q.x, q.y, from}));
    bores.push_back(Manifold::Cylinder(own + 3 - from, p.airGroove / 2, p.airGroove / 2, {12}).Translate({q.x, q.y, from}));
  }
  if (!bores.empty()) b.cuts = b.cuts + Manifold::BatchBoolean(bores, OpType::Add);
  return b;
}

Manifold plateOf(const std::vector<Polygons>& feet, double border, double thick, double airTop, double airBelow, const std::vector<vec2>& bores, const double* size) {
  thick = std::max(1.0, thick);
  manifold::Rect box = CrossSection(feet[0]).Bounds();
  for (const Polygons& f : feet) box = box.Union(CrossSection(f).Bounds());
  const vec2 mid{(box.min.x + box.max.x) / 2, (box.min.y + box.max.y) / 2};
  const double px = size ? size[0] : box.max.x - box.min.x + 2 * border, py = size ? size[1] : box.max.y - box.min.y + 2 * border;
  Manifold plate = Manifold::Extrude(CrossSection::Square({px - 4, py - 4}, true).Offset(2, JoinType::Round, 2, {32}).Translate(size ? vec2{size[0] / 2, size[1] / 2} : mid).ToPolygons(), thick).Translate({0, 0, -thick});
  const vec2 c = size ? vec2{size[0] / 2, size[1] / 2} : mid;
  // Underneath, channels a millimetre deep run to the plate's edges; holes round every skirt and the bores
  // from above come out in them.
  std::vector<CrossSection> ways;
  std::vector<Manifold> air;
  const double deep = std::min(1.0, thick - 1);
  const auto way = [&](vec2 a, vec2 b) {
    const vec2 d = b - a;
    const double l = std::hypot(d.x, d.y);
    if (l < 1e-6) return;
    const vec2 n{-d.y / l, d.x / l};
    ways.push_back(CrossSection(ccw({a + n, a - n, b - n, b + n})));
  };
  const int across = std::max(1, int(px / 12));
  std::vector<double> lanes;
  for (int k = 0; k < across; ++k) lanes.push_back(c.x - px / 2 + px * (k + 0.5) / across), way({lanes.back(), c.y - py / 2 - 1}, {lanes.back(), c.y + py / 2 + 1});
  way({c.x - px / 2 - 1, c.y}, {c.x + px / 2 + 1, c.y});
  const auto lane = [&](const vec2& q) {
    double best = lanes[0];
    for (const double x : lanes)
      if (std::fabs(x - q.x) < std::fabs(best - q.x)) best = x;
    way(q, {best, q.y});
  };
  for (const vec2& q : bores) {
    air.push_back(Manifold::Cylinder(thick + 2, std::max(airBelow, 1.0) / 2, std::max(airBelow, 1.0) / 2, {24}).Translate({q.x, q.y, -thick - 1}));
    lane(q);
  }
  for (const Polygons& f : feet) {
    if (airTop < 0.05) break;
    const CrossSection line = largest(CrossSection(f).Offset(airTop / 2 + 0.8, JoinType::Round, 2, {32}));
    if (line.IsEmpty()) continue;
    if (deep > 0.25) ways.push_back(line.Offset(1, JoinType::Round, 2, {32}) - line.Offset(-1, JoinType::Round, 2, {32}));
    const SimplePolygon ring = line.ToPolygons()[0];
    for (const vec2& q : along(ring, std::max(4, (int)std::lround(lengthOf(ring) / 10)))) {
      air.push_back(Manifold::Cylinder(thick + 2, airTop / 2, airTop / 2, {16}).Translate({q.x, q.y, -thick - 1}));
      if (thick > 1.6 && airBelow > airTop) air.push_back(Manifold::Cylinder(thick, airBelow / 2, airBelow / 2, {24}).Translate({q.x, q.y, -thick - 1}));
    }
  }
  if (deep > 0.25) air.push_back(Manifold::Extrude(CrossSection::BatchBoolean(ways, OpType::Add).Simplify(0.01).ToPolygons(), 1 + deep).Translate({0, 0, -thick - 1}));
  return plate - Manifold::BatchBoolean(air, OpType::Add);
}

namespace {
// ------------------------------------------------------------ the cut line
struct Foot {
  std::string why;
  SimplePolygon cut;
  std::vector<double> level;
  std::vector<uint8_t> flat;  // where the sheet lies nearly level at the cut
};

// Seen from above, sides that come in and go out again (behind a wheel arch) go out gently: else the cut folds back round a
// hook. Only ever further in.
CrossSection gentle(const CrossSection& c) {
  const Polygons p = c.ToPolygons();
  if (p.empty()) return c;
  constexpr double step = 0.1, slope = 0.7;
  const manifold::Rect box = c.Bounds();
  const double middle = (box.min.y + box.max.y) / 2;
  const int n = int((box.max.x - box.min.x) / step);
  if (n < 20) return c;
  std::vector<double> side[2] = {std::vector<double>(n, 0), std::vector<double>(n, 0)};
  for (int i = 0; i < n; ++i) {
    // (the stretch across the middle: a hook's tip beside it is none of the side. None there: the front or rear edge itself)
    const double x = box.min.x + (i + 0.5) * step;
    std::vector<double> y;
    for (size_t k = 0; k < p[0].size(); ++k) {
      const vec2 a = p[0][k], b = p[0][(k + 1) % p[0].size()];
      if ((a.x > x) != (b.x > x)) y.push_back(a.y + (x - a.x) / (b.x - a.x) * (b.y - a.y));
    }
    std::sort(y.begin(), y.end());
    if (y.empty()) continue;
    side[0][i] = -y.front(), side[1][i] = y.back();
    for (size_t k = 0; k + 1 < y.size(); k += 2)
      if (y[k] < middle && y[k + 1] > middle) side[0][i] = -y[k], side[1][i] = y[k + 1];
  }
  SimplePolygon ring;
  for (int s = 0; s < 2; ++s) {
    const std::vector<double>& v = side[s];
    std::vector<double> up(n), down(n), most(n, 1e9);
    for (int i = 0; i < n; ++i) up[i] = std::max(v[i], i ? up[i - 1] : -1e9);
    for (int i = n; i-- > 0;) down[i] = std::max(v[i], i + 1 < n ? down[i + 1] : -1e9);
    for (int i = 0; i < n; ++i)
      if (std::min(up[i], down[i]) - v[i] > 0.1) most[i] = v[i];
    for (int i = 1; i < n; ++i) most[i] = std::min(most[i], most[i - 1] + slope * step);
    for (int i = n - 1; i-- > 0;) most[i] = std::min(most[i], most[i + 1] + slope * step);
    for (int k = 0; k < n; ++k) {
      const int i = s ? n - 1 - k : k;
      const double y = std::min(most[i], std::max(box.max.y, -box.min.y) + 5);
      ring.push_back({i == 0 ? box.min.x - 1 : i == n - 1 ? box.max.x + 1 : box.min.x + (i + 0.5) * step, s ? y : -y});
    }
  }
  return largest(c ^ CrossSection(ccw(ring)));
}

// The plug's outline at the cut line: the body's own wall there, a sheet and its room further in. Where the
// sheet lies nearly level at that height the line climbs to where it is steeper, if enough glue edge is left.
Foot footOf(Car& car, const CabinRoll& r, const Ask& q, const double line[2]) {
  Foot f;
  const Grid& g = r.g;
  const double R = q.sheet + q.room, lean = (line[1] - line[0]) / (car.hi[0] - car.lo[0]);
  size_t open = 0;
  const Polygons wall = sliceOf(car.mesh, {0, 0, line[0] - lean * car.lo[0]}, {1, 0, lean}, {0, 1, 0}, &open);
  const CrossSection solid = CrossSection::NonZero(wall);
  const CrossSection field = CrossSection::Square({r.to - r.from, car.hi[1] - car.lo[1] + 4}).Translate({r.from, car.lo[1] - 2});
  // Under the car only: where the line runs above the wings, the open air beside the cabin is no inside.
  Mask under(g.size());
  for (size_t c = 0; c < g.size(); ++c) {
    const int i = int(c % g.nx), j = int(c / g.nx);
    under[c] = (r.first[c] < 1e8f || r.by[c]) && i && j && i < g.nx - 1 && j < g.ny - 1;
  }
  const Polygons cover = contour(g, signedDistance(g, under, 0.1), 0);
  if (cover.empty()) return f.why = "no-room", f;
  CrossSection room = field - solid;
  room = room ^ filled(CrossSection(cover));
  CrossSection best;
  size_t most = 0;
  for (const CrossSection& part : room.Decompose()) {
    const Polygons ring = part.ToPolygons();
    size_t n = 0;
    for (size_t c = 0; c < g.size(); c += 97)
      if (under[c] && r.first[c] > -1e8f && edgeDistance(ring, g.x(int(c % g.nx)), g.y(int(c / g.nx))) < 0) ++n;
    if (n > most) most = n, best = part;
  }
  if (!most) return f.why = open ? "not-closed" : "no-room", f;
  // Only where the plug itself gets up to the line: just under a deck the body's inside is far wider than above it.
  Heights below(g.size(), 1);
  for (size_t c = 0; c < g.size(); ++c)
    if (under[c] && there(r.h[c])) below[c] = float(std::clamp(lineAt(car, line, g.x(int(c % g.nx))) + 0.02 - r.h[c], -1.0, 1.0));
  // (rolled round: no corner sharper than the sheet can go; a post standing in it leaves no hole)
  // (nearly level there its edge wanders: evened out over 3 mm, so the cut stays easy to follow)
  const CrossSection plug = filled(CrossSection(contour(g, below, 0))).Offset(1.5, JoinType::Round, 2, {32}).Offset(-3, JoinType::Round, 2, {32}).Offset(1.5, JoinType::Round, 2, {32});
  stopPoint();
  best = best.Offset(-R, JoinType::Round, 2, {48}) ^ plug;
  best = gentle(largest(best.Offset(-0.6, JoinType::Round, 2, {48}).Offset(0.6, JoinType::Round, 2, {48})));
  best = largest(best.Offset(0.8, JoinType::Round, 2, {48}).Offset(-1.6, JoinType::Round, 2, {48}).Offset(0.8, JoinType::Round, 2, {48}) ^ best).Simplify(0.01);
  if (best.IsEmpty() || best.Area() < 20) return f.why = open ? "not-closed" : "no-room", f;
  const SimplePolygon ring = spaced(best.ToPolygons()[0], 0.4);
  const size_t n = ring.size();
  std::vector<double> climb(n, 0);
  std::vector<vec2> in(n);
  for (size_t i = 0; i < n; ++i) {
    vec2 t{0, 0};
    for (int k = 1; k <= 3; ++k) t = t + ring[(i + k) % n] - ring[(i + n - k) % n];
    const double l = std::max(1e-9, std::hypot(t.x, t.y));
    in[i] = {-t.y / l, t.x / l};
  }
  const auto height = [&](const vec2& p) {
    const float z = r.h[g.cell(p.x, p.y)];
    return there(z) ? sample(g, r.h, p.x, p.y) : -kFar;
  };
  constexpr double each = 0.05, furthest = 9;
  // How far in the plug first reaches `up` above the line there, and how steep it is at that spot (degrees).
  const auto reach = [&](size_t i, double up, double& steep) {
    const auto over = [&](double s) {
      const vec2 p = ring[i] + in[i] * s;
      return height(p) - lineAt(car, line, p.x) - up;
    };
    for (double s = 0.05; s < furthest; s += each) {
      const double v = over(s);
      if (v < 0 || v < -1e8) continue;
      const double a = over(s + 0.3), b = s > 0.3 ? over(s - 0.3) : s <= 0.1 && v > 0.25 ? v - 5 : over(0.05);
      steep = std::atan2(a - b, s > 0.3 ? 0.6 : 0.3 + s) * 57.29578;
      return s;
    }
    steep = 0;
    return furthest;
  };
  std::vector<std::vector<V3>> rims;
  for (const int k : q.keys) rims.push_back(car.wins[k].rim);
  const double top = std::min(2.0, q.glue - q.warn);
  parallelFor(size_t(0), n, [&](size_t i) {
    double at = 0;
    reach(i, 0, at);
    if (at >= 45) return;
    double best2 = at + 8;
    for (double up = 0.25; up <= top + 1e-6; up += 0.25) {
      double now;
      const double s = reach(i, up, now);
      if (s >= furthest) break;
      const vec2 p = ring[i] + in[i] * s;
      const V3 here{p.x, p.y, lineAt(car, line, p.x) + up};
      double left = kFar;
      for (const auto& rim : rims)
        for (const V3& e : rim) left = std::min(left, std::hypot(e[0] - here[0], e[1] - here[1], e[2] - here[2]));
      if (left < q.warn + R) break;
      if (now > best2) best2 = now, climb[i] = up;
      if (now >= 60) break;
    }
  });
  // Evened out along the line, so the cut stays easy to follow.
  {
    std::vector<double> was = climb;
    const int k = 6;
    for (size_t i = 0; i < n; ++i) {
      std::vector<double> v;
      for (int d = -k; d <= k; ++d) v.push_back(was[(i + n + d) % n]);
      climb[i] = shareOf(v, 0.5);
    }
    for (int pass = 0; pass < 3; ++pass) {
      was = climb;
      for (size_t i = 0; i < n; ++i) {
        double s = 0;
        for (int d = -k; d <= k; ++d) s += was[(i + n + d) % n];
        climb[i] = s / (2 * k + 1);
      }
    }
  }
  SimplePolygon moved(n);
  std::vector<double> level(n);
  for (size_t i = 0; i < n; ++i) {
    double steep;
    double s = climb[i] > 0.02 ? reach(i, climb[i], steep) : 0;
    // (a sill that hangs further in just above the line: the sheet comes down past that)
    if (const double past = reach(i, climb[i] + 0.6, steep); past < s + 0.6) s = past;
    moved[i] = ring[i] + in[i] * (s >= furthest ? 0 : s);
  }
  // (steps between neighbours that climbed a little differently are evened too)
  for (int pass = 0; pass < 4; ++pass) {
    const SimplePolygon was = moved;
    for (size_t i = 0; i < n; ++i)
      moved[i] = (was[(i + n - 1) % n] + was[i] * 2.0 + was[(i + 1) % n]) / 4.0;
  }
  for (size_t i = 0; i < n; ++i) level[i] = lineAt(car, line, moved[i].x) + (climb[i] > 0.02 ? climb[i] : 0);
  // The sheet's lower edge stands there a sheet further out: that has to be clear of the body too.
  for (int pass = 0; pass < 2; ++pass) {
    std::vector<double> by(n, 0);
    parallelFor(size_t(0), n, [&](size_t i) {
      for (const double up : {0.0, 0.4, 0.8})
        if (const auto h = car.near3->closestPointToPoint({moved[i].x, moved[i].y, level[i] + up}, q.sheet + 0.05)) by[i] = std::max(by[i], (q.sheet + 0.05 - h->distance) * (1 - up));
    });
    for (size_t i = 0; i < n; ++i) moved[i] = moved[i] + in[i] * std::max({by[(i + n - 2) % n], by[(i + n - 1) % n], by[i], by[(i + 1) % n], by[(i + 2) % n]});
  }
  const CrossSection clean = largest(gentle(largest(CrossSection::NonZero(ccw(moved))) ^ best).Offset(-0.3, JoinType::Round, 2, {48}).Offset(0.3, JoinType::Round, 2, {48})).Simplify(0.006);
  if (clean.IsEmpty() || clean.Area() < 20) return f.why = "no-room", f;
  f.cut = spaced(clean.ToPolygons()[0], 0.35);
  f.level.resize(f.cut.size()), f.flat.resize(f.cut.size());
  std::vector<double> low(f.cut.size(), 0);
  parallelFor(size_t(0), f.cut.size(), [&](size_t i) {
    double d = 1e18;
    size_t k = 0;
    for (size_t j = 0; j < n; ++j)
      if (const double e = std::hypot(moved[j].x - f.cut[i].x, moved[j].y - f.cut[i].y); e < d) d = e, k = j;
    f.level[i] = lineAt(car, line, f.cut[i].x) + (climb[k] > 0.02 ? climb[k] : 0);
    // How level the sheet lies there.
    const size_t m = f.cut.size();
    const vec2 t = f.cut[(i + 2) % m] - f.cut[(i + m - 2) % m];
    const double l = std::max(1e-9, std::hypot(t.x, t.y));
    const vec2 to{-t.y / l, t.x / l};
    const double rise = height(f.cut[i] + to * 0.6) - f.level[i];
    f.flat[i] = rise < 0.6 * std::tan(30 / 57.29578);
    if (const double z = height(f.cut[i] + to * 0.1); z > -1e8 && z < f.level[i]) low[i] = f.level[i] - z;
  });
  // (evened out it can lie over the plug itself where that is nearly level: down to it, and evenly there)
  const size_t m = f.cut.size();
  for (int pass = 0; pass < 2; ++pass) {
    std::vector<double> wide(m);
    for (size_t i = 0; i < m; ++i) {
      double most = 0, sum = 0;
      for (size_t d = m - 3; d <= m + 3; ++d) most = std::max(most, low[(i + d) % m]), sum += low[(i + d) % m];
      wide[i] = pass ? sum / 7 : most;
    }
    low = wide;
  }
  for (size_t i = 0; i < m; ++i) f.level[i] -= low[i];
  return f;
}

// The groove round glass that stands forward: along the opening's edge, where the plug is lowest beside it.
std::vector<vec2> grooveOf(const Car& car, const CabinRoll& r, const Ask& q, const Foot& foot) {
  std::vector<vec2> out;
  const Polygons in{foot.cut};
  for (const int k : q.keys) {
    if (!r.seats[k].forward) continue;
    const Win& w = car.wins[k];
    const SimplePolygon& ring = w.opening[0];
    const int n = std::max(6, int(lengthOf(ring) / 10));
    const std::vector<vec2> p = along(ring, n * 4);
    for (size_t i = 0; i < p.size(); i += 4) {
      const vec2 t = p[(i + 1) % p.size()] - p[(i + p.size() - 1) % p.size()];
      const double l = std::max(1e-9, std::hypot(t.x, t.y));
      vec2 best{0, 0};
      double least = kFar, deepest = -kFar;
      for (double d = -(q.sheet + q.room) - 0.3; d < 1.4; d += 0.1) {
        const double x = p[i].x + t.y / l * d, y = p[i].y - t.x / l * d, s = sample(w.grid, w.skin, x, y);
        // Down square to the glass until the plug.
        for (double e = 0.3; e < 5; e += 0.05) {
          const V3 at = w.on(x, y, s + e);
          const float z = r.h[r.g.cell(at[0], at[1])];
          if (!there(z) || z < at[2]) continue;
          if (e > deepest + 0.04) deepest = e, least = d, best = {at[0], at[1]};
          break;
        }
      }
      if (least > 1e8 || edgeDistance(in, best.x, best.y) > 0) continue;
      if (std::none_of(out.begin(), out.end(), [&](const vec2& o) { return std::hypot(o.x - best.x, o.y - best.y) < 4; })) out.push_back(best);
    }
  }
  return out;
}

struct CabinMade {
  std::string why;
  Mesh buck, print, off;
  double size[3] = {0, 0, 0}, height = 0, ratio = 0, thin = 0;
  std::vector<double> room;
  std::vector<V3> roomAt;
  std::pair<double, V3> nearest;  // of the glass itself to the body
  int holes = 0, shut = 0;
  std::vector<V3> shutAt, holeAt;
  size_t crossing = 0;
};

// The formed sheet over a map: a ball of its own thickness rolled over it. cut: only inside that line, down to it.
Mesh sheetOf(const Grid& g, const Heights& h, double sheet, const SimplePolygon& ring, const std::vector<double>* level, double fine) {
  const Around in(g, {ring});
  Heights own = h;
  parallelFor(size_t(0), own.size(), [&](size_t c) {
    if (there(own[c]) && !in.within(g.x(int(c % g.nx)), g.y(int(c / g.nx)))) own[c] = -kFar;
  });
  const Heights over = rollOver(g, own, sheet);
  stopPoint();
  const SimplePolygon rim = level ? offsetRing(ring, sheet * 0.96, 0.4) : ring;
  if (rim.empty()) return {};
  std::vector<SimplePolygon> lines;
  if (level) lines = {ring, offsetRing(ring, -0.015, 0.4)};
  const Around outer(g, {level ? lines[1] : rim}), whole(g, {rim});
  // (between the line and the rim too: down a steep side the outside bends there, round what the plug goes round)
  const std::vector<vec2> pts = detail(g, over, [&](double x, double y) { return outer.within(x, y, 0.05) || (level && whole.within(x, y, 0.05) && !in.within(x, y, -0.05)); }, fine);
  stopPoint();
  const Plan plan = planOf(rim, lines, pts);
  stopPoint();
  const size_t n0 = rim.size(), n1 = n0 + (level ? ring.size() : 0), n2 = n1 + (level ? lines[1].size() : 0);
  std::vector<V3> front(plan.p.size()), back(plan.p.size());
  std::vector<double> flat;
  if (!level) flat.assign(ring.size(), 0);
  const Nearest at{ring, level ? *level : flat};
  parallelFor(size_t(0), plan.p.size(), [&](size_t v) {
    const vec2 q = plan.p[v];
    const uint32_t f = plan.from[v];
    const auto safe = [&](const Heights& m) {
      double s = 0, w = 0;
      const double fx = std::clamp((q.x - g.x0) / g.g, 0.0, g.nx - 1.001), fy = std::clamp((q.y - g.y0) / g.g, 0.0, g.ny - 1.001);
      const int i = int(fx), j = int(fy);
      for (int k = 0; k < 4; ++k) {
        const float t = m[g.at(i + (k & 1), j + (k >> 1))];
        const double e = (k & 1 ? fx - i : 1 - fx + i) * (k >> 1 ? fy - j : 1 - fy + j);
        if (there(t)) s += e * t, w += e;
      }
      return w > 1e-6 ? s / w : -1e9;
    };
    const bool past = level && f >= n2 && !in.within(q.x, q.y);
    double lo = level && (f < n1 || past) ? at.at(q) : safe(h), hi = safe(over);
    if (level && !there(lo)) lo = at.at(q);
    if (level && f < n1 && f >= n0) lo = (*level)[f - n0];
    if (level && f >= n1) lo = std::max(lo, f < n2 ? at.at(q) + 0.002 : lo);
    hi = std::max(hi, lo + (f < n0 || past ? 0.02 : sheet * 0.5));
    front[v] = {q.x, q.y, hi}, back[v] = {q.x, q.y, lo};
  });
  return meshOf(skin(plan, front, back));
}

}  // namespace

Mesh formedOver(const BuckPlan& b, double sheet) {
  Grid c;
  const manifold::Rect box = CrossSection(Polygons{b.cut}).Bounds();
  double least = kFar, most = -kFar;
  for (const double z : b.level) least = std::min(least, z), most = std::max(most, z);
  const double base = least - b.skirt, slope = std::tan(b.draft / 57.29578), out = 0.5 + slope * (most - base) + b.border;
  c.g = 0.2, c.x0 = box.min.x - out - 0.4, c.y0 = box.min.y - out - 0.4;
  c.nx = int((box.max.x + out + 0.4 - c.x0) / c.g) + 2, c.ny = int((box.max.y + out + 0.4 - c.y0) / c.g) + 2;
  Heights h(c.size());
  const Polygons in{b.cut};
  const Nearest at{b.cut, b.level};
  parallelFor(size_t(0), h.size(), [&](size_t k) {
    const vec2 e{c.x(int(k % c.nx)), c.y(int(k / c.nx))};
    const double d = edgeDistance(in, e.x, e.y);
    if (d <= 0) {
      const float z = (*b.top)[b.grid->cell(e.x, e.y)];
      h[k] = there(z) ? std::max(z, float(least)) : (float)at.at(e);
    } else {
      h[k] = (float)(d < 0.5 ? at.at(e) : std::max(base, slope > 0.005 ? at.at(e) - (d - 0.5) / slope : base));
    }
  });
  const SimplePolygon rim = spaced(CrossSection::Square({box.max.x - box.min.x + 2 * out - 4, box.max.y - box.min.y + 2 * out - 4}, true).Offset(2, JoinType::Round, 2, {32}).Translate({(box.min.x + box.max.x) / 2, (box.min.y + box.max.y) / 2}).ToPolygons()[0], 2);
  return sheetOf(c, h, sheet, rim, nullptr, 0.03);
}

namespace {
// How near the glass itself comes to the body: spots all over it, below 0 inside.
std::pair<double, V3> nearestOf(const Car& car, const Mesh& glass) {
  const size_t n = glass.idx.size() / 3;
  std::vector<double> d(n, 9);
  std::vector<V3> at(n);
  parallelFor(size_t(0), n, [&](size_t f) {
    V3 p[3];
    double longest = 0;
    for (int c = 0; c < 3; ++c)
      for (int k = 0; k < 3; ++k) p[c][k] = glass.pos[size_t(glass.idx[f * 3 + c]) * 3 + k];
    for (int c = 0; c < 3; ++c) longest = std::max(longest, std::hypot(p[c][0] - p[(c + 1) % 3][0], p[c][1] - p[(c + 1) % 3][1], p[c][2] - p[(c + 1) % 3][2]));
    const int m = std::clamp(int(std::ceil(longest / 0.15)), 1, 60);
    for (int a = 0; a <= m; ++a)
      for (int b = 0; a + b <= m; ++b) {
        V3 q;
        for (int k = 0; k < 3; ++k) q[k] = p[0][k] + (p[1][k] - p[0][k]) * a / m + (p[2][k] - p[0][k]) * b / m;
        const auto h = car.near3->closestPointToPoint({q[0], q[1], q[2]}, 0.3);
        if (!h) continue;
        double e = h->distance;
        // (inside when the first surface over it is a way out)
        if (const RayCaster::Hit up = car.cast->firstHit(q, {0.0013, 0.0007, 1}); up.face >= 0) {
          const uint32_t* t = &car.mesh.idx[size_t(up.face) * 3];
          const float *u = &car.mesh.pos[size_t(t[0]) * 3], *v = &car.mesh.pos[size_t(t[1]) * 3], *w = &car.mesh.pos[size_t(t[2]) * 3];
          if ((double(v[0]) - u[0]) * (double(w[1]) - u[1]) - (double(v[1]) - u[1]) * (double(w[0]) - u[0]) > 0) e = -e;
        }
        if (e < d[f]) d[f] = e, at[f] = q;
      }
  });
  const size_t i = std::min_element(d.begin(), d.end()) - d.begin();
  return n ? std::pair{d[i], at[i]} : std::pair{9.0, V3{}};
}

CabinMade madeOf(Car& car, const CabinRoll& r, const Foot& foot, const Mesh& glass, const Ask& q, const json& p) {
  CabinMade m;
  BuckPlan b;
  b.grid = &r.g, b.top = &r.h, b.cut = foot.cut, b.level = foot.level, b.groove = grooveOf(car, r, q, foot);
  b.skirt = std::max(1.0, sizeOf(p, "skirt", 6)), b.draft = std::clamp(sizeOf(p, "draft", 5), 0.0, 30.0), b.plate = std::max(1.0, sizeOf(p, "plate", 3)), b.border = std::max(1.0, sizeOf(p, "border", 4));
  b.airTop = sizeOf(p, "air", "top", 1), b.airBelow = sizeOf(p, "air", "below", 2.5), b.airGroove = sizeOf(p, "air", "groove", 0.8), b.label = "FRONT";
  Buck buck;
  Manifold whole;
  parallelFor(0, 2, [&](int job) {
    if (job == 0) {
      buck = buckOf(b);
      if (buck.plug.IsEmpty() || buck.plug.Status() != Manifold::Error::NoError) return;
      std::vector<vec2> bores;
      for (const vec2& g : b.groove)
        if (std::none_of(buck.shutAt.begin(), buck.shutAt.end(), [&](const vec2& s) { return s.x == g.x && s.y == g.y; })) bores.push_back(g);
      stopPoint();
      // (its own sides too, so it is never glued in the wrong way round)
      const SimplePolygon ledge = offsetRing(b.cut, kStep, 0.35);
      std::vector<Manifold> cuts{buck.cuts};
      for (const auto& [side, to] : {std::pair<const char*, vec2>{"L", {0, -1}}, {"R", {0, 1}}}) cuts.push_back(nameIn(b, buck.foot[0], ledge, side, to));
      whole = (buck.plug + plateOf({buck.foot}, b.border, b.plate, b.airTop, b.airBelow, bores).Translate({0, 0, buck.base})) - Manifold::BatchBoolean(cuts, OpType::Add);
      stopPoint();
      m.buck = meshOf(whole, &m.crossing);
    } else {
      m.off = formedOver(b, q.sheet);
    }
  });
  if (m.buck.idx.empty()) return m.why = "no-room", m;
  m.holes = buck.holes, m.shut = buck.shut;
  for (const vec2& g : b.groove)
    if (std::none_of(buck.shutAt.begin(), buck.shutAt.end(), [&](const vec2& s) { return s.x == g.x && s.y == g.y; })) m.holeAt.push_back({g.x, g.y, double(r.h[r.g.cell(g.x, g.y)])});
  for (const vec2& s : buck.shutAt) m.shutAt.push_back({s.x, s.y, double(r.h[r.g.cell(s.x, s.y)])});
  const Bounds bb = boundsOf(m.buck.pos);
  for (int k = 0; k < 3; ++k) m.size[k] = bb.size[k];
  m.print = m.buck;
  for (size_t v = 0; v < m.print.pos.size(); ++v) m.print.pos[v] -= (float)(v % 3 == 2 ? bb.min[2] : (bb.min[v % 3] + bb.max[v % 3]) / 2);
  // The room the sheet has: from the buck to the body, less the sheet. (Not where the glass stands in its opening.)
  const Polygons in{foot.cut};
  std::vector<uint32_t> who;
  double peak = -kFar, surface = 0;
  double least = kFar;
  for (const double z : foot.level) least = std::min(least, z);
  Mask openAt(r.g.size(), 0);
  for (size_t c = 0; c < openAt.size(); ++c) openAt[c] = r.by[c] > 0;
  const Heights toGlass = distanceTo(r.g, openAt);
  for (size_t v = 0; v * 3 < m.buck.pos.size(); ++v) {
    const double x = m.buck.pos[v * 3], y = m.buck.pos[v * 3 + 1], z = m.buck.pos[v * 3 + 2];
    peak = std::max(peak, z);
    if (z < least + 0.05 || edgeDistance(in, x, y) > -0.03) continue;
    const float h = r.h[r.g.cell(x, y)];
    if (!there(h) || z < h - 0.6) continue;  // (inside an air hole)
    if (toGlass[r.g.cell(x, y)] < 0.05 && std::fabs(z - h) < 0.6) {
      bool rim = false;  // (in an opening only its rim is wall)
      for (const int k : q.keys) {
        const vec2 f = car.wins[k].s.fr.flat({x, y, z});
        rim = rim || std::fabs(sample(car.wins[k].grid, car.wins[k].side, f.x, f.y)) < 1.2;
      }
      if (!rim) continue;
    }
    who.push_back(uint32_t(v));
  }
  const size_t skip = std::max<size_t>(1, who.size() / 60000);
  std::vector<double> d(who.size() / skip, 9);
  parallelFor(size_t(0), d.size(), [&](size_t i) {
    const float* v = &m.buck.pos[size_t(who[i * skip]) * 3];
    if (const auto hit = car.near3->closestPointToPoint({v[0], v[1], v[2]}, 5)) d[i] = hit->distance - q.sheet;
  });
  for (size_t i = 0; i < d.size(); ++i)
    if (d[i] < 8.9) {
      const float* v = &m.buck.pos[size_t(who[i * skip]) * 3];
      m.room.push_back(d[i]), m.roomAt.push_back({v[0], v[1], v[2]});
    }
  const manifold::Rect fb = CrossSection(in).Bounds();
  m.height = peak - least, m.ratio = m.height / std::max(1.0, std::min(fb.max.x - fb.min.x, fb.max.y - fb.min.y));
  for (size_t f = 0; f < glass.idx.size(); f += 3) {
    const float *a = &glass.pos[size_t(glass.idx[f]) * 3], *b2 = &glass.pos[size_t(glass.idx[f + 1]) * 3], *c = &glass.pos[size_t(glass.idx[f + 2]) * 3];
    const V3 e{b2[0] - a[0], b2[1] - a[1], b2[2] - a[2]}, g{c[0] - a[0], c[1] - a[1], c[2] - a[2]};
    surface += std::sqrt(std::pow(e[1] * g[2] - e[2] * g[1], 2) + std::pow(e[2] * g[0] - e[0] * g[2], 2) + std::pow(e[0] * g[1] - e[1] * g[0], 2)) / 4;
  }
  // By area, the sheet over the plug against the sheet it started as; its steep sides get about three quarters of
  // that. A guess: nothing was formed to measure it.
  m.nearest = nearestOf(car, glass);
  m.thin = 0.75 * q.sheet * CrossSection(in).Area() / std::max(1.0, surface);
  return m;
}
}  // namespace
}  // namespace glass

using namespace glass;

QueryOut glassCabin(const Mesh&, const nlohmann::json& params) {
  const Stoppable yes;
  const std::shared_ptr<Car> car = carOf(params);
  if (!car) return gone();
  Said said;
  QueryOut out;
  json& v = out.value;
  v["meshes"] = json::array();
  const auto no = [&](const std::string& code) {
    v["made"] = false, v["why"] = {{"code", code}};
    car->pieces.erase("cabin");
    said.close(v);
    return out;
  };
  const Asked a = askOf(*car, params);
  const Ask& q = a.q;
  if (q.keys.empty()) return no("no-windows");
  if (std::all_of(q.keys.begin(), q.keys.end(), [&](int k) { return car->wins[k].solid > 0.5; })) return no("solid");
  const auto roll = rollOf(*car, said, q);
  said.lap("roll");
  if (!roll->why.empty()) return no(roll->why);
  const std::string same = keyOf({q.sheet, q.room, q.forward, q.share, q.line[0], q.line[1], q.from, q.to, q.cell, q.glue, q.warn, a.used[0], a.used[1]}) + json(q.keys).dump();
  const auto foot = stage<Foot>(*car, said, "foot", same, "foot", [&] { return footOf(*car, *roll, q, a.used); });
  said.lap("foot");
  if (!foot->why.empty()) return no(foot->why);
  const std::string whole = same + keyOf({sizeOf(params, "skirt", 6), sizeOf(params, "draft", 5), sizeOf(params, "plate", 3), sizeOf(params, "border", 4), sizeOf(params, "air", "top", 1), sizeOf(params, "air", "below", 2.5), sizeOf(params, "air", "groove", 0.8)});
  const auto glass = stage<Mesh>(*car, said, "glass", same, "", [&] { return sheetOf(roll->g, roll->h, q.sheet, foot->cut, &foot->level, 0.01); });
  said.lap("glass");
  const auto m = stage<CabinMade>(*car, said, "join", whole, "join", [&] { return madeOf(*car, *roll, *foot, *glass, q, params); });
  said.lap("join");
  if (!m->why.empty()) return no(m->why);

  // ------------------------------------------------------- what came out
  std::vector<double> all = m->room;
  const double least = std::min(shareOf(all, 0), m->nearest.first);
  v["made"] = true, v["why"] = nullptr, v["size"] = {m->size[0], m->size[1], m->size[2]}, v["height"] = m->height, v["cell"] = roll->g.g, v["ratio"] = m->ratio, v["thin"] = m->thin, v["crossing"] = m->crossing;
  v["room"] = {{"least", least}, {"median", shareOf(all, 0.5)}, {"p99", shareOf(all, 0.99)}};
  v["air"] = {{"groove", m->holes}, {"shut", m->shut}};
  // (a hundredth or two is only the flat pieces both are made of)
  if (least < -0.03) {
    const size_t i = std::min_element(m->room.begin(), m->room.end()) - m->room.begin();
    said.warnings.push_back({{"code", "room-tight"}, {"least", least}, {"at", at3(m->nearest.first <= least ? m->nearest.second : m->roomAt[i])}});
  }
  std::vector<json> windows(q.keys.size());
  parallelFor(size_t(0), q.keys.size(), [&](size_t n) {
    const Win& w = car->wins[q.keys[n]];
    const CabinRoll::Seat& s = roll->seats[q.keys[n]];
    std::vector<double> near2;
    for (size_t i = 0; i < m->room.size(); ++i) {
      const V3& p = m->roomAt[i];
      const vec2 f = w.s.fr.flat(p);
      if (f.x < w.grid.x0 || f.y < w.grid.y0 || f.x > w.grid.x(w.grid.nx - 1) || f.y > w.grid.y(w.grid.ny - 1) || std::fabs(w.s.fr.depth(p) - sample(w.grid, w.skin, f.x, f.y)) > 5) continue;
      if (const double e = sample(w.grid, w.side, f.x, f.y); e > 0 && e < q.glue) near2.push_back(m->room[i]);
    }
    std::vector<const Win*> others;
    for (const Win& o : car->wins)
      if (&o != &w) others.push_back(&o);
    const Polygons cut{foot->cut};
    const Glue glue = glueOf(w, q.glue, [&](size_t c, double x, double y) {
      if (!there(w.wall[c])) return 1;
      const V3 p = w.on(x, y, w.back[c]);
      if (p[2] < lineAt(*car, a.used, p[0]) || edgeDistance(cut, p[0], p[1]) > q.sheet + q.room + 0.1) return 4;
      for (const Win* o : others) {
        const vec2 f = o->s.fr.flat(p);
        if (f.x > o->grid.x0 && f.y > o->grid.y0 && f.x < o->grid.x(o->grid.nx - 1) && f.y < o->grid.y(o->grid.ny - 1) && std::fabs(o->s.fr.depth(p) - sample(o->grid, o->back, f.x, f.y)) < 2 && sample(o->grid, o->side, f.x, f.y) < 0) return 3;
      }
      return 0;
    });
    windows[n] = {{"key", w.key}, {"forward", s.forward}, {"follows", s.follows}, {"followsOwn", s.own}, {"depth", depthOf(w, *glass)}, {"room", {{"least", shareOf(near2, 0)}, {"median", shareOf(near2, 0.5)}, {"p99", shareOf(near2, 0.99)}}}, {"glue", glue.told(q.warn, false)}, {"dent", s.dent}};
  });
  for (size_t n = 0; n < windows.size(); ++n) {
    const Win& w = car->wins[q.keys[n]];
    if (!windows[n]["dent"].is_null()) said.warnings.push_back({{"code", "dent"}, {"keys", {w.key}}, {"deep", windows[n]["dent"]["deep"]}, {"area", windows[n]["dent"]["area"]}, {"at", windows[n]["dent"]["at"]}});
    else if (w.clear < 0.9 && w.open > 0.3) said.warnings.push_back({{"code", "behind"}, {"keys", {w.key}}});
    double left = kFar, ends = kFar;
    for (const V3& e : w.line) left = std::min(left, e[2] - lineAt(*car, a.used, e[0])), ends = std::min({ends, e[0] - q.from, q.to - e[0]});
    if (std::min(left, ends) < q.warn + 0.2 && q.glue > q.warn + 0.2) said.warnings.push_back({{"code", "cut-near"}, {"keys", {w.key}}, {"left", std::min(left, ends)}});
  }
  v["windows"] = windows;
  if (a.moved || a.low) said.warnings.push_back({{"code", "cut-moved"}, {"why", a.moved ? "window" : "body"}, {"asked", {a.asked[0], a.asked[1]}}, {"used", {a.used[0], a.used[1]}}});
  // The green line, on the body's outside round the cut.
  std::vector<V3> line;
  json level = json::array();
  double flat = 0;
  {
    const SimplePolygon& c = foot->cut;
    const size_t n = c.size();
    std::vector<V3> run;
    line.resize(n);
    std::vector<vec2> away(n);
    std::vector<double> reach(n, 0);
    parallelFor(size_t(0), n, [&](size_t i) {
      const vec2 t = c[(i + 8) % n] - c[(i + n - 8 % n) % n];
      const double l = std::max(1e-9, std::hypot(t.x, t.y));
      const V3 to{t.y / l, -t.x / l, 0};
      const V3 o{c[i].x, c[i].y, foot->level[i]};
      // Through the wall beside it; without one near, at the cut itself.
      double at = 0;
      for (int k = 0; k < 4; ++k) {
        const RayCaster::Hit h = car->cast->firstHit({o[0] + to[0] * at, o[1] + to[1] * at, o[2]}, to);
        if (h.face < 0 || at + h.t > 6) break;
        at += h.t + 1e-3;
      }
      away[i] = {to[0], to[1]}, reach[i] = at;
    });
    // (evened out: beside a post or a wheel arch one spot finds the wall and the next one does not)
    for (size_t i = 0; i < n; ++i) {
      std::vector<double> near2;
      for (size_t d = 0; d < 17; ++d) near2.push_back(reach[(i + n + d - 8) % n]);
      const double at = shareOf(near2, 0.5);
      line[i] = {c[i].x + away[i].x * at, c[i].y + away[i].y * at, foot->level[i]};
    }
    size_t start = 0;
    while (start < n && foot->flat[start]) ++start;
    for (size_t k = 0; k <= n; ++k) {
      const size_t i = (start + k) % n;
      if (k < n && foot->flat[i]) run.push_back({c[i].x, c[i].y, foot->level[i]});
      else {
        if (run.size() > 5) level.push_back(lineOf(run)), flat += run.size() * 0.35;
        run.clear();
      }
    }
  }
  v["cut"] = {{"front", a.used[0]}, {"rear", a.used[1]}, {"from", q.from}, {"to", q.to}, {"own", {{"front", a.own[0]}, {"rear", a.own[1]}, {"from", a.own[2]}, {"to", a.own[3]}}}, {"line", lineOf(line)}, {"levelAt", level}};
  if (!level.empty()) {
    // (the longest first)
    std::vector<json> runs(level.begin(), level.end());
    std::stable_sort(runs.begin(), runs.end(), [](const json& a, const json& b) { return a.size() > b.size(); });
    json spots = json::array();
    for (const json& r : runs) spots.push_back(r[r.size() / 2]);
    said.warnings.push_back({{"code", "cut-level"}, {"length", flat}, {"at", spots[0]}, {"spots", spots}});
  }
  if (m->thin < 0.2) said.warnings.push_back({{"code", "thin-sheet"}, {"thin", m->thin}});
  if (m->ratio > 2) said.warnings.push_back({{"code", "steep"}, {"ratio", m->ratio}});
  if (params.contains("former") && params["former"].is_array() && params["former"].size() == 2) {
    const double w = params["former"][0].get<double>(), l = params["former"][1].get<double>(), x = m->size[0], y = m->size[1];
    // (it may lie either way round)
    if (w > 0 && l > 0 && !((x <= w && y <= l) || (x <= l && y <= w))) said.warnings.push_back({{"code", "former"}, {"need", {x, y}}, {"has", {w, l}}});
  }
  // (a hole nearby does as well)
  json bare = json::array();
  for (const V3& s : m->shutAt)
    if (std::none_of(m->holeAt.begin(), m->holeAt.end(), [&](const V3& h) { return std::hypot(h[0] - s[0], h[1] - s[1]) < 14; })) bare.push_back(at3(s));
  if (!bare.empty()) said.warnings.push_back({{"code", "no-air"}, {"at", bare[0]}, {"count", bare.size()}, {"made", m->holes}});
  {
    auto piece = std::make_shared<Piece>();
    piece->name = "cabin", piece->glass = *glass, piece->print = m->print, piece->label = "FRONT", piece->windows = q.keys, piece->height = m->height;
    const Nearest at{foot->cut, foot->level};
    for (const vec2& p : offsetRing(foot->cut, q.sheet * 0.96, 0.4)) piece->edge.push_back({p.x, p.y, at.at(p)});
    car->pieces["cabin"] = piece;
  }
  put(out, "cabin", "buck", m->buck), put(out, "cabin", "off", m->off), put(out, "cabin", "glass", *glass), put(out, "cabin", "print", m->print);
  said.lap("told");
  said.close(v);
  return out;
}

QueryOut glassFacts(const Mesh&, const nlohmann::json& params) {
  const Stoppable yes;
  const std::shared_ptr<Car> car = carOf(params);
  if (!car) return gone();
  Said said;
  QueryOut out;
  json windows = json::array();
  json p = params;
  p.erase("keys");
  json keys = json::array();
  for (const Win& w : car->wins)
    if (w.inside()) keys.push_back(w.key);
  p["keys"] = keys;
  const Asked a = askOf(*car, p);
  const double sheet = a.q.sheet, limit = sizeOf(params, "flatLimit", 0.25), thick = sizeOf(params, "thick", 0.8), least = sizeOf(params, "least", 0.4);
  std::shared_ptr<const CabinRoll> roll;
  std::vector<std::shared_ptr<const FlatFit>> flat(car->wins.size());
  parallelFor(0, int(car->wins.size()) + 1, [&](int k) {
    if (k == int(car->wins.size())) {
      if (!a.q.keys.empty()) roll = rollOf(*car, said, a.q);
    } else if (car->wins[k].inside() && !car->wins[k].shut()) {
      flat[k] = flatFit(*car, said, k, sheet, std::max(kRoom, sizeOf(params, "gap", "flat", 0.15)), sizeOf(params, "glue", "one", 1.5), sizeOf(params, "apart", 0.3));
    }
  });
  const std::string no = roll ? roll->why : "kind";
  for (size_t k = 0; k < car->wins.size(); ++k) {
    stopPoint();
    const Win& w = car->wins[k];
    json can, why = json::object(), f{{"off", 0}, {"limit", limit}, {"type", "plane"}}, depth{{"cabin", nullptr}, {"buck", nullptr}, {"flat", nullptr}, {"print", nullptr}};
    const bool solid = w.solid > 0.5, in = w.inside();
    const char* shut = w.shut();
    const double seat = w.kind == "top" ? -w.thick : w.kind == "setin" ? w.setback : 0;
    can["cabin"] = in && !solid && no.empty(), can["buck"] = !shut, can["print"] = !shut && thick >= least - 1e-9;
    if (!can["cabin"].get<bool>()) why["cabin"] = !in ? "kind" : solid ? "solid" : no;
    if (shut) why["buck"] = shut, why["print"] = shut;
    else if (thick < least - 1e-9) why["print"] = "thin";
    if (flat[k]) {
      f = {{"off", flat[k]->off}, {"limit", limit}, {"type", flat[k]->type}, {"level", flat[k]->level}};
      can["flat"] = flat[k]->ok && (flat[k]->level || flat[k]->off <= limit);
      if (!can["flat"].get<bool>()) why["flat"] = "curved";
      std::vector<double> d;
      for (size_t c = 0; c < w.grid.size(); c += 7)
        if (w.side[c] < -0.3) d.push_back((flat[k]->depth(w.grid.x(int(c % w.grid.nx)), w.grid.y(int(c / w.grid.nx))) - w.skin[c]) / w.lean[c]);
      if (!d.empty()) depth["flat"] = shareOf(d, 0.5);
    } else {
      can["flat"] = false, why["flat"] = !in ? "kind" : shut ? shut : "solid";
    }
    json follows = 0, forward = false;
    if (roll && no.empty() && in) follows = roll->seats[k].follows, forward = roll->seats[k].forward, depth["cabin"] = roll->seats[k].depth;
    if (!shut) depth["buck"] = in ? a.q.forward + a.q.room : seat, depth["print"] = in ? sizeOf(params, "gap", "print", 0.2) : seat;
    windows.push_back({{"key", w.key}, {"follows", follows}, {"followsOwn", roll && in && no.empty() ? json(roll->seats[k].own) : json(0)}, {"forward", forward}, {"flat", f}, {"depth", depth}, {"can", can}, {"why", why}});
  }
  out.value = {{"windows", windows}};
  said.close(out.value);
  return out;
}

}  // namespace anvil
