// What the Windows and Lamps panels ask the engine about points on a body ("lay", engine/src/windowlay.cpp)
// and about outlines that go along when the body changes ("carry", engine/src/windowcarry.cpp).
import type { EngineClient } from './client.ts';
import type { Mesh, Vec3 } from '../geometry/types.ts';
import type { GlassOutline, WindowGlass } from '../geometry/trace.ts';

/** An outline as the panels keep it: a corner and the middle of a side in turn. */
export interface LaidOutline {
  points: Vec3[];
  rounds: number[];
  normal: Vec3;
}
/** One place on the body, and the way it faces there. */
export interface LaidSpot {
  at: Vec3;
  normal: Vec3;
}
/** Why an outline may not fit the changed body: it is not there any more (or never was), it got less than half as high for its size, its line runs through itself, or the body it was made on is not known. */
export type CarryDoubt = '' | 'off' | 'squeezed' | 'crossed' | 'unknown';
export interface CarriedOutline extends LaidOutline {
  /** How far its points, and the line through them, lie off the new body (mm). */
  off: number;
  edge: number;
  how: 'moved' | 'stays' | 'laid';
  sure: boolean;
  why: CarryDoubt;
}
export interface CarriedSpot extends LaidSpot {
  off: number;
  /** How much larger the body got there. */
  size: number;
  sure: boolean;
}
/** How the car as a whole was turned: the front is the back now, left is right now; aside: its length lies another way, so what was a pair is none any more. */
export interface Turned {
  about: boolean;
  crossed: boolean;
  aside: boolean;
}
export const NOT_TURNED: Turned = { about: false, crossed: false, aside: false };
export interface Carried {
  outlines: CarriedOutline[];
  spots: CarriedSpot[];
  turned: Turned;
}
export interface LayAsk {
  drape?: { points: readonly Vec3[]; normal: Vec3 };
  under?: { points: readonly Vec3[]; normal: Vec3 };
  off?: readonly (readonly Vec3[])[];
  /** The glass to show in these. */
  glass?: readonly GlassOutline[];
}

const NOTHING = (): Mesh => ({ positions: new Float32Array(0), indices: new Uint32Array(0) });
const names = new WeakMap<Mesh, string>();
let named = 0;
const nameOf = (m: Mesh) => names.get(m) ?? (names.set(m, `body ${++named}`), names.get(m)!);
// The bodies that were sent. The engine keeps the last two: it says so when one is gone, and gets it again.
const sent = new WeakSet<Mesh>();

/** One question about a body: it is sent the first time, and named after that. */
async function ask<T>(engine: EngineClient, query: string, mesh: Mesh, params: object): Promise<T & { gone?: string | true }> {
  const car = nameOf(mesh);
  if (sent.has(mesh)) {
    const r = (await engine.query(query, NOTHING(), { ...params, car })).value as T & { gone?: string | true };
    if (r.gone !== true && r.gone !== car) return r;
  }
  const r = (await engine.query(query, mesh, { ...params, car })).value as T & { gone?: string | true };
  sent.add(mesh);
  return r;
}

/** Points put on the body, the body under them, and how far outlines lie off it: what is asked of the three is answered. */
export const layOn = (engine: EngineClient, mesh: Mesh, what: LayAsk): Promise<{ drape?: Vec3[]; under?: Vec3[]; off?: number[]; glass?: WindowGlass['glass'] }> => ask(engine, 'lay', mesh, what);

const sameNumbers = (a: Uint32Array, b: Uint32Array) => a === b || (a.length === b.length && a.every((v, i) => v === b[i]));
/**
 * The bodies an outline has to go over, one after the other, from the first of them to the last: of the bodies on the
 * way only those where the triangles became others. An outline goes right from one body to another with the same triangles.
 */
export function carryWay(bodies: readonly Mesh[]): Mesh[] {
  const way = bodies.slice(0, 1);
  for (let i = 0; i < bodies.length - 1; ) {
    let to = bodies.length - 1;
    while (to > i + 1 && !sameNumbers(bodies[to]!.indices, bodies[i]!.indices)) to--;
    if (bodies[to] !== bodies[i]) way.push(bodies[to]!);
    i = to;
  }
  return way;
}

/**
 * The outlines and spots on the last of these bodies, from how they lay on the first. The bodies between are those
 * after each step taken back and put in. known false: the body they were made on is not known, only how they lie now.
 */
export async function carryOver(engine: EngineClient, bodies: readonly Mesh[], outlines: readonly LaidOutline[], spots: readonly LaidSpot[], known = true): Promise<Carried> {
  const way = known ? carryWay(bodies) : bodies.slice(-1);
  let now: Carried = { outlines: outlines.map((o) => ({ ...o, off: 0, edge: 0, how: 'stays', sure: true, why: '' })), spots: spots.map((s) => ({ ...s, off: 0, size: 1, sure: true })), turned: NOT_TURNED };
  if (!outlines.length && !spots.length) return now;
  for (let i = way.length > 1 ? 1 : 0; i < way.length; i++) {
    const from = known ? way[Math.max(0, i - 1)]! : null, to = way[i]!, params = { from: from ? nameOf(from) : '', outlines: now.outlines.map(({ points, rounds, normal }) => ({ points, rounds, normal })), spots: now.spots.map(({ at, normal }) => ({ at, normal })) };
    if (from) await layOn(engine, from, {});
    let r = await ask<Omit<Carried, 'turned'> & { turned?: Turned }>(engine, 'carry', to, params);
    if (r.gone && from) {
      await layOn(engine, from, {});
      r = await ask<Omit<Carried, 'turned'> & { turned?: Turned }>(engine, 'carry', to, params);
    }
    if (r.gone) throw Error('The engine did not keep the body the windows and lamps were made on. Build the car again.');
    const t = r.turned ?? NOT_TURNED, before = now.turned;
    // (What was in doubt on the way stays so.)
    now = {
      turned: { about: before.about !== t.about, crossed: before.crossed !== t.crossed, aside: before.aside !== t.aside },
      outlines: r.outlines.map((o, k) => { const b = now.outlines[k]!; return { ...o, how: o.how === 'stays' ? b.how : o.how, sure: b.sure && o.sure, why: b.why || o.why }; }),
      spots: r.spots.map((s, k) => ({ ...s, size: s.size * now.spots[k]!.size, sure: now.spots[k]!.sure && s.sure })),
    };
  }
  return now;
}
