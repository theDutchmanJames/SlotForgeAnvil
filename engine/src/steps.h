// Anvil's steps that run in the engine. Each takes the mesh and the step's
// settings (as the project file has them) and gives back the new mesh and
// what it wants to say about it, as the step's code in src/geometry did.
#pragma once
#include <functional>
#include <map>
#include <string>

#include <nlohmann/json.hpp>

#include "mesh.h"
#include "tape.h"

namespace anvil {

struct StepOut {
  Mesh mesh;
  nlohmann::json info;  // null when the step says nothing
};

/** params: the step's settings; tape: the masking tape the step sees (empty without). */
using StepFn = std::function<StepOut(const Mesh&, const nlohmann::json& params, const Tape& tape)>;

StepOut applyReduce(const Mesh& mesh, const nlohmann::json& params, const Tape& tape);
StepOut applyReduceNew(const Mesh& mesh, const nlohmann::json& params, const Tape& tape);
StepOut applyScanSmoothNew(const Mesh& mesh, const nlohmann::json& params, const Tape& tape);
StepOut applySymmetrizeNew(const Mesh& mesh, const nlohmann::json& params, const Tape& tape);
nlohmann::json bestMirrorPlane(const Mesh& mesh, size_t count);
StepOut applyRoundNew(const Mesh& mesh, const nlohmann::json& params, const Tape& tape);
StepOut applyWindowsExact(const Mesh& mesh, const nlohmann::json& params, const Tape& tape);
StepOut applyLamps(const Mesh& mesh, const nlohmann::json& params, const Tape& tape);
StepOut applyPostsExact(const Mesh& mesh, const nlohmann::json& params, const Tape& tape);
StepOut applyTextExact(const Mesh& mesh, const nlohmann::json& params, const Tape& tape);
StepOut applyPanelLinesExact(const Mesh& mesh, const nlohmann::json& params, const Tape& tape);
StepOut applyMountsExact(const Mesh& mesh, const nlohmann::json& params, const Tape& tape);
StepOut applyShellNative(const Mesh& mesh, const nlohmann::json& params, const Tape& tape);
StepOut applyLightFix(const Mesh& mesh, const nlohmann::json& params, const Tape& tape);
StepOut applyScanSmooth(const Mesh& mesh, const nlohmann::json& params, const Tape& tape);
StepOut applySymmetrize(const Mesh& mesh, const nlohmann::json& params, const Tape& tape);
StepOut applyRebuild(const Mesh& mesh, const nlohmann::json& params, const Tape& tape);
StepOut applyFloorExact(const Mesh& mesh, const nlohmann::json& params, const Tape& tape);
StepOut applyArchCutExact(const Mesh& mesh, const nlohmann::json& params, const Tape& tape);
StepOut applyGuideCutExact(const Mesh& mesh, const nlohmann::json& params, const Tape& tape);
StepOut applyMakeRoom(const Mesh& mesh, const nlohmann::json& params, const Tape& tape);  // makeroom.cpp
StepOut applyChopExact(const Mesh& mesh, const nlohmann::json& params, const Tape& tape);
StepOut applyHammerNative(const Mesh& mesh, const nlohmann::json& params, const Tape& tape);
StepOut applyMakeSolid(const Mesh& mesh, const nlohmann::json& params, const Tape& tape);
StepOut applyInteriorExact(const Mesh& mesh, const nlohmann::json& params, const Tape& tape);
StepOut applySliceExact(const Mesh& mesh, const nlohmann::json& params, const Tape& tape);
StepOut applyCutoffExact(const Mesh& mesh, const nlohmann::json& params, const Tape& tape);
StepOut applyLineCutExact(const Mesh& mesh, const nlohmann::json& params, const Tape& tape);
StepOut applyRaiseExact(const Mesh& mesh, const nlohmann::json& params, const Tape& tape);
StepOut applyUnpost(const Mesh& mesh, const nlohmann::json& params, const Tape& tape);
StepOut applyUnaxle(const Mesh& mesh, const nlohmann::json& params, const Tape& tape);
StepOut applyArchFlare(const Mesh& mesh, const nlohmann::json& params, const Tape& tape);
StepOut applyAttach(const Mesh& mesh, const nlohmann::json& params, const Tape& tape);
StepOut applyBodyShape(const Mesh& mesh, const nlohmann::json& params, const Tape& tape);
StepOut applyOrient(const Mesh& mesh, const nlohmann::json& params, const Tape& tape);
StepOut applyScale(const Mesh& mesh, const nlohmann::json& params, const Tape& tape);
StepOut applyStretchNew(const Mesh& mesh, const nlohmann::json& params, const Tape& tape);

/** The steps the engine runs, by their type in a project. */
const std::map<std::string, StepFn>& engineSteps();

}  // namespace anvil
