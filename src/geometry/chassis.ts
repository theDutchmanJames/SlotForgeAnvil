// Fitting the body to a chassis. The chassis is not geometry: it is a ghost
// drawn inside the body, from dimensions typed in (later: from the library
// or a chassis STL). Car frame: front at low X, Z up, centre line Y = 0.
import { bounds } from './bounds.ts';
import type { Bounds } from './bounds.ts';
import type { ChassisPart } from './chassisparts.ts';
import type { TyreOnBody } from './clearance.ts';

/** One axle's wheels (mm): tyre diameter and width, and how far out each tyre's middle is. */
export interface Wheels {
  diameter: number;
  width: number;
  inOut: number;
}
/** The chassis's own STL, shown as the ghost (the bytes are kept apart, as the project's chassisMesh). */
export interface ChassisStl {
  fileName: string;
  flip?: boolean;
  /** The model moved along and up on the chassis, to line it up with the axles. */
  along?: number;
  height?: number;
  /**
   * 'axle': the file is already in the car's frame (mm, front at -X, +Y the
   * right side, +Z up) with its origin on the centre line, under the front
   * axle, on the track. Anvil then neither turns nor centres it. Left out:
   * Anvil guesses its turn and centres it between the axles.
   */
  origin?: 'axle';
}
/** A slot car chassis (mm, car frame): typed in, suggested, or from the library. */
export interface Chassis {
  name: string;
  /** X of the front axle. */
  frontX: number;
  wheelbase: number;
  /** An adjustable wheelbase's range; null when it is fixed. */
  wheelbaseMin?: number | null;
  wheelbaseMax?: number | null;
  /** Ground clearance under the body. */
  clearance: number;
  /** The height of the track, for this clearance on this body (on): it stays there when a step cuts the bottom of the body. */
  stand?: { z: number; clearance: number; on: string };
  /** Deck height above the ground. */
  deck: number;
  /** How far ahead of the front axle the guide is. */
  guideAhead: number;
  /** The room the guide swings in, when set by hand. */
  guideRadius?: number | null;
  guideHeight?: number | null;
  /** The gap the body keeps from the chassis in the clearance check. */
  gap?: number;
  front: Wheels;
  rear: Wheels;
  stl?: ChassisStl;
  /** Where it is in the library, when it came from there or was saved to it. */
  libId?: string | null;
  libRoot?: string;
  libFolder?: string;
  /** Parts screwed to the chassis (motor bracket, body posts). */
  parts?: ChassisPart[];
  /** Where the body's posts meet the chassis. */
  posts?: ChassisPostSpot[];
  /**
   * A chassis made in SlotForge Frame: its design (Frame's own project data,
   * version: Frame's design version). Anvil builds the chassis from it again
   * with Frame's builder when a post moves, so the plate, beams and holes
   * follow the mounts. The STL is then the last chassis built.
   */
  frame?: { version: number; design: object };
}
/**
 * A body post's spot on the chassis (mm): along, behind the front axle; side,
 * out from the centre line (a pair, one each side, when more than 0); top,
 * the height of the mount's top above the track, where the post's bottom
 * meets it. Without a top the post stands on the deck.
 */
export interface ChassisPostSpot {
  along: number;
  side: number;
  top?: number;
}
/** A wheel arch seen from the side (mm). */
export interface Arch {
  /** Its middle along the car. */
  x: number;
  width: number;
  /** Height of its top. */
  top: number;
  /** Half the body's width there. */
  halfWidth: number;
  /** An open wheel: the axle passes through a slot under the body, and the tyre sits outside it. */
  open?: boolean;
  /** The model has an axle end of its own standing in this wheel well (the engine's arch finder). */
  axle?: boolean;
}
/** The arches found on a body (front first) and the body's bounds. */
export interface Arches {
  arches: Arch[];
  bounds: Bounds;
}
/** How one axle's tyres sit in the body. */
export interface WheelFit {
  /** How far out the tyres reach. */
  outer: number;
  /** How far they stand out of the wing over them, the worse of the two (below 0: under it). null: not measured yet, or an open wheel. */
  stickOut: number | null;
  /** The smallest gap of the two to the body. null: not measured yet, or nothing near. */
  gap: number | null;
}
/** How well chassis and body fit (mm). problems: 'wheelbase', 'front-wide', 'rear-close' and the like. */
export interface FitReport {
  problems: string[];
  /** False: the tyres are not measured yet, so nothing is said of them. */
  measured: boolean;
  bodyWheelbase?: number;
  wheelbaseOff?: number;
  frontOff?: number;
  front: WheelFit;
  rear: WheelFit;
}

// Anvil 2.0's engine finds the arches with rays (engine/src/arches.cpp); its
// answer is finished here: an open-wheeler's narrow body, and Anvil 1's way
// (below) when the rays see fewer than two arches but it finds two.
export function finishArches(mesh: { positions: ArrayLike<number> }, found: Arch[]): Arches {
  const b = bounds(mesh.positions);
  const L = b.size[0];
  if (found.length < 2) {
    const old = findArches(mesh);
    if (old.arches.length === 2) return old;
  }
  // A body narrower at an arch than a third of its length is an open-wheeler's:
  // the tyre stands beside it (as Anvil 1 judged it).
  const arches = found.map((a) => ({ ...a, ...(2 * a.halfWidth < L * 0.32 ? { open: true } : {}) }));
  return { arches, bounds: b };
}

// Wheel arches seen from the side: along the car, the body's lowest point
// near its sides rises where there is an arch. Returns the two arches
// (front first) with their middle, width and how high their top is.
export function findArches(mesh: { positions: ArrayLike<number> }): Arches {
  const { positions: p } = mesh;
  const b = bounds(p);
  const L = b.size[0], W = b.size[1], H = b.size[2];
  const bins = 240;
  const low = new Float64Array(bins).fill(Infinity);
  for (let i = 0; i < p.length; i += 3) {
    if (Math.abs(p[i + 1]) < W * 0.3) continue; // only the sides of the body
    const k = Math.min(bins - 1, Math.floor(((p[i] - b.min[0]) / L) * bins));
    if (p[i + 2] < low[k]) low[k] = p[i + 2];
  }
  // Empty bins (no side there): treat as open.
  const z0 = b.min[2];
  const rise = Array.from(low, (z) => (Number.isFinite(z) ? z - z0 : H));
  const runs: [number, number][] = [];
  let start = -1;
  for (let k = 0; k <= bins; k++) {
    const open = k < bins && rise[k] > H * 0.12;
    if (open && start < 0) start = k;
    if (!open && start >= 0) {
      if (k - start >= bins * 0.05) runs.push([start, k - 1]);
      start = -1;
    }
  }
  const archOf = ([s, e]: [number, number], r: ArrayLike<number>) => {
    const x0 = b.min[0] + (s / bins) * L, x1 = b.min[0] + ((e + 1) / bins) * L;
    let top = 0;
    for (let k = s; k <= e; k++) top = Math.max(top, r[k]);
    return { x: (x0 + x1) / 2, width: x1 - x0, top: z0 + top } as Arch;
  };
  // A pair is believable with its axles 35-85% of the car's length apart.
  const likely = (a: Arch[]) => a.length === 2 && a[1].x - a[0].x > L * 0.35 && a[1].x - a[0].x < L * 0.85;
  // The two widest openings that are not the very ends of the car.
  const inner = runs.filter(([s, e]) => s > 0 && e < bins - 1);
  inner.sort((x, y) => y[1] - y[0] - (x[1] - x[0]));
  let arches = inner
    .slice(0, 2)
    .map((r) => archOf(r, rise))
    .sort((a, b2) => a.x - b2.x);
  if (!likely(arches)) {
    // Not two arches in the sides: look for slots right across the underside,
    // where nothing of the body is low down at all. That is where the axles of
    // an open-wheeler pass, and where the arches are on a shell open underneath.
    const lowAll = new Float64Array(bins).fill(Infinity);
    for (let i = 0; i < p.length; i += 3) {
      const k = Math.min(bins - 1, Math.floor(((p[i] - b.min[0]) / L) * bins));
      if (p[i + 2] < lowAll[k]) lowAll[k] = p[i + 2];
    }
    const lift = Array.from(lowAll, (z) => (Number.isFinite(z) ? z - z0 : 0));
    const slots: [number, number][] = [];
    let s0 = -1;
    for (let k = 0; k <= bins; k++) {
      const open = k < bins && lift[k] > H * 0.2;
      if (open && s0 < 0) s0 = k;
      if (!open && s0 >= 0) {
        if (k - s0 >= bins * 0.01 && s0 > 0 && k < bins) slots.push([s0, k - 1]);
        s0 = -1;
      }
    }
    // The widest slot in each half of the car.
    const widest = (keep: (x: number) => boolean) =>
      slots
        .map((r) => archOf(r, lift))
        .filter((a) => keep(a.x))
        .sort((a, b2) => b2.width - a.width)[0];
    const mid = b.min[0] + L / 2;
    const pair = [widest((x) => x < mid), widest((x) => x >= mid)].filter(Boolean) as Arch[];
    if (likely(pair)) arches = pair;
    else if (arches.length === 2) arches = [arches.reduce((a, b2) => (b2.width > a.width ? b2 : a))];
  }
  const halfIn = (x: number, reach: number) => {
    let w = 0;
    for (let i = 0; i < p.length; i += 3) if (Math.abs(p[i] - x) < reach) w = Math.max(w, Math.abs(p[i + 1]));
    return w;
  };
  // Body width at each arch: the outside of the bodywork there. A body
  // narrower there than a third of its length is an open-wheeler's (a car's
  // track is wider than that): the tyre stands beside it, clear of the body
  // as far as the tyre reaches either way.
  for (const a of arches) {
    a.halfWidth = halfIn(a.x, a.width * 0.6);
    if (2 * a.halfWidth < L * 0.32) {
      a.open = true;
      a.halfWidth = halfIn(a.x, Math.max(a.width / 2, L * 0.08));
    }
  }
  return { arches, bounds: b };
}

// The arches as front and rear: one found alone is the front or the rear by
// which half of the car it is in.
export function frontRear({ arches, bounds: b }: Arches): [Arch | undefined, Arch | undefined] {
  if (arches.length !== 1) return [arches[0], arches[1]];
  return arches[0].x < b.min[0] + b.size[0] / 2 ? [arches[0], undefined] : [undefined, arches[0]];
}

// A first guess at a chassis that fits this body.
export function suggestChassis(found: Arches): Chassis {
  const b = found.bounds;
  const L = b.size[0], W = b.size[1];
  const [front, rear] = frontRear(found);
  const fx = front ? front.x : b.min[0] + L * 0.18;
  const rx = rear ? rear.x : b.min[0] + L * 0.78;
  const clearance = round(L * 0.006, 1);
  const ground = b.min[2] - clearance;
  // A tyre that fills the arch, with a small gap above it and in front and behind.
  const gap = Math.max(0.3, L * 0.006);
  // (An open wheel: no arch to fill, so a usual tyre, beside the body.)
  const tyre = (a: Arch | undefined) => (a && !a.open ? round(Math.max(L * 0.06, Math.min(a.top - ground - gap, a.width - 2 * gap)), 1) : round(L * 0.13, 1));
  const width = (d: number) => round(d * 0.45, 1);
  const halfAt = (a: Arch | undefined) => (a ? a.halfWidth : W / 2);
  // One axle of an open-wheeler not found: its tyres go beside the body too.
  const openCar = !!(front?.open || rear?.open);
  const pair = (a: Arch | undefined): Wheels => {
    const d = tyre(a), w = width(d);
    if (a?.open || (!a && openCar)) return { diameter: d, width: w, inOut: round(halfAt(a) + w / 2 + gap, 1) };
    return { diameter: d, width: w, inOut: round(halfAt(a) - w / 2 - L * 0.005, 1) };
  };
  return {
    name: 'My chassis',
    frontX: round(fx, 2),
    wheelbase: round(rx - fx, 1),
    wheelbaseMin: null,
    wheelbaseMax: null,
    clearance,
    deck: round(L * 0.04, 1),
    guideAhead: round(L * 0.12, 1),
    front: pair(front),
    rear: pair(rear),
  };
}

const round = (v: number, d = 2) => Number(Number(v).toFixed(d));

// How well do chassis and body fit? Distances in mm. tyres: each one measured on the body (the engine's
// "clearance"), the one measure for whether it fits; the arches only tell where the axles go.
export function fitReport(chassis: Pick<Chassis, 'frontX' | 'wheelbase' | 'front' | 'rear' | 'gap'>, found: Arches, tyres: readonly TyreOnBody[] | null = null): FitReport {
  const { arches } = found;
  const out = { problems: [] as string[], measured: !!tyres } as FitReport;
  if (arches.length === 2) {
    out.bodyWheelbase = arches[1].x - arches[0].x;
    out.wheelbaseOff = out.bodyWheelbase - chassis.wheelbase;
    if (Math.abs(out.wheelbaseOff) > 0.5) out.problems.push('wheelbase');
    out.frontOff = arches[0].x - chassis.frontX;
  }
  for (const key of ['front', 'rear'] as const) {
    const t = chassis[key], both = (tyres ?? []).filter((x) => x.key.startsWith(key));
    const outs = both.flatMap((x) => (x.out == null ? [] : [x.out])), gaps = both.flatMap((x) => (x.gap == null ? [] : [x.gap]));
    const stickOut = outs.length ? Math.max(...outs) : null, gap = gaps.length ? Math.min(...gaps) : null;
    out[key] = { outer: t.inOut + t.width / 2, stickOut, gap };
    if (stickOut != null && stickOut > 0.05) out.problems.push(`${key}-wide`);
    if (gap != null && gap < (chassis.gap ?? 0.5) - 0.01) out.problems.push(`${key}-close`);
  }
  return out;
}
