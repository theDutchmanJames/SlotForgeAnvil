#define _USE_MATH_DEFINES
// Glue tabs (gluetabs.h). How one is made:
//
// The cut's outline is walked in steps of a quarter of a millimetre, and at each step the wall
// is felt with rays, on both sides of the cut: how far in its inside lies at every height, how
// thick it is, where it ends (a window, a wheel arch), where a rib or a post stands in the
// way, and where the masking tape is. Only where a strip would have wall behind it over its
// whole length, on both pieces, can the edge hold a tab; `s` runs over just that.
//
// A tab is one closed strip. On its own piece it follows the wall and reaches into it, so that
// the two become one; under a single skin it lies loose, `room` away from it all over. Past the cut it keeps `room` from the other wall at its nearest point,
// and never leans out under wall that it has to pass, so the two pieces go together straight.
// Its tip is a little thinner on the wall's side, to find its way in.
#include "gluetabs.h"

#include <algorithm>
#include <cmath>
#include <cstdio>
#include <map>
#include <memory>

#include <tbb/parallel_for.h>

#include "bvh.h"
#include "mesh.h"
#include "rays.h"

namespace anvil {
namespace glue {
namespace {

using manifold::CrossSection;
using manifold::Manifold;
using manifold::MeshGL64;
using manifold::vec2;
using manifold::vec3;

constexpr double kStep = 0.25;    // mm: along the edge
constexpr double kRise = 0.25;    // mm: along n, at most
constexpr double kAnchor = 3;     // mm: how far a tab runs back on its own piece
constexpr double kInto = 0.3;     // mm: how far it reaches into its own wall, at most
constexpr double kSteep = 1.5;    // how far the wall may lean, against how far it goes on
constexpr double kBehind = 8;     // mm: how far behind a strip its wall may lie
constexpr double kMuch = 0.3;     // mm: too near by more than this: it cannot just keep further off the wall, it goes beside it
constexpr double kLeast = 0.02;   // mm: the least room there is: two walls may touch, but not run into each other

double dot(const P3& a, const P3& b) { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; }

std::string mm(double v) {
  char s[32];
  std::snprintf(s, sizeof s, "%.1f mm", v);
  return s;
}
std::string listed(const std::vector<int>& of) {
  std::string s = of.size() == 1 ? "Glue tab " : "Glue tabs ";
  for (size_t i = 0; i < of.size(); ++i) s += (i == 0 ? "" : i + 1 == of.size() ? " and " : ", ") + std::to_string(of[i]);
  return s;
}

// A body near the cut, in the plane's own space, to be felt.
class Near {
 public:
  Near(const Manifold& m, uint32_t lid, bool skin, double z0, double z1) : skin_(skin) {
    const MeshGL64 g = m.GetMeshGL64();
    std::vector<int64_t> to(g.NumVert(), -1);
    const auto z = [&](uint64_t v) { return g.vertProperties[v * g.numProp + 2]; };
    for (size_t r = 0; r + 1 < g.runIndex.size(); ++r) {
      if (skin && r < g.runOriginalID.size() && g.runOriginalID[r] == lid) continue;  // (a lid is not there)
      for (size_t t = g.runIndex[r] / 3; t < g.runIndex[r + 1] / 3; ++t) {
        const uint64_t* c = &g.triVerts[t * 3];
        if (std::max({z(c[0]), z(c[1]), z(c[2])}) < z0 || std::min({z(c[0]), z(c[1]), z(c[2])}) > z1) continue;
        for (int k = 0; k < 3; ++k) {
          if (to[c[k]] < 0) {
            to[c[k]] = int64_t(mesh_.vertexCount());
            for (int a = 0; a < 3; ++a) mesh_.pos.push_back(float(g.vertProperties[c[k] * g.numProp + a]));
          }
          mesh_.idx.push_back(uint32_t(to[c[k]]));
        }
      }
    }
    if (!mesh_.idx.empty()) rays_ = std::make_unique<RayCaster>(mesh_.pos, mesh_.idx), tree_ = std::make_unique<MeshBVH>(mesh_.pos, mesh_.idx);
  }
  bool empty() const { return !rays_; }
  bool skin() const { return skin_; }
  struct Hit {
    double t = INFINITY;
    bool in = false;  // from the air into the wall
  };
  /** The first surface from p along d. In a skin, the air inside it is the air. */
  Hit look(const Vec3& p, const Vec3& d) const {
    const RayCaster::Hit h = rays_->firstHit(p, d);
    if (h.face < 0) return {};
    const FaceFrame f = faceFrame(mesh_.pos, mesh_.idx, uint32_t(h.face));
    const double s = f.normal[0] * d[0] + f.normal[1] * d[1] + f.normal[2] * d[2];
    return {h.t, skin_ ? s > 0 : s < 0};
  }
  /** How far the nearest surface is; when it is further than `most`, that. */
  double distance(const Vec3& p, double most = INFINITY) const {
    const auto h = tree_->closestPointToPoint(p, most);
    return h ? std::min(most, h->distance) : most;
  }

 private:
  Mesh mesh_;
  std::unique_ptr<RayCaster> rays_;
  std::unique_ptr<MeshBVH> tree_;
  bool skin_;
};

// A step along the edge: where, and the way from the wall into the hollow.
struct Spot {
  vec2 p, m;
  std::vector<double> deep;   // per height: how far along m the inside of the wall lies
  std::vector<double> thick;  // and how thick the wall is there
  int up = 0, down = 0;       // how many heights a strip can go on, past the cut and back from it
};
struct Run {
  std::vector<Spot> spots;
  const Near* body = nullptr;
  double from = 0;  // where it begins along all of them
  double length() const { return double(spots.size() - 1) * step; }
  double step = kStep;
};

P3 local(const Plane& plane, const P3& p) {
  const P3 d{p[0] - plane.o[0], p[1] - plane.o[1], p[2] - plane.o[2]};
  return P3{dot(plane.u, d), dot(plane.v, d), dot(plane.n, d)};
}

struct Work {
  Shape shape;
  Tape tape;            // in the plane's space
  int back, ahead;      // heights below and above the cut
  double low, high;     // mm between two of them, below and above
  double z(int j) const { return j <= 0 ? j * low : j * high; }
  int rows() const { return back + 1 + ahead; }
  double strip() const { return shape.room + shape.thick; }
};

Vec3 at(const Spot& s, double u, double z) { return {s.p.x + s.m.x * u, s.p.y + s.m.y * u, z}; }

bool taped(const Work& w, const Vec3& a, const Vec3& b, double by) {
  for (const TapeSpot& t : w.tape) {
    const double d[3] = {b[0] - a[0], b[1] - a[1], b[2] - a[2]}, e[3] = {t.at[0] - a[0], t.at[1] - a[1], t.at[2] - a[2]};
    const double l2 = d[0] * d[0] + d[1] * d[1] + d[2] * d[2], k = l2 > 0 ? std::clamp((d[0] * e[0] + d[1] * e[1] + d[2] * e[2]) / l2, 0.0, 1.0) : 0;
    if (std::hypot(e[0] - d[0] * k, e[1] - d[1] * k, e[2] - d[2] * k) < t.r + by) return true;
  }
  return false;
}

// The wall felt at one step, from the cut both ways, for as long as a strip could go on.
void feel(Spot& s, const Near& body, const Work& w) {
  const double strip = w.strip(), free = strip + 0.1;
  s.deep.assign(size_t(w.rows()), 0), s.thick.assign(size_t(w.rows()), 0), s.up = s.down = -1;
  const Vec3 out{-s.m.x, -s.m.y, 0}, in{s.m.x, s.m.y, 0};
  // From inside, past where the strip comes: the first thing there must be the wall itself.
  const auto wall = [&](double from, double z, double& deep, double& thick) {
    const Near::Hit h = body.look(at(s, from, z), out);
    if (!(h.t < kBehind + free)) return false;
    if (h.in) deep = from - h.t;
    else {
      // (begun in the wall, that leans in here)
      const Near::Hit g = body.look(at(s, from, z), in);
      if (!(g.t < kBehind)) return false;
      deep = from + g.t;
      const Near::Hit again = body.look(at(s, deep + free, z), out);
      if (!again.in || std::fabs(again.t - free) > 0.02) return false;
    }
    thick = 0;
    if (!body.skin()) {
      const Near::Hit g = body.look(at(s, deep - 1e-3, z), out);
      thick = g.t < INFINITY && !g.in ? g.t : 0;
    }
    return true;
  };
  double d0 = 0, t0 = 0;
  if (!wall(free, 0, d0, t0) || std::fabs(d0) > 0.6) return;
  if (taped(w, at(s, d0, 0), at(s, d0 + strip, 0), w.shape.room)) return;
  s.deep[size_t(w.back)] = d0, s.thick[size_t(w.back)] = t0, s.up = s.down = 0;
  double most = d0, last = d0;
  for (int j = 1; j <= w.ahead; ++j) {
    double d, t;
    if (!wall(most + free, w.z(j), d, t) || d - last > kSteep * w.high || most - d > kBehind) break;
    most = std::max(most, d);
    if (taped(w, at(s, d, w.z(j)), at(s, most + strip, w.z(j)), w.shape.room)) break;
    s.deep[size_t(w.back + j)] = d, s.thick[size_t(w.back + j)] = t, s.up = j, last = d;
  }
  last = d0;
  for (int j = 1; j <= w.back; ++j) {
    double d, t;
    if (!wall(last + free, w.z(-j), d, t) || std::fabs(d - last) > kSteep * w.low) break;
    if (taped(w, at(s, d, w.z(-j)), at(s, d + strip, w.z(-j)), 0)) break;
    s.deep[size_t(w.back - j)] = d, s.thick[size_t(w.back - j)] = t, s.down = j, last = d;
  }
}

double areaOf(const manifold::SimplePolygon& r) {
  double a = 0;
  for (size_t i = 0; i < r.size(); ++i) a += r[i].x * r[(i + 1) % r.size()].y - r[(i + 1) % r.size()].x * r[i].y;
  return a / 2;
}

// A ring of the section in even steps, each with the way off the wall: the mean of the edges
// round it, so that the strips fan out round a corner and do not run into themselves.
// toLeft: the hollow is on the left of the ring (of a single skin), not on its right.
std::vector<Spot> steps(const manifold::SimplePolygon& ring, bool toLeft, double wide, double& step) {
  std::vector<double> along{0};
  for (size_t i = 0; i < ring.size(); ++i) {
    const vec2 d = ring[(i + 1) % ring.size()] - ring[i];
    along.push_back(along.back() + std::hypot(d.x, d.y));
  }
  const double total = along.back();
  const int n = std::max(8, int(std::lround(total / kStep)));
  step = total / n;
  // (the way of the ring at each step: from the point a little before it to the one a little after)
  std::vector<vec2> p, t;
  const auto place = [&](double a) {
    a = std::fmod(std::fmod(a, total) + total, total);
    const size_t i = std::min(ring.size() - 1, size_t(std::upper_bound(along.begin(), along.end(), a) - along.begin()) - 1);
    const double l = along[i + 1] - along[i];
    return ring[i] + (ring[(i + 1) % ring.size()] - ring[i]) * (l > 0 ? (a - along[i]) / l : 0);
  };
  for (int i = 0; i < n; ++i) {
    p.push_back(place(i * step));
    const vec2 d = place((i + 0.5) * step) - place((i - 0.5) * step);
    const double l = std::hypot(d.x, d.y);
    t.push_back(l > 0 ? d / l : vec2(0, 0));
  }
  const int reach = std::min(n / 2 - 1, std::max(1, int(std::ceil(wide / step))));
  std::vector<Spot> out;
  for (int i = 0; i < n; ++i) {
    vec2 sum(0, 0);
    for (int k = -reach; k <= reach; ++k) sum = sum + t[size_t(((i + k) % n + n) % n)] * (1 - std::abs(k) / (reach + 1.0));
    const double l = std::hypot(sum.x, sum.y);
    Spot s;
    s.p = p[size_t(i)];
    if (l > 0.2) s.m = toLeft ? vec2(-sum.y / l, sum.x / l) : vec2(sum.y / l, -sum.x / l);
    out.push_back(s);
  }
  return out;
}

bool within(const manifold::Polygons& polys, const vec2& p) {
  int w = 0;
  for (const auto& r : polys)
    for (size_t a = 0, b = r.size() - 1; a < r.size(); b = a++)
      if ((r[a].y > p.y) != (r[b].y > p.y) && p.x < (r[b].x - r[a].x) * (p.y - r[a].y) / (r[b].y - r[a].y) + r[a].x) w += r[a].y > r[b].y ? 1 : -1;
  return w != 0;
}

// The stretches of the inside edge that can hold a tab.
void runsOf(const Manifold& local, const Near& body, const manifold::Polygons& inside, const Work& w, double shortest, bool& hollow, std::vector<Run>& out) {
  CrossSection sec = CrossSection(local.Slice(0));
  // (cracks in it are no edges, and specks no wall)
  if (!body.skin()) sec = (sec.Offset(0.15, CrossSection::JoinType::Miter).Offset(-0.15, CrossSection::JoinType::Miter) + sec).Simplify(0.01);
  const int needUp = std::max(1, int(std::ceil(std::min(w.shape.reach, std::max(1.0, 0.6 * w.shape.reach)) / w.high - 1e-6)));
  const int needDown = std::min(w.back, int(std::ceil(1.2 / w.low)));
  for (const manifold::SimplePolygon& ring : sec.ToPolygons()) {
    if (ring.size() < 3 || std::fabs(areaOf(ring)) < 0.05) continue;
    double step = kStep;
    std::vector<Spot> spots = steps(ring, body.skin(), std::max(1.0, 1.6 * w.strip()), step);
    const int n = int(spots.size());
    std::vector<uint8_t> good(size_t(n), 0), seen(size_t(n), 0);
    tbb::parallel_for(0, n, [&](int i) {
      Spot& s = spots[size_t(i)];
      if (s.m.x == 0 && s.m.y == 0) return;
      const vec2 q = s.p + s.m * w.strip();
      if (!within(inside, q)) return;
      seen[size_t(i)] = 1;
      feel(s, body, w);
      good[size_t(i)] = s.up >= needUp && s.down >= needDown;
    });
    hollow = hollow || std::count(seen.begin(), seen.end(), 1) * step > 2;
    // One bad step between good ones is grain in the wall.
    for (int i = 0; i < n; ++i) {
      Spot &a = spots[size_t((i + n - 1) % n)], &b = spots[size_t(i)], &c = spots[size_t((i + 1) % n)];
      if (good[size_t(i)] == 1 || good[size_t((i + n - 1) % n)] != 1 || good[size_t((i + 1) % n)] != 1) continue;
      b.deep = a.deep, b.thick = a.thick;
      for (size_t j = 0; j < b.deep.size(); ++j) b.deep[j] = (a.deep[j] + c.deep[j]) / 2, b.thick[j] = std::min(a.thick[j], c.thick[j]);
      b.up = std::min(a.up, c.up), b.down = std::min(a.down, c.down), good[size_t(i)] = 2;
    }
    // Where it begins: after a bad step, else at the bottom, nearest the middle (the same place whichever way round the ring goes).
    int first = -1;
    for (int i = 0; i < n; ++i)
      if (!good[size_t(i)]) { first = i; break; }
    if (first < 0) {
      // (the middle of the ring itself: a car on its side stands beside the line where the plane counts from)
      manifold::Rect all;
      for (const Spot& s : spots) all.Union(s.p);
      double middle = INFINITY;
      for (int i = 0; i < n; ++i) {
        const vec2 p = spots[size_t(i)].p;
        const double off = std::fabs(p.x - all.Center().x);
        if (p.y < all.min.y + 0.05 && off < middle) middle = off, first = i;
      }
    }
    Run run;
    const size_t off = size_t(std::ceil(w.shape.room / step - 1e-6));
    const auto close = [&] {
      if (run.spots.size() > 2 * off + 1 && int(run.spots.size()) < n) run.spots.erase(run.spots.end() - long(off), run.spots.end()), run.spots.erase(run.spots.begin(), run.spots.begin() + long(off));
      if (run.spots.size() > 1 && run.length() >= shortest) {
        if (body.skin()) std::reverse(run.spots.begin(), run.spots.end());  // (all of them the same way round)
        run.body = &body, run.step = step, out.push_back(run);
      }
      run.spots.clear();
    };
    for (int k = 0; k < n; ++k) {
      const int i = (first + k) % n;
      if (good[size_t(i)]) {
        // (a step to another surface ends it too)
        if (!run.spots.empty() && std::fabs(run.spots.back().deep[size_t(w.back)] - spots[size_t(i)].deep[size_t(w.back)]) > 0.6) close();
        run.spots.push_back(spots[size_t(i)]);
      } else close();
    }
    close();
  }
}

// The run between two places on it, in even steps.
std::vector<Spot> between(const Run& run, double a, double b) {
  const int n = std::max(2, int(std::ceil((b - a) / kStep - 1e-6)));
  std::vector<Spot> out;
  for (int i = 0; i <= n; ++i) {
    const double x = std::clamp((a + (b - a) * i / n) / run.step, 0.0, double(run.spots.size() - 1));
    const size_t k = std::min(run.spots.size() - 2, size_t(x));
    const double f = x - double(k);
    const Spot &p = run.spots[k], &q = run.spots[k + 1];
    Spot s = p;
    s.p = p.p + (q.p - p.p) * f;
    const vec2 m = p.m + (q.m - p.m) * f;
    const double l = std::hypot(m.x, m.y);
    s.m = l > 0 ? m / l : p.m;
    for (size_t j = 0; j < s.deep.size(); ++j) s.deep[j] += (q.deep[j] - p.deep[j]) * f, s.thick[j] = std::min(p.thick[j], q.thick[j]);
    s.up = std::min(f < 1 ? p.up : q.up, f > 0 ? q.up : p.up), s.down = std::min(f < 1 ? p.down : q.down, f > 0 ? q.down : p.down);
    out.push_back(std::move(s));
  }
  return out;
}

// One strip over these steps, `up` heights past the cut and `down` back from it. Its profile at
// each step is a closed line, the same number of points everywhere. more: how much further off
// the wall it keeps, per step and height past the cut; under: the same back from the cut, under a single skin.
std::optional<Manifold> strip(const std::vector<Spot>& spots, const Near& body, int up, int down, const Work& w, const std::vector<double>& more, const std::vector<double>& under) {
  const size_t S = spots.size();
  const double strip = w.strip(), thick = w.shape.thick, lead = std::min({0.3, 0.4 * thick, 0.25 * w.z(up)}), leadHigh = std::min(0.8, 0.4 * w.z(up));
  // How far off the wall: the first place along m that has that much room all round.
  const auto off = [&](const Spot& s, double deep, double z, double by) {
    double u = deep + 0.5 * by;
    for (int i = 0; i < 24; ++i) {
      const double left = by - body.distance(at(s, u, z));
      if (left < 1e-3) break;
      u += std::max(left, 2e-3);
    }
    return u;
  };
  const size_t R = size_t(up + 1), D = size_t(down + 1);
  std::vector<double> near(S * R), far(S * R), hold(S * D), into(S * D);
  tbb::parallel_for(size_t(0), S, [&](size_t i) {
    const Spot& s = spots[i];
    for (size_t j = 0; j < R; ++j) {
      const double z = w.z(int(j)), deep = s.deep[size_t(w.back) + j];
      near[i * R + j] = off(s, deep, z, w.shape.room) + more[i * R + j], far[i * R + j] = off(s, deep, z, strip);
    }
    for (size_t j = 0; j < D; ++j) {
      const size_t k = size_t(w.back) - j;
      hold[i * D + j] = j == 0 ? far[i * R] : off(s, s.deep[k], w.z(-int(j)), strip);
      into[i * D + j] = body.skin() ? off(s, s.deep[k], w.z(-int(j)), w.shape.room) + under[i * D + j] : s.deep[k] - std::min(kInto, 0.45 * s.thick[k]);
    }
  });
  // Grain in the wall left out of the strip: its pits are filled, nothing goes nearer.
  const auto level = [&](std::vector<double>& a, size_t rows) {
    for (int pass = 0; pass < 6; ++pass) {
      const std::vector<double> b = a;
      for (size_t i = 0; i < S; ++i)
        for (size_t j = 0; j < rows; ++j) {
          double v = b[i * rows + j];
          if (i > 0 && i + 1 < S) v = std::max(v, (b[(i - 1) * rows + j] + b[(i + 1) * rows + j]) / 2);
          if (j > 0 && j + 1 < rows) v = std::max(v, (b[i * rows + j - 1] + b[i * rows + j + 1]) / 2);
          a[i * rows + j] = v;
        }
    }
  };
  level(near, R), level(far, R), level(hold, D);
  if (body.skin()) {
    level(into, D);
    for (size_t k = 0; k < S * D; ++k) hold[k] = std::max(hold[k], into[k] + 0.85 * thick);
  }
  std::vector<vec3> at3;
  const size_t M = D + R + R + D - 1;  // points of a profile
  for (size_t i = 0; i < S; ++i) {
    const Spot& s = spots[i];
    // (Nothing past the cut lies under what it has to pass on its way in.)
    for (size_t j = 1; j < R; ++j) near[i * R + j] = std::max(near[i * R + j], near[i * R + j - 1]), far[i * R + j] = std::max(far[i * R + j], near[i * R + j] + 0.85 * thick);
    const auto put = [&](double u, double z) { const Vec3 q = at(s, u, z); at3.push_back(vec3(q[0], q[1], q[2])); };
    const auto held = [&](size_t j) {
      // (its foot runs out into the wall)
      const double left = (w.z(-int(j)) - w.z(-down)) / std::max(1e-9, std::min(strip, 0.6 * -w.z(-down)));
      const double deep = body.skin() ? into[i * D + j] + 0.2 * thick : s.deep[size_t(w.back) - j] + 0.05;
      return deep + (hold[i * D + j] - deep) * std::clamp(left, 0.0, 1.0);
    };
    for (size_t j = D; j-- > 0;) put(into[i * D + j], w.z(-int(j)));
    for (size_t j = 0; j < R; ++j) {
      const double z = w.z(int(j));
      put(near[i * R + j] + lead * std::clamp((z - w.z(up) + leadHigh) / leadHigh, 0.0, 1.0), z);
    }
    for (size_t j = R; j-- > 0;) put(far[i * R + j], w.z(int(j)));
    for (size_t j = 1; j < D; ++j) put(held(j), w.z(-int(j)));
  }
  // It may not run into itself: every step across lies on past the one before, from the wall to the inside.
  for (size_t i = 0; i + 1 < S; ++i)
    for (size_t k = 0; k < M; ++k) {
      const vec3 a = at3[i * M + k], b = at3[(i + 1) * M + k];
      const vec2 way = spots[i + 1].p - spots[i].p, m = spots[i].m, side(-m.y, m.x);
      const double turn = way.x * side.x + way.y * side.y, now = (b.x - a.x) * side.x + (b.y - a.y) * side.y;
      if (now * (turn < 0 ? -1 : 1) < 0.02 * std::hypot(way.x, way.y)) return std::nullopt;
    }
  MeshGL64 g;
  g.numProp = 3;
  for (const vec3& p : at3) g.vertProperties.insert(g.vertProperties.end(), {p.x, p.y, p.z});
  const auto tri = [&](size_t a, size_t b, size_t c) { g.triVerts.insert(g.triVerts.end(), {uint64_t(a), uint64_t(b), uint64_t(c)}); };
  for (size_t i = 0; i + 1 < S; ++i)
    for (size_t k = 0; k < M; ++k) {
      const size_t l = (k + 1) % M, a = i * M + k, b = i * M + l, c = (i + 1) * M + l, d = (i + 1) * M + k;
      tri(a, b, c), tri(a, c, d);
    }
  // The ends: the foot's points and the strip's, each opposite its own.
  const auto end = [&](size_t i, bool turned) {
    const auto t = [&](size_t a, size_t b, size_t c) { turned ? tri(i * M + a, i * M + b, i * M + c) : tri(i * M + a, i * M + c, i * M + b); };
    const size_t cut = D - 1, nearCut = D, farCut = D + 2 * R - 1;
    const auto outer = [&](size_t j) { return cut - j; };                       // of the foot, j heights back
    const auto inner = [&](size_t j) { return j == 0 ? farCut : farCut + j; };
    for (size_t j = 0; j + 1 < D; ++j) t(outer(j + 1), outer(j), inner(j)), t(outer(j + 1), inner(j), inner(j + 1));
    t(cut, nearCut, farCut);
    for (size_t j = 0; j + 1 < R; ++j) t(nearCut + j, nearCut + j + 1, farCut - j - 1), t(nearCut + j, farCut - j - 1, farCut - j);
  };
  end(0, false), end(S - 1, true);
  Manifold m(g);
  if (m.Status() != Manifold::Error::NoError) return std::nullopt;
  if (m.Volume() < 0) {
    for (size_t t = 0; t < g.triVerts.size(); t += 3) std::swap(g.triVerts[t + 1], g.triVerts[t + 2]);
    m = Manifold(g);
  }
  return m.Status() == Manifold::Error::NoError && m.Volume() > 1e-3 ? std::optional<Manifold>(m.Simplify(2e-3)) : std::nullopt;
}

// Where a strip comes too near the other wall, in its place or on its way there: at which step,
// at which height (below 0: back from the cut, under its own single skin), by how much (INFINITY: it runs into it).
struct Close {
  size_t i;
  int j;
  double by;
};
std::vector<Close> tooClose(const Manifold& m, const std::vector<Spot>& spots, const Near& body, int up, int down, const Work& w) {
  const MeshGL64 g = m.GetMeshGL64();
  std::vector<Vec3> points;
  const auto corner = [&](size_t v) { return Vec3{g.vertProperties[v * g.numProp], g.vertProperties[v * g.numProp + 1], g.vertProperties[v * g.numProp + 2]}; };
  for (size_t v = 0; v < g.NumVert(); ++v) points.push_back(corner(v));
  for (size_t f = 0; f < g.NumTri(); ++f) {
    const Vec3 a = corner(g.triVerts[f * 3]), b = corner(g.triVerts[f * 3 + 1]), c = corner(g.triVerts[f * 3 + 2]);
    // (as many points in a triangle as it is large)
    const double l = std::max({std::hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]), std::hypot(c[0] - a[0], c[1] - a[1], c[2] - a[2]), std::hypot(c[0] - b[0], c[1] - b[1], c[2] - b[2])});
    const int n = std::min(int(std::ceil(l / 0.2)), 40);
    if (n < 2) continue;  // (so small that its corners will do)
    for (int i = 0; i <= n; ++i)
      for (int j = i == 0 || i == n ? 1 : 0; j <= n - i; ++j) {
        const double p = double(i) / n, q = double(j) / n;
        points.push_back({a[0] + (b[0] - a[0]) * p + (c[0] - a[0]) * q, a[1] + (b[1] - a[1]) * p + (c[1] - a[1]) * q, a[2] + (b[2] - a[2]) * p + (c[2] - a[2]) * q});
      }
  }
  const double least = 0.9 * w.shape.room;
  const auto nearest = [&](const Vec3& p) {
    size_t best = 0;
    double most = INFINITY;
    for (size_t k = 0; k < spots.size(); ++k) {
      const vec2 d = vec2(p[0], p[1]) - spots[k].p;
      const double across = std::fabs(d.x * -spots[k].m.y + d.y * spots[k].m.x);
      if (across < most) most = across, best = k;
    }
    return best;
  };
  const auto inWall = [&](const Vec3& p) {
    const vec2 m = spots[nearest(p)].m;
    const Near::Hit h = body.look(p, {m.x, m.y, 0});  // (in the wall: the way in leads out of it)
    return h.t < INFINITY && !h.in;
  };
  std::vector<double> by(points.size(), 0);
  // First in its place alone: what stands deep in the wall there needs no look at its way in.
  for (const bool way : {false, true}) {
    if (way && std::any_of(by.begin(), by.end(), [](double b) { return b > kMuch; })) break;
    tbb::parallel_for(size_t(0), points.size(), [&](size_t i) {
      Vec3 p = points[i];
      if (p[2] < 0.05) {
        // (one with its own wall it may lie in it; a loose one lies under its skin, and only in its place)
        if (!body.skin() || way) return;
        const double d = body.distance(p);
        if (d < least) by[i] = least - d + 0.01;
        return;
      }
      // (its own wall is no hindrance: only what lies past the cut)
      for (double z = p[2]; z > 0.05; z -= kRise) {
        p[2] = z;
        const double d = body.distance(p, least + 1.5);
        // (between two points that both keep little room the wall could pass: is this one in it?)
        if (d >= least && least < 0.1 && d < least + 1.5 && inWall(p)) {
          by[i] = INFINITY;
          break;
        }
        if (d >= least) {
          if (!way) break;
          // (nothing can be nearer at the next height than that much less)
          if (d > least + 2 * kRise) z -= std::floor((d - least) / kRise - 1) * kRise;
          continue;
        }
        by[i] = std::max(by[i], least - d + 0.01);
        if (!way && !body.skin() && inWall(p)) by[i] = INFINITY;
        if (by[i] > kMuch || !way) break;
      }
    });
  }
  std::vector<size_t> near;
  for (size_t i = 0; i < points.size(); ++i)
    if (by[i] > 0) near.push_back(i);
  std::vector<Close> out(near.size());
  tbb::parallel_for(size_t(0), near.size(), [&](size_t k) {
    const size_t i = near[k];
    const Vec3& p = points[i];
    const int j = p[2] < 0 ? -std::min(down, int(std::lround(-p[2] / w.low))) : std::min(up, int(std::lround(p[2] / w.high)));
    // (a single skin has no wall to be in)
    out[k] = {nearest(p), j, by[i] < kMuch && !body.skin() && inWall(p) ? INFINITY : by[i]};
  });
  return out;
}

// The strip over a stretch of a run that keeps its room everywhere. Where something stands in its
// way it goes beside it. from and to: what came of the stretch.
std::optional<Manifold> fitted(const Run& run, double& from, double& to, double shortest, const Work& w, int& up) {
  double turned = 0;
  for (int cut = 0; cut < 20 && to - from >= shortest - 1e-6; ++cut) {
    std::vector<Spot> spots = between(run, from, to);
    // (the ways off the wall made more alike, so that they do not meet where the wall leans far in or out)
    if (turned > 0) {
      vec2 mean(0, 0);
      for (const Spot& s : spots) mean = mean + s.m;
      mean = mean / std::max(1e-9, std::hypot(mean.x, mean.y));
      bool holds = true;
      for (Spot& s : spots) {
        const int asUp = s.up, asDown = s.down;
        const vec2 m = s.m * (1 - turned) + mean * turned;
        s.m = m / std::max(1e-9, std::hypot(m.x, m.y));
        feel(s, *run.body, w);
        s.up = std::min(s.up, asUp), s.down = std::min(s.down, asDown), holds = holds && s.up > 0 && s.down > 0;
      }
      if (!holds) {
        turned = 0, from += kStep, to -= kStep;
        continue;
      }
    }
    int down = w.back;
    up = w.ahead;
    for (const Spot& s : spots) up = std::min(up, s.up), down = std::min(down, s.down);
    const size_t R = size_t(up + 1), D = size_t(down + 1), S = spots.size();
    std::vector<double> more(S * R, 0), under(S * D, 0);
    std::vector<Close> close;
    for (int pass = 0; pass < 5; ++pass) {
      const std::optional<Manifold> m = strip(spots, *run.body, up, down, w, more, under);
      if (!m) break;
      close = tooClose(*m, spots, *run.body, up, down, w);
      if (close.empty()) return m;
      if (std::any_of(close.begin(), close.end(), [&](const Close& c) { return c.by > kMuch; })) break;
      std::vector<double> add(S * R, 0), back(S * D, 0);
      for (const Close& c : close)
        for (size_t i = c.i ? c.i - 1 : 0; i < std::min(S, c.i + 2); ++i)
          for (int j = std::max(-down, c.j - 1); j <= std::min(up, c.j + 1); ++j) {
            if (j >= 0) add[i * R + size_t(j)] = std::max(add[i * R + size_t(j)], c.by);
            if (j <= 0) back[i * D + size_t(-j)] = std::max(back[i * D + size_t(-j)], c.by);
          }
      for (size_t i = 0; i < S * R; ++i) more[i] += add[i];
      for (size_t i = 0; i < S * D; ++i) under[i] += back[i];
    }
    // Round too sharp a corner: narrower, from its middle. Beside something: the longest stretch without it.
    const double step = (to - from) / double(S - 1);
    if (close.empty()) {
      if (turned < 1) turned += 0.5;
      else turned = 0, from += step, to -= step;
      continue;
    }
    turned = 0;
    std::vector<uint8_t> bad(S, 0);
    for (const Close& c : close) bad[c.i] = 1;
    size_t a = 0, b = 0;
    for (size_t i = 0; i < S;) {
      size_t e = i;
      while (e < S && !bad[e]) ++e;
      if (e - i > b - a) a = i, b = e;
      i = std::max(e, i) + 1;
    }
    if (b <= a + 1) return std::nullopt;
    const double f = from;
    from = f + step * (double(a) + (a > 0 ? 1 : 0)), to = f + step * (double(b) - 1 - (b < S ? 1 : 0));
  }
  return std::nullopt;
}

}  // namespace

struct Edge {
  Work w;
  Plane plane;
  std::vector<Near> bodies;  // (the runs point at them)
  std::vector<Run> runs;
  std::string none;  // why nothing of it can hold a tab
  double length = 0, shortest = 0;
  // The strips tried before, by where: of several tabs mostly one moves.
  struct Tried {
    std::optional<Manifold> strip;
    double a = 0, b = 0;
    int up = 0;
  };
  mutable std::map<std::array<long long, 4>, Tried> tried;
};

std::shared_ptr<const Edge> edgeOf(const Manifold& walls, const Manifold& skins, uint32_t lid, const CrossSection& inside, const Plane& plane, const Shape& shape0, const Tape& tape) {
  const auto found = std::make_shared<Edge>();
  Work& w = found->w;
  found->plane = plane, w.shape = shape0;
  if (!(w.shape.width > 0) || !(w.shape.reach > 0) || !(w.shape.thick > 0) || !(w.shape.room >= 0)) {
    found->none = "No glue tabs: give them a width, a reach and a thickness above 0.";
    return found;
  }
  w.shape.width = std::max(0.5, w.shape.width), w.shape.reach = std::min(w.shape.reach, 50.0), w.shape.room = std::max(kLeast, w.shape.room);
  w.ahead = std::clamp(int(std::ceil(w.shape.reach / kRise)), 2, 60), w.high = w.shape.reach / w.ahead;
  w.back = int(std::ceil(kAnchor / kRise)), w.low = kAnchor / w.back;
  manifold::mat3x4 to;
  for (int k = 0; k < 3; ++k) to[k][0] = plane.u[size_t(k)], to[k][1] = plane.v[size_t(k)], to[k][2] = plane.n[size_t(k)];
  to[3][0] = -dot(plane.u, plane.o), to[3][1] = -dot(plane.v, plane.o), to[3][2] = -dot(plane.n, plane.o);
  for (const TapeSpot& t : tape) w.tape.push_back({local(plane, t.at), t.r});

  const manifold::Polygons outline = inside.ToPolygons();
  const double shortest = std::min(w.shape.width, std::max(1.5, 0.4 * w.shape.width)), slab = w.strip() + 1;
  found->shortest = shortest;
  std::vector<Near>& bodies = found->bodies;
  bodies.reserve(2);
  std::vector<Run>& runs = found->runs;
  bool hollow = false;
  for (const bool skin : {false, true}) {
    const Manifold& m = skin ? skins : walls;
    if (m.IsEmpty()) continue;
    const Manifold there = m.Transform(to);
    bodies.emplace_back(there, lid, skin, -kAnchor - slab, w.shape.reach + slab);
    if (!bodies.back().empty()) runsOf(there, bodies.back(), outline, w, shortest, hollow, runs);
  }
  if (runs.empty()) {
    found->none = !hollow ? "No glue tabs: the body is solid at this cut, so there is no inside to put them on. Use pins, or hollow the body first."
                         : tape.empty() ? "No glue tabs: nowhere along this cut is there enough wall on both sides of it. Move the cut a little, or make the tabs shorter."
                                        : "No glue tabs: the masking tape and the shape of the wall leave no room for them. Move the cut a little, or make the tabs shorter.";
    return found;
  }
  // Round the car, from the bottom on: so the same place keeps its number when a size changes. And
  // the same way round for both pieces, though the plane of the other one is turned over: so a tab
  // stays on its side of the car when it goes to the other piece.
  const double hand = plane.hand;
  if (hand < 0)
    for (Run& r : runs) std::reverse(r.spots.begin(), r.spots.end());
  manifold::Rect all;
  for (const Run& r : runs)
    for (const Spot& s : r.spots) all.Union(s.p);
  const vec2 mid = all.Center();
  const auto turn = [&](const Run& r) {
    const vec2 p = r.spots[r.spots.size() / 2].p - mid;
    const double a = std::atan2(hand * p.x, p.y) + M_PI;  // (0 at the bottom)
    return a >= 2 * M_PI - 1e-9 ? 0 : a;
  };
  // (the way the runs themselves go: with the turn, or against it)
  double way = 0;
  for (const Run& r : runs)
    for (size_t i = 0; i + 1 < r.spots.size(); ++i) {
      const vec2 a = r.spots[i].p - mid, b = r.spots[i + 1].p - mid;
      way += hand * (a.y * b.x - a.x * b.y);
    }
  std::stable_sort(runs.begin(), runs.end(), [&](const Run& a, const Run& b) { return way >= 0 ? turn(a) < turn(b) : turn(a) > turn(b); });
  for (Run& r : runs) r.from = found->length, found->length += r.length();
  return found;
}

bool holds(const Edge& edge) { return !edge.runs.empty(); }

Made make(const Edge& edge, const std::vector<Ask>& asks) {
  Made made;
  if (asks.empty()) return made;
  if (edge.runs.empty()) {
    made.notes.push_back(edge.none);
    return made;
  }
  const Work& w = edge.w;
  const std::vector<Run>& runs = edge.runs;
  const Plane& plane = edge.plane;
  made.edge = edge.length;
  manifold::mat3x4 from;
  for (int k = 0; k < 3; ++k) from[0][k] = plane.u[size_t(k)], from[1][k] = plane.v[size_t(k)], from[2][k] = plane.n[size_t(k)], from[3][k] = plane.o[size_t(k)];

  // Where each tab is asked: how far along all of the edge.
  struct Place {
    int no;
    size_t run;
    double at;
  };
  std::vector<Place> places;
  std::vector<int> none, loose;
  for (size_t i = 0; i < asks.size(); ++i) {
    Place p{int(i) + 1, 0, 0};
    if (asks[i].near) {
      const P3 q = local(plane, *asks[i].near);
      double best = INFINITY;
      for (size_t r = 0; r < runs.size(); ++r)
        for (size_t k = 0; k + 1 < runs[r].spots.size(); ++k) {
          const vec2 a = runs[r].spots[k].p, d = runs[r].spots[k + 1].p - a, e = vec2(q[0], q[1]) - a;
          const double l2 = d.x * d.x + d.y * d.y, t = l2 > 0 ? std::clamp((e.x * d.x + e.y * d.y) / l2, 0.0, 1.0) : 0, far = std::hypot(e.x - d.x * t, e.y - d.y * t);
          if (far < best) best = far, p.run = r, p.at = (double(k) + t) * runs[r].step;
        }
      if (best > w.shape.width) {  // (nothing like it here)
        none.push_back(p.no);
        continue;
      }
    } else {
      const double s = std::isfinite(asks[i].s) ? asks[i].s : 0.5;
      p.at = (s > 1 || s < 0 ? s - std::floor(s) : s) * made.edge;
      while (p.run + 1 < runs.size() && p.at > runs[p.run].length()) p.at -= runs[p.run++].length();
    }
    places.push_back(p);
  }
  struct Put {
    int no;
    size_t run;
    double a, b;
    Tab tab;
  };
  std::vector<Put> tabs;
  const double apart = 0.5;
  // One tab made at a place, if there is room between those that are there.
  const auto put = [&](const Place& p, double least) {
    const Run& run = runs[p.run];
    double lo = 0, hi = run.length();
    for (const Put& o : tabs) {
      if (o.run != p.run) continue;
      if ((o.a + o.b) / 2 <= p.at) lo = std::max(lo, o.b + apart);
      else hi = std::min(hi, o.a - apart);
    }
    if (hi - lo < least) return false;
    const double wide = std::min(w.shape.width, hi - lo), at = std::clamp(p.at, lo + wide / 2, hi - wide / 2);
    double a = at - wide / 2, b = at + wide / 2;
    if (edge.tried.size() > 4000) edge.tried.clear();
    const auto key = std::array<long long, 4>{(long long)(p.run), std::llround(a * 1e4), std::llround(b * 1e4), std::llround(least * 1e4)};
    auto had = edge.tried.find(key);
    if (had == edge.tried.end()) {
      Edge::Tried n{std::nullopt, a, b, 0};
      n.strip = fitted(run, n.a, n.b, least, w, n.up);
      had = edge.tried.emplace(key, std::move(n)).first;
    }
    if (!had->second.strip) return false;
    const std::optional<Manifold>& m = had->second.strip;
    a = had->second.a, b = had->second.b;
    const int up = had->second.up;
    Put o{p.no, p.run, a, b, {}};
    const std::vector<Spot> spots = between(run, (a + b) / 2 - 0.01, (a + b) / 2 + 0.01);
    for (size_t k = 0; k < 3; ++k) o.tab.at[k] = plane.o[k] + plane.u[k] * spots[1].p.x + plane.v[k] * spots[1].p.y;
    o.tab.solid = m->Transform(from), o.tab.wide = b - a, o.tab.reach = w.z(up), o.tab.loose = run.body->skin();
    o.tab.s = (run.from + (a + b) / 2) / made.edge;
    if (o.tab.loose) loose.push_back(p.no);
    tabs.push_back(std::move(o));
    return true;
  };
  // Those on one stretch side by side, each as near to its place as that goes. One that does
  // not go there takes the nearest place where it does.
  std::vector<Place> rest;
  for (size_t r = 0; r < runs.size(); ++r) {
    std::vector<Place> here;
    for (const Place& p : places)
      if (p.run == r) here.push_back(p);
    std::stable_sort(here.begin(), here.end(), [](const Place& a, const Place& b) { return a.at < b.at; });
    const double len = runs[r].length(), wide = std::min(w.shape.width, len);
    while (double(here.size()) * (wide + apart) - apart > len + 1e-6 && here.size() > 1) rest.push_back(here.back()), here.pop_back();
    for (size_t k = 0; k < here.size(); ++k) here[k].at = std::max(here[k].at, k ? here[k - 1].at + wide + apart : wide / 2);
    for (size_t k = here.size(); k-- > 0;) here[k].at = std::min(here[k].at, k + 1 < here.size() ? here[k + 1].at - wide - apart : len - wide / 2);
    for (const Place& p : here)
      if (!put(p, std::min(wide, std::max(edge.shortest, 0.7 * wide)))) rest.push_back(p);
  }
  for (const Place& p : rest) {
    const double mine = runs[p.run].from + p.at;
    std::vector<std::pair<double, Place>> others;
    for (size_t r = 0; r < runs.size(); ++r) {
      const int n = std::max(1, int(std::ceil(runs[r].length() / (0.5 * w.shape.width))));
      for (int i = 0; i <= n; ++i) {
        const double at = runs[r].length() * i / n, d = std::fabs(runs[r].from + at - mine);
        others.push_back({std::min(d, made.edge - d), {p.no, r, at}});
      }
    }
    std::stable_sort(others.begin(), others.end(), [](const auto& a, const auto& b) { return a.first < b.first; });
    bool done = false;
    for (const double share : {0.7, 0.0})
      for (size_t i = 0; i < others.size() && i < 60 && !done; ++i) done = put(others[i].second, std::max(edge.shortest, share * w.shape.width));
    if (!done) none.push_back(p.no);
  }
  std::sort(tabs.begin(), tabs.end(), [](const Put& a, const Put& b) { return a.no < b.no; });
  std::sort(none.begin(), none.end()), std::sort(loose.begin(), loose.end());
  std::vector<int> narrow, low;
  double least = INFINITY, lowest = INFINITY;
  for (Put& o : tabs) {
    const int no = o.no;
    Tab& t = o.tab;
    if (t.wide < 0.85 * w.shape.width) narrow.push_back(no), least = std::min(least, t.wide);
    if (t.reach < 0.85 * w.shape.reach) low.push_back(no), lowest = std::min(lowest, t.reach);
    made.tabs.push_back(std::move(t));
  }
  if (!none.empty()) made.notes.push_back(listed(none) + (none.size() == 1 ? " is" : " are") + " left out: there is no room for " + (none.size() == 1 ? "it" : "them") + " along the inside of the wall.");
  if (!narrow.empty()) made.notes.push_back(listed(narrow) + (narrow.size() == 1 ? " is " : " are down to ") + mm(least) + " wide: there is no more room beside " + (narrow.size() == 1 ? "it" : "them") + ".");
  if (!low.empty()) made.notes.push_back(listed(low) + (low.size() == 1 ? " reaches " : " reach as little as ") + mm(lowest) + " past the cut: the wall behind " + (low.size() == 1 ? "it" : "them") + " ends there.");
  if (!loose.empty()) made.notes.push_back(listed(loose) + (loose.size() == 1 ? " is a loose piece" : " are loose pieces") + ": the body is a single thin skin there, with no wall to join to. Hollow the body first, or give it a wall.");
  return made;
}

}  // namespace glue
}  // namespace anvil
