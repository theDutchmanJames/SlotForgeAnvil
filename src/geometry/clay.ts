// The Clay Hollow: the outside found by pressing clay on it, the wall carved
// behind it.
//
// 1. The table. The car stands on a table that fills the space under it, up
//    to the lowest of the car above, inside its outline at the floor (its
//    lower edge, the arches' gaps bridged), kept a ball and a millimetre in
//    from that outline: the clay cannot get in underneath through an arch, but
//    still comes down beside a door to the floor.
// 2. The clay. A big slab (8% of the car's length across) rolls over the car
//    from above and every side: too big for a window or a cockpit, it says
//    which side of the skin is the outside. A small ball (Clay size, 6 mm
//    across unless set) presses into panel lines, grilles and every gap wider
//    than itself. Neither gets under the table or through a gap narrower than
//    itself. Every triangle the clay touches is outer skin. On a body closed
//    all round and turned the right way out, a face's own front is the
//    outside; on a model that is already a thin shell, its old inner skin is
//    the inside, even where the clay reaches it.
// 3. The wall, carved. The car with all of its inside filled (what neither
//    the clay nor the space under the car reaches) less everything more than
//    the wall in from the outer skin. On a thin shell the wall also goes into
//    the shell's hollow (only space closed in all round). Where the clay got
//    in (a window, an arch, under the car) there is no inside: the opening is
//    simply there. The wheel arches are cut right across to the centre line,
//    as the stepped Hollow cuts them, so no wheel tub is left. The outer skin
//    is the model's own; under masking tape nothing changes.
// Car frame: X along, Y across, Z up, standing on Z = 0.
import { bounds } from './bounds.ts';
import { nearestPoint, rayCaster } from './rays.ts';
import { closeOpenings } from './solid.ts';
import { DETAIL_SCALE, thicknessAt, type HollowDetail, type WallSpec } from './shell.ts';
import { archesOf, closedIn, closedOutwards, distanceTo, fromSolid, innerSkinOf, isoSurface, openingBlocks, rasterise, slitSlabs, solids, toSolid } from './shellwall.ts';
import type { Tape } from './tape.ts';
import { progress } from './progress.ts';
import type { Manifold } from 'manifold-3d';
import type { Mesh } from './types.ts';

/** The Clay Hollow's settings (the Hollow step with method 'clay'). */
export interface ClayHollowParams extends Partial<WallSpec> {
  method: 'clay';
  wall: number;
  /** The small ball of clay, across (mm): it gets into no gap narrower than this. 6 unless set. */
  clay?: number;
  /** How fine the grid is. */
  detail?: HollowDetail;
  /** The inside rounded off: 0 off, 1 by about a wall, 2 more. The wall never comes out thinner. */
  smooth?: number;
  /** false: the wheel arches are not cut across (a wheel tub stays as the model has it). */
  arches?: boolean;
}
/** What the Clay Hollow says about its result. */
export interface ClayHollowInfo {
  method: 'clay';
  /** 'scan': the model was already a thin open shell, built the Scan Hollow's way. */
  builtAs?: 'scan';
  /** How much of the model (by area) is sheet thinner than 0.6 of the wall. */
  thinShare?: number;
  /** Triangles the clay touched (the outer skin), of all. */
  outer: number;
  triangles: number;
  /** The model was already a thin shell: its old inner skin was found. */
  shell: boolean;
  /** Loose bits dropped. */
  loose: number;
}
export const CLAY_USUAL = 6;
const MAX_CELLS = 8e6;

export function applyClayHollow(mesh: Mesh, params: ClayHollowParams, tape?: Tape): Mesh & { info: ClayHollowInfo } {
  const wall = params.wall;
  if (!(wall > 0)) throw Error('Enter a wall thickness above 0.');
  const w = solids();
  const R = Math.max(0.5, (params.clay ?? CLAY_USUAL) / 2);
  const P = mesh.positions,
    I = mesh.indices,
    F = I.length / 3;
  const b = bounds(P);
  // The grid: a 500th of the car (Fast and Fine: coarser and finer), never more than about 12 million cells.
  let h = (Math.max(...b.size) / 500) * DETAIL_SCALE[params.detail ?? 'normal'];
  const cells = (hh: number) => b.size.reduce((a, s) => a * (Math.ceil(s / hh) + 2 * (Math.ceil(R / hh) + 4)), 1);
  const most = MAX_CELLS * (params.detail === 'fine' ? 1.5 : 1);
  while (cells(h) > most) h *= 1.05;
  const pd = Math.ceil(R / h) + 4;
  const o = b.min.map((v) => v - pd * h) as [number, number, number];
  const n = b.size.map((s) => Math.ceil(s / h) + 2 * pd) as [number, number, number];
  const [nx, ny, nz] = n,
    sxy = nx * ny,
    N = sxy * nz;
  const centre = (g: number) => {
    const i = g % nx,
      j = ((g - i) / nx) % ny,
      k = Math.floor(g / sxy);
    return [o[0] + (i + 0.5) * h, o[1] + (j + 0.5) * h, o[2] + (k + 0.5) * h];
  };
  const cellOf = (p: readonly number[]) => {
    const i = Math.floor((p[0] - o[0]) / h),
      j = Math.floor((p[1] - o[1]) / h),
      k = Math.floor((p[2] - o[2]) / h);
    return i >= 0 && j >= 0 && k >= 0 && i < nx && j < ny && k < nz ? (k * ny + j) * nx + i : -1;
  };

  // 1. The surface, and the table.
  progress(0.02, 'setting the car on the table');
  const surf = new Uint8Array(N);
  rasterise(mesh, null, o, h, n, surf);
  const blocked = surf.slice();
  // Under the car, inside its outline: outside for the new body (nothing there is filled).
  const underCar = new Uint8Array(N);
  {
    const lowK = Math.floor((b.min[2] + b.size[2] * 0.25 - o[2]) / h);
    const edge = new Uint8Array(nx * ny),
      lowest = new Int32Array(nx * ny).fill(-1);
    for (let j = 0; j < ny; j++)
      for (let i = 0; i < nx; i++)
        for (let k = 0; k < nz; k++)
          if (surf[(k * ny + j) * nx + i]) {
            lowest[j * nx + i] = k;
            if (k <= lowK) edge[j * nx + i] = 1;
            break;
          }
    // The outline at the floor: its lower edge with gaps up to 12% of the car bridged (on a picture of its own, with room round it).
    const rc = (Math.max(...b.size) * 0.12) / h;
    const P2 = Math.ceil(rc) + 3,
      W2 = nx + 2 * P2,
      H2 = ny + 2 * P2,
      m2 = [W2, H2, 1];
    const at2 = (i: number, j: number) => (j + P2) * W2 + i + P2;
    const edge2 = new Uint8Array(W2 * H2);
    for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) if (edge[j * nx + i]) edge2[at2(i, j)] = 1;
    const dE = distanceTo((g) => edge2[g] === 1, m2);
    const away = new Uint8Array(W2 * H2),
      q: number[] = [];
    for (let g = 0; g < W2 * H2; g++) {
      const i = g % W2,
        j = (g - i) / W2;
      if ((i === 0 || j === 0 || i === W2 - 1 || j === H2 - 1) && dE[g] > rc) {
        away[g] = 1;
        q.push(g);
      }
    }
    for (let s = 0; s < q.length; s++) {
      const g = q[s],
        i = g % W2;
      for (const r of [i > 0 ? g - 1 : -1, i < W2 - 1 ? g + 1 : -1, g - W2, g + W2])
        if (r >= 0 && r < W2 * H2 && !away[r] && dE[r] > rc) {
          away[r] = 1;
          q.push(r);
        }
    }
    const dO = distanceTo((g) => away[g] === 1, m2);
    for (let j = 0; j < ny; j++)
      for (let i = 0; i < nx; i++) {
        const g = j * nx + i;
        if (lowest[g] < 0 || dO[at2(i, j)] <= rc) continue;
        for (let k = 0; k < lowest[g]; k++) underCar[k * sxy + g] = 1;
        if (dO[at2(i, j)] <= rc + (R + 1) / h) continue;
        for (let k = 0; k < lowest[g] - 1; k++) blocked[k * sxy + g] = 1;
      }
  }

  // 2. The clay: where a ball's middle can be (further than its radius from
  // anything), reached from outside; and what it covers.
  progress(0.1, 'pressing the clay on');
  let dB: Float32Array | null = distanceTo((g) => blocked[g] === 1, n);
  const ballReach = (rc: number) => {
    const reached = new Uint8Array(N);
    const q: number[] = [];
    for (let g = 0; g < N; g++) {
      const i = g % nx,
        j = ((g - i) / nx) % ny,
        k = Math.floor(g / sxy);
      if ((i === 0 || j === 0 || k === 0 || i === nx - 1 || j === ny - 1 || k === nz - 1) && dB![g] > rc) {
        reached[g] = 1;
        q.push(g);
      }
    }
    for (let s = 0; s < q.length; s++) {
      const g = q[s],
        i = g % nx,
        j = ((g - i) / nx) % ny,
        k = Math.floor(g / sxy);
      for (const r of [i > 0 ? g - 1 : -1, i < nx - 1 ? g + 1 : -1, j > 0 ? g - nx : -1, j < ny - 1 ? g + nx : -1, k > 0 ? g - sxy : -1, k < nz - 1 ? g + sxy : -1])
        if (r >= 0 && !reached[r] && dB![r] > rc) {
          reached[r] = 1;
          q.push(r);
        }
    }
    return distanceTo((g) => reached[g] === 1, n);
  };
  const RbC = (Math.max(...b.size) * 0.08) / h,
    Rc = R / h;
  let dBig: Float32Array | null = ballReach(RbC);
  const dC = ballReach(Rc);
  dB = null;
  // How far in from the grid's edge a cell is: the room round the car is
  // too narrow for the slab, but out there is the open too.
  const edge = (g: number) => {
    const i = g % nx,
      j = ((g - i) / nx) % ny,
      k = Math.floor(g / sxy);
    return Math.min(i, j, k, nx - 1 - i, ny - 1 - j, nz - 1 - k);
  };
  // Where the slab is, and outside the car's box: out in the open for sure.
  // Nothing is ever added there.
  const open = new Uint8Array(N);
  for (let g = 0; g < N; g++) if (dBig[g] <= RbC + 0.5 || edge(g) < pd - 0.5) open[g] = 1;
  // (A cell and a half past a ball's edge counts as touched: it presses right onto the skin.)
  const touched = (d: Float32Array, rc: number, p: readonly number[]) => {
    const g = cellOf(p);
    return g >= 0 && d[g] <= rc + 1.5;
  };
  const slabGap = (p: readonly number[]) => {
    const g = cellOf(p);
    return g >= 0 ? dBig![g] : Infinity;
  };
  // The outer skin: the triangles the clay touches, and its outside (+1 as wound, -1 the other way).
  progress(0.3, 'finding the outer skin');
  const side = new Int8Array(F);
  for (let f = 0; f < F; f++) {
    const a = I[f * 3] * 3,
      c1 = I[f * 3 + 1] * 3,
      c2 = I[f * 3 + 2] * 3;
    const e1 = [P[c1] - P[a], P[c1 + 1] - P[a + 1], P[c1 + 2] - P[a + 2]],
      e2 = [P[c2] - P[a], P[c2 + 1] - P[a + 1], P[c2 + 2] - P[a + 2]];
    const nn = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]];
    const l = Math.hypot(nn[0], nn[1], nn[2]);
    if (!l) continue;
    const nv = nn.map((x) => (x / l) * h);
    const s = Math.max(1, Math.min(6, Math.ceil(Math.max(Math.hypot(e1[0], e1[1], e1[2]), Math.hypot(e2[0], e2[1], e2[2])) / h)));
    let plus = false,
      minus = false,
      bigPlus = false,
      bigMinus = false,
      nearPlus = Infinity,
      nearMinus = Infinity;
    for (let u = 0; u <= s; u++)
      for (let v = 0; v <= s - u; v++) {
        const ww = s - u - v;
        const p = [0, 1, 2].map((c) => (P[a + c] * ww + P[c1 + c] * u + P[c2 + c] * v) / s);
        for (const k of [1, 1.7]) {
          const fwd = p.map((x, c) => x + nv[c] * k),
            back = p.map((x, c) => x - nv[c] * k);
          if (!plus && touched(dC, Rc, fwd)) plus = true;
          if (!minus && touched(dC, Rc, back)) minus = true;
          if (!bigPlus && touched(dBig!, RbC, fwd)) bigPlus = true;
          if (!bigMinus && touched(dBig!, RbC, back)) bigMinus = true;
          nearPlus = Math.min(nearPlus, slabGap(fwd));
          nearMinus = Math.min(nearMinus, slabGap(back));
        }
      }
    // The slab decides the outside; the small ball only where the slab does not
    // reach (reached on both sides by it alone: the side nearer the slab).
    // Both sides by the slab: a thin fin out in the air (2).
    side[f] = bigPlus && bigMinus ? 2 : bigPlus ? 1 : bigMinus ? -1 : plus && minus ? (nearPlus <= nearMinus ? 1 : -1) : plus ? 1 : minus ? -1 : 0;
  }
  dBig = null;
  // Closed all round and turned the right way out: a face's own front is the outside.
  if (closedOutwards(mesh)) for (let f = 0; f < F; f++) if (side[f]) side[f] = 1;
  // Already a thin shell: its old inner skin is the inside.
  const inner = innerSkinOf(mesh);
  if (inner) for (let f = 0; f < F; f++) if (inner[f]) side[f] = 0;
  let outerN = 0;
  const keepT: number[] = [],
    sideOf = new Map<string, number>();
  const key3 = (x: number, y: number, z: number) => [x, y, z].sort((m, q) => m - q).join(',');
  for (let f = 0; f < F; f++)
    if (side[f]) {
      outerN++;
      keepT.push(I[f * 3], I[f * 3 + 1], I[f * 3 + 2]);
      sideOf.set(key3(I[f * 3], I[f * 3 + 1], I[f * 3 + 2]), side[f]);
    }
  if (!keepT.length) throw Error('The clay found no outside on this model.');
  const near = nearestPoint(P, keepT);

  // 3. The wall, carved.
  progress(0.45, 'measuring the wall');
  const spec: WallSpec = { wall, top: params.top ?? null, strokes: params.strokes ?? [] };
  const varies = Number.isFinite(spec.top) || !!spec.strokes?.length;
  const thickest = Math.max(wall, Number.isFinite(spec.top) ? spec.top! : 0, ...(spec.strokes ?? []).map((st) => st.wall));
  const wallAt = (g: number) => (!varies ? wall : wallNear && !Number.isNaN(wallNear[g]) ? wallNear[g] : thicknessAt(centre(g), spec, b.min[2], b.max[2]));
  const outside = (g: number) => dC[g] <= Rc + 0.5 || underCar[g] === 1;
  const skinCells = new Uint8Array(N);
  {
    const keepTri = new Uint8Array(F);
    for (let f = 0; f < F; f++) keepTri[f] = side[f] ? 1 : 0;
    rasterise(mesh, keepTri, o, h, n, skinCells);
  }
  // The distance to the outer skin, exact near it, and which side of it a cell is.
  const dS = distanceTo((g) => skinCells[g] === 1, n);
  const behind = new Uint8Array(N);
  // The wall a cell is in: as painted at the nearest point of the outer skin.
  const wallNear = varies ? new Float32Array(N).fill(NaN) : null;
  const bandC = (thickest + 2 * h) / h;
  for (let g = 0; g < N; g++) {
    if (dS[g] > bandC) continue;
    const p = centre(g);
    const r = near(p, (bandC + 1) * h);
    if (!r) continue;
    dS[g] = r.d / h;
    if (wallNear) wallNear[g] = thicknessAt(r.at, spec, b.min[2], b.max[2]);
    const sd = sideOf.get(key3(r.tri[0], r.tri[1], r.tri[2])) ?? 0;
    const dot = (p[0] - r.at[0]) * r.n[0] + (p[1] - r.at[1]) * r.n[1] + (p[2] - r.at[2]) * r.n[2];
    if (sd === 1 ? dot < 0 : sd === -1 ? dot > 0 : false) behind[g] = 1;
  }
  // On a thin shell the wall also goes into its hollow (space closed in all round only).
  const filled = new Uint8Array(N);
  const shut = inner ? closedIn(surf, n) : null;
  if (shut) for (let g = 0; g < N; g++) if (behind[g] && dS[g] * h <= wallAt(g) + 0.3 && outside(g) && shut[g] && !open[g]) filled[g] = 1;
  const isOut = (g: number) => outside(g) && !filled[g];
  // What is added to the body: only the wall's own room, just behind the outer
  // skin (a model that is only a thin skin has no material there). Deeper in it
  // would be carved away again; and a gap too narrow for the clay (under an
  // exhaust, between the bars of a grille) is not filled.
  const field = new Float32Array(N);
  for (let g = 0; g < N; g++)
    field[g] = isOut(g) || open[g] || dS[g] > bandC ? -3 : behind[g] ? Math.min(3, Math.min(dS[g] * h - 0.05, wallAt(g) + h - dS[g] * h) / h) : -Math.min(3, dS[g] + 0.2);
  const live: { delete(): void }[] = [];
  const keep = <T extends { delete(): void }>(x: T) => (live.push(x), x);
  // Freed as soon as done with: a dense car's solids together can fill the
  // geometry library's memory.
  const drop = (...xs: ({ delete(): void } | null)[]) => {
    for (const x of xs) {
      const i = x ? live.indexOf(x) : -1;
      if (i >= 0) {
        live.splice(i, 1);
        x!.delete();
      }
    }
  };
  try {
    progress(0.6, 'building the wall');
    let inside: Manifold;
    try {
      inside = keep(toSolid(isoSurface(field, n, o, h), false));
    } catch (e) {
      throw Error(`The car's inside: ${(e as Error).message}`);
    }
    let body: Manifold | null = null;
    // An open model (a skin): closed for the solid, its openings are filled
    // too, with nothing of the model there; so all past the wall is carved.
    let skin = false;
    try {
      body = keep(toSolid(mesh));
    } catch {
      skin = true;
      try {
        const c = closeOpenings(mesh);
        body = keep(toSolid({ positions: c.positions, indices: c.indices }));
      } catch {
        body = null;
      }
    }
    let solid = body ? keep(body.add(inside)) : inside;
    if (body) drop(inside);
    // Where the skin is thinner than the hair the inside keeps behind it (a
    // bonnet modelled as a sheet), the slit between them is closed.
    {
      // (Deeper than the stepped Hollow's: the clay's inside starts further in.
      // The sheet's underside may count as outer skin where the clay reached
      // it; behind it is still the car's inside. On a finely detailed model
      // whose whole skin is that thin there are too many to join: it is
      // left as it was.)
      const slabs = slitSlabs(mesh, (f) => side[f], (g) => !isOut(g) && !open[g] && field[g] > 0, { n, o, h }, { deep: 0.5, thin: 0.45, backOuter: true, most: 10000 });
      if (slabs) {
        const closed = keep(solid.add(slabs));
        slabs.delete();
        drop(solid);
        solid = closed;
      }
    }
    if (!tape?.length) drop(body), (body = null);
    // The cavity: further than the wall from the outer skin (never thinner
    // than asked), never into the clay's outside.
    for (let g = 0; g < N; g++) field[g] = !skin && dC[g] <= Rc + 0.5 && !filled[g] && !(inner && behind[g]) ? -3 : Math.max(-3, Math.min(3, (dS[g] * h - wallAt(g)) / h));
    // Rounded inside: the cavity evened out (averaged with its neighbours) and
    // only ever made smaller, so its corners round off and the wall gets
    // thicker there, never thinner.
    if (params.smooth) {
      const passes = Math.max(1, Math.round((params.smooth * wall) / h));
      let a = field.slice(),
        c = new Float32Array(N);
      for (let pass = 0; pass < passes; pass++) {
        for (let g = 0; g < N; g++) {
          const i = g % nx,
            j = ((g - i) / nx) % ny,
            k = Math.floor(g / sxy);
          let s2 = a[g] * 2,
            m = 2;
          if (i > 0) (s2 += a[g - 1]), m++;
          if (i < nx - 1) (s2 += a[g + 1]), m++;
          if (j > 0) (s2 += a[g - nx]), m++;
          if (j < ny - 1) (s2 += a[g + nx]), m++;
          if (k > 0) (s2 += a[g - sxy]), m++;
          if (k < nz - 1) (s2 += a[g + sxy]), m++;
          c[g] = s2 / m;
        }
        [a, c] = [c, a];
      }
      for (let g = 0; g < N; g++) field[g] = Math.min(field[g], a[g]);
    }
    progress(0.7, 'carving the inside');
    let cavity: Manifold;
    try {
      // (Only the specks taken out, a thousandth of a millimetre: the geometry
      // library cannot take them. Simplifying any more leaves long needles of
      // triangles across the inside, in an arch or a window, and thins the wall.)
      cavity = keep(keep(toSolid(isoSurface(field, n, o, h), false)).simplify(1e-3));
    } catch (e) {
      throw Error(`The cavity: ${(e as Error).message}`);
    }
    // The wheel arches cut right across to the centre line, as the stepped
    // Hollow cuts them: the clay counts a wheel well as outside, and would
    // keep the wheel tub's plate and a wall behind it. A wall deep under the
    // outside seen across an arch (the bonnet beside it, from above) stays.
    progress(0.78, 'clearing the wheel arches');
    const archCuts = params.arches === false ? [] : openingBlocks(mesh, archesOf(mesh, wall), side.map((x) => (x ? 1 : 0)), { n, o, h }, wallAt, wall, keep).cuts;
    const away = archCuts.length ? keep(w.Manifold.union([cavity, ...archCuts])) : cavity;
    progress(0.82, 'cutting');
    let cut = keep(solid.subtract(away));
    cut.numTri();
    drop(away, cavity, solid, ...archCuts);
    // Under masking tape the body stays exactly as it was.
    if (tape?.length && body) {
      const spots = tape.map((s) => {
        const ball = keep(w.Manifold.sphere(s.r, Math.max(24, Math.round(s.r / h))));
        return keep(ball.translate([s.at[0], s.at[1], s.at[2]]));
      });
      const spot = keep(w.Manifold.union(spots));
      cut = keep(keep(cut.subtract(spot)).add(keep(body.intersect(spot))));
    }
    progress(0.92, 'dropping loose bits');
    // Nothing under the car's lowest point, and no loose crumbs.
    const trimmed = keep(cut.trimByPlane([0, 0, 1], b.min[2]));
    drop(cut, body);
    const parts = trimmed.decompose();
    // (Crumbs: smaller than a 5000th of the biggest piece. A part of its own, such as a wing, is far bigger.)
    const biggest = Math.max(0, ...parts.map((s) => s.volume()));
    let kept = parts.filter((s) => s.volume() > Math.max(0.05, biggest * 2e-4));
    // A small loose bit inside the body, seen from nowhere above it, at its
    // sides or ends (what an arch's cut leaves of a wheel tub over it, seen
    // only from under the car): it would only rattle in there. A part of its
    // own (a wing, a mirror, an exhaust) is seen, or is bigger.
    if (kept.length > 1) {
      const all = fromSolid(trimmed);
      const cast = rayCaster(all.positions, all.indices);
      // (Straight up, to either side and either end: looking in at a slant, a
      // bit deep inside shows through a window and out of an arch.)
      const dirs = [
        [0, 0, 1],
        [1, 0, 0],
        [-1, 0, 0],
        [0, 1, 0],
        [0, -1, 0],
      ];
      kept = kept.filter((part) => {
        if (part.volume() > biggest * 2e-3) return true;
        const pm = fromSolid(part);
        const PP = pm.positions,
          II = pm.indices,
          FF = II.length / 3;
        for (let f = 0; f < FF; f += Math.max(1, Math.floor(FF / 200))) {
          const a = II[f * 3] * 3,
            c1 = II[f * 3 + 1] * 3,
            c2 = II[f * 3 + 2] * 3;
          const e1 = [0, 1, 2].map((k) => PP[c1 + k] - PP[a + k]),
            e2 = [0, 1, 2].map((k) => PP[c2 + k] - PP[a + k]);
          const nn = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]];
          const l = Math.hypot(nn[0], nn[1], nn[2]);
          if (!l) continue;
          const at = [0, 1, 2].map((k) => (PP[a + k] + PP[c1 + k] + PP[c2 + k]) / 3 + (nn[k] / l) * 0.02);
          if (dirs.some((d) => (d[0] * nn[0] + d[1] * nn[1] + d[2] * nn[2]) / l > 0 && cast(at, d) === Infinity)) return true;
        }
        return false;
      });
    }
    const shell = keep(w.Manifold.compose(kept));
    // (Read before its parts are freed: it is only put together as it is read.)
    const out = fromSolid(shell);
    for (const p of parts) p.delete();
    return { ...out, info: { method: 'clay', outer: outerN, triangles: F, shell: !!inner, loose: parts.length - kept.length } };
  } finally {
    for (const x of live) x.delete();
  }
}
