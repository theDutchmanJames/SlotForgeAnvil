// Raise or sink a selection: the chosen triangles move out along the
// surface's facing (a bonnet bulge, a side skirt, a lip) or in (a recess for
// a number plate), and the panel round them follows over a soft edge so the
// change blends in. Round the edge of a thin panel its other face points the
// other way and is left alone.
//
// params: { faces: runs (as Delete), by: mm (out +, in -), soft: mm }
import { decodeRuns } from './engine.ts';
import type { Mesh, Vec3 } from './types.ts';

export interface RaiseParams {
  faces: number[];
  /** How far: out along the surface's facing (positive) or in (negative), in mm. */
  by: number;
  /** How wide the blend round the selection is, in mm (0: a sharp step). */
  soft?: number;
}
export interface RaiseInfo {
  /** Corners moved the full way, and in the blend. */
  moved: number;
  blended: number;
}

export function applyRaise(mesh: Mesh, { faces, by, soft = 0 }: RaiseParams): Mesh & { info: RaiseInfo } {
  if (!Array.isArray(faces) || !Number.isFinite(by) || !Number.isFinite(soft) || soft < 0) throw Error('This raise is damaged. Remove the step and select again.');
  const P = mesh.positions,
    I = mesh.indices,
    F = I.length / 3,
    V = P.length / 3;
  const list = decodeRuns(faces);
  if (list.some((f) => f < 0 || f >= F)) throw Error('This step no longer matches the model, because an earlier step changed it.');

  // Facing at each corner (area-weighted).
  const nrm = new Float64Array(V * 3);
  for (let f = 0; f < F; f++) {
    const a = I[f * 3] * 3, b = I[f * 3 + 1] * 3, c = I[f * 3 + 2] * 3;
    const u = [P[b] - P[a], P[b + 1] - P[a + 1], P[b + 2] - P[a + 2]], w = [P[c] - P[a], P[c + 1] - P[a + 1], P[c + 2] - P[a + 2]];
    const n = [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]];
    for (const v of [a, b, c]) for (let k = 0; k < 3; k++) nrm[v + k] += n[k];
  }
  for (let v = 0; v < V; v++) {
    const l = Math.hypot(nrm[v * 3], nrm[v * 3 + 1], nrm[v * 3 + 2]) || 1;
    for (let k = 0; k < 3; k++) nrm[v * 3 + k] /= l;
  }

  // The selected corners move the whole way.
  const weight = new Float64Array(V);
  const from = new Int32Array(V).fill(-1); // the selected corner a blend corner takes its facing from
  for (const f of list) for (let k = 0; k < 3; k++) {
    const v = I[f * 3 + k];
    weight[v] = 1;
    from[v] = v;
  }
  const moved = from.reduce((n, x, v) => n + (x === v ? 1 : 0), 0);

  // The blend: distance along the surface from the selection, out to `soft`.
  let blended = 0;
  if (soft > 0) {
    const nb: number[][] = Array.from({ length: V }, () => []);
    for (let f = 0; f < F; f++)
      for (let k = 0; k < 3; k++) {
        const a = I[f * 3 + k], b = I[f * 3 + ((k + 1) % 3)];
        nb[a].push(b);
        nb[b].push(a);
      }
    const dist = new Float64Array(V).fill(Infinity);
    const open: [number, number][] = [];
    for (let v = 0; v < V; v++) if (from[v] === v) (dist[v] = 0), open.push([0, v]);
    // A small heap would be quicker; the blend is narrow, so a sorted list does.
    while (open.length) {
      let bi = 0;
      for (let i = 1; i < open.length; i++) if (open[i][0] < open[bi][0]) bi = i;
      const [d, v] = open[bi];
      open[bi] = open[open.length - 1];
      open.pop();
      if (d > dist[v]) continue;
      for (const w of nb[v]) {
        if (from[w] === w) continue;
        const o = from[v];
        // Round the edge of a thin panel: its other face is left alone.
        if (nrm[w * 3] * nrm[o * 3] + nrm[w * 3 + 1] * nrm[o * 3 + 1] + nrm[w * 3 + 2] * nrm[o * 3 + 2] < 0.3) continue;
        const nd = d + Math.hypot(P[v * 3] - P[w * 3], P[v * 3 + 1] - P[w * 3 + 1], P[v * 3 + 2] - P[w * 3 + 2]);
        if (nd >= soft || nd >= dist[w]) continue;
        dist[w] = nd;
        from[w] = o;
        open.push([nd, w]);
      }
    }
    for (let v = 0; v < V; v++) {
      if (from[v] < 0 || from[v] === v) continue;
      const g = dist[v] / soft;
      weight[v] = (1 - g) * (1 - g) * (1 + 2 * g); // eases in and out: no kink at either end
      blended++;
    }
  }

  const out = Float32Array.from(P);
  for (let v = 0; v < V; v++) {
    if (!weight[v]) continue;
    const o = from[v];
    // Selected corners go along their own facing; blend corners along the facing of the corner they follow.
    const n: Vec3 = [nrm[o * 3], nrm[o * 3 + 1], nrm[o * 3 + 2]];
    for (let k = 0; k < 3; k++) out[v * 3 + k] += n[k] * by * weight[v];
  }
  return { positions: out, indices: I, info: { moved, blended } };
}
