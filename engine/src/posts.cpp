// What holds the body on the chassis, made here from the step's own settings and joined to
// the body exactly: posts under the roof (Posts), and screw tabs, clip tabs and AFX mounts on
// the side walls (Tabs).
//
// The body may be closed, open or a single skin (workbody.h). Every triangle a post or a tab
// does not touch stays as it was.
//
//   On a wall it grows into the wall and stops under the outside: never nearer to it than
//   `keep`, nor than 40% of the wall. What would come out beside, before, behind or above the
//   body is left off, and a tab that has no room for what it holds with is not made.
//   On a single skin there is no wall to grow into: it ends just inside the skin as a piece of
//   its own, and the user is told.
//   Tape on the inside, where it would join: it is left out and named. Tape that only touches
//   its flare, a rib, or the lower part of a post beside a wall: that bit is left off. Tape on
//   the outside changes nothing, for nothing comes near the outside; nor does tape that does not
//   lie on the body at all, such as a dab on the post itself.
//   One that cannot be joined is left out and named, and the others are made.
#include <algorithm>
#include <array>
#include <cmath>
#include <cstddef>
#include <cstdint>
#include <cstdio>
#include <functional>
#include <limits>
#include <memory>
#include <numeric>
#include <string>
#include <utility>
#include <vector>

#include <manifold/cross_section.h>
#include <manifold/manifold.h>
#include <nlohmann/json.hpp>
#include <tbb/parallel_for.h>
#undef near  // (Windows' own headers, which TBB brings along)
#undef far

#include "bvh.h"
#include "mesh.h"
#include "protocol.h"
#include "rays.h"
#include "steps.h"
#include "stopjob.h"
#include "tapesolid.h"
#include "workbody.h"

namespace anvil {
namespace {

using manifold::Box;
using manifold::CrossSection;
using manifold::Manifold;
using manifold::MeshGL64;
using manifold::OpType;
using manifold::Polygons;
using manifold::SimplePolygon;
using manifold::vec2;
using manifold::vec3;
using nlohmann::json;
using V3 = std::array<double, 3>;

constexpr double kPi = 3.14159265358979323846, kFar = std::numeric_limits<double>::infinity();
constexpr double kThick = 3;       // mm: a wall thicker than this counts as this thick
constexpr double kGrid = 0.15;     // mm: how fine a post's top and a tab's outer side follow the wall
constexpr double kOnWall = 0.5;    // mm: a spot of tape nearer to the body than this lies on it (one that Mirror put there can be a little off)
constexpr double kUnderSkin = 0.005;  // mm: how far under a single skin a loose post or tab ends

double num(const json& p, const char* key, double otherwise) {
  const auto it = p.is_object() ? p.find(key) : p.end();
  return it != p.end() && it->is_number() && std::isfinite(it->get<double>()) ? it->get<double>() : otherwise;
}
std::string fixed1(double v) {
  char t[32];
  std::snprintf(t, sizeof t, "%.1f", v);
  return t;
}
double apart(const V3& a, const V3& b) { return std::hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]); }
double middle(std::vector<double> v) {
  std::sort(v.begin(), v.end());
  return v.size() % 2 ? v[v.size() / 2] : (v[v.size() / 2 - 1] + v[v.size() / 2]) / 2;
}
/** "Post 3", "Posts 1 and 2", "Posts 1, 2 and 4". */
std::string listed(const std::vector<int>& no, const char* one, const char* more) {
  std::string s = std::string(no.size() == 1 ? one : more) + " ";
  for (size_t i = 0; i < no.size(); ++i) s += (i == 0 ? "" : i + 1 == no.size() ? " and " : ", ") + std::to_string(no[i]);
  return s;
}

/** How far a post or tab goes into a wall as thick as this: up to `keep` under its outside (or 40% of it), and always into it. */
double into(double thick, double keep) {
  const double t = std::min(thick, kThick);
  return std::max(t - std::max(keep, 0.4 * t), std::min(0.15, t / 2));
}

// ------------------------------------------------------------ looking at the body

/** The body's material along a line, from a to b. In a single skin a and b are the same. */
struct Span {
  double a = 0, b = 0;
  bool skin = false;
  bool inside = false;  // the line starts in it
  double thick() const { return b - a; }
};

class Look {
 public:
  explicit Look(const work::Body& body) {
    const MeshGL64 g = body.solid.GetMeshGL64();
    const size_t T = g.NumTri(), N = g.NumVert();
    m_.pos.resize(N * 3);
    for (size_t v = 0; v < N; ++v)
      for (size_t k = 0; k < 3; ++k) m_.pos[v * 3 + k] = float(g.vertProperties[v * g.numProp + k]);
    m_.idx.assign(g.triVerts.begin(), g.triVerts.end());
    what_.assign(T, 0);
    // A lid across a skin's open side is not there. (Which piece a lid shuts is known by the corners it shares.)
    if (body.anySkin()) {
      std::vector<uint32_t> root(N);
      std::iota(root.begin(), root.end(), 0u);
      const auto find = [&](uint32_t i) {
        while (root[i] != i) i = root[i] = root[root[i]];
        return i;
      };
      for (size_t t = 0; t < T; ++t) root[find(m_.idx[t * 3 + 1])] = find(m_.idx[t * 3]), root[find(m_.idx[t * 3 + 2])] = find(m_.idx[t * 3]);
      std::vector<uint8_t> skin(N, 0), own(T, 0);
      for (size_t r = 0; r + 1 < g.runIndex.size() && r < g.runOriginalID.size(); ++r)
        if (uint32_t(g.runOriginalID[r]) == body.bodyId)
          for (size_t t = g.runIndex[r] / 3; t < g.runIndex[r + 1] / 3; ++t) {
            own[t] = 1;
            const int32_t piece = body.pieceOf[size_t(g.faceID[t])];
            if (piece >= 0 && body.pieces[size_t(piece)].kind == work::Kind::Skin) skin[find(m_.idx[t * 3])] = 1;
          }
      for (size_t t = 0; t < T; ++t)
        if (skin[find(m_.idx[t * 3])]) what_[t] = own[t] ? kSkin : kLid;
    }
    for (size_t t = 0; t < T; ++t)
      if (what_[t] == 0) walls_.insert(walls_.end(), m_.idx.begin() + std::ptrdiff_t(t * 3), m_.idx.begin() + std::ptrdiff_t(t * 3 + 3));
    cast_ = std::make_unique<RayCaster>(m_.pos, m_.idx);
    const Bounds b = boundsOf(m_.pos);
    for (size_t k = 0; k < 3; ++k) wide_[k] = std::max(std::fabs(double(b.min[k])), std::fabs(double(b.max[k])));
    top_ = b.max[2];
  }
  Look(const Look&) = delete;
  Look& operator=(const Look&) = delete;

  /** All the material along d, the nearest first, up to `most` far. */
  std::vector<Span> along(const V3& o, const V3& d, double most = kFar) const {
    std::vector<Span> out;
    int depth = 0;
    double from = 0;
    for (int n = 0; n < 60; ++n) {
      const RayCaster::Hit h = cast_->firstHit({o[0] + d[0] * from, o[1] + d[1] * from, o[2] + d[2] * from}, d);
      if (h.face < 0) break;
      const double t = from + h.t;
      if (depth == 0 && t > most) break;
      from = t + 1e-5;
      const uint8_t w = what_[size_t(h.face)];
      if (w == kLid) continue;
      if (w == kSkin) {
        if (depth == 0) out.push_back({t, t, true, false});
        continue;
      }
      if (goesIn(size_t(h.face), d)) {
        if (depth++ == 0) out.push_back({t, t + 0.6, false, false});
      } else if (depth == 0) {
        if (out.empty()) out.push_back({0, t, false, true});
      } else if (--depth == 0) out.back().b = t;
    }
    return out;
  }
  /** Does a spot of tape lie on a wall, on the side of it that can be seen from one of these places? */
  bool onWall(const V3& at, const std::vector<V3>& seen) const {
    if (walls_.empty()) return false;
    if (!tree_) tree_ = std::make_unique<MeshBVH>(m_.pos, walls_);
    const auto hit = tree_->closestPointToPoint(at, kOnWall);
    if (!hit) return false;
    const auto c = tree_->corners(hit->face);
    const V3 n = normal(c);
    const double size = std::hypot(n[0], n[1], n[2]);
    if (!(size > 0)) return false;
    V3 o = hit->point;
    for (size_t k = 0; k < 3; ++k) o[k] += n[k] / size * 0.02;
    return std::any_of(seen.begin(), seen.end(), [&](const V3& to) { return (to[0] - o[0]) * n[0] + (to[1] - o[1]) * n[1] + (to[2] - o[2]) * n[2] > 0 && sees(o, to); });
  }
  /** Is there nothing of the body between these two? */
  bool sees(const V3& o, const V3& to) const {
    const double far = apart(o, to);
    if (far < 1e-6) return true;
    const std::vector<Span> s = along(o, {(to[0] - o[0]) / far, (to[1] - o[1]) / far, (to[2] - o[2]) / far}, far);
    return s.empty() || (!s[0].inside && s[0].a >= far);
  }
  /** How far a place is from the nearest wall. */
  double fromWall(const V3& at) const {
    if (walls_.empty()) return kFar;
    if (!tree_) tree_ = std::make_unique<MeshBVH>(m_.pos, walls_);
    const auto hit = tree_->closestPointToPoint(at);
    return hit ? hit->distance : kFar;
  }
  /** The body's furthest reach from the centre line. */
  double halfWidth() const { return wide_[1]; }
  /** How high it is. */
  double top() const { return top_; }

 private:
  static constexpr uint8_t kLid = 1, kSkin = 2;
  V3 normal(const std::array<uint32_t, 3>& corner) const {
    const auto p = [&](size_t k, size_t c) { return double(m_.pos[size_t(corner[k]) * 3 + c]); };
    const V3 u{p(1, 0) - p(0, 0), p(1, 1) - p(0, 1), p(1, 2) - p(0, 2)}, v{p(2, 0) - p(0, 0), p(2, 1) - p(0, 1), p(2, 2) - p(0, 2)};
    return {u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]};
  }
  bool goesIn(size_t f, const V3& d) const {
    const V3 n = normal({m_.idx[f * 3], m_.idx[f * 3 + 1], m_.idx[f * 3 + 2]});
    return n[0] * d[0] + n[1] * d[1] + n[2] * d[2] < 0;
  }
  Mesh m_;
  std::vector<uint32_t> walls_;  // the triangles that are no skin and no lid of one
  mutable std::unique_ptr<MeshBVH> tree_;  // of those, when there is tape to look at
  std::vector<uint8_t> what_;
  std::unique_ptr<RayCaster> cast_;
  V3 wide_{0, 0, 0};
  double top_ = 0;
};

// ------------------------------------------------------------ shapes

Polygons circle(double r, double cx = 0, double cy = 0, int n = 48) {
  SimplePolygon c;
  for (int i = 0; i < n; ++i) c.push_back({cx + r * std::cos(2 * kPi * i / n), cy + r * std::sin(2 * kPi * i / n)});
  return {c};
}

using Height = std::function<double(double, double)>;

// A block over an outline, from lo(x, y) up to hi(x, y), and never thinner than 0.05.
Manifold block(const Polygons& outline, const Height& lo, const Height& hi) {
  return Manifold::Extrude(outline, 1.0).RefineToLength(4 * kGrid).WarpBatch([&](manifold::VecView<vec3> all) {
    tbb::parallel_for(size_t(0), all.size(), [&](size_t i) {
      vec3& p = all[i];
      const double a = lo(p.x, p.y), b = std::max(hi(p.x, p.y), a + 0.05);
      p.z = a + p.z * (b - a);
    });
  });
}
Height level(double z) { return [z](double, double) { return z; }; }

// The lowest value beside a step: a block's top runs straight between its corners, and may not stand over the
// lower side of an edge in the wall. (Where there is no step: `here`. at: not a number where there is no wall.)
double besideStep(double here, const Height& at, double x, double y) {
  double least = here;
  for (int k = 0; k < 8; ++k) least = std::fmin(least, at(x + 3 * kGrid * std::cos(k * kPi / 4), y + 3 * kGrid * std::sin(k * kPi / 4)));
  return least < here - 0.7 ? least : here;
}

// A round solid about an upright axis that is `wide(angle, z)` wide.
Manifold roundAbout(double z0, double z1, const std::function<double(double, double)>& wide) {
  constexpr int kSides = 96;
  const int rows = std::max(1, int(std::ceil((z1 - z0) / 0.2)));
  MeshGL64 g;
  g.numProp = 3;
  g.vertProperties.assign(size_t((rows + 1) * kSides + 2) * 3, 0.0);
  const auto put = [&](size_t v, double x, double y, double z) { g.vertProperties[v * 3] = x, g.vertProperties[v * 3 + 1] = y, g.vertProperties[v * 3 + 2] = z; };
  tbb::parallel_for(0, rows + 1, [&](int r) {
    const double z = z0 + (z1 - z0) * r / rows;
    for (int k = 0; k < kSides; ++k) {
      const double a = 2 * kPi * k / kSides, w = std::max(0.02, wide(a, z));
      put(size_t(r * kSides + k), w * std::cos(a), w * std::sin(a), z);
    }
  });
  const uint64_t low = uint64_t((rows + 1) * kSides), high = low + 1;
  put(low, 0, 0, z0), put(high, 0, 0, z1);
  for (int k = 0; k < kSides; ++k) {
    const uint64_t n = uint64_t((k + 1) % kSides), m = uint64_t(k), last = uint64_t(rows * kSides);
    g.triVerts.insert(g.triVerts.end(), {low, n, m, high, last + m, last + n});
    for (int r = 0; r < rows; ++r) {
      const uint64_t a = uint64_t(r * kSides);
      g.triVerts.insert(g.triVerts.end(), {a + m, a + n, a + kSides + n, a + m, a + kSides + n, a + kSides + m});
    }
  }
  return Manifold(g);
}

// ------------------------------------------------------------ the room the tyres turn in

struct Tyre {
  std::string name;
  Manifold solid;
};
std::vector<Tyre> tyresOf(const json& params) {
  std::vector<Tyre> out;
  const auto all = params.find("tyres");
  if (all == params.end() || !all->is_array()) return out;
  for (const json& t : *all) {
    const double r = num(t, "r", 0), w = num(t, "width", 0);
    if (!(r > 0) || !(w > 0)) continue;
    const auto name = t.find("name");
    out.push_back({name != t.end() && name->is_string() ? name->get<std::string>() : "tyre",
                   Manifold::Extrude(circle(r, 0, 0, 64), w).Translate({0, 0, -w / 2}).Rotate(90, 0, 0).Translate({num(t, "x", 0), num(t, "y", 0), num(t, "z", 0)})});
  }
  return out;
}
std::string tyreHit(const std::vector<Tyre>& tyres, const Manifold& solid) {
  for (const Tyre& t : tyres)
    if (t.solid.BoundingBox().DoesOverlap(solid.BoundingBox()) && (t.solid ^ solid).Volume() > 1e-3) return t.name;
  return "";
}

// ------------------------------------------------------------ the tape where it joins

struct Under {
  Tape trims;       // the spots its solid is trimmed by
  double core = 0;  // how much of what holds it is under tape, 0 to 1
};
/**
 * The tape that lies where this part joins the body. joints: the places on the inside of the
 * wall that hold it. seen: places in the part, to tell the inside of a wall from its outside.
 */
Under underTape(const Tape& tape, const Look& look, const Manifold& part, const Manifold& body, const std::vector<V3>& joints, const std::vector<V3>& seen) {
  Under u;
  const Box box = part.BoundingBox();
  Manifold joined;
  bool known = false;
  for (const TapeSpot& s : tape) {
    double d2 = 0;
    for (int k = 0; k < 3; ++k) d2 += std::pow(std::max({box.min[k] - s.at[size_t(k)], s.at[size_t(k)] - box.max[k], 0.0}), 2);
    if (d2 >= s.r * s.r || !look.onWall(s.at, seen)) continue;
    if (!known) joined = part ^ body, known = true;
    if ((tapeSolid({s}) ^ joined).Volume() > 1e-6) u.trims.push_back(s);
  }
  size_t taped = 0;
  for (const V3& j : joints) taped += std::any_of(u.trims.begin(), u.trims.end(), [&](const TapeSpot& s) { return apart(j, s.at) < s.r; });
  u.core = joints.empty() ? 0 : double(taped) / double(joints.size());
  return u;
}
/** The part without what lies under that tape: the piece that is left, without the bits cut off from it. */
Manifold lessTape(const Manifold& part, const Tape& trims) {
  const Manifold cut = part - tapeSolid(trims, {part.BoundingBox()});
  const std::vector<Manifold> bits = cut.Decompose();
  if (bits.size() < 2) return cut;
  return *std::max_element(bits.begin(), bits.end(), [](const Manifold& a, const Manifold& b) { return a.Volume() < b.Volume(); });
}

// ------------------------------------------------------------ joining

struct Part {
  int no = 0;               // its number in the user's list
  Manifold solid;
  std::vector<Manifold> holes;  // cut out of it, and out of the wall it stands in
  bool skin = false;
  std::vector<V3> seen;  // places in it, on the inside of the car
};

/**
 * The last word on the outside. Each part was kept under it by many looks, but a wall can have details finer than
 * those (a groove, the edge of a lamp). What still comes out through it is a bit of its own beyond the wall, that
 * cannot be seen from the part: it goes, with a little of the part under it.
 */
void keepInside(const work::Body& body, const Look& look, std::vector<Part>& parts) {
  std::vector<Manifold> all;
  for (const Part& p : parts)
    if (!p.skin && p.solid.Status() == Manifold::Error::NoError) all.push_back(p.solid);
  if (all.empty()) return;
  for (const Manifold& bit : (Manifold::BatchBoolean(all, OpType::Add) - body.solid).Decompose()) {
    const MeshGL64 g = bit.GetMeshGL64();
    V3 at{0, 0, 0};
    double most = 0;
    // (The middles of its triangles: over a groove all its corners can lie on the wall.)
    for (size_t t = 0, n = g.NumTri(), step = std::max<size_t>(1, n / 400); t < n; t += step) {
      V3 p{0, 0, 0};
      for (size_t k = 0; k < 3; ++k)
        for (size_t c = 0; c < 3; ++c) p[c] += g.vertProperties[size_t(g.triVerts[t * 3 + k]) * g.numProp + c] / 3;
      const double d = look.fromWall(p);
      if (d > most) most = d, at = p;
    }
    if (most < 2e-3) continue;
    const Box box = bit.BoundingBox();
    const bool in = std::any_of(parts.begin(), parts.end(), [&](const Part& p) { return !p.skin && p.solid.BoundingBox().DoesOverlap(box) && std::any_of(p.seen.begin(), p.seen.end(), [&](const V3& s) { return look.sees(at, s); }); });
    if (in) continue;
    const Manifold off = bit.MinkowskiSum(Manifold::Cube({0.3, 0.3, 0.3}, true));
    for (Part& p : parts)
      if (!p.skin && p.solid.BoundingBox().DoesOverlap(box)) p.solid = p.solid - off;
  }
}

struct Joined {
  work::Done done;
  std::vector<int> failed;  // by number: these could not be joined
  std::vector<int> loose;   // and these hold on to nothing, though there is a wall
};

Joined join(const work::Body& body, std::vector<Part>& parts) {
  const auto change = [&](const std::vector<size_t>& which) {
    work::Change c;
    for (const size_t i : which) {
      c.adds.push_back({parts[i].solid, std::to_string(parts[i].no)});
      for (const Manifold& h : parts[i].holes)
        if (!parts[i].skin) c.pockets.push_back({h, ""});
    }
    return c;
  };
  const auto works = [&](const std::vector<size_t>& which) {
    std::vector<Manifold> all{body.solid};
    for (const size_t i : which) all.push_back(parts[i].solid);
    const Manifold m = Manifold::BatchBoolean(all, OpType::Add);
    if (m.Status() != Manifold::Error::NoError || m.IsEmpty()) return false;
    all.assign(1, m);
    for (const size_t i : which) all.insert(all.end(), parts[i].holes.begin(), parts[i].holes.end());
    const Manifold cut = all.size() > 1 ? Manifold::BatchBoolean(all, OpType::Subtract) : m;
    return cut.Status() == Manifold::Error::NoError && !cut.IsEmpty();
  };
  Joined j;
  std::vector<size_t> good;
  for (size_t i = 0; i < parts.size(); ++i) {
    stopPoint();
    Part& p = parts[i];
    // (On a skin its hole is made in it by itself: the air under the skin counts as solid while the work takes.)
    if (p.skin && !p.holes.empty()) {
      std::vector<Manifold> all{p.solid};
      all.insert(all.end(), p.holes.begin(), p.holes.end());
      p.solid = Manifold::BatchBoolean(all, OpType::Subtract);
    }
    if (p.solid.Status() != Manifold::Error::NoError || p.solid.IsEmpty() || std::any_of(p.holes.begin(), p.holes.end(), [](const Manifold& h) { return h.Status() != Manifold::Error::NoError; })) j.failed.push_back(p.no);
    else good.push_back(i);
  }
  j.done = work::applyChange(body, change(good));
  // Nothing was joined though there is a wall: then one of them stops all. Which?
  if (std::any_of(good.begin(), good.end(), [&](size_t i) { return !parts[i].skin; }) && j.done.met.empty() && !works(good)) {
    std::vector<size_t> some;
    for (const size_t i : good) {
      some.push_back(i);
      if (!works(some)) some.pop_back(), j.failed.push_back(parts[i].no);
    }
    good = some;
    j.done = work::applyChange(body, change(good));
  }
  std::sort(j.failed.begin(), j.failed.end());
  for (const size_t i : good)
    if (!parts[i].skin && std::count(j.done.loose.begin(), j.done.loose.end(), std::to_string(parts[i].no))) j.loose.push_back(parts[i].no);
  return j;
}

/** What the body itself has to say. Only the note that it was cut as a skin is left out: that is told in this tool's own words. */
void tell(json& warnings, const Joined& j) {
  for (const std::string& n : j.done.notes)
    if (n.find("cut as a thin skin") == std::string::npos) warnings.push_back(n);
}

work::Body bodyFor(const Mesh& mesh) {
  work::Body body = work::bodyOf(mesh);
  if (!body.ok()) throw StepError(body.why);
  return body;
}
double lowest(const Mesh& mesh) {
  double z = kFar;
  for (size_t i = 2; i < mesh.pos.size(); i += 3) z = std::min(z, double(mesh.pos[i]));
  return z;
}

}  // namespace

// ------------------------------------------------------------ body posts
// A post's top follows the inside of the roof wherever it is, sunk into the wall, so the
// contact is full and nothing shows through. The flare where it meets the wall follows the
// wall too. Optional gussets: ribs from the post's side up to the wall.
//
// params: type {kind, outer, hole, depth, fillet}, posts [{x, y, base?, length?, cutMark?}],
// base, length, keep, gussets, tyres? [{name, x, y, z, r, width}] (the room they turn in).
// info.stands: for each post is it made, how much of its top has the body over it (0 to 1),
// and why not when something other than a missing roof stops it.

StepOut applyPostsExact(const Mesh& mesh, const json& params, const Tape& tape) {
  const json T = params.contains("type") && params["type"].is_object() ? params["type"] : json::object();
  const double outer = num(T, "outer", 0), holeD = num(T, "hole", 0), depthT = num(T, "depth", 0), f = std::max(0.0, num(T, "fillet", 0));
  const std::string kind = T.contains("kind") && T["kind"].is_string() ? T["kind"].get<std::string>() : "screw";
  if (!(outer > 0) || !(holeD >= 0) || holeD >= outer) throw StepError("A post needs a hole smaller than the post.");
  const double base0 = num(params, "base", 0), length0 = num(params, "length", 0), keep = std::max(0.2, num(params, "keep", 0.4));
  const int gussets = std::clamp(int(num(params, "gussets", 0)), 0, 12);
  const work::Body body = bodyFor(mesh);
  const Look look(body);
  const std::vector<Tyre> tyres = tyresOf(params);
  const double R = outer / 2, rh = holeD / 2;
  json warnings = json::array(), stands = json::array();
  std::vector<Part> parts;
  const json posts = params.contains("posts") && params["posts"].is_array() ? params["posts"] : json::array();
  std::vector<std::string> places;
  int no = 0;
  for (const json& P : posts) {
    ++no;
    const double px = num(P, "x", NAN), py = num(P, "y", NAN);
    if (!std::isfinite(px) || !std::isfinite(py)) throw StepError("Post " + std::to_string(no) + " has no place on the car. Remove it and place it again.");
    const double base = num(P, "base", base0), length = num(P, "length", length0);
    const std::string at = " (at " + fixed1(px) + ", " + fixed1(py) + ")";
    places.push_back(at);
    const auto warn = [&](const std::string& what) { warnings.push_back(what + at); };
    const auto up = [&](double x, double y) { return look.along({px + x, py + y, base}, {0, 0, 1}); };

    // The roof over the middle, and how much of the top has the body over it.
    const std::vector<Span> over = up(0, 0);
    const bool sunk = !over.empty() && over[0].inside, made = !over.empty() && !sunk;
    std::vector<vec2> spots{{0, 0}};
    for (int k = 0; k < 24; ++k)
      for (const double rr : {R * 0.5, R, R + f}) spots.push_back({rr * std::cos(2 * kPi * k / 24), rr * std::sin(2 * kPi * k / 24)});
    size_t under = 0;
    for (const vec2& s : spots) under += !up(s.x, s.y).empty();
    stands.push_back({{"made", made}, {"roof", double(under) / double(spots.size())}});
    if (sunk) {
      stands.back()["why"] = "solid";
      warn("Its bottom is inside the body's own material, so it is not made. Move it, or hollow the body first");
      continue;
    }
    if (!made) {
      warn("No body above this post");
      continue;
    }
    const double innerC = base + over[0].a;
    const bool skin = over[0].skin;
    // The wall over (x, y) that belongs to the same roof: the first one, and it has to hang together with the
    // roof over the middle. (What is over a window, or a mirror beside the car, is no roof of this post.)
    // high: how high that roof is, on circles round the middle, each from the one inside it.
    const double reach = R + std::max(f, gussets > 0 ? std::max(2 * R, 3.0) : 0.0) + 0.5;
    constexpr int kTurns = 64;
    constexpr double kStep = 0.3, kClimb = 1.6;  // mm: up to this much from one circle to the next
    const int rounds = int(std::ceil((reach + 1) / kStep)) + 1;
    const auto first = [&](double x, double y, double about, Span& out) {
      const double far = std::hypot(x, y);
      for (const Span& s : up(x, y)) {
        if (base + s.b < innerC - 1 - 2 * far) continue;
        if (base + s.a > about + kClimb) return false;
        out = s;
        return true;
      }
      return false;
    };
    std::vector<double> high(size_t(kTurns * rounds), innerC);
    tbb::parallel_for(0, kTurns, [&](int t) {
      double about = innerC;
      for (int r = 1; r < rounds; ++r) {
        Span s;
        if (first(r * kStep * std::cos(2 * kPi * t / kTurns), r * kStep * std::sin(2 * kPi * t / kTurns), about, s)) about = s.inside ? std::min(about, base + s.b) : base + s.a;
        high[size_t(t * rounds + r)] = about;
      }
    });
    const auto roof = [&](double x, double y, Span& out) {
      const double turn = std::atan2(y, x) / (2 * kPi) * kTurns, round = std::min(std::hypot(x, y) / kStep, double(rounds - 1));
      const int t = (int(std::lround(turn)) + kTurns) % kTurns;
      return first(x, y, std::max(high[size_t(t * rounds + int(round))], high[size_t(t * rounds + std::min(int(round) + 1, rounds - 1))]), out);
    };
    const auto topOf = [&](const Span& s) {
      if (s.skin) return base + s.a - kUnderSkin;
      return s.inside ? base + s.b - std::max(keep, 0.4 * std::min(s.b, kThick)) : base + s.a + into(s.thick(), keep);
    };
    double innerLow = innerC, topHigh = topOf(over[0]);
    std::vector<V3> joints;  // where the column itself meets the roof
    for (size_t i = 0; i < spots.size(); ++i) {
      Span s;
      if (!roof(spots[i].x, spots[i].y, s)) continue;
      const double t = topOf(s), z = base + (s.inside ? s.b : s.a);
      topHigh = std::max(topHigh, t);
      if (s.inside) continue;
      innerLow = std::min(innerLow, z);
      if (i == 0 || (i - 1) % 3 != 2) joints.push_back({px + spots[i].x, py + spots[i].y, z});
    }
    // (Beside a steep wall the flare starts no lower than this, or the whole post would be as wide as its flare.)
    innerLow = std::max(innerLow, innerC - 1.5 * (R + f));
    const auto topAt = [&](double x, double y) {
      Span s;
      return roof(x, y, s) ? topOf(s) : double(NAN);
    };
    const auto top = [&](double x, double y) {
      Span s;
      if (roof(x, y, s)) return topOf(s);
      // Beside the roof (in a window, say) it is as high as the roof's edge towards the middle, or goes on down as
      // the roof does there. A flare or a rib slopes down there at the least, so that it keeps clear of the window.
      const double far = std::hypot(x, y);
      double k = 1;
      while (k > 0.02 && !roof(x * k, y * k, s)) k -= std::min(0.05, 0.1 / far);
      if (k <= 0.02) return topOf(over[0]);
      const double edge = topOf(s), in = std::max(0.0, k - 0.5 / far);
      const double fall = roof(x * in, y * in, s) && k > in ? (topOf(s) - edge) / (k - in) : 0;
      return edge - std::clamp(fall, far > R + 0.05 ? far : 0.0, 2 * far) * (1 - k);
    };
    const size_t told = warnings.size();
    const double topC = topOf(over[0]), autoLen = topC - base;
    if (autoLen < outer * 0.5) warn("Very short: the body is almost on the chassis here");
    const bool fixed = length > 0;
    if (fixed && length < autoLen) warn("Fixed length is " + fixed1(autoLen - length) + " mm too short to reach the chassis");
    const double zb = fixed ? topC - std::max(length, 1.0) : base;
    if ((topC - zb) / outer > 8) warn("Long and thin: it may snap; give it gussets or a thicker post type");

    // Plain shapes first: the column; where it meets the roof (at the lowest point of the
    // roof's inside under the flare) a flare out to R + f and a collar of that width; gussets.
    // Then all of it trimmed under one surface that follows the roof inside the wall: a surface
    // over a flat base cannot fold.
    const double zHigh = topHigh + 1;
    Manifold post = block(circle(R), level(zb), level(zHigh));
    if (f > 0) post = post + Manifold::Extrude(circle(R), f, 0, 0, vec2((R + f) / R)).Translate({0, 0, innerLow - f}) + block(circle(R + f), level(innerLow), level(zHigh));
    if (gussets > 0) {
      const double t = std::max(0.8, R * 0.4), len = std::max(2 * R, 3.0), drop = std::min(4.0, (topC - zb) * 0.4);
      for (int g = 0; g < gussets; ++g) {
        const double a = kPi * 2 * g / gussets + (gussets == 2 ? kPi / 2 : 0), c = std::cos(a), sn = std::sin(a);
        SimplePolygon rib;
        for (const auto& q : {vec2{R * 0.5, -t / 2}, vec2{R + len, -t / 2}, vec2{R + len, t / 2}, vec2{R * 0.5, t / 2}}) rib.push_back({q.x * c - q.y * sn, q.x * sn + q.y * c});
        post = post + block({rib}, level(innerLow - drop), level(zHigh));
      }
    }
    post = post ^ block(circle(reach), level(zb - 1), [&](double x, double y) { return besideStep(top(x, y), topAt, x, y); });
    // (On a short post the flare and the ribs would hang lower than the post itself.)
    if (post.BoundingBox().min.z < zb) post = post.TrimByPlane({0, 0, 1}, zb);

    // The tape on the inside of the walls near it (a spot in the air, on the post itself or outside is none).
    std::vector<V3> seen;
    for (int k = 0; k <= 8; ++k) seen.push_back({px, py, zb + (innerC - 0.05 - zb) * k / 8});
    Tape near;
    for (const TapeSpot& s : tape) {
      const double z = s.at[2] - std::clamp(s.at[2], zb, zHigh);
      if (std::hypot(s.at[0] - px, s.at[1] - py, z) < s.r + reach + 0.5 && look.onWall(s.at, seen)) near.push_back(s);
    }
    // Beside it a side wall, the nose or the tail may be near: nothing of it goes on through that, and where that is
    // taped it keeps a little clear of it.
    // (Where the middle is in the roof already, as just under it: further up the roof itself is the limit.)
    const auto side = [&](double a, double z, bool mindTape) {
      const V3 o{px, py, std::min(z, innerC - 0.02)}, d{std::cos(a), std::sin(a), 0};
      const std::vector<Span> s = look.along(o, d, reach);
      if (s.empty() || s[0].inside) return reach;
      if (mindTape) {
        const V3 at{o[0] + d[0] * s[0].a, o[1] + d[1] * s[0].a, o[2]};
        for (const TapeSpot& t : near)
          if (apart(at, t.at) < t.r + 0.3) return std::min(reach, s[0].a - 0.1);
      }
      return std::min(reach, s[0].skin ? s[0].a - kUnderSkin : s[0].a + into(s[0].thick(), keep));
    };
    bool close = false;
    for (double z = zb; z < innerC && !close; z += 0.5)
      for (int k = 0; k < 48 && !close; ++k) close = side(2 * kPi * k / 48, z, false) < reach;
    const auto roomBeside = [&](bool mindTape) { return roundAbout(zb - 1.5, zHigh, [&, mindTape](double a, double z) { return side(a, z, mindTape); }); };
    Manifold room = close ? roomBeside(false) : Manifold();
    if (close) post = post ^ room;
    bool covered = false;
    if (!near.empty()) {
      const Manifold before = post;
      if (close) room = roomBeside(true), post = post ^ room;
      post = post.Translate({px, py, 0});
      const Under taped = underTape(near, look, post, body.solid, joints, seen);
      if (!taped.trims.empty()) post = lessTape(post, taped.trims);
      post = post.Translate({-px, -py, 0});
      // The tape may take off a bit of the post, but not so much that it would snap there.
      covered = taped.core > 0;
      const CrossSection column(circle(R));
      for (double z = zb + 0.05; z < innerC && !covered; z += 0.25) covered = (CrossSection(post.Slice(z)) ^ column).Area() < 0.6 * (CrossSection(before.Slice(z)) ^ column).Area();
    }
    if (covered) {
      while (warnings.size() > told) warnings.erase(warnings.size() - 1);  // (how it would stand is of no use then)
      stands.back()["made"] = false, stands.back()["why"] = "tape";
      warn("Masking tape covers the place where it joins the body, so it is not made");
      continue;
    }
    post = post.Translate({px, py, 0});

    Part part;
    part.no = no, part.skin = skin, part.seen = seen;
    // The hole: a screw hole from the bottom, or a deep socket closed 0.8 mm under the top.
    if (rh > 0) {
      const double holeFrom = fixed ? std::max(zb, base) : zb;
      const double depth = kind == "socket" || !(depthT > 0) ? std::max(0.0, topC - zb - 0.8) : std::min(depthT + std::max(0.0, holeFrom - zb), topC - zb - 0.6);
      if (depth > 0) {
        Manifold hole = Manifold::Extrude(circle(rh), depth + 1).Translate({0, 0, zb - 1});
        hole = (close ? hole ^ room : hole).Translate({px, py, 0});
        // Is there something of the body just under the post, a rim or a floor? The hole does not go on into that.
        bool below = false;
        for (int k = 0; k < 144 && !below; ++k) {
          const double a = 2 * kPi * k / 48, r = (rh + 0.05) * (k / 48 + 1) / 3;
          below = !look.along({px + r * std::cos(a), py + r * std::sin(a), zb - 1}, {0, 0, 1}, 1).empty();
        }
        if (below) post = post - hole, hole = hole.TrimByPlane({0, 0, 1}, zb);
        part.holes.push_back(std::move(hole));
      }
      if (zb + depth > innerC) warn("The hole reaches into the body's wall");
    }
    // A fixed-length post's cut mark: a shallow groove at the chassis, in the post alone.
    const bool mark = !P.contains("cutMark") || !P["cutMark"].is_boolean() || P["cutMark"].get<bool>();
    if (fixed && mark && base > zb + 0.3 && base < innerC - 0.3) {
      const double g = std::min(0.15, R * 0.1);
      post = post - Manifold::Extrude((CrossSection(circle(R + 1)) - CrossSection(circle(R - g))).ToPolygons(), 2 * g).Translate({px, py, base - g});
    }
    const std::string tyre = tyreHit(tyres, post);
    if (!tyre.empty()) warn("Stands where the " + tyre + " turns. Move it");
    part.solid = std::move(post);
    parts.push_back(std::move(part));
  }
  for (size_t i = 0; i < parts.size(); ++i)
    for (size_t j = i + 1; j < parts.size(); ++j)
      if (parts[i].solid.BoundingBox().DoesOverlap(parts[j].solid.BoundingBox()) && (parts[i].solid ^ parts[j].solid).Volume() > 0.01) warnings.push_back("Posts " + std::to_string(parts[i].no) + " and " + std::to_string(parts[j].no) + " run into each other.");
  if (!posts.empty() && (outer - holeD) / 2 < 0.8) {
    char t[96];
    std::snprintf(t, sizeof t, "The post wall round the hole is only %.2f mm", (outer - holeD) / 2);
    warnings.push_back(t);
  }
  const auto info = [&](size_t made, int crumbs) { return json{{"how", "exact"}, {"made", made}, {"bodyBottom", lowest(mesh)}, {"stands", stands}, {"crumbs", crumbs}, {"warnings", warnings}}; };
  if (parts.empty()) return {mesh, info(0, 0)};

  keepInside(body, look, parts);
  Joined j = join(body, parts);
  for (const int n : j.failed) {
    stands[size_t(n - 1)]["made"] = false, stands[size_t(n - 1)]["why"] = "join";
    warnings.push_back("It could not be joined to the body, so it is not made. Move it a little" + places[size_t(n - 1)]);
  }
  for (const int n : j.loose) warnings.push_back("It does not reach the wall, so it is a loose piece. Move it" + places[size_t(n - 1)]);
  std::vector<int> loose;
  for (const Part& p : parts)
    if (p.skin && !std::count(j.failed.begin(), j.failed.end(), p.no)) loose.push_back(p.no);
  if (!loose.empty()) warnings.push_back(listed(loose, "Post", "Posts") + (loose.size() == 1 ? " is a loose piece" : " are loose pieces") + ": the body is a single thin skin there, with no wall to join to. Close the body and hollow it first.");
  tell(warnings, j);
  return {std::move(j.done.mesh), info(parts.size() - j.failed.size(), j.done.crumbs)};
}

// ------------------------------------------------------------ tabs
// Tabs that hold the body on the chassis, next to the posts, on the inside of a side wall.
//   Screw tab: a flat tab sticking inwards from the wall at the height of the chassis mount,
//              with a screw hole, and two ribs above it.
//   Clip tab:  a tab down the inside of the wall with a hook at the bottom: its flat top
//              catches under the chassis edge, its sloped bottom lets it snap on.
//   AFX mount: for 1:64 (HO) AFX-style chassis, which have a tab sticking out on each side. A
//              block with a slot the chassis tab snaps into, closed at the front and back so the
//              body cannot slide; the lip below the slot is sloped so it rides over the tab as
//              the body is pushed down.
//
// params: tabs [{kind, x, side}], screw {width, reach, thick, hole, rib}, clip {width, height,
// hook, hookHeight, gap, thick}, afx {width, thick, engage, cheek, lip, top, gap}, and
//   base:   height of the bottom of a screw tab (on the chassis mount)
//   edge:   the chassis edge from the centre line (clips), or the tip of the chassis tab (AFX)
//   catchZ: height of the underside of the chassis edge (clips), or of the chassis tab (AFX)
//   ground: the track (a clip must not reach it); keep; tyres? as for the posts.
// info.stands: for each tab is it made, how much of it has the wall behind it (0 to 1), and why it
//   is not made: solid, room (it would come out of the body), tape or join.

StepOut applyMountsExact(const Mesh& mesh, const json& params, const Tape& tape) {
  const auto sizes = [&](const char* key) { return params.contains(key) && params[key].is_object() ? params[key] : json::object(); };
  const json S = sizes("screw"), K = sizes("clip"), A = sizes("afx");
  struct { double width, reach, thick, hole, rib; } s{num(S, "width", 6), num(S, "reach", 6), num(S, "thick", 1.6), num(S, "hole", 1.6), num(S, "rib", 3)};
  struct { double width, height, hook, hookHeight, gap, thick; } k{num(K, "width", 5), num(K, "height", 6), num(K, "hook", 0.8), num(K, "hookHeight", 1.2), num(K, "gap", 0.15), num(K, "thick", 1.2)};
  struct { double width, thick, engage, cheek, lip, top, gap; } m{num(A, "width", 3), num(A, "thick", 2.5), num(A, "engage", 1), num(A, "cheek", 1), num(A, "lip", 1.2), num(A, "top", 1.5), num(A, "gap", 0.15)};
  const double base = num(params, "base", NAN), edge = num(params, "edge", NAN), catchZ = num(params, "catchZ", NAN), ground = num(params, "ground", -kFar), keep = std::max(0.2, num(params, "keep", 0.4));
  const work::Body body = bodyFor(mesh);
  const Look look(body);
  const std::vector<Tyre> tyres = tyresOf(params);
  json warnings = json::array(), stands = json::array();
  std::vector<Part> parts;
  std::vector<std::string> names;
  const json tabs = params.contains("tabs") && params["tabs"].is_array() ? params["tabs"] : json::array();
  int no = 0;
  for (const json& t : tabs) {
    ++no;
    const std::string kind = t.is_object() && t.contains("kind") && t["kind"].is_string() ? t["kind"].get<std::string>() : "";
    const bool screw = kind == "screw", clip = kind == "clip";
    if (!screw && !clip && kind != "afx") throw StepError("Tab " + std::to_string(no) + " is of an unknown kind. Remove it and place it again.");
    const std::string name = std::string(screw ? "Screw tab " : clip ? "Clip tab " : "AFX mount ") + std::to_string(no);
    names.push_back(name);
    const double tx = num(t, "x", NAN), side = num(t, "side", 1) > 0 ? 1 : -1;
    if (!std::isfinite(tx)) throw StepError(name + " has no place on the car. Remove it and place it again.");
    if (screw && !std::isfinite(base)) throw StepError("Set the height of the screw tabs.");
    if (!screw && (!std::isfinite(edge) || !std::isfinite(catchZ))) throw StepError(clip ? "Set where the chassis edge is for the clip tabs." : "Set where the chassis tabs are for the AFX mounts.");
    if (screw && !(s.width > 0 && s.reach > 0 && s.thick > 0)) throw StepError("A screw tab needs a width, a reach and a thickness above 0.");
    if (screw && s.hole > 0 && s.hole >= std::min(s.width, s.reach)) throw StepError("A screw tab needs a hole smaller than the tab.");
    if (clip && !(k.width > 0 && k.height > 0 && k.thick > 0 && k.hookHeight > 0)) throw StepError("A clip tab needs a width, a height, a thickness and a hook height above 0.");
    if (kind == "afx" && !(m.width > 0 && m.thick > 0 && m.engage > 0 && m.cheek > 0 && m.lip > 0 && m.top > 0)) throw StepError("An AFX mount needs sizes above 0.");
    const auto warn = [&](const std::string& what) { warnings.push_back(name + ": " + what); };

    // Where it goes: along the car, up, and how far from the centre line the wall has to be.
    const double half = (screw ? s.width : clip ? k.width : m.width + 2 * (m.gap + m.cheek)) / 2, x0 = tx - half, x1 = tx + half;
    const double zl = catchZ - m.gap / 2, zh = catchZ + m.thick + m.gap / 2, face = clip ? edge + k.gap : edge - m.engage, back = edge + m.gap;
    const double z0 = screw ? base : clip ? catchZ - k.hookHeight : zl - m.lip, z1 = screw ? base + s.thick : clip ? catchZ + k.height : zh + m.top;
    const double need = screw ? s.reach + 0.5 : clip ? face + k.thick : back + 0.5;

    // The side wall there, by many looks from beside the car: of each the wall that has room
    // for the tab before it. Their middle value is where the wall is, whatever a few of them met
    // (a post, a mirror, the edge of a window).
    struct Wall { double in, out; bool skin; };
    const double from = look.halfWidth() + 5;
    const auto walls = [&](double x, double z, bool* full = nullptr) {
      std::vector<Wall> w;  // the outermost first
      for (const Span& p : look.along({x, side * from, z}, {0, -side, 0}, from)) {
        if (from - p.b > 0.01) w.push_back({from - p.b, from - p.a, p.skin});
        else if (full) *full = true;
      }
      return w;
    };
    // The outside of what is solid up to the centre line.
    const auto middleOut = [&](double x, double z) {
      for (const Span& p : look.along({x, side * from, z}, {0, -side, 0}, from))
        if (from - p.b <= 0.01) return from - p.a;
      return 0.0;
    };
    constexpr int kAlong = 9, kUp = 7;
    // (A little inside its edges, where a look would run along the end of a wall.)
    const auto alongAt = [&](int c) { return x0 + (x1 - x0) * (0.01 + 0.98 * c / (kAlong - 1)); };
    const auto upAt = [&](int r) { return z0 + (z1 - z0) * (0.01 + 0.98 * r / (kUp - 1)); };
    std::vector<double> rows(kUp, NAN);  // the middle value at each height
    std::vector<std::vector<Wall>> grid;
    size_t full = 0;
    for (int r = 0; r < kUp; ++r) {
      std::vector<double> here;
      for (int c = 0; c < kAlong; ++c) {
        bool f = false;
        const auto w = walls(alongAt(c), upAt(r), &f);
        full += f;
        double best = NAN;
        for (const Wall& q : w)
          if (q.in >= need) best = q.in;  // (the innermost with room)
        if (std::isnan(best) && !w.empty()) best = w[0].in;
        if (!std::isnan(best)) here.push_back(best);
        grid.push_back(w);
      }
      if (here.size() * 2 >= size_t(kAlong)) rows[size_t(r)] = middle(here);
    }
    const bool solid = full * 2 > grid.size();
    std::vector<double> known;
    for (const double r : rows)
      if (!std::isnan(r)) known.push_back(r);
    json stand{{"made", false}, {"wall", 0.0}};
    if (solid || known.size() * 2 < size_t(kUp)) {
      if (solid) stand["why"] = "solid";
      stands.push_back(stand);
      warn(solid ? "the body is solid here, so there is no room for it. Hollow the body first." : "there is no side wall next to it, so it is not made. Move it.");
      continue;
    }
    // The inside of the wall at any height, along the middle values.
    const auto insideAt = [&](double z) {
      const double at = std::clamp((z - z0) / (z1 - z0), 0.0, 1.0) * (kUp - 1);
      int a = int(at), b = std::min(a + 1, kUp - 1);
      while (a > 0 && std::isnan(rows[size_t(a)])) --a;
      while (b < kUp - 1 && std::isnan(rows[size_t(b)])) ++b;
      const double p = rows[size_t(a)], q = rows[size_t(b)];
      return std::isnan(p) ? q : std::isnan(q) || a == b ? p : p + (q - p) * std::clamp((at - a) / (b - a), 0.0, 1.0);
    };
    // The same wall in one look: the one nearest to that, if it is not further out than a tab reaches.
    const auto nearestTo = [&](const std::vector<Wall>& w, double want, Wall& out) {
      double best = kFar;
      for (const Wall& q : w) {
        const double off = std::max({q.in - want, want - q.out, 0.0});
        if (off < best) best = off, out = q;
      }
      return best <= kThick;
    };
    const auto ends = [&](const Wall& w) { return w.skin ? w.in - kUnderSkin : w.in + into(w.out - w.in, keep); };
    const double rib = screw && s.rib > 0 ? s.rib : 0, high = z1 + rib;
    // Does the wall go on past (x, z), so that a look through there met only a window, a slit or a wheel arch in it?
    // Then it has wall on both sides, or above it.
    const auto opening = [&](double x, double z) {
      const auto met = [&](double x2, double z2) {
        Wall w{};
        return nearestTo(walls(x2, z2), insideAt(z2), w);
      };
      bool before = false, behind = false, above = false;
      for (double at = x - 0.4; at > x0 - kThick && !before; at -= 0.4) before = met(at, z);
      for (double at = x + 0.4; at < x1 + kThick && before && !behind; at += 0.4) behind = met(at, z);
      for (double at = z + 0.4; at < high + kThick && !(before && behind) && !above; at += 0.4) above = met(x, at);
      return (before && behind) || above;
    };
    // Where along the tab the wall is sure: the middle, or the place nearest to it with the most wall.
    double sure = tx;
    {
      size_t most = 0;
      for (int c = 0; c < kAlong; ++c) {
        const int at = kAlong / 2 + (c % 2 ? -(c + 1) / 2 : c / 2);  // (the middle first)
        size_t n = 0;
        Wall w{};
        for (int r = 0; r < kUp; ++r) n += nearestTo(grid[size_t(r * kAlong + at)], insideAt(upAt(r)), w);
        if (n > most) most = n, sure = alongAt(at);
      }
    }
    // How far out a tab may go at (x, z). Not a number: nothing of it stays there, for there it would be outside the body.
    const auto limit = [&](double x, double z) {
      bool toCentre = false;
      std::vector<Wall> w = walls(x, z, &toCentre);
      if (toCentre) w.push_back({0, middleOut(x, z), false});
      const double want = insideAt(z);
      Wall own{};
      if (nearestTo(w, want, own)) {
        // (A look that runs along in the roof meets a wall that starts far in, or at the centre line: there it goes on in it.)
        if (own.skin || own.in >= want) return ends(own);
        return std::max(ends(own), want < own.out ? want + into(own.out - want, keep) : own.out - std::max(keep, 0.4 * std::min(own.out - own.in, kThick)));
      }
      if (!w.empty() && w[0].in > want) return want;
      // No wall where it should be, but something further in: the nose, the tail, the roof over a rib. (Or a post
      // seen through a window: then one can go straight to behind it from where the wall is sure.)
      if (!w.empty()) {
        const double y0 = w[0].out + 0.05, far = std::fabs(x - sure);
        bool through = false;
        if (nearestTo(walls(sure, z), insideAt(z), own))
          for (int q = 0; q < 6 && !through; ++q) {
            const double y = y0 + (own.in - 0.05 - y0) * q / 5;
            through = y >= y0 && look.along({sure, side * y, z}, {x > sure ? 1.0 : -1.0, 0, 0}, far).empty();
          }
        if (!through) return ends(w[0]);
      }
      return opening(x, z) ? want : double(NAN);
    };
    // Is there still car further on, at any height and also nearer to the middle?
    const auto goesOn = [&](double x, double y, double z, double dir) {
      for (int q = 0; q <= 8; ++q)
        for (const double y2 : {y, y * 0.6, y * 0.2})
          if (!look.along({x, side * y2, z + (look.top() - z) * q / 9}, {dir, 0, 0}).empty()) return true;
      return false;
    };
    // The same along the car: from where the wall is sure, up to the nose or the tail.
    const auto reachTo = [&](double dir, double y, double z) {
      const double far = (dir > 0 ? x1 - sure : sure - x0) + 0.5;
      const double most = limit(sure, z);
      if (std::isnan(most)) return far;
      Wall own{};
      const double w = nearestTo(walls(sure, z), insideAt(z), own) ? own.in : most;
      const double from2 = std::min(y, w - 0.05);
      // Is what it met only the side wall, where that bends or steps in a little? How far the tab goes into that is known already (limit).
      const auto sideWall = [&](const Span& p, double y2, double z2) {
        Wall bend{};
        return nearestTo(walls(sure + dir * (p.a + 0.05), z2), insideAt(z2), bend) && bend.in > y2 - kThick / 2 && bend.in < y2 + 0.1;
      };
      const std::vector<Span> met = look.along({sure, side * from2, z}, {dir, 0, 0});
      for (size_t i = 0; i < met.size(); ++i) {
        const Span& p = met[i];
        if (p.inside) continue;
        if (p.a >= far) return far;
        if (sideWall(p, from2, z)) continue;
        // Something that stands in the car, such as a post? One can go round it, and the body goes on behind it.
        const double past = p.b + 0.05;
        bool round = false;
        for (int q = 0; q < 8 && !round && i + 1 < met.size() && past < far; ++q) {
          const double y2 = from2 * q / 8;
          round = look.along({sure, side * y2, z}, {dir, 0, 0}, past).empty() && look.along({sure + dir * past, side * y2, z}, {0, side, 0}, from2 - y2).empty();
        }
        // (As deep as it goes, not only the 3 mm of a thick wall: under a gently sloping roof this look runs along in it.)
        if (!round) return p.skin ? p.a - kUnderSkin : p.a + std::max(p.thick() - std::max(keep, 0.4 * p.thick()), std::min(0.15, p.thick() / 2));
      }
      if (!met.empty() && !(met.size() == 1 && met[0].inside)) return far;
      // Nothing at all before it. In an opening, such as a grille, it ends level with the inside of the wall round that.
      for (const double r : {1.0, 2.5, 4.0}) {
        std::vector<double> round;  // (most of the looks beside it, and their middle value: one can meet a small thing on the side wall)
        for (int k = 0; k < 8; ++k) {
          const double y2 = std::min(from2 + r * std::cos(k * kPi / 4), w - 0.05), z2 = z + r * std::sin(k * kPi / 4);
          for (const Span& p : look.along({sure, side * y2, z2}, {dir, 0, 0})) {
            if (!p.inside && sideWall(p, y2, z2)) continue;
            if (!p.inside && p.a < far) round.push_back(p.a);
            break;
          }
        }
        if (round.size() >= 5) return middle(round);
      }
      // Under a bumper it ends where the body ends: nothing above it any more, and nothing ahead at any height. (In
      // the middle of an open car there is nothing above it either, but there is a tail behind it.)
      const auto inCar = [&](double at) {
        const double x = sure + dir * at;
        if (!look.along({x, side * from2, z}, {0, 0, 1}).empty()) return true;
        return goesOn(x, from2, z, dir);
      };
      if (inCar(0))
        for (double at = 0.25; at < far; at += 0.25)
          if (!inCar(at)) return std::max(0.0, at - 0.25 - keep);
      return far;
    };
    // And up: under the outermost thing over (x, y), when that is no higher than the tab.
    const auto topAt = [&](double x, double y) {
      Wall own{};
      const double w = nearestTo(walls(x, z0), insideAt(z0), own) ? own.in : insideAt(z0);
      const std::vector<Span> met = look.along({x, side * std::min(y, w - 0.05), z0}, {0, 0, 1});
      if (met.empty() || met.back().inside || z0 + met.back().a > high + 0.5) return high + 1;
      const Span& p = met.back();
      return std::min(high + 1, z0 + (p.skin ? p.a - kUnderSkin : p.a + p.thick() - std::max(keep, 0.4 * p.thick())));
    };
    size_t held = 0, skins = 0;
    std::vector<V3> joints;
    for (int r = 0; r < kUp; ++r)
      for (int c = 0; c < kAlong; ++c) {
        const double x = alongAt(c), z = upAt(r);
        Wall w{};
        if (!nearestTo(grid[size_t(r * kAlong + c)], insideAt(z), w)) continue;
        ++held, skins += w.skin;
        joints.push_back({x, side * w.in, z});
      }
    stand["wall"] = double(held) / double(grid.size());

    const double wall = screw ? middle(known) : *std::min_element(known.begin(), known.end()), inner = wall - s.reach;
    if (!screw && wall < need) {
      stands.push_back(stand);
      warn(clip ? "the body is too close to the chassis edge here for a clip, so it is not made." : "the body is too close to the chassis tab here for an AFX mount, so it is not made.");
      continue;
    }
    const size_t told = warnings.size();
    const auto leftOut = [&](const char* why, const std::string& what) {
      while (warnings.size() > told) warnings.erase(warnings.size() - 1);  // (how it would stand is of no use then)
      stand["why"] = why, stands.push_back(stand);
      warn(what);
    };
    if (screw && inner < 0.5) warn("it reaches past the centre line.");
    if (screw && s.hole > 0 && s.reach / 2 - s.hole / 2 < 0.8) warn("little material round the screw hole.");
    if (!screw && z0 < ground + 0.3) warn("it reaches the track.");

    // Its shape as (out from the centre line, up), swept along the car; its outer side well past the wall.
    double far = 0;
    for (const double r : known) far = std::max(far, r);
    far += 2 * kThick + 1;
    const auto swept = [&](const SimplePolygon& outline, double a0, double a1) {
      manifold::mat3x4 T;
      T[0] = {0, side, 0}, T[1] = {0, 0, 1}, T[2] = {1, 0, 0}, T[3] = {a0, 0, 0};
      return Manifold::Extrude({outline}, a1 - a0).Transform(T);
    };
    Manifold tab, vital;  // vital: what it does its work with, the ring round the hole, the hook, or the ends of the slot
    if (screw) {
      const double top = base + s.thick;
      tab = swept({{inner, base}, {far, base}, {far, top}, {inner, top}}, x0, x1);
      const auto plug = [&](double r) { return Manifold::Extrude(circle(r, 0, 0, 32), s.thick + 2).Translate({tx, side * (inner + s.reach / 2), base - 1}); };
      if (s.hole > 0) tab = tab - plug(s.hole / 2);
      vital = tab ^ plug(s.hole / 2 + 0.5);
      // Two ribs above the tab, either side of the hole, as high at the wall as they are set.
      if (s.rib > 0) {
        const double rw = std::min(1.2, s.width * 0.2), a = inner + s.reach * 0.55;
        for (const double r0 : {x0, x1 - rw}) {
          Wall w{};
          const double at = nearestTo(walls(r0 + rw / 2, high), wall, w) ? std::max(a + 0.2, w.in) : wall;
          tab = tab + swept({{a, top - 0.01}, {far, top - 0.01}, {far, high}, {at, high}}, r0, r0 + rw);
        }
      }
    } else if (clip) {
      tab = swept({{face, z0}, {far, z0}, {far, z1}, {face, z1}, {face, catchZ}, {face - k.hook, catchZ}}, x0, x1);
      vital = tab ^ swept({{face - k.hook - 1, z0 - 1}, {face + 0.3, z0 - 1}, {face + 0.3, catchZ}, {face - k.hook - 1, catchZ}}, x0 - 1, x1 + 1);
    } else {
      // The slot: as high as the chassis tab and as wide, with a little play; the tab's tip goes `engage`
      // deep into the mount, the slot's back leaves room past the tip. Its ends are closed, so the body
      // cannot slide along the tab.
      const double slope = std::min(m.lip * 0.8, m.engage);
      tab = swept({{face + slope, z0}, {far, z0}, {far, z1}, {face, z1}, {face, zh}, {back, zh}, {back, zl}, {face, zl}, {face, z0 + slope}}, x0, x1);
      for (const double e : {x0, x1 - m.cheek}) tab = tab + swept({{face, zl - 0.01}, {back + 0.01, zl - 0.01}, {back + 0.01, zh + 0.01}, {face, zh + 0.01}}, e, e + m.cheek);
      vital = tab ^ swept({{face - 1, z0 - 1}, {back, z0 - 1}, {back, z1 + 1}, {face - 1, z1 + 1}}, x0 - 1, x1 + 1);
    }
    // Trimmed under the outside, along the real wall.
    manifold::mat3x4 out;
    out[0] = {1, 0, 0}, out[1] = {0, 0, 1}, out[2] = {0, side, 0}, out[3] = {0, 0, 0};
    const double inmost = std::min(screw ? inner : clip ? face - k.hook : face, 0.0) - 1;
    const Polygons all{{{x0 - 0.5, z0 - 0.5}, {x1 + 0.5, z0 - 0.5}, {x1 + 0.5, high + 0.5}, {x0 - 0.5, high + 0.5}}};
    const auto within = [&](const std::function<double(double, double)>& to) {
      return block(all, level(inmost), [&](double x, double z) {
        const double at = to(x, z);
        return std::isnan(at) ? inmost : besideStep(at, to, x, z);
      }).Transform(out);
    };
    const double whole = (tab ^ within([&](double x, double z) {
      const double at = limit(x, z);
      return std::isnan(at) ? insideAt(z) : at;
    })).Volume();
    tab = tab ^ within(limit);
    // And between the nose and the tail, when one of them is near.
    bool close = false;
    for (int y = 0; y <= 12 && !close; ++y)
      for (int z = 0; z <= 12 && !close; ++z)
        for (const double dir : {-1.0, 1.0}) close = close || reachTo(dir, std::max(0.0, inmost + 1) + (wall - std::max(0.0, inmost + 1)) * y / 12, z0 + (high - z0) * (0.01 + 0.98 * z / 12)) < (dir > 0 ? x1 - sure : sure - x0);
    if (close) {
      manifold::mat3x4 along;
      along[0] = {0, side, 0}, along[1] = {0, 0, 1}, along[2] = {1, 0, 0}, along[3] = {sure, 0, 0};
      const double y0 = inmost + 0.5;
      const auto to = [&](double dir) { return [&, dir](double y, double z) { return reachTo(dir, std::max(0.0, y), z); }; };
      const auto front = to(-1), rear = to(1);
      tab = tab ^ block({{{y0, z0 - 0.5}, {far, z0 - 0.5}, {far, high + 0.5}, {y0, high + 0.5}}}, [&](double y, double z) { return -besideStep(front(y, z), front, y, z); }, [&](double y, double z) { return besideStep(rear(y, z), rear, y, z); }).Transform(along);
    }
    bool low = false;
    for (int x = 0; x <= 12 && !low; ++x)
      for (int y = 0; y <= 12 && !low; ++y) low = topAt(x0 + (x1 - x0) * x / 12, std::max(0.0, inmost + 1) + (wall + 1 - std::max(0.0, inmost + 1)) * y / 12) < high;
    if (low) {
      manifold::mat3x4 over;
      over[0] = {1, 0, 0}, over[1] = {0, side, 0}, over[2] = {0, 0, 1}, over[3] = {0, 0, 0};
      const double y0 = inmost + 0.5;
      tab = tab ^ block({{{x0 - 0.5, y0}, {x1 + 0.5, y0}, {x1 + 0.5, far}, {x0 - 0.5, far}}}, level(z0 - 1), [&](double x, double y) { return besideStep(topAt(x, y), topAt, x, y); }).Transform(over);
    }
    // Before the nose or behind the tail there can be something at its side too, such as the corner of a bumper, that
    // looks like a side wall. There nothing is ahead of it, and the car's own end is close behind it.
    int outside = 0;
    for (int y = 0; y < 5; ++y)
      for (int z = 0; z < 5; ++z) {
        const double yo = std::max(0.0, inmost + 1) + (wall - 0.1 - std::max(0.0, inmost + 1)) * y / 4;
        const V3 o{sure, side * yo, z0 + (z1 - z0) * (0.02 + 0.96 * z / 4)};
        for (const double dir : {-1.0, 1.0}) {
          const std::vector<Span> back = look.along(o, {-dir, 0, 0}, x1 - x0 + kThick);
          if (!back.empty() && !back[0].inside && look.along(o, {dir, 0, 0}).empty() && !goesOn(sure, yo, o[2], dir)) ++outside;
        }
      }
    if (outside > 2) tab = Manifold();
    const auto left = [&](const Manifold& of) { return of.IsEmpty() ? 1.0 : (of ^ tab).Volume() / of.Volume(); };
    const bool useless = tab.IsEmpty() || left(vital) < (screw ? 0.95 : 0.75) || tab.Volume() < 0.5 * whole;
    if (useless) {
      leftOut("room", "only a part of it would fit inside the body here, so it is not made. Move it.");
      continue;
    }
    if (held * 10 < grid.size() * 9) warn("only part of it has the wall behind it. Move it.");
    else if (tab.Volume() < 0.9 * whole) warn("a part of it is left off, or it would come out of the body. Move it.");
    std::vector<V3> seen;
    for (const double x : {sure, alongAt(0), alongAt(kAlong - 1)}) {
      const size_t known = seen.size();  // (at its ends only what can be seen from where the wall is sure: the rest may be before the nose)
      for (const double y : {std::max(0.1, inmost + 1), (std::max(0.1, inmost + 1) + wall) / 2, wall - 0.3})
        for (const double z : {upAt(0), upAt(kUp / 2), upAt(kUp - 1), high - 0.05}) {
          const V3 p{x, side * y, z};
          if (x == sure || std::any_of(seen.begin(), seen.begin() + std::ptrdiff_t(std::min<size_t>(known, 12)), [&](const V3& s) { return look.sees(s, p); })) seen.push_back(p);
        }
    }
    const Under taped = underTape(tape, look, tab, body.solid, joints, seen);
    bool covered = taped.core > 0.25;
    if (!covered && !taped.trims.empty()) {
      const double was = tab.Volume(), had = left(vital);
      tab = lessTape(tab, taped.trims);
      covered = tab.IsEmpty() || left(vital) < (screw ? 0.95 : 0.75) * had || tab.Volume() < 0.5 * was;
    }
    if (covered) {
      leftOut("tape", "masking tape covers the place where it joins the wall, so it is not made.");
      continue;
    }
    const std::string tyre = tyreHit(tyres, tab);
    if (!tyre.empty()) warn("it stands where the " + tyre + " turns. Move it.");
    stand["made"] = true;
    stands.push_back(stand);
    Part part;
    part.no = no, part.solid = std::move(tab), part.skin = skins * 2 > held, part.seen = seen;
    parts.push_back(std::move(part));
  }
  const auto info = [&](size_t made, int crumbs) { return json{{"how", "exact"}, {"made", made}, {"bodyBottom", lowest(mesh)}, {"stands", stands}, {"crumbs", crumbs}, {"warnings", warnings}}; };
  if (parts.empty()) return {mesh, info(0, 0)};

  keepInside(body, look, parts);
  Joined j = join(body, parts);
  for (const int n : j.failed) {
    stands[size_t(n - 1)]["made"] = false, stands[size_t(n - 1)]["why"] = "join";
    warnings.push_back(names[size_t(n - 1)] + ": it could not be joined to the body, so it is not made. Move it a little.");
  }
  for (const int n : j.loose) warnings.push_back(names[size_t(n - 1)] + ": it does not reach the wall, so it is a loose piece. Move it.");
  std::vector<int> loose;
  for (const Part& p : parts)
    if (p.skin && !std::count(j.failed.begin(), j.failed.end(), p.no)) loose.push_back(p.no);
  if (!loose.empty()) warnings.push_back(listed(loose, "Tab", "Tabs") + (loose.size() == 1 ? " is a loose piece" : " are loose pieces") + ": the body is a single thin skin there, with no wall to join to. Close the body and hollow it first.");
  tell(warnings, j);
  return {std::move(j.done.mesh), info(parts.size() - j.failed.size(), j.done.crumbs)};
}

}  // namespace anvil
