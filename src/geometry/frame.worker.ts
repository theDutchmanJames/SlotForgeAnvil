// Builds a chassis from SlotForge Frame's design with Frame's own builder, in
// its own thread. The page sends the design and where Anvil has the post
// spots; the worker moves Frame's body mounts onto them and builds.
import Module from 'manifold-3d';
import wasmURL from 'manifold-3d/manifold.wasm?url&inline';
import { anvilChassis, applyAnvilSpots, cleanDesign, createEngine, find, on, postsOffTongue, syncReferences } from '../frame-builder.ts';

export interface FrameBuildRequest {
  id: number;
  /** Frame's design, as the chassis file carried it (untrusted: cleaned first). */
  design: unknown;
  /** Anvil's post spots: from the front axle, one per pair or centre post. */
  spots: { along: number; side: number; top?: number }[];
  wheelbase: number;
  /** Where Anvil has the guide: ahead of the front axle, mm. Left out: as in the design. */
  guideAhead?: number;
}
export interface FrameBuildResult {
  id: number;
  error?: string;
  /** The chassis and pod as one model, in the car frame with its origin at the front axle. */
  positions?: Float32Array;
  indices?: Uint32Array;
  /** Where each spot's mount ends now, above the track (a mount on a kick-up ends higher). */
  tops?: number[];
  /** Frame's checks that failed, such as a mount standing off the plate. */
  notes?: string[];
  /** Where the guide ended up, ahead of the front axle. */
  guideAhead?: number;
  /** The spots as built: Frame moves a post off a sprung guide tongue to behind its root. */
  spots?: { along: number; side: number }[];
  /** How many posts Frame moved off the guide tongue. */
  offTongue?: number;
}

const ready = (async () => {
  const wasmBinary = await (await fetch(wasmURL)).arrayBuffer();
  // (manifold-3d's types leave out the Emscripten options, such as wasmBinary.)
  const wasm = await Module({ wasmBinary, locateFile: () => wasmURL } as Parameters<typeof Module>[0]);
  wasm.setup();
  return createEngine(wasm);
})();

onmessage = async ({ data }: MessageEvent<FrameBuildRequest>) => {
  const { id, design, spots, wheelbase, guideAhead } = data;
  try {
    const engine = await ready;
    const d = cleanDesign(design);
    // Only the chassis is built: a body loaded in Frame is not needed here.
    d.body = undefined;
    if (spots.length) applyAnvilSpots(d, spots, wheelbase);
    // The guide holder moved in Anvil: its boss, plate or tongue are built round it.
    const guide = find(d.chassis, 'guide');
    let offTongue = 0;
    if (guideAhead != null && on(guide) && guide.params.along !== -guideAhead) guide.params.along = -guideAhead;
    // Frame's rule after the guide moves: no body post on a sprung guide tongue.
    if (on(guide)) offTongue = postsOffTongue(d) || 0;
    // Features anchored to an axle keep their new place (Frame does this on every change).
    syncReferences(d);
    const built = engine.build(d);
    const { chassis, mesh } = anvilChassis(d, built);
    const notes = (built.notes ?? []).filter((n: { ok: boolean }) => !n.ok).map((n: { title: string }) => n.title);
    const out: FrameBuildResult = { id, positions: mesh.positions, indices: mesh.indices, tops: chassis.posts.map((p: { top: number }) => p.top), notes, guideAhead: chassis.guideAhead, spots: chassis.posts.map((p: { along: number; side: number }) => ({ along: p.along, side: p.side })), offTongue };
    // The worker's postMessage (the dom library only knows the window's).
    (postMessage as (message: unknown, transfer: Transferable[]) => void)(out, [mesh.positions.buffer, mesh.indices.buffer]);
  } catch (e) {
    postMessage({ id, error: (e as Error)?.message ?? String(e) } satisfies FrameBuildResult);
  }
};
