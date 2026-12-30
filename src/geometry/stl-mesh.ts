import type { Mesh, Vec3 } from './types.ts';

// Three million triangles reads in a few seconds and fits easily in memory;
// Check suggests Reduce for anything over a million.
export const LIMIT = 3_000_000;
function byteView(input: ArrayBuffer | ArrayBufferView): Uint8Array {
  if (input instanceof ArrayBuffer) return new Uint8Array(input);
  if (ArrayBuffer.isView(input))
    return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
  throw new Error('Expected STL file bytes.');
}
function indexedTriangles() {
  const verts: number[] = [],
    tris: number[] = [],
    ids = new Map<string, number>();
  function point(x: number, y: number, z: number) {
    x = Math.fround(x);
    y = Math.fround(y);
    z = Math.fround(z);
    if (![x, y, z].every(Number.isFinite))
      throw new Error('The STL contains invalid vertex coordinates.');
    const key = `${x},${y},${z}`;
    let id = ids.get(key);
    if (id === undefined) {
      id = verts.length / 3;
      verts.push(x, y, z);
      ids.set(key, id);
    }
    tris.push(id);
  }
  return { point, verts, tris };
}

export function readSTLMesh(input: ArrayBuffer | ArrayBufferView): Mesh {
  const bytes = byteView(input);
  const data = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const count = bytes.length >= 84 ? data.getUint32(80, true) : 0;
  const binarySize = 84 + count * 50;
  const asciiHeader = /^\s*solid(?:\s|$)/i.test(
    new TextDecoder().decode(bytes.subarray(0, 256)),
  );
  const target = indexedTriangles();
  if (!asciiHeader || (count > 0 && binarySize <= bytes.length)) {
    if (!count || binarySize > bytes.length)
      throw new Error('The binary STL is empty or truncated.');
    if (count > LIMIT)
      throw new Error(
        `This STL has ${count.toLocaleString()} triangles; Anvil opens up to ${LIMIT.toLocaleString()}. Reduce it in your 3D program first.`,
      );
    for (let i = 0; i < count; i++) {
      let offset = 84 + i * 50 + 12;
      for (let j = 0; j < 3; j++, offset += 12)
        target.point(
          data.getFloat32(offset, true),
          data.getFloat32(offset + 4, true),
          data.getFloat32(offset + 8, true),
        );
    }
  } else {
    if (bytes.length > 180_000_000)
      throw new Error('This ASCII STL exceeds the import size limit.');
    const contents = new TextDecoder().decode(bytes);
    const facets =
      /\bfacet\s+normal\s+\S+\s+\S+\s+\S+\s+outer\s+loop\s+vertex\s+(\S+)\s+(\S+)\s+(\S+)\s+vertex\s+(\S+)\s+(\S+)\s+(\S+)\s+vertex\s+(\S+)\s+(\S+)\s+(\S+)\s+endloop\s+endfacet\b/gi;
    let found = 0;
    for (const m of contents.matchAll(facets)) {
      if (++found > LIMIT)
        throw new Error(`This STL has more than ${LIMIT.toLocaleString()} triangles, the most Anvil opens. Reduce it in your 3D program first.`);
      for (let j = 1; j < 10; j += 3)
        target.point(Number(m[j]), Number(m[j + 1]), Number(m[j + 2]));
    }
    const declared = contents.match(/\bfacet\b/gi)?.length ?? 0;
    if (!found || found !== declared || !/\bendsolid\b/i.test(contents))
      throw new Error(
        'Malformed ASCII STL. Each facet needs three vertices and an endfacet.',
      );
  }
  return {
    positions: Float32Array.from(target.verts),
    indices: Uint32Array.from(target.tris),
  };
}

/**
 * How big the file is when all its points go through m, without making a mesh of it: a few hundredths of a second, so
 * the page can ask it on the spot. The same points as readSTLMesh reads.
 */
export function fileBox(input: ArrayBuffer): (m: readonly (readonly number[])[]) => { min: Vec3; max: Vec3 } {
  let text: Float32Array | null = null;
  return (m) => {
    const min: Vec3 = [Infinity, Infinity, Infinity], max: Vec3 = [-Infinity, -Infinity, -Infinity], [a, b, c] = m as [number[], number[], number[]];
    const point = (x: number, y: number, z: number) => {
      const p = a[0]! * x + a[1]! * y + a[2]! * z, q = b[0]! * x + b[1]! * y + b[2]! * z, r = c[0]! * x + c[1]! * y + c[2]! * z;
      if (p < min[0]) min[0] = p;
      if (p > max[0]) max[0] = p;
      if (q < min[1]) min[1] = q;
      if (q > max[1]) max[1] = q;
      if (r < min[2]) min[2] = r;
      if (r > max[2]) max[2] = r;
    };
    const data = new DataView(input), count = binaryCount(new Uint8Array(input));
    if (count)
      for (let i = 0, at = 96; i < count; i++, at += 50) for (let k = at; k < at + 36; k += 12) point(data.getFloat32(k, true), data.getFloat32(k + 4, true), data.getFloat32(k + 8, true));
    else {
      text ??= readSTLMesh(input).positions;
      for (let i = 0; i < text.length; i += 3) point(text[i]!, text[i + 1]!, text[i + 2]!);
    }
    return { min, max };
  };
}
/** How many triangles a binary STL has; 0: it is written as text, or broken. */
function binaryCount(bytes: Uint8Array): number {
  const count = bytes.length >= 84 ? new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(80, true) : 0;
  return count > 0 && 84 + count * 50 <= bytes.length ? count : 0;
}

// Binary STL in millimetres, with a normal for each triangle.
export function encodeSTL({ positions, indices }: { positions: ArrayLike<number>; indices: ArrayLike<number> }, header = 'SlotForge Anvil'): Uint8Array {
  const count = indices.length / 3;
  const out = new ArrayBuffer(84 + count * 50);
  const view = new DataView(out);
  const title = new TextEncoder().encode(header.slice(0, 79));
  new Uint8Array(out, 0, 80).set(title);
  view.setUint32(80, count, true);
  let o = 84;
  for (let f = 0; f < count; f++) {
    const a = indices[f * 3] * 3,
      b = indices[f * 3 + 1] * 3,
      c = indices[f * 3 + 2] * 3;
    const ux = positions[b] - positions[a],
      uy = positions[b + 1] - positions[a + 1],
      uz = positions[b + 2] - positions[a + 2];
    const vx = positions[c] - positions[a],
      vy = positions[c + 1] - positions[a + 1],
      vz = positions[c + 2] - positions[a + 2];
    let nx = uy * vz - uz * vy,
      ny = uz * vx - ux * vz,
      nz = ux * vy - uy * vx;
    const len = Math.hypot(nx, ny, nz) || 1;
    view.setFloat32(o, nx / len, true);
    view.setFloat32(o + 4, ny / len, true);
    view.setFloat32(o + 8, nz / len, true);
    o += 12;
    for (const v of [a, b, c]) {
      view.setFloat32(o, positions[v], true);
      view.setFloat32(o + 4, positions[v + 1], true);
      view.setFloat32(o + 8, positions[v + 2], true);
      o += 12;
    }
    o += 2;
  }
  return new Uint8Array(out);
}
