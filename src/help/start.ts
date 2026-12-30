// Help: getting started, and what is the same everywhere in Anvil.
// One help article: what the Help window lists, searches and shows.
export interface HelpArticle {
  id: string;
  title: string;
  note: string; // one line in plain words
  words: string; // extra search words
  related?: string[]; // ids of the articles it leads to
  tool?: string; // the menu tool this article explains
  body: string; // HTML
}
export default [
  {
    id: 'first-body',
    title: 'Your first body',
    note: 'Open a car model, size it, make it a light shell, fit it over your chassis, check it and export it to print.',
    words: 'start begin tutorial guide quick steps how',
    related: ['guided', 'opening', 'scale', 'chassis', 'hollow', 'final'],
    body: `<p>Rather be taken through it? Choose <b>Guided setup</b> on Home (see <b>The guided setup</b>).</p><ol class="help-howto">
      <li>Choose <b>Open</b> and pick an STL of a car. <b>Repair › Check</b> opens and says what kind of model it is.</li>
      <li>If the check lists faults, choose <b>Light fix</b>.</li>
      <li>Under <b>Scale › Scale</b>, make it <b>1:32</b> or <b>1:24</b> and choose <b>Scale</b>.</li>
      <li>Under <b>Chassis › Chassis</b>, choose <b>New chassis that fits</b> and type over the numbers to match your chassis. Do this before Hollow, so the body fits before the wall is made.</li>
      <li>Under <b>Shell › Hollow</b>, choose <b>Master</b>, set the wall and choose <b>Hollow</b>. It opens the windows and the wheel arches too. Switch on <b>Thickness</b> to see the wall.</li>
      <li>Choose <b>Final check</b>, fix what it points out, then <b>Export STL</b>.</li>
    </ol>
    <p>That makes a basic body. Posts, glass, lamps and the other tools can wait until you need them.</p>
    <p class="help-tip"><b>Tip:</b> every tool you use becomes a step in the <b>Steps</b> list. Change one later and everything after it is made again, so you never have to start over.</p>`,
  },
  {
    id: 'guided',
    title: 'The guided setup',
    note: 'Anvil takes you from a car model to a printable body one step at a time, and says what to do at each step.',
    words: 'guided setup steps wizard walkthrough tutorial step by step next back return skip free beginner',
    related: ['first-body', 'opening', 'final'],
    body: `<p>On Home, choose <b>Guided setup</b> and pick an STL of a car. The steps are listed at the left, in the order the parts of a body depend on each other. Each one shows <b>What to do</b> above the tool: the same tool as in the menus, so nothing you do in the guide is different or fixed.</p>
    <ul class="help-list">
      <li><b>Next</b> and <b>Back</b> are under the tool. Next never stops you, and a step marked <b>optional</b> can be skipped.</li>
      <li>Click any step in the list to go to it. After a jump back, <b>Return to</b> takes you to where you were.</li>
      <li>A step with more than one tool lists them under its name.</li>
      <li>A green tick is a step you have been through; an amber <b>!</b> is a step where Final check found something to look at.</li>
      <li><b>Free</b>, at the top of the list, closes the guide and brings back every menu. <b>Guided</b>, at the left under the menus, opens it again where you were.</li>
    </ul>
    <p class="help-tip"><b>Tip:</b> where you are in the guide is kept with the body, on this device and in its project file.</p>`,
  },
  {
    id: 'opening',
    title: 'Opening a model',
    note: 'Drop a car STL on Anvil, or use Open. Anvil stands it on its wheels and checks it for you.',
    words: 'open import stl file drop load anvil project obj',
    related: ['check', 'orient', 'saving'],
    body: `<ul class="help-list">
      <li><b>Open</b> (Ctrl+O), in the File menu (the three dots), takes an STL of a car, or an Anvil project (<b>.anvil</b>). You can also drop the file on the window.</li>
      <li>Anvil finds which way is the front and which way is up, and squares up a car that lies at an angle in the file. If it guessed wrong, fix it under <b>Scale › Orient</b>.</li>
      <li><b>Repair › Check</b> opens straight away: what kind of model it is (solid, hollow shell, single skin or many parts), how thick its walls are and what is wrong with it.</li>
      <li>Files of up to 3 million triangles open. Over a million, Check suggests <b>Reduce</b> first, so every step stays quick.</li>
      <li>For another body, go to <b>Home</b> and start a new one. The body you had open stays kept.</li>
    </ul>
    <p class="help-tip"><b>Tip:</b> Anvil keeps every body you work on, with all its steps. They wait for you on Home.</p>`,
  },
  {
    id: 'view',
    title: 'Moving round the car',
    note: 'Turn, move and zoom the view with the mouse, and jump to a straight view from the top, side, front, rear or underneath.',
    words: 'mouse orbit rotate pan zoom camera views top side front rear under 3d perspective flat select brush lasso',
    related: ['look', 'steps', 'measure'],
    body: `<ul class="help-list">
      <li><b>Left mouse button</b> turns the view, the <b>middle button</b> moves it and the <b>wheel</b> zooms.</li>
      <li>While a tool is active, such as a brush or placing a post, the left button belongs to the tool and the <b>right mouse button</b> turns the view.</li>
      <li><b>Top</b>, <b>Side</b>, <b>Front</b>, <b>Rear</b>, <b>Under</b> and <b>3D</b> jump to that view. <b>F</b> brings you back to it.</li>
      <li><b>Flat</b> shows the car without perspective, for judging lines and sizes. <b>Perspective</b> shows it as your eye sees it.</li>
      <li>The tools on the left of the view: <b>Turn and look</b>, <b>Brush select</b>, <b>Lasso select</b>, <b>Select a connected part</b>, <b>Measure a distance</b>, <b>Measure wall thickness</b>, <b>Hammer</b>, <b>Paint wall thickness</b> and <b>Add a window</b>.</li>
      <li><b>Esc</b> clears a measurement or the selection, then goes back to Turn and look.</li>
    </ul>`,
  },
  {
    id: 'look',
    title: 'Look, Protect outside and Mirror',
    note: 'The buttons on the view change what you see, and how the tools work on the body.',
    words: 'thickness section chassis original compare colour wall protect outside mirror units mm inches',
    related: ['view', 'hollow', 'chassis'],
    body: `<h4>Look</h4>
    <ul class="help-list">
      <li><b>Thickness</b> colours the body by its wall thickness, so thin spots stand out.</li>
      <li><b>Section</b> cuts through the body, so you can see the wall from the inside. Slide the cut along, or <b>Flip</b> it.</li>
      <li><b>Chassis</b> shows your chassis and wheels as a blue ghost inside the body.</li>
      <li><b>Original</b> shows the model as you opened it, to compare with.</li>
    </ul>
    <h4>How the tools work</h4>
    <p><b>Protect outside</b> and <b>Mirror</b> are at the left of the view, with the selection tools. The units are in the bar at the bottom.</p>
    <ul class="help-list">
      <li><b>Protect outside</b>: once the body is hollowed, selecting and smoothing touch only the inside of the wall.</li>
      <li><b>Mirror</b>: what you place or paint on one side goes on the other side too, such as posts, tabs and text.</li>
      <li><b>mm</b> or <b>in</b>: every size in Anvil in millimetres or inches.</li>
    </ul>`,
  },
  {
    id: 'steps',
    title: 'Steps, undo and changing things later',
    note: 'Every tool you use adds a step to the list. Change, switch off or remove any step, and Anvil makes the body again from there.',
    words: 'steps list history recipe undo redo edit change switch off remove name notes search start over restart reset original',
    related: ['saving', 'first-body'],
    body: `<ul class="help-list">
      <li>The <b>Steps</b> list, beside <b>Tool</b> at the right, is the recipe for your body, from <b>Import</b> at the top to the last thing you did.</li>
      <li><b>Click a step</b> to change it: its panel opens with its settings, and <b>Update step</b> makes the body again with the new ones.</li>
      <li>The eye button switches a step <b>off</b> or on, to see the body without it. The cross <b>removes</b> it.</li>
      <li>While you change a step, you can give it your own <b>name</b> and <b>notes</b>. Search the list to find a step.</li>
      <li><b>Undo</b> (Ctrl+Z) and <b>Redo</b> (Ctrl+Y) go back and forward through your changes.</li>
      <li><b>Start over</b>, in the File menu (the three dots), takes the body back to the model as you opened it: every step goes, and the chassis. Undo brings it all back.</li>
    </ul>
    <p class="help-tip"><b>Tip:</b> steps keep their order. Some always go in a set place, such as Rebuild right after the repair steps or Body shaping before Hollow, so the walls are made on the finished shape.</p>`,
  },
  {
    id: 'saving',
    title: 'Projects and saving',
    note: 'Anvil keeps every body you work on by itself, on Home. Save project writes a file with the original model and every step, to keep or move to another computer.',
    words: 'save project anvil file autosave backup data folder move computer home recent continue copy remove',
    related: ['steps', 'opening', 'library'],
    body: `<ul class="help-list">
      <li>Every body you work on is kept on this computer as you work. Anvil opens on <b>Home</b>: choose <b>Open in the workshop</b> under Continue to carry on where you left off, or <b>Open</b> on any of your bodies.</li>
      <li><b>Home</b> in the top bar goes back there; the body you had open stays kept. On Home you can also save a body as a file, make a copy to try something else, or remove it from this computer.</li>
      <li><b>Save project</b> (Ctrl+S) writes an <b>.anvil</b> file. It holds the original model and every step with its settings, so it builds the same anywhere.</li>
      <li>Open an .anvil file with <b>Open</b>, or drop it on the window.</li>
      <li>A project made with a newer Anvil asks you to update, rather than opening it wrong.</li>
      <li>In the desktop app, <b>Help › Show data folder</b> in the window's menu opens where Anvil keeps your bodies, the library and its settings.</li>
    </ul>`,
  },
  {
    id: 'library',
    title: 'The library',
    note: 'Your chassis and parts, kept to pick again for the next body, or to share.',
    words: 'library chassis parts folder share anvilchassis dropbox onedrive club settings',
    related: ['chassis', 'addpart', 'saving'],
    body: `<ul class="help-list">
      <li>Save a chassis under <b>Chassis › Chassis</b> and pick it again for the next body. Sort chassis and parts into folders and sub-folders.</li>
      <li><b>Share</b> a chassis as an <b>.anvilchassis</b> file. It takes the chassis's STL and its parts with it.</li>
      <li>In the desktop app, <b>Settings › Library</b> keeps the library in a folder of your choice: each chassis is an .anvilchassis file and each part an STL. Back it up, sync it with Dropbox or OneDrive, or put files in by hand.</li>
      <li>Add extra folders there, such as a club's shared folder, to see their chassis and parts too.</li>
    </ul>`,
  },
  {
    id: 'final',
    tool: 'final',
    title: 'Final check',
    note: 'One list of everything that matters before you print, each with a button to the tool that fixes it.',
    words: 'final check print ready weight centre of gravity closed solid build sheet variants',
    related: ['export', 'clearance', 'hollow'],
    body: `<ul class="help-list">
      <li>Open it with <b>Final check</b> in the top bar.</li>
      <li>The checks are grouped in <b>Printable</b>, <b>Fit</b>, <b>Windows, glass and lamps</b> and <b>Weight</b>. A group with something to fix or look at opens by itself.</li>
      <li>It covers a closed solid, loose pieces, wall thickness, chassis fit, ground clearance, posts, tabs, steps that could not be done, details such as text, windows, glass, lamps, weight and the centre of weight.</li>
      <li><b>Export STL</b> saves the body, and <b>Export glass</b> the glass, once you have made it.</li>
      <li><b>Skins crossing</b>: where the body's surfaces pass through each other (some slicers print those wrong). <b>Make printable</b> adds a step at the end that joins them into one clean surface, the outside kept.</li>
      <li><b>Trapped hollows</b>: hollows shut inside the wall, which keep resin in. Each gets its size and place, for a small drain hole.</li>
      <li><b>Fits the printer</b>: with your printer set under <b>Printer and file</b>, whether the body fits its bed, and by how much it does not.</li>
      <li>Each row that needs work has a button to the tool that fixes it.</li>
      <li><b>Build sheet</b> makes a page to keep with the print: sizes, material, estimated weight, chassis, the windows with their glass, the lamps with the LEDs you need, and every step with its settings, notes and warnings. Is the glass not made yet, or did the car change? Then Anvil makes it first, and the sheet follows.</li>
      <li><b>Variants…</b> exports other versions of the body in one go, such as at another scale or without the wing.</li>
    </ul>`,
  },
  {
    id: 'export',
    title: 'Export STL',
    note: 'Saves the body as an STL file for your slicer.',
    words: 'export stl download print slicer save file buck parts',
    related: ['final', 'buck', 'lamps'],
    body: `<ul class="help-list">
      <li><b>Export STL</b> in the top bar saves the body, with every step that is switched on.</li>
      <li>Under <b>Final check › Printer and file</b>: <b>STL</b> or <b>3MF</b> (millimetres, and each piece, such as a clip-in tray, its own object), and how it is <b>placed</b>: as modelled, roof down (resin, so it drains) or open side down (FDM), sitting on the bed in the middle.</li>
      <li>Parts that print on their own, such as a split-off wing, an interior tray or the glass of the windows and the lamps, export as their own files from their tools.</li>
      <li>Have a look at <b>Final check</b> first, so nothing is missed.</li>
    </ul>
    <p class="help-tip"><b>Tip:</b> an exported STL has only the shape. Keep the project with <b>Save project</b> if you want to change the body later.</p>`,
  },
] satisfies HelpArticle[];
