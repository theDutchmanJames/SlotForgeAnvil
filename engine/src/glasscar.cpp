// The Glass panel's car: see glasscar.h. "glasscar" looks at the body once: the surface each
// window's glass follows, the opening as it really is, the wall round it and what stands behind it.
#include "glasscar.h"

#include <algorithm>
#include <cmath>
#include <cstring>
#include <list>

#include "stopjob.h"
#undef near
#undef far

namespace anvil {
namespace glass {

using manifold::CrossSection;
using manifold::Manifold;
using manifold::Polygons;
using manifold::SimplePolygon;
using manifold::vec2;

namespace {
std::list<std::shared_ptr<Car>> cars;  // the last two, newest first

double dot(const V3& a, const V3& b) { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; }
V3 less(const V3& a, const V3& b) { return {a[0] - b[0], a[1] - b[1], a[2] - b[2]}; }
double far3(const V3& a, const V3& b) { return std::hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]); }

std::vector<V3> pointsOf(const json& a) {
  std::vector<V3> out;
  if (a.is_array())
    for (const auto& q : a) out.push_back({q.at(0).get<double>(), q.at(1).get<double>(), q.at(2).get<double>()});
  return out;
}

bool facesAgainst(const Mesh& m, int f, const V3& d) {
  const float *a = &m.pos[size_t(m.idx[size_t(f) * 3]) * 3], *b = &m.pos[size_t(m.idx[size_t(f) * 3 + 1]) * 3], *c = &m.pos[size_t(m.idx[size_t(f) * 3 + 2]) * 3];
  const double e[3] = {double(b[0]) - a[0], double(b[1]) - a[1], double(b[2]) - a[2]}, g[3] = {double(c[0]) - a[0], double(c[1]) - a[1], double(c[2]) - a[2]};
  return (e[1] * g[2] - e[2] * g[1]) * d[0] + (e[2] * g[0] - e[0] * g[2]) * d[1] + (e[0] * g[1] - e[1] * g[0]) * d[2] < 0;
}

// The outline as the edge of the glass. Drawn on something that stands out over it (a spoiler's lip) it
// says nothing about where the glass is: there the glass that was in the opening does.
std::vector<V3> edgeOf(const Frame& fr, std::vector<V3> rim, const std::vector<V3>& glass) {
  if (glass.size() < 40) return rim;
  std::vector<double> near2(rim.size()), out;
  for (size_t i = 0; i < rim.size(); ++i) {
    const vec2 p = fr.flat(rim[i]);
    double best = kFar;
    for (const V3& q : glass) {
      const vec2 f = fr.flat(q);
      if (const double d = std::hypot(f.x - p.x, f.y - p.y); d < best) best = d, near2[i] = fr.depth(q);
    }
    out.push_back(fr.depth(rim[i]) - near2[i]);
  }
  std::vector<double> all = out;
  const double usual = shareOf(all, 0.5);
  // (from 1.3 mm out, all of it at 2: a step in between would bend the glass)
  for (size_t i = 0; i < rim.size(); ++i) {
    const double t = std::clamp((usual - out[i] - 1.3) / 0.7, 0.0, 1.0);
    if (t > 0) rim[i] = fr.at(fr.flat(rim[i]).x, fr.flat(rim[i]).y, fr.depth(rim[i]) + t * (usual - out[i]));
  }
  return rim;
}

// A pocket under a lip (a spoiler over the roof's edge): no place for glass. Where the wall beyond it
// goes on from the far side, that side is the wall.
void seePast(const Grid& g, Win& w, const Heights& far, const Heights& after) {
  const size_t N = g.size();
  Mask slit(N, 0);
  for (size_t q = 0; q < N; ++q) slit[q] = there(w.wall[q]) && there(far[q]) && w.next[q] - w.wall[q] < 2.5 && far[q] < w.skin[q] + 4.5;
  std::vector<size_t> sizes;
  const std::vector<int> of = pieces(g, slit, sizes);
  std::vector<size_t> on(sizes.size() + 1, 0), off(sizes.size() + 1, 0);
  for (int j = 1; j < g.ny - 1; ++j)
    for (int i = 1; i < g.nx - 1; ++i) {
      const size_t q = g.at(i, j);
      if (!of[q]) continue;
      for (const size_t n : {q - 1, q + 1, q - g.nx, q + g.nx})
        if (!slit[n] && there(w.wall[n])) ++(std::fabs(w.wall[n] - far[q]) < std::fabs(w.wall[n] - w.wall[q]) ? on : off)[of[q]];
    }
  for (size_t q = 0; q < N; ++q)
    if (of[q] && on[of[q]] > off[of[q]]) w.wall[q] = far[q], w.next[q] = after[q];
}

// The glass's surface, the wall and the opening over the window's plan.
void mapOf(const Car& car, Win& w) {
  const Frame& fr = w.s.fr;
  double lo[2] = {1e9, 1e9}, hi[2] = {-1e9, -1e9};
  for (const vec2& q : w.outline[0]) lo[0] = std::min(lo[0], q.x), lo[1] = std::min(lo[1], q.y), hi[0] = std::max(hi[0], q.x), hi[1] = std::max(hi[1], q.y);
  constexpr double pad = 5.5;
  Grid& g = w.grid;
  g.g = std::max(0.08, std::sqrt((hi[0] - lo[0] + 2 * pad) * (hi[1] - lo[1] + 2 * pad) / 5e5));
  g.x0 = lo[0] - pad, g.y0 = lo[1] - pad;
  g.nx = int((hi[0] - lo[0] + 2 * pad) / g.g) + 2, g.ny = int((hi[1] - lo[1] + 2 * pad) / g.g) + 2;
  const size_t N = g.size();
  w.skin.resize(N), w.lean.resize(N), w.wall.assign(N, kFar), w.next.assign(N, kFar);
  Heights edge(N);
  // The smooth surface, asked at every fourth cell and carried between them.
  {
    Grid c = g;
    c.g = g.g * 4, c.nx = g.nx / 4 + 3, c.ny = g.ny / 4 + 3;
    Heights d(c.size()), e(c.size());
    parallelFor(0, c.ny, [&](int j) {
      for (int i = 0; i < c.nx; ++i) d[c.at(i, j)] = (float)w.s.depth(c.x(i), c.y(j)), e[c.at(i, j)] = (float)edgeDistance(w.outline, c.x(i), c.y(j));
    });
    parallelFor(0, g.ny, [&](int j) {
      for (int i = 0; i < g.nx; ++i) {
        const size_t q = g.at(i, j);
        w.skin[q] = (float)sample(c, d, g.x(i), g.y(j));
        edge[q] = (float)sample(c, e, g.x(i), g.y(j));
        if (std::fabs(edge[q]) < 3 * c.g) edge[q] = (float)edgeDistance(w.outline, g.x(i), g.y(j));
      }
    });
  }
  parallelFor(0, g.ny, [&](int j) {
    for (int i = 0; i < g.nx; ++i) {
      const int a = std::max(0, i - 1), b = std::min(g.nx - 1, i + 1), c = std::max(0, j - 1), d = std::min(g.ny - 1, j + 1);
      const double gx = (w.skin[g.at(b, j)] - w.skin[g.at(a, j)]) / ((b - a) * g.g), gy = (w.skin[g.at(i, d)] - w.skin[g.at(i, c)]) / ((d - c) * g.g);
      w.lean[g.at(i, j)] = (float)std::min(2.0, std::sqrt(1 + gx * gx + gy * gy));
    }
  });
  Mask gap(N, 0), full(N, 0), near2(N, 0);
  Heights far(N, kFar), after(N, kFar);  // the inner side of what stands behind the wall, and what comes after that
  parallelFor(size_t(0), N, [&](size_t q) {
    const double x = g.x(int(q % g.nx)), y = g.y(int(q / g.nx)), S = w.skin[q];
    if (edge[q] > pad) return;
    double at = S - 5, ent = kFar, wall = kFar, next = kFar, end = kFar, then = kFar;
    bool in = false, hung = false;
    double solidTo = -kFar;
    for (int n = 0; n < 16 && at < S + 14; ++n) {
      const RayCaster::Hit h = car.cast->firstHit(fr.at(x, y, at), fr.w);
      if (h.face < 0) break;
      at += h.t;
      if (at > S + 14) break;
      if (facesAgainst(car.mesh, h.face, fr.w)) {
        if (at > S + 0.5 && at < S + 3) hung = true;
        if (there(wall)) {
          if (!there(next)) {
            if (at - wall < 0.3) wall = kFar, in = true;  // (a crack, no way through)
            else next = at;
          } else if (there(end) && !there(then)) then = at;
        } else if (!in) ent = at;
        in = true;
      } else {
        const bool was = in || n == 0;
        if (there(next) && !there(end)) end = at;
        if (n == 0 && !in) ent = S - 5;
        in = false;
        if (was && ent <= S + 0.5) solidTo = at;
        if (at > S + 0.5 && at < S + 3 && ent < S + 0.5) hung = true;
        if (there(ent) && !there(wall) && at > S + 0.3 && ent < S + 2.6) wall = at;
      }
      at += 1e-4;
    }
    if (in && ent <= S + 0.5) solidTo = S + 14;
    w.wall[q] = (float)wall, w.next[q] = (float)next, far[q] = (float)end, after[q] = (float)then;
    gap[q] = !there(wall) && edge[q] < 1;
    full[q] = solidTo > S + 3;
    near2[q] = hung || full[q];
  });
  seePast(g, w, far, after);
  stopPoint();
  {
    size_t all = 0, open = 0, solid = 0, clear = 0;
    for (size_t q = 0; q < N; ++q)
      if (edge[q] < -0.3) ++all, open += gap[q], solid += full[q], clear += !near2[q];
    w.open = all ? double(open) / all : 0, w.solid = all ? double(solid) / all : 0, w.clear = all ? double(clear) / all : 1;
  }
  w.opening = w.outline;
  if (w.open > 0.3) {
    std::vector<size_t> sizes, in;
    const std::vector<int> of = pieces(g, gap, sizes);
    in.assign(sizes.size() + 1, 0);
    for (size_t q = 0; q < N; ++q)
      if (edge[q] < 0) ++in[of[q]];
    in[0] = 0;
    const int best = int(std::max_element(in.begin(), in.end()) - in.begin());
    for (size_t q = 0; q < N; ++q) gap[q] = of[q] == best;
    fillHoles(g, gap);
    const Polygons p = contour(g, signedDistance(g, gap, 1.3 * g.g), 0);
    if (!p.empty()) w.opening = largest(CrossSection(p).Simplify(0.008)).ToPolygons();
  }
  if (w.opening.empty()) w.opening = w.outline;
  w.side.resize(N);
  parallelFor(size_t(0), N, [&](size_t q) { w.side[q] = std::fabs(edge[q]) > 4 ? edge[q] : (float)edgeDistance(w.opening, g.x(int(q % g.nx)), g.y(int(q / g.nx))); });
  // The wall, from the opening's edge outwards, carried on where there is none.
  Mask ok(N);
  for (size_t q = 0; q < N; ++q) ok[q] = there(w.wall[q]) && w.side[q] > 0.03;
  std::vector<uint32_t> from;
  distanceTo(g, ok, &from);
  const bool any = std::any_of(ok.begin(), ok.end(), [](uint8_t v) { return v; });
  w.back.resize(N);
  for (size_t q = 0; q < N; ++q) w.back[q] = any ? (float)std::min<double>(w.wall[from[q]], w.skin[q] + 4) : float(w.skin[q] + car.wall * w.lean[q]);
  soften(g, w.back, 1.5 * g.g);
  std::vector<double> t;
  for (size_t q = 0; q < N; ++q)
    if (there(w.wall[q]) && w.side[q] > 0.3 && w.side[q] < 1.5) t.push_back((w.wall[q] - w.skin[q]) / w.lean[q]);
  if (t.empty()) t.push_back(car.wall);
  w.wallAt[0] = shareOf(t, 0.02), w.wallAt[1] = shareOf(t, 0.5), w.wallAt[2] = shareOf(t, 0.98);
  w.uneven = shareOf(t, 0.95) - shareOf(t, 0.05);
  w.thickWall = w.wallAt[1];
  const auto lift = [&](const Polygons& p, double step) {
    std::vector<V3> out;
    for (const vec2& q : spaced(p[0], step)) out.push_back(w.on(q.x, q.y, w.s.depth(q.x, q.y)));
    return out;
  };
  w.rim = lift(w.opening, 0.4), w.line = lift(w.outline, 0.4);
}

// Openings no window was drawn for: seen from inside, looking straight up from the cut line and from
// lower down, sky with body all round it.
json forgotten(const Car& car, const std::vector<std::vector<V3>>& lamps, const std::array<double, 2>& line) {
  json said = json::array();
  if (car.wins.empty()) return said;
  const double* lo = car.lo;
  const double* hi = car.hi;
  const double wide = hi[1] - lo[1];
  const auto trim = [&](double x) { return line[0] + (line[1] - line[0]) * (x - lo[0]) / (hi[0] - lo[0]); };
  Grid g;
  g.g = std::max(0.3, wide / 120), g.x0 = lo[0] - 2 * g.g, g.y0 = lo[1] - 2 * g.g;
  g.nx = int((hi[0] - lo[0]) / g.g) + 5, g.ny = int(wide / g.g) + 5;
  std::vector<Polygons> drawn;
  const auto draw = [&](const std::vector<V3>& pts) {
    SimplePolygon r;
    for (const V3& q : pts) r.push_back({q[0], q[1]});
    if (r.size() > 2) drawn.push_back(ccw(r));
  };
  for (const Win& w : car.wins) draw(w.points);
  for (const auto& l : lamps) draw(l);
  Mask known(g.size(), 0), found(g.size(), 0), above;
  parallelFor(size_t(0), known.size(), [&](size_t c) {
    for (const Polygons& r : drawn)
      if (edgeDistance(r, g.x(int(c % g.nx)), g.y(int(c / g.nx))) < 2 * g.g) known[c] = 1;
  });
  for (double down = 0; down < wide; down += wide / 15) {
    if (std::min(trim(lo[0]), trim(hi[0])) - down < lo[2] + 1 && down > 0) break;
    Mask sky(g.size(), 0);
    parallelFor(size_t(0), sky.size(), [&](size_t c) {
      const double x = g.x(int(c % g.nx));
      sky[c] = !known[c] && !car.cast->anyHit({x, g.y(int(c / g.nx)), trim(x) - down}, {0, 0, 1});
    });
    // (what joins up with the open air round the car is no opening)
    std::vector<size_t> sizes;
    const std::vector<int> of = pieces(g, sky, sizes);
    std::vector<uint8_t> air(sizes.size() + 1, 0);
    for (int i = 0; i < g.nx; ++i) air[of[g.at(i, 0)]] = air[of[g.at(i, g.ny - 1)]] = 1;
    for (int j = 0; j < g.ny; ++j) air[of[g.at(0, j)]] = air[of[g.at(g.nx - 1, j)]] = 1;
    for (size_t c = 0; c < sky.size(); ++c) sky[c] = of[c] && !air[of[c]];
    // (at two heights: a dished boot lid is sky from just above it, but not from under it)
    if (!above.empty())
      for (size_t c = 0; c < sky.size(); ++c) found[c] |= sky[c] && above[c];
    above.swap(sky);
  }
  double front = kFar, back = -kFar;
  for (const Win& w : car.wins) front = std::min(front, (w.lo[0] + w.hi[0]) / 2), back = std::max(back, (w.lo[0] + w.hi[0]) / 2);
  std::vector<size_t> sizes;
  const std::vector<int> of = pieces(g, found, sizes);
  struct Sum { double x = 0, y = 0; size_t n = 0, core = 0; };
  std::vector<Sum> sums(sizes.size() + 1);
  for (size_t c = 0; c < found.size(); ++c) {
    if (!of[c]) continue;
    Sum& s = sums[of[c]];
    const int i = int(c % g.nx), j = int(c / g.nx);
    s.x += g.x(i), s.y += g.y(j), ++s.n;
    if (i > 1 && j > 1 && i < g.nx - 2 && j < g.ny - 2) s.core += found[c - 2] && found[c + 2] && found[c - size_t(2) * g.nx] && found[c + size_t(2) * g.nx];
  }
  for (size_t k = 1; k < sums.size(); ++k) {
    const Sum& s = sums[k];
    // (only what is wide enough to be a window: no slits)
    if (s.core * g.g * g.g < wide * wide / 300) continue;
    const double x = s.x / s.n, y = s.y / s.n, off = y - (lo[1] + hi[1]) / 2;
    const RayCaster::Hit up = car.cast->firstHit({x, y, hi[2] + 5}, {0, 0, -1});
    said.push_back({{"where", std::fabs(off) > wide / 4 ? (off < 0 ? "left" : "right") : x > back ? "rear" : x < front ? "front" : "top"}, {"at", {x, y, up.face >= 0 ? std::max(hi[2] + 5 - up.t, trim(x)) : trim(x)}}, {"area", s.n * g.g * g.g}});
  }
  return said;
}

}  // namespace

// ------------------------------------------------------------ shared
std::string hashOf(const Mesh& m, const std::string& params) {
  uint64_t h = 1469598103934665603ull;
  const auto eat = [&](const void* p, size_t n) {
    const auto* b = static_cast<const unsigned char*>(p);
    uint64_t v;
    for (; n >= 8; b += 8, n -= 8) std::memcpy(&v, b, 8), h = (h ^ v) * 1099511628211ull, h ^= h >> 29;
    for (; n; ++b, --n) h = (h ^ *b) * 1099511628211ull;
  };
  eat(m.pos.data(), m.pos.size() * 4), eat(m.idx.data(), m.idx.size() * 4), eat(params.data(), params.size());
  char s[24];
  std::snprintf(s, sizeof s, "%016llx", (unsigned long long)h);
  return s;
}
void Said::lap(const char* what) {
  const auto now = std::chrono::steady_clock::now();
  ms[what] = std::round(std::chrono::duration<double, std::milli>(now - since).count());
  since = now;
}
void Said::again(const std::string& s) {
  std::lock_guard<std::mutex> hold(lock);
  if (!s.empty() && std::find(reused.begin(), reused.end(), s) == reused.end()) reused.push_back(s);
}
void Said::close(json& v) {
  ms["all"] = std::round(std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - start).count());
  v["warnings"] = warnings, v["ms"] = ms, v["reused"] = reused;
}

const Win* Car::find(const std::string& key) const {
  const int i = indexOf(key);
  return i < 0 ? nullptr : &wins[i];
}
int Car::indexOf(const std::string& key) const {
  for (size_t i = 0; i < wins.size(); ++i)
    if (wins[i].key == key) return int(i);
  return -1;
}
const Manifold& Car::solid() {
  std::call_once(solidOnce, [&] { solid_ = solidOf(mesh); });
  return solid_;
}

namespace {
// The most each size may be, as in the page (geometry/glass.ts): far beyond it the maps no longer fit in memory.
void checkSizes(const json& p) {
  static const std::pair<const char*, double> most[] = {{"sheet", 3}, {"room", 3}, {"glueWarn", 10}, {"forward", 5}, {"flatLimit", 5}, {"skirt", 60}, {"plate", 30}, {"border", 50}, {"thick", 10}, {"apart", 10}, {"template", 10}, {"play", 3}, {"gap", 3}, {"glue", 20}, {"air", 10}};
  const auto look = [](const char* name, const json& v, double hi) {
    if (v.is_number() && !(std::fabs(v.get<double>()) <= hi)) throw StepError(std::string("The size of the glass called ") + name + " is too large: " + std::to_string(int(hi)) + " mm is the most.");
  };
  for (const auto& [name, hi] : most) {
    if (!p.contains(name)) continue;
    if (p[name].is_object())
      for (const json& v : p[name]) look(name, v, hi);
    else look(name, p[name], hi);
  }
}
}  // namespace
std::shared_ptr<Car> carOf(const json& params) {
  checkSizes(params);
  const std::string id = params.value("car", std::string());
  for (auto it = cars.begin(); it != cars.end(); ++it)
    if ((*it)->id == id) {
      cars.splice(cars.begin(), cars, it);
      return cars.front();
    }
  return nullptr;
}
QueryOut gone() { return {{{"gone", true}}, {}}; }

double sizeOf(const json& p, const char* name, double otherwise) { return p.contains(name) && p[name].is_number() ? p[name].get<double>() : otherwise; }
double sizeOf(const json& p, const char* group, const char* one, double otherwise) {
  if (!p.contains(group)) return otherwise;
  return p[group].is_number() ? p[group].get<double>() : p[group].is_object() ? sizeOf(p[group], one, otherwise) : otherwise;
}
std::string keyOf(std::initializer_list<double> v) {
  std::string s;
  char b[32];
  for (const double x : v) std::snprintf(b, sizeof b, "%.5g ", x), s += b;
  return s;
}
double shareOf(std::vector<double>& v, double q) {
  if (v.empty()) return 0;
  std::sort(v.begin(), v.end());
  return v[size_t(std::clamp(q, 0.0, 1.0) * (v.size() - 1) + 0.5)];
}
json at3(const V3& p) { return {p[0], p[1], p[2]}; }
json lineOf(const std::vector<V3>& pts) {
  json l = json::array();
  for (const V3& p : pts) l.push_back({std::round(p[0] * 1000) / 1000, std::round(p[1] * 1000) / 1000, std::round(p[2] * 1000) / 1000});
  return l;
}

std::vector<int> chosen(const Car& car, const json& params) {
  std::vector<int> out;
  const bool all = !params.contains("keys") || !params["keys"].is_array();
  for (size_t i = 0; i < car.wins.size(); ++i)
    if (all || std::any_of(params["keys"].begin(), params["keys"].end(), [&](const json& k) { return k == car.wins[i].key; })) out.push_back(int(i));
  return out;
}

json depthOf(const Win& w, const Mesh& glass) {
  if (glass.idx.empty()) return nullptr;
  const RayCaster cast(glass.pos, glass.idx);
  double lo[2] = {1e9, 1e9}, hi[2] = {-1e9, -1e9};
  for (const vec2& q : w.opening[0]) lo[0] = std::min(lo[0], q.x), lo[1] = std::min(lo[1], q.y), hi[0] = std::max(hi[0], q.x), hi[1] = std::max(hi[1], q.y);
  constexpr int n = 50;
  std::vector<double> d(n * n, 1e9), got;
  const double out = w.kind == "top" ? w.thick + 2 : 2;
  parallelFor(0, n * n, [&](int c) {
    const double x = lo[0] + (hi[0] - lo[0]) * (c % n + 0.5) / n, y = lo[1] + (hi[1] - lo[1]) * (c / n + 0.5) / n;
    if (edgeDistance(w.opening, x, y) > -0.3) return;
    const V3 q = w.s.inward(x, y);
    const Frame& f = w.s.fr;
    V3 dir, p = w.on(x, y, w.s.depth(x, y));
    for (int k = 0; k < 3; ++k) dir[k] = q[0] * f.u[k] + q[1] * f.v[k] + q[2] * f.w[k], p[k] -= out * dir[k];
    const double t = cast.first(p, dir);
    if (t < out + 12) d[c] = t - out;
  });
  for (const double v : d)
    if (v < 1e8) got.push_back(v);
  if (got.empty()) return nullptr;
  return {{"p5", shareOf(got, 0.05)}, {"median", shareOf(got, 0.5)}, {"p95", shareOf(got, 0.95)}};
}

Between::Between(const Car& car, int self) {
  const auto of = [&](const Win& w) {
    Curtain c{w.rim, w.s.fr.w, {1e9, 1e9, 1e9}, {-1e9, -1e9, -1e9}};
    for (const V3& p : w.rim)
      for (int k = 0; k < 3; ++k) c.lo[k] = std::min({c.lo[k], p[k], p[k] + 6 * c.w[k]}), c.hi[k] = std::max({c.hi[k], p[k], p[k] + 6 * c.w[k]});
    return c;
  };
  own_ = of(car.wins[self]);
  for (size_t i = 0; i < car.wins.size(); ++i) {
    if (int(i) == self) continue;
    Curtain c = of(car.wins[i]);
    bool close = true;
    for (int k = 0; k < 3; ++k) close = close && c.lo[k] < own_.hi[k] + 10 && c.hi[k] > own_.lo[k] - 10;
    if (close) others_.push_back(std::move(c));
  }
}
// The way to the opening's edge, drawn 6 mm into the car: the same for whoever asks, so two pieces that
// each keep `apart` nearer to their own cannot come closer than that to each other.
double Between::Curtain::at(const V3& p) const {
  double best = 1e18;
  for (size_t i = 0; i < rim.size(); ++i) {
    // (the edge's piece and its way in: a flat strip)
    const V3 &a = rim[i], &b = rim[(i + 1) % rim.size()];
    const V3 e = less(b, a), q = less(p, a);
    const double ee = dot(e, e), ew = dot(e, w), qe = dot(q, e), qw = dot(q, w), det = ee - ew * ew;
    double s = det > 1e-12 ? std::clamp((qe - qw * ew) / det, 0.0, 1.0) : 0, t = std::clamp(qw - s * ew, 0.0, 6.0);
    s = ee > 0 ? std::clamp((qe - t * ew) / ee, 0.0, 1.0) : 0, t = std::clamp(qw - s * ew, 0.0, 6.0);
    double d = 0;
    for (int k = 0; k < 3; ++k) {
      const double v = q[k] - s * e[k] - t * w[k];
      d += v * v;
    }
    best = std::min(best, d);
  }
  return std::sqrt(best);
}
double Between::at(const V3& p) const {
  const double own = own_.at(p);
  double other = 1e9;
  for (const Curtain& c : others_) {
    double out = 0;
    for (int k = 0; k < 3; ++k) out = std::max({out, c.lo[k] - p[k], p[k] - c.hi[k]});
    // (well out of the way: no need to know how far)
    if (out < std::min(other, own + 2)) other = std::min(other, c.at(p));
  }
  return other > 1e8 ? 1e9 : other - own;
}

// Under every edge point, and as high as it goes: the buck stands on a flat plate, so what counts most
// is the line's low end. It may slope a little when that costs no height; with windows at one end only
// it lies level.
std::array<double, 2> ownLine(const Car& car, const std::vector<int>& keys, double glue) {
  double x0 = kFar, x1 = -kFar;
  bool front = false, back = false;
  for (const int k : keys) {
    const Win& w = car.wins[k];
    x0 = std::min(x0, w.lo[0]), x1 = std::max(x1, w.hi[0]), ((w.lo[0] + w.hi[0]) / 2 < (car.lo[0] + car.hi[0]) / 2 ? front : back) = true;
  }
  const double mid = (x0 + x1) / 2;
  const auto under = [&](double slope) {
    double z = kFar;
    for (const int k : keys)
      for (const V3& q : car.wins[k].line) z = std::min(z, q[2] - slope * (q[0] - mid));
    return z;
  };
  double slope = 0;
  if (front && back) {
    double a = -0.15, b = 0.15;
    const auto worth = [&](double s) { return under(s) - 0.75 * std::fabs(s) * (x1 - x0) / 2; };
    for (int k = 0; k < 40; ++k) {
      const double c = a + (b - a) / 3, d = b - (b - a) / 3;
      const bool up = worth(c) < worth(d);
      (up ? a : b) = up ? c : d;
    }
    slope = (a + b) / 2;
    if (std::fabs(slope) < 1e-4) slope = 0;
  }
  const double at = under(slope) - glue;
  return {at + slope * (car.lo[0] - mid), at + slope * (car.hi[0] - mid)};
}

Heights giveWay(const Car& car, const Grid& g, double clear, const std::function<bool(size_t)>& ok, const std::function<V3(size_t)>& at, const Heights* steep) {
  Heights by(g.size(), 0);
  parallelFor(size_t(0), by.size(), [&](size_t c) {
    if (!ok(c)) return;
    const int i = int(c % g.nx), j = int(c / g.nx);
    const auto look = [&](const V3& p) {
      const auto h = car.near3->closestPointToPoint({p[0], p[1], p[2]}, clear);
      if (!h) return;
      double k = 1;
      if (steep && i && j && i < g.nx - 1 && j < g.ny - 1) {
        const Heights& m = *steep;
        const auto rise = [&](size_t a, size_t b) { return there(m[a]) && there(m[b]) ? (m[b] - m[a]) / (2 * g.g) : 0.0; };
        const double a = rise(c - 1, c + 1), b = rise(c - g.nx, c + g.nx);
        // (what lies on its other side, a dashboard under it, is not come free of by going down)
        if (h->point[2] - p[2] - a * (h->point[0] - p[0]) - b * (h->point[1] - p[1]) < 0) return;
        k = std::min(8.0, std::sqrt(1 + a * a + b * b));
      }
      by[c] = std::max(by[c], float(k * std::max(0.0, clear - h->distance)));
    };
    const V3 p = at(c);
    look(p);
    if (!steep) return;
    // (down a steep side the next cell is far off: the side between them counts as well)
    for (const auto& [di, dj] : {std::pair{1, 0}, {-1, 0}, {0, 1}, {0, -1}}) {
      if (i + di < 0 || j + dj < 0 || i + di >= g.nx || j + dj >= g.ny) continue;
      const size_t o = c + di + std::ptrdiff_t(dj) * g.nx;
      if (!there((*steep)[o]) || !((*steep)[c] - (*steep)[o] > 0.15)) continue;
      const V3 q = at(o);
      const int n = std::min(40, int(std::ceil((p[2] - q[2]) / 0.12)));
      for (int s = 1; s < n; ++s) look({p[0] + (q[0] - p[0]) * s / n, p[1] + (q[1] - p[1]) * s / n, p[2] + (q[2] - p[2]) * s / n});
    }
  });
  Heights wide(g.size());
  const int n = std::max(1, int(0.4 / g.g));
  for (int pass = 0; pass < 2; ++pass) {
    parallelFor(0, g.ny, [&](int j) {
      for (int i = 0; i < g.nx; ++i) {
        float m = 0;
        for (int d = -n; d <= n; ++d) m = std::max(m, by[pass ? g.at(i, std::clamp(j + d, 0, g.ny - 1)) : g.at(std::clamp(i + d, 0, g.nx - 1), j)]);
        wide[g.at(i, j)] = m;
      }
    });
    by.swap(wide);
  }
  soften(g, by, 0.15);
  return by;
}

void put(QueryOut& out, const std::string& piece, const char* what, const Mesh& m) {
  if (!out.value.contains("meshes")) out.value["meshes"] = json::array();
  out.value["meshes"].push_back({{"piece", piece}, {"what", what}, {"tri", m.idx.size() / 3}});
  out.buffers.push_back(bufferOf(m.pos));
  out.buffers.push_back(bufferOf(m.idx));
}

}  // namespace glass

using namespace glass;

QueryOut glassCar(const Mesh& mesh, const nlohmann::json& params) {
  if (mesh.idx.empty()) throw StepError("The body is empty: an earlier step left nothing.");
  const Stoppable yes;
  Said said;
  const std::string id = hashOf(mesh, params.dump());
  json ask{{"car", id}};
  std::shared_ptr<Car> car = carOf(ask);
  if (car) {
    said.again("fit");
  } else {
    car = std::make_shared<Car>();
    car->id = id, car->mesh = mesh, car->wall = std::max(0.2, sizeOf(params, "wall", 1));
    parallelFor(0, 2, [&](int k) {
      if (k) car->near3 = std::make_unique<MeshBVH>(car->mesh.pos, car->mesh.idx);
      else car->cast = std::make_unique<RayCaster>(car->mesh.pos, car->mesh.idx);
    });
    const Bounds b = boundsOf(mesh.pos);
    for (int k = 0; k < 3; ++k) car->lo[k] = b.min[k], car->hi[k] = b.max[k];
    said.lap("tree");
    for (const auto& w : params.value("windows", json::array())) {
      Win n;
      n.key = w.at("key").get<std::string>(), n.id = w.value("id", n.key.substr(0, n.key.rfind(':')));
      if (w.contains("pair") && w["pair"].is_string()) n.pair = w["pair"].get<std::string>();
      n.role = w.value("role", std::string()), n.name = w.value("name", std::string("Window")), n.label = w.value("label", std::string());
      n.kind = w.value("kind", std::string("inside"));
      n.thick = sizeOf(w, "thick", 1), n.setback = std::max(0.0, sizeOf(w, "setback", 0)), n.overlap = std::max(0.0, sizeOf(w, "overlap", 0));
      n.points = pointsOf(w.at("points"));
      if (car->find(n.key)) throw StepError("The window " + n.key + " is there twice.");
      stopPoint();
      car->unread.push_back(n.key);
      if (n.points.size() < 3) continue;
      n.normal = {w.at("normal").at(0).get<double>(), w["normal"].at(1).get<double>(), w["normal"].at(2).get<double>()};
      const glass::Frame fr = frameOf(n.points, n.normal);
      SimplePolygon ring;
      for (const V3& q : n.points) ring.push_back(fr.flat(q));
      n.outline = oneRing(CrossSection(ccw(ring))).ToPolygons();
      if (n.outline.empty() || std::fabs(CrossSection(n.outline).Area()) < 0.5) continue;
      if (w.contains("curve")) n.glass = pointsOf(w["curve"]);
      n.s = fitGlass(car->mesh, *car->cast, fr, edgeOf(fr, n.points, n.glass), n.outline);
      n.s.follow(n.glass);
      for (int k = 0; k < 3; ++k) n.lo[k] = kFar, n.hi[k] = -kFar;
      for (const V3& q : n.points)
        for (int k = 0; k < 3; ++k) n.lo[k] = std::min(n.lo[k], q[k]), n.hi[k] = std::max(n.hi[k], q[k]);
      car->unread.pop_back();
      car->wins.push_back(std::move(n));
    }
    stopPoint();
    said.lap("surface");
    parallelFor(size_t(0), car->wins.size(), [&](size_t k) { mapOf(*car, car->wins[k]); }, tbb::simple_partitioner());
    for (Win& w : car->wins) {
      w.area = CrossSection(w.opening).Area();
      // Its size: across the car or along it, and up its own slope.
      const V3 &u = w.s.fr.u, &v = w.s.fr.v;
      V3 up{0, 0, 1};
      const double a = dot(up, w.s.fr.w);
      for (int k = 0; k < 3; ++k) up[k] -= a * w.s.fr.w[k];
      double l = std::sqrt(dot(up, up));
      if (l < 0.05) up = {1, 0, 0}, l = 1;
      vec2 e{dot(up, u) / l, dot(up, v) / l};
      const double el = std::max(1e-9, std::hypot(e.x, e.y));
      e = e / el;
      double p0 = 1e9, p1 = -1e9, q0 = 1e9, q1 = -1e9;
      for (const vec2& q : w.opening[0]) {
        const double p = q.x * e.y - q.y * e.x, r = q.x * e.x + q.y * e.y;
        p0 = std::min(p0, p), p1 = std::max(p1, p), q0 = std::min(q0, r), q1 = std::max(q1, r);
      }
      w.size[0] = p1 - p0, w.size[1] = q1 - q0;
    }
    said.lap("maps");
    // Pairs: as told, else the same role, mirrored and alike.
    for (Win& a : car->wins) {
      if (!a.pair.empty()) {
        if (!car->find(a.pair)) a.pair.clear();
        continue;
      }
      if (a.sideOf() == 'C') continue;
      for (Win& b : car->wins) {
        if (&a == &b || !b.pair.empty() || a.role != b.role || a.sideOf() == b.sideOf() || b.sideOf() == 'C') continue;
        double off = 0;
        for (int k = 0; k < 3; ++k) {
          const double p = (a.lo[k] + a.hi[k]) / 2, q = (b.lo[k] + b.hi[k]) / 2;
          off += k == 1 ? (p + q - car->lo[1] - car->hi[1]) * (p + q - car->lo[1] - car->hi[1]) : (p - q) * (p - q);
        }
        if (std::sqrt(off) < 3 && std::fabs(a.area - b.area) < 0.15 * std::max(a.area, b.area)) {
          a.pair = b.key, b.pair = a.key;
          break;
        }
      }
    }
    std::list<std::shared_ptr<Car>>& all = cars;
    all.push_front(car);
    while (all.size() > 2) all.pop_back();
  }

  QueryOut out;
  json windows = json::array();
  const double slim = sizeOf(params, "pillarWarn", 2);
  bool hollow = car->wins.empty();
  for (const Win& w : car->wins) {
    stopPoint();
    json pillars = json::array();
    for (const Win& o : car->wins) {
      if (&o == &w) continue;
      double d = 1e9;
      for (const V3& p : w.rim)
        for (const V3& q : o.rim) d = std::min(d, far3(p, q));
      if (d < 9) {
        pillars.push_back({{"to", o.key}, {"width", d}});
        if (d < slim && w.key < o.key) said.warnings.push_back({{"code", "pillar"}, {"keys", {w.key, o.key}}, {"width", d}});
      }
    }
    if (w.solid < 0.5) hollow = true;
    if (w.solid > 0.5) said.warnings.push_back({{"code", "solid"}, {"keys", {w.key}}});
    else if (w.open < 0.3 && w.inside()) said.warnings.push_back({{"code", "no-hole"}, {"keys", {w.key}}});
    else if (w.clear < 0.9) said.warnings.push_back({{"code", "behind"}, {"keys", {w.key}}, {"clear", w.clear}});
    V3 mid{0, 0, 0};
    for (const V3& p : w.rim)
      for (int k = 0; k < 3; ++k) mid[k] += p[k] / w.rim.size();
    windows.push_back({{"key", w.key}, {"pair", w.pair.empty() ? json() : json(w.pair)}, {"middle", at3(mid)}, {"normal", {-w.s.fr.w[0], -w.s.fr.w[1], -w.s.fr.w[2]}},
                       {"area", w.area}, {"size", {w.size[0], w.size[1]}}, {"open", w.open}, {"solid", w.solid},
                       {"wall", {{"least", w.wallAt[0]}, {"median", w.wallAt[1]}, {"most", w.wallAt[2]}}}, {"uneven", w.uneven}, {"pillars", pillars}, {"clear", w.clear}, {"line", lineOf(w.line)}});
  }
  if (!car->unread.empty()) said.warnings.push_back({{"code", "unread"}, {"keys", car->unread}});
  json lost = json::array();
  if (!car->wins.empty()) {
    std::vector<std::vector<V3>> lamps;
    for (const auto& l : params.value("lamps", json::array())) lamps.push_back(pointsOf(l));
    std::vector<int> all(car->wins.size());
    for (size_t i = 0; i < all.size(); ++i) all[i] = int(i);
    lost = forgotten(*car, lamps, ownLine(*car, all, 3));
    for (const auto& f : lost) said.warnings.push_back({{"code", "forgotten"}, {"where", f["where"]}, {"at", f["at"]}, {"area", f["area"]}});
  }
  said.lap("round");
  out.value = {{"car", car->id}, {"hollow", hollow}, {"skin", {{"lo", at3({car->lo[0], car->lo[1], car->lo[2]})}, {"hi", at3({car->hi[0], car->hi[1], car->hi[2]})}}}, {"windows", windows}, {"forgotten", lost}};
  said.close(out.value);
  return out;
}

// The model's own glass inside an outline: spots on it. Empty where the model has a hole.
QueryOut glassCurve(const Mesh& mesh, const nlohmann::json& params) {
  const Stoppable yes;
  Said said;
  const RayCaster cast(mesh.pos, mesh.idx);
  json curves = json::object();
  for (const auto& w : params.value("windows", json::array())) {
    const std::vector<V3> pts = pointsOf(w.at("points"));
    json got = json::array();
    if (pts.size() >= 3) {
      const glass::Frame fr = frameOf(pts, {w.at("normal").at(0).get<double>(), w["normal"].at(1).get<double>(), w["normal"].at(2).get<double>()});
      SimplePolygon ring;
      double lo[2] = {1e9, 1e9}, hi[2] = {-1e9, -1e9}, M[3][4] = {};
      for (const V3& p : pts) {
        const vec2 q = fr.flat(p);
        ring.push_back(q);
        lo[0] = std::min(lo[0], q.x), lo[1] = std::min(lo[1], q.y), hi[0] = std::max(hi[0], q.x), hi[1] = std::max(hi[1], q.y);
        const double r[4] = {1, q.x, q.y, fr.depth(p)};
        for (int a = 0; a < 3; ++a)
          for (int b = 0; b < 4; ++b) M[a][b] += r[a] * r[b];
      }
      for (int c = 0; c < 3; ++c) {  // the plane through its edge
        int p = c;
        for (int r = c + 1; r < 3; ++r)
          if (std::fabs(M[r][c]) > std::fabs(M[p][c])) p = r;
        std::swap(M[c], M[p]);
        if (std::fabs(M[c][c]) < 1e-12) continue;
        for (int r = 0; r < 3; ++r)
          if (r != c)
            for (int b = 3; b >= c; --b) M[r][b] -= M[r][c] / M[c][c] * M[c][b];
      }
      const auto plane = [&](double x, double y) { return (M[0][0] ? M[0][3] / M[0][0] : 0) + (M[1][1] ? M[1][3] / M[1][1] : 0) * x + (M[2][2] ? M[2][3] / M[2][2] : 0) * y; };
      const Polygons poly = ccw(ring);
      constexpr int n = 28;
      const double reach = 0.2 * std::max(hi[0] - lo[0], hi[1] - lo[1]) + 1;
      std::vector<V3> spot(n * n);
      std::vector<uint8_t> hit(n * n, 0);
      parallelFor(0, n * n, [&](int c) {
        const double x = lo[0] + (hi[0] - lo[0]) * (c / n + 0.5) / n, y = lo[1] + (hi[1] - lo[1]) * (c % n + 0.5) / n;
        if (!(edgeDistance(poly, x, y) < 0)) return;
        const double from = plane(x, y) - reach, t = cast.first(fr.at(x, y, from), fr.w);
        hit[c] = 1;
        if (t < 2 * reach) hit[c] = 2, spot[c] = fr.at(x, y, from + t);
      });
      size_t all = 0, on = 0;
      for (const uint8_t h : hit) all += h > 0, on += h > 1;
      if (on > 0.7 * all)
        for (int c = 0; c < n * n; ++c)
          if (hit[c] > 1) got.push_back(at3(spot[c]));
    }
    curves[w.at("key").get<std::string>()] = got;
  }
  QueryOut out;
  out.value = {{"curves", curves}};
  said.close(out.value);
  return out;
}

}  // namespace anvil
