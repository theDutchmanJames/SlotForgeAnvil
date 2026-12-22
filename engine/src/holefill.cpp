#include "holefill.h"

#include <algorithm>
#include <cmath>
#include <tuple>
#include <unordered_map>
#include <unordered_set>

namespace anvil {

namespace {

using V3 = std::array<double, 3>;
V3 sub(const V3& a, const V3& b) { return {a[0] - b[0], a[1] - b[1], a[2] - b[2]}; }
V3 cross(const V3& a, const V3& b) { return {a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]}; }
double dot(const V3& a, const V3& b) { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; }
double len(const V3& a) { return std::sqrt(dot(a, a)); }
constexpr double kPi = 3.141592653589793;

// The angle between two triangles' facings (0: flat). A missing facing counts as flat.
double bend(const V3& n1, const V3& n2) {
  const double l = len(n1) * len(n2);
  if (!(l > 0)) return 0;
  return std::acos(std::max(-1.0, std::min(1.0, dot(n1, n2) / l)));
}

}  // namespace

HoleOptions holeOptions(const std::string& shape, const std::string& density) {
  HoleOptions o;
  o.shape = shape == "flat" ? HoleOptions::Shape::Flat : shape == "soft" ? HoleOptions::Shape::Soft : HoleOptions::Shape::Smooth;
  o.density = density == "coarse" ? 1.7 : density == "fine" ? 0.6 : 1.0;
  return o;
}

HoleFiller::HoleFiller(std::vector<double>& pos, std::vector<uint32_t>& idx) : pos_(pos), idx_(idx) {
  vf_.resize(pos.size() / 3);
  for (size_t f = 0; f < idx.size() / 3; ++f)
    for (int k = 0; k < 3; ++k) vf_[idx[f * 3 + k]].push_back((uint32_t)f);
}

void HoleFiller::addFace(uint32_t a, uint32_t b, uint32_t c) {
  const uint32_t f = (uint32_t)(idx_.size() / 3);
  idx_.insert(idx_.end(), {a, b, c});
  for (uint32_t v : {a, b, c}) {
    if (v >= vf_.size()) vf_.resize(size_t(v) + 1);
    vf_[v].push_back(f);
  }
}

std::vector<uint32_t> HoleFiller::neighbours(uint32_t v) const {
  std::vector<uint32_t> out;
  if (v >= vf_.size()) return out;
  for (uint32_t f : vf_[v])
    for (int k = 0; k < 3; ++k) {
      const uint32_t w = idx_[size_t(f) * 3 + k];
      if (w != v && std::find(out.begin(), out.end(), w) == out.end()) out.push_back(w);
    }
  return out;
}

size_t HoleFiller::fill(const std::vector<uint32_t>& outline, const HoleOptions& opts) {
  // An outline that touches itself at a corner (a figure 8) is two holes: each
  // part closed on its own, so no triangle reaches across the pinch.
  {
    std::unordered_map<uint32_t, size_t> at;
    std::vector<uint32_t> walk;
    std::vector<std::vector<uint32_t>> parts;
    for (uint32_t v : outline) {
      auto it = at.find(v);
      if (it != at.end()) {
        parts.emplace_back(walk.begin() + it->second, walk.end());
        for (size_t k = it->second; k < walk.size(); ++k) at.erase(walk[k]);
        walk.resize(it->second);
      }
      at[v] = walk.size();
      walk.push_back(v);
    }
    if (!parts.empty()) {
      parts.push_back(walk);
      size_t added = 0;
      for (const auto& p : parts)
        if (p.size() >= 3) added += fill(p, opts);
      return added;
    }
  }
  const std::vector<uint32_t>& loop = outline;
  const size_t n = loop.size();
  if (n < 3) return 0;
  // The facing of the surface on the far side of each rim edge (loop[k] -> loop[k+1]).
  std::vector<V3> rimN(n, V3{0, 0, 0});
  for (size_t k = 0; k < n; ++k) {
    const uint32_t a = loop[k], b = loop[(k + 1) % n];
    if (b >= vf_.size()) continue;
    for (uint32_t f : vf_[b]) {
      const uint32_t* t = &idx_[size_t(f) * 3];
      for (int c = 0; c < 3; ++c)
        if (t[c] == b && t[(c + 1) % 3] == a) rimN[k] = cross(sub(P(t[1]), P(t[0])), sub(P(t[2]), P(t[0])));
    }
  }
  const auto normal = [&](uint32_t a, uint32_t b, uint32_t c) { return cross(sub(P(b), P(a)), sub(P(c), P(a))); };

  // 1. The triangulation that bends least, then has the least area (Liepa's weights).
  std::vector<std::array<uint32_t, 3>> faces;
  if (n <= 400) {
    std::vector<double> A(n * n, 0), Ar(n * n, 0);
    std::vector<int32_t> pick(n * n, -1);
    const auto at = [n](size_t i, size_t j) { return i * n + j; };
    const auto edgeNormal = [&](size_t i, size_t j) -> V3 {  // the facing across edge (i, j), j > i
      if (j == i + 1) return rimN[i];
      const int32_t m = pick[at(i, j)];
      return m < 0 ? V3{0, 0, 0} : normal(loop[i], loop[m], loop[j]);
    };
    // A diagonal that is already an edge of the surface (where the outline
    // nearly meets itself) would put a third triangle on that edge: not allowed.
    std::vector<std::unordered_set<uint32_t>> nb(n);
    for (size_t k = 0; k < n; ++k) {
      const auto list = neighbours(loop[k]);
      nb[k].insert(list.begin(), list.end());
    }
    const auto taken = [&](size_t i, size_t j) { return !(i == 0 && j == n - 1) && nb[i].count(loop[j]); };
    bool strict = true;
  triangulate:
    for (size_t gap = 2; gap < n; ++gap)
      for (size_t i = 0; i + gap < n; ++i) {
        const size_t j = i + gap;
        double bestA = INFINITY, bestAr = INFINITY;
        int32_t best = -1;
        if (strict && taken(i, j)) {
          A[at(i, j)] = INFINITY, Ar[at(i, j)] = INFINITY, pick[at(i, j)] = -1;
          continue;
        }
        for (size_t m = i + 1; m < j; ++m) {
          const V3 t = normal(loop[i], loop[m], loop[j]);
          double ang = std::max({bend(t, edgeNormal(i, m)), bend(t, edgeNormal(m, j)), A[at(i, m)], A[at(m, j)]});
          if (i == 0 && j == n - 1) ang = std::max(ang, bend(t, rimN[n - 1]));
          const double ar = Ar[at(i, m)] + Ar[at(m, j)] + len(t) / 2;
          if (!std::isfinite(ang) || !std::isfinite(ar)) continue;
          if (ang < bestA - 1e-9 || (std::fabs(ang - bestA) <= 1e-9 && ar < bestAr)) bestA = ang, bestAr = ar, best = (int32_t)m;
        }
        A[at(i, j)] = bestA, Ar[at(i, j)] = bestAr, pick[at(i, j)] = best;
      }
    if (strict && pick[at(0, n - 1)] < 0) {
      strict = false;  // no way round it: allow such diagonals after all
      goto triangulate;
    }
    std::vector<std::pair<size_t, size_t>> todo = {{0, n - 1}};
    while (!todo.empty()) {
      const auto [i, j] = todo.back();
      todo.pop_back();
      if (j < i + 2 || pick[at(i, j)] < 0) continue;
      const size_t m = (size_t)pick[at(i, j)];
      faces.push_back({loop[i], loop[m], loop[j]});
      todo.push_back({i, m});
      todo.push_back({m, j});
    }
  } else {
    // A very long outline: a fan from its middle; the steps below even it out.
    V3 c = {0, 0, 0};
    for (uint32_t v : loop) c = {c[0] + pos_[size_t(v) * 3], c[1] + pos_[size_t(v) * 3 + 1], c[2] + pos_[size_t(v) * 3 + 2]};
    const uint32_t id = (uint32_t)(pos_.size() / 3);
    pos_.insert(pos_.end(), {c[0] / n, c[1] / n, c[2] / n});
    for (size_t k = 0; k < n; ++k) faces.push_back({id, loop[k], loop[(k + 1) % n]});
  }
  const uint32_t firstNew = (uint32_t)(pos_.size() / 3) - (n > 400 ? 1 : 0);

  if (opts.shape != HoleOptions::Shape::Flat) {
    // 2. Triangles the size of the surroundings: split a triangle at its middle
    // while its corners lie further apart than the sizes there, then even out
    // its shapes by flipping edges.
    std::unordered_map<uint32_t, double> sigma;
    for (uint32_t v : loop) {
      double s = 0;
      int c = 0;
      for (uint32_t w : neighbours(v)) s += len(sub(P(w), P(v))), c++;
      sigma[v] = (c ? s / c : 0) * opts.density;
    }
    if (n > 400) {
      double s = 0;
      for (uint32_t v : loop) s += sigma[v];
      sigma[firstNew] = s / n;
    }
    const std::unordered_set<uint32_t> rim(loop.begin(), loop.end());
    const auto relax = [&]() {
      for (int pass = 0; pass < 12; ++pass) {
        std::unordered_map<uint64_t, std::vector<std::pair<size_t, int>>> edges;
        for (size_t i = 0; i < faces.size(); ++i)
          for (int k = 0; k < 3; ++k) {
            const uint32_t a = faces[i][k], b = faces[i][(k + 1) % 3];
            edges[a < b ? (uint64_t(a) << 32 | b) : (uint64_t(b) << 32 | a)].emplace_back(i, k);
          }
        int flipped = 0;
        std::unordered_set<size_t> dirty;
        for (auto& [key, list] : edges) {
          if (list.size() != 2) continue;
          const auto [i, ki] = list[0];
          const auto [j, kj] = list[1];
          if (dirty.count(i) || dirty.count(j)) continue;
          const auto fi = faces[i], fj = faces[j];
          const uint32_t a = fi[ki], b = fi[(ki + 1) % 3], c = fi[(ki + 2) % 3], d = fj[(kj + 2) % 3];
          if (fj[kj] != b || fj[(kj + 1) % 3] != a) continue;
          const auto angle = [&](uint32_t o, uint32_t x, uint32_t y) { return bend(sub(P(x), P(o)), sub(P(y), P(o))); };
          if (angle(c, a, b) + angle(d, a, b) <= kPi + 1e-9) continue;
          // The new edge must not exist already (on the surface or the patch).
          const auto nc = neighbours(c);
          if (std::find(nc.begin(), nc.end(), d) != nc.end()) continue;
          if (edges.count(c < d ? (uint64_t(c) << 32 | d) : (uint64_t(d) << 32 | c))) continue;
          const V3 n0 = normal(a, b, c), n1 = normal(c, a, d), n2 = normal(d, b, c);
          if (dot(n0, n1) <= 0 || dot(n0, n2) <= 0) continue;
          faces[i] = {c, a, d};
          faces[j] = {d, b, c};
          flipped++;
          dirty.insert(i), dirty.insert(j);
        }
        if (!flipped) break;
      }
    };
    relax();
    for (int round = 0; round < 40; ++round) {
      bool split = false;
      std::vector<std::array<uint32_t, 3>> next;
      next.reserve(faces.size() * 2);
      for (const auto& f : faces) {
        const V3 c = {(P(f[0])[0] + P(f[1])[0] + P(f[2])[0]) / 3, (P(f[0])[1] + P(f[1])[1] + P(f[2])[1]) / 3, (P(f[0])[2] + P(f[1])[2] + P(f[2])[2]) / 3};
        const double sc = (sigma[f[0]] + sigma[f[1]] + sigma[f[2]]) / 3;
        // Bigger than a triangle of the surroundings' edge length (with some
        // room), so the patch is as fine as the surface round it.
        const double area = len(normal(f[0], f[1], f[2])) / 2;
        const bool big = sc > 0 && area > 0.433 * sc * sc;
        if (!big || pos_.size() / 3 > firstNew + 2000000) {
          next.push_back(f);
          continue;
        }
        const uint32_t id = (uint32_t)(pos_.size() / 3);
        pos_.insert(pos_.end(), c.begin(), c.end());
        sigma[id] = sc;
        next.push_back({f[0], f[1], id});
        next.push_back({f[1], f[2], id});
        next.push_back({f[2], f[0], id});
        split = true;
      }
      faces = std::move(next);
      relax();
      if (!split) break;
    }
    // Long edges split too (slivers have little area but would spoil the
    // shape below): every edge inside the patch at most 4/3 of the size there.
    for (int round = 0; round < 16; ++round) {
      std::unordered_map<uint64_t, std::vector<std::pair<size_t, int>>> edges;
      for (size_t i = 0; i < faces.size(); ++i)
        for (int k = 0; k < 3; ++k) {
          const uint32_t a = faces[i][k], b = faces[i][(k + 1) % 3];
          edges[a < b ? (uint64_t(a) << 32 | b) : (uint64_t(b) << 32 | a)].emplace_back(i, k);
        }
      std::vector<std::tuple<double, size_t, int, size_t, int>> todo;
      for (auto& [key, list] : edges) {
        if (list.size() != 2) continue;  // rim edges (one patch triangle) stay as they are
        const auto [i, ki] = list[0];
        const auto [j, kj] = list[1];
        const uint32_t a = faces[i][ki], b = faces[i][(ki + 1) % 3];
        const double l = len(sub(P(a), P(b)));
        if (l > (sigma[a] + sigma[b]) / 2 * 4 / 3) todo.emplace_back(-l, i, ki, j, kj);
      }
      if (todo.empty() || pos_.size() / 3 > firstNew + 2000000) break;
      std::sort(todo.begin(), todo.end());  // longest first
      std::unordered_set<size_t> used;
      for (const auto& [neg, i, ki, j, kj] : todo) {
        if (used.count(i) || used.count(j)) continue;
        const auto fi = faces[i], fj = faces[j];
        const uint32_t a = fi[ki], b = fi[(ki + 1) % 3], c = fi[(ki + 2) % 3], d = fj[(kj + 2) % 3];
        if (fj[kj] != b || fj[(kj + 1) % 3] != a) continue;
        const uint32_t mid = (uint32_t)(pos_.size() / 3);
        const V3 pa = P(a), pb = P(b);
        pos_.insert(pos_.end(), {(pa[0] + pb[0]) / 2, (pa[1] + pb[1]) / 2, (pa[2] + pb[2]) / 2});
        sigma[mid] = (sigma[a] + sigma[b]) / 2;
        faces[i] = {a, mid, c};
        faces[j] = {b, mid, d};
        faces.push_back({mid, b, c});
        faces.push_back({mid, a, d});
        used.insert(i), used.insert(j);
      }
      relax();
    }
  }
  for (const auto& f : faces) addFace(f[0], f[1], f[2]);
  const uint32_t lastNew = (uint32_t)(pos_.size() / 3);
  if (opts.shape == HoleOptions::Shape::Flat || lastNew <= firstNew) return faces.size();

  // 3. The patch's shape. Unknowns: the new corners. Soft: each the
  // (cotangent-weighted) middle of its neighbours, a soap film. Smooth: the
  // bending spread evenly over the patch and its rim (least squares of the
  // Laplacian), so the curve of the surface round the hole carries across.
  // A hole whose smooth patch runs far outside its outline keeps the patch as
  // triangulated (the least bending across it): no spikes, whatever the rim.
  std::unordered_map<uint32_t, int32_t> unk;  // corner -> unknown number
  std::vector<uint32_t> U;
  for (uint32_t v = firstNew; v < lastNew; ++v) unk[v] = (int32_t)U.size(), U.push_back(v);
  const size_t m = U.size();
  const auto cot = [&](uint32_t o, uint32_t x, uint32_t y) {
    const V3 u = sub(P(x), P(o)), v = sub(P(y), P(o));
    const double c = len(cross(u, v));
    return c > 1e-30 ? std::max(dot(u, v) / c, 0.05) : 0.05;  // kept positive, so the system stays solvable
  };
  // Cotangent weights round a corner.
  const auto weights = [&](uint32_t s) {
    std::unordered_map<uint32_t, double> w;
    for (uint32_t f : vf_[s]) {
      const uint32_t* t = &idx_[size_t(f) * 3];
      int k = 0;
      while (t[k] != s) k++;
      const uint32_t j = t[(k + 1) % 3], l = t[(k + 2) % 3];
      w[j] += 0.5 * cot(l, s, j);
      w[l] += 0.5 * cot(j, s, l);
    }
    return std::vector<std::pair<uint32_t, double>>(w.begin(), w.end());
  };
  const auto solve = [&](bool smooth) {
    std::vector<uint32_t> S = U;  // corners whose bending counts
    if (smooth) {
      std::unordered_set<uint32_t> inS(U.begin(), U.end());
      for (uint32_t v : loop)
        if (inS.insert(v).second) S.push_back(v);
    }
    std::vector<std::vector<std::pair<uint32_t, double>>> wS(S.size());
    std::vector<double> wsum(S.size(), 0), area(S.size(), 0);
    for (size_t i = 0; i < S.size(); ++i) {
      wS[i] = weights(S[i]);
      for (const auto& [v, w] : wS[i]) wsum[i] += w;
      // Each corner's share of the area round it: the bending is measured per area.
      for (uint32_t f : vf_[S[i]]) {
        const uint32_t* t = &idx_[size_t(f) * 3];
        area[i] += len(cross(sub(P(t[1]), P(t[0])), sub(P(t[2]), P(t[0])))) / 6;
      }
      if (!(area[i] > 0)) area[i] = 1;
    }
    // A's diagonal, for scaling.
    std::vector<double> diag(m, 0);
    for (size_t i = 0; i < S.size(); ++i) {
      auto it = unk.find(S[i]);
      if (!smooth) {
        diag[i] = wsum[i];
        continue;
      }
      if (it != unk.end()) diag[it->second] += wsum[i] * wsum[i] / area[i];
      for (const auto& [v, w] : wS[i]) {
        auto jt = unk.find(v);
        if (jt != unk.end()) diag[jt->second] += w * w / area[i];
      }
    }
    for (double& d : diag)
      if (!(d > 0)) d = 1;
    // (K x) at row i, and y = A p (soft: K_UU; smooth: K_SU^T K_SU).
    const auto Krow = [&](size_t i, const auto& val) {
      double t = wsum[i] * val(S[i]);
      for (const auto& [v, w] : wS[i]) t -= w * val(v);
      return t;
    };
    const auto spread = [&](size_t i, double t, std::vector<double>& y, double sign) {
      auto it = unk.find(S[i]);
      if (it != unk.end()) y[it->second] += sign * wsum[i] * t;
      for (const auto& [v, w] : wS[i]) {
        auto jt = unk.find(v);
        if (jt != unk.end()) y[jt->second] -= sign * w * t;
      }
    };
    // (each row's unknowns as plain indices, looked up once: the solver runs this
    // thousands of times, and a hash lookup per entry made a big patch crawl)
    std::vector<int64_t> selfU(S.size());
    std::vector<std::vector<std::pair<int64_t, double>>> nbU(S.size());
    for (size_t i = 0; i < S.size(); ++i) {
      const auto it = unk.find(S[i]);
      selfU[i] = it == unk.end() ? -1 : int64_t(it->second);
      for (const auto& [v, w] : wS[i]) {
        const auto jt = unk.find(v);
        if (jt != unk.end()) nbU[i].emplace_back(int64_t(jt->second), w);
      }
    }
    const auto apply = [&](const std::vector<double>& p, std::vector<double>& y) {
      std::fill(y.begin(), y.end(), 0.0);
      for (size_t i = 0; i < S.size(); ++i) {
        double t = selfU[i] >= 0 ? wsum[i] * p[size_t(selfU[i])] : 0.0;
        for (const auto& [j, w] : nbU[i]) t -= w * p[size_t(j)];
        if (smooth) {
          t /= area[i];
          if (selfU[i] >= 0) y[size_t(selfU[i])] += wsum[i] * t;
          for (const auto& [j, w] : nbU[i]) y[size_t(j)] -= w * t;
        } else y[i] = t;  // S == U, in the same order
      }
    };
    std::vector<double> out(m * 3);
    for (int axis = 0; axis < 3; ++axis) {
      const auto known = [&](uint32_t v) { return unk.count(v) ? 0.0 : pos_[size_t(v) * 3 + axis]; };
      std::vector<double> b(m, 0.0);
      for (size_t i = 0; i < S.size(); ++i) {
        const double t = Krow(i, known);
        if (smooth) spread(i, t / area[i], b, -1);
        else b[i] = -t;
      }
      // Conjugate gradients, scaled by the diagonal, from where the corners are now.
      std::vector<double> x(m), r(m), z(m), d(m), q(m);
      for (size_t i = 0; i < m; ++i) x[i] = pos_[size_t(U[i]) * 3 + axis];
      apply(x, q);
      double rz = 0, bb = 0;
      for (size_t i = 0; i < m; ++i) r[i] = b[i] - q[i], z[i] = r[i] / diag[i], d[i] = z[i], rz += r[i] * z[i], bb += b[i] * b[i] / diag[i];
      // (to a millionth of the start, residual squared: far finer than a print shows;
      // the squared bending of the smooth patch never reaches a trillionth in time)
      const double stop = 1e-12 * std::max(bb, 1e-30);
      const int most = int(std::min<size_t>(20000, 200 + 4 * m));
      for (int it = 0; it < most && rz > stop; ++it) {
        apply(d, q);
        double dq = 0;
        for (size_t i = 0; i < m; ++i) dq += d[i] * q[i];
        if (!(dq > 0)) break;
        const double a = rz / dq;
        double rz2 = 0;
        for (size_t i = 0; i < m; ++i) x[i] += a * d[i], r[i] -= a * q[i], z[i] = r[i] / diag[i], rz2 += r[i] * z[i];
        const double beta = rz2 / rz;
        rz = rz2;
        for (size_t i = 0; i < m; ++i) d[i] = z[i] + beta * d[i];
      }
      for (size_t i = 0; i < m; ++i) out[i * 3 + axis] = x[i];
    }
    return out;
  };
  const auto place = [&](const std::vector<double>& x) {
    for (size_t i = 0; i < m; ++i)
      for (int k = 0; k < 3; ++k)
        if (std::isfinite(x[i * 3 + k])) pos_[size_t(U[i]) * 3 + k] = x[i * 3 + k];
  };
  if (opts.shape == HoleOptions::Shape::Soft) place(solve(false));
  if (opts.shape == HoleOptions::Shape::Smooth) {
    const std::vector<double> smoothX = solve(true);
    // How big the hole is: its rim's box.
    double lo[3] = {INFINITY, INFINITY, INFINITY}, hi[3] = {-INFINITY, -INFINITY, -INFINITY};
    for (uint32_t v : loop)
      for (int k = 0; k < 3; ++k) lo[k] = std::min(lo[k], pos_[size_t(v) * 3 + k]), hi[k] = std::max(hi[k], pos_[size_t(v) * 3 + k]);
    const double size = std::sqrt((hi[0] - lo[0]) * (hi[0] - lo[0]) + (hi[1] - lo[1]) * (hi[1] - lo[1]) + (hi[2] - lo[2]) * (hi[2] - lo[2]));
    // A curved panel bows out of its outline by a few percent of the hole's
    // size; a corner far outside the outline's box is the solve running off.
    const double room = 0.25 * size;
    double most = 0;
    bool fits = true;
    for (size_t i = 0; i < m; ++i)
      for (int k = 0; k < 3; ++k) {
        const double x = smoothX[i * 3 + k];
        if (!std::isfinite(x)) fits = false;
        else most = std::max(most, std::max(lo[k] - x, x - hi[k]));
      }
    worstStray = std::max(worstStray, size > 0 ? most / size : 0);
    if (fits && (!opts.guard || most <= room)) place(smoothX);
    else {  // the solve ran off: the soft patch instead (a soap film over the outline)
      place(solve(false));
      fellBack++;
    }
  }
  return faces.size();
}

}  // namespace anvil
