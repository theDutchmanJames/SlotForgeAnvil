// The Lamps panel: it looks for the head and tail lamps by itself and asks what each one
// becomes. It shows them on the car, front and rear side by side, taken out or cut through,
// and one red button makes them all.
// What it all means (the list, the words, what fits, the step) is in geometry/lamplist.ts;
// shapes and views in geometry/lamppage.ts; outlines are changed with outlineedit.ts, as in
// the Windows panel. main.ts hands in the rest through `api`.
import { fromUnits, toUnits, type Units } from './project.ts';
import { escapeHTML as esc } from './build-sheet.ts';
import { mirrorPoint } from './geometry/curve.ts';
import * as L from './geometry/lamplist.ts';
import * as P from './geometry/lamppage.ts';
import * as W from './geometry/windowlist.ts';
import * as H from './lampsparts.ts';
import { lampsPlace } from './geometry/lamplist.ts';
import { createOutlineEditor, glassRim, newCorners, spotRing, svgPath } from './outlineedit.ts';
import type { ClickedCorners, OutlinePage } from './outlineedit.ts';
import type { LampButton, LampChoices, LampEnd, LampList, LampMake, LampMemory, LampRow, LampSide, LampSizeSet, LedKey, PrintIn, ReadyLamp } from './geometry/lamplist.ts';
import type { LampLook, LampView } from './geometry/lamppage.ts';
import type { LampCut, LampFitQuery, LampGlassMade } from './geometry/engine-messages.ts';
import type { EngineEdge, FitAnswer, GlassMesh, GlassOutline, LampSet, LampsInfo, LampsParams, LedSize, WindowGlass } from './geometry/trace.ts';
import type { Outline, Side, Sides } from './geometry/windowlist.ts';
import type { Mesh, Vec2, Vec3 } from './geometry/types.ts';
import type { GlassItem, PaneItem, SectionCut, Viewport } from './viewport.ts';
import type { Project, Step } from './project.ts';
import type { Carried, LaidOutline, LaidSpot } from './engine-native/lay.ts';

/** A saved set of lamp sizes, from the library. */
export type LampSetRow = LampSizeSet & { id: string; name: string };
/** The lamps on a changed body. from: as the user chose them, which of them were made (had), and the body that was on (its mark). wanted: the same of the choices now, made on this body or not. */
export interface LampsCarried {
  choices: LampChoices;
  step: LampsParams | null;
  ask: string[];
  lost: string[];
  from: { choices: LampChoices; had: L.LampsHad; on: string };
  wanted: L.LampsHad;
}
/** What main.ts hands the panel. */
export interface LampsPanelApi {
  project(): Project | null;
  /** The last build: its size and what each step reported. */
  result(): { stats: { bounds: { min: number[]; size: number[] } }; results: { id: string; state: string; error?: string; info?: unknown }[] } | null;
  /** The steps the body in view was built with (a new list for each build). */
  built(): readonly Step[];
  busy(): boolean;
  /** The pointer looks (no other tool has the left button). */
  looking(): boolean;
  /** The body before its first cut, as a key. */
  bodyKey(): string;
  /** Hollow or not, and what has to be waited for. */
  body(): { hollow: boolean; skin?: true; waiting?: 'build' | 'look' };
  /** Null: not known yet. */
  openCar(): boolean | null;
  /** Anvil could not look whether the body is hollow. */
  lookFailed(): boolean;
  process(): PrintIn;
  /** A mark of the chassis that is set, where it stands; null: none. */
  chassis(): string | null;
  viewport: Viewport;
  find(): Promise<LampSet>;
  windowAt(q: { from: Vec3; dir: Vec3 }): Promise<{ edges: EngineEdge[] }>;
  fit(params: LampFitQuery): Promise<FitAnswer>;
  lampGlass(params: LampsParams): Promise<LampGlassMade>;
  lampCut(params: LampsParams): Promise<LampCut>;
  glass(outlines: GlassOutline[]): Promise<WindowGlass>;
  drape(points: Vec3[], normal: Vec3): Promise<Vec3[]>;
  pointsUnder(points: Vec3[], normal: Vec3): Promise<Vec3[]>;
  outlinesOff(outlines: Vec3[][]): Promise<number[]>;
  /** How these lie now that the body changed under them. was: the steps of the body they were made on; null: not known. */
  carry(was: Step[] | null, outlines: LaidOutline[], spots: LaidSpot[]): Promise<Carried>;
  wholeBody(): Promise<Mesh>;
  /** Show this body instead of the built one; null: the built one again. */
  showBody(mesh: Mesh | null): void;
  /** One undo step; rebuild false: nothing to build. */
  commit(change: () => unknown, rebuild: boolean): void;
  /** Saved, but no undo step: it is not the user's own change. */
  quiet(change: () => unknown): void;
  /** Put these in the Lamps step (null: no step). Inside commit. */
  setStep(params: LampsParams | null): void;
  /** The cut through the car changed. */
  section(): void;
  render(): void;
  renderPanel(): void;
  head(title: string, text: string): string;
  sec(id: string, title: string, sum: string, body: string): string;
  num(field: string, value: unknown, units: string, step?: string, attrs?: string): string;
  icon(id: string): string;
  toast(text: string, kind?: string): void;
  sets: { list(): LampSetRow[]; save(name: string, set: LampSizeSet): Promise<void>; remove(id: string): Promise<void> };
  /** The lamp glass, as one file to print. True when the file is on the disk. */
  saveGlass(mesh: Mesh, pieces: number): Promise<boolean>;
  saveCar(): void;
  /** Was the car saved as it is now? */
  /** Was the car saved as it is now, and was it ever. */
  carSaved(): boolean;
  carWas(): boolean;
  /** To Master Hollow, and back here when the wall is made. */
  goMaster(): void;
  /** The same to Scan Hollow, for a skin without thickness. */
  goScan(): void;
  goRepair(): void;
  goOn(): void;
  /** The view was turned from here; back: as it was before. */
  viewTurned(back?: boolean): void;
}

interface Draft {
  outline: Outline;
}
interface EditPage extends OutlinePage<Draft> {
  at: 'edit';
  /** The lamp it is of; null: a new one. */
  key: string | null;
  /** A new outline: how it came. shape: which ready one, and where it was put. */
  fresh: 'shape' | 'corners' | null;
  put: { at: Vec3; normal: Vec3 } | null;
  both: boolean;
  /** Where Done and Cancel lead to. */
  from: string | null;
}
interface LampPage {
  at: 'lamp';
  key: string;
  sides: Sides;
  /** The view that was chosen; null: the one that tells most. */
  view: LampView | null;
  /** A lens of another size is being typed. */
  other: boolean;
}
interface AddPage {
  at: 'add';
  /** A click puts on: this ready shape, or an LED. */
  puts: ReadyLamp | 'led' | null;
  busy: boolean;
  spot: { at: Vec3; normal: Vec3; half: number } | null;
  edges: { outline: Outline; glass: GlassMesh | null; name: string }[];
  no: number;
  none: boolean;
}
interface CornersPage extends ClickedCorners {
  at: 'corners';
  key: string | null;
  both: boolean;
}
type Page = { at: 'list' } | LampPage | EditPage | AddPage | CornersPage;
type Ends = 'both' | LampEnd;
interface Tag {
  at: Vec3;
  text: string;
  small?: string;
  cls?: string;
  /** Shown only while this faces the eye and is not hidden. */
  normal?: Vec3;
  /** px beside its place, with a line to it. */
  off?: Vec2;
  half?: number;
}
/** What the view shows now. */
interface Scene {
  view: LampView;
  /** The lamps it is about. */
  rows: LampRow[];
  split: boolean;
  look: LampLook | null;
  /** Another key: the car is turned. */
  key: string;
}

const KEEP = 'slotforge-anvil-lamps';
const BLUE = 0x5aa9ff, CUT_GLASS = 0x5aa7f7, LED = 0xf3b24a, RED = 0xe5605a, LENS = 0xa9d4ff, AMBER = 0xf0c25a, WHITE = 0xffffff;
const HERE = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0];
const moved = (by: Vec3) => [1, 0, 0, by[0], 0, 1, 0, by[1], 0, 0, 1, by[2]];
const plus = (a: Vec3, b: Vec3, t = 1): Vec3 => [a[0] + b[0] * t, a[1] + b[1] * t, a[2] + b[2] * t];
const unit = (a: Vec3): Vec3 => {
  const l = Math.hypot(...a) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
};
const r1 = (v: number, d = 1) => Math.round(v * 10 ** d) / 10 ** d;
/** A length in words. digits: for mm; inches get two more, so that they say as much. */
export const lampLength = (units: Units) => (mm: number, digits = 1) => (units === 'mm' ? `${r1(mm, digits)} mm` : `${r1(toUnits(mm, units), digits + 2)} in`);
/** From this wide the view shows front and rear next to each other (px). */
const WIDE = 1040;

export function createLampsPanel(api: LampsPanelApi) {
  const { viewport } = api, canvas = viewport.canvas;
  let page: Page = { at: 'list' },
    active = false,
    // The row that is picked in the list: null for "All lamps at once", undefined for the first that waits.
    picked: string | null | undefined,
    ends: Ends | null = null,
    listView: LampView = 'car',
    tab: 'led' | 'glass' | 'paint' | null = null,
    focused = '',
    naming: string | null = null,
    glassSaved: string | null = null;
  let memory: LampMemory = L.cleanLampMemory(readKept());
  function readKept(): unknown {
    try {
      return JSON.parse(localStorage.getItem(KEEP) ?? 'null');
    } catch {
      return null;
    }
  }
  function remember(m: LampMemory) {
    memory = m;
    try {
      localStorage.setItem(KEEP, JSON.stringify(m));
    } catch {
      // (Without storage the next car just starts empty.)
    }
  }

  // ---------------------------------------------------------- what is known of the car

  const choices = (): LampChoices => api.project()!.lamps ?? L.newLampChoices();
  const found = new Map<string, LampSet>();
  // "Look for lamps again" was pressed: how many there were.
  let lookedFor: number | null = null,
    searching: Promise<void> | null = null,
    failed: { key: string; why: string } | null = null,
    started = false;
  /** Look for the lamps, once for each body. */
  function search(): Promise<void> {
    const key = api.bodyKey(), from = api.project();
    if (found.has(key)) return Promise.resolve();
    return (searching ??= api
      .find()
      .then(
        (set) => {
          if (api.project() !== from || api.bodyKey() !== key) return;
          failed = null;
          found.set(key, set);
          if (lookedFor != null) {
            const more = L.rowsFound(set) - lookedFor;
            api.toast(more > 0 ? `Found ${more === 1 ? 'one' : more} more.` : 'Nothing new found.');
          }
          lookedFor = null;
          if (found.size > 6) found.delete(found.keys().next().value!);
        },
        (e: Error) => {
          if (api.project() === from) failed = { key, why: e.message };
          throw e;
        },
      )
      .finally(() => (searching = null)));
  }
  // What the engine said, kept for as long as it is about the same body.
  let fits: L.LampFits | null = null,
    // The last list that knew all of it: that shows while a new answer is on its way.
    settled: LampList | null = null;
  const glasses = new Map<string, LampGlassMade>(),
    cuts = new Map<string, LampCut>(),
    panes = new Map<string, GlassMesh>(),
    unable = new Map<string, string>();
  const last = <T,>(m: Map<string, T>, key: string, v: T, most: number) => {
    m.set(key, v);
    if (m.size > most) m.delete(m.keys().next().value!);
  };

  const step = () => api.built().find((s) => s.enabled && s.type === 'lamps');
  // The lamps as the user chose them, and the body that was on. As long as only the body changes they are taken along from
  // there. now, step: what the project holds since then (anything else is a change of the user's own); at: the mark of the
  // body that is for. A lamp that did not fit there, and that he said nothing else about, is still wanted.
  let chosen: (LampsCarried['from'] & { now: LampChoices; step: LampsParams | null; wanted: L.LampsHad; at: string }) | null = null;
  const lampsMade = () => (api.project()!.steps.find((s) => s.enabled && s.type === 'lamps')?.params ?? null) as unknown as (LampsParams & { on?: string }) | null;
  // The body before the lamps, as a mark.
  let onOf: { built: readonly Step[] | null; is: string } = { built: null, is: '' };
  function on(): string {
    const built = api.built();
    if (onOf.built !== built) {
      const before = built.slice(0, lampsPlace(built)).filter((s) => s.enabled && s.type !== 'lamps');
      onOf = { built, is: L.shortMark(api.bodyKey() + JSON.stringify(before.map((s) => [s.type, s.params]))) };
    }
    return onOf.is;
  }
  const bounds = () => {
    const b = api.result()!.stats.bounds;
    return { min: b.min as Vec3, size: b.size as Vec3 };
  };
  function body(): L.LampBody {
    const s = step(), r = s && api.result()?.results.find((x) => x.id === s.id), b = api.body(), open = api.openCar();
    // (An open car gets no questions: first it is known whether it is one.)
    const waiting = b.waiting ?? (open == null ? ('look' as const) : undefined);
    return {
      hollow: b.hollow && !b.skin, ...(b.skin ? { skin: b.skin } : {}), ...(waiting ? { waiting } : {}), openCar: !!open, process: api.process(), on: on(), chassis: api.chassis(), box: bounds(),
      step: r?.state === 'ok' ? (s!.params as unknown as LampsParams) : null, info: r?.state === 'ok' ? ((r.info as LampsInfo | undefined) ?? null) : null, glassSaved, carSaved: api.carSaved(), carWas: api.carWas(),
    };
  }
  function listWith(c: LampChoices): LampList {
    const set = found.get(api.bodyKey()) ?? null, b = body(), list = L.lampList(set, c, fits, b, { memory, before: settled }), q = L.glassQuery(list), g = q && glasses.get(q.key);
    return g ? L.lampList(set, c, fits, b, { memory, before: settled, glass: { key: q!.key, ...g.answer } }) : list;
  }
  function listNow(): LampList {
    const list = listWith(choices());
    if (list.kind === 'lamps' && !list.checking && !list.body.waiting && !L.fitQuery(list)) settled = list;
    return list;
  }
  /** Can the lamps be cut now, to show them? */
  const ready = (list: LampList) => list.kind === 'lamps' && !list.body.waiting && !L.early(list);
  // What a row looks like cut: with an LED that does not fit, its glass alone.
  function asCut(list: LampList, r: LampRow): { list: LampList; row: LampRow } {
    if (!r.on.some((x) => x.blocked === 'led') || r.kind === 'led') return { list, row: r };
    const alt = listWith(L.setLamp(list, r, 'both', { make: sayOf(r)?.make === 'led' ? 'paint' : 'glass' }));
    return { list: alt, row: L.rowOf(alt, r.key) ?? r };
  }
  const sayOf = (r: LampRow) => r.on.find((x) => x.say)?.say ?? null;
  /** What it becomes on the sides the page is about; null when they differ. */
  const sayHere = (r: LampRow) => (page.at === 'lamp' && page.key === r.key && !r.own ? L.sayOf(r, page.sides) : sayOf(r));
  const built = (r: LampRow) => r.on.every((x) => x.done);
  function cutQuery(list: LampList, rows: readonly LampRow[]): { key: string; params: LampsParams } | null {
    // (With those that touch them: the pockets give way to each other as they do in the car.)
    const lamps = rows.some((r) => r.on.some((x) => x.step)) ? L.withBeside(list, rows) : [], all = L.lampsStep(list);
    return lamps.length && all ? { key: JSON.stringify([list.body.on, list.body.chassis, all.sizes, lamps]), params: { sizes: all.sizes, lamps } } : null;
  }

  // One question at a time goes to the engine; each answer draws the panel again, and that asks the next.
  let asking = '',
    answered = '';
  function ask<T>(key: string, job: () => Promise<T>, take: (v: T) => void, again = true) {
    if (asking || unable.has(key)) return;
    // (Asked again right after its answer: that left something out, and would for ever.)
    if (key === answered) return void unable.set(key, 'The answer was not complete.');
    asking = key;
    const from = api.project();
    void job()
      .then((v) => {
        if (api.project() === from) take(v), (answered = key);
      })
      .catch((e: Error) => {
        if (api.project() === from && !api.busy()) unable.set(key, e.message);
      })
      .finally(() => {
        asking = '';
        if (active && api.project()) again ? api.renderPanel() : draw();
      });
  }
  /** What has to be known for the page that is open. */
  function work(list: LampList, scene: Scene | null) {
    // (Not while a ring is held: where it is let go is what counts.)
    if (asking || holding || api.busy() || list.body.waiting || list.kind !== 'lamps') return;
    // (An outline that is being changed, or a new one, needs the engine for itself.)
    const p = page, open = p.at === 'lamp' ? L.rowOf(list, p.key) : null, q = p.at === 'list' || p.at === 'lamp' ? (L.fitQuery(list) ?? (open && L.trialQuery(list, open, p.at === 'lamp' ? p.sides : 'both'))) : null;
    if (q) {
      const key = `fit ${q.key}`, { key: _, ...params } = q;
      if (!unable.has(key)) return ask(key, () => api.fit(params), (a) => (fits = L.addFits(fits, q, a)));
    }
    // The blue glass on the car.
    const want = list.rows.flatMap((r) => r.on.flatMap((x) => (x.outline && !panes.has(W.outlineKey(x.outline)) ? [W.glassQuery(x.outline)] : [])));
    if (want.length) {
      const key = `panes ${want.map((x) => x.id).join()}`;
      if (!unable.has(key)) return ask(key, () => api.glass(want), (r) => r.glass.forEach((g) => last(panes, g.id, g, 60)), false);
    }
    if (!ready(list) || list.checking || (page.at !== 'list' && page.at !== 'lamp')) return;
    if (scene && needsCut(list, scene)) {
      const c = cutOf(list, scene);
      if (c && !cuts.has(c.key) && !unable.has(c.key)) return ask(c.key, () => api.lampCut(c.params), (m) => last(cuts, c.key, m, 4), false);
    }
    for (const l of new Set([list, ...(scene?.rows.map((r) => asCut(list, r).list) ?? [])])) {
      const g = L.glassQuery(l);
      if (g && !glasses.has(g.key) && !unable.has(g.key)) return ask(g.key, () => api.lampGlass(g.params), (m) => last(glasses, g.key, m, 6));
    }
  }
  const glassOf = (list: LampList, x: LampSide) => {
    const q = L.glassQuery(list), g = q && glasses.get(q.key), i = g ? g.answer.parts.findIndex((p) => p.id === x.id) : -1;
    return i < 0 ? null : { part: g!.answer.parts[i]!, mesh: g!.meshes[i]! };
  };

  // ---------------------------------------------------------- saving and building

  function store(c: LampChoices) {
    api.project()!.lamps = L.cleanLampChoices(c);
  }
  const keep = (c: LampChoices) => {
    if (JSON.stringify(L.cleanLampChoices(c)) === JSON.stringify(api.project()!.lamps ?? null)) return api.renderPanel();
    api.commit(() => store(c), false);
  };
  const make = (list: LampList) => cut(list.choices, L.lampsStep(list));
  /** The lamps cut as in this step. */
  function cut(c: LampChoices, p: LampsParams | null) {
    // (The view goes to the end of the car where something is made.)
    const some = p?.lamps.some((l) => l.make === 'glass' || l.make === 'glassled' || l.make === 'lens'), at = new Set(listNow().rows.filter((r) => r.on.some((x) => x.step && !x.done)).map((r) => r.end));
    page = { at: 'list' };
    picked = undefined;
    ends = at.size === 1 ? [...at][0]! : null;
    listView = some ? 'out' : 'car';
    turning = false;
    api.commit(() => {
      store(c);
      api.setStep(p && { ...p, beside: api.chassis() });
    }, true);
    api.render();
  }
  async function saveGlass(list: LampList) {
    const q = L.glassQuery(list), g = q && glasses.get(q.key), mesh = g && P.layOutGlass(g.answer.parts, g.meshes);
    if (!g || !mesh) return api.toast(q && unable.has(q.key) ? `Anvil could not make the glass. ${unable.get(q.key)}` : 'Anvil is still making the glass. Try again in a moment.', q && unable.has(q.key) ? 'bad' : '');
    if (g.answer.missing.length) api.toast(`No glass for ${g.answer.missing.map((id) => L.nameOf(list, id)).join(', ')}: Anvil could not make it. Drag the edge of that lamp a little, or paint it.`, 'bad');
    // ("Saved" once it is: the save window may be open for a while, and may be closed without saving.)
    const car = api.project()?.id;
    if (!(await api.saveGlass(mesh, g.answer.parts.length)) || api.project()?.id !== car) return;
    glassSaved = q.key;
    api.renderPanel();
  }

  // ---------------------------------------------------------- the pages

  let lastEnd: LampEnd | null = null,
    // An answer was given: the car turns to the lamp the panel asks about next, also when others are made.
    turning = false,
    standing: ReturnType<Viewport['standing']> | null = null,
    aimed = '';
  function go(next: Page) {
    // (A small view turns to the lamp the list asks about next.)
    if (page.at === 'add' || page.at === 'corners' || (page.at === 'lamp' && small())) ends = null;
    // (Back in the list a small view stays at the end of the car where the user was.)
    const b = bounds(), at = page.at === 'edit' ? W.middleOf(page.draft.outline.points) : page.at === 'corners' ? page.points[0] : null;
    lastEnd = at ? (at[0] < b.min[0] + b.size[0] / 2 ? 'front' : 'rear') : page.at === 'lamp' ? (L.rowOf(listNow(), page.key)?.end ?? lastEnd) : lastEnd;
    page = next;
    focused = '';
    ed.fresh();
    api.render();
    document.querySelector('#panel')!.scrollTop = 0;
  }
  const open = (key: string, sides: Sides = 'both') => ((tab = null), go({ at: 'lamp', key, sides, view: null, other: false }));
  const units = () => api.project()!.units;
  const free = () => active && !!api.result() && !api.busy() && api.looking();
  const ed = createOutlineEditor<EditPage>({
    viewport,
    edit: () => (page.at === 'edit' ? page : null),
    corners: () => (page.at === 'corners' ? page : null),
    movable: (p) => !!p.fresh,
    doubt: (p) => (p.key && !p.fresh ? (L.rowOf(listNow(), p.key)?.doubt ?? []) : []),
    ready: free,
    drape: api.drape,
    pointsUnder: api.pointsUnder,
    glass: api.glass,
    units,
    num: api.num,
    toast: api.toast,
    renderPanel: api.renderPanel,
    draw: () => draw(),
    viewTurned: () => api.viewTurned(),
    name: 'lm',
  });
  const { act, square, askGlass, at2 } = ed;

  function edit(r: LampRow) {
    const x = r.on.find((s) => s.outline);
    if (!x) return;
    go({ at: 'edit', key: r.key, draft: { outline: structuredClone(x.outline!) }, side: x.side, pick: null, undo: [], redo: [], refused: '', glass: null, fresh: null, put: null, both: true, from: page.at === 'lamp' ? r.key : null });
    square(x.outline!, 2.2);
    askGlass();
  }
  function freshEdit(outline: Outline, how: 'shape' | 'corners', key: string | null, put: EditPage['put'], both = true) {
    const side: Side = Math.abs(W.middleOf(outline.points)[1]) < 0.5 ? 'centre' : W.homeSide(outline);
    go({ at: 'edit', key, draft: { outline }, side, pick: null, undo: [], redo: [], refused: '', glass: null, fresh: how, put, both, from: null });
    square(outline, 2.6);
    askGlass();
  }
  async function putShape(kind: ReadyLamp, at: Vec3, normal: Vec3, key: string | null) {
    const before = page;
    try {
      const o = await ed.putReady((n) => L.readyLamp(kind, at, n, bounds().size[0]), normal);
      if (page === before) freshEdit(o, 'shape', key, { at, normal });
    } catch (e) {
      api.toast((e as Error).message, 'bad');
      if (page === before && page.at === 'add') (page.busy = false), api.renderPanel();
    }
  }
  /** A new one that lies over the middle of the car: there is no other side for it. */
  const alone = (p: EditPage) => !p.key && p.draft.outline.points.some((q) => q[1] > 0.2) && p.draft.outline.points.some((q) => q[1] < -0.2);
  /** Done with an outline: the lamp gets it, or there is a new lamp. */
  function doneWith(p: EditPage) {
    const list = listNow(), r = L.rowOf(list, p.key) ?? list.nots.find((x) => x.key === p.key) ?? null, o = p.draft.outline;
    if (r) {
      if (p.fresh || p.undo.length) keep(L.setLampOutline(list, r, o, p.fresh === 'corners'));
      // (Drawn for a question: now what it becomes, with the lamp in view.)
      const next = p.from ?? (L.rowOf(listNow(), r.key)?.state === 'choose' ? r.key : null);
      return next ? open(next) : go({ at: 'list' });
    }
    const made = L.addLamp(list, { outline: o, from: p.fresh === 'corners' ? 'corners' : 'shape', ...(p.side === 'centre' || (p.both && !alone(p)) ? {} : { sides: p.side }) });
    keep(made.choices);
    open(made.key);
  }
  function startAdd(puts: AddPage['puts'] = null) {
    go({ at: 'add', puts, busy: false, spot: null, edges: [], no: 0, none: false });
  }
  function startCorners(key: string | null, at: Vec3 | null, normal: Vec3 | null) {
    go({ at: 'corners', key, both: true, ...newCorners() });
    if (at && normal) viewport.squareOn(at, normal, viewport.size * 0.09), api.viewTurned();
  }
  async function clickCar(p: AddPage, e: MouseEvent) {
    if (p.busy) return;
    const ray = viewport.rayOf(e), hit = viewport.pick(e), r = canvas.getBoundingClientRect(), half = viewport.split && e.clientX - r.left > r.width / 2 ? 1 : 0;
    if (!hit) return api.toast('Click on the car itself.');
    const spot = { at: hit.point.toArray() as Vec3, normal: hit.normal.toArray() as Vec3, half };
    if (p.puts === 'led') {
      const made = L.addLed(listNow(), spot.at, spot.normal);
      keep(made.choices);
      return open(made.key);
    }
    Object.assign(p, { busy: true, spot, edges: [], no: 0, none: false });
    api.renderPanel();
    if (p.puts) return putShape(p.puts, spot.at, spot.normal, null);
    try {
      const { edges } = await api.windowAt(ray);
      if (page !== p) return;
      // (A lamp is small: an edge round half the car is not its edge.)
      const long = bounds().size[0];
      p.edges = edges.flatMap((x) => {
        const outline = W.outlineOfEdge(x);
        return outline && W.sizeOf(outline) < 0.4 * long ? [{ outline, glass: x.glass ?? null, name: '' }] : [];
      });
      p.none = !p.edges.length;
    } catch (err) {
      if (page === p) api.toast((err as Error).message, 'bad');
    }
    p.busy = false;
    if (page === p) api.renderPanel();
  }
  async function finish(p: CornersPage) {
    try {
      const o = await ed.finish(p);
      if (o && page === p) freshEdit(o, 'corners', p.key, null, p.both);
    } catch (e) {
      api.toast((e as Error).message, 'bad');
    }
  }

  // ---------------------------------------------------------- the panel

  const line = (l: { bold: string; text: string }) => `${l.bold ? `<b>${esc(l.bold)}</b> ` : ''}${esc(l.text)}`;
  const btn = (text: string, a: string, cls = '', more = '') => `<button type="button" class="btn ${cls}" ${a} ${more}>${text}</button>`;
  const link = (text: string, a: string) => `<button type="button" class="lk" ${a}>${esc(text)}</button>`;
  const back = `<button type="button" class="back" ${act('back')}><span>‹</span> All lamps</button>`;
  const foot = (hint: string, buttons: string, col = false) => `<div class="row foot wf">${hint ? `<span class="hint">${hint}</span>` : ''}<div class="bs${col ? ' col' : ''}">${buttons}</div></div>`;
  const segs = (l: { on: boolean; text: string; a: string }[], full = false) => `<div class="seg${full ? ' full' : ''}">${l.map((x) => `<button type="button" class="${x.on ? 'on' : ''}" aria-pressed="${x.on}" ${x.a}>${esc(x.text)}</button>`).join('')}</div>`;
  const field = (label: string, control: string, tip = '') => `<label class="set"${tip ? ` title="${esc(tip)}"` : ''}>${label}${control}</label>`;
  const duo = (...l: [string, string][]) => `<div class="gduo">${l.map(([a, b]) => `<label><span>${a}</span>${b}</label>`).join('')}</div>`;
  const shown = (mm: number, d = 2) => r1(toUnits(mm, units()), units() === 'in' ? d + 2 : d);
  const fmt: L.LampLength = (mm, digits) => lampLength(units())(mm, digits);
  const wait = `<div class="wl wait" aria-hidden="true">${'<div class="wr"><i></i><i></i></div>'.repeat(3)}</div>`;
  const add2 = `<div class="two">${btn('+ Add a lamp', act('add'), 'sm ghost')}${btn('+ Add an LED', act('addled'), 'sm ghost')}</div>`;
  const select = (name: string, l: readonly (readonly [string, string])[], now: string) => `<select data-field="lm-${name}">${l.map(([v, t]) => `<option value="${esc(v)}"${v === now ? ' selected' : ''}>${esc(t)}</option>`).join('')}</select>`;
  const PRINTS = [['resin', 'Clear resin'], ['fdm', 'Clear filament']] as const;
  const glassIn = (list: LampList) => select('glassin', PRINTS, L.glassPrint(list.choices));
  const checks = (l: readonly L.Check[]) => (l.length ? `<div class="gck">${l.map((c) => `<div>${api.icon(c.mark === 'ok' ? 'check' : 'eye').replace('class="ico', `class="ico ${c.mark === 'ok' ? 'ok' : ''}`)}<span>${line(c)}</span></div>`).join('')}</div>` : '');
  /** A yellow or red box, with its buttons. a: what each of them does. */
  const box = (l: { bold: string; text: string }, buttons: readonly LampButton[], a: (i: number) => string, bad = false) =>
    `<div class="gwn${bad ? ' bad' : ''}">${api.icon('warn')}<div>${line(l)}${buttons.length ? `<div class="row">${buttons.map((b, i) => btn(esc(b.text), a(i), `sm${b.main ? ' yes' : ''}`)).join('')}</div>` : ''}</div></div>`;
  const askBox = (r: LampRow) => (r.ask ? box(r.ask, r.ask.buttons, (i) => act('ask', r.key, i)) + (r.ask.link ? link(`${r.ask.link.text} ›`, act('asklink', r.key)) : '') : '');
  const warnings = (list: LampList, r: LampRow, sides: Sides) => L.lampWarnings(list, r, sides, fmt).map((w, i) => box(w, w.buttons, (j) => act('warn', r.key, i, j), w.bad)).join('');
  // Why the engine gave no answer.
  const trouble = (...keys: (string | undefined)[]) => {
    const why = keys.map((k) => k && unable.get(k)).find(Boolean);
    return why ? `<div class="note bad">Anvil could not look at the lamps. ${esc(why)}<div class="row">${btn('Try again', act('retry'), 'sm')}</div></div>` : '';
  };
  const fitTrouble = (list: LampList) => {
    const q = L.fitQuery(list);
    return trouble(q ? `fit ${q.key}` : undefined, L.glassQuery(list)?.key);
  };

  function panel(): string {
    if (page.at === 'edit') return editPanel(page);
    if (page.at === 'add') return addPanel(page);
    if (page.at === 'corners') return cornersPanel(page);
    const list = listNow();
    if (page.at === 'lamp') {
      const r = L.rowOf(list, page.key);
      if (r && !waits(r)) return lampPanel(list, r, page);
      if (list.kind !== 'looking') page = { at: 'list' };
    }
    return listPanel(list);
  }
  const waits = (r: LampRow) => !!r.ask && r.ask.kind !== 'check';
  /** The row the choices under the list are for: a key, or null for all of them. */
  function pickNow(list: LampList): string | null | undefined {
    if (picked !== undefined && (picked === null || L.rowOf(list, picked))) return picked;
    const free = list.rows.filter((r) => !r.ask), open = free.filter((r) => r.state === 'choose');
    if (!open.length || askNow(list)) return undefined;
    return open.length === free.length && open.length > 1 ? null : open[0]!.key;
  }
  /** The lamp the question on top is about. */
  const askNow = (list: LampList) => (picked != null ? L.askRows(list).find((r) => r.key === picked) : picked === undefined ? L.askRows(list)[0] : undefined) ?? null;

  function listPanel(list: LampList): string {
    const title = api.head('Lamps', line(L.headLine(list)));
    if (failed?.key === api.bodyKey() && failed.why === 'Stopped.') return `${api.head('Lamps', '')}<div class="note"><b>Stopped.</b> Look again?</div>${foot('', btn('Look again', act('look'), 'primary'))}`;
    if (failed?.key === api.bodyKey()) return `${api.head('Lamps', '')}<div class="note bad">Anvil could not look for the lamps. ${esc(failed.why)}</div>${foot('', btn('Look again', act('look'), 'primary'))}`;
    if (api.lookFailed()) return `${api.head('Lamps', '')}<div class="note bad">Anvil could not look at the body, so it does not know yet whether it is hollow.</div>${foot('', btn('Look again', act('look'), 'primary'))}`;
    if (list.kind === 'looking' || list.body.waiting) return `${title}${wait}`;
    const next = L.nextStep(list), more = api.sec('more', 'More', L.moreText(list, null), moreBody(list, null));
    const red = btn(`${next.kind === 'glass' || next.kind === 'car' ? api.icon('export') : ''}${esc(next.text)}`, act('go'), next.red ? 'primary' : 'ghost wide', next.disabled ? 'disabled' : '');
    const end = foot(next.hint ? line(next.hint) : '', red + (next.second ? btn(next.second.text, act('second'), 'ghost wide') : ''), !!next.second);
    if (list.kind === 'none') return `${title}${link('There are lamps after all', act('lamps'))}${end}`;
    if (list.kind === 'empty') {
      const [a, b, c, d] = L.emptyPage(list).length > 3 ? L.emptyPage(list) : [null, ...L.emptyPage(list)];
      return `${title}${a ? H.txt(line(a)) : ''}${H.h3(b!.bold)}${H.txt(esc(b!.text))}${H.h3(c!.bold)}${H.shapeRow(L.READY_LAMPS, act)}${H.txt(esc(c!.text))}${H.h3(d!.bold)}<div class="row">${btn('+ Add an LED', act('addled'), 'sm ghost wide')}</div>${more}${end}`;
    }
    const asks = askNow(list), now = asks ? asks.key : pickNow(list), row = L.rowOf(list, now), made = L.madePage(list), print = L.printFiles(list), plan = L.hollowPlan(list);
    const rows = L.listLines(list, asks ? asks.key : now ?? null)
      .map((l) => `<button type="button" class="wr lr${l.picked || (l.key === null && now === null) ? ' now' : ''}${l.key === null ? ' all' : ''}" ${act('row', l.key ?? '')}>${H.PICTURES[l.icon]}<b>${esc(l.name)}</b><span class="r${l.icon === 'ask' && l.state === 'ask' ? ' ch' : ''}">${esc(l.right).replace(/ mm$/, '&nbsp;mm')}</span><span class="go">›</span>${l.note ? `<small>${esc(l.note)}</small>` : ''}</button>`)
      .join('');
    // The five choices: for all of them, or for one that has none yet.
    const five = !asks && (now === null || (row && row.state === 'choose'));
    const cards = !five ? [] : row ? L.makeCards(list, row) : L.MAKES.map((m) => ({ make: m, name: L.MAKE_NAMES[m], short: L.MAKE_SHORT[m], on: list.rows.every((r) => r.kind === 'led' || waits(r) || r.on.every((x) => x.said?.auto && x.said.make === m)), no: '', never: false }));
    const wrong = list.rows.filter((r) => r.state === 'failed' || r.on.some((x) => x.notes.includes('tape')));
    return `${title}${asks ? askBox(asks) : ''}
      <div class="wl"><div class="wr ghd"><span>Lamp</span><span>becomes</span></div>${rows}</div>
      ${five ? H.h3(L.becomeTitle(row)) + H.choiceRows(cards, act) : ''}
      ${wrong.map((r) => `${wrong.length > 1 ? H.h3(r.name) : ''}${warnings(list, r, 'both')}`).join('')}${fitTrouble(list)}
      ${print ? `${L.glassQuery(list) ? duo(['Print the glass in', glassIn(list)], ['Glass, thick', sizeField(list, 'glass')]) : ''}${made ? checks(made.checks) : ''}${H.h3(print.title)}${H.fileRows(print.files)}${add2}` : `${add2}${asks ? H.txt(line(L.missingLamp)) : ''}`}
      ${plan ? `${H.h3(plan.title)}${H.planRows(plan.steps)}${H.txt(esc(plan.text))}` : ''}
      ${more}${end}`;
  }
  const sizeField = (list: LampList, name: keyof L.LampSizes) => api.num(`lm-z-${name}`, shown(list.sizes[name]), units(), 'any', 'min="0"');

  const SIDES: [Sides, string][] = [['both', 'Both sides'], ['left', 'Left only'], ['right', 'Right only']];
  function lampPanel(list: LampList, r: LampRow, p: LampPage): string {
    const sides = r.own && p.sides === 'both' ? r.sides : p.sides, say = L.sayOf(r, r.own ? 'both' : p.sides), cards = L.makeCards(list, r, p.sides), done = L.doneLine(list, r), led = r.kind === 'led';
    const which = r.sides === 'centre' ? '' : segs(SIDES.map(([k, t]) => ({ on: sides === k, text: t, a: act('sides', k) })), true);
    const lit = say && (say.make === 'glassled' || say.make === 'led'), leds = lit ? L.ledRows(list, r, p.sides, fmt) : [];
    const own = lit && say.led === 'own' ? duo(...(['d', 'length', 'collar', 'collarLong'] as const).map((k): [string, string] => [{ d: 'LED, wide', length: 'LED, long', collar: 'Collar, wide', collarLong: 'Collar, long' }[k], ledField(list, r, k)])) : '';
    const lens = say?.make === 'lens' ? L.lensRow(r, p.sides) : null;
    const front = say?.make === 'led' && !(r.hole && !r.floor) ? `${H.h3('In front of it')}${segs([{ on: !say.glow, text: 'Open hole', a: act('glow', 0) }, { on: !!say.glow, text: 'Thin wall, glows', a: act('glow', 1) }], true)}${H.txt('Thin wall: nothing to glue in. It only glows if you print the body in a light colour.')}${H.h3('It shines')}${segs([{ on: say.aim !== 'surface', text: L.aimWords(r).ahead, a: act('aim', '') }, { on: say.aim === 'surface', text: L.aimWords(r).surface, a: act('aim', 'surface') }], true)}` : '';
    const paint = say?.make === 'paint' && !r.hole ? `${H.h3('Mark the lamp with')}<div class="pics">${H.MARKS.map((m) => `<button type="button" class="${say.mark === m.mark ? 'on' : ''}" aria-pressed="${say.mark === m.mark}" ${act('mark', m.mark)}>${m.svg}${m.text}</button>`).join('')}</div>${say.mark === 'none' ? H.txt('<b>No mark.</b> Paint it as it is.') : link('No mark', act('mark', 'none'))}` : '';
    const warn = warnings(list, r, p.sides), blocked = r.on.some((x) => x.blocked);
    return `${back}${api.head(esc(r.name), led ? '<b>Placed by hand.</b> There is no lamp here.' : '')}
      ${askBox(r)}${which}
      ${led ? '' : H.tiles(cards, act)}
      ${r.apart && !say ? H.txt('<b>Left and right differ.</b> Press Left only or Right only to see each.') : ''}
      ${blocked ? warn : ''}
      ${say && !led && say.make !== 'glassled' ? H.txt(say.glow ? 'The wall stays closed, but thin. The LED glows through it.' : esc(L.makeText(r, say.make, say.mark))) : ''}
      ${lit && !(r.hole && !r.floor && !led) ? H.h3('Which LED?') + H.ledList(leds, act, api.icon) + own : ''}
      ${lens ? `${H.h3('How wide is your lens, in mm?')}${segs(lens.sizes.map((s) => ({ on: s.mm == null ? p.other || s.on : !p.other && s.on, text: s.text, a: act('lens', s.mm ?? 'other') })), true)}${p.other || lens.sizes.some((s) => s.mm == null && s.on) ? field('Wide', api.num('lm-lens', say?.lens ?? '', 'mm', 'any', 'min="0"')) : ''}${H.txt(line(lens.line))}` : ''}
      ${front}${paint}
      ${blocked ? '' : warn}${fitTrouble(list)}
      ${r.hole && !r.floor && !led && cards.some((c) => c.no && (c.make === 'led' || c.make === 'glassled')) ? H.txt('<b>No LED fits:</b> the lamp is a hole already, so nothing can hold one.') : ''}
      ${checks(L.lampChecks(list, r, p.sides))}
      ${api.sec('more', 'More', L.moreText(list, r, p.sides), moreBody(list, r))}
      ${foot(done.hint ? line(done.hint) : '', `${r.own ? btn('Remove it', act('remove'), 'ghost') : ''}${btn('Done', act('done'), 'primary', done.blocked ? 'disabled' : '')}`)}`;
  }

  // ---- More: the sizes, by tab
  const ledKeyOf = (r: LampRow | null): LedKey | 'own' => {
    const s = r && sayOf(r);
    return s?.led ?? '3';
  };
  const ledOf = (list: LampList, r: LampRow | null): LedSize => {
    const k = ledKeyOf(r);
    return k === 'own' ? (sayOf(r!)!.own ?? list.leds['3']) : list.leds[k];
  };
  const ledField = (list: LampList, r: LampRow | null, k: keyof LedSize) => api.num(`lm-l-${k}`, shown(ledOf(list, r)[k]), units(), 'any', 'min="0"');
  const tabNow = (r: LampRow | null): 'led' | 'glass' | 'paint' => {
    const m = r && sayOf(r)?.make;
    return tab ?? (m === 'paint' ? 'paint' : m === 'glass' || m === 'lens' ? 'glass' : 'led');
  };
  function moreBody(list: LampList, r: LampRow | null): string {
    const sets = api.sets.list(), now = L.setNow(list, sets), t = tabNow(r), s = r && sayOf(r), lit = !!s && (s.make === 'glassled' || s.make === 'led'), p = page.at === 'lamp' ? page : null;
    const fields = L.SIZE_TABS.find((x) => x.tab === t)!.fields, control = (f: L.SizeField) => (f.of === 'led' ? ledField(list, r, f.name as keyof LedSize) : sizeField(list, f.name as keyof L.LampSizes));
    const all = duo(...fields.filter((f) => !f.long).map((f): [string, string] => [f.label, control(f)])), long = fields.filter((f) => f.long).map((f) => field(f.label, control(f))).join('');
    const tried = (what: 'led' | 'glass') => `<div class="gs2">Tried one? How did the ${what === 'led' ? 'LED' : 'glass'} fit?</div><div class="gtri">${([['tight', 'Too tight'], ['fits', 'It fits'], ['loose', 'Too loose']] as const).map(([v, n]) => btn(n, act('fit', what, v), `sm${list.choices.tried?.[what] === v ? ' on' : ''}`)).join('')}</div>${list.choices.tried?.[what] ? `<div class="hint">Room round the ${what === 'led' ? 'LED' : 'glass'}: ${fmt(list.sizes[what === 'led' ? 'ledRoom' : 'room'], 2)}. The next car starts with it too.</div>` : ''}`;
    const b = bounds(), at = r?.on[0]?.at;
    const place = r?.kind === 'led' && at ? `<div class="gs2">Its place</div>${duo(['From the front', api.num('lm-at-x', shown(at[0] - b.min[0]), units())], ['From the middle', api.num('lm-at-y', shown(Math.abs(at[1])), units())], ['Height', api.num('lm-at-z', shown(at[2] - b.min[2]), units())])}` : '';
    const light = lit ? `${s.make === 'glassled' ? field('It shines', select('aim', [['', L.aimWords(r!).ahead], ['surface', L.aimWords(r!).surface]], s.aim ?? '')) : ''}${field('Tilt it up by', api.num('lm-tilt', s.tilt ?? 0, '°'), 'Below 0 the light goes down')}${r!.kind === 'lamp' && !r!.floor ? field('What lights up', select('whole', [['', 'A round spot'], ['1', 'The whole lamp']], s.whole ? '1' : '')) : ''}${s.make === 'led' && !s.glow ? field('Holder, at the back', select('back', [['', 'Open'], ['closed', 'Closed, legs only']], s.back ?? ''), 'Closed: the LED goes in from the front, and only its legs go through') : ''}` : '';
    const shape = r?.kind === 'lamp' ? `<div class="gs2">Its outline</div><div class="row">${r.on.some((x) => x.outline) ? btn('Drag the edge', act('drag'), 'sm') : ''}${btn('Click its corners', act('corners'), 'sm')}${r.changed ? btn('Follow the model again', act('follow'), 'sm') : ''}${!r.own ? btn('Not a lamp', act('not'), 'sm') : ''}</div>` : '';
    return `<div class="gs2">Saved sets</div>${
      naming == null
        ? `<div class="set"><select data-field="lm-set" style="flex:1;width:auto">${now ? '' : '<option value="" selected>Not saved yet</option>'}<option value="usual"${now === 'usual' ? ' selected' : ''}>Usual</option>${sets.map((x) => `<option value="${esc(x.id)}"${x.id === now ? ' selected' : ''}>${esc(x.name)}</option>`).join('')}</select>${now && now !== 'usual' ? btn('Delete', act('set-delete'), 'sm ghost') : btn('Save as new', act('set-name'), 'sm ghost')}</div>`
        : `<div class="set"><span class="num wide" style="flex:1"><input data-field="lm-setname" type="text" maxlength="60" placeholder="A name of your own" value="${esc(naming)}"></span>${btn('Save', act('set-save'), 'sm')}</div>`
    }
      ${segs(L.SIZE_TABS.map((x) => ({ on: x.tab === t, text: x.text, a: act('tab', x.tab) })), true)}
      ${t === 'led' ? H.LED_FIGURE : t === 'glass' ? H.GLASS_FIGURE : ''}${all}
      ${t === 'led' ? `${H.txt('Measure yours first: makers differ.')}${tried('led')}${light}${long}` : ''}
      ${t === 'glass' ? `${field('Print the glass in', glassIn(list))}<label class="chk"><input type="checkbox" data-field="lm-even"${list.choices.uneven ? '' : ' checked'}>Make round lamps truly round</label>${tried('glass')}` : ''}
      ${t === 'paint' ? H.txt('A dent or a line shows you where to paint a lamp that has no edge of its own.') : ''}
      ${place}${shape}
      ${!p && list.nots.length ? `<div class="gs2">Not a lamp, you said</div>${list.nots.map((x, i) => `<div class="set"><span>${esc(x.name)}</span>${btn('Put it back', act('putback', i), 'sm ghost')}</div>`).join('')}` : ''}
      ${p ? '' : `<div class="set"><span>Look for lamps again</span>${btn('Look', act('look'), 'sm ghost')}</div>${list.kind === 'lamps' ? `<div class="set"><span>No lamps on this car</span>${btn('Leave them', act('none'), 'sm ghost')}</div>` : ''}${list.choices.solid ? `<div class="set"><span>The body stays solid</span>${btn('Hollow it first', act('unsolid'), 'sm ghost')}</div>` : ''}`}
      ${t === 'led' ? '' : H.txt('The first sizes come from how you print the body: resin or filament.')}`;
  }

  function editPanel(p: EditPage): string {
    const r = p.key ? L.rowOf(listNow(), p.key) : null, name = r?.name ?? 'New lamp', aside = p.side !== 'centre' && !alone(p);
    return `${back}${api.head(esc(name), p.fresh === 'shape' ? 'A ready shape. Drag it to fit.' : p.fresh ? 'From your corners.' : aside ? 'Both sides change together.' : '')}
      ${ed.legend}${ed.card(p)}
      <div class="f"><div class="lab">Whole lamp</div><div class="two">${btn('Smaller', act('grow', -0.1), 'sm')}${btn('Bigger', act('grow', 0.1), 'sm')}</div></div>
      ${p.fresh && !p.key && aside ? `<div class="set">Put it on${segs([{ on: p.both, text: 'Both sides', a: act('both', 1) }, { on: !p.both, text: 'This side', a: act('both', 0) }])}</div>` : ''}
      ${p.fresh === 'shape' ? `${H.h3('Another shape')}${H.shapeRow(L.READY_LAMPS, act)}` : ''}
      ${!p.fresh && r?.doubt.length ? '<div class="note warn">The edge is not clear at the yellow spots. Check the outline there.</div>' : ''}
      ${foot('', `${btn(p.fresh ? 'Cancel' : 'Undo changes', act('drop'), 'ghost', p.fresh || p.undo.length ? '' : 'disabled')}${btn('Done', act('done'), 'primary')}`)}`;
  }
  function addPanel(p: AddPage): string {
    const cancel = btn('Cancel', act('back'), 'ghost wide'), odd = `${H.h3('An odd shape?')}<div class="row">${btn('Click its corners', act('corners'), 'sm')}</div>`;
    if (p.puts === 'led') return `${back}${api.head('Add an LED', 'Click the car where it shines out. The other side gets one too.')}${H.txt('It works anywhere: a grille, the bumper, the roof.')}${foot('', cancel)}`;
    if (p.edges.length) {
      const n = p.edges.length;
      return `${back}${api.head('Add a lamp', 'You clicked it on the car.')}
        ${box({ bold: 'Is this the right edge?', text: n > 1 ? `There are ${n} edges round the spot you clicked. The one shown is number ${p.no + 1}.` : 'It is the only edge round the spot you clicked.' }, [...(n > 1 ? [{ act: 'reply' as const, text: 'No, try the next one' }] : [])], () => act('next'))}
        ${H.h3(`${n > 1 ? 'None of them' : 'Not'} right? Put one on`)}${H.shapeRow(L.READY_LAMPS, act)}${odd}
        ${foot('', `${btn('Cancel', act('back'), 'ghost')}${btn('Use this edge', act('use'), 'primary')}`)}`;
    }
    return `${back}${api.head('Add a lamp', p.puts ? 'Click the car where its middle goes. The other side gets one too.' : 'Click it on the car. Anvil follows its edge.')}
      ${p.busy ? `<div class="note">${p.puts ? 'Putting it on…' : 'Following the edge…'}</div>` : ''}
      ${p.none ? '<div class="note warn"><b>No edge there.</b> The body runs on smoothly. Pick a ready shape and it lands on that spot.</div>' : ''}
      ${H.h3(p.none ? 'Put one on' : 'No edge there? Put one on')}${H.shapeRow(L.READY_LAMPS, act, p.puts)}${p.none || p.puts ? '' : H.txt('Choose a shape, then click the car. The other side gets one too. Drag it to fit.')}
      ${odd}${foot('', cancel)}`;
  }
  function cornersPanel(p: CornersPage): string {
    const n = p.points.length, aside = n > 0 && p.points.every((q) => Math.abs(q[1]) > 0.5);
    return `${back}${api.head('Its corners', `<b>${n ? `${n} corner${n === 1 ? '' : 's'} so far.` : 'Click its corners on the car.'}</b> ${n ? 'Click only the corners.' : 'Go round the lamp.'}`)}
      <div class="hint">The sides are straight for now. When you finish, you can bend them and round the corners.</div>
      <div class="row">${btn(`${api.icon('undo')}Take the last one back`, act('uncorner'), 'sm', n ? '' : 'disabled')}</div>
      ${aside && !p.key ? `<div class="set">Put it on${segs([{ on: p.both, text: 'Both sides', a: act('both', 1) }, { on: !p.both, text: 'This side', a: act('both', 0) }])}</div>` : ''}
      ${foot('', `${btn('Cancel', act('back'), 'ghost')}${btn('Finish', act('finish'), 'primary', n < 3 ? 'disabled' : '')}`)}`;
  }

  // ---------------------------------------------------------- what the buttons do

  /** A button of a question or a warning. */
  function pressed(list: LampList, r: LampRow, b: LampButton | null | undefined, sides: Sides = 'both') {
    if (!b) return;
    if (b.act === 'tape') {
      // (It is cut at once: this one only, whatever else was chosen meanwhile.)
      const x = L.cutAnyway(list, r, sides);
      return x ? cut(x.choices, x.step) : api.renderPanel();
    }
    const c = L.press(list, r, b, sides);
    if (c) return (picked = undefined), (ends = null), (turning = page.at === 'list'), keep(c);
    const x = r.on[0]!;
    if (b.act === 'drag') return edit(r);
    if (b.act === 'corners') return startCorners(r.key, x.at, x.normal);
    if (b.act === 'put') return void putShape('round', x.at, x.normal, r.key);
  }

  const lists: Record<string, (list: LampList, v: string[]) => void> = {
    row: (l, [key]) => {
      if (!key) return (picked = picked === null ? undefined : null), api.renderPanel();
      const r = L.rowOf(l, key);
      if (!r) return;
      if (r.ask || r.state === 'choose') return (picked = key), (ends = r.ask ? null : ends), small() && (ends = r.end), api.renderPanel();
      open(key);
    },
    become: (l, [m]) => {
      const r = L.rowOf(l, pickNow(l)), to = m as LampMake;
      if (r) {
        picked = undefined;
        keep(L.makeLamp(l, r, 'both', to));
        return open(r.key);
      }
      remember(L.rememberMake(memory, to));
      keep(L.setAll(l, to));
    },
    add: () => startAdd(),
    addled: () => startAdd('led'),
    shape: (_l, [k]) => startAdd(k as ReadyLamp),
    ask: (l, [key, i]) => {
      const r = L.rowOf(l, key);
      if (r) pressed(l, r, r.ask?.buttons[Number(i)]);
    },
    asklink: (l, [key]) => {
      const r = L.rowOf(l, key);
      if (r) pressed(l, r, r.ask?.link);
    },
    warn: (l, [key, i, j]) => {
      const r = L.rowOf(l, key), sides = page.at === 'lamp' ? page.sides : 'both';
      const w = r && L.lampWarnings(l, r, sides, fmt)[Number(i)];
      if (r && w) pressed(l, r, w.buttons[Number(j)], w.side ?? sides);
    },
    view: (l, [v]) => {
      if (page.at === 'lamp') page.view = v as LampView;
      // (An open question turned the car to its lamp: now the user looks at the others.)
      else (listView = v as LampView), (turning = false), askNow(l) && (ends ??= 'both');
      api.renderPanel();
    },
    ends: (_l, [v]) => ((ends = v as Ends), (aimed = ''), api.renderPanel()),
    none: (l) => keep(L.noLamps(l.choices)),
    lamps: (l) => keep(L.noLamps(l.choices, false)),
    unsolid: (l) => keep(L.keepSolid(l.choices, false)),
    putback: (l, [i]) => l.nots[Number(i)] && keep(L.putBack(l, l.nots[Number(i)]!)),
    second: (l) => keep(L.keepSolid(l.choices)),
    retry: () => (unable.clear(), (answered = ''), api.renderPanel()),
    look: () => {
      failed = null;
      answered = '';
      unable.clear();
      const before = found.get(api.bodyKey()), had = before ? L.rowsFound(before) : null;
      found.delete(api.bodyKey());
      again = true;
      if (had != null) lookedFor = had;
      api.renderPanel();
    },
    go: (l) => {
      const n = L.nextStep(l);
      if (n.disabled || api.busy()) return;
      if (n.kind === 'master') return api.goMaster();
      if (n.kind === 'scan') return api.goScan();
      if (n.kind === 'make') return make(l);
      if (n.kind === 'glass') return saveGlass(l);
      if (n.kind === 'car') return api.saveCar();
      if (n.kind === 'repair') return api.goRepair();
      if (n.kind === 'none') return keep(L.noLamps(l.choices)), api.goOn();
      if (n.kind === 'next') return api.goOn();
    },
    tab: (_l, [t]) => ((tab = t as typeof tab), (focused = ''), api.renderPanel()),
    fit: (l, [what, said]) => {
      const f = L.howItFitted(l, memory, what as 'led' | 'glass', said as L.FitSaid);
      if (!f) return api.toast('There is no room left to take away.');
      remember(f.memory);
      keep(f.choices);
    },
    'set-name': () => {
      naming = '';
      api.renderPanel();
      document.querySelector<HTMLInputElement>('[data-field="lm-setname"]')?.focus();
    },
    'set-save': async (l) => {
      const name = naming ?? '';
      try {
        await api.sets.save(name, L.setToSave(l));
        naming = null;
        api.toast(`${name.trim()} is saved.`);
      } catch (e) {
        api.toast((e as Error).message, 'bad');
      }
      api.renderPanel();
    },
    'set-delete': async (l) => {
      const s = api.sets.list().find((x) => x.id === L.setNow(l, api.sets.list()));
      if (!s || !confirm(`Delete the saved set ${s.name}? The sizes on this car stay as they are.`)) return;
      try {
        await api.sets.remove(s.id);
      } catch (e) {
        api.toast((e as Error).message, 'bad');
      }
      api.renderPanel();
    },
  };
  // Look again at what the api itself could not tell.
  let again = false;

  /** One setting of the lamp that is open, on the sides that are chosen. */
  const set = (p: LampPage, change: Parameters<typeof L.setLamp>[3]) => {
    const l = listNow(), r = L.rowOf(l, p.key);
    if (r) keep(L.setLamp(l, r, p.sides, change));
  };
  const lamps: Record<string, (p: LampPage, v: string[]) => void> = {
    done: () => go({ at: 'list' }),
    sides: (p, [s]) => {
      p.sides = s as Sides;
      const l = listNow(), r = L.rowOf(l, p.key);
      // (An added one is only on these sides.)
      if (r?.own) return (p.sides = 'both'), keep(L.setSides(l, r, s as Sides));
      api.renderPanel();
    },
    make: (p, [m]) => {
      const l = listNow(), r = L.rowOf(l, p.key);
      if (!r) return;
      Object.assign(p, { view: null, other: false });
      tab = null;
      keep(L.makeLamp(l, r, p.sides, m as LampMake));
    },
    led: (p, [k]) => set(p, { led: k as LedKey | 'own', ...(k === 'own' ? {} : { own: null }) }),
    glow: (p, [v]) => set(p, { glow: v === '1' ? true : null }),
    aim: (p, [v]) => set(p, { aim: v === 'surface' ? 'surface' : null }),
    mark: (p, [m]) => set(p, { mark: m as L.LampMark }),
    lens: (p, [v]) => {
      p.other = v === 'other';
      if (p.other) return api.renderPanel(), document.querySelector<HTMLInputElement>('[data-field="lm-lens"]')?.focus();
      set(p, { lens: Number(v) });
    },
    remove: (p) => {
      const l = listNow(), r = L.rowOf(l, p.key);
      if (r) keep(L.removeLamp(l, r));
      go({ at: 'list' });
    },
    not: (p) => {
      const l = listNow(), r = L.rowOf(l, p.key);
      if (r) keep(L.answerLamp(l, r, 'not'));
      go({ at: 'list' });
    },
    drag: (p) => {
      const r = L.rowOf(listNow(), p.key);
      if (r) edit(r);
    },
    corners: (p) => {
      const r = L.rowOf(listNow(), p.key);
      if (r) startCorners(r.key, r.on[0]!.at, r.on[0]!.normal);
    },
    follow: (p) => {
      const l = listNow(), r = L.rowOf(l, p.key);
      if (r) keep(L.setLampOutline(l, r, null));
    },
  };
  const edits: Record<string, (p: EditPage, v: string[]) => void> = {
    ...ed.edits,
    done: (p) => leave(p),
    drop: (p) => (p.fresh ? go(p.from ? { at: 'lamp', key: p.from, sides: 'both', view: null, other: false } : { at: 'list' }) : (Object.assign(p, { draft: structuredClone(p.undo[0] ?? p.draft), undo: [], redo: [], pick: null, refused: '' }), askGlass(), api.renderPanel())),
    both: (p, [v]) => ((p.both = v === '1'), api.renderPanel()),
    shape: (p, [k]) => p.put && void putShape(k as ReadyLamp, ed.dims(p.draft.outline).middle, p.put.normal, p.key),
  };
  function leave(p: EditPage) {
    // (First it is laid on the body.)
    if (ed.laying) return void ed.laying.then(() => page === p && leave(p));
    doneWith(p);
  }
  const adds: Record<string, (p: AddPage, v: string[]) => void> = {
    next: (p) => ((p.no = (p.no + 1) % p.edges.length), api.renderPanel()),
    use: (p) => {
      const made = L.addLamp(listNow(), { outline: p.edges[p.no]!.outline, from: 'click' });
      keep(made.choices);
      open(made.key);
    },
    shape: (p, [k]) => {
      if (p.spot && (p.none || p.edges.length)) return void putShape(k as ReadyLamp, p.spot.at, p.spot.normal, null);
      p.puts = p.puts === k ? null : (k as ReadyLamp);
      p.none = false;
      api.renderPanel();
    },
    corners: (p) => startCorners(null, p.spot?.at ?? null, p.spot?.normal ?? null),
  };
  const cornerActs: Record<string, (p: CornersPage, v: string[]) => void> = {
    uncorner: (p) => ed.uncorner(p),
    both: (p, [v]) => ((p.both = v === '1'), api.renderPanel()),
    finish: (p) => void finish(p),
  };

  function run(v: string) {
    const [what = '', ...rest] = v.split('|');
    if (what === 'back') return page.at === 'edit' && !page.fresh ? leave(page) : go({ at: 'list' });
    if (page.at === 'edit' && edits[what]) return edits[what]!(page, rest);
    if (page.at === 'add' && adds[what]) return adds[what]!(page, rest);
    if (page.at === 'corners' && cornerActs[what]) return cornerActs[what]!(page, rest);
    if (page.at === 'lamp' && lamps[what]) return lamps[what]!(page, rest);
    return lists[what]?.(listNow(), rest);
  }

  /** A field of the panel was changed. */
  function fieldSet(name: string, value: string, checked = false) {
    const v = value.trim() === '' ? NaN : Number(value), mm = fromUnits(v, units()), k = name.slice(3);
    if (page.at === 'edit') return void (ed.field(page, name, value) || api.renderPanel());
    if (k === 'setname') return void (naming = value);
    const l = listNow(), p = page.at === 'lamp' ? page : null, r = p && L.rowOf(l, p.key), wrong = (text: string) => (api.toast(text, 'bad'), api.renderPanel());
    const between = ([a, b]: readonly [number, number]) => wrong(`Type a size from ${fmt(a, 2)} to ${fmt(b, 2)}.`);
    if (k === 'set') {
      const s = api.sets.list().find((x) => x.id === value);
      return keep(L.useLampSet(l.choices, s ? { sizes: s.sizes, leds: s.leds, glassIn: s.glassIn } : null));
    }
    if (k === 'glassin') return remember({ ...memory, glassIn: value as PrintIn }), keep(L.setGlassIn(l.choices, value as PrintIn));
    if (k === 'even') return keep(L.setRound(l.choices, checked));
    if (k.startsWith('z-')) {
      const n = k.slice(2) as keyof L.LampSizes;
      if (value.trim() === '') return keep(L.setSize(l.choices, n, null));
      return L.sizeIn(n, mm) == null ? between(L.sizeRange(n)) : keep(L.setSize(l.choices, n, mm));
    }
    if (k.startsWith('l-')) {
      const n = k.slice(2) as keyof LedSize, key = ledKeyOf(r), range = L.ledRange(n, ledOf(l, r)), size = L.within(mm, range);
      if (value.trim() === '' && key !== 'own') return keep(L.setLedSize(l.choices, key, n, null));
      if (size == null) return n === 'collar' && mm > 0 && mm < range[0] ? wrong(`The collar is at least as wide as the LED: ${fmt(range[0], 2)}.`) : between(range);
      if (key === 'own') return p && set(p, { own: { ...ledOf(l, r), [n]: size } });
      return keep(L.setLedSize(l.choices, key, n, size));
    }
    if (!p || !r) return;
    if (k === 'lens') {
      const wide = L.within(v, L.LENSES);
      return wide == null ? wrong(`Type how wide your lens is, from ${L.LENSES.join(' to ')} mm.`) : ((p.other = true), set(p, { lens: r1(wide, 2) }));
    }
    if (k === 'aim') return set(p, { aim: value === 'surface' ? 'surface' : null });
    if (k === 'whole') return set(p, { whole: value ? true : null });
    if (k === 'back') return set(p, { back: value === 'closed' ? 'closed' : null });
    if (k === 'tilt') {
      const tilt = value.trim() === '' ? 0 : L.within(v, L.TILTS);
      return tilt == null ? wrong(`Type a tilt from ${L.TILTS.join(' to ')}.`) : set(p, { tilt: r1(tilt) || null });
    }
    if (k.startsWith('at-') && r.kind === 'led') {
      if (!Number.isFinite(mm)) return api.renderPanel();
      return placeLed(p, r, 'xyz'.indexOf(k[3]!), mm);
    }
  }
  // The place that was typed last, while the engine still looks for it on the body.
  let typed: { key: string; from: Vec3; at: Vec3 } | null = null,
    // The numbers that were typed for this LED, the last one first: they stay as they are.
    kept: { key: string; at: Vec3; axes: number[] } | null = null;
  /** A place of an LED typed. i: which of the three. */
  function placeLed(p: LampPage, r: LampRow, i: number, mm: number) {
    const x = r.on.find((s) => s.side === homeOf(r)) ?? r.on[0]!, b = bounds(), from = api.project(), same = (q: Vec3) => q.every((v, k) => Math.abs(v - x.at[k]!) < 1e-3), at = [...(typed?.key === r.key && same(typed.from) ? typed.at : x.at)] as Vec3, mine = { key: r.key, from: x.at, at };
    at[i] = i === 0 ? b.min[0] + mm : i === 1 ? (x.side === 'right' ? 1 : -1) * Math.abs(mm) : b.min[2] + mm;
    typed = mine;
    // (Taken off, moved or undone meanwhile, another page or another car: then the answer is of no use.)
    // The third number is where the body is, along the car, across it or up.
    const axes = [i, ...(kept?.key === r.key && kept.at.every((v, k) => Math.abs(v - x.at[k]!) < 1e-3) ? kept.axes.filter((k) => k !== i) : [])].slice(0, 2), free = [0, 1, 2].filter((k) => !axes.includes(k)).sort((a, c) => Math.abs(x.normal[c]!) - Math.abs(x.normal[a]!))[0]!;
    const out = [0, 0, 0] as Vec3;
    out[free] = Math.abs(x.normal[free]!) > 0.02 ? Math.sign(x.normal[free]!) : free === 0 ? (r.end === 'front' ? -1 : 1) : free === 1 ? Math.sign(at[1]) || 1 : 1;
    const now = () => {
      if (typed !== mine) return null;
      typed = null;
      const list = active && api.project() === from && page === p ? listNow() : null, row = list && L.rowOf(list, r.key);
      return row?.kind === 'led' && row.on.some((s) => same(s.at)) ? { list: list!, row } : null;
    };
    const wrong = (text: string) => now() && (api.toast(text, 'bad'), api.renderPanel());
    void layLed(at, out, true).then((q) => {
      if (!q) return wrong('There is no body at that place. The LED stays where it was.');
      const to = now();
      if (!to) return;
      const c = L.moveLed(to.list, to.row, q.at, q.normal);
      kept = { key: r.key, at: c.lamps.find((s) => s.id === to.row.saved!.id)!.at, axes };
      keep(c);
    }).catch((e: Error) => wrong(e.message));
  }
  /** A spot on the body near this one, and the way the body faces there. slanted: this is not that way yet, so it is looked at twice. */
  async function layLed(at: Vec3, normal: Vec3, slanted = false): Promise<{ at: Vec3; normal: Vec3 } | null> {
    const facing = async (p: Vec3, n: Vec3) => {
      const f = W.planeOf(n), round: Vec3[] = [0, 1, 2, 3, 4, 5].flatMap((i) => [0.6, 1.2].map((d) => plus(plus(p, f.u, d * Math.cos((i * Math.PI) / 3)), f.v, d * Math.sin((i * Math.PI) / 3))));
      const near = await api.pointsUnder(round, n);
      return near.length > 3 ? W.facingThrough(near, n) : n;
    };
    const [mid] = await api.pointsUnder([at], normal);
    if (!mid) return null;
    const n = await facing(slanted ? mid : at, normal);
    return { at: mid, normal: slanted ? await facing(mid, n) : n };
  }

  // ---------------------------------------------------------- on the car

  const host = canvas.parentElement!;
  const layer = document.createElement('div');
  layer.id = 'lampview';
  layer.hidden = true;
  layer.innerHTML = '<div class="split" hidden></div><div class="hd" hidden>Front</div><div class="hd rear" hidden>Rear</div><svg></svg><div class="names"></div><div class="say" hidden></div><div class="gviews only" hidden></div><div class="leg9" hidden></div>';
  host.append(layer);
  const [svg, tagBox, sayBox, barBox, legend, splitLine] = ['svg', '.names', '.say', '.gviews', '.leg9', '.split'].map((q) => layer.querySelector<HTMLElement>(q)!) as [HTMLElement, HTMLElement, HTMLElement, HTMLElement, HTMLElement, HTMLElement];
  const heads = [...layer.querySelectorAll<HTMLElement>('.hd')];
  const small = () => canvas.clientWidth < WIDE;
  // The sizes of the tab that is open are on the car now.
  let sized = false,
    tags: Tag[] = [],
    // Drawn each time the view is: lines, arrows and rings over the car.
    over: (() => string)[] = [];

  /** The one lamp the choices under the list are for. */
  const toCome = (list: LampList) => { const k = pickNow(list); return k ? L.rowOf(list, k) : null; };
  /** What the view shows for this page. */
  function sceneOf(list: LampList): Scene | null {
    const p = page, b = bounds(), can = ready(list);
    if (list.kind === 'looking' || p.at === 'edit' || p.at === 'corners') return null;
    const both = (): Scene => {
      const now: Ends = ends && !(ends === 'both' && small()) ? ends : small() ? (toCome(list)?.end ?? lastEnd ?? list.rows[0]?.end ?? 'front') : 'both';
      return { view: 'car', rows: [], split: now === 'both', look: now === 'both' ? null : P.endLook(b, now), key: `ends ${now}` };
    };
    if (p.at === 'add') return both();
    if (list.kind === 'empty' || list.kind === 'none') return { view: 'car', rows: [], split: false, look: P.wholeLook(b), key: 'whole car' };
    if (p.at === 'lamp') {
      const r = L.rowOf(list, p.key);
      if (!r) return both();
      return rowScene(list, [r], can && r.on.every((x) => x.fit) ? viewNow(r, p, can) : 'car', p.sides);
    }
    const made = L.madePage(list), q = askNow(list);
    // (A question first, also when the others are made.)
    if (made && !(q && !ends)) {
      const l = list.rows.filter((r) => r.state !== 'failed' && r.on.some((x) => x.step && x.say!.make !== 'paint' && (listView !== 'out' || x.say!.make !== 'led')));
      const end = ends && ends !== 'both' ? ends : l[0]?.end, rows = l.filter((r) => r.end === end);
      if (listView !== 'car' && rows.length && !(turning && !ends && toCome(list))) return rowScene(list, listView === 'cut' ? [rows.find((r) => r.key === picked) ?? rows[0]!] : rows, listView, 'both');
      const s = both();
      return { ...s, rows: list.rows };
    }
    if (q && !ends) {
      const spots = q.on.flatMap((x) => [...x.curve, ...(q.ask?.whole ?? []).flatMap((o) => o.points)]);
      return { view: 'car', rows: [], split: false, look: P.lampsLook(b, q.end, spots.length ? spots : [q.centre], [q.end === 'front' ? -0.32 : 0.32, 0.16], b.size[0] * 0.05), key: `ask ${q.key}` };
    }
    // (A list that turns to the lamp that is picked, where there is room for one end only.)
    return both();
  }
  /** On which side of the car the user put an LED. */
  const homeOf = (r: LampRow): Side => (r.sides === 'centre' ? 'centre' : r.saved!.at[1] < 0 ? 'left' : 'right');
  const off = (r: LampRow) => L.nowhere(r) || r.on.some((x) => x.fit?.off);
  /** Only its glass can be seen cut through or taken out: it is a hole. (A hollow with an LED in its floor is as any other lamp.) */
  const shut = (r: LampRow, make: LampMake | null) => r.hole && !(r.floor && make !== 'glass');
  const viewNow = (r: LampRow, p: LampPage, can: boolean): LampView => {
    const make = sayHere(r)?.make ?? null;
    // (With no place on the car there is nothing to cut through. An LED put on by hand shows its ring first: that is what the user drags.)
    return L.nowhere(r) || L.tagWhy(listNow(), r) ? 'car' : p.view && P.viewsFor(make, shut(r, make), can).includes(p.view) ? p.view : r.kind === 'led' ? 'car' : P.firstView(make, shut(r, make), can);
  };
  const placeOf = (list: LampList, x: LampSide) => L.ledPlace(list, x);
  function rowScene(list: LampList, rows: LampRow[], view: LampView, sides: Sides): Scene {
    const b = bounds(), r = rows[0]!, end = r.end, on = rows.flatMap((x) => (sides === 'both' || x.on.length < 2 ? x.on : x.on.filter((s) => s.side === sides))), key = `${view} ${rows.map((x) => x.key).join()} ${sides}`;
    if (view === 'cut') {
      const x = r.on.find((s) => s.side === sides) ?? r.on[0]!, led = placeOf(list, x), high = tallOf(x), dir = led?.dir ?? (x.normal.map((v) => -v) as Vec3);
      const deep = led ? led.led.length + led.wires + 1.5 : 3;
      return { view, rows: [r], split: false, look: P.cutLook(x.at, dir, end, deep, high), key: `${key} ${!!led} ${led?.led.length ?? 0}` };
    }
    const spots = on.flatMap((x) => (x.curve.length ? x.curve : [x.at])), make = sayHere(r)?.make;
    const from: [number, number] = r.kind === 'led' ? [-0.5, 0.3] : make === 'paint' ? [-0.12, 0.5] : view === 'out' ? [-0.7, 0.34] : [-0.5, 0.26];
    // (Seen from the side it is on.)
    if (r.kind === 'led' ? homeOf(r) === 'right' && on.length === r.on.length : on.every((x) => x.side === 'right')) from[0] *= -1;
    const facesUp = Math.max(...on.map((x) => x.normal[2])) > 0.75, sideways = on.every((x) => Math.abs(x.normal[0]) < 0.4 && Math.abs(x.normal[2]) < 0.75);
    const look = P.lampsLook(b, end, spots, facesUp ? [from[0], 1.4] : from, b.size[0] * (view === 'out' && make !== 'lens' ? 0.075 : 0.045));
    return { view, rows, split: false, look: sideways ? { ...look, eye: [look.eye[0] * 0.6, Math.sign(from[0]) || -1, 0.3] } : look, key };
  }
  /** How high a lamp is, across the way it faces. */
  function tallOf(x: LampSide): number {
    if (x.curve.length < 3) return 0;
    const v = W.planeOf(x.normal).v, h = x.curve.map((p) => p[0] * v[0] + p[1] * v[1] + p[2] * v[2]);
    return Math.max(...h) - Math.min(...h);
  }
  const cutOf = (list: LampList, s: Scene) => {
    const x = s.rows.map((r) => asCut(list, r));
    return x.length ? cutQuery(x[0]!.list, x.map((y) => y.row)) : null;
  };
  // (Nothing to cut, painted say, or an LED that fits nowhere: the car as it is.)
  const needsCut = (list: LampList, s: Scene) => s.rows.length > 0 && page.at === 'lamp' && s.rows.some((r) => !built(r) || (r.on.some((x) => x.blocked === 'led') && !off(r))) && ready(list) && !!cutOf(list, s);
  // While a new answer or cut is on its way the lamp stays in view as it was. (Only where it was: one that was moved is not.)
  let drawn: { key: string; scene: Scene; items: GlassItem[]; show: PaneItem[]; keys: [string, string][]; cut: SectionCut | null; tags: Tag[]; over: (() => string)[] } | null = null;
  const sceneKey = (list: LampList, s: Scene) => JSON.stringify([s.view, page.at === 'lamp' && page.sides, list.body.on, s.rows.map((r) => [r.key, r.on.map((x) => [x.at, x.normal].map((v) => v.map((n) => r1(n, 2))))])]);
  const cutReady = (list: LampList, s: Scene) => { const c = cutOf(list, s); return !!c && (cuts.has(c.key) || unable.has(c.key)); };
  /** Something is still to come before this lamp shows as it was chosen. */
  const coming = (list: LampList, s: Scene | null): s is Scene => !!s && needsCut(list, s) && (list.checking || !cutReady(list, s));

  // The body in view: the built one, the one before its cuts, or with the lamps cut as they are chosen.
  let showing = 'built',
    whole: { key: string; mesh: Mesh } | null = null,
    wholeAsked = '';
  function showBody(list: LampList, s: Scene | null) {
    let want = 'built', mesh: Mesh | null = null;
    if (active && api.result() && !api.busy()) {
      if (page.at === 'edit' || page.at === 'corners' || page.at === 'add' || (page.at === 'list' && s?.key.startsWith('ask') && step())) {
        if (api.built().some((x) => x.enabled && (x.type === 'lamps' || x.type === 'windows' || x.type === 'hollow'))) {
          const key = api.bodyKey();
          if (whole?.key === key) (want = `whole ${key}`), (mesh = whole.mesh);
          else if (wholeAsked !== key) {
            wholeAsked = key;
            void api.wholeBody().then((m) => void (whole = { key, mesh: m }), (e: Error) => api.toast(e.message, 'bad')).finally(() => ((wholeAsked = ''), active && api.project() && draw()));
          }
        }
      } else if (s && needsCut(list, s)) {
        const c = cutOf(list, s), m = c && cuts.get(c.key);
        if (m) (want = c!.key), (mesh = m);
        else if (coming(list, s) && drawn?.key === sceneKey(list, s)) want = showing;
      }
    }
    if (want === showing) return;
    showing = want;
    api.showBody(mesh);
    showing = want; // (showing the built body says so through bodyShown)
    newBody = true;
  }

  let cutNow: SectionCut | null = null,
    // Another body is in the view: it does not know the colour of the cut yet.
    newBody = false,
    itemsNow = '';
  function draw() {
    if (!active || !api.result()) return;
    const list = listNow();
    if (!found.has(api.bodyKey()) && !api.busy() && failed?.key !== api.bodyKey() && !searching) void search().catch(() => {}).finally(() => active && api.project() && api.renderPanel());
    if (list.kind === 'lamps' && !started && !list.body.waiting) {
      started = true;
      const c = L.startWith(list, memory);
      if (c) return api.quiet(() => store(c)), api.renderPanel();
    }
    const s = sceneOf(list);
    showBody(list, s);
    sized = false;
    tags = [];
    over = [];
    let items: GlassItem[] = [], show: PaneItem[] = [], keys: [string, string][] = [];
    let cut: SectionCut | null = null, shown = s;
    const p = page;
    if (p.at === 'edit') {
      if (p.glass) for (const [side, g] of [[p.side, p.glass], ...(p.side !== 'centre' && (p.key || p.both) && !alone(p) ? [[p.side === 'left' ? 'right' : 'left', W.mirrorGlass(p.glass)]] : [])] as [string, GlassMesh][]) show.push({ key: 'draft', side, mesh: g, lines: [], color: BLUE, opacity: 0.45, front: side === p.side });
    } else if (p.at === 'corners') {
      if (p.glass) show.push({ key: '', mesh: p.glass, lines: [], color: BLUE, opacity: 0.42 });
    } else if (p.at === 'add') {
      lampPanes(list, show, null, true);
      const e = p.edges[p.no];
      if (e) show.push({ key: '', mesh: e.glass, lines: e.glass ? glassRim(e.glass) : [W.outlineCurve(e.outline, 0.3)], color: BLUE, opacity: 0.6, line: WHITE });
      if (e && p.spot) tags.push({ at: W.middleOf(e.outline.points), text: 'This edge?', cls: 'amber', half: p.spot.half, off: [40, -80] });
      if (p.none && p.spot) {
        const { at, half } = p.spot;
        over.push(() => spotRing(at2(at, half)));
        tags.push({ at, text: 'No edge here', cls: 'amber', half, off: [0, -40] });
      }
    } else if (s && !list.body.waiting && list.kind === 'lamps') {
      const own = p.at === 'lamp' || L.madePage(list);
      const later = coming(list, s);
      if (later && drawn?.key === sceneKey(list, s)) ({ items, show, keys, cut, tags, over, scene: shown } = drawn);
      else {
        if (p.at === 'lamp' && s.view === 'car' && s.rows[0]?.kind === 'led') lampPanes(list, show, null, true, p.key);
        if (s.rows.length && own) cut = lampScene(list, s, items, show, keys);
        if (p.at === 'lamp' && !later) drawn = { key: sceneKey(list, s), scene: s, items, show, keys, cut, tags, over };
      }
      if (!s.rows.length || !own) lampPanes(list, show, s, false);
    }
    // The glass and LEDs, only when they are others than those in view.
    const key = items.map((i) => `${i.key} ${idOf(i.mesh)} ${i.color} ${i.opacity} ${i.cut ? 1 : 0} ${(i.pose ?? HERE).map((v) => v.toFixed(2)).join()}`).join('|') + showing;
    if (key !== itemsNow) viewport.setGlass(items.length ? items : null), (itemsNow = key);
    viewport.showPanes(show);
    viewport.groundGroup.visible = p.at !== 'edit' && p.at !== 'corners';
    if (JSON.stringify(cut) !== JSON.stringify(cutNow) || (cut && newBody)) (cutNow = cut), api.section();
    newBody = false;
    aim(shown);
    drawSay(list, s);
    drawBar(list, s);
    legend.hidden = !keys.length;
    legend.innerHTML = keys.map(([c, t]) => `<span><i style="background:${c}"></i>${esc(t)}</span>`).join('');
    const two = viewport.split;
    splitLine.hidden = !two;
    heads.forEach((h) => (h.hidden = !two));
    viewport.render();
    work(list, s);
  }
  const numbers = new WeakMap<object, number>();
  let counted = 0;
  const idOf = (m: object) => numbers.get(m) ?? (numbers.set(m, ++counted), counted);
  // The shapes that are drawn, kept while they are the same.
  const shapes = new Map<string, Mesh>();
  const shape = (key: string, make: () => Mesh) => {
    const m = shapes.get(key) ?? make();
    last(shapes, key, m, 30);
    return m;
  };

  /** Turn the car, when the page or what it shows is another. */
  function aim(s: Scene | null) {
    if (!s) return void (aimed = '');
    const key = `${s.key} ${small()} ${api.bodyKey()}`;
    if (key === aimed) return;
    aimed = key;
    const b = bounds();
    if (s.split) viewport.setSplit([P.endLook(b, 'front'), P.endLook(b, 'rear')]);
    else if (s.look) viewport.look(s.look);
    api.viewTurned();
  }

  /** A painted lamp on the car: white where it is painted; one with a line round it is only that line, and one that is a hole stays open. */
  function painted(r: LampRow, x: LampSide, mesh: GlassMesh | null, much: number): Pick<PaneItem, 'mesh' | 'lines' | 'color' | 'opacity' | 'line' | 'wide'> {
    const line = x.say?.mark === 'line';
    return { mesh: r.hole ? null : mesh, lines: mesh ? glassRim(mesh) : [x.curve], color: WHITE, opacity: r.hole ? 0 : line ? 0.12 : x.done && x.step ? much * 0.65 : much, line: WHITE, wide: line ? 5 : 2 };
  }
  /** The lamps in the list: blue where chosen, yellow while there is a question. */
  function lampPanes(list: LampList, show: PaneItem[], s: Scene | null, quiet: boolean, not = '') {
    const now = quiet ? null : (askNow(list)?.key ?? pickNow(list) ?? null);
    for (const r of list.rows) {
      if (r.key === not) continue;
      const here = r.key === now || (!quiet && picked === null && !r.ask), half = r.end === 'rear' ? 1 : 0;
      for (const x of r.on) {
        const say = x.say;
        const [color, opacity, edge] = r.ask ? [AMBER, 0.5, AMBER] : here && !say ? [BLUE, 0.18, WHITE] : say ? [BLUE, 0.5, BLUE] : [BLUE, 0.16, 0x8cc6ff];
        const g = x.outline && panes.get(W.outlineKey(x.outline));
        if (r.kind === 'led') ring(list, r, x, viewport.split || s?.split ? half : 0);
        else if (x.curve.length && !r.ask && say?.make === 'paint') show.push({ key: r.key, side: x.side, ...painted(r, x, g ?? null, quiet ? 0.2 : 0.45) });
        else if (x.curve.length) show.push({ key: r.key, side: x.side, mesh: g ?? null, lines: g ? glassRim(g) : [x.curve], color, opacity: quiet ? Math.min(0.2, opacity) : opacity, line: here && !r.ask ? WHITE : edge });
      }
      for (const o of r.ask?.whole ?? []) show.push({ key: r.key, side: '', mesh: null, lines: [W.outlineCurve(o, 0.3)], color: WHITE, opacity: 0, dashed: true, wide: 3 });
      if (quiet) continue;
      if (r.ask?.whole.length) {
        const seen = r.on[0]!, other = W.middleOf(r.ask.whole.at(-1)!.points);
        tags.push({ at: seen.at, text: 'Yellow: one part of it', cls: 'amber', off: [0, -120] }, { at: other, text: 'White dashes: the whole lamp', off: [0, 100] });
        continue;
      }
      const t = L.lampTag(list, r), x = r.on.at(-1)!, bad = !r.ask && r.on.some((y) => y.blocked);
      tags.push({ at: x.at, normal: x.normal, text: `${t.title}${r.ask ? '?' : ''}`, small: L.tagWhy(list, r) || t.text, cls: r.ask ? 'amber' : bad ? 'red' : here ? 'pick' : '', off: r.end === 'rear' ? [-60, -100] : [60, -95], half });
    }
  }
  /** The orange ring of an LED that is put on by hand. */
  function ring(list: LampList, r: LampRow, x: LampSide, half: number) {
    const d = L.ledPlace(list, x)?.led.d ?? 3;
    over.push(() => {
      const at = holding?.key === r.key ? (x.side === holding.side ? holding.at : mirrorPoint(holding.at)) : x.at;
      if (holding?.key !== r.key && !off(r) && !viewport.sees(at, x.normal, 0.05, half)) return '';
      const [cx, cy] = at2(at, half), up = at2(plus(at, W.planeOf(x.normal).v, d / 2 + 0.6), half), wide = Math.max(14, Math.min(40, 1.8 * Math.hypot(up[0] - cx, up[1] - cy)));
      return `<circle cx="${cx}" cy="${cy}" r="${wide}" fill="none" stroke="#10151c" stroke-opacity=".6" stroke-width="5"/><circle cx="${cx}" cy="${cy}" r="${wide}" fill="none" stroke="#ffb347" stroke-width="2.6"/>`;
    });
  }

  /** One lamp, or those at one end once they are made: in the car, taken out or cut through. */
  function lampScene(list: LampList, s: Scene, items: GlassItem[], show: PaneItem[], keys: [string, string][]): SectionCut | null {
    const p = page.at === 'lamp' ? page : null, away = bounds().size[0] * 0.066, waiting = needsCut(list, s) && showing === 'built';
    let cut: SectionCut | null = null;
    for (const r of s.rows) {
      const c = asCut(list, r), say = sayOf(r), sides = p && s.view === 'cut' ? r.on.filter((x) => x.side === p.sides || (p.sides === 'both' && x === r.on[0])) : s.view === 'cut' ? [r.on[0]!] : r.on, half = s.split && r.end === 'rear' ? 1 : 0;
      // The one the words stand at: where the user clicked, or the one the view looks at.
      const eye = s.look?.eye ?? [r.end === 'front' ? -1 : 1, 0, 0], faces = (x: LampSide) => x.normal[0] * eye[0] + x.normal[1] * eye[1] + x.normal[2] * eye[2];
      const lead = (r.kind === 'led' && sides.find((x) => x.side === homeOf(r))) || sides.reduce((a, x) => (faces(x) > faces(a) + 1e-6 ? x : a), sides[0]!);
      for (const x of sides) {
        const y = c.row.on.find((q) => q.side === x.side)!, g = glassOf(c.list, y), led = placeOf(list, x), out = unit(x.normal), first = x === lead;
        const bad = x.blocked === 'led', big = x.blocked === 'lens';
        if (s.view === 'car' && (waiting || !say || !x.say || say.make === 'paint' || (!g && (x.say.make === 'glass' || x.say.make === 'glassled')))) {
          const m = x.outline && panes.get(W.outlineKey(x.outline)), wait = !p && waits(r);
          if (r.kind === 'lamp' && x.curve.length) show.push({ key: r.key, side: x.side, ...(x.say?.make === 'paint' && !wait ? painted(r, x, m ?? null, 0.62) : { mesh: m ?? null, lines: m ? glassRim(m) : [x.curve], color: wait ? AMBER : BLUE, opacity: x.say || wait ? 0.5 : 0.18, line: wait ? AMBER : x.say ? BLUE : WHITE }) });
        } else if (r.kind === 'lamp' && s.view === 'car' && p && x.curve.length) show.push({ key: r.key, side: x.side, mesh: null, lines: [x.curve], color: BLUE, opacity: 0, line: BLUE });
        if (g && !waiting) items.push({ key: `glass ${x.id}`, mesh: g.mesh, color: BLUE, opacity: 0.55, ...(s.view === 'out' ? { pose: moved(out.map((v) => v * away) as Vec3) } : s.view === 'cut' ? { cut: true, face: CUT_GLASS } : {}) });
        if (led && !waiting && s.view !== 'out') items.push({ key: `led ${x.id}`, mesh: shape(`led ${JSON.stringify([led.tip, led.dir, led.led, led.wires])}`, () => P.ledMesh(led.tip, led.dir, led.led, Math.max(0.4, Math.min(led.wires * 0.6, led.led.length * 0.6)))), color: bad ? RED : LED, opacity: 1 });
        if (x.say?.make === 'lens' && (!x.blocked || (big && first && s.view === 'out')) && !waiting) {
          const seat = plus(x.at, out, -list.sizes.lensDeep), up = s.view === 'out' && first;
          items.push({ key: `lens ${x.id}`, mesh: shape(`lens ${JSON.stringify([seat, out, x.say.lens])}`, () => P.lensMesh(seat, out, x.say!.lens!)), color: big ? RED : LENS, opacity: 0.8, ...(up ? { pose: moved(out.map((v) => v * away * 0.8) as Vec3) } : s.view === 'cut' ? { cut: true, face: LENS } : {}) });
        }
        if (r.kind === 'led' && s.view === 'car') ring(list, r, x, half);
        if (s.view === 'out') outTags(list, r, x, first, g?.part ?? null, out, away);
        else if (s.view === 'cut') {
          cut = { axis: 'y', at: led ? led.tip[1] + led.dir[1] * led.led.length * 0.5 : x.at[1], flip: x.side === 'right', white: true };
          cutTags(list, r, x, led, g?.part ?? null);
          keys.push(...(led ? [[bad ? '#e5605a' : '#f3b24a', bad ? 'LED that does not fit' : 'LED'] as [string, string]] : []), ...(g ? [['#5aa7f7', 'glass'] as [string, string]] : []), ...(x.say?.make === 'lens' ? [['#a9d4ff', 'your lens'] as [string, string]] : []), ['#e4e8ee', 'the body, cut']);
        } else if (p) carTags(list, r, x, first);
      }
      // (A list that is made: the names of the lamps.)
      if (!p && s.view === 'car') {
        const t = L.lampTag(list, r), x = r.on.at(-1)!;
        tags.push({ at: x.at, normal: x.normal, text: t.title, small: L.tagWhy(list, r) || t.text, cls: r.on.some((y) => y.blocked) ? 'red' : '', off: r.end === 'rear' ? [-60, -100] : [60, -95], half });
      }
    }
    if (s.view !== 'car' && waiting) return null;
    return cut;
  }
  function outTags(list: LampList, r: LampRow, x: LampSide, first: boolean, part: L.LampList['glass'] extends infer G ? (NonNullable<G> extends { parts: (infer Q)[] } ? Q | null : never) : never, out: Vec3, away: number) {
    const lens = x.say?.make === 'lens', to = lens ? away * 0.8 : away;
    if (lens ? first && !x.blocked : part) over.push(() => H.arrow(at2(plus(x.at, out, to - (lens ? 1.9 : 1.4))), at2(plus(x.at, out, 1.8))));
    if (x.blocked === 'lens') return void (first && tags.push({ at: plus(x.at, out, to), text: `${x.say!.lens} mm lens`, small: r.hole ? `${r.floor ? 'a hollow' : 'an open hole'} has no seat for it` : 'bigger than the lamp', cls: 'red', off: [-20, 100] }));
    if (lens) return void tags.push(first ? { at: plus(x.at, out, to), text: 'Your bought lens', small: `${x.say!.lens} mm wide`, off: [-20, 100] } : { at: x.at, text: 'In its seat', small: 'flat floor, glue it in', off: [40, 110] });
    if (!part || !first) return;
    const t = L.glassTag(list, part, fmt), low = x.curve.length ? x.curve.reduce((a, q) => (q[0] * (r.end === 'front' ? 1 : -1) - q[2] * 0.4 > a[0] * (r.end === 'front' ? 1 : -1) - a[2] * 0.4 ? q : a)) : x.at;
    tags.push({ at: plus(x.at, out, away), text: t.title, small: t.text, off: [-10, 105] });
    if (!part.hole) tags.push({ at: plus(plus(low, [x.at[0] - low[0], x.at[1] - low[1], x.at[2] - low[2]], 0.12), out, -list.sizes.glass), text: 'The ledge you glue it on', ...(x.notes.includes('ledge') ? { small: 'a part of it is left out', cls: 'amber' } : {}), off: [150, -70] });
  }
  function carTags(list: LampList, r: LampRow, x: LampSide, first: boolean) {
    const s = x.say;
    if (r.kind === 'led') return void tags.push(first || x.blocked ? { at: x.at, ...(off(r) ? {} : { normal: x.normal }), text: first ? L.lampTag(list, r).title : 'Other side', small: x.blocked ? L.ledWhy(x) : 'you clicked here', cls: x.blocked ? 'red' : 'pick', off: [first ? -30 : 40, 120] } : { at: x.at, normal: x.normal, text: 'Other side, same place', off: [40, 120] });
    if (s?.make === 'paint' && s.mark !== 'none') return void tags.push(first ? { at: x.at, normal: x.normal, text: s.mark === 'dent' ? `A dent, ${fmt(list.sizes.dent, 2)} deep` : `A line round it, ${fmt(list.sizes.line, 2)} wide`, small: s.mark === 'dent' ? 'white shows where you paint' : 'paint inside it', off: [10, 115] } : { at: x.at, normal: x.normal, text: 'Other side, the same', off: [-10, 115] });
    const t = L.lampTag(list, r), bad = L.tagWhy(list, r);
    if (bad) return void (first && tags.push({ at: x.at, text: t.title, small: bad, cls: 'red', off: [10, 105] }));
    if (first || r.apart) tags.push({ at: x.at, normal: x.normal, text: r.apart ? `${r.one}, ${x.side}` : t.title, small: r.apart ? L.sayText(s) || 'not chosen yet' : t.text, cls: 'pick', off: [10, 105] });
  }
  /** What is what in the cut; with a tab of sizes open, the sizes instead. */
  function cutTags(list: LampList, r: LampRow, x: LampSide, led: ReturnType<typeof L.ledPlace>, glass: { thick: number } | null) {
    const free = !led ? 0 : led.verdict.is === 'tight' && led.verdict.left < led.wires ? led.verdict.left : led.wires;
    const z = list.sizes, out = unit(x.normal), v = W.planeOf(x.normal).v, tall = tallOf(x) / 2, say = x.say, bad = x.blocked === 'led';
    // (The middle of the lamp's own height, there where it is cut.)
    const open = document.querySelector('#panel .sec.open [data-field^="lm-z-"], #panel .sec.open [data-field^="lm-l-"]'), d = led?.dir ?? (out.map((q) => -q) as Vec3), up = unit(plus([0, 0, 1], d, -d[2])), l = led?.led, on = (deep: number, high: number): Vec3 => plus(plus(led?.tip ?? x.at, d, deep), up, high);
    if (open && !bad) {
      const at: Record<string, [Vec3, Vec2]> = {
        ...(l && led ? { d: [on(l.length * 0.55, -l.d * 0.25), [30, 140]], length: [on(l.length * 0.55, -l.d * 0.25), [30, 140]], collar: [on(l.length - l.collarLong / 2, -l.collar * 0.45), [-90, 105]], collarLong: [on(l.length - l.collarLong / 2, l.collar * 0.45), [-110, -90]], wires: [on(l.length + led.wires * 0.6, 0), [-30, 130]], ledRoom: [on(l.length * 0.35, l.d / 2 + z.ledRoom / 2), [-10, -220]], holder: [on(l.length * 0.6, l.d / 2 + z.ledRoom + z.holder * 0.6), [10, -105]], ...(say?.glow ? { skin: [plus(x.at, out, -z.skin / 2), [110, -70]] } : {}) } : {}),
        // (A hole of the model has no ledge and no room for glue: its glass is as thick as the hole is deep.)
        ...(glass && r.hole ? { glass: [plus(x.at, v, -tall * 0.15), [150, 60]], room: [plus(x.at, v, tall), [120, -60]] } : glass ? { glass: [plus(x.at, v, -tall * 0.15), [150, 60]], room: [plus(x.at, v, tall), [120, -60]], glue: [plus(plus(x.at, v, -tall * 0.94), out, -z.glass - z.glue / 2), [130, 100]], ledge: [plus(plus(x.at, v, z.ledge / 2 - tall), out, -z.glass - z.glue - 0.05), [-190, 40]], wall: [plus(plus(x.at, v, tall + 0.15), out, -z.glass - z.glue - z.wall / 2), [-120, -90]] } : {}),
        ...(say?.make === 'lens' ? { lensDeep: [plus(plus(x.at, v, -(say.lens ?? 3) / 2), out, -z.lensDeep / 2), [130, 80]], lensRoom: [plus(plus(x.at, v, (say.lens ?? 3) / 2 + z.lensRoom / 2), out, -z.lensDeep / 2), [120, -80]], wall: [plus(x.at, out, -z.lensDeep - z.wall / 2), [-130, -70]] } : {}),
        ...(say?.make === 'paint' ? { dent: [x.at, [110, 60]], line: [plus(x.at, v, tall - z.line / 2), [110, -70]] } : {}),
      };
      const said = new Set<string>();
      sized = Object.keys(at).some((k) => L.SIZE_TABS.find((t) => t.tab === tabNow(r))!.fields.some((f) => f.name === k));
      for (const f of L.SIZE_TABS.find((t) => t.tab === tabNow(r))!.fields) {
        const place = at[f.name], text = f.tag(Object.fromEntries(Object.entries(r.hole && glass ? { ...z, glass: glass.thick } : z).map(([k, n]) => [k, shown(n)])) as unknown as L.LampSizes, Object.fromEntries(Object.entries(ledOf(list, r)).map(([k, n]) => [k, shown(n)])) as unknown as LedSize);
        if (!place || said.has(text) || (f.quiet && focused !== f.name)) continue;
        said.add(text);
        const mine = focused === f.name || (focused === 'length' && f.name === 'd');
        tags.push({ at: place[0], text, ...(f.name === 'wires' && led && free < led.wires ? { small: `only ${fmt(free, 1)} here` } : {}), off: place[1], cls: !focused || mine ? 'pick' : 'dim' });
      }
      return;
    }
    if (glass) tags.push({ at: plus(x.at, out, -z.glass * 0.3), text: r.hole ? `Glass fills the ${r.floor ? 'hollow' : 'hole'}` : 'Clear glass', ...(x.notes.includes('shut') ? { small: 'no light gets through it', cls: 'amber' } : x.notes.includes('thin') ? { small: 'the body behind it is thin', cls: 'amber' } : { small: r.hole ? '' : 'from the front' }), off: [10, -130] });
    if (say?.make === 'lens') tags.push({ at: x.at, text: 'Your bought lens', small: `${say.lens} mm wide`, off: [30, -120] });
    if (!l || !led) return;
    const name = `${L.ledName(say!.led!, l)} LED`;
    if (bad) {
      const v2 = led.verdict;
      tags.push({ at: on(l.length * 0.5, l.d * 0.3), text: name, small: L.ledWhy(x), cls: 'red', off: [60, -120] });
      if (v2.why.includes('behind')) tags.push({ at: on(l.length, 0), text: v2.meets === 'wheel' ? 'It meets the wheel well here' : v2.meets === 'chassis' ? 'It meets the chassis here' : 'It meets the car here', cls: 'red', off: [-90, 110] });
      return;
    }
    over.push(() => `<polygon points="${svgPath(P.wiresBox(led.tip, led.dir, l, free).map((q) => at2(q)))}" fill="#f3b24a" fill-opacity=".16" stroke="#f3b24a" stroke-width="1.8" stroke-dasharray="6 5" stroke-linejoin="round"/>`);
    const inFront = !list.body.hollow || say!.back === 'closed';
    const weak = x.notes.includes('holder'), seen = x.notes.includes('seen');
    tags.push({ at: on(l.length * 0.5, l.d / 2 + z.ledRoom + z.holder * 0.8), text: 'The holder', small: weak ? 'thin in places: use enough glue' : seen ? 'it shows from some side' : 'part of the body', cls: weak || seen ? 'amber' : '', off: [0, -105] }, { at: on(l.length * 0.45, -l.d * 0.3), text: name, small: inFront ? 'push it in from the front' : 'push it in from inside the car\nuntil its collar stops', off: [10, 150] }, { at: on(l.length + free * 0.65, -l.d * 0.35), text: 'Room for the wires', small: free < led.wires ? `only ${fmt(free, 1)}` : fmt(free, 1), cls: free < led.wires ? 'amber' : '', off: [-20, 95] });
  }

  /** The line at the foot of the view. */
  function drawSay(list: LampList, s: Scene | null) {
    const p = page, refused = (p.at === 'edit' || p.at === 'corners') && p.refused;
    let say: { bold: string; text: string; icon: string; amber?: boolean } | null = null;
    if (refused) say = { bold: 'Not there.', text: refused, icon: 'warn', amber: true };
    else if (p.at === 'edit') say = p.pick ? ('side' in p.pick ? { bold: 'Drag the yellow knob', text: 'to bend this side. Click a dot to round that corner.', icon: 'line' } : { bold: 'Drag the dot', text: 'to move this corner. Click a bar to bend a side.', icon: 'line' }) : p.fresh ? { bold: 'Drag the lamp', text: 'to its place. Then drag the dots and bars to fit.', icon: 'line' } : { bold: 'Drag a dot or a bar.', text: 'Click one to round a corner or bend a side.', icon: 'line' };
    else if (p.at === 'corners') say = p.points.length < 3 ? { bold: p.points.length ? 'Click the next corner.' : 'Click the first corner', text: p.points.length ? '' : 'of the lamp on the car.', icon: 'line' } : { bold: 'Click the next corner,', text: 'or the green one to finish.', icon: 'line' };
    else if (p.at === 'add') say = p.busy ? { bold: p.puts ? 'Putting it on…' : 'Following the edge…', text: '', icon: 'bulb' } : p.edges.length ? { bold: 'Not the lamp?', text: p.edges.length > 1 ? 'Try the next edge, or put a ready shape on.' : 'Put a ready shape on.', icon: 'bulb' } : p.none ? { bold: 'Pick a ready shape', text: 'and it lands on this spot.', icon: 'bulb' } : { bold: p.puts === 'led' ? 'Click where the LED goes.' : p.puts ? 'Click where its middle goes.' : 'Click a lamp on the car.', text: p.puts ? 'You can turn the car first.' : 'Anvil looks for its edge.', icon: 'target' };
    else if (list.kind === 'looking' || list.body.waiting) say = failed ? null : { ...L.headLine(list), icon: 'bulb' };
    else if (list.kind === 'empty') say = { bold: 'Click a lamp on the car.', text: 'Anvil looks for its edge.', icon: 'bulb' };
    else if (s && !list.checking && needsCut(list, s) && !cutReady(list, s)) say = { bold: 'Cutting it open to show you…', text: 'Your car is not changed.', icon: 'bulb' };
    else if (p.at === 'lamp') {
      const r = L.rowOf(list, p.key);
      if (list.checking) say = { bold: 'Looking what fits…', text: '', icon: 'bulb' };
      else if (r?.kind === 'led' && s?.view === 'car') say = { bold: 'Drag a ring', text: 'to move it. It works anywhere: a grille, the roof.', icon: 'bulb' };
      else if (s?.view === 'cut' && sized) say = { bold: 'Click a size', text: 'and the car shows what it is.', icon: 'look' };
    }
    sayBox.hidden = !say;
    sayBox.classList.toggle('amber', !!say?.amber);
    if (say) sayBox.innerHTML = `${api.icon(say.icon)}<span><b>${esc(say.bold)}</b> ${esc(say.text)}</span>`;
  }
  function drawBar(list: LampList, s: Scene | null) {
    const p = page, made = p.at === 'list' && !!L.madePage(list), r = p.at === 'lamp' ? L.rowOf(list, p.key) : null, V: Record<LampView, string> = { car: 'In the car', out: 'Taken out', cut: 'Cut through' };
    const makes = made ? list.rows.map((x) => sayOf(x)?.make).filter((m) => m && m !== 'paint') : [];
    const views: LampView[] = r && (L.nowhere(r) || L.tagWhy(list, r)) ? [] : r ? P.viewsFor(sayHere(r)?.make ?? null, shut(r, sayHere(r)?.make ?? null), ready(list)) : made && makes.length ? ['car', ...(makes.some((m) => m !== 'led') ? (['out'] as const) : []), 'cut'] : [];
    const ends2 = (p.at === 'add' || (p.at === 'list' && list.kind === 'lamps')) && !list.body.waiting;
    const seg = (l: [string, string, boolean][], what: string) => `<div class="seg">${l.map(([k, t, o]) => `<button type="button" class="${o ? 'on' : ''}" aria-pressed="${o}" ${act(what, k)}>${t}</button>`).join('')}</div>`;
    const now = s?.view ?? 'car', end: string = s?.rows[0] && s.view !== 'car' ? s.rows[0].end : (s?.key.match(/^ends (\w+)/)?.[1] ?? '');
    const which = ends2 ? seg([...(small() || now !== 'car' ? [] : ([['both', 'Front and rear', end === 'both' && viewport.split]] as [string, string, boolean][])), ['front', 'Front', end === 'front'], ['rear', 'Rear', end === 'rear']], 'ends') : '';
    const html = [views.length > 1 ? seg(views.map((v) => [v, V[v], v === now]), 'view') : '', which].filter(Boolean).join('<i class="v"></i>');
    barBox.hidden = !html;
    if (barBox.dataset.is !== html) (barBox.innerHTML = html), (barBox.dataset.is = html);
    sayBox.classList.toggle('up', !!html);
  }

  // Done again each time the view is drawn.
  function frame() {
    if (!active) return;
    const wide = host.clientWidth, high = host.clientHeight, two = viewport.split;
    // (A view button of the app was pressed: one view again.)
    if (!two && !splitLine.hidden) (splitLine.hidden = true), heads.forEach((h) => (h.hidden = true));
    const r0 = host.getBoundingClientRect(), boxes = [...host.querySelectorAll('.float, .strip'), barBox, sayBox, legend, ...heads].map((b) => b.getBoundingClientRect()).filter((b) => b.width > 0).map((b) => ({ x0: b.left - r0.left - 4, x1: b.right - r0.left + 4, y0: b.top - r0.top - 4, y1: b.bottom - r0.top + 4 }));
    let art = ed.marks() + over.map((f) => f()).join(''), html = '';
    if (page.at === 'corners' && page.points.length >= 3) {
      // (Never over a corner, nor where the next one goes.)
      const { points, half } = page, on = points.map((q) => at2(q, half)), y0 = Math.min(...on.map((q) => q[1])), y1 = Math.max(...on.map((q) => q[1]));
      for (const [x, y] of on) boxes.push({ x0: x - 14, x1: x + 14, y0: y - 14, y1: y + 14 });
      tags = [{ at: points[0]!, text: 'Click here to finish', half: half ?? 0, off: [0, on[0]![1] < (y0 + y1) / 2 ? Math.min(-46, y0 - on[0]![1] - 34) : Math.max(46, y1 - on[0]![1] + 34)] }];
    }
    else if (page.at === 'corners') tags = [];
    for (const t of [...tags].sort((a, b) => Number(!!b.cls) - Number(!!a.cls))) {
      const half = two ? (t.half ?? 0) : 0;
      if (t.normal && !viewport.sees(t.at, t.normal, 0.03, half)) continue;
      const [x, y] = at2(t.at, half), left = two && half ? wide / 2 : 0, right = two && !half ? wide / 2 : wide;
      if (x < left - 4 || x > right + 4 || y < 0 || y > high) continue;
      const lines = (t.small ?? '').split('\n').filter(Boolean), w = Math.max(t.text.length * 6.4, ...lines.map((l) => l.length * 5.6)) / 2 + 10, h = 12 + lines.length * 7.5, [ox, oy] = t.off ?? [0, 0];
      const tries: Vec2[] = [];
      for (const [sx, sy] of [[1, 1], [-1, 1], [1, -1], [-1, -1], [1.7, 0.6], [-1.7, 0.6], [1.7, -0.6], [-1.7, -0.6], [2.4, 0.2], [-2.4, 0.2]] as const) for (const d of [0, 22, -22]) tries.push([Math.min(Math.max(x + ox * sx, left + w + (left ? 8 : 74)), right - w - 8), y + oy * sy + d]);
      for (const [nx, ny] of tries) {
        const b = { x0: nx - w, x1: nx + w, y0: ny - h, y1: ny + h };
        if (b.y0 < 4 || b.y1 > high - 4 || boxes.some((q) => b.x0 < q.x1 && b.x1 > q.x0 && b.y0 < q.y1 && b.y1 > q.y0)) continue;
        boxes.push(b);
        if (t.off) art += `<path d="M${x.toFixed(1)} ${y.toFixed(1)}L${nx.toFixed(1)} ${ny.toFixed(1)}" stroke="#fff" stroke-opacity="${t.cls === 'dim' ? 0.25 : 0.65}" stroke-width="1.4"/><circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="3" fill="#fff"/>`;
        html += `<div class="nm ${t.cls ?? ''}" style="left:${nx.toFixed(1)}px;top:${ny.toFixed(1)}px">${esc(t.text)}${lines.length ? `<small>${lines.map(esc).join('<br>')}</small>` : ''}</div>`;
        break;
      }
    }
    svg.innerHTML = art;
    tagBox.innerHTML = html;
  }
  viewport.onDrawn.push(frame);

  // ---------------------------------------------------------- the mouse

  let press: Vec2 | null = null,
    // The ring that is held.
    holding: { key: string; side: Side; at: Vec3; normal: Vec3; moved: boolean } | null = null;
  function ringAt(e: MouseEvent): { r: LampRow; x: LampSide } | null {
    if (page.at !== 'lamp') return null;
    const r = L.rowOf(listNow(), page.key), [x, y] = ed.here(e);
    if (r?.kind !== 'led') return null;
    const s = r.on.find((q) => { const a = at2(q.at); return Math.hypot(a[0] - x, a[1] - y) < 44 && (off(r) || viewport.sees(q.at, q.normal, 0.05)); });
    return s ? { r, x: s } : null;
  }
  const lost = () => { const r = page.at === 'lamp' ? L.rowOf(listNow(), page.key) : null; return !!r && L.nowhere(r); };
  const inCar = () => !cutNow && !(page.at === 'lamp' && page.view && page.view !== 'car' && !lost());
  canvas.addEventListener('pointerdown', (e) => {
    press = null;
    if (e.button !== 0 || !free()) return;
    press = [e.clientX, e.clientY];
    if (ed.down(e)) return;
    const h = inCar() ? ringAt(e) : null;
    if (!h) return;
    e.stopImmediatePropagation();
    canvas.setPointerCapture(e.pointerId);
    holding = { key: h.r.key, side: h.x.side, at: h.x.at, normal: h.x.normal, moved: false };
  }, true);
  canvas.addEventListener('pointermove', (e) => {
    if (!active || ed.move(e)) return;
    if (holding) {
      e.stopImmediatePropagation();
      if (!holding.moved && press && Math.hypot(e.clientX - press[0], e.clientY - press[1]) < 4) return;
      const hit = viewport.pick(e);
      if (hit) Object.assign(holding, { at: hit.point.toArray() as Vec3, normal: hit.normal.toArray() as Vec3, moved: true }), viewport.render();
      return;
    }
    if (e.buttons || !free()) return;
    if (page.at === 'corners') {
      page.mouse = ed.here(e);
      if (page.points.length) viewport.render();
    }
    canvas.style.cursor = ed.cursor(e) || (page.at === 'add' || page.at === 'corners' ? 'crosshair' : page.at === 'edit' ? '' : inCar() && ringAt(e) ? 'grab' : viewport.pickPane(e)?.key ? 'pointer' : '');
  }, true);
  canvas.addEventListener('pointerup', (e) => {
    if (ed.up(e)) return;
    const from = press, h = holding;
    press = holding = null;
    if (h?.moved) {
      e.stopImmediatePropagation();
      const l = listNow(), r = L.rowOf(l, h.key);
      if (r) keep(L.moveLed(l, r, h.at, h.normal));
      return;
    }
    if (!from || e.button !== 0 || !free() || Math.hypot(e.clientX - from[0], e.clientY - from[1]) > 4) return;
    const p = page;
    if (p.at === 'add') return void clickCar(p, e);
    if (p.at === 'corners') return void (ed.clickCorner(p, e) && void finish(p));
    if (p.at === 'edit') return void (p.pick && ((p.pick = null), api.renderPanel()));
    const l = listNow(), at = viewport.pickPane(e), r = at && L.rowOf(l, at.key);
    // (An empty car: the click is on the lamp Anvil did not see.)
    if (l.kind === 'empty' && p.at === 'list') return startAdd(), void (page.at === 'add' && void clickCar(page, e));
    if (r && r.key !== (p.at === 'lamp' ? p.key : '')) run(`row|${r.key}`);
  }, true);
  // A size that is clicked is shown on the car.
  document.querySelector('#panel')!.addEventListener('focusin', (e) => {
    const m = /^lm-[zl]-(\w+)$/.exec((e.target as HTMLElement).dataset?.field ?? '');
    if (!active || !m || focused === m[1]) return;
    focused = m[1]!;
    draw();
  });
  // (More opened or folded: its sizes come or go on the car.)
  document.querySelector('#panel')!.addEventListener('click', (e) => {
    if (active && (e.target as Element).closest?.('.sec-t')) setTimeout(() => active && api.project() && draw());
  });

  /** Keys while the panel is open. True: it was for here. */
  function key(e: KeyboardEvent): boolean {
    if (!active || page.at === 'list') return false;
    const p = page;
    if (e.key === 'Escape') {
      if (p.at === 'edit' && p.pick) (p.pick = null), api.renderPanel();
      else run('back');
      return true;
    }
    if (e.key === 'Enter' && !(e.target as Element)?.closest?.('button, a, input, select')) {
      // (No row: Anvil is looking for the lamps again.)
      const list = listNow(), r = p.at === 'lamp' ? L.rowOf(list, p.key) : null;
      if (p.at === 'edit' || (r && !L.doneLine(list, r).blocked)) run('done');
      else if (p.at === 'corners' && p.points.length >= 3) run('finish');
      else if (p.at === 'add' && p.edges.length) run('use');
      return true;
    }
    if (e.key === 'Backspace' || e.key === 'Delete') {
      if ((p.at === 'corners' && p.points.length) || (p.at === 'edit' && p.pick && 'corner' in p.pick)) return run('uncorner'), true;
    }
    return false;
  }
  /** Undo on a page with an outline takes the last change to it back first. False: the project's own last change is to be undone. */
  function undo(): boolean {
    if (!active) return false;
    if (page.at === 'corners' && page.points.length) return run('uncorner'), true;
    if (page.at === 'edit') return ed.step(page) || (page.fresh ? (go({ at: 'list' }), true) : (go({ at: 'list' }), false));
    if (page.at === 'add') return go({ at: 'list' }), true;
    return false;
  }
  const redo = (): boolean => active && page.at === 'edit' && ed.step(page, false);

  /** The body was built for another reason, and the lamps were cut for the chassis as it stands now: that is said, once. */
  function cutAgain() {
    const s = step()?.params as { beside?: string | null } | undefined, mine = api.project()?.steps.find((x) => x.enabled && x.type === 'lamps'), was = (mine?.params as { beside?: string | null } | undefined)?.beside, now = s?.beside;
    // (The first build of a car that is opened does not know where the chassis stands yet: it is built once more.)
    if (!mine || now === undefined || now !== api.chassis()) return;
    const since = L.chassisSince(was, now);
    if (!since) return;
    api.quiet(() => (mine.params = { ...mine.params, beside: now } as typeof mine.params));
    if ((mine.params as unknown as LampsParams).lamps.some((l) => l.led)) api.toast(`${since} since the lamps were made, so Anvil cut them again for it. Look at the LEDs in Lamps.`);
  }

  // ---------------------------------------------------------- opening and leaving

  /** After each time the panel is drawn. on: this panel is the one that shows. */
  function sync(want: boolean) {
    if (!want) {
      if (!active) return;
      const p = page, project = api.project();
      if (p.at === 'edit' && !p.fresh && p.undo.length && project && api.result()) {
        const l = listNow(), r = L.rowOf(l, p.key), c = r && L.setLampOutline(l, r, p.draft.outline);
        if (c) queueMicrotask(() => api.project() === project && api.commit(() => store(c), false));
      }
      active = false;
      page = { at: 'list' };
      press = holding = naming = null;
      picked = undefined;
      ends = null;
      aimed = itemsNow = focused = '';
      tags = [];
      over = [];
      layer.hidden = true;
      canvas.style.cursor = '';
      viewport.setGlass(null);
      viewport.showPanes(null);
      if (cutNow) (cutNow = null), api.section();
      if (showing !== 'built') (showing = 'built'), api.showBody(null);
      viewport.setSplit(null);
      viewport.groundGroup.visible = true;
      if (standing) viewport.goBack(standing), (standing = null), api.viewTurned(true);
      ed.fresh();
      return;
    }
    if (!active) {
      if (api.result()) standing = viewport.standing();
      // (Not in the middle of what was open before.)
      document.querySelector('#panel')!.scrollTop = 0;
    }
    active = true;
    layer.hidden = false;
    draw();
  }

  return {
    panel,
    act: run,
    field: fieldSet,
    key,
    undo,
    redo,
    sync,
    /** The cut through the car this panel shows. */
    section: () => (active ? cutNow : null),
    get open() {
      return active;
    },
    /** "Look again" was pressed: what the api could not tell is asked again too. Once. */
    lookAgain() {
      const was = again;
      again = false;
      return was;
    },
    /** The built body is in view again. */
    bodyShown() {
      showing = 'built';
      itemsNow = '';
      cutAgain();
    },
    /** Another body was opened. */
    reset() {
      page = { at: 'list' };
      picked = undefined;
      ends = null;
      listView = 'car';
      tab = null;
      lastEnd = null;
      failed = whole = standing = naming = glassSaved = fits = settled = drawn = typed = null;
      started = false;
      chosen = null;
      aimed = itemsNow = answered = '';
      for (const m of [found, glasses, cuts, panes, unable, shapes]) m.clear();
    },
    /**
     * The body changed under the lamps of the Lamps step: they stay, on the new body. lost: those that fit it no more. stepsOf: the steps of the body with
     * this mark, null when it is not known. Null when Anvil cannot look.
     * They come from the body where the user chose them, not from the last one: a lamp that did not fit in between is made again as soon as it fits.
     */
    async carry(stepsOf: (on: string) => Step[] | null): Promise<LampsCarried | null> {
      const project = api.project()!, params = lampsMade(), here = choices(), same0 = chosen && L.lampsKey(chosen.now, chosen.step) === L.lampsKey(here, params) && stepsOf(chosen.on);
      const from: LampsCarried['from'] = same0 ? chosen! : { choices: here, had: new Map([...(chosen ? L.stillWanted(here, chosen) : []), ...L.stepSides(here, params)]), on: params?.on ?? chosen?.at ?? '' };
      const { had } = from, was = stepsOf(from.on), key = api.bodyKey(), same = () => api.project() === project && !api.busy() && api.bodyKey() === key;
      try {
        await search();
        const set = found.get(key), old = from.choices, ask = L.lampsToCarry(old);
        if (!set || !same()) return null;
        const now = await api.carry(was, ask.outlines, ask.spots), moved = L.movedLamps(old, now);
        if (!same()) return null;
        const { waiting: _, ...b2 } = body(), got = L.carryLamps(set, moved.choices, moved.sure, b2);
        // What fits on the new body, so that each lamp is made as it was asked.
        const now2 = () => L.lampList(set, got.choices, fits, b2, { memory });
        for (let i = 0, q = L.fitQuery(now2()); q && i < 16; i++, q = L.fitQuery(now2())) {
          const { key: _, ...params } = q;
          fits = L.addFits(fits, q, await api.fit(params));
        }
        if (!same()) return null;
        const { step: made, lost } = L.followStep(now2(), had, got.from, now.turned);
        return { choices: got.choices, step: made && { ...made, beside: api.chassis() }, lost, ask: got.ask, from: { choices: from.choices, had, on: from.on }, wanted: L.carriedSides(had, got.from, now.turned) };
      } catch (e) {
        // (The reason first; what follows from it is told by who asked.)
        if (same()) api.toast((e as Error).message, 'bad');
        return null;
      }
    },
    /** They are in the project now, for the body with this mark. */
    carried(c: LampsCarried, mark: string) {
      chosen = { ...c.from, now: c.choices, step: c.step, wanted: c.wanted, at: mark };
    },
    /** There is no step, but lamps are wanted that did not fit the body with this mark. Null: that is not so. */
    keptFrom(): string | null {
      if (!chosen || api.project()?.steps.some((s) => s.type === 'lamps')) return null;
      // (Every choice is the same and yet the step is gone: the user took the lamps out himself.)
      if (chosen.step && L.lampsKey(chosen.now, null) === L.lampsKey(choices(), null)) chosen = null;
      return chosen && L.stillWanted(choices(), chosen).size ? chosen.at : null;
    },
    /** The row of Final check. */
    finalRow(): L.FinalLine {
      const s = step(), r = s && api.result()?.results.find((x) => x.id === s.id), ok = r?.state === 'ok';
      // (Looked for once already: then it is known what fits. It is not looked for just for this line.)
      return L.finalLine(found.has(api.bodyKey()) ? listNow() : null, choices(), api.process(), s ? (s.params as unknown as LampsParams) : null, ok ? (r.info as LampsInfo | undefined) : null, s && !ok ? (r?.error ?? 'They are not made yet.') : undefined, !!s && 'beside' in s.params && ((s.params as { beside?: string | null }).beside ?? null) !== api.chassis());
    },
    /** What it is doing, for checks from outside. */
    state: () => ({ leds: active && api.result() ? listNow().rows.flatMap((r) => r.on.map((x) => [x.id, x.fit?.leds, L.ledPlace(listNow(), x)])) : null, said: active && api.result() ? listNow().rows.map((r) => [r.name, r.state, ...r.on.map((x) => [x.id, x.say?.make, x.say?.led, x.blocked, x.why, x.no.join(), x.notes.join(), !!x.lit])]) : null, active, page: page.at === 'lamp' ? `lamp ${page.key}` : page.at, view: active && api.result() ? (sceneOf(listNow())?.view ?? null) : null, asking: asking.slice(0, 60), searching: !!searching, showing: showing.slice(0, 40), unable: [...unable.values()], checking: active && api.result() ? listNow().checking : null, choices: api.project() ? choices() : null }),
  };
}
export type LampsPanel = ReturnType<typeof createLampsPanel>;
