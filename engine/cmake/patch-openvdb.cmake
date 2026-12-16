# OpenVDB's build files expect to be the top-level project (they use
# CMAKE_SOURCE_DIR for their own folder). Built inside the engine they point at
# OpenVDB's own source folder instead. Run by FetchContent as the patch step.
foreach(file cmake/OpenVDBUtils.cmake openvdb/openvdb/CMakeLists.txt)
  file(READ "${file}" text)
  string(REPLACE "\${CMAKE_SOURCE_DIR}" "\${OpenVDB_SOURCE_DIR}" text "${text}")
  file(WRITE "${file}" "${text}")
endforeach()
