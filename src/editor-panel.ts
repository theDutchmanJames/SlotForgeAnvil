// Panels for Body shaping, Feature layout, step names and notes, and the
// build sheet. main.js hands in what they need through `api`; nothing here
// changes the project except through api.commit, so undo always works.
import { arrangeFeatures, layoutItems, seatOnSurface, shapeSteps, stepMetadata, stepName, supportsLayout } from './editor-operations.ts';
import type { FeatureItem } from './editor-operations.ts';
import { buildSheet, escapeHTML as esc } from './build-sheet.ts';
import type { GlassOnSheet } from './build-sheet.ts';
import { fromUnits, toUnits, snapshot } from './project.ts';
import type { BuildResult } from './build-sheet.ts';
import type { BodyShapeParams } from './geometry/bodyshape.ts';
import type { Project, Step } from './project.ts';

/** What main.ts hands the editor tools. */
export interface EditorToolsApi {
  /** The open project, or null on Home. */
  project(): Project | null;
  /** The last build, or null while there is none. */
  result(): BuildResult | null;
  /** The built body's first hit along a ray, with its facing (Feature layout, onto the surface). */
  surfaceCast?(): ((o: number[], d: number[]) => { t: number; n: number[] } | null) | null;
  /** The step being changed, if any. */
  editing(): Step | undefined;
  busy(): boolean;
  /** Make a change as one undo; rebuildAfter false: no rebuild needed. */
  commit(change: () => unknown, rebuildAfter?: boolean): void;
  render(): void;
  renderSteps(): void;
  selectStep(id: string): unknown;
  /** The panel's heading. */
  head(title: string, text: string): string;
  /** A folding section of the panel. */
  S(id: string, title: string, summary: string, body: string, options?: { open?: boolean }): string;
  /** The panel's How it works section. */
  about(...notes: string[]): string;
  icon(id: string): string;
  /** Windows were moved or repeated: said in the user's own choices for the windows, and built from those. */
  /** Waits until the car is built as the steps say; throws when it is not. what: what follows then. */
  ready(what: string): Promise<void>;
  windowsArranged(was: FeatureItem[], now: FeatureItem[]): Promise<void>;
  /** Build these steps without keeping them. */
  preview(steps: Step[]): Promise<BuildResult>;
  showPreview(result: BuildResult): void;
  /** Show the committed build again. */
  restoreView(): unknown;
  download(html: string): void;
  /** What the Glass panel knows of this car's glass, for the build sheet. */
  glass?(): Promise<GlassOnSheet | null>;
  error(message: string): void;
}
/** Feature layout's fields as typed. item: 'all' or an index. */
interface LayoutFields {
  /** Anvil 2.0: moved or copied text and windows put back onto the body. */
  onSurface?: boolean;
  step: string;
  item: string;
  x: number;
  y: number;
  z: number;
  count: number;
}

const round = (v: number, d = 3) => (Number.isFinite(v) ? Math.round(v * 10 ** d) / 10 ** d : v);

export function createEditorTools(api: EditorToolsApi) {
  // shape: the shaping fields being typed (mm and %), for the step in shapeKey.
  // generation: bumped whenever a preview stops; a late preview reply then knows it is stale.
  let shape: BodyShapeParams | null = null,
    shapeKey: string | null = null,
    generation = 0,
    previewing = false;
  let layout: LayoutFields = { step: '', item: 'all', x: 0, y: 0, z: 0, count: 1, onSurface: true };
  let search = '';

  const field = (key: string, label: string, value: unknown, unit = '') =>
    `<span class="fx">${label}<span class="num"><input type="number" step="any" data-editor="${key}" value="${esc(value)}" aria-label="${esc(label)}">${unit ? `<small>${esc(unit)}</small>` : ''}</span></span>`;
  const status = (text: string) => {
    const el = document.querySelector('#editor-preview-status');
    if (el) el.textContent = text;
  };

  function stopPreview() {
    generation++;
    if (previewing) {
      previewing = false;
      api.restoreView();
    }
    status('');
  }
  function reset() {
    stopPreview();
    shape = shapeKey = null;
    search = '';
    const input = document.querySelector<HTMLInputElement>('[data-editor="search"]');
    if (input) input.value = '';
    layout = { step: '', item: 'all', x: 0, y: 0, z: 0, count: 1, onSurface: true };
  }

  // The nose: the front of the body as it is now (X grows toward the rear).
  const noseX = () => api.result()?.stats.bounds.min[0] ?? 0;

  function shapePanel(editing?: Step | null) {
    const p = api.project()!,
      r = api.result(),
      key = editing?.id ?? 'new',
      u = p.units;
    if (!r) return `${api.head('Body shaping', 'Waiting for the model…')}`;
    if (!shape || key !== shapeKey) {
      const b = r.stats.bounds;
      shape = editing ? ({ ...editing.params } as unknown as BodyShapeParams) : { from: round(b.min[0]), to: round(b.max[0]), blend: round(Math.max(0.05, b.size[0] * 0.15)), base: round(b.min[2]), front: 0, rear: 0, height: 0 };
      shapeKey = key;
    }
    // The region's ends are kept as model X, and shown and typed as the distance behind the nose.
    const shown = (k: keyof BodyShapeParams) => (k === 'from' || k === 'to' ? shape![k] - noseX() : shape![k]);
    const len = (k: keyof BodyShapeParams, label: string) => field(`shape-${k}`, label, round(toUnits(shown(k), u), u === 'in' ? 4 : 2), u);
    const pct = (k: keyof BodyShapeParams, label: string) => field(`shape-${k}`, label, shape![k], '%');
    // The fields change without drawing the panel again, so the folded lines carry no values.
    return `${api.head(editing ? 'Change body shaping' : 'Body shaping', 'Taper or widen a stretch of the body, and raise or lower it above a chosen height.')}
    ${(((editing && r.results.find((x) => x.id === editing.id)?.info?.warnings) || []) as string[]).map((w) => `<div class="note warn">${esc(w)}</div>`).join('')}
    ${api.S('region', 'Region', '', `<div class="g2">${len('from', 'Starts behind the nose')}${len('to', 'Ends behind the nose')}${len('blend', 'Blend at each end')}</div><div class="hint">Measured from the nose back. Both ends fade smoothly to no change.</div>`)}
    ${api.S('width', 'Width', '', `<div class="g2">${pct('front', 'Change at the front')}${pct('rear', 'Change at the rear')}</div><div class="hint">Plus makes it bigger, minus smaller. Width changes the same on both sides.</div>`, { open: true })}
    ${api.S('height', 'Height', '', `<div class="g2">${len('base', 'Base height (Z)')}${pct('height', 'Change above the base')}</div><div class="hint">Below the base nothing moves, so the sills and the floor stay put.</div>`, { open: true })}
    <div class="hint" id="editor-preview-status" role="status"></div>
    <div class="row"><button class="btn sm" data-editor-act="shape-preview">${api.icon('eye')}Preview</button><button class="btn sm ghost" data-editor-act="shape-cancel">Cancel preview</button><button class="btn primary sm" data-editor-act="shape-apply">${editing ? 'Update shaping' : 'Apply shaping'}</button></div>
    ${api.about(
      '<div class="hint">A new shaping step goes before Hollow and the fitted details, so walls are made on the shaped body. Windows, posts and parts already placed do not follow the new shape: check them afterwards. A coarse mesh has fewer points to bend, so its blends are coarser.</div>',
      '<div class="hint">A project with body shaping needs this version of Anvil or newer to open. To share it with an older Anvil, export the STL.</div>',
    )}`;
  }

  function layoutPanel() {
    const p = api.project()!,
      steps = p.steps.filter(supportsLayout),
      u = p.units;
    if (!steps.some((s) => s.id === layout.step)) {
      layout.step = steps[steps.length - 1]?.id ?? '';
      layout.item = 'all';
    }
    const step = steps.find((s) => s.id === layout.step),
      items = step ? layoutItems(step) : [];
    if (layout.item !== 'all' && Number(layout.item) >= items.length) layout.item = 'all';
    const head = api.head('Feature layout', 'Move posts, windows, text or an added part by an exact amount, or repeat them in a row.');
    if (!step) return `${head}<div class="hint">Place posts, windows, text or an added part first.</div>`;
    const len = (k: 'x' | 'y' | 'z', label: string) => field(`layout-${k}`, label, round(toUnits(layout[k], u), u === 'in' ? 4 : 2), u);
    const itemName = (item: FeatureItem, i: number) => item.name || item.label || (step.type === 'addpart' ? stepName(step) : `${stepName(step)} ${i + 1}`);
    const what = `<div class="f">Placement step<select class="num" style="width:100%" data-editor="layout-step">${steps.map((s) => `<option value="${esc(s.id)}"${s.id === layout.step ? ' selected' : ''}>${esc(stepName(s))}${s.enabled ? '' : ' (off)'}</option>`).join('')}</select></div>
    ${step.type === 'addpart' ? '' : `<div class="f">Feature<select class="num" style="width:100%" data-editor="layout-item"><option value="all">All ${items.length} in this step</option>${items.map((item, i) => `<option value="${i}"${String(i) === layout.item ? ' selected' : ''}>${i + 1}: ${esc(itemName(item, i))}</option>`).join('')}</select></div>`}`;
    const picked = step.type === 'addpart' || layout.item === 'all' ? `${esc(stepName(step))}${step.type === 'addpart' ? '' : ` · all ${items.length}`}` : esc(itemName(items[Number(layout.item)], Number(layout.item)));
    // The offset fields change without drawing the panel again, so their folded line carries no values.
    return `${head}
    ${api.S('what', 'What to move', picked, what)}
    ${api.S('offset', 'Offset', '', `<div class="f">Offset, or spacing between copies<div class="g2">${len('x', 'X (along)')}${len('y', 'Y (across)')}${step.type === 'posts' ? '' : len('z', 'Z (up)')}${field('layout-count', 'Copies', layout.count)}</div>
      ${step.type === 'posts' ? '<span class="hint">Posts move in X and Y: their height follows the body.</span>' : ''}</div>
      <div class="hint">Each copy sits one spacing further on. One click is one undo.</div>`, { open: true })}
    ${p.mirror ? '<div class="note">Mirror is on: a text and its other side move together, mirrored across.</div>' : ''}
    ${['text', 'windows'].includes(step.type) ? `<label class="chk"><input type="checkbox" data-editor="layout-surface" ${layout.onSurface ? 'checked' : ''}>Onto the surface</label><div class="hint">On: what is moved or copied is put back onto the body where it now is, facing it, so a row of louvres follows a curved bonnet.</div>` : ''}
    <div class="row"><button class="btn sm" data-editor-act="layout-move">Move</button><button class="btn primary sm" data-editor-act="layout-copy">Repeat</button></div>
    ${api.about('<div class="hint">Positions are measured as they are at this step. With Onto the surface on, what is moved or copied is laid onto the body where it lands, facing it; with it off, text and window outlines keep the direction they face: check them on curved panels. Copies are separate features, not linked.</div>')}`;
  }

  function metadataPanel(step: Step) {
    const open = step.editor?.name || step.editor?.notes ? ' open' : '';
    return `<details class="editor-metadata"${open}><summary>Step name and notes</summary>
      <div class="f">Name<input type="text" maxlength="80" data-editor="step-name" value="${esc(step.editor?.name || '')}" placeholder="${esc(stepName({ type: step.type }))}"></div>
      <div class="f">Notes<textarea rows="3" maxlength="1200" data-editor="step-notes">${esc(step.editor?.notes || '')}</textarea></div>
      <div class="row"><button class="btn sm" data-editor-act="step-save">Save name and notes</button></div></details>`;
  }

  document.addEventListener('input', (e) => {
    const key = (e.target as HTMLElement).dataset?.editor;
    if (key === 'search') {
      search = (e.target as HTMLInputElement).value;
      api.renderSteps();
    }
    if (key?.startsWith('shape-')) stopPreview();
  });
  // Every other tool works on the committed body, never on the preview.
  document.addEventListener('click', (e) => (e.target as Element).closest?.('[data-act]') && stopPreview(), true);
  document.addEventListener('change', (e) => (e.target as HTMLElement).dataset?.field && stopPreview(), true);
  document.addEventListener('change', (e) => {
    const key = (e.target as HTMLElement).dataset?.editor;
    if (!key || !api.project()) return;
    const raw = String((e.target as HTMLInputElement).value).trim(),
      v = raw === '' ? NaN : Number(raw);
    if (key.startsWith('shape-')) {
      stopPreview();
      const k = key.slice(6);
      const mm = round(fromUnits(v, api.project()!.units), 4);
      shape![k as keyof BodyShapeParams] = ['front', 'rear', 'height'].includes(k) ? v : k === 'from' || k === 'to' ? round(noseX() + mm, 4) : mm;
    } else if (key === 'layout-step' || key === 'layout-item') {
      layout[key.slice(7) as 'step' | 'item'] = (e.target as HTMLSelectElement).value;
      if (key === 'layout-step') layout.item = 'all';
      api.render();
    } else if (key === 'layout-surface') {
      layout.onSurface = (e.target as HTMLInputElement).checked;
    } else if (key.startsWith('layout-')) {
      const k = key.slice(7);
      layout[k as 'x' | 'y' | 'z' | 'count'] = k === 'count' ? v : round(fromUnits(v, api.project()!.units), 4);
    }
  });
  document.addEventListener('click', async (e) => {
    const button = (e.target as Element).closest?.<HTMLElement>('[data-editor-act]');
    // (The build sheet waits for a build itself.)
    if (!button || !api.project() || (api.busy() && button.dataset.editorAct !== 'build-sheet')) return;
    const act = button.dataset.editorAct!;
    try {
      if (act === 'shape-cancel') return stopPreview();
      if (act === 'shape-preview' || act === 'shape-apply') {
        const p = api.project()!,
          editing = api.editing(),
          // An empty form is null here: shapeSteps checks it and says what is missing.
          steps = shapeSteps(p.steps, shape as BodyShapeParams, editing?.id);
        stopPreview();
        if (act === 'shape-apply') {
          const id = editing?.type === 'bodyshape' ? editing.id : steps.find((s) => !p.steps.some((old) => old.id === s.id))!.id;
          api.commit(() => {
            p.steps = steps;
            api.selectStep(id);
          });
          return;
        }
        const ticket = generation,
          before = snapshot(p);
        status('Building the preview…');
        const result = await api.preview(steps);
        // Stale: stopped, another project, or the project changed meanwhile.
        if (ticket !== generation || p !== api.project() || before !== snapshot(p)) return;
        const errors = result.results.filter((r) => r.state === 'error');
        if (errors.length) throw Error(errors.map((r) => r.error).join(' '));
        api.showPreview(result);
        previewing = true;
        status('Preview only: Apply shaping keeps it, Cancel preview goes back.');
      } else if (act === 'layout-move' || act === 'layout-copy') {
        const p = api.project()!,
          source = p.steps.find((s) => s.id === layout.step);
        let steps = arrangeFeatures(p.steps, layout.step, {
          item: layout.item,
          mode: act === 'layout-move' ? 'move' : 'copy',
          count: layout.count,
          delta: [layout.x, layout.y, source?.type === 'posts' ? 0 : layout.z],
          mirror: !!p.mirror,
        });
        // Onto the surface: text and window outlines put back onto the body where they now are.
        const cast = layout.onSurface && source && ['text', 'windows'].includes(source.type) ? api.surfaceCast?.() : null;
        if (cast) {
          // only what was moved or copied: the items that are new or whose place changed
          const key = ({ text: 'texts', windows: 'windows' } as Record<string, string>)[source!.type]!;
          const before = ((source!.params as Record<string, unknown>)[key] ?? []) as unknown[];
          const after = ((steps.find((s) => s.id === layout.step)?.params as Record<string, unknown>)[key] ?? []) as unknown[];
          const changed = new Set<number>();
          after.forEach((item, i) => {
            if (i >= before.length || JSON.stringify(item) !== JSON.stringify(before[i])) changed.add(i);
          });
          steps = seatOnSurface(steps, layout.step, cast, changed).steps;
        }
        const items = (list: Step[]) => layoutItems(list.find((s) => s.id === layout.step)!);
        if (source?.type === 'windows') await api.windowsArranged(items(p.steps), items(steps));
        else api.commit(() => (p.steps = steps));
      } else if (act === 'step-save') {
        const step = api.editing();
        if (!step) return;
        const m = stepMetadata(document.querySelector<HTMLInputElement>('[data-editor="step-name"]')?.value, document.querySelector<HTMLTextAreaElement>('[data-editor="step-notes"]')?.value);
        api.commit(() => {
          if (m.name || m.notes) step.editor = { ...step.editor, ...m };
          else delete step.editor;
        }, false);
      } else if (act === 'build-sheet') {
        const p = api.project();
        let glass: GlassOnSheet | null;
        // (Its glass is made first when it is not; a change meanwhile: both once more.)
        do {
          await api.ready('The build sheet');
          glass = (await api.glass?.()) ?? null;
        } while (api.busy() && api.project() === p);
        const r = api.result();
        if (!p || !r || api.project() !== p) return;
        api.download(buildSheet(p, r, new Date(), glass));
      }
    } catch (error) {
      status('');
      api.error((error as Error).message);
    }
  });

  return {
    shapePanel,
    layoutPanel,
    metadataPanel,
    stopPreview,
    reset,
    get search() {
      return search;
    },
  };
}
