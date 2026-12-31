// Clearance: does the body clear the chassis? One answer for the line on the car, the status bar, Tyres,
// Clearance and Final check. Every triangle of the body is measured against the tyres, the room the
// guide swings in and the chassis itself (its file, else its deck), surface to surface, so nothing is
// missed between two corners. The search is by bounds: a triangle is only cut finer where the answer can
// still be in it.
//
// value: parts (what is hit: key, kind, depth, at, area), tyres (per tyre its gap, where, and how far it
// stands out of the wing over it), up (how far the body must still go up), upChassis (the same for the
// guide and the chassis alone). First buffer: one flag per triangle, 1: too close.
#include "clearance.h"

#include <algorithm>
#include <array>
#include <atomic>
#include <cmath>
#include <mutex>
#include <numeric>
#include <queue>
#include <unordered_map>

#include "queries.h"
#include "stopjob.h"

namespace anvil {
namespace chassis {

Loose::Loose(const Mesh& m) {
  const size_t V = m.vertexCount(), F = m.faceCount();
  std::vector<uint32_t> up(V);
  std::iota(up.begin(), up.end(), 0u);
  const auto root = [&](uint32_t a) {
    while (up[a] != a) a = up[a] = up[up[a]];
    return a;
  };
  std::unordered_map<uint64_t, uint32_t> at;
  at.reserve(V);
  for (size_t v = 0; v < V; ++v) {
    const auto q = [&](int k) { return uint64_t(uint32_t(int32_t(std::llround(m.pos[3 * v + k] * 1e4)))) & 0x1fffff; };
    const auto [it, fresh] = at.try_emplace(q(0) << 42 | q(1) << 21 | q(2), uint32_t(v));
    if (!fresh) up[root(uint32_t(v))] = root(it->second);
  }
  for (size_t f = 0; f < F; ++f) up[root(m.idx[3 * f])] = root(m.idx[3 * f + 1]), up[root(m.idx[3 * f])] = root(m.idx[3 * f + 2]);
  std::vector<int32_t> number(V, -1);
  part.resize(F);
  for (size_t f = 0; f < F; ++f) {
    const uint32_t r = root(m.idx[3 * f]);
    const Tri t = triOf(m, f);
    if (number[r] < 0) number[r] = int32_t(box.size()), box.emplace_back(), corner.push_back(t.p[0]);
    part[f] = number[r];
    box[part[f]].add(boxOf(t));
  }
}

std::vector<uint8_t> ownWheels(const Loose& loose, const Chassis& c) {
  std::vector<uint8_t> wheel(loose.box.size(), 0), out(loose.part.size(), 0);
  bool any = false;
  for (size_t p = 0; p < loose.box.size(); ++p) {
    const Box& b = loose.box[p];
    for (const Shape& s : c.shapes) {
      if (s.kind != Shape::kTyre || b.lo[1] * b.hi[1] <= 0) continue;
      double far = 0;
      for (double x : {b.lo[0], b.hi[0]})
        for (double z : {b.lo[2], b.hi[2]}) far = std::max(far, std::hypot(x - s.x, z - s.z));
      if (far <= s.r * 1.3 && b.hi[1] - b.lo[1] <= s.half * 4) wheel[p] = 1, any = true;
    }
  }
  if (any)
    for (size_t f = 0; f < out.size(); ++f) out[f] = wheel[loose.part[f]];
  return out;
}

std::vector<uint32_t> facesNear(const Mesh& body, const std::vector<uint8_t>& leave, const Box& box, double reach) {
  std::vector<uint32_t> out;
  const auto& p = body.pos;
  for (size_t f = 0; f < body.faceCount(); ++f) {
    if (leave[f]) continue;
    const size_t a = size_t(body.idx[f * 3]) * 3, b = size_t(body.idx[f * 3 + 1]) * 3, c = size_t(body.idx[f * 3 + 2]) * 3;
    bool in = true;
    for (int k = 0; k < 3 && in; ++k) in = std::min({p[a + k], p[b + k], p[c + k]}) <= box.hi[k] + reach && std::max({p[a + k], p[b + k], p[c + k]}) >= box.lo[k] - reach;
    if (in) out.push_back(uint32_t(f));
  }
  return out;
}

std::vector<Piece> piecesOf(const Mesh& body, const std::vector<uint32_t>& faces, const Chassis* leaveOut) {
  std::vector<Piece> out;
  out.reserve(faces.size());
  std::vector<Tri> todo;
  for (uint32_t f : faces) {
    const Tri t = triOf(body, f);
    const int meant = leaveOut ? leaveOut->meant(t) : 0;
    if (meant == 2) continue;
    if (!meant) {
      out.push_back({t, f});
      continue;
    }
    todo.assign(1, t);
    while (!todo.empty()) {
      const Tri q = todo.back();
      todo.pop_back();
      const int m = leaveOut->meant(q);
      if (m == 2) continue;
      if (!m) {
        out.push_back({q, f});
        continue;
      }
      int longest = 0;
      double most = 0;
      for (int k = 0; k < 3; ++k) {
        const P3 e = less(q.p[(k + 1) % 3], q.p[k]);
        if (dot(e, e) > most) most = dot(e, e), longest = k;
      }
      if (most < 0.04) {
        const P3 c = middle(q);
        if (!leaveOut->meant(c[0], c[1])) out.push_back({q, f});
        continue;
      }
      const P3 &a = q.p[longest], &b = q.p[(longest + 1) % 3], &c = q.p[(longest + 2) % 3], h = plus(a, less(b, a), 0.5);
      todo.push_back({{a, h, c}}), todo.push_back({{h, b, c}});
    }
  }
  return out;
}

namespace {
// The distance to a surface is never below 0, so with next to no gap to keep what counts there is that they meet.
double fileRoom(double room) { return std::max(room, 1e-4); }
}  // namespace

double liftOf(const std::vector<Pair>& pairs, double from, double room) {
  std::atomic<double> best{from};
  const double apart = fileRoom(room);
  const auto raise = [&](double z) {
    for (double was = best.load(); z > was && !best.compare_exchange_weak(was, z);) {}
  };
  // Where the stretch ends in which two shapes are less than room apart; at z they are.
  const auto endOf = [&](double z, double room, const auto& apart) {
    double lo = z, step = 0.05;
    while (apart(lo + step) < room) lo += step, step *= 2;
    double hi = lo + step;
    while (hi - lo > 5e-4) {
      const double m = (lo + hi) / 2;
      (apart(m) < room ? lo : hi) = m;
    }
    return hi;
  };
  for (bool more = true; more;) {
    const double was = best;
    for (const Pair& pair : pairs) {
      const Box box = pair.shape ? pair.shape->box(-1e30) : pair.file->tree.box();
      // (in no order at all: the first few then bring the height close to its end, and the others have little to do)
      const size_t n = pair.body->size();
      size_t stride = size_t(double(n) * 0.6180339887) | 1;
      while (std::gcd(stride, n) > 1) stride += 2;
      parallelFor(size_t(0), n, [&](size_t k) {
        const Tri& t = (*pair.body)[k * stride % n].t;
        const Box own = boxOf(t);
        for (;;) {
          const double z = best;
          Box b = own;
          b.lo[2] += z, b.hi[2] += z;
          if (!b.meets(box, room)) return;
          if (pair.shape) {
            const auto off = [&](double q) { return nearestOn(*pair.shape, lifted(t, q), room + 1e-3, room - 1e-3); };
            if (!(off(z) < room)) return;
            raise(endOf(z, room, off));
          } else {
            const TriTree::Near n = pair.file->tree.nearest(lifted(t, z), apart, apart);
            if (!(n.d < apart)) return;
            const Tri& other = pair.file->tree.tri(n.face);
            raise(endOf(z, apart, [&](double q) { return triTri(lifted(t, q), other); }));
          }
        }
      });
    }
    more = best > was;
  }
  return best;
}

namespace {

/** What the body hits: one shape, or the chassis's file. */
struct Hits {
  std::vector<uint32_t> pieces;  // of the list it was measured with
  double least = 1e30;           // the least distance, below 0 inside
  P3 at{};
};

// How deep the body goes into the file at most, over these pieces. A bit of the body cannot be deeper than its
// corners are away from any one triangle of the file, and a bit that crosses none of its surface is in it or out of it
// as a whole, so most bits fall out at once. apart: the distance of every piece (0: it crosses).
void deepest(const std::vector<Piece>& pieces, const std::vector<uint32_t>& list, const std::vector<float>& apart, const Placed& file, double& least, P3& where) {
  constexpr double kRight = 0.01;
  struct Bit {
    Tri t;
    double most;
    bool operator<(const Bit& b) const { return most < b.most; }
  };
  std::priority_queue<Bit> todo;
  double best = std::max(0.0, -least);
  const auto see = [&](const Tri& t) {
    const P3 c = middle(t);
    double wide = 0, most = 1e30;
    for (const P3& p : t.p) wide = std::max(wide, dot(less(p, c), less(p, c)));
    wide = std::sqrt(wide);
    const auto by = [&](const TriTree::Near& n) {
      double m = 0;
      for (const P3& p : t.p) m = std::max(m, pointTri(p, file.tree.tri(n.face)));
      most = std::min({most, m, n.d + wide});
    };
    const TriTree::Near mid = file.tree.nearest(c);
    by(mid);
    if (most <= best + kRight) return;
    const bool in = file.inside(c);
    if (!in && (mid.d > wide || !(file.tree.nearest(t, 1e-6, 1e-9).d < 1e-6))) return;
    if (in && mid.d > best) best = mid.d, where = c;
    for (const P3& p : t.p) {
      const TriTree::Near n = file.tree.nearest(p);
      most = std::min(most, [&] {
        double m = 0;
        for (const P3& q : t.p) m = std::max(m, pointTri(q, file.tree.tri(n.face)));
        return m;
      }());
      if (n.d > best && file.inside(p)) best = n.d, where = p;
    }
    if (most > best + kRight && wide > 1e-3) todo.push({t, most});
  };
  for (uint32_t i : list) {
    stopPoint();
    if (!(apart[i] > 0) || file.inside(pieces[i].t.p[0])) see(pieces[i].t);
  }
  while (!todo.empty()) {
    const Bit b = todo.top();
    todo.pop();
    if (b.most <= best + kRight) break;
    stopPoint();
    const P3 m[3] = {plus(b.t.p[0], less(b.t.p[1], b.t.p[0]), 0.5), plus(b.t.p[1], less(b.t.p[2], b.t.p[1]), 0.5), plus(b.t.p[2], less(b.t.p[0], b.t.p[2]), 0.5)};
    see({{b.t.p[0], m[0], m[2]}}), see({{b.t.p[1], m[1], m[0]}}), see({{b.t.p[2], m[2], m[1]}}), see({{m[0], m[1], m[2]}});
  }
  if (best > 0) least = std::min(least, -best);
}

double areaOf(const Tri& t) {
  const P3 n = cross(less(t.p[1], t.p[0]), less(t.p[2], t.p[0]));
  return std::sqrt(dot(n, n)) / 2;
}

// Where the closest point is, as seen from the tyre.
const char* whereOf(const Shape& t, const P3& at) {
  const double dx = at[0] - t.x, dz = at[2] - t.z;
  const double da = std::fabs(at[1]) - std::fabs(t.y);  // + outwards
  const double dr = std::hypot(dx, dz) - t.r;
  if (da > t.half - 0.05 && da - t.half > dr) return "beside it, outside";
  if (-da > t.half - 0.05 && -da - t.half > dr) return "beside it, inside (the liner)";
  const double ang = std::atan2(dz, dx) * 180 / 3.141592653589793;  // 90 = straight up
  if (ang > 60 && ang < 120) return "above it (the top of the arch)";
  if (ang >= 120 || ang < -90) return "ahead of it (the front of the arch)";
  return "behind it (the back of the arch)";
}

// How far the tyre stands out of the body over it, seen from above (below 0: it is under the wing), measured where it
// stands out most between a quarter of the tyre ahead of the axle and a quarter behind it. False: no wing over it.
bool outOfWing(const Mesh& body, const std::vector<uint8_t>& leave, const Shape& t, double& out) {
  constexpr int kCuts = 11;
  const double side = t.y < 0 ? -1 : 1;
  std::array<double, kCuts> wing, x;
  wing.fill(-1e30);
  for (int i = 0; i < kCuts; ++i) x[i] = t.x + t.r * (double(i) / (kCuts - 1) - 0.5) + 1e-6;
  Box over = t.box(0);
  over.lo = {x[0], side > 0 ? 0 : -1e30, t.z}, over.hi = {x[kCuts - 1], side > 0 ? 1e30 : 0, 1e30};
  for (uint32_t f : facesNear(body, leave, over, 0)) {
    const Tri q = triOf(body, f);
    for (int i = 0; i < kCuts; ++i) {
      P3 cut[2];
      int n = 0;
      for (int k = 0; k < 3 && n < 2; ++k) {
        const P3 &a = q.p[k], &b = q.p[(k + 1) % 3];
        if ((a[0] < x[i]) != (b[0] < x[i])) cut[n++] = plus(a, less(b, a), (x[i] - a[0]) / (b[0] - a[0]));
      }
      if (n < 2 || (cut[0][2] < t.z && cut[1][2] < t.z)) continue;
      // (only what is above the axle)
      for (int k = 0; k < 2; ++k)
        if (cut[k][2] < t.z) cut[k] = plus(cut[k], less(cut[1 - k], cut[k]), (t.z - cut[k][2]) / (cut[1 - k][2] - cut[k][2]));
      wing[i] = std::max({wing[i], side * cut[0][1], side * cut[1][1]});
    }
  }
  const double inner = std::fabs(t.y) - t.half, outer = std::fabs(t.y) + t.half;
  int none = 0;
  double least = 1e30;
  for (double w : wing) w <= inner ? void(++none) : void(least = std::min(least, w));
  if (none * 2 > kCuts) return false;
  out = outer - least;
  return true;
}

}  // namespace
}  // namespace chassis

QueryOut clearanceOf(const Mesh& body, const nlohmann::json& params) {
  using namespace chassis;
  const Stoppable yes;
  const Chassis c = chassisOf(params);
  QueryOut out;
  if (c.gone) {
    out.value = {{"gone", true}};
    return out;
  }
  const Loose loose(body);
  const std::vector<uint8_t> wheels = ownWheels(loose, c);
  const double room = c.gap - kEdge;
  std::vector<uint8_t> red(body.faceCount(), 0);
  nlohmann::json parts = nlohmann::json::array();
  const auto tell = [&](const std::string& key, const char* kind, double least, const P3& at, double area, int more = 0) {
    parts.push_back({{"key", key}, {"kind", kind}, {"depth", c.gap - least}, {"at", at}, {"area", area}});
    if (more) parts.back()["more"] = more;
  };

  // How deep points of the chassis lie in the material of the body, with no surface of it within the gap: the deepest, and
  // which one (0: none does). Most lie in the hollow of the body: as much material begins as ends above them, and below
  // them, so only the few others are looked at with care.
  Box bodyBox;
  for (const Box& b : loose.box) bodyBox.add(b);
  const auto buried = [&](const std::vector<P3>& points) {
    std::vector<uint32_t> in;
    for (uint32_t i = 0; i < points.size(); ++i)
      if (Box{points[i], points[i]}.meets(bodyBox, 0) && !c.meant(points[i][0], points[i][1])) in.push_back(i);
    std::pair<double, uint32_t> most{0, 0};
    constexpr size_t kLot = 4096;
    const size_t lots = body.faceCount() / kLot + 1;
    const auto each = [&](const auto& look) {
      parallelFor(size_t(0), lots, [&](size_t l) {
        for (size_t f = l * kLot; f < std::min(body.faceCount(), (l + 1) * kLot); ++f)
          if (!wheels[f]) look(l, triOf(body, uint32_t(f)));
      });
    };
    if (in.empty()) return most;
    std::vector<std::array<int, 2>> ways(lots * in.size(), {0, 0});
    each([&](size_t l, const Tri& t) {
      const Box b = boxOf(t);
      for (size_t i = 0; i < in.size(); ++i) {
        // (a hair beside it, so it is not over an edge)
        const P3& p = points[in[i]];
        const double x = p[0] + 1.37e-5, y = p[1] + 2.11e-5;
        if (x < b.lo[0] || x > b.hi[0] || y < b.lo[1] || y > b.hi[1]) continue;
        const auto side = [&](const P3& u, const P3& v) { return (v[0] - u[0]) * (y - u[1]) - (v[1] - u[1]) * (x - u[0]); };
        const double u = side(t.p[0], t.p[1]), v = side(t.p[1], t.p[2]), w = side(t.p[2], t.p[0]);
        if (!((u > 0 && v > 0 && w > 0) || (u < 0 && v < 0 && w < 0))) continue;
        const double z = (v * t.p[0][2] + w * t.p[1][2] + u * t.p[2][2]) / (u + v + w);
        ways[l * in.size() + i][z > p[2]] += u > 0 ? 1 : -1;
      }
    });
    for (size_t i = 0; i < in.size(); ++i) {
      int above = 0, below = 0;
      for (size_t l = 0; l < lots; ++l) below += ways[l * in.size() + i][0], above += ways[l * in.size() + i][1];
      if (!above && !below) continue;
      const P3& p = points[in[i]];
      std::vector<std::array<double, 2>> sums(lots, {0, 1e30});
      each([&](size_t l, const Tri& t) {
        const P3 a = less(t.p[0], p), b = less(t.p[1], p), e = less(t.p[2], p);
        const double la = std::sqrt(dot(a, a)), lb = std::sqrt(dot(b, b)), le = std::sqrt(dot(e, e));
        sums[l][0] += 2 * std::atan2(dot(a, cross(b, e)), la * lb * le + dot(a, b) * le + dot(b, e) * la + dot(e, a) * lb);
        sums[l][1] = std::min(sums[l][1], pointTri(p, t));
      });
      double w = 0, d = 1e30;
      for (const auto& q : sums) w += q[0], d = std::min(d, q[1]);
      if (std::fabs(w) > 6.283185307179586 && d >= room && d + c.gap > most.first) most = {d + c.gap, in[i]};
    }
    return most;
  };

  // The tyres, the guide and the deck.
  std::vector<std::vector<Piece>> near(c.shapes.size());
  nlohmann::json tyres = nlohmann::json::array();
  std::vector<Pair> all, own;
  Box whole;
  if (c.file) whole = c.file->tree.box();
  // (what is above the chassis never comes nearer when the body goes up)
  for (size_t i = 0; i < c.shapes.size(); ++i) {
    const Shape& s = c.shapes[i];
    const bool deck = s.kind == Shape::kDeck, tyre = s.kind == Shape::kTyre;
    Box low = s.box(-1e30);
    low.lo[2] = -1e30;
    // (a tyre's gap is told however far off the body is)
    if (tyre)
      for (int k = 0; k < 3; ++k) low.lo[k] -= s.r + 2 * s.half, low.hi[k] += s.r + 2 * s.half;
    near[i] = piecesOf(body, facesNear(body, wheels, low, c.gap), deck ? &c : nullptr);
    const std::vector<Piece>& list = near[i];
    std::atomic<double> best{tyre ? 1e30 : room};
    std::mutex lock;
    P3 at{};
    std::vector<uint8_t> hit(list.size(), 0);
    parallelFor(size_t(0), list.size(), [&](size_t k) {
      P3 p{};
      const double limit = best, d = nearestOn(s, list[k].t, limit, -1e30, &p);
      if (d < limit) {
        std::lock_guard<std::mutex> hold(lock);
        if (d < best) best = d, at = p;
      }
      hit[k] = (d < limit && d < room) || nearestOn(s, list[k].t, room, room) < room;
    });
    // (A tyre wholly in the material has no surface of the body near it: the guide and the deck reach down out of it.)
    bool within = false;
    if (tyre && best >= room)
      if (const double d = buried({{s.x, s.y, s.z}}).first; d > 0) within = true, best = c.gap - d, at = {s.x, s.y, s.z};
    double area = 0;
    for (size_t k = 0; k < list.size(); ++k)
      if (hit[k]) area += areaOf(list[k].t), red[list[k].face] = 1;
    if (area > 0 || best < room) tell(s.key, tyre ? "tyre" : deck ? "chassis" : "guide", best, at, area);
    if (tyre) {
      double stands = 0;
      const bool wing = outOfWing(body, wheels, s, stands);
      const double g = best;
      tyres.push_back({{"key", s.key}, {"gap", g >= 1e29 ? nlohmann::json(nullptr) : nlohmann::json(g)}, {"at", at}, {"where", g >= 1e29 ? "nothing near" : within ? "all round it" : whereOf(s, at)}, {"out", wing ? nlohmann::json(stands) : nlohmann::json(nullptr)}});
    }
    all.push_back({&near[i], &s, nullptr});
    if (!tyre) own.push_back(all.back());
  }

  // The chassis's own file.
  std::vector<Piece> byFile;
  if (c.file) {
    Box low = whole;
    low.lo[2] = -1e30;
    byFile = piecesOf(body, facesNear(body, wheels, low, c.gap), &c);
    const double meets = fileRoom(room);
    std::vector<float> apart(byFile.size(), 1e30f);
    std::vector<uint8_t> hit(byFile.size(), 0);
    parallelFor(size_t(0), byFile.size(), [&](size_t k) {
      const Tri& t = byFile[k].t;
      if (!boxOf(t).meets(whole, c.gap)) return;
      const TriTree::Near n = c.file->tree.nearest(t, meets, 1e-9);
      apart[k] = float(n.d);
      hit[k] = n.d < meets || c.file->inside(t.p[0]);
    });
    // Hits in more than one place (motor, magnet): one each, the triangles that share a corner together.
    std::unordered_map<uint32_t, uint32_t> number;
    std::vector<uint32_t> up;
    const auto root = [&](uint32_t a) {
      while (up[a] != a) a = up[a] = up[up[a]];
      return a;
    };
    const auto of = [&](uint32_t v) {
      const auto [it, fresh] = number.try_emplace(v, uint32_t(up.size()));
      if (fresh) up.push_back(it->second);
      return root(it->second);
    };
    for (size_t k = 0; k < byFile.size(); ++k) {
      if (!hit[k]) continue;
      const uint32_t* q = &body.idx[size_t(byFile[k].face) * 3];
      for (int e = 1; e < 3; ++e) {
        const uint32_t a = of(q[0]), b = of(q[e]);
        up[a] = b;
      }
    }
    struct Place {
      Hits hits;
      double area = 0;
    };
    std::vector<Place> places;
    std::unordered_map<uint32_t, uint32_t> placeOf;
    for (size_t k = 0; k < byFile.size(); ++k) {
      if (!hit[k]) continue;
      const auto [it, fresh] = placeOf.try_emplace(of(body.idx[size_t(byFile[k].face) * 3]), uint32_t(places.size()));
      if (fresh) places.emplace_back();
      Place& p = places[it->second];
      p.hits.pieces.push_back(uint32_t(k)), p.area += areaOf(byFile[k].t);
      if (apart[k] < p.hits.least) p.hits.least = apart[k], p.hits.at = middle(byFile[k].t);
    }
    std::sort(places.begin(), places.end(), [](const Place& a, const Place& b) { return a.area > b.area; });
    parallelFor(size_t(0), places.size(), [&](size_t i) {
      Hits& h = places[i].hits;
      deepest(byFile, h.pieces, apart, *c.file, h.least, h.at);
    });
    // (With no gap to keep, what only touches is fine.)
    places.erase(std::remove_if(places.begin(), places.end(), [&](const Place& p) { return c.gap - p.hits.least < kEdge; }), places.end());
    for (const Place& p : places)
      for (uint32_t k : p.hits.pieces) red[byFile[k].face] = 1;
    // The eight biggest one by one, any more together, so none is ever left out.
    const size_t listed = std::min<size_t>(places.size(), 8);
    for (size_t i = 0; i < listed; ++i) tell("chassis-" + std::to_string(i), "chassis", places[i].hits.least, places[i].hits.at, places[i].area);
    if (places.size() > listed) {
      Place rest;
      for (size_t i = listed; i < places.size(); ++i) {
        rest.area += places[i].area;
        if (places[i].hits.least < rest.hits.least) rest.hits.least = places[i].hits.least, rest.hits.at = places[i].hits.at;
      }
      tell("chassis-" + std::to_string(listed), "chassis", rest.hits.least, rest.hits.at, rest.area, int(places.size() - listed));
    }
    all.push_back({&byFile, nullptr, c.file.get()}), own.push_back(all.back());

    if (const auto [deep, which] = buried(c.file->parts); deep > 0) tell("buried", "chassis", c.gap - deep, c.file->parts[which], 0);
  }

  // The model's own wheels, where the tyres go.
  {
    double area = 0;
    P3 at{};
    for (size_t f = 0; f < wheels.size(); ++f)
      if (wheels[f]) {
        const Tri t = triOf(body, f);
        if (!(area > 0)) at = t.p[0];
        area += areaOf(t), red[f] = 1;
      }
    if (area > 0) parts.push_back({{"key", "wheels"}, {"kind", "wheels"}, {"depth", 0}, {"at", at}, {"area", area}});
  }

  // The body can stand clear of every surface and still hold a part of the chassis in its material, or be in one itself.
  const auto hidden = [&](double z, bool tyres) {
    std::vector<P3> points;
    for (const Shape& s : c.shapes)
      if (tyres && s.kind == Shape::kTyre) points.push_back({s.x, s.y, s.z - z});
    if (c.file)
      for (const P3& p : c.file->parts) points.push_back({p[0], p[1], p[2] - z});
    double most = buried(points).first;
    if (!c.file) return most;
    std::vector<double> deep(byFile.size(), 0);
    parallelFor(size_t(0), byFile.size(), [&](size_t k) {
      P3 p = byFile[k].t.p[0];
      p[2] += z;
      if (Box{p, p}.meets(whole, 0) && c.file->inside(p)) deep[k] = c.file->tree.nearest(p).d + c.gap;
    });
    for (double d : deep) most = std::max(most, d);
    return most;
  };
  const auto free = [&](const std::vector<Pair>& pairs, double z, bool tyres) {
    for (;;) {
      z = liftOf(pairs, z, room);
      const double more = hidden(z, tyres);
      if (!(more > 0)) return z;
      z += std::max(more, kEdge);
    }
  };
  const bool hit = std::any_of(parts.begin(), parts.end(), [](const nlohmann::json& p) { return p["kind"] != "wheels"; });
  const bool ownHit = std::any_of(parts.begin(), parts.end(), [](const nlohmann::json& p) { return p["kind"] == "guide" || p["kind"] == "chassis"; });
  const double upChassis = ownHit ? free(own, 0, false) : 0, up = hit ? free(all, upChassis, true) : 0;
  out.value = {{"parts", parts}, {"tyres", tyres}, {"gap", c.gap}, {"up", up}, {"upChassis", upChassis}};
  out.buffers.push_back(bufferOf(red));
  return out;
}

}  // namespace anvil
