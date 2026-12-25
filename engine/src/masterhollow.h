// The Master Hollow: a car model made into a slot car body (masterhollow.cpp).
#pragma once
#include <nlohmann/json.hpp>

#include "mesh.h"
#include "steps.h"

namespace anvil {

/** params: as engine/PROTOCOL's step "hollow", method "master" (every length in mm of the printed body). */
StepOut applyMasterHollow(const Mesh& mesh, const nlohmann::json& params);

}  // namespace anvil
