// Chassis and Tyres, Anvil 2.0: each tyre measured against the real body.
//
// Anvil 1 guessed the fit from each arch's width and the height of its top,
// so a tyre could touch the arch's lip or its liner and still be called fine,
// or be flagged when it cleared. Here each of the four tyres is a cylinder
// (across the car, standing on the track) and its gap to the body is measured:
// the body's triangles near it are sampled finely enough that a tyre cannot
// pass through the middle of a large one. Parts of the model lying wholly
// inside a tyre's room (the model's own wheels) are left out.
//
// Modes: "check" (the four gaps and where each is); "largest" (per pair, the
// largest diameter that keeps the gap, the width as set); and "lowest" (the lowest ride height at which all four keep it).
#include <algorithm>
#include <array>
#include <cmath>
#include <unordered_map>
#include <vector>

#include "queries.h"

namespace anvil {
namespace {

struct Tyre {
  double x, zc, r, y, w;  // axle along the car, axle height, radius, middle across, width
};

struct Pair {
  double diameter, width, inOut;
};

// The signed distance from a point to a tyre (negative inside it).
double tyreDist(const Tyre& t, double px, double py, double pz) {
  const double dr = std::hypot(px - t.x, pz - t.zc) - t.r;
  const double da = std::abs(py - t.y) - t.w / 2;
  if (dr <= 0 && da <= 0) return std::max(dr, da);
  return std::hypot(std::max(dr, 0.0), std::max(da, 0.0));
}

struct Body {
  std::vector<float> pts;  // sample points on the body near the wheels
  double zmin = 0, zmax = 0;
};

Pair pairOf(const nlohmann::json& j) { return {j.value("diameter", 0.0), j.value("width", 0.0), j.value("inOut", 0.0)}; }

struct Setup {
  double frontX, wheelbase, ride;
  Pair front, rear;
};

Setup setupOf(const nlohmann::json& c) {
  return {c.value("frontX", 0.0), c.value("wheelbase", 0.0), c.value("clearance", 0.0), pairOf(c.value("front", nlohmann::json::object())), pairOf(c.value("rear", nlohmann::json::object()))};
}

std::array<Tyre, 4> tyresOf(const Setup& s, double zmin) {
  const double ground = zmin - s.ride;
  const auto t = [&](double x, const Pair& p, double side) { return Tyre{x, ground + p.diameter / 2, p.diameter / 2, side * p.inOut, p.width}; };
  return {t(s.frontX, s.front, -1), t(s.frontX, s.front, 1), t(s.frontX + s.wheelbase, s.rear, -1), t(s.frontX + s.wheelbase, s.rear, 1)};
}

// The body's triangles near the wheels, sampled every `step` mm; whole parts
// lying inside a wheel's room are left out. `room` says how far round each
// axle (and how far up) to look, large enough for every tyre a search tries.
Body sampleBody(const Mesh& m, const std::vector<std::array<double, 4>>& rooms, const std::vector<std::array<double, 4>>& nearRooms, double step) {
  Body b;
  const auto& p = m.pos;
  const auto& ix = m.idx;
  const size_t V = m.vertexCount(), F = m.faceCount();
  b.zmin = 1e30, b.zmax = -1e30;
  for (size_t v = 0; v < V; v++) b.zmin = std::min(b.zmin, (double)p[3 * v + 2]), b.zmax = std::max(b.zmax, (double)p[3 * v + 2]);
  // Parts: corners joined by faces, corners at the same place joined too.
  std::vector<uint32_t> parent(V);
  for (size_t v = 0; v < V; v++) parent[v] = (uint32_t)v;
  const auto find = [&](uint32_t a) {
    while (parent[a] != a) a = parent[a] = parent[parent[a]];
    return a;
  };
  const auto join = [&](uint32_t a, uint32_t c) { parent[find(a)] = find(c); };
  std::unordered_map<uint64_t, uint32_t> at;
  for (size_t v = 0; v < V; v++) {
    const auto q = [&](int k) { return (uint64_t)(uint32_t)(int32_t)std::llround(p[3 * v + k] * 1e4) & 0x1fffff; };
    const uint64_t key = q(0) << 42 | q(1) << 21 | q(2);
    auto [it, fresh] = at.try_emplace(key, (uint32_t)v);
    if (!fresh) join((uint32_t)v, it->second);
  }
  for (size_t f = 0; f < F; f++) join(ix[3 * f], ix[3 * f + 1]), join(ix[3 * f], ix[3 * f + 2]);
  // Each part's box; a part inside a wheel's room (round an axle, within
  // 1.3 radii, across no wider than the room) is the model's own wheel.
  std::unordered_map<uint32_t, std::array<double, 6>> box;
  for (size_t v = 0; v < V; v++) {
    auto [it, fresh] = box.try_emplace(find((uint32_t)v), std::array<double, 6>{1e30, 1e30, 1e30, -1e30, -1e30, -1e30});
    for (int k = 0; k < 3; k++) it->second[k] = std::min(it->second[k], (double)p[3 * v + k]), it->second[k + 3] = std::max(it->second[k + 3], (double)p[3 * v + k]);
  }
  std::unordered_map<uint32_t, bool> wheel;
  std::vector<std::pair<uint32_t, double>> nearF;  // the faces by a wheel, and their longest edge
  for (const auto& [root, bx] : box) {
    bool inside = false;
    for (const auto& r : rooms) {  // r: x, z of the axle, radius reach, half width reach (both sides)
      const double far = std::max({std::hypot(bx[0] - r[0], bx[2] - r[1]), std::hypot(bx[3] - r[0], bx[2] - r[1]), std::hypot(bx[0] - r[0], bx[5] - r[1]), std::hypot(bx[3] - r[0], bx[5] - r[1])});
      const double ylo = std::min(std::abs(bx[1]), std::abs(bx[4])), yhi = std::max(std::abs(bx[1]), std::abs(bx[4]));
      if (far <= r[2] * 1.3 && bx[1] * bx[4] > 0 && yhi - ylo <= r[3] && ylo > 0) inside = true;
    }
    wheel[root] = inside;
  }
  for (size_t f = 0; f < F; f++) {
    if (wheel[find(ix[3 * f])]) continue;
    double A[3], B[3], C[3];
    for (int k = 0; k < 3; k++) A[k] = p[3 * ix[3 * f] + k], B[k] = p[3 * ix[3 * f + 1] + k], C[k] = p[3 * ix[3 * f + 2] + k];
    // Near a wheel's room at all?
    bool near = false;
    for (const auto& r : nearRooms) {
      const double lo[3] = {r[0] - r[2] * 1.4, -1e30, r[1] - r[2] * 1.4}, hi[3] = {r[0] + r[2] * 1.4, 1e30, r[1] + r[2] * 1.4};
      bool in = true;
      for (int k : {0, 2})
        if (std::max({A[k], B[k], C[k]}) < lo[k] || std::min({A[k], B[k], C[k]}) > hi[k]) in = false;
      if (in) near = true;
    }
    if (!near) continue;
    const double L = std::max({std::hypot(B[0] - A[0], B[1] - A[1], B[2] - A[2]), std::hypot(C[0] - A[0], C[1] - A[1], C[2] - A[2]), std::hypot(C[0] - B[0], C[1] - B[1], C[2] - B[2])});
    nearF.push_back({uint32_t(f), L});
  }
  // (a coarse body with big triangles by the wheels: the spacing grows so the points stay
  // at most about three million, each tyre measured against all of them many times)
  double st = step;
  const auto total = [&](double s) {
    double t = 0;
    for (const auto& [f, L] : nearF) {
      const double n = std::clamp(std::ceil(L / s), 1.0, 400.0);
      t += (n + 1) * (n + 2) / 2;
    }
    return t;
  };
  while (total(st) > 3e6) st *= 1.25;
  for (const auto& [f, L] : nearF) {
    double A[3], B[3], C[3];
    for (int k = 0; k < 3; k++) A[k] = p[3 * ix[3 * f] + k], B[k] = p[3 * ix[3 * f + 1] + k], C[k] = p[3 * ix[3 * f + 2] + k];
    const int n = std::clamp((int)std::ceil(L / st), 1, 400);
    for (int i = 0; i <= n; i++)
      for (int j = 0; i + j <= n; j++) {
        const double u = (double)i / n, v = (double)j / n, w = 1 - u - v;
        for (int k = 0; k < 3; k++) b.pts.push_back((float)(w * A[k] + u * B[k] + v * C[k]));
      }
  }
  return b;
}

struct Gap {
  double gap = 1e30;
  double at[3] = {0, 0, 0};
};

Gap gapOf(const Tyre& t, const Body& b) {
  Gap g;
  const double reach = t.r + t.w + 50;
  for (size_t i = 0; i < b.pts.size(); i += 3) {
    const double x = b.pts[i], y = b.pts[i + 1], z = b.pts[i + 2];
    if (std::abs(x - t.x) > reach || std::abs(z - t.zc) > reach) continue;
    if ((y < 0) != (t.y < 0) && std::abs(t.y) > t.w / 2) continue;  // the other side of the car
    const double d = tyreDist(t, x, y, z);
    if (d < g.gap) g.gap = d, g.at[0] = x, g.at[1] = y, g.at[2] = z;
  }
  return g;
}

// Where the closest point is, as seen from the tyre.
const char* whereOf(const Tyre& t, const Gap& g) {
  const double dx = g.at[0] - t.x, dz = g.at[2] - t.zc;
  const double da = std::abs(g.at[1]) - std::abs(t.y);  // + outwards
  const double dr = std::hypot(dx, dz) - t.r;
  if (da > t.w / 2 - 0.05 && da - t.w / 2 > dr) return "beside it, outside";
  if (-da > t.w / 2 - 0.05 && -da - t.w / 2 > dr) return "beside it, inside (the liner)";
  const double ang = std::atan2(dz, dx) * 180 / 3.141592653589793;  // 90 = straight up
  if (ang > 60 && ang < 120) return "above it (the top of the arch)";
  if (ang >= 120 || ang < -90) return "ahead of it (the front of the arch)";
  if (ang <= 60 && ang > -90) return "behind it (the back of the arch)";
  return "round it";
}

nlohmann::json gapsJson(const std::array<Tyre, 4>& ts, const Body& b) {
  static const char* names[4] = {"front left", "front right", "rear left", "rear right"};
  nlohmann::json out = nlohmann::json::array();
  for (int i = 0; i < 4; i++) {
    const Gap g = gapOf(ts[i], b);
    out.push_back({{"tyre", names[i]}, {"gap", g.gap >= 1e29 ? nullptr : nlohmann::json(g.gap)}, {"at", {g.at[0], g.at[1], g.at[2]}}, {"where", g.gap >= 1e29 ? "nothing near" : whereOf(ts[i], g)}});
  }
  return out;
}

double pairGap(const Setup& s, bool front, double zmin, const Body& b) {
  const auto ts = tyresOf(s, zmin);
  return std::min(gapOf(ts[front ? 0 : 2], b).gap, gapOf(ts[front ? 1 : 3], b).gap);
}

// The largest value in [lo, hi] for which ok() holds, ok() true at lo.
template <class F>
double searchUp(double lo, double hi, F ok) {
  if (ok(hi)) return hi;
  for (int i = 0; i < 40 && hi - lo > 1e-3; i++) {
    const double m = (lo + hi) / 2;
    (ok(m) ? lo : hi) = m;
  }
  return lo;
}

}  // namespace

QueryOut tyreFit(const Mesh& mesh, const nlohmann::json& params) {
  QueryOut out;
  const std::string mode = params.value("mode", "check");
  Setup s = setupOf(params.value("chassis", nlohmann::json::object()));
  const double want = params.value("gap", 0.5);
  if (!(s.front.diameter > 0) || !(s.rear.diameter > 0)) throw StepError("Set up the chassis's tyres first.");
  double zmin = 1e30;
  for (size_t v = 2; v < mesh.pos.size(); v += 3) zmin = std::min(zmin, (double)mesh.pos[v]);
  // How far round each axle to sample: room for every tyre a search may try.
  const double grow = mode == "check" ? 1.0 : 2.0;
  std::vector<std::array<double, 4>> rooms;
  for (const auto& t : tyresOf(s, zmin)) rooms.push_back({t.x, zmin - s.ride + t.r * grow, t.r * grow + 2, t.w * 2 + 4});
  // Inside a wheel's room, the model's own wheels: judged against the tyres as set now.
  std::vector<std::array<double, 4>> wheelRooms;
  for (const auto& t : tyresOf(s, zmin)) wheelRooms.push_back({t.x, t.zc, t.r, t.w * 2});
  Body b = sampleBody(mesh, wheelRooms, rooms, params.value("step", 0.15));
  if (mode == "largest") {
    for (bool front : {true, false}) {
      Pair& p = front ? s.front : s.rear;
      // Diameter: grows up from the track, the gap kept.
      const double d0 = p.diameter;
      const auto okD = [&](double d) {
        p.diameter = d;
        return pairGap(s, front, zmin, b) >= want;
      };
      // (No more than 1.6 times the tyre as set: a guide, not a new car.)
      p.diameter = okD(d0 * 0.3) ? searchUp(d0 * 0.3, d0 * 1.6, okD) : d0 * 0.3;
      // (The width is the chassis's choice: it stays as set.)
    }
    out.value = {{"front", {{"diameter", s.front.diameter}, {"width", s.front.width}, {"inOut", s.front.inOut}}}, {"rear", {{"diameter", s.rear.diameter}, {"width", s.rear.width}, {"inOut", s.rear.inOut}}}, {"gaps", gapsJson(tyresOf(s, zmin), b)}};
    return out;
  }
  if (mode == "lowest") {
    // The ride height: from high (clear) down until a tyre comes within the gap.
    const double r0 = s.ride, top = std::max(r0, 0.0) + std::max(s.front.diameter, s.rear.diameter);
    const auto okR = [&](double ride) {
      s.ride = ride;
      const auto ts = tyresOf(s, zmin);
      for (const auto& t : ts)
        if (gapOf(t, b).gap < want) return false;
      return true;
    };
    // Searching down: the smallest ride in [0, top] that still clears.
    const double floorRide = params.value("minRide", 0.3);
    double lo = floorRide, hi = top;
    if (okR(lo)) s.ride = lo;
    else if (!okR(hi)) s.ride = r0;  // nothing clears: leave it
    else {
      for (int i = 0; i < 40 && hi - lo > 1e-3; i++) {
        const double m = (lo + hi) / 2;
        (okR(m) ? hi : lo) = m;
      }
      s.ride = hi;
    }
    out.value = {{"clearance", s.ride}, {"gaps", gapsJson(tyresOf(s, zmin), b)}};
    return out;
  }
  out.value = {{"gaps", gapsJson(tyresOf(s, zmin), b)}, {"samples", b.pts.size() / 3}};
  return out;
}

}  // namespace anvil
