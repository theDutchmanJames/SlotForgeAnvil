// Shell's arch blocks, as Stepped and Clay cut them: per arch (placed by the
// chassis tyres, step 3's archesOf), a block in the arch's shape seen from the
// side (under the lip, down past the ground), pushed from outside the car to
// its centre line, and cut out of the finished solid. The outer skin seen
// across the block (a bonnet beside a front arch, from above) is guarded: a
// wall under it stays, everywhere deeper than the arch's own mouth.
import type { Manifold } from 'manifold-3d';
import { bounds, type Bounds } from '../bounds.ts';
import { rayCasterFacing, type RayCastFacing } from '../rays.ts';
import { distanceTo, isoSurface, rasterise, solids, toSolid } from '../shellwall.ts';
import type { Mesh, Vec2, Vec3 } from '../types.ts';
import type { Arch, Arches, ArchSide } from './arches.ts';

export function archBlocks(mesh: Mesh, keep: ArrayLike<number>, side: Int8Array, A: Arches, wall: number, { step = 0.1, clear = 0.05, guardOn = true } = {}): Manifold[] {
  const w = solids();
  const P = mesh.positions,
    I = mesh.indices,
    F = I.length / 3;
  const b = bounds(P),
    yc = (b.min[1] + b.max[1]) / 2;
  const keptIdx: number[] = [];
  for (let f = 0; f < F; f++) if (keep[f]) keptIdx.push(I[f * 3], I[f * 3 + 1], I[f * 3 + 2]);
  const cast = rayCasterFacing(P, Uint32Array.from(keptIdx));
  const col = (x: number) => Math.min(A.nx - 1, Math.max(0, Math.floor((x - A.x0) / A.h)));
  const blocks: Manifold[] = [];
  for (const sd of A.sides)
    for (const ar of sd.arches) {
      const s = sd.s;
      // the lip, exactly: per slice along the car, the lowest skin met by lines
      // straight up through the band just under the outer surface
      const xs: number[] = [],
        lip: number[] = [];
      for (let x = ar.x0; x <= ar.x1 + 1e-9; x += step) {
        const q = col(x),
          yo = sd.yOut[q];
        let z = Infinity;
        if (!Number.isNaN(yo))
          for (let t = 0; t <= 4; t++) {
            const y = yc + s * (yo - (t / 4) * A.shallow);
            const r = cast([x, y, b.min[2] - 1], [0, 0, 1]);
            if (r) z = Math.min(z, b.min[2] - 1 + r.t);
          }
        // (no skin met: the edge as step 3 saw it, half a slice lower to be safe)
        if (!Number.isFinite(z) || z > sd.edge[q] + A.h) z = sd.edge[q] - A.h / 2;
        xs.push(x);
        lip.push(z - clear);
      }
      const zb = b.min[2] - 5,
        Hy = s > 0 ? b.max[1] + 5 - yc : yc - (b.min[1] - 5);
      const poly: Vec2[] = [
        [xs[0], zb],
        [xs[xs.length - 1], zb],
      ];
      for (let k = xs.length - 1; k >= 0; k--) poly.push([xs[k], Math.max(lip[k], zb + 0.5)]);
      const cs = new w.CrossSection([poly]);
      // extruded along z, turned so that runs along y (-Hy..0), then moved to its side
      const ex = cs.extrude(Hy);
      const turned = ex.rotate([90, 0, 0]);
      let block = turned.translate([0, s > 0 ? yc + Hy : yc, 0]);
      cs.delete();
      ex.delete();
      turned.delete();
      if (guardOn) {
        const g = guardFor(mesh, keep, side, sd, ar, xs, lip, wall, A, yc, b, cast);
        if (g) {
          const nb = block.subtract(g);
          nb.numTri();
          block.delete();
          g.delete();
          block = nb;
        }
      }
      blocks.push(block);
    }
  return blocks;
}

// The skin seen across the block, deeper than the arch's mouth: kept a wall
// (and 0.3 mm) thick under it.
function guardFor(mesh: Mesh, keep: ArrayLike<number>, side: Int8Array, sd: ArchSide, ar: Arch, xs: number[], lip: number[], wall: number, A: Arches, yc: number, b: Bounds, cast: RayCastFacing): Manifold | null {
  const P = mesh.positions,
    I = mesh.indices,
    F = I.length / 3,
    s = sd.s;
  const h = Math.max(0.15, wall / 4),
    pad = wall + 1;
  const lipTop = Math.max(...lip);
  const mouth = (x: number) => {
    const yo = sd.yOut[Math.min(A.nx - 1, Math.max(0, Math.floor((x - A.x0) / A.h)))];
    return (Number.isNaN(yo) ? 0 : yo) - (A.shallow + wall + 1);
  };
  const lipAt = (x: number) => {
    const k = Math.round((x - xs[0]) / (xs[1] - xs[0] || 1));
    return lip[Math.min(lip.length - 1, Math.max(0, k))];
  };
  const inBlock = (p: number[]) => p[0] >= ar.x0 && p[0] <= ar.x1 && p[2] < lipAt(p[0]) && s * (p[1] - yc) >= 0 && s * (p[1] - yc) < mouth(p[0]);
  // the outer skin faces near the block's inner part
  const seeds = new Uint8Array(F);
  let any = false;
  for (let f = 0; f < F; f++) {
    if (!keep[f] || !side[f]) continue;
    const c = [0, 1, 2].map((k) => (P[I[f * 3] * 3 + k] + P[I[f * 3 + 1] * 3 + k] + P[I[f * 3 + 2] * 3 + k]) / 3);
    if (c[0] < ar.x0 - pad || c[0] > ar.x1 + pad || s * (c[1] - yc) < -pad || c[2] > lipTop + pad) continue;
    if (s * (c[1] - yc) > mouth(c[0]) + pad) continue;
    // seen across the block: from above, ahead or behind, with nothing in the way
    // (a wheel tub, seen only up through the arch, is not)
    const e = [0, 1, 2].map((k) => [P[I[f * 3 + 1] * 3 + k] - P[I[f * 3] * 3 + k], P[I[f * 3 + 2] * 3 + k] - P[I[f * 3] * 3 + k]]);
    const nn = [e[1][0] * e[2][1] - e[2][0] * e[1][1], e[2][0] * e[0][1] - e[0][0] * e[2][1], e[0][0] * e[1][1] - e[1][0] * e[0][1]];
    const l = Math.hypot(...nn) || 1,
      no = nn.map((x) => (x / l) * side[f]);
    let seen = false;
    for (const dv of [
      [0, 0, 1],
      [1, 0, 0],
      [-1, 0, 0],
    ]) {
      if (dv[0] * no[0] + dv[1] * no[1] + dv[2] * no[2] < 0.1) continue;
      if (
        !cast(
          c.map((x, k) => x + no[k] * 1e-3),
          dv,
        )
      ) {
        seen = true;
        break;
      }
    }
    if (!seen) continue;
    seeds[f] = 1;
    any = true;
  }
  if (!any) return null;
  const o: Vec3 = [ar.x0 - pad - 2 * h, s > 0 ? yc - pad - 2 * h : b.min[1] - 2 * h, b.min[2] - 2 * h];
  const top = [ar.x1 + pad + 2 * h, s > 0 ? b.max[1] + 2 * h : yc + pad + 2 * h, lipTop + pad + 2 * h];
  const n = [0, 1, 2].map((k) => Math.ceil((top[k] - o[k]) / h));
  const N = n[0] * n[1] * n[2],
    sxy = n[0] * n[1];
  const cells = new Uint8Array(N);
  rasterise(mesh, seeds, o, h, n, cells);
  const d = distanceTo((g) => cells[g] === 1, n);
  const gf = new Float32Array(N).fill(-3);
  let cnt = 0;
  for (let g = 0; g < N; g++) {
    const v = (wall + 0.3 - d[g] * h) / h;
    if (v <= -1.5) continue;
    const i = g % n[0],
      j = ((g - i) / n[0]) % n[1],
      k = Math.floor(g / sxy);
    const p = [o[0] + (i + 0.5) * h, o[1] + (j + 0.5) * h, o[2] + (k + 0.5) * h];
    // (a cell and a half round the block too: its edge falls between cells)
    let near = false;
    for (const [dx, dz] of [
      [0, 0],
      [1.5 * h, 0],
      [-1.5 * h, 0],
      [0, 1.5 * h],
      [0, -1.5 * h],
    ])
      if (inBlock([p[0] + dx, p[1], p[2] + dz])) {
        near = true;
        break;
      }
    if (!near) continue;
    gf[g] = Math.max(-3, Math.min(3, v));
    if (v > 0) cnt++;
  }
  if (!cnt) return null;
  return toSolid(isoSurface(gf, n, o, h), false);
}
