// The chassis's own file in the engine (engine/src/chassisbody.cpp): sent once and kept there by its
// name, so a question about it, or Make room, only says which file it is and where it stands.
import type { ChassisAsk } from '../geometry/clearance.ts';
import type { Mesh } from '../geometry/types.ts';
import type { EngineClient } from './client.ts';

/** Asks; when the engine does not have the file (any more), it is sent and asked again. files: what is at hand, by name. */
export async function withChassis<T extends { gone: boolean }>(engine: EngineClient, files: Pick<ReadonlyMap<string, Mesh>, 'get'> | undefined, ask: ChassisAsk, run: () => Promise<T>): Promise<T> {
  let r = await run();
  if (!r.gone) return r;
  const id = ask.file!.id, mesh = files?.get(id);
  if (!mesh) throw Error('The chassis this was made for is not in the project any more. Press Make room again under Chassis › Clearance, or remove the step.');
  await engine.query('chassiskeep', mesh, { id });
  r = await run();
  if (r.gone) throw Error('The engine could not keep the chassis. Set the chassis again.');
  return r;
}
