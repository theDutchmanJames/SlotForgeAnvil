// Every sentence of the Glass panel: the ways to make glass, the heads, and one line for each code the
// engine answers with. Sizes come in through `ctx`, in the user's own units.
import { idOf, readPiece } from './geometry/glass.ts';
import type { CarWay, GlassKey, GlassPlan, GlassRow, GlassWarning, GlassWay, GoesPiece, MadeWay, PrintIn, Templates, WarningCode, Why, WhyCode } from './geometry/glass.ts';
import type { Vec3 } from './geometry/types.ts';

/** bad: the glass is not made or does not go in; warn: look at it; note: good to know; ok: fine. */
export type Tone = 'bad' | 'warn' | 'note' | 'ok';
export interface SayButton {
  /** What the panel does (glasspanel.ts, run). */
  act: string;
  text: string;
  /** A link in the sentence, not a button under it. */
  link?: true;
}
export interface Say {
  tone: Tone;
  bold: string;
  text: string;
  buttons?: SayButton[];
  /** The windows it is about. */
  keys?: GlassKey[];
  /** Only a post or a part to move: amber, not red. */
  mild?: true;
}
/** What the sentences need to know of this car. */
export interface WordsAbout {
  /** A size in the user's units. */
  size(mm: number, digits?: number): string;
  /** A window's name, as in the middle of a sentence. */
  name(key: GlassKey): string;
  /** Where a point is, in words. */
  place(at: Vec3): string;
  /** A post's or part's own name. */
  known(id: string): string;
}

export const WAY_NAMES: Record<CarWay, string> = { buck: 'Clear sheet over a buck', flat: 'Flat clear sheet', print: 'Printed clear' };
export const WINDOW_WAY_NAMES: Record<MadeWay, string> = { buck: 'A buck of its own', cabin: 'One glass for the cabin', flat: 'Flat clear sheet', print: 'Printed clear' };
export const GUESS = 'A first guess: nobody has tried it yet.';
const FORGOTTEN: Record<string, string> = { left: 'on the left', right: 'on the right', top: 'in the roof', front: 'at the front', rear: 'at the back' };

const cap = (s: string) => s.slice(0, 1).toUpperCase() + s.slice(1);
export const and = (l: readonly string[]) => (l.length < 2 ? (l[0] ?? '') : `${l.slice(0, -1).join(', ')} and ${l.at(-1)}`);
const plural = (n: number, one: string, more = `${one}s`) => `${n} ${n === 1 ? one : more}`;
/** The windows of these openings, each named once. */
export function namesOf(keys: readonly GlassKey[], ctx: Pick<WordsAbout, 'name'>): string {
  const by = new Map(keys.map((k) => [idOf(k), ctx.name(k)]));
  return and([...new Set(by.values())]);
}
const showAt = (at?: Vec3, keys?: readonly GlassKey[]): SayButton[] => (at ? [{ act: `show|${at.map((v) => v.toFixed(2)).join('|')}`, text: 'Show where', link: true }] : keys?.length ? [{ act: `showkey|${keys[0]}`, text: 'Show where', link: true }] : []);
const showAll = (l: Vec3[]): SayButton[] => (l.length ? [{ act: `show|${l.flat().map((v) => v.toFixed(2)).join('|')}`, text: 'Show where', link: true }] : []);
const num = (v: unknown) => (typeof v === 'number' ? v : NaN);

/** Up to two windows by name, more by number. */
const several = (keys: readonly GlassKey[] | undefined, n: string) => (new Set((keys ?? []).map(idOf)).size > 2 ? `${keys!.length} windows` : `the ${n || 'window'}`);

type Words = (w: GlassWarning, ctx: WordsAbout, names: string) => Omit<Say, 'keys'>;
/** What the engine warns of. Every code has its words (tests/glasspanel.test.cts). */
export const WARNING_WORDS: Record<WarningCode, Words> = {
  solid: () => ({ tone: 'bad', bold: 'The body is still solid', text: 'where the glass goes. Make it hollow first.', buttons: [{ act: 'master', text: 'Go to Master Hollow' }] }),
  'no-hole': (_, __, n) => ({ tone: 'warn', bold: `The ${n || 'window'} has no opening yet.`, text: '', buttons: [{ act: 'windows', text: 'Go to Windows', link: true }] }),
  forgotten: (w) => ({ tone: 'warn', bold: `There is an opening ${FORGOTTEN[String(w.where)] ?? 'in the car'}`, text: 'that is not in your windows. It gets no glass.', buttons: [{ act: 'windows', text: 'Go to Windows', link: true }] }),
  pillar: (w, ctx) => ({ tone: 'warn', bold: `The strip between the ${and((w.keys ?? []).map(ctx.name))} is ${ctx.size(num(w.width), 1)} wide.`, text: 'That is slim to print and to glue on.' }),
  behind: (w, _, n) => ({ tone: 'warn', bold: `Something in the car stands right behind the ${n || 'glass'}.`, text: 'The sheet gets a dent there.', buttons: showAt(w.at) }),
  dent: (w, ctx, n) => ({ tone: 'warn', bold: `${cap(n || 'the glass')}: a dent ${ctx.size(num(w.deep), 1)} deep,`, text: 'where the body hangs into the opening.', buttons: showAt(w.at) }),
  'room-tight': (w, ctx) => ({ tone: 'warn', bold: 'The sheet presses against the body', text: `${w.at ? ctx.place(w.at) : 'somewhere'}. Give it more room.`, buttons: showAt(w.at) }),
  'cut-near': (_, __, n) => ({ tone: 'warn', bold: `The cut runs close under the ${n || 'windows'}.`, text: 'Little is left to glue.' }),
  'cut-moved': (w, ctx) => {
    const [front, rear] = (Array.isArray(w.used) ? w.used : [w.used]).map((v) => ctx.size(num(v), 1));
    return { tone: 'note', bold: w.why === 'body' ? 'That height lies under the body.' : 'That height runs through a window.', text: `Anvil keeps it at ${front}${rear && rear !== front ? ` at the front and ${rear} at the back` : ''}.` };
  },
  'cut-level': (w, ctx) => {
    const spots = (w.spots as Vec3[] | undefined) ?? (w.at ? [w.at] : []);
    return { tone: 'warn', bold: `${spots.length > 1 ? `At ${spots.length} spots` : spots.length ? cap(ctx.place(spots[0]!)) : 'Somewhere'} the sheet lies almost level`, text: 'where you cut. Cut there from above.', buttons: showAll(spots) };
  },
  'thin-sheet': (w, ctx, n) => ({ tone: 'warn', bold: `The sheet gets very thin${n ? ` on the ${n}` : ''}, about ${ctx.size(num(w.thin), 2)}.`, text: 'Take a thicker one.' }),
  steep: (_, __, n) => ({ tone: 'warn', bold: `${n ? `The buck of the ${n}` : 'This buck'} is tall for its width.`, text: 'The sheet may tear or fold.' }),
  former: (w, ctx) => {
    const by = (l: unknown) => (Array.isArray(l) && l.length > 1 ? `${ctx.size(num(l[0]), 0).replace(/ \D+$/, '')} × ${ctx.size(num(l[1]), 0)}` : 'more room');
    return { tone: 'warn', bold: `The buck needs ${by(w.need)}.`, text: `Your vacuum former takes ${by(w.has)}. It is saved all the same.` };
  },
  bed: (w, ctx) => {
    const by = (l: unknown) => (Array.isArray(l) && l.length > 1 ? `${ctx.size(num(l[0]), 0).replace(/ \D+$/, '')} × ${ctx.size(num(l[1]), 0)}` : 'more room');
    return { tone: 'warn', bold: `Too large for one ${w.paper ? 'page' : 'print bed'}: it needs ${by(w.need)}.`, text: w.paper ? 'It gets a page of its own size.' : 'It is saved as a file of its own.' };
  },
  unread: (w) => ({ tone: 'warn', bold: `Anvil could not read the outline of ${plural(w.keys?.length ?? 1, 'window')}.`, text: 'Look at it in Windows.', buttons: [{ act: 'windows', text: 'Go to Windows', link: true }] }),
  'no-edge': (w, _, n) => ({ tone: 'warn', bold: `No edge to glue in places, at ${several(w.keys, n)}.`, text: 'Glue the rest.', buttons: showAt(w.at, w.keys) }),
  'no-air': (w, ctx) => ({ tone: 'warn', bold: `No room for an air hole${w.at ? ` ${ctx.place(w.at)}` : ''}.`, text: 'Drill one before you form.', buttons: showAt(w.at) }),
  'weak-edge': (w, ctx, n) => ({ tone: 'warn', bold: `A narrow edge to glue in places, at ${several(w.keys, n)}.`, text: `Under ${ctx.size(num(w.under), num(w.under) % 1 ? 1 : 0)} wide.`, buttons: showAt(w.at, w.keys) }),
  'gap-wide': (w, ctx) => ({ tone: 'warn', bold: `Gaps up to ${ctx.size(num(w.most), 1)}`, text: 'to the wall. Click a window to make it another way.' }),
  'thin-print': (w, ctx, n) => ({ tone: 'warn', bold: `The glass of the ${n || 'window'} is ${ctx.size(num(w.least), 2)} thick at its thinnest.`, text: `Your printer needs about ${ctx.size(num(w.needs), 2)}.` }),
  touch: (w, ctx) => ({ tone: 'warn', bold: `The ${and([...new Set((w.keys ?? []).map(ctx.name))])} touch each other.`, text: 'Make the edge to glue smaller.' }),
  sheets: (w) => ({ tone: 'note', bold: `Needs ${plural(num(w.count), 'sheet')}`, text: 'on your vacuum former.' }),
};
/** A warning in words. A code nobody knows still says so. */
export function warningWords(w: GlassWarning, ctx: WordsAbout): Say {
  const words = Object.hasOwn(WARNING_WORDS, w.code) ? WARNING_WORDS[w.code as WarningCode] : null;
  if (!words) {
    console.warn('Glass: no words for the warning', w);
    return { tone: 'warn', bold: 'Anvil has a remark about this glass', text: `(${w.code}).`, keys: w.keys };
  }
  return { ...words(w, ctx, namesOf(w.keys ?? [], ctx)), keys: w.keys };
}

/** Why something was not made. */
export const WHY_WORDS: Record<WhyCode, (why: Why, ctx: WordsAbout, name: string) => Omit<Say, 'keys'>> = {
  solid: (_, __, n) => ({ tone: 'bad', bold: `Anvil could not make this ${n ? 'glass' : 'buck'}.`, text: 'The body is still solid where the glass goes. Make it hollow first.', buttons: [{ act: 'master', text: 'Go to Master Hollow' }] }),
  'not-closed': (_, __, n) => ({ tone: 'bad', bold: `Anvil could not make this ${n ? 'glass' : 'buck'}.`, text: 'The body has open edges.', buttons: [{ act: 'repair', text: 'Go to Repair' }] }),
  'no-hole': (_, __, n) => ({ tone: 'warn', bold: `The ${n || 'window'} has no opening yet,`, text: 'so there is nothing to put glass in.', buttons: [{ act: 'windows', text: 'Go to Windows', link: true }] }),
  'no-room': (_, __, n) => n ? ({ tone: 'bad', bold: `There is no room behind the ${n}`, text: 'for its glass. Make it another way: click it in the list.' }) : ({ tone: 'bad', bold: 'The cabin is too low for a buck.', text: 'Try a buck for each window.', buttons: [{ act: 'per|window', text: 'One per window' }] }),
  'too-long': (_, ctx) => ({ tone: 'bad', bold: `The cabin is longer than ${ctx.size(500, 0)}.`, text: 'Is the scale right?', buttons: [{ act: 'scale', text: 'Go to Scale' }] }),
  'no-windows': () => ({ tone: 'note', bold: 'No open windows on this body.', text: '' }),
  kind: () => ({ tone: 'note', bold: 'This glass sits on the outside,', text: 'so it cannot be part of the cabin glass or come from flat sheet.' }),
  curved: (_, __, n) => ({ tone: 'warn', bold: `Flat sheet will not follow the ${n || 'window'}.`, text: 'How will you make it?' }),
  thin: (_, __, n) => ({ tone: 'warn', bold: `The glass of the ${n || 'window'} comes out too thin to print.`, text: 'Make it thicker, or make it another way.' }),
};
export function whyWords(why: Why | null | undefined, ctx: WordsAbout, keys: GlassKey[] = []): Say {
  const words = why && Object.hasOwn(WHY_WORDS, why.code) ? WHY_WORDS[why.code as WhyCode] : null, names = namesOf(keys, ctx);
  if (words) return { ...words(why!, ctx, names), ...(keys.length ? { keys } : {}) };
  console.warn('Glass: no words for the reason', why);
  return { tone: 'bad', bold: `Anvil could not make ${names ? `the glass of the ${names}` : 'this glass'}`, text: why ? `(${why.code}).` : '.', keys };
}
/** The question about a window flat sheet does not follow. */
export const askWords = (keys: GlassKey[], ctx: WordsAbout): Say => ({
  ...WHY_WORDS.curved({ code: 'curved' }, ctx, namesOf(keys, ctx)),
  keys,
  buttons: [{ act: `ways|print|${keys.join('|')}`, text: 'Print it' }, { act: `ways|buck|${keys.join('|')}`, text: 'Own buck' }, { act: `ways|none|${keys.join('|')}`, text: 'Leave open' }],
});
/** curved: windows flat sheet does not follow as they are. */
export const edgeWords = (curved: GlassKey[], ctx: WordsAbout): Say => ({
  tone: 'warn',
  bold: 'Flat sheet lies better on a level edge.',
  text: `Anvil can make one inside, round the windows. The glass then rests all round and mostly sits less deep.${curved.length ? ` Perhaps the ${namesOf(curved, ctx)} can take it too.` : ''} The posts get weaker.`,
  buttons: [{ act: 'edge', text: 'Make a level edge' }, { act: 'uneven', text: 'Leave it' }],
});
export const forcedWords = (keys: GlassKey[], way: 'buck' | 'print', ctx: WordsAbout): Say => ({ tone: 'note', bold: `The glass of the ${namesOf(keys, ctx)} sits on the outside,`, text: `so it gets its own ${way}.`, keys });

/** Does it go in? The worst first. */
export function goesWords(all: readonly GoesPiece[], ctx: WordsAbout): Say[] {
  const pieces = all.filter((p) => !p.missing);
  const out: Say[] = [], cabin = pieces.length === 1 && pieces[0]!.piece === 'cabin', keys = (l: readonly GoesPiece[]) => l.map((p) => readPiece(p.piece).key).filter(Boolean);
  const what = (l: readonly GoesPiece[]) => (cabin || l.every((p) => p.piece === 'cabin') ? 'glass' : `glass of the ${namesOf(keys(l), ctx)}`);
  const no = pieces.filter((p) => p.how === 'no');
  const bottom = no.filter((p) => p.blocker?.kind === 'bottom');
  if (bottom.length) out.push({ tone: 'bad', bold: "The glass can't go in.", text: 'The underside of the body is closed. Open it, and Anvil checks again.', buttons: [{ act: 'shell', text: 'Open it in Shell' }], keys: keys(bottom) });
  const told = new Set<string>();
  for (const p of no) {
    const b = p.blocker, twin = keys([p])[0];
    if (b?.kind === 'bottom') continue;
    if (b?.id) {
      if (told.has(b.id)) continue;
      told.add(b.id);
      const name = ctx.known(b.id);
      out.push({ tone: 'bad', mild: true, bold: `${name} is in the way.`, text: 'Move it, or cut a hole for it in the sheet.', buttons: [{ act: `known|${b.id}`, text: /^post/i.test(name) ? 'Move the post' : 'Go to it' }], keys: keys([p]) });
      continue;
    }
    // (Left and right are one line: the first of the two says where.)
    const pair = twin ? no.filter((q) => q.blocker?.kind !== 'bottom' && !q.blocker?.id && keys([q])[0] && idOf(keys([q])[0]!) === idOf(twin)) : [p];
    if (pair[0] !== p) continue;
    out.push({ tone: 'bad', bold: `The ${what([p])} can't go in:`, text: `the body is in the way${b ? ` ${ctx.place(b.at)}` : ''}${pair.length > 1 ? ', and on the other side' : ''}.`, buttons: b ? showAt(b.at) : [], keys: keys(pair) });
  }
  const bend = pieces.filter((p) => p.how === 'bend'), tilt = pieces.filter((p) => p.how === 'tilt'), straight = pieces.filter((p) => p.how === 'straight');
  const goingIn: SayButton[] = [{ act: 'view|going', text: 'Show me', link: true }];
  if (bend.length) out.push({ tone: 'warn', bold: cabin ? 'Goes in with a little bending.' : `The ${what(bend)} goes in with a little bending.`, text: `The body is ${ctx.size(Math.max(...bend.map((p) => p.bend)), 1)} narrower below the windows.${bend.some((p) => p.alsoTilt) ? ' Tilt it too.' : ''}`, buttons: goingIn, keys: keys(bend) });
  const rest = [...tilt, ...straight], mixed = rest.length < pieces.length;
  if (rest.length === 1) out.push({ tone: 'ok', bold: cabin ? (tilt.length ? 'It goes in,' : 'It goes straight in.') : `The ${what(rest)} goes ${tilt.length ? 'in,' : 'straight in.'}`, text: tilt.length ? 'if you tilt it.' : '' });
  else if (rest.length) out.push({ tone: 'ok', bold: `${mixed ? 'The others' : 'They'} go ${tilt.length ? 'in,' : 'straight in.'}`, text: tilt.length ? 'if you tilt them.' : '' });
  const small = pieces.filter((p) => p.how !== 'no').flatMap((p) => p.small);
  if (small.length) out.push({ tone: 'warn', bold: small.length === 1 ? 'One small thing is in the way' : `${small.length} small things are in the way`, text: `${small.length === 1 ? '' : 'the first '}${ctx.place(small[0]!.at)}. Trim the sheet there.`, buttons: showAt(small[0]!.at) });
  return out;
}

/** "all 6 windows", "4 of the 6 windows. The windscreen and rear window curve too much." */
export function canWords(all: readonly GlassKey[], can: readonly GlassKey[], why: 'curve' | 'other', ctx: WordsAbout): string {
  const not = all.filter((k) => !can.includes(k));
  if (!not.length) return all.length === 1 ? 'its window.' : `all ${all.length} windows.`;
  const n = namesOf(not, ctx), one = new Set(not.map(idOf)).size === 1 && not.length === 1;
  return `${can.length ? `${can.length} of the ${all.length}` : 'none of the'} windows. The ${n} ${why === 'curve' ? `curve${one ? 's' : ''} too much` : `need${one ? 's' : ''} another way`}.`;
}

/** The panel's first sentence: how the windows are made. */
export function headWords(plan: GlassPlan, way: CarWay, per: 'cabin' | 'window', depth: string | null, level = false): { bold: string; text: string } {
  const all = Object.values(plan), n = (w: GlassWay | 'ask') => all.filter((p) => p.way === w).length, total = all.length;
  const made = { cabin: n('cabin'), buck: n('buck'), flat: n('flat'), print: n('print') }, open = n('none'), asked = n('ask');
  if (open === total) return { bold: 'All windows stay open.', text: 'Click one to give it glass.' };
  const sits = level ? 'It lies on the level edge inside.' : 'A simple way, but it sits deep.';
  const only = (Object.keys(made) as MadeWay[]).filter((w) => made[w]);
  if (way === 'flat' && asked) return { bold: `${made.flat} of the ${total} windows ${made.flat === 1 ? 'bends' : 'bend'} from flat sheet.`, text: sits };
  if (only.length > 1) {
    // (Bucks and the cabin's glass are one word: from sheet over a buck.)
    const say: Record<MadeWay, string> = { cabin: `${made.cabin} in one glass`, flat: `${made.flat} from flat sheet`, buck: `${made.buck} on ${made.buck === 1 ? 'its' : 'their'} own buck`, print: `${made.print} printed` };
    const list = only.map((w) => say[w]), first = made[only[0]!];
    return { bold: `${list[0]!.replace(/^\d+/, plural(first, 'window'))}, ${and(list.slice(1))}.`, text: open || asked ? `${plural(open + asked, 'window stays', 'windows stay')} open.` : 'Every open window has its glass.' };
  }
  const left = open ? ` ${plural(open, 'window stays', 'windows stay')} open.` : '';
  if (only[0] === 'cabin') return { bold: 'One glass for the whole cabin.', text: `You glue it in from inside.${left}` };
  if (only[0] === 'buck') return { bold: per === 'window' || way !== 'buck' ? `A buck for each window: ${plural(made.buck, 'buck')}.` : `${plural(made.buck, 'buck')}, one for each window.`, text: `You glue each glass in from inside.${left}` };
  if (only[0] === 'print') return { bold: `${plural(made.print, 'piece')}, one for each window.`, text: `${depth ? `They all sit ${depth} back. ` : ''}You glue them in from inside.${left}` };
  return { bold: `All ${plural(made.flat, 'window')} ${made.flat === 1 ? 'bends' : 'bend'} from flat sheet.`, text: `${sits}${left}` };
}

/** What Export saves, for the button and the line over it. */
export function exportWords(n: { cabin: number; buck: number; flat: number; print: number }, templates: 'both' | 'print' | 'paper'): { button: string; hint: string } {
  const flat = plural(n.flat, templates === 'paper' ? 'paper template' : 'template'), kinds = [n.cabin && 'the cabin buck', n.buck && plural(n.buck, 'buck'), n.flat && flat, n.print && plural(n.print, 'printed glass', 'printed glasses')].filter(Boolean) as string[];
  const car = 'The car goes with Export STL.';
  if (kinds.length > 1) return { button: 'Export all glass', hint: `Saves ${and(kinds)}, together. ${car}` };
  if (n.buck) return { button: `Export ${plural(n.buck, 'buck')}`, hint: `Saves ${n.buck === 1 ? 'the buck' : 'the bucks'} only. ${car}` };
  if (n.flat) return { button: `Export ${plural(n.flat, 'template')}`, hint: `Saves the templates only. ${car}` };
  if (n.print) return { button: `Export ${plural(n.print, 'piece')}`, hint: `Saves the glass only. ${car}` };
  return { button: 'Export buck', hint: `Saves the buck only. ${car}` };
}

/** What to do with the files, for one way of making the glass: shown after Export and on the build sheet. */
export interface PrintNote {
  way: CarWay;
  title: string;
  steps: string[];
  /** Nobody has tried this yet. */
  warn?: string;
}
const COUNTED = 'L1 is the first on the left, counted from the front.';
const WHICH = { panel: 'The build sheet, and The pieces in the view, tell which is which.', sheet: 'The picture on this sheet tells which is which.', view: 'The pieces, in the view of Glass, tell which is which.' };
/** n: how many of each are made; which: where one sees which printed glass is which (sheet: the build sheet with its picture, view: that sheet without it). */
export function printNotes(n: Record<MadeWay, number>, templates: Templates, print: PrintIn, which: keyof typeof WHICH = 'panel'): PrintNote[] {
  const out: PrintNote[] = [], bucks = n.cabin + n.buck;
  if (bucks) {
    const it = bucks === 1 ? 'it' : 'them', name = [n.cabin && 'FRONT, L and R on the cabin buck tell which way round its glass goes.', n.buck && `The name on ${n.cabin ? 'each other' : 'each'} buck tells its window: ${COUNTED}`].filter(Boolean).join(' ');
    out.push({
      way: 'buck',
      title: bucks === 1 ? 'The buck' : 'The bucks',
      steps: [
        `Print ${it} solid, in fine layers.`,
        'Fill the layer lines and sand up to grit 1000. Every line left on the buck shows in the glass.',
        `Wipe ${it} with soapy water before you form, so the sheet comes off.`,
        'Let the buck cool before you form the next sheet.',
        `Cut the sheet along the small step. ${name}`,
      ],
      warn: 'Not proven yet: nobody has formed glass over a buck from Anvil. Try one before you count on it.',
    });
  }
  if (n.flat)
    out.push({
      way: 'flat',
      title: n.flat === 1 ? 'The template' : 'The templates',
      steps: [
        ...(templates === 'print' ? [] : ['Print the paper at 100 %, and measure the line on it.']),
        ...(templates === 'both' ? ['Printed or paper: one of the two is enough.'] : []),
        `Cut the sheet round each template. The name on it tells its window: ${COUNTED}`,
        'Bend each piece into its window and glue it in from inside. Superglue can turn clear sheet white.',
      ],
    });
  if (n.print)
    out.push({
      way: 'print',
      title: 'The printed glass',
      steps: [
        print === 'resin' ? 'Print it solid, with the supports on the inside.' : 'Print it solid, with 100 % infill.',
        'Sand it finer and finer, then spray on a thin clear coat. That makes it clear.',
        ...(n.print > 1 ? [`No name is cut into clear glass. ${WHICH[which]}`] : []),
        'Glue it in from inside. Superglue can turn it white.',
      ],
    });
  return out;
}

export const FIRST: { way: CarWay; need: string; print: string; top: string; below: string }[] = [
  { way: 'buck', need: 'a vacuum former: it warms clear sheet and sucks it down over a shape.', print: 'that shape, the buck. Out comes one glass for the whole cabin.', top: 'One glass, inside the cabin', below: 'You print this buck' },
  { way: 'flat', need: 'clear sheet and a sharp knife.', print: 'templates to cut round. You bend each piece into its window.', top: 'Flat pieces, bent into place', below: 'You print these templates' },
  { way: 'print', need: 'a printer, with clear resin or clear filament.', print: 'the glass itself, one piece for each window. A thin rim round it stays visible.', top: 'Glass pieces, set into the windows', below: 'You print these pieces' },
];
/** A row's name for one window of a pair, on the car. */
export const oneName = (row: GlassRow) => row.name.replace(/windows$/, 'window');
