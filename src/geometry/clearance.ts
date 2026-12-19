// Does the body clear the chassis? Every corner of the body is checked
// against the tyres, the room the guide swings in, and the chassis itself
// (its STL when there is one, else the deck from its numbers). A corner
// closer than the gap to keep counts as a hit; so do points across each
// triangle near them (a tyre poking through a large triangle). Car frame: front at low X,
// Y across (+Y right), Z up.
import { BufferAttribute, BufferGeometry, Triangle, Vector3 } from 'three';
import { MeshBVH } from 'three-mesh-bvh';
import type { Mesh, Vec3 } from './types.ts';

/** One pair of wheels: tyre diameter and width, and how far out each tyre's middle is. */
export interface ClearanceAxle {
  diameter: number;
  width: number;
  inOut: number;
}
/** What the check needs of a chassis (mm, car frame). */
export interface ClearanceChassis {
  frontX: number;
  wheelbase: number;
  deck: number;
  guideAhead: number;
  guideRadius?: number | null;
  guideHeight?: number | null;
  front: ClearanceAxle;
  rear: ClearanceAxle;
}
export interface GuideZone {
  x: number;
  y: number;
  r: number;
  top: number;
}
export interface TyreZone {
  key: string;
  pair: 'front' | 'rear';
  label: string;
  x: number;
  y: number;
  z: number;
  r: number;
  half: number;
}
export interface DeckZone {
  x0: number;
  x1: number;
  half: number;
  top: number;
}
export interface ChassisZones {
  tyres: TyreZone[];
  guide: GuideZone;
  deck: DeckZone | null;
}
export interface ClearanceOptions {
  gap?: number;
  /** The chassis STL, placed. */
  mesh?: Mesh | null;
  /** Corners to leave out. */
  skip?: ((x: number, y: number, z: number) => boolean) | null;
}
/** A part of the chassis the body is checked against. */
export interface ClearancePart {
  key: string;
  pair?: 'front' | 'rear';
  label: string;
  kind: 'tyre' | 'guide' | 'chassis';
}
/** A part the body hits: how many corners, how deep, and where. */
export interface ClearanceHit extends ClearancePart {
  corners: number;
  depth: number;
  at: Vec3;
  radius: number;
}
export interface ClearanceResult {
  /** 1 = the face hits. */
  faces: Uint8Array;
  parts: ClearanceHit[];
}
interface Spot {
  n: number;
  d: number;
  c: Vec3;
  vs: number[];
  more?: number;
}

// The room the guide needs: a round zone round the guide post, from the
// track up to the top of the guide (braid plates and nut).
export function guideZone(c: ClearanceChassis, ground: number): GuideZone {
  const D = c.front.diameter;
  return {
    x: c.frontX - c.guideAhead,
    y: 0,
    r: c.guideRadius ?? Math.round(D * 0.4 * 10) / 10,
    top: ground + (c.guideHeight ?? Math.round(Math.max(c.deck, D * 0.5) * 10) / 10),
  };
}

// Where the parts of the chassis are, for the check and for the ghost.
export function chassisZones(c: ClearanceChassis, ground: number, withDeck = true): ChassisZones {
  const tyres: TyreZone[] = [];
  for (const [key, x] of [['front', c.frontX], ['rear', c.frontX + c.wheelbase]] as const) {
    const t = c[key];
    for (const side of [-1, 1])
      tyres.push({ key: `${key}-${side < 0 ? 'left' : 'right'}`, pair: key, label: `${key === 'front' ? 'Front' : 'Rear'} ${side < 0 ? 'left' : 'right'} tyre`, x, y: side * t.inOut, z: ground + t.diameter / 2, r: t.diameter / 2, half: t.width / 2 });
  }
  let deck: DeckZone | null = null;
  if (withDeck) {
    const inner = Math.min(c.front.inOut - c.front.width / 2, c.rear.inOut - c.rear.width / 2) * 2 * 0.9;
    const thick = Math.max(c.deck * 0.15, 0.5);
    deck = {
      x0: c.frontX - c.front.diameter * 0.3,
      x1: c.frontX + c.wheelbase + c.rear.diameter * 0.3,
      half: Math.max(inner, 1) / 2,
      top: ground + c.deck + thick / 2,
    };
  }
  return { tyres, guide: guideZone(c, ground), deck };
}

// body: { positions, indices }. c: the chassis. ground: track height.
// opts.gap: room to keep. opts.mesh: the chassis STL, placed. opts.skip(p):
// corners to leave out (where the posts meet the chassis).
// Returns { faces: Uint8Array (1 = hits), parts: [...] }, each part with
// { key, label, kind, corners, depth (how far into the gap or the part), at, radius }.
// How far a point is into the room round a tyre (the tyre grown by the gap),
// > 0 when it is. Measured as the true distance from the tyre, so a point off
// the tyre's edge counts by its distance round the edge, as Tyres measures it
// (Anvil 1 grew the tyre into a square-edged block, so a point there was too
// close by up to 0.4 of the gap more than it was).
function tyreDepth(t: { x: number; y: number; z: number; r: number; half: number }, x: number, y: number, z: number, gap: number) {
  const dr = Math.hypot(x - t.x, z - t.z) - t.r,
    da = Math.abs(y - t.y) - t.half;
  const d = dr <= 0 && da <= 0 ? Math.max(dr, da) : Math.hypot(Math.max(dr, 0), Math.max(da, 0));
  return gap - d;
}

export function checkClearance(body: Mesh, c: ClearanceChassis, ground: number, { gap = 0.5, mesh = null, skip = null }: ClearanceOptions = {}): ClearanceResult {
  const P = body.positions, T = body.indices;
  const V = P.length / 3;
  const zones = chassisZones(c, ground, !mesh);
  const hit = new Int16Array(V).fill(-1); // part index per corner
  const depth = new Float32Array(V);
  const parts: ClearancePart[] = [];
  // Closer than this is right on the edge of the gap (a cut made to it): fine.
  const EDGE = 0.01;
  const mark = (v: number, part: number, d: number) => {
    if (d < EDGE) return;
    if (d <= depth[v] && hit[v] >= 0) return;
    hit[v] = part;
    depth[v] = d;
  };
  const left = (v: number) => skip && skip(P[v * 3], P[v * 3 + 1], P[v * 3 + 2]);

  for (const t of zones.tyres) {
    const id = parts.push({ key: t.key, pair: t.pair, label: t.label, kind: 'tyre' }) - 1;
    for (let v = 0; v < V; v++) {
      const d = tyreDepth(t, P[v * 3], P[v * 3 + 1], P[v * 3 + 2], gap);
      if (d <= 0 || left(v)) continue;
      mark(v, id, d);
    }
  }
  {
    const g = zones.guide;
    const id = parts.push({ key: 'guide', label: 'Guide', kind: 'guide' }) - 1;
    for (let v = 0; v < V; v++) {
      const z = P[v * 3 + 2];
      if (z >= g.top + gap) continue;
      const d = Math.hypot(P[v * 3] - g.x, P[v * 3 + 1] - g.y);
      if (d >= g.r + gap || left(v)) continue;
      mark(v, id, Math.min(g.r + gap - d, g.top + gap - z));
    }
  }
  if (zones.deck) {
    const k = zones.deck;
    const id = parts.push({ key: 'deck', label: 'Chassis deck', kind: 'chassis' }) - 1;
    for (let v = 0; v < V; v++) {
      const x = P[v * 3], y = Math.abs(P[v * 3 + 1]), z = P[v * 3 + 2];
      if (x <= k.x0 || x >= k.x1 || y >= k.half || z >= k.top + gap || left(v)) continue;
      mark(v, id, k.top + gap - z);
    }
  }
  // A point's deepest hit on the chassis file (its part, how deep), for the triangle pass below.
  let chassisAt: ((x: number, y: number, z: number) => [number, number] | null) | null = null;
  let chassisBox: { lo: number[]; hi: number[] } | null = null;
  if (mesh) {
    // The chassis's own file: closer than the gap, or inside it.
    const geo = new BufferGeometry();
    geo.setAttribute('position', new BufferAttribute(mesh.positions, 3));
    geo.setIndex(new BufferAttribute(Uint32Array.from(mesh.indices), 1));
    const bvh = new MeshBVH(geo);
    const box = { lo: [Infinity, Infinity, Infinity], hi: [-Infinity, -Infinity, -Infinity] };
    for (let i = 0; i < mesh.positions.length; i++) {
      box.lo[i % 3] = Math.min(box.lo[i % 3], mesh.positions[i]);
      box.hi[i % 3] = Math.max(box.hi[i % 3], mesh.positions[i]);
    }
    const id = parts.push({ key: 'chassis', label: 'Chassis', kind: 'chassis' }) - 1;
    const p = new Vector3(), n = new Vector3(), tri = new Triangle();
    const pa = new Vector3(), pb = new Vector3(), pc = new Vector3();
    const cp = geo.index!.array, pos = geo.attributes.position;
    chassisBox = box;
    chassisAt = (x, y, z) => {
      if (x < box.lo[0] - gap || x > box.hi[0] + gap || y < box.lo[1] - gap || y > box.hi[1] + gap || z < box.lo[2] - gap || z > box.hi[2] + gap) return null;
      const res = bvh.closestPointToPoint(p.set(x, y, z));
      if (!res) return null;
      const f = res.faceIndex;
      pa.fromBufferAttribute(pos, cp[f * 3]);
      pb.fromBufferAttribute(pos, cp[f * 3 + 1]);
      pc.fromBufferAttribute(pos, cp[f * 3 + 2]);
      tri.set(pa, pb, pc).getNormal(n);
      const inside = n.dot(p.clone().sub(res.point)) < 0;
      if (!inside && res.distance >= gap) return null;
      return [id, inside ? gap + res.distance : gap - res.distance];
    };
    for (let v = 0; v < V; v++) {
      const x = P[v * 3], y = P[v * 3 + 1], z = P[v * 3 + 2];
      if (x < box.lo[0] - gap || x > box.hi[0] + gap || y < box.lo[1] - gap || y > box.hi[1] + gap || z < box.lo[2] - gap || z > box.hi[2] + gap) continue;
      if (left(v)) continue;
      const res = bvh.closestPointToPoint(p.set(x, y, z));
      if (!res) continue;
      const f = res.faceIndex;
      pa.fromBufferAttribute(pos, cp[f * 3]);
      pb.fromBufferAttribute(pos, cp[f * 3 + 1]);
      pc.fromBufferAttribute(pos, cp[f * 3 + 2]);
      tri.set(pa, pb, pc).getNormal(n);
      const inside = n.dot(p.clone().sub(res.point)) < 0;
      const d = res.distance;
      if (!inside && d >= gap) continue;
      mark(v, id, inside ? gap + d : gap - d);
    }
  }

  // Points across each triangle near the chassis, closer together than half
  // the gap: a tyre or the chassis poking through the middle of a large
  // triangle hits too, and the triangle's corners count as the hit.
  {
    const tyreIds = zones.tyres.map((t) => parts.findIndex((q) => q.key === t.key));
    const guideId = parts.findIndex((q) => q.key === 'guide'), deckId = parts.findIndex((q) => q.key === 'deck');
    const pointHit = (x: number, y: number, z: number): [number, number] | null => {
      let best: [number, number] | null = null;
      const take = (id: number, d: number) => {
        if (d >= EDGE && (!best || d > best[1])) best = [id, d];
      };
      zones.tyres.forEach((t, i) => {
        const d = tyreDepth(t, x, y, z, gap);
        if (d > 0) take(tyreIds[i], d);
      });
      const g = zones.guide;
      if (z < g.top + gap) {
        const d = Math.hypot(x - g.x, y - g.y);
        if (d < g.r + gap) take(guideId, Math.min(g.r + gap - d, g.top + gap - z));
      }
      const k = zones.deck;
      if (k && x > k.x0 && x < k.x1 && Math.abs(y) < k.half && z < k.top + gap) take(deckId, k.top + gap - z);
      if (chassisAt) {
        const c = chassisAt(x, y, z);
        if (c) take(c[0], c[1]);
      }
      return best;
    };
    // Where anything is to be found: boxes round the tyres, the guide, the deck and the chassis file.
    const boxes: number[][] = zones.tyres.map((t) => [t.x - t.r - gap, t.y - t.half - gap, t.z - t.r - gap, t.x + t.r + gap, t.y + t.half + gap, t.z + t.r + gap]);
    const g = zones.guide;
    boxes.push([g.x - g.r - gap, g.y - g.r - gap, -Infinity, g.x + g.r + gap, g.y + g.r + gap, g.top + gap]);
    if (zones.deck) boxes.push([zones.deck.x0, -zones.deck.half, -Infinity, zones.deck.x1, zones.deck.half, zones.deck.top + gap]);
    if (chassisBox) boxes.push([chassisBox.lo[0] - gap, chassisBox.lo[1] - gap, chassisBox.lo[2] - gap, chassisBox.hi[0] + gap, chassisBox.hi[1] + gap, chassisBox.hi[2] + gap]);
    const step = Math.max(gap / 2, 0.25);
    for (let f = 0; f < T.length / 3; f++) {
      const a = T[f * 3], b = T[f * 3 + 1], c = T[f * 3 + 2];
      const lo = [0, 1, 2].map((k) => Math.min(P[a * 3 + k], P[b * 3 + k], P[c * 3 + k])), hi = [0, 1, 2].map((k) => Math.max(P[a * 3 + k], P[b * 3 + k], P[c * 3 + k]));
      if (!boxes.some((q) => lo[0] <= q[3] && hi[0] >= q[0] && lo[1] <= q[4] && hi[1] >= q[1] && lo[2] <= q[5] && hi[2] >= q[2])) continue;
      const edge = Math.max(
        Math.hypot(P[b * 3] - P[a * 3], P[b * 3 + 1] - P[a * 3 + 1], P[b * 3 + 2] - P[a * 3 + 2]),
        Math.hypot(P[c * 3] - P[b * 3], P[c * 3 + 1] - P[b * 3 + 1], P[c * 3 + 2] - P[b * 3 + 2]),
        Math.hypot(P[a * 3] - P[c * 3], P[a * 3 + 1] - P[c * 3 + 1], P[a * 3 + 2] - P[c * 3 + 2]),
      );
      if (edge <= step) continue; // its corners are close enough together
      const n = Math.min(200, Math.ceil(edge / step));
      let worst: [number, number] | null = null;
      for (let i = 0; i <= n; i++)
        for (let j = 0; i + j <= n; j++) {
          if ((i === 0 && j === 0) || i === n || j === n) continue; // the corners themselves are checked above
          const u = i / n, w = j / n;
          const x = P[a * 3] + u * (P[b * 3] - P[a * 3]) + w * (P[c * 3] - P[a * 3]);
          const y = P[a * 3 + 1] + u * (P[b * 3 + 1] - P[a * 3 + 1]) + w * (P[c * 3 + 1] - P[a * 3 + 1]);
          const z = P[a * 3 + 2] + u * (P[b * 3 + 2] - P[a * 3 + 2]) + w * (P[c * 3 + 2] - P[a * 3 + 2]);
          if (skip && skip(x, y, z)) continue;
          const h = pointHit(x, y, z);
          if (h && (!worst || h[1] > worst[1])) worst = h;
        }
      if (worst) for (const v of [a, b, c]) if (!left(v)) mark(v, worst[0], worst[1]);
    }
  }

  // Faces: any corner that hits. Each part: how many corners, how deep, and
  // where (middle and reach of its corners).
  const faces = new Uint8Array(T.length / 3);
  for (let f = 0; f < faces.length; f++) if (hit[T[f * 3]] >= 0 || hit[T[f * 3 + 1]] >= 0 || hit[T[f * 3 + 2]] >= 0) faces[f] = 1;
  const sum = parts.map(() => ({ n: 0, d: 0, c: [0, 0, 0] as Vec3 }));
  for (let v = 0; v < V; v++) {
    if (hit[v] < 0) continue;
    const s = sum[hit[v]];
    s.n++;
    s.d = Math.max(s.d, depth[v]);
    for (let k = 0; k < 3; k++) s.c[k] += P[v * 3 + k];
  }
  const out: ClearanceHit[] = [];
  parts.forEach((part, i) => {
    const s = sum[i];
    if (!s.n) return;
    const at = s.c.map((x) => x / s.n) as Vec3;
    let radius = 0;
    for (let v = 0; v < V; v++) if (hit[v] === i) radius = Math.max(radius, Math.hypot(P[v * 3] - at[0], P[v * 3 + 1] - at[1], P[v * 3 + 2] - at[2]));
    out.push({ ...part, corners: s.n, depth: s.d, at, radius });
  });
  // Chassis hits in more than one place (motor, magnet): one entry each.
  return { faces, parts: splitChassis(out, P, T, hit, depth, parts) };
}

// Split the chassis part's corners into the separate spots they form on the body.
function splitChassis(out: ClearanceHit[], P: Float32Array, T: Uint32Array, hit: Int16Array, depth: Float32Array, parts: ClearancePart[]): ClearanceHit[] {
  const id = parts.findIndex((p) => p.key === 'chassis');
  const entry = out.find((p) => p.key === 'chassis');
  if (id < 0 || !entry) return out;
  const V = P.length / 3;
  const root = new Int32Array(V).map((_, i) => i);
  const find = (a: number) => {
    while (root[a] !== a) a = root[a] = root[root[a]];
    return a;
  };
  for (let f = 0; f < T.length; f += 3)
    for (let k = 0; k < 3; k++) {
      const a = T[f + k], b = T[f + ((k + 1) % 3)];
      if (hit[a] === id && hit[b] === id) root[find(a)] = find(b);
    }
  const groups = new Map<number, Spot>();
  for (let v = 0; v < V; v++) {
    if (hit[v] !== id) continue;
    const r = find(v);
    const g = groups.get(r) ?? groups.set(r, { n: 0, d: 0, c: [0, 0, 0], vs: [] }).get(r)!;
    g.n++;
    g.d = Math.max(g.d, depth[v]);
    g.vs.push(v);
    for (let k = 0; k < 3; k++) g.c[k] += P[v * 3 + k];
  }
  // Every spot counts, a lone corner too. The eight biggest are listed one by
  // one; any more are listed together, so none is ever left out.
  const groupsBySize = [...groups.values()].sort((a, b) => b.n - a.n);
  const listed = groupsBySize.slice(0, 8);
  const rest = groupsBySize.slice(8);
  if (rest.length) {
    const m: Spot = { n: 0, d: 0, c: [0, 0, 0], vs: [] };
    for (const g of rest) {
      m.n += g.n;
      m.d = Math.max(m.d, g.d);
      m.vs.push(...g.vs);
      for (let k = 0; k < 3; k++) m.c[k] += g.c[k];
    }
    listed.push(Object.assign(m, { more: rest.length }));
  }
  const spots = listed.map((g, i) => {
    const at = g.c.map((x) => x / g.n) as Vec3;
    let radius = 0;
    for (const v of g.vs) radius = Math.max(radius, Math.hypot(P[v * 3] - at[0], P[v * 3 + 1] - at[1], P[v * 3 + 2] - at[2]));
    const label = g.more ? `Chassis, ${g.more} more spots` : i ? `Chassis, spot ${i + 1}` : 'Chassis';
    return { ...entry, key: `chassis-${i}`, label, corners: g.n, depth: g.d, at, radius };
  });
  return [...out.filter((p) => p.key !== 'chassis'), ...spots];
}
