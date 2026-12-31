#include "chassisbody.h"

#include <algorithm>
#include <cmath>
#include <deque>
#include <numeric>

#include "queries.h"

namespace anvil {
namespace chassis {

// ------------------------------------------------------------ triangles

P3 nearestOn(const Tri& t, const P3& p) {  // (Ericson, Real-Time Collision Detection 5.1.5)
  const P3 &a = t.p[0], &b = t.p[1], &c = t.p[2], ab = less(b, a), ac = less(c, a), ap = less(p, a);
  const double d1 = dot(ab, ap), d2 = dot(ac, ap);
  if (d1 <= 0 && d2 <= 0) return a;
  const P3 bp = less(p, b);
  const double d3 = dot(ab, bp), d4 = dot(ac, bp);
  if (d3 >= 0 && d4 <= d3) return b;
  const double vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0 && d1 > d3) return plus(a, ab, d1 / (d1 - d3));
  const P3 cp = less(p, c);
  const double d5 = dot(ab, cp), d6 = dot(ac, cp);
  if (d6 >= 0 && d5 <= d6) return c;
  const double vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0 && d2 > d6) return plus(a, ac, d2 / (d2 - d6));
  const double va = d3 * d6 - d5 * d4;
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0 && (d4 - d3) + (d5 - d6) > 0) return plus(b, less(c, b), (d4 - d3) / ((d4 - d3) + (d5 - d6)));
  const double all = va + vb + vc;
  if (!(all > 0)) return a;
  return plus(plus(a, ab, vb / all), ac, vc / all);
}

namespace {
double apart2(const P3& a, const P3& b) {
  const P3 d = less(a, b);
  return dot(d, d);
}

// The least distance between two edges, squared (Ericson 5.1.9).
double edges2(const P3& p1, const P3& q1, const P3& p2, const P3& q2) {
  const P3 d1 = less(q1, p1), d2 = less(q2, p2), r = less(p1, p2);
  const double a = dot(d1, d1), e = dot(d2, d2), f = dot(d2, r);
  double s = 0, t = 0;
  if (a <= 1e-24 && e <= 1e-24) return dot(r, r);
  if (a <= 1e-24) t = std::clamp(f / e, 0.0, 1.0);
  else {
    const double c = dot(d1, r);
    if (e <= 1e-24) s = std::clamp(-c / a, 0.0, 1.0);
    else {
      const double b = dot(d1, d2), den = a * e - b * b;
      if (den > 1e-14 * a * e) s = std::clamp((b * f - c * e) / den, 0.0, 1.0);
      t = (b * s + f) / e;
      if (t < 0) t = 0, s = std::clamp(-c / a, 0.0, 1.0);
      else if (t > 1) t = 1, s = std::clamp((b - c) / a, 0.0, 1.0);
    }
  }
  return apart2(plus(p1, d1, s), plus(p2, d2, t));
}

bool crosses(const P3& p, const P3& q, const Tri& t) {
  const P3 n = cross(less(t.p[1], t.p[0]), less(t.p[2], t.p[0]));
  const double a = dot(n, less(p, t.p[0])), b = dot(n, less(q, t.p[0]));
  if ((a > 0) == (b > 0) || a == b) return false;
  const P3 x = plus(p, less(q, p), a / (a - b));
  for (int k = 0; k < 3; ++k)
    if (dot(n, cross(less(t.p[(k + 1) % 3], t.p[k]), less(x, t.p[k]))) < 0) return false;
  return true;
}
}  // namespace

double pointTri(const P3& p, const Tri& t) { return std::sqrt(apart2(p, nearestOn(t, p))); }

double triTri(const Tri& a, const Tri& b) {
  if (boxOf(a).apart2(boxOf(b)) == 0)
    for (int k = 0; k < 3; ++k)
      if (crosses(a.p[k], a.p[(k + 1) % 3], b) || crosses(b.p[k], b.p[(k + 1) % 3], a)) return 0;
  double least = 1e30;
  for (int k = 0; k < 3; ++k) least = std::min({least, apart2(a.p[k], nearestOn(b, a.p[k])), apart2(b.p[k], nearestOn(a, b.p[k]))});
  for (int i = 0; i < 3; ++i)
    for (int j = 0; j < 3; ++j) least = std::min(least, edges2(a.p[i], a.p[(i + 1) % 3], b.p[j], b.p[(j + 1) % 3]));
  return std::sqrt(least);
}

void Box::add(const P3& p) {
  for (int k = 0; k < 3; ++k) lo[k] = std::min(lo[k], p[k]), hi[k] = std::max(hi[k], p[k]);
}
void Box::add(const Box& b) { add(b.lo), add(b.hi); }
double Box::apart2(const Box& b) const {
  double s = 0;
  for (int k = 0; k < 3; ++k) {
    const double d = std::max({0.0, lo[k] - b.hi[k], b.lo[k] - hi[k]});
    s += d * d;
  }
  return s;
}
bool Box::meets(const Box& b, double reach) const {
  for (int k = 0; k < 3; ++k)
    if (lo[k] - reach > b.hi[k] || b.lo[k] - reach > hi[k]) return false;
  return true;
}
Box boxOf(const Tri& t) {
  Box b;
  for (const P3& p : t.p) b.add(p);
  return b;
}

// ------------------------------------------------------------ the tree

TriTree::TriTree(const Mesh& mesh) {
  const uint32_t F = (uint32_t)mesh.faceCount();
  std::vector<Tri> all(F);
  for (uint32_t f = 0; f < F; ++f) all[f] = triOf(mesh, f);
  std::vector<uint32_t> order(F);
  std::iota(order.begin(), order.end(), 0u);
  nodes_.reserve(F);
  if (F) build(0, F, order, all);
  else nodes_.push_back({Box{}, 0, 0, 0, 0});
  tris_.resize(F), slot_.resize(F);
  for (uint32_t i = 0; i < F; ++i) tris_[i] = all[order[i]], slot_[order[i]] = i;
  face_ = std::move(order);
}

uint32_t TriTree::build(uint32_t start, uint32_t count, std::vector<uint32_t>& order, const std::vector<Tri>& all) {
  const uint32_t id = (uint32_t)nodes_.size();
  nodes_.push_back({});
  Box box, mids;
  for (uint32_t i = start; i < start + count; ++i) box.add(boxOf(all[order[i]])), mids.add(middle(all[order[i]]));
  Node n{box, start, count, 0, 0};
  if (count > 4) {
    int axis = 0;
    for (int k = 1; k < 3; ++k)
      if (mids.hi[k] - mids.lo[k] > mids.hi[axis] - mids.lo[axis]) axis = k;
    const uint32_t half = count / 2;
    std::nth_element(order.begin() + start, order.begin() + start + half, order.begin() + start + count, [&](uint32_t a, uint32_t b) {
      const double p = middle(all[a])[axis], q = middle(all[b])[axis];
      return p != q ? p < q : a < b;
    });
    n.count = 0;
    n.left = build(start, half, order, all);
    n.right = build(start + half, count - half, order, all);
  }
  nodes_[id] = n;
  return id;
}

template <class Leaf>
void TriTree::search(const Box& from, double& limit2, const Leaf& leaf) const {
  if (tris_.empty()) return;
  struct At {
    uint32_t node;
    double d2;
  };
  At stack[128];
  int top = 0;
  stack[top++] = {0, nodes_[0].box.apart2(from)};
  while (top) {
    const At a = stack[--top];
    if (a.d2 >= limit2) continue;
    const Node& n = nodes_[a.node];
    if (n.count) {
      for (uint32_t i = n.start; i < n.start + n.count; ++i)
        if (leaf(i)) return;
      continue;
    }
    const At l{n.left, nodes_[n.left].box.apart2(from)}, r{n.right, nodes_[n.right].box.apart2(from)};
    // (the nearer one first)
    const bool swap = r.d2 < l.d2;
    stack[top++] = swap ? l : r;
    stack[top++] = swap ? r : l;
  }
}

TriTree::Near TriTree::nearest(const P3& p, double limit) const {
  Near best{limit, 0, p};
  double limit2 = limit * limit;
  Box b;
  b.add(p);
  search(b, limit2, [&](uint32_t i) {
    const P3 q = nearestOn(tris_[i], p);
    const double d2 = apart2(p, q);
    if (d2 < limit2) limit2 = d2, best = {std::sqrt(d2), face_[i], q};
    return false;
  });
  return best;
}

TriTree::Near TriTree::nearest(const Tri& t, double limit, double enough) const {
  Near best{limit, 0, t.p[0]};
  double limit2 = limit * limit;
  const Box b = boxOf(t);
  search(b, limit2, [&](uint32_t i) {
    if (boxOf(tris_[i]).apart2(b) >= limit2) return false;
    const double d = triTri(tris_[i], t);
    if (d < best.d) best.d = d, best.face = face_[i], limit2 = d * d;
    return best.d < enough;
  });
  return best;
}

Placed::Placed(Mesh m) : mesh(std::move(m)), tree(mesh), winding(mesh.pos, mesh.idx) {
  const Parts ps = partsOf(mesh.faceCount(), pairEdges(mesh.idx, mesh.vertexCount(), &mesh.pos).twins);
  std::vector<uint8_t> seen(ps.sizes.size(), 0);
  for (size_t f = 0; f < ps.part.size(); ++f)
    if (!seen[ps.part[f]]) seen[ps.part[f]] = 1, parts.push_back(triOf(mesh, f).p[0]);
}

// ------------------------------------------------------------ tyres, guide, deck

double Shape::at(const P3& p, P3* slope) const {
  if (kind == kTyre) {
    const double dx = p[0] - x, dz = p[2] - z, far = std::hypot(dx, dz), dr = far - r, da = std::fabs(p[1] - y) - half;
    const P3 out = far > 0 ? P3{dx / far, 0, dz / far} : P3{0, 0, 1}, side{0, p[1] < y ? -1.0 : 1.0, 0};
    if (dr <= 0 || da <= 0) {
      if (slope) *slope = dr > da ? out : side;
      return std::max(dr, da);
    }
    const double d = std::hypot(dr, da);
    if (slope) *slope = plus({out[0] * dr / d, 0, out[2] * dr / d}, side, da / d);
    return d;
  }
  // (The guide needs its room square at the top edge, as Cut room for the guide makes it, and so does the deck.)
  if (kind == kGuide) {
    const double dx = p[0] - x, dy = p[1] - y, far = std::hypot(dx, dy), dr = far - r, dz = p[2] - z;
    if (slope) *slope = dr > dz ? (far > 0 ? P3{dx / far, dy / far, 0} : P3{1, 0, 0}) : P3{0, 0, 1};
    return std::max(dr, dz);
  }
  const double mid = (x0 + x1) / 2, dx = std::fabs(p[0] - mid) - (x1 - x0) / 2, dy = std::fabs(p[1]) - half, dz = p[2] - z;
  const double d = std::max({dx, dy, dz});
  if (slope) *slope = d == dz ? P3{0, 0, 1} : d == dx ? P3{p[0] < mid ? -1.0 : 1.0, 0, 0} : P3{0, p[1] < 0 ? -1.0 : 1.0, 0};
  return d;
}

Box Shape::box(double below) const {
  Box b;
  if (kind == kTyre) b.lo = {x - r, y - half, z - r}, b.hi = {x + r, y + half, z + r};
  else if (kind == kGuide) b.lo = {x - r, y - r, below}, b.hi = {x + r, y + r, z};
  else b.lo = {x0, -half, below}, b.hi = {x1, half, z};
  return b;
}

double nearestOn(const Shape& s, const Tri& t0, double limit, double enough, P3* where) {
  // The distance is never under what its slope at one place says of the others, so most of a triangle falls out at once.
  constexpr double kRight = 1e-3;
  struct Bit {
    Tri t;
    double from;  // it is not under this anywhere here
  };
  double best = limit;
  const auto look = [&](const P3& p) {
    const double d = s.at(p);
    if (d < best) {
      best = d;
      if (where) *where = p;
    }
  };
  Bit stack[96];
  int top = 0;
  stack[top++] = {t0, -1e30};
  while (top) {
    const Bit b = stack[--top];
    if (b.from >= best - kRight) continue;
    const P3 c = middle(b.t);
    P3 g;
    const double d = s.at(c, &g);
    if (d < best) {
      best = d;
      if (where) *where = c;
    }
    double from = 1e30, wide = 0;
    for (const P3& p : b.t.p) {
      const P3 v = less(p, c);
      from = std::min(from, d + dot(g, v)), wide = std::max(wide, dot(v, v));
    }
    if (from >= best - kRight) continue;
    for (const P3& p : b.t.p) look(p);
    if (best < enough) return best;
    if (from >= best - kRight || wide < 1e-8 || top + 4 > 96) continue;
    const P3 m[3] = {plus(b.t.p[0], less(b.t.p[1], b.t.p[0]), 0.5), plus(b.t.p[1], less(b.t.p[2], b.t.p[1]), 0.5), plus(b.t.p[2], less(b.t.p[0], b.t.p[2]), 0.5)};
    stack[top++] = {{{b.t.p[0], m[0], m[2]}}, from};
    stack[top++] = {{{b.t.p[1], m[1], m[0]}}, from};
    stack[top++] = {{{b.t.p[2], m[2], m[1]}}, from};
    stack[top++] = {{{m[0], m[1], m[2]}}, from};
  }
  return best;
}

// ------------------------------------------------------------ kept by its id

namespace {
struct Kept {
  std::string id;
  std::shared_ptr<const Mesh> mesh;
};
// (The last few: a chassis that was changed and changed back is still there.)
std::deque<Kept> kept;
struct Stands {
  std::string id;
  std::shared_ptr<const Placed> placed;
};
std::deque<Stands> stands;

std::shared_ptr<const Placed> placedOf(const nlohmann::json& file) {
  const std::string id = file.value("id", std::string()), at = file.dump();
  for (const Stands& s : stands)
    if (s.id == at) return s.placed;
  for (const Kept& k : kept) {
    if (k.id != id) continue;
    const std::array<double, 3> to = file.at("at").get<std::array<double, 3>>();
    const double size = file.value("k", 1.0), turn = file.value("flip", false) ? -size : size;
    if (!(size > 0)) throw StepError("The place of the chassis is damaged.");
    Mesh m = *k.mesh;
    for (size_t v = 0; v < m.vertexCount(); ++v) {
      float* p = &m.pos[v * 3];
      p[0] = float(to[0] + turn * p[0]), p[1] = float(to[1] + turn * p[1]), p[2] = float(to[2] + size * p[2]);
    }
    stands.push_front({at, std::make_shared<const Placed>(std::move(m))});
    while (stands.size() > 2) stands.pop_back();
    return stands.front().placed;
  }
  return nullptr;
}
}  // namespace

bool Chassis::meant(double x, double y) const {
  for (const Spot& s : spots)
    if (std::hypot(x - s.x, y - s.y) < s.r) return true;
  for (const Tab& t : tabs)
    if (std::fabs(x - t.x) < t.half && y * t.side > 0) return true;
  return false;
}
int Chassis::meant(const Tri& t) const {
  if (spots.empty() && tabs.empty()) return 0;
  Tri flat = t;
  for (P3& p : flat.p) p[2] = 0;
  const Box b = boxOf(flat);
  int most = 0;
  for (const Spot& s : spots) {
    if (pointTri({s.x, s.y, 0}, flat) >= s.r) continue;
    int in = 0;
    for (const P3& p : t.p) in += std::hypot(p[0] - s.x, p[1] - s.y) < s.r;
    if (in == 3) return 2;
    most = 1;
  }
  for (const Tab& q : tabs) {
    if (b.lo[0] >= q.x + q.half || b.hi[0] <= q.x - q.half || (q.side > 0 ? b.hi[1] <= 0 : b.lo[1] >= 0)) continue;
    int in = 0;
    for (const P3& p : t.p) in += std::fabs(p[0] - q.x) < q.half && p[1] * q.side > 0;
    if (in == 3) return 2;
    most = 1;
  }
  return most;
}

Chassis chassisOf(const nlohmann::json& p) {
  Chassis c;
  c.gap = p.value("gap", 0.5);
  if (!(c.gap >= 0)) throw StepError("Enter the gap to keep.");
  for (const auto& t : p.value("tyres", nlohmann::json::array())) {
    Shape s;
    s.key = t.at("key").get<std::string>(), s.front = t.value("pair", std::string()) == "front";
    s.x = t.at("x").get<double>(), s.y = t.at("y").get<double>(), s.z = t.at("z").get<double>(), s.r = t.at("r").get<double>(), s.half = t.at("half").get<double>();
    if (!(s.r > 0) || !(s.half > 0)) throw StepError("Set up the chassis's tyres first.");
    c.shapes.push_back(s);
  }
  if (const auto g = p.find("guide"); g != p.end() && g->is_object()) {
    Shape s;
    s.kind = Shape::kGuide, s.key = "guide";
    s.x = g->at("x").get<double>(), s.y = g->value("y", 0.0), s.r = g->at("r").get<double>(), s.z = g->at("top").get<double>();
    c.shapes.push_back(s);
  }
  if (const auto f = p.find("file"); f != p.end() && f->is_object()) c.file = placedOf(*f), c.gone = !c.file;
  else if (const auto d = p.find("deck"); d != p.end() && d->is_object()) {
    Shape s;
    s.kind = Shape::kDeck, s.key = "deck";
    s.x0 = d->at("x0").get<double>(), s.x1 = d->at("x1").get<double>(), s.half = d->at("half").get<double>(), s.z = d->at("top").get<double>();
    c.shapes.push_back(s);
  }
  for (const auto& s : p.value("spots", nlohmann::json::array())) c.spots.push_back({s.at("x").get<double>(), s.at("y").get<double>(), s.at("r").get<double>()});
  for (const auto& t : p.value("tabs", nlohmann::json::array())) c.tabs.push_back({t.at("x").get<double>(), t.at("half").get<double>(), t.at("side").get<double>() < 0 ? -1 : 1});
  return c;
}

}  // namespace chassis

QueryOut chassisKeep(const Mesh& mesh, const nlohmann::json& params) {
  using namespace chassis;
  const std::string id = params.value("id", std::string());
  if (id.empty()) throw StepError("The chassis has no name to keep it by.");
  kept.erase(std::remove_if(kept.begin(), kept.end(), [&](const Kept& k) { return k.id == id; }), kept.end());
  kept.push_front({id, std::make_shared<const Mesh>(mesh)});
  while (kept.size() > 4) kept.pop_back();
  QueryOut out;
  out.value = {{"id", id}, {"triangles", mesh.faceCount()}};
  return out;
}

}  // namespace anvil
