// A build with the native engine (Anvil 2.0): replay as it always runs, with
// every step the engine has been given (Port of each menu, one tool at a
// time) run there instead of in the step's own code here. While Anvil moves
// over, the two give the same mesh; tests/engine-native.test.cts checks each.
import { replaySteps, runStep } from '../geometry/engine.ts';
import { joinMeshes } from '../geometry/topology.ts';
import { cutter, windowOutlines, windowsForEngine } from '../geometry/windows.ts';
import { grooveLine } from '../geometry/detail.ts';
import { checkShape, shapeMeshes, shapeUp } from '../geometry/addshape.ts';
import { checkTube, tubeMeshes } from '../geometry/tube.ts';
import { partPieces } from '../geometry/finish.ts';
import { rayCaster } from '../geometry/rays.ts';
import type { ShapeParams } from '../geometry/addshape.ts';
import type { TubeParams } from '../geometry/tube.ts';
import type { AddPartParams } from '../geometry/finish.ts';
import { slicePlane } from '../geometry/engine.ts';
import { VIEW_AXES, checkLineCut, cutRegions } from '../geometry/linecut.ts';
import type { LineCutParams } from '../geometry/linecut.ts';
import type { SliceParams, StepCall } from '../geometry/engine.ts';
import { checkStamp, stampItems } from '../geometry/stamps.ts';
import type { PanelLineOptions } from '../geometry/detail.ts';
import type { StampParams } from '../geometry/stamps.ts';
import { applyMounts } from '../geometry/mounts.ts';
import { interiorPieces } from '../geometry/interior.ts';
import type { SteppedHollowParams } from '../geometry/shellwall.ts';
import { DETAIL_SCALE } from '../geometry/shell.ts';
import type { ClayHollowParams } from '../geometry/clay.ts';
import type { InteriorParams } from '../geometry/interior.ts';
import type { MountsParams } from '../geometry/mounts.ts';
import type { Light, LightsParams } from '../geometry/lights.ts';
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
          // The outlines are sampled here; the engine cuts them exactly when the
          // body is one closed solid, else it says so and the step's own code cuts.
          const p = c.params as WindowsParams;
          if (!(p.recess === undefined || p.recess > 0)) throw Error('Enter how far the recessed windows sink.');
          const { params, panes } = windowsForEngine(p);
          out = await engine.step(c.type, params, c.ctx.tape, c.mesh);
          const info = out.info as { fallback?: boolean } | undefined;
          if (info?.fallback) out = handBack(c, out);
          // The filled windows' panes, joined to the cut body (not when the step's own code cut it all).
          if (!info?.fallback) out = panes.length ? { ...joinMeshes([out, ...panes]), info: { ...(out.info as object), filled: panes.length } } : { ...out, info: { ...(out.info as object), filled: 0 } };
        } else if (c.type === 'mounts') {
          // The tabs' shapes are made here, their outer side reaching well into the wall;
          // the engine trims each under the outside, along the real side wall, and joins it.
          const pieces: { positions: number[]; indices: number[]; side: number }[] = [];
          const shaped = applyMounts(c.mesh, c.params as MountsParams, { overlap: 3, onPiece: (p, side) => pieces.push({ positions: Array.from(p.positions), indices: Array.from(p.indices), side }) });
          out = await engine.step(c.type, { pieces, keep: (c.params as { keep?: number }).keep ?? 0.4 }, c.ctx.tape, c.mesh);
          if ((out.info as { fallback?: boolean } | undefined)?.fallback) out = handBack(c, out);
          else out = { ...out, info: { ...shaped.info, ...(out.info as object), warnings: [...shaped.info.warnings, ...(((out.info as { warnings?: string[] }).warnings) ?? [])] } };
        } else if (c.type === 'addshape' || c.type === 'tube' || c.type === 'addpart') {
          // The pieces are made here (a NACA duct, a tube whose ends reach the body, a
          // part placed); the engine joins them exactly: the gap under them filled,
          // a fillet where they meet, or a pocket with the wall kept behind it.
          let groups: { pieces: Mesh[]; params: object }[] = [];
          let ownCode = false;
          if (c.type === 'addshape') {
            const p = c.params as ShapeParams;
            checkShape(p);
            const up = shapeUp(p);
            const ms = shapeMeshes(p);
            groups = ms.map((m, i) => {
              const w = i === 1 ? [up[0], -up[1], up[2]] : up;
              const into = [-w[0], -w[1], -w[2]];
              const hz = p.size[2]! / 2;
              return {
                pieces: [m],
                params: {
                  mode: p.mode,
                  ...(p.mode === 'add' && p.seat === 'surface' ? { seat: { dir: into, maxGap: Math.max(hz * 2, 3), grid: Math.max(0.05, Math.min(p.size[0]!, p.size[1]!) / 80) } } : {}),
                  ...(p.mode === 'add' && p.fillet ? { fillet: p.fillet } : {}),
                  ...(p.mode === 'cut' && p.cut === 'pocket' ? { pocket: { dir: into, depth: p.depth ?? 0.5, minWall: p.minWall ?? 0.5 } } : {}),
                },
              };
            });
          } else if (c.type === 'tube') {
            const p = c.params as TubeParams;
            checkTube(p);
            const cast = p.reach ? rayCaster(c.mesh.positions, c.mesh.indices) : null;
            groups = [{ pieces: tubeMeshes(p, cast ? (from, dir) => cast(from, dir) : null), params: { mode: p.mode, ...(p.mode === 'add' && p.fillet ? { fillet: p.fillet } : {}) } }];
          } else {
            const p = c.params as AddPartParams;
            const src = c.ctx.parts?.get(p.part);
            // (Its own print, or its file missing: the step's own code says so.)
            if (!src || p.join === false) ownCode = true;
            else groups = [{ pieces: partPieces(src, p.place ?? {}), params: { mode: 'add', ...(p.fill ? { seat: { dir: [0, 0, -1], maxGap: p.fill, grid: 0.08 } } : {}), ...(p.fillet ? { fillet: p.fillet } : {}) } }];
          }
          let m = c.mesh;
          let info: Record<string, unknown> = {};
          let handed = ownCode;
          for (const g of handed ? [] : groups) {
            const r = await engine.step(c.type, { ...g.params, pieces: g.pieces.map((q) => ({ positions: Array.from(q.positions), indices: Array.from(q.indices) })) }, c.ctx.tape, m);
            if ((r.info as { fallback?: boolean } | undefined)?.fallback) {
              handed = true;
              break;
            }
            m = r;
            const ri = r.info as { warnings?: string[]; pieces?: number };
            info = { ...info, ...ri, pieces: ((info.pieces as number) ?? 0) + (ri.pieces ?? 0), warnings: [...((info.warnings as string[]) ?? []), ...(ri.warnings ?? [])] };
          }
          out = handed ? runStep(c) : { ...m, info: c.type === 'addpart' ? { joined: true, ...info } : info };
        } else if (c.type === 'bodyshape' && (c.params as { handles?: unknown[] }).handles?.length) {
          // The % shaping by the step's own code, then the outline's bend in the engine.
          const first = runStep(c);
          out = await engine.step(c.type, c.params, c.ctx.tape, first);
          if ((out.info as { fallback?: boolean } | undefined)?.fallback) out = first;
        } else if (c.type === 'interior') {
          // The tray is made in the engine from the body's own inside; the driver and
          // wheel (made here, as before) stand on it and are joined exactly.
          const p = c.params as InteriorParams;
          let figure: { p: number[]; i: number[] } | undefined, warnings: string[] = [], outline: number[][] | undefined;
          try {
            const pieces = interiorPieces(c.mesh, p);
            outline = pieces.outline.map((q) => [q[0], q[1]]);
            warnings = pieces.warnings.filter((w) => !/No side wall/.test(w));
            if (pieces.tray.length > 1) {
              const j = joinMeshes(pieces.tray.slice(1));
              figure = { p: Array.from(j.positions), i: Array.from(j.indices) };
            }
          } catch {
            // (the engine says what is wrong with the tray)
          }
          out = await engine.step(c.type, { ...p, ...(figure ? { figure } : {}), ...(outline ? { outline } : {}) }, c.ctx.tape, c.mesh);
          if ((out.info as { fallback?: boolean } | undefined)?.fallback) out = handBack(c, out);
          else out = { ...out, info: { ...(out.info as object), warnings: [...warnings, ...(((out.info as { warnings?: string[] }).warnings) ?? [])] } };
        } else if (c.type === 'slice') {
          // The plane as a normal and an offset (n·p = c); the engine splits exactly.
          const p = c.params as SliceParams & { joint?: string };
          const pl = slicePlane(p);
          out = await engine.step(c.type, { ...p, planeN: pl.normal, planeC: -pl.dist(0, 0, 0), axisIndex: 'xyz'.indexOf(p.axis) }, c.ctx.tape, c.mesh);
          if ((out.info as { fallback?: boolean } | undefined)?.fallback) {
            const why = (out.info as { why?: string }).why;
            out = handBack(c, out);
            // (the page's own slice makes no joint: it says so rather than leave it out silently)
            if (p.joint === 'lap' || p.joint === 'pins')
              out = { ...out, info: { ...(out.info as object), warnings: [...(((out.info as { warnings?: string[] }).warnings) ?? []), `No ${p.joint === 'lap' ? 'lap joint' : 'pins'}: ${why ?? 'the body is not one closed solid'}, so this is a plain slice.`] } };
          }
        } else if (c.type === 'linecut') {
          // The line's region (as the step's own code makes it), swept through the body along the view.
          const p = c.params as LineCutParams;
          checkLineCut(p);
          out = await engine.step(c.type, { regions: cutRegions(p), axes: VIEW_AXES[p.view], keepInside: !!(p.closed && p.flip), rim: p.rim !== false }, c.ctx.tape, c.mesh);
          if ((out.info as { fallback?: boolean } | undefined)?.fallback) out = handBack(c, out);
        } else if (c.type === 'stamp') {
          // A stamp is shapes like letters: the engine makes them as it makes text.
          const p = c.params as StampParams & { edges?: string; edgeSize?: number; backing?: boolean; minWall?: number };
          checkStamp(p);
          out = await engine.step(c.type, { texts: stampItems(p), edges: p.edges, edgeSize: p.edgeSize, backing: p.backing, minWall: p.minWall }, c.ctx.tape, c.mesh);
          if ((out.info as { fallback?: boolean } | undefined)?.fallback) out = handBack(c, out);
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
            if (p.facesOf && p.facesOf !== c.mesh.indices.length / 3) throw Error('This step no longer matches the model, because an earlier step changed it. Remove it and make it again.');
            const skins = new Int8Array((await engine.query('skins', c.mesh)).buffers[0]!);
            const points = grooveLine(c.mesh, p, spacing, skins);
            if (!points.length) throw Error('No panel lines found to deepen. Try a wider search or a smaller minimum depth.');
            out = await engine.step(c.type, { points: Array.from({ length: points.length / 6 }, (_, i) => points.slice(i * 6, i * 6 + 6)), spacing, depth: p.depth ?? 0.4, width, profile: p.profile, backing: p.backing ?? false, minWall: p.minWall ?? 0.5 }, c.ctx.tape, c.mesh);
          } else out = await engine.step(c.type, { find: 'ball', radius: p.radius ?? 0.5, min: p.min ?? 0.04, shortest: p.shortest ?? 3, spacing, depth: p.depth ?? 0.4, width, profile: p.profile, backing: p.backing ?? false, minWall: p.minWall ?? 0.5 }, c.ctx.tape, c.mesh);
          if ((out.info as { fallback?: boolean } | undefined)?.fallback) out = handBack(c, out);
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
            // The lamp whose outline the light sits inside (seen along the lamp's facing),
            // and near its plane: a headlight in line with a taillight is not inside it.
            let inside: (typeof lamps)[number] | undefined, nearest = Infinity;
            for (const o of lamps) {
              const c = cutter(o.points, o.normal, 1);
              const x = l.at[0]! * c.u[0] + l.at[1]! * c.u[1] + l.at[2]! * c.u[2], y = l.at[0]! * c.v[0] + l.at[1]! * c.v[1] + l.at[2]! * c.v[2];
              if (!(c.inside2d(x, y) > 0)) continue;
              const n = o.normal;
              let m = 0;
              for (const q of o.points) m += (q[0]! * n[0] + q[1]! * n[1] + q[2]! * n[2]) / o.points.length;
              const off = Math.abs(l.at[0]! * n[0] + l.at[1]! * n[1] + l.at[2]! * n[2] - m);
              if (off < 15 && off < nearest) (nearest = off), (inside = o);
            }
            return inside ? { ...l, outline: inside.points } : l;
          });
          out = await engine.step(c.type, { lights }, c.ctx.tape, c.mesh);
          if ((out.info as { fallback?: boolean } | undefined)?.fallback) out = handBack(c, out);
        } else if (c.type === 'hollow' && !['stepped', 'clay', 'shell', 'field', 'scan'].includes((c.params as { method?: string }).method ?? 'classic')) {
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
          if ((out.info as { fallback?: boolean } | undefined)?.fallback) {
            const why = (out.info as { why?: string }).why;
            out = handBack(c, out);
            // (the page's own floor line is level and has no lip: said, not dropped silently)
            const fp = c.params as { atRear?: number | null; lip?: number | null; openTo?: number | null };
            if (c.type === 'floor' && (fp.atRear != null || fp.lip || fp.openTo != null))
              out = { ...out, info: { ...(out.info as object), warnings: [...(((out.info as { warnings?: string[] }).warnings) ?? []), `The floor line was cut level, with no lip: ${why ?? 'the body is not one closed solid'}.`] } };
          }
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
