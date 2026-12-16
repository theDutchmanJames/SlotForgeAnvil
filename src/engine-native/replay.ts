// A build with the native engine (Anvil 2.0): replay as it always runs, with
// every step the engine has been given (Port of each menu, one tool at a
// time) run there instead of in the step's own code here. While Anvil moves
// over, the two give the same mesh; tests/engine-native.test.cts checks each.
import { replaySteps, runStep } from '../geometry/engine.ts';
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
      out = engine && ported.has(c.type) ? await engine.step(c.type, c.params, c.ctx.tape, c.mesh) : runStep(c);
    } catch (e) {
      r = run.throw(e);
      continue;
    }
    r = run.next(out);
  }
  return r.value;
}
