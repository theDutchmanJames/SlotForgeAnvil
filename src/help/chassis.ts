// Help: the Chassis menu.
import type { HelpArticle } from './start.ts';
export default [
  {
    id: 'chassis',
    tool: 'chassis',
    title: 'Chassis',
    note: 'The chassis your body goes on, shown as a blue ghost inside it, so you can see the fit before you print. It is never exported with the body.',
    words: 'wheelbase axle ghost ride height deck guide library anvilchassis stl fit chassis parts motor bracket move nudge position frame mounts',
    related: ['tyres', 'clearance', 'arches', 'scale'],
    body: `<p>Set up the chassis once the body is the right size. Anvil finds the wheel arches and suggests a chassis that fits; then you type in your own chassis's numbers. The chassis isn't a step in the list: it stays with the project, and undo works on it as usual.</p>
<h4>Starting</h4>
<ul class="help-list">
  <li><b>New chassis that fits</b> a chassis and tyres that suit the arches Anvil found. It waits until Anvil has looked for them. The tyres are then made as large as the real arches and wheel wells allow, measured on the body with the gap set under <b>Clearance</b>, and the body is set as low above the track as they clear.</li>
  <li><b>Use</b> picks a chassis you saved before from <b>Your library</b>.</li>
  <li><b>Load chassis from Frame</b>, at the top of the panel, opens an .anvilchassis file: from SlotForge Frame (<b>Body › Body and Anvil › Export for Anvil</b>), or one someone shared from Anvil. It is also under <b>Library</b> as <b>Load chassis file</b>. A file made for this body, by SlotForge Frame or shared from a project, puts the chassis where it was made to sit; on a body of another length, its front axle goes to the front arch.</li>
</ul>
<h4>Chassis</h4>
<ul class="help-list">
  <li><b>Wheelbase</b> from the front axle to the rear axle.</li>
  <li><b>Adjustable from</b> and <b>to</b> the range, if your chassis can change its wheelbase.</li>
  <li><b>Deck height</b> how high the chassis deck sits.</li>
  <li><b>Guide ahead of front axle</b> where the guide sits, for the guide room under <b>Clearance</b>.</li>
  <li><b>Tyres</b> opens the tyre sizes. <b>Remove chassis</b> takes it out of the project.</li>
</ul>
<h4>Move the chassis</h4>
<p>Moves the whole chassis under the body: axles, tyres, its STL, its parts and its post spots together. Posts already on its spots move with it, so they stay over the mounts.</p>
<ul class="help-list">
  <li><b>Front axle behind the nose</b> moves it along the body. The <b>−</b> and <b>+</b> buttons move it 0.1 mm, <b>−−</b> and <b>++</b> 1 mm.</li>
  <li><b>Body above the track</b> the gap under the lowest point of the body: more lifts the body on the chassis. <b>Lowest that clears</b> sets it as low as it can go with all four tyres still keeping the gap from the body (never under 0.3 mm).</li>
  <li><b>Front axle to the front arch</b> puts the front axle under the middle of the front arch.</li>
</ul>
<h4>Chassis STL</h4>
<ul class="help-list">
  <li><b>Load chassis STL</b> shows your printed chassis's own model in the ghost. The tyre numbers stay in charge of the fit.</li>
  <li><b>Model along</b> and <b>Model up</b> only line the model up with the axles and tyres; they don't move the chassis. A chassis from Frame is lined up already. <b>Turn it around</b> if it faces the wrong way.</li>
  <li><b>Made in SlotForge Frame</b> a chassis file from Frame carries Frame's design. Move a post and Anvil builds the whole chassis again with Frame's own builder: the mount, its pad, the beams and the holes go to the new spot. Frame's own checks, such as a mount standing off the plate, show under the chassis.</li>
  <li><b>Guide holder</b> (a chassis from Frame) <b>Guide ahead of the front axle</b> moves the guide's boss, plate or tongue, and the chassis is built again round it. On a sprung guide tongue, Frame moves a post that would stand on the tongue to behind its root, with its mount.</li>
  <li><b>Parts on the chassis</b> with an STL loaded, <b>Add parts</b> such as body posts or a motor bracket from their own STL files. Anvil fits each by its screw holes; <b>Other fit</b> tries the next place that matches.</li>
  <li><b>Chassis part</b> or <b>Body mount</b> the body must clear a chassis part; a body mount is meant to touch the body, so the clearance check leaves it out.</li>
</ul>
<h4>Save, print or send</h4>
<p>One card for each place the chassis can go, each saying what happens there.</p>
<ul class="help-list">
  <li><b>Back to SlotForge Frame</b> (a chassis from Frame) <b>Save file for Frame</b> writes an .anvilchassis file with your posts, the guide and the wheelbase as they are now. In Frame, <b>Import › From SlotForge Anvil</b> brings them back onto the chassis.</li>
  <li><b>Keep it in your library</b> <b>Save to library</b> keeps this chassis for your next body. Once saved: <b>Update</b> it with the changes made here, or <b>Save as a new one</b> to keep both.</li>
  <li><b>Print it</b> <b>Export chassis STL</b> saves the chassis as shown, with the ticked parts beside it, ready to print.</li>
  <li><b>Give it to someone</b> (any other chassis) <b>Save as a file</b> writes an .anvilchassis file, parts and all, for another Anvil or for SlotForge Frame.</li>
</ul>
<h4>Your library</h4>
<ul class="help-list">
  <li><b>Use</b> puts a saved chassis on this body. <b>New folder</b> sorts your chassis into folders. Where the library lives is under <b>Settings › Library</b>.</li>
</ul>
<h4>The fit line</h4>
<p>On Chassis, Tyres, Wheel arches and Stretch a line on the car says what doesn't fit, with a button for each way out:</p>
<ul class="help-list">
  <li><b>Wheelbase</b> the arches are further apart, or closer, than the axles. <b>Set chassis to …</b> changes the chassis; <b>Lengthen the body</b> or <b>Shorten the body</b> adds a Stretch step instead. <b>Fit to my chassis…</b> opens <b>Stretch</b>, with every way to do it.</li>
  <li><b>Front axle</b> not under the middle of the front arch. <b>Line it up</b> moves it.</li>
  <li><b>Tyres stick out</b> <b>Move tyres in</b>, or <b>Widen the body</b>.</li>
  <li><b>A tyre comes too close to the body</b> <b>Largest front tyres that fit</b> (or rear), <b>Lowest ride that clears</b>, or <b>Cut the arch round the tyre</b>.</li>
</ul>
<p class="help-tip"><b>Tip:</b> the suggested chassis only fits the body. Type over every number with your real chassis's sizes, or the fit check is checking the wrong car.</p>`,
  },
  {
    id: 'tyres',
    tool: 'tyres',
    title: 'Tyres',
    note: 'The size and place of your front and rear tyres, so Anvil can check they fit in the arches and stay inside the body.',
    words: 'axle stub hub remove wheels tyre tire diameter width track in out stick out',
    related: ['chassis', 'arches', 'clearance', 'stretch'],
    body: `<p>Set up a chassis first under <b>Chassis › Chassis</b>. Each pair moves together and stays mirrored, left and right.</p>
<ul class="help-list">
  <li><b>Front pair</b> and <b>Rear pair</b> each has its own card.</li>
  <li><b>Along (X)</b> measured from the front axle, so the front is always 0 and the rear's value is the wheelbase. Changing it changes the wheelbase.</li>
  <li><b>In/out (Y)</b> how far the tyres sit from the middle of the car.</li>
  <li><b>Height (Z)</b> set for you.</li>
  <li><b>Diameter</b> and <b>Width</b> the size of the tyre.</li>
</ul>
<p>Some models have their own axle ends in the wheel wells, right where your axles go. Anvil says so, with a <b>Remove axle ends</b> button: it cuts them off level with the back of the wheel well and closes the wall there. It becomes a step you can switch off.</p>
<p>Under each pair Anvil shows the outer width across both tyres, and how far they are under the wing over them, or how far they stick out of it. It also measures each tyre against the real body: the gap, and where it is (above the tyre at the top of the arch, ahead of or behind it, or beside it at the liner). Parts of the model lying wholly inside a tyre's room, such as the model's own wheels, are left out. The line on the car and the status bar go by this measurement.</p>
<p><b>Largest that fits</b> makes the pair as large as it can be where it is, keeping the gap set under <b>Clearance</b>: the diameter grows (or shrinks) from the track up; the width stays as you set it. At most 1.6 times as big as now.</p>
<p class="help-tip"><b>Tip:</b> if the tyres stick out or come too close to the body, the line on the car offers a fix with one click: move them in, widen the body, make them the largest that fit or cut the arch.</p>`,
  },
  {
    id: 'clearance',
    tool: 'clearance',
    title: 'Clearance',
    note: 'Shows in red where the body comes too close to the tyres, the guide or the chassis, with a fix for each spot.',
    words: 'touch hit rub collide gap guide room swing motor gears magnet thin wall make room inside',
    related: ['chassis', 'arches', 'paint', 'final'],
    body: `<p>Set up a chassis first. Check clearance once the body is hollowed and the chassis numbers are your own; <b>Final check</b> lists anything that still touches.</p>
<h4>Room</h4>
<ul class="help-list">
  <li><b>Gap to keep</b> how close the body may come to anything. It starts at 0.5 mm.</li>
  <li><b>Guide room round</b> and <b>Guide room height</b> the room the guide swings in under the nose.</li>
</ul>
<p>Without a chassis STL, Anvil checks against the deck from your numbers. Load the STL under <b>Chassis</b> to check the motor, gears and magnet too.</p>
<h4>Each spot and its fix</h4>
<ul class="help-list">
  <li><b>In the way of the tyre</b> <b>Cut the front arches round the tyres</b> (or rear) adds a Wheel arches step.</li>
  <li><b>In the room the guide swings in</b> <b>Cut room for the guide</b> adds a Guide room step. There is only ever one: cutting again updates it.</li>
</ul>
<h4>Make room</h4>
<p><b>Make room</b> takes the inside of the body away where the tyres, the guide or the chassis need it. The outside stays exactly as it is, and at least the thinnest wall your printer makes is left. The body has to be hollow first. It becomes a <b>Make room</b> step, always the last one. When the chassis has moved, press it again: the step is updated.</p>
<p>If something still touches after that, Anvil says how far the body must go up. Raise it under <b>Chassis › Move the chassis</b>.</p>
<p>Where the posts and tabs meet the chassis is left out: they are meant to touch.</p>`,
  },
  {
    id: 'arches',
    tool: 'arches',
    title: 'Wheel arches',
    note: 'Cuts the arches round your tyres, or flares them out with the hammer, so the wheels have room.',
    words: 'wheel arch cut flare open tyre room fender wheelwell',
    related: ['tyres', 'clearance', 'hammer', 'stretch'],
    body: `<p>Set up a chassis first: the arches are cut round its tyres. Get the tyres right under <b>Tyres</b> before you cut.</p>
<ul class="help-list">
  <li><b>Front</b> and <b>Rear</b> tick which arches to work on.</li>
  <li><b>Gap round the tyre</b> how much room to leave round each tyre.</li>
  <li><b>Cut arches</b> removes the body inside a circle round each tyre, on both sides. It only makes the arches bigger, never smaller.</li>
  <li><b>How far out</b> and <b>Hammer head</b> the size of the flare.</li>
  <li><b>Flare arches</b> hammers evenly along the arch edge from behind, on both sides.</li>
</ul>
<p>A cut becomes a <b>Wheel arches</b> step, placed before Hollow. To cut differently, remove that step and cut again. Flaring adds blows to the <b>Hammer</b> step, so you can take them back there.</p>
<p class="help-tip"><b>Tip:</b> on a body that is already a hollow shell, the wall is closed along the cut, so it prints solid between its skins.</p>`,
  },
  {
    id: 'archflare',
    tool: 'archflare',
    title: 'Arch extensions',
    note: 'Neat, even wheel arch extensions that follow the model’s own arches, joined to the body.',
    words: 'wheel arch extension flare fender wide body rally escort mk1 mk2 group 4 bubble box rivets lip spat cover tyres',
    related: ['arches', 'tyres', 'hollow', 'hammer'],
    body: `<p>Use it after <b>Hollow</b>: the body must be one closed solid. Anvil follows the real edge of each arch, so the front pair and the rear pair come out even.</p>
<ul class="help-list">
  <li><b>Escort Mk1 bubble</b> a full, round swell out of the wing.</li>
  <li><b>Escort Mk2 forest</b> a slim, even band. <b>Escort Mk2 tarmac</b> a wider one, wider still at the rear.</li>
  <li><b>Riveted</b> bolt-on over-fenders. <b>Porsche RSR</b> long, soft swells. <b>Blister</b> a flat face with a crease. <b>Group 5 box</b> square and very wide.</li>
  <li>Choosing a design fills in its sizes, scaled to your body. They are drawn after photos, not measured on a real car: change any number.</li>
  <li><b>Front</b> and <b>Rear</b> each have their own <b>How far out</b> and <b>Height of the band</b>. <b>Move back</b> and <b>Move up</b> shift an arch that sits slightly off.</li>
  <li><b>Cover my tyres</b> works out how far they must stand out, from your chassis. Press it again if you change your tyres.</li>
  <li><b>Feet</b> how much of the arch is left at the bottom of the body. <b>Shoulder</b> from a soft swell to a clear crease.</li>
  <li><b>Left and right each their own</b> gives the left side its own <b>How far out</b>.</li>
  <li><b>Take old flares off first</b> removes flares the model already has, down to the wing. It leaves a wing that swells by itself alone.</li>
  <li><b>Open the arch up behind it</b> takes the old wall away behind the new arch, so the tyre has room.</li>
  <li><b>Make the opening clear my tyres</b> also makes the opening larger where a tyre needs it.</li>
</ul>
<p>To change the arches later, open the tool again or click the step, change the settings and choose <b>Update arches</b>.</p>
<p class="help-tip"><b>Tip:</b> if Anvil says it finds no clear edge, the wheel is covered or the wing is filled in. Cut the arch round your tyre first under <b>Wheel arches</b>.</p>`,
  },
  {
    id: 'stretch',
    tool: 'stretch',
    title: 'Stretch',
    note: 'Lengthens or shortens the body between the wheel arches, or makes it wider, so it fits your chassis.',
    words: 'lengthen shorten widen wheelbase wider longer track width',
    related: ['chassis', 'tyres', 'scale', 'arches'],
    body: `<p>Use it when the body is the right scale but its wheelbase or width doesn't suit your chassis. The arches keep their shape: they only move.</p>
<h4>Fit to my chassis</h4>
<p>With a chassis set up, this section does it in one go. It shows how far the arches are off the axles and how far the tyres stick out, and what each change does, before anything is made:</p>
<ul class="help-list">
  <li><b>The wheelbase:</b> <b>Stretch between the arches</b> (the width and height stay), <b>Scale the whole body</b> (the car keeps its proportions, but every size changes), or <b>Leave it</b>.</li>
  <li><b>The width:</b> if the tyres stick out, widen <b>the wings</b>, <b>the whole body</b> or <b>the middle</b> (as below), or <b>Leave it</b>.</li>
  <li>Then the chassis is lined up with the front arch.</li>
</ul>
<p><b>Fit</b> adds the steps before Hollow; one Undo takes it all back.</p>
<h4>Between the arches</h4>
<ul class="help-list">
  <li><b>Make it … longer</b> how much to add between the arches. Use a minus number to shorten.</li>
  <li><b>Where</b>: <b>Where it is plainest</b> puts the length into the plain panels (a door, a sill), so pillars, door edges, window ends and badges keep their shape as far as they can; the step says where most of it went. <b>Evenly</b> makes everything between the arches longer by the same share, doors and windows too. Either way the ends blend in, with no kink.</li>
  <li><b>Match the chassis</b> fills in the amount that makes the arches line up with your chassis's axles.</li>
  <li><b>Stretch</b> makes the change. Anvil needs to find both wheel arches.</li>
</ul>
<h4>Across the car</h4>
<ul class="help-list">
  <li><b>Make it … wider</b> how much to add to the width.</li>
  <li><b>Fit the tyres</b> fills in the width that brings the tyres inside the body.</li>
  <li><b>What gets wider</b>: <b>The whole body</b> by the same share; <b>The middle</b>, a strip down the centre line, so the sides, wings, arches and windows keep their shape (the roof and bonnet get a wider middle); or <b>The wings</b>, only the wings round the arches, as flares, with the cabin, roof and doors as they are.</li>
  <li><b>Widen</b> makes the change.</li>
</ul>
<p>Each change becomes a <b>Stretch</b> step, placed before Hollow so the wall is built on the stretched body. Click it in the Steps list to change the amount.</p>
<p class="help-tip"><b>Tip:</b> to change the wheelbase while you scale, <b>Scale › One way only › Wheelbase</b> makes the same Stretch step.</p>`,
  },
] satisfies HelpArticle[];
