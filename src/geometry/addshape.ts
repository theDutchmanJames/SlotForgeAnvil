// Add or cut a shape: a box, a round (cylinder) or a wedge, placed on the
// body. Added, it becomes part of the body (an air dam, a splitter, a bulge
// to build on); cut, it takes the body away where it reaches (a vent, a
// duct, a scoop's mouth, a hole).
// The engine joins or cuts it on every body, open ones too (engine/src/adds.cpp);
// here are its settings and how it looks in the view.
// Car frame: X along (front low), Y across (centre line 0), Z up.
import type { Mesh, Vec3 } from './types.ts';

export type ShapeKind = 'box' | 'round' | 'wedge' | 'rbox' | 'naca';
export interface ShapeParams {
  kind: ShapeKind;
  mode: 'add' | 'cut';
  /** Its middle. */
  at: number[];
  /** Length (along the car), width (across), height, before it is turned. */
  size: number[];
  /** Turned round Z, then tilted round Y, then leant round X, in degrees. */
  turn?: number[];
  /** The same on the other side of the centre line. */
  pair?: boolean;
  /** Rounded box: the corners' radius. */
  radius?: number;
  /** Anvil 2.0: sitting on the surface (its base where clicked, the gap under it filled) or half in, half out (as Anvil 1). */
  seat?: 'surface' | 'half';
  /** Anvil 2.0: a round of this size where an added shape meets the body (0: none). */
  fillet?: number;
  /** Anvil 2.0: a cut right through, or a pocket this deep with a layer of wall kept behind it. */
  cut?: 'through' | 'pocket';
  depth?: number;
  minWall?: number;
}

export function checkShape(p: ShapeParams): void {
  if (!['box', 'round', 'wedge', 'rbox', 'naca'].includes(p.kind)) throw Error('Choose a box, a round, a wedge, a rounded box or a NACA duct.');
  if (p.mode !== 'add' && p.mode !== 'cut') throw Error('Choose whether the shape is added or cut.');
  if (!(p.at?.length === 3 && p.at.every(Number.isFinite))) throw Error('Place the shape on the body first.');
  if (!(p.size?.length === 3 && p.size.every((x) => Number.isFinite(x) && x >= 0.2 && x <= 500))) throw Error('Give the shape a length, width and height between 0.2 and 500 mm.');
  if (p.turn && !(p.turn.length === 3 && p.turn.every((x) => Number.isFinite(x) && Math.abs(x) <= 360))) throw Error('The turn of the shape is damaged: set it again.');
}

// The shape's own frame: unit axes (along, across, up) after turning.
function frame(turn: number[] = [0, 0, 0]): [Vec3, Vec3, Vec3] {
  const rad = (d: number) => (d * Math.PI) / 180;
  const [cx, sx] = [Math.cos(rad(turn[0])), Math.sin(rad(turn[0]))];
  const [cy, sy] = [Math.cos(rad(turn[1])), Math.sin(rad(turn[1]))];
  const [cz, sz] = [Math.cos(rad(turn[2])), Math.sin(rad(turn[2]))];
  // As Add part turns a part: round Z, then Y, then X.
  const rot = (p: Vec3): Vec3 => {
    let q: Vec3 = [p[0] * cz - p[1] * sz, p[0] * sz + p[1] * cz, p[2]];
    q = [q[0] * cy + q[2] * sy, q[1], -q[0] * sy + q[2] * cy];
    return [q[0], q[1] * cx - q[2] * sx, q[1] * sx + q[2] * cx];
  };
  return [rot([1, 0, 0]), rot([0, 1, 0]), rot([0, 0, 1])];
}

const SIDES = 48;
/** The shape as a closed mesh, placed (one, or two with pair). */
export function shapeMeshes(p: ShapeParams): Mesh[] {
  const [hx, hy, hz] = p.size.map((x) => x / 2);
  const local: number[][] = [], tris: number[] = [];
  // A prism over an outline (counter-clockwise, seen from above): its bottom at
  // bottom(x, y), its top at top(x, y), the outline's points between.
  const prism = (ring: number[][], bottom: (x: number, y: number) => number, top: (x: number, y: number) => number) => {
    const n = ring.length;
    for (const [x, y] of ring) local.push([x, y, bottom(x, y)], [x, y, top(x, y)]);
    let cx = 0, cy = 0;
    for (const [x, y] of ring) (cx += x / n), (cy += y / n);
    const b = local.push([cx, cy, bottom(cx, cy)]) - 1, t = local.push([cx, cy, top(cx, cy)]) - 1;
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      tris.push(i * 2, j * 2, j * 2 + 1, i * 2, j * 2 + 1, i * 2 + 1, b, j * 2, i * 2, t, i * 2 + 1, j * 2 + 1);
    }
  };
  if (p.kind === 'round') {
    for (let i = 0; i < SIDES; i++) {
      const a = (i / SIDES) * Math.PI * 2;
      local.push([Math.cos(a) * hx, Math.sin(a) * hy, -hz], [Math.cos(a) * hx, Math.sin(a) * hy, hz]);
    }
    const bot = local.push([0, 0, -hz]) - 1, top = local.push([0, 0, hz]) - 1;
    for (let i = 0; i < SIDES; i++) {
      const j = (i + 1) % SIDES;
      tris.push(i * 2, j * 2, j * 2 + 1, i * 2, j * 2 + 1, i * 2 + 1, bot, j * 2, i * 2, top, i * 2 + 1, j * 2 + 1);
    }
  } else if (p.kind === 'rbox') {
    // A box with rounded corners (seen from above): its outline, then a prism.
    const r = Math.max(0, Math.min(p.radius ?? Math.min(hx, hy) * 0.3, hx, hy) - 1e-3);
    const ring: number[][] = [];
    for (const [cx, cy, a0] of [[hx - r, hy - r, 0], [-hx + r, hy - r, 90], [-hx + r, -hy + r, 180], [hx - r, -hy + r, 270]] as const)
      for (let k = 0; k <= 8; k++) {
        const a = ((a0 + (k / 8) * 90) * Math.PI) / 180;
        ring.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]);
      }
    prism(ring, () => -hz, () => hz);
  } else if (p.kind === 'naca') {
    // A NACA submerged duct: narrow at its front, its walls opening out in the
    // classic curve to its mouth at the rear; its floor a ramp from the top at
    // the front down to the bottom at the mouth.
    const half = [0.083, 0.158, 0.236, 0.312, 0.388, 0.464, 0.54, 0.616, 0.692, 0.768, 0.844, 0.92, 1];
    const n = half.length - 1;
    const ring: number[][] = [];
    for (let i = 0; i <= n; i++) ring.push([-hx + (2 * hx * i) / n, half[i]! * hy]);
    for (let i = n; i >= 0; i--) ring.push([-hx + (2 * hx * i) / n, -half[i]! * hy]);
    prism(ring, (x) => hz - (2 * hz * (x + hx)) / (2 * hx), () => hz);
  } else if (p.kind === 'wedge') {
    // Low and sharp at the front, full height at the rear: a ramp.
    local.push([-hx, -hy, -hz], [hx, -hy, -hz], [hx, hy, -hz], [-hx, hy, -hz], [hx, -hy, hz], [hx, hy, hz]);
    tris.push(0, 2, 1, 0, 3, 2, 1, 2, 5, 1, 5, 4, 0, 1, 4, 3, 5, 2, 0, 4, 5, 0, 5, 3);
  } else {
    for (const z of [-hz, hz]) for (const [x, y] of [[-hx, -hy], [hx, -hy], [hx, hy], [-hx, hy]]) local.push([x, y, z]);
    tris.push(0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4, 1, 2, 6, 1, 6, 5, 2, 3, 7, 2, 7, 6, 3, 0, 4, 3, 4, 7);
  }
  const [u, v, w] = frame(p.turn);
  // Sitting on the surface: its base where it was placed (else its middle).
  const lift = p.seat === 'surface' ? hz : 0;
  const place = (mirror: boolean): Mesh => {
    const pos = new Float32Array(local.length * 3);
    local.forEach((q, i) => {
      for (let k = 0; k < 3; k++) pos[i * 3 + k] = p.at[k] + q[0] * u[k] + q[1] * v[k] + (q[2] + lift) * w[k];
      if (mirror) pos[i * 3 + 1] = -pos[i * 3 + 1];
    });
    const idx = Uint32Array.from(tris);
    if (mirror) for (let f = 0; f < idx.length; f += 3) [idx[f + 1], idx[f + 2]] = [idx[f + 2], idx[f + 1]];
    return { positions: pos, indices: idx };
  };
  return p.pair ? [place(false), place(true)] : [place(false)];
}
