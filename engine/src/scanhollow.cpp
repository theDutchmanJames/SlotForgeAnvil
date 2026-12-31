// The Scan Hollow (Anvil 2.0), for scans and game rips that are already a shell:
// often open underneath and at the cockpit, and paper-thin. Wrap sees the inside
// face of such a shell from outside (through the openings) and leaves it as thin
// as it came. Here the shell is thickened inwards with a distance field:
//
//  1. The outer faces: each face's two sides look at the sky (the floor line is
//     ground, not sky). A face that sees none is not the outside; of a thin
//     sheet's two faces only the one seeing more sky is (the inside face of an
//     open shell sees the sky only through its openings). Each outer face is
//     turned to face its sky.
//  2. The wall: every point behind the outer faces, less than the wall from them,
//     is wall. Past a rim (an opening's edge) the wall stops, so the openings stay
//     as the model has them. The model's own sheet lies inside this, so nothing
//     of the outside is lost and no hole is opened.
//  3. One surface from the field, its outer corners put back on the original.
//
// params: wall (mm), detail (grid mm; default wall / 6).
#include <algorithm>
#include <chrono>
#include <cmath>
#include <functional>
#include <mutex>
#include <string>
#include <unordered_map>
#include <openvdb/openvdb.h>
#include <openvdb/tools/LevelSetFilter.h>
#include <openvdb/tools/MeshToVolume.h>
#include <openvdb/tools/VolumeToMesh.h>
#include <openvdb/tree/LeafManager.h>

#include "bvh.h"
#include "mesh.h"
#include "skinrefine.h"
#include "rays.h"
#include "steps.h"
#include "stoplong.h"

namespace anvil {
namespace {

// The edges of a set of faces used by one face of it only (an opening's rim), and
// whether a point on one of the faces lies on such an edge.
struct RimTest {
  std::vector<uint32_t> weld;
  std::unordered_map<uint64_t, int> use;
  static uint64_t key(uint32_t a, uint32_t b) { return a < b ? (uint64_t(a) << 32) | b : (uint64_t(b) << 32) | a; }
  RimTest(const Mesh& mesh, const std::vector<uint32_t>& faces) : weld(mesh.vertexCount()) {
    std::unordered_map<std::string, uint32_t> vid;
    for (size_t v = 0; v < weld.size(); ++v) weld[v] = vid.emplace(std::string(reinterpret_cast<const char*>(&mesh.pos[v * 3]), 12), uint32_t(vid.size())).first->second;
    for (size_t t = 0; t < faces.size(); t += 3)
      for (int k = 0; k < 3; ++k) ++use[key(weld[faces[t + k]], weld[faces[t + (k + 1) % 3]])];
  }
  bool on(const Mesh& mesh, const std::array<uint32_t, 3>& cn, const std::array<double, 3>& q) const {
    for (int k = 0; k < 3; ++k) {
      const auto it = use.find(key(weld[cn[k]], weld[cn[(k + 1) % 3]]));
      if (it == use.end() || it->second != 1) continue;
      const float *A = &mesh.pos[size_t(cn[k]) * 3], *B = &mesh.pos[size_t(cn[(k + 1) % 3]) * 3];
      const double ab[3] = {double(B[0]) - A[0], double(B[1]) - A[1], double(B[2]) - A[2]}, aq[3] = {q[0] - A[0], q[1] - A[1], q[2] - A[2]};
      const double L2 = ab[0] * ab[0] + ab[1] * ab[1] + ab[2] * ab[2];
      const double t = L2 > 0 ? std::clamp((aq[0] * ab[0] + aq[1] * ab[1] + aq[2] * ab[2]) / L2, 0.0, 1.0) : 0.0;
      const double c[3] = {A[0] + t * ab[0] - q[0], A[1] + t * ab[1] - q[1], A[2] + t * ab[2] - q[2]};
      if (c[0] * c[0] + c[1] * c[1] + c[2] * c[2] < 1e-10 * (1 + L2)) return true;
    }
    return false;
  }
};
using V3 = std::array<double, 3>;
inline double dot3(const V3& a, const V3& b) { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; }
inline V3 cross3(const V3& a, const V3& b) { return {a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]}; }
inline V3 unit3(const V3& a) {
  const double l = std::sqrt(dot3(a, a));
  return l > 0 ? V3{a[0] / l, a[1] / l, a[2] / l} : V3{0, 0, 0};
}
}  // namespace


// The wall at a point (Anvil 2.0): the set wall, towards `top` at the roof when
// Lighten the top is on, then the painted strokes on top (soft-edged, the last
// one wins), as Classic's thicknessAt does.
namespace {  // (this file's own: hollowfield.cpp has its own copy)
struct WallMap {
  double base, top = NAN, zmin = 0, zmax = 1;
  struct Stroke { double at[3], r, wall; };
  std::vector<Stroke> strokes;
  double most;
  WallMap(const nlohmann::json& params, double T, double z0, double z1) : base(T), zmin(z0), zmax(z1), most(T) {
    if (params.contains("top") && params["top"].is_number()) top = params["top"].get<double>(), most = std::max(most, top);
    if (params.contains("strokes") && params["strokes"].is_array())
      for (const auto& s : params["strokes"]) {
        if (!s.contains("at") || !s["at"].is_array() || s["at"].size() != 3) continue;
        Stroke k{{s["at"][0].get<double>(), s["at"][1].get<double>(), s["at"][2].get<double>()}, s.value("radius", 0.0), s.value("wall", T)};
        if (!(k.r > 0) || !(k.wall > 0)) continue;
        strokes.push_back(k), most = std::max(most, k.wall);
      }
  }
  bool varies() const { return std::isfinite(top) || !strokes.empty(); }
  double at(const double* p) const {
    double t = base;
    if (std::isfinite(top)) t = base + (top - base) * std::clamp((p[2] - zmin) / std::max(zmax - zmin, 1e-6), 0.0, 1.0);
    for (const Stroke& s : strokes) {
      const double d = std::sqrt((p[0] - s.at[0]) * (p[0] - s.at[0]) + (p[1] - s.at[1]) * (p[1] - s.at[1]) + (p[2] - s.at[2]) * (p[2] - s.at[2]));
      if (d >= s.r) continue;
      const double x = d / s.r, w = 1 - x * x * (3 - 2 * x);
      t = t + (s.wall - t) * w;
    }
    return t;
  }
};
}  // namespace

void thinTriangles(Mesh& m, double tol, double innerTol, const std::function<bool(const std::array<double, 3>&, double)>& nearSkin, double holdBelow);
StepOut applyScanHollow(const Mesh& mesh, const nlohmann::json& params) {
  const auto t0 = std::chrono::steady_clock::now();
  nlohmann::json times = nlohmann::json::object();
  nlohmann::json counts = nlohmann::json::object();  // (how many, not how long: apart from the times)
  const auto lap = [&](const char* what) { stopPoint(), times[what] = std::round(std::chrono::duration<double>(std::chrono::steady_clock::now() - t0).count() * 10) / 10; };
  const double T = std::max(0.2, params.value("wall", 1.0));
  const double h = std::clamp(params.value("detail", T / 6), 0.03, 0.4);
  {
    static std::once_flag once;
    std::call_once(once, [] { openvdb::initialize(); });
  }
  const size_t F = mesh.faceCount();
  if (!F) throw StepError("There is no model to hollow.");
  const auto P = [&](uint32_t v) { return V3{mesh.pos[size_t(v) * 3], mesh.pos[size_t(v) * 3 + 1], mesh.pos[size_t(v) * 3 + 2]}; };
  double zlo = INFINITY;
  for (size_t v = 0; v < mesh.vertexCount(); ++v) zlo = std::min(zlo, double(mesh.pos[v * 3 + 2]));
  // ---- 1. the outer faces, by the sky each side sees
  const RayCaster rays(mesh.pos, mesh.idx);
  std::vector<V3> dirs;
  for (int i = 0; i < 64; ++i) {
    const double z = 1 - 2 * (i + 0.5) / 64, r = std::sqrt(std::max(0.0, 1 - z * z)), a = i * 2.399963229728653;
    dirs.push_back({r * std::cos(a), r * std::sin(a), z});
  }
  std::vector<V3> fn(F), fc(F);
  std::vector<float> sky[2] = {std::vector<float>(F, 0), std::vector<float>(F, 0)};
  parallelFor(size_t(0), F, [&](size_t f) {
    const V3 a = P(mesh.idx[f * 3]), b = P(mesh.idx[f * 3 + 1]), c = P(mesh.idx[f * 3 + 2]);
    fn[f] = unit3(cross3({b[0] - a[0], b[1] - a[1], b[2] - a[2]}, {c[0] - a[0], c[1] - a[1], c[2] - a[2]}));
    fc[f] = {(a[0] + b[0] + c[0]) / 3, (a[1] + b[1] + c[1]) / 3, (a[2] + b[2] + c[2]) / 3};
    if (dot3(fn[f], fn[f]) == 0) return;
    int n[2] = {0, 0}, s[2] = {0, 0};
    for (const V3& d : dirs) {
      const double dn = dot3(d, fn[f]);
      if (std::fabs(dn) < 0.1) continue;
      const int side = dn > 0 ? 0 : 1;
      ++n[side];
      if (d[2] < -0.05) continue;  // ground
      if (!std::isfinite(rays.first({fc[f][0] + d[0] * 1e-4, fc[f][1] + d[1] * 1e-4, fc[f][2] + d[2] * 1e-4}, d))) ++s[side];
    }
    for (int k = 0; k < 2; ++k) sky[k][f] = n[k] ? float(s[k]) / n[k] : 0.f;
  });
  const double minSky = params.value("minSky", 0.03);
  std::vector<int8_t> out(F, 0);  // +1: the front sees the sky, -1: the back
  for (size_t f = 0; f < F; ++f) {
    const float best = std::max(sky[0][f], sky[1][f]);
    if (best >= minSky) out[f] = sky[0][f] >= sky[1][f] ? 1 : -1;
  }
  // of a thin sheet, only the face that sees more sky
  size_t inner = 0;
  {
    std::vector<uint8_t> drop(F, 0);
    parallelFor(size_t(0), F, [&](size_t f) {
      if (!out[f]) return;
      const V3 d{-fn[f][0] * out[f], -fn[f][1] * out[f], -fn[f][2] * out[f]};
      const auto hit = rays.firstHit({fc[f][0] + d[0] * 1e-4, fc[f][1] + d[1] * 1e-4, fc[f][2] + d[2] * 1e-4}, d);
      if (hit.face < 0 || hit.t > 1.5 * T) return;
      const size_t g = size_t(hit.face);
      if (!out[g]) return;
      const V3 ng{fn[g][0] * out[g], fn[g][1] * out[g], fn[g][2] * out[g]};
      if (dot3(ng, d) < 0.5) return;  // the sheet's other face, turned the other way
      const float sf = out[f] > 0 ? sky[0][f] : sky[1][f], sg = out[g] > 0 ? sky[0][g] : sky[1][g];
      if (sg > sf || (sg == sf && g < f)) drop[f] = 1;
    });
    for (size_t f = 0; f < F; ++f)
      if (drop[f]) out[f] = 0, ++inner;
  }
  // ---- the wheel wells, with a chassis (as Wrap): behind each arch, what the model has
  // in the well (its own tyres, tubs, liners, a well roof lower than the tyre) is not the
  // body, so the well is emptied round the chassis's tyres. The arch as the body has it
  // and the bodywork round it are never cut: where a tyre would touch them, the step
  // only says so.
  struct TyreRoom { double x, zc, r, y, hw; };
  std::vector<TyreRoom> rooms;
  std::vector<uint8_t> cleared(F, 0);
  nlohmann::json wheels = nlohmann::json::array();
  if (params.contains("chassis") && params["chassis"].is_object()) {
    const auto& ch = params["chassis"];
    const double clr = params.value("tyreRoom", 0.5), margin = params.value("wellMargin", 3.0), bodyDepth = params.value("bodyworkDepth", 2.5);
    double xlo = INFINITY, xhi = -INFINITY, zhi = -INFINITY;
    for (size_t v = 0; v < mesh.vertexCount(); ++v) xlo = std::min(xlo, double(mesh.pos[v * 3])), xhi = std::max(xhi, double(mesh.pos[v * 3])), zhi = std::max(zhi, double(mesh.pos[v * 3 + 2]));
    const double H = zhi - zlo, bin = 1.0;
    const int NB = int(std::ceil((xhi - xlo) / bin)) + 1;
    const auto envelope = [&](double z0, double z1) {
      std::array<std::vector<double>, 2> e{std::vector<double>(NB, 0.0), std::vector<double>(NB, 0.0)};
      for (size_t f = 0; f < F; ++f) {
        if (!out[f]) continue;
        for (int k = 0; k < 3; ++k) {
          const V3 p = P(mesh.idx[f * 3 + k]);
          if (p[2] < z0 || p[2] > z1) continue;
          const int b2 = std::clamp(int((p[0] - xlo) / bin), 0, NB - 1), sd = p[1] > 0 ? 0 : 1;
          e[sd][b2] = std::max(e[sd][b2], std::fabs(p[1]));
        }
      }
      return e;
    };
    const double fx = ch.value("frontX", 0.0), wb = ch.value("wheelbase", 0.0);
    for (int a2 = 0; a2 < 2; ++a2) {
      const auto& t = ch[a2 ? "rear" : "front"];
      if (!t.is_object()) continue;
      const double x = a2 ? fx + wb : fx, r = t.value("diameter", 0.0) / 2, w = t.value("width", 0.0), y = t.value("inOut", 0.0);
      if (!(r > 0) || !(w > 0)) continue;
      rooms.push_back({x, zlo + r, r + clr, y, w / 2 + clr});
      const double top = zlo + 2 * r + clr;
      const auto env = envelope(top, std::max(top + 1, zlo + 0.75 * H));
      for (int sd = 0; sd < 2; ++sd) {
        const double sy = sd ? -1 : 1;
        size_t clearedN = 0, touch = 0;
        for (size_t f = 0; f < F; ++f) {
          if (!out[f] && std::max(sky[0][f], sky[1][f]) <= 0) continue;
          const V3& o = fc[f];
          if (o[1] * sy <= 0 || std::fabs(o[0] - x) > r + clr + margin || o[2] > top) continue;
          const int b2 = std::clamp(int((o[0] - xlo) / bin), 0, NB - 1);
          const bool bodywork = env[sd][b2] == 0 || std::fabs(o[1]) >= env[sd][b2] - bodyDepth;
          const double rr = std::hypot(o[0] - x, o[2] - (zlo + r));
          const bool inTyre = rr < r + clr && std::fabs(std::fabs(o[1]) - y) < w / 2 + clr;
          const bool inWell = rr < r + clr + margin;
          const int sgn = out[f] ? out[f] : (sky[0][f] >= sky[1][f] ? 1 : -1);
          const bool up = fn[f][2] * sgn > 0.3;
          if (!bodywork && inWell && !up) cleared[f] = 1, out[f] = 0, ++clearedN;
          else if (inTyre) ++touch;
        }
        wheels.push_back({{"wheel", std::string(a2 ? "rear" : "front") + (sd ? " right" : " left")}, {"cleared", clearedN}, {"touches", touch}});
      }
    }
  }
  const auto inRoom = [&](const V3& p) {
    for (const TyreRoom& t : rooms)
      if (std::hypot(p[0] - t.x, p[2] - t.zc) < t.r && std::fabs(std::fabs(p[1]) - t.y) < t.hw) return true;
    return false;
  };
  // the outer faces, each wound to face its sky
  std::vector<uint32_t> oidx;
  for (size_t f = 0; f < F; ++f) {
    if (!out[f]) continue;
    uint32_t a = mesh.idx[f * 3], b = mesh.idx[f * 3 + 1], c = mesh.idx[f * 3 + 2];
    if (out[f] < 0) std::swap(b, c);
    oidx.insert(oidx.end(), {a, b, c});
  }
  if (oidx.empty()) throw StepError("No outside found on this model: nothing to hollow.");
  lap("outer faces");
  // ---- 2. the wall's field
  const auto xform = openvdb::math::Transform::createLinearTransform(h);
  std::vector<openvdb::Vec3s> pts(mesh.vertexCount());
  for (size_t v = 0; v < pts.size(); ++v) pts[v] = openvdb::Vec3s(mesh.pos[v * 3], mesh.pos[v * 3 + 1], mesh.pos[v * 3 + 2]);
  std::vector<openvdb::Vec3I> tris(oidx.size() / 3);
  for (size_t f = 0; f < tris.size(); ++f) tris[f] = openvdb::Vec3I(oidx[f * 3], oidx[f * 3 + 1], oidx[f * 3 + 2]);
  double zhi = -INFINITY;
  for (size_t v = 0; v < mesh.vertexCount(); ++v) zhi = std::max(zhi, double(mesh.pos[v * 3 + 2]));
  const WallMap wmap(params, T, zlo, zhi);
  const float band = float((wmap.most + 3 * h) / h + 1);
  StopVdb stop;
  openvdb::FloatGrid::Ptr grid = openvdb::tools::meshToUnsignedDistanceField<openvdb::FloatGrid>(stop, *xform, pts, tris, {}, band);
  stopPoint();
  const MeshBVH bvh(mesh.pos, oidx);
  const float outsideV = float(band * h);
  // the rims: edges of the outer faces used by one of them only (an opening's edge)
  const RimTest rimOuter(mesh, oidx);
  const auto onRim = [&](const std::array<uint32_t, 3>& cn, const V3& q) { return rimOuter.on(mesh, cn, q); };
  // The outer faces round each corner, so a point nearest an edge or a corner (under a
  // sharp valley crease) is tested against every face meeting there, not only the one
  // the tree gave: behind any of them, square enough, it is wall.
  std::vector<std::vector<uint32_t>> facesAt(mesh.vertexCount());
  std::vector<V3> faceN(oidx.size() / 3);
  for (size_t f = 0; f < oidx.size() / 3; ++f) {
    const V3 a = P(oidx[f * 3]), b = P(oidx[f * 3 + 1]), c = P(oidx[f * 3 + 2]);
    faceN[f] = unit3(cross3({b[0] - a[0], b[1] - a[1], b[2] - a[2]}, {c[0] - a[0], c[1] - a[1], c[2] - a[2]}));
    for (int k = 0; k < 3; ++k) facesAt[oidx[f * 3 + k]].push_back(uint32_t(f));
  }
  const auto behindAny = [&](const std::array<uint32_t, 3>& cn, const V3& hitP, const V3& off, double dist) {
    // which corners the nearest point lies on (one: a corner; two: an edge)
    const V3 Q[3] = {P(cn[0]), P(cn[1]), P(cn[2])};
    const double tiny = 1e-6 * (1 + std::fabs(Q[0][0]) + std::fabs(Q[0][1]) + std::fabs(Q[0][2]));
    std::vector<uint32_t> at;
    for (int k = 0; k < 3; ++k) {
      const V3 d{hitP[0] - Q[k][0], hitP[1] - Q[k][1], hitP[2] - Q[k][2]};
      if (dot3(d, d) < tiny * tiny) at = {cn[k]};
    }
    if (at.empty())
      for (int k = 0; k < 3 && at.empty(); ++k) {
        const V3 ab{Q[(k + 1) % 3][0] - Q[k][0], Q[(k + 1) % 3][1] - Q[k][1], Q[(k + 1) % 3][2] - Q[k][2]};
        const V3 aq{hitP[0] - Q[k][0], hitP[1] - Q[k][1], hitP[2] - Q[k][2]};
        const double t = std::clamp(dot3(aq, ab) / std::max(1e-18, dot3(ab, ab)), 0.0, 1.0);
        const V3 e{aq[0] - ab[0] * t, aq[1] - ab[1] * t, aq[2] - ab[2] * t};
        if (dot3(e, e) < tiny * tiny) at = {cn[k], cn[(k + 1) % 3]};
      }
    if (at.empty()) return false;
    for (uint32_t f : facesAt[at[0]]) {
      if (at.size() == 2) {  // (an edge: the faces holding both its ends)
        bool both = false;
        for (int k = 0; k < 3; ++k) both |= oidx[f * 3 + k] == at[1];
        if (!both) continue;
      }
      const double al = dot3(off, faceN[f]);
      if (al < 0 && -al >= 0.7 * dist - 1e-9) return true;
    }
    return false;
  };
  {
    openvdb::tree::LeafManager<openvdb::FloatTree> leaves(grid->tree());
    eachLeaf(leaves, [&](openvdb::FloatTree::LeafNodeType& leaf) {
      for (auto it = leaf.beginValueOn(); it; ++it) {
        const openvdb::Vec3d w = xform->indexToWorld(it.getCoord());
        const V3 p{w.x(), w.y(), w.z()};
        const auto hit = bvh.closestPointToPoint(p, (wmap.most + 3 * h) * 1.5);
        if (!hit) {
          it.setValue(outsideV);
          continue;
        }
        const auto cn = bvh.corners(hit->face);
        const V3 a = P(cn[0]), b = P(cn[1]), c = P(cn[2]);
        const V3 n = unit3(cross3({b[0] - a[0], b[1] - a[1], b[2] - a[2]}, {c[0] - a[0], c[1] - a[1], c[2] - a[2]}));
        const V3 off{p[0] - hit->point[0], p[1] - hit->point[1], p[2] - hit->point[2]};
        const double dist = hit->distance, along = dot3(off, n);
        const double wallHere = wmap.varies() ? wmap.at(hit->point.data()) : T;
        // nearest to an opening's rim: the wall ends square to the face along it, the
        // field changing smoothly there (a sudden step would leave a stepped edge)
        if (onRim(cn, hit->point)) {
          const double lat = std::sqrt(std::max(0.0, dist * dist - along * along));
          if (along < 0 && !inRoom(p)) it.setValue(float(std::max(-along - wallHere, lat)));
          else it.setValue(float(dist));
          continue;
        }
        // behind the face, square to it: wall, as deep as the wall
        const bool behind = along < 0 && -along >= 0.7 * dist - 1e-9;
        if ((behind || (along < 0 && behindAny(cn, {hit->point[0], hit->point[1], hit->point[2]}, off, dist))) && !inRoom(p)) it.setValue(float(dist - wallHere));
        else it.setValue(float(dist));
      }
    });
  }
  std::vector<uint32_t> filmIdx;  // the film's faces, each wound to face its sky (the pull-back's target)
  // The model's own sheet (every face any sky reaches, both its sides) is wall
  // too: whatever the faces decided, nothing of the outside is lost or holed.
  {
    // (and every face near the outside, whatever sky it sees: a floor flange looking
    // only down at the ground is still the body; what lies deep inside is not)
    std::vector<openvdb::Vec3I> seen;
    {
      auto uacc = grid->getConstAccessor();
      for (size_t f = 0; f < F; ++f) {
        if (cleared[f]) continue;
        bool keep = std::max(sky[0][f], sky[1][f]) > 0;
        if (!keep) {
          const openvdb::Coord c = xform->worldToIndexCellCentered(openvdb::Vec3d(fc[f][0], fc[f][1], fc[f][2]));
          keep = uacc.isValueOn(c);  // within the wall's band of an outer face
        }
        if (!keep) continue;
        seen.push_back(openvdb::Vec3I(mesh.idx[f * 3], mesh.idx[f * 3 + 1], mesh.idx[f * 3 + 2]));
        const int sgn = out[f] ? out[f] : (sky[0][f] >= sky[1][f] ? 1 : -1);
        if (sgn > 0) filmIdx.insert(filmIdx.end(), {mesh.idx[f * 3], mesh.idx[f * 3 + 1], mesh.idx[f * 3 + 2]});
        else filmIdx.insert(filmIdx.end(), {mesh.idx[f * 3], mesh.idx[f * 3 + 2], mesh.idx[f * 3 + 1]});
      }
    }
    if (!seen.empty()) {
      auto film = openvdb::tools::meshToUnsignedDistanceField<openvdb::FloatGrid>(stop, *xform, pts, seen, {}, 3.0f);
      stopPoint();
      auto acc = grid->getAccessor();
      // (a full grid cell behind the sheet, so no thin film falls between the grid points
      // and the wall keeps its body; six tenths of one in front of it, so a panel gap
      // stays open and a trim edge is not thickened outwards)
      const float rIn = float(params.value("filmIn", 1.0) * h), rOut = float(params.value("filmR", 0.6) * h);
      std::vector<std::pair<openvdb::Coord, float>> band;
      for (auto it = film->cbeginValueOn(); it; ++it)
        if (*it < rIn) band.push_back({it.getCoord(), *it});
      std::vector<float> val(band.size());
      const MeshBVH filmBvh(mesh.pos, filmIdx.empty() ? oidx : filmIdx);
      parallelFor(size_t(0), band.size(), [&](size_t i) {
        const float d = band[i].second;
        if (d < rOut || rIn <= rOut) { val[i] = d - (rIn > rOut ? rIn : rOut); return; }
        // between the two: behind the sheet (inside its facing) keeps the full cell
        const openvdb::Vec3d w = xform->indexToWorld(band[i].first);
        const V3 p{w.x(), w.y(), w.z()};
        const auto hit = filmBvh.closestPointToPoint(p, 2 * rIn);
        bool behind = false;
        if (hit) {
          const auto cn = filmBvh.corners(hit->face);
          const V3 a = P(cn[0]), b = P(cn[1]), c = P(cn[2]);
          const V3 n = cross3({b[0] - a[0], b[1] - a[1], b[2] - a[2]}, {c[0] - a[0], c[1] - a[1], c[2] - a[2]});
          behind = dot3({p[0] - hit->point[0], p[1] - hit->point[1], p[2] - hit->point[2]}, n) < 0;
        }
        val[i] = d - (behind ? rIn : rOut);
      });
      for (size_t i = 0; i < band.size(); ++i) {
        const float v = val[i];
        const openvdb::Coord c = band[i].first;
        if (!acc.isValueOn(c) || v < acc.getValue(c)) acc.setValue(c, v);
      }
    }
  }
  // Nothing below the model's lowest point, nor, at the bottom, below its underside where it stands:
  // the body keeps its height over the track and its lower edges their line (a
  // floor's wall would otherwise grow down under it, a sill's below its edge).
  {
    double xl = INFINITY, yl = INFINITY, xh = -INFINITY, yh = -INFINITY;
    for (size_t v = 0; v < mesh.vertexCount(); ++v) xl = std::min(xl, double(mesh.pos[v * 3])), xh = std::max(xh, double(mesh.pos[v * 3])), yl = std::min(yl, double(mesh.pos[v * 3 + 1])), yh = std::max(yh, double(mesh.pos[v * 3 + 1]));
    const double cs = h;
    const int NX = int((xh - xl) / cs) + 3, NY = int((yh - yl) / cs) + 3;
    std::vector<float> low(size_t(NX) * NY, INFINITY);
    // the underside of every face the film keeps, sampled finer than a column
    for (size_t t = 0; t < filmIdx.size(); t += 3) {
      const V3 A = P(filmIdx[t]), B = P(filmIdx[t + 1]), C = P(filmIdx[t + 2]);
      const double L = std::max({std::hypot(B[0] - A[0], B[1] - A[1]), std::hypot(C[0] - A[0], C[1] - A[1]), std::hypot(C[0] - B[0], C[1] - B[1])});
      const int n = std::max(1, int(std::ceil(L / (0.5 * cs))));
      for (int i = 0; i <= n; ++i)
        for (int j = 0; j <= n - i; ++j) {
          const double u = double(i) / n, w = double(j) / n;
          const double x = A[0] + u * (B[0] - A[0]) + w * (C[0] - A[0]), y = A[1] + u * (B[1] - A[1]) + w * (C[1] - A[1]), z = A[2] + u * (B[2] - A[2]) + w * (C[2] - A[2]);
          const int cx = int((x - xl) / cs) + 1, cy = int((y - yl) / cs) + 1;
          float& l = low[size_t(cy) * NX + cx];
          l = std::min(l, float(z));
        }
    }
    // (a column with nothing of the body in it takes the lowest of its neighbours)
    std::vector<float> low2 = low;
    for (int cy = 1; cy < NY - 1; ++cy)
      for (int cx = 1; cx < NX - 1; ++cx) {
        float m = low[size_t(cy) * NX + cx];
        for (int dy = -1; dy <= 1; ++dy)
          for (int dx = -1; dx <= 1; ++dx) m = std::min(m, low[size_t(cy + dy) * NX + cx + dx]);
        low2[size_t(cy) * NX + cx] = m;
      }
    openvdb::tree::LeafManager<openvdb::FloatTree> leaves(grid->tree());
    eachLeaf(leaves, [&](openvdb::FloatTree::LeafNodeType& leaf) {
      for (auto it = leaf.beginValueOn(); it; ++it) {
        const openvdb::Vec3d w = xform->indexToWorld(it.getCoord());
        const int cx = int((w.x() - xl) / cs) + 1, cy = int((w.y() - yl) / cs) + 1;
        double floorZ = zlo;
        // (only at the bottom of the car: higher up, a panel with nothing under it, a
        // bonnet over an open underside, still has its wall going in, down)
        if (cx >= 0 && cy >= 0 && cx < NX && cy < NY && std::isfinite(low2[size_t(cy) * NX + cx]) && low2[size_t(cy) * NX + cx] < zlo + wmap.most + 2 * h) floorZ = std::max(zlo, double(low2[size_t(cy) * NX + cx]));
        if (w.z() < floorZ) it.setValue(std::max(*it, float(floorZ - w.z())));
      }
    });
  }
  grid->setGridClass(openvdb::GRID_LEVEL_SET);
  // ---- thin spots: notches and gaps in the wall narrower than the least wall
  // (along a seam between panels, where each panel's wall stops at its edge; a
  // thin lip) are closed from the inside: the wall shrink-wrapped by half the
  // least wall (grown, then taken back), and of what that adds only what lies
  // behind the outer skin is kept, so nothing changes outside.
  int closedVoxels = 0;
  const double least = params.value("closeThin", 0.0);  // (off unless asked: it takes three times as long)
  if (least > 0) {
    auto closed = grid->deepCopy();
    {
      openvdb::tools::LevelSetFilter<openvdb::FloatGrid, openvdb::FloatGrid::ValueConverter<float>::Type, StopVdb> filter(*closed, &stop);
      filter.offset(float(-least / 2));
      filter.offset(float(least / 2));
      stopPoint();
    }
    auto acc = grid->getAccessor();
    const auto cacc = closed->getConstAccessor();
    std::vector<openvdb::Coord> cand;
    for (auto it = closed->cbeginValueOn(); it; ++it)
      if (*it < 0 && *it < acc.getValue(it.getCoord()) - 1e-4f) cand.push_back(it.getCoord());
    std::vector<uint8_t> keep(cand.size(), 0);
    parallelFor(size_t(0), cand.size(), [&](size_t i) {
      const openvdb::Vec3d w = xform->indexToWorld(cand[i]);
      const V3 p{w.x(), w.y(), w.z()};
      if (p[2] < zlo) return;
      const auto hit = bvh.closestPointToPoint(p, T + least + 3 * h);
      if (!hit) return;
      const auto cn = bvh.corners(hit->face);
      const V3 a = P(cn[0]), b = P(cn[1]), c = P(cn[2]);
      const V3 n = unit3(cross3({b[0] - a[0], b[1] - a[1], b[2] - a[2]}, {c[0] - a[0], c[1] - a[1], c[2] - a[2]}));
      const V3 off{p[0] - hit->point[0], p[1] - hit->point[1], p[2] - hit->point[2]};
      // behind the outer skin (not in front of it), and not in a tyre's room
      if (dot3(off, n) < -0.25 * h && !inRoom(p)) keep[i] = 1;
    });
    for (size_t i = 0; i < cand.size(); ++i)
      if (keep[i]) acc.setValue(cand[i], cacc.getValue(cand[i])), ++closedVoxels;
  }
  lap("wall field");
  // ---- 3. one surface
  std::vector<openvdb::Vec3s> op;
  std::vector<openvdb::Vec3I> ot;
  std::vector<openvdb::Vec4I> oq;
  openvdb::tools::volumeToMesh(*grid, op, ot, oq, 0.0, 0.0);
  Mesh m;
  m.pos.reserve(op.size() * 3);
  for (const auto& p : op) m.pos.insert(m.pos.end(), {p.x(), p.y(), p.z()});
  for (const auto& q : oq) {
    if ((op[q[0]] - op[q[2]]).lengthSqr() <= (op[q[1]] - op[q[3]]).lengthSqr()) m.idx.insert(m.idx.end(), {q[0], q[1], q[2], q[0], q[2], q[3]});
    else m.idx.insert(m.idx.end(), {q[0], q[1], q[3], q[1], q[2], q[3]});
  }
  for (const auto& t : ot) m.idx.insert(m.idx.end(), {t[0], t[1], t[2]});
  if (m.idx.empty()) throw StepError("No wall came out: the model may be too small for this wall.");
  {
    double sv = 0;
    for (size_t f = 0; f < m.faceCount(); ++f) {
      const float *a = &m.pos[size_t(m.idx[f * 3]) * 3], *b = &m.pos[size_t(m.idx[f * 3 + 1]) * 3], *c = &m.pos[size_t(m.idx[f * 3 + 2]) * 3];
      sv += (double(a[0]) * (double(b[1]) * c[2] - double(b[2]) * c[1]) - double(a[1]) * (double(b[0]) * c[2] - double(b[2]) * c[0]) + double(a[2]) * (double(b[0]) * c[1] - double(b[1]) * c[0])) / 6;
    }
    if (sv < 0)
      for (size_t f = 0; f < m.faceCount(); ++f) std::swap(m.idx[f * 3 + 1], m.idx[f * 3 + 2]);
  }
  // (flat at the lowest point, not a grid step under it; corners that lay one above another
  // keep that order by a hair, so none land on the same spot)
  for (size_t v = 0; v < m.vertexCount(); ++v)
    if (m.pos[v * 3 + 2] < float(zlo)) m.pos[v * 3 + 2] = float(zlo + 1e-3 * (zlo - double(m.pos[v * 3 + 2])));
  lap("surface");
  // the outer corners (within a grid cell of the outer faces) back on the original,
  // unless a triangle would turn over
  int snapped = 0;
  const MeshBVH skin(mesh.pos, filmIdx.empty() ? oidx : filmIdx);
  const RimTest rimFilm(mesh, filmIdx.empty() ? oidx : filmIdx);
  {
    std::vector<V3> n0(m.faceCount());
    const auto normalOf = [&](size_t f) {
      const float *a = &m.pos[size_t(m.idx[f * 3]) * 3], *b = &m.pos[size_t(m.idx[f * 3 + 1]) * 3], *c = &m.pos[size_t(m.idx[f * 3 + 2]) * 3];
      return cross3({double(b[0]) - a[0], double(b[1]) - a[1], double(b[2]) - a[2]}, {double(c[0]) - a[0], double(c[1]) - a[1], double(c[2]) - a[2]});
    };
    for (size_t f = 0; f < n0.size(); ++f) n0[f] = normalOf(f);
    const std::vector<float> before = m.pos;
    std::vector<uint8_t> moved(m.vertexCount(), 0);
    // (only a corner facing the way the outer face does: the inside of a thin film,
    // facing the other way, stays put, so the film never collapses onto its sheet)
    std::vector<V3> vn(m.vertexCount(), V3{0, 0, 0});
    for (size_t f = 0; f < n0.size(); ++f)
      for (int k = 0; k < 3; ++k)
        for (int c = 0; c < 3; ++c) vn[m.idx[f * 3 + k]][c] += n0[f][c];
    parallelFor(size_t(0), m.vertexCount(), [&](size_t v) {
      const auto hit = skin.closestPointToPoint({m.pos[v * 3], m.pos[v * 3 + 1], m.pos[v * 3 + 2]}, 1.6 * h);
      if (!hit || hit->distance > 1.6 * h) return;
      // (nearest an opening's edge: left on the smooth surface, else neighbours going
      // some onto the face, some onto its edge, would leave teeth along every rim)
      const auto cn = skin.corners(hit->face);
      const V3 a = P(cn[0]), b = P(cn[1]), c = P(cn[2]);
      const V3 fnn = unit3(cross3({b[0] - a[0], b[1] - a[1], b[2] - a[2]}, {c[0] - a[0], c[1] - a[1], c[2] - a[2]}));
      if (rimFilm.on(mesh, cn, hit->point)) return;
      // (at the bottom edge, flattened onto the lowest point, a corner faces down: there
      // it goes back too if it stands proud of the face, so the sill keeps its line)
      const bool low = m.pos[v * 3 + 2] < zlo + 1.5 * h;
      const V3 off{m.pos[v * 3] - hit->point[0], m.pos[v * 3 + 1] - hit->point[1], m.pos[v * 3 + 2] - hit->point[2]};
      if (low) {
        if (dot3(off, fnn) <= 0) return;
        // back onto the face's plane, keeping its height
        const double t = dot3(off, fnn);
        for (int k = 0; k < 2; ++k) m.pos[v * 3 + k] = float(m.pos[v * 3 + k] - t * fnn[k]);
        moved[v] = 1;
        return;
      }
      // (a corner in front of the outer face always goes back: the outside is never proud;
      // one behind it only when it faces the same way, so a film keeps its inner side)
      if (dot3(off, fnn) < 0 && dot3(unit3(vn[v]), fnn) < 0.3) return;
      for (int k = 0; k < 3; ++k) m.pos[v * 3 + k] = float(hit->point[k]);
      moved[v] = 1;
    });
    for (int round = 0; round < 8; ++round) {
      stopPoint();
      int back = 0;
      for (size_t f = 0; f < n0.size(); ++f) {
        const V3 n = normalOf(f);
        if (dot3(n, n0[f]) > 0.2 * std::sqrt(dot3(n0[f], n0[f])) * std::sqrt(dot3(n, n))) continue;
        for (int k = 0; k < 3; ++k) {
          const uint32_t v = m.idx[f * 3 + k];
          if (!moved[v]) continue;
          for (int c = 0; c < 3; ++c) m.pos[size_t(v) * 3 + c] = before[size_t(v) * 3 + c];
          moved[v] = 0, ++back;
        }
      }
      if (!back) break;
    }
    // Teeth taken out: where neighbouring corners went different ways (some onto a
    // face, some left on the smooth surface, as along an opening's rim), each corner's
    // move becomes the average of its neighbours' a few rounds; such corners are no
    // longer counted as on the original, so no edge is split onto it there.
    {
      const size_t NV = m.vertexCount();
      std::vector<std::vector<uint32_t>> nb(NV);
      for (size_t f = 0; f < m.faceCount(); ++f)
        for (int k = 0; k < 3; ++k) {
          const uint32_t a2 = m.idx[f * 3 + k], b2 = m.idx[f * 3 + (k + 1) % 3];
          nb[a2].push_back(b2), nb[b2].push_back(a2);
        }
      std::vector<float> d(NV * 3);
      for (size_t i = 0; i < NV * 3; ++i) d[i] = m.pos[i] - before[i];
      const double tol = params.value("toothTolerance", 0.35) * h;
      std::vector<uint8_t> evened(NV, 0);
      for (int round = 0; round < int(params.value("toothRounds", 4)); ++round) {
        stopPoint();
        std::vector<float> nd = d;
        size_t changed = 0;
        for (size_t v = 0; v < NV; ++v) {
          if (nb[v].empty()) continue;
          double avg[3] = {0, 0, 0};
          for (uint32_t u : nb[v])
            for (int c = 0; c < 3; ++c) avg[c] += d[size_t(u) * 3 + c];
          for (double& x : avg) x /= double(nb[v].size());
          const double e = std::sqrt((d[v * 3] - avg[0]) * (d[v * 3] - avg[0]) + (d[v * 3 + 1] - avg[1]) * (d[v * 3 + 1] - avg[1]) + (d[v * 3 + 2] - avg[2]) * (d[v * 3 + 2] - avg[2]));
          if (e <= tol) continue;
          for (int c = 0; c < 3; ++c) nd[v * 3 + c] = float(avg[c]);
          evened[v] = 1, ++changed;
        }
        d.swap(nd);
        if (!changed) break;
      }
      for (size_t v = 0; v < NV; ++v)
        if (evened[v]) {
          for (int c = 0; c < 3; ++c) m.pos[v * 3 + c] = before[v * 3 + c] + d[v * 3 + c];
          moved[v] = 0;
        }
      size_t ev = 0;
      for (uint8_t x : evened) ev += x;
      counts["evened"] = ev;
    }
    for (uint8_t x : moved) snapped += x;
    // edges on the outside whose middles lie off the original split onto it
    const auto per = refineOntoSkin(m, moved, [&](const std::array<double, 3>& p, double r) { auto hit = skin.closestPointToPoint({p[0], p[1], p[2]}, r); if (hit && rimFilm.on(mesh, skin.corners(hit->face), hit->point)) hit.reset(); return hit; }, 1.6 * h, params.value("refineTolerance", 0.01), int(params.value("refineRounds", 3)));
    for (size_t r = 0; r < per.size(); ++r) counts["refined" + std::to_string(r)] = per[r];
  }
  lap("on the original");
  // fewer triangles where it is flat, moving the outside nothing more than a hair (as Wrap)
  const size_t beforeThin = m.faceCount();
  if (params.value("thin", true))
    thinTriangles(m, params.value("reduceTolerance", std::max(0.005, h * 0.08)), params.value("innerTolerance", 0.05 * T), [&](const std::array<double, 3>& p, double r) {
      const auto hit = skin.closestPointToPoint({p[0], p[1], p[2]}, r);
      return bool(hit && hit->distance <= r);
    }, -INFINITY);
  counts["beforeThin"] = beforeThin;
  lap("fewer triangles");
  // Nothing past the model's own extent: a corner the grid left outside the box the
  // model fits in (a sharp nose or tail, a coarse grid for a thick wall) stands proud by
  // definition; it goes back onto the model's surface where it is nearest.
  {
    const MeshBVH whole(mesh.pos, mesh.idx);
    double mlo[3] = {INFINITY, INFINITY, INFINITY}, mhi[3] = {-INFINITY, -INFINITY, -INFINITY};
    for (size_t v = 0; v < mesh.vertexCount(); ++v)
      for (int k = 0; k < 3; ++k) mlo[k] = std::min(mlo[k], double(mesh.pos[v * 3 + k])), mhi[k] = std::max(mhi[k], double(mesh.pos[v * 3 + k]));
    for (size_t v = 0; v < m.vertexCount(); ++v) {
      float* q = &m.pos[v * 3];
      bool out = false;
      for (int k = 0; k < 3; ++k) out = out || q[k] < mlo[k] - 1e-3 || q[k] > mhi[k] + 1e-3;
      if (!out) continue;
      const auto hit = whole.closestPointToPoint({q[0], q[1], q[2]}, INFINITY);
      if (!hit) continue;
      for (int k = 0; k < 3; ++k) q[k] = float(std::clamp(hit->point[k], mlo[k], mhi[k]));
    }
  }
  // crumbs: loose pieces of less than half a percent of the volume, dropped and counted
  int crumbs = 0;
  nlohmann::json loose = nlohmann::json::array();
  {
    const size_t NF = m.faceCount();
    const EdgePairs ep = pairEdges(m.idx, m.vertexCount(), &m.pos);
    std::vector<int32_t> part(NF, -1);
    std::vector<double> vol;
    for (size_t f0 = 0; f0 < NF; ++f0) {
      if (part[f0] >= 0) continue;
      const int id = int(vol.size());
      vol.push_back(0);
      std::vector<uint32_t> st{uint32_t(f0)};
      part[f0] = id;
      while (!st.empty()) {
        const uint32_t f = st.back();
        st.pop_back();
        const float *a = &m.pos[size_t(m.idx[f * 3]) * 3], *b = &m.pos[size_t(m.idx[f * 3 + 1]) * 3], *c = &m.pos[size_t(m.idx[f * 3 + 2]) * 3];
        vol[id] += (double(a[0]) * (double(b[1]) * c[2] - double(b[2]) * c[1]) - double(a[1]) * (double(b[0]) * c[2] - double(b[2]) * c[0]) + double(a[2]) * (double(b[0]) * c[1] - double(b[1]) * c[0])) / 6;
        for (int e = 0; e < 3; ++e) {
          const int32_t tw = ep.twins[f * 3 + e];
          if (tw >= 0 && part[tw / 3] < 0) part[tw / 3] = id, st.push_back(uint32_t(tw / 3));
        }
      }
    }
    double total = 0;
    for (double v : vol) total += std::max(0.0, v);
    // The body is the biggest piece; anything not joined to it is left out (crumbs
    // counted, bigger loose pieces listed), as Wrap does.
    std::vector<uint8_t> keepP(vol.size(), 0);
    size_t big = 0;
    for (size_t i = 1; i < vol.size(); ++i)
      if (vol[i] > vol[big]) big = i;
    if (!vol.empty()) keepP[big] = 1;
    for (size_t i = 0; i < vol.size(); ++i) {
      if (keepP[i]) continue;
      if (vol[i] >= 0.005 * total) loose.push_back(std::round(vol[i] * 100) / 100);
      else ++crumbs;
    }
    std::vector<uint32_t> idx2;
    for (size_t f = 0; f < NF; ++f)
      if (keepP[part[f]]) idx2.insert(idx2.end(), {m.idx[f * 3], m.idx[f * 3 + 1], m.idx[f * 3 + 2]});
    m.idx.swap(idx2);
    const Compacted cm = compact(m.pos, m.idx);
    m = cm.mesh;
  }
  StepOut o;
  o.mesh = std::move(m);
  o.info = {{"method", "scan"}, {"wall", T}, {"cell", h}, {"outerFaces", oidx.size() / 3}, {"innerFaces", inner}, {"snapped", snapped}, {"crumbs", crumbs}, {"loose", loose}, {"thinClosed", closedVoxels}, {"wheels", wheels}, {"times", times}, {"counts", counts}};
  return o;
}

}  // namespace anvil
