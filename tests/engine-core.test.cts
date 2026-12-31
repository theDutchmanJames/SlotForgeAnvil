'use strict';
// The safety net under Anvil's engine: every step on five made-up bodies, bare and with masking tape,
// replayed as the app does it (replayNative). TODAY below says what is not right yet in each case: a step
// that gets worse fails here, and one that got better fails too, until it is taken off the table. So the
// table only shrinks, down to a table of dots.
//   one step:           node --test --test-name-pattern="arches" tests/engine-core.test.cts
//   the whole table:    ANVIL_TABLE=1 in front of it prints each line as it is now;
//                       ANVIL_TABLE=why also says, for each case, what was measured and how long it took
//   fewer at a time:    ANVIL_ENGINES=1 (four parts run at the same time, each with an engine of its own)
// For each step the net measures on the result that the work was done, and how much (`work` in its row): that a
// body is closed and nothing else moved says nothing of a step that did nothing.
// Skipped when the engine is not built (npm run engine).
const { describe, test, after }: typeof import('node:test') = require('node:test');
const assert: typeof import('node:assert/strict') = require('node:assert/strict');
const { availableParallelism }: typeof import('node:os') = require('node:os');
const { Worker, isMainThread, parentPort }: typeof import('node:worker_threads') = require('node:worker_threads');
const { EngineProcess, enginePath }: import('../desktop/engine-process.cts').EngineProcessModule = require('../desktop/engine-process.cts');
const { EngineClient }: typeof import('../src/engine-native/client.ts') = require('../src/engine-native/client.ts');
const { replayNative }: typeof import('../src/engine-native/replay.ts') = require('../src/engine-native/replay.ts');
const { meshStats }: typeof import('../src/geometry/engine.ts') = require('../src/geometry/engine.ts');
const { onProgress }: typeof import('../src/geometry/progress.ts') = require('../src/geometry/progress.ts');
const { volume }: typeof import('../src/geometry/shell.ts') = require('../src/geometry/shell.ts');
const { nearestPoint, rayCaster }: typeof import('../src/geometry/rays.ts') = require('../src/geometry/rays.ts');
const { masterParams }: typeof import('../src/geometry/masterhollow.ts') = require('../src/geometry/masterhollow.ts');
const { STAMP_DEFAULTS }: typeof import('../src/geometry/stamps.ts') = require('../src/geometry/stamps.ts');
const { POST_TYPES }: typeof import('../src/geometry/posts.ts') = require('../src/geometry/posts.ts');
const { LEDS, lampSizes }: typeof import('../src/geometry/lamplist.ts') = require('../src/geometry/lamplist.ts');
const { STEP_NAMES }: typeof import('../src/project.ts') = require('../src/project.ts');
const { carPieces }: import('./shapes.cts').ShapesModule = require('./shapes.cts');
type Mesh = { positions: Float32Array; indices: Uint32Array };
type P3 = [number, number, number];
type Tape = { at: P3; r: number }[];

// ------------------------------------------------------------ the table
// For each body two cases: bare, and with tape. The last column: the page still makes the shapes that the engine then uses.
//   B  the engine handed the step back, and the page's old code did it
//   P  the page's old code did it, or did a part of it first
//   R  refused with a message
//   N  nothing was done, though the step gave no error
//   w  something was done, but not what was asked (ANVIL_TABLE=why says what was measured)
//   o  open edges where the body should be closed     x  edges with more than two triangles
//   c  more loose parts than there should be: what was added is not joined
//   i  the result is inside out                       t  the outside under the tape did not stay (0.045 mm)
//   f  something far from the work changed            Z  an empty body, or corners that are no numbers
//   X  the engine stopped
//   .  as it should be                                -  not tried (it takes long, or it is as in another case)
// What is behind them today:
// - What adds.cpp adds is done by the engine on every body, tape or not. An interior in a
//   single skin stays loose, as it is meant: there is no wall to join it to, and the user is told.
// - An exact step hands every body back that is not one closed solid (open, holes, skin, inside out). The old code then
//   often leaves the cut open, leaves out the level edge, and joins nothing: what it adds only lies there. (The cuts in
//   cuts.cpp do every body now; glue tabs in a single skin stay loose, as the user is told.) Unpost, unaxle, archflare and thicken refuse such a body.
//   Inside out alone is no trouble for addshape, tube, addpart, interior and unaxle.
// - Addshape and tube hand back for tape alone. The old code then leaves a closed car open, or with loose parts.
//   It cuts no pocket under tape or in a single skin.
// - Nothing in this table is handed back any more, orient, scale and bodyshape by percent included. Never sent
//   to the engine: a part as its own print.
// - What details.cpp does (text, stamps, panel lines) is done by the engine on every body, tape or not.
// - Tape never reaches addpart, archflare, symmetrize, round, rebuild, printable
//   and bodyshape, so they work right through it. Posts, tabs and interior do not get it either, but the outside stays there.
// - Delete cuts along the edge of the tape: a spot in the middle of what goes stays there by itself.
// - The Hollows do not hold tape on a body that is not closed (seen here, the cause not looked for), and thicken not on a closed one.
// - On a body that is inside out: hammer goes
//   the wrong way; unpost says the post is gone, but it still stands, with a dent in the roof over it; thicken does
//   nothing and does not say so; repair does not turn it when it has a small hole too (a second repair does).
// - Rebuild eats a single skin away at its edge. Scansmooth pulls open edges further than its tolerance.
const BODIES = ['closed', 'open', 'holes', 'skin', 'inside out'] as const;
// Lamps is still being worked on, so its rows stand by themselves: only these lines, lampOn, `lamp` in look, and the two rows at the end of ROWS are about it.
// N: on a body that is not one closed solid no lamp is cut (it does say so).
// With tape on the lamp nothing is cut and it says why, as it is meant: a lamp cut beside tape is not tried here.
const LAMPS = `
lamps glass        | .    .    | N    N    | N    N    | N    N    | N    N    |
lamps led          | .    .    | N    N    | N    N    | N    N    | N    N    |
`;
const TODAY = `
hollow classic     | .    .    | .    t    | .    t    | .    t    | .    .    |
hollow stepped     | .    .    | -    -    | -    -    | -    -    | -    -    |
hollow clay        | .    .    | -    -    | -    -    | -    -    | -    -    |
hollow shell       | .    .    | .    t    | -    -    | -    -    | -    -    |
hollow field       | .    .    | .    t    | -    -    | -    -    | -    -    |
hollow scan        | .    .    | .    t    | -    -    | -    -    | -    -    |
hollow master      | .    .    | -    -    | -    -    | -    -    | -    -    |
arches             | .    .    | .    .    | .    .    | .    .    | .    .    |
guidecut           | .    .    | .    .    | .    .    | .    .    | .    .    |
makeroom           | .    .    | .    .    | .    .    | .    .    | .    .    |
floor cut          | .    .    | .    .    | .    .    | .    .    | .    .    |
floor rake and lip | .    .    | .    .    | .    .    | .    .    | .    .    |
floor squish       | .    .    | .    .    | .    .    | .    .    | .    .    |
slice one side     | .    .    | .    .    | .    .    | .    .    | .    .    |
slice lap          | .    .    | .    .    | .    .    | .    .    | .    .    |
slice pins         | .    .    | .    .    | .    .    | .    .    | .    .    |
slice glue tabs    | .    .    | .    .    | .    .    | c    c    | .    .    |
cutoff             | .    .    | .    .    | .    .    | .    .    | .    .    |
cutoff glue tabs   | .    .    | .    .    | .    .    | c    c    | .    .    |
linecut            | .    .    | .    .    | .    .    | .    .    | .    .    | shapes
linecut outline    | .    .    | .    .    | .    .    | .    .    | .    .    | shapes
chop               | .    .    | .    .    | .    .    | .    .    | .    .    |
windows            | .    .    | .    .    | .    .    | .    .    | .    .    |
windows level edge | .    .    | .    .    | .    .    | w    w    | .    .    |
text               | .    .    | .    .    | .    .    | .    .    | .    .    |
stamp              | .    .    | .    .    | .    .    | .    .    | .    .    |
panellines         | .    .    | .    .    | .    .    | .    .    | .    .    |
panellines picked  | .    .    | .    .    | .    .    | .    .    | .    .    |
panellines old     | .    .    | .    .    | .    .    | .    .    | .    .    |
addshape           | .    .    | .    .    | .    .    | .    .    | .    .    |
addshape pocket    | .    .    | .    .    | .    .    | .    .    | .    .    |
tube               | .    .    | .    .    | .    .    | .    .    | .    .    |
addpart            | .    .    | .    .    | .    .    | .    .    | .    .    |
addpart own print  | .    .    | .    .    | .    .    | .    .    | .    .    |
raise              | .    .    | .    .    | .    .    | .    .    | .    .    |
raise soft         | .    .    | .    .    | .    .    | .    .    | .    .    |
interior           | .    .    | .    .    | .    .    | c    c    | .    .    |
posts              | .    .    | .    .    | .    .    | c    c    | .    .    |
mounts             | .    .    | .    .    | .    .    | c    c    | .    .    |
unpost             | .    .    | R    R    | R    R    | R    R    | wcf  wcf  |
unaxle             | .    .    | R    R    | R    R    | R    R    | .    .    |
archflare          | .    t    | R    R    | R    R    | R    R    | R    R    |
delete             | .    .    | .    .    | .    .    | .    .    | .    .    |
delete and close   | .    .    | .    .    | .    .    | .    .    | .    .    |
delete drawn       | .    .    | .    .    | .    .    | .    .    | .    .    |
delete drawn and close | .    .    | .    .    | .    .    | .    .    | .    .    |
fill               | .    .    | .    .    | .    .    | .    .    | .    .    |
repair             | .    .    | .    .    | .    .    | .    .    | w    w    |
rebuild            | .    t    | .    t    | .    t    | cf   ctf  | .    t    |
printable          | .    t    | -    -    | -    -    | -    -    | -    -    |
reduce             | .    .    | .    .    | .    .    | .    .    | .    .    |
symmetrize         | .    t    | .    t    | .    t    | .    t    | .    t    |
solid              | .    .    | .    .    | .    .    | .    .    | .    .    |
thicken            | .    t    | R    R    | R    R    | R    R    | N    N    |
smooth drawn       | .    .    | .    .    | .    .    | .    .    | .    .    |
smooth             | .    .    | .    .    | .    .    | .    .    | .    .    |
scansmooth         | .    .    | f    f    | f    f    | f    f    | .    .    |
hammer             | .    .    | .    .    | .    .    | .    .    | w    w    |
round              | .    t    | .    t    | .    t    | .    t    | .    t    |
stretch            | .    .    | .    .    | .    .    | .    .    | .    .    |
stretch wider      | .    .    | .    .    | .    .    | .    .    | .    .    |
bodyshape percent  | .    t    | .    t    | .    t    | .    t    | .    t    |
bodyshape outline  | .    t    | .    t    | .    t    | .    t    | .    t    |
orient             | .    .    | .    .    | .    .    | .    .    | .    .    |
scale              | .    .    | .    .    | .    .    | .    .    | .    .    |
`;
/** In how many cases each letter stands. These numbers may only go down. */
const MOST: Record<string, number> = { R: 26, N: 18, w: 8, o: 0, c: 14, t: 34, f: 10 };

// ------------------------------------------------------------ the bodies
interface Family {
  bodies: Record<(typeof BODIES)[number], Mesh>;
  /** Places on it: the bonnet, the right door, the roof. */
  bonnet: P3; door: P3; roof: P3;
  tape: Tape;
  /** Where the body with holes has its gaps. */
  gaps: P3[];
}
const flat = (list: readonly P3[][]) => [Float64Array.from(list.flat(2)), Uint32Array.from(list.map((_, i) => list.slice(0, i).reduce((n, l) => n + l.length, 0)))] as const;
const block = (a: P3, b: P3): P3[] => [a[0], b[0]].flatMap((x) => [a[1], b[1]].flatMap((y) => [a[2], b[2]].map((z): P3 => [x, y, z])));
const drum = (r: number, a: P3, long: P3): P3[] => Array.from({ length: 24 }, (_, i) => (i * Math.PI) / 12).flatMap((t) => [0, 1].map((e): P3 => (long[2] ? [a[0] + r * Math.cos(t), a[1] + r * Math.sin(t), a[2] + e * long[2]] : [a[0] + r * Math.cos(t), a[1] + e * long[1], a[2] + r * Math.sin(t)])));
const WALL = 1.2, WELL = 22.8, LONG = 5;

/** Every edge longer than `most` halved until none is left; neighbours stay joined. */
function finer(m: { positions: Float64Array; triangles: Uint32Array }, most: number): Mesh {
  const P = Array.from(m.positions);
  let T = Array.from(m.triangles);
  for (;;) {
    const mid = new Map<number, number>(), next: number[] = [];
    const half = (a: number, b: number) => {
      const k = a < b ? a * 2 ** 26 + b : b * 2 ** 26 + a;
      const d = Math.hypot(P[a * 3]! - P[b * 3]!, P[a * 3 + 1]! - P[b * 3 + 1]!, P[a * 3 + 2]! - P[b * 3 + 2]!);
      if (d <= most) return -1;
      if (!mid.has(k)) mid.set(k, P.length / 3), P.push((P[a * 3]! + P[b * 3]!) / 2, (P[a * 3 + 1]! + P[b * 3 + 1]!) / 2, (P[a * 3 + 2]! + P[b * 3 + 2]!) / 2);
      return mid.get(k)!;
    };
    for (let t = 0; t < T.length; t += 3) {
      const c = [T[t]!, T[t + 1]!, T[t + 2]!], h = [half(c[0]!, c[1]!), half(c[1]!, c[2]!), half(c[2]!, c[0]!)], n = h.filter((x) => x >= 0).length;
      if (n === 0) next.push(...c);
      else if (n === 3) next.push(c[0]!, h[0]!, h[2]!, h[0]!, c[1]!, h[1]!, h[2]!, h[1]!, c[2]!, h[0]!, h[1]!, h[2]!);
      else if (n === 1) {
        const k = h.findIndex((x) => x >= 0), [a, b, d] = [c[k]!, c[(k + 1) % 3]!, c[(k + 2) % 3]!];
        next.push(a, h[k]!, d, h[k]!, b, d);
      } else {
        const k = h.findIndex((x) => x < 0), [a, b, d] = [c[k]!, c[(k + 1) % 3]!, c[(k + 2) % 3]!], q = h[(k + 1) % 3]!, r = h[(k + 2) % 3]!;
        next.push(a, b, q, a, q, r, r, q, d);
      }
    }
    if (!mid.size) return { positions: Float32Array.from(P), indices: Uint32Array.from(T) };
    T = next;
  }
}
/** Without the triangles that `drop` names, and without the corners nobody uses then. */
function without(m: Mesh, drop: (a: number[], b: number[], c: number[]) => boolean): Mesh {
  const at = (v: number) => [m.positions[v * 3]!, m.positions[v * 3 + 1]!, m.positions[v * 3 + 2]!];
  const now = new Map<number, number>(), pos: number[] = [], idx: number[] = [];
  for (let t = 0; t < m.indices.length; t += 3) {
    const c = [m.indices[t]!, m.indices[t + 1]!, m.indices[t + 2]!];
    if (drop(at(c[0]!), at(c[1]!), at(c[2]!))) continue;
    for (const v of c) {
      if (!now.has(v)) now.set(v, pos.length / 3), pos.push(...at(v));
      idx.push(now.get(v)!);
    }
  }
  return { positions: Float32Array.from(pos), indices: Uint32Array.from(idx) };
}

/** A car 77 mm long with walls (a post on its roof and axle ends in its rear wells), or solid (its windows sunk, a panel line down its right door) and `u` times that size. */
async function family(c: InstanceType<typeof EngineClient>, solid: boolean, u = 1): Promise<Family> {
  const small = (l: readonly (readonly number[])[]) => l.map((p) => p.map((v) => v * 0.6 * u) as P3), make = (l: P3[][]) => c.hulls(...flat(l));
  const { add: pieces, cut } = carPieces(), add = pieces.map((l) => small(l.length > 99 ? l.filter((_, i) => i % 4 === 1 || i % 4 === 2) : l)), wells = cut.wells.map(small);
  let whole = await c.subtract(await c.union(await make(add)), await make([...(solid ? [...Object.values(cut.windows).map(small), block([1.8, 14.83 * u - 0.35, 3 * u], [2.2, 99, 10 * u])] : []), ...wells, small(cut.floor)]));
  if (!solid) {
    // The inside: the same pieces, each a wall smaller all round and carried on down, less the wells with a wall round them.
    const inner = add.map((piece, i) => {
      const lo = [0, 1, 2].map((k) => Math.min(...piece.map((p) => p[k]!))), hi = [0, 1, 2].map((k) => Math.max(...piece.map((p) => p[k]!)));
      return piece.map((p) => p.map((v, k) => (k === 2 && v < (lo[2]! + hi[2]!) / 2 ? (i ? 8.4 : -3) : (lo[k]! + hi[k]!) / 2 + (v - (lo[k]! + hi[k]!) / 2) * (1 - (2 * WALL) / (hi[k]! - lo[k]!)))) as P3);
    });
    whole = await c.subtract(whole, [await c.subtract(await c.union(await make(inner)), await make([-WELL, WELL].flatMap((x) => [-1, 1].map((s) => drum(6 + WALL, [x, s * (8.4 - WALL), 3], [0, s * 20, 0])))))]);
    whole = await c.union([whole, ...(await make([drum(1.8, [7, 0, 3], [0, 0, 18.5]), ...[-1, 1].map((s) => drum(1.2, [WELL, s * 8, 3], [0, s * 2.5, 0]))]))]);
  }
  const cutAt = async (z: number) => {
    const m = finer(await c.mesh(await c.subtract(whole, await make([block([-99, -99, -9], [99, 99, z])]))), LONG);
    return without(m, (...t) => t.every((p) => Math.abs(p[2]! - z) < 1e-4));
  };
  const closed = finer(await c.mesh(whole), LONG), ray = rayCaster(closed.positions, closed.indices);
  const above = (x: number, y: number): P3 => [x, y, 60 - ray([x, y, 60], [0, 0, -1])], beside = (x: number, z: number): P3 => [x, 60 - ray([x, 60, z], [0, -1, 0]), z];
  const bonnet = above(-29 * u, 1), roof = above(3 * u, 1), door = beside(0, 7.2 * u);
  // (Two gaps in the outside, away from where the steps work: beside the nose and on the tail.)
  const near = (p: number[], q: number[], r: number) => Math.hypot(p[0]! - q[0]!, p[1]! - q[1]!, p[2]! - q[2]!) < r;
  const gaps = [[-33, 13.8, 5.4], [35, 4, 11]].map((l) => l.map((v) => v * u)).map((q) => {
    let best = q as P3, d = Infinity;
    for (let v = 0; v < closed.positions.length; v += 3) {
      const p = [...closed.positions.subarray(v, v + 3)] as P3, e = Math.hypot(p[0]! - q[0]!, p[1]! - q[1]!, p[2]! - q[2]!);
      if (e < d) (d = e), (best = p);
    }
    return best;
  });
  let bare: Mesh;
  if (solid) bare = await cutAt(7 * u);
  else {
    // One single skin: the outside alone.
    const full = await c.subtract(await c.union(await make(add)), await make([...wells, block([-99, -99, -9], [99, 99, 2.4])]));
    bare = without(finer(await c.mesh(full), LONG), (...t) => t.every((p) => Math.abs(p[2]! - 2.4) < 1e-4));
  }
  const turned = Uint32Array.from(closed.indices);
  for (let t = 0; t < turned.length; t += 3) [turned[t + 1], turned[t + 2]] = [turned[t + 2]!, turned[t + 1]!];
  return {
    bodies: { closed, open: await cutAt(2.4 * u), holes: without(closed, (...t) => gaps.some((g) => t.some((p) => near(p, g, 0.01)))), skin: bare, 'inside out': { positions: closed.positions, indices: turned } },
    bonnet, door, roof, gaps,
    tape: [
      { at: [bonnet[0] + 1.5, bonnet[1] + 1, bonnet[2]], r: 1.5 },
      { at: [door[0] + 2, door[1], door[2] + 1], r: Math.min(1.5, 1.8 * u) },
      { at: above(roof[0] - 2 * u, 1), r: 2 * u },
      { at: beside(-WELL * u, 9.5 * u), r: 1.5 * u },
      { at: beside(11 * u, 3.6 * u), r: 1.2 },
      { at: beside(31 * u, 6.6 * u), r: 1.2 },
    ],
  };
}

// ------------------------------------------------------------ the steps
type Hollow = import('../src/geometry/shell.ts').HollowParams;
type Slice = import('../src/geometry/engine.ts').SliceParams;
type Shape = import('../src/geometry/bodyshape.ts').BodyShapeParams;
/** What each step is set with, so that a setting with a wrong name or a missing one is found by the type check. (The engine's own settings, that the page has no type for, are written out here.) */
interface Params {
  hollow: ({ method: 'classic'; wall: number } & Hollow) | import('../src/geometry/shellwall.ts').SteppedHollowParams & Pick<Hollow, 'detail'> | ({ method: 'clay' } & import('../src/geometry/clay.ts').ClayHollowParams & Pick<Hollow, 'detail'>) | { method: 'shell'; wall: number; chassis: null; detail: string } | { method: 'field' | 'scan'; wall: number; detail: number } | import('../src/geometry/masterhollow.ts').MasterParams;
  arches: import('../src/geometry/arches.ts').ArchCutParams;
  guidecut: import('../src/geometry/arches.ts').GuideCutParams;
  makeroom: import('../src/geometry/clearance.ts').MakeRoomParams;
  floor: import('../src/geometry/shell.ts').FloorParams;
  slice: Slice & ({ joint?: undefined } | { joint: 'lap'; wall: number; lapDepth: number; clearance: number } | { joint: 'pins'; pins: number; pinDiameter: number; pinLength: number; clearance: number });
  cutoff: import('../src/geometry/cutoff.ts').CutoffParams;
  linecut: import('../src/geometry/linecut.ts').LineCutParams;
  chop: import('../src/geometry/chop.ts').ChopParams;
  windows: import('../src/geometry/windows.ts').WindowsParams;
  text: import('../src/geometry/detail.ts').TextOptions;
  stamp: import('../src/geometry/stamps.ts').StampParams;
  panellines: import('../src/geometry/detail.ts').PanelLineOptions;
  addshape: import('../src/geometry/addshape.ts').ShapeParams;
  tube: import('../src/geometry/tube.ts').TubeParams;
  addpart: import('../src/geometry/finish.ts').AddPartParams;
  raise: import('../src/geometry/raise.ts').RaiseParams;
  interior: import('../src/geometry/interior.ts').InteriorParams;
  posts: import('../src/geometry/posts.ts').PostsParams;
  mounts: import('../src/geometry/mounts.ts').MountsParams;
  unpost: { spots: { at: P3; normal: P3 }[] };
  unaxle: { arches: { x: number; width: number; top: number }[] };
  archflare: { style: 'lip'; width: number; thick: number; open: boolean; arches: { name: string; x: number; width: number; top: number; out: number }[] };
  delete: import('../src/geometry/engine.ts').DeleteParams;
  fill: import('../src/geometry/repair.ts').FillParams & { density: 'match' };
  repair: import('../src/geometry/repair.ts').RepairOptions & { stitch: boolean };
  rebuild: import('../src/geometry/rebuild.ts').RebuildParams;
  printable: import('../src/geometry/rebuild.ts').RebuildParams;
  reduce: import('../src/geometry/reduce.ts').ReduceOptions;
  symmetrize: import('../src/geometry/symmetry.ts').SymmetrizeParams;
  solid: import('../src/geometry/solid.ts').SolidParams;
  thicken: { min: number; wall: number };
  smooth: import('../src/geometry/finish.ts').SmoothParams;
  scansmooth: import('../src/geometry/denoise.ts').ScanSmoothParams;
  hammer: import('../src/geometry/hammer.ts').HammerOptions;
  round: import('../src/geometry/roundedge.ts').RoundParams;
  stretch: import('../src/geometry/arches.ts').StretchParams;
  bodyshape: Shape & { handles?: { from: P3; to: P3 }[]; reach?: number; pins?: P3[] };
  orient: import('../src/geometry/engine.ts').OrientParams;
  scale: import('../src/geometry/engine.ts').ScaleParams;
  lamps: import('../src/geometry/trace.ts').LampsParams;
}
type Near = (p: ArrayLike<number>) => boolean;
interface RowOf<K extends keyof Params> {
  type: K;
  /** Which kind of it; its name in the table is the two together. */
  kind?: string;
  part: string;
  /** On the solid car, or on a tiny solid one (the Hollows, whose work grows with the size). */
  solid?: 'full' | 'tiny';
  p: (f: Family, m: Mesh) => Params[K];
  /** The proof that it did what was asked: measured on the result, on every body. */
  work: (k: Look) => void;
  /** What is done to the body first, so that there is something to do. */
  first?: (f: Family, m: Mesh) => Mesh;
  /** Where it may change the body (left out: anywhere). */
  near?: (f: Family) => Near;
  /** How far the rest may stray (mm). */
  loose?: number;
  /** It leaves this opening by design. */
  opens?: boolean;
  /** Afterwards the body is closed, whatever it was. */
  closes?: boolean;
  /** How many loose parts more there are afterwards. */
  more?: number;
  /** It changes the inside or the whole mesh: far away, only the outside is judged. */
  outside?: boolean;
  /** It may close the gaps of the body with holes. */
  mends?: boolean;
  /** The part that stays, with its tape (left out: all of it). */
  stays?: Near;
  /** Tried on these cases alone, as it takes long (the others stand in the table as -). */
  only?: readonly string[];
  /** It moves the body: where each point of it goes. `near` is then a place on the result, and nothing is judged there. */
  to?: (m: Mesh) => (p: ArrayLike<number>) => P3;
}
type Row = { [K in keyof Params]: RowOf<K> }[keyof Params];
const nameOf = (r: Row) => r.type + (r.kind ? ` ${r.kind}` : '');
const ball = (at: (f: Family) => P3, r: number) => (f: Family): Near => { const c = at(f); return (p) => Math.hypot(p[0]! - c[0], p[1]! - c[1], p[2]! - c[2]) < r; };
const slab = (k: number, lo: number, hi: number) => (): Near => (p) => p[k]! > lo && p[k]! < hi;
const by = (f: (p: ArrayLike<number>) => boolean) => () => f;
const door = (f: Family) => f.door, bonnet = (f: Family) => f.bonnet, roof = (f: Family) => f.roof;
/** A square on the door: its corners on the surface. */
const onDoor = (f: Family, m: Mesh, w: number, h: number): P3[] => {
  const ray = rayCaster(m.positions, m.indices);
  return [[-w, -h], [w, -h], [w, h], [-w, h]].map(([a, b]) => [f.door[0] + a!, 60 - ray([f.door[0] + a!, 60, f.door[2] + b!], [0, -1, 0]), f.door[2] + b!]);
};
const windowOf = (f: Family, m: Mesh): Params['windows'] => ({ windows: [{ id: 'w', name: 'Door', points: onDoor(f, m, 3, 1.8), corners: [true, true, true, true], normal: [0, 1, 0], state: 'open', glass: 'inside' }], minWall: 0.6 });
/** The bonnet's triangles round its spot, corner by corner. */
const area = (f: Family, m: Mesh) => {
  const out: number[] = [];
  for (let t = 0; t < m.indices.length; t += 3) {
    const c = [0, 1, 2].map((k) => [...m.positions.subarray(m.indices[t + k]! * 3, m.indices[t + k]! * 3 + 3)]);
    if (c.every((p) => Math.hypot(p[0]! - f.bonnet[0], p[1]! - f.bonnet[1], p[2]! - f.bonnet[2]) < 5 && p[2]! > f.bonnet[2] - 0.7)) out.push(...c.flat());
  }
  return { area: out };
};
/** The same triangles as Delete has them: from, how many. */
const picked = (f: Family, m: Mesh) => {
  const out: number[] = [];
  for (let t = 0; t < m.indices.length; t += 3) if ([0, 1, 2].every((k) => Math.hypot(...f.bonnet.map((v, a) => v - m.positions[m.indices[t + k]! * 3 + a]!)) < 6)) out.push(t / 3, 1);
  return out;
};
/** The same place, drawn round from above. */
const drawn = (f: Family) => ({ line: Array.from({ length: 24 }, (_, i) => [f.bonnet[0] + 5 * Math.cos((i * Math.PI) / 12), f.bonnet[1] + 5 * Math.sin((i * Math.PI) / 12), 60]).flat(), view: [0, 0, -1] });
const lampOn = (make: 'glass' | 'led') => (f: Family, m: Mesh): Params['lamps'] => {
  const ray = rayCaster(m.positions, m.indices);
  return { sizes: lampSizes('resin'), lamps: [{ id: 'l', name: 'Lamp', make, normal: [0, 1, 0], led: LEDS['1.8'], points: Array.from({ length: 24 }, (_, i): P3 => {
    const a = (i * Math.PI) / 12, x = f.door[0] + 2.2 * Math.cos(a), z = f.door[2] + 2.2 * Math.sin(a);
    return [x, 60 - ray([x, 60, z], [0, -1, 0]), z];
  }) }] };
};
/** Something to repair: the roof's front cut loose from the rest, though it still lies there, one triangle twice, and a small hole in the left door. */
function broken(f: Family, m: Mesh): Mesh {
  const P = Array.from(m.positions), T: number[] = [], own = new Map<number, number>(), at = (v: number) => P.slice(v * 3, v * 3 + 3), I = m.indices;
  const mids = Array.from({ length: I.length / 3 }, (_, t) => [0, 1, 2].map((k) => (at(I[t * 3]!)[k]! + at(I[t * 3 + 1]!)[k]! + at(I[t * 3 + 2]!)[k]!) / 3));
  const from = (q: P3) => mids.map((c) => Math.hypot(...c.map((v, k) => v - q[k]!)));
  const loose = from([f.roof[0] + 5, -4, f.roof[2]]), hole = from([f.door[0], -f.door[1], f.door[2]]), pierced = hole.indexOf(Math.min(...hole)), twice = loose.indexOf(Math.min(...loose));
  mids.forEach((c, t) => {
    let v = [I[t * 3]!, I[t * 3 + 1]!, I[t * 3 + 2]!];
    if (loose[t]! < 4) v = v.map((x) => own.get(x) ?? (own.set(x, P.length / 3), P.push(...at(x)), own.get(x)!));
    if (t !== pierced) return void T.push(...v, ...(t === twice ? v : []));
    const n = P.length / 3;
    for (const x of v) P.push(...at(x).map((a, k) => c[k]! + 0.05 * (a - c[k]!)));
    for (const k of [0, 1, 2]) T.push(v[k]!, v[(k + 1) % 3]!, n + ((k + 1) % 3), v[k]!, n + ((k + 1) % 3), n + k);
  });
  return { positions: Float32Array.from(P), indices: Uint32Array.from(T) };
}
/** A bump on the bonnet's left and one on the roof's right, 0.8 mm high: the two sides differ. */
const BUMPS = [[-28, -6], [12, 5]] as const;
function uneven(f: Family, m: Mesh): Mesh {
  const P = Float32Array.from(m.positions);
  for (let v = 0; v < P.length; v += 3) for (const [x, y] of BUMPS) { const d = Math.hypot(P[v]! - x, P[v + 1]! - y) / 4.5; if (d < 1 && P[v + 2]! > f.bonnet[2] - 3) P[v + 2]! += 0.8 * (1 - d * d); }
  return { positions: P, indices: m.indices };
}
const TAIL = 30.5;
const tail = { cuts: [{ at: [TAIL, 0, 7], normal: [1, 0, 0], up: [0, 0, 1], w: 60, h: 40 }] };
const across = { axis: 'x', at: 14, gap: 10 };
const TABS = [{ s: 0.1 }, { s: 0.35 }, { s: 0.6 }, { s: 0.85 }];
/** The piece behind this plane goes 10 mm back. */
const apart = (at: number) => () => (p: ArrayLike<number>): P3 => [p[0]! + (p[0]! > at ? 10 : 0), p[1]!, p[2]!];
const grooves = { profile: 'v', depth: 0.5, width: 0.4, radius: 0.8, min: 0.04, shortest: 1 } as const;
const TINY = 0.45;
/** The lower edge and the wheel wells, which a Hollow opens. */
const opened: Near = (p) => p[2]! < 4 * TINY || (p[2]! < 10.5 * TINY && Math.abs(Math.abs(p[0]!) - WELL * TINY) < 7.5 * TINY);
/** The wall over the driver, from the outside in, and that there is room under it. */
const walled = (least: number, most: number) => (k: Look) => {
  const from = [TINY * 5, -1.5] as const, top = k.now.top(...from), wall = 0.02 + k.now.ray([...from, top - 0.02], [0, 0, -1]);
  k.is('outside lower', k.was.top(...from) - top, -0.12, 0.12), k.is('wall at the roof', wall, least, most), k.is('room under it', k.now.ray([...from, top - wall - 0.02], [0, 0, -1]), 3, Infinity);
};
const hollow = <T extends Params['hollow']>(p: T, more: Partial<RowOf<'hollow'>> = {}): Row => ({ type: 'hollow', kind: p.method, part: 'hollow', solid: 'tiny', p: () => p, closes: true, loose: 0.4, near: by(opened), work: walled(1.4, 1.6), ...more });
/** Where the tape on the bonnet and on the door does not reach. */
const BARE = [-30, 0.2] as const, BARE_DOOR = [-1.2, 6] as const;

/** The wall under the tape on the sill stays below the floor line, as long as it hangs on to the rest. */
const HANGS = [2.4, 2.6] as const;
/** A single skin has no wall for a lap or pins: it is sliced plain, and the user is told. */
const NO_JOINT = [13.99, 14.01] as const;

const ROWS: Row[] = [
  // Hollow (first: it takes longest)
  hollow({ method: 'classic', wall: 1.5, detail: 'fast' }),
  hollow({ method: 'stepped', wall: 1.5, detail: 'fast' }, { only: ['closed', 'closed, taped'] }),
  hollow({ method: 'clay', wall: 1.5, detail: 'fast', maxCells: 1e6 }, { only: ['closed', 'closed, taped'] }),
  hollow({ method: 'shell', wall: 1.5, chassis: null, detail: 'fast' }, { only: ['closed', 'closed, taped', 'open', 'open, taped'] }),
  hollow({ method: 'field', wall: 1.5, detail: 0.4 }, { only: ['closed', 'closed, taped', 'open', 'open, taped'] }),
  hollow({ method: 'scan', wall: 1.5, detail: 0.4 }, { only: ['closed', 'closed, taped', 'open', 'open, taped'] }),
  // (An open body it refuses, and only after 10 s here, so that is not tried.)
  hollow(masterParams({ wall: 1.5, own: {}, edge: 'flat', pockets: 0, openWindows: true, openArches: true, edgeAt: null, ticks: { windows: {}, arches: {} } }, { chassis: null, strokes: [], detail: 0.5 }), { only: ['closed', 'closed, taped'], near: by((p) => opened(p) || (p[2]! > 11 * TINY && p[2]! < 21.5 * TINY)),
    // (Its inside is rounded, so the roof is nowhere as thin as the 1.35 mm it is given.)
    work: walled(1.35, 2.3) }),
  // Cuts
  { type: 'arches', part: 'cuts', p: () => ({ cuts: [{ x: -WELL, z: 3, r: 6.8 }], closeWalls: true }), near: by((p) => Math.abs(p[0]! + WELL) < 8 && p[2]! < 11),
    // (Up and to the front, away from the tape over the arch: the side ends at 6.8 mm, where it was 6.)
    work: (k) => { const at = (r: number): P3 => { const x = -WELL - r * 0.8, z = 3 + r * 0.6; return [x, k.was.side(x, z), z]; }; k.on(at(6.8)), k.clear(at(6.4), 0.28), k.clear(at(6.1), 0.5); } },
  { type: 'guidecut', part: 'cuts', p: () => ({ x: -36, y: 0, r: 3.2, top: 6, closeWalls: true }), near: by((p) => Math.hypot(p[0]! + 36, p[1]!) < 4.7 && p[2]! < 7),
    // (Under the car it was free already: the nose is what is in the guide's way, up to 6 mm.)
    work: (k) => { const nose = (b: Known, z: number) => b.ray([-60, 0.1, z], [1, 0, 0]) - 60; for (const z of [3, 5.7]) k.is(`nose free at ${z}`, nose(k.now, z) - nose(k.was, z), 1, Infinity); k.is('nose above it', nose(k.now, 6.2) - nose(k.was, 6.2), -0.01, 0.01); } },
  // (The deck of a chassis 0.4 mm into the wall behind the doors: 0.7 is taken of it. A single skin has no inside, so nothing is.)
  { type: 'makeroom', part: 'cuts', p: () => ({ gap: 0.3, minWall: 0.4, tyres: [], guide: { x: -99, y: 0, r: 1, top: -50 }, deck: { x0: -8, x1: 4, half: 14.2, top: 7 } }), near: by((p) => Math.abs(p[0]! + 2) < 8 && p[2]! < 8.5 && Math.abs(p[1]!) > 12),
    work: (k) => (k.body === 'skin' ? k.is('left as it is', k.now.side(-6, 4) - k.was.side(-6, 4), -0.001, 0.001) : k.is('wall left', k.now.side(-6, 4) - k.now.inner(-6, 4), 0.4, 0.55)) },
  { type: 'floor', kind: 'cut', part: 'cuts', p: () => ({ mode: 'cut', at: 3.6, closeWalls: true }), near: slab(2, -9, 3.7), work: (k) => k.is('lowest', k.now.min[2]!, k.taped ? HANGS[0] : 3.59, k.taped ? HANGS[1] : 3.61) },
  { type: 'floor', kind: 'rake and lip', part: 'cuts', p: () => ({ mode: 'cut', at: 3.6, atRear: 4, lip: 1.8, openTo: 4.3, closeWalls: true }), near: slab(2, -9, 4.4), work: (k) => { k.is('lowest', k.now.min[2]!, k.taped ? HANGS[0] : 3.59, k.taped ? HANGS[1] : 3.61), k.is('lowest at the tail', k.now.lowest((p) => p[0]! > 36), 3.95, 4.05); } },
  { type: 'floor', kind: 'squish', part: 'cuts', p: () => ({ mode: 'squish', at: 3.6, blend: 6 }), near: slab(2, -9, 9.65), loose: 0.08, work: (k) => k.is('lowest', k.now.min[2]!, k.taped ? HANGS[0] : 3.59, k.taped ? HANGS[1] : 3.61) },
  { type: 'slice', kind: 'one side', part: 'cuts', p: () => ({ ...across, keep: 'below', cap: true }), near: slab(0, 13.9, 99), stays: (p) => p[0]! < 14, work: (k) => k.is('ends at', k.now.max[0]!, 13.99, 14.01) },
  { type: 'slice', kind: 'lap', part: 'cuts', p: () => ({ ...across, keep: 'both', joint: 'lap', wall: 1.2, lapDepth: 1.5, clearance: 0.15 }), more: 1, to: apart(14), near: slab(0, 12, 26), work: (k) => k.is('front part to', k.now.most((p) => p[0]! < 20), k.body === 'skin' ? NO_JOINT[0] : 15.4, k.body === 'skin' ? NO_JOINT[1] : 15.6) },
  { type: 'slice', kind: 'pins', part: 'cuts', p: () => ({ ...across, keep: 'both', joint: 'pins', pins: 2, pinDiameter: 0.6, pinLength: 1.5, clearance: 0.1 }), more: 1, to: apart(14), near: slab(0, 10, 28), work: (k) => k.is('front part to', k.now.most((p) => p[0]! < 20), k.body === 'skin' ? NO_JOINT[0] : 15.4, k.body === 'skin' ? NO_JOINT[1] : 15.6) },
  { type: 'slice', kind: 'glue tabs', part: 'cuts', p: () => ({ ...across, keep: 'both', cap: true, glue: { on: 'below', tabs: TABS } }), more: 1, to: apart(14), near: slab(0, 9, 29), work: (k) => k.is('front part to', k.now.most((p) => p[0]! < 20), 15, 18.5) },
  { type: 'cutoff', part: 'cuts', p: () => tail, near: slab(0, TAIL - 0.1, 99), work: (k) => k.is('ends at', k.now.max[0]!, TAIL - 0.01, k.taped ? 32.25 : TAIL + 0.01) },
  { type: 'cutoff', kind: 'glue tabs', part: 'cuts', p: () => ({ ...tail, split: { gap: 10, glue: { on: 'body', tabs: TABS } } }), more: 1, to: apart(TAIL), near: slab(0, TAIL - 5, TAIL + 15), work: (k) => k.is('front part to', k.now.most((p) => p[0]! < TAIL + 7), TAIL + 1, TAIL + 4.5) },
  { type: 'linecut', part: 'cuts', p: () => ({ view: 'side', points: [[-4, 25], [-4, 19], [1, 19], [1, 25]], rim: true }), near: by((p) => p[0]! > -4.1 && p[0]! < 1.1 && p[2]! > 18.9),
    // (It ends in the middle of the tape on the roof: what is under that stays, and hangs on to the rest.)
    work: (k) => { const y = -5.5; k.clear([-1.5, y, k.was.top(-1.5, y)], 2), k.on([-4, y, k.was.top(-4, y)]), k.on([1, y, k.was.top(1, y)]); } },
  { type: 'linecut', kind: 'outline', part: 'cuts', p: () => ({ view: 'side', points: [[-0.4, 6.4], [1.2, 6.4], [1.2, 7.6], [-0.4, 7.6]], closed: true, rim: true }), near: by((p) => p[0]! > -0.5 && p[0]! < 1.3 && p[2]! > 6.3 && p[2]! < 7.7),
    work: (k) => { const y = k.was.side(0.1, 7); k.clear([0.1, y, 7], 0.48), k.clear([0.1, -y, 7], 0.48), k.on([-0.4, y, 7]); } },
  { type: 'chop', part: 'cuts', solid: 'full', p: () => ({ belt: 15, top: 21.6, front: 1, rear: 1, rake: 0, pivot: 24 }), near: slab(2, 14.9, 99), work: (k) => { for (const [x, y] of [[8, 1], [5, -5]] as const) k.is('roof lower', k.was.top(x, y) - k.now.top(x, y), 0.98, 1.02); } },
  // In the wall
  { type: 'windows', part: 'wall', p: windowOf, near: ball(door, 6), work: (k) => { k.clear([-1.5, k.was.side(-1.5, 6.6), 6.6], 1.1), k.on([-3, k.was.side(-3, 6.6), 6.6], 0.1); } },
  // (Round the window, inside, the wall is sunk to 0.6 mm for the glass to lie on.)
  { type: 'windows', kind: 'level edge', part: 'wall', p: (f, m) => ({ ...windowOf(f, m), seat: { width: 1.2, wall: 0.6 } }), near: ball(door, 8),
    work: (k) => { k.clear([-1.5, k.was.side(-1.5, 6.6), 6.6], 1.1), k.is('wall beside it', k.now.side(-3.6, 6.6) - k.now.inner(-3.6, 6.6), 0.55, 1.1); } },
  { type: 'text', part: 'wall', p: (f) => ({ texts: [{ at: f.door, normal: [0, 1, 0], polys: [[[-1.5, -1.5], [1.5, -1.5], [1.5, 1.5], [-1.5, 1.5]]], mode: 'raise', depth: 0.3 }] }), near: ball(door, 3), work: (k) => k.is('raised', k.now.side(...BARE_DOOR) - k.was.side(...BARE_DOOR), 0.28, 0.32) },
  { type: 'stamp', part: 'wall', p: (f) => ({ kind: 'rivets', at: f.door, normal: [0, 1, 0], ...STAMP_DEFAULTS.rivets, count: 4 }), near: ball(door, 5), work: (k) => k.is('raised', Math.max(...Array.from({ length: 21 }, (_, i) => k.now.side(-3 + i * 0.1, 7.2) - k.was.side(-3 + i * 0.1, 7.2))), 0.18, 0.22) },
  { type: 'panellines', part: 'wall', solid: 'tiny', p: () => grooves, loose: 0.6, work: (k) => k.deeper() },
  { type: 'panellines', kind: 'picked', part: 'wall', solid: 'tiny', p: (_, m) => ({ ...grooves, faces: [0, m.indices.length / 3] }), loose: 0.6, work: (k) => k.deeper() },
  { type: 'panellines', kind: 'old', part: 'wall', solid: 'tiny', p: () => ({ radius: 0.5, min: 0.04, depth: 0.5, shortest: 1 }), loose: 0.6, work: (k) => k.deeper() },
  // Added
  { type: 'addshape', part: 'adds', p: (f) => ({ kind: 'box', mode: 'add', at: f.bonnet, size: [4, 3, 2], seat: 'surface', fillet: 0.5 }), near: ball(bonnet, 4), work: (k) => k.is('higher', k.now.top(...BARE) - k.f.bonnet[2], 1.95, 2.05) },
  { type: 'addshape', kind: 'pocket', part: 'adds', p: (f) => ({ kind: 'box', mode: 'cut', at: f.bonnet, size: [2, 1.6, 4], cut: 'pocket', depth: 0.5, minWall: 0.5 }), near: ball(bonnet, 4),
    work: (k) => { const at = [-29.5, 0.6] as const; k.is('deeper', k.was.top(...at) - k.now.top(...at), 0.45, 0.55); } },
  { type: 'tube', part: 'adds', p: () => ({ view: 'side', points: [[-1, 21], [3, 25], [7, 21]], depth: 0, diameter: 1.2, mode: 'add' }), near: ball(roof, 7), work: (k) => k.is('higher', k.now.top(1.5, 0.05) - k.was.top(1.5, 0.05), 1.5, 2.3) },
  { type: 'addpart', part: 'adds', p: (f) => ({ part: 'p', place: { x: f.bonnet[0], y: 0, z: f.bonnet[2] - 0.7 }, join: true }), near: ball(bonnet, 4), work: (k) => k.is('higher', k.now.top(...BARE) - k.f.bonnet[2], 1.28, 1.32) },
  { type: 'addpart', kind: 'own print', part: 'adds', p: (f) => ({ part: 'p', place: { x: f.bonnet[0], y: 0, z: f.bonnet[2] - 0.7 }, join: false }), work: (k) => k.is('changed', k.moved, 0, 0.001) },
  { type: 'raise', part: 'adds', p: (f, m) => ({ ...area(f, m), by: 0.4, soft: 0 }), near: ball(bonnet, 6.5), work: (k) => k.is('higher', k.now.top(...BARE) - k.was.top(...BARE), 0.37, 0.43) },
  { type: 'raise', kind: 'soft', part: 'adds', p: (f, m) => ({ ...area(f, m), by: 0.4, soft: 1 }), near: ball(bonnet, 8), work: (k) => k.is('higher', k.now.top(...BARE) - k.was.top(...BARE), 0.37, 0.43) },
  { type: 'interior', part: 'adds', p: () => ({ x0: -9, x1: 4, z: 7, thick: 1, mount: 'joined', driver: true, wheel: true, helmet: 4 }), near: by((p) => p[0]! > -11 && p[0]! < 6 && Math.abs(p[1]!) < 14.4),
    work: (k) => { for (const [x, y] of [[-6, 6], [0, -6], [2, 9]] as const) k.is('floor at', k.now.low(x, y), 5.9, 7.1); } },
  { type: 'posts', part: 'adds', p: () => ({ type: { ...POST_TYPES.screw! }, base: 3, posts: [{ x: 0, y: 5 }] }), near: by((p) => Math.hypot(p[0]!, p[1]! - 5) < 5 && p[2]! < 22),
    work: (k) => { const { outer, hole } = POST_TYPES.screw!, r = (outer + hole) / 4; for (const [x, y] of [[r, 0], [-r, 0], [0, r], [0, -r]] as const) k.is('post from', k.now.low(x, 5 + y), 2.99, 3.01); k.is('its hole to', k.now.low(0.05, 5.05), 5, 21); } },
  { type: 'mounts', part: 'adds', p: () => ({ tabs: [{ kind: 'screw', x: 0, side: 1 }], base: 4 }), near: by((p) => Math.abs(p[0]!) < 9 && p[1]! > 3 && p[1]! < 14.6), work: (k) => k.is('tab at', k.now.low(1.7, 11), 3.95, 4.05) },
  // (The way is free where the post stood, from the driver's place to the tail.)
  { type: 'unpost', part: 'adds', p: () => ({ spots: [{ at: [8.8, 0, 9], normal: [1, 0, 0] }] }), near: by((p) => Math.hypot(p[0]! - 7, p[1]!) < 4 && p[2]! < 22), work: (k) => { for (const z of [5, 9, 13, 17]) k.is(`free at ${z}`, k.now.ray([2, 0.02, z], [1, 0, 0]), 8, Infinity); } },
  { type: 'unaxle', part: 'adds', p: () => ({ arches: [{ x: WELL, width: 12, top: 9 }] }), near: by((p) => Math.hypot(p[0]! - WELL, p[2]! - 3) < 3), work: (k) => { for (const y of [10.5, -10.5]) k.clear([WELL, y, 3], 2), k.on([WELL + 0.1, Math.sign(y) * 8.4, 3.1], 0.05); } },
  { type: 'archflare', part: 'adds', p: () => ({ style: 'lip', width: 3, thick: 1, open: true, arches: [{ name: 'front', x: -WELL, width: 12, top: 9, out: 1.5 }] }), near: by((p) => Math.abs(p[0]! + WELL) < 12),
    work: (k) => { const x = -WELL - 5.2, z = 3 + 3.9; k.is('further out', k.now.side(x, z) - k.was.side(x, z), 0.8, 1.9); } },
  // Repair
  { type: 'delete', part: 'repair', p: (f, m) => ({ faces: picked(f, m), patch: 'open' }), opens: true, more: 2, near: ball(bonnet, 6.5), work: (k) => k.clear([-31.5, -1, k.was.top(-31.5, -1)], 0.8) },
  { type: 'delete', kind: 'and close', part: 'repair', p: (f, m) => ({ faces: picked(f, m), patch: 'curve' }), near: ball(bonnet, 6.5), work: (k) => { k.is('changed', k.moved, 0.005, 0.3), k.on([...BARE, k.was.top(...BARE)], 0.2); } },
  // (An area that was drawn: cut along its line, on every body.)
  { type: 'delete', kind: 'drawn', part: 'repair', p: (f) => ({ marks: [drawn(f)], patch: 'open' }), opens: true, more: 2, near: ball(bonnet, 6.5), work: (k) => k.clear([-31.5, -1, k.was.top(-31.5, -1)], 0.8) },
  { type: 'delete', kind: 'drawn and close', part: 'repair', p: (f) => ({ marks: [drawn(f)], patch: 'curve' }), near: ball(bonnet, 6.5), work: (k) => { k.is('changed', k.moved, 0.005, 0.3), k.on([...BARE, k.was.top(...BARE)], 0.2); } },
  { type: 'fill', part: 'repair', p: (_, m) => ({ loops: rims(m).map((_, i) => i), mode: 'smooth', density: 'match' }), closes: true, mends: true, work: (k) => k.is('open edges', k.now.stats.openEdges, 0, 0) },
  { type: 'repair', part: 'repair', first: broken, p: () => ({ clean: true, stitch: true, holes: true, winding: true }), mends: true, loose: 0.1,
    work: (k) => { const good = knowOf(k.f.bodies[k.body]); k.is('parts', k.now.stats.parts, 1, good.stats.parts), k.is('open edges', k.now.stats.openEdges, 0, good.stats.openEdges), k.is('volume as it should be', k.now.volume / Math.abs(good.volume), 0.99, 1.01); } },
  { type: 'rebuild', part: 'repair', p: () => ({ cell: 1 }), closes: true, outside: true, mends: true, loose: 1, near: slab(2, -9, 4), work: (k) => { k.is('changed', k.moved, 0.05, 6); for (const [what, end] of [['nose', 'min'], ['tail', 'max']] as const) k.is(`${what} further back`, k.now[end][0]! - k.was[end][0]!, -0.3, 0.3); } },
  // (The same work in the engine as rebuild, so one body will do.)
  { type: 'printable', part: 'repair', only: ['closed', 'closed, taped'], p: () => ({ cell: 1 }), closes: true, outside: true, mends: true, loose: 1, near: slab(2, -9, 4), work: (k) => { k.is('changed', k.moved, 0.05, 6); for (const [what, end] of [['nose', 'min'], ['tail', 'max']] as const) k.is(`${what} further back`, k.now[end][0]! - k.was[end][0]!, -0.3, 0.3); } },
  { type: 'reduce', part: 'repair', p: () => ({ target: 0.7, tolerance: 0.03 }), loose: 0.05, work: (k) => k.is('triangles left', k.now.stats.triangles / k.was.stats.triangles, 0.6, 0.75) },
  { type: 'symmetrize', part: 'repair', first: uneven, p: () => ({ keep: 'left', at: 0 }), mends: true, loose: 0.05, near: slab(1, -0.01, 99),
    work: (k) => { const [[x, y]] = BUMPS; k.is('bump kept', k.now.top(x, y) - k.was.top(x, -y), 0.3, 0.9), k.is('sides differ', furthest(turnedOver(k.now), k.now, () => true, 1500).d, 0, 0.03); } },
  { type: 'solid', part: 'repair', p: () => ({}), closes: true, outside: true, mends: true, near: slab(2, -9, 4), loose: 0.05, work: (k) => { k.is('volume', k.now.volume, 24000, 28500), k.is('closed below at', k.now.low(-5, 4), 0.8, 2.5); } },
  { type: 'thicken', part: 'repair', p: () => ({ min: 0.8, wall: 1 }), outside: true, loose: 0.05, work: (k) => k.is('changed', k.moved, 0.1, 1) },
  // Shape
  { type: 'smooth', kind: 'drawn', part: 'shape', p: (f) => ({ marks: [drawn(f)], strength: 5 }), near: ball(bonnet, 6), work: (k) => k.is('changed', k.moved, 0.01, 0.3) },
  { type: 'smooth', part: 'shape', p: (f) => ({ strokes: [{ at: f.bonnet, radius: 4 }], strength: 5 }), near: ball(bonnet, 5), work: (k) => k.is('changed', k.moved, k.taped ? 0.025 : 0.03, 0.3) },
  { type: 'scansmooth', part: 'shape', p: () => ({ tolerance: 0.03, strength: 3 }), loose: 0.05, work: (k) => k.is('changed', k.moved, 0.01, 0.3) },
  { type: 'hammer', part: 'shape', p: (f) => ({ blows: [{ kind: 'out', at: f.bonnet, radius: 3, depth: 0.4 }] }), near: ball(bonnet, 5), work: (k) => k.is('higher', k.now.top(-29.05, 0.95) - k.was.top(-29.05, 0.95), 0.36, 0.42) },
  { type: 'round', part: 'shape', solid: 'tiny', p: (f) => ({ strokes: [{ at: f.tape[3]!.at, radius: 2 }], size: 1, angle: 30 }), near: ball((f) => f.tape[3]!.at, 4), work: (k) => k.is('changed', k.moved, 0.1, 0.6) },
  { type: 'stretch', part: 'shape', p: () => ({ axis: 'x', amount: 2, from: -12, to: 12, where: 'plain' }), to: () => (p) => [p[0]! + (p[0]! > 0 ? 2 : 0), p[1]!, p[2]!], near: slab(0, -12, 14), work: (k) => k.is('longer', k.now.size(0) - k.was.size(0), 1.99, 2.01) },
  { type: 'stretch', kind: 'wider', part: 'shape', p: () => ({ axis: 'y', amount: 2, widen: 'middle' }), to: () => (p) => [p[0]!, p[1]! + Math.sign(p[1]!), p[2]!], near: slab(1, -4.2, 4.2), work: (k) => k.is('wider', k.now.size(1) - k.was.size(1), 1.99, 2.01) },
  { type: 'bodyshape', kind: 'percent', part: 'shape', p: () => ({ from: -12, to: 12, blend: 3, base: 1, front: 4, rear: 4, height: 5 }), near: slab(0, -12, 12),
    work: (k) => { k.is('higher', (k.now.top(5, -4) - 1) / (k.was.top(5, -4) - 1), 1.045, 1.055), k.is('wider', k.now.side(-5, 6) / k.was.side(-5, 6), 1.03, 1.05); } },
  { type: 'bodyshape', kind: 'outline', part: 'shape', p: (f) => ({ from: -12, to: 12, blend: 3, base: 1, front: 0, rear: 0, height: 0, handles: [{ from: f.bonnet, to: [f.bonnet[0], f.bonnet[1], f.bonnet[2] + 0.6] }], reach: 5, pins: [] }), near: ball(bonnet, 20), work: (k) => k.is('higher', k.now.top(-29.05, 0.95) - k.was.top(-29.05, 0.95), 0.5, 0.65) },
  { type: 'orient', part: 'shape', p: () => ({ front: '-x', up: '+z', turn: 90 }), to: (m) => { const { min, max } = knowOf(m); return (p) => [(min[1]! + max[1]!) / 2 - p[1]!, p[0]! - (min[0]! + max[0]!) / 2, p[2]! - min[2]!]; }, work: (k) => k.is('length across', k.now.size(1) - k.was.size(0), -0.01, 0.01) },
  { type: 'scale', part: 'shape', p: () => ({ factor: 1.1 }), to: () => (p) => [p[0]! * 1.1, p[1]! * 1.1, p[2]! * 1.1], work: (k) => k.is('longer', k.now.size(0) / k.was.size(0), 1.0999, 1.1001) },
  // Lamps (with the tape on the lamp it stays as it was, and that is right)
  { type: 'lamps', kind: 'glass', part: 'lamps', p: lampOn('glass'), near: ball(door, 5), work: (k) => k.lamp(() => { k.is('ledge', k.was.side(-1.9, 7.2) - k.now.side(-1.9, 7.2), 0.8, 1.1), k.is('open in the middle', k.was.side(0.05, 7.2) - k.now.side(0.05, 7.2), 1.3, Infinity); }) },
  { type: 'lamps', kind: 'led', part: 'lamps', p: lampOn('led'), near: by((p) => Math.abs(p[0]!) < 5 && Math.abs(p[2]! - 7.2) < 5 && p[1]! > 5), work: (k) => k.lamp(() => k.is('deeper', k.was.side(0.05, 7.2) - k.now.side(0.05, 7.2), 2, Infinity)) },
];

// ------------------------------------------------------------ looking at the result
/** The open edges that hang together, as the engine counts them. */
function rims(m: Mesh) {
  const { twins } = meshStats(m), next = new Map<number, number>();
  for (let e = 0; e < twins.length; e++) if (twins[e] === -1) next.set(m.indices[e]!, m.indices[e % 3 === 2 ? e - 2 : e + 1]!);
  const out: number[][] = [];
  while (next.size) {
    const loop: number[] = [];
    for (let v = next.keys().next().value as number; next.has(v); ) { const w = next.get(v)!; next.delete(v); loop.push(v); v = w; }
    out.push(loop);
  }
  return out;
}
const openMids = (m: Mesh, twins: ArrayLike<number>) => {
  const out: P3[] = [];
  for (let e = 0; e < twins.length; e++) {
    if (twins[e] !== -1) continue;
    const a = m.indices[e]! * 3, b = m.indices[e % 3 === 2 ? e - 2 : e + 1]! * 3;
    out.push([0, 1, 2].map((k) => (m.positions[a + k]! + m.positions[b + k]!) / 2) as P3);
  }
  return out;
};
const point = (m: Mesh, v: number) => m.positions.subarray(v * 3, v * 3 + 3);
/** One number for each corner's place, from the very bits of it: so close to unique that two places never share one here. */
function places(P: Float32Array) {
  const bits = new Uint32Array(P.map((v) => v + 0).buffer), out = new Float64Array(P.length / 3);
  for (let v = 0; v < out.length; v++) {
    let a = 0x9e3779b9, b = 0x85ebca6b;
    for (let k = v * 3; k < v * 3 + 3; k++) { a = Math.imul(a ^ bits[k]!, 0xcc9e2d51), a ^= a >>> 15; b = Math.imul(b ^ bits[k]!, 0x1b873593), b ^= b >>> 13; }
    out[v] = (a >>> 0) * 2 ** 21 + (b >>> 11);
  }
  return out;
}
/** A body with what is asked of it more than once. */
function know(mesh: Mesh) {
  let at: Float64Array | undefined, corners: Set<number> | undefined, nearest: ReturnType<typeof nearestPoint> | undefined, rim: P3[][] | undefined, cast: ReturnType<typeof rayCaster> | undefined;
  const stats = meshStats(mesh), P = mesh.positions, { min, max } = stats.bounds;
  const ray = (from: P3, dir: P3) => (cast ??= rayCaster(P, mesh.indices))(from, dir), FAR = 99;
  const ends = (up: boolean, which: Near) => { let x = up ? -Infinity : Infinity; const k = up ? 0 : 2; for (let v = 0; v < P.length; v += 3) if (which(P.subarray(v, v + 3))) x = up ? Math.max(x, P[v + k]!) : Math.min(x, P[v + k]!); return x; };
  return {
    mesh, stats, volume: volume(mesh), min, max, ray,
    size: (k: number) => max[k]! - min[k]!,
    /** The first surface seen from above, from below and from the right, and the wall's other face there. */
    top: (x: number, y: number) => FAR - ray([x, y, FAR], [0, 0, -1]),
    low: (x: number, y: number) => ray([x, y, -FAR], [0, 0, 1]) - FAR,
    side: (x: number, z: number) => FAR - ray([x, FAR, z], [0, -1, 0]),
    inner(x: number, z: number) { const y = this.side(x, z) - 0.02; return y - ray([x, y, z], [0, -1, 0]); },
    /** How low, and how far back, the corners in this place go. */
    lowest: (which: Near) => ends(false, which), most: (which: Near) => ends(true, which),
    get places() { return (at ??= places(P)); },
    get corners() { return (corners ??= new Set(this.places)); },
    get nearest() { return (nearest ??= nearestPoint(P, mesh.indices)); },
    get rim() { return (rim ??= rims(mesh).flatMap((l) => l.map((v, i): P3[] => [[...point(mesh, v)] as P3, [...point(mesh, l[(i + 1) % l.length]!)] as P3]))); },
  };
}
type Known = ReturnType<typeof know>;
/** The same body with left and right changed. */
const turnedOver = (k: Known) => know({ positions: k.mesh.positions.map((v, i) => (i % 3 === 1 ? -v : v)), indices: k.mesh.indices });
/** What the proof of a row works with. Each thing measured has the range it must lie in; what does not is told. */
function look(f: Family, body: (typeof BODIES)[number], taped: boolean, was: Known, now: Known, moved: number, info: { notClosed?: boolean; lamps?: { made: boolean; notes: string[] }[] } | undefined) {
  const told: string[] = [], measured: string[] = [], n = (p: readonly number[]) => p.map((v) => v.toFixed(1)).join(' ');
  return {
    f, body, taped, was, now, moved, told, measured,
    is(what: string, v: number, lo: number, hi: number) {
      measured.push(`${what} ${v.toFixed(3)}`);
      if (!(v >= lo && v <= hi)) told.push(`${what}: ${v.toFixed(3)}, and it should be ${hi === Infinity ? `${lo} or more` : lo === hi ? lo : `${lo} to ${hi}`}`);
    },
    /** The surface goes through this point; there is none this near to it. */
    on(p: P3, give = 0.03) { this.is(`surface from ${n(p)}`, now.nearest(p)?.d ?? Infinity, 0, give); },
    clear(p: P3, r: number) { this.is(`free round ${n(p)}`, now.nearest(p)?.d ?? Infinity, r, Infinity); },
    /** The panel line down the tiny car's right door, 0.35 mm deep, just under the tape on it. */
    deeper() { const z = 3.28, d = (k: Known) => Math.max(...Array.from({ length: 11 }, (_, i) => k.side(1.4, z) - k.side(1.75 + i * 0.05, z))); this.is('groove', d(now), 0.45, 0.7); },
    /** A lamp under tape stays as it was and says why; any other is made. */
    lamp(made: () => void) { if (taped && !info?.notClosed) return this.is('changed', moved, 0, 0.001), this.is('says it is the tape', +!!info?.lamps?.some((l) => !l.made && l.notes.includes('tape')), 1, 1); made(); },
  };
}
type Look = ReturnType<typeof look>;
const off = (p: P3, [a, b]: P3[]) => {
  const d = b!.map((v, k) => v - a![k]!), l = d.reduce((s, v) => s + v * v, 0) || 1, t = Math.max(0, Math.min(1, p.reduce((s, v, k) => s + (v - a![k]!) * d[k]!, 0) / l));
  return Math.hypot(...p.map((v, k) => v - a![k]! - t * d[k]!));
};
type Move = (p: ArrayLike<number>) => P3;
/** The furthest that one body's corners, once `moved`, lie from the other's surface, of those `asked` for (at most `most` of them are measured). */
function furthest(from: Known, to: Known, asked: Near, most: number, moved?: Move) {
  const left: number[] = [];
  for (let v = 0; v < from.mesh.positions.length / 3; v++) if ((moved || !to.corners.has(from.places[v]!)) && asked(point(from.mesh, v))) left.push(v);
  let d = 0, at: number[] = [];
  for (let i = 0; i < left.length; i += Math.max(1, left.length / most)) {
    const q = point(from.mesh, left[Math.floor(i)]!), p = moved?.(q) ?? q, n = to.nearest(p)?.d ?? Infinity;
    if (n > d) (d = n), (at = [...p]);
  }
  return { d, at };
}
/** The furthest that taped surface lies from the result: points a third of a millimetre apart, all over what is under a spot. */
function lifted(from: Known, to: Known, tape: Tape, asked: Near, moved?: Move) {
  let d = 0, at: number[] = [];
  const I = from.mesh.indices;
  for (let t = 0; t < I.length; t += 3) {
    const c = [0, 1, 2].map((k) => [...point(from.mesh, I[t + k]!)]), on = tape.filter((s) => c.some((p) => Math.hypot(...p.map((v, k) => v - s.at[k]!)) < s.r + LONG));
    if (!on.length) continue;
    const n = Math.ceil(Math.max(...[0, 1, 2].map((k) => Math.hypot(...c[k]!.map((v, a) => v - c[(k + 1) % 3]![a]!)))) / 0.33);
    for (let i = 0; i <= n; i++)
      for (let j = 0; j <= n - i; j++) {
        const p = [0, 1, 2].map((k) => (c[0]![k]! * i + c[1]![k]! * j + c[2]![k]! * (n - i - j)) / n);
        if (!on.some((s) => Math.hypot(...p.map((v, k) => v - s.at[k]!)) < s.r * 0.97) || !asked(p)) continue;
        const q = to.nearest(moved?.(p) ?? p)?.d ?? Infinity;
        if (q > d) (d = q), (at = p);
      }
  }
  return { d, at };
}

// ------------------------------------------------------------ running
let built = true;
try {
  enginePath();
} catch {
  built = false;
}
let client: InstanceType<typeof EngineClient> = undefined!, gone = false;
let ported = new Set<string>();
const cars: Record<string, Family> = {};
/** How often the page's own code for the step in hand was started. */
let page = 0;
const known = new Map<Mesh, Known>();
const knowOf = (m: Mesh) => known.get(m) ?? (known.set(m, know(m)), known.get(m)!);
function start() {
  gone = false;
  const proc = new EngineProcess({ onData: (b) => client.receive(b), onExit: (why) => ((gone = true), client.closed(why)) });
  client = new EngineClient({ send: (b) => proc.send(b) });
  return proc;
}
/** What one case came to: its letters, why, and whether the page made shapes for the engine. */
interface Found { letters: string; why: string[]; shapes: boolean; margin: string }
const MADE = ['pieces', 'regions', 'texts', 'figure', 'outline', 'points'];

/** What the closed body became, bare and taped: the same car inside out must come out the same. */
const right = new Map<string, Known>();

async function one(row: Row, body: (typeof BODIES)[number], taped: boolean): Promise<Found> {
  const f = cars[row.solid ?? 'walls']!, plain = f.bodies[body], m = row.first?.(f, plain) ?? plain, params: object = row.p(f, m), type = row.type;
  const asked: { back?: string }[] = [], why: string[] = [];
  let shapes = false;
  const near = row.near?.(f) ?? (() => true), to = row.to?.(m);
  // (A step that works in one place gets only the tape there, or one spot elsewhere: the page's old code is slow with many.)
  const here = f.tape.filter((s) => row.loose || to || [[0, 0, 0], [1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]].some((d) => near(s.at.map((v, k) => v + d[k]! * s.r)))), spots = here.length ? here : f.tape.slice(0, 1);
  const engine = Object.create(client) as typeof client;
  engine.step = async (t, p, tape, mesh) => {
    if (MADE.some((k) => k in (p as object) && !(k in params))) shapes = true;
    const r = await client.step(t, p, tape, mesh), info = r.info as { fallback?: boolean; why?: string } | undefined;
    asked.push({ back: info?.fallback ? (info.why ?? '?') : undefined });
    return r;
  };
  const box = finer({ positions: Float64Array.from(Array.from({ length: 8 }, (_, i) => [i & 1 ? 2 : -2, i & 2 ? 1 : -1, i & 4 ? 2 : 0]).flat()), triangles: Uint32Array.from([0, 2, 1, 1, 2, 3, 4, 5, 6, 5, 7, 6, 0, 1, 4, 1, 5, 4, 2, 6, 3, 3, 6, 7, 0, 4, 2, 2, 4, 6, 1, 3, 5, 3, 7, 5]) }, 99);
  const steps = [...(taped ? [{ id: 't', type: 'tape', enabled: true, params: { spots } }] : []), { id: 's', type, enabled: true, params: params as Record<string, unknown> }];
  page = 0;
  const r = await replayNative(m, steps, null, { parts: new Map([['p', box]]) }, engine, ported);
  const last = r.results.at(-1)!, back = asked.find((a) => a.back)?.back, { positions: P, indices: I } = r.mesh;
  let letters = '', margin = '';
  const say = (l: string, reason: string) => ((letters += l), why.push(`${l}: ${reason}`)), found = () => ({ letters, why, shapes, margin });
  if (gone) say('X', last.error ?? 'the engine stopped');
  if (back) say('B', back);
  // (The bar is told once that the step starts, and once more when the page's code runs it.)
  else if (page > 1 && ported.has(type) && !last.error) say('P', asked.length ? 'the page did a part of it first' : 'the engine was not asked');
  else if (!ported.has(type)) say('P', 'the engine does not have this step');
  if (last.error) {
    if (!gone) say('R', last.error);
    return found();
  }
  if (!I.length || !P.every(Number.isFinite) || I.some((v) => v >= P.length / 3)) return say('Z', `${I.length / 3} triangles, ${P.filter((v) => !Number.isFinite(v)).length} numbers that are none`), found();
  const sound = knowOf(plain), was = m === plain ? sound : know(m), now = know(r.mesh);

  // Was it done? By the shape, as the triangles alone say nothing: a step may lay them anew and leave the body as it was.
  const all: Near = (p) => !row.near || !!to || near(p), moved = Math.max(furthest(was, now, all, 1500).d, furthest(now, was, all, 1500).d);
  const seen = look(f, body, taped, was, now, moved, last.info as Parameters<typeof look>[6]), closed = right.get(`${row.type} ${row.kind} ${taped}`);
  row.work(seen);
  if (body === 'closed' && !/[BP]/.test(letters)) right.set(`${row.type} ${row.kind} ${taped}`, now);
  else if (body === 'inside out' && closed && !/[BP]/.test(letters)) seen.is('off from the closed body', Math.max(furthest(now, closed, () => true, 1500).d, furthest(closed, now, () => true, 1500).d), 0, Math.max(0.06, row.loose ?? 0));
  if (seen.told.length) say(moved < 0.002 && was.stats.openEdges === now.stats.openEdges ? 'N' : 'w', seen.told.join('; '));
  margin = `${seen.measured.join(', ')} | `;

  // (Tape is put on the outside, so that is where it is judged. Of the solid cars all is outside.)
  const skin = row.solid ? null : knowOf(f.bodies.skin).nearest, outer: Near = (p) => !skin || (skin(p)?.d ?? 1) < 0.01;
  const judged: Near = (p) => (row.stays?.(p) ?? true) && !(row.mends && body === 'holes' && f.gaps.some((g) => Math.hypot(...g.map((v, k) => v - p[k]!)) < 4)) && !(to && near(to(p)));
  // Open edges: only where the body was open already, or where a cut in a single skin leaves its edge.
  const rim = to ? sound.rim.map((e) => e.map(to)) : sound.rim;
  // (A cut that runs into the car's open underside, or into one of its gaps, opens there too.)
  const under = body === 'open' ? rim[0]?.[0]?.[2] : undefined, into: Near = (p) => (under !== undefined && Math.abs(p[2]! - under) < 0.01) || (body === 'holes' && f.gaps.some((g) => Math.hypot(...g.map((v, k) => v - p[k]!)) < 4));
  const loose = openMids(r.mesh, now.stats.twins).filter((p) => row.closes || !(((row.opens || (body === 'skin' && /^(arches|guidecut|floor|slice|cutoff|linecut|windows|lamps)$/.test(type))) && row.near && near(p)) || rim.some((e) => off(p, e) < 0.25) || (row.near && near(p) && into(p)) || (row.near && near(p) && now.stats.openEdges === sound.stats.openEdges)));
  if (loose.length) say('o', `${loose.length} open edges, one at ${loose[0]!.map((v) => v.toFixed(1))}`);
  if (now.stats.faultyEdges > sound.stats.faultyEdges) say('x', `${now.stats.faultyEdges} edges with more than two triangles`);
  if (now.volume < 0 && was.volume > 0) say('i', `volume ${now.volume.toFixed(0)}`);
  // (Of an open body the inside and the outside are a part each, until it is closed.)
  const parts = row.closes && row.outside ? 1 : sound.stats.parts * (1 + (row.more ?? 0));
  if (now.stats.parts > parts) say('c', `${now.stats.parts} parts, not ${parts}`);
  if (taped) {
    const l = lifted(was, now, spots, (p) => outer(p) && judged(p), to);
    margin += `tape ${l.d.toFixed(3)} `;
    if (l.d > 0.045) say('t', `${l.d.toFixed(3)} mm at ${l.at.map((v) => v.toFixed(1))}`);
  }
  const limit = row.loose ?? 0.01, far: Near = (p) => (!!to || !(row.near && near(p))) && (!row.outside || outer(p)) && judged(p), left = furthest(was, now, far, 2500, to);
  const come = row.closes || row.outside ? { d: 0, at: [] } : to ? furthest(now, know({ positions: Float32Array.from(Array.from({ length: m.positions.length / 3 }, (_, v) => to(point(m, v))).flat()), indices: m.indices }), (p) => !(row.near && near(p)), 2500) : furthest(now, was, far, 2500);
  margin += `far ${left.d.toFixed(3)} ${come.d.toFixed(3)}`;
  if (left.d > limit) say('f', `the old surface is ${left.d.toFixed(3)} mm away at ${left.at.map((v) => v.toFixed(1))}`);
  else if (come.d > limit) say('f', `new surface ${come.d.toFixed(3)} mm away at ${come.at.map((v) => v.toFixed(1))}`);
  return found();
}

// ------------------------------------------------------------ the tests
type Cells = { found: Found; ms: number }[];
const NAMES = BODIES.flatMap((b) => [b, `${b}, taped`]);
/** The table as written: for each row the letters of its ten cases, and whether the page makes its shapes. */
const table = new Map(`${LAMPS}${TODAY}`.split('\n').filter((l) => l.includes('|')).map((l) => {
  const [name, ...cells] = l.split('|').map((c) => c.trim());
  return [name!, { cells: cells.slice(0, 5).flatMap((c) => c.split(/\s+/)).map((c) => (c === '.' ? '' : c)), shapes: cells[5] === 'shapes' }] as const;
}));
const lineOf = (name: string, cells: Cells) => `${name.padEnd(19)}${BODIES.map((_, b) => `| ${[0, 1].map((t) => (cells[b * 2 + t]!.found.letters || '.').padEnd(5)).join('')}`).join('')}|${cells.some((c) => c.found.shapes) ? ' shapes' : ''}`;
const MEANS: Record<string, string> = {
  B: 'handed back to the page', P: 'done by the page', R: 'refused', N: 'left undone', w: 'done otherwise than asked', Z: 'an empty or broken body', c: 'left in more parts', o: 'left open', x: 'left with edges of more than two triangles', i: 'left inside out', t: 'changed under the tape', f: 'changed far from the work', X: 'stopping the engine',
};

/** How long a part may go without news, at the start and for each case. */
const PATIENCE = 60_000;
/** What a part tells: the engine it works with, another case done, a row done, or what went wrong. */
type News = { pid?: number; cells?: Cells; error?: string };

if (!isMainThread) {
  // One of the parts: an engine of its own, and a row at a time.
  const tell = (n: News) => parentPort!.postMessage(n), begin = () => { const p = start(); tell({ pid: p.pid }); return p; };
  let last = begin();
  const ready = (async () => {
    ported = new Set((await client.hello()).steps);
    cars.walls = await family(client, false);
    cars.full = await family(client, true);
    cars.tiny = await family(client, true, TINY);
    onProgress(({ label }) => void (label.includes(STEP_NAMES.tape!) || page++));
  })();
  parentPort!.on('message', async (name: string | null) => {
    try {
      if (name === null) return last.stop(), parentPort!.close();
      await ready;
      const cells: Cells = [], row = ROWS.find((r) => nameOf(r) === name)!;
      for (const [i, title] of NAMES.entries()) {
        const t = Date.now();
        if (row.only && !row.only.includes(title)) { cells.push({ found: { letters: '-', why: [], shapes: false, margin: '' }, ms: 0 }); continue; }
        if (gone) last = begin();
        cells.push({ found: await one(row, BODIES[i >> 1]!, i % 2 === 1), ms: Date.now() - t });
        tell({});
      }
      right.clear();
      tell({ cells });
    } catch (e) {
      tell({ error: (e as Error).stack });
    }
  });
} else {
  const skip = !built && 'engine not built', PARTS = Math.max(1, Number(process.env.ANVIL_ENGINES) || Math.min(4, Math.floor(availableParallelism() / 3)));
  interface Part { worker: InstanceType<typeof Worker>; pid?: number }
  const idle: Part[] = [], all = new Set<Part>();
  /** A part that failed or is stuck is never asked again: it goes, and its engine with it. */
  const end = async (p: Part) => {
    all.delete(p);
    await p.worker.terminate();
    try { if (p.pid) process.kill(p.pid); } catch { /* (gone already) */ }
  };
  const run = async (name: string) => {
    const part: Part = idle.pop() ?? { worker: new Worker(__filename) }, w = part.worker;
    all.add(part);
    let clock: NodeJS.Timeout | undefined;
    try {
      const cells = await new Promise<Cells>((ok, no) => {
        const wait = () => { clearTimeout(clock); clock = setTimeout(() => no(Error(`${name}: no answer within ${PATIENCE / 1000} seconds.`)), PATIENCE); };
        w.removeAllListeners();
        w.on('message', (m: News) => { wait(); if (m.pid) part.pid = m.pid; if (m.cells) ok(m.cells); else if (m.error) no(Error(m.error)); });
        w.on('error', no).on('exit', () => no(Error(`${name}: this part of the test stopped.`)));
        wait(), w.postMessage(name);
      });
      idle.push(part);
      return cells;
    } catch (e) {
      await end(part);
      throw e;
    } finally {
      clearTimeout(clock);
    }
  };
  after(() => all.forEach((p) => { p.worker.removeAllListeners(); p.worker.postMessage(null); }));

  describe('every step on every body', { concurrency: PARTS, skip }, () => {
    // (The slow ones first, so that no part is left waiting for one at the end.)
    const slow = (r: Row) => (nameOf(r) === 'hollow master' ? 2 : /^(hollow|addshape pocket|linecut|solid|rebuild|panellines$)/.test(nameOf(r)) ? 1 : 0);
    for (const row of [...ROWS].sort((a, b) => slow(b) - slow(a))) {
      const name = nameOf(row);
      test(`${row.part}: ${name}`, async () => {
        const cells = await run(name), now = lineOf(name, cells), was = table.get(name), worse: string[] = [], better: string[] = [];
        if (process.env.ANVIL_TABLE) console.log(now);
        if (process.env.ANVIL_TABLE === 'why') cells.forEach((c, i) => console.log(`    ${name} | ${NAMES[i]} | ${c.found.letters || '.'} | ${c.ms} ms | ${c.found.margin} | ${c.found.why.join('; ').slice(0, 600)}`));
        const kept = cells.map(({ found, ms }, i) => {
          const old = was?.cells[i] ?? '';
          if ((found.letters === '-') !== (old === '-')) worse.push(`${name} (${NAMES[i]}) is ${old === '-' ? 'tried now, and the table says it is not' : 'no longer tried'}.`);
          else if (old !== '-') {
            for (const [k, l] of [...found.letters].entries()) if (!old.includes(l)) worse.push(`${name} (${NAMES[i]}) is now ${MEANS[l]}. ${found.why[k]}`);
            for (const l of old) if (!found.letters.includes(l)) better.push(`${name} (${NAMES[i]}) is no longer ${MEANS[l]}: take ${l} off the table.`);
          }
          return { found: { ...found, letters: [...old].filter((l) => found.letters.includes(l)).join('') }, ms };
        });
        const shapes = cells.some((c) => c.found.shapes);
        if (was && was.shapes !== shapes) (shapes ? worse : better).push(`${name}: the page ${shapes ? 'now makes' : 'no longer makes'} the shapes.`);
        // (What got better may go into the table. What got worse is a fault to repair, so no line is made for it.)
        assert.ok(!worse.length && !better.length, [...worse, ...better, ...(better.length ? [`The line for the table${worse.length ? ', once the rest is repaired' : ''}:`, lineOf(name, kept)] : [])].join('\n'));
      });
    }
  });

  test('the table only shrinks, and every step is in it', { skip }, async () => {
    const cells = [...table.values()].flatMap((r) => r.cells), count = Object.fromEntries(Object.keys(MEANS).map((l) => [l, cells.filter((c) => c.includes(l)).length]));
    for (const [l, n] of Object.entries(count)) assert.equal(n, MOST[l] ?? 0, n < (MOST[l] ?? 0) ? `Less is ${MEANS[l]} now: set ${l} to ${n} in MOST.` : `The table says of more cases that they are ${MEANS[l]}. It may only shrink.`);
    assert.deepEqual([...table.keys()].sort(), ROWS.map(nameOf).sort());
    // (Tape does nothing itself.)
    const proc = start(), clock = setTimeout(() => proc.kill(), PATIENCE);
    try {
      const { steps } = await client.hello(), have = new Set<string>(ROWS.map((r) => r.type));
      assert.deepEqual([...new Set([...steps, ...Object.keys(STEP_NAMES)])].filter((s) => !have.has(s) && s !== 'tape'), []);
    } finally {
      clearTimeout(clock), proc.stop();
    }
  });
}
