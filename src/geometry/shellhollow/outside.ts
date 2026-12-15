// Shell, step 1: find the outside.
// Every face is looked at from both its sides, along 48 straight lines spread
// over the whole sphere (exact rays, no grid). The side seen from more of them
// is its outside. Seen about as much from both sides: a fin (a single sheet out
// in the air: wing blade, mirror, the skin of an open model); its outside is
// the side away from the car's middle. Seen from neither: hidden (an interior,
// a part inside the body): dropped.
import { bounds } from '../bounds.ts';
import { progress } from '../progress.ts';
import { rayCasterFacing } from '../rays.ts';
import type { Mesh } from '../types.ts';

/** n directions spread evenly over the sphere. */
export function fibDirs(n: number): number[][] {
  const out: number[][] = [],
    g = Math.PI * (3 - Math.sqrt(5));
  for (let i = 0; i < n; i++) {
    const z = 1 - (2 * (i + 0.5)) / n,
      r = Math.sqrt(1 - z * z);
    out.push([Math.cos(g * i) * r, Math.sin(g * i) * r, z]);
  }
  return out;
}

/** The table under the car: a sheet closing the underside, and how far each point of it is from its edge. */
export interface Table extends Mesh {
  edge: (x: number, y: number) => number;
}

// Corners matched by position: each corner's number among the distinct positions.
export function cornerIds(P: Float32Array): { id: Int32Array; count: number } {
  const vid = new Map<string, number>(),
    id = new Int32Array(P.length / 3);
  for (let v = 0; v < id.length; v++) {
    const k = `${P[v * 3]},${P[v * 3 + 1]},${P[v * 3 + 2]}`;
    let x = vid.get(k);
    if (x === undefined) vid.set(k, (x = vid.size));
    id[v] = x;
  }
  return { id, count: vid.size };
}

// The table: a sheet closing the underside, inside the car's outline seen from
// above, at the height of the body's lower edge (followed inwards from the
// outline), so nothing is seen through the open underside.
export function tableOf(mesh: Mesh, cell = 0.5, { overhang = true } = {}): Table {
  const P = mesh.positions,
    I = mesh.indices,
    F = I.length / 3;
  const b = bounds(P);
  const ox = b.min[0] - 2 * cell,
    oy = b.min[1] - 2 * cell;
  const W = Math.ceil(b.size[0] / cell) + 4,
    H = Math.ceil(b.size[1] / cell) + 4;
  const low = new Float32Array(W * H).fill(Infinity);
  for (let f = 0; f < F; f++) {
    const v = [0, 1, 2].map((k) => I[f * 3 + k] * 3);
    const l = Math.max(...[0, 1, 2].map((k) => Math.hypot(P[v[(k + 1) % 3]] - P[v[k]], P[v[(k + 1) % 3] + 1] - P[v[k] + 1])));
    const s = Math.max(1, Math.ceil(l / (cell * 0.4)));
    for (let u = 0; u <= s; u++)
      for (let w = 0; w <= s - u; w++) {
        const t = s - u - w;
        const x = (P[v[0]] * t + P[v[1]] * u + P[v[2]] * w) / s,
          y = (P[v[0] + 1] * t + P[v[1] + 1] * u + P[v[2] + 1] * w) / s,
          z = (P[v[0] + 2] * t + P[v[1] + 2] * u + P[v[2] + 2] * w) / s;
        const g = Math.floor((y - oy) / cell) * W + Math.floor((x - ox) / cell);
        if (z < low[g]) low[g] = z;
      }
  }
  const nb4 = (g: number) => {
    const i = g % W;
    return [i > 0 ? g - 1 : -1, i < W - 1 ? g + 1 : -1, g - W, g + W];
  };
  // the outline: covered cells and the holes in them (not reached from the border)
  const out = new Uint8Array(W * H),
    q: number[] = [];
  for (let i = 0; i < W; i++) for (const j of [0, H - 1]) q.push(j * W + i);
  for (let j = 0; j < H; j++) for (const i of [0, W - 1]) q.push(j * W + i);
  for (const g of q) out[g] = 1;
  for (let s = 0; s < q.length; s++) {
    for (const r of nb4(q[s]))
      if (r >= 0 && r < W * H && !out[r] && low[r] === Infinity) {
        out[r] = 1;
        q.push(r);
      }
  }
  // Overhangs: a cell under a flare, a bumper or a ducktail is open air, not
  // the opening in the bottom. Its skin is higher than skin a little further
  // in (the panel under the overhang, going down to the body's lower edge).
  // Such cells, reached from the outline through each other, are left out
  // of the table, so they never cover the outer panels from below.
  if (overhang) {
    const Hc = b.size[2],
      band = Math.max(0.5, 0.04 * Hc),
      reach = Math.max(b.size[0], b.size[1]) * 0.1;
    const half = b.size[1] / 2,
      cy = (b.min[1] + b.max[1]) / 2;
    const x0 = b.min[0] + half,
      x1 = b.max[0] - half;
    const under = new Uint8Array(W * H);
    for (let g = 0; g < W * H; g++) {
      if (out[g] || low[g] === Infinity) continue;
      const i = g % W,
        jj = (g - i) / W;
      const x = ox + (i + 0.5) * cell,
        y = oy + (jj + 0.5) * cell;
      // inwards: towards the nearest point of the car's centre line
      const tx = Math.min(x1, Math.max(x0, x)),
        dx = tx - x,
        dy = cy - y,
        dl = Math.hypot(dx, dy);
      if (dl < cell) continue;
      for (let t = cell; t <= Math.min(reach, dl); t += cell * 0.5) {
        const gi = Math.floor((x + (dx / dl) * t - ox) / cell),
          gj = Math.floor((y + (dy / dl) * t - oy) / cell);
        const r = gj * W + gi;
        if (gi < 0 || gj < 0 || gi >= W || gj >= H) break;
        if (low[r] < low[g] - band) {
          under[g] = 1;
          break;
        }
      }
    }
    const q3: number[] = [];
    for (let g = 0; g < W * H; g++) {
      if (!under[g]) continue;
      if (nb4(g).some((r) => r < 0 || r >= W * H || out[r])) q3.push(g);
    }
    for (const g of q3) out[g] = 2;
    for (let s = 0; s < q3.length; s++) {
      for (const r of nb4(q3[s]))
        if (r >= 0 && r < W * H && !out[r] && under[r]) {
          out[r] = 2;
          q3.push(r);
        }
    }
  }
  // heights: the lower edge (lowest point of the outline's own cells), carried inwards to each cell from the nearest edge
  const zt = new Float32Array(W * H).fill(NaN),
    q2: number[] = [];
  for (let g = 0; g < W * H; g++) {
    if (out[g]) continue;
    if (nb4(g).some((r) => r < 0 || out[r])) {
      zt[g] = low[g];
      q2.push(g);
    }
  }
  for (let s = 0; s < q2.length; s++) {
    const g = q2[s];
    for (const r of nb4(g))
      if (r >= 0 && r < W * H && !out[r] && Number.isNaN(zt[r])) {
        zt[r] = zt[g];
        q2.push(r);
      }
  }
  // ...and smoothed a little, so the sheet has no steps
  for (let pass = 0; pass < 4; pass++) {
    const z2 = zt.slice();
    for (let g = 0; g < W * H; g++)
      if ((!out[g] && low[g] === Infinity) || (!out[g] && zt[g] > low[g] + 0.01)) {
        let s = 0,
          m = 0;
        for (const r of [g, ...nb4(g)])
          if (r >= 0 && !out[r] && !Number.isNaN(zt[r])) {
            s += zt[r];
            m++;
          }
        if (m) z2[g] = Math.min(low[g], s / m);
      }
    zt.set(z2);
  }
  const pos: number[] = [],
    idx: number[] = [],
    vid = new Map<number, number>();
  const vtx = (i: number, j: number, z: number) => {
    const k = j * (W + 1) + i;
    let v = vid.get(k);
    if (v === undefined) {
      vid.set(k, (v = pos.length / 3));
      pos.push(ox + i * cell, oy + j * cell, z);
    }
    return v;
  };
  for (let j = 0; j < H; j++)
    for (let i = 0; i < W; i++) {
      const g = j * W + i;
      if (out[g]) continue;
      // a hair under the edge, so the edge's own faces still look down past it
      const z = zt[g] - 0.02;
      const a = vtx(i, j, z),
        b2 = vtx(i + 1, j, z),
        c = vtx(i + 1, j + 1, z),
        d = vtx(i, j + 1, z);
      idx.push(a, b2, c, a, c, d);
    }
  // how far each table cell is from the table's edge (mm), for the outward rule
  const ed = new Float32Array(W * H).fill(Infinity),
    q4: number[] = [];
  for (let g = 0; g < W * H; g++) {
    if (out[g]) continue;
    if (nb4(g).some((r) => r < 0 || r >= W * H || out[r])) {
      ed[g] = 0;
      q4.push(g);
    }
  }
  for (let s = 0; s < q4.length; s++) {
    const g = q4[s];
    for (const r of nb4(g))
      if (r >= 0 && r < W * H && !out[r] && ed[r] === Infinity) {
        ed[r] = ed[g] + cell;
        q4.push(r);
      }
  }
  const edge = (x: number, y: number) => {
    const i = Math.floor((x - ox) / cell),
      j = Math.floor((y - oy) / cell);
    return i < 0 || j < 0 || i >= W || j >= H ? 0 : ed[j * W + i];
  };
  return { positions: Float32Array.from(pos), indices: Uint32Array.from(idx), edge };
}

/** Step 1's answer per face: kind 0 hidden, 1 outside one way, 2 fin; side +1 / -1 the outside as wound (0 hidden). */
export interface Outside {
  kind: Uint8Array;
  side: Int8Array;
  table: Table;
}

export function findOutside(mesh: Mesh, { dirs = 48, ratio = 2, pairMax = 3, edgeNear = 2 } = {}): Outside {
  const P = mesh.positions,
    I = mesh.indices,
    F = I.length / 3;
  const b = bounds(P);
  const eps = Math.max(...b.size) * 2e-5;
  const tb = tableOf(mesh);
  const allP = new Float32Array(P.length + tb.positions.length);
  allP.set(P);
  allP.set(tb.positions, P.length);
  const allI = new Uint32Array(I.length + tb.indices.length);
  allI.set(I);
  for (let k = 0; k < tb.indices.length; k++) allI[I.length + k] = tb.indices[k] + P.length / 3;
  const castFacing = rayCasterFacing(allP, allI);
  const castFace = (o: number[], d: number[], max: number) => {
    const h = castFacing(o, d);
    return h && h.t <= max ? { face: h.f, t: h.t } : null;
  };
  const D = fibDirs(dirs);
  const mid = [(b.min[0] + b.max[0]) / 2, (b.min[1] + b.max[1]) / 2, b.min[2] + b.size[2] * 0.35];
  const cyM = (b.min[1] + b.max[1]) / 2,
    cx0 = b.min[0] + b.size[1] / 2,
    cx1 = b.max[0] - b.size[1] / 2;
  const side = new Int8Array(F),
    plusF = new Float32Array(F),
    minusF = new Float32Array(F);
  const kind = new Uint8Array(F); // 0 hidden, 1 outside one way, 2 fin
  for (let f = 0; f < F; f++) {
    if (f % 2000 === 0) progress(f / F, 'finding the outside');
    const a = I[f * 3] * 3,
      c1 = I[f * 3 + 1] * 3,
      c2 = I[f * 3 + 2] * 3;
    const A = [P[a], P[a + 1], P[a + 2]],
      B = [P[c1], P[c1 + 1], P[c1 + 2]],
      C = [P[c2], P[c2 + 1], P[c2 + 2]];
    const e1 = B.map((x, k) => x - A[k]),
      e2 = C.map((x, k) => x - A[k]);
    const nn = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]];
    const l = Math.hypot(...nn);
    if (!l) continue;
    const n = nn.map((x) => x / l);
    // the middle and three points part way to the corners
    const ctr = [0, 1, 2].map((k) => (A[k] + B[k] + C[k]) / 3);
    const pts = [ctr, ...[A, B, C].map((V) => ctr.map((x, k) => x + (V[k] - x) * 0.6))];
    let plus = 0,
      minus = 0,
      pn = 0,
      mn = 0;
    // outwards in plan: from the nearest point of the car's centre line
    const ox = ctr[0] - Math.min(cx1, Math.max(cx0, ctr[0])),
      oy = ctr[1] - cyM,
      ol = Math.hypot(ox, oy) || 1;
    for (const d of D) {
      const dn = d[0] * n[0] + d[1] * n[1] + d[2] * n[2];
      if (Math.abs(dn) < 0.08) continue;
      const s = dn > 0 ? 1 : -1;
      // a line that meets the table heading outwards passes under the body's
      // edge into open air: the table only closes the opening, so it counts as seen
      const hl = Math.hypot(d[0], d[1]);
      const outward = hl > 0.2 && (d[0] * ox + d[1] * oy) / (hl * ol) > 0.3;
      let seen = 0;
      for (const p of pts) {
        const o = p.map((x, k) => x + n[k] * eps * s);
        const h = castFacing(o, d);
        if (!h) {
          seen++;
          continue;
        }
        // ...but only where it meets the table near its edge: under the
        // body's lower edge, not out in the middle of the opening
        if (outward && h.f >= F && tb.edge(o[0] + d[0] * h.t, o[1] + d[1] * h.t) <= edgeNear) seen++;
      }
      if (s > 0) {
        plus += seen;
        pn += pts.length;
      } else {
        minus += seen;
        mn += pts.length;
      }
    }
    const pf = pn ? plus / pn : 0,
      mf = mn ? minus / mn : 0;
    plusF[f] = pf;
    minusF[f] = mf;
    if (!pf && !mf) continue; // hidden
    if (pf >= ratio * mf) {
      side[f] = 1;
      kind[f] = 1;
    } else if (mf >= ratio * pf) {
      side[f] = -1;
      kind[f] = 1;
    } else {
      kind[f] = 2;
      const t = (mid[0] - ctr[0]) * n[0] + (mid[1] - ctr[1]) * n[1] + (mid[2] - ctr[2]) * n[2];
      side[f] = t > 0 ? -1 : 1;
    }
  }
  // Thin shells: a face of a closed part, its front seen far less than the
  // opposite-facing face just behind it (the panel's outer side), is the
  // panel's old inner skin, seen only through an opening: not outside.
  const closed = closedFaces(mesh);
  for (let f = 0; f < F; f++) {
    if (!closed[f] || !kind[f]) continue;
    const n = faceNormalOrNull(P, I, f);
    if (!n) continue;
    // in a closed part the front (as wound) is the outside of the material
    const vis = plusF[f];
    if (vis >= 0.25) continue;
    const a = I[f * 3] * 3,
      c1 = I[f * 3 + 1] * 3,
      c2 = I[f * 3 + 2] * 3;
    const ctr = [0, 1, 2].map((k) => (P[a + k] + P[c1 + k] + P[c2 + k]) / 3);
    const back = n.map((x) => -x);
    const hit = castFace(
      ctr.map((x, k) => x - n[k] * eps),
      back,
      pairMax,
    );
    if (!hit) continue;
    const g = hit.face;
    if (g >= F || !closed[g]) continue;
    const ng = faceNormal(P, I, g);
    if (ng[0] * n[0] + ng[1] * n[1] + ng[2] * n[2] > -0.5) continue;
    if (vis < 0.5 * plusF[g]) {
      kind[f] = 0;
      side[f] = 0;
    }
  }
  fillPinholes(mesh, kind, side);
  agreeSides(mesh, kind, side, plusF, minusF);
  return { side, kind, table: tb };
}

function faceNormalOrNull(P: Float32Array, I: Uint32Array, f: number): number[] | null {
  const a = I[f * 3] * 3,
    c1 = I[f * 3 + 1] * 3,
    c2 = I[f * 3 + 2] * 3;
  const e1 = [0, 1, 2].map((k) => P[c1 + k] - P[a + k]),
    e2 = [0, 1, 2].map((k) => P[c2 + k] - P[a + k]);
  const nn = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]];
  const l = Math.hypot(...nn);
  return l ? nn.map((x) => x / l) : null;
}
function faceNormal(P: Float32Array, I: Uint32Array, f: number): number[] {
  const a = I[f * 3] * 3,
    c1 = I[f * 3 + 1] * 3,
    c2 = I[f * 3 + 2] * 3;
  const e1 = [0, 1, 2].map((k) => P[c1 + k] - P[a + k]),
    e2 = [0, 1, 2].map((k) => P[c2 + k] - P[a + k]);
  const nn = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]];
  const l = Math.hypot(...nn) || 1;
  return nn.map((x) => x / l);
}
function faceArea(P: Float32Array, I: Uint32Array, f: number): number {
  const a = I[f * 3] * 3,
    c1 = I[f * 3 + 1] * 3,
    c2 = I[f * 3 + 2] * 3;
  const e1 = [0, 1, 2].map((k) => P[c1 + k] - P[a + k]),
    e2 = [0, 1, 2].map((k) => P[c2 + k] - P[a + k]);
  return Math.hypot(e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]) / 2;
}

// The edges between faces (corners matched by position): per edge, its faces.
function edgeFaces(mesh: Mesh, id: Int32Array, V: number, only: ((f: number) => boolean) | null = null): Map<number, number[]> {
  const I = mesh.indices,
    F = I.length / 3,
    edges = new Map<number, number[]>();
  for (let f = 0; f < F; f++) {
    if (only && !only(f)) continue;
    for (let k = 0; k < 3; k++) {
      const a = id[I[f * 3 + k]],
        b = id[I[f * 3 + ((k + 1) % 3)]];
      const e = a < b ? a * V + b : b * V + a;
      let l = edges.get(e);
      if (!l) edges.set(e, (l = []));
      l.push(f);
    }
  }
  return edges;
}

// Faces of closed parts (every edge shared by an even number of faces, corners matched by position), with some volume.
function closedFaces(mesh: Mesh): Uint8Array {
  const P = mesh.positions,
    I = mesh.indices,
    F = I.length / 3;
  const { id, count: V } = cornerIds(P);
  const edges = edgeFaces(mesh, id, V);
  const part = new Int32Array(F).fill(-1),
    parts: { open: boolean; vol: number }[] = [];
  for (let f0 = 0; f0 < F; f0++) {
    if (part[f0] >= 0) continue;
    const q = [f0];
    part[f0] = parts.length;
    let open = false;
    for (let s = 0; s < q.length; s++) {
      const f = q[s];
      for (let k = 0; k < 3; k++) {
        const a = id[I[f * 3 + k]],
          b = id[I[f * 3 + ((k + 1) % 3)]];
        const fs = edges.get(a < b ? a * V + b : b * V + a)!;
        if (fs.length % 2) open = true;
        for (const g of fs)
          if (part[g] < 0) {
            part[g] = parts.length;
            q.push(g);
          }
      }
    }
    let vol = 0;
    for (const f of q) {
      const a = I[f * 3] * 3,
        b = I[f * 3 + 1] * 3,
        c = I[f * 3 + 2] * 3;
      vol += P[a] * (P[b + 1] * P[c + 2] - P[b + 2] * P[c + 1]) - P[a + 1] * (P[b] * P[c + 2] - P[b + 2] * P[c]) + P[a + 2] * (P[b] * P[c + 1] - P[b + 1] * P[c]);
    }
    parts.push({ open, vol: vol / 6 });
  }
  const out = new Uint8Array(F);
  for (let f = 0; f < F; f++) {
    const p = parts[part[f]];
    if (!p.open && p.vol > 1e-3) out[f] = 1;
  }
  return out;
}

// Pinholes: a small patch of dropped faces with kept outer skin all round it
// (every edge of the patch shared with a kept face, none open) is a hole the
// views missed (behind a bumper, in a tight corner), not an inside: kept, its
// outside side taken from the kept faces next to it.
function fillPinholes(mesh: Mesh, kind: Uint8Array, side: Int8Array): number {
  const P = mesh.positions,
    I = mesh.indices,
    F = I.length / 3;
  const b = bounds(P);
  const lim = Math.pow(Math.max(...b.size) * 0.02, 2);
  const { id, count: V } = cornerIds(P);
  const edges = edgeFaces(mesh, id, V);
  const seen = new Uint8Array(F);
  let filled = 0;
  for (let f0 = 0; f0 < F; f0++) {
    if (kind[f0] || seen[f0]) continue;
    const q = [f0];
    seen[f0] = 1;
    let ok = true,
      A = 0;
    const nb: number[] = [];
    for (let s = 0; s < q.length; s++) {
      const f = q[s];
      A += faceArea(P, I, f);
      for (let k = 0; k < 3; k++) {
        const a = id[I[f * 3 + k]],
          c = id[I[f * 3 + ((k + 1) % 3)]];
        const fs = edges.get(a < c ? a * V + c : c * V + a)!;
        if (fs.length < 2) ok = false; // an open edge: the patch is at a rim, not in a hole
        for (const g of fs) {
          if (g === f) continue;
          if (kind[g]) nb.push(g);
          else if (!seen[g]) {
            seen[g] = 1;
            q.push(g);
          }
        }
      }
    }
    if (!ok || A > lim || !nb.length) continue;
    // the outside side: as the neighbours' (normals agreeing as wound)
    for (const f of q) {
      const nf = faceNormal(P, I, f);
      let vote = 0;
      for (const g of nb) {
        const ng = faceNormal(P, I, g);
        vote += Math.sign(ng[0] * nf[0] + ng[1] * nf[1] + ng[2] * nf[2]) * side[g];
      }
      kind[f] = 1;
      side[f] = vote >= 0 ? 1 : -1;
      filled++;
    }
  }
  return filled;
}

// One smooth surface has one outside. Kept faces joined across smooth edges
// (two faces, normals within ~25 degrees) are one surface, oriented the same
// way by their winding; its outside is the side seen most over all its area.
// (A panel behind a bumper is seen from inside the car more than from outside;
// the rest of its surface puts it right.) A surface seen about equally from
// both sides (a fin) keeps the outside most of its faces already have.
function agreeSides(mesh: Mesh, kind: Uint8Array, side: Int8Array, plusF: Float32Array, minusF: Float32Array): number {
  const P = mesh.positions,
    I = mesh.indices,
    F = I.length / 3;
  const { id, count: V } = cornerIds(P);
  const edges = new Map<number, [number, number][]>();
  for (let f = 0; f < F; f++)
    if (kind[f])
      for (let k = 0; k < 3; k++) {
        const a = id[I[f * 3 + k]],
          c = id[I[f * 3 + ((k + 1) % 3)]];
        const e = a < c ? a * V + c : c * V + a;
        let l = edges.get(e);
        if (!l) edges.set(e, (l = []));
        l.push([f, a]); // the face, and the corner its edge starts from
      }
  const N: number[][] = [],
    A = new Float32Array(F);
  for (let f = 0; f < F; f++)
    if (kind[f]) {
      N[f] = faceNormal(P, I, f);
      A[f] = faceArea(P, I, f);
    }
  const orient = new Int8Array(F),
    reg = new Int32Array(F).fill(-1);
  let turned = 0,
    R = 0;
  for (let f0 = 0; f0 < F; f0++) {
    if (!kind[f0] || reg[f0] >= 0) continue;
    const q = [f0];
    reg[f0] = R;
    orient[f0] = 1;
    for (let s2 = 0; s2 < q.length; s2++) {
      const f = q[s2];
      for (let k = 0; k < 3; k++) {
        const a = id[I[f * 3 + k]],
          c = id[I[f * 3 + ((k + 1) % 3)]];
        const list = edges.get(a < c ? a * V + c : c * V + a)!;
        if (list.length !== 2) continue;
        const [g, ga] = list[0][0] === f ? list[1] : list[0];
        if (reg[g] >= 0) continue;
        const d = N[f][0] * N[g][0] + N[f][1] * N[g][1] + N[f][2] * N[g][2];
        // the same way round: the shared edge runs opposite ways in the two faces
        const same = ga !== a;
        if (Math.abs(d) < 0.9 || (same ? d : -d) < 0) continue;
        reg[g] = R;
        orient[g] = same ? orient[f] : -orient[f];
        q.push(g);
      }
    }
    let score = 0,
      seen = 0,
      now = 0;
    for (const f of q) {
      score += A[f] * (plusF[f] - minusF[f]) * orient[f];
      seen += A[f] * (plusF[f] + minusF[f]);
      now += A[f] * side[f] * orient[f];
    }
    const s0 = Math.abs(score) >= 0.2 * seen && seen > 0 ? Math.sign(score) : Math.sign(now) || 1;
    for (const f of q) {
      const want = s0 * orient[f];
      if (side[f] !== want) {
        side[f] = want;
        turned++;
      }
    }
    R++;
  }
  return turned;
}
