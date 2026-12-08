// Home: where Anvil opens. Two faces, as SlotForge Livery's welcome page:
// the first time, a page that says what Anvil does and where to start; coming
// back, the body you were last on, big, with the others below. Dressed in the
// SlotForge broadcast look (Timing, Paddock): a banner with a glow and pit-lane
// stripes, numbers in mono tiles, condensed italic headings.
// (its styles, home.css, come in through main.js)

import type { BodyListing } from './project.ts';

const esc = (s: unknown) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' } as Record<string, string>)[c]);
const icon = (id: string) => `<svg class="ico"><use href="#i-${id}"/></svg>`;
// "1 step", "3 steps"; a word with its own plural gives it ("2 bodies").
const plural = (n: number, word: string, many = `${word}s`) => `${n} ${n === 1 ? word : many}`;

// When a body was last changed, in words.
export function when(ms: number | null | undefined, now = Date.now()) {
  if (!ms) return '';
  const min = Math.floor((now - ms) / 60000);
  if (min < 1) return 'just now';
  if (min < 60) return `${min} min ago`;
  const h = Math.floor(min / 60);
  const today = new Date(now).toDateString() === new Date(ms).toDateString();
  if (today) return `${h} h ago`;
  const days = Math.round((new Date(now).setHours(0, 0, 0, 0) - new Date(ms).setHours(0, 0, 0, 0)) / 86400000);
  if (days <= 1) return 'yesterday';
  if (days < 30) return `${days} days ago`;
  return new Date(ms).toLocaleDateString();
}
const megabytes = (bytes: number) => (bytes >= 1e6 ? `${(bytes / 1e6).toFixed(bytes >= 1e7 ? 0 : 1)} MB` : `${Math.max(1, Math.round(bytes / 1e3))} kB`);

function facts(b: BodyListing) {
  return [
    plural(b.steps ?? 0, 'step'),
    b.length ? `${Math.round(b.length)} mm long` : '',
    b.chassis ? `On ${b.chassis}` : '',
    megabytes(b.size ?? 0),
  ].filter(Boolean);
}

// A car body as Anvil makes it: the outside, the wall inside it, and the
// chassis below as a ghost. Drawn in the theme's colours.
const CAR = `<svg class="home-car" viewBox="0 0 420 150" aria-hidden="true">
  <path class="home-car-chassis" d="M58 118h300M70 112h276" />
  <circle class="home-car-wheel" cx="96" cy="112" r="20" /><circle class="home-car-wheel" cx="316" cy="112" r="20" />
  <circle class="home-car-hub" cx="96" cy="112" r="7" /><circle class="home-car-hub" cx="316" cy="112" r="7" />
  <path class="home-car-shell" d="M20 104 26 84Q34 72 70 68L128 62Q158 34 206 30L262 30Q292 32 316 58L366 64Q392 68 396 88L398 104H346A30 30 0 0 0 286 104H126A30 30 0 0 0 66 104Z" />
  <path class="home-car-wall" d="M30 99 35 86Q42 78 72 74L132 68Q160 42 207 37L260 37Q286 39 307 63L362 70Q384 73 388 90L389 99" />
  <path class="home-car-glass" d="M146 62Q168 42 206 40L252 40Q274 42 292 60Z" />
</svg>`;

const picture = (b: BodyListing, cls = 'home-pic') =>
  `<div class="${cls}">${b.thumb ? `<img src="${esc(b.thumb)}" alt="">` : `<span class="home-nopic">${icon('file')}<small>A picture appears once you work on it</small></span>`}</div>`;

function bodyCard(b: BodyListing, n: number) {
  return `<article class="home-body" data-id="${esc(b.id)}">
  <button type="button" class="home-body-open" data-home="open" data-id="${esc(b.id)}" title="Carry on with ${esc(b.name)}">${picture(b)}<span class="home-no">${String(n).padStart(2, '0')}</span></button>
  <div class="home-body-text">
    <div class="eyebrow" title="${esc(b.fileName)}">From ${esc(b.fileName || 'a model')}</div>
    <h3 title="${esc(b.name)}">${esc(b.name)}</h3>
    <div class="home-chips">${facts(b).map((f) => `<span>${esc(f)}</span>`).join('')}</div>
  </div>
  <div class="home-body-foot">
    <small>Changed ${esc(when(b.saved))}</small>
    <span class="home-sp"></span>
    <button type="button" class="btn sm icon ghost" data-home="file" data-id="${esc(b.id)}" title="Save as a project file (.anvil), to keep or to move to another computer">${icon('save')}</button>
    <button type="button" class="btn sm icon ghost" data-home="copy" data-id="${esc(b.id)}" title="Make a copy, to try something else on it">${icon('copy')}</button>
    <button type="button" class="btn sm icon ghost" data-home="remove" data-id="${esc(b.id)}" title="Remove from this device">${icon('trash')}</button>
    <button type="button" class="btn sm primary" data-home="open" data-id="${esc(b.id)}">Open</button>
  </div>
</article>`;
}

// The drop zone: where a car model or project file can land.
const drop = (big: boolean) => `<div class="home-drop${big ? ' big' : ''}">
  ${big ? CAR : `<span class="home-drop-ico">${icon('export')}</span>`}
  <b>Drop a car model here</b>
  <span class="home-drop-kinds"><code>STL</code><code>.anvil</code></span>
  ${big ? '<span class="home-drop-hint">The whole car, as a model. Anvil checks it, then you turn it the right way and scale it.</span>' : ''}
</div>`;

const STEPS: [string, string][] = [
  ['Open', 'A car model, checked and repaired'],
  ['Scale', 'To 1:32, 1:24 or your own size'],
  ['Shell', 'A light body with an even wall'],
  ['Fit', 'Over your chassis, posts and all'],
  ['Print', 'Exported, ready for the printer'],
];
const howItGoes = () => `<section class="home-how" aria-label="How it goes">
  <div class="eyebrow">How it goes</div>
  <ol>${STEPS.map(([t, line], i) => `<li><span class="home-how-n">${String(i + 1).padStart(2, '0')}</span><b>${t}</b><span>${line}</span></li>`).join('')}</ol>
</section>`;

const stat = (label: string, value: string, line: string) => `<div class="home-stat"><span class="eyebrow">${label}</span><b>${value}</b><small>${line}</small></div>`;

/** What Home shows. */
export interface HomeState {
  bodies?: BodyListing[];
  query?: string;
  error?: string;
  /** How much of this device's storage is used, if the browser says. */
  storage?: StorageEstimate | null;
}

// bodies: the light records from listLocal(), last changed first.
export function renderHome({ bodies = [], query = '', error = '', storage = null }: HomeState) {
  const failed = error ? `<p class="home-error">${esc(error)}</p>` : '';
  const starts = `<button type="button" class="btn primary" data-home="stl">${icon('open')}Open a car model</button>
      <button type="button" class="btn" data-home="anvil">${icon('file')}Open a project</button>`;

  // The first time: what Anvil is for, and where to start.
  if (!bodies.length)
    return `<div class="home first">
<section class="home-hero" aria-labelledby="home-title">
  <div class="home-hero-text">
    <div class="eyebrow home-kicker">From scale model to slotcar body</div>
    <h1 id="home-title">Hammer it<br>into shape.</h1>
    <p>Start from a model of the whole car: Anvil turns it into a light, printable body with an even wall, fitted over your own chassis.</p>
    <div class="home-actions">${starts}<button type="button" class="btn ghost" data-home="guide">${icon('checklist')}Read the guide</button></div>
  </div>
  ${drop(true)}
</section>
${failed}
${howItGoes()}
<p class="home-foot">No bodies yet. Every body you work on is kept here, so you can carry on with it later. Everything stays on this computer: no account is needed.</p>
</div>`;

  // Coming back: the last body big, the numbers, then all of them.
  const q = query.trim().toLowerCase();
  const shown = q ? bodies.filter((b) => `${b.name} ${b.fileName} ${b.chassis ?? ''}`.toLowerCase().includes(q)) : bodies;
  const last = [...bodies].sort((a, b) => (b.opened ?? b.saved) - (a.opened ?? a.saved))[0]!;
  const total = bodies.reduce((n, b) => n + (b.size ?? 0), 0);
  const steps = bodies.reduce((n, b) => n + (b.steps ?? 0), 0);
  const fitted = bodies.filter((b) => b.chassis).length;
  const used = storage?.usage && storage.quota ? Math.min(100, (100 * storage.usage) / storage.quota) : null;
  return `<div class="home back">
<section class="home-hero" aria-labelledby="home-title">
  <div class="home-hero-text">
    <div class="eyebrow home-kicker">Welcome back</div>
    <h1 id="home-title">Back at the anvil</h1>
  </div>
  <div class="home-actions">${starts}</div>
  <div class="home-stats">
    ${stat('On this device', plural(bodies.length, 'body', 'bodies'), megabytes(total))}
    ${stat('Steps taken', String(steps), 'across all of them')}
    ${stat('On a chassis', String(fitted), fitted === 1 ? 'body fitted' : 'bodies fitted')}
    ${stat('Storage', used == null ? '—' : `${used < 1 ? '<1' : Math.round(used)}%`, used == null ? 'not known here' : `${megabytes(storage!.usage!)} of ${megabytes(storage!.quota!)}`)}
  </div>
</section>
${failed}
<div class="home-bench">
  <section class="home-last" aria-label="Carry on where you left off">
    <button type="button" class="home-last-pic" data-home="open" data-id="${esc(last.id)}" title="Carry on with ${esc(last.name)}">${picture(last, 'home-pic big')}<span class="home-live">On the anvil</span></button>
    <div class="home-last-text">
      <div class="eyebrow">Carry on where you left off</div>
      <h2 title="${esc(last.name)}">${esc(last.name)}</h2>
      <small>From ${esc(last.fileName || 'a model')} · changed ${esc(when(last.saved))}</small>
      <div class="home-chips">${facts(last).map((f) => `<span>${esc(f)}</span>`).join('')}</div>
    </div>
    <button type="button" class="btn primary home-go" data-home="open" data-id="${esc(last.id)}">Continue</button>
  </section>
  <aside class="home-side" aria-label="Start another">
    ${drop(false)}
    <section class="home-tip">
      <div class="eyebrow">New to Anvil?</div>
      <p><b>Your first body</b> walks you through it: open a car, scale it, make it a light shell, fit it over your chassis and print it.</p>
      <button type="button" class="btn sm" data-home="guide">Read the guide</button>
    </section>
  </aside>
</div>
<section class="home-list" aria-labelledby="home-bodies">
  <div class="home-head">
    <h2 id="home-bodies">Your bodies</h2><span class="home-count">${bodies.length}</span>
    <span class="home-sp"></span>
    ${bodies.length > 4 ? `<input class="home-search" type="search" data-home-search placeholder="Find a body" aria-label="Find a body" value="${esc(query)}">` : ''}
  </div>
  <div class="home-bodies">${
    shown.length ? shown.map((b) => bodyCard(b, bodies.indexOf(b) + 1)).join('') : '<p class="home-empty">No body matches that.</p>'
  }</div>
  <p class="home-foot">Bodies here stay on this computer only. <b>Save project</b> (Ctrl+S) writes a file to keep a copy or move a body to another computer.</p>
</section>
</div>`;
}
