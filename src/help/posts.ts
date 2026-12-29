// Help: the Posts menu.
import type { HelpArticle } from './start.ts';
export default [
  {
    id: 'posts',
    tool: 'posts',
    title: 'Posts',
    note: 'Body posts hang from the inside of the body down to the chassis, so you can screw the body on or push it onto brass tube.',
    words: 'post body post mount screw m2 socket brass tube insert fix attach hold down',
    related: ['tabs', 'posteditor', 'chassis', 'hollow'],
    body: `<p>Add posts after <b>Shell › Hollow</b>: they hang from the inside of the wall. If the body is still solid or its walls are too thick, hollow it first. Set up your chassis under <b>Chassis › Chassis</b> before, and the posts stand on its deck. All your posts go into one <b>Posts</b> step in the <b>Steps</b> list.</p>
    <ul class="help-list">
      <li><b>Post type</b>: <b>M2 screw post</b>, <b>Brass tube / insert socket</b>, <b>T-Jet post (1-72 / 2-56 screw)</b> for 1:64, or one of your own. <b>Edit</b> opens the Post editor.</li>
      <li><b>Automatic</b>: each post reaches exactly from the chassis to the body.</li>
      <li><b>Fixed length</b>: longer than needed, with a groove that marks where to cut it at the chassis.</li>
      <li><b>Gap above the chassis deck</b> (with a chassis) leaves room between the posts and the deck. Without a chassis you set <b>Bottom of the posts (height)</b> instead.</li>
      <li><b>Click on the body</b> where a post goes: you can start as soon as the tool opens. The Under and Top views make it easy. With Mirror on, the other side gets one too; a post close to the centre line goes on it. <b>Done placing</b> stops, <b>Place posts</b> starts again.</li>
      <li><b>Generate posts from the chassis</b> puts a post over each of your chassis's mounts: the spots kept with it (a chassis from SlotForge Frame brings its own), and each part marked <b>Body mount</b> under <b>Chassis › Parts on the chassis</b>. When the chassis says how high its mounts are, each post reaches down to the top of its own mount. When you move the chassis, its posts move with it. A post placed by hand close to a mount gets <b>Put it on the mounts</b>.</li>
      <li><b>Placed</b> lists each post, measured behind the front axle (or the nose). The <b>−</b> and <b>+</b> buttons beside <b>Along</b> and <b>Out</b> move it 0.5 mm; its twin on the other side moves with it. A post on a mount moves together with its mount on the chassis. The bin removes one, <b>Remove all</b> removes them all.</li>
      <li><b>A chassis from SlotForge Frame</b> grows a body mount under a post you place by hand (a pair with Mirror on, since Frame's mounts off the centre line come in pairs), and the bin takes a post's mount away with it. The chassis is built again each time. <b>Remove all</b> keeps the mounts. If a mount lands where the plate is open, Frame says the chassis is in separate pieces: move the post until it sits on a rail.</li>
      <li><b>Keep these spots with the chassis</b> stores where the posts are with the chassis, with the height of their mounts. Save the chassis to the library to use them on your next body. To take your posts back to Frame you need not keep them first: <b>Chassis › Save, print or send › Save file for Frame</b> writes them as they are now.</li>
      <li><b>Joint with the body</b>: each post's top follows the inside of the roof and sinks into the wall, so it holds all round. <b>Closest to the outside</b> is how far under the outside it stops (or 40% of the wall, if that is more), so it never shows through. <b>Gussets</b> adds 2 or 4 thin ribs from the post up to the wall, for stiffness on long posts.</li>
    </ul>
    <p>On a hollow body the posts are joined to the wall, so the body is one piece, also when its underside is open. Anvil warns when a post is long and thin, when its hole reaches into the wall, when it stands where a tyre turns, or when two posts run into each other.</p>
    <p>On a body that is one thin skin there is no wall to join to: the posts stay loose pieces, and Anvil says so. Masking tape on the inside keeps its place free: a post that would join there is left out and named. Tape on the outside changes nothing for a post.</p>
    <p>A post needs the roof over it: one that stands in a window is not made. Anvil names it under the list and in <b>Final check</b>, and also a post that stands only partly in a window. Move it with the buttons, or remove it.</p>
    <p>Changing the type or a length rebuilds the posts already placed.</p>
    <p class="help-tip"><b>Tip:</b> if you change the chassis after placing posts, Anvil says so. Choose <b>Follow the chassis</b> to make the posts again for the new chassis.</p>`,
  },
  {
    id: 'tabs',
    tool: 'tabs',
    title: 'Tabs',
    note: 'Tabs on the inside of the side walls hold the body on the chassis: with a screw from below, a hook that snaps under the chassis edge, or for 1:64 AFX chassis a slot the chassis tab snaps into.',
    words: 'tab clip hook screw tab snap mount side wall fix attach hold down afx ho 1:64 1/64 tomy mega g aurora',
    related: ['posts', 'chassis', 'hollow'],
    body: `<p>Tabs hold on to the inside of the side wall, so run <b>Shell › Hollow</b> first. You can use them as well as posts or instead of them. All your tabs go into one <b>Tabs</b> step in the <b>Steps</b> list.</p>
    <ul class="help-list">
      <li><b>Screw tab</b>: a flat tab sticking in from the wall at the height of the posts' bottom (on the chassis deck, with a chassis), with a hole for a screw from below. Set its <b>Width</b>, <b>Reach in from the wall</b>, <b>Thickness</b>, <b>Hole</b> and <b>Ribs above, high</b>.</li>
      <li><b>Clip tab</b>: a tab down the wall with a hook at the bottom that snaps under the edge of the chassis. Flex the body sides to take it off. Set its <b>Width</b>, <b>Height above the hook</b>, <b>Hook depth</b>, <b>Hook height</b> and <b>Gap to the chassis edge</b>.</li>
      <li><b>AFX mount</b>: for 1:64 (HO) AFX-style chassis, which have a tab sticking out on each side. A block on the inside of the wall with a slot the chassis tab snaps into. The slot is closed at the front and back, so the body always sits in the same place, and the lip below it is sloped so it rides over the tab as you push the body down. Set <b>Chassis tab, along the car</b> and <b>Chassis tab, thickness</b> to your chassis, then <b>Tab goes in by</b>, <b>Play round the tab</b>, <b>Lip below the slot</b>, <b>Above the slot</b> and <b>Ends of the slot</b>.</li>
      <li><b>Chassis edge from the centre</b> and <b>Underside of the chassis edge</b> (clips) say where the hook catches. For AFX mounts they are <b>Tip of the chassis tab from the centre</b> and <b>Underside of the chassis tab</b>. With a chassis they are taken from it to start with: measure yours and type over them.</li>
      <li><b>Place screw tabs</b> or <b>Place clips</b>, then click on the side of the body where the tab goes. The Side and Under views make it easy. With Mirror on, the other side gets one too.</li>
      <li><b>Placed</b> lists each tab. The bin removes one, <b>Remove all</b> removes them all.</li>
      <li><b>Rebuild with these sizes</b> makes the placed tabs again, for example after the chassis changed.</li>
    </ul>
    <p>On a hollow body each tab is joined to the wall. Its outer side follows the side wall and stops a little under the outside, so it holds all along and never shows through. The hook, slot or screw hole stays exactly as you set it. Tape and a thin skin work as for posts. Close to the nose or the tail, a tab that would not fit inside the body is left out, and Anvil says so.</p>
    <p>Tabs already placed follow a size you change.</p>
    <p class="help-tip"><b>Tip:</b> Anvil will not put two tabs on top of each other: click a little further along the wall for the next one.</p>`,
  },
  {
    id: 'unpost',
    tool: 'unpost',
    title: 'Remove posts',
    note: 'Takes away screw posts your model came with: click a post and it is gone, with the wall behind it left whole.',
    words: 'remove delete screw post pillar pilar column mount stl came with unwanted own model take off cut away',
    related: ['posts', 'select', 'hollow'],
    body: `<p>Some models come with their own screw posts. If you mount the body another way, take them off here.</p>
    <ol class="help-howto">
      <li>Choose <b>Posts › Remove posts</b>. The Under view shows the posts best.</li>
      <li>Click a post, on its side or its foot. With Mirror on, its twin on the other side goes too.</li>
      <li>Click the next one, or <b>Done</b>.</li>
    </ol>
    <ul class="help-list">
      <li>A post that is a piece of its own in the file is taken out whole.</li>
      <li>A post that is part of the body is cut away up to the inside of the wall round it, with its flare and gussets. Its screw hole is filled where it runs up into the wall. The outside does not change.</li>
      <li><b>Clicked</b> lists your clicks. The arrow puts a post back.</li>
      <li>It becomes a <b>Remove posts</b> step in the <b>Steps</b> list, which you can switch off.</li>
    </ul>
    <p>Posts that are part of the body need a body that is one closed solid. If Anvil says it is not, use <b>Repair › Rebuild</b> or <b>Shell › Hollow</b> first.</p>
    <p class="help-tip"><b>Tip:</b> posts you placed in Anvil come off under <b>Posts › Posts</b>.</p>`,
  },
  {
    id: 'ho',
    title: '1:64 (HO) bodies',
    note: 'Make a body for a 1:64 T-Jet or AFX chassis: scale it to 1:64, set its wheelbase to your chassis, and give it T-Jet posts or AFX mounts.',
    words: 'ho 1:64 1/64 tjet t-jet thunderjet aurora afx tomy mega g super g srt auto world xtraction wheelbase body mount',
    related: ['scale', 'posts', 'tabs', 'chassis'],
    body: `<ol class="help-howto">
      <li>Under <b>Scale › Scale</b>, make it <b>1:64</b>.</li>
      <li>Set up the chassis under <b>Chassis › Chassis</b> and type in your chassis's numbers. Measure your own chassis: they differ between makes and even between batches.</li>
      <li>HO chassis come in only a few wheelbases, so a body often does not match. Under <b>Scale › Scale</b>, choose <b>One way only</b> and <b>Wheelbase</b>, then <b>Match the chassis</b>: the body is stretched or shortened between the arches, and its width and height stay as they are.</li>
      <li>Hollow it under <b>Shell › Hollow</b>.</li>
      <li>Fix it to the chassis the way your chassis expects (below).</li>
    </ol>
    <h4>T-Jet: two screw posts</h4>
    <p>T-Jet bodies have two posts on the centre line, one at the front and one at the rear, and two small screws go up through the chassis into them. Under <b>Posts › Posts</b>, choose the <b>T-Jet post (1-72 / 2-56 screw)</b> type and place a post over each screw hole of your chassis. Print the <b>Fit test piece</b> from the <b>Post editor</b> first, to check your screws bite.</p>
    <h4>AFX: side mounts</h4>
    <p>AFX-style chassis have a tab sticking out on each side, and the body snaps over them. Under <b>Posts › Tabs</b>, choose <b>AFX mount</b>, type in the size of your chassis tab and where it is, and place one on each side over the tabs. With Mirror on, one click places both.</p>
    <p class="help-tip"><b>Tip:</b> at this size every tenth of a millimetre counts. Print one body, try it on your chassis, then change the sizes: the mounts and posts already placed follow.</p>`,
  },
  {
    id: 'posteditor',
    tool: 'posteditor',
    title: 'Post editor',
    note: 'Make your own post type, sized for your screws, brass tube or inserts, and keep it in your library. Print a test piece first to check the fit.',
    words: 'post type custom own size diameter hole screw socket insert tube fit test library',
    related: ['posts', 'library', 'tabs'],
    body: `<ul class="help-list">
      <li><b>Start from</b> copies the sizes of a post type you have, built in or your own.</li>
      <li><b>Name</b> is how it shows under <b>Post type</b> in Posts.</li>
      <li><b>Screw hole</b> or <b>Socket (tube, insert)</b>: a hole for a screw to cut into, or a socket for brass tube or an insert.</li>
      <li><b>Post diameter</b>, <b>Hole diameter</b> (or <b>Socket diameter</b>), <b>Hole depth</b> (screw holes) and <b>Flare at the top</b>.</li>
      <li><b>Fit test piece</b> exports one post under a small square of wall. Print it upside down and try your screw or tube. Set its <b>Wall</b> and <b>Post length</b> first.</li>
      <li><b>Fit range</b> exports five posts on one strip, their holes from 0.2 mm smaller to 0.2 mm larger than set; one notch to five beside each tells them apart (three is as set). Try your screw or tube in each and keep the size that fits best.</li>
      <li><b>Start from</b> also offers common screws and tubes (M1.4, M1.6 and M2 self-tapping screws, 2 and 3 mm brass tube) with starting sizes to try.</li>
      <li><b>Loose post</b> exports a post on its own.</li>
      <li><b>Save to library</b> keeps it. For one of your own: <b>Update in library</b>, <b>Save as new</b> or <b>Delete</b>.</li>
    </ul>
    <p>Each test piece is exported on its own, never with the body.</p>
    <p class="help-tip"><b>Tip:</b> watch the line <b>Post wall round the hole</b>. When it says Thin, the post may split when the screw goes in.</p>
    <details class="help-more"><summary>What happens to posts when I delete a type?</summary><p>Posts already on a body keep their sizes.</p></details>`,
  },
] satisfies HelpArticle[];
