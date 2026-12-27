// Stroke letters: see glasstext.h.
#include "glasstext.h"

#include <algorithm>
#include <cctype>
#include <map>
#include <vector>

namespace anvil::glass {

using manifold::CrossSection;
using manifold::vec2;

namespace {
// Each letter as strokes on a field 4 wide and 6 high, x and y as digits; a space lifts the pen.
const std::map<char, const char*>& strokes() {
  static const std::map<char, const char*> s = {
      {'A', "002640 1333"}, {'B', "000636453433 03334230 3000"}, {'C', "4536160501103041"}, {'D', "00062645412000"}, {'E', "40000646 0333"},
      {'F', "000646 0333"}, {'G', "45361605011030414323"}, {'H', "0006 4046 0343"}, {'I', "1030 2026 1636"}, {'J', "0110304146"},
      {'K', "0006 460340"}, {'L', "060040"}, {'M', "0006234640"}, {'N', "00064046"}, {'O', "100105163645413010"}, {'P', "00063645443303"},
      {'Q', "100105163645413010 2240"}, {'R', "00063645443303 2340"}, {'S', "453616050413334241301001"}, {'T', "2026 0646"}, {'U', "060110304146"},
      {'V', "062046"}, {'W', "0610233046"}, {'X', "0046 0640"}, {'Y', "0623 4623 2320"}, {'Z', "06460040"},
      {'0', "100105163645413010 1135"}, {'1', "152620 1030"}, {'2', "05163645440040"}, {'3', "0516364544334241301001 1333"}, {'4', "30360242"},
      {'5', "460603334241301001"}, {'6', "36160501103041423303"}, {'7', "064610"}, {'8', "13040516364544331302011030414233"}, {'9', "10304145361605041343"}};
  return s;
}
}  // namespace

CrossSection letters(const std::string& text, double high) {
  const double k = high / 6, r = high / 14;
  std::vector<CrossSection> parts;
  double x = 0;
  for (const char ch : text) {
    const auto it = strokes().find((char)std::toupper((unsigned char)ch));
    if (it == strokes().end()) {
      x += 3 * k;
      continue;
    }
    bool down = false;
    vec2 at{0, 0};
    for (const char* p = it->second; *p; ++p) {
      if (*p == ' ' || !p[1] || p[1] == ' ') {
        down = false;
        continue;
      }
      const vec2 to{x + (p[0] - '0') * k, (p[1] - '0') * k};
      ++p;
      if (down) parts.push_back(CrossSection::Hull(std::vector<CrossSection>{CrossSection::Circle(r, {12}).Translate(at), CrossSection::Circle(r, {12}).Translate(to)}));
      at = to, down = true;
    }
    x += 5.6 * k;
  }
  if (parts.empty()) return CrossSection();
  const double wide = x - 1.6 * k;
  return CrossSection::BatchBoolean(parts, manifold::OpType::Add).Translate({-wide / 2, -high / 2});
}

}  // namespace anvil::glass
