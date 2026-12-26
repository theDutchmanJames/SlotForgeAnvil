// Windows: the edge of a window from one click, and Find windows (Anvil 2.0).
//
// The car is looked at with rays, as a depth picture square to the window, so
// it does not matter how the model is made: a hole, a pane set into a frame, a
// pane ringed by a groove, glass that is a part of its own, a scan of loose
// sheets. In the picture:
//   an opening is a patch lying well behind the skin all round it (what shows
//     through it, seats and the far side included);
//   a pane is a patch of skin ringed by creases, grooves or steps. The patch is
//     filled as a disc rolling inside the ring would, so a gap in the ring
//     narrower than the disc does not let it out. The disc starts at nothing
//     and grows until the patch stays in; every size that gives another edge is
//     handed back, for the panel's "Next edge".
// The first look is along the click (or a set of views round the car, for Find
// windows); the plane of the edge it finds gives the window's own facing, and
// the second look, finer and along that, gives the edge that counts.
#include <algorithm>
#include <cmath>
#include <queue>
#include <unordered_map>
#include <vector>

#include <tbb/blocked_range.h>
#include <tbb/parallel_for.h>

#include "mesh.h"
#include "outline.h"
#include "queries.h"
#include "rays.h"
#include "masteropen.h"
#include "windowfind.h"
#include "windowglass.h"

namespace anvil {
namespace {

double dot(const Vec3& a, const Vec3& b) { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; }
Vec3 cross(const Vec3& a, const Vec3& b) { return {a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]}; }
Vec3 unit(const Vec3& a) {
  const double l = std::sqrt(dot(a, a));
  return l > 0 ? Vec3{a[0] / l, a[1] / l, a[2] / l} : Vec3{0, 0, 0};
}
Vec3 along(const Vec3& a, const Vec3& d, double t) { return {a[0] + d[0] * t, a[1] + d[1] * t, a[2] + d[2] * t}; }

constexpr float kFar = 1e9f;  // a ray that met nothing
constexpr double kDeep = 1.2; // this far behind the skin round it (mm): seen through an opening
const double kCrease = std::tan(24 * 3.141592653589793 / 180);

// A depth picture: rays from the plane through `o`, along d, on a grid g apart.
struct Picture {
  Vec3 o, u, v, d;
  double g = 0.1;
  int nx = 0, ny = 0;
  std::vector<float> z;   // depth along d from the plane through o
  std::vector<float> nd;  // how square the surface is to the ray (0 .. 1)
  size_t at(int i, int j) const { return size_t(j) * nx + i; }
  bool edge(int i, int j) const { return i == 0 || j == 0 || i == nx - 1 || j == ny - 1; }
  Vec3 point(double i, double j, double depth) const {
    const double x = (i - (nx - 1) / 2.0) * g, y = (j - (ny - 1) / 2.0) * g;
    return {o[0] + u[0] * x + v[0] * y + d[0] * depth, o[1] + u[1] * x + v[1] * y + d[1] * depth, o[2] + u[2] * x + v[2] * y + d[2] * depth};
  }
};

// start: where the rays begin, along d from the plane (negative: outside).
Picture look(const Mesh& mesh, const RayCaster& cast, const Vec3& o, const Vec3& dir, double halfW, double halfH, double g, double start) {
  Picture p;
  p.o = o, p.d = unit(dir), p.g = g;
  // u level, v upwards where that can be.
  p.u = unit(cross(std::fabs(p.d[2]) < 0.95 ? Vec3{0, 0, 1} : Vec3{0, 1, 0}, p.d));
  p.v = cross(p.d, p.u);
  p.nx = 2 * (int)std::ceil(halfW / g) + 1, p.ny = 2 * (int)std::ceil(halfH / g) + 1;
  p.z.assign(size_t(p.nx) * p.ny, kFar);
  p.nd.assign(p.z.size(), 0);
  tbb::parallel_for(tbb::blocked_range<int>(0, p.ny), [&](const tbb::blocked_range<int>& r) {
    for (int j = r.begin(); j < r.end(); ++j)
      for (int i = 0; i < p.nx; ++i) {
        const auto h = cast.firstHit(p.point(i, j, start), p.d);
        if (h.face < 0 || !std::isfinite(h.t)) continue;
        p.z[p.at(i, j)] = (float)(start + h.t);
        const FaceFrame f = faceFrame(mesh.pos, mesh.idx, h.face);
        p.nd[p.at(i, j)] = f.hasNormal ? (float)std::fabs(dot(f.normal, p.d)) : 1.f;
      }
  });
  return p;
}

// Distance to the nearest marked pixel (pixels, city-block corrected: 3-4 chamfer).
std::vector<float> distanceTo(const std::vector<uint8_t>& mark, int nx, int ny) {
  std::vector<float> d(mark.size());
  for (size_t k = 0; k < mark.size(); ++k) d[k] = mark[k] ? 0.f : 1e6f;
  const auto pass = [&](int i, int j, const int (*nb)[2], const float* w) {
    float& c = d[size_t(j) * nx + i];
    for (int k = 0; k < 4; ++k) {
      const int a = i + nb[k][0], b = j + nb[k][1];
      if (a >= 0 && b >= 0 && a < nx && b < ny) c = std::min(c, d[size_t(b) * nx + a] + w[k]);
    }
  };
  const int F[4][2] = {{-1, 0}, {0, -1}, {-1, -1}, {1, -1}}, B[4][2] = {{1, 0}, {0, 1}, {1, 1}, {-1, 1}};
  const float W[4] = {0.96f, 0.96f, 1.36f, 1.36f};
  for (int j = 0; j < ny; ++j)
    for (int i = 0; i < nx; ++i) pass(i, j, F, W);
  for (int j = ny - 1; j >= 0; --j)
    for (int i = nx - 1; i >= 0; --i) pass(i, j, B, W);
  return d;
}

struct Patches {
  std::vector<int> label;        // the patch each pixel belongs to
  std::vector<size_t> size;
  std::vector<uint8_t> border;   // reaches the picture's edge
  std::vector<uint8_t> nothing;  // rays that met nothing
};
// Patches of skin: neighbours belong together unless the depth jumps between them.
Patches partsOf(const Picture& p) {
  Patches r;
  r.label.assign(p.z.size(), -1);
  const auto linked = [&](size_t a, size_t b) {
    const bool fa = p.z[a] >= kFar, fb = p.z[b] >= kFar;
    if (fa || fb) return fa && fb;
    // A steep surface runs down quickly without a jump: allowed by its slope.
    const double c = std::max(0.12, (double)std::min(p.nd[a], p.nd[b])), slope = std::sqrt(std::max(0.0, 1 - c * c)) / c;
    return std::fabs(p.z[a] - p.z[b]) <= 0.25 + 1.2 * slope * p.g;
  };
  std::vector<size_t> todo;
  for (size_t s = 0; s < p.z.size(); ++s) {
    if (r.label[s] >= 0) continue;
    const int id = (int)r.size.size();
    size_t n = 0;
    uint8_t border = 0;
    r.label[s] = id;
    todo.assign(1, s);
    while (!todo.empty()) {
      const size_t c = todo.back();
      todo.pop_back();
      ++n;
      const int i = int(c % p.nx), j = int(c / p.nx);
      if (p.edge(i, j)) border = 1;
      const auto go = [&](int a, int b) {
        if (a < 0 || b < 0 || a >= p.nx || b >= p.ny) return;
        const size_t q = p.at(a, b);
        if (r.label[q] < 0 && linked(c, q)) r.label[q] = id, todo.push_back(q);
      };
      go(i + 1, j), go(i - 1, j), go(i, j + 1), go(i, j - 1);
    }
    r.size.push_back(n), r.border.push_back(border), r.nothing.push_back(p.z[s] >= kFar);
  }
  return r;
}

// The openings of a picture: patches well behind what is round them, with the
// patches they touch that are so too. 0: skin; else the opening's number.
std::vector<int> openingsOf(const Picture& p, const Patches& r) {
  const size_t N = r.size.size();
  // Every patch's edges with its neighbours, counted once.
  struct Side { int n = 0, behind = 0; };
  std::vector<std::unordered_map<int, Side>> nb(N);
  for (int j = 0; j < p.ny; ++j)
    for (int i = 0; i < p.nx; ++i)
      for (int k = 0; k < 2; ++k) {
        const int i2 = i + (k == 0), j2 = j + (k == 1);
        if (i2 >= p.nx || j2 >= p.ny) continue;
        const size_t a = p.at(i, j), b = p.at(i2, j2);
        const int A = r.label[a], B = r.label[b];
        if (A == B) continue;
        const double dz = (double)p.z[a] - p.z[b];
        Side &x = nb[A][B], &y = nb[B][A];
        ++x.n, ++y.n;
        if (dz > kDeep) ++x.behind;
        if (-dz > kDeep) ++y.behind;
      }
  // Skin: what reaches the picture's edge, then outwards from it: a patch that
  // is mostly not behind the skin it touches is skin too.
  std::vector<int8_t> kind(N, 0);  // 1 skin, 2 behind
  std::queue<int> q;
  for (size_t c = 0; c < N; ++c)
    if (r.border[c]) kind[c] = 1, q.push((int)c);
  while (!q.empty()) {
    const int c = q.front();
    q.pop();
    for (const auto& [o, s] : nb[c]) {
      if (kind[o]) continue;
      int n = 0, behind = 0;
      for (const auto& [t, w] : nb[o])
        if (kind[t] == 1) n += w.n, behind += w.behind;
      if (!n) continue;
      if (behind * 2 > n) kind[o] = 2;
      else kind[o] = 1, q.push(o);
    }
  }
  std::vector<int> group(N, 0);
  int next = 0;
  for (size_t c = 0; c < N; ++c) {
    if (kind[c] == 1 || group[c]) continue;
    std::vector<int> todo{(int)c};
    group[c] = ++next;
    while (!todo.empty()) {
      const int a = todo.back();
      todo.pop_back();
      for (const auto& [o, s] : nb[a])
        if (kind[o] != 1 && !group[o]) group[o] = next, todo.push_back(o);
    }
  }
  std::vector<int> out(p.z.size());
  for (size_t k = 0; k < out.size(); ++k) out[k] = group[r.label[k]];
  return out;
}

// Creases, grooves, steps and jumps: where the surface bends off its own line,
// looked for close by and a little wider (a soft crease on a scan).
std::vector<uint8_t> creasesOf(const Picture& p, const Patches& r) {
  std::vector<uint8_t> m(p.z.size(), 0);
  tbb::parallel_for(tbb::blocked_range<int>(0, p.ny), [&](const tbb::blocked_range<int>& rr) {
    for (int j = rr.begin(); j < rr.end(); ++j)
      for (int i = 0; i < p.nx; ++i) {
        const size_t c = p.at(i, j);
        if (p.z[c] >= kFar) {
          m[c] = 1;
          continue;
        }
        for (const int s : {1, 3}) {
          if (i < s || j < s || i + s >= p.nx || j + s >= p.ny) continue;
          const double limit = std::max(0.05, s * p.g * kCrease);
          for (int k = 0; k < 2 && !m[c]; ++k) {
            const size_t a = k ? p.at(i, j - s) : p.at(i - s, j), b = k ? p.at(i, j + s) : p.at(i + s, j);
            if (s == 1 && (r.label[a] != r.label[c] || r.label[b] != r.label[c])) m[c] = 1;
            else if (p.z[a] < kFar && p.z[b] < kFar && std::fabs((double)p.z[a] - 2.0 * p.z[c] + p.z[b]) > limit) m[c] = 1;
          }
          if (m[c]) break;
        }
      }
  });
  return m;
}

struct Region {
  std::vector<uint8_t> in;
  bool opening = false;
  bool contained = false;
  double area = 0;  // mm2
};

void measure(const Picture& p, Region& r) {
  size_t n = 0;
  r.contained = true;
  for (int j = 0; j < p.ny; ++j)
    for (int i = 0; i < p.nx; ++i)
      if (r.in[p.at(i, j)]) {
        ++n;
        if (p.edge(i, j)) r.contained = false;
      }
  r.area = n * p.g * p.g;
}

// What is shut in by the region belongs to it (a wiper, a mirror's foot).
void fillHoles(const Picture& p, std::vector<uint8_t>& in) {
  std::vector<uint8_t> out(in.size(), 0);
  std::vector<size_t> todo;
  const auto add = [&](size_t k) { if (!in[k] && !out[k]) out[k] = 1, todo.push_back(k); };
  for (int i = 0; i < p.nx; ++i) add(p.at(i, 0)), add(p.at(i, p.ny - 1));
  for (int j = 0; j < p.ny; ++j) add(p.at(0, j)), add(p.at(p.nx - 1, j));
  while (!todo.empty()) {
    const size_t c = todo.back();
    todo.pop_back();
    const int i = int(c % p.nx), j = int(c / p.nx);
    if (i) add(c - 1);
    if (i + 1 < p.nx) add(c + 1);
    if (j) add(c - p.nx);
    if (j + 1 < p.ny) add(c + p.nx);
  }
  for (size_t k = 0; k < in.size(); ++k) in[k] = !out[k];
}

// An opening, with the sides of its rim that slope in (seen steeply) taken in.
Region openingRegion(const Picture& p, const std::vector<int>& open, int id) {
  Region r;
  r.opening = true;
  r.in.assign(open.size(), 0);
  std::vector<size_t> ring;
  for (size_t k = 0; k < open.size(); ++k)
    if (open[k] == id) r.in[k] = 1, ring.push_back(k);
  for (int round = 0; round < (int)std::lround(2.0 / p.g) && !ring.empty(); ++round) {
    std::vector<size_t> next;
    for (const size_t c : ring) {
      const int i = int(c % p.nx), j = int(c / p.nx);
      const auto go = [&](int a, int b) {
        if (a < 1 || b < 1 || a >= p.nx - 1 || b >= p.ny - 1) return;
        const size_t q = p.at(a, b);
        if (!r.in[q] && p.z[q] < kFar && p.nd[q] < 0.5) r.in[q] = 1, next.push_back(q);
      };
      go(i + 1, j), go(i - 1, j), go(i, j + 1), go(i, j - 1);
    }
    ring.swap(next);
  }
  fillHoles(p, r.in);
  measure(p, r);
  return r;
}

// A pane round the pixel `seed`, filled by a disc `rad` pixels wide that stops at the creases.
Region paneRegion(const Picture& p, const std::vector<float>& room, size_t seed, double rad) {
  Region r;
  r.in.assign(room.size(), 0);
  // The seed may sit on a crease itself: the roomiest spot close by.
  size_t s = seed;
  const int si = int(seed % p.nx), sj = int(seed / p.nx), w = (int)std::ceil(rad + 0.5 / p.g);
  if (room[s] <= rad)
    for (int j = std::max(0, sj - w); j <= std::min(p.ny - 1, sj + w); ++j)
      for (int i = std::max(0, si - w); i <= std::min(p.nx - 1, si + w); ++i)
        if (room[p.at(i, j)] > room[s]) s = p.at(i, j);
  if (room[s] <= rad) return r;
  std::vector<uint8_t> core(room.size(), 0);
  std::vector<size_t> todo{s};
  core[s] = 1;
  while (!todo.empty()) {
    const size_t c = todo.back();
    todo.pop_back();
    const int i = int(c % p.nx), j = int(c / p.nx);
    const auto go = [&](int a, int b) {
      if (a < 0 || b < 0 || a >= p.nx || b >= p.ny) return;
      const size_t q = p.at(a, b);
      if (!core[q] && room[q] > rad) core[q] = 1, todo.push_back(q);
    };
    go(i + 1, j), go(i - 1, j), go(i, j + 1), go(i, j - 1);
  }
  // Back out to the creases, onto the crease's own pixel.
  const auto back = distanceTo(core, p.nx, p.ny);
  for (size_t k = 0; k < back.size(); ++k) r.in[k] = back[k] <= rad + 0.7;
  fillHoles(p, r.in);
  measure(p, r);
  return r;
}

// The region's outer edge as a loop of grid points (between pixels), counter-clockwise in u, v.
std::vector<std::array<double, 2>> outlineOf(const Picture& p, const std::vector<uint8_t>& in) {
  const auto I = [&](int i, int j) { return i >= 0 && j >= 0 && i < p.nx && j < p.ny && in[p.at(i, j)]; };
  std::vector<std::array<double, 2>> best;
  double bestArea = 0;
  std::vector<uint8_t> seen(in.size(), 0);
  for (int j = 0; j < p.ny; ++j)
    for (int i = 0; i < p.nx; ++i) {
      if (!I(i, j) || I(i, j - 1) || seen[p.at(i, j)]) continue;
      // Along the lower edge of (i, j), the region on the left.
      int x = i, y = j, dx = 1, dy = 0;
      std::vector<std::array<double, 2>> loop;
      double area = 0;
      const int x0 = x, y0 = y;
      size_t guard = in.size() * 4;
      do {
        if (dx == 1 && I(x, y)) seen[p.at(x, y)] = 1;
        loop.push_back({x + dx * 0.5 - 0.5, y + dy * 0.5 - 0.5});
        area += x * double(y + dy) - (x + dx) * double(y);
        x += dx, y += dy;
        // The pixels ahead, left and right of the corner reached.
        const int lx = x + (dx - dy - 1) / 2, ly = y + (dy + dx - 1) / 2, rx = x + (dx + dy - 1) / 2, ry = y + (dy - dx - 1) / 2;
        if (!I(lx, ly)) { const int t = dx; dx = -dy, dy = t; }        // turn left
        else if (I(rx, ry)) { const int t = dx; dx = dy, dy = -t; }    // turn right
      } while ((x != x0 || y != y0 || dx != 1 || dy != 0) && --guard);
      if (area > bestArea) bestArea = area, best = std::move(loop);
    }
  return best;
}

using Edge = WindowEdge;

// The edge on the body: each point at the depth of the skin just outside it.
bool edgeOf(const Picture& p, const Region& r, Edge& e) {
  const auto ring = outlineOf(p, r.in);
  if (ring.size() < 12) return false;
  const size_t n = ring.size();
  std::vector<double> z(n, NAN);
  const auto within = [&](double x, double y) { const int i = (int)std::lround(x), j = (int)std::lround(y); return i >= 0 && j >= 0 && i < p.nx && j < p.ny ? (long long)p.at(i, j) : -1LL; };
  std::vector<double> steps;
  for (size_t k = 0; k < n; ++k) {
    const auto &a = ring[(k + n - 6) % n], &b = ring[(k + 6) % n];
    double tx = b[0] - a[0], ty = b[1] - a[1];
    const double l = std::hypot(tx, ty);
    if (!(l > 0)) continue;
    tx /= l, ty /= l;  // the region is on the left: outside is (ty, -tx)
    std::vector<double> out;
    for (double s = 1; s <= 5; s += 1) {
      const long long q = within(ring[k][0] + ty * s, ring[k][1] - tx * s);
      if (q >= 0 && !r.in[q] && p.z[q] < kFar) out.push_back(p.z[q]);
    }
    if (out.empty()) continue;
    std::nth_element(out.begin(), out.begin() + out.size() / 2, out.end());
    z[k] = out[out.size() / 2];
    // (The patch stops at the crease's foot: the skin round it is looked for past the crease.)
    const double far = 0.5 / p.g, past = 1.1 / p.g;
    const long long o = within(ring[k][0] + ty * past, ring[k][1] - tx * past), i = within(ring[k][0] - ty * far, ring[k][1] + tx * far);
    if (o >= 0 && i >= 0 && p.z[o] < kFar && p.z[i] < kFar && r.in[i] && !r.in[o]) steps.push_back((double)p.z[i] - p.z[o]);
  }
  // Depths along the edge evened out over a millimetre (a median, then none missing).
  std::vector<double> known;
  for (const double x : z) if (std::isfinite(x)) known.push_back(x);
  if (known.size() < n / 3) return false;
  std::nth_element(known.begin(), known.begin() + known.size() / 2, known.end());
  const int w = std::max(2, (int)std::lround(1.0 / p.g));
  std::vector<double> zs(n);
  for (size_t k = 0; k < n; ++k) {
    std::vector<double> s;
    for (int q = -w; q <= w; ++q) { const double x = z[(k + n * 4 + q) % n]; if (std::isfinite(x)) s.push_back(x); }
    if (s.empty()) zs[k] = known[known.size() / 2];
    else std::nth_element(s.begin(), s.begin() + s.size() / 2, s.end()), zs[k] = s[s.size() / 2];
  }
  e.loop.resize(n);
  Vec3 c{0, 0, 0};
  for (size_t k = 0; k < n; ++k) {
    e.loop[k] = p.point(ring[k][0], ring[k][1], zs[k]);
    for (int q = 0; q < 3; ++q) c[q] += e.loop[k][q] / n;
  }
  // The plane of the edge: the sum of the loop's cross products (Newell), facing out.
  Vec3 nn{0, 0, 0};
  for (size_t k = 0; k < n; ++k) {
    const Vec3 a = along(e.loop[k], c, -1), b = along(e.loop[(k + 1) % n], c, -1), x = cross(a, b);
    for (int q = 0; q < 3; ++q) nn[q] += x[q];
  }
  nn = unit(nn);
  if (dot(nn, p.d) > 0) nn = {-nn[0], -nn[1], -nn[2]};
  e.normal = nn, e.centre = c, e.opening = r.opening, e.area = r.area;
  e.off = 0, e.span = 0;
  for (const Vec3& q : e.loop) {
    const Vec3 a = along(q, c, -1);
    const double h = dot(a, nn);
    e.off = std::max(e.off, std::fabs(h)), e.span = std::max(e.span, std::sqrt(std::max(0.0, dot(a, a) - h * h)));
  }
  // (The middle one: where the bonnet falls away below a windscreen says nothing of the glass.)
  if (!steps.empty()) std::nth_element(steps.begin(), steps.begin() + steps.size() / 2, steps.end()), e.step = steps[steps.size() / 2];
  // The roomiest spot inside, put on the edge's plane along the picture's rays.
  std::vector<uint8_t> not_in(r.in.size());
  for (size_t k = 0; k < not_in.size(); ++k) not_in[k] = !r.in[k];
  const auto room = distanceTo(not_in, p.nx, p.ny);
  const size_t s = std::max_element(room.begin(), room.end()) - room.begin();
  const Vec3 q0 = p.point(double(s % p.nx), double(s / p.nx), 0);
  const double down = dot(p.d, nn);
  e.seed = along(q0, p.d, std::fabs(down) > 0.05 ? dot(along(c, q0, -1), nn) / down : 0);
  return true;
}

// The edges round one spot of a picture, the nearest first: the opening it is in, or the pane's.
std::vector<Region> regionsAt(const Picture& p, size_t seed, double maxArea, bool all = true) {
  std::vector<Region> list;
  const Patches parts = partsOf(p);
  const auto open = openingsOf(p, parts);
  if (open[seed]) {
    Region r = openingRegion(p, open, open[seed]);
    if (r.contained && r.area >= 4) list.push_back(std::move(r));
    // A pane set deep into its frame is an opening here, and has no other edge.
    return list;
  }
  const auto room = distanceTo(creasesOf(p, parts), p.nx, p.ny);
  for (const double mm : {0.0, 0.12, 0.25, 0.4, 0.6, 0.9, 1.3}) {
    Region r = paneRegion(p, room, seed, mm / p.g);
    if (r.in.empty() || !r.contained || r.area < 4 || r.area > maxArea) continue;
    if (!list.empty() && r.area > list.back().area * 0.93) continue;
    list.push_back(std::move(r));
    if (!all) break;
  }
  return list;
}

struct Car {
  Vec3 lo{INFINITY, INFINITY, INFINITY}, hi{-INFINITY, -INFINITY, -INFINITY};
  double diag = 0;
  double side = 0;  // the car's side view, a box (mm2)
  double top = 0;   // the same from above
};
Car carOf(const Mesh& m) {
  Car c;
  for (size_t i = 0; i < m.pos.size(); ++i) c.lo[i % 3] = std::min(c.lo[i % 3], (double)m.pos[i]), c.hi[i % 3] = std::max(c.hi[i % 3], (double)m.pos[i]);
  const Vec3 s = along(c.hi, c.lo, -1);
  c.diag = std::sqrt(dot(s, s)), c.side = s[0] * s[2], c.top = s[0] * s[1];
  return c;
}

// The second look: square to the edge found, finer, from just outside its plane.
// Gives the edges there, the nearest first (only that one unless `all`). most: the largest it may be (mm2).
std::vector<Edge> refine(const Mesh& mesh, const RayCaster& cast, double most, Edge e, bool all, int pixels = 480) {
  std::vector<Edge> out;
  for (int round = 0; round < 2; ++round) {
    const double half = e.span * 1.15 + 3, g = std::clamp(2.5 * half / pixels, 0.06, 0.4);
    // From outside whatever bulges between the edges, not from beyond a wing or a mirror.
    const double start = -(e.off + 0.25 * e.span + 1.5);
    const Vec3 inwards{-e.normal[0], -e.normal[1], -e.normal[2]};
    // (the roomiest spot of a long pane may lie near its one end: the other end is in the picture too)
    double reach = half * 1.25;
    for (const Vec3& q : e.loop) { const Vec3 d = along(q, e.seed, -1); reach = std::max(reach, std::sqrt(dot(d, d)) + 3); }
    const Picture p = look(mesh, cast, e.seed, inwards, reach, reach, g, start);
    const size_t seed = p.at((p.nx - 1) / 2, (p.ny - 1) / 2);
    const auto regions = regionsAt(p, seed, most, all);
    std::vector<Edge> found;
    for (const Region& r : regions) {
      Edge x;
      if (!edgeOf(p, r, x)) continue;
      found.push_back(std::move(x));
      if (!all) break;
    }
    if (found.empty()) return out;
    const double turned = dot(found[0].normal, e.normal);
    out = std::move(found);
    if (turned > 0.995) break;
    e = out[0];
  }
  return out;
}

bool insideOf(const Edge& e, const Vec3& q) {
  // Seen along the edge's facing, near its plane.
  if (std::fabs(dot(along(q, e.centre, -1), e.normal)) > e.off + 0.15 * e.span + 1.5) return false;
  const Vec3 u = unit(cross(std::fabs(e.normal[2]) < 0.9 ? Vec3{0, 0, 1} : Vec3{1, 0, 0}, e.normal)), v = cross(e.normal, u);
  const double x = dot(q, u), y = dot(q, v);
  bool in = false;
  for (size_t i = 0, j = e.loop.size() - 1; i < e.loop.size(); j = i++) {
    const double xi = dot(e.loop[i], u), yi = dot(e.loop[i], v), xj = dot(e.loop[j], u), yj = dot(e.loop[j], v);
    if ((yi > y) != (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) in = !in;
  }
  return in;
}

}  // namespace

nlohmann::json tellEdge(const WindowEdge& e, int centred, const CleanOutline* clean) {
  nlohmann::json loop = nlohmann::json::array();
  const auto r4 = [](double x) { return std::round(x * 1e4) / 1e4; };
  for (const Vec3& q : e.loop) loop.push_back({r4(q[0]), r4(q[1]), r4(q[2])});
  // (a windscreen or a rear window sits across the car's middle and faces along it)
  const bool across = centred >= 0 ? centred > 0 : std::fabs(e.normal[1]) < 0.2 && std::fabs(e.centre[1]) < std::max(1.5, 0.1 * e.span);
  return {{"clean", tellOutline(clean ? *clean : cleanOutline(e.loop, e.normal, across))}, {"kind", e.opening ? "opening" : "pane"}, {"loop", loop}, {"normal", {r4(e.normal[0]), r4(e.normal[1]), r4(e.normal[2])}},
          {"centre", {r4(e.centre[0]), r4(e.centre[1]), r4(e.centre[2])}}, {"area", e.area}, {"step", e.step}, {"off", e.off}, {"size", e.span * 2}};
}

std::vector<WindowEdge> edgesAt(const Mesh& mesh, const RayCaster& cast, const Vec3& at, const Vec3& dir, double back, int pixels) {
  const Car car = carOf(mesh);
  std::vector<Edge> edges;
  // Close by first (finer), then wider. The last look is for long glass that lies all but flat: a rear window
  // running down a long tail takes up more of the car than anything at its side can.
  for (const double part : {0.16, 0.36, 0.7}) {
    const double most = part < 0.5 ? car.side * 0.3 : std::max(car.side * 0.3, car.top * 0.4);
    const double half = car.diag * part, g = std::clamp(2 * half / pixels, 0.08, 0.6);
    const Picture p = look(mesh, cast, at, dir, half, half, g, -std::min(back, car.diag));
    for (const Region& r : regionsAt(p, p.at((p.nx - 1) / 2, (p.ny - 1) / 2), most)) {
      Edge e;
      if (!edgeOf(p, r, e)) continue;
      edges = refine(mesh, cast, most, e, true, pixels == 500 ? 480 : pixels);
      if (!edges.empty()) return edges;
    }
  }
  return edges;
}

// Windows, Click a window. from, dir: the click's ray. Gives the edges found
// round it (edges[0] the nearest), or none with the spot clicked.
QueryOut windowAt(const Mesh& mesh, const nlohmann::json& params) {
  QueryOut q;
  const auto v3 = [](const nlohmann::json& j) { return Vec3{j[0].get<double>(), j[1].get<double>(), j[2].get<double>()}; };
  const Vec3 from = v3(params["from"]), dir = unit(v3(params["dir"]));
  const RayCaster cast(mesh.pos, mesh.idx);
  const Car car = carOf(mesh);
  // The plane of the first look goes through what the click met (or the car's middle, through an opening).
  const auto hit = cast.firstHit(from, dir);
  const Vec3 mid{(car.lo[0] + car.hi[0]) / 2, (car.lo[1] + car.hi[1]) / 2, (car.lo[2] + car.hi[2]) / 2};
  const double t = hit.face >= 0 ? hit.t : dot(along(mid, from, -1), dir);
  const Vec3 at = along(from, dir, t);
  nlohmann::json edges = nlohmann::json::array();
  const std::vector<Edge> met = edgesAt(mesh, cast, at, dir, t);
  // The window as the finder of the whole car has it comes first; what else has an edge there follows.
  const nlohmann::json own = windowUnder(mesh, cast, from, dir, hit.face >= 0 ? hit.t : INFINITY, met, params);
  if (own.is_object()) edges.push_back(own);
  for (const Edge& e : met) {
    if (own.is_object()) {
      const double area = own["area"].get<double>();
      const Vec3 off = along(e.centre, v3(own["centre"]), -1);
      if (std::min(area, e.area) > 0.8 * std::max(area, e.area) && std::sqrt(dot(off, off)) < 0.15 * e.span) continue;
    }
    edges.push_back(tellEdge(e));
    edges.back().update(placeOf(mesh, cast, e));
  }
  const double scale = glassScale(mesh);
  tbb::parallel_for(size_t(0), edges.size(), [&](size_t i) { edges[i]["glass"] = glassOfEdge(mesh, scale, edges[i]); });
  q.value = {{"edges", edges}, {"at", {at[0], at[1], at[2]}}, {"met", hit.face >= 0}};
  return q;
}

QueryOut cleanEdge(const Mesh&, const nlohmann::json& params) {
  QueryOut q;
  std::vector<Vec3> loop;
  for (const auto& p : params["loop"]) loop.push_back({p[0].get<double>(), p[1].get<double>(), p[2].get<double>()});
  const auto& n = params["normal"];
  q.value = tellOutline(cleanOutline(loop, {n[0].get<double>(), n[1].get<double>(), n[2].get<double>()}, params.value("centred", false)));
  return q;
}

// The whole car (masteropen.cpp picks the windows): looked at from round it, every opening and
// every ringed pane taken as if it was clicked.
std::vector<WindowEdge> findEdges(const Mesh& mesh, const RayCaster& cast, double least, EdgeKind kind) {
  const Car car = carOf(mesh);
  const double height = car.hi[2] - car.lo[2];
  const Vec3 mid{(car.lo[0] + car.hi[0]) / 2, (car.lo[1] + car.hi[1]) / 2, (car.lo[2] + car.hi[2]) / 2};
  const double up20 = 0.36, up45 = 1.0;
  std::vector<Vec3> dirs{{0, 1, 0}, {0, -1, 0}, {0, 1, -0.45}, {0, -1, -0.45}, {1, 0, -up45}, {-1, 0, -up45}, {1, 0, -up20}, {-1, 0, -up20}, {0, 0, -1}};
  // (Seen at a slant the walls of a deep hole run on into the skin: holes that lie flat are looked at from above, too.)
  if (kind == EdgeKind::openings) for (const Vec3& d : {Vec3{0.45, 0, -1}, Vec3{-0.45, 0, -1}, Vec3{-0.18, 0, -1}}) dirs.push_back(d);
  // Every candidate, from every side, roughly.
  struct Rough { Edge e; double square; };
  std::vector<std::vector<Rough>> byView(dirs.size());
  tbb::parallel_for(size_t(0), dirs.size(), [&](size_t w) {
    const double half = car.diag / 2 * 1.03, g = std::max(0.15, 2 * half / 480);
    const Picture p = look(mesh, cast, mid, dirs[w], half, half, g, -half * 1.1);
    const Patches parts = partsOf(p);
    const auto open = openingsOf(p, parts);
    const auto room = kind == EdgeKind::openings ? std::vector<float>() : distanceTo(creasesOf(p, parts), p.nx, p.ny);
    const auto keep = [&](const Region& r) {
      if (r.in.empty() || !r.contained || r.area < least * least * 0.5 || r.area > car.side * 0.3) return false;
      Edge e;
      if (!edgeOf(p, r, e)) return false;
      if (e.centre[2] < car.lo[2] + height * 0.3) return true;  // arches, sills, under the nose
      const double sq = -dot(p.d, e.normal);
      if (sq > 0.3) byView[w].push_back({std::move(e), sq});
      return true;
    };
    if (kind != EdgeKind::panes) {
      std::vector<uint8_t> skin(open.size());
      for (size_t k = 0; k < open.size(); ++k) skin[k] = !open[k];
      const auto in = distanceTo(skin, p.nx, p.ny);
      std::unordered_map<int, float> best;
      for (size_t k = 0; k < open.size(); ++k)
        if (open[k]) best[open[k]] = std::max(best[open[k]], in[k]);
      for (const auto& [id, r] : best)
        if (r * g * 2 >= least * 0.4) keep(openingRegion(p, open, id));
    }
    // Panes: the roomiest spot of each patch a disc keeps apart.
    std::vector<uint8_t> seen(room.size(), 0);
    const double rad = std::max(1.5, 0.6 / g);
    for (size_t s = 0; s < room.size(); ++s) {
      if (seen[s] || room[s] <= rad || open[s] || p.z[s] >= kFar) continue;
      std::vector<size_t> todo{s};
      seen[s] = 1;
      size_t best = s, n = 0;
      while (!todo.empty()) {
        const size_t c = todo.back();
        todo.pop_back();
        ++n;
        if (room[c] > room[best]) best = c;
        for (const long long d : {1LL, -1LL, (long long)p.nx, -(long long)p.nx}) {
          const long long k = (long long)c + d;
          if (k >= 0 && k < (long long)seen.size() && !seen[k] && room[k] > rad) seen[k] = 1, todo.push_back((size_t)k);
        }
      }
      if (n * g * g > car.side * 0.35 || room[best] * g * 2 < least * 0.4 || p.nd[best] < 0.6) continue;
      for (const double mm : {0.0, 0.3, 0.6})
        if (keep(paneRegion(p, room, best, mm / g))) break;
    }
  });
  // The same one seen from several sides: the squarest look counts.
  std::vector<Rough> rough;
  for (auto& v : byView)
    for (Rough& r : v) rough.push_back(std::move(r));
  std::stable_sort(rough.begin(), rough.end(), [](const Rough& a, const Rough& b) { return a.square > b.square; });
  const auto same = [](const Edge& a, const Edge& b) {
    return dot(a.normal, b.normal) > 0.5 && (insideOf(a, b.centre) || insideOf(b, a.centre)) && std::min(a.area, b.area) > 0.5 * std::max(a.area, b.area);
  };
  std::vector<Edge> tries;
  for (Rough& r : rough)
    if (std::none_of(tries.begin(), tries.end(), [&](const Edge& e) { return e.opening == r.e.opening && same(e, r.e); })) tries.push_back(std::move(r.e));
  // The second look at each, on every core.
  std::vector<std::vector<Edge>> fine(tries.size());
  tbb::parallel_for(size_t(0), tries.size(), [&](size_t k) { fine[k] = refine(mesh, cast, car.side * 0.3, tries[k], false, kind == EdgeKind::panes ? 200 : 280); });
  std::vector<Edge> found;
  for (size_t k = 0; k < tries.size(); ++k) {
    if (fine[k].empty()) continue;
    Edge& f = fine[k][0];
    if (f.span * 2 < least || f.area < least * least * 0.4 || f.normal[2] < -0.3) continue;
    double low = INFINITY;
    for (const Vec3& a : f.loop) low = std::min(low, a[2]);
    if (low < car.lo[2] + height * 0.2) continue;
    // The same one again: an opening counts before a pane, else the first.
    const auto o = std::find_if(found.begin(), found.end(), [&](const Edge& e) { return same(e, f); });
    if (o == found.end()) found.push_back(std::move(f));
    else if (f.opening && !o->opening) *o = std::move(f);
  }
  return found;
}

}  // namespace anvil
