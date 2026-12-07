// Clean out: everything of a body that is not its outside goes, before
// Hollow builds the new wall. The car is taken as a solid (the space its
// outside closes in), shrunk by the wall; what is in that shrunk car, and
// everything straight below it, is cut away: seats, a dashboard, an old
// inner skin, closed wheel arches, a floor. Left is the outer skin, with the
// underside open, ready for an even wall inwards. The outside never moves:
// only the old triangles inside the cut-away space go, the cut follows its
// edge.
//
// The solid: on a grid, a spot is inside the car when the body is above it
// and on at least three of its four sides (along and across the car); an
// open window or an open wheel arch lets one side out, which still counts as
// inside. Its depth: how far it is from the nearest spot outside.
// Car frame: X along, Y across, Z up.
import { clip } from './arches.ts';
import { bounds } from './bounds.ts';
import { rayCaster } from './rays.ts';
import { pairEdges, partsOf } from './topology.ts';
import { keepTaped } from './tape.ts';
import type { Tape } from './tape.ts';
import type { Mesh } from './types.ts';

export interface CleanOutOptions {
  /** The thickest wall the body gets (mm). */
  wall: number;
  /** Grid size (mm); from the body's size when left out. */
  cell?: number | null;
  tape?: Tape;
}
export interface CleanOutResult {
  mesh: Mesh;
  info: { removed: number; cell: number };
}

// opts: { wall (the thickest wall the body gets), cell (grid size; from the
// body's size when left out) }. Returns { mesh, info: { removed, cell } }.
export function cleanOut(mesh: Mesh, { wall, cell = null, tape = null }: CleanOutOptions): CleanOutResult {
  if (!(wall > 0)) throw Error('Enter a wall thickness above 0.');
  const P = mesh.positions, T = mesh.indices;
  const b = bounds(P);
  const h = cell ?? Math.min(1, Math.max(0.3, Math.max(...b.size) / 360));
  const pad = 2;
  const o = b.min.map((v) => v - pad * h);
  const [nx, ny, nz] = b.size.map((s) => Math.ceil(s / h) + 2 * pad + 1);
  const X = (i: number) => o[0] + i * h, Y = (j: number) => o[1] + j * h, Z = (k: number) => o[2] + k * h;
  const at = (i: number, j: number, k: number) => (k * ny + j) * nx + i;
  const cast = rayCaster(P, T);
  const far = Math.hypot(...b.size) + 10;

  // ---- the first surface from each end of every grid line
  // Up: the top of each column. Along and across: both ends of each row.
  const top = new Float32Array(nx * ny).fill(-Infinity);
  for (let j = 0; j < ny; j++)
    for (let i = 0; i < nx; i++) {
      const t = cast([X(i), Y(j), b.max[2] + 5], [0, 0, -1]);
      if (t < far) top[j * nx + i] = b.max[2] + 5 - t;
    }
  const xLo = new Float32Array(ny * nz).fill(Infinity), xHi = new Float32Array(ny * nz).fill(-Infinity);
  for (let k = 0; k < nz; k++)
    for (let j = 0; j < ny; j++) {
      const a = cast([b.min[0] - 5, Y(j), Z(k)], [1, 0, 0]);
      if (a < far) {
        xLo[k * ny + j] = b.min[0] - 5 + a;
        xHi[k * ny + j] = b.max[0] + 5 - cast([b.max[0] + 5, Y(j), Z(k)], [-1, 0, 0]);
      }
    }
  const yLo = new Float32Array(nx * nz).fill(Infinity), yHi = new Float32Array(nx * nz).fill(-Infinity);
  for (let k = 0; k < nz; k++)
    for (let i = 0; i < nx; i++) {
      const a = cast([X(i), b.min[1] - 5, Z(k)], [0, 1, 0]);
      if (a < far) {
        yLo[k * nx + i] = b.min[1] - 5 + a;
        yHi[k * nx + i] = b.max[1] + 5 - cast([X(i), b.max[1] + 5, Z(k)], [0, -1, 0]);
      }
    }

  // ---- inside the car: the body above, and on three of the four sides
  const N = nx * ny * nz;
  const inside = new Uint8Array(N);
  let count = 0;
  for (let k = 0; k < nz; k++) {
    const z = Z(k);
    for (let j = 0; j < ny; j++) {
      const y = Y(j);
      const xl = xLo[k * ny + j], xh = xHi[k * ny + j];
      for (let i = 0; i < nx; i++) {
        if (!(z < top[j * nx + i])) continue;
        const x = X(i);
        const yl = yLo[k * nx + i], yh = yHi[k * nx + i];
        const sides = ((x > xl) as unknown as number) + ((x < xh) as unknown as number) + ((y > yl) as unknown as number) + ((y < yh) as unknown as number);
        if (sides >= 3) {
          inside[at(i, j, k)] = 1;
          count++;
        }
      }
    }
  }
  if (!count) return { mesh, info: { removed: 0, cell: h } };

  // ---- depth: the distance to the nearest spot outside (squared, exact,
  // one axis at a time)
  const D = new Float32Array(N);
  const INF = 1e20;
  for (let q = 0; q < N; q++) D[q] = inside[q] ? INF : 0;
  const line = new Float64Array(Math.max(nx, ny, nz)), out = new Float64Array(line.length);
  const v = new Int32Array(line.length + 1), zz = new Float64Array(line.length + 2);
  const edt1 = (n: number) => {
    // Felzenszwalb and Huttenlocher's lower envelope of parabolas.
    let k = 0;
    v[0] = 0;
    zz[0] = -INF;
    zz[1] = INF;
    for (let q = 1; q < n; q++) {
      let s: number;
      for (;;) {
        const p = v[k];
        s = (line[q] + q * q - (line[p] + p * p)) / (2 * q - 2 * p);
        if (s <= zz[k] && k > 0) k--;
        else break;
      }
      if (s <= zz[k]) {
        v[0] = q;
        zz[0] = -INF;
        zz[1] = INF;
        k = 0;
        continue;
      }
      k++;
      v[k] = q;
      zz[k] = s;
      zz[k + 1] = INF;
    }
    k = 0;
    for (let q = 0; q < n; q++) {
      while (zz[k + 1] < q) k++;
      const p = v[k];
      out[q] = (q - p) * (q - p) + line[p];
    }
  };
  for (let k = 0; k < nz; k++)
    for (let j = 0; j < ny; j++) {
      for (let i = 0; i < nx; i++) line[i] = D[at(i, j, k)];
      edt1(nx);
      for (let i = 0; i < nx; i++) D[at(i, j, k)] = out[i];
    }
  for (let k = 0; k < nz; k++)
    for (let i = 0; i < nx; i++) {
      for (let j = 0; j < ny; j++) line[j] = D[at(i, j, k)];
      edt1(ny);
      for (let j = 0; j < ny; j++) D[at(i, j, k)] = out[j];
    }
  for (let j = 0; j < ny; j++)
    for (let i = 0; i < nx; i++) {
      for (let k = 0; k < nz; k++) line[k] = D[at(i, j, k)];
      edt1(nz);
      for (let k = 0; k < nz; k++) D[at(i, j, k)] = Math.sqrt(out[k]) * h;
    }

  // ---- what goes: the shrunk car (deeper than the wall), grown out from
  // there to a thin layer under the outside (only the outer skin is needed:
  // Hollow builds the wall from it; an old inner wall goes too, however
  // thin), and all below it. A part thinner than two walls (a wing, a
  // mirror) has nothing that deep and stays as it is.
  const keep = Math.max(0.3, 1.5 * h);
  const gone = new Uint8Array(N);
  const queue: number[] = [];
  for (let q = 0; q < N; q++) if (D[q] > wall + h) (gone[q] = 1), queue.push(q);
  for (let n = 0; n < queue.length; n++) {
    const q = queue[n];
    const i = q % nx, j = Math.floor(q / nx) % ny, k = Math.floor(q / (nx * ny));
    for (const [di, dj, dk] of [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]]) {
      const a = i + di, c = j + dj, e = k + dk;
      if (a < 0 || c < 0 || e < 0 || a >= nx || c >= ny || e >= nz) continue;
      const r = at(a, c, e);
      if (!gone[r] && D[r] > keep) (gone[r] = 1), queue.push(r);
    }
  }
  // As a field for the cut: how far in past the thin layer, where it goes.
  for (let q = 0; q < N; q++) D[q] = gone[q] ? D[q] - keep : Math.min(0, D[q] - keep) - h;
  const roof = new Float32Array(nx * ny).fill(-1e6); // the cut-away space's top, per column
  for (let j = 0; j < ny; j++)
    for (let i = 0; i < nx; i++)
      for (let k = nz - 1; k >= 0; k--)
        if (gone[at(i, j, k)]) {
          roof[j * nx + i] = Z(k);
          break;
        }
  // The outside seen from the sides and the ends stays: where a sideways
  // ray from outside first meets the body, and that is no more than `tuck`
  // in from the furthest out the body reaches above it there (a door or a
  // bumper tucking in below its widest point). An arch's inner wall, seen
  // through the arch, lies well in from the wing above it, and goes.
  const tuck = Math.max(4, 3 * wall);
  const band = Math.max(0.3, 1.5 * h);
  // Per row: does its first meeting from that side count as the outside?
  // Going down row by row the outside steps in gradually; a jump (a ray
  // through a window opening onto the inside) does not count, nor what
  // follows it until the rows come back out to the outside.
  const step = Math.max(1.5, 3 * h);
  const outerAbove = (lo: Float32Array, rows: number, cols: number, out: number) => {
    const flag = new Uint8Array(rows * cols);
    for (let c = 0; c < cols; c++) {
      let best = out > 0 ? -Infinity : Infinity; // furthest out so far, from the top down
      let prev: number | null = null, prevOk = false;
      for (let k = rows - 1; k >= 0; k--) {
        const v = lo[k * cols + c];
        if (!Number.isFinite(v)) {
          prev = null;
          prevOk = false;
          continue;
        }
        if (out > 0 ? v > best : v < best) best = v;
        const ok: boolean = Math.abs(v - best) <= tuck && (Math.abs(v - best) <= step || (prevOk && Math.abs(v - prev!) <= step));
        if (ok) flag[k * cols + c] = 1;
        prev = v;
        prevOk = ok;
      }
    }
    return flag;
  };
  const okYLo = outerAbove(yLo, nz, nx, -1), okYHi = outerAbove(yHi, nz, nx, 1);
  const okXLo = outerAbove(xLo, nz, ny, -1), okXHi = outerAbove(xHi, nz, ny, 1);
  const lerp = (a: number, b2: number, t: number) => a + (b2 - a) * t;
  // > 0 where the body goes.
  const f = (p: ArrayLike<number>) => {
    const fi = (p[0] - o[0]) / h, fj = (p[1] - o[1]) / h, fk = (p[2] - o[2]) / h;
    if (fi < 0 || fj < 0 || fk < 0 || fi > nx - 1.001 || fj > ny - 1.001 || fk > nz - 1.001) return -1;
    const i = Math.floor(fi), j = Math.floor(fj), k = Math.floor(fk);
    const u = fi - i, w = fj - j, s = fk - k;
    const d = (a: number, c: number, e: number) => D[at(i + a, j + c, k + e)];
    const depth = lerp(lerp(lerp(d(0, 0, 0), d(1, 0, 0), u), lerp(d(0, 1, 0), d(1, 1, 0), u), w), lerp(lerp(d(0, 0, 1), d(1, 0, 1), u), lerp(d(0, 1, 1), d(1, 1, 1), u), w), s);
    // Straight below the cut-away space: a column counts where all four
    // round the spot reach down here (so the cut stays inside the wall).
    const r = Math.min(roof[j * nx + i], roof[j * nx + i + 1], roof[(j + 1) * nx + i], roof[(j + 1) * nx + i + 1]);
    let go = Math.max(depth, r - p[2]);
    // Never the outside seen from a side or an end (see above).
    const ii = Math.round(fi), jj = Math.round(fj), kk = Math.round(fk);
    const keepIf = (ok: Uint8Array, _lo: Float32Array, idx: number, d: number) => {
      if (ok[idx]) go = Math.min(go, d - band);
    };
    keepIf(okYLo, yLo, kk * nx + ii, p[1] - yLo[kk * nx + ii]);
    keepIf(okYHi, yHi, kk * nx + ii, yHi[kk * nx + ii] - p[1]);
    keepIf(okXLo, xLo, kk * ny + jj, p[0] - xLo[kk * ny + jj]);
    keepIf(okXHi, xHi, kk * ny + jj, xHi[kk * ny + jj] - p[0]);
    return go;
  };
  // A panel set back in the nose or the tail (behind a grille, a number
  // plate, a light) is outside too: looking out from it towards the front or
  // the back, roughly the way it faces, nothing is in the way, the line
  // leaves the car at its end, and the panel sits no more than a shallow
  // recess behind the car's front (or back) right round it. The inside of the
  // car (an old inner wall, a seat) lies far behind the nose or the tail, or
  // is only seen out through a window or an arch at the side. Kept: those
  // triangles, and a thin layer round them.
  const recess = 6; // mm: a grille or a light set back in a model car's nose
  const held = new Uint8Array(N);
  {
    // The car's front and back right round each spot: the furthest out the
    // first meetings from that end reach within a recess's reach.
    const reach = Math.ceil(recess / h);
    const around = (src: Float32Array, out: number) => {
      const res = new Float32Array(ny * nz);
      for (let k = 0; k < nz; k++)
        for (let j = 0; j < ny; j++) {
          let best = out < 0 ? Infinity : -Infinity;
          for (let kk = Math.max(0, k - reach); kk <= Math.min(nz - 1, k + reach); kk++)
            for (let jj = Math.max(0, j - reach); jj <= Math.min(ny - 1, j + reach); jj++) {
              const v = src[kk * ny + jj];
              if (Number.isFinite(v)) best = out < 0 ? Math.min(best, v) : Math.max(best, v);
            }
          res[k * ny + j] = best;
        }
      return res;
    };
    const front = around(xLo, -1), back = around(xHi, 1);
    // Lines to look along: within 45° of straight forward or back.
    const looks: number[][] = [];
    for (let i = 0; i < 160; i++) {
      const z = 1 - (2 * (i + 0.5)) / 160, r = Math.sqrt(1 - z * z), a = i * 2.39996;
      const d = [r * Math.cos(a), r * Math.sin(a), z];
      if (Math.abs(d[0]) >= Math.SQRT1_2) looks.push(d);
    }
    const A = [0, 0, 0], B = [0, 0, 0], C = [0, 0, 0];
    for (let t = 0; t < T.length / 3; t++) {
      for (let c = 0; c < 3; c++) {
        A[c] = P[T[t * 3] * 3 + c];
        B[c] = P[T[t * 3 + 1] * 3 + c];
        C[c] = P[T[t * 3 + 2] * 3 + c];
      }
      const m = [0, 1, 2].map((c) => (A[c] + B[c] + C[c]) / 3);
      if (f(m) <= 0) continue; // not going anyway
      const j = Math.round((m[1] - o[1]) / h), k = Math.round((m[2] - o[2]) / h);
      if (j < 0 || k < 0 || j >= ny || k >= nz) continue;
      const behindFront = m[0] - front[k * ny + j], behindBack = back[k * ny + j] - m[0];
      if (!(behindFront <= recess) && !(behindBack <= recess)) continue;
      const n = [(B[1] - A[1]) * (C[2] - A[2]) - (B[2] - A[2]) * (C[1] - A[1]), (B[2] - A[2]) * (C[0] - A[0]) - (B[0] - A[0]) * (C[2] - A[2]), (B[0] - A[0]) * (C[1] - A[1]) - (B[1] - A[1]) * (C[0] - A[0])];
      const nl = Math.hypot(n[0], n[1], n[2]);
      if (!nl) continue;
      for (let c = 0; c < 3; c++) n[c] /= nl;
      let seen = false;
      for (const d of looks) {
        // Towards the end it is shallowly behind, roughly the way it faces
        // (within 65°), and not down into the open underside.
        if (!((d[0] < 0 ? behindFront : behindBack) <= recess)) continue;
        if (d[0] * n[0] + d[1] * n[1] + d[2] * n[2] < 0.42 || d[2] < -0.2) continue;
        const s = [m[0] + d[0] * 0.01 * h, m[1] + d[1] * 0.01 * h, m[2] + d[2] * 0.01 * h];
        // Out at the end: it leaves the car's box there, not at a side or the
        // top (that would be out through a window or an arch).
        const toEnd = ((d[0] > 0 ? b.max[0] : b.min[0]) - s[0]) / d[0];
        const toSide = d[1] ? Math.max(((d[1] > 0 ? b.max[1] : b.min[1]) - s[1]) / d[1], 0) : Infinity;
        const toTop = d[2] > 0 ? (b.max[2] - s[2]) / d[2] : Infinity;
        if (toEnd > toSide || toEnd > toTop) continue;
        if (cast(s, d) === Infinity) {
          seen = true;
          break;
        }
      }
      if (!seen) continue;
      const lo = [0, 1, 2].map((c) => Math.max(0, Math.floor((Math.min(A[c], B[c], C[c]) - o[c]) / h) - 1));
      const hi = [0, 1, 2].map((c) => Math.min([nx, ny, nz][c] - 1, Math.ceil((Math.max(A[c], B[c], C[c]) - o[c]) / h) + 1));
      for (let kk = lo[2]; kk <= hi[2]; kk++) for (let jj = lo[1]; jj <= hi[1]; jj++) for (let ii = lo[0]; ii <= hi[0]; ii++) held[at(ii, jj, kk)] = 1;
    }
  }
  const isHeld = (p: ArrayLike<number>) => {
    const i = Math.round((p[0] - o[0]) / h), j = Math.round((p[1] - o[1]) / h), k = Math.round((p[2] - o[2]) / h);
    return i >= 0 && j >= 0 && k >= 0 && i < nx && j < ny && k < nz && held[at(i, j, k)] === 1;
  };
  const fHeld = (p: ArrayLike<number>) => (isHeld(p) ? Math.min(f(p), -band) : f(p));
  // Every corner kept at its own number (the new ones after), so each
  // piece left can tell which part of the model it came from.
  const cut = clip(mesh, keepTaped(fHeld, tape), false, false);
  const V0 = P.length / 3;
  // An old inner skin thinner than the layer kept under the outside (a body
  // modelled as a thin shell): a face looking into the cut-away space with the
  // outside only that thin layer behind it goes too, so the shell's outer
  // face is all that is left and Hollow can build a full wall in from it.
  const thinInner = new Uint8Array(cut.indices.length / 3);
  {
    const taped = keepTaped(() => Infinity, tape);
    const CP = cut.positions, CI = cut.indices;
    for (let t = 0; t < thinInner.length; t++) {
      const a = CI[t * 3] * 3, b2 = CI[t * 3 + 1] * 3, c = CI[t * 3 + 2] * 3;
      const u = [CP[b2] - CP[a], CP[b2 + 1] - CP[a + 1], CP[b2 + 2] - CP[a + 2]], w = [CP[c] - CP[a], CP[c + 1] - CP[a + 1], CP[c + 2] - CP[a + 2]];
      const n = [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]];
      const nl = Math.hypot(n[0], n[1], n[2]);
      if (!nl) continue;
      for (let k = 0; k < 3; k++) n[k] /= nl;
      const m = [0, 1, 2].map((k) => (CP[a + k] + CP[b2 + k] + CP[c + k]) / 3);
      if (taped(m) <= 0 || isHeld(m)) continue;
      if (!(f(m.map((x, k) => x + n[k] * (keep + h))) > 0)) continue;
      const back = cast(m.map((x, k) => x - n[k] * 1e-3 * h), n.map((x) => -x));
      // ...and past that layer is the outside, not more of the cut-away space
      // (a slat in a grille, with the inside of the car behind it).
      if (back <= keep + h && !(f(m.map((x, k) => x - n[k] * (back + keep + h))) > 0)) thinInner[t] = 1;
    }
  }
  // Bits left floating once their surroundings went: a piece cut off the
  // body itself (a scrap of a sill, a flare's lip) goes; parts the model
  // had on their own (glass, a mirror) stay unless tiny.
  const orig = partsOf(T.length / 3, pairEdges(T, P.length / 3, P).twins);
  let mainOrig = 0;
  orig.sizes.forEach((x, i) => x > orig.sizes[mainOrig] && (mainOrig = i));
  const partOfVertex = new Int32Array(V0).fill(-1);
  for (let t = 0; t < T.length / 3; t++) for (let k = 0; k < 3; k++) partOfVertex[T[t * 3 + k]] = orig.part[t];
  // The pieces as they are once a thin inner skin has gone, so scraps it
  // leaves behind are loose bits like any other.
  const live: number[] = [];
  for (let t = 0; t < thinInner.length; t++) if (!thinInner[t]) live.push(t);
  const liveIdx = new Uint32Array(live.length * 3);
  live.forEach((t, i) => liveIdx.set(cut.indices.subarray(t * 3, t * 3 + 3), i * 3));
  const { twins } = pairEdges(liveIdx, cut.positions.length / 3, cut.positions);
  const { part, sizes } = partsOf(live.length, twins);
  let biggest = 0;
  sizes.forEach((x, i) => x > sizes[biggest] && (biggest = i));
  const from = new Int32Array(sizes.length).fill(-1);
  for (let t = 0; t < part.length; t++) {
    if (from[part[t]] >= 0) continue;
    for (let k = 0; k < 3; k++) {
      const v = liveIdx[t * 3 + k];
      if (v < V0 && partOfVertex[v] >= 0) {
        from[part[t]] = partOfVertex[v];
        break;
      }
    }
  }
  const kept: number[] = [];
  for (let t = 0; t < part.length; t++) {
    const p = part[t];
    const offBody = p !== biggest && from[p] === mainOrig;
    if (!offBody && sizes[p] >= Math.max(8, sizes[biggest] * 0.002)) kept.push(liveIdx[t * 3], liveIdx[t * 3 + 1], liveIdx[t * 3 + 2]);
  }
  const map = new Int32Array(cut.positions.length / 3).fill(-1);
  let n = 0;
  for (const x of kept) if (map[x] < 0) map[x] = n++;
  const positions = new Float32Array(n * 3);
  for (let x = 0; x < map.length; x++) if (map[x] >= 0) positions.set(cut.positions.subarray(x * 3, x * 3 + 3), map[x] * 3);
  const indices = Uint32Array.from(kept, (x) => map[x]);
  return { mesh: { positions, indices }, info: { removed: T.length / 3 - indices.length / 3, cell: h } };
}
