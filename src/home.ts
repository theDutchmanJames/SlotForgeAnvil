// Home: where Anvil opens. Carry on with a body kept on this device, open
// another, or start a new one from a car model or a project file.
// Laid out like SlotForge Foundry's Home.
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

const picture = (b: BodyListing, cls = 'home-pic') =>
  `<div class="${cls}">${b.thumb ? `<img src="${esc(b.thumb)}" alt="">` : `<span class="home-nopic">${icon('file')}<small>A picture appears once you work on it</small></span>`}</div>`;

function bodyCard(b: BodyListing) {
  return `<article class="home-body" data-id="${esc(b.id)}">
  <button type="button" class="home-body-open" data-home="open" data-id="${esc(b.id)}" title="Carry on with ${esc(b.name)}">${picture(b)}</button>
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

const tile = (glyph: string, title: string, line: string, button: string) =>
  `<div class="home-tile"><span class="home-tile-ico">${icon(glyph)}</span><div><b>${title}</b><span>${line}</span>${button ? `<div class="home-tile-opts">${button}</div>` : ''}</div></div>`;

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
  const q = query.trim().toLowerCase();
  const shown = q ? bodies.filter((b) => `${b.name} ${b.fileName} ${b.chassis ?? ''}`.toLowerCase().includes(q)) : bodies;
  const last = [...bodies].sort((a, b) => (b.opened ?? b.saved) - (a.opened ?? a.saved))[0];
  const total = bodies.reduce((n, b) => n + (b.size ?? 0), 0);
  return `<div class="home">
<section class="home-main" aria-labelledby="home-bodies">
  <div class="eyebrow">Start a new body</div>
  <div class="home-new">
    ${tile('open', 'From a car model', 'An STL of the whole car. Anvil checks it, then you turn it the right way and scale it.', `<button type="button" class="btn sm" data-home="stl">${icon('open')}Choose an STL…</button>`)}
    ${tile('file', 'From a project file', 'An .anvil file saved with Save project: the model and every step.', `<button type="button" class="btn sm" data-home="anvil">${icon('open')}Open a project…</button>`)}
    ${tile('export', 'Or drop it here', 'Drag an STL or an .anvil file from your folders onto this window.', '')}
  </div>
  <div class="home-head home-gap">
    <div><div class="eyebrow">Kept on this device</div><h1 id="home-bodies">Your bodies</h1></div>
    <span class="home-sp"></span>
    ${bodies.length > 4 ? `<input class="home-search" type="search" data-home-search placeholder="Find a body" aria-label="Find a body" value="${esc(query)}">` : ''}
  </div>
  ${error ? `<p class="home-error">${esc(error)}</p>` : ''}
  <div class="home-bodies">${
    shown.length
      ? shown.map(bodyCard).join('')
      : `<p class="home-empty">${bodies.length ? 'No body matches that.' : 'No bodies yet. Start one above: every body you work on is kept here, so you can carry on with it later.'}</p>`
  }</div>
</section>
<aside class="home-side" aria-label="Carry on">
  ${
    last
      ? `<section class="home-card home-last">
    <h2 class="eyebrow">Carry on where you left off</h2>
    <button type="button" class="home-last-pic" data-home="open" data-id="${esc(last.id)}" title="Carry on with ${esc(last.name)}">${picture(last, 'home-pic big')}</button>
    <b>${esc(last.name)}</b><small>${esc(plural(last.steps ?? 0, 'step'))} · changed ${esc(when(last.saved))}</small>
    <button type="button" class="btn primary home-wide" data-home="open" data-id="${esc(last.id)}">Continue</button>
  </section>`
      : ''
  }
  <section class="home-tip">
    <h2 class="eyebrow">First time?</h2>
    <p><b>Your first body</b> walks you through it: open a car, scale it, make it a light shell, fit it over your chassis and export it to print.</p>
    <button type="button" class="btn sm" data-home="guide">Read the guide</button>
  </section>
  <section class="home-card">
    <h2 class="eyebrow">This device</h2>
    <p>${bodies.length ? `${plural(bodies.length, 'body', 'bodies')} · ${megabytes(total)}` : 'Nothing kept yet'}${storage ? ` · ${megabytes(storage.usage!)} of ${megabytes(storage.quota!)} used` : ''}</p>
    <p class="home-note">Bodies here stay on this computer only. <b>Save project</b> (Ctrl+S) writes a file to keep a copy or move a body to another computer.</p>
  </section>
</aside>
</div>`;
}
