// One solid at the end of a build (Anvil 2.0): posts, mounts, the interior,
// joined parts, filled panes and glue tabs are each made as their own closed
// piece overlapping the body. Here the native engine joins every closed piece
// that overlaps another into one solid, so the export is one clean body and
// its weight counts the overlaps once.
//
// Pieces are found through shared edges. A closed piece that faces inwards is
// a hollow inside another piece: it goes with the smallest piece around it.
// A piece with open or faulty edges cannot be joined and stays as it is.
import { meshEdges } from '../geometry/mesh-topology.ts';
import type { Mesh } from '../geometry/types.ts';
import type { EngineClient } from './client.ts';

export interface JoinInfo {
  /** Closed pieces that went into joins. */
  joined: number;
  /** Solids after joining (pieces that touch nothing stay their own). */
  solids: number;
  /** Pieces left as they were: open or faulty edges, or refused by the engine. */
  left: number;
  /** Why pieces were left, in words, when any were. */
  why?: string;
}

interface Piece {
  faces: number[];
  closed: boolean;
  volume: number;
  lo: [number, number, number];
  hi: [number, number, number];
}

/** The mesh's pieces: faces joined through shared edges. */
function piecesOf(mesh: Mesh): Piece[] {
  const { positions: p, indices: t } = mesh;
  const { twins } = meshEdges(t, p.length / 3);
  const F = t.length / 3;
  const seen = new Uint8Array(F);
  const pieces: Piece[] = [];
  const stack: number[] = [];
  for (let f0 = 0; f0 < F; f0++) {
    if (seen[f0]) continue;
    const piece: Piece = { faces: [], closed: true, volume: 0, lo: [Infinity, Infinity, Infinity], hi: [-Infinity, -Infinity, -Infinity] };
    seen[f0] = 1;
    stack.push(f0);
    while (stack.length) {
      const f = stack.pop()!;
      piece.faces.push(f);
      for (let e = f * 3; e < f * 3 + 3; e++) {
        const tw = twins[e];
        if (tw < 0) piece.closed = false;
        else if (!seen[Math.floor(tw / 3)]) {
          seen[Math.floor(tw / 3)] = 1;
          stack.push(Math.floor(tw / 3));
        }
      }
      const a = t[f * 3] * 3, b = t[f * 3 + 1] * 3, c = t[f * 3 + 2] * 3;
      piece.volume +=
        (p[a] * (p[b + 1] * p[c + 2] - p[b + 2] * p[c + 1]) - p[a + 1] * (p[b] * p[c + 2] - p[b + 2] * p[c]) + p[a + 2] * (p[b] * p[c + 1] - p[b + 1] * p[c])) / 6;
      for (const v of [a, b, c])
        for (let k = 0; k < 3; k++) {
          if (p[v + k] < piece.lo[k]) piece.lo[k] = p[v + k];
          if (p[v + k] > piece.hi[k]) piece.hi[k] = p[v + k];
        }
    }
    pieces.push(piece);
  }
  return pieces;
}

const inside = (a: Piece, b: Piece) => a.lo.every((x, k) => x >= b.lo[k]) && a.hi.every((x, k) => x <= b.hi[k]);
const overlap = (a: Piece, b: Piece) => a.lo.every((x, k) => x <= b.hi[k]) && a.hi.every((x, k) => x >= b.lo[k]);

/** Some pieces' faces as one 64-bit mesh with its own vertex numbers. */
function meshOf(mesh: Mesh, pieces: Piece[]) {
  const map = new Map<number, number>();
  const pos: number[] = [];
  const tri: number[] = [];
  for (const piece of pieces)
    for (const f of piece.faces)
      for (let k = 0; k < 3; k++) {
        const v = mesh.indices[f * 3 + k];
        let n = map.get(v);
        if (n === undefined) {
          n = map.size;
          map.set(v, n);
          pos.push(mesh.positions[v * 3], mesh.positions[v * 3 + 1], mesh.positions[v * 3 + 2]);
        }
        tri.push(n);
      }
  return { positions: Float64Array.from(pos), triangles: Uint32Array.from(tri) };
}

/**
 * Joins the mesh's overlapping closed pieces into one solid on the engine.
 * Gives back the same mesh when there is nothing to join.
 */
export async function joinPieces(mesh: Mesh, engine: EngineClient): Promise<{ mesh: Mesh; info: JoinInfo }> {
  const pieces = piecesOf(mesh);
  const open = pieces.filter((p) => !p.closed);
  const solids = pieces.filter((p) => p.closed && p.volume > 0);
  const hollows = pieces.filter((p) => p.closed && p.volume <= 0);
  const nothing = { mesh, info: { joined: 0, solids: solids.length, left: open.length, why: open.length ? `${open.length} piece${open.length === 1 ? ' has' : 's have'} open edges` : undefined } };
  // Only pieces that overlap another piece need joining.
  const touching = solids.filter((a) => solids.some((b) => a !== b && overlap(a, b)));
  if (touching.length < 2) return nothing;
  // Each hollow goes with the smallest solid piece around it.
  const groups = new Map<Piece, Piece[]>(solids.map((s) => [s, [s]]));
  const lostHollows: Piece[] = [];
  for (const h of hollows) {
    const around = solids.filter((s) => inside(h, s)).sort((a, b) => a.volume - b.volume)[0];
    if (around) groups.get(around)!.push(h);
    else lostHollows.push(h);
  }
  const handles: number[] = [];
  const kept: Piece[] = [...open, ...lostHollows];
  let refused = 0;
  try {
    for (const s of touching) {
      const part = meshOf(mesh, groups.get(s)!);
      try {
        handles.push(await engine.solid(part.positions, part.triangles));
      } catch {
        refused++;
        kept.push(...groups.get(s)!);
      }
    }
    if (handles.length < 2) {
      await engine.free(handles);
      return { ...nothing, info: { ...nothing.info, why: refused ? `${refused} piece${refused === 1 ? ' is' : 's are'} not a closed solid the engine can join` : nothing.info.why } };
    }
    const joined = await engine.union(handles);
    const out = await engine.mesh(joined);
    await engine.free([...handles, joined]);
    // The joined solid, then every piece that was not part of the join, as it was.
    const untouched = solids.filter((s) => !touching.includes(s)).flatMap((s) => groups.get(s)!);
    const rest = meshOf(mesh, [...untouched, ...kept]);
    const nv = out.positions.length / 3;
    const positions = new Float32Array(out.positions.length + rest.positions.length);
    positions.set(out.positions);
    positions.set(rest.positions, out.positions.length);
    const indices = new Uint32Array(out.triangles.length + rest.triangles.length);
    indices.set(out.triangles);
    for (let i = 0; i < rest.triangles.length; i++) indices[out.triangles.length + i] = rest.triangles[i] + nv;
    const after = piecesOf({ positions, indices }).filter((p) => p.closed && p.volume > 0).length;
    const left = open.length + refused + lostHollows.length;
    const why = [open.length && `${open.length} with open edges`, refused && `${refused} the engine could not read as a solid`].filter(Boolean).join(', ');
    return { mesh: { positions, indices }, info: { joined: handles.length, solids: after, left, why: why || undefined } };
  } catch (e) {
    await engine.free(handles).catch(() => {});
    throw e;
  }
}

/**
 * The mesh as an STL file holds it: corners at the same spot are one corner
 * (an STL keeps no shared corners, so whoever reads it joins them by place).
 * A solid that touches itself at a point or along an edge shows up here as
 * faulty edges, even when it is a sound solid in Anvil.
 */
export function asStl(mesh: Mesh): Mesh {
  const { positions: p, indices: t } = mesh;
  const map = new Map<string, number>();
  const pos: number[] = [];
  const idx = new Uint32Array(t.length);
  for (let k = 0; k < t.length; k++) {
    const v = t[k] * 3;
    const key = `${p[v]},${p[v + 1]},${p[v + 2]}`;
    let n = map.get(key);
    if (n === undefined) {
      n = map.size;
      map.set(key, n);
      pos.push(p[v], p[v + 1], p[v + 2]);
    }
    idx[k] = n;
  }
  return { positions: Float32Array.from(pos), indices: idx };
}
