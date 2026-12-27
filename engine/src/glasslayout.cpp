// Where the pieces go (Glass panel): bucks on the sheets of a vacuum former, templates and clear
// glass on the printer's bed, flat outlines on paper. Rows of boxes, each piece either way round.
#include <algorithm>
#include <cmath>

#include "glasscar.h"
#undef near
#undef far

namespace anvil {
namespace glass {
using manifold::CrossSection;
using manifold::Manifold;
using manifold::Polygons;
using manifold::vec2;

namespace {
struct Item {
  std::string name;
  std::shared_ptr<const Piece> piece;
  double w = 0, h = 0;          // as it stands
  vec2 mid{0, 0};               // of its box
  std::string pair;             // the same for the two of a pair
};
struct Put { size_t item; double x, y; bool turned; };  // the box's middle, from the sheet's lower left corner
struct Sheet { std::vector<Put> puts; double w = 0, h = 0; bool own = false; };  // own: too large for the sheet asked for, so by itself on one of its own size

// Rows from the front of a sheet W wide and H deep, `space` between. way: 0 as they stand, 1 lying, 2 upright, 3 whatever is lowest.
std::vector<Sheet> rows(const std::vector<Item>& items, const std::vector<size_t>& order, double W, double H, double space, int way) {
  std::vector<Sheet> all;
  struct Row { size_t sheet; double y, high, x; };
  std::vector<Row> open;
  for (const size_t i : order) {
    const Item& t = items[i];
    bool turned = way == 1 ? t.h > t.w : way == 2 ? t.w > t.h : way == 3 && t.h > t.w;
    if ((turned ? t.h : t.w) > W + 1e-6 || (turned ? t.w : t.h) > H + 1e-6) turned = !turned;
    bool done = false;
    for (int flip = 0; flip < 2 && !done; ++flip) {
      const bool u = turned != (flip == 1);
      const double w = u ? t.h : t.w, h = u ? t.w : t.h;
      if (w > W + 1e-6 || h > H + 1e-6) continue;
      for (Row& r : open)
        if (!done && h <= r.high + 1e-6 && r.x + w <= W + 1e-6) all[r.sheet].puts.push_back({i, r.x + w / 2, r.y + h / 2, u}), r.x += w + space, done = true;
    }
    if (done) continue;
    const double w = turned ? t.h : t.w, h = turned ? t.w : t.h;
    size_t s = 0;
    double y = 0;
    for (; s < all.size(); ++s) {
      y = 0;
      for (const Row& r : open)
        if (r.sheet == s) y = std::max(y, r.y + r.high + space);
      if (y + h <= H + 1e-6) break;
    }
    if (s == all.size()) all.push_back({}), y = 0;
    open.push_back({s, y, h, w + space});
    all[s].puts.push_back({i, w / 2, y + h / 2, turned});
  }
  for (Sheet& s : all)
    for (const Put& p : s.puts) s.w = std::max(s.w, p.x + (p.turned ? items[p.item].h : items[p.item].w) / 2), s.h = std::max(s.h, p.y + (p.turned ? items[p.item].w : items[p.item].h) / 2);
  return all;
}

// The best of every way to lay them; W 0: one sheet, as near square as it gets.
std::vector<Sheet> laid(const std::vector<Item>& items, double W, double H, double space) {
  // Deepest first, a pair together.
  std::vector<size_t> order(items.size());
  for (size_t i = 0; i < order.size(); ++i) order[i] = i;
  std::stable_sort(order.begin(), order.end(), [&](size_t a, size_t b) {
    const double p = std::max(items[a].w, items[a].h), q = std::max(items[b].w, items[b].h);
    if (items[a].pair != items[b].pair && std::fabs(p - q) > 0.5) return p > q;
    return items[a].pair < items[b].pair;
  });
  std::vector<Sheet> best;
  double least = 1e18;
  std::vector<double> wide{W};
  if (W <= 0) {
    wide.clear();
    double low = 0, sum = 0;
    for (const Item& t : items) low = std::max(low, std::min(t.w, t.h)), sum += std::max(t.w, t.h) + space;
    for (int k = 0; k <= 60; ++k) wide.push_back(low + (sum - low) * k / 60);
  }
  for (const double w : wide)
    for (int way = 0; way < 4; ++way) {
      std::vector<Sheet> s = rows(items, order, w, W > 0 ? H : 1e9, space, way);
      double cost = s.size() * 1e9;
      for (const Sheet& q : s) cost += W > 0 ? q.w * q.h : std::max(q.w, q.h) * std::max(q.w, q.h) + 0.5 * q.w * q.h;
      if (cost < least - 1e-6) least = cost, best = std::move(s);
    }
  return best;
}

void add(Mesh& to, const Mesh& m) {
  const uint32_t n = uint32_t(to.pos.size() / 3);
  to.pos.insert(to.pos.end(), m.pos.begin(), m.pos.end());
  for (const uint32_t i : m.idx) to.idx.push_back(n + i);
}
json ringOf(const Polygons& p, const std::function<vec2(const vec2&)>& at) {
  json l = json::array();
  if (!p.empty())
    for (const vec2& q : p[0]) {
      const vec2 r = at(q);
      l.push_back({std::round(r.x * 1000) / 1000, std::round(r.y * 1000) / 1000});
    }
  return l;
}
}  // namespace
}  // namespace glass

using namespace glass;

QueryOut glassLayout(const Mesh&, const nlohmann::json& params) {
  const std::shared_ptr<Car> car = carOf(params);
  if (!car) return gone();
  Said said;
  QueryOut out;
  const std::string to = params.value("for", std::string("former"));
  const bool former = to == "former", paper = to == "paper", joined = params.value("joined", true);
  double W = 0, H = 0;
  if (params.contains("size") && params["size"].is_array() && params["size"].size() == 2) W = params["size"][0].get<double>(), H = params["size"][1].get<double>();
  if (!(W > 0 && H > 0)) W = H = 0;
  const bool letter = params.value("page", std::string("a4")) == "letter";
  if (paper) W = letter ? 215.9 : 210, H = letter ? 279.4 : 297;
  const double plate = std::max(1.0, sizeOf(params, "plate", 3)), airTop = sizeOf(params, "air", "top", 1), airBelow = sizeOf(params, "air", "below", 2.5);
  // Round the outside: the plate's border (at least its air holes), and paper's margin with the title and the line to check by.
  const double border = former ? std::max(sizeOf(params, "border", 4), airTop + 1.8) : paper ? 10 : 0, above = paper ? 14 : border, below = paper ? 18 : border;
  std::vector<Item> items;
  std::vector<std::string> lost;
  double tall = 0;
  for (const auto& p : params.value("pieces", json::array())) {
    const std::string name = p.get<std::string>();
    const auto it = car->pieces.find(name);
    if (it == car->pieces.end() || (former && it->second->foot.empty()) || (paper && it->second->cut.empty())) {
      lost.push_back(name);
      continue;
    }
    Item t;
    t.name = name, t.piece = it->second;
    double lo[2], hi[2];
    if (former || paper) {
      const manifold::Rect b = CrossSection(former ? it->second->foot : it->second->cut).Bounds();
      lo[0] = b.min.x, lo[1] = b.min.y, hi[0] = b.max.x, hi[1] = b.max.y;
    } else {
      const Bounds b = boundsOf(it->second->print.pos);
      for (int k = 0; k < 2; ++k) lo[k] = b.min[k], hi[k] = b.max[k];
    }
    t.w = hi[0] - lo[0], t.h = hi[1] - lo[1], t.mid = {(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2};
    const Win& w = car->wins[it->second->windows[0]];
    t.pair = w.pair.empty() ? w.key : std::min(w.key, w.pair);
    tall = std::max(tall, it->second->height);
    items.push_back(std::move(t));
  }
  const bool large = car->hi[0] - car->lo[0] > 160;
  double space = sizeOf(params, "space", -1);
  if (space < 0) space = former ? std::max(tall, large ? 12.0 : 10.0) : paper ? 5 : 3;
  const double inW = W > 0 ? W - 2 * border : 0, inH = W > 0 ? H - above - below : 0;
  // What does not go on a sheet of its own.
  json loose = json::array(), keys = json::array();
  double need[2] = {0, 0};
  std::vector<Item> big;
  if (W > 0)
    for (size_t i = 0; i < items.size();) {
      const Item& t = items[i];
      if ((t.w <= inW && t.h <= inH) || (t.h <= inW && t.w <= inH)) {
        ++i;
        continue;
      }
      loose.push_back(t.name), keys.push_back(car->wins[t.piece->windows[0]].key);
      if (t.w * t.h > need[0] * need[1]) need[0] = t.w + 2 * border, need[1] = t.h + above + below;
      big.push_back(t);
      items.erase(items.begin() + i);
    }
  if (!loose.empty()) said.warnings.push_back({{"code", former ? "former" : "bed"}, {"need", {need[0], need[1]}}, {"has", {W, H}}, {"paper", paper}, {"keys", keys}});
  std::vector<Sheet> sheets = items.empty() ? std::vector<Sheet>{} : laid(items, inW, inH, space);
  if (sheets.size() > 1 && big.empty()) said.warnings.push_back({{"code", "sheets"}, {"count", sheets.size()}});
  // (still made: a larger one may be at hand)
  for (Item& t : big) {
    sheets.push_back({{{items.size(), t.w / 2, t.h / 2, false}}, t.w, t.h, true});
    items.push_back(std::move(t));
  }
  said.lap("laid");
  json list = json::array();
  out.value["meshes"] = json::array();
  for (size_t n = 0; n < sheets.size(); ++n) {
    const Sheet& s = sheets[n];
    const bool given = W > 0 && !s.own;
    const double sw = given ? W : s.w + 2 * border, sh = given ? H : s.h + above + below;
    json got = json::array();
    std::vector<Polygons> feet;
    std::vector<vec2> bores;
    std::vector<Manifold> cores, cuts;
    Mesh mesh;
    for (const Put& p : s.puts) {
      const Item& t = items[p.item];
      const double turn = p.turned ? 90 : 0;
      // The sheet's middle is the origin; on paper its top left corner is, y down.
      const vec2 at = paper ? vec2{(sw - s.w) / 2 + p.x, above + p.y} : vec2{p.x - s.w / 2, p.y - s.h / 2};
      const auto turned = [&](const vec2& q) { return p.turned ? vec2{-(q.y - t.mid.y), q.x - t.mid.x} : q - t.mid; };
      json j{{"piece", t.name}, {"at", {at.x, at.y}}, {"turn", turn}};
      if (paper) {
        const auto on = [&](const vec2& q) {
          const vec2 r = turned(q);
          return vec2{at.x + r.x, at.y - r.y};
        };
        const vec2 u = p.turned ? vec2{-t.piece->up.y, t.piece->up.x} : t.piece->up;
        j["cut"] = ringOf(t.piece->cut, on), j["window"] = ringOf(t.piece->window, on), j["up"] = {u.x, -u.y}, j["label"] = t.piece->label;
      } else if (former) {
        const vec2 m = turned({0, 0});
        const vec2 by{at.x + m.x, at.y + m.y};
        feet.push_back(CrossSection(t.piece->foot).Rotate(turn).Translate(by).ToPolygons());
        for (const vec2& q : t.piece->bores) bores.push_back(at + turned(q));
        const auto here = [&](const Manifold& m) { return m.Rotate(0, 0, turn).Translate({by.x, by.y, joined ? plate : 0.0}); };
        if (joined) cores.push_back(here(t.piece->core)), cuts.push_back(here(t.piece->cuts));
        else add(mesh, meshOf(here(t.piece->core).TrimByPlane({0, 0, 1}, 0) - here(t.piece->cuts)));
      } else {
        Mesh m = t.piece->print;
        for (size_t v = 0; v < m.pos.size(); v += 3) {
          const vec2 q = turned({m.pos[v], m.pos[v + 1]});
          m.pos[v] = float(at.x + q.x), m.pos[v + 1] = float(at.y + q.y);
        }
        add(mesh, m);
      }
      got.push_back(j);
    }
    if (former && joined) {
      cores.push_back(plateOf(feet, border, plate, airTop, airBelow, bores).Translate({0, 0, plate}));
      mesh = meshOf(Manifold::BatchBoolean(cores, manifold::OpType::Add) - Manifold::BatchBoolean(cuts, manifold::OpType::Add));
    }
    json j{{"size", {sw, sh}}, {"fits", W > 0 ? json(!s.own) : json()}, {"items", got}, {"tri", mesh.idx.size() / 3}};
    if (paper) j["check"] = {{border, sh - 11}, {border + (letter ? 50.8 : 50), sh - 11}};
    else put(out, "sheet:" + std::to_string(n), "print", mesh);
    list.push_back(j);
  }
  out.value["sheets"] = list, out.value["loose"] = loose;
  if (!lost.empty()) out.value["missing"] = lost;
  said.lap("made");
  said.close(out.value);
  return out;
}

}  // namespace anvil
