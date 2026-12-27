// Help: the Glass menu, and Variants.
import type { HelpArticle } from './start.ts';
export default [
  {
    id: 'buck',
    tool: 'buck',
    title: 'Glass',
    note: 'Clear windows for your car, in three ways. You do not need a vacuum former.',
    words: 'glass buck plug vacform vac-form vacuum form former plate holes clear sheet flat template paper glazing windows insert cut line level edge pane printed clear resin filament window',
    related: ['windows', 'windows-glass', 'lenses', 'export'],
    body: `<p>Open the windows first, in <b>Windows</b>. Then open <b>Glass</b> and choose how you make the glass. Anvil asks this once and remembers it for your next car. The glass is made when the panel opens, and made again when you change the car. It is not a step.</p>
    <ul>
      <li><b>Printed clear</b>: all you need is a printer. Each window is a piece with a rim that glues on behind the wall. Clear resin gives the clearest print; clear filament stays a little milky.</li>
      <li><b>Flat clear sheet</b>: you print a template for each window, on the printer or on paper. Cut the sheet round it, bend it into the window and glue it. Flat sheet does not follow a window that curves two ways, such as most windscreens: Anvil says so, and you choose another way for that one, or have Anvil make a <b>level edge</b>.</li>
      <li><b>Clear sheet over a buck</b>: you print a shape, the buck, and form warm clear sheet over it with a vacuum former. One buck does the whole cabin, or each window gets its own.</li>
    </ul>
    <p>The list shows how far the glass <b>sits back</b> from the outside of the body. Glass on a cabin buck comes forward into its opening where it can; side windows often stay behind the wall. If that is more than about 1 mm, Anvil offers a buck for each window.</p>
    <ul>
      <li><b>One window another way</b>: click it in the list or on the car. Left and right change together; tick <b>Only this side</b> for one.</li>
      <li><b>In the car</b>, <b>Going in</b> and what you print are three views, under the car. <b>Going in</b> shows the glass on its way in from below, and where it has to bend.</li>
      <li><b>Glass flush or on top</b> of the body (set in <b>Windows</b>) cannot go on the cabin buck. It gets its own buck, or is printed.</li>
      <li><b>Export</b> saves the glass only. The car goes with <b>Export STL</b>. Paper templates come as a PDF: print it at 100 %, and measure the line of 50 mm on it. The letters are the windows: FRONT and REAR, L1 is the first on the left, R1 the first on the right, counted from the front.</li>
    </ul>
    <p><b>Level edge for the glass</b>: the wall inside is made even round each window, so flat sheet rests all round and mostly sits less deep. Many windscreens take flat sheet then. The panel offers it with <b>Make a level edge</b>; it is also under <b>More</b> in <b>Hollow</b> and in <b>Windows</b>, with its width, the thinnest wall and its depth. The outside does not change. The posts between the windows get weaker, so leave it off if yours are slim already.</p>
    <p>Under <b>More</b> are the sizes, and <b>Too tight</b>, <b>It fits</b> and <b>Too loose</b>. Say how your first glass fitted: Anvil changes the room to the wall and keeps it for that sheet. <b>Save as new</b> keeps your sizes under your own name.</p>
    <p>A warning never stops you from exporting glass that was made.</p>
    <p class="help-tip"><b>Not proven yet:</b> the skirt height, the space between bucks, the room to the wall and how thin the sheet gets are first guesses: nobody has formed or cut glass with them yet. Try one window or one buck first.</p>
    <details class="help-more"><summary>How should I print a buck?</summary><p>Print it solid, in fine layers, and keep the air holes open. Smooth it: layer lines show through the formed sheet. Cut the formed sheet along the small step above the skirt.</p></details>
    <details class="help-more"><summary>No windows to fill?</summary><p>For painted windows choose <b>No glass on this car</b>. Final check then no longer asks for it. An open car needs none.</p></details>`,
  },
  {
    id: 'lenses',
    tool: 'lenses',
    title: 'Lamp glass',
    note: 'Clear glass for the open lamps, made from the same outline that cuts the opening.',
    words: 'lamp glass lens lenses clear parts printed headlight taillight light clear resin filament buck',
    related: ['windows', 'buck', 'lights'],
    body: `<p>Open a lamp first, in <b>Windows</b> under <b>Lamps</b>. Then choose <b>Make the lamp glass</b>. The windows have their own glass, under <b>Glass</b>.</p>
    <ul class="help-list">
      <li><b>Make glass for</b> lists the open lamps. Untick any you do not want glass for.</li>
      <li><b>Fit clearance</b> is how much smaller the glass is than its opening.</li>
      <li><b>Lip width</b> and <b>Lip thickness</b>: the glass fills the opening, with a lip behind the wall so it cannot be pushed through.</li>
      <li><b>Thinnest printable</b>: glass thinner than this anywhere gets a warning (0.4 mm to start with).</li>
      <li><b>Body wall</b> is the wall the glass fits in.</li>
      <li><b>Lens buck</b>: a small buck to vac-form clear sheet over and glue in from the inside.</li>
      <li><b>Show on the car</b> switches between <b>Printed parts</b> and <b>Lens bucks</b>.</li>
      <li><b>Export lamp glass</b> and <b>Export lens bucks</b> save them as their own STL files, laid out ready to print.</li>
    </ul>
    <p class="help-tip"><b>Tip:</b> print the glass outside up in clear resin or clear filament, in fine layers, then polish or clear-coat it.</p>`,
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
