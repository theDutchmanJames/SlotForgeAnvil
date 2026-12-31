// What the page still needs for fine detail: the settings of Panel lines and Text, the frame a
// text or stamp stands in (for its outline in the view), and the letters of Anvil 1 that the
// windows' own code uses. The tools themselves are in the engine (engine/src/details.cpp).
import type { AreaMark } from './drawnarea.ts';
import type { Vec2, Vec3 } from './types.ts';

export interface GrooveOptions {
  radius?: number;
  min?: number;
  /** Anvil 2.0: the shortest groove taken for a panel line (mm). */
  shortest?: number;
}
export interface PanelLineOptions extends GrooveOptions {
  depth?: number;
  /** Anvil 2.0 (the engine): the groove cut as a clean V or U of this width (a step without it deepens as Anvil 1 did). */
  profile?: 'v' | 'u';
  width?: number;
  /** Anvil 2.0: the shortest groove taken for a panel line (mm); shorter dips are left alone. */
  shortest?: number;
  /** Anvil 2.0: an even layer kept behind the groove, at least minWall (mm). */
  backing?: boolean;
  minWall?: number;
  /** The area that was selected; none: the whole body. */
  marks?: AreaMark[];
  /** In an older project: pairs of first face and face count. */
  faces?: ArrayLike<number> | null;
  /** How many triangles the body had when the selection was made (a change before it is noticed). */
  facesOf?: number;
}
/** Where a text sits on the body. */
export interface TextPlacement {
  at: Vec3;
  normal: Vec3;
  up?: Vec3;
  angle?: number;
}
export interface TextItem extends TextPlacement {
  flip?: boolean;
  /** Outlines in mm round the middle. */
  polys?: Vec2[][];
  mode?: 'raise' | 'cut';
  depth: number;
}
export interface TextOptions {
  texts?: TextItem[];
  grain?: number | null;
  edge?: number;
  /** Less wall than this left behind something cut in is warned about (mm). */
  minWall?: number;
  /** What a warning calls item i (Text 1, Text 2… to start with). */
  name?: (i: number) => string;
}
/** A text's frame: middle o, facing n, letters along u, upright along v. */
export interface TextFrame {
  o: Vec3;
  n: Vec3;
  u: Vec3;
  v: Vec3;
}

// ------------------------------------------------------------ shared

// ------------------------------------------------------------ text

// A text's frame on the body: middle `at`, facing out along `normal`, its
// letters upright along `up`, turned by `angle` degrees.
export function textFrame(t: TextPlacement): TextFrame {
  const n = unit(t.normal)!;
  let up: Vec3 = t.up ?? [0, 0, 1];
  let v = unit(sub(up, scale(n, dot(up, n))));
  if (!v) v = unit(sub([1, 0, 0], scale(n, n[0])));
  let u = cross(v!, n);
  const a = ((t.angle ?? 0) * Math.PI) / 180;
  if (a) {
    const ca = Math.cos(a), sa = Math.sin(a);
    const u2 = add(scale(u, ca), scale(v!, sa)), v2 = add(scale(v!, ca), scale(u, -sa));
    u = u2;
    v = v2;
  }
  return { o: t.at, n, u, v: v! };
}
const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const scale = (a: Vec3, s: number): Vec3 => [a[0] * s, a[1] * s, a[2] * s];
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = (a: Vec3): Vec3 | null => {
  const l = Math.hypot(...a);
  return l > 1e-12 ? (a.map((x) => x / l) as Vec3) : null;
};
