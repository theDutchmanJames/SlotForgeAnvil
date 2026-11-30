// Shapes the geometry modules share. Type-only: nothing here runs.

/** A point or direction: x along the car (front at low x), y across, z up. */
export type Vec3 = [number, number, number];
/** A point on a plane, such as a window outline seen along its normal. */
export type Vec2 = [number, number];
/** A triangle mesh: three floats per vertex, three vertex numbers per triangle. */
export interface Mesh {
  positions: Float32Array;
  indices: Uint32Array;
}
/** What a step gives back: the mesh, and anything it wants to say about it. */
export interface StepResult extends Mesh {
  warnings?: string[];
}
