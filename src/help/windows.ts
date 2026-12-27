// Help: the Windows menu.
import type { HelpArticle } from './start.ts';
export default [
  {
    id: 'windows',
    tool: 'windows',
    title: 'Windows',
    note: 'Anvil looks for the windows and shows them as blue glass on the car. Say yes or no, change what is not right, and one red button does the rest.',
    words: 'window windscreen windshield glass opening cut open painted outline find click shape corner round bend strip pillar lamp headlight taillight lens',
    related: ['windows-glass', 'hollow', 'buck', 'lenses'],
    body: `<p>Open <b>Windows</b> and Anvil looks for the windows by itself. That takes a few seconds; you can turn the car meanwhile. It shows each one as blue glass with its name, and puts them in one list. A left and a right one count as one.</p>
    <h4>The list</h4>
    <ul class="help-list">
      <li><b>Blue, ticked</b>: Anvil is sure. Take the tick away to leave a window closed.</li>
      <li><b>Amber, with a question</b>: Anvil is not sure, or did not find a window the car should have. Nothing amber is cut before you answer.</li>
      <li><b>Amber, with a dashed line, on a smooth body</b>: there are no window lines to follow, so Anvil suggests where the windows go, by the form of the body. <b>Use it</b> takes it as it is, <b>Change it</b> lets you drag it to fit first, <b>Has none</b> leaves it out. <b>Use all</b> takes all of them at once.</li>
      <li><b>White on the car</b>: a thin strip between two panes. It goes with the glass, unless you choose <b>Keep the strip</b>.</li>
      <li><b>Lamps</b> shows the lamps. Tick one to open it; its glass is under <b>Glass › Lamp glass</b>.</li>
    </ul>
    <h4>The red button</h4>
    <p>It always does the next thing. While the body is still solid it takes you to <b>Shell › Hollow › Master</b>, which makes the body hollow and opens the windows in one go; the ticks go along both ways. On a hollow body it cuts what is not open yet. When all is done it goes on to <b>Glass</b>.</p>
    <h4>Change a window</h4>
    <p>Click its glass on the car, or its name in the list. The car turns square to it.</p>
    <ul class="help-list">
      <li><b>Cut open</b>, <b>Painted</b> (closed, sunk a little so paint gets a crisp edge) or <b>Leave</b> (as it is).</li>
      <li><b>Drag a dot</b> to move a corner. Click it to set how round it is, or to take it out.</li>
      <li><b>Drag a bar</b> to move a whole side. Click it, and drag the <b>yellow knob</b> to bend that side. <b>+ Corner here</b> puts a corner in it.</li>
      <li><b>Smaller</b> and <b>Bigger</b> change the whole window. <b>Follow the edge in the model</b> goes back to what Anvil found.</li>
      <li><b>More</b> has its name, where its glass sits, and whether it is on one side or both.</li>
      <li><b>Done</b> cuts it once, as one undo step. Undo first takes back your last drag.</li>
    </ul>
    <p>When <b>Master Hollow</b> opened that window, it runs again with it closed, and then your new shape is cut. That takes a moment.</p>
    <h4>Add a window</h4>
    <ul class="help-list">
      <li>Choose <b>+ Add a window</b> and click its glass. Anvil follows the edge. Not the right one? <b>Try the next one</b>.</li>
      <li><b>No edge there</b>, on a smooth body? Pick a <b>ready shape</b>: a windscreen, a side or rear window, a round one or a lamp. It lands on that spot. Drag it to its place, then drag its dots and bars.</li>
      <li>An odd shape? Choose <b>Click the corners</b> and click only the corners, going round. The green one finishes it. Then bend the sides and round the corners.</li>
    </ul>
    <h4>More</h4>
    <ul class="help-list">
      <li><b>Slimmest strip that stays</b>: a slimmer strip goes with the glass. Leave it empty to let Anvil choose.</li>
      <li><b>Level edge for the glass</b>: makes the wall inside even round the windows, so flat sheet lies on it all round. Off to start with. Windows that Master Hollow opened get it in <b>Hollow</b>.</li>
      <li><b>Pillar between suggestions</b> and <b>Side windows a side</b>: only while Anvil suggests windows. How much of the body stays at least between two of them (more also leaves more under the roof), and whether a side gets 1, 2 or 3.</li>
      <li><b>Painted windows sink</b>: how deep the dent of a painted window is.</li>
      <li><b>Glass sits</b>: for all windows without a choice of their own.</li>
      <li><b>Grilles and other shapes</b>: other places Anvil saw an edge round. You can open those too.</li>
    </ul>
    <p class="help-tip"><b>Tip:</b> chopped the roof or changed the body later? Your windows go along and stay open. If Anvil is not sure that one still fits, it tells you at once, and the window turns amber: <b>It fits</b>, <b>Change it</b> or <b>Leave it out</b>.</p>
    <details class="help-more"><summary>Does a window cut through masking tape?</summary><p>No. Window cuts keep what you taped with <b>Shape › Masking tape</b>, so a mirror next to a window can stay.</p></details>`,
  },
  {
    id: 'windows-glass',
    title: 'Where the glass sits',
    note: 'Choose where the glass goes: behind the wall, flush in a rebate, on top, or set into a stepped seat.',
    words: 'glass glazing rebate flush inside outside on top set in press fit set back thickness overlap pane clear sheet',
    related: ['windows', 'lenses', 'buck'],
    body: `<p>In <b>Windows</b>, <b>More</b> under the list sets it for all windows, and <b>More</b> on a window's own page for that one. It shapes the opening and the glass.</p>
    <ul class="help-list">
      <li><b>Inside</b> puts the glass behind the wall, glued in from inside. The opening is the outline.</li>
      <li><b>Outside, flush</b> puts the glass in a rebate on the outside, its face level with the body.</li>
      <li><b>Outside, on top</b> lays the glass on the outside, overlapping the opening, standing proud by its thickness.</li>
      <li><b>Set in</b> makes a stepped seat: the pane fills the opening and rests on the step, a press fit.</li>
      <li><b>Set back</b> is how far the glass face sits back from the body's outside. 0 is flush.</li>
      <li><b>Glass thickness</b> on a window's own page is for that window. Leave it empty to use the one for all.</li>
    </ul>
    <h4>For glass on the outside</h4>
    <p>These show under <b>More</b> once a window has glass on the outside.</p>
    <ul class="help-list">
      <li><b>Glass thickness</b>: set it to the clear sheet or the printed glass you use.</li>
      <li><b>Glass overlaps the body</b>: round the opening by this much, so the opening is that much smaller than the outline.</li>
      <li><b>Thinnest wall behind it</b>: a rebate is as deep as the glass plus its set-back. Behind it the wall is made at least this thick, on the inside.</li>
      <li><b>Pocket at sharp corners</b>: a small round pocket past each sharp corner, so glass with square corners fits. 0 leaves the corners as they are.</li>
      <li><b>Round a hole in the model</b>: <b>On its lip</b> leaves the body as it is, and the glass rests on the lip from inside. <b>Wider frame</b> makes the hole smaller first, then cuts the rebate, so the glass sits flush.</li>
    </ul>
    <p>Once the body is hollow (one closed solid), every window is cut exactly: the opening is the outline, its edges run square to the surface, and the wall closes by itself. Nothing behind the glass, such as a dashboard, is touched.</p>`,
  },
  {
    id: 'lights',
    tool: 'lights',
    title: 'LED lights',
    note: 'Click on a headlight or taillight and Anvil makes a pocket for an LED: a hole where the light shines out and a socket inside that holds it straight.',
    words: 'led light lamp headlight taillight bulb pocket socket bore lighting',
    related: ['windows', 'lenses', 'hollow', 'featurelayout'],
    body: `<p>Place lights after <b>Shell › Hollow</b>: the socket goes on the inside of the finished wall. On a solid body the pocket is a blind hole as deep as the LED. All your lights go into one <b>LED lights</b> step in the <b>Steps</b> list.</p>
    <ul class="help-list">
      <li><b>LED</b>: choose <b>1.8 mm round</b>, <b>3 mm round</b>, <b>5 mm round</b>, or <b>Other</b> for your own size.</li>
      <li><b>LED diameter</b> and <b>LED length</b>: typing over them switches to Other.</li>
      <li><b>Room round it</b> is the play between the LED and the bore. <b>Socket wall</b> is how thick the socket is.</li>
      <li><b>The light comes through</b> <b>An open hole</b>: fill the hole with clear glue or a lens.</li>
      <li><b>The light comes through</b> <b>A thin window</b>: a thin skin stays on the outside. Print in clear or light resin so the light shows through. Set it with <b>Skin left on the outside</b>.</li>
      <li><b>Aim</b> <b>Straight ahead or back</b>: a headlight's LED shines straight forward and a taillight's straight back, wherever the panel faces (a lamp facing sideways keeps its own facing). <b>Along the surface</b>: square to the body where you click. <b>Tilt up</b> raises the beam (minus lowers it).</li>
      <li><b>What lights up</b> <b>A round spot</b>, a bore the LED's size, or <b>The whole lamp</b>: open the lamp in <b>Windows › Lamps</b>, then click inside it; the pocket takes the lamp's outline and a light box behind it holds the LED, pushed in from behind.</li>
      <li><b>Back of the socket</b> (a round spot): <b>Open</b>, or <b>Closed, legs through</b>: no light gets into the cabin; the LED goes in from the front, its legs through two small holes.</li>
      <li><b>Place lights</b>, then click on the middle of each headlight or taillight. With Mirror on, the other side gets one too. <b>Done placing</b> stops.</li>
      <li><b>Placed</b> lists each light. The bin removes one.</li>
    </ul>
    <p>Once the body is hollow (one closed solid), each pocket is cut exactly: the socket or light box is fused to the wall and never reaches out of the body, and a thin window's skin is an even thickness, measured square to the surface.</p>
    <p class="help-tip"><b>Tip:</b> the settings are used for the next light you place. Lights already placed keep their size, so set the LED first, then place.</p>
    <details class="help-more"><summary>LED lights or a light in Windows?</summary><p>LED lights makes the pocket and socket for a real LED. A lamp you open in <b>Windows › Lamps</b> is an opening that gets a clear printed lens from <b>Glass › Lamp glass</b>.</p></details>`,
  },
] satisfies HelpArticle[];
