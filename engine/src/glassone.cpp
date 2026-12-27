// A glass for each window (Glass panel): formed over a buck of its own, bent from flat sheet, or
// printed clear. Formed and printed glass follow one rule: a ball rolled over the skin inside the
// opening and over the wall's inside round it. The outer face keeps `room` off both, the inner face
// a thickness more, so the glass stands forward in its opening and lies on the wall round it.
#include <algorithm>
#include <cmath>

#include <tbb/parallel_for.h>

#include "glasscar.h"
#include "glasstext.h"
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

namespace {
constexpr double kDeg = 57.29577951308232;

vec2 upOf(const Win& w) {
  const V3 &u = w.s.fr.u, &v = w.s.fr.v;
  vec2 e{u[2], v[2]};
  // (glass lying nearly flat: up is towards the car's rear)
  if (std::hypot(e.x, e.y) < 0.05) e = {u[0], v[0]};
  return e / std::max(1e-9, std::hypot(e.x, e.y));
}

// Where a glass may lie round its opening. why: per cell of the window's map, as Glue::why.
struct Domain {
  CrossSection area;
  Mask why;
};
// The same with an edge a knife can follow: no tongues under 2 mm wide, no slits, no sharp inside corners. The opening itself stays covered.
CrossSection eased(const CrossSection& area, const CrossSection& plug) {
  const auto by = [](const CrossSection& c, double d) { return c.Offset(d, JoinType::Round, 2, {32}).Simplify(0.004); };
  const auto open = [&](const CrossSection& c, double r) { return by(by(c, -r), r); };
  const auto shut = [&](const CrossSection& c, double r) { return by(by(c, r), -r); };
  CrossSection a = area + plug;
  for (int turn = 0; turn < 4; ++turn) {
    a = largest(open(a, 1) + plug);
    // (the round a shut corner gets is no slit)
    const CrossSection slits = open(shut(a, 0.25) - a, 0.04) + open(shut(a, 1) - a, 0.2);
    if (slits.Area() < 0.01) break;
    a = (a - by(slits, 0.7)) + plug;
  }
  return largest(shut(open(a, 0.5), 0.5) + plug);
}
// deep(q): its faces there, along w. gap: how far its plug keeps from the opening's edge.
// level: it lies on a level edge: it ends where the wall stands higher, and may come closer to what is beside it. formed: it takes the wall's shape, so where it stands off the wall it has nothing to do.
Domain domainOf(const Car& car, int self, double glue, double gap, double apart, double thick, const std::function<std::array<double, 2>(size_t)>& deep, bool formed = true, bool level = false, bool knife = true) {
  const Win& w = car.wins[self];
  const Grid& g = w.grid;
  const size_t N = g.size();
  const Between between(car, self);
  const double beside = level ? 0.5 : 0.9;
  Domain d;
  d.why.assign(N, 0);
  // Too steep to lie on; a strip under 0.6 mm (the face of an edge) it bends over.
  Mask steep(N, 0), even(N), wide(N);
  tbb::parallel_for(size_t(0), N, [&](size_t q) {
    const int i = int(q % g.nx), j = int(q / g.nx);
    if (w.side[q] >= 0 && i > 0 && j > 0 && i < g.nx - 1 && j < g.ny - 1)
      steep[q] = std::hypot(w.back[q + 1] - w.back[q - 1], w.back[q + g.nx] - w.back[q - g.nx]) / (2 * g.g) > 1.9;
    even[q] = !steep[q];
  });
  const Heights deepIn = distanceTo(g, even);
  for (size_t q = 0; q < N; ++q) wide[q] = deepIn[q] > 0.3;
  const Heights about = distanceTo(g, wide);
  Mask in(N, 0);
  tbb::parallel_for(size_t(0), N, [&](size_t q) {
    if (w.side[q] < 0) {
      in[q] = 1;
      return;
    }
    const int i = int(q % g.nx), j = int(q / g.nx);
    if (w.side[q] > glue || i < 1 || j < 1 || i > g.nx - 2 || j > g.ny - 2) return;
    const std::array<double, 2> z = deep(q);
    if (w.side[q] > 0.1 && (!there(w.wall[q]) || w.wall[q] - w.skin[q] > 4)) d.why[q] = 1;
    else if (formed && w.side[q] > 0.7 && z[0] - w.back[q] > 0.6) d.why[q] = 1;
    else if (level && w.side[q] > 0.05 && z[0] - w.back[q] < std::min(0.03, gap - 0.08)) d.why[q] = 4;  // (a tight one is lifted off after: flatFit)
    else if (steep[q] && about[q] < 0.35) d.why[q] = 2;
    else if (between.any() && std::min(between.at(w.on(g.x(i), g.y(j), z[0])), between.at(w.on(g.x(i), g.y(j), z[1]))) < apart + 0.02) d.why[q] = 3;
    else if (z[1] > w.next[q] - 0.1) d.why[q] = 4;
    else {  // (or it touches beside it: the end of a slit)
      const V3 p = w.on(g.x(i), g.y(j), z[1]);
      if (const auto h = car.near3->closestPointToPoint({p[0], p[1], p[2]}, thick); h && h->distance < beside * thick) d.why[q] = 4;
    }
    in[q] = !d.why[q];
  });
  // Nothing narrower than 0.6 mm.
  Mask no(N);
  for (size_t q = 0; q < N; ++q) no[q] = !in[q];
  const Heights off = distanceTo(g, no);
  Mask core(N);
  for (size_t q = 0; q < N; ++q) core[q] = off[q] > 0.3;
  const Heights grown = distanceTo(g, core);
  for (size_t q = 0; q < N; ++q) in[q] = in[q] && grown[q] <= 0.3;
  fillHoles(g, in);
  const Polygons ring = contour(g, signedDistance(g, in, 2 * g.g), 0);
  const CrossSection hole(w.opening), plug = hole.Offset(-gap, JoinType::Round, 2, {32});
  CrossSection all = ring.empty() ? plug : CrossSection(ring) ^ hole.Offset(glue, JoinType::Round, 2, {48});
  // (the rim reaches in as far as the plug, whatever room that has: else it falls off)
  const CrossSection rim = (all - hole.Offset(0.12, JoinType::Round, 2, {32})).Offset(-0.1, JoinType::Round, 2, {32}).Offset(std::max(0.45, gap + 0.3), JoinType::Round, 2, {32});
  all = plug + (all ^ rim);
  d.area = largest(largest(all).Offset(-0.15, JoinType::Round, 2, {24}).Offset(0.3, JoinType::Round, 2, {24}).Offset(-0.15, JoinType::Round, 2, {24}));
  if (knife) d.area = eased(d.area, plug);
  // Rounded off it may reach a little into what was left out: not where the body is.
  for (int turn = 0; turn < (knife ? 3 : 1); ++turn) {
  const Polygons to = d.area.ToPolygons();
  Mask hit(N, 0);
  tbb::parallel_for(size_t(0), N, [&](size_t q) {
    const double x = g.x(int(q % g.nx)), y = g.y(int(q / g.nx));
    if (!d.why[q] || w.side[q] < 0.1 || edgeDistance(to, x, y) > 0.1) return;
    const V3 p = w.on(x, y, deep(q)[1]);
    const auto h = car.near3->closestPointToPoint({p[0], p[1], p[2]}, thick);
    hit[q] = h && h->distance < (beside - 0.1) * thick;
  });
  std::vector<CrossSection> bits;
  for (size_t q = 0; q < N; ++q)
    if (hit[q]) bits.push_back(CrossSection::Square({3 * g.g, 3 * g.g}, true).Translate({g.x(int(q % g.nx)), g.y(int(q / g.nx))}));
  if (bits.empty()) break;
  const CrossSection left = d.area - CrossSection::BatchBoolean(bits, OpType::Add);
  d.area = knife ? eased(left, plug) : largest(largest(left).Offset(-0.1, JoinType::Round, 2, {24}).Offset(0.1, JoinType::Round, 2, {24}));
  }
  d.area = d.area.Simplify(0.008);
  return d;
}

// The two faces of glass that keeps `gap` off the skin and the wall and is `thick` thick.
struct Faces {
  const Win& w;
  double ahead;  // how far behind the skin the way forward ends
  double r[2];
  Heights over[2], given;  // given: how much both gave way to what the map has no cells for
  Polygons rim;  // the part that lies on the wall
  Faces(const Car& car, const Win& w_, double ahead_, double gap, double thick, double glue) : w(w_), ahead(ahead_), r{gap, gap + thick} {
    tbb::parallel_for(0, 2, [&](int k) { over[k] = rollOver(w.grid, w.back, r[k]); });
    // Ribs and steps the map has no cells for: measured, and gone round.
    const Grid& g = w.grid;
    given.assign(g.size(), 0);
    for (int turn = 0; turn < 3; ++turn) {
      const Heights by = giveWay(car, g, r[1] - 0.3 * gap, [&](size_t q) { return w.side[q] > -0.25 && w.side[q] < glue + 0.6 && there(over[1][q]); }, [&](size_t q) { return w.on(g.x(int(q % g.nx)), g.y(int(q / g.nx)), over[1][q]); });
      for (size_t q = 0; q < by.size(); ++q) given[q] += 1.15f * by[q], over[0][q] += 1.15f * by[q], over[1][q] += 1.15f * by[q];
    }
    // (as thick as ever where that left a slope)
    const Heights full = rollOver(g, over[0], thick);
    for (size_t q = 0; q < full.size(); ++q)
      if (there(over[1][q]) && there(full[q])) over[1][q] = std::max(over[1][q], full[q]);
    // (and the face on the wall no nearer to it than the other one, which was measured, allows)
    const Heights front = rollUnder(g, over[1], thick);
    for (size_t q = 0; q < front.size(); ++q)
      if (there(over[0][q]) && there(front[q])) over[0][q] = std::max(over[0][q], front[q]);
  }
  void lies(const CrossSection& area) { rim = (area - CrossSection(w.opening)).ToPolygons(); }
  double at(double x, double y, int k) const {
    const double a = sample(w.grid, w.skin, x, y) + (ahead + r[k]) * sample(w.grid, w.lean, x, y);
    const double s = sample(w.grid, w.side, x, y);
    if (s < -r[k] - 0.2) return a;
    const double e = std::fabs(s) < 0.3 ? edgeDistance(w.opening, x, y) : s;
    if (e >= 0) return std::max(a, sample(w.grid, over[k], x, y));
    // (the opening's own sharp edge, exactly)
    const double d = rim.empty() ? 1e9 : std::max(0.0, edgeDistance(rim, x, y));
    return d < r[k] ? std::max(a, sample(w.grid, w.back, x, y) + sample(w.grid, given, x, y) + std::sqrt(r[k] * r[k] - d * d)) : a;
  }
  // Where the faces bend: round the opening's edge, and evenly between.
  std::vector<vec2> points(const CrossSection& area) const {
    std::vector<vec2> out;
    const Polygons all = area.ToPolygons();
    const auto add = [&](const vec2& p) {
      if (edgeDistance(all, p.x, p.y) < -0.05) out.push_back(p);
    };
    if (!rim.empty()) {
      const CrossSection lip(rim);
      std::vector<double> d{0.015, 0.12};
      for (const double q : r)
        for (const double e : {q * 0.5, q * 0.8, q * 0.95, q - 0.012, q + 0.012}) d.push_back(e);
      std::sort(d.begin(), d.end());
      double last = -1;
      for (const double e : d) {
        if (e - last < 0.02) continue;
        last = e;
        for (const SimplePolygon& c : lip.Offset(e, JoinType::Round, 2, {48}).ToPolygons())
          for (const vec2& p : spaced(c, 0.25))
            if (sample(w.grid, w.side, p.x, p.y) < 0.05) add(p);
      }
      for (const vec2& p : spaced(w.opening[0], 0.25)) add(p);
      for (const vec2& p : spaced(CrossSection(w.opening).Offset(0.15, JoinType::Round, 2, {32}).ToPolygons()[0], 0.3)) add(p);
    }
    // The glass itself is smooth, the wall round it less so.
    Heights inner(w.grid.size());
    tbb::parallel_for(size_t(0), inner.size(), [&](size_t q) { inner[q] = w.skin[q] + float(ahead + r[1]) * w.lean[q]; });
    const double far = r[1] + 0.2;
    for (const vec2& p : detail(w.grid, inner, [&](double x, double y) { return sample(w.grid, w.side, x, y) < -far; }, 0.004)) add(p);
    for (const Heights& face : over)
      for (const vec2& p : detail(w.grid, face, [&](double x, double y) { return sample(w.grid, w.side, x, y) > 0.05 && edgeDistance(all, x, y) < -0.05; }, 0.01)) add(p);
    return out;
  }
};

struct One {
  json told, warnings = json::array();
  Mesh buck, glass, off, print;
  std::shared_ptr<Piece> piece;
};
using Ones = std::shared_ptr<const One>;

struct Sizes {
  double sheet, room, gapFlat, gapPrint, glue, warn, forward, skirt, draft, plate, border, airTop, airBelow, airGroove, thick, least, apart, limit, templ;
  explicit Sizes(const json& p) {
    sheet = sizeOf(p, "sheet", 0.5), room = sizeOf(p, "room", 0.1), gapFlat = sizeOf(p, "gap", "flat", 0.15), gapPrint = sizeOf(p, "gap", "print", 0.2);
    glue = std::min(5.0, sizeOf(p, "glue", "one", 1.5)), warn = sizeOf(p, "glueWarn", 1), forward = sizeOf(p, "forward", 0.2);
    skirt = std::max(1.0, sizeOf(p, "skirt", 6)), draft = std::clamp(sizeOf(p, "draft", 5), 0.0, 30.0), plate = std::max(1.0, sizeOf(p, "plate", 3)), border = std::max(1.0, sizeOf(p, "border", 4));
    airTop = sizeOf(p, "air", "top", 1), airBelow = sizeOf(p, "air", "below", 2.5), airGroove = sizeOf(p, "air", "groove", 0.8);
    thick = sizeOf(p, "thick", 0.8), least = sizeOf(p, "least", 0.4), apart = sizeOf(p, "apart", 0.3), limit = sizeOf(p, "flatLimit", 0.25), templ = std::max(0.6, sizeOf(p, "template", 1.2));
    if (!(sheet > 0.05 && room >= 0 && glue >= 0 && thick > 0.05 && gapFlat >= 0 && gapPrint >= 0)) throw StepError("Check the sizes of the glass: they cannot be below zero.");
    room = std::max(kRoom, room), gapFlat = std::max(kRoom, gapFlat), gapPrint = std::max(kRoom, gapPrint);
  }
};

SimplePolygon ringOf(const CrossSection& c, double step) {
  const Polygons p = c.ToPolygons();
  return p.empty() ? SimplePolygon{} : spaced(p[0], step);
}

// The solid between two faces over an area, in the car.
Manifold plate(const Win& w, const CrossSection& area, const std::vector<vec2>& pts, const std::vector<SimplePolygon>& lines, const std::function<std::array<double, 2>(double, double)>& at) {
  const SimplePolygon ring = ringOf(area, 0.25);
  if (ring.size() < 4) return {};
  const Plan plan = planOf(ring, lines, pts);
  std::vector<V3> inner(plan.p.size()), outer(plan.p.size());
  tbb::parallel_for(size_t(0), plan.p.size(), [&](size_t i) {
    const vec2 p = plan.p[i];
    const std::array<double, 2> z = at(p.x, p.y);
    outer[i] = w.on(p.x, p.y, z[0]), inner[i] = w.on(p.x, p.y, std::max(z[1], z[0] + 0.02));
  });
  return skin(plan, inner, outer);
}

// Lying on z = 0, its outside up, the window's top at the back.
Mesh lying(const Mesh& m, const Win& w) {
  const vec2 up = upOf(w);
  const Frame& f = w.s.fr;
  Mesh out = m;
  double lo[3] = {kFar, kFar, kFar}, hi[2] = {-kFar, -kFar};
  std::vector<V3> p(m.pos.size() / 3);
  for (size_t i = 0; i < p.size(); ++i) {
    const V3 q{m.pos[i * 3], m.pos[i * 3 + 1], m.pos[i * 3 + 2]};
    const vec2 e = f.flat(q);
    // (seen from outside, right is up turned clockwise there: v runs the other way)
    p[i] = {-(e.x * up.y - e.y * up.x), e.x * up.x + e.y * up.y, -f.depth(q)};
    for (int k = 0; k < 3; ++k) lo[k] = std::min(lo[k], p[i][k]);
    for (int k = 0; k < 2; ++k) hi[k] = std::max(hi[k], p[i][k]);
  }
  for (size_t i = 0; i < p.size(); ++i) out.pos[i * 3] = float(p[i][0] - (lo[0] + hi[0]) / 2), out.pos[i * 3 + 1] = float(p[i][1] - (lo[1] + hi[1]) / 2), out.pos[i * 3 + 2] = float(p[i][2] - lo[2]);
  return out;
}

// Glass to body over its glue edge: the points of a mesh that lie beside the opening, on its outer face.
json roomOf(const Car& car, const Win& w, const Mesh& glass) {
  std::vector<double> d;
  std::vector<V3> at;
  for (size_t i = 0; i < glass.pos.size(); i += 3) {
    const V3 p{glass.pos[i], glass.pos[i + 1], glass.pos[i + 2]};
    const vec2 q = w.s.fr.flat(p);
    if (sample(w.grid, w.side, q.x, q.y) > 0.1) at.push_back(p);
  }
  d.assign(at.size(), 9);
  tbb::parallel_for(size_t(0), at.size(), [&](size_t i) {
    if (const auto h = car.near3->closestPointToPoint({at[i][0], at[i][1], at[i][2]}, 3)) d[i] = h->distance;
  });
  if (d.empty()) return {{"least", nullptr}, {"median", nullptr}};
  // (half the points are on its inner face: the outer half is the nearer one)
  return {{"least", shareOf(d, 0)}, {"median", shareOf(d, 0.25)}};
}

// The seat of glass that lies in or on the outside: how far in from its edge the body is close under it.
Glue seatOf(const Car& car, const Win& w, const CrossSection& area, double asked, const std::function<double(double, double)>& inner, double reach) {
  Glue g;
  const SimplePolygon ring = ringOf(area, 0.25);
  const size_t n = ring.size();
  g.wide.assign(n, 0), g.at.resize(n);
  tbb::parallel_for(size_t(0), n, [&](size_t i) {
    const vec2 t = ring[(i + 1) % n] - ring[(i + n - 1) % n];
    const double l = std::max(1e-9, std::hypot(t.x, t.y));
    for (double d = 0.1; d <= asked + 1e-6; d += 0.1) {
      const double x = ring[i].x - t.y / l * d, y = ring[i].y + t.x / l * d;
      if (car.cast->first(w.on(x, y, inner(x, y) - 0.05), w.s.fr.w) > reach + 0.05) break;
      g.wide[i] = d;
    }
    g.at[i] = w.on(ring[i].x, ring[i].y, w.s.depth(ring[i].x, ring[i].y));
  });
  for (const double v : g.wide) g.why[0] += v < asked - 0.11 ? 1.0 / n : 0;
  return g;
}

std::vector<V3> edgeOf(const Win& w, const CrossSection& area, const std::function<double(double, double)>& outer) {
  std::vector<V3> e;
  for (const vec2& p : ringOf(area, 0.35)) e.push_back(w.on(p.x, p.y, outer(p.x, p.y)));
  return e;
}

One no(const Win& w, const char* code) {
  One o;
  o.told = {{"key", w.key}, {"made", false}, {"why", {{"code", code}}}};
  return o;
}

// ------------------------------------------------------------ a buck of its own
One buckFor(Car& car, int self, const Sizes& z) {
  const Win& w = car.wins[self];
  if (const char* c = w.shut()) return no(w, c);
  One o;
  const bool in = w.inside();
  std::unique_ptr<Faces> f;
  Domain d;
  std::function<double(double, double)> outer, inner;
  std::vector<vec2> pts;
  Glue glue;
  if (in) {
    f = std::make_unique<Faces>(car, w, z.forward, z.room, z.sheet, z.glue);
    d = domainOf(car, self, z.glue, z.room, z.apart, z.sheet, [&](size_t q) { return std::array<double, 2>{f->over[0][q], f->over[1][q]}; });
    f->lies(d.area);
    outer = [&](double x, double y) { return f->at(x, y, 0); }, inner = [&](double x, double y) { return f->at(x, y, 1); };
    pts = f->points(d.area);
    const Polygons on = d.area.ToPolygons();
    glue = glueOf(w, z.glue, [&](size_t q, double x, double y) { return edgeDistance(on, x, y) < 0.03 ? 0 : d.why[q] ? int(d.why[q]) : 4; });
  } else {
    // Glass that lies in or on the outside is the pane itself; on top it rests on the body.
    const double seat = w.kind == "top" ? -(z.sheet + z.room) : w.kind == "setin" ? w.setback : 0;
    d.area = w.kind == "top" ? largest(CrossSection(w.outline)) : largest(CrossSection(w.outline).Offset(-z.room, JoinType::Round, 2, {32}));
    outer = [&w, seat](double x, double y) { return sample(w.grid, w.skin, x, y) + seat * sample(w.grid, w.lean, x, y); };
    inner = [&w, seat, t = z.sheet](double x, double y) { return sample(w.grid, w.skin, x, y) + (seat + t) * sample(w.grid, w.lean, x, y); };
    const Polygons on = d.area.ToPolygons();
    if (!on.empty()) pts = detail(w.grid, w.skin, [&](double x, double y) { return edgeDistance(on, x, y) < -0.1; }, 0.004);
    glue = seatOf(car, w, d.area, z.glue, inner, std::max(0.4, w.thick - z.sheet + 0.6));
  }
  if (d.area.IsEmpty() || d.area.Area() < 0.5) return no(w, "no-room");
  o.glass = meshOf(plate(w, d.area, pts, {}, [&](double x, double y) { return std::array<double, 2>{outer(x, y), inner(x, y)}; }));
  if (o.glass.idx.empty()) return no(w, "no-room");

  // Upright: x along u, y against v, z out of the car.
  const Frame up{w.s.fr.o, w.s.fr.u, {-w.s.fr.v[0], -w.s.fr.v[1], -w.s.fr.v[2]}, {-w.s.fr.w[0], -w.s.fr.w[1], -w.s.fr.w[2]}};
  Grid g = w.grid;
  g.y0 = -w.grid.y(w.grid.ny - 1);
  Heights top(g.size());
  tbb::parallel_for(0, g.ny, [&](int j) {
    for (int i = 0; i < g.nx; ++i) top[g.at(i, j)] = -(float)inner(g.x(i), -g.y(j));
  });
  BuckPlan b;
  b.grid = &g, b.top = &top;
  Polygons cut = d.area.ToPolygons();
  for (vec2& p : cut[0]) p.y = -p.y;
  b.cut = spaced(ccw(cut[0])[0], 0.25);
  for (const vec2& p : b.cut) b.level.push_back(-inner(p.x, -p.y));
  b.exact = [&](double x, double y) { return -inner(x, -y); };
  for (const vec2& p : pts) b.points.push_back({p.x, -p.y});
  b.detail = 0.1;
  b.skirt = z.skirt, b.draft = z.draft, b.plate = z.plate, b.border = z.border, b.airTop = z.airTop, b.airBelow = z.airBelow, b.airGroove = z.airGroove, b.label = w.label;
  const vec2 e = upOf(w);
  b.labelSide = {-e.x, e.y};
  if (in) {
    // Round the plug's foot, just where the wall begins.
    const Polygons on = d.area.ToPolygons();
    const int n = std::max(4, int(std::lround(lengthOf(w.opening[0]) / 10)));
    const std::vector<vec2> ring = along(w.opening[0], n * 4);
    for (size_t i = 0; i < ring.size(); i += 4)
      if (edgeDistance(on, ring[i].x, ring[i].y) < -0.4) b.groove.push_back({ring[i].x, -ring[i].y});
  }
  Buck k = buckOf(b);
  if (k.plug.IsEmpty() || k.plug.Status() != Manifold::Error::NoError) return no(w, "no-room");
  std::vector<vec2> bores;
  for (const vec2& p : b.groove)
    if (std::none_of(k.shutAt.begin(), k.shutAt.end(), [&](const vec2& s) { return s.x == p.x && s.y == p.y; })) bores.push_back(p);
  const Manifold whole = (k.plug + plateOf({k.foot}, z.border, z.plate, z.airTop, z.airBelow, bores).Translate({0, 0, k.base})) - k.cuts;
  o.buck = meshOf(placed(whole, up));
  if (o.buck.idx.empty()) return no(w, "no-room");
  {
    Mesh off = formedOver(b, z.sheet);
    for (size_t i = 0; i < off.pos.size(); i += 3) {
      const V3 p = up.at(off.pos[i], off.pos[i + 1], off.pos[i + 2]);
      for (int c = 0; c < 3; ++c) off.pos[i + c] = (float)p[c];
    }
    o.off = std::move(off);
  }
  // For print: the window's top at the back.
  const double turn = std::atan2(e.x, -e.y) * kDeg;  // (up on the buck is (e.x, -e.y))
  const manifold::Box box = whole.Rotate(0, 0, turn).BoundingBox();
  const vec3 to{-(box.min.x + box.max.x) / 2, -(box.min.y + box.max.y) / 2, -box.min.z};
  o.print = meshOf(whole.Rotate(0, 0, turn).Translate(to));
  o.piece = std::make_shared<Piece>();
  o.piece->name = "buck:" + w.key, o.piece->glass = o.glass, o.piece->print = o.print, o.piece->label = w.label, o.piece->windows = {self};
  o.piece->core = k.plug.Rotate(0, 0, turn).Translate({to.x, to.y, -k.base}), o.piece->cuts = k.cuts.Rotate(0, 0, turn).Translate({to.x, to.y, -k.base});
  o.piece->edge = edgeOf(w, d.area, outer);
  for (const vec2& p : bores) {
    const vec2 q = CrossSection::Square({1, 1}, true).Translate(p).Rotate(turn).Translate({to.x, to.y}).Bounds().Center();
    o.piece->bores.push_back(q);
  }
  o.piece->foot = CrossSection(k.foot).Rotate(turn).Translate({to.x, to.y}).ToPolygons();
  double high = -kFar, low = kFar, surface = 0;
  for (const double l : b.level) low = std::min(low, l);
  high = box.max.z - box.min.z - z.plate, o.piece->height = high;
  for (size_t t = 0; t < o.glass.idx.size(); t += 3) {
    V3 p[3];
    for (int c = 0; c < 3; ++c)
      for (int a = 0; a < 3; ++a) p[c][a] = o.glass.pos[size_t(o.glass.idx[t + c]) * 3 + a];
    const vec3 q = manifold::la::cross(vec3{p[1][0] - p[0][0], p[1][1] - p[0][1], p[1][2] - p[0][2]}, vec3{p[2][0] - p[0][0], p[2][1] - p[0][1], p[2][2] - p[0][2]});
    surface += manifold::la::length(q) / 4;
  }
  const double thin = 0.75 * z.sheet * std::min(1.0, d.area.Area() / std::max(1e-6, surface));
  const manifold::Rect r = CrossSection(Polygons{b.cut}).Bounds();
  const double ratio = (high - z.skirt) / std::max(1.0, std::min(r.max.x - r.min.x, r.max.y - r.min.y));
  o.told = {{"key", w.key}, {"made", true}, {"why", nullptr}, {"size", {box.max.x - box.min.x, box.max.y - box.min.y, box.max.z - box.min.z}}, {"depth", depthOf(w, o.glass)},
            {"room", in ? roomOf(car, w, o.glass) : json{{"least", nullptr}, {"median", nullptr}}}, {"glue", glue.told(z.warn, true)}, {"thin", thin}, {"holes", k.holes}, {"shut", k.shut}};
  if (const json weak = glue.warns(w.key, z.warn); !weak.is_null()) o.warnings.push_back(weak);
  if (thin < 0.2) o.warnings.push_back({{"code", "thin-sheet"}, {"keys", {w.key}}, {"thin", thin}});
  if (ratio > 2) o.warnings.push_back({{"code", "steep"}, {"keys", {w.key}}, {"ratio", ratio}});
  return o;
}

// ------------------------------------------------------------ printed clear
One printFor(Car& car, int self, const Sizes& z) {
  const Win& w = car.wins[self];
  if (const char* c = w.shut()) return no(w, c);
  const double thick = w.inside() ? z.thick : w.thick;
  if (thick < z.least - 1e-9) return no(w, "thin");
  One o;
  CrossSection area;
  Glue glue;
  double through = 0, rim = 0;
  Manifold solid;
  const double sk = z.gapPrint;
  if (w.inside()) {
    Faces f(car, w, 0, sk, thick, z.glue);
    const Domain d = domainOf(car, self, z.glue, sk, z.apart, thick, [&](size_t q) { return std::array<double, 2>{f.over[0][q], f.over[1][q]}; }, true, false, false);
    f.lies(d.area), area = d.area, rim = z.glue;
    solid = plate(w, area, f.points(area), {}, [&](double x, double y) { return std::array<double, 2>{f.at(x, y, 0), f.at(x, y, 1)}; });
    const Polygons on = area.ToPolygons();
    glue = glueOf(w, z.glue, [&](size_t q, double x, double y) { return edgeDistance(on, x, y) < 0.03 ? 0 : d.why[q] ? int(d.why[q]) : 4; });
    through = CrossSection(w.opening).Offset(-(thick + sk), JoinType::Round, 2, {32}).Area() / w.area;
  } else {
    // As the pane that was cut for: in its rebate, set in with a plug behind it, or on the outside.
    const double seat = w.kind == "top" ? -thick - sk : w.setback;
    area = w.kind == "top" ? largest(CrossSection(w.outline)) : largest(CrossSection(w.outline).Offset(-sk, JoinType::Round, 2, {32}));
    const Polygons on = area.ToPolygons();
    if (on.empty()) return no(w, "no-room");
    CrossSection plug;
    if (w.kind == "setin" && w.open > 0.3) plug = largest(CrossSection(w.opening).Offset(-sk, JoinType::Round, 2, {32})) ^ area.Offset(-0.05, JoinType::Round, 2, {32});
    const Polygons hole = plug.IsEmpty() ? Polygons{} : largest(plug).ToPolygons();
    std::vector<vec2> pts = detail(w.grid, w.skin, [&](double x, double y) { return edgeDistance(on, x, y) < -0.1; }, 0.004);
    if (!hole.empty())
      for (const double e : {-0.012, 0.012})
        for (const SimplePolygon& c : CrossSection(hole).Offset(e, JoinType::Round, 2, {32}).ToPolygons())
          for (const vec2& p : spaced(c, 0.25))
            if (edgeDistance(on, p.x, p.y) < -0.03) pts.push_back(p);
    const auto at = [&](double x, double y) {
      const double s = sample(w.grid, w.skin, x, y), l = sample(w.grid, w.lean, x, y), in = s + (seat + thick) * l;
      return std::array<double, 2>{s + seat * l, !hole.empty() && edgeDistance(hole, x, y) < 0 ? std::max(in, sample(w.grid, w.back, x, y)) : in};
    };
    solid = plate(w, area, pts, {}, at);
    glue = seatOf(car, w, area, z.glue, [&](double x, double y) { return at(x, y)[1]; }, 0.6);
    through = std::min(1.0, CrossSection(w.opening).Area() / std::max(1e-6, area.Area()));
  }
  o.glass = meshOf(solid);
  if (o.glass.idx.empty()) return no(w, "no-room");
  o.print = lying(o.glass, w);
  o.piece = std::make_shared<Piece>();
  o.piece->name = "print:" + w.key, o.piece->glass = o.glass, o.piece->print = o.print, o.piece->label = w.label, o.piece->windows = {self};
  o.piece->edge = edgeOf(w, area, [&](double x, double y) { return sample(w.grid, w.inside() ? w.back : w.skin, x, y); });
  // Its thinnest spot of at least 0.3 mm2 (less is a nick a printer closes): through it, square to the glass and to the wall, from all over its inner face.
  std::vector<double> t, size;
  {
    const RayCaster cast(o.glass.pos, o.glass.idx);
    const Polygons on = area.ToPolygons();
    std::vector<V3> from, dir;
    for (size_t k = 0; k < o.glass.idx.size(); k += 3) {
      V3 p[3];
      for (int c = 0; c < 3; ++c)
        for (int a = 0; a < 3; ++a) p[c][a] = o.glass.pos[size_t(o.glass.idx[k + c]) * 3 + a];
      vec3 q = manifold::la::cross(vec3{p[1][0] - p[0][0], p[1][1] - p[0][1], p[1][2] - p[0][2]}, vec3{p[2][0] - p[0][0], p[2][1] - p[0][1], p[2][2] - p[0][2]});
      const double l = manifold::la::length(q);
      if (l < 1e-4) continue;
      q /= l;
      const V3 m{(p[0][0] + p[1][0] + p[2][0]) / 3, (p[0][1] + p[1][1] + p[2][1]) / 3, (p[0][2] + p[1][2] + p[2][2]) / 3};
      const vec2 f = w.s.fr.flat(m);
      if (q.x * w.s.fr.w[0] + q.y * w.s.fr.w[1] + q.z * w.s.fr.w[2] < 0.5 || edgeDistance(on, f.x, f.y) > -0.5 * thick) continue;
      size.push_back(l / 2), from.push_back({m[0] - 1e-3 * q.x, m[1] - 1e-3 * q.y, m[2] - 1e-3 * q.z}), dir.push_back({-q.x, -q.y, -q.z});
    }
    t.assign(from.size(), 9);
    tbb::parallel_for(size_t(0), t.size(), [&](size_t i) {
      const RayCaster::Hit h = cast.firstHit(from[i], dir[i]);
      if (h.face < 0) return;
      // (only through to its other face: a fold in its own is no thin spot)
      V3 p[3];
      for (int c = 0; c < 3; ++c)
        for (int a = 0; a < 3; ++a) p[c][a] = o.glass.pos[size_t(o.glass.idx[size_t(h.face) * 3 + c]) * 3 + a];
      const vec3 q = manifold::la::cross(vec3{p[1][0] - p[0][0], p[1][1] - p[0][1], p[1][2] - p[0][2]}, vec3{p[2][0] - p[0][0], p[2][1] - p[0][1], p[2][2] - p[0][2]});
      if (q.x * w.s.fr.w[0] + q.y * w.s.fr.w[1] + q.z * w.s.fr.w[2] < 0) t[i] = h.t;
    });
  }
  std::vector<size_t> thinnest(t.size());
  for (size_t i = 0; i < t.size(); ++i) thinnest[i] = i;
  std::sort(thinnest.begin(), thinnest.end(), [&](size_t a, size_t b) { return t[a] < t[b]; });
  double least = thick, sum = 0;
  for (const size_t i : thinnest)
    if (least = std::min(thick, t[i]), (sum += size[i]) > 0.3) break;
  const manifold::Box b = solidOf(o.print).BoundingBox();
  o.told = {{"key", w.key}, {"made", true}, {"why", nullptr}, {"size", {b.max.x - b.min.x, b.max.y - b.min.y, b.max.z - b.min.z}}, {"depth", depthOf(w, o.glass)}, {"glue", glue.told(z.warn, true)}, {"through", through}, {"rim", {{"width", rim}, {"step", w.inside() ? thick + sk : 0}}}, {"least", least}};
  if (const json weak = glue.warns(w.key, z.warn); !weak.is_null()) o.warnings.push_back(weak);
  if (least < z.least - 0.01) o.warnings.push_back({{"code", "thin-print"}, {"keys", {w.key}}, {"least", least}});
  return o;
}

// ------------------------------------------------------------ flat sheet
// Least squares: N unknowns.
template <int N>
bool solved(double (&A)[N][N + 1], std::array<double, N>& x) {
  for (int r = 1; r < N; ++r)
    for (int c = 0; c < r; ++c) A[r][c] = A[c][r];
  for (int c = 0; c < N; ++c) {
    int p = c;
    for (int r = c + 1; r < N; ++r)
      if (std::fabs(A[r][c]) > std::fabs(A[p][c])) p = r;
    if (std::fabs(A[p][c]) < 1e-12) return false;
    for (int k = 0; k <= N; ++k) std::swap(A[c][k], A[p][k]);
    for (int r = 0; r < N; ++r)
      if (r != c)
        for (int k = N; k >= c; --k) A[r][k] -= A[r][c] / A[c][c] * A[c][k];
  }
  for (int c = 0; c < N; ++c) x[c] = A[c][N] / A[c][c];
  return true;
}

// The glass's own shape for bending, smooth right up to its edge: 4th degree through the glass the model had, else
// through the curve over the opening. What stands on it (a wiper) is left out.
struct Smooth {
  double cx = 0, cy = 0, R = 1;
  std::array<double, 15> k{};
  std::array<double, 15> powers(double x, double y) const {
    const double a = (x - cx) / R, b = (y - cy) / R;
    return {1, a, b, a * a, a * b, b * b, a * a * a, a * a * b, a * b * b, b * b * b, a * a * a * a, a * a * a * b, a * a * b * b, a * b * b * b, b * b * b * b};
  }
  double at(double x, double y) const {
    const auto p = powers(x, y);
    double s = 0;
    for (int i = 0; i < 15; ++i) s += k[i] * p[i];
    return s;
  }
};
Smooth smoothOf(const Win& w) {
  Smooth m;
  const Grid& g = w.grid;
  m.cx = (g.x(0) + g.x(g.nx - 1)) / 2, m.cy = (g.y(0) + g.y(g.ny - 1)) / 2, m.R = std::max(g.nx, g.ny) * g.g / 2;
  std::vector<V3> at;
  for (const V3& p : w.glass) {
    const vec2 q = w.s.fr.flat(p);
    if (sample(g, w.side, q.x, q.y) < -0.4) at.push_back({q.x, q.y, w.s.fr.depth(p)});
  }
  if (at.size() < 60) {
    at.clear();
    for (int j = 0; j < g.ny; j += 4)
      for (int i = 0; i < g.nx; i += 4)
        if (const size_t q = g.at(i, j); w.side[q] < 0) at.push_back({g.x(i), g.y(j), w.skin[q]});
  }
  std::vector<double> weigh(at.size(), 1), e(at.size());
  for (int turn = 0; turn < 12; ++turn) {
    double A[15][16] = {};
    for (size_t i = 0; i < at.size(); ++i) {
      if (!(weigh[i] > 0)) continue;
      const auto p = m.powers(at[i][0], at[i][1]);
      for (int r = 0; r < 15; ++r) {
        for (int c = r; c < 15; ++c) A[r][c] += weigh[i] * p[r] * p[c];
        A[r][15] += weigh[i] * p[r] * at[i][2];
      }
    }
    for (int r = 0; r < 15; ++r) A[r][r] += 1e-6 * at.size();
    if (!solved<15>(A, m.k)) break;
    for (size_t i = 0; i < at.size(); ++i) e[i] = std::fabs(m.at(at[i][0], at[i][1]) - at[i][2]);
    std::vector<double> s = e;
    const double c = std::max(0.12, 4 * shareOf(s, 0.5));
    for (size_t i = 0; i < at.size(); ++i) weigh[i] = e[i] < c ? (1 - e[i] * e[i] / (c * c)) * (1 - e[i] * e[i] / (c * c)) : 0;
  }
  return m;
}
double around(double a) { return std::remainder(a, 6.283185307179586); }

struct Spot { double x, y, z, lean; bool in; };
constexpr double kLevel = 0.06;  // mm: this near a bent sheet the wall is level

// A sheet that was flat is a cone (or, its tip far away, a cylinder): z = c + r h(turn) about the tip.
// most: the one that most spots lie on, whatever the others do (gives back the share that does not).
double fitCone(const std::vector<Spot>& s, vec2 mid, double th, double far, FlatFit& f, bool most_ = false) {
  f.ax = mid.x + far * std::cos(th), f.ay = mid.y + far * std::sin(th), f.r0 = std::fabs(far), f.p0 = std::atan2(mid.y - f.ay, mid.x - f.ax);
  const size_t n = s.size();
  std::vector<std::array<double, 6>> M(n);
  std::vector<double> e(n, 0);
  double most = 0, least = 1e9;
  for (size_t i = 0; i < n; ++i) {
    const double r = std::hypot(s[i].x - f.ax, s[i].y - f.ay), d = around(std::atan2(s[i].y - f.ay, s[i].x - f.ax) - f.p0);
    M[i][0] = r, M[i][1] = d, most = std::max(most, std::fabs(d)), least = std::min(least, r);
  }
  if (least < 15 || most > 1.4 || most < 1e-9) return 1e9;
  f.s = most;
  for (auto& m : M) {
    const double r = m[0], d = m[1] / most;
    m = {1, r - f.r0, r / f.r0 * d, r / f.r0 * d * d, r / f.r0 * d * d * d, r / f.r0 * d * d * d * d};
  }
  for (int turn = 0; turn < 7; ++turn) {
    double A[6][7] = {}, near2 = 0;
    if (most_ && turn) {
      std::vector<double> all(n);
      for (size_t i = 0; i < n; ++i) all[i] = std::fabs(e[i]);
      near2 = std::max(0.04, shareOf(all, 0.85));
    }
    for (size_t i = 0; i < n; ++i) {
      // (weighed towards the worst of it, inside the window)
      const double a = std::fabs(e[i]) + 0.02, w = most_ ? (!turn || std::fabs(e[i]) <= near2 ? 1 : 0) : !turn ? (s[i].in ? 1 : 0.015) : s[i].in ? a * a * a * a : 1.6e-7;
      for (int r = 0; r < 6; ++r) {
        for (int c = r; c < 6; ++c) A[r][c] += w * M[i][r] * M[i][c];
        A[r][6] += w * M[i][r] * s[i].z;
      }
    }
    if (!solved<6>(A, f.co)) return 1e9;
    for (size_t i = 0; i < n; ++i) {
      double v = 0;
      for (int c = 0; c < 6; ++c) v += M[i][c] * f.co[c];
      e[i] = (v - s[i].z) / s[i].lean;
    }
  }
  std::vector<double> in;
  for (size_t i = 0; i < n; ++i)
    if (s[i].in) in.push_back(std::fabs(e[i]));
  if (most_) return double(std::count_if(in.begin(), in.end(), [](double v) { return v > kLevel; })) / double(n);
  return shareOf(in, 0.995);
}
}  // namespace

double FlatFit::depth(double x, double y) const {
  const double r = std::hypot(x - ax, y - ay), d = around(std::atan2(y - ay, x - ax) - p0) / s;
  return co[0] + co[1] * (r - r0) + r / r0 * d * (co[2] + d * (co[3] + d * (co[4] + d * co[5]))) + tilt[0] * x + tilt[1] * y + tilt[2] + lift;
}
vec2 FlatFit::roll(double x, double y) const {
  const double r = std::hypot(x - ax, y - ay), d = around(std::atan2(y - ay, x - ax) - p0);
  const double q = std::clamp((d / span + 1) / 2, 0.0, 1.0) * (turn.size() - 1);
  const size_t i = std::min(turn.size() - 2, size_t(q));
  const double k = q - i, a = turn[i] + k * (turn[i + 1] - turn[i]), l = r * (far[i] + k * (far[i + 1] - far[i]));
  return {l * std::cos(a) - r0 * far[far.size() / 2], l * std::sin(a)};
}

std::shared_ptr<const FlatFit> flatFit(Car& car, Said& said, int self, double sheet, double gap, double glue, double apart) {
  const auto fit = [&](bool mayLie) {
    const Win& w = car.wins[self];
    const Grid& g = w.grid;
    FlatFit best;
    std::vector<Spot> few, many;
    size_t inside = 0;
    for (size_t q = 0; q < g.size(); ++q) inside += w.side[q] < 0;
    const Smooth shape = smoothOf(w);
    const auto take = [&](size_t want) {
      std::vector<Spot> s;
      const int k = std::max(1, int(std::sqrt(double(inside) / want)));
      for (int j = 0; j < g.ny; j += k)
        for (int i = 0; i < g.nx; i += k)
          if (const size_t q = g.at(i, j); w.side[q] < glue) s.push_back({g.x(i), g.y(j), shape.at(g.x(i), g.y(j)), w.lean[q], w.side[q] < 0});
      return s;
    };
    few = take(700), many = take(4000);
    vec2 mid{0, 0};
    for (const vec2& p : w.opening[0]) mid = mid + p / double(w.opening[0].size());
    // The best cone through the spots, looked for coarsely and then closer in round the best few.
    const auto nearest = [&](const std::vector<Spot>& few, const std::vector<Spot>& many, bool most, FlatFit& to, double& far) {
      struct Try { double off = 1e9, th = 0, far = 0; };
      const std::vector<double> fars{-60, -100, -180, -400, 5000, 400, 180, 100, 60};
      std::vector<Try> tries(36 * fars.size());
      tbb::parallel_for(size_t(0), tries.size(), [&](size_t k) {
        Try& t = tries[k];
        t.th = double(k / fars.size()) * 5 / kDeg, t.far = fars[k % fars.size()];
        FlatFit f;
        t.off = fitCone(few, mid, t.th, t.far, f, most);
      });
      std::sort(tries.begin(), tries.end(), [](const Try& a, const Try& b) { return a.off < b.off; });
      std::vector<Try> fine;
      for (size_t k = 0; k < std::min<size_t>(4, tries.size()); ++k)
        for (const double d : {-2.5, -1.2, 0.0, 1.2, 2.5})
          for (const double m : {0.8, 1.0, 1.3}) fine.push_back({1e9, tries[k].th + d / kDeg, tries[k].far * (tries[k].far > 4000 ? 1 : m)});
      std::vector<FlatFit> fits(fine.size());
      tbb::parallel_for(size_t(0), fine.size(), [&](size_t k) { fine[k].off = fitCone(many, mid, fine[k].th, fine[k].far, fits[k], most); });
      size_t at = 0;
      for (size_t k = 1; k < fine.size(); ++k)
        if (fine[k].off < fine[at].off) at = k;
      to = fits[at], far = fine[at].far;
      return fine[at].off;
    };
    double tip = 0;
    if (const double off = nearest(few, many, false, best, tip); off > 1e8) return FlatFit{};
    else best.off = off;
    // A level edge (windowseat.cpp): one bent sheet lies on most of the wall round the window. That is how it goes in,
    // also where it leaves the shape of the glass the model had.
    if (mayLie) {
      const Between between(car, self);
      std::vector<Spot> all;
      for (size_t q = 0; q < g.size(); ++q) {
        const double x = g.x(int(q % g.nx)), y = g.y(int(q / g.nx));
        if (w.side[q] > 0.15 && w.side[q] < std::min(glue, 1.1) && there(w.wall[q]) && w.wall[q] - w.skin[q] < 4 && !(between.any() && between.at(w.on(x, y, w.wall[q])) < apart)) all.push_back({x, y, w.wall[q], w.lean[q], true});
      }
      const auto some = [&](size_t want) {
        std::vector<Spot> s;
        for (size_t i = 0, k = std::max<size_t>(1, all.size() / want); i < all.size(); i += k) s.push_back(all[i]);
        return s;
      };
      FlatFit on;
      double far = 0;
      if (all.size() > 200 && nearest(some(700), some(3000), true, on, far) < 0.2) {
        std::vector<double> d;
        double lean = 0;
        for (const Spot& p : many)
          if (p.in) d.push_back((on.depth(p.x, p.y) - p.z) / p.lean), lean += p.lean;
        const double off = (shareOf(d, 0.995) - shareOf(d, 0.005)) / 2;
        if (off < 1) lean /= double(d.size()), best = on, best.off = off, best.level = true, best.lift = gap * lean, tip = far;
      }
    }
    // Set against the wall: leaning a little (it stays the same cone), so it is nowhere closer than the gap
    // and as near as it gets everywhere else.
    struct Lip { double x, y, need, lean; };
    std::vector<Lip> lip;
    if (!best.level) {
      const Between between(car, self);
      std::vector<size_t> cells;
      for (size_t q = 0; q < g.size(); ++q)
        if (w.side[q] > 0.05 && w.side[q] < glue && there(w.wall[q]) && w.wall[q] - w.skin[q] < 4) cells.push_back(q);
      const size_t k = std::max<size_t>(1, cells.size() / 3000);
      for (size_t i = 0; i < cells.size(); i += k) {
        const size_t q = cells[i];
        const double x = g.x(int(q % g.nx)), y = g.y(int(q / g.nx));
        if (between.any() && between.at(w.on(x, y, w.back[q])) < apart) continue;
        lip.push_back({x, y, w.back[q] - best.depth(x, y), w.lean[q]});
      }
    }
    if (best.level) {
      // (it lies as it lies)
    } else if (lip.empty()) {
      best.lift = (w.thickWall + gap);
    } else {
      const auto cost = [&](double a, double b, double* up) {
        double most = -1e9, sum = 0;
        for (const Lip& l : lip) most = std::max(most, l.need + gap * l.lean - a * (l.x - mid.x) - b * (l.y - mid.y));
        for (const Lip& l : lip) sum += a * (l.x - mid.x) + b * (l.y - mid.y) + most - l.need;
        if (up) *up = most;
        return sum / lip.size() + 2 * std::hypot(a, b);
      };
      double a = 0, b = 0, now = cost(0, 0, nullptr);
      for (double step = 0.02; step > 0.0008; step /= 2)
        for (bool better = true; better;) {
          better = false;
          for (const auto& [da, db] : {std::pair{1, 0}, {-1, 0}, {0, 1}, {0, -1}, {1, 1}, {-1, -1}, {1, -1}, {-1, 1}}) {
            const double p = a + da * step, q = b + db * step;
            if (std::hypot(p, q) > 0.052) continue;  // (3 degrees)
            if (const double c = cost(p, q, nullptr); c < now - 1e-6) now = c, a = p, b = q, better = true;
          }
        }
      cost(a, b, &best.lift);
      best.tilt[0] = a, best.tilt[1] = b, best.tilt[2] = -a * mid.x - b * mid.y;
    }
    // Rolled out: the rulings turn about the tip by the angle between them in space.
    {
      constexpr int n = 4001;
      best.span = 1.6 * best.s;
      std::vector<double> h(n), dh(n), step(n);
      const double dz = 2 * best.span / (n - 1);
      for (int i = 0; i < n; ++i) {
        const double p = -best.span + i * dz, d = p / best.s, o = best.p0 + p;
        h[i] = best.co[1] + d * (best.co[2] + d * (best.co[3] + d * (best.co[4] + d * best.co[5]))) / best.r0 + best.tilt[0] * std::cos(o) + best.tilt[1] * std::sin(o);
      }
      for (int i = 0; i < n; ++i) dh[i] = i == 0 ? (h[1] - h[0]) / dz : i == n - 1 ? (h[i] - h[i - 1]) / dz : (h[i + 1] - h[i - 1]) / (2 * dz), step[i] = std::sqrt(1 + h[i] * h[i] + dh[i] * dh[i]) / (1 + h[i] * h[i]);
      best.turn.assign(n, 0), best.far.resize(n);
      for (int i = 1; i < n; ++i) best.turn[i] = best.turn[i - 1] + (step[i] + step[i - 1]) / 2 * dz;
      const double m = best.turn[n / 2];
      double bend = 1e-4;
      for (int i = 0; i < n; ++i) {
        best.turn[i] -= m, best.far[i] = std::sqrt(1 + h[i] * h[i]);
        if (i > 0 && i < n - 1 && std::fabs(-best.span + i * dz) < 0.97 * best.s)
          bend = std::max(bend, std::fabs((h[i + 1] - 2 * h[i] + h[i - 1]) / (dz * dz) + h[i]) * std::sqrt(1 + h[i] * h[i]) / (best.r0 * std::pow(1 + h[i] * h[i] + dh[i] * dh[i], 1.5)));
      }
      best.radius = 1 / bend;
      best.type = best.radius > 2000 ? "plane" : std::fabs(tip) > 4000 ? "cylinder" : "cone";
    }
    const Domain d = domainOf(car, self, glue, gap, apart, sheet, [&](size_t q) {
      const double z = best.depth(g.x(int(q % g.nx)), g.y(int(q / g.nx)));
      return std::array<double, 2>{z, z + sheet * w.lean[q]};
    }, false, best.level);
    const Polygons on = d.area.ToPolygons();
    if (on.empty()) return best;
    best.area = on[0];
    best.glue = glueOf(w, glue, [&](size_t q, double x, double y) { return edgeDistance(on, x, y) < 0.03 ? 0 : d.why[q] ? int(d.why[q]) : 4; });
    const auto gapAt = [&](double x, double y) { return (best.depth(x, y) - sample(g, w.back, x, y)) / sample(g, w.lean, x, y); };
    for (size_t q = 0; q < g.size(); ++q) {
      const double x = g.x(int(q % g.nx)), y = g.y(int(q / g.nx));
      if (w.side[q] > 0.05 && w.side[q] < glue && there(w.wall[q]) && edgeDistance(on, x, y) < 0) best.gaps.push_back(gapAt(x, y));
    }
    // (looked at in every cell now: no closer than the gap anywhere)
    if (!best.gaps.empty()) {
      const double more = std::max(0.0, (best.level ? std::min(gap, 0.03) : gap) - *std::min_element(best.gaps.begin(), best.gaps.end()));
      best.lift += more;
      for (double& v : best.gaps) v += more;
    }
    const std::vector<vec2> ring = along(w.opening[0], int(best.glue.wide.size()));
    best.edgeGap.resize(ring.size());
    // (the widest over its glue edge there)
    for (size_t i = 0; i < ring.size(); ++i) {
      const vec2 t = ring[(i + 1) % ring.size()] - ring[(i + ring.size() - 1) % ring.size()];
      const double l = std::max(1e-9, std::hypot(t.x, t.y));
      best.edgeGap[i] = gapAt(ring[i].x, ring[i].y);
      for (double d = 0.15; d < best.glue.wide[i]; d += 0.15) best.edgeGap[i] = std::max(best.edgeGap[i], gapAt(ring[i].x + t.y / l * d, ring[i].y - t.x / l * d));
    }
    best.ok = true;
    return best;
  };
  return stage<FlatFit>(car, said, "flat:" + car.wins[self].key, keyOf({sheet, gap, glue, apart}), "flat", [&] {
    // (what lies on only part of the wall, or bends too sharply for it, is set against the wall as any other)
    FlatFit f = fit(true);
    return f.level && (!f.ok || f.radius < 5 || shareOf(f.gaps, 0.5) > gap + 0.15) ? fit(false) : f;
  });
}

namespace {
One flatFor(Car& car, Said& said, int self, const Sizes& z) {
  const Win& w = car.wins[self];
  if (!w.inside()) return no(w, "kind");
  if (const char* c = w.shut()) return no(w, c);
  const std::shared_ptr<const FlatFit> f = flatFit(car, said, self, z.sheet, z.gapFlat, z.glue, z.apart);
  if (!f->ok) return no(w, "no-room");
  One o;
  const auto wide = runsOf(f->glue.at, [&](size_t i) { return f->edgeGap[i] > 0.5; });
  if (f->off > z.limit && !f->level) {
    o.told = {{"key", w.key}, {"made", false}, {"why", {{"code", "curved"}, {"off", f->off}, {"lines", wide}}}, {"off", f->off}, {"level", f->level}, {"type", f->type}, {"radius", f->radius}};
    return o;
  }
  const CrossSection area(Polygons{f->area});
  const Polygons on = area.ToPolygons();
  Heights own(w.grid.size());
  tbb::parallel_for(size_t(0), own.size(), [&](size_t q) { own[q] = (float)f->depth(w.grid.x(int(q % w.grid.nx)), w.grid.y(int(q / w.grid.nx))); });
  const std::vector<vec2> pts = detail(w.grid, own, [&](double x, double y) { return edgeDistance(on, x, y) < -0.1; }, 0.003, 48);
  o.glass = meshOf(plate(w, area, pts, {}, [&](double x, double y) {
    const double a = f->depth(x, y), e = 0.05, sx = (f->depth(x + e, y) - a) / e, sy = (f->depth(x, y + e) - a) / e;
    return std::array<double, 2>{a, a + z.sheet * std::sqrt(1 + sx * sx + sy * sy)};
  }));
  if (o.glass.idx.empty()) return no(w, "no-room");
  // The outlines rolled out, as seen from outside, the window's top up.
  const vec2 up = upOf(w);
  const auto flatOut = [&](const SimplePolygon& ring) {
    SimplePolygon r;
    for (const vec2& p : spaced(ring, 0.25)) {
      const vec2 q = f->roll(p.x, p.y);
      r.push_back({q.x, -q.y});
    }
    return r;
  };
  vec2 mid{0, 0};
  for (const vec2& p : w.opening[0]) mid = mid + p / double(w.opening[0].size());
  vec2 a = f->roll(mid.x, mid.y), b = f->roll(mid.x + up.x, mid.y + up.y);
  a.y = -a.y, b.y = -b.y;
  const double turn = 90 - std::atan2(b.y - a.y, b.x - a.x) * kDeg;
  CrossSection cut = CrossSection::NonZero(flatOut(f->area)), see = CrossSection::NonZero(flatOut(w.opening[0]));
  if (cut.IsEmpty()) cut = CrossSection(ccw(flatOut(f->area)));
  if (see.IsEmpty()) see = CrossSection(ccw(flatOut(w.opening[0])));
  cut = cut.Rotate(turn), see = see.Rotate(turn);
  const manifold::Rect r = cut.Bounds();
  const vec2 to{-(r.min.x + r.max.x) / 2, -(r.min.y + r.max.y) / 2};
  cut = cut.Translate(to), see = see.Translate(to);
  const double W = r.max.x - r.min.x, H = r.max.y - r.min.y;
  Manifold t = Manifold::Extrude(cut.ToPolygons(), z.templ);
  // (its name, where it fits)
  for (double high = 4; high > 1.4; high -= 0.5) {
    const CrossSection text = letters(w.label, high);
    if (text.IsEmpty()) break;
    bool cutIn = false;
    for (const double y : {0.0, -0.2, 0.2})
      for (const double x : {0.0, -0.2, 0.2}) {
        const CrossSection here = text.Translate({x * W, y * H});
        if (cutIn || !(here.Offset(0.6, JoinType::Round, 2, {32}) - cut).IsEmpty()) continue;
        t = t - Manifold::Extrude(here.ToPolygons(), 2).Translate({0, 0, z.templ - 0.5}), cutIn = true;
      }
    if (cutIn) break;
  }
  o.print = meshOf(t);
  o.piece = std::make_shared<Piece>();
  o.piece->name = "flat:" + w.key, o.piece->glass = o.glass, o.piece->print = o.print, o.piece->label = w.label, o.piece->windows = {self}, o.piece->cut = cut.ToPolygons(), o.piece->window = see.ToPolygons();
  o.piece->edge = edgeOf(w, area, [&](double x, double y) { return f->depth(x, y); });
  const auto told = [](const Polygons& p) {
    json l = json::array();
    if (!p.empty())
      for (const vec2& q : p[0]) l.push_back({std::round(q.x * 1000) / 1000, std::round(q.y * 1000) / 1000});
    return l;
  };
  std::vector<double> gaps = f->gaps;
  // (on a level edge a single corner the wall steps away in does not count)
  const double most = shareOf(gaps, f->level ? 0.95 : 1);
  o.told = {{"key", w.key}, {"made", true}, {"why", nullptr}, {"off", f->off}, {"level", f->level}, {"type", f->type}, {"radius", f->radius}, {"size", {W, H}}, {"depth", depthOf(w, o.glass)},
            {"gap", {{"least", shareOf(gaps, 0)}, {"median", shareOf(gaps, 0.5)}, {"p95", shareOf(gaps, 0.95)}, {"most", most}, {"lines", wide}}}, {"glue", f->glue.told(z.warn, true)}, {"cut", told(o.piece->cut)}, {"window", told(o.piece->window)}, {"up", {0, 1}}};
  if (most > 0.5) o.warnings.push_back({{"code", "gap-wide"}, {"keys", {w.key}}, {"most", most}});
  if (const json weak = f->glue.warns(w.key, z.warn); !weak.is_null()) o.warnings.push_back(weak);
  return o;
}

enum Way { ByBuck, ByFlat, ByPrint };
const char* const kWay[] = {"buck", "flat", "print"};

Ones oneOf(Car& car, Said& said, int k, Way way, const Sizes& z) {
  const std::string name = std::string(kWay[way]) + ":" + car.wins[k].key;
  const std::string key = way == ByBuck ? keyOf({z.sheet, z.room, z.glue, z.warn, z.forward, z.skirt, z.draft, z.plate, z.border, z.airTop, z.airBelow, z.airGroove, z.apart})
                          : way == ByFlat ? keyOf({z.sheet, z.gapFlat, z.glue, z.warn, z.apart, z.limit, z.templ})
                                          : keyOf({z.thick, z.least, z.gapPrint, z.glue, z.warn, z.apart});
  Ones o = stage<One>(car, said, "one:" + name, key, "piece", [&] { return way == ByBuck ? buckFor(car, k, z) : way == ByFlat ? flatFor(car, said, k, z) : printFor(car, k, z); });
  std::lock_guard<std::mutex> hold(car.lock);
  if (o->piece) car.pieces[name] = o->piece;
  else car.pieces.erase(name);
  return o;
}

QueryOut ones(const nlohmann::json& params, Way way) {
  const std::shared_ptr<Car> car = carOf(params);
  if (!car) return gone();
  Said said;
  QueryOut out;
  const Sizes z(params);
  const std::vector<int> keys = chosen(*car, params);
  std::vector<Ones> all(keys.size());
  tbb::parallel_for(size_t(0), keys.size(), [&](size_t i) { all[i] = oneOf(*car, said, keys[i], way, z); }, tbb::simple_partitioner());
  json list = json::array();
  out.value["meshes"] = json::array();
  for (const Ones& o : all) {
    list.push_back(o->told);
    for (const json& w : o->warnings) said.warnings.push_back(w);
    if (!o->piece) continue;
    if (way == ByBuck) put(out, o->piece->name, "buck", o->buck);
    put(out, o->piece->name, "glass", o->glass);
    if (way == ByBuck) put(out, o->piece->name, "off", o->off);
    put(out, o->piece->name, "print", o->print);
  }
  // Two that touch: printed ones cannot give way.
  if (way == ByPrint)
    for (size_t a = 0; a < all.size(); ++a)
      for (size_t b = a + 1; b < all.size(); ++b) {
        if (!all[a]->piece || !all[b]->piece) continue;
        const Bounds p = boundsOf(all[a]->glass.pos), q = boundsOf(all[b]->glass.pos);
        bool far = false;
        for (int k = 0; k < 3; ++k) far = far || p.min[k] > q.max[k] + 0.1 || q.min[k] > p.max[k] + 0.1;
        if (far) continue;
        const MeshBVH tree(all[b]->glass.pos, all[b]->glass.idx);
        double least = 9;
        for (size_t i = 0; i < all[a]->glass.pos.size(); i += 3) {
          const float* v = &all[a]->glass.pos[i];
          if (const auto h = tree.closestPointToPoint({v[0], v[1], v[2]}, 0.1)) least = std::min(least, h->distance);
        }
        if (least < 0.1) said.warnings.push_back({{"code", "touch"}, {"keys", {car->wins[keys[a]].key, car->wins[keys[b]].key}}, {"apart", least}});
      }
  out.value["pieces"] = list;
  said.lap("made");
  said.close(out.value);
  return out;
}
}  // namespace
}  // namespace glass

using namespace glass;

QueryOut glassBuck(const Mesh&, const nlohmann::json& params) { return ones(params, ByBuck); }
QueryOut glassFlat(const Mesh&, const nlohmann::json& params) { return ones(params, ByFlat); }
QueryOut glassPrint(const Mesh&, const nlohmann::json& params) { return ones(params, ByPrint); }

// One window, every way side by side: a cut across the middle of its lower edge for each.
QueryOut glassWindow(const Mesh&, const nlohmann::json& params) {
  const std::shared_ptr<Car> car = carOf(params);
  if (!car) return gone();
  Said said;
  QueryOut out;
  const int self = car->indexOf(params.value("key", std::string()));
  if (self < 0) throw StepError("This window is not on the car any more.");
  const Win& w = car->wins[self];
  const Sizes z(params);
  std::vector<int> both{self};
  if (const int o = car->indexOf(w.pair); o >= 0) both.push_back(o);
  // The cut: out of the car to the right, up the glass.
  const vec2 up = upOf(w);
  double lo = 1e9, hi = -1e9;
  for (const vec2& p : w.opening[0]) lo = std::min(lo, p.x * up.y - p.y * up.x), hi = std::max(hi, p.x * up.y - p.y * up.x);
  const double mid = (lo + hi) / 2;
  vec2 low{0, 0};
  double down = 1e9;
  for (const vec2& p : spaced(w.opening[0], 0.05))
    if (std::fabs(p.x * up.y - p.y * up.x - mid) < 0.05 + (hi - lo) * 0.01 && p.x * up.x + p.y * up.y < down) down = p.x * up.x + p.y * up.y, low = p;
  const V3 in = w.s.inward(low.x, low.y), o = w.on(low.x, low.y, w.s.depth(low.x, low.y));
  const glass::Frame& fr = w.s.fr;
  V3 X, Y;
  double along2 = 0;
  for (int k = 0; k < 3; ++k) X[k] = -(in[0] * fr.u[k] + in[1] * fr.v[k] + in[2] * fr.w[k]), Y[k] = up.x * fr.u[k] + up.y * fr.v[k], along2 += X[k] * Y[k];
  for (int k = 0; k < 3; ++k) Y[k] -= along2 * X[k];
  const double l = std::sqrt(Y[0] * Y[0] + Y[1] * Y[1] + Y[2] * Y[2]);
  for (double& v : Y) v /= l;
  const CrossSection box = CrossSection(Polygons{{{-5, -3}, {3, -3}, {3, 5}, {-5, 5}}});
  const auto section = [&](const Mesh& m) {
    json all = json::array();
    if (m.idx.empty()) return all;
    for (const SimplePolygon& r : (CrossSection::NonZero(sliceOf(m, o, X, Y)) ^ box).Simplify(0.005).ToPolygons()) {
      json ring = json::array();
      for (const vec2& p : r) ring.push_back({std::round(p.x * 1000) / 1000, std::round(p.y * 1000) / 1000});
      all.push_back(ring);
    }
    return all;
  };
  const json body = section(car->mesh);
  said.lap("body");
  json ways = json::object();
  std::vector<json> got(3);
  tbb::parallel_for(0, 3, [&](int way) {
    json r{{"can", false}, {"why", nullptr}, {"depth", nullptr}, {"glue", nullptr}, {"section", nullptr}};
    std::vector<Ones> all(both.size());
    tbb::parallel_for(size_t(0), both.size(), [&](size_t i) { all[i] = oneOf(*car, said, both[i], Way(way), z); });
    r["can"] = std::all_of(all.begin(), all.end(), [](const Ones& a) { return a->piece != nullptr; });
    double depth = -9, weak = 0, gap = 0, through = 1;
    for (const Ones& a : all) {
      if (!a->piece) {
        r["why"] = a->told["why"]["code"];
        if (a->told["why"].contains("off")) r["off"] = a->told["why"]["off"];
        continue;
      }
      if (a->told["depth"].is_object()) depth = std::max(depth, a->told["depth"]["median"].get<double>());
      weak = std::max(weak, a->told["glue"]["weak"].get<double>());
      if (way == ByFlat) gap = std::max(gap, a->told["gap"]["most"].get<double>());
      if (way == ByPrint) through = std::min(through, a->told["through"].get<double>());
    }
    if (r["can"].get<bool>()) {
      r["depth"] = depth, r["glue"] = {{"weak", weak}}, r["section"] = {{"body", body}, {"glass", section(all[0]->glass)}};
      if (way == ByFlat) r["gapMost"] = gap;
      if (way == ByPrint) r["through"] = through;
    }
    got[way] = r;
  });
  for (int k = 0; k < 3; ++k) ways[kWay[k]] = got[k];
  // The cabin's glass as it was last made; without one, from how deep it would lie.
  json c{{"can", false}, {"why", nullptr}, {"depth", nullptr}, {"glue", nullptr}, {"section", nullptr}, {"estimate", false}};
  std::shared_ptr<const Piece> cabin;
  if (const auto it = car->pieces.find("cabin"); it != car->pieces.end() && std::find(it->second->windows.begin(), it->second->windows.end(), self) != it->second->windows.end()) cabin = it->second;
  if (!w.inside()) c["why"] = "kind";
  else if (w.solid > 0.5) c["why"] = "solid";
  else if (cabin) {
    double deep = 0;
    for (const int k : both)
      if (const json d = depthOf(car->wins[k], cabin->glass); d.is_object()) deep = std::max(deep, d["median"].get<double>());
    c["can"] = true, c["depth"] = deep, c["section"] = {{"body", body}, {"glass", section(cabin->glass)}};
  } else {
    const double deep = cabinDepth(*car, self, w.thickWall + z.room);
    const CrossSection area = largest(CrossSection(w.opening).Offset(z.glue, JoinType::Round, 2, {32}));
    std::vector<vec2> pts;
    for (const vec2& p : along(w.opening[0], 60)) pts.push_back(p);
    const Mesh m = meshOf(plate(w, area, pts, {}, [&](double x, double y) {
      const double s = sample(w.grid, w.skin, x, y), n = sample(w.grid, w.lean, x, y);
      const double at = edgeDistance(w.opening, x, y) < 0 ? s + deep * n : std::max(s + deep * n, sample(w.grid, w.back, x, y) + z.room * n);
      return std::array<double, 2>{at, at + z.sheet * n};
    }));
    c["can"] = true, c["estimate"] = true, c["depth"] = deep, c["section"] = {{"body", body}, {"glass", section(m)}};
  }
  ways["cabin"] = c;
  out.value = {{"key", w.key}, {"ways", ways}};
  said.lap("ways");
  said.close(out.value);
  return out;
}

}  // namespace anvil
