// Does the body clear the chassis? The engine measures it, surface to surface (engine/src/clearance.cpp),
// and everything Anvil says about the fit reads that one answer. Here: what the engine is told of the
// chassis (its tyres, the room the guide swings in, its deck, and which file it is and where it stands),
// and the answer with the names the user knows. Car frame: front at low X, Y across (+Y right), Z up.
import type { Vec3 } from './types.ts';

/** One pair of wheels: tyre diameter and width, and how far out each tyre's middle is. */
export interface ClearanceAxle {
  diameter: number;
  width: number;
  inOut: number;
}
/** What the check needs of a chassis (mm, car frame). */
export interface ClearanceChassis {
  frontX: number;
  wheelbase: number;
  deck: number;
  guideAhead: number;
  guideRadius?: number | null;
  guideHeight?: number | null;
  front: ClearanceAxle;
  rear: ClearanceAxle;
}
export interface GuideZone {
  x: number;
  y: number;
  r: number;
  top: number;
}
export interface TyreZone {
  key: string;
  pair: 'front' | 'rear';
  label: string;
  x: number;
  y: number;
  z: number;
  r: number;
  half: number;
}
export interface DeckZone {
  x0: number;
  x1: number;
  half: number;
  top: number;
}
export interface ChassisZones {
  tyres: TyreZone[];
  guide: GuideZone;
  deck: DeckZone | null;
}

// The room the guide needs: a round zone round the guide post, from the
// track up to the top of the guide (braid plates and nut).
export function guideZone(c: ClearanceChassis, ground: number): GuideZone {
  const D = c.front.diameter;
  return {
    x: c.frontX - c.guideAhead,
    y: 0,
    r: c.guideRadius ?? Math.round(D * 0.4 * 10) / 10,
    top: ground + (c.guideHeight ?? Math.round(Math.max(c.deck, D * 0.5) * 10) / 10),
  };
}

// Where the parts of the chassis are, for the check and for the ghost.
export function chassisZones(c: ClearanceChassis, ground: number, withDeck = true): ChassisZones {
  const tyres: TyreZone[] = [];
  for (const [key, x] of [['front', c.frontX], ['rear', c.frontX + c.wheelbase]] as const) {
    const t = c[key];
    for (const side of [-1, 1])
      tyres.push({ key: `${key}-${side < 0 ? 'left' : 'right'}`, pair: key, label: `${key === 'front' ? 'Front' : 'Rear'} ${side < 0 ? 'left' : 'right'} tyre`, x, y: side * t.inOut, z: ground + t.diameter / 2, r: t.diameter / 2, half: t.width / 2 });
  }
  let deck: DeckZone | null = null;
  if (withDeck) {
    const inner = Math.min(c.front.inOut - c.front.width / 2, c.rear.inOut - c.rear.width / 2) * 2 * 0.9;
    const thick = Math.max(c.deck * 0.15, 0.5);
    deck = {
      x0: c.frontX - c.front.diameter * 0.3,
      x1: c.frontX + c.wheelbase + c.rear.diameter * 0.3,
      half: Math.max(inner, 1) / 2,
      top: ground + c.deck + thick / 2,
    };
  }
  return { tyres, guide: guideZone(c, ground), deck };
}

// ------------------------------------------------------------ what the engine is asked

/** The chassis's own file: its name in the engine (which keeps it), and where its own middle stands on the car. */
export interface ChassisFile {
  id: string;
  at: Vec3;
  /** Turned round, front to back. */
  flip?: boolean;
  /** How much bigger than the file (a variant at another scale). */
  k?: number;
}
/** The chassis as the engine takes it, for "clearance", "tyrefit" and the step Make room. */
export interface ChassisAsk {
  gap: number;
  tyres: Omit<TyreZone, 'label'>[];
  guide: GuideZone;
  deck?: DeckZone | null;
  file?: ChassisFile | null;
  /** Where posts and tabs meet the chassis: made to touch it, so left out for the chassis itself. */
  spots?: { x: number; y: number; r: number }[];
  tabs?: { x: number; side: number; half: number }[];
}
/** Under which name the file of the chassis Make room was made for goes along with the project's added parts. */
export const roomFile = (id: string) => `chassis-${id}`;
/** The step Make room: the chassis as it stood then, and the thinnest wall that has to stay. */
export interface MakeRoomParams extends ChassisAsk {
  minWall: number;
}

const fine = (v: number) => Math.round(v * 1000) / 1000 || 0;
export function chassisAsk(c: ClearanceChassis & { gap?: number }, ground: number, more: Pick<ChassisAsk, 'file' | 'spots' | 'tabs'> = {}): ChassisAsk {
  const z = chassisZones(c, ground, !more.file), all = <T extends object>(o: T): T => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, typeof v === 'number' ? fine(v) : v])) as T;
  return {
    gap: c.gap ?? 0.5,
    tyres: z.tyres.map(({ label: _, ...t }) => all(t)),
    guide: all(z.guide),
    ...(z.deck ? { deck: all(z.deck) } : {}),
    ...(more.file ? { file: { ...more.file, at: more.file.at.map(fine) as Vec3 } } : {}),
    ...(more.spots?.length ? { spots: more.spots.map(all) } : {}),
    ...(more.tabs?.length ? { tabs: more.tabs.map(all) } : {}),
  };
}

/** Make room on a body that is `f` times as large (a variant): its chassis grows with it, the gap and the wall are real sizes. */
export function scaledRoom(p: MakeRoomParams, f: number): MakeRoomParams {
  const all = <T extends object>(o: T): T => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, typeof v === 'number' && k !== 'side' ? fine(v * f) : v])) as T;
  return {
    ...p,
    tyres: (p.tyres ?? []).map(all),
    guide: all(p.guide),
    ...(p.deck ? { deck: all(p.deck) } : {}),
    ...(p.file ? { file: { ...p.file, at: p.file.at.map((v) => fine(v * f)) as Vec3, k: (p.file.k ?? 1) * f } } : {}),
    ...(p.spots ? { spots: p.spots.map(all) } : {}),
    ...(p.tabs ? { tabs: p.tabs.map(all) } : {}),
  };
}

// ------------------------------------------------------------ the answer

/** Something of the chassis the body hits: how far into the room it needs, and where that is worst. */
export interface ClearanceHit {
  key: string;
  /** 'wheels': the model's own wheels, standing where the tyres go. */
  kind: 'tyre' | 'guide' | 'chassis' | 'wheels';
  label: string;
  pair?: 'front' | 'rear';
  depth: number;
  at: Vec3;
  /** Of the triangles that are too close (mm²). */
  area: number;
  /** So many more places together. */
  more?: number;
}
/** One tyre on the body: its gap (below 0: into the body), where that is, and how far it stands out of the wing over it. */
export interface TyreOnBody {
  key: string;
  /** 'front left' and the like. */
  tyre: string;
  gap: number | null;
  at: Vec3;
  where: string;
  /** Below 0: under the wing. null: no wing over it (an open wheel). */
  out: number | null;
}
export interface Clearance {
  parts: ClearanceHit[];
  tyres: TyreOnBody[];
  /** How far the body still has to go up to clear all of it (0: it does). */
  up: number;
  /** The same for the guide and the chassis alone. */
  upChassis: number;
  /** 1: the triangle is too close. */
  faces: Uint8Array;
}
/** The answer of "clearance" as the engine gives it. */
export type EngineClearance = Omit<Clearance, 'faces' | 'parts' | 'tyres'> & { gone?: boolean; parts: Omit<ClearanceHit, 'label'>[]; tyres: Omit<TyreOnBody, 'tyre'>[] };

export function clearanceFrom(v: EngineClearance, faces: Uint8Array): Clearance {
  const label = (p: Omit<ClearanceHit, 'label'>) => {
    if (p.kind === 'tyre') return `${p.key[0]!.toUpperCase()}${p.key.slice(1).replace('-', ' ')} tyre`;
    if (p.kind === 'guide') return 'Guide';
    if (p.kind === 'wheels') return 'The model’s own wheels';
    if (p.key === 'deck') return 'Chassis deck';
    if (p.key === 'buried') return 'Chassis, inside the wall';
    if (p.more) return `Chassis, ${p.more} more spot${p.more === 1 ? '' : 's'}`;
    const n = Number(p.key.split('-')[1]);
    return n ? `Chassis, spot ${n + 1}` : 'Chassis';
  };
  return {
    parts: v.parts.map((p) => ({ ...p, label: label(p), ...(p.kind === 'tyre' ? { pair: p.key.startsWith('front') ? ('front' as const) : ('rear' as const) } : {}) })),
    tyres: v.tyres.map((t) => ({ ...t, tyre: t.key.replace('-', ' ') })),
    up: v.up,
    upChassis: v.upChassis,
    faces,
  };
}
/** What is hit, each named once: "guide, chassis". */
export const hitNames = (parts: readonly ClearanceHit[]) => [...new Set(parts.map((p) => (p.kind === 'chassis' ? 'chassis' : p.kind === 'wheels' ? 'model’s own wheels' : p.label.toLowerCase())))];
/** The same in a sentence: "the front left tyre, the guide and the chassis". */
export const hitWords = (parts: readonly ClearanceHit[]) => hitNames(parts).map((n) => `the ${n}`).join(', ').replace(/, (?=[^,]*$)/, ' and ');
