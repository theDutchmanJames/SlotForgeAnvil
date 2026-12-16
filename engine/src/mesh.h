// Anvil's mesh in the engine, and the bookkeeping every tool shares: which
// triangles meet along which edge, loose parts, openings. Ported from
// src/geometry/topology.ts and engine.ts with the same results: the same
// order of work, the same arithmetic (in doubles, stored as floats as Anvil
// stores them), so a ported tool gives the mesh the old code gave.
#pragma once
#include <cmath>
#include <cstdint>
#include <stdexcept>
#include <string>
#include <unordered_map>
#include <unordered_set>
#include <vector>

namespace anvil {

/** A triangle mesh as Anvil keeps it: three floats per corner, three corner numbers per triangle. */
struct Mesh {
  std::vector<float> pos;
  std::vector<uint32_t> idx;
  size_t vertexCount() const { return pos.size() / 3; }
  size_t faceCount() const { return idx.size() / 3; }
};

/** An error a step reports to the user, worded for them. */
struct StepError : std::runtime_error {
  using std::runtime_error::runtime_error;
};

inline int nextEdge(int e) { return e % 3 == 2 ? e - 2 : e + 1; }
inline int faceOf(int e) { return e / 3; }

/**
 * Math.hypot exactly as JavaScript (V8) works it out: scaled by the largest,
 * with compensated summing. The number of arguments matters, as in JavaScript.
 */
double jsHypot(const double* values, int count);
inline double jsHypot(double a, double b, double c) {
  const double v[3] = {a, b, c};
  return jsHypot(v, 3);
}
inline double jsHypot(double a, double b) {
  const double v[2] = {a, b};
  return jsHypot(v, 2);
}

/** pairEdges: twins[e] = the partner half-edge or -1; crowded = edges with more than two triangles. */
struct EdgePairs {
  std::vector<int32_t> twins;
  int crowded = 0;
};
EdgePairs pairEdges(const std::vector<uint32_t>& idx, size_t vertexCount, const std::vector<float>* pos);

/** Loose parts: part[f] = the part of triangle f; sizes[id] = triangles in part id. */
struct Parts {
  std::vector<int32_t> part;
  std::vector<int> sizes;
};
Parts partsOf(size_t faceCount, const std::vector<int32_t>& twins);

/** Openings as corner lists, running the way a patch should run. */
std::vector<std::vector<uint32_t>> boundaryLoops(const std::vector<uint32_t>& idx, const std::vector<int32_t>& twins);

/** splitTouching: each surface its own copy of corners it only touches another at. extra[i]: the corner new corner (old count + i) copies. */
struct Split {
  Mesh mesh;
  int split = 0;
  std::vector<uint32_t> extra;
};
Split splitTouching(const std::vector<float>& pos, const std::vector<uint32_t>& idx, const std::vector<int32_t>& twins);

/** compact: drops unused corners. flags (optional): carried along per corner. */
struct Compacted {
  Mesh mesh;
  std::vector<uint8_t> flags;
};
Compacted compact(const std::vector<float>& pos, const std::vector<uint32_t>& idx, const std::vector<uint8_t>* flags = nullptr);

double loopLength(const std::vector<double>& pos, const std::vector<uint32_t>& loop);

/** cleanFaces: drops triangles with a repeated corner and doubles (same-way doubles keep one; opposite doubles cancel). */
struct Cleaned {
  std::vector<uint32_t> idx;
  int collapsed = 0, doubled = 0;
};
Cleaned cleanFaces(const std::vector<uint32_t>& idx);

/** consistentFlips: a flip flag per triangle so each part's triangles agree with their neighbours. */
struct Flips {
  std::vector<uint8_t> flip;
  int changed = 0;
};
Flips consistentFlips(const std::vector<uint32_t>& idx, const std::vector<int32_t>& twins);
std::vector<uint32_t> applyFlips(const std::vector<uint32_t>& idx, const std::vector<uint8_t>& flip);

/** detachCrowded: where an edge still carries more than two triangles, keeps one opposite pair. */
std::vector<uint32_t> detachCrowded(const std::vector<uint32_t>& idx, size_t vertexCount, int& detached);

/** The extent of a set of points, per axis: bounds.ts. */
struct Bounds {
  double min[3], max[3], size[3];
};
Bounds boundsOf(const std::vector<float>& pos);

// ---------------------------------------------------------------- insertion order
// JavaScript's Map and Set go round their entries in the order they were put
// in; where the old code's result depends on that order, these keep it.

template <typename K>
struct OrderedSet {
  std::vector<K> items;
  std::unordered_set<K> has;
  bool add(const K& k) {
    if (!has.insert(k).second) return false;
    items.push_back(k);
    return true;
  }
  bool contains(const K& k) const { return has.count(k) != 0; }
  size_t size() const { return items.size(); }
};

template <typename K, typename V>
struct OrderedMap {
  std::vector<std::pair<K, V>> items;
  std::unordered_map<K, size_t> at;
  V* find(const K& k) {
    auto it = at.find(k);
    return it == at.end() ? nullptr : &items[it->second].second;
  }
  V& operator[](const K& k) {
    auto it = at.find(k);
    if (it != at.end()) return items[it->second].second;
    at.emplace(k, items.size());
    items.emplace_back(k, V{});
    return items.back().second;
  }
};

}  // namespace anvil
