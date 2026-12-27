// A level edge round the windows, inside: where glass comes to rest, the wall is made to run
// even, a chosen way behind the outside. Its shape is that of a sheet bent one way when the
// window nearly allows it (flat sheet then lies on it all round), else that of the glass.
// Everything is read along the window's own axis: the first way into the body is its outside,
// the first way out the inside of its wall. Only the inside is touched: what is taken off
// stops `least` short of the outside, what is put on is laid against the wall from behind.
// ANVIL_DEBUG tells the times.
#include "windowseat.h"

#include <manifold/manifold.h>
#include <tbb/parallel_for.h>
#include <tbb/parallel_invoke.h>

#include <algorithm>
#include <chrono>
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <queue>
#include <string>
#include <unordered_map>
#include <vector>

#include "bvh.h"
#include "glass.h"
#include "glassmesh.h"
#include "masterheal.h"
#include "queries.h"
#include "rays.h"

#undef near  // (Windows' own headers, which TBB brings along)
#undef far

namespace anvil {

Mesh finishedAsIs(const manifold::Manifold& body, int& crumbs, const std::vector<manifold::Box>& regions, const Mesh* before);  // windowcut.cpp

using manifold::Manifold;
using manifold::MeshGL64;
using glass::V3;

namespace {

constexpr double kInf = std::numeric_limits<double>::infinity();
constexpr double kGrid = 0.08;

struct Field {
  int nx = 0, ny = 0;
  std::vector<double> v;
  Field() = default;
  Field(int a, int b, double d) : nx(a), ny(b), v(size_t(a) * b, d) {}
  double& operator()(int i, int j) { return v[size_t(j) * nx + i]; }
  double operator()(int i, int j) const { return v[size_t(j) * nx + i]; }
};

/** A sheet bent one way: straight lines that meet in one point (far off: side by side). */
struct Bent {
  double ax = 0, ay = 0, p0 = 0, m = 1, r0 = 1, off = kInf;
  std::array<double, 6> c{};
  std::array<double, 6> terms(double x, double y) const {
    const double r = std::hypot(x - ax, y - ay);
    double d = std::atan2(y - ay, x - ax) - p0;
    d -= 6.283185307179586 * std::round(d / 6.283185307179586);
    const double q = d / m, k = r / r0;
    return {1, r - r0, k * q, k * q * q, k * q * q * q, k * q * q * q * q};
  }
  double at(double x, double y) const {
    const auto t = terms(x, y);
    double s = 0;
    for (int i = 0; i < 6; ++i) s += c[i] * t[i];
    return s;
  }
};
bool solve6(std::array<double, 36>& M, std::array<double, 6>& b) {
  for (int c = 0; c < 6; ++c) {
    int p = c;
    for (int r = c + 1; r < 6; ++r)
      if (std::fabs(M[r * 6 + c]) > std::fabs(M[p * 6 + c])) p = r;
    if (std::fabs(M[p * 6 + c]) < 1e-14) return false;
    for (int j = 0; j < 6; ++j) std::swap(M[c * 6 + j], M[p * 6 + j]);
    std::swap(b[c], b[p]);
    for (int r = 0; r < 6; ++r) {
      if (r == c) continue;
      const double k = M[r * 6 + c] / M[c * 6 + c];
      for (int j = c; j < 6; ++j) M[r * 6 + j] -= k * M[c * 6 + j];
      b[r] -= k * b[c];
    }
  }
  for (int i = 0; i < 6; ++i) b[i] /= M[i * 7];
  return true;
}
/**
 * The bent sheet nearest to the points at their worst (off: what 99 in 100 keep within).
 * floor (how many of the points, from the first): a sheet that lies on those from above, as low as it can
 * with `share` of them under it; the others only steady it (off: how high it lies then, over the floor's points).
 */
Bent bentThrough(const std::vector<V3>& p, double cx, double cy, size_t floor = 0, double share = 1) {
  std::vector<Bent> tried(36 * 9);
  tbb::parallel_for(size_t(0), tried.size(), [&](size_t n) {
    static const double far[9] = {-60, -100, -180, -400, 5000, 400, 180, 100, 60};
    Bent b;
    const double th = double(n / 9) * 0.0872664626, D = far[n % 9];
    b.ax = cx + D * std::cos(th), b.ay = cy + D * std::sin(th), b.r0 = std::fabs(D), b.p0 = std::atan2(cy - b.ay, cx - b.ax);
    double most = 0, least = kInf;
    for (const V3& q : p) {
      double d = std::atan2(q[1] - b.ay, q[0] - b.ax) - b.p0;
      d -= 6.283185307179586 * std::round(d / 6.283185307179586);
      most = std::max(most, std::fabs(d)), least = std::min(least, std::hypot(q[0] - b.ax, q[1] - b.ay));
    }
    if (least < 15 || most > 1.4) return;
    b.m = most;
    std::vector<std::array<double, 6>> t(p.size());
    std::vector<double> w(p.size(), 1), e(p.size());
    for (size_t i = 0; i < p.size(); ++i) t[i] = b.terms(p[i][0], p[i][1]);
    for (int round = 0; round < 9; ++round) {
      std::array<double, 36> M{};
      std::array<double, 6> r{};
      for (size_t i = 0; i < p.size(); ++i)
        for (int a = 0; a < 6; ++a) {
          r[a] += w[i] * t[i][a] * p[i][2];
          for (int k = 0; k < 6; ++k) M[a * 6 + k] += w[i] * t[i][a] * t[i][k];
        }
      for (int a = 0; a < 6; ++a) M[a * 7] += 1e-9 * double(p.size());
      if (!solve6(M, r)) return;
      b.c = r;
      for (size_t i = 0; i < p.size(); ++i) {
        double z = 0;
        for (int a = 0; a < 6; ++a) z += r[a] * t[i][a];
        e[i] = floor ? p[i][2] - z : std::fabs(z - p[i][2]);
        w[i] = !floor || (i < floor && e[i] > 0) ? (std::fabs(e[i]) + 0.02) * (std::fabs(e[i]) + 0.02) : i < floor ? 0.02 * 0.02 : 1e-5;
      }
      if (floor && round > 1) {  // (the few highest do not count: the seat stays narrow there)
        std::vector<double> high(e.begin(), e.begin() + std::ptrdiff_t(floor));
        const auto k = high.begin() + std::ptrdiff_t(share * double(floor - 1));
        std::nth_element(high.begin(), k, high.end());
        for (size_t i = 0; i < floor; ++i)
          if (e[i] > *k) w[i] = 0;
        double mean = 0;
        for (size_t i = 0; i < floor; ++i) mean += (p[i][2] - e[i]) / double(floor);
        b.off = mean + *k;
      }
    }
    if (!floor) {
      std::nth_element(e.begin(), e.begin() + std::ptrdiff_t(e.size() * 99 / 100), e.end());
      b.off = e[e.size() * 99 / 100];
    }
    tried[n] = b;
  });
  return *std::min_element(tried.begin(), tried.end(), [](const Bent& a, const Bent& b) { return a.off < b.off; });
}

/** Per point the most of f within r of it, raised by a ball of that size: r off the surface f, straight in. */
Field ballOver(const Field& f, double r) {
  const int n = int(std::ceil(r / kGrid));
  std::vector<std::array<double, 3>> b;
  for (int j = -n; j <= n; ++j)
    for (int i = -n; i <= n; ++i)
      if (const double q = r * r - (i * i + j * j) * kGrid * kGrid; q >= 0) b.push_back({double(i), double(j), std::sqrt(q)});
  Field out(f.nx, f.ny, -kInf);
  tbb::parallel_for(0, f.ny, [&](int y) {
    for (int x = 0; x < f.nx; ++x)
      for (const auto& q : b) {
        const int i = x + int(q[0]), j = y + int(q[1]);
        if (i >= 0 && j >= 0 && i < f.nx && j < f.ny) out(x, y) = std::max(out(x, y), f(i, j) + q[2]);
      }
  });
  return out;
}

/** Cells without a value get the nearest one's. */
void spread(Field& f) {
  std::queue<std::pair<int, int>> q;
  for (int j = 0; j < f.ny; ++j)
    for (int i = 0; i < f.nx; ++i)
      if (std::isfinite(f(i, j))) q.push({i, j});
  while (!q.empty()) {
    const auto [i, j] = q.front();
    q.pop();
    for (const auto& d : {std::pair{1, 0}, {-1, 0}, {0, 1}, {0, -1}}) {
      const int a = i + d.first, b = j + d.second;
      if (a < 0 || b < 0 || a >= f.nx || b >= f.ny || std::isfinite(f(a, b))) continue;
      f(a, b) = f(i, j), q.push({a, b});
    }
  }
}

struct Seat {
  std::string id;
  glass::Surface s;
  double x0 = 0, y0 = 0;
  Field glassAt, skin, wall, next, edge, apart, between;  // depths; from the opening's edge (- inside it); nearer to this window than to the next by; that post's width
  Field keep, base, face;                                       // as deep as the wall has to stay; the seat, still at depth 0
  std::vector<V3> rim;                                     // the opening's edge, on the glass
  Bent bent;
  bool flat = false, laid = false;
  double depth = 0;
  size_t taken = 0, put = 0;
};

/** Points looked up by place: how far the nearest is, when within kReach. */
struct Near {
  static constexpr double kCell = 1.5, kReach = 6;
  std::unordered_map<int64_t, std::vector<V3>> at;
  static int64_t key(int a, int b, int c) { return ((int64_t(a) + 4096) << 40) | ((int64_t(b) + 4096) << 20) | (int64_t(c) + 4096); }
  static int cell(double v) { return int(std::floor(v / kCell)); }
  void add(const V3& p) { at[key(cell(p[0]), cell(p[1]), cell(p[2]))].push_back(p); }
  double from(const V3& p) const {
    const int c[3] = {cell(p[0]), cell(p[1]), cell(p[2])}, far = int(kReach / kCell);
    double best = kReach * kReach;
    for (int ring = 0; ring <= far && (ring - 1) * kCell < std::sqrt(best); ++ring)
      for (int i = -ring; i <= ring; ++i)
        for (int j = -ring; j <= ring; ++j)
          for (int k = -ring; k <= ring; k += std::max(std::abs(i), std::abs(j)) == ring ? 1 : std::max(1, 2 * ring)) {
            const auto it = at.find(key(c[0] + i, c[1] + j, c[2] + k));
            if (it == at.end()) continue;
            for (const V3& r : it->second) best = std::min(best, (r[0] - p[0]) * (r[0] - p[0]) + (r[1] - p[1]) * (r[1] - p[1]) + (r[2] - p[2]) * (r[2] - p[2]));
          }
    return best < kReach * kReach ? std::sqrt(best) : kInf;
  }
};

/** The space between two depths over the cells marked. */
Manifold slab(const Seat& q, const Field& front, const Field& back, std::vector<uint8_t> on) {
  const int nx = front.nx, ny = front.ny;
  const auto at = [&](int i, int j) -> uint8_t& { return on[size_t(j) * nx + i]; };
  for (bool again = true; again;) {  // (no two cells that meet in a corner only)
    again = false;
    for (int j = 0; j + 2 < ny; ++j)
      for (int i = 0; i + 2 < nx; ++i) {
        uint8_t &a = at(i, j), &b = at(i + 1, j), &c = at(i, j + 1), &d = at(i + 1, j + 1);
        if (a && d && !b && !c) a = d = 0, again = true;
        if (b && c && !a && !d) b = c = 0, again = true;
      }
  }
  MeshGL64 m;
  m.numProp = 3;
  std::vector<int64_t> id(size_t(nx) * ny, -1);
  const auto corner = [&](int i, int j) {
    int64_t& k = id[size_t(j) * nx + i];
    if (k < 0) {
      k = int64_t(m.vertProperties.size() / 3);
      for (const double z : {front(i, j), back(i, j)}) {
        const V3 p = q.s.fr.at(q.x0 + i * kGrid, q.y0 + j * kGrid, z);
        m.vertProperties.insert(m.vertProperties.end(), p.begin(), p.end());
      }
    }
    return uint64_t(k);
  };
  const auto tri = [&](uint64_t a, uint64_t b, uint64_t c) { m.triVerts.insert(m.triVerts.end(), {a, b, c}); };
  const auto side = [&](uint64_t a, uint64_t b) { tri(a, b, b + 1), tri(a, b + 1, a + 1); };
  for (int j = 0; j + 1 < ny; ++j)
    for (int i = 0; i + 1 < nx; ++i) {
      if (!at(i, j)) continue;
      const uint64_t a = corner(i, j), b = corner(i + 1, j), c = corner(i + 1, j + 1), d = corner(i, j + 1);
      tri(a, c, b), tri(a, d, c), tri(a + 1, b + 1, c + 1), tri(a + 1, c + 1, d + 1);
      if (!j || !at(i, j - 1)) side(a, b);
      if (i + 2 >= nx || !at(i + 1, j)) side(b, c);
      if (j + 2 >= ny || !at(i, j + 1)) side(c, d);
      if (!i || !at(i - 1, j)) side(d, a);
    }
  if (m.triVerts.empty()) return {};
  Manifold out(m);
  if (out.Status() != Manifold::Error::NoError) return {};
  return out.Simplify(0.008);
}

}  // namespace

namespace {
std::string say(double v) {
  char t[16];
  std::snprintf(t, sizeof t, "%g", v);
  return t;
}
// Loose bits too small to see, left where a cut only just touches an edge.
void dropSlivers(Mesh& m) {
  std::vector<uint32_t> up(m.pos.size() / 3);
  for (uint32_t i = 0; i < up.size(); ++i) up[i] = i;
  const auto root = [&](uint32_t i) {
    while (up[i] != i) i = up[i] = up[up[i]];
    return i;
  };
  for (size_t f = 0; f < m.idx.size(); f += 3)
    for (int c = 1; c < 3; ++c) up[root(m.idx[f + c])] = root(m.idx[f]);
  std::unordered_map<uint32_t, std::array<float, 6>> box;
  for (uint32_t i = 0; i < up.size(); ++i) {
    auto& b = box.try_emplace(root(i), std::array<float, 6>{1e9f, 1e9f, 1e9f, -1e9f, -1e9f, -1e9f}).first->second;
    for (int k = 0; k < 3; ++k) b[k] = std::min(b[k], m.pos[i * 3 + k]), b[k + 3] = std::max(b[k + 3], m.pos[i * 3 + k]);
  }
  std::vector<uint32_t> kept;
  for (size_t f = 0; f < m.idx.size(); f += 3) {
    const auto& b = box[root(m.idx[f])];
    if (std::max({b[3] - b[0], b[4] - b[1], b[5] - b[2]}) > 0.1f) kept.insert(kept.end(), {m.idx[f], m.idx[f + 1], m.idx[f + 2]});
  }
  if (kept.size() < m.idx.size()) m.idx = std::move(kept), m = compact(m.pos, m.idx).mesh;
}
}  // namespace

StepOut levelEdges(const Mesh& mesh, const Mesh& model, const std::vector<EdgeWindow>& windows, const nlohmann::json& seat, const Tape& tape) {
  const auto num = [&](const char* k, double d) { return seat.contains(k) && seat[k].is_number() ? seat[k].get<double>() : d; };
  for (const auto& [name, lo, hi] : {std::tuple{"width", 0.8, 5.0}, {"wall", 0.3, 3.0}, {"depth", 0.0, 6.0}})
    if (const double v = num(name, lo); !(v >= lo && v <= hi)) throw StepError("The level edge for the glass cannot be made with this " + std::string(name) + ": it has to be " + say(lo) + " to " + say(hi) + " mm.");
  const double width = num("width", 1.8), least = num("wall", 0.8), asked = num("depth", 0);
  // Posts slimmer than `slim` stay stouter; right at the opening the wall may run out thinner.
  const double post = 1.25 * least, edgeLeast = 0.625 * least, slim = 2.6;
  // Mostly this much of it to rest on, unless that lies too deep; a bent sheet may leave the glass by flatLimit.
  const double enough = 0.8, share = 0.9, deepest = std::max(1.6, 2 * least), flatLimit = 0.6;
  const auto t0 = std::chrono::steady_clock::now();
  const auto lap = [&](const char* what) {
    if (std::getenv("ANVIL_DEBUG")) std::fprintf(stderr, "[seat] %.1f s %s\n", std::chrono::duration<double>(std::chrono::steady_clock::now() - t0).count(), what);
  };
  const RayCaster cast(mesh.pos, mesh.idx), modelCast(model.pos, model.idx);
  // The glass the model had: its panes tell it better than the rims do.
  nlohmann::json curves;
  {
    nlohmann::json ask = nlohmann::json::array();
    for (size_t n = 0; n < windows.size(); ++n) ask.push_back({{"key", std::to_string(n)}, {"points", windows[n].points}, {"normal", windows[n].normal}});
    curves = glassCurve(model, {{"windows", ask}}).value.at("curves");
  }
  std::vector<Seat> seats(windows.size());
  lap("glass");

  // ---------------------------------------------------------------- 1. every window read along its axis
  for (size_t n = 0; n < seats.size(); ++n) {
    Seat& q = seats[n];
    q.id = windows[n].id;
    const std::vector<V3>& pts = windows[n].points;
    if (pts.size() < 3) continue;
    const glass::Frame fr = glass::frameOf(pts, windows[n].normal);
    manifold::SimplePolygon ring;
    for (const V3& p : pts) ring.push_back(fr.flat(p));
    const auto outline = glass::ccw(ring);
    q.s = glass::fitGlass(model, modelCast, fr, pts, outline, 0, true);
    if (const auto curve = curves[std::to_string(n)].get<std::vector<V3>>(); !curve.empty()) q.s.follow(curve);
    const double pad = width + 1.6;
    double hx = -kInf, hy = -kInf;
    q.x0 = q.y0 = kInf;
    for (const auto& p : ring) q.x0 = std::min(q.x0, p.x - pad), q.y0 = std::min(q.y0, p.y - pad), hx = std::max(hx, p.x + pad), hy = std::max(hy, p.y + pad);
    const int nx = int((hx - q.x0) / kGrid) + 2, ny = int((hy - q.y0) / kGrid) + 2;
    q.glassAt = q.skin = q.wall = q.next = Field(nx, ny, kInf);
    q.edge = Field(nx, ny, kInf), q.apart = Field(nx, ny, 9), q.between = Field(nx, ny, 99);
    const auto facing = [&](int f) {
      const float *a = &mesh.pos[size_t(mesh.idx[size_t(f) * 3]) * 3], *b = &mesh.pos[size_t(mesh.idx[size_t(f) * 3 + 1]) * 3], *c = &mesh.pos[size_t(mesh.idx[size_t(f) * 3 + 2]) * 3];
      const V3 e{double(b[0]) - a[0], double(b[1]) - a[1], double(b[2]) - a[2]}, g{double(c[0]) - a[0], double(c[1]) - a[1], double(c[2]) - a[2]};
      return (e[1] * g[2] - e[2] * g[1]) * fr.w[0] + (e[2] * g[0] - e[0] * g[2]) * fr.w[1] + (e[0] * g[1] - e[1] * g[0]) * fr.w[2];
    };
    // in, out and what comes behind: gaps in the wall under 0.3 mm do not count
    const auto look = [&](double x, double y, double glassAt, double& in, double& out, double& next) {
      in = out = next = kInf;
      double at = glassAt - 5;
      for (int k = 0; k < 16; ++k) {
        const auto h = cast.firstHit(fr.at(x, y, at), fr.w);
        if (h.face < 0 || at + h.t > glassAt + 12) return;
        at += h.t;
        if (facing(h.face) < 0) {
          if (std::isfinite(out) && at - out > 0.3) { next = at; return; }
          if (!std::isfinite(in)) in = at;
          out = kInf;
        } else if (std::isfinite(in)) {
          if (at > glassAt + 0.3 && in < glassAt + 2.6) out = at;
          else in = kInf;  // (a mirror in front)
        }
        at += 1e-4;
      }
    };
    std::vector<uint8_t> open(size_t(nx) * ny, 0);
    tbb::parallel_for(0, ny, [&](int j) {
      for (int i = 0; i < nx; ++i) {
        const double x = q.x0 + i * kGrid, y = q.y0 + j * kGrid;
        q.glassAt(i, j) = q.s.depth(x, y);
        look(x, y, q.glassAt(i, j), q.skin(i, j), q.wall(i, j), q.next(i, j));
        open[size_t(j) * nx + i] = !std::isfinite(q.wall(i, j)) && glass::edgeDistance(outline, x, y) < 1;
      }
    });
    // the opening: the largest open spot; its edge to a hundredth
    std::vector<int> part(open.size(), 0);
    int best = 0;
    size_t most = 0;
    for (size_t c = 0, name = 0; c < open.size(); ++c) {
      if (!open[c] || part[c]) continue;
      std::vector<size_t> go{c};
      part[c] = int(++name);
      for (size_t k = 0; k < go.size(); ++k) {
        const int i = int(go[k] % nx), j = int(go[k] / nx);
        for (const auto& d : {std::pair{1, 0}, {-1, 0}, {0, 1}, {0, -1}}) {
          const int a = i + d.first, b = j + d.second;
          if (a < 0 || b < 0 || a >= nx || b >= ny) continue;
          const size_t o = size_t(b) * nx + a;
          if (open[o] && !part[o]) part[o] = int(name), go.push_back(o);
        }
      }
      if (go.size() > most) most = go.size(), best = int(name);
    }
    if (!best) continue;  // (shut)
    std::vector<std::array<double, 2>> rim;
    const auto isOpen = [&](int i, int j) { return part[size_t(j) * nx + i] == best; };
    for (int j = 0; j + 1 < ny; ++j)
      for (int i = 0; i + 1 < nx; ++i)
        for (int k = 0; k < 2; ++k) {
          const int a = i + (k == 0), b = j + (k == 1);
          if (isOpen(i, j) == isOpen(a, b)) continue;
          double t0 = isOpen(i, j) ? 0 : 1, t1 = 1 - t0;  // open at t0
          for (int r = 0; r < 4; ++r) {
            const double t = (t0 + t1) / 2, x = q.x0 + (i + t * (a - i)) * kGrid, y = q.y0 + (j + t * (b - j)) * kGrid;
            double in, out, next;
            look(x, y, q.s.depth(x, y), in, out, next);
            (std::isfinite(out) ? t1 : t0) = t;
          }
          const double t = (t0 + t1) / 2;
          rim.push_back({q.x0 + (i + t * (a - i)) * kGrid, q.y0 + (j + t * (b - j)) * kGrid});
        }
    for (const auto& p : rim) {
      q.rim.push_back(fr.at(p[0], p[1], q.s.depth(p[0], p[1])));
      const int reach = int((width + 1.5) / kGrid) + 1, ci = int((p[0] - q.x0) / kGrid), cj = int((p[1] - q.y0) / kGrid);
      for (int j = std::max(0, cj - reach); j < std::min(ny, cj + reach + 2); ++j)
        for (int i = std::max(0, ci - reach); i < std::min(nx, ci + reach + 2); ++i)
          q.edge(i, j) = std::min(q.edge(i, j), std::hypot(q.x0 + i * kGrid - p[0], q.y0 + j * kGrid - p[1]));
    }
    for (int j = 0; j < ny; ++j)
      for (int i = 0; i < nx; ++i)
        if (isOpen(i, j)) q.edge(i, j) = -q.edge(i, j);
  }

  lap("windows read");

  // ---------------------------------------------------------------- the outside, as dots with their facing: the model's own faces the body still has
  struct Dot { V3 p, n; };
  std::vector<Dot> outside;
  {
    std::vector<V3> lo, hi;
    for (const Seat& q : seats) {
      V3 a{kInf, kInf, kInf}, b{-kInf, -kInf, -kInf};
      for (const V3& p : q.rim)
        for (int k = 0; k < 3; ++k) a[k] = std::min(a[k], p[k] - width - 5), b[k] = std::max(b[k], p[k] + width + 5);
      lo.push_back(a), hi.push_back(b);
    }
    const MeshBVH onBody(mesh.pos, mesh.idx);
    std::vector<std::vector<Dot>> part(model.faceCount());
    tbb::parallel_for(size_t(0), model.faceCount(), [&](size_t f) {
      V3 c[3];
      for (int k = 0; k < 3; ++k)
        for (int d = 0; d < 3; ++d) c[k][d] = model.pos[size_t(model.idx[f * 3 + k]) * 3 + d];
      const V3 e{c[1][0] - c[0][0], c[1][1] - c[0][1], c[1][2] - c[0][2]}, g{c[2][0] - c[0][0], c[2][1] - c[0][1], c[2][2] - c[0][2]};
      V3 n{e[1] * g[2] - e[2] * g[1], e[2] * g[0] - e[0] * g[2], e[0] * g[1] - e[1] * g[0]};
      const double l = std::sqrt(n[0] * n[0] + n[1] * n[1] + n[2] * n[2]);
      if (!(l > 1e-9)) return;
      for (double& x : n) x /= l;
      bool near = false;
      for (size_t w = 0; w < lo.size() && !near; ++w) {
        near = true;
        for (int d = 0; d < 3; ++d) near = near && std::max({c[0][d], c[1][d], c[2][d]}) > lo[w][d] && std::min({c[0][d], c[1][d], c[2][d]}) < hi[w][d];
      }
      if (!near) return;
      const double longest = std::sqrt(std::max({e[0] * e[0] + e[1] * e[1] + e[2] * e[2], g[0] * g[0] + g[1] * g[1] + g[2] * g[2], (e[0] - g[0]) * (e[0] - g[0]) + (e[1] - g[1]) * (e[1] - g[1]) + (e[2] - g[2]) * (e[2] - g[2])}));
      const int m = std::max(1, int(std::ceil(longest / kGrid)));
      for (int i = 0; i <= m; ++i)
        for (int j = 0; i + j <= m; ++j) {
          const double a = double(i) / m, b = double(j) / m;
          const V3 p{c[0][0] + a * e[0] + b * g[0], c[0][1] + a * e[1] + b * g[1], c[0][2] + a * e[2] + b * g[2]};
          bool in = false;
          for (size_t w = 0; w < lo.size() && !in; ++w) in = p[0] > lo[w][0] && p[1] > lo[w][1] && p[2] > lo[w][2] && p[0] < hi[w][0] && p[1] < hi[w][1] && p[2] < hi[w][2];
          if (!in) continue;
          const auto h = onBody.closestPointToPoint(p, 0.01);
          if (h && h->distance < 0.003) part[f].push_back({p, n});
        }
    });
    for (const auto& p : part) outside.insert(outside.end(), p.begin(), p.end());
  }

  lap("outside");

  // ---------------------------------------------------------------- 2. how far each window may go, and how deep it has to
  std::vector<Near> posts(seats.size());
  for (size_t n = 0; n < seats.size(); ++n)
    for (size_t i = 0; i < seats[n].rim.size(); i += 2)
      for (double z = 0; z < 1.9; z += 0.3) {  // (as deep as glass on a seat reaches)
        V3 p = seats[n].rim[i];
        for (int k = 0; k < 3; ++k) p[k] += z * seats[n].s.fr.w[k];
        posts[n].add(p);
      }
  for (size_t n = 0; n < seats.size(); ++n) {
    Seat& q = seats[n];
    if (q.rim.empty()) continue;
    const int nx = q.edge.nx, ny = q.edge.ny;
    tbb::parallel_for(0, ny, [&](int j) {
      for (int i = 0; i < nx; ++i) {
        if (!(q.edge(i, j) > 0 && q.edge(i, j) < width + 0.8)) continue;
        const V3 p = q.s.fr.at(q.x0 + i * kGrid, q.y0 + j * kGrid, q.glassAt(i, j) + 1);
        const double own = posts[n].from(p);
        double other = kInf;
        for (size_t o = 0; o < seats.size(); ++o)
          if (o != n) other = std::min(other, posts[o].from(p));
        if (std::isfinite(other)) q.apart(i, j) = other - own, q.between(i, j) = other + own;
      }
    });
    // the outside; in the opening the glass. (At its very edge a column grazes the cut: the outside just beside it counts.)
    Field skin = q.skin;
    for (int j = 0; j < ny; ++j)
      for (int i = 0; i < nx; ++i)
        if (q.edge(i, j) <= 0) skin(i, j) = q.glassAt(i, j);
    spread(skin);
    Field calm = skin;
    const int r = int(0.3 / kGrid);
    for (int j = r; j < ny - r; ++j)
      for (int i = r; i < nx - r; ++i) {
        if (!(q.edge(i, j) > 0 && q.edge(i, j) < 0.35)) continue;
        double low = kInf;
        for (int b = -r; b <= r; ++b)
          for (int a = -r; a <= r; ++a)
            if (a * a + b * b <= r * r) low = std::min(low, skin(i + a, j + b));
        calm(i, j) = std::max(low, std::min(skin(i, j), q.glassAt(i, j)));
      }
    Field lighter = calm;
    if (!outside.empty()) {  // (every face of the outside counts, also one the axis only grazes, or a post's side that faces the next window)
      for (int j = 0; j < ny; ++j)
        for (int i = 0; i < nx; ++i) lighter(i, j) = q.edge(i, j) <= 0 ? q.glassAt(i, j) : -kInf;
      const auto& f = q.s.fr;
      for (const Dot& d : outside) {
        const auto p = f.flat(d.p);
        const int i = int(std::lround((p.x - q.x0) / kGrid)), j = int(std::lround((p.y - q.y0) / kGrid));
        if (i < 0 || j < 0 || i >= nx || j >= ny) continue;
        const double z = f.depth(d.p), away = d.n[0] * f.w[0] + d.n[1] * f.w[1] + d.n[2] * f.w[2];
        if (away > 0.35 || z > q.glassAt(i, j) + 9 || z < q.glassAt(i, j) - 6) continue;
        if (away > -0.35 && std::fabs(q.edge(i, j)) < 0.35) continue;  // (the opening's own edge)
        if (away <= -0.35 && z > calm(i, j) + 0.15) continue;        // (behind the outside: a lining, the rim of an open window)
        if (away > -0.6 && q.edge(i, j) < 1 && i > 1 && j > 1 && i + 2 < nx && j + 2 < ny) {  // a rim that faces the opening
          const double gx = q.edge(i + 2, j) - q.edge(i - 2, j), gy = q.edge(i, j + 2) - q.edge(i, j - 2), l = std::hypot(gx, gy);
          const double u = d.n[0] * f.u[0] + d.n[1] * f.u[1] + d.n[2] * f.u[2], v = d.n[0] * f.v[0] + d.n[1] * f.v[1] + d.n[2] * f.v[2];
          if (l > 0 && (u * gx + v * gy) / l < -0.3) continue;
        }
        if (away > -0.6 && lighter(i, j) < z) {  // (a face seen edge on: only if it looks out into the open, not a lining's)
          bool free = false;
          for (int k = 0; k < 15 && !free; ++k) {
            const double a = 0.2 + 0.4 * (k % 3), t = (k / 3) * 1.2566, c = k / 3 ? 0.5 : 0, c1 = c * std::cos(t), c2 = c * std::sin(t);
            V3 out, from;
            for (int x = 0; x < 3; ++x) out[x] = a * d.n[x] - 0.6 * f.w[x] + c1 * f.u[x] + c2 * f.v[x], from[x] = d.p[x] + 0.01 * d.n[x];
            const double on = out[0] * d.n[0] + out[1] * d.n[1] + out[2] * d.n[2];
            free = on > 0.1 && out[2] > -0.3 && cast.firstHit(from, out).face < 0;
          }
          if (!free) continue;
        }
        if (q.edge(i, j) > 0 || away < -0.35) lighter(i, j) = std::max(lighter(i, j), z);
      }
    }
    Field firm = lighter;
    for (int j = 0; j < ny; ++j)  // (at the opening's edge the wall may run out thinner: often its outside is bevelled there)
      for (int i = 0; i < nx; ++i)
        if (q.edge(i, j) > 0 && q.edge(i, j) < 0.7) lighter(i, j) -= std::max(0.0, least - edgeLeast) * (1 - q.edge(i, j) / 0.7);
    q.keep = ballOver(lighter, least);
    const Field strong = ballOver(firm, post);
    for (int j = 0; j < ny; ++j)
      for (int i = 0; i < nx; ++i)
        if (q.between(i, j) < slim && q.edge(i, j) > 0) q.keep(i, j) = std::max(q.keep(i, j), std::min(strong(i, j), calm(i, j) + post));
    q.face = Field(nx, ny, -kInf);  // the outside right here, slanting or not: never reached
    for (int j = 1; j + 1 < ny; ++j)
      for (int i = 1; i + 1 < nx; ++i) {
        for (int b = -1; b <= 1; ++b)
          for (int a = -1; a <= 1; ++a)
            if (const double z = q.skin(i + a, j + b); std::isfinite(z) && !(q.edge(i, j) < 0.35 && z > calm(i, j) + 0.4)) q.face(i, j) = std::max(q.face(i, j), z);  // (not the rim of the opening itself)
        if (q.edge(i, j) > 0) q.keep(i, j) = std::max(q.keep(i, j), q.face(i, j) + 0.25);
      }
    // the seat's shape: bent one way when that stays near the glass
    std::vector<V3> glassPts;
    double cx = 0, cy = 0;
    for (int j = 0; j < ny; j += 5)
      for (int i = 0; i < nx; i += 5)
        if (q.edge(i, j) < 0) glassPts.push_back({q.x0 + i * kGrid, q.y0 + j * kGrid, q.glassAt(i, j)}), cx += glassPts.back()[0], cy += glassPts.back()[1];
    if (glassPts.size() > 60) q.bent = bentThrough(glassPts, cx / double(glassPts.size()), cy / double(glassPts.size()));
    double off = q.bent.off;
    // the same laid on what the wall needs: it may lie shallower than one that follows the glass
    std::vector<V3> low;
    for (int j = 0; j < ny; j += 3)
      for (int i = 0; i < nx; i += 3)
        if (q.edge(i, j) > 0.05 && q.edge(i, j) < enough && q.apart(i, j) > 0.3) low.push_back({q.x0 + i * kGrid, q.y0 + j * kGrid, q.keep(i, j)});
    const size_t floor = low.size();
    if (floor > 60 && glassPts.size() > 60) {
      for (size_t i = 0; i < glassPts.size(); i += 3) low.push_back({glassPts[i][0], glassPts[i][1], glassPts[i][2] + least + 0.1});
      const Bent laid = bentThrough(low, cx / double(glassPts.size()), cy / double(glassPts.size()), floor, share);
      const auto far = [&](const Bent& b) {
        std::vector<double> d;
        for (const V3& p : glassPts) d.push_back(b.at(p[0], p[1]) - p[2]);
        std::sort(d.begin(), d.end());
        return (d[d.size() * 99 / 100] - d[d.size() / 100]) / 2;
      };
      const auto high = [&](const Bent& b) {  // its middle depth there
        std::vector<double> d;
        double mean = 0;
        for (size_t i = 0; i < floor; ++i) d.push_back(low[i][2] - b.at(low[i][0], low[i][1])), mean += b.at(low[i][0], low[i][1]) / double(floor);
        std::nth_element(d.begin(), d.begin() + std::ptrdiff_t(share * double(floor - 1)), d.end());
        return mean + d[size_t(share * double(floor - 1))];
      };
      if (std::isfinite(laid.off) && far(laid) <= flatLimit && (off > flatLimit || (off > 0.2 && high(laid) < high(q.bent) - 0.05))) q.bent = laid, off = far(laid), q.laid = true;
    }
    q.bent.off = off, q.flat = off <= flatLimit;
    q.base = q.glassAt;
    if (q.flat)
      for (int j = 0; j < ny; ++j)
        for (int i = 0; i < nx; ++i) q.base(i, j) = q.bent.at(q.x0 + i * kGrid, q.y0 + j * kGrid);
    // as shallow as leaves `enough` of it to rest on, along `share` of the way round (where a next window leaves room for it)
    std::vector<double> need;
    const auto& f = q.s.fr;
    for (size_t k = 0; k < q.rim.size(); k += 3) {
      const auto p = f.flat(q.rim[k]);
      const int ci = int((p.x - q.x0) / kGrid), cj = int((p.y - q.y0) / kGrid);
      // outwards: up the slope of the distance
      double gx = 0, gy = 0;
      for (int b = -3; b <= 3; ++b)
        for (int a = -3; a <= 3; ++a) {
          const int i = std::clamp(ci + a, 0, nx - 1), j = std::clamp(cj + b, 0, ny - 1);
          gx += a * q.edge(i, j), gy += b * q.edge(i, j);
        }
      const double l = std::hypot(gx, gy);
      if (!(l > 0)) continue;
      double deep = -kInf;
      bool room = true;
      for (double t = kGrid; t <= enough && room; t += kGrid) {
        const int i = std::clamp(int(std::lround((p.x + gx / l * t - q.x0) / kGrid)), 0, nx - 1), j = std::clamp(int(std::lround((p.y + gy / l * t - q.y0) / kGrid)), 0, ny - 1);
        room = q.apart(i, j) > 0.3;
        deep = std::max(deep, q.keep(i, j) - q.base(i, j));
      }
      if (room) need.push_back(deep);
    }
    std::sort(need.begin(), need.end());
    q.depth = asked > 0 ? asked : need.empty() ? least + 0.1 : std::min(need[size_t(share * double(need.size() - 1))], deepest);
  }
  const auto pairOf = [](const std::string& id) { return !id.empty() && (id.back() == '+' || id.back() == '-') ? id.substr(0, id.size() - 1) : id; };
  for (Seat& a : seats)  // left and right alike: the deeper of the two
    for (Seat& b : seats)
      if (&a != &b && pairOf(a.id) == pairOf(b.id) && a.flat == b.flat) a.depth = b.depth = std::max(a.depth, b.depth);
  lap("shapes");

  // ---------------------------------------------------------------- 3. off and on
  std::vector<Manifold> off, on, air, guard;  // air: the opening and what is in front of the outside, where nothing is put. guard: the wall a window's glass rests on, which the seats of its neighbours leave alone
  off.resize(seats.size()), on.resize(seats.size()), air.resize(seats.size()), guard.resize(seats.size());
  std::vector<nlohmann::json> tells(seats.size());
  tbb::parallel_for(size_t(0), seats.size(), [&](size_t n) {
    Seat& q = seats[n];
    if (q.rim.empty()) {
      tells[n] = {{"id", q.id}, {"made", false}};
      return;
    }
    const int nx = q.edge.nx, ny = q.edge.ny;
    Field front(nx, ny, 0), back = front, from = front, to = front, wall = q.wall;
    spread(wall);
    Field next = q.next;
    for (int j = 1; j + 1 < ny; ++j)  // (a column that grazes the opening's edge leaves the wall and comes back: the wall beside it counts, or a sliver stays)
      for (int i = 1; i + 1 < nx; ++i) {
        if (!(q.edge(i, j) > 0 && q.edge(i, j) < 0.5 && next(i, j) - wall(i, j) < 0.6)) continue;
        next(i, j) = kInf;
        for (int b = -1; b <= 1; ++b)
          for (int a = -1; a <= 1; ++a)
            if (std::isfinite(q.wall(i + a, j + b)) && q.wall(i + a, j + b) < wall(i, j) + 3) wall(i, j) = std::max(wall(i, j), q.wall(i + a, j + b));
      }
    std::vector<uint8_t> cut(size_t(nx) * ny, 0), add = cut, hold = cut, clear = cut;
    Field face(nx, ny, 0), rest = face, before = face, until = face;
    std::vector<double> deep;
    for (int j = 0; j < ny; ++j)
      for (int i = 0; i < nx; ++i) {
        const double e = q.edge(i, j), w = wall(i, j), t = q.base(i, j) + q.depth;
        const double past = 1.7 * std::max({0.0, e - width, -q.apart(i, j) / 2});  // (its outer side leans, so it prints)
        const double face0 = q.face(i, j);
        front(i, j) = std::max({t + past, q.keep(i, j) + past, face0 + 0.25});
        back(i, j) = std::max(front(i, j) + 0.05, std::min(w + 0.12, std::isfinite(next(i, j)) ? (w + next(i, j)) / 2 : w + 0.12));
        const bool real = std::isfinite(q.wall(i, j)) || e < 0;
        cut[size_t(j) * nx + i] = e > -0.2 && e < width + 1.4 && real && front(i, j) < w + 0.1 && w - front(i, j) < 7;
        to(i, j) = std::min(t - past, w + 3 * (e - 0.06));
        from(i, j) = std::max(w - 0.25, std::min(face0 + 0.1, w - 0.05));
        add[size_t(j) * nx + i] = e > 0 && e < width + 1.4 && std::isfinite(q.wall(i, j)) && to(i, j) > w - 0.1 && to(i, j) < w + 1.2 && w - q.skin(i, j) > 0.3 && to(i, j) > from(i, j) + 0.03 &&
                                  (!std::isfinite(next(i, j)) || next(i, j) > to(i, j) + 0.4);
        face(i, j) = std::min(q.glassAt(i, j), t) - 1.5, rest(i, j) = t;
        hold[size_t(j) * nx + i] = e > -0.15 && e < width && q.apart(i, j) > 0;
        before(i, j) = std::min(q.glassAt(i, j) - 2, std::isfinite(q.skin(i, j)) ? q.skin(i, j) - 0.5 : kInf), until(i, j) = e <= 0 ? t + 1 : std::isfinite(q.skin(i, j)) ? q.skin(i, j) : before(i, j) + 0.1;
        clear[size_t(j) * nx + i] = e < 0.6 && (e <= 0 || std::isfinite(q.skin(i, j)));
        if (e > 0.1 && e < 0.8) deep.push_back(t - q.glassAt(i, j));
        q.taken += cut[size_t(j) * nx + i] && e > 0 && w > front(i, j) + 0.02, q.put += add[size_t(j) * nx + i] && to(i, j) > w + 0.02;
      }
    const auto cells = [&](const std::vector<uint8_t>& p) {  // a cell counts when its four corners do
      std::vector<uint8_t> c(p.size(), 0);
      for (int j = 0; j + 1 < ny; ++j)
        for (int i = 0; i + 1 < nx; ++i) c[size_t(j) * nx + i] = p[size_t(j) * nx + i] && p[size_t(j) * nx + i + 1] && p[size_t(j + 1) * nx + i] && p[size_t(j + 1) * nx + i + 1];
      return c;
    };
    tbb::parallel_invoke([&] { off[n] = slab(q, front, back, cells(cut)); }, [&] { guard[n] = slab(q, face, rest, cells(hold)); }, [&] { air[n] = slab(q, before, until, cells(clear)); }, [&] { on[n] = slab(q, from, to, cells(add)); });
    std::sort(deep.begin(), deep.end());
    const auto at = [&](double f) { return deep.empty() ? 0.0 : deep[size_t(f * double(deep.size() - 1))]; };
    tells[n] = {{"id", q.id}, {"made", q.taken + q.put > 0}, {"bent", q.flat}, {"depth", at(0.5)}, {"taken", double(q.taken) * kGrid * kGrid}, {"put", double(q.put) * kGrid * kGrid}};
  }, tbb::simple_partitioner());
  nlohmann::json tell = tells;
  lap("pieces");
  Manifold body = glass::solidOf(mesh);
  if (body.IsEmpty()) throw StepError("The body has to be closed for a level edge round its windows. Run Rebuild or Make solid first.");
  // (first on, then off: what is put on for one window never ends up in the seat of the next)
  Manifold more = Manifold::BatchBoolean(on, manifold::OpType::Add) - Manifold::BatchBoolean(air, manifold::OpType::Add);
  for (size_t i = 0; i < off.size(); ++i)
    for (size_t k = 0; k < guard.size(); ++k)
      if (k != i && off[i].BoundingBox().DoesOverlap(guard[k].BoundingBox())) off[i] = off[i] - guard[k];
  Manifold less = Manifold::BatchBoolean(off, manifold::OpType::Add);
  if (!tape.empty()) {
    std::vector<Manifold> spots;
    for (const auto& t : tape) spots.push_back(Manifold::Sphere(t.r, manifold::CircularQuality{48}).Translate({t.at[0], t.at[1], t.at[2]}));
    const Manifold kept = Manifold::BatchBoolean(spots, manifold::OpType::Add);
    more = more - kept, less = less - kept;
  }
  more = more.Simplify(0.002), less = less.Simplify(0.002);
  lap("cutters");
  std::vector<manifold::Box> regions;
  for (const Manifold& m : {more, less})
    if (!m.IsEmpty()) regions.push_back(m.BoundingBox());
  StepOut out{mesh, {{"windows", tell}}};
  if (regions.empty()) return out;
  body = (body + more) - less;
  if (body.Status() != Manifold::Error::NoError || body.IsEmpty()) throw StepError("The level edge round the windows could not be made. Try another width, or leave it off.");
  int crumbs = 0;
  out.mesh = finishedAsIs(body, crumbs, regions, &mesh);
  lap("cut");
  master::cleanCut(out.mesh, mesh, 3000);
  dropSlivers(out.mesh);
  lap("finish");
  return out;
}

}  // namespace anvil
