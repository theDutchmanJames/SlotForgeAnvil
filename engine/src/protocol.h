// Reading and writing anvil-engine frames (see engine/PROTOCOL.md).
#pragma once
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <string>
#include <vector>

#include <nlohmann/json.hpp>

namespace anvil {

struct Buffer {
  std::vector<uint8_t> bytes;
  template <typename T>
  const T* as() const { return reinterpret_cast<const T*>(bytes.data()); }
  template <typename T>
  size_t count() const { return bytes.size() / sizeof(T); }
};

struct Frame {
  nlohmann::json header;
  std::vector<Buffer> buffers;
};

// Puts standard input and output into binary mode (Windows needs this).
void binaryStdio();
// Reads one frame; false at the end of input.
bool readFrame(std::FILE* in, Frame& frame);
// Writes one frame and flushes it.
void writeFrame(std::FILE* out, const Frame& frame);

template <typename T>
Buffer bufferOf(const std::vector<T>& values) {
  Buffer b;
  b.bytes.resize(values.size() * sizeof(T));
  if (!values.empty()) std::memcpy(b.bytes.data(), values.data(), b.bytes.size());
  return b;
}

}  // namespace anvil
