// anvil-engine: SlotForge Anvil's native geometry engine.
// Reads requests on standard input and answers on standard output
// (engine/PROTOCOL.md). Bodies stay here, named by numbers (bodies.h), and solids, named by handles.
#include <algorithm>
#include <atomic>
#include <condition_variable>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <deque>
#include <exception>
#include <mutex>
#include <set>
#include <stdexcept>
#include <string>
#include <thread>
#include <unordered_map>
#include <vector>

#include <manifold/manifold.h>
#include <tbb/task_arena.h>

#include "bodies.h"
#include "protocol.h"
#include "steps.h"
#include "stopjob.h"
#include "queries.h"

namespace anvil {
void memoryUse(uint64_t& now, uint64_t& peak);
}

using anvil::Buffer;
using anvil::Frame;
namespace bodies = anvil::bodies;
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

// The body a request is about: the one it names ("body": number), or the mesh that comes with it, which is kept.
bodies::Kept bodyOf(const Frame& req) {
  if (const auto it = req.header.find("body"); it != req.header.end()) return bodies::numbered(it->get<uint32_t>());
  const Buffer& pos = buffer(req, 0, "positions");
  const Buffer& tri = buffer(req, 1, "triangles");
  anvil::Mesh mesh;
  mesh.pos.assign(pos.as<float>(), pos.as<float>() + pos.count<float>());
  mesh.idx.assign(tri.as<uint32_t>(), tri.as<uint32_t>() + tri.count<uint32_t>());
  if (mesh.pos.size() % 3 || mesh.idx.size() % 3) throw std::runtime_error("damaged mesh");
  for (uint32_t v : mesh.idx)
    if (v >= mesh.vertexCount()) throw std::runtime_error("a triangle names a vertex that does not exist");
  return bodies::keep(std::move(mesh));
}

json opKeep(const Frame& req) {
  const bodies::Kept body = bodyOf(req);
  return {{"body", body->number}};
}

// The figures of a body, and per half-edge its partner.
Frame opAbout(const Frame& req) {
  const bodies::Kept body = bodyOf(req);
  const std::shared_ptr<const bodies::About> a = body->about();
  const auto three = [](const double* v) { return json{v[0], v[1], v[2]}; };
  Frame reply;
  reply.header = {{"body", body->number}, {"triangles", a->triangles}, {"vertices", a->vertices}, {"bounds", {{"min", three(a->box.min)}, {"max", three(a->box.max)}, {"size", three(a->box.size)}}},
                  {"openEdges", a->openEdges}, {"faultyEdges", a->faultyEdges}, {"parts", a->parts}};
  // (Only what is closed has something in it.)
  if (a->closed()) reply.header["volume"] = a->volume, reply.header["centre"] = a->volume != 0 ? three(a->centre) : json();
  reply.buffers.push_back(anvil::bufferOf(a->twins));
  return reply;
}

json opDrop(const Frame& req) {
  if (req.header.value("all", false)) return bodies::dropAll(), json{{"dropped", true}};
  const Buffer& numbers = buffer(req, 0, "bodies");
  size_t dropped = 0;
  for (size_t i = 0; i < numbers.count<uint32_t>(); ++i) dropped += bodies::drop(numbers.as<uint32_t>()[i]);
  return {{"dropped", dropped}};
}

json opLimit(const Frame& req) {
  bodies::limit(req.header.at("bytes").get<size_t>());
  return {{"bytes", bodies::use().bytes}};
}

// One of Anvil's steps, run here (steps.cpp): the body in, the new one and
// what the step says about it out. Errors are worded for the user.
Frame opStep(const Frame& req) {
  const std::string type = req.header.at("type").get<std::string>();
  const auto& steps = anvil::engineSteps();
  auto it = steps.find(type);
  if (it == steps.end()) throw std::runtime_error("The engine has no step " + type + ".");
  const bodies::Kept body = bodyOf(req);
  const anvil::Mesh& mesh = body->mesh;
  if (mesh.idx.empty()) throw anvil::StepError("The body is empty: an earlier step left nothing.");
  const json params = req.header.value("params", json::object());
  // A step that names triangles by number (Eraser, Parts, Smooth on a selection) says how
  // many the body had: a change before it moves the numbers, so it stops rather than
  // deleting the wrong ones.
  if (params.is_object() && params.contains("facesOf") && params["facesOf"].is_number() && params["facesOf"].get<double>() != double(mesh.faceCount()))
    throw anvil::StepError("This step no longer matches the model, because an earlier step changed it. Remove it and make it again.");
  const anvil::Tape tape = anvil::tapeOf(req.header.value("tape", json::array()));
  // Every step can be stopped, as far as it has places for it (stopjob.h).
  const anvil::Stoppable yes;
  anvil::StepOut out = it->second(mesh, params, tape);
  const bodies::Kept made = bodies::keep(std::move(out.mesh));
  Frame reply;
  reply.header = {{"info", out.info}, {"body", made->number}};
  reply.buffers.push_back(anvil::bufferOf(made->mesh.pos));
  reply.buffers.push_back(anvil::bufferOf(made->mesh.idx));
  return reply;
}

// A question about a body (queries.cpp).
Frame opQuery(const Frame& req) {
  const std::string name = req.header.at("name").get<std::string>();
  const auto& qs = anvil::engineQueries();
  auto it = qs.find(name);
  if (it == qs.end()) throw std::runtime_error("The engine has no query " + name + ".");
  const bodies::Kept body = bodyOf(req);
  const json params = req.header.value("params", json::object());
  // (the Glass panel's questions name what was made of a body before, glasscar.cpp)
  const bool car = params.is_object() && params.contains("car") && params["car"].is_string();
  if (body->mesh.idx.empty() && !car) throw anvil::StepError("The body is empty: an earlier step left nothing.");
  const anvil::Stoppable yes;
  anvil::QueryOut out = it->second(body->mesh, params);
  Frame reply;
  reply.header = {{"value", out.value}};
  reply.buffers = std::move(out.buffers);
  return reply;
}

json opStats() {
  uint64_t now, peak;
  anvil::memoryUse(now, peak);
  const bodies::Use kept = bodies::use();
  return {{"solids", solids.size()}, {"memory", now}, {"peakMemory", peak}, {"bodies", kept.count}, {"bodyBytes", kept.bytes}, {"bodyLimit", kept.limit}};
}

// Two lanes: the work, one request after the other, and beside it the small things (kLittle, and the questions quickQueries
// names), which never wait for a long search or a build. What the small ones use has to stand two at a time.
enum Lane { kWork, kQuick, kLanes };
const std::set<std::string> kLittle = {"hello", "stats", "keep", "about", "drop", "limit"};
std::string textOf(const json& header, const char* name) {
  const auto it = header.find(name);
  return it != header.end() && it->is_string() ? it->get<std::string>() : std::string();
}
Lane laneOf(const Frame& req, const std::string& op) {
  return kLittle.count(op) || (op == "query" && anvil::quickQueries().count(textOf(req.header, "name"))) ? kQuick : kWork;
}

// The messages, read on a thread of their own, so a cancel is heard while a job runs. A request may
// carry a `job`, the asker's own number for what it belongs to; {"op": "cancel", "job": n} stops its steps
// and queries: those that wait are not begun and answer at once, also when another job is still at work; the
// one that runs ends at its next stopPoint (a tool without any works on to its end). A cancel gets no answer
// itself: what it stopped answers that it was.
// It may also carry `live`, a name: of all requests with that name only the newest counts, and one that comes
// stops those before it in the same way.
void send(const Frame& reply, const json& id);
Frame stopped(bool newer) {
  Frame reply;
  reply.header = {{"error", newer ? "A newer question took its place." : "Stopped."}, {"stopped", true}};
  if (newer) reply.header["newer"] = true;
  return reply;
}

class Inbox {
 public:
  Inbox() : reader_([this] { read(); }) {}
  ~Inbox() { reader_.join(); }
  /** The next request of this lane, with the stop flag as it is for that one; false when there are no more. */
  bool take(Lane lane, Frame& req) {
    std::unique_lock<std::mutex> hold(lock_);
    came_[lane].wait(hold, [&] { return over_ || !waiting_[lane].empty(); });
    if (waiting_[lane].empty()) return false;
    Waiting& w = waiting_[lane].front();
    req = std::move(w.frame);
    running_[lane] = {w.job, w.live};
    flag(lane) = false;
    waiting_[lane].pop_front();
    return true;
  }
  /** The request that was taken is dealt with: a cancel for it comes too late. */
  void done(Lane lane) {
    std::lock_guard<std::mutex> hold(lock_);
    running_[lane] = {};
    flag(lane) = false;
  }
  /** Why the request that runs was stopped: a newer one took its place. */
  bool newer(Lane lane) {
    std::lock_guard<std::mutex> hold(lock_);
    return running_[lane].newer;
  }
  /** A message could not be read: the stream is out of step. */
  bool broken() {
    std::lock_guard<std::mutex> hold(lock_);
    return broken_;
  }
  static std::atomic<bool>& flag(Lane lane) {
    static std::atomic<bool> quick{false};
    return lane == kWork ? anvil::stopFlag : quick;
  }

 private:
  static constexpr int64_t kNone = -1;
  struct Waiting {
    Frame frame;
    int64_t job;
    std::string live;
  };
  struct Running {
    int64_t job = kNone;
    std::string live;
    bool newer = false;
  };
  static int64_t jobOf(const json& header) {
    const auto it = header.find("job");
    return it != header.end() && it->is_number_integer() && it->get<int64_t>() >= 0 ? it->get<int64_t>() : kNone;
  }
  /** Takes the steps and questions out of the lanes that no longer count (the lock is held). */
  template <class Which>
  void leave(const Which& which, std::vector<Frame>& gone) {
    for (auto& lane : waiting_)
      for (auto w = lane.begin(); w != lane.end();) {
        const std::string op = w->frame.header.value("op", "");
        if (which(*w) && (op == "step" || op == "query")) gone.push_back(std::move(w->frame)), w = lane.erase(w);
        else ++w;
      }
  }
  static void tell(const std::vector<Frame>& gone, bool newer) {
    for (const Frame& f : gone) {
      Frame reply = stopped(newer);
      const json id = f.header.value("id", json());
      reply.header["id"] = id;
      try {
        send(reply, id);
      } catch (const std::exception&) {
        // (nobody listens any more: the program is about to end)
      }
    }
  }
  void read() {
    for (bool more = true; more;) {
      Frame f;
      std::vector<Frame> gone;
      bool broken = false;
      std::string op, live;
      int64_t job = kNone;
      Lane lane = kWork;
      try {
        more = anvil::readFrame(stdin, f);
        if (more) op = f.header.value("op", ""), job = jobOf(f.header), live = textOf(f.header, "live"), lane = laneOf(f, op);
      } catch (const std::exception& e) {
        std::fprintf(stderr, "anvil-engine: unreadable message: %s\n", e.what());
        more = false, broken = true;
      }
      std::unique_lock<std::mutex> hold(lock_);
      if (more && op == "cancel") {
        if (job == kNone) continue;
        leave([&](const Waiting& w) { return w.job == job; }, gone);
        for (int l = 0; l < kLanes; ++l)
          if (running_[l].job == job) flag(Lane(l)) = true;
        hold.unlock();
        tell(gone, false);
        continue;
      }
      if (more && !live.empty()) {
        leave([&](const Waiting& w) { return w.live == live; }, gone);
        for (int l = 0; l < kLanes; ++l)
          if (running_[l].live == live) running_[l].newer = true, flag(Lane(l)) = true;
      }
      if (more) waiting_[lane].push_back({std::move(f), job, live});
      // (nothing is read after quit, so this thread is at its end when the program is)
      if (op == "quit") more = false;
      over_ = !more, broken_ = broken;
      for (auto& c : came_) c.notify_one();
      hold.unlock();
      tell(gone, true);
    }
  }

  std::mutex lock_;
  std::condition_variable came_[kLanes];
  std::deque<Waiting> waiting_[kLanes];
  Running running_[kLanes];
  bool over_ = false, broken_ = false;
  std::thread reader_;  // last: it uses the others from its first moment
};

Frame answer(const Frame& req, const std::string& op) {
  Frame reply;
  if (op == "hello") {
    json names = json::array(), queries = json::array(), quick = json::array();
    for (const auto& [name, _] : anvil::engineSteps()) names.push_back(name);
    for (const auto& [name, _] : anvil::engineQueries()) queries.push_back(name);
    for (const auto& name : anvil::quickQueries()) quick.push_back(name);
    reply.header = {{"version", ANVIL_ENGINE_VERSION}, {"manifold", "4.0.0"}, {"cores", cores()}, {"steps", names}, {"queries", queries}, {"quick", quick}, {"cancel", true}, {"keeps", true}};
  }
  else if (op == "keep") reply.header = opKeep(req);
  else if (op == "about") reply = opAbout(req);
  else if (op == "drop") reply.header = opDrop(req);
  else if (op == "limit") reply.header = opLimit(req);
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
  else if (op == "quit") reply.header = json::object();
  else throw std::runtime_error("unknown op: " + op);
  return reply;
}

void send(const Frame& reply, const json& id) {
  static std::mutex one;  // (both lanes answer)
  const std::lock_guard<std::mutex> hold(one);
  try {
    anvil::writeFrame(stdout, reply);
  } catch (const std::exception& e) {
    // The answer could not be written: a plain error with the same id, so Anvil is not left waiting.
    Frame err;
    err.header = {{"error", std::string("The engine could not send its answer: ") + e.what()}, {"id", id}};
    anvil::writeFrame(stdout, err);
  }
}

void work(Inbox& inbox, Lane lane) {
  anvil::stopping::lane = &Inbox::flag(lane);
  Frame req;
  while (inbox.take(lane, req)) {
    Frame reply;
    const json id = req.header.value("id", json());
    const std::string op = req.header.value("op", "");
    try {
      reply = answer(req, op);
    } catch (const anvil::Stopped&) {
      reply = stopped(inbox.newer(lane));
    } catch (const bodies::Gone& e) {
      // The body it names is not kept any more: whoever asks sends it again.
      reply = Frame{};
      reply.header = {{"error", "The engine does not have body " + std::to_string(e.number) + " any more."}, {"gone", e.number}};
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
    inbox.done(lane);
    reply.header["id"] = id;
    send(reply, id);
    if (op == "quit") break;
  }
}

}  // namespace

int main() {
  anvil::binaryStdio();
  std::fprintf(stderr, "anvil-engine %s ready (%u cores)\n", ANVIL_ENGINE_VERSION, cores());
  Inbox inbox;
  // (its own cores first, so a small question is quick while a build has all of them at work)
  std::thread quick([&] { tbb::task_arena(tbb::task_arena::automatic, 1, tbb::task_arena::priority::high).execute([&] { work(inbox, kQuick); }); });
  work(inbox, kWork);
  quick.join();
  return inbox.broken() ? 2 : 0;  // (2: Anvil starts the engine again)
}
