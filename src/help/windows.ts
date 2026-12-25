// Help: the Windows menu.
import type { HelpArticle } from './start.ts';
export default [
  {
    id: 'windows',
    tool: 'windows',
    title: 'Windows',
    note: 'Click a window and Anvil follows its edge, or let it find them all. Then choose whether each one is cut out, painted, closed or only an outline.',
    words: 'window windscreen windshield glass opening cut outline line draw find trace click shape corner round pillar headlight taillight lens',
    related: ['windows-glass', 'hollow', 'buck', 'lenses'],
    body: `<p>Do Windows after <b>Shell › Hollow</b>: a cut-out window is cut through the finished wall. All your windows go into one <b>Windows</b> step, which sits after Hollow and before the posts. You can change it or switch it off in the <b>Steps</b> list.</p>
    <h4>The model has its windows: click them</h4>
    <ul class="help-list">
      <li><b>Find windows</b> looks for them all: openings the model came with, and panes with a frame, a step or a groove round them. It names each one, and left and right become one window on both sides. <b>Glass for these</b> sets where their glass sits, and <b>Add</b> puts the ticked ones in.
        <ul class="help-list">
          <li><b>Ticked</b>, green on the car: Anvil is sure of these.</li>
          <li><b>Not sure</b>, orange on the car: the line says why, such as a rear window that lies almost flat. Tick it if it is a window.</li>
          <li><b>Not found</b>: a window the car should have, but Anvil did not see. Choose <b>Click it</b>, then click its glass on the car.</li>
          <li><b>Open car</b>: it has no roof, so side windows and a rear window are not expected. Add a windscreen if it has one.</li>
          <li><b>More</b> shows the other shapes it saw, such as lamps, grilles and number plates. You can tick those too. They count as lamps do: each gets a clear part of its own, and they are no part of the cabin's glass.</li>
          <li><b>Slimmest strip that stays</b>, under More: two panes of glass with a slimmer strip between them become one window, and the strip goes with the glass. Windows that are holes in the model already stay apart. Leave it empty to let Anvil choose. Set it lower to keep a thin strip.</li>
        </ul></li>
      <li><b>Click a window</b> takes the one you click. Click inside it, on its glass or through its opening: Anvil follows its edge and adds it. Then click the next one, or <b>Done</b>.</li>
      <li><b>Next edge</b>: a window often has more than one edge, such as the glass and the frame round it. This tries the next one.</li>
    </ul>
    <h4>The body is smooth there: a ready shape</h4>
    <ol class="help-howto">
      <li>Choose <b>Ready shape</b>, then <b>Windscreen</b>, <b>Side window</b> or <b>Rear window</b>.</li>
      <li>Click on the body where the middle of the window goes. The shape lies down on the body.</li>
      <li>Drag its four corners to fit; the sides follow. Drag the spot in the middle to move all of it. <b>Done</b> stops.</li>
    </ol>
    <h4>Drawing by hand</h4>
    <ul class="help-list">
      <li>Choose <b>Draw by hand</b> and click points round the window on the outside of the body. The line runs smoothly through them. Click the green first point, press Enter or choose <b>Close the outline</b> to finish it.</li>
      <li><b>Ctrl-click</b> to place a point as a sharp corner, or Ctrl-click a point already there to make it one. <b>Drag</b> a point to move it.</li>
      <li><b>Backspace</b> takes the last point back, and <b>Esc</b> stops.</li>
    </ul>
    <p>The side and front views make this easy. With Mirror on, a side window made on one side gets its twin on the other. Anvil names the window by where it is and where it faces, such as Windscreen, Side window or Rear window.</p>
    <h4>Each window in the list</h4>
    <ul class="help-list">
      <li><b>Cut out</b> cuts it through the wall.</li>
      <li><b>Painted</b> sinks the glass a little, so a painted window gets a crisp edge. Set how far under <b>Painted windows sink</b>.</li>
      <li><b>Closed</b> fills an opening the model came with by a pane. Set its thickness under <b>Closed window's pane</b>.</li>
      <li><b>Outline only</b> keeps the outline. Nothing is cut.</li>
      <li><b>More</b> unfolds where its glass sits and <b>Rounded corners</b>: how far its sharp corners are rounded. A found window has its own rounding at each corner; a number here sets them all.</li>
      <li><b>The bulb button</b> (cut-out windows only) marks it as a light, a headlight or taillight. <b>Glass › Clear parts</b> makes a clear lens for it.</li>
      <li><b>The mirror button</b> switches between both sides and this side only.</li>
      <li><b>The pencil</b> changes the outline, and <b>the bin</b> removes the window.</li>
    </ul>
    <h4>Changing an outline</h4>
    <ul class="help-list">
      <li><b>Drag</b> a point to move it, <b>Shift-click</b> on the body to add one (<b>Ctrl-Shift-click</b> adds a corner), <b>Ctrl-click</b> a point for a corner, <b>Alt-click</b> to remove one.</li>
      <li>On a window Anvil found and on a ready shape, a corner takes its two sides along, and the spot in the middle moves the whole window. Once you add or remove a point, or change a corner, each point moves by itself.</li>
      <li>On a window Anvil traced, a dragged point snaps to the edge that was found; a rounded corner does not, for its point lies outside the glass. Hold Shift while dragging to place it freely.</li>
      <li><b>Yellow spots</b> are where the model's own edge runs elsewhere than the outline: something in the way, such as a wiper or a mirror, or a wrong edge. Check them.</li>
      <li><b>Smooth a stretch</b>: click the first and the last point of a stretch, and the points between go.</li>
      <li><b>Done</b> stops changing it.</li>
    </ul>
    <h4>Cut and panes</h4>
    <ul class="help-list">
      <li><b>Cut reaches behind the outline</b> is how deep the cut goes. More than the wall, not as far as the other side of the car.</li>
    </ul>
    <p class="help-tip"><b>Tip:</b> keep the windows apart. When two outlines come very close, Anvil warns that the pillar between them will be very thin.</p>
    <details class="help-more"><summary>Does a window cut through masking tape?</summary><p>No. Window cuts keep what you taped with <b>Shape › Masking tape</b>, so a mirror next to a window can stay.</p></details>`,
  },
  {
    id: 'windows-glass',
    title: 'Where the glass sits',
    note: 'For each cut-out window you choose where its glass goes: behind the wall, flush in a rebate, on top, or set into a stepped seat.',
    words: 'glass glazing rebate flush inside outside on top set in press fit set back thickness overlap pane clear sheet',
    related: ['windows', 'lenses', 'buck'],
    body: `<p>Each <b>Cut out</b> window in <b>Windows</b> has its glass under <b>More</b>. What you choose here shapes the opening, the clear parts and the glazing buck.</p>
    <ul class="help-list">
      <li><b>Inside</b> puts the glass behind the wall, glued in from inside. The opening is the outline.</li>
      <li><b>Outside, flush</b> puts the glass in a rebate on the outside, its face level with the body.</li>
      <li><b>Outside, on top</b> lays the glass on the outside, overlapping the opening, standing proud by its thickness.</li>
      <li><b>Set in</b> makes a stepped seat: the pane fills the opening and rests on the step, a press fit.</li>
      <li><b>Set back</b> is how far the glass face sits back from the body's outside. 0 is flush.</li>
      <li><b>Thickness</b> is this window's own glass thickness. Leave it empty to use the one in the Glass section.</li>
    </ul>
    <h4>The Glass section</h4>
    <p>It shows once a window has glass on the outside.</p>
    <ul class="help-list">
      <li><b>Thickness</b>: set it to the clear sheet or the printed glass you use.</li>
      <li><b>Overlap</b>: glass on the outside overlaps the body round the opening by this much, so the opening is that much smaller than the outline.</li>
      <li><b>Thinnest wall behind</b> (with a rebate): a rebate is as deep as the glass plus its set-back, measured square to the body's surface. Behind it the wall is made at least this thick, an even layer on the inside.</li>
      <li><b>Corner relief</b> (with a rebate): a small round pocket past each sharp corner of the rebate, so glass with square corners seats in a printed rebate. 0 leaves the corners as drawn.</li>
      <li><b>Round an opening the model already has</b> (flush or set-in glass): <b>Glass on the lip</b> leaves the body as it is, and the glass rests on the opening's own lip from inside. <b>Widen the frame</b> fills the opening to the body's curve as wide as the overlap, then cuts the rebate, so the glass sits flush.</li>
    </ul>
    <p>Once the body is hollow (one closed solid), every window is cut exactly: the opening is exactly the outline, its edges run square to the surface, and the wall closes by itself. Nothing behind the glass, such as a dashboard, is touched.</p>
    <p class="help-tip"><b>Tip:</b> for glass on the outside over an opening the model came with, Find windows makes the outline the overlap larger, so the glass rests on the body round it.</p>`,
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
      <li><b>What lights up</b> <b>A round spot</b>, a bore the LED's size, or <b>The whole lamp</b>: mark the lamp as a light in <b>Windows</b> (the bulb button), then click inside it; the pocket takes the lamp's outline and a light box behind it holds the LED, pushed in from behind.</li>
      <li><b>Back of the socket</b> (a round spot): <b>Open</b>, or <b>Closed, legs through</b>: no light gets into the cabin; the LED goes in from the front, its legs through two small holes.</li>
      <li><b>Place lights</b>, then click on the middle of each headlight or taillight. With Mirror on, the other side gets one too. <b>Done placing</b> stops.</li>
      <li><b>Placed</b> lists each light. The bin removes one.</li>
    </ul>
    <p>Once the body is hollow (one closed solid), each pocket is cut exactly: the socket or light box is fused to the wall and never reaches out of the body, and a thin window's skin is an even thickness, measured square to the surface.</p>
    <p class="help-tip"><b>Tip:</b> the settings are used for the next light you place. Lights already placed keep their size, so set the LED first, then place.</p>
    <details class="help-more"><summary>LED lights or a light in Windows?</summary><p>LED lights makes the pocket and socket for a real LED. A window marked as a light (the bulb button in <b>Windows</b>) is an opening that gets a clear printed lens from <b>Glass › Clear parts</b>.</p></details>`,
  },
] satisfies HelpArticle[];
