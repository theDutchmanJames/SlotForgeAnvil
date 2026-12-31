// For each triangle the one that lies across the centre line (y = 0) and faces the mirrored way, or -1:
// what a selection takes along with Mirror on. By their middles: the nearest within `reach`. Each is
// looked for when it is asked for, as a selection is a small part of the car.
//
// The middles lie in small cells, a few to a cell, and the cells round a place are looked through from
// the inside out: on a car that is the same on both sides the first few are enough.

const FULL = 4; // about how many triangles a cell holds
const CELLS = 6e6; // the most cells there are

export function mirrorTwins(centres: ArrayLike<number>, normals: ArrayLike<number>, reach: number): (face: number) => number {
  const n = centres.length / 3, UNKNOWN = -2, twin = new Int32Array(n).fill(UNKNOWN);
  if (!n) return () => -1;
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < n * 3; i++) (lo[i % 3] = Math.min(lo[i % 3]!, centres[i]!)), (hi[i % 3] = Math.max(hi[i % 3]!, centres[i]!));
  const size = [0, 1, 2].map((k) => hi[k]! - lo[k]!);
  // (a car with an inside has about twice the surface of the box it fits in)
  const area = 4 * (size[0]! * size[1]! + size[1]! * size[2]! + size[2]! * size[0]!);
  let s = Math.min(reach, Math.max(Math.sqrt((area * FULL) / n), reach / 12, 1e-6));
  while (size.reduce((all, v) => all * (Math.floor(v / s) + 1), 1) > CELLS) s *= 1.25;
  const [X, Y, Z] = size.map((v) => Math.floor(v / s) + 1) as [number, number, number], far = Math.ceil(reach / s);
  const cell = (v: number, k: number) => Math.floor((v - lo[k]!) / s);
  // Where each cell's triangles begin in one long list.
  const from = new Int32Array(X * Y * Z + 1), list = new Int32Array(n), of = new Int32Array(n);
  for (let f = 0; f < n; f++) from[(of[f] = (cell(centres[f * 3]!, 0) * Y + cell(centres[f * 3 + 1]!, 1)) * Z + cell(centres[f * 3 + 2]!, 2)) + 1]!++;
  for (let c = 0; c < X * Y * Z; c++) from[c + 1]! += from[c]!;
  const at = from.slice(0, -1);
  for (let f = 0; f < n; f++) list[at[of[f]!]!++] = f;
  return (f) => {
    if (twin[f] !== UNKNOWN) return twin[f]!;
    const x = centres[f * 3]!, y = -centres[f * 3 + 1]!, z = centres[f * 3 + 2]!, a = normals[f * 3]!, b = -normals[f * 3 + 1]!, c = normals[f * 3 + 2]!;
    const i0 = cell(x, 0), j0 = cell(y, 1), k0 = cell(z, 2);
    let best = -1, near = reach * reach;
    for (let r = 0; r <= far; r++) {
      // (nothing in this ring of cells is nearer than r - 1 of them)
      if (r > 1 && ((r - 1) * s) ** 2 > near) break;
      for (let i = Math.max(0, i0 - r); i <= Math.min(X - 1, i0 + r); i++)
        for (let j = Math.max(0, j0 - r); j <= Math.min(Y - 1, j0 + r); j++) {
          const edge = i === i0 - r || i === i0 + r || j === j0 - r || j === j0 + r;
          for (let k = edge ? Math.max(0, k0 - r) : k0 - r; k <= Math.min(Z - 1, k0 + r); k += edge ? 1 : 2 * r) {
            if (k < 0) continue;
            const q = (i * Y + j) * Z + k;
            for (let l = from[q]!; l < from[q + 1]!; l++) {
              const g = list[l]!, d = (centres[g * 3]! - x) ** 2 + (centres[g * 3 + 1]! - y) ** 2 + (centres[g * 3 + 2]! - z) ** 2;
              if (d < near && normals[g * 3]! * a + normals[g * 3 + 1]! * b + normals[g * 3 + 2]! * c >= 0.5) (near = d), (best = g);
            }
          }
        }
    }
    return (twin[f] = best);
  };
}
