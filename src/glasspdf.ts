// The paper templates for glass from flat sheet, as a PDF at true size: the engine's outlines
// (glasslayout) as lines, with Helvetica for the words. Nothing is worked out here.
import type { GlassSheet } from './geometry/glass.ts';
import type { Vec2 } from './geometry/types.ts';

const PT = 72 / 25.4;
const n = (v: number) => String(Math.round(v * 1000) / 1000);
// (Only what Helvetica's own letters hold; brackets end a text in a PDF.)
const words = (s: string) => `(${s.replace(/[^\x20-\x7e]/g, '?').replace(/[\\()]/g, '\\$&')})`;

/** One PDF, a page for each sheet. */
export function glassPDF(sheets: readonly GlassSheet[], title: string): Uint8Array {
  // (a page is as large as its sheet: a template too large for the paper gets a larger one)
  let H = 0;
  const at = ([x, y]: Vec2) => `${n(x * PT)} ${n((H - y) * PT)}`;
  const line = (p: readonly Vec2[], closed: boolean) => (p.length < 2 ? '' : `${at(p[0]!)} m ${p.slice(1).map((q) => `${at(q)} l`).join(' ')} ${closed ? 's' : 'S'}`);
  // (Helvetica is about half as wide as it is high.)
  const text = (s: string, p: Vec2, high: number, middle = false) => `BT /F1 ${n(high * PT)} Tf ${at([p[0] - (middle ? s.length * high * 0.31 : 0), p[1]])} Td ${words(s)} Tj ET`;
  const drawn = sheets.map((s, i) => {
    H = s.size[1];
    const out = [`0 0 0 RG 0 0 0 rg ${text(`${title}${sheets.length > 1 ? `, page ${i + 1} of ${sheets.length}` : ''}`, [10, 9], 3.2)}`];
    if (s.check) {
      const [a, b] = s.check, long = Math.hypot(a[0] - b[0], a[1] - b[1]), tick = (p: Vec2) => line([[p[0], p[1] - 1.5], [p[0], p[1] + 1.5]], false);
      out.push(`0.6 w [] 0 d ${line([a, b], false)} ${tick(a)} ${tick(b)}`, text(`Print at 100 %. This line is ${Math.abs(long - 50.8) < 0.01 ? '2 in' : `${n(long)} mm`}.`, [b[0] + 4, b[1] + 1], 3));
    }
    // What the lines and letters mean.
    if (s.items.length) out.push(text('Cut on the full line. Dashed: the window. The arrow points to the roof. L and R: left and right, counted from the front.', [10, 13], 2.6));
    for (const it of s.items) {
      if (it.cut) out.push(`0.7 w [] 0 d ${line(it.cut, true)}`);
      if (it.window) out.push(`0.4 w [3 2] 0 d ${line(it.window, true)} [] 0 d`);
      const p = it.window ?? it.cut;
      if (!p?.length) continue;
      const mid = [0, 1].map((k) => (Math.min(...p.map((q) => q[k]!)) + Math.max(...p.map((q) => q[k]!))) / 2) as Vec2;
      if (it.label) out.push(text(it.label, [mid[0], mid[1] + 1.2], 3.2, true));
      if (it.up) {
        // An arrow to the roof, above the name.
        const [ux, uy] = it.up, far = (a: number, b: number): Vec2 => [mid[0] + ux * a - uy * b, mid[1] + uy * a + ux * b];
        out.push(`0.4 w ${line([far(2.4, 0), far(6, 0)], false)} ${line([far(4.8, -0.9), far(6, 0), far(4.8, 0.9)], false)}`);
      }
    }
    return out.join('\n');
  });
  const first = 4, objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    `<< /Type /Pages /Count ${drawn.length} /Kids [${drawn.map((_, i) => `${first + i * 2} 0 R`).join(' ')}] >>`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    ...drawn.flatMap((d, i) => [
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${sheets[i]!.size.map((v) => n(v * PT)).join(' ')}] /Resources << /Font << /F1 3 0 R >> >> /Contents ${first + i * 2 + 1} 0 R >>`,
      `<< /Length ${d.length} >>\nstream\n${d}\nendstream`,
    ]),
  ];
  let pdf = '%PDF-1.4\n';
  const starts = objects.map((o, i) => {
    const from = pdf.length;
    pdf += `${i + 1} 0 obj\n${o}\nendobj\n`;
    return from;
  });
  const table = pdf.length;
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${starts.map((s) => `${String(s).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${table}\n%%EOF\n`;
  return Uint8Array.from(pdf, (c) => c.charCodeAt(0));
}
