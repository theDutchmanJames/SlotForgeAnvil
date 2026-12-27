// The Windows panel: it looks for the windows by itself, shows them as blue glass on
// the car and as one list, and takes the user's answers. A window is changed square
// on, by dots, bars and a knob, on a copy and on the body before the cut.
// What it all means (the list, the words, the plan, the outline sums) is in
// geometry/windowlist.ts; main.ts hands in the rest through `api`.
import { fromUnits, toUnits } from './project.ts';
import { escapeHTML as esc } from './build-sheet.ts';
import { mirrorPoint, roundedClosedCurve } from './geometry/curve.ts';
import { CUTTING_STEPS, readEdge, usualEdge } from './geometry/windows.ts';
import * as W from './geometry/windowlist.ts';
import * as C from './geometry/windowcarry.ts';
import { PLACE_NAMES } from './geometry/trace.ts';
import type { EngineEdge, EngineWindow, FinderSettings, GlassMesh, GlassOutline, WindowGlass, WindowPlace, WindowRole } from './geometry/trace.ts';
import type { BodyNow, Edit, ListWindow, Outline, PanelSet, ReadyKind, Side, Sides, WindowChoices, WindowDraft, WindowList, WindowPlan, WindowSizes } from './geometry/windowlist.ts';
import type { GlassKind } from './geometry/windows.ts';
import type { MasterInfo, MasterParams } from './geometry/masterhollow.ts';
import type { Mesh, Vec2, Vec3 } from './geometry/types.ts';
import type { PaneItem, Viewport } from './viewport.ts';
import type { Project, Step } from './project.ts';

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
  /** Did the model come as a shell, so that it needs no Hollow? */
  shell(): 'yes' | 'no' | 'waiting' | 'failed';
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
  sizes(): Required<WindowSizes>;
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
  goGlass(): void;
  goOn(): void;
  /** The view was turned from here: none of the view buttons is on; back: as it was before. */
  viewTurned(back?: boolean): void;
}

type Pick = { corner: number } | { side: number } | null;
interface EditPage {
  at: 'edit';
  key: string;
  draft: WindowDraft;
  /** The side of the car it is shown on; the draft's outline is on that side. */
  side: Side;
  pick: Pick;
  /** A new window: how it came, and where. */
  fresh: { from: 'shape' | 'corners' | 'guess'; kind?: ReadyKind; at: Vec3; normal: Vec3; place: WindowPlace | null } | null;
  undo: WindowDraft[];
  redo: WindowDraft[];
  refused: string;
  glass: GlassMesh | null;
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
interface CornersPage {
  at: 'corners';
  place: WindowPlace | null;
  points: Vec3[];
  normals: Vec3[];
  both: boolean;
  mouse: Vec2 | null;
  refused: string;
  glass: GlassMesh | null;
}
type Page = { at: 'list' } | EditPage | AddPage | CornersPage | { at: 'shapes'; which: 'lamps' | 'others' };

const BLUE = 0x6fb6ff, LINE = 0x8cc6ff, AMBER = 0xe6b84f, AMBER_LINE = 0xf0c25a;
const GLASS: [GlassKind, string, string][] = [
  ['inside', 'Inside', 'Behind the wall, glued in from inside'],
  ['flush', 'Outside, flush', 'In a rebate, level with the body'],
  ['top', 'Outside, on top', 'Over the opening, standing proud'],
  ['setin', 'Set in', 'In a stepped seat, a press fit'],
];
const SHAPES: [ReadyKind, string, string][] = [
  ['windscreen', 'Windscreen', '<path d="M9 3Q22 1 35 3L42 20Q22 24 2 20z"/>'],
  ['side', 'Side', '<path d="M15 3H38L41 21H3z"/>'],
  ['rear', 'Rear', '<path d="M10 4Q22 2 34 4L40 20Q22 22 4 20z"/>'],
  ['round', 'Round', '<circle cx="22" cy="12" r="10"/>'],
  ['lamp', 'Lamp', '<rect x="7" y="4" width="30" height="16" rx="6"/>'],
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
          found.set(key, set);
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
  const shells = new Map<string, boolean>();
  function shellNow(): boolean | null {
    const key = JSON.stringify([bodyKey(), api.built().filter((s) => s.enabled && s.type !== 'windows' && CUTTING_STEPS.has(s.type)).map((s) => s.type)]);
    const known = shells.get(key), now = known == null ? api.shell() : 'no';
    if (known == null && (now === 'yes' || now === 'no')) shells.set(key, now === 'yes');
    return shells.get(key) ?? null;
  }
  function bodyNow(): BodyNow {
    const built = api.built(), report = (id: string) => api.result()?.results.find((r) => r.id === id);
    const hollowed = built.find((s) => s.enabled && s.type === 'hollow' && report(s.id)?.state === 'ok');
    const m = masterStep(), info = m && report(m.id)?.state === 'ok' ? (report(m.id)!.info as MasterInfo | undefined) : undefined;
    const step = built.find((s) => s.enabled && s.type === 'windows'), cutInfo = step && (report(step.id)?.info as { windows?: { id?: string; shut?: boolean }[]; warnings?: string[] } | undefined), cut = cutInfo?.windows;
    const shell = built.some((s) => s.enabled && s.type === 'hollow') ? false : shellNow(), waiting = api.busy() || api.partly() ? 'build' : shell == null ? 'look' : api.following() ? 'build' : undefined;
    return {
      hollow: !!hollowed || !!shell,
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
    const offCar = new Set(list.windows.filter((w) => (w.own || w.changed) && w.outline && !pending && besideCar(w.outline)).map((w) => w.key));
    return offCar.size || Object.values(away).some((v) => v > 0) ? onCar(W.windowList(set, c, body, { glass, away, offCar })) : list;
  }
  // How far the whole edge of an outline lies off the body (mm), by body and outline; asked once.
  const edges = new Map<string, number>();
  function measureEdge(o: Outline): Promise<void> | null {
    const k = `${bodyKey()}|${W.outlineKey(o)}`;
    if (edges.has(k) || api.busy() || api.partly()) return null;
    const running = measuring.get(`edge ${k}`);
    if (running) return running;
    const long = o.points.reduce((s, p, i) => s + Math.hypot(...p.map((v, j) => v - o.points[(i + 1) % o.points.length]![j]!)), 0);
    const job = api
      .outlinesOff([W.outlineCurve(o, Math.max(0.2, long / 48))])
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
  function besideCar(o: Outline): boolean {
    const d = edges.get(`${bodyKey()}|${W.outlineKey(o)}`);
    if (d == null) void measureEdge(o);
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
    glassFor = '';
    api.render();
    document.querySelector('#panel')!.scrollTop = 0;
  }
  const dimsOf = (o: Outline) => {
    const f = W.planeOf(o.normal), p = W.outlineCurve(o, 0.5).map(f.flat), xs = p.map((q) => q[0]), ys = p.map((q) => q[1]);
    const lo: Vec2 = [Math.min(...xs), Math.min(...ys)], hi: Vec2 = [Math.max(...xs), Math.max(...ys)];
    // (Its middle, on its own plane.)
    const n = f.n, h = o.points.reduce((s, q) => s + q[0] * n[0] + q[1] * n[1] + q[2] * n[2], 0) / o.points.length, m: Vec2 = [(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2];
    return { w: hi[0] - lo[0], h: hi[1] - lo[1], middle: [0, 1, 2].map((k) => m[0] * f.u[k]! + m[1] * f.v[k]! + h * n[k]!) as Vec3 };
  };
  function square(o: Outline, room: number) {
    const d = dimsOf(o), c = viewport.canvas, across = c.clientHeight / Math.max(1, c.clientWidth);
    viewport.squareOn(d.middle, o.normal, Math.max(d.h / 2, (d.w / 2) * across, 2) * room);
    api.viewTurned();
  }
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
      if (!glass.has(key)) glass.set(key, same ? p.glass : W.mirrorGlass(p.glass)), glassFor !== W.outlineKey(p.draft.outline) && rough.add(key);
    }
    if (!c) return;
    keep(c, cut && allDone());
  }

  async function lay(o: Outline, was: Outline | null): Promise<Outline> {
    const laid = await api.drape(o.points, o.normal);
    return {
      ...o,
      points: o.points.map((p, i): Vec3 => {
        // (What did not move stays; a side's middle can lie over a hole or a step beside the frame.)
        if (was && was.points.length === o.points.length && was.points[i]!.every((v, k) => Math.abs(v - p[k]!) < 1e-3)) return p;
        const q = laid[i]!;
        return !was || Math.hypot(q[0] - p[0], q[1] - p[1], q[2] - p[2]) < 3 ? q : p;
      }),
    };
  }
  const bounds = () => {
    const b = api.result()!.stats.bounds;
    return { min: b.min as Vec3, size: b.size as Vec3 };
  };
  /** A ready shape on a spot of the body, and its page. */
  async function put(kind: ReadyKind, at: Vec3, normal: Vec3, place: WindowPlace | null) {
    const before = page, base = listWith(api.project()!.windows ?? W.newChoices());
    try {
      let flat = W.readyOutline(kind, at, normal, bounds().size);
      // It lies as the body does under all of it: a click on the back of a slat says nothing about the window's own lie.
      for (let i = 0; i < 4; i++) {
        const middle = dimsOf(flat).middle, spread = [middle, ...flat.points.flatMap((p) => [0.35, 0.7, 1].map((s) => p.map((v, k) => middle[k]! + (v - middle[k]!) * s) as Vec3))];
        const next = W.readyOutline(kind, at, W.facingThrough(await api.pointsUnder(spread, flat.normal), flat.normal), bounds().size), turned = next.normal.reduce((s, v, k) => s + v * flat.normal[k]!, 0);
        if (turned < 0.2) break;
        flat = next;
        if (turned > 0.9998) break;
      }
      const outline = await lay(flat, null);
      if (page !== before) return;
      const front = at[0] < bounds().min[0] + bounds().size[0] / 2, onSide = Math.abs(outline.normal[1]) > 0.7;
      const role: WindowRole | undefined = W.readyRole(kind) ?? (kind === 'lamp' ? (front ? 'headlamp' : 'taillamp') : onSide ? 'side' : 'other');
      const made = W.addWindow(base, { outline, from: 'shape', place, role, ...(kind === 'round' && !place ? { name: 'Round window' } : {}), ...(kind === 'lamp' ? { lamp: true } : {}), bounds: bounds() });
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
      p.edges = edges.filter((x) => W.outlineOfEdge(x));
      p.none = !p.edges.length;
      // (A click past the car, or through an open cockpit.)
      if (p.none && !spot) (p.none = false), api.toast('Click on the car itself, on the glass of a window.');
    } catch (err) {
      if (page === p) api.toast((err as Error).message, 'bad');
    }
    p.busy = false;
    if (page === p) api.renderPanel();
  }

  // ---------------------------------------------------------- glass for the outline at hand

  let glassFor = '',
    glassBusy = false;
  function askGlass() {
    const p = page;
    if (p.at !== 'edit' && p.at !== 'corners') return;
    const o = p.at === 'edit' ? p.draft.outline : p.points.length >= 3 ? W.finishCorners(p.points, facing(p)).outline : null;
    if (!o) return void (p.glass = null);
    const key = W.outlineKey(o);
    if (glassBusy || key === glassFor) return;
    glassBusy = true;
    void api
      .glass([W.glassQuery(o)])
      .then(
        (r) => {
          if (page !== p) return;
          p.glass = r.glass[0] ?? null;
          glassFor = key;
          draw();
        },
        () => void (glassFor = key),
      )
      .finally(() => {
        glassBusy = false;
        if (page === p) askGlass(); // (it moved on meanwhile)
      });
  }
  const facing = (p: CornersPage): Vec3 => [0, 1, 2].map((k) => p.normals.reduce((s, n) => s + n[k]!, 0)) as Vec3;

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
    if (page.at === 'shapes' && list.kind !== 'looking') return shapesPanel(list, page.which);
    return listPanel(list);
  }

  function listPanel(list: WindowList): string {
    const { fresh } = setNow(), title = (l: W.Line) => api.head('Windows', line(l));
    if (failed?.key === searchKey()) return `${api.head('Windows', '')}<div class="note bad">Anvil could not look for the windows. ${esc(failed.why)}</div>${foot('', btn('Look again', act('look'), 'primary'))}`;
    if (list.body.waiting === 'look' && api.shell() === 'failed') return `${api.head('Windows', '')}<div class="note bad">Anvil could not look at the body, so it does not know yet whether it is hollow.</div>${foot('', btn('Look again', act('look'), 'primary'))}`;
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
    const note = W.masterNote(list), next = W.nextStep(list), lamps = W.pairsText([...list.lamps, ...list.windows.filter((w) => w.lamp).map((w) => ({ mirror: w.sides === 'both' }))]);
    const info = api.built().find((s) => s.enabled && s.type === 'windows'), warnings = ((info && api.result()?.results.find((r) => r.id === info.id)?.info) as { warnings?: string[] } | undefined)?.warnings ?? [];
    const busy = next.kind === 'busy';
    return `${title(W.headLine(list))}
      ${rows ? `<div class="wl">${rows}</div>` : ''}${W.openGuesses(list).length > 1 ? `<div class="row">${btn('Use all', act('useall'), 'sm ghost')}</div>` : ''}${strips}
      ${note ? `<div class="hint">${esc(note)}</div>` : ''}
      ${W.panelWarnings(list, warnings).map((w) => `<div class="note warn">${esc(/[.!?]$/.test(w) ? w : `${w}.`)}</div>`).join('')}
      <div class="two">${btn('+ Add a window', act('add'), 'sm ghost')}${btn(`Lamps${lamps ? ` (${lamps})` : ''}`, act('lamps'), 'sm ghost')}</div>
      ${api.sec('more', 'More', 'strip, glass, names', moreBody(list))}
      ${foot(busy || !next.hint ? '' : line(next.hint), busy || !fresh ? btn(busy ? next.text : 'Looking…', '', next.red ? 'primary' : 'ghost wide', 'disabled') : btn(next.text, act('go'), next.red ? 'primary' : 'ghost wide'))}`;
  }
  const field = (label: string, control: string, tip = '') => `<label class="set"${tip ? ` title="${esc(tip)}"` : ''}>${label}${control}</label>`;
  const glassSelect = (name: string, now: string, first = '') => `<select data-field="${name}">${first ? `<option value="">${first}</option>` : ''}${GLASS.map(([k, n, t]) => `<option value="${k}" title="${t}"${k === now ? ' selected' : ''}>${n}</option>`).join('')}</select>`;
  const outside = (list: WindowList) => list.windows.some((w) => w.state === 'ticked' && w.make === 'open' && (w.seat.glass ?? list.choices.sits) !== 'inside');
  // Windows the Windows step cuts, or the model came with: Master Hollow makes the level edge of its own.
  const ownCut = (list: WindowList) => list.windows.some((w) => w.state === 'ticked' && w.make === 'open' && !w.lamp && (w.seat.glass ?? list.choices.sits) === 'inside' && !w.opened.length);
  function moreBody(list: WindowList) {
    const c = list.choices, z = { ...api.sizes(), ...c.sizes }, u = units();
    const size = (k: keyof WindowSizes, label: string, tip = '') => field(label, api.num(`wn-size-${k}`, shown(z[k] as number, 2), u, 'any', 'min="0"'), tip);
    return `${field('Slimmest strip that stays', api.num('wn-strip', c.strip == null ? '' : shown(c.strip, 2), u, 'any', `min="0" placeholder="${list.usualStrip == null ? 'usual' : shown(list.usualStrip)}"`), 'A strip between two panes that is slimmer than this goes with the glass')}
      ${list.guessing.pillar ? field('Pillar between suggestions', api.num('wn-pillar', c.guessPillar == null ? '' : shown(c.guessPillar, 2), u, 'any', `min="0" placeholder="${list.guessing.usual == null ? 'usual' : shown(list.guessing.usual)}"`), 'How much of the body stays at least between two suggested windows. More also leaves more under the roof. Empty: by itself') : ''}
      ${list.guessing.sides ? field('Side windows a side', `<select data-field="wn-sides"><option value="">By itself</option>${W.GUESS_SIDES.map((n) => `<option${n === c.guessSides ? ' selected' : ''}>${n}</option>`).join('')}</select>`) : ''}
      ${size('recess', 'Painted windows sink')}
      ${field('Glass sits', glassSelect('wn-sits', c.sits))}
      ${outside(list) ? `${size('glassThick', 'Glass thickness', 'Of the clear sheet or printed glass you use')}${size('overlap', 'Glass overlaps the body')}${size('minWall', 'Thinnest wall behind it')}${size('relief', 'Pocket at sharp corners', 'A small round pocket, so glass with square corners fits. 0: none')}
      <div class="set">Round a hole in the model${segs([{ on: z.openSeat !== 'frame', text: 'On its lip', a: act('seat', 'lip'), tip: 'The body stays as it is' }, { on: z.openSeat === 'frame', text: 'Wider frame', a: act('seat', 'frame'), tip: 'The hole is made smaller first, so the glass sits flush' }])}</div>` : ''}
      ${ownCut(list) ? `<div class="set" title="Leaves the wall inside level round each window, so flat sheet lies on it all round and sits less deep. The outside does not change; the posts between the windows get weaker.">Level edge for the glass<label class="sw"><input type="checkbox" aria-label="Level edge for the glass" ${act('edge')} ${z.seat ? 'checked' : ''}><i></i></label></div>
      ${z.seat ? `${field('Its width', api.num('wn-edge-width', shown(z.seat.width, 2), u, 'any', 'min="0"'))}${field('Thinnest wall there', api.num('wn-edge-wall', shown(z.seat.wall, 2), u, 'any', 'min="0"'))}${field('Its depth', api.num('wn-edge-depth', z.seat.depth ? shown(z.seat.depth, 2) : '', u, 'any', 'min="0" placeholder="auto"'), 'How far behind the outside of the glass it lies. Empty: as shallow as the wall allows')}` : ''}` : ''}
      <div class="set">Names on the car<label class="sw"><input type="checkbox" aria-label="Names on the car" ${act('names')} ${names ? 'checked' : ''}><i></i></label></div>
      <div class="set">Grilles and other shapes${list.others.length ? btn(`Show ${list.others.length}`, act('others'), 'sm ghost') : '<span class="muted">none</span>'}</div>
      <div class="set">Look for windows again${btn('Look', act('look'), 'sm ghost')}</div>`;
  }

  const legend = `<div class="leg"><svg viewBox="0 0 30 16"><circle cx="15" cy="8" r="6.5" fill="#fff" stroke="#1b4f94" stroke-width="2"/></svg><span><b>Dot</b> moves a corner</span><svg viewBox="0 0 30 16"><rect x="1.5" y="3.5" width="27" height="9" rx="4.5" fill="#fff" stroke="#1b4f94" stroke-width="2"/></svg><span><b>Bar</b> moves a whole side</span><svg viewBox="0 0 30 16"><path d="M1 14Q15 -2 29 14" fill="none" stroke="#4c9aff" stroke-width="2.5"/><circle cx="15" cy="6" r="5" fill="#ffd27a" stroke="#fff" stroke-width="1.5"/></svg><span><b>Yellow knob</b> bends the clicked side</span></div>`;
  function editPanel(p: EditPage): string {
    const list = listNow(), w = current(p, list);
    if (!w) return (queueMicrotask(() => page === p && go({ at: 'list' })), api.head('Windows', ''));
    const d = p.draft, o = d.outline, u = units();
    const made = W.makeChoices(w), hint = made.find((m) => m.make === (d.make === 'open' ? 'painted' : d.make))!.hint;
    const aside = d.sides !== 'centre';
    const sub = p.fresh ? { shape: 'New, from a ready shape', corners: 'New, from your corners', guess: 'A suggestion. Drag it to fit.' }[p.fresh.from] : d.sides === 'both' ? 'Both sides change together.' : aside ? `Only on the ${d.sides} side.` : '';
    let card = '';
    if (p.pick && 'side' in p.pick)
      card = `<div class="card pick"><h4>This side: ${W.sideName(o, p.pick.side)}</h4>${field('Bends out', api.num('wn-bend', shown(W.bendOf(o, p.pick.side)), u))}<div class="two">${btn('Straighten', act('straight'), 'sm')}${btn('+ Corner here', act('corner'), 'sm')}</div></div>`;
    else if (p.pick) {
      const i = p.pick.corner, most = Math.max(0.1, W.mostRound(o, i)), now = o.rounds[2 * i] ?? 0;
      card = `<div class="card pick"><h4>This corner</h4>${field('Rounded', api.num('wn-round', shown(now), u, 'any', 'min="0"'))}<div class="sl">sharp<input type="range" aria-label="Sharp to round" data-field="wn-slide" min="0" max="${r1(most, 2)}" step="0.05" value="${r1(now, 2)}">round</div><div class="two">${btn('Make all like this', act('alike'), 'sm')}${btn('Remove corner', act('uncorner'), 'sm')}</div></div>`;
    }
    const beside = besideCar(settled(p, w).outline), gap = beside ? null : W.thinnestTo(list, w, o, 1.5, api.size), changed = !!p.undo.length || W.editChanged(w, settled(p, w));
    const doubt = !beside && !w.saved?.outline && w.doubt.length;
    const bothSides = [{ on: d.sides === 'both', text: 'Both sides', a: act('sides', 'both') }, { on: d.sides !== 'both' && aside, text: 'This side', a: act('sides', p.side) }];
    const seat = d.seat.glass ?? list.choices.sits;
    const more = `${field('Name', `<span class="num wide"><input data-field="wn-name" type="text" maxlength="60" value="${esc(d.name)}"></span>`)}
      ${!p.fresh && aside ? `<div class="set">It is on${segs(bothSides)}</div>` : ''}
      <div class="set">This is a lamp<label class="sw"><input type="checkbox" aria-label="This is a lamp" ${act('lamp')} ${d.lamp ? 'checked' : ''}><i></i></label></div>
      ${d.make === 'open' ? `${field('Glass sits', glassSelect('wn-glass', d.seat.glass ?? '', 'Same as all'))}
      ${seat !== 'inside' ? `${field('Glass thickness', api.num('wn-thick', d.seat.thick ? shown(d.seat.thick, 2) : '', u, 'any', `min="0" placeholder="${shown({ ...api.sizes(), ...list.choices.sizes }.glassThick, 2)}"`))}${field('Set back', api.num('wn-depth', shown(d.seat.depth ?? 0, 2), u, 'any', 'min="0"'), 'How far its face sits back from the body. 0: flush')}` : ''}` : ''}
      ${p.fresh?.from === 'shape' ? `<div class="f">Another shape${shapeGrid('reshape')}</div>` : ''}`;
    return `${back}${api.head(esc(d.name), sub)}
      <div class="f">${segs(made.map((m) => ({ on: d.make === m.make, text: m.text, a: act('make', m.make), tip: m.hint })), true)}<span class="hint">${esc(hint)}</span></div>
      ${legend}${card}
      <div class="f"><div class="lab">Whole window</div><div class="two">${btn('Smaller', act('grow', -0.25), 'sm')}${btn('Bigger', act('grow', 0.25), 'sm')}</div>${w.found ? btn('Follow the edge in the model', act('follow'), 'sm', W.sameOutline(o, W.outlineOn(w.found, p.side)) ? 'disabled' : '') : ''}</div>
      ${p.fresh && aside ? `<div class="set">Put it on${segs(bothSides)}</div>` : ''}
      ${beside ? '<div class="note warn">Part of this window lies beside the car. Drag it onto the car, or it cannot be cut.</div>' : ''}
      ${doubt ? '<div class="note warn">Something lies over the edge at the yellow spots, like a wiper or a mirror. Check the outline there.</div>' : ''}
      ${gap ? (gap.amber ? `<div class="note warn">${esc(gap.text)}</div>` : `<div class="hint">${esc(gap.text)}</div>`) : ''}
      ${api.sec('own', 'More', p.fresh?.from === 'shape' ? 'name, other shape, glass' : aside ? 'name, one side, glass' : 'name, glass', more)}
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

  // Lamps, or the other shapes with an edge: tick what should be a window.
  // Several of one name get a number, so that a row and its place on the car can be matched.
  const shapeName = (l: readonly { name: string }[], i: number) => (l.filter((w) => w.name === l[i]!.name).length > 1 ? `${l[i]!.name} ${l.slice(0, i + 1).filter((w) => w.name === l[i]!.name).length}` : l[i]!.name);
  function shapesPanel(list: WindowList, which: 'lamps' | 'others'): string {
    const lamps = which === 'lamps', l = lamps ? list.lamps : list.others, own = lamps ? list.windows.filter((w) => w.lamp && W.isWindow(w)) : [];
    const rows = [
      ...own.map((w) => `<div class="wr"><input type="checkbox" aria-label="${esc(w.name)}" ${act(w.own ? 'unlamp' : 'tick', w.key)} ${w.state === 'ticked' ? 'checked' : ''}><button class="op" ${act('page', w.key)} title="Change it"><b>${esc(w.name)}</b><span class="r">${w.done && w.make === 'open' ? 'open' : ''}${w.sides === 'both' ? `${w.done ? ', ' : ''}both sides` : ''}</span><span class="go">›</span></button></div>`),
      ...l.map((w, i) => `<label class="wr"><input type="checkbox" ${act('shapeon', which, i)}><b>${esc(shapeName(l, i))}</b><span class="r">${w.mirror ? 'both sides' : ''}</span></label>`),
    ].join('');
    return `${back}${api.head(lamps ? 'Lamps' : 'Other shapes', lamps ? 'Tick a lamp to open it. Its glass is made under Glass, with Lamp glass.' : 'Grilles, plates and other shapes Anvil saw an edge round. Tick one to open it.')}
      ${rows ? `<div class="wl">${rows}</div>` : `<div class="hint">${lamps ? 'Anvil sees no lamps with an edge on this body. Add one yourself: click it on the car, or put a ready lamp on.' : 'There are none.'}</div>`}
      ${lamps ? `<div class="row">${btn('+ Add a lamp', act('add'), 'sm ghost')}</div>` : ''}
      ${foot('', btn('Done', act('back'), 'primary'))}`;
  }

  // ---------------------------------------------------------- what the buttons do

  /** A change to the draft, one step of "Undo". */
  function change(p: EditPage, how: () => Edit | void) {
    const was = structuredClone(p.draft), e = how();
    if (e) {
      p.refused = e.refused ?? '';
      if (!e.refused) p.draft.outline = e.outline;
    } else p.refused = '';
    if (JSON.stringify(was) !== JSON.stringify(p.draft)) p.undo.push(was), (p.redo = []);
    if (p.pick) p.pick = 'side' in p.pick ? (p.pick.side < W.cornerCount(p.draft.outline) ? p.pick : null) : p.pick.corner < W.cornerCount(p.draft.outline) ? p.pick : null;
    askGlass();
    api.renderPanel();
  }

  const lists: Record<string, (list: WindowList, w: ListWindow | undefined, v: string[]) => void> = {
    tick: (l, w) => w && keep(W.tickWindow(l.choices, w, w.state !== 'ticked')),
    unlamp: (l, w) => w && keep(W.removeWindow(l, w)),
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
    lamps: () => go({ at: 'shapes', which: 'lamps' }),
    others: () => go({ at: 'shapes', which: 'others' }),
    shapeon: (l, _w, [which, i]) => {
      const x = (which === 'lamps' ? l.lamps : l.others)[Number(i)];
      if (x) keep(W.useShape(l, x).choices);
    },
    strip: (l, _w, [how, i]) => {
      const s = (how === 'keep' ? l.strips : l.kept)[Number(i)];
      if (s) keep(W.keepStrip(l.choices, s.ids, how === 'keep'));
    },
    seat: (l, _w, [v]) => resize(l.choices, { openSeat: v === 'frame' ? 'frame' : 'lip' }),
    edge: (l) => resize(l.choices, { seat: { ...api.sizes(), ...l.choices.sizes }.seat ? null : usualEdge(api.result()!.stats.bounds.size[0]!) }),
    names: () => {
      names = !names;
      api.renderPanel();
    },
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
    if (!api.hasStep()) return keep(next);
    // (The project's own step: the one last built may be older, while a cut is being built.)
    api.commit(() => {
      store(next);
      api.resizeStep();
    }, true);
    api.render();
  }

  const edits: Record<string, (p: EditPage, v: string[]) => void> = {
    make: (p, [v]) => change(p, () => void (p.draft.make = v as W.WindowMake)),
    straight: (p) => p.pick && 'side' in p.pick && change(p, () => W.straightenSide(p.draft.outline, (p.pick as { side: number }).side)),
    corner: (p) => {
      if (!p.pick || !('side' in p.pick)) return;
      const k = p.pick.side;
      change(p, () => W.addCorner(p.draft.outline, k));
      if (!p.refused) p.pick = { corner: k + 1 };
      api.renderPanel();
    },
    uncorner: (p) => p.pick && 'corner' in p.pick && change(p, () => {
      const e = W.removeCorner(p.draft.outline, (p.pick as { corner: number }).corner);
      if (!e.refused) p.pick = null;
      return e;
    }),
    alike: (p) => p.pick && 'corner' in p.pick && change(p, () => W.roundAll(p.draft.outline, p.draft.outline.rounds[2 * (p.pick as { corner: number }).corner] ?? 0)),
    grow: (p, [v]) => change(p, () => W.growOutline(p.draft.outline, Number(v))),
    follow: (p) => {
      const f = current(p)?.found;
      if (f) change(p, () => ({ outline: W.outlineOn(f, p.side) }));
    },
    sides: (p, [v]) => change(p, () => void (p.draft.sides = v as Sides)),
    lamp: (p) => change(p, () => void (p.draft.lamp = !p.draft.lamp)),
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
    const w = current(p), wait = laying ?? (cut && w && !edges.has(`${bodyKey()}|${W.outlineKey(settled(p, w).outline)}`) && (pending || W.editChanged(w, settled(p, w))) ? measureEdge(settled(p, w).outline) : null);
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
      // (For a place that was asked, its own shape or any other: it fills that place. A lamp does not.)
      if (p.spot) void put(k as ReadyKind, p.spot.at, p.spot.normal, k === 'lamp' ? null : p.place);
    },
    corners: (p) => {
      const spot = p.spot;
      go({ at: 'corners', place: p.place, points: [], normals: [], both: true, mouse: null, refused: '', glass: null });
      if (spot) viewport.squareOn(spot.at, spot.normal, viewport.size * 0.14), api.viewTurned();
    },
  };
  const cornerActs: Record<string, (p: CornersPage, v: string[]) => void> = {
    uncorner: (p) => {
      p.points = p.points.slice(0, -1);
      p.normals = p.normals.slice(0, -1);
      p.refused = '';
      askGlass();
      api.renderPanel();
    },
    both: (p, [v]) => {
      p.both = v === '1';
      api.renderPanel();
    },
    finish: (p) => void finish(p),
  };
  async function finish(p: CornersPage) {
    const { outline, refused } = W.finishCorners(p.points, facing(p));
    if (!outline) {
      p.refused = refused ?? '';
      return api.renderPanel();
    }
    try {
      const o = await lay(outline, null);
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
      const p = page, k = p.pick;
      if (name === 'wn-bend' && k && 'side' in k && Number.isFinite(mm)) return change(p, () => W.bendSide(p.draft.outline, k.side, mm));
      if ((name === 'wn-round' || name === 'wn-slide') && k && 'corner' in k) {
        if (name === 'wn-slide') (p.draft.outline = sliding ?? p.draft.outline), (sliding = null);
        const to = name === 'wn-slide' ? v : mm;
        return Number.isFinite(to) ? change(p, () => W.roundCorner(p.draft.outline, k.corner, to)) : api.renderPanel();
      }
      if (name === 'wn-name') return change(p, () => void (value.trim() && (p.draft.name = value.trim())));
      if (name === 'wn-glass') return change(p, () => void (p.draft.seat = { ...p.draft.seat, glass: (value || undefined) as GlassKind | undefined }));
      if (name === 'wn-thick') return change(p, () => void (p.draft.seat = { ...p.draft.seat, thick: mm > 0 ? mm : undefined }));
      if (name === 'wn-depth') return change(p, () => void (p.draft.seat = { ...p.draft.seat, depth: mm > 0 ? mm : undefined }));
      return api.renderPanel();
    }
    const c = choices();
    if (name === 'wn-strip') return keep(W.setStrip(c, Number.isFinite(mm) ? mm : null));
    if (name === 'wn-pillar') return keep(W.setGuessing(c, { pillar: Number.isFinite(mm) ? mm : null }));
    if (name === 'wn-sides') return keep(W.setGuessing(c, { sides: Number.isFinite(v) ? v : null }));
    if (name === 'wn-sits') return keep(W.setSits(c, value as GlassKind));
    if (name.startsWith('wn-edge-')) {
      const seat = readEdge({ ...api.sizes().seat, ...c.sizes?.seat, [name.slice(8)]: mm > 0 ? mm : undefined });
      return seat ? resize(c, { seat }) : (api.toast('That size does not work for a level edge.', 'bad'), api.renderPanel());
    }
    const size = /^wn-size-(\w+)$/.exec(name)?.[1] as Exclude<keyof WindowSizes, 'openSeat' | 'seat'> | undefined;
    if (size) return Number.isFinite(mm) && (mm > 0 || (size === 'relief' && mm === 0)) ? resize(c, { [size]: mm }) : (api.toast('Enter a size above 0.', 'bad'), api.renderPanel());
  }
  // The corner slider while it is dragged: shown at once, saved when it is let go.
  let sliding: Outline | null = null;
  document.querySelector('#panel')!.addEventListener('input', (e) => {
    const el = e.target as HTMLInputElement;
    if (el.dataset?.field !== 'wn-slide' || page.at !== 'edit' || !page.pick || !('corner' in page.pick)) return;
    sliding ??= page.draft.outline;
    const r = W.roundCorner(sliding, page.pick.corner, Number(el.value));
    if (!r.refused) page.draft.outline = r.outline;
    const n = document.querySelector<HTMLInputElement>('[data-field="wn-round"]');
    if (n) n.value = String(shown(Number(el.value)));
    askGlass();
    viewport.render();
  });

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

  // The spot of a glass mesh nearest its middle, and its border.
  const spots = new WeakMap<GlassMesh, Vec3>(), rims = new WeakMap<GlassMesh, Vec3[][]>();
  // (With a strip in it: in the larger pane beside it, so the name does not hide the strip.)
  function spotOf(m: GlassMesh, strip: number | null = null): Vec3 {
    const known = spots.get(m);
    if (known) return known;
    const n = m.v.length / 3, all = Array.from({ length: n }, (_, i) => i);
    const behind = strip == null ? 0 : all.filter((i) => m.v[i * 3]! > strip).length, use = strip == null ? all : all.filter((i) => m.v[i * 3]! > strip === behind > n / 2);
    const c = [0, 1, 2].map((k) => use.reduce((s, i) => s + m.v[i * 3 + k]!, 0) / use.length);
    let best = 0, bd = Infinity;
    for (let i = 0; i < n; i++) {
      const d = (m.v[i * 3]! - c[0]!) ** 2 + (m.v[i * 3 + 1]! - c[1]!) ** 2 + (m.v[i * 3 + 2]! - c[2]!) ** 2;
      if (d < bd) (bd = d), (best = i);
    }
    const at = m.v.slice(best * 3, best * 3 + 3) as Vec3;
    spots.set(m, at);
    return at;
  }
  function rimOf(m: GlassMesh): Vec3[][] {
    const known = rims.get(m);
    if (known) return known;
    const next = new Map<number, number>(), twice = new Set<string>();
    for (let i = 0; i < m.t.length; i += 3) for (let k = 0; k < 3; k++) twice.add(`${m.t[i + k]}>${m.t[i + ((k + 1) % 3)]}`);
    for (const e of twice) {
      const [a, b] = e.split('>').map(Number) as [number, number];
      if (!twice.has(`${b}>${a}`)) next.set(a, b);
    }
    const out: Vec3[][] = [];
    while (next.size) {
      const loop: Vec3[] = [];
      for (let at: number | undefined = next.keys().next().value; at !== undefined && next.has(at); ) {
        loop.push(m.v.slice(at * 3, at * 3 + 3) as Vec3);
        const to: number = next.get(at)!;
        next.delete(at);
        at = to;
      }
      if (loop.length > 5) out.push(loop);
    }
    rims.set(m, out);
    return out;
  }
  const pane = (key: string, side: string, mesh: GlassMesh, color: number, opacity: number, more: Partial<PaneItem> = {}): PaneItem => ({ key, side, mesh, lines: rimOf(mesh), color, opacity, ...more });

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
        continue;
      }
      const amber = W.isAsk(w), on = w.state === 'ticked';
      for (const g of w.glass) {
        if (!g.mesh.t.length) continue;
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
      for (const [i, w] of (p.which === 'lamps' ? list.lamps : list.others).entries()) {
        const mesh = set?.others.find((o) => o.centre === w.centre)?.glass, n = w.normal, l = Math.hypot(...n) || 1;
        const curve = roundedClosedCurve(w.points, w.corners, w.rounds, 0.4).map((q) => q.map((x, k) => x + (0.15 * n[k]!) / l) as Vec3);
        const both: [GlassMesh | undefined, Vec3[], Vec3][] = [[mesh, curve, n], ...(w.mirror ? ([[mesh && W.mirrorGlass(mesh), curve.map(mirrorPoint), mirrorPoint(n)]] as [GlassMesh | undefined, Vec3[], Vec3][]) : [])];
        for (const [m, c, normal] of both) {
          out.push({ key: `shape:${i}`, side: '', mesh: m, lines: m ? rimOf(m) : [c], color: BLUE, opacity: 0.12, line: 0x9aa4b0 });
          if (names) tagList.push({ at: m ? spotOf(m) : c[0]!, normal, text: shapeName(p.which === 'lamps' ? list.lamps : list.others, i), cls: 'small' });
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
          if (bodyKey() === key) want.forEach((q) => rough.delete(q.id)), r.glass.forEach((g) => glass.set(g.id, g));
          asking = false;
          draw();
        })
        .catch(() => (want.forEach((q) => rough.delete(q.id)), (asking = false)));
    }
    viewport.showPanes(panes());
    const s = failed?.key === searchKey() ? null : sayNow();
    say = s;
    sayBox.hidden = !say;
    if (say) {
      sayBox.classList.toggle('amber', !!say.amber);
      sayBox.innerHTML = `${api.icon(say.icon)}<span><b>${esc(say.bold)}</b> ${esc(say.text)}</span>`;
    }
    viewport.render();
  }
  let asking = false;

  // Where things are on the view now; done again each time the view is drawn.
  type Hot = { x: number; y: number; r?: number; angle?: number; half?: number; what: 'corner' | 'side' | 'knob' | 'finish'; i: number };
  let hot: Hot[] = [],
    shape: Vec2[] = [];
  const at2 = (p: Vec3): Vec2 => {
    const s = viewport.screenOf(p), r = viewport.canvas.getBoundingClientRect();
    return [s.x - r.left, s.y - r.top];
  };
  function frame() {
    if (!active) return;
    hot = [];
    const p = page;
    svg.innerHTML = p.at === 'edit' ? editMarks(p) : p.at === 'corners' ? cornerMarks(p) : p.at === 'add' && p.none && p.spot ? ring(at2(p.spot.at)) : '';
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
  const ring = ([x, y]: Vec2) => `<circle cx="${x}" cy="${y}" r="13" fill="none" stroke="#e6b84f" stroke-width="2" stroke-dasharray="4 3"/><circle cx="${x}" cy="${y}" r="4" fill="#e6b84f"/>`;
  const dot = ([x, y]: Vec2, on: boolean, fill = '#fff') => `<circle cx="${x}" cy="${y}" r="${on ? 11 : 8.5}" fill="${on ? '#4c9aff' : fill}" stroke="${on || fill !== '#fff' ? '#fff' : '#1b4f94'}" stroke-width="${on ? 3 : 2.2}"/>`;
  const path = (l: Vec2[]) => l.map((q) => `${q[0].toFixed(1)},${q[1].toFixed(1)}`).join(' ');

  function editMarks(p: EditPage): string {
    const o = p.draft.outline, d = dimsOf(o), curve3 = W.outlineCurve(o, Math.max(0.05, (d.w + d.h) / 160)), c = curve3.map(at2), m = c.length, n = o.points.length;
    shape = c;
    const near = (q: Vec3) => { let b = Infinity, k = 0; curve3.forEach((x, j) => { const e = Math.hypot(x[0] - q[0], x[1] - q[1], x[2] - q[2]); if (e < b) (b = e), (k = j); }); return k; };
    const at = o.points.map(near), side = p.pick && 'side' in p.pick ? p.pick.side : -1, corner = p.pick && 'corner' in p.pick ? p.pick.corner : -1;
    let g = `<polygon points="${path(c)}" fill="none" stroke="#10151c" stroke-opacity=".5" stroke-width="4.5" stroke-linejoin="round"/><polygon points="${path(c)}" fill="none" stroke="#8cc6ff" stroke-width="2.5" stroke-linejoin="round"/>`, top = '';
    for (const q of current(p)?.doubt ?? []) if (!current(p)!.saved?.outline) { const [x, y] = at2(p.side === 'right' && q[1] < 0 ? mirrorPoint(q) : q); g += `<circle cx="${x}" cy="${y}" r="5" fill="#ffd27a" stroke="#10151c" stroke-opacity=".6" stroke-width="1.5"/>`; }
    if (side >= 0) {
      const i0 = at[2 * side]!, i1 = at[(2 * side + 2) % n]!, mid = at[2 * side + 1]!, step = (mid - i0 + m) % m <= (i1 - i0 + m) % m ? 1 : m - 1, run: Vec2[] = [];
      for (let i = i0, k = 0; k <= m; i = (i + step) % m, k++) { run.push(c[i]!); if (i === i1) break; }
      g += `<path d="M${c[i0]}L${c[i1]}" stroke="#ffd27a" stroke-width="1.6" stroke-dasharray="6 5" fill="none"/><polyline points="${path(run)}" fill="none" stroke="#4c9aff" stroke-width="5" stroke-linejoin="round"/>`;
    }
    for (let k = 0; k < n / 2; k++) {
      const j = at[2 * k + 1]!, q = c[j]!, a = c[(j + m - 3) % m]!, b = c[(j + 3) % m]!, angle = Math.atan2(b[1] - a[1], b[0] - a[0]), on = k === side;
      const room = Math.hypot(c[at[2 * k]!]![0] - c[at[(2 * k + 2) % n]!]![0], c[at[2 * k]!]![1] - c[at[(2 * k + 2) % n]!]![1]), long = Math.max(16, Math.min(on ? 92 : 42, room - 30)), t = on ? 12 : 10;
      const arrows = 'M0 -17v-17m-5.5 5.5l5.5 -6l5.5 6M0 17v17m-5.5 -5.5l5.5 6l5.5 -6';
      const s = `<g transform="translate(${q}) rotate(${(angle * 180) / Math.PI})"><rect x="${-long / 2}" y="${-t / 2}" width="${long}" height="${t}" rx="${t / 2}" fill="${on ? '#4c9aff' : '#fff'}" stroke="${on ? '#fff' : '#1b4f94'}" stroke-width="2"/>${on ? `<circle r="11" fill="#ffd27a" stroke="#fff" stroke-width="2.5"/><path d="${arrows}" stroke="#10151c" stroke-opacity=".55" stroke-width="5" fill="none" stroke-linecap="round" stroke-linejoin="round"/><path d="${arrows}" stroke="#ffd27a" stroke-width="2.6" fill="none" stroke-linecap="round" stroke-linejoin="round"/>` : ''}</g>`;
      if (on) (top = s), hot.unshift({ what: 'knob', i: k, x: q[0], y: q[1], r: 16 });
      else g += s;
      hot.push({ what: 'side', i: k, x: q[0], y: q[1], angle, half: long / 2 + 6 });
    }
    for (let k = 0; k < n / 2; k++) {
      const q = c[at[2 * k]!]!;
      g += dot(q, k === corner);
      hot.splice(side >= 0 ? 1 : 0, 0, { what: 'corner', i: k, x: q[0], y: q[1], r: 15 });
    }
    return g + top;
  }
  function cornerMarks(p: CornersPage): string {
    const s = p.points.map(at2);
    if (!s.length) return '';
    const dash = `fill="none" stroke="#fff" stroke-width="2" stroke-dasharray="7 6"`;
    if (s.length >= 3) hot.push({ what: 'finish', i: 0, x: s[0]![0], y: s[0]![1], r: 18 });
    return `<polyline points="${path(s)}" fill="none" stroke="#10151c" stroke-opacity=".5" stroke-width="4.5"/><polyline points="${path(s)}" fill="none" stroke="#8cc6ff" stroke-width="2.5"/>${p.mouse ? `<path d="M${s.at(-1)}L${p.mouse}${s.length > 1 ? `L${s[0]}` : ''}" ${dash}/>` : ''}${s.map((q, i) => (i || s.length < 3 ? dot(q, false) : `<circle cx="${q[0]}" cy="${q[1]}" r="12" fill="#3ecf8e" stroke="#fff" stroke-width="2.4"/>`)).join('')}`;
  }

  // ---------------------------------------------------------- the mouse

  const canvas = viewport.canvas;
  const here = (e: MouseEvent): Vec2 => {
    const r = canvas.getBoundingClientRect();
    return [e.clientX - r.left, e.clientY - r.top];
  };
  // On the glass of the window being fitted.
  const within = ([x, y]: Vec2) => shape.reduce((inside, a, i) => {
    const b = shape[(i + 1) % shape.length]!;
    return a[1] > y !== b[1] > y && x < ((b[0] - a[0]) * (y - a[1])) / (b[1] - a[1]) + a[0] ? !inside : inside;
  }, false);
  function hotAt(e: MouseEvent): Hot | undefined {
    const [x, y] = here(e);
    return hot.find((h) => {
      const dx = x - h.x, dy = y - h.y;
      if (h.r) return Math.hypot(dx, dy) <= h.r;
      const c = Math.cos(h.angle!), s = Math.sin(h.angle!);
      return Math.abs(dx * c + dy * s) <= h.half! && Math.abs(dy * c - dx * s) <= 12;
    });
  }
  let drag: { what: Hot['what'] | 'glass'; i: number; start: WindowDraft; from: Vec2; own: Vec2; moved: boolean; x: number; y: number } | null = null,
    press: { x: number; y: number } | null = null,
    laying: Promise<void> | null = null;
  const ready = () => active && !!api.result() && !api.busy() && api.looking();

  canvas.addEventListener(
    'pointerdown',
    (e) => {
      press = null;
      if (e.button !== 0 || !ready()) return;
      press = { x: e.clientX, y: e.clientY };
      if (page.at !== 'edit') return;
      const p = page, h = hotAt(e), onGlass = !h && !!p.fresh && within(here(e));
      if (!h && !onGlass) return;
      const o = p.draft.outline, idx = !h ? undefined : h.what === 'corner' ? 2 * h.i : 2 * h.i + 1, ray = viewport.rayOf(e), from = W.rayInPlane(o, ray.from, ray.dir, idx);
      if (!from) return;
      e.stopImmediatePropagation();
      canvas.setPointerCapture(e.pointerId);
      drag = { what: h?.what ?? 'glass', i: h?.i ?? 0, start: structuredClone(p.draft), from, own: idx == null ? from : W.planeOf(o.normal).flat(o.points[idx]!), moved: false, x: e.clientX, y: e.clientY };
    },
    true,
  );
  canvas.addEventListener(
    'pointermove',
    (e) => {
      if (!active) return;
      if (drag && page.at === 'edit') {
        e.stopImmediatePropagation();
        if (!drag.moved && Math.hypot(e.clientX - drag.x, e.clientY - drag.y) < 4) return;
        const p = page, o = drag.start.outline, ray = viewport.rayOf(e), to = W.rayInPlane(o, ray.from, ray.dir, drag.what === 'glass' ? undefined : drag.what === 'corner' ? 2 * drag.i : 2 * drag.i + 1);
        if (!to) return;
        if (!drag.moved) {
          drag.moved = true;
          // (What is dragged is what the card is about.)
          p.pick = drag.what === 'corner' ? { corner: drag.i } : drag.what === 'glass' ? null : { side: drag.i };
          api.renderPanel();
        }
        const by: Vec2 = [to[0] - drag.from[0], to[1] - drag.from[1]], aim: Vec2 = [drag.own[0] + by[0], drag.own[1] + by[1]];
        const r = drag.what === 'corner' ? W.moveCorner(o, drag.i, aim) : drag.what === 'knob' ? W.bendTo(o, drag.i, aim) : drag.what === 'side' ? W.moveSide(o, drag.i, by) : W.moveOutline(o, by);
        const was = p.refused;
        p.refused = r.refused ?? '';
        if (!r.refused) p.draft.outline = r.outline;
        if (was !== p.refused) draw();
        askGlass();
        viewport.render();
        return;
      }
      if (e.buttons || !ready()) return;
      if (page.at === 'corners') {
        page.mouse = here(e);
        if (page.points.length) viewport.render();
      }
      canvas.style.cursor = hotAt(e) ? 'grab' : page.at === 'add' || page.at === 'corners' ? 'crosshair' : page.at === 'edit' ? (page.fresh && within(here(e)) ? 'move' : '') : viewport.pickPane(e)?.key ? 'pointer' : '';
    },
    true,
  );
  canvas.addEventListener(
    'pointerup',
    (e) => {
      const d = drag;
      drag = null;
      if (d && page.at === 'edit') {
        e.stopImmediatePropagation();
        const p = page;
        if (!d.moved) {
          p.pick = d.what === 'corner' ? { corner: d.i } : d.what === 'glass' ? null : { side: d.i };
          return api.renderPanel();
        }
        p.refused = '';
        p.undo.push(d.start);
        p.redo = [];
        // Back on the body where it was let go.
        const o = p.draft.outline;
        const job: Promise<void> = lay(o, d.what === 'glass' ? null : d.start.outline)
          .then((l) => {
            if (page === p && p.draft.outline === o) (p.draft.outline = l), askGlass(), api.renderPanel();
          })
          .catch((err: Error) => api.toast(err.message, 'bad'))
          .finally(() => laying === job && (laying = null));
        laying = job;
        return api.renderPanel();
      }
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
      if (hotAt(e)?.what === 'finish') return void finish(p);
      const hit = viewport.pick(e);
      if (!hit) return api.toast('Click on the car itself.');
      const normal = hit.normal.toArray() as Vec3, r = W.clickCorner(p.points, hit.point.toArray() as Vec3, p.points.length ? facing(p) : normal);
      p.refused = r.refused ?? '';
      if (!r.refused) (p.points = r.points), p.normals.push(normal);
      askGlass();
      return api.renderPanel();
    }
    const at = viewport.pickPane(e);
    if (p.at === 'shapes') {
      if (at?.key.startsWith('shape:')) run1(`shapeon|${p.which}|${at.key.slice(6)}`);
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
    return back2(page, page.undo, page.redo) || (page.fresh ? (go({ at: 'list' }), true) : leftFor());
  }
  function redo(): boolean {
    if (!active) return false;
    return (page.at === 'edit' && back2(page, page.redo, page.undo)) || leftFor();
  }
  // The project changes under the page: back to the list, for what the page holds is of before.
  function leftFor() {
    if (page.at !== 'list') go({ at: 'list' });
    return false;
  }
  function back2(p: EditPage, from: WindowDraft[], to: WindowDraft[]): boolean {
    const d = from.pop();
    if (!d) return false;
    to.push(p.draft);
    Object.assign(p, { draft: d, refused: '', pick: null });
    askGlass();
    api.renderPanel();
    return true;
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
      pending = drag = press = standing = null;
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
      pending = lastSet = failed = whole = null;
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
     * from and to: the steps of the old and the new body that moved things by a known rule. Null when Anvil cannot look.
     */
    async carry(was: readonly W.StepWindow[], from: ReturnType<typeof C.movingSteps> | null, to: ReturnType<typeof C.movingSteps>): Promise<{ list: WindowList; choices: WindowChoices; ask: string[] } | null> {
      const list = await this.settled(), project = api.project(), key = bodyKey();
      if (!list) return null;
      const b = bounds(), all = C.toCarry(was), old = all.map(C.stepOutline);
      let best: { moved: Outline[]; off: number[]; sum: number } | null = null;
      try {
        for (const move of all.length ? C.bodyMoves(from, to, b.min[0], b.min[0] + b.size[0]) : []) {
          const moved = old.map((o) => C.moveOutlineBy(o, move)), off = await api.outlinesOff(moved.map((o) => o.points)), sum = off.reduce((s, d) => s + Math.min(d, 5), 0);
          if (!best || sum < best.sum - 0.05) best = { moved, off, sum };
          if (best.off.every((d) => d < 0.1)) break;
        }
        const carried: C.Carried[] = [];
        for (const [i, window] of all.entries()) {
          const o = best!.moved[i]!, d = best!.off[i]!, outline = d < 0.1 ? o : W.fineOutline(await lay(o, null));
          const edge = await api.outlinesOff([W.outlineCurve(outline, 1)]);
          carried.push({ window, old: old[i]!, outline, fits: C.knownChange(from, to) && d <= 0.3 && !lies(edge[0] ?? 0) });
        }
        if (api.project() !== project || api.busy() || bodyKey() !== key) return null;
        const { choices, ask } = C.carryWindows(list, was, carried, bodyMark());
        return { list: listWith(choices), choices, ask };
      } catch {
        return null;
      }
    },
    bodyKey,
    bodyMark,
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
