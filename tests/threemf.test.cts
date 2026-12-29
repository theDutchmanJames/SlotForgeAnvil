// 3MF export, placement for printing and trapped hollows (Anvil 2.0).
const test = require('node:test');
const assert = require('node:assert/strict');
const { encode3MF, placeForPrint, trappedHollows, meshPieces, withVoids, isCrumb } = require('../src/geometry/threemf.ts');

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

// The objects on the bed, read back from the file: every corner and triangle.
type Read = { id: string; name: string; positions: number[]; indices: number[] };
function read3MF(z: Uint8Array): Read[] {
  const zlib = require('node:zlib');
  const dv = new DataView(z.buffer, z.byteOffset, z.byteLength);
  const end = z.length - 22;
  assert.equal(dv.getUint32(end, true), 0x06054b50);
  const files = new Map<string, string>();
  for (let k = 0, at = dv.getUint32(end + 16, true); k < dv.getUint16(end + 10, true); k++) {
    assert.equal(dv.getUint32(at, true), 0x02014b50);
    const method = dv.getUint16(at + 10, true), crc = dv.getUint32(at + 16, true), csize = dv.getUint32(at + 20, true), size = dv.getUint32(at + 24, true), nlen = dv.getUint16(at + 28, true), from = dv.getUint32(at + 42, true);
    const name = new TextDecoder().decode(z.subarray(at + 46, at + 46 + nlen));
    const start = from + 30 + dv.getUint16(from + 26, true) + dv.getUint16(from + 28, true);
    const body = z.subarray(start, start + csize), data: Uint8Array = method === 8 ? zlib.inflateRawSync(body) : body;
    assert.equal(data.length, size), assert.equal(zlib.crc32(data), crc);
    files.set(name, new TextDecoder().decode(data));
    at += 46 + nlen;
  }
  assert.deepEqual([...files.keys()], ['[Content_Types].xml', '_rels/.rels', '3D/3dmodel.model']);
  const xml = files.get('3D/3dmodel.model')!;
  const items = [...xml.matchAll(/<item objectid="(\d+)"\/>/g)].map((m) => m[1]!);
  const objects = [...xml.matchAll(/<object id="(\d+)" name="([^"]*)" type="model"><mesh><vertices>(.*?)<\/vertices><triangles>(.*?)<\/triangles><\/mesh><\/object>/g)].map((m) => ({
    id: m[1]!,
    name: m[2]!,
    positions: [...m[3]!.matchAll(/<vertex x="([^"]+)" y="([^"]+)" z="([^"]+)"\/>/g)].flatMap((v) => [Number(v[1]), Number(v[2]), Number(v[3])]),
    indices: [...m[4]!.matchAll(/<triangle v1="(\d+)" v2="(\d+)" v3="(\d+)"\/>/g)].flatMap((t) => [Number(t[1]), Number(t[2]), Number(t[3])]),
  }));
  assert.equal(objects.length, xml.split('<object ').length - 1);
  assert.deepEqual(items, objects.map((o) => o.id), 'every object is on the bed once');
  for (const o of objects) {
    assert.ok(o.positions.every(Number.isFinite) && o.indices.every((v) => v < o.positions.length / 3));
    for (let t = 0; t < o.indices.length; t += 3) assert.equal(new Set(o.indices.slice(t, t + 3)).size, 3);
  }
  return objects;
}
/** Edges not met once each way. */
function openEdges(o: Read) {
  const e = new Map<string, number>();
  for (let t = 0; t < o.indices.length; t += 3)
    for (let k = 0; k < 3; k++) {
      const key = `${o.indices[t + k]},${o.indices[t + ((k + 1) % 3)]}`;
      e.set(key, (e.get(key) ?? 0) + 1);
    }
  return [...e].filter(([k, n]) => n !== 1 || e.get(k.split(',').reverse().join(',')) !== 1).length;
}
const sizeOf = (o: Read) => [0, 1, 2].map((k) => { const v = o.positions.filter((_, i) => i % 3 === k); return +(Math.max(...v) - Math.min(...v)).toFixed(3); });

test('3MF: a plain box, a flat pad, a peg and a wedge beside the body all come out, whole', () => {
  // A wedge has 8 triangles, the others 12.
  const wedge = { p: [60, 0, 0, 64, 0, 0, 60, 0, 3, 60, 5, 0, 64, 5, 0, 60, 5, 3], t: [0, 1, 2, 3, 5, 4, 0, 3, 4, 0, 4, 1, 0, 2, 5, 0, 5, 3, 1, 4, 5, 1, 5, 2] };
  const parts = [box([-60, -20, 0], [0, 20, 20]), box([10, 0, 0], [16, 4, 4]), box([20, 0, 0], [40, 10, 0.25]), box([50, 0, 0], [51, 1, 5]), wedge];
  const back = read3MF(encode3MF(join(parts), 'Test'));
  assert.equal(back.length, 5);
  assert.deepEqual(back.map((o) => o.indices.length / 3).sort((a, b) => a - b), [8, 12, 12, 12, 12]);
  for (const o of back) assert.equal(openEdges(o), 0, `${o.name} is closed`);
  assert.deepEqual(back.map((o) => sizeOf(o).join(' x ')).sort(), ['1 x 1 x 5', '20 x 10 x 0.25', '4 x 5 x 3', '6 x 4 x 4', '60 x 40 x 20']);
});

test('3MF: crumbs stay out, by what is in them and not by their triangles', () => {
  // A finely made speck: a ball of 0.02 mm across with 80 or more triangles.
  const N = 12, ball = { p: [0, 0, 0.01], t: [] as number[] };
  for (let r = 1; r < 6; r++) for (let k = 0; k < N; k++) { const a = (Math.PI * r) / 6, b = (2 * Math.PI * k) / N; ball.p.push(0.01 * Math.sin(a) * Math.cos(b), 0.01 * Math.sin(a) * Math.sin(b), 0.01 * Math.cos(a)); }
  const last = ball.p.length / 3;
  ball.p.push(0, 0, -0.01);
  for (let k = 0; k < N; k++) {
    const q = (k + 1) % N;
    ball.t.push(0, 1 + k, 1 + q, last, last - N + q, last - N + k);
    for (let r = 0; r < 4; r++) { const a = 1 + r * N; ball.t.push(a + k, a + N + k, a + N + q, a + k, a + N + q, a + q); }
  }
  const far = { ...ball, p: ball.p.map((v, i) => v + [150, 40, 30][i % 3]!) };
  const speck = box([150, 0, 0], [150.05, 0.05, 0.05]);
  const sliver = box([150, 5, 0], [155, 5.01, 0.01]);
  const scrap = { p: [150, 10, 0, 151, 10, 0, 150, 11, 0], t: [0, 1, 2] };
  const doubled = { p: [150, 20, 0, 155, 20, 0, 150, 25, 0], t: [0, 1, 2, 0, 2, 1] };  // a sheet with no thickness
  for (const [name, c] of Object.entries({ far, speck, sliver, scrap, doubled })) assert.equal(isCrumb(join([c])), true, name);
  const back = read3MF(encode3MF(join([box([0, 0, 0], [60, 40, 20]), far, speck, sliver, scrap, doubled]), 'Test'));
  assert.deepEqual(back.map((o) => sizeOf(o)), [[60, 40, 20]]);
  // Small but there: a 0.2 mm cube. And an open piece of some size is not lost without a word.
  assert.equal(isCrumb(join([box([150, 0, 0], [150.2, 0.2, 0.2])])), false);
  const tray = box([0, 0, 0], [10, 10, 2]);
  assert.equal(isCrumb(join([{ p: tray.p, t: tray.t.slice(6) }])), false);
});

test('3MF: a loose open sheet inside the body does not open the body itself', () => {
  // Facing down, high over the origin: measured from there it would look like a hollow.
  const sheet = { p: [10, 10, 15, 14, 10, 15, 10, 14, 15, 14, 14, 15], t: [0, 2, 1, 1, 2, 3] };
  const back = read3MF(encode3MF(join([box([0, 0, 0], [60, 40, 20]), sheet]), 'Test'));
  assert.deepEqual(back.map((o) => o.indices.length / 3), [12, 2]);
  assert.equal(openEdges(back[0]!), 0);
});

test('3MF: a zip with the model, each piece its own object, in millimetres', () => {
  const m = join([box([0, 0, 0], [10, 10, 10]), box([20, 0, 0], [25, 5, 5])]);
  assert.equal(meshPieces(m).length, 2);
  const z = encode3MF(m, 'Test');
  assert.equal(z[0], 0x50), assert.equal(z[1], 0x4b);  // "PK"
  const text = new TextDecoder().decode(z);
  assert.ok(text.includes('3D/3dmodel.model') && text.includes('[Content_Types].xml'));
  assert.ok(text.includes('unit="millimeter"'));
});

test('3MF: a sealed hollow stays in the object around it, not an inside-out object of its own', () => {
  const m = join([box([0, 0, 0], [10, 10, 10]), box([2, 2, 2], [8, 8, 8], true), box([20, 0, 0], [25, 5, 5])]);
  const pieces = meshPieces(m);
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
  // The same objects as in the plain one.
  const back = read3MF(packed);
  assert.deepEqual(back.map((o) => o.indices.length / 3), [12, 12]);
  assert.deepEqual(back, read3MF(plain));
  assert.ok(packed.length < plain.length);
});
