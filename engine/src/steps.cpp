// The steps the engine runs (see steps.h). Repair menu, ported from
// src/geometry/engine.ts (delete) and repair.ts (fill).
#include "steps.h"

#include <algorithm>
#include <map>

#include <tbb/parallel_for.h>

#include "bvh.h"
#include "drawnarea.h"
#include "fill.h"
#include "holefill.h"
#include "rays.h"
#include "repair.h"

namespace anvil {

// What was drawn taken out through the whole wall (adds.cpp). False: a single skin, which has no wall.
bool openWall(const Mesh& mesh, const nlohmann::json& params, const Tape& tape, StepOut& out);

namespace {

const char* kNoLongerMatches = "This step no longer matches the model, because an earlier step changed it.";

std::vector<float> toFloats(const std::vector<double>& pos) {
  std::vector<float> out(pos.size());
  for (size_t i = 0; i < pos.size(); ++i) out[i] = (float)pos[i];
  return out;
}

double num(const nlohmann::json& v) {
  if (!v.is_number()) throw StepError("This step's settings are damaged.");
  return v.get<double>();
}

// How far a place lies from a triangle (Ericson, Real-Time Collision Detection 5.1.5).
double awayFrom(const Vec3& p, const Vec3& a, const Vec3& b, const Vec3& c) {
  const auto sub = [](const Vec3& x, const Vec3& y) { return Vec3{x[0] - y[0], x[1] - y[1], x[2] - y[2]}; };
  const auto dot = [](const Vec3& x, const Vec3& y) { return x[0] * y[0] + x[1] * y[1] + x[2] * y[2]; };
  const auto to = [&](double v, double w) {
    const Vec3 d{p[0] - (a[0] + (b[0] - a[0]) * v + (c[0] - a[0]) * w), p[1] - (a[1] + (b[1] - a[1]) * v + (c[1] - a[1]) * w), p[2] - (a[2] + (b[2] - a[2]) * v + (c[2] - a[2]) * w)};
    return std::sqrt(dot(d, d));
  };
  const Vec3 ab = sub(b, a), ac = sub(c, a), ap = sub(p, a), bp = sub(p, b), cp = sub(p, c);
  const double d1 = dot(ab, ap), d2 = dot(ac, ap), d3 = dot(ab, bp), d4 = dot(ac, bp), d5 = dot(ab, cp), d6 = dot(ac, cp);
  if (d1 <= 0 && d2 <= 0) return to(0, 0);
  if (d3 >= 0 && d4 <= d3) return to(1, 0);
  const double vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) return to(d1 / (d1 - d3), 0);
  if (d6 >= 0 && d5 <= d6) return to(0, 1);
  const double vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) return to(0, d2 / (d2 - d6));
  const double va = d3 * d6 - d5 * d4;
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
    const double w = (d4 - d3) / ((d4 - d3) + (d5 - d6));
    return to(1 - w, w);
  }
  const double k = va + vb + vc;
  return k > 0 ? to(vb / k, vc / k) : to(0, 0);
}

// Parts and openings are named by places on them, so a step finds them again after an earlier one
// changed the numbers. Each thing: at (three numbers a place) and how large it was.
struct Thing {
  std::vector<Vec3> at;
  double size;
};
std::vector<Thing> thingsIn(const nlohmann::json& list, const char* size) {
  std::vector<Thing> out;
  if (!list.is_array()) throw StepError("This step's settings are damaged.");
  for (const auto& t : list) {
    if (!t.is_object() || !t.contains("at") || !t["at"].is_array() || t["at"].empty() || t["at"].size() % 3) throw StepError("This step's settings are damaged.");
    Thing a{{}, t.contains(size) ? num(t[size]) : 0};
    for (size_t i = 0; i < t["at"].size(); i += 3) a.at.push_back({num(t["at"][i]), num(t["at"][i + 1]), num(t["at"][i + 2])});
    out.push_back(std::move(a));
  }
  return out;
}
constexpr double kNear = 0.3;  // mm: an earlier step may have moved it this much
/** Which of what is there now each thing is: -1 for one that is gone, -2 for one that is a part of something larger now. near[place]: what lies there, and how far off. */
std::vector<int> foundAgain(const std::vector<Thing>& things, const std::vector<std::vector<std::pair<int, double>>>& near, const std::vector<double>& size, double grown) {
  std::vector<int> out;
  std::vector<uint8_t> taken(size.size(), 0);
  size_t place = 0;
  for (const Thing& t : things) {
    std::map<int, double> score;
    for (size_t k = 0; k < t.at.size(); ++k, ++place) {
      std::map<int, double> least;
      for (const auto& n : near[place]) {
        const auto put = least.emplace(n.first, n.second);
        put.first->second = std::min(put.first->second, n.second);
      }
      for (const auto& n : least) score[n.first] += 1 - n.second / kNear;
    }
    int best = -1;
    double most = 0;
    bool larger = false;
    for (const auto& s : score) {
      if (taken[size_t(s.first)]) continue;
      const double now = size[size_t(s.first)];
      if (t.size > 0 && now > grown * t.size + 1) {
        larger = true;
        continue;
      }
      const double alike = t.size > 0 && now > 0 ? std::min(now / t.size, t.size / now) : 1;
      if (const double v = s.second * std::sqrt(alike); v > most) most = v, best = s.first;
    }
    if (best >= 0) taken[size_t(best)] = 1;
    out.push_back(best >= 0 ? best : larger ? -2 : -1);
  }
  return out;
}
/** What to tell of those that were not found. All of them: an error. */
nlohmann::json toldOf(const std::vector<int>& found, const std::string& one, const std::string& many) {
  const auto count = [&](int k) { return std::count(found.begin(), found.end(), k); };
  const auto gone = count(-1), larger = count(-2);
  const std::string all = gone + larger == std::ptrdiff_t(found.size()) ? " Remove this step and choose again." : "";
  std::vector<std::string> notes;
  if (gone) notes.push_back((gone == 1 ? "One " + one + " is" : std::to_string(gone) + " " + many + " are") + " not there any more, because an earlier step changed the body." + all);
  if (larger) notes.push_back((larger == 1 ? "One " + one + " is" : std::to_string(larger) + " " + many + " are") + " a part of something larger now, because an earlier step changed the body, so Anvil left it alone." + all);
  if (!all.empty()) throw StepError(notes[0]);
  return notes;
}

// Parts: each named by places on it, and by its size in mm2.
StepOut withoutParts(const Mesh& mesh, const nlohmann::json& params) {
  const std::vector<Thing> things = thingsIn(params["pieces"], "area");
  if (things.empty()) throw StepError("Choose the parts to remove first.");
  const Parts ps = partsOf(mesh.faceCount(), pairEdges(mesh.idx, mesh.vertexCount(), &mesh.pos).twins);
  std::vector<double> size(ps.sizes.size(), 0);
  std::vector<Vec3> spots;
  for (const Thing& t : things) spots.insert(spots.end(), t.at.begin(), t.at.end());
  std::vector<std::pair<double, uint32_t>> along;  // by their place along the car
  for (uint32_t i = 0; i < spots.size(); ++i) along.push_back({spots[i][0], i});
  std::sort(along.begin(), along.end());
  std::vector<std::vector<std::pair<int, double>>> near(spots.size());
  for (size_t f = 0; f < mesh.faceCount(); ++f) {
    Vec3 t[3];
    for (size_t k = 0; k < 3; ++k) for (size_t c = 0; c < 3; ++c) t[k][c] = mesh.pos[size_t(mesh.idx[f * 3 + k]) * 3 + c];
    const Vec3 u{t[1][0] - t[0][0], t[1][1] - t[0][1], t[1][2] - t[0][2]}, v{t[2][0] - t[0][0], t[2][1] - t[0][1], t[2][2] - t[0][2]};
    size[size_t(ps.part[f])] += jsHypot(u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]) / 2;
    const auto lo = [&](size_t c) { return std::min({t[0][c], t[1][c], t[2][c]}) - kNear; };
    const auto hi = [&](size_t c) { return std::max({t[0][c], t[1][c], t[2][c]}) + kNear; };
    for (auto it = std::lower_bound(along.begin(), along.end(), std::make_pair(lo(0), 0u)); it != along.end() && it->first <= hi(0); ++it) {
      const Vec3& p = spots[it->second];
      if (p[1] < lo(1) || p[1] > hi(1) || p[2] < lo(2) || p[2] > hi(2)) continue;
      if (const double d = awayFrom(p, t[0], t[1], t[2]); d < kNear) near[it->second].push_back({ps.part[f], d});
    }
  }
  const std::vector<int> found = foundAgain(things, near, size, 1.5);
  const nlohmann::json notes = toldOf(found, "part", "parts");
  std::vector<uint8_t> go(size.size(), 0);
  for (const int p : found)
    if (p >= 0) go[size_t(p)] = 1;
  std::vector<uint32_t> keep;
  for (size_t f = 0; f < mesh.faceCount(); ++f)
    if (!go[size_t(ps.part[f])]) keep.insert(keep.end(), mesh.idx.begin() + std::ptrdiff_t(f * 3), mesh.idx.begin() + std::ptrdiff_t(f * 3 + 3));
  if (keep.empty()) throw StepError("This would delete the whole model.");
  const size_t left = keep.size() / 3;
  return {compact(mesh.pos, keep).mesh, {{"removed", mesh.faceCount() - left}, {"parts", std::count_if(found.begin(), found.end(), [](int p) { return p >= 0; })}, {"warnings", notes}}};
}

// A taped spot in the middle of what goes would be left by itself, with nothing for a patch to hold on to. So the tape
// gets a narrow strip to the nearest edge of the area, along the surface.
Tape heldOn(const Mesh& mesh, const drawn::Laid& area, const Tape& tape) {
  const Mesh& m = area.mesh;
  std::vector<uint32_t> idx;
  std::vector<uint8_t> taped;
  for (size_t f = 0; f < m.faceCount(); ++f)
    if (area.in[f] != 1) idx.insert(idx.end(), m.idx.begin() + std::ptrdiff_t(f * 3), m.idx.begin() + std::ptrdiff_t(f * 3 + 3)), taped.push_back(area.in[f] == 2);
  const auto twins = pairEdges(idx, m.vertexCount(), &m.pos).twins;
  const Parts ps = partsOf(taped.size(), twins);
  std::vector<uint8_t> alone(ps.sizes.size(), 1);
  for (size_t f = 0; f < taped.size(); ++f)
    if (!taped[f]) alone[size_t(ps.part[f])] = 0;
  Tape all = tape;
  if (!std::count(alone.begin(), alone.end(), uint8_t(1))) return all;
  std::vector<uint8_t> goes(m.vertexCount(), 0);  // corners of what goes: the edge of the area
  for (size_t f = 0; f < m.faceCount(); ++f)
    for (size_t k = 0; k < 3 && area.in[f] == 1; ++k) goes[m.idx[f * 3 + k]] = 1;
  const auto at = [&](uint32_t v) { return Vec3{m.pos[size_t(v) * 3], m.pos[size_t(v) * 3 + 1], m.pos[size_t(v) * 3 + 2]}; };
  std::vector<std::vector<Vec3>> spots(alone.size());
  std::vector<Vec3> edge;
  for (size_t e = 0; e < idx.size(); ++e)
    if (twins[e] < 0 && goes[idx[e]]) (alone[size_t(ps.part[e / 3])] ? spots[size_t(ps.part[e / 3])] : edge).push_back(at(idx[e]));
  const MeshBVH body(mesh.pos, mesh.idx);
  for (const auto& spot : spots) {
    double least = INFINITY;
    Vec3 from{0, 0, 0}, to{0, 0, 0};
    for (const Vec3& p : spot)
      for (const Vec3& q : edge)
        if (const double d = jsHypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]); d < least) {
          // (Not across to the other side of the wall.)
          bool along = true;
          for (const double t : {0.25, 0.5, 0.75}) {
            const auto hit = body.closestPointToPoint({p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t, p[2] + (q[2] - p[2]) * t});
            along = along && hit && hit->distance < 0.1 + 0.05 * d;
          }
          if (along) least = d, from = p, to = q;
        }
    if (!std::isfinite(least)) continue;
    const int n = int(std::ceil(least / 0.1));
    for (int i = 0; i <= n; ++i) {
      Vec3 p;
      for (size_t c = 0; c < 3; ++c) p[c] = from[c] + (to[c] - from[c]) * i / std::max(n, 1);
      if (const auto hit = body.closestPointToPoint(p)) all.push_back({hit->point, 0.25});
    }
  }
  return all;
}

// The Eraser: the area that was drawn or picked goes, cut along its line (drawnarea.h).
// patch 'curve' or 'smooth' closes the openings this leaves with a patch that bends with
// its rim; openings there before stay open. wall: the inside of the wall behind it goes too.
StepOut applyDelete(const Mesh& given, const nlohmann::json& asked, const Tape& tape) {
  if (asked.contains("pieces")) return withoutParts(given, asked);
  const auto wall = asked.find("wall");
  const bool whole = wall != asked.end() && wall->is_boolean() && wall->get<bool>();
  if (whole)
    if (StepOut opened; openWall(given, asked, tape, opened)) return opened;
  // ('curve' (Anvil 2.0) carries the panel's curve across; 'smooth' is a step from Anvil 1,
  // whose patch was a soap film: it replays as that, so an old project builds as it did)
  const std::string patch = asked.value("patch", std::string("open"));
  const bool closes = patch == "smooth" || patch == "curve";
  nlohmann::json notes = nlohmann::json::array();
  drawn::Laid area = drawn::lay(given, asked, tape);
  if (closes && !tape.empty())
    if (const Tape held = heldOn(given, area, tape); held.size() > tape.size()) {
      area = drawn::lay(given, asked, held);
      notes.push_back("The masking tape lies in the middle of the area: a thin strip of the old surface stays between it and the edge.");
    }
  const Mesh& mesh = area.mesh;
  const size_t count = mesh.faceCount(), removed = size_t(std::count(area.in.begin(), area.in.end(), uint8_t(1)));
  if (!removed) throw StepError("The area lies under the masking tape, so nothing changed. Take the tape off there first.");
  std::vector<uint32_t> keep;
  std::vector<uint8_t> touched(mesh.vertexCount());
  for (size_t f = 0; f < count; ++f)
    if (area.in[f] != 1) keep.insert(keep.end(), mesh.idx.begin() + f * 3, mesh.idx.begin() + f * 3 + 3);
    else
      for (int k = 0; k < 3; ++k) touched[mesh.idx[f * 3 + k]] = 1;
  if (keep.empty()) throw StepError("This would delete the whole model.");
  Compacted out = compact(mesh.pos, keep, &touched);
  if (!closes) return {std::move(out.mesh), {{"removed", removed}}};
  // Where the hole touches itself at a corner, give each side its own corner
  // first, so each opening is a clean outline.
  Split sp = splitTouching(out.mesh.pos, out.mesh.idx, pairEdges(out.mesh.idx, out.mesh.vertexCount(), &out.mesh.pos).twins);
  const size_t n0 = out.mesh.vertexCount();
  const auto wasTouched = [&](uint32_t v) { return v < n0 ? out.flags[v] : out.flags[sp.extra[v - n0]]; };
  // The new openings: every corner on them was on a deleted triangle.
  const auto twins = pairEdges(sp.mesh.idx, sp.mesh.vertexCount(), &sp.mesh.pos).twins;
  std::vector<double> pos(sp.mesh.pos.begin(), sp.mesh.pos.end());
  std::vector<uint32_t> idx = sp.mesh.idx;
  const auto loops = boundaryLoops(sp.mesh.idx, twins);
  const HoleOptions opts = holeOptions(patch == "curve" ? "smooth" : "soft", asked.value("density", std::string("match")));
  // Anvil 2.0's patch (holefill.cpp): it carries the panel's curve across.
  HoleFiller filler(pos, idx);
  int patched = 0;
  for (const auto& loop : loops) {
    if (!std::all_of(loop.begin(), loop.end(), wasTouched)) continue;
    filler.fill(loop, opts);
    patched++;
  }
  return {Mesh{toFloats(pos), std::move(idx)}, {{"patched", patched}, {"removed", removed}, {"warnings", notes}}};
}

// Close chosen openings (Close openings): openings names each by places on its edge and how
// long that is; a step from before has their numbers (loops) and how many there were (count).
StepOut applyFill(const Mesh& mesh, const nlohmann::json& params, const Tape&) {
  const auto twins = pairEdges(mesh.idx, mesh.vertexCount(), &mesh.pos).twins;
  const auto loops = boundaryLoops(mesh.idx, twins);
  nlohmann::json chosen = params.contains("loops") ? params["loops"] : nlohmann::json::array(), notes = nlohmann::json::array();
  if (params.contains("openings")) {
    const std::vector<Thing> things = thingsIn(params["openings"], "length");
    if (things.empty()) throw StepError("Choose the openings to close first.");
    const std::vector<double> at(mesh.pos.begin(), mesh.pos.end());
    std::vector<double> length;
    std::vector<Vec3> spots;
    for (const auto& l : loops) length.push_back(loopLength(at, l));
    for (const Thing& t : things) spots.insert(spots.end(), t.at.begin(), t.at.end());
    std::vector<std::vector<std::pair<int, double>>> near(spots.size());
    tbb::parallel_for(size_t(0), spots.size(), [&](size_t s) {
      for (size_t l = 0; l < loops.size(); ++l) {
        double least = kNear;
        for (size_t i = 0; i < loops[l].size(); ++i) {
          const size_t a = size_t(loops[l][i]) * 3, b = size_t(loops[l][(i + 1) % loops[l].size()]) * 3;
          const Vec3 p{at[a], at[a + 1], at[a + 2]}, q{at[b], at[b + 1], at[b + 2]};
          bool far = false;
          for (size_t c = 0; c < 3; ++c) far = far || spots[s][c] < std::min(p[c], q[c]) - least || spots[s][c] > std::max(p[c], q[c]) + least;
          if (!far) least = std::min(least, awayFrom(spots[s], p, q, q));
        }
        if (least < kNear) near[s].push_back({int(l), least});
      }
    });
    const std::vector<int> found = foundAgain(things, near, length, 2);
    notes = toldOf(found, "opening", "openings"), chosen = nlohmann::json::array();
    for (const int l : found)
      if (l >= 0) chosen.push_back(l);
  } else if (params.contains("count") && !params["count"].is_null() && num(params["count"]) != (double)loops.size()) throw StepError(kNoLongerMatches);
  // mode: flat | soft (a soap film, as Anvil 1's smooth) | smooth (carries the curve across)
  // (a step from Anvil 1 has no density: its 'smooth' was the soap film, now 'soft')
  std::string mode = params.value("mode", std::string("smooth"));
  if (mode == "smooth" && !params.contains("density")) mode = "soft";
  HoleOptions opts = holeOptions(mode, params.value("density", std::string("match")));
  if (params.value("guard", true) == false) opts.guard = false;  // for testing
  if (!chosen.is_array()) throw StepError("This step's settings are damaged.");
  std::vector<double> pos(mesh.pos.begin(), mesh.pos.end());
  std::vector<uint32_t> idx = mesh.idx;
  HoleFiller filler(pos, idx);
  std::vector<uint8_t> done(loops.size(), 0);  // (an opening named twice is closed once)
  for (const auto& c : chosen) {
    const double i = num(c);
    if (!(i >= 0) || i >= loops.size() || i != std::floor(i)) throw StepError(kNoLongerMatches);
    if (done[(size_t)i]) continue;
    done[(size_t)i] = 1;
    filler.fill(loops[(size_t)i], opts);
  }
  return {Mesh{toFloats(pos), std::move(idx)}, {{"closed", chosen.size()}, {"soft", filler.fellBack}, {"stray", filler.worstStray}, {"warnings", notes}}};
}

}  // namespace

// ------------------------------------------------------------ Light fix (repair.ts)

double diagonal(const std::vector<float>& pos) {
  const Bounds b = boundsOf(pos);
  return jsHypot(b.size[0], b.size[1], b.size[2]);
}

double loopArea(const std::vector<double>& p, const std::vector<uint32_t>& loop) {
  double n[3] = {0, 0, 0};
  for (size_t i = 0; i < loop.size(); ++i) {
    const size_t a = loop[i] * 3, b = loop[(i + 1) % loop.size()] * 3;
    n[0] += (p[a + 1] - p[b + 1]) * (p[a + 2] + p[b + 2]);
    n[1] += (p[a + 2] - p[b + 2]) * (p[a] + p[b]);
    n[2] += (p[a] - p[b]) * (p[a + 1] + p[b + 1]);
  }
  return jsHypot(n[0], n[1], n[2]) / 2;
}

std::vector<PartInfo> partList(const std::vector<float>& pos, const std::vector<uint32_t>& idx, const std::vector<int32_t>& twins, std::vector<int32_t>& part) {
  Parts ps = partsOf(idx.size() / 3, twins);
  const size_t count = ps.sizes.size();
  std::vector<std::array<double, 6>> box(count, {INFINITY, INFINITY, INFINITY, -INFINITY, -INFINITY, -INFINITY});
  for (size_t f = 0; f < ps.part.size(); ++f) {
    auto& b = box[ps.part[f]];
    for (int k = 0; k < 3; ++k) {
      const size_t v = idx[f * 3 + k] * 3;
      for (int c = 0; c < 3; ++c) {
        const double x = pos[v + c];
        if (x < b[c]) b[c] = x;
        if (x > b[c + 3]) b[c + 3] = x;
      }
    }
  }
  std::vector<uint32_t> open(count);
  for (size_t e = 0; e < twins.size(); ++e)
    if (twins[e] < 0) open[ps.part[e / 3]]++;
  std::vector<PartInfo> out(count);
  for (size_t i = 0; i < count; ++i)
    out[i] = {(int)i, ps.sizes[i], {box[i][3] - box[i][0], box[i][4] - box[i][1], box[i][5] - box[i][2]}, open[i]};
  part = std::move(ps.part);
  return out;
}

double signedVolume(const std::vector<float>& p, const std::vector<uint32_t>& idx, const std::vector<uint32_t>& faces) {
  double v = 0;
  for (uint32_t f : faces) {
    const size_t a = idx[f * 3] * 3, b = idx[f * 3 + 1] * 3, c = idx[f * 3 + 2] * 3;
    const double pa0 = p[a], pa1 = p[a + 1], pa2 = p[a + 2], pb0 = p[b], pb1 = p[b + 1], pb2 = p[b + 2], pc0 = p[c], pc1 = p[c + 1], pc2 = p[c + 2];
    v += pa0 * (pb1 * pc2 - pb2 * pc1) - pa1 * (pb0 * pc2 - pb2 * pc0) + pa2 * (pb0 * pc1 - pb1 * pc0);
  }
  return v / 6;
}

// Does this part face the wrong way? Closed parts: by volume. Open parts:
// from inside a surface the nearest other surface lies behind it, so the ray
// backwards should hit sooner than the ray forwards.
bool insideOut(const std::vector<float>& pos, const std::vector<uint32_t>& idx, const std::vector<uint32_t>& faces, bool closed, const RayCaster& cast, double eps) {
  if (closed) return signedVolume(pos, idx, faces) < 0;
  int right = 0, wrong = 0;
  for (uint32_t f : sampleFaces(faces, 160)) {
    const FaceFrame fr = faceFrame(pos, idx, f);
    if (!fr.hasNormal) continue;
    const Vec3& c = fr.centre;
    const Vec3& n = fr.normal;
    const double ahead = cast.first({c[0] + n[0] * eps, c[1] + n[1] * eps, c[2] + n[2] * eps}, n);
    const double behind = cast.first({c[0] - n[0] * eps, c[1] - n[1] * eps, c[2] - n[2] * eps}, {-n[0], -n[1], -n[2]});
    if (ahead == behind) continue;
    if (behind < ahead) right++;
    else wrong++;
  }
  return wrong > right;
}

// The brush Smooth (Shape), with Smooth scan's smoother: facings filtered, creases
// kept apart, no shrinking; only the brushed or selected part moves, at most
// at most 0.05 mm for each point of strength.
StepOut applyBrushSmooth(const Mesh& mesh, const nlohmann::json& params, const Tape& tape) {
  nlohmann::json p = params;
  const double strength = std::clamp(params.value("strength", 3.0), 1.0, 10.0);
  p["strength"] = strength;
  p["tolerance"] = params.value("tolerance", 0.05 * strength);
  p["edges"] = false;
  p["protect"] = params.value("protect", false);
  return applyScanSmoothNew(mesh, p, tape);
}

StepOut applyThicken(const Mesh& mesh, const nlohmann::json& params, const Tape& tape);  // wallthick.cpp

const std::map<std::string, StepFn>& engineSteps() {
  static const std::map<std::string, StepFn> steps = {
      {"orient", applyOrient},  // place.cpp
      {"scale", applyScale},
      {"delete", applyDelete},
      {"fill", applyFill},
      {"repair", applyLightFix},
      {"reduce", applyReduceNew},
      {"scansmooth", applyScanSmoothNew},
      {"symmetrize", applySymmetrizeNew},
      {"round", applyRoundNew},  // Anvil 2.0 (roundedge.cpp)
      {"windows", applyWindowsExact},  // windowmake.cpp
      {"lamps", applyLamps},  // lampmake.cpp
      {"posts", applyPostsExact},  // Anvil 2.0 (posts.cpp)
      {"text", applyTextExact},  // details.cpp
      {"stamp", applyTextExact},
      {"panellines", applyPanelLinesExact},
      {"hollow", applyShellNative},  // Anvil 2.0 (shellstep.cpp): the Shell Hollow; the others fall back
      {"mounts", applyMountsExact},  // Anvil 2.0 (posts.cpp)
      {"rebuild", applyRebuild},
      {"slice", applySliceExact},  // Anvil 2.0 (cuts.cpp)
      {"floor", applyFloorExact},  // Anvil 2.0 (cuts.cpp)
      {"arches", applyArchCutExact},  // Anvil 2.0 (cuts.cpp)
      {"guidecut", applyGuideCutExact},  // Anvil 2.0 (cuts.cpp)
      {"makeroom", applyMakeRoom},  // room for the chassis, from the inside (makeroom.cpp)
      {"chop", applyChopExact},  // Anvil 2.0 (cuts.cpp)
      {"hammer", applyHammerNative},  // Anvil 2.0 (hammer.cpp)
      {"solid", applyMakeSolid},  // solid.cpp
      {"interior", applyInteriorExact},  // Anvil 2.0 (adds.cpp)
      {"printable", applyRebuild},
      {"smooth", applyBrushSmooth},  // Anvil 2.0: the brush Smooth, with Smooth scan's smoother  // Anvil 2.0: Make printable (Rebuild, on a fine grid, the outside put back)
      {"cutoff", applyCutoffExact},
      {"linecut", applyLineCutExact},
      {"unpost", applyUnpost},
      {"unaxle", applyUnaxle},
      {"thicken", applyThicken},
      {"archflare", applyArchFlare},
      {"addshape", applyAttach},  // Anvil 2.0 (adds.cpp): the page makes the pieces
      {"tube", applyAttach},
      {"addpart", applyAttach},
      {"raise", applyRaiseExact},  // Anvil 2.0 (adds.cpp, raisearea.cpp)
      {"stretch", applyStretchNew},  // stretch.cpp
      {"bodyshape", applyBodyShape},  // bodyshape.cpp
  };
  return steps;
}

}  // namespace anvil
