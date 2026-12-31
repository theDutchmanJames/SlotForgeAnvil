// Wheel arch extensions (Shape menu): a defined arch, not a hammered one.
//
// Each arch's own edge is followed: the body is looked at from the side with
// rays, and the opening's outline taken from its middle outwards, to a
// hundredth of a millimetre. Along that edge a cross-section is swept:
//   lip:    a flared lip, running smoothly out of the panel;
//   rally:  a bubble with a full face, on a flat flange lying on the panel,
//           with rivets if wanted (the Escort of the seventies);
//   box:    a squared arch with straight sides and a crisp bevel.
// Its foot follows the panel, its face stands an even distance out. It is
// joined to the body as one solid, and the body behind it opened, so the
// tyre has the room; what is left is `thick` everywhere.
#include <algorithm>
#include <array>
#include <cmath>
#include <functional>
#include <string>
#include <vector>

#include <manifold/cross_section.h>
#include <manifold/manifold.h>

#include <tbb/parallel_for.h>
#undef near
#undef far

#include "mesh.h"
#include "rays.h"
#include "steps.h"
#include "stopjob.h"

namespace anvil {

Mesh finishedSolid(const manifold::Manifold& body, int& crumbs, const std::vector<manifold::Box>& regions, const Mesh* before);

namespace {

using manifold::Manifold;
using manifold::MeshGL64;
using V2 = std::array<double, 2>;
using V3 = std::array<double, 3>;
constexpr double kPi = 3.14159265358979323846;

Manifold solidFrom(MeshGL64& gl) {
  gl = gl.Merge();  // (it hands back the joined mesh)
  Manifold m(gl);
  if (m.Status() != Manifold::Error::NoError || m.IsEmpty()) return Manifold();
  if (m.Volume() < 0) {
    for (size_t t = 0; t < gl.triVerts.size(); t += 3) std::swap(gl.triVerts[t + 1], gl.triVerts[t + 2]);
    m = Manifold(gl);
  }
  return m;
}

double median(std::vector<double> v) {
  if (v.empty()) return NAN;
  std::nth_element(v.begin(), v.begin() + v.size() / 2, v.end());
  return v[v.size() / 2];
}

// The body from one side (sy = 1: from +y). How far out its skin is at (x, z): |y|, or -inf.
struct Side {
  const RayCaster& cast;
  double sy, far;
  // How far out the side stands at each spot along the car (a nose curves in): the most in that column, low down.
  std::vector<double> widest;
  double x0 = 0, dx = 1;
  void measure(const Bounds& b) {
    const int n = 240;
    x0 = b.min[0], dx = b.size[0] / n;
    std::vector<double> w(n, -INFINITY);
    parallelFor(0, n, [&](int i) {
      for (int k = 0; k < 90; ++k) w[i] = std::max(w[i], out(x0 + (i + 0.5) * dx, b.min[2] + 0.6 * b.size[2] * (k + 0.5) / 90));
    });
    // (The middle of each spot and its neighbours: a mirror or a handle says nothing of the panel.)
    widest = w;
    for (int i = 0; i < n; ++i) {
      std::vector<double> v;
      for (int g = -4; g <= 4; ++g) if (i + g >= 0 && i + g < n && std::isfinite(w[i + g])) v.push_back(w[i + g]);
      if (v.empty()) continue;
      std::nth_element(v.begin(), v.begin() + v.size() / 2, v.end());
      widest[i] = v[v.size() / 2];
    }
  }
  double level(double x) const { return widest[std::clamp((int)std::floor((x - x0) / dx), 0, (int)widest.size() - 1)]; }
  double out(double x, double z) const {
    const double t = cast.first({x, sy * far, z}, {0, -sy, 0});
    return std::isfinite(t) ? far - t : -INFINITY;
  }
  // The wall's thickness there, from the outside in.
  double wall(double x, double z) const {
    const double o = out(x, z);
    if (!std::isfinite(o)) return NAN;
    const double t = cast.first({x, sy * (o - 1e-3), z}, {0, -sy, 0});
    return std::isfinite(t) ? t : NAN;
  }
};

// An arch's edge as seen from the side: from the front end of its foot, over the top, to the rear end.
struct Outline {
  std::vector<V2> p;          // evenly spaced in angle about c
  std::vector<double> r;
  V2 c{0, 0};
  double from = 0, to = 0;    // the angles of its two ends (0: rearwards, pi: forwards)
  double level = 0;           // how far out the panel stands round it
  double mid = 0, half = 1, least[2] = {0, 0};  // the opening, and how far out the panel stands just before and after it
  // How far out the panel stands at a spot along the car: from beside the opening, evenly across it
  // (what shows through the opening is not the panel).
  double at(const Side& s, double x) const {
    const double u = (x - mid) / half;
    if (std::fabs(u) > 1) return std::min(level, std::max(s.level(x), level - 0.25 * std::fabs(level)));
    return level + (least[u > 0] - level) * u * u;
  }
  double bottom[2] = {0, 0};  // the body's lowest point beside each end (front, rear)
  bool ok = false;
};

constexpr int kAngles = 181;
double angleAt(int k) { return kPi * 1.25 - (kPi * 1.5) * k / (kAngles - 1); }  // from below the front, over the top, to below the rear

Outline outlineOf(const Side& s, const Bounds& b, double x0, double width, double top) {
  Outline o;
  const double H = b.size[2], deep = std::max(0.08 * b.size[1], 1.5);
  // The arch's real top: up from its middle to the first panel standing about as far out as the body does there
  // (above a wing of its own the gap to the body looks like more opening).
  {
    double most = -INFINITY;
    for (int i = -12; i <= 12; ++i)
      for (double z = b.min[2] + 0.1; z < top + 0.1 * H; z += 0.25) most = std::max(most, s.out(x0 + i * width * 0.05, z));
    const double from = b.min[2] + 0.12 * H;
    for (double z = from; z < top; z += 0.05)
      if (s.out(x0, z) > most - deep) {
        // (An axle end in the wheel well is not the arch: low, and open again above it.)
        const double span = top - b.min[2];
        double over = z;
        while (over < top && s.out(x0, over) > most - deep) over += 0.05;
        double again = over;
        while (again < top && s.out(x0, again) < most - deep) again += 0.05;
        if (over < b.min[2] + 0.7 * span && again - over > 0.12 * span) { z = again - 0.05; continue; }
        if (z > from) top = z;
        break;
      }
  }
  // The panel round the arch: the middle of what stands above it and beside it.
  std::vector<double> near;
  for (int i = -10; i <= 10; ++i)
    for (double up : {0.6, 1.2, 2.0}) {
      const double v = s.out(x0 + i * width * 0.05, top + up * std::max(0.6, H * 0.02));
      if (std::isfinite(v)) near.push_back(v);
    }
  o.level = median(near);
  if (!std::isfinite(o.level)) return o;
  o.mid = x0, o.half = 0.55 * width;
  for (int e = 0; e < 2; ++e) {
    std::vector<double> v;
    for (double d = 0; d < 0.2; d += 0.04) v.push_back(s.level(x0 + (e ? 1 : -1) * (0.55 + d) * width));
    const double m = median(v);
    o.least[e] = std::isfinite(m) ? std::clamp(m, o.level - 0.25 * std::fabs(o.level), o.level) : o.level;
  }
  const auto open = [&](double x, double z) { return s.out(x, z) < o.at(s, x) - deep; };
  o.c = {x0, b.min[2] + std::max(0.3 * (top - b.min[2]), 0.5)};
  // Past an axle end in the middle of the wheel well, if there is one.
  const double clear = 0.62 * std::min(0.5 * width, top - o.c[1]);
  if (!open(o.c[0], o.c[1]) && !open(o.c[0], o.c[1] + clear)) return o;
  const double reach = std::max(width, top - b.min[2]) * 1.2;
  std::vector<double> r(kAngles, NAN);
  for (int k = 0; k < kAngles; ++k) {
    const double a = angleAt(k), ca = std::cos(a), sa = std::sin(a), step = 0.12;
    double t = step;
    while (t < reach && open(o.c[0] + ca * t, o.c[1] + sa * t)) t += step;
    if (t < clear && open(o.c[0] + ca * clear, o.c[1] + sa * clear)) {
      t = clear;
      while (t < reach && open(o.c[0] + ca * t, o.c[1] + sa * t)) t += step;
    }
    if (t >= reach) continue;
    double lo = t - step, hi = t;
    for (int i = 0; i < 10; ++i) {
      const double m = (lo + hi) / 2;
      (open(o.c[0] + ca * m, o.c[1] + sa * m) ? lo : hi) = m;
    }
    r[k] = hi;
  }
  // The stretch over the top that has an edge, down to its ends.
  const int mid = kAngles / 2;
  int a = mid, z = mid;
  if (!std::isfinite(r[mid])) return o;
  while (a > 0 && std::isfinite(r[a - 1]) && std::fabs(r[a - 1] - r[a]) < 0.12 * r[mid] + 0.3) --a;
  while (z < kAngles - 1 && std::isfinite(r[z + 1]) && std::fabs(r[z + 1] - r[z]) < 0.12 * r[mid] + 0.3) ++z;
  if (z - a < 40) return o;
  // A real edge ends at once; a solid that only slopes away inwards (a wing filled in) has none to follow.
  int sharp = 0;
  for (int k = a; k <= z; ++k) {
    const double ca = std::cos(angleAt(k)), sa = std::sin(angleAt(k));
    const double on = s.out(o.c[0] + ca * (r[k] + 0.15), o.c[1] + sa * (r[k] + 0.15)), off = s.out(o.c[0] + ca * (r[k] - 0.35), o.c[1] + sa * (r[k] - 0.35));
    if (std::isfinite(on) && !(off > on - 0.5 * deep)) ++sharp;
  }
  if (sharp < 0.8 * (z - a + 1)) return o;
  // A stray notch (a trim line, a scan's grain) evened out, the shape kept: a median, then a short average.
  std::vector<double> m(r.begin() + a, r.begin() + z + 1), w(m.size());
  const int n = (int)m.size();
  for (int k = 0; k < n; ++k) {
    std::vector<double> v;
    const int h = std::min({4, k, n - 1 - k});
    for (int q = -h; q <= h; ++q) v.push_back(m[k + q]);
    w[k] = median(v);
  }
  for (int round = 0; round < 6; ++round) {
    m = w;
    for (int k = 1; k + 1 < n; ++k) w[k] = 0.25 * m[k - 1] + 0.5 * m[k] + 0.25 * m[k + 1];
  }
  o.r = w, o.from = angleAt(a), o.to = angleAt(z);
  for (int k = 0; k < n; ++k) o.p.push_back({o.c[0] + std::cos(angleAt(a + k)) * w[k], o.c[1] + std::sin(angleAt(a + k)) * w[k]});
  o.ok = true;
  return o;
}

// How low the panel reaches beside an end of the edge.
double bottomBeside(const Side& s, const Bounds& b, const Outline& o, double x, double dir, double width) {
  double low = INFINITY;
  for (double d = 0.4; d <= std::max(width, 1.0); d += 0.3)
    for (double z = b.min[2] + 0.02; z < o.c[1] + 0.5 * o.r[o.r.size() / 2]; z += 0.08) {
      const double v = s.out(x + dir * d, z);
      if (v > o.at(s, x + dir * d) - std::max(0.08 * b.size[1], 1.5)) {
        low = std::min(low, z);
        break;
      }
    }
  return std::isfinite(low) ? low : o.c[1];
}

struct Shape {
  std::string style;
  double out, width, thick, flange, flangeThick;
  bool open, rivets;
};

struct Station {
  V2 p, n;       // on the edge, and away from the opening
  double w;      // how wide the arch is there
  double s;      // along the edge
};

// A solid from strips: at each station, pairs of points (outer, inner) across it.
Manifold sweep(const std::vector<std::vector<std::array<V3, 2>>>& rows) {
  const size_t n = rows.size(), k = rows[0].size(), per = 2 * k;
  MeshGL64 gl;
  gl.numProp = 3;
  for (const auto& row : rows) {
    for (size_t j = 0; j < k; ++j) gl.vertProperties.insert(gl.vertProperties.end(), {row[j][0][0], row[j][0][1], row[j][0][2]});
    for (size_t j = k; j-- > 0;) gl.vertProperties.insert(gl.vertProperties.end(), {row[j][1][0], row[j][1][1], row[j][1][2]});
  }
  const auto tri = [&](size_t a, size_t b, size_t c) { gl.triVerts.insert(gl.triVerts.end(), {a, b, c}); };
  for (size_t i = 0; i + 1 < n; ++i)
    for (size_t j = 0; j < per; ++j) {
      const size_t a = i * per + j, b = i * per + (j + 1) % per, c = a + per, d = b + per;
      tri(a, b, d), tri(a, d, c);
    }
  for (size_t j = 0; j + 1 < k; ++j) {
    const size_t a = j, b = j + 1, c = per - 2 - j, d = per - 1 - j, e = (n - 1) * per;
    tri(a, c, b), tri(a, d, c);
    tri(e + a, e + b, e + c), tri(e + a, e + c, e + d);
  }
  return solidFrom(gl);
}

}  // namespace

StepOut applyArchFlare(const Mesh& mesh, const nlohmann::json& params, const Tape&) {
  const auto num = [&](const nlohmann::json& o, const char* k, double d) { return o.contains(k) && o[k].is_number() ? o[k].get<double>() : d; };
  Shape sh;
  sh.style = params.value("style", std::string("rally"));
  sh.width = std::clamp(num(params, "width", 4), 0.5, 40.0);
  sh.thick = std::clamp(num(params, "thick", 1), 0.3, 10.0);
  sh.flange = sh.style == "rally" || sh.style == "rivet" ? std::clamp(num(params, "flange", 1.2), 0.0, sh.width * 0.6) : 0;
  sh.flangeThick = std::clamp(num(params, "flangeThick", 0.35), 0.1, 3.0);
  sh.open = params.value("open", true), sh.rivets = params.value("rivets", false);
  if (!params.contains("arches") || !params["arches"].is_array() || params["arches"].empty()) throw StepError("Choose which arches to extend.");

  Manifold body;
  {
    MeshGL64 gl;
    gl.numProp = 3;
    gl.vertProperties.assign(mesh.pos.begin(), mesh.pos.end());
    gl.triVerts.assign(mesh.idx.begin(), mesh.idx.end());
    gl = gl.Merge();  // (it hands back the joined mesh)
    body = Manifold(gl);
    if (body.Status() != Manifold::Error::NoError || body.IsEmpty() || !(body.Volume() > 0))
      throw StepError("The body is not one closed solid, so an arch cannot be joined to it. Use Repair \xE2\x80\xBA Rebuild or Shell \xE2\x80\xBA Hollow \xE2\x80\xBA Wrap first.");
  }
  const Bounds b = boundsOf(mesh.pos);
  const RayCaster cast(mesh.pos, mesh.idx);
  const double far = std::max(std::fabs(b.min[1]), std::fabs(b.max[1])) + 5;
  Side sides[2] = {{cast, 1, far}, {cast, -1, far}};
  for (Side& s : sides) stopPoint(), s.measure(b);
  nlohmann::json warnings = nlohmann::json::array(), made = nlohmann::json::array();
  std::vector<Manifold> adds, cuts, offs;

  for (const auto& arch : params["arches"]) {
    stopPoint();
    if (!arch.value("on", true)) continue;
    const std::string name = arch.value("name", std::string("arch"));
    const double x0 = arch["x"].get<double>(), width = arch["width"].get<double>(), top = arch["top"].get<double>();
    const double outBoth = std::clamp(num(arch, "out", num(params, "out", 2)), 0.2, 40.0);
    const double slide = std::clamp(num(arch, "slide", 0), -20.0, 20.0), lift = std::clamp(num(arch, "lift", 0), -20.0, 20.0);  // moved from where the model has it
    const double band = std::clamp(num(arch, "band", sh.width), 0.5, 60.0);  // how wide this arch is over the wheel
    const double tyreX = num(arch, "tyreX", x0), tyreZ = num(arch, "tyreZ", 0), tyreR = num(arch, "tyreR", 0);  // the opening made at least this round
    Outline o[2] = {outlineOf(sides[0], b, x0, width, top), outlineOf(sides[1], b, x0, width, top)};
    if (!o[0].ok && !o[1].ok) {
      warnings.push_back("No clear edge was found at the " + name + " arch: it is left as it was. Cut it round the tyre first (Wheel arches).");
      continue;
    }
    // Left and right the same edge where the car is the same (their middle), so the pair matches.
    if (o[0].ok && o[1].ok) {
      const double from = std::min(o[0].from, o[1].from), to = std::max(o[0].to, o[1].to);
      const auto at = [](const Outline& q, double a) {
        const double f = std::clamp((q.from - a) / (q.from - q.to) * (q.r.size() - 1), 0.0, double(q.r.size() - 1));
        const size_t i = std::min((size_t)f, q.r.size() - 2);
        return q.r[i] + (q.r[i + 1] - q.r[i]) * (f - i);
      };
      std::vector<double> r;
      double most = 0;
      for (int k = 0; k <= 160; ++k) {
        const double a = from + (to - from) * k / 160, p = at(o[0], a), q = at(o[1], a);
        most = std::max(most, std::fabs(p - q)), r.push_back((p + q) / 2);
      }
      if (most < 0.08 * r[80] + 0.3)
        for (Outline& q : o) {
          q.from = from, q.to = to, q.r = r, q.p.clear();
          for (int k = 0; k <= 160; ++k) q.p.push_back({q.c[0] + std::cos(from + (to - from) * k / 160) * r[k], q.c[1] + std::sin(from + (to - from) * k / 160) * r[k]});
        }
      const double level = std::max(o[0].level, o[1].level);
      o[0].level = o[1].level = level;
    }
    for (int sd = 0; sd < 2; ++sd) {
      if (!o[sd].ok) {
        warnings.push_back("No clear edge was found at the " + name + " arch on the " + (sd ? "left" : "right") + ": that side is left as it was.");
        continue;
      }
      Outline& q = o[sd];
      const Side& s = sides[sd];
      const double out = sd ? std::clamp(num(arch, "outLeft", outBoth), 0.2, 40.0) : outBoth;
      // Opened further where the tyre needs it.
      std::vector<V2> edge = q.p;
      double grown = std::hypot(slide, lift);
      for (V2& p : edge) p[0] += slide, p[1] += lift;
      if (tyreR > 0)
        for (V2& p : edge) {
          const double dx = p[0] - q.c[0], dz = p[1] - q.c[1], l = std::hypot(dx, dz), ux = dx / l, uz = dz / l;
          const double ex = q.c[0] - tyreX, ez = q.c[1] - tyreZ, hb = ex * ux + ez * uz, D = hb * hb - (ex * ex + ez * ez - tyreR * tyreR);
          if (D <= 0) continue;
          const double t = -hb + std::sqrt(D);
          if (t > l) grown = std::max(grown, t - l), p = {q.c[0] + ux * t, q.c[1] + uz * t};
        }
      // The feet run straight down, past the body's bottom; the arch is trimmed level with it.
      const double foot[2] = {bottomBeside(s, b, q, edge.front()[0], -1, band), bottomBeside(s, b, q, edge.back()[0], 1, band)};
      // Where the body's edge leans away from the wheel on its way down, the foot leans with it.
      const auto legOf = [&](int e) {
        const V2 end = e ? edge.back() : edge.front();
        const double dir = e ? 1 : -1, deepAt = std::max(0.08 * b.size[1], 1.5);
        std::vector<V2> leg;
        double x = end[0];
        for (double z = end[1] - 0.3; z > foot[e] - 1.5; z -= 0.3) {
          if (z > foot[e] + 0.2)
            for (int g = 0; g < 6 && s.out(x + dir * 0.08, z) < q.at(s, x) - deepAt; ++g) x += dir * 0.05;
          leg.push_back({x, z});
        }
        return leg;
      };
      std::vector<V2> line = legOf(0);
      std::reverse(line.begin(), line.end());
      line.insert(line.end(), edge.begin(), edge.end());
      for (const V2& p : legOf(1)) line.push_back(p);
      // Evenly spaced, and smoothed a little where a foot meets the curve.
      std::vector<Station> st;
      {
        std::vector<double> at(line.size(), 0);
        for (size_t i = 1; i < line.size(); ++i) at[i] = at[i - 1] + std::hypot(line[i][0] - line[i - 1][0], line[i][1] - line[i - 1][1]);
        const double L = at.back();
        const int n = std::clamp((int)std::lround(L / 0.25), 40, 1200);
        size_t j = 0;
        for (int i = 0; i <= n; ++i) {
          const double t = L * i / n;
          while (j + 2 < line.size() && at[j + 1] < t) ++j;
          const double f = std::clamp((t - at[j]) / std::max(1e-9, at[j + 1] - at[j]), 0.0, 1.0);
          st.push_back({{line[j][0] + (line[j + 1][0] - line[j][0]) * f, line[j][1] + (line[j + 1][1] - line[j][1]) * f}, {0, 0}, band, t});
        }
        for (int round = 0; round < 8; ++round) {
          const auto was = st;
          for (int i = 1; i < n; ++i)
            for (int c = 0; c < 2; ++c) st[i].p[c] = 0.25 * was[i - 1].p[c] + 0.5 * was[i].p[c] + 0.25 * was[i + 1].p[c];
        }
        const int h = 6;
        for (int i = 0; i <= n; ++i) {
          const V2 a = st[std::max(0, i - h)].p, c = st[std::min(n, i + h)].p;
          const double l = std::hypot(c[0] - a[0], c[1] - a[1]);
          st[i].n = {-(c[1] - a[1]) / l, (c[0] - a[0]) / l};  // front to rear over the top: the outside is on the left
        }
      }
      const size_t n = st.size();
      // How the design changes round the arch: how full and how wide it is at each height, from the foot (0) to the top (1).
      std::vector<double> full(n, 1);
      {
        const double foot0 = std::clamp(num(params, "foot", 0.33), 0.03, 1.0);  // how much of it is left at the body's bottom
        double up = -INFINITY;
        for (const Station& a : st) up = std::max(up, a.p[1]);
        const auto ramp = [](double v, double lo, double hi) { const double t = std::clamp((v - lo) / (hi - lo), 0.0, 1.0); return t * t * (3 - 2 * t); };
        for (size_t i = 0; i < n; ++i) {
          const int e = st[i].p[0] < q.c[0] ? 0 : 1;
          const double h = std::clamp((st[i].p[1] - foot[e]) / std::max(0.5, up - foot[e]), 0.0, 1.0);
          if (sh.style == "bubble") {
            // As on a Mk1: fullest over the wheel, two thirds as wide beside it; but slimming all the way down to the body's
            // bottom (the real one stops above the sill, which looks unfinished on a small body).
            full[i] = foot0 + (1 - foot0) * ramp(h, 0, 0.8);
            st[i].w = band * (0.62 + 0.38 * ramp(h, 0.3, 0.97));
          } else if (sh.style == "rivet") {
            full[i] = foot0 + (1 - foot0) * ramp(h, 0, 0.5);
          } else if (sh.style == "blister") {
            // Part of the wing: straight sides running down into the bumper and the sill.
            full[i] = foot0 + (1 - foot0) * ramp(h, 0, 0.55);
            st[i].w = band * (0.8 + 0.2 * ramp(h, 0.3, 0.95));
          } else if (sh.style == "box") {
            full[i] = foot0 + (1 - foot0) * ramp(h, 0, 0.35);
          } else if (sh.style == "tarmac") {
            // As on a Mk2: an even band whose feet sink into the bumper and the sill.
            full[i] = foot0 + (1 - foot0) * ramp(h, 0, 0.6);
            st[i].w = band * (1 + 0.12 * (1 - ramp(h, 0, 0.4)));
          }
        }
      }
      // A squared arch: straight sides and top, the corners cut across.
      if (sh.style == "box") {
        double lo = INFINITY, hi = -INFINITY, up = -INFINITY;
        for (const Station& a : st) lo = std::min(lo, a.p[0]), hi = std::max(hi, a.p[0]), up = std::max(up, a.p[1]);
        lo -= band, hi += band, up += band;
        const double cut = 0.24 * (hi - lo);
        // Half planes n.x <= d.
        const double k = std::sqrt(0.5);
        const std::array<std::array<double, 3>, 5> planes{{{-1, 0, -lo}, {1, 0, hi}, {0, 1, up}, {-k, k, k * (up - lo - cut)}, {k, k, k * (hi + up - cut)}}};
        for (Station& a : st) {
          // From the opening's middle, so the corners fall where they should.
          const double cx = (lo + hi) / 2, dx = a.p[0] - cx, dz = a.p[1] - q.c[1], l = std::hypot(dx, dz);
          if (a.p[1] > q.c[1] && l > 0) a.n = {dx / l, dz / l};
          else a.n = {dx < 0 ? -1.0 : 1.0, 0};
          double t = INFINITY;
          for (const auto& pl : planes) {
            const double v = pl[0] * a.n[0] + pl[1] * a.n[1];
            if (v > 1e-6) t = std::min(t, (pl[2] - pl[0] * a.p[0] - pl[1] * a.p[1]) / v);
          }
          a.w = std::max(t, 0.5 * band);
        }
      }
      // Flares the car already has: where the panel round the opening stands out of the wing from an inward corner (a wing
      // that swells has none), they come off down to the wing's own line, carried on to the opening.
      bool oldFlare = false;
      std::vector<double> corner, level0, slope0;  // each station: the corner, how far out the wing stands there, and its rise towards the opening
      if (params.value("clear", true)) {
        const double step = 0.2, D = 0.075 * b.size[0], look = std::max(1.0, 0.012 * b.size[0]), enough = std::max(0.4, 0.006 * b.size[0]);
        std::vector<std::array<double, 4>> at(n, {NAN, NAN, NAN, 0});
        parallelFor(size_t(0), n, [&](size_t i) {
          const double low = foot[st[i].p[0] < q.c[0] ? 0 : 1] + 0.05;
          if (st[i].p[1] < low) return;
          std::vector<double> y;
          for (double d = 0.3; d < D + look; d += step) {
            const double v = s.out(st[i].p[0] + st[i].n[0] * d, std::max(low, st[i].p[1] + st[i].n[1] * d));
            if (!std::isfinite(v) || (!y.empty() && y.back() - v > 3 * step + 0.6)) break;
            y.push_back(v);
          }
          const size_t g = (size_t)std::lround(look / step);
          struct Corner { size_t c; double rise, most, bend; };
          std::vector<Corner> found;
          double sharpest = 0;
          for (size_t c = 4; c + g < y.size(); ++c) {
            const double past = (y[c] - y[c + g]) / look, rise = std::clamp(past, 0.0, 0.6);
            // A real corner: the panel comes in clearly steeper up to here than it goes on after it.
            const size_t e = std::min<size_t>(c, 4);
            const double bend = (y[c - e] - y[c]) / (e * step) - past;
            if (bend < 0.35) continue;
            double most = 0;
            for (size_t j = 0; j + 2 < c; ++j) most = std::max(most, y[j] - (y[c] + rise * (c - j) * step));
            if (most > enough) found.push_back({c, rise, most, bend}), sharpest = std::max(sharpest, bend);
          }
          // The first clear one out from the opening: further out come the body's own creases.
          for (size_t k = 0; k < found.size(); ++k) {
            if (found[k].bend < 0.5 * sharpest) continue;
            while (k + 1 < found.size() && found[k + 1].c == found[k].c + 1 && found[k + 1].bend >= found[k].bend) ++k;
            at[i] = {0.3 + found[k].c * step, y[found[k].c], found[k].rise, found[k].most};
            break;
          }
        });
        std::vector<double> has;
        for (const auto& a : at) if (std::isfinite(a[0])) has.push_back(a[3]);
        int over = 0;
        for (double h : has) over += h > enough;
        oldFlare = has.size() > n / 3 && over > 0.65 * has.size();
        if (oldFlare) {
          const int h = std::max(4, (int)(n / 25));
          const auto evened = [&](int k) {
            std::vector<double> v(n, NAN), w(n);
            for (size_t i = 0; i < n; ++i) if (at[i][3] > 0.5 * enough) v[i] = at[i][k];
            for (size_t i = 1; i < n; ++i) if (!std::isfinite(v[i])) v[i] = v[i - 1];
            for (size_t i = n - 1; i-- > 0;) if (!std::isfinite(v[i])) v[i] = v[i + 1];
            for (int i = 0; i < (int)n; ++i) {
              std::vector<double> m;
              for (int g = -h; g <= h; ++g) m.push_back(v[std::clamp(i + g, 0, (int)n - 1)]);
              w[i] = median(m);
            }
            for (int round = 0; round < 3; ++round) {
              v = w;
              for (int i = 0; i < (int)n; ++i) {
                double sum = 0;
                for (int g = -h / 2; g <= h / 2; ++g) sum += v[std::clamp(i + g, 0, (int)n - 1)];
                w[i] = sum / (2 * (h / 2) + 1);
              }
            }
            return w;
          };
          corner = evened(0), level0 = evened(1), slope0 = evened(2);
          for (double& c : corner) c += 0.3;  // (just past it, so nothing of the old flare's edge is left)
          // Where a flare ran right up into the wing's shoulder the line found there lies far in: the wing is brought up to
          // the same even line all round the opening.
          std::vector<double> edge(n), even(n);
          for (size_t i = 0; i < n; ++i) edge[i] = level0[i] + slope0[i] * corner[i];
          const int wide = std::max(6, (int)(n / 6));
          for (int round = 0; round < 3; ++round) {
            for (int i = 0; i < (int)n; ++i) {
              double sum = 0;
              for (int g = -wide; g <= wide; ++g) sum += std::max(edge[std::clamp(i + g, 0, (int)n - 1)], round ? -1e9 : edge[i] - 1);
              even[i] = sum / (2 * wide + 1);
            }
            edge = even;
          }
          for (size_t i = 0; i < n; ++i) slope0[i] = std::clamp((even[i] - level0[i]) / corner[i], -0.2, 0.9);
        }
      }
      // No further than the wing's shoulder: where the panel turns over to its top, an arch would stand off it like a fin.
      {
        std::vector<double> most(n);
        const double look = std::max(0.8, 0.012 * b.size[0]), least = std::max(0.3 * band, std::min(band, sh.thick + 0.3));
        parallelFor(size_t(0), n, [&](size_t i) {
          most[i] = st[i].w;
          if (st[i].n[1] < 0.2) return;  // the feet: beside the arch, not over it
          const auto at = [&](double d) {
            if (oldFlare && d < corner[i]) return level0[i] + slope0[i] * (corner[i] - 0.3 - d);
            return s.out(st[i].p[0] + st[i].n[0] * d, st[i].p[1] + st[i].n[1] * d);
          };
          for (double d = 0.3; d < st[i].w; d += 0.1) {
            const double v = at(d), u = at(d + look);
            if (!std::isfinite(v) || !std::isfinite(u) || v - u > 1.5 * look) {
              most[i] = std::max(least, d);
              return;
            }
          }
        });
        const int h = std::max(3, (int)(n / 16));
        std::vector<double> low(n);
        for (int i = 0; i < (int)n; ++i) {
          low[i] = most[i];
          for (int g = -h; g <= h; ++g) low[i] = std::min(low[i], most[std::clamp(i + g, 0, (int)n - 1)]);
        }
        for (int round = 0; round < 4; ++round) {
          const auto was = low;
          for (int i = 0; i < (int)n; ++i) {
            double sum = 0;
            for (int g = -h; g <= h; ++g) sum += was[std::clamp(i + g, 0, (int)n - 1)];
            low[i] = sum / (2 * h + 1);
          }
        }
        for (size_t i = 0; i < n; ++i) st[i].w = std::min(st[i].w, low[i]);
      }
      // The cross-section: across the arch from its lip (0) to its foot on the panel (1).
      struct Knot { double t, f; bool onFlange; };
      const double sharp = std::clamp(num(params, "shoulder", 0.5), 0.0, 1.0);  // 0: a soft swell, 1: a clear crease
      const auto flangeOf = [&](double w) { return std::min(sh.flange, 0.4 * w); };  // (narrower with the arch)
      const auto section = [&](double w) {
        std::vector<Knot> k;
        if (sh.style == "bubble") {
          // A rolled lip, a full round face, a clear shoulder running out into the wing.
          for (const auto& [t, f] : {std::pair{0.0, 0.8}, {0.015, 0.88}, {0.04, 0.94}, {0.08, 0.97}, {0.14, 0.99}, {0.2, 1.0}}) k.push_back({t, f, false});
          for (int i = 1; i <= 26; ++i) { const double v = i / 26.0, g = std::pow(v, 1.1 * std::pow(2.364, sharp)); k.push_back({0.2 + 0.8 * v, 1 - g * g * (3 - 2 * g), false}); }
        } else if (sh.style == "tarmac") {
          // A face leaning out a little, a round shoulder, and a hollow sweep back into the wing.
          const double turn = std::clamp(1 - 0.75 * out / w, 0.42, 0.62);
          for (int i = 0; i <= 8; ++i) { const double v = i / 8.0; k.push_back({0.8 * turn * v, 0.93 + 0.07 * std::sin(kPi / 2 * v), false}); }
          for (int i = 1; i <= 24; ++i) { const double v = i / 24.0, g = std::pow(v, 0.55 * std::pow(2.22, sharp)); k.push_back({0.8 * turn + (1 - 0.8 * turn) * v, 1 - g * g * (3 - 2 * g), false}); }
        } else if (sh.style == "blister") {
          // A nearly flat face up to a crease over the wheel, then a short run back into the wing.
          for (const auto& [t, f] : {std::pair{0.0, 0.8}, {0.02, 0.88}, {0.06, 0.92}, {0.15, 0.94}, {0.3, 0.97}, {0.45, 0.99}, {0.55, 1.0}}) k.push_back({t, f, false});
          for (int i = 1; i <= 24; ++i) { const double v = i / 24.0, g = std::pow(v, 0.62 * std::pow(1.9, sharp)); k.push_back({0.55 + 0.45 * v, 1 - g * g * (3 - 2 * g), false}); }
        } else if (sh.style == "rivet") {
          // A thin lip, a hollow sweep down to a step, and a flat flange lying on the panel.
          const double e = 1 - flangeOf(w) / w;
          const double l1 = std::min(0.2 * e, std::max(0.03 * e, 0.1 / w)), l2 = std::min(0.35 * e, std::max(0.1 * e, 0.3 / w));
          k.push_back({0, 0.96, false}), k.push_back({l1, 1, false}), k.push_back({l2, 0.97, false});
          for (int i = 1; i <= 22; ++i) { const double u = i / 22.0; k.push_back({l2 + (e - l2) * u, 0.97 * std::pow(1 - u, 1.15 + 1.1 * sharp), false}); }
          if (sh.flange > 0) for (int i = 1; i <= 8; ++i) k.push_back({e + (1 - e) * i / 8, 0, true});
        } else if (sh.style == "lip") {
          for (int i = 0; i <= 24; ++i) { const double t = i / 24.0, v = 1 - t; k.push_back({t, v * v * (3 - 2 * v), false}); }
        } else if (sh.style == "box") {
          const double bevel = std::min(0.35 * out, 0.4 * w) / w;
          for (int i = 0; i <= 10; ++i) k.push_back({(1 - bevel) * i / 10, 1, false});
          k.push_back({1 - bevel * 0.5, 0.86, false}), k.push_back({1 - bevel * 0.12, 0.55, false}), k.push_back({1, 0, false});
        } else {
          const double e = 1 - flangeOf(w) / w;
          for (int i = 0; i <= 24; ++i) {
            const double u = std::sin(kPi / 2 * i / 24);  // (closer together where it turns down)
            k.push_back({e * u, std::pow(std::max(0.0, 1 - std::pow(u, 2.6)), 1 / 2.6), false});
          }
          if (sh.flange > 0) k.push_back({e + 0.5 * (1 - e), 0, true}), k.push_back({1, 0, true});
        }
        return k;
      };
      // The panel under it: how far out the body stands across the arch, gaps carried on from beside them.
      const size_t K = section(band).size();
      std::vector<std::vector<double>> panel(n, std::vector<double>(K, NAN));
      const double deep = std::max(0.08 * b.size[1], 1.5);
      parallelFor(size_t(0), n, [&](size_t i) {
        const auto k = section(st[i].w);
        for (size_t j = 0; j < K; ++j) {
          const double d = std::max(k[j].t * st[i].w, 0.25);
          const double z = std::max(st[i].p[1] + st[i].n[1] * d, foot[st[i].p[0] < q.c[0] ? 0 : 1] + 0.05);
          const double x = st[i].p[0] + st[i].n[0] * d, v = s.out(x, z);
          if (v > q.at(s, x) - deep) panel[i][j] = v;
        }
        for (size_t j = 1; j < K; ++j) if (!std::isfinite(panel[i][j])) panel[i][j] = panel[i][j - 1];
        for (size_t j = K - 1; j-- > 0;) if (!std::isfinite(panel[i][j])) panel[i][j] = panel[i][j + 1];
      });
      for (size_t i = 1; i < n; ++i) for (size_t j = 0; j < K; ++j) if (!std::isfinite(panel[i][j])) panel[i][j] = panel[i - 1][j];
      for (size_t i = n - 1; i-- > 0;) for (size_t j = 0; j < K; ++j) if (!std::isfinite(panel[i][j])) panel[i][j] = panel[i + 1][j];
      if (!std::isfinite(panel[0][0])) {
        warnings.push_back("The " + name + " arch has no panel round it: it is left as it was.");
        continue;
      }
      if (oldFlare) {
      for (size_t i = 0; i < n; ++i) {
        const auto k = section(st[i].w);
        for (size_t j = 0; j < K; ++j) {
          const double d = k[j].t * st[i].w;
          if (d < corner[i]) panel[i][j] = level0[i] + slope0[i] * (corner[i] - 0.3 - d);
        }
      }
      }
      // The arch itself runs out of the panel evened out along it (a trim line or a handle under it makes no steps in it).
      std::vector<std::vector<double>> even = panel;
      {
        const int h = std::max(4, (int)std::lround(1.2 / (st.back().s / (n - 1))));
        parallelFor(size_t(0), K, [&](size_t j) {
          std::vector<double> v(n), w(n);
          for (size_t i = 0; i < n; ++i) v[i] = panel[i][j];
          for (int i = 0; i < (int)n; ++i) {
            std::vector<double> g;
            for (int q2 = -h; q2 <= h; ++q2) g.push_back(v[std::clamp(i + q2, 0, (int)n - 1)]);
            w[i] = median(g);
          }
          for (int round = 0; round < 3; ++round) {
            v = w;
            for (int i = 0; i < (int)n; ++i) {
              double sum = 0;
              for (int q2 = -h / 2; q2 <= h / 2; ++q2) sum += v[std::clamp(i + q2, 0, (int)n - 1)];
              w[i] = sum / (2 * (h / 2) + 1);
            }
          }
          for (size_t i = 0; i < n; ++i) even[i][j] = w[i];
        });
      }
      // What the flange lies on: the evened panel, brought up gently where the real one stands a little proud of it, so
      // facets and trim lines do not print through; and its thickness measured square to the panel, not sideways.
      std::vector<std::vector<double>> bed = even;
      if (sh.flange > 0) {
        const int h = std::max(3, (int)std::lround(0.8 / (st.back().s / (n - 1))));
        parallelFor(size_t(0), K, [&](size_t j) {
          std::vector<double> v(n), w(n);
          for (int i = 0; i < (int)n; ++i) {
            for (int g = -h; g <= h; ++g) { const size_t a = std::clamp(i + g, 0, (int)n - 1); w[i] = std::max(w[i], std::clamp(panel[a][j] - even[a][j], 0.0, 0.4)); }
          }
          for (int round = 0; round < 2; ++round) {
            v = w;
            for (int i = 0; i < (int)n; ++i) {
              double sum = 0;
              for (int g = -h; g <= h; ++g) sum += v[std::clamp(i + g, 0, (int)n - 1)];
              w[i] = sum / (2 * h + 1);
            }
          }
          for (size_t i = 0; i < n; ++i) bed[i][j] += w[i];
        });
        std::vector<std::vector<double>> square(n, std::vector<double>(K, 1));
        for (size_t i = 0; i < n; ++i) {
          const auto k = section(st[i].w);
          for (size_t j = 0; j < K; ++j) {
            const size_t a = j < 3 ? 0 : j - 3, c = std::min(K - 1, j + 3);
            const double d = (k[c].t - k[a].t) * st[i].w, g = d > 1e-6 ? (even[i][c] - even[i][a]) / d : 0;
            square[i][j] = std::min(2.5, std::sqrt(1 + g * g));
          }
        }
        for (size_t i = 0; i < n; ++i)
          for (size_t j = 0; j < K; ++j) {
            double sum = 0;
            for (int g = -h; g <= h; ++g) sum += square[std::clamp((int)i + g, 0, (int)n - 1)][j];
            bed[i][j] += sh.flangeThick * sum / (2 * h + 1);
          }
      }
      // The face: an even distance out from the panel at the edge, evened out along the arch.
      std::vector<double> face(n);
      for (size_t i = 0; i < n; ++i) face[i] = even[i][0];
      const double mid = median(face);
      for (double& f : face) f = std::clamp(f, mid - 0.12 * b.size[1], mid + 0.5 * out);  // (a bumper or a tail curving in is followed)
      const int span = std::max(4, (int)(n / 12));
      for (int round = 0; round < 3; ++round) {
        const auto was = face;
        for (int i = 0; i < (int)n; ++i) {
          double sum = 0;
          for (int g = -span; g <= span; ++g) sum += was[std::clamp(i + g, 0, (int)n - 1)];
          face[i] = sum / (2 * span + 1);
        }
      }
      // Out to where the tyre needs it: measured over the wheel, from the wing as it is now (old flares off).
      double outNow = out;
      const double cover = num(arch, "cover", 0);
      if (cover > 0) {
        std::vector<double> over;  // straight above the wheel
        for (size_t i = 0; i < n; ++i) if (std::abs(st[i].p[0] - q.c[0]) < 0.2 * q.r[q.r.size() / 2] && st[i].p[1] > q.c[1]) over.push_back(face[i]);
        outNow = std::max(0.3, cover - (over.empty() ? mid : median(over)));
      }
      for (size_t i = 0; i < n; ++i) face[i] += outNow * full[i];
      // How thick the body is beside the edge: a wall to open, or a solid car (then as deep as its own wheel well).
      std::vector<double> walls, wells;
      std::vector<double> lips;  // (close to the edge: along a lip turned inwards, as deep as it runs)
      for (size_t i = 0; i < n; i += 3)
        for (double d : {0.15, 0.35, 0.6}) {
          const double v = s.wall(st[i].p[0] + st[i].n[0] * d, st[i].p[1] + st[i].n[1] * d);
          if (std::isfinite(v)) (d > 0.5 ? walls : lips).push_back(v), lips.push_back(v);
        }
      for (double f : {0.3, 0.5, 0.7}) for (int a = 2; a <= 8; ++a) {
        const double g = kPi * a / 10, v = s.out(q.c[0] + std::cos(g) * f * q.r[q.r.size() / 2], q.c[1] + std::sin(g) * f * q.r[q.r.size() / 2]);
        wells.push_back(q.level - (std::isfinite(v) ? v : 0));
      }
      const double wallAt = walls.empty() ? 1 : median(walls), wellAt = std::clamp(median(wells), 1.0, 0.45 * b.size[1]);
      for (size_t i = 2; i + 2 < q.p.size(); i += 2) {
        const double nx = q.p[i][0] - q.c[0], nz = q.p[i][1] - q.c[1], l = std::hypot(nx, nz);
        for (double d : {0.15, 0.35, 0.6}) {
          const double v = s.wall(q.p[i][0] + nx / l * d, q.p[i][1] + nz / l * d);
          if (std::isfinite(v)) lips.push_back(v);
        }
      }
      std::sort(lips.begin(), lips.end());
      const double lipAt = lips.empty() ? wallAt : lips[size_t(0.97 * (lips.size() - 1))];
      const double inwards = std::min(wellAt, std::max(1.6 * wallAt, lipAt) + 0.6);
      // A wheel well with a roof of its own: it stays, and only the space outside the old panel is opened.
      std::vector<double> roofs;
      for (size_t i = 0; i < n; i += 3) {
        if (st[i].n[1] < 0.7) continue;
        // Straight up from a good way inside the opening, just under its edge: how soon something is met, and that it is
        // not the wing itself (a roof has the bodywork as a second layer over it).
        const double y = s.sy * (q.level - 0.15 * b.size[1]);
        double z = st[i].p[1] - 0.5, first = 1e9;
        int met = 0;
        for (; met < 4; ++met) {
          const double t = cast.first({st[i].p[0], y, z}, {0, 0, 1});
          if (!std::isfinite(t)) break;
          if (met == 0) first = t - 0.5;
          z += t + 1e-3;
        }
        roofs.push_back(met >= 4 ? first : 1e9);
      }
      const bool roofed = grown < 0.05 && !roofs.empty() && median(roofs) < std::max(1.5, 0.016 * b.size[0]);

      const auto world = [&](const Station& a, double d, double y) { return V3{a.p[0] + a.n[0] * d, s.sy * y, a.p[1] + a.n[1] * d}; };
      std::vector<std::vector<std::array<V3, 2>>> flare(n), room(n);
      const double inside = std::min(0.45 * q.r[q.r.size() / 2], grown + 1.5), sink = std::min(0.35, 0.4 * wallAt);
      for (size_t i = 0; i < n; ++i) {
        const auto k = section(st[i].w);
        std::vector<double> y(K);
        for (size_t j = 0; j < K; ++j) {
          y[j] = even[i][j] + (face[i] - even[i][j]) * k[j].f;
          if (sh.flange > 0) {
            // (the sweep runs into the flange without a step)
            const double soft = 0.2, t = std::max(0.0, soft - std::abs(y[j] - bed[i][j])) / soft;
            y[j] = std::max(y[j], bed[i][j]) + (k[j].onFlange ? 0 : t * t * soft / 4);
          }
          else if (k[j].f == 0) y[j] = panel[i][j] - 0.03;
          flare[i].push_back({world(st[i], k[j].t * st[i].w, y[j]), world(st[i], k[j].t * st[i].w, std::min(panel[i][j], y[j]) - sink)});
        }
        // The room: through the opening, and behind the arch up to `thick` from its outside.
        const double lo = panel[i][0] - (roofed ? 0 : inwards), stop = st[i].w - flangeOf(st[i].w) - sh.thick;
        room[i].push_back({world(st[i], -inside, face[i] + 1), world(st[i], -inside, lo)});
        room[i].push_back({world(st[i], -0.01, face[i] + 1), world(st[i], -0.01, lo)});
        for (int j = 0; j <= 16; ++j) {
          const double d = std::max(stop, 0.02) * j / 16;
          // The outside there, the lowest within `thick` (so the slope keeps its thickness too).
          double least = INFINITY, under = panel[i][0];
          for (int g = 0; g <= 6; ++g) {
            const double e = d + sh.thick * g / 6, t = std::min(e / st[i].w, 1.0);
            size_t c = 0;
            while (c + 2 < K && k[c + 1].t < t) ++c;
            const double v = y[c] + (y[c + 1] - y[c]) * std::clamp((t - k[c].t) / std::max(1e-9, k[c + 1].t - k[c].t), 0.0, 1.0);
            const double a = double(g) / 6;
            if (g == 0) under = std::min(under, panel[i][c]);
            least = std::min(least, v - sh.thick * std::sqrt(std::max(0.0, 1 - a * a)));
          }
          const double down = roofed ? under : under - inwards;
          room[i].push_back({world(st[i], d, std::max(least, down + 0.02)), world(st[i], d, down)});
        }
      }
      Manifold add = sweep(flare);
      if (oldFlare) {
        // What stands out past the wing's line goes; a skin along that line closes it up to the opening.
        std::vector<std::vector<std::array<V3, 2>>> off(n), skin(n), behind(n);
        const double th = std::max(sh.thick, 0.6);
        // The wing's real surface just past where each flare ended, evened a little.
        std::vector<double> wing(n);
        for (size_t i = 0; i < n; ++i) {
          const double e = corner[i] + 0.35, at0 = level0[i] - 0.65 * slope0[i], low = foot[st[i].p[0] < q.c[0] ? 0 : 1] + 0.05;
          const double v = s.out(st[i].p[0] + st[i].n[0] * e, std::max(low, st[i].p[1] + st[i].n[1] * e));
          wing[i] = std::isfinite(v) && std::abs(v - at0) < 0.05 * b.size[0] ? v : at0;
        }
        {
          const auto was = wing;
          for (int i = 0; i < (int)n; ++i) wing[i] = median(std::vector<double>{was[std::max(0, i - 1)], was[i], was[std::min((int)n - 1, i + 1)]});
        }
        for (size_t i = 0; i < n; ++i) {
          const double c = corner[i], y0 = level0[i], r0 = slope0[i];
          const auto line = [&](double d) { return y0 + r0 * (c - 0.3 - std::max(d, 0.0)); };
          off[i].push_back({world(st[i], -1.5, y0 + 0.25 * b.size[1]), world(st[i], -1.5, line(0))});
          for (int j = 0; j <= 10; ++j) {
            const double d = c * j / 10;
            off[i].push_back({world(st[i], d, y0 + 0.25 * b.size[1]), world(st[i], d, line(d))});
            skin[i].push_back({world(st[i], d, line(d)), world(st[i], d, (j == 10 ? std::min(line(d), wing[i]) : line(d)) - th)});
            // (its far edge ends inside the wing as it really is there, or a slit stays open between the two)
            if (j == 10) skin[i].push_back({world(st[i], c + 0.35, wing[i] - 0.05), world(st[i], c + 0.35, std::min(line(d), wing[i]) - th)});
            // (the old flare's own inside, and the lip turned in along it)
            if (j <= 8) behind[i].push_back({world(st[i], d, line(d) - th), world(st[i], d, line(d) - th - inwards)});
          }
        }
        const Manifold a = sweep(off), c = sweep(skin);
        if (!a.IsEmpty() && !c.IsEmpty()) {
          offs.push_back(a), add = add + c;
          const Manifold k = sh.open && !roofed ? sweep(behind) : Manifold();
          if (!k.IsEmpty()) cuts.push_back(k);
        } else oldFlare = false;
      }
      if (add.IsEmpty()) {
        warnings.push_back("The " + name + " arch could not be made at this size: try it narrower.");
        continue;
      }
      if (sh.rivets && sh.flange > 0.3) {
        const double rr = std::clamp(0.27 * sh.flange, 0.22, 0.9), gap = std::max(5.5 * rr, num(params, "rivetGap", 2.6));
        const double L = st.back().s - 3.0;
        const int count = std::max(2, (int)std::lround(L / gap));
        std::vector<Manifold> heads{add};
        for (int c = 0; c <= count; ++c) {
          const double t = 1.5 + L * c / count;
          const size_t i = std::min(n - 1, (size_t)std::lround(t / st.back().s * (n - 1)));
          const double fl = flangeOf(st[i].w);
          if (fl < 1.6 * rr) continue;  // (no room for one where the arch is narrow)
          const V3 at = world(st[i], st[i].w - fl * 0.48, bed[i][sh.style == "rivet" ? K - 5 : K - 2] - 0.35 * rr);
          if (at[2] - rr < foot[at[0] < q.c[0] ? 0 : 1] + 0.1) continue;
          heads.push_back(Manifold::Sphere(rr, manifold::CircularQuality{20}).Translate({at[0], at[1], at[2]}));
        }
        add = Manifold::BatchBoolean(heads, manifold::OpType::Add);
      }
      // Level with the body's bottom at each foot.
      const double big = 4 * (b.size[0] + b.size[1] + b.size[2]);
      for (int e = 0; e < 2; ++e) {
        const Manifold under = Manifold::Cube({big, big, big}).Translate({e ? q.c[0] : q.c[0] - big, -big / 2, foot[e] - big});
        add = add - under;
      }
      adds.push_back(add);
      if (sh.open) {
        const Manifold c = sweep(room);
        if (!c.IsEmpty()) cuts.push_back(c);
      }
      double reach = 0;
      for (const double f : face) reach = std::max(reach, f);
      made.push_back({{"name", name}, {"side", sd ? "left" : "right"}, {"reach", reach}, {"panel", mid}, {"out", outNow}, {"wall", wallAt}, {"grown", grown}, {"roofed", roofed}, {"oldFlare", oldFlare}, {"top", q.c[1] + q.r[q.r.size() / 2]}});
    }
  }
  if (adds.empty()) throw StepError(warnings.empty() ? std::string("No arch could be made.") : warnings[0].get<std::string>());
  std::vector<manifold::Box> regions;
  for (const Manifold& m : adds) regions.push_back(m.BoundingBox());
  for (const Manifold& m : cuts) regions.push_back(m.BoundingBox());
  Manifold base = body;
  if (!offs.empty()) {
    for (const Manifold& m : offs) regions.push_back(m.BoundingBox());
    offs.insert(offs.begin(), body);
    base = Manifold::BatchBoolean(offs, manifold::OpType::Subtract);
  }
  adds.insert(adds.begin(), base);
  Manifold all = Manifold::BatchBoolean(adds, manifold::OpType::Add);
  if (!cuts.empty()) {
    cuts.insert(cuts.begin(), all);
    all = Manifold::BatchBoolean(cuts, manifold::OpType::Subtract);
    // What the cut left hanging in the wheel well (the end of an old inner lip) goes: small, new, and inside where it cut.
    std::vector<Manifold> pieces = all.Decompose();
    if (pieces.size() > body.Decompose().size()) {
      double most = 0;
      for (const Manifold& m : pieces) most = std::max(most, m.Volume());
      std::vector<Manifold> keep;
      for (const Manifold& m : pieces) {
        const manifold::Box pb = m.BoundingBox();
        bool in = false;
        for (size_t c = 1; c < cuts.size(); ++c) {
          manifold::Box g = cuts[c].BoundingBox();
          bool all3 = true;
          for (int a = 0; a < 3; ++a) all3 = all3 && pb.min[a] >= g.min[a] - 1.5 && pb.max[a] <= g.max[a] + 1.5;
          in = in || all3;
        }
        if (!in || m.Volume() > 0.02 * most) keep.push_back(m);
      }
      if (keep.size() < pieces.size()) all = Manifold::BatchBoolean(keep, manifold::OpType::Add);
    }
  }
  if (all.Status() != Manifold::Error::NoError || all.IsEmpty()) throw StepError("The arches could not be joined to the body.");
  int crumbs = 0;
  Mesh m = finishedSolid(all, crumbs, regions, &mesh);
  return {std::move(m), {{"made", made}, {"crumbs", crumbs}, {"warnings", warnings}}};
}

}  // namespace anvil
