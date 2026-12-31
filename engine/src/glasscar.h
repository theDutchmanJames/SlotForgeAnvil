// The Glass panel's car (glasscar.cpp): the body and its windows, looked at once and kept, so a
// changed setting makes only its own part again. glasscabin.cpp, glassone.cpp, glassgoes.cpp and
// glasslayout.cpp work from it.
#pragma once
#include <any>
#include <array>
#include <chrono>
#include <functional>
#include <map>
#include <memory>
#include <mutex>
#include <string>
#include <vector>

#include <manifold/cross_section.h>
#include <manifold/manifold.h>
#include <nlohmann/json.hpp>

#include "bodies.h"
#include "bvh.h"
#include "glass.h"
#include "glassmesh.h"
#include "mesh.h"
#include "queries.h"
#include "rays.h"

namespace anvil::glass {

using json = nlohmann::json;

/** One opening, with maps over its own plan (u, v): depths run along its w, into the car. */
struct Win {
  std::string key, id, pair, role, name, label, kind;
  double thick = 1, setback = 0, overlap = 0;
  std::vector<V3> points;
  V3 normal{};
  Surface s;
  manifold::Polygons outline;  // as drawn
  manifold::Polygons opening;  // the real hole where there is one, else as drawn
  Grid grid;
  Heights skin, lean;   // the glass's outer surface; how much longer the way along w is than square to it
  Heights wall, next;   // the inside of the wall round it (kFar: none), and what comes behind that
  Heights back;         // the wall, carried on over the opening
  Heights side;         // mm to the opening's edge, below 0 inside
  std::vector<V3> rim;  // the opening's edge, on the skin
  std::vector<V3> line;
  std::vector<V3> glass;  // spots on the glass the model had
  double area = 0, size[2] = {0, 0}, open = 0, solid = 0, clear = 1, uneven = 0, wallAt[3] = {0, 0, 0};
  double lo[3], hi[3];  // the outline's box in the car
  double thickWall = 1;
  bool inside() const { return kind == "inside"; }
  /** Why no glass can be made for it at all; null: it can. */
  const char* shut() const { return solid > 0.5 ? "solid" : inside() && open < 0.3 ? "no-hole" : nullptr; }
  char sideOf() const { return key.empty() ? 'C' : key.back(); }
  V3 on(double x, double y, double depth) const { return s.fr.at(x, y, depth); }
};

/** Something made: the glass in place, and what is printed for it. */
struct Piece {
  std::string name;
  Mesh glass;               // in the car
  std::vector<V3> edge;     // round its edge
  manifold::Manifold core, cuts;  // buck: plug and skirt, standing on z = 0, its middle at the origin; what is taken off
  manifold::Polygons foot;  // where the core stands
  std::vector<manifold::vec2> bores;  // air holes out of its groove, right through it
  Mesh print;               // on z = 0
  manifold::Polygons cut, window;  // flat: rolled out
  manifold::vec2 up{0, 1};
  std::string label;
  std::vector<int> windows;
  double height = 0;        // of the core
};

struct Car {
  explicit Car(bodies::Kept b) : body(std::move(b)), mesh(body->mesh) {}
  std::string id;
  const bodies::Kept body;
  const Mesh& mesh;
  std::shared_ptr<const RayCaster> cast;
  std::shared_ptr<const MeshBVH> near3;
  double lo[3], hi[3], wall = 1;
  std::vector<Win> wins;
  std::vector<std::string> unread;  // windows whose outline says nothing: too small, or no ring
  std::map<std::string, std::shared_ptr<const Piece>> pieces;
  const Win* find(const std::string& key) const;
  int indexOf(const std::string& key) const;
  const manifold::Manifold& solid();  // empty when the body is not one closed solid
  // The stages: one of each name is kept, with the settings it was made with.
  struct Kept {
    std::string key;
    std::any what;
  };
  std::mutex lock;
  std::map<std::string, Kept> kept;

 private:
  std::once_flag solidOnce;
  manifold::Manifold solid_;
};

/** What an answer says of itself: its warnings, how long it took and what it did not make again. */
struct Said {
  json warnings = json::array(), ms = json::object();
  std::vector<std::string> reused;
  std::chrono::steady_clock::time_point since = std::chrono::steady_clock::now(), start = since;
  void lap(const char* what);
  void again(const std::string& stage);
  void close(json& value);
  std::mutex lock;
};

/** A stage: kept from last time when its settings are the same, else made. */
template <class T, class F>
std::shared_ptr<const T> stage(Car& car, Said& said, const std::string& name, const std::string& key, const std::string& say, F make) {
  {
    std::lock_guard<std::mutex> hold(car.lock);
    const auto it = car.kept.find(name);
    if (it != car.kept.end() && it->second.key == key) {
      said.again(say);
      return std::any_cast<std::shared_ptr<const T>>(it->second.what);
    }
  }
  std::shared_ptr<const T> made = std::make_shared<const T>(make());
  std::lock_guard<std::mutex> hold(car.lock);
  car.kept[name] = {key, made};
  return made;
}

/** Closer than this is no room: made of flat pieces, glass and wall would run into each other. */
constexpr double kRoom = 0.05;
/** The car params.car names; none: it is not kept any more. Refuses sizes no glass has. */
std::shared_ptr<Car> carOf(const json& params);
QueryOut gone();
std::string hashOf(const Mesh& m, const std::string& params);

/** A size: a plain number, or one of a group ("gap": {"flat": ..}); `plain`: a number counts for every one of the group. */
double sizeOf(const json& params, const char* name, double otherwise);
double sizeOf(const json& params, const char* group, const char* one, double otherwise);
std::string keyOf(std::initializer_list<double> v);
double shareOf(std::vector<double>& v, double q);  // sorts
json at3(const V3& p);
json lineOf(const std::vector<V3>& pts);

/** The windows params.keys names, in the car's order; all of them when it names none. */
std::vector<int> chosen(const Car& car, const json& params);
/** How far the glass's outer face lies behind the skin, square to it: {p5, median, p95}. */
json depthOf(const Win& w, const Mesh& glass);
/** The strip between two openings belongs half to each: below 0 it is the other's, or closer than half of `apart`. */
class Between {
 public:
  Between(const Car& car, int self);
  /** How much nearer p is to its own opening than to any other: it may lie there when this is at least `apart`. */
  double at(const V3& p) const;
  bool any() const { return !others_.empty(); }

 private:
  struct Curtain {
    std::vector<V3> rim;
    V3 w;
    double lo[3], hi[3];
    double at(const V3& p) const;
  };
  Curtain own_;
  std::vector<Curtain> others_;
};

/** How much of the wall round an opening its glass can be glued to, every 0.25 mm of the edge. */
struct Glue {
  std::vector<double> wide;
  std::vector<V3> at;                    // on the body's outside
  std::array<double, 4> why{0, 0, 0, 0};  // of the edge with less than asked: noWall, steep, neighbour, noRoom
  double share(double under) const;
  json told(double warn, bool lines) const;
  /** What there is to warn of: no-edge where a good part has nothing to glue on, weak-edge where stretches are narrow. */
  json warns(const std::string& key, double under) const;
};
/** The stretches of a closed line where `is` holds. */
json runsOf(const std::vector<V3>& at, const std::function<bool(size_t)>& is, size_t least = 4);
/** ok(cell of the window's map, x, y): 0: the glass lies on wall there; 1 to 4: what is in the way, as Glue::why. */
Glue glueOf(const Win& w, double asked, const std::function<int(size_t, double, double)>& ok);

/** A buck from its height map: plug, a small step at the cut line, a skirt leaning out, a plate with air holes. */
struct BuckPlan {
  const Grid* grid = nullptr;
  const Heights* top = nullptr;  // z of the buck
  manifold::SimplePolygon cut;   // the cut line, seen from above
  std::vector<double> level;     // its height, at each corner of `cut`
  std::vector<manifold::vec2> groove;  // where air has to get out
  double skirt = 6, draft = 5, plate = 3, border = 4, airTop = 1, airBelow = 2.5, airGroove = 0.8, detail = 0.012;
  std::function<double(double, double)> exact;  // z of the buck where the map is too coarse (a window's own edge)
  std::vector<manifold::vec2> points;           // and the spots that matter to it
  std::string label;             // on the skirt's side that faces `labelSide`
  manifold::vec2 labelSide{-1, 0};
};
struct Buck {
  manifold::Manifold plug, cuts;  // plug and skirt, its foot 0.6 mm in the plate; its name and air holes, to be taken off
  manifold::Polygons foot;       // where it stands on the plate
  double base = 0;               // the plate's top
  int holes = 0, shut = 0;       // in the groove: made, and no room for
  std::vector<manifold::vec2> shutAt;
};
Buck buckOf(const BuckPlan& p);
/** The whole formed sheet over a buck: over the plug, down the skirt and flat on the plate. */
Mesh formedOver(const BuckPlan& p, double sheet);
/** The plate under one or more bucks (their feet), its top at z = 0, with holes round each and channels underneath. bores: holes from above that reach the hollow below. */
manifold::Manifold plateOf(const std::vector<manifold::Polygons>& feet, double border, double thick, double airTop, double airBelow, const std::vector<manifold::vec2>& bores, const double* size = nullptr);

/** How deep a window's glass lies in the cabin's, from the last look at it. */
double cabinDepth(Car& car, int win, double otherwise);
/** How flat sheet follows a window: its outer surface over the plan, and rolled out. */
struct FlatFit {
  bool ok = false;
  bool level = false;  // it lies on a level edge (windowseat.cpp)
  double off = 0, radius = 1e4;  // the furthest off a bent sheet (99.5%), and its smallest bend
  std::string type = "plane";
  double ax = 0, ay = 0, r0 = 1, p0 = 0, s = 1, tilt[3] = {0, 0, 0};
  std::array<double, 6> co{};
  std::vector<double> turn, far;  // rolled out: the angle and the length factor by direction
  double span = 1;
  double lift = 0;               // how far behind the skin's fit it lies, along w
  manifold::SimplePolygon area;  // with its glue edge
  Glue glue;
  std::vector<double> gaps, edgeGap;  // to the wall over the glue edge, and by spot of `glue`
  double depth(double x, double y) const;
  manifold::vec2 roll(double x, double y) const;
};
std::shared_ptr<const FlatFit> flatFit(Car& car, Said& said, int win, double sheet, double gap, double glue, double apart);

/** The own cut line: a glue edge under the lowest window, z at the car's front end and rear end. */
std::array<double, 2> ownLine(const Car& car, const std::vector<int>& keys, double glue);

/** How much a face has to give way so it lies `clear` from the body everywhere: 0 where it does; spread a little, so
 *  no dimples. at(cell): the spot on that face, ok: which cells count. steep: the map itself, when what gives way goes
 *  straight down: a steep side has to go down much more to come free. */
Heights giveWay(const Car& car, const Grid& g, double clear, const std::function<bool(size_t)>& ok, const std::function<V3(size_t)>& at, const Heights* steep = nullptr);

void put(QueryOut& out, const std::string& piece, const char* what, const Mesh& m);

}  // namespace anvil::glass
