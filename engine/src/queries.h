// What the panels ask about the built body (worker methods in
// src/geometry/engine.worker.ts), answered here.
#pragma once
#include <functional>
#include <map>
#include <string>
#include <vector>

#include <nlohmann/json.hpp>

#include "mesh.h"
#include "protocol.h"

namespace anvil {

struct QueryOut {
  nlohmann::json value;
  std::vector<Buffer> buffers;
};
using QueryFn = std::function<QueryOut(const Mesh&, const nlohmann::json& params)>;
const std::map<std::string, QueryFn>& engineQueries();

}  // namespace anvil
