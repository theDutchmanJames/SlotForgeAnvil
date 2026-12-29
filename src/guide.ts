// The guided setup: a body made one step at a time, in the order its parts depend on each other (after SlotForge
// Frame's guided setup). Each step names the tools whose panels it shows; the panels are the ones Free editing
// uses. Guided, not locked: Next never stops you, and any step can be reached from any other. Where you are in
// the guide is kept with the body, outside undo.
//
// This module has no imports, so project.ts can use cleanGuide without a cycle.

export interface GuideStep {
  id: string;
  name: string;
  /** The tools the step shows: the first one on arriving, the others listed under the step at the left. */
  tools: string[];
  opt?: boolean;
  todo: string[];
  tip?: string;
}

/** What the step called Extras offers, as tools of the usual menus. */
export const EXTRA_TOOLS = ['panellines', 'text', 'stamp', 'addshape', 'tube', 'addpart', 'bodyshape', 'featurelayout', 'smooth', 'round', 'raise', 'chop', 'slice', 'cutoff', 'linecut', 'select', 'tape', 'hammer', 'interior'];

export const GUIDE_STEPS: GuideStep[] = [
  {
    id: 'model', name: 'Check the model', tools: ['check', 'fix', 'openings', 'parts', 'eraser', 'rebuild', 'solid', 'reduce', 'scansmooth', 'symmetry'],
    todo: ['Read what kind of model it is and what is wrong with it.', 'If it lists faults, choose <b>Light fix</b>.', 'If it suggests another repair, that tool is under this step at the left.'],
    tip: 'A model with nothing to fix? Go straight on.',
  },
  {
    id: 'orient', name: 'Stand it right', tools: ['orient'],
    todo: ['Look at the car in <b>Side</b>: it stands on its wheels, with the front to the left.', 'If not, use <b>Turn around</b> or <b>Upside down</b>.', 'If it leans, choose <b>Auto</b> under Straighten.'],
  },
  {
    id: 'scale', name: 'Scale', tools: ['scale', 'blueprint'],
    todo: ['Pick the scale the model is in now, and the one you race: <b>1:32</b>, <b>1:24</b> or your own.', 'Choose <b>Scale</b>.'],
    tip: 'Not sure what scale it is in? Choose <b>To a size</b> and type the length you want.',
  },
  {
    id: 'chassis', name: 'Chassis', tools: ['chassis', 'tyres', 'clearance', 'stretch'],
    todo: ['Choose <b>New chassis that fits</b> and type over the numbers to match yours, or <b>Load chassis from Frame</b>.', 'Set your <b>Tyres</b>, under this step at the left.', 'Look at <b>Clearance</b>: red is where the body is in the way.'],
    tip: 'Do this before Hollow. The body then fits your chassis before the wall is made.',
  },
  {
    id: 'arches', name: 'Arches and floor', opt: true, tools: ['arches', 'archflare', 'floor'],
    todo: ['If the wheels need more room, cut the <b>Wheel arches</b> round your tyres.', 'If the tyres stand out past the body, cover them with <b>Arch extensions</b>. Use them after Hollow.', 'If the body hangs too low, cut it at the <b>Floor line</b>.'],
    tip: 'Do the arches and tyres already line up? Skip this step.',
  },
  {
    id: 'hollow', name: 'Hollow', tools: ['hollow', 'paint'],
    todo: ['Choose <b>Master</b> at the top. It makes the body hollow and opens the windows and the wheel arches in one go.', 'Under <b>Printing</b>, choose resin or FDM. Under <b>Wall</b>, set how thick it is.', 'Look at the lines on the car. What is ticked under <b>Openings</b> is cut open.', 'Choose <b>Hollow</b>, and wait for it to finish.'],
    tip: 'Does Anvil say the model has open edges? Use <b>Rebuild</b> in step 1 first. Switch on <b>Thickness</b> above the car to see the wall.',
  },
  {
    id: 'windows', name: 'Windows and glass', opt: true, tools: ['windows', 'lamps', 'buck'],
    todo: ['Anvil looks for the windows and shows them as blue glass. Answer the amber ones.', 'Not right? Click the glass on the car and drag its dots and bars. One missing? Choose <b>Add a window</b>.', 'Then follow the red button at the foot.', 'Want clear lamps or LEDs? Go to <b>Lamps</b>, under this step at the left.', 'Want clear windows? Go to <b>Glass</b>, also at the left.'],
    tip: 'A body you will paint all over needs no windows.',
  },
  {
    id: 'posts', name: 'Posts', tools: ['posts', 'tabs', 'posteditor', 'unpost'],
    todo: ['Pick the post type for your screws.', 'Does the model have posts you do not want? <b>Remove posts</b>, under this step at the left.', 'Click on the car where each post goes. <b>Under</b> shows it best. When you have stopped, <b>Place posts</b> starts again.', 'Does your chassis have mounts for posts? Then <b>Generate posts from the chassis</b> puts one over each.'],
    tip: 'The posts reach from the inside of the body down to the chassis on their own.',
  },
  {
    id: 'extras', name: 'Details and extras', opt: true, tools: ['extras', ...EXTRA_TOOLS],
    todo: ['Add panel lines, a number, a wing or an interior, or skip this step.'],
    tip: 'Each one opens here. Back to the list: <b>All extras</b>, under this step at the left.',
  },
  {
    id: 'final', name: 'Check and export', tools: ['final'],
    todo: ['Look through what Final check found.', 'Fix what needs it: the button beside it takes you to its step.', 'Choose <b>Export STL</b>, and <b>Export glass</b> if you made glass. Open the files in your slicer.'],
  },
];
export const IX = Object.fromEntries(GUIDE_STEPS.map((s, i) => [s.id, i])) as Record<string, number>;
export const LAST = GUIDE_STEPS.length - 1;

/** Where you are: the step, the furthest step reached, the steps finished with Next, the step to return to after a jump back, and the tool last used on each step. */
export interface GuideState {
  on: boolean;
  step: number;
  furthest: number;
  done: string[];
  came: number | null;
  tools: Record<string, string>;
}

/** A model just opened starts at the first step; a body made freely can go anywhere, and starts at `at`. */
export const newGuide = (fresh: boolean, at = 0): GuideState => ({ on: true, step: fresh ? 0 : at, furthest: fresh ? 0 : LAST, done: [], came: null, tools: {} });

// raw: untrusted, read from a file.
export function cleanGuide(raw: any): GuideState | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const int = (v: unknown, dv: number) => (typeof v === 'number' && Number.isInteger(v) ? Math.min(LAST, Math.max(0, v)) : dv);
  const step = int(raw.step, 0), furthest = Math.max(step, int(raw.furthest, step));
  const ids = new Set(Object.keys(IX));
  const done = Array.isArray(raw.done) ? ([...new Set(raw.done.filter((x: unknown) => typeof x === 'string' && ids.has(x)))] as string[]) : [];
  const came = int(raw.came, -1);
  const tools: Record<string, string> = {};
  if (raw.tools && typeof raw.tools === 'object')
    for (const [k, v] of Object.entries(raw.tools)) if (ids.has(k) && typeof v === 'string' && GUIDE_STEPS[IX[k]!]!.tools.includes(v)) tools[k] = v;
  return { on: raw.on !== false, step, furthest, done, came: came > step ? came : null, tools };
}

/** The step whose panels show a tool: -1 for a panel no step has. */
export const stepOfTool = (tool: string) => GUIDE_STEPS.findIndex((s) => s.tools.includes(tool));

/** Moving to step i: by Next (the step you leave is done), Back, a jump or Return. A jump back remembers where you were. */
export function goStep(g: GuideState, i: number, how: 'next' | 'back' | 'jump' | 'return') {
  i = Math.max(0, Math.min(LAST, i));
  if (i === g.step) return g;
  const id = GUIDE_STEPS[g.step]!.id;
  if (how === 'next' && !g.done.includes(id)) g.done.push(id);
  if (how === 'jump' && i < g.step) g.came = Math.max(g.came ?? -1, g.step);
  if (g.came !== null && i >= g.came) g.came = null;
  g.step = i;
  g.furthest = Math.max(g.furthest, i);
  return g;
}

/** Each step's mark from Final check's rows: 'b' something to fix, 'w' something to look at. Steps not reached yet stay unmarked. */
export function guideMarks(rows: { state: string; tool?: string }[], furthest: number) {
  const marks = GUIDE_STEPS.map(() => '' as '' | 'w' | 'b');
  for (const r of rows) {
    if (r.state !== 'bad' && r.state !== 'warn') continue;
    const i = r.tool ? stepOfTool(r.tool) : -1,
      at = i < 0 ? LAST : i;
    if (at > furthest) continue;
    if (r.state === 'bad') marks[at] = 'b';
    else if (!marks[at]) marks[at] = 'w';
  }
  return marks;
}
