// Help: the Glass menu, and Variants.
import type { HelpArticle } from './start.ts';
export default [
  {
    id: 'buck',
    tool: 'buck',
    title: 'Glazing buck',
    note: 'A buck is a plug you vac-form clear sheet over, to make the windows. Anvil makes it from the body, with the window outlines on it.',
    words: 'buck plug vacform vac-form vacuum form former plate holes clear sheet glazing windows insert trim line pane',
    related: ['windows', 'windows-glass', 'lenses', 'export'],
    body: `<p>Draw the windows first in <b>Windows</b>: their outlines go on the buck, and the trim line follows them. The buck is made from the body before its windows are cut. It is not a step: you make it when you need it, with <b>Make the buck</b>.</p>
    <ul class="help-list">
      <li><b>One insert</b>: one plug for the whole cabin, the formed sheet glued in from the inside. Glass on the outside cannot go in the one insert: those windows get their own buck.</li>
      <li><b>A buck per window</b>: each window its own plug and pane, shaped for where its glass sits (set under Windows).</li>
      <li><b>Windscreen and rear window</b> (switch it on in its header, on to start with): with a buck per window, a window across the car that faces up stands as it sits on the car, not laid face-up, so a wrap-round windscreen does not become a tall block. Round the glass the surface carries on a little, sunk by the <b>Step round the glass</b>, so the formed sheet breaks sharply right at the glass's edge: cut along it. Side windows are always laid face-up.</li>
      <li><b>On one plate</b> (switch it on in its header): all the window bucks on one base plate for the vacuum former, packed in rows with a window and its mirrored twin side by side, and holes through the plate beside each buck so the vacuum pulls the sheet down round it. Set the <b>Plate thickness</b>, <b>Border round the bucks</b>, <b>Space between bucks</b> and <b>Vacuum holes, across</b>. Type in the size of <b>Your vacuum former's plate</b> and Anvil checks the plate fits, and makes the rows as long as it allows. <b>Export window buck plate</b> saves it as one STL.</li>
      <li><b>Windows on the buck</b> (one insert): <b>Line</b> is a fine raised line along each outline. <b>Raised</b> stands each window proud with a sharp edge to trim along. <b>Groove</b> is a V-groove for the knife.</li>
      <li><b>Span the model's openings</b>: window openings the model came with get a skin across on the buck. With a window drawn round such an opening, the skin follows the glass's own curve through the opening's rim (the same curve the clear parts follow), so the formed glass has the shape the car's glass has; other openings get a smooth skin. Turn it off for an open car, so its cockpit gets no roof.</li>
      <li><b>Trim line</b> (green on the car): where the formed sheet is cut off. It should run at least the glue margin below every window. Set its <b>Height at the front</b> and <b>Height at the back</b>.</li>
      <li><b>Cabin, measured from the nose</b> (<b>From</b> and <b>To</b>) keeps the bonnet and boot off the buck when they stand above the trim line.</li>
      <li><b>Sheet and sizes</b>: <b>Glue margin</b>, <b>Body wall</b>, <b>Sheet thickness</b>, <b>Fit allowance</b>, <b>Skirt below the trim</b>, <b>Plinth</b>, <b>Draft</b> and <b>Guide line height</b>. The buck's surface sits wall + sheet + allowance inside the body. With the engine the inside of the wall is measured, so the buck sits sheet + allowance inside the real wall, thick or thin.</li>
      <li><b>Export insert buck</b> and <b>Export window bucks</b> save them as their own STL files.</li>
    </ul>
    <p>Where the sheet could not come off the body as it is shaped, the buck is filled, shown red on the car. Expect a small gap between the insert and the wall there, usually at the shoulder below the windows or a lip round the glass.</p>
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
