// Blueprint, Anvil 2.0: the car found in a picture, so the picture can be
// sized and lined up with the body by itself, and the two outlines compared.
//
// The background is the colour round the picture's edge (or see-through, in a
// PNG). Everything else is drawing: the car, and maybe dimension lines, a
// title or a second view. Thin lines are ignored (a column or row needs a
// little drawing in it to count), and the car is the widest run of such
// columns, so a title or a second view beside it is left out.

export interface CarInPicture {
  /** Its box in pixels: left and right columns, top and bottom rows. */
  left: number;
  right: number;
  top: number;
  bottom: number;
  /** For each column, the top row of the car in it (-1 where none). */
  topRow: Int32Array;
}

export function carInPicture(rgba: ArrayLike<number>, w: number, h: number): CarInPicture | null {
  if (w < 8 || h < 8) return null;
  // The background: the median colour round the edge.
  const edge: number[][] = [[], [], [], []];
  const take = (x: number, y: number) => {
    const i = 4 * (y * w + x);
    for (let k = 0; k < 4; k++) edge[k]!.push(rgba[i + k]!);
  };
  for (let x = 0; x < w; x++) take(x, 0), take(x, h - 1);
  for (let y = 0; y < h; y++) take(0, y), take(w - 1, y);
  const med = edge.map((v) => v.sort((a, b) => a - b)[v.length >> 1]!);
  const seeThrough = med[3]! < 128;
  const ink = new Uint8Array(w * h);
  for (let i = 0, p = 0; p < w * h; p++, i += 4) {
    if (seeThrough) ink[p] = rgba[i + 3]! > 64 ? 1 : 0;
    else ink[p] = rgba[i + 3]! > 64 && Math.abs(rgba[i]! - med[0]!) + Math.abs(rgba[i + 1]! - med[1]!) + Math.abs(rgba[i + 2]! - med[2]!) > 60 ? 1 : 0;
  }
  // Columns with drawing in at least 3% of the rows count; the widest run of
  // them (gaps of up to 2% of the width bridged) is the car.
  const colCount = new Int32Array(w);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) colCount[x]! += ink[y * w + x]!;
  const colOk = (x: number) => colCount[x]! >= Math.max(2, 0.03 * h);
  const gap = Math.max(1, Math.round(0.02 * w));
  let best: [number, number] | null = null;
  for (let x = 0; x < w; ) {
    if (!colOk(x)) {
      x++;
      continue;
    }
    let end = x,
      miss = 0;
    for (let k = x + 1; k < w && miss <= gap; k++) {
      if (colOk(k)) (end = k), (miss = 0);
      else miss++;
    }
    if (!best || end - x > best[1] - best[0]) best = [x, end];
    x = end + 1;
  }
  if (!best || best[1] - best[0] < 0.1 * w) return null;
  const [left, right] = best;
  // Rows: those with drawing in at least 3% of the car's columns.
  const rowCount = new Int32Array(h);
  for (let y = 0; y < h; y++) for (let x = left; x <= right; x++) rowCount[y]! += ink[y * w + x]!;
  const rowOk = (y: number) => rowCount[y]! >= Math.max(2, 0.03 * (right - left + 1));
  // The tallest run of such rows (gaps of up to 2% of the height bridged): a
  // dimension line or a ground line below the car is left out.
  const rowGap = Math.max(1, Math.round(0.02 * h));
  let rows: [number, number] | null = null;
  for (let y = 0; y < h; ) {
    if (!rowOk(y)) {
      y++;
      continue;
    }
    let end = y,
      miss = 0;
    for (let k = y + 1; k < h && miss <= rowGap; k++) {
      if (rowOk(k)) (end = k), (miss = 0);
      else miss++;
    }
    if (!rows || end - y > rows[1] - rows[0]) rows = [y, end];
    y = end + 1;
  }
  if (!rows || rows[1] - rows[0] < 0.05 * h) return null;
  const [top, bottom] = rows;
  const topRow = new Int32Array(w).fill(-1);
  for (let x = left; x <= right; x++)
    for (let y = top; y <= bottom; y++)
      if (ink[y * w + x]) {
        topRow[x] = y;
        break;
      }
  return { left, right, top, bottom, topRow };
}

/** The view's directions, as the viewport turns the camera: across the screen and up. */
export const BLUEPRINT_AXES: Record<string, { right: [number, number, number]; up: [number, number, number] }> = {
  side: { right: [1, 0, 0], up: [0, 0, 1] },
  top: { right: [1, 0, 0], up: [0, 1, 0] },
  front: { right: [0, -1, 0], up: [0, 0, 1] },
  rear: { right: [0, 1, 0], up: [0, 0, 1] },
};

/** The body's top edge as this view sees it: the highest point (up) in each of `bins` slices across, measured from the body's middle. */
export function bodyTopEdge(positions: ArrayLike<number>, view: string, bins: number) {
  const ax = BLUEPRINT_AXES[view]!;
  let lo = Infinity,
    hi = -Infinity,
    ulo = Infinity,
    uhi = -Infinity;
  const n = positions.length / 3;
  const a = new Float64Array(n),
    u = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const p = [positions[3 * i]!, positions[3 * i + 1]!, positions[3 * i + 2]!];
    a[i] = p[0]! * ax.right[0] + p[1]! * ax.right[1] + p[2]! * ax.right[2];
    u[i] = p[0]! * ax.up[0] + p[1]! * ax.up[1] + p[2]! * ax.up[2];
    lo = Math.min(lo, a[i]!);
    hi = Math.max(hi, a[i]!);
    ulo = Math.min(ulo, u[i]!);
    uhi = Math.max(uhi, u[i]!);
  }
  const top = new Float64Array(bins).fill(-Infinity);
  for (let i = 0; i < n; i++) {
    const b = Math.min(bins - 1, Math.floor(((a[i]! - lo) / (hi - lo)) * bins));
    if (u[i]! > top[b]!) top[b] = u[i]!;
  }
  return { lo, hi, ulo, uhi, top };
}
