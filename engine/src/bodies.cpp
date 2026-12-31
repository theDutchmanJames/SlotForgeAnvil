#include "bodies.h"

#include <algorithm>
#include <cstring>

namespace anvil {

uint64_t memoryOfComputer();  // memory.cpp

namespace bodies {

class Store {
 public:
  Store() {
    const uint64_t gb = uint64_t(1) << 30;
    limit_ = size_t(std::clamp(memoryOfComputer() / 8, gb, 4 * gb));
  }

  Kept keep(Mesh&& mesh) {
    const uint64_t mark = markOf(mesh);
    Kept body;
    {
      const std::lock_guard<std::mutex> hold(gate_);
      if ((body = same(mesh, mark))) return body;
      body = std::make_shared<const Body>(next_++, mark, std::move(mesh));
      all_.push_front(body);
    }
    trim();
    return body;
  }
  Kept numbered(uint32_t number) {
    const std::lock_guard<std::mutex> hold(gate_);
    return first([&](const Body& b) { return b.number == number; });
  }
  Kept at(const Mesh& mesh) {
    const std::lock_guard<std::mutex> hold(gate_);
    return first([&](const Body& b) { return &b.mesh == &mesh; });
  }
  bool drop(uint32_t number) {
    const std::lock_guard<std::mutex> hold(gate_);
    const size_t before = all_.size();
    all_.remove_if([&](const Kept& b) { return b->number == number; });
    return all_.size() < before;
  }
  void dropAll() {
    const std::lock_guard<std::mutex> hold(gate_);
    all_.clear();
  }
  void limit(size_t bytes) {
    {
      const std::lock_guard<std::mutex> hold(gate_);
      limit_ = bytes;
    }
    trim();
  }
  Use use() {
    const std::lock_guard<std::mutex> hold(gate_);
    return {all_.size(), sum(), limit_};
  }
  void trim() {
    const std::lock_guard<std::mutex> hold(gate_);
    size_t now = sum();
    // (what was worked out is quickly made again; a body has to be sent)
    size_t left = all_.size();
    for (auto it = all_.rbegin(); it != all_.rend() && now > limit_ && left > 2; ++it, --left) {
      const size_t had = (*it)->bytes();
      (*it)->shed();
      now -= had - (*it)->bytes();
    }
    while (now > limit_ && all_.size() > kLeast) now -= all_.back()->bytes(), all_.pop_back();
  }

 private:
  static constexpr size_t kLeast = 4;  // a step or question may name a few at once
  static uint64_t markOf(const Mesh& m) {
    uint64_t h = 1469598103934665603ull ^ m.pos.size();
    const auto eat = [&](const void* from, size_t n) {
      const auto* b = static_cast<const unsigned char*>(from);
      for (; n; b += std::min<size_t>(8, n), n -= std::min<size_t>(8, n)) {
        uint64_t v = 0;
        std::memcpy(&v, b, std::min<size_t>(8, n));
        h = (h ^ v) * 1099511628211ull, h ^= h >> 29;
      }
    };
    eat(m.pos.data(), m.pos.size() * sizeof(float)), eat(m.idx.data(), m.idx.size() * sizeof(uint32_t));
    return h;
  }
  size_t sum() const {
    size_t n = 0;
    for (const Kept& b : all_) n += b->bytes();
    return n;
  }
  template <class Is>
  Kept first(const Is& is) {
    for (auto it = all_.begin(); it != all_.end(); ++it)
      if (is(**it)) {
        all_.splice(all_.begin(), all_, it);
        return all_.front();
      }
    return nullptr;
  }
  Kept same(const Mesh& m, uint64_t mark) {
    // (bit for bit: a corner that is not a number is not even equal to itself)
    return first([&](const Body& b) {
      return b.mark == mark && b.mesh.pos.size() == m.pos.size() && b.mesh.idx == m.idx && !std::memcmp(b.mesh.pos.data(), m.pos.data(), m.pos.size() * sizeof(float));
    });
  }
  std::mutex gate_;
  std::list<Kept> all_;  // the one used last first
  uint32_t next_ = 1;
  size_t limit_;
};

namespace {
Store& store() {
  static Store s;
  return s;
}

// The twins, parts and volume as Anvil's panels count them. A half-edge is paired with the first other one on its edge,
// whichever way that runs; from the third on, all on that edge are faulty.
std::shared_ptr<About> look(const Mesh& m) {
  auto a = std::make_shared<About>();
  const size_t F = m.faceCount(), V = m.vertexCount();
  a->triangles = F, a->vertices = V, a->box = boundsOf(m.pos);
  std::vector<int32_t>& twins = a->twins;
  twins.assign(F * 3, -1);
  {
    std::vector<int32_t> head(V, -1), next(F * 3, -1);  // per corner: the first half-edge of each of its edges
    for (size_t e = 0; e < F * 3; ++e) {
      const uint32_t p = m.idx[e], q = m.idx[size_t(nextEdge(int(e)))], lo = std::min(p, q), hi = std::max(p, q);
      int32_t was = head[lo];
      while (was >= 0 && std::max(m.idx[size_t(was)], m.idx[size_t(nextEdge(was))]) != hi) was = next[size_t(was)];
      if (was < 0) next[e] = head[lo], head[lo] = int32_t(e);
      else if (int32_t& t = twins[size_t(was)]; t == -1) t = int32_t(e), twins[e] = was;
      else {
        if (t >= 0) twins[size_t(t)] = -2;
        twins[e] = t = -2;
      }
    }
  }
  std::vector<uint32_t> up(F);
  for (size_t f = 0; f < F; ++f) up[f] = uint32_t(f);
  const auto root = [&](uint32_t f) {
    while (up[f] != f) f = up[f] = up[up[f]];
    return f;
  };
  a->parts = F;
  for (size_t e = 0; e < F * 3; ++e) {
    if (twins[e] == -1) ++a->openEdges;
    else if (twins[e] == -2) ++a->faultyEdges;
    else if (size_t(twins[e]) > e)
      if (const uint32_t p = root(uint32_t(e / 3)), q = root(uint32_t(twins[e] / 3)); p != q) up[p] = q, --a->parts;
  }
  if (!a->closed()) return a;
  double sum[3] = {0, 0, 0}, six = 0, whole = 0;
  for (size_t f = 0; f < F; ++f) {
    const float *p = &m.pos[size_t(m.idx[f * 3]) * 3], *q = &m.pos[size_t(m.idx[f * 3 + 1]) * 3], *r = &m.pos[size_t(m.idx[f * 3 + 2]) * 3];
    const double p0 = p[0], p1 = p[1], p2 = p[2], q0 = q[0], q1 = q[1], q2 = q[2], r0 = r[0], r1 = r[1], r2 = r[2];
    const double v = p0 * (q1 * r2 - q2 * r1) - p1 * (q0 * r2 - q2 * r0) + p2 * (q0 * r1 - q1 * r0);
    six += v, whole += v / 6;
    for (int k = 0; k < 3; ++k) sum[k] += v / 6 * (double(p[k]) + q[k] + r[k]) / 4;
  }
  a->volume = six / 6;
  if (whole != 0)
    for (int k = 0; k < 3; ++k) a->centre[k] = sum[k] / whole;
  return a;
}
}  // namespace

std::shared_ptr<Body::Slot> Body::slot(const std::string& name) const {
  const std::lock_guard<std::mutex> hold(gate_);
  std::shared_ptr<Slot>& s = slots_[name];
  if (!s) s = std::make_shared<Slot>();
  return s;
}
void Body::forget(const std::string& name) const {
  const std::lock_guard<std::mutex> hold(gate_);
  slots_.erase(name);
}
void Body::shed() const {
  const std::lock_guard<std::mutex> hold(gate_);
  slots_.clear();
}
size_t Body::bytes() const {
  size_t n = sizeof(Body) + mesh.pos.size() * sizeof(float) + mesh.idx.size() * sizeof(uint32_t);
  const std::lock_guard<std::mutex> hold(gate_);
  for (const auto& [_, s] : slots_) {
    const std::lock_guard<std::mutex> sized(s->gate);
    if (s->bytes) n += s->bytes();
  }
  return n;
}
void Body::trim() { store().trim(); }

std::shared_ptr<const About> Body::about() const {
  return with<About>("figures", [&] { return look(mesh); }, [](const About& a) { return sizeof a + a.twins.size() * sizeof(int32_t); });
}
// (a tree takes about this much per triangle)
std::shared_ptr<const RayCaster> Body::rays() const {
  return with<RayCaster>("rays", [&] { return std::make_shared<RayCaster>(mesh.pos, mesh.idx); }, [n = mesh.faceCount()](const RayCaster&) { return n * 30; });
}
std::shared_ptr<const MeshBVH> Body::nearest() const {
  return with<MeshBVH>("nearest", [&] { return std::make_shared<MeshBVH>(mesh.pos, mesh.idx); }, [n = mesh.faceCount()](const MeshBVH&) { return n * 30; });
}

Kept keep(Mesh&& mesh) { return store().keep(std::move(mesh)); }
Kept numbered(uint32_t number) {
  if (Kept b = store().numbered(number)) return b;
  throw Gone{number};
}
Kept of(const Mesh& mesh) {
  if (Kept b = store().at(mesh)) return b;
  return keep(Mesh(mesh));
}
Kept named(const nlohmann::json& params, const char* name) {
  if (!params.is_object()) return nullptr;
  const auto it = params.find(name);
  if (it == params.end() || !it->is_object() || !it->contains("body")) return nullptr;
  return numbered((*it)["body"].get<uint32_t>());
}
bool drop(uint32_t number) { return store().drop(number); }
void dropAll() { store().dropAll(); }
void limit(size_t bytes) { store().limit(bytes); }
Use use() { return store().use(); }

}  // namespace bodies
}  // namespace anvil
