// The body panel hammer. Each blow pushes the surface in or out along its
// own facing, strongest under the middle of the head and fading to nothing
// at its edge. Planishing blows smooth instead of push; flattening blows
// draw the surface under the head onto one flat plane; crease blows pinch
// the panel in towards the line they are struck along and raise it into a
// sharp ridge (or sink it into a groove); a move takes hold of the panel
// under the head and carries it by an offset, the rest following with a
// smooth fall-off (soft move). A dolly marks areas
// the hammer leaves alone. Where blows land, long edges are split first, so
// a stretched panel stays smooth instead of turning into large flat facets.
//
// blow: { at: [x,y,z], radius, depth, kind: 'in' | 'out' | 'planish' | 'flatten' | 'ridge' | 'groove' }
// dolly: { at: [x,y,z], radius }
import type { Mesh, Vec3 } from './types.ts';

export interface HammerBlow {
  at: Vec3;
  radius: number;
  depth: number;
  kind: 'in' | 'out' | 'planish' | 'flatten' | 'ridge' | 'groove' | 'move';
  /** Move: how far, and which way, the middle of the head is carried. */
  move?: Vec3;
  /** Move: the other side of the centre line (y = 0) is carried the mirrored way, as one move. */
  mirror?: boolean;
  /** Flatten: false files to a flat plane; otherwise the panel's own gentle curve (its crown) is kept and only the waves go. */
  curve?: boolean;
}
export interface Dolly {
  at: Vec3;
  radius: number;
}
export interface HammerOptions {
  blows?: HammerBlow[];
  dollies?: Dolly[];
}
export interface HammerInfo {
  blows: number;
  /** Edges split where the blows land. */
  added?: number;
  /** Edges flipped to tidy slivers. */
  flipped?: number;
}

const near = (p: readonly number[], q: readonly number[], r: number) => {
  const dx = p[0] - q[0], dy = p[1] - q[1], dz = p[2] - q[2];
  return dx * dx + dy * dy + dz * dz < r * r;
};

export function applyHammer(mesh: Mesh, { blows = [], dollies = [] }: HammerOptions): Mesh & { info: HammerInfo } {
  if (!blows.length) return { positions: mesh.positions, indices: mesh.indices, info: { blows: 0 } };
  for (const b of blows)
    if (!(b.radius > 0) || !Array.isArray(b.at) || !['in', 'out', 'planish', 'flatten', 'ridge', 'groove', 'move'].includes(b.kind) || (b.kind === 'move' && !(Array.isArray(b.move) && b.move.length === 3 && b.move.every(Number.isFinite))))
      throw Error('A hammer blow is damaged. Remove the step and hammer again.');
  const { pos, tri, added } = refine(Array.from(mesh.positions), Array.from(mesh.indices), blows);
  const flipped = tidy(pos, tri, blows);
  const V = pos.length / 3;

  // Neighbours, for planishing and for the facing of the surface.
  const nb = Array.from({ length: V }, () => new Set<number>());
  for (let f = 0; f < tri.length; f += 3)
    for (let k = 0; k < 3; k++) {
      const a = tri[f + k], b = tri[f + ((k + 1) % 3)];
      nb[a].add(b);
      nb[b].add(a);
    }
  const P = (v: number): Vec3 => [pos[v * 3], pos[v * 3 + 1], pos[v * 3 + 2]];

  // Vertices near any blow, found once through a coarse grid.
  const maxR = Math.max(...blows.map((b) => b.radius));
  const cell = maxR;
  const grid = new Map<string, number[]>();
  const keyOf = (x: number, y: number, z: number) => `${Math.floor(x / cell)},${Math.floor(y / cell)},${Math.floor(z / cell)}`;
  for (let v = 0; v < V; v++) {
    const k = keyOf(pos[v * 3], pos[v * 3 + 1], pos[v * 3 + 2]);
    (grid.get(k) ?? grid.set(k, []).get(k)!).push(v);
  }
  const around = (c: Vec3, r: number) => {
    const out: number[] = [];
    const span = Math.ceil(r / cell);
    const gx = Math.floor(c[0] / cell), gy = Math.floor(c[1] / cell), gz = Math.floor(c[2] / cell);
    for (let i = -span; i <= span; i++)
      for (let j = -span; j <= span; j++)
        for (let k = -span; k <= span; k++)
          for (const v of grid.get(`${gx + i},${gy + j},${gz + k}`) ?? []) if (near(P(v), c, r)) out.push(v);
    return out;
  };
  // How free a point is from dollies: 1 = free, 0 = fully held.
  const free = (p: Vec3) => {
    let f = 1;
    for (const d of dollies) {
      const dist = Math.hypot(p[0] - d.at[0], p[1] - d.at[1], p[2] - d.at[2]);
      if (dist >= d.radius) continue;
      const x = dist / d.radius;
      f = Math.min(f, x * x * (3 - 2 * x));
    }
    return f;
  };
  // Facing of the surface at each vertex (area-weighted), worked out once.
  const normals = new Float64Array(V * 3);
  for (let f = 0; f < tri.length; f += 3) {
    const A = P(tri[f]), B = P(tri[f + 1]), D = P(tri[f + 2]);
    const u = [B[0] - A[0], B[1] - A[1], B[2] - A[2]], w = [D[0] - A[0], D[1] - A[1], D[2] - A[2]];
    const n = [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]];
    for (let k = 0; k < 3; k++) for (let c = 0; c < 3; c++) normals[tri[f + k] * 3 + c] += n[c];
  }
  const facing = (verts: number[]) => {
    const n: Vec3 = [0, 0, 0];
    for (const v of verts) for (let c = 0; c < 3; c++) n[c] += normals[v * 3 + c];
    const l = Math.hypot(...n) || 1;
    return n.map((x) => x / l);
  };

  // Distance along the surface from the head, out to its edge. Going
  // round the edge of a thin panel is far, so its other side stays put.
  const alongSurface = (start: number, r: number) => {
    const dist = new Map<number, number>([[start, 0]]);
    const open: [number, number][] = [[0, start]];
    while (open.length) {
      let bi = 0;
      for (let i = 1; i < open.length; i++) if (open[i][0] < open[bi][0]) bi = i;
      const [d, v] = open[bi];
      open[bi] = open[open.length - 1];
      open.pop();
      if (d > dist.get(v)!) continue; // v was put in dist before it was put in open
      for (const w of nb[v]) {
        const nd = d + Math.hypot(pos[v * 3] - pos[w * 3], pos[v * 3 + 1] - pos[w * 3 + 1], pos[v * 3 + 2] - pos[w * 3 + 2]);
        if (nd >= r || nd >= (dist.get(w) ?? Infinity)) continue;
        dist.set(w, nd);
        open.push([nd, w]);
      }
    }
    return dist;
  };

  for (let bi = 0; bi < blows.length; bi++) {
    const blow = blows[bi];
    const r = blow.radius;
    if (blow.kind === 'move') {
      // Everything within the head comes along, joined to the panel or not
      // (a roof modelled as a piece of its own stays on its pillars; both
      // faces of a thin panel move together, so it keeps its thickness).
      const mv = blow.move!;
      const heads: [Vec3, Vec3][] = [[blow.at, mv]];
      if (blow.mirror) heads.push([[blow.at[0], -blow.at[1], blow.at[2]], [mv[0], -mv[1], mv[2]]]);
      const seen = new Set<number>();
      for (const [c] of heads) for (const v of around(c, r)) seen.add(v);
      for (const v of seen) {
        const p = P(v);
        // The nearer head carries it (across the centre line, the two blend into one).
        let best = 0, by: Vec3 = mv;
        for (const [c, m] of heads) {
          const g = Math.hypot(p[0] - c[0], p[1] - c[1], p[2] - c[2]) / r;
          if (g >= 1) continue;
          const w = (1 - g * g) * (1 - g * g);
          if (w > best) [best, by] = [w, m];
        }
        const w = best * free(p);
        for (let k = 0; k < 3; k++) pos[v * 3 + k] += by[k] * w;
      }
      continue;
    }
    const candidates = around(blow.at, r);
    if (!candidates.length) continue;
    // Start from the corner nearest the middle of the head.
    let start = candidates[0], sd = Infinity;
    for (const v of candidates) {
      const p = P(v);
      const d = Math.hypot(p[0] - blow.at[0], p[1] - blow.at[1], p[2] - blow.at[2]);
      if (d < sd) [start, sd] = [v, d];
    }
    const dist = alongSurface(start, r);
    const verts = [...dist.keys()];
    const weight = (v: number) => {
      const g = dist.get(v)! / r; // v is one of dist's own keys
      return (1 - g * g) * (1 - g * g) * free(P(v));
    };
    if (blow.kind === 'planish') {
      for (let it = 0; it < 3; it++) {
        const next = verts.map((v) => {
          const s: Vec3 = [0, 0, 0];
          for (const w of nb[v]) for (let c = 0; c < 3; c++) s[c] += pos[w * 3 + c];
          const m = nb[v].size || 1;
          const k = 0.5 * weight(v) * Math.min(1, blow.depth > 0 ? blow.depth : 1);
          return [0, 1, 2].map((c) => pos[v * 3 + c] + k * (s[c] / m - pos[v * 3 + c]));
        });
        verts.forEach((v, i) => next[i].forEach((x, c) => (pos[v * 3 + c] = x)));
      }
      continue;
    }
    const n = facing(verts.filter((v) => dist.get(v)! < r * 0.5));
    if (blow.kind === 'flatten') {
      // Only the face of the panel under the head: round the edge of a thin
      // sheet its underside faces the other way and is left alone.
      const facingUp = (v: number) => {
        const a = normals[v * 3], b = normals[v * 3 + 1], c = normals[v * 3 + 2];
        return (a * n[0] + b * n[1] + c * n[2]) / (Math.hypot(a, b, c) || 1) > 0.3;
      };
      verts.splice(0, verts.length, ...verts.filter(facingUp));
      if (verts.length < 6) continue;
      // The surface to file to: through the weighted middle of the panel under
      // the head, square to its facing; flat, or (keeping the crown) the gentle
      // bowl that fits the panel best there. Bumps go down to it, dents come up.
      const m: Vec3 = [0, 0, 0];
      let ws = 0;
      for (const v of verts) {
        const w = weight(v);
        for (let c = 0; c < 3; c++) m[c] += pos[v * 3 + c] * w;
        ws += w;
      }
      if (!(ws > 0)) continue;
      for (let c = 0; c < 3; c++) m[c] /= ws;
      // Two directions along the panel.
      const t1 = Math.abs(n[0]) < 0.9 ? cross3(n, [1, 0, 0]) : cross3(n, [0, 1, 0]);
      const l1 = Math.hypot(...t1);
      for (let c = 0; c < 3; c++) t1[c] /= l1;
      const t2 = cross3(n, t1);
      const local = (v: number) => {
        const d = [pos[v * 3] - m[0], pos[v * 3 + 1] - m[1], pos[v * 3 + 2] - m[2]];
        return [d[0] * t1[0] + d[1] * t1[1] + d[2] * t1[2], d[0] * t2[0] + d[1] * t2[1] + d[2] * t2[2], d[0] * n[0] + d[1] * n[1] + d[2] * n[2]];
      };
      let fit = (_a: number, _b: number) => 0;
      if (blow.curve !== false) {
        // Height over the panel as a + b·u + c·w + d·u² + e·u·w + f·w², fitted
        // by weighted least squares (u, w in head radii, so it stays well set).
        const A = Array.from({ length: 6 }, () => new Float64Array(6)), y = new Float64Array(6);
        for (const v of verts) {
          const [u, w, h] = local(v);
          const q = [1, u / r, w / r, (u / r) ** 2, (u / r) * (w / r), (w / r) ** 2], wt = weight(v);
          for (let i = 0; i < 6; i++) {
            y[i] += wt * q[i] * h;
            for (let j = 0; j < 6; j++) A[i][j] += wt * q[i] * q[j];
          }
        }
        const co = solve6(A, y);
        if (co) fit = (u, w) => co[0] + co[1] * (u / r) + co[2] * (w / r) + co[3] * (u / r) ** 2 + co[4] * (u / r) * (w / r) + co[5] * (w / r) ** 2;
      }
      const k = Math.min(1, blow.depth > 0 ? blow.depth : 1);
      const moves = verts.map((v) => {
        const [u, w, h] = local(v);
        return weight(v) * k * (h - fit(u, w));
      });
      verts.forEach((v, i) => {
        for (let c = 0; c < 3; c++) pos[v * 3 + c] -= n[c] * moves[i];
      });
      continue;
    }
    if (blow.kind === 'ridge' || blow.kind === 'groove') {
      // A crease: the panel is drawn in along it towards the middle of the
      // head (so strokes along a line pinch it into that line) and raised or
      // sunk with a tight fall-off, so the line comes out crisp, not round.
      const sign = blow.kind === 'ridge' ? 1 : -1;
      const c: Vec3 = [...blow.at] as Vec3;
      // The line it is struck along: from the crease blow before it to the
      // one after (a drag), so the pinch works only across the line.
      // (A few blows either way: with Mirror on, the other side's blows sit between them.)
      const along = (dir: number) => {
        for (let j = bi + dir, k = 0; k < 4 && j >= 0 && j < blows.length; j += dir, k++) {
          const o = blows[j];
          if (o.kind === blow.kind && Math.hypot(o.at[0] - c[0], o.at[1] - c[1], o.at[2] - c[2]) < r * 1.5) return o.at;
        }
        return null;
      };
      const a0 = along(-1) ?? c, a1 = along(1) ?? c;
      let t = [a1[0] - a0[0], a1[1] - a0[1], a1[2] - a0[2]];
      const tn = t[0] * n[0] + t[1] * n[1] + t[2] * n[2];
      t = t.map((x, k) => x - tn * n[k]);
      const tl = Math.hypot(...t);
      if (tl > 1e-9) t = t.map((x) => x / tl);
      else t = [0, 0, 0];
      for (const v of verts) {
        const w = weight(v);
        const d = [c[0] - pos[v * 3], c[1] - pos[v * 3 + 1], c[2] - pos[v * 3 + 2]];
        const dn = d[0] * n[0] + d[1] * n[1] + d[2] * n[2];
        const dt = d[0] * t[0] + d[1] * t[1] + d[2] * t[2];
        const pinch = 0.35 * w;
        const lift = w * w * w * blow.depth * sign;
        for (let k = 0; k < 3; k++) pos[v * 3 + k] += pinch * (d[k] - dn * n[k] - dt * t[k]) + lift * n[k];
      }
      continue;
    }
    const sign = blow.kind === 'out' ? 1 : -1;
    for (const v of verts) {
      const w = weight(v) * blow.depth * sign;
      for (let c = 0; c < 3; c++) pos[v * 3 + c] += n[c] * w;
    }
  }

  return { positions: Float32Array.from(pos), indices: Uint32Array.from(tri), info: { blows: blows.length, added, flipped } };
}

const cross3 = (a: readonly number[], b: readonly number[]): number[] => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

// A 6 × 6 linear system, by elimination with pivoting; null when it is singular (too few corners under the head).
function solve6(A: Float64Array[], y: Float64Array): number[] | null {
  const M = A.map((row, i) => [...row, y[i]]);
  for (let c = 0; c < 6; c++) {
    let p = c;
    for (let r = c + 1; r < 6; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    if (Math.abs(M[p][c]) < 1e-12) return null;
    [M[c], M[p]] = [M[p], M[c]];
    for (let r = 0; r < 6; r++) {
      if (r === c) continue;
      const f = M[r][c] / M[c][c];
      for (let k = c; k < 7; k++) M[r][k] -= f * M[c][k];
    }
  }
  return M.map((row, i) => row[6] / row[i]);
}

// Split long edges near where blows land, until the surface there is fine
// enough to bend smoothly. Always the longest edge of a triangle (longest-
// edge bisection), so triangles stay well shaped instead of turning into
// slivers.
export function refine(pos: number[], tri: number[], blows: Pick<HammerBlow, 'at' | 'radius'>[], target?: number): { pos: number[]; tri: number[]; added: number } {
  let added = 0;
  const len2 = (a: number, b: number) => (pos[a * 3] - pos[b * 3]) ** 2 + (pos[a * 3 + 1] - pos[b * 3 + 1]) ** 2 + (pos[a * 3 + 2] - pos[b * 3 + 2]) ** 2;
  const reach = Math.max(...blows.map((b) => b.radius)) * 1.3;
  for (let pass = 0; pass < 12; pass++) {
    const F = tri.length / 3;
    const V0 = pos.length / 3;
    const edges = new Map<number, number[]>(); // key → faces
    const key = (a: number, b: number) => (a < b ? a * V0 + b : b * V0 + a);
    for (let f = 0; f < F; f++)
      for (let k = 0; k < 3; k++) {
        const kk = key(tri[f * 3 + k], tri[f * 3 + ((k + 1) % 3)]);
        (edges.get(kk) ?? edges.set(kk, []).get(kk)!).push(f);
      }
    const used = new Uint8Array(F);
    let splits = 0;
    for (let f = 0; f < F; f++) {
      if (used[f]) continue;
      const t3 = [tri[f * 3], tri[f * 3 + 1], tri[f * 3 + 2]];
      // Longest edge of this triangle.
      let best = 0, bl = -1;
      for (let k = 0; k < 3; k++) {
        const l = len2(t3[k], t3[(k + 1) % 3]);
        if (l > bl) [best, bl] = [k, l];
      }
      const a = t3[best], b = t3[(best + 1) % 3];
      const len = Math.sqrt(bl);
      const M = [0, 1, 2].map((c) => (pos[a * 3 + c] + pos[b * 3 + c]) / 2);
      if (!blows.some((bw) => len > (target ?? bw.radius / 3) && near(M, bw.at, Math.min(reach, bw.radius * 1.15 + len / 2)))) continue;
      const faces = edges.get(key(a, b))!; // every edge of every face is in edges
      if (faces.length > 2 || faces.some((g) => used[g])) continue;
      const m = pos.length / 3;
      pos.push(...M);
      for (const g of faces) {
        used[g] = 1;
        const s = [tri[g * 3], tri[g * 3 + 1], tri[g * 3 + 2]];
        let i = 0;
        while (!((s[i] === a && s[(i + 1) % 3] === b) || (s[i] === b && s[(i + 1) % 3] === a))) i++;
        const x = s[i], y = s[(i + 1) % 3], z = s[(i + 2) % 3];
        tri[g * 3] = x;
        tri[g * 3 + 1] = m;
        tri[g * 3 + 2] = z;
        tri.push(m, y, z);
      }
      splits++;
    }
    added += splits;
    if (!splits) break;
  }
  return { pos, tri, added };
}

// Where blows land, flip the shared edge of two nearly flat neighbours when
// that gives better-shaped triangles (sum of the opposite angles over 180°).
// Slivers fold over at the slightest push; this removes them without
// changing the shape, because only nearly flat pairs are touched.
function tidy(pos: number[], tri: number[], blows: HammerBlow[]): number {
  const P = (v: number): Vec3 => [pos[v * 3], pos[v * 3 + 1], pos[v * 3 + 2]];
  const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
  const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const angle = (o: number, a: number, b: number) => {
    const u = sub(P(a), P(o)), w = sub(P(b), P(o));
    const l = Math.hypot(...u) * Math.hypot(...w);
    return l ? Math.acos(Math.max(-1, Math.min(1, dot(u, w) / l))) : Math.PI;
  };
  const reach = Math.max(...blows.map((b) => b.radius)) * 1.3;
  const inZone = (f: number) => {
    const c = [0, 1, 2].map((k) => (pos[tri[f * 3] * 3 + k] + pos[tri[f * 3 + 1] * 3 + k] + pos[tri[f * 3 + 2] * 3 + k]) / 3);
    return blows.some((b) => near(c, b.at, Math.min(reach, b.radius * 1.3)));
  };
  let total = 0;
  for (let pass = 0; pass < 6; pass++) {
    const F = tri.length / 3, V = pos.length / 3;
    const zone = new Uint8Array(F);
    for (let f = 0; f < F; f++) zone[f] = inZone(f) ? 1 : 0;
    const edges = new Map<number, [number, number][]>();
    const key = (a: number, b: number) => (a < b ? a * V + b : b * V + a);
    for (let f = 0; f < F; f++) {
      if (!zone[f]) continue;
      for (let k = 0; k < 3; k++) {
        const kk = key(tri[f * 3 + k], tri[f * 3 + ((k + 1) % 3)]);
        (edges.get(kk) ?? edges.set(kk, []).get(kk)!).push([f, k]);
      }
    }
    // Every edge that already exists anywhere, so a flip never doubles one.
    const exists = new Set<number>();
    for (let f = 0; f < F; f++) for (let k = 0; k < 3; k++) exists.add(key(tri[f * 3 + k], tri[f * 3 + ((k + 1) % 3)]));
    const used = new Uint8Array(F);
    let flips = 0;
    for (const list of edges.values()) {
      if (list.length !== 2) continue;
      const [[f, kf], [g, kg]] = list;
      if (used[f] || used[g]) continue;
      const a = tri[f * 3 + kf], b = tri[f * 3 + ((kf + 1) % 3)], c = tri[f * 3 + ((kf + 2) % 3)];
      if (tri[g * 3 + kg] !== b || tri[g * 3 + ((kg + 1) % 3)] !== a) continue;
      const d = tri[g * 3 + ((kg + 2) % 3)];
      if (c === d || exists.has(key(c, d))) continue;
      const n1 = cross(sub(P(b), P(a)), sub(P(c), P(a))), n2 = cross(sub(P(a), P(b)), sub(P(d), P(b)));
      const l1 = Math.hypot(...n1), l2 = Math.hypot(...n2);
      // Nearly flat together, or one of them is a sliver: a sliver has next
      // to no area, so flipping it does not change the shape, crease or not.
      const ab = Math.hypot(...sub(P(b), P(a)));
      const sliver = Math.min(l1, l2) / Math.max(ab, 1e-12) < ab * 0.04;
      const flat = !l1 || !l2 || sliver || dot(n1, n2) > 0.995 * l1 * l2;
      if (!flat) continue;
      if (angle(c, a, b) + angle(d, b, a) <= Math.PI + 1e-6) continue;
      // The new pair must face the same way as the old one.
      // Normals of the new triangles (c, a, d) and (d, b, c).
      const m1 = cross(sub(P(a), P(c)), sub(P(d), P(c))), m2 = cross(sub(P(b), P(d)), sub(P(c), P(d)));
      const ref = l1 >= l2 ? n1 : n2;
      if (dot(m1, ref) <= 0 || dot(m2, ref) <= 0) continue;
      tri[f * 3] = c; tri[f * 3 + 1] = a; tri[f * 3 + 2] = d;
      tri[g * 3] = d; tri[g * 3 + 1] = b; tri[g * 3 + 2] = c;
      used[f] = used[g] = 1;
      exists.delete(key(a, b));
      exists.add(key(c, d));
      flips++;
    }
    total += flips;
    if (!flips) break;
  }
  return total;
}
