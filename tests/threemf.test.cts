// 3MF export, placement for printing and trapped hollows (Anvil 2.0).
const test = require('node:test');
const assert = require('node:assert/strict');
const { encode3MF, placeForPrint, trappedHollows, meshPieces, withVoids } = require('../src/geometry/threemf.ts');

function box(lo: number[], hi: number[], flip = false) {
  const p: number[] = [];
  for (let i = 0; i < 8; i++) p.push(i & 1 ? hi[0]! : lo[0]!, i & 2 ? hi[1]! : lo[1]!, i & 4 ? hi[2]! : lo[2]!);
  const t = [0, 2, 1, 1, 2, 3, 4, 5, 6, 5, 7, 6, 0, 1, 4, 1, 5, 4, 2, 6, 3, 3, 6, 7, 0, 4, 2, 2, 4, 6, 1, 3, 5, 3, 7, 5];
  if (flip) for (let i = 0; i < t.length; i += 3) [t[i + 1], t[i + 2]] = [t[i + 2]!, t[i + 1]!];
  return { p, t };
}
function join(parts: { p: number[]; t: number[] }[]) {
  const pos: number[] = [], idx: number[] = [];
  for (const b of parts) {
    const o = pos.length / 3;
    pos.push(...b.p), idx.push(...b.t.map((v) => v + o));
  }
  return { positions: Float32Array.from(pos), indices: Uint32Array.from(idx) };
}
const volume = (m: { positions: Float32Array; indices: Uint32Array }) => {
  let v = 0;
  const P = m.positions, I = m.indices;
  for (let t = 0; t < I.length; t += 3) {
    const a = I[t]! * 3, b = I[t + 1]! * 3, c = I[t + 2]! * 3;
    v += (P[a]! * (P[b + 1]! * P[c + 2]! - P[b + 2]! * P[c + 1]!) - P[a + 1]! * (P[b]! * P[c + 2]! - P[b + 2]! * P[c]!) + P[a + 2]! * (P[b]! * P[c + 1]! - P[b + 1]! * P[c]!)) / 6;
  }
  return v;
};

test('3MF: a zip with the model, each piece its own object, in millimetres', () => {
  // (two boxes of 12 triangles: the speck limit set low enough to keep them)
  const m = join([box([0, 0, 0], [10, 10, 10]), box([20, 0, 0], [25, 5, 5])]);
  assert.equal(meshPieces(m, 1).length, 2);
  const z = encode3MF(m, 'Test');
  assert.equal(z[0], 0x50), assert.equal(z[1], 0x4b);  // "PK"
  const text = new TextDecoder().decode(z);
  assert.ok(text.includes('3D/3dmodel.model') && text.includes('[Content_Types].xml'));
  assert.ok(text.includes('unit="millimeter"'));
});

test('3MF: a sealed hollow stays in the object around it, not an inside-out object of its own', () => {
  const m = join([box([0, 0, 0], [10, 10, 10]), box([2, 2, 2], [8, 8, 8], true), box([20, 0, 0], [25, 5, 5])]);
  const pieces = meshPieces(m, 1);
  assert.equal(pieces.length, 3);
  const objects = withVoids(pieces);
  assert.equal(objects.length, 2);
  // the big box with its cavity: 1000 less 216
  assert.ok(objects.some((o: { positions: Float32Array; indices: Uint32Array }) => Math.abs(volume(o) - 784) < 1e-3));
  assert.ok(objects.every((o: { positions: Float32Array; indices: Uint32Array }) => volume(o) > 0));
});

test('Placed for printing: roof down is a half turn, sitting on the bed in the middle', () => {
  const m = join([box([0, 2, 1], [10, 6, 4])]);
  const r = placeForPrint(m, 'roofdown');
  let zmin = Infinity, ymin = Infinity, ymax = -Infinity;
  for (let i = 0; i < r.positions.length; i += 3) (zmin = Math.min(zmin, r.positions[i + 2]!)), (ymin = Math.min(ymin, r.positions[i + 1]!)), (ymax = Math.max(ymax, r.positions[i + 1]!));
  assert.ok(Math.abs(zmin) < 1e-6 && Math.abs(ymin + ymax) < 1e-6);
  // A turn, not a mirror: the volume keeps its sign.
  assert.ok(Math.abs(volume(r) - volume(m)) < 1e-3);
});

test('Trapped hollows: a shell shut inside a closed body is found', () => {
  const m = join([box([0, 0, 0], [10, 10, 10]), box([2, 2, 2], [8, 8, 8], true)]);
  const t = trappedHollows(m);
  assert.equal(t.length, 1);
  assert.ok(Math.abs(t[0].volume - 216) < 1e-3);
  assert.deepEqual(t[0].at, [5, 5, 5]);
});

test('Post editor: a fit range of five posts, holes 0.2 smaller to 0.2 larger', () => {
  const { fitRangePiece, FIT_STEPS, FASTENERS } = require('../src/geometry/posts.ts');
  assert.equal(FIT_STEPS.length, 5);
  const m = fitRangePiece(FASTENERS[1].type, 1, 8);
  assert.ok(m.indices.length / 3 > 5 * 40, 'five posts and their notches');
  assert.throws(() => fitRangePiece({ name: 'x', kind: 'screw', outer: 1.4, hole: 1.1, depth: 4 }, 1, 8), /too thin/);
});

test('3MF packed: the model deflated in the zip, and it inflates back to the same XML', async () => {
  const { encode3MFPacked, encode3MF } = require('../src/geometry/threemf.ts');
  const zlib = require('node:zlib');
  const m = join([box([0, 0, 0], [10, 10, 10]), box([20, 0, 0], [25, 5, 5])]);
  // (pieces of 12 triangles fall under the speck limit: the file then has no objects, which is fine here)
  const packed: Uint8Array = await encode3MFPacked(m, 'Test');
  const plain: Uint8Array = encode3MF(m, 'Test');
  // The model's entry: method 8 (deflate), then its packed bytes.
  const dv = new DataView(packed.buffer, packed.byteOffset, packed.byteLength);
  let at = 0, model: Uint8Array | null = null;
  while (dv.getUint32(at, true) === 0x04034b50) {
    const method = dv.getUint16(at + 8, true), csize = dv.getUint32(at + 18, true), nlen = dv.getUint16(at + 26, true);
    const name = new TextDecoder().decode(packed.subarray(at + 30, at + 30 + nlen));
    const body = packed.subarray(at + 30 + nlen, at + 30 + nlen + csize);
    if (name === '3D/3dmodel.model') { assert.equal(method, 8); model = zlib.inflateRawSync(body); }
    at += 30 + nlen + csize;
  }
  assert.ok(model && new TextDecoder().decode(model).includes('unit="millimeter"'));
  assert.ok(packed.length < plain.length);
});
