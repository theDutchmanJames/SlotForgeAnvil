// The steps the engine runs (see steps.h). Repair menu, ported from
// src/geometry/engine.ts (delete) and repair.ts (fill).
#include "steps.h"

#include <algorithm>

#include "fill.h"
#include "holefill.h"
#include "rays.h"
#include "repair.h"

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
  // 'curve' (Anvil 2.0) carries the panel's curve across; 'smooth' is a step from Anvil 1,
  // whose patch was a soap film: it replays as that, so an old project builds as it did
  const std::string patch = params.value("patch", std::string("open"));
  if (patch != "smooth" && patch != "curve") return {std::move(out.mesh), nullptr};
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
  // Anvil 2.0's patch (holefill.cpp): it carries the panel's curve across.
  HoleFiller filler(pos, idx);
  const HoleOptions opts = holeOptions(patch == "curve" ? "smooth" : "soft", params.value("density", std::string("match")));
  int patched = 0;
  for (const auto& loop : loops) {
    if (!std::all_of(loop.begin(), loop.end(), wasTouched)) continue;
    filler.fill(loop, opts);
    patched++;
  }
  return {Mesh{toFloats(pos), std::move(idx)}, {{"patched", patched}}};
}

// Close chosen openings (Close openings): loops are the openings' numbers.
StepOut applyFill(const Mesh& mesh, const nlohmann::json& params, const Tape&) {
  const auto twins = pairEdges(mesh.idx, mesh.vertexCount(), &mesh.pos).twins;
  const auto loops = boundaryLoops(mesh.idx, twins);
  if (params.contains("count") && !params["count"].is_null() && num(params["count"]) != (double)loops.size()) throw StepError(kNoLongerMatches);
  // mode: flat | soft (a soap film, as Anvil 1's smooth) | smooth (carries the curve across)
  // (a step from Anvil 1 has no density: its 'smooth' was the soap film, now 'soft')
  std::string mode = params.value("mode", std::string("smooth"));
  if (mode == "smooth" && !params.contains("density")) mode = "soft";
  HoleOptions opts = holeOptions(mode, params.value("density", std::string("match")));
  if (params.value("guard", true) == false) opts.guard = false;  // for testing
  const nlohmann::json& chosen = params.contains("loops") ? params["loops"] : nlohmann::json::array();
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
  return {Mesh{toFloats(pos), std::move(idx)}, {{"closed", chosen.size()}, {"soft", filler.fellBack}, {"stray", filler.worstStray}}};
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
      {"delete", applyDelete},
      {"fill", applyFill},
      {"repair", applyLightFix},
      {"reduce", applyReduceNew},
      {"scansmooth", applyScanSmoothNew},
      {"symmetrize", applySymmetrizeNew},
      {"round", applyRoundNew},  // Anvil 2.0 (roundedge.cpp)
      {"windows", applyWindowsExact},
      {"lights", applyLightsExact},  // Anvil 2.0 (windowcut.cpp)
      {"lamps", applyLamps},  // lampmake.cpp
      {"posts", applyPostsExact},  // Anvil 2.0 (windowcut.cpp)
      {"text", applyTextExact},  // Anvil 2.0 (windowcut.cpp); stamps come as texts from the page
      {"stamp", applyTextExact},
      {"panellines", applyPanelLinesExact},  // Anvil 2.0 (windowcut.cpp); the page finds the grooves
      {"hollow", applyShellNative},  // Anvil 2.0 (shellstep.cpp): the Shell Hollow; the others fall back
      {"mounts", applyMountsExact},  // Anvil 2.0 (windowcut.cpp); the page shapes the tabs  // Anvil 2.0 (windowcut.cpp); the page prepares the outlines
      {"rebuild", applyRebuild},
      {"slice", applySliceExact},  // Anvil 2.0 (cuts.cpp)
      {"floor", applyFloorExact},  // Anvil 2.0 (cuts.cpp)
      {"arches", applyArchCutExact},  // Anvil 2.0 (cuts.cpp)
      {"guidecut", applyGuideCutExact},  // Anvil 2.0 (cuts.cpp)
      {"chop", applyChopExact},  // Anvil 2.0 (cuts.cpp)
      {"hammer", applyHammerNative},  // Anvil 2.0 (hammer.cpp)
      {"solid", applySolidNative},  // Anvil 2.0 (steppedwrap.cpp)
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
      {"raise", applyRaiseExact},  // Anvil 2.0 (adds.cpp): with no soft edge; a soft edge falls back
      {"stretch", applyStretchNew},
      {"bodyshape", applyWarp},  // Anvil 2.0 (stretch.cpp): the outline warp; the % shaping stays the page's  // Anvil 2.0 (stretch.cpp); steps from Anvil 1 fall back
  };
  return steps;
}

}  // namespace anvil
