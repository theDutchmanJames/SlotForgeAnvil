// Window glass (Anvil 2.0): see glass.h.
#include "glass.h"

#include <algorithm>
#include <limits>

#include <tbb/parallel_for.h>
#undef near
#undef far

namespace anvil::glass {

using manifold::CrossSection;
using manifold::Manifold;
using manifold::Polygons;
using manifold::SimplePolygon;
using manifold::vec2;
using manifold::vec3;

namespace {
constexpr double kInf = std::numeric_limits<double>::infinity();
double dot(const V3& a, const V3& b) { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; }
V3 cross(const V3& a, const V3& b) { return {a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]}; }
V3 unit(const V3& a) {
  const double l = std::sqrt(dot(a, a));
  return l > 0 ? V3{a[0] / l, a[1] / l, a[2] / l} : V3{0, 0, 0};
}

// Solves M x = b in place (n x n, row major); false when M is singular.
bool solve(std::vector<double>& M, std::vector<double>& b, int n) {
  for (int c = 0; c < n; ++c) {
    int p = c;
    for (int r = c + 1; r < n; ++r)
      if (std::fabs(M[r * n + c]) > std::fabs(M[p * n + c])) p = r;
    if (std::fabs(M[p * n + c]) < 1e-14) return false;
    if (p != c) {
      for (int j = 0; j < n; ++j) std::swap(M[c * n + j], M[p * n + j]);
      std::swap(b[c], b[p]);
    }
    for (int r = 0; r < n; ++r) {
      if (r == c) continue;
      const double k = M[r * n + c] / M[c * n + c];
      if (k == 0) continue;
      for (int j = c; j < n; ++j) M[r * n + j] -= k * M[c * n + j];
      b[r] -= k * b[c];
    }
  }
  for (int i = 0; i < n; ++i) b[i] /= M[i * n + i];
  return true;
}

std::array<double, 15> powers(double x, double y) {
  const double x2 = x * x, y2 = y * y;
  return {1, x, y, x2, x * y, y2, x2 * x, x2 * y, x * y2, y2 * y, x2 * x2, x2 * x * y, x2 * y2, x * y2 * y, y2 * y2};
}
double plateOf(double r2) { return r2 > 1e-18 ? 0.5 * r2 * std::log(r2) : 0; }

// The nearest point of the outlines to (x, y); its distance, below 0 inside.
double nearest(const Polygons& polys, double x, double y, double& qx, double& qy) {
  double best = kInf;
  bool in = false;
  for (const SimplePolygon& r : polys)
    for (size_t a = 0, b = r.size() - 1; a < r.size(); b = a++) {
      const vec2 p = r[b], q = r[a];
      if ((q.y > y) != (p.y > y) && x < (p.x - q.x) * (y - q.y) / (p.y - q.y) + q.x) in = !in;
      const double ex = q.x - p.x, ey = q.y - p.y, l2 = ex * ex + ey * ey;
      const double t = l2 > 0 ? std::clamp(((x - p.x) * ex + (y - p.y) * ey) / l2, 0.0, 1.0) : 0;
      const double cx = p.x + t * ex, cy = p.y + t * ey, d = std::hypot(x - cx, y - cy);
      if (d < best) best = d, qx = cx, qy = cy;
    }
  return in ? -best : best;
}

double median(std::vector<double> v) {
  if (v.empty()) return 0;
  std::nth_element(v.begin(), v.begin() + v.size() / 2, v.end());
  return v[v.size() / 2];
}
}  // namespace

double edgeDistance(const Polygons& polys, double x, double y) {
  double qx, qy;
  return nearest(polys, x, y, qx, qy);
}

vec2 Frame::flat(const V3& p) const {
  const V3 q{p[0] - o[0], p[1] - o[1], p[2] - o[2]};
  return {dot(q, u), dot(q, v)};
}
double Frame::depth(const V3& p) const { return dot({p[0] - o[0], p[1] - o[1], p[2] - o[2]}, w); }
V3 Frame::at(double x, double y, double s) const {
  return {o[0] + x * u[0] + y * v[0] + s * w[0], o[1] + x * u[1] + y * v[1] + s * w[1], o[2] + x * u[2] + y * v[2] + s * w[2]};
}

Frame frameOf(const std::vector<V3>& pts, const V3& normal) {
  Frame f;
  f.o = {0, 0, 0};
  for (const V3& p : pts)
    for (int k = 0; k < 3; ++k) f.o[k] += p[k] / pts.size();
  f.w = unit({-normal[0], -normal[1], -normal[2]});
  const V3 axis = std::fabs(f.w[0]) < 0.9 ? V3{1, 0, 0} : V3{0, 1, 0};
  f.u = unit(cross(axis, f.w));
  f.v = cross(f.w, f.u);  // u x v = w: a right-handed frame, so extrusions face outwards
  return f;
}

Polygons ccw(SimplePolygon ring) {
  double a = 0;
  for (size_t i = 0; i < ring.size(); ++i) a += ring[i].x * ring[(i + 1) % ring.size()].y - ring[(i + 1) % ring.size()].x * ring[i].y;
  if (a < 0) std::reverse(ring.begin(), ring.end());
  return {ring};
}

CrossSection withRelief(const CrossSection& cs, double r) {
  if (!(r > 0)) return cs;
  CrossSection out = cs;
  for (const SimplePolygon& ring : cs.ToPolygons()) {
    const size_t n = ring.size();
    double area = 0;
    for (size_t i = 0; i < n; ++i) area += ring[i].x * ring[(i + 1) % n].y - ring[(i + 1) % n].x * ring[i].y;
    for (size_t i = 0; i < n; ++i) {
      const vec2 b = ring[i], e1 = b - ring[(i + n - 1) % n], e2 = ring[(i + 1) % n] - b;
      const double l1 = std::hypot(e1.x, e1.y), l2 = std::hypot(e2.x, e2.y);
      if (!(l1 > 0 && l2 > 0)) continue;
      // A corner turning the way the ring does, sharper than 30 degrees.
      if ((e1.x * e2.y - e1.y * e2.x) * area <= 0 || (e1.x * e2.x + e1.y * e2.y) / (l1 * l2) > 0.8660254) continue;
      const vec2 bis = (e2 / l2) - (e1 / l1);
      const double bl = std::hypot(bis.x, bis.y);
      if (bl > 0) out += CrossSection::Circle(r, {24}).Translate(b - bis / bl * (r * 0.5));
    }
  }
  return out;
}

double Map::at(double x, double y) const {
  const int i = std::clamp(int(std::lround((x - x0) / g)), 0, nx - 1), j = std::clamp(int(std::lround((y - y0) / g)), 0, ny - 1);
  return v[size_t(j) * nx + i];
}
double Map::smooth(double x, double y) const {
  const double fx = std::clamp((x - x0) / g, 0.0, nx - 1.0), fy = std::clamp((y - y0) / g, 0.0, ny - 1.0);
  const int i = std::min(nx - 2, (int)fx), j = std::min(ny - 2, (int)fy);
  const double tx = fx - i, ty = fy - j;
  const auto V = [&](int a, int b) { return (double)v[size_t(b) * nx + a]; };
  return (1 - ty) * ((1 - tx) * V(i, j) + tx * V(i + 1, j)) + ty * ((1 - tx) * V(i, j + 1) + tx * V(i + 1, j + 1));
}

double Surface::raw(double x, double y) const {
  if (source == Measured) return relief.smooth(x, y);
  const double a = (x - cx) / R, b = (y - cy) / R;
  if (source == Pane) {
    const auto p = powers(a, b);
    double s = 0;
    for (int i = 0; i < 15; ++i) s += k[i] * p[i];
    return s;
  }
  double s = pa[0] + pa[1] * a + pa[2] * b;
  for (size_t i = 0; i < px.size(); ++i) s += pw[i] * plateOf((a - px[i]) * (a - px[i]) + (b - py[i]) * (b - py[i]));
  if (bowed) {
    double qx = x, qy = y;
    const double in = std::clamp(-nearest(outline, x, y, qx, qy) / 1.5, 0.0, 1.0);
    if (in > 0) {
      const auto p = powers(a, b);
      double out = 0;
      for (int i = 0; i < 15; ++i) out += bow[i] * p[i];
      s += in * in * (3 - 2 * in) * std::clamp(out, -0.35 * R, 0.35 * R);
    }
  }
  return s;
}

void Surface::follow(const std::vector<V3>& spots) {
  if (source != Rim || spots.size() < 40) return;
  struct Spot { std::array<double, 15> p; double z, in; };
  std::vector<Spot> at;
  std::vector<double> edge;
  bowed = false;
  double most = 0;
  for (const V3& q : spots) {
    const vec2 f = fr.flat(q);
    double qx, qy;
    const double in = -nearest(outline, f.x, f.y, qx = f.x, qy = f.y);
    if (in < 0.6) continue;
    at.push_back({powers((f.x - cx) / R, (f.y - cy) / R), fr.depth(q) - raw(f.x, f.y), in});
    most = std::max(most, in);
  }
  if (at.size() < 40) return;
  // The glass lay a little deeper than the rim: only its bend counts.
  for (const Spot& q : at)
    if (q.in < 0.6 + 0.2 * most) edge.push_back(q.z);
  const double sunk = median(edge);
  std::vector<double> w(at.size(), 1), r(at.size());
  for (int round = 0; round < 12; ++round) {
    std::vector<double> M(225, 0), b(15, 0);
    for (size_t i = 0; i < at.size(); ++i)
      for (int m = 0; m < 15; ++m) {
        b[m] += w[i] * at[i].p[m] * (at[i].z - sunk);
        for (int n = 0; n < 15; ++n) M[m * 15 + n] += w[i] * at[i].p[m] * at[i].p[n];
      }
    for (int m = 0; m < 15; ++m) M[m * 16] += 1e-6 * at.size();
    if (!solve(M, b, 15)) return;
    for (size_t i = 0; i < at.size(); ++i) {
      double v = 0;
      for (int m = 0; m < 15; ++m) v += b[m] * at[i].p[m];
      r[i] = std::fabs(at[i].z - sunk - v);
    }
    const double c = std::max(0.15, 4 * median(r));
    for (size_t i = 0; i < at.size(); ++i) w[i] = r[i] < c ? (1 - (r[i] / c) * (r[i] / c)) * (1 - (r[i] / c) * (r[i] / c)) : 0;
    std::copy(b.begin(), b.end(), bow.begin());
  }
  size_t on = 0;
  for (const double d : r) on += d < 0.15;
  bowed = on > 0.7 * at.size();  // (no smooth glass there: the rim alone tells)
}

// Past half a millimetre outside the outline the surface runs straight on: a
// 4th-degree surface swings away where nothing holds it.
double Surface::depth(double x, double y) const {
  double qx = x, qy = y;
  const double d = nearest(outline, x, y, qx, qy);
  if (d <= 0.5) return raw(x, y);
  const double ex = qx + (x - qx) * 0.5 / d, ey = qy + (y - qy) * 0.5 / d, e = 0.05, z = raw(ex, ey);
  const double gx = (raw(ex + e, ey) - raw(ex - e, ey)) / (2 * e), gy = (raw(ex, ey + e) - raw(ex, ey - e)) / (2 * e);
  return z + gx * (x - ex) + gy * (y - ey);
}

V3 Surface::inward(double x, double y) const {
  const double e = 0.1;
  double gx = (depth(x + e, y) - depth(x - e, y)) / (2 * e), gy = (depth(x, y + e) - depth(x, y - e)) / (2 * e);
  const double lean = std::hypot(gx, gy), most = 0.57735;  // tan 30: no knife edges round a strongly curved window
  if (lean > most) gx *= most / lean, gy *= most / lean;
  return unit({-gx, -gy, 1});
}

Surface fitGlass(const Mesh& mesh, const RayCaster& cast, const Frame& fr, const std::vector<V3>& rim, const Polygons& outline, double reach, bool only) {
  Surface s;
  s.fr = fr, s.outline = outline;
  double lo[2] = {kInf, kInf}, hi[2] = {-kInf, -kInf};
  for (const SimplePolygon& r : outline)
    for (const vec2& q : r) lo[0] = std::min(lo[0], q.x), lo[1] = std::min(lo[1], q.y), hi[0] = std::max(hi[0], q.x), hi[1] = std::max(hi[1], q.y);
  s.cx = (lo[0] + hi[0]) / 2, s.cy = (lo[1] + hi[1]) / 2, s.R = std::max({(hi[0] - lo[0]) / 2, (hi[1] - lo[1]) / 2, 0.1});
  double rimMin = kInf;
  for (const V3& p : rim) rimMin = std::min(rimMin, fr.depth(p));
  constexpr double kAhead = 12;  // how far in front of the glass something may stand (a door mirror)

  const auto facing = [&](int f) {
    const float *a = &mesh.pos[size_t(mesh.idx[size_t(f) * 3]) * 3], *b = &mesh.pos[size_t(mesh.idx[size_t(f) * 3 + 1]) * 3], *c = &mesh.pos[size_t(mesh.idx[size_t(f) * 3 + 2]) * 3];
    return cross({double(b[0]) - a[0], double(b[1]) - a[1], double(b[2]) - a[2]}, {double(c[0]) - a[0], double(c[1]) - a[1], double(c[2]) - a[2]});
  };
  // Every surface a ray along w goes in through, as depths, outermost first.
  const auto entries = [&](double x, double y, double from, double to) {
    std::vector<double> in;
    double at = from;
    for (int n = 0; n < 24; ++n) {
      const RayCaster::Hit h = cast.firstHit(fr.at(x, y, at), fr.w);
      if (h.face < 0 || at + h.t > to) break;
      at += h.t;
      if (dot(facing(h.face), fr.w) < 0) in.push_back(at);
      at += 1e-4;
    }
    return in;
  };

  // The thin plate through the rim: the body just outside it, else the outline's own points.
  {
    const SimplePolygon& ring = outline[0];
    double len = 0;
    for (size_t i = 0; i < ring.size(); ++i) len += std::hypot(ring[(i + 1) % ring.size()].x - ring[i].x, ring[(i + 1) % ring.size()].y - ring[i].y);
    std::vector<double> z;
    int met = 0;
    const int want = 48;
    double done = 0, next = 0;
    for (size_t i = 0; i < ring.size() && (int)z.size() < want; ++i) {
      const vec2 a = ring[i], b = ring[(i + 1) % ring.size()];
      const double l = std::hypot(b.x - a.x, b.y - a.y);
      for (; l > 0 && next <= done + l && (int)z.size() < want; next += len / want) {
        const double t = (next - done) / l, x = a.x + t * (b.x - a.x), y = a.y + t * (b.y - a.y);
        // (the outline's own depth here: its points are the ring's corners, so the nearest one's)
        double own = 0, best = kInf;
        for (const V3& p : rim) {
          const vec2 q = fr.flat(p);
          const double d = std::hypot(q.x - x, q.y - y);
          if (d < best) best = d, own = fr.depth(p);
        }
        const double ox = x + (b.y - a.y) / l * 0.3, oy = y - (b.x - a.x) / l * 0.3;  // outwards of an anticlockwise ring
        double at = kInf;
        for (double e : entries(ox, oy, own - 1, own + 1))
          if (std::fabs(e - own) < std::fabs(at - own)) at = e;
        const bool found = std::isfinite(at);
        met += found;
        s.px.push_back(((found ? ox : x) - s.cx) / s.R), s.py.push_back(((found ? oy : y) - s.cy) / s.R), z.push_back(found ? at : own);
      }
      done += l;
    }
    s.onBody = z.empty() ? 0 : double(met) / z.size();
    const int n = (int)z.size(), N = n + 3;
    std::vector<double> M(size_t(N) * N, 0), b(N, 0);
    for (int i = 0; i < n; ++i) {
      for (int j = 0; j < n; ++j) M[i * N + j] = plateOf((s.px[i] - s.px[j]) * (s.px[i] - s.px[j]) + (s.py[i] - s.py[j]) * (s.py[i] - s.py[j]));
      M[i * N + i] += only ? 0.1 : 1e-3;  // (a rim's little steps are smoothed, not followed; glass to be shown runs on smoothest)
      M[i * N + n] = M[n * N + i] = 1, M[i * N + n + 1] = M[(n + 1) * N + i] = s.px[i], M[i * N + n + 2] = M[(n + 2) * N + i] = s.py[i];
      b[i] = z[i];
    }
    if (solve(M, b, N)) {
      s.pw.assign(b.begin(), b.begin() + n), s.pa = {b[n], b[n + 1], b[n + 2]};
    } else {
      double mean = 0;
      for (double v : z) mean += v / std::max(1, n);
      s.px.clear(), s.py.clear(), s.pa = {mean, 0, 0};
    }
  }

  // Rays over the whole window.
  double area = 0;
  for (const SimplePolygon& r : outline)
    for (size_t i = 0; i < r.size(); ++i) area += (r[i].x * r[(i + 1) % r.size()].y - r[(i + 1) % r.size()].x * r[i].y) / 2;
  // (a car not scaled down yet: wider steps, so it still ends)
  const double g = std::max(std::clamp(std::sqrt(std::fabs(area)) / 25, 0.05, only ? 0.6 : 0.3), std::sqrt((hi[0] - lo[0] + 3) * (hi[1] - lo[1] + 3) / 2e5));
  Map grid;
  grid.g = g, grid.x0 = lo[0] - 1.5, grid.y0 = lo[1] - 1.5;
  grid.nx = (int)std::ceil((hi[0] - lo[0] + 3) / g) + 2, grid.ny = (int)std::ceil((hi[1] - lo[1] + 3) / g) + 2;
  const size_t cells = size_t(grid.nx) * grid.ny;
  std::vector<float> edge(cells);
  std::vector<std::vector<double>> hits(cells);
  std::vector<double> plate(cells);
  tbb::parallel_for(size_t(0), cells, [&](size_t c) {
    const double x = grid.x0 + (c % grid.nx) * g, y = grid.y0 + (c / grid.nx) * g;
    edge[c] = (float)edgeDistance(outline, x, y);
    if (edge[c] > 0) return;
    plate[c] = s.depth(x, y);
    hits[c] = entries(x, y, std::min(rimMin, plate[c]) - kAhead, plate[c] + 6);
  });
  // The glass: at most a millimetre further in than the rim's plate (behind that is a
  // dashboard or a seat), and out in front as far as a domed screen goes. Nothing there:
  // a second look up to 4 mm in, for glass under an overhanging rim (a roof spoiler);
  // that only counts when it fills the window and is smooth, which a dashboard does not.
  struct Sample {
    size_t cell;
    double a, b, z;
  };
  std::vector<Sample> pts;
  size_t inside = 0, none = 0;
  std::vector<double> z(cells, kInf);  // the glass where the rays met it
  const double bulge = std::max(1.5, 0.35 * s.R);
  for (const double further : {1.0, 4.0}) {
  if (s.source != Surface::Rim) break;
  pts.clear(), inside = 0;
  for (size_t c = 0; c < cells; ++c) {
    if (edge[c] > 0) continue;
    ++inside;
    for (double e : hits[c])
      if (e > plate[c] - bulge && e < plate[c] + further) {
        pts.push_back({c, (grid.x0 + (c % grid.nx) * g - s.cx) / s.R, (grid.y0 + (c / grid.nx) * g - s.cy) / s.R, e});
        break;
      }
  }
  const double openNow = inside ? 1 - double(pts.size()) / inside : 1;
  if (further == 1) s.open = openNow;
  none = std::max<size_t>(30, size_t((further == 1 ? 0.7 : 0.9) * inside));
  if (pts.size() >= none) {
    // Where nothing was met the surface is held near the rim's plate, as deep in it as the
    // glass is that lies equally far from the edge (domed glass meets the plate at its rim).
    std::vector<double> sunk;
    for (const Sample& p : pts) sunk.push_back(p.z - plate[p.cell]);
    const double set = median(sunk);
    double middle = 1e-9;
    for (size_t c = 0; c < cells; ++c) middle = std::max(middle, -(double)edge[c]);
    std::array<std::vector<double>, 8> ringed;
    const auto ringOf = [&](size_t c) { return std::clamp(int(-edge[c] / middle * 8), 0, 7); };
    for (const Sample& p : pts) ringed[ringOf(p.cell)].push_back(p.z - plate[p.cell]);
    std::array<double, 8> sets;
    for (int k = 0; k < 8; ++k) sets[k] = ringed[k].size() > 5 ? median(ringed[k]) : set;
    std::vector<Sample> held;
    {
      std::vector<uint8_t> has(cells, 0);
      for (const Sample& p : pts) has[p.cell] = 1;
      for (size_t c = 0; c < cells; ++c)
        if (edge[c] <= 0 && !has[c]) held.push_back({c, (grid.x0 + (c % grid.nx) * g - s.cx) / s.R, (grid.y0 + (c / grid.nx) * g - s.cy) / s.R, plate[c] + sets[ringOf(c)]});
    }
    struct Fit {
      std::array<double, 15> k{};
      std::vector<Sample> pts;
      std::vector<double> r;
      double err = 0, cover = -1;
      bool partly = false;  // sure of itself on the part that is glass
    };
    const auto fit = [&](std::vector<Sample> at) {
      Fit f;
      std::vector<double> w(at.size(), 1.0), r(at.size());
      for (int it = 0; it < 20; ++it) {
        std::vector<double> M(225, 0), b(15, 0);
        const auto add = [&](const Sample& q, double weight) {
          const auto p = powers(q.a, q.b);
          for (int m = 0; m < 15; ++m) {
            b[m] += weight * p[m] * q.z;
            for (int n = 0; n < 15; ++n) M[m * 15 + n] += weight * p[m] * p[n];
          }
        };
        for (size_t i = 0; i < at.size(); ++i)
          if (w[i] > 0) add(at[i], w[i]);
        for (const Sample& q : held) add(q, 0.002);
        for (int m = 0; m < 15; ++m) M[m * 16] += 1e-7 * at.size();
        if (!solve(M, b, 15)) break;
        std::copy(b.begin(), b.end(), f.k.begin());
        for (size_t i = 0; i < at.size(); ++i) {
          const auto p = powers(at[i].a, at[i].b);
          double v = 0;
          for (int m = 0; m < 15; ++m) v += f.k[m] * p[m];
          // (where a ray goes in more than once, the skin nearest the surface is the glass)
          for (double e : hits[at[i].cell])
            if (std::fabs(e - v) < std::fabs(at[i].z - v)) at[i].z = e;
          r[i] = std::fabs(at[i].z - v);
        }
        f.err = median(r);
        const double c = std::max(0.15, 4 * f.err);
        for (size_t i = 0; i < at.size(); ++i) w[i] = r[i] < c ? (1 - (r[i] / c) * (r[i] / c)) * (1 - (r[i] / c) * (r[i] / c)) : 0;
        size_t on = 0;
        for (double d : r) on += d < 0.15;
        f.cover = double(on) / at.size();
      }
      f.pts = std::move(at), f.r = std::move(r);
      return f;
    };
    // From the outermost skin; and when that does not settle (a mirror or a spoiler over a
    // part of the window pulls it off), from the skin nearest the plate, and from the middle
    // of the glass outwards.
    Fit best = fit(pts);
    if (best.cover < 0.95) {
      std::vector<Sample> close = pts, low;
      for (Sample& p : close)
        for (double e : hits[p.cell])
          if (e < plate[p.cell] + further && std::fabs(e - plate[p.cell] - set) < std::fabs(p.z - plate[p.cell] - set)) p.z = e;
      if (Fit f = fit(close); f.cover > best.cover) best = std::move(f);
      for (const Sample& p : close)
        if (std::fabs(p.z - plate[p.cell] - set) < std::max(0.4, 0.04 * s.R)) low.push_back(p);
      if (best.cover < 0.95 && low.size() > 0.5 * close.size()) {
        // (fitted without what stands out, then judged on all of it)
        const Fit part = fit(low);
        for (Sample& p : close) {
          const auto q = powers(p.a, p.b);
          double v = 0;
          for (int m = 0; m < 15; ++m) v += part.k[m] * q[m];
          for (double e : hits[p.cell])
            if (std::fabs(e - v) < std::fabs(p.z - v)) p.z = e;
        }
        if (Fit f = fit(close); f.cover > best.cover) best = std::move(f);
        size_t on = 0;
        for (const Sample& p : close) {
          const auto q = powers(p.a, p.b);
          double v = 0;
          for (int m = 0; m < 15; ++m) v += part.k[m] * q[m];
          on += std::fabs(p.z - v) < 0.15;
        }
        if (part.cover > 0.9 && double(on) / close.size() > best.cover) best.k = part.k, best.err = part.err, best.cover = double(on) / close.size(), best.pts = close, best.partly = true;
      }
    }
    if (best.cover >= 0) s.k = best.k, s.err = best.err, pts = best.pts, s.source = Surface::Pane;
    if (s.source == Surface::Pane) {
      s.cover = best.cover;
      if (further > 1 && s.cover < 0.9) {
        s.source = Surface::Rim, s.cover = 0, s.err = 0;
        break;
      }
      s.open = openNow;
      for (const Sample& p : pts) z[p.cell] = p.z;
      if (s.cover < 0.85 && !best.partly) {
        // No smooth surface: the body itself, what stands off it by more than 0.6 mm left out, smoothed.
        s.relief = grid;
        std::vector<double> v(cells);
        for (size_t c = 0; c < cells; ++c) {
          const double x = grid.x0 + (c % grid.nx) * g, y = grid.y0 + (c / grid.nx) * g, f = s.depth(x, y);
          v[c] = std::isfinite(z[c]) ? std::clamp(z[c], f - 0.6, f + 0.6) : f;
        }
        const int k = std::max(1, int(std::lround((only ? 1.2 : 0.5) / g)));  // (glass to be shown: smoother)
        for (int pass = 0; pass < 6; ++pass) {
          std::vector<double> o(cells);
          const int dx = pass % 2 ? 0 : 1, dy = 1 - dx;
          for (int j = 0; j < grid.ny; ++j)
            for (int i = 0; i < grid.nx; ++i) {
              double sum = 0;
              for (int d = -k; d <= k; ++d) sum += v[size_t(std::clamp(j + d * dy, 0, grid.ny - 1)) * grid.nx + std::clamp(i + d * dx, 0, grid.nx - 1)];
              o[size_t(j) * grid.nx + i] = sum / (2 * k + 1);
            }
          v.swap(o);
        }
        s.relief.v.assign(v.begin(), v.end());
        s.source = Surface::Measured;
      }
    }
  }
  }

  if (only) return s;

  // The wall behind the glass, square to it, up to the first way out of it.
  s.back = grid, s.front = grid, s.foot = grid;
  std::vector<uint8_t> foot(cells, 0);
  std::vector<double> wall(cells, 0), high(cells, 0), thick(cells, 0);
  if (s.source != Surface::Rim)
    tbb::parallel_for(size_t(0), cells, [&](size_t c) {
      if (edge[c] > 0 || hits[c].empty()) return;
      const double x = grid.x0 + (c % grid.nx) * g, y = grid.y0 + (c / grid.nx) * g, f = s.depth(x, y);
      high[c] = f - hits[c].front();
      // Tall, and solid from its top through the glass: the foot of a mirror, not something hanging over.
      if (high[c] > 1.5) {
        const double e = hits[c].front() + 1e-3;
        const RayCaster::Hit h = cast.firstHit(fr.at(x, y, e), fr.w);
        foot[c] = h.face >= 0 && e + h.t > f + 0.05;
        // (no glass under it)
        if (h.face >= 0 && std::none_of(hits[c].begin(), hits[c].end(), [&](double at) { return std::fabs(at - f) < 0.5; })) thick[c] = h.t;
      }
      if (!std::isfinite(z[c])) return;
      if (std::fabs(z[c] - f) > 0.5) return;
      const V3 n = s.inward(x, y);
      const V3 d = unit({n[0] * fr.u[0] + n[1] * fr.v[0] + n[2] * fr.w[0], n[0] * fr.u[1] + n[1] * fr.v[1] + n[2] * fr.w[1], n[0] * fr.u[2] + n[1] * fr.v[2] + n[2] * fr.w[2]});
      const V3 p = fr.at(x, y, z[c] - 0.02);
      double at = 0;
      int in = 0;
      for (int m = 0; m < 12; ++m) {
        const RayCaster::Hit h = cast.firstHit({p[0] + d[0] * at, p[1] + d[1] * at, p[2] + d[2] * at}, d);
        if (h.face < 0) return;
        at += h.t;
        in += dot(facing(h.face), d) < 0 ? 1 : -1;
        if (in <= 0) {
          wall[c] = at - 0.02 + (z[c] - f);
          return;
        }
        at += 1e-4;
      }
    });
  // (under a foot there is no way through, though no glass was met there)
  if (s.source != Surface::Rim && inside) {
    size_t missing = 0;
    for (size_t c = 0; c < cells; ++c) missing += edge[c] <= 0 && !std::isfinite(z[c]) && !foot[c];
    s.open = double(missing) / inside;
  }
  std::vector<double> walls;
  for (size_t c = 0; c < cells; ++c)
    if (wall[c] > 0) walls.push_back(wall[c]);
  s.wall = median(walls);
  s.solid = s.source != Surface::Rim && (walls.size() < 0.3 * pts.size() || s.wall > 5);
  // Where the body's own wall runs off the glass's surface (a corner up on a wing) nothing stands on the glass: it is
  // no thicker there than elsewhere. It goes with the opening, however high.
  std::vector<double> own(cells, 0);
  if (!s.solid)
    for (size_t c = 0; c < cells; ++c)
      if (thick[c] > 0 && thick[c] < s.wall + 0.5 * high[c]) own[c] = high[c] + 1, foot[c] = 0;
  // Through the wall where it is thicker too, but no deeper than 2 mm past the usual wall.
  const double most = std::max({3.0, s.wall + 2, reach});
  const auto spread = [&](const std::vector<double>& v, double r) {
    std::vector<double> o = v;
    const int k = (int)std::ceil(r / g);
    for (int pass = 0; pass < 2; ++pass) {
      std::vector<double> n(cells);
      const int dx = pass ? 0 : 1, dy = 1 - dx;
      for (int j = 0; j < grid.ny; ++j)
        for (int i = 0; i < grid.nx; ++i) {
          double m = 0;
          for (int d = -k; d <= k; ++d) m = std::max(m, o[size_t(std::clamp(j + d * dy, 0, grid.ny - 1)) * grid.nx + std::clamp(i + d * dx, 0, grid.nx - 1)]);
          n[size_t(j) * grid.nx + i] = m;
        }
      o.swap(n);
    }
    return o;
  };
  const std::vector<double> deep = spread(wall, 1);
  std::vector<double> tall(cells, 0);
  for (size_t c = 0; c < cells; ++c) tall[c] = high[c] > 1.5 && !(own[c] > 0) ? 1 : 0;
  tall = spread(tall, 0.5);
  const std::vector<double> off = spread(own, 1);
  // What stands low on the glass and goes with it (a wiper), piece by piece. Not the window's own frame, where the outline
  // runs over it: that lies along the outline. Nor glass that bulges out of the surface: nothing steps up there. Where no
  // smooth glass was found it cannot be told what stands on it.
  if (s.source == Surface::Pane) {
    std::vector<uint8_t> low(cells, 0);
    for (size_t c = 0; c < cells; ++c) low[c] = edge[c] <= 0 && high[c] > 0.12 && !(tall[c] > 0) && !(own[c] > 0);  // (the glass leans towards the frame there)
    const int nx = grid.nx, two = std::max(1, int(std::lround(0.4 / g)));
    std::vector<size_t> piece;
    for (size_t first = 0; first < cells; ++first) {
      if (low[first] != 1) continue;
      piece.assign(1, first), low[first] = 2;
      double rim = 0, inner = 0;
      int i0 = grid.nx, i1 = 0, j0 = grid.ny, j1 = 0, steps = 0, sides = 0;
      for (size_t q = 0; q < piece.size(); ++q) {
        const size_t c = piece[q];
        const int i = int(c % nx), j = int(c / nx);
        i0 = std::min(i0, i), i1 = std::max(i1, i), j0 = std::min(j0, j), j1 = std::max(j1, j);
        if (edge[c] > -0.8) rim += g * g / 0.8;  // (how long it runs along the edge)
        if (edge[c] < -0.8 && high[c] > 0.3) inner += g * g;
        for (int d = 0; d < 4; ++d) {
          const int dx = d < 2 ? 2 * d - 1 : 0, dy = d < 2 ? 0 : 2 * d - 5;
          const auto to = [&](int k) { return i + k * dx >= 0 && i + k * dx < nx && j + k * dy >= 0 && j + k * dy < grid.ny ? size_t(j + k * dy) * nx + (i + k * dx) : cells; };
          const size_t n = to(1), far_ = to(1 + two);
          if (n < cells && low[n] == 1) low[n] = 2, piece.push_back(n);
          if (n < cells && !low[n] && far_ < cells && edge[far_] <= 0 && !hits[far_].empty()) ++sides, steps += high[far_] < std::min(0.12, 0.5 * high[c]);
        }
      }
      const double length = std::hypot(i1 - i0 + 1, j1 - j0 + 1) * g;
      if (inner < 0.5 || (rim > 2.5 && (rim > 0.3 * length || inner < 0.2 * piece.size() * g * g)) || 2 * steps < sides) continue;
      s.standing += inner;
    }
  }
  s.back.v.resize(cells), s.front.v.resize(cells), s.foot.v.assign(foot.begin(), foot.end());
  for (size_t c = 0; c < cells; ++c) {
    s.back.v[c] = (float)(std::clamp(std::max(deep[c], s.wall), 0.3, most) + 0.4);
    s.front.v[c] = (float)(tall[c] > 0 ? 0.4 : std::max(1.6, off[c]));
  }
  return s;
}

manifold::CrossSection oneRing(const manifold::CrossSection& cs, bool* whole) {
  const std::vector<manifold::CrossSection> parts = cs.Decompose();
  if (whole) *whole = true;
  if (parts.size() < 2) return cs;
  size_t best = 0;
  for (size_t i = 1; i < parts.size(); ++i)
    if (parts[i].Area() > parts[best].Area()) best = i;
  // (a speck where two points nearly meet is no crossing)
  if (whole) *whole = parts[best].Area() > 0.98 * cs.Area();
  return parts[best];
}

Manifold between(const Polygons& area, const Surface& s, const Depth& front, const Depth& back) {
  Manifold m = Manifold::Extrude(area, 0.5).RefineToLength(std::max(0.8, s.R / 60));
  m = m.Warp([&](vec3& p) {
    const double x = p.x, y = p.y, f = front(x, y), t = f + (back(x, y) - f) * std::clamp(p.z * 2, 0.0, 1.0);
    const V3 n = s.inward(x, y);
    p = {x + n[0] * t, y + n[1] * t, s.depth(x, y) + n[2] * t};
  });
  manifold::mat3x4 T;
  for (int k = 0; k < 3; ++k) T[0][k] = s.fr.u[k], T[1][k] = s.fr.v[k], T[2][k] = s.fr.w[k], T[3][k] = s.fr.o[k];
  return m.Transform(T);
}

}  // namespace anvil::glass
