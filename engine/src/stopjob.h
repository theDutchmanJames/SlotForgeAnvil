// Stop: the user ends one job; the engine and the bodies it keeps stay. main.cpp hears the cancel
// while the job runs and raises a flag. Every step and question can be stopped: main.cpp says so in one
// place, with a Stoppable. The tool ends at the next of these it comes to:
//   parallelFor(0, n, [&](int i) {...});   for its long loops, instead of tbb::parallel_for,
//   stopPoint();                           between its long parts, and in a long loop of its own.
//
// Both are safe wherever they stand, so what tools share can always have them. When something is thrown
// out of a plain tbb loop (or a parallel_invoke, or a loop inside a library), TBB also breaks off the loops
// inside its other rounds, and those just return, with half their work done and nobody told. So inside such
// a loop a stopPoint does nothing, and the job ends at the first one behind it: to end sooner there, make
// that loop a parallelFor too. parallelFor lets nothing out until it is over.
// What a tool keeps for later it puts away after the loop or stopPoint, so only when it is whole.
#pragma once
#include <atomic>

#include <tbb/blocked_range.h>
#include <tbb/parallel_for.h>
#include <tbb/task.h>

namespace anvil {

/** Thrown by stopPoint, caught in main.cpp. Not a std::exception: code that tries another way when something fails lets it through. */
struct Stopped {};

/** The user pressed Stop for the job that runs now (main.cpp). */
inline std::atomic<bool> stopFlag{false};

namespace stopping {
using Flag = const std::atomic<bool>;
/** The flag for what this thread works on. */
inline thread_local Flag* lane = &stopFlag;
/** Where this thread may end the job: in this loop (none: outside all loops), when this flag is up. */
struct Place {
  Flag* flag = nullptr;
  const void* loop = nullptr;
};
inline thread_local Place place;
inline const void* loopNow() { return tbb::task::current_context(); }
/** The flag to look at here; null: here the job cannot be ended. */
inline Flag* flagHere() { return place.flag && place.loop == loopNow() ? place.flag : nullptr; }
/** For as long as this stands, the job can be ended right here. */
class Enter {
 public:
  explicit Enter(Flag* flag) : before_(place) { place = {flag, loopNow()}; }
  ~Enter() { place = before_; }
  Enter(const Enter&) = delete;
  Enter& operator=(const Enter&) = delete;

 private:
  Place before_;
};
}  // namespace stopping

/** The tool that starts here can be stopped. (One that another calls from inside a plain loop cannot.) */
struct Stoppable {
  Stoppable() : in_(stopping::loopNow() ? stopping::flagHere() : stopping::lane) {}

 private:
  stopping::Enter in_;
};

inline bool stopAsked() { return stopping::place.flag && stopping::place.flag->load(std::memory_order_relaxed) && stopping::flagHere(); }
inline void stopPoint() {
  if (stopAsked()) throw Stopped{};
}

/** Some rounds of a loop, one after the other: skipped once Stop was pressed. */
template <class Rounds>
void stopRounds(stopping::Flag* flag, const Rounds& rounds) {
  if (flag->load(std::memory_order_relaxed)) return;
  const stopping::Enter in(flag);
  try {
    rounds();
  } catch (const Stopped&) {
    // (said again after the loop)
  }
}

/** For a loop inside a library (OpenVDB's foreach): its rounds are skipped once Stop was pressed. A stopPoint has to come right behind that loop. */
template <class Body>
auto roundsOf(const Body& body) {
  return [&body, flag = stopping::flagHere()](auto&&... at) {
    if (!flag || !flag->load(std::memory_order_relaxed)) body(at...);
  };
}

/** tbb::parallel_for that can be stopped: from, to, the body, and a partitioner when one is wanted. */
template <class Index, class Body, class... Partitioner>
void parallelFor(Index from, Index to, const Body& body, const Partitioner&... how) {
  stopping::Flag* const flag = stopping::flagHere();
  if (!flag) return tbb::parallel_for(from, to, body, how...);
  if (!(from < to)) return stopPoint();
  // (divided as tbb::parallel_for(from, to, ...) divides it)
  tbb::parallel_for(tbb::blocked_range<Index>(from, to), [&](const tbb::blocked_range<Index>& r) {
    stopRounds(flag, [&] {
      for (Index i = r.begin(); i < r.end() && !flag->load(std::memory_order_relaxed); ++i) body(i);
    });
  }, how...);
  stopPoint();
}
/** The same over a range (tbb::blocked_range). */
template <class Range, class Body>
void parallelFor(const Range& range, const Body& body) {
  stopping::Flag* const flag = stopping::flagHere();
  if (!flag) return tbb::parallel_for(range, body);
  tbb::parallel_for(range, [&](const Range& r) { stopRounds(flag, [&] { body(r); }); });
  stopPoint();
}

}  // namespace anvil
