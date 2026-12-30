// The smallest things a printer shows, and warnings for details set below them:
// a tube too thin to stand, stamp slots or gaps narrower than the nozzle (or
// a resin printer's finest line), a round too small to show, a detail
// shallower than a layer. Pure: the panels and Final check call it with the
// step's settings and the project's Printing setting.

import { STAMP_DEFAULTS, fillerGroove, type StampParams } from './stamps.ts';
import type { TubeParams } from './tube.ts';
import type { ShapeParams } from './addshape.ts';
import type { RoundParams } from './roundedge.ts';

export interface PrintLimits {
  process: string;
  nozzle: number;
}

/** The narrowest line the printer makes: the nozzle for FDM, about 0.3 mm in resin. */
export const finestLine = (p: PrintLimits) => (p.process === 'fdm' ? p.nozzle : 0.3);
/** A tube standing free (an aerial, a roll bar): two lines for FDM, 0.6 mm in resin. */
export const thinnestTube = (p: PrintLimits) => (p.process === 'fdm' ? 2 * p.nozzle : 0.6);
/** A round smaller than this does not show: half the nozzle, or 0.1 mm in resin. */
export const smallestRound = (p: PrintLimits) => (p.process === 'fdm' ? p.nozzle / 2 : 0.1);
/** About a layer: a detail shallower than this hardly shows. */
export const shallowest = (p: PrintLimits) => (p.process === 'fdm' ? 0.15 : 0.05);

const mm = (v: number) => `${Math.round(v * 100) / 100} mm`;
const by = (p: PrintLimits) => (p.process === 'fdm' ? `with a ${mm(p.nozzle)} nozzle` : 'in resin');

/** size: how a size is written, in the units the user works in. (A nozzle is always sold in mm.) */
export function sizeWarnings(type: string, params: unknown, print: PrintLimits, size: (mm: number) => string = mm): string[] {
  const out: string[] = [];
  const line = finestLine(print);
  if (type === 'tube') {
    const t = params as TubeParams;
    if (t.mode === 'cut') {
      if (t.diameter < line) out.push(`The channel is ${size(t.diameter)} across: under ${size(line)} it closes up when printed ${by(print)}. Make it wider.`);
    } else if (t.diameter < thinnestTube(print)) out.push(`The tube is ${size(t.diameter)} across: under ${size(thinnestTube(print))} it is too thin to print ${by(print)}, or breaks off. Make it thicker.`);
  } else if (type === 'stamp') {
    const s = params as StampParams, d = STAMP_DEFAULTS[s.kind];
    if (!d) return out;
    const h = s.height ?? d.height ?? 1, n = s.count ?? d.count ?? 1, rows = s.rows ?? d.rows ?? 1, gap = s.gap ?? d.gap ?? 0;
    // One cap or duct is "it"; louvres, rivets and slots are "they".
    const one = s.kind === 'filler' || s.kind === 'duct';
    const what = { louvres: 'louvres', rivets: 'rivets', filler: 'filler cap', grille: 'grille slots', duct: 'duct' }[s.kind];
    const [is, it, out_, in_] = one ? ['is', 'it', 'stands out', 'goes in'] : ['are', 'they', 'stand out', 'go in'];
    // Its narrowest part, as stampOutlines draws it.
    const narrow = s.kind === 'louvres' || s.kind === 'grille' ? Math.min(h, s.size) : s.kind === 'duct' ? h : s.size;
    if (narrow < line) out.push(`The ${what} ${is} ${size(narrow)} ${s.kind === 'rivets' || s.kind === 'filler' ? 'across' : 'wide'}: under ${size(line)} ${it} will not print ${by(print)}. Make ${one ? 'it' : 'them'} bigger.`);
    if (s.kind === 'filler') {
      const g = fillerGroove(s.size);
      if (g < line) out.push(`The groove round the filler cap is ${size(g)} wide: under ${size(line)} it will not print ${by(print)}. Make the cap bigger.`);
    }
    if (!one && n * rows > 1 && gap < line) out.push(`The gaps between the ${what} are ${size(gap)}: under ${size(line)} they fill in when printed ${by(print)}. Space them out.`);
    if (s.depth < shallowest(print)) out.push(`The ${what} ${s.mode === 'raise' ? out_ : in_} only ${size(s.depth)}: under ${size(shallowest(print))} (about a layer) ${it} hardly show${one ? 's' : ''}.`);
  } else if (type === 'addshape') {
    const s = params as ShapeParams;
    const thin = Math.min(...s.size);
    if (thin < line) out.push(`The shape is only ${size(thin)} at its thinnest: under ${size(line)} it will not print ${by(print)}. Make it bigger.`);
  } else if (type === 'round') {
    const r = params as RoundParams;
    if (r.size < smallestRound(print)) out.push(`A ${size(r.size)} round is smaller than the printer shows ${by(print)} (about ${size(smallestRound(print))}): it will not show. Make it bigger, or leave the edge sharp.`);
  }
  return out;
}
