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

}  // namespace anvil
