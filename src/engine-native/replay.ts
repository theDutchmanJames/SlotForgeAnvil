// A build with the native engine (Anvil 2.0): replay goes through the steps and keeps
// what each gave; the engine does the work of each. A job that is stopped ends here at once:
// the steps that were done stay in the cache, and nothing is said about the others.
import { replaySteps, runStep } from '../geometry/engine.ts';
import { windowsForEngine } from '../geometry/windows.ts';
import { partToPlace } from '../geometry/finish.ts';
import type { AddPartParams } from '../geometry/finish.ts';
import { roomFile } from '../geometry/clearance.ts';
import type { MakeRoomParams } from '../geometry/clearance.ts';
import { withChassis } from './chassis.ts';
import { VIEW_AXES, checkLineCut, cutRegions } from '../geometry/linecut.ts';
import type { LineCutParams } from '../geometry/linecut.ts';
import { DETAIL_SCALE } from '../geometry/shell.ts';
import type { ClayHollowParams } from '../geometry/clay.ts';
import type { WindowsParams } from '../geometry/windows.ts';
import type { ReplayCache, ReplayResult, StepContext, StepOutput } from '../geometry/engine.ts';
import type { Step } from '../project.ts';
import type { Mesh } from '../geometry/types.ts';
import type { EngineClient } from './client.ts';

// The chassis for what lies behind a lamp, as the engine takes a body: the same one each time, so it is sent once.
const arounds = new WeakMap<object, Mesh>();
export function aroundMesh(around: NonNullable<StepContext['around']>): Mesh {
  if (around.positions instanceof Float32Array && around.indices instanceof Uint32Array) return around as Mesh;
  const known = arounds.get(around);
  if (known) return known;
  const mesh = { positions: Float32Array.from(around.positions), indices: Uint32Array.from(around.indices) };
  arounds.set(around, mesh);
  return mesh;
}

export async function replayNative(
  source: Mesh,
  steps: readonly Step[],
  cache: ReplayCache | null,
  ctx: StepContext,
  engine: EngineClient | null,
  ported: ReadonlySet<string>,
): Promise<ReplayResult> {
  const run = replaySteps(source, steps, cache, ctx);
  let r = run.next();
  while (!r.done) {
    const c = r.value;
    let out: StepOutput;
    try {
      if (engine && ported.has(c.type)) {
        if (c.type === 'windows') {
          // The outlines are sampled here; the engine cuts them, in any body.
          const p = c.params as WindowsParams;
          if (!(p.recess === undefined || p.recess > 0)) throw Error('Enter how far the recessed windows sink.');
          const { params } = windowsForEngine(p);
          out = await engine.step(c.type, params, c.ctx.tape, c.mesh);
        } else if (c.type === 'addpart') {
          // The part's own mesh goes along; the engine closes it, places it and joins it. (Shapes, tubes and
          // the interior need nothing but their settings: the engine makes them.)
          const p = c.params as AddPartParams, file = c.ctx.parts?.get(p.part), src = file && partToPlace(file, p.place);
          out = await engine.step(c.type, { ...p, missing: !src, ...(src && p.join !== false ? { mesh: { positions: Array.from(src.positions), indices: Array.from(src.indices) } } : {}) }, c.ctx.tape, c.mesh);
        } else if (c.type === 'slice' || c.type === 'cutoff' || c.type === 'floor') {
          // All of it is the engine's, glue tabs and Squish too, on every body.
          out = await engine.step(c.type, c.params, c.ctx.tape, c.mesh);
        } else if (c.type === 'linecut') {
          // The line's region (as the step's own code makes it), swept through the body along the view.
          const p = c.params as LineCutParams;
          checkLineCut(p);
          out = await engine.step(c.type, { regions: cutRegions(p), axes: VIEW_AXES[p.view], keepInside: !!(p.closed && p.flip), rim: p.rim !== false }, c.ctx.tape, c.mesh);
        } else if (c.type === 'raise') {
          // All of it is the engine's: the outline of the area, the hard and the soft edge, on every body.
          out = await engine.step(c.type, c.params, c.ctx.tape, c.mesh);
        } else if (c.type === 'makeroom') {
          // The chassis as it stood when the room was made. Its file came along with the project, and is kept in the engine by its name.
          out = await withChassis(engine, { get: (id) => c.ctx.parts?.get(roomFile(id)) }, c.params as MakeRoomParams, async () => {
            const r = await engine.step(c.type, c.params, c.ctx.tape, c.mesh);
            return { ...r, gone: !!(r.info as { gone?: boolean } | undefined)?.gone };
          });
        } else if (c.type === 'lamps') {
          // All lamps in one cut. What lies behind them is the body itself and, when one is set, the chassis.
          out = await engine.step(c.type, c.params, c.ctx.tape, c.mesh, c.ctx.around ? { around: aroundMesh(c.ctx.around) } : {});
        } else if (c.type === 'hollow' && !['stepped', 'clay', 'shell', 'field', 'scan', 'master'].includes((c.params as { method?: string }).method ?? 'classic')) {
          // The Classic Hollow: the Wrap Hollow's wall, its outside the model's own skin (or, cleaned out, found by wrapping).
          out = await engine.step(c.type, { ...(c.params as object), method: 'classic' }, c.ctx.tape, c.mesh);
        } else if (c.type === 'hollow' && (c.params as { method?: string }).method === 'clay') {
          // The Clay Hollow: its wheel arches and an old inner skin are found in the engine too.
          const p = c.params as unknown as ClayHollowParams;
          out = await engine.step(c.type, { ...p, detailScale: DETAIL_SCALE[p.detail ?? 'normal'] }, c.ctx.tape, c.mesh);
        } else out = await engine.step(c.type, c.params, c.ctx.tape, c.mesh);
      } else out = runStep(c);
    } catch (e) {
      if ((e as { stopped?: boolean }).stopped) throw e;
      r = run.throw(e);
      continue;
    }
    r = run.next(out);
  }
  return r.value;
}
