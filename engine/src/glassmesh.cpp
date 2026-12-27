// Height maps, plans and skins: see glassmesh.h.
#include "glassmesh.h"

#include <algorithm>
#include <cmath>
#include <map>
#include <numeric>
#include <random>
#include <unordered_map>

#include <tbb/parallel_for.h>

#include "intersect.h"
#undef near
#undef far

namespace anvil::glass {

using manifold::CrossSection;
using manifold::Manifold;
using manifold::MeshGL64;
using manifold::Polygons;
using manifold::SimplePolygon;
using manifold::vec2;

size_t Grid::cell(double px, double py) const {
  return at(std::clamp(int(std::lround((px - x0) / g)), 0, nx - 1), std::clamp(int(std::lround((py - y0) / g)), 0, ny - 1));
}

double sample(const Grid& g, const Heights& v, double x, double y) {
  const double fx = std::clamp((x - g.x0) / g.g, 0.0, g.nx - 1.001), fy = std::clamp((y - g.y0) / g.g, 0.0, g.ny - 1.001);
  const int i = int(fx), j = int(fy);
  const double a = fx - i, b = fy - j;
  const float* q = &v[g.at(i, j)];
  return (q[0] * (1 - a) + q[1] * a) * (1 - b) + (q[g.nx] * (1 - a) + q[g.nx + 1] * a) * b;
}

Heights rollUnder(const Grid& g, const Heights& v, double r) {
  Heights from(v.size()), out(v.size(), kFar);
  for (size_t c = 0; c < v.size(); ++c) from[c] = there(v[c]) ? v[c] : kFar;
  const int n = int(r / g.g + 1e-9);
  tbb::parallel_for(0, g.ny, [&](int j) {
    float* m = &out[size_t(j) * g.nx];
    for (int dj = -n; dj <= n; ++dj) {
      if (j + dj < 0 || j + dj >= g.ny) continue;
      const float* row = &from[size_t(j + dj) * g.nx];
      for (int di = -n; di <= n; ++di) {
        const double q = r * r - (di * di + dj * dj) * g.g * g.g;
        if (q < -1e-12) continue;
        const float by = (float)std::sqrt(std::max(0.0, q));
        const int a = std::max(0, -di), b = std::min(g.nx, g.nx - di);
        const float* f = row + di;
        for (int i = a; i < b; ++i) {
          const float z = f[i] - by;
          m[i] = z < m[i] ? z : m[i];
        }
      }
    }
    for (int i = 0; i < g.nx; ++i)
      if (m[i] > 1e8f) m[i] = kFar;
  });
  return out;
}

Heights rollOver(const Grid& g, const Heights& v, double r) {
  Heights t(v.size());
  for (size_t c = 0; c < v.size(); ++c) t[c] = there(v[c]) ? -v[c] : kFar;
  t = rollUnder(g, t, r);
  for (float& z : t) z = there(z) ? -z : -kFar;
  return t;
}

// Exact, by columns and then rows (Felzenszwalb and Huttenlocher), remembering which cell.
Heights distanceTo(const Grid& g, const Mask& to, std::vector<uint32_t>* from) {
  const int nx = g.nx, ny = g.ny;
  constexpr float none = 1e12f;
  std::vector<float> col(to.size());
  std::vector<int> who(to.size(), -1);
  tbb::parallel_for(0, nx, [&](int i) {
    int last = -1;
    for (int j = 0; j < ny; ++j) {
      if (to[g.at(i, j)]) last = j;
      who[g.at(i, j)] = last;
    }
    last = -1;
    for (int j = ny - 1; j >= 0; --j) {
      if (to[g.at(i, j)]) last = j;
      int& w = who[g.at(i, j)];
      if (last >= 0 && (w < 0 || last - j < j - w)) w = last;
      col[g.at(i, j)] = w < 0 ? none : float(w - j) * float(w - j);
    }
  });
  Heights out(to.size());
  if (from) from->assign(to.size(), 0);
  tbb::parallel_for(0, ny, [&](int j) {
    const float* f = &col[size_t(j) * nx];
    std::vector<int> v(nx);
    std::vector<double> z(nx + 1);
    int k = 0;
    v[0] = 0, z[0] = -1e30, z[1] = 1e30;
    const auto meet = [&](int a, int b) { return ((double(f[b]) + double(b) * b) - (double(f[a]) + double(a) * a)) / (2.0 * (b - a)); };
    for (int q = 1; q < nx; ++q) {
      double s = meet(v[k], q);
      while (k > 0 && s <= z[k]) s = meet(v[--k], q);
      v[++k] = q, z[k] = s, z[k + 1] = 1e30;
    }
    k = 0;
    for (int q = 0; q < nx; ++q) {
      while (z[k + 1] < q) ++k;
      const double d = double(q - v[k]) * (q - v[k]) + f[v[k]];
      out[g.at(q, j)] = d >= none / 2 ? kFar : float(std::sqrt(d) * g.g);
      if (from && d < none / 2) (*from)[g.at(q, j)] = uint32_t(g.at(v[k], who[g.at(v[k], j)]));
    }
  });
  return out;
}

void soften(const Grid& g, Heights& v, double sigma) {
  const int n = std::max(1, int(std::ceil(3 * sigma / g.g)));
  std::vector<float> w(n + 1);
  float sum = 0;
  for (int k = 0; k <= n; ++k) w[k] = (float)std::exp(-0.5 * (k * g.g / sigma) * (k * g.g / sigma)), sum += k ? 2 * w[k] : w[k];
  for (float& x : w) x /= sum;
  Heights o(v.size());
  tbb::parallel_for(0, g.ny, [&](int j) {
    for (int i = 0; i < g.nx; ++i) {
      float s = 0;
      for (int k = -n; k <= n; ++k) s += w[std::abs(k)] * v[g.at(std::clamp(i + k, 0, g.nx - 1), j)];
      o[g.at(i, j)] = s;
    }
  });
  tbb::parallel_for(0, g.ny, [&](int j) {
    float* to = &v[size_t(j) * g.nx];
    std::fill(to, to + g.nx, 0.f);
    for (int k = -n; k <= n; ++k) {
      const float* f = &o[size_t(std::clamp(j + k, 0, g.ny - 1)) * g.nx];
      const float by = w[std::abs(k)];
      for (int i = 0; i < g.nx; ++i) to[i] += by * f[i];
    }
  });
}

Heights signedDistance(const Grid& g, const Mask& in, double soft) {
  Mask out(in.size());
  for (size_t c = 0; c < in.size(); ++c) out[c] = !in[c];
  const Heights a = distanceTo(g, in), b = distanceTo(g, out);
  Heights s(in.size());
  const float far_ = float((g.nx + g.ny) * g.g);
  for (size_t c = 0; c < in.size(); ++c) s[c] = in[c] ? 0.5f * (float)g.g - std::min(b[c], far_) : std::min(a[c], far_) - 0.5f * (float)g.g;
  if (soft > 0) soften(g, s, soft);
  return s;
}

std::vector<int> pieces(const Grid& g, const Mask& in, std::vector<size_t>& sizes) {
  std::vector<int> of(in.size(), 0);
  std::vector<uint32_t> todo;
  sizes.clear();
  for (size_t s = 0; s < in.size(); ++s) {
    if (!in[s] || of[s]) continue;
    const int id = int(sizes.size()) + 1;
    size_t n = 0;
    of[s] = id, todo.assign(1, uint32_t(s));
    while (!todo.empty()) {
      const uint32_t c = todo.back();
      todo.pop_back(), ++n;
      const int i = int(c % g.nx), j = int(c / g.nx);
      const auto go = [&](size_t t) {
        if (in[t] && !of[t]) of[t] = id, todo.push_back(uint32_t(t));
      };
      if (i > 0) go(c - 1);
      if (i + 1 < g.nx) go(c + 1);
      if (j > 0) go(c - g.nx);
      if (j + 1 < g.ny) go(c + g.nx);
    }
    sizes.push_back(n);
  }
  return of;
}

void fillHoles(const Grid& g, Mask& in) {
  Mask out(in.size());
  for (size_t c = 0; c < in.size(); ++c) out[c] = !in[c];
  std::vector<size_t> sizes;
  const std::vector<int> of = pieces(g, out, sizes);
  std::vector<uint8_t> edge(sizes.size() + 1, 0);
  for (int i = 0; i < g.nx; ++i) edge[of[g.at(i, 0)]] = edge[of[g.at(i, g.ny - 1)]] = 1;
  for (int j = 0; j < g.ny; ++j) edge[of[g.at(0, j)]] = edge[of[g.at(g.nx - 1, j)]] = 1;
  for (size_t c = 0; c < in.size(); ++c)
    if (of[c] && !edge[of[c]]) in[c] = 1;
}

namespace {
double areaOf(const SimplePolygon& r) {
  double a = 0;
  for (size_t i = 0; i < r.size(); ++i) a += r[i].x * r[(i + 1) % r.size()].y - r[(i + 1) % r.size()].x * r[i].y;
  return a / 2;
}
}  // namespace

Polygons contour(const Grid& g, const Heights& v, double level) {
  // Every crossed grid edge has one point; each square joins them in pairs, the inside at the left.
  const auto low = [&](int i, int j) { return v[g.at(i, j)] < level; };
  std::unordered_map<uint64_t, uint64_t> next;
  const auto H = [&](int i, int j) { return uint64_t(g.at(i, j)) * 2; };      // between (i, j) and (i + 1, j)
  const auto V = [&](int i, int j) { return uint64_t(g.at(i, j)) * 2 + 1; };  // between (i, j) and (i, j + 1)
  for (int j = 0; j + 1 < g.ny; ++j)
    for (int i = 0; i + 1 < g.nx; ++i) {
      const bool a = low(i, j), b = low(i + 1, j), c = low(i + 1, j + 1), d = low(i, j + 1);
      const int k = a + 2 * b + 4 * c + 8 * d;
      if (k == 0 || k == 15) continue;
      const uint64_t S = H(i, j), E = V(i + 1, j), N = H(i, j + 1), W = V(i, j);
      const auto run = [&](uint64_t p, uint64_t q) { next[p] = q; };
      switch (k) {
        case 1: run(S, W); break;
        case 2: run(E, S); break;
        case 3: run(E, W); break;
        case 4: run(N, E); break;
        case 5: run(S, W), run(N, E); break;
        case 6: run(N, S); break;
        case 7: run(N, W); break;
        case 8: run(W, N); break;
        case 9: run(S, N); break;
        case 10: run(E, S), run(W, N); break;
        case 11: run(E, N); break;
        case 12: run(W, E); break;
        case 13: run(S, E); break;
        case 14: run(W, S); break;
      }
    }
  const auto point = [&](uint64_t e) {
    const size_t c = size_t(e / 2);
    const int i = int(c % g.nx), j = int(c / g.nx);
    const float p = v[c], q = e & 1 ? v[c + g.nx] : v[c + 1];
    const double t = p == q ? 0.5 : std::clamp((level - p) / (double(q) - p), 0.0, 1.0);
    return e & 1 ? vec2{g.x(i), g.y(j) + t * g.g} : vec2{g.x(i) + t * g.g, g.y(j)};
  };
  SimplePolygon best;
  double most = 0;
  while (!next.empty()) {
    SimplePolygon r;
    uint64_t e = next.begin()->first;
    for (auto it = next.find(e); it != next.end(); it = next.find(e)) {
      r.push_back(point(e));
      e = it->second;
      next.erase(it);
    }
    const double a = std::fabs(areaOf(r));
    if (r.size() > 2 && a > most) most = a, best = std::move(r);
  }
  return best.empty() ? Polygons{} : ccw(best);
}

CrossSection filled(const CrossSection& c) {
  Polygons outer;
  for (const SimplePolygon& r : c.ToPolygons())
    if (areaOf(r) > 0) outer.push_back(r);
  return CrossSection(outer);
}

CrossSection largest(const CrossSection& c) {
  CrossSection best;
  for (const CrossSection& p : c.Decompose())
    if (p.Area() > best.Area()) best = p;
  return filled(best);
}

double lengthOf(const SimplePolygon& r) {
  double l = 0;
  for (size_t i = 0; i < r.size(); ++i) l += std::hypot(r[(i + 1) % r.size()].x - r[i].x, r[(i + 1) % r.size()].y - r[i].y);
  return l;
}

SimplePolygon spaced(const SimplePolygon& r, double step) {
  SimplePolygon out;
  for (size_t i = 0; i < r.size(); ++i) {
    const vec2 a = r[i], b = r[(i + 1) % r.size()];
    const int n = std::max(1, (int)std::ceil(std::hypot(b.x - a.x, b.y - a.y) / step - 1e-9));
    for (int k = 0; k < n; ++k) out.push_back(a + (b - a) * (double(k) / n));
  }
  return out;
}

std::vector<vec2> along(const SimplePolygon& r, int n) {
  std::vector<vec2> out;
  const double len = lengthOf(r);
  double done = 0;
  for (size_t i = 0; i < r.size() && (int)out.size() < n; ++i) {
    const vec2 a = r[i], b = r[(i + 1) % r.size()];
    const double l = std::hypot(b.x - a.x, b.y - a.y);
    while ((int)out.size() < n && l > 0 && len * out.size() / n < done + l) out.push_back(a + (b - a) * ((len * out.size() / n - done) / l));
    done += l;
  }
  return out;
}

// ------------------------------------------------------------ the plan
namespace {
// A Delaunay triangulation that keeps to given lines. Corners lie on a fine square grid, so
// which side of a line one lies on is exact; only which diagonal is nicer is rounded.
class Net {
 public:
  using I = int64_t;
  struct Tri {
    int v[3], n[3];  // n[k]: the neighbour across the edge opposite corner k
    uint8_t line[3];
  };
  std::vector<std::array<I, 2>> p;
  std::vector<Tri> t;
  std::vector<int> at;  // a triangle at each corner

  Net(I lo0, I lo1, I hi0, I hi1) {
    const I m = std::max(hi0 - lo0, hi1 - lo1) + 1000;
    p = {{lo0 - m, lo1 - m}, {hi0 + m, lo1 - m}, {hi0 + m, hi1 + m}, {lo0 - m, hi1 + m}};
    t = {{{0, 1, 2}, {-1, 1, -1}, {0, 0, 0}}, {{0, 2, 3}, {-1, -1, 0}, {0, 0, 0}}};
    at = {0, 0, 0, 1};
  }

  // (within 2^24 of each other: the products stay exact)
  I side(int a, int b, int c) const { return (p[b][0] - p[a][0]) * (p[c][1] - p[a][1]) - (p[b][1] - p[a][1]) * (p[c][0] - p[a][0]); }

  int add(I x, I y) {
    const int v = (int)p.size();
    p.push_back({x, y});
    int f = last_;
    for (int guard = 0;; ++guard) {
      const Tri& q = t[f];
      int out = -1;
      for (int s = 0; s < 3 && out < 0; ++s) {
        const int k = (s + guard) % 3;
        if (side(q.v[(k + 1) % 3], q.v[(k + 2) % 3], v) < 0) out = k;
      }
      if (out < 0) break;
      f = q.n[out];
    }
    last_ = f;
    int on = -1;
    for (int k = 0; k < 3; ++k) {
      const int a = t[f].v[k];
      if (p[a][0] == x && p[a][1] == y) {
        p.pop_back();
        return a;
      }
      if (side(t[f].v[(k + 1) % 3], t[f].v[(k + 2) % 3], v) == 0) on = k;
    }
    at.push_back(f);
    if (on < 0) {
      const Tri q = t[f];
      const int b = (int)t.size(), c = b + 1;
      t.push_back({}), t.push_back({});
      put(f, {q.v[0], q.v[1], v}, {b, c, q.n[2]}, {0, 0, q.line[2]});
      put(b, {q.v[1], q.v[2], v}, {c, f, q.n[0]}, {0, 0, q.line[0]});
      put(c, {q.v[2], q.v[0], v}, {f, b, q.n[1]}, {0, 0, q.line[1]});
      settle(f, 2), settle(b, 2), settle(c, 2);
    } else {
      // On an edge: both its triangles are halved.
      const int o = t[f].n[on];
      const Tri q = t[f], r = t[o];
      const int e = across(o, f);
      const int a = q.v[on], b = q.v[(on + 1) % 3], c = q.v[(on + 2) % 3], d = r.v[e];
      const int f2 = (int)t.size(), o2 = f2 + 1;
      t.push_back({}), t.push_back({});
      const uint8_t l = q.line[on];
      put(f, {a, b, v}, {o2, f2, q.n[(on + 2) % 3]}, {l, 0, q.line[(on + 2) % 3]});
      put(f2, {c, a, v}, {f, o, q.n[(on + 1) % 3]}, {0, l, q.line[(on + 1) % 3]});
      put(o, {d, c, v}, {f2, o2, r.n[(e + 2) % 3]}, {l, 0, r.line[(e + 2) % 3]});
      put(o2, {b, d, v}, {o, f, r.n[(e + 1) % 3]}, {0, l, r.line[(e + 1) % 3]});
      settle(f, 2), settle(f2, 2), settle(o, 2), settle(o2, 2);
    }
    return v;
  }

  // The edge a-b, by turning the edges it crosses.
  void line(int a, int b, uint8_t mark) {
    for (int guard = 0; a != b && guard < 10000; ++guard) {
      // The triangle at a that a-b runs into.
      int f = at[a], k = corner(f, a), end = -1;
      const int first = f;
      bool found = false;
      do {
        const int c = t[f].v[(k + 1) % 3], d = t[f].v[(k + 2) % 3];
        for (const int q : {c, d})
          if (q == b || (side(a, b, q) == 0 && ahead(a, b, q))) end = q;
        if (end >= 0) break;
        if (side(a, b, c) < 0 && side(a, b, d) > 0) {
          found = true;
          break;
        }
        f = t[f].n[(k + 1) % 3];
        if (f < 0) break;
        k = corner(f, a);
      } while (f != first);
      if (end >= 0) {
        mark_(a, end, mark);
        a = end;
        continue;
      }
      if (!found) return;
      std::vector<std::array<int, 2>> cross;
      int stop = b;
      int c = t[f].v[(k + 1) % 3], d = t[f].v[(k + 2) % 3];
      for (int go = f;;) {
        cross.push_back({c, d});
        const int o = neighbour(go, c, d);
        const int e = t[o].v[across(o, go)];
        if (e == b) break;
        const I s = side(a, b, e);
        if (s == 0) {
          stop = e;
          break;
        }
        (s < 0 ? c : d) = e;
        go = o;
      }
      for (size_t i = 0, tries = 0; i < cross.size() && tries < 200000; ++i, ++tries) {
        const auto [u, w] = cross[i];
        int g1 = -1;
        if (!edgeAt(u, w, g1)) continue;
        const int m = corner3(g1, u, w), g2 = t[g1].n[m], n = across(g2, g1), x = t[g1].v[m], y = t[g2].v[n];
        const I s1 = side(x, y, u), s2 = side(x, y, w);
        if ((s1 < 0) == (s2 < 0) || s1 == 0 || s2 == 0) {  // (no convex quad yet: later)
          cross.push_back({u, w});
          continue;
        }
        turn(g1, m, g2, n);
        if (x == a || y == a || x == stop || y == stop) continue;
        if ((side(a, stop, x) < 0) != (side(a, stop, y) < 0)) cross.push_back({x, y});
      }
      mark_(a, stop, mark);
      a = stop;
    }
  }

 private:
  int last_ = 0;
  void put(int f, std::array<int, 3> v, std::array<int, 3> n, std::array<uint8_t, 3> l) {
    Tri& q = t[f];
    for (int k = 0; k < 3; ++k) q.v[k] = v[k], q.n[k] = n[k], q.line[k] = l[k], at[v[k]] = f;
    // (the outer neighbour looks back at this one now)
    for (int k = 0; k < 3; ++k) {
      if (n[k] < 0) continue;
      Tri& o = t[n[k]];
      const int a = v[(k + 1) % 3], b = v[(k + 2) % 3];
      for (int m = 0; m < 3; ++m)
        if (o.v[(m + 1) % 3] == b && o.v[(m + 2) % 3] == a) o.n[m] = f;
    }
  }
  int corner(int f, int v) const { return t[f].v[0] == v ? 0 : t[f].v[1] == v ? 1 : 2; }
  int corner3(int f, int u, int w) const {
    for (int k = 0; k < 3; ++k)
      if (t[f].v[k] != u && t[f].v[k] != w) return k;
    return 0;
  }
  int across(int o, int f) const { return t[o].n[0] == f ? 0 : t[o].n[1] == f ? 1 : 2; }
  int neighbour(int f, int u, int w) const { return t[f].n[corner3(f, u, w)]; }
  bool ahead(int a, int b, int q) const { return (p[q][0] - p[a][0]) * (p[b][0] - p[a][0]) + (p[q][1] - p[a][1]) * (p[b][1] - p[a][1]) > 0; }
  bool edgeAt(int u, int w, int& f) const {
    const int first = at[u];
    for (int dir = 0; dir < 2; ++dir) {
      f = first;
      do {
        const int k = corner(f, u);
        if (t[f].v[(k + 1) % 3] == w || t[f].v[(k + 2) % 3] == w) return true;
        f = t[f].n[(k + 1 + dir) % 3];
      } while (f >= 0 && f != first);
    }
    return false;
  }
  void mark_(int a, int b, uint8_t mark) {
    int f;
    if (!edgeAt(a, b, f)) return;
    const int k = corner3(f, a, b), o = t[f].n[k];
    t[f].line[k] = std::max(t[f].line[k], mark);
    if (o >= 0) {
      const int m = across(o, f);
      t[o].line[m] = std::max(t[o].line[m], mark);
    }
  }
  void turn(int f, int k, int o, int e) {
    const Tri q = t[f], r = t[o];
    const int a = q.v[k], b = q.v[(k + 1) % 3], c = q.v[(k + 2) % 3], d = r.v[e];
    put(f, {a, b, d}, {r.n[(e + 1) % 3], o, q.n[(k + 2) % 3]}, {r.line[(e + 1) % 3], 0, q.line[(k + 2) % 3]});
    put(o, {a, d, c}, {r.n[(e + 2) % 3], q.n[(k + 1) % 3], f}, {r.line[(e + 2) % 3], q.line[(k + 1) % 3], 0});
  }
  // Is d inside the circle through a, b, c (anticlockwise)?
  bool inside(int a, int b, int c, int d) const {
    const double ax = double(p[a][0] - p[d][0]), ay = double(p[a][1] - p[d][1]), bx = double(p[b][0] - p[d][0]), by = double(p[b][1] - p[d][1]), cx = double(p[c][0] - p[d][0]), cy = double(p[c][1] - p[d][1]);
    const double A = ax * ax + ay * ay, B = bx * bx + by * by, C = cx * cx + cy * cy;
    const double det = A * (bx * cy - by * cx) - B * (ax * cy - ay * cx) + C * (ax * by - ay * bx);
    return det > 1e-9 * (A + B + C) * (std::fabs(bx * cy) + std::fabs(ax * cy) + std::fabs(ax * by) + 1);
  }
  void settle(int f0, int k0) {
    std::vector<std::array<int, 2>> todo{{t[f0].v[(k0 + 1) % 3], t[f0].v[(k0 + 2) % 3]}};
    const int v = t[f0].v[k0];
    for (size_t i = 0; i < todo.size() && i < 100000; ++i) {
      int f;
      if (!edgeAt(todo[i][0], todo[i][1], f)) continue;
      int k = corner3(f, todo[i][0], todo[i][1]);
      if (t[f].v[k] != v) {
        const int o = t[f].n[k];
        if (o < 0) continue;
        k = across(o, f), f = o;
        if (t[f].v[k] != v) continue;
      }
      const int o = t[f].n[k];
      if (o < 0 || t[f].line[k]) continue;
      const int e = across(o, f), d = t[o].v[e], b = t[f].v[(k + 1) % 3], c = t[f].v[(k + 2) % 3];
      if (!inside(v, b, c, d)) continue;
      if (side(v, b, d) <= 0 || side(v, d, c) <= 0) continue;
      turn(f, k, o, e);
      todo.push_back({b, d}), todo.push_back({d, c});
    }
  }
};
constexpr double kFine = 16384;  // steps in a millimetre
}  // namespace

Plan planOf(const SimplePolygon& ring, const std::vector<SimplePolygon>& lines, const std::vector<vec2>& points) {
  std::vector<vec2> all(ring.begin(), ring.end());
  for (const auto& l : lines) all.insert(all.end(), l.begin(), l.end());
  all.insert(all.end(), points.begin(), points.end());
  Plan out;
  if (ring.size() < 3) return out;
  double lo[2] = {1e30, 1e30}, hi[2] = {-1e30, -1e30};
  for (const vec2& q : all) lo[0] = std::min(lo[0], q.x), lo[1] = std::min(lo[1], q.y), hi[0] = std::max(hi[0], q.x), hi[1] = std::max(hi[1], q.y);
  const double mx = (lo[0] + hi[0]) / 2, my = (lo[1] + hi[1]) / 2;
  const auto fine = [&](double v, double m) { return int64_t(std::llround((v - m) * kFine)); };
  Net net(fine(lo[0], mx), fine(lo[1], my), fine(hi[0], mx), fine(hi[1], my));
  // In order along a winding line over the plan, so each is found next to the one before.
  std::vector<uint32_t> order(all.size());
  std::iota(order.begin(), order.end(), 0u);
  const double w = std::max(0.2, std::sqrt((hi[0] - lo[0]) * (hi[1] - lo[1]) / std::max<size_t>(1, all.size() / 4)));
  std::vector<int64_t> key(all.size());
  for (size_t i = 0; i < all.size(); ++i) {
    const int64_t c = int64_t((all[i].x - lo[0]) / w), r = int64_t((all[i].y - lo[1]) / w);
    key[i] = (r << 32) + (r & 1 ? 0x7fffffff - c : c);
  }
  std::stable_sort(order.begin(), order.end(), [&](uint32_t a, uint32_t b) { return key[a] < key[b]; });
  std::vector<int> id(all.size());
  for (const uint32_t i : order) id[i] = net.add(fine(all[i].x, mx), fine(all[i].y, my));
  size_t from = 0;
  for (size_t l = 0; l <= lines.size(); ++l) {
    const size_t n = l ? lines[l - 1].size() : ring.size();
    for (size_t i = 0; i < n; ++i) net.line(id[from + i], id[from + (i + 1) % n], l ? 1 : 2);
    from += n;
  }
  // Outside is what is reached from the far corners without crossing the ring.
  std::vector<uint8_t> off(net.t.size(), 0);
  std::vector<int> todo;
  for (size_t f = 0; f < net.t.size(); ++f)
    for (int k = 0; k < 3; ++k)
      if (net.t[f].v[k] < 4 && !off[f]) off[f] = 1, todo.push_back(int(f));
  while (!todo.empty()) {
    const int f = todo.back();
    todo.pop_back();
    for (int k = 0; k < 3; ++k)
      if (const int n = net.t[f].n[k]; n >= 0 && net.t[f].line[k] != 2 && !off[n]) off[n] = 1, todo.push_back(n);
  }
  std::vector<uint32_t> given(net.p.size(), UINT32_MAX);
  for (size_t i = 0; i < id.size(); ++i) given[id[i]] = std::min(given[id[i]], uint32_t(i));
  std::vector<uint32_t> place(net.p.size(), UINT32_MAX);
  for (size_t f = 0; f < net.t.size(); ++f) {
    if (off[f]) continue;
    std::array<uint32_t, 3> q;
    for (int k = 0; k < 3; ++k) {
      uint32_t& at = place[net.t[f].v[k]];
      if (at == UINT32_MAX) at = uint32_t(out.p.size()), out.p.push_back({net.p[net.t[f].v[k]][0] / kFine + mx, net.p[net.t[f].v[k]][1] / kFine + my}), out.from.push_back(given[net.t[f].v[k]]);
      q[k] = at;
    }
    out.t.push_back(q);
    for (int k = 0; k < 3; ++k)
      if (const int n = net.t[f].n[k]; n < 0 || off[n]) out.border.push_back({q[(k + 1) % 3], q[(k + 2) % 3]});
  }
  return out;
}

std::vector<vec2> detail(const Grid& g, const Heights& v, const std::function<bool(double, double)>& in, double tol, int most) {
  std::vector<std::vector<vec2>> rows((g.ny + most - 1) / most);
  tbb::parallel_for(size_t(0), rows.size(), [&](size_t r) {
    std::vector<uint64_t> got;
    const std::function<void(int, int, int)> look = [&](int i, int j, int n) {
      if (i >= g.nx - 1 || j >= g.ny - 1) return;
      const int a = std::min(i + n, g.nx - 1), b = std::min(j + n, g.ny - 1);
      bool split = false;
      if (n > 1) {
        const float z[4] = {v[g.at(i, j)], v[g.at(a, j)], v[g.at(i, b)], v[g.at(a, b)]};
        const double steep = std::max({std::fabs(z[1] - z[0]), std::fabs(z[2] - z[0]), std::fabs(z[3] - z[1]), std::fabs(z[3] - z[2])}) / (n * g.g), off = tol * std::sqrt(1 + steep * steep);
        for (int y = j; y <= b && !split; ++y)
          for (int x = i; x <= a; ++x) {
            const double s = double(x - i) / (a - i), t = double(y - j) / (b - j);
            const double flat = (1 - t) * ((1 - s) * z[0] + s * z[1]) + t * ((1 - s) * z[2] + s * z[3]);
            if (std::fabs(v[g.at(x, y)] - flat) > off) {
              split = true;
              break;
            }
          }
      }
      if (split) {
        const int h = n / 2;
        look(i, j, h), look(i + h, j, h), look(i, j + h, h), look(i + h, j + h, h);
        return;
      }
      for (const auto& [x, y] : {std::pair{i, j}, {a, j}, {i, b}, {a, b}}) got.push_back(g.at(x, y));
    };
    for (int i = 0; i < g.nx - 1; i += most) look(i, int(r) * most, most);
    std::sort(got.begin(), got.end());
    got.erase(std::unique(got.begin(), got.end()), got.end());
    for (const uint64_t c : got) {
      const double x = g.x(int(c % g.nx)), y = g.y(int(c / g.nx));
      if (in(x, y)) rows[r].push_back({x, y});
    }
  });
  std::vector<vec2> out;
  for (const auto& r : rows) out.insert(out.end(), r.begin(), r.end());
  return out;
}

Manifold skin(const Plan& plan, const std::vector<V3>& front, const std::vector<V3>& back) {
  MeshGL64 m;
  m.numProp = 3;
  const uint64_t n = plan.p.size();
  m.vertProperties.reserve(n * 6);
  for (const auto* side : {&front, &back})
    for (const V3& q : *side) m.vertProperties.insert(m.vertProperties.end(), q.begin(), q.end());
  for (const auto& t : plan.t) m.triVerts.insert(m.triVerts.end(), {t[0], t[1], t[2], t[0] + n, t[2] + n, t[1] + n});
  for (const auto& e : plan.border) m.triVerts.insert(m.triVerts.end(), {e[0], e[1] + n, e[1], e[0], e[0] + n, e[1] + n});
  return Manifold(m);
}

// ------------------------------------------------------------ in and out
Manifold solidOf(const Mesh& mesh) {
  MeshGL64 gl;
  gl.numProp = 3;
  gl.vertProperties.assign(mesh.pos.begin(), mesh.pos.end());
  gl.triVerts.assign(mesh.idx.begin(), mesh.idx.end());
  gl = gl.Merge();
  Manifold m(gl);
  return m.Status() == Manifold::Error::NoError && m.Volume() > 0 ? m : Manifold();
}

Manifold placed(const Manifold& m, const Frame& fr) {
  manifold::mat3x4 T;
  for (int k = 0; k < 3; ++k) T[0][k] = fr.u[k], T[1][k] = fr.v[k], T[2][k] = fr.w[k], T[3][k] = fr.o[k];
  return m.Transform(T);
}

Mesh meshOf(const Manifold& solid, size_t* crossing) {
  Mesh out;
  if (crossing) *crossing = 0;
  if (solid.IsEmpty()) return out;
  const MeshGL64 g = solid.GetMeshGL64();
  std::vector<uint32_t> up(g.NumVert());
  std::iota(up.begin(), up.end(), 0u);
  const auto root = [&](uint32_t v) {
    while (up[v] != v) v = up[v] = up[up[v]];
    return v;
  };
  for (size_t t = 0; t < g.triVerts.size(); t += 3) up[root((uint32_t)g.triVerts[t])] = root((uint32_t)g.triVerts[t + 1]), up[root((uint32_t)g.triVerts[t + 1])] = root((uint32_t)g.triVerts[t + 2]);
  std::vector<uint32_t> count(up.size(), 0), place(up.size(), UINT32_MAX);
  for (size_t t = 0; t < g.triVerts.size(); t += 3) ++count[root((uint32_t)g.triVerts[t])];
  const uint32_t main = uint32_t(std::max_element(count.begin(), count.end()) - count.begin());
  for (size_t t = 0; t < g.triVerts.size(); t += 3) {
    if (root((uint32_t)g.triVerts[t]) != main) continue;
    for (int k = 0; k < 3; ++k) {
      const uint32_t v = (uint32_t)g.triVerts[t + k];
      if (place[v] == UINT32_MAX) {
        place[v] = uint32_t(out.pos.size() / 3);
        for (int c = 0; c < 3; ++c) out.pos.push_back((float)g.vertProperties[size_t(v) * g.numProp + c]);
      }
      out.idx.push_back(place[v]);
    }
  }
  // Rounded to the mesh's own precision a hairline can fold over its neighbour: a nudge of a thousandth or less parts them.
  const auto wrong = [](const Mesh& m) {
    std::vector<uint32_t> faces;
    const std::vector<uint8_t> hit = crossingTriangles(m.pos, m.idx);
    for (size_t f = 0; f < hit.size(); ++f)
      if (hit[f]) faces.push_back(uint32_t(f));
    return faces;
  };
  std::vector<uint32_t> faces = wrong(out);
  std::mt19937 dice(7);
  for (int turn = 0; turn < 24 && !faces.empty(); ++turn) {
    Mesh trial = out;
    const double by = std::array{5e-4, 5e-5, 1e-3, 2e-3}[turn % 4];
    for (const uint32_t f : faces)
      for (int k = 0; k < 9; ++k) trial.pos[size_t(out.idx[size_t(f) * 3 + k / 3]) * 3 + k % 3] += float((double(dice()) / 2147483648.0 - 1) * by);
    std::vector<uint32_t> now = wrong(trial);
    if (now.size() < faces.size()) out = std::move(trial), faces = std::move(now);
  }
  if (crossing) *crossing = faces.size();
  return out;
}

Polygons sliceOf(const Mesh& mesh, const V3& o, const V3& u, const V3& v, size_t* open) {
  const V3 n{u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]};
  std::vector<float> d(mesh.vertexCount());
  tbb::parallel_for(size_t(0), d.size(), [&](size_t i) {
    const float* p = &mesh.pos[i * 3];
    const double q = (p[0] - o[0]) * n[0] + (p[1] - o[1]) * n[1] + (p[2] - o[2]) * n[2];
    d[i] = q == 0 ? 1e-7f : (float)q;  // (a corner in the plane counts as above it)
  });
  // Corners at the same place are one: a split mesh is closed too.
  std::unordered_map<uint64_t, uint64_t> next;
  struct Key {
    float p[6];
    bool operator<(const Key& k) const { return std::lexicographical_compare(p, p + 6, k.p, k.p + 6); }
  };
  std::map<Key, uint64_t> names;
  std::vector<vec2> pts;
  const auto name = [&](uint32_t a, uint32_t b) {
    const float *p = &mesh.pos[size_t(a) * 3], *q = &mesh.pos[size_t(b) * 3];
    double t = d[a] / (double(d[a]) - d[b]);
    if (std::lexicographical_compare(q, q + 3, p, p + 3)) std::swap(p, q), t = 1 - t;
    const Key k{{p[0], p[1], p[2], q[0], q[1], q[2]}};
    const auto [it, fresh] = names.try_emplace(k, pts.size());
    if (fresh) {
      V3 r;
      for (int c = 0; c < 3; ++c) r[c] = p[c] + t * (double(q[c]) - p[c]) - o[c];
      pts.push_back({r[0] * u[0] + r[1] * u[1] + r[2] * u[2], r[0] * v[0] + r[1] * v[1] + r[2] * v[2]});
    }
    return it->second;
  };
  std::unordered_multimap<uint64_t, uint64_t> run;
  for (size_t f = 0; f < mesh.idx.size(); f += 3) {
    const uint32_t* t = &mesh.idx[f];
    const int up = (d[t[0]] > 0) + 2 * (d[t[1]] > 0) + 4 * (d[t[2]] > 0);
    if (up == 0 || up == 7) continue;
    // The one corner on its own side; the body lies at the left of the line.
    const int k = up == 1 || up == 6 ? 0 : up == 2 || up == 5 ? 1 : 2;
    const uint64_t a = name(t[k], t[(k + 1) % 3]), b = name(t[k], t[(k + 2) % 3]);
    if (up == 1 || up == 2 || up == 4) run.emplace(b, a);
    else run.emplace(a, b);
  }
  Polygons out;
  size_t ends = 0;
  while (!run.empty()) {
    SimplePolygon r;
    const uint64_t first = run.begin()->first;
    uint64_t e = first;
    for (auto it = run.find(e); it != run.end(); it = run.find(e)) {
      r.push_back(pts[e]);
      e = it->second;
      run.erase(it);
      if (e == first) break;
    }
    if (e != first) ++ends;
    if (r.size() > 2) out.push_back(std::move(r));
  }
  if (open) *open = ends;
  return out;
}

}  // namespace anvil::glass
