// 3MF files (Anvil 2.0): the body and any parts that print on their own, each its
// own object, in millimetres. A 3MF is a zip of a few XML files; this writes the
// zip itself (stored, not compressed: the slicer reads it the same).
import type { Mesh } from './types.ts';

const CRC = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(b: Uint8Array) {
  let c = 0xffffffff;
  for (let i = 0; i < b.length; i++) c = CRC[(c ^ b[i]!) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** A zip of the files: as they are (method 0), or deflated (method 8) when an entry brings its packed bytes. */
export function zipStored(files: { name: string; data: Uint8Array; packed?: Uint8Array }[]): Uint8Array {
  const enc = new TextEncoder();
  const parts: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;
  for (const f of files) {
    const name = enc.encode(f.name), crc = crc32(f.data), size = f.data.length;
    const body = f.packed ?? f.data, method = f.packed ? 8 : 0;
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true), local.setUint16(4, 20, true), local.setUint16(8, method, true);
    local.setUint32(14, crc, true), local.setUint32(18, body.length, true), local.setUint32(22, size, true), local.setUint16(26, name.length, true);
    parts.push(new Uint8Array(local.buffer), name, body);
    const c = new DataView(new ArrayBuffer(46));
    c.setUint32(0, 0x02014b50, true), c.setUint16(4, 20, true), c.setUint16(6, 20, true), c.setUint16(10, method, true);
    c.setUint32(16, crc, true), c.setUint32(20, body.length, true), c.setUint32(24, size, true), c.setUint16(28, name.length, true), c.setUint32(42, offset, true);
    central.push(new Uint8Array(c.buffer), name);
    offset += 30 + name.length + body.length;
  }
  const cdSize = central.reduce((n, b) => n + b.length, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true), end.setUint16(8, files.length, true), end.setUint16(10, files.length, true), end.setUint32(12, cdSize, true), end.setUint32(16, offset, true);
  const all = [...parts, ...central, new Uint8Array(end.buffer)];
  const out = new Uint8Array(all.reduce((n, b) => n + b.length, 0));
  let at = 0;
  for (const b of all) out.set(b, at), (at += b.length);
  return out;
}

/** The pieces of a mesh (triangles joined by shared corners), biggest first. All of them: see isCrumb for the specks. */
export function meshPieces({ positions, indices }: Mesh): Mesh[] {
  const n = positions.length / 3, parent = new Int32Array(n);
  for (let i = 0; i < n; i++) parent[i] = i;
  const find = (x: number): number => {
    while (parent[x] !== x) x = parent[x] = parent[parent[x]!]!;
    return x;
  };
  for (let t = 0; t < indices.length; t += 3) {
    const a = find(indices[t]!), b = find(indices[t + 1]!), c = find(indices[t + 2]!);
    parent[b] = a, (parent[find(c)] = a);
  }
  const groups = new Map<number, number[]>();
  for (let t = 0; t < indices.length; t += 3) {
    const r = find(indices[t]!);
    let g = groups.get(r);
    if (!g) groups.set(r, (g = []));
    g.push(t);
  }
  const out: Mesh[] = [];
  for (const tris of groups.values()) {
    const map = new Map<number, number>(), pos: number[] = [], idx: number[] = [];
    for (const t of tris)
      for (let k = 0; k < 3; k++) {
        const v = indices[t + k]!;
        let m = map.get(v);
        if (m === undefined) map.set(v, (m = pos.length / 3)), pos.push(positions[v * 3]!, positions[v * 3 + 1]!, positions[v * 3 + 2]!);
        idx.push(m);
      }
    out.push({ positions: Float32Array.from(pos), indices: Uint32Array.from(idx) });
  }
  return out.sort((a, b) => b.indices.length - a.indices.length);
}

const CRUMB_VOLUME = 0.001;  // mm³: a cube of 0.1 mm
const SCRAP_AREA = 1;  // mm²

/** Every edge met as often one way as the other (corners at the same spot count as one). */
function isClosed({ positions: P, indices: I }: Mesh): boolean {
  const ids = new Map<string, number>(), edges = new Map<string, number>();
  const at = (v: number) => {
    const key = `${P[v * 3]! + 0},${P[v * 3 + 1]! + 0},${P[v * 3 + 2]! + 0}`;
    let id = ids.get(key);
    if (id === undefined) ids.set(key, (id = ids.size));
    return id;
  };
  for (let t = 0; t < I.length; t += 3)
    for (let k = 0; k < 3; k++) {
      const a = at(I[t + k]!), b = at(I[t + ((k + 1) % 3)]!);
      if (a === b) continue;
      const key = a < b ? `${a},${b}` : `${b},${a}`;
      edges.set(key, (edges.get(key) ?? 0) + (a < b ? 1 : -1));
    }
  for (const n of edges.values()) if (n) return false;
  return true;
}

/** Volume and skin, measured from the piece's own first corner: a flat open sheet holds nothing wherever it is, and small volumes do not drown in rounding. */
function measure({ positions: P, indices: I }: Mesh): { volume: number; area: number } {
  const o = (I[0] ?? 0) * 3, at = (v: number, k: number) => P[v * 3 + k]! - P[o + k]!;
  let volume = 0, area = 0;
  for (let t = 0; t < I.length; t += 3) {
    const a = I[t]!, b = I[t + 1]!, c = I[t + 2]!;
    const ax = at(a, 0), ay = at(a, 1), az = at(a, 2);
    const ux = at(b, 0) - ax, uy = at(b, 1) - ay, uz = at(b, 2) - az, vx = at(c, 0) - ax, vy = at(c, 1) - ay, vz = at(c, 2) - az;
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    volume += (ax * nx + ay * ny + az * nz) / 6;
    area += Math.hypot(nx, ny, nz) / 2;
  }
  return { volume, area };
}

/**
 * A piece no printer can make: closed with next to nothing in it, or a tiny scrap of open skin.
 * Never by its number of triangles: a plain box or flat pad has only 12.
 */
export function isCrumb(piece: Mesh): boolean {
  const { volume, area } = measure(piece);
  const empty = Math.abs(volume) < CRUMB_VOLUME, scrap = area < SCRAP_AREA;
  if (!empty && !scrap) return false;
  return isClosed(piece) ? empty : scrap;
}

// A shell shut inside another piece (a sealed hollow: its volume is negative) is no
// object of its own: on its own a slicer would take it for an inside-out part. It goes
// into the object of the smallest piece around it, as that piece's cavity.
export function withVoids(pieces: Mesh[]): Mesh[] {
  const info = pieces.map((p) => {
    const P = p.positions, v = measure(p).volume;
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < P.length; i++) (lo[i % 3] = Math.min(lo[i % 3]!, P[i]!)), (hi[i % 3] = Math.max(hi[i % 3]!, P[i]!));
    return { v, lo, hi };
  });
  const into = pieces.map(() => -1);
  info.forEach((q, i) => {
    if (!(q.v < -CRUMB_VOLUME)) return;
    let best = -1, size = Infinity;
    info.forEach((o, j) => {
      if (j === i || !(o.v > 0) || ![0, 1, 2].every((k) => o.lo[k]! <= q.lo[k]! && o.hi[k]! >= q.hi[k]!)) return;
      const sz = (o.hi[0]! - o.lo[0]!) * (o.hi[1]! - o.lo[1]!) * (o.hi[2]! - o.lo[2]!);
      if (sz < size) (best = j), (size = sz);
    });
    into[i] = best;
  });
  const out: Mesh[] = [];
  pieces.forEach((p, i) => {
    if (into[i] >= 0) return;
    const parts = [p, ...pieces.filter((_, k) => into[k] === i)];
    if (parts.length === 1) return void out.push(p);
    let nv = 0, nt = 0;
    for (const q of parts) (nv += q.positions.length), (nt += q.indices.length);
    const pos = new Float32Array(nv), idx = new Uint32Array(nt);
    let pv = 0, pt = 0;
    for (const q of parts) {
      pos.set(q.positions, pv);
      for (let k = 0; k < q.indices.length; k++) idx[pt + k] = q.indices[k]! + pv / 3;
      (pv += q.positions.length), (pt += q.indices.length);
    }
    out.push({ positions: pos, indices: idx });
  });
  return out;
}

/** The files of a 3MF of the mesh: each piece its own object (a sealed hollow kept with the piece around it, crumbs left out), in millimetres. */
function files3MF(mesh: Mesh, title: string): { name: string; data: Uint8Array }[] {
  const enc = new TextEncoder();
  const pieces = withVoids(meshPieces(mesh).filter((p) => !isCrumb(p)));
  const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
  const objects: string[] = [], items: string[] = [];
  pieces.forEach((p, i) => {
    const v: string[] = [], t: string[] = [];
    for (let k = 0; k < p.positions.length; k += 3) v.push(`<vertex x="${p.positions[k]!.toFixed(5)}" y="${p.positions[k + 1]!.toFixed(5)}" z="${p.positions[k + 2]!.toFixed(5)}"/>`);
    for (let k = 0; k < p.indices.length; k += 3) t.push(`<triangle v1="${p.indices[k]}" v2="${p.indices[k + 1]}" v3="${p.indices[k + 2]}"/>`);
    const id = i + 1;
    objects.push(`<object id="${id}" name="${esc(i === 0 ? title : `${title} · part ${i}`)}" type="model"><mesh><vertices>${v.join('')}</vertices><triangles>${t.join('')}</triangles></mesh></object>`);
    items.push(`<item objectid="${id}"/>`);
  });
  const model = `<?xml version="1.0" encoding="UTF-8"?>\n<model unit="millimeter" xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02"><metadata name="Title">${esc(title)}</metadata><metadata name="Application">SlotForge Anvil</metadata><resources>${objects.join('')}</resources><build>${items.join('')}</build></model>`;
  const types = `<?xml version="1.0" encoding="UTF-8"?>\n<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/></Types>`;
  const rels = `<?xml version="1.0" encoding="UTF-8"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Target="/3D/3dmodel.model" Id="rel0" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/></Relationships>`;
  return [
    { name: '[Content_Types].xml', data: enc.encode(types) },
    { name: '_rels/.rels', data: enc.encode(rels) },
    { name: '3D/3dmodel.model', data: enc.encode(model) },
  ];
}
/** A 3MF, stored (not compressed). */
export function encode3MF(mesh: Mesh, title = 'SlotForge Anvil'): Uint8Array {
  return zipStored(files3MF(mesh, title));
}
/** A 3MF with its model deflated (about a fifth of the size), with the platform's CompressionStream. */
export async function encode3MFPacked(mesh: Mesh, title = 'SlotForge Anvil'): Promise<Uint8Array> {
  const files = files3MF(mesh, title);
  const Stream = (globalThis as { CompressionStream?: new (f: string) => TransformStream<Uint8Array, Uint8Array> }).CompressionStream;
  if (!Stream) return zipStored(files);
  const pack = async (b: Uint8Array) => new Uint8Array(await new Response(new Blob([b as Uint8Array<ArrayBuffer>]).stream().pipeThrough(new Stream('deflate-raw'))).arrayBuffer());
  const packed = [];
  for (const f of files) packed.push({ ...f, packed: await pack(f.data) });
  return zipStored(packed);
}

/** The mesh placed for printing: as modelled, roof down (resin: the open side up, so it drains), or sitting on the bed open side down (FDM). Centred over the bed, on it. */
export function placeForPrint({ positions, indices }: Mesh, how: 'model' | 'roofdown' | 'opendown'): Mesh {
  if (how === 'model') return { positions, indices };
  const p = Float32Array.from(positions);
  const idx = Uint32Array.from(indices);
  if (how === 'roofdown') {
    // Half a turn about the length: z → -z, y → -y (a turn, not a mirror, so faces keep their way).
    for (let i = 0; i < p.length; i += 3) (p[i + 1] = -p[i + 1]!), (p[i + 2] = -p[i + 2]!);
  }
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < p.length; i++) (lo[i % 3] = Math.min(lo[i % 3]!, p[i]!)), (hi[i % 3] = Math.max(hi[i % 3]!, p[i]!));
  const d = [-(lo[0]! + hi[0]!) / 2, -(lo[1]! + hi[1]!) / 2, -lo[2]!];
  for (let i = 0; i < p.length; i++) p[i] = p[i]! + d[i % 3]!;
  return { positions: p, indices: idx };
}

/** Shells shut inside a closed body (their volume comes out negative): hollows that trap resin. */
export function trappedHollows(mesh: Mesh): { volume: number; at: [number, number, number]; size: [number, number, number] }[] {
  const out: { volume: number; at: [number, number, number]; size: [number, number, number] }[] = [];
  for (const p of meshPieces(mesh)) {
    if (p.indices.length < 24) continue;
    let v = 0;
    const P = p.positions, I = p.indices;
    for (let t = 0; t < I.length; t += 3) {
      const a = I[t]! * 3, b = I[t + 1]! * 3, c = I[t + 2]! * 3;
      v += (P[a]! * (P[b + 1]! * P[c + 2]! - P[b + 2]! * P[c + 1]!) - P[a + 1]! * (P[b]! * P[c + 2]! - P[b + 2]! * P[c]!) + P[a + 2]! * (P[b]! * P[c + 1]! - P[b + 1]! * P[c]!)) / 6;
    }
    if (!(v < -1e-3)) continue;
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < P.length; i++) (lo[i % 3] = Math.min(lo[i % 3]!, P[i]!)), (hi[i % 3] = Math.max(hi[i % 3]!, P[i]!));
    out.push({ volume: -v, at: [(lo[0]! + hi[0]!) / 2, (lo[1]! + hi[1]!) / 2, (lo[2]! + hi[2]!) / 2], size: [hi[0]! - lo[0]!, hi[1]! - lo[1]!, hi[2]! - lo[2]!] });
  }
  return out.sort((a, b) => b.volume - a.volume);
}
