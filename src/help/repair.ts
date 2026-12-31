// Help: the Repair menu.
import type { HelpArticle } from './start.ts';
export default [
  {
    id: 'check',
    tool: 'check',
    title: 'Check',
    note: 'Tells you what kind of model you opened and what is wrong with it, so you know what to fix before you start.',
    words: 'faults errors broken mesh diagnose inspect import kind solid shell skin',
    related: ['fix', 'parts', 'openings', 'first-body'],
    body: `<p>The Check opens by itself when you open a model. It looks at the model as it is now, so after a fix or a step it looks again.</p>
<h4>Kind</h4>
<ul class="help-list">
  <li><b>Solid</b> filled all the way through. Most car models are like this; you hollow it later under <b>Shell › Hollow</b>.</li>
  <li><b>Hollow shell</b> already hollow. The Check says how thick the walls are.</li>
  <li><b>Single skin</b> a surface with no thickness. It cannot be printed as it is. <b>Shell › Hollow › Scan</b> gives it a wall, on the inside.</li>
  <li><b>Many parts</b> several pieces. Side by side they are fine as a set to print, such as glass pieces or bucks. If they overlap, keep the body under <b>Parts</b>, or merge everything into one clean piece with <b>Rebuild</b>.</li>
</ul>
<h4>Faults</h4>
<ul class="help-list">
  <li><b>Specks</b> tiny loose bits. <b>Light fix</b> removes them.</li>
  <li><b>Broken triangles</b> collapsed to a line, or there twice. <b>Light fix</b> removes them.</li>
  <li><b>Edge faults</b> places where surfaces touch along an edge. <b>Light fix</b> untangles them.</li>
  <li><b>Inside-out areas</b> triangles, or whole parts, that face the wrong way. <b>Light fix</b> turns them round.</li>
  <li><b>Small holes</b> <b>Light fix</b> closes them.</li>
  <li><b>Triangles cut through other surfaces</b> panels or parts passing through one another. A slicer may print them wrong. <b>Rebuild</b> merges them into one clean body.</li>
  <li><b>Separate parts</b> choose which to keep under <b>Parts</b>.</li>
  <li><b>Openings</b> such as the underside and the windows. These are not faults: a body needs them. <b>Show</b> lists them under <b>Close openings</b>.</li>
</ul>
<p>If anything can be fixed, <b>Light fix</b> fixes it all in one go, and <b>Choose what to fix</b> lets you pick.</p>
<p class="help-tip"><b>Tip:</b> over a million triangles, every step will be slow, and a printer cannot show that much detail at slot car size. The Check suggests <b>Reduce</b> first. With very few triangles it warns that curved panels may print with flat facets.</p>`,
  },
  {
    id: 'fix',
    tool: 'fix',
    title: 'Light fix',
    note: 'Cleans up the faults the Check found, without moving the surface you see.',
    words: 'repair heal clean faults specks holes flipped normals inside out',
    related: ['check', 'rebuild', 'openings', 'steps'],
    body: `<p>Use it straight after the Check, before you scale or hollow the car. It only removes, joins and untangles faults: the outer surface stays as it is. The Check shows how many of each it found.</p>
<ul class="help-list">
  <li><b>Remove broken and doubled triangles</b> triangles collapsed to a line, or there twice.</li>
  <li><b>Remove needle triangles</b> slivers with two corners a hair apart, where removing them changes nothing.</li>
  <li><b>Stitch hairline cracks</b> panels whose edges almost meet are joined, also where one panel's corner sits on the other's edge. <b>Cracks narrower than</b> sets how wide a crack may be.</li>
  <li><b>Untangle surfaces that touch</b> places where surfaces meet along an edge.</li>
  <li><b>Turn inside-out areas round</b> triangles and whole parts that face the wrong way.</li>
  <li><b>Remove specks</b> tiny loose bits floating near the car, smaller than <b>Specks smaller than</b>.</li>
  <li><b>Close small holes</b> holes shorter round than <b>Holes shorter round than</b>, with a patch that follows the curve. Larger openings, such as the windows and the underside, stay open.</li>
  <li><b>Fix</b> adds the light fix as a step in the Steps list. Open the step to change what it fixes, then <b>Update step</b>, or switch it off.</li>
</ul>
<p class="help-tip"><b>Tip:</b> the <b>Light fix</b> button on the Check fixes everything at once. Come here only when you want to leave something out.</p>
<details class="help-more"><summary>What if the model is badly broken?</summary><p>If faults are still there after a light fix, or parts overlap, use <b>Rebuild</b>: it makes the model again as one clean, closed piece.</p></details>`,
  },
  {
    id: 'parts',
    tool: 'parts',
    title: 'Parts',
    note: 'Lists the separate pieces of the model so you can keep the body and drop the rest.',
    words: 'pieces loose separate delete remove keep wheels specks bits',
    related: ['check', 'fix', 'rebuild'],
    body: `<p>Many car models come with wheels, glass or a chassis as separate pieces. Keep the body and remove what you will not print.</p>
<ul class="help-list">
  <li><b>Body</b> the part with the most triangles, first in the list. The others are numbered, and tiny bits are called <b>Speck</b>.</li>
  <li><b>Tick the parts to keep</b> each one shows its triangles and its size. Specks start unticked.</li>
  <li><b>Point at a part</b> in the list to see it on the car.</li>
  <li><b>Remove unticked parts</b> deletes them. It becomes a step in the Steps list.</li>
</ul>
<p>If the model is one piece, Parts says so and there is nothing to do.</p>
<p class="help-tip"><b>Tip:</b> to change what was removed, switch the step off or remove it, then tick again.</p>`,
  },
  {
    id: 'openings',
    tool: 'openings',
    title: 'Close openings',
    note: 'Patches chosen holes in the surface so they look as if they were never there, while the openings a body needs stay open.',
    words: 'holes fill patch close gaps cap',
    related: ['check', 'fix', 'windows'],
    body: `<p>Every opening in the surface is listed, largest first, with how far it is around. They show in amber on the car.</p>
<ul class="help-list">
  <li><b>Tick the openings to close</b> point at one in the list to find it on the car.</li>
  <li><b>Tick the small holes</b> ticks all the small holes in one go.</li>
  <li><b>Shape</b> <b>Follow the curve</b> carries the curve of the panel round the hole across it, with no crease at the edge. <b>Soft</b> is a soap film, flatter on a curved panel. <b>Flat</b> puts triangles straight across the outline.</li>
  <li><b>Triangles</b> <b>Like the surroundings</b> makes the patch as fine as the surface round it; <b>Coarser</b> or <b>Finer</b> if you prefer.</li>
  <li><b>Close openings</b> adds a step to the Steps list that closes the ticked ones.</li>
</ul>
<p class="help-tip"><b>Tip:</b> the underside and the windows of a body are openings too: leave those open. To close different openings later, remove the step and choose again.</p>`,
  },
  {
    id: 'rebuild',
    tool: 'rebuild',
    title: 'Rebuild',
    note: 'For a badly broken model: Anvil makes it again as one clean, closed piece.',
    words: 'remesh voxel merge overlapping broken watertight manifold',
    related: ['fix', 'check', 'parts', 'reduce'],
    body: `<p>Try <b>Light fix</b> first. When that is not enough, because of holes, cracks, overlapping parts, or doubled and tangled triangles, Rebuild makes the model again as one clean, closed piece. Overlapping parts merge into one; a hollow shell stays a shell. Inside and outside are told by how much the surface wraps round each point, so a hole does not fool it, and the new surface is put back on the original, so edges and panel lines stay.</p>
<ul class="help-list">
  <li><b>Detail</b> <b>Coarse</b>, <b>Normal</b> or <b>Fine</b>, or type your own <b>Grid</b> size. Detail finer than the grid softens. Finer takes longer: from a few seconds to a minute or two on a big model.</li>
  <li><b>Close gaps and cracks up to</b> seals slots between loose panels and cracks narrower than this. 0 leaves them.</li>
  <li><b>Keep thin parts at least</b> holds sheets thinner than the grid (a thin wing or a paper-thin panel), as thick as this at least. 0 lets them go.</li>
  <li><b>Keep the original surface</b> puts the new surface back on the original where it is close. Turn it off for a very noisy scan, and use <b>Smooth</b> for grain.</li>
  <li><b>Triangles</b> <b>Fewer</b> for a lighter file, <b>More</b> for every grid step kept.</li>
  <li><b>Drop loose bits smaller than</b> leaves out crumbs of that size.</li>
  <li><b>Rebuild</b> adds the step. After it runs, the panel says how many triangles it made, how many corners went back on the original, and how many loose bits it left out.</li>
</ul>
<p>The step goes in right after Orient, Scale and the repair steps, so everything after works on the rebuilt model. You can change its settings, or switch it off, in the Steps list.</p>
<p class="help-tip"><b>Tip:</b> the original stays under <b>Look › Original</b>, so you can compare the two.</p>`,
  },
  {
    id: 'symmetry',
    tool: 'symmetry',
    title: 'Symmetrize',
    note: 'Makes both sides of the car match exactly: one side mirrored over the other, or the average of both.',
    words: 'mirror symmetry symmetric lopsided even both sides damaged',
    related: ['orient', 'fix', 'rebuild'],
    body: `<p>Handy when one side is damaged or a little lopsided. Anvil compares the two sides, finds the model's own mirror plane (also when the model is turned or tilted a fraction of a degree, as scans often are) and says how much the sides differ.</p>
<ul class="help-list">
  <li><b>Keep</b> <b>Left side</b> or <b>Right side</b>, as seen from the driver's seat, or <b>Average of both</b>: each side meets the other halfway, so neither side's flaws win. The side that goes shows in red.</li>
  <li><b>Mirror plane</b> the <b>Centre line</b> across the car, and how far the plane is <b>Turned</b> and <b>Tilted</b>.</li>
  <li><b>Use the model's own mirror plane</b> shows when the model's middle is off the centre line, or turned or tilted. It sets the plane there.</li>
  <li><b>Symmetrize</b> adds the step to the Steps list. You can change the side or the line later, or switch it off.</li>
</ul>
<p class="help-tip"><b>Tip:</b> faults on the kept side are copied to the other side too, so run <b>Light fix</b> or <b>Rebuild</b> first. Stand the car straight under <b>Scale › Orient</b> before you mirror it.</p>`,
  },
  {
    id: 'eraser',
    tool: 'eraser',
    title: 'Eraser',
    note: 'Erases triangles you pick with a circle, square, box, freehand line, single faces or one panel: to open a light, cut out a badge or clear away a bit you do not want.',
    words: 'eraser erase delete remove rub out cut out hole open light headlight taillight badge faces triangles square circle box rectangle freehand',
    related: ['select', 'windows', 'lamps', 'openings', 'parts'],
    body: `<p>Pick a shape, pick the triangles to erase, then erase them.</p>
<ul class="help-list">
  <li><b>Circle</b> and <b>Square</b> drag over the body; <b>Size</b> sets how big.</li>
  <li><b>Box</b> drag a box on the screen: everything inside it.</li>
  <li><b>Freehand</b> draw round an area.</li>
  <li><b>Faces</b> click triangles one by one.</li>
  <li><b>One panel</b> click a panel: it stops at its sharp edges (<b>Sharper than</b>).</li>
  <li><b>Only surfaces facing me</b> takes only what you can see from where you look.</li>
  <li>Hold <b>Shift</b> to add and <b>Alt</b> to take away. <b>Grow</b> and <b>Shrink</b> fine-tune the edge.</li>
  <li>The red triangles show roughly where; the edge is cut along the line you drew.</li>
  <li><b>Through the whole wall</b> cuts an opening right through the wall, straight on, the way you look: look straight at it. A brush cuts square to the wall instead. The other side of the car stays whole. <b>Goes through a wall of up to</b> sets how thick that wall may be. Small bits that would hang loose, and edges too thin to print, go along.</li>
  <li><b>Erase, leave open</b> takes the triangles away and leaves the hole. <b>Erase and patch</b> closes it with a patch that carries the curve of the surface round it across.</li>
</ul>
<p>Each erase is a step in the Steps list: undo it or switch it off to bring the triangles back. With <b>Mirror</b> on, both sides are erased.</p>
<p class="help-tip"><b>Tip:</b> the eraser opens only the skin you pick, unless <b>Through the whole wall</b> is on. To open a window with a frame for its glass, use <b>Windows</b>. For a headlight, a taillight or an LED, use <b>Windows › Lamps</b>.</p>`,
  },
  {
    id: 'reduce',
    tool: 'reduce',
    title: 'Reduce',
    note: 'Takes out triangles where the surface is flat, so a heavy file stays quick to work on.',
    words: 'decimate simplify triangles polygons heavy slow file size lighter',
    related: ['check', 'rebuild', 'scansmooth'],
    body: `<p>Use it first on a heavy model. Over a million triangles every step is slow, and a printer cannot show that much detail at slot car size anyway. The Check tells you when it is worth it.</p>
<ul class="help-list">
  <li><b>Keep</b> the share of triangles to keep, from 5% to 95%, or <b>Or keep this many triangles</b> for an exact number.</li>
  <li><b>The shape may move at most</b> no point of the surface ends up further than this from where it was, either way. Anvil keeps more triangles rather than break it.</li>
  <li><b>Keep sharp edges crisp</b> panel edges and creases sharper than <b>Edges sharper than</b> stay where they are.</li>
  <li><b>Reduce</b> adds the step. The panel then shows the triangles before and after, and how far the surface really moved.</li>
</ul>
<p>It becomes a step in the Steps list, where you can change it or switch it off. Openings keep their outline, and anything under masking tape keeps every triangle.</p>`,
  },
  {
    id: 'scansmooth',
    tool: 'scansmooth',
    title: 'Smooth scan',
    note: 'For a scanned body: takes the grain out of the surface and straightens ragged rims, while the shape stays as it was.',
    words: 'scan scanned 3d scanner grain noise rough bumpy ragged edges denoise',
    related: ['smooth', 'reduce', 'hollow'],
    body: `<p>A laser-scanned body has grain on its panels and ragged rims round its openings and cut edges. Smooth scan cleans both. Creases and panel lines stay sharp, and the body does not shrink.</p>
<ul class="help-list">
  <li><b>Strength</b> from 1 to 10.</li>
  <li><b>The surface may move at most</b> no point moves further than this, so the shape stays as it was. Raise it for coarser grain.</li>
  <li><b>Straighten ragged rims and edges</b> straightens the rims round openings and cut edges as well.</li>
  <li><b>Rims and edges may move at most</b> a ragged rim waves further than the grain on a panel, so it gets its own limit. The surface beside it follows, fading out.</li>
  <li><b>Smooth scan</b> adds the step. The panel then says how many points moved, and how far.</li>
</ul>
<p>The step goes before Hollow and the fitted details, so walls and windows are made on the cleaned body. You can change it or switch it off in the Steps list.</p>
<p class="help-tip"><b>Tip:</b> compare with <b>Original</b> under <b>Look</b> to see what changed. To smooth just one spot by hand, use <b>Shape › Smooth</b> instead.</p>`,
  },
] satisfies HelpArticle[];
