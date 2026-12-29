'use strict';
// The build sheet's part about the windows, their glass, the lamps and the LEDs.
const { test }: typeof import('node:test') = require('node:test');
const assert: typeof import('node:assert/strict') = require('node:assert/strict');
const { buildSheet }: typeof import('../src/build-sheet.ts') = require('../src/build-sheet.ts');
const { newProject }: typeof import('../src/project.ts') = require('../src/project.ts');
type Project = import('../src/project.ts').Project;
type GlassOnSheet = import('../src/build-sheet.ts').GlassOnSheet;

const stats = { bounds: { size: [100, 40, 30] } as import('../src/geometry/bounds.ts').Bounds /* only the size is read */, triangles: 12, openEdges: 0, faultyEdges: 0, volume: 2000 };
const flat = (x: number) => [[x, -18, 20], [x + 12, -18, 20], [x + 12, -18, 30], [x, -18, 30]];
const win = (id: string, name: string, x: number, more: object = {}) => ({ id, name, points: flat(x), normal: [0, -1, 0], corners: [true, true, true, true], mirror: true, state: 'open', role: 'side', ...more });
const step = (type: string, params: object) => ({ id: type, type, enabled: true, params }) as unknown as Project['steps'][number];
const led = (d: number) => ({ d, length: 5.5, collar: 3.8, collarLong: 1 });
function car(glass: Project['glass'] = null) {
  const p = newProject('car.stl', new ArrayBuffer(0), { front: '-x', up: '+z' });
  p.glass = glass;
  p.steps.push(
    step('windows', { windows: [win('a', 'Front side window', 40), win('b', '<b>Rear</b> side window', 60), win('c', 'Third', 76, { state: 'recess', mirror: false })] }),
    step('lamps', { sizes: {}, lamps: [{ id: 'h:L', name: 'Headlight, left', make: 'glassled', normal: [-1, 0, 0], led: led(3) }, { id: 'h:R', name: 'Headlight, right', make: 'glassled', normal: [-1, 0, 0], led: led(3) }, { id: 't:L', name: 'Taillight, left', make: 'led', normal: [1, 0, 0], led: led(1.8) }, { id: 't:R', name: 'Taillight, right', make: 'lens', normal: [1, 0, 0], lens: 4 }] }),
  );
  return p;
}
const results = [{ id: 'lamps', state: 'ok', info: { made: 3, lamps: [{ id: 't:L', made: false }] } }];
/** The rows of the table under a heading, as plain text. */
const rows = (html: string, head: string) => {
  const part = html.slice(html.indexOf(`<h2>${head}`));
  return [...part.slice(0, part.indexOf('</table>')).matchAll(/<tr>(.*?)<\/tr>/g)].slice(1).map((r) => [...r[1]!.matchAll(/<td>(.*?)<\/td>/g)].map((c) => c[1]!));
};

const line = (key: string, way: GlassOnSheet['lines'][number]['way'], label: string, thick: number | null, made?: boolean) => ({ key, way, label, thick, ...(made === undefined ? {} : { made }) });
const sheetOf = (glass: GlassOnSheet) => buildSheet(car({ way: 'buck' }), { stats, results }, new Date(), glass);

test('windows and glass: left and right in one row unless they differ; what is not made yet says so', () => {
  const html = sheetOf({ lines: [line('a:L', 'cabin', 'L1', 0.5, true), line('a:R', 'cabin', 'R1', 0.5, true), line('b:L', 'cabin', 'L2', 0.5, true), line('b:R', 'print', 'R2', 0.8)], beds: [], notes: [] });
  assert.deepEqual(rows(html, 'Windows and glass'), [
    ['Front side window, left and right', 'Open', 'Clear sheet, one glass for the cabin', '0.50 mm', ''],
    ['&lt;b&gt;Rear&lt;/b&gt; side window, left', 'Open', 'Clear sheet, one glass for the cabin', '0.50 mm', ''],
    ['&lt;b&gt;Rear&lt;/b&gt; side window, right', 'Open', 'Printed clear. Not made yet: see Glass', '0.80 mm', 'R2'],
    ['Third, left', 'Painted, in a shallow dent', '', '', ''],
  ]);
  // (No picture on this sheet: none is spoken of.)
  assert.match(html, /The buck for the cabin has FRONT, L and R cut into it\. Printed clear glass has no name on it\. L1 is the first/);
  assert.doesNotMatch(html, /picture/);
  // One buck for the whole cabin: no window has a name, so there is no such column, and no L1 to explain.
  const one = sheetOf({ lines: ['a:L', 'a:R', 'b:L', 'b:R'].map((k) => line(k, 'cabin', 'L1', 0.5, true)), beds: [], notes: [] });
  assert.ok(rows(one, 'Windows and glass').every((r) => r.length === 4));
  assert.doesNotMatch(one, /<th>Name|L1 is/);
  // Nothing chosen: no way and no size is made up.
  assert.equal(rows(buildSheet(car(), { stats, results }), 'Windows and glass')[0]![2], 'Not chosen yet');
  const off = buildSheet(car({ off: true }), { stats, results });
  assert.match(off, /No glass on this car/);
  assert.equal(rows(off, 'Windows and glass')[0]![2], 'No glass');
});

test('what the Glass panel knows: sizes, what could not be made, the lie of printed pieces and the notes', () => {
  const glass: GlassOnSheet = {
    lines: ['a:L', 'a:R', 'b:L', 'b:R'].map((key, i) => ({ key, way: 'print', thick: 0.8, label: `L${i}`, made: key !== 'b:R' })),
    beds: [{ size: [60, 40], at: [{ label: 'L<0>', at: [10, 5], shape: [[0, 0], [20, 0], [20, 10]] }] }],
    notes: [{ way: 'print', title: 'The printed glass', steps: ['Print it solid.'], warn: 'Not proven yet' }],
  };
  const html = buildSheet(car({ way: 'buck' }), { stats, results }, new Date(), glass), r = rows(html, 'Windows and glass');
  assert.deepEqual(r[0], ['Front side window, left and right', 'Open', 'Printed clear', '0.80 mm', 'L0, L1']);
  assert.match(r[2]![2]!, /Not made: see Glass/);
  // (Seen from above: up on the sheet is the far side of the bed.)
  assert.match(html, /<text x="10\.00" y="-5\.00"[^>]*>L&lt;0&gt;<\/text>/);
  assert.match(html, /no name on it: the picture shows which is which/);
  assert.match(html, /<h3>The printed glass<\/h3><ul><li>Print it solid\.<\/li><\/ul><p class="warn">Not proven yet<\/p>/);
  assert.doesNotMatch(html, /NaN|undefined/);
});

test('lamps and the LEDs to buy; one that was not made needs none; no lamps and windows: no such part', () => {
  const html = buildSheet(car(), { stats, results });
  assert.deepEqual(rows(html, 'Lamps and LEDs'), [
    ['Headlight, left', 'Clear glass with an LED behind it', '3 mm, 5.5 mm long, collar 3.8 mm'],
    ['Headlight, right', 'Clear glass with an LED behind it', '3 mm, 5.5 mm long, collar 3.8 mm'],
    ['Taillight, left', 'LED, no glass. Not made: see Lamps', '1.8 mm, 5.5 mm long, collar 3.8 mm'],
    ['Taillight, right', 'Bought lens, 4 mm', ''],
  ]);
  assert.match(html, /LEDs you need: 2 × 3 mm, 5\.5 mm long, collar 3\.8 mm\. Measure/);
  const plain = buildSheet(newProject('car.stl', new ArrayBuffer(0), { front: '-x', up: '+z' }), { stats, results: [] });
  assert.doesNotMatch(plain, /Windows and glass|Lamps and LEDs/);
});
