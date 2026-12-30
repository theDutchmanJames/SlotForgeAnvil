// Final check's row about the wall. What it says follows from what the body is, not only from the steps:
// a model may come as a shell, and a skin without thickness is not a solid body. Without the page, so it is tested by itself.
import type { ModelKind } from './geometry/repair.ts';

export interface WallLine {
  state: 'ok' | 'warn' | 'bad' | 'wait';
  text: string;
  /** Where its button goes. scan: straight to the Scan Hollow. */
  tool?: 'hollow' | 'paint';
  scan?: true;
  label?: string;
}
export interface WallFacts {
  /** A Hollow step made the wall. */
  hollowed: boolean;
  /** What the body is (bodyKind); null while Anvil looks. */
  kind: Exclude<ModelKind, 'many'> | null;
  /** As measured; null while it is measured. */
  wall: { count: number; thinnest: number; median: number } | null;
  /** The thinnest that prints well, and in what. */
  min: number;
  process: string;
  size: (mm: number) => string;
}
/** Has the body a wall that can be measured? */
export const hasWall = (b: Pick<WallFacts, 'hollowed' | 'kind'>) => b.hollowed || b.kind === 'shell';
export function wallLine(b: WallFacts): WallLine {
  if (!hasWall(b)) {
    if (!b.kind) return { state: 'wait', text: 'Looking at the body…' };
    if (b.kind === 'skin') return { state: 'bad', text: 'The body is a skin without thickness, so it cannot be printed. The Scan Hollow gives it a wall.', tool: 'hollow', scan: true, label: 'Hollow' };
    return { state: 'warn', text: 'The body is not hollowed: it will be heavy. Shell › Hollow.', tool: 'hollow', label: 'Hollow' };
  }
  const w = b.wall;
  if (!w) return { state: 'wait', text: 'Measuring the wall…' };
  if (w.count) return { state: 'warn', text: `${w.count} thin spot${w.count === 1 ? '' : 's'} under the ${b.size(b.min)} that ${b.process === 'fdm' ? 'FDM' : 'resin'} prints well, the thinnest ${b.size(w.thinnest)}. The rest is ${b.size(w.median)}.`, tool: 'paint', label: 'Show me' };
  return { state: 'ok', text: `${b.size(w.median)}, nowhere under ${b.size(b.min)}.` };
}
