// Points on the outside of a body: the spots of an outline laid on it, and how far off it they lie
// (windowlay.cpp), and outlines that go along when the body changes (windowcarry.cpp).
#pragma once
#include <memory>
#include <string>
#include <vector>

#include <nlohmann/json.hpp>

#include "bodies.h"
#include "bvh.h"
#include "mesh.h"
#include "rays.h"

namespace anvil {

/** A body to lay things on, with what finds its nearest points. */
struct LayBody {
  explicit LayBody(bodies::Kept b);
  const bodies::Kept body;
  const Mesh& mesh;
  std::shared_ptr<const RayCaster> cast;
  std::shared_ptr<const MeshBVH> near;
};

/** Each point put on the body along the facing `normal`, from outside. Over an opening it lies as high as the others do. */
std::vector<Vec3> layDown(const LayBody& body, const std::vector<Vec3>& points, const Vec3& normal);
/** How far the third furthest of these points lies off the body (mm): one or two may lie over an opening, or a step beside a frame. */
double liesOff(const LayBody& body, const std::vector<Vec3>& points);

std::vector<Vec3> pointsOf(const nlohmann::json& list);
Vec3 pointOf(const nlohmann::json& p);
/** A facing, one long; stops with a plain reason when it has no direction. */
Vec3 facingWay(const Vec3& n);

}  // namespace anvil
