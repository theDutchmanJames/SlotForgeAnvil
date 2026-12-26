// Windows (Anvil 2.0): every window cut, sunk, filled or given a seat, from the
// smooth surface its glass follows (glass.h). Each becomes a thin solid laid on
// that surface: what is added goes on first, then everything is cut at once.
//
// Per window (the outlines come from the page, src/geometry/windows.ts):
//   recess  painted glass: the outline sunk a little, the wall behind kept whole
//   fill    a painted pane across an opening, joined to the body
//   open    an opening right through the wall; glass on the outside gets a
//           smaller one (overlap), flush and set-in glass a seat round it too
//   was     the edge of a hole the model has, when the window gets another shape there:
//           that hole is closed first, level with the body
//   openedBy "master"  the Master Hollow opened it: not cut again, only told as open
// What stands low on the glass (a wiper) goes with it; what stands high (a door
// mirror) stays. Nothing under masking tape changes. A body that is not one
// closed solid is handed back with info.fallback.
#include <algorithm>
#include <chrono>
#include <cmath>
#include <string>
#include <vector>

#include <manifold/cross_section.h>
#include <manifold/manifold.h>

#include "glass.h"
#include "masterheal.h"
#include "mesh.h"
#include "rays.h"
#include "steps.h"
#undef near
#undef far

namespace anvil {

Mesh finishedSolid(const manifold::Manifold& body, int& crumbs, const std::vector<manifold::Box>& regions, const Mesh* before);  // windowcut.cpp

using glass::V3;
using manifold::CrossSection;
using manifold::JoinType;
using manifold::Manifold;
using manifold::OpType;
using manifold::Polygons;
using manifold::SimplePolygon;
using manifold::vec3;
using manifold::MeshGL64;

namespace {
constexpr double kBehind = 6;  // mm: how close behind an opening a skin all over it still closes it
// The body as one closed solid; empty when it is not one.
Manifold solidOf(const Mesh& mesh) {
  MeshGL64 gl;
  gl.numProp = 3;
  gl.vertProperties.assign(mesh.pos.begin(), mesh.pos.end());
  gl.triVerts.assign(mesh.idx.begin(), mesh.idx.end());
  gl = gl.Merge();  // (it hands back the joined mesh)
  Manifold m(gl);
  if (m.Status() != Manifold::Error::NoError || m.IsEmpty() || !(m.Volume() > 0)) return Manifold();
  return m.AsOriginal();
}
glass::Depth flatDepth(double d) {
  return [d](double, double) { return d; };
}

// The pieces with something in them (a shut-in hollow is none): their volume and middle.
struct Piece {
  double volume;
  V3 mid;
};
std::vector<Piece> piecesOf(const Mesh& m) {
  const Parts now = partsOf(m.faceCount(), pairEdges(m.idx, m.vertexCount(), &m.pos).twins);
  std::vector<Piece> all(now.sizes.size(), Piece{0, {0, 0, 0}});
  for (size_t f = 0; f < m.faceCount(); ++f) {
    const float *a = &m.pos[size_t(m.idx[f * 3]) * 3], *b = &m.pos[size_t(m.idx[f * 3 + 1]) * 3], *d = &m.pos[size_t(m.idx[f * 3 + 2]) * 3];
    Piece& p = all[now.part[f]];
    p.volume += (a[0] * (double(b[1]) * d[2] - double(b[2]) * d[1]) - a[1] * (double(b[0]) * d[2] - double(b[2]) * d[0]) + a[2] * (double(b[0]) * d[1] - double(b[1]) * d[0])) / 6;
    for (int k = 0; k < 3; ++k) p.mid[k] += (double(a[k]) + b[k] + d[k]) / 3 / now.sizes[now.part[f]];
  }
  all.erase(std::remove_if(all.begin(), all.end(), [](const Piece& p) { return p.volume < 1; }), all.end());
  return all;
}
}  // namespace

StepOut applyWindowsExact(const Mesh& mesh, const nlohmann::json& params, const Tape& tape) {
  const auto fallback = [&](const std::string& why) { return StepOut{mesh, {{"fallback", true}, {"why", why}}}; };
  if (!params.contains("outlines") || !params["outlines"].is_array()) return fallback("no outlines");
  const auto num = [&](const char* k, double d) { return params.contains(k) && params[k].is_number() ? params[k].get<double>() : d; };
  const double recess = num("recess", 0.3), minWall = num("minWall", 0.6), relief = num("relief", 0), pane = num("pane", 1);
  const bool widen = params.value("openSeat", std::string("lip")) == "frame";
  auto last = std::chrono::steady_clock::now();
  nlohmann::json times = nlohmann::json::object();
  const auto took = [&](const char* what) {
    const auto now = std::chrono::steady_clock::now();
    times[what] = std::round(std::chrono::duration<double>(now - last).count() * 100) / 100, last = now;
  };
  // Windows the Master Hollow opened stay as it cut them. With nothing else to do the body is handed back as it is.
  const auto byMaster = [](const nlohmann::json& w) { return w.value("openedBy", std::string()) == "master" && w.value("state", std::string("open")) == "open"; };
  const auto& asked = params["outlines"];
  const bool work = asked.empty() || std::any_of(asked.begin(), asked.end(), [&](const nlohmann::json& w) { return !byMaster(w); });
  Manifold body = work ? solidOf(mesh) : Manifold();
  if (work && (body.IsEmpty() || !(body.Volume() > 0))) return fallback("the body is not one closed solid");

  took("solid");
  const RayCaster cast(mesh.pos, mesh.idx);
  took("rays");
  nlohmann::json warnings = nlohmann::json::array(), report = nlohmann::json::array();
  int cut = 0, already = 0, passed = 0, shut = 0, rebates = 0, recessed = 0, outside = 0, widened = 0, filled = 0;
  struct Change {
    std::string name;
    std::vector<Manifold> adds, subs;
    glass::Surface surface;
    Polygons hole;  // what must be open afterwards
    double over = 0;  // mm of its edge laid over something that stands up through the glass and stays
  };
  std::vector<Change> changes, opened;  // opened: by the Master Hollow; only their holes count here
  for (const auto& w : params["outlines"]) {
    Change c;
    c.name = w.value("name", std::string("Window"));
    const std::string state = w.value("state", std::string("open"));
    std::vector<V3> pts;
    for (const auto& p : w["points"]) pts.push_back({p[0].get<double>(), p[1].get<double>(), p[2].get<double>()});
    if (pts.size() < 3) continue;
    // Another shape where the model has a hole: the hole is closed, and the window is made in that.
    glass::Surface held;
    bool refit = false;
    if (w.contains("was") && w["was"].contains("points") && !byMaster(w)) {
      const auto& h = w["was"];
      std::vector<V3> rim;
      for (const auto& p : h["points"]) rim.push_back({p[0].get<double>(), p[1].get<double>(), p[2].get<double>()});
      if (rim.size() >= 3) {
        const glass::Frame at = glass::frameOf(rim, {h["normal"][0].get<double>(), h["normal"][1].get<double>(), h["normal"][2].get<double>()});
        SimplePolygon edge;
        for (const V3& p : rim) edge.push_back(at.flat(p));
        const CrossSection hole = glass::oneRing(CrossSection(glass::ccw(edge)));
        if (hole.Area() > 0) held = glass::fitGlass(mesh, cast, at, rim, hole.ToPolygons(), num("depth", 0));
        if (hole.Area() > 0 && held.open > 0.3) {
          refit = true;
          // (level with the body up to the edge, and a wider ring behind it that holds it in the frame)
          c.adds.push_back(between(hole.Offset(0.15, JoinType::Round).ToPolygons(), held, glass::Depth([](double, double) { return 0.02; }), glass::Depth([pane](double, double) { return pane; })));
          c.adds.push_back(between(hole.Offset(0.6, JoinType::Round).ToPolygons(), held, glass::Depth([](double, double) { return 0.15; }), glass::Depth([pane](double, double) { return pane; })));
        }
      }
    }
    const glass::Frame fr = refit ? held.fr : glass::frameOf(pts, {w["normal"][0].get<double>(), w["normal"][1].get<double>(), w["normal"][2].get<double>()});
    SimplePolygon ring;
    for (const V3& p : pts) ring.push_back(fr.flat(p));
    bool whole = true;
    const CrossSection cs = glass::oneRing(CrossSection(glass::ccw(ring)), &whole);
    const Polygons outline = cs.ToPolygons();
    if (outline.empty() || !(cs.Area() > 0) || !whole) {
      warnings.push_back(c.name + ": the outline crosses itself");
      continue;
    }
    if (refit) c.surface = held, c.surface.outline = outline, c.surface.wall = pane;
    else c.surface = glass::fitGlass(mesh, cast, fr, pts, outline, num("depth", 0));
    const glass::Surface& s = c.surface;
    const auto flat = [](double d) { return glass::Depth([d](double, double) { return d; }); };
    const auto out = [&s](double x, double y) { return -s.front.at(x, y); };
    const bool open = !refit && s.open > 0.3;
    report.push_back({{"id", w.value("id", std::string())}, {"name", c.name}, {"surface", s.source == glass::Surface::Pane ? "pane" : s.source == glass::Surface::Rim ? "rim" : "measured"}, {"cover", s.cover}, {"err", s.err}, {"wall", s.wall}, {"open", s.open}, {"standing", s.standing}});
    if (byMaster(w)) {
      report.back()["openedBy"] = "master";
      if (!open) {
        warnings.push_back(c.name + ": it is not open in this body. Run Master Hollow again");
        report.back()["shut"] = true;
      }
      c.hole = outline;
      opened.push_back(std::move(c));
      ++passed;
      continue;
    }
    if (open && s.onBody < 0.3) {
      warnings.push_back(c.name + ": the outline is not on the body. Move it, or remove it");
      report.back()["shut"] = true;
      continue;
    }

    if (state == "recess" || state == "fill") {
      const Polygons wide = cs.Offset(0.5, JoinType::Round).ToPolygons();
      // What stands high on the glass (a door mirror) keeps its foot: it is not sunk there.
      std::vector<CrossSection> feet;
      const glass::Map& f = s.foot;
      for (int y = 0; y < f.ny; ++y)
        for (int x = 0; x < f.nx;) {
          int e = x;
          while (e < f.nx && f.v[size_t(y) * f.nx + e] > 0) ++e;
          if (e > x) feet.push_back(CrossSection::Square({(e - x) * f.g, f.g * 1.02}).Translate({f.x0 + (x - 0.5) * f.g, f.y0 + (y - 0.51) * f.g}));
          x = std::max(e, x + 1);
        }
      CrossSection sunk = cs;
      if (!feet.empty()) sunk = cs - CrossSection::BatchBoolean(feet, OpType::Add).Offset(0.3, JoinType::Round).Simplify(0.05);
      if (open || (state == "fill" && s.open > 0.02)) {
        // A painted pane across the opening, a little in from the outside, joined all round:
        // the ring round it starts in the frame, so it holds however far the pane sinks.
        c.adds.push_back(between(wide, s, flat(std::min(recess, 0.15)), flat(recess + pane)));
        if (sunk.Area() > 0.01) c.subs.push_back(between(sunk.ToPolygons(), s, out, flat(recess)));
        ++filled;
      } else if (state == "fill") {
        ++shut;  // (it has its glass)
        continue;
      } else {
        if (!s.solid) c.adds.push_back(between(wide, s, flat(std::min(recess, 0.15)), flat(s.wall + recess)));
        if (sunk.Area() > 0.01) c.subs.push_back(between(sunk.ToPolygons(), s, out, flat(recess)));
        ++recessed;
      }
      changes.push_back(std::move(c));
      continue;
    }

    const double thick = w.value("thick", 1.0), setback = std::max(0.0, w.value("setback", 0.0)), overlap = w.value("overlap", 0.0);
    const bool rebate = w.value("rebate", false);
    const double seat = thick + setback;
    // An opening the model already has stays as it is, unless its frame is widened for a seat.
    if (open && !(rebate && widen)) {
      ++already;
      continue;
    }
    if (s.solid) {
      warnings.push_back(c.name + ": the body is solid here. Hollow the body first, then this window can open");
      continue;
    }
    c.hole = outline;
    for (size_t i = 0; i < pts.size(); ++i) {
      const V3 &p = pts[i], &q = pts[(i + 1) % pts.size()];
      const auto at = fr.flat(p);
      if (s.front.at(at.x, at.y) < 1 && s.depth(at.x, at.y) - fr.depth(p) > 1) c.over += std::hypot(q[0] - p[0], q[1] - p[1], q[2] - p[2]);
    }
    if (overlap > 0) {
      const CrossSection smaller = cs.Offset(-overlap, JoinType::Round);
      if (!(smaller.Area() > cs.Area() * 0.1)) {
        warnings.push_back(c.name + ": the window is too small for a " + std::to_string(overlap).substr(0, 4) + " mm overlap: make the overlap smaller");
        continue;
      }
      c.hole = smaller.ToPolygons();
      ++outside;
    }
    if (rebate) {
      // The wall behind the seat first (at least minWall of it), then the seat.
      const CrossSection pocket = glass::withRelief(cs, relief);
      const Polygons behind = pocket.Offset(open ? 0.5 : 0.3, JoinType::Round).ToPolygons();
      c.adds.push_back(between(behind, s, flat(0.05), flat(seat + minWall)));
      c.subs.push_back(between(pocket.ToPolygons(), s, out, flat(seat)));
      ++rebates;
      if (open) ++widened;
    }
    // (beside the old hole the body's own wall is still there: through that too)
    const double least = std::max(rebate ? seat + minWall + 0.4 : 0.0, refit ? std::max(num("depth", 0), pane + 1.5) : 0.0);
    c.subs.push_back(between(c.hole, s, out, [&s, least](double x, double y) { return std::max(least, s.back.at(x, y)); }));
    if (s.standing > 0.5) warnings.push_back(c.name + ": what stood on the glass, such as a wiper, went with it");
    if (s.source == glass::Surface::Measured) warnings.push_back(c.name + ": its glass is not smooth. Check how it came out");
    ++cut;
    changes.push_back(std::move(c));
  }
  nlohmann::json info{{"how", "exact"}, {"cut", cut}, {"alreadyOpen", already}, {"byMaster", passed}, {"alreadyShut", shut}, {"recessed", recessed}, {"rebates", rebates}, {"outside", outside}, {"filled", filled}, {"crumbs", 0}, {"thickened", 0}, {"widened", widened}};
  if (changes.empty()) {
    info["warnings"] = warnings, info["windows"] = report;
    return {mesh, info};
  }

  // What goes behind one window stays out of the opening of the next.
  for (Change& c : changes) {
    if (c.adds.empty()) continue;
    std::vector<const Change*> others;
    for (const auto* list : {&changes, &opened})
      for (const Change& o : *list) others.push_back(&o);
    for (const Change* other : others) {
      const Change& o = *other;
      if (&o == &c || o.hole.empty()) continue;
      const glass::Surface& s = o.surface;
      Manifold way;
      for (Manifold& m : c.adds) {
        if (way.IsEmpty()) way = between(o.hole, s, flatDepth(-0.3), flatDepth(8));
        if (m.BoundingBox().DoesOverlap(way.BoundingBox())) m = m - way;
      }
    }
  }
  if (!tape.empty()) {
    std::vector<Manifold> spots;
    for (const auto& t : tape) spots.push_back(Manifold::Sphere(t.r, manifold::CircularQuality{48}).Translate(vec3(t.at[0], t.at[1], t.at[2])));
    const Manifold kept = Manifold::BatchBoolean(spots, OpType::Add);
    for (Change& c : changes)
      for (auto* list : {&c.adds, &c.subs})
        for (Manifold& m : *list) m = m - kept;
  }
  took("plugs");
  std::vector<manifold::Box> regions;
  std::vector<Manifold> adds{body}, subs;
  for (const Change& c : changes) {
    for (const Manifold& m : c.adds) adds.push_back(m), regions.push_back(m.BoundingBox());
    for (const Manifold& m : c.subs) subs.push_back(m), regions.push_back(m.BoundingBox());
  }
  if (adds.size() > 1) body = Manifold::BatchBoolean(adds, OpType::Add);
  if (!subs.empty()) {
    subs.insert(subs.begin(), body);
    body = Manifold::BatchBoolean(subs, OpType::Subtract);
  }
  if (body.Status() != Manifold::Error::NoError || body.IsEmpty()) throw StepError("The windows could not be cut. Undo the last window and try again.");
  took("cut");
  int crumbs = 0;
  Mesh m = finishedSolid(body, crumbs, regions, &mesh);

  // Rounding the corners to the mesh's own precision can fold a hairline over its neighbour: those corners are moved by
  // hundredths. (What the model had itself is left as it is.)
  if (master::Trouble now = master::troubleOf(m); now.crossing) {
    const master::Trouble had = master::troubleOf(mesh);
    const auto made = [&](const master::Trouble& all) {
      master::Trouble o;
      for (size_t i = 0; i < all.crossing; ++i) {
        const auto& p = all.spots[i];
        if (std::any_of(had.spots.begin(), had.spots.end(), [&](const auto& q) { return std::hypot(p.x - q.x, p.y - q.y, p.z - q.z) < 0.1; })) continue;
        ++o.crossing, o.faces.insert(o.faces.end(), {all.faces[2 * i], all.faces[2 * i + 1]});
      }
      return o;
    };
    now = made(now);
    for (int turn = 0; turn < 3 && now.crossing && now.crossing < 200; ++turn) {
      Mesh trial = m;
      master::untangle(trial, now, 0.04);
      master::Trouble left = made(master::troubleOf(trial));
      if (left.crossing >= now.crossing) break;
      m = std::move(trial), now = std::move(left);
    }
  }

  took("finish");
  // What came out: is every opening clear, and did a piece come loose?
  const RayCaster after(m.pos, m.idx);
  for (const Change& c : changes) {
    if (c.hole.empty()) continue;
    const glass::Surface& s = c.surface;
    const Polygons clear = CrossSection(c.hole).Offset(-0.2, JoinType::Round).ToPolygons();
    if (clear.empty()) continue;
    double lo[2] = {INFINITY, INFINITY}, hi[2] = {-INFINITY, -INFINITY};
    for (const SimplePolygon& r : clear)
      for (const auto& q : r) lo[0] = std::min(lo[0], q.x), lo[1] = std::min(lo[1], q.y), hi[0] = std::max(hi[0], q.x), hi[1] = std::max(hi[1], q.y);
    // How far into the glass the first skin lies, from as far out as the cut began (square to it, as the opening's own edges run).
    const auto met = [&](double x, double y) {
      const V3 n = s.inward(x, y), &u = s.fr.u, &v = s.fr.v, &w = s.fr.w;
      const V3 d{n[0] * u[0] + n[1] * v[0] + n[2] * w[0], n[0] * u[1] + n[1] * v[1] + n[2] * w[1], n[0] * u[2] + n[1] * v[2] + n[2] * w[2]};
      const V3 p = s.fr.at(x, y, s.depth(x, y));
      const double from = s.front.at(x, y) - 0.1;
      return after.first({p[0] - from * d[0], p[1] - from * d[1], p[2] - from * d[2]}, d) - from;
    };
    const auto kept = [&](double x, double y) { return s.front.at(x, y) < 1; };  // (a door mirror stays)
    int tried = 0, blocked = 0, behind = 0;
    for (int a = 0; a < 24; ++a)
      for (int b = 0; b < 24; ++b) {
        const double x = lo[0] + (hi[0] - lo[0]) * (a + 0.5) / 24, y = lo[1] + (hi[1] - lo[1]) * (b + 0.5) / 24;
        if (glass::edgeDistance(clear, x, y) > 0 || kept(x, y)) continue;
        ++tried;
        const double t = met(x, y);
        if (t < s.wall) ++blocked;
        if (t < s.wall + kBehind) ++behind;
      }
    // And all along the edge, corners too: more than a millimetre of skin on end is no clean cut.
    double most = 0;
    for (const SimplePolygon& r : CrossSection(c.hole).Offset(-0.35, JoinType::Round).ToPolygons()) {
      double run = 0;
      for (int round = 0; round < 2; ++round)  // (a stretch over its start counts whole)
        for (size_t i = 0; i < r.size(); ++i) {
          const auto &p = r[i], &q = r[(i + 1) % r.size()];
          const double l = std::hypot(q.x - p.x, q.y - p.y);
          const int steps = std::max(1, int(std::ceil(l / 0.2)));
          for (int k = 0; k < steps; ++k) {
            const double x = p.x + (q.x - p.x) * k / steps, y = p.y + (q.y - p.y) * k / steps;
            run = !kept(x, y) && met(x, y) < s.wall ? run + l / steps : 0;
            most = std::max(most, run);
          }
        }
    }
    for (auto& r : report)
      if (r["name"] == c.name) {
        r["blocked"] = tried ? double(blocked) / tried : 0.0, r["behind"] = tried ? double(behind) / tried : 0.0;
        // Another skin all over the opening, close behind it (louvres cut away over the car's own glass): it is no window yet.
        if (tried && behind > 0.9 * tried) r["shut"] = true;
      }
    if (tape.empty() && tried && (blocked > 0.02 * tried || most > 1)) warnings.push_back(c.name + ": something is left in the opening");
    else if (c.over > 1) warnings.push_back(c.name + ": its edge runs over something that stands up there, which stays. Move the edge off it");
  }
  {
    const std::vector<Piece> now = piecesOf(m);
    if (now.size() > 1) {
      const std::vector<Piece> before = piecesOf(mesh);
      const Piece* main = &*std::max_element(now.begin(), now.end(), [](const Piece& a, const Piece& b) { return a.volume < b.volume; });
      nlohmann::json loose = nlohmann::json::array();
      for (const Piece& p : now) {
        // (a piece that was there already stays as it was)
        const bool old = std::any_of(before.begin(), before.end(), [&](const Piece& q) { return std::fabs(q.volume - p.volume) < 0.02 * q.volume && std::hypot(q.mid[0] - p.mid[0], q.mid[1] - p.mid[1], q.mid[2] - p.mid[2]) < 0.5; });
        if (&p == main || old) continue;
        const Change* by = nullptr;
        for (const Change& c : changes) {
          const auto q = c.surface.fr.flat(p.mid);
          if (std::fabs(c.surface.fr.depth(p.mid) - c.surface.depth(q.x, q.y)) < 8 && glass::edgeDistance(c.surface.outline, q.x, q.y) < 2) by = &c;
        }
        if (!by) continue;
        loose.push_back({{"window", by->name}, {"volume", p.volume}, {"at", p.mid}});
        warnings.push_back(by->name + ": a loose piece was left behind");
      }
      if (!loose.empty()) info["loose"] = loose;
    }
  }
  took("check");
  info["times"] = times;
  info["crumbs"] = crumbs, info["warnings"] = warnings, info["windows"] = report;
  return {std::move(m), info};
}

}  // namespace anvil
