// Scale menu: how a car stands (Orient) and how large it is (Scale).
//
// Both change the place and the size, never the mesh: the same corners in the same order, the same
// triangles. Every number is worked out the way it always was (in doubles, rounded to a float after the
// turn and once more after the shift), so what later steps saved about the body (triangles by number, a
// Reduce that counts) still holds in a project of before.
//
// Orient also guesses which way a file is turned: the longest side is the length, the shortest the
// height, the roof is narrower than the sills, and the nose is lower than the tail. A car that lies
// crooked in its file is squared up first; the last hundredths come from its own mirror plane and the
// line it rests on (square.cpp).
//
// Anvil's car frame: Z up, the car on Z = 0, its centre line Y = 0, X from the nose (low) to the tail.
#include <algorithm>
#include <array>
#include <cmath>
#include <string>
#include <vector>

#include "jsmath.h"
#include "mesh.h"
#include "queries.h"
#include "steps.h"

namespace anvil {

namespace {

using M3 = std::array<std::array<double, 3>, 3>;
constexpr double kPi = 3.141592653589793;
double rad(double d) { return (d * kPi) / 180; }

/** The fine angles: about the roof axis, about the width (plus lifts the nose), about the length (plus lifts the right side). */
struct Angles {
  double turn = 0, tilt = 0, lean = 0;
};
/** The directions in the file that point to the front and the roof, then the fine angles. */
struct Pose {
  std::string front, up;
  Angles a;
  bool mirror = false;
};

M3 mul(const M3& A, const M3& B) {
  M3 C{};
  for (int r = 0; r < 3; ++r)
    for (int j = 0; j < 3; ++j) C[r][j] = A[r][0] * B[0][j] + A[r][1] * B[1][j] + A[r][2] * B[2][j];
  return C;
}

int axisOf(const std::string& s) {
  return s.size() == 2 && (s[0] == '+' || s[0] == '-') && s[1] >= 'x' && s[1] <= 'z' ? s[1] - 'x' : -1;
}

/** Rows: the new X (towards the back), Y and Z. */
M3 orientMatrix(const std::string& front, const std::string& up) {
  const int f = axisOf(front), u = axisOf(up);
  if (f < 0 || u < 0) throw StepError("Choose a direction for the front and for the top.");
  if (f == u) throw StepError("Front and top must be different axes.");
  std::array<double, 3> r1{-0.0, -0.0, -0.0}, r3{0, 0, 0};  // (the zeros signed as they always were)
  r1[size_t(f)] = front[0] == '-' ? 1 : -1;
  r3[size_t(u)] = up[0] == '-' ? -1 : 1;
  const std::array<double, 3> r2{r3[1] * r1[2] - r3[2] * r1[1], r3[2] * r1[0] - r3[0] * r1[2], r3[0] * r1[1] - r3[1] * r1[0]};
  return {r1, r2, r3};
}

/** turn, then tilt, then lean. */
M3 angleMatrix(const Angles& a) {
  const double ca = std::cos(rad(a.turn)), sa = std::sin(rad(a.turn));
  const double cb = std::cos(rad(a.tilt)), sb = std::sin(rad(a.tilt));
  const double cc = std::cos(rad(a.lean)), sc = std::sin(rad(a.lean));
  return {{{ca * cb, ca * sb * sc - sa * cc, ca * sb * cc + sa * sc}, {sa * cb, sa * sb * sc + ca * cc, sa * sb * cc - ca * sc}, {-sb, cb * sc, cb * cc}}};
}
/** The angles of a rotation, to a hundredth of a degree. */
Angles anglesOf(const M3& R) {
  const auto r = [](double v) { return jsRound((v * 18000) / kPi) / 100 + 0.0; };  // (+ 0.0: no minus zero)
  return {r(std::atan2(R[1][0], R[0][0])), r(std::asin(std::clamp(-R[2][0], -1.0, 1.0))), r(std::atan2(R[2][1], R[2][2]))};
}

std::vector<float> turned(const std::vector<float>& p, const Pose& o) {
  for (const auto& [name, v] : {std::pair<const char*, double>{"turn", o.a.turn}, {"tilt", o.a.tilt}, {"lean", o.a.lean}})
    if (!std::isfinite(v) || std::fabs(v) > 180) throw StepError(std::string("Enter a ") + name + " between -180 and 180 degrees.");
  const M3 R = mul(angleMatrix(o.a), orientMatrix(o.front, o.up));
  const double flip = o.mirror ? -1 : 1;
  std::vector<float> out(p.size());
  for (size_t i = 0; i + 2 < p.size(); i += 3) {
    const double x = p[i], y = p[i + 1], z = p[i + 2];
    out[i] = float(R[0][0] * x + R[0][1] * y + R[0][2] * z);
    out[i + 1] = float(flip * (R[1][0] * x + R[1][1] * y + R[1][2] * z));
    out[i + 2] = float(R[2][0] * x + R[2][1] * y + R[2][2] * z);
  }
  return out;
}

/** Turned, and stood on Z = 0 with its middle on X = 0 and Y = 0 (or moved by `at`, as another body was). */
std::array<double, 3> stand(std::vector<float>& p, const std::array<double, 3>* at = nullptr) {
  std::array<double, 3> s{0, 0, 0};
  if (at) s = *at;
  else {
    const Bounds b = boundsOf(p);
    s = {-(b.min[0] + b.max[0]) / 2, -(b.min[1] + b.max[1]) / 2, -b.min[2]};
  }
  for (size_t i = 0; i + 2 < p.size(); i += 3)
    for (size_t k = 0; k < 3; ++k) p[i + k] = float(p[i + k] + s[k]);
  return s;
}

/**
 * The angles that square up a car pointing roughly the right way (within 45 degrees). A car is
 * mirror-symmetric, so the normal of its centre plane is a principal axis of its surface: that sets the
 * turn and the lean. The tilt is the one with the smallest outline from the side. Angles under 1 degree
 * are mostly an uneven mesh, not a crooked car: they come back as 0.
 */
Angles squareAngles(const std::vector<float>& p, const std::vector<uint32_t>& I) {
  const size_t n = I.size() / 3, step = std::max<size_t>(1, n / 80000);
  const Bounds box = boundsOf(p);
  const double o[3] = {box.min[0] + box.size[0] / 2, box.min[1] + box.size[1] / 2, box.min[2] + box.size[2] / 2};
  // The spread of the surface itself: area times the exact second moment of each triangle.
  double S[3][3] = {}, c[3] = {}, W = 0;
  for (size_t f = 0; f < n; f += step) {
    double v[3][3], u[3], t[3], sum[3];
    for (int i = 0; i < 3; ++i)
      for (int k = 0; k < 3; ++k) v[i][k] = p[size_t(I[f * 3 + i]) * 3 + k] - o[k];
    for (int k = 0; k < 3; ++k) u[k] = v[1][k] - v[0][k], t[k] = v[2][k] - v[0][k], sum[k] = v[0][k] + v[1][k] + v[2][k];
    const double w = jsHypot(u[1] * t[2] - u[2] * t[1], u[2] * t[0] - u[0] * t[2], u[0] * t[1] - u[1] * t[0]) / 2;
    if (!(w > 0)) continue;
    W += w;
    for (int r = 0; r < 3; ++r) {
      c[r] += (w * sum[r]) / 3;
      for (int q = 0; q < 3; ++q) S[r][q] += (w / 12) * (v[0][r] * v[0][q] + v[1][r] * v[1][q] + v[2][r] * v[2][q] + sum[r] * sum[q]);
    }
  }
  if (!(W > 0)) return {};
  for (double& x : c) x /= W;
  double A[3][3], V[3][3] = {{1, 0, 0}, {0, 1, 0}, {0, 0, 1}};
  for (int r = 0; r < 3; ++r)
    for (int q = 0; q < 3; ++q) A[r][q] = S[r][q] / W - c[r] * c[q];
  // Jacobi: the columns of V become the principal axes.
  for (int sweep = 0; sweep < 30; ++sweep)
    for (const auto& [i, j] : {std::pair<int, int>{0, 1}, {0, 2}, {1, 2}}) {
      if (std::fabs(A[i][j]) < 1e-12) continue;
      const double th = 0.5 * std::atan2(2 * A[i][j], A[j][j] - A[i][i]), cs = std::cos(th), sn = std::sin(th);
      const auto pair = [&](double& a, double& b) {
        const double x = cs * a - sn * b, y = sn * a + cs * b;
        a = x, b = y;
      };
      for (int k = 0; k < 3; ++k) pair(A[k][i], A[k][j]);
      for (int k = 0; k < 3; ++k) pair(A[i][k], A[j][k]);
      for (int k = 0; k < 3; ++k) pair(V[k][i], V[k][j]);
    }
  int e = 0;
  for (int k = 1; k < 3; ++k)
    if (std::fabs(V[1][k]) > std::fabs(V[1][e])) e = k;
  double w[3] = {V[0][e], V[1][e], V[2][e]};
  if (std::fabs(w[1]) < std::sqrt(0.5)) return {};
  if (w[1] < 0)
    for (double& x : w) x = -x;
  // The smallest rotation that takes w to +Y (Rodrigues).
  M3 R1{{{1, 0, 0}, {0, 1, 0}, {0, 0, 1}}};
  const double s = jsHypot(-w[2], w[0]), cosA = w[1];
  if (s > 1e-9) {
    const double kx = -w[2] / s, kz = w[0] / s, t = 1 - cosA;
    R1 = {{{cosA + kx * kx * t, -kz * s, kx * kz * t}, {kz * s, cosA, -kx * s}, {kx * kz * t, kx * s, cosA + kz * kz * t}}};
  }
  // The outline from the side, tilt by tilt.
  const size_t count = p.size() / 3, vstep = std::max<size_t>(1, count / 100000);
  std::vector<double> xs, zs;
  for (size_t i = 0; i < count; i += vstep) {
    const double x = p[i * 3], y = p[i * 3 + 1], z = p[i * 3 + 2];
    xs.push_back(R1[0][0] * x + R1[0][1] * y + R1[0][2] * z);
    zs.push_back(R1[2][0] * x + R1[2][1] * y + R1[2][2] * z);
  }
  const auto side = [&](double deg) {
    const double cb = std::cos(rad(deg)), sb = std::sin(rad(deg));
    double x0 = INFINITY, x1 = -INFINITY, z0 = INFINITY, z1 = -INFINITY;
    for (size_t i = 0; i < xs.size(); ++i) {
      const double x = cb * xs[i] + sb * zs[i], z = -sb * xs[i] + cb * zs[i];
      x0 = std::min(x0, x), x1 = std::max(x1, x), z0 = std::min(z0, z), z1 = std::max(z1, z);
    }
    return (x1 - x0) * (z1 - z0);
  };
  double best = 0, least = side(0);
  const auto look = [&](double from, double to, double by) {
    for (double d = from; d <= to; d += by) {
      const double a = side(d);
      if (a < least) best = d, least = a;
    }
  };
  look(-30, 30, 1);
  look(best - 1, best + 1, 0.1);
  Angles a = anglesOf(mul(angleMatrix({0, best, 0}), R1));
  for (double* x : {&a.turn, &a.tilt, &a.lean})
    if (std::fabs(*x) < 1) *x = 0;
  return a;
}

/** How far a body is from its own mirror image across an axis (0: the same). Seen along it, a car's two flanks lie equally far from its middle; its roof and floor do not. */
double lopsided(const std::vector<float>& p, int axis, const Bounds& box) {
  constexpr int n = 32;
  const int a = axis == 0 ? 1 : 0, b = axis == 2 ? 1 : 2;
  std::vector<double> lo(n * n, INFINITY), hi(n * n, -INFINITY);
  const auto cell = [&](size_t i, int k) { return std::min(n - 1, int(std::floor(((p[i + size_t(k)] - box.min[k]) / (box.size[k] ? box.size[k] : 1)) * n))); };
  for (size_t i = 0; i + 2 < p.size(); i += 3) {
    const size_t c = size_t(cell(i, a) * n + cell(i, b));
    const double v = p[i + size_t(axis)] - box.min[axis] - box.size[axis] / 2;
    lo[c] = std::min(lo[c], v), hi[c] = std::max(hi[c], v);
  }
  double sum = 0;
  int met = 0;
  for (size_t c = 0; c < lo.size(); ++c)
    if (hi[c] >= lo[c]) sum += std::fabs(hi[c] + lo[c]), ++met;
  return met ? sum / met / (box.size[axis] ? box.size[axis] : 1) : 0;
}

Pose guessPose(const Mesh& m) {
  const Bounds box = boundsOf(m.pos);
  std::array<int, 3> order{0, 1, 2};
  std::stable_sort(order.begin(), order.end(), [&](int a, int b) { return box.size[a] > box.size[b]; });
  const int length = order[0], middle = order[1], shortest = order[2];
  // (A van can be higher than wide: when the two are close, the one with alike sides is the width.)
  const bool tall = box.size[middle] < 1.4 * box.size[shortest] && lopsided(m.pos, shortest, box) < 0.5 * lopsided(m.pos, middle, box);
  const int upAxis = tall ? middle : shortest;
  const auto name = [](int axis, bool plus) { return std::string(plus ? "+" : "-") + "xyz"[axis]; };
  Pose g{name(length, true), name(upAxis, true), {}, false};
  // Squared up first, so a car lying at an angle in the file is judged on its real sills and roof.
  std::vector<float> car;
  const auto square = [&] {
    g.a = {};
    car = turned(m.pos, g);
    stand(car);
    g.a = squareAngles(car, m.idx);
    car = turned(m.pos, g);
    stand(car);
  };
  square();
  // The roof: narrower than the sills.
  Bounds b = boundsOf(car);
  const double band = b.size[2] * 0.2;
  double lo[2] = {INFINITY, -INFINITY}, hi[2] = {INFINITY, -INFINITY};
  for (size_t i = 0; i + 2 < car.size(); i += 3) {
    const double h = car[i + 2] - b.min[2], w = car[i + 1];
    if (h < band) lo[0] = std::min(lo[0], w), lo[1] = std::max(lo[1], w);
    if (h > b.size[2] - band) hi[0] = std::min(hi[0], w), hi[1] = std::max(hi[1], w);
  }
  if (hi[1] - hi[0] > lo[1] - lo[0]) {
    g.up = name(upAxis, false);
    square();
    b = boundsOf(car);
  }
  // The front: the end whose top is lower.
  const double end = b.size[0] * 0.12;
  double low = 0, high = 0;
  for (size_t i = 0; i + 2 < car.size(); i += 3) {
    if (car[i] < b.min[0] + end) low = std::max(low, double(car[i + 2]));
    if (car[i] > b.max[0] - end) high = std::max(high, double(car[i + 2]));
  }
  if (high < low) {
    g.front = name(length, false);
    square();
  }
  return g;
}

/** The fine angles: the ones from the outline, then the car's own mirror plane and the line it rests on (square.cpp). */
Angles squareUp(const Mesh& m, const Pose& g, const std::string& level) {
  Pose p{g.front, g.up, {}, false};
  Mesh car{turned(m.pos, p), m.idx};
  stand(car.pos);
  p.a = squareAngles(car.pos, m.idx);
  car.pos = turned(m.pos, p);
  stand(car.pos);
  const nlohmann::json R = squareCar(car, {{"level", level}}).value["matrix"];
  M3 fine{};
  for (size_t r = 0; r < 3; ++r)
    for (size_t k = 0; k < 3; ++k) fine[r][k] = R[r][k].get<double>();
  return anglesOf(mul(fine, angleMatrix(p.a)));
}

double number(const nlohmann::json& p, const char* key, double otherwise) {
  return p.contains(key) && !p[key].is_null() ? (p[key].is_number() ? p[key].get<double>() : NAN) : otherwise;
}
std::string word(const nlohmann::json& p, const char* key) { return p.contains(key) && p[key].is_string() ? p[key].get<std::string>() : std::string(); }

}  // namespace

/**
 * Which way the car lies in its file: front, up, turn, tilt and lean, as the Orient step takes them.
 * params: level 'resting' (the line it rests on made level), 'keep' (the pitch of the file kept) or
 * 'rough' (no fine angles: a chassis, a part); front and up, when they are known: only the angles then.
 */
QueryOut orientGuess(const Mesh& mesh, const nlohmann::json& params) {
  const std::string level = word(params, "level");
  Pose g;
  if (params.contains("front")) {
    g.front = word(params, "front"), g.up = word(params, "up");
    orientMatrix(g.front, g.up);  // (says what is wrong with them)
  } else g = guessPose(mesh);
  if (level != "rough") g.a = squareUp(mesh, g, level.empty() ? "resting" : level);
  return {{{"front", g.front}, {"up", g.up}, {"turn", g.a.turn}, {"tilt", g.a.tilt}, {"lean", g.a.lean}}, {}};
}

/** Orient. info.shift: how far it was moved after the turn; given back as params.at, another body (a part of a chassis) goes exactly along. */
StepOut applyOrient(const Mesh& mesh, const nlohmann::json& params, const Tape&) {
  Pose o{word(params, "front"), word(params, "up"), {number(params, "turn", 0), number(params, "tilt", 0), number(params, "lean", 0)}, params.contains("mirror") && params["mirror"].is_boolean() && params["mirror"].get<bool>()};
  StepOut out;
  out.mesh.pos = turned(mesh.pos, o);
  std::array<double, 3> at{};
  const bool given = params.contains("at") && params["at"].is_array() && params["at"].size() == 3;
  if (given)
    for (size_t k = 0; k < 3; ++k) at[k] = params["at"][k].get<double>();
  const auto s = stand(out.mesh.pos, given ? &at : nullptr);
  out.mesh.idx = mesh.idx;
  // A mirror image turns the triangles inside out: they are wound the other way.
  if (o.mirror)
    for (size_t f = 0; f + 2 < out.mesh.idx.size(); f += 3) std::swap(out.mesh.idx[f + 1], out.mesh.idx[f + 2]);
  out.info = {{"shift", {s[0], s[1], s[2]}}};
  return out;
}

/** Scale: the whole body by one factor, or (along) its length, width or height alone. */
StepOut applyScale(const Mesh& mesh, const nlohmann::json& params, const Tape&) {
  const double factor = number(params, "factor", NAN);
  if (!(factor > 0) || !std::isfinite(factor)) throw StepError("Enter a scale factor above 0.");
  const std::string along = word(params, "along");
  const size_t k = along.empty() ? 3 : std::string("xyz").find(along);
  if (k > 3 || along.size() > 1) throw StepError("Choose length, width or height.");
  StepOut out{mesh, nullptr};
  std::vector<float>& p = out.mesh.pos;
  for (size_t i = 0; i < p.size(); ++i)
    if (k == 3 || i % 3 == k) p[i] = float(p[i] * factor);
  if (!std::all_of(p.begin(), p.end(), [](float v) { return std::isfinite(v); })) throw StepError("That scale is too large.");
  return out;
}

}  // namespace anvil
