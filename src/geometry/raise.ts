// Raise or sink an area: it moves out along the surface's facing (a bonnet
// bulge, a side skirt, a lip) or in (a recess for a number plate), and the
// panel round it follows over a soft edge so the change blends in. With no
// soft edge it is a real step: a little wall is built round the area, like a
// panel set proud or a recess with straight sides.
//
// The area is kept as its triangles in space (three corners each), so the
// step can sit before Hollow and still find its area: a corner is in it when
// it lies on one of those triangles and faces the same way. Round the edge of a thin panel its other
// face points the other way and is left alone. Long edges in and round the
// area are split first, so a coarse model bends smoothly.
//
// params: { area: [x,y,z × 3 per triangle], by: mm (out +, in -), soft: mm }
// (An older form, { faces: runs }, picks the triangles by number.)
import { decodeRuns } from './engine.ts';
import { refine } from './hammer.ts';
import type { Mesh, Vec3 } from './types.ts';

export interface RaiseParams {
  /** The area's triangles: nine numbers each (three corners), in mm. */
  area?: number[];
  /** Older form: the triangles, as runs (as Delete). */
  faces?: number[];
  /** How far: out along the surface's facing (positive) or in (negative), in mm. */
  by: number;
  /** How wide the blend round the area is, in mm (0: a real step). */
  soft?: number;
  /** The wall kept behind a sunk area, in mm. */
  minWall?: number;
}
export interface RaiseInfo {
  /** Corners moved the full way, and in the blend. */
  moved: number;
  blended: number;
  /** Edges split first, and wall triangles built for a step. */
  added?: number;
  wall?: number;
}

const damaged = () => Error('This raise is damaged. Remove the step and select again.');

export function applyRaise(mesh: Mesh, { area, faces, by, soft = 0 }: RaiseParams): Mesh & { info: RaiseInfo } {
  if (!Number.isFinite(by) || !Number.isFinite(soft) || soft < 0) throw damaged();
  if (area ? !Array.isArray(area) || area.length % 9 !== 0 || !area.every(Number.isFinite) : !Array.isArray(faces)) throw damaged();

  let pos = Array.from(mesh.positions),
    tri = Array.from(mesh.indices);
  let added = 0;
  // The area's triangles, each with its facing and middle.
  const A = area ? area.length / 9 : 0;
  const an = new Float64Array(A * 3), ac = new Float64Array(A * 3), ar = new Float64Array(A);
  for (let t = 0; t < A; t++) {
    const p = area!.slice(t * 9, t * 9 + 9);
    const u = [p[3] - p[0], p[4] - p[1], p[5] - p[2]], w = [p[6] - p[0], p[7] - p[1], p[8] - p[2]];
    const n = [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]];
    const l = Math.hypot(n[0], n[1], n[2]) || 1;
    for (let c = 0; c < 3; c++) (an[t * 3 + c] = n[c] / l), (ac[t * 3 + c] = (p[c] + p[3 + c] + p[6 + c]) / 3);
    ar[t] = Math.max(...[0, 1, 2].map((k) => Math.hypot(p[k * 3] - ac[t * 3], p[k * 3 + 1] - ac[t * 3 + 1], p[k * 3 + 2] - ac[t * 3 + 2])));
  }
  if (area && !A) return { ...mesh, info: { moved: 0, blended: 0 } };
  // A soft edge: split long edges in and round the area first, so a coarse
  // model bends smoothly. (A step needs no splitting: it follows the area's
  // own triangle edges.)
  if (area && soft > 0) {
    const target = Math.min(2, Math.max(0.3, soft / 3));
    ({ pos, tri, added } = refine(pos, tri, Array.from({ length: A }, (_, t) => ({ at: [ac[t * 3], ac[t * 3 + 1], ac[t * 3 + 2]] as Vec3, radius: ar[t] + soft })), target));
  }
  const V = pos.length / 3,
    F = tri.length / 3;

  // Facing at each corner (area-weighted).
  const faceN = (f: number) => {
    const a = tri[f * 3] * 3, b = tri[f * 3 + 1] * 3, c = tri[f * 3 + 2] * 3;
    const u = [pos[b] - pos[a], pos[b + 1] - pos[a + 1], pos[b + 2] - pos[a + 2]], w = [pos[c] - pos[a], pos[c + 1] - pos[a + 1], pos[c + 2] - pos[a + 2]];
    return [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]];
  };
  const nrm = new Float64Array(V * 3);
  for (let f = 0; f < F; f++) {
    const n = faceN(f);
    for (let k = 0; k < 3; k++) for (let c = 0; c < 3; c++) nrm[tri[f * 3 + k] * 3 + c] += n[c];
  }
  for (let v = 0; v < V; v++) {
    const l = Math.hypot(nrm[v * 3], nrm[v * 3 + 1], nrm[v * 3 + 2]) || 1;
    for (let c = 0; c < 3; c++) nrm[v * 3 + c] /= l;
  }

  // The area's corners: on one of its triangles (within a hair) and facing its way.
  const inArea = new Uint8Array(V);
  if (area) {
    const big = Math.max(...ar) + 0.05;
    const grid = new Map<string, number[]>();
    const key = (x: number, y: number, z: number) => `${Math.floor(x / big)},${Math.floor(y / big)},${Math.floor(z / big)}`;
    for (let t = 0; t < A; t++) {
      const k = key(ac[t * 3], ac[t * 3 + 1], ac[t * 3 + 2]);
      (grid.get(k) ?? grid.set(k, []).get(k)!).push(t);
    }
    for (let v = 0; v < V; v++) {
      const x = pos[v * 3], y = pos[v * 3 + 1], z = pos[v * 3 + 2];
      const i = Math.floor(x / big), j = Math.floor(y / big), k = Math.floor(z / big);
      search: for (let a = i - 1; a <= i + 1; a++)
        for (let b = j - 1; b <= j + 1; b++)
          for (let c = k - 1; c <= k + 1; c++)
            for (const t of grid.get(`${a},${b},${c}`) ?? []) {
              if (nrm[v * 3] * an[t * 3] + nrm[v * 3 + 1] * an[t * 3 + 1] + nrm[v * 3 + 2] * an[t * 3 + 2] < 0.3) continue;
              if (pointTri2([x, y, z], area!, t * 9) > 0.05 * 0.05) continue;
              inArea[v] = 1;
              break search;
            }
    }
  } else {
    const list = decodeRuns(faces!);
    if (list.some((f) => f < 0 || f >= F)) throw Error('This step no longer matches the model, because an earlier step changed it.');
    for (const f of list) for (let k = 0; k < 3; k++) inArea[tri[f * 3 + k]] = 1;
  }
  const moved = inArea.reduce((n, x) => n + x, 0);
  if (!moved) return { positions: Float32Array.from(pos), indices: Uint32Array.from(tri), info: { moved: 0, blended: 0, added } };

  if (soft <= 0 && area) return step(pos, tri, nrm, inArea, by, added);

  // The selected corners move the whole way; the blend follows over `soft`,
  // measured along the surface.
  const weight = new Float64Array(V);
  const from = new Int32Array(V).fill(-1); // the area corner a blend corner takes its facing from
  for (let v = 0; v < V; v++) if (inArea[v]) (weight[v] = 1), (from[v] = v);
  let blended = 0;
  if (soft > 0) {
    const nb: number[][] = Array.from({ length: V }, () => []);
    for (let f = 0; f < F; f++)
      for (let k = 0; k < 3; k++) {
        const a = tri[f * 3 + k], b = tri[f * 3 + ((k + 1) % 3)];
        nb[a].push(b);
        nb[b].push(a);
      }
    const dist = new Float64Array(V).fill(Infinity);
    // A binary heap of [distance, corner].
    const heap: [number, number][] = [];
    const push = (e: [number, number]) => {
      heap.push(e);
      let i = heap.length - 1;
      while (i > 0) {
        const p = (i - 1) >> 1;
        if (heap[p][0] <= heap[i][0]) break;
        [heap[p], heap[i]] = [heap[i], heap[p]];
        i = p;
      }
    };
    const pop = () => {
      const top = heap[0];
      const last = heap.pop()!;
      if (heap.length) {
        heap[0] = last;
        let i = 0;
        for (;;) {
          const l = i * 2 + 1, r = l + 1;
          let m = i;
          if (l < heap.length && heap[l][0] < heap[m][0]) m = l;
          if (r < heap.length && heap[r][0] < heap[m][0]) m = r;
          if (m === i) break;
          [heap[m], heap[i]] = [heap[i], heap[m]];
          i = m;
        }
      }
      return top;
    };
    for (let v = 0; v < V; v++) if (inArea[v]) (dist[v] = 0), push([0, v]);
    while (heap.length) {
      const [d, v] = pop();
      if (d > dist[v]) continue;
      for (const w of nb[v]) {
        if (inArea[w]) continue;
        const o = from[v];
        // Round the edge of a thin panel: its other face is left alone.
        if (nrm[w * 3] * nrm[o * 3] + nrm[w * 3 + 1] * nrm[o * 3 + 1] + nrm[w * 3 + 2] * nrm[o * 3 + 2] < 0.3) continue;
        const nd = d + Math.hypot(pos[v * 3] - pos[w * 3], pos[v * 3 + 1] - pos[w * 3 + 1], pos[v * 3 + 2] - pos[w * 3 + 2]);
        if (nd >= soft || nd >= dist[w]) continue;
        dist[w] = nd;
        from[w] = o;
        push([nd, w]);
      }
    }
    for (let v = 0; v < V; v++) {
      if (from[v] < 0 || inArea[v]) continue;
      const g = dist[v] / soft;
      weight[v] = (1 - g) * (1 - g) * (1 + 2 * g); // eases in and out: no kink at either end
      blended++;
    }
  }

  const out = Float32Array.from(pos);
  for (let v = 0; v < V; v++) {
    if (!weight[v]) continue;
    const o = from[v];
    // Area corners go along their own facing; blend corners along the facing of the corner they follow.
    for (let k = 0; k < 3; k++) out[v * 3 + k] += nrm[o * 3 + k] * by * weight[v];
  }
  return { positions: out, indices: Uint32Array.from(tri), info: { moved, blended, added } };
}

// A real step: the area's triangles are cut free along its rim, moved, and
// joined back to the panel by a little wall (two triangles along each rim edge).
function step(pos: number[], tri: number[], nrm: Float64Array, inArea: Uint8Array, by: number, added: number): Mesh & { info: RaiseInfo } {
  const F = tri.length / 3;
  // The area's triangles: all three corners in it.
  const sel = new Uint8Array(F);
  for (let f = 0; f < F; f++) sel[f] = inArea[tri[f * 3]] && inArea[tri[f * 3 + 1]] && inArea[tri[f * 3 + 2]] ? 1 : 0;
  // Each edge's triangles (as directed: a → b in the triangle's own order).
  const V0 = pos.length / 3;
  const owners = new Map<number, number[]>();
  for (let f = 0; f < F; f++)
    for (let k = 0; k < 3; k++) {
      const a = tri[f * 3 + k], b = tri[f * 3 + ((k + 1) % 3)];
      const kk = a < b ? a * V0 + b : b * V0 + a;
      (owners.get(kk) ?? owners.set(kk, []).get(kk)!).push(f);
    }
  // Rim edges: an area triangle on one side and a panel triangle on the other.
  const rim: [number, number][] = [];
  for (let f = 0; f < F; f++) {
    if (!sel[f]) continue;
    for (let k = 0; k < 3; k++) {
      const a = tri[f * 3 + k], b = tri[f * 3 + ((k + 1) % 3)];
      const o = owners.get(a < b ? a * V0 + b : b * V0 + a)!;
      if (o.length === 2 && o.some((g) => !sel[g])) rim.push([a, b]);
    }
  }
  // The area's corners on the rim get a twin of their own, which moves.
  const twin = new Map<number, number>();
  for (const [a, b] of rim)
    for (const v of [a, b])
      if (!twin.has(v)) {
        twin.set(v, pos.length / 3);
        pos.push(pos[v * 3], pos[v * 3 + 1], pos[v * 3 + 2]);
      }
  // The area's facing (from its own triangles), for the twins and the corners inside.
  const moveOf = new Map<number, number[]>();
  for (let f = 0; f < F; f++) {
    if (!sel[f]) continue;
    for (let k = 0; k < 3; k++) {
      const v = tri[f * 3 + k];
      tri[f * 3 + k] = twin.get(v) ?? v;
      moveOf.set(tri[f * 3 + k], [nrm[v * 3], nrm[v * 3 + 1], nrm[v * 3 + 2]]);
    }
  }
  // The wall: the panel has b → a along the rim, the area now a' → b'; the
  // wall takes a → b and b' → a', so every edge is shared the right way round.
  let wall = 0;
  for (const [a, b] of rim) {
    const a2 = twin.get(a)!, b2 = twin.get(b)!;
    tri.push(a, b, b2, a, b2, a2);
    wall += 2;
  }
  const out = Float32Array.from(pos);
  let moved = 0;
  for (const [v, n] of moveOf) {
    for (let k = 0; k < 3; k++) out[v * 3 + k] += n[k] * by;
    moved++;
  }
  return { positions: out, indices: Uint32Array.from(tri), info: { moved, blended: 0, added, wall } };
}

// The squared distance from p to the triangle at t[o..o+9] (Ericson, Real-Time Collision Detection 5.1.5).
function pointTri2(p: number[], t: number[], o: number): number {
  const a = [t[o], t[o + 1], t[o + 2]], b = [t[o + 3], t[o + 4], t[o + 5]], c = [t[o + 6], t[o + 7], t[o + 8]];
  const sub = (u: number[], v: number[]) => [u[0] - v[0], u[1] - v[1], u[2] - v[2]];
  const dot = (u: number[], v: number[]) => u[0] * v[0] + u[1] * v[1] + u[2] * v[2];
  const ab = sub(b, a), ac = sub(c, a), ap = sub(p, a);
  const d1 = dot(ab, ap), d2 = dot(ac, ap);
  let q: number[];
  if (d1 <= 0 && d2 <= 0) q = a;
  else {
    const bp = sub(p, b), d3 = dot(ab, bp), d4 = dot(ac, bp);
    if (d3 >= 0 && d4 <= d3) q = b;
    else {
      const vc = d1 * d4 - d3 * d2;
      if (vc <= 0 && d1 >= 0 && d3 <= 0) q = a.map((x, k) => x + ab[k] * (d1 / (d1 - d3)));
      else {
        const cp = sub(p, c), d5 = dot(ab, cp), d6 = dot(ac, cp);
        if (d6 >= 0 && d5 <= d6) q = c;
        else {
          const vb = d5 * d2 - d1 * d6;
          if (vb <= 0 && d2 >= 0 && d6 <= 0) q = a.map((x, k) => x + ac[k] * (d2 / (d2 - d6)));
          else {
            const va = d3 * d6 - d5 * d4;
            if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
              const w = (d4 - d3) / (d4 - d3 + (d5 - d6));
              q = b.map((x, k) => x + (c[k] - x) * w);
            } else {
              const den = 1 / (va + vb + vc), v = vb * den, w = vc * den;
              q = a.map((x, k) => x + ab[k] * v + ac[k] * w);
            }
          }
        }
      }
    }
  }
  const d = sub(p, q);
  return dot(d, d);
}
