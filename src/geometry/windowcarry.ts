// The body changed under the windows (the top was chopped, say). A window that was open or
// painted keeps being so: its known outline goes along with the change and is laid on the
// new body. Where Anvil still finds the same window, the found one is used. When the fit is
// doubtful the window stays all the same, and is marked to be looked at (SavedWindow.check).
// Everything here is a pure function; the page measures and lays the outlines.
import { chopMover } from './chop.ts';
import type { ChopParams } from './chop.ts';
import { tapeField } from './tape.ts';
import type { TapeSpot } from './tape.ts';
import { ROLE_NAMES, cleanChoices, coverOf, fineOutline, homeSide, isWindow, middleOf, outlineOn, patchWindow, sameOutline, sizeOf } from './windowlist.ts';
import type { Outline, SavedWindow, Sides, StepWindow, WindowChoices, WindowList } from './windowlist.ts';
import type { GlassKind } from './windows.ts';
import type { Vec3 } from './types.ts';

type StepLike = { type: string; enabled?: boolean; params: unknown };
export type Move = (p: Vec3) => Vec3;
interface Mover {
  forth: Move;
  back: Move;
}

// (The last three move the whole car in ways not followed here: a window not found again is then always in doubt.)
const MOVING = new Set(['chop', 'scale', 'tape', 'bodyshape', 'orient', 'stretch']);
/** The steps of a body that move the outlines on it. */
export const movingSteps = (steps: readonly StepLike[]): StepLike[] => steps.filter((s) => s.enabled !== false && MOVING.has(s.type)).map((s) => ({ type: s.type, params: structuredClone(s.params) }));

function chopBoth(p: ChopParams, noseX: number, tailX: number, tape: readonly TapeSpot[]): Mover {
  const move = chopMover(p, noseX, tailX), taped = tapeField(tape), held = (q: Vec3) => !!taped && taped(q) <= 0;
  const arm = Math.max(1, p.pivot - noseX), angle = Math.asin(Math.max(-1, Math.min(1, p.rake / arm))), c = Math.cos(angle), s = Math.sin(angle), band = p.top - p.belt, lean = p.lean ?? 0;
  return {
    forth(q) {
      if (held(q)) return q;
      // (Any list of numbers will do; a Float32Array would round them.)
      const out = [...q] as Vec3;
      move(out as unknown as Float32Array, 0);
      return out;
    },
    back(q) {
      if (held(q)) return q;
      const x1 = angle ? p.pivot + (q[0] - p.pivot) * c + q[2] * s : q[0], z1 = angle ? -(q[0] - p.pivot) * s + q[2] * c : q[2];
      let x = x1, z = z1;
      // (How far it came down goes by where it was along the car, and that by how far it came down.)
      for (let i = 0; i < 40; i++) {
        const t = Math.max(0, Math.min(1, (x - noseX) / Math.max(1e-6, tailX - noseX))), drop = p.front + (p.rear - p.front) * t;
        z = z1 <= p.belt ? z1 : z1 >= p.top - drop ? z1 + drop : p.belt + ((z1 - p.belt) * band) / Math.max(1e-6, band - drop);
        x = x1 + (z - z1) * lean;
      }
      return [x, q[1], z];
    },
  };
}
function moversOf(steps: readonly StepLike[], noseX: number, tailX: number, scales: boolean): Mover[] {
  const tape: TapeSpot[] = [], out: Mover[] = [];
  for (const s of steps) {
    if (s.type === 'tape') tape.push(...((s.params as { spots?: TapeSpot[] }).spots ?? []));
    else if (s.type === 'chop') out.push(chopBoth(s.params as ChopParams, noseX, tailX, [...tape]));
    else if (s.type === 'scale' && scales) {
      const { factor, along } = s.params as { factor?: number; along?: unknown }, f = !along && Number(factor) > 0 ? Number(factor) : 1;
      out.push({ forth: (p) => p.map((v) => v * f) as Vec3, back: (p) => p.map((v) => v / f) as Vec3 });
    }
  }
  return out;
}
/**
 * How a spot on the old body may have moved to the new one: the likeliest first. A Scale put in before
 * the windows has grown their outlines already, so both ways are given; the page takes the one that
 * lies best on the body. was: null when the old body is not known any more.
 */
export function bodyMoves(was: readonly StepLike[] | null, now: readonly StepLike[], noseX: number, tailX: number): Move[] {
  let from = 0;
  while (was && from < Math.min(was.length, now.length) && JSON.stringify(was[from]) === JSON.stringify(now[from])) from++;
  const one = (scales: boolean): Move => {
    const old = moversOf(was ?? [], noseX, tailX, scales), next = moversOf(now, noseX, tailX, scales);
    const same = moversOf((was ?? []).slice(0, from), noseX, tailX, scales).length;
    return (p) => next.slice(same).reduce((q, m) => m.forth(q), old.slice(same).reduceRight((q, m) => m.back(q), p));
  };
  return [one(false), ...([...(was ?? []), ...now].some((s) => s.type === 'scale') ? [one(true)] : []), (p) => p];
}

/** Did the car change in a way whose rule is known here? If not, an outline can lie well on the body and still be in the wrong place. */
export function knownChange(was: readonly StepLike[] | null, now: readonly StepLike[]): boolean {
  const other = (l: readonly StepLike[]) => JSON.stringify(l.filter((s) => ['bodyshape', 'orient', 'stretch'].includes(s.type) || (s.type === 'scale' && !!(s.params as { along?: unknown }).along)));
  return !!was && other(was) === other(now);
}

/** The outline of a window in the Windows step. */
export const stepOutline = (w: StepWindow): Outline => fineOutline({ points: w.points, rounds: w.rounds ?? [], normal: w.normal });
/** An outline moved; it faces the way its points now say. */
export function moveOutlineBy(o: Outline, move: Move): Outline {
  const points = o.points.map(move);
  if (points.every((p, i) => p.every((v, k) => Math.abs(v - o.points[i]![k]!) < 1e-6))) return o;
  const facing = (l: readonly Vec3[]) => {
    const n: Vec3 = [0, 0, 0];
    l.forEach((a, i) => {
      const b = l[(i + 1) % l.length]!;
      n[0] += a[1] * b[2] - a[2] * b[1], n[1] += a[2] * b[0] - a[0] * b[2], n[2] += a[0] * b[1] - a[1] * b[0];
    });
    const d = Math.hypot(...n) || 1;
    return n.map((v) => v / d) as Vec3;
  };
  // (Turned as far as its points turned; its facing may lean a little from the points' own.)
  const a = facing(o.points), b = facing(points), way = Math.sign(a[0] * o.normal[0] + a[1] * o.normal[1] + a[2] * o.normal[2]) || 1;
  const normal = o.normal.map((v, k) => v + way * (b[k]! - a[k]!)) as Vec3;
  const round = (l: readonly Vec3[]) => l.reduce((s, p, i) => s + Math.hypot(...p.map((v, k) => v - l[(i + 1) % l.length]![k]!)), 0), size = round(points) / (round(o.points) || 1);
  return fineOutline({ points, rounds: o.rounds.map((r) => r * size), normal });
}

/** A window of the step on the new body: its outline laid there, and whether it fits. */
export interface Carried {
  window: StepWindow;
  /** As it was, and as it lies on the new body. */
  old: Outline;
  outline: Outline;
  fits: boolean;
}
/** The windows to carry: a pair cut in two parts is one, and what is left as it is needs nothing. */
export const toCarry = (was: readonly StepWindow[]) => was.filter((w) => w.state !== 'solid' && !(w.id.includes('/') && was.some((x) => x.id === w.id.split('/')[0])));

/**
 * The user's choices with every window that was made on the old body kept on the new one.
 * list: the windows as Anvil finds them on the new body with the choices as they were.
 * mark: the new body's mark. ask: the names of the windows whose fit is in doubt.
 */
export function carryWindows(list: WindowList, was: readonly StepWindow[], carried: readonly Carried[], mark: string): { choices: WindowChoices; ask: string[] } {
  let c = structuredClone(list.choices);
  const ask: string[] = [], used = new Set<string>();
  for (const { window: s, old, outline, fits } of carried) {
    const key = s.id.split('/')[0]!, sides: Sides = s.mirror || was.some((x) => x.id === `${key}/right` || x.id === `${key}/left`) ? 'both' : Math.abs(middleOf(old.points)[1]) < 0.5 ? 'centre' : homeSide(old);
    const more: Partial<SavedWindow> = { on: mark, carried: true, check: fits ? undefined : true };
    const at = { at: middleOf(outline.points), size: sizeOf(outline) };
    const mine = list.windows.find((w) => w.saved?.outline && !w.saved.carried && (w.key === key || sameOutline(outlineOn(w.saved.outline, homeSide(old)), old, 0.01)));
    // The user's own window or outline.
    if (mine) {
      const o = mine.sides === 'centre' ? outline : outlineOn(outline, homeSide(mine.outline!)), still = sameOutline(o, mine.outline, 0.02);
      // (Moved and laid down it is still the user's, not one Anvil may let go of.)
      c = patchWindow(c, mine, { ...more, carried: undefined, ...(still ? {} : { outline: o }), ...(mine.own ? at : {}) });
      used.add(mine.key);
      if (!fits) ask.push(mine.name);
      continue;
    }
    // The same window as Anvil finds it now: most of the old glass is in it.
    const near = list.windows
      .filter((w) => !w.own && isWindow(w) && w.role === (s.role ?? w.role))
      .map((w) => ({ w, on: w.found ? coverOf(outline, w.found) : { ofFirst: 0, both: 0 } }))
      .sort((a, b) => b.on.ofFirst - a.on.ofFirst)[0];
    const w = near && near.on.ofFirst >= 0.3 ? near.w : list.windows.find((x) => !x.own && isWindow(x) && !x.found && x.role === s.role && Math.hypot(...middleOf(outline.points).map((v, k) => v - x.centre[k]!)) < 0.5 * Math.max(x.size, at.size));
    // (One that stayed by itself before, and is found again: what was said about it goes along.)
    const alone = c.windows.find((x) => x.id === key && x.carried && key.startsWith('kept-'));
    const said: Partial<SavedWindow> = {}, from = w?.saved?.id.startsWith('kept-') ? w.saved : w && !w.saved ? alone : undefined;
    if (from) {
      Object.assign(said, { name: from.name === w!.seen?.name ? undefined : from.name, sides: from.sides === w!.seen?.sides ? undefined : from.sides });
      for (const k of ['make', 'glass', 'band', 'apart'] as const) if (from[k] !== undefined) Object.assign(said, { [k]: from[k] });
    }
    // Of a pair only one side was found: the other stays too.
    if (w && sides === 'both' && w.seen?.sides !== 'both' && !w.saved?.sides && !list.windows.some((x) => x !== w && !x.own && x.found && coverOf(outlineOn(outline, w.sides === 'left' ? 'right' : 'left'), x.found).ofFirst >= 0.6)) said.sides = 'both';
    if (w && alone && (!used.has(w.key) || (near!.on.ofFirst >= 0.6 && !w.why))) c.windows = c.windows.filter((x) => x !== alone);
    if (w && w.found && near!.on.ofFirst >= 0.6 && !w.why) {
      // Found again and sure of it: nothing of Anvil's own has to stay.
      if (w.saved?.carried) c = patchWindow(c, w, { ...said, outline: undefined, on: undefined, tick: undefined });
      else if (Object.keys(said).length) c = patchWindow(c, w, said);
      used.add(w.key);
      continue;
    }
    if (w && !used.has(w.key)) {
      used.add(w.key);
      const sure = !!w.found && !w.why, asFound = sure || (!!w.found && near!.on.both >= 0.85);
      // (Sure of another shape there: that one is used, and the user looks at it.)
      const doubt = asFound ? sure : !fits;
      const side = w.found ? homeSide(w.found) : homeSide(outline);
      c = patchWindow(c, w, { ...said, ...more, on: asFound ? undefined : mark, tick: true, check: doubt || undefined, outline: asFound ? undefined : w.sides === 'centre' ? outline : outlineOn(outline, side) });
      if (doubt) ask.push(w.name);
      continue;
    }
    // Not found any more: it stays as it was, as a window of its own.
    // (Its answers are those of before; its id may be another window's on this body.)
    const old1 = c.windows.find((x) => !x.own && x.role === s.role && (x.id === key || x.id === `kept-${key}`) && !list.windows.some((l) => l.saved && l.saved.id === x.id && !l.own));
    const one: SavedWindow = { ...(old1 ?? { name: s.name }), id: key.startsWith('kept-') ? key : `kept-${key}`, ...at, role: s.role ?? 'other', tick: true, outline, sides, ...more };
    if (s.state === 'recess' || s.state === 'fill') one.make = 'painted';
    if (!old1 && s.glass && s.glass !== c.sits) one.glass = { glass: s.glass as GlassKind, ...(s.thick ? { thick: s.thick } : {}), ...(s.depth ? { depth: s.depth } : {}) };
    if (!old1 && s.band !== undefined) one.band = s.band;
    c.windows = [...c.windows.filter((x) => x !== old1), one];
    if (!fits) ask.push(s.name);
  }
  return { choices: cleanChoices(c) ?? { ...c, windows: [] }, ask };
}
/** The names of the windows the user should look at: they stayed when the body changed, and may not fit any more. */
export const inDoubt = (c: WindowChoices | null | undefined, made: readonly StepWindow[] = []): string[] => (c?.windows ?? []).filter((w) => w.check && w.tick !== false).map((w) => w.name ?? made.find((m) => m.id === w.id)?.name ?? ROLE_NAMES[w.role]);
