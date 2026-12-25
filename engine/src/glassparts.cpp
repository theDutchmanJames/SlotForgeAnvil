// The glazing buck (Anvil 2.0): one plug for the whole cabin, to form clear
// sheet over; the insert is glued in from inside.
//
// It is one map. From the trim line, look straight up to the first inside
// surface; where a window lets you out, stop at the glass's own surface. Then
// roll a ball as big as the sheet plus its gap under all that. What remains
// cannot hang over anything, so the sheet comes off, and keeps its distance to
// the wall on steep sides as well as on the roof.
//
// Each window's glass stands forward in its opening when at least 90% of it can
// get there from below; otherwise the whole window stays behind the wall, so no
// glass gets a slope. A small step at the trim line shows where to cut; below it
// come a leaning skirt and a flat plate with air channels.
#include <algorithm>
#include <chrono>
#include <cmath>
#include <cstdint>
#include <functional>
#include <random>
#include <string>
#include <vector>

#include <manifold/cross_section.h>
#include <manifold/manifold.h>
#include <tbb/parallel_for.h>

#include "bvh.h"
#include "glass.h"
#include "intersect.h"
#include "masterheal.h"
#include "mesh.h"
#include "queries.h"
#include "rays.h"
#include "steps.h"
#undef near
#undef far

namespace anvil {

using glass::V3;
using manifold::CrossSection;
using manifold::JoinType;
using manifold::Manifold;
using manifold::MeshGL64;
using manifold::OpType;
using manifold::Polygons;
using manifold::SimplePolygon;
using manifold::vec2;
using manifold::vec3;

namespace {
constexpr double kFar = 1e9;

struct Pane {
  std::string name;
  glass::Surface s;
  Polygons outline;
  double wall = 1;
  double lo[3], hi[3];  // the outline's box, in the car's axes
  std::vector<V3> rim;    // its outline on the car
  double pad = 2;         // how far round that box its glass can lie, deep in the wall
  bool forward = true;
  double follows = 0;  // the share of its glass that can stand forward
  double clear = 1;    // the share with nothing in the car (a mirror, a sun visor) right behind it
  double midX = 0;     // the middle of its outline, along the car
  nlohmann::json dent; // where something small of the body pushes its glass in: deep, area, at
};

// The glass's depth (and how square the wall is behind it) on a fine table: asked for every cell of the map.
struct Table {
  double x0, y0, g = 0.25;
  int nx, ny;
  std::vector<float> d, square;
  explicit Table(const Pane& w) {
    double a[2] = {kFar, kFar}, b[2] = {-kFar, -kFar};
    for (const SimplePolygon& r : w.outline)
      for (const vec2& q : r) a[0] = std::min(a[0], q.x), a[1] = std::min(a[1], q.y), b[0] = std::max(b[0], q.x), b[1] = std::max(b[1], q.y);
    x0 = a[0] - 6, y0 = a[1] - 6;
    g = std::max(0.25, std::sqrt((b[0] - a[0] + 12) * (b[1] - a[1] + 12) / 2e5));  // (a car not scaled down yet still ends)
    nx = int((b[0] + 6 - x0) / g) + 2, ny = int((b[1] + 6 - y0) / g) + 2;
    d.resize(size_t(nx) * ny), square.resize(d.size());
    tbb::parallel_for(0, ny, [&](int j) {
      for (int i = 0; i < nx; ++i) {
        // (past the outline the surface runs on from its edge region; it is only asked for inside)
        const double x = x0 + i * g, y = y0 + j * g;
        d[size_t(j) * nx + i] = (float)w.s.depth(x, y);
        square[size_t(j) * nx + i] = (float)w.s.inward(x, y)[2];
      }
    });
  }
  double at(const std::vector<float>& v, double x, double y) const {
    const double fx = std::clamp((x - x0) / g, 0.0, nx - 1.001), fy = std::clamp((y - y0) / g, 0.0, ny - 1.001);
    const int i = int(fx), j = int(fy);
    const double a = fx - i, b = fy - j;
    const float* q = &v[size_t(j) * nx + i];
    return (q[0] * (1 - a) + q[1] * a) * (1 - b) + (q[nx] * (1 - a) + q[nx + 1] * a) * b;
  }
};

// Where the upright line at (x, y) passes the glass `deep` under its outer face, inside the outline; kFar: nowhere.
double crossing(const Pane& w, const Table& tab, double x, double y, double deep) {
  const glass::Frame& fr = w.s.fr;
  if (x < w.lo[0] - w.pad || x > w.hi[0] + w.pad || y < w.lo[1] - w.pad || y > w.hi[1] + w.pad || fr.w[2] > -0.05) return kFar;
  // From below, step by step, to where the line comes out through it; then halved to the point.
  const auto within = [&](double z) {
    const V3 p{x, y, z};
    const vec2 q = fr.flat(p);
    return fr.depth(p) - tab.at(tab.d, q.x, q.y) - deep / tab.at(tab.square, q.x, q.y);
  };
  const double z0 = w.lo[2] - w.pad, z1 = w.hi[2] + w.pad;
  const int steps = 16;
  double a = z0, fa = within(a);
  for (int k = 1; k <= steps; ++k) {
    const double b = z0 + (z1 - z0) * k / steps, fb = within(b);
    if (fa > 0 && fb <= 0) {
      double lo = a, hi = b;
      for (int it = 0; it < 14; ++it) {
        const double m = (lo + hi) / 2;
        (within(m) > 0 ? lo : hi) = m;
      }
      const vec2 q = fr.flat({x, y, lo});
      if (glass::edgeDistance(w.outline, q.x, q.y) < 0) return lo;
    }
    a = b, fa = fb;
  }
  return kFar;
}

// The outlines without their holes.
CrossSection filled(const CrossSection& c) {
  Polygons outer;
  for (const SimplePolygon& r : c.ToPolygons()) {
    double a = 0;
    for (size_t i = 0; i < r.size(); ++i) a += r[i].x * r[(i + 1) % r.size()].y - r[(i + 1) % r.size()].x * r[i].y;
    if (a > 0) outer.push_back(r);
  }
  return CrossSection(outer);
}

// The body's openings that no window was drawn for, said in words: the buck knows no glass there.
// Seen from inside, looking straight up from the trim line and from lower down (a flat rear
// window can lie in a deck below that line): sky with body all round it.
std::vector<std::string> undrawn(const RayCaster& cast, const std::vector<Pane>& panes, const nlohmann::json& params, const std::function<double(double)>& trim, const double lo[3], const double hi[3]) {
  if (panes.empty()) return {};
  const double wide = hi[1] - lo[1], g = std::max(0.3, wide / 120);
  const int nx = int((hi[0] - lo[0]) / g) + 5, ny = int(wide / g) + 5;
  const double x0 = lo[0] - 2 * g, y0 = lo[1] - 2 * g;
  std::vector<uint8_t> known(size_t(nx) * ny, 0), found(known.size(), 0);
  // The windows, seen from above, and those whose glass is made another way.
  std::vector<Polygons> drawn;
  for (const Pane& p : panes) {
    SimplePolygon r;
    for (const V3& q : p.rim) r.push_back({q[0], q[1]});
    drawn.push_back(glass::ccw(r));
  }
  if (params.contains("elsewhere"))
    for (const auto& w : params["elsewhere"]) {
      SimplePolygon r;
      for (const auto& q : w) r.push_back({q[0].get<double>(), q[1].get<double>()});
      if (r.size() > 2) drawn.push_back(glass::ccw(r));
    }
  tbb::parallel_for(size_t(0), known.size(), [&](size_t c) {
    const double x = x0 + (c % nx) * g, y = y0 + (c / nx) * g;
    for (const Polygons& r : drawn)
      if (glass::edgeDistance(r, x, y) < 2 * g) known[c] = 1;
  });
  const auto around = [&](size_t c, const std::function<void(size_t)>& go) {
    const int i = int(c % nx), j = int(c / nx);
    if (i > 0) go(c - 1);
    if (j > 0) go(c - nx);
    if (i + 1 < nx) go(c + 1);
    if (j + 1 < ny) go(c + nx);
  };
  std::vector<uint8_t> above;  // the same from the height before
  for (double down = 0; down < wide; down += wide / 15) {
    if (std::min(trim(lo[0]), trim(hi[0])) - down < lo[2] + 1 && down > 0) break;
    std::vector<uint8_t> sky(known.size(), 0);
    tbb::parallel_for(size_t(0), sky.size(), [&](size_t c) {
      const double x = x0 + (c % nx) * g;
      sky[c] = !known[c] && cast.firstHit({x, y0 + (c / nx) * g, trim(x) - down}, {0, 0, 1}).face < 0;
    });
    // (what joins up with the open air round the car is no opening)
    std::vector<size_t> todo;
    const auto take = [&](size_t c) {
      if (sky[c]) sky[c] = 0, todo.push_back(c);
    };
    for (int i = 0; i < nx; ++i) take(i), take(size_t(ny - 1) * nx + i);
    for (int j = 0; j < ny; ++j) take(size_t(j) * nx), take(size_t(j) * nx + nx - 1);
    while (!todo.empty()) {
      const size_t c = todo.back();
      todo.pop_back();
      around(c, take);
    }
    // (at two heights: a dished boot lid is sky from just above it, but not from under it)
    if (!above.empty())
      for (size_t c = 0; c < sky.size(); ++c) found[c] |= sky[c] && above[c];
    above.swap(sky);
  }
  std::vector<std::string> said;
  double front = kFar, back = -kFar;
  for (const Pane& p : panes) front = std::min(front, p.midX), back = std::max(back, p.midX);
  std::vector<uint8_t> seen(found.size(), 0);
  for (size_t s = 0; s < found.size(); ++s) {
    if (!found[s] || seen[s]) continue;
    std::vector<size_t> all{s};
    seen[s] = 1;
    for (size_t k = 0; k < all.size(); ++k) around(all[k], [&](size_t c) {
        if (found[c] && !seen[c]) seen[c] = 1, all.push_back(c);
      });
    // (only what is wide enough to be a window: no slits)
    size_t core = 0;
    double x = 0, y = 0;
    for (const size_t c : all) {
      const int i = int(c % nx), j = int(c / nx);
      x += x0 + i * g, y += y0 + j * g;
      if (i < 2 || j < 2 || i > nx - 3 || j > ny - 3) continue;
      core += found[c - 2] && found[c + 2] && found[c - size_t(2) * nx] && found[c + size_t(2) * nx];
    }
    x /= all.size(), y /= all.size();
    if (core * g * g < wide * wide / 300) continue;
    const double side = y - (lo[1] + hi[1]) / 2;
    const std::string where = std::fabs(side) > wide / 4 ? (side < 0 ? "in the left side" : "in the right side") : x > back ? "behind the last window" : x < front ? "in front of the first window" : "in the top";
    const std::string text = "There is an opening " + where + " that is not in your windows. If it is a window, add it under Windows: this buck has no glass for it";
    if (std::find(said.begin(), said.end(), text) == said.end()) said.push_back(text);
  }
  return said;
}

Manifold solidOfMesh(const Mesh& mesh) {
  MeshGL64 gl;
  gl.numProp = 3;
  gl.vertProperties.assign(mesh.pos.begin(), mesh.pos.end());
  gl.triVerts.assign(mesh.idx.begin(), mesh.idx.end());
  gl = gl.Merge();
  Manifold m(gl);
  return m.Status() == Manifold::Error::NoError && m.Volume() > 0 ? m : Manifold();
}
}  // namespace

QueryOut cabinBuck(const Mesh& mesh, const nlohmann::json& params) {
  const auto num = [&](const char* k, double d) { return params.contains(k) && params[k].is_number() ? params[k].get<double>() : d; };
  const double sheet = num("sheet", 0.5), gap = num("allowance", 0.1), glue = num("margin", 3), skirt = num("skirt", 6), plate = std::max(1.0, num("plinth", 3)), draft = num("draft", 5), border = num("border", 6);
  const double R = sheet + gap, step = 0.5;
  if (!(sheet > 0 && gap >= 0 && glue >= 0)) throw StepError("Check the sheet, the gap and the glue edge: they cannot be below zero.");
  nlohmann::json times = nlohmann::json::object();
  auto since = std::chrono::steady_clock::now();
  const auto lap = [&](const char* what) {
    const auto now = std::chrono::steady_clock::now();
    times[what] = std::round(std::chrono::duration<double>(now - since).count() * 100) / 100;
    since = now;
  };
  const RayCaster cast(mesh.pos, mesh.idx);
  nlohmann::json warnings = nlohmann::json::array();

  std::vector<Pane> panes;
  if (params.contains("outlines"))
    for (const auto& w : params["outlines"]) {
      Pane p;
      p.name = w.value("name", std::string("Window"));
      std::vector<V3> pts;
      for (const auto& q : w["points"]) pts.push_back({q[0].get<double>(), q[1].get<double>(), q[2].get<double>()});
      if (pts.size() < 3) continue;
      const glass::Frame fr = glass::frameOf(pts, {w["normal"][0].get<double>(), w["normal"][1].get<double>(), w["normal"][2].get<double>()});
      SimplePolygon ring;
      for (const V3& q : pts) ring.push_back(fr.flat(q));
      p.outline = glass::oneRing(CrossSection(glass::ccw(ring))).ToPolygons();
      if (p.outline.empty()) continue;
      p.s = glass::fitGlass(mesh, cast, fr, pts, p.outline);
      if (w.contains("curve") && w["curve"].is_array()) {
        std::vector<V3> glassWas;
        for (const auto& q : w["curve"]) glassWas.push_back({q[0].get<double>(), q[1].get<double>(), q[2].get<double>()});
        p.s.follow(glassWas);
      }
      for (int k = 0; k < 3; ++k) p.lo[k] = kFar, p.hi[k] = -kFar;
      for (const V3& q : pts)
        for (int k = 0; k < 3; ++k) p.lo[k] = std::min(p.lo[k], q[k]), p.hi[k] = std::max(p.hi[k], q[k]);
      p.midX = (p.lo[0] + p.hi[0]) / 2;
      p.rim = pts;
      panes.push_back(std::move(p));
    }
  double lo[3] = {kFar, kFar, kFar}, hi[3] = {-kFar, -kFar, -kFar};
  for (size_t v = 0; v < mesh.pos.size(); ++v) lo[v % 3] = std::min(lo[v % 3], (double)mesh.pos[v]), hi[v % 3] = std::max(hi[v % 3], (double)mesh.pos[v]);
  // An opening has no wall of its own: the other windows' wall, else the usual one.
  {
    std::vector<double> walls;
    for (const Pane& p : panes)
      if (p.s.source != glass::Surface::Rim && !p.s.solid && p.s.wall > 0) walls.push_back(p.s.wall);
    std::sort(walls.begin(), walls.end());
    const double usual = walls.empty() ? num("wall", 1) : walls[walls.size() / 2];
    for (Pane& p : panes) p.wall = p.s.source != glass::Surface::Rim && p.s.wall > 0 && !p.s.solid ? p.s.wall : usual, p.pad = 2 + 1.5 * p.wall;
  }

  lap("glass");

  // The trim line: a glue edge below the lowest window, front and rear apart.
  double xa = lo[0], za = 0, xb = hi[0], zb = 0;
  if (params.contains("trim") && params["trim"].is_object()) {
    za = params["trim"].value("front", 0.0), zb = params["trim"].value("rear", 0.0);
  } else {
    if (panes.empty()) throw StepError("No window to make a buck for: find the windows first.");
    // Under every edge point, and as high as it goes: the buck stands on a flat plate, so what
    // counts most is the line's low end. It may slope a little when that costs no height; with
    // windows at one end only it lies level.
    double x0 = kFar, x1 = -kFar;
    bool front = false, back = false;
    for (const Pane& p : panes) x0 = std::min(x0, p.lo[0]), x1 = std::max(x1, p.hi[0]), (p.midX < (lo[0] + hi[0]) / 2 ? front : back) = true;
    const double mid = (x0 + x1) / 2;
    const auto under = [&](double slope) {
      double z = kFar;
      for (const Pane& p : panes)
        for (const V3& q : p.rim) z = std::min(z, q[2] - slope * (q[0] - mid));
      return z;  // its height in the middle of the windows
    };
    double slope = 0;
    if (front && back) {
      double a = -0.15, b = 0.15;
      for (int k = 0; k < 40; ++k) {
        const double c = a + (b - a) / 3, d = b - (b - a) / 3;
        const auto worth = [&](double s) { return under(s) - 0.75 * std::fabs(s) * (x1 - x0) / 2; };
        const bool up = worth(c) < worth(d);
        (up ? a : b) = up ? c : d;
      }
      slope = (a + b) / 2;
    }
    const double at = under(slope) - glue;
    za = at + slope * (xa - mid), zb = at + slope * (xb - mid);
  }
  const auto trim = [&](double x) { return za + (zb - za) * (x - xa) / (xb - xa); };
  // Set by hand: do the trim line and the cabin's ends leave the glue edge round every window?
  const auto check = [&](const std::function<double(const V3&)>& room, double enough, const char* cuts, const char* cure, const char* near_) {
    std::string cut, close;
    for (const Pane& p : panes) {
      double left = kFar;
      for (const V3& q : p.rim) left = std::min(left, room(q));
      if (left >= enough - 1e-6) continue;
      std::string& at = left <= 0 ? cut : close;
      at += (at.empty() ? "" : ", ") + p.name;
    }
    if (!cut.empty()) warnings.push_back(cuts + cut + cure);
    if (!close.empty()) warnings.push_back(near_ + close + ": little is left to glue");
  };
  check([&](const V3& q) { return q[2] - trim(q[0]); }, 0.7 * glue, "The trim line cuts through ", ": lower it", "The trim line runs close under ");

  double from = kFar, to = -kFar;
  if (params.contains("cabin") && params["cabin"].is_object()) from = params["cabin"].value("from", lo[0]), to = params["cabin"].value("to", hi[0]);
  else
    for (const Pane& p : panes) from = std::min(from, p.lo[0] - glue - p.wall), to = std::max(to, p.hi[0] + glue + p.wall);
  if (to - from > 500) throw StepError("This cabin is over half a metre long. Scale the body first (Scale).");
  if (!(to > from + 2)) throw StepError("The cabin has no length: check where it starts and ends.");

  if (params.contains("cabin") && params["cabin"].is_object())
    check([&](const V3& q) { return std::min(q[0] - from, to - q[0]); }, 0.7 * glue, "The cabin ends inside ", ": make it longer", "The cabin ends close to ");

  // ------------------------------------------------------- the way up
  // (a long cabin gets more cells, not much coarser ones, or the sheet comes too close at an opening's edge)
  const double ground = (to - from) * (hi[1] - lo[1]);
  const double cell = std::clamp(num("cell", std::max({0.08, std::min(0.12, std::sqrt(ground / 4.5e5)), std::sqrt(ground / 1e6)})), 0.05, 0.5);
  const double x0 = from - R - 2 * cell, y0 = lo[1] - cell;
  const int nx = (int)std::ceil((to + R - x0) / cell) + 3, ny = (int)std::ceil((hi[1] - y0) / cell) + 3;
  const size_t N = size_t(nx) * ny;
  std::vector<float> first(N);  // the first inside surface; -kFar: starts in the wall, kFar: nothing above
  std::vector<int> pane(N, -1);  // the window whose glass that is
  tbb::parallel_for(size_t(0), N, [&](size_t c) {
    const double x = x0 + (c % nx) * cell, y = y0 + (c / nx) * cell, z0 = trim(x);
    const RayCaster::Hit h = cast.firstHit({x, y, z0}, {0, 0, 1});
    if (h.face < 0) {
      first[c] = (float)kFar;
      return;
    }
    const float *a = &mesh.pos[size_t(mesh.idx[size_t(h.face) * 3]) * 3], *b = &mesh.pos[size_t(mesh.idx[size_t(h.face) * 3 + 1]) * 3], *d = &mesh.pos[size_t(mesh.idx[size_t(h.face) * 3 + 2]) * 3];
    const double nz = (double(b[0]) - a[0]) * (double(d[1]) - a[1]) - (double(b[1]) - a[1]) * (double(d[0]) - a[0]);
    first[c] = (float)(nz > 0 ? -kFar : z0 + h.t);
    if (nz > 0) return;
    const V3 p{x, y, z0 + h.t};
    for (size_t k = 0; k < panes.size(); ++k) {
      const Pane& w = panes[k];
      if (w.s.source == glass::Surface::Rim || x < w.lo[0] - w.pad || x > w.hi[0] + w.pad || y < w.lo[1] - w.pad || y > w.hi[1] + w.pad) continue;
      const vec2 q = w.s.fr.flat(p);
      const double in = w.s.fr.depth(p) - w.s.depth(q.x, q.y);
      if (in > w.wall - 0.6 && in < w.wall * 1.2 + 1.5 && glass::edgeDistance(w.outline, q.x, q.y) < 0) pane[c] = (int)k;
    }
  });
  {
    size_t blocked = 0, sky = 0;
    for (size_t c = 0; c < N; ++c) blocked += first[c] < -1e8, sky += first[c] > 1e8;
    if (blocked > 0.9 * (N - sky)) throw StepError("The body is solid at the trim line. Hollow the body first.");
  }

  for (const std::string& w : undrawn(cast, panes, params, trim, lo, hi)) warnings.push_back(w);

  lap("rays");
  // Each window's glass over the map: forward in its opening, or behind the wall.
  std::vector<Table> tables;
  for (const Pane& w : panes) tables.emplace_back(w);
  std::vector<std::vector<float>> glassZ(panes.size());
  const auto lay = [&](size_t k) {
    const Pane& w = panes[k];
    glassZ[k].assign(N, (float)kFar);
    tbb::parallel_for(0, ny, [&](int j) {
      const double y = y0 + j * cell;
      if (y < w.lo[1] - w.pad || y > w.hi[1] + w.pad) return;
      for (int i = std::max(0, int((w.lo[0] - w.pad - x0) / cell)); i <= std::min(nx - 1, int((w.hi[0] + w.pad - x0) / cell) + 1); ++i) glassZ[k][size_t(j) * nx + i] = (float)crossing(w, tables[k], x0 + i * cell, y, w.forward ? 0.2 : w.wall);
    });
  };
  for (size_t k = 0; k < panes.size(); ++k) lay(k);
  const auto wayUp = [&](std::vector<uint8_t>* glassAt) {
    std::vector<float> up(N);
    if (glassAt) glassAt->assign(N, 0);
    tbb::parallel_for(size_t(0), N, [&](size_t c) {
      if (first[c] < -1e8) {
        up[c] = (float)-kFar;
        return;
      }
      const double z0 = trim(x0 + (c % nx) * cell);
      double z = first[c];
      int by = 0;
      for (size_t k = 0; k < panes.size(); ++k) {
        const Pane& w = panes[k];
        const bool own = pane[c] == (int)k;
        if (!own && pane[c] >= 0) continue;  // (another window's pane is in the way)
        const double at = glassZ[k][c];
        if (at > 1e8 || at < z0) continue;
        if (own ? (w.forward || std::fabs(at - z) < 1.5) : at < z) z = at, by = int(k) + 1;
      }
      up[c] = (float)z;
      if (glassAt) (*glassAt)[c] = (uint8_t)std::min(by, 255);
    });
    // Openings no window was drawn for: carried across from their edges.
    std::vector<size_t> sky;
    for (size_t c = 0; c < N; ++c)
      if (up[c] > 1e8) sky.push_back(c);
    if (!sky.empty() && sky.size() < N) {
      std::vector<uint8_t> isSky(N, 0);
      for (size_t c : sky) isSky[c] = 1;
      std::vector<size_t> now = sky, next;
      std::vector<float> was = up;
      // (from the edges inwards, then evened out)
      for (int ring = 0; ring < nx + ny && !now.empty(); ++ring) {
        next.clear();
        for (size_t c : now) {
          double sum = 0;
          int n = 0;
          const int i = int(c % nx), j = int(c / nx);
          for (const auto& [di, dj] : {std::pair{1, 0}, {-1, 0}, {0, 1}, {0, -1}}) {
            if (i + di < 0 || j + dj < 0 || i + di >= nx || j + dj >= ny) continue;
            const float v = was[c + di + dj * nx];
            if (std::fabs(v) < 1e8) sum += v, ++n;
          }
          if (n) up[c] = float(sum / n);
          else next.push_back(c);
        }
        if (next.size() == now.size()) break;
        for (size_t c : now) was[c] = up[c];
        now.swap(next);
      }
      for (int pass = 0; pass < 200; ++pass) {
        was = up;
        tbb::parallel_for(size_t(0), sky.size(), [&](size_t s) {
          const size_t c = sky[s];
          double sum = 0;
          int n = 0;
          const int i = int(c % nx), j = int(c / nx);
          for (const auto& [di, dj] : {std::pair{1, 0}, {-1, 0}, {0, 1}, {0, -1}}) {
            if (i + di < 0 || j + dj < 0 || i + di >= nx || j + dj >= ny) continue;
            const float v = was[c + di + dj * nx];
            if (std::fabs(v) < 1e8) sum += v, ++n;
          }
          if (n) up[c] = float(sum / n);
        });
      }
    }
    // Where the surface jumps from one cell to the next (an opening's edge, a rib), the
    // edge itself is somewhere between them: taken at the far cell, so never too close.
    const std::vector<float> was = up;
    tbb::parallel_for(0, ny, [&](int j) {
      for (int i = 0; i < nx; ++i) {
        const size_t c = size_t(j) * nx + i;
        if (std::fabs(was[c]) > 1e8) continue;
        for (const auto& [di, dj] : {std::pair{1, 0}, {-1, 0}, {0, 1}, {0, -1}}) {
          if (i + 2 * di < 0 || j + 2 * dj < 0 || i + 2 * di >= nx || j + 2 * dj >= ny || i - di < 0 || j - dj < 0 || i - di >= nx || j - dj >= ny) continue;
          const float v = was[c + di + dj * nx], past = was[c + 2 * di + 2 * dj * nx], back = was[c - di - dj * nx];
          const float drop = was[c] - v;
          if (std::fabs(v) > 1e8 || drop < 3 * cell) continue;
          // (a steep wall falls as much in the cells round it: that is no jump)
          if ((std::fabs(past) < 1e8 && v - past > drop * 0.5f) || (std::fabs(back) < 1e8 && back - was[c] > drop * 0.5f)) continue;
          up[c] = std::min(up[c], v);
        }
      }
    });
    return up;
  };
  // The ball under it: only cells that see a surface count (the wall at the trim line is the footprint's).
  std::vector<std::pair<std::pair<int, int>, float>> ball;
  for (int j = -(int)std::ceil(R / cell); j <= (int)std::ceil(R / cell); ++j)
    for (int i = -(int)std::ceil(R / cell); i <= (int)std::ceil(R / cell); ++i) {
      const double q = R * R - (i * i + j * j) * cell * cell;
      if (q >= 0) ball.push_back({{i, j}, (float)std::sqrt(q)});
    }
  const auto roll = [&](const std::vector<float>& up) {
    std::vector<float> h(N);
    tbb::parallel_for(0, ny, [&](int j) {
      for (int i = 0; i < nx; ++i) {
        float m = (float)kFar;
        for (const auto& [d, r] : ball) {
          const int a = i + d.first, b = j + d.second;
          if (a < 0 || b < 0 || a >= nx || b >= ny) continue;
          const float v = up[size_t(b) * nx + a];
          if (std::fabs(v) < 1e8) m = std::min(m, v - r);
        }
        h[size_t(j) * nx + i] = m > 1e8f ? (float)-kFar : m;
      }
    });
    return h;
  };

  // Which windows can stand forward: tried with all of them, then without those that cannot follow.
  std::vector<float> up = wayUp(nullptr), h = roll(up);
  for (Pane& w : panes) {
    double a[2] = {kFar, kFar}, b[2] = {-kFar, -kFar};
    for (const SimplePolygon& r : w.outline)
      for (const vec2& q : r) a[0] = std::min(a[0], q.x), a[1] = std::min(a[1], q.y), b[0] = std::max(b[0], q.x), b[1] = std::max(b[1], q.y);
    int tried = 0, there = 0, clear = 0;
    for (int i = 0; i < 60; ++i)
      for (int j = 0; j < 60; ++j) {
        const double x = a[0] + (b[0] - a[0]) * (i + 0.5) / 60, y = a[1] + (b[1] - a[1]) * (j + 0.5) / 60;
        if (glass::edgeDistance(w.outline, x, y) > -(R + 0.3)) continue;
        const double carX = w.s.fr.at(x, y, w.s.depth(x, y))[0];
        if (carX < from + R || carX > to - R) continue;  // (outside the cabin set by hand: said above)
        ++tried;
        // The buck there: a sheet and its gap in from the glass, square to it.
        const V3 n = w.s.inward(x, y), &u = w.s.fr.u, &v = w.s.fr.v, &d = w.s.fr.w;
        const auto reaches = [&](double t) {
          V3 p = w.s.fr.at(x, y, w.s.depth(x, y));
          for (int k = 0; k < 3; ++k) p[k] += t * (n[0] * u[k] + n[1] * v[k] + n[2] * d[k]);
          const int ci = int(std::lround((p[0] - x0) / cell)), cj = int(std::lround((p[1] - y0) / cell));
          if (ci < 0 || cj < 0 || ci >= nx || cj >= ny) return false;
          const size_t c = size_t(cj) * nx + ci;
          return up[c] > -1e8 && h[c] >= p[2] - 0.05;
        };
        there += reaches(0.2 + R + 0.15), clear += reaches(w.wall + R + 0.4);
      }
    w.follows = tried ? double(there) / tried : 0;
    w.clear = tried ? double(clear) / tried : 1;
  }
  bool again = false;
  for (size_t k = 0; k < panes.size(); ++k)
    if (panes[k].follows < 0.9 || !params.value("forward", true)) panes[k].forward = false, again = true, lay(k);
  std::vector<uint8_t> glassAt;
  up = wayUp(&glassAt);
  if (again) h = roll(up);
  // Teeth and thin ridges standing out of the plug (from ribs, grooves and wiper stubs
  // in the wall) would print into the sheet: only what a larger ball reaches stays.
  // It only ever goes down; the forward glass keeps its sharp edge.
  {
    const double big = 1.5;
    const int n = int(big / cell);
    std::vector<std::pair<std::pair<int, int>, float>> cap;
    for (int j = -n; j <= n; ++j)
      for (int i = -n; i <= n; ++i) {
        const double q = big * big - (i * i + j * j) * cell * cell;
        if (q >= 0) cap.push_back({{i, j}, (float)std::sqrt(q)});
      }
    const auto pass = [&](const std::vector<float>& from, float sign) {
      std::vector<float> to(N);
      tbb::parallel_for(0, ny, [&](int j) {
        for (int i = 0; i < nx; ++i) {
          float m = (float)kFar;
          for (const auto& [d, r] : cap) {
            const int a = i + d.first, b = j + d.second;
            if (a < 0 || b < 0 || a >= nx || b >= ny) continue;
            const float v = from[size_t(b) * nx + a];
            if (v > -1e8f) m = std::min(m, sign * v - r);
          }
          to[size_t(j) * nx + i] = m > 1e8f ? (float)-kFar : sign * m;
        }
      });
      return to;
    };
    const std::vector<float> smooth = pass(pass(h, 1), -1);
    tbb::parallel_for(size_t(0), N, [&](size_t c) {
      const int k = glassAt[c];
      if ((k && panes[k - 1].forward) || h[c] < -1e8f || smooth[c] < -1e8f) return;
      h[c] = std::min(h[c], smooth[c]);
    });
  }

  // Something small of the body in a window's opening (a splinter, a post) dents the sheet there, though nearly all of
  // the glass stands where it should: told, with how deep and where.
  for (Pane& w : panes) {
    if (!w.forward) continue;
    double a[2] = {kFar, kFar}, b[2] = {-kFar, -kFar};
    for (const SimplePolygon& r : w.outline)
      for (const vec2& q : r) a[0] = std::min(a[0], q.x), a[1] = std::min(a[1], q.y), b[0] = std::max(b[0], q.x), b[1] = std::max(b[1], q.y);
    const double g = std::max(0.3, std::sqrt((b[0] - a[0]) * (b[1] - a[1]) / 4e4));
    const int mx = int((b[0] - a[0]) / g) + 1, my = int((b[1] - a[1]) / g) + 1;
    std::vector<float> deep(size_t(mx) * my, 0);
    tbb::parallel_for(size_t(0), deep.size(), [&](size_t c) {
      const double x = a[0] + (c % mx + 0.5) * g, y = a[1] + (c / mx + 0.5) * g;
      if (glass::edgeDistance(w.outline, x, y) > -(R + 0.4)) return;
      const V3 n = w.s.inward(x, y), top = w.s.fr.at(x, y, w.s.depth(x, y)), &u = w.s.fr.u, &v = w.s.fr.v, &d = w.s.fr.w;
      if (top[0] < from + R || top[0] > to - R) return;
      for (double t = 0.2 + R; t < 12; t += 0.1) {
        V3 p = top;
        for (int k = 0; k < 3; ++k) p[k] += t * (n[0] * u[k] + n[1] * v[k] + n[2] * d[k]);
        const int ci = int(std::lround((p[0] - x0) / cell)), cj = int(std::lround((p[1] - y0) / cell));
        if (ci < 0 || cj < 0 || ci >= nx || cj >= ny || p[2] < trim(p[0])) return;  // (below the trim line there is no glass)
        const size_t q = size_t(cj) * nx + ci;
        if (h[q] >= p[2] - 0.05) { deep[c] = float(t - 0.2 - R); return; }
      }
    });
    std::vector<size_t> todo;
    std::vector<uint8_t> seen(deep.size(), 0);
    double worst = 0;
    for (size_t s = 0; s < deep.size(); ++s) {
      if (seen[s] || deep[s] < 0.8f) continue;
      size_t n = 0, at = s;
      seen[s] = 1, todo.assign(1, s);
      while (!todo.empty()) {
        const size_t q = todo.back();
        todo.pop_back(), ++n;
        if (deep[q] > deep[at]) at = q;
        const int i = int(q % mx), j = int(q / mx);
        const auto go = [&](size_t t) { if (!seen[t] && deep[t] >= 0.8f) seen[t] = 1, todo.push_back(t); };
        if (i > 0) go(q - 1);
        if (i + 1 < mx) go(q + 1);
        if (j > 0) go(q - mx);
        if (j + 1 < my) go(q + mx);
      }
      if (n * g * g < 3 || deep[at] < 2 || deep[at] <= worst) continue;  // (less is only the round-off at the rim)
      worst = deep[at];
      const double x = a[0] + (at % mx + 0.5) * g, y = a[1] + (at / mx + 0.5) * g;
      const V3 p = w.s.fr.at(x, y, w.s.depth(x, y));
      w.dent = {{"deep", worst}, {"area", n * g * g}, {"at", {p[0], p[1], p[2]}}};
    }
  }

  lap("roll");

  // ------------------------------------------------------- the footprint
  // The wall where the trim line crosses it, exactly: the body sheared so the line lies level.
  const Manifold body = solidOfMesh(mesh);
  if (body.IsEmpty()) throw StepError("The body is not one closed solid, so the buck cannot be fitted. Repair it first (Repair > Check).");
  manifold::mat3x4 shear;
  for (int c = 0; c < 4; ++c)
    for (int r = 0; r < 3; ++r) shear[c][r] = c == r ? 1 : 0;
  const double lean = (zb - za) / (xb - xa);
  shear[0][2] = -lean, shear[3][2] = -(za - lean * xa);
  const CrossSection wallCut(body.Transform(shear).Slice(0));
  const CrossSection field = CrossSection::Square({to - from, hi[1] - lo[1] + 4}).Translate({from, lo[1] - 2});
  CrossSection foot;
  {
    // Under the car only: where the trim line runs above the wings, the open air beside
    // the cabin is no inside.
    std::vector<CrossSection> under;
    for (int j = 0; j < ny; ++j) {
      const auto covered = [&](int i) {
        const size_t c = size_t(j) * nx + i;
        if (first[c] < 1e8) return true;
        for (const auto& g : glassZ)
          if (g[c] < 1e8) return true;
        return false;
      };
      for (int i = 0; i < nx;) {
        if (!covered(i)) {
          ++i;
          continue;
        }
        int e = i;
        while (e < nx && covered(e)) ++e;
        under.push_back(CrossSection::Square({(e - i) * cell, cell * 1.02}).Translate({x0 + (i - 0.5) * cell, y0 + (j - 0.51) * cell}));
        i = e;
      }
    }
    size_t best = 0;
    for (const CrossSection& part : ((field - wallCut) ^ filled(CrossSection::BatchBoolean(under, OpType::Add))).Decompose()) {
      const Polygons ring = part.ToPolygons();
      size_t n = 0;
      for (size_t c = 0; c < N; c += 23) {
        const double x = x0 + (c % nx) * cell, y = y0 + (c / nx) * cell;
        if (first[c] > -1e8 && (first[c] < 1e8 || std::any_of(glassZ.begin(), glassZ.end(), [&](const std::vector<float>& z) { return z[c] < 1e8; })) && glass::edgeDistance(ring, x, y) < 0) ++n;
      }
      if (n > best) best = n, foot = part;
    }
    if (!best) throw StepError("There is no room inside the body at the trim line. Move the trim line, or hollow the body first.");
  }
  // (rolled round: no corner sharper than the sheet can go)
  foot = foot.Offset(-R - 0.6, JoinType::Round).Offset(0.6, JoinType::Round);
  {
    // Only the piece round the middle: a side pocket is no cabin.
    CrossSection main;
    for (const CrossSection& part : foot.Decompose())
      if (part.Area() > main.Area()) main = part;
    foot = main;
    foot = filled(foot).Simplify(0.01);  // (a post standing in it leaves no hole: it is a warning)
  }
  if (foot.IsEmpty() || foot.Area() < 20) throw StepError("There is no room for a buck at the trim line. Move the trim line lower.");

  lap("foot");

  // ------------------------------------------------------- the solid
  const manifold::Rect fb = foot.Bounds();
  double bottom = kFar, most = -kFar;
  for (const double x : {fb.min.x, fb.max.x}) bottom = std::min(bottom, trim(x)), most = std::max(most, trim(x));
  const double base = bottom - skirt;  // the plate's top
  Manifold top;
  {
    const int i0 = std::max(0, int((fb.min.x - x0) / cell) - 1), i1 = std::min(nx - 1, int((fb.max.x - x0) / cell) + 2), j0 = std::max(0, int((fb.min.y - y0) / cell) - 1), j1 = std::min(ny - 1, int((fb.max.y - y0) / cell) + 2);
    const int w = i1 - i0 + 1, d = j1 - j0 + 1;
    MeshGL64 g;
    g.numProp = 3;
    g.vertProperties.reserve(size_t(w) * d * 6);
    const double under = base - 1;
    for (int j = j0; j <= j1; ++j)
      for (int i = i0; i <= i1; ++i) g.vertProperties.insert(g.vertProperties.end(), {x0 + i * cell, y0 + j * cell, std::max(under + 0.5, (double)h[size_t(j) * nx + i])});
    const auto at = [&](int i, int j) { return uint64_t(j) * w + i; };
    for (int j = 0; j + 1 < d; ++j)
      for (int i = 0; i + 1 < w; ++i) {
        // (the diagonal that bends least, so a steep side stays smooth)
        const auto z = [&](uint64_t v) { return g.vertProperties[v * 3 + 2]; };
        const uint64_t a = at(i, j), b = at(i + 1, j), c = at(i + 1, j + 1), e = at(i, j + 1);
        if (std::fabs(z(a) - z(c)) <= std::fabs(z(b) - z(e))) g.triVerts.insert(g.triVerts.end(), {a, b, c, a, c, e});
        else g.triVerts.insert(g.triVerts.end(), {a, b, e, b, c, e});
      }
    // Its edge, down to a flat underside: a fan round the middle.
    std::vector<uint64_t> edge;
    for (int i = 0; i + 1 < w; ++i) edge.push_back(at(i, 0));
    for (int j = 0; j + 1 < d; ++j) edge.push_back(at(w - 1, j));
    for (int i = w - 1; i > 0; --i) edge.push_back(at(i, d - 1));
    for (int j = d - 1; j > 0; --j) edge.push_back(at(0, j));
    const uint64_t B = g.vertProperties.size() / 3, E = edge.size();
    for (const uint64_t v : edge) g.vertProperties.insert(g.vertProperties.end(), {g.vertProperties[v * 3], g.vertProperties[v * 3 + 1], under});
    g.vertProperties.insert(g.vertProperties.end(), {x0 + (i0 + i1) / 2.0 * cell, y0 + (j0 + j1) / 2.0 * cell, under});
    for (uint64_t k = 0; k < E; ++k) {
      const uint64_t a = edge[k], b = edge[(k + 1) % E], c = B + k, e = B + (k + 1) % E;
      g.triVerts.insert(g.triVerts.end(), {b, a, c, b, c, e, e, c, B + E});
    }
    top = Manifold(g);
    if (top.Status() != Manifold::Error::NoError) throw StepError("The buck could not be made here. Move the trim line a little and try again.");
  }
  const vec3 upN = vec3(-lean, 0, 1) / std::sqrt(1 + lean * lean);
  const double upO = (za - lean * xa) / std::sqrt(1 + lean * lean);
  top = (top ^ Manifold::Extrude(foot.ToPolygons(), hi[2] - base + 10).Translate({0, 0, base - 0.5})).TrimByPlane(upN, upO - 0.05);
  top.NumTri();
  lap("top");
  // The skirt, from the step at the trim line down to the plate, leaning out.
  std::vector<Manifold> parts{top};
  {
    const int layers = std::max(1, (int)std::ceil((most - base) / 0.25));
    const double each = (most - base) / layers, out = std::tan(draft * 3.141592653589793 / 180);
    std::vector<Manifold> stack;
    for (int k = 0; k < layers; ++k) stack.push_back(Manifold::Extrude(filled(foot.Offset(step + out * (most - base - (k + 1) * each), JoinType::Round)).ToPolygons(), each + 0.01).Translate({0, 0, base + k * each}));
    parts.push_back(Manifold::BatchBoolean(stack, OpType::Add).TrimByPlane(-upN, -upO));
  }
  parts.back().NumTri();
  lap("skirt");
  const CrossSection rim = filled(foot.Offset(step + std::tan(draft * 3.141592653589793 / 180) * (most - base), JoinType::Round));
  const manifold::Rect rb = rim.Bounds();
  double px = rb.max.x - rb.min.x + 2 * border, py = rb.max.y - rb.min.y + 2 * border;
  const double fl = num("formerL", 0), fw = num("formerW", 0);
  // (it may lie either way round)
  if (((fl > 0 && px > fl) || (fw > 0 && py > fw)) && ((fl > 0 && py > fl) || (fw > 0 && px > fw))) warnings.push_back("The buck is " + std::to_string((int)std::ceil(px)) + " by " + std::to_string((int)std::ceil(py)) + " mm: too large for your vacuum former's plate. A buck per window is smaller");
  if (fl > 0 && px < fl && params.value("fill", false)) px = fl;
  if (fw > 0 && py < fw && params.value("fill", false)) py = fw;
  const vec2 mid{(rb.min.x + rb.max.x) / 2, (rb.min.y + rb.max.y) / 2};
  Manifold floor = Manifold::Extrude(CrossSection::Square({px - 4, py - 4}, true).Offset(2, JoinType::Round).Translate(mid).ToPolygons(), plate + 0.01).Translate({0, 0, base - plate});
  // Air: holes just outside the skirt into a channel underneath that reaches the plate's edges.
  {
    const CrossSection line = rim.Offset(1.2, JoinType::Round);
    // (no deeper than leaves 1 mm of plate above them)
    std::vector<Manifold> air;
    const double deep = std::min(1.0, plate - 1);
    if (deep > 0.25) {
    air.push_back(Manifold::Extrude((line.Offset(1, JoinType::Round) - line.Offset(-1, JoinType::Round)).ToPolygons(), 1 + deep).Translate({0, 0, base - plate - 1}));
    air.push_back(Manifold::Cube({2, py + 2, 2 * deep}, true).Translate({mid.x, mid.y, base - plate}));
    air.push_back(Manifold::Cube({px + 2, 2, 2 * deep}, true).Translate({mid.x, mid.y, base - plate}));
    }
    for (const SimplePolygon& r : line.ToPolygons()) {
      double len = 0;
      for (size_t i = 0; i < r.size(); ++i) len += std::hypot(r[(i + 1) % r.size()].x - r[i].x, r[(i + 1) % r.size()].y - r[i].y);
      const int n = std::max(4, (int)std::lround(len / 10));
      double done = 0, next = 0;
      for (size_t i = 0; i < r.size(); ++i) {
        const vec2 a = r[i], b = r[(i + 1) % r.size()];
        const double l = std::hypot(b.x - a.x, b.y - a.y);
        for (; l > 0 && next < done + l - 1e-9; next += len / n) {
          const vec2 p = a + (b - a) * ((next - done) / l);
          air.push_back(Manifold::Cylinder(plate + 2, 0.5, 0.5, {16}).Translate({p.x, p.y, base - plate - 1}));
        }
        done += l;
      }
    }
    floor = floor - Manifold::BatchBoolean(air, OpType::Add);
    floor.NumTri();
    lap("plate");
  }
  parts.push_back(floor);
  // An arrow on the plate points to the front of the car.
  parts.push_back(Manifold::Extrude(Polygons{{{mid.x - px / 2 + 0.8, mid.y}, {mid.x - px / 2 + 3.4, mid.y - 2.2}, {mid.x - px / 2 + 3.4, mid.y + 2.2}}}, 0.9).Translate({0, 0, base - 0.1}));
  const Manifold joined = Manifold::BatchBoolean(parts, OpType::Add);
  Manifold buck = joined;
  if (buck.Status() != Manifold::Error::NoError || buck.IsEmpty()) throw StepError("The buck could not be made here. Move the trim line a little and try again.");
  std::vector<float> pos;
  std::vector<uint32_t> idx;
  // Fewer triangles; a little less so when that makes two cross in the thin step at the trim line.
  size_t least = SIZE_MAX;
  for (const double fine : {0.003, 0.001, 0.002, 0.0005}) {
    const Manifold before = buck;
    std::vector<float> pos0 = std::move(pos);
    std::vector<uint32_t> idx0 = std::move(idx);
    buck = joined.Simplify(fine);
    {
      // Specks at the trim line, no part of the plug.
      const std::vector<Manifold> pieces = buck.Decompose();
      if (pieces.size() > 1) buck = *std::max_element(pieces.begin(), pieces.end(), [](const Manifold& a, const Manifold& b) { return a.Volume() < b.Volume(); });
    }

    const MeshGL64 g = buck.GetMeshGL64();
    pos.assign(g.NumVert() * 3, 0);
    for (size_t v = 0; v < g.NumVert(); ++v)
      for (int k = 0; k < 3; ++k) pos[v * 3 + k] = (float)g.vertProperties[v * g.numProp + k];
    idx.assign(g.triVerts.begin(), g.triVerts.end());
    {
      // Specks of air shut in by the joins are no part of it.
      std::vector<uint32_t> up2(g.NumVert());
      for (size_t v = 0; v < up2.size(); ++v) up2[v] = (uint32_t)v;
      const auto root = [&](uint32_t v) {
        while (up2[v] != v) v = up2[v] = up2[up2[v]];
        return v;
      };
      for (size_t t = 0; t < idx.size(); t += 3) up2[root(idx[t])] = root(idx[t + 1]), up2[root(idx[t + 1])] = root(idx[t + 2]);
      std::vector<uint32_t> count(up2.size(), 0);
      for (size_t t = 0; t < idx.size(); t += 3) ++count[root(idx[t])];
      const uint32_t main = uint32_t(std::max_element(count.begin(), count.end()) - count.begin());
      std::vector<uint32_t> keep, place(up2.size(), UINT32_MAX);
      std::vector<float> kept;
      for (size_t t = 0; t < idx.size(); t += 3) {
        if (root(idx[t]) != main) continue;
        for (int k = 0; k < 3; ++k) {
          const uint32_t v = idx[t + k];
          if (place[v] == UINT32_MAX) place[v] = uint32_t(kept.size() / 3), kept.insert(kept.end(), {pos[size_t(v) * 3], pos[size_t(v) * 3 + 1], pos[size_t(v) * 3 + 2]});
          keep.push_back(place[v]);
        }
      }
      pos.swap(kept), idx.swap(keep);
    }
    const auto crossed = [](const Mesh& m) {
      const std::vector<uint8_t> wrong = crossingTriangles(m.pos, m.idx);
      std::vector<uint32_t> faces;
      for (size_t f = 0; f < wrong.size(); ++f)
        if (wrong[f]) faces.push_back(uint32_t(f));
      return faces;
    };
    Mesh made;
    made.pos = std::move(pos), made.idx = std::move(idx);
    std::vector<uint32_t> faces = crossed(made);
    // The last hairlines: single corners there, moved or joined by a hundredth.
    for (int turn = 0; turn < 3 && !faces.empty(); ++turn) {
      master::Trouble trouble = master::troubleOf(made);
      if (trouble.crossing > 60) break;  // (many: large flat triangles lying on each other, which takes minutes this way)
      trouble.faces.insert(trouble.faces.end(), faces.begin(), faces.end());
      Mesh trial = made;
      master::untangle(trial, trouble, 0.02);
      std::vector<uint32_t> now = crossed(trial);
      if (now.size() >= faces.size()) break;
      made = std::move(trial), faces = std::move(now);
    }
    // What is left lies flat on its neighbour but for the rounding: a nudge of a thousandth or less parts them.
    std::mt19937 dice(7);
    for (int turn = 0; turn < 12 && !faces.empty(); ++turn) {
      Mesh trial = made;
      const double by = turn % 3 == 0 ? 5e-4 : turn % 3 == 1 ? 5e-5 : 1e-3;
      for (const uint32_t f : faces)
        for (int k = 0; k < 9; ++k) trial.pos[size_t(made.idx[size_t(f) * 3 + k / 3]) * 3 + k % 3] += float((double(dice()) / 2147483648.0 - 1) * by);
      std::vector<uint32_t> now = crossed(trial);
      if (now.size() < faces.size()) made = std::move(trial), faces = std::move(now);
    }
    pos = std::move(made.pos), idx = std::move(made.idx);
    const size_t bad = faces.size();
    if (bad < least) least = bad;
    else buck = before, pos = std::move(pos0), idx = std::move(idx0);  // (no better: the one before stays)
    if (!least) break;
  }
  lap("join");

  // ------------------------------------------------------- what came out
  // How close the formed sheet comes to the wall: from the buck, less the sheet. (Not
  // where glass stands forward: there the window itself is open.)
  std::vector<double> room;
  double peak = -kFar;
  {
    const MeshBVH near3(mesh.pos, mesh.idx);
    std::vector<size_t> who;
    for (size_t v = 0; v * 3 < pos.size(); ++v) {
      peak = std::max(peak, (double)pos[v * 3 + 2]);
      if (pos[v * 3 + 2] < trim(pos[v * 3]) + 0.1) continue;
      const int i = int(std::lround((pos[v * 3] - x0) / cell)), j = int(std::lround((pos[v * 3 + 1] - y0) / cell));
      bool open = false;
      for (int a = -8; a <= 8 && !open; a += 4)
        for (int b = -8; b <= 8 && !open; b += 4) {
          const int ii = std::clamp(i + a, 0, nx - 1), jj = std::clamp(j + b, 0, ny - 1), k = glassAt[size_t(jj) * nx + ii];
          open = k > 0 && (panes[k - 1].forward || panes[k - 1].s.source == glass::Surface::Rim);
        }
      if (!open) who.push_back(v);
    }
    const size_t skip = std::max<size_t>(1, who.size() / 20000);
    std::vector<double> d(who.size() / skip, -1);
    tbb::parallel_for(size_t(0), d.size(), [&](size_t i) {
      const size_t v = who[i * skip];
      const auto hit = near3.closestPointToPoint({pos[v * 3], pos[v * 3 + 1], pos[v * 3 + 2]}, 5);
      if (hit) d[i] = hit->distance - sheet;
    });
    for (double x : d)
      if (x > -0.9) room.push_back(x);
    std::sort(room.begin(), room.end());
  }
  const auto share = [&](double q) { return room.empty() ? 0.0 : room[size_t(q * (room.size() - 1))]; };
  const double tall = peak - bottom, narrow = std::min(fb.max.x - fb.min.x, fb.max.y - fb.min.y), ratio = tall / narrow;
  if (ratio > 1) warnings.push_back("This cabin is taller than it is wide: the sheet may get very thin");
  lap("measure");
  nlohmann::json windows = nlohmann::json::array();
  for (const Pane& w : panes) windows.push_back({{"name", w.name}, {"forward", w.forward}, {"follows", w.follows}, {"clear", w.clear}, {"wall", w.wall}, {"dent", w.dent}});
  // By area, the sheet over the plug against the sheet it started as: how thin it gets.
  const double thin = sheet * foot.Area() / std::max(1.0, top.SurfaceArea() - foot.Area());
  nlohmann::json outline = nlohmann::json::array();
  for (const SimplePolygon& r : foot.ToPolygons())
    for (const vec2& q : r) outline.push_back({q.x, q.y});
  const manifold::Box bb = buck.BoundingBox();
  QueryOut out;
  out.value = {{"size", {bb.max.x - bb.min.x, bb.max.y - bb.min.y, bb.max.z - bb.min.z}}, {"cell", cell}, {"triangles", idx.size() / 3}, {"trim", {{"front", za}, {"rear", zb}}}, {"cabin", {{"from", from}, {"to", to}}}, {"room", {{"least", share(0)}, {"p1", share(0.01)}, {"median", share(0.5)}, {"p99", share(0.99)}}}, {"ratio", ratio}, {"thin", thin}, {"height", tall}, {"windows", windows}, {"foot", outline}, {"warnings", warnings}, {"times", times}};
  out.buffers.push_back(bufferOf(pos));
  out.buffers.push_back(bufferOf(idx));
  return out;
}

/**
 * Whether the formed insert goes in from below, on the finished body: straight up through what
 * lies under the trim line. Small things in its way (posts) are listed; the sheet gives a
 * little, so what only reaches in at its edge does not count.
 */
QueryOut buckGoesIn(const Mesh& mesh, const nlohmann::json& params) {
  SimplePolygon ring;
  for (const auto& q : params.at("foot")) ring.push_back({q[0].get<double>(), q[1].get<double>()});
  const Polygons foot{ring};
  double lo = kFar, hi = -kFar, a[2] = {kFar, kFar}, b[2] = {-kFar, -kFar};
  for (size_t v = 0; v < mesh.pos.size(); v += 3) lo = std::min(lo, (double)mesh.pos[v]), hi = std::max(hi, (double)mesh.pos[v]);
  for (const vec2& q : ring) a[0] = std::min(a[0], q.x), a[1] = std::min(a[1], q.y), b[0] = std::max(b[0], q.x), b[1] = std::max(b[1], q.y);
  const double front = params.at("trim").at("front").get<double>(), rear = params.at("trim").at("rear").get<double>(), give = 1.5, cell = 0.4;
  const RayCaster cast(mesh.pos, mesh.idx);
  const int nx = int((b[0] - a[0]) / cell) + 1, ny = int((b[1] - a[1]) / cell) + 1;
  std::vector<uint8_t> hit(size_t(nx) * ny, 0);  // 1: free, 2: something below
  tbb::parallel_for(size_t(0), hit.size(), [&](size_t c) {
    const double x = a[0] + (c % nx + 0.5) * cell, y = a[1] + (c / nx + 0.5) * cell;
    if (glass::edgeDistance(foot, x, y) > -give) return;
    hit[c] = cast.firstHit({x, y, front + (rear - front) * (x - lo) / (hi - lo) - 0.2}, {0, 0, -1}).face >= 0 ? 2 : 1;
  });
  size_t all = 0, shut = 0;
  nlohmann::json small = nlohmann::json::array();
  std::vector<size_t> stack;
  for (size_t c = 0; c < hit.size(); ++c) all += hit[c] > 0;
  for (size_t c = 0; c < hit.size(); ++c) {
    if (hit[c] != 2) continue;
    size_t n = 0;
    double sx = 0, sy = 0;
    hit[c] = 1, stack.push_back(c);
    while (!stack.empty()) {
      const size_t q = stack.back();
      stack.pop_back();
      const int i = int(q % nx), j = int(q / nx);
      ++n, sx += a[0] + (i + 0.5) * cell, sy += a[1] + (j + 0.5) * cell;
      for (const auto& [di, dj] : {std::pair{1, 0}, {-1, 0}, {0, 1}, {0, -1}}) {
        if (i + di < 0 || j + dj < 0 || i + di >= nx || j + dj >= ny) continue;
        const size_t t = size_t(j + dj) * nx + i + di;
        if (hit[t] == 2) hit[t] = 1, stack.push_back(t);
      }
    }
    const double area = n * cell * cell;
    if (area > 80) shut += n;
    else if (area > 1) small.push_back({{"at", {sx / n, sy / n}}, {"area", area}});
  }
  QueryOut out;
  out.value = {{"shut", all ? double(shut) / all : 0.0}, {"small", small}};
  return out;
}

}  // namespace anvil
