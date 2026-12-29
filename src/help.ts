// Help & Guides, as in SlotForge Timing: a start page, topics grouped by Anvil's menus, search, and an
// article for every tool; and the Help drawer at the right, with the article for the tool in use.
// The articles themselves are in src/help/, one file per menu.
import './help.css';
import START from './help/start.ts';
import REPAIR from './help/repair.ts';
import SCALE from './help/scale.ts';
import CHASSIS from './help/chassis.ts';
import SHELL from './help/shell.ts';
import SHAPE from './help/shape.ts';
import WINDOWS from './help/windows.ts';
import POSTS from './help/posts.ts';
import GLASS from './help/glass.ts';
import type { HelpArticle } from './help/start.ts';

/** A menu's articles, with its title in the list and the line on its tile. */
export interface HelpGroup {
  id: string;
  title: string;
  words: string;
  topics: HelpArticle[];
}
/** An article, with the group it is in. */
export type HelpTopic = HelpArticle & { group: HelpGroup };
export interface HelpOptions {
  openTool?: (tool: string) => void;
  done?: () => boolean[] | null;
  toolName?: (tool: string) => string;
  top?: () => number;
}
export type Help = ReturnType<typeof createHelp>;

// Each group: its id, its title in the list, a line for its tile on the start page, and its articles.
// An article: { id, title, note (the "In plain words" line), body (HTML), tool (the panel it opens),
// words (extra search words), related (ids of other articles) }.
export const GROUPS: HelpGroup[] = [
  { id: 'start', title: 'Getting started', words: 'Opening a model, the view, steps, saving and exporting', topics: START },
  { id: 'repair', title: 'Repair', words: 'Checking and fixing the model you opened', topics: REPAIR },
  { id: 'scale', title: 'Scale', words: 'Standing the car right and sizing it', topics: SCALE },
  { id: 'shape', title: 'Shape', words: 'Cutting, smoothing, panel lines, text and parts', topics: SHAPE },
  { id: 'chassis', title: 'Chassis', words: 'Fitting the body over your chassis and wheels', topics: CHASSIS },
  { id: 'shell', title: 'Shell', words: 'Hollowing, walls, floor line and interior', topics: SHELL },
  { id: 'windows', title: 'Windows', words: 'Window openings, lamps and LEDs', topics: WINDOWS },
  { id: 'posts', title: 'Posts', words: 'Body posts and tabs to fix the body down', topics: POSTS },
  { id: 'buck', title: 'Glass', words: 'Clear windows and variants', topics: GLASS },
];

const esc = (s: unknown) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' } as Record<string, string>)[c]);
const plain = (s: unknown) => String(s ?? '').replace(/<[^>]*>/g, ' ').replace(/&[a-z#0-9]+;/g, ' ').replace(/\s+/g, ' ').trim();
const normal = (s: unknown) =>
  plain(s)
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();

const ALL: HelpTopic[] = GROUPS.flatMap((g) => g.topics.map((t) => ({ ...t, group: g })));
const byId = new Map(ALL.map((t) => [t.id, t] as const));
const INDEX = ALL.map((t) => ({ t, title: normal(t.title), key: normal(`${t.title} ${t.note} ${t.words ?? ''} ${t.body} ${t.group.title}`) }));

export const HELP_TOPICS = ALL;
export function topicOfTool(tool: string): string {
  return ALL.find((t) => t.tool === tool)?.id ?? '';
}

function search(q: string): HelpTopic[] {
  const n = normal(q),
    terms = n.split(' ').filter(Boolean);
  if (!terms.length) return [];
  return INDEX.filter((x) => terms.every((w) => x.key.includes(w)))
    .map((x) => ({ t: x.t, score: x.title === n ? 3 : x.title.includes(n) ? 2 : terms.some((w) => x.title.includes(w)) ? 1 : 0 }))
    .sort((a, b) => b.score - a.score || a.t.title.localeCompare(b.t.title))
    .map((x) => x.t);
}
function marked(text: string, q: string): string {
  const terms = normal(q)
    .split(' ')
    .filter((w) => w.length > 1)
    .map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  if (!terms.length) return esc(text);
  return String(text)
    .split(new RegExp(`(${terms.join('|')})`, 'gi'))
    .map((part, i) => (i % 2 ? `<mark>${esc(part)}</mark>` : esc(part)))
    .join('');
}
function snippet(t: HelpTopic, q: string): string {
  const text = plain(`${t.note}. ${t.body}`),
    terms = normal(q).split(' ').filter(Boolean),
    at = Math.max(0, terms.map((w) => text.toLowerCase().indexOf(w)).find((n) => n >= 0) ?? 0),
    from = Math.max(0, at - 50);
  return (from ? '…' : '') + text.slice(from, from + 150) + (from + 150 < text.length ? '…' : '');
}

// The start page's steps: title, line, and the article each one opens.
const FIRST_STEPS: [string, string, string][] = [
  ['Open a car model', 'Drop an STL on Anvil, or use Open.', 'opening'],
  ['Stand it right and size it', 'Scale › Orient, then Scale to 1:32, 1:24 or your scale.', 'scale'],
  ['Fit it to your chassis', 'Chassis: your numbers, the tyres and clearance.', 'chassis'],
  ['Make it a shell', 'Shell › Hollow › Master: a light wall, with the windows open.', 'hollow'],
  ['Check and export', 'Final check, then Export STL to print.', 'final'],
];

// opts.openTool(tool): opens a tool's panel; opts.done(): for each first step whether it is done (null
// without a model); opts.toolName(tool): the tool's name in its menu.
export function createHelp(opts: HelpOptions = {}) {
  const state = { topic: 'home', query: '', open: new Set<string>(), recent: [] as string[], here: '' };
  // The drawer: help for the tool in use, at the right, with the model still there to work on.
  const drawer: { topic: string; query: string; el: HTMLElement | null } = { topic: '', query: '', el: null };
  let box: HTMLDialogElement | null = null;

  const seen = (id: string) => {
    if (byId.has(id)) state.recent = [id, ...state.recent.filter((x) => x !== id)];
  };

  function rail() {
    const cur = state.query ? '' : state.topic;
    return `<button type="button" class="help-topic help-start" data-help="home"${cur === 'home' ? ' aria-current="page"' : ''}>Help home</button>
      ${GROUPS.map((g) => {
        const has = g.topics.some((t) => t.id === cur);
        return `<details class="help-group" data-help-group="${g.id}"${has || state.open.has(g.id) ? ' open' : ''}><summary>${esc(g.title)}<em>${g.topics.length}</em></summary>
          ${g.topics.map((t) => `<button type="button" class="help-topic" data-help="${t.id}"${t.id === cur ? ' aria-current="page"' : ''}>${esc(t.title)}${t.id === state.here ? '<span class="help-herek">this tool</span>' : ''}</button>`).join('')}</details>`;
      }).join('')}`;
  }

  function home() {
    const flags = opts.done?.() ?? null,
      steps = FIRST_STEPS.map(([t, line, id], i): [string, string, boolean, string] => [t, line, !!flags?.[i], id]),
      done = flags ? steps.filter((s) => s[2]).length : 0,
      next = flags ? steps.findIndex((s) => !s[2]) : -1;
    const recent = state.recent.filter((id) => byId.has(id)).slice(0, 6);
    return `<div class="help-home">
      <section class="help-startcard"><span class="help-k">Start here${flags ? ` · ${done} of ${steps.length} done` : ''}</span><h3 tabindex="-1">Your first body, step by step</h3>
        ${flags ? `<div class="help-progress" role="progressbar" aria-label="Your first body" aria-valuemin="0" aria-valuemax="${steps.length}" aria-valuenow="${done}"><span style="width:${(done / steps.length) * 100}%"></span></div>` : ''}
        <ol class="help-steps">${steps.map(([t, line, ok, id], i) => `<li class="${ok ? 'done' : i === next ? 'next' : ''}"><button type="button" data-help="${id}"><i>${ok ? '✓ Done' : i === next ? 'Next' : `Step ${i + 1}`}</i><b>${esc(t)}</b><small>${esc(line)}</small></button></li>`).join('')}</ol>
        <button type="button" class="btn ghost sm" data-help="first-body">Read the whole guide →</button></section>
      ${recent.length ? `<div><span class="help-k">You read lately</span><div class="help-related">${recent.map((id) => `<button class="help-chip" type="button" data-help="${id}">${esc(byId.get(id)!.title)} →</button>`).join('')}</div></div>` : ''}
      <div><span class="help-k">Browse by menu · ${ALL.length} articles</span><div class="help-tiles">${GROUPS.filter((g) => g.topics.length)
        .map((g) => `<button type="button" class="help-tile" data-help="${g.topics[0].id}"><b>${esc(g.title)}</b><em>${g.topics.length}</em><small>${esc(g.words)}</small></button>`)
        .join('')}</div></div>
    </div>`;
  }

  // An article, in the Help window (full) or in the drawer.
  function article(t: HelpTopic, full: boolean): string {
    const i = ALL.indexOf(t),
      prev = ALL[i - 1],
      next = ALL[i + 1];
    const step = (x: HelpTopic | undefined, dir: 'prev' | 'next') => (x ? `<button type="button" class="help-step ${dir}" data-help="${x.id}"><small>${dir === 'prev' ? '← Before' : 'Next →'}</small>${esc(x.title)}</button>` : '<span></span>');
    const related = (t.related ?? []).filter((id) => byId.has(id) && id !== t.id);
    return `<article class="help-article"><div class="help-crumb">Help / ${esc(t.group.title)}</div><h3 tabindex="-1">${esc(t.title)}</h3>
      ${t.id === state.here ? '<span class="help-here">About this tool</span>' : ''}
      <div class="help-plain"><b>In plain words</b><p>${t.note}</p></div>
      <div class="help-body">${t.body}</div>
      ${full && t.tool ? `<div class="help-actions"><button class="btn sm" type="button" data-help-tool="${t.tool}">Open ${esc(opts.toolName?.(t.tool) ?? t.title)} ↗</button></div>` : ''}
      ${related.length ? `<span class="help-k">Related guides</span><div class="help-related">${related.map((id) => `<button class="help-chip" type="button" data-help="${id}">${esc(byId.get(id)!.title)} →</button>`).join('')}</div>` : ''}
      <nav class="help-nextprev">${step(prev, 'prev')}${step(next, 'next')}</nav></article>`;
  }

  function hits(query: string): string {
    const list = search(query);
    return `<div class="help-crumb">Help / Search</div><h3 tabindex="-1">Find an answer</h3><p class="muted" role="status">${list.length} ${list.length === 1 ? 'topic' : 'topics'} matching “${esc(query)}”</p>
      ${list.map((t) => `<button type="button" class="help-hit" data-help="${t.id}"><strong>${marked(t.title, query)}</strong><small>${esc(t.group.title)}</small><span>${marked(snippet(t, query), query)}</span></button>`).join('') || '<p class="muted">Try other words, or browse the menus.</p>'}`;
  }

  // ---- the Help window

  function draw(focus = false) {
    if (!box) return;
    box.querySelector<HTMLElement>('.help-rail')!.innerHTML = rail();
    const r = box.querySelector<HTMLElement>('.help-reader')!,
      t = byId.get(state.topic);
    r.innerHTML = state.query.trim() ? hits(state.query) : t ? article(t, true) : home();
    r.scrollTop = 0;
    if (focus) r.querySelector<HTMLElement>('h3')?.focus({ preventScroll: true });
  }

  function go(id: string) {
    state.query = '';
    box!.querySelector<HTMLInputElement>('[data-help-search]')!.value = '';
    state.topic = byId.has(id) ? id : 'home';
    seen(state.topic);
    draw(true);
  }

  function build() {
    box = document.createElement('dialog');
    box.className = 'update-dialog help-dialog';
    box.setAttribute('aria-label', 'Help and Guides');
    box.innerHTML = `<section class="help-hub"><header class="help-header"><div class="help-heading"><span class="help-k">SlotForge Anvil</span><h2>Help &amp; Guides</h2><p>From a car model to a body you can print.</p></div>
      <label class="help-search"><span class="help-k">Find an answer</span><input type="search" data-help-search maxlength="200" placeholder="Search Help, such as hollow or wheelbase"></label>
      <button type="button" class="btn quiet help-close" aria-label="Close Help">✕</button></header>
      <div class="help-shell"><nav class="help-rail" aria-label="Help topics"></nav><div class="help-reader"></div></div></section>`;
    box.querySelector<HTMLElement>('.help-close')!.onclick = () => box!.close();
    box.addEventListener('click', (e) => {
      if (e.target === box) return box!.close();
      const b = (e.target as Element).closest<HTMLElement>('[data-help],[data-help-tool]');
      if (!b) return;
      if (b.dataset.helpTool) {
        box!.close();
        return opts.openTool?.(b.dataset.helpTool);
      }
      go(b.dataset.help!);
    });
    box.addEventListener(
      'toggle',
      (e) => {
        const g = (e.target as Element).closest?.<HTMLDetailsElement>('[data-help-group]');
        if (g) g.open ? state.open.add(g.dataset.helpGroup!) : state.open.delete(g.dataset.helpGroup!);
      },
      true,
    );
    box.querySelector<HTMLInputElement>('[data-help-search]')!.addEventListener('input', (e) => {
      state.query = (e.target as HTMLInputElement).value;
      draw();
    });
    document.body.append(box);
  }

  function open(id: string, here = state.here) {
    closeDrawer();
    if (!box) build();
    state.here = here;
    if (id) {
      state.query = '';
      box!.querySelector<HTMLInputElement>('[data-help-search]')!.value = '';
      state.topic = byId.has(id) ? id : 'home';
      seen(state.topic);
    }
    draw();
    if (!box!.open) box!.showModal();
    box!.querySelector<HTMLElement>(state.query ? '[data-help-search]' : '.help-reader h3')?.focus({ preventScroll: true });
  }

  // ---- the drawer

  function drawDrawer(focus = false) {
    const body = drawer.el!.querySelector<HTMLElement>('.help-dbody')!,
      t = byId.get(drawer.topic);
    body.innerHTML = drawer.query.trim() ? hits(drawer.query) : t ? article(t, false) : '<p class="muted">No help for this yet. Open Help for every guide.</p>';
    body.scrollTop = 0;
    if (focus) body.querySelector<HTMLElement>('h3')?.focus({ preventScroll: true });
  }
  function buildDrawer() {
    const el = (drawer.el = document.createElement('aside'));
    el.className = 'help-drawer';
    el.setAttribute('aria-label', 'Help for this tool');
    el.hidden = true;
    el.innerHTML = `<header class="help-dhead"><label class="help-dsearch"><span class="help-k">Search Help</span><input type="search" data-help-dsearch maxlength="200" placeholder="Search Help"></label><button type="button" class="help-key" data-help-dclose title="Close (Esc)">Esc</button></header>
      <div class="help-dbody"></div>
      <footer class="help-dfoot"><span><kbd>F1</kbd> help for this tool</span><button type="button" class="btn sm help-dopen" data-help-dfull>Open in Help ↗</button></footer>`;
    el.addEventListener('click', (e) => {
      if ((e.target as Element).closest('[data-help-dclose]')) return closeDrawer();
      if ((e.target as Element).closest('[data-help-dfull]')) return open(drawer.query.trim() ? 'home' : drawer.topic || 'home');
      const b = (e.target as Element).closest<HTMLElement>('[data-help]');
      if (!b) return;
      drawer.query = '';
      el.querySelector<HTMLInputElement>('[data-help-dsearch]')!.value = '';
      drawer.topic = b.dataset.help!;
      seen(drawer.topic);
      drawDrawer(true);
    });
    el.querySelector<HTMLInputElement>('[data-help-dsearch]')!.addEventListener('input', (e) => {
      drawer.query = (e.target as HTMLInputElement).value;
      drawDrawer();
    });
    el.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        closeDrawer();
      }
    });
    document.body.append(el);
  }
  function openDrawer(id: string) {
    if (!drawer.el) buildDrawer();
    state.here = id;
    drawer.topic = id;
    drawer.query = '';
    drawer.el!.querySelector<HTMLInputElement>('[data-help-dsearch]')!.value = '';
    seen(id);
    // It sits under the app's top bar.
    drawer.el!.style.setProperty('--help-top', `${Math.round(opts.top?.() ?? 0)}px`);
    drawer.el!.hidden = false;
    document.body.classList.add('help-drawer-open');
    drawDrawer(true);
  }
  function closeDrawer() {
    if (!drawer.el || drawer.el.hidden) return;
    drawer.el.hidden = true;
    document.body.classList.remove('help-drawer-open');
  }

  return {
    open,
    openDrawer,
    closeDrawer,
    // F1: the drawer for this tool, or closes it again.
    toggleDrawer(id: string) {
      if (drawer.el && !drawer.el.hidden) closeDrawer();
      else openDrawer(id);
    },
    // While the drawer is open it follows the tool in use.
    follow(id: string) {
      if (drawer.el && !drawer.el.hidden && id && id !== state.here && !drawer.query.trim()) openDrawer(id);
    },
    get drawerOpen() {
      return !!drawer.el && !drawer.el.hidden;
    },
    get windowOpen() {
      return !!box?.open;
    },
  };
}
