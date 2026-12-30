// Help: the Scale menu.
import type { HelpArticle } from './start.ts';
export default [
  {
    id: 'orient',
    tool: 'orient',
    title: 'Orient',
    note: 'Stands the car on its wheels with the front the right way round, and squares it up if it sits at an angle in the file.',
    words: 'rotate turn around upside down flip mirror straighten level tilt lean direction front roof axis',
    related: ['scale', 'opening', 'view', 'steps'],
    body: `<p>When you open a model, Anvil works out which way is front and up and squares the car up for you. That makes the first step in the Steps list, <b>Orient</b>. Come here only if it guessed wrong, or the car still sits a little crooked. Do it first, before you scale or cut anything.</p>
<p>Anvil wants the car on its wheels with the front to the left in the side view.</p>
<h4>Direction</h4>
<ul class="help-list">
  <li><b>Front of the car points to</b> the axis the nose points along in the file, such as <b>+X</b> or <b>-Y</b>.</li>
  <li><b>Roof points to</b> the axis the roof points along. Front and roof can't share an axis.</li>
  <li><b>Turn around</b> swaps the front and the back.</li>
  <li><b>Upside down</b> rolls the car over onto its wheels.</li>
  <li><b>Mirror</b> swaps left and right.</li>
</ul>
<h4>Straighten</h4>
<p>For a car that sits at an angle in the file.</p>
<ul class="help-list">
  <li><b>Turn</b> as seen from above. Check it in the Top view.</li>
  <li><b>Tilt</b> plus lifts the nose. Check it in the Side view.</li>
  <li><b>Lean</b> plus lifts the right side. Check it in the Front view.</li>
  <li><b>−</b> and <b>+</b> nudge the angle by half a degree, or type it in the box.</li>
  <li><b>Auto</b> squares the car up on all three at once, to a hundredth of a degree: upright on the car's own mirror plane, and level on the line its front and rear rest on. Choose <b>Keep the file's tilt</b> under <b>Auto levels</b> for a body drawn with a rake. Opening a file squares it up this way too.</li>
  <li><b>Reset to 0</b> sets turn, tilt and lean back to nothing.</li>
</ul>
<p class="help-tip"><b>Tip:</b> use <b>Mirror</b> only if the file itself came mirrored. A mirrored body is a mirror image of the file, so a left-hand drive car becomes right-hand drive.</p>
<details class="help-more"><summary>What if I turn the car later?</summary><p>What you put on the body goes along: windows, lamps, masking tape, painted wall, cuts, text, stamps, shapes and parts. Posts and tabs go along too, but with a chassis set up they stay with the chassis. Some things cannot go along, such as posts when the car goes on its roof. Anvil names what you should check. A window that Anvil sees only on the turned car is not cut until you say it is one.</p></details>
<details class="help-more"><summary>Why did my angles go back to 0?</summary><p>Choosing another axis for the front or the roof starts the turn, tilt and lean afresh, as they belonged to the old direction. <b>Turn around</b> and <b>Upside down</b> keep a square car square.</p></details>`,
  },
  {
    id: 'scale',
    tool: 'scale',
    title: 'Scale',
    note: 'Makes the body the right size for your scale: from the scale the file is at, from the real car, by a factor, or one size at a time.',
    words: 'size resize 1/32 1:32 1/24 1:24 1/43 1:43 1/64 1:64 ho wheelbase length width height factor real car spec sheet one way',
    related: ['orient', 'chassis', 'stretch', 'hollow'],
    body: `<p>Scale the car after <b>Orient</b> and before <b>Hollow</b>. With a Hollow step already there, a new Scale step goes before it, so the wall is built at the new size and keeps its thickness. Tick <b>Scale the wall too</b> to put it after Hollow instead, so the wall is scaled with the body; a Scale step after Hollow says how thick the wall becomes.</p>
<p>Pick how you want to set the size at the top of the panel. Each way shows the new length, width and height before you press <b>Scale</b>.</p>
<h4>From a scale</h4>
<ul class="help-list">
  <li><b>The file is at</b> the scale the model is at now. Anvil guesses it from the car's length; type over it if you know better. 1 means real car size.</li>
  <li><b>Make it</b> the scale you want, such as <b>1:24</b>, <b>1:32</b>, <b>1:43</b> or <b>1:64</b>, or type any other.</li>
</ul>
<h4>To a size</h4>
<ul class="help-list">
  <li><b>Measure the</b> choose <b>Length</b>, <b>Width</b>, <b>Height</b> or <b>Wheelbase</b>. The panel shows its size now.</li>
  <li><b>Set it from</b> <b>The model size</b> to type the size you want, such as the width your chassis or class rules ask for.</li>
  <li><b>The real car</b> to type the real car's size from its spec sheet and pick the scale with <b>At</b>. Anvil shows what it makes the model.</li>
  <li><b>The real car's</b> other sizes, if you have them, to compare. Anvil shows how far each comes out from the real car. Only the size you chose sets the scale, so the body keeps its shape and is never stretched to fit.</li>
</ul>
<p>The wheelbase is measured between the middles of the two wheel arches. If Anvil can't find them, measure it with <b>Measure › distance</b> and type it in <b>Wheelbase now</b>.</p>
<h4>By a factor</h4>
<ul class="help-list">
  <li><b>Multiply every size by</b> a number, such as 0.5 for half the size.</li>
</ul>
<h4>One way only</h4>
<p>The final say after scaling: change one size and leave the others as they are, such as a wheelbase that must match your chassis.</p>
<ul class="help-list">
  <li><b>Length</b> everything gets longer or shorter, the wheel arches too.</li>
  <li><b>Width</b> the body gets wider or narrower; length and height stay.</li>
  <li><b>Height</b> the body gets higher or lower from the ground up; length and width stay.</li>
  <li><b>Wheelbase</b> the body is stretched or shortened between the wheel arches, so the arches keep their shape and the length changes by the same amount. Anvil needs to find both arches.</li>
  <li><b>Make it</b> the size you want. With a chassis set up, <b>Match the chassis</b> fills in its wheelbase.</li>
  <li><b>Set the length</b> (or width, height, wheelbase) makes the change.</li>
</ul>
<p>Length, width and height make a Scale step one way. The wheelbase makes a <b>Stretch</b> step, placed before Hollow.</p>
<h4>Good to know</h4>
<ul class="help-list">
  <li><b>Scale</b> adds a step to the Steps list. Click it there to change its factor, or switch it off.</li>
  <li><b>Measure › distance</b> can also set the scale: click two points you know the real length of and type it.</li>
</ul>
<p class="help-tip"><b>Tip:</b> to change only the distance between the wheels, use <b>One way only › Wheelbase</b>, not <b>Length</b>. Length makes the arches longer too.</p>`,
  },
  {
    id: 'blueprint',
    tool: 'blueprint',
    title: 'Blueprint',
    note: 'Shows a drawing or photo of the real car behind the body (or see-through over it), to check and fix its shape and proportions.',
    words: 'blueprint drawing photo picture reference image compare proportions side top front rear outline restore wheelbase wheel centres pull match fit',
    related: ['scale', 'orient', 'hammer', 'bodyshape'],
    body: `<p>Pick the view, <b>Side</b>, <b>Top</b>, <b>Front</b> or <b>Rear</b>, then <b>Load a picture</b>: a drawing or a straight-on photo of the real car from that side, as a PNG, JPG or WebP. Each view can have its own picture; a dot shows which have one.</p>
<ul class="help-list">
  <li><b>Size</b> the picture starts as wide as the body is long (side and top) or wide (front and rear). Set it until the car in the picture is the size of the body.</li>
  <li><b>Move across</b> and <b>Move up</b> line it up, for example wheel centre on wheel centre.</li>
  <li><b>See-through</b> how solid the picture shows.</li>
  <li><b>Turn it round</b> for a side view drawn with the nose the other way.</li>
  <li><b>Show it over the body, see-through</b> lays the picture over the body instead of behind it, so you see where they differ inside the outline too.</li>
  <li><b>Show the body as its outline only</b> draws the body's outline from this view in red over the picture, instead of the shaded body: where the two outlines differ is easy to see.</li>
  <li><b>Remove</b> takes the picture away.</li>
</ul>
<h4>Line it up</h4>
<p><b>Line it up by itself</b>: Anvil finds the car in the picture (everything that is not the background, leaving out thin lines, titles and other views beside it) and sizes the picture so the car is as long as the body (as wide, from the front or rear). It moves it so their middles meet and the roof sits on the roof. Then it compares the two top edges and says how far the body is off the picture on average, and where most. Fine-tune with the sliders, or size it by the wheels.</p>
<h4>Size it by the wheels</h4>
<p><b>Mark its wheel centres</b>, then click the two wheel centres on the picture: Anvil sizes the picture and moves it so they meet the body's wheel centres (its wheelbase, measured between the wheel arches). From the front or rear, mark the widest points of the car instead, to match the body's width. With a chassis set, the picture's wheel centres go to the chassis axles, so it is lined up in height too; without one, set the height with <b>Move up</b>.</p>
<h4>Pull the body to it</h4>
<p><b>Pull to the picture</b>: press on a spot of the body, such as the tip of the nose, the top of the roof or a fender edge, and drag it to where it is on the picture; you see it move as you drag. (Or click the spot, then click its place.) The area round it moves there and the rest follows smoothly, as with <b>Hammer › Move</b>. <b>Head size</b> sets how much comes along: small for a corner, large to lift a whole roof. Each pull is a Hammer step, so Undo takes it back; with <b>Mirror</b> on both sides move. Click <b>Done</b> when you have finished.</p>
<p>For a whole size, such as the car being 3% too short, use <b>Scale › One way only</b> instead: it changes the length, width, height or wheelbase exactly.</p>
<p>The picture shows only when you look from its side (the view buttons over the car), and never changes the body. It is kept with the body and goes into the project file.</p>
<p class="help-tip"><b>Tip:</b> set the scale of the body first under <b>Scale</b>. Then size the picture by the wheelbase: the distance between the wheel centres is the measure most drawings get right.</p>`,
  },
] satisfies HelpArticle[];
