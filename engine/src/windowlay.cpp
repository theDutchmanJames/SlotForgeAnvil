// "lay": what the Windows and Lamps panels ask about points and the body. In one question any of:
//   drape: {points, normal}   these points put on the body, along that facing -> drape: [points]
//   under: {points, normal}   the body's own points under these, only where it is there -> under: [points]
//   off:   [[points], ...]    how far each of these outlines lies off the body (mm) -> off: [numbers]
//   glass: [outlines]         the glass to show in these, as "windowglass" makes it -> glass: [{v, t, id}]
// params.car names the body. It comes with its mesh once and is kept, so that a drag of a dot does not
// send the whole car each time; {gone: true} asks for the mesh again.
#include "windowlay.h"

#include <algorithm>
#include <cmath>
#include <cstddef>
#include <list>
#include <memory>
#include <string>
#include <utility>
#include <vector>

#include <nlohmann/json.hpp>
#include <tbb/parallel_invoke.h>

#include "bvh.h"
#include "mesh.h"
#include "queries.h"
#include "rays.h"
#include "windowglass.h"

namespace anvil {

namespace {

// The body as it is, and the one it was before a change.
constexpr size_t kKept = 2;
std::list<std::shared_ptr<const LayBody>>& kept() {
  static std::list<std::shared_ptr<const LayBody>> all;
  return all;
}

// How far below each point the body lies, seen from `far` outside it; not finite where there is none.
std::vector<double> depths(const LayBody& body, const std::vector<Vec3>& points, const Vec3& n, double far) {
  std::vector<double> d;
  d.reserve(points.size());
  for (const Vec3& p : points) d.push_back(body.cast->first({p[0] + n[0] * far, p[1] + n[1] * far, p[2] + n[2] * far}, {-n[0], -n[1], -n[2]}) - far);
  return d;
}

}  // namespace

Vec3 facingWay(const Vec3& n) {
  const double l = std::sqrt(n[0] * n[0] + n[1] * n[1] + n[2] * n[2]);
  if (!(l > 0)) throw StepError("The way this outline faces is not known. Draw it again.");
  return {n[0] / l, n[1] / l, n[2] / l};
}
Vec3 pointOf(const nlohmann::json& p) { return {p.at(0).get<double>(), p.at(1).get<double>(), p.at(2).get<double>()}; }
std::vector<Vec3> pointsOf(const nlohmann::json& list) {
  std::vector<Vec3> out;
  for (const auto& p : list) out.push_back(pointOf(p));
  return out;
}

std::shared_ptr<const LayBody> keptLayBody(const std::string& name) {
  auto& all = kept();
  for (auto it = all.begin(); it != all.end(); ++it)
    if ((*it)->name == name) {
      all.splice(all.begin(), all, it);
      return all.front();
    }
  return nullptr;
}

std::shared_ptr<const LayBody> layBody(const Mesh& sent, const nlohmann::json& params) {
  const std::string name = params.value("car", std::string());
  if (sent.idx.empty()) return keptLayBody(name);
  auto b = std::make_shared<LayBody>();
  b->name = name;
  b->mesh = sent;
  tbb::parallel_invoke([&] { b->cast = std::make_unique<RayCaster>(b->mesh.pos, b->mesh.idx); }, [&] { b->near = std::make_unique<MeshBVH>(b->mesh.pos, b->mesh.idx); });
  auto& all = kept();
  all.remove_if([&](const std::shared_ptr<const LayBody>& o) { return o->name == name; });
  all.push_front(b);
  while (all.size() > kKept) all.pop_back();
  return b;
}

std::vector<Vec3> layDown(const LayBody& body, const std::vector<Vec3>& points, const Vec3& normal) {
  const Vec3 n = facingWay(normal);
  const double far = 12;
  const std::vector<double> deep = depths(body, points, n, far);
  std::vector<double> landed;
  for (double d : deep)
    if (std::fabs(d) < far) landed.push_back(d);
  std::sort(landed.begin(), landed.end());
  const double mid = landed.empty() ? 0.0 : landed[landed.size() / 2];
  std::vector<Vec3> out;
  for (size_t i = 0; i < points.size(); ++i) {
    const double d = std::fabs(deep[i] - mid) < far / 2 ? deep[i] : mid;
    out.push_back({points[i][0] - n[0] * d, points[i][1] - n[1] * d, points[i][2] - n[2] * d});
  }
  return out;
}

double liesOff(const LayBody& body, const std::vector<Vec3>& points) {
  std::vector<double> d;
  for (const Vec3& p : points)
    if (const auto hit = body.near->closestPointToPoint(p)) d.push_back(hit->distance);
  if (d.empty()) return 0;
  std::sort(d.begin(), d.end(), [](double a, double b) { return a > b; });
  return d[std::min<size_t>(2, d.size() - 1)];
}

QueryOut layOnBody(const Mesh& mesh, const nlohmann::json& params) {
  QueryOut out;
  const auto body = layBody(mesh, params);
  if (!body) {
    out.value = {{"gone", true}};
    return out;
  }
  out.value = nlohmann::json::object();
  const auto put = [&](const char* name, const std::vector<Vec3>& points) {
    nlohmann::json& list = out.value[name] = nlohmann::json::array();
    for (const Vec3& p : points) list.push_back({std::round(p[0] * 1000) / 1000, std::round(p[1] * 1000) / 1000, std::round(p[2] * 1000) / 1000});
  };
  if (params.contains("drape")) put("drape", layDown(*body, pointsOf(params["drape"].at("points")), pointOf(params["drape"].at("normal"))));
  if (params.contains("under")) {
    const std::vector<Vec3> points = pointsOf(params["under"].at("points"));
    const Vec3 n = facingWay(pointOf(params["under"].at("normal")));
    const double far = 30;
    const std::vector<double> d = depths(*body, points, n, far);
    nlohmann::json& list = out.value["under"] = nlohmann::json::array();
    for (size_t i = 0; i < points.size(); ++i)
      if (std::fabs(d[i]) < far) list.push_back({points[i][0] - n[0] * d[i], points[i][1] - n[1] * d[i], points[i][2] - n[2] * d[i]});
  }
  if (params.contains("off")) {
    nlohmann::json& list = out.value["off"] = nlohmann::json::array();
    for (const auto& o : params["off"]) list.push_back(liesOff(*body, pointsOf(o)));
  }
  if (params.contains("glass")) out.value["glass"] = windowGlass(body->mesh, {{"outlines", params["glass"]}}).value.at("glass");
  return out;
}

}  // namespace anvil
