// Body posts: round posts that hang from the inside of the body down to the
// chassis, with a screw hole or a socket for a brass tube or threaded insert.
// Each post is its own closed piece overlapping the body (slicers merge
// overlapping pieces). Car frame: Z up, front at low X.
import { rayCaster } from './rays.ts';
import type { Mesh, Vec2, Vec3 } from './types.ts';

/** A kind of body post (mm): a screw post has a blind hole from below, a socket a deep one for a tube or insert. */
export interface PostType {
  name: string;
  kind: 'screw' | 'socket';
  outer: number;
  hole: number;
  /** Screw hole depth (0: as deep as it goes). */
  depth: number;
  /** The flare where the post meets the body. */
  fillet?: number;
}
/** One post: where it stands, and its own base height and fixed length if it has them. */
export interface PostSpot {
  x: number;
  y: number;
  base?: number;
  length?: number;
  /** false: no cut mark on a fixed-length post. */
  cutMark?: boolean;
}
/** The posts step's settings. */
export interface PostsParams {
  posts?: PostSpot[];
  type: PostType;
  base?: number;
  length?: number;
  segments?: number;
  /** Anvil 2.0: how close to the outside a post's top may come, at least (mm). */
  keep?: number;
  /** Anvil 2.0: ribs from each post's side up to the wall: 0, 2 or 4. */
  gussets?: number;
}
/** A post with less of its top under the body than this is named: a bare spot or two at the edge of its flare holds as well. */
export const POST_COVER = 0.9;
/** How one post came out: is it made, and how much of its top has the body over it (0 to 1). */
export interface PostStand {
  made: boolean;
  roof: number;
}
/** A mesh built of plain arrays, as revolve makes it. */
export interface ArrayMesh {
  positions: number[];
  indices: number[];
}

// Ready-made post types. Sizes in mm.
export const POST_TYPES: { screw: PostType; socket: PostType; tjet: PostType } = {
  screw: { name: 'M2 screw post', kind: 'screw', outer: 4.0, hole: 1.6, depth: 6, fillet: 1.2 },
  socket: { name: 'Brass tube / insert socket', kind: 'socket', outer: 4.6, hole: 3.1, depth: 0, fillet: 1.2 },
  // 1:64 (HO) T-Jet chassis: two posts on the centre line, front and rear, for the small
  // thread-forming body screws (1-72 or 2-56) that go up through the chassis.
  tjet: { name: 'T-Jet post (1-72 / 2-56 screw)', kind: 'screw', outer: 3.2, hole: 1.5, depth: 4.5, fillet: 0.8 },
};

// untrusted: a post type typed in, or read from a project file or the library.
export function checkPostType(t: any): PostType {
  if (!(t?.outer > 0) || !(t.hole >= 0) || t.hole >= t.outer) throw Error('A post needs a hole smaller than the post.');
  return t;
}
// How thick the wall of the post is round its hole.
export const postWall = (t: Pick<PostType, 'outer' | 'hole'>) => (t.outer - t.hole) / 2;

// A closed solid made by turning a profile [[r, z], ...] round the Z axis
// at (cx, cy). Points with r = 0 become a single point on the axis.
export function revolve(profile: readonly Vec2[], cx: number, cy: number, segments = 32): ArrayMesh {
  const pos: number[] = [],
    idx: number[] = [];
  const ring = profile.map(([r, z]): { pole?: number; start?: number } => {
    if (r <= 1e-9) {
      pos.push(cx, cy, z);
      return { pole: pos.length / 3 - 1 };
    }
    const start = pos.length / 3;
    for (let k = 0; k < segments; k++) {
      const a = (2 * Math.PI * k) / segments;
      pos.push(cx + r * Math.cos(a), cy + r * Math.sin(a), z);
    }
    return { start };
  });
  const at = (p: { pole?: number; start?: number }, k: number) => (p.pole !== undefined ? p.pole : p.start! + (k % segments));
  for (let i = 0; i < profile.length; i++) {
    const a = ring[i], b = ring[(i + 1) % profile.length];
    if (a.pole !== undefined && b.pole !== undefined) continue; // along the axis: no surface
    for (let k = 0; k < segments; k++) {
      const a0 = at(a, k), a1 = at(a, k + 1), b0 = at(b, k), b1 = at(b, k + 1);
      if (a.pole !== undefined) idx.push(a0, b0, b1);
      else if (b.pole !== undefined) idx.push(a0, b0, a1);
      else idx.push(a0, b0, b1, a0, b1, a1);
    }
  }
  // Make sure it faces outwards.
  let vol = 0;
  for (let f = 0; f < idx.length; f += 3) {
    const [a, b, c] = [idx[f] * 3, idx[f + 1] * 3, idx[f + 2] * 3];
    vol +=
      pos[a] * (pos[b + 1] * pos[c + 2] - pos[b + 2] * pos[c + 1]) -
      pos[a + 1] * (pos[b] * pos[c + 2] - pos[b + 2] * pos[c]) +
      pos[a + 2] * (pos[b] * pos[c + 1] - pos[b + 1] * pos[c]);
  }
  if (vol < 0) for (let f = 0; f < idx.length; f += 3) [idx[f + 1], idx[f + 2]] = [idx[f + 2], idx[f + 1]];
  return { positions: pos, indices: idx };
}

// The profile of one post, bottom (zb) to top (zt). The top flares out so
// it holds on to the body. Optional V-groove at zCut marks where to cut it.
// The screw hole is measured from holeFrom (the cut mark on a fixed-length post).
export function postProfile(t: PostType, zb: number, zt: number, zCut: number | null = null, holeFrom = zb): Vec2[] {
  const R = t.outer / 2,
    rh = t.hole / 2;
  const f = Math.min(t.fillet ?? 0, (zt - zb) * 0.3);
  const top = zt;
  // Screw post: blind hole from the bottom. Socket: deep hole, top closed by 0.8 mm.
  const depth =
    t.kind === 'socket' || !(t.depth > 0) ? Math.max(0, zt - zb - 0.8) : Math.min(t.depth + Math.max(0, holeFrom - zb), zt - zb - 0.6);
  const p: Vec2[] = [];
  if (rh > 0 && depth > 0) p.push([rh, zb]);
  else p.push([0, zb]);
  p.push([R, zb]);
  if (zCut != null && zCut > zb + 0.3 && zCut < top - f - 0.3) {
    const g = Math.min(0.15, R * 0.1);
    p.push([R, zCut - g], [R - g, zCut], [R, zCut + g]);
  }
  if (f > 0) p.push([R, top - f], [R + f * 0.5, top - f * 0.3], [R + f, top]);
  else p.push([R, top]);
  p.push([0, top]);
  if (rh > 0 && depth > 0) p.push([0, zb + depth], [rh, zb + depth]);
  return p;
}

// params: { posts: [{ x, y, base?, length? }], type, base, length }
//   base:   height of the posts' bottom (chassis deck + float gap)
//   length: fixed length (hangs from the body; cut to fit), else automatic
// A post's own base / length win over the shared ones.
export function applyPosts(mesh: Mesh, { posts: list = [], type, base = 0, length = 0, segments = 32 }: PostsParams): Mesh & { info: { made: number; bodyBottom: number; warnings: string[]; stands: PostStand[] } } {
  const t = checkPostType(type);
  const posts = list.map((p) => ({ ...p, base: p.base ?? base, length: p.length ?? length }));
  const zs = mesh.positions.filter((_, i) => i % 3 === 2);
  const bodyBottom = zs.length ? zs.reduce((a, b) => Math.min(a, b), Infinity) : 0;
  const cast = rayCaster(mesh.positions, mesh.indices);
  const pos = Array.from(mesh.positions),
    idx = Array.from(mesh.indices);
  const warnings: { post?: PostSpot & { base: number; length: number }; text: string }[] = [];
  const reach = t.outer / 2 + (t.fillet ?? 0);
  const up: Vec3 = [0, 0, 1];
  const stands: PostStand[] = [];
  let made = 0;
  for (const post of posts) {
    // The underside of the body across the whole (flared) top of the post.
    // The flat top goes as far into the wall as it can everywhere while
    // leaving at least 40% of the wall untouched, so it never shows outside.
    const ring = (r: number, n: number) => Array.from({ length: n }, (_, k): Vec2 => [r * Math.cos((2 * k * Math.PI) / n), r * Math.sin((2 * k * Math.PI) / n)]);
    const samples = [[0, 0], ...ring(reach * 0.5, 6), ...ring(reach, 12)];
    let low = Infinity,
      top = Infinity,
      hits = 0;
    for (const [dx, dy] of samples) {
      const o: Vec3 = [post.x + dx, post.y + dy, post.base];
      const d = cast(o, up);
      if (d === Infinity) continue;
      hits++;
      const under = post.base + d;
      const w = cast([o[0], o[1], under + 0.005], up) + 0.005;
      const wall = Number.isFinite(w) ? Math.min(w, 3) : 0.6;
      low = Math.min(low, under);
      top = Math.min(top, under + wall * 0.6);
    }
    if (!hits || !samples.slice(0, 7).some(([dx, dy]) => cast([post.x + dx, post.y + dy, post.base], up) !== Infinity)) {
      warnings.push({ post, text: 'No body above this post' });
      stands.push({ made: false, roof: hits / samples.length });
      continue;
    }
    stands.push({ made: true, roof: hits / samples.length });
    top = Math.max(top, low + 0.05);
    const auto = top - post.base;
    if (auto < t.outer * 0.5) warnings.push({ post, text: 'Very short: the body is almost on the chassis here' });
    const fixed = post.length > 0;
    if (fixed && post.length < auto) warnings.push({ post, text: `Fixed length is ${(auto - post.length).toFixed(1)} mm too short to reach the chassis` });
    const zb = fixed ? top - Math.max(post.length, 1) : post.base;
    const cutAt = fixed && post.cutMark !== false ? post.base : null;
    const m = revolve(postProfile(t, zb, top, cutAt, fixed ? Math.max(zb, post.base) : zb), post.x, post.y, segments);
    const off = pos.length / 3;
    pos.push(...m.positions);
    for (const v of m.indices) idx.push(v + off);
    made++;
  }
  if (postWall(t) < 0.8) warnings.push({ text: `The post wall round the hole is only ${postWall(t).toFixed(2)} mm` });
  return {
    positions: Float32Array.from(pos),
    indices: Uint32Array.from(idx),
    // bodyBottom: the lowest point before the posts, so the chassis does not
    // drop when a long fixed-length post hangs below the body.
    info: { made, bodyBottom, stands, warnings: warnings.map((w) => (w.post ? `${w.text} (at ${w.post.x.toFixed(1)}, ${w.post.y.toFixed(1)})` : w.text)) },
  };
}

// Seen from above: how much of a round spot lies in a closed outline (0 to 1).
function shareInside(x: number, y: number, r: number, outline: readonly Vec3[]): number {
  let n = 0;
  const spots: Vec2[] = [[x, y], ...Array.from({ length: 16 }, (_, k): Vec2 => [x + r * Math.cos((k * Math.PI) / 8), y + r * Math.sin((k * Math.PI) / 8)])];
  for (const [px, py] of spots) {
    let inside = false;
    for (let i = 0, j = outline.length - 1; i < outline.length; j = i++) {
      const [ax, ay] = outline[i]!, [bx, by] = outline[j]!;
      if (ay > py !== by > py && px < ((bx - ax) * (py - ay)) / (by - ay) + ax) inside = !inside;
    }
    if (inside) n++;
  }
  return n / spots.length;
}

/**
 * What is wrong with the posts, in words, each by its number in the list ("Post 3"): one that stands in a
 * window or has no body over it, and what the step warned of. A post with the body over (nearly) all of its top has
 * nothing to tell. stands: from the step's info (left out by an older engine: then only the posts that were
 * not made are known). windows: the open windows, by name.
 */
export function postTroubles(p: Pick<PostsParams, 'posts' | 'type'>, info: { warnings?: readonly string[]; stands?: readonly PostStand[] } | null | undefined, windows: readonly { name: string; points: readonly Vec3[] }[] = []): string[] {
  const posts = p.posts ?? [], out: string[] = [], bare = new Set<number>();
  const at = (w: string) => {
    const m = / \(at (-?[\d.]+), (-?[\d.]+)\)$/.exec(w);
    return m ? posts.findIndex((q) => Math.abs(q.x - +m[1]!) < 0.051 && Math.abs(q.y - +m[2]!) < 0.051) : -1;
  };
  for (const w of info?.warnings ?? []) if (/^No body above this post/.test(w)) bare.add(at(w));
  // Posts with the same trouble in one sentence, a left and right pair for one.
  const same = new Map<string, { many: string; no: number[] }>();
  posts.forEach((q, i) => {
    const s = info?.stands?.[i], none = s ? !s.made : bare.has(i);
    if (!none && !(s && s.roof < POST_COVER)) return;
    const r = p.type.outer / 2 + (p.type.fillet ?? 0);
    const over = windows.map((w) => ({ name: w.name.toLowerCase(), share: shareInside(q.x, q.y, r, w.points) })).sort((a, b) => b.share - a.share)[0];
    const where = over && over.share > 0 ? over.name : '';
    const [one, many] = none
      ? where
        ? [`stands in the ${where}: there is no roof over it, so it is not made. Move it.`, `stand in the ${where}: there is no roof over them, so they are not made. Move them.`]
        : ['has no body over it, so it is not made. Move it.', 'have no body over them, so they are not made. Move them.']
      : where
        ? [`stands partly in the ${where}. Move it.`, `stand partly in the ${where}. Move them.`]
        : ['is only partly under the body. Move it.', 'are only partly under the body. Move them.'];
    if (!same.has(one!)) same.set(one!, { many: many!, no: [] });
    same.get(one!)!.no.push(i + 1);
  });
  for (const [one, { many, no }] of same) out.push(no.length === 1 ? `Post ${no[0]} ${one}` : `Posts ${no.slice(0, -1).join(', ')} and ${no.at(-1)} ${many}`);
  for (const w of info?.warnings ?? []) {
    const i = at(w);
    if (/^No body above this post/.test(w) && i >= 0) continue;
    const text = i < 0 ? w : `Post ${i + 1}: ${w.replace(/ \(at [^)]*\)$/, '').replace(/^[A-Z]/, (c) => c.toLowerCase())}`;
    out.push(/[.!?]$/.test(text) ? text : `${text}.`);
  }
  return out;
}

// A single loose post, standing on Z = 0, to print separately.
export function loosePost(type: unknown, length: number): Mesh {
  const t = checkPostType(type);
  const m = revolve(postProfile({ ...t, fillet: 0 }, 0, length), 0, 0, 48);
  return { positions: Float32Array.from(m.positions), indices: Uint32Array.from(m.indices) };
}

// Common screws and tubes (Anvil 2.0): starting sizes for a post type. A
// self-tapping screw wants a hole a little under its thread; a brass tube a
// socket a little over its outside. Print the fit range to settle it.
export const FASTENERS: { id: string; name: string; type: PostType }[] = [
  { id: 'm14', name: 'M1.4 self-tapping screw', type: { name: 'M1.4 screw', kind: 'screw', outer: 3.0, hole: 1.1, depth: 6, fillet: 0.6 } },
  { id: 'm16', name: 'M1.6 self-tapping screw', type: { name: 'M1.6 screw', kind: 'screw', outer: 3.2, hole: 1.3, depth: 6, fillet: 0.6 } },
  { id: 'm2', name: 'M2 self-tapping screw', type: { name: 'M2 screw', kind: 'screw', outer: 3.8, hole: 1.7, depth: 7, fillet: 0.7 } },
  { id: 'tube2', name: '2 mm brass tube', type: { name: '2 mm tube socket', kind: 'socket', outer: 4.0, hole: 2.1, depth: 0, fillet: 0.7 } },
  { id: 'tube3', name: '3 mm brass tube', type: { name: '3 mm tube socket', kind: 'socket', outer: 5.0, hole: 3.1, depth: 0, fillet: 0.8 } },
];

// A fit range (Anvil 2.0): five posts in a row under one strip of wall, their
// holes from 0.2 smaller to 0.2 larger than set, each told by a row of notches
// beside it (1 to 5, the middle one as set). Try the screw or tube in each and
// keep the hole that fits best. Printed upside down it needs no supports.
export const FIT_STEPS = [-0.2, -0.1, 0, 0.1, 0.2];
export function fitRangePiece(type: unknown, wall = 1, length = 8): Mesh {
  const t = checkPostType(type);
  const gap = Math.max(t.outer * 2, 6), n = FIT_STEPS.length;
  const sx = (gap * n) / 2, sy = Math.max(t.outer * 1.5, 6);
  const pos: number[] = [], idx: number[] = [];
  const add = (m: { positions: ArrayLike<number>; indices: ArrayLike<number> }, dx = 0, dy = 0) => {
    const o = pos.length / 3;
    for (let i = 0; i < m.positions.length; i += 3) pos.push(m.positions[i]! + dx, m.positions[i + 1]! + dy, m.positions[i + 2]!);
    for (let i = 0; i < m.indices.length; i++) idx.push(m.indices[i]! + o);
  };
  const cube = (x0: number, y0: number, z0: number, x1: number, y1: number, z1: number) => ({
    positions: [x0, y0, z0, x1, y0, z0, x1, y1, z0, x0, y1, z0, x0, y0, z1, x1, y0, z1, x1, y1, z1, x0, y1, z1],
    indices: [0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4, 1, 2, 6, 1, 6, 5, 2, 3, 7, 2, 7, 6, 3, 0, 4, 3, 4, 7],
  });
  add(cube(-sx, -sy, 0, sx, sy, wall));
  FIT_STEPS.forEach((d, k) => {
    const x = -sx + gap * (k + 0.5);
    const hole = Math.max(0.3, t.hole + d);
    if (hole >= t.outer - 0.4) throw Error('The post is too thin for the fit range: make it wider, or the hole smaller.');
    add(revolve(postProfile({ ...t, hole }, -length, wall * 0.5), 0, 0, 48), x, 0);
    // k + 1 notches standing on the wall beside the post, to tell them apart
    for (let j = 0; j <= k; j++) add(cube(x - gap * 0.4 + j * 0.9, sy - 1.6, wall, x - gap * 0.4 + j * 0.9 + 0.6, sy - 0.6, wall + 0.6));
  });
  return { positions: Float32Array.from(pos), indices: Uint32Array.from(idx) };
}

// A fit test piece: one post hanging under a small square of wall. Printed
// upside down it needs no supports.
export function fitTestPiece(type: unknown, wall = 1, length = 8): Mesh {
  const t = checkPostType(type);
  const s = Math.max(t.outer * 3, 12) / 2;
  const box = {
    positions: [-s, -s, 0, s, -s, 0, s, s, 0, -s, s, 0, -s, -s, wall, s, -s, wall, s, s, wall, -s, s, wall],
    indices: [0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4, 1, 2, 6, 1, 6, 5, 2, 3, 7, 2, 7, 6, 3, 0, 4, 3, 4, 7],
  };
  const post = revolve(postProfile(t, -length, wall * 0.5), 0, 0, 48);
  const off = box.positions.length / 3;
  return {
    positions: Float32Array.from([...box.positions, ...post.positions]),
    indices: Uint32Array.from([...box.indices, ...post.indices.map((v) => v + off)]),
  };
}
