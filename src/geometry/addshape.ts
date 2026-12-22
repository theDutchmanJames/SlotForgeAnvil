// Add or cut a shape: a box, a round (cylinder) or a wedge, placed on the
// body. Added, it becomes part of the body (an air dam, a splitter, a bulge
// to build on); cut, it takes the body away where it reaches (a vent, a
// duct, a scoop's mouth, a hole).
// Where the body is a closed solid the shape is joined or cut cleanly by the
// geometry library. On an open or hollow body an added shape is kept as its
// own piece overlapping the body (the slicer joins them), and a cut opens
// the wall where the shape meets it, with the edge closed as for Cut along a line.
// Car frame: X along (front low), Y across (centre line 0), Z up.
import { clip } from './arches.ts';
import { closeCutEdge, dropCrumbs, fillPinholes, solidAt } from './linecut.ts';
import { nearestPoint } from './rays.ts';
import { fromSolid, toSolid } from './shellwall.ts';
import { keepTaped } from './tape.ts';
import { joinMeshes, pairEdges, partsOf } from './topology.ts';
import type { Field, Tape } from './tape.ts';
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
export interface ShapeInfo {
  how: 'solid' | 'piece' | 'opening';
  pieces: number;
  rims?: number;
  open?: number;
  /** Sides (and a floor) were made for the hole from the shape. */
  pocket?: boolean;
  warnings?: string[];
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
/** The shape's up (its height's direction) after turning. */
export const shapeUp = (p: ShapeParams): Vec3 => frame(p.turn)[2];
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

/** > 0 inside the shape (or its pair), by about the distance to its surface. */
export function shapeField(p: ShapeParams): Field {
  const [hx, hy, hz] = p.size.map((x) => x / 2);
  const [u, v, w] = frame(p.turn);
  const slope = Math.hypot(2 * hx, 2 * hz) || 1;
  // The round's sides: a corner and the outward facing of each.
  const ring: number[][] = [];
  for (let i = 0; i < SIDES; i++) {
    const a = (i / SIDES) * Math.PI * 2, b = ((i + 1) / SIDES) * Math.PI * 2;
    const ax = Math.cos(a) * hx, ay = Math.sin(a) * hy, bx = Math.cos(b) * hx, by = Math.sin(b) * hy;
    const l = Math.hypot(by - ay, ax - bx) || 1;
    ring.push([ax, ay, (by - ay) / l, (ax - bx) / l]);
  }
  // Sitting on the surface: its base where it was placed, as the mesh is (shapeMeshes).
  const lift = p.seat === 'surface' ? hz : 0;
  const rr = Math.max(0, Math.min(p.radius ?? Math.min(hx, hy) * 0.3, hx, hy) - 1e-3);
  const NACA = [0.083, 0.158, 0.236, 0.312, 0.388, 0.464, 0.54, 0.616, 0.692, 0.768, 0.844, 0.92, 1];
  const one = (q: ArrayLike<number>, my: number) => {
    const d = [q[0] - p.at[0], q[1] * my - p.at[1], q[2] - p.at[2]];
    const x = d[0] * u[0] + d[1] * u[1] + d[2] * u[2];
    const y = d[0] * v[0] + d[1] * v[1] + d[2] * v[2];
    const z = d[0] * w[0] + d[1] * w[1] + d[2] * w[2] - lift;
    const box = Math.min(hx - Math.abs(x), hy - Math.abs(y), hz - Math.abs(z));
    if (p.kind === 'box') return box;
    if (p.kind === 'rbox') {
      // inside a rounded rectangle (seen from above), and between top and bottom
      const qx = Math.abs(x) - (hx - rr), qy = Math.abs(y) - (hy - rr);
      const sd = Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - rr;
      return Math.min(hz - Math.abs(z), -sd);
    }
    if (p.kind === 'naca') {
      // narrow at the front, opening to the mouth at the rear; the floor a ramp from the
      // top at the front down to the bottom at the mouth (as the mesh)
      const t = Math.min(1, Math.max(0, (x + hx) / (2 * hx))) * (NACA.length - 1);
      const i = Math.min(NACA.length - 2, Math.floor(t));
      const half = (NACA[i]! + (NACA[i + 1]! - NACA[i]!) * (t - i)) * hy;
      const floor = hz - 2 * hz * ((x + hx) / (2 * hx));
      return Math.min(hx - Math.abs(x), half - Math.abs(y), hz - z, (z - floor) * ((2 * hx) / slope));
    }
    if (p.kind === 'round') {
      // The same many-sided outline as the mesh, so its sides read as on it.
      let side = Infinity;
      for (const [vx, vy, nx, ny] of ring) side = Math.min(side, (vx - x) * nx + (vy - y) * ny);
      return Math.min(hz - Math.abs(z), side);
    }
    // Under the ramp: from the bottom at the front to the top at the rear.
    const under = ((2 * hz * (x + hx)) / (2 * hx) - (z + hz)) * ((2 * hx) / slope);
    return Math.min(box, under);
  };
  return p.pair ? (q) => Math.max(one(q, 1), one(q, -1)) : (q) => one(q, 1);
}

// The shape cut into small even triangles (the sides of the hole follow
// the body's surface closely where they meet it).
function evenly(m: Mesh): Mesh {
  let pos = Array.from(m.positions), tri = Array.from(m.indices);
  let area = 0;
  const at = (v: number) => [pos[v * 3], pos[v * 3 + 1], pos[v * 3 + 2]];
  for (let i = 0; i < tri.length; i += 3) {
    const a = at(tri[i]), b = at(tri[i + 1]), c = at(tri[i + 2]);
    const u = b.map((x, k) => x - a[k]), w = c.map((x, k) => x - a[k]);
    area += Math.hypot(u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]) / 2;
  }
  const cell = Math.max(0.25, Math.sqrt(area / 8000));
  for (let round = 0; round < 10; round++) {
    const mid = new Map<string, number>();
    const len = (a: number, b: number) => Math.hypot(...at(a).map((x, k) => x - at(b)[k]));
    const split = (a: number, b: number) => {
      const key = a < b ? `${a},${b}` : `${b},${a}`;
      let id = mid.get(key);
      if (id === undefined) {
        id = pos.length / 3;
        pos.push(...at(a).map((x, k) => (x + at(b)[k]) / 2));
        mid.set(key, id);
      }
      return id;
    };
    if (!tri.some((_, i) => i % 3 === 0 && Math.max(len(tri[i], tri[i + 1]), len(tri[i + 1], tri[i + 2]), len(tri[i + 2], tri[i])) > cell)) break;
    // Every triangle in four, so neighbours stay joined.
    const out: number[] = [];
    for (let i = 0; i < tri.length; i += 3) {
      const [a, b, c] = [tri[i], tri[i + 1], tri[i + 2]];
      const ab = split(a, b), bc = split(b, c), ca = split(c, a);
      out.push(a, ab, ca, ab, b, bc, ca, bc, c, ab, bc, ca);
    }
    tri = out;
  }
  return { positions: Float32Array.from(pos), indices: Uint32Array.from(tri) };
}

// Whether a piece meets the body: the body's surface comes within it (the
// nearest point of the body to one of its corners lies inside it), or it
// comes within 0.1 mm of the body.
function touches(body: Mesh, piece: Mesh, f: Field): boolean {
  const near = nearestPoint(body.positions, body.indices);
  const P = piece.positions, n = P.length / 3;
  const step = Math.max(1, Math.floor(n / 400));
  for (let i = 0; i < n; i += step) {
    const hit = near([P[i * 3], P[i * 3 + 1], P[i * 3 + 2]]);
    if (hit && (hit.d < 0.1 || f(hit.at) > -0.05)) return true;
  }
  return false;
}

const partCount = (m: Mesh) => partsOf(m.indices.length / 3, pairEdges(m.indices, m.positions.length / 3, m.positions).twins).sizes.length;

// Where round the shape a point lies (its angle round the shape's up axis),
// to tell the outer and inner edges of one opening.
function aroundShape(p: ShapeParams) {
  const [u, v] = frame(p.turn);
  return (q: ArrayLike<number>) => {
    const my = p.pair && q[1] * p.at[1] < 0 ? -1 : 1;
    const d = [q[0] - p.at[0], q[1] * my - p.at[1], q[2] - p.at[2]];
    const a = Math.atan2(d[0] * v[0] + d[1] * v[1] + d[2] * v[2], d[0] * u[0] + d[1] * u[1] + d[2] * u[2]);
    return a + (my < 0 ? 10 : 0);
  };
}

export function applyShape(mesh: Mesh, params: ShapeParams, { tape }: { tape?: Tape } = {}): Mesh & { info: ShapeInfo } {
  checkShape(params);
  return applyPieces(mesh, shapeMeshes(params), shapeField(params), aroundShape(params), params.mode, tape, 'The shape');
}

/**
 * Join closed pieces to the body or cut them out of it (shared by the shapes
 * and the tubes). f: > 0 inside the pieces; around: where along their outline
 * a point lies (to pair the outer and inner edges of one opening).
 */
export function applyPieces(mesh: Mesh, pieces: Mesh[], f: Field, around: (q: ArrayLike<number>) => number, mode: 'add' | 'cut', tape: Tape | undefined, what: string, tol = 1e-3): Mesh & { info: ShapeInfo } {
  // A closed solid body: joined or cut cleanly.
  let body = null as ReturnType<typeof toSolid> | null;
  if (!tape?.length)
    try {
      body = toSolid(mesh);
    } catch {
      body = null;
    }
  if (body) {
    const made: ReturnType<typeof toSolid>[] = [body];
    try {
      let out = body;
      for (const piece of pieces) {
        const s = toSolid(piece);
        made.push(s);
        out = mode === 'add' ? out.add(s) : out.subtract(s);
        made.push(out);
      }
      const m = fromSolid(out);
      if (!m.indices.length) throw Error('This would take away all of the body.');
      // The library goes over the whole body: where the body touches itself
      // (thin spots far from the shape) it can come apart into loose bits.
      // Then the shape is made where it is only, as on an open body.
      if (partCount(m) <= partCount(mesh) + (mode === 'add' ? pieces.length : 0)) return { ...m, info: { how: 'solid', pieces: pieces.length } };
    } finally {
      for (const s of new Set(made)) s.delete();
    }
  }
  if (mode === 'add') {
    const m = joinMeshes([mesh, ...pieces]);
    const loose = pieces.filter((pc) => !touches(mesh, pc, f)).length;
    const warnings = loose ? [`${what} does not reach the body${pieces.length > 1 ? ` on ${loose === pieces.length ? 'either side' : 'one side'}` : ''}: it would print loose. Move it onto the body.`] : undefined;
    return { positions: m.positions, indices: m.indices, info: { how: 'piece', pieces: pieces.length, ...(warnings ? { warnings } : {}) } };
  }
  // Not a closed solid (or the library would break it up): the shape is cut
  // where it is only. The body's surface inside the shape goes, and the part
  // of the shape that lies within the body's material becomes the sides and
  // floor of the hole: a pocket where it stops in the wall, a clean hole with
  // walls where it goes through. On a single skin there is no material, so
  // the hole is left open.
  const r = clip(mesh, keepTaped(f, tape), true);
  if (!r.removed) throw Error(`${what} does not reach the body. Move it onto the body.`);
  const solid = solidAt(mesh);
  const inMaterial: Field = (q) => (solid([q[0], q[1], q[2]]) ? -1 : 1);
  const walls: Mesh[] = [];
  for (const piece of pieces) {
    const w = clip(evenly(piece), inMaterial, false);
    if (!w.indices.length) continue;
    const idx = Uint32Array.from(w.indices);
    // Facing out of the material: into the hole.
    for (let k = 0; k < idx.length; k += 3) [idx[k + 1], idx[k + 2]] = [idx[k + 2], idx[k + 1]];
    walls.push({ positions: w.positions, indices: idx });
  }
  const joined = joinMeshes([{ positions: r.positions, indices: r.indices }, ...walls]);
  const closed = closeCutEdge(joined, f, around, () => false, tol);
  const tidy = dropCrumbs(closed.mesh, f);
  // Pinholes left along the seam (a triangle or two the material test
  // missed): filled.
  const sealed = fillPinholes(tidy.mesh, f);
  return { ...sealed.mesh, info: { how: 'opening', pieces: pieces.length, rims: closed.rims, open: Math.max(0, closed.open - sealed.filled), pocket: walls.length > 0 } };
}
