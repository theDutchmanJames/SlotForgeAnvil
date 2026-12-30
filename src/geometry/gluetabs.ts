// Glue tabs: small strips on the inside of the wall at a cut, one with their piece
// and sticking out past the cut, so the other piece slides over them when the two are
// glued back together. The engine finds where they can go and makes them, for the
// view as well as for the cut (engine/src/gluetabs.cpp); here is what they are set with.

/** A tab's shape in mm: width along the edge, reach past the cut, strip thickness, and the gap to the other wall. */
export interface GlueShape {
  width: number;
  reach: number;
  thick: number;
  clearance: number;
}
/** A tab, at s (0..1) along all of the cut's inside edge that can hold one. */
export interface GlueTab {
  s: number;
}

export const GLUE_DEFAULTS: GlueShape = { width: 6, reach: 4, thick: 0.8, clearance: 0.15 };

// n tabs spread evenly along the inside edge.
export const spreadTabs = (n: number): GlueTab[] => Array.from({ length: n }, (_, i) => ({ s: Math.round(((i + 0.5) / n) * 1e4) / 1e4 }));
