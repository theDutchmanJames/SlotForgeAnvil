// Masking tape for tools that cut solids: see tapesolid.h.
#include "tapesolid.h"

#include <algorithm>
#include <array>
#include <cmath>
#include <cstdint>
#include <iterator>
#include <limits>
#include <utility>

#include "workbody.h"

namespace anvil {

using manifold::Box;
using manifold::Manifold;
using manifold::MeshGL64;
using manifold::OpType;
using manifold::vec3;

namespace {

constexpr double kReach = 0.02;  // mm: about how far a covering ball may reach over the true one
constexpr double kMuch = 4500;   // mm: the radii of all spots near a cut together; above that rougher balls, or it takes too long

// A ball of flat sides, and how far its nearest side is from its middle.
struct Round {
  Manifold ball;
  double inner = 1;
};
Round roundOf(int sides) {
  Round r{Manifold::Sphere(1, manifold::CircularQuality{sides}), 1};
  const MeshGL64 g = r.ball.GetMeshGL64();
  const auto at = [&](uint64_t v) { return vec3(g.vertProperties[v * g.numProp], g.vertProperties[v * g.numProp + 1], g.vertProperties[v * g.numProp + 2]); };
  for (size_t t = 0; t < g.NumTri(); ++t) {
    const vec3 a = at(g.triVerts[t * 3]), b = at(g.triVerts[t * 3 + 1]), c = at(g.triVerts[t * 3 + 2]);
    const vec3 p = b - a, q = c - a, n(p.y * q.z - p.z * q.y, p.z * q.x - p.x * q.z, p.x * q.y - p.y * q.x);
    const double l = std::sqrt(n.x * n.x + n.y * n.y + n.z * n.z);
    if (l > 0) r.inner = std::min(r.inner, (a.x * n.x + a.y * n.y + a.z * n.z) / l);
  }
  return r;
}

double toBox(const Box& b, const std::array<double, 3>& p) {
  double d = 0;
  for (int k = 0; k < 3; ++k) {
    const double o = std::max({b.min[k] - p[size_t(k)], 0.0, p[size_t(k)] - b.max[k]});
    d += o * o;
  }
  return std::sqrt(d);
}

// The spots that count: with a size, each once, none that lies wholly in a larger one.
Tape spotsNear(const Tape& tape, const std::vector<Box>& near) {
  Tape t;
  for (const TapeSpot& s : tape) {
    if (!(s.r > 0) || !std::isfinite(s.r) || !std::isfinite(s.at[0]) || !std::isfinite(s.at[1]) || !std::isfinite(s.at[2])) continue;
    if (near.empty() || std::any_of(near.begin(), near.end(), [&](const Box& b) { return toBox(b, s.at) <= s.r * 1.01 + 0.05; })) t.push_back(s);
  }
  std::stable_sort(t.begin(), t.end(), [](const TapeSpot& a, const TapeSpot& b) { return a.r > b.r; });
  Tape out;
  for (const TapeSpot& s : t)
    if (std::none_of(out.begin(), out.end(), [&](const TapeSpot& o) { return std::hypot(o.at[0] - s.at[0], o.at[1] - s.at[1], o.at[2] - s.at[2]) + s.r <= o.r + 1e-9; })) out.push_back(s);
  return out;
}

using Key = std::array<float, 9>;
// Every triangle by its corners, the lowest first, so two meshes can be told apart.
std::vector<Key> keysOf(const Mesh& m) {
  std::vector<Key> k(m.faceCount());
  for (size_t f = 0; f < k.size(); ++f) {
    std::array<std::array<float, 3>, 3> c;
    for (size_t i = 0; i < 3; ++i)
      for (size_t j = 0; j < 3; ++j) c[i][j] = m.pos[size_t(m.idx[f * 3 + i]) * 3 + j] + 0.0f;
    std::rotate(c.begin(), std::min_element(c.begin(), c.end()), c.end());
    for (size_t i = 0; i < 9; ++i) k[f][i] = c[i / 3][i % 3];
  }
  std::sort(k.begin(), k.end());
  return k;
}
double toTriangle(const std::array<double, 3>& at, const Key& k) {
  const vec3 p(at[0], at[1], at[2]), a(k[0], k[1], k[2]), b(k[3], k[4], k[5]), c(k[6], k[7], k[8]);
  const auto dot = [](const vec3& x, const vec3& y) { return x.x * y.x + x.y * y.y + x.z * y.z; };
  const auto cross = [](const vec3& x, const vec3& y) { return vec3(x.y * y.z - x.z * y.y, x.z * y.x - x.x * y.z, x.x * y.y - x.y * y.x); };
  const vec3 n = cross(b - a, c - a);
  const double l = std::sqrt(dot(n, n));
  if (l > 0 && dot(cross(b - a, p - a), n) >= 0 && dot(cross(c - b, p - b), n) >= 0 && dot(cross(a - c, p - c), n) >= 0) return std::fabs(dot(p - a, n)) / l;
  double best = std::numeric_limits<double>::infinity();
  for (const auto& e : {std::array<vec3, 2>{a, b}, std::array<vec3, 2>{b, c}, std::array<vec3, 2>{c, a}}) {
    const vec3 d = e[1] - e[0];
    const double q = dot(d, d), s = q > 0 ? std::clamp(dot(p - e[0], d) / q, 0.0, 1.0) : 0;
    const vec3 o = p - e[0] - d * s;
    best = std::min(best, std::sqrt(dot(o, o)));
  }
  return best;
}

}  // namespace

Manifold tapeSolid(const Tape& tape, const std::vector<Box>& near) {
  const Tape spots = spotsNear(tape, near);
  if (spots.empty()) return Manifold();
  std::vector<std::pair<int, Round>> made;  // each kind of ball once
  std::vector<Manifold> balls;
  double sum = 0;
  for (const TapeSpot& s : spots) sum += s.r;
  const double reach = kReach * std::max(1.0, sum / kMuch);
  for (const TapeSpot& s : spots) {
    // (the nearest side of n sides lies about 6 / n^2 of the radius inside the ball, and a ball has about n^2 / 2 of them)
    const int sides = std::clamp(int(std::ceil(std::sqrt(7 * s.r / reach) / 8)) * 8, 24, 128);
    auto it = std::find_if(made.begin(), made.end(), [&](const auto& m) { return m.first == sides; });
    if (it == made.end()) made.emplace_back(sides, roundOf(sides)), it = made.end() - 1;
    const double r = s.r / it->second.inner + 1e-5;
    balls.push_back(it->second.ball.Scale(vec3(r, r, r)).Translate(vec3(s.at[0], s.at[1], s.at[2])));
  }
  return balls.size() == 1 ? balls[0] : Manifold::BatchBoolean(balls, OpType::Add);
}

PutBack putBackUnderTape(const Mesh& before, const Mesh& after, const Tape& tape) {
  PutBack out;
  out.mesh = after;
  if (tape.empty()) return out;
  // Only spots where the tool changed something.
  const std::vector<Key> a = keysOf(before), b = keysOf(after);
  std::vector<Key> changed;
  std::set_symmetric_difference(a.begin(), a.end(), b.begin(), b.end(), std::back_inserter(changed));
  Tape spots;
  for (const TapeSpot& s : spotsNear(tape, {}))
    if (std::any_of(changed.begin(), changed.end(), [&](const Key& k) { return toTriangle(s.at, k) <= s.r; })) spots.push_back(s);
  if (spots.empty()) return out;
  const work::Body now = work::bodyOf(after), was = work::bodyOf(before);
  if (!now.ok() || !was.ok()) {
    out.why = "What was under the tape could not be put back. " + (now.ok() ? was.why : now.why);
    return out;
  }
  const Manifold taped = tapeSolid(spots);
  const Manifold all = (now.solid - taped) + (was.solid ^ taped);
  if (all.Status() != Manifold::Error::NoError || all.IsEmpty()) {
    out.why = "What was under the tape could not be put back.";
    return out;
  }
  out.mesh = work::finish({&now, &was}, all).mesh;
  out.spots = int(spots.size());
  return out;
}

TapeHold::TapeHold(const Tape& tape, double ease) : ease_(std::max(0.0, ease)), spots_(tape) {
  std::sort(spots_.begin(), spots_.end(), [](const TapeSpot& a, const TapeSpot& b) { return a.at[0] - a.r < b.at[0] - b.r; });
  for (const TapeSpot& s : spots_) widest_ = std::max(widest_, 2 * s.r);
}

double TapeHold::at(double x, double y, double z) const {
  double least = std::numeric_limits<double>::infinity();
  const auto by = [](const TapeSpot& s, double v) { return s.at[0] - s.r < v; };
  for (auto s = std::lower_bound(spots_.begin(), spots_.end(), x - ease_ - widest_, by); s != spots_.end() && s->at[0] - s->r <= x + ease_; ++s)
    least = std::min(least, std::hypot(x - s->at[0], y - s->at[1], z - s->at[2]) - s->r);
  if (least <= 0) return 0;
  if (least >= ease_) return 1;
  const double t = least / ease_;
  return t * t * (3 - 2 * t);
}

double tapeHold(const Tape& tape, const vec3& p, double ease) { return TapeHold(tape, ease).at(p.x, p.y, p.z); }

void holdTaped(const Mesh& before, Mesh& after, const Tape& tape, double ease) {
  if (tape.empty() || before.pos.size() != after.pos.size()) return;
  const TapeHold hold(tape, ease);
  for (size_t v = 0; v < before.vertexCount(); ++v) {
    const float* p = &before.pos[v * 3];
    const double h = hold.at(p[0], p[1], p[2]);
    if (h >= 1) continue;
    for (size_t k = 0; k < 3; ++k) after.pos[v * 3 + k] = h <= 0 ? p[k] : float(p[k] + (double(after.pos[v * 3 + k]) - p[k]) * h);
  }
}

}  // namespace anvil
