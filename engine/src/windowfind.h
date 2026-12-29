// Windows: edges found with rays (windowfind.cpp), for the finder of the whole car (masteropen.cpp).
#pragma once
#include <array>
#include <vector>

#include <nlohmann/json.hpp>

#include "depthview.h"
#include "mesh.h"
#include "outline.h"
#include "rays.h"

namespace anvil {

/** The edge of an opening, or of a pane ringed by creases, a groove or a step. */
struct WindowEdge {
  std::vector<Vec3> loop;
  Vec3 normal{0, 0, 0}, centre{0, 0, 0}, seed{0, 0, 0};
  double off = 0;    // the most the edge strays from its own plane
  double span = 0;   // half its longest side
  double step = 0;   // how far the pane sits below what is round it
  double area = 0;
  bool opening = false;
};

enum class EdgeKind { openings, panes };
/** Every edge of the car, each as if it was clicked, larger than least (mm). Openings alone are much quicker. */
std::vector<WindowEdge> findEdges(const Mesh& mesh, const PictureCaster& cast, double least, EdgeKind kind);
/** The edges round one spot, the nearest first: at, the spot; dir, the way it is looked at; back: how far outside it the look starts;
 *  pixels: how fine the first look is, across. */
std::vector<WindowEdge> edgesAt(const Mesh& mesh, const PictureCaster& cast, const Vec3& at, const Vec3& dir, double back, int pixels = 500);
/** An edge for the page, its outline cleaned. centred: a windscreen or a rear window; -1: judged here. clean: its outline, when that is known. */
nlohmann::json tellEdge(const WindowEdge& e, int centred = -1, const CleanOutline* clean = nullptr);
/** The window a click goes through, as windowset tells it: one found before, or one of the edges met looked at as the finder
 *  does (masteropen.cpp). Null when that gives no sure window. met: how far away the click met the body. params: strip and
 *  keepStrips as windowset takes them; left out: as the car was last looked at. */
nlohmann::json windowUnder(const Mesh& mesh, const PictureCaster& cast, const Vec3& from, const Vec3& dir, double met, const std::vector<WindowEdge>& edges, const nlohmann::json& params = nullptr);

}  // namespace anvil
