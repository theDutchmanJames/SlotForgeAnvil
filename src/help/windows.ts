// Help: the Windows menu.
import type { HelpArticle } from './start.ts';
export default [
  {
    id: 'windows',
    tool: 'windows',
    title: 'Windows',
    note: 'Anvil looks for the windows and shows them as blue glass on the car. Say yes or no, change what is not right, and one red button does the rest.',
    words: 'window windscreen windshield glass opening cut open painted outline find click shape corner round bend strip pillar halves mirror symmetric raised edge rubber seal frame trim',
    related: ['windows-glass', 'hollow', 'buck', 'lamps'],
    body: `<p>Open <b>Windows</b> and Anvil looks for the windows by itself. That takes a few seconds; you can turn the car meanwhile. It shows each one as blue glass with its name, and puts them in one list. A left and a right one count as one.</p>
    <h4>The list</h4>
    <ul class="help-list">
      <li><b>Blue, ticked</b>: Anvil is sure. Take the tick away to leave a window closed.</li>
      <li><b>Amber, with a question</b>: Anvil is not sure, or did not find a window the car should have. Nothing amber is cut before you answer.</li>
      <li><b>Amber, with a dashed line, on a smooth body</b>: there are no window lines to follow, so Anvil suggests where the windows go, by the form of the body. <b>Use it</b> takes it as it is, <b>Change it</b> lets you drag it to fit first, <b>Has none</b> leaves it out. <b>Use all</b> takes all of them at once.</li>
      <li><b>White on the car</b>: a thin strip between two windows. It goes with the glass, unless you choose <b>Keep the strip</b>.</li>
      <li>The headlights and taillights are not in this list. They have their own tool, <b>Windows › Lamps</b>.</li>
    </ul>
    <h4>The red button</h4>
    <p>It always does the next thing. While the body is still solid it takes you to <b>Shell › Hollow › Master</b>, which makes the body hollow and opens the windows in one go; the ticks go along both ways. On a hollow body it cuts what is not open yet. When all is done it goes on to <b>Glass</b>.</p>
    <h4>Change a window</h4>
    <p>Click its glass on the car, or its name in the list. The car turns square to it.</p>
    <ul class="help-list">
      <li><b>Cut open</b>, <b>Painted</b> (closed, sunk a little so paint gets a crisp edge) or <b>Leave</b> (as it is).</li>
      <li><b>Drag a dot</b> to move a corner. Click it to set how round it is, or to take it out.</li>
      <li>A windscreen or rear window has <b>Same on both halves</b>: what you change on the left also changes on the right. Switch it off to change one half by itself. Where the two halves are not alike in the model, they stay so until you change one.</li>
      <li><b>Drag a bar</b> to move a whole side. Click it, and drag the <b>yellow knob</b> to bend that side. <b>+ Corner here</b> puts a corner in it.</li>
      <li><b>Smaller</b> and <b>Bigger</b> change the whole window. <b>Follow the edge in the model</b> goes back to what Anvil found.</li>
      <li><b>More</b> has its name, where its glass sits, whether it is on one side or both, and <b>Raised edge round it</b> to leave that edge off or on for this window.</li>
      <li><b>Done</b> cuts it once, as one undo step. Undo first takes back your last drag.</li>
    </ul>
    <p>When <b>Master Hollow</b> opened that window, it runs again with it closed, and then your new shape is cut. That takes a moment.</p>
    <h4>Add a window</h4>
    <ul class="help-list">
      <li>Choose <b>+ Add a window</b> and click its glass. Anvil follows the edge. Not the right one? <b>Try the next one</b>.</li>
      <li><b>No edge there</b>, on a smooth body? Pick a <b>ready shape</b>: a windscreen, a side or rear window, or a round one. It lands on that spot. Drag it to its place, then drag its dots and bars.</li>
      <li>An odd shape? Choose <b>Click the corners</b> and click only the corners, going round. The green one finishes it. Then bend the sides and round the corners.</li>
    </ul>
    <h4>More</h4>
    <ul class="help-list">
      <li><b>Slimmest strip that stays</b>: a slimmer strip goes with the glass. Leave it empty to let Anvil choose.</li>
      <li><b>Level edge for the glass</b>: makes the wall inside even round the windows, so flat sheet lies on it all round. Off to start with. Windows that Master Hollow opened get it in <b>Hollow</b>.</li>
      <li><b>Pillar between suggestions</b> and <b>Side windows a side</b>: only while Anvil suggests windows. How much of the body stays at least between two of them (more also leaves more under the roof), and whether a side gets 1, 2 or 3.</li>
      <li><b>Painted windows sink</b>: how deep the dent of a painted window is.</li>
      <li><b>Glass sits</b>: for all windows without a choice of their own.</li>
      <li><b>Raised edge round the windows</b>: a thin edge on the outside of the body, like a rubber seal. Off to start with. It starts 0.6 mm wide and 0.25 mm high; set your own under it. The car shows it dark until it is made. Where it does not fit, for example beside masking tape or close to another window, it stops there and the panel names that window.</li>
      <li><b>Grilles and other shapes</b>: other places Anvil saw an edge round. You can open those too.</li>
      <li><b>Saved sets</b>: keep all these sizes under a name of your own, for the next car.</li>
    </ul>
    <p class="help-tip"><b>Tip:</b> chopped the roof or changed the body later? Your windows go along and stay open. If Anvil is not sure that one still fits, it tells you at once, and the window turns amber: <b>It fits</b>, <b>Change it</b> or <b>Leave it out</b>.</p>
    <details class="help-more"><summary>Does a window cut through masking tape?</summary><p>No. Window cuts keep what you taped with <b>Shape › Masking tape</b>, so a mirror next to a window can stay.</p></details>`,
  },
  {
    id: 'windows-glass',
    title: 'Where the glass sits',
    note: 'Choose where the glass goes: behind the wall, level with the outside, on top of it, or set into the opening.',
    words: 'glass glazing flush level inside outside on top set in fit set back thickness overlap clear sheet step ledge',
    related: ['windows', 'lamps', 'buck'],
    body: `<p>In <b>Windows</b>, <b>More</b> under the list sets it for all windows, and <b>More</b> on a window's own page for that one. It shapes the opening and the glass.</p>
    <ul class="help-list">
      <li><b>Inside</b>: the glass goes behind the wall and you glue it in from inside. The opening is as large as the outline.</li>
      <li><b>Outside, flush</b>: the glass lies on a small step cut in the outside, level with the body.</li>
      <li><b>Outside, on top</b>: the glass lies on the outside, over the edge of the opening. It stands up by its own thickness.</li>
      <li><b>Set in</b>: the glass fills the opening and rests on a small step inside it. It fits tight.</li>
    </ul>
    <h4>For glass on the outside</h4>
    <p>These show under <b>More</b> once a window has its glass outside or set in.</p>
    <ul class="help-list">
      <li><b>Glass thickness</b>: set it to the clear sheet or the printed glass you use. A window can have its own, on its own page. Empty there means the same as all.</li>
      <li><b>Set back</b>, on a window's own page: how far the glass lies back from the outside. 0 is level with the body.</li>
      <li><b>Glass overlaps the body</b>: round the opening by this much, so the opening is that much smaller than the outline.</li>
      <li><b>Thinnest wall behind it</b>: the step is as deep as the glass and its set back. Behind it the wall is made at least this thick, on the inside.</li>
      <li><b>Pocket at sharp corners</b>: a small round pocket past each sharp corner, so glass with square corners fits. 0 leaves the corners as they are.</li>
      <li><b>Round a hole in the model</b>: <b>On its lip</b> leaves the body as it is, and the glass rests on the lip from inside. <b>Wider frame</b> makes the hole smaller first, then cuts the step, so the glass lies level with the body.</li>
    </ul>
    <p>The edges of every opening run square to the surface. Nothing behind the glass, such as a dashboard, is cut.</p>`,
  },
  {
    id: 'lamps',
    tool: 'lamps',
    title: 'Lamps',
    note: 'Anvil finds the headlights and taillights. Choose what each pair becomes: glass with an LED behind it, clear glass, an LED without glass, a lens you bought, or painted. One red button makes them.',
    words: 'lamp lamps led light lights headlight taillight fog lamp bulb lens glass holder collar socket wires resin filament glow dent',
    related: ['windows', 'hollow', 'buck', 'export'],
    body: `<p>Open <b>Lamps</b> after <b>Windows</b>. Anvil looks for the lamps by itself and shows the front and the rear of the car next to each other. A left and a right lamp count as one pair.</p>
    <h4>What a lamp becomes</h4>
    <ul class="help-list">
      <li><b>Glass + LED</b>: the lamp is cut open, a printed glass goes in from the front, and an LED sits in a holder behind it. You push the LED in from inside the car until its collar stops.</li>
      <li><b>Clear glass</b>: the lamp is cut open and gets a printed glass, without a light.</li>
      <li><b>LED, no glass</b>: a round hole, or a thin wall that glows, with the LED behind it.</li>
      <li><b>Bought lens</b>: a round seat with a flat floor for a lens you bought. Anvil says which size is the largest that fits. Pick a size, or type your own under <b>Other</b>.</li>
      <li><b>Painted</b>: nothing is cut open. A shallow dent or a fine line can show you where to paint, or it stays as the model has it. If the lamp is a hole in the model already, this is called <b>Leave it open</b>.</li>
    </ul>
    <p><b>All lamps at once</b> gives every pair the same. A lamp too narrow to see through is painted instead, and Anvil says so. Click one pair, in the list or on the car, to choose for that pair only.</p>
    <h4>A lamp's own page</h4>
    <ul class="help-list">
      <li><b>Both sides</b>, <b>Left only</b> or <b>Right only</b>: what you change counts for that side.</li>
      <li><b>Which LED?</b> says for each size whether it fits, is tight or has no room, measured in your body. With a chassis set, it counts too.</li>
      <li>Glass goes in from the front, onto a small ledge, and you glue it there.</li>
      <li><b>More</b> has how it shines, whether the whole lamp lights up or a round spot, and the outline of the lamp.</li>
    </ul>
    <h4>Questions</h4>
    <p>An amber lamp is one Anvil is not sure of. It stays closed until you answer. A warning in a red box means the lamp cannot be made as you chose it; its buttons are ways out.</p>
    <h4>Add your own</h4>
    <ul class="help-list">
      <li><b>+ Add a lamp</b>: click it on the car and Anvil looks for its edge. No edge there? Put a <b>round</b>, <b>long</b> or <b>slanted</b> one on and drag it to fit, or click its corners. An outline you make yourself over a lamp Anvil found takes its place.</li>
      <li><b>+ Add an LED</b>: click any spot, such as a grille or the roof. Drag its ring to move it. It shines through an open hole, or through a thin wall that glows.</li>
    </ul>
    <h4>See it</h4>
    <p>Under the car: <b>In the car</b>, <b>Taken out</b> (the glass in front of its pocket) and <b>Cut through</b> (the car cut open at the lamp, with the glass, the LED and the room for its wires).</p>
    <h4>The red button</h4>
    <p>It always does the next thing. On a solid body it takes you to <b>Shell › Hollow › Master</b> and keeps your choices. Then it makes the lamps, as one undo step. Then it saves the glass, laid out for printing in one file, and after that the car.</p>
    <h4>More</h4>
    <ul class="help-list">
      <li><b>LED</b>, <b>Glass and lens</b> and <b>Paint</b> have the sizes. Click a size and the car shows what it is. LEDs differ from maker to maker, so measure yours first.</li>
      <li><b>How did the LED fit?</b> and <b>How did the glass fit?</b> After your first print, say <b>Too tight</b>, <b>It fits</b> or <b>Too loose</b>. Anvil changes that size and keeps it for the next car.</li>
      <li><b>Saved sets</b> keep your sizes under your own name.</li>
    </ul>
    <p class="help-tip"><b>Tip:</b> changed the body later? Your lamps go along. If Anvil is not sure that one still fits, it tells you and the lamp turns amber. Moved the chassis? Then Lamps asks you to make them again, so that the LEDs stay clear of it.</p>
    <p class="help-tip"><b>Not proven yet:</b> the first sizes come from how you print, resin or filament. Nobody has printed lamps with all of them yet. Try one pair first.</p>
    <details class="help-more"><summary>There is tape on a lamp. What happens?</summary><p>What you taped with <b>Shape › Masking tape</b> is not cut. Anvil tells you when tape lies on a lamp. <b>Cut it anyway</b> cuts it all the same.</p></details>`,
  },
] satisfies HelpArticle[];
