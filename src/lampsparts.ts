// The Lamps panel's small pictures and the pieces its pages are built of (src/lampspanel.ts).
// Light comes out to the left in every little cut-through, as it does on the car's nose.
import { escapeHTML as esc } from './build-sheet.ts';
import type { LedRow, LampMake, MakeCard, PrintFile } from './geometry/lamplist.ts';

const WALL = '#8a94a1', GLASS = '#6db6ff', LED = '#ffb347';
const pic = (d: string) => `<svg class="t" viewBox="0 0 58 32" fill="none" stroke-linejoin="round" stroke-linecap="round" aria-hidden="true">${d}</svg>`;
const pocket = `<path d="M19 0h7v8h-7zM19 24h7v8h-7zM26 0h4v11h-4zM26 21h4v11h-4z" fill="${WALL}"/>`, glass = `<path d="M19.5 9C15 13 15 19 19.5 23H24.5C21 19 21 13 24.5 9z" fill="${GLASS}"/>`;
const led = (x: number) => `<path d="M${x + 4} 11.5h9v9h-9a4.5 4.5 0 0 1 0-9z" fill="${LED}"/><path d="M${x + 13} 10h2.5v12h-2.5z" fill="${LED}"/><path d="M${x + 15.5} 14h9M${x + 15.5} 18h9" stroke="${LED}" stroke-width="1.3"/>`;
/** The five choices, "All lamps at once" and a lamp that still has a question. */
export const PICTURES: Record<LampMake | 'all' | 'ask', string> = {
  glass: pic(pocket + glass),
  glassled: pic(pocket + glass + led(25)),
  led: pic(`<path d="M20 0h7v10h-7zM20 22h7v10h-7z" fill="${WALL}"/>${led(19)}`),
  lens: pic(`<path d="M19 0h11v32h-11z" fill="${WALL}"/><path d="M19 8h6v16h-6z" fill="#1b2027"/><path d="M24 8.500V23.500H20.500C12 20 12 12 20.500 8.500z" fill="#a9d4ff" stroke="#fff" stroke-width=".8"/>`),
  paint: pic(`<path d="M20 0h8v32h-8z" fill="${WALL}"/><path d="M19 8v16" stroke="#f4f6f8" stroke-width="3.500"/>`),
  ask: `<svg class="t" viewBox="0 0 58 32" aria-hidden="true"><circle cx="26" cy="16" r="11" fill="none" stroke="${WALL}" stroke-width="2" stroke-dasharray="4 3.5"/><text x="26" y="21.5" text-anchor="middle" font-size="15" font-weight="700" fill="currentColor">?</text></svg>`,
  all: '<svg class="t" viewBox="0 0 58 32" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><circle cx="17" cy="16" r="7"/><circle cx="37" cy="16" r="7"/></svg>',
};

/** What a button does: its attributes. */
type Act = (what: string, ...v: (string | number)[]) => string;
/** The five cards of a lamp's own page. */
export const tiles = (cards: readonly MakeCard[], act: Act) =>
  `<div class="tl5">${cards.map((c) => `<button type="button" class="til${c.on ? ' on' : ''}${c.no ? ' no' : ''}" aria-pressed="${c.on}" ${act('make', c.make)}${c.why ? ` title="${esc(c.why)}"` : ''}${c.never && !c.on ? ' disabled' : ''}>${PICTURES[c.make]}${esc(c.name)}${c.no ? `<span class="bad">${esc(c.no)}</span>` : ''}</button>`).join('')}</div>`;
/** The same five under the list. */
export const choiceRows = (cards: readonly Pick<MakeCard, 'make' | 'name' | 'short' | 'on' | 'no' | 'never'>[], act: Act) =>
  `<div class="ch5">${cards.map((c) => `<button type="button" class="${c.on ? 'on' : ''}" aria-pressed="${c.on}" ${act('become', c.make)}${c.never ? ' disabled' : ''}>${PICTURES[c.make]}<span>${esc(c.name)}<small>${esc(c.no || c.short)}</small></span></button>`).join('')}</div>`;
/** "Which LED?" */
export const ledList = (rows: readonly LedRow[], act: Act, icon: (id: string) => string) => {
  const mark = (id: string, cls: string) => icon(id).replace('class="ico', `class="ico ${cls}`);
  return `<div class="fits">${rows.map((r) => `<button type="button" class="${r.on ? 'on ' : ''}${r.is === 'no' ? 'no' : ''}" aria-pressed="${r.on}" ${act('led', r.key)}><span class="d"></span><b>${esc(r.name)}</b><em${r.is === 'no' ? ' class="bad"' : ''}>${r.is === 'fits' ? mark('check', 'ok') : r.is === 'tight' ? mark('warn', 'wa') : ''}${esc(r.right)}</em>${r.text ? `<p>${esc(r.text)}</p>` : ''}</button>`).join('')}</div>`;
};
export const h3 = (t: string) => `<div class="h3">${esc(t)}</div>`;
/** t: html. */
export const txt = (t: string) => `<div class="txt">${t}</div>`;
export const fileRows = (files: readonly PrintFile[]) => `<div class="files">${files.map((f, i) => `<div><i>${i + 1}</i>${esc(f.text)}<span class="${f.state === 'saved' ? 'yes' : ''}">${f.state}</span></div>`).join('')}</div>`;
export const planRows = (steps: readonly string[]) => `<div class="files">${steps.map((t, i) => `<div><i>${i + 1}</i>${esc(t)}</div>`).join('')}</div>`;

const SHAPES: Record<string, string> = {
  round: '<circle cx="22" cy="12" r="9"/>',
  long: '<rect x="5" y="6" width="34" height="12" rx="3"/>',
  slanted: '<path d="M6 6L36 9 39 18H9z" stroke-linejoin="round"/>',
};
/** The ready shapes. on: the one that a click puts on. */
export const shapeRow = (list: readonly { kind: string; text: string }[], act: Act, on: string | null = null) => `<div class="shp">${list.map((s) => `<button type="button" class="${s.kind === on ? 'on' : ''}" aria-pressed="${s.kind === on}" ${act('shape', s.kind)}><svg viewBox="0 0 44 24" aria-hidden="true">${SHAPES[s.kind]}</svg>${s.text}</button>`).join('')}</div>`;

const mark = (d: string) => `<svg viewBox="0 0 112 64" aria-hidden="true"><path d="${d}" fill="#c3c9d2"/></svg>`;
/** Two marks to paint by, cut through the nose: the outside is at the left. */
export const MARKS = [
  { mark: 'dent', text: 'A dent', svg: mark('M46 0Q40 8 39 14L45 15Q43 32 46 49L40 50Q42 58 47 64H64Q58 54 57 32T64 0z') },
  { mark: 'line', text: 'A line round it', svg: mark('M46 0Q41 7 40 12L45 13V17L39.500 18Q38.500 32 40.500 46L46 47V51L41.500 52Q43 58 47 64H64Q58 54 57 32T64 0z') },
] as const;

/** Where an LED is measured. */
export const LED_FIGURE = `<svg class="fig" viewBox="0 0 244 84" font-size="11" aria-hidden="true"><path d="M150 33H62a18 18 0 0 0 0 36h88z" fill="#f3b24a"/><path d="M150 26h12v50h-12z" fill="#f3b24a"/><path d="M162 43h42M162 59h42" stroke="#c9ced6" stroke-width="2.4"/><g stroke="var(--ink2)" fill="none"><path d="M44 13H162M44 9v8M162 9v8"/><path d="M28 33v36M24 33h8M24 69h8"/><path d="M174 26v50M170 26h8M170 76h8"/></g><g fill="var(--ink)"><text x="103" y="9" text-anchor="middle">long</text><text x="22" y="55" text-anchor="end">wide</text><text x="183" y="80">collar</text><text x="206" y="40">wires</text></g></svg>`;
/** The pocket of a glass, cut through: which size is which. */
export const GLASS_FIGURE = `<svg class="fig" viewBox="-20 0 250 92" font-size="11" aria-hidden="true"><path d="M92 0h16v14h14v18h-14v-8H92zM92 92h16V78h14V60h-14v8H92z" fill="${WALL}"/><path d="M92 26C84 38 84 54 92 66H104C97 54 97 38 104 26z" fill="${GLASS}"/><g stroke="var(--ink2)" fill="none"><path d="M88 46H52M98 25L70 14M128 24v8M125 24h6M125 32h6M128 28h16M108 82v7M122 82v7M108 86h36"/></g><g fill="var(--ink)"><text x="48" y="50" text-anchor="end">glass</text><text x="148" y="32">ledge</text><text x="148" y="90">wall behind it</text><text x="66" y="17" text-anchor="end">room round it</text></g></svg>`;
/** A yellow arrow on the view, from one spot to the other (px). */
export function arrow([x0, y0]: readonly [number, number], [x1, y1]: readonly [number, number]): string {
  const a = Math.atan2(y1 - y0, x1 - x0), at = (d: number, s: number) => `${(x1 + d * Math.cos(a + s)).toFixed(1)} ${(y1 + d * Math.sin(a + s)).toFixed(1)}`, d = `M${x0.toFixed(1)} ${y0.toFixed(1)}L${x1.toFixed(1)} ${y1.toFixed(1)}M${at(-14, 0.55)}L${x1.toFixed(1)} ${y1.toFixed(1)}L${at(-14, -0.55)}`;
  return [['#10151c', 8], ['#ffd27a', 4]].map(([c, w]) => `<path d="${d}" fill="none" stroke="${c}" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round"/>`).join('');
}
