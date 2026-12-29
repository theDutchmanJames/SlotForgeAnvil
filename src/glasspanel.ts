// The Glass panel: how the car's clear windows are made, as buck, flat sheet or print. The glass is made
// by the engine when the panel opens and again when the car or a setting changes; there is no button
// for it. What the choices mean is in geometry/glass.ts, the sentences are in glasswords.ts; main.ts
// hands in the rest through `api`.
import { fromUnits, toUnits } from './project.ts';
import { escapeHTML as esc } from './build-sheet.ts';
import * as G from './geometry/glass.ts';
import * as T from './glasswords.ts';
import { glassPDF } from './glasspdf.ts';
import { glassCard } from './glasscards.ts';
import type { CarWay, GlassAsk, GlassAsks, GlassChoices, GlassKey, GlassMeshPart, GlassPiece, GlassSizes, GlassWay, KnownThing, MadeWay, PrintIn } from './geometry/glass.ts';
import type { GlassLine, GlassOnSheet } from './build-sheet.ts';
import type { SavedFile } from './desktop-bridge.ts';
import type { GlassSet } from './library-db.ts';
import type { WindowsParams } from './geometry/windows.ts';
import type { Mesh, Vec2, Vec3 } from './geometry/types.ts';
import type { Project, Step } from './project.ts';
import type { GlassItem, PaneItem, SectionCut, Viewport } from './viewport.ts';

/** What main.ts hands the panel. */
export interface GlassPanelApi {
  project(): Project | null;
  result(): { stats: { bounds: { min: number[]; size: number[] } } } | null;
  /** The steps the body in view was built with (a new list for each build). */
  built(): readonly Step[];
  /** Another number for each build. */
  token(): number;
  busy(): boolean;
  /** The pointer looks (no other tool has the left button). */
  looking(): boolean;
  viewport: Viewport;
  ask<K extends GlassAsk>(ask: K, params: GlassAsks[K][0]): Promise<GlassAsks[K][1]>;
  /** The windows the model came with open, taken over into a Windows step when there is none. False: Anvil did not look (stopped, or it could not). */
  takeWindows(): Promise<void | false>;
  /** Stops what the engine works on for this panel, with the look for the windows; the body stays in it. */
  stop?(): void;
  /** What the Windows panel found: an open car has no windows to fill. Null: not known (yet). */
  carKind(): string | null;
  hollow(): boolean;
  wall(): number;
  /** Posts, mounts and the interior, for what is in the way. */
  known(): KnownThing[];
  goKnown(id: string): void;
  /** The level edge round the windows, for flat sheet: made or not; null: no step of this car can make it. */
  edge(): 'on' | 'off' | null;
  makeEdge(): void;
  /** What the body is printed in. */
  process(): PrintIn;
  bed(): Vec2 | null;
  /** A point in words: how far from the front, and the side. */
  place(at: Vec3): string;
  stepName(step: Step): string;
  commit(change: () => unknown, rebuild: boolean): void;
  renderPanel(): void;
  /** The cut through the car changed. */
  section(): void;
  head(title: string, text: string): string;
  sec(id: string, title: string, sum: string, body: string): string;
  num(field: string, value: unknown, units: string, step?: string, attrs?: string): string;
  icon(id: string): string;
  fmt(mm: number, digits?: number): string;
  toast(text: string, kind?: string): void;
  /** What going on leads to, on its button. */
  onward(): string;
  go(to: 'master' | 'windows' | 'repair' | 'scale' | 'shell' | 'on'): void;
  sets: { list(): GlassSet[]; save(name: string, set: G.GlassSetData): Promise<void>; remove(id: string): Promise<void> };
  /** Answers when the file is on the disk, or its save window was closed. */
  save(name: string, data: Uint8Array | Mesh, type: string): Promise<SavedFile>;
  /** The view was turned from here; back: as it was before. */
  viewTurned(back?: boolean): void;
}

type Tab = 'car' | 'going' | 'print';
interface Job {
  id: string;
  ask: GlassAsk;
  params: GlassAsks[GlassAsk][0];
  key: string;
}
interface Mark {
  at: Vec3;
  text: string;
  small?: string;
  cls?: string;
  /** Shown only while this faces the eye and is not hidden. */
  normal?: Vec3;
  /** px beside its place, with a line to it. */
  off?: Vec2;
  /** Beside this box (car frame), not over it, with a line to its place. */
  beside?: [Vec3, Vec3];
}

const KEEP = 'slotforge-anvil-glass';
const GLASS = 0x8cc6ff, CLEAR = 0x7cbcff, BUCK = 0xe0a94a, PAPER = 0xebe7db, YELLOW = 0xf0c25a, GREEN = 0x3ddc84;
const HERE = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0];
const moved = (by: Vec3) => [1, 0, 0, by[0], 0, 1, 0, by[1], 0, 0, 1, by[2]];
const TABS: Record<MadeWay, string> = { cabin: 'The buck', buck: 'The bucks', flat: 'The templates', print: 'The pieces' };
const PICTURES: Record<MadeWay | 'none', string> = {
  cabin: '<path d="M2 15.5h16"/><path d="M4 15.5c0-2 .6-3 2-4.5l1.6-3.4C8 6.600 8.600 6 9.800 6h2.400c1 0 1.500.5 2 1.500L15.800 11c.8 1.200 1 2.500 1 4.500"/>',
  buck: '<path d="M3 16h14"/><path d="M5.500 16V11.500C5.500 9 7 8 10 8s4.500 1 4.500 3.500V16"/><path d="M4 6.500C6 4.500 8 4 10 4s4 .5 6 2.500"/>',
  flat: '<path d="M3.500 14.500 6.500 6h10l-2.500 8.500z"/><path d="M3 17.500h12" stroke-dasharray="2 2"/>',
  print: '<path d="M3 16.500h14M4.500 13.500h11M6 10.500h8M7.500 7.500h5"/><path d="M10 2.500v2.500"/>',
  none: '<path d="M4 14.500 7 6h9l-2 8.500z"/><path d="M3.500 17 17 3.500"/>',
};
const picture = (w: MadeWay | 'none') => `<svg class="gw" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">${PICTURES[w]}</svg>`;
const FIGURE = `<svg class="gfig" viewBox="0 0 244 96"><path d="M12 84h220v-9H12z" fill="#8f6a2c"/><path d="M40 75 46 50h152l6 25z" fill="#b78839"/><path d="M50 50C58 24 82 16 122 16s64 8 72 34z" fill="#d9a349"/><path d="M42 47.500h7C57 21 81 13 122 13s65 8 73 34.500h7" fill="none" stroke="#8cc6ff" stroke-width="2"/><g font-size="10.500" fill="var(--ink2)"><text x="122" y="42" text-anchor="middle" fill="#2a1d06" font-weight="600">buck</text><text x="122" y="66" text-anchor="middle" fill="#2a1d06" font-weight="600">skirt</text><text x="122" y="94.500" text-anchor="middle">plate</text><text x="6" y="24">sheet</text><path d="M36 21 62 27M8 48h30M206 48h30" stroke="var(--muted)" fill="none" stroke-dasharray="3 2"/><text x="207" y="42">cut</text></g></svg>`;
const cap = (s: string) => s.slice(0, 1).toUpperCase() + s.slice(1);
const lower = (s: string) => s.slice(0, 1).toLowerCase() + s.slice(1);

/** Each loose piece of a mesh, seen from above: a line stretched round it. */
function roundOf(m: Mesh): Vec2[][] {
  const up = Int32Array.from({ length: m.positions.length / 3 }, (_, i) => i), top = (i: number) => {
    while (up[i] !== i) i = up[i] = up[up[i]!]!;
    return i;
  };
  for (let t = 0; t < m.indices.length; t += 3) for (const k of [1, 2]) up[top(m.indices[t + k]!)] = top(m.indices[t]!);
  const by = new Map<number, Vec2[]>();
  for (let i = 0; i < up.length; i++) {
    const r = top(i), l = by.get(r);
    (l ?? by.set(r, []).get(r)!).push([m.positions[i * 3]!, m.positions[i * 3 + 1]!]);
  }
  const half = (l: Vec2[]) => {
    const out: Vec2[] = [];
    for (const q of l) {
      for (let a = out.at(-2), b = out.at(-1); a && b && (b[0] - a[0]) * (q[1] - a[1]) - (b[1] - a[1]) * (q[0] - a[0]) <= 0; a = out.at(-2), b = out.at(-1)) out.pop();
      out.push(q);
    }
    return out.slice(0, -1);
  };
  return [...by.values()].filter((l) => l.length > 3).map((l) => (l.sort((a, b) => a[0] - b[0] || a[1] - b[1]), [...half(l), ...half(l.reverse())]));
}

export function createGlassPanel(api: GlassPanelApi) {
  const { viewport } = api;

  // ---------------------------------------------------------- remembered in the app

  let memory = G.cleanMemory(null);
  try {
    memory = G.cleanMemory(JSON.parse(localStorage.getItem(KEEP) ?? 'null'));
  } catch {
    // (none yet, or not readable: Anvil asks again)
  }
  function remember(change: Partial<G.GlassMemory>) {
    memory = { ...memory, ...change };
    try {
      localStorage.setItem(KEEP, JSON.stringify(memory));
    } catch {
      // (no room to keep it: it holds while the app runs)
    }
  }

  // ---------------------------------------------------------- what is known of the car

  let active = false,
    view: Tab = 'car',
    page: { key: GlassKey; one: boolean } | null = null,
    // The window under Show where, or a spot.
    spot: { at: Vec3; text: string }[] | null = null,
    goingPiece: GlassPiece | null = null,
    at = 1,
    // The answer to "how did it fit", to take back.
    fit: { said: string; name: string; was: number | undefined; tried: string[]; typed: number | undefined; from: number; to: number } | null = null,
    typingFormer = false,
    typingSheet = false,
    naming: string | null = null;

  const choices = (): GlassChoices => api.project()?.glass ?? {};
  const wayNow = (): CarWay | null => choices().way ?? memory.way;
  const printIn = (): PrintIn => memory.print ?? api.process();
  const units = () => api.project()!.units;
  const bounds = () => api.result()!.stats.bounds;
  const sizes = (c = choices()) => G.sizesNow(G.glassScale(api.built(), bounds().size[0]!), c, memory, printIn());
  const step = () => api.built().find((s) => s.enabled && s.type === 'windows');
  const none = { openings: [] as G.GlassOpening[] };
  const opened = new WeakMap<object, typeof none>();
  function car() {
    const s = step();
    if (!s) return none;
    if (!opened.has(s)) opened.set(s, G.glassOpenings(s.params as WindowsParams));
    const is = opened.get(s)!;
    // (On a body that just changed the windows are still being looked for: until then those of before.)
    if (!is.openings.length && had && api.busy()) return had;
    had = is;
    return is;
  }
  let had: typeof none | null = null;
  const opening = (key: GlassKey) => car().openings.find((o) => o.key === key);
  const about: T.WordsAbout = {
    size: (mm, digits) => size(mm, digits),
    name: (key) => lower(opening(key)?.name ?? 'window'),
    place: (p) => api.place(p),
    known: (id) => api.known().find((k) => k.id === id)?.name ?? 'Something',
  };
  // (An inch needs more digits than a millimetre, but no more than three.)
  const size = (mm: number, digits = 1) => api.fmt(mm, units() === 'in' ? Math.min(3, digits + 2) : digits);
  const across = (l: readonly number[], digits = 0) => `${l.map((v) => size(v, digits).replace(/ \D+$/, '')).join(' × ')} ${units()}`;

  // ---------------------------------------------------------- making it

  // Each answer of the engine with the question it was: the same question is not asked again.
  const got = new Map<string, { key: string; value: unknown }>();
  let running: Promise<void> | null = null,
    failed: { key: string; why: string; stopped?: true } | null = null,
    // Stop was pressed, and what it is about is not known yet; and how often it was pressed.
    halted = false,
    stops = 0,
    // The body, by its number, whose windows Anvil did not look for: stopped, or it could not. known: the Windows panel had them all the same.
    unlooked: { token: number; stopped: boolean; known: boolean } | null = null,
    doing: string | null = null,
    waiting: ReturnType<typeof setTimeout> | null = null,
    // What the last whole glass was made on.
    madeOn: readonly Step[] | null = null,
    taken = -1,
    taking = false;
  const job = <K extends GlassAsk>(id: string, ask: K, params: GlassAsks[K][0], on = ''): Job => ({ id, ask, params, key: `${on}${JSON.stringify(params)}` });
  const fresh = (j: Job) => got.get(j.id)?.key === j.key;
  const answer = <K extends GlassAsk>(id: string, _: K) => got.get(id)?.value as GlassAsks[K][1] | undefined;

  /** All questions for the glass as chosen, in their order, as far as the answers so far tell; whole: there are no more. */
  function questions(): { jobs: Job[]; whole: boolean } {
    // (Asked for many times over: worked out again only when something it stands on changed.)
    const on = [api.token(), step(), api.project()!.glass, memory, page?.key, answers, JSON.stringify([units(), api.known(), api.bed(), api.process(), api.wall()])];
    if (!asked || on.some((v, i) => v !== asked!.on[i])) asked = { on, is: workOut() };
    return asked.is;
  }
  let asked: { on: unknown[]; is: { jobs: Job[]; whole: boolean } } | null = null,
    answers = 0;
  function workOut(): { jobs: Job[]; whole: boolean } {
    const { openings } = car(), z = sizes(), c = choices(), way = wayNow(), jobs: Job[] = [], part = { jobs, whole: false };
    // (The body as built, by its number: the same questions about another body are other questions.)
    const on = `${api.token()}|`;
    jobs.push(job('curve', 'curve', { windows: openings.map(({ key, points, normal }) => ({ key, points, normal })) }, on));
    if (!fresh(jobs[0]!)) return part;
    const { curves } = answer('curve', 'curve')!;
    const look = job('car', 'car', { wall: api.wall(), windows: openings.map((o) => ({ ...o, curve: curves[o.key] ?? [] })), pillarWarn: z.pillarWarn }, on);
    jobs.push(look);
    if (!fresh(look)) return part;
    const id = answer('car', 'car')!.car, facts = job('facts', 'facts', G.asks.facts(id, z));
    jobs.push(facts);
    if (!fresh(facts)) return part;
    if (!way) return { jobs, whole: true };
    const plan = G.glassPlan(openings, c, way, answer('facts', 'facts')!), of = (w: MadeWay) => G.keysOf(plan, w), nose = bounds().min[0]!;
    const cabin = of('cabin').length ? G.asks.cabin(id, of('cabin'), z, c.cut, nose, memory.former) : null;
    if (page && opening(page.key)) jobs.push(job('window', 'window', G.asks.window(id, page.key, z, cabin)));
    const made: Job[] = [];
    if (cabin) made.push(job('cabin', 'cabin', cabin));
    if (of('buck').length) made.push(job('buck', 'buck', G.asks.buck(id, of('buck'), z)));
    if (of('flat').length) made.push(job('flat', 'flat', G.asks.flat(id, of('flat'), z)));
    if (of('print').length) made.push(job('print', 'print', G.asks.print(id, of('print'), z)));
    jobs.push(...made);
    if (!made.every(fresh)) return part;
    // (The engine lays out and moves the pieces it made last: made anew, they are asked about anew.)
    const from = made.map((j) => j.key).join('|'), lie = (name: string, w: MadeWay, to: 'former' | 'bed' | 'paper', room: Vec2 | null) => {
      const l = piecesOf(w);
      if (l.length) jobs.push(job(name, 'layout', G.asks.layout(id, l, z, to, room, !!c.loose, units() === 'in' ? 'letter' : 'a4'), from));
    };
    lie('bucks', 'buck', 'former', memory.former);
    lie('templates', 'flat', 'bed', api.bed());
    if (templates() !== 'print') lie('paper', 'flat', 'paper', null);
    lie('pieces', 'print', 'bed', api.bed());
    const sheet = [...(answer('cabin', 'cabin')?.made && cabin ? ['cabin'] : []), ...piecesOf('buck'), ...piecesOf('flat')], known = api.known();
    if (sheet.length) jobs.push(job('goes', 'goes', { car: id, pieces: sheet, play: z.play, mayBend: G.mayBend(z.sheet), known }, on + from));
    if (piecesOf('print').length) jobs.push(job('goesPrint', 'goes', { car: id, pieces: piecesOf('print'), play: z.play, mayBend: 0, known }, on + from));
    return { jobs, whole: true };
  }
  const templates = () => choices().templates ?? memory.templates;
  /** The single pieces of a way that were made. */
  function piecesOf(way: MadeWay): GlassPiece[] {
    const plan = planNow(), a = way === 'cabin' ? null : (got.get(way)?.value as G.GlassPieces | undefined);
    return (a?.pieces ?? []).filter((p) => p.made && plan?.[p.key]?.way === way).map((p) => G.pieceOf(way, p.key));
  }
  const planNow = () => (wayNow() ? G.glassPlan(car().openings, choices(), wayNow()!, answer('facts', 'facts') ?? null) : null);
  /** Is this answer the one to the question as it stands now? */
  const isNow = (id: string) => {
    const j = questions().jobs.find((x) => x.id === id);
    return !!j && fresh(j);
  };
  const wanted = () => !!api.project() && !!api.result() && !api.busy() && !choices().off && car().openings.length > 0;
  const stuck = () => halted || (failed != null && questions().jobs.some((j) => j.key === failed!.key));
  const stopped = () => halted || (stuck() && !!failed!.stopped);
  /** What is made is there; whether it goes in may still be looked at: nothing waits for that. */
  function glassReady() {
    if (!wanted()) return false;
    const q = questions();
    return q.whole && q.jobs.every((j) => j.ask === 'goes' || fresh(j));
  }
  /** All there is to know is known (or could not be). */
  function done() {
    if (!wanted()) return false;
    const q = questions();
    return q.whole && q.jobs.every(fresh);
  }
  const making = () => wanted() && !glassReady() && !stuck();
  const checking = () => wanted() && glassReady() && !done() && !stuck();

  /** Ask what is not known yet, one question at a time; what is no longer wanted is dropped. */
  function make(): Promise<void> {
    if (waiting) clearTimeout(waiting), (waiting = null);
    // (Cleared after it is set: with nothing to ask it is over at once.)
    return (running ??= ask().finally(() => {
      running = doing = null;
      halted = false;
      if (api.project()) api.renderPanel();
    }));
  }
  async function ask() {
    for (;;) {
      // (Only while the panel is open, or a file waits for it.)
      if (!wanted() || (!active && !holds)) return;
      const next = questions().jobs.find((j) => !fresh(j));
      if (!next || next.key === failed?.key) return;
      if (halted) {
        halted = false;
        failed = { key: next.key, why: 'Stopped.', stopped: true };
        return;
      }
      doing = next.id;
      const from = api.project(), before = stops;
      let value: unknown;
      try {
        value = await api.ask(next.ask, next.params);
      } catch (e) {
        // (Stopped by the user: no fault. What comes after it is seen above.)
        // (Pieces of it may be in the engine already: the answer of before no longer tells what is there.)
        const was = got.get(next.id);
        if (was && (G.MADE_WAYS as readonly string[]).includes(next.id)) got.set(next.id, { ...was, key: '' }), answers++;
        if (stops !== before) continue;
        if (api.project() === from && wanted() && questions().jobs.some((j) => j.key === next.key)) failed = { key: next.key, why: (e as Error).message };
        continue;
      }
      if (api.project() !== from) continue;
      failed = null;
      // (The engine keeps the last two cars: pieces it no longer holds are made again, once.)
      if ((next.ask === 'goes' && (value as G.GlassGoes).pieces?.some((p) => p.missing)) || (next.ask === 'layout' && (value as G.GlassLayout).missing?.length)) {
        if (again === next.key) failed = { key: next.key, why: 'The pieces got lost on the way. Try again.' };
        else for (const w of G.MADE_WAYS) got.delete(w);
        again = next.key;
        answers++;
        continue;
      }
      again = null;
      got.set(next.id, { key: next.key, value });
      answers++;
      if (glassReady()) madeOn = api.built();
      doing = null;
      api.renderPanel();
    }
  }
  function soon(ms: number) {
    if (running || (waiting && !ms)) return;
    if (waiting) clearTimeout(waiting);
    waiting = setTimeout(() => {
      waiting = null;
      void make();
    }, ms);
  }
  let typed = false,
    // What waits for the glass, with the panel closed or not.
    holds = 0,
    again: string | null = null;
  /** Makes what is not made yet, with the panel closed too. */
  async function makeAll(p: Project) {
    holds++;
    try {
      // (What was on its way may have stopped with the panel closed.)
      while (making() && api.project() === p) await make();
    } finally {
      holds--;
    }
  }

  // ---------------------------------------------------------- what is said of it

  interface Told {
    says: T.Say[];
    /** Is anything made that can be saved? */
    made: number;
  }
  const worst = (l: readonly (number | null | undefined)[]) => {
    const v = l.filter((x): x is number => x != null);
    return v.length ? v.reduce((a, b) => (Math.abs(b) > Math.abs(a) ? b : a)) : null;
  };
  const singles = (way: 'buck' | 'flat' | 'print') => (got.get(way)?.value as G.GlassPieces<G.OnePiece> | undefined)?.pieces ?? [];
  /** How far back the glass of this opening sits as made. */
  function depthOf(key: GlassKey): number | null {
    const way = planNow()?.[key]?.way;
    if (way === 'cabin') return answer('cabin', 'cabin')?.windows?.find((w) => w.key === key)?.depth.median ?? null;
    if (way === 'buck' || way === 'flat' || way === 'print') {
      const p = singles(way).find((x) => x.key === key);
      return p?.made ? p.depth.median : null;
    }
    return null;
  }
  const back = (d: number | null, after = ' back') => (d == null ? '–' : Math.abs(d) < 0.1 ? 'level' : d < 0 ? `${size(-d)} out` : `${size(d)}${after}`);
  /** Left and right as they are; one number when they are the same. */
  const sides = (l: (number | null)[]) => {
    const v = l.filter((x): x is number => x != null), [a, b] = [Math.min(...v), Math.max(...v)];
    return v.length > 1 && a >= 0.1 && size(a) !== size(b) ? `${size(a).replace(/ \D+$/, '')} – ${size(b)}` : back(worst(l), '');
  };
  // The same remark about several windows is one remark.
  const TOGETHER = new Set(['no-edge', 'weak-edge', 'unread', 'no-hole', 'behind', 'thin-sheet', 'thin-print', 'steep', 'gap-wide', 'no-air']);
  function together(l: readonly G.GlassWarning[]): G.GlassWarning[] {
    const out: G.GlassWarning[] = [];
    const pillar = (w: G.GlassWarning) => (w.code === 'pillar' ? (w.keys ?? []).map(G.idOf).sort().join('|') : null);
    for (const w of l) {
      // (Left and right of the same two windows: the slimmer one.)
      const twin = pillar(w) && out.find((x) => pillar(x) === pillar(w));
      if (twin) {
        if ((w.width as number) < (twin.width as number)) Object.assign(twin, w);
        continue;
      }
      const had = TOGETHER.has(w.code) ? out.find((x) => x.code === w.code) : null;
      if (!had) {
        out.push({ ...w });
        continue;
      }
      had.keys = [...new Set([...(had.keys ?? []), ...(w.keys ?? [])])];
      for (const [k, to] of [['thin', Math.min], ['least', Math.min], ['most', Math.max]] as const) if (typeof w[k] === 'number' && typeof had[k] === 'number') had[k] = to(w[k] as number, had[k] as number);
    }
    return out;
  }
  function told(): Told {
    const says: T.Say[] = [], plan = planNow(), look = answer('car', 'car'), facts = answer('facts', 'facts');
    if (!plan || !look || !facts) return { says, made: 0 };
    const warnings: G.GlassWarning[] = [], used = new Set(Object.values(plan).map((p) => p.way)), unsaid = G.keysOf(plan, 'ask');
    let made = 0, solid = false;
    const not = (why: G.Why | null | undefined, keys: GlassKey[]) => {
      solid ||= why?.code === 'solid';
      says.push(T.whyWords(why, about, keys));
    };
    const cabin = used.has('cabin') && isNow('cabin') ? answer('cabin', 'cabin')! : null;
    if (cabin) {
      if (cabin.made) made++, warnings.push(...cabin.warnings);
      else not(cabin.why, []);
    }
    for (const way of ['buck', 'flat', 'print'] as const) {
      if (!used.has(way) || !isNow(way)) continue;
      const a = got.get(way)!.value as G.GlassPieces;
      warnings.push(...a.warnings);
      const by = new Map<string, { why: G.Why | null | undefined; keys: GlassKey[] }>();
      for (const p of a.pieces) {
        if (p.made) made++;
        else by.set(p.why?.code ?? '', { why: p.why, keys: [...(by.get(p.why?.code ?? '')?.keys ?? []), p.key] });
      }
      for (const { why, keys } of by.values()) not(why, keys);
    }
    if (unsaid.length) says.push(T.askWords(unsaid, about));
    warnings.push(...look.warnings.filter((w) => w.code !== 'solid' || !solid));
    for (const id of ['bucks', 'templates', 'paper', 'pieces']) if (isNow(id)) warnings.push(...answer(id, 'layout')!.warnings);
    says.push(...together(warnings.filter((w) => w.code !== 'weak-edge' || !w.keys?.every((k) => warnings.some((x) => x.code === 'no-edge' && x.keys?.includes(k))))).map((w) => T.warningWords({ under: sizes().glueWarn, needs: sizes().least, ...w }, about)));
    for (const way of ['buck', 'print'] as const) {
      const keys = Object.keys(plan).filter((k) => plan[k]!.forced && plan[k]!.way === way);
      if (keys.length) says.push(T.forcedWords(keys, way, about));
    }
    says.push(...T.goesWords([...(isNow('goes') ? answer('goes', 'goes')!.pieces : []), ...(isNow('goesPrint') ? answer('goesPrint', 'goes')!.pieces : [])], about));
    // What is all right.
    const ok = (bold: string, text = '') => says.push({ tone: 'ok', bold, text });
    if (cabin?.made) ok('Comes off the buck.', `It is ${across(cabin.size.slice(0, 2))}. The sheet thins to about ${size(cabin.thin, 2)}.`);
    const lay = isNow('bucks') ? answer('bucks', 'layout')! : null;
    if (lay && lay.sheets.length === 1 && lay.sheets[0]!.fits !== false) {
      const n = lay.sheets[0]!.items.length;
      if (memory.former) ok(n === 1 ? 'It fits under one sheet.' : `All ${n} fit under one sheet.`);
      else ok(`${n === 1 ? 'It needs' : 'Together they need'} ${across(lay.sheets[0]!.size)}`, 'of clear sheet.');
    }
    if (checking()) says.push({ tone: 'note', bold: 'Looking whether it goes in…', text: 'You can export already.' });
    if (isNow('flat') && piecesOf('flat').length && flatLies() && !warnings.some((w) => w.code === 'gap-wide')) ok('Flat sheet lies level', 'on the edge round each window.');
    if (isNow('print') && piecesOf('print').length > 1 && !warnings.some((w) => w.code === 'touch')) ok('They do not touch', 'each other.');
    // (Left and right in the same words: said once, for both.)
    const once = new Map<string, T.Say>();
    for (const s of says) {
      const k = `${s.bold}|${s.text}`, had = once.get(k);
      once.set(k, had ? { ...had, keys: [...(had.keys ?? []), ...(s.keys ?? [])] } : s);
    }
    return { says: [...once.values()], made };
  }
  /** Does all flat sheet lie on a level edge? */
  const flatLies = () => singles('flat').some((p) => p.made) && singles('flat').every((p) => !p.made || (p as G.FlatPiece).level);
  function offer() {
    const cabin = isNow('cabin') ? answer('cabin', 'cabin') : null, facts = answer('facts', 'facts');
    return cabin?.made && facts && choices().way !== 'flat' && choices().way !== 'print' ? G.offerPerWindow(car().openings, planNow()!, choices(), cabin, facts) : null;
  }

  /** Flat sheet, and no level edge to lie on: what it would gain. Not for an edge that is there and did not come out. */
  function edgeOffer(): T.Say | null {
    const plan = planNow(), facts = answer('facts', 'facts');
    if (!plan || !facts || choices().uneven || api.edge() !== 'off') return null;
    const keys = [...G.keysOf(plan, 'flat'), ...G.keysOf(plan, 'ask')].filter((k) => !facts.windows.find((f) => f.key === k)?.flat.level);
    return keys.length ? T.edgeWords(G.keysOf(plan, 'ask'), about) : null;
  }

  // ---------------------------------------------------------- the panel

  const btn = (act: string, text: string, cls = '', more = '') => `<button type="button" class="btn ${cls}" data-act="gl" data-v="${esc(act)}"${more}>${text}</button>`;
  const link = (act: string, text: string) => `<a href="#" role="button" data-act="gl" data-v="${esc(act)}">${esc(text)}</a>`;
  const foot = (hint: string, buttons: string) => `<div class="row foot wf">${hint ? `<span class="hint">${hint}</span>` : ''}<div class="bs">${buttons}</div></div>`;
  const line = (icon: string, cls: string, html: string) => `<div>${api.icon(icon).replace('class="ico', `class="ico ${cls}`)}<span>${html}</span></div>`;
  const words = (s: T.Say) => `<b>${esc(s.bold)}</b> ${esc(s.text)}${(s.buttons ?? []).filter((b) => b.link).map((b) => ` ${link(b.act, b.text)}`).join('')}`;
  function box(s: T.Say): string {
    const b = (s.buttons ?? []).filter((x) => !x.link);
    return `<div class="gwn${s.tone === 'bad' && !s.mild ? ' bad' : ''}">${api.icon('warn')}<div>${words(s)}${b.length ? `<div class="row">${b.map((x, i) => btn(x.act, esc(x.text), `sm${i === 0 && s.tone === 'bad' ? ' yes' : ''}`)).join('')}</div>` : ''}</div></div>`;
  }
  /** A box kept small: its buttons as links. */
  const small = (s: T.Say): T.Say => ({ ...s, buttons: s.buttons?.map((b) => ({ ...b, link: true })) });
  const lineOf = (s: T.Say) => (s.tone === 'ok' ? line('check', 'ok', words(s)) : s.tone === 'note' ? line('eye', '', words(s)) : line('warn', 'wa', words(s)));
  const card = (title: string, text: string, button: string) => `<div class="gcard"><h4>${title}</h4><span class="hint">${text}</span>${button}</div>`;
  const select = (field: string, list: [string, string][], now: string) => `<select data-field="${field}">${list.map(([v, n]) => `<option value="${esc(v)}"${v === now ? ' selected' : ''}>${esc(n)}</option>`).join('')}</select>`;
  const duo = (...l: [string, string][]) => `<div class="gduo">${l.map(([n, b]) => `<label><span>${n}</span>${b}</label>`).join('')}</div>`;
  const shown = (mm: number, digits = 2) => Math.round(toUnits(mm, units()) * 10 ** (units() === 'in' ? digits + 2 : digits)) / 10 ** (units() === 'in' ? digits + 2 : digits);
  const field = (k: keyof GlassSizes, digits = 2) => api.num(`gl-${k}`, shown(sizes()[k], digits), units());

  function panel(): string {
    const p = api.project();
    hear();
    if (!p || !api.result()) return '';
    if (choices().off) return `${api.head('Glass', '<b>No glass on this car.</b> Final check will not ask for it.')}${card('Changed your mind?', 'Anvil can still make clear glass for it.', btn('on', 'Make glass for this car', 'ghost wide'))}${foot('', btn('go|on', api.onward(), 'primary'))}`;
    const { openings } = car();
    if (!openings.length) return looking() && !wayNow() ? firstPage() : nothingPage();
    if (!wayNow() || changing) return firstPage();
    if (page && opening(page.key)) return windowPage(page.key);
    page = null;
    return listPage();
  }

  function nothingPage(): string {
    const kind = api.carKind();
    if (kind === 'opencar')
      return `${api.head('Glass', '<b>Nothing to do here.</b> This is an open car, without windows.')}<div class="gck">${line('check', 'ok', '<b>No glass needed.</b> Final check will not ask for it.')}</div>${card('Does yours have a small screen?', 'Add it in Windows. Its glass then shows up here.', btn('go|windows', 'Add a screen in Windows', 'ghost wide'))}${foot('', btn('go|on', api.onward(), 'primary'))}`;
    if (looking()) return `${api.head('Glass', '<b>Looking for the open windows…</b>')}${progress(30, searching())}`;
    const not = unseen();
    if (not) return `${api.head('Glass', `<b>${not.bold}</b> ${not.text}`)}${foot('', btn('again', 'Look again', 'primary'))}`;
    const hollow = api.hollow();
    return `${api.head('Glass', '<b>No open windows on this body.</b>')}${card('Painted windows?', 'Then you are done here. Closed windows need no glass.', btn('off', 'No glass on this car', 'ghost wide'))}${card('Want clear glass?', hollow ? 'Open the windows first, in Windows. Then come back here.' : 'Open the windows first. This body is still solid: Master Hollow makes it hollow and opens the windows in one go. Then come back here.', hollow ? btn('go|windows', 'Go to Windows', 'primary') : btn('go|master', 'Go to Master Hollow', 'primary'))}`;
  }
  /** A model that came with its windows open has no Windows step yet: are they still to be taken? */
  const looking = () => api.busy() || searching();
  // (Drawn just before sync asks for them.)
  const searching = () => !api.busy() && !unseen() && (taking || (!step() && taken !== api.token()));
  /** Anvil did not look for the windows of this body: so it cannot say that there are none. */
  const unseen = () => (unlooked?.token !== api.token() ? null : unlooked.stopped ? { bold: 'Stopped.', text: 'Anvil has not looked for the windows yet.' } : { bold: 'Anvil could not look for the windows.', text: '' });
  /** The Windows panel found them since: they are taken from there. */
  function hear() {
    if (unlooked && !unlooked.known && !taking && api.carKind() != null) (unlooked = null), (taken = -1);
  }

  function firstPage(): string {
    return `${api.head('Glass', '<b>How will you make the glass?</b> Anvil asks this once and remembers it for your next car.')}
      <div class="gck"><div>${picture('buck')}<span><b>Have a vacuum former?</b> Take the buck. The whole window stays clear.</span></div>
      <div>${picture('print')}<span><b>Only a printer?</b> Take printed. Clear resin gives the clearest print. Clear filament stays a little milky.</span></div>
      <div>${picture('flat')}<span><b>Neither?</b> Flat sheet does the side windows. It sits deeper, and you leave the others open or have them made.</span></div></div>
      <div class="hint">You can change your mind later, for the whole car or for one window.</div>
      ${problem()}${making() ? progress() : searching() ? progress(30, true) : ''}${changing ? btn('unchange', `Keep it as it was: ${lower(T.WAY_NAMES[wayNow()!])}`, 'ghost sm') : ''}
      ${foot('Windows painted on? Then you need no glass.', btn('off', 'No glass on this car', 'ghost wide'))}`;
  }
  /** What this car allows, for the three cards. */
  function canLine(way: CarWay): { ok: boolean; html: string } | null {
    if (!car().openings.length) return null;
    const f = isNow('facts') ? answer('facts', 'facts')! : null, all = car().openings.map((o) => o.key);
    if (!f) return null;
    if (answer('car', 'car')?.hollow === false) return { ok: false, html: '<b>This car:</b> still solid. Make it hollow first.' };
    const can = f.windows.filter((w) => (way === 'buck' ? w.can.cabin || w.can.buck : w.can[way])).map((w) => w.key);
    const curve = all.filter((k) => !can.includes(k)).every((k) => f.windows.find((w) => w.key === k)?.why.flat === 'curved');
    return { ok: can.length === all.length, html: `<b>This car:</b> ${esc(T.canWords(all, can, way === 'flat' && curve ? 'curve' : 'other', about))}` };
  }

  /** Why nothing more is made: Stop, or the engine's own words. */
  const problem = () => (stopped() ? `<div class="row"><span class="hint" style="flex:1"><b>Stopped.</b> Look again?</span>${btn('again', 'Look again', 'sm')}</div>` : stuck() ? box({ tone: 'bad', bold: 'Anvil could not make the glass.', text: failed!.why, buttons: [{ act: 'again', text: 'Try again' }] }) : '');
  function changedStep(): string | null {
    const now = api.built();
    if (!madeOn || madeOn === now) return null;
    const had = new Set(madeOn.filter((s) => s.enabled).map((s) => JSON.stringify([s.type, s.params])));
    // (The windows move along with every change of the body: that is not what was done.)
    const fresh = now.filter((x) => x.enabled && !had.has(JSON.stringify([x.type, x.params]))), s = fresh.findLast((x) => x.type !== 'windows') ?? fresh.at(-1);
    return s ? api.stepName(s) : had.size !== now.filter((x) => x.enabled).length ? 'a step was taken off' : null;
  }

  function listPage(): string {
    const c = choices(), way = wayNow()!, plan = planNow()!, busy = making() || api.busy(), { says: all, made } = told(), says = busy ? [] : all, rows = G.glassRows(car().openings), deep = offer(), edge = busy ? null : edgeOffer();
    const used = Object.values(plan).map((p) => p.way), n = (w: MadeWay) => used.filter((x) => x === w).length;
    const printDepths = G.keysOf(plan, 'print').map(depthOf), even = printDepths.length && printDepths.every((d) => d != null && Math.abs(d - printDepths[0]!) < 0.05) ? size(printDepths[0]!) : null;
    const head = T.headWords(plan, way, c.per ?? 'cabin', even, isNow('flat') && flatLies()), changed = busy && changedStep();
    const bad = says.filter((s) => s.tone === 'bad'), ask = says.filter((s) => s.tone === 'warn' && s.buttons?.some((b) => !b.link)), rest = says.filter((s) => !bad.includes(s) && !ask.includes(s));
    const deeper: T.Say[] = !busy && deep ? [{ tone: 'warn', bold: 'The side glass sits deep on this car.', text: `A buck for each window brings it to ${size(deep.to)}, but gives ${n('cabin')} pieces to glue.`, buttons: [{ act: 'per|window', text: 'One per window' }, { act: 'kept', text: 'Keep one' }] }] : [];
    // (One box at a time, for what asks an answer first; the rest stays small, so the list and the sizes stay in view.)
    const asks = [...(edge ? [edge] : []), ...ask, ...deeper], boxes = bad.length ? [] : asks.slice(0, 1), lines = [...rest, ...asks.filter((s) => !boxes.includes(s)).map(small)].sort((a, b) => Number(b.tone === 'ok') - Number(a.tone === 'ok'));
    const dash = !busy && !made;
    const row = (r: G.GlassRow) => {
      const w = plan[r.keys[0]!]!.way, ways = new Set(r.keys.map((k) => plan[k]!.way)), stale = w !== 'ask' && w !== 'none' && !isNow(w);
      const through = way === 'print' && w === 'print' ? Math.min(...r.keys.map((k) => (singles('print').find((p) => p.key === k) as G.PrintPiece | undefined)?.through ?? NaN)) : NaN;
      const right = w === 'none' ? 'no glass' : w === 'ask' ? 'not yet' : stale ? (dash ? '–' : '…') : Number.isFinite(through) ? `${Math.round(through * 100)}%` : sides(r.keys.map(depthOf));
      const warn = w === 'ask' || says.some((s) => (s.tone === 'warn' || s.tone === 'bad') && s.keys?.some((k) => r.keys.includes(k))) || deep?.keys.some((k) => r.keys.includes(k));
      return `<button type="button" class="wr gr${w === 'none' || w === 'ask' ? ' off' : ''}" data-act="gl" data-v="page|${esc(r.keys[0]!)}">${picture(w === 'ask' ? 'none' : w)}<b>${esc(r.name)}${ways.size > 1 ? ' <small>two ways</small>' : ''}</b>${warn && !busy ? api.icon('warn').replace('class="ico', 'class="ico wa') : ''}<span class="r">${right}</span><span class="go">›</span></button>`;
    };
    const wait = busy ? (changed ? `<div class="gwn">${api.icon('warn')}<div><b>The car changed: ${esc(changed)}.</b> Anvil is making the glass again to fit. Your own sizes stay as you set them.</div></div>${progress()}` : `<div class="gck"><div class="one"><span>${api.busy() ? '<b>The car is being built.</b> Its glass follows.' : '<b>Making the glass…</b> You can go on looking round the car.'}</span></div></div>${progress()}`) : '';
    const x = T.exportWords(counts(), templates()), planned = T.exportWords({ cabin: n('cabin') ? 1 : 0, buck: n('buck'), flat: n('flat'), print: n('print') }, templates());
    const wrong = bad.length > 0, ready = !busy && made > 0, name = (ready ? x : planned).button;
    const what = n('cabin') && !n('buck') && !n('flat') && !n('print') ? 'the buck' : 'the glass';
    const hint = busy ? (fit && doing ? `Export waits for the new ${way === 'buck' ? 'buck' : 'glass'}.` : 'Export waits until the glass is ready.') : !made ? (used.every((w) => w === 'none' || w === 'ask') ? 'There is nothing to export yet.' : `There is no ${way === 'buck' ? 'buck' : 'glass'} to export yet.`) : wrong ? `You can still export ${what}.` : x.hint;
    return `${api.head('Glass', `<b>${esc(head.bold)}</b> ${esc(head.text)}`)}
      <div class="ghow">${picture(way)}<b>${T.WAY_NAMES[way]}</b>${link('change', 'Change')}</div>
      ${way === 'buck' ? `<div class="seg full">${([['cabin', 'One for the cabin'], ['window', 'One per window']] as const).map(([v, t]) => `<button type="button" data-act="gl" data-v="per|${v}" class="${(c.per ?? 'cabin') === v ? 'on' : ''}">${t}</button>`).join('')}</div>` : ''}
      ${notes ? noteCard() : ''}${changed ? wait : ''}${problem()}${bad.map(box).join('')}${boxes.map(box).join('')}
      <div class="wl"><div class="wr ghd"><span>Window</span><span>${way === 'print' ? 'you see straight through' : 'glass sits back'}</span></div>${rows.map(row).join('')}</div>
      ${way === 'print' && !busy && piecesOf('print').length ? `<div class="hint">The rest is a rim round the edge, about ${size(sizes().thick + sizes().gapPrint, 0)} wide. It holds the glass behind the wall, and you can see it.</div>` : ''}
      ${busy ? (changed ? '' : wait) : `${lines.length ? `<div class="gck">${lines.map(lineOf).join('')}</div>` : ''}`}
      ${sheetFields(way)}
      ${api.sec('more', 'More', 'room, sizes, saved sets', morePart(way, new Set(used)))}
      ${foot(`${esc(hint)}${ready && !notes ? ` ${link('notes', 'How to print it')}` : ''}`, btn('export', `${api.icon('export')}${name}`, ready && !wrong ? 'primary' : 'wide', busy && made ? '' : ready ? '' : ' disabled'))}`;
  }
  /** How far it is, with a small Stop; not for a build, which has its own on the busy bar. */
  function progress(share?: number, stop = making()): string {
    if (share == null) {
      const { jobs } = questions(), done = jobs.filter(fresh).length, all = Math.max(jobs.length + 1, 6);
      share = Math.max(6, Math.round((100 * done) / all));
    }
    const line = `<div class="gprog" style="flex:1"><i style="width:${share}%"></i></div>`;
    return stop && api.stop ? `<div class="row">${line}${btn('stop', 'Stop', 'sm ghost', ' title="Stop looking. The car stays as it is"')}</div>` : line;
  }

  // A build sheet waits for the glass.
  let sheeting = false;
  // What to do with the files: shown after Export, or when asked for, until it is closed.
  let notes = false;
  const counts = () => ({ cabin: G.keysOf(planNow() ?? {}, 'cabin').length && answer('cabin', 'cabin')?.made ? 1 : 0, buck: piecesOf('buck').length, flat: piecesOf('flat').length, print: piecesOf('print').length });
  const notesNow = () => T.printNotes(counts(), templates(), printIn());
  const noteCard = () => notesNow().map((n, i, l) => `<div class="gcard gnotes"><h4>${n.title}</h4><ol class="hint" style="margin:0;padding-left:18px">${n.steps.map((x) => `<li>${esc(x)}</li>`).join('')}</ol>${n.warn ? `<div class="gck">${line('warn', 'wa', esc(n.warn))}</div>` : ''}${i === l.length - 1 ? btn('notes', 'Close', 'sm ghost', ' style="align-self:flex-start"') : ''}</div>`).join('');

  // ---------------------------------------------------------- the settings

  const formerSelect = (): [string, string] => {
    const f = memory.former;
    return ['Your vacuum former', select('gl-former', [['', 'Not filled in'], ...(f ? [[f.join('|'), across(f)] as [string, string]] : []), ['own', f ? 'Another size…' : 'Type its size…']], typingFormer ? 'own' : f ? f.join('|') : '')];
  };
  const sheetSelect = (): [string, string] => {
    const s = sizes().sheet, known = G.SHEETS.includes(s) && !typingSheet;
    return ['Clear sheet', select('gl-sheet', [...G.SHEETS.map((v): [string, string] => [String(v), `PETG ${size(v, 2).replace(/0(?= mm)/, '')}`]), ['own', 'Own thickness']], known ? String(s) : 'own')];
  };
  const printSelect = (): [string, string] => ['Print in', select('gl-print', [['resin', 'Clear resin'], ['fdm', 'Clear filament']], printIn())];
  const formerFields = () => (typingFormer ? `<div class="gduo"><label><span>It takes, wide</span>${api.num('gl-formerW', memory.former ? shown(memory.former[0], 0) : '', units())}</label><label><span>It takes, long</span>${api.num('gl-formerL', memory.former ? shown(memory.former[1], 0) : '', units())}</label></div>` : '');
  function sheetFields(way: CarWay): string {
    const own = typingSheet || !G.SHEETS.includes(sizes().sheet);
    if (way === 'print') return duo(printSelect(), ['Glass, thick', field('thick')]);
    return `${duo(sheetSelect(), way === 'buck' ? formerSelect() : ['Templates as', select('gl-templates', [['both', 'Print and paper'], ['print', 'Print only'], ['paper', 'Paper only']], templates())])}${own ? duo(['Sheet, thick', api.num('gl-sheetOwn', shown(sizes().sheet), units())]) : ''}${way === 'buck' ? formerFields() : ''}`;
  }

  /** The set in use, by its values. */
  function setNow(): string {
    const c = choices(), m = memory, own = { ...c.sizes };
    const same = (s: G.GlassSetData) => JSON.stringify([Object.entries({ ...s.sizes }).sort(), s.way ?? wayNow(), s.per]) === JSON.stringify([Object.entries(own).sort(), wayNow(), c.per ?? 'cabin']) && (own.sheet != null || s.sheet === m.sheet);
    if (!Object.keys(own).length) return 'usual';
    return api.sets.list().find(same)?.id ?? '';
  }
  function morePart(way: CarWay, used: Set<string>): string {
    const z = sizes(), c = choices(), room = G.roomFor(way, z.sheet, printIn()), set = setNow(), sets = api.sets.list();
    const answers = [['tight', 'Too tight'], ['fits', 'It fits'], ['loose', 'Too loose']].map(([v, t]) => `<button type="button" class="btn sm${fit?.said === v ? ' on' : ''}" data-act="gl" data-v="fit|${v}">${t}</button>`).join('');
    const kind = way === 'print' ? `${printIn() === 'resin' ? 'clear resin' : 'clear filament'}` : `${G.sheetName(z.sheet).replace(/ .*/, '')} ${size(z.sheet, 2).replace(/0(?= mm)/, '')}`;
    const said = fit ? (fit.said === 'fits' ? `Room to the wall stays <b>${size(fit.to, 2)}</b>. Kept for ${kind}. ${link('unfit', 'Undo')}` : `Room to the wall is now <b>${size(fit.to, 2)}</b>, it was ${size(fit.from, 2)}. Kept for ${kind}. ${link('unfit', 'Undo')}`) : `Room to the wall: ${size(z[room.size], 2)}. ${memory.tried.includes(room.name) ? `It fitted before, with ${kind}.` : memory.room[room.name] != null ? `Kept for ${kind}.` : T.GUESS}`;
    const cabin = used.has('cabin'), bucks = used.has('buck'), cut = cabin ? answer('cabin', 'cabin')?.cut : undefined, nose = bounds().min[0]!;
    const cutField = (k: keyof G.GlassCut) => api.num(`gl-cut-${k}`, c.cut?.[k] != null ? shown(c.cut[k]!, 1) : cut ? shown(k === 'from' || k === 'to' ? cut[k] - nose : cut[k], 1) : '', units());
    const angle = api.num('gl-draft', z.draft, '°');
    return `<div class="gs2">${way === 'print' ? 'Did you print some? How did they fit?' : way === 'flat' ? 'Did you cut some? How did they fit?' : 'Did you form one? How did it fit?'}</div><div class="gtri">${answers}</div><div class="hint">${said}</div>
      <div class="gs2">Saved sets</div>${
        naming == null
          ? `<div class="set"><select data-field="gl-set" style="flex:1;width:auto">${set ? '' : '<option value="" selected>Not saved yet</option>'}<option value="usual"${set === 'usual' ? ' selected' : ''}>Usual</option>${sets.map((s) => `<option value="${esc(s.id)}"${s.id === set ? ' selected' : ''}>${esc(s.name)}</option>`).join('')}</select>${set && set !== 'usual' ? btn('set-delete', 'Delete', 'sm ghost') : btn('set-name', 'Save as new', 'sm ghost')}</div>`
          : `<div class="set"><span class="num wide" style="flex:1"><input data-field="gl-name" type="text" maxlength="60" placeholder="A name of your own" value="${esc(naming)}"></span>${btn('set-save', 'Save', 'sm')}</div>`
      }
      ${
        cabin || bucks
          ? `<div class="gs2">Sizes of the buck${bucks ? 's' : ''}</div>${FIGURE}${duo(['Room to the wall', field('room')], ['Edge to glue', field(cabin ? 'glueCabin' : 'glueOne', 1)], ...(cabin && bucks ? ([['Edge, own bucks', field('glueOne', 1)]] as [string, string][]) : []), ['Skirt, height', field('skirt', 1)], ['Skirt, leaning', angle], ['Plate, thick', field('plate', 1)], ['Plate, past the skirt', field('border', 1)], ['Air holes, on top', field('airTop', 1)], ['Air holes, below', field('airBelow', 1)], ['Air holes, in a groove', field('airGroove', 1)], ...(bucks ? ([['Space between bucks', api.num('gl-space', z.space ? shown(z.space, 1) : '', units(), 'any', 'placeholder="auto"')]] as [string, string][]) : []))}<div class="hint">The skirt height, the space between bucks and how thin the sheet gets are first guesses: nobody has tried them yet.</div>${bucks ? `<label class="chk"><input type="checkbox" data-field="gl-joined"${c.loose ? '' : ' checked'}>All bucks on one plate</label>` : ''}${way !== 'buck' ? `${duo(...(way === 'print' ? [sheetSelect()] : []), formerSelect())}${formerFields()}` : ''}`
          : ''
      }
      ${cabin ? `<label class="chk"><input type="checkbox" data-field="gl-fwd"${z.forwardShare <= 1 ? ' checked' : ''}>Bring glass forward into its opening</label>${z.forwardShare <= 1 ? `<div class="set"><span>when this much of it can follow</span>${api.num('gl-forwardShare', Math.round(z.forwardShare * 100), '%')}</div>` : ''}
      <div class="gs2">Where the sheet is cut</div>${duo(['Height, front', cutField('front')], ['Height, back', cutField('rear')], ['Cabin from', cutField('from')], ['Cabin to', cutField('to')])}<div class="hint">The green line on the car. Anvil keeps it below the windows. The cabin is measured from the nose.${c.cut ? ` ${link('uncut', "Use Anvil's own height")}` : ''}</div>` : ''}
      ${used.has('flat') ? `<div class="gs2">Sizes of the flat glass</div>${duo(['Room to the wall', field('gapFlat')], ['Edge to glue', field('glueOne', 1)], ['Templates, thick', field('template', 1)], ['May stay off by', field('flatLimit')])}<div class="hint">A window that curves more than the last size needs another way.</div>` : ''}
      ${used.has('print') ? `<div class="gs2">Sizes of the printed glass</div>${duo(['Room to the wall', field('gapPrint')], ['Rim, wide', field('glueOne', 1)], ...(way === 'print' ? [] : ([['Glass, thick', field('thick')], printSelect()] as [string, string][])), ['Thinnest printable', field('least')])}` : ''}`;
  }

  // ---------------------------------------------------------- the page of one window

  const share = (v: number) => (v > 0.85 ? 'nearly the whole edge' : v > 0.6 ? 'most of the edge' : v > 0.4 ? 'half the edge' : v > 0.29 ? 'a third of the edge' : v > 0.17 ? 'a quarter of the edge' : 'a small part of the edge');
  /** The cut through the lower edge, seen from the front: outside at the left. */
  function sectionPicture(s: G.WayFacts['section'], first: boolean): string {
    const path = (l: Vec2[][]) => l.map((q) => `M${q.map(([x, y]) => `${((3.1 - x) * 11).toFixed(1)} ${((3.4 - y) * 11).toFixed(1)}`).join('L')}Z`).join('');
    return `<svg viewBox="0 0 84 64">${s ? `<path d="${path(s.body)}" fill="#aeb6c1" fill-rule="evenodd"/><path d="${path(s.glass)}" fill="#4f9dee" fill-rule="evenodd"/>` : ''}${first ? '<g font-size="9.500" fill="var(--ink2)"><text x="4" y="11">outside</text><text x="80" y="60" text-anchor="end">inside</text></g>' : ''}</svg>`;
  }
  const CANNOT: Record<string, string> = { 'no-hole': 'The window has no opening yet.', kind: 'Not for glass on the outside.', curved: 'This window curves too much for it.', solid: 'The body is still solid here.', thin: 'It would be too thin to print.' };
  function windowPage(key: GlassKey): string {
    const o = opening(key)!, plan = planNow()!, now = plan[key]!.way, a = isNow('window') ? answer('window', 'window')! : null, cabinNow = G.keysOf(plan, 'cabin');
    const pair = !!o.pair && !!opening(o.pair);
    const text = (w: MadeWay) => {
      const f = a?.ways[w];
      if (!f) return stuck() ? '–' : '…';
      if (!f.can) return CANNOT[f.why ?? ''] ?? 'Not on this window.';
      const d = G.middleOf(f.depth), out = [d == null ? '' : `${f.estimate ? 'About ' : ''}${cap(back(d))}${w === 'flat' && (f.gapMost ?? 0) > 0.1 ? `, and up to ${size(f.gapMost!)} off the wall` : ''}.`];
      if (w === 'cabin') out.push(cabinNow.some((k) => G.idOf(k) !== o.id) ? 'It is one glass with the others.' : `All ${car().openings.filter((x) => x.kind === 'inside').length} windows change with it.`);
      else if (w === 'print') f.through != null && out.push(`You see straight through ${Math.round(f.through * 100)}% of it.`);
      else if ((f.glue?.weak ?? 0) > 0.1) out.push(`Little to glue on along ${share(f.glue!.weak)}.`);
      return out.filter(Boolean).join(' ');
    };
    const order: MadeWay[] = ['buck', 'cabin', 'flat', 'print'];
    return `<button type="button" class="back" data-act="gl" data-v="list"><span style="font-size:16px;line-height:1">‹</span> All windows</button>
      ${api.head('Glass', `<b>${esc(o.name)}${page!.one && pair ? `, ${G.sideOf(key) === 'L' ? 'left' : 'right'}` : ''}.</b> ${pair ? (page!.one ? 'Only this side changes.' : 'Left and right change together.') : ''}`)}
      <div class="gways">${order.map((w, i) => `<button type="button" class="gwy${now === w ? ' on' : ''}" data-act="gl" data-v="way|${w}"${a && !a.ways[w]?.can ? ' disabled' : ''}><span class="d"></span><span><b>${T.WINDOW_WAY_NAMES[w]}</b>${esc(text(w))}</span>${sectionPicture(a?.ways[w]?.section ?? null, i === 0)}</button>`).join('')}</div>
      ${plan[key]!.forced ? `<div class="hint">${esc(T.WHY_WORDS.kind({ code: 'kind' }, about, '').bold)} ${esc(T.WHY_WORDS.kind({ code: 'kind' }, about, '').text)}</div>` : ''}
      <div class="hint">The small pictures cut through the lower edge of this window. Grey is the body, blue is the glass.</div>
      ${problem()}
      ${pair ? `<label class="chk"><input type="checkbox" data-field="gl-one"${page!.one ? ' checked' : ''}>Only this side</label>` : ''}
      ${now === 'none' ? '<div class="hint"><b>No glass in this window.</b> Choose a way to give it glass again.</div>' : btn('way|none', 'No glass in this window', 'sm ghost', ' style="align-self:flex-start"')}
      ${foot(making() ? 'Anvil is making the glass.' : '', btn('list', 'Done', 'primary'))}`;
  }

  // ---------------------------------------------------------- what the buttons do

  function keep(change: (c: GlassChoices) => GlassChoices) {
    const next = G.cleanGlass(change(structuredClone(choices())));
    if (JSON.stringify(next) === JSON.stringify(api.project()!.glass ?? null)) return api.renderPanel();
    api.commit(() => (api.project()!.glass = next), false);
  }
  /** The ways of single windows that say no more than the car's own way are left out. */
  const tidy = (c: GlassChoices): GlassChoices => {
    const way = c.way ?? wayNow()!, usual = G.usualWay(way, c), w = { ...c.windows };
    for (const k of Object.keys(w)) if (!/:[LRC]$/.test(k) && w[k] === usual) delete w[k];
    for (const k of Object.keys(w)) if (/:[LRC]$/.test(k) && w[k] === (w[G.idOf(k)] ?? usual)) delete w[k];
    return G.withWindows(c, w);
  };
  function setWay(key: GlassKey, w: GlassWay, one: boolean) {
    keep((c) => {
      // One glass for the cabin is for them all, unless some have it already.
      if (w === 'cabin' && !G.keysOf(planNow()!, 'cabin').some((k) => G.idOf(k) !== G.idOf(key))) return { ...G.withWindows(c, {}), way: 'buck', per: 'cabin' };
      return tidy(G.setWindowWay(c, key, w, one));
    });
  }
  function setSize(k: keyof GlassSizes, v: number | null) {
    keep((c) => {
      const { [k]: _, ...rest } = c.sizes ?? {};
      // (Set back to what it would be anyway, it follows again.)
      const usual = sizes({ ...c, sizes: k !== 'sheet' && c.sizes?.sheet != null ? { sheet: c.sizes.sheet } : {} })[k];
      return { ...c, sizes: v == null || (k !== 'sheet' && Math.abs(v - usual) < 1e-6) ? rest : { ...rest, [k]: v } };
    });
  }
  // The room as it was before the first answer, and the answer last seen in the project: Undo and Redo take the app's memory along.
  const before: Record<string, number | undefined> = {};
  let fitSeen = 'null';
  function followFit() {
    const now = choices().fit ?? null, is = JSON.stringify(now);
    if (is === fitSeen) return;
    const old = JSON.parse(fitSeen) as GlassChoices['fit'] | null, name = now?.name ?? old!.name, room = { ...memory.room };
    fitSeen = is;
    const v = now ? now.room : before[name];
    if (v == null) delete room[name];
    else room[name] = v;
    fit = null;
    remember({ room });
  }
  function useWay(way: CarWay) {
    remember({ way });
    keep((c) => ({ ...G.withWindows(c, Object.fromEntries(Object.entries(c.windows ?? {}).filter(([, w]) => w === 'none'))), way }));
  }
  const saveSet = async () => {
    const c = choices(), name = naming ?? '';
    try {
      await api.sets.save(name, { sizes: { ...c.sizes, sheet: sizes().sheet }, sheet: G.sheetName(sizes().sheet), former: memory.former, way: wayNow(), per: c.per ?? 'cabin' });
      naming = null;
      if (!c.sizes?.sheet) setSize('sheet', sizes().sheet);
      api.toast(`${name.trim()} is saved.`);
    } catch (e) {
      api.toast((e as Error).message, 'bad');
    }
    api.renderPanel();
  };
  let changing = false;

  const acts: Record<string, (v: string[]) => unknown> = {
    use: ([w]) => {
      changing = false;
      useWay(w as CarWay);
    },
    change: () => {
      changing = true;
      page = null;
      setView('car');
      api.renderPanel();
    },
    unchange: () => {
      changing = false;
      api.renderPanel();
    },
    per: ([p]) => {
      setView('car');
      keep((c) => {
        const { per: _, ...rest } = c;
        // (The windows given a way of their own keep it, but for the ones that only say the other of the two.)
        const windows = Object.fromEntries(Object.entries(c.windows ?? {}).filter(([, w]) => w !== 'cabin' && w !== 'buck'));
        return { ...G.withWindows(rest, windows), way: 'buck', ...(p === 'window' ? { per: 'window' as const } : {}) };
      });
    },
    kept: () => keep((c) => ({ ...c, kept: true })),
    edge: () => api.makeEdge(),
    uneven: () => keep((c) => ({ ...c, uneven: true })),
    off: () => keep((c) => ({ ...c, off: true })),
    on: () => keep(({ off: _, ...c }) => c),
    page: ([key = '']) => {
      const o = opening(key);
      if (!o) return;
      spot = null;
      page = { key, one: G.sidesApart(choices(), o.id) };
      goingPiece = null;
      if (view !== 'car') setView('car');
      lookAt(key);
      api.renderPanel();
      document.querySelector('#panel')!.scrollTop = 0;
    },
    list: () => {
      page = null;
      home();
      api.renderPanel();
    },
    way: ([w]) => page && setWay(page.key, w as GlassWay, page.one),
    ways: ([w, ...keys]) => keep((c) => tidy(keys.reduce((x, k) => G.setWindowWay(x, k, w as GlassWay, false), c))),
    view: ([v]) => (setView(v as Tab), api.renderPanel()),
    piece: ([p]) => ((goingPiece = p ?? null), (at = 0), api.renderPanel(), play()),
    play: () => play(),
    show: (l) => {
      const all = Array.from({ length: Math.floor(l.length / 3) }, (_, i) => l.slice(i * 3, i * 3 + 3).map(Number) as Vec3);
      setView('car');
      hold();
      spot = all.map((p) => ({ at: p, text: 'Here' }));
      // (Several spots: all of them in one look.)
      const mid = [0, 1, 2].map((k) => all.reduce((s, p) => s + p[k]!, 0) / all.length) as Vec3, wide = Math.max(...all.map((p) => Math.hypot(p[0] - mid[0], p[1] - mid[1], p[2] - mid[2])));
      if (wide > 5) viewport.squareOn(mid, [-0.3, -0.5, 1], wide * 1.25);
      else viewport.lookAtSpot(mid, 10);
      api.viewTurned();
      draw();
    },
    showkey: ([key = '']) => {
      setView('car');
      lookAt(key);
      draw();
    },
    known: ([id = '']) => api.goKnown(id),
    fit: ([said = '']) => {
      const z = sizes(), r = G.roomFor(wayNow()!, z.sheet, printIn()), from = z[r.size], to = Math.max(G.ROOM, Math.round((from + (said === 'tight' ? 0.1 : said === 'loose' ? -0.1 : 0)) * 100) / 100), typed = choices().sizes?.[r.size];
      if (said === 'loose' && from <= G.ROOM) return api.toast('There is no room left to take away.');
      fit = { said, name: r.name, was: memory.room[r.name], tried: memory.tried, typed, from, to };
      remember({ room: { ...memory.room, [r.name]: to }, tried: said === 'fits' ? [...new Set([...memory.tried, r.name])] : memory.tried.filter((n) => n !== r.name) });
      if (!(r.name in before)) before[r.name] = fit.was;
      // (What was learned is for every car: a size typed for this one makes way.)
      fitSeen = JSON.stringify({ name: r.name, room: to });
      keep((c) => {
        const { [r.size]: _, ...sizes } = c.sizes ?? {};
        return { ...c, sizes, fit: { name: r.name, room: to } };
      });
    },
    unfit: () => {
      if (!fit) return;
      const f = fit, room = { ...memory.room }, size = G.roomFor(wayNow()!, sizes().sheet, printIn());
      if (f.was == null) delete room[f.name];
      else room[f.name] = f.was;
      fit = null;
      remember({ room, tried: f.tried });
      fitSeen = 'null';
      keep(({ fit: _, ...c }) => (f.typed != null && size.name === f.name ? { ...c, sizes: { ...c.sizes, [size.size]: f.typed } } : c));
    },
    uncut: () => keep(({ cut: _, ...c }) => c),
    'set-name': () => {
      naming = '';
      api.renderPanel();
      document.querySelector<HTMLInputElement>('[data-field="gl-name"]')?.focus();
    },
    'set-save': saveSet,
    'set-delete': async () => {
      const s = api.sets.list().find((x) => x.id === setNow());
      if (!s || !confirm(`Delete the saved set ${s.name}? The sizes on this car stay as they are.`)) return;
      try {
        await api.sets.remove(s.id);
      } catch (e) {
        api.toast((e as Error).message, 'bad');
      }
      api.renderPanel();
    },
    stop: () => {
      stops++;
      halted = true;
      if (taking) unlooked = { token: api.token(), stopped: true, known: api.carKind() != null }, (halted = false);
      api.stop?.();
      // (Between two questions nothing runs: what comes next is what was stopped.)
      if (!taking) void make();
      api.renderPanel();
    },
    notes: () => {
      notes = !notes;
      api.renderPanel();
      if (notes) document.querySelector('#panel')!.scrollTop = 0;
    },
    again: () => {
      failed = null;
      halted = false;
      if (unlooked) (unlooked = null), (taken = -1);
      void make();
      api.renderPanel();
    },
    go: ([to]) => api.go(to as Parameters<GlassPanelApi['go']>[0]),
    windows: () => api.go('windows'),
    master: () => api.go('master'),
    repair: () => api.go('repair'),
    scale: () => api.go('scale'),
    shell: () => api.go('shell'),
    export: () => exportAll(),
  };
  function act(v: string) {
    const [what = '', ...rest] = v.split('|');
    return acts[what]?.(rest);
  }

  /** A field of the panel was changed. */
  function fieldSet(name: string, value: string, checked = false) {
    const v = value.trim() === '' ? NaN : Number(value), mm = fromUnits(v, units()), k = name.slice(3);
    typed = true;
    if (k === 'sheet' && value === 'own') return (typingSheet = true), api.renderPanel();
    if (k === 'sheet' || k === 'sheetOwn') {
      const s = G.sizeIn('sheet', k === 'sheet' ? v : mm);
      if (s == null) return api.toast('Type how thick the sheet is.', 'bad'), api.renderPanel();
      typingSheet = false;
      fit = null;
      remember({ sheet: G.sheetName(s) });
      return setSize('sheet', s);
    }
    if (k === 'former') {
      typingFormer = value === 'own';
      if (!value) remember({ former: null });
      return api.renderPanel();
    }
    if (k === 'formerW' || k === 'formerL') {
      const l = document.querySelector<HTMLInputElement>('[data-field="gl-formerW"]'), r = document.querySelector<HTMLInputElement>('[data-field="gl-formerL"]'), f = [l, r].map((e) => fromUnits(Number(e?.value), units())) as Vec2;
      if (f.every((x) => x >= 20 && x <= 2000)) (typingFormer = false), remember({ former: f.map((x) => Math.round(x * 10) / 10) as Vec2 }), api.renderPanel();
      return;
    }
    if (k === 'print') return (fit = null), remember({ print: value as PrintIn }), api.renderPanel();
    if (k === 'templates') return remember({ templates: value as G.Templates }), keep((c) => ({ ...c, templates: value as G.Templates }));
    if (k === 'joined') return keep(({ loose: _, ...c }) => (checked ? c : { ...c, loose: true }));
    if (k === 'fwd') return setSize('forwardShare', checked ? null : 1.01);
    if (k === 'one') {
      if (!page) return;
      page.one = checked;
      // (Together again: both as this one.)
      if (!checked && G.sidesApart(choices(), G.idOf(page.key))) return setWay(page.key, planNow()![page.key]!.way as GlassWay, false);
      return api.renderPanel();
    }
    if (k === 'name') return void (naming = value);
    if (k === 'set') {
      const s = api.sets.list().find((x) => x.id === value);
      fit = null;
      if (value === 'usual') return keep(({ sizes: _, ...c }) => c);
      if (!s) return;
      remember({ former: s.former, sheet: s.sheet, ...(s.way ? { way: s.way } : {}) });
      return keep((c) => {
        const { per: _, ...rest } = c;
        return { ...rest, sizes: s.sizes, ...(s.way ? { way: s.way } : {}), ...(s.per === 'window' ? { per: 'window' as const } : {}) };
      });
    }
    const cut = /^cut-(front|rear|from|to)$/.exec(k)?.[1] as keyof G.GlassCut | undefined;
    if (cut)
      return keep((c) => {
        const { [cut]: _, ...rest } = c.cut ?? {};
        return { ...c, cut: Number.isFinite(mm) ? { ...rest, [cut]: Math.round(mm * 1000) / 1000 } : rest };
      });
    if (!G.SIZE_NAMES.includes(k as keyof GlassSizes)) return;
    const own = k as keyof GlassSizes;
    if (!Number.isFinite(v)) return setSize(own, null);
    const is = G.sizeIn(own, k === 'draft' ? v : k === 'forwardShare' ? v / 100 : mm);
    if (is == null) {
      const [lo, hi] = G.sizeRange(own), say = (x: number) => (k === 'draft' ? `${x}°` : k === 'forwardShare' ? `${Math.round(Math.min(1, x) * 100)}%` : size(x, 2));
      return api.toast(`That size has to be ${say(lo)} to ${say(hi)}.`, 'bad'), api.renderPanel();
    }
    setSize(own, is);
  }

  // ---------------------------------------------------------- saving the files

  async function exportAll(): Promise<void> {
    const p = api.project();
    if (!p || choices().off) return;
    if (!glassReady()) {
      if (!wayNow()) return api.toast('Open Glass first, and choose how to make it.');
      api.toast('Anvil is still making the glass. It is saved when it is ready.');
      failed = null;
      halted = false;
      await makeAll(p);
      if (api.project() !== p) return;
      if (stopped()) return api.toast('Stopped: no glass was saved.');
      if (!glassReady()) return api.toast((failed as { why: string } | null)?.why ?? 'The glass was not saved: it is not made yet.', 'bad');
    }
    const files: [string, Uint8Array | Mesh, string][] = [], stl = 'model/stl', plan = planNow()!;
    const sheets = (id: string, name: string) => {
      const l = isNow(id) ? answer(id, 'layout')!.meshes : [];
      // (What is too large for the sheet or the bed comes as a file of its own.)
      l.forEach((m, i) => files.push([l.length > 1 ? `${name} ${i + 1}.stl` : `${name}.stl`, m, stl]));
    };
    const cabin = answer('cabin', 'cabin');
    if (G.keysOf(plan, 'cabin').length && cabin?.made) for (const m of cabin.meshes) if (m.what === 'print') files.push(['glass buck.stl', m, stl]);
    if (piecesOf('buck').length) sheets('bucks', 'glass bucks');
    if (piecesOf('flat').length) {
      if (templates() !== 'paper') sheets('templates', 'glass templates');
      if (templates() !== 'print' && isNow('paper')) files.push(['glass templates.pdf', glassPDF(answer('paper', 'layout')!.sheets, `${p.name}: glass templates`), 'application/pdf']);
    }
    if (piecesOf('print').length) sheets('pieces', 'clear glass');
    if (!files.length) return api.toast('There is no glass to export yet.', 'bad');
    // (One save window at a time; closed without saving, the rest is not asked for.)
    const done: string[] = [];
    for (const [name, data, type] of files) {
      const f = await api.save(name, data, type);
      if (f.state !== 'saved') break;
      done.push(f.name);
    }
    if (!done.length || api.project() !== p) return;
    notes = true;
    api.toast(`${done.length === 1 ? 'Saved' : `${done.length} files saved`}: ${done.join(', ')}.${active ? '' : ' How to print it: see Glass.'}`);
    if (!active) return;
    api.renderPanel();
    document.querySelector('#panel')!.scrollTop = 0;
  }

  // ---------------------------------------------------------- on the car

  const host = viewport.canvas.parentElement!;
  const layer = document.createElement('div');
  layer.id = 'glassview';
  layer.hidden = true;
  layer.innerHTML = '<svg></svg><div class="names"></div><div class="say" hidden></div><div class="gviews" hidden></div><div class="key" hidden></div><div class="cards" hidden></div>';
  host.append(layer);
  const [svg, tags, sayBox, barBox, keyBox, cards] = ['svg', '.names', '.say', '.gviews', '.key', '.cards'].map((q) => layer.querySelector<HTMLElement>(q)!) as [HTMLElement, HTMLElement, HTMLElement, HTMLElement, HTMLElement, HTMLElement];
  let marks: Mark[] = [],
    standing: ReturnType<Viewport['standing']> | null = null,
    shownNow = '',
    playing = 0,
    cutNow: SectionCut | null = null;

  const hold = () => void (standing ??= viewport.standing());
  function home() {
    spot = null;
    if (!standing) return;
    viewport.goBack(standing);
    standing = null;
    api.viewTurned(true);
  }
  function lookAt(key: GlassKey) {
    const w = answer('car', 'car')?.windows.find((x) => x.key === key), o = opening(key);
    if (!o) return;
    hold();
    const middle = w?.middle ?? ([0, 1, 2].map((k) => o.points.reduce((s, p) => s + p[k]!, 0) / o.points.length) as Vec3), n = w?.normal ?? o.normal, wide = w ? Math.max(...w.size) : 25;
    // (A little from the front and from above, so the shape of the car still shows.)
    viewport.squareOn(middle, Math.abs(n[1]) > 0.5 ? [n[0] - 0.45, n[1], n[2] + 0.35] : [n[0] * 1.2, n[1] - 0.45, n[2] + 0.1], wide * 0.9);
    api.viewTurned();
    if (page?.key !== key) spot = [{ at: middle, text: o.name }];
  }
  function setView(v: Tab) {
    if (v === view) return;
    cancelAnimationFrame(playing);
    if (v === 'car') home();
    else hold();
    spot = null;
    view = v;
    at = 1;
    shownNow = '';
    turn = v !== 'car';
  }
  // The view is still to be turned to what is shown (its shapes come first).
  let turn = false;

  const paths = () => [...(isNow('goes') ? answer('goes', 'goes')!.pieces : []), ...(isNow('goesPrint') ? answer('goesPrint', 'goes')!.pieces : [])];
  const goingNow = () => {
    const l = paths();
    return l.find((p) => p.piece === goingPiece) ?? l.find((p) => p.how === 'no') ?? l.find((p) => p.how !== 'straight') ?? l[0] ?? null;
  };
  const poseAt = (p: G.GoesPiece) => p.path[Math.round(at * (p.path.length - 1))] ?? HERE;
  function play() {
    const p = goingNow();
    if (!p) return;
    cancelAnimationFrame(playing);
    const from = performance.now();
    const go = (t: number) => {
      at = Math.min(1, Math.max(0, (t - from) / 2500));
      slide(p);
      if (at < 1 && view === 'going' && active) playing = requestAnimationFrame(go);
    };
    playing = requestAnimationFrame(go);
  }
  function slide(p: G.GoesPiece) {
    viewport.poseGlass(p.piece, poseAt(p));
    const s = barBox.querySelector<HTMLInputElement>('input[type="range"]');
    if (s) s.value = String(Math.round(at * 100));
    goingMarks(p);
  }
  barBox.addEventListener('input', (e) => {
    const p = goingNow(), el = e.target as HTMLInputElement;
    if (el.type !== 'range' || !p) return;
    cancelAnimationFrame(playing);
    at = Number(el.value) / 100;
    slide(p);
  });
  barBox.addEventListener('change', (e) => {
    const el = e.target as HTMLSelectElement;
    if (el.tagName === 'SELECT') act(`piece|${el.value}`);
  });

  const meshesOf = (id: string, what: GlassMeshPart['what']) => ((got.get(id)?.value as { meshes?: GlassMeshPart[] } | undefined)?.meshes ?? []).filter((m) => m.what === what && m.indices.length);
  /** The glass in place, of the windows as planned now; old: from before the last change. */
  function glassParts(): { mesh: GlassMeshPart; old: boolean }[] {
    const plan = planNow();
    // (A changed car: nothing old stays in it.)
    if (!plan || api.busy() || !isNow('car')) return [];
    return (['cabin', 'buck', 'flat', 'print'] as const).flatMap((w) => {
      const keys = G.keysOf(plan, w), old = !isNow(w);
      return keys.length ? meshesOf(w, 'glass').filter((m) => w === 'cabin' || keys.includes(G.readPiece(m.piece).key)).map((mesh) => ({ mesh, old })) : [];
    });
  }

  const open = () => active && !!api.result() && !choices().off && !!wayNow() && !changing && car().openings.length > 0;
  function draw() {
    if (!active) return;
    // (The look for the windows shows here, with its Stop: not on the busy bar as well.)
    host.classList.toggle('glass-looks', !!api.project() && searching());
    const first = !choices().off && (car().openings.length > 0 || (!!api.project() && looking())) && (!wayNow() || changing);
    cards.hidden = !first;
    host.classList.toggle('glass-cards', first);
    if (first) cards.innerHTML = T.FIRST.map((c) => {
      const can = canLine(c.way);
      return `<div class="gopt"><figure>${glassCard(c.way)}</figure><div class="t"><h4>${picture(c.way)}${T.WAY_NAMES[c.way]}</h4><p><b>You need</b> ${c.need}</p><p><b>You print</b> ${c.print}</p><p class="car">${can ? `${api.icon(can.ok ? 'check' : 'warn').replace('class="ico', `class="ico ${can.ok ? 'ok' : 'wa'}`)}<span>${can.html}</span>` : `<span>${stuck() ? '' : 'Looking at this car…'}</span>`}</p><button type="button" class="btn" data-act="gl" data-v="use|${c.way}">Make it this way</button></div></div>`;
    }).join('');
    marks = [];
    const l = say();
    const showing = open();
    if (!showing) view = 'car';
    if (view === 'going' && !paths().length && !making()) view = 'car';
    keyBox.hidden = true;
    barBox.hidden = !showing || !!page;
    // (With the bar at the foot, what is said stands above it.)
    sayBox.hidden = !l || first;
    sayBox.classList.toggle('up', !barBox.hidden);
    if (l) sayBox.innerHTML = `${api.icon(l.icon)}<span><b>${esc(l.bold)}</b> ${esc(l.text)}</span>`;
    if (showing) drawBar();
    const items: GlassItem[] = [], lines: PaneItem[] = [];
    let alone = false, cut: SectionCut | null = null;
    if (showing && view === 'car') carView(items, lines);
    else if (showing && view === 'going') cut = goingView(items, lines);
    else if (showing) (alone = true), printView(items, lines);
    const key = JSON.stringify([view, alone, items.map((i) => [i.key, idOf(i.mesh), i.opacity, i.pose ? 1 : 0, view === 'print' ? i.pose : 0])]);
    // (A new body in view comes with all of it showing.)
    if (key + api.token() !== shownNow) viewport.setGlass(items, alone), (shownNow = key + api.token());
    viewport.showPanes(lines);
    if (JSON.stringify(cut) !== JSON.stringify(cutNow)) (cutNow = cut), api.section();
    if (turn && items.length) turn = false, turnTo();
    viewport.render();
  }
  const numbers = new WeakMap<object, number>();
  let counted = 0;
  const idOf = (m: object) => numbers.get(m) ?? (numbers.set(m, ++counted), counted);

  function turnTo() {
    const c = bounds(), middle = c.min.map((v, k) => v + c.size[k]! / 2) as Vec3;
    if (view === 'going') {
      const right = keepsLeft(goingNow());
      viewport.squareOn([middle[0], 0, c.min[2]! + c.size[2]! * 0.35], [-0.75, right ? 1.25 : -1.25, 0.42], c.size[0]! * 0.4);
    } else viewport.frameGlass(meshesOf('bucks', 'print').length || !G.keysOf(planNow()!, 'cabin').length ? [-0.12, -1, 1.3] : [-0.9, -1.25, 0.75]);
    api.viewTurned();
  }

  function say(): { bold: string; text: string; icon: string } | null {
    if (choices().off) return { bold: 'No glass on this car.', text: '', icon: 'check' };
    if (!car().openings.length) return api.carKind() === 'opencar' ? { bold: 'Open car.', text: 'It has no windows to fill.', icon: 'check' } : looking() ? null : { ...(unseen() ?? { bold: 'All windows are closed.', text: 'There is nothing to make glass for.' }), icon: 'window' };
    if ((making() || api.busy()) && wayNow()) return fit ? { bold: 'Making the new glass,', text: `with ${size(fit.to)} room to the wall.`, icon: 'buck' } : { bold: 'Making the glass…', text: '', icon: 'buck' };
    if (page) return { bold: 'Click another window', text: 'to see how its glass is made.', icon: 'look' };
    if (view === 'print' && piecesOf('flat').length && !G.keysOf(planNow()!, 'cabin').length && !piecesOf('buck').length) return { bold: 'Cut the sheet round each template,', text: 'then bend it into its window.', icon: 'window' };
    return null;
  }
  function drawBar() {
    const plan = planNow()!, ways = [...new Set(Object.values(plan).map((p) => p.way))].filter((w): w is MadeWay => w !== 'ask' && w !== 'none'), l = paths(), p = goingNow();
    const tabs: [Tab, string][] = [['car', 'In the car'], ...(l.length ? ([['going', 'Going in']] as [Tab, string][]) : []), ...(ways.length ? ([['print', ways.length === 1 ? TABS[ways[0]!] : 'What you print']] as [Tab, string][]) : [])];
    const pick = l.length > 1 && p ? `<select aria-label="Which glass">${l.map((x) => `<option value="${esc(x.piece)}"${x === p ? ' selected' : ''}>${esc(pieceName(x.piece))}</option>`).join('')}</select>` : '';
    const html = `<div class="seg">${tabs.map(([v, n]) => `<button type="button" data-act="gl" data-v="view|${v}" class="${view === v ? 'on' : ''}">${n}</button>`).join('')}</div>${view === 'going' && p ? `<i class="v"></i>${pick}<button type="button" class="play" data-act="gl" data-v="play" title="Show it going in"><svg width="11" height="12" viewBox="0 0 11 12"><path d="M1 0l10 6L1 12z" fill="#07172c"/></svg></button><span>below</span><input type="range" min="0" max="100" value="${Math.round(at * 100)}" aria-label="On its way in"><span>${p.how === 'no' ? 'where it stops' : 'in place'}</span>` : ''}`;
    barBox.classList.toggle('only', view !== 'going');
    if (barBox.dataset.is !== html) (barBox.innerHTML = html), (barBox.dataset.is = html);
  }
  function pieceName(piece: GlassPiece): string {
    const { key } = G.readPiece(piece), side = key && G.sideOf(key);
    return key ? `${opening(key)?.name ?? 'Window'}${side === 'L' ? ', left' : side === 'R' ? ', right' : ''}` : 'The cabin glass';
  }

  function carView(items: GlassItem[], lines: PaneItem[]) {
    const plan = planNow()!, parts = glassParts(), a = answer('car', 'car'), deep = offer(), current = page?.key;
    for (const { mesh, old } of parts) items.push({ key: mesh.piece, mesh, color: mesh.piece.startsWith('print') ? CLEAR : GLASS, opacity: old ? 0.22 : page && G.readPiece(mesh.piece).key !== current && mesh.piece !== 'cabin' ? 0.3 : 0.45, pick: true });
    // (All the glass together: the names stand round it.)
    const spots = car().openings.flatMap((o) => o.points), whole = [Math.min, Math.max].map((f) => [0, 1, 2].map((k) => spots.reduce((v, p) => f(v, p[k]!), spots[0]![k]!))) as [Vec3, Vec3];
    const yellow = new Set<string>(), { says } = told(), stretch = (l: Vec3[][] | undefined, color = YELLOW) => l?.length && lines.push({ key: '', lines: l, open: true, wide: page ? 6 : 4, color, opacity: 0 });
    for (const o of api.busy() ? [] : car().openings) {
      const w = a?.windows.find((x) => x.key === o.key), way = plan[o.key]!.way, chosen = o.key === current || (!!current && !page!.one && G.idOf(current) === o.id);
      if (chosen) lines.push({ key: '', lines: [w?.line?.length ? w.line : o.points], color: 0xffffff, opacity: 0 });
      else if (way === 'ask' || way === 'none') lines.push({ key: '', lines: [w?.line?.length ? w.line : o.points], color: way === 'ask' ? YELLOW : 0x9aa4b0, opacity: 0, dashed: true });
      const p = way === 'buck' || way === 'flat' || way === 'print' ? singles(way).find((x) => x.key === o.key) : null;
      if (p && isNow(way)) {
        if (p.glue && p.glue.weak > 0.1 && (chosen || !page)) {
          stretch(p.glue.lines);
          yellow.add('Little to glue on');
          const long = p.glue.lines.reduce<Vec3[]>((x, l) => (l.length > x.length ? l : x), []);
          if (o.key === current && long.length) marks.push({ at: long[Math.floor(long.length / 2)]!, text: `Under ${size(sizes().glueWarn, 0)} to glue on here`, cls: 'amber', off: [-150, 90] });
        }
        if (way === 'flat' && (p as G.FlatPiece).gap?.lines.length && (chosen || !page)) stretch((p as G.FlatPiece).gap.lines), yellow.add(`Over ${size(0.5)} off the wall`);
      }
      if (way === 'ask') stretch(singles('flat').find((x) => x.key === o.key)?.why?.lines);
      const d = depthOf(o.key), busy = making() && (way === 'ask' || way === 'none' || !isNow(way));
      const small = page && !chosen ? '' : way === 'none' ? 'no glass' : way === 'ask' ? 'will not follow' : busy ? '' : way === 'print' && wayNow() === 'print' && !page ? p?.made ? `${Math.round((p as G.PrintPiece).through * 100)}% clear` : 'too thin' : d == null ? '' : back(d);
      marks.push({ at: w?.middle ?? (o.points[0] as Vec3), text: o.name, small, normal: w?.normal ?? o.normal, cls: chosen ? 'pick' : way === 'ask' || deep?.keys.includes(o.key) || says.some((s) => s.tone !== 'note' && s.tone !== 'ok' && s.keys?.includes(o.key)) ? 'amber' : '', ...(page ? {} : { beside: whole }) });
    }
    keyBox.innerHTML = `<i></i>${esc([...yellow].join(', or ').replace(/or ([A-Z])/, (_, c) => `or ${c.toLowerCase()}`))}`;
    keyBox.hidden = !yellow.size || !!page;
    // The green line, while where the sheet is cut is on the panel.
    const cut = isNow('cabin') && answer('cabin', 'cabin')!.made ? answer('cabin', 'cabin')!.cut : null;
    if (cut?.line.length && document.querySelector('#panel .sec.open [data-field="gl-cut-front"]')) {
      lines.push({ key: '', lines: [cut.line], color: GREEN, opacity: 0 });
      stretch(cut.levelAt);
      const left = cut.line.filter((p) => p[1] < 0), m = left[Math.floor(left.length / 2)];
      if (m) marks.push({ at: m, text: 'The sheet is cut at this height', off: [30, 90] });
    }
    for (const s of spot ?? []) marks.push({ at: s.at, text: s.text, cls: 'amber', off: [40, -60] });
  }

  const tightest = (p: G.GoesPiece) => p.places.reduce((x, y) => (Math.abs(y.in) > Math.abs(x.in) ? y : x), p.places[0]!);
  // The half of the car that stays: the side the glass is on, or where it is tight, seen from the other.
  const keepsLeft = (p: G.GoesPiece | null) => {
    const side = p ? G.sideOf(G.readPiece(p.piece).key) : 'C';
    if (!p || side === 'R') return false;
    return side === 'L' || (p.blocker?.at ?? tightest(p)?.at ?? [0, 0])[1]! < 0;
  };
  function goingView(items: GlassItem[], lines: PaneItem[]): SectionCut | null {
    const p = goingNow();
    if (!p) return null;
    const mesh = glassParts().find((x) => x.mesh.piece === p.piece)?.mesh;
    if (mesh) items.push({ key: p.piece, mesh, color: GLASS, opacity: 0.5, pose: poseAt(p) });
    goingMarks(p);
    // What is in the way, in yellow: rings round it.
    const known = p.blocker?.id ? api.known().find((k) => k.id === p.blocker!.id) : null;
    if (known?.what === 'post') {
      const low = known.at[2], high = Math.max(low + 4, p.blocker!.at[2] + 2), ring = (z: number) => Array.from({ length: 40 }, (_, i): Vec3 => [known.at[0] + (known.r + 0.3) * Math.cos((i * Math.PI) / 20), known.at[1] + (known.r + 0.3) * Math.sin((i * Math.PI) / 20), z]);
      lines.push({ key: '', lines: Array.from({ length: 6 }, (_, i) => ring(low + ((high - low) * i) / 5)), color: YELLOW, opacity: 0, wide: 4 });
    }
    return { axis: 'y', at: 0, flip: !keepsLeft(p), plain: true };
  }
  function goingMarks(p: G.GoesPiece) {
    const b = bounds();
    marks = [{ at: [b.min[0]! + b.size[0]! * 0.62, 0, b.min[2]! + b.size[2]!], text: 'The car is cut open here, so you can look in', off: [-30, -46] }];
    if (p.how === 'no') {
      const known = p.blocker?.id && api.known().find((k) => k.id === p.blocker!.id);
      if (p.blocker) marks.push({ at: p.blocker.at, text: known ? `${known.name} goes through the glass` : 'The glass stops here', small: p.blocker.kind === 'bottom' ? 'the underside is closed' : known ? `${known.what === 'post' ? `${size(known.r * 2)} round, ` : ''}${api.place(known.at)}` : api.place(p.blocker.at), cls: known ? 'amber' : 'red', off: [90, 80] });
    } else if (p.how === 'bend' && p.places.length) {
      const far = tightest(p), both = new Set(p.places.map((q) => q.side)).size > 1;
      marks.push({ at: far.at, text: 'Bend this edge in a little', small: `${both ? 'on both sides, ' : ''}${size(p.bend)} narrower here`, cls: 'amber', off: [110, 80] });
    }
    viewport.render();
  }

  function printView(items: GlassItem[], lines: PaneItem[]) {
    const plan = planNow()!, z0 = bounds().min[2]!;
    let from = 0;
    const box = (m: Mesh) => {
      const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
      for (let i = 0; i < m.positions.length; i += 3) for (let k = 0; k < 3; k++) (lo[k] = Math.min(lo[k]!, m.positions[i + k]!)), (hi[k] = Math.max(hi[k]!, m.positions[i + k]!));
      return { lo, hi };
    };
    if (G.keysOf(plan, 'cabin').length) {
      const buck = meshesOf('cabin', 'buck')[0] ?? meshesOf('cabin', 'print')[0], glass = meshesOf('cabin', 'glass')[0], a = answer('cabin', 'cabin'), old = !isNow('cabin');
      if (buck) {
        const b = box(buck), low = z0 - b.lo[2]!, up = low + (b.hi[2]! - b.lo[2]!) * 0.85, set = (p: Vec3): Vec3 => [p[0], p[1], p[2] + low];
        items.push({ key: 'buck', mesh: buck, color: BUCK, opacity: 1, pose: moved([0, 0, low]) });
        if (glass && glass !== buck) items.push({ key: 'glass', mesh: glass, color: GLASS, opacity: old ? 0.25 : 0.5, pose: moved([0, 0, up]) });
        if (a?.cut?.line.length) {
          const near = a.cut.line.filter((p) => p[1] < 0), m = near[Math.floor(near.length / 2)];
          if (m) marks.push({ at: set(m), text: 'Cut the sheet along this step', off: [120, 80] });
        }
        const x = (b.lo[0]! + b.hi[0]!) / 2;
        marks.push({ at: [x, 0, b.hi[2]! + up], text: 'The glass, lifted off the buck', off: [-150, -40] }, { at: [b.lo[0]! + (b.hi[0]! - b.lo[0]!) * 0.1, b.lo[1]!, z0 + 2], text: 'The buck you print', off: [-90, 60] });
        from = b.hi[0]! + 15;
      }
    }
    for (const [id, w, color] of [['bucks', 'buck', BUCK], ['templates', 'flat', PAPER], ['pieces', 'print', CLEAR]] as const) {
      if (!G.keysOf(plan, w).length) continue;
      const a = answer(id, 'layout');
      a?.meshes.forEach((m, i) => {
        const s = a.sheets[i], b = box(m), wide = w === 'buck' && memory.former && s ? Math.max(s.size[0], b.hi[0]! - b.lo[0]!) : b.hi[0]! - b.lo[0]!, x = items.length ? from + wide / 2 : 0, mid = (b.lo[0]! + b.hi[0]!) / 2, by: Vec3 = [x - (w === 'buck' && memory.former ? 0 : mid), 0, z0 - b.lo[2]!];
        items.push({ key: `${id}${i}`, mesh: m, color, opacity: w === 'print' ? 0.62 : 1, pose: moved(by) });
        from = x + wide / 2 + 15;
        const high = b.hi[2]! - b.lo[2]!;
        for (const it of s?.items ?? []) marks.push({ at: [it.at[0] + by[0], it.at[1], z0 + high * 0.6], text: opening(G.readPiece(it.piece).key)?.name ?? '', small: [{ L: 'left', R: 'right', C: '' }[G.sideOf(G.readPiece(it.piece).key)], opening(G.readPiece(it.piece).key)?.label].filter(Boolean).join(', '), beside: [[b.lo[0]! + by[0], b.lo[1]!, z0], [b.hi[0]! + by[0], b.hi[1]!, z0 + high]] });
        if (w === 'buck' && memory.former && s) {
          const [p, q] = [s.size[0] / 2, s.size[1] / 2];
          lines.push({ key: '', lines: [[[by[0] - p, -q, z0], [by[0] + p, -q, z0], [by[0] + p, q, z0], [by[0] - p, q, z0]]], color: GLASS, opacity: 0, dashed: true });
          if (i === 0) marks.push({ at: [by[0] - p * 0.5, -q, z0], text: `Your vacuum former, ${across(memory.former)}`, off: [0, 18] });
        }
      });
    }
  }

  // Where things are on the view now; done again each time the view is drawn.
  const at2 = (p: Vec3): Vec2 => {
    const s = viewport.screenOf(p), r = viewport.canvas.getBoundingClientRect();
    return [s.x - r.left, s.y - r.top];
  };
  function frame() {
    if (!active) return;
    const r0 = host.getBoundingClientRect(), wide = host.clientWidth, high = host.clientHeight;
    const boxes = [...host.querySelectorAll('.float, .strip'), barBox, sayBox, keyBox].map((b) => b.getBoundingClientRect()).filter((b) => b.width > 0).map((b) => ({ x0: b.left - r0.left - 4, x1: b.right - r0.left + 4, y0: b.top - r0.top - 4, y1: b.bottom - r0.top + 4 }));
    let html = '', art = '';
    // (What was asked for, and what is wrong, get their place first.)
    for (const m of [...marks].sort((a, b) => Number(!!b.cls) - Number(!!a.cls))) {
      if (!m.text || (m.normal && !viewport.sees(m.at, m.normal))) continue;
      const [x, y] = at2(m.at);
      if (x < -20 || y < 0 || x > wide + 20 || y > high) continue;
      const half = Math.max(m.text.length * 6.2, (m.small?.length ?? 0) * 5.6) / 2 + 10, tall = m.small ? 19 : 12, [ox, oy] = m.off ?? [0, 0];
      const nx0 = Math.min(Math.max(x + ox, half + 66), wide - half - 8);
      const tries: { nx: number; ny: number; led: boolean }[] = [];
      if (m.beside) {
        // Just past the outline of what it names: above, below, left or right, whichever is nearest and free.
        const [lo, hi] = m.beside, c = Array.from({ length: 8 }, (_, i) => at2([i & 1 ? hi[0] : lo[0], i & 2 ? hi[1] : lo[1], i & 4 ? hi[2] : lo[2]])), xs = c.map((q) => q[0]), ys = c.map((q) => q[1]);
        const l = Math.min(...xs) - half - 12, r = Math.max(...xs) + half + 12, t = Math.min(...ys) - tall - 12, d = Math.max(...ys) + tall + 12;
        for (const s of [0, 60, -60, 130, -130, 200, -200]) tries.push({ nx: x + s, ny: t, led: true }, { nx: x + s, ny: d, led: true });
        for (const s of [0, 34, -34, 68, -68]) tries.push({ nx: l, ny: y + s, led: true }, { nx: r, ny: y + s, led: true });
        tries.sort((p, q) => Math.hypot(p.nx - x, p.ny - y) - Math.hypot(q.nx - x, q.ny - y));
        for (let i = tries.length; i--; ) if (tries[i]!.nx < half + 66 || tries[i]!.nx > wide - half - 8 || tries[i]!.ny < tall + 4 || tries[i]!.ny > high - tall - 4) tries.splice(i, 1);
      }
      for (const dy of [0, 14, -14, 28, -28, 44, -44]) tries.push({ nx: nx0, ny: Math.min(Math.max(y + oy, tall + 4), high - tall - 4) + dy, led: !!m.off });
      for (const { nx, ny, led } of tries) {
        const box = { x0: nx - half, x1: nx + half, y0: ny - tall, y1: ny + tall };
        if (box.y0 < 0 || box.y1 > high || boxes.some((b) => box.x0 < b.x1 && box.x1 > b.x0 && box.y0 < b.y1 && box.y1 > b.y0)) continue;
        boxes.push(box);
        if (led) art += `<path d="M${x.toFixed(1)} ${y.toFixed(1)}L${nx.toFixed(1)} ${ny.toFixed(1)}" stroke="#fff" stroke-opacity=".75" stroke-width="1.5"/><circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="3.5" fill="#fff"/>`;
        html += `<div class="nm ${m.cls ?? ''}" style="left:${nx.toFixed(1)}px;top:${ny.toFixed(1)}px">${esc(m.text)}${m.small ? `<small>${esc(m.small)}</small>` : ''}</div>`;
        break;
      }
    }
    svg.innerHTML = art;
    tags.innerHTML = html;
  }
  viewport.onDrawn.push(frame);

  // A click on glass, or through a window without it, opens its page.
  let press: Vec2 | null = null;
  const ready = () => open() && view === 'car' && !api.busy() && api.looking();
  viewport.canvas.addEventListener('pointerdown', (e) => void (press = e.button === 0 && ready() ? [e.clientX, e.clientY] : null), true);
  viewport.canvas.addEventListener('pointerup', (e) => {
    const from = press;
    press = null;
    if (!from || !ready() || Math.hypot(e.clientX - from[0], e.clientY - from[1]) > 4) return;
    const hit = viewport.pickGlass(e), piece = hit && G.readPiece(hit.key);
    const near = (p: Vec3) => answer('car', 'car')?.windows.reduce<{ key: string; d: number } | null>((b, w) => {
      const d = Math.hypot(...w.middle.map((v, k) => v - p[k]!));
      return !b || d < b.d ? { key: w.key, d } : b;
    }, null)?.key;
    const key = piece ? piece.key || near(hit!.at) : null;
    if (key) return void act(`page|${key}`);
    // (A window without glass: the one whose outline the click falls in.)
    const r = viewport.canvas.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top;
    const inOutline = car().openings.find((o) => {
      const w = answer('car', 'car')?.windows.find((q) => q.key === o.key);
      if (!w || !viewport.sees(w.middle, w.normal)) return false;
      const l = o.points.map(at2);
      return l.reduce((is, a, i) => {
        const b = l[(i + 1) % l.length]!;
        return a[1] > y !== b[1] > y && x < ((b[0] - a[0]) * (y - a[1])) / (b[1] - a[1]) + a[0] ? !is : is;
      }, false);
    });
    if (inOutline) act(`page|${inOutline.key}`);
  });

  // ---------------------------------------------------------- open and closed

  /** The panel was drawn again: on is whether it is the Glass panel. */
  function sync(on: boolean) {
    if (!on) {
      if (!active) return;
      active = changing = false;
      layer.hidden = true;
      host.classList.remove('glass-cards', 'glass-looks');
      cancelAnimationFrame(playing);
      view = 'car';
      page = spot = null;
      marks = [];
      shownNow = '';
      viewport.setGlass(null);
      viewport.showPanes(null);
      home();
      if (cutNow) (cutNow = null), api.section();
      return;
    }
    active = true;
    layer.hidden = false;
    followFit();
    hear();
    if (api.result() && !api.busy() && !choices().off) {
      // A model that came with its windows open has no Windows step yet: they are taken once for each body.
      if (!step() && taken !== api.token() && !taking) {
        const token = (taken = api.token());
        taking = true;
        void api
          .takeWindows()
          .then((looked) => {
            // (Asked for again already, or the panel is closed: it looks again when it opens.)
            if (looked !== false || unlooked || taken !== token) return;
            if (active) unlooked = { token: api.token(), stopped: false, known: api.carKind() != null };
            else taken = -1;
          })
          .finally(() => {
            taking = false;
            if (active && api.project()) api.renderPanel();
          });
      }
      if (making() || checking()) soon(typed ? 400 : 0);
    }
    typed = false;
    draw();
  }

  return {
    panel,
    sync,
    act,
    field: fieldSet,
    exportAll,
    /** The cut through the car this panel shows. */
    section: () => (active ? cutNow : null),
    get open() {
      return active;
    },
    /** Can Export save glass now? */
    get made() {
      return glassReady() && !!wayNow() && told().made > 0;
    },
    /** What it is doing, for checks from outside. */
    state: () => ({ active, view, page: page?.key ?? null, making: making() || checking() || (active && !!api.project() && looking()), doing, failed: failed?.why ?? null, choices: api.project() ? choices() : null, answers: Object.fromEntries([...got].map(([k, v]) => [k, { ms: (v.value as { ms?: number }).ms, reused: (v.value as { reused?: string[] }).reused, now: isNow(k) }])) }),
    /** Another body was opened. */
    reset() {
      got.clear();
      answers++;
      fitSeen = JSON.stringify(api.project()?.glass?.fit ?? null);
      failed = unlooked = fit = page = spot = madeOn = standing = goingPiece = naming = null;
      typingFormer = typingSheet = changing = halted = notes = false;
      had = null;
      view = 'car';
      taken = -1;
      shownNow = '';
    },
    /** The same as sheet, made first when it is not (any more). */
    async sheetMade(): Promise<GlassOnSheet | null> {
      const p = api.project();
      if (sheeting) throw Error('The build sheet follows as soon as the glass is ready.');
      if (p && wayNow() && making()) {
        api.toast('Anvil is making the glass. The build sheet follows when it is ready.');
        sheeting = true;
        try {
          await makeAll(p);
        } finally {
          sheeting = false;
        }
      }
      return api.project() === p ? this.sheet() : null;
    },
    /** The glass for the build sheet, as far as it is made; null when there is none, or no way was chosen. */
    sheet(): GlassOnSheet | null {
      const plan = api.project() && api.result() && !choices().off ? planNow() : null;
      if (!plan || !car().openings.length) return null;
      const z = sizes();
      const lines = car().openings.map((o): GlassLine => {
        const way = plan[o.key]!.way, known = way === 'none' || way === 'ask' || !isNow(way) ? undefined : way === 'cabin' ? answer('cabin', 'cabin')!.made : singles(way).find((p) => p.key === o.key)?.made;
        return { key: o.key, way, label: o.label, thick: way === 'none' || way === 'ask' ? null : way === 'print' ? z.thick : z.sheet, ...(known === undefined ? {} : { made: known }) };
      });
      const n = (w: MadeWay) => lines.filter((l) => l.way === w && l.made !== false).length, lay = isNow('pieces') ? answer('pieces', 'layout')! : null;
      const beds = (lay?.meshes ?? []).flatMap((m, i) => {
        const items = lay!.sheets[i]?.items ?? [], shapes = roundOf(m), all = shapes.flat();
        if (!items.length || !all.length) return [];
        const [x0, x1, y0, y1] = [Math.min(...all.map((q) => q[0])), Math.max(...all.map((q) => q[0])), Math.min(...all.map((q) => q[1])), Math.max(...all.map((q) => q[1]))];
        const put = (q: Vec2): Vec2 => [q[0] - (x0 + x1) / 2, q[1] - (y0 + y1) / 2], middle = (l: Vec2[]) => [0, 1].map((k) => (Math.min(...l.map((q) => q[k]!)) + Math.max(...l.map((q) => q[k]!))) / 2);
        // (The piece round its spot: the one whose middle lies nearest.)
        const near = (at: readonly number[]) => shapes.reduce((a, b) => (Math.hypot(middle(b)[0]! - at[0]!, middle(b)[1]! - at[1]!) < Math.hypot(middle(a)[0]! - at[0]!, middle(a)[1]! - at[1]!) ? b : a));
        return [{ size: [x1 - x0 + 8, y1 - y0 + 8] as Vec2, at: items.map((it) => ({ label: opening(G.readPiece(it.piece).key)?.label ?? '', at: put([it.at[0], it.at[1]]), shape: near(it.at).map(put) })) }];
      });
      return { lines, beds, notes: T.printNotes({ cabin: Math.min(1, n('cabin')), buck: n('buck'), flat: n('flat'), print: n('print') }, templates(), printIn(), beds.length ? 'sheet' : 'view') };
    },
    /** The row of Final check. */
    finalRow(): { state: 'ok' | 'warn' | 'bad'; text: string; label?: string } | null {
      if (choices().off) return { state: 'ok', text: 'No glass on this car.' };
      if (!car().openings.length) return api.carKind() === 'opencar' ? { state: 'ok', text: 'No glass needed.' } : null;
      if (!wayNow() || !got.has('car') || !madeOn) return { state: 'warn', text: 'Not made yet.', label: 'Make it' };
      if (!glassReady()) return { state: 'warn', text: stopped() ? 'Not made: it was stopped.' : stuck() ? `Anvil could not make it. ${failed!.why}` : 'Made before the last change.', label: stuck() && !stopped() ? 'Look' : 'Make it' };
      const { says, made } = told(), bad = says.filter((s) => s.tone === 'bad'), look = says.filter((s) => s.tone === 'bad' || s.tone === 'warn');
      const first = look[0] && `${look[0].bold} ${look[0].text}`.trim(), more = look.length > 1 ? ` ${look.length - 1} more to look at.` : '';
      if (bad.length && !made) return { state: 'bad', text: `${first}${more}`, label: 'Look' };
      if (first) return { state: 'warn', text: `${first}${more}`, label: 'Look' };
      const x = T.headWords(planNow()!, wayNow()!, choices().per ?? 'cabin', null);
      return { state: 'ok', text: `Ready. ${x.bold}` };
    },
  };
}
export type GlassPanel = ReturnType<typeof createGlassPanel>;
