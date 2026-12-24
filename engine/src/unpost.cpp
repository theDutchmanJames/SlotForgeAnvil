// Remove posts, Anvil 2.0: screw posts an STL came with, clicked, gone; the
// wall they stood on left whole behind them.
//
// A post that is a separate piece in the file is simply dropped. A post that
// is one with the body is followed at the clicked height: its outline is the
// section's own when the post stands free there, else the circle that lies
// best on it (a post that has grown into a wall). It is cut away up to the
// inside of the wall, which is taken from the wall all round it, and its
// screw hole is filled where it runs up into the wall. The outside is never
// touched: nothing is cut or added nearer to it than the wall is thick.
#include <algorithm>
#include <array>
#include <cmath>
#include <string>
#include <vector>

#include <manifold/cross_section.h>
#include <manifold/manifold.h>

#include "mesh.h"
#include "rays.h"
#include "steps.h"

namespace anvil {
Mesh finishedSolid(const manifold::Manifold& body, int& crumbs, const std::vector<manifold::Box>& regions, const Mesh* before);  // windowcut.cpp
namespace {

using manifold::CrossSection;
using manifold::Manifold;
using manifold::MeshGL64;
using manifold::Polygons;
using manifold::vec2;
using manifold::vec3;
using V3 = std::array<double, 3>;

constexpr double kPi = 3.14159265358979323846;
constexpr double kWidest = 14;  // mm across: anything wider is not a post

Manifold solidOf(const std::vector<float>& pos, const std::vector<uint32_t>& idx) {
  MeshGL64 gl;
  gl.numProp = 3;
  gl.vertProperties.assign(pos.begin(), pos.end());
  gl.triVerts.assign(idx.begin(), idx.end());
  gl = gl.Merge();  // (it hands back the joined mesh)
  Manifold m(gl);
  if (m.Status() != Manifold::Error::NoError || m.IsEmpty()) return Manifold();
  return m;
}

Mesh meshOf(const Manifold& m) {
  const MeshGL64 out = m.GetMeshGL64();
  Mesh r;
  r.pos.resize(out.NumVert() * 3);
  for (size_t v = 0; v < out.NumVert(); ++v)
    for (int k = 0; k < 3; ++k) r.pos[v * 3 + k] = (float)out.vertProperties[v * out.numProp + k];
  r.idx.assign(out.triVerts.begin(), out.triVerts.end());
  return r;
}

double areaOf(const manifold::SimplePolygon& p) {
  double a = 0;
  for (size_t i = 0; i < p.size(); ++i) {
    const vec2 &u = p[i], &v = p[(i + 1) % p.size()];
    a += u.x * v.y - v.x * u.y;
  }
  return a / 2;
}
bool inside(const Polygons& ps, double x, double y) {
  bool in = false;
  for (const auto& p : ps)
    for (size_t i = 0, j = p.size() - 1; i < p.size(); j = i++)
      if ((p[i].y > y) != (p[j].y > y) && x < (p[j].x - p[i].x) * (y - p[i].y) / (p[j].y - p[i].y) + p[i].x) in = !in;
  return in;
}
double distTo(const Polygons& ps, double x, double y) {
  double best = 1e9;
  for (const auto& p : ps)
    for (size_t i = 0; i < p.size(); ++i) {
      const vec2 &a = p[i], &b = p[(i + 1) % p.size()];
      const double dx = b.x - a.x, dy = b.y - a.y, l = dx * dx + dy * dy;
      const double t = l > 0 ? std::clamp(((x - a.x) * dx + (y - a.y) * dy) / l, 0.0, 1.0) : 0;
      best = std::min(best, std::hypot(a.x + t * dx - x, a.y + t * dy - y));
    }
  return best;
}
/** Only the outer outlines: every hole filled. */
CrossSection filled(const CrossSection& s) {
  Polygons out;
  for (const auto& p : s.ToPolygons())
    if (areaOf(p) > 0) out.push_back(p);
  return CrossSection(out);
}

/** The body round a post only: its sections are quick to take. */
Manifold piece(const Manifold& body, double x, double y, double reach) {
  const manifold::Box b = body.BoundingBox();
  return body ^ Manifold::Cube({2 * reach, 2 * reach, b.max.z - b.min.z + 2}).Translate({x - reach, y - reach, b.min.z - 1});
}

/** A height over the ground as a gentle curve, a + bx + cy + dxx + exy + fyy, laid on samples; stray ones count for little. */
struct Curve {
  double c[6] = {0, 0, 0, 0, 0, 0}, ox = 0, oy = 0, off = 0;
  double at(double x, double y) const {
    x -= ox, y -= oy;
    return c[0] + c[1] * x + c[2] * y + c[3] * x * x + c[4] * x * y + c[5] * y * y;
  }
};
struct Sample {
  double x, y, z;
};
Curve layOn(const std::vector<Sample>& s, double ox, double oy, bool curved) {
  Curve r;
  r.ox = ox, r.oy = oy;
  const int n = curved ? 6 : 3;
  std::vector<double> w(s.size(), 1);
  for (int round = 0; round < 12; ++round) {
    double A[6][7] = {};
    for (size_t i = 0; i < s.size(); ++i) {
      const double x = s[i].x - ox, y = s[i].y - oy, f[6] = {1, x, y, x * x, x * y, y * y};
      for (int a = 0; a < n; ++a) {
        for (int b = 0; b < n; ++b) A[a][b] += w[i] * f[a] * f[b];
        A[a][6] += w[i] * f[a] * s[i].z;
      }
    }
    for (int a = 0; a < n; ++a) A[a][a] += 1e-6 * (1 + A[a][a]);
    for (int a = 0; a < n; ++a) {
      int p = a;
      for (int b = a + 1; b < n; ++b)
        if (std::fabs(A[b][a]) > std::fabs(A[p][a])) p = b;
      std::swap(A[a], A[p]);
      for (int b = 0; b < n; ++b) {
        if (b == a) continue;
        const double k = A[b][a] / A[a][a];
        for (int q = a; q < 7; ++q) A[b][q] -= k * A[a][q];
      }
    }
    for (int a = 0; a < n; ++a) r.c[a] = A[a][6] / A[a][a];
    std::vector<double> e;
    for (const auto& q : s) e.push_back(std::fabs(q.z - r.at(q.x, q.y)));
    std::vector<double> t = e;
    std::nth_element(t.begin(), t.begin() + t.size() / 2, t.end());
    r.off = t[t.size() / 2];
    const double lim = std::max(0.03, 3 * 1.48 * r.off);
    for (size_t i = 0; i < s.size(); ++i) w[i] = e[i] < lim ? std::pow(1 - (e[i] / lim) * (e[i] / lim), 2) : 0;
  }
  return r;
}

struct Post {
  CrossSection outline;  // its outer edge, holes filled
  double x = 0, y = 0, z = 0;
  bool free = false;  // it stands free at the clicked height
};

/** The post at a click: the free outline there, or the circle that lies best on what is there. */
bool findPost(const Manifold& body, const V3& at, const V3& n, Post& out) {
  const double x = at[0] - n[0] * 0.15, y = at[1] - n[1] * 0.15;
  // Free at the clicked height; else the circle there (below); else free a little
  // above or below (a click on its flare or a gusset).
  const double lie = at[2] - (std::fabs(n[2]) > 0.5 ? (n[2] > 0 ? 0.4 : -0.4) : 0);
  const auto freeAt = [&](double dz) {
    const CrossSection s = CrossSection(body.Slice(lie + dz));
    for (const CrossSection& part : s.Decompose()) {
      const CrossSection f = filled(part);
      if (!inside(f.ToPolygons(), x, y) && distTo(f.ToPolygons(), x, y) > 0.3) continue;
      const manifold::Rect b = f.Bounds();
      const double w = b.max.x - b.min.x, h = b.max.y - b.min.y;
      // (Long and thin is a rib or a wall's end, not a post.)
      if (std::max(w, h) > kWidest || std::min(w, h) < 0.8 || std::max(w, h) > 3.2 * std::min(w, h)) continue;
      out = {f, (b.min.x + b.max.x) / 2, (b.min.y + b.max.y) / 2, lie + dz, true};
      return true;
    }
    return false;
  };
  if (freeAt(0)) return true;
  const auto beside = [&] {
    for (const double dz : {-0.6, 0.6, -1.5, 1.5, -3.0, 3.0, -5.0})
      if (freeAt(dz)) return true;
    return false;
  };
  // Grown into a wall: the circle through the click whose edge lies on the section the furthest round.
  if (std::fabs(n[2]) > 0.3) return beside();
  const double l = std::hypot(n[0], n[1]), nx = n[0] / l, ny = n[1] / l;
  const Polygons ps = body.Slice(at[2]);
  double best = 0, br = 0;
  for (double r = 0.8; r <= kWidest / 2; r += 0.05) {
    const double cx = at[0] - nx * r, cy = at[1] - ny * r;
    int on = 0;
    for (int k = 0; k < 90; ++k) {
      const double a = k * 2 * kPi / 90;
      if (distTo(ps, cx + r * std::cos(a), cy + r * std::sin(a)) < 0.03 + 0.02 * r) ++on;
    }
    if (on / 90.0 > best + 0.01) best = on / 90.0, br = r;
  }
  if (best < 0.38) return beside();
  const double r = br + 0.04, cx = at[0] - nx * br, cy = at[1] - ny * br;
  manifold::SimplePolygon ring;
  for (int k = 0; k < 64; ++k) ring.push_back({cx + r * std::cos(k * 2 * kPi / 64), cy + r * std::sin(k * 2 * kPi / 64)});
  out = {CrossSection(ring), cx, cy, at[2], false};
  return true;
}

/** A block over the cells of a grid (N x N cells of side g, the first one's middle at gx, gy): from a flat bottom up to top(x, y). */
template <class Top>
Manifold block(int N, double g, double gx, double gy, std::vector<uint8_t> on, double low, Top top) {
  const auto id = [&](int i, int j) { return size_t(j) * N + i; };
  // Cells that only meet at a corner would pinch the block there: one more between them.
  for (bool again = true; again;) {
    again = false;
    for (int j = 0; j + 1 < N; ++j)
      for (int i = 0; i + 1 < N; ++i) {
        const bool a = on[id(i, j)], b = on[id(i + 1, j)], c = on[id(i, j + 1)], d = on[id(i + 1, j + 1)];
        if (a && d && !b && !c) on[id(i + 1, j)] = 1, again = true;
        if (b && c && !a && !d) on[id(i, j)] = 1, again = true;
      }
  }
  MeshGL64 m;
  m.numProp = 3;
  std::vector<int64_t> at(size_t(N + 1) * (N + 1) * 2, -1);
  const auto corner = [&](int i, int j, int up) {
    int64_t& v = at[(size_t(j) * (N + 1) + i) * 2 + up];
    if (v < 0) {
      v = int64_t(m.vertProperties.size() / 3);
      const double x = gx + (i - 0.5) * g, y = gy + (j - 0.5) * g;
      for (const double q : {x, y, up ? std::max(low + 0.01, top(x, y)) : low}) m.vertProperties.push_back(q);
    }
    return uint64_t(v);
  };
  const auto quad = [&](uint64_t a, uint64_t b, uint64_t c, uint64_t d) { m.triVerts.insert(m.triVerts.end(), {a, b, c, a, c, d}); };
  const auto has = [&](int i, int j) { return i >= 0 && j >= 0 && i < N && j < N && on[id(i, j)]; };
  for (int j = 0; j < N; ++j)
    for (int i = 0; i < N; ++i) {
      if (!has(i, j)) continue;
      quad(corner(i, j, 1), corner(i + 1, j, 1), corner(i + 1, j + 1, 1), corner(i, j + 1, 1));
      quad(corner(i, j, 0), corner(i, j + 1, 0), corner(i + 1, j + 1, 0), corner(i + 1, j, 0));
      if (!has(i, j - 1)) quad(corner(i, j, 0), corner(i + 1, j, 0), corner(i + 1, j, 1), corner(i, j, 1));
      if (!has(i, j + 1)) quad(corner(i + 1, j + 1, 0), corner(i, j + 1, 0), corner(i, j + 1, 1), corner(i + 1, j + 1, 1));
      if (!has(i - 1, j)) quad(corner(i, j + 1, 0), corner(i, j, 0), corner(i, j, 1), corner(i, j + 1, 1));
      if (!has(i + 1, j)) quad(corner(i + 1, j, 0), corner(i + 1, j + 1, 0), corner(i + 1, j + 1, 1), corner(i + 1, j, 1));
    }
  return m.triVerts.empty() ? Manifold() : Manifold(m);
}
/** An outline as a straight column between two heights. */
Manifold prism(const CrossSection& cs, double lo, double hi) {
  return cs.IsEmpty() || hi <= lo ? Manifold() : Manifold::Extrude(cs.ToPolygons(), hi - lo).Translate({0, 0, lo});
}

}  // namespace

StepOut applyUnpost(const Mesh& mesh, const nlohmann::json& params, const Tape&) {
  struct Click {
    V3 at, n;
    size_t i;     // its place in the list
    bool maybe;   // the mirror image of a click: nothing there is no fault
  };
  std::vector<Click> clicks;
  std::vector<std::string> state;  // per click: gone, none (not a post) or kept (it could not be cut away)
  for (const auto& s : params.value("spots", nlohmann::json::array())) {
    clicks.push_back({{s["at"][0].get<double>(), s["at"][1].get<double>(), s["at"][2].get<double>()}, {s["normal"][0].get<double>(), s["normal"][1].get<double>(), s["normal"][2].get<double>()}, clicks.size(), s.value("maybe", false)});
    state.push_back("none");
  }
  nlohmann::json warnings = nlohmann::json::array(), spots = nlohmann::json::array();
  Mesh now = mesh;
  int removed = 0;

  // Posts that are pieces of their own: dropped whole.
  std::vector<Click> rest;
  {
    const Parts parts = partsOf(now.faceCount(), pairEdges(now.idx, now.vertexCount(), &now.pos).twins);
    std::vector<std::array<double, 6>> box(parts.sizes.size(), {INFINITY, INFINITY, INFINITY, -INFINITY, -INFINITY, -INFINITY});
    for (size_t f = 0; f < now.faceCount(); ++f)
      for (int k = 0; k < 3; ++k)
        for (int c = 0; c < 3; ++c) {
          const double v = now.pos[size_t(now.idx[f * 3 + k]) * 3 + c];
          auto& b = box[parts.part[f]];
          b[c] = std::min(b[c], v), b[c + 3] = std::max(b[c + 3], v);
        }
    std::vector<uint8_t> drop(parts.sizes.size(), 0);
    for (const Click& q : clicks) {
      // The part whose surface the click lies on.
      const V3 from{q.at[0] + q.n[0] * 0.05, q.at[1] + q.n[1] * 0.05, q.at[2] + q.n[2] * 0.05};
      const RayCaster cast(now.pos, now.idx);
      const auto hit = cast.firstHit(from, {-q.n[0], -q.n[1], -q.n[2]});
      if (hit.face < 0 || hit.t > 0.3) {
        rest.push_back(q);
        continue;
      }
      const int p = parts.part[hit.face];
      const auto& b = box[p];
      const double w = b[3] - b[0], d = b[4] - b[1];
      if (parts.sizes.size() > 1 && std::max(w, d) <= kWidest && std::max(w, d) <= 3.2 * std::min(w, d) && b[5] - b[2] > 1) {
        if (!drop[p]) ++removed;
        drop[p] = 1;
        state[q.i] = "gone";
        spots.push_back({{"how", "piece"}, {"size", std::max(w, d)}});
      } else rest.push_back(q);
    }
    if (removed) {
      std::vector<uint32_t> keep;
      for (size_t f = 0; f < now.faceCount(); ++f)
        if (!drop[parts.part[f]]) keep.insert(keep.end(), {now.idx[f * 3], now.idx[f * 3 + 1], now.idx[f * 3 + 2]});
      if (keep.empty()) throw StepError("This would take away all of the body.");
      now = compact(now.pos, keep).mesh;
    }
  }

  int missed = 0;
  if (!rest.empty()) {
    Manifold body = solidOf(now.pos, now.idx);
    if (body.IsEmpty()) throw StepError("The body is not one closed solid, so a post cannot be cut from it cleanly. Use Repair › Make solid or Shell › Hollow › Wrap first.");
    const double top = body.BoundingBox().max.z + 5, bottom = body.BoundingBox().min.z - 5;
    std::vector<manifold::Box> regions;
    for (const Click& q : rest) {
      Post p;
      const Manifold local = piece(body, q.at[0], q.at[1], kWidest + 8);
      if (!findPost(local, q.at, q.n, p)) {
        if (!q.maybe) ++missed;
        continue;
      }
      const Mesh bm = meshOf(local);
      const RayCaster cast(bm.pos, bm.idx);
      const Polygons op = p.outline.ToPolygons();
      const CrossSection section = CrossSection(local.Slice(p.z));
      const Polygons sp = section.ToPolygons();

      // The wall over and round the post, on a small grid: straight up from the post's
      // height, its inside, and the outside above it. The outside is whole over the post
      // too, so the inside there is the outside less the wall's thickness round the post.
      const manifold::Rect b = p.outline.Bounds();
      const double size = std::max(b.max.x - b.min.x, b.max.y - b.min.y), g = 0.2, half = size / 2 + 10;
      const int N = int(std::ceil(2 * half / g)) + 1;
      // (Off the round numbers posts are made at: a ray that runs along a face says nothing.)
      const double gx = p.x - half + 0.0371, gy = p.y - half + 0.0537;
      enum : uint8_t { kPost, kWall, kOther, kNone };  // over the post; wall seen from below; inside other bodywork at this height; nothing above
      std::vector<uint8_t> what(size_t(N) * N, kNone);
      std::vector<double> gap(size_t(N) * N, 0), out(size_t(N) * N, 0), away(size_t(N) * N, 0), clear(size_t(N) * N, 99);
      const Polygons others = (section - p.outline.Offset(0.1, CrossSection::JoinType::Round)).ToPolygons();
      const auto id = [&](int i, int j) { return size_t(j) * N + i; };
      std::vector<Sample> outer;
      std::vector<double> thick;
      for (int j = 0; j < N; ++j)
        for (int i = 0; i < N; ++i) {
          const double x = gx + i * g, y = gy + j * g;
          const size_t c = id(i, j);
          const double d = inside(op, x, y) ? 0 : distTo(op, x, y);
          away[c] = d;
          if (d < 0.05) {
            what[c] = kPost;
            continue;
          }
          if (inside(sp, x, y)) {
            what[c] = kOther;
            continue;
          }
          const double t = cast.first({x, y, p.z}, {0, 0, 1});
          const double t2 = std::isfinite(t) ? cast.first({x, y, p.z + t + 1e-3}, {0, 0, 1}) : t;
          if (!std::isfinite(t2)) continue;
          what[c] = kWall, gap[c] = t2, out[c] = p.z + t + t2;
          if (!others.empty()) clear[c] = distTo(others, x, y);
          if (d > 1.5 && d < 6) outer.push_back({x, y, out[c]}), thick.push_back(t2);
        }
      if (thick.size() < 60) {
        state[q.i] = "kept";
        warnings.push_back("A post is left as it is: there is no wall round it to follow. Cut it off with Shape › Cut off.");
        continue;
      }
      std::sort(thick.begin(), thick.end());
      const double wall = std::max(0.2, thick[thick.size() * 2 / 5]);
      const Curve outs = layOn(outer, p.x, p.y, true);
      // Where the post spreads into the wall (a flare, gussets): thicker than the wall, and joined to the post.
      std::vector<uint8_t> flare(size_t(N) * N, 0);
      {
        std::vector<size_t> todo;
        for (size_t c = 0; c < what.size(); ++c)
          if (what[c] == kPost) todo.push_back(c);
        for (size_t k = 0; k < todo.size(); ++k) {
          const int i = int(todo[k] % N), j = int(todo[k] / N);
          for (const auto& [di, dj] : {std::pair{1, 0}, {-1, 0}, {0, 1}, {0, -1}}) {
            const int u = i + di, v = j + dj;
            if (u < 0 || v < 0 || u >= N || v >= N) continue;
            const size_t c = id(u, v);
            if (flare[c] || what[c] != kWall) continue;
            // (Right beside another wall the thickness grows by itself: only the flare's own width there.)
            if (away[c] > 0.3 && gap[c] < wall + (away[c] > 2.6 ? 0.4 : 0.06)) continue;
            if (away[c] > 2.6) {
              // Further out only a gusset: it runs outward from the post, and falls away on both its sides.
              if (clear[c] < 2.5) continue;
              const double dx = gx + u * g - p.x, dy = gy + v * g - p.y, l = std::hypot(dx, dy);
              bool narrow = true;
              for (const double w : {-1.0, 1.0}) {
                bool falls = false;
                for (double q2 = 0.4; q2 <= 2.2; q2 += g) {
                  const int a2 = u + int(std::lround(-dy / l * w * q2 / g)), b2 = v + int(std::lround(dx / l * w * q2 / g));
                  if (a2 >= 0 && b2 >= 0 && a2 < N && b2 < N && what[id(a2, b2)] == kWall && gap[id(a2, b2)] < gap[c] - 0.3) falls = true;
                }
                narrow = narrow && falls;
              }
              // And thick all the way back to the post (a window's rim is not).
              for (double q2 = 0.4; narrow && q2 < away[c] - 1.2; q2 += 0.3) {
                const int a2 = u - int(std::lround(dx / l * q2 / g)), b2 = v - int(std::lround(dy / l * q2 / g));
                const size_t e = id(a2, b2);
                narrow = what[e] == kPost || (what[e] == kWall && gap[e] > wall + 0.35);
              }
              if (!narrow) continue;
            }
            flare[c] = 1;
            todo.push_back(c);
          }
        }
        // One cell more: the flare runs out into the wall there.
        std::vector<uint8_t> more = flare;
        for (int j = 1; j + 1 < N; ++j)
          for (int i = 1; i + 1 < N; ++i)
            if (what[id(i, j)] == kWall && (flare[id(i - 1, j)] || flare[id(i + 1, j)] || flare[id(i, j - 1)] || flare[id(i, j + 1)])) more[id(i, j)] = 1;
        flare = more;
      }
      // The outside over the post: of the surfaces above there, the one nearest to where its neighbours have it.
      std::vector<double> T(size_t(N) * N, wall);
      std::vector<uint8_t> free(size_t(N) * N, 0);
      for (size_t c = 0; c < what.size(); ++c) {
        if (what[c] == kWall && !flare[c]) T[c] = std::clamp(gap[c], 0.6 * wall, 2.5 * wall);
        else free[c] = 1;
        if (what[c] != kPost) continue;
        // Straight up through the post (or its hole, then what closes it): out where the body ends.
        const double x = gx + double(c % N) * g, y = gy + double(c / N) * g;
        double t = cast.first({x, y, p.z}, {0, 0, 1});
        if (std::isfinite(t) && !inside(sp, x, y)) t += 1e-3 + cast.first({x, y, p.z + t + 1e-3}, {0, 0, 1});
        if (std::isfinite(t)) out[c] = p.z + t;
        else out[c] = outs.at(x, y);
      }
      // A ray that slipped past an edge: the middle of what the cells round it say.
      {
        const std::vector<double> was = out;
        for (int j = 1; j + 1 < N; ++j)
          for (int i = 1; i + 1 < N; ++i) {
            double v[9];
            int n = 0;
            for (int b2 = -1; b2 <= 1; ++b2)
              for (int a2 = -1; a2 <= 1; ++a2)
                if (what[id(i + a2, j + b2)] == kWall || what[id(i + a2, j + b2)] == kPost) v[n++] = was[id(i + a2, j + b2)];
            if (n < 5 || what[id(i, j)] == kOther || what[id(i, j)] == kNone) continue;
            std::nth_element(v, v + n / 2, v + n);
            if (std::fabs(v[n / 2] - was[id(i, j)]) > 0.15) out[id(i, j)] = v[n / 2];
          }
      }
      // The wall's thickness under the post and its flare: evenly between what it is round them.
      for (int round = 0; round < 600; ++round)
        for (int j = 1; j + 1 < N; ++j)
          for (int i = 1; i + 1 < N; ++i) {
            const size_t c = id(i, j);
            if (free[c]) T[c] += 1.7 * ((T[c - 1] + T[c + 1] + T[c - N] + T[c + N]) / 4 - T[c]);
          }
      const auto on = [&](const std::vector<double>& m, double x, double y) {
        const double u = std::clamp((x - gx) / g, 0.0, N - 1.001), v = std::clamp((y - gy) / g, 0.0, N - 1.001);
        const int i = int(u), j = int(v);
        const double fu = u - i, fv = v - j;
        return (m[id(i, j)] * (1 - fu) + m[id(i + 1, j)] * fu) * (1 - fv) + (m[id(i, j + 1)] * (1 - fu) + m[id(i + 1, j + 1)] * fu) * fv;
      };
      // Where nothing was seen above (another wall beside the post), what is nearest to it.
      for (int round = 0; round < 12; ++round) {
        std::vector<uint8_t> was = what;
        for (int j = 1; j + 1 < N; ++j)
          for (int i = 1; i + 1 < N; ++i) {
            const size_t c = id(i, j);
            if (was[c] == kPost || was[c] == kWall) continue;
            double sum = 0;
            int n = 0;
            for (const size_t e : {c - 1, c + 1, c - N, c + N})
              if (was[e] == kPost || was[e] == kWall) sum += out[e], ++n;
            if (n) out[c] = sum / n, what[c] = kWall, flare[c] = 0;
          }
      }
      const auto outside = [&](double x, double y) { return on(out, x, y); };
      const auto ceiling = [&](double x, double y) { return on(out, x, y) - on(T, x, y); };

      // Down to the post's own foot.
      double foot = p.z;
      for (double y = b.min.y; y <= b.max.y; y += 0.3)
        for (double x = b.min.x; x <= b.max.x; x += 0.3)
          if (inside(op, x, y) && inside(sp, x, y)) {
            const double t = cast.first({x, y, p.z}, {0, 0, -1});
            if (std::isfinite(t)) foot = std::min(foot, p.z - t);
          }
      foot = std::max(foot - 0.2, bottom);

      std::vector<uint8_t> all(size_t(N) * N, 0);  // the cells over the post
      for (size_t c = 0; c < all.size(); ++c) all[c] = away[c] < 0.5;
      const Manifold under = block(N, g, gx, gy, all, foot, ceiling);
      Manifold cutter, slab;
      const CrossSection edge = p.outline.Offset(0.03, CrossSection::JoinType::Round);
      if (p.free) cutter = under ^ prism(edge, foot - 1, top);
      else {
        // Beside a wall: the wall keeps its thickness, taken in from its outside, which
        // is looked for from beyond it, straight across the car (a side) or along it (an end).
        double sx = 0, sy = 0;
        for (size_t c = 0; c < what.size(); ++c)
          if (away[c] > 0.05 && away[c] < 2 && inside(sp, gx + double(c % N) * g, gy + double(c / N) * g)) sx += gx + double(c % N) * g - p.x, sy += gy + double(c / N) * g - p.y;
        const bool along = std::fabs(sx) > std::fabs(sy);
        const double way = (along ? sx : sy) < 0 ? -1 : 1, r = size / 2, from = r + 3;
        // Seen from beyond: how far out from the post's middle the outside lies, and how thick the wall is there.
        const auto look = [&](double u, double z, double* t2) {
          const V3 o = along ? V3{p.x + way * from, p.y + u, z} : V3{p.x + u, p.y + way * from, z}, d = along ? V3{-way, 0, 0} : V3{0, -way, 0};
          const double t = cast.first(o, d);
          if (t2 && std::isfinite(t)) *t2 = cast.first({o[0] + d[0] * (t + 1e-3), o[1] + d[1] * (t + 1e-3), z}, d);
          return std::isfinite(t) ? from - t : from;
        };
        std::vector<double> side;
        for (double z = foot + 0.5; z < p.z + 6; z += 0.4)
          for (const double u : {-r - 1.6, -r - 1.0, -r - 0.5, r + 0.5, r + 1.0, r + 1.6}) {
            double t2 = INFINITY;
            if (look(u, z, &t2) < from && t2 < 4) side.push_back(t2);
          }
        std::sort(side.begin(), side.end());
        const double keep = side.size() > 6 ? std::max(0.2, side[side.size() / 2]) : wall;
        double highest = p.z;
        for (size_t c = 0; c < what.size(); ++c)
          if (away[c] < 0.05) highest = std::max(highest, out[c]);
        const double wide = r + 0.5, low2 = foot - 1, tall = highest - foot + 2;
        const Manifold room = Manifold::Cube({2 * wide, tall, 1}).RefineToLength(0.45).Warp([&](vec3& q) {
          const double u = q.x - wide, z = low2 + q.y;
          double d = from;
          if (q.z > 0.5)
            for (const auto& [a, b] : {std::pair{0.0, 0.0}, {0.25, 0.0}, {-0.25, 0.0}, {0.0, 0.25}, {0.0, -0.25}}) d = std::min(d, look(u + a, z + b, nullptr));
          const double out2 = way * (q.z > 0.5 ? std::max(-r - 0.5, d - keep) : -r - 1);
          q = along ? vec3{p.x + out2, p.y + u, z} : vec3{p.x + u, p.y + out2, z};
        });
        // (Laid over, the block can be inside out.)
        slab = room;
        if (slab.Volume() < 0) {
          Mesh m = meshOf(room);
          for (size_t f = 0; f < m.idx.size(); f += 3) std::swap(m.idx[f + 1], m.idx[f + 2]);
          slab = solidOf(m.pos, m.idx);
        }
        cutter = (under ^ prism(edge, foot - 1, top)) ^ slab;
      }
      // The flare or gussets where it met the wall.
      {
        const auto top2 = [&](double x, double y) { return ceiling(x, y) - 0.005; };
        std::vector<uint8_t> both = flare;
        for (size_t c = 0; c < both.size(); ++c) both[c] |= what[c] == kPost;
        const Manifold wide = block(N, g, gx, gy, both, p.z, top2);
        cutter = p.free ? cutter + wide : cutter + block(N, g, gx, gy, flare, p.z, top2) + (wide ^ slab);
      }
      // The screw hole where it runs up into the wall: filled to just under the outside.
      Polygons holes;
      for (int k = 0; k <= 6; ++k) {
        const double z = foot + 0.3 + (ceiling(p.x, p.y) + 0.3 * wall - foot - 0.3) * k / 6;
        const CrossSection h = p.outline - CrossSection(local.Slice(z));
        for (const CrossSection& e : h.Offset(-0.05, CrossSection::JoinType::Round).Decompose())
          if (distTo(op, e.Bounds().Center().x, e.Bounds().Center().y) > 0.2 * size)
            for (const auto& ring : filled(e.Offset(0.15, CrossSection::JoinType::Round)).ToPolygons()) holes.push_back(ring);
      }
      Manifold plug;
      if (!holes.empty()) plug = (block(N, g, gx, gy, all, foot, [&](double x, double y) { return outside(x, y) - 0.05; }) ^ prism(CrossSection::NonZero(holes) ^ p.outline, foot, top)) - block(N, g, gx, gy, all, foot - 1, [&](double x, double y) { return ceiling(x, y) - 0.005; });
      body = (body - cutter) + plug;
      if (body.IsEmpty()) throw StepError("This would take away all of the body.");
      regions.push_back(cutter.BoundingBox());
      ++removed;
      state[q.i] = "gone";
      spots.push_back({{"how", p.free ? "free" : "wall"}, {"size", std::max(b.max.x - b.min.x, b.max.y - b.min.y)}, {"wall", wall}});
    }
    if (!regions.empty()) {
      int crumbs = 0;
      now = finishedSolid(body, crumbs, regions, &now);
    }
  }
  if (missed) warnings.push_back(missed == 1 ? "One click was not on a post: nothing was removed there." : std::to_string(missed) + " clicks were not on a post: nothing was removed there.");
  return {now, {{"removed", removed}, {"missed", missed}, {"state", state}, {"spots", spots}, {"warnings", warnings}}};
}

}  // namespace anvil
