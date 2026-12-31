'use strict';
// For tests that build a body the way the app does: with Anvil's engine (Anvil 2.0),
// which does Hollow, Chop top, Smooth and the other steps Anvil 1's code no longer does.
// `built` is false when the engine has not been built on this computer (npm run engine):
// tests that need it are skipped then. Call stopEngine() in an after() hook.
import type { Mesh } from '../src/geometry/types.ts';
import type { Step } from '../src/project.ts';
import type { StepContext, ReplayResult } from '../src/geometry/engine.ts';
const { EngineProcess, enginePath }: import('../desktop/engine-process.cts').EngineProcessModule = require('../desktop/engine-process.cts');
const { EngineClient }: typeof import('../src/engine-native/client.ts') = require('../src/engine-native/client.ts');
const { replayNative }: typeof import('../src/engine-native/replay.ts') = require('../src/engine-native/replay.ts');

let built = true;
try {
  enginePath();
} catch {
  built = false;
}
let proc: InstanceType<typeof EngineProcess> | null = null;
let client: InstanceType<typeof EngineClient> | null = null;
let steps: Promise<Set<string>> | null = null;

function engine() {
  if (!client) {
    const c = new EngineClient({ send: (b) => p.send(b) });
    const p = new EngineProcess({ onData: (chunk) => c.receive(chunk), onExit: (why) => c.closed(why) });
    proc = p;
    client = c;
    steps = c.hello().then((h) => new Set(h.steps));
  }
  return client;
}

/** The steps replayed as the app replays them: with the engine. */
async function replayEngine(source: Mesh, list: readonly Step[], ctx: StepContext = {}): Promise<ReplayResult> {
  const c = engine();
  return replayNative(source, list, null, ctx, c, await steps!);
}

/** One step on a body, as the app does it: by the engine. What it cannot do is thrown. tape: the spots on the body before it. */
async function engineStep(mesh: Mesh, type: string, params: object, { tape, ...ctx }: StepContext = {}): Promise<Mesh & { info: any }> {
  const list = [...(tape?.length ? [{ id: 't', type: 'tape', enabled: true, params: { spots: tape } }] : []), { id: 's', type, enabled: true, params }] as unknown as Step[];
  const { mesh: made, results } = await replayEngine(mesh, list, ctx), r = results.at(-1)!;
  if (r.state !== 'ok') throw Error(r.error);
  return { ...made, info: r.info };
}

/** What a panel asks about a body, as the app asks it. */
const engineAsk = (name: string, mesh: Mesh, params: object = {}) => engine().query(name, mesh, params);
/** Check's report; the wall at every corner. */
const engineCheck = async (mesh: Mesh) => (await engineAsk('check', mesh)).value as import('../src/geometry/repair.ts').ModelCheck;
const engineWalls = async (mesh: Mesh) => new Float32Array((await engineAsk('walls', mesh)).buffers[0]!);

function stopEngine() {
  proc?.stop();
  proc = null;
  client = null;
}

export type EngineTestModule = { built: boolean; replayEngine: typeof replayEngine; engineStep: typeof engineStep; stopEngine: typeof stopEngine; engineClient: typeof engine; engineAsk: typeof engineAsk; engineCheck: typeof engineCheck; engineWalls: typeof engineWalls };
module.exports = { built, replayEngine, engineStep, stopEngine, engineClient: engine, engineAsk, engineCheck, engineWalls };
