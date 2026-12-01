// Window bucks on one plate, ready for the vacuum former: the bucks packed in
// rows on a flat base plate (a window and its mirrored twin side by side, the
// longest first, in the rows that make the smallest plate), with holes through
// the plate in the gaps beside the bucks, for the vacuum to pull the sheet
// down round each one.
// Each buck stands on z = 0 when it comes in; on the plate it stands on top.
import { prism } from './mounts.ts';
import { joinMeshes } from './topology.ts';
import type { Mesh, Vec2, Vec3 } from './types.ts';

export type PlateOptions = typeof PLATE_DEFAULTS;
/** Where each piece goes in its row, and the size of all the rows. */
export interface RowPacking {
  at: Vec2[];
  width: number;
  length: number;
}
/** A buck's footprint on the plate: [x0, y0, x1, y1]. */
export type PlateRect = [number, number, number, number];
export interface PlateResult {
  mesh: Mesh;
  info: { size: Vec3; holes: number; bucks: number; fits: boolean | null; warnings: string[] };
}
interface Box {
  lo: Vec3;
  hi: Vec3;
  w: number;
  l: number;
}
interface Unit {
  items: number[];
  w: number;
  l: number;
}

// thick: the plate; border: plate round the bucks; gap: between the bucks;
// hole: the vacuum holes' diameter (0: none); formerW, formerL: the vacuum
// former's plate, to check it fits (0: not checked).
export const PLATE_DEFAULTS = { thick: 2.4, border: 5, gap: 4, hole: 3, formerW: 0, formerL: 0 };

const boxOf = (m: Mesh): Box => {
  const lo: Vec3 = [Infinity, Infinity, Infinity], hi: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (let v = 0; v < m.positions.length; v++) (lo[v % 3] = Math.min(lo[v % 3], m.positions[v])), (hi[v % 3] = Math.max(hi[v % 3], m.positions[v]));
  return { lo, hi, w: hi[0] - lo[0], l: hi[1] - lo[1] };
};

// Rows along X, no longer than `max`, stacked along Y; pieces keep their order.
export function packRows(sizes: Vec2[], gap: number, max: number): RowPacking {
  const at: Vec2[] = [];
  let x = 0, y = 0, row = 0;
  for (const [w, l] of sizes) {
    if (x > 0 && x + w > max + 1e-9) (x = 0), (y += row + gap), (row = 0);
    at.push([x, y]);
    x += w + gap;
    row = Math.max(row, l);
  }
  const width = Math.max(0, ...sizes.map(([w], i) => at[i][0] + w));
  return { at, width, length: y + row };
}

// The holes: in the gaps, close beside the bucks, spread out, and clear of
// the bucks and the plate's edge. rects: the bucks' footprints [x0, y0, x1, y1].
export function plateHoles(rects: PlateRect[], W: number, L: number, d: number): Vec2[] {
  if (!(d > 0)) return [];
  const r = d / 2, clear = r + 0.8, edge = r + 1.2, spacing = Math.max(8, 4 * d);
  const away = (x: number, y: number) => Math.min(...rects.map(([x0, y0, x1, y1]) => Math.hypot(Math.max(x0 - x, 0, x - x1), Math.max(y0 - y, 0, y - y1))));
  const spots: Vec3[] = [];
  for (let x = edge; x <= W - edge + 1e-9; x += 0.5)
    for (let y = edge; y <= L - edge + 1e-9; y += 0.5) {
      const a = away(x, y);
      if (a >= clear) spots.push([x, y, a]);
    }
  // Nearest the bucks first, each one far enough from those already taken.
  spots.sort((p, q) => p[2] - q[2]);
  const taken: Vec2[] = [];
  for (const [x, y, a] of spots) {
    if (a > clear + d) break;
    if (taken.every(([u, v]) => Math.hypot(u - x, v - y) >= spacing)) taken.push([x, y]);
  }
  return taken;
}

// pieces: the window bucks, each standing on z = 0. Returns the plate with
// the bucks on it, standing on z = 0, and what it is like.
export function onePlate(pieces: Mesh[], opts: Partial<PlateOptions> = {}): PlateResult | null {
  const o = { ...PLATE_DEFAULTS, ...opts };
  if (!pieces.length) return null;
  const boxes = pieces.map(boxOf);
  // Units: a buck, or a buck and its mirrored twin (the next one, the same size) side by side.
  const units: Unit[] = [];
  for (let i = 0; i < boxes.length; i++) {
    const a = boxes[i], b = boxes[i + 1];
    if (b && Math.abs(a.w - b.w) < 0.2 && Math.abs(a.l - b.l) < 0.2) {
      units.push({ items: [i, i + 1], w: a.w + o.gap + b.w, l: Math.max(a.l, b.l) });
      i++;
    } else units.push({ items: [i], w: a.w, l: a.l });
  }
  // The longest first, so each row is filled with bucks alike.
  units.sort((a, b) => b.l - a.l || b.w - a.w);
  // Rows as long as the former allows (its longer side), else the row length that makes the smallest plate.
  const widest = Math.max(...units.map((u) => u.w));
  const total = units.reduce((a, u) => a + u.w + o.gap, 0);
  const formerLong = Math.max(o.formerW, o.formerL), formerShort = Math.min(o.formerW, o.formerL);
  let pack: (RowPacking & { score: number }) | null = null;
  for (let k = 0; k <= 24; k++) {
    const max = widest + ((total - widest) * k) / 24;
    const p = packRows(units.map((u): Vec2 => [u.w, u.l]), o.gap, max);
    const W = p.width + 2 * o.border, L = p.length + 2 * o.border;
    const fits = formerLong > 0 && formerShort > 0 ? Math.max(W, L) <= formerLong + 1e-9 && Math.min(W, L) <= formerShort + 1e-9 : true;
    // Smallest area; a long thin plate counts as a little bigger, and one that fits the former always wins.
    const score = (fits ? 0 : 1e9) + W * L * (1 + 0.15 * Math.abs(Math.log(W / L)));
    if (!pack || score < pack.score) pack = { ...p, score };
  }
  const at: Vec2[] = [];
  units.forEach((u, k) => {
    let x = pack!.at[k][0];
    for (const i of u.items) (at[i] = [x, pack!.at[k][1]]), (x += boxes[i].w + o.gap);
  });
  const W = pack!.width + 2 * o.border, L = pack!.length + 2 * o.border;
  const rects: PlateRect[] = [], out: Mesh[] = [];
  pieces.forEach((m, i) => {
    const b = boxes[i], [px, py] = at[i];
    const dx = o.border + px - b.lo[0], dy = o.border + py - b.lo[1], dz = o.thick - 0.01 - b.lo[2];
    const P = Float32Array.from(m.positions);
    for (let v = 0; v < P.length; v += 3) (P[v] += dx), (P[v + 1] += dy), (P[v + 2] += dz);
    out.push({ positions: P, indices: m.indices });
    rects.push([o.border + px, o.border + py, o.border + px + b.w, o.border + py + b.l]);
  });
  const holes = plateHoles(rects, W, L, o.hole);
  const circle = ([cx, cy]: Vec2): Vec2[] => Array.from({ length: 24 }, (_, k): Vec2 => [cx + (o.hole / 2) * Math.cos((-2 * Math.PI * k) / 24), cy + (o.hole / 2) * Math.sin((-2 * Math.PI * k) / 24)]);
  const base = prism([[0, 0], [W, 0], [W, L], [0, L]], holes.map(circle), 0, o.thick, (u, v, a) => [u, v, a]);
  out.unshift({ positions: Float32Array.from(base.positions), indices: Uint32Array.from(base.indices) });
  const warnings: string[] = [];
  let fits: boolean | null = null;
  if (o.formerW > 0 && o.formerL > 0) {
    const [a, b] = [Math.min(W, L), Math.max(W, L)], [fa, fb] = [Math.min(o.formerW, o.formerL), Math.max(o.formerW, o.formerL)];
    fits = a <= fa + 1e-9 && b <= fb + 1e-9;
    if (!fits) warnings.push(`The plate is ${W.toFixed(1)} × ${L.toFixed(1)} mm, larger than your vacuum former (${o.formerW} × ${o.formerL} mm). Make the gap or the border smaller, or form the bucks in two goes.`);
  }
  return { mesh: joinMeshes(out), info: { size: [W, L, o.thick], holes: holes.length, bucks: pieces.length, fits, warnings } };
}
