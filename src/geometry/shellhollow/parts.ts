// Shell, step 2: the parts of the outer skin (from step 1).
// The body is the biggest part. Every other part is:
//   joined  - touching or cutting into the body (or a joined part), or within
//             the weld gap of it: a bumper, a wing on its posts;
//   inside  - shut in by the body (looking up, to both sides, forwards and
//             back, it meets the body; down, the table): a dashboard, seats.
//             Dropped;
//   tyre    - a wheel: round seen from the side, standing in an arch, about
//             as wide as a tyre. Dropped (slot car bodies have no tyres);
//   speck   - tiny. Dropped;
//   loose   - none of these: kept, and named, so it can be dropped by hand.
import { bounds, type Bounds } from '../bounds.ts';
import { nearestPoint, rayCaster, type NearestPoint } from '../rays.ts';
import type { Mesh } from '../types.ts';
import { cornerIds } from './outside.ts';

export type PartKind = 'body' | 'joined' | 'inside' | 'tyre' | 'speck' | 'loose';
interface Part {
  faces: number[];
  idx: number[];
  area: number;
  box: Bounds;
}
export interface Parts {
  /** Per part, what it is. */
  what: PartKind[];
  /** Per face, its part (-1: not kept by step 1). */
  partOf: Int32Array;
}

export function sortParts(mesh: Mesh, kind: Uint8Array, table: Mesh | null, { weld = 1 } = {}): Parts {
  const P = mesh.positions,
    I = mesh.indices,
    F = I.length / 3;
  const { id, count: V } = cornerIds(P);
  const edges = new Map<number, number[]>();
  for (let f = 0; f < F; f++)
    if (kind[f])
      for (let k = 0; k < 3; k++) {
        const a = id[I[f * 3 + k]],
          b = id[I[f * 3 + ((k + 1) % 3)]];
        const e = a < b ? a * V + b : b * V + a;
        let l = edges.get(e);
        if (!l) edges.set(e, (l = []));
        l.push(f);
      }
  const part = new Int32Array(F).fill(-1),
    parts: Part[] = [];
  const areaOf = (f: number) => {
    const a = I[f * 3] * 3,
      b = I[f * 3 + 1] * 3,
      c = I[f * 3 + 2] * 3;
    const e1 = [0, 1, 2].map((k) => P[b + k] - P[a + k]),
      e2 = [0, 1, 2].map((k) => P[c + k] - P[a + k]);
    return Math.hypot(e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]) / 2;
  };
  for (let f0 = 0; f0 < F; f0++) {
    if (!kind[f0] || part[f0] >= 0) continue;
    const q = [f0];
    part[f0] = parts.length;
    for (let s = 0; s < q.length; s++) {
      const f = q[s];
      for (let k = 0; k < 3; k++) {
        const a = id[I[f * 3 + k]],
          b = id[I[f * 3 + ((k + 1) % 3)]];
        for (const g of edges.get(a < b ? a * V + b : b * V + a)!)
          if (part[g] < 0) {
            part[g] = parts.length;
            q.push(g);
          }
      }
    }
    const idx: number[] = [];
    let area = 0;
    for (const f of q) {
      idx.push(I[f * 3], I[f * 3 + 1], I[f * 3 + 2]);
      area += areaOf(f);
    }
    const pts = new Float32Array(idx.length * 3);
    idx.forEach((v, i) => pts.set(P.subarray(v * 3, v * 3 + 3), i * 3));
    parts.push({ faces: q, idx, area, box: bounds(pts) });
  }
  const order = parts.map((_, i) => i).sort((a, b) => parts[b].area - parts[a].area);
  const body = order[0];
  const cb = bounds(P);
  const what: PartKind[] = new Array(parts.length).fill('loose');
  what[body] = 'body';
  // touching: any corner of one part within weld of the other (both ways: one
  // part's corners may sit on the other's faces)
  const nearCache = new Map<number, NearestPoint>();
  const near = (i: number) => {
    let n = nearCache.get(i);
    if (!n) nearCache.set(i, (n = nearestPoint(P, parts[i].idx)));
    return n;
  };
  const gap = (a: number, b: number) => {
    let d = Infinity;
    const pa = parts[a],
      pb = parts[b];
    // boxes too far apart: no need to look
    for (let k = 0; k < 3; k++) if (pa.box.min[k] > pb.box.max[k] + weld || pb.box.min[k] > pa.box.max[k] + weld) return Infinity;
    for (const [x, y] of [
      [pa, b],
      [pb, a],
    ] as const) {
      const seen = new Set<number>();
      for (const v of x.idx) {
        if (seen.has(v)) continue;
        seen.add(v);
        const r = near(y)([P[v * 3], P[v * 3 + 1], P[v * 3 + 2]], weld);
        if (r && r.d < d) d = r.d;
        if (d === 0) return 0;
      }
    }
    return d;
  };
  // crossing: a part's edge passes through the other's faces (cuts into it)
  const crossing = (a: number, b: number) => {
    const pa = parts[a],
      pb = parts[b];
    for (let k = 0; k < 3; k++) if (pa.box.min[k] > pb.box.max[k] || pb.box.min[k] > pa.box.max[k]) return false;
    const cast = rayCaster(P, pb.idx);
    for (let t = 0; t < pa.idx.length; t += 3)
      for (let k = 0; k < 3; k++) {
        const u = pa.idx[t + k] * 3,
          w = pa.idx[t + ((k + 1) % 3)] * 3;
        const d = [P[w] - P[u], P[w + 1] - P[u + 1], P[w + 2] - P[u + 2]],
          l = Math.hypot(...d);
        if (!l) continue;
        if (
          cast(
            [P[u], P[u + 1], P[u + 2]],
            d.map((x) => x / l),
          ) <= l
        )
          return true;
      }
    return false;
  };
  // tyres first (a tyre may cut into the body): round seen from the side (as
  // long as high), standing on the ground, under 80% of the car's height,
  // narrower than it is high
  for (const i of order) {
    if (i === body) continue;
    const p = parts[i],
      s = p.box.max.map((x, k) => x - p.box.min[k]);
    if (
      !(
        Math.abs(s[0] - s[2]) < 0.15 * Math.max(s[0], s[2]) &&
        p.box.min[2] < cb.min[2] + 0.05 * cb.size[2] &&
        s[2] < 0.8 * cb.size[2] &&
        s[2] > 0.15 * cb.size[2] &&
        s[1] < 0.8 * s[2] &&
        p.area > 0.5 * Math.PI * Math.pow(s[2] / 2, 2)
      )
    )
      continue;
    // and it goes all the way round its axle: from its middle, looking out
    // across the side view, the part itself is met in every direction (a
    // scrap of panel that happens to be round-ish is not)
    const own = rayCaster(P, p.idx),
      c = p.box.min.map((m, k) => (m + p.box.max[k]) / 2);
    let round = 0;
    for (let a = 0; a < 16; a++) {
      const t = (a / 16) * 2 * Math.PI;
      if (own(c, [Math.cos(t), 0, Math.sin(t)]) < Infinity) round++;
    }
    if (round >= 15) what[i] = 'tyre';
  }
  // joined: grown out from the body, part by part
  let grew = true;
  while (grew) {
    grew = false;
    for (const i of order) {
      if (what[i] !== 'loose') continue;
      for (let j = 0; j < parts.length; j++) {
        if (what[j] !== 'body' && what[j] !== 'joined') continue;
        const g = gap(i, j);
        if (g <= weld || crossing(i, j) || crossing(j, i)) {
          what[i] = 'joined';
          grew = true;
          break;
        }
      }
    }
  }
  // shut in: rays up, to both sides, forwards and back meet the body (or a joined part); down, the table
  const kept: number[] = [];
  for (let i = 0; i < parts.length; i++) if (what[i] === 'body' || what[i] === 'joined') for (const x of parts[i].idx) kept.push(x);
  const castBody = rayCaster(P, kept);
  const castTable = table ? rayCaster(table.positions, table.indices) : null;
  const dirs = [
    [0, 0, 1],
    [1, 0, 0],
    [-1, 0, 0],
    [0, 1, 0],
    [0, -1, 0],
  ];
  const L = Math.max(...cb.size);
  for (const i of order) {
    if (what[i] !== 'loose') continue;
    const p = parts[i];
    // a speck
    if (p.area < Math.pow(L * 0.004, 2)) {
      what[i] = 'speck';
      continue;
    }
    let shut = 0,
      tries = 0;
    const seenV = new Set<number>();
    for (const v of p.idx) {
      if (seenV.has(v) || tries >= 60) continue;
      seenV.add(v);
      tries++;
      const o = [P[v * 3], P[v * 3 + 1], P[v * 3 + 2]];
      // shut in: the body met on at least five of the six sides (one may look out through an opening)
      let met = dirs.filter((d) => castBody(o, d) < Infinity).length;
      if ((castTable && castTable(o, [0, 0, -1]) < Infinity) || castBody(o, [0, 0, -1]) < Infinity) met++;
      if (met >= 5) shut++;
    }
    if (shut >= 0.9 * tries) what[i] = 'inside';
  }
  return { what, partOf: part };
}
