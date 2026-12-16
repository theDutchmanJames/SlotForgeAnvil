# SlotForge Anvil's native geometry engine (Anvil 2.0).
# One program, anvil-engine, that Anvil's desktop side starts and talks to
# over its standard input and output (see engine/PROTOCOL.md).
# Every library is fetched from its own source at a fixed version and linked
# in, so the program needs nothing else installed to run.
cmake_minimum_required(VERSION 3.24)
project(anvil_engine VERSION 0.1.0 LANGUAGES C CXX)

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
if(NOT CMAKE_BUILD_TYPE AND NOT CMAKE_CONFIGURATION_TYPES)
  set(CMAKE_BUILD_TYPE Release)
endif()
# Windows: link the C++ runtime in, so no separate runtime install is needed.
set(CMAKE_MSVC_RUNTIME_LIBRARY "MultiThreaded$<$<CONFIG:Debug>:Debug>")
set(BUILD_SHARED_LIBS OFF CACHE BOOL "" FORCE)

include(FetchContent)

# Manifold: exact solid booleans and hulls, with its multi-core (TBB) backend.
set(MANIFOLD_PAR ON CACHE BOOL "" FORCE)
set(MANIFOLD_USE_BUILTIN_TBB ON CACHE BOOL "" FORCE)
set(MANIFOLD_TEST OFF CACHE BOOL "" FORCE)
set(MANIFOLD_CBIND OFF CACHE BOOL "" FORCE)
set(MANIFOLD_PYBIND OFF CACHE BOOL "" FORCE)
set(MANIFOLD_DOWNLOADS ON CACHE BOOL "" FORCE)
FetchContent_Declare(
  manifold
  GIT_REPOSITORY https://github.com/elalish/manifold.git
  GIT_TAG v4.0.0
  GIT_SHALLOW TRUE
)

# nlohmann/json: the small JSON header of each message.
set(JSON_BuildTests OFF CACHE INTERNAL "")
# The release archive: headers and build files only (the repository's test
# files have paths too long for Windows in a deep folder).
FetchContent_Declare(
  json
  URL https://github.com/nlohmann/json/releases/download/v3.12.0/json.tar.xz
  URL_HASH SHA256=42f6e95cad6ec532fd372391373363b62a14af6d771056dbfc86160e6dfff7aa
  DOWNLOAD_EXTRACT_TIMESTAMP TRUE
)

FetchContent_MakeAvailable(manifold json)

add_executable(anvil-engine
  src/main.cpp src/protocol.cpp src/memory.cpp
  src/mesh.cpp src/fill.cpp src/tape.cpp src/rays.cpp src/steps.cpp src/reduce.cpp
  src/jsmath.cpp src/skins.cpp src/scansmooth.cpp
  src/slice.cpp src/symmetry.cpp
  src/bvh.cpp src/rebuild.cpp src/queries.cpp)
target_compile_definitions(anvil-engine PRIVATE ANVIL_ENGINE_VERSION="${PROJECT_VERSION}")
target_link_libraries(anvil-engine PRIVATE manifold::manifold nlohmann_json::nlohmann_json)
if(MSVC)
  target_compile_options(anvil-engine PRIVATE /W3 /permissive- /utf-8)
  target_link_libraries(anvil-engine PRIVATE psapi)
else()
  target_compile_options(anvil-engine PRIVATE -Wall -Wextra)
endif()
