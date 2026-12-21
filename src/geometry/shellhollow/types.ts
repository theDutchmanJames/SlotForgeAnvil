// The Shell Hollow's settings and what it says about its result.
// Shell: the outer skin kept exactly, a wall inwards from it as thick as set,
// everything further in taken away; the wheel arches cut out square from the
// chassis's tyres; one printable piece.

/** One axle's tyres, as the chassis has them (mm): diameter, width, how far out each tyre's middle is. */
export interface ShellTyres {
  diameter: number;
  width: number;
  inOut: number;
}
/** Where the wheels are (car frame, mm): copied from the project's chassis when the step is made or updated. */
export interface ShellChassis {
  frontX: number;
  wheelbase: number;
  front: ShellTyres;
  rear: ShellTyres;
}
/** The Shell Hollow's settings (the Hollow step with method 'shell'). */
export interface ShellHollowParams {
  method: 'shell';
  /** The wall, mm. */
  wall: number;
  /** The wheels the arches are cut for; none set: no arch is cut (Shell asks for a chassis). */
  chassis?: ShellChassis | null;
}
/** A piece that was not joined to the body, dropped: its size and where it was. */
export interface ShellLoose {
  volume: number;
  from: [number, number, number];
  to: [number, number, number];
}
/** One wheel arch cut out: its side (+1 / -1, along y) and its run along the car. */
export interface ShellArch {
  side: number;
  x0: number;
  x1: number;
  /** The tyre stands beside the body (an open wheel): no arch to cut. */
  open?: boolean;
}
/** What the Shell Hollow says about its result. */
export interface ShellHollowInfo {
  method: 'shell';
  /** Triangles of the model kept as the outer skin, of all the model's triangles (`triangles`). */
  outer: number;
  triangles: number;
  /** The arches cut (and open wheels found); empty when no chassis was given. */
  arches: ShellArch[];
  /** A chassis was given. */
  chassis: boolean;
  /** Pieces not joined to the body, dropped. */
  loose: ShellLoose[];
  /** Built in this many sections along the car (1: all at once). */
  sections: number;
  /** The grid cell used, mm. */
  cell: number;
  /** A dense model: its outside laid on the original from the wall's surface, not a layer under every face. */
  outsideLaid?: boolean;
}
