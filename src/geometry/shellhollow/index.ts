// The Shell Hollow: the outer skin kept exactly, a wall inwards from it as
// thick as set, everything further in taken away; the wheel arches cut out
// square from the chassis's tyres; one printable piece.
//  1. outside.ts: which faces are the outside, and which side of each is out.
//  2. parts.ts: the outer skin's parts: the body, what is joined to it, what
//     is shut inside it, tyres, specks, loose parts.
//  3. arches.ts: the arches over the chassis's tyres, and what is seen only
//     through them (a wheel tub) taken away.
//  4. archblocks.ts and wall.ts: the wall built, the arches cut out of it.
// Then only the biggest piece is kept; the others are listed.
import { part, progress } from '../progress.ts';
import { bounds } from '../bounds.ts';
import { fromSolid } from '../shellwall.ts';
import type { Mesh } from '../types.ts';
import { archBlocks } from './archblocks.ts';
import { archesOf, throughArches, type Arches } from './arches.ts';
import { cornerIds, findOutside } from './outside.ts';
import { sortParts } from './parts.ts';
import type { ShellArch, ShellHollowInfo, ShellHollowParams, ShellLoose } from './types.ts';
import { buildWall } from './wall.ts';

export type { ShellArch, ShellChassis, ShellHollowInfo, ShellHollowParams, ShellLoose, ShellTyres } from './types.ts';

/** The grid cell for a wall: a quarter of it, made coarser where the car is too big for the grid. */
export function shellCell(mesh: Mesh, wall: number): number {
  const s = bounds(mesh.positions).size;
  let h = wall / 4;
  for (let k = 0; k < 6; k++) h = Math.max(wall / 4, Math.cbrt(((s[0] + 8 * h) * (s[1] + 8 * h) * (s[2] + 8 * h)) / 14e6));
  return h;
}

export function applyShellHollow(mesh: Mesh, params: ShellHollowParams): Mesh & { info: ShellHollowInfo } {
  const wall = params.wall,
    chassis = params.chassis ?? null;
  const I = mesh.indices,
    F = I.length / 3;
  // 1. the outside
  const s1 = part(0, 0.15, null, () => {
    progress(0, 'finding the outside');
    return findOutside(mesh);
  });
  const { kind, side } = s1;
  // 2. the parts
  progress(0.15, 'sorting the parts');
  const s2 = sortParts(mesh, kind, s1.table);
  const keep2 = new Uint8Array(F);
  for (let f = 0; f < F; f++) {
    const p = s2.partOf[f];
    if (kind[f] && p >= 0 && (s2.what[p] === 'body' || s2.what[p] === 'joined' || s2.what[p] === 'loose')) keep2[f] = 1;
  }
  // 3. the arches (only with a chassis: without one no arch is cut)
  let A: Arches | null = null,
    keep3 = keep2;
  if (chassis) {
    progress(0.2, 'finding the arches');
    A = archesOf(mesh, keep2, chassis);
    // the arch blocks cut the arches out of the finished body (square, clean); faces in the arches'
    // openings are not taken out one by one (that leaves torn edges the wall then follows)
    const drop = throughArches(mesh, keep2, side, A, s1.table, s2.partOf, s2.what.indexOf('body'));
    keep3 = keep2.map((k, f) => (k && !drop[f] ? 1 : 0));
  }
  // a hidden face counts as the body's only if it is joined (by shared edges) to the body or a joined part
  const hiddenOk = (() => {
    const { id, count: V } = cornerIds(mesh.positions);
    const par = Int32Array.from({ length: F }, (_, i) => i),
      find = (x: number) => {
        while (par[x] !== x) x = par[x] = par[par[x]];
        return x;
      };
    const eOwner = new Map<number, number>();
    for (let f = 0; f < F; f++)
      for (let k = 0; k < 3; k++) {
        const a = id[I[f * 3 + k]],
          b = id[I[f * 3 + ((k + 1) % 3)]],
          e = a < b ? a * V + b : b * V + a;
        const g = eOwner.get(e);
        if (g !== undefined) {
          const x = find(g),
            y = find(f);
          if (x !== y) par[x] = y;
        } else eOwner.set(e, f);
      }
    const good = new Set<number>();
    for (let f = 0; f < F; f++) {
      const p = s2.partOf[f];
      if (keep3[f] && p >= 0 && (s2.what[p] === 'body' || s2.what[p] === 'joined')) good.add(find(f));
    }
    return Uint8Array.from({ length: F }, (_, f) => (good.has(find(f)) ? 1 : 0));
  })();
  // 4. the arch blocks (from the chassis's tyres), cut out by the wall's build
  progress(0.27, 'arch blocks');
  const blocks = chassis && A ? archBlocks(mesh, keep3, side, A, wall) : [];
  const h = shellCell(mesh, wall);
  const allowed = Uint8Array.from(keep3, (k, f) => (k || (!side[f] && hiddenOk[f]) ? 1 : 0));
  // The exact layer reaches past where the grid's wall can start: the grid's surface lies
  // between cells, up to most of a cell behind the skin, and a layer shallower than that
  // leaves a hairline of air between the two.
  const layer = Math.max(0.2, h + 0.05);
  let built;
  try {
    built = part(0.3, 0.97, null, () => buildWall(mesh, keep3, side, { wall, h, layer, cut: blocks, thin: { T: 2.2 * wall, allowed } }));
  } finally {
    for (const m of blocks) m.delete();
  }
  progress(0.97, 'keeping the body');
  const all = fromSolid(built.solid);
  built.solid.delete();
  // its pieces (corners shared), each piece's volume; slivers the union leaves go
  const AP = all.positions,
    AI = all.indices,
    AF = AI.length / 3,
    NV = AP.length / 3;
  const par = Int32Array.from({ length: NV }, (_, i) => i);
  const find = (x: number) => {
    while (par[x] !== x) x = par[x] = par[par[x]];
    return x;
  };
  for (let f = 0; f < AF; f++)
    for (let k = 1; k < 3; k++) {
      const a = find(AI[f * 3]),
        c = find(AI[f * 3 + k]);
      if (a !== c) par[a] = c;
    }
  const vol = new Map<number, number>();
  for (let f = 0; f < AF; f++) {
    const a = AI[f * 3] * 3,
      b2 = AI[f * 3 + 1] * 3,
      c = AI[f * 3 + 2] * 3;
    const v = (AP[a] * (AP[b2 + 1] * AP[c + 2] - AP[b2 + 2] * AP[c + 1]) - AP[a + 1] * (AP[b2] * AP[c + 2] - AP[b2 + 2] * AP[c]) + AP[a + 2] * (AP[b2] * AP[c + 1] - AP[b2 + 1] * AP[c])) / 6;
    const r = find(AI[f * 3]);
    vol.set(r, (vol.get(r) ?? 0) + v);
  }
  // one printable piece: the body (the biggest). Every other piece goes, listed (where, how big) when it
  // is more than a sliver: a part the model has apart from the body, a lump of inside, an arch's leftover
  let bodyR = -1,
    big = -Infinity;
  for (const [r, v] of vol)
    if (v > big) {
      big = v;
      bodyR = r;
    }
  const boxes = new Map<number, [number[], number[]]>();
  for (let f = 0; f < AF; f++) {
    const r = find(AI[f * 3]);
    if (r === bodyR || !(vol.get(r)! > big * 1e-4)) continue;
    let bx = boxes.get(r);
    if (!bx) boxes.set(r, (bx = [[Infinity, Infinity, Infinity], [-Infinity, -Infinity, -Infinity]]));
    for (let k = 0; k < 3; k++)
      for (let c = 0; c < 3; c++) {
        const x = AP[AI[f * 3 + k] * 3 + c];
        bx[0][c] = Math.min(bx[0][c], x);
        bx[1][c] = Math.max(bx[1][c], x);
      }
  }
  const r1 = (x: number) => +x.toFixed(1);
  const loose: ShellLoose[] = [...boxes]
    .map(([r, bx]) => ({ volume: +vol.get(r)!.toFixed(2), from: [r1(bx[0][0]), r1(bx[0][1]), r1(bx[0][2])] as [number, number, number], to: [r1(bx[1][0]), r1(bx[1][1]), r1(bx[1][2])] as [number, number, number] }))
    .sort((p, q) => q.volume - p.volume);
  // the body's triangles, on its own corners
  const remap = new Int32Array(NV).fill(-1),
    pos: number[] = [],
    idx: number[] = [];
  for (let f = 0; f < AF; f++) {
    if (find(AI[f * 3]) !== bodyR) continue;
    for (let k = 0; k < 3; k++) {
      const v = AI[f * 3 + k];
      if (remap[v] < 0) {
        remap[v] = pos.length / 3;
        pos.push(AP[v * 3], AP[v * 3 + 1], AP[v * 3 + 2]);
      }
      idx.push(remap[v]);
    }
  }
  const arches: ShellArch[] = [];
  if (A)
    for (const sd of A.sides) {
      for (const ar of sd.arches) arches.push({ side: sd.s, x0: ar.x0, x1: ar.x1 });
      for (const ar of sd.open) if (!ar.closed) arches.push({ side: sd.s, x0: ar.axle - ar.r, x1: ar.axle + ar.r, open: true });
    }
  let outer = 0;
  for (let f = 0; f < F; f++) if (keep3[f]) outer++;
  progress(1, 'done');
  return {
    positions: Float32Array.from(pos),
    indices: Uint32Array.from(idx),
    info: { method: 'shell', outer, triangles: F, arches, chassis: !!chassis, loose, sections: built.sections, cell: h },
  };
}
