// Help: the Shape menu, and Measure from the tools at the left of the view.
import type { HelpArticle } from './start.ts';
export default [
  {
    id: 'bodyshape',
    tool: 'bodyshape',
    title: 'Body shaping',
    note: 'Make a stretch of the body narrower or wider, and raise or lower it above a height you pick, with smooth blends at both ends.',
    words: 'taper widen narrow chop roof lower raise reshape width height blend',
    related: ['hollow', 'featurelayout', 'scale', 'steps'],
    body: `<p>Use it to taper a nose, widen the rear over the wheels or chop the roof a little. Do it early: a new shaping step goes before <b>Hollow</b> and the fitted details, so the walls are made on the shaped body.</p>
<h4>Region</h4>
<ul class="help-list">
<li><b>Starts behind the nose</b> and <b>Ends behind the nose</b> the stretch of the body that changes, measured from the front of the body back.</li>
<li><b>Blend at each end</b> how far the change fades out at each end, so there is no step in the surface. It can be no more than half the region.</li>
</ul>
<h4>Width and height</h4>
<ul class="help-list">
<li><b>Change at the front</b> and <b>Change at the rear</b> the width change, in %, at each end of the region. Plus makes it bigger, minus smaller. Both sides change the same.</li>
<li><b>Base height (Z)</b> nothing below this height moves, so the sills and the floor stay put.</li>
<li><b>Change above the base</b> raises (plus) or lowers (minus) everything above the base, in %.</li>
<li><b>Preview</b> shows the shaped body without keeping it. <b>Cancel preview</b> goes back, <b>Apply shaping</b> keeps it.</li>
</ul>
<p>Each change is between −75% and +100%. The shaping becomes a step in the Steps list, so you can change it later or switch it off.</p>
<h4>Shape by the outline</h4>
<p>Look from the side, the top or the front, click <b>Drag a point</b>, click a point of the body and then where it should go; add as many as you like. <b>Bend the body</b> bends it there with a smooth warp (in the engine): each point lands exactly where you put it, and the details ride along unchanged. <b>Reach</b> is how far round each point the body bends with it. <b>Keep the arches round</b> pins points round the wheel arches, so they move whole but never go oval.</p>
<p class="help-tip"><b>Tip:</b> windows, lights, posts and parts you placed already do not follow the new shape. Shape first, or check them afterwards.</p>
<details class="help-more"><summary>Why are the blends a bit rough on my model?</summary><p>A coarse mesh has fewer points to bend, so its blends are coarser too. A project with body shaping needs this version of Anvil or newer to open; to share it with an older Anvil, export the STL.</p></details>`,
  },
  {
    id: 'featurelayout',
    tool: 'featurelayout',
    title: 'Feature layout',
    note: 'Move posts, lights, windows, text or an added part by an exact amount, or repeat them in a neat row.',
    words: 'move offset nudge copy repeat array row spacing duplicate',
    related: ['posts', 'lights', 'text', 'addpart'],
    body: `<p>Place the features first with their own tools, then use this to shift them by a set distance or make copies, such as a row of louvres or a second pair of lights.</p>
<ul class="help-list">
<li><b>Placement step</b> the posts, lights, windows, text or added part to work on.</li>
<li><b>Feature</b> all of them in that step, or just one.</li>
<li><b>X (along)</b>, <b>Y (across)</b> and <b>Z (up)</b> the offset to move by, or the spacing between copies. Posts move in X and Y only: their height follows the body.</li>
<li><b>Copies</b> how many to make when you repeat, from 1 to 20. Each copy sits one spacing further on.</li>
<li><b>Move</b> moves what you picked by the offset.</li>
<li><b>Repeat</b> adds the copies. Copies are separate features, not linked to the first.</li>
<li><b>Onto the surface</b> (lights, text, windows) what is moved or copied is put back onto the body where it now is, facing it, so a row of louvres follows a curved bonnet.</li>
</ul>
<p>One click is one undo. With <b>Mirror</b> on, a light or text and its other side move together, mirrored across. An added part's copies each get a step of their own.</p>
<p class="help-tip"><b>Tip:</b> with Onto the surface off, lights, text and window outlines keep the direction they face and are not laid onto another panel.</p>`,
  },
  {
    id: 'slice',
    tool: 'slice',
    title: 'Slice',
    note: 'Cut the whole model with a flat plane and keep one side, or keep both to print the body in two.',
    words: 'cut plane trim split halves two pieces section chop',
    related: ['cutoff', 'floor', 'hollow', 'steps'],
    body: `<p>Use it to trim the body, take off the underside, or cut a big body in two so it fits your printer.</p>
<h4>Plane</h4>
<ul class="help-list">
<li><b>Direction</b> cut <b>Along</b>, <b>Across</b> or by <b>Height</b>.</li>
<li><b>Cut at</b> where the plane sits: drag the slider or type the place. The red plane shows it in the view.</li>
<li><b>Tilt</b> leans the plane by degrees; <b>Level</b> puts it straight again.</li>
<li><b>Slopes along</b> which way a tilted plane slopes. Check the red plane in the view.</li>
</ul>
<h4>Keep</h4>
<ul class="help-list">
<li><b>Keep</b> one side (such as <b>Front</b> or <b>Back</b>, <b>Below</b> or <b>Above</b>), or <b>Both</b>.</li>
<li><b>Move the two apart by</b> with Both, the gap left between the pieces.</li>
<li><b>Close the cut</b> closes the cut face, along the wall on a hollow shell, so the wall prints solid between its skins.</li>
<li><b>Joint</b> with Both: <b>Plain</b> (the faces meet, to glue flat), <b>Glue tabs</b> (strips inside the wall that stick out past the cut, so the other piece slides over them and lines up; they show in amber), <b>Lap</b> (a lip on one piece, the inner half of the wall, slides into a rebate in the other, with a <b>Fit clearance</b>) or <b>Pins</b> (pins on one piece into holes in the other, each with a small boss behind it inside the body, so they fit on a thin wall). Lap and Pins are made with the engine, on a closed body.</li>
<li><b>Cut</b> adds the slice as a step in the Steps list, which you can change or switch off.</li>
</ul>
<h4>Best place to slice</h4>
<p><b>Find the best places</b>: Anvil sweeps the plane through the body and lists up to three places where the section is smallest and simplest (one ring of wall, not windows and details): the easiest cut to glue, and the strongest joint. Each says how long the two pieces are, so you can see which fits your printer. <b>Use</b> moves the plane there.</p>
<p>With the engine, on a closed body (after Hollow), the cut is exact: every piece comes out closed, its wall and all.</p>
<p class="help-tip"><b>Tip:</b> Slice cuts right across the model. To take off just a mirror or a spoiler, use <b>Shape › Cut off</b>.</p>`,
  },
  {
    id: 'cutoff',
    tool: 'cutoff',
    title: 'Cut off',
    note: 'Take off a part such as a mirror or a spoiler with a small cutting plane, or split it off to print on its own and glue back on.',
    words: 'remove mirror spoiler wing add-on split off pins locating glue separate',
    related: ['slice', 'select', 'tape', 'hollow'],
    body: `<p>Only what the plane cuts free goes; the rest of the body stays. Choose <b>Cut off</b> to take the part away, or <b>Split off</b> to keep it as a piece of its own, such as a wing or mirrors to print separately.</p>
<ol class="help-howto">
<li>Click <b>Find the part</b>, then click on the part: Anvil follows its surface out to the crease where it joins the body (the creases a small ball cannot reach into, as Panel lines finds them), takes in the part's sides and underside, and puts the plane across that joint, just on the part's side so the body is never cut. If the surface runs on into the body with no crease round it, it says so and you place the plane by hand. Or click <b>Place a cutting plane</b>, then click on the model where the part joins the body.</li>
<li>Drag in the view to <b>Move</b>, <b>Turn</b> or <b>Size</b> the plane until it sits across the join.</li>
<li>Check the part shown in red: that is what goes. The panel says how much of the model it is.</li>
<li>Click <b>Cut off</b> (or <b>Split off</b>).</li>
</ol>
<h4>Planes</h4>
<ul class="help-list">
<li><b>Add one</b> another cutting plane in the same step; the numbers pick which one you are changing.</li>
<li><b>Cut the other side too (mirrors)</b> does the same on the other side, so both mirrors go in one step.</li>
<li><b>Leave the cut open</b> for Cut off: leaves a hole instead of closing the cut.</li>
<li><b>Size</b> the width and height of the plane.</li>
<li><b>Push along the arrow</b> nudges the plane 0.2 mm at a time. The arrow points to the part that goes; <b>Flip side</b> turns it round.</li>
</ul>
<h4>Split off</h4>
<ul class="help-list">
<li><b>Locating pins</b> <b>None</b>, <b>One</b> or <b>Two</b>, so the part glues back in the same place, with <b>Pin diameter</b>, <b>Pin length</b> and <b>Room round the pin</b>.</li>
<li><b>Pins on</b> <b>The body</b> or <b>The part</b>; the hole goes in the other side. <b>Auto</b> puts the hole where there is most room behind it.</li>
<li><b>Move the part away by</b> how far the part is moved clear of the body.</li>
<li><b>Glue tabs</b> strips inside the wall that stick out past the cut, to line the pieces up and give more to glue to.</li>
</ul>
<p>The cut becomes a step in the Steps list you can change or switch off.</p>
<p>With the engine, on a closed body (after Hollow), the cut is exact and the pins and their holes are solids with the room you set; each pin gets a small boss behind it inside the body, so it fits on a thin wall. <b>Auto</b> puts the pins on the larger piece.</p>`,
  },
  {
    id: 'select',
    tool: 'select',
    title: 'Delete selection',
    note: 'Select a lump, badge or loose bit with the brush or lasso and delete it, leaving the hole open or patching it over.',
    words: 'select brush lasso connected remove delete patch erase badge lump grow shrink expand panel sharp edge crease',
    related: ['smooth', 'tape', 'parts', 'cutoff'],
    body: `<p>Pick a selection tool, then work on the car with the left mouse button. The same tools are at the left of the view. Hold <b>Shift</b> to add to the selection and <b>Alt</b> to take away.</p>
<ul class="help-list">
<li><b>Brush</b> paint over what you want, with a <b>Brush size</b> to suit.</li>
<li><b>Lasso</b> draw round an area.</li>
<li><b>Connected</b> click once to take a whole connected part. With <b>Stop at sharp edges: one panel</b> it takes only the panel you click (a bonnet, a door, a roof) up to its shut lines and creases; <b>Sharper than</b> sets how sharp an edge it stops at. <b>Only surfaces facing me</b> (on to start) keeps it from going round the edge of a thin panel onto its underside. <b>Stop at shut lines too</b> also stops it at the panel lines the engine finds (a ball rolled over the outside, as Panel lines does), so a bonnet ends at its shut line even where the panels meet smoothly.</li>
<li><b>Only surfaces facing me</b> for the brush and lasso: leaves the side turned away from you alone.</li>
<li><b>Clear</b> and <b>Invert</b> empty the selection or swap it for everything else.</li>
<li><b>Grow</b> and <b>Shrink</b> (or the <b>+</b> and <b>−</b> keys) take in the triangles round the selection, or let go of its rim, one row at a time. Also on the bar over the view.</li>
<li><b>Delete, leave open</b> takes the selected triangles away and leaves the hole.</li>
<li><b>Delete and patch</b> closes the hole with a surface that bends with its edge, for a lump or badge you want gone.</li>
<li><b>Smooth the selection…</b> takes the selection over to <b>Smooth</b> instead.</li>
</ul>
<p>Each delete is a step in the Steps list: undo it or switch it off to bring the triangles back. With <b>Mirror</b> on, the selection works on both sides of the centre line.</p>
<p class="help-tip"><b>Tip:</b> with <b>Protect outside</b> on, once the body is hollowed only its inside can be selected. Switch it off to select the outside.</p>`,
  },
  {
    id: 'tape',
    tool: 'tape',
    title: 'Masking tape',
    note: 'Tape over parts the other tools must leave alone, such as a mirror by a window, a spoiler or a fin.',
    words: 'mask protect keep shield tape peel selection lasso area omit exclude',
    related: ['windows', 'arches', 'smooth', 'hammer'],
    body: `<p>Hollow, window cuts, wheel arches, guide room, LED bores, Clean out and Delete keep what is taped. Smooth, Smooth scan and Hammer leave it as it is.</p>
<ul class="help-list">
<li><b>Brush</b> paint the tape on with the left mouse button.</li>
<li><b>Lasso</b> draw round a part, such as a rear deck: what faces you inside the line is taped.</li>
<li><b>Part</b> click a part that is a piece of its own, such as a mirror or a wing, to tape all of it.</li>
<li><b>Peel off</b> takes tape away where you brush. Hold <b>Alt</b> with Brush, Lasso or Part to peel instead.</li>
<li><b>Tape width</b> how wide the tape brush is, and how far past the edge of a lassoed part the tape reaches.</li>
<li><b>Start taping</b> and <b>Done taping</b> pick the brush up and put it down.</li>
<li><b>Peel it all off</b> removes all the tape.</li>
</ul>
<p>The taped part shows in the colour of tape while this tool is open. Tape works on the outside too, even with <b>Protect outside</b> on.</p>
<p>The tape is one step in the Steps list, put just before the first step that cuts or smooths. With <b>Mirror</b> on, the other side gets taped too.</p>
<p class="help-tip"><b>Tip:</b> a step that comes before the tape does not keep it, and the panel warns you. Click <b>Put the tape first</b> to move it up.</p>
<details class="help-more"><summary>Can tape bring back something already cut away?</summary><p>Yes. Tape where it was and the steps are done again with the tape on, so the part comes back.</p></details>`,
  },
  {
    id: 'raise',
    tool: 'raise',
    title: 'Raise or sink',
    note: 'Pushes a selected area out or in, with a soft edge that blends it into the panel round it: a bonnet bulge, side skirts, a lip, or a recess for a number plate.',
    words: 'raise sink push pull extrude offset bulge bump skirt lip recess number plate emboss proud',
    related: ['select', 'smooth', 'hammer', 'tape'],
    body: `<p>Pick the area in the panel itself, with <b>Brush</b>, <b>Lasso</b> or <b>One panel</b> (a bonnet or door up to its shut lines); <b>Grow</b> and <b>Shrink</b> fine-tune it. Then:</p>
<ul class="help-list">
  <li><b>Out</b> or <b>In</b> which way the area goes, along the facing of the surface.</li>
  <li><b>Distance</b> how far the area moves.</li>
  <li><b>Soft edge</b> how wide the blend into the panel round it is. Long edges there are split first, so even a coarse model bends smoothly. At <b>0</b> it is a real step with straight sides: a panel set proud, or a recess for a number plate. With the engine, on a closed body, that step is exact: its sides square to the surface, its top an even distance from the panel.</li>
  <li><b>Raise the area</b> (or <b>Sink</b>) adds the step to the Steps list.</li>
</ul>
<p>The step goes before Hollow, so the wall is built evenly behind the new shape. On a body that is already hollowed, the body is shown without Hollow while this panel is open, so you pick and raise its outside; Hollow is built again when you leave. Round the edge of a thin panel its other face is left alone, and anything under <b>Masking tape</b> stays. Undo, or switch the step off, to take it back.</p>
<p class="help-tip"><b>Tip:</b> for a rounder bulge, use a wider soft edge, or smooth it after with <b>Smooth</b>.</p>`,
  },
  {
    id: 'chop',
    tool: 'chop',
    title: 'Chop top',
    note: 'Brings the roof down by making the pillars shorter, as when a real roof is chopped, and rakes the body nose down.',
    words: 'chop top roof lower low pillars windscreen hot rod custom rake stance nose down slant',
    related: ['bodyshape', 'hammer', 'clearance', 'blueprint'],
    body: `<p>A real chop cuts the pillars, takes a strip out and welds the roof back on lower. This does the same: the roof keeps its shape and only comes down; the windows and pillars get shorter.</p>
<h4>The windows</h4>
<ul class="help-list">
  <li><b>Window line (blue)</b> set it just under the side windows. Nothing below it moves.</li>
  <li><b>Roof edge (red)</b> set it just over the windows. Everything above it moves down whole.</li>
</ul>
<p>Look at the body from the side while you set them: the two levels show as lines across the car. <b>Find the lines</b> sets them just under and over the side windows (from the openings, or the windows found in Windows).</p>
<h4>Lower the roof</h4>
<ul class="help-list">
  <li><b>At the front</b> and <b>At the rear</b> how far the roof comes down at the nose and at the tail; in between it goes from one to the other. Lower the front more than the rear for a roof that slants down to the windscreen. <b>Rear the same as front</b> makes it even.</li>
  <li>The roof can come down by at most the height of the windows less 0.5 mm.</li>
  <li><b>Keep the windscreen's rake</b> as the roof comes down it also comes forward along the windscreen's slope, so the windscreen keeps its angle, as in a real chop (the rear window gets a little steeper). Off, the pillars only get shorter and the windscreen stands steeper.</li>
</ul>
<h4>Rake</h4>
<ul class="help-list">
  <li><b>Nose down</b> turns the whole body about the rear axle so the nose comes down by this much (minus brings it up). The axle comes from the wheel arches. The chassis stays where it is, so check the front wheels with <b>Clearance</b> afterwards.</li>
</ul>
<p>The body in the view moves exactly as the step will, while you slide. <b>Chop</b> adds the step before Hollow and the fitted details, so the wall is built on the chopped body; on a hollowed body the panel shows it without Hollow while it is open. Click the step in the Steps list to change it later, or switch it off.</p>
<p class="help-tip"><b>Tip:</b> windows go along with the roof. Lights and posts placed already do not: chop first, then fit them. A rear wing above the roof edge comes down with the roof; put <b>Masking tape</b> on it first and it stays where it is.</p>`,
  },
  {
    id: 'linecut',
    tool: 'linecut',
    title: 'Cut along a line',
    note: 'Draw a line on the body from the side, the top or the front, and cut straight through along it: a convertible, an open cockpit, a body trimmed to shape.',
    words: 'cut line draw convertible roadster cabrio open top cockpit trim roof off remove speedster barchetta outline',
    related: ['cutoff', 'eraser', 'windows', 'hollow'],
    body: `<p>Draw where the cut goes, as you would mark a real body with a pen, and the body is cut straight through along it.</p>
<h4>The line</h4>
<ul class="help-list">
  <li><b>Draw it from</b> Side, Top or Front: the view turns to it. The cut goes straight through the whole body along that view, so a line drawn from the side cuts both sides of the car at once.</li>
  <li><b>Draw the line</b> then click along it in the view. Start and end an open line outside the body, so it cuts right across. <b>Finish</b> (or Enter) when it is done; Backspace takes the last point back.</li>
  <li><b>A closed outline</b> cuts out what is inside it: an open cockpit, drawn from the top.</li>
  <li><b>A smooth curve through the points</b> rounds the line between its points, for a soft door line or a round cockpit.</li>
  <li>Once drawn, <b>drag a point</b> to move it; <b>Shift-click</b> on the line puts a point in, <b>Alt-click</b> a point takes it out. The red shows the change straight away.</li>
</ul>
<h4>What goes</h4>
<ul class="help-list">
  <li>The part that goes shows in red. An open line takes away the side up the screen to start with (the roof, from the side); <b>Swap the side that goes</b> takes the other. Swapped, a closed outline keeps only what is inside it.</li>
  <li><b>The same on the other side</b> (from the top or front) cuts the mirrored line too, so you draw one side only.</li>
  <li><b>Close the cut edge</b> joins the outer and inner skins of a hollow body along the cut, so the edge is a clean wall; a solid body is closed flat. Off, the cut is left open. With the engine, on a closed body, the cut is exact.</li>
  <li><b>Follow the body's lines</b> a point you click within 1 mm of a panel line or crease (as the view shows it) goes onto it, so the cut follows the body's own line, such as the top of the doors.</li>
</ul>
<p><b>Cut</b> adds the step after Hollow and before windows, posts and the details. Click the step in the Steps list to change the line later: the part that goes shows in red again.</p>
<p class="help-tip"><b>Tip:</b> for a convertible, look from the side and draw from in front of the windscreen, along the top of the doors, to behind the seats. Masking tape keeps an area from being cut.</p>`,
  },
  {
    id: 'addshape',
    tool: 'addshape',
    title: 'Add or cut a shape',
    note: 'Put a box, a round or a wedge on the body, and add it (an air dam, a splitter, a block to build on) or cut it away (a vent, a duct, a hole).',
    words: 'shape box cube round cylinder wedge ramp add cut vent duct naca scoop air dam splitter block hole intake boolean',
    related: ['addpart', 'linecut', 'hammer', 'raise'],
    body: `<p>Simple shapes to build on or cut into the body, the way a modeller adds a block of styrene or drills a vent.</p>
<h4>The shape</h4>
<ul class="help-list">
  <li><b>Box</b>, <b>Rounded box</b> (with a <b>Corner radius</b>), <b>Round</b> (a cylinder, or an oval one), <b>Wedge</b> (low and sharp at its front, full height at its rear: a ramp, the start of a duct) or <b>NACA duct</b> (narrow at its front, its walls opening out in the classic curve to its mouth, its floor a ramp down to it: cut it away for a sunken intake).</li>
  <li><b>Added</b> makes it part of the body; <b>Cut away</b> takes the body away where the shape reaches.</li>
  <li><b>Place it on the body</b> then click where it goes. It stands square to the surface there. Placed off the centre line it is put on both sides to start with.</li>
  <li><b>It sits</b> (added): <b>On the surface</b>, its base where you clicked and the gap under it on a curved panel filled down to the body, so it sits flush; or <b>Half in, half out</b>, as before. <b>Fillet</b> rounds where it meets the body (0 for none), like a moulded part.</li>
  <li><b>The cut</b> (cut away): <b>Right through</b>, or <b>A pocket</b> only so <b>Deep</b> under the surface, with a layer of wall kept behind it.</li>
</ul>
<h4>Size, where and turn</h4>
<ul class="help-list">
  <li><b>Length</b>, <b>Width</b> and <b>Height</b> (for a round: across both ways and how deep) before it is turned.</li>
  <li><b>Along</b>, <b>Across</b> and <b>Up</b> move it; <b>Both sides</b> mirrors it across the centre line.</li>
  <li><b>Turn</b>, <b>Tilt</b> and <b>Lean</b> point it; <b>Straight</b> squares it to the car again.</li>
</ul>
<p>The shape shows see-through while you set it: green added, red cut. Where the body is a closed solid, or a closed wall after Hollow, the shape is joined or cut cleanly, in the engine (sitting on the surface, the fillet and the pocket need it). On an open body an added shape is kept as its own piece overlapping the body (the slicer joins them), and a cut opens the wall where the shape meets it, with the edge closed as for <b>Cut along a line</b>.</p>
<p class="help-tip"><b>Tip:</b> for a vent through a hollow body, cut a box a little deeper than the wall. For a bonnet scoop, add a wedge pointing forwards and cut a smaller box into its mouth.</p>`,
  },
  {
    id: 'tube',
    tool: 'tube',
    title: 'Tube along a line',
    note: 'Draw a line and a round tube follows it: a roll bar or cage, an exhaust, an aerial. Or cut it away for a channel along the line.',
    words: 'tube pipe rod roll bar cage hoop exhaust tailpipe aerial antenna wire channel groove sweep line',
    related: ['addshape', 'linecut', 'addpart'],
    body: `<p>A round tube swept along a line you draw, like bending a length of rod or wire to shape.</p>
<h4>The line</h4>
<ul class="help-list">
  <li><b>Draw it from</b> Side, Top or Front: the view turns to it. <b>Draw the line</b> then click along it; <b>Finish</b> (or Enter) when it is done, Backspace takes the last point back.</li>
  <li><b>A smooth curve through the points</b> bends the tube round through them; off, it goes straight from point to point with sharp corners.</li>
  <li><b>Added</b> makes the tube part of the body; <b>Cut away</b> cuts a channel or a hole along it.</li>
</ul>
<h4>The tube</h4>
<ul class="help-list">
  <li><b>Diameter</b> how thick it is.</li>
  <li>Where it lies into the view: <b>Along</b> the car when drawn from the front (where a roll bar's hoop stands), <b>Across</b> from the side (out to the sill for an exhaust), <b>Up</b> from the top.</li>
  <li><b>Round ends</b> or flat ones; <b>Both sides</b> mirrors it across the centre line.</li>
  <li><b>Ends reach the body</b> each end goes on along the tube until it meets the body (up to 40 mm) and joins it, so a roll bar's feet need not be drawn inside it. <b>Fillet</b> rounds where an added tube meets the body.</li>
  <li>Once drawn, <b>drag a point</b> to move it; <b>Shift-click</b> on the line puts a point in, <b>Alt-click</b> a point takes it out.</li>
</ul>
<p>The tube shows see-through while you set it: green added, red cut. It is joined to or cut from the body as <b>Add or cut a shape</b> does: cleanly on a closed body, as its own piece (or a walled cut) on an open one.</p>
<p class="help-tip"><b>Tip:</b> for a roll bar, draw the hoop from the front, then set Along to just behind the seats: with Ends reach the body, its feet go down to the body by themselves.</p>
<p>Anvil warns when a tube is too thin to print: under two nozzle widths for FDM, or 0.6 mm in resin (a channel cut away only has to be wider than one line).</p>`,
  },
  {
    id: 'stamp',
    tool: 'stamp',
    title: 'Detail stamps',
    note: 'A ready-made detail pressed into the body or raised out of it: louvres, a line of rivets, a filler cap, a grille, a duct.',
    words: 'stamp louvre louver vent rivet rivets fuel filler cap grille mesh slots duct naca intake detail emboss press',
    related: ['text', 'panellines', 'addshape'],
    body: `<p>Small details that make a body look real, pressed in or raised out like the dies of a body shop.</p>
<h4>The stamp</h4>
<ul class="help-list">
  <li><b>Louvres</b> a stack of slots with round ends; <b>Rivets</b> a line of dots; <b>Filler cap</b> a round cap with a groove round it; <b>Grille</b> rows of slots; <b>Duct</b> narrow at its front and opening out to its mouth, as on a race car's bonnet.</li>
  <li><b>Raised</b> or <b>Pressed in</b>.</li>
  <li><b>Place it on the body</b> then click where it goes: it lies flat on the surface there. Off the centre line it goes on both sides to start with.</li>
</ul>
<h4>Size</h4>
<ul class="help-list">
  <li>The size of one (a louvre's length, a rivet's diameter, the cap, a slot, the duct's length), and its height where it has one.</li>
  <li><b>How many</b>, <b>Rows</b> (a grille) and the <b>Gap between them</b>.</li>
  <li><b>Edges</b> sharp, chamfered or rounded, as for Text.</li>
  <li>How far it <b>stands out</b> or <b>goes in</b>, and its <b>Turn on the surface</b>.</li>
</ul>
<p>The outline shows on the body while you set it: green raised, red pressed in. Only the outside under it moves, as with Text, and the body is made finer there so its edges come out crisp.</p>
<p class="help-tip"><b>Tip:</b> the stamp lies flat, so on a strongly curved panel keep it small or its far ends lift off the surface. A row of louvres on each side of a bonnet: place one off the centre line and it is mirrored.</p>
<p>Anvil warns when a stamp is smaller than your printer shows (set under <b>Shell › Hollow › Printing</b>): slots, rivets or gaps under the nozzle for FDM or about 0.3 mm in resin, or a stamp shallower than about a layer. Pressed in, it also warns when it would leave under 0.5 mm of wall or break through.</p>`,
  },
  {
    id: 'round',
    tool: 'round',
    title: 'Round an edge',
    note: 'Brush along a sharp edge (a cut, a window, an arch lip, a panel corner) to soften it to a round, so it prints cleanly.',
    words: 'round rounded edge fillet radius soften bevel chamfer sharp corner cut lip arch window sand',
    related: ['smooth', 'linecut', 'addshape', 'hammer'],
    body: `<p>A cut edge straight from the knife is sharp: it prints with a hard corner and looks cut rather than pressed. Rounding it softens it, as a little sanding does on a real body.</p>
<h4>Brush</h4>
<ul class="help-list">
  <li><b>Brush the edge</b> then drag along it. Each stroke is added to the step; Undo takes a stroke back. With Mirror on, the other side is rounded too.</li>
  <li><b>Brush size</b> how wide the brush is. Brush generously: only sharp edges under it are rounded. With the brush in hand, the edges under it that will be rounded show as orange lines.</li>
</ul>
<h4>The round</h4>
<ul class="help-list">
  <li><b>Size of the round</b> the radius: every edge comes out as a true round of this size, whatever its angle.</li>
  <li><b>Edges sharper than</b> only edges where the faces meet at more than this are rounded: lower it to round softer edges too.</li>
  <li><b>Shape</b> <b>Round</b> or <b>Chamfer</b>, a flat bevel across the same width.</li>
</ul>
<p>The body is made finer along the edge first, so a coarse model rounds smoothly. Open edges (the rim of an opening in a single skin) stay where they are. Click the step in the Steps list to change the size or the angle later.</p>
<p class="help-tip"><b>Tip:</b> on a hollow body, round the cut edge of a window or a convertible's doors with a round about half the wall's thickness: both corners of the wall come out soft.</p>`,
  },
  {
    id: 'smooth',
    tool: 'smooth',
    title: 'Smooth',
    note: 'Brush over the body to smooth out bumps and rough patches, or smooth what you selected.',
    words: 'brush soften even out bumps rough sand blend',
    related: ['scansmooth', 'select', 'tape', 'panellines'],
    body: `<ul class="help-list">
<li><b>Brush size</b> how big the brush is.</li>
<li><b>Strength</b> how much each stroke smooths, from 1 to 10.</li>
<li><b>Keep sharp edges (creases and panel lines)</b> leaves the edges crisp. It is on unless you untick it.</li>
<li><b>Pick up the brush</b> then brush over the body; <b>Put the brush down</b> when you are done.</li>
<li><b>Smooth the selection</b> smooths what you selected with the Select tools.</li>
</ul>
<p>With the engine running, the smoothing is Smooth scan's: each triangle's facing is evened out with its neighbours that face alike, so bumps go while creases and panel lines keep their two sides apart, and the body does not shrink. Each point moves at most a twentieth of a millimetre for each step of strength, softer towards the brush's edge.</p>
<p>Each stroke rebuilds the body. Smoothing is added as a step at the end of the list, so it works on the body as you see it. To smooth differently later, switch the step off or remove it and smooth again.</p>
<p class="help-tip"><b>Tip:</b> with <b>Protect outside</b> on, a hollowed body is smoothed only on the inside of its wall. Taped parts are left as they are.</p>`,
  },
  {
    id: 'panellines',
    tool: 'panellines',
    title: 'Panel lines',
    note: 'Shallow panel lines vanish when printed small, so Anvil finds the narrow grooves on the outside and makes them deeper.',
    words: 'grooves shut lines door lines deepen engrave scribe detail',
    related: ['hollow', 'select', 'smooth', 'text'],
    body: `<p>The grooves Anvil finds show in red before you deepen them.</p>
<ul class="help-list">
<li><b>The groove</b>: <b>V</b> or <b>U</b>, its <b>Width</b> and <b>Depth</b>. With the engine, on a closed body (after Hollow), each line is cut as a clean groove of this shape along the bottom of the groove the model has. Keep it no deeper than the wall less the thinnest your printer makes. V prints well on a filament printer; U shows best in resin.</li>
<li><b>Lines up to wide</b> with the engine, a ball this wide rolls over the outside: a slot it cannot roll into is a groove, and the surface it rolls on is the panel each groove is cut from. A wide dip, a curved panel or a crease it rolls through is not a groove.</li>
<li><b>Shortest line</b> only long, narrow grooves count as panel lines: one shorter than this, or not five times longer than it is wide (a rivet hole), is left alone. Only the outer skin is looked at. A groove is never cut deeper than the wall behind it allows.</li>
<li><b>Lines up to wide</b> only grooves up to this width are found.</li>
<li><b>Grooves from deep</b> only grooves at least this deep are found. Raise it if it finds too much, such as a crease or a seam.</li>
<li><b>Only in the selection</b> deepens just the lines you selected with the Select tools.</li>
<li><b>Deepen</b> adds the step.</li>
</ul>
<p>The step goes right after <b>Hollow</b> in the Steps list (before it when there is no Hollow yet), where you can change it or switch it off. A panel-lines step from Anvil 1 deepens as it always did.</p>
<p class="help-tip"><b>Tip:</b> on a body that is hollow already, deeper lines make the wall thinner there. Do this before Hollow to keep the wall even.</p>`,
  },
  {
    id: 'text',
    tool: 'text',
    title: 'Text',
    note: 'Put race numbers, names and letters on the body, raised out of it or cut into it, following its curve.',
    words: 'number race number letters name lettering font emboss engrave decal',
    related: ['featurelayout', 'panellines', 'hollow'],
    body: `<ol class="help-howto">
<li>Type the <b>Text</b> and pick a <b>Font</b>.</li>
<li>Choose <b>Raised</b> or <b>Cut in</b>, and set the size.</li>
<li>Click <b>Place on the body</b>, then click where the middle of the text goes.</li>
</ol>
<ul class="help-list">
<li><b>Height of the letters</b> how tall they are.</li>
<li><b>Stands out by</b> (or <b>Cut in by</b>) how far the letters stand out of the body or sink into it.</li>
<li><b>Turned</b> turns the text by degrees.</li>
<li><b>Edges</b> <b>Sharp</b> (square to the surface, the outline exactly as drawn), <b>Chamfered</b> or <b>Rounded</b>, with an <b>Edge size</b>: round the top of raised letters, round the rim of letters cut in. Small raised letters print cleaner with a chamfer.</li>
<li><b>On the body</b> lists the texts placed; the bin removes one.</li>
</ul>
<p>With the engine, on a closed body (after Hollow), each letter is made as a solid an even depth from the body's surface, its edges exactly your outline at any mesh density, and joined to the body or cut out of it. Letters cut in get an even layer behind them, so the wall stays at least the thinnest your printer makes. The Text step goes right after Hollow for this. On an open model it is done as before.</p>
<p>All the texts are one step in the Steps list, put before <b>Hollow</b>. With <b>Mirror</b> on, the other side gets the same text, reading the right way round. The letters are kept in the project, so it builds the same anywhere.</p>
<p class="help-tip"><b>Tip:</b> letter strokes thinner than your nozzle (or about 0.3 mm in resin) will not print. Use a bold font and letters at least 4 mm high.</p>`,
  },
  {
    id: 'addpart',
    tool: 'addpart',
    title: 'Add part',
    note: 'Load a wing, scoop, mirror or driver from an STL, put it in place, and join it to the body or print it on its own.',
    words: 'wing spoiler scoop mirror driver figure import stl attach library',
    related: ['featurelayout', 'cutoff', 'library', 'export'],
    body: `<p>Click <b>Load a part (STL)</b>. The part arrives on top of the body, in the middle, at its own size. Put it in place with the numbers.</p>
<ul class="help-list">
<li><b>Joined to the body</b> with the engine, on a closed body, the part is joined into one solid with the body (else it overlaps the body as its own piece, and the slicer joins them). <b>Fill the gap up to</b>: under the part, where it is no higher above the body than this, it is filled down to the body, so a foot or a base sits flush. <b>Fillet</b> rounds where it meets the body. <b>Seat it on the body</b> brings the part straight down until it touches.</li>
<li><b>Its own print</b> the part shows see-through and is exported on its own; <b>Export this part</b> saves it as an STL.</li>
<li><b>Along (from the nose)</b>, <b>Across</b> and <b>Height</b> where it sits.</li>
<li><b>Turn (top view)</b>, <b>Tilt (side view)</b> and <b>Roll (front view)</b> turn it, in degrees.</li>
<li><b>Size ×</b> scales the part.</li>
<li><b>A pair, mirrored on the other side (mirrors, scoops)</b> adds the matching part on the other side.</li>
<li><b>Keep in library</b> saves the part with its place, to use again from <b>Your parts</b> on another body.</li>
</ul>
<p>Each part is a step in the Steps list you can switch off; the bin removes it.</p>`,
  },
  {
    id: 'measure',
    tool: 'measure',
    title: 'Measure',
    note: 'Measure a straight distance or the wall thickness anywhere on the body, and scale the body from a length you know.',
    words: 'ruler distance length wall thickness gauge calliper size',
    related: ['scale', 'hollow', 'paint', 'view'],
    body: `<p>Open it from the ruler and wall buttons in the tools at the left of the view.</p>
<ul class="help-list">
<li><b>Distance</b> click two points on the car to see the straight line between them.</li>
<li><b>Along the surface</b> click two points: the length over the body between them, as a tape measure laid on the car reads it (and the straight line, to compare). With the engine.</li>
<li><b>Wall thickness</b> click anywhere on the body to see how thick its wall is there.</li>
<li><b>Thinnest wall round here</b> click anywhere: the thinnest wall within 3 mm of the click, from the wall map, marked in red.</li>
<li><b>Set the scale from this distance</b> type how long the distance should be in <b>It should be</b> and click <b>Scale</b>: Anvil scales the whole body to match, as a Scale step.</li>
</ul>
<p class="help-tip"><b>Tip:</b> if Wall thickness finds no inner surface, the model is solid or open at that point. Hollow it first.</p>`,
  },
] satisfies HelpArticle[];
