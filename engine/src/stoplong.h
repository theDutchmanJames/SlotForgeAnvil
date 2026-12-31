// Stop in the long work of the two libraries (see stopjob.h): their loops are not ours, but both
// can be asked to leave off.
//   finished(solid)     a solid worked out now, with all the joins and cuts it waits for;
//   solidFrom(gl)       a solid made of a mesh;
//   simplified(m, tol)  a solid with fewer triangles: that part of the library cannot be asked to leave off, so it
//                       is left behind to end by itself (apart), and nobody waits for it;
//   StopVdb stop;       given to OpenVDB's meshTo...; stopPoint() after it, as what comes back is then half done;
//   eachLeaf(leaves, f) OpenVDB's LeafManager::foreach, as a parallelFor.
#pragma once
#include <atomic>
#include <chrono>
#include <condition_variable>
#include <cstdlib>
#include <exception>
#include <memory>
#include <mutex>
#include <optional>
#include <thread>
#include <utility>

#include <manifold/manifold.h>

#include "stopjob.h"

namespace anvil {

struct StopVdb {
  void start(const char* = nullptr) {}
  void end() {}
  bool wasInterrupted(int = -1) { return flag && *flag; }  // (asked from the library's own threads)
  const std::atomic<bool>* const flag = stopping::flagHere();
};

/** Looks for Stop beside the work, and passes it on to the library. */
class StopWatch {
 public:
  StopWatch(manifold::ExecutionContext& work, const std::atomic<bool>& flag) : work_(work), looks_([this, &flag] {
    std::unique_lock<std::mutex> hold(lock_);
    while (!over_) {
      if (flag) return work_.Cancel();
      done_.wait_for(hold, std::chrono::milliseconds(100));
    }
  }) {}
  ~StopWatch() {
    {
      std::lock_guard<std::mutex> hold(lock_);
      over_ = true;
    }
    done_.notify_one();
    looks_.join();
  }

 private:
  manifold::ExecutionContext& work_;
  std::mutex lock_;
  std::condition_variable done_;
  bool over_ = false;
  std::thread looks_;  // last: it uses the others from its first moment
};

template <class Leaves, class F>
void eachLeaf(const Leaves& leaves, const F& f) {
  parallelFor(size_t(0), size_t(leaves.leafCount()), [&](size_t l) { f(leaves.leaf(l)); });
}

template <class Gl>
manifold::Manifold solidFrom(const Gl& gl) {
  stopPoint();
  const auto* flag = stopping::flagHere();
  if (!flag) return manifold::Manifold(gl);
  manifold::ExecutionContext work;
  manifold::Manifold made;
  {
    const StopWatch watch(work, *flag);
    made = work.FromMeshGL(gl);
  }
  stopPoint();
  return made;
}

inline manifold::Manifold finished(const manifold::Manifold& solid) {
  stopPoint();
  const auto* flag = stopping::flagHere();
  if (!flag) return solid;
  manifold::ExecutionContext work;
  const manifold::Manifold done = solid.WithContext(work);
  {
    const StopWatch watch(work, *flag);
    done.Status();
  }
  stopPoint();
  return done;
}

/**
 * Work that cannot be stopped, on a thread of its own: once Stop is pressed it is not waited for. It ends by
 * itself, so it must own all it looks at (no references). The engine can go on, and can be ended, beside it.
 */
template <class Work>
auto apart(Work work) -> decltype(work()) {
  if (!stopping::flagHere()) return work();
  stopPoint();
  static std::atomic<int> going{0};
  struct Room {
    std::mutex lock;
    std::condition_variable done;
    std::optional<decltype(work())> made;
    std::exception_ptr wrong;
  };
  const auto room = std::make_shared<Room>();
  ++going;
  std::thread by([room, work = std::move(work)] {
    std::optional<decltype(work())> made;
    std::exception_ptr wrong;
    try {
      made = work();
    } catch (...) {
      wrong = std::current_exception();
    }
    {
      std::lock_guard<std::mutex> hold(room->lock);
      room->made = std::move(made), room->wrong = wrong;
    }
    room->done.notify_one();
    --going;
  });
  std::unique_lock<std::mutex> hold(room->lock);
  while (!room->done.wait_for(hold, std::chrono::milliseconds(50), [&] { return room->made || room->wrong; }))
    if (stopAsked()) {
      // (an engine that is ended meanwhile does not tidy up under its feet)
      static const bool once = std::atexit([] {
        if (going) std::_Exit(0);
      }) == 0;
      (void)once;
      by.detach();
      throw Stopped{};
    }
  hold.unlock();
  by.join();
  if (room->wrong) std::rethrow_exception(room->wrong);
  return std::move(*room->made);
}

inline manifold::Manifold simplified(const manifold::Manifold& solid, double tolerance) {
  const manifold::Manifold whole = finished(solid);
  return apart([whole, tolerance] { return whole.Simplify(tolerance); });
}

}  // namespace anvil
