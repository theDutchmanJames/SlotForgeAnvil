// Shape and finish: smoothing, and adding a part from a file.
// Car frame: X along (front low), Y across (centre line 0), Z up.
import { bounds } from './bounds.ts';
import type { AreaMark } from './drawnarea.ts';
import type { Mesh, Vec3 } from './types.ts';

/** One dab of the smoothing brush: its middle and its reach. */
export interface SmoothStroke {
  at: Vec3;
  radius: number;
}
export interface SmoothParams {
  strokes?: SmoothStroke[];
  /** The area that was selected. */
  marks?: AreaMark[];
  /** In an older project. Runs of faces: first face, count, first face, count, ... */
  faces?: number[] | null;
  strength?: number;
  keepEdges?: boolean;
  protect?: boolean;
}
/** Where an added part goes (see placePart). mirror: the part itself is its mirror image, before it is turned; pair adds one on the other side. */
export interface PartPlace {
  x?: number;
  y?: number;
  z?: number;
  rx?: number;
  ry?: number;
  rz?: number;
  scale?: number;
  mirror?: boolean;
  pair?: boolean;
}
export interface AddPartParams {
  part: string;
  name?: string;
  place?: PartPlace;
  join?: boolean;
  /** Anvil 2.0: the gap under the part filled down to the body where no wider than this (0: none). */
  fill?: number;
  /** Anvil 2.0: a round of this size where the part meets the body (0: none). */
  fillet?: number;
}

// ------------------------------------------------------------ smooth

// ------------------------------------------------------------ caps

// Earcut leaves out points that lie in a straight line along an outline. The
// triangles round them would leave a crack: put each left-out point back into
// the triangle edge it lies on. rings: the point count of each outline, in
// the order their points were given (outer first, then the holes).
export function keepAllPoints(tris: number[][], rings: number[]): number[][] {
  const n = rings.reduce((s, k) => s + k, 0);
  const used = new Uint8Array(n);
  for (const t of tris) for (const i of t) used[i] = 1;
  if (used.every(Boolean)) return tris;
  const ringOf = new Int32Array(n), start: number[] = [];
  let s = 0;
  rings.forEach((k, r) => {
    start.push(s);
    ringOf.fill(r, s, s + k);
    s += k;
  });
  const after = (i: number): number => {
    const r = ringOf[i];
    return i + 1 < start[r] + rings[r] ? i + 1 : start[r];
  };
  // The points left out between a and b, walking forward along their outline.
  const between = (a: number, b: number): number[] | null => {
    if (ringOf[a] !== ringOf[b]) return null;
    const out: number[] = [];
    for (let i = after(a); i !== b; i = after(i)) {
      if (used[i] || i === a) return null;
      out.push(i);
    }
    return out;
  };
  const out: number[][] = [];
  const queue = tris.map((t) => [...t]);
  while (queue.length) {
    const t = queue.pop()!;
    let split = false;
    for (let k = 0; k < 3 && !split; k++) {
      const a = t[k], b = t[(k + 1) % 3], o = t[(k + 2) % 3];
      let chain = between(a, b);
      if (!chain?.length) {
        const back = between(b, a);
        chain = back?.length ? back.reverse() : null;
      }
      if (!chain?.length) continue;
      const run = [a, ...chain, b];
      for (let i = 0; i < run.length - 1; i++) queue.push([run[i], run[i + 1], o]);
      for (const i of chain) used[i] = 1;
      split = true;
    }
    if (!split) out.push(t);
  }
  return out;
}

// ------------------------------------------------------------ add a part

/** The part as its other side: a left one is a right one. */
export function mirrorPart({ positions, indices }: Mesh): Mesh {
  const idx = Uint32Array.from(indices);
  for (let f = 0; f < idx.length; f += 3) [idx[f + 1], idx[f + 2]] = [idx[f + 2], idx[f + 1]];
  return { positions: Float32Array.from(positions, (v, n) => (n % 3 === 1 ? -v : v)), indices: idx };
}
/** The part's file as the engine gets it, which places it and adds the one on the other side itself. */
export const partToPlace = (part: Mesh, place: PartPlace | undefined): Mesh => (place?.mirror ? mirrorPart(part) : part);

// Where an added part goes. The part's own file is first put with the middle
// of its base at 0, then scaled, turned (round Z, then Y, then X) and moved.
export function placePart(part: Mesh, { x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0, scale = 1 }: PartPlace): Mesh {
  const b = bounds(part.positions);
  const c = [(b.min[0] + b.max[0]) / 2, (b.min[1] + b.max[1]) / 2, b.min[2]];
  const rad = (d: number) => (d * Math.PI) / 180;
  const [cx, sx] = [Math.cos(rad(rx)), Math.sin(rad(rx))], [cy, sy] = [Math.cos(rad(ry)), Math.sin(rad(ry))], [cz, sz] = [Math.cos(rad(rz)), Math.sin(rad(rz))];
  const src = part.positions;
  const out = new Float32Array(src.length);
  for (let n = 0; n < src.length; n += 3) {
    let p: Vec3 = [(src[n] - c[0]) * scale, (src[n + 1] - c[1]) * scale, (src[n + 2] - c[2]) * scale];
    p = [p[0] * cz - p[1] * sz, p[0] * sz + p[1] * cz, p[2]];
    p = [p[0] * cy + p[2] * sy, p[1], -p[0] * sy + p[2] * cy];
    p = [p[0], p[1] * cx - p[2] * sx, p[1] * sx + p[2] * cx];
    out[n] = p[0] + x;
    out[n + 1] = p[1] + y;
    out[n + 2] = p[2] + z;
  }
  return { positions: out, indices: part.indices };
}

// The part as placed, and its mirror image across the centre line if asked.
export function partPieces(part: Mesh, place: PartPlace): Mesh[] {
  const a = placePart(partToPlace(part, place), place);
  return place.pair ? [a, mirrorPart(a)] : [a];
}
