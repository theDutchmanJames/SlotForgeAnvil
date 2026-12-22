// Home: where Anvil opens, laid out as SlotForge Frame's Home, in one column:
// Continue with the body you were last on, the ways to start a new one, your
// bodies, and this device at the foot.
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
const megabytes = (bytes: number) => (bytes >= 1e9 ? `${(bytes / 1e9).toFixed(1)} GB` : bytes >= 1e6 ? `${(bytes / 1e6).toFixed(bytes >= 1e7 ? 0 : 1)} MB` : `${Math.max(1, Math.round(bytes / 1e3))} kB`);
const mm = (v: number) => (Math.round(v * 10) / 10).toFixed(1);

// What a body is: its steps, the chassis it is on, its shell.
function chips(b: BodyListing) {
  return [
    plural(b.steps ?? 0, 'step'),
    b.chassis ? `On ${b.chassis}` : '',
    b.wall ? `Shell ${mm(b.wall)} mm` : '',
  ].filter(Boolean);
}
// Its numbers, as far as they are known.
function stats(b: BodyListing) {
  return [
    [b.length, 'length mm'],
    [b.width, 'width mm'],
    [b.wheelbase, 'wheelbase mm'],
  ]
    .filter(([v]) => v)
    .map(([v, label]) => [mm(v as number), label as string])
    .concat(b.posts ? [[String(b.posts), b.posts === 1 ? 'post' : 'posts']] : []);
}

const picture = (b: BodyListing) =>
  b.thumb ? `<img src="${esc(b.thumb)}" alt="">` : `<span class="home-nopic">${icon('file')}<small>A picture appears once you work on it</small></span>`;

// Continue: the body you were last on, first and large.
function carry(b: BodyListing) {
  const nums = stats(b);
  return `<section aria-labelledby="home-continue">
  <span class="eyebrow" id="home-continue">Continue · Carry on where you left off</span>
  <div class="carry">
    <button type="button" class="carry-pic" data-home="open" data-id="${esc(b.id)}" title="Carry on with ${esc(b.name)}">${picture(b)}</button>
    <div class="carry-body">
      <span class="eyebrow">Changed ${esc(when(b.saved))} · from <span title="${esc(b.fileName)}">${esc(b.fileName || 'a model')}</span></span>
      <h2 title="${esc(b.name)}">${esc(b.name)}</h2>
      <div class="chips">${chips(b).map((c) => `<span>${esc(c)}</span>`).join('')}</div>
      ${nums.length ? `<div class="stats">${nums.map(([v, label]) => `<div><b>${v}</b><span>${label}</span></div>`).join('')}</div>` : ''}
      <div class="row">
        <button type="button" class="btn primary" data-home="open" data-id="${esc(b.id)}">${icon('hammer')}Open in the workshop</button>
        <button type="button" class="btn" data-home="file" data-id="${esc(b.id)}" title="Save as a project file (.anvil), to keep or to move to another computer">${icon('save')}Save project…</button>
        <button type="button" class="btn" data-home="export" data-id="${esc(b.id)}" title="Opens the body and exports it as an STL once it is built">${icon('export')}Export STL</button>
      </div>
    </div>
  </div>
</section>`;
}

// One of the ways to start, as Frame's cards.
const way = (act: string, glyph: string, title: string, line: string, rec = '') =>
  `<button type="button" class="way${rec ? ' big' : ''}" data-home="${act}"><span class="i">${icon(glyph)}</span>${rec ? `<span class="rec">${rec}</span>` : ''}<b>${title}</b><small>${line}</small></button>`;

function bodyCard(b: BodyListing) {
  return `<article class="dc home-body" data-id="${esc(b.id)}">
  <button type="button" class="dc-pic" data-home="open" data-id="${esc(b.id)}" title="Carry on with ${esc(b.name)}">${picture(b)}</button>
  <div class="dc-body">
    <span class="eyebrow" title="${esc(b.fileName)}">From ${esc(b.fileName || 'a model')}</span>
    <b title="${esc(b.name)}">${esc(b.name)}</b>
    <div class="dc-meta"><span>${esc(chips(b).join(' · '))}</span><span>${esc(when(b.saved))}</span></div>
  </div>
  <div class="dc-foot">
    <button type="button" class="btn sm icon ghost" data-home="file" data-id="${esc(b.id)}" title="Save as a project file (.anvil), to keep or to move to another computer">${icon('save')}</button>
    <button type="button" class="btn sm icon ghost" data-home="copy" data-id="${esc(b.id)}" title="Make a copy, to try something else on it">${icon('copy')}</button>
    <button type="button" class="btn sm icon ghost" data-home="remove" data-id="${esc(b.id)}" title="Remove from this device">${icon('trash')}</button>
    <span class="home-sp"></span>
    <button type="button" class="btn sm primary" data-home="open" data-id="${esc(b.id)}">Open</button>
  </div>
</article>`;
}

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
  const last = [...bodies].sort((a, b) => (b.opened ?? b.saved) - (a.opened ?? a.saved))[0];
  // The list leaves out the body under Continue, unless you are looking for one.
  const rest = q ? bodies.filter((b) => `${b.name} ${b.fileName} ${b.chassis ?? ''}`.toLowerCase().includes(q)) : bodies.filter((b) => b !== last);
  const total = bodies.reduce((n, b) => n + (b.size ?? 0), 0);
  const device = bodies.length
    ? `${plural(bodies.length, 'body', 'bodies')}${storage?.usage && storage.quota ? ` · ${megabytes(storage.usage)} of ${megabytes(storage.quota)} used` : ` · ${megabytes(total)}`}`
    : 'Nothing kept yet';
  return `<div class="home">
${error ? `<p class="home-error">${esc(error)}</p>` : ''}
${last ? carry(last) : ''}
<section aria-labelledby="home-start">
  <span class="eyebrow" id="home-start">Start a new body</span>
  <div class="wrow">
    ${way('guided', 'final', 'Guided setup', 'Pick an STL of a car, and Anvil takes you through it one step at a time: size, chassis, hollow, posts and export. Go back to any step.', bodies.length ? '' : 'First time? Start here')}
    ${way('stl', 'shell', 'From a car model', 'An STL of the whole car, with every tool open to you. Anvil checks it, then you turn it the right way and scale it.')}
    ${way('anvil', 'file', 'From a project file', 'An .anvil file saved with Save project: the model and every step.')}
  </div>
  <div class="home-drop">${icon('export')}Or drop an STL or an .anvil file anywhere on this window.</div>
</section>
<section aria-labelledby="home-bodies">
  <div class="hhead">
    <span class="eyebrow" id="home-bodies">Kept on this device · your bodies</span>
    <span class="home-sp"></span>
    ${bodies.length > 4 ? `<input class="home-search" type="search" data-home-search placeholder="Find a body" aria-label="Find a body" value="${esc(query)}">` : ''}
  </div>
  ${
    rest.length
      ? `<div class="dcards">${rest.map(bodyCard).join('')}</div>`
      : `<p class="hempty">${q ? 'No body matches that.' : bodies.length ? 'Only the body under Continue so far. Every body you work on is kept here.' : 'No bodies yet. Start one above: every body you work on is kept here, so you can carry on with it later.'}</p>`
  }
</section>
<div class="hfoot">
  <span><b>This device</b> · ${esc(device)}</span>
  <span>Bodies stay on this computer; <b>Save project</b> (Ctrl+S) writes a file to keep one or move it.</span>
  <span><button type="button" class="home-link" data-home="guide"><b>Your first body</b> · the guide</button></span>
</div>
</div>`;
}
