// Help: the Glass menu, and Variants.
import type { HelpArticle } from './start.ts';
export default [
  {
    id: 'buck',
    tool: 'buck',
    title: 'Glazing buck',
    note: 'A buck is a plug you vac-form clear sheet over, to make the windows. Anvil makes it from the inside of the body.',
    words: 'buck plug vacform vac-form vacuum form former plate holes clear sheet glazing windows insert trim line pane',
    related: ['windows', 'windows-glass', 'lenses', 'export'],
    body: `<p>Find or draw the windows first in <b>Windows</b>, and set them to <b>Cut out</b>. The buck is not a step: you make it when you need it, with <b>Make the buck</b>.</p>
    <ul>
      <li><b>One insert</b>: one plug for the whole cabin, the formed sheet glued in from the inside. Its shape is measured from the inside of the wall, with room for the sheet all round, and nothing on it hangs over, so the sheet always comes off.</li>
      <li>Where a window's glass can come off the plug that way, it stands <b>forward in its opening</b>, just under the outside of the body. Other glass, mostly in the doors, stays flat behind the wall. The panel says which is which.</li>
      <li><b>A buck per window</b>: each window its own plug and pane, shaped for where its glass sits (set under Windows). Glass on the outside cannot go in the one insert: those windows always get their own buck.</li>
      <li><b>Trim line and cabin</b> (green on the car): cut the formed sheet along the small step on the buck. Left alone, the line runs the <b>Glue margin</b> below the lowest window. <b>From</b> and <b>To</b> keep the bonnet and boot off the buck. <b>Follow the windows again</b> undoes a line you set by hand.</li>
      <li>Below the trim line come a leaning skirt and a plate, with holes and channels for the air. An arrow on the plate points to the front of the car.</li>
      <li><b>Windscreen and rear window</b> (a buck per window, switch it on in its header): a window that faces up stands as it sits on the car, and round the glass the surface is sunk by the <b>Step round the glass</b>, to cut along.</li>
      <li><b>On one plate</b> (switch it on in its header): all the window bucks on one base plate for the vacuum former. Set the <b>Plate thickness</b>, <b>Border round the bucks</b>, <b>Space between bucks</b> and <b>Vacuum holes, across</b>.</li>
      <li><b>Sheet and sizes</b>: <b>Glue margin</b>, <b>Body wall</b>, <b>Sheet thickness</b>, <b>Room to the wall</b>, <b>Skirt below the trim</b>, <b>Plate</b> and how far the <b>Skirt leans</b>. Give the size of <b>your vacuum former's plate</b> and Anvil checks that the bucks fit on it.</li>
      <li><b>Export insert buck</b> and <b>Export window bucks</b> save them as their own STL files.</li>
    </ul>
    <p>Anvil looks up from below to see whether the insert goes in, and says so when the floor or a post is in its way. A mirror or sun visor right behind the glass leaves a dent in the sheet: take it off the body first.</p>
    <p class="help-tip"><b>Tip:</b> if you change the body or a setting after making the buck, Anvil says so. Make it again before exporting.</p>
    <details class="help-more"><summary>How should I print a buck?</summary><p>Print it solid, in fine layers, and smooth it: layer lines show through the formed sheet.</p></details>`,
  },
  {
    id: 'lenses',
    tool: 'lenses',
    title: 'Clear parts',
    note: 'Printed glass for every window and light, made from the same outline that cuts the opening, so it fits.',
    words: 'clear parts lens lenses printed glass headlight taillight window pane clear resin filament',
    related: ['windows', 'windows-glass', 'buck', 'lights'],
    body: `<p>Draw a window or a light first: in <b>Windows</b>, draw its outline on the body and set it to <b>Cut out</b>. Every cut-out window can get a clear part. Like the buck, these are made when you choose <b>Make the clear parts</b>, not as a step.</p>
    <ul class="help-list">
      <li><b>Make parts for</b> lists the open windows. Untick any you do not want a part for.</li>
      <li><b>Fit clearance</b> is how much smaller the part is than its opening.</li>
      <li><b>Lip width</b> and <b>Lip thickness</b> (glass inside): the part fills the opening, with a lip behind the wall so it cannot be pushed through.</li>
      <li><b>Thinnest printable</b>: a part thinner than this anywhere gets a warning (0.4 mm to start with).</li>
      <li><b>Body wall</b> is the wall the part fits in. Glass on the outside takes the thickness set under Windows (or the window's own).</li>
      <li><b>Lens buck</b> (glass inside): a small buck to vac-form clear sheet over and glue in from the inside. Glass on the outside gets its buck under <b>Glazing buck</b>.</li>
      <li><b>Show on the car</b> switches between <b>Printed parts</b> and <b>Lens bucks</b>.</li>
      <li><b>Export clear parts</b> and <b>Export lens bucks</b> save them as their own STL files, laid out ready to print.</li>
    </ul>
    <p>Once the body is hollow (one closed solid), each part is made from the same surfaces that cut its opening, the fit clearance smaller, and fitted to the cut body: it cannot run into the body anywhere, whatever the panel's curve. Round an opening the model came with, the part follows the choice under Windows: on the lip it is a pane glued on behind the opening; with the frame widened it sits in the new rebate.</p>
    <p>Each part is shaped for where its glass sits: inside fills the opening with a lip behind the wall, flush sits in the rebate level with the body, on top lies on the body over the opening, and set in fills the rebate and the opening. The face and the back follow the body exactly.</p>
    <p class="help-tip"><b>Tip:</b> print the parts outside up in clear resin or clear filament, in fine layers, then polish or clear-coat them. Clear filament comes out a little milky; sanding and a clear coat help.</p>`,
  },
  {
    id: 'variants',
    tool: 'variants',
    title: 'Variants',
    note: 'Export other versions of the same body in one go: at another scale, such as 1:32 to 1:24, or without parts such as the wing or the interior.',
    words: 'variant version scale 1:24 1:32 copy export several without wing interior',
    related: ['final', 'export', 'scale'],
    body: `<p>Open Variants from <b>Final check</b>, with the <b>Variants…</b> button next to <b>Export STL</b>. Your variants are kept with the project. They are not steps: the body you work on stays as it is.</p>
    <ul class="help-list">
      <li><b>Add a variant</b> adds one. The first starts as 1:32 → 1:24.</li>
      <li><b>Name</b> goes into the file name of its STL.</li>
      <li><b>Scale 1:… → 1:…</b> sets the scale it comes from and the one it goes to. Leave them the same for the same size.</li>
      <li><b>Leave out</b> lists the steps a variant can do without, such as windows, posts, tabs, lights, text, the interior, an added part or a cut-off. Tick the ones to leave out.</li>
      <li><b>The bin</b> removes a variant.</li>
      <li><b>Export</b> builds each variant and saves it as its own STL file.</li>
    </ul>
    <p>At another scale the body grows or shrinks with every place you set, while the wall, posts, tabs, pins, holes, LED sockets, panel line depth and text height stay their real size.</p>
    <p class="help-tip"><b>Tip:</b> posts and tabs stay where they are on the body. A real chassis at the other scale will differ, so check they suit it.</p>`,
  },
] satisfies HelpArticle[];
