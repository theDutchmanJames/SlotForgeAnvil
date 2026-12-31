// The bodies the engine keeps, each under a number: a mesh is sent once, and every step and question
// after that names it (engine/PROTOCOL.md). What was worked out about a body (its rays, its nearest
// points, a solid made of it) is kept with it, so tools that look at the same body share it.
//
// The same mesh sent twice is one body. When all of it together takes more than the limit, what was
// worked out goes first, from the body used longest ago, and after that whole bodies: whoever names one
// that is gone is told so and sends it again.
#pragma once
#include <cstdint>
#include <functional>
#include <list>
#include <map>
#include <memory>
#include <mutex>
#include <string>
#include <vector>

#include <nlohmann/json.hpp>

#include "bvh.h"
#include "mesh.h"
#include "rays.h"

namespace anvil::bodies {

/** The figures of a body. */
struct About {
  size_t triangles = 0, vertices = 0;
  Bounds box{};
  size_t openEdges = 0, faultyEdges = 0;  // half-edges with no partner; those of an edge with more than two triangles
  size_t parts = 0;
  double volume = 0;                      // mm3, and its middle: the centre of weight. Only a closed body has them
  double centre[3] = {0, 0, 0};
  std::vector<int32_t> twins;             // per half-edge its partner; -1: none, -2: more than one
  bool closed() const { return !openEdges && !faultyEdges; }
};

class Body {
 public:
  Body(uint32_t no, uint64_t mark, Mesh&& m) : number(no), mark(mark), mesh(std::move(m)) {}
  Body(const Body&) = delete;
  Body& operator=(const Body&) = delete;

  const uint32_t number;
  const uint64_t mark;  // of what is in it
  const Mesh mesh;      // stays where it is, so what is worked out may point into it

  /** Its figures, what a ray meets first, and the nearest point on it. Hold on to what comes back while you use it. */
  std::shared_ptr<const About> about() const;
  std::shared_ptr<const RayCaster> rays() const;
  std::shared_ptr<const MeshBVH> nearest() const;

  /**
   * Something else a tool worked out about this body, under a name of its own: made the first time, kept after
   * that. bytes: about how much it takes (asked again now and then, as it may grow). Not from inside a parallel loop.
   */
  template <class T, class Make>
  std::shared_ptr<T> with(const std::string& name, const Make& make, std::function<size_t(const T&)> bytes) const {
    const std::shared_ptr<Slot> s = slot(name);
    std::shared_ptr<T> what;
    {
      const std::lock_guard<std::mutex> hold(s->making);
      if (!s->what) {
        s->what = what = make();
        const T* p = what.get();
        const std::lock_guard<std::mutex> sized(s->gate);
        s->bytes = [p, bytes = std::move(bytes)] { return bytes(*p); };
      } else return std::static_pointer_cast<T>(s->what);
    }
    trim();
    return what;
  }
  /** That is over: it goes. */
  void forget(const std::string& name) const;
  /** The mesh, and all that is kept with it. */
  size_t bytes() const;

 private:
  friend class Store;
  struct Slot {
    std::mutex making, gate;
    std::shared_ptr<void> what;
    std::function<size_t()> bytes;  // empty while it is made
  };
  std::shared_ptr<Slot> slot(const std::string& name) const;
  static void trim();
  /** Lets go of all that was worked out. */
  void shed() const;
  mutable std::mutex gate_;
  mutable std::map<std::string, std::shared_ptr<Slot>> slots_;
};
using Kept = std::shared_ptr<const Body>;

/** Thrown for a body that is not kept (any more); main.cpp tells the asker, who sends it again. Not a std::exception, as Stopped. */
struct Gone {
  uint32_t number;
};

/** Keeps a body. One that is there already keeps its number. */
Kept keep(Mesh&& mesh);
/** The body with this number, or Gone. */
Kept numbered(uint32_t number);
/** The body this mesh is of: by where it lies when it is a kept body's own, else by what is in it. A mesh that is not kept yet is, as a copy. */
Kept of(const Mesh& mesh);
/** Another body a step or question names in its settings, params[name] = {"body": number}. Null: it names none. */
Kept named(const nlohmann::json& params, const char* name);
/** The body is not needed any more. */
bool drop(uint32_t number);
void dropAll();

/** How much all of them may take, in bytes; the last four bodies stay whatever they take. At first an eighth of the computer's memory, 1 to 4 GB. */
void limit(size_t bytes);
struct Use {
  size_t count, bytes, limit;
};
Use use();

}  // namespace anvil::bodies
