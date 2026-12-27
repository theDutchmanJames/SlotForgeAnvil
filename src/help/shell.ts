// Help: the Shell menu.
import type { HelpArticle } from './start.ts';
export default [
  {
    id: 'floor',
    tool: 'floor',
    title: 'Floor line',
    note: 'Sets where the underside of the body ends: cut everything below a line, or squish the lower body up onto it.',
    words: 'underside bottom cut off ride height sills valance squash squish open underneath',
    related: ['hollow', 'chassis', 'cutoff'],
    body: `<p>Below the line is opened up, so the body can sit over a chassis. A blue plane on the car shows where the line is.</p>
<ul class="help-list">
  <li><b>Cut</b> removes everything below the line.</li>
  <li><b>Squish</b> presses the lower body up onto the line, so sills and valances keep their shape. Only heights change; length and width stay exact.</li>
  <li><b>Floor line at</b> drag the slider or type the height. The panel shows how far that is above the lowest point of the car.</li>
  <li><b>Squish reaches up</b> with Squish, how tall a zone above the line is pressed together. The panel says how much shorter that zone gets.</li>
  <li><b>From the chassis</b> (with a chassis set) puts the line at the chassis's deck plus the gap it keeps, so the underside is opened just above the chassis.</li>
  <li><b>Rake</b> sets the line at the back on its own, higher or lower than at the front, for a raked stance.</li>
  <li><b>Open the floor, keep a lip</b> for a body with a floor pan: everything inside the body's outline, less the lip, is opened up to <b>Open up to</b>, so the floor goes and the sides keep their full depth. The lip follows the outline at every height, as seen from outside: a face set back above a splitter, or a sill tucked in at the bottom, keeps its lip behind it. Bits the cut sets loose are left out.</li>
  <li><b>Cut</b> or <b>Squish</b> (the button) makes it a <b>Floor line</b> step. Click it in the Steps list to change it.</li>
</ul>
<p>On a body that is already one closed hollow shell (after Shell, Wrap or Scan), the cut is exact, in the engine: the wall ends square along the cut. Rake and the lip need that; on an open model the line is cut level, the old way.</p>
<p class="help-tip"><b>Tip:</b> keep the squish gentle. When the zone is pressed more than 40% shorter Anvil warns you: details there will look squashed. Let the zone reach further up instead.</p>`,
  },
  {
    id: 'hammer',
    tool: 'hammer',
    title: 'Hammer',
    note: 'Knocks panels out or in like on a real body, with a dolly to hold areas still, planishing to smooth the marks away and a file to flatten a wavy panel.',
    words: 'dent bump push pull panel beat planish dolly bulge flare sculpt flatten file level wavy flat crease pinch swage line ridge groove sharpen edge move grab drag soft proportional stretch reshape',
    related: ['arches', 'hollow', 'tape', 'smooth'],
    body: `<p>Tap or drag on the body with the left mouse button. The right mouse button still turns the view while you work.</p>
<ul class="help-list">
  <li><b>Hammer</b> moves the panel out or in. Each blow moves it a little, most under the middle of the head.</li>
  <li><b>From behind: out</b> or <b>From outside: in</b> which way the blows push.</li>
  <li><b>Dolly</b> paint where the hammer must not move anything, like holding a dolly behind the panel. <b>Clear dolly</b> takes the dolly spots away.</li>
  <li><b>Planish</b> smooths out hammer marks under the head.</li>
  <li><b>Flatten</b> files the surface under the head flat, like a body file: bumps go down and dents come up to the panel around them. Good for a roof, bonnet or door that came out wavy. With <b>Keep the panel's curve</b> on (as it starts), the gentle curve of the panel stays and only the waves go; off, it files to a flat plane. Use a head bigger than the dents you file.</li>
  <li><b>Crease</b> drag along a line to pinch the panel into a crisp <b>Ridge</b> or <b>Groove</b>: a swage line, a fender edge or a crease that came out soft. Force sets how high or deep each stroke goes; a smaller head gives a sharper line. <b>Draw</b>: <b>Freehand</b> follows your drag; <b>Straight</b> runs from where you press to where you let go, along the surface under the line, for a clean swage line.</li>
  <li><b>Move</b> take hold of the body and drag: the panel under the head follows the mouse, and the panel around it bends along smoothly (a soft move). It moves across the view, so turn the view to pull another way: from the side to pull a nose longer or a roof lower, from above to widen a fender. Head size sets how much of the panel comes along. <b>Direction</b>: <b>Free</b>, or only <b>Up and down</b> the screen or only <b>Across</b> it: a roof that only comes down, a nose that only gets longer. In Free, holding <b>Shift</b> does the same, whichever way the drag goes more.</li>
  <li><b>Head size</b> how big an area each blow covers.</li>
  <li><b>Force (per blow)</b> how far each blow moves the panel. For Planish and Flatten it reads <b>Strength</b>: how much of the way each stroke goes.</li>
  <li><b>Pick up the hammer</b> starts working on the car.</li>
</ul>
<p>While you drag, the panel moves on screen as a quick likeness; the exact result follows when you let go. On a body that is already hollowed, the body is shown without Hollow while the hammer is in your hand, so each stroke takes a moment; Hollow is built again when you put it down.</p>
<p>The blows go into a <b>Hammer</b> step, placed before Hollow. The hammer works on the outside, and the wall is rebuilt evenly behind it. With <b>Mirror</b> on, each blow lands on both sides. Undo takes blows back.</p>
<p class="help-tip"><b>Tip:</b> tape over a mirror or a spoiler first with <b>Shape › Masking tape</b>: the hammer leaves anything taped as it is.</p>`,
  },
  {
    id: 'hollow',
    tool: 'hollow',
    title: 'Hollow',
    note: 'Turns the car into a clean, light shell for a slot car, in four steps. The outside of the car does not move.',
    words: 'master shell wall thickness lighten weight resin fdm filament nozzle clean out empty inside openings wheel arch window underside steps',
    related: ['paint', 'floor', 'check', 'first-body'],
    body: `<p>Hollow the car once it is the right size and shape: after Scale, and after anything that changes the outside. Steps that change the outside, such as Stretch, Wheel arches and Hammer, go before Hollow by themselves, so the wall is built on the finished shape.</p>
<p>The stepped Hollow works in four steps. Click a step's name at the top of the panel to go back to it.</p>
<p>With the Anvil engine (the desktop app), the wall itself is built as the <b>Wrap</b> Hollow builds it: the car is wrapped to find its outside, the wall grows inwards from it, and its outside is laid back on the original surface. The openings you check in step 2 are then cut exactly, each as a square block as deep as you chose. That is about four times faster on most cars, with no memory limit, and the body comes out as one piece. Pieces the cuts set free (an inside wall in the front compartment) are left out and counted. The openings are found in the engine too, and steps 1 and 2 show what it will do: what Wrap does not take as the outer skin, and each opening's block as it will be cut.</p>
<h4>1 Outside</h4>
<p><b>Find the outside</b> wraps the car, as a ball rolling round it would. All it reaches from outside is the outside: it stays exactly as it is. The rest goes: seats, a dashboard, an old inner skin, a floor. <b>Show what goes</b> draws it in orange, seen through the body.</p>
<h4>2 Openings</h4>
<p>Each opening Anvil found, with its size. Each is cut straight through, at 90° to it, and nothing may stay in the way:</p>
<ul class="help-list">
  <li><b>Wheel arches</b> and <b>side windows</b> from the true side of the car, looking straight at the wheel.</li>
  <li><b>The windscreen, the rear window</b> and openings at the front, the rear or on top square to their own facing (snapped straight when they are within 10°).</li>
  <li><b>The underside</b> is cut open straight up, inside the wall, so the wall stays full down to the floor line. A model with a closed floor gets its floor cut out too. With the Anvil engine the underside is opened as the Wrap Hollow opens it, and the car's own lower edges (a valance's lip) stay as modelled.</li>
</ul>
<p>For each opening choose how far the cut goes in: <b>To the centre line</b> (the other side's cut does the other half), <b>Right across</b> the car, or <b>Through the wall</b>. Untick one that is not an opening: it is not cut (a hole the model has there stays as it is). Each block shows in the view in its own colour.</p>
<p>A cut never goes through the outside of the car beside an opening: where the bonnet dips down beside a front arch, the arch's cut stops a wall short of it, and the bonnet stays whole. Mirrors, an exhaust or a roll bar out in the air stay as they are.</p>
<p class="help-tip"><b>Tip:</b> to be sure a part stays exactly as it is, tape over it first with <b>Shape › Masking tape</b>: Hollow does not cut, hollow or fill anything taped.</p>
<h4>3 Wall</h4>
<ul class="help-list">
  <li><b>Resin</b> or <b>FDM (filament)</b> how you will print. It sets the starting wall and the thinnest wall Anvil is happy with; <b>Printing in</b> picks the material for the weight, <b>Nozzle</b> with FDM sets the wall to whole lines.</li>
  <li><b>Wall</b> how thick the shell is: 1 mm for resin, 1.2 mm for FDM to start with. Anvil warns below 0.6 mm for resin or 0.8 mm for FDM.</li>
  <li><b>Hollow</b> builds it and switches on <b>Thickness</b>, so you see the wall in colour. On a dense model this takes a minute.</li>
  <li>A model that is already a thin shell gets its new wall too: Hollow tells its old inner skin from the outside, even where the air reaches it through a vent or a cut-out, and builds the wall inwards from the outside.</li>
</ul>
<p>The inside follows the outside, so the wall comes out as thick as you set it, to within about a tenth of a millimetre. Parts thinner than two walls, such as a spoiler or a mirror, stay solid. Where a cut runs close under the outside (the roof just above the side windows) the wall there can be no thicker than the room the cut leaves.</p>
<h4>4 Check</h4>
<p>Anvil tests that every opening is empty and shows how much of the outer skin is exactly as it was: what changed is at the edges of the openings, where the straight cut replaces the old faces.</p>
<p class="help-tip"><b>Tip:</b> scale before you hollow. A Scale step added after Hollow makes the wall thicker or thinner along with the body.</p>
<h4>Master Hollow</h4>
<p><b>Master</b>, the first in the row at the top of the panel, makes a slot car body in one go: hollow, light, smooth and round inside, with the windows and wheel arches open. The outside you see does not change: slim pillars and tucked-in sills stay as the car has them. It needs the Anvil engine.</p>
<ul class="help-list">
  <li><b>Wall</b> how thick the shell is. It starts at the usual wall for the way you print.</li>
  <li><b>Openings</b> the windows and wheel arches Anvil found, with their outlines on the car. What is ticked is cut open. When Anvil is not sure about one, it leaves it unticked and says why: tick it if it is a real opening. Untick <b>Open the windows</b> or <b>Open the wheel arches</b> to leave them all closed. A wheel arch left unticked keeps the wheel well the model has, with a wall round it.</li>
  <li><b>Lower edge</b> <b>Cut flat</b> cuts it level all round, at the height Anvil finds; <b>As the model</b> leaves it as the car has it.</li>
  <li><b>More</b> the measurements for each place: <b>Roof</b>, <b>Sills</b>, <b>Pillars</b> (how deep they are, inwards), <b>Thinnest spot</b> (the inside is never cut closer to the outside than this) and <b>Roundness inside</b> (the radius of a ball that fits everywhere inside: larger is smoother). They follow the wall until you set your own. <b>Level edge for the glass</b>: the wall inside is made even round the windows, so flat clear sheet lies on it all round; off to start with, and the posts between the windows get weaker. <b>Slimmest strip between windows</b>: two panes of glass with a slimmer strip between them become one window, and the strip goes with the glass; windows that are holes in the model already stay apart, and empty lets Anvil choose. <b>Own height for the lower edge</b> sets where the flat cut goes. <b>Give deep pockets a floor</b> is for small deep holes in the outside, such as one for a lamp or behind a door handle: they stand as bumps inside, unless they get a floor. It is off to start with, because it changes the outside there; when the car has such pockets, the panel says so after building and offers the floor with one button. <b>Back to the usual settings</b> undoes them.</li>
  <li><b>Saved settings</b> keeps the wall, the measurements and the choice for the lower edge under a name of your own, to use on another car. The ticks and your own height for the edge belong to one car and are not kept.</li>
</ul>
<p>A small hole that goes right through the skin into the car, as some models have under a door handle, is always closed, with a level floor just under the outside. A model that is a thin shell already (a scan, a game model) is not hollowed: its walls are thickened from inside, and of the measurements only the wall and the lower edge count.</p>
<p>When it is built, the panel shows what was opened, the weight in your material, the usual wall and the thinnest place, and tells you what could not be done. The windows are the same list as in <b>Windows</b>: ticks go along both ways, and a window you changed or added there is cut right after Master Hollow. The glass uses them too.</p>
<h4>Which Hollow</h4>
<p>Seven Hollows sit side by side: <b>Master</b>, <b>Stepped</b>, <b>Clay</b>, <b>Shell</b>, <b>Wrap</b>, <b>Scan</b> and <b>Classic</b> at the top of the panel switch between them. A Hollow step keeps the one it was made with.</p>
<ul>
<li><b>Master</b> makes a finished slot car body in one go, as told under Master Hollow.</li>
<li><b>Stepped</b> is the first one on this page: it finds every opening and cuts it straight through, in four steps you can check. In the Anvil engine its wall is the Wrap Hollow's.</li>
<li><b>Clay</b> finds no openings. The car stands on a table, and clay is pressed on it from above and every side: a big slab, too big for a window, says which side of the skin is the outside, and a small lump presses into panel lines and grilles. All the clay touches is the outer skin, and it stays exactly as it is; the wall is carved behind it, and everything else goes. Where the clay gets in (a window, an arch, under the car) it is open; a gap narrower than the clay stays closed. The wheel arches are found as the stepped Hollow finds them and cleared right across to the middle of the car, so no wheel tub is left over a wheel; the outside round an arch stays. To keep the tubs, turn off <b>Fine-tune › Clear the wheel arches</b>. <b>Fine-tune › Clay size</b> sets how big the lump is (usually 6 mm): smaller follows the outside into grilles and vents, larger keeps out of them. A window with its glass modelled stays closed: open it with the Windows tools. In the Anvil engine Clay runs the same steps natively: on a finer grid, several times faster, with no memory limit, and small bubbles shut in the wall are filled so they cannot trap resin. A model that is already a thin open shell (a scan, a game rip) is built the Scan Hollow's way instead: the clay would find both faces of every sheet outside and barely hollow it.</li>
<li><b>Shell</b> keeps the outer skin exactly as it is, whatever the model is: a closed solid, a thin shell or an open game-style skin. The outside is found by looking at the car from above and every side; a thin layer is built under each of its triangles, and behind it the wall, as thick as set. On a dense model (100,000 triangles or more) that layer would take minutes, so the wall is grown right up to the outside and laid onto it instead, within 0.03 mm; trims and badges finer than that keep their own triangles. The panel says when this was done. Parts thinner than about two walls, such as pillars and sills, stay solid; everything further in goes. The wheel arches come from your <b>chassis</b>: where its tyres are, each arch is cut out as a square block right across to the middle of the car, and the outside round it stays. A tyre standing beside the body (an open wheel) needs no arch. Set a chassis first: without one, Shell cuts no arch. No chassis yet? Make one that matches the body in <b>SlotForge Frame</b> and load it with <b>Chassis › Load chassis from Frame</b>. When the chassis changes, update the step. In the end the body is one piece: whatever is not joined to it is left out, and the panel lists each piece and where it was.</li>
<li><b>Scan</b> runs in the Anvil engine, for scans and game rips that are already a shell, often open underneath and at the cockpit and paper-thin. Each face looks at the sky from both its sides (the ground under the car does not count); of a thin sheet only the face that sees more sky is its outside, so the sheet thickens towards the inside, to the wall. The model's own sheet is kept wherever it shows, the openings stay as the model has them, a closed underside (it faces only the ground) is opened for the chassis, and loose crumbs are left out. The body keeps its height: nothing goes below the model's lowest point. Detail: Normal (a grid a sixth of the wall) or Fine (a tenth). With a chassis set, the wheel wells are emptied round its tyres as in Wrap (the model's own wheels, tubs and liners go), the wall does not grow into the tyres' room, and the bodywork is never cut: where a tyre would touch it, the step only says so. Anything not joined to the body is left out and listed. <b>Close thin seams from the inside</b> (off to start with, about three times slower) fills notches in the wall along seams between panels, and thin lips, from the inside to at least 60% of the wall; the outside does not change. A scan's glass stays closed over; to open the windows, trace them afterwards with Windows › Find windows, which cuts them exactly into the hollow body.</li>
<li><b>Wrap</b> runs in the Anvil engine, for any body: a solid, a shell or an open skin. The car is wrapped as a ball rolling round it would: air the ball reaches from outside is outside, and air it cannot reach (the cabin behind the windows, the space under the floor line) is the car's inside. The model's faces between the two are the outer skin, and the wall goes inwards from it, as thick as set. Each opening stays as the body has it (windows, the underside, the wheel arches), its edge cut square, and is listed. With a chassis set, the model's own wheel wells (tubs, liners, a well roof lower than the tyre) are emptied round its tyres; the arch and the bodywork are never cut, and if a tyre touches them the panel says so. Parts hanging low under the car, such as a diffuser, are kept. <b>Thin parts</b>: <b>As modelled</b> keeps a part thinner than the wall as thick as the model has it; <b>Thicken</b> grows it to the wall on the side nobody sees (underneath, or inside a wheel well), the side you see staying where it is. <b>Detail</b>: <b>Fine</b> (the usual) keeps panel lines and creases crisp; <b>Normal</b> is about four times faster, its panel lines a little softer. Pieces not joined to the body are left out and listed. <b>A thin open shell</b>: a model that is already a thin shell (a game rip, many downloads) would barely hollow when wrapped, as both faces of each sheet count as the outside; <b>Automatic</b> builds it the Scan Hollow's way instead when 40% or more of the model is sheet thinner than the wall, and the panel says so. <b>Wrap</b> always wraps, <b>As a shell</b> always builds it the Scan way. A separate part of the model that sits within half a millimetre of the body (a bumper or a headlamp set a hair off it) is joined: the gap where it comes closest is filled, so it prints as part of the body rather than being left out. Stepped, built on the same wall, does the same.</li>
<li><b>Classic</b> is one step: an even wall inwards from the model's own skin, with <b>Clean out the inside</b> and <b>Lighten the top</b>. It runs in the Anvil engine. A model that is solid inside keeps its own triangles as its outside, untouched: the hollow is an exact offset a wall inside it, and the underside is opened straight up from the floor into the hollow, only where the car's own bottom is at the floor, so a splitter or a valance is never cut. A hollow shut in a thick part (a wing modelled solid) would trap resin, so that part stays solid. A model that is already a hollow shell is walled again from its outer skin, as the Wrap Hollow builds a wall; a thin open shell is built the Scan way. Parts set a hair off the body (a bumper, a headlamp) are joined to it; specks and bits nobody sees are left out and counted. <b>Clean out the inside</b> finds the outside by wrapping the car, as the Wrap Hollow does.</li>
</ul>
<h4>Fine-tune</h4>
<p>The Stepped, Clay and Classic Hollows have a folded <b>Fine-tune</b> section (the Master Hollow has <b>More</b>), for bodies that need it. Left as they are, the settings build what Hollow always has. <b>Back to the usual settings</b> undoes them all.</p>
<ul>
<li><b>Detail:</b> <b>Fast</b> works on a coarser grid, for a quick first try. <b>Fine</b> works on a finer one, so thin parts (pillars, mirrors, a spoiler) come out truer, but it takes longer (on a big model the finer grid is limited by memory).</li>
<li><b>Narrowest gap</b> (stepped): a slot narrower than this (a door line, a grille, the gap under a wing) is filled by the wall. A wider one stays open, as part of the outside. Usually 1.2 mm: make it smaller for a finely detailed model, larger for a rough scan. Too small, and on a model that is only a thin skin the air can get into the car through a seam in it: the wall then stays thin, and the Check step warns you.</li>
<li><b>Inside:</b> <b>Follows the outside</b> keeps the wall as thick as set everywhere. <b>Rounded</b> (stepped and clay) rounds off the inside corners, and <b>Smoothed</b> (classic) lets the fine detail of the outside, such as panel lines and badges, fade from the inside. Either way the inside is easier to clean and print, and the wall only gets thicker there, never thinner.</li>
<li><b>Cut out a closed floor</b> (stepped): on by default. Turned off, a model's closed floor stays, and the inside is closed: for resin, drill a hole so it can drain.</li>
</ul>`,
  },
  {
    id: 'paint',
    tool: 'paint',
    title: 'Paint thickness',
    note: 'Paint thinner or thicker spots on the wall, to save weight in one place or add strength in another.',
    words: 'wall thickness brush thin thick strengthen reinforce weight local',
    related: ['hollow', 'clearance', 'final'],
    body: `<p>Hollow the body first: painting changes the wall that Hollow builds. Only the inside moves, so the outside of the car stays as it is.</p>
<ul class="help-list">
  <li><b>Thin spots</b> lists the places where the wall is thinner than your printer makes, the worst first. Click one to go there. <b>Thicken them all</b> adds a <b>Thicken</b> step: wall is added on the side you do not see, and the outside stays as it is. Parts you see from both sides, like a mirror or a fin, are left as they are.</li>
  <li><b>Thinner</b> or <b>Thicker</b> which way you are painting. Thinner starts at the thinnest wall for your printer; thicker at half as much again as your wall.</li>
  <li><b>Paint the wall to</b> the wall you want under the brush.</li>
  <li><b>Brush size</b> how big each spot is.</li>
  <li><b>Start painting</b> then paint on the car with the left mouse button.</li>
  <li><b>Clear painting</b> takes every painted spot away.</li>
</ul>
<p>Painting works with the Master, Classic, Clay, Wrap and Scan Hollows. With Wrap and Scan the painted wall is built in the engine as part of the wall itself: a spot painted to 2 mm is 2 mm all through, blending into the rest at its edge.</p>
<p>The painted spots are kept in the <b>Hollow</b> step, and each stroke rebuilds the wall. With <b>Mirror</b> on, the other side gets the same. Switch on <b>Thickness</b> to see the result.</p>
<p class="help-tip"><b>Tip:</b> where the chassis touches the body, <b>Chassis › Clearance</b> can thin the wall for you, by just the right amount.</p>`,
  },
  {
    id: 'interior',
    tool: 'interior',
    title: 'Interior',
    note: 'A flat cockpit tray shaped to the inside of the body, with a driver and steering wheel if you like.',
    words: 'cockpit tray driver helmet seat steering wheel figure inside ledges clip',
    related: ['hollow', 'windows', 'final'],
    body: `<p>Add the interior after <b>Shell › Hollow</b>: the tray fits between the inside walls. It shows in amber on the car before you add it.</p>
<h4>Tray</h4>
<ul class="help-list">
  <li><b>Starts behind the nose</b> and <b>Ends behind the nose</b> where the tray begins and ends. It starts between the wheel arches.</li>
  <li><b>Height of the tray</b> and <b>Thickness</b> where it sits and how thick it is.</li>
  <li><b>Cockpit tub</b> sides that rise round the tray, as high as set, inside the body's walls (0: a flat tray).</li>
</ul>
<p>On a body that is one closed hollow shell, the tray, tub, ledges and driver are made as exact solids in the engine: joined, they become part of the body; clip-in, the ledges are joined to the walls and the tray is its own piece beside the car.</p>
<h4>Fitting</h4>
<ul class="help-list">
  <li><b>Clip-in, its own print</b> small ledges grow on the side walls and the tray rests on them. The tray is set down beside the car to print on its own.</li>
  <li><b>Gap to the walls</b> with clip-in, the room round the tray so it drops in.</li>
  <li><b>Joined to the body</b> the tray reaches into the side walls and prints with the body.</li>
</ul>
<h4>Driver</h4>
<ul class="help-list">
  <li><b>A driver</b> a helmet, shoulders and torso on the tray.</li>
  <li><b>Sits</b> <b>Left</b>, <b>Middle</b> or <b>Right</b>.</li>
  <li><b>Along the tray</b> how far along the tray the driver sits.</li>
  <li><b>Helmet size</b> and <b>Steering wheel</b> if you want one.</li>
</ul>
<p><b>Add the interior</b> makes it an <b>Interior</b> step. Click it in the Steps list to change it.</p>
<p class="help-tip"><b>Tip:</b> watch the warnings above the button. If the helmet touches the roof, make it smaller or lower the tray.</p>`,
  },
] satisfies HelpArticle[];
