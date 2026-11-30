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
  <li><b>Auto</b> squares the car up on all three at once.</li>
  <li><b>Reset to 0</b> sets turn, tilt and lean back to nothing.</li>
</ul>
<p class="help-tip"><b>Tip:</b> use <b>Mirror</b> only if the file itself came mirrored. A mirrored body is a mirror image of the file, so a left-hand drive car becomes right-hand drive.</p>
<details class="help-more"><summary>Why did my angles go back to 0?</summary><p>Choosing another axis for the front or the roof starts the turn, tilt and lean afresh, as they belonged to the old direction. <b>Turn around</b> and <b>Upside down</b> keep a square car square.</p></details>`,
  },
  {
    id: 'scale',
    tool: 'scale',
    title: 'Scale',
    note: 'Makes the body the right size for your scale: from the scale the file is at, from the real car, by a factor, or one size at a time.',
    words: 'size resize 1/32 1:32 1/24 1:24 1/43 1:43 1/64 1:64 ho wheelbase length width height factor real car spec sheet one way',
    related: ['orient', 'chassis', 'stretch', 'hollow'],
    body: `<p>Scale the car after <b>Orient</b> and before <b>Hollow</b>. The steps run in order, so a Scale step added after Hollow scales the wall along with the body.</p>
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
] satisfies HelpArticle[];
