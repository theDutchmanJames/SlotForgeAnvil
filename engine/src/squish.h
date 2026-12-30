// The floor line's Squish: what hangs below the line pressed up onto it (squish.cpp).
#pragma once
#include "mesh.h"
#include "tape.h"

namespace anvil {

/** The line: its height at the front end of the body and at the back. */
struct FloorAt {
  double x0 = 0, x1 = 1, front = 0, rear = 0;
  double at(double x) const { return front + (rear - front) * (x - x0) / (x1 - x0); }
};
struct Pressed {
  Mesh mesh;
  double most = 0;   // mm: how far the lowest part went up; 0: nothing lay below the line
  double thick = 0;  // mm: how much wall was given back at most, on the inside
  int arches = 0;    // wheel arches that kept their shape
  int flat = 0;      // and those that could not: the line lies too near their top
  double reach = 0;  // mm: how high over the line it came, no higher than the arches allow
  double large = 1;  // how many times as large as a slot car the body is: it is as true to the line as that
};
/** Everything below the line pressed up, within `blend` mm above it, or less where a wheel arch would lose its shape. What is under the tape stays. */
Pressed pressUp(const Mesh& mesh, const FloorAt& line, double blend, const Tape& tape);

}  // namespace anvil
