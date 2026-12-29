// Does the glass go in from below (Glass panel)? First straight up, then with its edge pressed in
// where the body reaches in under it, then turned and slid. The glass is moved, not the body: spots
// all over the middle of its thickness, so half of that is the room it may do without.
#include <algorithm>
#include <cmath>
#include <list>
#include <queue>
#include <unordered_map>

#include <tbb/partitioner.h>

#include "glasscar.h"
#include "stopjob.h"
#undef near
#undef far

namespace anvil {
namespace glass {
using manifold::vec2;

namespace {
constexpr double kRad = 0.017453292519943295;

// The finished body in cells, and what lies straight below any spot of it.
struct Field {
  std::string id;
  Mesh mesh;
  std::unique_ptr<RayCaster> cast;
  double lo[3], hi[3], g = 0.2;
  int n[3];
  std::vector<uint8_t> in;
  bool at(const V3& p) const { return at(in, p); }
  // Exactly: the first surface above it is a way out.
  bool inside(const V3& p) const {
    const RayCaster::Hit h = cast->firstHit(p, {0, 0, 1});
    if (h.face < 0) return false;
    const uint32_t* t = &mesh.idx[size_t(h.face) * 3];
    const float *a = &mesh.pos[size_t(t[0]) * 3], *e = &mesh.pos[size_t(t[1]) * 3], *d = &mesh.pos[size_t(t[2]) * 3];
    return (double(e[0]) - a[0]) * (double(d[1]) - a[1]) - (double(e[1]) - a[1]) * (double(d[0]) - a[0]) > 0;
  }
  bool at(const std::vector<uint8_t>& m, const V3& p) const {
    const int i = int(std::lround((p[0] - lo[0]) / g)), j = int(std::lround((p[1] - lo[1]) / g)), k = int(std::lround((p[2] - lo[2]) / g));
    return i >= 0 && j >= 0 && k >= 0 && i < n[0] && j < n[1] && k < n[2] && m[(size_t(j) * n[0] + i) * n[2] + k];
  }
};
std::list<std::shared_ptr<const Field>> fields;  // the last two

std::shared_ptr<const Field> fieldOf(const Mesh& mesh, Said& said) {
  const std::string id = hashOf(mesh, "");
  for (auto it = fields.begin(); it != fields.end(); ++it)
    if ((*it)->id == id) {
      said.again("field");
      fields.splice(fields.begin(), fields, it);
      return fields.front();
    }
  auto f = std::make_shared<Field>();
  f->id = id, f->mesh = mesh;
  f->cast = std::make_unique<RayCaster>(f->mesh.pos, f->mesh.idx);
  const Bounds b = boundsOf(mesh.pos);
  double all = 1;
  for (int k = 0; k < 3; ++k) all *= b.max[k] - b.min[k] + 1;
  f->g = std::max(0.2, std::cbrt(all / 1.2e8));
  for (int k = 0; k < 3; ++k) f->lo[k] = b.min[k] - f->g, f->hi[k] = b.max[k], f->n[k] = int((b.max[k] - b.min[k]) / f->g) + 3;
  f->in.assign(size_t(f->n[0]) * f->n[1] * f->n[2], 0);
  parallelFor(0, f->n[0] * f->n[1], [&](int c) {
    // (a hair off the cell's middle, so no ray runs along an edge of the mesh)
    const double x = f->lo[0] + (c % f->n[0]) * f->g + 0.0131, y = f->lo[1] + (c / f->n[0]) * f->g + 0.0077;
    double z = f->lo[2] - 1, from = 0;
    bool in = false;
    for (int turn = 0; turn < 64; ++turn) {
      const RayCaster::Hit h = f->cast->firstHit({x, y, z}, {0, 0, 1});
      if (h.face < 0) break;
      z += h.t;
      const uint32_t* t = &f->mesh.idx[size_t(h.face) * 3];
      const float *a = &f->mesh.pos[size_t(t[0]) * 3], *e = &f->mesh.pos[size_t(t[1]) * 3], *d = &f->mesh.pos[size_t(t[2]) * 3];
      const bool up = (double(e[0]) - a[0]) * (double(d[1]) - a[1]) - (double(e[1]) - a[1]) * (double(d[0]) - a[0]) > 0;
      if (!up && !in) in = true, from = z;
      else if (up && in) {
        in = false;
        const int k0 = std::max(0, int(std::ceil((from - f->lo[2]) / f->g))), k1 = std::min(f->n[2] - 1, int(std::floor((z - f->lo[2]) / f->g)));
        for (int k = k0; k <= k1; ++k) f->in[size_t(c) * f->n[2] + k] = 1;
        // (thinner than a cell is there all the same)
        if (k1 < k0) f->in[size_t(c) * f->n[2] + std::clamp(int(std::lround((from + z) / 2 / f->g - f->lo[2] / f->g)), 0, f->n[2] - 1)] = 1;
      }
      z += 1e-4;
    }
  });
  fields.push_front(f);
  while (fields.size() > 2) fields.pop_back();
  return f;
}

struct Spot {
  V3 p;
  double edge;  // mm in from its edge: seen from above for the cabin's glass, else over the glass
};

std::vector<Spot> spotsOf(const Car& car, const Piece& piece, double every) {
  const Mesh& m = piece.glass;
  const RayCaster cast(m.pos, m.idx);
  const bool cabin = piece.name == "cabin";
  const V3 out = cabin ? V3{0, 0, 1} : V3{-car.wins[piece.windows[0]].s.fr.w[0], -car.wins[piece.windows[0]].s.fr.w[1], -car.wins[piece.windows[0]].s.fr.w[2]};
  std::vector<Spot> all;
  // One spot in each little cube its outer face runs through.
  std::unordered_map<uint64_t, uint32_t> seen;
  for (size_t f = 0; f < m.idx.size(); f += 3) {
    V3 p[3];
    for (int c = 0; c < 3; ++c)
      for (int k = 0; k < 3; ++k) p[c][k] = m.pos[size_t(m.idx[f + c]) * 3 + k];
    V3 e, d;
    for (int k = 0; k < 3; ++k) e[k] = p[1][k] - p[0][k], d[k] = p[2][k] - p[0][k];
    V3 n{e[1] * d[2] - e[2] * d[1], e[2] * d[0] - e[0] * d[2], e[0] * d[1] - e[1] * d[0]};
    const double l = std::sqrt(n[0] * n[0] + n[1] * n[1] + n[2] * n[2]);
    if (l < 1e-9 || (n[0] * out[0] + n[1] * out[1] + n[2] * out[2]) / l < 0.02) continue;
    const double longest = std::max({std::sqrt(e[0] * e[0] + e[1] * e[1] + e[2] * e[2]), std::sqrt(d[0] * d[0] + d[1] * d[1] + d[2] * d[2]), std::hypot(e[0] - d[0], e[1] - d[1], e[2] - d[2])});
    const int k = std::max(1, int(std::ceil(longest / (every * 0.8))));
    for (int a = 0; a < k; ++a)
      for (int b = 0; a + b < k; ++b) {
        const double s = (a + 1.0 / 3) / k, t = (b + 1.0 / 3) / k;
        V3 q;
        uint64_t key = 0;
        for (int c = 0; c < 3; ++c) q[c] = p[0][c] + s * e[c] + t * d[c], key = key << 21 | (uint64_t(std::floor(q[c] / every) + 500000) & 0x1fffff);
        if (!seen.emplace(key, 1).second) continue;
        const V3 in{-n[0] / l, -n[1] / l, -n[2] / l};
        const double thick = cast.first({q[0] + 1e-3 * in[0], q[1] + 1e-3 * in[1], q[2] + 1e-3 * in[2]}, in);
        const double half = std::min(0.45, std::isfinite(thick) ? thick / 2 : 0.25);
        for (int c = 0; c < 3; ++c) q[c] += half * in[c];
        all.push_back({q, 1e9});
      }
  }
  parallelFor(size_t(0), all.size(), [&](size_t i) {
    for (const V3& e : piece.edge) all[i].edge = std::min(all[i].edge, cabin ? std::hypot(e[0] - all[i].p[0], e[1] - all[i].p[1]) : std::hypot(e[0] - all[i].p[0], e[1] - all[i].p[1], e[2] - all[i].p[2]));
  });
  return all;
}

struct Pose { double turn = 0, slide = 0, down = 0; };

// How the glass may move: turned about a level line along it, slid along the car or into it, and down.
struct Way {
  V3 mid, axis, along;
  V3 moved(const V3& p, const Pose& q) const {
    const double c = std::cos(q.turn * kRad), s = std::sin(q.turn * kRad);
    const V3 d{p[0] - mid[0], p[1] - mid[1], p[2] - mid[2]};
    const V3 x{axis[1] * d[2] - axis[2] * d[1], axis[2] * d[0] - axis[0] * d[2], axis[0] * d[1] - axis[1] * d[0]};
    const double dot = axis[0] * d[0] + axis[1] * d[1] + axis[2] * d[2];
    V3 r;
    for (int k = 0; k < 3; ++k) r[k] = mid[k] + d[k] * c + x[k] * s + axis[k] * dot * (1 - c) + along[k] * q.slide;
    r[2] -= q.down;
    return r;
  }
  json row(const Pose& q) const {
    const V3 o = moved({0, 0, 0}, q), x = moved({1, 0, 0}, q), y = moved({0, 1, 0}, q), z = moved({0, 0, 1}, q);
    json m = json::array();
    const auto put = [&](double v) { m.push_back(std::round(v * 1e6) / 1e6 + 0.0); };
    for (int k = 0; k < 3; ++k) put(x[k] - o[k]), put(y[k] - o[k]), put(z[k] - o[k]), put(o[k]);
    return m;
  }
};

struct Search {
  const Field& f;
  const std::vector<uint8_t>& in;
  const Way& way;
  std::vector<V3> few, all;
  std::vector<double> turns, slides;
  double step = 0.5;
  std::vector<Pose> path;  // from its place out
  Pose furthest;
  size_t last = 0;
  // (one or two cells are a scrape, or the cells' own coarseness)
  bool hits(const std::vector<V3>& p, const Pose& q) {
    int n = 0;
    // (what was hit last is mostly hit again)
    const size_t from = last < p.size() ? last : 0;
    for (size_t k = 0; k < p.size(); ++k) {
      const size_t i = from + k < p.size() ? from + k : from + k - p.size();
      // (a cell is coarse: glass that lies 0.1 mm behind the wall can share one with it)
      if (const V3 at = way.moved(p[i], q); f.at(in, at) && f.inside(at) && ++n > 2) return last = i > 2 ? i - 2 : 0, true;
    }
    return false;
  }
  bool out(const Pose& q) const {
    for (const V3& p : few)
      if (way.moved(p, q)[2] > f.lo[2] - 0.5) return false;
    return true;
  }
  static std::vector<Pose> between(const Pose& a, const Pose& b) {
    const int n = std::max({1, int(std::ceil(std::hypot(b.slide - a.slide, b.down - a.down) / 0.5 - 1e-6)), int(std::ceil(std::fabs(b.turn - a.turn) / 2 - 1e-6))});
    std::vector<Pose> r;
    for (int k = 1; k <= n; ++k) r.push_back({a.turn + (b.turn - a.turn) * k / n, a.slide + (b.slide - a.slide) * k / n, a.down + (b.down - a.down) * k / n});
    return r;
  }
  bool run() {
    const int A = int(turns.size()), S = int(slides.size()), Z = int((f.hi[2] - f.lo[2] + 45) / step) + 1;
    int a0 = 0, s0 = 0;
    for (int k = 0; k < A; ++k)
      if (std::fabs(turns[k]) < std::fabs(turns[a0])) a0 = k;
    for (int k = 0; k < S; ++k)
      if (std::fabs(slides[k]) < std::fabs(slides[s0])) s0 = k;
    const auto pose = [&](int c) { return Pose{turns[c % A], slides[c / A % S], c / A / S * step}; };
    std::vector<uint8_t> free(size_t(A) * S * Z, 0);  // 1 free, 2 not
    const auto may = [&](int c) {
      if (!free[c]) free[c] = hits(few, pose(c)) ? 2 : 1;
      return free[c] == 1;
    };
    const int start = s0 * A + a0;
    if (hits(all, pose(start))) return false;
    for (int turn = 0; turn < 40; ++turn) {
      std::vector<int> from(free.size(), -1);
      std::vector<float> cost(free.size(), 1e9f);
      using Item = std::pair<float, int>;
      std::priority_queue<Item, std::vector<Item>, std::greater<Item>> todo;
      cost[start] = 0, from[start] = start, todo.push({0, start});
      int end = -1;
      double deep = -1;
      while (!todo.empty()) {
        stopPoint();
        const auto [c0, c] = todo.top();
        todo.pop();
        const int a = c % A, s = c / A % S, z = c / A / S;
        if (z * step > deep) deep = z * step, furthest = pose(c);
        if (out(pose(c))) {
          end = c;
          break;
        }
        const auto go = [&](int na, int ns, int nz, float by) {
          if (na < 0 || ns < 0 || nz < 0 || na >= A || ns >= S || nz >= Z) return;
          const int t = (nz * S + ns) * A + na;
          const float w = cost[c] + by;
          if (w >= cost[t] || !may(t)) return;
          cost[t] = w, from[t] = c, todo.push({w - 1.5f * nz, t});
        };
        (void)c0;
        go(a, s, z + 1, 1), go(a + 1, s, z, 1.2f), go(a - 1, s, z, 1.2f), go(a, s + 1, z, 1.1f), go(a, s - 1, z, 1.1f), go(a, s, z - 1, 1.5f);
      }
      if (end < 0) return false;
      std::vector<int> states;
      for (int c = end; c != start; c = from[c]) states.push_back(c);
      std::reverse(states.begin(), states.end());
      // The whole way once more, with every spot and the steps between.
      path = {pose(start)};
      bool good = true;
      for (const int c : states) {
        stopPoint();
        for (const Pose& q : between(path.back(), pose(c))) {
          if (hits(all, q)) {
            free[c] = 2, good = false;
            break;
          }
          path.push_back(q);
        }
        if (!good) break;
      }
      if (good) return true;
    }
    return false;
  }
};

struct Known { std::string id, what, name; V3 at; double r; };

json goesOf(const Car& car, const Piece& piece, const Field& f, double play, double mayBend, const std::vector<Known>& known) {
  const bool cabin = piece.name == "cabin";
  if (piece.name.rfind("print:", 0) == 0) mayBend = 0;
  json r{{"piece", piece.name}, {"how", "no"}, {"alsoTilt", false}, {"bend", 0}, {"places", json::array()}, {"turn", 0}, {"path", json::array()}, {"blocker", nullptr}, {"small", json::array()}};
  const std::vector<Spot> spots = spotsOf(car, piece, cabin ? 0.4 : 0.3);
  if (spots.empty()) return r;
  Way way;
  double lo[3] = {kFar, kFar, kFar}, hi[3] = {-kFar, -kFar, -kFar};
  for (const Spot& s : spots)
    for (int k = 0; k < 3; ++k) lo[k] = std::min(lo[k], s.p[k]), hi[k] = std::max(hi[k], s.p[k]);
  way.mid = {(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2, (lo[2] + hi[2]) / 2};
  way.axis = {0, 1, 0}, way.along = {1, 0, 0};
  if (!cabin) {
    const V3& w = car.wins[piece.windows[0]].s.fr.w;
    const double l = std::hypot(w[0], w[1]);
    if (l > 0.2) way.axis = {-w[1] / l, w[0] / l, 0}, way.along = w;
  }
  const auto blocker = [&](const std::vector<V3>& at, const char* kind) {
    double a[3] = {kFar, kFar, kFar}, b[3] = {-kFar, -kFar, -kFar};
    for (const V3& p : at)
      for (int k = 0; k < 3; ++k) a[k] = std::min(a[k], p[k]), b[k] = std::max(b[k], p[k]);
    // The middle one of them, not the middle between them: that may be thin air.
    V3 mid{0, 0, 0}, spot = at[0];
    for (const V3& p : at)
      for (int k = 0; k < 3; ++k) mid[k] += p[k] / at.size();
    for (const V3& p : at)
      if (std::hypot(p[0] - mid[0], p[1] - mid[1], p[2] - mid[2]) < std::hypot(spot[0] - mid[0], spot[1] - mid[1], spot[2] - mid[2])) spot = p;
    json j{{"kind", kind}, {"at", at3(spot)}, {"size", {b[0] - a[0], b[1] - a[1], b[2] - a[2]}}, {"area", at.size() * 0.09 * (cabin ? 16.0 / 9 : 1)}};
    const Known* best = nullptr;
    double least = 1e9;
    for (const Known& k : known)
      for (const V3& p : at)
        if (const double d = std::hypot(p[0] - k.at[0], p[1] - k.at[1]) - k.r; d < 1.5 && d < least) least = d, best = &k;
    if (best) {
      j["id"] = best->id, j["what"] = best->what, j["name"] = best->name;
      if (std::string(kind) == "body") j["kind"] = "known";
    }
    return j;
  };
  // Where it belongs: does the body run through it?
  {
    std::vector<V3> at;
    for (const Spot& s : spots)
      if (s.edge > play && f.at(s.p) && f.inside(s.p)) at.push_back(s.p);
    if (at.size() > 3) {
      r["blocker"] = blocker(at, "in-place");
      return r;
    }
  }
  // Straight down: what lies below each spot.
  std::vector<double> below(spots.size(), 1e9);
  parallelFor(size_t(0), spots.size(), [&](size_t i) { below[i] = f.cast->first(spots[i].p, {0, 0, -1}); });
  Grid g;
  g.g = 0.5, g.x0 = lo[0] - 1, g.y0 = lo[1] - 1, g.nx = int((hi[0] - lo[0] + 2) / g.g) + 2, g.ny = int((hi[1] - lo[1] + 2) / g.g) + 2;
  Mask shut(g.size(), 0), held(g.size(), 0);
  Heights in(g.size(), 0), deep(g.size(), 0);
  std::vector<V3> spotAt(g.size());
  size_t blocked = 0;
  for (size_t i = 0; i < spots.size(); ++i) {
    const size_t c = g.cell(spots[i].p[0], spots[i].p[1]);
    held[c] = 1;
    if (below[i] > 1e8) continue;
    shut[c] = 1;
    if (spots[i].edge >= in[c]) in[c] = (float)spots[i].edge, spotAt[c] = {spots[i].p[0], spots[i].p[1], spots[i].p[2] - below[i]};
  }
  size_t whole = 0;
  for (size_t c = 0; c < held.size(); ++c) whole += held[c], blocked += shut[c];
  const double covered = whole ? double(blocked) / whole : 0;
  std::vector<size_t> sizes;
  const std::vector<int> of = pieces(g, shut, sizes);
  struct Block { double reach = 0, edge = 1e9; V3 at{}; std::vector<V3> all; };
  std::vector<Block> blocks(sizes.size() + 1);
  for (size_t c = 0; c < shut.size(); ++c)
    if (of[c]) {
      Block& b = blocks[of[c]];
      if (in[c] >= b.reach) b.reach = in[c], b.at = spotAt[c];
      b.edge = std::min<double>(b.edge, in[c]), b.all.push_back(spotAt[c]);
    }
  double bend = 0;
  bool stuck = false;
  json small = json::array();
  std::vector<uint8_t> without;  // the body less the small things that stand free
  for (size_t k = 1; k < blocks.size(); ++k) {
    const Block& b = blocks[k];
    if (b.reach <= play + 1e-6) continue;
    const double area = b.all.size() * g.g * g.g;
    if (b.edge > 1 && area < 6) {
      small.push_back({{"at", at3(b.at)}, {"area", area}});
      if (without.empty()) without = f.in;
      for (const V3& p : b.all)
        for (int i = int((p[0] - f.lo[0] - 0.6) / f.g); i <= int((p[0] - f.lo[0] + 0.6) / f.g) + 1; ++i)
          for (int j = int((p[1] - f.lo[1] - 0.6) / f.g); j <= int((p[1] - f.lo[1] + 0.6) / f.g) + 1; ++j)
            if (i >= 0 && j >= 0 && i < f.n[0] && j < f.n[1]) std::fill_n(&without[(size_t(j) * f.n[0] + i) * f.n[2]], std::clamp(int((p[2] + 0.5 - f.lo[2]) / f.g), 0, f.n[2]), uint8_t(0));
      continue;
    }
    if (b.edge > 1 || b.reach > mayBend + 1e-6) stuck = true;
    bend = std::max(bend, b.reach);
    r["places"].push_back({{"at", at3(b.at)}, {"side", std::fabs(b.at[1] - (car.lo[1] + car.hi[1]) / 2) < 1 ? "C" : b.at[1] < (car.lo[1] + car.hi[1]) / 2 ? "L" : "R"}, {"in", b.reach}});
  }
  std::sort(r["places"].begin(), r["places"].end(), [](const json& a, const json& b) { return a["in"].get<double>() > b["in"].get<double>(); });
  // (most of the way shut: nothing to turn round)
  const bool floor = covered >= 0.9;
  const auto told = [&](std::vector<Pose> path) {
    // On down, to 2 mm under the body.
    double top = -kFar;
    for (const Spot& s : spots) top = std::max(top, way.moved(s.p, path.back())[2]);
    Pose end = path.back();
    end.down += std::max(0.0, top - (f.lo[2] - 2.5));
    for (const Pose& q : Search::between(path.back(), end)) path.push_back(q);
    json rows = json::array();
    double most = 0;
    for (size_t i = path.size(); i-- > 0;) rows.push_back(way.row(path[i])), most = std::max(most, std::fabs(path[i].turn));
    r["path"] = rows, r["turn"] = most;
  };
  std::unique_ptr<Search> s;
  double fine = 1;  // a window's own glass: smaller steps where the usual ones find no way
  const auto turned = [&](double press, bool all, double slide) {
    s = std::make_unique<Search>(Search{f, all ? f.in : without, way});
    if (cabin) {
      for (int a = -12; a <= 12; ++a) s->turns.push_back(a);
      for (double x = -6; x < 6.01; x += slide) s->slides.push_back(x);
    } else {
      for (double a = -90; a < 90.01; a += 5 * fine) s->turns.push_back(a);
      for (double x = 0; x < 24.01; x += fine) s->slides.push_back(x);
    }
    for (const Spot& p : spots)
      if (p.edge > std::max(play, press)) s->all.push_back(p.p);
    const size_t skip = std::max<size_t>(1, s->all.size() / (cabin ? 5000 : 1200));
    // (a step that shares no factor with the rows, so they do not line up)
    for (size_t i = 0; i < s->all.size(); i += skip) s->few.push_back(s->all[i]);
    return !s->all.empty() && s->run();
  };
  const bool straight = !stuck && bend <= mayBend + 1e-6;
  if (straight) {
    // (what is only in the way of glass that comes straight up is no reason to trim it)
    if (!small.empty() && !cabin && turned(0, true, 0.5)) {
      r["how"] = "tilt";
      told(s->path);
      return r;
    }
    r["how"] = bend > 0 ? "bend" : "straight", r["bend"] = bend, r["small"] = small;
    if (bend > 0) r["alsoTilt"] = turned(0, true, 1);
    told({Pose{}});
    return r;
  }
  // (as loose as may be first: where even that finds no way, nothing else has to be tried)
  const double loosest = mayBend > 0.9 - 1e-6 ? 0.9 : mayBend > 0.5 - 1e-6 ? 0.5 : 0;
  bool found = !floor && turned(loosest, without.empty(), 0.5);
  if (!floor && !found && !cabin) fine = 0.5, found = turned(loosest, without.empty(), 0.5);
  if (found)
    for (const double press : {0.0, 0.5, 0.9}) {
      if (press > loosest) break;
      const bool past = turned(press, true, 0.5);
      if (!past && (without.empty() || !turned(press, false, 0.5))) continue;
      r["how"] = "tilt", r["bend"] = press;
      if (!past) r["small"] = small;
      told(s->path);
      return r;
    }
  // No way: how far it comes, and what stops it there.
  r["bend"] = bend;
  if (floor) {
    std::vector<V3> at;
    for (const Block& b : blocks)
      for (const V3& p : b.all) at.push_back(p);
    r["blocker"] = blocker(at, "bottom");
    json rows = json::array();
    // Down to where its lowest spot meets the floor.
    const double most = std::max(0.0, *std::min_element(below.begin(), below.end()));
    for (const Pose& q : Search::between(Pose{}, Pose{0, 0, most})) rows.push_back(way.row(q));
    std::reverse(rows.begin(), rows.end());
    rows.push_back(way.row({}));
    r["path"] = rows;
    return r;
  }
  const Pose stop = s ? s->furthest : Pose{};
  std::vector<V3> at;
  for (double more = 0.5; more < 3 && at.empty(); more += 0.5)
    for (const V3& p : s->all)
      if (const V3 q = way.moved(p, {stop.turn, stop.slide, stop.down + more}); f.at(s->in, q)) at.push_back(q);
  if (at.empty())
    for (const Block& b : blocks)
      for (const V3& p : b.all) at.push_back(p);
  if (!at.empty()) r["blocker"] = blocker(at, "body");
  json rows = json::array({way.row({})});
  for (const Pose& q : Search::between(Pose{}, stop)) rows.push_back(way.row(q));
  std::reverse(rows.begin(), rows.end());
  r["path"] = rows, r["turn"] = std::fabs(stop.turn);
  return r;
}
}  // namespace
}  // namespace glass

using namespace glass;

QueryOut glassGoes(const Mesh& mesh, const nlohmann::json& params) {
  const Stoppable yes;
  const std::shared_ptr<Car> car = carOf(params);
  if (!car) return gone();
  if (mesh.idx.empty()) throw StepError("The body is empty: an earlier step left nothing.");
  Said said;
  QueryOut out;
  const auto f = fieldOf(mesh, said);
  said.lap("field");
  const double play = std::max(0.0, sizeOf(params, "play", 0.2)), mayBend = std::max(0.0, sizeOf(params, "mayBend", 0.9));
  std::vector<Known> known;
  for (const auto& k : params.value("known", json::array())) known.push_back({k.value("id", std::string()), k.value("what", std::string()), k.value("name", std::string()), {k.at("at").at(0).get<double>(), k["at"].at(1).get<double>(), k["at"].at(2).get<double>()}, k.value("r", 0.0)});
  std::vector<std::string> names;
  for (const auto& p : params.value("pieces", json::array())) names.push_back(p.get<std::string>());
  std::vector<json> all(names.size());
  parallelFor(size_t(0), names.size(), [&](size_t i) {
    const auto it = car->pieces.find(names[i]);
    all[i] = it == car->pieces.end() ? json{{"piece", names[i]}, {"missing", true}, {"how", nullptr}} : goesOf(*car, *it->second, *f, play, mayBend, known);
  }, tbb::simple_partitioner());
  // The underside: how much of what lies between the windows a floor shuts off.
  double x0 = kFar, x1 = -kFar, y0 = kFar, y1 = -kFar, z = kFar;
  for (const Win& w : car->wins)
    if (w.inside()) x0 = std::min(x0, w.lo[0]), x1 = std::max(x1, w.hi[0]), y0 = std::min(y0, w.lo[1]), y1 = std::max(y1, w.hi[1]), z = std::min(z, w.lo[2]);
  double shut = 0;
  if (x1 > x0) {
    int n = 0, hit = 0;
    for (int i = 0; i < 60; ++i)
      for (int j = 0; j < 40; ++j) ++n, hit += f->cast->anyHit({x0 + (x1 - x0) * (0.1 + 0.8 * (i + 0.5) / 60), y0 + (y1 - y0) * (0.1 + 0.8 * (j + 0.5) / 40), z - 2}, {0, 0, -1});
    shut = double(hit) / n;
  }
  out.value = {{"bottom", {{"open", shut < 0.9}, {"sure", shut >= 0.9 || shut < 0.5}, {"share", shut}}}, {"pieces", all}, {"cell", f->g}};
  said.lap("ways");
  said.close(out.value);
  return out;
}

}  // namespace anvil
