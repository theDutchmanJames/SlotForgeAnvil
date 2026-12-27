// Names cut into the glass's bucks and templates: plain stroke letters, A-Z and 0-9.
#pragma once
#include <string>

#include <manifold/cross_section.h>

namespace anvil::glass {

/** The text as an outline, `high` mm high, strokes high / 7 wide, its middle at the origin. Other signs are left out. */
manifold::CrossSection letters(const std::string& text, double high);

}  // namespace anvil::glass
