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
  <li><b>Cut</b> or <b>Squish</b> (the button) makes it a <b>Floor line</b> step. Click it in the Steps list to change it.</li>
</ul>
<p>On a body that is already a hollow shell, the wall is closed along the cut, so it prints solid between its skins.</p>
<p class="help-tip"><b>Tip:</b> keep the squish gentle. When the zone is pressed more than 40% shorter Anvil warns you: details there will look squashed. Let the zone reach further up instead.</p>`,
  },
  {
    id: 'hammer',
    tool: 'hammer',
    title: 'Hammer',
    note: 'Knocks panels out or in like on a real body, with a dolly to hold areas still and planishing to smooth the marks away.',
    words: 'dent bump push pull panel beat planish dolly bulge flare sculpt',
    related: ['arches', 'hollow', 'tape', 'smooth'],
    body: `<p>Tap or drag on the body with the left mouse button. The right mouse button still turns the view while you work.</p>
<ul class="help-list">
  <li><b>Hammer</b> moves the panel out or in. Each blow moves it a little, most under the middle of the head.</li>
  <li><b>From behind: out</b> or <b>From outside: in</b> which way the blows push.</li>
  <li><b>Dolly</b> paint where the hammer must not move anything, like holding a dolly behind the panel. <b>Clear dolly</b> takes the dolly spots away.</li>
  <li><b>Planish</b> smooths out hammer marks under the head.</li>
  <li><b>Head size</b> how big an area each blow covers.</li>
  <li><b>Force (per blow)</b> how far each blow moves the panel. For Planish it reads <b>Strength</b>.</li>
  <li><b>Pick up the hammer</b> starts working on the car.</li>
</ul>
<p>The blows go into a <b>Hammer</b> step, placed before Hollow. The hammer works on the outside, and the wall is rebuilt evenly behind it. With <b>Mirror</b> on, each blow lands on both sides. Undo takes blows back.</p>
<p class="help-tip"><b>Tip:</b> tape over a mirror or a spoiler first with <b>Shape › Masking tape</b>: the hammer leaves anything taped as it is.</p>`,
  },
  {
    id: 'hollow',
    tool: 'hollow',
    title: 'Hollow',
    note: 'Turns the car into a light shell with an even wall, built inwards so the outside of the car does not move.',
    words: 'shell wall thickness lighten weight resin fdm filament nozzle clean out empty inside',
    related: ['paint', 'floor', 'check', 'first-body'],
    body: `<p>Hollow the car once it is the right size and shape: after Scale, and after anything that changes the outside. Steps that change the outside, such as Stretch, Wheel arches and Hammer, go before Hollow by themselves, so the wall is built on the finished shape.</p>
<h4>Printing</h4>
<ul class="help-list">
  <li><b>Resin</b> or <b>FDM (filament)</b> how you will print. It sets the starting wall and the thinnest wall Anvil is happy with.</li>
  <li><b>Printing in</b> also has a list of materials; the one you pick is used for the weight.</li>
  <li><b>Nozzle</b> with FDM, your nozzle size. The wall is set to whole lines of it, and the panel shows how many.</li>
</ul>
<h4>Wall</h4>
<ul class="help-list">
  <li><b>Wall</b> how thick the shell is. It starts at 1 mm for resin and 1.2 mm for FDM. Anvil warns below 0.6 mm for resin or 0.8 mm for FDM: thinner may not print or survive a crash.</li>
  <li><b>Clean out the inside</b> on for a new step. Everything that is not the outside goes: seats, a dashboard, an old inner wall, closed wheel arches, a floor. Panels set back in the nose or the tail, behind a grille, a number plate or a light, are outside and stay. You get an empty shell, open underneath.</li>
  <li><b>Lighten the top</b> switch it on and set <b>Wall at the roof</b>. The wall thins evenly from the sills up to the roof, for less weight up high.</li>
  <li><b>Hollow</b> adds the step and switches on <b>Thickness</b>, so you can see the wall in colour.</li>
</ul>
<p>If the model is already hollow, its old inside wall is replaced by the new one. Parts thinner than two walls, such as a wing or a mirror, stay solid.</p>
<p>Windows and other openings stay open, cut straight through the wall. An opening narrower than the wall, such as a thin slot, is closed instead: at a thick wall, small side windows can close too.</p>
<p class="help-tip"><b>Tip:</b> scale before you hollow. A Scale step added after Hollow makes the wall thicker or thinner along with the body.</p>
<details class="help-more"><summary>How does Clean out work?</summary><p>The car is shrunk by the wall, and everything inside that, and straight below it, is cut away. That leaves just the outside skin at the wall you chose.</p></details>`,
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
  <li><b>Thinner</b> or <b>Thicker</b> which way you are painting. Thinner starts at the thinnest wall for your printer; thicker at half as much again as your wall.</li>
  <li><b>Paint the wall to</b> the wall you want under the brush.</li>
  <li><b>Brush size</b> how big each spot is.</li>
  <li><b>Start painting</b> then paint on the car with the left mouse button.</li>
  <li><b>Clear painting</b> takes every painted spot away.</li>
</ul>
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
</ul>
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
