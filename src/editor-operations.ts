// Pure operations for the editor tools: feature layout, body shaping steps and
// step names. They return new step lists, so a caller commits once and only
// after everything checked out: a failed layout changes nothing.
import { newId, STEP_NAMES } from './project.ts';
import { checkBodyShape } from './geometry/bodyshape.ts';
import type { BodyShapeParams } from './geometry/bodyshape.ts';
import type { Step, StepEditor } from './project.ts';

/**
 * One feature a placement step keeps: a post ({ x, y }), a light or text ({ at }),
 * a window ({ points }), or where an added part sits ({ x, y, z }).
 */
export interface FeatureItem {
  x?: number;
  y?: number;
  z?: number;
  at?: number[];
  points?: number[][];
  id?: string;
  name?: string;
  label?: string;
  [key: string]: unknown;
}
/** Feature layout: what to move or repeat, and by how much (see arrangeFeatures). */
export interface LayoutOptions {
  item?: 'all' | number | string;
  mode?: string;
  count?: number;
  delta?: number[];
  mirror?: boolean;
}

// ------------------------------------------------------------ step names

export const stepName = (s: Pick<Step, 'type' | 'editor'>) => String(s.editor?.name || STEP_NAMES[s.type] || s.type);
export const matchesStep = (s: Pick<Step, 'type' | 'editor'>, query: unknown) => {
  const q = String(query ?? '').toLowerCase().trim();
  return !q || [stepName(s), STEP_NAMES[s.type] ?? '', s.type, s.editor?.notes || ''].join(' ').toLowerCase().includes(q);
};
export function stepMetadata(name: unknown, notes: unknown): Required<StepEditor> {
  return { name: String(name ?? '').trim().slice(0, 80), notes: String(notes ?? '').trim().slice(0, 1200) };
}

// ------------------------------------------------------------ feature layout

// Where each placement step keeps its items (an added part is one item).
export const LAYOUT_KEYS: Record<string, string | null> = { posts: 'posts', lights: 'lights', windows: 'windows', text: 'texts', addpart: null };
export const supportsLayout = (s: Pick<Step, 'type'>) => Object.hasOwn(LAYOUT_KEYS, s.type);
export const layoutItems = (s: Pick<Step, 'type' | 'params'>): FeatureItem[] => (s.type === 'addpart' ? [(s.params.place ?? {}) as FeatureItem] : ((s.params[LAYOUT_KEYS[s.type]!] ?? []) as FeatureItem[]));

function translate(item: FeatureItem, type: string, delta: number[]): FeatureItem {
  const q = structuredClone(item);
  if (type === 'posts' || type === 'addpart') {
    (['x', 'y', 'z'] as const).forEach((k, i) => {
      if (type === 'posts' && k === 'z') return;
      q[k] = (q[k] ?? 0) + delta[i];
    });
  } else if (type === 'windows') q.points = q.points!.map((point) => point.map((v, i) => v + delta[i]));
  else q.at = q.at!.map((v, i) => v + delta[i]);
  const points = type === 'windows' ? q.points! : q.at ? [q.at] : [[q.x, q.y, q.z ?? 0]];
  if (!points.length || points.some((p) => p.length !== 3 || p.some((v) => !Number.isFinite(v) || Math.abs(v!) > 10000)))
    throw Error('Feature positions must stay within ±10000 mm.');
  return q;
}

// Lights and text keep their other side as an item of its own: the same
// place with Y turned round. Returns, per item, the index of its twin or -1.
function twinsOf(items: FeatureItem[], type: string): number[] {
  if (type !== 'lights' && type !== 'text') return items.map(() => -1);
  const near = (a: number[], b: number[]) => Math.abs(a[0] - b[0]) < 1e-3 && Math.abs(a[1] + b[1]) < 1e-3 && Math.abs(a[2] - b[2]) < 1e-3;
  return items.map((a, i) => (Math.abs(a.at?.[1] ?? 0) < 1e-3 ? -1 : items.findIndex((b, j) => j !== i && b.at && near(a.at!, b.at))));
}

// opts: item ('all' or an index), mode ('move' or 'copy'), count (copies),
// delta (mm, the spacing between copies), mirror (keep left and right mirrored:
// a light or text and its other side move as a pair, the other side the other
// way across).
// Feature layout, onto the surface (Anvil 2.0): lights and text of a step put
// back onto the body where they now are, facing it, and window outlines' points
// onto it along their facing (a row of louvres follows a curved bonnet).
// cast(origin, dir): the first hit on the body, its distance and facing.
// only: the items to seat (those just moved or copied); the rest stay exactly as they were
// (seated again, a raised letter would land on its own top, a light in its own bore).
export function seatOnSurface(steps: Step[], id: string, cast: (o: number[], d: number[]) => { t: number; n: number[] } | null, only?: ReadonlySet<number>): { steps: Step[]; seated: number } {
  let seated = 0;
  const onto = (p: number[], n: number[]) => {
    const l = Math.hypot(n[0]!, n[1]!, n[2]!) || 1, u = n.map((x) => x / l);
    const o = p.map((x, k) => x + u[k]! * 3);
    const h = cast(o, u.map((x) => -x));
    if (!h || !(h.t < 6)) return null;
    // The facing kept on the same side as before.
    const face = h.n[0]! * u[0]! + h.n[1]! * u[1]! + h.n[2]! * u[2]! < 0 ? h.n.map((x) => -x) : h.n;
    return { at: o.map((x, k) => Math.round((x - u[k]! * h.t) * 1e4) / 1e4), normal: face.map((x) => Math.round(x * 1e4) / 1e4) };
  };
  const out = steps.map((s) => {
    if (s.id !== id || !['lights', 'text', 'windows'].includes(s.type)) return s;
    const key = LAYOUT_KEYS[s.type]!;
    const items = ((s.params[key] ?? []) as FeatureItem[]).map((item, i) => {
      const q = structuredClone(item);
      if (only && !only.has(i)) return q;
      const n = q.normal as number[] | undefined;
      if (!n) return q;
      if (s.type === 'windows' && q.points) {
        q.points = q.points.map((p) => {
          const r = onto(p, n);
          return r ? r.at : p;
        });
        seated++;
      } else if (q.at) {
        const r = onto(q.at, n);
        if (r) (q.at = r.at), (q.normal = r.normal), seated++;
      }
      return q;
    });
    return { ...s, params: { ...s.params, [key]: items } };
  });
  return { steps: out, seated };
}

export function arrangeFeatures(steps: Step[], id: string, { item = 'all', mode = 'copy', count = 1, delta = [0, 0, 0], mirror = false }: LayoutOptions = {}): Step[] {
  const source = steps.find((s) => s.id === id);
  if (!source || !supportsLayout(source)) throw Error('Choose a placement step.');
  if (!['move', 'copy'].includes(mode)) throw Error('Choose Move or Repeat.');
  if (mode === 'copy' && (!Number.isInteger(count) || count < 1 || count > 20)) throw Error('Choose 1 to 20 copies.');
  if (delta.length !== 3 || delta.some((v) => !Number.isFinite(v) || Math.abs(v) > 1000)) throw Error('Offsets must be numbers within ±1000 mm.');
  if (source.type === 'posts' && delta[2]) throw Error('Post height follows the body. Use X and Y offsets.');
  if (!delta.some((v) => v !== 0)) throw Error(mode === 'copy' ? 'Enter a spacing, or the copies sit on top of each other.' : 'Enter an offset to move by.');
  const items = layoutItems(source);
  let indices = item === 'all' ? items.map((_, i) => i) : [Number(item)];
  if (!indices.length || indices.some((i) => !Number.isInteger(i) || i < 0 || i >= items.length)) throw Error('Choose an existing feature.');
  const twins = mirror ? twinsOf(items, source.type) : items.map(() => -1);
  indices = [...new Set(indices.flatMap((i) => (twins[i] >= 0 ? [i, twins[i]] : [i])))].sort((a, b) => a - b);
  if (mode === 'copy' && (items.length + indices.length * count > 200 || steps.length + count > 300)) throw Error('This layout would make more than 200 features or 300 steps.');
  // The other side of a pair moves the other way across.
  const deltaOf = (i: number, n: number) => {
    const d = delta.map((v) => v * n);
    if (twins[i] >= 0 && items[i].at![1] < 0) d[1] = -d[1];
    return d;
  };
  const next = structuredClone(steps),
    step = next.find((s) => s.id === id)!;
  if (source.type === 'addpart') {
    if (mode === 'move') step.params.place = translate(items[0], source.type, delta);
    else {
      const copies = Array.from({ length: count }, (_, i) => {
        const copy = structuredClone(source);
        copy.id = newId();
        copy.editor = { ...copy.editor, name: `${stepName(source)} copy ${i + 1}`.slice(0, 80) };
        copy.params.place = translate(items[0], source.type, delta.map((v) => v * (i + 1)));
        return copy;
      });
      next.splice(next.indexOf(step) + 1, 0, ...copies);
    }
  } else {
    const key = LAYOUT_KEYS[source.type]!;
    if (mode === 'move') for (const i of indices) (step.params[key] as FeatureItem[])[i] = translate(items[i], source.type, deltaOf(i, 1));
    else
      for (let n = 1; n <= count; n++)
        for (const i of indices) {
          const copy = translate(items[i], source.type, deltaOf(i, n));
          if (Object.hasOwn(copy, 'id')) copy.id = newId();
          if (copy.name) copy.name += ` copy ${n}`;
          (step.params[key] as FeatureItem[]).push(copy);
        }
  }
  return next;
}

// ------------------------------------------------------------ body shaping

// Steps a new shaping step goes before: the shell and everything fitted to it,
// so walls, arches, openings and details are made on the shaped body.
const AFTER_SHAPING = new Set(['floor', 'hollow', 'hammer', 'arches', 'guidecut', 'windows', 'posts', 'mounts', 'lights', 'panellines', 'text', 'interior', 'addpart']);

// A new step list with the shaping added, or the edited step changed in place.
export function shapeSteps(steps: Step[], params: BodyShapeParams, editingId: string | null = null): Step[] {
  checkBodyShape(params);
  const next = structuredClone(steps),
    existing = next.find((s) => s.id === editingId && s.type === 'bodyshape');
  if (existing) {
    existing.params = { ...params };
    return next;
  }
  const step: Step = { id: newId(), type: 'bodyshape', enabled: true, params: { ...params } };
  const at = next.findIndex((s) => AFTER_SHAPING.has(s.type));
  next.splice(at < 0 ? next.length : at, 0, step);
  return next;
}
