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
  <li><b>Squish</b> presses what hangs below the line up onto it. A part of the car that hangs lower goes up further, and what is above the line already stays as it is. Sills and lips keep their shape, and the wheel arches stay round: beside low arches it reaches up less far than you asked, and Anvil says so. A wall that would get thinner is filled up again on the inside. What is under <b>Masking tape</b> stays where it is.</li>
  <li><b>Floor line at</b> drag the slider or type the height. The panel shows how far that is above the lowest point of the car.</li>
  <li><b>Squish reaches up</b> with Squish, how tall a zone above the line is pressed together. The panel says how much shorter that zone gets.</li>
  <li><b>From the chassis</b> (with a chassis set) puts the line at the chassis's deck plus the gap it keeps, so the underside is opened just above the chassis.</li>
  <li><b>Rake</b> sets the line at the back on its own, higher or lower than at the front, for a raked stance.</li>
  <li><b>Open the floor, keep a lip</b> for a body with a floor pan: everything inside the body's outline, less the lip, is opened up to <b>Open up to</b>, so the floor goes and the sides keep their full depth. The lip follows the outline at every height, as seen from outside: a face set back above a splitter, or a sill tucked in at the bottom, keeps its lip behind it. Bits the cut sets loose are left out.</li>
  <li><b>Cut</b> or <b>Squish</b> (the button) makes it a <b>Floor line</b> step. Click it in the Steps list to change it.</li>
</ul>
<p>On a body that is hollow and closed already, the wall ends square along the cut. Rake and the lip need a closed body.</p>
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
  <li>The hammer is in your hand when the tool opens. <b>Pick up the hammer</b> takes it up again after you have put it down.</li>
</ul>
<p>While you drag, the panel moves on screen as a quick likeness; the exact result follows when you let go. On a body that is already hollowed, the body is shown without Hollow while the hammer is in your hand, so each stroke takes a moment; Hollow is built again when you put it down.</p>
<p>The blows go into a <b>Hammer</b> step, placed before Hollow. The hammer works on the outside, and the wall is rebuilt evenly behind it. With <b>Mirror</b> on, each blow lands on both sides. Undo takes blows back.</p>
<p class="help-tip"><b>Tip:</b> tape over a mirror or a spoiler first with <b>Shape › Masking tape</b>: the hammer leaves anything taped as it is.</p>`,
  },
  {
    id: 'hollow',
    tool: 'hollow',
    title: 'Hollow',
    note: 'Makes the car a light shell for a slot car. Master does it in one go, with the windows and wheel arches open. The outside does not move.',
    words: 'master shell wall thickness lighten weight resin fdm filament nozzle clean out empty inside openings wheel arch window underside steps stepped clay wrap scan classic',
    related: ['windows', 'paint', 'floor', 'check', 'first-body'],
    body: `<p>Hollow the car once it has the right size and shape. Steps that change the outside, such as Stretch, Wheel arches and Hammer, go before Hollow by themselves, so the wall is made on the finished shape.</p>
<p>There are seven kinds, side by side at the top of the panel. Start with <b>Master</b>. A Hollow step keeps the kind it was made with.</p>
<h4>Master Hollow</h4>
<p>It makes a slot car body in one go: hollow, light, smooth and round inside, with the windows and wheel arches open. The outside you see does not change: slim pillars and tucked-in sills stay as the car has them. The model must be closed. If it has open edges, use <b>Repair › Rebuild</b> first.</p>
<ul class="help-list">
  <li><b>Printing</b>: <b>Resin</b> or <b>FDM (filament)</b>, and the material, for the weight. With FDM the nozzle sets the wall to whole lines.</li>
  <li><b>Wall</b>: how thick the shell is. It starts at 1 mm for resin and 1.2 mm for FDM. Anvil warns below 0.6 mm for resin and 0.8 mm for FDM.</li>
  <li><b>Openings</b>: the windows and wheel arches Anvil found, with their lines on the car. What is ticked is cut open. When Anvil is not sure about one, it leaves it unticked and says why. Untick <b>Open the windows</b> or <b>Open the wheel arches</b> to leave them all closed. A wheel arch left unticked keeps the wheel well of the model.</li>
  <li><b>Lower edge</b>: <b>Cut flat</b> cuts it level all round, at the height Anvil finds. <b>As the model</b> leaves it as the car has it.</li>
</ul>
<p>The windows are the same list as in <b>Windows</b>: the ticks go along both ways. A window you changed or added there is cut right after Master Hollow.</p>
<h4>More, in Master</h4>
<ul class="help-list">
  <li><b>Roof</b>, <b>Sills</b> and <b>Pillars</b> (how deep they are, inwards) can each have their own size. They follow the wall until you set them.</li>
  <li><b>Thinnest spot</b>: the inside is never cut closer to the outside than this.</li>
  <li><b>Roundness inside</b>: larger makes the inside smoother and rounder.</li>
  <li><b>Slimmest strip between windows</b>: a slimmer strip between two windows goes with the glass, and the two become one. Leave it empty to let Anvil choose.</li>
  <li><b>Level edge for the glass</b>: makes the wall inside even round the windows, so flat clear sheet lies on it all round. Off to start with. The posts between the windows get weaker.</li>
  <li><b>Own height for the lower edge</b>: where the flat cut goes.</li>
  <li><b>Give deep pockets a floor</b>: small deep holes in the outside, for a lamp or behind a door handle, stand as bumps inside. With a floor the inside is smooth there, and from outside they are less deep. Off to start with. Anvil tells you when the car has such pockets.</li>
  <li><b>Back to the usual settings</b> undoes them all.</li>
</ul>
<p><b>Saved settings</b> keeps the wall, these sizes and the choice for the lower edge under a name of your own, for the next car. The ticks belong to one car and are not kept.</p>
<p>When it is built, the panel shows what was opened, the weight, the usual wall and the thinnest place, and says what could not be done. A small hole right through the skin, as some models have under a door handle, is closed. A model that is a thin shell already gets a thicker wall from inside. Of the sizes only the wall and the lower edge count then.</p>
<h4>The other kinds</h4>
<p>Try one of these when Master does not suit your model.</p>
<ul class="help-list">
  <li><b>Stepped</b> finds every opening and cuts it straight through, in four steps you can check. See below.</li>
  <li><b>Clay</b> presses clay on the car from above and every side. What it touches is the outside, and the wall is made behind it. Where the clay gets in, it is open. A slot narrower than the clay stays closed, and so does a window that has glass in the model: open it in <b>Windows</b> afterwards. The wheel arches are cleared to the middle of the car.</li>
  <li><b>Shell</b> keeps the outer skin exactly, whatever the model is. It cuts the wheel arches out for the tyres of your chassis, so set a <b>chassis</b> first: without one it cuts no arch. Parts thinner than about two walls stay solid.</li>
  <li><b>Wrap</b> finds the outside as a ball rolling round the car would. The openings stay as the body has them. With a chassis set, the wheel wells are emptied round its tyres. <b>Thin parts</b> stay <b>As modelled</b>, or <b>Thicken</b> makes them as thick as the wall on the side nobody sees. <b>Fine</b> keeps panel lines crisp, <b>Normal</b> is faster. <b>A thin open shell</b>: <b>Automatic</b> makes a paper-thin model the way Scan does.</li>
  <li><b>Scan</b> is for scans and game models that are a shell already, often open underneath and paper-thin. They get thicker inwards, up to the wall. With a chassis set, the wheel wells are emptied round its tyres. <b>Close thin seams from the inside</b> fills thin places along seams; it takes about three times as long. Glass in a scan stays closed: open the windows in <b>Windows</b> afterwards.</li>
  <li><b>Classic</b> makes an even wall, with <b>Clean out the inside</b> (seats, a dashboard and a floor go) and <b>Lighten the top</b> (the wall gets thinner from the sills up to the roof).</li>
</ul>
<p>Shell, Wrap and Scan leave out loose pieces that are not joined to the body, and list them.</p>
<h4>Stepped, step by step</h4>
<p>Click a step's name at the top of the panel to go back to it.</p>
<ul class="help-list">
  <li><b>1 Outside</b>: <b>Find the outside</b> finds what is outside. That stays. The rest goes, such as seats, a dashboard and a floor. <b>Show what goes</b> draws it in orange.</li>
  <li><b>2 Openings</b>: each opening with its size. Choose how far the cut goes in: <b>To the centre line</b>, <b>Right across</b> the car or <b>Through the wall</b>. Untick what is not an opening. The bonnet beside a front arch stays whole.</li>
  <li><b>3 Wall</b>: how you print and how thick the wall is. <b>Hollow</b> builds it and shows the wall in colour. Parts thinner than two walls, such as a spoiler or a mirror, stay solid.</li>
  <li><b>4 Check</b>: whether every opening is empty, and how much of the outside is exactly as it was.</li>
</ul>
<h4>Fine-tune</h4>
<p>Stepped, Clay and Classic have a folded <b>Fine-tune</b> part. Most bodies do not need it. <b>Back to the usual settings</b> undoes it all.</p>
<ul class="help-list">
  <li><b>Detail</b>: <b>Fast</b> for a quick first try. <b>Fine</b> makes thin parts, such as pillars and mirrors, truer, but takes longer.</li>
  <li><b>Inside</b>: <b>Follows the outside</b> keeps the wall as thick as set everywhere. <b>Rounded</b> (in Classic <b>Smoothed</b>) makes the inside smoother and easier to clean. The wall gets thicker there, never thinner.</li>
  <li><b>Cut out a closed floor</b> (Stepped): on to start with. Turned off, the floor stays and the inside is closed: for resin, drill a hole so it can drain.</li>
  <li><b>Clay size</b> (Clay): how big the lump of clay is, usually 6 mm. Smaller goes into grilles and vents, larger keeps out of them. <b>Clear the wheel arches</b> off keeps the wheel tubs.</li>
</ul>
<p class="help-tip"><b>Tip:</b> scale before you hollow. To keep a part exactly as it is, tape over it first with <b>Shape › Masking tape</b>.</p>
<details class="help-more"><summary>Which chassis do Shell, Wrap and Scan use?</summary><p>The one you set under <b>Chassis › Chassis</b>. No chassis yet? Make one that fits the body in <b>SlotForge Frame</b> and load it with <b>Chassis › Load chassis from Frame</b>. When the chassis changes, open the Hollow step and choose <b>Update step</b>.</p></details>`,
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
  <li>Paint on the car with the left mouse button as soon as the tool opens. <b>Start painting</b> takes the brush up again.</li>
  <li><b>Clear painting</b> takes every painted spot away.</li>
</ul>
<p>The painted spots are kept in the <b>Hollow</b> step, and each stroke rebuilds the wall. With <b>Mirror</b> on, the other side gets the same. Switch on <b>Thickness</b> to see the result.</p>
<p class="help-tip"><b>Tip:</b> where the chassis touches the body, <b>Make room</b> under <b>Chassis › Clearance</b> takes just enough from the inside.</p>`,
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
  <li><b>Cockpit tub</b>, a part of its own in the panel: <b>Sides, how high</b> makes sides that rise round the tray, inside the walls of the body. 0 is a flat tray. High sides stay in line with the car where it has windows, and Anvil tells you how far they stand into them.</li>
</ul>
<h4>Fitting</h4>
<ul class="help-list">
  <li><b>Clip-in, its own print</b> small ledges grow on the side walls and the tray rests on them. The tray is set down beside the car to print on its own. It is nowhere wider than below, so it goes in from underneath.</li>
  <li><b>Gap to the walls</b> with clip-in, the room round the tray so it drops in.</li>
  <li><b>Joined to the body</b> the tray reaches into the side walls and prints with the body.</li>
</ul>
<h4>Driver</h4>
<ul class="help-list">
  <li><b>A driver</b> a helmet, shoulders and torso on the tray.</li>
  <li><b>Sits</b> <b>Left</b>, <b>Middle</b> or <b>Right</b>.</li>
  <li><b>Along the tray</b> how far along the tray the driver sits.</li>
  <li><b>Helmet size</b> and <b>Steering wheel</b> if you want one. The driver moves in when the shoulders would touch the wall.</li>
</ul>
<p><b>Add the interior</b> makes it an <b>Interior</b> step. Click it in the Steps list to change it.</p>
<p class="help-tip"><b>Tip:</b> watch the warnings above the button. If the helmet touches the roof, make it smaller or lower the tray.</p>`,
  },
] satisfies HelpArticle[];
