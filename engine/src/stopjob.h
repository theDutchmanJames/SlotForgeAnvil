// Stop: the user ends one job; the engine and the bodies it keeps stay. main.cpp hears the cancel
// while the job runs and raises a flag. For a tool that can be stopped:
//   const Stoppable yes;           at the start of its step or query,
//   parallelFor(0, n, [&](int i) {...});   for its long loops, instead of tbb::parallel_for,
//   stopPoint();                   between its long parts, and in a long loop of its own.
// Without the first line the others do nothing, so what tools share can always have them.
//
// Every loop over TBB that calls a stoppable one has to be a parallelFor too. When something is thrown
// out of a plain tbb loop, TBB also breaks off the loops inside its other rounds, and those just
// return, with half their work done and nobody told. parallelFor lets nothing out until it is over.
// What a tool keeps for later it puts away after the loop or stopPoint, so only when it is whole.
#pragma once
#include <atomic>

#include <tbb/parallel_for.h>

namespace anvil {

/** Thrown by stopPoint, caught in main.cpp. Not a std::exception: code that tries another way when something fails lets it through. */
struct Stopped {};

/** The user pressed Stop for the job that runs now (main.cpp). */
inline std::atomic<bool> stopFlag{false};
/** The tool that runs now can be stopped. */
inline std::atomic<bool> stopAllowed{false};

struct Stoppable {
  Stoppable() { stopAllowed = true; }
  ~Stoppable() { stopAllowed = false; }
  Stoppable(const Stoppable&) = delete;
  Stoppable& operator=(const Stoppable&) = delete;
};

inline bool stopAsked() { return stopFlag.load(std::memory_order_relaxed) && stopAllowed.load(std::memory_order_relaxed); }
inline void stopPoint() {
  if (stopAsked()) throw Stopped{};
}

/** One round of a loop: skipped once Stop was pressed. */
template <class Body, class... At>
void stopRound(const Body& body, const At&... at) {
  if (stopAsked()) return;
  try {
    body(at...);
  } catch (const Stopped&) {
    // (said again after the loop)
  }
}

/** tbb::parallel_for that can be stopped: from, to, the body, and a partitioner when one is wanted. */
template <class Index, class Body, class... Partitioner>
void parallelFor(Index from, Index to, const Body& body, const Partitioner&... how) {
  tbb::parallel_for(from, to, [&](Index i) { stopRound(body, i); }, how...);
  stopPoint();
}
/** The same over a range (tbb::blocked_range). */
template <class Range, class Body>
void parallelFor(const Range& range, const Body& body) {
  tbb::parallel_for(range, [&](const Range& r) { stopRound(body, r); });
  stopPoint();
}

}  // namespace anvil
