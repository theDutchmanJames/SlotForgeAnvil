'use strict';
// Blueprint › Line it up by itself: the car found in a picture.
const { test }: typeof import('node:test') = require('node:test');
const assert: typeof import('node:assert/strict') = require('node:assert/strict');
const { carInPicture, bodyTopEdge }: typeof import('../src/geometry/blueprintfit.ts') = require('../src/geometry/blueprintfit.ts');

function picture(w: number, h: number, paint: (x: number, y: number) => boolean, bg = [250, 250, 245, 255]) {
  const px = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = 4 * (y * w + x);
      const c = paint(x, y) ? [30, 30, 40, 255] : bg;
      px.set(c, i);
    }
  return px;
}

test('the car is found; a title and a thin dimension line beside it are left out', () => {
  const w = 400,
    h = 200;
  const px = picture(w, h, (x, y) => {
    if (x >= 60 && x <= 300 && y >= 80 && y <= 150) return true; // the body
    if (x >= 130 && x <= 230 && y >= 50 && y < 80 && y >= 50 + Math.abs(x - 180) * 0.3) return true; // a cabin on top
    if (x >= 330 && x <= 380 && y >= 20 && y <= 26) return true; // a title, off to the side
    if (y === 170 && x >= 20 && x <= 390) return true; // a thin dimension line
    return false;
  });
  const car = carInPicture(px, w, h)!;
  assert.ok(car, 'found');
  assert.deepStrictEqual([car.left, car.right, car.bottom], [60, 300, 150]);
  assert.ok(car.top >= 50 && car.top <= 52, 'top ' + car.top);
  assert.ok(car.topRow[180]! >= 50 && car.topRow[180]! <= 52, 'roof ' + car.topRow[180]);
  assert.equal(car.topRow[70], 80);
});

test('a see-through PNG: the drawing is what is not see-through', () => {
  const w = 120,
    h = 60;
  const px = picture(w, h, (x, y) => x >= 10 && x <= 100 && y >= 20 && y <= 50, [0, 0, 0, 0]);
  const car = carInPicture(px, w, h)!;
  assert.deepStrictEqual([car.left, car.right, car.top, car.bottom], [10, 100, 20, 50]);
});

test("the body's top edge from the side", () => {
  const positions = [0, 0, 0, 10, 0, 0, 5, 0, 4, 10, 0, 2];
  const e = bodyTopEdge(positions, 'side', 2);
  assert.deepStrictEqual([e.lo, e.hi, e.ulo, e.uhi], [0, 10, 0, 4]);
  assert.deepStrictEqual([...e.top], [0, 4]);
});
