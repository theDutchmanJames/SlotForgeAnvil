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
import type { Vec3 } from './types.ts';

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

