# SlotForge Anvil's native geometry engine (Anvil 2.0).
# One program, anvil-engine, that Anvil's desktop side starts and talks to
# over its standard input and output (see engine/PROTOCOL.md).
# Every library is fetched from its own source at a fixed version and linked
# in, so the program needs nothing else installed to run.
cmake_minimum_required(VERSION 3.24)
project(anvil_engine VERSION 2.2.0 LANGUAGES C CXX)

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
# No fused multiply-add: GCC and Clang fuse a*b+c into one instruction wherever the
# processor has one (every ARM, so Linux arm64 and Apple silicon), which rounds
# differently from Windows. Exact cuts and rays at a face's edge or corner then
# land on the other side: holes, extra pieces. Off for the engine and its libraries.
if(NOT MSVC)
  add_compile_options(-ffp-contract=off)
endif()
if(NOT CMAKE_BUILD_TYPE AND NOT CMAKE_CONFIGURATION_TYPES)
  set(CMAKE_BUILD_TYPE Release)
endif()
# Windows: link the C++ runtime in, so no separate runtime install is needed.
set(CMAKE_MSVC_RUNTIME_LIBRARY "MultiThreaded$<$<CONFIG:Debug>:Debug>")
set(BUILD_SHARED_LIBS OFF CACHE BOOL "" FORCE)

include(FetchContent)

# oneTBB: the multi-core library both Manifold and OpenVDB build on, fetched
# once and handed to both (find_package(TBB) finds this one).
set(TBB_TEST OFF CACHE INTERNAL "")
set(TBB_STRICT OFF CACHE INTERNAL "")
set(TBB_EXAMPLES OFF CACHE INTERNAL "")
FetchContent_Declare(
  TBB
  GIT_REPOSITORY https://github.com/uxlfoundation/oneTBB.git
  GIT_TAG v2022.3.0
  GIT_SHALLOW TRUE
  OVERRIDE_FIND_PACKAGE
)
FetchContent_MakeAvailable(TBB)

# Manifold: exact solid booleans and hulls, with its multi-core (TBB) backend.
set(MANIFOLD_PAR ON CACHE BOOL "" FORCE)
set(MANIFOLD_USE_BUILTIN_TBB OFF CACHE BOOL "" FORCE)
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

# OpenVDB: sparse volumes and level sets (distance fields), for Rebuild and,
# later, the Hollow. Core library only, no compression or file formats.
set(OPENVDB_BUILD_CORE ON CACHE BOOL "" FORCE)
set(OPENVDB_CORE_SHARED OFF CACHE BOOL "" FORCE)
set(OPENVDB_CORE_STATIC ON CACHE BOOL "" FORCE)
set(OPENVDB_BUILD_BINARIES OFF CACHE BOOL "" FORCE)
set(OPENVDB_BUILD_UNITTESTS OFF CACHE BOOL "" FORCE)
set(OPENVDB_BUILD_PYTHON_MODULE OFF CACHE BOOL "" FORCE)
set(OPENVDB_FUTURE_DEPRECATION OFF CACHE BOOL "" FORCE)
set(USE_BLOSC OFF CACHE BOOL "" FORCE)
set(USE_ZLIB OFF CACHE BOOL "" FORCE)
set(USE_ZSTD OFF CACHE BOOL "" FORCE)
set(USE_CCACHE OFF CACHE BOOL "" FORCE)
set(USE_EXPLICIT_INSTANTIATION OFF CACHE BOOL "" FORCE)
FetchContent_Declare(
  openvdb
  GIT_REPOSITORY https://github.com/AcademySoftwareFoundation/openvdb.git
  GIT_TAG v14.0.0
  GIT_SHALLOW TRUE
  PATCH_COMMAND ${CMAKE_COMMAND} -P ${CMAKE_CURRENT_SOURCE_DIR}/cmake/patch-openvdb.cmake
  UPDATE_DISCONNECTED TRUE
)

FetchContent_MakeAvailable(manifold json openvdb)

add_executable(anvil-engine
  src/main.cpp src/protocol.cpp src/memory.cpp src/bodies.cpp
  src/mesh.cpp src/fill.cpp src/tape.cpp src/workbody.cpp src/tapesolid.cpp src/windowlay.cpp src/windowcarry.cpp src/rays.cpp src/steps.cpp src/reduce.cpp
  src/jsmath.cpp src/skins.cpp src/scansmooth.cpp
  src/slice.cpp src/symmetry.cpp
  src/bvh.cpp src/rebuild.cpp src/queries.cpp src/winding.cpp src/holefill.cpp src/lightfix.cpp src/reducenew.cpp src/scansmoothnew.cpp src/intersect.cpp src/square.cpp src/roundedge.cpp src/arches.cpp src/wallthick.cpp src/windowcut.cpp src/posts.cpp src/details.cpp src/glass.cpp src/glassmesh.cpp src/glasscar.cpp src/glasscabin.cpp src/glassone.cpp src/glassgoes.cpp src/glasslayout.cpp src/glasstext.cpp src/windowmake.cpp src/windowseat.cpp src/shellwall.cpp src/shelloutside.cpp src/shellparts.cpp src/shellarches.cpp src/shellstep.cpp src/hollowfield.cpp src/scanhollow.cpp src/steppedwrap.cpp src/openings.cpp src/stretch.cpp src/bodyshape.cpp src/place.cpp src/solid.cpp src/tapetouch.cpp src/tyrefit.cpp src/chassisbody.cpp src/clearance.cpp src/makeroom.cpp src/cuts.cpp src/gluetabs.cpp src/squish.cpp src/adds.cpp src/drawnarea.cpp src/wallcut.cpp src/raisearea.cpp src/hammer.cpp src/windowfind.cpp src/lampfind.cpp src/lampmake.cpp src/windowglass.cpp src/windowguess.cpp src/outline.cpp src/unpost.cpp src/unaxle.cpp src/archflare.cpp src/masteropen.cpp src/masterhollow.cpp src/masterheal.cpp)
target_compile_definitions(anvil-engine PRIVATE ANVIL_ENGINE_VERSION="${PROJECT_VERSION}")
target_link_libraries(anvil-engine PRIVATE manifold::manifold nlohmann_json::nlohmann_json openvdb_static TBB::tbb)
if(MSVC)
  target_compile_options(anvil-engine PRIVATE /W3 /permissive- /utf-8 /bigobj)
  target_link_libraries(anvil-engine PRIVATE psapi)
else()
  target_compile_options(anvil-engine PRIVATE -Wall -Wextra)
endif()
