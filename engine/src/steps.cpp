// The steps the engine runs (see steps.h). Repair menu, ported from
// src/geometry/engine.ts (delete) and repair.ts (fill).
#include "steps.h"

#include <algorithm>

#include "fill.h"
#include "rays.h"

namespace anvil {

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

// Delete triangles (Eraser, Parts). patch 'smooth' closes the openings this
// leaves with a patch that bends with its rim; openings there before stay open.
StepOut applyDelete(const Mesh& mesh, const nlohmann::json& params, const Tape& tape) {
  const size_t count = mesh.faceCount();
  std::vector<uint8_t> drop(count);
  const nlohmann::json& faces = params.contains("faces") ? params["faces"] : nlohmann::json::array();
  if (!faces.is_array()) throw StepError("This step's settings are damaged.");
  for (size_t i = 0; i < faces.size(); i += 2) {
    const double start = num(faces[i]), n = i + 1 < faces.size() ? num(faces[i + 1]) : NAN;
    if (start + n > count) throw StepError(kNoLongerMatches);
    if (!(start >= 0) || !(n >= 0)) continue;  // as Uint8Array.fill with such numbers: nothing
    std::fill(drop.begin() + (size_t)start, drop.begin() + (size_t)(start + n), 1);
  }
  // Faces under masking tape stay.
  if (!tape.empty()) {
    const auto taped = tapedFaces(mesh.pos, mesh.idx, tape);
    for (size_t f = 0; f < count; ++f)
      if (taped[f]) drop[f] = 0;
  }
  std::vector<uint32_t> keep;
  std::vector<uint8_t> touched(mesh.vertexCount());
  for (size_t f = 0; f < count; ++f)
    if (!drop[f]) keep.insert(keep.end(), mesh.idx.begin() + f * 3, mesh.idx.begin() + f * 3 + 3);
    else
      for (int k = 0; k < 3; ++k) touched[mesh.idx[f * 3 + k]] = 1;
  if (keep.empty()) throw StepError("This would delete the whole model.");
  Compacted out = compact(mesh.pos, keep, &touched);
  const std::string patch = params.value("patch", std::string("open"));
  if (patch != "smooth") return {std::move(out.mesh), nullptr};
  // Where the hole touches itself at a corner, give each side its own corner
  // first, so each opening is a clean outline.
  Split sp = splitTouching(out.mesh.pos, out.mesh.idx, pairEdges(out.mesh.idx, out.mesh.vertexCount(), &out.mesh.pos).twins);
  const size_t n0 = out.mesh.vertexCount();
  const auto wasTouched = [&](uint32_t v) { return v < n0 ? out.flags[v] : out.flags[sp.extra[v - n0]]; };
  // The new openings: every corner on them was on a deleted triangle.
  const auto twins = pairEdges(sp.mesh.idx, sp.mesh.vertexCount(), &sp.mesh.pos).twins;
  std::vector<double> pos(sp.mesh.pos.begin(), sp.mesh.pos.end());
  std::vector<uint32_t> add;
  int patched = 0;
  for (const auto& loop : boundaryLoops(sp.mesh.idx, twins)) {
    if (!std::all_of(loop.begin(), loop.end(), wasTouched)) continue;
    for (const Face& f : fillLoop(pos, loop, FillMode::Smooth)) add.insert(add.end(), f.begin(), f.end());
    patched++;
  }
  Mesh m{toFloats(pos), std::move(sp.mesh.idx)};
  m.idx.insert(m.idx.end(), add.begin(), add.end());
  return {std::move(m), {{"patched", patched}}};
}

// Close chosen openings (Close openings): loops are the openings' numbers.
StepOut applyFill(const Mesh& mesh, const nlohmann::json& params, const Tape&) {
  const auto twins = pairEdges(mesh.idx, mesh.vertexCount(), &mesh.pos).twins;
  const auto loops = boundaryLoops(mesh.idx, twins);
  if (params.contains("count") && !params["count"].is_null() && num(params["count"]) != (double)loops.size()) throw StepError(kNoLongerMatches);
  const FillMode mode = params.value("mode", std::string("smooth")) == "smooth" ? FillMode::Smooth : FillMode::Flat;
  const nlohmann::json& chosen = params.contains("loops") ? params["loops"] : nlohmann::json::array();
  if (!chosen.is_array()) throw StepError("This step's settings are damaged.");
  std::vector<double> pos(mesh.pos.begin(), mesh.pos.end());
  std::vector<uint32_t> add;
  for (const auto& c : chosen) {
    const double i = num(c);
    if (!(i >= 0) || i >= loops.size() || i != std::floor(i)) throw StepError(kNoLongerMatches);
    for (const Face& f : fillLoop(pos, loops[(size_t)i], mode)) add.insert(add.end(), f.begin(), f.end());
  }
  Mesh m{toFloats(pos), mesh.idx};
  m.idx.insert(m.idx.end(), add.begin(), add.end());
  return {std::move(m), {{"closed", chosen.size()}}};
}

// ------------------------------------------------------------ Light fix (repair.ts)

// A speck: a part smaller than 1.5% of the car's diagonal.
constexpr double kSpeck = 0.015;
// A small hole: shorter around than 4% of the car's diagonal.
constexpr double kSmallHole = 0.04;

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

struct PartInfo {
  int id;
  int triangles;
  double size[3];
  uint32_t open;
};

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

// Light fix: never moves the visible surface. Removes broken and doubled
// triangles, untangles surfaces that touch, turns inside-out triangles round,
// drops specks and closes small holes. params: which of these (all, when left out).
StepOut applyRepair(const Mesh& mesh, const nlohmann::json& params, const Tape&) {
  const auto on = [&](const char* k) { return !params.is_object() || !params.contains(k) || params[k].is_null() || (params[k].is_boolean() ? params[k].get<bool>() : true); };
  std::vector<float> pos = mesh.pos;
  std::vector<uint32_t> idx = mesh.idx;
  const double diag = diagonal(pos);
  int collapsed = 0, doubled = 0, flipped = 0, split = 0, specks = 0, holes = 0;
  if (on("clean")) {
    Cleaned c = cleanFaces(idx);
    idx = std::move(c.idx);
    collapsed = c.collapsed;
    doubled = c.doubled;
  }
  if (on("winding")) {
    const auto twins = pairEdges(idx, pos.size() / 3, &pos).twins;
    Flips fl = consistentFlips(idx, twins);
    idx = applyFlips(idx, fl.flip);
    flipped += fl.changed;
    // Whole parts facing inwards.
    const auto t2 = pairEdges(idx, pos.size() / 3, &pos).twins;
    std::vector<int32_t> part;
    const auto parts = partList(pos, idx, t2, part);
    std::vector<std::vector<uint32_t>> byPart(parts.size());
    for (size_t f = 0; f < part.size(); ++f) byPart[part[f]].push_back((uint32_t)f);
    const RayCaster cast(pos, idx);
    std::vector<uint8_t> flipPart(idx.size() / 3);
    bool any = false;
    for (const PartInfo& p : parts) {
      if (jsHypot(p.size[0], p.size[1], p.size[2]) < diag * kSpeck) continue;
      if (insideOut(pos, idx, byPart[p.id], p.open == 0, cast, diag * 1e-5)) {
        for (uint32_t f : byPart[p.id]) flipPart[f] = 1;
        flipped += (int)byPart[p.id].size();
        any = true;
      }
    }
    if (any) idx = applyFlips(idx, flipPart);
  }
  std::vector<int32_t> twins = pairEdges(idx, pos.size() / 3, &pos).twins;
  if (on("untangle")) {
    Split s = splitTouching(pos, idx, twins);
    int detached = 0;
    idx = detachCrowded(s.mesh.idx, s.mesh.vertexCount(), detached);
    pos = std::move(s.mesh.pos);
    split = s.split + detached;
    twins = pairEdges(idx, pos.size() / 3, &pos).twins;
  }
  if (on("specks")) {
    std::vector<int32_t> part;
    const auto parts = partList(pos, idx, twins, part);
    std::unordered_set<int> drop;
    for (const PartInfo& p : parts)
      if (jsHypot(p.size[0], p.size[1], p.size[2]) < diag * kSpeck) drop.insert(p.id);
    if (!drop.empty() && drop.size() < parts.size()) {
      std::vector<uint32_t> keep;
      for (size_t f = 0; f < part.size(); ++f)
        if (!drop.count(part[f])) keep.insert(keep.end(), idx.begin() + f * 3, idx.begin() + f * 3 + 3);
      specks = (int)drop.size();
      idx = std::move(keep);
      twins = pairEdges(idx, pos.size() / 3, &pos).twins;
    }
  }
  if (on("holes")) {
    // Small, and with some area: a crack along a detached edge stays as it is.
    std::vector<double> dpos(pos.begin(), pos.end());
    std::vector<std::vector<uint32_t>> loops;
    for (auto& l : boundaryLoops(idx, twins))
      if (loopLength(dpos, l) < diag * kSmallHole && loopArea(dpos, l) > diag * diag * 1e-9) loops.push_back(std::move(l));
    if (!loops.empty()) {
      std::vector<uint32_t> add;
      for (const auto& loop : loops)
        for (const Face& f : fillLoop(dpos, loop, loop.size() > 8 ? FillMode::Smooth : FillMode::Flat)) add.insert(add.end(), f.begin(), f.end());
      pos = toFloats(dpos);
      idx.insert(idx.end(), add.begin(), add.end());
      holes = (int)loops.size();
      // A patch must never put a third triangle on an edge.
      if (on("untangle")) {
        int d = 0;
        idx = detachCrowded(idx, pos.size() / 3, d);
      }
    }
  }
  Compacted out = compact(pos, idx);
  return {std::move(out.mesh), {{"collapsed", collapsed}, {"doubled", doubled}, {"flipped", flipped}, {"split", split}, {"specks", specks}, {"holes", holes}}};
}

}  // namespace

const std::map<std::string, StepFn>& engineSteps() {
  static const std::map<std::string, StepFn> steps = {
      {"delete", applyDelete},
      {"fill", applyFill},
      {"repair", applyRepair},
      {"reduce", applyReduce},
      {"scansmooth", applyScanSmooth},
      {"symmetrize", applySymmetrize},
      {"rebuild", applyRebuild},
  };
  return steps;
}

}  // namespace anvil
