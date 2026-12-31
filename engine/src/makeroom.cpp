// Make room (Chassis > Clearance, a step): the inside of the body taken away where the chassis needs it.
//
// The tool is all that lies within the gap of the chassis (clearance.h: tyres, guide, deck or its file),
// less all that lies within the thinnest wall of the surface you see. So the outside stays as it is to
// the last bit, and behind it there is always wall enough. What is left of the material inside, a rib or
// the web between two rooms, goes when it would be thinner than that wall.
//
// What you see: every surface that open air level with the car or above it reaches, with the wheels in
// their arches. The inside: what is looked into from below, with something you see on its other side; and
// the lower edge of a standing wall. All else counts as seen, so when in doubt nothing is taken.
//
// params: as "clearance", and minWall. info: removed (cubic mm), loose (pieces that hung on to what went, as the model's own
// axle ends; warnings says it in words), gone (the chassis's file is not kept here).
#include <algorithm>
#include <array>
#include <cmath>
#include <cstring>
#include <unordered_map>
#include <vector>

#include <manifold/manifold.h>

#include "clearance.h"
#include "intersect.h"
#include "mastergrid.h"
#include "rays.h"
#include "shellgrid.h"
#include "steps.h"
#include "stopjob.h"
#include "workbody.h"

namespace anvil {
namespace {

using namespace chassis;
using manifold::Manifold;
using master::Field;
using master::Grid;

// ------------------------------------------------------------ what you see

std::vector<P3> sphere(int n, double from, double to) {
  std::vector<P3> out;
  for (int i = 0; i < n; ++i) {
    const double z = from + (to - from) * (i + 0.5) / n, r = std::sqrt(std::max(0.0, 1 - z * z)), a = i * 2.399963229728653;
    out.push_back({r * std::cos(a), r * std::sin(a), z});
  }
  return out;
}

bool meetsTyre(const Shape& t, const P3& o, const P3& d) {
  double from = 0, to = 1e30;
  if (std::fabs(d[1]) < 1e-12) {
    if (std::fabs(o[1] - t.y) >= t.half) return false;
  } else {
    const double a = (t.y - t.half - o[1]) / d[1], b = (t.y + t.half - o[1]) / d[1];
    from = std::max(from, std::min(a, b)), to = std::min(to, std::max(a, b));
  }
  const double x = o[0] - t.x, z = o[2] - t.z, a = d[0] * d[0] + d[2] * d[2], b = x * d[0] + z * d[2], c = x * x + z * z - t.r * t.r;
  if (a < 1e-12) return c < 0 && from < to;
  const double q = b * b - a * c;
  if (q <= 0) return false;
  return std::max(from, (-b - std::sqrt(q)) / a) < std::min(to, (-b + std::sqrt(q)) / a);
}

struct Look {
  const RayCaster& cast;
  const Chassis& c;
  double far;    // how thick a wall can be (6% of the car)
  double usual;  // how thick it mostly is
  std::vector<P3> sky = sphere(48, -0.1, 1), ground = sphere(24, -1, -0.15);
  static P3 off(const P3& p, const P3& n, double d) { return plus(p, n, d); }
  // How much of the open air level with this place or above it can be seen from it. Air that is only reached by looking
  // through the car, in under the roof and out by a window, does not count: that is the inside, looked at from outside.
  double seen(const P3& p, const P3& n) const {
    const P3 q = off(p, n, 2e-3);
    int way = 0, open = 0;
    for (const P3& d : sky) {
      if (dot(d, n) < 0.1) continue;
      ++way;
      if (cast.anyHit(q, d)) continue;
      bool shut = false;
      for (const Shape& s : c.shapes) shut = shut || (s.kind == Shape::kTyre && meetsTyre(s, q, d));
      if (shut) continue;
      int under = 0;
      for (double way : {0.7, 1.7, 3.4}) under += cast.anyHit(plus(q, d, way * far), {0, 0, 1});
      open += under < 2;
    }
    // (of a face that looks down only a sliver of all that is in sight at all: that counts for little)
    return double(open) / std::max(way, int(sky.size()) / 3);
  }
  bool below(const P3& p, const P3& n) const {
    const P3 q = off(p, n, 2e-3);
    int open = 0;
    for (const P3& d : ground)
      if (dot(d, n) > 0.05 && !cast.anyHit(q, d) && ++open > 1) return true;
    return false;
  }
  bool inside(const P3& p, const P3& n) const {
    if (!below(p, n)) return false;
    const double mine = seen(p, n);
    // (the underside of a lip that can be seen at all from the side is outside; an inner side may be looked at through a window)
    if (mine > (n[2] < -0.2 ? 0.15 : 0.4)) return false;
    const P3 in{-n[0], -n[1], -n[2]};
    const RayCaster::Hit h = cast.firstHit(off(p, in, 2e-3), in);
    if (h.face >= 0 && h.t < far) {
      const double other = seen(off(p, in, h.t + 2e-3), in);
      if ((other > 0.08 && other > 2.5 * mine) || other > mine + 0.2) return true;
    }
    if (mine >= 0.1) return false;
    if (n[2] > -0.5) return true;
    // Facing down: the lower edge of a wall that stands on it, or the underside of a floor?
    // (A wall is no wider than walls are here and stands higher than a floor is thick, or has something you see on one side
    // of it and not on the other. At the corner of a floor both sides are seen.)
    double wide = 1e30;
    P3 across{};
    double ahead = 0, back = 0;
    const P3 q = off(p, in, 0.01);
    for (int k = 0; k < 4; ++k) {
      const double a = k * 0.7853981633974483;
      const P3 d{std::cos(a), std::sin(a), 0};
      const double u = cast.first(q, d), v = cast.first(q, {-d[0], -d[1], 0});
      if (u + v < wide) wide = u + v, across = d, ahead = u, back = v;
    }
    // (how high it stands is measured from its middle, and leaning either way as walls do)
    double high = 0;
    for (double lean : {-0.5, 0.0, 0.5}) {
      const P3 up = plus(in, across, lean);
      high = std::max(high, cast.first(plus(q, across, (ahead - back) / 2), {up[0] / std::sqrt(dot(up, up)), up[1] / std::sqrt(dot(up, up)), up[2] / std::sqrt(dot(up, up))}));
    }
    if (!(wide > 0) || !(high > wide)) return false;
    if (wide < 2.5 * usual && high > 2.5 * usual) return true;
    const P3 other{-across[0], -across[1], 0};
    const double one = seen(off(q, across, ahead), across), two = seen(off(q, other, back), other);
    return std::max(one, two) > 0.05 && std::min(one, two) < 0.4 * std::max(one, two);
  }
};

// The surface you see near the room, as a mesh of its own.
Mesh seenNear(const Mesh& body, const std::vector<uint8_t>& wheels, const Chassis& c, const Box& where, double reach, double usual, bool& anyInside) {
  const RayCaster cast(body.pos, body.idx);
  const Bounds bb = boundsOf(body.pos);
  const Look look{cast, c, 0.06 * std::max({bb.size[0], bb.size[1], bb.size[2]}), usual};
  const std::vector<uint32_t> near = facesNear(body, std::vector<uint8_t>(body.faceCount(), 0), where, reach);
  // (small triangles side by side that face the same way are looked at once)
  struct Place {
    P3 at{0, 0, 0}, n{0, 0, 0};
    double area = 0;
    std::vector<uint32_t> faces;
    P3 one{};
    uint8_t in = 0;
  };
  std::vector<Place> places;
  std::unordered_map<uint64_t, uint32_t> find;
  constexpr double kSize = 0.5;
  for (uint32_t f : near) {
    const FaceFrame fr = faceFrame(body.pos, body.idx, f);
    if (!fr.hasNormal) continue;
    const Tri t = triOf(body, f);
    double wide = 0;
    for (const P3& p : t.p) wide = std::max(wide, pointTri(p, {{fr.centre, fr.centre, fr.centre}}));
    uint32_t id = uint32_t(places.size());
    if (wide < kSize) {
      uint64_t key = 0;
      for (int k = 0; k < 3; ++k) key = key << 16 | (uint64_t(int64_t(std::floor(fr.centre[k] / kSize)) + 32768) & 0xffff);
      for (int k = 0; k < 3; ++k) key = key << 3 | uint64_t(int(std::lround(fr.normal[k] * 2)) + 2);
      id = find.try_emplace(key, id).first->second;
    }
    if (id == places.size()) places.emplace_back();
    Place& p = places[id];
    if (fr.area > p.area) p.one = fr.centre, p.n = fr.normal, p.area = fr.area;
    p.faces.push_back(f);
  }
  parallelFor(size_t(0), places.size(), [&](size_t i) {
    Place& p = places[i];
    if (wheels[p.faces[0]]) return;
    p.in = look.inside(p.one, p.n);
    if (!p.in || p.faces.size() > 1) return;
    // (a large triangle: near its corners too)
    const Tri t = triOf(body, p.faces[0]);
    if (p.area < 2) return;
    for (const P3& q : t.p) p.in = p.in && look.inside(plus(q, less(p.one, q), 0.15), p.n);
  });
  std::vector<int8_t> in(body.faceCount(), -1);  // -1: not looked at, -2: has no size
  for (uint32_t f : near) in[f] = -2;
  for (const Place& p : places)
    for (uint32_t f : p.faces) in[f] = int8_t(p.in);
  // One small patch that differs from all round it was looked at in an odd place: it goes with the rest.
  const auto twins = pairEdges(body.idx, body.vertexCount(), &body.pos).twins;
  std::vector<uint8_t> done(body.faceCount(), 0);
  for (uint32_t f0 : near) {
    if (done[f0] || in[f0] < 0) continue;
    std::vector<uint32_t> patch{f0};
    done[f0] = 1;
    double area = 0;
    bool other = false, open = false;
    for (size_t i = 0; i < patch.size(); ++i) {
      const uint32_t f = patch[i];
      area += faceFrame(body.pos, body.idx, f).area;
      for (int e = 0; e < 3; ++e) {
        const int t = twins[f * 3 + e];
        if (t < 0 || in[t / 3] < 0) {
          open = open || t < 0 || in[t / 3] == -1;
          continue;
        }
        const uint32_t g = uint32_t(t / 3);
        if (in[g] != in[f0]) other = true;
        else if (!done[g]) done[g] = 1, patch.push_back(g);
      }
    }
    if (other && !open && area < 0.7)
      for (uint32_t f : patch) in[f] = int8_t(1 - in[f]);
  }
  std::vector<uint32_t> keep;
  anyInside = false;
  for (size_t f = 0; f < in.size(); ++f)
    if (in[f] > 0) anyInside = true;
    else if (in[f] == 0) keep.insert(keep.end(), {body.idx[f * 3], body.idx[f * 3 + 1], body.idx[f * 3 + 2]});
  return compact(body.pos, keep).mesh;
}

// ------------------------------------------------------------ the room, a block at a time

/** What of a mesh comes within reach of a box: large triangles cut off round it, as every place on them costs time. */
Mesh partOf(const Mesh& m, const std::vector<uint32_t>& faces, const Box& box, double reach) {
  Box all = box;
  for (int k = 0; k < 3; ++k) all.lo[k] -= reach, all.hi[k] += reach;
  Mesh out;
  std::unordered_map<uint32_t, uint32_t> number;
  const auto put = [&](const P3& p) {
    for (double v : p) out.pos.push_back(float(v));
    return uint32_t(out.pos.size() / 3 - 1);
  };
  std::vector<P3> now, next;
  for (uint32_t f : faces) {
    const Tri t = triOf(m, f);
    const Box b = boxOf(t);
    if (!b.meets(all, 0)) continue;
    bool within = true;
    for (int k = 0; k < 3; ++k) within = within && b.lo[k] >= all.lo[k] && b.hi[k] <= all.hi[k];
    if (within) {
      for (int k = 0; k < 3; ++k) {
        const auto [it, fresh] = number.try_emplace(m.idx[size_t(f) * 3 + k], uint32_t(out.pos.size() / 3));
        if (fresh) put(t.p[k]);
        out.idx.push_back(it->second);
      }
      continue;
    }
    now.assign(t.p, t.p + 3);
    for (int side = 0; side < 6 && !now.empty(); ++side) {
      const int k = side / 2;
      const double at = side % 2 ? all.hi[k] : all.lo[k], way = side % 2 ? -1 : 1;
      next.clear();
      for (size_t i = 0; i < now.size(); ++i) {
        const P3 &p = now[i], &q = now[(i + 1) % now.size()];
        const double u = way * (p[k] - at), v = way * (q[k] - at);
        if (u >= 0) next.push_back(p);
        if ((u >= 0) != (v >= 0)) next.push_back(plus(p, less(q, p), u / (u - v)));
      }
      now.swap(next);
    }
    if (now.size() < 3) continue;
    const uint32_t first = put(now[0]);
    for (size_t i = 1; i < now.size(); ++i) put(now[i]);
    for (uint32_t i = 1; i + 1 < now.size(); ++i) out.idx.insert(out.idx.end(), {first, first + i, first + i + 1});
  }
  return out;
}

/** Which grid points lie in the material: every upright line is followed through the closed solid. */
std::vector<uint8_t> materialOf(const Grid& g, const Mesh& solid, const std::vector<uint32_t>& faces) {
  // (the lines stand a hair beside the grid's, so none runs along an edge)
  const double ox = g.o.x + g.h * 1.37e-4, oy = g.o.y + g.h * 2.11e-4;
  std::vector<std::vector<std::pair<float, int8_t>>> cross(size_t(g.X) * g.Y);
  for (uint32_t f : faces) {
    const Tri t = triOf(solid, f);
    const Box b = boxOf(t);
    const int x0 = std::max(0, int(std::ceil((b.lo[0] - ox) / g.h))), x1 = std::min(g.X - 1, int(std::floor((b.hi[0] - ox) / g.h)));
    const int y0 = std::max(0, int(std::ceil((b.lo[1] - oy) / g.h))), y1 = std::min(g.Y - 1, int(std::floor((b.hi[1] - oy) / g.h)));
    if (x0 > x1 || y0 > y1) continue;
    const P3 n = chassis::cross(less(t.p[1], t.p[0]), less(t.p[2], t.p[0]));
    if (n[2] == 0) continue;
    // (an edge gives the same answer from both its triangles)
    const auto side = [](const P3& a, const P3& b, double x, double y) {
      const bool swap = a[0] != b[0] ? a[0] > b[0] : a[1] > b[1];
      const P3 &p = swap ? b : a, &q = swap ? a : b;
      const double s = (q[0] - p[0]) * (y - p[1]) - (q[1] - p[1]) * (x - p[0]);
      return swap ? -s : s;
    };
    for (int x = x0; x <= x1; ++x)
      for (int y = y0; y <= y1; ++y) {
        const double px = ox + x * g.h, py = oy + y * g.h, a = side(t.p[0], t.p[1], px, py), b2 = side(t.p[1], t.p[2], px, py), c = side(t.p[2], t.p[0], px, py);
        if (!((a > 0 && b2 > 0 && c > 0) || (a < 0 && b2 < 0 && c < 0))) continue;
        const double z = t.p[0][2] - (n[0] * (px - t.p[0][0]) + n[1] * (py - t.p[0][1])) / n[2];
        cross[size_t(x) * g.Y + y].push_back({float((z - g.o.z) / g.h), int8_t(n[2] < 0 ? 1 : -1)});
      }
  }
  std::vector<uint8_t> in(g.size(), 0);
  parallelFor(size_t(0), cross.size(), [&](size_t c) {
    auto& l = cross[c];
    std::sort(l.begin(), l.end(), [](const auto& a, const auto& b) { return a.first < b.first; });
    int deep = 0;
    for (size_t i = 0; i + 1 < l.size(); ++i) {
      deep += l[i].second;
      if (deep <= 0) continue;
      const int from = std::max(0, int(std::ceil(l[i].first))), to = std::min(g.Z - 1, int(std::floor(l[i + 1].first)));
      for (int z = from; z <= to; ++z) in[c * g.Z + z] = 1;
    }
  });
  return in;
}

/** What a grid point of the file's surroundings has around it: above 0 within `gap` of the file, or in it. */
Field aroundFile(const Grid& g, const Placed& file, const Mesh& near, double gap) {
  Field f = master::distances(g, near, gap + 2 * g.h);
  for (float& v : f) v = float(gap - v);
  // Points further off are in it or out of it, a whole patch of them together.
  std::vector<uint8_t> done(g.size(), 0);
  std::vector<uint32_t> todo;
  const size_t dx = size_t(g.Y) * g.Z, dy = g.Z;
  for (size_t s = 0; s < f.size(); ++s) {
    if (done[s] || f[s] > 0) continue;
    todo.assign(1, uint32_t(s)), done[s] = 1;
    size_t far = s;
    for (size_t i = 0; i < todo.size(); ++i) {
      const size_t c = todo[i];
      if (f[c] < f[far]) far = c;
      const size_t z = c % g.Z, y = c / g.Z % g.Y, x = c / dx;
      const auto go = [&](bool there, size_t n) {
        if (there && !done[n] && f[n] <= 0) done[n] = 1, todo.push_back(uint32_t(n));
      };
      go(z > 0, c - 1), go(z + 1 < size_t(g.Z), c + 1), go(y > 0, c - dy), go(y + 1 < size_t(g.Y), c + dy), go(x > 0, c - dx), go(x + 1 < size_t(g.X), c + dx);
    }
    const master::Vec p = g.point(int(far / dx), int(far / g.Z % g.Y), int(far % g.Z));
    if (file.inside({p.x, p.y, p.z}))
      for (uint32_t c : todo) f[c] = float(g.h);
  }
  return f;
}

/** Of what is in, all that is thinner than 2 * r. */
std::vector<uint8_t> thinIn(const Grid& g, const std::vector<uint8_t>& in, double r) {
  const shellgrid::Grid s{{g.o.x, g.o.y, g.o.z}, g.h, g.Z, g.Y, g.X, size_t(g.Z) * g.Y, g.size()};
  const std::vector<float> deep = shellgrid::distanceTo([&](size_t i) { return !in[i]; }, s);
  const float cells = float(r / g.h);
  const std::vector<float> from = shellgrid::distanceTo([&](size_t i) { return deep[i] >= cells; }, s);
  std::vector<uint8_t> out(g.size());
  for (size_t i = 0; i < out.size(); ++i) out[i] = in[i] && from[i] > cells;
  return out;
}

/** The triangles of a mesh by the upright shafts of the blocks they come within reach of. */
std::vector<std::vector<uint32_t>> shaftsOf(const Mesh& m, const P3& from, double size, int nx, int ny, double reach) {
  std::vector<std::vector<uint32_t>> out(size_t(nx) * ny);
  for (size_t f = 0; f < m.faceCount(); ++f) {
    const Box b = boxOf(triOf(m, f));
    const int x0 = std::max(0, int(std::floor((b.lo[0] - reach - from[0]) / size))), x1 = std::min(nx - 1, int(std::floor((b.hi[0] + reach - from[0]) / size)));
    const int y0 = std::max(0, int(std::floor((b.lo[1] - reach - from[1]) / size))), y1 = std::min(ny - 1, int(std::floor((b.hi[1] + reach - from[1]) / size)));
    for (int x = x0; x <= x1; ++x)
      for (int y = y0; y <= y1; ++y) out[size_t(x) * ny + y].push_back(uint32_t(f));
  }
  return out;
}

Manifold solidOf(const Mesh& m) {
  manifold::MeshGL64 gl;
  gl.numProp = 3;
  gl.vertProperties.assign(m.pos.begin(), m.pos.end());
  gl.triVerts.assign(m.idx.begin(), m.idx.end());
  return Manifold(gl);
}
Mesh meshOf(const Manifold& m) {
  const manifold::MeshGL64 gl = m.GetMeshGL64();
  Mesh out;
  out.pos.reserve(gl.NumVert() * 3);
  for (size_t v = 0; v < gl.NumVert(); ++v)
    for (int k = 0; k < 3; ++k) out.pos.push_back(float(gl.vertProperties[v * gl.numProp + k]));
  out.idx.assign(gl.triVerts.begin(), gl.triVerts.end());
  return out;
}
double volumeOf(const Mesh& m) {
  double v = 0;
  for (size_t f = 0; f < m.faceCount(); ++f) {
    const Tri t = triOf(m, f);
    v += dot(t.p[0], chassis::cross(t.p[1], t.p[2])) / 6;
  }
  return v;
}

}  // namespace

StepOut applyMakeRoom(const Mesh& mesh, const nlohmann::json& params, const Tape& tape) {
  const Stoppable yes;
  const Chassis c = chassisOf(params);
  if (c.gone) return {mesh, {{"gone", true}}};
  const double thinnest = params.value("minWall", 0.6);
  if (!(thinnest > 0)) throw StepError("Enter the thinnest wall.");
  const StepOut nothing{mesh, {{"removed", 0}}};
  const Bounds bb = boundsOf(mesh.pos);
  // The room goes a hair further than the gap, and the wall behind what you see is kept a hair thicker, by what the grid can be off.
  // (With next to no gap a sharp edge of the chassis would get lost between the points of the grid.)
  const double h = std::clamp(std::max({bb.size[0], bb.size[1], bb.size[2]}) / 1000, 0.12, 0.2), gap = std::max(c.gap + 0.5 * h, 1.25 * h), wall = thinnest + 0.4 * h, thin = thinnest / 2 + 0.5 * h;
  Box room;
  for (const Shape& s : c.shapes) room.add(s.box(bb.min[2] - 1));
  if (c.file) room.add(c.file->tree.box());
  // (as far beside it as something can be left too thin)
  const double beside = gap + 2 * thin + 3 * h;
  for (int k = 0; k < 3; ++k) room.lo[k] = std::max(room.lo[k] - beside, bb.min[k] - 3 * h), room.hi[k] = std::min(room.hi[k] + beside, bb.max[k] + 3 * h);
  for (int k = 0; k < 3; ++k)
    if (!(room.hi[k] > room.lo[k])) return nothing;

  const work::Body body = work::bodyOf(mesh);
  if (!body.ok()) throw StepError(body.why);
  if (!body.pieces.empty() && std::all_of(body.pieces.begin(), body.pieces.end(), [](const work::Piece& p) { return p.kind == work::Kind::Skin; }))
    return {mesh, {{"removed", 0}, {"why", "skin"}}};
  // A solid model has no inside: room would have to come out of the middle of it, with whatever walls are left. (A wall of a
  // hollow body is at most a hundredth or two of the car's length.)
  const double full = body.solid.Volume(), usual = 2 * full / std::max(1e-9, body.solid.SurfaceArea());
  if (usual > 0.022 * std::max({bb.size[0], bb.size[1], bb.size[2]}) && full > 0.15 * bb.size[0] * bb.size[1] * bb.size[2]) return {mesh, {{"removed", 0}, {"why", "solid"}}};
  const std::vector<uint8_t> wheels = ownWheels(Loose(mesh), c);
  // (triangles the wrong way round, turned as they are in the solid: which way a surface faces counts here)
  Mesh right;
  if (std::find(body.flipped.begin(), body.flipped.end(), 1) != body.flipped.end()) {
    right = mesh;
    for (size_t f = 0; f < body.flipped.size(); ++f)
      if (body.flipped[f]) std::swap(right.idx[f * 3 + 1], right.idx[f * 3 + 2]);
  }
  bool anyInside = false;
  const Mesh seen = seenNear(right.idx.empty() ? mesh : right, wheels, c, room, wall + 2 * h, usual, anyInside);
  if (!anyInside) return {mesh, {{"removed", 0}, {"why", "shut"}}};
  stopPoint();
  const Mesh solid = meshOf(body.solid);

  const int N = 80, pad = int(std::ceil(2 * thin / h)) + 5;
  int from[3], many[3];
  for (int k = 0; k < 3; ++k) from[k] = int(std::floor(room.lo[k] / h)), many[k] = (int(std::ceil(room.hi[k] / h)) - from[k]) / N + 1;
  const P3 corner{from[0] * h, from[1] * h, from[2] * h};
  const double beyond = (pad + 2) * h + std::max(wall, gap) + 2 * h;
  const auto solids = shaftsOf(solid, corner, N * h, many[0], many[1], beyond), skins = shaftsOf(seen, corner, N * h, many[0], many[1], beyond);
  const auto files = c.file ? shaftsOf(c.file->mesh, corner, N * h, many[0], many[1], beyond) : std::vector<std::vector<uint32_t>>(solids.size());
  std::vector<Manifold> rooms(size_t(many[0]) * many[1] * many[2]);
  parallelFor(size_t(0), rooms.size(), [&](size_t number) {
    stopPoint();
    const int bz = int(number % many[2]), by = int(number / many[2] % many[1]), bx = int(number / many[2] / many[1]);
    const size_t shaft = size_t(bx) * many[1] + by;
    if (solids[shaft].empty()) return;
    const int at[3] = {from[0] + bx * N, from[1] + by * N, from[2] + bz * N};
    Box block;
    for (int k = 0; k < 3; ++k) block.lo[k] = at[k] * h, block.hi[k] = (at[k] + N) * h;
    // Is any of the chassis near this block, and any of the body?
    const P3 mid = plus(block.lo, less(block.hi, block.lo), 0.5);
    const double half = std::sqrt(3.0) * N * h / 2 + gap + 2 * thin;
    bool near = c.file && (c.file->tree.nearest(mid, half).d < half || c.file->inside(mid));
    for (const Shape& s : c.shapes) near = near || s.at(mid) < half;
    if (!near) return;
    // Only where they meet: cells of four points that hold material and have the chassis near.
    const auto gridOf = [&](const int* lo, const int* n, int more) {
      Grid g;
      g.h = h, g.o = {(lo[0] - more) * h, (lo[1] - more) * h, (lo[2] - more) * h}, g.X = n[0] + 2 * more + 1, g.Y = n[1] + 2 * more + 1, g.Z = n[2] + 2 * more + 1;
      return g;
    };
    int own[3] = {at[0], at[1], at[2]}, size[3] = {N, N, N};
    {
      constexpr int kCell = 4;
      const int web = int(std::ceil(2 * thin / h)) + 2, more = (web / kCell + 1) * kCell, side = (N + 2 * more) / kCell;
      const Grid g = gridOf(own, size, more);
      const std::vector<uint8_t> in = materialOf(g, solid, solids[shaft]);
      std::vector<uint8_t> meet(size_t(side) * side * side, 0);
      const double reach = std::sqrt(3.0) * kCell * h / 2 + gap;
      parallelFor(size_t(0), meet.size(), [&](size_t i) {
        const int q[3] = {int(i / side / side) * kCell, int(i / side % side) * kCell, int(i % side) * kCell};
        bool some = false;
        for (int x = q[0]; x <= q[0] + kCell && !some; ++x)
          for (int y = q[1]; y <= q[1] + kCell && !some; ++y)
            for (int z = q[2]; z <= q[2] + kCell && !some; ++z) some = in[g.at(x, y, z)];
        if (!some) return;
        const P3 m{g.o.x + (q[0] + 0.5 * kCell) * h, g.o.y + (q[1] + 0.5 * kCell) * h, g.o.z + (q[2] + 0.5 * kCell) * h};
        some = c.file && (c.file->tree.nearest(m, reach).d < reach || c.file->inside(m));
        for (const Shape& s : c.shapes) some = some || s.at(m) < reach;
        meet[i] = some;
      });
      // (and as far beside them as what is left can be too thin)
      int lo[3] = {N, N, N}, hi[3] = {-1, -1, -1};
      for (size_t i = 0; i < meet.size(); ++i) {
        if (!meet[i]) continue;
        const int q[3] = {int(i / side / side) * kCell - more, int(i / side % side) * kCell - more, int(i % side) * kCell - more};
        for (int k = 0; k < 3; ++k) lo[k] = std::min(lo[k], q[k] - web), hi[k] = std::max(hi[k], q[k] + kCell + web);
      }
      for (int k = 0; k < 3; ++k) {
        lo[k] = std::max(0, lo[k]), hi[k] = std::min(N, hi[k]);
        if (hi[k] <= lo[k]) return;
        own[k] += lo[k], size[k] = hi[k] - lo[k];
      }
    }
    // (round that as far as a thin web can reach, but not further out of the material than the room has to)
    int front[3];
    Grid g = gridOf(own, size, pad);
    std::vector<uint8_t> in = materialOf(g, solid, solids[shaft]);
    {
      int lo[3] = {g.X, g.Y, g.Z}, hi[3] = {-1, -1, -1};
      for (int x = 0; x < g.X; ++x)
        for (int y = 0; y < g.Y; ++y)
          for (int z = 0; z < g.Z; ++z)
            if (in[g.at(x, y, z)]) lo[0] = std::min(lo[0], x), hi[0] = std::max(hi[0], x), lo[1] = std::min(lo[1], y), hi[1] = std::max(hi[1], y), lo[2] = std::min(lo[2], z), hi[2] = std::max(hi[2], z);
      if (hi[0] < 0) return;
      Grid s = g;
      const int most[3] = {g.X - 1, g.Y - 1, g.Z - 1};
      for (int k = 0; k < 3; ++k) lo[k] = std::max(0, lo[k] - 5), hi[k] = std::min(most[k], hi[k] + 5), front[k] = pad - lo[k];
      s.o = g.point(lo[0], lo[1], lo[2]), s.X = hi[0] - lo[0] + 1, s.Y = hi[1] - lo[1] + 1, s.Z = hi[2] - lo[2] + 1;
      std::vector<uint8_t> less(s.size());
      for (int x = 0; x < s.X; ++x)
        for (int y = 0; y < s.Y; ++y) std::copy_n(&in[g.at(x + lo[0], y + lo[1], lo[2])], s.Z, &less[s.at(x, y, 0)]);
      g = s, in.swap(less);
    }
    Box all;
    all.lo = {g.o.x, g.o.y, g.o.z}, all.hi = plus(all.lo, {double(g.X - 1), double(g.Y - 1), double(g.Z - 1)}, h);
    // Above 0: within the gap of the chassis.
    Field f(g.size(), float(-h));
    if (c.file)
      if (const Mesh part = partOf(c.file->mesh, files[shaft], all, gap + 2 * h); !part.idx.empty() || c.file->inside(all.lo)) f = aroundFile(g, *c.file, part, gap);
    const Mesh skin = partOf(seen, skins[shaft], all, wall + 2 * h);
    const Field off = master::distances(g, skin, wall + 2 * h);
    std::vector<uint8_t> free(g.size(), 1);  // may be taken at all
    std::vector<Shape> shapes;
    for (const Shape& s : c.shapes)
      if (s.box(all.lo[2] - 1).meets(all, gap)) shapes.push_back(s);
    master::columns(g, [&](int x, int y) {
      for (int z = 0; z < g.Z; ++z) {
        const master::Vec q = g.point(x, y, z);
        const P3 p{q.x, q.y, q.z};
        const size_t i = g.at(x, y, z);
        double v = f[i];
        if (c.meant(p[0], p[1])) v = std::min(v, -0.5 * h);
        for (const Shape& s : shapes)
          if (s.kind != Shape::kDeck || !c.meant(p[0], p[1])) v = std::max(v, gap - s.at(p));
        const double kept = off[i] - wall;
        free[i] = kept > 0 && !c.meant(p[0], p[1]);
        f[i] = float(std::clamp(std::min(v, kept), -2 * h, 2 * h));
      }
    });
    std::vector<uint8_t> left(g.size());
    bool any = false;
    for (size_t i = 0; i < left.size(); ++i) left[i] = in[i] && !(f[i] > 0), any = any || (in[i] && f[i] > 0);
    if (!any) return;
    // What it would leave too thin goes too, but not what was so thin before: of that only what hangs on to the
    // rest that goes, as far as such a web can be wide (the edge of the old wall would stay behind as a loose strip).
    const size_t step[3] = {size_t(g.Y) * g.Z, size_t(g.Z), 1};
    std::vector<uint8_t> goes = thinIn(g, left, thin);
    bool some = false;
    for (size_t i = 0; i < goes.size(); ++i) goes[i] = goes[i] && free[i], some = some || goes[i];
    if (some) {
      const std::vector<uint8_t> can = goes, was = thinIn(g, in, thin);
      std::vector<uint32_t> edge, next;
      for (size_t i = 0; i < goes.size(); ++i) {
        goes[i] = goes[i] && !was[i];
        if (goes[i]) edge.push_back(uint32_t(i));
      }
      for (int far = int(2 * thin / h) + 1; far > 0 && !edge.empty(); --far, edge.swap(next)) {
        next.clear();
        for (uint32_t i : edge)
          for (size_t s : step)
            for (size_t n : {size_t(i) - s, size_t(i) + s})
              if (n < goes.size() && can[n] && !goes[n]) goes[n] = 1, next.push_back(uint32_t(n));
      }
    }
    // (and the air right beside it, or a film as thin as the grid would stay on the old surface)
    for (int round = 0; some && round < 2; ++round)
      for (int k = 0; k < 3; ++k) {
        const std::vector<uint8_t> w = goes;
        for (size_t i = step[0]; i + step[0] < w.size(); ++i) goes[i] = w[i] | (!in[i] && free[i] && (w[i - step[k]] | w[i + step[k]]));
      }
    for (size_t i = 0; i < goes.size(); ++i)
      if (goes[i]) f[i] = std::max(f[i], float(0.5 * h));
    // Only where there is material, and a little round it; and only this block, a little over the next.
    std::vector<uint8_t> by1 = in;
    for (int k = 0; k < 3; ++k) {
      const std::vector<uint8_t> w = by1;
      for (size_t i = 2 * step[0]; i + 2 * step[0] < w.size(); ++i) by1[i] = w[i] | w[i - step[k]] | w[i + step[k]] | w[i - 2 * step[k]] | w[i + 2 * step[k]];
    }
    master::columns(g, [&](int x, int y) {
      const auto past = [&](int v, int k) { return v < front[k] - 1 || v > front[k] + size[k] + 1; };
      for (int z = 0; z < g.Z; ++z)
        if (const size_t i = g.at(x, y, z); past(x, 0) || past(y, 1) || past(z, 2) || !by1[i]) f[i] = std::min(f[i], float(-0.5 * h));
    });
    master::closeBorder(g, f, float(-0.5 * h));
    const Mesh m = master::surfaceOf(g, f);
    if (m.idx.empty()) return;
    Manifold one = solidOf(m);
    if (one.Status() != Manifold::Error::NoError) throw StepError("The room for the chassis could not be made here. Move the chassis a little and try again.");
    rooms[number] = one.Simplify(0.05 * h);
  });
  rooms.erase(std::remove_if(rooms.begin(), rooms.end(), [](const Manifold& m) { return m.IsEmpty(); }), rooms.end());
  if (rooms.empty()) return nothing;
  stopPoint();
  const Manifold all = Manifold::BatchBoolean(rooms, manifold::OpType::Add);
  const WindingNumber whole(solid.pos, solid.idx);
  work::Done best;
  int least = -1;
  // Where the room just grazes the old inside, a triangle or two can come to lie through each other by a hair. A body that
  // had none of those is to have none after it: the room is then made of slightly other triangles.
  for (double fine : {0.05, 0.02, 0.08}) {
    // A room with no way in would only be a hollow shut in the wall.
    std::vector<Manifold> open;
    for (const Manifold& piece : all.Simplify(fine * h).Decompose()) {
      const manifold::MeshGL64 gl = piece.GetMeshGL64();
      const size_t each = std::max<size_t>(1, gl.NumVert() / 4000);
      bool out = false;
      for (size_t v = 0; v < gl.NumVert() && !out; v += each) out = whole.at({gl.vertProperties[v * gl.numProp], gl.vertProperties[v * gl.numProp + 1], gl.vertProperties[v * gl.numProp + 2]}) < 0.5;
      if (out) open.push_back(piece);
    }
    if (open.empty()) break;
    stopPoint();
    work::Change change;
    change.pockets.push_back({Manifold::BatchBoolean(open, manifold::OpType::Add), "The room"});
    change.tidy = 0;
    work::Done done = work::applyChange(body, change, tape);
    const auto crossing = [](const Mesh& m) {
      const std::vector<uint8_t> x = crossingTriangles(m.pos, m.idx);
      return int(std::count(x.begin(), x.end(), uint8_t(1)));
    };
    const int now = crossing(done.mesh);
    if (least < 0 || now < least) least = now, best = std::move(done);
    stopPoint();
    if (!least || crossing(mesh)) break;
  }
  if (least < 0) return nothing;
  nlohmann::json info = {{"removed", std::max(0.0, std::fabs(volumeOf(mesh)) - std::fabs(volumeOf(best.mesh)))}};
  if (const size_t n = best.bits.size())
    info["loose"] = n, info["warnings"] = nlohmann::json::array({(n == 1 ? std::string("A piece of the body hangs loose now. Take it") : std::to_string(n) + " pieces of the body hang loose now. Take them") + " out with Repair › Parts."});
  return {std::move(best.mesh), std::move(info)};
}

}  // namespace anvil
