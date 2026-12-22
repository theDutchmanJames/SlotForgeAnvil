#include <cstring>

#include "protocol.h"

#ifdef _WIN32
#include <fcntl.h>
#include <io.h>
#endif

namespace anvil {

namespace {

constexpr uint64_t kMaxBuffer = uint64_t(1) << 36;  // 64 GB: a corrupt length, not a model

uint64_t padded(uint64_t n) { return (n + 7) & ~uint64_t(7); }

bool readAll(std::FILE* in, void* to, size_t n) {
  return n == 0 || std::fread(to, 1, n, in) == n;
}

bool skip(std::FILE* in, size_t n) {
  char pad[8];
  return readAll(in, pad, n);
}

void writeAll(std::FILE* out, const void* from, size_t n) {
  if (n) std::fwrite(from, 1, n, out);
}

}  // namespace

void binaryStdio() {
#ifdef _WIN32
  _setmode(_fileno(stdin), _O_BINARY);
  _setmode(_fileno(stdout), _O_BINARY);
#endif
}

bool readFrame(std::FILE* in, Frame& frame) {
  uint32_t head[2];
  if (!readAll(in, head, sizeof head)) return false;
  const uint32_t h = head[0], n = head[1];
  std::vector<uint64_t> lengths(n);
  if (!readAll(in, lengths.data(), n * sizeof(uint64_t))) return false;
  std::string json(h, '\0');
  if (!readAll(in, json.data(), h) || !skip(in, padded(h) - h)) return false;
  frame.header = nlohmann::json::parse(json);
  frame.buffers.assign(n, {});
  for (uint32_t i = 0; i < n; ++i) {
    if (lengths[i] > kMaxBuffer) throw std::runtime_error("buffer too large");
    frame.buffers[i].bytes.resize(lengths[i]);
    if (!readAll(in, frame.buffers[i].bytes.data(), lengths[i]) ||
        !skip(in, padded(lengths[i]) - lengths[i]))
      return false;
  }
  return true;
}

void writeFrame(std::FILE* out, const Frame& frame) {
  // Text that is not valid UTF-8 (a system message in the local code page) is replaced, not thrown on.
  const std::string json = frame.header.dump(-1, ' ', false, nlohmann::json::error_handler_t::replace);
  const uint32_t head[2] = {uint32_t(json.size()), uint32_t(frame.buffers.size())};
  writeAll(out, head, sizeof head);
  for (const Buffer& b : frame.buffers) {
    const uint64_t len = b.bytes.size();
    writeAll(out, &len, sizeof len);
  }
  static const char zeros[8] = {};
  writeAll(out, json.data(), json.size());
  writeAll(out, zeros, padded(json.size()) - json.size());
  for (const Buffer& b : frame.buffers) {
    writeAll(out, b.bytes.data(), b.bytes.size());
    writeAll(out, zeros, padded(b.bytes.size()) - b.bytes.size());
  }
  std::fflush(out);
}

}  // namespace anvil
