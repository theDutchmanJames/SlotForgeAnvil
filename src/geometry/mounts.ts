// Tabs that hold the body on the chassis, next to the posts. Each tab is its
// own closed piece that overlaps the inside of the side wall (slicers merge
// overlapping pieces). Car frame: Z up, front at low X, +Y right.
//   Screw tab: a flat tab sticking inwards from the side wall at chassis
//              mount height, with a screw hole, and two ribs above it.
//   Clip tab:  a tab down the inside of the side wall with a hook at the
//              bottom: its flat top catches under the chassis edge, its
//              sloped bottom lets it snap on.
//   AFX mount: for 1:64 (HO) AFX-style chassis, which have a tab sticking out
//              on each side. A block on the inside of the side wall with a
//              slot the chassis tab snaps into, closed at the front and back
//              so the body cannot slide; the lip below the slot is sloped so
//              it rides over the tab as the body is pushed down.
import { ShapeUtils, Vector2 } from 'three';
import { keepAllPoints } from './finish.ts';
import { rayCaster } from './rays.ts';
import type { RayCast } from './rays.ts';
import type { Mesh, Vec2 } from './types.ts';

export const TAB_DEFAULTS = {
  screw: { width: 6, reach: 6, thick: 1.6, hole: 1.6, rib: 3 },
  clip: { width: 5, height: 6, hook: 0.8, hookHeight: 1.2, gap: 0.15, thick: 1.2 },
  // width and thick: the chassis tab's own size; engage: how far it goes into the mount.
  afx: { width: 3, thick: 2.5, engage: 1, cheek: 1, lip: 1.2, top: 1.5, gap: 0.15 },
};

export type ScrewTabSize = (typeof TAB_DEFAULTS)['screw'];
export type ClipTabSize = (typeof TAB_DEFAULTS)['clip'];
export type AfxMountSize = (typeof TAB_DEFAULTS)['afx'];

/** A prism as plain arrays: three numbers per corner, three corners per face. */
export interface PrismMesh {
  positions: number[];
  indices: number[];
}
/** Where a tab goes: its kind ('screw', 'clip' or 'afx'), where along the car, and which side (+1 right). */
export interface MountTab {
  kind: string;
  x: number;
  side: number;
}
export interface MountsParams {
  tabs?: MountTab[];
  screw?: Partial<ScrewTabSize>;
  clip?: Partial<ClipTabSize>;
  afx?: Partial<AfxMountSize>;
  base?: number | null;
  edge?: number | null;
  catchZ?: number | null;
  ground?: number;
}
export interface MountsResult extends Mesh {
  info: { made: number; warnings: string[]; bodyBottom: number };
}

// How far into the wall a tab reaches, so it holds on to it.
const OVERLAP_IN = 0.5;

// A closed prism: a 2D outline (with holes) swept from a0 to a1. put(u, v, a)
// gives the corner in the car frame. Faces point outwards.
export function prism(outline: Vec2[], holes: Vec2[][], a0: number, a1: number, put: (u: number, v: number, a: number) => readonly number[]): PrismMesh {
  const pos: number[] = [], idx: number[] = [];
  // Outline counter-clockwise, holes clockwise: then every side faces out.
  const area = (r: Vec2[]) => r.reduce((s, [u, v], i) => s + u * r[(i + 1) % r.length][1] - r[(i + 1) % r.length][0] * v, 0);
  if (area(outline) < 0) outline = [...outline].reverse();
  holes = holes.map((h) => (area(h) > 0 ? [...h].reverse() : h));
  const rings = [outline, ...holes];
  const flat = rings.flat();
  const base: number[] = [];
  for (const a of [a0, a1]) {
    base.push(pos.length / 3);
    for (const ring of rings) for (const [u, v] of ring) pos.push(...put(u, v, a));
  }
  const n = pos.length / 6;
  const tris = keepAllPoints(
    ShapeUtils.triangulateShape(outline.map(([u, v]) => new Vector2(u, v)), holes.map((h) => h.map(([u, v]) => new Vector2(u, v)))),
    rings.map((r) => r.length),
  );
  for (let [a, b, c] of tris) {
    const [pa, pb, pc] = [flat[a], flat[b], flat[c]];
    if ((pb[0] - pa[0]) * (pc[1] - pa[1]) - (pb[1] - pa[1]) * (pc[0] - pa[0]) < 0) [b, c] = [c, b];
    // Counter-clockwise now: the far end faces +a, the near end -a.
    idx.push(a, c, b, a + n, b + n, c + n);
  }
  let off = 0;
  for (const ring of rings) {
    for (let i = 0; i < ring.length; i++) {
      const j = (i + 1) % ring.length;
      const p = off + i, q = off + j;
      idx.push(p, q, q + n, p, q + n, p + n);
    }
    off += ring.length;
  }
  // Outwards: by the sign of the volume.
  let vol = 0;
  for (let f = 0; f < idx.length; f += 3) {
    const [a, b, c] = [idx[f] * 3, idx[f + 1] * 3, idx[f + 2] * 3];
    vol +=
      pos[a] * (pos[b + 1] * pos[c + 2] - pos[b + 2] * pos[c + 1]) -
      pos[a + 1] * (pos[b] * pos[c + 2] - pos[b + 2] * pos[c]) +
      pos[a + 2] * (pos[b] * pos[c + 1] - pos[b + 1] * pos[c]);
  }
  if (vol < 0) for (let f = 0; f < idx.length; f += 3) [idx[f + 1], idx[f + 2]] = [idx[f + 2], idx[f + 1]];
  return { positions: pos, indices: idx };
}

const circle = (cu: number, cv: number, r: number, n = 20): Vec2[] => Array.from({ length: n }, (_, k): Vec2 => [cu + r * Math.cos((-2 * Math.PI * k) / n), cv + r * Math.sin((-2 * Math.PI * k) / n)]);

// The inside of the side wall at (x, z) on one side: |y| where a ray from the
// centre line meets the body. Null when nothing is there (an opening).
function wallAt(cast: RayCast, x: number, z: number, side: number): number | null {
  const d = cast([x, 0, z], [0, side, 0]);
  return Number.isFinite(d) ? d : null;
}

// The outer side of a tab, from zt down to zb: the inside of the wall where it is nearest
// across x0..x1, pushed into the wall so it holds on. Null where there is no wall.
function wallSide(cast: RayCast, x0: number, x1: number, zt: number, zb: number, side: number, steps = 6, overlap = OVERLAP_IN): Vec2[] | null {
  const out: Vec2[] = [];
  for (let i = 0; i <= steps; i++) {
    const z = zt - ((zt - zb) * i) / steps;
    const w = [x0, (x0 + x1) / 2, x1].map((x) => wallAt(cast, x, z, side));
    if (w.some((v) => v == null)) return null;
    out.push([Math.min(...(w as number[])) + overlap, z]);
  }
  return out;
}

// params: { tabs: [{ kind, x, side }], screw, clip, afx, base, edge, catchZ, ground }
//   base:   height of the bottom of a screw tab (on the chassis mount)
//   edge:   the chassis edge, measured from the centre line (for clips);
//           for AFX mounts, the tip of the chassis tab
//   catchZ: height of the underside of the chassis edge (for clips), or of the chassis tab
//   ground: the track (a clip must not reach it)
// opts (Anvil 2.0's exact join): overlap, how far a tab's outer side reaches past the
// inside of the wall (the engine then trims it under the outside); onPiece gets each
// tab's piece and side instead of adding it to the mesh.
export function applyMounts(mesh: Mesh, { tabs = [], screw = {}, clip = {}, afx = {}, base, edge, catchZ, ground = -Infinity }: MountsParams, opts: { overlap?: number; onPiece?: (piece: PrismMesh, side: number) => void } = {}): MountsResult {
  const OVERLAP = opts.overlap ?? OVERLAP_IN;
  const s = { ...TAB_DEFAULTS.screw, ...screw }, k = { ...TAB_DEFAULTS.clip, ...clip }, m = { ...TAB_DEFAULTS.afx, ...afx };
  // The lowest point before the tabs: a clip below the body must not move the chassis.
  let bodyBottom = Infinity;
  for (let i = 2; i < mesh.positions.length; i += 3) bodyBottom = Math.min(bodyBottom, mesh.positions[i]);
  const cast = rayCaster(mesh.positions, mesh.indices);
  const pos = Array.from(mesh.positions), idx = Array.from(mesh.indices);
  const warnings: string[] = [];
  let made = 0;
  let sideNow = 1;
  const add = (piece: PrismMesh) => {
    if (opts.onPiece) {
      opts.onPiece(piece, sideNow);
      made++;
      return;
    }
    const off = pos.length / 3;
    pos.push(...piece.positions);
    for (const v of piece.indices) idx.push(v + off);
    made++;
  };
  const where = (t: MountTab) => `at ${t.x.toFixed(1)}, ${t.side > 0 ? 'right' : 'left'}`;

  for (const t of tabs) {
    const side = t.side > 0 ? 1 : -1;
    sideNow = side;
    if (t.kind === 'screw') {
      if (!Number.isFinite(base)) throw Error('Set the height of the screw tabs.');
      // The wall at the middle of the tab's thickness, and at both ends.
      const zm = base! + s.thick / 2;
      // The wall all along the tab: its outer edge follows it, so the tab
      // holds on everywhere and never shows through where the wall turns in.
      const xs = Array.from({ length: 7 }, (_, i) => t.x - s.width / 2 + (s.width * i) / 6);
      const ws = xs.map((x) => wallAt(cast, x, zm, side));
      if (ws.some((w) => w == null)) {
        warnings.push(`No side wall next to this screw tab (${where(t)})`);
        continue;
      }
      const wall = Math.min(...(ws as number[]));
      const inner = wall - s.reach;
      if (inner < 0.5) warnings.push(`This screw tab reaches past the centre line (${where(t)})`);
      // Outline in (along the car, out from the centre line); the hole in the middle of the reach.
      const rect: Vec2[] = [[xs[0], inner], [xs[6], inner], ...xs.map((x, i): Vec2 => [x, ws[i]! + OVERLAP]).reverse()];
      const hole = s.hole > 0 ? [circle(t.x, inner + s.reach / 2, s.hole / 2)] : [];
      if (s.hole > 0 && s.reach / 2 - s.hole / 2 < 0.8) warnings.push(`Little material round the screw hole (${where(t)})`);
      add(prism(rect, hole, base!, base! + s.thick, (u, v, a) => [u, side * v, a]));
      // Two ribs above the tab, either side of the hole, up into the wall.
      if (s.rib > 0) {
        const rw = Math.min(1.2, s.width * 0.2);
        for (const x0 of [t.x - s.width / 2, t.x + s.width / 2 - rw]) {
          const top = base! + s.thick + s.rib;
          const wTop = wallAt(cast, x0 + rw / 2, top, side) ?? wall;
          const tri: Vec2[] = [[inner + s.reach * 0.55, base! + s.thick - 0.01], [wall + OVERLAP, base! + s.thick - 0.01], [Math.min(wTop, wall) + OVERLAP, top]];
          add(prism(tri, [], x0, x0 + rw, (u, v, a) => [a, side * u, v]));
        }
      }
    } else if (t.kind === 'clip') {
      if (!Number.isFinite(edge) || !Number.isFinite(catchZ)) throw Error('Set where the chassis edge is for the clip tabs.');
      const face = edge! + k.gap; // the clip's inner face, just outside the chassis edge
      const zb = catchZ! - k.hookHeight, zt = catchZ! + k.height;
      if (zb < ground + 0.3) warnings.push(`This clip reaches the track (${where(t)})`);
      // The outer side follows the wall from the bottom of the hook to the top.
      const steps = 6;
      const outer: Vec2[] = [];
      let missing = false;
      for (let i = 0; i <= steps; i++) {
        const z = zt - ((zt - zb) * i) / steps;
        const w = [t.x - k.width / 2, t.x, t.x + k.width / 2].map((x) => wallAt(cast, x, z, side));
        if (w.some((v) => v == null)) {
          missing = true;
          break;
        }
        // The clip is the same all along its width: into the wall where the
        // wall is nearest, so it never shows through where the wall turns in.
        outer.push([Math.min(...(w as number[])) + OVERLAP, z]);
      }
      if (missing) {
        warnings.push(`No side wall next to this clip all the way down (${where(t)})`);
        continue;
      }
      if (Math.min(...outer.map(([y]) => y - OVERLAP)) < face + k.thick) {
        warnings.push(`The body is too close to the chassis edge here for a clip (${where(t)})`);
        continue;
      }
      // Up the inner face, then down the wall, round to the hook.
      const outline: Vec2[] = [[face, zb], [face - k.hook, catchZ!], [face, catchZ!], [face, zt], ...outer];
      add(prism(outline, [], t.x - k.width / 2, t.x + k.width / 2, (u, v, a) => [a, side * u, v]));
    } else if (t.kind === 'afx') {
      if (!Number.isFinite(edge) || !Number.isFinite(catchZ)) throw Error('Set where the chassis tabs are for the AFX mounts.');
      // The slot: as high as the chassis tab and as wide, with a little play; the tab's tip
      // goes engage deep into the mount, the slot's back leaves room past the tip.
      const face = edge! - m.engage,
        back = edge! + m.gap,
        zl = catchZ! - m.gap / 2,
        zh = catchZ! + m.thick + m.gap / 2,
        zb = zl - m.lip,
        zt = zh + m.top;
      const half = m.width / 2 + m.gap + m.cheek;
      if (zb < ground + 0.3) warnings.push(`This AFX mount reaches the track (${where(t)})`);
      const outer = wallSide(cast, t.x - half, t.x + half, zt, zb, side, 6, OVERLAP);
      if (!outer) {
        warnings.push(`No side wall next to this AFX mount all the way down (${where(t)})`);
        continue;
      }
      if (Math.min(...outer.map(([y]) => y - OVERLAP)) < back + 0.5) {
        warnings.push(`The body is too close to the chassis tab here for an AFX mount (${where(t)})`);
        continue;
      }
      // Across the car: the block with the slot cut in, its bottom sloped so it rides over the tab.
      const slope = Math.min(m.lip * 0.8, m.engage);
      const outline: Vec2[] = [[face + slope, zb], [face, zb + slope], [face, zl], [back, zl], [back, zh], [face, zh], [face, zt], ...outer];
      add(prism(outline, [], t.x - half, t.x + half, (u, v, a) => [a, side * u, v]));
      // The slot's ends, so the body cannot slide along the tab.
      for (const [x0, x1] of [[t.x - half, t.x - half + m.cheek], [t.x + half - m.cheek, t.x + half]] as Vec2[])
        add(prism([[face, zl - 0.01], [back + 0.01, zl - 0.01], [back + 0.01, zh + 0.01], [face, zh + 0.01]], [], x0, x1, (u, v, a) => [a, side * u, v]));
    } else throw Error('A tab of an unknown kind. Remove it and place it again.');
  }
  return { positions: Float32Array.from(pos), indices: Uint32Array.from(idx), info: { made, warnings, bodyBottom } };
}
