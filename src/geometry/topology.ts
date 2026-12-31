// Mesh bookkeeping for repair: which triangles meet along which edge, which
// loose parts there are, where the openings run. Half-edge e is the edge of
// triangle floor(e / 3) from corner e to the next corner, as in mesh-topology.js.
import type { Mesh, Vec3 } from './types.ts';

/** What pairEdges finds: twins[e] = the partner half-edge or -1, and how many edges carry more than two triangles. */
export interface EdgePairs {
  twins: Int32Array;
  crowded: number;
}
export const next = (e: number) => (e % 3 === 2 ? e - 2 : e + 1);
export const faceOf = (e: number) => Math.floor(e / 3);

// Pair every half-edge with the one on the neighbouring triangle.
// Two triangles on an edge are always paired, even if one is turned the wrong
// way (that is fixed by orientParts). Where more than two meet, opposite
// directions are paired first; what is left counts as open.
// twins[e] = partner half-edge, or -1.
export function pairEdges(indices: ArrayLike<number>, vertexCount: number, positions: ArrayLike<number> | null = null): EdgePairs {
  const twins = new Int32Array(indices.length).fill(-1);
  const groups = new Map<number, number | number[]>();
  for (let e = 0; e < indices.length; e++) {
    const a = indices[e],
      b = indices[next(e)];
    const key = a < b ? a * vertexCount + b : b * vertexCount + a;
    const g = groups.get(key);
    if (g === undefined) groups.set(key, e);
    else if (typeof g === 'number') groups.set(key, [g, e]);
    else g.push(e);
  }
  let crowded = 0;
  for (const g of groups.values()) {
    if (typeof g === 'number') continue;
    if (g.length === 2) {
      twins[g[0]] = g[1];
      twins[g[1]] = g[0];
      continue;
    }
    crowded++;
    const pairs = positions ? pairAround(g, indices, positions) : null;
    if (pairs) {
      for (const [x, y] of pairs) {
        twins[x] = y;
        twins[y] = x;
      }
      continue;
    }
    const fwd = g.filter((e) => indices[e] < indices[next(e)]),
      back = g.filter((e) => indices[e] > indices[next(e)]);
    for (let i = 0; i < Math.min(fwd.length, back.length); i++) {
      twins[fwd[i]] = back[i];
      twins[back[i]] = fwd[i];
    }
  }
  return { twins, crowded };
}

// Where more than two triangles meet on an edge, pair them the way they sit
// around it: each triangle with its neighbour across the material behind it.
// Then neighbouring edges along a seam always agree. null if it does not work out.
function pairAround(group: number[], indices: ArrayLike<number>, p: ArrayLike<number>): [number, number][] | null {
  const e0 = group[0];
  const a = indices[e0], b = indices[next(e0)];
  const A: Vec3 = [p[a * 3], p[a * 3 + 1], p[a * 3 + 2]];
  let d: Vec3 = [p[b * 3] - A[0], p[b * 3 + 1] - A[1], p[b * 3 + 2] - A[2]];
  const dl = Math.hypot(...d);
  if (!dl) return null;
  d = d.map((x) => x / dl) as Vec3;
  const pick: Vec3 = Math.abs(d[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
  const cr = (x: Vec3, y: Vec3): Vec3 => [x[1] * y[2] - x[2] * y[1], x[2] * y[0] - x[0] * y[2], x[0] * y[1] - x[1] * y[0]];
  const dt = (x: Vec3, y: Vec3) => x[0] * y[0] + x[1] * y[1] + x[2] * y[2];
  const u = cr(d, pick), ul = Math.hypot(...u);
  const U = u.map((x) => x / ul) as Vec3, W = cr(d, U);
  const wings = group.map((e) => {
    const c = indices[next(next(e))];
    const w: Vec3 = [p[c * 3] - A[0], p[c * 3 + 1] - A[1], p[c * 3 + 2] - A[2]];
    const f = Math.floor(e / 3);
    const i0 = indices[f * 3] * 3, i1 = indices[f * 3 + 1] * 3, i2 = indices[f * 3 + 2] * 3;
    const n = cr(
      [p[i1] - p[i0], p[i1 + 1] - p[i0 + 1], p[i1 + 2] - p[i0 + 2]],
      [p[i2] - p[i0], p[i2 + 1] - p[i0 + 1], p[i2 + 2] - p[i0 + 2]],
    );
    const ww = [dt(w, U), dt(w, W)];
    // Turning further round the edge from this wing: into the material (behind the face)?
    const sweep = cr(d, w);
    return { e, angle: Math.atan2(ww[1], ww[0]), intoMaterial: dt(sweep, n) < 0 };
  });
  wings.sort((x, y) => x.angle - y.angle);
  const n = wings.length;
  if (n % 2) return null;
  const offset = wings[0].intoMaterial ? 0 : 1;
  const pairs: [number, number][] = [];
  for (let i = 0; i < n; i += 2) {
    const x = wings[(i + offset) % n].e, y = wings[(i + offset + 1) % n].e;
    // A pair must run along the edge in opposite directions.
    if (indices[x] === indices[y]) return null;
    pairs.push([x, y]);
  }
  return pairs;
}

// Openings: closed chains of open half-edges, as vertex lists that run the
// way a patch should run to fit its neighbours. Deterministic order.
export function boundaryLoops(indices: ArrayLike<number>, twins: ArrayLike<number>): number[][] {
  const start = new Map<number, number[]>(); // vertex → open half-edges leaving it (reversed direction)
  for (let e = 0; e < indices.length; e++) {
    if (twins[e] >= 0) continue;
    // The patch runs b→a along the open edge a→b.
    const a = indices[e], b = indices[next(e)];
    const list = start.get(b);
    if (list) list.push(a);
    else start.set(b, [a]);
  }
  const loops: number[][] = [];
  const used = new Set<string>();
  const keys = [...start.keys()].sort((x, y) => x - y);
  for (const v0 of keys) {
    for (const first of start.get(v0)!) {
      const k0 = `${v0}>${first}`;
      if (used.has(k0)) continue;
      const loop = [v0];
      used.add(k0);
      let v = first,
        ok = true;
      while (v !== v0) {
        loop.push(v);
        const options = (start.get(v) ?? []).filter((w) => !used.has(`${v}>${w}`));
        if (!options.length || loop.length > indices.length) {
          ok = false;
          break;
        }
        const w = options[0];
        used.add(`${v}>${w}`);
        v = w;
      }
      if (ok && loop.length >= 3) loops.push(loop);
    }
  }
  return loops;
}

// Several meshes as one (their corners renumbered). Works on any size: no
// spreading of big arrays into a call.
export function joinMeshes(list: readonly { positions: ArrayLike<number>; indices: ArrayLike<number> }[]): Mesh {
  let nv = 0, ni = 0;
  for (const m of list) (nv += m.positions.length), (ni += m.indices.length);
  const positions = new Float32Array(nv), indices = new Uint32Array(ni);
  let pv = 0, pi = 0;
  for (const m of list) {
    const base = pv / 3;
    positions.set(m.positions, pv);
    for (let i = 0; i < m.indices.length; i++) indices[pi + i] = m.indices[i] + base;
    pv += m.positions.length;
    pi += m.indices.length;
  }
  return { positions, indices };
}
