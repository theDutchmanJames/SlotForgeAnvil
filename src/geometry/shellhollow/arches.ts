// Shell, step 3: the wheel arches, placed by the chassis's tyres.
// Each side of the car is looked at straight on (lines across the car,
// against the skin kept by steps 1 and 2). Along the car, the lowest point of
// the skin seen near the surface (not deep inside) is the body's lower edge;
// over each tyre, as far as that edge is lifted off the sill line, is the
// arch, and everything below that edge is the arch's opening. The arch's
// tunnel is that opening pushed in from the side to the car's centre line.
import { bounds } from '../bounds.ts';
import { rayCasterFacing } from '../rays.ts';
import type { Mesh } from '../types.ts';
import { fibDirs } from './outside.ts';
import type { ShellChassis } from './types.ts';

/** One arch over a tyre: its run along the car in columns (a..e) and in mm (x0..x1), and the top of its lower edge. */
export interface Arch {
  side: number;
  axle: number;
  r: number;
  a: number;
  e: number;
  x0: number;
  x1: number;
  top: number;
}
/** A tyre with no arch to cut: standing beside the body (an open wheel), or (closed) under skin that comes down over it. */
export interface NoArch {
  side: number;
  axle: number;
  r: number;
  closed?: boolean;
}
/** One side of the car as seen straight on: per column, the lower edge and the outer surface (|y|); the sill line. */
export interface ArchSide {
  s: number;
  edge: Float32Array;
  yOut: Float32Array;
  base: number;
  arches: Arch[];
  open: NoArch[];
}
export interface Arches {
  sides: ArchSide[];
  /** A point in an arch's tunnel: in an arch's run, below the lower edge there, on that side and deeper than the outer skin at the lip. */
  inTunnel: (p: ArrayLike<number>, depth?: number, under?: number) => boolean;
  h: number;
  x0: number;
  nx: number;
  shallow: number;
}

export function archesOf(mesh: Mesh, keep: ArrayLike<number>, chassis: ShellChassis, { h = 0.25, shallow = 1.0, below = 0.3 } = {}): Arches {
  const P = mesh.positions,
    I = mesh.indices,
    F = I.length / 3;
  const kept: number[] = [];
  for (let f = 0; f < F; f++) if (keep[f]) kept.push(I[f * 3], I[f * 3 + 1], I[f * 3 + 2]);
  const cast = rayCasterFacing(P, Uint32Array.from(kept));
  const b = bounds(P);
  const nx = Math.ceil(b.size[0] / h),
    nz = Math.ceil(b.size[2] / h);
  const sides: ArchSide[] = [];
  for (const s of [1, -1]) {
    // depth: how far in from the car's side each line first meets the skin
    const hy = new Float32Array(nx * nz).fill(NaN);
    for (let i = 0; i < nx; i++)
      for (let k = 0; k < nz; k++) {
        const o = [b.min[0] + (i + 0.5) * h, s * (b.max[1] + 5), b.min[2] + (k + 0.5) * h];
        const r = cast(o, [0, -s, 0]);
        if (r) hy[k * nx + i] = s * (o[1] - s * r.t); // |y| where it meets the skin, on this side
      }
    // the outer surface across each column: its outermost point in the lower body
    const yOut = new Float32Array(nx).fill(NaN);
    for (let i = 0; i < nx; i++) {
      let m = -Infinity;
      for (let k = 0; k < nz * 0.6; k++) if (hy[k * nx + i] > m) m = hy[k * nx + i];
      if (m > -Infinity) yOut[i] = m;
    }
    // the lower edge: lowest point met near the surface (within 'shallow' of it)
    const edge = new Float32Array(nx).fill(NaN);
    for (let i = 0; i < nx; i++)
      for (let k = 0; k < nz; k++) {
        const y = hy[k * nx + i];
        if (y >= 0 && y >= yOut[i] - shallow) {
          edge[i] = b.min[2] + k * h;
          break;
        }
      }
    // the sill line: the usual height of the lower edge
    const es = Array.from(edge)
      .filter((x) => !Number.isNaN(x))
      .sort((p, q) => p - q);
    const base = es[Math.floor(es.length * 0.3)];
    const arches: Arch[] = [];
    // Each axle's tyres. The arch is the opening over the tyre: from the axle
    // out along the car, as far as the edge is lifted (or there is no skin at
    // all, an arch open at the top), and no further than the tyre and a
    // margin. A tyre standing outside the body (an open wheel) has none.
    const halfAt = (x0: number, x1: number) => {
      let m = 0;
      for (let k = 0; k < kept.length; k++) {
        const v = kept[k],
          x = P[v * 3];
        if (x >= x0 && x <= x1) m = Math.max(m, Math.abs(P[v * 3 + 1] - (b.min[1] + b.max[1]) / 2));
      }
      return m;
    };
    const open: NoArch[] = [];
    for (const [t, ax] of [
      [chassis.front, chassis.frontX],
      [chassis.rear, chassis.frontX + chassis.wheelbase],
    ] as const) {
      const r = t.diameter / 2,
        m = Math.max(1, 0.15 * r);
      const ar = { side: s, axle: ax, r };
      if (t.inOut - t.width / 2 >= halfAt(ax - r, ax + r) - 0.5) {
        open.push(ar);
        continue;
      }
      const lifted = (q: number) => Number.isNaN(edge[q]) || edge[q] > base + 0.3;
      const ia = Math.max(0, Math.floor((ax - b.min[0]) / h)),
        lo = Math.max(0, Math.floor((ax - r - m - b.min[0]) / h)),
        hi = Math.min(nx - 1, Math.floor((ax + r + m - b.min[0]) / h));
      if (!lifted(ia)) {
        open.push({ ...ar, closed: true });
        continue;
      }
      let a = ia,
        e = ia;
      while (a - 1 >= lo && lifted(a - 1)) a--;
      while (e + 1 <= hi && lifted(e + 1)) e++;
      // columns with no skin at all (the arch open at the top): the edge and the
      // outer surface taken from the nearest columns that have them
      const fill = (arr: Float32Array) => {
        for (let q = a; q <= e; q++)
          if (Number.isNaN(arr[q])) {
            let l = q,
              u = q;
            while (l > 0 && Number.isNaN(arr[l])) l--;
            while (u < nx - 1 && Number.isNaN(arr[u])) u++;
            const x = arr[l],
              y = arr[u];
            arr[q] = Number.isNaN(x) ? y : Number.isNaN(y) ? x : Math.max(x, y);
          }
      };
      fill(edge);
      fill(yOut);
      let top = 0;
      for (let q = a; q <= e; q++) top = Math.max(top, edge[q]);
      arches.push({ ...ar, a, e, x0: b.min[0] + a * h, x1: b.min[0] + (e + 1) * h, top });
    }
    sides.push({ s, edge, yOut, base, arches, open });
  }
  const x0 = b.min[0];
  // a point in an arch's tunnel: in an arch's run, below the lower edge there,
  // on that side of the centre line and deeper than the outer skin at the lip
  const inTunnel = (p: ArrayLike<number>, depth = shallow, under = below) => {
    for (const sd of sides) {
      if (Math.sign(p[1] - (b.min[1] + b.max[1]) / 2) !== sd.s) continue;
      const i = Math.floor((p[0] - x0) / h);
      if (i < 0 || i >= nx) continue;
      if (!sd.arches.some((a) => i >= a.a && i <= a.e)) continue;
      // (a little under the edge: a lip's flange at the edge is the lip's, not in the opening)
      if (p[2] < sd.edge[i] - under && sd.s * p[1] < sd.yOut[i] - depth) return true;
    }
    return false;
  };
  return { sides, inTunnel, h, x0, nx, shallow };
}

// What is seen only through an arch goes (the top of a wheel tub over the
// opening, a liner): its outside side (from step 1) looked at again along the
// same 48 lines; a line that runs through an arch's tunnel on its way out does
// not count. Seen by no other line: it goes.
export function throughArches(mesh: Mesh, keep: ArrayLike<number>, side: Int8Array, A: Arches, table: Mesh, partOf: Int32Array, body: number, { dirs = 48 } = {}): Uint8Array {
  const P = mesh.positions,
    I = mesh.indices,
    F = I.length / 3;
  const allP = new Float32Array(P.length + table.positions.length);
  allP.set(P);
  allP.set(table.positions, P.length);
  const keptIdx: number[] = [];
  for (let f = 0; f < F; f++) if (keep[f]) keptIdx.push(I[f * 3], I[f * 3 + 1], I[f * 3 + 2]);
  for (let k = 0; k < table.indices.length; k++) keptIdx.push(table.indices[k] + P.length / 3);
  const cast = rayCasterFacing(allP, Uint32Array.from(keptIdx));
  const b = bounds(P),
    D = fibDirs(dirs),
    eps = Math.max(...b.size) * 2e-5;
  const out = new Uint8Array(F);
  // where to look: faces over an arch, deeper than its outer skin
  const near = (c: number[]) =>
    A.sides.some((sd) => {
      const i = Math.floor((c[0] - A.x0) / A.h);
      return Math.sign(c[1]) === sd.s && sd.arches.some((a) => i >= a.a - 8 && i <= a.e + 8) && sd.s * c[1] < (sd.yOut[Math.min(A.nx - 1, Math.max(0, i))] || 0) - A.shallow;
    });
  for (let f = 0; f < F; f++) {
    if (!keep[f] || !side[f]) continue;
    const v = [0, 1, 2].map((k) => [P[I[f * 3 + k] * 3], P[I[f * 3 + k] * 3 + 1], P[I[f * 3 + k] * 3 + 2]]);
    const c = [0, 1, 2].map((k) => (v[0][k] + v[1][k] + v[2][k]) / 3);
    if (!near(c)) continue;
    const e1 = v[1].map((x, k) => x - v[0][k]),
      e2 = v[2].map((x, k) => x - v[0][k]);
    const nn = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]];
    const l = Math.hypot(...nn);
    if (!l) continue;
    const no = nn.map((x) => (x / l) * side[f]);
    const pts = [c, ...v.map((V) => c.map((x, k) => x + (V[k] - x) * 0.6))];
    let seen = 0,
      other = 0;
    for (const d of D) {
      if (d[0] * no[0] + d[1] * no[1] + d[2] * no[2] < 0.08) continue;
      for (const p of pts) {
        const o = p.map((x, k) => x + no[k] * eps);
        if (cast(o, d)) continue;
        seen++;
        // its way out: through an arch's tunnel?
        let via = false;
        for (let t = 0.25; t < 80 && !via; t += 0.25) {
          const q = o.map((x, k) => x + d[k] * t);
          if (q[0] < b.min[0] || q[0] > b.max[0] || q[1] < b.min[1] || q[1] > b.max[1] || q[2] < b.min[2] || q[2] > b.max[2]) break;
          if (A.inTunnel(q, -0.5, 0)) via = true;
        }
        if (!via) other++;
      }
    }
    if (seen && !other) out[f] = 1;
  }
  // Decided per part (step 2), never for the body: a part that is seen only
  // through an arch, almost all of it (a wheel tub, a liner), goes whole. Single
  // faces of the body seen only through an arch (the inside of a flare's lip)
  // stay: dropping them one by one would leave the skin in tatters.
  const drop = new Uint8Array(F);
  const tot = new Map<number, number>(),
    thr = new Map<number, number>();
  for (let f = 0; f < F; f++)
    if (keep[f] && partOf[f] >= 0) {
      tot.set(partOf[f], (tot.get(partOf[f]) ?? 0) + 1);
      if (out[f]) thr.set(partOf[f], (thr.get(partOf[f]) ?? 0) + 1);
    }
  // ...and spans its arch: as long as most of the arch (a small piece of
  // the skin's lip, cut loose in step 1, does not)
  const xr = new Map<number, [number, number]>();
  for (let f = 0; f < F; f++)
    if (keep[f] && partOf[f] >= 0)
      for (let k = 0; k < 3; k++) {
        const x = P[I[f * 3 + k] * 3],
          r = xr.get(partOf[f]) ?? [Infinity, -Infinity];
        xr.set(partOf[f], [Math.min(r[0], x), Math.max(r[1], x)]);
      }
  const spans = (p: number) => {
    const [a, b2] = xr.get(p)!;
    return A.sides.some((sd) => sd.arches.some((ar) => Math.min(b2, ar.x1) - Math.max(a, ar.x0) >= 0.6 * (ar.x1 - ar.x0)));
  };
  for (let f = 0; f < F; f++) {
    const p = partOf[f];
    if (!keep[f] || p < 0 || p === body) continue;
    if ((thr.get(p) ?? 0) >= 0.5 * tot.get(p)! && spans(p)) drop[f] = 1;
  }
  return drop;
}
