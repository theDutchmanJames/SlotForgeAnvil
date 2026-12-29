// Windows: the glass shown on the car (Anvil 2.0).
//
// Every window in the panel is a small curved mesh lying just outside the body,
// so the car hides what is behind it and nothing shines through. It follows the
// surface the glass itself has (glass.h), and at its edge the frame, evened out
// along it (Hem): where a mirror's foot, a wiper or a strip stands on the edge
// or beside it, the edge runs on smoothly, over it when it is low and behind it
// when it is high. What stands further in on the glass (a wiper) comes through.
// Over an opening it goes from rim to rim.
//
// Only the part of the body near the outline is looked at, so no tree of the
// whole car is needed: one outline takes a few hundredths of a second.
#include "windowglass.h"

#include <algorithm>
#include <cmath>
#include <functional>
#include <unordered_map>

#include <manifold/cross_section.h>
#include <manifold/polygon.h>

#include <tbb/blocked_range.h>
#include <tbb/enumerable_thread_specific.h>

#include "glass.h"
#include "stopjob.h"
#undef near
#undef far

namespace anvil {

using manifold::CrossSection;
using manifold::JoinType;
using manifold::Polygons;
using manifold::SimplePolygon;
using manifold::vec2;

namespace {
double apart(const Vec3& a, const Vec3& b) { return std::hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]); }

/** The triangles that reach into the box round a window, in its own directions. */
Mesh nearby(const Mesh& m, double scale, const glass::Frame& fr, const double lo[3], const double hi[3]) {
  tbb::enumerable_thread_specific<std::vector<uint32_t>> found;
  // The box in the model's own size and place.
  const Vec3* ax[3] = {&fr.u, &fr.v, &fr.w};
  double from[3], to[3];
  for (int k = 0; k < 3; ++k) {
    const double at = fr.o[0] * (*ax[k])[0] + fr.o[1] * (*ax[k])[1] + fr.o[2] * (*ax[k])[2];
    from[k] = (lo[k] + at) / scale, to[k] = (hi[k] + at) / scale;
  }
  parallelFor(tbb::blocked_range<size_t>(0, m.faceCount(), 8192), [&](const tbb::blocked_range<size_t>& r) {
    std::vector<uint32_t>& mine = found.local();
    for (size_t f = r.begin(); f < r.end(); ++f) {
      const float *a = &m.pos[size_t(m.idx[f * 3]) * 3], *b = &m.pos[size_t(m.idx[f * 3 + 1]) * 3], *c = &m.pos[size_t(m.idx[f * 3 + 2]) * 3];
      bool in = true;
      for (int k = 0; k < 3 && in; ++k) {
        const Vec3& d = *ax[k];
        const double x = a[0] * d[0] + a[1] * d[1] + a[2] * d[2], y = b[0] * d[0] + b[1] * d[1] + b[2] * d[2], z = c[0] * d[0] + c[1] * d[1] + c[2] * d[2];
        in = std::max(x, std::max(y, z)) >= from[k] && std::min(x, std::min(y, z)) <= to[k];
      }
      if (in) mine.push_back(uint32_t(f));
    }
  });
  std::vector<uint32_t> faces;
  for (const auto& l : found) faces.insert(faces.end(), l.begin(), l.end());
  std::sort(faces.begin(), faces.end());
  Mesh out;
  out.pos.reserve(faces.size() * 9), out.idx.reserve(faces.size() * 3);
  for (const uint32_t f : faces)
    for (int e = 0; e < 3; ++e) {
      out.idx.push_back(uint32_t(out.pos.size() / 3));
      for (int k = 0; k < 3; ++k) out.pos.push_back(float(m.pos[size_t(m.idx[size_t(f) * 3 + e]) * 3 + k] * scale));
    }
  return out;
}

/** An outline cut into cells `h` wide, the triangles of neighbours sharing their corners. */
struct Sheet {
  std::vector<vec2> at;
  std::vector<std::array<uint32_t, 3>> t;
  std::unordered_map<uint64_t, uint32_t> known;
  uint32_t put(const vec2& p) {
    // (corners of neighbouring cells are the same but for the last digits)
    constexpr double fine = 2e-4;
    const int64_t x = std::llround(p.x / fine), y = std::llround(p.y / fine);
    const auto key = [](int64_t a, int64_t b) { return (uint64_t(uint32_t(int32_t(a))) << 32) | uint32_t(int32_t(b)); };
    for (int dy = -1; dy <= 1; ++dy)
      for (int dx = -1; dx <= 1; ++dx)
        if (const auto o = known.find(key(x + dx, y + dy)); o != known.end()) return o->second;
    at.push_back(p);
    return known[key(x, y)] = uint32_t(at.size() - 1);
  }
  void add(const Polygons& p) {
    std::vector<uint32_t> id;
    for (const SimplePolygon& r : p)
      for (const vec2& q : r) id.push_back(put(q));
    for (const auto& f : manifold::Triangulate(p)) {
      const uint32_t a = id[f[0]], b = id[f[1]], c = id[f[2]];
      if (a != b && b != c && c != a) t.push_back({a, b, c});
    }
  }
  void cells(const CrossSection& area, double h) {
    if (area.IsEmpty()) return;
    const manifold::Rect box = area.Bounds();
    const int i0 = int(std::floor(box.min.x / h)), i1 = int(std::floor(box.max.x / h)), j0 = int(std::floor(box.min.y / h)), j1 = int(std::floor(box.max.y / h));
    const Polygons ring = area.ToPolygons();
    for (int j = j0; j <= j1; ++j) {
      const CrossSection row = area ^ CrossSection::Square({(i1 - i0 + 2) * h, h}).Translate({(i0 - 0.5) * h, j * h});
      if (row.IsEmpty()) continue;
      for (int i = i0; i <= i1; ++i) {
        // (a cell wholly inside needs no cutting)
        if (glass::edgeDistance(ring, (i + 0.5) * h, (j + 0.5) * h) < -0.75 * h) {
          const uint32_t a = put({i * h, j * h}), b = put({(i + 1) * h, j * h}), c = put({(i + 1) * h, (j + 1) * h}), d = put({i * h, (j + 1) * h});
          if ((i + j) % 2) t.push_back({a, b, c}), t.push_back({a, c, d});
          else t.push_back({a, b, d}), t.push_back({b, c, d});
          continue;
        }
        const CrossSection cell = row ^ CrossSection::Square({h, 2 * h}).Translate({i * h, (j - 0.5) * h});
        if (!cell.IsEmpty()) add(cell.ToPolygons());
      }
    }
  }
};
/** How far out of the glass's surface its edge lies, all along the outline: with the frame, evened out. */
struct Hem {
  std::vector<vec2> at;             // a closed line, evenly spaced
  std::vector<double> base, over;   // mm outwards: the frame, and the slow rise over low things on it
  double step = 0.3;

  Hem(const SimplePolygon& ring, const std::function<double(double, double)>& high) {
    const size_t n = ring.size();
    double len = 0;
    for (size_t i = 0; i < n; ++i) len += std::hypot(ring[(i + 1) % n].x - ring[i].x, ring[(i + 1) % n].y - ring[i].y);
    const int m = std::clamp(int(std::ceil(len / 0.3)), 16, 4000);
    step = len / m;
    double done = 0;
    size_t i = 0;
    for (int k = 0; k < m; ++k) {
      for (;; ++i) {
        const vec2 &a = ring[i % n], &b = ring[(i + 1) % n];
        const double l = std::hypot(b.x - a.x, b.y - a.y);
        if (done + l < k * step && i + 1 < n) { done += l; continue; }
        const double t = l > 0 ? std::clamp((k * step - done) / l, 0.0, 1.0) : 0;
        at.push_back({a.x + t * (b.x - a.x), a.y + t * (b.y - a.y)});
        break;
      }
    }
    std::vector<double> u(m);
    parallelFor(0, m, [&](int k) { u[k] = high(at[k].x, at[k].y); });
    base.assign(m, 0), over.assign(m, 0);
    std::vector<int> known;
    for (int k = 0; k < m; ++k)
      if (std::isfinite(u[k])) known.push_back(k);
    if (known.empty()) return;
    // Where nothing could be told it goes straight from one side to the other.
    std::vector<double> full = u;
    for (size_t q = 0; q < known.size(); ++q) {
      const int a = known[q], b = known[(q + 1) % known.size()], gap = known.size() == 1 ? m : (b - a + m) % m;
      for (int e = 1; e < gap; ++e) full[(a + e) % m] = u[a] + (u[b] - u[a]) * e / gap;
    }
    // Things on the frame shorter than 7 mm, and dips shorter than 6, do not count for its height.
    const int bump = std::min(m / 12, int(3.5 / step)), dip = std::min(m / 16, int(3 / step));
    base = extreme(extreme(full, dip, 1), dip, -1);
    base = extreme(extreme(base, bump, -1), bump, 1);
    even(base, 2);
    // A low thing is passed over: a slow rise long before it, as slow a fall after it.
    const int reach = std::min(m / 5, int(9 / step));
    std::vector<double> more(m, 0);
    for (int k = 0; k < m; ++k) {
      const double d = full[k] - base[k] - 0.07;  // (the glass lies a little above it anyway)
      if (d > 0.02 && d < 0.7) more[k] = d;
    }
    more = extreme(more, int(1 / step), 1);
    for (int k = 0; k < m; ++k)
      if (more[k] > 0)
        for (int e = -reach; e <= reach; ++e) {
          double& o = over[size_t(((k + e) % m + m) % m)];
          o = std::max(o, more[k] * 0.5 * (1 + std::cos(3.14159265358979 * e / reach)));
        }
    even(over, 1.2);
  }
  /** The largest (way 1) or smallest (way -1) within k steps. */
  static std::vector<double> extreme(const std::vector<double>& v, int k, int way) {
    const int m = int(v.size());
    std::vector<double> o(v);
    for (int i = 0; i < m; ++i)
      for (int e = -k; e <= k; ++e) o[i] = way > 0 ? std::max(o[i], v[size_t(((i + e) % m + m) % m)]) : std::min(o[i], v[size_t(((i + e) % m + m) % m)]);
    return o;
  }
  void even(std::vector<double>& v, double mm) const {
    const int m = int(v.size()), k = std::max(1, std::min(m / 8, int(mm / step)));
    for (int pass = 0; pass < 3; ++pass) {
      const std::vector<double> was = v;
      double sum = 0;
      for (int e = -k; e <= k; ++e) sum += was[size_t((e + m) % m)];
      for (int i = 0; i < m; ++i) v[i] = sum / (2 * k + 1), sum += was[size_t((i + k + 1) % m)] - was[size_t((i - k + m) % m)];
    }
  }
  /** At the spot of the outline nearest (x, y). */
  std::array<double, 2> near(double x, double y) const {
    double best = INFINITY;
    std::array<double, 2> o{0, 0};
    for (size_t i = 0; i < at.size(); ++i) {
      const size_t j = (i + 1) % at.size();
      const double ex = at[j].x - at[i].x, ey = at[j].y - at[i].y, l = ex * ex + ey * ey;
      const double t = l > 0 ? std::clamp(((x - at[i].x) * ex + (y - at[i].y) * ey) / l, 0.0, 1.0) : 0, d = std::hypot(at[i].x + t * ex - x, at[i].y + t * ey - y);
      if (d < best) best = d, o = {base[i] + t * (base[j] - base[i]), over[i] + t * (over[j] - over[i])};
    }
    return o;
  }
};
nlohmann::json none() { return {{"v", nlohmann::json::array()}, {"t", nlohmann::json::array()}}; }
}  // namespace

double glassScale(const Mesh& mesh) {
  const Bounds b = boundsOf(mesh.pos);
  const double l = std::max({b.size[0], b.size[1], b.size[2]});
  return l > 40 && l < 500 ? 1 : 128 / std::max(1e-9, l);
}

std::vector<Vec3> drawnOutline(const std::vector<Vec3>& points, const std::vector<uint8_t>& corners, const std::vector<double>& rounds, double step) {
  const int n = int(points.size());
  if (n < 3) return points;
  const auto P = [&](int i) -> const Vec3& { return points[((i % n) + n) % n]; };
  const auto corner = [&](int i) { const size_t k = size_t(((i % n) + n) % n); return k < corners.size() && corners[k] != 0; };
  const auto roundOf = [&](int i) { return size_t(i) < rounds.size() ? rounds[i] : 0.0; };
  const auto lone = [](const Vec3& a, const Vec3& b, const Vec3& c) { return Vec3{3 * a[0] - 3 * b[0] + c[0], 3 * a[1] - 3 * b[1] + c[1], 3 * a[2] - 3 * b[2] + c[2]}; };
  const auto twice = [](const Vec3& a, const Vec3& b) { return Vec3{2 * a[0] - b[0], 2 * a[1] - b[1], 2 * a[2] - b[2]}; };
  std::vector<Vec3> curve;
  std::vector<int> start;
  for (int i = 0; i < n; ++i) {
    start.push_back(int(curve.size()));
    const Vec3 &p1 = P(i), &p2 = P(i + 1);
    const Vec3 p0 = !corner(i) ? P(i - 1) : !corner(i + 1) && corner(i + 2) ? lone(p1, p2, P(i + 2)) : twice(p1, p2);
    const Vec3 p3 = !corner(i + 1) ? P(i + 2) : !corner(i) && corner(i - 1) ? lone(p2, p1, P(i - 1)) : twice(p2, p1);
    const int count = std::clamp(int(std::ceil(apart(p1, p2) / step)), 2, 4000);
    for (int k = 0; k < count; ++k) {
      const double t = double(k) / count, t2 = t * t, t3 = t2 * t;
      Vec3 q;
      for (int c = 0; c < 3; ++c) q[c] = 0.5 * (2 * p1[c] + (-p0[c] + p2[c]) * t + (2 * p0[c] - 5 * p1[c] + 4 * p2[c] - p3[c]) * t2 + (-p0[c] + 3 * p1[c] - 3 * p2[c] + p3[c]) * t3);
      curve.push_back(q);
    }
  }
  const int m = int(curve.size());
  std::unordered_map<int, std::vector<Vec3>> cut;  // the first spot left out: what goes in its place
  std::vector<uint8_t> gone(m, 0);
  struct End { int k; Vec3 p; };
  for (int i = 0; i < n; ++i) {
    if (!corner(i) || !(roundOf(i) > 0)) continue;
    const auto walk = [&](int dir) -> End {
      const int next = (i + dir + n) % n, span = dir > 0 ? (start[next] - start[i] + m) % m : (start[i] - start[next] + m) % m;
      const int most = std::max(1, int(std::floor(span * (corner(next) && roundOf(next) > 0 ? 0.47 : 0.94))));
      double left = roundOf(i);
      int k = 0;
      while (k < most) {
        const Vec3 &a = curve[(start[i] + dir * k + m) % m], &b = curve[(start[i] + dir * (k + 1) + m) % m];
        const double d = apart(a, b);
        if (d >= left) return {k, {a[0] + (b[0] - a[0]) * left / d, a[1] + (b[1] - a[1]) * left / d, a[2] + (b[2] - a[2]) * left / d}};
        left -= d, ++k;
      }
      return {k - 1, curve[(start[i] + dir * k + m) % m]};
    };
    const End a = walk(-1), b = walk(1);
    const Vec3& c = points[i];
    const double la = apart(a.p, c), lb = apart(b.p, c);
    double turn = 1;
    if (la > 0 && lb > 0) {
      double s = 0;
      for (int k = 0; k < 3; ++k) s += (a.p[k] - c[k]) * (b.p[k] - c[k]);
      turn = std::sqrt(std::max(0.0, (1 - s / la / lb) / 2));
    }
    const int steps = std::clamp(int(std::ceil((la + lb) / step)), 4, 4000);
    std::vector<Vec3> arc;
    for (int q = 0; q <= steps; ++q) {
      const double t = double(q) / steps, wa = (1 - t) * (1 - t), wc = 2 * turn * t * (1 - t), wb = t * t;
      Vec3 p;
      for (int k = 0; k < 3; ++k) p[k] = (wa * a.p[k] + wc * c[k] + wb * b.p[k]) / (wa + wc + wb);
      arc.push_back(p);
    }
    for (int q = -a.k; q <= b.k; ++q) gone[(start[i] + q + m) % m] = 1;
    cut[(start[i] - a.k + m) % m] = std::move(arc);
  }
  std::vector<Vec3> out;
  for (int i = 0; i < m; ++i) {
    if (const auto o = cut.find(i); o != cut.end()) out.insert(out.end(), o->second.begin(), o->second.end());
    if (!gone[i]) out.push_back(curve[i]);
  }
  return out;
}

nlohmann::json glassOver(const Mesh& mesh, double scale, const std::vector<Vec3>& line, const Vec3& normal, double above, int most) {
  if (line.size() < 3 || !(std::hypot(normal[0], normal[1], normal[2]) > 0)) return none();
  std::vector<Vec3> ring;
  for (const Vec3& p : line) ring.push_back({p[0] * scale, p[1] * scale, p[2] * scale});
  const glass::Frame fr = glass::frameOf(ring, normal);
  SimplePolygon flat;
  double lo[3] = {INFINITY, INFINITY, INFINITY}, hi[3] = {-INFINITY, -INFINITY, -INFINITY};
  for (const Vec3& p : ring) {
    const vec2 q = fr.flat(p);
    const double at[3] = {q.x, q.y, fr.depth(p)};
    for (int k = 0; k < 3; ++k) lo[k] = std::min(lo[k], at[k]), hi[k] = std::max(hi[k], at[k]);
    flat.push_back(q);
  }
  const CrossSection area = glass::oneRing(CrossSection(glass::ccw(flat)).Simplify(0.01));
  const double size = area.Area();
  if (area.IsEmpty() || !(size > 1e-3)) return none();
  const double R = std::max(hi[0] - lo[0], hi[1] - lo[1]) / 2;
  lo[0] -= 2, lo[1] -= 2, hi[0] += 2, hi[1] += 2, lo[2] -= 13 + R, hi[2] += 7 + R;
  const Mesh body = nearby(mesh, scale, fr, lo, hi);
  const RayCaster cast(body.pos, body.idx);
  const Polygons outline = area.ToPolygons();
  const glass::Surface s = glass::fitGlass(body, cast, fr, ring, outline, 0, true);

  // How far the body's skin lies from that surface there (+ inwards), the outermost of it: glass must not run under
  // a frame. NaN: nothing near. (Behind the rim of an opening lies a seat or a floor, which is no glass.)
  const double deepest = s.source == glass::Surface::Rim ? 0.15 : 0.6;
  // (An outline laid further out than that, on a corner up on a wing: the body's own skin lies there, and is looked for from there.)
  std::vector<std::array<double, 3>> raised;
  for (const Vec3& p : ring) {
    const vec2 q = fr.flat(p);
    if (const double up = s.depth(q.x, q.y) - fr.depth(p); up > 0.8) raised.push_back({q.x, q.y, up});
  }
  const auto lift = [&](double x, double y) {
    double most = 0;
    for (const auto& r : raised) most = std::max(most, r[2] - std::hypot(r[0] - x, r[1] - y));
    return most;
  };
  const auto off = [&](double x, double y) {
    const double f = s.depth(x, y), from = 1 + lift(x, y);
    const RayCaster::Hit h = cast.firstHit(fr.at(x, y, f - from), fr.w);
    return h.face >= 0 && h.t < from + deepest ? h.t - from : double(NAN);
  };
  const Hem hem(outline[0], [&](double x, double y) {
    double most = NAN;
    for (int k = 0; k < 5; ++k) {
      const double r = k == 4 ? 0 : 0.12, a = k * 1.5707963;
      most = std::fmax(most, -off(x + r * std::cos(a), y + r * std::sin(a)));
    }
    return most;
  });
  // Cells of two triangles each; along the edge a narrow band, so that a frame lifts the glass there only.
  constexpr double kBand = 0.3, kRise = 2;
  const double h = std::max(0.4, std::sqrt(2 * size / most));
  Sheet sheet;
  const CrossSection inner = size > 6 ? area.Offset(-kBand, JoinType::Miter).Simplify(0.01) : CrossSection();
  sheet.cells(inner, h);
  sheet.cells(inner.IsEmpty() ? area : area - inner, h);

  const double unit = 1 / scale, fine = std::pow(10, std::ceil(std::log10(1e3 * scale) - 1e-9));
  std::vector<double> v(sheet.at.size() * 3);
  parallelFor(size_t(0), sheet.at.size(), [&](size_t i) {
    const double x = sheet.at[i].x, y = sheet.at[i].y;
    // At the edge the frame lifts the glass (Hem). Further in it lies on the most of what most of the body does close by:
    // a slim thing on the glass (a wiper, a strip) comes through and creases nothing.
    const double in = -glass::edgeDistance(outline, x, y);
    const bool rim = in < kBand + 0.02;
    std::array<double, 2> edge{0, 0};
    if (in < kRise) edge = hem.near(x, y);
    double z = -edge[0];
    if (!rim) {
      const double room = std::max(0.45, 0.3 * std::min(h, 1.8));
      std::vector<double> near_;
      for (int k = 0; k < 13; ++k) {
        const double r = k == 12 ? 0 : k < 4 ? room / 2 : room, a = k * (k < 4 ? 1.5707963 : 0.7853982), o = off(x + r * std::cos(a), y + r * std::sin(a));
        if (std::isfinite(o)) near_.push_back(o);
      }
      std::sort(near_.begin(), near_.end());
      z = near_.empty() ? 0 : *std::find_if(near_.begin(), near_.end(), [&](double o) { return o > near_[near_.size() / 2] - 0.12; });
    }
    // (the rise at the edge fades out inwards)
    const double fade = std::clamp((in - kBand) / (kRise - kBand), 0.0, 1.0);
    z -= edge[1] * (1 - fade * fade * (3 - 2 * fade));
    const double e = 0.05, gx = (s.depth(x + e, y) - s.depth(x - e, y)) / (2 * e), gy = (s.depth(x, y + e) - s.depth(x, y - e)) / (2 * e);
    const Vec3 p = fr.at(x, y, s.depth(x, y) + z - above * std::min(3.0, std::sqrt(1 + gx * gx + gy * gy)));
    for (int k = 0; k < 3; ++k) v[i * 3 + k] = std::round(p[k] * unit * fine) / fine;
  });
  std::vector<uint32_t> t;
  for (const auto& f : sheet.t) t.insert(t.end(), {f[0], f[2], f[1]});  // (facing out of the car)
  return {{"v", v}, {"t", t}};
}

nlohmann::json glassOfEdge(const Mesh& mesh, double scale, const nlohmann::json& edge, int most) {
  const auto listOf = [](const nlohmann::json& l) {
    std::vector<Vec3> o;
    for (const auto& p : l) o.push_back({p[0].get<double>(), p[1].get<double>(), p[2].get<double>()});
    return o;
  };
  const Vec3 n{edge["normal"][0].get<double>(), edge["normal"][1].get<double>(), edge["normal"][2].get<double>()};
  const std::vector<Vec3> points = listOf(edge["clean"]["points"]);
  if (points.size() < 6) return glassOver(mesh, scale, listOf(edge["loop"]), n, 0.1, most);
  std::vector<uint8_t> corners(points.size());
  for (size_t i = 0; i < corners.size(); ++i) corners[i] = i % 2 == 0;
  return glassOver(mesh, scale, drawnOutline(points, corners, edge["clean"]["rounds"].get<std::vector<double>>(), 0.25 / scale), n, 0.1, most);
}

QueryOut windowGlass(const Mesh& mesh, const nlohmann::json& params) {
  QueryOut q;
  const double scale = glassScale(mesh);
  const nlohmann::json& list = params.at("outlines");
  std::vector<nlohmann::json> out(list.size());
  parallelFor(size_t(0), out.size(), [&](size_t i) {
    const nlohmann::json& o = list[i];
    std::vector<Vec3> points;
    for (const auto& p : o.at("points")) points.push_back({p.at(0).get<double>(), p.at(1).get<double>(), p.at(2).get<double>()});
    std::vector<uint8_t> corners;
    if (o.contains("corners") && o["corners"].is_array())
      for (const auto& c : o["corners"]) corners.push_back(c.get<bool>());
    std::vector<double> rounds;
    if (o.contains("rounds") && o["rounds"].is_array())
      for (const auto& r : o["rounds"]) rounds.push_back(r.is_number() ? r.get<double>() : 0);
    const auto& n = o.at("normal");
    out[i] = glassOver(mesh, scale, drawnOutline(points, corners, rounds, 0.25 / scale), {n.at(0).get<double>(), n.at(1).get<double>(), n.at(2).get<double>()});
    out[i]["id"] = o.value("id", std::string());
  });
  q.value = {{"glass", out}};
  return q;
}

}  // namespace anvil
