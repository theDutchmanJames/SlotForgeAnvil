#include "skins.h"

#include <algorithm>
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <utility>

#include "look_dirs.h"
#include "mesh.h"

namespace anvil {

std::optional<double> openAir(const RayCaster& cast, const Vec3& centre, const Vec3& normal, double gap, bool allRound) {
  const Vec3 q = {centre[0] + normal[0] * gap, centre[1] + normal[1] * gap, centre[2] + normal[2] * gap};
  int seen = 0, out = 0;
  const auto look = [&](const auto& dirs) {
    for (const auto& d : dirs) {
      if (d[0] * normal[0] + d[1] * normal[1] + d[2] * normal[2] < 0.15) continue;
      seen++;
      if (std::isinf(cast.first(q, {d[0], d[1], d[2]}))) out++;
    }
  };
  if (allRound) look(kLookAll);
  else look(kLook);
  if (seen < 3) return std::nullopt;
  return (double)out / seen;
}

std::vector<int8_t> classifySkins(const std::vector<float>& pos, const std::vector<uint32_t>& idx, const RayCaster& cast, bool shell) {
  const size_t n = idx.size() / 3;
  const Bounds b = boundsOf(pos);
  const auto twins = pairEdges(idx, pos.size() / 3, &pos).twins;
  const double gap = jsHypot(b.size[0], b.size[1], b.size[2]) * 2e-4;
  std::vector<int8_t> label(n, -1);
  const size_t step = std::max<size_t>(1, (size_t)std::floor(n / 9000.0));
  std::vector<uint32_t> queue;
  double mid[3], half[3];
  for (int k = 0; k < 3; ++k) mid[k] = (b.min[k] + b.max[k]) / 2, half[k] = std::max(b.size[k] / 2, 1e-6);
  const auto reach = [&](const Vec3& p) { return jsHypot((p[0] - mid[0]) / half[0], (p[1] - mid[1]) / half[1], (p[2] - mid[2]) / half[2]); };
  const double thin = std::max({b.size[0], b.size[1], b.size[2]}) * 0.03;
  const double wide = thin * 3;
  const auto along = [](const Vec3& c, const Vec3& d, double t) { return Vec3{c[0] + d[0] * t, c[1] + d[1] * t, c[2] + d[2] * t}; };
  for (size_t f = 0; f < n; f += step) {
    const FaceFrame fr = faceFrame(pos, idx, (uint32_t)f);
    if (!fr.hasNormal) continue;
    const Vec3& centre = fr.centre;
    const Vec3& normal = fr.normal;
    // Clearly in the open: outside.
    const std::optional<double> s = normal[2] < -0.6 ? std::nullopt : openAir(cast, centre, normal, gap);
    if (s && *s > 0.25) {
      bool inside = false;
      if (shell && *s < 0.6 && cast.first(along(centre, normal, gap), normal) > wide) {
        const Vec3 back = {-normal[0], -normal[1], -normal[2]};
        const double d = cast.first(along(centre, back, gap), back);
        if (d < wide) {
          const auto sB = openAir(cast, along(centre, back, d + gap), back, gap);
          inside = sB && *sB - *s > 0.3;
        }
      }
      label[f] = inside ? 0 : 1;
    } else {
      // Closed in: across the wall, the side further out from the middle of
      // the car is outside; across a thin skin, the side more in the open.
      const Vec3 back = {-normal[0], -normal[1], -normal[2]};
      const double d = cast.first(along(centre, back, gap), back);
      if (std::isinf(d)) label[f] = 1;
      else {
        const Vec3 across = along(centre, back, d + gap);
        const auto sF = d < thin ? openAir(cast, centre, normal, gap, true) : std::nullopt;
        const auto sB = sF ? openAir(cast, across, back, gap, true) : std::nullopt;
        if (sF && sB && std::fabs(*sF - *sB) > 0.3) label[f] = *sF > *sB ? 1 : 0;
        else label[f] = reach(centre) >= reach(across) ? 1 : 0;
      }
    }
    queue.push_back((uint32_t)f);
  }
  for (size_t i = 0; i < queue.size(); ++i) {
    const uint32_t f = queue[i];
    for (uint32_t e = f * 3; e < f * 3 + 3; ++e) {
      const int t2 = twins[e];
      if (t2 < 0) continue;
      const int g = t2 / 3;
      if (label[g] >= 0) continue;
      label[g] = label[f];
      queue.push_back(g);
    }
  }
  for (size_t f = 0; f < n; ++f)
    if (label[f] < 0) label[f] = 1;
  // (A model already hollow.) A small patch of outer skin with only inner
  // skin all round, and little open air in sight, is inside too.
  if (shell) {
    std::vector<uint8_t> seen(n);
    std::vector<uint32_t> patch;
    for (size_t f0 = 0; f0 < n; ++f0) {
      if (label[f0] != 1 || seen[f0]) continue;
      patch.clear();
      patch.push_back((uint32_t)f0);
      seen[f0] = 1;
      bool open = false, inner = false;
      for (size_t i = 0; i < patch.size(); ++i)
        for (uint32_t e = patch[i] * 3; e < patch[i] * 3 + 3; ++e) {
          const int t2 = twins[e];
          if (t2 < 0) {
            open = true;
            continue;
          }
          const int g = t2 / 3;
          if (label[g] == 0) inner = true;
          else if (!seen[g]) {
            seen[g] = 1;
            patch.push_back(g);
          }
        }
      if (!inner || open || patch.size() > n * 0.01) continue;
      std::vector<double> air;
      const size_t st = std::max<size_t>(1, (size_t)std::floor(patch.size() / 12.0));
      for (size_t i = 0; i < patch.size(); i += st) {
        const FaceFrame fr = faceFrame(pos, idx, patch[i]);
        const auto a = fr.hasNormal ? openAir(cast, fr.centre, fr.normal, gap, true) : std::nullopt;
        if (a) air.push_back(*a);
      }
      std::stable_sort(air.begin(), air.end());
      if (!air.empty() && air[air.size() / 2] < 0.4)
        for (uint32_t f : patch) label[f] = 0;
    }
  }
  return label;
}

Vec3 openSide(const RayCaster& cast, const Bounds& box) {
  constexpr int many = 12;
  const auto shut = [&](size_t k, int way) {  // how much of what is beside the first surface seen from this side is closed off, from 0 to 1
    const size_t a = (k + 1) % 3, b = (k + 2) % 3;
    Vec3 in{0, 0, 0};
    in[k] = -way;
    int all = 0, hit = 0;
    for (int i = 0; i < many * many; ++i) {
      Vec3 o{0, 0, 0};
      o[a] = box.min[a] + box.size[a] * (i % many + 0.5) / many, o[b] = box.min[b] + box.size[b] * (i / many + 0.5) / many;
      o[k] = way > 0 ? box.max[k] + 1 : box.min[k] - 1;
      const double t = cast.first(o, in);
      if (std::isinf(t)) continue;
      o[k] += in[k] * std::max(t - 0.05 * box.size[k], 0.0);
      for (int d = 0; d < 8; ++d, ++all) {
        Vec3 to{0, 0, 0};
        to[a] = std::cos(d * 0.78539816339744831), to[b] = std::sin(d * 0.78539816339744831);
        hit += cast.anyHit(o, to);
      }
    }
    return all ? double(hit) / all : 0;
  };
  Vec3 out{0, 0, -1};
  double most = shut(2, -1) + 0.25;
  for (const auto& [k, way] : {std::pair<size_t, int>{2, 1}, {1, -1}, {1, 1}, {0, -1}, {0, 1}})
    if (const double s = shut(k, way); s > most) most = s, out = {0, 0, 0}, out[k] = way;
  if (std::getenv("ANVIL_DEBUG")) std::fprintf(stderr, "[open side] down %.2f, up %.2f, sides %.2f %.2f, ends %.2f %.2f\n", shut(2, -1), shut(2, 1), shut(1, -1), shut(1, 1), shut(0, -1), shut(0, 1));
  return out;
}

}  // namespace anvil
