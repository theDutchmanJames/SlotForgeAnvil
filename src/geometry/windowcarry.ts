// The body changed under the windows (the top was chopped, say). A window that was open or
// painted keeps being so, with the outline the user said yes to: the engine takes that outline along
// with the body ("carry", engine/src/windowcarry.cpp). Where Anvil finds the same window again, the
// found one is used. Only when the outline clearly does not fit the new body any more is the window
// marked to be looked at (SavedWindow.check); it stays all the same.
// What the user said about each window (its place, outline, name) goes along first (movedWindows), so the answers are
// with the right windows when the car was turned about or mirrored; then it is laid beside what Anvil finds now.
// Everything here is a pure function; the engine moves the outlines.
import { ROLE_NAMES, cleanChoices, coverOf, fineOutline, homeSide, isWindow, middleOf, mirrorOutline, outlineOn, patchWindow, sameOutline, sizeOf } from './windowlist.ts';
import type { ListWindow, Outline, SavedWindow, Sides, StepWindow, WindowChoices, WindowList } from './windowlist.ts';
import type { GlassKind } from './windows.ts';
import type { Carried as Moved, LaidOutline, LaidSpot, Turned } from '../engine-native/lay.ts';
import type { Vec3 } from './types.ts';
import type { WindowRole } from './trace.ts';

/** So much in common, and what Anvil finds on the new body is the outline that went along (by area). */
const ALIKE = 0.95;
/** The same when the outline that went along may not fit. */
const NEAR = 0.85;

/** The outline of a window in the Windows step. */
export const stepOutline = (w: StepWindow): Outline => fineOutline({ points: w.points, rounds: w.rounds ?? [], normal: w.normal });
/** A window of the step on the new body: where its outline went, and whether it fits there. */
export interface Carried {
  window: StepWindow;
  /** As it was, and as it lies on the new body. */
  old: Outline;
  outline: Outline;
  fits: boolean;
}
/** The windows to carry: a pair cut in two parts is one, and what is left as it is needs nothing. */
export const toCarry = (was: readonly StepWindow[]) => was.filter((w) => w.state !== 'solid' && !(w.id.includes('/') && was.some((x) => x.id === w.id.split('/')[0])));

const OTHER = { left: 'right', right: 'left', centre: 'centre', both: 'both' } as const;
// The front is the back now. The names are the engine's own; what the user called a window stays.
const ENDS: Partial<Record<WindowRole, WindowRole>> = { windscreen: 'rear', rear: 'windscreen', headlamp: 'taillamp', taillamp: 'headlamp' };
const NAMES: Readonly<Record<string, string>> = { Windscreen: 'Rear window', 'Rear window': 'Windscreen', 'Front side window': 'Rear side window', 'Rear side window': 'Front side window', 'Front quarter window': 'Side window' };
const roleNow = (r: WindowRole, t: Turned) => (t.about ? (ENDS[r] ?? r) : r);
const fine = <T extends number[]>(p: T) => p.map((v) => Math.round(v * 1e4) / 1e4) as T;
const AHEAD: Partial<Record<WindowRole, Vec3>> = { windscreen: [-1, 0, 0], rear: [1, 0, 0] };

/** Without the windows that only wait for a word (SavedWindow.fresh): on the next body it is seen again whether they are new. */
export const withoutFresh = (c: WindowChoices): WindowChoices => (c.windows.some((s) => s.fresh) ? { ...c, windows: c.windows.filter((s) => !s.fresh) } : c);
/** What the user said about windows, for the engine to take along ("carry"): each outline, and the place of each window and of the suggestion it came from. */
export function choicesToCarry(c: WindowChoices): { outlines: LaidOutline[]; spots: LaidSpot[] } {
  const facing = (s: SavedWindow): Vec3 => s.outline?.normal ?? AHEAD[s.role] ?? [0, s.at[1] < 0 ? -1 : 1, 0];
  return { outlines: c.windows.flatMap((s) => (s.outline ? [s.outline] : [])), spots: c.windows.flatMap((s) => [s.at, ...(s.guess ? [s.guess] : [])].map((at) => ({ at, normal: facing(s) }))) };
}
/** The same choices where the engine took them. on: the mark of the body the step was made on, mark: the new one's. An outline that was laid on the first now lies on the second. */
export function movedWindows(c: WindowChoices, to: Moved, on: string | undefined, mark: string): WindowChoices {
  const out = structuredClone(c), t = to.turned;
  let line = 0, spot = 0;
  for (const s of out.windows) {
    const o = s.outline ? to.outlines[line++]! : null, at = to.spots[spot++]!, grown = o ? sizeOf(o) / (sizeOf(s.outline!) || 1) : at.size;
    s.at = fine(o && s.own ? middleOf(o.points) : at.at);
    s.size = fine([s.size * grown])[0]!;
    if (s.guess) s.guess = fine(to.spots[spot++]!.at);
    if (o) s.outline = fineOutline(o);
    if (o?.sure && on && s.on === on) s.on = mark;
    s.role = roleNow(s.role, t);
    // (A name that Anvil gave it when it was kept, not one of the user's.)
    if (t.about && s.carried && s.name) s.name = NAMES[s.name] ?? s.name;
    if (t.crossed && s.sides) s.sides = OTHER[s.sides];
  }
  if (t.about) out.none = out.none.map((p) => (p === 'windscreen' ? 'rear' : p === 'rear' ? 'windscreen' : p));
  return out;
}

/**
 * The user's choices with every window that was made on the old body kept on the new one.
 * list: the windows as Anvil finds them on the new body with the choices where they are now (movedWindows).
 * turned: how the car as a whole turned.
 * mark: the new body's mark. ask: the names of the windows whose fit is in doubt. fresh: those Anvil sees now and did not make
 * before: a hole that nobody asked for is not cut, so they wait for the user's word.
 */
export function carryWindows(list: WindowList, was: readonly StepWindow[], carried: readonly Carried[], mark: string, turned: Turned): { choices: WindowChoices; ask: string[]; fresh: string[] } {
  let c = structuredClone(list.choices);
  const ask: string[] = [], used = new Set<string>();
  for (const { window: s, old, outline, fits: lies } of carried) {
    const key = s.id.split('/')[0]!, sides: Sides = s.mirror || was.some((x) => x.id === `${key}/right` || x.id === `${key}/left`) ? 'both' : Math.abs(middleOf(old.points)[1]) < 0.5 ? 'centre' : homeSide(outline);
    // (On a car that lies another way now, what was left and right is not a pair any more.)
    const role = s.role && roleNow(s.role, turned), fits = lies && !(turned.aside && sides === 'both');
    // The outline as it lies on the side Anvil found that window on. A pair is on both; one that is on one side only is not the one across from it.
    const on = (w: ListWindow) => (w.found && w.sides !== 'centre' && sides !== 'centre' && (sides === 'both' || w.seen?.sides === 'both') ? outlineOn(outline, homeSide(w.found)) : outline);
    const more: Partial<SavedWindow> = { on: mark, carried: true, check: fits ? undefined : true };
    const at = { at: middleOf(outline.points), size: sizeOf(outline) };
    const made = list.windows.filter((w) => w.saved?.outline && !w.saved.carried), same = (o: Outline) => sameOutline(o, outline, 0.05) || sameOutline(mirrorOutline(o), outline, 0.05);
    const mine = made.find((w) => same(w.saved!.outline!)) ?? made.find((w) => w.saved!.id === key && coverOf(on(w), w.saved!.outline!).ofSmaller > 0.5);
    // The user's own window or outline.
    if (mine) {
      // (Moved it is still the user's, not one Anvil may let go of.)
      const o = on(mine);
      c = patchWindow(c, mine, { ...more, carried: undefined, ...(sameOutline(o, mine.outline, 0.02) ? {} : { outline: o }), ...(mine.own ? at : {}) });
      used.add(mine.key);
      if (!fits) ask.push(mine.name);
      continue;
    }
    // The same window as Anvil finds it now: most of the old glass is in it.
    const near = list.windows
      .filter((w) => !w.own && isWindow(w))
      .map((w) => ({ w, on: w.found ? coverOf(on(w), w.found) : { ofFirst: 0, both: 0 } }))
      .filter(({ w, on }) => w.role === (role ?? w.role) || on.both >= NEAR)
      .sort((a, b) => b.on.both - a.on.both || b.on.ofFirst - a.on.ofFirst)[0];
    const w = near && near.on.ofFirst >= 0.3 ? near.w : list.windows.find((x) => !x.own && isWindow(x) && !x.found && x.role === role && Math.hypot(...middleOf(outline.points).map((v, k) => v - x.centre[k]!)) < 0.5 * Math.max(x.size, at.size));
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
    // What went along well counts, also where Anvil now finds another edge than it did before.
    const alike = !!w?.found && near!.on.both >= (fits ? ALIKE : NEAR), better = !!w?.found && !w.why && !fits;
    if (w && !w.why && (alike || (better && near!.on.ofFirst >= 0.6))) {
      // Found again and sure of it: nothing of Anvil's own has to stay.
      if (w.saved?.carried) c = patchWindow(c, w, { ...said, outline: undefined, on: undefined, tick: undefined });
      else if (Object.keys(said).length) c = patchWindow(c, w, said);
      used.add(w.key);
      continue;
    }
    if (w && !used.has(w.key)) {
      used.add(w.key);
      // (It does not fit, and Anvil is sure of another shape there: that one is used, and the user looks at it.)
      const asFound = alike || better, doubt = !fits && !alike;
      c = patchWindow(c, w, { ...said, ...more, on: asFound ? undefined : mark, tick: true, check: doubt || undefined, outline: asFound ? undefined : on(w) });
      if (doubt) ask.push(w.name);
      continue;
    }
    // Not found any more: it stays as it was, as a window of its own.
    // (Its answers are those of before; its id may be another window's on this body.)
    const old1 = c.windows.find((x) => !x.own && x.role === role && (x.id === key || x.id === `kept-${key}`) && !list.windows.some((l) => l.saved && l.saved.id === x.id && !l.own));
    const one: SavedWindow = { ...(old1 ?? { name: (turned.about && NAMES[s.name]) || s.name }), id: key.startsWith('kept-') ? key : `kept-${key}`, ...at, role: role ?? 'other', tick: true, outline, sides, ...more };
    if (s.state === 'recess' || s.state === 'fill') one.make = 'painted';
    if (!old1 && s.glass && s.glass !== c.sits) one.glass = { glass: s.glass as GlassKind, ...(s.thick ? { thick: s.thick } : {}), ...(s.depth ? { depth: s.depth } : {}) };
    if (!old1 && s.band !== undefined) one.band = s.band;
    c.windows = [...c.windows.filter((x) => x !== old1), one];
    if (!fits) ask.push(s.name);
  }
  const fresh = carried.length ? list.windows.filter((w) => !w.own && !w.guess && !w.saved && w.state === 'ticked' && w.outline && !w.hole && !w.opened.length && !used.has(w.key)) : [];
  for (const w of fresh) c = patchWindow(c, w, { fresh: true });
  return { choices: cleanChoices(c) ?? { ...c, windows: [] }, ask, fresh: fresh.map((w) => w.name) };
}
/** The names of the windows the user should look at: they stayed when the body changed, and may not fit any more. */
export const inDoubt = (c: WindowChoices | null | undefined, made: readonly StepWindow[] = []): string[] => (c?.windows ?? []).filter((w) => w.check && w.tick !== false).map((w) => w.name ?? made.find((m) => m.id === w.id)?.name ?? ROLE_NAMES[w.role]);
