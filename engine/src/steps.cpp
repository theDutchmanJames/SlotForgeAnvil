// The steps the engine runs (see steps.h). Repair menu, ported from
// src/geometry/engine.ts (delete) and repair.ts (fill).
#include "steps.h"

#include <algorithm>

#include "fill.h"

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

}  // namespace

const std::map<std::string, StepFn>& engineSteps() {
  static const std::map<std::string, StepFn> steps = {
      {"delete", applyDelete},
      {"fill", applyFill},
  };
  return steps;
}

}  // namespace anvil
