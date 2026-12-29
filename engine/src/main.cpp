// anvil-engine: SlotForge Anvil's native geometry engine.
// Reads requests on standard input and answers on standard output
// (engine/PROTOCOL.md). Solids stay here, named by handles.
#include <algorithm>
#include <condition_variable>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <deque>
#include <exception>
#include <mutex>
#include <stdexcept>
#include <string>
#include <thread>
#include <unordered_map>
#include <vector>

#include <manifold/manifold.h>

#include "protocol.h"
#include "steps.h"
#include "stopjob.h"
#include "queries.h"

namespace anvil {
void memoryUse(uint64_t& now, uint64_t& peak);
}

using anvil::Buffer;
using anvil::Frame;
using manifold::Manifold;
using manifold::MeshGL64;
using json = nlohmann::json;

namespace {

std::unordered_map<uint32_t, Manifold> solids;
uint32_t nextHandle = 1;

uint32_t keep(Manifold m) {
  const uint32_t h = nextHandle++;
  solids.emplace(h, std::move(m));
  return h;
}

const Manifold& solidOf(uint32_t h) {
  auto it = solids.find(h);
  if (it == solids.end()) throw std::runtime_error("unknown handle " + std::to_string(h));
  return it->second;
}

const Buffer& buffer(const Frame& req, size_t i, const char* what) {
  if (req.buffers.size() <= i) throw std::runtime_error(std::string("missing buffer: ") + what);
  return req.buffers[i];
}

std::vector<Manifold> solidsOf(const Buffer& handles) {
  std::vector<Manifold> out;
  out.reserve(handles.count<uint32_t>());
  const uint32_t* h = handles.as<uint32_t>();
  for (size_t i = 0; i < handles.count<uint32_t>(); ++i) out.push_back(solidOf(h[i]));
  return out;
}

// Raises an error if a result failed, instead of handing back a broken solid.
const Manifold& checked(const Manifold& m) {
  const Manifold::Error e = m.Status();
  if (e != Manifold::Error::NoError) throw std::runtime_error(manifold::ToString(e));
  return m;
}

unsigned cores() { return std::max(1u, std::thread::hardware_concurrency()); }

json opSolid(const Frame& req) {
  const Buffer& pos = buffer(req, 0, "positions");
  const Buffer& tri = buffer(req, 1, "triangles");
  MeshGL64 mesh;
  mesh.numProp = 3;
  mesh.vertProperties.assign(pos.as<double>(), pos.as<double>() + pos.count<double>());
  mesh.triVerts.assign(tri.as<uint32_t>(), tri.as<uint32_t>() + tri.count<uint32_t>());
  const uint64_t verts = mesh.vertProperties.size() / 3;
  for (uint64_t v : mesh.triVerts)
    if (v >= verts) throw std::runtime_error("a triangle names a vertex that does not exist");
  Manifold m(mesh);
  checked(m);
  return {{"handle", keep(m)}, {"tris", m.NumTri()}};
}

// One convex hull per run of points; the hulls are made on every core.
Frame opHulls(const Frame& req) {
  const Buffer& pts = buffer(req, 0, "points");
  const Buffer& starts = buffer(req, 1, "starts");
  const double* p = pts.as<double>();
  const size_t nPts = pts.count<double>() / 3;
  const uint32_t* s = starts.as<uint32_t>();
  const size_t n = starts.count<uint32_t>();
  for (size_t i = 0; i < n; ++i)
    if (s[i] > nPts || (i + 1 < n && s[i + 1] < s[i])) throw std::runtime_error("bad hull starts");
  std::vector<Manifold> hulls(n);
  const unsigned threads = std::min<size_t>(cores(), std::max<size_t>(1, n / 256));
  std::vector<std::thread> pool;
  for (unsigned t = 0; t < threads; ++t)
    pool.emplace_back([&, t] {
      std::vector<manifold::vec3> v;
      for (size_t i = t; i < n; i += threads) {
        const size_t a = s[i], b = i + 1 < n ? s[i + 1] : nPts;
        v.clear();
        for (size_t k = a; k < b; ++k) v.emplace_back(p[3 * k], p[3 * k + 1], p[3 * k + 2]);
        hulls[i] = Manifold::Hull(v);
      }
    });
  for (auto& th : pool) th.join();
  std::vector<uint32_t> handles(n);
  for (size_t i = 0; i < n; ++i) handles[i] = keep(std::move(hulls[i]));
  Frame out;
  out.header = {{"count", n}};
  out.buffers.push_back(anvil::bufferOf(handles));
  return out;
}

json opBoolean(const Frame& req, manifold::OpType op) {
  std::vector<Manifold> parts;
  if (op == manifold::OpType::Subtract) parts.push_back(solidOf(req.header.at("a").get<uint32_t>()));
  for (Manifold& m : solidsOf(buffer(req, 0, "handles"))) parts.push_back(std::move(m));
  if (parts.empty()) throw std::runtime_error("no solids given");
  Manifold result = parts.size() == 1 ? parts[0] : Manifold::BatchBoolean(parts, op);
  checked(result);
  return {{"handle", keep(result)}, {"tris", result.NumTri()}};
}

Frame opMesh(const Frame& req) {
  const Manifold& m = checked(solidOf(req.header.at("handle").get<uint32_t>()));
  MeshGL64 mesh = m.GetMeshGL64();
  std::vector<double> pos;
  const size_t verts = mesh.NumVert();
  pos.reserve(verts * 3);
  for (size_t v = 0; v < verts; ++v)
    for (int k = 0; k < 3; ++k) pos.push_back(mesh.vertProperties[v * mesh.numProp + k]);
  std::vector<uint32_t> tri(mesh.triVerts.begin(), mesh.triVerts.end());
  Frame out;
  out.header = {{"verts", verts}, {"tris", tri.size() / 3}};
  out.buffers.push_back(anvil::bufferOf(pos));
  out.buffers.push_back(anvil::bufferOf(tri));
  return out;
}

json opInfo(const Frame& req) {
  const Manifold& m = checked(solidOf(req.header.at("handle").get<uint32_t>()));
  return {{"tris", m.NumTri()},    {"verts", m.NumVert()},  {"volume", m.Volume()},
          {"area", m.SurfaceArea()}, {"genus", m.Genus()}, {"empty", m.IsEmpty()}};
}

json opFree(const Frame& req) {
  const Buffer& handles = buffer(req, 0, "handles");
  size_t freed = 0;
  for (size_t i = 0; i < handles.count<uint32_t>(); ++i) freed += solids.erase(handles.as<uint32_t>()[i]);
  return {{"freed", freed}};
}

// One of Anvil's steps, run here (steps.cpp): the mesh in, the new mesh and
// what the step says about it out. Errors are worded for the user.
Frame opStep(const Frame& req) {
  const std::string type = req.header.at("type").get<std::string>();
  const auto& steps = anvil::engineSteps();
  auto it = steps.find(type);
  if (it == steps.end()) throw std::runtime_error("The engine has no step " + type + ".");
  const Buffer& pos = buffer(req, 0, "positions");
  const Buffer& tri = buffer(req, 1, "triangles");
  anvil::Mesh mesh;
  mesh.pos.assign(pos.as<float>(), pos.as<float>() + pos.count<float>());
  mesh.idx.assign(tri.as<uint32_t>(), tri.as<uint32_t>() + tri.count<uint32_t>());
  if (mesh.pos.size() % 3 || mesh.idx.size() % 3) throw std::runtime_error("damaged mesh");
  if (mesh.idx.empty()) throw anvil::StepError("The body is empty: an earlier step left nothing.");
  for (uint32_t v : mesh.idx)
    if (v >= mesh.vertexCount()) throw std::runtime_error("a triangle names a vertex that does not exist");
  const json params = req.header.value("params", json::object());
  // A step that names triangles by number (Eraser, Parts, Smooth on a selection) says how
  // many the body had: a change before it moves the numbers, so it stops rather than
  // deleting the wrong ones.
  if (params.is_object() && params.contains("facesOf") && params["facesOf"].is_number() && params["facesOf"].get<double>() != double(mesh.faceCount()))
    throw anvil::StepError("This step no longer matches the model, because an earlier step changed it. Remove it and make it again.");
  const anvil::Tape tape = anvil::tapeOf(req.header.value("tape", json::array()));
  anvil::StepOut out = it->second(mesh, params, tape);
  Frame reply;
  reply.header = {{"info", out.info}};
  reply.buffers.push_back(anvil::bufferOf(out.mesh.pos));
  reply.buffers.push_back(anvil::bufferOf(out.mesh.idx));
  return reply;
}

// A question about a body (queries.cpp): the mesh in, the answer out.
Frame opQuery(const Frame& req) {
  const std::string name = req.header.at("name").get<std::string>();
  const auto& qs = anvil::engineQueries();
  auto it = qs.find(name);
  if (it == qs.end()) throw std::runtime_error("The engine has no query " + name + ".");
  const Buffer& pos = buffer(req, 0, "positions");
  const Buffer& tri = buffer(req, 1, "triangles");
  anvil::Mesh mesh;
  mesh.pos.assign(pos.as<float>(), pos.as<float>() + pos.count<float>());
  mesh.idx.assign(tri.as<uint32_t>(), tri.as<uint32_t>() + tri.count<uint32_t>());
  if (mesh.pos.size() % 3 || mesh.idx.size() % 3) throw std::runtime_error("damaged mesh");
  const json params = req.header.value("params", json::object());
  // (the Glass panel's queries name a body the engine already has)
  const bool kept = params.is_object() && params.contains("car") && params["car"].is_string();
  if (mesh.idx.empty() && !kept) throw anvil::StepError("The body is empty: an earlier step left nothing.");
  for (uint32_t v : mesh.idx)
    if (v >= mesh.vertexCount()) throw std::runtime_error("a triangle names a vertex that does not exist");
  anvil::QueryOut out = it->second(mesh, params);
  Frame reply;
  reply.header = {{"value", out.value}};
  reply.buffers = std::move(out.buffers);
  return reply;
}

json opStats() {
  uint64_t now, peak;
  anvil::memoryUse(now, peak);
  return {{"solids", solids.size()}, {"memory", now}, {"peakMemory", peak}};
}

// The messages, read on a thread of their own, so a cancel is heard while a job runs. A request may
// carry a `job`, the asker's own number for what it belongs to; {"op": "cancel", "job": n} stops its steps
// and queries: those that wait are not begun, and the one that runs ends at its next stopPoint (a tool
// without any works on to its end). A cancel gets no answer: what it stopped answers that it was.
class Inbox {
 public:
  Inbox() : reader_([this] { read(); }) {}
  ~Inbox() { reader_.join(); }
  /** The next request, with the stop flag as it is for that one; false when there are no more. */
  bool take(Frame& req) {
    std::unique_lock<std::mutex> hold(lock_);
    came_.wait(hold, [&] { return over_ || !waiting_.empty(); });
    if (waiting_.empty()) return false;
    req = std::move(waiting_.front().frame);
    running_ = waiting_.front().job;
    anvil::stopFlag = waiting_.front().stopped;
    waiting_.pop_front();
    return true;
  }
  /** The request that was taken is dealt with: a cancel for it comes too late. */
  void done() {
    std::lock_guard<std::mutex> hold(lock_);
    running_ = kNone;
    anvil::stopFlag = false;
  }
  /** A message could not be read: the stream is out of step. */
  bool broken() {
    std::lock_guard<std::mutex> hold(lock_);
    return broken_;
  }

 private:
  static constexpr int64_t kNone = -1;
  struct Waiting {
    Frame frame;
    int64_t job;
    bool stopped;
  };
  static int64_t jobOf(const json& header) {
    const auto it = header.find("job");
    return it != header.end() && it->is_number_integer() && it->get<int64_t>() >= 0 ? it->get<int64_t>() : kNone;
  }
  void read() {
    for (bool more = true; more;) {
      Frame f;
      bool broken = false;
      std::string op;
      int64_t job = kNone;
      try {
        more = anvil::readFrame(stdin, f);
        if (more) op = f.header.value("op", ""), job = jobOf(f.header);
      } catch (const std::exception& e) {
        std::fprintf(stderr, "anvil-engine: unreadable message: %s\n", e.what());
        more = false, broken = true;
      }
      std::lock_guard<std::mutex> hold(lock_);
      if (more && op == "cancel") {
        if (job == kNone) continue;
        for (Waiting& w : waiting_) w.stopped = w.stopped || w.job == job;
        if (running_ == job) anvil::stopFlag = true;
        continue;
      }
      if (more) waiting_.push_back({std::move(f), job, false});
      // (nothing is read after quit, so this thread is at its end when the program is)
      if (op == "quit") more = false;
      over_ = !more, broken_ = broken;
      came_.notify_one();
    }
  }

  std::mutex lock_;
  std::condition_variable came_;
  std::deque<Waiting> waiting_;
  int64_t running_ = kNone;
  bool over_ = false, broken_ = false;
  std::thread reader_;  // last: it uses the others from its first moment
};

}  // namespace

int main() {
  anvil::binaryStdio();
  std::fprintf(stderr, "anvil-engine %s ready (%u cores)\n", ANVIL_ENGINE_VERSION, cores());
  Inbox inbox;
  Frame req;
  while (inbox.take(req)) {
    Frame reply;
    const json id = req.header.value("id", json());
    const std::string op = req.header.value("op", "");
    bool quit = false;
    try {
      // (cancelled while it waited: nothing of it has begun, so this holds for every tool)
      if (anvil::stopFlag && (op == "step" || op == "query")) throw anvil::Stopped{};
      if (op == "hello")
      {
        json names = json::array();
        for (const auto& [name, _] : anvil::engineSteps()) names.push_back(name);
        json queries = json::array();
        for (const auto& [name, _] : anvil::engineQueries()) queries.push_back(name);
        reply.header = {{"version", ANVIL_ENGINE_VERSION}, {"manifold", "4.0.0"}, {"cores", cores()}, {"steps", names}, {"queries", queries}, {"cancel", true}};
      }
      else if (op == "solid") reply.header = opSolid(req);
      else if (op == "hulls") reply = opHulls(req);
      else if (op == "union") reply.header = opBoolean(req, manifold::OpType::Add);
      else if (op == "subtract") reply.header = opBoolean(req, manifold::OpType::Subtract);
      else if (op == "intersect") reply.header = opBoolean(req, manifold::OpType::Intersect);
      else if (op == "mesh") reply = opMesh(req);
      else if (op == "info") reply.header = opInfo(req);
      else if (op == "free") reply.header = opFree(req);
      else if (op == "stats") reply.header = opStats();
      else if (op == "step") reply = opStep(req);
      else if (op == "query") reply = opQuery(req);
      else if (op == "quit") reply.header = json::object(), quit = true;
      else throw std::runtime_error("unknown op: " + op);
    } catch (const anvil::Stopped&) {
      reply = Frame{};
      reply.header = {{"error", "Stopped."}, {"stopped", true}};
    } catch (const json::exception& e) {
      // A setting of the wrong kind (a number left empty arrives as null): said plainly.
      reply = Frame{};
      reply.header = {{"error", std::string("A setting of this step is missing or damaged (") + e.what() + ")."}, {"stepError", true}};
    } catch (const anvil::StepError& e) {
      // A step's own error, for the user: the step shows it.
      reply = Frame{};
      reply.header = {{"error", e.what()}, {"stepError", true}};
    } catch (const std::exception& e) {
      reply = Frame{};
      reply.header = {{"error", e.what()}};
    }
    inbox.done();
    reply.header["id"] = id;
    try {
      anvil::writeFrame(stdout, reply);
    } catch (const std::exception& e) {
      // The answer could not be written: a plain error with the same id, so Anvil is not left waiting.
      Frame err;
      err.header = {{"error", std::string("The engine could not send its answer: ") + e.what()}, {"id", id}};
      anvil::writeFrame(stdout, err);
    }
    if (quit) break;
  }
  return inbox.broken() ? 2 : 0;  // (2: Anvil starts the engine again)
}
