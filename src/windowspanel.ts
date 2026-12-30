// The Windows panel: it looks for the windows by itself, shows them as blue glass on
// the car and as one list, and takes the user's answers. A window is changed square
// on, by dots, bars and a knob, on a copy and on the body before the cut.
// What it all means (the list, the words, the plan, the outline sums) is in
// geometry/windowlist.ts; main.ts hands in the rest through `api`.
import { fromUnits, toUnits } from './project.ts';
import { escapeHTML as esc } from './build-sheet.ts';
import { mirrorPoint, roundedClosedCurve } from './geometry/curve.ts';
import { CUTTING_STEPS, USUAL_BAND, readBand, readEdge, usualEdge } from './geometry/windows.ts';
import * as W from './geometry/windowlist.ts';
import * as C from './geometry/windowcarry.ts';
import { createOutlineEditor, glassRim as rimOf, glassSpot as spotOf, newCorners, spotRing } from './outlineedit.ts';
import type { ClickedCorners, OutlinePage } from './outlineedit.ts';
import { PLACE_NAMES } from './geometry/trace.ts';
import type { EngineEdge, EngineWindow, FinderSettings, GlassMesh, GlassOutline, WindowGlass, WindowPlace, WindowRole } from './geometry/trace.ts';
import type { BodyNow, ListWindow, Outline, PanelSet, ReadyKind, Side, Sides, WindowChoices, WindowDraft, WindowList, WindowPlan, WindowSizes } from './geometry/windowlist.ts';
import type { BandMade, GlassKind } from './geometry/windows.ts';
import type { MasterInfo, MasterParams } from './geometry/masterhollow.ts';
import type { Mesh, Vec3 } from './geometry/types.ts';
import type { PaneItem, Viewport } from './viewport.ts';
import type { Project, Step } from './project.ts';
import type { Carried, LaidOutline, LaidSpot } from './engine-native/lay.ts';

type Edge = EngineEdge & Partial<EngineWindow>;
/** What main.ts hands the panel. */
export interface WindowsPanelApi {
  project(): Project | null;
  /** The last build: its size and what each step reported. */
  result(): { stats: { bounds: { min: number[]; size: number[] } }; results: { id: string; state: string; info?: unknown }[] } | null;
  /** The steps the body in view was built with (a new list for each build). */
  built(): readonly Step[];
  busy(): boolean;
  /** The pointer looks (no other tool has the left button). */
  looking(): boolean;
  /** The body is built without its last steps for a moment (Chop is open, say): it is about to be built again. */
  partly(): boolean;
  /** The body changed, and Anvil itself is about to make the windows on it again. */
  following(): boolean;
  /** Did the model come as a shell, so that it needs no Hollow for its windows? skin: as a surface without thickness; windows are cut in it the same way. */
  shell(): 'yes' | 'skin' | 'no' | 'waiting' | 'failed';
  /** After Stop or a failure: look at the body again. */
  again(): void;
  /** A look for the windows is done. */
  looked(): void;
  viewport: Viewport;
  find(settings: FinderSettings): Promise<PanelSet>;
  windowAt(q: { from: Vec3; dir: Vec3 } & FinderSettings): Promise<{ edges: Edge[] }>;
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
  /** Put these in the Windows step (none: no step). Inside commit. */
  setStep(windows: W.StepWindow[]): void;
  /** The measurements of the user's in the Windows step, its windows as they are. False: there is no step. Inside commit. */
  resizeStep(): boolean;
  hasStep(): boolean;
  /** The measurements used where the user gave none. */
  sizes(): Required<Omit<WindowSizes, 'band'>>;
  /** The user's own saved measurements, and those Anvil starts with. */
  sets?: { list(): (WindowSizes & { id: string; name: string })[]; usual(): Omit<W.AllSizes, 'band'>; save(name: string, sizes: W.AllSizes): Promise<void>; remove(id: string): Promise<void> };
  render(): void;
  renderPanel(): void;
  head(title: string, text: string): string;
  sec(id: string, title: string, sum: string, body: string): string;
  /** A size in words, in the project's units. */
  size: W.Size;
  num(field: string, value: unknown, units: string, step?: string, attrs?: string): string;
  icon(id: string): string;
  toast(text: string, kind?: string): void;
  goMaster(): void;
  goOrient(): void;
  goGlass(): void;
  goOn(): void;
  /** The view was turned from here: none of the view buttons is on; back: as it was before. */
  viewTurned(back?: boolean): void;
}

interface EditPage extends OutlinePage<WindowDraft> {
  at: 'edit';
  key: string;
  /** A new window: how it came, and where. */
  fresh: { from: 'shape' | 'corners' | 'guess'; kind?: ReadyKind; at: Vec3; normal: Vec3; place: WindowPlace | null } | null;
}
interface AddPage {
  at: 'add';
  place: WindowPlace | null;
  /** Put one on: a click places a ready shape at once. */
  put: boolean;
  busy: boolean;
  spot: { at: Vec3; normal: Vec3 } | null;
  edges: Edge[];
  no: number;
  none: boolean;
}
interface CornersPage extends ClickedCorners {
  at: 'corners';
  place: WindowPlace | null;
  both: boolean;
}
type Page = { at: 'list' } | EditPage | AddPage | CornersPage | { at: 'shapes' };

const BLUE = 0x6fb6ff, LINE = 0x8cc6ff, AMBER = 0xe6b84f, AMBER_LINE = 0xf0c25a;
const GLASS: [GlassKind, string, string][] = [
  ['inside', 'Inside', 'Behind the wall, glued in from inside'],
  ['flush', 'Outside, flush', 'On a small step, level with the body'],
  ['top', 'Outside, on top', 'Over the opening, standing proud'],
  ['setin', 'Set in', 'In the opening, on a small step'],
];
const SHAPES: [ReadyKind, string, string][] = [
  ['windscreen', 'Windscreen', '<path d="M9 3Q22 1 35 3L42 20Q22 24 2 20z"/>'],
  ['side', 'Side', '<path d="M15 3H38L41 21H3z"/>'],
  ['rear', 'Rear', '<path d="M10 4Q22 2 34 4L40 20Q22 22 4 20z"/>'],
  ['round', 'Round', '<circle cx="22" cy="12" r="10"/>'],
];
const FACING: Record<WindowPlace, Vec3> = { windscreen: [-1, -0.75, 0.75], rear: [1, -0.75, 0.75], side: [-0.35, -1, 0.45], roof: [-0.4, -0.5, 1] };
const PLACE_NAME: Record<WindowPlace, string> = { ...PLACE_NAMES, side: 'Side window' };
const r1 = (v: number, d = 1) => Math.round(v * 10 ** d) / 10 ** d;
const lower = (s: string) => s[0]!.toLowerCase() + s.slice(1);

export function createWindowsPanel(api: WindowsPanelApi) {
  const { viewport } = api;
  let page: Page = { at: 'list' },
    // The choices while a new window is being fitted: saved with Done.
    pending: WindowChoices | null = null,
    active = false,
    names = true,
    // The name being typed for a new saved set.
    naming: string | null = null,
    say: { bold: string; text: string; icon: string; amber?: boolean } | null = null;

  // ---------------------------------------------------------- what is known of the car

  // The body before Hollow, as a key: the model and the steps before the first cut.
  const sources = new WeakMap<object, number>();
  let sourcesSeen = 0,
    keyOf: { built: readonly Step[] | null; source: object | null; key: string } = { built: null, source: null, key: '' };
  function bodyKey(): string {
    const built = api.built(), source = api.project()!.source;
    if (keyOf.built !== built || keyOf.source !== source) {
      if (!sources.has(source)) sources.set(source, ++sourcesSeen);
      const on = built.filter((s) => s.enabled), at = on.findIndex((s) => CUTTING_STEPS.has(s.type));
      const key = JSON.stringify([sources.get(source), (at < 0 ? on : on.slice(0, at)).map((s) => [s.type, s.params])]);
      if (key !== keyOf.key) glass.clear(), rough.clear(), (whole = null);
      keyOf = { built, source, key };
    }
    return keyOf.key;
  }
  const choices = () => pending ?? api.project()!.windows ?? W.newChoices();
  // What the engine found, for the last few bodies and strip settings.
  const found = new Map<string, PanelSet>(),
    searches = new Map<string, Promise<void>>();
  let
    failed: { key: string; why: string } | null = null,
    lastSet: { body: string; set: PanelSet } | null = null;
  // (rough: shown from the page a moment ago, still to be asked of the engine.)
  const glass = new Map<string, GlassMesh>(),
    rough = new Set<string>(),
    off = new Map<string, number>();
  let whole: Mesh | null = null,
    wholeAsked = '',
    wholeShown = false;

  const searchKey = (c = choices()) => `${bodyKey()}|${JSON.stringify(W.finderSettings(c))}`;
  /** Look for the windows with these choices: one search for all who ask. */
  function search(c: WindowChoices): Promise<void> {
    const key = searchKey(c), running = searches.get(key);
    if (found.has(key)) return Promise.resolve();
    if (running) return running;
    const body = bodyKey(), from = api.project();
    const job = api
      .find(W.finderSettings(c))
      .then(
        (set) => {
          if (api.project() !== from || bodyKey() !== body) return;
          failed = null;
          found.set(key, { ...set, windows: W.withSoundGlass(set.windows), others: W.withSoundGlass(set.others), ...(set.strips ? { strips: W.withSoundGlass(set.strips) } : {}), ...(set.kept ? { kept: W.withSoundGlass(set.kept) } : {}) });
          if (found.size > 6) found.delete(found.keys().next().value!);
          queueMicrotask(() => api.looked());
        },
        (e: Error) => {
          if (api.project() === from) failed = { key, why: e.message };
          throw e;
        },
      )
      .finally(() => searches.delete(key));
    searches.set(key, job);
    return job;
  }
  function look(key: string) {
    if (searches.size || failed?.key === key || !api.built().length) return;
    void search(choices()).catch(() => {}).finally(() => api.project() && api.renderPanel());
  }
  /** What was found, or null while Anvil looks. A look with other strips keeps the last answer in view meanwhile. */
  function setNow(c = choices()): { set: PanelSet | null; fresh: boolean } {
    const key = searchKey(c), set = found.get(key);
    if (set) {
      lastSet = { body: bodyKey(), set };
      return { set, fresh: true };
    }
    if (!api.busy() && key === searchKey()) look(key);
    return { set: lastSet?.body === bodyKey() ? lastSet.set : null, fresh: false };
  }

  function masterStep() {
    const s = api.built().find((x) => x.enabled && x.type === 'hollow' && (x.params as { method?: string }).method === 'master');
    return s as Step<MasterParams> | undefined;
  }
  // Whether the model came as a shell is looked at once for each body: cutting its windows does not change it.
  const shells = new Map<string, 'yes' | 'skin' | 'no'>();
  function shellNow(): 'yes' | 'skin' | 'no' | null {
    const key = JSON.stringify([bodyKey(), api.built().filter((s) => s.enabled && s.type !== 'windows' && s.type !== 'lamps' && CUTTING_STEPS.has(s.type)).map((s) => s.type)]);
    const known = shells.get(key), now = known == null ? api.shell() : 'no';
    if (known == null && now !== 'waiting' && now !== 'failed') shells.set(key, now);
    return shells.get(key) ?? null;
  }
  function bodyNow(): BodyNow {
    const built = api.built(), report = (id: string) => api.result()?.results.find((r) => r.id === id);
    const hollowed = built.find((s) => s.enabled && s.type === 'hollow' && report(s.id)?.state === 'ok');
    const m = masterStep(), info = m && report(m.id)?.state === 'ok' ? (report(m.id)!.info as MasterInfo | undefined) : undefined;
    const step = built.find((s) => s.enabled && s.type === 'windows'), cutInfo = step && (report(step.id)?.info as { windows?: { id?: string; shut?: boolean }[]; warnings?: string[] } | undefined), cut = cutInfo?.windows;
    const shell = hollowed ? 'no' : shellNow(), waiting = api.busy() || api.partly() ? 'build' : shell == null ? 'look' : api.following() ? 'build' : undefined;
    return {
      hollow: !!hollowed || shell === 'yes' || shell === 'skin',
      ...(shell === 'skin' ? { skin: true as const } : {}),
      ...(waiting ? { waiting } : {}),
      shut: (cut ?? []).filter((w) => w.shut && w.id).map((w) => w.id!),
      said: cutInfo?.warnings ?? [],
      master: m && info ? { windows: info.windows ?? [], strip: m.params.strip ?? null, keepStrips: m.params.keepStrips ?? [] } : null,
      step: (step?.params as { windows?: W.StepWindow[] } | undefined)?.windows ?? null,
    };
  }
  function listWith(c: WindowChoices): WindowList {
    const { set } = setNow(c), body = bodyNow(), key = bodyKey();
    const list = onCar(W.windowList(set, c, body, { glass }));
    // A changed or added outline whose body is another than the one it was made on: does it still fit?
    const away: Record<string, number> = {}, ask: { k: string; points: Vec3[] }[] = [];
    for (const w of list.windows)
      if ((w.own || w.changed) && w.outline && w.saved?.on !== bodyMark()) {
        const k = `${key}|${W.outlineKey(w.outline)}`, d = off.get(k);
        if (d != null) away[w.key] = d;
        else if (!pending && !measuring.has(k)) ask.push({ k, points: w.outline.points });
      }
    if (ask.length && !api.busy()) {
      const job = api.outlinesOff(ask.map((a) => a.points)).then(
        (d) => {
          d.forEach((v, i) => off.set(ask[i]!.k, v));
          if (d.some((v) => v > 0)) api.renderPanel();
        },
        () => {},
      ).finally(() => ask.forEach((a) => measuring.delete(a.k)));
      for (const a of ask) measuring.set(a.k, job);
    }
    const offCar = new Set(list.windows.filter((w) => (w.own || w.changed) && w.outline && !pending && besideCar(w.outline, W.holeUnder(list, w))).map((w) => w.key));
    return offCar.size || Object.values(away).some((v) => v > 0) ? onCar(W.windowList(set, c, body, { glass, away, offCar })) : list;
  }
  // How far the whole edge of an outline lies off the body (mm), by body and outline; asked once.
  // hole: the model's own there, which is closed before the window is cut. What lies within it lies on the car.
  const edges = new Map<string, number>();
  const edgeKey = (o: Outline, hole: Outline | null) => `${bodyKey()}|${W.outlineKey(o)}|${hole ? W.outlineKey(hole) : ''}`;
  function measureEdge(o: Outline, hole: Outline | null): Promise<void> | null {
    const k = edgeKey(o, hole);
    if (edges.has(k) || api.busy() || api.partly()) return null;
    const running = measuring.get(`edge ${k}`);
    if (running) return running;
    const long = o.points.reduce((s, p, i) => s + Math.hypot(...p.map((v, j) => v - o.points[(i + 1) % o.points.length]![j]!)), 0);
    const spots = W.onBodyOf(W.outlineCurve(o, Math.max(0.2, long / 48)), hole);
    const job = (spots.length ? api.outlinesOff([spots]) : Promise.resolve([0]))
      .then(
        ([d]) => {
          edges.set(k, d ?? 0);
          if (edges.size > 200) edges.delete(edges.keys().next().value!);
          if (lies(d ?? 0)) queueMicrotask(() => api.project() && api.renderPanel());
        },
        () => {},
      )
      .finally(() => measuring.delete(`edge ${k}`));
    measuring.set(`edge ${k}`, job);
    return job;
  }
  // (By the car's length: a side of an outline that bends less than the body lies off it a little too.)
  const lies = (d: number) => d > 0.02 * bounds().size[0];
  /** Does part of this outline lie beside the car? False until it is measured. */
  function besideCar(o: Outline, hole: Outline | null): boolean {
    const d = edges.get(edgeKey(o, hole));
    if (d == null) void measureEdge(o, hole);
    return d != null && lies(d);
  }
  // An edge that runs off into the air is no shape on this car.
  function onCar(list: WindowList): WindowList {
    const b = api.result()?.stats.bounds, over = 3;
    if (!b) return list;
    const on = (q: Vec3) => q.every((v, k) => v < b.min[k]! + b.size[k]! + over && (k === 2 || v > b.min[k]! - over));
    return { ...list, others: list.others.filter((o) => o.points.every(on)) };
  }
  const listNow = () => listWith(choices());
  // The body before Hollow, as a short mark that stays the same when the project is opened again.
  function markOf(steps: readonly Step[]): string {
    const { fileName, bytes } = api.project()!.source, on = steps.filter((s) => s.enabled), at = on.findIndex((s) => CUTTING_STEPS.has(s.type));
    const text = `${fileName}|${bytes.byteLength}|${JSON.stringify((at < 0 ? on : on.slice(0, at)).map((s) => [s.type, s.params]))}`;
    let a = 5381, b = 52711;
    for (let i = 0; i < text.length; i++) (a = (a * 33) ^ text.charCodeAt(i)), (b = (b * 31) ^ text.charCodeAt(i));
    return (a >>> 0).toString(36) + (b >>> 0).toString(36);
  }
  function bodyMark(): string {
    if (mark.key !== bodyKey()) mark = { key: bodyKey(), is: markOf(api.built()) };
    return mark.is;
  }
  let mark = { key: '', is: '' };
  const measuring = new Map<string, Promise<void>>();
  // An outline made just now was made on this body: it fits.
  function fits(c: WindowChoices): WindowChoices {
    const had = new Set((api.project()!.windows?.windows ?? []).flatMap((s) => (s.outline ? [W.outlineKey(s.outline)] : [])));
    return { ...c, windows: c.windows.map((s) => (s.outline && !had.has(W.outlineKey(s.outline)) ? { ...s, on: bodyMark() } : s)) };
  }

  // ---------------------------------------------------------- saving and building

  function store(c: WindowChoices) {
    const p = api.project()!;
    p.windows = W.cleanChoices(c);
  }
  /** Save, and build what the plan asks: Master Hollow again when needed, and the Windows step. One undo step. */
  function run(said: WindowChoices, list: WindowList, plan: WindowPlan) {
    const c = fits(said);
    // (While Anvil itself is about to make the windows on a changed body, the answer goes along with that.)
    if (api.following()) return api.commit(() => store(c), false);
    api.commit(() => {
      store(c);
      if (plan.again) {
        const m = api.project()!.steps.find((s) => s.id === masterStep()?.id);
        if (m) m.params = { ...m.params, ...W.masterWindows(list) } as Step['params'];
      }
      api.setStep(plan.step);
    }, true);
    api.render();
  }
  /** Save an answer. On a solid body its painted windows are made at once (there is no button for them); else the red button does the work. */
  function keep(said: WindowChoices, now = false) {
    const c = fits(said), list = listWith(c), plan = W.windowPlan(list);
    if (list.kind !== 'looking' && list.body.waiting !== 'look' && (now ? plan.again || plan.stepChanged : !list.body.hollow && plan.stepChanged)) return run(c, list, plan);
    api.commit(() => store(c), false);
  }
  /** Is all done as the list asks: then a changed window is cut at once with Done. */
  function allDone() {
    const list = listWith(api.project()!.windows ?? W.newChoices());
    if (!list.body.hollow || list.kind === 'looking' || list.body.waiting) return false;
    const plan = W.windowPlan(list);
    return !plan.again && !plan.open.length && !plan.paint.length && !plan.close && list.windows.some((w) => w.state === 'ticked' && w.done);
  }

  // ---------------------------------------------------------- the pages

  let standing: ReturnType<Viewport['standing']> | null = null;
  function go(next: Page) {
    if (page.at === 'list' && next.at !== 'list') standing = viewport.standing();
    if (page.at !== 'list' && next.at === 'list' && standing) viewport.goBack(standing), (standing = null), api.viewTurned(true);
    if (next.at === 'list') pending = null;
    page = next;
    ed.fresh();
    api.render();
    document.querySelector('#panel')!.scrollTop = 0;
  }
  const ready = () => active && !!api.result() && !api.busy() && api.looking();
  // Changing an outline by hand (outlineedit.ts).
  const ed = createOutlineEditor<EditPage>({
    viewport,
    edit: () => (page.at === 'edit' ? page : null),
    corners: () => (page.at === 'corners' ? page : null),
    movable: (p) => !!p.fresh,
    halves: (p) => canHalves(p) && !p.draft.apart,
    doubt: (p) => {
      const w = current(p);
      return w && !w.saved?.outline ? w.doubt.map((q) => (p.side === 'right' && q[1] < 0 ? mirrorPoint(q) : q)) : [];
    },
    ready,
    drape: api.drape,
    pointsUnder: api.pointsUnder,
    glass: api.glass,
    units: () => units(),
    num: api.num,
    toast: api.toast,
    renderPanel: api.renderPanel,
    draw: () => draw(),
    viewTurned: () => api.viewTurned(),
    name: 'wn',
  });
  // (Only a window that lies in the middle of the car has two halves.)
  const canHalves = (p: EditPage) => p.draft.sides === 'centre' && W.inMiddle(p.draft.outline);
  const { dims: dimsOf, square, lay, change, askGlass, at2 } = ed;
  const homeOf = (w: ListWindow): Side => (w.sides === 'both' ? (viewport.standing().eye.y <= 0 ? 'left' : 'right') : w.sides);
  function edit(w: ListWindow, side: Side | '' = '', fresh: EditPage['fresh'] = null) {
    if (!w.outline) return;
    if (w.guess) return changeGuess(w, side);
    const at = side || homeOf(w), draft = W.startEdit(w);
    draft.outline = W.outlineOn(draft.outline, at);
    const mesh = w.glass.find((g) => g.side === at)?.mesh ?? null;
    go({ at: 'edit', key: w.key, draft, side: at, pick: null, fresh, undo: [], redo: [], refused: '', glass: mesh });
    square(draft.outline, fresh ? 2.5 : 2);
    if (!mesh) askGlass();
  }
  /** The page of a suggestion, on the side that was clicked: a window once it is changed, or with Done. */
  function changeGuess(w: ListWindow, side: Side | '' = '') {
    glassKnown([w]);
    fresh(W.useGuess(listNow(), w), { from: 'guess', at: w.centre, normal: w.facing, place: w.place }, side || homeOf(w));
  }
  // The glass of a suggestion is that of the window made from it.
  const glassKnown = (l: readonly ListWindow[]) => {
    for (const w of l) {
      const g = w.glass.find((x) => x.side === 'centre' || x.side === W.homeSide(w.outline!));
      if (g) glass.set(W.outlineKey(w.outline!), g.mesh);
    }
  };
  // The draft with its outline on the side it is saved for.
  const settled = (p: EditPage, w: ListWindow): WindowDraft => ({ ...p.draft, outline: w.outline && w.sides !== 'centre' ? W.outlineOn(p.draft.outline, W.homeSide(w.outline)) : p.draft.outline });
  const holeOf = (p: EditPage, w: ListWindow, list = listNow()) => W.holeUnder(list, w, settled(p, w).outline);
  const current = (p: EditPage, list = listNow()) => list.windows.find((w) => w.key === p.key);

  /** Done, or leaving the page: the change is kept. cut: what was all done is made so again. */
  function doneWith(p: EditPage, cut: boolean) {
    const list = listNow(), w = current(p, list);
    const changed = !!w && (!!pending || W.editChanged(w, settled(p, w)));
    const d = w && settled(p, w), c = w && changed ? W.doneEdit(list, w, d!) : null;
    pending = null;
    // Its glass stays on the car while it is built, and until the engine has made it anew.
    if (c && p.glass) {
      const key = W.outlineKey(d!.outline), same = d!.outline === p.draft.outline;
      if (!glass.has(key)) glass.set(key, same ? p.glass : W.mirrorGlass(p.glass)), ed.glassFor !== W.outlineKey(p.draft.outline) && rough.add(key);
    }
    if (!c) return;
    // (With no Windows step yet, none is made only for a name or for how its page works.)
    const told = !api.hasStep() && W.sameCut(listWith(api.project()!.windows ?? W.newChoices()), listWith(c));
    keep(c, cut && !told && allDone());
  }

  const bounds = () => {
    const b = api.result()!.stats.bounds;
    return { min: b.min as Vec3, size: b.size as Vec3 };
  };
  /** A ready shape on a spot of the body, and its page. */
  async function put(kind: ReadyKind, at: Vec3, normal: Vec3, place: WindowPlace | null) {
    const before = page, base = listWith(api.project()!.windows ?? W.newChoices());
    try {
      const size = bounds().size, outline = await ed.putReady((n) => W.readyOutline(kind, at, n, size), normal);
      if (page !== before) return;
      const role: WindowRole = W.readyRole(kind) ?? (Math.abs(outline.normal[1]) > 0.7 ? 'side' : 'other');
      const made = W.addWindow(base, { outline, from: 'shape', place, role, ...(kind === 'round' && !place ? { name: 'Round window' } : {}), bounds: bounds() });
      fresh(made, { from: 'shape', kind, at, normal, place });
    } catch (e) {
      api.toast((e as Error).message, 'bad');
      if (page === before && page.at === 'add') (page.busy = false), api.renderPanel();
    }
  }
  function fresh(made: { choices: WindowChoices; key: string }, how: NonNullable<EditPage['fresh']>, side?: Side) {
    pending = made.choices;
    const w = listNow().windows.find((x) => x.key === made.key);
    if (w) edit(w, side ?? (w.sides === 'both' ? W.homeSide(w.outline!) : w.sides), how);
  }

  const kindFor = (p: WindowPlace): ReadyKind => (p === 'roof' ? 'round' : p);
  const startAdd = (place: WindowPlace | null, put = false) => {
    go({ at: 'add', place, put, busy: false, spot: null, edges: [], no: 0, none: false });
    if (place) viewport.turnTo(FACING[place]), api.viewTurned();
  };
  async function clickCar(p: AddPage, e: MouseEvent) {
    if (p.busy) return;
    const ray = viewport.rayOf(e), hit = viewport.pick(e);
    const spot = hit && { at: hit.point.toArray() as Vec3, normal: hit.normal.toArray() as Vec3 };
    if (p.put) {
      if (!spot) return api.toast('Click on the car itself.');
      p.busy = true;
      api.renderPanel();
      return put(kindFor(p.place!), spot.at, spot.normal, p.place);
    }
    Object.assign(p, { busy: true, spot, edges: [], no: 0, none: false });
    api.renderPanel();
    try {
      const { edges } = await api.windowAt({ ...ray, ...W.finderSettings(choices()) });
      if (page !== p) return;
      p.edges = W.withSoundGlass(edges.filter((x) => W.outlineOfEdge(x)));
      p.none = !p.edges.length;
      // (A click past the car, or through an open cockpit.)
      if (p.none && !spot) (p.none = false), api.toast('Click on the car itself, on the glass of a window.');
    } catch (err) {
      if (page === p) api.toast((err as Error).message, 'bad');
    }
    p.busy = false;
    if (page === p) api.renderPanel();
  }

  // ---------------------------------------------------------- the panel

  const act = (what: string, ...v: (string | number)[]) => `data-act="wn" data-v="${esc([what, ...v].join('|'))}"`;
  const line = (l: { bold: string; text: string }) => `${l.bold ? `<b>${esc(l.bold)}</b> ` : ''}${esc(l.text)}`;
  const back = `<button class="back" ${act('back')}><span>‹</span> All windows</button>`;
  const foot = (hint: string, buttons: string) => `<div class="row foot wf">${hint ? `<span class="hint">${hint}</span>` : ''}<div class="bs">${buttons}</div></div>`;
  const btn = (text: string, a: string, cls = '', more = '') => `<button class="btn ${cls}" ${a} ${more}>${text}</button>`;
  const segs = (l: { on: boolean; text: string; a: string; tip?: string }[], full = false) => `<div class="seg${full ? ' full' : ''}">${l.map((x) => `<button class="${x.on ? 'on' : ''}" aria-pressed="${x.on}" ${x.a}${x.tip ? ` title="${esc(x.tip)}"` : ''}>${x.text}</button>`).join('')}</div>`;
  const shapeGrid = (a: string) => `<div class="shapes">${SHAPES.map(([k, n, s]) => `<button ${act(a, k)}><svg viewBox="0 0 44 24" aria-hidden="true">${s}</svg>${n}</button>`).join('')}</div>`;
  const units = () => api.project()!.units;
  const shown = (mm: number, d = 1) => r1(toUnits(mm, units()), units() === 'in' ? d + 2 : d);

  function panel(): string {
    if (page.at === 'edit') return editPanel(page);
    if (page.at === 'add') return addPanel(page);
    if (page.at === 'corners') return cornersPanel(page);
    const list = listNow();
    if (page.at === 'shapes' && list.kind !== 'looking') return shapesPanel(list);
    return listPanel(list);
  }

  // The car lies on its side or across: what is looked for on it then are no windows. (As the engine has it for the lamps.)
  function aside(): boolean {
    const [l, w, h] = bounds().size as [number, number, number];
    return w >= 1.2 * l || h >= 1.2 * l;
  }
  const had = () => api.built().some((s) => s.enabled && s.type === 'windows' && !!(s.params as { windows?: unknown[] }).windows?.length);
  function listPanel(list: WindowList): string {
    const { fresh } = setNow(), title = (l: W.Line) => api.head('Windows', line(l));
    if (failed?.key === searchKey()) return `${api.head('Windows', '')}${failed.why === 'Stopped.' ? '<div class="note"><b>Stopped.</b> Look again?</div>' : `<div class="note bad">Anvil could not look for the windows. ${esc(failed.why)}</div>`}${foot('', btn('Look again', act('look'), 'primary'))}`;
    if (list.body.waiting === 'look' && api.shell() === 'failed') return `${api.head('Windows', '')}<div class="note bad">Anvil could not look at the body, so it does not know yet whether it is hollow.</div>${foot('', btn('Look again', act('look'), 'primary'))}`;
    if (aside() && !api.busy() && !api.following()) return `${api.head('Windows', '')}<div class="note bad">This body is wider or higher than it is long, so its nose is not to the front. Turn it first.${had() ? ' The windows it has stay with it.' : ''}</div>${foot('', btn('Go to Orient', act('turn'), 'primary'))}`;
    // (Nor any questions while Anvil puts the known windows on a changed body: they may answer themselves.)
    if (list.kind === 'looking' || api.following()) return `${title(W.headLine(list))}<div class="wl wait" aria-hidden="true">${'<div class="wr"><i></i><i></i></div>'.repeat(4)}</div>`;
    const rows = W.listRows(list)
      .map((r) => {
        if (r.buttons.length && r.mark !== 'none')
          return `<div class="wr ask"><span class="q1${r.mark === '!' ? ' no' : ''}">${r.mark}</span><b>${esc(r.name)}</b><span class="r">${esc(r.right)}</span>${r.text ? `<p>${esc(r.text)}</p>` : ''}<div class="row">${r.buttons.map((b, i) => btn(b.text, act(b.act, r.key), `sm${i ? '' : ' yes'}`)).join('')}</div></div>`;
        const mark = r.mark === 'open' ? `<svg class="tick ico"><use href="#i-check"/></svg>` : r.mark === 'tick' ? `<input type="checkbox" aria-label="${esc(r.name)}" ${act('tick', r.key)} ${r.checked ? 'checked' : ''}>` : '<span class="q1 q0"></span>';
        const side = `<b>${esc(r.name)}</b><span class="r">${esc(r.right)}</span>`;
        if (r.mark === 'none' && !r.right) return `<div class="wr offer"><span class="op"><span>${esc(r.name)}</span>${r.buttons.map((b) => btn(b.text, act(b.act, r.key), 'sm ghost')).join('')}</span></div>`;
        return `<div class="wr">${mark}${r.page ? `<button class="op" ${act('page', r.key)} title="Change this window">${side}<span class="go">›</span></button>` : `<span class="op">${side}${r.buttons.map((b) => btn(b.text, act(b.act, r.key), 'sm ghost')).join('')}</span>`}</div>${r.text ? `<div class="wt">${esc(r.text)}</div>` : ''}`;
      })
      .join('');
    const strips = [
      ...list.strips.map((s, i) => `<div class="hint">${esc(W.stripNote(list, s, api.size))} <a href="#" role="button" ${act('strip', 'keep', i)}>Keep the strip</a></div>`),
      ...list.kept.map((s, i) => `<div class="hint">The thin strip ${s.name ? `by the ${esc(lower(s.name))} ` : ''}(${api.size(s.width)}) stays. <a href="#" role="button" ${act('strip', 'go', i)}>Let it go</a></div>`),
    ].join('');
    const note = W.masterNote(list), next = W.nextStep(list);
    const info = api.built().find((s) => s.enabled && s.type === 'windows'), told = (info && api.result()?.results.find((r) => r.id === info.id)?.info) as { warnings?: string[]; bands?: BandMade[] } | undefined, warnings = [...(told?.warnings ?? []), ...W.bandWords(told?.bands)];
    const busy = next.kind === 'busy';
    return `${title(W.headLine(list))}
      ${rows ? `<div class="wl">${rows}</div>` : ''}${W.openGuesses(list).length > 1 ? `<div class="row">${btn('Use all', act('useall'), 'sm ghost')}</div>` : ''}${strips}
      ${note ? `<div class="hint">${esc(note)}</div>` : ''}
      ${W.panelWarnings(list, warnings).map((w) => `<div class="note warn">${esc(/[.!?]$/.test(w) ? w : `${w}.`)}</div>`).join('')}
      <div class="row">${btn('+ Add a window', act('add'), 'sm ghost')}</div>
      ${api.sec('more', 'More', 'strip, glass, raised edge, names', moreBody(list))}
      ${foot(busy || !next.hint ? '' : line(next.hint), busy || !fresh ? btn(busy ? next.text : 'Looking…', '', next.red ? 'primary' : 'ghost wide', 'disabled') : btn(next.text, act('go'), next.red ? 'primary' : 'ghost wide'))}`;
  }
  const field = (label: string, control: string, tip = '') => `<label class="set"${tip ? ` title="${esc(tip)}"` : ''}>${label}${control}</label>`;
  const glassSelect = (name: string, now: string, first = '') => `<select data-field="${name}">${first ? `<option value="">${first}</option>` : ''}${GLASS.map(([k, n, t]) => `<option value="${k}" title="${t}"${k === now ? ' selected' : ''}>${n}</option>`).join('')}</select>`;
  const toggle = (label: string, a: string, on: boolean, tip = '') => `<div class="set"${tip ? ` title="${esc(tip)}"` : ''}>${label}<label class="sw"><input type="checkbox" aria-label="${label}" ${a} ${on ? 'checked' : ''}><i></i></label></div>`;
  const band = (c: WindowChoices) => c.sizes?.band ?? USUAL_BAND;
  const outside = (list: WindowList) => list.windows.some((w) => w.state === 'ticked' && w.make === 'open' && (w.seat.glass ?? list.choices.sits) !== 'inside');
  // Windows the Windows step cuts, or the model came with: Master Hollow makes the level edge of its own.
  const ownCut = (list: WindowList) => list.windows.some((w) => w.state === 'ticked' && w.make === 'open' && (w.seat.glass ?? list.choices.sits) === 'inside' && !w.opened.length);
  function moreBody(list: WindowList) {
    const c = list.choices, z = { ...api.sizes(), ...c.sizes }, u = units();
    const size = (k: keyof WindowSizes, label: string, tip = '') => field(label, api.num(`wn-size-${k}`, shown(z[k] as number, 2), u, 'any', 'min="0"'), tip);
    return `${field('Slimmest strip that stays', api.num('wn-strip', c.strip == null ? '' : shown(c.strip, 2), u, 'any', `min="0" placeholder="${list.usualStrip == null ? 'usual' : shown(list.usualStrip)}"`), 'A strip between two windows that is slimmer than this goes with the glass')}
      ${list.guessing.pillar ? field('Pillar between suggestions', api.num('wn-pillar', c.guessPillar == null ? '' : shown(c.guessPillar, 2), u, 'any', `min="0" placeholder="${list.guessing.usual == null ? 'usual' : shown(list.guessing.usual)}"`), 'How much of the body stays at least between two suggested windows. More also leaves more under the roof. Empty: by itself') : ''}
      ${list.guessing.sides ? field('Side windows a side', `<select data-field="wn-sides"><option value="">By itself</option>${W.GUESS_SIDES.map((n) => `<option${n === c.guessSides ? ' selected' : ''}>${n}</option>`).join('')}</select>`) : ''}
      ${size('recess', 'Painted windows sink')}
      ${field('Glass sits', glassSelect('wn-sits', c.sits))}
      ${outside(list) ? `${size('glassThick', 'Glass thickness', 'Of the clear sheet or printed glass you use')}${size('overlap', 'Glass overlaps the body')}${size('minWall', 'Thinnest wall behind it')}${size('relief', 'Pocket at sharp corners', 'A small round pocket, so glass with square corners fits. 0: none')}
      <div class="set">Round a hole in the model${segs([{ on: z.openSeat !== 'frame', text: 'On its lip', a: act('seat', 'lip'), tip: 'The body stays as it is' }, { on: z.openSeat === 'frame', text: 'Wider frame', a: act('seat', 'frame'), tip: 'The hole is made smaller first, so the glass sits flush' }])}</div>` : ''}
      ${ownCut(list) ? `<div class="set" title="Leaves the wall inside level round each window, so flat sheet lies on it all round and sits less deep. The outside does not change; the posts between the windows get weaker.">Level edge for the glass<label class="sw"><input type="checkbox" aria-label="Level edge for the glass" ${act('edge')} ${z.seat ? 'checked' : ''}><i></i></label></div>
      ${z.seat ? `${field('Its width', api.num('wn-edge-width', shown(z.seat.width, 2), u, 'any', 'min="0"'))}${field('Thinnest wall there', api.num('wn-edge-wall', shown(z.seat.wall, 2), u, 'any', 'min="0"'))}${field('Its depth', api.num('wn-edge-depth', z.seat.depth ? shown(z.seat.depth, 2) : '', u, 'any', 'min="0" placeholder="auto"'), 'How far behind the outside of the glass it lies. Empty: as shallow as the wall allows')}` : ''}` : ''}
      ${toggle('Raised edge round the windows', act('band'), W.bandForAll(c), 'A thin edge outside round every window, like a rubber seal. It is added to the body. A window can be left out on its own page')}
      ${W.bandInUse(list) ? `${field('Its width', api.num('wn-band-width', shown(band(c).width, 2), u, 'any', 'min="0"'))}${field('Its height', api.num('wn-band-height', shown(band(c).height, 2), u, 'any', 'min="0"'), 'How far it stands up from the body')}` : ''}
      <div class="set">Names on the car<label class="sw"><input type="checkbox" aria-label="Names on the car" ${act('names')} ${names ? 'checked' : ''}><i></i></label></div>
      <div class="set">Grilles and other shapes${list.others.length ? btn(`Show ${list.others.length}`, act('others'), 'sm ghost') : '<span class="muted">none</span>'}</div>
      <div class="set">Look for windows again${btn('Look', act('look'), 'sm ghost')}</div>${setsBody(c)}`;
  }
  const sizesNow = (c: WindowChoices) => W.allSizes(api.sizes(), c.sizes);
  /** The saved set this car has now: 'usual', its id, or '' for none. */
  const setIs = (c: WindowChoices, l = api.sets!) => (W.sameSizes(sizesNow(c), W.allSizes(l.usual())) ? 'usual' : (l.list().find((s) => W.sameSizes(sizesNow(c), W.allSizes(l.usual(), W.readSizes(s))))?.id ?? ''));
  function setsBody(c: WindowChoices): string {
    if (!api.sets) return '';
    const now = setIs(c), option = (id: string, name: string) => `<option value="${esc(id)}"${id === now ? ' selected' : ''}>${esc(name)}</option>`;
    return `<div class="gs2">Saved sets</div>${
      naming == null
        ? `<div class="set"><select data-field="wn-set" aria-label="Saved sets" style="flex:1;width:auto">${now ? '' : '<option value="" selected>Not saved yet</option>'}${option('usual', 'Usual')}${api.sets.list().map((s) => option(s.id, s.name)).join('')}</select>${now && now !== 'usual' ? btn('Delete', act('set-delete'), 'sm ghost') : btn('Save as new', act('set-name'), 'sm ghost')}</div>`
        : `<div class="set"><span class="num wide" style="flex:1"><input data-field="wn-setname" type="text" maxlength="60" placeholder="A name of your own" value="${esc(naming)}"></span>${btn('Save', act('set-save'), 'sm')}</div>`
    }`;
  }

  function editPanel(p: EditPage): string {
    const list = listNow(), w = current(p, list);
    if (!w) return (queueMicrotask(() => page === p && go({ at: 'list' })), api.head('Windows', ''));
    const d = p.draft, o = d.outline, u = units();
    const made = W.makeChoices(w), hint = made.find((m) => m.make === (d.make === 'open' ? 'painted' : d.make))!.hint;
    const aside = d.sides !== 'centre';
    const sub = p.fresh ? { shape: 'New, from a ready shape', corners: 'New, from your corners', guess: 'A suggestion. Drag it to fit.' }[p.fresh.from] : d.sides === 'both' ? 'Both sides change together.' : aside ? `Only on the ${d.sides} side.` : '';
    const beside = besideCar(settled(p, w).outline, holeOf(p, w, list)), gap = beside ? null : W.thinnestTo(list, w, o, 1.5, api.size), changed = !!p.undo.length || W.editChanged(w, settled(p, w));
    const doubt = !beside && !w.saved?.outline && w.doubt.length;
    const bothSides = [{ on: d.sides === 'both', text: 'Both sides', a: act('sides', 'both') }, { on: d.sides !== 'both' && aside, text: 'This side', a: act('sides', p.side) }];
    const seat = d.seat.glass ?? list.choices.sits;
    const more = `${field('Name', `<span class="num wide"><input data-field="wn-name" type="text" maxlength="60" value="${esc(d.name)}"></span>`)}
      ${!p.fresh && aside ? `<div class="set">It is on${segs(bothSides)}</div>` : ''}
      ${d.make === 'open' ? `${field('Glass sits', glassSelect('wn-glass', d.seat.glass ?? '', 'Same as all'))}
      ${seat !== 'inside' ? `${field('Glass thickness', api.num('wn-thick', d.seat.thick ? shown(d.seat.thick, 2) : '', u, 'any', `min="0" placeholder="${shown({ ...api.sizes(), ...list.choices.sizes }.glassThick, 2)}"`))}${field('Set back', api.num('wn-depth', shown(d.seat.depth ?? 0, 2), u, 'any', 'min="0"'), 'How far its face sits back from the body. 0: flush')}` : ''}` : ''}
      ${d.make !== 'leave' ? toggle('Raised edge round it', act('band'), W.hasBand(list.choices, d), 'A thin edge outside round this window, like a rubber seal') : ''}
      ${p.fresh?.from === 'shape' ? `<div class="f">Another shape${shapeGrid('reshape')}</div>` : ''}`;
    return `${back}${api.head(esc(d.name), sub)}
      <div class="f">${segs(made.map((m) => ({ on: d.make === m.make, text: m.text, a: act('make', m.make), tip: m.hint })), true)}<span class="hint">${esc(hint)}</span></div>
      ${ed.legend}${canHalves(p) ? toggle('Same on both halves', act('halves'), !d.apart, 'What you change on the left also changes on the right. Halves that are not alike in the model stay so until you change one') : ''}${ed.card(p)}
      <div class="f"><div class="lab">Whole window</div><div class="two">${btn('Smaller', act('grow', -0.25), 'sm')}${btn('Bigger', act('grow', 0.25), 'sm')}</div>${w.found ? btn('Follow the edge in the model', act('follow'), 'sm', W.sameOutline(o, W.outlineOn(w.found, p.side)) ? 'disabled' : '') : ''}</div>
      ${p.fresh && aside ? `<div class="set">Put it on${segs(bothSides)}</div>` : ''}
      ${beside ? '<div class="note warn">Part of this window lies beside the car. Drag it onto the car, or it cannot be cut.</div>' : ''}
      ${doubt ? '<div class="note warn">Something lies over the edge at the yellow spots, like a wiper or a mirror. Check the outline there.</div>' : ''}
      ${gap ? (gap.amber ? `<div class="note warn">${esc(gap.text)}</div>` : `<div class="hint">${esc(gap.text)}</div>`) : ''}
      ${api.sec('own', 'More', ['name', p.fresh?.from === 'shape' ? 'other shape' : aside ? 'one side' : '', d.make === 'open' ? 'glass' : '', d.make === 'leave' ? '' : 'raised edge'].filter(Boolean).join(', '), more)}
      ${foot('', `${p.fresh ? btn(p.fresh.from === 'guess' ? 'Cancel' : 'Remove it', act('drop'), 'ghost') : w.own && !changed ? btn('Remove it', act('remove'), 'ghost') : btn('Undo changes', act('undo'), 'ghost', changed ? '' : 'disabled')}${btn('Done', act('done'), 'primary')}`)}`;
  }

  function addPanel(p: AddPage): string {
    const name = p.place ? PLACE_NAME[p.place] : '', odd = `<div class="f">An odd shape?<div class="row">${btn('Click the corners', act('corners'), 'sm')}</div></div>`;
    const cancel = btn('Cancel', act('back'), 'ghost wide');
    if (p.edges.length) {
      const n = p.edges.length, e = p.edges[p.no]!;
      return `${back}${api.head(esc(name || e.name || 'Window'), 'You clicked its glass.')}
        <div class="note warn ans"><b>Is this the right edge?</b> ${n > 1 ? `There are ${n} edges round the spot you clicked. The one shown is number ${p.no + 1}.` : 'It is the only edge round the spot you clicked.'}${n > 1 ? `<div class="row">${btn('No, try the next one', act('next'), 'sm')}</div>` : ''}</div>
        <div class="f">${n > 1 ? 'None of them right?' : 'Not right?'}<span class="hint">Something may lie over the glass, like louvres or a rack. Put a ready shape on and drag it to fit.</span><div class="row">${btn('Put one on', act('putone'), 'sm')}</div></div>
        ${foot('', `${btn('Cancel', act('back'), 'ghost')}${btn('Use this edge', act('use'), 'primary')}`)}`;
    }
    if (p.put) return `${back}${api.head(esc(name), 'Click the car where its middle goes. A ready shape lands there; you drag it to fit.')}${p.busy ? '<div class="note">Putting it on…</div>' : ''}${odd}${foot('', cancel)}`;
    return `${back}${api.head(esc(name || 'Add a window'), 'Click its glass on the car. Anvil follows the edge.')}
      ${p.busy ? '<div class="note">Following the edge…</div>' : ''}
      ${p.none ? `<div class="note warn"><b>No edge there.</b> The body runs on smoothly. Put a ready shape on that spot, then drag it to fit.</div><div class="f">Ready shape${shapeGrid('shape')}</div>` : ''}
      ${odd}${foot('', cancel)}`;
  }

  function cornersPanel(p: CornersPage): string {
    const n = p.points.length, aside = n > 0 && p.points.every((q) => Math.abs(q[1]) > 0.5);
    return `${back}${api.head(esc(p.place ? PLACE_NAME[p.place] : 'Add a window'), `<b>${n ? `${n} corner${n === 1 ? '' : 's'} so far.` : 'Click its corners on the car.'}</b> ${n ? 'Click only the corners.' : 'Go round the window.'}`)}
      <div class="hint">The sides are straight for now. When you finish, you can bend them and round the corners.</div>
      <div class="row">${btn(`${api.icon('undo')}Take the last one back`, act('uncorner'), 'sm', n ? '' : 'disabled')}</div>
      ${aside ? `<div class="set">Put it on${segs([{ on: p.both, text: 'Both sides', a: act('both', 1) }, { on: !p.both, text: 'This side', a: act('both', 0) }])}</div>` : ''}
      ${foot('', `${btn('Cancel', act('back'), 'ghost')}${btn('Finish', act('finish'), 'primary', n < 3 ? 'disabled' : '')}`)}`;
  }

  // The other shapes with an edge: tick what should be a window.
  // Several of one name get a number, so that a row and its place on the car can be matched.
  const shapeName = (l: readonly { name: string }[], i: number) => (l.filter((w) => w.name === l[i]!.name).length > 1 ? `${l[i]!.name} ${l.slice(0, i + 1).filter((w) => w.name === l[i]!.name).length}` : l[i]!.name);
  function shapesPanel(list: WindowList): string {
    const l = list.others, rows = l.map((w, i) => `<label class="wr"><input type="checkbox" ${act('shapeon', i)}><b>${esc(shapeName(l, i))}</b><span class="r">${w.mirror ? 'both sides' : ''}</span></label>`).join('');
    return `${back}${api.head('Other shapes', 'Grilles, plates and other shapes Anvil saw an edge round. Tick one to open it. Lamps have their own tool, Lamps.')}
      ${rows ? `<div class="wl">${rows}</div>` : '<div class="hint">There are none.</div>'}
      ${foot('', btn('Done', act('back'), 'primary'))}`;
  }

  // ---------------------------------------------------------- what the buttons do

  const lists: Record<string, (list: WindowList, w: ListWindow | undefined, v: string[]) => void> = {
    tick: (l, w) => w && keep(W.tickWindow(l.choices, w, w.state !== 'ticked')),
    yes: (l, w) => w && keep(W.answerWindow(l.choices, w, true)),
    no: (l, w) => w && keep(W.answerWindow(l.choices, w, false)),
    use: (l, w) => w?.guess && (glassKnown([w]), keep(W.useGuess(l, w).choices)),
    useall: (l) => (glassKnown(W.openGuesses(l)), keep(W.useAllGuesses(l))),
    none: (l, w) => w?.place && keep(w.guess ? W.guessHasNone(l, w) : W.placeHasNone(l.choices, w.place)),
    some: (l, w) => w?.place && keep(w.guess ? W.guessHasNone(l, w, false) : W.placeHasNone(l.choices, w.place, false)),
    click: (_l, w) => startAdd(w?.place ?? null),
    put: (l, w) => {
      // (Where Anvil has a suggestion for that place, it starts from there.)
      const g = w && !W.isWindow(w) && l.guesses.find((x) => x.place === w.place);
      if (g) edit(g);
      else startAdd(w?.place ?? null, !!w?.place);
    },
    page: (_l, w) => w && edit(w),
    change: (_l, w) => w && edit(w),
    fits: (_l, w) => {
      if (!w?.outline) return;
      // (It was laid on this body when it was kept: only the question goes.)
      if (w.check) return keep(W.windowStays(listNow().choices, w));
      void lay(w.outline, null).then((o) => {
        const now = listNow(), x = now.windows.find((q) => q.key === w.key);
        if (x) keep(W.windowFits(now.choices, x, o));
      }, (e: Error) => api.toast(e.message, 'bad'));
    },
    add: () => startAdd(null),
    others: () => go({ at: 'shapes' }),
    shapeon: (l, _w, [i]) => {
      const x = l.others[Number(i)];
      if (x) keep(W.useShape(l, x).choices);
    },
    strip: (l, _w, [how, i]) => {
      const s = (how === 'keep' ? l.strips : l.kept)[Number(i)];
      if (s) keep(W.keepStrip(l.choices, s.ids, how === 'keep'));
    },
    seat: (l, _w, [v]) => resize(l.choices, { openSeat: v === 'frame' ? 'frame' : 'lip' }),
    edge: (l) => resize(l.choices, { seat: { ...api.sizes(), ...l.choices.sizes }.seat ? null : usualEdge(api.result()!.stats.bounds.size[0]!) }),
    band: ({ choices: c }) => {
      const { width, height } = band(c);
      resize(c, { band: { width, height, ...(W.bandForAll(c) ? { off: true } : {}) } });
    },
    'set-name': () => {
      naming = '';
      api.renderPanel();
      document.querySelector<HTMLInputElement>('[data-field="wn-setname"]')?.focus();
    },
    'set-save': (l) => {
      const name = naming ?? '';
      void api.sets!.save(name, sizesNow(l.choices)).then(() => ((naming = null), api.toast(`${name.trim()} is saved.`)), (e: Error) => api.toast(e.message, 'bad')).then(api.renderPanel);
    },
    'set-delete': (l) => {
      const s = api.sets!.list().find((x) => x.id === setIs(l.choices));
      if (s && confirm(`Delete the saved set ${s.name}? The sizes on this car stay as they are.`)) void api.sets!.remove(s.id).catch((e: Error) => api.toast(e.message, 'bad')).then(api.renderPanel);
    },
    names: () => {
      names = !names;
      api.renderPanel();
    },
    turn: () => api.goOrient(),
    look: () => {
      failed = null;
      api.again();
      for (const k of found.keys()) if (k.startsWith(`${bodyKey()}|`)) found.delete(k);
      lastSet = null;
      api.renderPanel();
    },
    go: (l) => {
      const next = W.nextStep(l);
      if (api.busy() || next.kind === 'busy' || !setNow().fresh) return;
      const plan = W.windowPlan(l);
      if (next.kind === 'master') return api.goMaster();
      if (next.kind === 'again' || next.kind === 'cut') return run(l.choices, l, plan);
      if (plan.stepChanged) run(l.choices, l, plan);
      if (next.kind === 'glass') api.goGlass();
      else if (next.kind === 'next') api.goOn();
    },
  };
  // The measurements for all windows; what is built with them is built again.
  function resize(c: WindowChoices, s: WindowSizes) {
    const next = W.setSize(c, s);
    // (Windows the model came with have no step until something is to be made round them.)
    if (!api.hasStep()) return keep(next, W.bandForAll(next) && allDone());
    // (The project's own step: the one last built may be older, while a cut is being built.)
    api.commit(() => {
      store(next);
      api.resizeStep();
    }, true);
    api.render();
  }

  const edits: Record<string, (p: EditPage, v: string[]) => void> = {
    ...ed.edits,
    make: (p, [v]) => change(p, () => void (p.draft.make = v as W.WindowMake)),
    follow: (p) => {
      const f = current(p)?.found;
      if (f) change(p, () => ({ outline: W.outlineOn(f, p.side) }));
    },
    band: (p) => {
      // (Its own answer only where it is not that for all.)
      const c = choices(), on = !W.hasBand(c, p.draft);
      change(p, () => void (p.draft.band = on === W.bandForAll(c) ? undefined : on));
    },
    halves: (p) => change(p, () => void (p.draft.apart = !p.draft.apart)),
    sides: (p, [v]) => change(p, () => void (p.draft.sides = v as Sides)),
    undo: (p) => {
      const w = current(p);
      if (!w) return;
      const d = W.startEdit(w);
      d.outline = W.outlineOn(d.outline, p.side);
      Object.assign(p, { draft: d, undo: [], redo: [], pick: null, refused: '' });
      askGlass();
      api.renderPanel();
    },
    done: (p) => leave(p, true),
    drop: () => go({ at: 'list' }),
    remove: (p) => {
      const list = listNow(), w = current(p, list), all = allDone();
      if (!w) return;
      const c = W.removeWindow(list, w);
      go({ at: 'list' });
      keep(c, all);
    },
    reshape: (p, [k]) => {
      const f = p.fresh;
      if (f) void put(k as ReadyKind, dimsOf(p.draft.outline).middle, f.normal, null);
    },
  };
  // A suggestion that was only looked at is no answer yet.
  const untouched = (p: EditPage) => p.fresh?.from === 'guess' && !p.undo.length;
  /** From a window's page to the list, its change kept. */
  function leave(p: EditPage, cut = false) {
    if (!cut && untouched(p)) return go({ at: 'list' });
    const w = current(p), wait = ed.laying ?? (cut && w && !edges.has(edgeKey(settled(p, w).outline, holeOf(p, w))) && (pending || W.editChanged(w, settled(p, w))) ? measureEdge(settled(p, w).outline, holeOf(p, w)) : null);
    // (First it is laid on the body, and seen whether it lies on the car.)
    if (cut && wait) return void wait.then(() => page === p && leave(p, cut));
    doneWith(p, cut);
    go({ at: 'list' });
  }

  const adds: Record<string, (p: AddPage, v: string[]) => void> = {
    next: (p) => {
      p.no = (p.no + 1) % p.edges.length;
      api.renderPanel();
    },
    use: (p) => {
      const list = listNow(), e = p.edges[p.no]!, known = e.id && list.windows.find((w) => Object.values(w.ids).includes(e.id!));
      if (known && known.state === 'ticked') return api.toast(`${known.name} is in the list already.`), go({ at: 'list' });
      const got = W.useEdge(list, e, { place: p.place, bounds: bounds() });
      if (!got) return api.toast('That edge gives no clean outline. Put a ready shape on.', 'bad');
      go({ at: 'list' });
      keep(got.choices);
    },
    putone: (p) => {
      if (p.place && p.spot) return void put(kindFor(p.place), p.spot.at, p.spot.normal, p.place);
      Object.assign(p, { edges: [], none: !!p.spot });
      api.renderPanel();
    },
    shape: (p, [k]) => {
      // (For a place that was asked, its own shape or any other: it fills that place.)
      if (p.spot) void put(k as ReadyKind, p.spot.at, p.spot.normal, p.place);
    },
    corners: (p) => {
      const spot = p.spot;
      go({ at: 'corners', place: p.place, both: true, ...newCorners() });
      if (spot) viewport.squareOn(spot.at, spot.normal, viewport.size * 0.14), api.viewTurned();
    },
  };
  const cornerActs: Record<string, (p: CornersPage, v: string[]) => void> = {
    uncorner: (p) => ed.uncorner(p),
    both: (p, [v]) => {
      p.both = v === '1';
      api.renderPanel();
    },
    finish: (p) => void finish(p),
  };
  async function finish(p: CornersPage) {
    try {
      const o = await ed.finish(p);
      if (!o) return;
      if (page !== p) return;
      const aside = o.points.every((q) => Math.abs(q[1]) > 0.5), list = listWith(api.project()!.windows ?? W.newChoices());
      const made = W.addWindow(list, { outline: o, from: 'corners', place: p.place, ...(aside ? { sides: p.both ? 'both' : W.homeSide(o) } : {}), bounds: bounds() });
      fresh(made, { from: 'corners', at: dimsOf(o).middle, normal: o.normal, place: p.place });
    } catch (e) {
      api.toast((e as Error).message, 'bad');
    }
  }

  function run1(v: string) {
    const [what = '', ...rest] = v.split('|');
    if (what === 'back') return page.at === 'edit' ? leave(page) : go({ at: 'list' });
    if (page.at === 'edit' && edits[what]) return edits[what]!(page, rest);
    if (page.at === 'add' && adds[what]) return adds[what]!(page, rest);
    if (page.at === 'corners' && cornerActs[what]) return cornerActs[what]!(page, rest);
    const list = listNow();
    lists[what]?.(list, list.windows.find((w) => w.key === rest[0]), rest);
  }

  /** A field of the panel was changed. */
  function fieldSet(name: string, value: string) {
    const v = value.trim() === '' ? NaN : Number(value), mm = fromUnits(v, units());
    if (page.at === 'edit') {
      const p = page;
      if (ed.field(p, name, value)) return;
      if (name === 'wn-name') return change(p, () => void (value.trim() && (p.draft.name = value.trim())));
      if (name === 'wn-glass') return change(p, () => void (p.draft.seat = { ...p.draft.seat, glass: (value || undefined) as GlassKind | undefined }));
      if (name === 'wn-thick') return change(p, () => void (p.draft.seat = { ...p.draft.seat, thick: mm > 0 ? mm : undefined }));
      if (name === 'wn-depth') return change(p, () => void (p.draft.seat = { ...p.draft.seat, depth: mm > 0 ? mm : undefined }));
      return api.renderPanel();
    }
    const c = choices();
    if (name === 'wn-setname') return void (naming = value);
    if (name === 'wn-set') return value ? resize(c, W.allSizes(api.sets!.usual(), W.readSizes(api.sets!.list().find((s) => s.id === value)))) : undefined;
    if (name === 'wn-strip') return keep(W.setStrip(c, Number.isFinite(mm) ? mm : null));
    if (name === 'wn-pillar') return keep(W.setGuessing(c, { pillar: Number.isFinite(mm) ? mm : null }));
    if (name === 'wn-sides') return keep(W.setGuessing(c, { sides: Number.isFinite(v) ? v : null }));
    if (name === 'wn-sits') return keep(W.setSits(c, value as GlassKind));
    if (name.startsWith('wn-edge-')) {
      const seat = readEdge({ ...api.sizes().seat, ...c.sizes?.seat, [name.slice(8)]: mm > 0 ? mm : undefined });
      return seat ? resize(c, { seat }) : (api.toast('That size does not work for a level edge.', 'bad'), api.renderPanel());
    }
    if (name.startsWith('wn-band-')) {
      const next = readBand({ ...band(c), ...(c.sizes?.band ? {} : { off: true }), [name.slice(8)]: mm });
      return next ? resize(c, { band: next }) : (api.toast(name.endsWith('width') ? `Enter a width from ${shown(0.2, 2)} to ${shown(3, 2)} ${units()}.` : `Enter a height from ${shown(0.05, 2)} to ${shown(1.2, 2)} ${units()}.`, 'bad'), api.renderPanel());
    }
    const size = /^wn-size-(\w+)$/.exec(name)?.[1] as Exclude<keyof WindowSizes, 'openSeat' | 'seat' | 'band'> | undefined;
    if (size) return Number.isFinite(mm) && (mm > 0 || (size === 'relief' && mm === 0)) ? resize(c, { [size]: mm }) : (api.toast('Enter a size above 0.', 'bad'), api.renderPanel());
  }
  // ---------------------------------------------------------- on the car

  const host = viewport.canvas.parentElement!;
  const layer = document.createElement('div');
  layer.id = 'winview';
  layer.hidden = true;
  layer.innerHTML = '<svg></svg><div class="names"></div><div class="say" hidden></div>';
  host.append(layer);
  const svg = layer.querySelector('svg')!, tags = layer.querySelector<HTMLElement>('.names')!, sayBox = layer.querySelector<HTMLElement>('.say')!;
  interface Tag {
    at: Vec3;
    normal: Vec3;
    text: string;
    cls?: string;
    /** The outline a question is about. */
    round?: Vec3[];
    /** Always, also when the body is in front. */
    always?: boolean;
    dy?: number;
  }
  let tagList: Tag[] = [];

  // (The same mesh for the same glass, so it is made once.)
  const flipped = new WeakMap<GlassMesh, GlassMesh>();
  const mirrored = (g: GlassMesh) => flipped.get(g) ?? (flipped.set(g, W.mirrorGlass(g)), flipped.get(g)!);
  const pane = (key: string, side: string, mesh: GlassMesh, color: number, opacity: number, more: Partial<PaneItem> = {}): PaneItem => ({ key, side, mesh, lines: rimOf(mesh), color, opacity, ...more });

  // The raised edge as it will be, made once for each glass and size.
  const SEAL = 0x23282f;
  const seals = new WeakMap<GlassMesh, { size: string; mesh: GlassMesh }>();
  function seal(g: GlassMesh): PaneItem {
    const e = band(choices()), size = `${e.width}|${e.height}`, known = seals.get(g);
    const mesh = known?.size === size ? known.mesh : W.bandMesh(g, e);
    if (mesh !== known?.mesh) seals.set(g, { size, mesh });
    return { key: '', mesh, lines: [], color: SEAL, opacity: 0.9 };
  }
  /** Does the body in view have the raised edge of this window already? */
  function sealMade(w: ListWindow): boolean {
    const step = wholeShown ? undefined : api.built().find((s) => s.enabled && s.type === 'windows'), p = step?.params as { windows?: W.StepWindow[]; band?: WindowSizes['band'] } | undefined, x = p?.windows?.find((q) => q.id === w.key || q.id.startsWith(`${w.key}/`));
    return !!x && (x.band ?? (!!p!.band && !p!.band.off));
  }

  function panes(): PaneItem[] {
    const out: PaneItem[] = [], list = listNow();
    tagList = [];
    if (list.kind === 'looking' || api.following()) return out;
    const beside = (w: ListWindow) => {
      const s = list.strips.find((q) => q.window === w.key)?.points[0];
      return s && w.sides !== 'centre' ? s.reduce((t, q) => t + q[0], 0) / s.length : null;
    };
    const p = page, editing = p.at === 'edit' ? p : null, quiet = p.at !== 'list';
    for (const w of list.windows) {
      if (w.replaced || !w.outline || w.state === 'none' || (w.state === 'unsure' && p.at === 'add' && p.edges.length)) continue;
      if (editing && w.key === editing.key) {
        const g = editing.glass, sides: Side[] = editing.draft.sides === 'both' ? ['left', 'right'] : [editing.side];
        if (g) for (const s of sides) out.push(pane('draft', s, s === editing.side ? g : W.mirrorGlass(g), BLUE, 0.45, { lines: [], front: s === editing.side }));
        if (g && W.hasBand(list.choices, editing.draft)) for (const s of sides) out.push(seal(s === editing.side ? g : mirrored(g)));
        continue;
      }
      const amber = W.isAsk(w), on = w.state === 'ticked', edged = on && !quiet && W.hasBand(list.choices, { make: w.make, band: w.saved?.band }) && !sealMade(w);
      for (const g of w.glass) {
        if (!g.mesh.t.length) continue;
        if (edged) out.push(seal(g.mesh));
        const strong = w.check ? 0.3 : amber ? 0.34 : !on ? 0.06 : w.make === 'leave' ? 0.15 : w.done && w.make === 'open' ? 0.3 : 0.5;
        out.push(pane(w.key, g.side, g.mesh, amber ? AMBER : on ? BLUE : 0x9aa4b0, quiet ? Math.min(strong, 0.2) : strong, { line: amber ? AMBER_LINE : on ? LINE : 0x7d8793, dashed: amber }));
        if (names && p.at !== 'add' && p.at !== 'corners' && (on || amber)) tagList.push({ at: spotOf(g.mesh, beside(w)), normal: g.side === 'right' && w.sides === 'both' && w.facing[1] < 0 ? mirrorPoint(w.facing) : g.side === 'left' && w.sides === 'both' && w.facing[1] > 0 ? mirrorPoint(w.facing) : w.facing, text: amber ? `${w.name}?` : w.name, cls: `${amber ? 'amber' : ''}${quiet ? ' small' : ''}`, ...(amber ? { round: rimOf(g.mesh)[0] } : {}) });
      }
    }
    if (p.at === 'list')
      for (const s of list.strips) if (!list.windows.find((w) => w.key === s.window)?.done) for (const m of s.meshes) out.push({ key: '', mesh: m, lines: [], color: 0xffffff, opacity: 0.95, above: true });
    if (p.at === 'add') {
      const e = p.edges[p.no];
      if (e?.glass) {
        out.push(pane('', '', e.glass, BLUE, 0.6));
        if (names) tagList.push({ at: spotOf(e.glass), normal: e.normal, text: `${p.place ? PLACE_NAME[p.place] : e.name || 'Window'}?`, cls: 'amber', always: true });
      }
    }
    if (p.at === 'corners' && p.glass) out.push(pane('', '', p.glass, BLUE, 0.42, { lines: [] }));
    if (p.at === 'shapes') {
      const set = lastSet?.set;
      for (const [i, w] of list.others.entries()) {
        const mesh = set?.others.find((o) => o.centre === w.centre)?.glass, n = w.normal, l = Math.hypot(...n) || 1;
        const curve = roundedClosedCurve(w.points, w.corners, w.rounds, 0.4).map((q) => q.map((x, k) => x + (0.15 * n[k]!) / l) as Vec3);
        const both: [GlassMesh | undefined, Vec3[], Vec3][] = [[mesh, curve, n], ...(w.mirror ? ([[mesh && W.mirrorGlass(mesh), curve.map(mirrorPoint), mirrorPoint(n)]] as [GlassMesh | undefined, Vec3[], Vec3][]) : [])];
        for (const [m, c, normal] of both) {
          out.push({ key: `shape:${i}`, side: '', mesh: m, lines: m ? rimOf(m) : [c], color: BLUE, opacity: 0.12, line: 0x9aa4b0 });
          if (names) tagList.push({ at: m ? spotOf(m) : c[0]!, normal, text: shapeName(list.others, i), cls: 'small' });
        }
      }
    }
    return out;
  }

  /** The line at the foot of the view. */
  function sayNow() {
    const p = page, refused = (p.at === 'edit' || p.at === 'corners') && p.refused;
    if (refused) return { bold: 'Not there.', text: refused, icon: 'warn', amber: true };
    if (p.at === 'edit') {
      if (p.pick && 'side' in p.pick) return { bold: 'Drag the yellow knob', text: 'to bend this side. Click a dot to round that corner.', icon: 'line' };
      if (p.pick) return { bold: 'Drag the dot', text: 'to move this corner. Click a bar to bend a side.', icon: 'line' };
      return p.fresh ? { bold: 'Drag the glass', text: 'to its place. Then drag the dots and bars to fit.', icon: 'line' } : { bold: 'Drag a dot or a bar.', text: 'Click one to round a corner or bend a side.', icon: 'line' };
    }
    if (p.at === 'corners') return p.points.length < 3 ? { bold: p.points.length ? 'Click the next corner.' : 'Click the first corner', text: p.points.length ? '' : 'of the window on the car.', icon: 'line' } : { bold: 'Click the next corner,', text: 'or the green one to finish.', icon: 'line' };
    if (p.at === 'add') {
      if (p.busy) return { bold: p.put ? 'Putting it on…' : 'Following the edge…', text: '', icon: 'window' };
      if (p.edges.length) return { bold: 'Not the glass?', text: p.edges.length > 1 ? 'Try the next edge, or put a ready shape on.' : 'Put a ready shape on.', icon: 'window' };
      if (p.none) return { bold: 'Pick a ready shape', text: 'and it lands on this spot.', icon: 'window' };
      return p.put ? { bold: 'Click where its middle goes.', text: 'You can turn the car first.', icon: 'target' } : { bold: 'Click the glass of the window.', text: 'You can turn the car first.', icon: 'target' };
    }
    if (p.at === 'shapes') return { bold: 'Tick what should be open.', text: 'You can also click it on the car.', icon: 'window' };
    const list = listNow(), l = api.following() ? { bold: 'Putting the windows on the changed body\u2026', text: 'You can turn the car meanwhile.' } : W.viewLine(list), open = list.windows.length > 0 && !/\?/.test(l.bold) && /open\.$/.test(l.bold);
    return { ...l, icon: open ? 'check' : 'window' };
  }

  function draw() {
    if (!active || !api.result()) return;
    const list = listNow();
    const want = W.glassWanted(list, rough.size ? new Map([...glass].filter(([k]) => !rough.has(k))) : glass);
    if (want.length && !api.busy() && !asking) {
      asking = true;
      const key = bodyKey();
      void api
        .glass(want)
        .then((r) => {
          if (bodyKey() === key) want.forEach((q) => rough.delete(q.id)), r.glass.forEach((g) => glass.set(g.id, W.soundGlass(g)));
          asking = false;
          draw();
        })
        .catch(() => (want.forEach((q) => rough.delete(q.id)), (asking = false)));
    }
    viewport.showPanes(panes());
    const s = failed?.key === searchKey() || aside() ? null : sayNow();
    say = s;
    sayBox.hidden = !say;
    if (say) {
      sayBox.classList.toggle('amber', !!say.amber);
      sayBox.innerHTML = `${api.icon(say.icon)}<span><b>${esc(say.bold)}</b> ${esc(say.text)}</span>`;
    }
    viewport.render();
  }
  let asking = false;

  function frame() {
    if (!active) return;
    const p = page, marks = ed.marks();
    svg.innerHTML = marks || (p.at === 'add' && p.none && p.spot ? spotRing(at2(p.spot.at)) : '');
    // (The buttons over the view keep their place: a name goes beside them.)
    const r0 = host.getBoundingClientRect(), boxes = [...host.querySelectorAll('.float, .strip')].map((b) => b.getBoundingClientRect()).filter((b) => b.width > 0).map((b) => ({ x0: b.left - r0.left - 4, x1: b.right - r0.left + 4, y0: b.top - r0.top - 4, y1: b.bottom - r0.top + 4 })), W0 = host.clientWidth, H0 = host.clientHeight;
    let html = '';
    const widthOf = (text: string, cls: string) => text.length * (/small/.test(cls) ? 5.9 : 6.2) + 18;
    const tag = (x: number, y: number, text: string, cls: string) => {
      const half = widthOf(text, cls) / 2;
      const nx = Math.min(Math.max(x, half + 66), W0 - half - 8);
      for (const dy of [0, 13, -13, 26, -26, 40]) {
        const ny = y + dy, box = { x0: nx - half, x1: nx + half, y0: ny - 12, y1: ny + 12 };
        if (box.y0 < 0 || box.y1 > H0 || boxes.some((b) => box.x0 < b.x1 && box.x1 > b.x0 && box.y0 < b.y1 && box.y1 > b.y0)) continue;
        boxes.push(box);
        html += `<div class="nm ${cls}" style="left:${nx.toFixed(1)}px;top:${ny.toFixed(1)}px">${esc(text)}</div>`;
        return;
      }
    };
    for (const t of tagList) {
      if (!t.always && !viewport.sees(t.at, t.normal)) continue;
      const [x, y] = at2(t.at);
      if (x < -20 || y < 0 || x > W0 + 20 || y > H0) continue;
      // (A question about a small window stands under it: its outline is what is to be judged.)
      const edge = t.round?.map(at2), wide = edge ? Math.max(...edge.map((q) => q[0])) - Math.min(...edge.map((q) => q[0])) : Infinity;
      if (edge && wide < 1.6 * widthOf(t.text, t.cls ?? '')) tag((Math.max(...edge.map((q) => q[0])) + Math.min(...edge.map((q) => q[0]))) / 2, Math.max(...edge.map((q) => q[1])) + 16, t.text, t.cls ?? '');
      else tag(x, y + (t.dy ?? 0), t.text, t.cls ?? '');
    }
    if (p.at === 'add' && p.none && p.spot) { const [x, y] = at2(p.spot.at); tag(x, y - 32, 'No edge here', 'amber'); }
    if (p.at === 'corners' && p.points.length >= 3) { const [x, y] = at2(p.points[0]!); tag(x, y + 30, 'Click here to finish', ''); }
    tags.innerHTML = html;
  }
  viewport.onDrawn.push(frame);

  // ---------------------------------------------------------- the mouse

  const canvas = viewport.canvas;
  let press: { x: number; y: number } | null = null;

  canvas.addEventListener(
    'pointerdown',
    (e) => {
      press = null;
      if (e.button !== 0 || !ready()) return;
      press = { x: e.clientX, y: e.clientY };
      ed.down(e);
    },
    true,
  );
  canvas.addEventListener(
    'pointermove',
    (e) => {
      if (!active) return;
      if (ed.move(e)) return;
      if (e.buttons || !ready()) return;
      if (page.at === 'corners') {
        page.mouse = ed.here(e);
        if (page.points.length) viewport.render();
      }
      canvas.style.cursor = ed.cursor(e) || (page.at === 'add' || page.at === 'corners' ? 'crosshair' : page.at === 'edit' ? '' : viewport.pickPane(e)?.key ? 'pointer' : '');
    },
    true,
  );
  canvas.addEventListener(
    'pointerup',
    (e) => {
      if (ed.up(e)) return;
      const p0 = press;
      press = null;
      if (!p0 || e.button !== 0 || !ready() || Math.hypot(e.clientX - p0.x, e.clientY - p0.y) > 4) return;
      click(e);
    },
    true,
  );
  function click(e: MouseEvent) {
    const p = page;
    if (p.at === 'add') return void clickCar(p, e);
    if (p.at === 'corners') {
      if (ed.clickCorner(p, e)) void finish(p);
      return;
    }
    const at = viewport.pickPane(e);
    if (p.at === 'shapes') {
      if (at?.key.startsWith('shape:')) run1(`shapeon|${at.key.slice(6)}`);
      return;
    }
    const list = listNow(), w = at && list.windows.find((x) => x.key === at.key);
    if (p.at === 'edit') {
      const now = current(p, list);
      // Another window, when this one was not changed; beside it: nothing is picked.
      if (w && !p.fresh && now && !W.editChanged(now, settled(p, now))) return (page = { at: 'list' }), edit(w, at!.side as Side);
      if (p.pick) (p.pick = null), api.renderPanel();
      return;
    }
    if (w) edit(w, at!.side as Side);
  }

  /** Keys while the panel is open. True: it was for here. */
  function key(e: KeyboardEvent): boolean {
    if (!active) return false;
    const p = page;
    if (p.at === 'list') return false;
    if (e.key === 'Escape') {
      if (p.at === 'edit' && p.pick) (p.pick = null), api.renderPanel();
      else run1('back');
      return true;
    }
    if (e.key === 'Enter' && !(e.target as Element)?.closest?.('button, a, input, select')) {
      if (p.at === 'edit') run1('done');
      else if (p.at === 'corners' && p.points.length >= 3) run1('finish');
      else if (p.at === 'add' && p.edges.length) run1('use');
      return true;
    }
    if (e.key === 'Backspace' || e.key === 'Delete') {
      if (p.at === 'corners' && p.points.length) run1('uncorner');
      else if (p.at === 'edit' && p.pick && 'corner' in p.pick) run1('uncorner');
      return true;
    }
    return false;
  }
  /** Undo on a window's page takes the last change to it back first. False: the project's own last change is to be undone. */
  function undo(): boolean {
    if (!active) return false;
    if (page.at === 'corners' && page.points.length) return run1('uncorner'), true;
    if (page.at !== 'edit') return leftFor();
    return ed.step(page) || (page.fresh ? (go({ at: 'list' }), true) : leftFor());
  }
  function redo(): boolean {
    if (!active) return false;
    return (page.at === 'edit' && ed.step(page, false)) || leftFor();
  }
  // The project changes under the page: back to the list, for what the page holds is of before.
  function leftFor() {
    if (page.at !== 'list') go({ at: 'list' });
    return false;
  }

  // ---------------------------------------------------------- opening and leaving

  function body() {
    const want = active && page.at !== 'list' && page.at !== 'shapes' && api.built().some((s) => s.enabled && CUTTING_STEPS.has(s.type));
    if (!want) {
      if (wholeShown) (wholeShown = false), api.showBody(null);
      return;
    }
    if (wholeShown || api.busy()) return;
    if (whole) {
      wholeShown = true;
      return api.showBody(whole);
    }
    const key = bodyKey();
    if (wholeAsked === key) return;
    wholeAsked = key;
    void api
      .wholeBody()
      .then((m) => {
        if (bodyKey() === key) whole = m;
      })
      .catch((e: Error) => api.toast(e.message, 'bad'))
      .finally(() => {
        wholeAsked = '';
        if (whole) body(), draw();
      });
  }
  /** After each time the panel is drawn. on: this panel is the one that shows. */
  function sync(on: boolean) {
    if (!on && active) {
      const p = page, kept = p.at === 'edit' ? p : null, project = api.project();
      if (kept && !untouched(kept) && project && api.result()) {
        const list = listNow(), w = current(kept, list);
        if (w && (pending || W.editChanged(w, settled(kept, w)))) {
          const c = fits(W.doneEdit(list, w, settled(kept, w)));
          queueMicrotask(() => api.project() === project && (api.commit(() => store(c), false)));
        }
      }
      active = false;
      page = { at: 'list' };
      pending = press = standing = naming = null;
      ed.fresh();
      layer.hidden = true;
      canvas.style.cursor = '';
      viewport.showPanes(null);
      body();
      return;
    }
    if (!on) return;
    active = true;
    layer.hidden = false;
    body();
    draw();
  }

  return {
    panel,
    act: run1,
    field: fieldSet,
    key,
    undo,
    sync,
    /** Open the page to add a window. */
    add: () => startAdd(null),
    /** The model in view was set again (a new build). */
    redo,
    markOf,
    bodyShown() {
      wholeShown = false;
    },
    get wholeShown() {
      return wholeShown;
    },
    /** Another body was opened. */
    reset() {
      page = { at: 'list' };
      pending = lastSet = failed = whole = naming = null;
      found.clear();
      glass.clear();
      off.clear();
      edges.clear();
    },
    /** The list as it is now, or null while the windows are not known. */
    list(): WindowList | null {
      if (!api.project() || !api.result() || !found.has(searchKey())) return null;
      const l = listNow();
      return l.kind === 'looking' ? null : l;
    },
    /** The same, looking first when needed; null when that fails (now: also when it failed before). */
    async known(c = choices(), now = false): Promise<WindowList | null> {
      const from = api.project();
      if (failed?.key === searchKey(c) && !now) return null;
      try {
        await search(c);
      } catch {
        return null;
      }
      return api.project() === from && found.has(searchKey(c)) ? listWith(c) : null;
    },
    /** The list for the body as it is built, all known of it: is it a shell, and do the user's own outlines still fit. Null when that fails. */
    async settled(): Promise<WindowList | null> {
      const from = api.project(), c = from?.windows ?? W.newChoices();
      try {
        await search(c);
        for (let i = 0; bodyNow().waiting === 'look'; i++) {
          if (i > 600 || api.shell() === 'failed') return null;
          await new Promise((r) => setTimeout(r, 200));
          if (api.project() !== from || api.busy()) return null;
        }
        listWith(c);
        await Promise.all(measuring.values());
      } catch {
        return null;
      }
      return api.project() === from && !api.busy() && found.has(searchKey(c)) ? listWith(c) : null;
    },
    /**
     * The body changed under the windows of the Windows step: they stay, on the new body (windowcarry.ts).
     * on, from: the mark and the steps of the body they were made on, null when it is not known. Null when Anvil cannot look.
     * plan: what to build now; its `again` counts only when the car was turned: then other windows are the ones Master Hollow opens.
     */
    async carry(was: readonly W.StepWindow[], on: string | undefined, from: Step[] | null): Promise<{ list: WindowList; choices: WindowChoices; ask: string[]; fresh: string[]; turned: boolean } | null> {
      const list = await this.settled(), project = api.project(), key = bodyKey();
      if (!list) return null;
      const all = C.toCarry(was), old = all.map(C.stepOutline), had = C.withoutFresh(list.choices);
      try {
        // (Asked apart: a Scale that was put in has grown the user's choices already, but not always the step.)
        const now = await api.carry(from, old, []), mine = C.choicesToCarry(had), said = from && mine.spots.length ? await api.carry(from, mine.outlines, mine.spots) : null;
        const carried = all.map((window, i): C.Carried => ({ window, old: old[i]!, outline: W.fineOutline(now.outlines[i]!), fits: now.outlines[i]!.sure }));
        if (api.project() !== project || api.busy() || bodyKey() !== key) return null;
        const { turned } = now, moved = from ? C.movedWindows(had, said ?? now, on, bodyMark()) : had;
        const { choices, ask, fresh } = C.carryWindows(listWith(moved), was, carried, bodyMark(), turned);
        return { list: listWith(choices), choices, ask, fresh, turned: turned.about || turned.crossed || turned.aside };
      } catch (e) {
        // (The reason first; what follows from it is told by who asked.)
        if (api.project() === project && !api.busy()) api.toast((e as Error).message, 'bad');
        return null;
      }
    },
    bodyKey,
    bodyMark,
    /** Is it hollow, and what has to be waited for. */
    bodyNow,
    get lookFailed() {
      return !!api.project() && failed?.key === searchKey();
    },
    /** Save choices made elsewhere (Feature layout), and build what they ask. */
    async take(change: (list: WindowList) => WindowChoices): Promise<void> {
      const list = await this.settled();
      if (!list) throw Error('Anvil could not look for the windows. Open Windows and try it there.');
      keep(change(list), true);
    },
    listWith,
  };
}
export type WindowsPanel = ReturnType<typeof createWindowsPanel>;
