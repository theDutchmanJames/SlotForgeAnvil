// Changing an outline on the car by hand: dots, bars and a knob, ready shapes, and clicking
// the corners of a new one. The Windows and the Lamps panel both use it, each for its own
// drafts and pages; the outline sums are in geometry/windowlist.ts.
import { fromUnits, toUnits, type Units } from './project.ts';
import { escapeHTML as esc } from './build-sheet.ts';
import * as W from './geometry/windowlist.ts';
import type { Edit, Outline, Side } from './geometry/windowlist.ts';
import type { GlassMesh, GlassOutline, WindowGlass } from './geometry/trace.ts';
import type { Vec2, Vec3 } from './geometry/types.ts';
import type { Viewport } from './viewport.ts';

export type Pick = { corner: number } | { side: number } | null;
/** A page on which an outline is changed; D: what is kept of it for each step of Undo. */
export interface OutlinePage<D extends { outline: Outline }> {
  draft: D;
  /** The side of the car it is shown on; the draft's outline is on that side. */
  side: Side;
  pick: Pick;
  undo: D[];
  redo: D[];
  refused: string;
  glass: GlassMesh | null;
}
/** A page on which the corners of a new outline are clicked. */
export interface ClickedCorners {
  points: Vec3[];
  normals: Vec3[];
  mouse: Vec2 | null;
  refused: string;
  glass: GlassMesh | null;
  /** With the car shown twice: the half they are clicked in. */
  half?: number;
}
export interface OutlineEditorApi<P extends OutlinePage<{ outline: Outline }>> {
  viewport: Viewport;
  /** The page that is open, when it is one of these two. */
  edit(): P | null;
  corners(): ClickedCorners | null;
  /** The whole outline can be dragged too: it is a new one. */
  movable(p: P): boolean;
  /** What is done to one half of it is done to the other as well (left out: never). */
  halves?(p: P): boolean;
  /** Where the edge that was found is not clear. */
  doubt(p: P): Vec3[];
  /** The pointer is free, and the car is built. */
  ready(): boolean;
  drape(points: Vec3[], normal: Vec3): Promise<Vec3[]>;
  pointsUnder(points: Vec3[], normal: Vec3): Promise<Vec3[]>;
  glass(outlines: GlassOutline[]): Promise<WindowGlass>;
  units(): Units;
  num(field: string, value: unknown, units: string, step?: string, attrs?: string): string;
  toast(text: string, kind?: string): void;
  renderPanel(): void;
  /** What lies over the view, drawn again. */
  draw(): void;
  viewTurned(): void;
  /** The start of its fields' names and its buttons: "wn". */
  name: string;
}
type Hot = { x: number; y: number; r?: number; angle?: number; half?: number; what: 'corner' | 'side' | 'knob' | 'finish'; i: number };

const r1 = (v: number, d = 1) => Math.round(v * 10 ** d) / 10 ** d;
export const svgPath = (l: readonly Vec2[]) => l.map((q) => `${q[0].toFixed(1)},${q[1].toFixed(1)}`).join(' ');
export const spotRing = ([x, y]: Vec2) => `<circle cx="${x}" cy="${y}" r="13" fill="none" stroke="#e6b84f" stroke-width="2" stroke-dasharray="4 3"/><circle cx="${x}" cy="${y}" r="4" fill="#e6b84f"/>`;
const dot = ([x, y]: Vec2, on: boolean, fill = '#fff') => `<circle cx="${x}" cy="${y}" r="${on ? 11 : 8.5}" fill="${on ? '#4c9aff' : fill}" stroke="${on || fill !== '#fff' ? '#fff' : '#1b4f94'}" stroke-width="${on ? 3 : 2.2}"/>`;

// The spot of a glass mesh nearest its middle, and its border.
const spots = new WeakMap<GlassMesh, Vec3>(),
  rims = new WeakMap<GlassMesh, Vec3[][]>();
/** strip: where a strip runs through it (x): the spot is in the larger pane beside it, so that a name there does not hide the strip. */
export function glassSpot(m: GlassMesh, strip: number | null = null): Vec3 {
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
export function glassRim(m: GlassMesh): Vec3[][] {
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

export function createOutlineEditor<P extends OutlinePage<{ outline: Outline }>>(api: OutlineEditorApi<P>) {
  type D = P['draft'];
  const { viewport } = api, canvas = viewport.canvas;
  const dims = (o: Outline) => {
    const f = W.planeOf(o.normal), p = W.outlineCurve(o, 0.5).map(f.flat), xs = p.map((q) => q[0]), ys = p.map((q) => q[1]);
    const lo: Vec2 = [Math.min(...xs), Math.min(...ys)], hi: Vec2 = [Math.max(...xs), Math.max(...ys)];
    // (Its middle, on its own plane.)
    const n = f.n, h = o.points.reduce((s, q) => s + q[0] * n[0] + q[1] * n[1] + q[2] * n[2], 0) / o.points.length, m: Vec2 = [(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2];
    return { w: hi[0] - lo[0], h: hi[1] - lo[1], middle: [0, 1, 2].map((k) => m[0] * f.u[k]! + m[1] * f.v[k]! + h * n[k]!) as Vec3 };
  };
  /** The view square on to an outline. room: how much more than it shows. */
  function square(o: Outline, room: number) {
    const d = dims(o), across = canvas.clientHeight / Math.max(1, canvas.clientWidth);
    viewport.squareOn(d.middle, o.normal, Math.max(d.h / 2, (d.w / 2) * across, 2) * room);
    api.viewTurned();
  }
  async function lay(o: Outline, was: Outline | null): Promise<Outline> {
    const there = (p: Vec3) => !!was?.points.some((q) => q.every((v, k) => Math.abs(v - p[k]!) < 1e-3));
    const laid = await api.drape(o.points, o.normal);
    return {
      ...o,
      points: o.points.map((p, i): Vec3 => {
        // (What did not move stays; a side's middle can lie over a hole or a step beside the frame.)
        if (there(p)) return p;
        const q = laid[i]!;
        return !was || Math.hypot(q[0] - p[0], q[1] - p[1], q[2] - p[2]) < 3 ? q : p;
      }),
    };
  }
  /** A ready shape on the body: it lies as the body does under all of it, for a click on the back of a slat says nothing about its own lie. */
  async function putReady(shape: (facing: Vec3) => Outline, facing: Vec3): Promise<Outline> {
    let flat = shape(facing);
    for (let i = 0; i < 4; i++) {
      const middle = dims(flat).middle, spread = [middle, ...flat.points.flatMap((p) => [0.35, 0.7, 1].map((s) => p.map((v, k) => middle[k]! + (v - middle[k]!) * s) as Vec3))];
      const next = shape(W.facingThrough(await api.pointsUnder(spread, flat.normal), flat.normal)), turned = next.normal.reduce((s, v, k) => s + v * flat.normal[k]!, 0);
      if (turned < 0.2) break;
      flat = next;
      if (turned > 0.9998) break;
    }
    return lay(flat, null);
  }
  const facingOf = (p: ClickedCorners): Vec3 => [0, 1, 2].map((k) => p.normals.reduce((s, n) => s + n[k]!, 0)) as Vec3;
  /** The outline through the clicked corners, laid on the body. Null: they are refused, and the page says why. */
  async function finish(p: ClickedCorners): Promise<Outline | null> {
    const { outline, refused } = W.finishCorners(p.points, facingOf(p));
    if (outline) return lay(outline, null);
    p.refused = refused ?? '';
    api.renderPanel();
    return null;
  }

  // ---------------------------------------------------------- glass for the outline at hand

  let glassFor = '',
    glassBusy = false;
  function askGlass() {
    const e = api.edit(), c = e ? null : api.corners(), p = e ?? c;
    if (!p) return;
    const o = e ? e.draft.outline : c!.points.length >= 3 ? W.finishCorners(c!.points, facingOf(c!)).outline : null;
    if (!o) return void (p.glass = null);
    const key = W.outlineKey(o), still = () => (e ? api.edit() === e : api.corners() === c);
    if (glassBusy || key === glassFor) return;
    glassBusy = true;
    void api
      .glass([W.glassQuery(o)])
      .then(
        (r) => {
          if (!still()) return;
          p.glass = r.glass[0] ? W.soundGlass(r.glass[0]) : null;
          glassFor = key;
          api.draw();
        },
        () => void (glassFor = key),
      )
      .finally(() => {
        glassBusy = false;
        if (still()) askGlass(); // (it moved on meanwhile)
      });
  }

  // ---------------------------------------------------------- the panel's part

  const act = (what: string, ...v: (string | number)[]) => `data-act="${api.name}" data-v="${esc([what, ...v].join('|'))}"`;
  const btn = (text: string, a: string) => `<button class="btn sm" ${a}>${text}</button>`;
  const shown = (mm: number, d = 1) => r1(toUnits(mm, api.units()), api.units() === 'in' ? d + 2 : d);
  const legend = `<div class="leg"><svg viewBox="0 0 30 16"><circle cx="15" cy="8" r="6.5" fill="#fff" stroke="#1b4f94" stroke-width="2"/></svg><span><b>Dot</b> moves a corner</span><svg viewBox="0 0 30 16"><rect x="1.5" y="3.5" width="27" height="9" rx="4.5" fill="#fff" stroke="#1b4f94" stroke-width="2"/></svg><span><b>Bar</b> moves a whole side</span><svg viewBox="0 0 30 16"><path d="M1 14Q15 -2 29 14" fill="none" stroke="#4c9aff" stroke-width="2.5"/><circle cx="15" cy="6" r="5" fill="#ffd27a" stroke="#fff" stroke-width="1.5"/></svg><span><b>Yellow knob</b> bends the clicked side</span></div>`;
  /** The card of the side or corner that was clicked. */
  function card(p: P): string {
    const o = p.draft.outline, u = api.units(), field = (label: string, control: string) => `<label class="set">${label}${control}</label>`;
    if (!p.pick) return '';
    if ('side' in p.pick)
      return `<div class="card pick"><h4>This side: ${W.sideName(o, p.pick.side)}</h4>${field('Bends out', api.num(`${api.name}-bend`, shown(W.bendOf(o, p.pick.side)), u))}<div class="two">${btn('Straighten', act('straight'))}${btn('+ Corner here', act('corner'))}</div></div>`;
    const i = p.pick.corner, most = Math.max(0.1, W.mostRound(o, i)), now = o.rounds[2 * i] ?? 0;
    return `<div class="card pick"><h4>This corner</h4>${field('Rounded', api.num(`${api.name}-round`, shown(now), u, 'any', 'min="0"'))}<div class="sl">sharp<input type="range" aria-label="Sharp to round" data-field="${api.name}-slide" min="0" max="${r1(most, 2)}" step="0.05" value="${r1(now, 2)}">round</div><div class="two">${btn('Make all like this', act('alike'))}${btn('Remove corner', act('uncorner'))}</div></div>`;
  }

  /** A change to the draft, one step of "Undo". */
  function change(p: P, how: () => Edit | void) {
    const was = structuredClone(p.draft) as D, e = how();
    if (e) {
      p.refused = e.refused ?? '';
      if (!e.refused) p.draft.outline = e.outline;
    } else p.refused = '';
    if (JSON.stringify(was) !== JSON.stringify(p.draft)) p.undo.push(was), (p.redo = []);
    if (p.pick) p.pick = 'side' in p.pick ? (p.pick.side < W.cornerCount(p.draft.outline) ? p.pick : null) : p.pick.corner < W.cornerCount(p.draft.outline) ? p.pick : null;
    askGlass();
    api.renderPanel();
  }
  type Picked = NonNullable<Pick>;
  const halvesOf = (p: P, o: Outline, k: Picked) => (api.halves?.(p) ? W.asHalves(o, 'side' in k ? 2 * k.side + 1 : 2 * k.corner) : null);
  /** A change to one side or corner, and to its partner on the other half. pick: that side or corner as it is numbered now. */
  function onBoth(p: P, o: Outline, k: Picked, how: (o: Outline, i: number) => Edit, moved = true): { e: Edit; pick: Picked } {
    const h = halvesOf(p, o, k), i = 'side' in k ? k.side : k.corner;
    if (!h) return { e: how(o, i), pick: k };
    const j = h.i >> 1, e = W.bothHalves(h, how(h.outline, j), moved);
    return { e: e.refused ? { outline: o, refused: e.refused } : e, pick: e.refused ? k : 'side' in k ? { side: j } : { corner: j } };
  }
  /** That as one step of "Undo", and back on the body where the other half was not the same. then: what is picked after it. */
  function changeBoth(p: P, k: Picked, how: (o: Outline, i: number) => Edit, moved = true, then: (k: Picked, was: Outline, now: Outline) => Pick = (x) => x) {
    const was = p.draft.outline, h = halvesOf(p, was, k), r = onBoth(p, was, k, how, moved);
    p.pick = r.e.refused ? k : then(r.pick, h?.outline ?? was, r.e.outline);
    change(p, () => r.e);
    if (!r.e.refused && h && !W.sameOutline(h.outline, was, 0.01)) settle(p, was);
  }
  const edits: Record<string, (p: P, v: string[]) => void> = {
    straight: (p) => p.pick && 'side' in p.pick && changeBoth(p, p.pick, W.straightenSide),
    corner: (p) => {
      if (!p.pick || !('side' in p.pick)) return;
      // (The new corner stands where the middle of the side was.)
      changeBoth(p, p.pick, (o, i) => W.addCorner(o, i), false, (k, was, now) => ({ corner: W.cornerAt(now, was.points[2 * (k as { side: number }).side + 1]!) }));
    },
    uncorner: (p) => p.pick && 'corner' in p.pick && changeBoth(p, p.pick, W.removeCorner, false, () => null),
    alike: (p) => p.pick && 'corner' in p.pick && change(p, () => W.roundAll(p.draft.outline, p.draft.outline.rounds[2 * (p.pick as { corner: number }).corner] ?? 0)),
    grow: (p, [v]) => change(p, () => W.growOutline(p.draft.outline, Number(v))),
  };
  /** The last corner taken back. */
  function uncorner(p: ClickedCorners) {
    p.points = p.points.slice(0, -1);
    p.normals = p.normals.slice(0, -1);
    p.refused = '';
    askGlass();
    api.renderPanel();
  }
  /** One of its fields was changed. False: it is not one of these. */
  function field(p: P, name: string, value: string): boolean {
    const k = p.pick, v = value.trim() === '' ? NaN : Number(value), mm = fromUnits(v, api.units()), what = name.slice(api.name.length + 1);
    if (what === 'bend' && k && 'side' in k && Number.isFinite(mm)) return changeBoth(p, k, (o, i) => W.bendSide(o, i, mm)), true;
    if ((what === 'round' || what === 'slide') && k && 'corner' in k) {
      if (what === 'slide') sliding && ((p.draft.outline = sliding.outline), (p.pick = sliding.pick)), (sliding = null);
      const to = what === 'slide' ? v : mm;
      if (Number.isFinite(to)) changeBoth(p, p.pick!, (o, i) => W.roundCorner(o, i, to));
      else api.renderPanel();
      return true;
    }
    return false;
  }
  // The corner slider while it is dragged: shown at once, saved when it is let go.
  let sliding: { outline: Outline; pick: Picked } | null = null;
  document.querySelector('#panel')!.addEventListener('input', (e) => {
    const el = e.target as HTMLInputElement, page = api.edit();
    if (el.dataset?.field !== `${api.name}-slide` || !page?.pick || !('corner' in page.pick)) return;
    sliding ??= { outline: page.draft.outline, pick: page.pick };
    const r = onBoth(page, sliding.outline, sliding.pick, (o, i) => W.roundCorner(o, i, Number(el.value)));
    if (!r.e.refused) (page.draft.outline = r.e.outline), (page.pick = r.pick);
    const n = document.querySelector<HTMLInputElement>(`[data-field="${api.name}-round"]`);
    if (n) n.value = String(shown(Number(el.value)));
    askGlass();
    viewport.render();
  });
  /** One step back (from: undo) or forward. False: there is none. */
  function step(p: P, back = true): boolean {
    const from = back ? p.undo : p.redo, to = back ? p.redo : p.undo, d = from.pop();
    if (!d) return false;
    to.push(p.draft);
    Object.assign(p, { draft: d, refused: '', pick: null });
    askGlass();
    api.renderPanel();
    return true;
  }

  // ---------------------------------------------------------- on the car

  let hot: Hot[] = [],
    shape: Vec2[] = [];
  const at2 = (p: Vec3, half = 0): Vec2 => {
    const s = viewport.screenOf(p, half), r = canvas.getBoundingClientRect();
    return [s.x - r.left, s.y - r.top];
  };
  /** The dots, bars and knob as they stand on the view now (svg). */
  function marks(): string {
    hot = [];
    const p = api.edit(), c = p ? null : api.corners();
    return p ? editMarks(p) : c ? cornerMarks(c) : '';
  }
  function editMarks(p: P): string {
    const o = p.draft.outline, d = dims(o), curve3 = W.outlineCurve(o, Math.max(0.05, (d.w + d.h) / 160)), c = curve3.map((q) => at2(q)), m = c.length, n = o.points.length;
    shape = c;
    const near = (q: Vec3) => { let b = Infinity, k = 0; curve3.forEach((x, j) => { const e = Math.hypot(x[0] - q[0], x[1] - q[1], x[2] - q[2]); if (e < b) (b = e), (k = j); }); return k; };
    const at = o.points.map(near), side = p.pick && 'side' in p.pick ? p.pick.side : -1, corner = p.pick && 'corner' in p.pick ? p.pick.corner : -1;
    let g = `<polygon points="${svgPath(c)}" fill="none" stroke="#10151c" stroke-opacity=".5" stroke-width="4.5" stroke-linejoin="round"/><polygon points="${svgPath(c)}" fill="none" stroke="#8cc6ff" stroke-width="2.5" stroke-linejoin="round"/>`, top = '';
    for (const q of api.doubt(p)) { const [x, y] = at2(q); g += `<circle cx="${x}" cy="${y}" r="5" fill="#ffd27a" stroke="#10151c" stroke-opacity=".6" stroke-width="1.5"/>`; }
    if (side >= 0) {
      const i0 = at[2 * side]!, i1 = at[(2 * side + 2) % n]!, mid = at[2 * side + 1]!, step = (mid - i0 + m) % m <= (i1 - i0 + m) % m ? 1 : m - 1, run: Vec2[] = [];
      for (let i = i0, k = 0; k <= m; i = (i + step) % m, k++) { run.push(c[i]!); if (i === i1) break; }
      g += `<path d="M${c[i0]}L${c[i1]}" stroke="#ffd27a" stroke-width="1.6" stroke-dasharray="6 5" fill="none"/><polyline points="${svgPath(run)}" fill="none" stroke="#4c9aff" stroke-width="5" stroke-linejoin="round"/>`;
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
  function cornerMarks(p: ClickedCorners): string {
    const s = p.points.map((q) => at2(q, p.half));
    if (!s.length) return '';
    const dash = `fill="none" stroke="#fff" stroke-width="2" stroke-dasharray="7 6"`;
    if (s.length >= 3) hot.push({ what: 'finish', i: 0, x: s[0]![0], y: s[0]![1], r: 18 });
    return `<polyline points="${svgPath(s)}" fill="none" stroke="#10151c" stroke-opacity=".5" stroke-width="4.5"/><polyline points="${svgPath(s)}" fill="none" stroke="#8cc6ff" stroke-width="2.5"/>${p.mouse ? `<path d="M${s.at(-1)}L${p.mouse}${s.length > 1 ? `L${s[0]}` : ''}" ${dash}/>` : ''}${s.map((q, i) => (i || s.length < 3 ? dot(q, false) : `<circle cx="${q[0]}" cy="${q[1]}" r="12" fill="#3ecf8e" stroke="#fff" stroke-width="2.4"/>`)).join('')}`;
  }

  // ---------------------------------------------------------- the mouse

  const here = (e: MouseEvent): Vec2 => {
    const r = canvas.getBoundingClientRect();
    return [e.clientX - r.left, e.clientY - r.top];
  };
  // On the glass of the outline that is being fitted.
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
  // (o: what is dragged on, start's outline or that with both halves alike; i: the corner or side there, hit: in start's)
  let drag: { page: P; what: Hot['what'] | 'glass'; i: number; hit: number; start: D; o: Outline; halves: W.Halves | null; from: Vec2; own: Vec2; moved: boolean; x: number; y: number } | null = null,
    laying: Promise<void> | null = null;
  /** The left button went down. True: it takes hold of something here. */
  function down(e: PointerEvent): boolean {
    const p = api.edit();
    if (!p) return false;
    const h = hotAt(e), onGlass = !h && api.movable(p) && within(here(e));
    if (!h && !onGlass) return false;
    const halves = h ? halvesOf(p, p.draft.outline, h.what === 'corner' ? { corner: h.i } : { side: h.i }) : null, i = halves ? halves.i >> 1 : (h?.i ?? 0);
    const o = halves?.outline ?? p.draft.outline, idx = !h ? undefined : h.what === 'corner' ? 2 * i : 2 * i + 1, ray = viewport.rayOf(e), from = W.rayInPlane(o, ray.from, ray.dir, idx);
    if (!from) return false;
    e.stopImmediatePropagation();
    canvas.setPointerCapture(e.pointerId);
    drag = { page: p, what: h?.what ?? 'glass', i, hit: h?.i ?? 0, start: structuredClone(p.draft) as D, o, halves, from, own: idx == null ? from : W.planeOf(o.normal).flat(o.points[idx]!), moved: false, x: e.clientX, y: e.clientY };
    return true;
  }
  /** The mouse moved. True: something is being dragged. */
  function move(e: PointerEvent): boolean {
    const p = api.edit();
    if (!drag || p !== drag.page) return false;
    e.stopImmediatePropagation();
    if (!drag.moved && Math.hypot(e.clientX - drag.x, e.clientY - drag.y) < 4) return true;
    const { o, halves } = drag, ray = viewport.rayOf(e), to = W.rayInPlane(o, ray.from, ray.dir, drag.what === 'glass' ? undefined : drag.what === 'corner' ? 2 * drag.i : 2 * drag.i + 1);
    if (!to) return true;
    if (!drag.moved) {
      drag.moved = true;
      p.draft.outline = o;
      // (What is dragged is what the card is about.)
      p.pick = drag.what === 'corner' ? { corner: drag.i } : drag.what === 'glass' ? null : { side: drag.i };
      api.renderPanel();
    }
    const by: Vec2 = [to[0] - drag.from[0], to[1] - drag.from[1]], aim: Vec2 = [drag.own[0] + by[0], drag.own[1] + by[1]];
    const one = drag.what === 'corner' ? W.moveCorner(o, drag.i, halves ? W.aimFor(halves, aim) : aim) : drag.what === 'knob' ? W.bendTo(o, drag.i, aim) : drag.what === 'side' ? W.moveSide(o, drag.i, by) : api.halves?.(p) ? W.moveInMiddle(o, by) : W.moveOutline(o, by);
    const r = halves ? W.bothHalves(halves, one) : one;
    const was = p.refused;
    p.refused = r.refused ?? '';
    if (!r.refused) p.draft.outline = r.outline;
    if (was !== p.refused) api.draw();
    askGlass();
    viewport.render();
    return true;
  }
  /** The button was let go. True: it had hold of something here. */
  function up(e: PointerEvent): boolean {
    const d = drag, p = api.edit();
    drag = null;
    if (!d || p !== d.page) return false;
    e.stopImmediatePropagation();
    if (!d.moved) {
      p.pick = d.what === 'corner' ? { corner: d.hit } : d.what === 'glass' ? null : { side: d.hit };
      api.renderPanel();
      return true;
    }
    p.refused = '';
    p.undo.push(d.start);
    p.redo = [];
    settle(p, d.what === 'glass' ? null : d.start.outline);
    api.renderPanel();
    return true;
  }
  /**
   * Back on the body where it was let go. was: what of it lies there already. By the time that is known the
   * outline may have been changed further, undone or redone: its spots are laid wherever they are kept now.
   */
  function settle(p: P, was: Outline | null) {
    const o = p.draft.outline;
    const job: Promise<void> = lay(o, was)
      .then((l) => {
        if (api.edit() !== p) return;
        const now = W.withLaid(p.draft.outline, o, l), changed = now !== p.draft.outline;
        for (const d of [p.draft, ...p.undo, ...p.redo, ...(drag?.page === p ? [drag.start] : []), ...(sliding ? [sliding] : [])]) d.outline = W.withLaid(d.outline, o, l);
        // (While something is dragged its glass follows that.)
        if (changed) askGlass(), drag?.moved ? viewport.render() : api.renderPanel();
      })
      .catch((err: Error) => api.toast(err.message, 'bad'))
      .finally(() => laying === job && (laying = null));
    laying = job;
  }
  /** A click on the car while corners are clicked. True: it was the first one again, to finish. */
  function clickCorner(p: ClickedCorners, e: MouseEvent): boolean {
    if (hotAt(e)?.what === 'finish') return true;
    const hit = viewport.pick(e);
    if (!hit) return api.toast('Click on the car itself.'), false;
    const normal = hit.normal.toArray() as Vec3, r = W.clickCorner(p.points, hit.point.toArray() as Vec3, p.points.length ? facingOf(p) : normal);
    p.refused = r.refused ?? '';
    if (!p.points.length) p.half = viewport.split && here(e)[0] > canvas.getBoundingClientRect().width / 2 ? 1 : 0;
    if (!r.refused) (p.points = r.points), p.normals.push(normal);
    askGlass();
    api.renderPanel();
    return false;
  }
  /** What the pointer looks like on these pages; '' where it is over nothing. */
  function cursor(e: MouseEvent): string {
    const p = api.edit();
    return hotAt(e) ? 'grab' : p && api.movable(p) && within(here(e)) ? 'move' : '';
  }

  return {
    dims, square, lay, putReady, facingOf, finish, askGlass, act, legend, card, change, edits, uncorner, field, step, at2, marks, hotAt, down, move, up, clickCorner, cursor, here,
    /** What was let go last is still being laid on the body. */
    get laying() {
      return laying;
    },
    get glassFor() {
      return glassFor;
    },
    /** Another page: its glass is asked anew, and nothing is held. */
    fresh() {
      glassFor = '';
      drag = null;
    },
  };
}
export type OutlineEditor = ReturnType<typeof createOutlineEditor>;
export const newCorners = (): ClickedCorners => ({ points: [], normals: [], mouse: null, refused: '', glass: null });
