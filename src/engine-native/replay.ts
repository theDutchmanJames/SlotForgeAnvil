// A build with the native engine (Anvil 2.0): replay as it always runs, with
// every step the engine has been given (Port of each menu, one tool at a
// time) run there instead of in the step's own code here. While Anvil moves
// over, the two give the same mesh; tests/engine-native.test.cts checks each.
import { replaySteps, runStep } from '../geometry/engine.ts';
import { joinMeshes } from '../geometry/topology.ts';
import { windowsForEngine } from '../geometry/windows.ts';
import type { WindowsParams } from '../geometry/windows.ts';
import type { ReplayCache, ReplayResult, StepContext, StepOutput } from '../geometry/engine.ts';
import type { Step } from '../project.ts';
import type { Mesh } from '../geometry/types.ts';
import type { EngineClient } from './client.ts';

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
          // The outlines are sampled here; the engine cuts them exactly when the
          // body is one closed solid, else it says so and the step's own code cuts.
          const p = c.params as WindowsParams;
          if (!(p.recess === undefined || p.recess > 0)) throw Error('Enter how far the recessed windows sink.');
          const { params, panes } = windowsForEngine(p);
          out = await engine.step(c.type, params, c.ctx.tape, c.mesh);
          const info = out.info as { fallback?: boolean } | undefined;
          if (info?.fallback) out = runStep(c);
          // The filled windows' panes, joined to the cut body (not when the step's own code cut it all).
          if (!info?.fallback) out = panes.length ? { ...joinMeshes([out, ...panes]), info: { ...(out.info as object), filled: panes.length } } : { ...out, info: { ...(out.info as object), filled: 0 } };
        } else out = await engine.step(c.type, c.params, c.ctx.tape, c.mesh);
      } else out = runStep(c);
    } catch (e) {
      r = run.throw(e);
      continue;
    }
    r = run.next(out);
  }
  return r.value;
}
