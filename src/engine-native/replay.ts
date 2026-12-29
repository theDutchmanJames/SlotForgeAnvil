// A build with the native engine (Anvil 2.0): replay as it always runs, with
// every step the engine has been given (Port of each menu, one tool at a
// time) run there instead of in the step's own code here. While Anvil moves
// over, the two give the same mesh; tests/engine-native.test.cts checks each.
import { replaySteps, runStep } from '../geometry/engine.ts';
import { windowsForEngine } from '../geometry/windows.ts';
import type { AddPartParams } from '../geometry/finish.ts';
import { slicePlane } from '../geometry/engine.ts';
import { VIEW_AXES, checkLineCut, cutRegions } from '../geometry/linecut.ts';
import type { LineCutParams } from '../geometry/linecut.ts';
import type { SliceParams, StepCall } from '../geometry/engine.ts';
import type { SteppedHollowParams } from '../geometry/shellwall.ts';
import { DETAIL_SCALE } from '../geometry/shell.ts';
import type { ClayHollowParams } from '../geometry/clay.ts';
import type { WindowsParams } from '../geometry/windows.ts';
import type { ReplayCache, ReplayResult, StepContext, StepOutput } from '../geometry/engine.ts';
import type { Step } from '../project.ts';
import type { Mesh } from '../geometry/types.ts';
import type { EngineClient } from './client.ts';

// The engine handed a step back (a body that is not one closed solid, say): the
// page's own code does it. For a step that only the engine does, that code is
// gone, so the engine's own reason is what the user sees, not "not running".
function handBack(c: StepCall, out: StepOutput): StepOutput {
  try {
    return runStep(c);
  } catch (e) {
    if (!/needs Anvil's engine, and it is not running/.test((e as Error).message)) throw e;
    const why = (out.info as { why?: string } | undefined)?.why;
    throw Error(why ? `${why}` : 'Anvil\'s engine could not do this step on this model.');
  }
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
          const p = c.params as AddPartParams, src = c.ctx.parts?.get(p.part);
          out = await engine.step(c.type, { ...p, missing: !src, ...(src && p.join !== false ? { mesh: { positions: Array.from(src.positions), indices: Array.from(src.indices) } } : {}) }, c.ctx.tape, c.mesh);
        } else if (c.type === 'bodyshape' && (c.params as { handles?: unknown[] }).handles?.length) {
          // The % shaping by the step's own code, then the outline's bend in the engine.
          const first = runStep(c);
          out = await engine.step(c.type, c.params, c.ctx.tape, first);
          if ((out.info as { fallback?: boolean } | undefined)?.fallback) out = first;
        } else if (c.type === 'slice') {
          // The plane as a normal and an offset (n·p = c); the engine splits exactly.
          const p = c.params as SliceParams & { joint?: string };
          const pl = slicePlane(p);
          out = await engine.step(c.type, { ...p, planeN: pl.normal, planeC: -pl.dist(0, 0, 0), axisIndex: 'xyz'.indexOf(p.axis) }, c.ctx.tape, c.mesh);
          // (glue tabs are still made by the step's own code)
          if ((out.info as { fallback?: boolean } | undefined)?.fallback) out = handBack(c, out);
        } else if (c.type === 'linecut') {
          // The line's region (as the step's own code makes it), swept through the body along the view.
          const p = c.params as LineCutParams;
          checkLineCut(p);
          out = await engine.step(c.type, { regions: cutRegions(p), axes: VIEW_AXES[p.view], keepInside: !!(p.closed && p.flip), rim: p.rim !== false }, c.ctx.tape, c.mesh);
        } else if (c.type === 'raise') {
          // All of it is the engine's: the outline of the area, the hard and the soft edge, on every body.
          out = await engine.step(c.type, c.params, c.ctx.tape, c.mesh);
        } else if (c.type === 'lamps') {
          // All lamps in one cut. What lies behind them is the body itself and, when one is set, the chassis.
          out = await engine.step(c.type, { ...(c.params as object), ...(c.ctx.around ? { around: c.ctx.around } : {}) }, c.ctx.tape, c.mesh);
        } else if (c.type === 'hollow' && !['stepped', 'clay', 'shell', 'field', 'scan', 'master'].includes((c.params as { method?: string }).method ?? 'classic')) {
          // The Classic Hollow in the engine: the Wrap Hollow's wall, its outside the model's
          // own skin (or, cleaned out, found by wrapping).
          out = await engine.step(c.type, { ...(c.params as object), method: 'classic' }, c.ctx.tape, c.mesh);
          if ((out.info as { fallback?: boolean } | undefined)?.fallback) out = handBack(c, out);
        } else if (c.type === 'hollow' && (c.params as { method?: string }).method === 'clay') {
          // The Clay Hollow in the engine, all of it: its wheel arches (as the stepped
          // Hollow finds them) and an old inner skin are found there too.
          const p = c.params as unknown as ClayHollowParams;
          out = await engine.step(c.type, { ...p, detailScale: DETAIL_SCALE[p.detail ?? 'normal'] }, c.ctx.tape, c.mesh);
          if ((out.info as { fallback?: boolean } | undefined)?.fallback) out = handBack(c, out);
        } else if (c.type === 'hollow' && (c.params as { method?: string }).method === 'stepped') {
          // The stepped Hollow on the Wrap Hollow's wall, all in the engine: its openings
          // found and placed there (with the user's choices), cut as exact square blocks.
          const p = c.params as unknown as SteppedHollowParams;
          out = await engine.step(c.type, p as unknown as Record<string, unknown>, c.ctx.tape, c.mesh);
          if ((out.info as { fallback?: boolean } | undefined)?.fallback) out = handBack(c, out);
        } else {
          out = await engine.step(c.type, c.params, c.ctx.tape, c.mesh);
          // (An exact step on a body that is not one closed solid hands it back: its own code then.)
          if ((out.info as { fallback?: boolean } | undefined)?.fallback) out = handBack(c, out);
        }
      } else out = runStep(c);
    } catch (e) {
      r = run.throw(e);
      continue;
    }
    r = run.next(out);
  }
  return r.value;
}
