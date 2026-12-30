'use strict';
// For tests: a body turned by angles or by axes, and the engine standing it right and turning it, as the app has it done.
import type { Mesh } from '../src/geometry/types.ts';
import type { Orientation, OrientParams, ScaleParams } from '../src/geometry/engine.ts';
const { engineClient }: import('./engine-test.cts').EngineTestModule = require('./engine-test.cts');
type M3 = number[][];

/** turn, then tilt, then lean, in degrees. */
function angles(turn = 0, tilt = 0, lean = 0): M3 {
  const [a, b, c] = [turn, tilt, lean].map((d) => (d * Math.PI) / 180) as [number, number, number], [ca, sa, cb, sb, cc, sc] = [Math.cos(a), Math.sin(a), Math.cos(b), Math.sin(b), Math.cos(c), Math.sin(c)];
  return [[ca * cb, ca * sb * sc - sa * cc, ca * sb * cc + sa * sc], [sa * cb, sa * sb * sc + ca * cc, sa * sb * cc - ca * sc], [-sb, cb * sc, cb * cc]];
}
/** The rotation that brings these two axes of a file to the front (low X) and the top. */
function axes(front: string, up: string): M3 {
  const unit = (s: string, sign: number) => [0, 1, 2].map((k) => ('xyz'[k] === s[1] ? (s[0] === '-' ? -sign : sign) : 0)), x = unit(front, -1), z = unit(up, 1);
  return [x, [z[1]! * x[2]! - z[2]! * x[1]!, z[2]! * x[0]! - z[0]! * x[2]!, z[0]! * x[1]! - z[1]! * x[0]!], z];
}
const times = (A: M3, B: M3): M3 => A.map((r) => [0, 1, 2].map((j) => r[0]! * B[0]![j]! + r[1]! * B[1]![j]! + r[2]! * B[2]![j]!));
function rotated(mesh: Mesh, R: M3): Mesh {
  const p = mesh.positions, out = new Float32Array(p.length);
  for (let i = 0; i < p.length; i += 3) for (let r = 0; r < 3; r++) out[i + r] = R[r]![0]! * p[i]! + R[r]![1]! * p[i + 1]! + R[r]![2]! * p[i + 2]!;
  return { positions: out, indices: mesh.indices };
}
/** What the Orient step gives, worked out here: turned and rounded, then moved and rounded. The engine has to give the same numbers (orient.test), so a test may use it without one. */
function applyOrient(mesh: Mesh, o: OrientParams): Mesh {
  const R = times(angles(o.turn, o.tilt, o.lean), axes(o.front, o.up)), r = rotated(mesh, o.mirror ? [R[0]!, R[1]!.map((v) => -v), R[2]!] : R), p = r.positions, lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  p.forEach((v, i) => ((lo[i % 3] = Math.min(lo[i % 3]!, v)), (hi[i % 3] = Math.max(hi[i % 3]!, v))));
  const by = [-(lo[0]! + hi[0]!) / 2, -(lo[1]! + hi[1]!) / 2, -lo[2]!], I = mesh.indices;
  return { positions: p.map((v, i) => v + by[i % 3]!), indices: o.mirror ? I.map((_, i) => I[i % 3 === 1 ? i + 1 : i % 3 === 2 ? i - 1 : i]!) : I };
}
/** The same of the Scale step. */
const applyScale = (mesh: Mesh, { factor, along }: ScaleParams): Mesh => ({ positions: mesh.positions.map((v, i) => (!along || 'xyz'[i % 3] === along ? v * factor : v)), indices: mesh.indices });
/** How the engine finds the car standing in its file. level 'rough': without the last hundredths. */
const guess = async (mesh: Mesh, level = 'resting', known: { front?: string; up?: string } = {}) => (await engineClient().query('orientguess', mesh, { level, ...known })).value as Orientation;
const orient = async (mesh: Mesh, params: OrientParams): Promise<Mesh & { shift: number[] }> => {
  const r = await engineClient().step('orient', params, [], mesh);
  return { positions: r.positions, indices: r.indices, shift: (r.info as { shift: number[] }).shift };
};
/** The way all together: 0 when the body stands exactly as before it was turned by R (degrees). */
function offBy(R: M3, g: Orientation) {
  const M = times(times(angles(g.turn, g.tilt, g.lean), axes(g.front, g.up)), R);
  return (Math.acos(Math.max(-1, Math.min(1, (M[0]![0]! + M[1]![1]! + M[2]![2]! - 1) / 2))) * 180) / Math.PI;
}
export type StandModule = { applyOrient: typeof applyOrient; applyScale: typeof applyScale; angles: typeof angles; axes: typeof axes; times: typeof times; rotated: typeof rotated; guess: typeof guess; orient: typeof orient; offBy: typeof offBy };
module.exports = { applyOrient, applyScale, angles, axes, times, rotated, guess, orient, offBy };
