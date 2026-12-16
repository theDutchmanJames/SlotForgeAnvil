// JavaScript's Math functions where C++'s may differ from V8's in the last
// bit (V8 uses fdlibm). Ported steps use these, so they give the old code's
// numbers exactly.
#pragma once

namespace anvil {

/** Math.exp as V8 works it out (fdlibm's e_exp.c, as in V8's src/base/ieee754.cc). */
double jsExp(double x);

/** Math.round: the nearest whole number, halves rounded up. */
inline double jsRound(double x);

}  // namespace anvil

#include <cmath>
inline double anvil::jsRound(double x) { return std::floor(x + 0.5); }
