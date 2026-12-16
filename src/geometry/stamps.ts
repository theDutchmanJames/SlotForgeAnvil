// Detail stamps: a ready-made pattern pressed into the body or raised out of
// it at a spot, like the dies a body shop uses: a set of louvres, a line of
// rivets, a fuel filler cap, a grille, a duct. Each pattern is a set of
// outlines laid on the surface and moved out or in as Text does.
// Car frame: X along (front low), Y across (centre line 0), Z up.
import { applyText } from './detail.ts';
import type { TextItem } from './detail.ts';
import type { Mesh, Vec2, Vec3 } from './types.ts';

export type StampKind = 'louvres' | 'rivets' | 'filler' | 'grille' | 'duct';
export interface StampParams {
  kind: StampKind;
  at: number[];
  /** The surface's facing where it was placed. */
  normal: number[];
  /** Turned on the surface, in degrees. */
  angle?: number;
  /** Louvres and grille slots: length; rivets and filler: diameter; duct: length. */
  size: number;
  /** Louvres, grille slots: height; duct: width at its mouth. */
  height?: number;
  /** How many (louvres, rivets, grille columns). */
  count?: number;
  /** Grille rows. */
  rows?: number;
  /** Between them. */
  gap?: number;
  depth: number;
  mode: 'raise' | 'cut';
  /** The same on the other side of the centre line. */
  pair?: boolean;
}

export const STAMP_DEFAULTS: Record<StampKind, Pick<StampParams, 'size' | 'height' | 'count' | 'rows' | 'gap' | 'depth' | 'mode'>> = {
  louvres: { size: 8, height: 0.8, count: 5, gap: 0.8, depth: 0.3, mode: 'raise' },
  rivets: { size: 0.6, count: 8, gap: 1.2, depth: 0.2, mode: 'raise' },
  filler: { size: 5, depth: 0.3, mode: 'raise' },
  grille: { size: 2, height: 0.8, count: 6, rows: 3, gap: 0.6, depth: 0.4, mode: 'cut' },
  duct: { size: 10, height: 3, depth: 0.6, mode: 'cut' },
};

export function checkStamp(p: StampParams): void {
  if (!(p.kind in STAMP_DEFAULTS)) throw Error('Choose a stamp.');
  if (!(p.at?.length === 3 && p.at.every(Number.isFinite)) || !(p.normal?.length === 3 && p.normal.every(Number.isFinite) && Math.hypot(p.normal[0], p.normal[1], p.normal[2]) > 0.5))
    throw Error('Place the stamp on the body first.');
  if (!(p.size >= 0.2 && p.size <= 100)) throw Error('Give the stamp a size between 0.2 and 100 mm.');
  if (p.height !== undefined && !(p.height >= 0.1 && p.height <= 50)) throw Error('Give the stamp a height between 0.1 and 50 mm.');
  if (p.count !== undefined && !(Number.isInteger(p.count) && p.count >= 1 && p.count <= 60)) throw Error('Give a count between 1 and 60.');
  if (p.rows !== undefined && !(Number.isInteger(p.rows) && p.rows >= 1 && p.rows <= 30)) throw Error('Give between 1 and 30 rows.');
  if (p.gap !== undefined && !(p.gap >= 0 && p.gap <= 50)) throw Error('Give a gap between 0 and 50 mm.');
  if (!(p.depth > 0 && p.depth <= 5)) throw Error('Give the stamp a depth between 0 and 5 mm.');
  if (p.mode !== 'raise' && p.mode !== 'cut') throw Error('Choose raised or pressed in.');
}

/** The width of the groove round a filler cap: wide enough for a resin printer's finest line. */
export const fillerGroove = (size: number) => Math.max(0.3, (size / 2) * 0.1);

const circle = (cx: number, cy: number, r: number, n = 24): Vec2[] => Array.from({ length: n }, (_, i) => [cx + Math.cos((i / n) * Math.PI * 2) * r, cy + Math.sin((i / n) * Math.PI * 2) * r] as Vec2);
// A slot with round ends, long along x.
function slot(cx: number, cy: number, len: number, h: number): Vec2[] {
  const r = Math.min(h, len) / 2, half = Math.max(0, len / 2 - r), out: Vec2[] = [];
  for (let i = 0; i <= 8; i++) {
    const a = -Math.PI / 2 + (i / 8) * Math.PI;
    out.push([cx + half + Math.cos(a) * r, cy + Math.sin(a) * r]);
  }
  for (let i = 0; i <= 8; i++) {
    const a = Math.PI / 2 + (i / 8) * Math.PI;
    out.push([cx - half + Math.cos(a) * r, cy + Math.sin(a) * r]);
  }
  return out;
}
const rect = (cx: number, cy: number, w: number, h: number): Vec2[] => [[cx - w / 2, cy - h / 2], [cx + w / 2, cy - h / 2], [cx + w / 2, cy + h / 2], [cx - w / 2, cy + h / 2]];

/** The stamp's outlines on the surface, in mm round its middle (x along the surface, y up it), each a move of its own. */
export function stampOutlines(p: StampParams): { polys: Vec2[][]; mode: 'raise' | 'cut'; depth: number }[] {
  const d = STAMP_DEFAULTS[p.kind];
  const h = p.height ?? d.height ?? 1, n = p.count ?? d.count ?? 1, gap = p.gap ?? d.gap ?? 0;
  if (p.kind === 'louvres') {
    const polys = Array.from({ length: n }, (_, i) => slot(0, (i - (n - 1) / 2) * (h + gap), p.size, h));
    return [{ polys, mode: p.mode, depth: p.depth }];
  }
  if (p.kind === 'rivets') {
    const polys = Array.from({ length: n }, (_, i) => circle((i - (n - 1) / 2) * (p.size + gap), 0, p.size / 2, 12));
    return [{ polys, mode: p.mode, depth: p.depth }];
  }
  if (p.kind === 'filler') {
    // A cap with a groove round it, a little in from its edge.
    const r = p.size / 2, g = fillerGroove(p.size);
    const other = p.mode === 'raise' ? 'cut' : 'raise';
    return [
      { polys: [circle(0, 0, r, 40)], mode: p.mode, depth: p.depth },
      { polys: [circle(0, 0, r * 0.78, 40), circle(0, 0, r * 0.78 - g, 40).reverse()], mode: other, depth: Math.min(p.depth, 0.3) },
    ];
  }
  if (p.kind === 'grille') {
    const rows = p.rows ?? d.rows ?? 1, polys: Vec2[][] = [];
    for (let j = 0; j < rows; j++) for (let i = 0; i < n; i++) polys.push(rect((i - (n - 1) / 2) * (p.size + gap), (j - (rows - 1) / 2) * (h + gap), p.size, h));
    return [{ polys, mode: p.mode, depth: p.depth }];
  }
  // A duct: narrow at its front, opening out in curved sides to its mouth at the rear.
  const L = p.size, W = h, side: Vec2[] = [];
  for (let i = 0; i <= 16; i++) {
    const t = i / 16;
    side.push([-L / 2 + t * L, (W / 2) * (0.18 + 0.82 * t * t)]);
  }
  return [{ polys: [[...side, ...side.slice().reverse().map(([x, y]): Vec2 => [x, -y])]], mode: p.mode, depth: p.depth }];
}

/** The text-like items the stamp makes (and their mirror copies with pair). */
export function stampItems(p: StampParams): TextItem[] {
  const items: TextItem[] = [];
  for (const o of stampOutlines(p)) {
    // On a panel facing up (a bonnet, a roof) its up is along the car, so
    // louvres run across it; on a side, up is up.
    const n = p.normal, l = Math.hypot(n[0], n[1], n[2]) || 1;
    const up: Vec3 = Math.abs(n[2] / l) > 0.7 ? [1, 0, 0] : [0, 0, 1];
    const base: TextItem = { at: p.at as Vec3, normal: p.normal as Vec3, up, angle: p.angle ?? 0, polys: o.polys, mode: o.mode, depth: o.depth };
    items.push(base);
    // Mirrored: the frame across the centre line, its outlines turned over.
    if (p.pair) items.push({ ...base, at: [p.at[0], -p.at[1], p.at[2]], normal: [p.normal[0], -p.normal[1], p.normal[2]], angle: -(p.angle ?? 0), flip: true });
  }
  return items;
}

export function applyStamp(mesh: Mesh, params: StampParams): Mesh & { info: { moved: number; warnings: string[] } } {
  checkStamp(params);
  const r = applyText(mesh, { texts: stampItems(params), name: () => 'The stamp' });
  // Its mirror copy and its parts say the same: once is enough.
  const warnings = [...new Set(r.info.warnings)];
  return { positions: r.positions, indices: r.indices, info: { moved: r.info.moved, warnings } };
}
