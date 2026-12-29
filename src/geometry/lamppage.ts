// What the Lamps panel draws and saves, as shapes and views: an LED, a bought lens, the
// chassis as one block for the engine, the lamp glass laid out for printing, and where the
// car is looked at from. Pure functions; the panel itself is src/lampspanel.ts.
import { chassisZones } from './clearance.ts';
import type { ClearanceChassis } from './clearance.ts';
import { joinMeshes } from './topology.ts';
import { planeOf } from './windowlist.ts';
import type { GlassLampPart, LedSize } from './trace.ts';
import type { LampEnd, LampMake } from './lamplist.ts';
import type { Mesh, Vec3 } from './types.ts';

const plus = (a: Vec3, b: Vec3, t = 1): Vec3 => [a[0] + b[0] * t, a[1] + b[1] * t, a[2] + b[2] * t];
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const unit = (a: Vec3): Vec3 => {
  const l = Math.hypot(...a) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
};

// ------------------------------------------------------------ round things

/** A closed solid turned round a line: `rings` as [how far along it, how wide from it], the first and last at 0 wide. */
function turned(at: Vec3, along: Vec3, rings: readonly (readonly [number, number])[], n = 40): Mesh {
  const f = planeOf(along), P: number[] = [], T: number[] = [], start: number[] = [];
  for (const [d, r] of rings) {
    start.push(P.length / 3);
    for (let i = 0; i < (r > 1e-6 ? n : 1); i++) {
      const a = (2 * Math.PI * i) / n;
      P.push(...plus(plus(plus(at, f.n, d), f.u, r * Math.cos(a)), f.v, r * Math.sin(a)));
    }
  }
  for (let k = 0; k + 1 < rings.length; k++) {
    const a = start[k]!, b = start[k + 1]!, one = rings[k]![1] <= 1e-6, two = rings[k + 1]![1] <= 1e-6;
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      if (!two) T.push(a + (one ? 0 : i), b + j, b + i);
      if (!one) T.push(a + i, a + j, b + (two ? 0 : j));
    }
  }
  return { positions: new Float32Array(P), indices: new Uint32Array(T) };
}
const legsOf = (l: LedSize) => ({ apart: Math.min(1.27, l.d * 0.28), r: Math.min(0.3, l.d * 0.09) });
/** An LED: its round tip, its collar and its two legs. dir: the way into the car. legs: how long they show. */
export function ledMesh(tip: Vec3, dir: Vec3, led: LedSize, legs = 0.55 * led.length): Mesh {
  const r = led.d / 2, dome = Math.min(r, led.length * 0.6), rings: [number, number][] = [];
  for (let i = 0; i <= 10; i++) {
    const a = (i / 10) * (Math.PI / 2);
    rings.push([dome * (1 - Math.cos(a)), r * Math.sin(a)]);
  }
  const from = led.length - led.collarLong;
  if (led.collarLong > 0 && led.collar > led.d) rings.push([from, r], [from, led.collar / 2]);
  const wide = led.collarLong > 0 ? Math.max(led.collar, led.d) / 2 : r;
  rings.push([led.length, wide], [led.length, 0]);
  const parts = [turned(tip, dir, rings)], { apart, r: thin } = legsOf(led), back = plus(tip, unit(dir), led.length), f = planeOf(dir), side = Math.abs(f.v[2]) > Math.abs(f.u[2]) ? f.v : f.u;
  if (legs > 0) for (const s of [-1, 1]) parts.push(turned(plus(back, side, s * apart), dir, [[-0.05, 0], [-0.05, thin], [legs * (s > 0 ? 1 : 0.86), thin], [legs * (s > 0 ? 1 : 0.86), 0]], 12));
  return joinMeshes(parts);
}
/** A bought lens: flat at the back, round at the front. at: the middle of its back; out: the way it looks. */
export function lensMesh(at: Vec3, out: Vec3, wide: number, edge = Math.min(0.6, wide * 0.15)): Mesh {
  const r = wide / 2, high = wide * 0.24, rings: [number, number][] = [[0, 0], [0, r], [edge, r]];
  for (let i = 1; i <= 10; i++) rings.push([edge + high * Math.sin((i / 10) * (Math.PI / 2)), i === 10 ? 0 : r * Math.cos((i / 10) * (Math.PI / 2))]);
  return turned(at, out, rings);
}
/** The room its wires need behind an LED, as an outline that faces the eye best when the car is cut along its length. */
export function wiresBox(tip: Vec3, dir: Vec3, led: LedSize, wires: number): Vec3[] {
  const d = unit(dir), up = unit(plus([0, 0, 1], d, -d[2])), a = plus(tip, d, led.length), b = plus(a, d, wires), h = Math.max(led.d, led.collar * 0.7) * 0.46;
  return [plus(a, up, h), plus(b, up, h), plus(b, up, -h), plus(a, up, -h)];
}

// ------------------------------------------------------------ the chassis

/** The chassis on the car as one mesh, for what lies behind a lamp: its own file, or else its plate, and its tyres. */
export function chassisAround(c: ClearanceChassis, ground: number, file: Mesh | null): Mesh {
  const z = chassisZones(c, ground, !file), parts: Mesh[] = z.tyres.map((t) => turned([t.x, t.y - t.half, t.z], [0, 1, 0], [[0, 0], [0, t.r], [2 * t.half, t.r], [2 * t.half, 0]], 32));
  if (file) parts.push(file);
  else if (z.deck) {
    const { x0, x1, half, top } = z.deck, low = top - Math.max(c.deck * 0.15, 0.5), P: number[] = [];
    for (let i = 0; i < 8; i++) P.push(i & 1 ? x1 : x0, i & 2 ? half : -half, i & 4 ? top : low);
    parts.push({ positions: new Float32Array(P), indices: new Uint32Array([0, 2, 1, 1, 2, 3, 4, 5, 6, 5, 7, 6, 0, 1, 4, 1, 5, 4, 2, 6, 3, 3, 6, 7, 0, 4, 2, 2, 4, 6, 1, 3, 5, 3, 7, 5]) });
  }
  return joinMeshes(parts);
}

// ------------------------------------------------------------ to print

/** All lamp glass in one file: each piece flat on the bed with its outside up, in rows. Null: there is none. */
export function layOutGlass(parts: readonly Pick<GlassLampPart, 'frame'>[], meshes: readonly Mesh[], gap = 4, wide = 90): Mesh | null {
  const flat = parts.flatMap((p, i) => {
    const m = meshes[i], { o, u, v, w } = p.frame;
    if (!m?.indices.length) return [];
    // (w goes into the car. Turned over about u: v and w both change sign, so it is not mirrored.)
    const P = new Float32Array(m.positions.length), lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    for (let k = 0; k < P.length; k += 3) {
      const d: Vec3 = [m.positions[k]! - o[0], m.positions[k + 1]! - o[1], m.positions[k + 2]! - o[2]], q = [dot(d, u), -dot(d, v), -dot(d, w)];
      for (let j = 0; j < 3; j++) (P[k + j] = q[j]!), (lo[j] = Math.min(lo[j]!, q[j]!)), (hi[j] = Math.max(hi[j]!, q[j]!));
    }
    return [{ P, indices: m.indices, lo, size: [hi[0]! - lo[0]!, hi[1]! - lo[1]!] as const }];
  });
  if (!flat.length) return null;
  let x = 0, y = 0, high = 0;
  for (const f of flat) {
    if (x > 0 && x + f.size[0] > wide) (x = 0), (y += high + gap), (high = 0);
    for (let k = 0; k < f.P.length; k += 3) (f.P[k] = f.P[k]! - f.lo[0]! + x), (f.P[k + 1] = f.P[k + 1]! - f.lo[1]! + y), (f.P[k + 2] = f.P[k + 2]! - f.lo[2]!);
    x += f.size[0] + gap;
    high = Math.max(high, f.size[1]);
  }
  return joinMeshes(flat.map((f) => ({ positions: f.P, indices: f.indices })));
}

// ------------------------------------------------------------ where the car is looked at from

/** The middle, the way it is looked at from, and half of what shows from top to bottom (mm). */
export interface LampLook {
  to: Vec3;
  eye: Vec3;
  half: number;
}
export interface CarBox {
  min: Vec3;
  size: Vec3;
}
const sign = (end: LampEnd) => (end === 'front' ? -1 : 1);
const nose = (b: CarBox, end: LampEnd, in_: number) => (end === 'front' ? b.min[0] + b.size[0] * in_ : b.min[0] + b.size[0] * (1 - in_));
/** The same view, with everything moved to the right by a part of its half height. */
const aside = ({ to, eye, half }: LampLook, by: number): LampLook => {
  const l = Math.hypot(eye[0], eye[1]) || 1;
  return { to: [to[0] + (eye[1] / l) * half * by, to[1] - (eye[0] / l) * half * by, to[2]], eye, half };
};
/** One end of the car, next to the other. */
// (The front one makes room for the tools at the left of the view.)
export const endLook = (b: CarBox, end: LampEnd): LampLook =>
  end === 'front' ? aside({ to: [nose(b, end, 0.115), 0, b.min[2] + b.size[2] * 0.46], eye: [-1, -0.3, 0.28], half: b.size[0] * 0.28 }, 0.14) : { to: [nose(b, end, 0.04), 0, b.min[2] + b.size[2] * 0.42], eye: [1, -0.26, 0.24], half: b.size[0] * 0.26 };
/** All of the car, from the front and a little from above. */
export const wholeLook = (b: CarBox): LampLook => ({ to: [b.min[0] + b.size[0] * 0.45, 0, b.min[2] + b.size[2] * 0.35], eye: [-1, -1, 0.62], half: b.size[0] * 0.4 });
/** Two lamps, or one, a little from the side. spots: where they are. from: how far aside and from above. */
export function lampsLook(b: CarBox, end: LampEnd, spots: readonly Vec3[], from: readonly [number, number] = [-0.7, 0.34], room = 0): LampLook {
  const lo = [0, 1, 2].map((k) => Math.min(...spots.map((p) => p[k]!))), hi = [0, 1, 2].map((k) => Math.max(...spots.map((p) => p[k]!)));
  const mid = lo.map((v, k) => (v + hi[k]!) / 2) as Vec3, wide = hi[1]! - lo[1]!;
  return { to: [mid[0], mid[1], mid[2]], eye: [sign(end), from[0], from[1]], half: Math.max(b.size[0] * 0.115, 0.42 * wide + room) };
}
/** Square at a cut through one lamp, along the car. deep: how far behind its outside everything goes; high: how high the lamp is. */
export function cutLook(at: Vec3, dir: Vec3, end: LampEnd, deep: number, high: number): LampLook {
  const side = at[1] > 0 ? -1 : 1;
  return { to: plus(at, dir, deep * 0.45), eye: [0.28 * sign(end), side, 0.2], half: Math.max(4.2, deep * 0.62, high * 1.05) };
}

/** The view a lamp's page opens with. */
export type LampView = 'car' | 'out' | 'cut';
export function viewsFor(make: LampMake | null, hole: boolean, ready: boolean): LampView[] {
  if (!ready || !make || make === 'paint') return ['car'];
  return make === 'led' ? ['car', 'cut'] : hole && make !== 'glass' ? ['car'] : ['car', 'out', 'cut'];
}
export const firstView = (make: LampMake | null, hole: boolean, ready: boolean): LampView => {
  const all = viewsFor(make, hole, ready), want: LampView = make === 'lens' || (make === 'glass' && !hole) ? 'out' : 'cut';
  return all.includes(want) ? want : 'car';
};
