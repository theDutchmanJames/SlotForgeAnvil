// Build sheet: a standalone HTML page with the recipe and the current mesh,
// to keep with the print or print out. Everything from the project is escaped;
// no STL is embedded.
import { MATERIALS, fmtLen, STEP_NAMES } from './project.ts';
import { stepName } from './editor-operations.ts';
import type { Project } from './project.ts';
import type { Bounds } from './geometry/bounds.ts';
import { glassOpenings, idOf, sideOf } from './geometry/glass.ts';
import type { GlassKey, GlassWay } from './geometry/glass.ts';
import { windowState } from './geometry/windows.ts';
import type { WindowState, WindowsParams } from './geometry/windows.ts';
import { filled } from './geometry/lamplist.ts';
import type { LampsInfo, LampsParams, StepLamp } from './geometry/trace.ts';
import type { Vec2 } from './geometry/types.ts';
import type { PrintNote } from './glasswords.ts';

/** The built mesh's numbers, as the build sheet and the editor tools read them. */
export interface BuildStats {
  triangles: number;
  bounds: Bounds;
  openEdges: number;
  faultyEdges: number;
  /** Set when the mesh is closed. */
  volume?: number;
}
/** How one step went in a build. */
export interface StepOutcome {
  id: string;
  state: string;
  error?: string;
  info?: { warnings?: string[]; [key: string]: unknown };
}
/** A build of the project, as the build sheet and the editor tools read it. */
export interface BuildResult {
  stats: BuildStats;
  results: StepOutcome[];
}

/** The glass of one window, on one side. */
export interface GlassLine {
  key: GlassKey;
  way: GlassWay | 'ask';
  /** mm: the clear sheet before it is formed, or the printed glass. Null: not known here. */
  thick: number | null;
  /** The name cut into its buck or template. */
  label: string;
  /** False: Anvil could not make it. Left out: it is not made yet. */
  made?: boolean;
}
/** The car's glass as the Glass panel knows it (glasspanel.ts, sheet). */
export interface GlassOnSheet {
  lines: GlassLine[];
  /** Printed clear glass as it lies in each file, seen from above: these pieces have no name on them. */
  beds: { size: Vec2; at: { label: string; at: Vec2; shape: Vec2[] }[] }[];
  notes: PrintNote[];
}

export const escapeHTML = (value: unknown) => String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' } as Record<string, string>)[c]!);

const WINDOW_WORDS: Record<WindowState, string> = { open: 'Open', recess: 'Painted, in a shallow dent', fill: 'Closed, to paint', solid: 'Left as it is' };
const GLASS_WORDS: Record<GlassWay | 'ask', string> = { cabin: 'Clear sheet, one glass for the cabin', buck: 'Clear sheet over its own buck', flat: 'Flat clear sheet', print: 'Printed clear', none: 'No glass', ask: 'Not chosen yet' };
const LAMP_WORDS: Record<StepLamp['make'], string> = { glass: 'Clear glass', glassled: 'Clear glass with an LED behind it', led: 'LED, no glass', glow: 'LED behind a thin wall that glows', lens: 'Bought lens', dent: 'Painted, in a shallow dent', line: 'Painted, with a thin line round it' };
const sideWords = (l: readonly string[]) => (l.includes('L') && l.includes('R') ? ', left and right' : l.includes('L') ? ', left' : l.includes('R') ? ', right' : '');

/** The windows, their glass, and the lamps with their LEDs: what else belongs to this car. Empty when it has none of it. */
function windowsAndLamps(project: Project, result: BuildResult, glass: GlassOnSheet | null, len: (v: number) => string): string {
  const esc = escapeHTML, on = project.steps.filter((s) => s.enabled), out: string[] = [], c = project.glass ?? {};
  const table = (heads: string[], rows: string[][]) => `<table class="few"><thead><tr>${heads.map((h) => `<th>${h}</th>`).join('')}</tr></thead><tbody>${rows.map((r) => `<tr>${r.map((x) => `<td>${esc(x)}</td>`).join('')}</tr>`).join('')}</tbody></table>`;
  const step = on.findLast((s) => s.type === 'windows')?.params as unknown as WindowsParams | undefined;
  if (step?.windows?.length) {
    const { openings } = glassOpenings(step);
    const lines = glass?.lines ?? openings.map((o): GlassLine => ({ key: o.key, way: 'ask', label: o.label, thick: null }));
    const rows = step.windows.flatMap((w) => {
      const state = windowState(w), of = state === 'open' ? lines.filter((l) => idOf(l.key) === w.id) : [];
      const mean = w.points.reduce((s, q) => s + q[1], 0) / Math.max(1, w.points.length), sides = w.mirror ? ['L', 'R'] : Math.abs(mean) < 1 ? [] : [mean < 0 ? 'L' : 'R'];
      if (!of.length || c.off) return [[`${w.name}${sideWords(sides)}`, WINDOW_WORDS[state] ?? WINDOW_WORDS.open, state === 'open' ? 'No glass' : '', '', '']];
      // Left and right in one row, unless their glass is not the same.
      const by = new Map<string, GlassLine[]>();
      for (const l of of) {
        const k = JSON.stringify([l.way, l.thick, l.made]);
        by.set(k, [...(by.get(k) ?? []), l]);
      }
      return [...by.values()].map((l) => {
        const { way, thick, made } = l[0]!, has = way !== 'none' && way !== 'ask';
        return [`${w.name}${sideWords(l.map((x) => sideOf(x.key)))}`, WINDOW_WORDS.open, `${GLASS_WORDS[way]}${!has || made ? '' : made === false ? '. Not made: see Glass' : '. Not made yet: see Glass'}`, has && thick ? len(thick) : '', has && way !== 'cabin' ? l.map((x) => x.label).join(', ') : ''];
      });
    });
    // (One buck for the cabin names no window.)
    const named = rows.some((r) => r[4]);
    out.push(`<h2>Windows and glass</h2>${c.off ? '<p>No glass on this car.</p>' : ''}${table(['Window', 'It is', 'Glass', 'Thick', ...(named ? ['Name'] : [])], named ? rows : rows.map((r) => r.slice(0, 4)))}`);
    const ways = new Set(lines.map((l) => l.way)), own = [ways.has('buck') && 'buck', ways.has('flat') && 'template'].filter(Boolean).join(' and ');
    const said = [
      ways.has('cabin') && 'The buck for the cabin has FRONT, L and R cut into it.',
      own && `The name is on each ${own}.`,
      ways.has('print') && `Printed clear glass has no name on it${glass?.beds.length ? ': the picture shows which is which' : ''}.`,
      rows.some((r) => /^[LR]\d/.test(r[4]!)) && 'L1 is the first on the left, counted from the front.',
      (ways.has('cabin') || ways.has('buck')) && 'The sheet gets thinner where it is formed.',
    ].filter(Boolean);
    if (!c.off && said.length) out.push(`<p>${said.join(' ')}</p>`);
    for (const [i, bed] of (c.off ? [] : (glass?.beds ?? [])).entries()) {
      // The bed's middle is 0, 0; its far side is at the top, as one looks down on it.
      const [w, h] = bed.size, high = Math.max(2.5, Math.min(w, h) / 22);
      out.push(`<figure><svg viewBox="${-w / 2} ${-h / 2} ${w} ${h}" style="width:min(100%,${Math.round(Math.min(420, w * 3))}px)"><rect x="${-w / 2}" y="${-h / 2}" width="${w}" height="${h}" fill="#f4f6f8" stroke="#ccd3da" stroke-width="${high / 8}"/>${bed.at.map((x) => `<path d="M${x.shape.map((q) => `${q[0].toFixed(1)} ${(-q[1]).toFixed(1)}`).join('L')}Z" fill="#d5e8fb" stroke="#5b9bd5" stroke-width="${(high / 8).toFixed(2)}"/><text x="${x.at[0].toFixed(2)}" y="${(-x.at[1]).toFixed(2)}" font-size="${high.toFixed(2)}" text-anchor="middle" dominant-baseline="middle">${esc(x.label)}</text>`).join('')}</svg><figcaption>The printed glass${(glass?.beds.length ?? 0) > 1 ? `, file ${i + 1}` : ''} as it lies on the printer, seen from above.</figcaption></figure>`);
    }
    if (!c.off) for (const n of glass?.notes ?? []) out.push(`<h3>${esc(n.title)}</h3><ul>${n.steps.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>${n.warn ? `<p class="warn">${esc(n.warn)}</p>` : ''}`);
  }
  const lit = on.findLast((s) => s.type === 'lamps'), lamps = (lit?.params as unknown as LampsParams | undefined)?.lamps ?? [];
  if (lamps.length) {
    const info = result.results.find((r) => r.id === lit!.id)?.info as unknown as LampsInfo | undefined, mm = (v: number) => `${Number(v.toFixed(2))} mm`, count = new Map<string, number>();
    const rows = lamps.map((l) => {
      const told = info?.lamps?.find((x) => x.id === l.id), fills = !!told && filled(told), made = !told || told.made || fills, led = l.led && (l.make === 'glassled' || l.make === 'led' || l.make === 'glow') ? l.led : null;
      const size = led ? `${mm(led.d)}, ${mm(led.length)} long, collar ${mm(led.collar)}` : '';
      if (led && made) count.set(size, (count.get(size) ?? 0) + 1);
      return [l.name, `${LAMP_WORDS[l.make] ?? l.make}${l.make === 'lens' && l.lens ? `, ${mm(l.lens)}` : ''}${fills ? ', fills the hole that is there' : made ? '' : '. Not made: see Lamps'}`, size];
    });
    out.push(`<h2>Lamps and LEDs</h2>${table(['Lamp', 'It is', 'LED'], rows)}`);
    if (count.size) out.push(`<p>LEDs you need: ${[...count].map(([size, n]) => `${n} × ${esc(size)}`).join('; ')}. Measure yours first: makers differ.</p>`);
  }
  return out.join('\n');
}

/** glass: what the Glass panel knows; none: the sheet tells what the project says by itself. */
export function buildSheet(project: Project, result: BuildResult, now = new Date(), glass: GlassOnSheet | null = null) {
  const esc = escapeHTML,
    stats = result.stats,
    units = project.units;
  const len = (v: number) => fmtLen(v, units);
  const material = MATERIALS[project.print?.material];
  const mass =
    stats.openEdges === 0 && stats.faultyEdges === 0 && Number.isFinite(stats.volume) && stats.volume! > 0 && material
      ? `${((stats.volume! / 1000) * material.density).toFixed(2)} g (estimated from the mesh volume)`
      : 'Not available: needs a closed mesh and a known material';
  const states = new Map(result.results.map((r) => [r.id, r]));
  const c = project.chassis;
  const rows = project.steps
    .map((s, i) => {
      const r = states.get(s.id);
      return `<tr><td>${i + 2}</td><td>${esc(stepName(s))}<small>${esc(STEP_NAMES[s.type] || s.type)}</small></td><td>${esc(s.enabled ? (r?.state ?? 'not built') : 'off')}</td><td>${esc(s.editor?.notes || '')}${r?.error ? `<p class="bad">${esc(r.error)}</p>` : ''}${(r?.info?.warnings ?? []).map((w) => `<p class="warn">${esc(w)}</p>`).join('')}<details><summary>Settings (mm unless stated)</summary><pre>${esc(JSON.stringify(s.params, null, 2))}</pre></details></td></tr>`;
    })
    .join('');
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${esc(project.name)}: Anvil build sheet</title>
<style>body{font:15px/1.5 system-ui,sans-serif;max-width:1100px;margin:32px auto;padding:0 20px;color:#20262c;background:#fff}table{width:100%;border-collapse:collapse}figure{margin:12px 0}figcaption{color:#555;font-size:13px}h3{margin-bottom:0}ul{margin-top:4px}.few td,.few th{padding:6px 10px}th,td{text-align:left;vertical-align:top;padding:10px;border:1px solid #ccd3da}small{display:block;color:#555}pre{white-space:pre-wrap;overflow-wrap:anywhere}h1{margin-bottom:0}.bad{color:#b3261e}.warn{color:#8a5a00}@media print{details>pre{display:block}tr{break-inside:avoid}body{margin:0}}</style></head>
<body><h1>${esc(project.name)}</h1><p>SlotForge Anvil build sheet · ${esc(now.toISOString())}</p><p>Source: ${esc(project.source.fileName)}. Units: ${esc(units)}.</p>
<h2>Body and print</h2><p>Length × width × height: ${stats.bounds.size.map(len).map(esc).join(' × ')}<br>Material: ${esc(material?.name ?? project.print?.material ?? 'unknown')} · Process: ${esc(project.print?.process ?? 'unknown')}<br>${project.print?.bed ? `Printer bed: ${esc(project.print.bed.join(' × '))} mm<br>` : ''}File: ${esc((project.print?.format ?? 'stl').toUpperCase())}, placed ${esc(project.print?.place === 'roofdown' ? 'roof down' : project.print?.place === 'opendown' ? 'open side down' : 'as modelled')}<br>Printed weight: ${esc(mass)}<br>Mesh: ${esc(stats.triangles)} triangles · ${esc(stats.openEdges)} open edges · ${esc(stats.faultyEdges)} faulty edges.</p>
<p>The weight leaves out separately exported parts, lamp glass, bucks, LEDs, hardware, paint and glazing; overlapping pieces can make it too high. This sheet records the mesh and the recipe. It does not check wall thickness, chassis clearance or fit: run Final check and look in the slicer before printing.</p>
${windowsAndLamps(project, result, glass, len)}
<h2>Chassis</h2><p>${c ? `${c.name ? `${esc(c.name)} · ` : ''}Wheelbase ${esc(len(c.wheelbase))} · front axle at X ${esc(len(c.frontX))} · deck ${esc(len(c.deck))} · ground clearance ${esc(len(c.clearance))}` : 'No chassis set up.'}</p>
<h2>Steps</h2><table><thead><tr><th>#</th><th>Step</th><th>State</th><th>Notes and settings</th></tr></thead><tbody><tr><td>1</td><td>Import<small>${esc(project.source.fileName)}</small></td><td>ok</td><td></td></tr>${rows}</tbody></table></body></html>`;
}
