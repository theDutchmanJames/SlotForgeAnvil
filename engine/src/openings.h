// The body's openings as the stepped Hollow finds and places them (Anvil 2.0):
// see openings.cpp.
#pragma once
#include <nlohmann/json.hpp>
#include <string>

#include "mesh.h"

namespace anvil {

/** The openings' blocks for the engine, as shellwall.ts steppedOpeningsForEngine gives them:
 *  choices: the user's per opening (by key: off, depth); only: one kind ("arch") or all.
 *  leftOut: how many the user left out. */
nlohmann::json steppedOpenings(const Mesh& mesh, double wall, const nlohmann::json& choices, const std::string& only, int* leftOut);

struct QueryOut;
/** The stepped Hollow's preview: each opening's block at each depth, and what goes (steppedwrap.cpp). */
QueryOut steppedPreview(const Mesh& mesh, const nlohmann::json& params);

}  // namespace anvil
