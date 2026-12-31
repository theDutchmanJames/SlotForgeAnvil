// Raise or sink an area: it moves out along the surface's facing (a bonnet
// bulge, a side skirt, a lip) or in (a recess for a number plate), and the
// panel round it follows over a soft edge so the change blends in. With no
// soft edge it is a real step with straight sides, like a panel set proud.
//
// The engine does all of it (engine/src/adds.cpp and raisearea.cpp); this file
// says what the step keeps. The area is kept as its triangles in space (three
// corners each), so the step can sit before Hollow and still find its area.
// The engine makes a clean outline of them: the teeth of the triangles go, and
// an outline that follows a crease or a shut line stays on it.
//
// On a car with large triangles those say too little: a rectangle drawn over ten of
// them is no rectangle any more. So what was drawn is kept as well (marks): the places
// of the brush, or the line of the lasso. The engine cuts the surface along that line
// where the triangles are large, the same on both sides of the car with Mirror on.

import type { AreaMark } from './drawnarea.ts';

export interface RaiseParams {
  /** The area's triangles: nine numbers each (three corners), in mm. */
  area?: number[];
  /** What was drawn to pick it, when nothing else was done (One panel, Grow and Shrink go by the triangles). */
  marks?: AreaMark[];
  /** Older form: the triangles by number, as runs (as Delete). The engine still takes it. */
  faces?: number[];
  /** How far: out along the surface's facing (positive) or in (negative), in mm. */
  by: number;
  /** How wide the blend round the area is, in mm (0: a real step). */
  soft?: number;
  /** The wall kept behind a sunk area, in mm. */
  minWall?: number;
}
