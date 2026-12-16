// Repair's reports, ported from src/geometry/repair.ts (checkModel,
// listOpenings) and symmetry.ts (symmetryReport), with the same results.
#include "queries.h"

#include <algorithm>
#include <cmath>

#include "bvh.h"
#include "rays.h"
#include "repair.h"

namespace anvil {

namespace {

// Check: what is wrong with the body, and what kind of model it is.
QueryOut checkModel(const Mesh& mesh, const nlohmann::json&) {
  const std::vector<float>& positions = mesh.pos;
  const std::vector<uint32_t>& indices = mesh.idx;
  const size_t vcount = positions.size() / 3;
  const double diag = diagonal(positions);
  const Cleaned cl = cleanFaces(indices);
  const EdgePairs ep = pairEdges(indices, vcount, &positions);
  const Flips fl = consistentFlips(indices, ep.twins);
  int flipped = 0;
  for (uint8_t f : fl.flip) flipped += f;
  std::vector<int32_t> part;
  std::vector<PartInfo> parts = partList(positions, indices, ep.twins, part);
  std::vector<std::vector<uint32_t>> byPart(parts.size());
  for (size_t f = 0; f < part.size(); ++f) byPart[part[f]].push_back((uint32_t)f);
  const RayCaster cast(positions, indices);
  const double eps = diag * 1e-5;
  const size_t total = indices.size() / 3;
  struct Extra {
    bool speck, closed, insideOut;
  };
  std::vector<Extra> extra(parts.size());
  int insideOutParts = 0;
  for (const PartInfo& p : parts) {
    Extra& x = extra[p.id];
    x.speck = jsHypot(p.size[0], p.size[1], p.size[2]) < diag * kSpeck;
    x.closed = p.open == 0;
    x.insideOut = false;
    if (p.triangles > total * 0.002 && !x.speck) x.insideOut = insideOut(positions, indices, byPart[p.id], x.closed, cast, eps);
    if (x.insideOut) insideOutParts++;
  }
  std::stable_sort(parts.begin(), parts.end(), [](const PartInfo& a, const PartInfo& b) { return b.triangles < a.triangles; });

  // Wall: from the outside of the biggest part, how far to the next surface inwards.
  const PartInfo& main = parts[0];
  std::vector<double> walls;
  for (uint32_t f : sampleFaces(byPart[main.id], 400)) {
    const FaceFrame fr = faceFrame(positions, indices, f);
    if (!fr.hasNormal) continue;
    const double sign = extra[main.id].insideOut ? -1 : 1;
    const Vec3& c = fr.centre;
    const Vec3& n = fr.normal;
    const double ahead = cast.first({c[0] + sign * n[0] * eps, c[1] + sign * n[1] * eps, c[2] + sign * n[2] * eps}, {sign * n[0], sign * n[1], sign * n[2]});
    if (!std::isinf(ahead)) continue;
    const double d = cast.first({c[0] - sign * n[0] * eps, c[1] - sign * n[1] * eps, c[2] - sign * n[2] * eps}, {-sign * n[0], -sign * n[1], -sign * n[2]});
    if (!std::isinf(d)) walls.push_back(d + eps);
  }
  std::stable_sort(walls.begin(), walls.end());
  const nlohmann::json wall = walls.empty() ? nlohmann::json(nullptr) : nlohmann::json(walls[walls.size() / 2]);

  const std::vector<double> dpos(positions.begin(), positions.end());
  nlohmann::json loops = nlohmann::json::array();
  int smallHoles = 0;
  int li = 0;
  for (const auto& loop : boundaryLoops(indices, ep.twins)) {
    const double length = loopLength(dpos, loop);
    const bool crack = loopArea(dpos, loop) <= diag * diag * 1e-9;
    loops.push_back({{"id", li++}, {"length", length}, {"edges", loop.size()}, {"crack", crack}});
    if (length < diag * kSmallHole && !crack) smallHoles++;
  }
  int specks = 0, speckTriangles = 0;
  for (const PartInfo& p : parts)
    if (extra[p.id].speck) specks++, speckTriangles += p.triangles;
  const double height = boundsOf(positions).size[2];

  // What kind of model is this?
  std::vector<const PartInfo*> big;
  for (const PartInfo& p : parts)
    if (p.triangles > total * 0.02 && !extra[p.id].speck) big.push_back(&p);
  std::string kind;
  if (big.size() >= 3) kind = "many";
  else if (!wall.is_null() && wall.get<double>() < height * 0.2) kind = "shell";
  else if (extra[main.id].closed) kind = "solid";
  else kind = "skin";
  // Do they overlap, or lie side by side?
  bool overlap = false;
  if (big.size() >= 2) {
    std::vector<int> slot(parts.size(), -1);
    std::vector<std::array<double, 6>> box;
    for (const PartInfo* p : big) slot[p->id] = (int)box.size(), box.push_back({INFINITY, INFINITY, INFINITY, -INFINITY, -INFINITY, -INFINITY});
    for (size_t f = 0; f < part.size(); ++f) {
      if (slot[part[f]] < 0) continue;
      auto& b = box[slot[part[f]]];
      for (int k = 0; k < 3; ++k) {
        const size_t v = size_t(indices[f * 3 + k]) * 3;
        for (int c = 0; c < 3; ++c) {
          const double x = positions[v + c];
          if (x < b[c]) b[c] = x;
          if (x > b[c + 3]) b[c + 3] = x;
        }
      }
    }
    const double gap = diag * 1e-4;
    for (size_t a = 0; a < box.size() && !overlap; ++a)
      for (size_t b = a + 1; b < box.size() && !overlap; ++b) {
        bool all = true;
        for (int c = 0; c < 3; ++c)
          if (!(box[a][c] < box[b][c + 3] - gap && box[b][c] < box[a][c + 3] - gap)) all = false;
        overlap = all;
      }
  }
  int openEdges = 0;
  for (int32_t t : ep.twins) openEdges += t < 0;
  nlohmann::json jparts = nlohmann::json::array();
  for (const PartInfo& p : parts)
    jparts.push_back({{"id", p.id}, {"triangles", p.triangles}, {"size", {p.size[0], p.size[1], p.size[2]}}, {"closed", extra[p.id].closed}, {"speck", extra[p.id].speck}, {"insideOut", extra[p.id].insideOut}});
  QueryOut out;
  out.value = {{"triangles", total}, {"kind", kind}, {"overlap", overlap}, {"wall", wall}, {"collapsed", cl.collapsed}, {"doubled", cl.doubled},
               {"crowded", ep.crowded}, {"flipped", flipped}, {"insideOutParts", insideOutParts}, {"parts", jparts}, {"specks", specks},
               {"speckTriangles", speckTriangles}, {"loops", loops}, {"smallHoles", smallHoles}, {"openEdges", openEdges}};
  out.buffers.push_back(bufferOf(part));  // partOf
  return out;
}

// The openings, with their outline points, for the list and for drawing.
QueryOut listOpenings(const Mesh& mesh, const nlohmann::json&) {
  const auto twins = pairEdges(mesh.idx, mesh.vertexCount(), &mesh.pos).twins;
  const double diag = diagonal(mesh.pos);
  const std::vector<double> dpos(mesh.pos.begin(), mesh.pos.end());
  QueryOut out;
  out.value = nlohmann::json::array();
  std::vector<float> points;
  int id = 0;
  for (const auto& loop : boundaryLoops(mesh.idx, twins)) {
    const int this_id = id++;
    // A crack along a detached edge has no area: nothing to close.
    if (loopArea(dpos, loop) <= diag * diag * 1e-9) continue;
    for (uint32_t v : loop)
      for (int k = 0; k < 3; ++k) points.push_back(mesh.pos[size_t(v) * 3 + k]);
    const double length = loopLength(dpos, loop);
    out.value.push_back({{"id", this_id}, {"edges", loop.size()}, {"length", length}, {"small", length < diag * kSmallHole}});
  }
  out.buffers.push_back(bufferOf(points));  // every outline after the other, edges × 3 floats each
  return out;
}

// How well the two sides match about the line Y = at, from a spread of samples.
nlohmann::json mismatch(const MeshBVH& bvh, const std::vector<float>& P, double at, const std::vector<uint32_t>& samples) {
  std::vector<double> d;
  for (uint32_t v : samples) {
    const auto hit = bvh.closestPointToPoint({(double)P[size_t(v) * 3], 2 * at - P[size_t(v) * 3 + 1], (double)P[size_t(v) * 3 + 2]});
    if (hit) d.push_back(hit->distance);
  }
  double sum = 0;
  for (double x : d) sum += x;
  const double mean = sum / std::max<size_t>(d.size(), 1);
  std::stable_sort(d.begin(), d.end());
  const size_t ti = d.size() / 2, mi = (size_t)std::floor(d.size() * 0.98);
  return {{"mean", mean}, {"typical", ti < d.size() ? d[ti] : 0.0}, {"most", mi < d.size() ? d[mi] : 0.0}};
}

// Symmetrize's report: the centre line where the two sides match best, near Y = 0.
QueryOut symmetryReport(const Mesh& mesh, const nlohmann::json& params) {
  const size_t count = params.is_object() && params.contains("count") && params["count"].is_number() ? (size_t)params["count"].get<double>() : 1500;
  const std::vector<float>& P = mesh.pos;
  const MeshBVH bvh(P, mesh.idx);
  const size_t V = P.size() / 3;
  const size_t step = std::max<size_t>(1, (size_t)std::floor((double)V / count));
  std::vector<uint32_t> samples;
  for (size_t v = 0; v < V; v += step) samples.push_back((uint32_t)v);
  const double w = boundsOf(P).size[1];
  double best = 0, bestScore = mismatch(bvh, P, 0, samples)["mean"].get<double>();
  double span = w * 0.05;
  for (int round = 0; round < 3; ++round, span /= 8) {
    const double centre = best;
    for (int i = -8; i <= 8; ++i) {
      const double c = centre + (span * i) / 8;
      const double s = mismatch(bvh, P, c, samples)["mean"].get<double>();
      if (s < bestScore - 1e-9) bestScore = s, best = c;
    }
  }
  QueryOut out;
  out.value = {{"best", best}, {"atBest", mismatch(bvh, P, best, samples)}, {"atZero", mismatch(bvh, P, 0, samples)}};
  return out;
}

}  // namespace

const std::map<std::string, QueryFn>& engineQueries() {
  static const std::map<std::string, QueryFn> q = {{"check", checkModel}, {"openings", listOpenings}, {"symmetry", symmetryReport}};
  return q;
}

}  // namespace anvil
