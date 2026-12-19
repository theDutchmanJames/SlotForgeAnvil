// A build with the native engine (Anvil 2.0): replay as it always runs, with
// every step the engine has been given (Port of each menu, one tool at a
// time) run there instead of in the step's own code here. While Anvil moves
// over, the two give the same mesh; tests/engine-native.test.cts checks each.
import { replaySteps, runStep } from '../geometry/engine.ts';
import { joinMeshes } from '../geometry/topology.ts';
import { cutter, windowOutlines, windowsForEngine } from '../geometry/windows.ts';
import { grooveLine } from '../geometry/detail.ts';
import { slicePlane } from '../geometry/engine.ts';
import { VIEW_AXES, checkLineCut, cutRegions } from '../geometry/linecut.ts';
import type { LineCutParams } from '../geometry/linecut.ts';
import type { SliceParams } from '../geometry/engine.ts';
import { checkStamp, stampItems } from '../geometry/stamps.ts';
import type { PanelLineOptions } from '../geometry/detail.ts';
import type { StampParams } from '../geometry/stamps.ts';
import { applyMounts } from '../geometry/mounts.ts';
import type { MountsParams } from '../geometry/mounts.ts';
import type { Light, LightsParams } from '../geometry/lights.ts';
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
        } else if (c.type === 'mounts') {
          // The tabs' shapes are made here, their outer side reaching well into the wall;
          // the engine trims each under the outside, along the real side wall, and joins it.
          const pieces: { positions: number[]; indices: number[]; side: number }[] = [];
          const shaped = applyMounts(c.mesh, c.params as MountsParams, { overlap: 3, onPiece: (p, side) => pieces.push({ positions: Array.from(p.positions), indices: Array.from(p.indices), side }) });
          out = await engine.step(c.type, { pieces, keep: (c.params as { keep?: number }).keep ?? 0.4 }, c.ctx.tape, c.mesh);
          if ((out.info as { fallback?: boolean } | undefined)?.fallback) out = runStep(c);
          else out = { ...out, info: { ...shaped.info, ...(out.info as object), warnings: [...shaped.info.warnings, ...(((out.info as { warnings?: string[] }).warnings) ?? [])] } };
        } else if (c.type === 'slice') {
          // The plane as a normal and an offset (n·p = c); the engine splits exactly.
          const p = c.params as SliceParams & { joint?: string };
          const pl = slicePlane(p);
          out = await engine.step(c.type, { ...p, planeN: pl.normal, planeC: -pl.dist(0, 0, 0), axisIndex: 'xyz'.indexOf(p.axis) }, c.ctx.tape, c.mesh);
          if ((out.info as { fallback?: boolean } | undefined)?.fallback) out = runStep(c);
        } else if (c.type === 'linecut') {
          // The line's region (as the step's own code makes it), swept through the body along the view.
          const p = c.params as LineCutParams;
          checkLineCut(p);
          out = await engine.step(c.type, { regions: cutRegions(p), axes: VIEW_AXES[p.view], keepInside: !!(p.closed && p.flip), rim: p.rim !== false }, c.ctx.tape, c.mesh);
          if ((out.info as { fallback?: boolean } | undefined)?.fallback) out = runStep(c);
        } else if (c.type === 'stamp') {
          // A stamp is shapes like letters: the engine makes them as it makes text.
          const p = c.params as StampParams & { edges?: string; edgeSize?: number; backing?: boolean; minWall?: number };
          checkStamp(p);
          out = await engine.step(c.type, { texts: stampItems(p), edges: p.edges, edgeSize: p.edgeSize, backing: p.backing, minWall: p.minWall }, c.ctx.tape, c.mesh);
          if ((out.info as { fallback?: boolean } | undefined)?.fallback) out = runStep(c);
          else out = { ...out, info: { ...(out.info as object), warnings: [...new Set(((out.info as { warnings?: string[] }).warnings) ?? [])] } };
        } else if (c.type === 'panellines' && (c.params as PanelLineOptions).profile) {
          // The grooves are found here; the engine cuts a clean groove along their bottoms.
          const p = c.params as PanelLineOptions;
          const width = p.width ?? 0.4;
          // The engine finds the grooves with a rolling ball (a slot it cannot roll into)
          // on the outer skin, and cuts a clean groove along each one's bottom.
          // (A selection: the grooves found by the old way, inside it.)
          const spacing = Math.max(0.05, width / 3);
          if (p.faces) {
            const skins = new Int8Array((await engine.query('skins', c.mesh)).buffers[0]!);
            const points = grooveLine(c.mesh, p, spacing, skins);
            if (!points.length) throw Error('No panel lines found to deepen. Try a wider search or a smaller minimum depth.');
            out = await engine.step(c.type, { points: Array.from({ length: points.length / 6 }, (_, i) => points.slice(i * 6, i * 6 + 6)), spacing, depth: p.depth ?? 0.4, width, profile: p.profile, backing: false }, c.ctx.tape, c.mesh);
          } else out = await engine.step(c.type, { find: 'ball', radius: p.radius ?? 0.5, min: p.min ?? 0.04, shortest: p.shortest ?? 3, spacing, depth: p.depth ?? 0.4, width, profile: p.profile, backing: false }, c.ctx.tape, c.mesh);
          if ((out.info as { fallback?: boolean } | undefined)?.fallback) out = runStep(c);
        } else if (c.type === 'panellines') {
          // A panel-lines step from Anvil 1 (no groove shape): as it was.
          out = runStep(c);
        } else if (c.type === 'lights') {
          // A light that lights its whole lamp takes the outline of the window marked as
          // a light (in Windows) it was placed inside; the engine cuts exactly when the body is
          // one closed solid, else it says so and the step's own code cuts.
          const win = steps.find((s) => s.type === 'windows' && s.enabled) as { params: WindowsParams } | undefined;
          const lamps = windowOutlines((win?.params.windows ?? []).filter((w) => w.lens));
          const lights = ((c.params as LightsParams).lights ?? []).map((l: Light) => {
            if (l.shape !== 'lamp' || !lamps.length) return l;
            // The lamp whose outline the light sits inside (seen along the lamp's facing).
            const inside = lamps.find((o) => {
              const c = cutter(o.points, o.normal, 1);
              const x = l.at[0]! * c.u[0] + l.at[1]! * c.u[1] + l.at[2]! * c.u[2], y = l.at[0]! * c.v[0] + l.at[1]! * c.v[1] + l.at[2]! * c.v[2];
              return c.inside2d(x, y) > 0;
            });
            return inside ? { ...l, outline: inside.points } : l;
          });
          out = await engine.step(c.type, { lights }, c.ctx.tape, c.mesh);
          if ((out.info as { fallback?: boolean } | undefined)?.fallback) out = runStep(c);
        } else {
          out = await engine.step(c.type, c.params, c.ctx.tape, c.mesh);
          // (An exact step on a body that is not one closed solid hands it back: its own code then.)
          if ((out.info as { fallback?: boolean } | undefined)?.fallback) out = runStep(c);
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
