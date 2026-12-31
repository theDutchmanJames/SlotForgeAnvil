// SlotForge Anvil: the workspace. One project at a time: the imported car
// model plus the steps taken on it. The shape is rebuilt from the steps in
// the geometry worker, so every step can be changed or switched off later.
import './theme.css';
import './style.css';
import './update-basics.css';
import './update-window.css';
import './update-ui.ts';
import './editor-tools.css';
import { createEditorTools } from './editor-panel.ts';
import { createHelp, topicOfTool } from './help.ts';
import { matchesStep, shapeSteps, stepName } from './editor-operations.ts';
import { applyThemeState, loadTheme, read as readTheme, saveTheme, STORAGE_KEY as THEME_STORAGE_KEY } from './app-theme.ts';
import EngineWorker from './geometry/engine.worker.ts?worker&inline';
import FrameWorker from './geometry/frame.worker.ts?worker&inline';
import type { FrameBuildRequest, FrameBuildResult } from './geometry/frame.worker.ts';
import brandIcon from './assets/slotforge-anvil.svg?inline';
import wordmarkDark from './assets/anvil-dark.svg?inline';
import wordmarkLight from './assets/anvil-light.svg?inline';
import collectionDark from './assets/slotforge-dark.svg?inline';
import collectionLight from './assets/slotforge-light.svg?inline';
import { Viewport } from './viewport.ts';
import { encodeSTL } from './geometry/stl-mesh.ts';
import { encode3MFPacked, placeForPrint, trappedHollows } from './geometry/threemf.ts';
import { AXES, bounds, runCount } from './geometry/engine.ts';
import { bodyKind } from './geometry/repair.ts';
import { hasWall, wallLine } from './finalcheck.ts';
import { partPieces } from './geometry/finish.ts';
import { rayCaster, rayCasterFacing } from './geometry/rays.ts';
import { PIN_DEFAULTS } from './geometry/cutoff.ts';
import { GLUE_DEFAULTS, spreadTabs } from './geometry/gluetabs.ts';
import { TEXT_FONTS, traceText } from './textoutline.ts';
import { INTERIOR_DEFAULTS, interiorPieces } from './geometry/interior.ts';
import { OPTIONAL_STEPS, scaleStepsAfter, variantFactor, variantSteps } from './variants.ts';
import { fitReport, frontRear, suggestChassis } from './geometry/chassis.ts';
import { BLUEPRINT_AXES, bodyTopEdge, carInPicture } from './geometry/blueprintfit.ts';
import { chassisAsk, guideZone, hitWords, roomFile } from './geometry/clearance.ts';
import { flareBlows } from './geometry/arches.ts';
import { fitPart, placePart, printLayout } from './geometry/chassisparts.ts';
import { fileBox, readSTLMesh } from './geometry/stl-mesh.ts';
import { changeLibrary, changeLibraryFolders, diskState, library, libraryFolders, libraryOnDisk, syncLibrary } from './library.ts';
import {
  addFolder,
  listFolders,
  moveToFolder,
  removeFolder,
  renameFolder,
  decodeChassisFile,
  deleteChassis,
  deletePart,
  deleteHollowSet,
  deletePostType,
  encodeChassisFile,
  listChassis,
  listParts,
  listHollowSets,
  listPostTypes,
  readChassisStl,
  readPartStl,
  saveChassis,
  savePart,
  saveHollowSet,
  saveGlassSet,
  listGlassSets,
  deleteGlassSet,
  saveLampSet,
  listLampSets,
  deleteLampSet,
  saveWindowSet,
  listWindowSets,
  deleteWindowSet,
  savePostType,
} from './library-db.ts';
import { FASTENERS, FIT_STEPS, POST_TYPES, checkPostType, fitRangePiece, fitTestPiece, loosePost, looseMade, postTroubles, tyresMatter } from './geometry/posts.ts';
import { TAB_DEFAULTS } from './geometry/mounts.ts';
import { choicesToCarry, inDoubt, movedWindows, stepOutline, toCarry } from './geometry/windowcarry.ts';
import { turnCar, turnWords, turnedPlaces, turnedStep } from './geometry/turncar.ts';
import type { Carried } from './engine-native/lay.ts';
import { CUTTING_STEPS, GLASS_DEFAULTS, readEdge, usualEdge, windowState } from './geometry/windows.ts';
import { mirrorPoint } from './geometry/curve.ts';
import { createWindowsPanel, type WindowsPanelApi } from './windowspanel.ts';
import { bandWords, layoutChoices, masterWindows, newChoices, notForMaster, onceEach, openGuesses, readMaster, cleanChoices, scaleChoices, stepWindows, stepWithMaster, windowPlan, type StepWindow } from './geometry/windowlist.ts';
import { createGlassPanel } from './glasspanel.ts';
import { createLampsPanel } from './lampspanel.ts';
import { followWords, lampsPlace, lampsToCarry, madeCount, movedLamps, scaleLampChoices, shortMark, variantWords } from './geometry/lamplist.ts';
import { chassisAround } from './geometry/lamppage.ts';
import { joinMeshes } from './geometry/topology.ts';
import { touchedFaces } from './geometry/tape.ts';
import {
  DEFAULT_PRINT,
  MATERIALS,
  PRINT_WALLS,
  STEP_NAMES,
  bodyId,
  createHistory,
  decodeProjectFile,
  encodeProjectFile,
  fmtArea,
  fmtLen,
  shortLen,
  fromUnits,
  listLocal,
  loadLocal,
  newId,
  newProject,
  removeLocal,
  restore,
  saveLocal,
  snapshot,
  toUnits,
  touchLocal,
} from './project.ts';
import { renderHome } from './home.ts';
import { GUIDE_STEPS, EXTRA_TOOLS, IX, newGuide, goStep, stepOfTool, guideMarks, type GuideState } from './guide.ts';
import './home.css';
import type { HomeState } from './home.ts';
import { sizeWarnings } from './geometry/printsize.ts';
import type { BodyListing, Blueprint, BlueprintView, Chassis, OrientGuess, Project, Step, StepParams, Units } from './project.ts';
import type { Axis, CurveItem, CutterPlane, PickHit } from './viewport.ts';
import type * as THREE from 'three';
import type { Database } from 'sql.js';
import type { BuildResult, BuildStats, StepOutcome } from './build-sheet.ts';
import type { UpdateUIApi } from './update-ui.ts';
import type { DesktopBridge, SavedFile } from './desktop-bridge.ts';
import type { ThemeKey } from './app-theme.ts';
import type { Variant } from './variants.ts';
import type { ChassisRow, Folder, ItemKind, PartRow, PostType as LibraryPostType } from './library-db.ts';
import type { Mesh, Vec3 } from './geometry/types.ts';
import type { Asked } from './engine-native/link.ts';
import type { LampCut, LampGlassMade, OneSolid, TyreFit, WallSpot, WallSpots, WorkerArgs, WorkerMethod, WorkerResponse } from './geometry/engine-messages.ts';
import type { MeshStats, OrientAngles, OrientParams, ScaleParams, SliceParams } from './geometry/engine.ts';
import type { Arch, Arches, ChassisPostSpot, ChassisStl } from './geometry/chassis.ts';
import type { ChassisPlacement, GlassSet, HollowSet, LampSet as LampSetRow, WindowSizesSet } from './library-db.ts';
import { MASTER_SIZES, isTicked, masterChoices, masterOpened, masterParams, masterPocket, masterSize, masterWeight, sameMeasures, setMasterSize, tickOpening } from './geometry/masterhollow.ts';
import type { MasterChoices, MasterInfo, MasterMeasures, MasterOpenings, MasterParams, MasterSize } from './geometry/masterhollow.ts';
import type { ModelCheck, Opening } from './geometry/repair.ts';
import type { SolidPreview } from './geometry/solid.ts';
import type { SymmetryReport, SymmetrySide } from './geometry/symmetry.ts';
import { glassOpenings } from './geometry/glass.ts';
import type { GlassAsk, GlassAsks, KnownThing, PrintIn } from './geometry/glass.ts';
import type { EngineEdge, EngineWindow, FitAnswer, LampSet, LampsInfo, LampsParams, WindowGlass, WindowSet } from './geometry/trace.ts';
import type { BandMade, CarWindow, LevelEdge, WindowsParams } from './geometry/windows.ts';
import type { Cut, CutGlue, CutGlueTab, CutoffParams, SplitOptions } from './geometry/cutoff.ts';
import type { ChassisAsk, ChassisFile, Clearance, ClearanceHit, MakeRoomParams, TyreOnBody } from './geometry/clearance.ts';
import type { InteriorParams } from './geometry/interior.ts';
import type { MountsParams, MountTab } from './geometry/mounts.ts';
import type { ArrayMesh, PostSpot, PostsParams, PostStand, PostType, TabStand, TyreRoom } from './geometry/posts.ts';
import type { ChassisPart } from './geometry/chassisparts.ts';
import type { HammerBlow, HammerOptions, Dolly } from './geometry/hammer.ts';
import type { FloorParams, HollowDetail, HollowParams, WallStroke } from './geometry/shell.ts';
import type { OpeningChoice, OpeningDepth, SteppedHollowInfo, SteppedHollowParams, SteppedHollowPreview, SteppedTune } from './geometry/shellwall.ts';
import type { ClayHollowInfo, ClayHollowParams } from './geometry/clay.ts';
import type { ShellChassis, ShellHollowInfo, ShellHollowParams } from './geometry/shellhollow/types.ts';
import type { AddPartParams, PartPlace, SmoothParams, SmoothStroke } from './geometry/finish.ts';
import type { TapeSpot } from './geometry/tape.ts';
import type { GuideCutParams, StretchParams } from './geometry/arches.ts';
import type { PanelLineOptions, TextItem } from './geometry/detail.ts';
import type { BendParams, BodyShapeParams } from './geometry/bodyshape.ts';
import type { GlueShape } from './geometry/gluetabs.ts';
import type { DeleteParams } from './geometry/engine.ts';
import type { FillParams } from './geometry/repair.ts';
import type { RebuildParams } from './geometry/rebuild.ts';
import type { SymmetrizeParams } from './geometry/symmetry.ts';
import type { SolidParams } from './geometry/solid.ts';
import type { ScanSmoothParams } from './geometry/denoise.ts';
import { DrawnArea, openingPlaces, partPlaces } from './geometry/drawnarea.ts';
import type { AreaMark } from './geometry/drawnarea.ts';
import type { RaiseParams } from './geometry/raise.ts';
import { checkChop, chopMover } from './geometry/chop.ts';
import type { ChopParams } from './geometry/chop.ts';
import { VIEW_AXES, checkLineCut, cutLine, lineField } from './geometry/linecut.ts';
import type { LineCutParams, LineView } from './geometry/linecut.ts';
import { checkShape, shapeMeshes } from './geometry/addshape.ts';
import type { ShapeKind, ShapeParams } from './geometry/addshape.ts';
import { checkTube, tubeMeshes, tubePath } from './geometry/tube.ts';
import type { TubeParams } from './geometry/tube.ts';
import { STAMP_DEFAULTS, checkStamp, stampItems } from './geometry/stamps.ts';
import type { StampKind, StampParams } from './geometry/stamps.ts';
import { textFrame } from './geometry/detail.ts';
import type { RoundParams, RoundStroke } from './geometry/roundedge.ts';
import type { ReduceOptions } from './geometry/reduce.ts';

const $ = <T extends Element = HTMLElement>(s: string) => document.querySelector(s) as T;
const esc = (s: unknown) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' } as Record<string, string>)[c]!);
const icon = (id: string) => `<svg class="ico"><use href="#i-${id}"/></svg>`;
const round = (v: unknown, d = 3) => Number(Number(v).toFixed(d));
// The largest tyre that fits, to a tenth of a mm: rounded up it would no longer fit.
const downTenth = (v: number) => round(Math.floor(v * 10 + 1e-6) / 10, 1);

// ------------------------------------------------------------ types

/** What a step reports after a build, as the panels and the step list read it (each step's module fills its own). */
interface StepInfo {
  warnings?: string[];
  bodyBottom?: number;
  triangles?: number;
  cell?: number;
  specks?: number;
  removed?: number;
  parts?: number;
  inside?: number;
  closed?: number;
  moved?: number;
  mean?: number;
  most?: number;
  /** Stretch, Anvil 2.0: where most of the length went along the car. */
  mostFrom?: number;
  mostTo?: number;
  creasePoints?: number;
  before?: number;
  after?: number;
  made?: number;
  cut?: number;
  alreadyOpen?: number;
  /** 'exact': cut by the engine as solids (Anvil 2.0). */
  how?: string;
  filled?: number;
  recessed?: number;
  outside?: number;
  rebates?: number;
  thickened?: number;
  glue?: number;
  pins?: number;
  changed?: number;
  collapsed?: number;
  doubled?: number;
  split?: number;
  flipped?: number;
  holes?: number;
  pressed?: number;
  walls?: number;
  oldWall?: number;
  solid?: number;
  added?: number;
  taped?: number;
}
type BuildOutcome = StepOutcome & { info?: StepInfo };
/** The rebuilt shape and its statistics, as the worker sends it (build and previewSteps). */
interface Build extends BuildResult {
  positions: Float32Array;
  indices: Uint32Array;
  twins: Int32Array;
  original: Mesh;
  stats: BuildStats & Omit<MeshStats, 'twins'> & { centre?: Vec3 };
  results: BuildOutcome[];
}
/** What each of the geometry worker's methods answers (WorkerArgs in engine-messages.ts is what each is sent). */
interface EngineAnswers {
  previewSteps: Build;
  load: { guess: OrientGuess | null; triangles: number };
  straighten: OrientAngles;
  stand: { mesh: Mesh; orient: OrientParams; shift: number[] };
  build: Build;
  check: ModelCheck;
  thickness: Float32Array;
  wallSpots: WallSpots;
  arches: Arches;
  tyrefit: TyreFit;
  setChassis: null;
  clearance: Clearance;
  engineQuery: { value: unknown; numbers: Float32Array | null; bytes?: Uint8Array | null } | null;
  glass: GlassAsks[GlassAsk][1];
  findWindows: WindowSet;
  windowAt: { edges: (EngineEdge & Partial<EngineWindow>)[] };
  windowGlass: WindowGlass;
  drape: Vec3[];
  pointsUnder: Vec3[];
  outlinesOff: number[];
  carry: Carried;
  wholeBody: Mesh;
  findLamps: LampSet;
  lampFit: FitAnswer;
  lampGlass: LampGlassMade;
  lampCut: LampCut;
  setAround: null;
  setPart: { triangles: number };
  skins: Int8Array;
  variant: Mesh & { failed: string[]; lamps: Parameters<typeof variantWords>[0] };
  grooves: { faces: Uint8Array; count: number };
  symmetry: SymmetryReport;
  solid: SolidPreview;
  openings: Opening[];
  hollowPreview: SteppedHollowPreview;
  masterOpenings: MasterOpenings | null;
  engineInfo: EngineInfo;
  oneSolid: OneSolid;
  solidMesh: Mesh;
}
/** The native engine (Anvil 2.0), as Settings shows it. */
type EngineInfo = { running: false; why: string } | { running: true; version: string; manifold: string; cores: number; peakMemory: number };
/** A job sent to the worker, waiting for its answer. */
interface Job {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  method: WorkerMethod;
  /** Its place on the progress bar. */
  work: number;
}

/** A chassis post spot, kept with the chassis: along from the front axle, out from the centre. */
/** The chassis as the panels read it: with the post spots kept on it. */
type BodyChassis = Chassis;
/** A post type to choose: the ready-made ones (builtin) and your own from the library. */
type PostChoice = PostType & { id: string; builtin?: boolean };
/** The post editor's draft. */
type PostDraft = { id: string | null; name: string; kind: PostType['kind']; outer: number; hole: number; depth: number; fillet?: number };
/** The Measure panel: the picked points, and the wall measured. */
type Measure = PickHit[] & { wall?: number; wallMiss?: boolean; along?: { length: number; straight: number }; thin?: number };
/** A drag on the car with the left mouse button: where it started, the lasso's points, and what the tool collected. */
interface Drag {
  x: number;
  y: number;
  mode: string;
  points: [number, number][];
  moved: boolean;
  /** Where the mouse was at the last event, and the square eraser's corners there. */
  last?: { clientX: number; clientY: number };
  square?: [number, number][];
  strokes?: (SmoothStroke & { wall?: number })[];
  blows?: HammerBlow[];
  /** Soft move: where the drag took hold of the body, and how far it has carried it. */
  moveAt?: Vec3;
  moveBy?: Vec3;
  /** A straight crease: where the press began, on screen. */
  lineFrom?: { x: number; y: number };
  /** Blueprint's pull, dragged: the offset so far. */
  pullDrag?: boolean;
  pullBy?: Vec3;
  dollies?: Dolly[];
  spots?: TapeSpot[];
  peel?: boolean;
}
/** A step's settings as the step list reads them (stepLine): the fields of every step type; each step has some. */
interface StepLineParams {
  joint?: string;
  pins?: number;
  where?: string;
  widen?: string;
  front: string;
  up: string;
  turn?: number;
  tilt?: number;
  lean?: number | string;
  mirror?: boolean;
  factor: number;
  along?: string | null;
  axis: string;
  at: number;
  keep: string;
  cap?: boolean;
  split?: object | null;
  cuts: Cut[];
  open?: boolean;
  label?: string;
  parts?: number;
  faces?: number[] | null;
  marks?: AreaMark[];
  openings?: unknown[];
  patch?: string;
  mode: string;
  blend: number;
  wall: number;
  top: number;
  strokes: unknown[];
  clean?: boolean;
  blows: unknown[];
  dollies?: unknown[];
  amount: number;
  which?: string[];
  tabs: MountTab[];
  r: number;
  strength: number;
  protect?: boolean;
  name: string;
  join?: boolean;
  place?: PartPlace;
  windows: CarWindow[];
  posts: PostSpot[];
  type?: { name?: string };
  length: number;
  lamps: unknown[];
  z: number;
  driver?: boolean;
  mount?: string;
  depth: number;
  texts: BodyText[];
  cell: number;
  bottom?: number | null;
  loops: number[];
  tolerance: number;
  edges?: boolean;
  rim?: number;
  target: number;
}
/** A button's action (data-act): its data-v, when it has one. Bivariant, so each action can say what its value is. */
type Action = { act(v?: string | boolean): void }['act'];
/** An Add part step's settings, as the panel reads them. */
type PartParams = AddPartParams & { name: string; place: PartPlace };
/** A text on the body, with what the Text panel shows of it. */
type BodyText = TextItem & { label: string; font: string; height: number };
/** Glue tabs of a slice or a split, as the panel works on them. */
type Glue = Partial<GlueShape> & { on?: string; count?: number; tabs: CutGlueTab[] };
/** What a Slice or a Cut off is about to do: the triangles that go and what share of the body that is, the glue tabs, and what is wrong. */
type CutView = { faces: Uint8Array | null; share: number; pieces: { positions: Float32Array; indices: number[] }[]; warnings: string[]; error: string | null };
/** The results the worker works out on request (see lookup). */
type LookupName = 'arches' | 'check' | 'openings' | 'thickness' | 'wallSpots' | 'skins' | 'solid' | 'symmetry' | 'oneSolid';
/** One of them: the build it is for, the value, and whether it is on its way. */
interface Lookup<T> {
  token: number;
  value: T | null;
  busy: boolean;
  /** The build it failed on. */
  failed?: number;
  /** It did not fail: it was stopped. */
  stopped?: boolean;
}
/** A step's settings as the panels build them: an object of that step type's params. */
type ParamsOf = object;

interface ScaleUi {
  /** With a Hollow step: scale the wall along with the body (the new step goes after Hollow) instead of keeping its thickness. */
  withWall?: boolean;
  mode: string;
  from: number | null;
  to: number;
  factor: number;
  length: number | null;
  dim: number;
  byReal: boolean;
  real: (number | null)[];
  realAt: number;
  wheelbase: number | null;
  oneDim: number;
  oneTo: number | null;
  editingId?: string | null;
  back?: string | null;
}
type SliceUi = {
  axis: string;
  at: number | null;
  keep: string;
  tilt: number;
  lean: string;
  cap: boolean;
  gap?: number;
  pivot?: number | null;
  glue?: Glue | null;
  editingId?: string | null;
  /** Anvil 2.0: how the two pieces join (both kept), and its sizes. */
  joint?: 'plain' | 'tabs' | 'lap' | 'pins';
  lapDepth?: number;
  clearance?: number;
  pins?: number;
  pinDiameter?: number;
  pinLength?: number;
  /** Best place to slice: what the engine found, for this build and direction. */
  best?: { key: string; list: { at: number; area: number; rings: number }[]; lo: number; hi: number; error?: string } | null;
};
type CutoffUi = {
  cuts: Cut[];
  active: number;
  mirror: boolean;
  open: boolean;
  mode: 'translate' | 'rotate' | 'scale';
  editingId: string | null;
  split?: SplitOptions | null;
  splitLast?: SplitOptions | null;
};
/** The library tree: a folder being made or renamed. */
interface LibEdit {
  mode: 'new' | 'rename';
  kind: string;
  root: string;
  path: string;
}
type FixOpts = Record<string, unknown>;
type HollowKind = 'master' | 'stepped' | 'clay' | 'shell' | 'field' | 'scan' | 'classic';
/** The Shell Hollow's panel: the wall. */
type ShellUi = { for: string | null; wall: number };
type WrapUi = { for: string | null; wall: number; detail: 'normal' | 'fine'; thin: 'model' | 'thicken'; shell: 'auto' | 'wrap' | 'scan' };
/** The Scan Hollow's panel. */
type ScanHollowUi = { for: string | null; wall: number; detail: 'normal' | 'fine'; closeThin?: boolean };
/** What the Scan Hollow (in the engine) reports. */
interface ScanInfo {
  method: 'scan';
  outerFaces: number;
  innerFaces: number;
  crumbs: number;
  loose?: number[];
  wheels?: { wheel: string; cleared: number; touches: number }[];
  times: Record<string, number>;
}
/** What the Wrap Hollow (all in the engine) reports. */
interface WrapInfo {
  method: 'field';
  /** Separate parts that sat within half a millimetre of the body, joined to it. */
  joinedParts?: number;
  /** Masking tape could not be kept (the model or the result is not one closed solid): why. */
  tapeSkipped?: string;
  /** 'scan': the model was already a thin open shell, built the Scan Hollow's way. */
  builtAs?: 'scan';
  /** How much of the model (by area) is sheet thinner than 0.6 of the wall. */
  thinShare?: number;
  /** Built the Scan way: the loose bits left out (volumes). */
  loose?: number[];
  outerFaces: number;
  leftOut: number;
  openings: { kind: string; length: number; at: [number, number, number]; size: [number, number, number] }[];
  dropped: { volume: number; at: [number, number, number] }[];
  wheels?: { wheel: string; cleared: number; touches: number }[];
  times: Record<string, number>;
}
/** The Clay Hollow's usual clay size (mm across), as in clay.ts. */
const CLAY_USUAL = 6;
/** The Clay Hollow's panel: the wall, the clay's size, the detail. */
type ClayUi = { for: string | null; wall: number; clay: number; detail: HollowDetail; smooth: number; arches: boolean };
type HollowUi = { for: string | null; wall: number; lighten: boolean; top: number; clean: boolean; detail: HollowDetail; smooth: number };
/** The stepped Hollow's panel: which of its four steps is open, the wall, the choices per opening, and the preview. */
type SteppedUi = {
  for: string | null;
  stage: 'outside' | 'openings' | 'wall' | 'check';
  wall: number;
  choices: Record<string, OpeningChoice>;
  showGoes: boolean;
  preview: SteppedHollowPreview | null;
  key: string | null;
  busy: boolean;
  error: string | null;
  /** Fine-tuning (each left out: as usual). */
  tune: SteppedTune;
  /** Which Hollow a new step uses: the stepped one (unless set), the clay one, the shell one or the classic one. */
  kind?: HollowKind;
};
type FloorUi = { mode: string; at: number | null; blend: number; editingId: string | null; rake?: boolean; atRear?: number | null; lip?: number; keepLip?: boolean; openTo?: number | null };
type PaintUi = { dir: string; wall: number | null; radius: number | null };
/** Reduce's settings: keep a share (keep, %) or a triangle count (count); sharp edges kept from an angle. */
type ReduceUi = { keep: number; tolerance: number | null; count?: number | null; sharp?: boolean; angle?: number };
type ScanUi = { strength: number; tolerance: number; rim: number; edges: boolean };
type SolidUi = { flat: boolean; bottom: number };
type SymUi = { keep: SymmetrySide; at: number; turn: number; tilt: number };
/** Rebuild's settings in the panel (Anvil 2.0: engine/src/rebuild.cpp reads all of them). */
type RebuildUi = { detail: string; cell: number | null; gap: number; thin: number | null; snap: boolean; triangles: string; smooth: number; drop: number | null };
type HammerUi = { mode: string; side: string; radius: number; force: number; curve?: boolean; crease?: 'ridge' | 'groove'; straight?: boolean; lock?: 'free' | 'up' | 'across' };
type StretchUi = { length: number; width: number; where: 'plain' | 'even'; widen: 'whole' | 'middle' | 'wings' };
type ArchUi = { front: boolean; rear: boolean; gap: number; flare: number; head: number };
/** Arch extensions, Anvil 2.0: joined to the body along the real edge of each arch. */
type FlareStyle = 'bubble' | 'forest' | 'tarmac' | 'rivet' | 'rsr' | 'blister' | 'box';
type FlareSet = { on: boolean; cover: number | null; out: number; band: number; left: number; slide: number; lift: number };
type FlareUi = { stepId: string | null; style: FlareStyle; front: FlareSet; rear: FlareSet; foot: number; shoulder: number; thick: number; apart: boolean; open: boolean; clear: boolean; tyres: boolean };
type PostsUi = { type: string; fixed: boolean; length: number; float: number; base: number | null | undefined; keep?: number; gussets?: number };
type LinesUi = { depth: number; radius: number; min: number; onlySel: boolean; profile: 'v' | 'u'; width: number; shortest: number };
type TextUi = { value: string; font: string; height: number; depth: number; mode: string; angle: number };
/** Text and Detail stamps, Anvil 2.0: the letters' edges. */
type EdgeUi = { edges: 'sharp' | 'chamfer' | 'round'; edgeSize: number };
type TabSizes = typeof TAB_DEFAULTS;
type TabsUi = { kind: keyof TabSizes; screw: TabSizes['screw']; clip: TabSizes['clip']; afx: TabSizes['afx']; edge: number | null | undefined; catchZ: number | null | undefined };
type SmoothUi = { radius: number; strength: number; keepEdges: boolean };
type TapeUi = { mode: string; radius: number };
type InteriorUi = InteriorParams & { x0: number; x1: number; byArches?: boolean };

/** Everything the workspace shows and is in the middle of, besides the project. */
interface Ui {
  menu: string | null;
  panel: string;
  editStep: string | null;
  side: 'tool' | 'steps';
  libShut: Set<string>;
  libEdit: LibEdit | null;
  libMove: string | null;
  pointer: string;
  look: { section: boolean; original: boolean; thickness?: boolean; chassis?: boolean } & Record<string, boolean | undefined>;
  section: { axis: 'x' | 'y' | 'z'; at: number; flip: boolean };
  brush: number;
  frontOnly: Record<string, boolean>;
  /** The Eraser takes the inside of the wall along, and how thick that wall may be (mm). */
  eraseWall?: boolean;
  eraseWallMax?: number;
  /** Connected select: stop at edges sharper than this many degrees (one panel), or 0 for the whole part. */
  panelAngle: number;
  /** Anvil 2.0: Connected also stops at shut lines (the rolling ball's grooves). */
  shutLines?: boolean;
  raise?: { out: boolean; by: number; soft: number };
  /** Chop top: the settings being tried, for a new step (editingId null) or the one being changed. */
  chop?: ChopParams & { editingId: string | null; keepRake?: boolean; /** The step as these were read from it. */ was?: string; /** Set on a body with another Chop still in or out: set again on the right one. */ early?: boolean };
  /** "Chop again" was pressed: the panel is on a second Chop, not on the one that is there. */
  chopAgain?: boolean;
  linecut?: LineCutParams & { editingId: string | null; drawing: boolean };
  shape?: ShapeParams & { editingId: string | null; placed: boolean };
  tube?: TubeParams & { editingId: string | null; drawing: boolean };
  stamp?: StampParams & { editingId: string | null; placed: boolean } & Partial<EdgeUi>;
  round?: { radius: number; size: number; angle: number; profile?: 'round' | 'chamfer'; editingId?: string | null };
  perspective: boolean;
  lastView: string;
  scale: ScaleUi;
  slice: SliceUi;
  cutoff: CutoffUi;
  measure: Measure;
  saved: string;
  busy: boolean;
  partsDrop?: Set<number> | null;
  closeLoops?: Set<number>;
  interior?: InteriorUi | null;
  interiorFor?: string | null;
  interiorTouched?: boolean | null;
  tabs?: TabsUi | null;
  tabsFor?: string | null;
  sym?: SymUi | null;
  symFor?: string | null;
  /** Orient's Auto: level the line the car rests on, or keep the file's pitch. */
  orientLevel?: 'resting' | 'keep';
  plines?: LinesUi | null;
  textEdges?: EdgeUi;
  plinesFor?: string | null;
  text?: TextUi | null;
  solid?: SolidUi | null;
  solidFor?: string | null;
  fixOpts?: FixOpts | null;
  fixFor?: string | null;
  fillMode?: string;
  fillDensity?: string;
  rebuild?: RebuildUi;
  rebuildFor?: string | null;
  scan?: ScanUi;
  scanFor?: string | null;
  reduce?: ReduceUi;
  reduceFor?: string | null;
  floor?: FloorUi;
  hollow?: HollowUi | null;
  stepped?: SteppedUi | null;
  clay?: ClayUi | null;
  shell?: ShellUi | null;
  wrap?: WrapUi | null;
  scanHollow?: ScanHollowUi | null;
  master?: MasterUi | null;
  paint?: PaintUi;
  hammerOpts?: HammerUi;
  stretch?: StretchUi;
  /** Fit to my chassis: how the wheelbase and the width are made to fit. */
  fit?: { wb: 'stretch' | 'scale' | 'leave'; widen: 'wings' | 'whole' | 'middle' | 'leave' };
  stretchFor?: string | null;
  archOpts?: ArchUi;
  flareOpts?: FlareUi;
  posts?: PostsUi;
  postsFor?: string | null;
  postDraft?: PostDraft | null;
  postTest?: { wall: number; length: number } & Record<string, number>;
  varBusy?: boolean;
  smooth?: SmoothUi;
  tape?: TapeUi;
  cutPainted?: boolean;
}

// ------------------------------------------------------------ state

let project: Project | null = null; // { name, units, mirror, source: { fileName, bytes }, steps }
let result: Build | null = null; // the rebuilt shape and its statistics
let selection: Uint8Array | null = null; // Uint8Array, one flag per triangle
let selectedCount = 0;
let sourceTriangles = 0;
const history = createHistory();
const ui: Ui = {
  menu: 'scale',
  panel: 'home', // home | orient | scale | slice | select | measure | stepinfo
  editStep: null,
  side: 'tool',
  // The library's folder tree: folders shut, a folder being named, a row being moved.
  libShut: new Set(),
  libEdit: null,
  libMove: null,
  pointer: 'look', // look | brush | lasso | connected | distance | wall
  look: { section: false, original: false },
  // Keep the far half, so the side view looks into the cut.
  section: { axis: 'y', at: 0, flip: true },
  brush: 4,
  // The brush goes through both skins of a shell; the lasso only takes what faces you.
  frontOnly: { brush: false, lasso: true, connected: true },
  panelAngle: 0,
  perspective: false,
  lastView: '3d',
  scale: { mode: 'from', from: null, to: 24, factor: 1, length: null, dim: 0, byReal: false, real: [null, null, null, null], realAt: 32, wheelbase: null, oneDim: 0, oneTo: null },
  slice: { axis: 'z', at: null, keep: 'above', tilt: 0, lean: 'x', cap: true },
  cutoff: { cuts: [], active: 0, mirror: false, open: false, mode: 'translate', editingId: null },
  measure: [],
  saved: 'none',
  busy: false,
};

// ------------------------------------------------------------ layout

// SlotForge family brand: the app icon beside the wordmark, the slogan under it,
// and the SlotForge App Collection mark at the end of the status bar.
export const BRAND_SLOGAN = 'HAMMERED INTO SHAPE';
// The desktop app has Settings → Updates (the SlotForge update check, as in Foundry).
const desktopUpdates = Boolean((globalThis as { slotforgeDesktop?: DesktopBridge }).slotforgeDesktop?.updateCheck);
const footBrand = `<span class="sf-footer-brand"><img class="wm-dark" src="${collectionDark}" width="621" height="90" alt="SlotForge App Collection"><img class="wm-light" src="${collectionLight}" width="621" height="90" alt="SlotForge App Collection"></span>`;

$('#app').innerHTML = `
<header class="pb">
  <div class="brand" role="img" aria-label="SlotForge Anvil"><img class="brand-icon" src="${brandIcon}" width="42" height="42" alt=""><span class="brand-copy"><span class="brand-wordmark"><img class="wm-dark" src="${wordmarkDark}" width="408" height="87" alt=""><img class="wm-light" src="${wordmarkLight}" width="408" height="87" alt=""></span><small>${BRAND_SLOGAN}</small></span></div><span class="vline"></span>
  <div class="who"><input class="name" id="name" spellcheck="false" placeholder="Body name" disabled><span class="note" id="note">No model open</span></div>
  <nav class="menus" id="menus" aria-label="Menus"></nav>
  <div class="end">
    <button class="btn ghost sm" data-act="home" title="Back to Home: your bodies, and a new one. This body stays kept on this device">${icon('home')}Home</button>
    <span class="vline"></span>
    <button class="btn icon ghost" data-act="undo" title="Undo (Ctrl+Z)">${icon('undo')}</button>
    <button class="btn icon ghost" data-act="redo" title="Redo (Ctrl+Y)">${icon('redo')}</button>
    <button class="btn ghost sm vbtn" data-act="final" id="verdict" title="Everything checked before you print">${icon('final')}Final check</button>
    <button class="btn ghost sm help-btn" data-act="help" title="Help &amp; Guides (F1 for the tool in use)"><span class="help-q">?</span>Help</button>
    <button class="btn primary" data-act="export" title="Export the body as an STL">${icon('export')}Export STL</button>
    <div class="filemenu">
      <button class="btn icon ghost" data-act="filemenu" title="File: open, save, settings, light or dark" aria-haspopup="menu" aria-expanded="false">${icon('more')}</button>
      <div class="popmenu" id="filemenu" role="menu" hidden>
        <button role="menuitem" data-act="open">${icon('open')}Open…<kbd>Ctrl+O</kbd></button>
        <button role="menuitem" data-act="save">${icon('save')}Save project…<kbd>Ctrl+S</kbd></button>
        <button role="menuitem" data-act="startover" title="Back to the model as you opened it: every step goes. Undo brings them back">${icon('undo')}Start over…</button>
        <button role="menuitem" data-act="settings"${desktopUpdates ? '' : ' hidden'}>${icon('settings')}Settings</button>
        <div class="popsep"></div>
        <div class="poprow"><span>Theme</span><div class="tone-switch" role="group" aria-label="Theme"><button type="button" data-act="theme-light" aria-pressed="false" title="Light theme">☼<span>Light</span></button><button type="button" data-act="theme-dark" aria-pressed="true" title="Dark theme">☾<span>Dark</span></button></div></div>
      </div>
    </div>
  </div>
</header>
<nav class="tools" id="tools"><span class="modes" id="modes"></span><div class="stages" id="stages" aria-label="Your body, stage by stage"></div><span class="vline"></span><div class="sub" id="sub"></div></nav>
<div class="ws">
  <nav class="guidelist" id="guide" aria-label="Guided setup steps" hidden></nav>
  <div class="view" id="view">
    <div class="float views" id="views"></div>
    <div class="float looks" id="looks"></div>
    <div class="strip" id="strip"></div>
    <div class="float toolchip" id="toolchip" hidden></div>
    <div class="float selbar" id="selbar" hidden></div>
    <svg class="lasso" id="lasso"><polyline points=""/></svg>
    <div class="float sectionbar" id="sectionbar" hidden></div>
    <div class="float busy-bar" id="busy" hidden role="progressbar" aria-label="Anvil is working"><div class="busy-text"><span id="busy-label">Working…</span><span id="busy-time"></span></div><div class="busy-row"><div class="busy-track"><div class="busy-fill" id="busy-fill"></div></div><button class="btn sm ghost busy-stop" data-act="stop-work" title="Stop this work. The body goes back to how it was before it">Stop</button></div></div>
    <div class="float legend" id="legend" hidden></div>
    <div class="float fitbar" id="fitbar" hidden></div>
  </div>
  <aside class="side" id="side">
    <div class="sidetabs" role="tablist"><button role="tab" data-act="side" data-v="tool" id="tab-tool">Tool</button><button role="tab" data-act="side" data-v="steps" id="tab-steps">Steps <span class="c" id="stepcount"></span></button></div>
    <div class="panel" id="panel"></div>
    <div class="stepsbox" hidden><input class="editor-search" data-editor="search" type="search" aria-label="Search steps" placeholder="Search steps and notes"><div class="steps" id="steps"></div><div class="hint steps-hint">Click a step to change it in Tool. The eye switches a step off without removing it.</div></div>
    <div class="gfoot" id="gfoot" hidden></div>
  </aside>
</div>
<main id="home" hidden></main>
<footer class="status" id="status"></footer>`;

const viewport = new Viewport($('#view'));
// For the app checks only: where a point of the car is on screen (page pixels). Reads nothing else.
(window as unknown as { __anvilScreenOf?: (p: Vec3) => { x: number; y: number; behind: boolean } }).__anvilScreenOf = (p) => viewport.screenOf(p);
(window as unknown as { __anvilPick?: (x: number, y: number) => number[] | null }).__anvilPick = (x, y) => viewport.pick({ clientX: x, clientY: y })?.point.toArray() ?? null;
// (and the steps as they stand, as text, and the line being drawn: read only)
(window as unknown as { __anvilSteps?: () => string }).__anvilSteps = () => JSON.stringify({ steps: project?.steps ?? [], drawing: ui.linecut?.points ?? null });
(window as unknown as { __anvilGlass?: () => string }).__anvilGlass = () => JSON.stringify(glassPanel.state());
// Body shaping, Feature layout, step names and notes, and the build sheet.
// Feature layout's onto the surface: the built body's facing ray caster, made once per build.
let surfaceCastFor: { token: number; cast: ((o: number[], d: number[]) => { t: number; n: number[] } | null) | null } = { token: -1, cast: null };
const editor = createEditorTools({
  project: () => project,
  result: () => result,
  surfaceCast: () => {
    if (!result) return null;
    if (surfaceCastFor.token !== buildToken) {
      const c = rayCasterFacing(result.positions, result.indices);
      surfaceCastFor = { token: buildToken, cast: (o, d) => c(o, d) };
    }
    return surfaceCastFor.cast;
  },
  editing: () => project?.steps.find((s) => s.id === ui.editStep),
  busy: () => ui.busy,
  commit,
  render: () => renderAll(),
  renderSteps: () => renderSteps(),
  selectStep: (id) => (ui.editStep = id),
  head: (title, text) => head(title, text),
  S: (...a) => S(...a),
  about: (...a) => about(...a),
  icon,
  async ready(what) {
    if (!(await carReady(what))) throw Error(notMade(what));
  },
  windowsArranged: (was, now) => winPanel.take((list) => layoutChoices(list, was as never, now as never)),
  preview: (steps) => call('previewSteps', { steps }),
  showPreview: (r) => viewport.setModel(r as Build),
  restoreView: () => result && showResult(result),
  glass: () => glassPanel.sheetMade(),
  download: (html) => download(fileName('stl').replace(/\.stl$/, ' build sheet.html'), html, 'text/html'),
  error: (message) => toast(message, 'bad'),
});

// ------------------------------------------------------------ geometry worker

let worker: Worker | null = null,
  jobId = 0,
  loaded = false,
  buildToken = 0;
const jobs = new Map<number, Job>();
const QUIET = new Set<WorkerMethod>(['glass', 'lampFit', 'lampGlass', 'lampCut', 'setAround', 'windowGlass']);
function call<M extends WorkerMethod>(method: M, args?: WorkerArgs[M]): Promise<EngineAnswers[M]> {
  if (!worker) {
    worker = new EngineWorker();
    stoppedAs.clear();
    worker.onmessage = ({ data }: MessageEvent<WorkerResponse | { engineClosed: string } | { late: Asked | null }>) => {
      // The engine stopped on its own: this worker (and its caches, which may hold
      // the failures) goes; the next job starts a new worker with a new engine.
      if ('engineClosed' in data) return engineStopped(data.engineClosed);
      if ('late' in data) return engineLate(data.late);
      const job = jobs.get(data.id);
      if (!job) return;
      if (data.progress) {
        if (data.progress.label) lastWorkLabel = data.progress.label;
        return work.update(job.work, data.progress.done, data.progress.label || undefined);
      }
      jobs.delete(data.id);
      work.end(job.work);
      if (data.error) job.reject(Error(data.error));
      else job.resolve(data.value);
    };
    connectEngine(worker);
    worker.onerror = (e) => {
      for (const job of jobs.values()) job.reject(Error(e.message || 'The geometry worker stopped. Try again.')), work.end(job.work);
      jobs.clear();
      worker!.terminate();
      worker = null;
      loaded = false;
    };
  }
  return new Promise<EngineAnswers[M]>((resolve, reject) => {
    const id = ++jobId;
    // (The Glass and Lamps panels show their own progress, and leave the view free.)
    jobs.set(id, { method, resolve: resolve as (value: unknown) => void, reject, work: QUIET.has(method) ? 0 : work.start(WORK_LABEL[method] ?? 'Working') });
    worker!.postMessage({ id, method, args });
  });
}

// Something asked about the built body (its windows). After Stop, or when the engine stopped, the new worker
// has no body yet: it is built again first.
async function onBody<M extends WorkerMethod>(method: M, args?: WorkerArgs[M]): Promise<EngineAnswers[M]> {
  if (building) await building;
  else if (!loaded && project && result) await rebuild();
  return call(method, args);
}

// The native engine (Anvil 2.0, engine/): in the desktop app each geometry
// worker gets a message port to its own engine program, which stops with it.
// The token keeps a port meant for a worker that has since been stopped away
// from the next one.
let engineToken = 0;
function connectEngine(w: Worker) {
  const connect = (globalThis as { slotforgeDesktop?: DesktopBridge }).slotforgeDesktop?.engineConnect;
  if (!connect) return w.postMessage({ noEngine: 'Anvil\'s engine is not part of this copy. Reinstall Anvil.' });
  const token = ++engineToken;
  const take = (e: MessageEvent) => {
    if (e.source !== window || e.data?.slotforgeEnginePort !== token || !e.ports[0]) return;
    removeEventListener('message', take);
    if (w === worker) w.postMessage({ enginePort: e.ports[0] }, [e.ports[0]]);
    else e.ports[0].close();
  };
  addEventListener('message', take);
  connect(token);
}

function engineStopped(why: string) {
  const w = worker;
  if (!w) return;
  for (const job of jobs.values()) job.reject(Error(`${ENGINE_STOPPED} (${why}). Building again starts it anew.`)), work.end(job.work);
  jobs.clear();
  w.terminate();
  worker = null;
  loaded = false;
  engineLate(null);
  toast("Anvil's engine stopped. It starts again with the next build.", 'bad');
}

// Stop: the jobs that run end at once, and nothing else: the engine, the body in it and the steps
// that are built stay. The change that started a build is taken back, and the body shown stays the
// last one built, with what is selected on it. Until the tool comes to a place where it can stop the
// engine goes on with it (engineLate): Stop pressed again then ends the engine, and a new one starts.
const STOPPED = 'Stopped.';
const ENGINE_STOPPED = "Anvil's engine stopped";
/** The work ended before there was an answer: Stop, or the engine stopped by itself, on this or on something before it. */
const cutShort = (e: unknown) => (e as Error).message === STOPPED || (e as Error).message.startsWith(ENGINE_STOPPED);
// Jobs whose own panel shows that they were stopped.
const STOPPABLE = new Set<WorkerMethod>(['glass', 'findWindows', 'findLamps', 'clearance', 'tyrefit']);
/** Stops the running jobs of these kinds, and nothing else: Anvil itself has no use for them any more. Each fails at once with STOPPED. */
function stopJobs(...methods: WorkerMethod[]) {
  for (const [id, job] of jobs) if (methods.includes(job.method)) stoppedAs.set(id, { method: job.method, pressed: false }), worker?.postMessage({ stop: id });
}
// How to take back the change whose build is running (a change: undo it;
// Undo: redo it; Redo: undo it), so Stop can put the body back as it was.
let takeBackBuild: 'undo' | 'redo' | null = null;
// What the worker last said it was doing ("Step 3 of 4: Hollow: …").
let lastWorkLabel = '';
// What the engine still works on after Stop, on the bar: null when it is free.
let lateWork: number | null = null,
  lateName = '',
  lateOn: Asked | null = null;
// The jobs that were stopped, by their number. pressed: the user did it; else Anvil itself went on to something newer,
// and then nobody is told to press Stop "again".
const stoppedAs = new Map<number, { method: WorkerMethod; pressed: boolean }>();
const latePressed = () => !!lateOn && stoppedAs.get(lateOn.job)?.pressed !== false;
function engineLate(late: Asked | null) {
  if (lateWork !== null) work.end(lateWork), (lateWork = null);
  lateOn = late;
  if (!late) return;
  const step = late.op === 'step' && (STEP_NAMES[late.name] ?? late.name), name = step || (WORK_LABEL[stoppedAs.get(late.job)?.method as WorkerMethod] ?? 'This question');
  lateName = step || 'the last question';
  lateWork = work.start(latePressed() ? `${name}: cannot stop yet, and what you do next waits. Press Stop again to end the engine` : `${name}: this has to end first. What you do next waits for it`);
}
function stopWork() {
  if (!worker || (!jobs.size && lateWork === null)) return;
  const again = lateWork !== null && latePressed(), midBuild = ui.busy, quiet = [...jobs.values()].every((job) => STOPPABLE.has(job.method));
  const takeBack = ui.busy ? takeBackBuild : null;
  // Stopped while a body opens, nothing built yet: the step it was on is
  // switched off (undo switches it on again), so the rest of the body opens.
  let off: Step | undefined;
  if (ui.busy && !result && project) {
    const on = project.steps.filter((x) => x.enabled);
    const m = /^Step (\d+) of \d+/.exec(lastWorkLabel);
    off = m ? on[Number(m[1]) - 1] : on.length === 1 ? on[0] : undefined;
  }
  stops++;
  if (midBuild || again) buildToken++;
  // (Start over, or another car that was being opened: the one that is shown is opened again, once this is over.)
  const reopen = !building && result && [...jobs.values()].some((job) => job.method === 'load');
  if (reopen) setTimeout(() => void (project && result && !loaded && !ui.busy && !building && rebuild()));
  for (const [id, job] of jobs) {
    // (A car that was being opened is there only by half.)
    if (job.method === 'load') loaded = false;
    worker.postMessage({ stop: id });
    stoppedAs.set(id, { method: job.method, pressed: true });
    job.reject(Error(STOPPED));
    work.end(job.work);
  }
  jobs.clear();
  // (Now the user wants an end to that too.)
  if (!again && lateOn) stoppedAs.set(lateOn.job, { method: stoppedAs.get(lateOn.job)!.method, pressed: true }), engineLate(lateOn);
  if (again) {
    worker.terminate();
    worker = null;
    loaded = false;
    engineLate(null);
  } else if (!midBuild) {
    toast('Stopped.');
    if (!quiet) renderAll();
    return;
  }
  setBusy(false);
  takeBackBuild = null;
  if (takeBack && wallShown && ui.look.thickness) actions.look!('thickness');
  roomAsked = false;
  if (takeBack && project) {
    const snap = takeBack === 'undo' ? history.undo(snapshot(project)) : history.redo(snapshot(project));
    if (snap) {
      project = restore(project, snap);
      const at = ui.editStep;
      ui.editStep = null;
      chopStays(at);
      // (The Hollow panel stays as it was set, for the next try: on its step, or on a new one.)
      if (project.steps.some((s) => s.id === at && s.type === 'hollow')) ui.editStep = at;
      else for (const o of [ui.hollow, ui.stepped, ui.master, ui.scanHollow, ui.wrap, ui.shell, ui.clay]) if (o?.for === at) o.for = null;
      if (ui.stepped?.stage === 'check' && !ui.stepped.for) ui.stepped.stage = 'wall';
      scheduleSave();
    }
  }
  lastWorkLabel = '';
  if (off) {
    const step = off;
    commit(() => (step.enabled = false));
    toast(`Stopped. ${STEP_NAMES[step.type] ?? 'That step'} is switched off so the rest of the body opens; switch it on again in Steps, or Undo.`);
    return;
  }
  toast(takeBack ? `Stopped. The body is back to how it was; ${takeBack === 'undo' ? 'Redo' : 'Undo'} brings the change back.` : 'Stopped.');
  // The car is again as the body shown was built: that body, and what is selected on it, stays. Else it is
  // built, from the steps the engine did before (Stop again leaves the last body shown).
  if (takeBack && loaded && result && quickKey() === shownKey && JSON.stringify(buildSteps()) === JSON.stringify(builtSteps)) {
    builtKey = shownKey;
    builtQuick = shapingQuick();
    builtToken = buildToken;
    renderAll();
    applyHeat();
  } else if (takeBack || (again && result)) rebuild();
  else renderAll();
}

// Shaping the outside with the hammer (or pulling it to a blueprint): the
// body is built without Hollow and the steps after it, so each stroke takes
// seconds instead of building the wall again. Hollow comes back when the
// hammer is put down.
const SHAPING = new Set(['hammer', 'bppull']);
// Something waits for the whole car (an export): it is built in full, also while such a tool is open.
let wholeCar = 0;
const firstHollow = () => project!.steps.findIndex((s) => s.type === 'hollow' && s.enabled);
const shapingQuick = () => !wholeCar && (SHAPING.has(ui.pointer) || ui.panel === 'raise' || chopOpen()) && firstHollow() >= 0;
// Chop top open: the step being changed is left out too, so the preview
// moves the body as it was before it.
const chopOpen = () => !!project && !wholeCar && (ui.editStep ? project.steps.find((s) => s.id === ui.editStep)?.type === 'chop' : ui.panel === 'chop');
// Cut along a line open on its step: that step is left out, so the part
// that goes shows in red on the body as it was before the cut.
const lineCutOpen = () => !!project && (ui.editStep ? project.steps.find((s) => s.id === ui.editStep)?.type === 'linecut' : ui.panel === 'linecut');
const shapeOpen = () => !!project && (ui.editStep ? project.steps.find((s) => s.id === ui.editStep)?.type === 'addshape' : ui.panel === 'addshape');
const tubeOpen = () => !!project && (ui.editStep ? project.steps.find((s) => s.id === ui.editStep)?.type === 'tube' : ui.panel === 'tube');
const stampOpen = () => !!project && (ui.editStep ? project.steps.find((s) => s.id === ui.editStep)?.type === 'stamp' : ui.panel === 'stamp');
const chopLeftOut = () => (!wholeCar && (chopOpen() || lineCutOpen() || shapeOpen() || tubeOpen() || stampOpen()) && ui.editStep ? ui.editStep : '');
const quickKey = () => `${shapingQuick()}:${chopLeftOut()}`;
// The body as last built: with or without Hollow. When that should change, build again.
let builtQuick = false,
  builtKey = 'false:',
  // (of the body shown: a build that was stopped does not change it)
  shownKey = 'false:';
function syncQuick() {
  if (!project || !result || ui.busy) return;
  if (builtKey !== quickKey()) rebuild();
  else void followWindows();
}
/** The room each tyre of the chassis turns in, for the engine. Null: no chassis, or not known yet how high it stands. */
function tyreRooms(): TyreRoom[] | null {
  const c = project!.chassis;
  // (On the first build only a height that still counts is known; without one the car is built once more for them.)
  if (!c || !(result || standsAt(c))) return null;
  const at = (w: Chassis['front'], x: number, name: string) => [1, -1].map((s) => ({ name: `${name} ${s > 0 ? 'right' : 'left'} tyre`, x, y: s * w.inOut, z: round(groundZ() + w.diameter / 2, 3), r: w.diameter / 2, width: w.width }));
  return [...at(c.front, c.frontX, 'front'), ...at(c.rear, c.frontX + c.wheelbase, 'rear')];
}
/** The tyres moved, came or went since the body was built, near a post or a tab: what those say about them is out of date. */
function tyresMoved(): boolean {
  const at = builtSteps.filter((s) => s.enabled && (s.type === 'posts' || s.type === 'mounts'));
  return at.length > 0 && tyresMatter(at.map((s) => s.params as Pick<PostsParams, 'posts'> & Pick<MountsParams, 'tabs'>), (at[0]!.params.tyres as TyreRoom[] | undefined) ?? null, tyreRooms());
}
// The chassis was changed, which builds nothing by itself: a moment after the last change the posts and tabs are looked at again.
let tyresTimer = 0;
function tyresLater() {
  clearTimeout(tyresTimer);
  tyresTimer = window.setTimeout(() => {
    if (project && result && loaded && !ui.busy && !building && builtToken === buildToken && tyresMoved()) void rebuild();
  }, 700);
}
function buildSteps() {
  const out = chopLeftOut();
  let steps = project!.steps;
  if (!shapingQuick()) steps = out ? steps.map((s) => (s.id === out ? { ...s, enabled: false } : s)) : steps;
  else {
    const at = firstHollow();
    steps = steps.map((s, i) => ((i >= at || s.id === out) && s.enabled ? { ...s, enabled: false } : s));
  }
  // The windows and lamps were laid on another body than this one (the top was chopped since, say): they are
  // left out, and put in again as soon as Anvil has looked where they are now (followWindows).
  // (Lamps that did not fit the last body, none of them, have no step now: they may fit this one again.)
  const on = (s: Step) => ((s.type === 'windows' || s.type === 'lamps') && s.enabled ? (s.params as WindowsParams).on : undefined), kept = lampsPanel.keptFrom(), mark = kept || steps.some(on) ? winPanel.markOf(steps) : '';
  windowsOut = steps.some((s) => s.type === 'windows' && on(s) && on(s) !== mark);
  lampsOut = steps.some((s) => s.type === 'lamps' && on(s) && on(s) !== mark) || (!!kept && kept !== mark);
  if (mark) madeOn.set(mark, structuredClone(beforeCut(steps)));
  if (windowsOut) steps = steps.map((s) => (s.type === 'windows' && on(s) ? { ...s, params: { ...s.params, windows: [] } } : s));
  // (Where the tyres turn, so that a post or a tab in their way is told.)
  const tyres = tyreRooms();
  if (tyres) steps = steps.map((s) => ((s.type === 'posts' || s.type === 'mounts') && s.enabled ? { ...s, params: { ...s.params, tyres } } : s));
  // (Which chassis lies behind the lamps is part of how they are cut.)
  return steps.map((s) => (s.type !== 'lamps' || !s.enabled ? s : lampsOut ? { ...s, enabled: false } : { ...s, params: { ...s.params, beside: aroundSent } }));
}
let windowsOut = false,
  lampsOut = false,
  // The build the windows could not be looked for on: not tried again until something is built or Anvil has looked.
  followFailed = -1;
// The bodies the windows and lamps were laid on, by their mark: the steps that made them.
const madeOn = new Map<string, Step[]>();
const beforeCut = (steps: readonly Step[]) => {
  const on = steps.filter((s) => s.enabled), at = on.findIndex((s) => CUTTING_STEPS.has(s.type));
  return at < 0 ? on : on.slice(0, at);
};
/** Anvil itself is about to make the windows and lamps on the changed body. */
const windowsFollow = () => (windowsOut || lampsOut) && followFailed !== buildToken && builtKey === 'false:';
// The body changed under the windows and lamps: every one that was made stays, on the new body, as part of that same change.
let followRun: Promise<void> | null = null;
const followWindows = () => (followRun ??= follow().finally(() => (followRun = null)));
async function follow() {
  for (let i = 0; i < 20; i++) {
    const step = project && windowsOut ? windowsStep() : null, lit = !!project && lampsOut;
    if ((!step && !lit) || !windowsFollow() || ui.busy || !result || (!wholeCar && (SHAPING.has(ui.pointer) || ui.panel === 'raise'))) return;
    const from = project!, token = buildToken, said = from.windows, lamps = from.lamps;
    const kept = step && (await winPanel.carry((step.params.windows ?? []) as StepWindow[], step.params.on, madeOn.get(step.params.on ?? '') ?? null));
    if (project !== from) return;
    const keptLamps = lit && (kept || !step) ? await lampsPanel.carry((on) => madeOn.get(on) ?? null) : null;
    if (project !== from) return;
    // (Something was built or answered meanwhile: look again.)
    if (token !== buildToken || ui.busy || from.windows !== said || from.lamps !== lamps) continue;
    if ((step && !kept) || (lit && !keptLamps)) {
      followFailed = token;
      toast('The body changed, and Anvil could not look where the windows and lamps are now. They are left out until it can: open Windows or Lamps.', 'bad');
      return renderPanel();
    }
    if (kept) {
      // (On a car that was turned, Master Hollow has to open other ones: its list names them by their place.)
      const master = kept.turned ? masterStepNow() : undefined, plan = master && windowPlan(kept.list);
      if (master && plan!.again) master.params = { ...master.params, ...masterWindows(kept.list) };
      (from.windows = kept.choices), setWindowsStep(plan ? plan.step : stepWindows(kept.list));
    }
    if (keptLamps) (from.lamps = keptLamps.choices), setLampsStep(keptLamps.step), lampsPanel.carried(keptLamps, winPanel.markOf(from.steps));
    scheduleSave();
    const words = keptLamps && followWords(keptLamps.ask, keptLamps.lost);
    if (words) toast(words, 'bad');
    if (kept?.ask.length) {
      const one = kept.ask.length === 1;
      toast(`The body changed under ${one ? `the ${kept.ask[0]!.toLowerCase()}` : `${kept.ask.length} windows`}. ${one ? 'It stays as it was' : 'They stay as they were'}, but may not fit any more: look in Windows.`, 'bad');
    }
    if (kept?.fresh.length) {
      const one = kept.fresh.length === 1;
      toast(`On the changed body Anvil sees ${one ? 'one more window' : `${kept.fresh.length} more windows`}: ${kept.fresh.map((n) => n.toLowerCase()).join(', ')}. ${one ? 'It is' : 'They are'} not cut. Say in Windows if ${one ? 'it is one' : 'they are windows'}.`);
    }
    return void rebuild('undo');
  }
}

const partsSent = new Set<string>();
// Export STL on Home: the body opens, and is exported once it is built.
let exportWhenBuilt = false;
// The build that runs now, for what has to wait for it.
let building: Promise<void> | null = null;
function rebuild(takeBack: 'undo' | 'redo' | null = null): Promise<void> {
  const run: Promise<void> = build(takeBack).finally(() => building === run && (building = null));
  return (building = run);
}

// What is exported is the car as the steps say, never the body of before.
let builtToken = -1,
  stops = 0;
const carDone = () => !ui.busy && !building && builtToken === buildToken && builtKey === 'false:' && !windowsOut && !lampsOut;
/** Waits for what is being built, builds what an open tool leaves out, and lets the windows follow. False: it could not be. */
async function carBuilt(): Promise<boolean> {
  if (carDone()) return true;
  const from = project, stopped = stops;
  let own = -1;
  wholeCar++;
  try {
    while (project === from && stops === stopped) {
      if (building) await building;
      else if (ui.busy) await new Promise((r) => setTimeout(r, 200));
      else if (carDone()) return true;
      else if (builtToken !== buildToken || builtKey !== 'false:') {
        // (Built here already, and it failed.)
        if (own === buildToken) return false;
        const run = rebuild();
        own = buildToken;
        await run;
      } else {
        await followWindows();
        // (Neither made nor being made: Anvil could not look.)
        if ((windowsOut || lampsOut) && !building) return false;
      }
    }
    return false;
  } finally {
    wholeCar--;
    // Back to the open tool's own body.
    if (!wholeCar && project) syncQuick();
  }
}
const notMade = (what: string) => `${what} was not saved: the car is not built yet.${windowsOut ? ' Its windows are not on the changed body: open Windows first.' : lampsOut ? ' Its lamps are not on the changed body: open Lamps first.' : ''}`;
let waitsFor = '';
/** Before anything of the car is exported. what: what follows, in words. */
async function carReady(what: string): Promise<boolean> {
  if (carDone()) return true;
  if (waitsFor) throw Error(`${waitsFor} follows as soon as the car is ready.`);
  waitsFor = what;
  toast(`Anvil is still working on the car. ${what} follows when it is ready.`);
  try {
    return await carBuilt();
  } finally {
    waitsFor = '';
  }
}
/** The same for a button: does it when the car is ready, and says so when it is not. */
async function whenReady(what: string, then: () => unknown) {
  const from = project;
  // (Held until it is done: an open tool gets its own body back only then.)
  wholeCar++;
  try {
    if (await carReady(what)) await then();
    else if (project === from) toast(notMade(what), 'bad');
  } catch (e) {
    toast((e as Error).message, 'bad');
  } finally {
    wholeCar--;
    if (project) syncQuick();
  }
}
async function build(takeBack: 'undo' | 'redo' | null) {
  if (!project) return;
  editor.stopPreview();
  const from = project,
    token = ++buildToken,
    // (Another car was opened, or none is open now: nobody waits for this one.)
    over = () => token !== buildToken || !project || project.source !== from.source;
  takeBackBuild = takeBack;
  // (What is being measured or looked for is about the body of before: the engine is free for this one at once.)
  stopJobs('clearance', ...(Object.keys(lookups) as LookupName[]));
  builtQuick = shapingQuick();
  builtKey = quickKey();
  setBusy(true);
  try {
    if (!loaded) {
      const info = await call('load', { bytes: from.source.bytes, known: true });
      if (over()) return;
      sourceTriangles = info.triangles;
      loaded = true;
      partsSent.clear();
      aroundSent = null;
    }
    // Added parts' files go to the worker once.
    for (const [id, f] of Object.entries(project!.parts ?? {}))
      if (!partsSent.has(id)) {
        await call('setPart', { id, bytes: f.bytes.slice(0) });
        if (over()) return;
        partsSent.add(id);
      }
    // (A new worker does not know the chassis yet. On the first build of all nothing is known of its height.)
    if (result && lampsStep()) await sendAround();
    if (over()) return;
    const sent = buildSteps().map((s) => ({ ...s }));
    const r = await call('build', { steps: sent });
    if (over()) return;
    result = r;
    builtToken = token;
    shownKey = builtKey;
    builtSteps = sent;
    keepGround();
    selection = new Uint8Array(r.stats.triangles);
    selectedCount = 0;
    wallShown = false;
    showResult(r);
    clearMeasure();
    // (The chassis stands on the height of the body, and that is known now: the lamps are cut again for it, once.)
    const lit = sent.find((s) => s.type === 'lamps' && s.enabled)?.params as { beside?: string | null } | undefined;
    // (The same for the tyres, when a post or a tab is near one.)
    if (((lit && lit.beside !== aroundMark()) || tyresMoved()) && !aroundTwice) (aroundTwice = true), void building?.then(() => rebuild('undo'));
    else aroundTwice = false;
    const broken = r.results.filter((s) => s.state === 'error');
    tabsLost(r);
    if (broken.length) toast(`${broken.length} step${broken.length > 1 ? 's' : ''} could not be done. See the step list.`, 'bad');
    if (exportWhenBuilt) {
      exportWhenBuilt = false;
      // (Once this build is over.)
      void building?.then(() => actions.export!(''));
    }
  } catch (e) {
    if (!over()) toast((e as Error).message, 'bad');
  } finally {
    if (token === buildToken) setBusy(false), (takeBackBuild = null);
    renderAll();
    if (token === buildToken) applyHeat();
  }
}

// The built body in the view, with the looks switched on (also after a preview).
function showResult(r: Build) {
  winPanel.bodyShown();
  lampsPanel.bodyShown();
  viewport.setModel(r);
  viewport.setShowOriginal(ui.look.original);
  applyHeat();
  viewport.setShowCentre(project!.mirror);
  applySection();
  applyGuide();
}

function setBusy(on: boolean) {
  ui.busy = on;
  if (on) busyWork ??= work.start('Building');
  else if (busyWork) work.end(busyWork), (busyWork = null);
}
let busyWork: number | null = null;

// The progress bar: one for all the work Anvil does in the background (a
// build, Hollow, the openings, a chassis from Frame). It shows after a
// moment, so quick work does not flash it; the newest work leads it, with
// how far it is when the work says so, else a bar that keeps moving.
const work = (() => {
  type Item = { label: string; done: number | null; since: number };
  const items = new Map<number, Item>();
  let next = 0,
    timer: number | null = null,
    shownSince = 0;
  const lead = () => [...items.values()].pop();
  const draw = () => {
    const el = $('#busy');
    const it = lead();
    if (!it) {
      el.hidden = true;
      shownSince = 0;
      if (timer != null) clearInterval(timer), (timer = null);
      return;
    }
    const age = performance.now() - Math.min(...[...items.values()].map((x) => x.since));
    if (age < 250) return;
    if (el.hidden) (el.hidden = false), (shownSince = performance.now());
    // (Begun after a job that was stopped and has not ended yet: it stands still till then.)
    const waits = lateWork !== null && it !== items.get(lateWork);
    $('#busy-label').textContent = waits ? `${it.label}: waits for ${lateName} to end…` : `${it.label}…`;
    const secs = Math.floor(age / 1000);
    $('#busy-time').textContent = secs >= 1 ? `${secs} s` : '';
    const fill = $('#busy-fill');
    fill.classList.toggle('loose', it.done == null);
    fill.style.width = it.done == null ? '' : `${Math.round(Math.max(0.03, it.done) * 100)}%`;
    el.setAttribute('aria-valuenow', it.done == null ? '' : String(Math.round(it.done * 100)));
  };
  return {
    /** Work starts: its number, to update and end it with. */
    start(label: string) {
      const id = ++next;
      items.set(id, { label, done: null, since: performance.now() });
      timer ??= window.setInterval(draw, 200);
      draw();
      return id;
    },
    /** How far the work is (0 to 1), and what it is doing now. */
    update(id: number, done: number | null, label?: string) {
      const it = items.get(id);
      if (!it) return;
      it.done = done;
      if (label) it.label = label;
      draw();
    },
    end(id: number) {
      items.delete(id);
      draw();
    },
    get shown() {
      return shownSince > 0;
    },
  };
})();
// What each job of the geometry worker is called on the bar, till it says more.
const WORK_LABEL: Partial<Record<WorkerMethod, string>> = {
  load: 'Opening the model',
  build: 'Building',
  previewSteps: 'Building the preview',
  variant: 'Building',
  hollowPreview: 'Finding the outside and the openings',
  masterOpenings: 'Finding the windows and wheel arches',
  openings: 'Finding the openings',
  check: 'Checking the model',
  thickness: 'Measuring the wall',
  wallSpots: 'Looking for thin spots',
  oneSolid: 'Joining posts and parts into one solid',
  solidMesh: 'Joining posts and parts into one solid',
  arches: 'Finding the wheel arches',
  tyrefit: 'Measuring the tyres against the body',
  clearance: 'Measuring the body against the chassis',
  engineQuery: 'Asking the engine',
  stand: 'Standing the chassis right',
  findWindows: 'Looking for the windows',
  carry: 'Moving the windows and lamps along',
  windowAt: 'Following the edge',
  wholeBody: 'Showing the body before the cut',
  findLamps: 'Looking for the lamps',
  skins: 'Finding the outer skin',
  grooves: 'Finding the panel lines',
  symmetry: 'Checking the symmetry',
  solid: 'Making it solid',
  straighten: 'Straightening',
};

// ------------------------------------------------------------ projects

async function openFile(file: File, inGuide = false) {
  try {
    const bytes = await file.arrayBuffer();
    if (/\.anvil$/i.test(file.name)) {
      const p = decodeProjectFile(new TextDecoder().decode(bytes));
      if (inGuide) p.guide = p.guide ? { ...p.guide, on: true } : newGuide(false, guideStart(p));
      await startProject(p);
    } else if (/\.stl$/i.test(file.name)) {
      setBusy(true);
      loaded = false;
      const info = await call('load', { bytes });
      loaded = true;
      aroundSent = null;
      sourceTriangles = info.triangles;
      const p = newProject(file.name, bytes, info.guess!);
      if (inGuide) p.guide = newGuide(true);
      await startProject(p, true, 'check');
      toast(inGuide ? `Opened ${file.name}. The steps are at the left; what to do is at the right.` : `Opened ${file.name}. Check the front and top under Scale › Orient.`);
    } else toast('Open an STL car model or an Anvil project (.anvil).', 'bad');
  } catch (e) {
    setBusy(false);
    toast((e as Error).message, 'bad');
  }
}

// Where the guide starts on a body made without it: the first of the needed steps not done yet.
function guideStart(p: Project) {
  const has = (t: string) => p.steps.some((s) => s.enabled !== false && s.type === t);
  return IX[!has('scale') ? 'scale' : !p.chassis ? 'chassis' : !has('hollow') ? 'hollow' : !has('posts') ? 'posts' : 'final']!;
}

async function startProject(p: Project, alreadyLoaded = false, panel = 'home') {
  if (panel === 'home' && p.guide?.on) panel = guideTool(p.guide);
  editor.reset();
  if (saveTimer) saveNow(); // the body open until now keeps its last change
  if (!p.id) p.id = bodyId();
  project = p;
  // (Nothing is built of this car yet: what was built of the one before says nothing about it.)
  result = null;
  builtSteps = [];
  tabsWere = null;
  thumbAt = 0;
  leaveHome();
  touchLocal(p.id).catch(() => {});
  history.clear();
  showBlueprints();
  resetTools(panel);
  viewport.clear();
  if (!alreadyLoaded) loaded = false;
  changed = false;
  await rebuild();
  scheduleSave(false);
}

// The tools' own state, back to how a newly opened body has it.
function resetTools(panel: string) {
  ui.editStep = null;
  ui.panel = panel;
  if (panel === 'check') ui.menu = 'repair';
  ui.partsDrop = null;
  ui.closeLoops = new Set();
  winPanel.reset();
  glassPanel.reset();
  lampsPanel.reset();
  carSavedAs = '';
  masterFrom = false;
  partMeshes.clear();
  partsShown = null;
  viewport.setExtras(null);
  ui.slice.at = ui.slice.pivot = null;
  ui.slice.glue = null;
  Object.assign(ui.cutoff, { cuts: [], active: 0, editingId: null, split: null, splitLast: null });
  // Settings tied to the last model's places and sizes start over.
  ui.interior = ui.interiorFor = ui.interiorTouched = null;
  ui.tabs = ui.tabsFor = null;
  ui.sym = ui.symFor = null;
  ui.plines = ui.plinesFor = null;
  ui.text = null;
  ui.solid = null;
  ui.scale.length = null;
  ui.scale.from = null;
  ui.scale.wheelbase = null;
  setPointer('look');
}

let saveTimer: ReturnType<typeof setTimeout> | null = null,
  thumbAt = 0,
  changed = false; // whether the open body changed since it was kept
// Keep the body on this device. Its picture for Home is taken now and then
// (at most every 20 s, and always when you go back to Home).
async function saveNow(picture = false) {
  clearTimeout(saveTimer as number | undefined);
  saveTimer = null;
  if (!project) return;
  const p = project;
  const extra: { unchanged: boolean } & Partial<BodyListing> = { unchanged: !changed };
  changed = false;
  if (result) {
    extra.length = result!.stats.bounds.size[0];
    extra.width = result!.stats.bounds.size[1];
  }
  if (result && (picture || Date.now() - thumbAt > 20000)) {
    try {
      extra.thumb = viewport.thumbnail() as string;
      thumbAt = Date.now();
    } catch {
      // No picture this time (no 3D on this machine); the body is still kept.
    }
  }
  try {
    await saveLocal(p, extra);
    if (p === project) ui.saved = 'saved';
  } catch {
    if (p === project) ui.saved = 'failed';
  }
  renderState();
}
function scheduleSave(change = true) {
  if (!project) return;
  if (change) changed = true;
  ui.saved = 'saving';
  renderState();
  clearTimeout(saveTimer as number | undefined);
  saveTimer = setTimeout(() => saveNow(), 600);
}

// ------------------------------------------------------------ Home

const home: HomeState & { bodies: BodyListing[] } = { query: '', bodies: [], error: '' };
async function showHome() {
  document.body.classList.add('at-home');
  $('#home').hidden = false;
  help.closeDrawer();
  try {
    home.bodies = await listLocal();
    home.error = '';
  } catch (e) {
    home.bodies = [];
    home.error = `The bodies kept on this device could not be read: ${(e as Error).message}`;
  }
  home.storage = await navigator.storage?.estimate?.().catch(() => null);
  drawHome();
}
function drawHome() {
  const box = $('#home');
  const focus = document.activeElement?.matches?.('[data-home-search]');
  box.innerHTML = renderHome(home);
  if (focus) {
    const f = box.querySelector<HTMLInputElement>('[data-home-search]');
    f?.focus();
    f?.setSelectionRange(f.value.length, f.value.length);
  }
}
function leaveHome() {
  document.body.classList.remove('at-home');
  $('#home').hidden = true;
}
const bodyById = (id: string) => home.bodies.find((b) => b.id === id);
// Pick a file to open; from Guided setup, it opens in the guide.
let openGuided = false;
function pickFile(inGuide = false) {
  openGuided = inGuide;
  $('#file').click();
}
const homeActions: Record<string, (data: DOMStringMap) => unknown> = {
  guided: () => pickFile(true),
  stl: () => pickFile(),
  anvil: () => pickFile(),
  guide: () => help.open('first-body'),
  async open({ id }) {
    const p = await loadLocal(id!);
    if (!p) return toast('That body could not be read. Remove it from Home, or open its project file.', 'bad');
    await startProject(p);
  },
  async export({ id }) {
    exportWhenBuilt = true;
    await homeActions.open!({ id });
    // It could not be opened: nothing to export later.
    if (project?.id !== id) exportWhenBuilt = false;
  },
  async file({ id }) {
    const p = await loadLocal(id!);
    if (!p) return toast('That body could not be read.', 'bad');
    if (isSaved(await download(fileName('anvil', p), encodeProjectFile(p), 'application/json'))) toast('Saved as a project file. It holds the original model and all its steps.');
  },
  async copy({ id }) {
    const p = await loadLocal(id!);
    if (!p) return toast('That body could not be read.', 'bad');
    const b = bodyById(id!);
    await saveLocal({ ...p, id: bodyId(), name: `${p.name} (copy)` }, { thumb: b?.thumb, length: b?.length, width: b?.width });
    await showHome();
  },
  async remove({ id }) {
    const b = bodyById(id!);
    if (!b || !confirm(`Remove "${b.name}" from this device? This cannot be undone. Save it as a project file first if you may want it again.`)) return;
    await removeLocal(id!);
    await showHome();
  },
};
$('#home').addEventListener('click', async (e) => {
  const b = (e.target as Element).closest<HTMLElement>('[data-home]');
  if (!b) return;
  try {
    await homeActions[b.dataset.home!]?.(b.dataset);
  } catch (err) {
    toast((err as Error).message, 'bad');
  }
});
$('#home').addEventListener('input', (e) => {
  if (!(e.target as Element).matches('[data-home-search]')) return;
  home.query = (e.target as HTMLInputElement).value;
  drawHome();
});

function fileName(ext: string, p = project) {
  return `${(p!.name || 'body').replace(/[\\/:*?"<>|]+/g, '-').trim() || 'body'}.${ext}`;
}
// The save windows that are open, by the address of their file: the desktop side tells how each one ended.
const saving = new Map<string, (file: SavedFile) => void>();
const desktopTells = !!(globalThis as { slotforgeDesktop?: DesktopBridge }).slotforgeDesktop?.onFileSaved;
(globalThis as { slotforgeDesktop?: DesktopBridge }).slotforgeDesktop?.onFileSaved?.((file) => {
  saving.get(file.url)?.(file);
  saving.delete(file.url);
});
/** Saves a file through the save window. The answer comes when it is on the disk, or when it is not saved: say "saved" only then. */
async function download(name: string, data: BlobPart | Uint8Array, type: string): Promise<SavedFile> {
  const url = URL.createObjectURL(new Blob([data as BlobPart], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.append(a);
  // (A desktop side that cannot tell: then nobody knows more than that it was given.)
  const file = new Promise<SavedFile>((ends) => (desktopTells ? void saving.set(url, ends) : ends({ url, state: 'saved', name })));
  a.click();
  a.remove();
  const ended = await file;
  setTimeout(() => URL.revokeObjectURL(url), 10000);
  if (ended.state === 'failed') toast(`${name} was not saved: it could not be written there. Try another folder.`, 'bad');
  return ended;
}
const isSaved = (file: SavedFile) => file.state === 'saved';

/** Undo and Redo: the project as it was then. The body is built again only when that is another body. */
function goTo(snap: string, takeBack: 'undo' | 'redo') {
  const body = () => JSON.stringify([buildSteps(), project!.mirror, project!.protect, project!.print]), was = body();
  const lay = poseOf(project!.steps);
  project = restore(project!, snap);
  if (poseOf(project.steps) !== lay) placesTurned();
  const at = ui.editStep;
  ui.editStep = null;
  chopStays(at);
  scheduleSave();
  if (!result || !loaded || ui.busy || building || builtToken !== buildToken || body() !== was) return void rebuild(takeBack);
  renderAll();
  drawGhost();
}

// Every change to the project goes through here, so undo always works.
function commit(change: () => unknown, rebuildAfter = true) {
  editor.stopPreview();
  if (builtToken === buildToken) keepGround();
  history.push(snapshot(project!));
  change();
  scheduleSave();
  if (rebuildAfter) rebuild('undo');
  else {
    renderAll();
    drawGhost();
    tyresLater();
  }
}

function addOrUpdateStep(type: string, params: ParamsOf, also?: () => void) {
  const editing = project!.steps.find((s) => s.id === ui.editStep && s.type === type);
  commit(() => {
    if (editing) editing.params = params as StepParams;
    else {
      // Show the new step as the one being edited, so the panel does not
      // offer the same change again.
      const step = { id: newId(), type, enabled: true, params: params as StepParams };
      project!.steps.push(step);

      ui.editStep = step.id;
      ui.scale.editingId = ui.slice.editingId = ui.cutoff.editingId = null;
    }
    also?.();
    if (type === 'hollow') lampsInOrder();
  });
  if (type === 'hollow' && masterFrom) void backToLamps();
}

// ------------------------------------------------------------ rendering

/** A menu of the tool bar: its tools as [id, icon, name, group], and tools still to come as [name, why]. */
interface Menu {
  id: string;
  name: string;
  tools: [string, string, string, string?][];
  later?: [string, string][];
}
// In the order a body is made (keys 1–8), each menu's tools in small groups.
const MENUS: Menu[] = [
  {
    id: 'repair',
    name: 'Repair',
    tools: [['check', 'checklist', 'Check', 'Check'], ['fix', 'wrench', 'Light fix', 'Check'], ['parts', 'parts', 'Parts', 'Check'], ['openings', 'fill', 'Close openings', 'Fix'], ['eraser', 'trash', 'Eraser', 'Fix'], ['rebuild', 'rebuild', 'Rebuild', 'Fix'], ['symmetry', 'mirror', 'Symmetrize', 'Fix'], ['reduce', 'reduce', 'Reduce', 'Lighten'], ['scansmooth', 'smooth', 'Smooth scan', 'Lighten']],
  },
  { id: 'scale', name: 'Scale', tools: [['orient', 'orient', 'Orient'], ['scale', 'scale', 'Scale'], ['blueprint', 'compare', 'Blueprint']] },
  {
    id: 'shape',
    name: 'Shape',
    tools: [['bodyshape', 'stretch', 'Body shaping', 'Change'], ['featurelayout', 'move', 'Feature layout', 'Change'], ['smooth', 'smooth', 'Smooth', 'Change'], ['round', 'roundedge', 'Round an edge', 'Change'], ['raise', 'move', 'Raise or sink', 'Change'], ['chop', 'chop', 'Chop top', 'Change'], ['slice', 'slice', 'Slice', 'Cut'], ['cutoff', 'cutoff', 'Cut off', 'Cut'], ['linecut', 'cutline', 'Cut along a line', 'Cut'], ['panellines', 'detail', 'Panel lines', 'Details'], ['text', 'text', 'Text', 'Details'], ['stamp', 'stamp', 'Detail stamps', 'Details'], ['addshape', 'shapes', 'Add or cut a shape', 'Add'], ['tube', 'tube', 'Tube along a line', 'Add'], ['addpart', 'plus', 'Add part', 'Add'], ['select', 'trash', 'Delete selection', 'Selection'], ['tape', 'tape', 'Masking tape', 'Selection']],
  },
  {
    id: 'chassis',
    name: 'Chassis',
    tools: [['chassis', 'ghost', 'Chassis', 'Fit'], ['tyres', 'tyre', 'Tyres', 'Fit'], ['clearance', 'clear', 'Clearance', 'Fit'], ['arches', 'arch', 'Wheel arches', 'Change the body'], ['archflare', 'arch', 'Arch extensions', 'Change the body'], ['stretch', 'stretch', 'Stretch', 'Change the body']],
  },
  {
    id: 'shell',
    name: 'Shell',
    tools: [['hollow', 'shell', 'Hollow', 'Wall'], ['paint', 'brush', 'Paint thickness', 'Wall'], ['floor', 'floor', 'Floor line', 'Before the wall'], ['hammer', 'hammer', 'Hammer', 'Before the wall'], ['interior', 'seat', 'Interior', 'Inside']],
  },
  {
    id: 'windows',
    name: 'Windows',
    tools: [['windows', 'window', 'Windows'], ['lamps', 'bulb', 'Lamps']],
  },
  { id: 'posts', name: 'Posts', tools: [['posts', 'post', 'Posts', 'Place'], ['tabs', 'tab', 'Tabs', 'Place'], ['posteditor', 'wrench', 'Post editor', 'Your own'], ['unpost', 'trash', 'Remove posts', 'The model’s own']] },
  { id: 'buck', name: 'Glass', tools: [['buck', 'buck', 'Glass']] },
];

// The rail on the view: the pointer's tools in groups, each with its key.
// [pointer, icon, name, key, what to do]
const RAIL: [string, [string, string, string, string, string?][]][] = [
  ['Look', [['look', 'look', 'Turn and look', 'V', 'left button turns, right moves, wheel zooms']]],
  ['Select', [['brush', 'brush', 'Brush select', 'B', 'drag over the body'], ['lasso', 'lasso', 'Lasso select', 'L', 'draw round an area'], ['connected', 'connected', 'Select a connected part', 'C', 'click a part']]],
  ['Measure', [['distance', 'ruler', 'Measure a distance', 'D', 'click two points'], ['wall', 'wall', 'Measure wall thickness', 'W', 'click the body']]],
  ['Shape', [['hammer', 'hammer', 'Hammer', 'H', 'tap or drag on the body'], ['paint', 'heat', 'Paint wall thickness', 'P', 'paint thinner or thicker'], ['line', 'line', 'Add a window', 'N', 'click its glass on the car']]],
];
// What the pointer does when it is not one of the rail's tools.
const POINTER_NAMES: Record<string, string> = { square: 'Square eraser', rect: 'Box eraser', face: 'Face eraser', along: 'Measuring along the surface', thinwall: 'Finding the thinnest wall', cutneck: 'Finding the part', unpost: 'Clicking a post to remove', warpfrom: 'Picking a point to move', warpto: 'Picking where it goes', post: 'Placing posts', tab: 'Placing tabs', tape: 'Masking tape', cutplace: 'Placing a cut', cutline: 'Drawing a cut line', shapeplace: 'Placing a shape', tubeline: 'Drawing a tube', stampplace: 'Placing a stamp', round: 'Rounding an edge', bpwheel: 'Marking the picture', bppull: 'Pull to the picture' };
const pointerName = (p: string) => RAIL.flatMap(([, t]) => t).find(([id]) => id === p)?.[2] ?? POINTER_NAMES[p] ?? p;

function renderAll() {
  renderHeader();
  renderTools();
  renderViewChrome();
  renderPanel();
  renderSteps();
  renderSide();
  renderStatus();
}

// The right column shows one thing at a time: the tool in use, or the steps.
function renderSide() {
  const steps = ui.side === 'steps' && !!project;
  $('#panel').hidden = steps;
  document.querySelector<HTMLElement>('.stepsbox')!.hidden = !steps;
  for (const [id, on] of [['#tab-tool', !steps], ['#tab-steps', steps]] as const) {
    const b = $(id);
    b.classList.toggle('on', on);
    b.setAttribute('aria-selected', String(on));
  }
  $('#gfoot').hidden = steps || !guided() || !result;
  $<HTMLButtonElement>('#tab-steps').disabled = !project;
  $('#stepcount').textContent = project ? String(project.steps.length + 1) : '';
}

// The five stages a body goes through, done in green, the next one outlined.
const STAGES: [string, string, string][] = [
  ['open', 'Open', 'The car model is open'],
  ['scale', 'Size', 'Scale it to the size you print'],
  ['chassis', 'Fit', 'Fit it to a chassis'],
  ['hollow', 'Shell', 'Hollow it into a shell'],
  ['final', 'Check', 'Final check before you print'],
];

function stagesDone(verdict: ReturnType<typeof finalVerdict>) {
  if (!project) return [false, false, false, false, false];
  const has = (...types: string[]) => project!.steps.some((st) => st.enabled !== false && types.includes(st.type));
  return [!!result, has('scale'), !!project.chassis, has('hollow', 'solid'), !!verdict && !verdict.bad && !verdict.warn];
}

function setFileMenu(open: boolean) {
  const m = $('#filemenu');
  m.hidden = !open;
  document.querySelector('[data-act="filemenu"]')!.setAttribute('aria-expanded', String(open));
}

function renderHeader() {
  const name = $<HTMLInputElement>('#name');
  name.disabled = !project;
  if (document.activeElement !== name) name.value = project?.name ?? '';
  $('#note').textContent = project
    ? `From ${project!.source.fileName}${sourceTriangles ? ` · ${sourceTriangles.toLocaleString()} triangles` : ''}`
    : 'No model open';
  document.querySelector<HTMLButtonElement>('[data-act="undo"]')!.disabled = !history.canUndo;
  document.querySelector<HTMLButtonElement>('[data-act="redo"]')!.disabled = !history.canRedo;
  for (const a of ['save', 'export', 'final']) document.querySelector<HTMLButtonElement>(`[data-act="${a}"]`)!.disabled = !result;
  renderProgress();
  renderState();
}

// The stage strip and the verdict: they follow the build, so the status bar redraws them too.
function renderProgress() {
  const verdict = result ? finalVerdict() : null;
  const done = stagesDone(verdict);
  const next = done.indexOf(false);
  $('#stages').innerHTML = project
    ? STAGES.map(([id, name, tip], i) => {
        const cls = done[i] ? ' done' : i === next ? ' next' : '';
        return `${i ? '<i></i>' : ''}<button class="stage${cls}" ${id === 'open' ? 'disabled' : `data-act="stage" data-v="${id}"`}${result ? '' : ' disabled'} title="${tip}${done[i] ? ': done' : ''}">${done[i] ? icon('check') : `<span class="n">${i + 1}</span>`}${name}</button>`;
      }).join('')
    : '';
  // The verdict: Final check in a word, red for something to fix, amber to look at, green when ready.
  const v = $('#verdict');
  v.classList.remove('bad', 'warn', 'ok');
  if (!verdict) v.innerHTML = `${icon('final')}Final check`;
  else if (verdict.bad) (v.classList.add('bad'), (v.innerHTML = `${icon('warn')}${verdict.bad} to fix`));
  else if (verdict.warn) (v.classList.add('warn'), (v.innerHTML = `${icon('warn')}${verdict.warn} to look at`));
  else (v.classList.add('ok'), (v.innerHTML = `${icon('check')}Ready`));
  renderGuide();
}

// ------------------------------------------------------------ the guided setup (guide.ts)

const guided = () => !!project?.guide?.on;
const guideToolName = (t: string) => (t === 'extras' ? 'All extras' : t === 'final' ? 'Final check' : t === 'solid' ? 'Make solid' : MENUS.flatMap((m) => m.tools).find(([id]) => id === t)?.[2] ?? t);
const guideToolIcon = (t: string) => (t === 'extras' ? 'plus' : t === 'solid' ? 'rebuild' : MENUS.flatMap((m) => m.tools).find(([id]) => id === t)?.[1] ?? 'more');
// The tool a step opens with: the one last used on it, or its first.
const guideTool = (g: GuideState) => g.tools[GUIDE_STEPS[g.step]!.id] ?? GUIDE_STEPS[g.step]!.tools[0]!;

function guideGo(i: number, how: 'next' | 'back' | 'jump' | 'return') {
  const g = project!.guide!;
  goStep(g, i, how);
  ui.side = 'tool';
  scheduleSave();
  actions['final-go']!(guideTool(g));
  $('#panel').scrollTop = 0;
}
// A tool opened another way (Final check's buttons, a step of the body, the tools on the view) takes the guide with it.
function guideFollow(panel: string) {
  if (!guided() || panel === 'select') return;
  const g = project!.guide!,
    i = stepOfTool(panel);
  if (i < 0) return;
  goStep(g, i, 'jump');
  g.tools[GUIDE_STEPS[i]!.id] = panel;
}

// A line on where each step stands.
function guideLine(id: string): string {
  const p = project!, u = p.units, n = (k: number, one: string) => `${k} ${one}${k === 1 ? '' : 's'}`;
  const on = (...types: string[]) => p.steps.filter((s) => s.enabled !== false && types.includes(s.type));
  if (id === 'model') return result!.stats.openEdges || result!.stats.faultyEdges ? 'open or faulty edges' : 'closed, no faults';
  if (id === 'orient') return 'front to the left';
  if (id === 'scale') return `${fmtLen(result!.stats.bounds.size[0], u, 1)} long`;
  if (id === 'chassis') return p.chassis ? p.chassis.name : 'none set yet';
  if (id === 'arches') return on('arches', 'floor').length ? 'changed' : 'as modelled';
  if (id === 'hollow') return on('hollow').length ? 'hollowed' : 'not hollowed yet';
  if (id === 'windows') {
    const lamps = (lampsStep()?.params.lamps as unknown[] | undefined)?.length ?? 0, l = [windowsStep() && n(allWindows().length, 'window'), lamps && n(lamps, 'lamp')].filter(Boolean);
    return l.join(', ') || 'none yet';
  }
  if (id === 'posts') return postsStep() ? n(postsStep()!.params.posts!.length, 'post') : 'none yet';
  if (id === 'extras') {
    const k = p.steps.filter((s) => s.enabled !== false && EXTRA_TOOLS.includes(STEP_PANEL[s.type] ?? '')).length;
    return k ? `${k} added` : 'none added';
  }
  const v = finalVerdict();
  return !v ? 'checking…' : v.bad ? `${v.bad} to fix` : v.warn ? `${v.warn} to look at` : 'ready to print';
}
const modeSwitch = () => `<span class="seg gmode" role="group" aria-label="Guided setup or free editing"><button class="${guided() ? 'on' : ''}" data-act="gmode" data-v="on" title="The guided setup: one step at a time">${icon('final')}Guided</button><button class="${guided() ? '' : 'on'}" data-act="gmode" data-v="off" title="Every tool, in any order">Free</button></span>`;

// The step's What to do, above its tool.
function guideHead(panel: string) {
  if (!guided() || stepOfTool(panel) !== project!.guide!.step) return '';
  const g = project!.guide!,
    s = GUIDE_STEPS[g.step]!;
  return `<div class="ghead"><span class="eyebrow">Step ${g.step + 1} of ${GUIDE_STEPS.length}${s.opt ? ' · optional' : ''}</span><div class="cond">${s.name}</div>
    <div class="gtodo"><b>What to do</b><ol>${s.todo.map((t) => `<li>${t}</li>`).join('')}</ol>${s.tip ? `<p>${s.tip}</p>` : ''}</div></div>`;
}
// The guide's own panel: every extra, a click away.
function panelExtras() {
  return `${head('All extras', 'Everything else you can do to the body. None of it is needed.')}<div class="gx">${EXTRA_TOOLS.map((t) => `<button class="btn sm ghost" data-act="tool" data-v="${t}">${icon(guideToolIcon(t))}${guideToolName(t)}</button>`).join('')}</div>`;
}

// The step list at the left, and Back / Next under the tool.
function renderGuide() {
  const show = guided() && !!result;
  $('#app').classList.toggle('guided', show);
  $('#guide').hidden = !show;
  $('#gfoot').hidden = !show || ui.side === 'steps';
  $('#modes').innerHTML = result && !show ? modeSwitch() : '';
  if (!show) return;
  const g = project!.guide!,
    marks = guideMarks(finalRows(), g.furthest);
  // Done: you have been there, and nothing in it needs a look.
  const states = GUIDE_STEPS.map((s, i) => (i === g.step ? 'cur' : marks[i] ? 'look' : g.done.includes(s.id) || i <= g.furthest ? 'done' : 'todo'));
  const count = (x: string) => states.filter((v) => v === x).length;
  const s = GUIDE_STEPS[g.step]!,
    next = GUIDE_STEPS[g.step + 1];
  // Extras shows its list and the one that is open, not all of them.
  const tools = s.id === 'extras' ? [...new Set(['extras', guideTool(g)])] : s.tools;
  const sub = tools.length > 1 ? `<div class="gsub">${tools.map((t) => `<button class="tbtn${secPanel === t ? ' on' : ''}" data-act="tool" data-v="${t}">${icon(guideToolIcon(t))}${guideToolName(t)}</button>`).join('')}</div>` : '';
  const list = $('#guide'), top = list.scrollTop;
  list.innerHTML = `${modeSwitch()}<div class="gl-h"><span>Step ${g.step + 1} of ${GUIDE_STEPS.length}</span><span>${[`${count('done')} done`, count('look') ? `${count('look')} to look at` : ''].filter(Boolean).join(' · ')}</span></div><div class="gbar">${states.map((x) => `<i class="${x}"></i>`).join('')}</div>` +
    GUIDE_STEPS.map((x, i) => `<button class="gs ${states[i]}${x.opt ? ' opt' : ''}" data-act="gstep" data-v="${i}"${i === g.step ? ' aria-current="step"' : ''}><span class="n">${states[i] === 'done' ? icon('check') : states[i] === 'look' ? '!' : i + 1}</span><span class="t">${x.name}${x.opt ? ' <i>optional</i>' : ''}<small>${i <= g.furthest ? esc(guideLine(x.id)) : '–'}</small></span></button>${i === g.step ? sub : ''}`).join('');
  list.scrollTop = top;
  $('#gfoot').innerHTML = (g.came !== null ? `<button class="btn primary gret" data-act="gstep" data-v="${g.came}|return">Return to ${GUIDE_STEPS[g.came]!.name} (step ${g.came + 1}) ›</button>` : '') +
    `<div class="grow"><button class="btn ghost" data-act="gback"${g.step ? '' : ' disabled'}>‹ Back</button>${next ? `<button class="btn${g.came !== null || (s.opt && !g.done.includes(s.id)) ? '' : ' primary'} gnext" data-act="gnext">${s.opt && !g.done.includes(s.id) ? 'Skip' : 'Next'}: ${next.name} ›</button>` : ''}</div>` +
    (marks[g.step] && next && g.furthest > g.step ? '<small>Something here needs a look. You can still go on, and fix it later.</small>' : '');
}

// Saved or not: in the status bar, before the units.
function renderState() {
  const el = document.getElementById('state');
  if (!el) return;
  el.className = 'sb end state';
  if (!project) el.innerHTML = '';
  else if (ui.saved === 'saving') {
    el.classList.add('busy');
    el.textContent = 'Saving…';
  } else if (ui.saved === 'failed') el.innerHTML = `<span style="color:var(--accent-text)">${icon('warn')} Not saved on this device</span>`;
  else el.innerHTML = `${icon('check')}Saved on this device`;
}

// Each menu's icon on the top bar.
const MENU_ICON: Record<string, string> = { repair: 'wrench', scale: 'scale', shape: 'stretch', chassis: 'tyre', shell: 'shell', windows: 'window', posts: 'post', buck: 'buck' };
// The menus on the top bar; the tools of the menu that is open on the row under it, after the stages.
function renderTools() {
  const has = !!result;
  $('#menus').innerHTML = MENUS.map(
    (m, i) => `<button class="tab${ui.menu === m.id ? ' on' : ''}" data-act="menu" data-v="${m.id}"${has ? '' : ' disabled'} title="${m.name} (key ${i + 1})">${icon(MENU_ICON[m.id] ?? 'more')}${m.name}<kbd>${i + 1}</kbd></button>`,
  ).join('');
  renderSub();
}

function renderSub() {
  const el = document.getElementById('sub');
  if (!el) return;
  const menu = MENUS.find((m) => m.id === ui.menu);
  if (!result || !menu?.tools) {
    el.innerHTML = `<span class="hint">${result ? 'Pick a menu: they go in the order a body is made.' : 'Open a car model to start.'}</span>`;
    return;
  }
  let group: string | undefined;
  el.innerHTML =
    menu.tools
      .map(([id, ic, name, g]) => {
        const label = g && g !== group ? `<span class="gl">${g}</span>` : '';
        group = g;
        return `${label}<button class="tbtn${ui.panel === id ? ' on' : ''}" data-act="tool" data-v="${id}">${icon(ic)}${name}</button>`;
      })
      .join('') + (menu.later ?? []).map(([name, why]) => `<button class="tbtn" disabled title="${why}">${name}</button>`).join('');
}

function renderViewChrome() {
  const has = !!result;
  const views = [['top', 'Top'], ['side', 'Side'], ['front', 'Front'], ['rear', 'Rear'], ['under', 'Under'], ['3d', '3D']];
  $('#views').innerHTML = has
    ? `<span class="seg">${views.map(([v, n]) => `<button data-act="view" data-v="${v}" class="${ui.lastView === v ? 'on' : ''}">${n}</button>`).join('')}</span>
       <span class="seg"><button data-act="persp" data-v="0" class="${ui.perspective ? '' : 'on'}">Flat</button><button data-act="persp" data-v="1" class="${ui.perspective ? 'on' : ''}">Perspective</button></span>`
    : '';
  // How the body looks: on the view, beside the views.
  const looks: [string, string, string, string][] = [
    ['thickness', 'heat', 'Thickness', 'Colour the body by wall thickness'],
    ['section', 'section', 'Section', 'Cut through the body to look inside'],
    ['chassis', 'ghost', 'Chassis', 'Show the chassis as a ghost'],
    ['original', 'compare', 'Original', 'Show the model as it came in'],
  ];
  $('#looks').innerHTML = has
    ? `<span class="seg">${looks.map(([v, ic, n, t]) => `<button data-act="look" data-v="${v}" class="${ui.look[v] ? 'on' : ''}" title="${t}"${v === 'chassis' && !project?.chassis ? ' disabled' : ''}>${icon(ic)}${n}</button>`).join('')}</span>`
    : '';
  // The rail: grouped, each tool named with its key on hover; Protect and Mirror with the selection tools.
  $('#strip').hidden = !has;
  const btn = ([id, ic, name, key, what]: [string, string, string, string, string?]) =>
    `<button data-act="pointer" data-v="${id}" class="${ui.pointer === id ? 'on' : ''}" aria-label="${name} (${key})">${icon(ic)}<span class="fly">${name}<kbd>${key}</kbd>${what ? `<small>${what}</small>` : ''}</span></button>`;
  const toggle = (act: string, ic: string, name: string, on: boolean, what: string) =>
    `<button data-act="${act}" class="mode${on ? ' on' : ''}" aria-pressed="${on}" aria-label="${name}">${icon(ic)}<span class="fly">${name}: ${on ? 'on' : 'off'}<small>${what}</small></span></button>`;
  $('#strip').innerHTML = RAIL.map(
    ([g, tools]) =>
      `<span class="rg">${g}</span>${tools.map(btn).join('')}${
        g === 'Select' && project
          ? toggle('protect', 'lock', 'Protect outside', project.protect !== false, 'after Hollow, selecting and smoothing only touch the inside') +
            toggle('mirror', 'mirror', 'Mirror', !!project.mirror, 'selections work on both sides of the centre line')
          : ''
      }`,
  ).join('<i></i>');
  $('#view').classList.toggle('tool', ui.pointer !== 'look');
  // The tool that is on, so a stray drag never surprises.
  const chip = $('#toolchip');
  chip.hidden = !has || ui.pointer === 'look';
  if (!chip.hidden)
    chip.innerHTML = `<b>${esc(pointerName(ui.pointer))}</b> is on${project?.mirror && ['brush', 'lasso', 'connected', 'hammer', 'paint', 'tape', 'post', 'tab'].includes(ui.pointer) ? ' · Mirror on' : ''}${project && shapingQuick() ? ' · <span title="So each stroke is quick, the body is shown without Hollow and the steps after it. They are built again when you put the hammer down.">Hollow left out while shaping</span>' : ''}<button class="btn sm ghost" data-act="pointer" data-v="look" title="Back to Turn and look (Esc)">Stop<kbd>Esc</kbd></button>`;
  renderSelBar();
  renderSectionBar();
}

// What is selected, with what you do to a selection.
function renderSelBar() {
  const bar = $('#selbar');
  bar.hidden = !result || !selectedCount;
  if (bar.hidden) return;
  bar.innerHTML = `<b class="mono">${selectedCount.toLocaleString()}</b> triangles selected${project?.mirror ? ' (mirrored)' : ''}
    <button class="btn sm" data-act="sel-delete" title="Delete the selected triangles (Delete)">${icon('trash')}Delete</button>
    <button class="btn sm" data-act="tool" data-v="smooth">${icon('smooth')}Smooth…</button>
    <button class="btn sm ghost" data-act="sel-grow" title="Take in the triangles beside the selection (+)">${icon('plus')}Grow</button>
    <button class="btn sm ghost" data-act="sel-shrink" title="Let go of the selection's rim (−)">Shrink</button>
    <button class="btn sm ghost" data-act="sel-clear" title="Clear the selection (Esc)">Clear</button>`;
}

function axisRange(axis: string) {
  const b = result!.stats.bounds,
    k = 'xyz'.indexOf(axis);
  return [b.min[k], b.max[k]];
}
const AXIS_NAMES: Record<string, string> = { x: 'Along', y: 'Across', z: 'Height' };

function renderSectionBar() {
  const bar = $('#sectionbar');
  bar.hidden = !(result && ui.look.section);
  if (bar.hidden) return;
  const s = ui.section,
    [lo, hi] = axisRange(s.axis);
  bar.innerHTML = `<span class="eyebrow">Section</span>
    <span class="seg">${['x', 'y', 'z'].map((a) => `<button data-act="section-axis" data-v="${a}" class="${s.axis === a ? 'on' : ''}">${AXIS_NAMES[a]}</button>`).join('')}</span>
    <input type="range" data-field="section-at" min="${lo}" max="${hi}" step="${(hi - lo) / 400}" value="${s.at}">
    <span class="mono" id="section-val" style="min-width:76px">${fmtLen(s.at, project!.units)}</span>
    <button class="btn sm ghost" data-act="section-flip">Flip</button>`;
}

function applySection() {
  if (!result) return;
  if (ui.look.section) {
    const [lo, hi] = axisRange(ui.section.axis);
    ui.section.at = Math.min(hi, Math.max(lo, ui.section.at));
    viewport.setSection(ui.section);
  } else viewport.setSection(glassPanel.section() ?? lampsPanel.section());
}

// ------------------------------------------------------------ the side panel

// The panel's heading: the menu it is in, its name, and a line on what it does.
let panelMenu = '';
function head(title: string, text: string) {
  const pill = result && topicOfTool(secPanel) ? '<button type="button" class="help-pill" data-act="help-here" title="Help for this tool (F1)"><span class="q">?</span>Help<kbd>F1</kbd></button>' : '';
  return `<div class="head">${pill}${panelMenu && panelMenu.toLowerCase() !== String(title).toLowerCase() ? `<span class="eyebrow">${panelMenu}</span>` : ''}<div class="cond">${title}</div>${text ? `<div class="muted">${text}</div>` : ''}</div>`;
}
// A part of a panel that folds: its number and name, and when folded its values in a short line. Open or
// folded stays as you left it while the app runs; o.open is how it starts. o.sw: an on/off switch in its
// header, as { on, act, v } (off, the section shows as off and stays folded).
/** How a folding section starts: n its number, open, and sw an on/off switch in its header. */
interface SecOptions {
  n?: number;
  open?: boolean;
  sw?: { on: boolean; act: string; v?: unknown };
}
const secOpen: Record<string, boolean> = {};
function sec(key: string, title: string, sum: string | null | undefined, body: string, o: SecOptions = {}) {
  const sw = o.sw ? !!o.sw.on : true,
    open = sw && (secOpen[key] ?? o.open ?? !!o.sw);
  return `<div class="sec ${open ? 'open' : ''} ${sw ? '' : 'off'}">
    <div class="sec-hd"><button class="sec-t" data-act="sec" data-v="${esc(key)}" ${sw ? '' : 'disabled'}>${o.n != null ? `<span class="sec-n">${o.n}</span>` : ''}<b>${title}</b><span class="sec-sum">${sum ?? ''}</span>${o.sw ? '' : '<span class="sec-cv">›</span>'}</button>${o.sw ? `<label class="sw" title="${sw ? 'Turn off' : 'Turn on'}"><input type="checkbox" data-act="${o.sw.act}"${o.sw.v != null ? ` data-v="${esc(String(o.sw.v))}"` : ''} ${sw ? 'checked' : ''}><i></i></label>` : ''}</div>
    <div class="sec-bd">${body}</div></div>`;
}
// A section of the open panel: numbered in order, open or folded as you left it on this panel (the first
// one starts open unless o.open says otherwise).
let secN = 0,
  secPanel = '';
const S = (id: string, title: string, sum: string | null | undefined, body: string, o: SecOptions = {}) => {
  secN += 1;
  return sec(`${secPanel}:${id}`, title, sum, body, { n: secN, open: secN === 1 || !!o.sw?.on, ...o });
};
// The panel's longer explanations, in a folded section at the end.
const about = (...notes: (string | false | null | undefined | 0)[]) => {
  const b = notes.filter(Boolean).join('');
  return b ? sec(`${secPanel}:about`, 'How it works', '', b, { open: false }) : '';
};
function numField(field: string, value: unknown, units: string, step = 'any', attrs = '') {
  return `<span class="num"><input data-field="${field}" type="number" step="${step}" value="${value}"${attrs ? ' ' + attrs : ''}>${units ? `<small>${units}</small>` : ''}</span>`;
}

// A number was typed and the next thing is a button: the panel is drawn again only after that click, or the button would be gone under it.
let pressing = false,
  panelOwed = false;
document.addEventListener('pointerdown', (e) => {
  const on = document.activeElement as HTMLElement | null, el = e.target as Element | null;
  pressing = e.button === 0 && !!on && on !== el && on.matches('#panel :is(input, textarea):not([type=range], [type=checkbox])') && !!el?.closest?.('#panel');
}, true);
const letGo = () => {
  pressing = false;
  setTimeout(() => panelOwed && renderPanel());
};
for (const what of ['click', 'pointercancel'] as const) window.addEventListener(what, letGo, true);
// (Let go beside it there is no click.)
window.addEventListener('pointerup', () => setTimeout(() => pressing && letGo(), 60), true);

function renderPanel() {
  if (pressing) return void (panelOwed = true);
  panelOwed = false;
  if (project) chopStays();
  // Picking up or putting down the hammer, or opening or leaving Raise, on a hollowed body: build the body to match.
  queueMicrotask(syncQuick);
  // Leaving Chop top without applying: the body goes back as it was.
  if (!chopOpen()) {
    viewport.previewWarp(null);
    viewport.bandGuide(null);
  }
  const el = $('#panel');
  if (!result) {
    el.innerHTML = project
      ? head('Loading', 'Building the model…')
      : head('Anvil', 'Turn any car model into a light, printable slotcar body. Open an STL to start.');
    return;
  }
  const editing = project!.steps.find((s) => s.id === ui.editStep);
  const panel = editing ? STEP_PANEL[editing.type]! : ui.panel;
  secN = 0;
  secPanel = panel;
  help.follow(topicOfTool(panel));
  guideFollow(panel);
  panelMenu = MENUS.find((m) => m.tools.some(([id]) => id === panel))?.name ?? '';
  el.innerHTML = (({
    bodyshape: (editing?: Step) => editor.shapePanel(editing) + warpSection(),
    featurelayout: editor.layoutPanel,
    home: panelHome,
    extras: panelExtras,
    orient: panelOrient,
    scale: panelScale,
    slice: panelSlice,
    cutoff: panelCutoff,
    select: panelSelect,
    measure: panelMeasure,
    stepinfo: panelStepInfo,
    check: panelCheck,
    fix: panelFix,
    parts: panelParts,
    openings: panelOpenings,
    solid: panelSolid,
    rebuild: panelRebuild,
    symmetry: panelSymmetry,
    panellines: panelLines,
    interior: panelInterior,
    variants: panelVariants,
    text: panelText,
    reduce: panelReduce,
    scansmooth: panelScanSmooth,
    chassis: panelChassis,
    tyres: panelTyres,
    clearance: panelClearance,
    arches: panelArches,
    archflare: panelArchFlare,
    stretch: panelStretch,
    floor: panelFloor,
    hollow: panelHollow,
    hammer: panelHammer,
    paint: panelPaint,
    posts: panelPosts,
    tabs: panelTabs,
    posteditor: panelPostEditor,
    unpost: panelUnpost,
    windows: () => winPanel.panel(),
    buck: () => glassPanel.panel(),
    lamps: () => lampsPanel.panel(),
    smooth: panelSmooth,
    eraser: panelEraser,
    blueprint: panelBlueprint,
    raise: panelRaise,
    chop: panelChop,
    linecut: panelLineCut,
    addshape: panelShape,
    tube: panelTube,
    stamp: panelStamp,
    round: panelRound,
    tape: panelTape,
    addpart: panelAddPart,
    final: panelFinal,
    stepdone: panelStepDone,
  } as Record<string, (editing?: Step<never>) => string>)[panel] ?? panelStepDone)(editing as Step<never> | undefined);
  if (editing) el.insertAdjacentHTML('afterbegin', editor.metadataPanel(editing));
  el.insertAdjacentHTML('afterbegin', guideHead(panel));
  renderGuide();
  drawSeparateParts();
  drawPostMarks(panel === 'posts');
  // (The panel that closes goes first: both draw on the car.)
  if (panel !== 'buck') glassPanel.sync(false);
  if (panel !== 'lamps') lampsPanel.sync(false);
  showWindowsPanel(panel === 'windows');
  const clear = panel === 'buck';
  if (clear && !glassOpen && ui.look.thickness) actions.look('thickness');
  glassOpen = clear;
  if (panel === 'buck') glassPanel.sync(true);
  if (panel === 'lamps' && !lampsPanel.open && ui.look.thickness) actions.look('thickness');
  if (panel === 'lamps') lampsPanel.sync(true);
  drawStepped(panel === 'hollow');
  drawMaster(masterOpen());
  applyGuide();
  drawOpenings(panel === 'openings');
  if (panel === 'floor') floorGuide();
  drawGhost();
  renderFitBar(['chassis', 'tyres', 'arches', 'archflare', 'stretch'].includes(panel));
  // The tool's main button stays in sight at the foot of the column while the panel scrolls.
  const rows = [...el.children].filter((c) => c.classList.contains('row') && c.querySelector('.btn.primary'));
  const foot = rows.at(-1);
  if (foot) foot.classList.add('foot'), el.append(foot);
}

// The Windows panel comes or goes: its glass, names and dots on the car with it.
let windowsOpen = false,
  glassOpen = false;
function showWindowsPanel(on: boolean) {
  if (on && !windowsOpen && ui.look.thickness) actions.look('thickness'); // (the wall's colours would hide the glass)
  windowsOpen = on;
  winPanel.sync(on);
}

function panelHome() {
  const b = result!.stats.bounds.size,
    u = project!.units;
  return `${head('Your body', 'Pick a tool from the menus above, or use the tools on the left of the car.')}
    ${S('size', 'Size', `${fmtLen(b[0], u)} × ${fmtLen(b[1], u)} × ${fmtLen(b[2], u)}`, `<div class="kv">${(['Length', 'Width', 'Height'] as const).map((n, i) => `<div><span>${n}</span><b>${fmtLen(b[i], u)}</b></div>`).join('')}</div>`)}
    ${about('<div class="hint">Right mouse button turns the view while a tool is active, the middle button moves it, the wheel zooms.</div>')}`;
}

function orientStep() {
  return project!.steps.find((s) => s.type === 'orient') as Step<OrientParams> | undefined;
}

function panelOrient() {
  const s = orientStep();
  const p: OrientParams = s?.params ?? { front: '+x', up: '+z' };
  const b = result!.stats.bounds.size,
    u = project!.units;
  const axisButtons = (act: string, current: string, other: string) =>
    `<div class="axes">${AXES.map((a) => `<button data-act="${act}" data-v="${a}" class="${current === a ? 'on' : ''}"${a[1] === other[1] ? ' disabled' : ''}>${a.toUpperCase()}</button>`).join('')}</div>`;
  return `${head('Orient', 'Which way the front and the roof point in the file you opened. Anvil stands the car on its wheels with the front to the left in the side view.')}
    ${s ? '' : '<div class="note warn">There is no Orient step. Choosing a direction adds one.</div>'}
    ${S('dir', 'Direction', `front ${p.front.toUpperCase()} · roof ${p.up.toUpperCase()}${p.mirror ? ' · mirrored' : ''}`, `<div class="f">Front of the car points to${axisButtons('orient-front', p.front, p.up)}</div>
    <div class="f">Roof points to${axisButtons('orient-up', p.up, p.front)}</div>
    <div class="row"><button class="btn sm" data-act="orient-turn" title="Swap the front and the back">Turn around</button><button class="btn sm" data-act="orient-flip" title="Roll the car over onto its wheels">Upside down</button><button class="btn sm${p.mirror ? ' on' : ''}" data-act="orient-mirror" title="Swap left and right">Mirror</button></div>
    ${p.mirror ? '<div class="note warn">Mirrored: the body is a mirror image of the file, so a left-hand drive car becomes right-hand drive. Use it only if the file itself came mirrored.</div>' : ''}`)}
    ${S('straight', 'Straighten', `${round(p.turn ?? 0, 2)}° · ${round(p.tilt ?? 0, 2)}° · ${round(p.lean ?? 0, 2)}°`, `<div class="hint">For a car that sits at an angle in the file. Auto squares it up on all three; check it in the Top, Side and Front views.</div>
      ${[
        ['turn', 'Turn', 'Seen from above', 'Top'],
        ['tilt', 'Tilt', 'Plus lifts the nose', 'Side'],
        ['lean', 'Lean', 'Plus lifts the right side', 'Front'],
      ]
        .map(([k, label, hint, view]) => `<div class="row" title="${hint}; check it in the ${view} view"><span style="width:38px;font-size:12px">${label}</span><button class="btn sm icon" data-act="orient-angle" data-v="${k}:-0.5" title="${label} 0.5° one way">−</button>${numField(`orient-${k}`, p[k as 'turn' | 'tilt' | 'lean'] ?? 0, '°')}<button class="btn sm icon" data-act="orient-angle" data-v="${k}:0.5" title="${label} 0.5° the other way">+</button></div>`)
        .join('')}
      <div class="f">Auto levels<span class="seg"><button data-act="orient-levelon" data-v="resting" class="${ui.orientLevel !== 'keep' ? 'on' : ''}">The line it rests on</button><button data-act="orient-levelon" data-v="keep" class="${ui.orientLevel === 'keep' ? 'on' : ''}">Keep the file's tilt</button></span>
        <span class="hint">Auto stands the car upright on its own mirror plane. It then levels the line its front and rear rest on, or keeps the tilt the file has (for a body drawn with a rake).</span></div>
      <div class="row"><button class="btn sm" data-act="orient-straighten">Auto</button><button class="btn sm ghost" data-act="orient-level">Reset to 0</button></div>`, { open: true })}
    <div class="note">Length ${fmtLen(b[0], u)} · width ${fmtLen(b[1], u)} · height ${fmtLen(b[2], u)}</div>`;
}

const SIZE_NAMES = ['length', 'width', 'height'];
// What Scale › To a size can measure: the body's three sizes, and its wheelbase.
const SCALE_DIMS = [...SIZE_NAMES, 'wheelbase'];

// The model's wheelbase: as typed in, or else between the middles of the two
// wheel arches Anvil finds. NaN while that is being worked out or not found.
function modelWheelbase() {
  if (ui.scale.wheelbase! > 0) return ui.scale.wheelbase!;
  const a = lookup('arches');
  return a?.arches.length === 2 ? a.arches[1].x - a.arches[0].x : NaN;
}
const scaleDimSize = (d: number) => (d === 3 ? modelWheelbase() : result!.stats.bounds.size[d]!);

function scaleFactor() {
  const s = ui.scale;
  if (s.mode === 'from') return s.from! > 0 && s.to > 0 ? s.from! / s.to : NaN;
  if (s.mode === 'length') {
    const want = s.byReal ? realTarget(s.dim ?? 0) : s.length;
    return want! > 0 ? want! / scaleDimSize(s.dim ?? 0) : NaN;
  }
  return s.factor;
}

// The model size a real car's length, width or height comes to at the chosen scale.
function realTarget(d: number) {
  const s = ui.scale;
  return s.real[d]! > 0 && s.realAt > 0 ? s.real[d]! / s.realAt : NaN;
}

// A real car is about 4.4 m long: guess which common scale the file is at.
function guessScale(length: number) {
  const scales = [1, 8, 10, 12, 18, 20, 24, 32, 43, 64, 87, 100];
  const ratio = 4400 / length;
  return scales.reduce((best, s) => (Math.abs(Math.log(s / ratio)) < Math.abs(Math.log(best / ratio)) ? s : best));
}

// Scale › One way only: the final say on one size, the other sizes left as they are.
// Length, width and height scale the body that one way; the wheelbase is
// stretched between the wheel arches, so the arches keep their shape.
function oneWayPlan() {
  const s = ui.scale,
    d = s.oneDim,
    now = scaleDimSize(d),
    want = s.oneTo!;
  if (!(now > 0) || !(want > 0) || Math.abs(want - now) < 1e-6) return null;
  if (d < 3) return { type: 'scale', params: { factor: want / now, along: 'xyz'[d] }, grow: [0, 1, 2].map((k) => (k === d ? want - now : 0)) };
  const a = lookup('arches');
  if (s.wheelbase! > 0 || a?.arches.length !== 2) return null;
  return { type: 'stretch', params: { axis: 'x', amount: round(want - now, 3), ...stretchZone(a), where: stretchOptions().where }, grow: [want - now, 0, 0] };
}

function oneWayBody() {
  const s = ui.scale,
    u = project!.units,
    d = s.oneDim,
    name = SCALE_DIMS[d]!,
    now = scaleDimSize(d);
  const cap = (n: string) => n[0]!.toUpperCase() + n.slice(1);
  const a = lookup('arches');
  const noArches = d === 3 && a && a.arches.length !== 2;
  const c = project!.chassis;
  const how = ({
    0: 'Everything gets longer or shorter, the wheel arches too. To change only the distance between the wheels, choose Wheelbase.',
    1: 'The body gets wider or narrower; its length and height stay as they are.',
    2: 'The body gets higher or lower from the ground up; its length and width stay as they are.',
    3: 'The body is stretched or shortened between the wheel arches: the arches keep their shape, and the length changes by the same amount.',
  } as Record<number, string>)[d];
  return `<div class="hint">Change one size and leave the others as they are: the final say after scaling, such as a wheelbase that must match your chassis.</div>
    <div class="f">Change the<span class="seg">${SCALE_DIMS.map((n, i) => `<button data-act="scale-one-dim" data-v="${i}" class="${d === i ? 'on' : ''}">${cap(n)}</button>`).join('')}</span></div>
    <div class="f">${cap(name)} now<div class="row mono">${now > 0 ? fmtLen(now, u) : '–'}</div></div>
    ${noArches ? '<div class="note warn">Anvil needs to find both wheel arches to stretch between them. Use Length instead.</div>' : ''}
    <div class="f">Make it<div class="row">${numField('scale-one-to', s.oneTo! > 0 ? round(toUnits(s.oneTo!, u)) : '', u)}${d === 3 && c ? `<button class="btn sm ghost" data-act="scale-one-chassis">Match the chassis (${fmtLen(c.wheelbase, u, 1)})</button>` : ''}</div></div>
    <div class="hint">${how}</div>`;
}

// Scale and Hollow: a new Scale step goes before Hollow, so the wall is built
// at the new size and keeps its thickness; ticked, it goes after and the wall
// is scaled with the body. A Scale step already after Hollow says so.
function scaleWallNote(editing: Step<ScaleParams> | undefined, f: number) {
  const steps = project!.steps;
  const h = steps.findIndex((x) => x.type === 'hollow' && x.enabled);
  if (h < 0) return '';
  const wall = (steps[h]!.params as { wall?: number }).wall ?? 0,
    u = project!.units;
  if (editing) {
    const after = steps.findIndex((x) => x.id === editing.id) > h;
    return after ? `<div class="note warn" style="font-weight:400">This Scale step comes after Hollow, so the wall is scaled too${wall && Number.isFinite(f) ? `: ${fmtLen(wall, u)} becomes ${fmtLen(wall * f, u)}` : ''}. To keep the wall's thickness, remove it and scale again.</div>` : '';
  }
  return `<label class="chk"><input type="checkbox" data-act="scale-with-wall" ${ui.scale.withWall ? 'checked' : ''}>Scale the wall too</label>
    <div class="hint">${ui.scale.withWall ? `The step goes after Hollow: the ${fmtLen(wall, u)} wall${Number.isFinite(f) && f > 0 ? ` becomes ${fmtLen(wall * f, u)}` : ' is scaled with the body'}.` : `The step goes before Hollow, so the wall is built at the new size and stays ${fmtLen(wall, u)} thick.`}</div>`;
}

function panelScale(editing?: Step<ScaleParams>) {
  const s = ui.scale,
    u = project!.units,
    size = result!.stats.bounds.size;
  if (editing) {
    // A step is changed by its factor; the panel goes back to the way it was after.
    if (s.mode !== 'factor') s.back = s.mode;
    s.mode = 'factor';
    if (s.editingId !== editing.id) {
      s.factor = editing.params.factor;
      s.editingId = editing.id;
    }
  } else {
    s.editingId = null;
    if (s.back) [s.mode, s.back] = [s.back, null];
  }
  if (s.from == null) s.from = guessScale(size[0]);
  const f = scaleFactor();
  const modeSeg = `<span class="seg"><button data-act="scale-mode" data-v="from" class="${s.mode === 'from' ? 'on' : ''}">From a scale</button><button data-act="scale-mode" data-v="length" class="${s.mode === 'length' ? 'on' : ''}" title="To a length, width or height">To a size</button><button data-act="scale-mode" data-v="factor" class="${s.mode === 'factor' ? 'on' : ''}">By a factor</button><button data-act="scale-mode" data-v="one" class="${s.mode === 'one' ? 'on' : ''}" title="Change one size and leave the others">One way only</button></span>`;
  let body = '';
  if (s.mode === 'from')
    body = `<div class="f">The file is at<div class="row">1 : ${numField('scale-from', s.from, '')}<span class="muted">${s.from === guessScale(size[0]) ? 'guessed from its length' : '1 = real car size'}</span></div></div>
      <div class="f">Make it<div class="row">1 : ${numField('scale-to', s.to, '')}<span class="seg">${[24, 32, 43, 64].map((n) => `<button data-act="scale-to" data-v="${n}" class="${s.to === n ? 'on' : ''}">1:${n}</button>`).join('')}</span></div></div>`;
  else if (s.mode === 'length') {
    const d = s.dim ?? 0,
      name = SCALE_DIMS[d]!,
      now = scaleDimSize(d);
    const cap = (n: string) => n[0]!.toUpperCase() + n.slice(1);
    body = `<div class="f">Measure the<span class="seg">${SCALE_DIMS.map((n, i) => `<button data-act="scale-dim" data-v="${i}" class="${d === i ? 'on' : ''}">${cap(n)}</button>`).join('')}</span></div>
      ${
        d === 3
          ? `<div class="f">Wheelbase now<div class="row">${numField('scale-wheelbase', now > 0 ? round(toUnits(now, u)) : '', u)}<span class="muted">${ui.scale.wheelbase! > 0 ? 'as you typed it' : now > 0 ? 'between the middles of the wheel arches' : lookups.arches.busy ? 'finding the wheel arches…' : 'no wheel arches found: measure it with Measure › distance and type it here'}</span></div></div>`
          : `<div class="f">${cap(name)} now<div class="row mono">${fmtLen(size[d]!, u)}</div></div>`
      }
      <div class="f">Set it from<span class="seg"><button data-act="scale-real" data-v="0" class="${s.byReal ? '' : 'on'}">The model size</button><button data-act="scale-real" data-v="1" class="${s.byReal ? 'on' : ''}">The real car</button></span></div>`;
    if (!s.byReal) body += `<div class="f">Make the ${name}<div class="row">${numField('scale-length', s.length ? round(toUnits(s.length, u)) : '', u)}</div></div>`;
    else {
      const t = realTarget(d);
      body += `<div class="f">The real car's ${name}<div class="row">${numField('scale-real-size', s.real[d] ? round(toUnits(s.real[d]!, u)) : '', u)}<span class="muted">from its spec sheet</span></div></div>
      <div class="f">At<div class="row">1 : ${numField('scale-real-at', s.realAt, '')}<span class="seg">${[24, 32, 43, 64].map((n) => `<button data-act="scale-real-at" data-v="${n}" class="${s.realAt === n ? 'on' : ''}">1:${n}</button>`).join('')}</span></div></div>
      <div class="f">Makes the ${name}<div class="row mono">${t > 0 ? fmtLen(t, u) : '–'}</div></div>`;
      // The other sizes, set beside the real car's when those are known: a model
      // that is not true to the car shows here, and is not stretched to fit.
      const f = t / now;
      const others = [0, 1, 2, 3].filter((k) => k !== d);
      body += others.map((k) => `<div class="f">The real car's ${SCALE_DIMS[k]}<div class="row">${numField(`scale-real-other-${k}`, s.real[k] ? round(toUnits(s.real[k]!, u)) : '', u)}<span class="muted">to compare, if you have it</span></div></div>`).join('');
      const diff = others.filter((k) => s.real[k]! > 0 && t > 0 && scaleDimSize(k) > 0).map((k) => {
        const got = scaleDimSize(k) * f, want = realTarget(k), off = (got / want - 1) * 100;
        return `${cap(SCALE_DIMS[k]!)} ${fmtLen(got, u)}, the real car gives ${fmtLen(want, u)}${Math.abs(off) >= 1 ? ` (${off > 0 ? '+' : ''}${round(off, 1)}%)` : ''}`;
      });
      if (diff.length) body += `<div class="hint">${diff.join('<br>')}. Only the ${name} sets the scale, so the body keeps its shape.</div>`;
    }
  }
  else if (s.mode === 'one') body = oneWayBody();
  else body = `<div class="f">Multiply ${editing?.params.along ? `the ${SIZE_NAMES['xyz'.indexOf(editing.params.along)]}` : 'every size'} by<div class="row">${numField('scale-factor', s.factor, '×')}</div></div>`;
  if (s.mode === 'one' && !editing) {
    const plan = oneWayPlan(),
      d = s.oneDim,
      name = SCALE_DIMS[d];
    const after = plan ? `New size: ${fmtLen(size[0] + plan.grow[0]!, u)} long, ${fmtLen(size[1] + plan.grow[1]!, u)} wide, ${fmtLen(size[2] + plan.grow[2]!, u)} high${d === 3 ? `, wheelbase ${fmtLen(s.oneTo!, u)}` : ''}` : '';
    return `${head('Scale', 'Make the body the right size for your scale.')}
    ${modeSeg}${S('one', 'One way only', s.oneTo! > 0 ? `${name} to ${fmtLen(s.oneTo!, u)}` : name!, body)}
    ${plan ? `<div class="note">${after}</div>` : ''}${plan?.type === 'scale' ? scaleWallNote(undefined, (plan.params as { factor: number }).factor) : ''}
    <div class="row"><button class="btn primary sm" data-act="scale-one-apply"${plan ? '' : ' disabled'}>Set the ${name}</button></div>
    ${about('<div class="hint">Measure › distance can also set the scale from a known length.</div>')}`;
  }
  const ok = Number.isFinite(f) && f > 0;
  const preview = editing
    ? ''
    : `<div class="note">${ok ? `New size: ${fmtLen(size[0] * f, u)} long, ${fmtLen(size[1] * f, u)} wide, ${fmtLen(size[2] * f, u)} high · ×${round(f, 4)}` : 'Enter the numbers above.'}</div>`;
  const title = ({ from: 'From a scale', length: 'To a size', factor: 'By a factor' } as Record<string, string>)[s.mode]!;
  const sum = s.mode === 'from' ? `1:${s.from} → 1:${s.to}` : ok ? `×${round(f, 4)}` : '';
  return `${head(editing ? 'Change scale step' : 'Scale', 'Make the body the right size for your scale.')}
    ${editing ? '' : modeSeg}
    ${S(s.mode, title, sum, body)}${preview}${scaleWallNote(editing, f)}
    <div class="row"><button class="btn primary sm" data-act="scale-apply"${ok ? '' : ' disabled'}>${editing ? 'Update step' : 'Scale'}</button>${editing ? '<button class="btn ghost sm" data-act="stop-edit">Done</button>' : ''}</div>
    ${editing ? '' : about('<div class="hint">Measure › distance can also set the scale from a known length.</div>')}`;
}

const KEEP_NAMES: Record<string, Record<string, string>> = {
  x: { below: 'Front', above: 'Back' },
  y: { below: 'Left side', above: 'Right side' },
  z: { below: 'Below', above: 'Above' },
};

// ------------------------------------------------------------ cut off

function panelCutoff(editing?: Step<CutoffParams>) {
  const s = ui.cutoff,
    u = project!.units;
  if (editing && s.editingId !== editing.id) {
    Object.assign(s, { mirror: false, open: false, split: null }, structuredClone(editing.params), { active: 0, editingId: editing.id });
  }
  if (!editing) s.editingId = null;
  const placing = ui.pointer === 'cutplace';
  const splitting = !!s.split;
  const intro = `${head(editing ? 'Change cut off step' : 'Cut off', splitting ? 'Split off a part such as a wing or a mirror to print on its own.' : 'Take off a part such as a mirror or a spoiler.')}
    <span class="seg"><button data-act="cut-action" data-v="cut" class="${splitting ? '' : 'on'}">Cut off</button><button data-act="cut-action" data-v="split" class="${splitting ? 'on' : ''}">Split off</button></span>`;
  const how = about(
    `<div class="hint">${splitting ? 'Put a small cutting plane across where the part joins the body. It comes off as its own piece, with locating pins so it glues back in the same place.' : 'Put a small cutting plane across where the part joins the body: only what the plane cuts free goes, the rest stays.'}</div>`,
    '<div class="hint">Works best before Hollow: on a hollow body the cut is closed with a ring.</div>',
  );
  const finding = ui.pointer === 'cutneck';
  const placeBtn = (label: string) =>
    placing
      ? `<div class="note">Click on the model where the part joins the body. <button class="btn sm ghost" data-act="cut-place-stop">Cancel</button></div><div class="row"><button class="btn sm" data-act="cut-find" title="Click on the part: Anvil finds where it joins the body">${icon('target')}Find the part instead</button></div>`
      : finding
        ? `<div class="note">Click on the part (the mirror, the spoiler): Anvil follows it out to the crease where it joins the body and puts the plane across that joint. <button class="btn sm ghost" data-act="cut-place-stop">Cancel</button></div>`
        : `<button class="btn sm${s.cuts.length ? '' : ' primary'}" data-act="cut-find" title="Click on the part: Anvil finds where it joins the body">${icon('target')}Find the part</button><button class="btn sm ghost" data-act="cut-place">${icon('cutoff')}${label}</button>`;
  if (!s.cuts.length) return `${intro}<div class="row">${placeBtn('Place a cutting plane')}</div>${how}`;
  s.active = Math.min(s.active, s.cuts.length - 1);
  const c = s.cuts[s.active]!;
  const pv = editing ? null : cutViewNow('cut');
  const status = editing ? '<div class="note">Change the planes, then Update step. The red part shows before a new cut only.</div>' : cutStatus(pv);
  const planes = `${s.cuts.length > 1 || !placing ? `<div class="f">Cutting planes<div class="row"><span class="seg">${s.cuts.map((_, i) => `<button data-act="cut-pick" data-v="${i}" class="${i === s.active ? 'on' : ''}">${i + 1}</button>`).join('')}</span>${placeBtn('Add one')}${s.cuts.length > 1 ? `<button class="btn sm ghost icon" data-act="cut-remove" title="Remove plane ${s.active + 1}">${icon('x')}</button>` : ''}</div></div>` : placeBtn('')}
    <div class="f">Drag in the view to<span class="seg">${[['translate', 'Move'], ['rotate', 'Turn'], ['scale', 'Size']].map(([m, n]) => `<button data-act="cut-mode" data-v="${m}" class="${s.mode === m ? 'on' : ''}">${n}</button>`).join('')}</span></div>
    <label class="chk"><input type="checkbox" data-field="cut-mirror" ${s.mirror ? 'checked' : ''}>Cut the other side too (mirrors)</label>
    ${splitting ? '' : `<label class="chk"><input type="checkbox" data-field="cut-open" ${s.open ? 'checked' : ''}>Leave the cut open</label>`}`;
  const plane = `<div class="f">Size<div class="row">${numField('cut-w', round(toUnits(c.w, u), 2), u)}<span class="muted">×</span>${numField('cut-h', round(toUnits(c.h, u), 2), u)}</div></div>
    <div class="f">Push along the arrow<div class="row"><button class="btn sm icon" data-act="cut-push" data-v="-0.2" title="Move ${aboutLen(0.2)} back">−</button><span class="muted">${aboutLen(0.2)}</span><button class="btn sm icon" data-act="cut-push" data-v="0.2" title="Move ${aboutLen(0.2)} on">+</button><button class="btn sm" data-act="cut-flip">Flip side</button></div><div class="hint">The arrow points to the part that goes.</div></div>`;
  const n = s.cuts.length;
  return `${intro}
    ${S('planes', 'Planes', `${n} plane${n === 1 ? '' : 's'}${s.mirror ? ' · mirrored' : ''}${!splitting && s.open ? ' · open' : ''}`, planes)}
    ${S('plane', `Plane ${s.active + 1}`, `${fmtLen(c.w, u, 1)} × ${fmtLen(c.h, u, 1)}`, plane, { open: true })}
    ${splitting ? splitOptions(s.split!) : ''}
    <div style="display:contents" id="cut-status">${status}</div>
    ${editing ? stepWarnings(editing) : ''}
    <div class="row"><button class="btn primary sm" data-act="cut-apply"${!editing && pv?.error ? ' disabled' : ''}>${editing ? 'Update step' : splitting ? 'Split off' : 'Cut off'}</button>${editing ? '<button class="btn ghost sm" data-act="stop-edit">Done</button>' : ''}</div>
    ${how}`;
}

// What a cut off will take, or why it cannot be made.
const cutStatus = (pv: CutView | null) =>
  pv?.error
    ? `<div class="note warn">${esc(pv.error)}</div>`
    : pv
      ? `<div class="note">The part shown in red ${ui.cutoff.split ? 'is split off' : 'goes'}: ${pv.share < 0.001 ? 'under 0.1' : round(pv.share * 100, 1)}% of the model.</div>`
      : cutLook.asking || ui.busy
        ? '<div class="note">Looking at what goes…</div>'
        : '<div class="note">Move the plane to see what goes.</div>';

// Pins and the gap for Split off, and its glue tabs: two sections.
function splitOptions(o: SplitOptions) {
  const u = project!.units;
  const f = (key: 'diameter' | 'length' | 'clearance', label: string) => `<span class="fx">${label}${numField(`cut-pin-${key}`, round(toUnits(o[key]!, u), 2), u)}</span>`;
  const pins = `<div class="f">Locating pins<span class="seg">${[[0, 'None'], [1, 'One'], [2, 'Two']].map(([n, l]) => `<button data-act="cut-pins" data-v="${n}" class="${o.count === n ? 'on' : ''}">${l}</button>`).join('')}</span></div>
    ${o.count ? `<div class="g2">${f('diameter', 'Pin diameter')}${f('length', 'Pin length')}${f('clearance', 'Room round the pin')}</div>
    <div class="f">Pins on<span class="seg">${[['auto', 'Auto'], ['body', 'The body'], ['part', 'The part']].map(([k, l]) => `<button data-act="cut-pin-on" data-v="${k}" class="${o.on === k ? 'on' : ''}">${l}</button>`).join('')}</span>
      <span class="hint">The hole goes in the other side. Auto puts the hole where there is most room behind it.</span></div>` : ''}
    <div class="f">Move the part away by<div class="row">${numField('cut-pin-gap', round(toUnits(o.gap!, u), 2), u)}</div></div>`;
  return `${S('pins', 'Pins', o.count ? `${o.count} pin${o.count === 1 ? '' : 's'}` : 'none', pins, { open: true })}
    ${S('glue', 'Glue tabs', glueSum('cut'), glueSection('cut', [['body', 'The body'], ['part', 'The part']], ui.cutoff.editingId ? null : cutViewNow('cut')), { open: !!glueOf('cut') })}`;
}

/** A round size in a hint, in the user's units. */
const aboutLen = (mm: number) => shortLen(mm, project!.units);
// A step's warnings, as notes.
// Details set below what the printer shows (see printsize.ts), from the Printing setting.
const sizeNotes = (type: string, params: unknown) => sizeWarnings(type, params, printOf(), aboutLen).map((w) => `<div class="note warn">${esc(w)}</div>`).join('');
const stepWarnings = (step: Step<object>) => (result!.results.find((r) => r.id === step.id)?.info?.warnings ?? []).map((w) => `<div class="note warn">${inUnits(esc(w))}</div>`).join('');

function cutoffParams() {
  const s = ui.cutoff;
  return { cuts: structuredClone(s.cuts), ...(s.mirror ? { mirror: true } : {}), ...(s.split ? { split: structuredClone(s.split) } : s.open ? { open: true } : {}) };
}

// What the cut would do, as the engine says: the step itself, up to where it would cut (its
// query cutview). Asked again when a setting changes, one question at a time, and the last
// answer about this body is shown until the next one is there.
const cutLook: { body: string; key: string; asking: boolean; value: CutView | null } = { body: '', key: '', asking: false, value: null };
function cutViewNow(owner: 'slice' | 'cut'): CutView | null {
  if (!result) return null;
  const params: Partial<SliceParams> & Partial<CutoffParams> = owner === 'slice' ? sliceParams() : cutoffParams();
  if (owner === 'slice' ? !params.glue?.tabs?.length : !params.cuts?.length) return null;
  const body = `${buildToken}|${owner}`, key = JSON.stringify([body, params]);
  if (cutLook.key !== key && !cutLook.asking && !ui.busy) void askCutView(owner, params, body, key);
  return cutLook.body === body ? cutLook.value : null;
}
async function askCutView(owner: 'slice' | 'cut', params: object, body: string, key: string) {
  cutLook.asking = true;
  let none = false;
  const value: CutView = { faces: null, share: 0, pieces: [], warnings: [], error: null };
  const tape = project!.steps.filter((s) => s.enabled && s.type === 'tape').flatMap((s) => (s.params as { spots?: TapeSpot[] }).spots ?? []);
  try {
    // (When the body has to be built again first, this answer is of that build, and cutTold asks once more.)
    const r = await onBody('engineQuery', { name: 'cutview', params: { type: owner === 'slice' ? 'slice' : 'cutoff', params, tape } });
    if (!r) throw Error('This needs Anvil\'s engine, and it is not running. Restart Anvil.');
    const said = r.value as { error: string | null; share: number; warnings: string[] };
    Object.assign(value, { share: said.share, warnings: said.warnings, error: said.error, faces: r.bytes?.length ? r.bytes : null });
    if (r.numbers?.length) value.pieces.push({ positions: r.numbers, indices: Array.from({ length: r.numbers.length / 3 }, (_, i) => i) });
  } catch (e) {
    value.error = (e as Error).message;
    // Stopped, or the engine stopped by itself: that says nothing about the cut. It is asked again when a setting
    // changes or the body is built, and not at once: the user just ended it.
    none = !loaded || cutShort(e);
  }
  Object.assign(cutLook, none ? { asking: false, body: '', key: ui.busy ? '' : JSON.stringify([`${buildToken}|${owner}`, params]), value: null } : { asking: false, body, key, value });
  cutTold();
}
// The answer put in the view and in the panel. Only the notes and the button change, so that a
// field in use stays under the hand. When the settings changed meanwhile, or the other of the
// two tools is open now, this asks again.
function cutTold() {
  if (!result || ui.editStep || (ui.panel !== 'slice' && ui.panel !== 'cutoff')) return;
  // (not between pressing and letting go of a button: it would move away from under the hand)
  if (pressing) return void setTimeout(cutTold, 80);
  const pv = cutViewNow(ui.panel === 'slice' ? 'slice' : 'cut');
  const put = (id: string, html: string) => {
    const el = document.getElementById(id);
    if (el) el.innerHTML = html;
  };
  put('glue-notes', glueNotes(ui.panel, pv));
  if (ui.panel === 'cutoff') {
    put('cut-status', cutStatus(pv));
    const go = document.querySelector<HTMLButtonElement>('#panel [data-act="cut-apply"]');
    if (go) go.disabled = !!pv?.error;
  }
  applyGuide();
}

// A new plane where the model was clicked, standing just off the surface and
// facing out of it.
// Body shaping by the outline (Anvil 2.0): points of the body dragged to new
// places in a straight-on view; the engine bends the body there with a smooth
// warp, the details riding along. With Keep the arches round the wheel arches stay
// as they are, and the bend fades out towards them (the engine looks for them itself).
type WarpUi = Required<Pick<BendParams, 'handles' | 'reach' | 'keep'>> & { view: 'side' | 'top' | 'front'; from: Vec3 | null };
let warpUi: WarpUi | null = null;
function warpOptions(): WarpUi {
  warpUi ??= { view: 'side', handles: [], reach: round((result?.stats.bounds.size[0] ?? 100) * 0.15, 1), keep: true, from: null };
  return warpUi;
}
function warpSection() {
  if (!result) return '';
  const o = warpOptions(),
    u = project!.units;
  const views: [WarpUi['view'], string][] = [['side', 'Side'], ['top', 'Top'], ['front', 'Front']];
  const picking = ui.pointer === 'warpfrom' || ui.pointer === 'warpto';
  const list = o.handles.length
    ? `<div class="plist">${o.handles.map((h, i) => `<div class="prow"><span><b>Point ${i + 1}</b><small>moved ${fmtLen(Math.hypot(h.to[0] - h.from[0], h.to[1] - h.from[1], h.to[2] - h.from[2]), u, 2)}</small></span><button class="btn sm icon ghost" data-act="warp-remove" data-v="${i}" title="Take this point out">${icon('trash')}</button></div>`).join('')}</div>`
    : '';
  return S('outline', 'Shape by the outline', o.handles.length ? `${o.handles.length} point${o.handles.length === 1 ? '' : 's'}` : '', `<div class="hint">Drag points of the body to where you want them, seen from the side, the top or the front: the body bends there smoothly, its details riding along unchanged.</div>
    <div class="f">Look from<span class="seg">${views.map(([v, n]) => `<button data-act="warp-view" data-v="${v}" class="${o.view === v ? 'on' : ''}">${n}</button>`).join('')}</span></div>
    ${picking ? `<div class="note">${ui.pointer === 'warpfrom' ? 'Click the point of the body to move.' : 'Now click where it goes.'}</div><button class="btn sm ghost" data-act="pointer" data-v="look">Cancel</button>` : `<div class="row"><button class="btn sm" data-act="warp-pick">${icon('move')}Drag a point</button></div>`}
    ${list}
    <div class="g2"><span class="fx">Reach${numField('warp-reach', round(toUnits(o.reach, u), 1), u)}</span></div>
    <label class="chk"><input type="checkbox" data-field="warp-keep" ${o.keep ? 'checked' : ''}>Keep the arches round</label>
    <div class="hint">Reach: how far round each point the body bends with it. Keep the arches round: the wheel arches stay exactly as they are, and nothing beside them moves further than you drag.</div>
    <div class="row"><button class="btn primary sm" data-act="warp-apply"${o.handles.length ? '' : ' disabled'}>Bend the body</button></div>`, { open: true });
}
function warpClick(e: PointerEvent, hit: PickHit | null) {
  const o = warpOptions();
  if (ui.pointer === 'warpfrom') {
    if (!hit) return;
    o.from = hit.point.toArray().map((x) => round(x, 3)) as Vec3;
    setPointer('warpto');
    return renderPanel();
  }
  const q = viewport.onAxisPlane(e, o.view);
  if (!q || !o.from) return;
  // On the plane of the view through the picked point: its depth into the view stays.
  const [, , depth] = VIEW_AXES[o.view];
  const to = q.map((x, k) => (k === depth ? o.from![k]! : round(x, 3))) as Vec3;
  o.handles.push({ from: o.from, to });
  o.from = null;
  setPointer('warpfrom');
  renderPanel();
}

// Cut off, Find the part (Anvil 2.0): the engine follows the clicked part out
// to the crease where it joins the body; the cutting plane goes across it.
async function findNeckAt(hit: PickHit) {
  setPointer('look');
  toast('Finding where the part joins the body…');
  const r = await call('engineQuery', { name: 'neck', params: { at: hit.point.toArray(), normal: hit.normal.toArray() } }).catch((e: Error) => (toast(e.message, 'bad'), null));
  const v = r?.value as { at?: number[]; normal?: number[]; up?: number[]; w?: number; h?: number; error?: string } | undefined;
  if (!r) return toast('Find the part needs the engine: place the plane by hand.', 'bad'), renderPanel();
  if (!v?.at || v.error) return toast(v?.error ?? 'No neck found: place the plane by hand.', 'bad'), renderPanel();
  const q = (x: number) => round(x, 4);
  ui.cutoff.cuts.push({ at: v.at.map(q), normal: v.normal!.map(q), up: v.up!.map(q), w: round(v.w!, 2), h: round(v.h!, 2) });
  ui.cutoff.active = ui.cutoff.cuts.length - 1;
  ui.cutoff.mode = 'translate';
  toast('The plane is across where the part joins the body, just on the part\'s side. Move, turn or size it if needed.');
  renderPanel();
  applyGuide();
}

function placeCut(hit: PickHit) {

  const n = hit.normal.clone().normalize();
  const len = result!.stats.bounds.size[0];
  const at = hit.point.clone().addScaledVector(n, len * 0.006);
  const up = Math.abs(n.z) > 0.9 ? [1, 0, 0] : [0, 0, 1];
  const side = round(Math.max(2, len * 0.06), 2);
  const r = (x: number) => round(x, 4);
  ui.cutoff.cuts.push({ at: at.toArray().map(r), normal: n.toArray().map(r), up, w: side, h: side });
  ui.cutoff.active = ui.cutoff.cuts.length - 1;
  ui.cutoff.mode = 'translate';
  setPointer('look');
  renderPanel();
  applyGuide();
}

function cutChanged(cut: CutterPlane) {
  ui.cutoff.cuts[ui.cutoff.active] = cut as Cut;
  renderPanel();
  applyGuide();
}

// A tilted cut slopes along one of the other two directions, about the
// middle of the model in that direction.
const SLICE_LEAN: Record<string, string> = { x: 'z', y: 'z', z: 'x' };
const LEAN_NAMES: Record<string, string> = { x: 'length', y: 'width', z: 'height' };
const LEAN_END: Record<string, string> = { x: 'back', y: 'right side', z: 'top' };
const AXIS_ENDS: Record<string, string[]> = { x: ['front', 'back'], y: ['left side', 'right side'] };
function tiltHint({ axis, tilt, lean }: { axis: string; tilt: number; lean: string }) {
  if (axis === 'z') return `${tilt > 0 ? 'Higher' : 'Lower'} toward the ${LEAN_END[lean]}.`;
  return `Leans toward the ${AXIS_ENDS[axis]![tilt > 0 ? 1 : 0]} at the ${LEAN_END[lean]}.`;
}
function slicePivot(lean: string) {
  const [lo, hi] = axisRange(lean);
  return round((lo + hi) / 2, 4);
}
function sliceParams() {
  const { axis, at, keep, cap, gap, tilt, lean, pivot } = ui.slice;
  return {
    axis,
    at: round(at, 4),
    keep,
    ...(cap ? { cap: true } : {}),
    ...(keep === 'both' ? { gap: round(gap ?? 10, 3) } : {}),
    ...(tilt ? { tilt: round(tilt, 2), lean, pivot: pivot ?? slicePivot(lean) } : {}),
    ...(keep === 'both' && (ui.slice.joint ?? 'tabs') === 'tabs' && ui.slice.glue?.tabs?.length ? { glue: structuredClone(ui.slice.glue) } : {}),
    ...(keep === 'both' && ui.slice.joint && ui.slice.joint !== 'tabs' ? sliceJointParams() : {}),
  };
}
// Slice, both kept (Anvil 2.0): the joint's settings for the engine; the wall
// from the Hollow step, for the lap joint's lip.
function sliceJointParams() {
  const s = ui.slice;
  const wall = (project!.steps.find((x) => x.type === 'hollow' && x.enabled)?.params as { wall?: number } | undefined)?.wall ?? 1;
  return {
    joint: s.joint,
    clearance: round(s.clearance ?? 0.15, 3),
    ...(s.joint === 'lap' ? { wall: round(wall, 3), lapDepth: round(s.lapDepth ?? Math.max(1.5, wall * 2), 3) } : {}),
    ...(s.joint === 'pins' ? { pins: s.pins ?? 3, pinDiameter: round(s.pinDiameter ?? 1, 3), pinLength: round(s.pinLength ?? 2, 3) } : {}),
  };
}
function sliceJointField(u: Project['units']) {
  const s = ui.slice,
    j = s.joint ?? 'tabs';
  const wall = (project!.steps.find((x) => x.type === 'hollow' && x.enabled)?.params as { wall?: number } | undefined)?.wall ?? 1;
  return `<div class="f">Joint<span class="seg">${[['plain', 'Plain'], ['tabs', 'Glue tabs'], ['lap', 'Lap'], ['pins', 'Pins']].map(([k, n]) => `<button data-act="slice-joint" data-v="${k}" class="${j === k ? 'on' : ''}">${n}</button>`).join('')}</span></div>
    ${j === 'lap' ? `<div class="g2"><span class="fx">Lip length${numField('slice-lapdepth', round(toUnits(s.lapDepth ?? Math.max(1.5, wall * 2), u), 2), u)}</span><span class="fx">Fit clearance${numField('slice-clearance', round(toUnits(s.clearance ?? 0.15, u), 3), u)}</span></div>` : ''}
    ${j === 'pins' ? `<div class="g3"><span class="fx">Pins${numField('slice-pins', s.pins ?? 3, '')}</span><span class="fx">Diameter${numField('slice-pindia', round(toUnits(s.pinDiameter ?? 1, u), 2), u)}</span><span class="fx">Length${numField('slice-pinlen', round(toUnits(s.pinLength ?? 2, u), 2), u)}</span></div><div class="g2"><span class="fx">Fit clearance${numField('slice-clearance', round(toUnits(s.clearance ?? 0.15, u), 3), u)}</span></div>` : ''}
    <div class="hint">${j === 'plain' ? 'Plain: the two cut faces meet, to glue flat.' : j === 'tabs' ? 'Glue tabs: strips inside the wall that stick out past the cut, as below.' : j === 'lap' ? 'Lap: a lip on one piece (the inner half of the wall) slides into a step in the other, so the two line up and have more to glue to. With the engine, on a closed body.' : 'Pins: pins on one piece into holes in the other, each with a small boss behind it inside the body, so they fit on a thin wall. With the engine, on a closed body.'}</div>`;
}
function sliceBestSection(u: Project['units']) {
  const s = ui.slice,
    b = s.best && s.best.key === `${buildToken}|${s.axis}` ? s.best : null;
  const rows = b?.list.length
    ? `<div class="plist">${b.list.map((p, i) => `<div class="prow"><span><b>${i + 1}. at ${fmtLen(p.at, u, 1)}</b><small>section ${fmtArea(p.area, u)} · ${p.rings === 1 ? 'one outline' : `${p.rings} outlines`} · pieces ${fmtLen(p.at - b.lo, u, 0)} and ${fmtLen(b.hi - p.at, u, 0)} long</small></span><button class="btn sm ghost" data-act="slice-use" data-v="${p.at}">Use</button></div>`).join('')}</div>`
    : b?.error
      ? `<div class="note warn" style="font-weight:400">${esc(b.error)}</div>`
      : '';
  return `<div class="hint">Anvil sweeps the plane through the body and marks where the section is smallest and simplest (one ring of wall, not windows and details): the easiest cut to glue, and the strongest joint. Each says how long the two pieces are, to see which fits your printer.</div>
    <div class="row"><button class="btn sm" data-act="slice-best">${icon('slice')}Find the best places</button></div>${rows}`;
}


// ------------------------------------------------------------ glue tabs

// Where a cut's glue tabs live: the slice's, or the split's.
const glueOf = (owner: string) => (owner === 'slice' ? ui.slice.glue : ui.cutoff.split?.glue) as Glue | null | undefined;
function setGlue(owner: string, g: Glue | null) {
  if (owner === 'slice') ui.slice.glue = g;
  else if (ui.cutoff.split) ui.cutoff.split.glue = g as CutGlue | null;
}

// The Glue tabs part of a panel. sides: [[value, name], …] for "Tabs on".
function glueSection(owner: string, sides: string[][], preview: CutView | null) {
  const g = glueOf(owner),
    u = project!.units;
  const on = `<label class="chk"><input type="checkbox" data-field="glue-${owner}-on" ${g ? 'checked' : ''}>Glue tabs inside the cut</label>`;
  if (!g)
    return `${on}<div class="hint">Strips on the inside of the wall that stick out past the cut: the other piece slides over them, lines up, and has more to glue to.</div>`;
  const cutLabel = (t: CutGlueTab) => (owner === 'cut' && ui.cutoff.cuts.length > 1 ? ` · plane ${(t.k ?? 0) + 1}` : '');
  const f = (key: keyof GlueShape, label: string) => `<span class="fx">${label}${numField(`glue-${owner}-${key}`, round(toUnits(g[key]!, u), 2), u)}</span>`;
  return `${on}
    <div class="f">Tabs on<span class="seg">${sides.map(([v, n]) => `<button data-act="glue-side" data-v="${owner}|${v}" class="${g.on === v ? 'on' : ''}">${n}</button>`).join('')}</span></div>
    <div class="row"><span class="num" style="width:64px"><input data-field="glue-${owner}-count" type="number" min="1" max="24" step="1" value="${g.count ?? 4}"></span><button class="btn sm" data-act="glue-spread" data-v="${owner}">Spread evenly</button><button class="btn sm ghost" data-act="glue-add" data-v="${owner}">${icon('plus')}Add a tab</button></div>
    ${g.tabs.length ? `<div class="plist">${g.tabs
      .map(
        (t, i) => `<div class="prow"><span><b>Tab ${i + 1}</b><small>along the cut${cutLabel(t)}</small></span><input type="range" data-field="glue-${owner}-pos-${i}" min="0" max="1000" step="1" value="${Math.round(t.s * 1000)}" style="width:110px"><button class="btn sm icon ghost" data-act="glue-remove" data-v="${owner}|${i}" title="Remove this tab">${icon('trash')}</button></div>`,
      )
      .join('')}</div>` : '<div class="hint">No tabs yet: spread some evenly, or add one.</div>'}
    <div class="g2">${f('width', 'Width')}${f('reach', 'Reach past the cut')}${f('thick', 'Thickness')}${f('clearance', 'Room for the other wall')}</div>
    <div class="hint">The tabs show in amber on the car. Slide a tab to move it along the cut.</div>
    <div style="display:contents" id="glue-notes">${glueNotes(owner, preview)}</div>`;
}
// What the engine says about the tabs.
const glueNotes = (owner: string, pv: CutView | null) => [...(owner === 'slice' && pv?.error ? [pv.error] : []), ...(pv?.warnings ?? [])].map((w) => `<div class="note warn">${esc(w)}</div>`).join('');
// The Glue tabs section's folded line.
function glueSum(owner: string) {
  const g = glueOf(owner);
  return g ? `${g.tabs.length} tab${g.tabs.length === 1 ? '' : 's'}` : 'off';
}

function panelSlice(editing?: Step<SliceParams>) {
  const s = ui.slice,
    u = project!.units;
  if (editing && s.editingId !== editing.id) Object.assign(s, { tilt: 0, cap: false, gap: 10, pivot: null, glue: null, joint: 'tabs' }, structuredClone(editing.params), { editingId: editing.id });
  if (!editing) s.editingId = null;
  const [lo, hi] = axisRange(s.axis) as [number, number];
  if (s.at == null || (!editing && (s.at < lo || s.at > hi))) s.at = s.axis === 'z' ? lo + (hi - lo) * 0.08 : (lo + hi) / 2;
  s.gap ??= 10;
  s.tilt ??= 0;
  if (!s.lean || s.lean === s.axis) s.lean = SLICE_LEAN[s.axis];
  if (s.pivot == null) s.pivot = slicePivot(s.lean);
  const leans = ['x', 'y', 'z'].filter((a) => a !== s.axis);
  const plane = `<div class="f">Direction<span class="seg">${['x', 'y', 'z'].map((a) => `<button data-act="slice-axis" data-v="${a}" class="${s.axis === a ? 'on' : ''}">${AXIS_NAMES[a]}</button>`).join('')}</span></div>
    <div class="f">Cut at<div class="row"><input type="range" data-field="slice-range" min="${lo}" max="${hi}" step="${(hi - lo) / 500}" value="${s.at}">${numField('slice-at', round(toUnits(s.at, u)), u)}</div>${s.tilt ? `<div class="hint">Measured at the middle of the ${LEAN_NAMES[s.lean]}.</div>` : ''}</div>
    <div class="f">Tilt<div class="row"><button class="btn sm icon" data-act="slice-tilt" data-v="-1" title="Tilt 1° one way">−</button>${numField('slice-tilt', s.tilt, '°')}<button class="btn sm icon" data-act="slice-tilt" data-v="1" title="Tilt 1° the other way">+</button>${s.tilt ? '<button class="btn sm ghost" data-act="slice-tilt" data-v="0">Level</button>' : ''}</div></div>
    ${s.tilt ? `<div class="f">Slopes along<span class="seg">${leans.map((a) => `<button data-act="slice-lean" data-v="${a}" class="${s.lean === a ? 'on' : ''}">${LEAN_NAMES[a]![0]!.toUpperCase() + LEAN_NAMES[a]!.slice(1)}</button>`).join('')}</span><div class="hint">${tiltHint(s)} Check the red plane in the view.</div></div>` : ''}`;
  const keep = `<div class="f">Keep<span class="seg">${['below', 'above', 'both'].map((k) => `<button data-act="slice-keep" data-v="${k}" class="${s.keep === k ? 'on' : ''}">${k === 'both' ? 'Both' : KEEP_NAMES[s.axis]![k]}</button>`).join('')}</span></div>
    ${s.keep === 'both' ? `<div class="f">Move the two apart by<div class="row">${numField('slice-gap', round(toUnits(s.gap!, u), 2), u)}</div></div>${sliceJointField(u)}` : ''}
    <label class="chk"><input type="checkbox" data-field="slice-cap" ${s.cap ? 'checked' : ''}>Close the cut (along the wall on a hollow shell)</label>`;
  const keepName = s.keep === 'both' ? 'both' : KEEP_NAMES[s.axis]![s.keep]?.toLowerCase();
  return `${head(editing ? 'Change slice step' : 'Slice', 'Cut the model with a flat plane and keep one side, or both to print in two.')}
    ${S('plane', 'Plane', `${AXIS_NAMES[s.axis]!.toLowerCase()}${s.tilt ? ` · ${s.tilt}°` : ''}`, plane)}
    ${S('keep', 'Keep', keepName ?? '', keep, { open: true })}
    ${S('best', 'Best place to slice', s.best?.list.length ? `${s.best.list.length} found` : '', sliceBestSection(u))}
    ${s.keep === 'both' && (s.joint ?? 'tabs') === 'tabs' ? S('glue', 'Glue tabs', glueSum('slice'), glueSection('slice', [['below', KEEP_NAMES[s.axis]!.below!], ['above', KEEP_NAMES[s.axis]!.above!]], editing ? null : cutViewNow('slice')), { open: !!glueOf('slice') }) : ''}
    ${editing ? stepWarnings(editing) : ''}
    <div class="row"><button class="btn primary sm" data-act="slice-apply">${editing ? 'Update step' : 'Cut'}</button>${editing ? '<button class="btn ghost sm" data-act="stop-edit">Done</button>' : ''}</div>
    ${about('<div class="hint">The cut is closed, so a hollow shell\'s wall stays solid between its skins.</div>')}`;
}

function panelSelect() {
  const tools = [['brush', 'Brush'], ['lasso', 'Lasso'], ['connected', 'Connected']];
  const pointer = tools.some(([t]) => t === ui.pointer) ? ui.pointer : null;
  const tool = `${ui.pointer === 'brush' ? `<div class="f">Brush size<div class="row"><input type="range" data-field="brush" min="0.5" max="30" step="0.5" value="${ui.brush}"><span class="mono" id="brush-val">${fmtLen(ui.brush, project!.units, 1)}</span></div></div>` : ''}
    ${
      ui.pointer === 'connected'
        ? `<label class="chk"><input type="checkbox" data-field="panel-only" ${ui.panelAngle > 0 ? 'checked' : ''}>Stop at sharp edges: one panel</label>
      <label class="chk"><input type="checkbox" data-field="shut-lines" ${ui.shutLines ? 'checked' : ''}>Stop at shut lines too</label>${ui.shutLines && !shutLineFaces() ? `<div class="hint">${shutLines.token === buildToken ? 'No shut lines were found on this body: the selection grows as without them.' : shutLines.stopped === buildToken ? 'Stopped, so the shut lines are not looked for. Tick it again to look.' : 'Finding the shut lines…'}</div>` : ''}
      <div class="hint">Stop at shut lines: the selection also stops at the panel lines the engine finds (a ball rolled over the outside, as Panel lines does), so a bonnet ends at its shut line even where the panels meet smoothly.</div>
      <label class="chk"><input type="checkbox" data-field="front-only" ${ui.frontOnly.connected ? 'checked' : ''}>Only surfaces facing me</label>
      ${ui.panelAngle > 0 ? `<div class="f">Sharper than<div class="row"><input type="range" data-field="panel-angle" min="5" max="60" step="1" value="${ui.panelAngle}"><span class="mono" id="panel-angle-val">${ui.panelAngle}°</span></div></div><div class="hint">Click a bonnet, a door or a roof: the selection stops at its shut lines and creases. A lower angle stops at softer edges.</div>` : ''}`
        : `<label class="chk"><input type="checkbox" data-field="front-only" ${ui.frontOnly[ui.pointer] ? 'checked' : ''}>Only surfaces facing me</label>`
    }
    <div class="hint">Shift adds, Alt takes away.</div>`;
  const selection = `<div><div class="big-num" id="sel-count">${selectedCount.toLocaleString()}</div><div class="hint">triangles selected${project!.mirror ? ', mirrored across the centre line' : ''}</div></div>
    <div class="row"><button class="btn sm" data-act="sel-clear">Clear</button><button class="btn sm" data-act="sel-invert">Invert</button><button class="btn sm" data-act="sel-grow"${selectedCount ? '' : ' disabled'}>Grow</button><button class="btn sm" data-act="sel-shrink"${selectedCount ? '' : ' disabled'}>Shrink</button></div>
    <button class="btn sm ghost" data-act="tool" data-v="smooth"${selectedCount ? '' : ' disabled'}>Smooth the selection…</button>`;
  return `${head('Select', 'Pick a selection tool, then work on the car with the left mouse button.')}
    <span class="seg">${tools.map(([t, n]) => `<button data-act="pointer" data-v="${t}" class="${pointer === t ? 'on' : ''}">${n}</button>`).join('')}</span>
    ${S('tool', 'Tool', pointer ? tools.find(([t]) => t === pointer)![1]!.toLowerCase() : '', tool)}
    ${S('selection', 'Selection', '', selection, { open: true })}
    ${protectActive() ? '<div class="hint">Protect the outside is on: only the inside of the body can be selected.</div>' : ''}
    <div class="row"><button class="btn primary sm" data-act="sel-delete"${selectedCount ? '' : ' disabled'}>${icon('trash')}Delete, leave open</button>
      <button class="btn sm" data-act="sel-delete" data-v="smooth"${selectedCount ? '' : ' disabled'}>Delete and patch</button></div>
    ${about('<div class="hint">Patching closes the hole with a surface that bends with its edge, for a lump or badge you want gone.</div>')}`;
}

function panelMeasure() {
  const u = project!.units,
    m = ui.measure;
  const mode = ui.pointer === 'wall' || ui.pointer === 'along' || ui.pointer === 'thinwall' ? ui.pointer : 'distance';
  let body;
  if (mode === 'along') {
    body = m.along
      ? `<div><div class="big-num">${fmtLen(m.along.length, u)}</div><div class="hint">along the surface, as a tape measure on the car reads it (${fmtLen(m.along.straight, u)} in a straight line)</div></div>`
      : `<div class="note">Click two points on the car.${m.length === 1 ? ' Now click the second point.' : ''}</div>`;
  } else if (mode === 'thinwall') {
    body = m.thin
      ? `<div><div class="big-num">${fmtLen(m.thin, u)}</div><div class="hint">the thinnest wall within ${aboutLen(3)} of the click, marked in red</div></div>`
      : m.wallMiss
        ? `<div class="note warn">No wall measured within ${aboutLen(3)} there: the model is solid or open at that point.</div>`
        : `<div class="note">Click anywhere on the body: Anvil finds the thinnest wall within ${aboutLen(3)} and marks it.</div>`;
  } else if (mode === 'distance') {
    const d = m.length === 2 ? m[0]!.point.distanceTo(m[1]!.point) : null;
    body = d == null
      ? `<div class="note">Click two points on the car.${m.length === 1 ? ' Now click the second point.' : ''}</div>`
      : `<div><div class="big-num">${fmtLen(d, u)}</div><div class="hint">straight line between the two points</div></div>
         ${S('scale', 'Set the scale from this distance', '', `<div class="hint">If you know how long this should be, Anvil scales the whole body to match.</div>
         <div class="row">It should be ${numField('measure-real', '', u)}<button class="btn sm" data-act="measure-scale">Scale</button></div>`)}`;
  } else {
    body = m.wall
      ? `<div><div class="big-num">${fmtLen(m.wall, u)}</div><div class="hint">wall thickness at the point you clicked</div></div>`
      : m.wallMiss
        ? '<div class="note warn">No inner surface found there: the model is solid or open at that point.</div>'
        : '<div class="note">Click anywhere on the body to measure its wall.</div>';
  }
  return `${head('Measure', 'Measure lengths and wall thickness on the body.')}
    <span class="seg"><button data-act="pointer" data-v="distance" class="${mode === 'distance' ? 'on' : ''}">Distance</button><button data-act="pointer" data-v="along" class="${mode === 'along' ? 'on' : ''}">Along the surface</button></span>
    <span class="seg"><button data-act="pointer" data-v="wall" class="${mode === 'wall' ? 'on' : ''}">Wall thickness</button><button data-act="pointer" data-v="thinwall" class="${mode === 'thinwall' ? 'on' : ''}">Thinnest wall round here</button></span>
    ${body}`;
}

// A step with no panel of its own (Make printable, added from Final check): what it did.
function panelStepDone(editing?: Step<never>) {
  if (!editing) return `${head('Steps', 'Pick a tool.')}`;
  const step = editing as unknown as Step;
  const info = result?.results.find((r) => r.id === step.id)?.info as StepInfo | undefined;
  return `${head(STEP_NAMES[step.type] ?? step.type, esc(stepLine(step, info) || 'This step has no settings to change.'))}
    ${stepWarnings(step as Step<object>)}
    <div class="note">To undo it, switch it off or remove it.</div>
    <div class="row"><button class="btn ghost sm" data-act="stop-edit">Done</button></div>`;
}

function panelStepInfo(editing?: Step<DeleteParams>) {
  // (Undo took it away while it was open.)
  if (!editing) return panelStepDone();
  return `${head(editing.params.pieces ? 'Remove parts' : 'Delete selection', `This step ${editing.params.pieces ? 'removes' : 'deletes'} ${esc(stepLine(editing as unknown as Step, result?.results.find((r) => r.id === editing.id)?.info as StepInfo | undefined).replace(/ · \d+ warnings?$/, '').replace(/ removed$/, ''))}.`)}
    ${stepWarnings(editing)}
    ${editing.params.wall ? wallMaxField('step-wall-max', editing.params.wallMax ?? ERASE_WALL) : ''}
    <div class="note">To change what it deletes, switch it off or remove it, then select again.</div>
    <div class="row"><button class="btn ghost sm" data-act="stop-edit">Done</button></div>`;
}

// ------------------------------------------------------------ repair panels

const STEP_PANEL: Record<string, string> = { bodyshape: 'bodyshape', orient: 'orient', scale: 'scale', slice: 'slice', cutoff: 'cutoff', delete: 'stepinfo', printable: 'stepdone', unaxle: 'stepdone', thicken: 'paint', raise: 'raise', chop: 'chop', linecut: 'linecut', addshape: 'addshape', tube: 'tube', stamp: 'stamp', round: 'round', repair: 'fix', fill: 'openings', solid: 'solid', rebuild: 'rebuild', symmetrize: 'symmetry', panellines: 'panellines', text: 'text', interior: 'interior', lamps: 'lamps', reduce: 'reduce', scansmooth: 'scansmooth', guidecut: 'clearance', makeroom: 'clearance', mounts: 'tabs', unpost: 'unpost', floor: 'floor', hollow: 'hollow', hammer: 'hammer', stretch: 'stretch', arches: 'arches', archflare: 'archflare', posts: 'posts', windows: 'windows', smooth: 'smooth', addpart: 'addpart', tape: 'tape' };
const STEP_MENU: Record<string, string> = { unaxle: 'chassis', thicken: 'shell', bodyshape: 'shape', windows: 'windows', smooth: 'shape', addpart: 'shape', orient: 'scale', scale: 'scale', slice: 'shape', cutoff: 'shape', delete: 'shape', raise: 'shape', chop: 'shape', linecut: 'shape', addshape: 'shape', tube: 'shape', stamp: 'shape', round: 'shape', printable: 'repair', repair: 'repair', fill: 'repair', solid: 'repair', rebuild: 'repair', symmetrize: 'repair', panellines: 'shape', text: 'shape', interior: 'shell', lamps: 'windows', reduce: 'repair', scansmooth: 'repair', floor: 'shell', hollow: 'shell', hammer: 'shell', stretch: 'chassis', arches: 'chassis', archflare: 'chassis', guidecut: 'chassis', makeroom: 'chassis', mounts: 'posts', posts: 'posts', unpost: 'posts' };

// Results the worker works out on request, kept until the shape changes.
const lookups: { [K in LookupName]: Lookup<EngineAnswers[K]> } = {
  arches: { token: -1, value: null, busy: false },
  oneSolid: { token: -1, value: null, busy: false },
  check: { token: -1, value: null, busy: false },
  openings: { token: -1, value: null, busy: false },
  thickness: { token: -1, value: null, busy: false },
  wallSpots: { token: -1, value: null, busy: false },
  skins: { token: -1, value: null, busy: false },
  solid: { token: -1, value: null, busy: false },
  symmetry: { token: -1, value: null, busy: false },
};
function lookup<K extends LookupName>(name: K): EngineAnswers[K] | null {
  const l = lookups[name];
  if (l.token === buildToken) return l.value;
  // (Not loaded: a new engine has no body until it is built again, so there is nothing to ask.)
  if (loaded && l.failed !== buildToken && !l.busy && !ui.busy && result) {
    l.busy = true;
    const token = buildToken;
    call(name, (name === 'wallSpots' ? { min: PRINT_WALLS[printOf().process].min } : undefined) as WorkerArgs[K])
      .then((v) => {
        if (token !== buildToken) return;
        l.token = token;
        l.value = v;
      })
      .catch((e: Error) => {
        // (Not asked again until the next build: it would fail the same way.)
        l.failed = token;
        l.stopped = cutShort(e);
        toast(e.message, 'bad');
      })
      .finally(() => {
        l.busy = false;
        if (token !== buildToken) return;
        renderPanel();
        if (name === 'arches') {
          drawGhost();
          renderFitBar(ui.panel === 'chassis' || ui.panel === 'tyres');
          renderStatus();
        }
        if (name === 'thickness') applyHeat();
        if (name === 'wallSpots' || name === 'check') renderStatus();
      });
  }
  return null;
}

/** A tool is opened: what was stopped while Anvil looked for it, is looked for again. */
function lookAgain() {
  for (const l of Object.values(lookups)) if (l.stopped) (l.failed = undefined), (l.stopped = false);
  shutLines.stopped = -1;
}

const KINDS = [
  ['solid', 'Solid', 'Filled all the way through'],
  ['shell', 'Hollow shell', 'Already hollow'],
  ['skin', 'Single skin', 'A surface with no thickness'],
  ['many', 'Many parts', 'Several pieces'],
];
const VERDICT: Record<string, string> = {
  solid: 'This is a solid model',
  shell: 'This is a hollow shell',
  skin: 'This is a single skin',
  many: 'This is made of many parts',
};

function row(ok: boolean, title: string, text: string, action: string) {
  return `<div class="crow"><svg class="ico ${ok ? 'ok' : 'wa'}"><use href="#i-${ok ? 'check' : 'warn'}"/></svg><div><b>${title}</b>${text ? `<br><span>${text}</span>` : ''}</div><span>${action}</span></div>`;
}

function panelCheck() {
  const c = lookup('check');
  if (!c) return head('Check', 'Looking at the model…');
  const u = project!.units;
  const broken = c.collapsed + c.doubled;
  const bigParts = c.parts.filter((p) => !p.speck);
  const openings = c.loops.filter((l) => !l.crack).length - c.smallHoles;
  const rows: string[] = [];
  if (c.specks) rows.push(row(false, `${c.specks} specks`, `Tiny loose bits, ${c.speckTriangles.toLocaleString()} triangles`, 'Light fix removes them'));
  if (broken) rows.push(row(false, `${broken} broken triangles`, 'Collapsed to a line, or there twice', 'Light fix removes them'));
  if (c.crowded) rows.push(row(false, `${c.crowded} edge faults`, 'Places where surfaces touch along an edge', 'Light fix untangles them'));
  if (c.flipped || c.insideOutParts) rows.push(row(false, 'Inside-out areas', `${c.flipped.toLocaleString()} triangles face the wrong way${c.insideOutParts ? `, ${c.insideOutParts} part${c.insideOutParts > 1 ? 's' : ''} inside out` : ''}`, 'Light fix turns them round'));
  if (c.smallHoles) rows.push(row(false, `${c.smallHoles} small holes`, '', 'Light fix closes them'));
  if (c.crossing) rows.push(row(false, `${c.crossing.toLocaleString()} triangles cut through other surfaces`, 'Surfaces passing through one another: a slicer may print them wrong', '<button class="btn sm ghost" data-act="final-go" data-v="rebuild">Rebuild</button> merges them'));
  if (bigParts.length > 1) rows.push(row(false, `${bigParts.length} separate parts`, 'Choose which to keep under Parts', '<button class="btn sm ghost" data-act="tool" data-v="parts">Parts</button>'));
  if (openings) rows.push(row(true, `${openings} opening${openings > 1 ? 's' : ''}`, 'Such as the underside and the windows', '<button class="btn sm ghost" data-act="tool" data-v="openings">Show</button>'));
  const faults = rows.filter((r) => r.includes('"ico wa"')).length;
  if (!faults) rows.unshift(row(true, 'No faults', 'Every edge is shared by exactly two triangles', ''));
  const fixable = c.specks + broken + c.crowded + c.flipped + c.insideOutParts + c.smallHoles > 0;
  let expect: string;
  if (c.kind === 'skin')
    expect = '<div class="note warn"><b>This surface has no thickness.</b><br>It cannot be printed as it is. The <button class="btn sm ghost" data-act="final-go" data-v="scanhollow">Scan Hollow</button> gives it a wall, on the inside.</div>';
  else if (c.kind === 'many' && !c.overlap)
    expect = '<div class="note"><b>Separate pieces, side by side.</b><br>Fine as a set to print, such as glass pieces or bucks. To work on one of them as a body, keep it under <button class="btn sm ghost" data-act="tool" data-v="parts">Parts</button>.</div>';
  else if (c.kind === 'many')
    expect = '<div class="note warn"><b>The parts overlap.</b><br>Keep the body under Parts, or merge everything into one clean piece with <button class="btn sm ghost" data-act="final-go" data-v="rebuild">Rebuild</button>.</div>';
  else expect = '<div class="note ok"><b>The outer surface stays exactly as it is.</b><br>' + (fixable ? 'The light fix only removes and untangles faults.' : 'This model needs no repair.') + '</div>';
  const coarse =
    c.triangles < 4000
      ? '<div class="note warn">Only ' + c.triangles.toLocaleString() + ' triangles: curved panels may print with visible flat facets.</div>'
      : c.triangles > 1_000_000 && !project!.steps.some((s) => s.type === 'reduce')
        ? '<div class="note warn">Over a million triangles: every step will be slow. A printer cannot show that much detail at slot car size, so <button class="btn sm ghost" data-act="final-go" data-v="reduce">Reduce</button> it first.</div>'
        : '';
  const kind = `<div class="kinds">${KINDS.map(([k, n, d]) => `<div class="kind${c.kind === k ? ' on' : ''}"><b>${n}</b>${d}</div>`).join('')}</div>
    <div class="verdict">${VERDICT[c.kind]}</div>
    ${c.kind === 'shell' && c.wall ? `<div class="hint">Walls about ${fmtLen(c.wall, u)} thick.</div>` : ''}`;
  return `${head('Check', `${c.triangles.toLocaleString()} triangles`)}
    ${S('kind', 'Kind', KINDS.find(([k]) => k === c.kind)?.[1].toLowerCase() ?? '', kind)}
    ${S('faults', 'Faults', faults ? `${faults} found` : 'none', `<div class="crows">${rows.join('')}</div>`, { open: true })}
    ${expect}${coarse}
    ${fixable ? '<div class="row"><button class="btn primary sm" data-act="fix-now">' + icon('wrench') + 'Light fix</button><button class="btn ghost sm" data-act="tool" data-v="fix">Choose what to fix</button></div>' : ''}`;
}

function fixOptions() {
  const editing = project!.steps.find((s) => s.id === ui.editStep && s.type === 'repair');
  if (editing) {
    if (ui.fixFor !== editing.id) {
      ui.fixOpts = { ...editing.params };
      ui.fixFor = editing.id;
    }
  } else if (!ui.fixOpts || ui.fixFor) {
    ui.fixOpts = { clean: true, slivers: true, stitch: true, untangle: true, winding: true, specks: true, holes: true };
    ui.fixFor = null;
  }
  return ui.fixOpts!;
}

function panelFix(editing?: Step) {
  const o = fixOptions();
  const u = project!.units;
  const c = editing ? null : lookup('check');
  const diag = Math.hypot(...result!.stats.bounds.size);
  const n = (k: 'specks' | 'crowded' | 'flipped' | 'smallHoles') => (c ? ` <span class="muted">(${c[k].toLocaleString()} found)</span>` : '');
  const opt = (key: string, label: string, count?: string) => `<label class="chk"><input type="checkbox" data-field="fix-${key}" ${o[key] !== false ? 'checked' : ''}>${label}${count ?? ''}</label>`;
  const size = (key: string, sw: string, label: string, dflt: number, hint: string) =>
    o[sw] === false
      ? ''
      : `<div class="f sub">${label}<div class="row">${numField('fix-size-' + key, round(toUnits(typeof o[key] === 'number' ? (o[key] as number) : dflt, u), 4), u)}</div><span class="hint">${hint}</span></div>`;
  const info = editing && result!.results.find((r) => r.id === editing.id)?.info;
  return `${head(editing ? 'Change light fix' : 'Light fix', 'Cleans up faults without moving the surface you see.')}
    ${S('fix', 'What to fix', '', `${opt('clean', 'Remove broken and doubled triangles', c ? ` <span class="muted">(${(c.collapsed + c.doubled).toLocaleString()} found)</span>` : '')}
    ${opt('slivers', 'Remove needle triangles')}
    ${opt('stitch', 'Stitch hairline cracks')}
    ${size('stitchWidth', 'stitch', 'Cracks narrower than', 0.02, 'Edges this close across a crack are joined, also where one panel\'s corner sits on the other\'s edge.')}
    ${opt('untangle', 'Untangle surfaces that touch', n('crowded'))}
    ${opt('winding', 'Turn inside-out areas round', n('flipped'))}
    ${opt('specks', 'Remove specks', n('specks'))}
    ${size('speckSize', 'specks', 'Specks smaller than', diag * 0.015, 'Loose bits smaller across than this go.')}
    ${opt('holes', 'Close small holes', n('smallHoles'))}
    ${size('holeSize', 'holes', 'Holes shorter round than', diag * 0.04, 'Bigger openings (windows, the underside) stay open.')}`, { open: true })}
    ${info ? `<div class="note">${[[info.stitched, 'crack corners joined'], [info.welded, 'needle triangles removed'], [info.doubled, 'doubled triangles removed'], [info.flipped, 'triangles turned round'], [info.specks, 'specks removed'], [info.holes, 'holes closed']].filter(([x]) => x).map(([x, w]) => `${(x as number).toLocaleString()} ${w}`).join(', ') || 'Nothing to fix.'}.</div>` : ''}
    <div class="row"><button class="btn primary sm" data-act="fix-apply">${editing ? 'Update step' : 'Fix'}</button>${editing ? '<button class="btn ghost sm" data-act="stop-edit">Done</button>' : ''}</div>`;
}

function panelParts() {
  const c = lookup('check');
  if (!c) return head('Parts', 'Finding the parts…');
  const u = project!.units;
  ui.partsDrop ??= new Set(c.parts.filter((p) => p.speck).map((p) => p.id));
  if (c.parts.length === 1)
    return `${head('Parts', 'Separate pieces of the model.')}<div class="note ok">This model is one piece.</div>`;
  const rows = c.parts
    .slice(0, 60)
    .map((p, i) => {
      const keep = !ui.partsDrop!.has(p.id);
      const name = i === 0 ? 'Body' : p.speck ? 'Speck' : `Part ${i + 1}`;
      return `<label class="prow" data-part="${p.id}"><input type="checkbox" data-act="part-keep" data-v="${p.id}" ${keep ? 'checked' : ''}>
        <span><b>${name}</b><small>${p.triangles.toLocaleString()} triangles · ${p.size.map((s) => fmtLen(s, u, 1)).join(' × ')}</small></span></label>`;
    })
    .join('');
  const more = c.parts.length > 60 ? `<div class="hint">And ${c.parts.length - 60} more small parts.</div>` : '';
  return `${head('Parts', 'Tick the parts to keep. Point at a part to see it on the car.')}
    ${S('parts', 'Parts', `${c.parts.length - ui.partsDrop!.size} of ${c.parts.length} kept`, `<div class="plist">${rows}</div>${more}`)}
    <div class="row"><button class="btn primary sm" data-act="parts-apply"${ui.partsDrop!.size ? '' : ' disabled'}>Remove ${ui.partsDrop!.size} unticked part${ui.partsDrop!.size === 1 ? '' : 's'}</button></div>`;
}

function panelOpenings(editing?: Step<FillParams>) {
  const list = lookup('openings');
  ui.fillMode ??= 'smooth';
  ui.fillDensity ??= 'match';
  if (editing) {
    return `${head('Close openings', `This step closes ${(editing.params.openings ?? editing.params.loops ?? []).length} opening${(editing.params.openings ?? editing.params.loops ?? []).length === 1 ? '' : 's'} (${editing.params.mode}).`)}
      ${stepWarnings(editing)}
      <div class="note">To close different openings, remove this step and choose again.</div>
      <div class="row"><button class="btn ghost sm" data-act="stop-edit">Done</button></div>`;
  }
  if (!list) return head('Close openings', 'Finding the openings…');
  if (!list.length) return `${head('Close openings', 'Openings in the surface.')}<div class="note ok">This model has no openings.</div>`;
  const u = project!.units;
  const sorted = [...list].sort((a, b) => b.length - a.length);
  const rows = sorted
    .slice(0, 80)
    .map(
      (o, i) => `<label class="prow" data-loop="${o.id}"><input type="checkbox" data-act="loop-close" data-v="${o.id}" ${ui.closeLoops!.has(o.id) ? 'checked' : ''}>
        <span><b>${i === 0 && !o.small ? 'Largest opening' : o.small ? 'Small hole' : 'Opening'}</b><small>${fmtLen(o.length, u, 1)} around · ${o.edges} edges</small></span></label>`,
    )
    .join('');
  const small = list.filter((o) => o.small).length;
  return `${head('Close openings', 'Tick the openings to close. They show in amber on the car; point at one to find it.')}
    ${S('list', 'Openings', `${ui.closeLoops!.size} of ${list.length} ticked`, `<div class="hint">The underside and the windows of a body are openings too: leave those open.</div>
    ${small ? `<button class="btn sm ghost" data-act="loops-small">Tick the ${small} small hole${small > 1 ? 's' : ''}</button>` : ''}
    <div class="plist">${rows}</div>`)}
    ${S('patch', 'Patch', `${({ smooth: 'follows the curve', soft: 'soft', flat: 'flat' } as Record<string, string>)[ui.fillMode] ?? ui.fillMode} · triangles ${({ coarse: 'coarser', match: 'like the surroundings', fine: 'finer' } as Record<string, string>)[ui.fillDensity!]}`, `<div class="f">Shape<span class="seg">${[['smooth', 'Follow the curve'], ['soft', 'Soft'], ['flat', 'Flat']].map(([k, n]) => `<button data-act="fill-mode" data-v="${k}" class="${ui.fillMode === k ? 'on' : ''}">${n}</button>`).join('')}</span>
      <span class="hint">${ui.fillMode === 'smooth' ? 'Carries the curve of the panel round the hole across it, with no crease at the edge.' : ui.fillMode === 'soft' ? 'A soap film across the hole: it sags flatter than the panel on a curved one.' : 'Triangles straight across the outline, nothing added.'}</span></div>
      ${ui.fillMode === 'flat' ? '' : `<div class="f">Triangles<span class="seg">${[['coarse', 'Coarser'], ['match', 'Like the surroundings'], ['fine', 'Finer']].map(([k, n]) => `<button data-act="fill-density" data-v="${k}" class="${ui.fillDensity === k ? 'on' : ''}">${n}</button>`).join('')}</span></div>`}`, { open: true })}
    <div class="row"><button class="btn primary sm" data-act="fill-apply"${ui.closeLoops!.size ? '' : ' disabled'}>Close ${ui.closeLoops!.size || ''} opening${ui.closeLoops!.size === 1 ? '' : 's'}</button></div>`;
}

// Make solid's flat bottom: 10% of the height above the lowest point, to start with.
const solidDefault = () => {
  const b = result!.stats.bounds;
  return { flat: true, bottom: round(b.min[2] + b.size[2] * 0.1, 2) };
};

// Rebuild's detail levels (Anvil 2.0): grid sizes as a share of the body's
// diagonal. The engine has no grid cap, so Normal is finer than Anvil 1's.
const REBUILD_LEVELS: Record<string, number> = { coarse: 300, normal: 500, fine: 800 };
const rebuildGridFor = (b: { size: number[] }, detail: string) => Math.hypot(...b.size) / (REBUILD_LEVELS[detail] ?? REBUILD_LEVELS.normal);

function rebuildOptions(editing?: Step<RebuildParams>): RebuildUi {
  const fresh = (): RebuildUi => ({ detail: 'normal', cell: null, gap: 0, thin: null, snap: true, triangles: 'normal', smooth: 0, drop: null });
  if (editing && ui.rebuildFor !== editing.id) {
    ui.rebuildFor = editing.id;
    const p = editing.params as RebuildParams & Partial<{ gap: number; thin: number; snap: boolean; triangles: string; smooth: number; drop: number }>;
    // The level whose grid this is, if one is; else the step's own grid.
    const level = Object.keys(REBUILD_LEVELS).find((k) => Math.abs(rebuildGridFor(result!.stats.bounds, k) - p.cell) < 1e-3) ?? 'custom';
    ui.rebuild = { ...fresh(), detail: level, cell: p.cell, gap: p.gap ?? 0, thin: p.thin ?? null, snap: p.snap !== false, triangles: p.triangles ?? 'normal', smooth: p.smooth ?? 0, drop: p.drop ?? null };
  }
  if (!editing) ui.rebuildFor = null;
  if (!ui.rebuild || !('snap' in ui.rebuild)) ui.rebuild = fresh();
  return ui.rebuild;
}

function panelRebuild(editing?: Step<RebuildParams>) {
  const u = project!.units;
  const o = rebuildOptions(editing);
  const b = result!.stats.bounds;
  const cell = o.detail === 'custom' && o.cell ? o.cell : rebuildGridFor(b, o.detail);
  const thin = o.thin ?? cell;
  const drop = o.drop ?? Math.hypot(...b.size) * 0.01;
  const info = editing && result!.results.find((r) => r.id === editing.id)?.info;
  const names: Record<string, string> = { coarse: 'Coarse', normal: 'Normal', fine: 'Fine', custom: 'Own' };
  const seg = (act: string, list: [string, string][], on: string) => `<span class="seg">${list.map(([k, n]) => `<button data-act="${act}" data-v="${k}" class="${on === k ? 'on' : ''}">${n}</button>`).join('')}</span>`;
  return `${head(editing ? 'Change rebuild' : 'Rebuild', 'Makes the model again as one clean, closed piece.')}
    ${S('detail', 'Detail', `${names[o.detail]!.toLowerCase()} · ${fmtLen(cell, u, 2)} grid`, `<div class="f">Detail${seg('rebuild-detail', [['coarse', 'Coarse'], ['normal', 'Normal'], ['fine', 'Fine']], o.detail)}</div>
      <div class="f">Grid<div class="row">${numField('rebuild-cell', round(toUnits(cell, u), 4), u)}</div>
      <span class="hint">Detail finer than the grid softens. Finer takes longer: from a few seconds to a minute or two on a big model.</span></div>`, { open: true })}
    ${S('gaps', 'Gaps and thin parts', `${o.gap ? `gaps up to ${fmtLen(o.gap, u, 2)} closed` : 'gaps left'} · thin parts ${thin ? `at least ${fmtLen(thin, u, 2)}` : 'as they are'}`, `<div class="f">Close gaps and cracks up to<div class="row">${numField('rebuild-gap', round(toUnits(o.gap, u), 4), u)}</div>
      <span class="hint">0 leaves them. Closes slots between loose panels and cracks narrower than this.</span></div>
      <div class="f">Keep thin parts at least<div class="row">${numField('rebuild-thin', round(toUnits(thin, u), 4), u)}</div>
      <span class="hint">A sheet thinner than the grid would vanish; this holds it, as thick as this at least. 0 lets thin parts go.</span></div>`)}
    ${S('surface', 'Surface', `${o.snap ? 'on the original' : 'from the grid'} · ${o.triangles} triangles${o.smooth ? ` · smoothed ${o.smooth}` : ''}`, `<label class="chk"><input type="checkbox" data-field="rebuild-snap" ${o.snap ? 'checked' : ''}>Keep the original surface (edges and detail)</label>
      <span class="hint">Puts the new surface back on the original where it is close. Turn off for a very noisy scan.</span>
      <div class="f">Triangles${seg('rebuild-tris', [['fewer', 'Fewer'], ['normal', 'Normal'], ['more', 'More']], o.triangles)}</div>
      <div class="f">Smooth${seg('rebuild-smooth', [['0', 'Off'], ['1', 'A little'], ['2', 'More'], ['3', 'Most']], String(o.smooth))}<span class="hint">For grainy scans.</span></div>`)}
    ${S('bits', 'Loose bits', `smaller than ${fmtLen(drop, u, 1)} go`, `<div class="f">Drop loose bits smaller than<div class="row">${numField('rebuild-drop', round(toUnits(drop, u), 3), u)}</div></div>`)}
    ${info ? `<div class="note">${info.triangles!.toLocaleString()} triangles, on a ${fmtLen(info.cell!, u, 2)} grid${info.snapped ? `; ${info.snapped.toLocaleString()} corners put back on the original` : ''}${info.specks ? `; ${info.specks} loose bit${info.specks === 1 ? '' : 's'} left out` : ''}.</div>` : ''}
    <div class="row"><button class="btn primary sm" data-act="rebuild-apply">${icon('rebuild')}${editing ? 'Update step' : 'Rebuild'}</button>${editing ? '<button class="btn ghost sm" data-act="stop-edit">Done</button>' : ''}</div>
    ${about(
      '<div class="hint">Holes, cracks, overlapping parts, doubled and tangled triangles are gone; overlapping parts merge into one. Inside and outside are told by how much the surface wraps round each point, so a hole does not fool it.</div>',
      editing ? '' : '<div class="note">It goes in right after Orient, Scale and the repair steps, so everything after works on the rebuilt model. The original stays under Look › Original.</div>',
    )}`;
}

function symOptions(editing?: Step<SymmetrizeParams>) {
  ui.sym ??= { keep: 'left', at: 0, turn: 0, tilt: 0 };
  if (editing && ui.symFor !== editing.id) {
    ui.symFor = editing.id;
    ui.sym = { keep: editing.params.keep, at: editing.params.at!, turn: editing.params.turn ?? 0, tilt: editing.params.tilt ?? 0 };
  }
  ui.sym.turn ??= 0;
  ui.sym.tilt ??= 0;
  return ui.sym;
}

function panelSymmetry(editing?: Step<SymmetrizeParams>) {
  // Only the panel lets go of a step it was editing (buttons call symOptions() too).
  if (!editing) ui.symFor = null;
  const o = symOptions(editing),
    u = project!.units;
  const r = editing ? null : lookup('symmetry');
  const side = (y: number) => `${fmtLen(Math.abs(y), u, 2)} ${y > 0 ? 'right' : 'left'} of the centre line`;
  let report = '';
  if (!editing) {
    if (!r) report = '<div class="note">Comparing the two sides…</div>';
    else {
      const off = Math.abs(r.best) > 0.02 || Math.abs(r.turn ?? 0) > 0.05 || Math.abs(r.tilt ?? 0) > 0.05;
      const angled = Math.abs(r.turn ?? 0) > 0.05 || Math.abs(r.tilt ?? 0) > 0.05;
      report = `<div class="note">${r.atZero.most < 0.1 ? '<b>The two sides already match.</b>' : `The two sides differ by up to <b>${fmtLen(r.atZero.most, u, 2)}</b>, ${fmtLen(r.atZero.typical, u, 2)} in most places.`}
        ${off ? `<br>The model's middle is ${side(r.best)}${angled ? `, turned ${round(r.turn ?? 0, 2)}° and tilted ${round(r.tilt ?? 0, 2)}°` : ''}${r.atBest.most < r.atZero.most * 0.8 ? `: about that plane they differ by up to ${fmtLen(r.atBest.most, u, 2)}` : ''}.` : ''}</div>
        ${off && (Math.abs(o.at - r.best) > 0.005 || Math.abs(o.turn - (r.turn ?? 0)) > 0.01 || Math.abs(o.tilt - (r.tilt ?? 0)) > 0.01) ? `<button class="btn sm ghost" data-act="sym-best">Use the model's own mirror plane</button>` : ''}`;
    }
  }
  return `${head(editing ? 'Change symmetrize' : 'Symmetrize', 'Keep one side of the car and mirror it over the other, so both sides match exactly.')}
    ${S('keep', 'Keep', `${o.keep} side`, `<div class="f">Keep<span class="seg"><button data-act="sym-keep" data-v="left" class="${o.keep === 'left' ? 'on' : ''}">Left side</button><button data-act="sym-keep" data-v="average" class="${o.keep === 'average' ? 'on' : ''}">Average of both</button><button data-act="sym-keep" data-v="right" class="${o.keep === 'right' ? 'on' : ''}">Right side</button></span>
      <span class="hint">Left and right as seen from the driver's seat. The side that goes shows in red.</span></div>`)}
    ${S('line', 'Mirror plane', o.turn || o.tilt ? `turned ${round(o.turn, 2)}°, tilted ${round(o.tilt, 2)}°` : '', `<div class="f">Centre line<div class="row">${numField('sym-at', round(toUnits(o.at, u), 3), u)}</div></div>
      <div class="f">Turned<div class="row">${numField('sym-turn', round(o.turn, 3), '°')}</div><span class="hint">About the vertical, through the body's middle.</span></div>
      <div class="f">Tilted<div class="row">${numField('sym-tilt', round(o.tilt, 3), '°')}</div><span class="hint">About the car's length. A scan is often a fraction of a degree off.</span></div>`, { open: true })}
    ${report}
    ${!editing && result!.stats.faultyEdges ? '<div class="hint">Faults on the kept side are copied to the other side too: run Light fix or Rebuild first.</div>' : ''}
    <div class="row"><button class="btn primary sm" data-act="sym-apply">${icon('mirror')}${editing ? 'Update step' : 'Symmetrize'}</button>${editing ? '<button class="btn ghost sm" data-act="stop-edit">Done</button>' : ''}</div>
    ${about('<div class="hint">Handy when one side is damaged or a little lopsided.</div>')}`;
}

// The faces on the side that goes, for the red preview.
let symPaint: { key: string | null; faces: Uint8Array | null } = { key: null, faces: null };
function symmetryFaces() {
  const o = ui.sym!;
  const key = `${buildToken}|${o.keep}|${o.at}|${o.turn}|${o.tilt}`;
  if (symPaint.key === key) return symPaint.faces;
  const P = result!.positions, T = result!.indices;
  const faces = new Uint8Array(T.length / 3);
  // Averaging keeps the left side's triangles (moved), like keeping the left.
  const away = o.keep === 'right' ? -1 : 1;
  const b = result!.stats.bounds, t = ((o.turn ?? 0) * Math.PI) / 180, fa = ((o.tilt ?? 0) * Math.PI) / 180;
  const n = [-Math.sin(t), Math.cos(t) * Math.cos(fa), Math.cos(t) * Math.sin(fa)];
  const q = [(b.min[0] + b.max[0]) / 2, o.at, (b.min[2] + b.max[2]) / 2];
  const d = n[0] * q[0] + n[1] * q[1] + n[2] * q[2];
  for (let f = 0; f < faces.length; f++) {
    let s = 0;
    for (let k = 0; k < 3; k++) for (let c = 0; c < 3; c++) s += (P[T[f * 3 + k]! * 3 + c]! * n[c]!) / 3;
    if ((s - d) * away > 0) faces[f] = 1;
  }
  symPaint = { key, faces };
  return faces;
}

function panelSolid(editing?: Step<SolidParams>) {
  ui.solid ??= solidDefault();
  if (editing && ui.solidFor !== editing.id) {
    const p = editing.params;
    ui.solid = p.bottom != null ? { flat: true, bottom: p.bottom } : { ...solidDefault(), flat: false };
    ui.solidFor = editing.id;
  }
  if (!editing) ui.solidFor = null;
  const u = project!.units;
  const intro = head(editing ? 'Change make solid' : 'Make solid', 'Turns a hollow shell into a solid.');
  const how = about(
    '<div class="hint">The inner skin goes and the windows and underside are closed. To make it a body again later, set a Floor line and Hollow it.</div>',
    '<div class="hint">Cut the underside off flat here rather than with a slice afterwards: a slice through a closed-up underside cannot always close it again.</div>',
  );
  const open = S('bottom', 'Underside', ui.solid!.flat ? 'flat' : 'walls down', `<label class="chk"><input type="checkbox" data-field="solid-flat" ${ui.solid!.flat ? 'checked' : ''}>Cut the underside off flat</label>
    ${ui.solid!.flat ? `<div class="f">Flat bottom at<div class="row">${numField('solid-bottom', round(toUnits(ui.solid!.bottom, u), 3), u)}</div>
      <div class="hint">Everything below this height goes, and the body is closed flat there, wheel arches included.</div></div>`
    : '<div class="hint">The underside is closed with walls straight down from its edge to its lowest point.</div>'}`);
  if (editing) {
    const info = result!.results.find((r) => r.id === editing.id)?.info;
    return `${intro}
      ${open}
      ${info ? `<div class="note">${info.removed ? `${info.removed.toLocaleString()} triangles of the inside removed` : 'Nothing taken away'}${info.inside ? `, ${info.inside} loose piece${info.inside === 1 ? '' : 's'} inside` : ''}${info.closed ? `, ${info.closed} opening${info.closed === 1 ? '' : 's'} closed` : ''}${(info as { pocketsFilled?: number }).pocketsFilled ? `, ${(info as { pocketsFilled: number }).pocketsFilled} pocket${(info as { pocketsFilled: number }).pocketsFilled === 1 ? '' : 's'} of air shut inside filled` : ''}${((info as { loose?: number[] }).loose ?? []).length ? `, ${(info as { loose: number[] }).loose.length} loose bit${(info as { loose: number[] }).loose.length === 1 ? '' : 's'} nobody sees left out (in a wheel well, under the car)` : ''}.</div>` : ''}
      <div class="row"><button class="btn primary sm" data-act="solid-apply">Update step</button><button class="btn ghost sm" data-act="stop-edit">Done</button></div>
      ${how}`;
  }
  const pv = lookup('solid');
  if (!pv) return `${intro}<div class="note">Finding the inner skin…</div>`;
  if (pv.error) return `${intro}<div class="note warn">${esc(pv.error)}</div>`;
  const goes = pv.gone
    ? `The inside shown in red goes: ${pv.gone.toLocaleString()} triangles, ${Math.round(pv.share! * 100)}% of the model. The wall was about ${fmtLen(pv.wall!, project!.units)} thick. Loose pieces left inside the body, such as seats, go too.`
    : 'This body has no inside of its own: nothing goes, its openings are closed.';
  return `${intro}
    ${open}
    <div class="note">${goes}</div>
    ${pv.share! > 0.6 ? '<div class="note warn">That is more than half of the model. Check the red part is really the inside before going on.</div>' : ''}
    <div class="row"><button class="btn primary sm" data-act="solid-apply">${icon('solid')}Make solid</button></div>
    ${how}`;
}

let hoverLoop: number | null = null;
function drawOpenings(show: boolean) {
  const list = show ? lookups.openings.token === buildToken && lookups.openings.value : null;
  viewport.outlines(list || null, hoverLoop, ui.closeLoops);
}

function reduceTolerance() {
  ui.reduce ??= { keep: 50, tolerance: null };
  return ui.reduce.tolerance ?? Math.max(0.005, round(Math.hypot(...result!.stats.bounds.size) * 0.0004, 3));
}

// Smooth scan: grain and ragged rims out of a scanned body, within a distance.
function scanOptions(editing?: Step<ScanSmoothParams>) {
  if (editing && ui.scanFor !== editing.id) {
    ui.scan = { ...editing.params } as ScanUi;
    ui.scanFor = editing.id;
  }
  if (!editing) ui.scanFor = null;
  const diag = Math.hypot(...result!.stats.bounds.size);
  ui.scan ??= { strength: 4, tolerance: Math.max(0.02, round(diag * 0.0006, 3)), rim: Math.max(0.05, round(diag * 0.002, 2)), edges: true };
  ui.scan.rim ??= ui.scan.tolerance * 4;
  return ui.scan;
}

function panelScanSmooth(editing?: Step<ScanSmoothParams>) {
  const o = scanOptions(editing),
    u = project!.units;
  const done = editing && result!.results.find((r) => r.id === editing.id)?.info;
  return `${head(editing ? 'Change smooth scan' : 'Smooth scan', 'Takes the grain out of a scanned surface and straightens ragged rims.')}
    ${S('surface', 'Surface', `strength ${o.strength} · at most ${fmtLen(o.tolerance, u)}`, `<div class="f">Strength<div class="row"><input type="range" data-field="scan-strength" min="1" max="10" step="1" value="${o.strength}"><span class="mono" id="scan-strength-val">${o.strength}</span></div></div>
    <div class="f">The surface may move at most<div class="row">${numField('scan-tol', round(toUnits(o.tolerance, u), 4), u)}</div>
      <div class="hint">No point moves further than this, so the shape stays as it was. Raise it for coarser grain.</div></div>`)}
    ${S('edges', 'Rims and edges', o.edges ? `at most ${fmtLen(o.rim, u)}` : 'off', `<label class="chk"><input type="checkbox" data-field="scan-edges" ${o.edges ? 'checked' : ''}>Straighten ragged rims and edges</label>
    ${o.edges ? `<div class="f">Rims and edges may move at most<div class="row">${numField('scan-rim', round(toUnits(o.rim, u), 4), u)}</div><div class="hint">A ragged rim waves further than the grain on a panel. The surface beside it follows, fading out.</div></div>` : ''}`, { open: true })}
    ${done ? `<div class="note">${done.moved!.toLocaleString()} points moved, on average ${fmtLen(done.mean!, u, 3)}, at most ${fmtLen(done.most!, u, 3)}${done.creasePoints ? `; ${done.creasePoints.toLocaleString()} points along rims and creases straightened` : ''}.</div>` : ''}
    <div class="row"><button class="btn primary sm" data-act="scan-apply">${icon('smooth')}${editing ? 'Update step' : 'Smooth scan'}</button>${editing ? '<button class="btn ghost sm" data-act="stop-edit">Done</button>' : ''}</div>
    ${about('<div class="hint">Takes the grain out of a scanned surface and straightens ragged rims around openings and cut edges. Creases and panel lines stay sharp, and the body does not shrink.</div>', '<div class="hint">The step goes before Hollow and the fitted details, so walls and windows are made on the cleaned body. Compare with Original under Look.</div>')}`;
}

function panelReduce(editing?: Step<ReduceOptions>) {
  ui.reduce ??= { keep: 50, tolerance: null, count: null, sharp: true, angle: 35 };
  if (editing && ui.reduceFor !== editing.id) {
    const p = editing.params as ReduceOptions & { count?: number; sharp?: boolean; angle?: number };
    ui.reduce = { keep: Math.round((p.target ?? 0.5) * 100), tolerance: p.tolerance!, count: p.count ?? null, sharp: p.sharp !== false, angle: p.angle ?? 35 };
    ui.reduceFor = editing.id;
  }
  if (!editing) ui.reduceFor = null;
  const done = editing && result!.results.find((r) => r.id === editing.id)?.info;
  const n = done ? done.before! : result!.stats.triangles,
    u = project!.units;
  return `${head(editing ? 'Change reduce step' : 'Reduce', 'Fewer triangles where the surface is flat, so heavy files stay quick.')}
    ${S('keep', 'Triangles', `keep ${ui.reduce.keep}% · at most ${fmtLen(reduceTolerance(), u)}`, `<div class="f">Keep<input type="range" data-field="reduce-keep-range" min="5" max="95" step="5" value="${ui.reduce.keep}"><span class="mono" id="reduce-keep-val" style="font-size:12px;font-weight:400">${ui.reduce.keep}% · about ${Math.round((n * ui.reduce.keep) / 100).toLocaleString()} triangles</span></div>
    <div class="f">Or keep this many triangles<div class="row">${numField('reduce-count', ui.reduce.count ?? '', '', '1', 'placeholder="(share above)"')}</div></div>
    <div class="f">The shape may move at most<div class="row">${numField('reduce-tol', round(toUnits(reduceTolerance(), u), 4), u)}</div>
      <div class="hint">No point of the surface moves further than this, either way: Anvil keeps more triangles rather than break it.</div></div>`)}
    ${S('sharp', 'Sharp edges', ui.reduce.sharp !== false ? `kept from ${ui.reduce.angle ?? 35}°` : 'not held', `<label class="chk"><input type="checkbox" data-field="reduce-sharp" ${ui.reduce.sharp !== false ? 'checked' : ''}>Keep sharp edges crisp</label>
      ${ui.reduce.sharp !== false ? `<div class="f sub">Edges sharper than<div class="row">${numField('reduce-angle', ui.reduce.angle ?? 35, '°', '1')}</div><span class="hint">Panel edges and creases at least this sharp stay where they are.</span></div>` : ''}`)}
    <div class="note">${done ? `Before this step: ${n.toLocaleString()} triangles. After: ${done.after!.toLocaleString()}; the surface moved at most ${fmtLen(done.moved ?? 0, u, 3)}.`
 : `Now ${n.toLocaleString()} triangles.`}</div>
    <div class="row"><button class="btn primary sm" data-act="reduce-apply">${editing ? 'Update step' : 'Reduce'}</button>${editing ? '<button class="btn ghost sm" data-act="stop-edit">Done</button>' : ''}</div>
    ${about('<div class="hint">Openings keep their outline.</div>')}`;
}


// ------------------------------------------------------------ shell

const printOf = () => ({ ...DEFAULT_PRINT, ...(project!.print ?? {}) });
// FDM walls are best as whole lines of the nozzle.
function snapWall(t: number) {
  const p = printOf();
  if (p.process !== 'fdm') return round(t, 2);
  return round(Math.max(1, Math.round(t / p.nozzle)) * p.nozzle, 2);
}
const lines = (t: number) => {
  const p = printOf();
  return p.process === 'fdm' ? ` · ${Math.round(t / p.nozzle)} lines of ${p.nozzle} mm` : '';
};

function floorGuide() {
  if (ui.panel === 'floor' || project!.steps.find((s) => s.id === ui.editStep)?.type === 'floor') viewport.planeGuide('z', ui.floor!.at!, 0x3b9cff);
}

function panelFloor(editing?: Step<FloorParams>) {
  const b = result!.stats.bounds,
    u = project!.units;
  ui.floor ??= { mode: 'cut', at: null, blend: 6, editingId: null };
  if (editing && ui.floor.editingId !== editing.id) {
    const ep = editing.params as unknown as { atRear?: number; lip?: number };
    Object.assign(ui.floor, editing.params, { editingId: editing.id, rake: ep.atRear != null, keepLip: !!ep.lip });
  }
  if (!editing) ui.floor.editingId = null;
  const lo = b.min[2],
    hi = b.min[2] + b.size[2] * 0.4;
  if (ui.floor.at == null || (!editing && (ui.floor.at < lo || ui.floor.at > hi))) ui.floor.at = round(lo + b.size[2] * 0.06, 2);
  const f = ui.floor as FloorUi & { at: number };
  const pressed = f.mode === 'squish' && f.at > lo ? Math.round((1 - (f.blend) / (f.at + f.blend - lo)) * 100) : 0;
  return `${head(editing ? 'Change floor line' : 'Floor line', 'Where the underside of the body ends.')}
    <span class="seg"><button data-act="floor-mode" data-v="cut" class="${f.mode === 'cut' ? 'on' : ''}">Cut</button><button data-act="floor-mode" data-v="squish" class="${f.mode === 'squish' ? 'on' : ''}">Squish</button></span>
    ${S('line', 'Floor line', `${fmtLen(f.at - lo, u)} up`, `<div class="hint">${f.mode === 'cut' ? 'Removes everything below the line.' : 'Presses what hangs below the line up onto it. Sills and lips keep their shape, wheel arches stay round, and the wall keeps its thickness.'}</div>
    <div class="f">Floor line at<input type="range" data-field="floor-range" min="${lo}" max="${hi}" step="${(hi - lo) / 400}" value="${f.at}">
      <div class="row">${numField('floor-at', round(toUnits(f.at, u)), u)}<span class="muted">above the lowest point: ${fmtLen(f.at - lo, u)}</span></div></div>`)}
    ${f.mode === 'cut' ? S('more', 'Line and lip', [f.rake && 'raked', f.keepLip && 'lip kept'].filter(Boolean).join(' · ') || 'level, all cut', `
      ${project!.chassis ? `<div class="row"><button class="btn sm" data-act="floor-chassis">${icon('ghost')}From the chassis</button></div><div class="hint">Sets the line at your chassis's deck, plus the gap it keeps: the underside is opened just above the chassis.</div>` : '<div class="hint">With a chassis set, <b>From the chassis</b> sets the line just above its deck.</div>'}
      <label class="chk"><input type="checkbox" data-field="floor-rake" ${f.rake ? 'checked' : ''}>Rake: the line higher at one end</label>
      ${f.rake ? `<div class="f">At the back<div class="row">${numField('floor-rear', round(toUnits(f.atRear ?? f.at, u)), u)}<span class="muted">above the lowest point: ${fmtLen((f.atRear ?? f.at) - lo, u)}</span></div></div>` : ''}
      <label class="chk"><input type="checkbox" data-field="floor-keeplip" ${f.keepLip ? 'checked' : ''}>Open the floor, keep a lip</label>
      ${f.keepLip ? `<div class="f">Lip<div class="row">${numField('floor-lip', round(toUnits(f.lip ?? 2, u)), u)}</div></div>
        <div class="f">Open up to<div class="row">${numField('floor-opento', round(toUnits(f.openTo ?? f.at + 3, u)), u)}<span class="muted">above the lowest point: ${fmtLen((f.openTo ?? f.at + 3) - lo, u)}</span></div></div>
        <div class="hint">For a body with a floor pan: inside the bottom of the sides, less the lip, everything is opened up to this height, so the floor goes and the sides keep their full depth.</div>` : ''}`, { open: !!(f.rake || f.keepLip) }) : ''}
    ${f.mode === 'squish' ? S('squish', 'Squish', `${fmtLen(f.blend, u)} · ${pressed}% shorter`, `<div class="f">Squish reaches up<div class="row">${numField('floor-blend', round(toUnits(f.blend, u)), u)}</div>
      <div class="hint">The zone above the line that is pressed together: ${pressed}% shorter.${pressed > 40 ? ' That is a lot: details there will look squashed.' : ''}</div></div>`, { open: true }) : ''}
    <div class="row"><button class="btn primary sm" data-act="floor-apply">${editing ? 'Update step' : f.mode === 'cut' ? 'Cut' : 'Squish'}</button>${editing ? '<button class="btn ghost sm" data-act="stop-edit">Done</button>' : ''}</div>
    ${editing ? stepWarnings(editing) : ''}
    ${floorLooseNote(editing)}
    ${about('<div class="hint">Below the line is opened up, so the body can sit over a chassis.</div>')}`;
}

const floorLooseCount = (info: unknown): number => {
  const l = (info as { loose?: unknown } | undefined)?.loose;
  return Array.isArray(l) ? l.length : 0;
};

// What the cut set free (an inside box hung from the floor pan), left out and listed.
function floorLooseNote(editing?: Step<FloorParams>): string {
  if (!editing || !result) return '';
  const rep = result.results.find((r) => r.id === editing.id);
  const info = rep?.state === 'ok' ? (rep.info as { loose?: number[]; looseAt?: number[][] } | undefined) : undefined;
  if (!info?.loose?.length) return '';
  const u = project!.units;
  const vol = (mm3: number) => (u === 'in' ? `${round(mm3 / 16387.064, 4)} in³` : `${round(mm3, 1)} mm³`);
  const where = (p?: number[]) => (p ? ` at ${fmtLen(p[0]!, u)}, ${fmtLen(p[1]!, u)}, ${fmtLen(p[2]!, u)}` : '');
  return `<div class="hint">The cut set ${info.loose.length === 1 ? 'a piece' : info.loose.length + ' pieces'} free inside the body, so ${info.loose.length === 1 ? 'it was' : 'they were'} left out: ${info.loose.slice(0, 6).map((v, i) => vol(v) + where(info.looseAt?.[i])).join('; ')}${info.loose.length > 6 ? ` and ${info.loose.length - 6} more` : ''}. These are usually inside walls that stood on the floor pan.</div>`;
}

const hollowStep = () => [...project!.steps].reverse().find((s) => s.type === 'hollow' && s.enabled) as Step<HollowParams & { wall: number }> | undefined;

function hollowOptions() {
  const p = printOf();
  const d = PRINT_WALLS[p.process];
  const editing = project!.steps.find((s) => s.id === ui.editStep && s.type === 'hollow') as Step<HollowParams & { wall: number }> | undefined;
  if (editing && ui.hollow?.for !== editing.id) {
    ui.hollow = { for: editing.id, wall: editing.params.wall, lighten: Number.isFinite(editing.params.top), top: editing.params.top ?? d.top, clean: !!editing.params.clean, detail: editing.params.detail ?? 'normal', smooth: editing.params.smooth ?? 0 };
  } else if (!editing && (!ui.hollow || ui.hollow.for)) {
    // New: cleaned out (an empty shell); steps saved before keep how they built.
    ui.hollow = { for: null, wall: snapWall(d.wall), lighten: false, top: snapWall(d.top), clean: true, detail: 'normal', smooth: 0 };
  }
  return ui.hollow!;
}

function printSettings() {
  const p = printOf();
  const mats = Object.entries(MATERIALS).filter(([, m]) => m.process === p.process);
  return `<div class="f">Printing in<span class="seg"><button data-act="print-process" data-v="resin" class="${p.process === 'resin' ? 'on' : ''}">Resin</button><button data-act="print-process" data-v="fdm" class="${p.process === 'fdm' ? 'on' : ''}">FDM (filament)</button></span>
    <div class="row"><select class="num" style="width:auto" data-field="material">${mats.map(([k, m]) => `<option value="${k}"${p.material === k ? ' selected' : ''}>${m.name}</option>`).join('')}</select>
    ${p.process === 'fdm' ? `<span class="muted">nozzle</span>${numField('nozzle', p.nozzle, 'mm')}` : ''}</div></div>`;
}

function panelHollowClassic(editing?: Step) {
  const o = hollowOptions(),
    u = project!.units;
  const min = PRINT_WALLS[printOf().process].min;
  const check = lookups.check.token === buildToken ? lookups.check.value : null;
  const p = printOf();
  return `${head(editing ? 'Change hollow step' : 'Hollow', 'Builds an even wall inwards from the outside. The outside does not move.')}${hollowKind(editing, 'classic')}
    ${S('print', 'Printing', `${p.process === 'fdm' ? 'FDM' : 'Resin'} · ${MATERIALS[p.material]?.name ?? ''}`, printSettings())}
    ${S('wall', 'Wall', `${fmtLen(o.wall, u)}${o.clean ? ' · cleaned out' : ''}`, `<div class="f">Wall<div class="row">${numField('hollow-wall', round(toUnits(o.wall, u), 3), u)}<span class="muted" style="font-size:12px">${lines(o.wall)}</span></div>
      ${o.wall < min ? `<div class="note warn" style="font-weight:400">Thinner than ${fmtLen(min, u)} may not print or survive a crash.</div>` : ''}</div>
    <label class="chk"><input type="checkbox" data-act="clean-toggle" ${o.clean ? 'checked' : ''}>Clean out the inside</label>`, { open: true })}
    ${S('top', 'Lighten the top', o.lighten ? `${fmtLen(o.top, u)} at the roof` : 'off', o.lighten ? `<div class="f">Wall at the roof<div class="row">${numField('hollow-top', round(toUnits(o.top, u), 3), u)}<span class="muted" style="font-size:12px">${lines(o.top)}</span></div>
      <div class="hint">The wall thins evenly from the sills (${fmtLen(o.wall, u)}) up to the roof. Less weight up high.</div></div>` : '', { sw: { on: o.lighten, act: 'top-toggle' } })}
    ${classicTune(o)}
    <div class="row"><button class="btn primary sm" data-act="hollow-apply">${editing ? 'Update step' : 'Hollow'}</button>${editing ? '<button class="btn ghost sm" data-act="stop-edit">Done</button>' : ''}</div>
    ${about('<div class="hint"><b>Clean out the inside.</b> Everything that is not the outside goes: seats, a dashboard, an old inner wall, closed wheel arches, a floor. The car is shrunk by the wall and all inside it, and straight below it, is cut away, so you get an empty shell, open underneath.</div>', check?.kind === 'shell' || !check ? '<div class="hint">If the model is already hollow, its old inside wall is replaced by the new one.</div>' : '')}`;
}

// ------------------------------------------------------------ the stepped Hollow

const STEPPED_COLORS: Record<string, number> = { arch: 0xe5484d, 'side window': 0x3b82f6, angled: 0xe879b9, front: 0xf2a33a, rear: 0x9b6dd6, top: 0x22a06b, underside: 0xb8a632 };
const STEPPED_STAGES: [SteppedUi['stage'], string][] = [
  ['outside', 'Outside'],
  ['openings', 'Openings'],
  ['wall', 'Wall'],
  ['check', 'Check'],
];
const openingName = (o: { kind: string; view: string }) => {
  const side = o.view === 'left' ? ' (left)' : o.view === 'right' ? ' (right)' : '';
  return ({ arch: 'Wheel arch', 'side window': 'Side window', angled: 'Opening at an angle', front: 'Front opening', rear: 'Rear opening', top: 'Opening on top', underside: 'Underside' } as Record<string, string>)[o.kind] + side;
};
const DEPTH_NAMES: Record<OpeningDepth, string> = { centre: 'To the centre line', across: 'Right across', wall: 'Through the wall' };

// The Hollow step being changed, when it is a stepped one.
function steppedEditing() {
  const s = project!.steps.find((x) => x.id === ui.editStep && x.type === 'hollow');
  return s && (s.params as { method?: string }).method === 'stepped' ? (s as unknown as Step<SteppedHollowParams>) : undefined;
}
function steppedOptions(): SteppedUi {
  const editing = steppedEditing();
  const d = PRINT_WALLS[printOf().process];
  if (editing && ui.stepped?.for !== editing.id)
    ui.stepped = { for: editing.id, stage: 'check', wall: editing.params.wall, choices: { ...(editing.params.openings ?? {}) }, showGoes: true, preview: null, key: null, busy: false, error: null, tune: tuneOf(editing.params) };
  else if (!editing && (!ui.stepped || ui.stepped.for)) ui.stepped = { for: null, stage: 'outside', wall: snapWall(d.wall), choices: {}, showGoes: true, preview: null, key: null, busy: false, error: null, tune: {}, kind: ui.stepped?.kind };
  return ui.stepped!;
}
// The steps before the Hollow step: what it works on.
function stepsBeforeHollow() {
  const editing = steppedEditing();
  const at = editing ? project!.steps.findIndex((x) => x.id === editing.id) : project!.steps.length;
  return project!.steps.slice(0, at);
}
const steppedKey = (o: SteppedUi) => JSON.stringify([buildToken, o.for, o.wall, o.choices, o.tune.detail, o.tune.gap, o.tune.floor]);
async function findSteppedNow() {
  const o = steppedOptions();
  o.busy = true;
  o.error = null;
  renderPanel();
  const key = steppedKey(o);
  try {
    o.preview = await call('hollowPreview', { steps: stepsBeforeHollow(), wall: o.wall, openings: o.choices, detail: o.tune.detail, gap: o.tune.gap, floor: o.tune.floor });
    o.key = key;
  } catch (e) {
    o.error = (e as Error).message;
    o.preview = null;
  }
  o.busy = false;
  renderPanel();
}

// ---- Fine-tune: the settings that depend on the body. Folded away; each
// left at its usual value builds as Hollow always has.
const DETAIL_NAMES: [HollowDetail, string, string][] = [
  ['fast', 'Fast', 'A coarser grid: quicker, for a first try'],
  ['normal', 'Normal', 'The usual grid'],
  ['fine', 'Fine', 'A finer grid: thin parts (pillars, mirrors, a spoiler) come out truer. Takes longer'],
];
const detailSeg = (act: string, on: HollowDetail) => `<span class="seg">${DETAIL_NAMES.map(([v, name, tip]) => `<button data-act="${act}" data-v="${v}" class="${on === v ? 'on' : ''}" title="${tip}">${name}</button>`).join('')}</span>`;
function tuneOf(p: SteppedTune): SteppedTune {
  const t: SteppedTune = {};
  if (p.detail && p.detail !== 'normal') t.detail = p.detail;
  if (p.smooth) t.smooth = p.smooth;
  if (p.floor === false) t.floor = false;
  return t;
}
const STEPPED_SMOOTH: [number, string, string][] = [
  [0, 'Follows the outside', 'The wall is as thick as set everywhere'],
  [0.5, 'Rounded', 'Inside corners rounded off (half a wall): easier to clean and print. The wall gets thicker in tight corners, never thinner'],
  [1, 'More rounded', 'Inside corners rounded off by a whole wall'],
];
function steppedTune(o: SteppedUi) {
  const t = o.tune;
  const parts = [t.detail && DETAIL_NAMES.find((d) => d[0] === t.detail)![1], t.smooth && STEPPED_SMOOTH.find((s) => s[0] === t.smooth)?.[1].toLowerCase(), t.floor === false && 'floor kept'].filter(Boolean);
  return S('tune', 'Fine-tune', parts.length ? parts.join(' · ') : 'as usual', `<div class="f">Detail${detailSeg('sh-detail', t.detail ?? 'normal')}</div>
    <div class="f">Inside<span class="seg">${STEPPED_SMOOTH.map(([v, name, tip]) => `<button data-act="sh-smooth" data-v="${v}" class="${(t.smooth ?? 0) === v ? 'on' : ''}" title="${tip}">${name}</button>`).join('')}</span>
      <div class="hint">${STEPPED_SMOOTH.find((s) => s[0] === (t.smooth ?? 0))?.[2] ?? ''}.</div></div>
    <label class="chk"><input type="checkbox" data-act="sh-floor" ${t.floor === false ? '' : 'checked'}>Cut out a closed floor</label>
    ${t.floor === false ? '<div class="hint">The floor stays, so the inside is closed. For resin, drill a hole in it so the resin can drain.</div>' : ''}
    ${parts.length ? '<div class="row"><button class="btn ghost sm" data-act="sh-tune-reset">Back to the usual settings</button></div>' : ''}`, { open: false });
}
const CLASSIC_SMOOTH: [number, string, string][] = [
  [0, 'Follows the outside', 'Every corner of the inside a wall from the outside'],
  [1, 'Smoothed', 'The fine detail of the outside (panel lines, badges) fades from the inside. The wall gets thicker there, never thinner'],
  [2, 'Smoother', 'Smoothed more'],
];
// The fine-tuning a Hollow step was built with, for its line in the steps list.
function tuneSummary(p: object, u: Units) {
  const q = p as SteppedTune & { method?: string; clay?: number; arches?: boolean };
  const stepped = q.method === 'stepped';
  const bits = [
    q.method === 'clay' && 'clay',
    q.method === 'clay' && q.clay != null && q.clay !== CLAY_USUAL && `${fmtLen(q.clay, u, 1)} clay`,
    q.method === 'master' && 'master',
    q.method !== 'scan' && q.method !== 'master' && q.detail && q.detail !== 'normal' && `${q.detail} detail`,
    q.method === 'scan' && typeof q.detail === 'number' && q.detail < ((p as { wall?: number }).wall ?? 1) / 7 && 'fine detail',
    q.smooth && (stepped || q.method === 'clay' ? STEPPED_SMOOTH.find((s) => s[0] === q.smooth)?.[1] : CLASSIC_SMOOTH[q.smooth]?.[1])?.toLowerCase(),
    stepped && q.floor === false && 'floor kept',
    q.method === 'clay' && q.arches === false && 'wheel tubs kept',
    q.method === 'shell' && 'shell',
    q.method === 'field' && 'wrap',
    q.method === 'scan' && 'scan',
    q.method === 'shell' && !(p as { chassis?: unknown }).chassis && 'no arches cut (no chassis)',
  ].filter(Boolean);
  return bits.length ? ` · ${bits.join(', ')}` : '';
}
function classicTune(o: HollowUi) {
  const parts = [o.detail !== 'normal' && DETAIL_NAMES.find((d) => d[0] === o.detail)![1], o.smooth && CLASSIC_SMOOTH[o.smooth][1].toLowerCase()].filter(Boolean);
  return S('tune', 'Fine-tune', parts.length ? parts.join(' · ') : 'as usual', `<div class="f">Detail${detailSeg('hl-detail', o.detail)}</div>
    <div class="f">Inside<span class="seg">${CLASSIC_SMOOTH.map(([v, name, tip]) => `<button data-act="hl-smooth" data-v="${v}" class="${o.smooth === v ? 'on' : ''}" title="${tip}">${name}</button>`).join('')}</span>
      <div class="hint">${CLASSIC_SMOOTH[o.smooth][2]}.</div></div>
    ${parts.length ? '<div class="row"><button class="btn ghost sm" data-act="hl-tune-reset">Back to the usual settings</button></div>' : ''}`, { open: false });
}

// The Hollows side by side: the Master Hollow (a finished slot car body in one go), the stepped one (four steps, openings cut
// straight through) and the classic one (one step, an even wall). A step
// keeps the one it was made with.
const HOLLOW_KINDS: [HollowKind, string, string][] = [
  ['master', 'Master', 'Master Hollow: a slot car body in one go. Smooth and light inside, the windows and wheel arches open, the outside untouched'],
  ['stepped', 'Stepped', 'Four steps: the outside, the openings, the wall, the check'],
  ['clay', 'Clay', 'One step: clay pressed on the outside finds it, and the wall is carved behind it. No openings to find: where the clay gets in, it is open'],
  ['shell', 'Shell', 'One step: the outer skin kept exactly, the wall inwards from it as thick as set, the wheel arches cut out square for your chassis\'s tyres'],
  ['field', 'Wrap', 'One step, all in the engine: the car is wrapped to find its outside and its inside, the outer skin found from that, the wall inwards from it. The openings are the body\'s own'],
  ['scan', 'Scan', 'For scans and game rips that are already a shell, often open underneath and paper-thin: the shell is thickened inwards to the wall, its outside kept'],
  ['classic', 'Classic', 'One step: an even wall, with Clean out the inside and Lighten the top'],
];
function hollowKind(editing: Step | undefined, kind: HollowKind) {
  if (editing) return `<div class="hint">Made with the ${HOLLOW_KINDS.find((k) => k[0] === kind)?.[1] ?? kind} Hollow.</div>`;
  return `<span class="seg sh-kind">${HOLLOW_KINDS.map(([v, name, tip]) => `<button data-act="sh-kind" data-v="${v}" class="${kind === v ? 'on' : ''}" title="${tip}">${name}</button>`).join('')}</span>`;
}
const methodOf = (s: Step): HollowKind => {
  const m = (s.params as { method?: string }).method;
  return m === 'stepped' || m === 'clay' || m === 'shell' || m === 'field' || m === 'scan' || m === 'master' ? m : 'classic';
};

function panelHollow(editing?: Step) {
  const kind = editing ? methodOf(editing) : (ui.stepped?.kind ?? 'stepped');
  if (kind === 'master') return panelMaster(editing);
  if (kind === 'classic') return panelHollowClassic(editing);
  if (kind === 'clay') return panelClay(editing);
  if (kind === 'shell') return panelShell(editing);
  if (kind === 'field') return panelWrap(editing);
  if (kind === 'scan') return panelScanHollow(editing);
  return panelStepped(editing);
}

// ------------------------------------------------------------ the Master Hollow (in the engine)

/** The Master Hollow's panel: its choices, the car they are for, and the name typed for saved settings. */
type MasterUi = MasterChoices & { for: string | null; car: object; name: string };
const MASTER_COLORS = { windows: 0x3b82f6, arches: 0xe5484d, off: 0x888888 };
const MASTER_TEXT: Record<MasterSize, [string, string]> = {
  roof: ['Roof', 'The wall of the roof'],
  sill: ['Sills', 'The wall low down, along the sides'],
  pillar: ['Pillars', 'How deep the window pillars are, inwards. Seen from outside they stay as slim as the car has them'],
  least: ['Thinnest spot', 'The inside is never cut closer to the outside than this'],
  round: ['Roundness inside', 'The radius of the ball that fits everywhere inside: larger gives a smoother, rounder inside'],
};
function masterEditing() {
  const s = project!.steps.find((x) => x.id === ui.editStep && x.type === 'hollow');
  return s && methodOf(s) === 'master' ? (s as unknown as Step<MasterParams>) : undefined;
}
const masterStart = (): MasterMeasures => ({ wall: snapWall(PRINT_WALLS[printOf().process].wall), own: {}, edge: 'flat', pockets: 0 });
function masterOptions(): MasterUi {
  const editing = masterEditing(),
    car = project!.source;
  // (Made anew: it has not heard what Windows says.)
  if (editing && ui.master?.for !== editing.id) (ui.master = { ...masterChoices(editing.params), for: editing.id, car, name: '' }), (masterTold = '');
  // (The openings and the edge's height belong to one car: another car starts afresh.)
  else if (!editing && (!ui.master || ui.master.for || ui.master.car !== car)) (ui.master = { ...masterChoices(masterStart()), for: null, car, name: '' }), (masterTold = '');
  return ui.master!;
}
const masterOpen = () => {
  const s = project?.steps.find((x) => x.id === ui.editStep);
  return !!result && (s ? s.type === 'hollow' && methodOf(s) === 'master' : ui.panel === 'hollow' && ui.stepped?.kind === 'master');
};

// The openings found on the body before this step: looked for once for each such body.
const masterFind: { key: string | null; value: MasterOpenings | null; error: string | null; busy: boolean; token: number; step: string | null; now: string } = { key: null, value: null, error: null, busy: false, token: -1, step: null, now: '' };
// (A model read in again may have the same name and size: each has its own number.)
const sourceNo = new WeakMap<object, number>();
let sourcesSeen = 0;
function masterFound(): MasterOpenings | null {
  const m = masterFind;
  const at = project!.steps.findIndex((x) => x.id === ui.editStep);
  const steps = at < 0 ? project!.steps : project!.steps.slice(0, at);
  const chassis = shellChassis();
  // (The steps are only compared when something was built since.)
  const source = project!.source;
  if (!sourceNo.has(source)) sourceNo.set(source, ++sourcesSeen), (m.now = '');
  if (m.token !== buildToken || m.step !== ui.editStep || !m.now) {
    m.now = JSON.stringify([sourceNo.get(source), chassis, masterOptions().strip, masterOptions().keepStrips, steps.filter((s) => s.enabled).map((s) => [s.type, s.params])]);
    m.token = buildToken;
    m.step = ui.editStep;
  }
  if (m.key === m.now) return m.value;
  if (!m.busy) {
    const key = m.now;
    m.busy = true;
    onBody('masterOpenings', { steps, params: { chassis, wall: masterOptions().wall, ...(masterOptions().strip != null ? { strip: masterOptions().strip } : {}), ...(masterOptions().keepStrips?.length ? { keepStrips: masterOptions().keepStrips } : {}) } })
      .then((v) => {
        if (!v || !Array.isArray(v.windows) || !Array.isArray(v.arches)) throw Error('The engine gave no answer about the openings.');
        Object.assign(m, { key, value: v, error: null });
      })
      .catch((e: Error) => Object.assign(m, { key, value: null, error: e.message }))
      .finally(() => {
        m.busy = false;
        if (project && masterOpen()) renderPanel();
      });
  }
  return null;
}

// The openings on the car: chosen ones in their colour, the others grey.
let masterShown = false;
function drawMaster(on: boolean) {
  const found = on && masterFind.key === masterFind.now ? masterFind.value : null;
  if (!found) {
    if (masterShown) viewport.curves(null);
    masterShown = false;
    return;
  }
  const o = masterOptions();
  viewport.curves(
    (['windows', 'arches'] as const).flatMap((kind) =>
      found[kind].filter((x) => (x.points?.length ?? 0) > 2).map((x) => {
        const open = o[kind === 'windows' ? 'openWindows' : 'openArches'] && isTicked(o, kind, x);
        return { points: x.points!, closed: true, active: open, color: open ? MASTER_COLORS[kind] : MASTER_COLORS.off };
      }),
    ),
  );
  masterShown = true;
}

// Your own saved measurements, from the library.
const masterSets: { list: HollowSet[] | null; busy: boolean; error: string | null } = { list: null, busy: false, error: null };
function masterSetList(): HollowSet[] {
  if (masterSets.list || masterSets.busy || masterSets.error) return masterSets.list ?? [];
  masterSets.busy = true;
  library()
    .then((db) => (masterSets.list = listHollowSets(db)))
    .catch((e: Error) => (masterSets.error = e.message))
    .finally(() => {
      masterSets.busy = false;
      if (project && masterOpen()) renderPanel();
    });
  return [];
}
/** The saved settings the panel shows now: 'usual', a saved one's id, or '' for others. */
const masterSetNow = (o: MasterUi) => (sameMeasures(o, masterStart()) ? 'usual' : masterSetList().find((s) => sameMeasures(o, s))?.id ?? '');

// The engine's name of an opening, with its side when there is one on both.
const sideName = (x: { id: string; name?: string; side?: string | number }) => {
  const name = x.name ?? x.id;
  return (x.side === 'left' || x.side === 'right') && !/left|right/i.test(name) ? `${name}, ${x.side}` : name;
};
// What the Windows panel says about the windows goes into this panel's ticks, each time it changed there.
// (masterTold: the answers it heard last, on which body. No answers is said too: all as Anvil would.)
let masterTold = '';
// Hollow was pressed, and Anvil still looks for the windows.
let masterWaits = false;
const windowsSay = () => JSON.stringify([winPanel.bodyKey(), project!.windows ?? null]);
function hearWindows(o: MasterUi, list = winPanel.list()) {
  const say = windowsSay();
  if (!list || masterTold === say) return;
  masterTold = say;
  const { openWindows, ticks, strip, keepStrips } = masterChoices({ ...masterParams(o, { chassis: null, strokes: [], detail: undefined }), ...masterWindows(list) });
  // (A step that was made with the windows closed keeps that.)
  Object.assign(o, { strip, keepStrips, ticks: { ...o.ticks, windows: ticks.windows }, ...(o.for ? {} : { openWindows }) });
  masterFind.now = '';
}
function masterOpeningList(o: MasterUi) {
  const mine = winPanel.list();
  if (mine) hearWindows(o, mine);
  // (Looked for once this panel has its own openings; no ticks are shown before it has heard the user's own.)
  else if (!winPanel.lookFailed && !masterFind.busy && masterFind.key) void winPanel.known().then(() => project && masterOpen() && renderPanel());
  const theirs = mine ? notForMaster(mine) : {};
  const found = masterFound();
  if (!found || (!mine && !winPanel.lookFailed))
    return masterFind.busy || found
      ? '<div class="hint">Looking for the windows and wheel arches…</div>'
      : `<div class="note warn" style="font-weight:400">The openings could not be found: ${esc(masterFind.error ?? '')}</div><div class="row"><button class="btn sm" data-act="ms-find">Look again</button></div>`;
  const list = (kind: 'windows' | 'arches', on: boolean, act: string, label: string, none: string) => {
    const color = `#${MASTER_COLORS[kind].toString(16).padStart(6, '0')}`;
    const rows = found[kind]
      .map((x) => {
        const small = x.sure === false ? x.why || 'Anvil is not sure this is an opening.' : kind === 'windows' ? (x.kind === 'closed' ? 'has glass, which is cut out' : 'already a hole in the model') : '';
        const left = kind === 'windows' ? theirs[x.id] : undefined;
        if (left) return `<div class="prow off"><input type="checkbox" disabled aria-label="${esc(sideName(x))}"><i class="sw-dot" style="background:var(--faint)"></i><span><b>${esc(sideName(x))}</b><small>${esc(left)}</small></span></div>`;
        return `<label class="prow"><input type="checkbox" data-act="ms-tick" data-v="${kind}|${esc(x.id)}" ${isTicked(o, kind, x) ? 'checked' : ''}><i class="sw-dot" style="background:${isTicked(o, kind, x) ? color : 'var(--faint)'}"></i><span><b>${esc(sideName(x))}</b>${small ? `<small>${esc(small)}</small>` : ''}</span></label>`;
      })
      .join('');
    return `<label class="chk"><input type="checkbox" data-act="${act}" ${on ? 'checked' : ''}>${label}</label>
      ${on ? (rows ? `<div class="plist flat">${rows}</div>` : `<div class="hint">${none}</div>`) : ''}`;
  };
  // (Those the user added, or took from a suggestion: the Windows step cuts them right after.)
  const own = mine ? stepWindows(mine, 'master').filter((w) => !w.openedBy && w.state === 'open').map((w) => w.name.toLowerCase()) : [];
  return `${list('windows', o.openWindows, 'ms-windows', 'Open the windows', own.length ? `From Windows, cut right after: ${esc(own.join(', '))}.` : 'No windows found. You can add them yourself in Windows.')}
    ${list('arches', o.openArches, 'ms-arches', 'Open the wheel arches', 'No wheel arches found.')}
    <div class="hint">What is ticked is cut open; the outlines show on the car. Anvil leaves one unticked when it is not sure, and says why. Windows shows them as glass, and changes them.</div>
    ${(found.notes ?? []).filter((n) => !own.length || !/^No windows were found/.test(n)).map((n) => `<div class="hint">${esc(n)}</div>`).join('')}`;
}

function panelMaster(editing?: Step) {
  const o = masterOptions(),
    u = project!.units,
    p = printOf();
  const min = PRINT_WALLS[p.process].min;
  const step = masterEditing();
  const rep = step && result!.results.find((r) => r.id === step.id);
  const info = rep?.state === 'ok' ? (rep.info as unknown as MasterInfo | undefined) : undefined;
  const openings = masterOpeningList(o);
  const found = masterFind.key === masterFind.now ? masterFind.value : null;
  const chosen = (kind: 'windows' | 'arches', on: boolean) => (on ? (found?.[kind] ?? []).filter((x) => isTicked(o, kind, x)).length : 0);
  const low = found?.edge?.lowest ?? 0;
  const own = MASTER_SIZES.filter((k) => o.own[k] != null).length + (o.edge === 'flat' && o.edgeAt != null ? 1 : 0) + (o.pockets ? 1 : 0) + (o.strip != null ? 1 : 0) + (o.seat ? 1 : 0);
  // (Only a thin shell's wheel wells are made round the chassis's tyres.)
  const stale = !!step && !!info?.shell && !sameChassis(step.params.chassis, shellChassis());
  const set = masterSetNow(o);
  const saved = masterSetList();
  const setName = set === 'usual' ? 'Usual' : saved.find((s) => s.id === set)?.name;

  const edge = `<span class="seg"><button data-act="ms-edge" data-v="flat" class="${o.edge === 'flat' ? 'on' : ''}" title="One level cut all round, so the body stands flat">Cut flat</button><button data-act="ms-edge" data-v="keep" class="${o.edge === 'keep' ? 'on' : ''}" title="The lower edge stays as the car has it">As the model</button></span>
    <div class="hint">${o.edge === 'keep' ? 'The lower edge keeps the shape the car has.' : o.edgeAt != null ? `Cut level at your own height, ${fmtLen(o.edgeAt - low, u)} above the lowest point of the car.` : found?.edge ? `Cut level at the height Anvil found, ${fmtLen(found.edge.z - low, u)} above the lowest point of the car.` : 'Cut level, at the height Anvil finds.'}</div>`;
  const more = `<div class="g2">${MASTER_SIZES.map((k) => `<span class="fx" title="${MASTER_TEXT[k][1]}">${MASTER_TEXT[k][0]}${numField(`ms-${k}`, round(toUnits(masterSize(o, k), u), 3), u)}</span>`).join('')}</div>
    <div class="hint">These follow the wall until you set your own. <b>Pillars</b> is their depth inwards: from outside they stay as slim as the car has them. <b>Roundness inside</b> is the radius of a ball that fits everywhere inside.</div>
    <div class="f"><span class="fx" title="A strip between two windows that is slimmer than this goes with the glass, and the two become one window. Empty: as Anvil does it">Slimmest strip between windows${numField('ms-strip', o.strip == null ? '' : round(toUnits(o.strip, u), 3), u, 'any', 'placeholder="usual" min="0"')}</span></div>
    <label class="chk"><input type="checkbox" data-act="ms-seat" ${o.seat ? 'checked' : ''}>Level edge for the glass</label>
    ${o.seat ? `<div class="g2"><span class="fx" title="How wide it runs round each window">Width${numField('ms-seat-width', round(toUnits(o.seat.width, u), 3), u)}</span><span class="fx" title="It never makes the wall thinner than this, but for the very edge of the opening">Thinnest wall there${numField('ms-seat-wall', round(toUnits(o.seat.wall, u), 3), u)}</span><span class="fx" title="How far behind the outside of the glass it lies. Empty: as shallow as the wall allows">Depth${numField('ms-seat-depth', o.seat.depth ? round(toUnits(o.seat.depth, u), 3) : '', u, 'any', 'placeholder="auto" min="0"')}</span></div>` : ''}
    <div class="hint">Leaves the wall inside level round each window, so flat sheet lies on it all round and sits less deep. The outside does not change; the posts between the windows get weaker.</div>
    ${masterSize(o, 'least') < min ? `<div class="note warn" style="font-weight:400">A thinnest spot under ${fmtLen(min, u)} may not print or survive a crash.</div>` : ''}
    ${o.edge === 'flat' ? `<label class="chk"><input type="checkbox" data-act="ms-edgeown" ${o.edgeAt != null ? 'checked' : ''} ${found?.edge || o.edgeAt != null ? '' : 'disabled'}>Own height for the lower edge</label>
      ${o.edgeAt != null ? `<div class="f">Lower edge at<div class="row">${numField('ms-edgeat', round(toUnits(o.edgeAt - low, u), 3), u)}<span class="muted">above the lowest point of the car</span></div></div>` : ''}` : ''}
    <label class="chk"><input type="checkbox" data-act="ms-pockets" ${o.pockets ? 'checked' : ''}>Give deep pockets a floor</label>
    ${o.pockets ? `<div class="f">They stay this deep<div class="row">${numField('ms-pocketat', round(toUnits(o.pockets, u), 3), u)}</div></div>` : ''}
    <div class="hint">Small deep holes in the outside, for a lamp or behind a door handle, stand as bumps inside. With a floor the inside is smooth there; from outside they are less deep.</div>
    ${own ? '<div class="row"><button class="btn ghost sm" data-act="ms-reset">Back to the usual settings</button></div>' : ''}`;
  const sets = `<div class="f">Use<div class="row"><select class="num" style="width:auto" data-field="ms-set">${set ? '' : '<option value="" selected>Not saved yet</option>'}<option value="usual"${set === 'usual' ? ' selected' : ''}>Usual</option>${saved.map((s) => `<option value="${esc(s.id)}"${set === s.id ? ' selected' : ''}>${esc(s.name)}</option>`).join('')}</select>${set && set !== 'usual' ? '<button class="btn sm ghost danger" data-act="ms-set-delete">Delete</button>' : ''}</div></div>
    ${set ? '' : `<div class="f">Save these as<div class="row"><span class="num" style="flex:1"><input data-field="ms-name" type="text" maxlength="60" placeholder="A name of your own" value="${esc(o.name)}" style="font-family:var(--font-ui)"></span><button class="btn sm" data-act="ms-set-save">${icon('save')}Save</button></div></div>`}
    <div class="hint">Keeps the wall, the measurements under More and the choice for the lower edge, to use on another car. The openings and your own height for the edge belong to this car and are not kept. Saving under a name you used before replaces it.</div>
    ${masterSets.error ? `<div class="note warn" style="font-weight:400">Your saved settings could not be read: ${esc(masterSets.error)}</div>` : ''}`;

  let check = '';
  if (step && rep?.state === 'error') check = `<div class="note warn">${esc(rep.error ?? 'Hollow could not be done.')}</div>`;
  else if (step && !info) check = '<div class="hint">Building…</div>';
  else if (info) {
    const opened = masterOpened(info),
      grams = masterWeight(info, MATERIALS[p.material].density);
    // (Only what was asked for and could not be opened, not what the user left out.)
    const failed = [...(info.windows ?? []).filter((x) => o.openWindows && o.ticks.windows[x.id] !== false), ...(info.arches ?? []).filter((x) => o.openArches && o.ticks.arches[x.id] !== false)].filter((x) => !x.opened);
    check = `<div class="note">${opened ? `Opened: ${opened}.` : 'No windows or wheel arches were opened.'}${info.edge ? ` The lower edge was ${info.edge.cut ? 'cut flat' : 'left as the model has it'}.` : ''}</div>
      <div class="kv"><div><span>Weight</span><b>${grams != null ? `${grams.toFixed(1)} g` : '–'}</b></div><div><span>Usual wall</span><b>${info.median != null ? fmtLen(info.median, u) : '–'}</b></div><div><span>Thinnest place</span><b>${info.thinnest != null ? fmtLen(info.thinnest, u) : '–'}</b></div></div>
      ${info.thinnest != null && info.thinnest < min ? `<div class="note warn" style="font-weight:400">The thinnest place is under ${fmtLen(min, u)}. Paint thickness lists the thin spots and can thicken them from the inside.</div>` : ''}
      ${info.deepPockets && !o.pockets ? `<div class="note" style="font-weight:400">${info.deepPockets === 1 ? 'One small deep pocket in the outside stands' : `${info.deepPockets} small deep pockets in the outside stand`} as ${info.deepPockets === 1 ? 'a bump' : 'bumps'} inside. With a floor in them the inside is smooth there; seen from outside they are less deep.<div class="row" style="margin-top:6px"><button class="btn sm" data-act="ms-floors">Give them a floor</button></div></div>` : ''}
      ${info.crossings ? `<div class="note warn" style="font-weight:400">${info.crossings.toLocaleString()} places where the surface runs through itself. Look at them in Repair › Check.</div>` : ''}
      ${failed.map((x) => `<div class="hint"><b>${esc(sideName(x))}</b> was not opened${x.why ? `: ${esc(x.why)}` : '.'}</div>`).join('')}
      ${(info.notes ?? []).map((n) => `<div class="hint">${esc(n)}</div>`).join('')}
      ${info.thinnestAt ? '<div class="row"><button class="btn sm" data-act="ms-thinnest">Show the thinnest place</button></div>' : ''}`;
  }
  return `${head(editing ? 'Change Master Hollow' : 'Master Hollow', 'Makes a slot car body in one go: hollow, light and smooth inside, with the windows and wheel arches open. The outside you see does not change.')}${hollowKind(editing, 'master')}
    ${check}
    ${S('print', 'Printing', `${p.process === 'fdm' ? 'FDM' : 'Resin'} · ${MATERIALS[p.material]?.name ?? ''}`, printSettings(), { open: false })}
    ${S('wall', 'Wall', fmtLen(o.wall, u), `<div class="f">Wall<div class="row">${numField('ms-wall', round(toUnits(o.wall, u), 3), u)}<span class="muted" style="font-size:12px">${lines(o.wall)}</span></div>
      ${o.wall < min ? `<div class="note warn" style="font-weight:400">Thinner than ${fmtLen(min, u)} may not print or survive a crash.</div>` : ''}</div>`, { open: true })}
    ${S('openings', 'Openings', found ? `${chosen('windows', o.openWindows)} windows · ${chosen('arches', o.openArches)} arches` : masterFind.busy ? 'looking…' : '', openings, { open: true })}
    ${S('edge', 'Lower edge', o.edge === 'keep' ? 'as the model' : 'cut flat', edge, { open: true })}
    ${S('more', 'More', own ? `${own} of your own` : 'as usual', more, { open: false })}
    ${S('sets', 'Saved settings', setName ? esc(setName) : 'not saved', sets, { open: false })}
    ${stale ? '<div class="note warn" style="font-weight:400">The chassis has changed since this step was made. Update the step to use it.</div>' : ''}
    <div class="row"><button class="btn primary sm" data-act="ms-apply"${masterWaits ? ' disabled' : ''}>${masterWaits ? 'Looking for the windows…' : editing ? 'Update step' : 'Hollow'}</button>${editing ? '<button class="btn ghost sm" data-act="stop-edit">Done</button>' : ''}</div>
    ${about('<div class="hint"><b>How it works.</b> The windows and wheel arches are closed for a moment, so Anvil can tell what is the outside of the car. An inner shape is made a wall in from it, with room for a ball everywhere, so there are no ridges or corners inside. Thin or torn places get material behind them. The inner shape is taken out through the floor, and then the windows, the wheel arches and the lower edge are cut. The outside keeps the triangles of your model. Needs the engine.</div>')}`;
}

// ------------------------------------------------------------ the Scan Hollow (Anvil 2.0, in the engine)

function scanHollowEditing() {
  const s = project!.steps.find((x) => x.id === ui.editStep && x.type === 'hollow');
  return s && methodOf(s) === 'scan' ? (s as unknown as Step<{ method: 'scan'; wall: number; detail?: number }>) : undefined;
}
function scanHollowOptions(): ScanHollowUi {
  const editing = scanHollowEditing();
  const d = PRINT_WALLS[printOf().process];
  if (editing && ui.scanHollow?.for !== editing.id) ui.scanHollow = { for: editing.id, wall: editing.params.wall, closeThin: !!(editing.params as { closeThin?: number }).closeThin, detail: editing.params.detail != null && editing.params.detail < editing.params.wall / 7 ? 'fine' : 'normal' };
  else if (!editing && (!ui.scanHollow || ui.scanHollow.for)) ui.scanHollow = { for: null, wall: snapWall(d.wall), detail: 'normal' };
  return ui.scanHollow!;
}
function panelScanHollow(editing?: Step) {
  const o = scanHollowOptions(),
    u = project!.units;
  const min = PRINT_WALLS[printOf().process].min;
  const p = printOf();
  const step = scanHollowEditing();
  const rep = step && result!.results.find((r) => r.id === step.id);
  const info = rep?.state === 'ok' ? (rep.info as unknown as ScanInfo | undefined) : undefined;
  const vol = (mm3: number) => (u === 'in' ? `${round(mm3 / 16387.064, 4)} in³` : `${round(mm3, 2)} mm³`);
  const ch = shellChassis();
  const stale = !!step && !sameChassis((step.params as { chassis?: ShellChassis | null }).chassis, ch);
  const touching = (info?.wheels ?? []).filter((w) => w.touches > 0);
  const wellText = ch
    ? `<div class="hint">Each arch stays as the body has it. Behind it, what the model has in the wheel well (its own wheels, tubs, liners, a well roof lower than the tyre) is taken out round the chassis's tyres, and the wall does not grow into the tyres' room. The bodywork is never cut.</div>
      ${touching.length ? `<div class="note warn" style="font-weight:400">The tyres touch the bodywork at ${touching.map((w) => w.wheel).join(', ')}: the body is not cut there. Check the chassis (Chassis › Chassis), or raise the body.</div>` : ''}
      ${stale ? '<div class="note warn" style="font-weight:400">The chassis has changed since this step was made. Update the step to empty the wells for it.</div>' : ''}`
    : `<div class="note warn" style="font-weight:400">Set a chassis first: the wheel wells are emptied round its tyres. Without one, the wells stay as the model has them, and may block the wheels.</div>
      <div class="row"><button class="btn sm" data-act="tool" data-v="chassis">${icon('ghost')}Chassis</button></div>
      <div class="hint">No chassis yet? Make one that matches this body in SlotForge Frame, then load it here: Chassis › Load chassis from Frame.</div>`;
  const check = !step
    ? ''
    : rep?.state === 'error'
      ? `<div class="note warn">${esc(rep.error ?? 'Hollow could not be done.')}</div>`
      : !info
        ? '<div class="hint">Building…</div>'
        : `<div class="kv"><div><span>Outside faces</span><b>${info.outerFaces.toLocaleString()}</b></div><div><span>Inside faces of thin sheets</span><b>${info.innerFaces.toLocaleString()}</b></div><div><span>Crumbs left out</span><b>${info.crumbs.toLocaleString()}</b></div><div><span>Took</span><b>${round(Object.values(info.times).reduce((a, b) => Math.max(a, b), 0), 1)} s</b></div></div>
          ${info.loose?.length ? `<div class="hint">Not joined to the body, so left out: ${info.loose.slice(0, 8).map(vol).join(', ')}${info.loose.length > 8 ? ` and ${info.loose.length - 8} more` : ''}.</div>` : ''}`;
  return `${head(editing ? 'Change hollow step' : 'Hollow', 'For scans and game rips that are already a shell: the shell is thickened inwards to the wall, its outside kept.')}${hollowKind(editing, 'scan')}
    ${S('print', 'Printing', `${p.process === 'fdm' ? 'FDM' : 'Resin'} · ${MATERIALS[p.material]?.name ?? ''}`, printSettings())}
    ${S('wall', 'Wall', fmtLen(o.wall, u), `<div class="f">Wall<div class="row">${numField('scanh-wall', round(toUnits(o.wall, u), 3), u)}<span class="muted" style="font-size:12px">${lines(o.wall)}</span></div>
      ${o.wall < min ? `<div class="note warn" style="font-weight:400">Thinner than ${fmtLen(min, u)} may not print or survive a crash.</div>` : ''}</div>
      <div class="f">Detail<span class="seg"><button data-act="scanh-detail" data-v="normal" class="${o.detail === 'normal' ? 'on' : ''}" title="A grid a sixth of the wall: fast">Normal</button><button data-act="scanh-detail" data-v="fine" class="${o.detail === 'fine' ? 'on' : ''}" title="A grid a tenth of the wall: a smoother inside, slower">Fine</button></span></div>
      <label class="chk"><input type="checkbox" data-field="scanh-closethin" ${o.closeThin ? 'checked' : ''}>Close thin seams from the inside (slower)</label>
      <div class="hint">Notches in the wall along seams between panels, and thin lips, are filled from the inside to at least 60% of the wall. The outside does not change; the step takes about three times as long.</div>
      <div class="hint">The wall goes inwards from the faces you see, as thick as set. Of a paper-thin sheet only its outside face counts (the one that sees more sky), so the sheet thickens towards the inside. The model's own sheet is kept wherever it shows, and the openings stay as the model has them. A closed underside, facing only the ground, is opened for the chassis.</div>`, { open: true })}
    ${S('arches', 'Wheel wells', ch ? (stale ? 'chassis changed' : 'emptied for the chassis') : 'no chassis', wellText, { open: !ch || stale })}
    ${S('windows', 'Windows', '', '<div class="hint">A scan\'s glass is closed over, as one with the body. Open the windows afterwards in Windows: they are cut exactly into the hollow body.</div>', { open: false })}
    ${check}
    <div class="row"><button class="btn primary sm" data-act="scanh-apply">${editing ? 'Update step' : 'Hollow'}</button>${editing ? '<button class="btn ghost sm" data-act="stop-edit">Done</button>' : ''}</div>
    ${about('<div class="hint"><b>How it works.</b> Each face looks at the sky from both its sides (the ground below the car does not count). A face that sees none is inside; of a thin sheet, the face seeing more sky is its outside. Every point behind those faces, nearer than the wall, is wall, stopping at an opening\'s edge; the model\'s own sheet is kept as well. The surface is made from that on a grid, its outside put back on the original, and loose crumbs are left out. Needs the engine.</div>')}`;
}

// ------------------------------------------------------------ the Wrap Hollow (Anvil 2.0, in the engine)

function wrapEditing() {
  const s = project!.steps.find((x) => x.id === ui.editStep && x.type === 'hollow');
  return s && methodOf(s) === 'field' ? (s as unknown as Step<{ method: 'field'; wall: number; detail?: number; thinParts?: 'model' | 'thicken' }>) : undefined;
}
function wrapOptions(): WrapUi {
  const editing = wrapEditing();
  const d = PRINT_WALLS[printOf().process];
  if (editing && ui.wrap?.for !== editing.id) ui.wrap = { for: editing.id, wall: editing.params.wall, detail: editing.params.detail ? 'fine' : 'normal', thin: editing.params.thinParts === 'thicken' ? 'thicken' : 'model', shell: (editing.params as { thinShell?: WrapUi['shell'] }).thinShell ?? 'auto' };
  else if (!editing && (!ui.wrap || ui.wrap.for)) ui.wrap = { for: null, wall: snapWall(d.wall), detail: 'fine', thin: 'model', shell: 'auto' };
  return ui.wrap!;
}
function panelWrap(editing?: Step) {
  const o = wrapOptions(),
    u = project!.units;
  const min = PRINT_WALLS[printOf().process].min;
  const p = printOf();
  const step = wrapEditing();
  const rep = step && result!.results.find((r) => r.id === step.id);
  const info = rep?.state === 'ok' ? (rep.info as unknown as WrapInfo | undefined) : undefined;
  const vol = (mm3: number) => (u === 'in' ? `${round(mm3 / 16387.064, 4)} in³` : `${round(mm3, 2)} mm³`);
  const ch = shellChassis();
  const stale = !!step && !sameChassis((step.params as { chassis?: ShellChassis | null }).chassis, ch);
  const touching = (info?.wheels ?? []).filter((w) => w.touches > 0);
  const wellText = ch
    ? `<div class="hint">Each arch stays as the body has it. Behind it, what the model has inside the wheel well (tubs, liners, a well roof lower than the tyre) is taken out round the chassis's tyres, so they turn freely. The bodywork is never cut.</div>
      ${touching.length ? `<div class="note warn" style="font-weight:400">The tyres touch the bodywork at ${touching.map((w) => w.wheel).join(', ')}: the body is not cut there. Check the chassis (Chassis › Chassis), or raise the body.</div>` : ''}
      ${stale ? '<div class="note warn" style="font-weight:400">The chassis has changed since this step was made. Update the step to empty the wells for it.</div>' : ''}`
    : `<div class="note warn" style="font-weight:400">Set a chassis first: the wheel wells are emptied round its tyres. Without one, the wells stay as the model has them, and may block the wheels.</div>
      <div class="row"><button class="btn sm" data-act="tool" data-v="chassis">${icon('ghost')}Chassis</button></div>
      <div class="hint">No chassis yet? Make one that matches this body in SlotForge Frame, then load it here: Chassis › Load chassis from Frame.</div>`;
  const kinds = info?.openings ? info.openings.reduce<Record<string, number>>((a, x) => ((a[x.kind] = (a[x.kind] ?? 0) + 1), a), {}) : {};
  const check = !step
    ? ''
    : rep?.state === 'error'
      ? `<div class="note warn">${esc(rep.error ?? 'Hollow could not be done.')}</div>`
      : !info
        ? '<div class="hint">Building…</div>'
        : info.builtAs === 'scan'
          ? `<div class="kv"><div><span>Built as</span><b>a thin shell</b></div><div><span>Thin sheet</span><b>${Math.round((info.thinShare ?? 1) * 100)}% of the model</b></div><div><span>Loose bits left out</span><b>${info.loose?.length ?? 0}</b></div><div><span>Took</span><b>${round(Object.values(info.times).reduce((a, b) => Math.max(a, b), 0), 1)} s</b></div></div>
          <div class="hint">Most of this model is already a thin sheet, so the wall was built inwards from its outside the way the Scan Hollow does it: wrapping it would count both faces of each sheet as the outside and barely hollow it.</div>`
          : `<div class="kv"><div><span>Outer skin</span><b>${Math.round((info.outerFaces / (info.outerFaces + info.leftOut)) * 100)}% of the model</b></div><div><span>Openings</span><b>${info.openings.length}</b></div><div><span>Loose bits left out</span><b>${info.dropped.length}</b></div><div><span>Took</span><b>${round(info.times.done ?? 0, 1)} s</b></div></div>
          ${info.openings.length ? `<div class="hint">Openings, as the body has them: ${Object.entries(kinds).map(([k, n]) => `${n} ${k}${n === 1 ? '' : k.endsWith('h') ? 'es' : 's'}`).join(', ')}.</div>` : ''}
          ${info.dropped.length ? `<div class="hint">Not joined to the body, so left out: ${info.dropped.slice(0, 8).map((l) => vol(l.volume)).join(', ')}${info.dropped.length > 8 ? ` and ${info.dropped.length - 8} more` : ''}.</div>` : ''}
          ${info.tapeSkipped ? `<div class="hint">Masking tape could not be kept here: ${esc(info.tapeSkipped)}. Under the tape the body is hollowed like the rest.</div>` : ''}
          ${info.joinedParts ? `<div class="hint">${info.joinedParts} separate part${info.joinedParts === 1 ? '' : 's'} of the model (a bumper, a headlamp) sat within half a millimetre of the body: the gap where each comes closest was filled, so they print joined.</div>` : ''}`;
  return `${head(editing ? 'Change hollow step' : 'Hollow', 'The car is wrapped to find its outside; the wall goes inwards from its outer skin. The openings are the body\'s own.')}${hollowKind(editing, 'field')}
    ${S('print', 'Printing', `${p.process === 'fdm' ? 'FDM' : 'Resin'} · ${MATERIALS[p.material]?.name ?? ''}`, printSettings())}
    ${S('wall', 'Wall', fmtLen(o.wall, u), `<div class="f">Wall<div class="row">${numField('wrap-wall', round(toUnits(o.wall, u), 3), u)}<span class="muted" style="font-size:12px">${lines(o.wall)}</span></div>
      ${o.wall < min ? `<div class="note warn" style="font-weight:400">Thinner than ${fmtLen(min, u)} may not print or survive a crash.</div>` : ''}</div>
      <div class="f">Detail<span class="seg"><button data-act="wrap-detail" data-v="normal" class="${o.detail === 'normal' ? 'on' : ''}" title="A grid an eighth of the wall: faster, panel lines a little softer">Normal</button><button data-act="wrap-detail" data-v="fine" class="${o.detail === 'fine' ? 'on' : ''}" title="A grid a sixteenth of the wall (the usual): crisper panel lines and creases, slower">Fine</button></span></div>
      <div class="hint">The wall goes inwards from the outer skin, as thick as set; everything further in is taken away. Each opening (windows, the wheel arches, the underside) stays as the body has it, its edge cut square.</div>
      <div class="f">Thin parts<span class="seg"><button data-act="wrap-thin" data-v="model" class="${o.thin === 'model' ? 'on' : ''}" title="Parts thinner than the wall keep the thickness the model gives them">As modelled</button><button data-act="wrap-thin" data-v="thicken" class="${o.thin === 'thicken' ? 'on' : ''}" title="Parts thinner than the wall grow to the wall, on their hidden side">Thicken</button></span></div>
      <div class="f">A thin open shell<span class="seg"><button data-act="wrap-shell" data-v="auto" class="${o.shell === 'auto' ? 'on' : ''}" title="Built the Scan Hollow's way when most of the model is already sheet thinner than the wall">Automatic</button><button data-act="wrap-shell" data-v="wrap" class="${o.shell === 'wrap' ? 'on' : ''}" title="Always wrapped">Wrap</button><button data-act="wrap-shell" data-v="scan" class="${o.shell === 'scan' ? 'on' : ''}" title="Always built the Scan Hollow's way">As a shell</button></span></div>
      <div class="hint">A model that is already a thin open shell (a game rip, many downloads) is built the Scan Hollow's way: the wall goes inwards from its outside. Automatic does that when 40% or more of the model is sheet thinner than the wall.</div>
      <div class="hint">${o.thin === 'thicken' ? 'A part thinner than the wall (a sill, a wing\'s edge, a spoiler) grows to the wall on the side nobody sees: underneath, or inside a wheel well. The side you see stays where it is.' : 'A part thinner than the wall keeps the thickness the model gives it. Thicken grows it to the wall on its hidden side.'}</div>`, { open: true })}
    ${S('arches', 'Wheel wells', ch ? (stale ? 'chassis changed' : 'emptied for the chassis') : 'no chassis', wellText, { open: !ch || stale })}
    ${check}
    <div class="row"><button class="btn primary sm" data-act="wrap-apply">${editing ? 'Update step' : 'Hollow'}</button>${editing ? '<button class="btn ghost sm" data-act="stop-edit">Done</button>' : ''}</div>
    ${about('<div class="hint"><b>How it works.</b> The car is wrapped: air a big ball can reach from outside is outside; air it cannot get to, behind the windows and above the floor line, is the car\'s inside. The faces with outside air in front are the outer skin, with those seen through an opening\'s frame. The wall is built inwards from that skin on a fine grid, its outside put back on the original surface, and the result is one closed piece. Needs the engine.</div>')}`;
}

// ------------------------------------------------------------ the Shell Hollow

function shellEditing() {
  const s = project!.steps.find((x) => x.id === ui.editStep && x.type === 'hollow');
  return s && methodOf(s) === 'shell' ? (s as unknown as Step<ShellHollowParams>) : undefined;
}
function shellOptions(): ShellUi {
  const editing = shellEditing();
  const d = PRINT_WALLS[printOf().process];
  if (editing && ui.shell?.for !== editing.id) ui.shell = { for: editing.id, wall: editing.params.wall };
  else if (!editing && (!ui.shell || ui.shell.for)) ui.shell = { for: null, wall: snapWall(d.wall) };
  return ui.shell!;
}
/** The wheels Shell cuts the arches for: the project's chassis as it is now, or none. */
function shellChassis(): ShellChassis | null {
  const c = project!.chassis;
  if (!c) return null;
  const t = (w: { diameter: number; width: number; inOut: number }) => ({ diameter: w.diameter, width: w.width, inOut: w.inOut });
  return { frontX: c.frontX, wheelbase: c.wheelbase, front: t(c.front), rear: t(c.rear) };
}
const sameChassis = (a: ShellChassis | null | undefined, b: ShellChassis | null | undefined) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
function panelShell(editing?: Step) {
  const o = shellOptions(),
    u = project!.units;
  const min = PRINT_WALLS[printOf().process].min;
  const p = printOf();
  const step = shellEditing();
  const rep = step && result!.results.find((r) => r.id === step.id);
  const info = rep?.state === 'ok' ? (rep.info as ShellHollowInfo | undefined) : undefined;
  const ch = shellChassis();
  const stale = !!step && !sameChassis(step.params.chassis, ch);
  // where a dropped piece was: the front, middle or back of the car (front at low x), low down or not
  const where = (l: ShellHollowInfo['loose'][number]) => {
    const bb = result!.stats.bounds, x = (l.from[0] + l.to[0]) / 2, t = (x - bb.min[0]) / (bb.max[0] - bb.min[0] || 1);
    const low = l.to[2] < bb.min[2] + (bb.max[2] - bb.min[2]) * 0.2;
    return `${t < 1 / 3 ? 'at the front' : t > 2 / 3 ? 'at the back' : 'in the middle'}${low ? ', low down' : ''}`;
  };
  const vol = (mm3: number) => (u === 'in' ? `${round(mm3 / 16387.064, 3)} in³` : `${round(mm3, 1)} mm³`);
  const archText = ch
    ? `<div class="hint">Cut for the chassis's tyres: front axle at x ${fmtLen(ch.frontX, u, 1)}, wheelbase ${fmtLen(ch.wheelbase, u, 1)}, tyres ${fmtLen(ch.front.diameter, u, 1)} and ${fmtLen(ch.rear.diameter, u, 1)} across. Each arch is cut square, right across to the middle of the car; the outside round it stays. A tyre standing beside the body (an open wheel) needs no arch.</div>
      ${stale ? '<div class="note warn" style="font-weight:400">The chassis has changed since this step was made. Update the step to cut the arches for it.</div>' : ''}`
    : `<div class="note warn" style="font-weight:400">Set a chassis first: Shell cuts the wheel arches for its tyres. Without one, no arch is cut.</div>
      <div class="row"><button class="btn sm" data-act="tool" data-v="chassis">${icon('ghost')}Chassis</button></div>
      <div class="hint">No chassis yet? Make one that matches this body in SlotForge Frame, then load it here: Chassis › Load chassis from Frame.</div>`;
  const check = !step
    ? ''
    : rep?.state === 'error'
      ? `<div class="note warn">${esc(rep.error ?? 'Hollow could not be done.')}</div>`
      : !info
        ? '<div class="hint">Building…</div>'
        : `<div class="kv"><div><span>Outer skin (seen from outside)</span><b>${Math.round((info.outer / info.triangles) * 100)}%</b></div><div><span>Wheel arches cut</span><b>${info.arches.filter((a) => !a.open).length}${info.arches.some((a) => a.open) ? ` (${info.arches.filter((a) => a.open).length} open wheels)` : ''}</b></div><div><span>Loose pieces dropped</span><b>${info.loose.length}</b></div></div>
          ${info.outsideLaid ? `<div class="hint">A dense model (${info.triangles.toLocaleString('en')} triangles): its outside was laid on the original from the wall's own surface, within ${aboutLen(0.03)} of it, rather than built under every triangle, which takes minutes. Trims and badges finer than that keep their own triangles.</div>` : ''}
          ${info.loose.length ? `<div class="hint">Not joined to the body, so left out: ${info.loose.map((l) => `${vol(l.volume)} ${where(l)}`).join(', ')}.</div>` : ''}`;
  return `${head(editing ? 'Change hollow step' : 'Hollow', 'The outer skin kept exactly; the wall inwards from it, as thick as set; the wheel arches cut out for your chassis.')}${hollowKind(editing, 'shell')}
    ${S('print', 'Printing', `${p.process === 'fdm' ? 'FDM' : 'Resin'} · ${MATERIALS[p.material]?.name ?? ''}`, printSettings())}
    ${S('wall', 'Wall', fmtLen(o.wall, u), `<div class="f">Wall<div class="row">${numField('shell-wall', round(toUnits(o.wall, u), 3), u)}<span class="muted" style="font-size:12px">${lines(o.wall)}</span></div>
      ${o.wall < min ? `<div class="note warn" style="font-weight:400">Thinner than ${fmtLen(min, u)} may not print or survive a crash.</div>` : ''}</div>
      <div class="hint">The wall goes inwards from the outer skin, as thick as set; everything further in is taken away. Openings stay open, cut square.</div>`, { open: true })}
    ${S('arches', 'Wheel arches', ch ? (stale ? 'chassis changed' : 'from the chassis') : 'no chassis', archText, { open: !ch || stale })}
    ${check}
    <div class="row"><button class="btn primary sm" data-act="shell-apply">${editing ? 'Update step' : 'Hollow'}</button>${editing ? '<button class="btn ghost sm" data-act="stop-edit">Done</button>' : ''}</div>
    ${about('<div class="hint"><b>How it works.</b> The outside is found by looking at the car from above and every side. That outer skin stays exactly as it is: a thin layer is built under each of its triangles, and behind it the wall, as thick as set, from a fine grid that follows the skin. Parts thinner than about two walls (pillars, sills) stay solid. Everything further in goes. The wheel arches are cut out as square blocks where the chassis has its tyres, right across to the middle of the car. What is not joined to the body in the end is left out and listed, so the body prints as one piece.</div>')}`;
}

// ------------------------------------------------------------ the Clay Hollow

function clayEditing() {
  const s = project!.steps.find((x) => x.id === ui.editStep && x.type === 'hollow');
  return s && methodOf(s) === 'clay' ? (s as unknown as Step<ClayHollowParams>) : undefined;
}
function clayOptions(): ClayUi {
  const editing = clayEditing();
  const d = PRINT_WALLS[printOf().process];
  if (editing && ui.clay?.for !== editing.id) ui.clay = { for: editing.id, wall: editing.params.wall, clay: editing.params.clay ?? CLAY_USUAL, detail: editing.params.detail ?? 'normal', smooth: editing.params.smooth ?? 0, arches: editing.params.arches !== false };
  else if (!editing && (!ui.clay || ui.clay.for)) ui.clay = { for: null, wall: snapWall(d.wall), clay: CLAY_USUAL, detail: 'normal', smooth: 0, arches: true };
  return ui.clay!;
}
function panelClay(editing?: Step) {
  const o = clayOptions(),
    u = project!.units;
  const min = PRINT_WALLS[printOf().process].min;
  const p = printOf();
  const step = clayEditing();
  const rep = step && result!.results.find((r) => r.id === step.id);
  const info = rep?.state === 'ok' ? (rep.info as ClayHollowInfo | undefined) : undefined;
  const tuned = [o.detail !== 'normal' && DETAIL_NAMES.find((d) => d[0] === o.detail)![1], o.clay !== CLAY_USUAL && `clay ${fmtLen(o.clay, u, 1)}`, o.smooth && STEPPED_SMOOTH.find((x) => x[0] === o.smooth)?.[1].toLowerCase(), !o.arches && 'wheel tubs kept'].filter(Boolean);
  const check = !step
    ? ''
    : rep?.state === 'error'
      ? `<div class="note warn">${esc(rep.error ?? 'Hollow could not be done.')}</div>`
      : !info
        ? '<div class="hint">Building…</div>'
        : info.builtAs === 'scan'
          ? `<div class="kv"><div><span>Built as</span><b>a thin shell</b></div><div><span>Thin sheet</span><b>${Math.round((info.thinShare ?? 1) * 100)}% of the model</b></div></div>
          <div class="hint">Most of this model is already a thin sheet, so the wall was built inwards from its outside the way the Scan Hollow does it: the clay would find both faces of every sheet outside and barely hollow it.</div>`
          : `<div class="kv"><div><span>Outer skin (the clay touched)</span><b>${Math.round((info.outer / info.triangles) * 100)}%</b></div><div><span>Loose bits dropped</span><b>${info.loose}</b></div></div>
          ${info.shell ? '<div class="hint">The model was already a thin shell: its old inner skin is the inside, and the new wall is built inwards from the outside.</div>' : ''}`;
  return `${head(editing ? 'Change hollow step' : 'Hollow', 'Clay pressed on the outside finds it; the wall is carved behind it. The outside does not move.')}${hollowKind(editing, 'clay')}
    ${S('print', 'Printing', `${p.process === 'fdm' ? 'FDM' : 'Resin'} · ${MATERIALS[p.material]?.name ?? ''}`, printSettings())}
    ${S('wall', 'Wall', fmtLen(o.wall, u), `<div class="f">Wall<div class="row">${numField('clay-wall', round(toUnits(o.wall, u), 3), u)}<span class="muted" style="font-size:12px">${lines(o.wall)}</span></div>
      ${o.wall < min ? `<div class="note warn" style="font-weight:400">Thinner than ${fmtLen(min, u)} may not print or survive a crash.</div>` : ''}</div>
      <div class="hint">The wall is carved inwards from the outer skin, as thick as set. Where the clay gets in (a window, an arch, under the car) it is open; a gap narrower than the clay stays closed. The wheel arches are cleared right across.</div>`, { open: true })}
    ${S('tune', 'Fine-tune', tuned.length ? tuned.join(' · ') : 'as usual', `<div class="f">Detail${detailSeg('cl-detail', o.detail)}</div>
      <div class="f">Clay size<div class="row">${numField('clay-size', round(toUnits(o.clay, u), 2), u, 'any', 'min="1"')}</div>
        <div class="hint">How big the lump of clay is that presses on the outside: it gets into no gap narrower than this. Smaller follows the outside into grilles and vents (and into a small window); larger keeps out of them. Usually ${fmtLen(CLAY_USUAL, u, 0)}.</div></div>
      <div class="f">Inside<span class="seg">${STEPPED_SMOOTH.map(([v, name, tip]) => `<button data-act="cl-smooth" data-v="${v}" class="${o.smooth === v ? 'on' : ''}" title="${tip}">${name}</button>`).join('')}</span>
        <div class="hint">${STEPPED_SMOOTH.find((x) => x[0] === o.smooth)?.[2] ?? ''}.</div></div>
      <label class="chk"><input type="checkbox" data-act="cl-arches" ${o.arches ? 'checked' : ''}>Clear the wheel arches</label>
      <div class="hint">${o.arches ? 'Each wheel arch is cut right across to the middle of the car, so no wheel tub is left over the wheel. The outside round the arch stays.' : 'The wheel tubs stay as the model has them, with the wall behind them.'}</div>
      ${tuned.length ? '<div class="row"><button class="btn ghost sm" data-act="cl-tune-reset">Back to the usual settings</button></div>' : ''}`, { open: false })}
    ${check}
    <div class="row"><button class="btn primary sm" data-act="clay-apply">${editing ? 'Update step' : 'Hollow'}</button>${editing ? '<button class="btn ghost sm" data-act="stop-edit">Done</button>' : ''}</div>
    ${about('<div class="hint"><b>How it works.</b> The car stands on a table. A big slab of clay, too big for a window, is pressed on it from above and every side: it says which side of the skin is the outside. A small lump, the clay size across, presses into panel lines and grilles. All the clay touches is the outer skin; it stays exactly as it is. The wall is carved behind it, as thick as set, and everything else goes. There are no openings to find: where the clay gets in, it is open. Only the wheel arches are found, as the stepped Hollow finds them, and cut right across, so no wheel tub is left.</div>')}`;
}

function panelStepped(editing?: Step) {
  const o = steppedOptions(),
    u = project!.units;
  const pv = o.preview;
  const stale = pv && o.key !== steppedKey(o);
  const stages = `<span class="seg sh-stages">${STEPPED_STAGES.map(([id, name], i) => `<button data-act="sh-stage" data-v="${id}" class="${o.stage === id ? 'on' : ''}">${i + 1} ${name}</button>`).join('')}</span>`;
  const findBtn = (label: string) => (o.busy ? '<div class="hint">Working… on a dense model this takes a minute.</div>' : `<div class="row"><button class="btn sm" data-act="sh-find">${label}</button></div>`);
  const err = o.error ? `<div class="note warn">${esc(o.error)}</div>` : '';
  const next = (to: SteppedUi['stage'], label: string) => `<div class="row"><button class="btn primary sm" data-act="sh-stage" data-v="${to}">${label}</button></div>`;
  let body = '';
  if (o.stage === 'outside') {
    body = `<div class="hint">Anvil wraps the car, as a ball rolling round it would: all it reaches from outside is the outer skin, and it stays exactly as it is. The rest goes: seats, a dashboard, an old inner skin, a floor. The underside is opened inside the wall.</div>
      ${err}${!pv || stale ? findBtn(pv ? 'Look again' : 'Find the outside') : `<div class="kv"><div><span>Stays</span><b>${pv.kept.toLocaleString()}</b></div><div><span>Goes</span><b>${pv.removed.toLocaleString()}</b></div></div>
      <div class="hint">Grey stays: the outer skin. Orange goes (triangles).</div>
      <label class="chk"><input type="checkbox" data-act="sh-goes" ${o.showGoes ? 'checked' : ''}>Show what goes</label>
      ${next('openings', 'Next: the openings')}`}
      ${steppedTune(o)}`;
  } else if (o.stage === 'openings') {
    if (!pv || stale) body = `<div class="hint">Find the outside first: the openings are found with it.</div>${err}${findBtn('Find the openings')}`;
    else {
      const rows = pv.openings
        .map((op) => {
          const c = o.choices[op.key] ?? {};
          const on = !c.off;
          const depth = c.depth ?? op.depth;
          const sel = op.depth
            ? `<select class="num" style="width:auto" data-field="sh-depth" data-key="${esc(op.key)}" ${on ? '' : 'disabled'}>${(['centre', 'across', 'wall'] as OpeningDepth[]).map((d) => `<option value="${d}"${depth === d ? ' selected' : ''}>${DEPTH_NAMES[d]}</option>`).join('')}</select>`
            : '<span class="muted" style="font-size:12px">Cut straight up, inside the wall</span>';
          const size = op.kind === 'underside' ? '' : `${fmtLen(op.widthMM, u, 1)} × ${fmtLen(op.heightMM, u, 1)}`;
          const angle = op.kind === 'angled' ? `${size ? ' · ' : ''}cut square to it (${Math.round(op.angle)}° off straight)` : '';
          return `<div class="sh-op${on ? '' : ' off'}"><label class="chk"><input type="checkbox" data-act="sh-cut" data-v="${esc(op.key)}" ${on ? 'checked' : ''}><i class="sw-dot" style="background:#${(STEPPED_COLORS[op.kind] ?? 0x888888).toString(16).padStart(6, '0')}"></i><b>${openingName(op)}</b></label><span class="muted" style="font-size:12px">${size}${angle}</span><div class="row">${sel}</div></div>`;
        })
        .join('');
      body = `<div class="hint">Each opening is cut straight through, at 90° to it: wheel arches and side windows from the true side, the others square to their own facing. Nothing may stay in the way. Untick one that is not an opening.</div>
        <div class="sh-list">${rows || '<div class="hint">No openings found.</div>'}</div>${err}
        ${next('wall', 'Next: the wall')}`;
    }
  } else if (o.stage === 'wall') {
    const min = PRINT_WALLS[printOf().process].min;
    const p = printOf();
    body = `${S('print', 'Printing', `${p.process === 'fdm' ? 'FDM' : 'Resin'} · ${MATERIALS[p.material]?.name ?? ''}`, printSettings())}
      <div class="f">Wall<div class="row">${numField('sh-wall', round(toUnits(o.wall, u), 3), u)}<span class="muted" style="font-size:12px">${lines(o.wall)}</span></div>
      ${o.wall < min ? `<div class="note warn" style="font-weight:400">Thinner than ${fmtLen(min, u)} may not print or survive a crash.</div>` : ''}</div>
      <div class="hint">The wall is built inwards from the outer skin, as thick as set: the inside follows the outside. Where the body is thinner than two walls (a spoiler, a mirror) it stays solid.</div>
      ${steppedTune(o)}
      <div class="row"><button class="btn primary sm" data-act="sh-apply"${o.busy ? ' disabled' : ''}>${editing ? 'Update step' : 'Hollow'}</button>${editing ? '<button class="btn ghost sm" data-act="stop-edit">Done</button>' : ''}</div>`;
  } else {
    const step = steppedEditing();
    const rep = step && result!.results.find((r) => r.id === step.id);
    const info = rep?.state === 'ok' ? (rep.info as SteppedHollowInfo | undefined) : undefined;
    if (!step) body = '<div class="hint">Build the wall first (step 3).</div>';
    else if (rep?.state === 'error') body = `<div class="note warn">${esc(rep.error ?? 'Hollow could not be done.')}</div>`;
    else if (!info) body = '<div class="hint">Building…</div>';
    else {
      const PLURAL: Record<string, [string, string]> = { arch: ['wheel arch', 'wheel arches'], 'side window': ['side window', 'side windows'], angled: ['opening at an angle', 'openings at an angle'], front: ['front opening', 'front openings'], rear: ['rear opening', 'rear openings'], top: ['opening on top', 'openings on top'], underside: ['underside', 'undersides'] };
      const cut = Object.entries(info.openings)
        .map(([k, n]) => `${n} ${(PLURAL[k] ?? [k, k])[n === 1 ? 0 : 1]}`)
        .join(', ');
      const clear = info.blockLeft === 0;
      body = `<div class="${clear ? 'note ok' : 'note warn'}">${clear ? 'Every opening is clear: nothing in any of them.' : `${info.blockLeft} spots in the openings still have material in them.`}</div>
        <div class="kv"><div><span>Outer skin as it was</span><b>${Math.round(info.skinKept * 100)}%</b></div><div><span>Old inside removed</span><b>${info.removed.toLocaleString()}</b></div><div><span>Loose bits dropped</span><b>${info.loose}</b></div></div>
        <div class="hint">Cut: ${cut || 'nothing'}${info.leftOut ? `; ${info.leftOut} left out` : ''}. The outer skin that changed is at the edges of the openings, where the straight cut replaces the old faces.</div>
        ${(info as { wrap?: { joinedParts?: number } }).wrap?.joinedParts ? `<div class="hint">${(info as { wrap?: { joinedParts?: number } }).wrap?.joinedParts} separate part${(info as { wrap?: { joinedParts?: number } }).wrap?.joinedParts === 1 ? '' : 's'} of the model (a bumper, a headlamp) sat within half a millimetre of the body: the gap where each comes closest was filled, so they print joined.</div>` : ''}
        <div class="row"><button class="btn sm" data-act="look" data-v="thickness">Show the wall thickness</button><button class="btn ghost sm" data-act="sh-stage" data-v="openings">Change the openings</button></div>`;
    }
  }
  return `${head(editing ? 'Change hollow step' : 'Hollow', 'A clean shell for a slot car, in four steps. The outside does not move.')}${hollowKind(editing, 'stepped')}
    ${stages}${body}
    ${about('<div class="hint"><b>How it works.</b> 1 Anvil finds each opening by looking at the car from both true sides, the front, the rear, the top and from below. 2 The car is wrapped, as a ball rolling round it would: what it reaches from outside is the outside. 3 The wall grows in from the outside, as thick as set, laid back on the original surface; each opening is then cut straight through as a square block. Nothing of the old inside is used. 4 Anvil checks that every opening is empty and that the outside is where it was.</div>')}`;
}

// The view while the stepped Hollow's panel is open: what goes (step 1), the blocks (step 2).
let steppedShown: object | null = null;
function drawStepped(on: boolean) {
  const o = on && (ui.stepped?.kind ?? 'stepped') === 'stepped' ? ui.stepped : null;
  const pv = o?.preview && o.key === steppedKey(o) ? o.preview : null;
  const state = pv && (o!.stage === 'outside' || o!.stage === 'openings') ? `${o!.stage}:${o!.showGoes}:${JSON.stringify(o!.choices)}` : null;
  const sig = state ? { pv, state } : null;
  if (JSON.stringify(sig && [sig.state]) === JSON.stringify(steppedShown && [(steppedShown as { state: string }).state]) && (sig?.pv ?? null) === ((steppedShown as { pv?: unknown } | null)?.pv ?? null)) return;
  steppedShown = sig;
  if (!pv || !state) return viewport.showHollow(null, null);
  if (o!.stage === 'outside') return viewport.showHollow(o!.showGoes ? pv.goes : null, null);
  const blocks = pv.openings
    .filter((op) => !o!.choices[op.key]?.off)
    .map((op) => ({ mesh: op.blocks[(o!.choices[op.key]?.depth ?? op.depth ?? 'cut') as OpeningDepth | 'cut']!, color: STEPPED_COLORS[op.kind] ?? 0x888888 }))
    .filter((b) => b.mesh);
  viewport.showHollow(null, blocks);
}

function paintRadius() {
  ui.paint ??= { dir: 'thinner', wall: null, radius: null };
  return ui.paint!.radius ?? round(Math.hypot(...result!.stats.bounds.size) * 0.04, 1);
}

function panelPaint() {
  const step = hollowStep(),
    u = project!.units;
  paintRadius();
  if (!step)
    return `${head('Paint thickness', 'Paint thinner or thicker areas on the wall.')}${thinSpotsSection()}<div class="note warn">To paint, hollow the body first: painting changes the wall that Hollow builds.</div>
      <button class="btn sm" data-act="tool" data-v="hollow">${icon('shell')}Hollow</button>`;
  const d = PRINT_WALLS[printOf().process];
  if (ui.paint!.wall == null) ui.paint!.wall = snapWall(ui.paint!.dir === 'thinner' ? d.min : step.params.wall * 1.5);
  const n = step.params.strokes?.length ?? 0;
  return `${head('Paint thickness', 'Paint on the car with the left mouse button.')}
    <span class="seg"><button data-act="paint-dir" data-v="thinner" class="${ui.paint!.dir === 'thinner' ? 'on' : ''}">Thinner</button><button data-act="paint-dir" data-v="thicker" class="${ui.paint!.dir === 'thicker' ? 'on' : ''}">Thicker</button></span>
    ${thinSpotsSection()}
    ${S('brush', 'Brush', `${fmtLen(ui.paint!.wall!, u)} wall · ${fmtLen(paintRadius(), u, 1)} brush`, `<div class="f">Paint the wall to<div class="row">${numField('paint-wall', round(toUnits(ui.paint!.wall!, u), 3), u)}<span class="muted" style="font-size:12px">${lines(ui.paint!.wall!)}</span></div></div>
    <div class="f">Brush size<div class="row"><input type="range" data-field="paint-radius" min="1" max="${round(Math.hypot(...result!.stats.bounds.size) * 0.2, 0)}" step="0.5" value="${paintRadius()}"><span class="mono" id="paint-radius-val">${fmtLen(paintRadius(), u, 1)}</span></div></div>`)}
    <div class="row"><span class="hint">${n} painted spot${n === 1 ? '' : 's'}</span>${n ? '<button class="btn sm ghost" data-act="paint-clear">Clear painting</button>' : ''}</div>
    ${ui.pointer === 'paint' ? '' : '<button class="btn primary sm" data-act="pointer" data-v="paint">' + icon('brush') + 'Start painting</button>'}
    ${about('<div class="hint">Only the inside moves. Each stroke rebuilds the wall.</div>')}`;
}

// The places where the wall is thinner than the printer makes, the worst first.
function thinSpotsSection() {
  const w = wallStats(),
    u = project!.units;
  if (!w) {
    lookup('wallSpots');
    return S('thin', 'Thin spots', 'measuring…', '<div class="hint">Measuring the wall…</div>', { open: true });
  }
  if (!w.count) return S('thin', 'Thin spots', 'none', `<div class="hint">No wall under ${fmtLen(w.min, u)}, the thinnest your printer makes.</div>`, { open: true });
  const rows = w.spots
    .slice(0, 12)
    .map((s, i) => `<div class="prow" data-act="thin-go" data-v="${i}"><span class="dot w"></span><span><b>${fmtLen(s.wall, u)}</b><small>${spotPlace(s)} · ${fmtArea(s.area, u)}</small></span></div>`)
    .join('');
  return S('thin', 'Thin spots', `${w.count}, under ${fmtLen(w.min, u)}`, `<div class="plist flat">${rows}</div>
    ${w.count > 12 ? `<div class="hint">The 12 worst of ${w.count}.</div>` : ''}
    ${project!.steps.at(-1)?.type === 'thicken'
      ? '<div class="hint">These are left after Thicken: you see them from both sides, like a mirror or a fin, or there is no room behind them.</div>'
      : `<div class="row"><button class="btn sm primary" data-act="thin-fix">${icon('brush')}Thicken them all</button></div>
    <div class="hint">To ${fmtLen(thickenTo(), u)}, on the side you do not see. The outside stays as it is.</div>`}`, { open: true });
}
// A little over the thinnest the printer makes, never over the wall itself unless that is thinner still.
function thickenTo() {
  const min = PRINT_WALLS[printOf().process].min,
    wall = hollowStep()?.params.wall ?? min;
  return round(Math.max(min * 1.15, Math.min(wall, min * 1.5)), 3);
}
function spotPlace(s: WallSpot) {
  const b = result!.stats.bounds,
    x = (s.at[0] - b.min[0]) / b.size[0], z = (s.at[2] - b.min[2]) / b.size[2], y = s.at[1] - (b.min[1] + b.size[1] / 2);
  const side = Math.abs(y) < b.size[1] * 0.12 ? 'middle' : y > 0 ? 'right' : 'left';
  return `${x < 0.25 ? 'Front' : x < 0.5 ? 'Front half' : x < 0.75 ? 'Rear half' : 'Rear'}, ${side}, ${z < 0.33 ? 'low' : z < 0.66 ? 'halfway up' : 'high'}`;
}

function paintAt(e: PointerEvent, hit = viewport.pick(e)) {
  if (!hit || !drag) return;
  const r = paintRadius();
  const last = drag.strokes!.at(-1);
  if (last && Math.hypot(...last.at.map((x, k) => x - hit.point.getComponent(k))) < r * 0.5) return;
  const spot = { at: hit.point.toArray().map((x) => round(x, 3)) as Vec3, radius: r, wall: ui.paint!.wall! };
  drag.strokes!.push(spot);
  if (project!.mirror) drag.strokes!.push({ ...spot, at: [spot.at[0], -spot.at[1], spot.at[2]] });
  viewport.marker(hit.point, 0x3b9cff);
}

function addStrokes(strokes: WallStroke[]) {
  const step = hollowStep();
  if (!step) return;
  viewport.clearOverlay();
  commit(() => (step.params = { ...step.params, strokes: [...(step.params.strokes ?? []), ...strokes] }));
}

// ------------------------------------------------------------ wall colours, weight

function heatScale() {
  const p = printOf();
  const step = hollowStep();
  const mid = step ? step.params.wall : PRINT_WALLS[p.process].wall;
  return { min: PRINT_WALLS[p.process].min, mid, max: mid * 2 };
}

function applyHeat() {
  const legend = $('#legend');
  if (!result || !ui.look.thickness || winPanel.wholeShown) {
    viewport.setHeat(null);
    if (legend) legend.hidden = true;
    return;
  }
  const values = lookup('thickness');
  if (!values) return;
  const s = heatScale(),
    u = project!.units;
  viewport.setHeat(values, s);
  legend.hidden = false;
  legend.innerHTML = `<span class="eyebrow" style="font-size:10px">Wall thickness</span><span class="lbar"></span>
    <span class="lsc"><span style="color:var(--accent-text)">&lt; ${fmtLen(s.min, u, 1)}</span><span>${fmtLen(s.mid, u, 1)}</span><span>${fmtLen(s.max, u, 1)}+</span></span>`;
}

function wallStats() {
  // (by surface, from the engine; measured again when the printer makes a different thinnest wall)
  const l = lookups.wallSpots;
  if (l.value && l.value.min !== PRINT_WALLS[printOf().process].min) l.token = -1;
  return l.token === buildToken && l.value?.median ? l.value : null;
}

const wallNow = () => {
  const w = wallStats();
  return w && { count: w.count, median: w.median, thinnest: Math.min(...w.spots.map((s) => s.wall)) };
};

function wallStatus() {
  const u = project!.units,
    s = result!.stats,
    p = printOf();
  const parts: string[] = [];
  const w = wallStats();

  let dot = 'no';
  if (w) {
    parts.push(`<span class="sb"><span class="dot ${w.count ? 'w' : 'ok'}"></span><b>Wall</b>${fmtLen(w.median, u)}${w.count ? ` · ${w.count} thin spot${w.count === 1 ? '' : 's'}` : ''}</span>`);
  } else parts.push(`<span class="sb"><span class="dot no"></span><b>Wall</b>${hollowStep() ? 'not measured' : { shell: 'not measured', skin: 'none', solid: 'not hollowed' }[bodyIs() ?? 'shell']}</span>`);
  if (s.volume) {
    const g = (s.volume / 1000) * MATERIALS[p.material].density;
    dot = 'ok';
    parts.push(`<span class="sb" title="${MATERIALS[p.material].name}, solid print"><span class="dot ${dot}"></span><b>Weight</b>${g.toFixed(1)} g</span>`);
  } else parts.push('<span class="sb" title="Weight needs a closed body"><span class="dot no"></span><b>Weight</b>–</span>');
  return parts.join('');
}


// A Hollow is built: its wall in colours. (When it is stopped the car goes back to plain, as it was.)
let wallShown = false;
function showWall() {
  if (ui.look.thickness) return;
  actions.look!('thickness');
  wallShown = true;
}

// ------------------------------------------------------------ hammer

function hammerOptions() {
  const diag = Math.hypot(...result!.stats.bounds.size);
  ui.hammerOpts ??= { mode: 'hammer', side: 'out', radius: round(diag * 0.05, 1), force: round(diag * 0.002, 2) };
  return ui.hammerOpts!;
}

// The hammer step that new blows go into. Blows are placed on the body as it
// looks now, so they belong right before Hollow, after anything that moves
// the outside (stretch, arch cuts). Only a Hammer step already sitting there
// is reused; otherwise addBlows makes a new one in that place.
function hammerStep() {
  const firstHollow = project!.steps.findIndex((s) => s.type === 'hollow' && s.enabled);
  const before = (firstHollow < 0 ? project!.steps : project!.steps.slice(0, firstHollow)).filter((s) => s.enabled);
  const last = before.at(-1);
  return last?.type === 'hammer' ? last : null;
}

function panelHammer(editing?: Step<HammerOptions>) {
  const o = hammerOptions(),
    u = project!.units;
  const steps = editing ? [editing] : (project!.steps.filter((s) => s.type === 'hammer' && s.enabled) as Step<HammerOptions>[]);
  const blows = steps.reduce((n, s) => n + (s.params.blows?.length ?? 0), 0),
    dollies = steps.reduce((n, s) => n + (s.params.dollies?.length ?? 0), 0);
  const diag = Math.hypot(...result!.stats.bounds.size);
  const hollow = project!.steps.some((s) => s.type === 'hollow' && s.enabled);
  const sum = [o.mode === 'hammer' ? (o.side === 'out' ? 'out' : 'in') : '', `${fmtLen(o.radius, u, 1)} head`, o.mode !== 'dolly' ? fmtLen(o.force, u, 2) : ''].filter(Boolean).join(' · ');
  return `${head('Hammer', 'Tap or drag on the body with the left mouse button.')}
    <span class="seg"><button data-act="hammer-mode" data-v="hammer" class="${o.mode === 'hammer' ? 'on' : ''}">Hammer</button><button data-act="hammer-mode" data-v="dolly" class="${o.mode === 'dolly' ? 'on' : ''}">Dolly</button><button data-act="hammer-mode" data-v="planish" class="${o.mode === 'planish' ? 'on' : ''}">Planish</button><button data-act="hammer-mode" data-v="flatten" class="${o.mode === 'flatten' ? 'on' : ''}">Flatten</button><button data-act="hammer-mode" data-v="crease" class="${o.mode === 'crease' ? 'on' : ''}">Crease</button><button data-act="hammer-mode" data-v="move" class="${o.mode === 'move' ? 'on' : ''}">Move</button></span>
    ${S('head', 'Head', sum, `<div class="hint">${
      o.mode === 'hammer'
        ? 'Moves the panel out or in.'
        : o.mode === 'dolly'
          ? 'Paint where the hammer must not move anything, like holding a dolly behind the panel.'
          : o.mode === 'move'
            ? 'Take hold of the body and drag: the panel under the head follows the mouse, and the panel around it bends along smoothly. It moves across the view, so turn the view to pull another way: from the side to pull a nose longer, from above to widen a fender. Hold Shift to keep it straight up and down, or straight across.'
          : o.mode === 'crease'
            ? 'Drag along a line to pinch the panel into a crisp ridge or groove: a swage line, a fender edge or a crease that came out soft.'
          : o.mode === 'flatten'
            ? 'Files the surface under the head smooth, like a body file: bumps go down, dents come up. Good for a roof, bonnet or door that came out wavy.'
            : 'Smooths out hammer marks under the head.'
    }</div>
    ${o.mode === 'flatten' ? `<label class="chk"><input type="checkbox" data-field="hammer-curve" ${o.curve !== false ? 'checked' : ''}>Keep the panel's curve</label><div class="hint">${o.curve !== false ? 'The gentle curve of a roof or bonnet stays; only the waves and dents go.' : 'Files to a flat plane, like a flat file on a flat panel.'}</div>` : ''}
    ${o.mode === 'move' ? `<div class="f">Direction<span class="seg">${[['free', 'Free'], ['up', 'Up and down'], ['across', 'Across']].map(([k, n]) => `<button data-act="hammer-lock" data-v="${k}" class="${(o.lock ?? 'free') === k ? 'on' : ''}">${n}</button>`).join('')}</span></div>` : ''}
    ${o.mode === 'crease' ? `<div class="f">Line<span class="seg"><button data-act="hammer-crease" data-v="ridge" class="${o.crease !== 'groove' ? 'on' : ''}">Ridge</button><button data-act="hammer-crease" data-v="groove" class="${o.crease === 'groove' ? 'on' : ''}">Groove</button></span></div>
    <div class="f">Draw<span class="seg"><button data-act="hammer-straight" data-v="0" class="${o.straight ? '' : 'on'}">Freehand</button><button data-act="hammer-straight" data-v="1" class="${o.straight ? 'on' : ''}">Straight</button></span></div>
    ${o.straight ? '<div class="hint">Press where the line starts and let go where it ends: the crease runs along the surface under the line.</div>' : ''}` : ''}
    ${o.mode === 'hammer' ? `<div class="f">Hit<span class="seg"><button data-act="hammer-side" data-v="out" class="${o.side === 'out' ? 'on' : ''}">From behind: out</button><button data-act="hammer-side" data-v="in" class="${o.side === 'in' ? 'on' : ''}">From outside: in</button></span></div>` : ''}
    <div class="f">Head size<div class="row"><input type="range" data-field="hammer-radius" min="${round(diag * 0.01, 1)}" max="${round(diag * 0.2, 1)}" step="0.5" value="${o.radius}"><span class="mono" id="hammer-radius-val">${fmtLen(o.radius, u, 1)}</span></div></div>
    ${o.mode !== 'dolly' && o.mode !== 'move' ? `<div class="f">${o.mode === 'planish' || o.mode === 'flatten' ? 'Strength' : 'Force (per blow)'}<div class="row"><input type="range" data-field="hammer-force" min="0.01" max="${round(diag * 0.01, 2)}" step="0.01" value="${o.force}"><span class="mono" id="hammer-force-val">${fmtLen(o.force, u, 2)}</span></div></div>` : ''}`)}
    <div class="row"><span class="hint">${blows} blow${blows === 1 ? '' : 's'}${dollies ? `, ${dollies} dolly spot${dollies === 1 ? '' : 's'}` : ''}${project!.mirror ? ' · mirrored' : ''}</span>${dollies ? '<button class="btn sm ghost" data-act="dolly-clear">Clear dolly</button>' : ''}</div>
    ${ui.pointer === 'hammer' ? '' : '<button class="btn primary sm" data-act="pointer" data-v="hammer">' + icon('hammer') + 'Pick up the hammer</button>'}
    ${about('<div class="hint">Each blow moves the panel a little, most under the middle of the head.</div>', hollow ? '<div class="hint">The hammer works on the outside before Hollow, so the wall is rebuilt evenly behind it. Each stroke rebuilds the body.</div>' : '')}`;
}

function hammerAt(e: PointerEvent, hit = viewport.pick(e)) {
  if (!drag) return;
  const o = hammerOptions();
  if (o.mode === 'move') {
    // Take hold where the drag starts; then the panel follows the mouse,
    // across the view (turn the view to pull it another way).
    if (!drag.moveAt) {
      if (hit) drag.moveAt = hit.point.toArray().map((x) => round(x, 3)) as Vec3;
      return;
    }
    const q = viewport.onViewPlane(e, drag.moveAt);
    if (!q) return;
    let by = q.map((x, k) => x - drag!.moveAt![k]!) as Vec3;
    // Direction: straight up and down the screen, or straight across it
    // (Shift: whichever the drag is more).
    const lock = o.lock && o.lock !== 'free' ? o.lock : e.shiftKey ? 'either' : null;
    if (lock) {
      const { right, up } = viewport.screenAxes();
      const a = by[0] * right[0] + by[1] * right[1] + by[2] * right[2],
        b = by[0] * up[0] + by[1] * up[1] + by[2] * up[2];
      const across = lock === 'across' || (lock === 'either' && Math.abs(a) > Math.abs(b));
      by = (across ? right.map((x) => x * a) : up.map((x) => x * b)) as Vec3;
    }
    drag.moveBy = by.map((x) => round(x, 3)) as Vec3;
    viewport.previewMove(drag.moveAt, o.radius, drag.moveBy, !!project!.mirror);
    return;
  }
  if (o.mode === 'crease' && o.straight) {
    // Straight: from where the press began to where it ends, drawn as a line until then.
    drag.lineFrom ??= { x: e.clientX, y: e.clientY };
    const r = canvas.getBoundingClientRect();
    $('#lasso polyline').setAttribute('points', `${drag.lineFrom.x - r.left},${drag.lineFrom.y - r.top} ${e.clientX - r.left},${e.clientY - r.top}`);
    return;
  }
  if (!hit) return;
  const list: { at: Vec3 }[] = o.mode === 'dolly' ? drag.dollies! : drag.blows!;
  const last = list.at(-1);
  if (last && Math.hypot(...last.at.map((x, k) => x - hit.point.getComponent(k))) < o.radius * 0.4) return;
  const at = hit.point.toArray().map((x) => round(x, 3)) as Vec3;
  const mirrored: Vec3[] = project!.mirror && Math.abs(at[1]) > o.radius * 0.25 ? [[at[0], -at[1], at[2]]] : [];
  for (const p of [at, ...mirrored]) {
    if (o.mode === 'dolly') {
      drag.dollies!.push({ at: p, radius: o.radius });
      viewport.marker(new (hit.point.constructor as new (...xyz: number[]) => THREE.Vector3)(...p), 0x3b9cff);
    } else {
      const kind = (o.mode === 'planish' || o.mode === 'flatten' ? o.mode : o.mode === 'crease' ? (o.crease ?? 'ridge') : o.side) as HammerBlow['kind'];
      drag.blows!.push({ at: p, radius: o.radius, depth: o.force, kind, ...(kind === 'flatten' ? { curve: o.curve !== false } : {}) });
      if (kind === 'in' || kind === 'out') viewport.previewBlow(p, o.radius, kind === 'out' ? o.force : -o.force);
      else if (kind === 'flatten' || kind === 'ridge' || kind === 'groove') viewport.previewShape(kind, p, o.radius, o.force);
    }
  }
}

function addBlows(blows: HammerBlow[], dollies: Dolly[]) {
  viewport.clearOverlay();
  commit(() => {
    let step = hammerStep();
    if (!step) {
      step = { id: newId(), type: 'hammer', enabled: true, params: { blows: [], dollies: [] } };
      const at = project!.steps.findIndex((s) => s.type === 'hollow' && s.enabled);
      if (at < 0) project!.steps.push(step);
      else project!.steps.splice(at, 0, step);
    }
    step.params = {
      blows: [...((step.params as HammerOptions).blows ?? []), ...blows],
      dollies: [...((step.params as HammerOptions).dollies ?? []), ...dollies],
    };

  });
}


// ------------------------------------------------------------ chassis

// The track the chassis stands on, under the body by the chosen clearance.
// The bottom of the body: from before the posts, so a long post hanging
// below the body does not push the chassis down.
function bodyBottom() {
  // Posts and tabs both hang below the body: the first of them knows its bottom.
  const first = project!.steps.find((s) => s.enabled && (s.type === 'posts' || s.type === 'mounts'));
  const info = first && result!.results.find((r) => r.id === first.id)?.info;
  return info?.bodyBottom ?? result!.stats.bounds.min[2];
}
/** The height it was put at, as long as its clearance is still that of then. */
const standsAt = (c: Chassis) => (c.stand && c.stand.clearance === c.clearance ? c.stand : null);
const groundZ = () => {
  const c = project!.chassis!;
  return standsAt(c)?.z ?? bodyBottom() - c.clearance;
};
// The chassis stays where it is when a step takes something off the bottom of the body, or hangs something under it
// (Master Hollow's flat edge, Floor line, a rake): the gap under the body changes, not the place of the tyres.
// Another model, scale or way up is another body: the gap is kept there. Asked before every change and after every build.
function keepGround() {
  const c = project?.chassis;
  if (!c || !result) return;
  const on = shortMark(JSON.stringify([project!.source.fileName, project!.steps.filter((s) => s.enabled && (s.type === 'scale' || s.type === 'orient')).map((s) => [s.type, s.params])]));
  const s = c.stand, bottom = bodyBottom();
  if (s && s.on === on && s.clearance === c.clearance) {
    const clearance = round(bottom - s.z, 3);
    if (Math.abs(clearance - c.clearance) > 0.002) project!.chassis = { ...c, clearance, stand: { ...s, clearance } };
  } else project!.chassis = { ...c, stand: { z: bottom - c.clearance, clearance: c.clearance, on } };
}
// The model's height above the track when not set: a model from Frame already stands on it.
const stlHeight = (s: ChassisStl) => (s.origin === 'axle' ? 0 : 0.5);

function drawGhost() {
  // No ghost: the ground is not used then (setGhost's type asks for it anyway).
  if (!result || !project?.chassis || !ui.look.chassis) return (viewport.setGhost as (c: null) => void)(null);
  frameChassis();
  viewport.setGhost(project!.chassis, groundZ(), chassisMeshPlaced());
}

// ------------------------------------------------------------ a chassis from SlotForge Frame

// A chassis from Frame is built again with Frame's own builder whenever its
// design or its post spots no longer match the model shown: after a post (and
// its mount) moved, after undo, after opening the project.
const frameKey = (c: Chassis) => JSON.stringify([c.frame!.version, c.frame!.design, (c.posts ?? []).map((p) => [p.along, p.side]), c.guideAhead, c.wheelbase]);
// notes and error: from the build for the model shown (notesFor), never from another chassis.
const frameBuild: { worker: Worker | null; id: number; key: string | null; busy: boolean; notes: string[]; error: string | null; notesFor: string | null } = { worker: null, id: 0, key: null, busy: false, notes: [], error: null, notesFor: null };
let frameWork: number | null = null;
function frameChassis() {
  const c = project!.chassis;
  if (!c?.frame || !c.stl || !project!.chassisMesh) return;
  const key = frameKey(c);
  if (project!.chassisMesh.builtFor === key || frameBuild.key === key) return;
  frameBuild.key = key;
  frameBuild.busy = true;
  frameWork ??= work.start('Building the chassis with SlotForge Frame');
  if (!frameBuild.worker) {
    frameBuild.worker = new FrameWorker();
    frameBuild.worker.onmessage = ({ data }: MessageEvent<FrameBuildResult>) => frameBuilt(data);
  }
  const ask: FrameBuildRequest = { id: ++frameBuild.id, design: c.frame.design, spots: (c.posts ?? []).map(({ along, side, top }) => ({ along, side, ...(top != null ? { top } : {}) })), wheelbase: c.wheelbase, guideAhead: c.guideAhead };
  frameBuild.worker.postMessage(ask);
}
// What the panels say about a chassis from Frame: that it follows the posts,
// whether it is being built, and Frame's own checks that failed.
function frameStatus() {
  const c = project!.chassis;
  if (!c?.frame) return '';
  const head = frameBuild.busy
    ? `<div class="hint">Building the chassis again with SlotForge Frame's builder…</div>`
    : `<div class="hint">Made in SlotForge Frame. Move a post and its mount moves: Anvil builds the whole chassis again with Frame's own builder, plate, beams and holes.</div>`;
  const mine = !!frameBuild.notesFor && project!.chassisMesh?.builtFor === frameBuild.notesFor;
  const bad = !mine
    ? ''
    : frameBuild.error
    ? `<div class="note bad">Frame's builder could not build this chassis: ${esc(frameBuild.error)} The chassis shown is the last one built.</div>`
    : frameBuild.notes.map((n) => `<div class="note warn">Frame: ${esc(n)}</div>`).join('');
  return head + bad;
}

function frameBuilt(r: FrameBuildResult) {
  // Only the newest build counts: one asked for before it is left.
  if (r.id !== frameBuild.id) return;
  const key = frameBuild.key;
  frameBuild.busy = false;
  if (frameWork) work.end(frameWork), (frameWork = null);
  frameBuild.key = null;
  const c = project?.chassis;
  if (!c?.frame || !project!.chassisMesh || !key || frameKey(c) !== key) return drawGhost();
  frameBuild.error = r.error ?? null;
  if (r.error) {
    // The model shown stays as it was; mark it built for this key so it is not tried again and again.
    project!.chassisMesh = { ...project!.chassisMesh, builtFor: key };
    frameBuild.notesFor = key;
    renderPanel();
    return;
  }
  frameBuild.notes = r.notes ?? [];
  project!.chassisMesh = { fileName: project!.chassisMesh.fileName, bytes: encodeSTL({ positions: r.positions!, indices: r.indices! }).buffer as ArrayBuffer, builtFor: key };
  // Frame may have moved a spot (a post off a sprung guide tongue) or raised it
  // (a mount on a raised part ends higher): the spot, and the posts on it, follow.
  const tops = r.tops ?? [],
    built = r.spots ?? [];
  const spots = c.posts ?? [];
  const next = spots.map((p, k) => ({
    ...p,
    ...(built[k] ? { along: built[k]!.along, side: built[k]!.side } : {}),
    ...(tops[k] != null ? { top: tops[k] } : {}),
  }));
  const moved = next.some((p, k) => Math.abs(p.along - spots[k]!.along) > 0.01 || Math.abs(p.side - spots[k]!.side) > 0.01 || Math.abs((p.top ?? -1) - (spots[k]!.top ?? -1)) > 0.01);
  if (r.offTongue) toast(`Frame moved ${r.offTongue === 1 ? 'a post' : `${r.offTongue} posts`} off the guide tongue, behind its root, with ${r.offTongue === 1 ? 'its mount' : 'their mounts'}.`);
  if (r.design) {
    // The design at Anvil's wheelbase: built from from now on (the rear moved once, not at every build).
    project!.chassis = { ...c, frame: { ...c.frame, design: r.design } };
    project!.chassisMesh.builtFor = frameKey(project!.chassis);
    scheduleSave();
  }
  if (moved) {
    const step = postsStep();
    const before = chassisSpots();
    project!.chassis = { ...project!.chassis!, posts: next };
    // The chassis was built for these spots already.
    project!.chassisMesh.builtFor = frameKey(project!.chassis);
    const after = chassisSpots();
    if (step) step.params = postParams((step.params.posts ?? []).map((p) => {
      const i = spotOf(p, before, 0.05);
      return i < 0 || !after[i] ? p : { ...p, x: after[i]!.x, y: Math.sign(p.y || 1) * Math.abs(after[i]!.y), ...(after[i]!.base != null ? { base: after[i]!.base } : {}) };
    }));
    frameBuild.notesFor = project!.chassisMesh.builtFor ?? null;
    scheduleSave();
    rebuild();
  } else {
    frameBuild.notesFor = project!.chassisMesh.builtFor ?? null;
    renderPanel();
    drawGhost();
  }
}

// The chassis STL turned like the car (front at low X, up Z), then put where
// the user placed it: centred between the axles, standing on the track.
// The engine turns it: until that is done (a moment, once per file) there is no mesh yet, and what shows it is drawn again after it.
let meshCache: { bytes: ArrayBuffer | null; asIs?: boolean; base: Mesh | null; orient?: OrientParams | null; shift?: number[] | null; placed: Map<boolean, { key: string; mesh: Mesh }> } = { bytes: null, base: null, orient: null, shift: null, placed: new Map() };
type Stood = { base: Mesh | null; orient: OrientParams; shift: number[] };
const stood = new WeakMap<ArrayBuffer, Stood>(),
  standing = new Map<unknown, Promise<unknown>>();
/** One thing the engine turns, asked for once; the views are drawn again when it is there. */
function onceTurned<T>(key: unknown, ask: () => Promise<T>): Promise<T> {
  const now = (standing.get(key) as Promise<T> | undefined) ?? ask().finally(() => {
    standing.delete(key);
    // (The status bar and the line on the car wait for it too: the body is measured against it now.)
    if (project && !ui.busy) renderPanel(), drawGhost(), renderStatus(), renderFitBar(['chassis', 'tyres', 'arches', 'archflare', 'stretch'].includes(ui.panel));
  });
  standing.set(key, now);
  return now;
}
/**
 * The engine turns a chassis or a part of it. That waits for what the engine does already, so a Stop meant for that
 * ends this too: it is asked once more. Null: stopped again.
 */
async function turnedByEngine(args: WorkerArgs['stand']): Promise<EngineAnswers['stand'] | null> {
  try {
    return await call('stand', args);
  } catch (e) {
    if (!cutShort(e)) throw e;
  }
  try {
    return await call('stand', args);
  } catch (e) {
    if ((e as Error).message !== STOPPED) throw e;
    return null;
  }
}
/** A chassis file turned like the car (front at low X, up Z), standing on the ground with its middle at 0. Null: stopped, and nothing is kept of it, so what draws the chassis asks again. */
function standChassis(bytes: ArrayBuffer): Promise<Stood | null> {
  const known = stood.get(bytes);
  if (known) return Promise.resolve(known);
  return onceTurned(bytes, async () => {
    let s: Stood = { base: null, orient: { front: '-x', up: '+z' }, shift: [0, 0, 0] };
    try {
      const r = await turnedByEngine({ mesh: readSTLMesh(bytes) });
      if (!r) return null;
      s = { base: r.mesh, orient: r.orient, shift: r.shift };
    } catch (e) {
      toast(`The chassis file could not be read: ${(e as Error).message}`, 'bad');
    }
    stood.set(bytes, s);
    return s;
  });
}
/** The chassis and all its parts turned, before something is made with them. */
async function chassisStands() {
  const m = project?.chassisMesh;
  if (!m || !project!.chassis?.stl) return;
  if (project!.chassis.stl.origin !== 'axle') await standChassis(m.bytes);
  for (const p of project!.chassis?.parts ?? []) await turnPart(p);
}
function chassisBase() {
  const m = project!.chassisMesh;
  if (!project!.chassis?.stl || !m) return null;
  const asIs = project!.chassis.stl.origin === 'axle';
  if (meshCache.bytes !== m.bytes || meshCache.asIs !== asIs) {
    // Already in the car's frame (from Frame): kept as it is, origin at the front axle.
    if (asIs)
      try {
        meshCache = { bytes: m.bytes, asIs, base: readSTLMesh(m.bytes), orient: { front: '-x', up: '+z', turn: 0, tilt: 0, lean: 0 }, shift: [0, 0, 0], placed: new Map() };
      } catch (e) {
        toast(`The chassis file could not be read: ${(e as Error).message}`, 'bad');
        meshCache = { bytes: m.bytes, asIs, base: null, placed: new Map() };
      }
    else {
      const s = stood.get(m.bytes);
      if (!s) return void standChassis(m.bytes), null;
      meshCache = { bytes: m.bytes, asIs, base: s.base, orient: s.orient, shift: s.shift, placed: new Map() };
    }
  }
  return meshCache.base;
}

// A part's own file, read once: raw (as drawn, for printing) and turned like
// the chassis (for fitting), keyed by its file and the chassis's turn.
const chassisPartCache = new Map<string, { key: string; raw: Mesh | null; turned?: Mesh | null; by?: ArrayBuffer | null }>();
function partFile(part: ChassisPart) {
  const key = `${part.stl.length}:${part.stl.slice(0, 64)}:${part.stl.slice(-64)}`;
  let c = chassisPartCache.get(part.id);
  if (c?.key !== key) {
    try {
      c = { key, raw: readSTLMesh(base64Bytes(part.stl).buffer), turned: null, by: null };
    } catch {
      c = { key, raw: null };
    }
    chassisPartCache.set(part.id, c);
  }
  return c;
}
/** A part turned exactly as its chassis was. */
async function turnPart(part: ChassisPart) {
  if (!chassisBase()) return;
  const c = partFile(part), { bytes, asIs, orient, shift } = meshCache;
  if (!c.raw || c.by === bytes) return;
  if (asIs) return void ((c.turned = c.raw), (c.by = bytes));
  await onceTurned(c, async () => {
    try {
      const r = await turnedByEngine({ mesh: c.raw!, like: { orient: orient!, shift: shift! } });
      if (!r) return;
      c.turned = r.mesh;
    } catch (e) {
      toast(`A part of the chassis could not be turned: ${(e as Error).message}`, 'bad');
    }
    c.by = bytes;
  });
}
function chassisPartMesh(part: ChassisPart) {
  if (!chassisBase()) return null;
  const c = partFile(part);
  if (!c.raw) return null;
  // (Not turned along yet: it comes, and the views are drawn again.)
  if (c.by !== meshCache.bytes) (c.turned = null), void turnPart(part);
  return c;
}
const base64Bytes = (text: string) => Uint8Array.from(atob(text), (ch) => ch.charCodeAt(0));
function bytesBase64(bytes: Uint8Array) {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000) as unknown as number[]);
  return btoa(s);
}

// The parts that are on, fitted to the chassis (turned like the chassis).
// clear: only those the body must clear (body mounts are meant to touch it).
function fittedParts(clear = false) {
  return (project!.chassis?.parts ?? [])
    .filter((p) => p.on !== false && p.fit && !(clear && p.mount))
    .map((p) => chassisPartMesh(p)?.turned && placePart(chassisPartMesh(p)!.turned!, p.fit!))
    .filter(Boolean) as Mesh[];
}

// A point of the turned chassis STL (or a part on it) where it is on the car:
// centred between the axles, or from Frame with its origin at the front axle.
function stlToCar(c: Chassis) {
  const s = c.stl!;
  const cx = c.frontX + c.wheelbase / 2 + (s.along ?? 0),
    z0 = groundZ() + (s.height ?? stlHeight(s)),
    mid = s.origin === 'axle' ? c.wheelbase / 2 : 0;
  const f = s.flip ? -1 : 1;
  return (x: number, y: number, z: number): [number, number, number] => [cx + (x - mid) * f, y * f, z0 + z];
}

// The chassis STL turned like the car (front at low X, up Z), with its parts
// that are on, then put where the user placed it: centred between the axles,
// standing on the track. clear: for the clearance check, body mounts left out.
function chassisMeshPlaced(clear = false) {
  const c = project!.chassis!;
  const base = chassisBase();
  if (!base) return null;
  const s = c.stl!;
  const key = JSON.stringify([s, c.frontX, c.wheelbase, groundZ(), (c.parts ?? []).map((p) => [p.id, p.on, p.mount, p.fit, p.stl.length, !!chassisPartMesh(p)?.turned]), clear]);
  const hit = meshCache.placed.get(clear);
  if (hit?.key === key) return hit.mesh;
  const parts = fittedParts(clear);
  const whole = parts.length ? joinMeshes([base, ...parts]) : base;
  const src = whole.positions;
  const pos = new Float32Array(src.length);
  const at = stlToCar(c);
  for (let i = 0; i < src.length; i += 3) {
    const [x, y, z] = at(src[i], src[i + 1], src[i + 2]);
    pos[i] = x;
    pos[i + 1] = y;
    pos[i + 2] = z;
  }
  const mesh = { positions: pos, indices: whole.indices };
  meshCache.placed.set(clear, { key, mesh });
  return mesh;
}
// The key the clearance check keeps its result by.
const chassisMeshKey = (clear: boolean) => meshCache.placed.get(clear)?.key ?? null;

// Number fields of the chassis, as "path" → value in mm (typed in the current units).
function setChassisField(path: string, raw: string) {
  const v = Number(raw);
  if (path !== 'name' && !Number.isFinite(v)) return;
  const u = project!.units;
  moveChassis((chassis) => {
    const c = chassis as Chassis & Record<string, unknown>;
    const [a, b] = path.split('.') as [string, string | undefined];
    if (path === 'name') c.name = String(raw).trim() || 'My chassis';
    else if (path === 'frontFromNose') c.frontX = round(result!.stats.bounds.min[0] + fromUnits(v, u), 3);
    else if (path === 'rearAlong') c.wheelbase = round(fromUnits(v, u), 3);
    else if (b) c[a] = { ...(c[a] as object), [b]: round(fromUnits(v, u), 3) };
    else c[a] = path === 'wheelbaseMin' || path === 'wheelbaseMax' ? (raw === '' ? null : round(fromUnits(v, u), 3)) : round(fromUnits(v, u), 3);
  });
}

// ------------------------------------------------------------ chassis library

const lib: { list: ChassisRow[] | null; folders: Folder[]; busy: boolean; error: string | null } = { list: null, folders: [], busy: false, error: null };
// Everything shown from the library, read afresh.
function readLibrary(db: Database) {
  lib.list = listChassis(db);
  lib.folders = listFolders(db);
  partLib.list = listParts(db);
}
function libraryList() {
  if (lib.list || lib.busy || lib.error) return lib.list;
  lib.busy = true;
  library()
    .then(readLibrary)
    .catch((e: Error) => (lib.error = e.message))
    .finally(() => {
      lib.busy = false;
      if (ui.panel === 'chassis') renderPanel();
    });
  return null;
}
async function libraryChange<T>(fn: (db: Database) => T, message?: string): Promise<T | void> {
  try {
    const out = await changeLibrary(fn);
    readLibrary(await library());
    if (diskState.error) toast(`The library folder could not be written: ${diskState.error}`, 'bad');
    else if (message) toast(message);
    renderPanel();
    return out;
  } catch (e) {
    toast((e as Error).message, 'bad');
  }
}

// The library's folders as a tree, with the chassis or parts (kind) in them.
// The library's own folders first, then each extra folder on disk.
const rootLabel = (root: string) => root.split(/[\\/]/).filter(Boolean).pop() ?? root;
const parentPath = (p: string) => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '');
/** A row of the library tree: a chassis or a part. */
type LibItem = { id: string; root: string; folder: string };
function libraryTree<R extends LibItem>(kind: string, items: R[], rowHtml: (r: R, depth: number) => string) {
  const folders = lib.folders ?? [];
  const roots = ['', ...new Set([...folders.map((f) => f.root), ...items.map((r) => r.root)].filter(Boolean))];
  const ed = ui.libEdit;
  const nameField = (value: string) =>
    `<div class="row lfold-edit"><span class="num" style="flex:1"><input data-field="lib-folder-name" type="text" value="${esc(value)}" placeholder="Folder name" style="font-family:var(--font-ui)"></span><button class="btn sm" data-act="lib-folder-ok">OK</button><button class="btn sm ghost" data-act="lib-folder-cancel">Cancel</button></div>`;
  const count = (root: string, path: string) => items.filter((r) => r.root === root && (r.folder === path || r.folder.startsWith(`${path}/`))).length;
  const level = (root: string, path: string, depth: number): string => {

    let html = '';
    for (const f of folders.filter((x) => x.root === root && x.path && parentPath(x.path) === path)) {
      const key = `${root}\n${f.path}`, shut = ui.libShut.has(key), v = esc(`${kind}|${root}|${f.path}`);
      const renaming = ed?.mode === 'rename' && ed.root === root && ed.path === f.path;
      html += renaming
        ? nameField(f.path.slice(f.path.lastIndexOf('/') + 1))
        : `<div class="prow lfold" style="padding-left:${6 + depth * 10}px" data-act="lib-fold" data-v="${esc(key)}"><span><b>${shut ? '▸' : '▾'} ${icon('open')}${esc(f.path.slice(f.path.lastIndexOf('/') + 1))}</b><small>${count(root, f.path)} here</small></span><span class="lact"><span class="lbtns">
          <button class="btn sm icon ghost" data-act="lib-folder-new" data-v="${v}" title="New folder in here">${icon('plus')}</button>
          <button class="btn sm icon ghost" data-act="lib-folder-rename" data-v="${v}" title="Rename this folder">${icon('text')}</button>
          <button class="btn sm icon ghost" data-act="lib-folder-remove" data-v="${v}" title="Remove this folder (what is in it moves up a level)">${icon('trash')}</button></span></span></div>`;
      if (ed?.mode === 'new' && ed.root === root && ed.path === f.path) html += nameField('');
      if (!shut) html += level(root, f.path, depth + 1);
    }
    for (const r of items.filter((x) => x.root === root && x.folder === path)) {
      html += rowHtml(r, depth);
      if (ui.libMove === `${kind}|${r.id}`) {
        const options = [`<option value="">${root ? esc(rootLabel(root)) : 'Top of the library'}</option>`, ...folders.filter((f) => f.root === root).map((f) => `<option value="${esc(f.path)}"${f.path === r.folder ? ' selected' : ''}>${esc(f.path.replaceAll('/', ' › '))}</option>`)];
        html += `<div class="row" style="padding-left:${16 + depth * 10}px"><span class="muted" style="font-size:12px">Move to</span><select data-field="lib-move" data-kind="${kind}" data-id="${r.id}">${options.join('')}</select></div>`;
      }
    }
    return html;
  };
  let html = '';
  for (const root of roots) {
    if (root) {
      const key = `${root}\n`, shut = ui.libShut.has(key);
      html += `<div class="prow lfold lroot" data-act="lib-fold" data-v="${esc(key)}" title="${esc(root)}"><span><b>${shut ? '▸' : '▾'} ${icon('open')}${esc(rootLabel(root))}</b><small>folder on disk · ${count(root, '')} here</small></span>
        <span class="lact"><span class="lbtns"><button class="btn sm icon ghost" data-act="lib-folder-new" data-v="${esc(`${kind}|${root}|`)}" title="New folder in here">${icon('plus')}</button></span></span></div>`;
      if (ed?.mode === 'new' && ed.root === root && ed.path === '') html += nameField('');
      if (!shut) html += level(root, '', 1);
    } else html += level('', '', 0);
  }
  if (ed?.mode === 'new' && ed.root === '' && ed.path === '' ) html = nameField('') + html;
  return html;
}

// A row of the tree: indented to its folder, with a Move button.
// use: the Use button, always shown; icons: the small buttons, shown over
// the row's end while it is pointed at.
const treeRow = (kind: string, r: LibItem, depth: number, body: string, use: string, icons: string, cur = false) =>
  `<div class="prow lrow${cur ? ' cur' : ''}" style="padding-left:${7 + depth * 10}px">${body}<span class="lact"><span class="lbtns">${icons}<button class="btn sm icon ghost" data-act="lib-move" data-v="${kind}|${r.id}" title="Move to a folder">${icon('move')}</button></span>${use}</span></div>`;

// The name typed for a new or renamed folder.
function finishFolderEdit(value: string | null | undefined) {
  const ed = ui.libEdit;
  if (!ed) return;
  ui.libEdit = null;
  if (!String(value ?? '').trim()) return renderPanel();
  libraryChange((db) => {
    if (ed.mode === 'new') addFolder(db, ed.root, ed.path, value!);
    else renameFolder(db, ed.root, ed.path, value!);
  }).then(() => renderPanel());
}

function libraryBox() {
  const list = libraryList(),
    u = project!.units;
  const rows = lib.error
    ? `<div class="note bad">The library could not be opened: ${esc(lib.error)}</div>`
    : !list
      ? '<div class="muted" style="font-size:12px">Opening the library…</div>'
      : !list.length && !lib.folders.length && !ui.libEdit
        ? '<div class="muted" style="font-size:12px">Your library is empty. Save a chassis to keep it for your next body.</div>'
        : `<div class="plist">${libraryTree('chassis', list, (r, depth) =>
            treeRow(
              'chassis',
              r,
              depth,
              `<span><b>${esc(r.name)}</b><small>wheelbase ${fmtLen(r.data.wheelbase, u, 1)}${
                r.data.wheelbaseMin != null || r.data.wheelbaseMax != null ? ` (${fmtLen(r.data.wheelbaseMin ?? r.data.wheelbase, u, 0)}–${fmtLen(r.data.wheelbaseMax ?? r.data.wheelbase, u, 0)})` : ''
              } · tyres ${fmtLen(r.data.front.diameter, u, 1)} / ${fmtLen(r.data.rear.diameter, u, 1)}${r.stlName ? ' · STL' : ''}${r.data.parts?.length ? ` · ${r.data.parts.length} part${r.data.parts.length === 1 ? '' : 's'}` : ''}</small></span>`,
              `<button class="btn sm" data-act="lib-use" data-v="${r.id}">Use</button>`,
              `<button class="btn sm icon ghost" data-act="lib-share" data-v="${r.id}" title="Save as a file, to give to someone or open in SlotForge Frame">${icon('export')}</button>
              <button class="btn sm icon ghost" data-act="lib-delete" data-v="${r.id}" title="Remove from the library">${icon('trash')}</button>`,
              project!.chassis?.libId === r.id,
            ),
          )}</div>`;
  const where = libraryFolders()?.main ? `<div class="muted" style="font-size:12px">Kept in ${esc(libraryFolders()!.main)}. Settings › Library.</div>` : '';
  return `<div class="f">Your library${rows}${where}</div>
    <div class="row"><button class="btn sm ghost" data-act="chassis-import">${icon('open')}Load chassis file</button><button class="btn sm ghost" data-act="lib-folder-new" data-v="chassis||">${icon('plus')}New folder</button></div>`;
}

const chField = (path: string, value: number | null | undefined, unit: string = project!.units) =>
  `<span class="num"><input data-field="ch-${path}" type="number" step="any" value="${value == null ? '' : round(toUnits(value, project!.units), 3)}">${unit ? `<small>${unit}</small>` : ''}</span>`;

// A chassis number with steps of 1 and 0.1 mm either way. less/more: what the
// minus and plus buttons do, for their tips.
function nudgeRow(label: string, path: string, value: number, less: string, more: string) {
  const u = project!.units;
  const b = (d: number, sign: string, tip: string) => `<button class="btn sm icon" data-act="ch-nudge" data-v="${path}|${d}" title="${tip} ${fmtLen(Math.abs(d), u, 1)}">${sign}</button>`;
  return `<div class="f">${label}<div class="row nudge">${b(-1, '−−', less)}${b(-0.1, '−', less)}${chField(path, value)}${b(0.1, '+', more)}${b(1, '++', more)}</div></div>`;
}

function panelChassis() {
  const c = project!.chassis,
    u = project!.units;
  const libSum = () => (lib.list ? `${lib.list.length} saved` : '');
  if (!c) {
    const a = lookup('arches');
    return `${head('Chassis', 'The chassis the body goes on, shown as a blue ghost inside it. It is never exported.')}
      ${axleNote(a)}
      ${a ? `<div class="note">Anvil found ${a.arches.length === 2 ? `both wheel arches, ${fmtLen(a.arches[1].x - a.arches[0].x, u)} apart` : a.arches.length === 1 ? 'one wheel arch' : 'no wheel arches'}.</div>` : '<div class="muted">Looking for the wheel arches…</div>'}
      <div class="row"><button class="btn primary sm" data-act="chassis-new"${a ? '' : ' disabled'}>${icon('plus')}New chassis that fits</button><button class="btn sm ghost" data-act="chassis-import" title="An .anvilchassis file from SlotForge Frame (Export for Anvil), or one shared from Anvil">${icon('open')}Load chassis from Frame</button></div>
      <div class="hint">Then type in your chassis's own numbers, or load its STL to see it inside the body.</div>
      ${S('library', 'Library', libSum(), libraryBox(), { open: true })}`;
  }
  const front = c.frontX - result!.stats.bounds.min[0];
  const hasStl = !!(c.stl && project!.chassisMesh);
  const parts = c.parts ?? [];
  return `${head('Chassis', 'Numbers of your chassis. The ghost and the fit check follow as you type.')}
    ${axleNote(lookup('arches'))}
    <div class="row"><button class="btn sm ghost" data-act="chassis-import" title="An .anvilchassis file from SlotForge Frame (Export for Anvil), or one shared from Anvil">${icon('open')}Load another chassis from Frame</button></div>
    ${S('numbers', 'Chassis', `${esc(c.name)} · ${fmtLen(c.wheelbase, u, 1)}`, `<div class="f">Name<span class="num" style="width:100%"><input data-field="ch-name" type="text" value="${esc(c.name)}" style="font-family:var(--font-ui)"></span></div>
    <div class="g2">
      <span class="fx">Wheelbase${chField('rearAlong', c.wheelbase)}</span>
      <span class="fx">Adjustable from${chField('wheelbaseMin', c.wheelbaseMin)}</span>
      <span class="fx">to${chField('wheelbaseMax', c.wheelbaseMax)}</span>
      <span class="fx">Deck height${chField('deck', c.deck)}</span>
      <span class="fx">Guide ahead of front axle${chField('guideAhead', c.guideAhead)}</span>
    </div>
    <div class="row"><button class="btn sm ghost" data-act="tool" data-v="tyres">${icon('tyre')}Tyres</button><button class="btn sm ghost danger" data-act="chassis-remove">Remove chassis</button></div>`)}
    ${S('move', 'Move the chassis', `${fmtLen(front, u, 1)} behind the nose`, `<div class="hint">Moves the whole chassis under the body: axles, tyres, its STL, its parts and its post spots together.</div>
      ${nudgeRow('Front axle behind the nose', 'frontFromNose', front, 'Chassis forward', 'Chassis back')}
      ${nudgeRow('Body above the track', 'clearance', c.clearance, 'Body lower on the chassis', 'Body higher on the chassis')}
      <div class="row"><button class="btn sm ghost" data-act="fit-lowest"${tyresNow() ? '' : ' disabled title="Measuring the tyres"'}>Lowest that clears</button></div>
      ${(() => { const a2 = lookup('arches'); return a2 && frontRear(a2)[0]; })() ? '<div class="row"><button class="btn sm ghost" data-act="ch-to-arch">Front axle to the front arch</button></div>' : ''}`, { open: true })}
    ${S('stl', 'Chassis STL', hasStl ? esc(c.stl!.fileName) : 'none', `${
      hasStl
        ? `<div class="hint">${esc(c.stl!.fileName)} · shown in the ghost.${c.stl!.origin === 'axle' ? ' Made for this body: it is already lined up with its axles.' : ''}</div>${frameStatus()}${c.frame ? `<div class="f">Guide holder<div class="hint" style="margin:0">Move it and the chassis is built again round it, as in Frame.</div></div>${nudgeRow('Guide ahead of the front axle', 'guideAhead', c.guideAhead, 'Guide back', 'Guide forward')}` : ''}
      <div class="f">Model on its axles<div class="hint" style="margin:0">Only lines the model up with the axles and tyres. To move the whole chassis, use Move the chassis.</div></div>
      ${nudgeRow('Model along', 'stl.along', c.stl!.along ?? 0, 'Model forward', 'Model back')}
      ${nudgeRow('Model up', 'stl.height', c.stl!.height ?? stlHeight(c.stl!), 'Model down', 'Model up')}
      <div class="row"><button class="btn sm ghost" data-act="stl-flip">Turn it around</button><button class="btn sm ghost danger" data-act="stl-remove">Remove STL</button></div>`
        : `<div class="hint">Load your chassis's own STL to see the real chassis inside the body. The tyre numbers above stay in charge of the fit.</div>
      <div class="row"><button class="btn sm ghost" data-act="stl-load">${icon('open')}Load chassis STL</button></div>`
    }`, { open: true })}
    ${hasStl ? S('parts', 'Parts on the chassis', parts.length ? `${parts.filter((p) => p.on !== false).length} of ${parts.length} on` : 'none', chassisPartsBox(), { open: true }) : ''}
    ${S('keep', 'Save, print or send', c.frame ? 'back to Frame, library, print' : 'library, print, a file', chassisDestinations(), { open: true })}
    ${S('library', 'Your library', libSum(), libraryBox())}
    ${about(hasStl && '<div class="hint"><b>Parts on the chassis.</b> Body posts, a motor bracket: parts that screw to this chassis. Anvil fits each one by its screw holes. Ticked parts are shown on the chassis and printed with it.</div>')}`;
}

// Parts screwed to the chassis (body posts, a motor bracket), kept with it.
function chassisPartsBox() {
  const c = project!.chassis!,
    parts = c.parts ?? [];
  const rows = parts
    .map((p) => {
      const fit = p.fit
        ? `On ${p.fit.matched} of its ${p.fit.of} screw hole${p.fit.of === 1 ? '' : 's'}${p.fits! > 1 ? ` · fit ${(p.fitNo ?? 0) + 1} of ${p.fits}` : ''}`
        : 'Its screw holes match none of the chassis: not shown on it';
      return `<div class="pair"><div class="ph"><label class="chk" style="margin:0"><input type="checkbox" data-act="cpart-on" data-v="${p.id}" ${p.on !== false ? 'checked' : ''}><b>${esc(p.name)}</b></label></div>
        <span class="muted" style="font-size:11.5px">${fit}</span>
        <span class="seg"><button data-act="cpart-mount" data-v="${p.id}:0" class="${p.mount ? '' : 'on'}" title="The body must clear it">Chassis part</button><button data-act="cpart-mount" data-v="${p.id}:1" class="${p.mount ? 'on' : ''}" title="Meets the body (body posts): left out of the clearance check">Body mount</button></span>
        <div class="row">${p.fits! > 1 ? `<button class="btn sm ghost" data-act="cpart-next" data-v="${p.id}">Other fit</button>` : ''}<button class="btn sm ghost danger" data-act="cpart-remove" data-v="${p.id}">Remove</button></div></div>`;
    })
    .join('');
  const on = parts.filter((p) => p.on !== false).length;
  return `${rows}
    <div class="row"><button class="btn sm ghost" data-act="cpart-add">${icon('plus')}Add parts</button></div>${on ? `<div class="hint">Ticked parts are printed beside the chassis: Save, print or send › Print it.</div>` : ''}`;
}

// Where this chassis can go, each with what happens there: back to SlotForge
// Frame (a chassis from Frame), your library, the printer, or someone else.
function chassisDestinations() {
  const c = project!.chassis!;
  const hasStl = !!(c.stl && project!.chassisMesh);
  const on = (c.parts ?? []).filter((p) => p.on !== false && p.fit).length;
  const dest = (glyph: string, title: string, line: string, buttons: string, main = false) =>
    `<div class="dest${main ? ' main' : ''}"><span class="dest-i">${icon(glyph)}</span><div><b>${title}</b><small>${line}</small><div class="row">${buttons}</div></div></div>`;
  const frame = c.frame
    ? dest('connected', 'Back to SlotForge Frame', 'A file with your posts, the guide and the wheelbase as they are now. In Frame: <b>Import › From SlotForge Anvil</b>.', `<button class="btn sm primary" data-act="chassis-share">${icon('export')}Save file for Frame…</button>`, true)
    : '';
  const library = dest(
    'save',
    c.libId ? 'In your library' : 'Keep it in your library',
    c.libId ? `Saved as <b>${esc(c.name)}</b>. Update it with the changes made here, or keep both.` : 'For your next body: pick it under Your library, below.',
    c.libId
      ? `<button class="btn sm${c.frame ? '' : ' primary'}" data-act="lib-save">${icon('save')}Update ${esc(c.name)}</button><button class="btn sm ghost" data-act="lib-save-new">Save as a new one</button>`
      : `<button class="btn sm${c.frame ? '' : ' primary'}" data-act="lib-save">${icon('save')}Save to library</button>`,
  );
  const print = hasStl
    ? dest('export', 'Print it', `The chassis as shown${on ? `, with ${on} ticked part${on === 1 ? '' : 's'} beside it` : ''}, as an STL for the printer.`, `<button class="btn sm" data-act="chassis-export">${icon('export')}Export chassis STL</button>`)
    : '';
  const give = c.frame
    ? ''
    : dest('file', 'Give it to someone', 'An .anvilchassis file, parts and all, for another Anvil, or for SlotForge Frame.', `<button class="btn sm" data-act="chassis-share">${icon('file')}Save as a file…</button>`);
  return `<div class="dests">${frame}${library}${print}${give}</div>`;
}

// Fits a part to the chassis by its holes; fitNo picks among equal fits.
function fitChassisPart(part: ChassisPart, fitNo = 0): ChassisPart {
  const m = chassisPartMesh(part);
  if (!m?.turned) return { ...part, fit: null, fits: 0, fitNo: 0 };
  const { fits } = fitPart(chassisBase()!, m.turned);
  const n = fits.length ? fitNo % fits.length : 0;
  return { ...part, fit: fits[n] ?? null, fits: fits.length, fitNo: n };
}

function panelTyres() {
  const c = project!.chassis,
    u = project!.units;
  if (!c) return panelChassis();
  const a = lookups.arches.token === buildToken ? lookups.arches.value : null;
  const r = a ? fitReport(c, a, tyresNow()) : null;
  const card = (key: 'front' | 'rear') => {
    const t = c[key];
    const along = key === 'front' ? 0 : c.wheelbase;
    const out = r?.[key].stickOut;
    const note = !r
      ? ''
      : !r.measured
        ? `Outer width ${fmtLen(r[key].outer * 2, u)} · ${clear.error ? 'not measured' : 'measuring…'}`
        : out == null
          ? `Outer width ${fmtLen(r[key].outer * 2, u)} · an open wheel, no wing over it`
          : out > 0.05
            ? `<span style="color:var(--warn)">Outer width ${fmtLen(r[key].outer * 2, u)} · ${fmtLen(out, u)} outside the wing</span>`
            : `Outer width ${fmtLen(r[key].outer * 2, u)} · ${fmtLen(-out, u)} under the wing`;
    return `<div class="g3"><span class="fx">Along (X)${key === 'front' ? `<span class="num" style="color:var(--muted)">0<small>start</small></span>` : chField('rearAlong', along)}</span>
        <span class="fx">In/out (Y)${chField(`${key}.inOut`, t.inOut)}</span>
        <span class="fx">Height (Z)<span class="num" style="color:var(--muted)">auto</span></span></div>
      <div class="g2"><span class="fx">Diameter${chField(`${key}.diameter`, t.diameter)}</span><span class="fx">Width${chField(`${key}.width`, t.width)}</span></div>
      <span class="muted" style="font-size:11.5px">${note}</span>${gapLine(key)}
      <div class="row"><button class="btn sm ghost" data-act="fit-largest" data-v="${key}"${tyresNow() ? '' : ' disabled title="Measuring the tyres"'}>Largest that fits</button></div>`;
  };
  // The pair's gaps to the body, measured (the engine).
  function gapLine(key: 'front' | 'rear') {
    const g = (tyresNow() ?? []).filter((t) => t.key.startsWith(key));
    if (!g.length) return '';
    return `<div class="hint" style="margin-top:4px">Gap to the body, measured: ${g.map((t) => `${t.tyre.split(' ')[1]} ${t.gap == null ? 'nothing near' : `<b style="color:var(${t.gap < clearGap() - 0.01 ? '--warn' : '--ok'})">${fmtLen(t.gap, u, 2)}</b>, ${t.where}`}`).join('; ')}.</div>`;
  }
  const sum = (key: 'front' | 'rear') =>
 `${fmtLen(c[key].diameter, u, 1)} × ${fmtLen(c[key].width, u, 1)}${(r?.[key].stickOut ?? 0) > 0.05 ? ' · sticks out' : ''}`;
  return `${head('Tyres', 'Each pair moves together and stays mirrored.')}
    ${axleNote(a)}
    ${S('front', 'Front pair', sum('front'), card('front'))}${S('rear', 'Rear pair', sum('rear'), card('rear'), { open: true })}
    <div class="muted" style="font-size:12px">Wheelbase from the two pairs: <b style="color:var(--ink)">${fmtLen(c.wheelbase, u)}</b></div>
    ${about('<div class="hint">Along is measured from the front axle, so the rear pair\'s value is the wheelbase.</div>', '<div class="hint"><b>Largest that fits</b> makes the pair as large as it can be where it is, keeping the gap set under Clearance: the diameter grows (or shrinks) from the track up; the width stays as you set it. At most 1.6 times as big as now.</div>')}`;
}

// Each tyre as it was measured on the body (null: not measured yet).
const tyresNow = (): TyreOnBody[] | null => clearanceNow()?.tyres ?? null;
// The tyre that comes closest to the body, if it comes within the gap to keep.
function tightestTyre(): TyreOnBody | null {
  const close = (tyresNow() ?? []).filter((t) => t.gap != null && t.gap < clearGap() - 0.01).sort((a, b) => a.gap! - b.gap!);
  return close[0] ?? null;
}
const gapWords = (t: TyreOnBody, u: Project['units']) => (t.gap! < 0 ? `runs ${fmtLen(-t.gap!, u, 2)} into the body` : `comes within ${fmtLen(t.gap!, u, 2)} of the body`);

// Axle ends that are part of the model, standing in its wheel wells right where the chassis's axles go.
const axleArches = (a: Arches | null | undefined) => (a?.arches ?? []).filter((q) => q.axle);
const axleNote = (a: Arches | null | undefined) =>
  axleArches(a).length
    ? `<div class="note warn">This model has its own axle ends in the wheel wells, right where your axles and wheels go. <button class="btn sm" data-act="unaxle">${icon('trash')}Remove axle ends</button></div>`
    : '';

// New chassis that fits: a start from the arches, then (with the engine) its
// tyres made the largest that keep the gap from the real arches and wells,
// and the body set the lowest above the track that still clears. One Undo.
async function newFittingChassis(a: Arches) {
  let c = suggestChassis(a);
  const gap = project!.chassis?.gap ?? 0.5;
  let measured = false;
  try {
    // (With the model's own axle ends in the way nothing of a real size fits: the start from the arches then.)
    const ask = () => chassisAsk({ ...c, gap }, bodyBottom() - c.clearance);
    const big = axleArches(a).length ? null : await call('tyrefit', { mode: 'largest', chassis: ask() });
    if (big?.front && big.rear) {
      c = { ...c, front: { ...c.front, diameter: downTenth(big.front.diameter) }, rear: { ...c.rear, diameter: downTenth(big.rear.diameter) } };
      const low = await call('tyrefit', { mode: 'lowest', chassis: ask(), down: c.clearance - LOWEST_RIDE });
      if (low.up != null) c = { ...c, clearance: upTo(c.clearance + low.up) };
      measured = true;
    }
  } catch (e) {
    toast((e as Error).message, 'bad');
  }
  commit(() => (project!.chassis = c), false);
  ui.look.chassis = true;
  drawGhost();
  toast(measured ? 'A chassis that fits this body: tyres as large as the arches and wells allow, measured on the body, and the body as low as they clear. Change any number to match yours.' : 'A chassis that fits this body. Change any number to match yours.');
}

// The least Anvil puts under a body, and a height rounded up, so it still clears.
const LOWEST_RIDE = 0.3;
const upTo = (mm: number) => Math.ceil(mm * 20 - 1e-6) / 20;

// One plain sentence on the car about what does not fit, with the ways out.
function renderFitBar(show: boolean) {
  const bar = $('#fitbar');
  const a = show && project?.chassis && result ? lookup('arches') : null;
  if (!show || !project?.chassis || !a || !result) {
    bar.hidden = true;
    return;
  }
  const c = project!.chassis,
    u = project!.units,
    now = clearanceNow(),
    r = fitReport(c, a, now?.tyres),
    hits = (now?.parts ?? []).filter((p) => p.kind !== 'tyre');
  let html = '';
  if (r.problems.includes('wheelbase')) {
    const longer = r.wheelbaseOff! > 0;
    const inRange = (c.wheelbaseMin == null || r.bodyWheelbase! >= c.wheelbaseMin) && (c.wheelbaseMax == null || r.bodyWheelbase! <= c.wheelbaseMax);
    html = `<div><b>The body is ${fmtLen(Math.abs(r.wheelbaseOff!), u)} ${longer ? 'longer' : 'shorter'} between the arches than this chassis.</b><br><span class="muted">Arches ${fmtLen(r.bodyWheelbase!, u)} apart · chassis ${fmtLen(c.wheelbase, u)}${c.wheelbaseMin != null || c.wheelbaseMax != null ? ` (can go from ${fmtLen(c.wheelbaseMin ?? c.wheelbase, u)} to ${fmtLen(c.wheelbaseMax ?? c.wheelbase, u)})` : ''}</span></div>
      <div class="acts"><button class="btn primary sm" data-act="fit-wheelbase"${inRange ? '' : ' title="Outside the chassis\\u2019s range"'}>Set chassis to ${fmtLen(r.bodyWheelbase!, u, 1)}</button><button class="btn ghost sm" data-act="stretch-match">${longer ? 'Shorten' : 'Lengthen'} the body</button><button class="btn ghost sm" data-act="tool" data-v="stretch">Fit to my chassis…</button></div>`;
  } else if (r.frontOff != null && Math.abs(r.frontOff) > 0.5) {
    html = `<div><b>The front axle is ${fmtLen(Math.abs(r.frontOff), u)} ${r.frontOff > 0 ? 'ahead of' : 'behind'} the middle of the front arch.</b></div>
      <div class="acts"><button class="btn primary sm" data-act="fit-front">Line it up</button></div>`;
  } else {
    const wide = (['front', 'rear'] as const).find((k) => r.problems.includes(`${k}-wide`));
    const tight = tightestTyre(),
      out = wide ? r[wide].stickOut! : 0;
    if (!now) html = `<div><b>${clear.error ? 'The body is not measured against the chassis.' : 'Measuring the body against the chassis…'}</b>${clear.error ? `<br><span class="muted">${esc(clear.error)}</span>` : ''}</div>`;
    else if (wide)
      html = `<div><b>The ${wide} tyres stick out ${fmtLen(out, u)} on each side.</b><br><span class="muted">The wings are ${fmtLen((r[wide].outer - out) * 2, u)} wide over them · tyres span ${fmtLen(r[wide].outer * 2, u)}</span></div>
        <div class="acts"><button class="btn primary sm" data-act="fit-in" data-v="${wide}">Move tyres in ${fmtLen(out + 0.1, u, 1)}</button><button class="btn ghost sm" data-act="widen-fit">Widen the body</button></div>`;
    else if (tight && tight.gap! < 0 && frontRear(a)[tight.tyre.startsWith('front') ? 0 : 1]?.axle)
      html = `<div><b>The model’s own axle ends stand where your wheels go.</b><br><span class="muted">They are part of the body: take them out, then the tyres can be checked.</span></div>
        <div class="acts"><button class="btn primary sm" data-act="unaxle">Remove axle ends</button></div>`;
    else if (tight) {
      const pair = tight.tyre.startsWith('front') ? 'front' : 'rear';
      html = `<div><b>The ${tight.tyre} tyre ${gapWords(tight, u)}, ${tight.where}.</b><br><span class="muted">Measured on the body · gap to keep ${fmtLen(clearGap(), u)}</span></div>
        <div class="acts"><button class="btn primary sm" data-act="fit-largest" data-v="${pair}">Largest ${pair} tyres that fit</button><button class="btn ghost sm" data-act="fit-lowest">Lowest ride that clears</button><button class="btn ghost sm" data-act="arch-cut" data-v="${pair}">Cut the arch round the tyre</button></div>`;
    } else if (hits.length)
      html = `<div><b>The body hits ${hitWords(hits)}.</b><br><span class="muted">The tyres fit.</span></div>
        <div class="acts"><button class="btn primary sm" data-act="tool" data-v="clearance">Show me</button></div>`;
    else {
      const least = Math.min(...now.tyres.map((t) => t.gap ?? Infinity));
      html = `<div><b style="color:var(--ok)">Body and chassis fit.</b><br><span class="muted">Arches line up with the axles${Number.isFinite(least) ? `; the tyres clear the body by ${fmtLen(least, u, 2)} or more (measured)` : ''}.</span></div>`;
    }
  }
  const bad = r.problems.length > 0 || hits.length > 0 || !!clear.error;
  bar.innerHTML = `${icon(bad ? 'warn' : now ? 'check' : 'ghost')}${html}`;
  bar.classList.toggle('ok', !bad && !!now);
  bar.hidden = false;
}

function chassisStatus() {
  const c = project!.chassis;
  if (!c) return '<span class="sb"><span class="dot no"></span><b>Chassis</b>none yet</span>';
  const a = lookup('arches');
  if (!a) return `<span class="sb"><span class="dot no"></span><b>Chassis</b>${esc(c.name)}</span>`;
  const now = clearanceNow(),
    r = fitReport(c, a, now?.tyres),
    u = project!.units,
    tight = tightestTyre();
  let text = now ? 'fits' : clear.error ? 'not measured' : 'measuring…';
  if (r.problems.includes('wheelbase')) text = `wheelbase ${fmtLen(Math.abs(r.wheelbaseOff!), u)} too ${r.wheelbaseOff! > 0 ? 'long' : 'short'}`;
  else if (r.problems.some((p) => p.endsWith('wide'))) text = 'tyres stick out';
  else if (tight) text = `${tight.tyre} tyre ${tight.gap! < 0 ? 'into the body' : 'too close'}`;
  else if (now?.parts.length) {
    text = 'touches the body';
    r.problems.push('clearance');
  }
  return `<span class="sb"><span class="dot ${r.problems.length ? 'w' : now ? 'ok' : 'no'}"></span><b>Chassis</b>${text}</span>`;
}


// ------------------------------------------------------------ clearance

// Room to keep between the body and every part of the chassis.
const clearGap = () => project!.chassis?.gap ?? 0.5;

// The chassis's own file with the parts on it that have to clear the body, in its own frame, and its name for the engine:
// the same file has the same name on every computer. null: there is none (or it is still being turned, chassisBase).
let fileCache: { key: string; bytes: ArrayBuffer | null; file: { id: string; mesh: Mesh } } | null = null;
const byteMarks = new WeakMap<ArrayBuffer, string>();
function bytesMark(bytes: ArrayBuffer): string {
  let m = byteMarks.get(bytes);
  if (!m) {
    const b = new Uint8Array(bytes);
    let a = 5381, c = 52711;
    for (let i = 0; i < b.length; i++) (a = Math.imul(a, 33) ^ b[i]!), (c = Math.imul(c, 31) ^ b[i]!);
    byteMarks.set(bytes, (m = `${b.length.toString(36)}-${(a >>> 0).toString(36)}${(c >>> 0).toString(36)}`));
  }
  return m;
}
function chassisFile() {
  const base = chassisBase();
  if (!base) return null;
  // (Body mounts are meant to touch the body: left out.)
  const c = project!.chassis!, on = (c.parts ?? []).filter((p) => p.on !== false && p.fit && !p.mount && chassisPartMesh(p)?.turned);
  const key = JSON.stringify([c.stl!.origin, on.map((p) => [p.id, p.fit, p.stl.length])]);
  if (fileCache?.key !== key || fileCache.bytes !== meshCache.bytes) {
    const parts = fittedParts(true), mesh = parts.length ? joinMeshes([base, ...parts]) : base;
    fileCache = { key, bytes: meshCache.bytes, file: { id: shortMark(JSON.stringify([bytesMark(meshCache.bytes!), c.stl!.origin, on.map((p) => [shortMark(p.stl), p.fit])])), mesh } };
  }
  return fileCache.file;
}
/** Its file goes to the worker once; the engine keeps it, and is only told where it stands. */
const chassisSent: { to: Worker | null; ids: Set<string> } = { to: null, ids: new Set() };
async function sendChassis() {
  await chassisStands();
  const f = project?.chassis && chassisFile();
  if (!f || (chassisSent.to === worker && chassisSent.ids.has(f.id))) return;
  await call('setChassis', { id: f.id, mesh: f.mesh });
  if (chassisSent.to !== worker) (chassisSent.to = worker), chassisSent.ids.clear();
  chassisSent.ids.add(f.id);
}
/** The chassis as it stands now, for the engine. null: its file, or a part on it, is still being turned. */
function chassisNow(): ChassisAsk | null {
  const c = project!.chassis!, f = c.stl && project!.chassisMesh ? chassisFile() : null;
  if (!f && c.stl && project!.chassisMesh && meshCache.bytes !== project!.chassisMesh.bytes) return null;
  if (f && (c.parts ?? []).some((p) => p.on !== false && p.fit && !p.mount && partFile(p).raw && partFile(p).by !== meshCache.bytes)) return null;
  const at = f && stlToCar(c)(0, 0, 0), file: ChassisFile | null = f && { id: f.id, at: at!, ...(c.stl!.flip ? { flip: true } : {}) };
  // Where a post or a tab meets the chassis is meant to touch.
  const posts = postsStep()?.enabled ? postsStep()!.params : null, reach = posts ? (posts.type?.outer ?? 3) / 2 + (posts.type?.fillet ?? 0) + 0.5 : 0, tabs = tabsStep()?.params;
  return chassisAsk({ ...c, gap: clearGap() }, groundZ(), {
    file,
    spots: (posts?.posts ?? []).map((p) => ({ x: p.x, y: p.y, r: reach })),
    tabs: (tabs?.tabs ?? []).map((t) => ({ x: t.x, side: t.side, half: (tabs![t.kind as keyof TabSizes]?.width ?? 6) / 2 + 0.5 })),
  });
}

// The body measured against the chassis in the engine: one answer for the line on the car, the status bar, Tyres,
// Clearance and Final check. null until it is there. It is asked again when the body, the chassis or the gap
// changes; a newer question ends the one before it.
const clear: { key: string; asked: string; at: string; value: Clearance | null; error: string | null } = { key: '', asked: '', at: '', value: null, error: null };
const NOT_MEASURED = 'Stopped. Anvil measures again when the body or the chassis changes.';
// Make room was pressed: how it came out is told once the new body is measured.
let roomAsked = false;
function clearanceNow(): Clearance | null {
  if (!project?.chassis || !result) return null;
  const ask = chassisNow();
  if (!ask) return null;
  const at = JSON.stringify(ask), key = `${buildToken}|${at}`;
  if (clear.key === key) return clear.value;
  // (After Stop, or when the engine stopped, it has no body: that is built again as soon as the chassis moves.)
  if (!loaded && !ui.busy && !building) {
    if (clear.at === at) clear.error = NOT_MEASURED;
    else (clear.at = at), (clear.error = null), void rebuild();
    return null;
  }
  if (clear.asked !== key && loaded && !ui.busy) void measureClearance(key, ask);
  if (clear.error) clear.error = null;
  return null;
}
async function measureClearance(key: string, ask: ChassisAsk) {
  clear.asked = key;
  clear.at = JSON.stringify(ask);
  stopJobs('clearance');
  let value: Clearance | null = null,
    error: string | null = null;
  try {
    if (ask.file) await sendChassis();
    if (clear.asked !== key) return;
    value = await call('clearance', { ask });
  } catch (e) {
    error = (e as Error).message === STOPPED ? NOT_MEASURED : (e as Error).message;
  }
  // (Another question came after this one.)
  if (clear.asked !== key) return;
  Object.assign(clear, { key, value, error, asked: '' });
  if (!project || !result) return;
  if (roomAsked && value) (roomAsked = false), roomMade(value);
  renderFitBar(['chassis', 'tyres', 'arches', 'archflare', 'stretch'].includes(ui.panel));
  renderStatus();
  if (['chassis', 'tyres', 'clearance', 'stretch', 'final'].includes(ui.panel)) renderPanel();
}

// ------------------------------------------------------------ Make room

const roomStep = () => project!.steps.find((s) => s.type === 'makeroom') as unknown as Step<MakeRoomParams> | undefined;
const roomParams = (): MakeRoomParams | null => {
  const ask = chassisNow();
  return ask && { ...ask, minWall: PRINT_WALLS[printOf().process].min };
};
/** The room is made for the chassis as it stands now: what still touches is not for the inside to give. */
const roomDone = () => {
  const s = roomStep(), p = s?.enabled ? roomParams() : null;
  return !!p && JSON.stringify(s!.params) === JSON.stringify(p);
};
const roomInfo = () => result!.results.find((r) => r.id === roomStep()?.id)?.info as { removed?: number; why?: string } | undefined;
/** Why Make room took nothing, in words ('' when it did). */
function roomWhy(): string {
  const info = roomInfo();
  if (!info || (info.removed ?? 0) > 0) return '';
  return info.why ? 'There is no inside to take from yet. Hollow the body first (Shell › Hollow), then make room.' : 'There was nothing to take from the inside.';
}
const upWords = (v: Clearance) => `The body must still go up ${fmtLen(Math.ceil(v.up * 100 - 1e-6) / 100, project!.units, 2)}`;
function roomMade(v: Clearance) {
  const s = roomStep(), made = s && result!.results.find((r) => r.id === s.id), took = (made?.info as { removed?: number } | undefined)?.removed ?? 0, u = project!.units;
  // (A step that failed is told by the build.)
  if (made?.state !== 'ok') return;
  // (How far a solid body would have to go up helps nobody.)
  if (roomInfo()?.why) return toast(roomWhy(), 'bad');
  const taken = took > 0 ? `Took ${u === 'in' ? `${round(took / 16387.064, 4)} in³` : `${round(took, 1)} mm³`} from the inside. ` : `${roomWhy()} `;
  toast(taken + (v.up > 0 ? `${upWords(v)} to clear the chassis.` : v.parts.length ? 'The model’s own wheels still stand where the tyres go.' : 'Nothing touches the chassis now.'), v.up > 0 ? 'bad' : undefined);
}

function clearFix(p: ClearanceHit) {
  if (p.kind === 'tyre') return `<button class="btn sm" data-act="clear-arch" data-v="${p.pair}">Cut the ${p.pair} arches round the tyres</button>`;
  if (p.kind === 'guide') return '<button class="btn sm" data-act="clear-guide">Cut room for the guide</button>';
  return '';
}
const HIT_WORDS: Record<ClearanceHit['kind'], string> = {
  tyre: 'In the way of the tyre.',
  guide: 'In the room the guide swings in.',
  chassis: 'Touching the chassis.',
  wheels: 'Wheels that are part of the model, where your tyres go. Take them out with Repair › Parts.',
};

function panelClearance(editing?: Step<GuideCutParams>) {

  const c = project!.chassis,
    u = project!.units;
  // A Guide room step opened from the list: what it does, and the way back.
  if (editing?.type === 'guidecut')
    return `${head('Guide room', `This step cuts a round notch for the guide, ${fmtLen(editing.params.r, u, 1)} round, under the nose.`)}
      <div class="note">To change it, set the guide room under Chassis › Clearance and cut room for the guide again: this step is updated.</div>
      <div class="row"><button class="btn ghost sm" data-act="stop-edit">Done</button></div>`;
  if (editing?.type === 'makeroom')
    return `${head('Make room', 'This step takes the inside of the body away where the chassis needs it. The outside stays as it is.')}
      ${roomWhy() ? `<div class="note warn">${roomWhy()}</div>` : ''}${stepWarnings(editing)}
      <div class="note">It is made for the chassis as it stood then. When the chassis has moved, make room again under Chassis › Clearance: this step is updated.</div>
      <div class="row"><button class="btn ghost sm" data-act="stop-edit">Done</button></div>`;
  if (!c)
    return `${head('Clearance', 'Checks that the body clears the tyres, the guide and the chassis.')}<div class="note warn">Set up a chassis first.</div>
      <button class="btn sm" data-act="tool" data-v="chassis">${icon('ghost')}Chassis</button>`;
  const r = clearanceNow();
  const mesh = !!(c.stl && project!.chassisMesh);
  const rows = (r?.parts ?? [])
    .map((p) => {
      const fix = clearFix(p);
      return `<div class="pair"><div class="ph"><span class="dot bad"></span><b>${p.label}</b>${p.kind === 'wheels' ? '' : `<span class="lock">${fmtLen(p.depth, u, 2)} too close</span>`}</div>
        <span class="muted" style="font-size:11.5px">${HIT_WORDS[p.kind]}</span>${fix ? `<div class="row">${fix}</div>` : ''}</div>`;
    })
    .join('');
  const min = fmtLen(PRINT_WALLS[printOf().process].min, u, 2);
  const room = !r?.up
    ? ''
    : roomDone() && roomInfo()?.why
      ? `<div class="note warn">${roomWhy()}</div>`
      : roomDone()
      ? `<div class="note warn"><b>${upWords(r)}.</b><br>${roomWhy() || `What still touches is the outside of the body, or wall that is ${min} already.`} Raise it under Chassis › Move the chassis.</div>`
      : `<div class="row"><button class="btn primary sm" data-act="make-room">Make room</button></div>
        <div class="hint">Takes from the inside only: the outside stays as it is, and at least ${min} of wall is left. Without it the body must go up ${fmtLen(Math.ceil(r.up * 100 - 1e-6) / 100, u, 2)}.</div>`;
  const g = guideZone(c, groundZ());
  return `${head('Clearance', `Shows in red where the body comes closer than the gap to the ${mesh ? 'chassis file' : 'deck'}, the tyres or the guide.`)}
    ${S('room', 'Room', `${fmtLen(clearGap(), u)} gap · guide ${fmtLen(g.r, u, 1)}`, `<div class="g2"><span class="fx">Gap to keep${chField('gap', clearGap())}</span>
      <span class="fx">Guide room round${chField('guideRadius', g.r)}</span>
      <span class="fx">Guide room height${chField('guideHeight', g.top - groundZ())}</span></div>`)}
    ${!r ? (clear.error ? `<div class="note bad">${esc(clear.error)}</div>` : '<div class="note">Measuring the body against the chassis…</div>') : r.parts.length ? `${room}${rows}` : `<div class="note ok"><b>The body clears the chassis.</b><br>Tyres, guide and ${mesh ? 'chassis' : 'deck'} stay ${fmtLen(clearGap(), u)} or more away.</div>`}
    ${roomStep()?.enabled ? stepWarnings(roomStep()!) : ''}${r?.parts.length ? axleNote(lookup('arches')) : ''}
    <div class="hint">${mesh ? 'Checked against your chassis STL.' : 'No chassis STL: checked against the deck from your numbers. Load the STL under Chassis to check the motor, gears and magnet too.'}</div>
    ${about('<div class="hint">Where the posts meet the chassis is left out.</div>')}`;
}

// ------------------------------------------------------------ stretch and arches

// Steps that change the outside go before Hollow (after any hammering), so the
// wall is built behind them and earlier hammer blows still land where they were made.
// (an even Scale: by how much it grows the body, so the steps after it follow; a scale
// along one axis only is left to them as it was)
const evenFactor = (type: string, p: unknown) => (type === 'scale' && !(p as { along?: unknown }).along ? Number((p as { factor?: number }).factor) || 1 : 1);
function addBeforeHollow(type: string, params: ParamsOf) {
  const editing = project!.steps.find((s) => s.id === ui.editStep && s.type === type);
  commit((): StepParams | void => {
    if (editing) {
      const ratio = evenFactor(type, params) / evenFactor(type, editing.params);
      const at = project!.steps.indexOf(editing);
      editing.params = params as StepParams;
      project!.steps = scaleStepsAfter(project!.steps, at + 1, ratio);
      scaleWindows(ratio);
      return editing.params;
    }
    const step = { id: newId(), type, enabled: true, params: params as StepParams };
    const at = project!.steps.findIndex((s) => (s.type === 'hollow' || s.type === 'windows' || s.type === 'lamps') && s.enabled);
    if (at < 0) project!.steps.push(step);
    else {
      project!.steps.splice(at, 0, step);
      project!.steps = scaleStepsAfter(project!.steps, at + 1, evenFactor(type, params));
    }
    scaleWindows(evenFactor(type, params));
    ui.editStep = step.id;
  });
}

// The part of the body between the arches, where stretching happens.
function stretchZone(a: Arches) {
  const [f, r] = a.arches as [Arch, Arch];
  return { from: round(f.x + f.width / 2, 3), to: round(r.x - r.width / 2, 3) };
}

// A widening: the whole body, the middle, or the wings round the arches (which need the arches).
function widenParams(amount: number, widen: StretchUi['widen'], a: Arches | null | undefined) {
  if (widen === 'wings' && a?.arches.length) return { axis: 'y', amount, widen, arches: a.arches.map((r) => ({ x: round(r.x, 3), width: round(r.width, 3), top: round(r.top, 3) })) };
  return { axis: 'y', amount, widen: widen === 'wings' ? 'whole' : widen };
}

// Fit to my chassis: the changes that put the arches over the axles and the
// tyres inside the body, each shown before it is made. The wheelbase is
// stretched between the arches (where the body is plainest) or the whole body
// is scaled; tyres that stick out are covered by widening; the chassis is
// then lined up with the front arch. One Undo takes it all back.
function fitPlan() {
  const c = project!.chassis,
    a = lookup('arches');
  if (!c || !a || a.arches.length !== 2) return null;
  ui.fit ??= { wb: 'stretch', widen: 'wings' };
  const o = ui.fit,
    r = fitReport(c, a, tyresNow()),
    b = result!.stats.bounds;
  const off = r.wheelbaseOff ?? 0;
  const k = o.wb === 'scale' && Math.abs(off) > 0.05 ? c.wheelbase / r.bodyWheelbase! : 1;
  const steps: { type: string; params: ParamsOf }[] = [];
  if (Math.abs(off) > 0.05 && o.wb === 'stretch') steps.push({ type: 'stretch', params: { axis: 'x', amount: round(-off, 3), ...stretchZone(a), where: stretchOptions().where } });
  if (k !== 1) steps.push({ type: 'scale', params: { factor: round(k, 5) } });
  // The tyres against the body at its new size (scaling makes the body wider or narrower too).
  const stick = Math.max(0, ...(['front', 'rear'] as const).map((key) => (r[key].stickOut == null ? 0 : r[key].outer - (r[key].outer - r[key].stickOut) * k)));
  const widen = stick > 0.05 && o.widen !== 'leave' ? round(stick * 2 + 0.2, 2) : 0;
  // (the arches where the steps before put them: a stretch moves the rear one, past its zone, by its amount)
  const stretched = Math.abs(off) > 0.05 && o.wb === 'stretch';
  const archesNow = k === 1 ? (stretched ? { ...a, arches: a.arches.map((x, i) => (i === 1 ? { ...x, x: x.x - off } : x)) } : a) : { ...a, arches: a.arches.map((x) => ({ ...x, x: x.x * k, width: x.width * k, top: x.top * k })) };
  if (widen) steps.push({ type: 'stretch', params: widenParams(widen, o.widen as StretchUi['widen'], archesNow) });
  const frontX = round(a.arches[0]!.x * k, 2);
  return { r, off, k, stick, widen, steps, frontX, moveChassis: Math.abs(frontX - c.frontX) > 0.05, length: b.size[0], size: b.size };
}

function fitSection() {
  const p = fitPlan(),
    u = project!.units;
  if (!p) return '';
  const o = ui.fit!;
  const pct = (v: number) => `${v >= 0 ? '+' : '−'}${Math.abs(v * 100).toFixed(1)}%`;
  const wb = Math.abs(p.off) > 0.05
    ? `<div class="f">The wheelbase<div class="hint">The arches are ${fmtLen(p.r.bodyWheelbase!, u)} apart, the chassis ${fmtLen(project!.chassis!.wheelbase, u)}: ${fmtLen(Math.abs(p.off), u)} ${p.off > 0 ? 'too long' : 'too short'}.</div>
      <span class="seg"><button data-act="fit-wb" data-v="stretch" class="${o.wb === 'stretch' ? 'on' : ''}">Stretch between the arches</button><button data-act="fit-wb" data-v="scale" class="${o.wb === 'scale' ? 'on' : ''}">Scale the whole body</button><button data-act="fit-wb" data-v="leave" class="${o.wb === 'leave' ? 'on' : ''}">Leave it</button></span>
      <div class="hint">${o.wb === 'stretch' ? `The body gets ${fmtLen(Math.abs(p.off), u)} ${p.off > 0 ? 'shorter' : 'longer'} between the arches (${pct(-p.off / p.length)} of its length); its width, height and the arches stay as they are.` : o.wb === 'scale' ? `Every size changes by ${pct(p.k - 1)}: ${fmtLen(p.size[0] * p.k, u)} long, ${fmtLen(p.size[1] * p.k, u)} wide, ${fmtLen(p.size[2] * p.k, u)} high. The car keeps its proportions, but its scale is no longer exactly what it was.` : 'The arches stay where they are, off the axles.'}</div></div>`
    : `<div class="hint">The arches are ${fmtLen(p.r.bodyWheelbase!, u)} apart: the chassis's wheelbase.</div>`;
  const wd = p.stick > 0.05
    ? `<div class="f">The width<div class="hint">The tyres stick out ${fmtLen(p.stick, u)} on each side${o.wb === 'scale' && p.k !== 1 ? ' at the new size' : ''}.</div>
      <span class="seg"><button data-act="fit-widen" data-v="wings" class="${o.widen === 'wings' ? 'on' : ''}">Widen the wings</button><button data-act="fit-widen" data-v="whole" class="${o.widen === 'whole' ? 'on' : ''}">The whole body</button><button data-act="fit-widen" data-v="middle" class="${o.widen === 'middle' ? 'on' : ''}">The middle</button><button data-act="fit-widen" data-v="leave" class="${o.widen === 'leave' ? 'on' : ''}">Leave it</button></span>
      <div class="hint">${o.widen === 'leave' ? 'The tyres stay sticking out.' : `${fmtLen(p.widen, u)} wider (${pct(p.widen / (p.size[1] * p.k))}): ${o.widen === 'wings' ? 'the wings round the arches come out as flares; the cabin stays.' : o.widen === 'middle' ? 'a strip down the middle; the sides keep their shape.' : 'everything by the same share.'}`}</div></div>`
    : `<div class="hint">${p.r.measured ? 'The tyres stay inside the body.' : clear.error ? 'The tyres are not measured.' : 'Measuring the tyres against the body…'}</div>`;
  const line = p.moveChassis ? `<div class="hint">Then the chassis is lined up with the front arch (front axle at ${fmtLen(p.frontX, u, 1)}).</div>` : '';
  return S('fit', 'Fit to my chassis', p.steps.length || p.moveChassis ? `${p.steps.length} change${p.steps.length === 1 ? '' : 's'}` : 'fits', `${wb}${wd}${line}
    <div class="row"><button class="btn primary sm" data-act="fit-chassis"${p.r.measured && (p.steps.length || p.moveChassis) ? '' : ' disabled'}>Fit</button></div>`, { open: true });
}

function stretchOptions() {
  ui.stretch ??= { length: 0, width: 0, where: 'plain', widen: 'whole' };
  const editing = project!.steps.find((s) => s.id === ui.editStep && s.type === 'stretch') as Step<StretchParams> | undefined;
  if (editing && ui.stretchFor !== editing.id) {
    ui.stretchFor = editing.id;
    if (editing.params.axis === 'x') (ui.stretch.length = editing.params.amount), (ui.stretch.where = editing.params.where ?? 'even');
    else (ui.stretch.width = editing.params.amount), (ui.stretch.widen = editing.params.widen ?? 'whole');
  }
  if (!editing) ui.stretchFor = null;
  return ui.stretch;
}

function panelStretch(editing?: Step<StretchParams>) {
  const o = stretchOptions(),
    u = project!.units,
    b = result!.stats.bounds;
  const a = lookups.arches.token === buildToken ? lookups.arches.value : lookup('arches');
  const hasChassis = !!project!.chassis;
  const showX = !editing || editing.params.axis === 'x',
    showY = !editing || editing.params.axis === 'y';
  const by = (v: number) => (v ? `${v > 0 ? '+' : '−'}${fmtLen(Math.abs(v), u)}` : 'as it is');
  return `${head(editing ? 'Change stretch' : 'Stretch', 'Lengthen or shorten the body between the wheel arches, or make it wider.')}
    ${!editing && hasChassis ? fitSection() : ''}
    ${showX ? S('length', 'Between the arches', by(o.length), `<div class="f">Between the arches${a?.arches.length === 2 ? `<div class="hint">The arches are ${fmtLen(a.arches[1].x - a.arches[0].x, u)} apart.</div>` : '<div class="note warn" style="font-weight:400">Anvil needs to find both wheel arches to stretch between them.</div>'}
      <div class="row">Make it ${numField('st-length', round(toUnits(o.length, u), 3), u)} longer${hasChassis && !editing ? '<button class="btn sm ghost" data-act="stretch-fill" data-v="x">Match the chassis</button>' : ''}</div>
      <div class="hint">Use a minus number to shorten.</div>
      <div class="f">Where<span class="seg"><button data-act="stretch-where" data-v="plain" class="${o.where === 'plain' ? 'on' : ''}" title="The length goes in where the body is plainest, so pillars, door edges and badges keep their shape">Where it is plainest</button><button data-act="stretch-where" data-v="even" class="${o.where === 'even' ? 'on' : ''}" title="Everything between the arches gets longer by the same share, as in Anvil 1">Evenly</button></span></div>
      <div class="hint">${o.where === 'plain' ? 'Plainest: the length goes into the plain panels (a door, a sill), and pillars, door edges, windows ends and badges keep their shape as far as it can.' : 'Evenly: doors and windows in between get a little longer or shorter.'}</div></div>`) : ''}
    ${showY ? S('width', 'Across the car', by(o.width), `<div class="f">Across the car<div class="hint">The body is ${fmtLen(b.size[1], u)} wide.</div>
      <div class="row">Make it ${numField('st-width', round(toUnits(o.width, u), 3), u)} wider${hasChassis && !editing ? '<button class="btn sm ghost" data-act="stretch-fill" data-v="y">Fit the tyres</button>' : ''}</div>
      <div class="f">What gets wider<span class="seg"><button data-act="stretch-widen" data-v="whole" class="${o.widen === 'whole' ? 'on' : ''}">The whole body</button><button data-act="stretch-widen" data-v="middle" class="${o.widen === 'middle' ? 'on' : ''}">The middle</button><button data-act="stretch-widen" data-v="wings" class="${o.widen === 'wings' ? 'on' : ''}"${a?.arches.length ? '' : ' disabled title="Anvil needs to find the wheel arches"'}>The wings</button></span></div>
      <div class="hint">${o.widen === 'whole' ? 'The whole body: everything gets wider by the same share.' : o.widen === 'middle' ? 'The middle: a strip down the centre line takes it all, so the sides, wings, arches and windows keep their shape; the roof and bonnet get a wider middle.' : 'The wings: only the wings round the arches come out, as flares; the cabin, roof and doors stay as they are.'}</div></div>`, { open: true }) : ''}
    <div class="row">${showX ? `<button class="btn primary sm" data-act="stretch-apply" data-v="x"${a?.arches.length === 2 ? '' : ' disabled'}>${editing ? 'Update step' : 'Stretch'}</button>` : ''}${showY ? `<button class="btn ${showX ? '' : 'primary '}sm" data-act="stretch-apply" data-v="y">${editing ? 'Update step' : 'Widen'}</button>` : ''}${editing ? '<button class="btn ghost sm" data-act="stop-edit">Done</button>' : ''}</div>
    ${about('<div class="hint">The arches keep their shape: they only move.</div>')}`;
}

function archOptions() {
  const L = result!.stats.bounds.size[0];
  ui.archOpts ??= { front: true, rear: true, gap: round(Math.max(0.3, L * 0.006), 2), flare: round(L * 0.006, 2), head: round(L * 0.04, 1) };
  return ui.archOpts!;
}

// The circle an arch is cut to: round the tyre, plus the gap.
function archCircle(key: 'front' | 'rear', gap: number) {
  const c = project!.chassis!;
  const t = c[key];
  const x = key === 'front' ? c.frontX : c.frontX + c.wheelbase;
  return { x: round(x, 3), z: round(groundZ() + t.diameter / 2, 3), r: round(t.diameter / 2 + gap, 3) };
}

function panelArches(editing?: Step<{ which?: string[] }>) {
  const u = project!.units;
  if (!project!.chassis)
    return `${head('Wheel arches', 'Cut and flare the arches round the tyres of your chassis.')}<div class="note warn">Set up a chassis first: the arches are cut round its tyres.</div>
      <button class="btn sm" data-act="tool" data-v="chassis">${icon('ghost')}Chassis</button>`;
  const o = archOptions();
  if (editing)
    return `${head('Wheel arches', `This step cuts the ${editing.params.which?.join(' and ') ?? ''} arch${editing.params.which?.length! > 1 ? 'es' : ''} round the tyres.`)}
      <div class="note">To cut differently, remove this step and cut again.</div><button class="btn ghost sm" data-act="stop-edit">Done</button>`;
  const pick = (k: 'front' | 'rear', n: string) => `<label class="chk"><input type="checkbox" data-act="arch-pick" data-v="${k}" ${o[k] ? 'checked' : ''}>${n}</label>`;
  return `${head('Wheel arches', 'Cut the arches round your tyres, or flare them out with the hammer.')}
    ${S('which', 'Arches', (['front', 'rear'] as const).filter((k) => o[k]).join(' and ') || 'none', `<div class="row">${pick('front', 'Front')}${pick('rear', 'Rear')}</div>`)}
    ${S('cut', 'Cut round the tyres', `${fmtLen(o.gap, u)} gap`, `<div class="f">Cut round the tyres<div class="row">Gap round the tyre ${numField('ar-gap', round(toUnits(o.gap, u), 3), u)}</div>
      <div class="hint">Removes the body inside a circle round each tyre, on both sides.</div></div>`, { open: true })}
    ${S('flare', 'Flare out', `${fmtLen(o.flare, u)} out`, `<div class="f">Flare out<div class="g2"><span class="fx">How far out${numField('ar-flare', round(toUnits(o.flare, u), 3), u)}</span><span class="fx">Hammer head${numField('ar-head', round(toUnits(o.head, u), 2), u)}</span></div>
      <div class="hint">Hammers evenly along the arch edge from behind, on both sides.</div></div>`, { open: true })}
    <div class="row"><button class="btn primary sm" data-act="arch-cut">${icon('arch')}Cut arches</button><button class="btn sm" data-act="arch-flare">${icon('hammer')}Flare arches</button></div>
    ${about('<div class="hint"><b>Cut arches.</b> Only makes the arches bigger, never smaller.</div>', '<div class="hint"><b>Flare arches.</b> The blows go into the Hammer step, so you can take them back there.</div>')}`;
}

// Arch extensions (Anvil 2.0): new arches that follow the model's own arch edges,
// joined to the body and opened up behind. One step, before the posts.
type FlareArch = { name: 'front' | 'rear'; on: boolean; x: number; width: number; top: number; out: number; band: number; cover?: number; outLeft?: number; slide?: number; lift?: number; tyreX?: number; tyreZ?: number; tyreR?: number };
type FlareParams = { style: 'bubble' | 'tarmac' | 'rivet' | 'blister' | 'box'; design: FlareStyle; clear: boolean; flange?: number; flangeThick?: number; rivets?: boolean; rivetGap?: number; foot: number; shoulder: number; thick: number; open: boolean; arches: FlareArch[] };
// The designs, drawn after photos of the real cars. Sizes in millimetres on a real car 3,980 long (an Escort), front and rear; about right, not measured on one.
const FLARE_LENGTH = 3980;
const FLARE_DESIGNS: Record<FlareStyle, { name: string; hint: string; out: [number, number]; band: [number, number]; foot: number; shoulder: number }> = {
  bubble: { name: 'Escort Mk1 bubble', hint: 'A full, round swell out of the wing, fullest over the wheel.', out: [60, 70], band: [150, 180], foot: 34, shoulder: 50 },
  forest: { name: 'Escort Mk2 forest', hint: 'A slim, even band round the opening.', out: [40, 55], band: [72, 95], foot: 30, shoulder: 50 },
  tarmac: { name: 'Escort Mk2 tarmac', hint: 'A wider band for wide tyres, wider still at the rear.', out: [65, 100], band: [88, 138], foot: 30, shoulder: 50 },
  rivet: { name: 'Riveted', hint: 'Bolt-on over-fenders with a flat edge and a row of rivets.', out: [55, 80], band: [115, 135], foot: 70, shoulder: 50 },
  rsr: { name: 'Porsche RSR', hint: 'Long, soft swells, much wider at the rear.', out: [50, 110], band: [170, 260], foot: 40, shoulder: 10 },
  blister: { name: 'Blister', hint: 'A flat face with a crease over the wheel, part of the wing.', out: [38, 45], band: [130, 145], foot: 60, shoulder: 50 },
  box: { name: 'Group 5 box', hint: 'Square, flat-sided and very wide.', out: [90, 115], band: [70, 85], foot: 80, shoulder: 50 },
};
const flareSizes = (d: FlareStyle, L: number) => (['front', 'rear'] as const).map((_, i) => ({ out: round((FLARE_DESIGNS[d].out[i] * L) / FLARE_LENGTH, 2), band: round((FLARE_DESIGNS[d].band[i] * L) / FLARE_LENGTH, 2) }));
const flareStep = () => project!.steps.find((s) => s.type === 'archflare' && s.enabled) as unknown as Step<FlareParams> | undefined;
function flareOptions(): FlareUi {
  const step = (project!.steps.find((s) => s.id === ui.editStep && s.type === 'archflare') as unknown as Step<FlareParams> | undefined) ?? flareStep();
  if (ui.flareOpts && ui.flareOpts.stepId === (step?.id ?? null)) return ui.flareOpts;
  if (step) {
    const p = step.params;
    const of = (k: string): FlareSet => {
      const a = p.arches.find((f) => f.name === k);
      return { on: a?.on ?? false, cover: a?.cover ?? null, out: a?.out ?? 2, band: a?.band ?? 4, left: a?.outLeft ?? a?.out ?? 2, slide: a?.slide ?? 0, lift: a?.lift ?? 0 };
    };
    ui.flareOpts = { stepId: step.id, style: p.design ?? 'tarmac', front: of('front'), rear: of('rear'), foot: Math.round((p.foot ?? 0.33) * 100), shoulder: Math.round((p.shoulder ?? 0.5) * 100), thick: p.thick, apart: p.arches.some((f) => f.outLeft != null), open: p.open, clear: p.clear ?? false, tyres: p.arches.some((f) => f.tyreR != null) };
  } else {
    const [f, q] = flareSizes('tarmac', result!.stats.bounds.size[0]).map((z) => ({ ...z, on: true, cover: null, left: z.out, slide: 0, lift: 0 }));
    ui.flareOpts = { stepId: null, style: 'tarmac', front: f, rear: q, foot: FLARE_DESIGNS.tarmac.foot, shoulder: FLARE_DESIGNS.tarmac.shoulder, thick: round(hollowWall() ?? 1, 2), apart: false, open: true, clear: true, tyres: false };
  }
  return ui.flareOpts;
}
// How far an arch must stand out to cover its tyre, from the panel as it was before the step.
function coverTyres(k: 'front' | 'rear') {
  const c = project!.chassis, a = lookup('arches');
  if (!c || !a) return null;
  const made = (result!.results.find((r) => r.id === flareStep()?.id)?.info as { made?: { name: string; panel: number }[] } | undefined)?.made?.filter((m) => m.name === k);
  const panel = made?.length ? Math.min(...made.map((m) => m.panel)) : frontRear(a)[k === 'front' ? 0 : 1]?.halfWidth;
  return panel == null ? null : round(fitReport(c, a)[k].outer - panel + 0.3, 2);
}
function applyFlare() {
  const o = flareOptions(), step = project!.steps.find((s) => s.id === o.stepId) as unknown as Step<FlareParams> | undefined;
  const a = lookup('arches');
  let found = step?.params.arches.map(({ name, x, width, top }) => ({ name, x, width, top }));
  if (!found) {
    if (!a) return;
    const pair = frontRear(a);
    found = (['front', 'rear'] as const).flatMap((name, i) => (pair[i] ? [{ name, x: round(pair[i].x, 3), width: round(pair[i].width, 3), top: round(pair[i].top, 3) }] : []));
  }
  const arches: FlareArch[] = found.map((f) => {
    const c = o.tyres && project!.chassis ? archCircle(f.name, archOptions().gap) : null;
    const q = o[f.name];
    return { ...f, on: q.on, out: round(Math.max(0.2, q.out), 3), band: round(Math.max(0.5, q.band), 3), ...(q.cover != null ? { cover: round(q.cover, 3) } : o.apart ? { outLeft: round(Math.max(0.2, q.left), 3) } : {}), ...(q.slide ? { slide: round(q.slide, 3) } : {}), ...(q.lift ? { lift: round(q.lift, 3) } : {}), ...(c ? { tyreX: c.x, tyreZ: c.z, tyreR: c.r } : {}) };
  });
  if (!arches.some((f) => f.on)) return toast('Tick the front or the rear arches.', 'bad');
  const real = result!.stats.bounds.size[0] / FLARE_LENGTH;
  const params: FlareParams = { style: o.style === 'rsr' ? 'bubble' : o.style === 'forest' ? 'tarmac' : o.style, design: o.style, clear: o.clear, ...(o.style === 'rivet' ? { flange: round(22 * real, 3), flangeThick: 0.5, rivets: true, rivetGap: round(75 * real, 3) } : {}), foot: o.foot / 100, shoulder: o.shoulder / 100, thick: round(o.thick, 3), open: o.open, arches };
  commit((): StepParams | void => {
    if (step) return (step.params = params) as unknown as StepParams;
    const made = { id: newId(), type: 'archflare', enabled: true, params } as unknown as Step;
    const at = project!.steps.findIndex((s) => ['posts', 'mounts', 'interior'].includes(s.type));
    if (at < 0) project!.steps.push(made);
    else project!.steps.splice(at, 0, made);
    o.stepId = made.id;
  });
}
function panelArchFlare(editing?: Step<FlareParams>) {
  const u = project!.units, o = flareOptions(), step = editing ?? flareStep();
  const a = lookup('arches');
  const top = head('Arch extensions', 'New arches that follow the model’s own, joined to the body.') + axleNote(a);
  if (!step && !a) return `${top}<div class="note">Looking for the wheel arches…</div>`;
  if (!step && !a!.arches.length) return `${top}<div class="note warn">Anvil found no wheel arches on this body. Cut them round your tyres first.</div><button class="btn sm" data-act="tool" data-v="arches">${icon('arch')}Wheel arches</button>`;
  const has = (k: 'front' | 'rear') => (step ? step.params.arches.some((f) => f.name === k) : !!frontRear(a!)[k === 'front' ? 0 : 1]);
  const run = step && result!.results.find((r) => r.id === step.id);
  const n = (f: string, v: number) => numField(f, round(toUnits(v, u), 3), u);
  const flag = (k: 'apart' | 'open' | 'clear' | 'tyres', name: string) => `<label class="chk"><input type="checkbox" data-act="flare-flag" data-v="${k}" ${o[k] ? 'checked' : ''}>${name}</label>`;
  const slider = (k: 'foot' | 'shoulder', name: string, lo: string, hi: string, hint: string) => `<div class="f">${name}<div class="row"><small>${lo}</small><input type="range" data-field="fl-${k}" aria-label="${name}" min="0" max="100" step="5" value="${o[k]}"><small>${hi}</small></div><div class="hint">${hint}</div></div>`;
  const pair = (k: 'front' | 'rear', name: string) => {
    if (!has(k)) return '';
    const q = o[k];
    // Covering the tyres: the engine works out how far, from the wing itself.
    const made = q.cover != null && (run?.info as { made?: { name: string; out?: number }[] } | undefined)?.made?.filter((m) => m.name === k && m.out != null);
    if (made && made.length) q.out = q.left = round(Math.max(...made.map((m) => m.out!)), 2);
    return S(k, name, q.on ? `${q.cover != null ? 'covers your tyres' : `${fmtLen(q.out, u)} out`} · ${fmtLen(q.band, u)} tall` : 'off', `<label class="chk"><input type="checkbox" data-act="flare-pick" data-v="${k}" ${q.on ? 'checked' : ''}>Make the ${k} arches</label>
      ${q.on ? `<div class="g2"><span class="fx">${o.apart ? 'Out, right' : 'How far out'}${n(`fl-${k}-out`, q.out)}</span>${o.apart ? `<span class="fx">Out, left${n(`fl-${k}-left`, q.left)}</span>` : ''}<span class="fx">Height of the band${n(`fl-${k}-band`, q.band)}</span></div>
      ${q.cover != null ? '<div class="hint">As far out as your tyres need. Type a number to set it yourself.</div>' : ''}
      <div class="g2"><span class="fx">Move back (− forward)${n(`fl-${k}-slide`, q.slide)}</span><span class="fx">Move up (− down)${n(`fl-${k}-lift`, q.lift)}</span></div>` : ''}`, { open: true });
  };
  return `${top}
    ${(run?.info?.warnings ?? []).map((w) => `<div class="note warn">${esc(w)}</div>`).join('')}
    ${run?.state === 'error' ? `<div class="note bad">${esc(run.error)}</div>` : ''}
    ${S('style', 'Design', FLARE_DESIGNS[o.style].name, `<div class="f"><div class="row">${(Object.keys(FLARE_DESIGNS) as FlareStyle[]).map((k) => `<button class="btn sm${o.style === k ? '' : ' ghost'}" data-act="flare-style" data-v="${k}">${FLARE_DESIGNS[k].name}</button>`).join('')}</div>
      <div class="hint">${FLARE_DESIGNS[o.style].hint} Choosing a design fills in its sizes, scaled to your body. They are about right, not measured on a real car: change any of them.</div></div>`, { open: true })}
    ${pair('front', 'Front')}${pair('rear', 'Rear')}
    ${project!.chassis ? '<div class="row"><button class="btn sm ghost" data-act="flare-cover">Cover my tyres</button></div>' : '<div class="hint">With a chassis set up, Anvil can work out how far they must stand out to cover your tyres.</div>'}
    ${S('shape', 'Fine-tune', `feet ${o.foot}% · shoulder ${o.shoulder}%`, `${slider('foot', 'Feet', 'faded', 'full', 'How much of the arch is left at the bottom of the body.')}${slider('shoulder', 'Shoulder', 'soft', 'crease', 'How the arch leaves the wing.')}
      <span class="fx">Thickness${n('fl-thick', o.thick)}</span>${flag('apart', 'Left and right each their own')}${flag('clear', 'Take old flares off first')}${flag('open', 'Open the arch up behind it')}${project!.chassis ? flag('tyres', 'Make the opening clear my tyres') : ''}`, { open: true })}
    <div class="row"><button class="btn primary sm" data-act="flare-apply">${icon('arch')}${step ? 'Update arches' : 'Make the arches'}</button>${editing ? '<button class="btn ghost sm" data-act="stop-edit">Done</button>' : ''}</div>
    ${about('<div class="hint">The body must be one closed solid: use it after Hollow.</div>', '<div class="hint">Left and right get the same arch where the model is the same on both sides.</div>')}`;
}

// ------------------------------------------------------------ posts

// One Posts step, at the end: posts are placed on the finished body and hang
// from its wall, so they come after Hollow and everything that moves the outside.
function postsStep() {
  return (project!.steps.find((s) => s.type === 'posts' && s.enabled) ?? null) as Step<PostsParams & { type: PostType & { id?: string | null } }> | null;
}

const postLib: { list: (LibraryPostType & { id: string })[] | null; busy: boolean; error: string | null } = { list: null, busy: false, error: null };
function postLibrary() {
  if (postLib.list || postLib.busy || postLib.error) return postLib.list ?? [];
  postLib.busy = true;
  library()
    .then((db) => (postLib.list = listPostTypes(db)))
    .catch((e: Error) => (postLib.error = e.message))
    .finally(() => {
      postLib.busy = false;
      if (['posts', 'posteditor'].includes(ui.panel)) renderPanel();
    });
  return [];
}
// Ready-made types first, then your own from the library.
function postTypes(): PostChoice[] {
  return [...Object.entries(POST_TYPES).map(([id, t]) => ({ id, ...t, builtin: true })), ...(postLibrary() as PostChoice[])];
}
const postTypeById = (id: string): PostChoice => postTypes().find((t) => t.id === id) ?? { id: 'screw', ...POST_TYPES.screw, builtin: true };
const typeSizes = (t: PostChoice | PostDraft) => ({ id: t.id, name: t.name, kind: t.kind, outer: t.outer, hole: t.hole, depth: t.depth, fillet: t.fillet });

function postOptions() {
  ui.posts ??= { type: 'screw', fixed: false, length: round(result!.stats.bounds.size[2] * 0.6, 0), float: 0.3, base: null };
  const s = postsStep();
  if (s && ui.postsFor !== s.id) {
    ui.postsFor = s.id;
    Object.assign(ui.posts, { type: s.params.type?.id ?? ui.posts.type, fixed: s.params.length! > 0, base: s.params.base, keep: s.params.keep ?? 0.4, gussets: s.params.gussets ?? 0 });
    if (s.params.length! > 0) ui.posts.length = s.params.length!;
  }
  return ui.posts;
}

// Height of the bottom of the posts: on the chassis deck plus a small gap,
// or typed in when there is no chassis.
function postBase() {
  const o = postOptions(),
    c = project!.chassis;
  if (c) return round(groundZ() + c.deck + o.float, 3);
  return round(o.base ?? bodyBottom() + result!.stats.bounds.size[2] * 0.15, 3);
}

function postParams(posts: PostSpot[]) {
  const o = postOptions();
  return { posts, type: typeSizes(postTypeById(o.type)), base: postBase(), length: o.fixed ? o.length : 0, keep: o.keep ?? 0.4, gussets: o.gussets ?? 0 };
}

function setPosts(posts: PostSpot[]) {
  commit(() => putPosts(posts));
}
// The posts step with these posts (inside a commit).
function putPosts(posts: PostSpot[]) {
  const step = postsStep();
  if (!posts.length && step) project!.steps = project!.steps.filter((s: Step<object>) => s !== step);
  else if (step) step.params = postParams(posts);
  else if (posts.length) project!.steps.push({ id: newId(), type: 'posts', enabled: true, params: postParams(posts) });
}
const currentPosts = () => postsStep()?.params.posts ?? [];
// After a setting changed: rebuild the posts that are there with it.
const refreshPosts = () => (postsStep() ? setPosts(currentPosts()) : renderPanel());

function placePost(hit: PickHit) {
  const t = postTypeById(postOptions().type);
  let [x, y] = [round(hit.point.x, 2), round(hit.point.y, 2)];
  if (Math.abs(y) < t.outer * 0.6) y = 0; // on the centre line
  const add = [{ x, y }];
  if (project!.mirror && y !== 0) add.push({ x, y: -y });
  const near = (p: PostSpot, q: PostSpot) => Math.hypot(p.x - q.x, p.y - q.y) < t.outer;
  const posts = currentPosts();
  if (add.some((p) => posts.some((q) => near(p, q)))) return toast('There is already a post there.', 'bad');
  // A chassis from Frame gets a body mount under the new post (or pair), and is built again with it.
  const c = project!.chassis;
  if (c?.frame && (y === 0 || project!.mirror)) {
    const spot: ChassisPostSpot = { along: round(x - c.frontX, 2), side: round(Math.abs(y), 2) };
    return commit(() => {
      project!.chassis = { ...c, posts: [...(c.posts ?? []), spot] };
      putPosts([...posts, ...add]);
    });
  }
  if (c?.frame && y !== 0) toast("Frame's body mounts off the centre line come in pairs: turn Mirror on to give this post a mount.");
  setPosts([...posts, ...add]);
}

// The chassis's own post spots, as blue marks at the bottom of the posts.
let postMarksShown = false;
function drawPostMarks(show: boolean) {
  const c = project?.chassis as BodyChassis | null | undefined;
  if (!show || !c?.posts?.length) {
    if (postMarksShown) viewport.clearOverlay();
    postMarksShown = false;
    return;
  }
  viewport.clearOverlay();
  const z = postBase();
  for (const p of chassisSpots()) viewport.marker({ x: p.x, y: p.y, z }, 0x3b9cff);
  postMarksShown = true;
}
// Where the body's posts go on this chassis: the spots kept with it (from the
// front axle), then the middle of each body mount screwed to its STL.
// base: where the post's bottom goes, on the top of its mount (with the gap
// above it), when the chassis says how high its mount is.
type ChassisSpot = { x: number; y: number; base?: number };
function chassisSpots(): ChassisSpot[] {
  const c = project!.chassis as BodyChassis | null;
  if (!c) return [];
  const gap = postOptions().float;
  const spots = (c.posts ?? []).flatMap((p) => {
    const x = round(c.frontX + p.along, 2);
    const base = p.top != null ? { base: round(groundZ() + p.top + gap, 3) } : {};
    return p.side > 0.01 ? [{ x, y: p.side, ...base }, { x, y: -p.side, ...base }] : [{ x, y: 0, ...base }];
  });
  return [...spots, ...mountSpots(c, gap).filter((m) => !spots.some((s) => Math.hypot(s.x - m.x, s.y - m.y) < 1))];
}

// "12.0 mm behind the front axle", or "7.1 mm ahead of" it for a spot in front.
const aheadBehind = (d: number, from: string) => `${fmtLen(Math.abs(d), project!.units, 1)} ${d < -0.05 ? 'ahead of' : 'behind'} the ${from}`;

// The middle of each body mount screwed to the chassis STL, at its top.
function mountSpots(c: Chassis, gap: number): ChassisSpot[] {
  if (!chassisBase()) return [];
  const at = stlToCar(c);
  return (c.parts ?? []).flatMap((p) => {
    const m = p.on !== false && p.mount && p.fit ? chassisPartMesh(p)?.turned : null;
    if (!m) return [];
    const b = bounds(placePart(m, p.fit!).positions);
    const [x, y, z] = at((b.min[0] + b.max[0]) / 2, (b.min[1] + b.max[1]) / 2, b.max[2]);
    return [{ x: round(x, 2), y: Math.abs(y) < 0.3 ? 0 : round(y, 2), base: round(z + gap, 3) }];
  });
}

// The body's posts as spots on this chassis: from the front axle, a pair once,
// with the height of the mount each meets.
function spotsOfPosts(c: Chassis): ChassisPostSpot[] {
  const gap = postOptions().float;
  const seen = new Map<string, ChassisPostSpot>();
  for (const p of currentPosts()) {
    const s: ChassisPostSpot = { along: round(p.x - c.frontX, 2), side: round(Math.abs(p.y), 2) };
    if (p.base != null) s.top = round(p.base - gap - groundZ(), 3);
    seen.set(`${s.along}|${s.side}`, s);
  }
  return [...seen.values()];
}

// The chassis's own post spot (one of c.posts) this post stands on, or -1.
function savedSpotOf(c: Chassis, p: PostSpot) {
  return (c.posts ?? []).findIndex((s) => Math.abs(c.frontX + s.along - p.x) < 0.05 && Math.abs(Math.abs(p.y) - s.side) < 0.05);
}

// The spot a post was made on (or moved a little from): within reach, nearest first.
function spotOf(p: PostSpot, spots: ChassisSpot[], reach: number) {
  let best = -1;
  spots.forEach((s, i) => {
    const d = Math.hypot(s.x - p.x, s.y - p.y);
    if (d < reach && (best < 0 || d < Math.hypot(spots[best]!.x - p.x, spots[best]!.y - p.y))) best = i;
  });
  return best;
}

// Posts near a chassis spot (within 10 mm) but not on it: [post index, spot].
// Each spot is taken once, by the post nearest it.
function offMounts() {
  const spots = chassisSpots(),
    posts = currentPosts();
  const out: [number, ChassisSpot][] = [];
  const taken = new Set<number>();
  const d = (p: PostSpot, s: { x: number; y: number }) => Math.hypot(p.x - s.x, p.y - s.y);
  spots.forEach((s, i) => {
    if (posts.some((p) => d(p, s) < 0.05)) taken.add(i);
  });
  posts.forEach((p, n) => {
    if (spots.some((s) => d(p, s) < 0.05)) return;
    let best = -1;
    spots.forEach((s, i) => {
      if (!taken.has(i) && d(p, s) < 10 && (best < 0 || d(p, s) < d(p, spots[best]!))) best = i;
    });
    if (best >= 0) {
      taken.add(best);
      out.push([n, spots[best]!]);
    }
  });
  return out;
}

// A change to where the chassis sits. Posts on its spots move with them, so
// the posts on the body stay over the mounts on the chassis.
function moveChassis(change: (c: Chassis) => void) {
  const before = chassisSpots();
  const reach = postTypeById(postOptions().type).outer;
  let moved = 0;
  commit(() => {
    const c = structuredClone(project!.chassis!);
    change(c);
    project!.chassis = c;
    const step = postsStep();
    const after = chassisSpots();
    if (!step || !before.length || after.length !== before.length) return;
    const posts = (step.params.posts ?? []).map((p) => {
      const i = spotOf(p, before, reach);
      if (i < 0) return p;
      const [b, a] = [before[i]!, after[i]!];
      if (a.x === b.x && a.y === b.y && a.base === b.base) return p;
      moved++;
      // A post moved a little off its spot keeps that offset; it meets the mount's new top.
      const q: PostSpot = { ...p, x: round(p.x + a.x - b.x, 2), y: round(p.y + a.y - b.y, 2) };
      if (a.base != null) q.base = a.base;
      return q;
    });
    if (moved) step.params = postParams(posts);
  }, false);
  if (moved) rebuild();
}

/** The windows that are open in the body as built, each side for itself. */
function openWindowsNow(): { name: string; points: readonly Vec3[] }[] {
  const step = builtSteps.find((s) => s.enabled && s.type === 'windows');
  if (step) return glassOpenings(step.params as WindowsParams).openings;
  return holesNow().flatMap((w) => (w.sides === 'both' ? [w.outline!.points, w.outline!.points.map(mirrorPoint)] : [w.outline!.points]).map((points) => ({ name: w.name, points })));
}
/** Windows that are open without a Windows step, as far as Anvil has looked: holes in the model, or opened by Master Hollow. */
const holesNow = () => (winPanel.list()?.windows ?? []).filter((w) => w.outline && !w.shut && (w.hole || w.opened.length));
/** What is wrong with the posts, in words. */
const postsWrong = (step: Pick<Step<PostsParams>, 'id' | 'params'>) => postTroubles(step.params, result!.results.find((r) => r.id === step.id)?.info as { warnings?: string[]; stands?: PostStand[] } | undefined, openWindowsNow());

function panelPosts(editing?: Step<PostsParams & { type: PostType & { id?: string | null } }>) {
  const o = postOptions(),
    u = project!.units,
    c = project!.chassis;
  const step = editing ?? postsStep();
  const posts = step?.params.posts ?? [];
  const info = step && result!.results.find((r) => r.id === step.id);
  const t = postTypeById(o.type);
  const hollow = project!.steps.some((s) => s.type === 'hollow' && s.enabled);
  const placing = ui.pointer === 'post';
  const spots = chassisSpots();
  return `${head('Posts', 'Posts hang from the inside of the body down to the chassis.')}
    ${hollow ? '' : '<div class="hint">Posts hang from the inside of the wall. If the body is still solid or its walls are too thick, run Shell › Hollow first.</div>'}
    ${S('type', 'Post type', esc(t.name), `<div class="row"><select data-field="post-type">${postTypes()
      .map((x) => `<option value="${esc(x.id)}"${x.id === t.id ? ' selected' : ''}>${esc(x.name)}</option>`)
      .join('')}</select><button class="btn sm ghost" data-act="tool" data-v="posteditor">Edit</button></div>
      <div class="hint">${fmtLen(t.outer, u, 1)} round, ${t.kind === 'socket' ? 'socket' : 'hole'} ${fmtLen(t.hole, u, 1)}${t.kind === 'screw' ? `, ${fmtLen(t.depth, u, 1)} deep` : ''}</div>`)}
    ${S('length', 'Length', o.fixed ? `fixed ${fmtLen(o.length, u, 1)}` : 'automatic', `<span class="seg"><button data-act="post-fixed" data-v="0" class="${o.fixed ? '' : 'on'}">Automatic</button><button data-act="post-fixed" data-v="1" class="${o.fixed ? 'on' : ''}">Fixed length</button></span>
      ${o.fixed ? `<div class="row">${numField('post-length', round(toUnits(o.length, u), 2), u)}</div><div class="hint">Longer than needed. A groove marks where to cut it at the chassis.</div>` : '<div class="hint">Each post reaches exactly from the chassis to the body.</div>'}
      ${c ? `<div class="f">Gap above the chassis deck<div class="row">${numField('post-float', round(toUnits(o.float, u), 2), u)}</div></div>` : `<div class="f">Bottom of the posts (height)<div class="row">${numField('post-base', round(toUnits(postBase(), u), 2), u)}</div><span class="hint">Set up a chassis and the posts stand on its deck.</span></div>`}`, { open: true })}
    ${S('joint', 'Joint with the body', `${(o.gussets ?? 0) ? `${o.gussets} gussets · ` : ''}${fmtLen(o.keep ?? 0.4, u, 1)} under the outside`, `<div class="hint">The top of each post follows the inside of the roof and sinks into the wall, so it holds all round.</div>
      <div class="f">Closest to the outside<div class="row">${numField('post-keep', round(toUnits(o.keep ?? 0.4, u), 2), u)}</div><span class="hint">The post stops this far under the outside (or 40% of the wall, if that is more), so it never shows through.</span></div>
      <div class="f">Gussets<span class="seg">${[0, 2, 4].map((n) => `<button data-act="post-gussets" data-v="${n}" class="${(o.gussets ?? 0) === n ? 'on' : ''}">${n ? n : 'None'}</button>`).join('')}</span><span class="hint">Thin ribs from the post up to the wall, for stiffness on long posts.</span></div>`)}
    ${
      posts.length
        ? S('list', 'Placed', `${posts.length} post${posts.length === 1 ? '' : 's'}`, `<div class="plist flat">${posts
            .map(
              (p, i) => {
                const on = spots.some((s) => Math.hypot(p.x - s.x, p.y - s.y) < 0.05);
                const tip = on ? ' with its mount on the chassis' : '';
                const mv = (dx: number, dy: number, sign: string, way: string) => `<button class="btn sm icon ghost" data-act="post-move" data-v="${i}|${dx}|${dy}" title="${way} ${aboutLen(0.5)}${tip}">${sign}</button>`;
                return `<div class="prow" style="flex-wrap:wrap"><span style="flex:1 1 100%"><b>Post ${i + 1}</b><small>${aheadBehind(p.x - (c ? c.frontX : result!.stats.bounds.min[0]), c ? "front axle" : "nose")} · ${p.y === 0 ? 'centre' : `${fmtLen(Math.abs(p.y), u, 1)} ${p.y > 0 ? 'right' : 'left'}`}${on ? ' · on its mount' : ''}</small></span>
                  <span class="movepad"><span class="mv"><span>Along</span>${mv(-0.5, 0, '−', 'Forward')}${mv(0.5, 0, '+', 'Back')}</span>${p.y !== 0 ? `<span class="mv"><span>Out</span>${mv(0, -0.5, '−', 'In')}${mv(0, 0.5, '+', 'Out')}</span>` : ''}<span class="step">${aboutLen(0.5)}</span><button class="btn sm icon ghost" data-act="post-remove" data-v="${i}" title="${on && c?.frame ? 'Remove this post and its mount on the chassis' : 'Remove this post'}">${icon('trash')}</button></span></div>`;
              },
            )
            .join('')}</div>
      <div class="row"><button class="btn sm ghost danger" data-act="post-clear">Remove all</button>${c ? '<button class="btn sm ghost" data-act="post-save-spots">Keep these spots with the chassis</button>' : ''}</div>`, { open: true })
        : ''
    }
    ${c?.frame && posts.length ? frameStatus() : ''}
    ${step && offMounts().length ? `<div class="note warn">${offMounts().length === 1 ? 'A post is' : `${offMounts().length} posts are`} close to a mount on the chassis but not over it.<button class="btn sm" data-act="post-snap">Put ${offMounts().length === 1 ? 'it' : 'them'} on the mounts</button></div>` : ''}
    ${step && Math.abs(step.params.base! - postBase()) > 0.01 ? `<div class="note warn">The chassis has changed since the posts were placed.<button class="btn sm" data-act="post-follow">Follow the chassis</button></div>` : ''}
    ${(step ? postsWrong(step) : []).map((w) => `<div class="note warn">${esc(w)}</div>`).join('')}
    ${info?.state === 'error' ? `<div class="note bad">${esc(info.error)}</div>` : ''}
    ${placing ? '<div class="hint">Click on the body. The Under and Top views make it easy to place them.</div>' : ''}
    ${spots.length ? `<div class="row"><button class="btn primary sm" data-act="post-spots">${icon('post')}Generate posts from the chassis</button></div>
    <div class="hint">${spots.length} post${spots.length === 1 ? '' : 's'} over the chassis's mounts${spots.some((s) => s.base != null) ? ', each reaching down to the top of its mount' : ''}.</div>` : ''}
    <div class="row">${placing ? '<button class="btn sm" data-act="pointer" data-v="look">Done placing</button>' : `<button class="btn ${spots.length ? 'ghost' : 'primary'} sm" data-act="pointer" data-v="post">${icon('post')}Place posts</button>`}</div>
    ${about('<div class="hint">Click on the body to place one; with Mirror on, the other side gets one too.</div>')}`;
}

// Remove posts (Anvil 2.0): the screw posts the model came with, clicked, gone.
type UnpostParams = { spots: { at: Vec3; normal: Vec3; maybe?: boolean }[] };
// Clicks go to the last step, so each is on the body as that step finds it.
const unpostStep = () => {
  const last = project!.steps.filter((s) => s.enabled).at(-1);
  return (last?.type === 'unpost' ? last : null) as Step<UnpostParams> | null;
};
function unpostClick(hit: PickHit) {
  const [x, y] = hit.point.toArray();
  const mine = postsStep();
  const t = mine?.params.type?.outer ?? 5;
  if (mine?.params.posts?.some((p) => Math.hypot(p.x - x, p.y - y) < t / 2 + 0.5)) return toast('You placed that post in Anvil: remove it under Posts › Posts.', 'bad');
  const r = (v: Vec3, d: number) => v.map((q) => round(q, d)) as Vec3;
  const at = r(hit.point.toArray(), 3), normal = r(hit.normal.toArray(), 4);
  const spots: UnpostParams['spots'] = [{ at, normal }];
  // Its twin on the other side, when there is one.
  if (project!.mirror && Math.abs(y) > 1.5) spots.push({ at: mirrorPoint(at), normal: mirrorPoint(normal), maybe: true });
  setUnpost([...(unpostStep()?.params.spots ?? []), ...spots]);
}
function setUnpost(spots: UnpostParams['spots'], step = unpostStep()) {
  commit((): Step[] | void => {
    if (!spots.length && step) return (project!.steps = project!.steps.filter((s) => s.id !== step.id));
    if (step) step.params = { ...step.params, spots };
    else project!.steps.push({ id: newId(), type: 'unpost', enabled: true, params: { spots } } as unknown as Step);
  });
}
function panelUnpost(editing?: Step<UnpostParams>) {
  const step = editing ?? unpostStep(), u = project!.units;
  const info = step && result!.results.find((r) => r.id === step.id);
  const state = (info?.info as { state?: string[] } | undefined)?.state ?? [];
  const spots = (step?.params.spots ?? []).map((s, i) => ({ s, i, is: state[i] })).filter(({ s, is }) => !s.maybe || is === 'gone');
  const on = ui.pointer === 'unpost';
  const x0 = result!.stats.bounds.min[0];
  return `${head('Remove posts', 'Takes away screw posts the model came with. The wall behind them stays whole.')}
    ${on ? '<div class="note">Click a post, on its side or its foot. The Under view shows them best.</div>' : ''}
    ${spots.length ? S('list', 'Clicked', `${spots.length}`, `<div class="plist flat">${spots.map(({ s, i, is }) => `<div class="prow"><span><b>${is === 'gone' ? 'Post gone' : is === 'kept' ? 'Post left as it is' : 'Not a post'}</b><small>${fmtLen(s.at[0] - x0, u, 1)} behind the nose</small></span><button class="btn sm icon ghost" data-act="unpost-del" data-v="${step!.id}|${i}" title="${is === 'gone' ? 'Put this post back' : 'Take this click off the list'}">${icon(is === 'gone' ? 'undo' : 'trash')}</button></div>`).join('')}</div>`, { open: true }) : ''}
    ${(info?.info?.warnings ?? []).map((w) => `<div class="note warn">${esc(w)}</div>`).join('')}
    ${info?.state === 'error' ? `<div class="note bad">${esc(info.error)}</div>` : ''}
    <div class="row">${on ? '<button class="btn sm" data-act="pointer" data-v="look">Done</button>' : `<button class="btn primary sm" data-act="pointer" data-v="unpost">${icon('trash')}Click a post</button>`}</div>
    ${about(`<div class="hint">A post that is a piece of its own in the file is taken out whole. One that is part of the body is cut away up to the inside of the wall round it, and its screw hole is filled where it runs up into the wall.${project!.mirror ? ' Mirror is on: its twin on the other side goes too.' : ''}</div>`)}`;
}

function postDraft() {
  if (!ui.postDraft) {
    const t = postTypeById(postOptions().type);
    ui.postDraft = { ...typeSizes(t), id: t.builtin ? null : t.id, name: t.builtin ? `My ${t.name}` : t.name };
  }
  ui.postTest ??= { wall: PRINT_WALLS[project!.print?.process ?? 'resin'].wall, length: 12 };
  return ui.postDraft!;
}

function panelPostEditor() {
  const d = postDraft(),
    u = project!.units;
  const wall = (d.outer - d.hole) / 2;
  const f = (k: 'outer' | 'hole' | 'depth' | 'fillet', label: string) => `<span class="fx">${label}${numField(`pe-${k}`, round(toUnits(d[k]!, u), 2), u)}</span>`;
  return `${head('Post editor', 'Make your own post type and keep it in your library: sized for your screws, brass tube or inserts.')}
    ${S('type', 'Post type', `${esc(d.name)} · ${d.kind === 'socket' ? 'socket' : 'screw hole'}`, `<div class="f">Start from<select data-field="pe-from"><option value="">…</option><optgroup label="Common screws and tubes">${FASTENERS.map((x) => `<option value="fastener:${x.id}">${esc(x.name)}</option>`).join('')}</optgroup><optgroup label="Post types">${postTypes()
      .map((x) => `<option value="${esc(x.id)}">${esc(x.name)}</option>`)
      .join('')}</optgroup></select></div>
    <div class="f">Name<span class="num" style="width:100%"><input data-field="pe-name" type="text" value="${esc(d.name)}" style="font-family:var(--font-ui)"></span></div>
    <span class="seg"><button data-act="pe-kind" data-v="screw" class="${d.kind === 'screw' ? 'on' : ''}">Screw hole</button><button data-act="pe-kind" data-v="socket" class="${d.kind === 'socket' ? 'on' : ''}">Socket (tube, insert)</button></span>`)}
    ${S('size', 'Size', `${fmtLen(d.outer, u, 1)} round · ${d.kind === 'socket' ? 'socket' : 'hole'} ${fmtLen(d.hole, u, 1)}`, `<div class="g2">${f('outer', 'Post diameter')}${f('hole', d.kind === 'socket' ? 'Socket diameter' : 'Hole diameter')}${d.kind === 'screw' ? f('depth', 'Hole depth') : ''}${f('fillet', 'Flare at the top')}</div>`, { open: true })}
    ${S('test', 'Print a test first', '', `<div class="hint">A fit test piece is one post under a small square of wall: print it upside down and try your screw or tube. A <b>fit range</b> is five posts on one strip, their holes from ${aboutLen(0.2)} smaller to ${aboutLen(0.2)} larger (one notch to five beside them; three is as set): keep the size that fits best.</div>
      <div class="g2"><span class="fx">Wall${numField('pt-wall', round(toUnits(ui.postTest!.wall, u), 2), u)}</span><span class="fx">Post length${numField('pt-length', round(toUnits(ui.postTest!.length, u), 2), u)}</span></div>
      <div class="row"><button class="btn sm" data-act="pe-fit">${icon('export')}Fit test piece</button><button class="btn sm" data-act="pe-range">${icon('export')}Fit range</button><button class="btn sm ghost" data-act="pe-loose">${icon('export')}Loose post</button></div>`)}
    <div class="note${wall < 0.8 ? ' warn' : ''}">Post wall round the hole: ${fmtLen(wall, u)}${wall < 0.8 ? '. Thin: it may split when the screw goes in.' : ''}</div>
    <div class="row"><button class="btn sm primary" data-act="pe-save">${icon('save')}${d.id ? 'Update in library' : 'Save to library'}</button>${d.id ? '<button class="btn sm ghost" data-act="pe-save-new">Save as new</button><button class="btn sm ghost danger" data-act="pe-delete">Delete</button>' : ''}</div>
    ${about('<div class="hint">Each test piece is exported on its own, never with the body.</div>')}`;
}

// ------------------------------------------------------------ fine detail

// Panel lines: deepened to at least what the printer shows (its minimum wall, roughly).
function lineOptions(editing?: Step<PanelLineOptions>) {
  ui.plines ??= { depth: PRINT_WALLS[printOf().process].min * 0.6, radius: 0.5, min: 0.03, onlySel: false, profile: 'v', width: 0.4, shortest: 3 };
  if (editing && ui.plinesFor !== editing.id) {
    ui.plinesFor = editing.id;
    Object.assign(ui.plines, { depth: editing.params.depth, radius: editing.params.radius, min: editing.params.min, onlySel: !!(editing.params.marks ?? editing.params.faces), profile: editing.params.profile ?? 'v', width: editing.params.width ?? 0.4, shortest: editing.params.shortest ?? 3 });
  }
  return ui.plines!;
}

/** The engine has the body that is shown. (While it is built, and in a new engine, there is nothing to ask about.) */
const bodyThere = () => !!result && loaded && !ui.busy;
/** Nobody works on it either: the engine was ended while it only looked for something. */
const bodyGone = () => !!result && !loaded && !ui.busy;
// The grooves found with these settings, worked out by the worker (for the red preview).
let grooveView: { key: string | null; value: { faces: Uint8Array | null; count: number; error?: string } | null; busy: boolean } = { key: null, value: null, busy: false };
function groovesNow() {
  const o = lineOptions();
  const key = `${buildToken}|${o.radius}|${o.min}|${o.shortest}`;
  if (grooveView.key === key) return grooveView.value;
  if (!grooveView.busy && bodyThere()) {
    grooveView.busy = true;
    call('grooves', { radius: o.radius, min: o.min, shortest: o.shortest })
      .then((v) => (grooveView = { key, value: v, busy: false }))
      .catch((e: Error) => {
        grooveView = { key, value: { faces: null, count: 0, error: e.message }, busy: false };
      })
      .finally(() => {
        if (ui.panel === 'panellines') renderPanel();
      });
  }
  return null;
}

function groovesNote(g: ReturnType<typeof groovesNow>): string {
  if (g?.error || (!g && bodyGone())) return `<div class="note warn">${g?.error ? `Anvil could not look for the grooves. ${esc(g.error)}` : 'Stopped, so the grooves are not looked for yet.'}<button class="btn sm" data-act="pl-look">Look again</button></div>`;
  return `<div class="note">${!g ? 'Looking for grooves…' : g.count ? `${g.count.toLocaleString()} points in grooves found.` : 'No grooves found with these settings.'}</div>`;
}
function panelLines(editing?: Step<PanelLineOptions>) {
  if (!editing) ui.plinesFor = null;
  const o = lineOptions(editing),
    u = project!.units;
  const g = editing ? null : groovesNow();
  const hollow = project!.steps.some((s) => s.type === 'hollow' && s.enabled);
  return `${head(editing ? 'Change panel lines' : 'Panel lines', 'Anvil finds the narrow grooves on the outside and makes them deeper.')}
    ${madeWarnings('panellines', editing)}
    ${hollow ? `<div class="hint">Where the wall is too thin for the depth, ${fmtLen(PRINT_WALLS[printOf().process].min, u, 2)} of wall is kept behind the line, the thinnest your printer makes.</div>` : ''}
    ${S('depth', 'The groove', `${o.profile === 'u' ? 'U' : 'V'} ${fmtLen(o.width, u, 2)} wide, ${fmtLen(o.depth, u, 2)} deep`, `<div class="f">Shape<span class="seg"><button data-act="pl-profile" data-v="v" class="${o.profile === 'v' ? 'on' : ''}">V</button><button data-act="pl-profile" data-v="u" class="${o.profile === 'u' ? 'on' : ''}">U</button></span></div>
      <div class="g2"><span class="fx">Width${numField('pl-gwidth', round(toUnits(o.width, u), 2), u)}</span><span class="fx">Depth${numField('pl-depth', round(toUnits(o.depth, u), 2), u)}</span></div>
      <div class="hint">Each line is cut as a clean groove of this shape along the middle of the groove the model has. V prints well on a filament printer; U shows best in resin.</div>`, { open: true })}
    ${S('find', 'Which grooves', `up to ${fmtLen(o.radius * 2, u, 2)} wide${o.onlySel ? ' · selection' : ''}`, `<div class="g2"><span class="fx">Lines up to wide${numField('pl-width', round(toUnits(o.radius * 2, u), 2), u)}</span>
      <span class="fx">Grooves from deep${numField('pl-min', round(toUnits(o.min, u), 3), u)}</span></div>
    <div class="g2"><span class="fx">Shortest line${numField('pl-shortest', round(toUnits(o.shortest, u), 1), u)}</span></div>
    <div class="hint">A ball as wide as <b>Lines up to wide</b> rolls over the outside: a slot it cannot roll into is a panel line. A wide dip, a crease or a step from one panel to the next is not. A groove shorter than <b>Shortest line</b> is left alone. Found too much (a seam)? Raise "Grooves from deep", or select the lines you want with the Select tools and tick below.</div>
    <label class="chk"><input type="checkbox" data-field="pl-sel" ${o.onlySel ? 'checked' : ''}${selectedCount || editing ? '' : ' disabled'}>Only in the selection${selectedCount ? ` (${selectedCount.toLocaleString()} triangles)` : ''}</label>`, { open: true })}
    ${editing ? '' : groovesNote(g)}
    <div class="row"><button class="btn primary sm" data-act="pl-apply"${!editing && g && !g.error && !g.count ? ' disabled' : ''}>${icon('detail')}${editing ? 'Update step' : 'Deepen'}</button>${editing ? '<button class="btn ghost sm" data-act="stop-edit">Done</button>' : ''}</div>
    ${about('<div class="hint">Shallow panel lines vanish when printed small. Anvil finds the narrow grooves on the outside and makes them deeper. The grooves it found show in red.</div>')}`;
}

// Text, stamps and panel lines go right after Hollow when there is one: then they see the
// wall, and a layer is kept behind what is cut in. Without a Hollow step, where they went before.
function afterHollowAt(): number {
  const h = project!.steps.findIndex((s) => s.type === 'hollow' && s.enabled);
  return h < 0 ? -1 : h + 1;
}
function insertDetailStep(step: Step<object>, fallbackAt: number) {
  const at = afterHollowAt() >= 0 ? afterHollowAt() : fallbackAt;
  if (at < 0) project!.steps.push(step as Step);
  else project!.steps.splice(at, 0, step as Step);
}
// The letters' edges: sharp, chamfered or rounded, and how big.
function edgeField(o: Partial<EdgeUi>, act: string, field: string, u: Project['units']) {
  const e = o.edges ?? 'sharp';
  return `<div class="f">Edges<span class="seg"><button data-act="${act}" data-v="sharp" class="${e === 'sharp' ? 'on' : ''}">Sharp</button><button data-act="${act}" data-v="chamfer" class="${e === 'chamfer' ? 'on' : ''}">Chamfered</button><button data-act="${act}" data-v="round" class="${e === 'round' ? 'on' : ''}">Rounded</button></span></div>
    ${e === 'sharp' ? '' : `<div class="g2"><span class="fx">Edge size${numField(field, round(toUnits(o.edgeSize ?? 0.1, u), 2), u)}</span></div>`}
    <div class="hint">${e === 'sharp' ? 'Sharp: the sides stand square to the surface, the outline exactly as drawn.' : e === 'chamfer' ? 'Chamfered: a 45° edge round the top (round the rim when cut in), so small raised letters print cleanly.' : 'Rounded: a round edge round the top (round the rim when cut in).'}</div>`;
}

// Text: what to put on next, and the texts on the body.
function textOptions() {
  ui.text ??= { value: '23', font: TEXT_FONTS[0]!, height: round(result!.stats.bounds.size[2] * 0.25, 1), depth: 0.4, mode: 'raise', angle: 0 };
  return ui.text!;
}
// The Text step's edges (one setting for all its texts).
function textEdges(): EdgeUi {
  const p = textStep()?.params as { edges?: EdgeUi['edges']; edgeSize?: number } | undefined;
  return { edges: p?.edges ?? ui.textEdges?.edges ?? 'sharp', edgeSize: p?.edgeSize ?? ui.textEdges?.edgeSize ?? 0.1 };
}
// The Text step to change, even while it is switched off.
const textStep = () => (project!.steps.find((s) => s.type === 'text') ?? null) as Step<{ texts: BodyText[]; edges?: EdgeUi['edges']; edgeSize?: number; backing?: boolean; minWall?: number }> | null;
const currentTexts = () => textStep()?.params.texts ?? [];
function setTexts(texts: BodyText[]) {
  commit(() => {
    const step = textStep();
    if (!texts.length && step) project!.steps = project!.steps.filter((s: Step<object>) => s !== step);
    else if (step) step.params = { texts, ...textEdges(), backing: true, minWall: PRINT_WALLS[printOf().process].min };
    else if (texts.length) {
      const s = { id: newId(), type: 'text', enabled: true, params: { texts, ...textEdges(), backing: true, minWall: PRINT_WALLS[printOf().process].min } };
      insertDetailStep(s, project!.steps.findIndex((x) => x.type === 'hollow' && x.enabled));
    }
  });
}

function placeText(hit: PickHit) {
  const o = textOptions();
  let traced;
  try {
    traced = traceText(o.value, o.font, o.height);
  } catch (e) {
    return toast((e as Error).message, 'bad');
  }
  const n = hit.normal.toArray();
  // Upright: up the car's side; on a roof or bonnet, the top of the letters to the front.
  const up: Vec3 = Math.abs(n[2]) > 0.7 ? [-1, 0, 0] : [0, 0, 1];
  const t: BodyText = { label: o.value, font: o.font, height: o.height, at: hit.point.toArray().map((x) => round(x, 3)) as Vec3, normal: n.map((x) => round(x, 4)) as Vec3, up, angle: o.angle, mode: o.mode as BodyText['mode'], depth: o.depth, polys: traced.polys };
  const add = [t];
  // The other side: in the same place, reading the right way round.
  if (project!.mirror && Math.abs(t.at[1]) > traced.width * 0.6) add.push({ ...t, at: [t.at[0], -t.at[1], t.at[2]], normal: [t.normal[0], -t.normal[1], t.normal[2]], flip: true });
  setTexts([...currentTexts(), ...add]);
  setPointer('look');
}

function panelText(editing?: Step<{ texts: BodyText[] }>) {
  const o = textOptions(),
    u = project!.units;
  const texts = (editing ?? textStep())?.params.texts ?? [];
  const placing = ui.pointer === 'textplace';
  return `${head('Text', 'Race numbers, names and letters, raised out of the body or cut into it.')}
    ${S('text', 'Text', `${esc(o.value)} · ${esc(o.font)}`, `<div class="f">Text<span class="num" style="width:100%"><input data-field="tx-value" type="text" value="${esc(o.value)}" style="font-family:var(--font-ui)"></span></div>
    <div class="f">Font<select data-field="tx-font">${TEXT_FONTS.map((f) => `<option${f === o.font ? ' selected' : ''}>${esc(f)}</option>`).join('')}</select></div>`)}
    ${S('letters', 'Letters', `${fmtLen(o.height, u, 1)} high · ${o.mode === 'cut' ? 'cut in' : 'raised'} ${fmtLen(o.depth, u, 2)}`, `<span class="seg"><button data-act="tx-mode" data-v="raise" class="${o.mode === 'raise' ? 'on' : ''}">Raised</button><button data-act="tx-mode" data-v="cut" class="${o.mode === 'cut' ? 'on' : ''}">Cut in</button></span>
    <div class="g2"><span class="fx">Height of the letters${numField('tx-height', round(toUnits(o.height, u), 2), u)}</span>
      <span class="fx">${o.mode === 'cut' ? 'Cut in by' : 'Stands out by'}${numField('tx-depth', round(toUnits(o.depth, u), 2), u)}</span>
      <span class="fx">Turned${numField('tx-angle', o.angle, '°')}</span></div>
    <div class="hint">Letter strokes thinner than your nozzle (for resin: about ${aboutLen(0.3)}) will not print: use a bold font and letters at least ${aboutLen(4)} high.${project!.mirror ? ' Mirror is on: the other side gets the same text, reading the right way round.' : ''}</div>
    ${edgeField(textEdges(), 'tx-edges', 'edge-tx', u)}`, { open: true })}
    ${texts.length ? S('list', 'On the body', `${texts.length} text${texts.length === 1 ? '' : 's'}`, `<div class="plist">${texts
      .map((t, i) => `<div class="prow"><span><b>${esc(t.label)}</b><small>${esc(t.font)} · ${fmtLen(t.height, u, 1)} · ${t.mode === 'cut' ? 'cut in' : 'raised'} ${fmtLen(t.depth, u, 2)}${t.flip ? ' · other side' : ''}</small></span><button class="btn sm icon ghost" data-act="tx-remove" data-v="${i}" title="Remove this text">${icon('trash')}</button></div>`)
      .join('')}</div>`, { open: true }) : ''}
    ${editing ? stepWarnings(editing) : textStep() ? stepWarnings(textStep()! as Step<object>) : ''}
    ${placing ? '<div class="note">Click on the body where the middle of the text goes.</div>' : ''}
    <div class="row">${placing ? '<button class="btn sm" data-act="pointer" data-v="look">Cancel</button>' : `<button class="btn primary sm" data-act="pointer" data-v="textplace">${icon('text')}Place on the body</button>`}</div>
    ${about('<div class="hint">The text follows the curve of the body. Type the text, then click on the body where it goes.</div>', '<div class="hint">Each letter stands an even depth from the surface, its edges exactly your outline. A raised letter ends where the body ends, at a window or the edge of the car, and letters stop at masking tape. Where the wall is too thin for letters cut in, a layer is kept behind them, as thick as the thinnest your printer makes.</div>')}`;
}

// ------------------------------------------------------------ variants

function panelVariants() {
  const vs = project!.variants ?? [];
  const optional = project!.steps.filter((s) => OPTIONAL_STEPS.includes(s.type));
  const states = new Map((result?.results ?? []).map((r) => [r.id, r]));
  const card = (v: Variant, i: number) => {
    const f = variantFactor(v);
    const left = optional.filter((s) => v.off?.includes(s.id)).length;
    return S(`v${i}`, esc(v.name || `Variant ${i + 1}`), `1:${esc(String(v.from ?? '–'))} → 1:${esc(String(v.to ?? '–'))}${left ? ` · ${left} left out` : ''}`, `<div class="row"><span class="num" style="width:100%"><input data-field="var-${i}-name" type="text" value="${esc(v.name)}" style="font-family:var(--font-ui)"></span><button class="btn sm icon ghost" data-act="var-remove" data-v="${i}" title="Remove this variant">${icon('trash')}</button></div>
      <div class="row">Scale 1:${`<span class="num" style="width:64px"><input data-field="var-${i}-from" type="number" min="1" step="any" value="${esc(String(v.from ?? ''))}"></span>`} → 1:${`<span class="num" style="width:64px"><input data-field="var-${i}-to" type="number" min="1" step="any" value="${esc(String(v.to ?? ''))}"></span>`}<span class="hint">${f === 1 ? 'same size' : `× ${round(f, 3)}`}</span></div>
      ${optional.length ? `<div class="hint">Leave out:</div>${optional
        .map((s) => `<label class="chk"><input type="checkbox" data-field="var-${i}-off-${s.id}" ${v.off?.includes(s.id) ? 'checked' : ''}>${STEP_NAMES[s.type]}<span class="muted" style="font-size:11.5px">&nbsp;· ${stepDetail(s, states.get(s.id)?.info)}</span></label>`)
        .join('')}` : ''}`, { open: true });
  };
  const scaled = vs.some((v) => variantFactor(v) !== 1);
  return `${head('Variants', 'Other versions of this body, exported in one go.')}
    ${vs.map(card).join('')}
    <div class="row"><button class="btn sm" data-act="var-add">${icon('plus')}Add a variant</button></div>
    ${scaled ? `<div class="hint">At another scale the body grows or shrinks with every place you set, while the wall, posts, tabs, pins, holes, LEDs and their holders, panel line depth and text height stay their real size.${lampsStep() ? ' Glass is not in these files. At another scale the lamp glass is another size too: scale the car itself to export it.' : ''}${project!.chassis ? ' Posts and tabs stay where they are on the body: check they suit your chassis at that scale.' : ''}</div>` : ''}
    <div class="row"><button class="btn primary sm" data-act="var-export"${vs.length && !ui.varBusy ? '' : ' disabled'}>${icon('export')}${ui.varBusy ? 'Exporting…' : `Export ${vs.length} variant${vs.length === 1 ? '' : 's'}`}</button></div>
    ${about('<div class="hint">A variant can be at another scale (1:32 → 1:24) and with or without parts such as the wing or the interior. Each comes out as its own STL file.</div>')}`;
}

const exportVariants = () => whenReady('The export', variantsOut);
async function variantsOut() {
  const vs = project!.variants ?? [];
  if (!vs.length || ui.varBusy) return;
  ui.varBusy = true;
  renderPanel();
  const files: Promise<SavedFile>[] = [];
  try {
    for (const [i, v] of vs.entries()) {
      toast(`Building ${v.name || `variant ${i + 1}`}…`);
      const m = await call('variant', { steps: variantSteps(project!.steps, v), fresh: i === 0, scale: variantFactor(v) });
      if (m.failed.length) toast(`${v.name}: ${m.failed.length} step${m.failed.length === 1 ? '' : 's'} could not be done: ${m.failed[0]}`, 'bad');
      // (LEDs and lenses keep their real size, so on a smaller car one may have no room.)
      const lampWords = variantWords(m.lamps);
      if (lampWords) toast(`${v.name || `Variant ${i + 1}`}: ${lampWords}`, 'bad');
      // As Export does: the same file kind, placed the same way for printing.
      const pr = printOf(), placed = placeForPrint({ positions: m.positions, indices: m.indices }, pr.place ?? 'model');
      const base = `${fileName('stl').replace(/\.stl$/, '')} - ${(v.name || `variant ${i + 1}`).replace(/[\\/:*?"<>|]+/g, '-')}`;
      if (pr.format === '3mf') files.push(download(`${base}.3mf`, await encode3MFPacked(placed, `SlotForge Anvil · ${project!.name} · ${v.name}`), 'model/3mf'));
      else files.push(download(`${base}.stl`, encodeSTL(placed, `SlotForge Anvil · ${project!.name} · ${v.name}`), 'model/stl'));
    }
    const n = (await Promise.all(files)).filter(isSaved).length;
    if (n) toast(`${n === vs.length ? n : `${n} of ${vs.length}`} variant${vs.length === 1 ? '' : 's'} exported.`);
  } catch (e) {
    toast((e as Error).message, 'bad');
  } finally {
    ui.varBusy = false;
    renderPanel();
  }
}

// ------------------------------------------------------------ interior

// To start with: between the arches (or the middle third), a third of the way up.
function interiorDefaults() {
  const b = result!.stats.bounds;
  const a = lookups.arches.token === buildToken ? lookups.arches.value?.arches : null;
  const L = b.size[0], H = b.size[2];
  const x0 = a?.length === 2 ? a[0]!.x + a[0]!.width / 2 + 2 : b.min[0] + L * 0.35;
  const x1 = a?.length === 2 ? a[1]!.x - a[1]!.width / 2 - 2 : b.min[0] + L * 0.7;
  return { ...INTERIOR_DEFAULTS, x0: round(x0, 2), x1: round(x1, 2), z: round(b.min[2] + H * 0.3, 2), helmet: round(H * 0.22, 1), byArches: a?.length === 2 };
}

function interiorOptions(editing?: Step<InteriorUi>) {
  if (editing && ui.interiorFor !== editing.id) {
    ui.interiorFor = editing.id;
    ui.interior = { ...INTERIOR_DEFAULTS, ...structuredClone(editing.params) };
    ui.interiorTouched = true;
  }
  ui.interior ??= interiorDefaults();
  // Started before the arches were found, not changed since: start again between them.
  if (!editing && !ui.interiorTouched && !ui.interior.byArches && lookups.arches.token === buildToken && lookups.arches.value?.arches?.length === 2) ui.interior = interiorDefaults();
  return ui.interior!;
}

// The interior about to be added, in place (for the amber preview).
let interiorView: { key: string | null; value: { pieces: ArrayMesh[]; warnings: string[]; error?: string } | null } = { key: null, value: null };
function interiorNow() {
  const o = ui.interior;
  if (!o || !result) return null;
  const key = JSON.stringify([buildToken, o]);
  if (interiorView.key === key) return interiorView.value;
  let value: { pieces: ArrayMesh[]; warnings: string[]; error?: string };
  try {
    const p = interiorPieces({ positions: result!.positions, indices: result!.indices }, o);
    value = { pieces: [...p.tray, ...p.ledges], warnings: p.warnings };
  } catch (e) {
    value = { pieces: [], warnings: [], error: (e as Error).message };
  }
  interiorView = { key, value };
  return value;
}

function panelInterior(editing?: Step<InteriorUi>) {
  if (!editing) ui.interiorFor = null;
  // The arches first: the tray starts between them.
  lookup('arches');
  const o = interiorOptions(editing),
    u = project!.units;
  const pv = editing ? null : interiorNow();
  const nose = result!.stats.bounds.min[0];
  const f = (key: 'x0' | 'x1' | 'z' | 'thick' | 'gap' | 'seat' | 'helmet' | 'tub', label: string, v: number = o[key] ?? 0, unit: string = u) => `<span class="fx">${label}${numField(`in-${key}`, unit === '%' ? Math.round(v * 100) : round(toUnits(v, u), 2), unit)}</span>`;
  const hollow = project!.steps.some((s) => s.type === 'hollow' && s.enabled) || lookup('check')?.kind === 'shell';
  const sideName = ({ left: 'left', centre: 'middle', right: 'right' } as Record<string, string>)[o.side!] ?? '';

  return `${head(editing ? 'Change interior' : 'Interior', 'A flat tray in the cockpit, with a driver and steering wheel if you like.')}
    ${hollow ? '' : '<div class="note warn">The tray fits between the inside walls: run Shell › Hollow first.</div>'}
    ${S('tray', 'Tray', `${fmtLen(o.x1 - o.x0, u, 1)} long · ${fmtLen(o.thick!, u, 1)} thick`, `<div class="g2">${f('x0', 'Starts behind the nose', o.x0 - nose)}${f('x1', 'Ends behind the nose', o.x1 - nose)}${f('z', 'Height of the tray')}${f('thick', 'Thickness')}</div>`)}
    ${S('fit', 'Fitting', o.mount === 'ledges' ? 'clip-in' : 'joined', `<span class="seg"><button data-act="in-mount" data-v="ledges" class="${o.mount === 'ledges' ? 'on' : ''}">Clip-in, its own print</button><button data-act="in-mount" data-v="joined" class="${o.mount === 'joined' ? 'on' : ''}">Joined to the body</button></span>
      <div class="hint">${o.mount === 'ledges' ? 'Small ledges grow on the side walls and the tray rests on them. The tray is set down beside the car to print on its own.' : 'The tray reaches into the side walls and prints with the body.'}</div>
    ${o.mount === 'ledges' ? `<div class="g2">${f('gap', 'Gap to the walls')}</div>` : ''}`, { open: true })}
    ${S('tub', 'Cockpit tub', o.tub ? `sides ${fmtLen(o.tub, u, 1)} high` : 'a flat tray', `<div class="g2">${f('tub', 'Sides, how high')}</div><div class="hint">0 makes a flat tray. Higher: a shallow tub whose sides rise round the tray, inside the body's walls. The tray takes the exact shape of the inside of the walls at its height.</div>`, { open: !!o.tub })}
    ${S('driver', 'Driver', o.driver ? `sits ${sideName}${o.wheel ? ' · wheel' : ''}` : 'none', `<label class="chk"><input type="checkbox" data-field="in-driver" ${o.driver ? 'checked' : ''}>A driver</label>
    ${o.driver ? `<div class="f">Sits<span class="seg">${[['left', 'Left'], ['centre', 'Middle'], ['right', 'Right']].map(([k, n]) => `<button data-act="in-side" data-v="${k}" class="${o.side === k ? 'on' : ''}">${n}</button>`).join('')}</span></div>
      <div class="g2">${f('seat', 'Along the tray', o.seat, '%')}${f('helmet', 'Helmet size')}</div>
      <label class="chk"><input type="checkbox" data-field="in-wheel" ${o.wheel ? 'checked' : ''}>Steering wheel</label>` : ''}`, { open: true })}
    ${pv?.error ? `<div class="note bad">${esc(pv.error)}</div>` : ''}
    ${(pv?.warnings ?? []).map((w) => `<div class="note warn">${esc(w)}</div>`).join('')}
    ${editing ? stepWarnings(editing) : ''}
    <div class="row"><button class="btn primary sm" data-act="in-apply"${pv?.error ? ' disabled' : ''}>${icon('seat')}${editing ? 'Update step' : 'Add the interior'}</button>${editing ? '<button class="btn ghost sm" data-act="stop-edit">Done</button>' : ''}</div>
    ${about('<div class="hint">The tray is shaped to the inside of the side walls. It shows in amber before you add it.</div>')}`;
}

// ------------------------------------------------------------ tabs

function tabsStep() {
  return (project!.steps.find((s) => s.type === 'mounts' && s.enabled) ?? null) as Step<MountsParams> | null;
}
// The Tabs step to change, even while it is switched off.
const anyTabsStep = () => (project!.steps.find((s) => s.type === 'mounts') ?? null) as Step<MountsParams> | null;
const currentTabs = () => anyTabsStep()?.params.tabs ?? [];

// The chassis edge the clips hook under: just inside the tyres, and the
// underside of the chassis plate. Typed over when the chassis differs.
function tabDefaults() {
  const c = project!.chassis;
  if (c) {
    const inner = Math.min(c.front.inOut - c.front.width / 2, c.rear.inOut - c.rear.width / 2);
    return { edge: round(inner - 1.5, 2), catchZ: round(groundZ() + c.deck - Math.max(c.deck * 0.15, 0.5) / 2, 2) };
  }
  const b = result!.stats.bounds;
  // No chassis: an AFX chassis tab reaches out nearly to the body's sides.
  const afx = ui.tabs?.kind === 'afx' || currentTabs().some((t) => t.kind === 'afx');
  return { edge: round(b.size[1] * (afx ? 0.35 : 0.3), 2), catchZ: round(postBase() - 1, 2) };
}

function tabOptions() {
  ui.tabs ??= { kind: 'screw', screw: { ...TAB_DEFAULTS.screw }, clip: { ...TAB_DEFAULTS.clip }, afx: { ...TAB_DEFAULTS.afx }, edge: null, catchZ: null };
  const s = anyTabsStep();
  // Follow the step's sizes when they change from outside the panel (undo, redo).
  const key = s && JSON.stringify([s.id, s.params.screw, s.params.clip, s.params.afx, s.params.edge, s.params.catchZ]);
  if (s && ui.tabsFor !== key) {
    ui.tabsFor = key;
    Object.assign(ui.tabs, { screw: { ...TAB_DEFAULTS.screw, ...s.params.screw }, clip: { ...TAB_DEFAULTS.clip, ...s.params.clip }, afx: { ...TAB_DEFAULTS.afx, ...s.params.afx }, edge: s.params.edge, catchZ: s.params.catchZ });
  }
  return ui.tabs!;
}

function tabParams(tabs: MountTab[]) {
  const o = tabOptions(),
    d = tabDefaults();
  return { tabs, screw: { ...o.screw }, clip: { ...o.clip }, ...(tabs.some((t) => t.kind === 'afx') ? { afx: { ...o.afx } } : {}), base: postBase(), edge: o.edge ?? d.edge, catchZ: o.catchZ ?? d.catchZ, ground: project!.chassis ? round(groundZ(), 3) : -1e9 };
}

function setTabs(tabs: MountTab[]) {
  commit(() => {
    const step = anyTabsStep();
    if (!tabs.length && step) project!.steps = project!.steps.filter((s: Step<object>) => s !== step);
    else if (step) step.params = tabParams(tabs);
    else if (tabs.length) project!.steps.push({ id: newId(), type: 'mounts', enabled: true, params: tabParams(tabs) });
  });
}
const refreshTabs = () => (anyTabsStep() ? setTabs(currentTabs()) : renderPanel());

function placeTab(hit: PickHit) {
  const o = tabOptions();
  const x = round(hit.point.x, 2),
    side = hit.point.y >= 0 ? 1 : -1;
  const add: MountTab[] = [{ kind: o.kind, x, side }];
  if (project!.mirror) add.push({ kind: o.kind, x, side: -side });
  const width = o.kind === 'afx' ? o.afx.width + 2 * (o.afx.gap + o.afx.cheek) : o[o.kind].width;
  const tabs = currentTabs();
  if (add.some((p) => tabs.some((q) => q.side === p.side && Math.abs(q.x - p.x) < width))) return toast('There is already a tab there.', 'bad');
  setTabs([...tabs, ...add]);
}

const TAB_NAMES: Record<string, string> = { screw: 'Screw tab', clip: 'Clip tab', afx: 'AFX mount' };
function panelTabs(editing?: Step<MountsParams>) {
  const o = tabOptions(),
    u = project!.units,
    d = tabDefaults();
  const step = editing ?? anyTabsStep();
  const tabs = step?.params.tabs ?? [];
  const info = step && result!.results.find((r) => r.id === step.id), stands = (info?.info as { stands?: TabStand[] } | undefined)?.stands;
  const hollow = project!.steps.some((s) => s.type === 'hollow' && s.enabled);
  const placing = ui.pointer === 'tab';
  const k: Record<string, number> & { width: number } = o[o.kind];
  const f = (key: string, label: string) => `<span class="fx">${label}${numField(`tb-${o.kind}-${key}`, round(toUnits(k[key]!, u), 2), u)}</span>`;
  const c = project!.chassis;
  return `${head('Tabs', 'Tabs on the inside of the side walls that hold the body on the chassis.')}
    ${hollow ? '' : '<div class="hint">Tabs hold on to the inside of the side wall. Run Shell › Hollow first.</div>'}
    <span class="seg"><button data-act="tab-kind" data-v="screw" class="${o.kind === 'screw' ? 'on' : ''}">Screw tab</button><button data-act="tab-kind" data-v="clip" class="${o.kind === 'clip' ? 'on' : ''}">Clip tab</button><button data-act="tab-kind" data-v="afx" class="${o.kind === 'afx' ? 'on' : ''}" title="For 1:64 (HO) AFX-style chassis, with a tab on each side">AFX mount</button></span>
    ${S('size', TAB_NAMES[o.kind], `${fmtLen(k.width, u, 1)} wide`, `<div class="hint">${
      o.kind === 'screw'
        ? `A flat tab sticking in from the wall at the height of the posts' bottom${c ? ' (on the chassis deck)' : ''}, with a hole for a screw from below.`
        : o.kind === 'clip'
          ? 'A tab down the wall with a hook at the bottom that snaps under the edge of the chassis. Flex the body sides to take it off.'
          : 'For 1:64 (HO) AFX-style chassis, which have a tab sticking out on each side. A block on the inside of the wall with a slot the chassis tab snaps into; closed at the front and back, so the body sits in one place. Set the sizes to your chassis tab.'
    }</div>
    <div class="g2">${
      o.kind === 'screw'
        ? `${f('width', 'Width')}${f('reach', 'Reach in from the wall')}${f('thick', 'Thickness')}${f('hole', 'Hole')}${f('rib', 'Ribs above, high')}`
        : o.kind === 'clip'
          ? `${f('width', 'Width')}${f('height', 'Height above the hook')}${f('hook', 'Hook depth')}${f('hookHeight', 'Hook height')}${f('gap', 'Gap to the chassis edge')}`
          : `${f('width', 'Chassis tab, along the car')}${f('thick', 'Chassis tab, thickness')}${f('engage', 'Tab goes in by')}${f('gap', 'Play round the tab')}${f('lip', 'Lip below the slot')}${f('top', 'Above the slot')}${f('cheek', 'Ends of the slot')}`
    }</div>`)}
    ${o.kind !== 'screw' ? S('edge', o.kind === 'afx' ? 'Chassis tabs' : 'Chassis edge', `${fmtLen(o.edge ?? d.edge, u, 1)} from the centre`, `<div class="g2"><span class="fx">${o.kind === 'afx' ? 'Tip of the chassis tab from the centre' : 'Chassis edge from the centre'}${numField('tb-edge', round(toUnits(o.edge ?? d.edge, u), 2), u)}</span><span class="fx">${o.kind === 'afx' ? 'Underside of the chassis tab' : 'Underside of the chassis edge'}${numField('tb-catch', round(toUnits(o.catchZ ?? d.catchZ, u), 2), u)}</span></div>
      <div class="hint">${o.kind === 'afx' ? 'Measure across your chassis from tab tip to tab tip and halve it; the underside is its height above the track, less the ground clearance, from where the body sits. ' : ''}${c ? 'Taken from your chassis to start with: measure yours and type over them.' : 'Set up a chassis and these follow its numbers.'}</div>`, { open: true }) : ''}
    ${
      tabs.length
        ? S('list', 'Placed', `${tabs.length} tab${tabs.length === 1 ? '' : 's'}`, `<div class="plist">${tabs
            .map(
              (t, i) =>
                `<div class="prow"><span><b>${TAB_NAMES[t.kind] ?? 'Tab'} ${i + 1}</b><small>${stands?.[i]?.made === false ? '<b>not made</b> · ' : ''}${aheadBehind(t.x - (c ? c.frontX : result!.stats.bounds.min[0]), c ? "front axle" : "nose")} · ${t.side > 0 ? 'right' : 'left'}</small></span><button class="btn sm icon ghost" data-act="tab-remove" data-v="${i}" title="Remove this tab">${icon('trash')}</button></div>`,
            )
            .join('')}</div>
      <div class="row"><button class="btn sm ghost danger" data-act="tab-clear">Remove all</button></div>`, { open: true })
        : ''
    }
    ${(info?.info?.warnings ?? []).map((w) => `<div class="note warn">${esc(w)}</div>`).join('')}
    ${info?.state === 'error' ? `<div class="note bad">${esc(info.error)}</div>` : ''}
    ${placing ? '<div class="hint">Click on the side of the body where the tab goes. The Side and Under views make it easy.</div>' : ''}
    <div class="row">${placing ? '<button class="btn sm" data-act="pointer" data-v="look">Done placing</button>' : `<button class="btn primary sm" data-act="pointer" data-v="tab">${icon('tab')}Place ${{ screw: 'screw tabs', clip: 'clips', afx: 'AFX mounts' }[o.kind]}</button>`}
      ${tabs.length ? '<button class="btn sm ghost" data-act="tab-follow">Rebuild with these sizes</button>' : ''}</div>
    ${about('<div class="hint">Click on the body where a tab goes; with Mirror on, the other side gets one too.</div>')}`;
}

// ------------------------------------------------------------ windows

// One Windows step, after Hollow (the cut goes through the finished wall)
// and before the posts.
function windowsStep() {
  return (project!.steps.find((s) => s.type === 'windows' && s.enabled) ?? null) as Step<WindowsParams> | null;
}
const allWindows = () => windowsStep()?.params.windows ?? [];
function hollowWall() {
  const h = project!.steps.find((s) => s.type === 'hollow' && s.enabled) as Step<HollowParams & { wall: number }> | undefined;
  return h ? Math.max(h.params.wall, Number.isFinite(h.params.top) ? h.params.top! : 0) : null;
}
// How deep the cut reaches behind the outline: through the wall with room to spare.
const cutDepth = () => round(Math.max(2.5, 2 * (hollowWall() ?? 1.5) + 1), 2);

/** The windows to make, in the Windows step (none: no step), with the panel's measurements. Inside commit. */
function setWindowsStep(windows: CarWindow[]) {
  const steps = project!.steps, was = windowsStep(), sizes = project!.windows?.sizes ?? {};
  if (!windows.length) return void (project!.steps = steps.filter((s) => (s as unknown) !== was));
  const step = (was ?? { id: newId(), type: 'windows', enabled: true, params: {} }) as Step<WindowsParams>;
  step.params = { ...step.params, ...windowSizes(step), ...sizes, windows, on: winPanel.bodyMark(), depth: cutDepth(), fine: true, pane: round(hollowWall() ?? 1, 3) };
  // After Hollow, for the cut goes through the finished wall, and before the posts.
  const hollow = steps.findIndex((s) => s.type === 'hollow' && s.enabled), at = steps.indexOf(step as Step);
  if (at >= 0 && at > hollow) return;
  if (at >= 0) steps.splice(at, 1);
  const from = steps.findIndex((s) => s.type === 'hollow' && s.enabled) + 1, posts = steps.findIndex((s, i) => i >= from && s.type === 'posts');
  steps.splice(posts < 0 ? steps.length : posts, 0, step as Step);
  lampsInOrder();
}
const lampsStep = () => project!.steps.find((s) => s.type === 'lamps' && s.enabled) ?? null;
/** The Lamps step stands after Hollow and Windows, and before what is fitted in the car. */
function lampsInOrder() {
  const step = lampsStep(), rest = project!.steps.filter((s) => s !== step);
  if (!step || project!.steps.findLastIndex((s) => (s.type === 'hollow' || s.type === 'windows') && s.enabled) < project!.steps.indexOf(step)) return;
  rest.splice(lampsPlace(rest), 0, step);
  project!.steps = rest;
}
/** What the lamps become, in the Lamps step (null: no step). Inside commit. */
function setLampsStep(params: LampsParams | null) {
  const was = project!.steps.find((s) => s.type === 'lamps'), rest = project!.steps.filter((s) => s.type !== 'lamps');
  if (params?.lamps.length) rest.splice(lampsPlace(rest), 0, { id: was?.id ?? newId(), type: 'lamps', enabled: true, params: { ...params, on: winPanel.markOf(project!.steps) } as unknown as StepParams, ...(was?.editor ? { editor: was.editor } : {}) } as Step);
  project!.steps = rest;
}

// The glass settings of the windows step, with defaults for this print.
function glassSettings(step = windowsStep()) {
  const p: WindowsParams = step?.params ?? {};
  return {
    glassThick: p.glassThick ?? (printOf().process === 'resin' ? 0.6 : 1),
    overlap: p.overlap ?? GLASS_DEFAULTS.overlap,
    minWall: p.minWall ?? PRINT_WALLS[printOf().process].min,
  };
}
/** All measurements of the Windows panel, where the user gave none. */
function windowSizes(step = windowsStep()) {
  const p: WindowsParams = step?.params ?? {};
  return { ...glassSettings(step), recess: p.recess ?? 0.3, relief: p.relief ?? 0, openSeat: p.openSeat === 'frame' ? ('frame' as const) : ('lip' as const), seat: project!.windows?.sizes?.seat !== undefined ? project!.windows.sizes.seat : masterEdge() };
}
const masterStepNow = () => project!.steps.find((s) => s.enabled && s.type === 'hollow' && methodOf(s) === 'master') as unknown as Step<MasterParams> | undefined;
/** The level edge of the Master Hollow: the other windows get the same, unless told otherwise in Windows. */
const masterEdge = (): LevelEdge | null => masterStepNow()?.params.seat ?? null;

/** A Scale went in before the windows and lamps: what the user said about them grows with it. */
function scaleWindows(factor: number) {
  if (project!.windows && factor > 0 && factor !== 1) project!.windows = scaleChoices(project!.windows, factor);
  if (project!.lamps && factor > 0 && factor !== 1) project!.lamps = scaleLampChoices(project!.lamps, factor);
}

// The Windows panel itself is in windowspanel.ts.
let builtSteps: readonly Step[] = [],
  viewBefore = '';
/** The Hollow panel, on this one of its kinds. */
function openHollow(kind: HollowKind) {
  ui.menu = 'shell';
  actions.tool('hollow');
  steppedOptions().kind = kind;
}
/** What the body as built is, whatever lies beside it; null while that is not known. */
function bodyIs() {
  const c = lookup('check');
  return c && result ? bodyKind(c, result.stats.bounds.size[2]!) : null;
}
const winPanelApi: WindowsPanelApi = {
  project: () => project,
  result: () => result,
  built: () => builtSteps,
  busy: () => ui.busy,
  looking: () => ui.pointer === 'look',
  partly: () => builtKey !== 'false:',
  following: windowsFollow,
  shell: () => {
    const kind = bodyIs();
    return kind ? ({ shell: 'yes', skin: 'skin', solid: 'no' } as const)[kind] : lookups.check.failed === buildToken || (!loaded && !building) ? 'failed' : 'waiting';
  },
  again() {
    lookups.check.failed = -1;
    followFailed = -1;
    if (!loaded && result && !ui.busy) void rebuild();
  },
  looked() {
    if (followFailed === buildToken) (followFailed = -1), void followWindows();
  },
  viewport,
  find: (settings) => onBody('findWindows', settings),
  windowAt: (q) => onBody('windowAt', q),
  glass: (outlines) => onBody('windowGlass', { outlines }),
  drape: (points, normal) => onBody('drape', { points, normal }),
  pointsUnder: (points, normal) => onBody('pointsUnder', { points, normal }),
  outlinesOff: (outlines) => onBody('outlinesOff', { outlines }),
  carry: (was, outlines, spots) => onBody('carry', { was, outlines, spots }),
  wholeBody: () => onBody('wholeBody'),
  showBody: (mesh) => {
    if (mesh) viewport.setHeat(null), viewport.setModel(mesh);
    else if (result && !ui.busy) showResult(result);
  },
  commit,
  setStep: setWindowsStep,
  hasStep: () => !!windowsStep(),
  resizeStep() {
    const step = windowsStep();
    if (step) step.params = { ...step.params, ...windowSizes(step), ...(project!.windows?.sizes ?? {}) };
    return !!step;
  },
  size: (mm) => fmtLen(mm, project!.units, project!.units === 'in' ? 3 : 1),
  sizes: () => windowSizes(),
  sets: {
    list: windowSetList,
    usual: () => ({ glassThick: printOf().process === "resin" ? 0.6 : 1, overlap: GLASS_DEFAULTS.overlap, minWall: PRINT_WALLS[printOf().process].min, recess: 0.3, relief: 0, openSeat: "lip" as const, seat: masterEdge() }),
    async save(name, set) {
      await changeLibrary((db) => saveWindowSet(db, name, set));
      windowSets.list = listWindowSets(await library());
    },
    async remove(id) {
      await changeLibrary((db) => deleteWindowSet(db, id));
      windowSets.list = listWindowSets(await library());
    },
  },
  render: () => renderAll(),
  renderPanel: () => renderPanel(),
  head: (title, text) => head(title, text),
  sec: (id, title, sum, body) => S(id, title, sum, body, { open: false }),
  num: numField,
  icon,
  toast: (text, kind) => toast(text, kind),
  goOrient() {
    actions['final-go']!('orient');
  },
  goMaster() {
    openHollow('master');
    masterTold = '';
    renderAll();
  },
  goGlass() {
    ui.menu = 'buck';
    actions.tool('buck');
  },
  goOn() {
    if (guided()) return actions.gnext('');
    ui.menu = 'posts';
    actions.tool('posts');
  },
  viewTurned(back = false) {
    if (back) ui.lastView = viewBefore || ui.lastView;
    else if (ui.lastView) (viewBefore = ui.lastView), (ui.lastView = '');
    if (back) viewBefore = '';
    renderViewChrome();
  },
};
const winPanel = createWindowsPanel(winPanelApi);

// ------------------------------------------------------------ glass

// A model that came with its windows open needs no cut, so it may have no Windows step yet: Glass takes the open windows from the panel.
async function windowsForGlass(): Promise<void | false> {
  if (windowsStep()) return;
  const from = project, list = await winPanel.settled();
  // (Not looked, stopped say: that is no answer.)
  if (!list && project === from && !ui.busy) return false;
  if (!list || project !== from || ui.busy || windowsStep()) return;
  const plan = windowPlan(list), open = plan.step.filter((w) => w.state === 'open' && !plan.open.some((x) => x.key === w.id || w.id.startsWith(`${x.key}/`)));
  if (!list.body.hollow || plan.again || !open.length) return;
  // (Not the user's own step: no stop for Undo, and what Redo holds stays.)
  setWindowsStep(open);
  scheduleSave();
  rebuild('undo');
  await building;
}
// A point in words: along the car and across it.
function placeInWords(at: Vec3) {
  const { min, size } = result!.stats.bounds;
  const y = (at[1] - min[1] - size[1] / 2) / size[1];
  return `${fmtLen(at[0] - min[0], project!.units, project!.units === 'in' ? 1 : 0)} from the front${Math.abs(y) > 0.05 ? `, on the ${y < 0 ? 'left' : 'right'}` : ''}`;
}
/** The steps that opened a window for glass from inside: they can leave a level edge round it. */
function edgeSteps(): Step[] {
  const hollow = masterStepNow(), step = windowsStep(), open = (step?.params.windows ?? []).filter((w) => windowState(w) === 'open' && (w.glass ?? 'inside') === 'inside');
  return [...(hollow && open.some((w) => w.openedBy) ? [hollow] : []), ...(open.some((w) => !w.openedBy) ? [step!] : [])] as unknown as Step[];
}
/** What stands in the car, with the step that put it there. */
function knownThings(): KnownThing[] {
  const { min, size } = result!.stats.bounds, out: KnownThing[] = [], middle = min[1] + size[1] / 2;
  for (const s of builtSteps) {
    if (!s.enabled) continue;
    if (s.type === 'posts') {
      const p = s.params as unknown as PostsParams;
      (p.posts ?? []).forEach((q, i) => out.push({ id: `posts:${s.id}:${i}`, what: 'post', name: `Post ${i + 1}`, at: [q.x, q.y, q.base ?? p.base ?? min[2]], r: (p.type?.outer ?? 5) / 2 }));
    } else if (s.type === 'mounts') ((s.params as unknown as MountsParams).tabs ?? []).forEach((t, i) => out.push({ id: `mounts:${s.id}:${i}`, what: 'mount', name: `${TAB_NAMES[t.kind] ?? 'Mount'} ${i + 1}`, at: [t.x, middle + (t.side * size[1]) / 2, min[2]], r: 5 }));
    else if (s.type === 'interior') {
      const p = s.params as unknown as InteriorParams;
      out.push({ id: `interior:${s.id}`, what: 'interior', name: 'The interior', at: [(p.x0 + p.x1) / 2, middle, p.z], r: (p.x1 - p.x0) / 2 });
    }
  }
  return out;
}

// Your own saved sets of the glass, from the library.
const glassSets: { list: GlassSet[] | null; busy: boolean } = { list: null, busy: false };
function glassSetList(): GlassSet[] {
  if (glassSets.list || glassSets.busy) return glassSets.list ?? [];
  glassSets.busy = true;
  library()
    .then((db) => (glassSets.list = listGlassSets(db)))
    .catch(() => (glassSets.list = []))
    .finally(() => {
      glassSets.busy = false;
      if (project && glassPanel.open) renderPanel();
    });
  return [];
}

// The Glass panel itself is in glasspanel.ts.
const glassPanel = createGlassPanel({
  project: () => project,
  result: () => result,
  built: () => builtSteps,
  token: () => buildToken,
  // (On a changed body the windows are looked for first.)
  busy: () => ui.busy || windowsFollow(),
  looking: () => ui.pointer === 'look',
  viewport,
  ask: <K extends GlassAsk>(ask: K, params: GlassAsks[K][0]) => onBody('glass', { ask, params }) as Promise<GlassAsks[K][1]>,
  takeWindows: windowsForGlass,
  stop: () => stopJobs('glass', 'findWindows'),
  carKind: () => winPanel.list()?.kind ?? null,
  hollow: () => builtSteps.some((s) => s.enabled && s.type === 'hollow') || !!winPanel.list()?.body.hollow,
  wall: () => hollowWall() ?? 1,
  known: knownThings,
  edge() {
    const l = edgeSteps();
    return !l.length ? null : l.every((s) => (s.params as { seat?: unknown }).seat) ? 'on' : 'off';
  },
  makeEdge() {
    const seat = usualEdge(result!.stats.bounds.size[0]!), hollow = masterStepNow();
    commit(() => {
      if (hollow && edgeSteps().includes(hollow as unknown as Step)) hollow.params = { ...hollow.params, seat };
      project!.windows = { ...(project!.windows ?? newChoices()), sizes: { ...project!.windows?.sizes, seat } };
      const step = windowsStep();
      if (step) step.params = { ...step.params, seat };
      ui.master = null;
    }, true);
  },
  goKnown(id) {
    const [what = '', , no] = id.split(':');
    actions['final-go']!({ posts: 'posts', mounts: 'tabs', interior: 'interior' }[what] ?? 'posts');
    // (To that post itself, down the list.)
    if (what !== 'posts') return;
    const line = document.querySelector(`#panel [data-act="post-move"][data-v^="${no}|"]`)?.closest<HTMLElement>('.prow');
    line?.scrollIntoView({ block: 'center' });
    line?.classList.add('asked');
  },
  process: () => printOf().process as PrintIn,
  bed: () => {
    const bed = printOf().bed;
    return bed ? [bed[0], bed[1]] : null;
  },
  place: placeInWords,
  stepName: (step) => STEP_NAMES[step.type] ?? step.type,
  commit,
  renderPanel: () => renderPanel(),
  section: () => applySection(),
  head,
  sec: (id, title, sum, body) => S(id, title, sum, body, { open: false }),
  num: numField,
  icon,
  fmt: (mm, digits) => fmtLen(mm, project!.units, digits),
  toast,
  onward: () => (guided() ? 'Go on' : 'Go on to Final check'),
  go(to) {
    if (to === 'master') return winPanelApi.goMaster();
    if (to === 'on') return guided() ? actions.gnext('') : actions.final();
    actions['final-go']!({ windows: 'windows', repair: 'fix', scale: 'scale', shell: 'floor' }[to]);
  },
  sets: {
    list: glassSetList,
    async save(name, set) {
      await changeLibrary((db) => saveGlassSet(db, name, set));
      glassSets.list = listGlassSets(await library());
    },
    async remove(id) {
      await changeLibrary((db) => deleteGlassSet(db, id));
      glassSets.list = listGlassSets(await library());
    },
  },
  save(name, data, type) {
    const file = `${fileName('stl').replace(/\.stl$/, '')} ${name}`;
    return download(file, data instanceof Uint8Array ? data : encodeSTL(data, `SlotForge Anvil · ${name.replace(/\.\w+$/, '')} · ${project!.name}`), type);
  },
  viewTurned: (back) => winPanelApi.viewTurned(back),
});

// Your own saved sets of window sizes, from the library.
const windowSets: { list: WindowSizesSet[] | null; busy: boolean } = { list: null, busy: false };
function windowSetList(): WindowSizesSet[] {
  if (windowSets.list || windowSets.busy) return windowSets.list ?? [];
  windowSets.busy = true;
  library()
    .then((db) => (windowSets.list = listWindowSets(db)))
    .catch(() => (windowSets.list = []))
    .finally(() => {
      windowSets.busy = false;
      if (project && ui.menu === 'windows') renderPanel();
    });
  return [];
}

// ------------------------------------------------------------ lamps

// Your own saved sets of lamp sizes, from the library.
const lampSets: { list: LampSetRow[] | null; busy: boolean } = { list: null, busy: false };
function lampSetList(): LampSetRow[] {
  if (lampSets.list || lampSets.busy) return lampSets.list ?? [];
  lampSets.busy = true;
  library()
    .then((db) => (lampSets.list = listLampSets(db)))
    .catch(() => (lampSets.list = []))
    .finally(() => {
      lampSets.busy = false;
      if (project && lampsPanel.open) renderPanel();
    });
  return [];
}
// The chassis on the car as the engine has it for what lies behind a lamp: a mark, null for none.
let aroundSent: string | null = null,
  aroundTwice = false;
function aroundMark(): string | null {
  const c = project!.chassis;
  if (!c || !result) return null;
  chassisMeshPlaced(true);
  return shortMark(JSON.stringify([c.frontX, c.wheelbase, c.deck, c.guideAhead, c.front, c.rear, groundZ(), c.stl ? chassisMeshKey(true) : null]));
}
async function sendAround() {
  await chassisStands();
  const mark = aroundMark();
  if (mark === aroundSent) return;
  await call('setAround', { mesh: mark ? chassisAround(project!.chassis!, groundZ(), project!.chassis!.stl ? chassisMeshPlaced(true) : null) : null });
  aroundSent = mark;
}
/** Something asked about the lamps: the engine knows the chassis first. */
async function onLamps<M extends 'lampFit' | 'lampGlass' | 'lampCut'>(method: M, args: WorkerArgs[M]): Promise<EngineAnswers[M]> {
  if (building) await building;
  else if (!loaded && project && result) await rebuild();
  await sendAround();
  return call(method, args);
}
// The car as it was saved: a mark of its steps as they were built. (Undo to that same car, and it is saved again.)
let builtMark: { of: readonly Step[] | null; is: string } = { of: null, is: '' };
function carMark(): string {
  if (builtMark.of !== builtSteps) builtMark = { of: builtSteps, is: shortMark(JSON.stringify(builtSteps.filter((s) => s.enabled).map((s) => [s.type, s.params]))) };
  return builtMark.is;
}
let carSavedAs = '',
  // The Hollow was opened from Lamps: back there when the wall is made.
  masterFrom = false;
async function backToLamps() {
  masterFrom = false;
  const from = project;
  await building;
  if (project !== from || !result || ui.panel !== 'hollow' || !result.results.some((r) => r.state === 'ok' && project!.steps.find((s) => s.id === r.id)?.type === 'hollow')) return;
  actions['final-go']!('lamps');
  toast('The wall is made. Your lamps are as you chose them: make them now.');
}

/** Anvil could not look whether the body is hollow: its windows are not told then either. */
const bodyUnseen = () => winPanelApi.shell() === 'failed' && !winPanel.bodyNow().hollow;
// The Lamps panel itself is in lampspanel.ts.
const lampsPanel = createLampsPanel({
  project: () => project,
  result: () => result,
  built: () => builtSteps,
  busy: () => ui.busy,
  looking: () => ui.pointer === 'look',
  bodyKey: () => winPanel.bodyKey(),
  body() {
    const { hollow, skin, waiting } = winPanel.bodyNow();
    return { hollow, ...(skin ? { skin } : {}), ...(waiting ? { waiting } : {}) };
  },
  openCar() {
    const l = winPanel.list();
    if (l) return l.kind === 'opencar';
    if (winPanel.lookFailed) return false;
    if (!ui.busy) void winPanel.known().then(() => project && lampsPanel.open && renderPanel());
    return null;
  },
  lookFailed: bodyUnseen,
  process: () => printOf().process as PrintIn,
  chassis: aroundMark,
  viewport,
  find: () => onBody('findLamps'),
  windowAt: (q) => onBody('windowAt', q),
  fit: (params) => onLamps('lampFit', { params }),
  lampGlass: (params) => onLamps('lampGlass', { params }),
  lampCut: (params) => onLamps('lampCut', { params }),
  glass: winPanelApi.glass,
  drape: winPanelApi.drape,
  pointsUnder: winPanelApi.pointsUnder,
  outlinesOff: winPanelApi.outlinesOff,
  carry: (was, outlines, spots) => onBody('carry', { was, outlines, spots }),
  wholeBody: winPanelApi.wholeBody,
  showBody: winPanelApi.showBody,
  commit,
  quiet(change) {
    change();
    scheduleSave();
  },
  setStep: setLampsStep,
  section: () => applySection(),
  render: () => renderAll(),
  renderPanel: () => renderPanel(),
  head,
  sec: (id, title, sum, body) => S(id, title, sum, body, { open: false }),
  num: numField,
  icon,
  toast,
  sets: {
    list: lampSetList,
    async save(name, set) {
      await changeLibrary((db) => saveLampSet(db, name, set));
      lampSets.list = listLampSets(await library());
    },
    async remove(id) {
      await changeLibrary((db) => deleteLampSet(db, id));
      lampSets.list = listLampSets(await library());
    },
  },
  async saveGlass(mesh, pieces) {
    return isSaved(await download(`${fileName('stl').replace(/\.stl$/, '')} lamp glass, ${pieces} piece${pieces === 1 ? '' : 's'}.stl`, encodeSTL(mesh, `SlotForge Anvil · lamp glass · ${project!.name}`), 'model/stl'));
  },
  saveCar: () => void actions.export(),
  carSaved: () => carSavedAs === carMark(),
  carWas: () => !!carSavedAs,
  goMaster() {
    winPanelApi.goMaster();
    masterFrom = true;
  },
  goScan() {
    openHollow('scan');
    renderAll();
    masterFrom = true;
  },
  goRepair: () => void actions['final-go']!('fix'),
  goOn: () => (guided() ? actions.gnext('') : actions['final-go']!('posts')),
  viewTurned: (back) => winPanelApi.viewTurned(back),
});
(window as unknown as { __anvilLamps?: () => string }).__anvilLamps = () => JSON.stringify(lampsPanel.state());

// ------------------------------------------------------------ smooth

function smoothOptions() {
  const diag = Math.hypot(...result!.stats.bounds.size);
  ui.smooth ??= { radius: round(diag * 0.03, 1), strength: 3, keepEdges: true };
  return ui.smooth;
}
// Brush strokes go into the last step when it is a Smooth step with the
// same settings; otherwise a new one is added at the end.
function addSmooth({ strokes = [], marks }: { strokes?: SmoothStroke[]; marks?: AreaMark[] }) {
  const o = smoothOptions();
  const params = { strength: o.strength, keepEdges: o.keepEdges, protect: protectActive() };
  commit(() => {
    const last = project!.steps.at(-1) as Step<SmoothParams & { strokes: SmoothStroke[] }> | undefined;
    const same = last?.type === 'smooth' && last.enabled && !last.params.faces && !last.params.marks && !marks && (['strength', 'keepEdges', 'protect'] as const).every((k) => last.params[k] === params[k]);
    if (same) last!.params = { ...last!.params, strokes: [...last!.params.strokes, ...strokes] };
    else project!.steps.push({ id: newId(), type: 'smooth', enabled: true, params: { ...params, strokes, ...(marks ? { marks } : {}) } });
  });
}
function smoothAt(e: PointerEvent, hit = viewport.pick(e)) {
  if (!hit || !drag) return;
  const r = smoothOptions().radius;
  const last = drag.strokes!.at(-1);
  const at = hit.point.toArray().map((x) => round(x, 3)) as Vec3;
  if (last && Math.hypot(...last.at.map((x, k) => x - at[k]!)) < r * 0.4) return;
  drag.strokes!.push({ at, radius: r });
  if (project!.mirror && Math.abs(at[1]) > r * 0.25) drag.strokes!.push({ at: [at[0], -at[1], at[2]], radius: r });
  viewport.marker(hit.point, 0x3b9cff);
}

// ------------------------------------------------------------ masking tape

// The steps that leave what is taped alone (see TAPE_CUTS and TAPE_HOLDS in engine.js).
const TAPE_AWARE = ['windows', 'arches', 'guidecut', 'makeroom', 'lamps', 'hollow', 'delete', 'smooth', 'scansmooth', 'hammer', 'raise', 'chop', 'linecut', 'addshape', 'tube', 'addpart', 'interior', 'slice', 'cutoff', 'floor', 'posts', 'mounts', 'text', 'stamp', 'panellines'];
function tapeOptions() {
  ui.tape ??= { mode: 'tape', radius: round(Math.hypot(...result!.stats.bounds.size) * 0.02, 1) };
  return ui.tape;
}
const tapeStep = () => (project!.steps.find((s) => s.type === 'tape' && s.enabled) ?? null) as Step<{ spots?: TapeSpot[] }> | null;

function tapeAt(e: PointerEvent, hit = viewport.pick(e)) {
  if (!hit || !drag) return;
  const r = tapeOptions().radius;
  const at = hit.point.toArray().map((x) => round(x, 3)) as Vec3;
  const last = drag.spots!.at(-1);
  if (last && Math.hypot(...last.at.map((x, k) => x - at[k]!)) < r * 0.4) return;
  drag.spots!.push({ at, r });
  if (project!.mirror && Math.abs(at[1]) > r * 0.25) drag.spots!.push({ at: [at[0], -at[1], at[2]], r });
  viewport.marker(hit.point, drag.peel ? 0xe5484d : 0xe9c46a);
}

// New tape goes into the Tape step, made if there is none: just before the
// first step that cuts or smooths, so every one of those keeps it.
function addTape(spots: TapeSpot[]) {
  commit((): StepParams | void => {
    const step = tapeStep();
    if (step) return (step.params = { ...step.params, spots: [...(step.params.spots ?? []), ...spots] });
    const at = project!.steps.findIndex((s) => s.enabled && TAPE_AWARE.includes(s.type));
    const fresh = { id: newId(), type: 'tape', enabled: true, params: { spots } };
    if (at < 0) project!.steps.push(fresh);
    else project!.steps.splice(at, 0, fresh);
  });
}

// Tape spots over these triangles of the body as it is now: as wide as the
// tape brush (wider for a very big part, so there are not too many), laid
// over every part of them, big triangles too, with no gaps.
function spotsOver(faces: number[], keep?: (x: number, y: number, z: number) => boolean): TapeSpot[] {
  let r = tapeOptions().radius;
  const P = result!.positions,
    I = result!.indices;
  let spots: TapeSpot[] = [];
  for (let tries = 0; tries < 8; tries++) {
    const gap = r * 0.8;
    const grid = new Map<string, Vec3[]>();
    spots = [];
    const put = (x: number, y: number, z: number) => {
      if (keep && !keep(x, y, z)) return;
      const gi = Math.floor(x / gap), gj = Math.floor(y / gap), gk = Math.floor(z / gap);
      for (let a = gi - 1; a <= gi + 1; a++)
        for (let b = gj - 1; b <= gj + 1; b++)
          for (let c = gk - 1; c <= gk + 1; c++)
            for (const s2 of grid.get(`${a},${b},${c}`) ?? []) if (Math.hypot(s2[0] - x, s2[1] - y, s2[2] - z) < gap) return;
      const at: Vec3 = [round(x, 3), round(y, 3), round(z, 3)];
      const k = `${gi},${gj},${gk}`;
      if (!grid.has(k)) grid.set(k, []);
      grid.get(k)!.push(at);
      spots.push({ at, r });
    };
    for (const f of faces) {
      if (spots.length > 4000) break;
      const a = I[f * 3]! * 3,
        b = I[f * 3 + 1]! * 3,
        c = I[f * 3 + 2]! * 3;
      const len = Math.max(Math.hypot(P[b]! - P[a]!, P[b + 1]! - P[a + 1]!, P[b + 2]! - P[a + 2]!), Math.hypot(P[c]! - P[a]!, P[c + 1]! - P[a + 1]!, P[c + 2]! - P[a + 2]!), Math.hypot(P[c]! - P[b]!, P[c + 1]! - P[b + 1]!, P[c + 2]! - P[b + 2]!));
      const k = Math.max(1, Math.min(60, Math.ceil(len / (gap * 0.5))));
      for (let u = 0; u <= k; u++)
        for (let v = 0; v <= k - u; v++) {
          const w = k - u - v;
          put((P[a]! * w + P[b]! * u + P[c]! * v) / k, (P[a + 1]! * w + P[b + 1]! * u + P[c + 1]! * v) / k, (P[a + 2]! * w + P[b + 2]! * u + P[c + 2]! * v) / k);
        }
    }
    if (spots.length <= 4000) break;
    r *= 1.5;
  }
  return spots;
}

// Lasso and Part: tape (or with Alt, or in Peel off, peel) the triangles
// clicked, or the part of them inside the lasso; both sides with Mirror on.
// The outside too, even with Protect outside on: keeping the outside is what
// tape is for.
function tapeFaces(faces: number[], peel: boolean, keep?: (x: number, y: number, z: number) => boolean) {
  const spots = faces.length ? spotsOver(faces, keep) : [];
  if (!spots.length) return toast(`Nothing of the body there to ${peel ? 'peel' : 'tape'}. Draw round a part of it.`);
  if (project!.mirror) for (const s2 of [...spots]) if (Math.abs(s2.at[1]) > s2.r * 0.25) spots.push({ at: [s2.at[0], -s2.at[1], s2.at[2]], r: s2.r });
  if (peel) return peelTape(spots);
  addTape(spots);
  if (spots[0]!.r > tapeOptions().radius) toast('So big a part is taped with wider tape. Peel off takes it away where you brush.');
}

// Peeling: tape spots the brush passed over come off.
function peelTape(points: TapeSpot[]) {
  const step = tapeStep();
  if (!step) return;
  const keep = (step.params.spots ?? []).filter((t) => !points.some((p) => Math.hypot(...t.at.map((x, k) => x - p.at[k])) < p.r + t.r * 0.5));
  if (keep.length === step.params.spots!.length) return;
  commit(() => (step.params = { ...step.params, spots: keep }));
}

// Brush and Peel off work with the round brush; Lasso and Part do not.
const tapeBrush = () => ['tape', 'peel'].includes(tapeOptions().mode);

// The faces the tape touches on the body as it is now, to show in the colour of tape.
// Round an edge: the edges sharper than the angle set, in orange, so you see
// which edges a stroke will round before you brush.
let roundPv: { key: string; segs: Float32Array } | null = null;
let roundShown = false;
function roundEdgesPreview() {
  const o = roundOptions();
  const key = `${buildToken},${o.angle}`;
  if (roundPv?.key !== key) {
    const P = result!.positions, T = result!.indices, tw = result!.twins, F = T.length / 3;
    const n = new Float32Array(F * 3);
    for (let f = 0; f < F; f++) {
      const a = T[f * 3]! * 3, b = T[f * 3 + 1]! * 3, c = T[f * 3 + 2]! * 3;
      const ux = P[b]! - P[a]!, uy = P[b + 1]! - P[a + 1]!, uz = P[b + 2]! - P[a + 2]!, vx = P[c]! - P[a]!, vy = P[c + 1]! - P[a + 1]!, vz = P[c + 2]! - P[a + 2]!;
      const x = uy * vz - uz * vy, y = uz * vx - ux * vz, z = ux * vy - uy * vx, l = Math.hypot(x, y, z) || 1;
      n[f * 3] = x / l;
      n[f * 3 + 1] = y / l;
      n[f * 3 + 2] = z / l;
    }
    const cosMax = Math.cos((o.angle * Math.PI) / 180), segs: number[] = [];
    for (let e = 0; e < tw.length; e++) {
      const t = tw[e]!;
      if (t < e) continue; // open edges stay where they are, so they are not shown
      const f = Math.floor(e / 3), g = Math.floor(t / 3);
      if (n[f * 3]! * n[g * 3]! + n[f * 3 + 1]! * n[g * 3 + 1]! + n[f * 3 + 2]! * n[g * 3 + 2]! > cosMax) continue;
      const a = T[e]!, b = T[f * 3 + ((e % 3) + 1) % 3]!;
      segs.push(P[a * 3]!, P[a * 3 + 1]!, P[a * 3 + 2]!, P[b * 3]!, P[b * 3 + 1]!, P[b * 3 + 2]!);
    }
    roundPv = { key, segs: Float32Array.from(segs) };
  }
  return roundPv.segs;
}
// The sharp edges under the brush, as orange lines: the ones a stroke there rounds.
function roundEdgesAt(hit: PickHit | null) {
  if (!hit || !result) {
    if (roundShown) viewport.markEdges(null);
    roundShown = false;
    return;
  }
  const all = roundEdgesPreview(), r = roundOptions().radius, p = hit.point, near: number[] = [];
  for (let i = 0; i < all.length; i += 6) {
    const da = Math.hypot(all[i]! - p.x, all[i + 1]! - p.y, all[i + 2]! - p.z), db = Math.hypot(all[i + 3]! - p.x, all[i + 4]! - p.y, all[i + 5]! - p.z);
    if (da <= r || db <= r) for (let k = 0; k < 6; k++) near.push(all[i + k]!);
  }
  viewport.markEdges(near.length ? Float32Array.from(near) : null);
  roundShown = true;
}
function tapePreview() {
  const spots = tapeStep()?.params.spots ?? [];
  if (!spots.length) return null;
  return { faces: touchedFaces(result!, spots), color: [0.91, 0.76, 0.42] as number[] };
}

function panelTape(editing?: Step<{ spots?: TapeSpot[] }>) {
  const o = tapeOptions(),
    u = project!.units;
  const step = editing ?? tapeStep();
  const n = step?.params.spots?.length ?? 0;
  const at = step ? project!.steps.indexOf(step) : -1;
  // Steps that cut or smooth but come before the tape: they do not keep it.
  const before = at < 0 ? [] : project!.steps.slice(0, at).filter((s) => s.enabled && TAPE_AWARE.includes(s.type));
  const diag = Math.hypot(...result!.stats.bounds.size);
  return `${head('Masking tape', 'Tape over parts the tools must leave alone, such as a mirror by a window, a spoiler or a fin.')}
    ${before.length ? `<div class="note warn">${before.map((s) => esc(stepName(s))).join(', ')} ${before.length === 1 ? 'comes' : 'come'} before the tape, so ${before.length === 1 ? 'it does' : 'they do'} not keep it.<button class="btn sm" data-act="tape-first">Put the tape first</button></div>` : ''}
    <span class="seg">${[
      ['tape', 'Brush', 'Paint the tape on'],
      ['lasso', 'Lasso', 'Draw round a part to tape it all'],
      ['part', 'Part', 'Click a part to tape the whole of it'],
      ['peel', 'Peel off', 'Brush the tape off (or hold Alt with any of the others)'],
    ]
      .map(([v, n, t]) => `<button data-act="tape-mode" data-v="${v}" class="${o.mode === v ? 'on' : ''}" title="${t}">${n}</button>`)
      .join('')}</span>
    <div class="hint">${
      {
        tape: 'Paint over the part with the left mouse button.',
        lasso: 'Draw round the part with the left mouse button: what faces you inside the line is taped.',
        part: 'Click a part that is a piece of its own, such as a mirror or a wing: all of it is taped.',
        peel: 'Brush over tape to take it off.',
      }[o.mode] ?? ''
    }${o.mode === 'peel' ? '' : ' Hold Alt to peel instead.'}${project!.mirror ? ' Mirror is on: the other side too.' : ''}</div>
    ${S(
      'brush',
      'Tape width',
      fmtLen(o.radius * 2, u, 1),
      `<div class="f">Tape width<div class="row"><input type="range" data-field="tape-radius" min="0.5" max="${round(diag * 0.1, 0)}" step="0.5" value="${o.radius}"><span class="mono" id="tape-radius-val">${fmtLen(o.radius * 2, u, 1)}</span></div></div>
    <div class="hint">The brush, and how far past the edge of a lassoed part the tape reaches.</div>`,
    )}
    <div class="row"><span class="hint">${n} taped spot${n === 1 ? '' : 's'}</span>${n ? '<button class="btn sm ghost" data-act="tape-clear">Peel it all off</button>' : ''}</div>
    ${ui.pointer === 'tape' ? '<button class="btn sm" data-act="pointer" data-v="look">Done taping</button>' : `<button class="btn primary sm" data-act="pointer" data-v="tape">${icon('tape')}Start taping</button>`}
    ${about(
      '<div class="hint">Hollow, window cuts, wheel arches, guide room, lamps, Clean out and Delete keep what is taped. Smooth, Smooth scan and Hammer leave it as it is.</div>',
      '<div class="hint">A part already cut away comes back when you tape where it was: the steps are done again with the tape on.</div>',
    )}`;
}

function panelSmooth(editing?: Step<SmoothParams & { strokes: SmoothStroke[] }>) {
  const o = smoothOptions(),
    u = project!.units;
  const diag = Math.hypot(...result!.stats.bounds.size);
  const brushing = ui.pointer === 'smooth';
  if (editing)
    return `${head('Smooth', `This step smooths ${editing.params.marks ? 'the area you selected' : editing.params.faces ? `${runCount(editing.params.faces).toLocaleString()} selected triangles` : `${editing.params.strokes.length} brush spots`}, strength ${editing.params.strength}${editing.params.keepEdges ? ', sharp edges kept' : ''}${editing.params.protect ? ', outside protected' : ''}.`)}
      <div class="note">To smooth differently, switch it off or remove it and smooth again.</div><button class="btn ghost sm" data-act="stop-edit">Done</button>`;
  return `${head('Smooth', 'Brush over the body to smooth it, or smooth what you selected.')}
    ${S(
      'brush',
      'Brush',
      `${fmtLen(o.radius, u, 1)} · strength ${o.strength}${o.keepEdges ? ' · edges kept' : ''}`,
      `<div class="f">Brush size<div class="row"><input type="range" data-field="smooth-radius" min="${round(diag * 0.005, 1)}" max="${round(diag * 0.15, 1)}" step="0.5" value="${o.radius}"><span class="mono" id="smooth-radius-val">${fmtLen(o.radius, u, 1)}</span></div></div>
    <div class="f">Strength<div class="row"><input type="range" data-field="smooth-strength" min="1" max="10" step="1" value="${o.strength}"><span class="mono" id="smooth-strength-val">${o.strength}</span></div></div>
    <label class="chk"><input type="checkbox" data-field="smooth-edges" ${o.keepEdges ? 'checked' : ''}>Keep sharp edges (creases and panel lines)</label>
    ${protectActive() ? '<div class="hint">Protect the outside is on: only the inside of the wall is smoothed.</div>' : ''}`,
    )}
    <div class="row">${brushing ? '<button class="btn sm" data-act="pointer" data-v="look">Put the brush down</button>' : `<button class="btn primary sm" data-act="pointer" data-v="smooth">${icon('smooth')}Pick up the brush</button>`}
      <button class="btn sm" data-act="smooth-sel"${selectedCount ? '' : ' disabled'}>Smooth the selection (${selectedCount.toLocaleString()})</button></div>
    ${about('<div class="hint">Sharp edges stay unless you untick that. Each stroke rebuilds the body. Smoothing comes after everything else, so it works on the body as you see it.</div>')}`;
}

// ------------------------------------------------------------ blueprints

const BP_VIEWS: [BlueprintView, string][] = [['side', 'Side'], ['top', 'Top'], ['front', 'Front'], ['rear', 'Rear']];
let blueprintView: BlueprintView = 'side';
// Size by the wheels: the clicks on the picture so far. Pull: the spot on the body taken hold of.
let bpMarks: { across: number; up: number }[] = [];
let bpPullAt: Vec3 | null = null;
// Line up by itself: what it last found, per view (shown in the panel until the picture changes).
const bpFitNote: Partial<Record<BlueprintView, string>> = {};
let bpPullRadius = 0;
const bpPullHead = () => (bpPullRadius ||= round(Math.hypot(...result!.stats.bounds.size) * 0.08, 1));
// What the two clicks are matched to: the body's wheel centres (side, top), or its width (front, rear).
function bpTarget(v: BlueprintView): { length: number; mid: number; what: string } | null {
  const b = result!.stats.bounds;
  if (v === 'front' || v === 'rear') return { length: b.size[1]!, mid: 0, what: 'the widest points of the car' };
  const a = lookup('arches');
  if (a?.arches.length !== 2) return null;
  const cx = (b.min[0]! + b.max[0]!) / 2;
  return { length: a.arches[1]!.x - a.arches[0]!.x, mid: (a.arches[0]!.x + a.arches[1]!.x) / 2 - cx, what: 'the two wheel centres' };
}

// The blueprints, shown behind the body in their views.
function showBlueprints() {
  viewport.setBlueprints(Object.entries(project?.blueprints ?? {}).map(([view, b]) => ({ view: view as BlueprintView, ...b! })));
}

function panelBlueprint() {
  const v = blueprintView,
    b = project!.blueprints?.[v],
    u = project!.units;
  const views = `<span class="seg">${BP_VIEWS.map(([k, n]) => `<button data-act="bp-view" data-v="${k}" class="${v === k ? 'on' : ''}">${n}${project!.blueprints?.[k] ? ' ●' : ''}</button>`).join('')}</span>`;
  const settings = b
    ? `<div class="hint">${esc(b.fileName)}</div>
    <div class="f">Size<div class="row"><input type="range" data-field="bp-size" min="0.5" max="2" step="0.005" value="${b.size}"><span class="mono" id="bp-size-val">${Math.round(b.size * 100)}%</span></div></div>
    <div class="f">Move across<div class="row"><input type="range" data-field="bp-dx" min="-40" max="40" step="0.1" value="${b.dx}"><span class="mono" id="bp-dx-val">${fmtLen(b.dx, u, 1)}</span></div></div>
    <div class="f">Move up<div class="row"><input type="range" data-field="bp-dy" min="-30" max="30" step="0.1" value="${b.dy}"><span class="mono" id="bp-dy-val">${fmtLen(b.dy, u, 1)}</span></div></div>
    <div class="f">See-through<div class="row"><input type="range" data-field="bp-opacity" min="0.1" max="1" step="0.05" value="${b.opacity}"><span class="mono" id="bp-opacity-val">${Math.round(b.opacity * 100)}%</span></div></div>
    <label class="chk"><input type="checkbox" data-field="bp-flip" ${b.flip ? 'checked' : ''}>Turn it round (nose the other way)</label>
    <label class="chk"><input type="checkbox" data-field="bp-over" ${b.over ? 'checked' : ''}>Show it over the body, see-through</label>
    <label class="chk"><input type="checkbox" data-field="bp-outline" ${b.outline ? 'checked' : ''}>Show the body as its outline only</label>
    <div class="row"><button class="btn sm" data-act="view" data-v="${v}">Look from the ${v}</button><button class="btn sm" data-act="bp-load">Another picture…</button><button class="btn sm ghost" data-act="bp-remove">Remove</button></div>`
    : `<div class="row"><button class="btn primary sm" data-act="bp-load">${icon('open')}Load a picture for the ${v}…</button></div>
    <div class="hint">A drawing or a straight-on photo of the real car from the ${v}: PNG, JPG or WebP.</div>`;
  const target = b ? bpTarget(v) : null;
  const auto = b
    ? `<div class="row"><button class="btn sm primary" data-act="bp-auto">${icon('ruler')}Line it up by itself</button></div>
    <div class="hint">Anvil finds the car in the picture and sizes and moves it to match the body. Fine-tune it with the sliders, or size it by the wheels below.</div>${bpFitNote[v] ? `<div class="note">${esc(bpFitNote[v]!)}</div>` : ''}`
    : '';
  const fit = b
    ? ui.pointer === 'bpwheel'
      ? `<div class="note">Click ${target?.what ?? 'the two points'} on the picture: ${bpMarks.length} of 2.</div><button class="btn sm ghost" data-act="pointer" data-v="look">Cancel</button>`
      : `<div class="hint">Click ${v === 'front' || v === 'rear' ? 'the widest points of the car' : 'the two wheel centres'} on the picture, and Anvil sizes and moves it to match the body${v === 'front' || v === 'rear' ? "'s width" : "'s wheelbase"}.</div>
    <button class="btn sm" data-act="bp-wheels"${target ? '' : ' disabled'}>${icon('ruler')}${v === 'front' || v === 'rear' ? 'Mark its widest points' : 'Mark its wheel centres'}</button>${target ? '' : '<div class="hint">Finding the wheel arches of the body… try again in a moment.</div>'}`
    : '';
  const pull = b
    ? `<div class="hint">Press on a spot of the body and drag it to where it is on the picture (or click the spot, then click its place): the area round it moves there, the rest following smoothly. Each pull is a Hammer step, so Undo takes it back.</div>
    <div class="f">Head size<div class="row"><input type="range" data-field="bp-pull-radius" min="${round(Math.hypot(...result!.stats.bounds.size) * 0.01, 1)}" max="${round(Math.hypot(...result!.stats.bounds.size) * 0.3, 1)}" step="0.5" value="${bpPullHead()}"><span class="mono" id="bp-pull-radius-val">${fmtLen(bpPullHead(), u, 1)}</span></div></div>
    ${ui.pointer === 'bppull' ? `<div class="note">${bpPullAt ? 'Now click where that spot is on the picture.' : 'Press on a spot of the body and drag it to the picture.'}</div><button class="btn sm ghost" data-act="pointer" data-v="look">Done</button>` : `<button class="btn sm primary" data-act="bp-pull">${icon('move')}Pull to the picture</button>`}`
    : '';
  return `${head('Blueprint', 'A picture of the real car behind the body, to check and fix its shape and proportions.')}
    ${views}
    ${S('picture', `From the ${v}`, b ? `${Math.round(b.size * 100)}%` : 'none', settings, { open: true })}
    ${b ? S('auto', 'Line it up', '', auto, { open: true }) : ''}
    ${b ? S('fit', 'Size it by the wheels', '', fit, { open: true }) : ''}
    ${b ? S('pull', 'Pull the body to it', '', pull, { open: true }) : ''}
    ${about('<div class="hint">The picture starts as wide as the body is long (side and top) or wide (front and rear). Set its size and move it until the wheels, or the ends of the car, line up. It shows only when you look from its side, behind the body. It never changes the body, is kept with it, and goes into the project file.</div>')}`;
}

function setBlueprint(change: Partial<Blueprint> | null) {
  const v = blueprintView;
  project!.blueprints ??= {};
  if (!change) delete project!.blueprints[v];
  else project!.blueprints[v] = { ...project!.blueprints[v]!, ...change };
  scheduleSave();
  showBlueprints();
}

// ------------------------------------------------------------ eraser

// Repair › Eraser: pick triangles with a shape that suits (a circle or square
// of a set size, a box, a freehand line, single faces or one panel) and erase
// them, leaving the hole open or patching it over.
const ERASERS: [string, string, string][] = [
  ['brush', 'Circle', 'Drag over the body.'],
  ['square', 'Square', 'Drag over the body.'],
  ['rect', 'Box', 'Drag a box on the screen.'],
  ['lasso', 'Freehand', 'Draw round an area.'],
  ['face', 'Faces', 'Click triangles one by one.'],
  ['connected', 'One panel', 'Click a panel: it stops at its sharp edges.'],
];
/** How thick a wall the Eraser goes through, to start with (mm). */
const ERASE_WALL = 5;
/** The Eraser takes the inside of the wall along. (With Protect the outside on it stays on the inside.) */
const erasesWall = () => !!ui.eraseWall && !protectActive();
const eraseWallMax = () => ui.eraseWallMax ?? ERASE_WALL;
const wallMaxField = (field: string, mm: number) => `<div class="f">Goes through a wall of up to<div class="row">${numField(field, round(toUnits(mm, project!.units), project!.units === 'mm' ? 2 : 3), project!.units, 'any', 'min="0"')}</div><span class="hint">Measured the way you look. Where the body is thicker, the cut ends about as deep as beside it.</span></div>`;
function panelEraser() {
  const u = project!.units;
  const on = ERASERS.find(([t]) => t === ui.pointer);
  const sized = ui.pointer === 'brush' || ui.pointer === 'square';
  const facingKey = ui.pointer === 'face' ? null : ui.pointer;
  const facing = facingKey ? ui.frontOnly[facingKey] !== false && (facingKey !== 'brush' || ui.frontOnly.brush) : false;
  return `${head('Eraser', 'Pick the triangles to erase with the shape that suits, then erase them: leave the hole open, or patch it over.')}
    <span class="seg wrap">${ERASERS.map(([t, n]) => `<button data-act="erase-shape" data-v="${t}" class="${ui.pointer === t ? 'on' : ''}">${n}</button>`).join('')}</span>
    ${on ? `<div class="hint">${on[2]} Shift adds, Alt takes away.</div>` : '<div class="hint">Pick a shape to start.</div>'}
    ${sized ? `<div class="f">Size<div class="row"><input type="range" data-field="brush" min="0.5" max="30" step="0.5" value="${ui.brush}"><span class="mono" id="brush-val">${fmtLen(ui.brush, u, 1)}</span></div></div>` : ''}
    ${ui.pointer === 'connected' ? `<div class="f">Sharper than<div class="row"><input type="range" data-field="panel-angle" min="5" max="60" step="1" value="${ui.panelAngle || 25}"><span class="mono" id="panel-angle-val">${ui.panelAngle || 25}°</span></div></div>` : ''}
    ${facingKey ? `<label class="chk"><input type="checkbox" data-field="front-only" ${facing ? 'checked' : ''}>Only surfaces facing me</label>` : ''}
    <div><div class="big-num" data-count="sel">${selectedCount.toLocaleString()}</div><div class="hint">triangles picked${project!.mirror ? ', mirrored across the centre line' : ''}</div></div>
    <div class="row"><button class="btn sm" data-act="sel-grow"${selectedCount ? '' : ' disabled'}>Grow</button><button class="btn sm" data-act="sel-shrink"${selectedCount ? '' : ' disabled'}>Shrink</button><button class="btn sm ghost" data-act="sel-clear">Clear</button></div>
    <div class="row"><button class="btn primary sm" data-act="sel-delete"${selectedCount ? '' : ' disabled'}>${icon('trash')}Erase, leave open</button><button class="btn sm" data-act="sel-delete" data-v="smooth"${selectedCount && !erasesWall() ? '' : ' disabled'}>Erase and patch</button></div>
    <label class="chk"><input type="checkbox" data-field="erase-wall" ${erasesWall() ? 'checked' : ''}${protectActive() ? ' disabled' : ''}>Through the whole wall</label>
    ${erasesWall() ? wallMaxField('erase-wall-max', eraseWallMax()) : ''}
    ${protectActive() ? '<div class="hint">Protect outside is on: only the inside of the body can be picked. Switch it off (on the left) to erase on the outside.</div>' : ''}
    ${about('<div class="hint">Erasing takes away only what you see of the area, up to the line you drew, so on a hollowed body it opens one skin. Tick <b>Through the whole wall</b> for an opening right through it: it is cut straight on, the way you look, so look straight at the wall. The other side of the car stays whole. To open a window right through the wall with a clean edge, use <b>Windows</b>. For a headlight or a taillight, use <b>Lamps</b>.</div>', '<div class="row"><button class="btn sm ghost" data-act="tool" data-v="windows">Go to Windows…</button></div>')}`;
}

// ------------------------------------------------------------ raise or sink

// What was drawn for the area: kept with the step, for cars with large triangles.
const drawnArea = new DrawnArea();
/** A length of this tool. In inches three decimals: with fewer, half the settings read the same. */
const raiseLen = (v: number, digits: number) => fmtLen(v, project!.units, project!.units === 'in' ? 3 : digits);
/** What the engine says of a step, in the project's units. */
const inUnits = (html: string) => (project!.units === 'in' ? html.replace(/(\d+(?:\.\d+)?) mm(?![\w³])/g, (_, v: string) => fmtLen(Number(v), 'in', 3)) : html);
function raiseOptions() {
  ui.raise ??= { out: true, by: 0.5, soft: 2 };
  return ui.raise;
}

function panelRaise(editing?: Step<RaiseParams>) {
  const o = raiseOptions(),
    u = project!.units;
  if (editing)
    return `${head('Raise or sink', `This step moves ${(editing.params.area ? editing.params.area.length / 9 : runCount(editing.params.faces ?? [])).toLocaleString()} triangles ${editing.params.by >= 0 ? 'out' : 'in'} by ${raiseLen(Math.abs(editing.params.by), 2)}${editing.params.soft ? `, with a ${raiseLen(editing.params.soft, 1)} soft edge` : ''}.`)}
      ${madeWarnings('raise', editing)}
      <div class="note">To change it, undo or remove the step, then select and raise again.</div><button class="btn ghost sm" data-act="stop-edit">Done</button>`;
  return `${head('Raise or sink', 'Select an area first, then push it out or in: a bonnet bulge, side skirts, a lip, or a recess for a number plate.')}
    ${madeWarnings('raise')}
    ${S(
      'how',
      'How far',
      `${o.out ? 'out' : 'in'} ${raiseLen(o.by, 2)} · soft edge ${raiseLen(o.soft, 1)}`,
      `<span class="seg"><button data-act="raise-way" data-v="out" class="${o.out ? 'on' : ''}">Out</button><button data-act="raise-way" data-v="in" class="${o.out ? '' : 'on'}">In</button></span>
    <div class="f">Distance<div class="row"><input type="range" data-field="raise-by" min="0.05" max="5" step="0.05" value="${o.by}"><span class="mono" id="raise-by-val">${raiseLen(o.by, 2)}</span></div></div>
    <div class="f">Soft edge<div class="row"><input type="range" data-field="raise-soft" min="0" max="10" step="0.25" value="${o.soft}"><span class="mono" id="raise-soft-val">${raiseLen(o.soft, 1)}</span></div></div>
    <div class="hint">The soft edge blends the change into the panel round it. At 0 it is a real step with straight sides: a panel set proud, or a recess.</div>`,
      { open: true },
    )}
    ${S(
      'area',
      'The area',
      `${selectedCount.toLocaleString()} triangles`,
      `<span class="seg">${[['brush', 'Brush'], ['lasso', 'Lasso'], ['connected', 'One panel']].map(([t, n]) => `<button data-act="raise-pick" data-v="${t}" class="${ui.pointer === t ? 'on' : ''}">${n}</button>`).join('')}</span>
    ${ui.pointer === 'brush' ? `<div class="f">Brush size<div class="row"><input type="range" data-field="brush" min="0.5" max="30" step="0.5" value="${ui.brush}"><span class="mono" id="brush-val">${fmtLen(ui.brush, u, 1)}</span></div></div>` : ''}
    <div class="row"><button class="btn sm" data-act="sel-grow"${selectedCount ? '' : ' disabled'}>Grow</button><button class="btn sm" data-act="sel-shrink"${selectedCount ? '' : ' disabled'}>Shrink</button><button class="btn sm ghost" data-act="sel-clear">Clear</button></div>
    <div class="hint">Shift adds, Alt takes away.${ui.pointer === 'connected' ? ' Took too much? Use Brush or Lasso.' : ''}${firstHollow() >= 0 ? ' While this is open the body is shown without Hollow, so you select and raise its outside; the wall is built again behind it.' : ''}</div>`,
      { open: true },
    )}
    <div class="row"><button class="btn primary sm" data-act="raise-apply"${selectedCount ? '' : ' disabled'}>${icon('move')}${o.out ? 'Raise' : 'Sink'} the area (<span data-count="sel">${selectedCount.toLocaleString()}</span>)</button></div>
    ${about('<div class="hint">The selected area moves the whole way, along the facing of the surface, and the panel round it follows over the soft edge. Round the edge of a thin panel its other face is left alone, and anything under masking tape stays.</div>')}`;
}

// Chop top: the rear axle, model X (from the wheel arches; else three
// quarters of the way back), which the body turns about to rake it.
function chopPivot() {
  const b = result!.stats.bounds,
    a = lookup('arches');
  return a?.arches.length === 2 ? round(a.arches[1]!.x, 3) : round(b.min[0]! + b.size[0]! * 0.78, 3);
}
/**
 * The windows as they lie on the body in the view: those of the Windows step, else those Anvil found. The step's may
 * lie on another body (the chopped one, while the Chop itself is left out to be changed): then what Anvil found on
 * this one counts first, and the others (the user's own outlines, or nothing looked for here) are moved back.
 */
function windowsInView(): { role?: string; points: readonly Vec3[] }[] {
  const { windows = [], on } = (windowsStep()?.params ?? {}) as { windows?: StepWindow[]; on?: string };
  if (windows.length && (!on || on === winPanel.bodyMark())) return windows;
  const list = (winPanel.list()?.windows ?? []).filter((w) => w.outline && !w.guess && !(windows.length && (w.own || w.changed))), was = on ? madeOn.get(on) : undefined;
  const others = was ? toCarry(windows).filter((w) => !list.some((x) => x.key === w.id.split('/')[0])) : [];
  return [...list.map((w) => ({ role: w.role, points: w.outline!.points })), ...takenBack(others, was)];
}
// Those the engine has to move back: asked once for each body, and there a moment later.
let backed: { key: string; windows: { role?: string; points: readonly Vec3[] }[]; run: Promise<void> | null } = { key: '', windows: [], run: null };
function takenBack(windows: readonly StepWindow[], was: Step[] | undefined): typeof backed.windows {
  if (!windows.length || !was || ui.busy || building) return [];
  const key = `${buildToken}|${windows.map((w) => w.id).join()}|${JSON.stringify(windows.map((w) => w.points))}`;
  if (backed.key !== key) {
    const mine: typeof backed = (backed = { key, windows: [], run: null });
    mine.run = onBody('carry', { was, outlines: windows.map(stepOutline), spots: [] }).then(
      ({ outlines }) => {
        mine.windows = outlines.map((o, i) => ({ role: windows[i]!.role, points: o.points }));
        if (backed === mine && ui.panel === 'chop') renderPanel();
      },
      (e: Error) => toast(`Anvil could not move the windows back to look at them: ${e.message}`, 'bad'),
    ).finally(() => (mine.run = null));
  }
  return backed.windows;
}
// Chop top, Find the lines (Anvil 2.0): the side windows' openings (from the
// openings list, else the windows drawn in Windows): the window line just
// under their lowest point, the roof edge just over their highest.
function chopFindLines(): { belt: number; top: number } | null {
  const b = result!.stats.bounds,
    half = b.size[1]! / 2,
    zmid = (b.min[2]! + b.max[2]!) / 2;
  const loops: ArrayLike<number>[] = [];
  for (const o of lookup('openings') ?? []) loops.push(o.points);
  for (const w of windowsInView()) if (!w.role || w.role === 'side') loops.push(w.points.flat());
  let lo = Infinity, hi = -Infinity;
  for (const pts of loops) {
    let side = 0, n = 0, zl = Infinity, zh = -Infinity, xl = Infinity, xh = -Infinity;
    for (let i = 0; i + 2 < pts.length; i += 3) {
      n++;
      if (Math.abs(pts[i + 1]!) > half * 0.5) side++;
      zl = Math.min(zl, pts[i + 2]!), zh = Math.max(zh, pts[i + 2]!), xl = Math.min(xl, pts[i]!), xh = Math.max(xh, pts[i]!);
    }
    // A side window: on the side, above the middle, longer than high, not tiny.
    if (!n || side < n * 0.7 || zl < zmid - b.size[2]! * 0.1 || xh - xl < b.size[0]! * 0.08) continue;
    lo = Math.min(lo, zl), hi = Math.max(hi, zh);
  }
  // On a closed body (hollowed) there are no openings to read: look through it
  // from the side instead. Along the middle of the car, rays from the side at
  // each height: where one goes in past the side (through a window) above the
  // middle, that height is in the windows.
  if (!Number.isFinite(lo) && result) {
    const cast = rayCaster(result.positions, result.indices);
    let zl = Infinity, zh = -Infinity;
    for (let xi = 1; xi <= 9; xi++) {
      const x = b.min[0]! + (b.size[0]! * (2 + xi)) / 13;
      for (let z = zmid; z <= b.max[2]!; z += 0.1) {
        const t = cast([x, b.min[1]! - 5, z], [0, 1, 0]);
        // Through a window: the first thing met is well inside the side (the cabin, the far side), or nothing.
        if (!Number.isFinite(t) || b.min[1]! - 5 + t > b.min[1]! + half * 0.5) (zl = Math.min(zl, z)), (zh = Math.max(zh, z));
      }
    }
    if (Number.isFinite(zl) && zh - zl > 1) (lo = zl), (hi = zh);
  }
  if (!Number.isFinite(lo) || hi - lo < 1) return null;
  return { belt: round(lo - 0.3, 2), top: round(hi + 0.3, 2) };
}
// Keep the windscreen's rake: how far the windscreen's front edge goes along
// per mm up (seen from the side), between the two lines.
function windscreenLean(belt: number, top: number): number {
  const cap = (v: number) => Math.max(-5, Math.min(5, v));
  // The windscreen's own outline, where Anvil knows it: from the middle of its lower edge to that of its upper edge.
  const known = windowsInView().find((w) => w.role === 'windscreen')?.points;
  if (known?.length) {
    const zs = known.map((p) => p[2]), lo = Math.min(...zs), hi = Math.max(...zs);
    const end = (z: number) => known.filter((p) => Math.abs(p[2] - z) < (hi - lo) * 0.2).reduce((a, p) => (p[0] < a[0] ? p : a));
    const a = end(lo), b = end(hi);
    if (hi - lo > 1) return cap((b[0] - a[0]) / (b[2] - a[2]));
  }
  const P = result!.positions;
  const levels = 8, xs: number[] = [];
  for (let k = 0; k <= levels; k++) {
    const z = belt + ((top - belt) * k) / levels;
    let x = Infinity;
    for (let i = 0; i < P.length; i += 3) if (Math.abs(P[i + 2]! - z) < (top - belt) / levels / 2) x = Math.min(x, P[i]!);
    xs.push(x);
  }
  const ok = xs.map((x, k) => [x, belt + ((top - belt) * k) / levels] as const).filter(([x]) => Number.isFinite(x));
  if (ok.length < 3) return 0;
  // The middle one of all slopes between two levels: the bonnet or a mirror at one level does not count.
  const slopes = ok.flatMap(([x, z], i) => ok.slice(i + 1).map(([x2, z2]) => (x2 - x) / (z2 - z))).sort((a, b) => a - b);
  return cap(slopes[slopes.length >> 1]!);
}

/** The Chop the menu opens: the last one that is on. */
const chopStep = () => project!.steps.findLast((s) => s.type === 'chop' && s.enabled) as Step<ChopParams> | undefined;
/**
 * Undo, Stop or a step taken away can leave Chop top open without its step: it goes on with that step when it is still
 * there, else with the Chop the menu opens, unless a second one was asked for. at: the step it was on.
 */
function chopStays(at: string | null = null) {
  if (ui.panel !== 'chop' || ui.editStep) return;
  const steps = project!.steps, there = steps.find((s) => s.id === at && s.type === 'chop') ?? chopStep();
  if (!there) ui.chopAgain = false;
  else if (!ui.chopAgain) ui.editStep = there.id;
}
function chopOptions(editing?: Step<ChopParams>) {
  const b = result!.stats.bounds, was = JSON.stringify((editing ?? chopStep())?.params);
  // (Also when the step itself changed, or for a second Chop the one it starts from: Undo.)
  if (editing && (ui.chop?.editingId !== editing.id || ui.chop.was !== was)) ui.chop = { ...editing.params, editingId: editing.id, was };
  else if (!editing && (!ui.chop || ui.chop.editingId || ui.chop.was !== was || (ui.chop.early && builtKey === quickKey()))) {
    const h = b.size[2]!, last = chopStep()?.params;
    // (On top of another Chop: that one's lines, the roof edge as far down as the roof came.)
    const belt = last?.belt ?? round(b.min[2]! + h * 0.6, 2), top = last ? round(Math.max(belt + 1, last.top - Math.min(last.front, last.rear)), 2) : round(b.min[2]! + h * 0.88, 2);
    ui.chop = { belt, top, front: 0, rear: 0, rake: 0, pivot: chopPivot(), editingId: null, was, early: builtKey !== quickKey() };
  }
  return ui.chop!;
}
// The masking tape the chop sees: the Tape steps before it (or before where a new one goes).
function chopTape(): TapeSpot[] {
  const steps = project!.steps, editing = steps.findIndex((s) => s.id === ui.chop?.editingId);
  const at = editing >= 0 ? editing : steps.findIndex((s) => CHOP_BEFORE.has(s.type));
  return (at < 0 ? steps : steps.slice(0, at)).filter((s) => s.enabled && s.type === 'tape').flatMap((s) => ((s.params as { spots?: TapeSpot[] }).spots ?? []));
}
/** How far the roof comes forward per mm it comes down. */
const chopLean = (o: NonNullable<typeof ui.chop>) => {
  if (o.keepRake === false || !(o.front || o.rear)) return 0;
  // (The same lines: the slope the step has. Measured again it could differ a little, and move a roof nobody touched.)
  const was = project!.steps.find((s) => s.id === o.editingId)?.params as ChopParams | undefined;
  return was?.lean && was.belt === round(o.belt, 3) && was.top === round(o.top, 3) ? was.lean : round(windscreenLean(o.belt, o.top), 4);
};
// The preview: the shown body moved exactly as the step will, and the band.
function chopPreview() {
  // (The body in the view is still the one with this Chop in it: it is built without it first.)
  if (!result || !chopOpen() || !ui.chop || builtKey !== quickKey()) {
    viewport.previewWarp(null);
    viewport.bandGuide(null);
    return;
  }
  const o = ui.chop,
    b = result.stats.bounds;
  viewport.bandGuide([o.belt, o.top]);
  try {
    checkChop(o);
    // (The preview leans the roof forward as the step will.)
    const lean = chopLean(o);
    // (What is under the tape is not lowered, and the metal eases down round it, as in the step.)
    viewport.previewWarp(o.front || o.rear || o.rake ? chopMover({ ...o, ...(lean ? { lean } : {}) }, b.min[0]!, b.max[0]!, chopTape()) : null);
  } catch {
    viewport.previewWarp(null);
  }
}
function panelChop(editing?: Step<ChopParams>) {
  const o = chopOptions(editing),
    b = result!.stats.bounds,
    u = project!.units,
    lo = round(b.min[2]!, 2),
    hi = round(b.max[2]!, 2),
    room = Math.max(0, o.top - o.belt - 0.5);
  queueMicrotask(chopPreview);
  const slider = (field: string, label: string, min: number, max: number, step: number, v: number, d = 2) =>
    `<div class="f">${label}<div class="row"><input type="range" data-field="${field}" min="${min}" max="${max}" step="${step}" value="${v}"><span class="mono" id="${field}-val">${fmtLen(v, u, d)}</span></div></div>`;
  const arches = lookup('arches')?.arches.length === 2;
  return `${head(editing ? 'Change chop top' : 'Chop top', 'Bring the roof down by cutting the pillars shorter, as with a real chopped roof, and rake the body nose down.')}
    ${chopTape().length ? '<div class="note">Parts under masking tape are not lowered: the metal round them eases down to the rest. Rake turns the whole car, those parts too.</div>' : ''}
    ${S('band', 'The windows', `${fmtLen(o.belt - lo, u, 1)} to ${fmtLen(o.top - lo, u, 1)} up`, `<div class="row"><button class="btn sm" data-act="chop-find">${icon('target')}Find the lines</button></div>${slider('chop-belt', 'Window line (blue)', lo, hi, 0.05, o.belt)}${slider('chop-top', 'Roof edge (red)', lo, hi, 0.05, o.top)}
    <div class="hint">Look from the side and set the blue level just under the side windows and the red one just over them. Below blue nothing moves; above red the roof moves down whole; the pillars in between get shorter.</div>`, { open: true })}
    ${S('lower', 'Lower the roof', `${fmtLen(o.front, u, 1)} front · ${fmtLen(o.rear, u, 1)} rear`, `${slider('chop-front', 'At the front', 0, round(room, 2), 0.05, Math.min(o.front, room))}${slider('chop-rear', 'At the rear', 0, round(room, 2), 0.05, Math.min(o.rear, room))}
    <div class="row"><button class="btn sm ghost" data-act="chop-same">Rear the same as front</button></div>
    <label class="chk"><input type="checkbox" data-field="chop-keeprake" ${o.keepRake !== false ? 'checked' : ''}>Keep the windscreen's rake</label>
    <div class="hint">On: as the roof comes down it also comes forward along the windscreen's slope, so the windscreen keeps its angle, as in a real chop (the rear window gets a little steeper). Off: the pillars only get shorter, and the windscreen stands steeper.</div>
    <div class="hint">Lower the front more than the rear to slant the roof down to the windscreen, or the other way. At most ${fmtLen(room, u, 1)}: the windows must keep some height.</div>`, { open: true })}
    ${S('rake', 'Rake', o.rake ? `nose ${o.rake > 0 ? 'down' : 'up'} ${fmtLen(Math.abs(o.rake), u, 1)}` : 'none', `${slider('chop-rake', 'Nose down (minus: up)', -10, 10, 0.05, o.rake)}
    <div class="hint">The whole body turns about the rear axle${arches ? '' : ' (no wheel arches found, so a point three quarters of the way back)'}, so the nose comes down by this much. The chassis stays where it is: check the front wheels with Clearance afterwards.</div>`)}
    <div class="row"><button class="btn primary sm" data-act="chop-apply"${o.front || o.rear || o.rake ? '' : ' disabled'}>${icon('chop')}${editing ? 'Update chop' : 'Chop'}</button>${editing ? '<button class="btn ghost sm" data-act="stop-edit">Done</button>' : ''}</div>
    ${chopMore(editing)}
    ${about(`<div class="hint">What you see is what you get: the body in the view moves exactly as the step will.${firstHollow() >= 0 ? ' While this is open the body is shown without Hollow; the wall is built again on the chopped body.' : ''} The step goes before Hollow and the fitted details. Windows and lamps go along. Posts stay in their place and get as long as the new roof asks; Final check names one that has no roof over it any more. A rear wing or anything else above the roof edge comes down with the roof: put <b>Masking tape</b> on it first and it stays where it is.</div>`)}`;
}

/** Under the button: one more Chop on top of the one that is there, or back to that one. */
function chopMore(editing?: Step<ChopParams>) {
  if (editing) return '<div class="hint"><a href="#" data-act="chop-again">Chop again</a> lowers the roof once more, as a second step.</div>';
  return chopStep() ? '<div class="hint">This is a second Chop, on the roof as it is now. <a href="#" data-act="tool" data-v="chop">Change the one that is there</a></div>' : '';
}

let chopWaits = false;
async function chopApply() {
  // (One press is enough: the settings are read when the body is there.)
  if (chopWaits) return;
  // (Measured on the body without this Chop, as the preview.)
  const from = project;
  chopWaits = true;
  try {
    for (let i = 0; i < 5 && (building || builtKey !== quickKey()); i++) await (building ?? rebuild());
  } finally {
    chopWaits = false;
  }
  windowsInView();
  if (backed.run) await backed.run;
  if (project !== from || !result || !chopOpen() || !ui.chop) return;
  const o = ui.chop, lean = chopLean(o);
  const params: ChopParams & { keepRake?: false } = { belt: round(o.belt, 3), top: round(o.top, 3), front: round(o.front, 3), rear: round(o.rear, 3), rake: round(o.rake, 3), pivot: round(o.pivot, 3), ...(lean ? { lean } : {}), ...(o.keepRake === false ? { keepRake: false } : {}) };
  try {
    checkChop(params);
  } catch (e) {
    return toast((e as Error).message);
  }
  const editing = project!.steps.find((s) => s.id === ui.editStep && s.type === 'chop');
  // (Nothing changed: nothing to build, and nothing for Undo.)
  if (editing && JSON.stringify(editing.params) === JSON.stringify(params)) return;
  viewport.previewWarp(null);
  commit(() => {
    o.was = JSON.stringify(params);
    if (editing) return void (editing.params = params as unknown as StepParams);
    const step = { id: newId(), type: 'chop', enabled: true, params: params as unknown as StepParams };
    const at = project!.steps.findIndex((s) => CHOP_BEFORE.has(s.type));
    if (at < 0) project!.steps.push(step);
    else project!.steps.splice(at, 0, step);
    ui.editStep = step.id;
    ui.chop!.editingId = step.id;
    ui.chopAgain = false;
  });
}
// A new chop goes before these: the wall and everything fitted to the body.
// After the hammer and Raise, whose strokes are kept as places on the body.
const CHOP_BEFORE = new Set(['floor', 'hollow', 'arches', 'guidecut', 'makeroom', 'windows', 'posts', 'mounts', 'lamps', 'panellines', 'text', 'interior', 'addpart']);

// ------------------------------------------------------------ cut along a line

const LINE_VIEWS: [LineView, string][] = [['side', 'Side'], ['top', 'Top'], ['front', 'Front']];
function lineCutOptions(editing?: Step<LineCutParams>) {
  if (editing && ui.linecut?.editingId !== editing.id) ui.linecut = { ...editing.params, points: editing.params.points.map((p) => [...p]), editingId: editing.id, drawing: false };
  else if (!editing && (!ui.linecut || ui.linecut.editingId)) ui.linecut = { view: 'side', points: [], closed: false, flip: false, mirror: false, rim: true, editingId: null, drawing: false };
  return ui.linecut!;
}
function lineCutParams(): LineCutParams {
  const o = ui.linecut!;
  return { view: o.view, points: o.points.map((p) => p.map((x) => round(x, 3))), closed: !!o.closed, flip: !!o.flip, mirror: o.view !== 'side' && !!o.mirror, rim: o.rim !== false, ...(o.smooth ? { smooth: true } : {}) };
}
const lineCutReady = () => !!ui.linecut && !ui.linecut.drawing && ui.linecut.points.length >= (ui.linecut.closed ? 3 : 2);
// The line in the view, on the plane through the body's middle (drawn over the body).
function lineCutCurves(): CurveItem[] | null {
  const o = ui.linecut;
  if (!o || !result || !lineCutOpen() || !o.points.length) return null;
  const b = result.stats.bounds;
  const [ia, ib, id] = VIEW_AXES[o.view];
  const p3 = (q: number[]) => {
    const v = [0, 0, 0];
    v[ia] = q[0]!;
    v[ib] = q[1]!;
    v[id] = (b.min[id]! + b.max[id]!) / 2;
    return v as Vec3;
  };
  // Drawn: the line as it cuts (a smooth curve when asked), its points as handles to drag.
  const line = o.drawing ? o.points : cutLine(lineCutParams());
  const list: CurveItem[] = [{ points: line.map(p3), closed: !!o.closed && !o.drawing, color: 0xe5484d, active: true, handles: o.points.map(p3), first: o.drawing }];
  if (o.mirror && o.view !== 'side') {
    const m = line.map((q) => (o.view === 'top' ? [q[0]!, -q[1]!] : [-q[0]!, q[1]!]));
    list.push({ points: m.map(p3), closed: !!o.closed && !o.drawing, color: 0xe5484d });
  }
  return list;
}
// The part that goes, in red: the faces whose middle lies on the side that goes.
let lineCutPv: { key: string; token: number; faces: Uint8Array } | null = null;
let lineCurvesShown = false;
function lineCutPreview(): { faces: Uint8Array } | null {
  if (!result || !lineCutReady()) return null;
  const params = lineCutParams();
  const key = JSON.stringify(params);
  if (lineCutPv?.key === key && lineCutPv.token === buildToken) return { faces: lineCutPv.faces };
  let f: (p: ArrayLike<number>) => number;
  try {
    checkLineCut(params);
    f = lineField(params);
  } catch {
    return null;
  }
  const P = result.positions, T = result.indices, n = T.length / 3;
  const faces = new Uint8Array(n);
  const c = [0, 0, 0];
  for (let t = 0; t < n; t++) {
    for (let k = 0; k < 3; k++) c[k] = (P[T[t * 3]! * 3 + k]! + P[T[t * 3 + 1]! * 3 + k]! + P[T[t * 3 + 2]! * 3 + k]!) / 3;
    if (f(c) > 0) faces[t] = 1;
  }
  lineCutPv = { key, token: buildToken, faces };
  return { faces };
}
function panelLineCut(editing?: Step<LineCutParams>) {
  const o = lineCutOptions(editing),
    n = o.points.length,
    need = o.closed ? 3 : 2;
  const views = `<span class="seg">${LINE_VIEWS.map(([v, label]) => `<button data-act="lc-view" data-v="${v}" class="${o.view === v ? 'on' : ''}">${label}</button>`).join('')}</span>`;
  const draw = o.drawing
    ? `<div class="note">Click along the line in the view${o.closed ? ', all round the outline' : ', starting and ending outside the body'}: ${n} point${n === 1 ? '' : 's'} so far. Enter or Finish when it is done; Backspace takes the last point back.</div>
       <div class="row"><button class="btn primary sm" data-act="lc-finish"${n >= need ? '' : ' disabled'}>Finish</button><button class="btn sm ghost" data-act="lc-undo"${n ? '' : ' disabled'}>Take back a point</button><button class="btn sm ghost" data-act="lc-cancel">Cancel</button></div>`
    : `<div class="row"><button class="btn sm${n ? ' ghost' : ' primary'}" data-act="lc-draw">${icon('cutline')}${n ? 'Draw it again' : 'Draw the line'}</button></div>`;
  const pv = lineCutPreview();
  const share = pv ? pv.faces.reduce((a, x) => a + x, 0) / pv.faces.length : 0;
  const what = o.closed ? (o.flip ? 'Everything outside the outline goes' : 'What is inside the outline goes') : 'One side of the line goes';
  return `${head(editing ? 'Change the cut' : 'Cut along a line', 'Draw a line on the body from the side, the top or the front, and cut straight through along it: take the roof off for a convertible, open a cockpit, or trim the body to a shape.')}
    ${S('line', 'The line', n ? `${n} points from the ${o.view}` : 'not drawn yet', `<div class="f">Draw it from${views}</div>
      <label class="chk"><input type="checkbox" data-field="lc-closed" ${o.closed ? 'checked' : ''}>A closed outline (cut out what is inside)</label>
      ${draw}
      <label class="chk"><input type="checkbox" data-field="lc-smooth" ${o.smooth ? 'checked' : ''}>A smooth curve through the points</label>
      ${!o.drawing && n ? '<div class="hint">Drag a point to move it. Shift-click on the line puts a point in; Alt-click a point takes it out.</div>' : ''}`, { open: true })}
    ${S('side', 'What goes', lineCutReady() ? `${what}, in red` : '', `<div class="note">${what}: it shows in red.${share > 0.6 ? ' <b>That is most of the body:</b> swap the side.' : ''}</div>
      <div class="row"><button class="btn sm ghost" data-act="lc-flip">Swap the side that goes</button></div>
      ${o.view === 'side' ? '' : `<label class="chk"><input type="checkbox" data-field="lc-mirror" ${o.mirror ? 'checked' : ''}>The same on the other side (mirrors)</label>`}
      <label class="chk"><input type="checkbox" data-field="lc-rim" ${o.rim !== false ? 'checked' : ''}>Close the cut edge</label>
      <label class="chk"><input type="checkbox" data-field="lc-follow" ${lcFollow ? 'checked' : ''}>Follow the body's lines</label>
      <div class="hint">On: a point you click near a panel line or crease (within ${aboutLen(1)}, as the view shows it) goes onto it, so the cut follows the body's own line.${lcFollow && grooveSnap.busy ? ' Finding the lines…' : ''}</div>
      <div class="hint">Where the body is hollow the outer and inner skins are joined along the cut, so the edge is a clean wall; where it is solid the cut is closed flat.</div>`, { open: lineCutReady() })}
    <div class="row"><button class="btn primary sm" data-act="lc-apply"${lineCutReady() ? '' : ' disabled'}>${icon('cutline')}${editing ? 'Update cut' : 'Cut'}</button>${editing ? '<button class="btn ghost sm" data-act="stop-edit">Done</button>' : ''}</div>
    ${about(`<div class="hint">The cut goes straight through the whole body along the view, so a line drawn from the side cuts both sides of the car. Start and end an open line outside the body. The step goes before windows, posts and the details, after Hollow, so the wall shows along the cut.</div>`)}`;
}
function lineCutApply() {
  const params = lineCutParams();
  try {
    checkLineCut(params);
  } catch (e) {
    return toast((e as Error).message);
  }
  const editing = project!.steps.find((s) => s.id === ui.editStep && s.type === 'linecut');
  // Done with this line: the cut body shows, and the panel is ready for the next one.
  commit(() => {
    ui.editStep = null;
    ui.panel = 'linecut';
    if (editing) {
      editing.params = params as unknown as StepParams;
      ui.linecut!.editingId = editing.id;
      return;
    }
    const step = { id: newId(), type: 'linecut', enabled: true, params: params as unknown as StepParams };
    const at = project!.steps.findIndex((s) => LINECUT_BEFORE.has(s.type));
    if (at < 0) project!.steps.push(step);
    else project!.steps.splice(at, 0, step);
    ui.linecut!.editingId = step.id;
  });
  toast(editing ? 'Cut changed.' : 'Cut. Click the step in the Steps list to change it.');
}
// ------------------------------------------------------------ add or cut a shape

const SHAPE_KINDS: [ShapeKind, string][] = [['box', 'Box'], ['rbox', 'Rounded box'], ['round', 'Round'], ['wedge', 'Wedge'], ['naca', 'NACA duct']];
function shapeOptions(editing?: Step<ShapeParams>) {
  if (editing && ui.shape?.editingId !== editing.id) ui.shape = { ...editing.params, at: [...editing.params.at], size: [...editing.params.size], turn: [...(editing.params.turn ?? [0, 0, 0])], editingId: editing.id, placed: true };
  else if (!editing && (!ui.shape || ui.shape.editingId)) {
    const L = result!.stats.bounds.size[0]!;
    const keep = ui.shape;
    ui.shape = { kind: keep?.kind ?? 'box', mode: keep?.mode ?? 'add', at: [0, 0, 0], size: [round(L * 0.1, 1), round(L * 0.06, 1), round(L * 0.04, 1)], turn: [0, 0, 0], pair: false, editingId: null, placed: false };
  }
  return ui.shape!;
}
function shapeParams(): ShapeParams {
  const o = ui.shape!;
  return {
    kind: o.kind,
    mode: o.mode,
    at: o.at.map((x) => round(x, 3)),
    size: o.size.map((x) => round(x, 3)),
    turn: (o.turn ?? [0, 0, 0]).map((x) => round(x, 2)),
    pair: !!o.pair,
    ...(o.kind === 'rbox' ? { radius: round(o.radius ?? Math.min(o.size[0]!, o.size[1]!) * 0.15, 3) } : {}),
    ...(o.mode === 'add' ? { seat: o.seat ?? 'surface', ...(o.fillet ? { fillet: round(o.fillet, 3) } : {}) } : {}),
    ...(o.mode === 'cut' && o.cut === 'pocket' ? { cut: 'pocket' as const, depth: round(o.depth ?? 0.5, 3), minWall: PRINT_WALLS[printOf().process].min } : {}),
  };
}
// The shape about to be made, see-through: green added, red cut.
function shapePreview() {
  const o = ui.shape;
  if (!result || !o?.placed || !shapeOpen()) return viewport.showPieces(null);
  const color = o.mode === 'add' ? 0x3ddc84 : 0xe5484d;
  viewport.showPieces(shapeMeshes(shapeParams()).map((m) => ({ positions: m.positions, indices: Array.from(m.indices), color, opacity: 0.45 })));
}
function placeShape(hit: PickHit) {
  const o = ui.shape!;
  const n = hit.normal.clone().normalize();
  o.at = hit.point.toArray().map((x) => round(x, 3));
  // Square to the surface: its height along the surface's facing.
  const ry = Math.asin(Math.max(-1, Math.min(1, n.x))), rx = Math.atan2(-n.y, n.z);
  o.turn = [round((rx * 180) / Math.PI, 1), round((ry * 180) / Math.PI, 1), 0];
  o.pair = Math.abs(o.at[1]!) > 1 ? true : !!o.pair && false;
  o.placed = true;
  setPointer('look');
  renderAll();
}
function panelShape(editing?: Step<ShapeParams>) {
  const o = shapeOptions(editing),
    b = result!.stats.bounds,
    u = project!.units,
    L = b.size[0]!;
  queueMicrotask(shapePreview);
  const seg = (act: string, list: [string, string][], on: string) => `<span class="seg">${list.map(([v, label]) => `<button data-act="${act}" data-v="${v}" class="${on === v ? 'on' : ''}">${label}</button>`).join('')}</span>`;
  const slider = (field: string, label: string, min: number, max: number, step: number, v: number, deg = false) =>
    `<div class="f">${label}<div class="row"><input type="range" data-field="${field}" min="${round(min, 2)}" max="${round(max, 2)}" step="${step}" value="${v}"><span class="mono" id="${field}-val">${deg ? `${v}°` : fmtLen(v, u, 1)}</span></div></div>`;
  const big = Math.max(20, L * 0.6);
  const place = ui.pointer === 'shapeplace'
    ? `<div class="note">Click the body where the shape goes.</div><button class="btn sm ghost" data-act="pointer" data-v="look">Cancel</button>`
    : `<div class="row"><button class="btn sm${o.placed ? ' ghost' : ' primary'}" data-act="shape-place">${icon('target')}${o.placed ? 'Place it again' : 'Place it on the body'}</button></div>`;
  const t = o.turn ?? [0, 0, 0];
  const what = o.kind === 'wedge' ? 'wedge' : o.kind === 'round' ? 'round' : 'box';
  return `${head(editing ? 'Change the shape' : 'Add or cut a shape', 'Put a box, a round or a wedge on the body, and add it (an air dam, a splitter, a block to build on) or cut it away (a vent, a duct, a hole).')}
    ${madeWarnings('addshape', editing)}
    ${S('kind', 'The shape', `${what[0]!.toUpperCase()}${what.slice(1)}, ${o.mode === 'add' ? 'added' : 'cut'}`, `<div class="f">Shape${seg('shape-kind', SHAPE_KINDS, o.kind)}</div>
      <div class="f">It is${seg('shape-mode', [['add', 'Added'], ['cut', 'Cut away']], o.mode)}</div>
      ${o.kind === 'wedge' ? '<div class="hint">The wedge is low at its front and full height at its rear; turn it to point it another way.</div>' : o.kind === 'naca' ? '<div class="hint">A NACA duct: narrow at its front, its walls opening out in the classic curve to its mouth at the rear, its floor a ramp down to the mouth. Cut it away into a panel for a sunken intake.</div>' : ''}
      ${o.kind === 'rbox' ? `<div class="g2"><span class="fx">Corner radius${numField('shape-radius', round(toUnits(o.radius ?? Math.min(o.size[0]!, o.size[1]!) * 0.15, u), 2), u)}</span></div>` : ''}
      ${o.mode === 'add' ? `<div class="f">It sits<span class="seg"><button data-act="shape-seat" data-v="surface" class="${(o.seat ?? 'surface') === 'surface' ? 'on' : ''}">On the surface</button><button data-act="shape-seat" data-v="half" class="${o.seat === 'half' ? 'on' : ''}">Half in, half out</button></span></div>
      <div class="g2"><span class="fx">Fillet${numField('shape-fillet', round(toUnits(o.fillet ?? 0, u), 2), u)}</span></div>
      <div class="hint">On the surface: its base where you click, the gap under it (on a curved panel) filled down to the body, so it sits flush. A fillet (0 for none) rounds where it meets the body, like a moulded part.</div>` : `<div class="f">The cut<span class="seg"><button data-act="shape-cut" data-v="through" class="${(o.cut ?? 'through') === 'through' ? 'on' : ''}">Right through</button><button data-act="shape-cut" data-v="pocket" class="${o.cut === 'pocket' ? 'on' : ''}">A pocket</button></span></div>
      ${o.cut === 'pocket' ? `<div class="g2"><span class="fx">Depth${numField('shape-depth', round(toUnits(o.depth ?? 0.5, u), 2), u)}</span></div><div class="hint">A pocket: only this deep under the surface, with a layer of wall kept behind it (the thinnest your printer makes).</div>` : ''}`}
      ${place}`, { open: true })}
    ${o.placed ? `${S('size', 'Size', `${fmtLen(o.size[0]!, u, 1)} × ${fmtLen(o.size[1]!, u, 1)} × ${fmtLen(o.size[2]!, u, 1)}`, `${slider('shape-size-0', o.kind === 'round' ? 'Across, one way' : 'Length', 0.5, big, 0.1, o.size[0]!)}${slider('shape-size-1', o.kind === 'round' ? 'Across, the other way' : 'Width', 0.5, big, 0.1, o.size[1]!)}${slider('shape-size-2', o.kind === 'round' ? 'Deep' : 'Height', 0.5, big, 0.1, o.size[2]!)}`)}
    ${sizeNotes('addshape', shapeParams())}
    ${S('where', 'Where', o.pair ? 'both sides' : '', `${slider('shape-at-0', 'Along', b.min[0]! - 5, b.max[0]! + 5, 0.1, o.at[0]!)}${slider('shape-at-1', 'Across', b.min[1]! - 5, b.max[1]! + 5, 0.1, o.at[1]!)}${slider('shape-at-2', 'Up', b.min[2]! - 5, b.max[2]! + 5, 0.1, o.at[2]!)}
      <label class="chk"><input type="checkbox" data-field="shape-pair" ${o.pair ? 'checked' : ''}>Both sides (mirrors)</label>`)}
    ${S('turn', 'Turn', t.some((x) => x) ? `${t.map((x) => `${round(x, 0)}°`).join(' · ')}` : 'straight', `${slider('shape-turn-2', 'Turn (round up)', -180, 180, 1, t[2]!, true)}${slider('shape-turn-1', 'Tilt (nose up or down)', -90, 90, 1, t[1]!, true)}${slider('shape-turn-0', 'Lean (to a side)', -90, 90, 1, t[0]!, true)}
      <div class="row"><button class="btn sm ghost" data-act="shape-straight">Straight</button></div>`)}` : ''}
    <div class="row"><button class="btn primary sm" data-act="shape-apply"${o.placed ? '' : ' disabled'}>${icon('shapes')}${editing ? 'Update shape' : o.mode === 'add' ? 'Add shape' : 'Cut shape'}</button>${editing ? '<button class="btn ghost sm" data-act="stop-edit">Done</button>' : ''}</div>
    ${about(`<div class="hint">Placed on the body, the shape stands square to the surface, half in and half out: move it out with Up, or in to sink it. It is joined to the body or cut out of it cleanly, on an open body too.</div>`)}`;
}
function shapeApply() {
  const params = shapeParams();
  try {
    checkShape(params);
  } catch (e) {
    return toast((e as Error).message);
  }
  const editing = project!.steps.find((s) => s.id === ui.editStep && s.type === 'addshape');
  viewport.showPieces(null);
  commit(() => {
    ui.editStep = null;
    ui.panel = 'addshape';
    if (editing) {
      editing.params = params as unknown as StepParams;
      ui.shape!.editingId = editing.id;
      return;
    }
    const step = { id: newId(), type: 'addshape', enabled: true, params: params as unknown as StepParams };
    const at = project!.steps.findIndex((s) => SHAPE_BEFORE.has(s.type));
    if (at < 0) project!.steps.push(step);
    else project!.steps.splice(at, 0, step);
    ui.shape!.editingId = step.id;
  });
  toast(editing ? 'Shape changed.' : `Shape ${params.mode === 'add' ? 'added' : 'cut'}. Click the step in the Steps list to change it.`);
}
// A new shape goes before what is fitted to the body last.
const SHAPE_BEFORE = new Set(['posts', 'mounts', 'interior']);

// ------------------------------------------------------------ round an edge

// A true round, or a flat chamfer (Anvil 2.0).
function roundProfile(profile?: string) {
  return `<div class="f">Shape<span class="seg"><button data-act="round-profile" data-v="round" class="${profile !== 'chamfer' ? 'on' : ''}">Round</button><button data-act="round-profile" data-v="chamfer" class="${profile === 'chamfer' ? 'on' : ''}">Chamfer</button></span><span class="hint">Round: a true radius of the size set. Chamfer: a flat bevel across the same width.</span></div>`;
}
function roundOptions() {
  const diag = Math.hypot(...result!.stats.bounds.size);
  ui.round ??= { radius: round(diag * 0.02, 1), size: 0.5, angle: 40 };
  return ui.round;
}
// Brush spots go into the last step when it is a round of the same size and
// angle; otherwise a new one is added at the end.
function addRound(strokes: RoundStroke[]) {
  const o = roundOptions();
  commit(() => {
    const last = project!.steps.at(-1) as Step<RoundParams> | undefined;
    const profile = o.profile ?? 'round';
    if (last?.type === 'round' && last.enabled && last.params.size === o.size && (last.params.angle ?? 40) === o.angle && (last.params.profile ?? 'round') === profile) last.params = { ...last.params, strokes: [...last.params.strokes, ...strokes] };
    else project!.steps.push({ id: newId(), type: 'round', enabled: true, params: { strokes, size: o.size, angle: o.angle, ...(profile === 'chamfer' ? { profile } : {}) } as unknown as StepParams });
  });
}
function roundAt(e: PointerEvent, hit = viewport.pick(e)) {
  if (!hit || !drag) return;
  const r = roundOptions().radius;
  const last = drag.strokes!.at(-1);
  const at = hit.point.toArray().map((x) => round(x, 3)) as Vec3;
  if (last && Math.hypot(...last.at.map((x, k) => x - at[k]!)) < r * 0.4) return;
  drag.strokes!.push({ at, radius: r });
  if (project!.mirror && Math.abs(at[1]) > r * 0.25) drag.strokes!.push({ at: [at[0], -at[1], at[2]], radius: r });
  viewport.marker(hit.point, 0xf2b705);
}
function panelRound(editing?: Step<RoundParams>) {
  const o = roundOptions(),
    u = project!.units,
    diag = Math.hypot(...result!.stats.bounds.size);
  const slider = (field: string, label: string, min: number, max: number, step: number, v: number, show: string) =>
    `<div class="f">${label}<div class="row"><input type="range" data-field="${field}" min="${min}" max="${max}" step="${step}" value="${v}"><span class="mono" id="${field}-val">${show}</span></div></div>`;
  if (editing) {
    const p = editing.params;
    const info = result!.results.find((r) => r.id === editing.id)?.info as { edges?: number } | undefined;
    ui.round = { ...o, size: o.editingId === editing.id ? o.size : p.size, angle: o.editingId === editing.id ? o.angle : (p.angle ?? 40), profile: o.editingId === editing.id ? o.profile : (p.profile ?? 'round'), editingId: editing.id };
    const e = ui.round;
    return `${head('Change the round', `This step rounds the sharp edges under ${p.strokes.length} brush spots${info?.edges !== undefined ? ` (${info.edges.toLocaleString()} edges found)` : ''}.`)}
      ${slider('round-size', 'Size of the round', 0.1, 3, 0.05, e.size, fmtLen(e.size, u, 2))}
      ${slider('round-angle', 'Edges sharper than', 10, 120, 1, e.angle, `${e.angle}°`)}
      ${roundProfile(e.profile)}
      ${sizeNotes('round', { strokes: [], size: e.size })}
      ${info?.edges === 0 ? '<div class="note warn">No sharp edge under the brush spots: brush along the edge itself, or lower the angle.</div>' : ''}
      <div class="row"><button class="btn primary sm" data-act="round-update">${icon('roundedge')}Update round</button><button class="btn ghost sm" data-act="stop-edit">Done</button></div>`;
  }
  const brushing = ui.pointer === 'round';
  return `${head('Round an edge', 'Brush along a sharp edge (a cut, a window, an arch lip, a panel corner) to soften it to a round, so it prints cleanly and looks pressed rather than cut.')}
    ${S('brush', 'Brush', brushing ? 'brushing' : '', `${slider('round-radius', 'Brush size', round(diag * 0.005, 1), round(diag * 0.08, 1), 0.1, o.radius, fmtLen(o.radius, u, 1))}
      <div class="row"><button class="btn sm${brushing ? ' ghost' : ' primary'}" data-act="pointer" data-v="${brushing ? 'look' : 'round'}">${icon('roundedge')}${brushing ? 'Stop brushing' : 'Brush the edge'}</button></div>
      ${brushing ? '<div class="note">Drag along the edge: each stroke rounds it. Undo takes a stroke back.</div>' : ''}`, { open: true })}
    ${S('round', 'The round', `${o.profile === 'chamfer' ? 'chamfer ' : ''}${fmtLen(o.size, u, 2)}, edges over ${o.angle}°`, `${slider('round-size', 'Size of the round', 0.1, 3, 0.05, o.size, fmtLen(o.size, u, 2))}
      ${slider('round-angle', 'Edges sharper than', 10, 120, 1, o.angle, `${o.angle}°`)}
      ${roundProfile(o.profile)}
      <div class="hint">With the brush in hand, the edges under it that are sharper than this show as orange lines: only those are rounded, so you can brush generously along an edge. Open edges (the rim of an opening in a single skin) stay where they are.</div>`)}
    ${sizeNotes('round', { strokes: [], size: o.size })}
    ${about(`<div class="hint">The body is made finer along the edge, then each point near the edge is put on a true round of the size set (or a flat chamfer), as a ball rolled along the inside of the edge would leave it. Where several edges meet, the round is blended in.${project!.mirror ? ' With Mirror on, the other side is rounded too.' : ''}</div>`)}`;
}

// ------------------------------------------------------------ detail stamps

const STAMP_KINDS: [StampKind, string][] = [['louvres', 'Louvres'], ['rivets', 'Rivets'], ['filler', 'Filler cap'], ['grille', 'Grille'], ['duct', 'Duct']];
function stampOptions(editing?: Step<StampParams>) {
  if (editing && ui.stamp?.editingId !== editing.id) ui.stamp = { ...editing.params, at: [...editing.params.at], normal: [...editing.params.normal], editingId: editing.id, placed: true };
  else if (!editing && (!ui.stamp || ui.stamp.editingId)) {
    const kind = ui.stamp?.kind ?? 'louvres';
    ui.stamp = { kind, at: [0, 0, 0], normal: [0, 0, 1], angle: 0, ...STAMP_DEFAULTS[kind], pair: false, editingId: null, placed: false };
  }
  return ui.stamp!;
}
function stampParams(): StampParams {
  const o = ui.stamp!;
  const d = STAMP_DEFAULTS[o.kind];
  const p: StampParams & Partial<EdgeUi> & { backing?: boolean; minWall?: number } = { kind: o.kind, at: o.at.map((x) => round(x, 3)), normal: o.normal.map((x) => round(x, 4)), angle: round(o.angle ?? 0, 1), size: round(o.size, 3), depth: round(o.depth, 3), mode: o.mode, pair: !!o.pair, edges: o.edges ?? 'sharp', edgeSize: round(o.edgeSize ?? 0.1, 3), backing: true, minWall: PRINT_WALLS[printOf().process].min };
  if (d.height !== undefined) p.height = round(o.height ?? d.height, 3);
  if (d.count !== undefined) p.count = Math.round(o.count ?? d.count);
  if (d.rows !== undefined) p.rows = Math.round(o.rows ?? d.rows);
  if (d.gap !== undefined) p.gap = round(o.gap ?? d.gap, 3);
  return p;
}
// The stamp's outlines on the body (just off it, so they show), and their mirror copy.
function stampCurves(): CurveItem[] | null {
  const o = ui.stamp;
  if (!o?.placed || !result || !stampOpen()) return null;
  const list: CurveItem[] = [];
  for (const it of stampItems(stampParams())) {
    const fr = textFrame(it);
    const color = it.mode === 'raise' ? 0x3ddc84 : 0xe5484d;
    for (const ring of it.polys ?? [])
      list.push({ points: ring.map(([x0, y]) => {
        const x = it.flip ? -x0 : x0;
        return [0, 1, 2].map((k) => fr.o[k]! + fr.u[k]! * x + fr.v[k]! * y + fr.n[k]! * 0.05) as Vec3;
      }), closed: true, color });
  }
  return list;
}
function placeStamp(hit: PickHit) {
  const o = ui.stamp!;
  o.at = hit.point.toArray().map((x) => round(x, 3));
  o.normal = hit.normal.clone().normalize().toArray().map((x) => round(x, 4));
  o.pair = Math.abs(o.at[1]!) > 1;
  o.placed = true;
  setPointer('look');
  renderAll();
}
function panelStamp(editing?: Step<StampParams>) {
  const o = stampOptions(editing),
    u = project!.units,
    d = STAMP_DEFAULTS[o.kind];
  const seg = (act: string, list: [string, string][], on: string) => `<span class="seg">${list.map(([v, label]) => `<button data-act="${act}" data-v="${v}" class="${on === v ? 'on' : ''}">${label}</button>`).join('')}</span>`;
  const slider = (field: string, label: string, min: number, max: number, step: number, v: number, show: string) =>
    `<div class="f">${label}<div class="row"><input type="range" data-field="${field}" min="${min}" max="${max}" step="${step}" value="${v}"><span class="mono" id="${field}-val">${show}</span></div></div>`;
  const len = (field: string, label: string, min: number, max: number, v: number) => slider(field, label, min, max, 0.05, v, fmtLen(v, u, 2));
  const num = (field: string, label: string, max: number, v: number) => slider(field, label, 1, max, 1, v, String(v));
  const sizeName = { louvres: 'Length of a louvre', rivets: 'Rivet diameter', filler: 'Cap diameter', grille: 'Width of a slot', duct: 'Length' }[o.kind];
  const heightName = { louvres: 'Height of a louvre', grille: 'Height of a slot', duct: 'Width at its mouth' }[o.kind as 'louvres'];
  const place = ui.pointer === 'stampplace'
    ? `<div class="note">Click the body where the stamp goes.</div><button class="btn sm ghost" data-act="pointer" data-v="look">Cancel</button>`
    : `<div class="row"><button class="btn sm${o.placed ? ' ghost' : ' primary'}" data-act="stamp-place">${icon('target')}${o.placed ? 'Place it again' : 'Place it on the body'}</button></div>`;
  const label = STAMP_KINDS.find(([k]) => k === o.kind)![1];
  return `${head(editing ? 'Change the stamp' : 'Detail stamps', 'A ready-made detail pressed into the body or raised out of it: louvres, a line of rivets, a filler cap, a grille, a duct.')}
    ${madeWarnings('stamp', editing)}
    ${S('kind', 'The stamp', `${label}, ${o.mode === 'raise' ? 'raised' : 'pressed in'}`, `<div class="f">Stamp${seg('stamp-kind', STAMP_KINDS, o.kind)}</div>
      <div class="f">It is${seg('stamp-mode', [['raise', 'Raised'], ['cut', 'Pressed in']], o.mode)}</div>
      ${place}`, { open: true })}
    ${o.placed ? `${S('size', 'Size', fmtLen(o.size, u, 2), `${len('stamp-size', sizeName, 0.2, o.kind === 'duct' || o.kind === 'filler' ? 30 : 20, o.size)}
      ${d.height !== undefined ? len('stamp-height', heightName, 0.1, 10, o.height ?? d.height) : ''}
      ${d.count !== undefined ? num('stamp-count', o.kind === 'grille' ? 'Slots across' : 'How many', 40, o.count ?? d.count) : ''}
      ${d.rows !== undefined ? num('stamp-rows', 'Rows', 20, o.rows ?? d.rows) : ''}
      ${d.gap !== undefined ? len('stamp-gap', 'Gap between them', 0, 10, o.gap ?? d.gap) : ''}
      ${len('stamp-depth', o.mode === 'raise' ? 'Stands out' : 'Goes in', 0.05, 2, o.depth)}
      ${edgeField(o, 'stamp-edges', 'edge-stamp', u)}`)}
    ${S('where', 'Turn and sides', `${round(o.angle ?? 0, 0)}°${o.pair ? ', both sides' : ''}`, `${slider('stamp-angle', 'Turn on the surface', -180, 180, 1, o.angle ?? 0, `${o.angle ?? 0}°`)}
      <label class="chk"><input type="checkbox" data-field="stamp-pair" ${o.pair ? 'checked' : ''}>Both sides (mirrors)</label>`)}
    ${sizeNotes('stamp', stampParams())}` : ''}
    <div class="row"><button class="btn primary sm" data-act="stamp-apply"${o.placed ? '' : ' disabled'}>${icon('stamp')}${editing ? 'Update stamp' : 'Stamp it'}</button>${editing ? '<button class="btn ghost sm" data-act="stop-edit">Done</button>' : ''}</div>
    ${about(`<div class="hint">The stamp lies flat on the surface where you click, its outline shown on the body: green raised, red pressed in. It follows the surface at one even depth, its edges exactly its outline, and it stops at masking tape. Where the wall is too thin for a stamp pressed in, a layer is kept behind it.</div>`)}`;
}
function stampApply() {
  const params = stampParams();
  try {
    checkStamp(params);
  } catch (e) {
    return toast((e as Error).message);
  }
  const editing = project!.steps.find((s) => s.id === ui.editStep && s.type === 'stamp');
  commit(() => {
    ui.editStep = null;
    ui.panel = 'stamp';
    if (editing) {
      editing.params = params as unknown as StepParams;
      ui.stamp!.editingId = editing.id;
      return;
    }
    const step = { id: newId(), type: 'stamp', enabled: true, params: params as unknown as StepParams };
    insertDetailStep(step, project!.steps.findIndex((s) => SHAPE_BEFORE.has(s.type)));
    ui.stamp!.editingId = step.id;
  });
  toast(editing ? 'Stamp changed.' : 'Stamped. Click the step in the Steps list to change it.');
}

// ------------------------------------------------------------ tube along a line

const TUBE_DEPTH: Record<LineView, string> = { side: 'Across', top: 'Up', front: 'Along' };
function tubeMiddle(view: LineView) {
  const b = result!.stats.bounds, id = VIEW_AXES[view][2];
  return round((b.min[id]! + b.max[id]!) / 2, 2);
}
function tubeOptions(editing?: Step<TubeParams>) {
  if (editing && ui.tube?.editingId !== editing.id) ui.tube = { ...editing.params, points: editing.params.points.map((p) => [...p]), editingId: editing.id, drawing: false };
  else if (!editing && (!ui.tube || ui.tube.editingId)) {
    const keep = ui.tube;
    const view = keep?.view ?? 'front';
    ui.tube = { view, points: [], depth: keep && keep.view === view ? keep.depth : tubeMiddle(view), diameter: keep?.diameter ?? round(Math.max(0.6, result!.stats.bounds.size[0]! * 0.02), 1), mode: keep?.mode ?? 'add', smooth: keep?.smooth ?? true, round: keep?.round ?? true, pair: keep?.pair ?? false, editingId: null, drawing: false };
  }
  return ui.tube!;
}
function tubeParams(): TubeParams {
  const o = ui.tube!;
  return { view: o.view, points: o.points.map((p) => p.map((x) => round(x, 3))), depth: round(o.depth, 3), diameter: round(o.diameter, 3), mode: o.mode, smooth: !!o.smooth, round: !!o.round, pair: !!o.pair, ...(o.reach !== false ? { reach: true } : {}), ...(o.mode === 'add' && o.fillet ? { fillet: round(o.fillet, 3) } : {}) };
}
const tubeReady = () => !!ui.tube && !ui.tube.drawing && ui.tube.points.length >= 2;
// While drawing: the line, at the depth set. Drawn: the tube, see-through.
function tubeCurves(): CurveItem[] | null {
  const o = ui.tube;
  if (!o || !result || !tubeOpen() || !o.points.length) return null;
  const [ia, ib, id] = VIEW_AXES[o.view];
  const p3 = (q: number[]) => {
    const v = [0, 0, 0];
    v[ia] = q[0]!;
    v[ib] = q[1]!;
    v[id] = o.depth;
    return v as Vec3;
  };
  // Drawn: the tube's middle line, its points as handles to drag.
  const line = o.drawing || o.points.length < 2 ? o.points.map(p3) : tubePath(tubeParams());
  return [{ points: line, closed: false, color: o.mode === 'add' ? 0x3ddc84 : 0xe5484d, active: true, handles: o.points.map(p3), first: o.drawing }];
}
function tubePreview() {
  if (!result || !tubeOpen() || !tubeReady()) return viewport.showPieces(null);
  const p = tubeParams();
  try {
    checkTube(p);
  } catch {
    return viewport.showPieces(null);
  }
  const color = p.mode === 'add' ? 0x3ddc84 : 0xe5484d;
  viewport.showPieces(tubeMeshes(p).map((m) => ({ positions: m.positions, indices: Array.from(m.indices), color, opacity: 0.5 })));
}
function panelTube(editing?: Step<TubeParams>) {
  const o = tubeOptions(editing),
    b = result!.stats.bounds,
    u = project!.units,
    n = o.points.length,
    id = VIEW_AXES[o.view][2];
  queueMicrotask(tubePreview);
  const seg = (act: string, list: [string, string][], on: string) => `<span class="seg">${list.map(([v, label]) => `<button data-act="${act}" data-v="${v}" class="${on === v ? 'on' : ''}">${label}</button>`).join('')}</span>`;
  const slider = (field: string, label: string, min: number, max: number, step: number, v: number) =>
    `<div class="f">${label}<div class="row"><input type="range" data-field="${field}" min="${round(min, 2)}" max="${round(max, 2)}" step="${step}" value="${v}"><span class="mono" id="${field}-val">${fmtLen(v, u, 1)}</span></div></div>`;
  const draw = o.drawing
    ? `<div class="note">Click along the line in the view: ${n} point${n === 1 ? '' : 's'} so far. Enter or Finish when it is done; Backspace takes the last point back.</div>
       <div class="row"><button class="btn primary sm" data-act="tube-finish"${n >= 2 ? '' : ' disabled'}>Finish</button><button class="btn sm ghost" data-act="tube-undo"${n ? '' : ' disabled'}>Take back a point</button><button class="btn sm ghost" data-act="tube-cancel">Cancel</button></div>`
    : `<div class="row"><button class="btn sm${n ? ' ghost' : ' primary'}" data-act="tube-draw">${icon('tube')}${n ? 'Draw it again' : 'Draw the line'}</button></div>`;
  return `${head(editing ? 'Change the tube' : 'Tube along a line', 'Draw a line and a round tube follows it: a roll bar or cage, an exhaust, an aerial. Or cut it away for a channel along the line.')}
    ${madeWarnings('tube', editing)}
    ${S('line', 'The line', n ? `${n} points from the ${o.view}` : 'not drawn yet', `<div class="f">Draw it from${seg('tube-view', LINE_VIEWS, o.view)}</div>
      <div class="f">It is${seg('tube-mode', [['add', 'Added'], ['cut', 'Cut away']], o.mode)}</div>
      ${draw}
      <label class="chk"><input type="checkbox" data-field="tube-smooth" ${o.smooth ? 'checked' : ''}>A smooth curve through the points</label>
      ${!o.drawing && n ? '<div class="hint">Drag a point to move it. Shift-click on the line puts a point in; Alt-click a point takes it out.</div>' : ''}`, { open: true })}
    ${S('tube', 'The tube', `${fmtLen(o.diameter, u, 1)} across${o.pair ? ', both sides' : ''}`, `${slider('tube-diameter', 'Diameter', 0.2, 10, 0.1, o.diameter)}
      ${slider('tube-depth', `${TUBE_DEPTH[o.view]} (where it lies into the view)`, b.min[id]! - 5, b.max[id]! + 5, 0.1, o.depth)}
      <label class="chk"><input type="checkbox" data-field="tube-round" ${o.round ? 'checked' : ''}>Round ends</label>
      <label class="chk"><input type="checkbox" data-field="tube-reach" ${o.reach !== false ? 'checked' : ''}>Ends reach the body</label>
      ${o.mode === 'add' ? `<div class="g2"><span class="fx">Fillet${numField('tube-fillet', round(toUnits(o.fillet ?? 0, project!.units), 2), project!.units)}</span></div>` : ''}
      <div class="hint">Ends reach the body: each end goes on along the tube until it meets the body (up to ${aboutLen(40)}) and joins it, so a roll bar's feet need not be drawn inside. A fillet (0 for none) rounds where it meets the body.</div>
      <label class="chk"><input type="checkbox" data-field="tube-pair" ${o.pair ? 'checked' : ''}>Both sides (mirrors)</label>`, { open: tubeReady() })}
    ${sizeNotes('tube', tubeParams())}
    <div class="row"><button class="btn primary sm" data-act="tube-apply"${tubeReady() ? '' : ' disabled'}>${icon('tube')}${editing ? 'Update tube' : o.mode === 'add' ? 'Add tube' : 'Cut tube'}</button>${editing ? '<button class="btn ghost sm" data-act="stop-edit">Done</button>' : ''}</div>
    ${about(`<div class="hint">The line is drawn flat in the view, at the depth set (${TUBE_DEPTH[o.view].toLowerCase()}). From the front, draw a roll bar's hoop and set how far along the car it stands; from the side, an exhaust along the sill, set across to the sill. The tube shows see-through: green added, red cut. It is joined to or cut from the body as Add or cut a shape does.</div>`)}`;
}
// What the steps of this kind found (a piece that would print loose): the one being changed, or all of them.
function madeWarnings(type: string, editing?: Step<object>) {
  return (editing ? [editing] : project!.steps.filter((s) => s.type === type && s.enabled)).map((s) => stepWarnings(s as Step<object>)).join('');
}
function tubeApply() {
  const params = tubeParams();
  try {
    checkTube(params);
  } catch (e) {
    return toast((e as Error).message);
  }
  const editing = project!.steps.find((s) => s.id === ui.editStep && s.type === 'tube');
  viewport.showPieces(null);
  commit(() => {
    ui.editStep = null;
    ui.panel = 'tube';
    if (editing) {
      editing.params = params as unknown as StepParams;
      ui.tube!.editingId = editing.id;
      return;
    }
    const step = { id: newId(), type: 'tube', enabled: true, params: params as unknown as StepParams };
    const at = project!.steps.findIndex((s) => SHAPE_BEFORE.has(s.type));
    if (at < 0) project!.steps.push(step);
    else project!.steps.splice(at, 0, step);
    ui.tube!.editingId = step.id;
  });
  toast(editing ? 'Tube changed.' : `Tube ${params.mode === 'add' ? 'added' : 'cut'}. Click the step in the Steps list to change it.`);
}
function tubeClick(e: PointerEvent) {
  const o = ui.tube;
  if (!o?.drawing) return;
  const q = viewport.onAxisPlane(e, o.view);
  if (!q) return;
  const [ia, ib] = VIEW_AXES[o.view];
  o.points.push([round(q[ia]!, 3), round(q[ib]!, 3)]);
  renderPanel();
}
// Follow the body's lines (Anvil 2.0): the grooves the engine's rolling ball
// finds (panel lines, shut lines), as points; a clicked point within 1 mm of
// one (as the view shows it) goes onto it.
let lcFollow = false;
const grooveSnap: { key: number; points: Float32Array | null; busy: boolean } = { key: -1, points: null, busy: false };
function snapPoints() {
  // (the points of the body as built now only: while they are found, none, never the last build's)
  if (grooveSnap.key === buildToken) return grooveSnap.points;
  if (grooveSnap.busy || !bodyThere()) return null;
  grooveSnap.busy = true;
  const token = buildToken;  // (the build they were found on, not whatever is current when they come)
  call('engineQuery', { name: 'panelgrooves', params: { radius: 0.5, min: 0.03, shortest: 2, points: true } })
    .then((r) => ((grooveSnap.points = r?.numbers ?? null), (grooveSnap.key = token)))
    // (Stopped: looked for again at the next click.)
    .catch((e: Error) => cutShort(e) || ((grooveSnap.points = null), (grooveSnap.key = token)))
    .finally(() => {
      grooveSnap.busy = false;
      if (ui.panel === 'linecut') renderPanel();
    });
  return null;
}
// From the point of the body under the click (the side you see), the nearest
// groove point within 1 mm on the surface: never one on the far side, or inside.
function snapToLines(e: PointerEvent, ia: number, ib: number): [number, number] | null {
  const pts = snapPoints();
  const hit = viewport.pick(e);
  if (!pts || !hit) return null;
  const p = hit.point;
  let best = 1, at: [number, number] | null = null;
  for (let i = 0; i < pts.length; i += 3) {
    const d = Math.hypot(pts[i]! - p.x, pts[i + 1]! - p.y, pts[i + 2]! - p.z);
    if (d < best) (best = d), (at = [pts[i + ia]!, pts[i + ib]!]);
  }
  return at;
}


// A new line cut goes after Hollow and the arches, before what is fitted to the cut body.
const LINECUT_BEFORE = new Set(['windows', 'posts', 'mounts', 'lamps', 'panellines', 'text', 'interior', 'addpart']);
function lineCutClick(e: PointerEvent) {
  const o = ui.linecut;
  if (!o?.drawing) return;
  const q = viewport.onAxisPlane(e, o.view);
  if (!q) return;
  const [ia, ib] = VIEW_AXES[o.view];
  const snapped = lcFollow ? snapToLines(e, ia, ib) : null;
  // On the body: the point of the surface under the click (no parallax with a view in
  // perspective); off it, the view's plane through the car's middle.
  const on = snapped ? null : viewport.pick(e)?.point.toArray();
  const at = snapped ?? (on ? [on[ia]!, on[ib]!] : [q[ia]!, q[ib]!]);
  o.points.push([round(at[0]!, 3), round(at[1]!, 3)]);
  renderPanel();
}
function lineCutFinish() {
  const o = ui.linecut!;
  if (o.points.length < (o.closed ? 3 : 2)) return toast(o.closed ? 'An outline needs at least 3 points.' : 'A line needs at least 2 points.');
  o.drawing = false;
  setPointer('look');
  renderAll();
}

function raiseSelected() {
  if (!selectedCount) return toast('Select something first.');
  const o = raiseOptions();
  const faces: number[] = [];
  for (let f = 0; f < selection!.length; f++) if (selection![f]) faces.push(f);
  // The area as its triangles in space (three corners each), so the step can
  // sit before Hollow like the hammer and still find its area.
  const P = result!.positions, T = result!.indices;
  const area = faces.flatMap((f) => [0, 1, 2].flatMap((k) => [0, 1, 2].map((c) => round(P[T[f * 3 + k]! * 3 + c]!, 4))));
  const marks = drawnArea.marks(selectedCount);
  const params: RaiseParams = { area, ...(marks ? { marks } : {}), by: round(o.out ? o.by : -o.by, 3), soft: o.soft, minWall: PRINT_WALLS[printOf().process].min };
  commit(() => {
    const step = { id: newId(), type: 'raise', enabled: true, params: params as unknown as StepParams };
    const at = firstHollow();
    if (at < 0) project!.steps.push(step);
    else project!.steps.splice(at, 0, step);
  });
}

// ------------------------------------------------------------ add a part

const partMeshes = new Map<string, Mesh | null>(); // id → mesh read from the file (for showing and exporting)
function partMesh(id: string) {
  if (!partMeshes.has(id)) {
    const f = project!.parts?.[id];
    partMeshes.set(id, f ? readSTLMesh(f.bytes) : null);
  }
  return partMeshes.get(id);
}
const partSteps = () => project!.steps.filter((s) => s.type === 'addpart') as Step<object>[] as Step<PartParams>[];

async function loadPart(file: string, name: string, bytes: ArrayBuffer, place?: PartPlace) {
  const id = newId();
  const mesh = readSTLMesh(bytes);
  partMeshes.set(id, mesh);
  const b = result!.stats.bounds;
  const pb = bounds(mesh.positions);
  // Put it on top of the body, in the middle, at its own size.
  place ??= { x: round((b.min[0] + b.max[0]) / 2, 2), y: 0, z: round(b.max[2], 2), rx: 0, ry: 0, rz: 0, scale: 1, pair: false };
  project!.parts = { ...(project!.parts ?? {}), [id]: { fileName: file, bytes } };
  commit(() => project!.steps.push({ id: newId(), type: 'addpart', enabled: true, params: { part: id, name, place, join: true } }));
  const size = pb.size.map((v) => fmtLen(v, project!.units, 1)).join(' × ');
  toast(`${name} added (${size}). Put it in place with the numbers.`);
}

let partsShown: string | null = null;
function drawSeparateParts() {
  if (!result) return;
  const meshes: Mesh[] = [];
  for (const s of partSteps()) {
    if (!s.enabled || s.params.join) continue;
    const m = partMesh(s.params.part);
    if (m) meshes.push(...partPieces(m, s.params.place));
  }
  const key = JSON.stringify(partSteps().map((s) => [s.enabled, s.params]));
  if (key === partsShown) return;
  partsShown = key;
  if (!meshes.length) return viewport.setExtras(null);
  let pos: number[] = [], idx: number[] = [];
  for (const m of meshes) {
    const off = pos.length / 3;
    pos = pos.concat(Array.from(m.positions));
    for (const v of m.indices) idx.push(v + off);
  }
  viewport.setExtras({ positions: Float32Array.from(pos), indices: Uint32Array.from(idx) });
}

const partLib: { list: PartRow[] | null; busy: boolean; error: string | null } = { list: null, busy: false, error: null };
function partLibrary() {
  if (partLib.list || partLib.busy || partLib.error) return partLib.list ?? [];
  partLib.busy = true;
  library()
    .then(readLibrary)
    .catch((e: Error) => (partLib.error = e.message))
    .finally(() => {
      partLib.busy = false;
      if (ui.panel === 'addpart') renderPanel();
    });
  return [];
}

function panelAddPart(editing?: Step<PartParams>) {
  const u = project!.units;
  const steps = editing ? [editing] : partSteps();
  const nose = result!.stats.bounds.min[0];
  const lib = partLibrary();
  const field = (s: Step<PartParams>, k: keyof PartPlace, label: string, unit: string = u, value: number = (s.params.place[k] as number | undefined) ?? 0) =>

    `<span class="fx">${label}<span class="num"><input data-field="ap-${s.id}-${k}" type="number" step="any" value="${round(unit === u ? toUnits(value, u) : value, 3)}"><small>${unit}</small></span></span>`;
  // Each part its own section, open: its place, size and how it prints.
  const cards = steps
    .map((s) => {
      const p = s.params.place;
      const info = result!.results.find((r) => r.id === s.id);
      return S(
        `part-${s.id}`,
        esc(s.params.name),
        `${s.params.join ? 'joined' : 'own print'}${p.mirror ? ' · mirrored' : ''}${p.pair ? ' · pair' : ''}${s.enabled ? '' : ' · off'}`,
        `<span class="seg"><button data-act="ap-join" data-v="${s.id}|1" class="${s.params.join ? 'on' : ''}">Joined to the body</button><button data-act="ap-join" data-v="${s.id}|0" class="${s.params.join ? '' : 'on'}">Its own print</button></span>
        <div class="g3">${field(s, 'x', 'Along (from the nose)', u, p.x! - nose)}${field(s, 'y', 'Across')}${field(s, 'z', 'Height')}</div>
        <div class="g3">${field(s, 'rz', 'Turn (top view)', '°')}${field(s, 'ry', 'Tilt (side view)', '°')}${field(s, 'rx', 'Roll (front view)', '°')}</div>
        <div class="g3">${field(s, 'scale', 'Size ×', '×', p.scale ?? 1)}</div>
        <label class="chk"><input type="checkbox" data-field="ap-${s.id}-mirror" ${p.mirror ? 'checked' : ''}>Mirror the part (a left one becomes a right one)</label>
        <label class="chk"><input type="checkbox" data-field="ap-${s.id}-pair" ${p.pair ? 'checked' : ''}>A pair, mirrored on the other side (mirrors, scoops)</label>
        ${s.params.join ? `<div class="g2"><span class="fx">Fill the gap up to<span class="num"><input data-field="ap-${s.id}-fill" type="number" step="any" min="0" value="${round(toUnits(s.params.fill ?? 0, u), 3)}"><small>${u}</small></span></span><span class="fx">Fillet<span class="num"><input data-field="ap-${s.id}-fillet" type="number" step="any" min="0" value="${round(toUnits(s.params.fillet ?? 0, u), 3)}"><small>${u}</small></span></span></div>
        <div class="hint">The part is joined into one solid with the body. Fill the gap: under the part, where it is no higher above the body than this, it is filled down to the body, so a foot or a base sits flush. A fillet (0 for none) rounds where it meets the body.</div>
        <div class="row"><button class="btn sm ghost" data-act="ap-seat" data-v="${s.id}">Seat it on the body</button></div>` : ''}
        ${info?.state === 'error' ? `<div class="note bad">${esc(info.error)}</div>` : ''}
        <div class="row">${s.params.join ? '' : `<button class="btn sm" data-act="ap-export" data-v="${s.id}">${icon('export')}Export this part</button>`}
          <button class="btn sm ghost" data-act="ap-save" data-v="${s.id}">${icon('save')}Keep in library</button>
          <button class="btn sm icon ghost" data-act="remove-step" data-v="${s.id}" title="Remove this part">${icon('trash')}</button></div>`,
        { open: true },
      );
    })
    .join('');
  return `${head('Add a part', 'Load a wing, scoop, mirror or driver from an STL and put it on the body.')}
    ${madeWarnings('addpart', editing)}
    ${cards}
    ${
      lib.length || ui.libEdit
        ? S(
            'lib',
            'Your parts',
            `${lib.length} in the library`,
            `<div class="f">Your parts<div class="plist">${libraryTree('parts', lib, (r, depth) => treeRow('parts', r, depth, `<span><b>${esc(r.name)}</b><small>${esc(r.stlName)}</small></span>`, `<button class="btn sm" data-act="ap-lib-use" data-v="${r.id}">Use</button>`, `<button class="btn sm icon ghost" data-act="ap-lib-delete" data-v="${r.id}" title="Remove from the library">${icon('trash')}</button>`))}</div></div>
      <div class="row"><button class="btn sm ghost" data-act="lib-folder-new" data-v="parts||">${icon('plus')}New folder</button></div>`,
            { open: !steps.length },
          )
        : ''
    }
    <div class="row"><button class="btn primary sm" data-act="ap-load">${icon('open')}Load a part (STL)</button></div>
    ${about(
      '<div class="hint">Put the part in place with the numbers, then join it to the body or keep it as its own print.</div>',
      steps.length && '<div class="hint">A joined part becomes one piece with the body, on an open body too. A part of its own shows see-through and is exported on its own.</div>',
    )}`;
}

// ------------------------------------------------------------ final check

// The checks before printing, in their groups. Final check shows them; the top
// bar's Final check button shows the verdict (what is left to fix, to look at).
// (title and text are plain text: names from a project file go in them.)
const warningsOf = (step: Step<object>) => (result!.results.find((r) => r.id === step.id)?.info?.warnings ?? []) as string[];
/** Loose bits beside the body. A post or tab that hangs loose is told by its own step, so it is not counted here. */
const looseParts = () => Math.max(0, result!.stats.parts - 1 - project!.steps.reduce((n, s) => n + (s.enabled && (s.type === 'posts' || s.type === 'mounts') ? looseMade(warningsOf(s)) : 0), 0));
const stepTitle = (step: Step) => step.editor?.name || (STEP_NAMES[step.type] ?? 'A step');
/** scan: its button goes straight to the Scan Hollow. */
type FinalRow = { grp: string; state: string; title: string; text: string; tool?: string; scan?: true; label: string };
function finalRows(): FinalRow[] {
  const u = project!.units,
    s = result!.stats,
    pr = printOf();
  const rows: FinalRow[] = [];
  let grp = 'Printable';
  const row = (state: string, title: string, text: string, tool?: string, label = 'Fix') => rows.push({ grp, state, title, text, tool, label });
  const undone = (step: Step<object>) => result!.results.find((r) => r.id === step.id)?.state === 'error';
  // What could not be done is missing from the body. (The lamps have a row of their own for that.)
  const failed = result!.results.flatMap((r) => {
    const step = r.state === 'error' && project!.steps.find((x) => x.id === r.id);
    return step && step.type !== 'lamps' ? [{ step, why: r.error ?? '' }] : [];
  });
  for (const { step, why } of failed) row('bad', `${stepTitle(step)} not done`, `${why} The body is without it.`, STEP_PANEL[step.type], 'Look');
  if (s.faultyEdges) row('bad', 'Closed solid', `${s.faultyEdges.toLocaleString()} faulty edges: the slicer may print it wrong.`, 'fix');
  else if (s.openEdges) row('warn', 'Closed solid', `${s.openEdges.toLocaleString()} open edges. Close them, or check the slicer is happy.`, 'openings');
  else row('ok', 'Closed solid', 'No open or faulty edges.');
  // One solid (the native engine, engine-native/join.ts): what a step made as a piece of its
  // own (an interior, filled panes) joined to the body, instead of overlapping pieces for the
  // slicer. Posts, tabs and joined parts are in the body already.
  // (One piece has nothing to join. Asking would hold up every other question about a body just built for seconds.)
  const alone = s.parts === 1;
  const one = alone ? null : lookup('oneSolid');
  const j = one?.info;
  if (!one) {
    if (!alone) row('wait', 'One solid', 'Joining the pieces to the body…');
  }
  else if (j?.joined) {
    row(
      j.left ? 'warn' : 'ok',
      'One solid',
      j.left ? `${j.joined} pieces joined into one solid; ${j.left} left as they were (${j.why}).` : `All pieces joined into one solid (${j.joined} pieces): nothing left overlapping for the slicer.`,
    );
    // What the slicer will see: where the solid touches itself at a point or along an edge, the STL cannot keep it apart.
    if (one.file.faultyEdges) row('warn', 'In the STL file', `${one.file.faultyEdges.toLocaleString()} edges where the body touches itself at a point or along an edge: a sound solid, but the file shows them as faulty edges. Most slicers print it as it is.`, 'fix', 'Look');
    if (one.parts > 1) row('warn', 'Loose pieces', `${one.parts} separate pieces: a post or part that does not touch the body, or specks?`, 'parts', 'Look');
  } else {
    const loose = looseParts();
    if (loose) row('warn', 'Loose pieces', `${loose} loose piece${loose === 1 ? '' : 's'} beside the body: specks or broken bits?`, 'parts', 'Look');
  }
  // (A Hollow that could not be done made no wall.)
  const hollow = project!.steps.some((x) => x.type === 'hollow' && x.enabled && !undone(x));
  const facts = { hollowed: hollow, kind: hollow ? null : bodyIs(), wall: wallNow(), min: PRINT_WALLS[pr.process].min, process: pr.process, size: (mm: number) => fmtLen(mm, u) };
  if (hasWall(facts) && !facts.wall) lookup('wallSpots');
  const wl = wallLine(facts);
  rows.push({ grp, title: 'Wall', label: 'Fix', ...wl });
  // Anvil 2.0: skins crossing each other (the engine's check), hollows shut inside the
  // wall (they trap resin), and whether the body fits the printer.
  const chk = lookup('check') as { crossing?: number } | null;
  if (!chk) row('wait', 'Skins crossing', 'Checking where the surfaces cross each other…');
  else if (chk.crossing && project!.steps.some((x) => x.type === 'printable' && x.enabled)) row(chk.crossing > 100 ? 'warn' : 'ok', 'Skins crossing', `${chk.crossing.toLocaleString()} triangles still pass through each other after Make printable${chk.crossing > 100 ? '' : ': a few, where surfaces meet at a sharp edge'}.`);
  else if (chk.crossing) row('warn', 'Skins crossing', `${chk.crossing.toLocaleString()} triangles where the body's surfaces pass through each other: some slicers print those wrong. Make printable joins them into one clean surface, the outside kept.`, 'printable', 'Make printable');
  else row('ok', 'Skins crossing', 'No surfaces pass through each other.');
  if (hollow) {
    if (trapped.token !== buildToken) (trapped.token = buildToken), (trapped.list = trappedHollows(result!));
    const tl = trapped.list;
    if (tl.length && pr.process !== 'fdm') {
      const at = (p: [number, number, number]) => `${fmtLen(p[0] - result!.stats.bounds.min[0], u, 1)} behind the nose, ${fmtLen(p[2] - result!.stats.bounds.min[2], u, 1)} up`;
      row('warn', 'Trapped hollows', `${tl.length} hollow${tl.length === 1 ? '' : 's'} shut inside the wall: resin stays in ${tl.length === 1 ? 'it' : 'them'}. The biggest is ${u === 'in' ? `${round(tl[0]!.volume / 16387.064, 4)} in³` : `${round(tl[0]!.volume, 1)} mm³`}, ${at(tl[0]!.at)}: drill or cut a small drain hole into it (Shape › Add or cut a shape, a round of ${aboutLen(1)}).`, 'addshape', 'Cut a hole');
    } else if (tl.length) row('ok', 'Trapped hollows', `${tl.length} hollow${tl.length === 1 ? '' : 's'} shut inside the wall: fine for FDM.`);
    else row('ok', 'Trapped hollows', 'No hollows shut inside the wall.');
  }
  if (pr.bed) {
    const sz = result!.stats.bounds.size, [bx, by, bz] = pr.bed;
    const fits = (a: number, b: number) => (a <= bx && b <= by) || (a <= by && b <= bx);
    if (fits(sz[0], sz[1]) && sz[2] <= bz) row('ok', 'Fits the printer', `${fmtLen(sz[0], u, 1)} × ${fmtLen(sz[1], u, 1)} × ${fmtLen(sz[2], u, 1)} on a ${bx} × ${by} × ${bz} mm bed.`);
    else {
      // (by how much in the better of the two ways round on the bed, width counted too)
      const over = Math.max(Math.min(Math.max(sz[0] - bx, sz[1] - by), Math.max(sz[0] - by, sz[1] - bx)), sz[2] - bz, 0);
      row('warn', 'Fits the printer', `The body is ${fmtLen(sz[0], u, 1)} × ${fmtLen(sz[1], u, 1)} × ${fmtLen(sz[2], u, 1)}: ${fmtLen(over, u, 1)} too big for the ${bx} × ${by} × ${bz} mm bed. Slice it in two (Best place to slice).`, 'slice', 'Slice');
    }
  }
  grp = 'Fit';
  const c = project!.chassis;
  if (!c) row('warn', 'Chassis fit', 'No chassis set, so the fit is not checked.', 'chassis', 'Set up');
  else {
    const a = lookup('arches'),
      cl = clearanceNow();
    if (!a) row('wait', 'Chassis fit', 'Checking…');
    else if (!cl) row(clear.error ? 'warn' : 'wait', 'Chassis fit', clear.error ? `Not measured. ${clear.error}` : 'Measuring…', 'chassis', 'Look');
    else {
      const r = fitReport(c, a, cl.tyres);
      if (r.problems.length) row('bad', 'Chassis fit', `${r.problems.map((p) => ({ wheelbase: 'wheelbase', 'front-wide': 'front tyres stick out', 'rear-wide': 'rear tyres stick out', 'front-close': 'front tyres too close to the body', 'rear-close': 'rear tyres too close to the body' })[p] ?? p).join(', ')}.`, r.problems.includes('wheelbase') ? 'chassis' : 'tyres');
      else row('ok', 'Chassis fit', `${c.name}: arches and tyres line up.`);
    }
    row(c.clearance >= 0.5 ? 'ok' : 'warn', 'Ground clearance', c.clearance < 0 ? `The body hangs ${fmtLen(-c.clearance, u)} below the track.` : `The body is ${fmtLen(c.clearance, u)} above the track.`, 'chassis', 'Change');
    if (!cl) row(clear.error ? 'warn' : 'wait', 'Clearance', clear.error ? `Not measured. ${clear.error}` : 'Measuring…', 'clearance', 'Look');
    else if (cl.parts.length) row('bad', 'Clearance', `The body hits ${hitWords(cl.parts)}.${cl.up > 0 && roomDone() ? ` ${upWords(cl)}.` : ''}`, 'clearance', 'Show me');
    else row('ok', 'Clearance', `Tyres, guide and chassis clear the body by ${fmtLen(clearGap(), u)} or more.`);
  }
  const ps = postsStep();
  if (!ps) row(c ? 'warn' : 'info', 'Posts', 'No body posts yet.', 'posts', 'Add posts');
  else if (postsWrong(ps).length) row('warn', 'Posts', postsWrong(ps).join(' '), 'posts', 'Look');
  else if (!undone(ps)) row('ok', 'Posts', `${ps.params.posts!.length} × ${ps.params.type?.name ?? 'post'}.`);
  const ts = tabsStep(), tabWarns = ts ? warningsOf(ts) : [];
  if (tabWarns.length) row('warn', 'Tabs', tabWarns.join(' '), 'tabs', 'Look');
  else if (ts?.params.tabs?.length && !undone(ts)) row('ok', 'Tabs', `${ts.params.tabs.length} tab${ts.params.tabs.length === 1 ? '' : 's'}, all made.`);
  // Details that would not print well: cut in too deep, not on the body, or smaller than the printer shows.
  const detailed = project!.steps.filter((s) => s.enabled && !undone(s) && ['text', 'stamp', 'addshape', 'addpart', 'tube', 'round', 'raise', 'panellines'].includes(s.type));
  const warnsOf = (s: Step) => [...warningsOf(s), ...sizeWarnings(s.type, s.params, printOf(), aboutLen)];
  const detailWarns = detailed.flatMap(warnsOf);
  if (detailWarns.length) {
    const first = detailed.find((s) => warnsOf(s).length)!;
    row('warn', 'Details', detailWarns.join('; '), STEP_PANEL[first.type], 'Look');
  } else if (detailed.length) row('ok', 'Details', `${detailed.length} detail${detailed.length === 1 ? '' : 's'}, all on the body and big enough to print, with wall left behind what is cut in.`);
  grp = 'Windows, glass and lamps';
  const win = windowsStep();
  const winInfo = win && result!.results.find((r) => r.id === win.id)?.info;
  const masterStep = project!.steps.find((s) => s.enabled && s.type === 'hollow' && methodOf(s) === 'master');
  const masterWindows = ((masterStep && (result!.results.find((r) => r.id === masterStep.id)?.info as unknown as MasterInfo | undefined))?.windows ?? []).filter((x) => x.opened).length;
  // (On a body that just changed the windows are still being put in.)
  const moved = !!win && windowsOut;
  const holes = win ? 0 : holesNow().reduce((n, w) => n + (w.sides === 'both' ? 2 : 1), 0);
  if (moved) row(windowsFollow() ? 'wait' : 'warn', 'Windows', windowsFollow() ? 'The body changed: Anvil is putting the windows in again.' : 'The body changed, and Anvil could not look where the windows are now. They are left out until it can.', 'windows', 'Look');
  else if (win && undone(win)) void 0; // (told at the top)
  else if (win) {
    const byMaster = Number((winInfo as { byMaster?: number } | undefined)?.byMaster ?? 0);
    const warns = [...onceEach(winInfo?.warnings ?? []), ...bandWords((winInfo as { bands?: BandMade[] } | undefined)?.bands)];
    row(warns.length ? 'warn' : 'ok', 'Windows', warns.length ? warns.join('; ') : `${[`${allWindows().length} window${allWindows().length === 1 ? '' : 's'}`, winInfo?.cut && `${winInfo.cut} opening${winInfo.cut === 1 ? '' : 's'} cut cleanly`, byMaster && `${byMaster} opened by Master Hollow`, winInfo?.alreadyOpen && `${winInfo.alreadyOpen} open in the model already`].filter(Boolean).join(', ')}.`, 'windows', 'Look');
  } else if (masterWindows) row('ok', 'Windows', `${masterWindows} opened by the Master Hollow.`);
  else if (winPanel.list()?.kind === 'opencar') row('ok', 'Windows', 'An open car: it needs none.');
  else if (holes) row('ok', 'Windows', `${holes} open in the model already.`);
  else if (!winPanel.list() && (winPanel.lookFailed || (ui.panel === 'final' && bodyUnseen()))) row('warn', 'Windows', 'Anvil could not look for the windows, so it does not know if they are open and need glass.', 'windows', 'Look');
  else if (!winPanel.list()) row('info', 'Windows', ui.panel === 'final' ? 'Anvil is looking for the windows…' : 'Not looked for yet.', 'windows', 'Look');
  else {
    const ideas = openGuesses(winPanel.list()).length;
    row('info', 'Windows', ideas ? `No windows open yet. Anvil suggests ${ideas}: use them, or paint the body closed.` : 'No windows open: a closed body to paint.', 'windows', 'Look');
  }
  // Whoever cut them: open windows want glass.
  if (!moved && !(win && undone(win)) && (win || masterWindows || holes)) {
    const glass = glassPanel.finalRow() ?? (win ? null : { state: 'warn', text: 'Not made yet.', label: 'Make it' });
    if (glass) row(glass.state, 'Glass', glass.text, 'buck', glass.label);
  }
  const doubt = inDoubt(project!.windows, (windowsStep()?.params.windows ?? []) as StepWindow[]);
  const lamps = lampsPanel.finalRow();
  row(lamps.state, 'Lamps', lamps.text, lamps.label && 'lamps', lamps.label);
  if (doubt.length) row('warn', 'Do the windows still fit?', `The body changed under the ${doubt.map((n) => n.toLowerCase()).join(', the ')}. ${doubt.length === 1 ? 'It stays' : 'They stay'} as made until you say so in Windows.`, 'windows', 'Look');
  grp = 'Weight';
  if (s.volume) {
    const g = (s.volume / 1000) * MATERIALS[pr.material].density;
    const cg = s.centre;
    let where = '';
    if (cg && c) {
      const share = ((cg[0] - c.frontX) / c.wheelbase) * 100;
      where = ` Centre of weight ${Math.round(share)}% of the way from the front axle to the rear, ${fmtLen(cg[2] - groundZ(), u, 1)} above the track.`;
    } else if (cg) where = ` Centre of weight ${fmtLen(cg[0] - result!.stats.bounds.min[0], u, 1)} behind the nose.`;
    row('info', 'Weight', `${g.toFixed(1)} g in ${MATERIALS[pr.material].name}.${where}`);
  } else row('warn', 'Weight', 'Needs a closed body to work out.', 'openings', 'Close');
  return rows;
}
// What is left: [to fix, to look at], or null while a check is still running.
function finalVerdict() {
  if (!result || !project) return null;
  const rows = finalRows();
  if (rows.some((r) => r.state === 'wait')) return null;
  return { bad: rows.filter((r) => r.state === 'bad').length, warn: rows.filter((r) => r.state === 'warn').length };
}

const trapped: { token: number; list: ReturnType<typeof trappedHollows> } = { token: -1, list: [] };
// Printers, their beds (width × depth × height, mm).
const BEDS: [string, [number, number, number]][] = [
  ['Elegoo Mars 3', [143, 89, 175]],
  ['Elegoo Saturn 3', [218, 123, 250]],
  ['Anycubic Photon Mono X', [192, 120, 245]],
  ['Bambu Lab A1 mini', [180, 180, 180]],
  ['Bambu Lab X1 / P1', [256, 256, 256]],
  ['Prusa MK4', [250, 210, 220]],
];
function printerSection() {
  const pr = printOf(), b = pr.bed;
  const preset = b ? BEDS.find(([, s]) => s.join() === b.join())?.[0] ?? 'own' : '';
  const place = pr.place ?? 'model', fmt = pr.format ?? 'stl';
  return S('printer', 'Printer and file', `${b ? `${b.join(' × ')} mm bed` : 'no bed set'} · ${fmt.toUpperCase()} · ${place === 'model' ? 'as modelled' : place === 'roofdown' ? 'roof down' : 'open side down'}`, `<div class="f">Printer<select data-field="bed-preset"><option value=""${b ? '' : ' selected'}>Not set</option>${BEDS.map(([n]) => `<option${preset === n ? ' selected' : ''}>${n}</option>`).join('')}<option value="own"${preset === 'own' ? ' selected' : ''}>Other: type its bed</option></select></div>
    ${b ? `<div class="g2"><span class="fx">Width${numField('bed-x', b[0], 'mm')}</span><span class="fx">Depth${numField('bed-y', b[1], 'mm')}</span><span class="fx">Height${numField('bed-z', b[2], 'mm')}</span></div>` : ''}
    <div class="f">The file<span class="seg"><button data-act="print-format" data-v="stl" class="${fmt === 'stl' ? 'on' : ''}">STL</button><button data-act="print-format" data-v="3mf" class="${fmt === '3mf' ? 'on' : ''}">3MF</button></span></div>
    <div class="hint">${fmt === '3mf' ? '3MF keeps millimetres, and each piece (the body, a clip-in tray, a split-off part) is its own object.' : 'STL: the shape only, all pieces in one file.'}</div>
    <div class="f">Placed<span class="seg"><button data-act="print-place" data-v="model" class="${place === 'model' ? 'on' : ''}">As modelled</button><button data-act="print-place" data-v="roofdown" class="${place === 'roofdown' ? 'on' : ''}">Roof down</button><button data-act="print-place" data-v="opendown" class="${place === 'opendown' ? 'on' : ''}">Open side down</button></span></div>
    <div class="hint">Roof down suits resin (the open side up, so it drains); open side down suits FDM. Either way it sits on the bed, in the middle.</div>`, { open: false });
}
function panelFinal() {
  // Without a Windows step nobody may have looked yet which windows are open.
  if (!windowsStep() && !winPanel.list() && !winPanel.lookFailed && !ui.busy) void winPanel.known().then(() => project && ui.panel === 'final' && renderAll());
  const rows = finalRows();
  const bad = rows.filter((r) => r.state === 'bad').length, warn = rows.filter((r) => r.state === 'warn').length;
  const rowHtml = (r: (typeof rows)[number]) => `<div class="prow fc-${r.state}"><span class="dot ${r.state === 'ok' ? 'ok' : r.state === 'bad' ? 'bad' : r.state === 'warn' ? 'w' : 'no'}"></span><span><b>${esc(r.title)}</b><small>${esc(r.text)}</small></span>${r.tool ? `<button class="btn sm ghost" data-act="final-go" data-v="${r.scan ? 'scanhollow' : r.tool}">${r.label}</button>` : ''}</div>`;
  // The checks in their groups: a group with something to look at starts open, one where all is well folded.
  const groups = [...new Set(rows.map((r) => r.grp))]
    .map((g) => {
      const rs = rows.filter((r) => r.grp === g);
      const nb = rs.filter((r) => r.state === 'bad').length, nw = rs.filter((r) => r.state === 'warn').length;
      const sum = nb ? `${nb} to fix${nw ? `, ${nw} to look at` : ''}` : nw ? `${nw} to look at` : rs.some((r) => r.state === 'wait') ? 'checking…' : rs.every((r) => r.state === 'ok') ? 'all good' : '';
      return S(g.toLowerCase(), g, sum, `<div class="plist">${rs.map(rowHtml).join('')}</div>`, { open: rs.some((r) => r.state !== 'ok') });
    })
    .join('');
  return `${head('Final check', bad ? `${bad} thing${bad === 1 ? '' : 's'} to fix before printing${warn ? `, ${warn} to look at` : ''}.` : warn ? `Printable. ${warn} thing${warn === 1 ? '' : 's'} worth a look.` : 'Everything checks out. Ready to export.')}
    ${groups}
    ${printerSection()}
    <div class="row"><button class="btn primary sm" data-act="export">${icon('export')}Export ${(printOf().format ?? 'stl').toUpperCase()}</button>${glassPanel.made ? `<button class="btn sm" data-act="gl" data-v="export">${icon('export')}Export glass</button>` : ''}<button class="btn sm ghost" data-act="tool" data-v="variants">${icon('export')}Variants…</button><button class="btn sm ghost" data-editor-act="build-sheet" title="A page with the recipe, sizes, material and weight, to keep with the print">${icon('export')}Build sheet</button></div>`;
}

const TOOL_MENU: Record<string, string> = { tape: 'shape', bodyshape: 'shape', featurelayout: 'shape', panellines: 'shape', text: 'shape', interior: 'shell', lamps: 'windows', fix: 'repair', openings: 'repair', parts: 'repair', solid: 'repair', rebuild: 'repair', symmetry: 'repair', clearance: 'chassis', tabs: 'posts', unpost: 'posts', hollow: 'shell', paint: 'shell', chassis: 'chassis', posts: 'posts', windows: 'windows', buck: 'buck' };

// A step's line in the list, and when it kept what is under masking tape, that too.
function stepDetail(step: Step, info: StepInfo | undefined) {
  const line = stepLine(step, info);
  return info?.taped ? `${line} · tape kept` : line;
}

const warned = (info: StepInfo | undefined) => (info?.warnings?.length ? ` · ${info.warnings.length} warning${info.warnings.length === 1 ? '' : 's'}` : '');
function stepLine(step: Step, info: StepInfo | undefined) {
  if (step.type === 'tape') {
    const n = (step.params as { spots?: TapeSpot[] }).spots?.length ?? 0;
    return `${n} taped spot${n === 1 ? '' : 's'}`;
  }
  if (step.type === 'raise') {
    const p = step.params as object as RaiseParams;
    return `${(p.area ? p.area.length / 9 : runCount(p.faces ?? [])).toLocaleString()} triangles ${p.by >= 0 ? 'out' : 'in'} ${raiseLen(Math.abs(p.by), 2)}${p.soft ? `, soft edge ${raiseLen(p.soft, 1)}` : ''}`;
  }
  if (step.type === 'round') {
    const p = step.params as object as RoundParams;
    return `${fmtLen(p.size, project!.units, 2)} round, ${p.strokes.length} brush spots`;
  }
  if (step.type === 'stamp') {
    const p = step.params as object as StampParams;
    return `${STAMP_KINDS.find(([k]) => k === p.kind)?.[1] ?? p.kind}${p.count && p.kind !== 'filler' && p.kind !== 'duct' ? ` × ${p.count * (p.rows ?? 1)}` : ''}, ${p.mode === 'raise' ? 'raised' : 'pressed in'} ${fmtLen(p.depth, project!.units, 2)}${p.pair ? ', both sides' : ''}`;
  }
  if (step.type === 'tube') {
    const p = step.params as object as TubeParams;
    return `${fmtLen(p.diameter, project!.units, 1)} tube, ${p.points.length} points from the ${p.view}, ${p.mode === 'add' ? 'added' : 'cut'}${p.pair ? ', both sides' : ''}`;
  }
  if (step.type === 'addshape') {
    const p = step.params as object as ShapeParams,
      u = project!.units;
    return `${p.kind === 'round' ? 'round' : p.kind} ${p.size.map((x) => fmtLen(x, u, 1)).join(' × ')} ${p.mode === 'add' ? 'added' : 'cut'}${p.pair ? ', both sides' : ''}`;
  }
  if (step.type === 'linecut') {
    const p = step.params as object as LineCutParams;
    return `${p.closed ? 'outline' : 'line'} from the ${p.view}, ${p.points.length} points${p.flip ? ', swapped' : ''}${p.mirror ? ', mirrored' : ''}${p.rim === false ? ', left open' : ''}`;
  }
  if (step.type === 'chop') {
    const p = step.params as object as ChopParams,
      u = project!.units;
    const roof = p.front || p.rear ? (p.front === p.rear ? `roof down ${fmtLen(p.front, u, 1)}` : `roof down ${fmtLen(p.front, u, 1)} front, ${fmtLen(p.rear, u, 1)} rear`) : '';
    const rake = p.rake ? `nose ${p.rake > 0 ? 'down' : 'up'} ${fmtLen(Math.abs(p.rake), u, 1)}` : '';
    return [roof, rake].filter(Boolean).join(' · ') || 'no change';
  }
  if (step.type === 'bodyshape') {
    const p = step.params as object as BodyShapeParams,
      pc = (v: number) => `${v > 0 ? '+' : ''}${v}%`;
    const handles = (p as { handles?: unknown[] }).handles?.length ?? 0;
    const n = info?.warnings?.length, told = n ? ` · ${n} warning${n === 1 ? '' : 's'}` : '';
    if (handles && !p.front && !p.rear && !p.height) return `bent by the outline, ${handles} point${handles === 1 ? '' : 's'}${told}`;
    return `width ${pc(p.front)} → ${pc(p.rear)}, height ${pc(p.height)}, X ${fmtLen(p.from, project!.units, 1)} to ${fmtLen(p.to, project!.units, 1)}${handles ? `, bent by the outline (${handles} point${handles === 1 ? '' : 's'})` : ''}${told}`;
  }
  const p = step.params as object as StepLineParams,
    u = project!.units;
  if (step.type === 'orient') return `front ${p.front}, roof ${p.up}${p.turn ? `, turned ${p.turn}°` : ''}${p.tilt ? `, tilted ${p.tilt}°` : ''}${p.lean ? `, leaned ${p.lean}°` : ''}${p.mirror ? ', mirrored' : ''}`;
  if (step.type === 'scale') return `× ${round(p.factor, 4)}${p.along ? ` ${({ x: 'in length', y: 'in width', z: 'in height' } as Record<string, string>)[p.along!]} only` : ''}`;
  if (step.type === 'slice')
    return `${AXIS_NAMES[p.axis].toLowerCase()} at ${fmtLen(p.at, u)}${p.tilt ? `, tilted ${p.tilt}° along the ${LEAN_NAMES[p.lean as string]}` : ''} · keep ${p.keep === 'both' ? 'both' : KEEP_NAMES[p.axis][p.keep].toLowerCase()}${p.cap ? ' · closed' : ''}${info?.glue ? ` · ${info.glue} glue tab${info.glue === 1 ? '' : 's'}` : ''}${p.joint === 'lap' ? ' · lap joint' : p.joint === 'pins' ? ` · ${info?.pins ?? p.pins} pins` : ''}`;
  if (step.type === 'cutoff')
    return p.split
      ? `split off, ${p.cuts.length} cut${p.cuts.length === 1 ? '' : 's'}${p.mirror ? ', mirrored' : ''}${info ? ` · ${info.pins} pin${info.pins === 1 ? '' : 's'}` : ''}${info?.warnings?.length ? ` · ${info.warnings.length} warning${info.warnings.length === 1 ? '' : 's'}` : ''}`
      : `${p.cuts.length} cut${p.cuts.length === 1 ? '' : 's'}${p.mirror ? ', mirrored' : ''}${p.open ? ' · left open' : ''}${info?.changed ? ` · ${info.changed.toLocaleString()} triangles off` : ''}`;
  if (step.type === 'delete') {
    const told = info?.warnings?.length ? ` · ${info.warnings.length} warning${info.warnings.length === 1 ? '' : 's'}` : '';
    return (p.label === 'parts' ? `${info?.parts ?? p.parts} part${(info?.parts ?? p.parts) === 1 ? '' : 's'} removed` : `${p.marks ? 'the area you picked' : `${runCount(p.faces ?? []).toLocaleString()} triangles`}${p.wall ? ', through the wall' : ''}${p.patch === 'smooth' || p.patch === 'curve' ? ' · patched' : ''}`) + told;
  }
  if (step.type === 'repair') {
    if (!info) return 'clean up faults';
    const bits = [
      [info.specks, 'specks removed'],
      [info.collapsed! + info.doubled!, 'broken triangles removed'],
      [info.split, 'touching spots untangled'],
      [info.flipped, 'triangles turned round'],
      [info.holes, 'holes closed'],
    ].filter(([n]) => n);
    return bits.length ? bits.map(([n, t]) => `${n!.toLocaleString()} ${t}`).join(', ') : 'nothing needed fixing';
  }
  if (step.type === 'floor') return `${p.mode} at ${fmtLen(p.at, u)}${(p as unknown as { atRear?: number }).atRear != null ? `, ${fmtLen((p as unknown as { atRear: number }).atRear, u)} at the back` : ''}${(p as unknown as { lip?: number }).lip ? ` · floor opened, ${fmtLen((p as unknown as { lip: number }).lip, u)} lip kept` : ''}${(info as { how?: string } | undefined)?.how === 'exact' ? ' · exact' : ''}${p.mode === 'squish' ? `, ${fmtLen(p.blend, u)} zone` : ''}${info?.pressed ? ` · ${info.pressed}% pressed` : ''}${info?.walls ? ' · wall closed' : ''}${floorLooseCount(info) ? ` · ${floorLooseCount(info)} loose piece${floorLooseCount(info) === 1 ? '' : 's'} left out` : ''}`;
  if (step.type === 'hollow')
    return `wall ${fmtLen(p.wall, u)}${Number.isFinite(p.top) ? `, roof ${fmtLen(p.top, u)}` : ''}${p.strokes?.length ? `, ${p.strokes.length} painted` : ''}${p.clean ? ' · cleaned out' : ''}${tuneSummary(p, u)}${info?.oldWall ? ` · old wall was ${fmtLen(info.oldWall, u)}` : ''}${info?.solid ? ' · thin parts kept solid' : ''}${(info as { tapeSkipped?: string } | undefined)?.tapeSkipped ? ` · masking tape not kept: ${(info as { tapeSkipped: string }).tapeSkipped}` : ''}`;
  if (step.type === 'hammer')
    return `${p.blows.length} blow${p.blows.length === 1 ? '' : 's'}${p.dollies?.length ? `, ${p.dollies.length} dolly spots` : ''}${info?.added ? ` · ${info.added.toLocaleString()} edges split` : ''}`;
  if (step.type === 'stretch')
    return p.axis === 'x'
      ? `${p.amount >= 0 ? 'longer' : 'shorter'} by ${fmtLen(Math.abs(p.amount), u)} between the arches${p.where === 'plain' ? ', where it is plainest' : ''}${info?.mostTo != null && info.mostFrom != null ? ` · most of it in ${fmtLen(info.mostTo - info.mostFrom, u, 1)} round x ${fmtLen((info.mostFrom + info.mostTo) / 2, u, 1)}` : ''}`
      : `${p.amount >= 0 ? 'wider' : 'narrower'} by ${fmtLen(Math.abs(p.amount), u)}${p.widen === 'middle' ? ' in the middle' : p.widen === 'wings' ? ' at the wings' : ''}`;
  if (step.type === 'archflare') return `${FLARE_DESIGNS[(p as unknown as FlareParams).design]?.name ?? 'Arches'} · ${((info as { made?: unknown[] } | undefined)?.made ?? []).length} made${info?.warnings?.length ? ` · ${info.warnings.length} warning${info.warnings.length === 1 ? '' : 's'}` : ''}`;
  if (step.type === 'arches') return `${(p.which ?? []).join(' and ')} cut round the tyres${info?.walls ? ' · wall closed' : ''}`;
  if (step.type === 'mounts') {
    const n = (k: string) => p.tabs.filter((t) => t.kind === k).length;
    return [[n('screw'), 'screw tab'], [n('clip'), 'clip'], [n('afx'), 'AFX mount']].filter(([c]) => c).map(([c, w]) => `${c} ${w}${c === 1 ? '' : 's'}`).join(', ') + (info?.warnings?.length ? ` · ${info.warnings.length} warning${info.warnings.length === 1 ? '' : 's'}` : '');
  }
  if (step.type === 'makeroom') return info?.removed ? `${u === 'in' ? `${round(info.removed / 16387.064, 4)} in³` : `${round(info.removed, 1)} mm³`} from the inside${warned(info)}` : 'nothing taken';
  if (step.type === 'guidecut') return `${fmtLen(p.r, u, 1)} round${project!.chassis ? `, ${fmtLen(p.top - groundZ(), u, 1)} high` : ''}${info && !info.removed ? ' · nothing in the way' : ''}${info?.walls ? ' · wall closed' : ''}`;
  if (step.type === 'smooth')
    return `${p.marks ? 'the area you selected' : p.faces ? `${runCount(p.faces).toLocaleString()} selected triangles` : `${p.strokes.length} brush spot${p.strokes.length === 1 ? '' : 's'}`} · strength ${p.strength}${p.protect ? ' · inside only' : ''}`;
  if (step.type === 'addpart') return `${esc(p.name)} · ${p.join ? 'joined' : 'its own print'}${p.place?.pair ? ' · a pair' : ''}`;
  if (step.type === 'windows') {
    const warned = onceEach((info?.warnings ?? []) as string[]).length;
    return `${p.windows.length} window${p.windows.length === 1 ? '' : 's'}${info ? ` · ${info.cut} cut` : ''}${info?.alreadyOpen ? ` · ${info.alreadyOpen} already open` : ''}${info?.filled ? ` · ${info.filled} closed` : ''}${info?.recessed ? ` · ${info.recessed} recessed` : ''}${info?.outside ? ` · ${info.outside} glass outside` : ''}${warned ? ` · ${warned} warning${warned === 1 ? '' : 's'}` : ''}${info?.how === 'exact' ? ' · cut exactly' : ''}`;
  }
  if (step.type === 'posts')
    return `${p.posts.length} × ${p.type?.name ?? 'post'}${p.length > 0 ? `, ${fmtLen(p.length, u, 1)} long` : ''}${info?.warnings?.length ? ` · ${info.warnings.length} warning${info.warnings.length === 1 ? '' : 's'}` : ''}`;
  if (step.type === 'thicken') return `to ${fmtLen(p.wall, u)}, on the hidden side`;
  if (step.type === 'unaxle') return `${info?.removed ?? 0} axle end${info?.removed === 1 ? '' : 's'} gone`;
  if (step.type === 'unpost') return `${info?.removed ?? 0} post${info?.removed === 1 ? '' : 's'} gone${info?.warnings?.length ? ` · ${info.warnings.length} warning${info.warnings.length === 1 ? '' : 's'}` : ''}`;
  if (step.type === 'lamps') return `${info ? madeCount(info as unknown as LampsInfo) : p.lamps.length} made${info?.warnings?.length ? ` · ${info.warnings.length} warning${info.warnings.length === 1 ? '' : 's'}` : ''}`;
  if (step.type === 'interior') return `tray at ${fmtLen(p.z, u, 1)}${p.driver ? ' · driver' : ''} · ${p.mount === 'joined' ? 'joined' : 'clip-in'}${info?.warnings?.length ? ` · ${info.warnings.length} warning${info.warnings.length === 1 ? '' : 's'}` : ''}`;
  if (step.type === 'panellines') return `${fmtLen(p.depth, u, 2)} deep${p.marks || p.faces ? ' · in the selection' : ''}${info ? ` · ${info.moved!.toLocaleString()} points` : ''}`;
  if (step.type === 'text') return p.texts.map((t) => `${esc(t.label)}${t.mode === 'cut' ? ' cut in' : ' raised'}`).join(', ');
  if (step.type === 'symmetrize') {
    const q = step.params as { keep: string; at?: number; turn?: number; tilt?: number };
    return `${q.keep === 'average' ? 'both sides averaged and mirrored' : `${q.keep} side kept and mirrored`}${Math.abs(q.at ?? 0) > 0.001 ? ` · line at ${fmtLen(q.at!, u, 2)}` : ''}${q.turn || q.tilt ? ` · turned ${round(q.turn ?? 0, 2)}°, tilted ${round(q.tilt ?? 0, 2)}°` : ''}`;
  }
  if (step.type === 'printable') return `skins joined on a ${fmtLen(p.cell, u, 2)} grid, the outside kept${info ? ` · ${(info as { triangles?: number }).triangles?.toLocaleString() ?? ''} triangles` : ''}`;
  if (step.type === 'rebuild') return `${fmtLen(p.cell, u, 2)} grid${(p as unknown as { gap?: number }).gap ? ` · gaps up to ${fmtLen((p as unknown as { gap: number }).gap, u, 2)} closed` : ''}${info ? ` · ${info.triangles!.toLocaleString()} triangles` : ''}`;
  if (step.type === 'solid')
    return `${info ? (info.removed ? `${info.removed.toLocaleString()} triangles of the inside removed` : `${info.closed ?? 0} opening${info.closed === 1 ? '' : 's'} closed`) : 'made solid'}${p.bottom != null ? ` · flat bottom at ${fmtLen(p.bottom, u)}` : ''}`;
  if (step.type === 'fill') {
    const n = info?.closed ?? (p.openings ?? p.loops ?? []).length;
    return `${n} opening${n === 1 ? '' : 's'} · ${p.mode}${warned(info)}`;
  }
  if (step.type === 'scansmooth') return `strength ${p.strength}, within ${fmtLen(p.tolerance, u, 3)}${p.edges ? `, rims within ${fmtLen(p.rim ?? p.tolerance * 4, u, 2)}` : ''}`;
  if (step.type === 'reduce')
    return info ? `${info.after!.toLocaleString()} of ${info.before!.toLocaleString()} triangles · within ${fmtLen(info.moved!, u, 3)}` : `keep ${Math.round(p.target * 100)}%`;
  return '';
}

function renderSteps() {
  const el = $('#steps');
  if (!project) {
    el.innerHTML = '<div class="muted" style="font-size:12px;padding:4px">Nothing yet.</div>';
    return;
  }
  const states = new Map((result?.results ?? []).map((r) => [r.id, r]));
  el.innerHTML =
    `<div class="sp fixed"><span class="n">1</span><span class="t">Import<small>${esc(project!.source.fileName)}</small></span></div>` +
    project!.steps
      .map((s, i) => {
        if (!matchesStep(s, editor.search)) return '';
        const r = states.get(s.id);
        const cls = [ui.editStep === s.id ? 'on' : '', s.enabled ? '' : 'off', r?.state === 'error' ? 'error' : ''].join(' ');
        const detail = r?.state === 'error' ? inUnits(r.error ?? '') : stepDetail(s, r?.info);
        const name = s.type === 'delete' && s.params.label === 'parts' ? 'Remove parts' : (STEP_NAMES[s.type] ?? s.type);
        return `<div class="sp ${cls}" data-act="edit-step" data-v="${s.id}" title="${esc(detail)}"><span class="n">${i + 2}</span>
          <span class="t">${s.editor?.name ? esc(stepName(s)) : name}${s.editor?.notes ? ` <span class="muted" title="${esc(s.editor.notes)}">· note</span>` : ''}<small>${esc(detail)}</small></span>
          <button data-act="toggle-step" data-v="${s.id}" title="${s.enabled ? 'Switch off' : 'Switch on'}">${icon(s.enabled ? 'eye' : 'eyeoff')}</button>
          <button data-act="remove-step" data-v="${s.id}" title="Remove this step">${icon('x')}</button></div>`;
      })
      .join('') +
    (editor.search.trim() && !project!.steps.some((s) => matchesStep(s, editor.search)) ? '<div class="muted" style="font-size:12px;padding:4px">No step matches.</div>' : '');
}

function renderStatus() {
  const el = $('#status');
  if (!result) {
    el.innerHTML = `<span class="sb"><span class="dot no"></span><b>Model</b>none open</span><span class="sb end">Anvil ${__ANVIL_VERSION__}</span>${footBrand}`;
    return;
  }
  const s = result!.stats,
    u = project!.units,
    b = s.bounds.size;
  const problems: string[] = [];
  if (s.openEdges) problems.push(`${s.openEdges.toLocaleString()} open edges`);
  if (s.faultyEdges) problems.push(`${s.faultyEdges.toLocaleString()} edge faults`);
  const loose = looseParts();
  if (loose) problems.push(`${loose} loose part${loose === 1 ? '' : 's'}`);
  const broken = result!.results.filter((r) => r.state === 'error').length;
  if (broken) problems.push(`${broken} step${broken > 1 ? 's' : ''} could not be done`);
  // One line for what is wrong, and it opens Final check; the facts beside it stay plain.
  const verdict = finalVerdict();
  const alert = problems.length || verdict?.bad
    ? `<button class="sb alert bad" data-act="final" title="Open Final check">${icon('warn')}${problems[0] ?? `${verdict!.bad} to fix`}${problems.length > 1 ? ` · ${problems.length - 1} more` : ''}</button>`
    : verdict?.warn
      ? `<button class="sb alert warn" data-act="final" title="Open Final check">${icon('warn')}${verdict.warn} to look at</button>`
      : '';
  el.innerHTML = `
    <span class="sb" title="${problems.join(', ') || 'One closed piece, no faults'}"><span class="dot ${problems.length ? 'w' : 'ok'}"></span><b>Model</b>${s.triangles.toLocaleString()} triangles</span>
    <span class="sb" title="Length × width × height"><b>Size</b>${b.map((x) => fmtLen(x, u).replace(/ (mm|in)$/, '')).join(' × ')} ${u}</span>
    ${selectedCount ? `<span class="sb"><span class="dot sel"></span><b>Selected</b>${selectedCount.toLocaleString()}</span>` : ''}
    ${chassisStatus()}
    ${wallStatus()}
    ${alert}
    <span class="sb end state" id="state"></span>
    <span class="sb units" role="group" aria-label="Units">${(['mm', 'in'] as const).map((x) => `<button data-act="units" data-v="${x}" class="${u === x ? 'on' : ''}" aria-pressed="${u === x}">${x}</button>`).join('')}</span>
    <span class="sb ver">Anvil ${__ANVIL_VERSION__}</span>${footBrand}`;
  renderState();
  renderSelBar();
  renderProgress();
}

// ------------------------------------------------------------ guides on the car

function applyGuide() {
  const editing = project?.steps.find((s) => s.id === ui.editStep);
  const slicing = result && ((ui.panel === 'slice' && !ui.editStep) || editing?.type === 'slice');
  if (slicing && ui.slice.at != null) {
    const s = ui.slice;
    viewport.planeGuide(s.axis as Axis, s.at!, undefined, s.tilt && s.lean !== s.axis ? { tilt: s.tilt, lean: s.lean as Axis, pivot: s.pivot ?? slicePivot(s.lean) } : null);
  }
  else if (result && ui.solid?.flat && (editing ? editing.type === 'solid' : ui.panel === 'solid')) viewport.planeGuide('z', ui.solid!.bottom);
  else if (result && ui.sym && (editing ? editing.type === 'symmetrize' : ui.panel === 'symmetry')) viewport.planeGuide('y', ui.sym!.at);
  else if (result && ui.interior && !editing && ui.panel === 'interior') viewport.planeGuide('z', ui.interior!.z);
  else if (masterOpen() && ui.master?.edge === 'flat' && ui.master.edgeAt != null) viewport.planeGuide('z', ui.master.edgeAt, 0x3b9cff);
  else viewport.planeGuide(null);
  // Glue tabs or the interior about to be made, in amber.
  const glueOwner = !editing && result ? (ui.panel === 'slice' ? 'slice' : ui.panel === 'cutoff' && ui.cutoff.split ? 'cut' : null) : null;
  viewport.showPieces(glueOwner ? (cutViewNow(glueOwner)?.pieces ?? null) : !editing && ui.panel === 'interior' ? (interiorNow()?.pieces ?? null) : null);
  // A shape or a tube about to be made, see-through.
  if (!glueOwner && shapeOpen()) shapePreview();
  else if (!glueOwner && tubeOpen()) tubePreview();
  // Cut off: the planes with their handles, and the part that goes in red.
  const cutting = result && ((ui.panel === 'cutoff' && !ui.editStep) || editing?.type === 'cutoff');
  const s = ui.cutoff;
  viewport.setCutter(cutting && s.cuts.length ? { cuts: s.cuts as CutterPlane[], active: s.active, mirror: s.mirror, mode: s.mode } : null, cutChanged);
  let pv: { faces?: Uint8Array | null; color?: number[] } | null = cutting && !editing && s.cuts.length ? cutViewNow('cut') : null;
  // Make solid: the inner skin that goes, in red.
  if (!pv && result && ui.panel === 'solid' && !ui.editStep && lookups.solid.token === buildToken) pv = lookups.solid.value;
  // Clearance: where the body comes too close to the chassis, in red.
  if (!pv && result && project!.chassis && ui.panel === 'clearance' && !ui.editStep) pv = clearanceNow();
  // Panel lines: the grooves found, in red.
  if (!pv && result && ui.panel === 'panellines' && !ui.editStep) pv = groovesNow();
  // Symmetrize: the side that goes, in red.
  if (!pv && result && ui.sym && ui.panel === 'symmetry' && !ui.editStep) pv = { faces: symmetryFaces() };
  // Cut along a line: the line, and the part that goes in red.
  const lc = lineCutCurves() ?? tubeCurves() ?? stampCurves();
  if (lc) {
    viewport.curves(lc);
    lineCurvesShown = true;
  } else if (lineCurvesShown) {
    lineCurvesShown = false;
    if (!masterShown) viewport.curves(null);
  }
  if (!pv && result && lineCutOpen()) pv = lineCutPreview();
  // Round an edge: the sharp edges under the brush show while brushing (see roundEdgesAt).
  if (roundShown && !(ui.panel === 'round' && ui.pointer === 'round')) {
    viewport.markEdges(null);
    roundShown = false;
  }
  // Masking tape: the taped faces, in the colour of tape.
  if (!pv && result && (ui.panel === 'tape' || editing?.type === 'tape')) pv = tapePreview();
  if (pv?.faces) {
    viewport.paintSelection(pv.faces, pv.color);
    ui.cutPainted = true;
  } else if (ui.cutPainted) {
    ui.cutPainted = false;
    viewport.paintSelection(selection);
  }
}

// ------------------------------------------------------------ selection

function setPointer(tool: string) {
  if (ui.pointer !== tool) clearMeasure();
  ui.pointer = tool;
  viewport.setOrbitButton(tool === 'look' ? 'left' : 'right');
  (viewport.brushRing as (hit: null) => void)(null);
  if (['brush', 'lasso', 'connected'].includes(tool)) {
    // Selecting for Raise or sink, or the Eraser, stays in its panel.
    if (ui.panel !== 'raise' && ui.panel !== 'eraser') ui.panel = 'select';
    ui.editStep = null;
  } else if (['square', 'rect', 'face'].includes(tool)) {
    ui.panel = 'eraser';
    ui.editStep = null;
  } else if (tool === 'paint') {
    ui.panel = 'paint';
  } else if (tool === 'hammer') {
    ui.panel = 'hammer';
    ui.editStep = null;
  } else if (tool === 'tape') {
    ui.panel = 'tape';
  } else if (tool === 'round') {
    ui.panel = 'round';
    ui.editStep = null;
  } else if (tool === 'distance' || tool === 'wall' || tool === 'along' || tool === 'thinwall') {
    ui.panel = 'measure';
    ui.editStep = null;
    clearMeasure();
  }
}

// Protect the outside: on by default, and only meaningful once the body has
// an inside (after Hollow). Then selections and smoothing leave the outer skin alone.
const protectActive = () => project!.protect !== false && project!.steps.some((s) => s.type === 'hollow' && s.enabled) && !builtQuick;

/** mark: what was drawn to pick them (null: One panel, Grow and Shrink go by the triangles). stroke: the drag it belongs to. */
function applyFaces(faces: Iterable<number>, mode: string, mark: AreaMark | null = null, stroke: object | null = null) {
  if (!selection) return;
  const was = selectedCount;
  let outer: Int8Array | null = null;
  if (protectActive() && mode !== 'remove') {
    outer = lookup('skins');
    if (!outer) return toast('Finding the outside of the body… try again in a moment.');
  }
  if (mode === 'replace') selection!.fill(0);
  const v = mode === 'remove' ? 0 : 1, got: number[] = [];
  for (const f of faces) {
    if (outer && outer[f] === 1) continue;
    selection![f] = v;
    got.push(f);
    if (project!.mirror) {
      const m = viewport.mirrorOf(f);
      if (m >= 0 && !(outer && outer[m] === 1)) (selection![m] = v), got.push(m);
    }
  }
  selectionChanged();
  const clip = viewport.clipping[0];
  drawnArea.add(mode, mark && { ...mark, ...(mode === 'remove' ? { off: true } : {}), ...(project!.mirror ? { both: true } : {}), ...(outer ? { inside: true } : {}), ...(clip ? { clip: [...clip.normal.toArray(), clip.constant] } : {}) }, was, selectedCount, stroke, got);
}
/** The area that is selected, as a step keeps it: what was drawn, not which triangles were red. */
const pickedArea = () => drawnArea.all(selectedCount, selection!, result!);
/** From where the user looks. (seen: only what he can see from there.) */
const viewMark = (seen: boolean): AreaMark => ({ view: viewport.viewDirection().toArray(), ...(viewport.camera === viewport.perspective ? { eye: viewport.camera.position.toArray() } : {}), ...(seen ? {} : { through: true }) });
/** A line drawn on the screen, as it lies before the user. */
function lassoMark(points: [number, number][], seen: boolean): AreaMark | null {
  const through = viewport.controls.target.toArray() as Vec3, line: number[] = [];
  let last: [number, number] | null = null;
  for (const [x, y] of points) {
    if (last && Math.hypot(x - last[0], y - last[1]) < 2) continue;
    const p = viewport.onViewPlane({ clientX: x, clientY: y }, through);
    if (!p) return null;
    line.push(...p), (last = [x, y]);
  }
  return line.length < 9 ? null : { line, ...viewMark(seen) };
}

function selectionChanged() {
  let n = 0;
  for (let i = 0; i < selection!.length; i++) n += selection![i];
  selectedCount = n;
  viewport.paintSelection(selection);
  const count = $('#sel-count');
  if (count) count.textContent = n.toLocaleString();
  for (const b of document.querySelectorAll<HTMLButtonElement>('[data-act="sel-delete"], [data-act="smooth-sel"], [data-act="sel-grow"], [data-act="sel-shrink"], [data-act="raise-apply"]')) b.disabled = !n || (b.dataset.act === 'sel-delete' && !!b.dataset.v && erasesWall());
  for (const el of document.querySelectorAll('[data-count="sel"]')) el.textContent = n.toLocaleString();
  for (const b of document.querySelectorAll<HTMLButtonElement>('#panel [data-act="tool"][data-v="smooth"]')) b.disabled = !n;
  renderStatus();
}

// A triangle's facing, for telling panels apart by their sharp edges.
function faceNormal(f: number): Vec3 {
  const P = result!.positions, T = result!.indices;
  const [a, b, c] = [T[f * 3] * 3, T[f * 3 + 1] * 3, T[f * 3 + 2] * 3];
  const u = [P[b] - P[a], P[b + 1] - P[a + 1], P[b + 2] - P[a + 2]], w = [P[c] - P[a], P[c + 1] - P[a + 1], P[c + 2] - P[a + 2]];
  const n: Vec3 = [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]];
  const l = Math.hypot(...n) || 1;
  return n.map((x) => x / l) as Vec3;
}

// Everything joined to a triangle; with an angle, only as far as the edges
// sharper than it (one panel: a bonnet up to its shut lines and creases);
// with facing, only triangles turned towards the view (not round the edge of
// a thin panel onto its underside).
// Panel to its shut lines (Anvil 2.0): the faces on the shut lines the engine's rolling ball finds, for this build.
// stopped: the build it was stopped on, so that nobody is told there are none.
const shutLines: { token: number; faces: Uint8Array | null; busy: boolean; stopped: number } = { token: -1, faces: null, busy: false, stopped: -1 };
function shutLineFaces(): Uint8Array | null {
  if (shutLines.token === buildToken) return shutLines.faces;
  if (!shutLines.busy && shutLines.stopped !== buildToken && bodyThere()) {
    shutLines.busy = true;
    const token = buildToken;
    call('engineQuery', { name: 'panelgrooves', params: { radius: 0.5, min: 0.03, shortest: 3 } })
      .then((r) => ((shutLines.faces = r?.bytes ?? null), (shutLines.token = token)))
      .catch((e: Error) => (cutShort(e) ? (shutLines.stopped = token) : ((shutLines.faces = null), (shutLines.token = token))))
      .finally(() => ((shutLines.busy = false), renderPanel()));
  }
  return null;
}
function connectedFaces(start: number, sharp = 0, facing: Vec3 | null = null, barrier: Uint8Array | null = null) {
  const twins = result!.twins,
    seen = new Uint8Array(selection!.length),
    out = [start],
    stack = [start];
  seen[start] = 1;
  const limit = sharp > 0 ? Math.cos((sharp * Math.PI) / 180) : -2;
  while (stack.length) {
    const f = stack.pop()!;
    const nf = sharp > 0 ? faceNormal(f) : null;
    for (let e = f * 3; e < f * 3 + 3; e++) {
      const t = twins[e];
      if (t < 0) continue;
      const g = Math.floor(t / 3);
      if (nf && !seen[g]) {
        const ng = faceNormal(g);
        if (nf[0] * ng[0] + nf[1] * ng[1] + nf[2] * ng[2] < limit) continue;
      }
      // (A shut line stops it: the face on it is taken, its other side not.)
      if (barrier && barrier[f] && !seen[g]) continue;
      if (facing && !seen[g]) {
        const ng = faceNormal(g);
        if (ng[0] * facing[0] + ng[1] * facing[1] + ng[2] * facing[2] > 0) continue;
      }
      if (!seen[g]) {
        seen[g] = 1;
        out.push(g);
        stack.push(g);
      }
    }
  }
  return out;
}

// Grow: the selection takes in every triangle beside it. Shrink: it lets go of its rim.
function growSelection(grow: boolean) {
  if (!selectedCount) return toast('Select something first.');
  const twins = result!.twins,
    out: number[] = [];
  for (let f = 0; f < selection!.length; f++) {
    if (!selection![f]) continue;
    for (let e = f * 3; e < f * 3 + 3; e++) {
      const t = twins[e];
      const g = t < 0 ? -1 : Math.floor(t / 3);
      if (grow && g >= 0 && !selection![g]) out.push(g);
      if (!grow && (g < 0 || !selection![g])) {
        out.push(f);
        break;
      }
    }
  }
  applyFaces(out, grow ? 'add' : 'remove');
  drawnArea.only(selection!, selectedCount);
}

function deleteSelected(patch?: string) {
  if (!selectedCount) return toast('Select something first.');
  const wall = ui.panel === 'eraser' && erasesWall();
  // ('curve': Anvil 2.0's patch that carries the panel's curve across; 'smooth' in an
  // older project is Anvil 1's soap film, and replays as that)
  const params = { marks: pickedArea(), ...(wall ? { wall, wallMax: eraseWallMax() } : patch === 'smooth' ? { patch: 'curve' } : {}) } as unknown as StepParams;
  commit(() => project!.steps.push({ id: newId(), type: 'delete', enabled: true, params }));
  toast(`Deleted the area${wall ? ', through the wall' : patch === 'smooth' ? ' and patched the hole' : ''}. Undo or switch the step off to bring it back.`);
}

// ------------------------------------------------------------ measuring

function clearMeasure() {
  ui.measure = [];
  viewport.clearOverlay();
}

// Measure, Anvil 2.0: along the surface (the engine's shortest way over the
// body, as a tape measure on the car reads it) and the thinnest wall round a
// click (from the wall map, within 3 mm).
async function measureAlong(a: PickHit, b: PickHit) {
  const u = project!.units;
  const r = await call('engineQuery', { name: 'along', params: { from: a.point.toArray(), to: b.point.toArray(), fromNormal: a.normal.toArray(), toNormal: b.normal.toArray() } }).catch((e: Error) => (toast(e.message, 'bad'), null));
  const v = r?.value as { length?: number; straight?: number; error?: string } | undefined;
  if (!r) return toast('Along the surface needs the engine.', 'bad');
  if (!v?.length || v.error) return toast(v?.error ?? 'No way over the surface was found.', 'bad');
  const pts = r.numbers!;
  for (let i = 3; i < pts.length; i += 3) viewport.segment({ x: pts[i - 3]!, y: pts[i - 2]!, z: pts[i - 1]! }, { x: pts[i]!, y: pts[i + 1]!, z: pts[i + 2]! }, 0xf2b705);
  const mid = Math.floor(pts.length / 6) * 3;
  viewport.label(a.point.clone().set(pts[mid]!, pts[mid + 1]!, pts[mid + 2]!), fmtLen(v.length, u));
  ui.measure.along = { length: v.length, straight: v.straight ?? a.point.distanceTo(b.point) };
  renderPanel();
}
function measureThinnest(hit: PickHit) {
  const u = project!.units;
  const t = lookup('thickness');
  if (!t || !result) return toast('The wall map is still being made: click again in a moment.'), renderPanel();
  const P = result.positions,
    p = hit.point,
    r2 = 3 * 3;
  // The thinnest 2% of the readings round the click are passed over, as the
  // status bar's "min" does: where a model's skins cross, the wall map reads
  // near nothing, which is not a wall.
  const near: number[] = [];
  for (let v = 0; v < t.length; v++) {
    const w = t[v]!;
    if (!(w > 0)) continue;
    const dx = P[v * 3]! - p.x, dy = P[v * 3 + 1]! - p.y, dz = P[v * 3 + 2]! - p.z;
    if (dx * dx + dy * dy + dz * dz <= r2) near.push(v);
  }
  near.sort((x, y) => t[x]! - t[y]!);
  const at = near.length ? near[Math.floor(near.length * 0.02)]! : -1;
  const best = at >= 0 ? t[at]! : Infinity;
  clearMeasure();
  viewport.marker(hit.point);
  if (at < 0) {
    ui.measure.wallMiss = true;
    return renderPanel();
  }
  const q = { x: P[at * 3]!, y: P[at * 3 + 1]!, z: P[at * 3 + 2]! };
  viewport.marker(q, 0xe5484d);
  viewport.label(hit.point.clone().set(q.x, q.y, q.z), fmtLen(best, u));
  ui.measure.thin = best;
  renderPanel();
}

function measureClick(hit: PickHit) {
  const u = project!.units;
  if (ui.pointer === 'thinwall') return measureThinnest(hit);
  if (ui.pointer === 'along') {
    if (ui.measure.length >= 2) clearMeasure();
    ui.measure.push(hit);
    viewport.marker(hit.point);
    if (ui.measure.length === 2) void measureAlong(ui.measure[0]!, ui.measure[1]!);
    return renderPanel();
  }
  if (ui.pointer === 'distance') {
    if (ui.measure.length >= 2) clearMeasure();
    ui.measure.push(hit);
    viewport.marker(hit.point);
    if (ui.measure.length === 2) {
      const [a, b] = ui.measure;
      viewport.segment(a.point, b.point);
      viewport.label(a.point.clone().lerp(b.point, 0.5), fmtLen(a.point.distanceTo(b.point), u));
    }
  } else {
    clearMeasure();
    const t = viewport.thicknessAt(hit);
    viewport.marker(hit.point);
    if (t) {
      viewport.marker(t.end, 0x3b9cff);
      viewport.segment(hit.point, t.end, 0x3b9cff);
      viewport.label(hit.point, fmtLen(t.distance, u));
      ui.measure.wall = t.distance;
    } else ui.measure.wallMiss = true;
  }
  renderPanel();
}

// ------------------------------------------------------------ pointer on the car

const canvas = viewport.canvas;
let drag: Drag | null = null;
// A drawn line (Cut along a line, Tube along a line): drag its points to move
// them, Shift-click on the line to put one in, Alt-click a point to take it out.
// Listened for first (capture), so the view does not turn while a point moves.
function editableLine() {
  const b = result?.stats.bounds;
  if (!b || ui.busy) return null;
  const lc = ui.linecut;
  if (lc && lineCutOpen() && !lc.drawing && lc.points.length) {
    const id = VIEW_AXES[lc.view][2];
    return { o: lc as { view: LineView; points: number[][] }, depth: (b.min[id]! + b.max[id]!) / 2, closed: !!lc.closed, least: lc.closed ? 3 : 2 };
  }
  const t = ui.tube;
  if (t && tubeOpen() && !t.drawing && t.points.length) return { o: t as { view: LineView; points: number[][] }, depth: t.depth, closed: false, least: 2 };
  return null;
}
type EditLine = NonNullable<ReturnType<typeof editableLine>>;
const lineScreen = (L: EditLine) =>
  L.o.points.map((q) => {
    const [ia, ib, id] = VIEW_AXES[L.o.view];
    const v = [0, 0, 0];
    v[ia] = q[0]!;
    v[ib] = q[1]!;
    v[id] = L.depth;
    return viewport.screenOf(v as Vec3);
  });
let pointDrag: { L: EditLine; i: number } | null = null;
function lineEdited() {
  lineCutPv = null;
  renderPanel();
}
canvas.addEventListener(
  'pointerdown',
  (e) => {
    if (e.button !== 0 || !result) return;
    const L = editableLine();
    if (!L) return;
    const sp = lineScreen(L);
    let i = -1, best = 10;
    sp.forEach((s, k) => {
      const d = Math.hypot(s.x - e.clientX, s.y - e.clientY);
      if (!s.behind && d < best) (best = d), (i = k);
    });
    const [ia, ib] = VIEW_AXES[L.o.view];
    if (e.shiftKey && i < 0) {
      // Put a point in on the nearest stretch of the line, within 10 px.
      let at = -1, near = 10;
      const n = sp.length, segs = L.closed ? n : n - 1;
      for (let k = 0; k < segs; k++) {
        const a = sp[k]!, c = sp[(k + 1) % n]!, ex = c.x - a.x, ey = c.y - a.y;
        const t = Math.max(0, Math.min(1, ((e.clientX - a.x) * ex + (e.clientY - a.y) * ey) / (ex * ex + ey * ey || 1)));
        const d = Math.hypot(e.clientX - a.x - t * ex, e.clientY - a.y - t * ey);
        if (d < near) (near = d), (at = k + 1);
      }
      const q = at > 0 ? viewport.onAxisPlane(e, L.o.view) : null;
      if (!q) return;
      e.stopImmediatePropagation();
      L.o.points.splice(at, 0, [round(q[ia]!, 3), round(q[ib]!, 3)]);
      return lineEdited();
    }
    if (i < 0) return;
    e.stopImmediatePropagation();
    if (e.altKey) {
      if (L.o.points.length <= L.least) return toast(L.closed ? 'An outline needs at least 3 points.' : 'A line needs at least 2 points.');
      L.o.points.splice(i, 1);
      return lineEdited();
    }
    canvas.setPointerCapture(e.pointerId);
    pointDrag = { L, i };
  },
  true,
);
canvas.addEventListener(
  'pointermove',
  (e) => {
    if (!pointDrag) return;
    e.stopImmediatePropagation();
    const q = viewport.onAxisPlane(e, pointDrag.L.o.view);
    if (!q) return;
    const [ia, ib] = VIEW_AXES[pointDrag.L.o.view];
    pointDrag.L.o.points[pointDrag.i] = [round(q[ia]!, 3), round(q[ib]!, 3)];
    applyGuide();
  },
  true,
);
canvas.addEventListener(
  'pointerup',
  (e) => {
    if (!pointDrag) return;
    e.stopImmediatePropagation();
    pointDrag = null;
    lineEdited();
  },
  true,
);
canvas.addEventListener('pointerdown', (e) => {
  if (e.button !== 0 || !result || ui.pointer === 'look') return;
  if (ui.busy) return void toast('Anvil is still working on the car. You can pick on it when that is done.');
  canvas.setPointerCapture(e.pointerId);
  const mode = e.altKey ? 'remove' : e.shiftKey ? 'add' : 'replace';
  drag = { x: e.clientX, y: e.clientY, mode, points: [[e.clientX, e.clientY]], moved: false };
  if (ui.pointer === 'paint') {
    drag.strokes = [];
    paintAt(e);
  }
  if (ui.pointer === 'hammer') {
    drag.blows = [];
    drag.dollies = [];
    hammerAt(e);
  }
  if (ui.pointer === 'bppull' && !bpPullAt) {
    // Pull in one go: press on the spot, drag it to the picture, let go.
    const hit = viewport.pick(e);
    if (hit) {
      bpPullAt = hit.point.toArray().map((x) => round(x, 3)) as Vec3;
      drag.pullDrag = true;
    }
  }
  if (ui.pointer === 'smooth') {
    drag.strokes = [];
    smoothAt(e);
  }
  if (ui.pointer === 'round') {
    drag.strokes = [];
    roundAt(e);
  }
  if (ui.pointer === 'tape') {
    drag.spots = [];
    drag.peel = e.altKey || tapeOptions().mode === 'peel';
    if (tapeBrush()) tapeAt(e);
  }
  if (ui.pointer === 'brush' || ui.pointer === 'square') {
    drag.mode = e.altKey ? 'remove' : 'add';
    if (!e.shiftKey && !e.altKey && selectedCount === 0) selection!.fill(0);
    if (ui.pointer === 'brush') brushAt(e);
    else squareAt(e);
  }
});
canvas.addEventListener('pointermove', (e) => {
  if (!result) return;
  if (ui.pointer === 'brush') {
    const hit = viewport.pick(e);
    viewport.brushRing(hit, ui.brush);
    if (drag) brushAt(e, hit);
  }
  if (ui.pointer === 'square' && drag) squareAt(e);
  // (A quick stroke: also the places between this event and the one before.)
  const along = (radius: number, hit: PickHit | null) => strokeTo(e, radius, hit);
  if (ui.pointer === 'rect' && drag) {
    // The box from where the press began to here.
    const [x0, y0] = drag.points[0]!;
    drag.points = [[x0, y0], [e.clientX, y0], [e.clientX, e.clientY], [x0, e.clientY]];
    const r = canvas.getBoundingClientRect();
    $('#lasso polyline').setAttribute('points', [...drag.points, drag.points[0]!].map(([x, y]) => `${x - r.left},${y - r.top}`).join(' '));
  }
  if (ui.pointer === 'paint') {
    const hit = viewport.pick(e);
    viewport.brushRing(hit, paintRadius());
    if (drag) for (const h of along(paintRadius(), hit)) paintAt(e, h);
  }
  if (ui.pointer === 'hammer') {
    const hit = viewport.pick(e);
    viewport.brushRing(hit, hammerOptions().radius);
    if (drag) hammerAt(e, hit);
  }
  if (ui.pointer === 'bppull' && drag?.pullDrag && bpPullAt) {
    const q = viewport.onViewPlane(e, bpPullAt);
    if (q) {
      drag.pullBy = q.map((x, k) => round(x - bpPullAt![k]!, 3)) as Vec3;
      viewport.previewMove(bpPullAt, bpPullHead(), drag.pullBy, !!project!.mirror);
    }
  }
  if (ui.pointer === 'post') viewport.brushRing(viewport.pick(e), postTypeById(postOptions().type).outer / 2);
  if (ui.pointer === 'smooth') {
    const hit = viewport.pick(e);
    viewport.brushRing(hit, smoothOptions().radius);
    if (drag) for (const h of along(smoothOptions().radius, hit)) smoothAt(e, h);
  }
  if (ui.pointer === 'round') {
    const hit = viewport.pick(e);
    viewport.brushRing(hit, roundOptions().radius);
    roundEdgesAt(hit);
    if (drag) for (const h of along(roundOptions().radius, hit)) roundAt(e, h);
  }
  if (ui.pointer === 'tape' && tapeBrush()) {
    const hit = viewport.pick(e);
    viewport.brushRing(hit, tapeOptions().radius);
    if (drag) for (const h of along(tapeOptions().radius, hit)) tapeAt(e, h);
  }
  if (!drag) return;
  if (Math.hypot(e.clientX - drag.x, e.clientY - drag.y) > 4) drag.moved = true;
  if (ui.pointer === 'lasso' || (ui.pointer === 'tape' && tapeOptions().mode === 'lasso')) {
    drag.points.push([e.clientX, e.clientY]);
    const r = canvas.getBoundingClientRect();
    $('#lasso polyline').setAttribute('points', drag.points.map(([x, y]) => `${x - r.left},${y - r.top}`).join(' '));
  }
});
canvas.addEventListener('pointerleave', () => {
  (viewport.brushRing as (hit: null) => void)(null);
  if (roundShown) roundEdgesAt(null);
});
canvas.addEventListener('pointerup', (e) => {
  if (!drag) return;
  const d = drag;
  drag = null;
  if (ui.pointer === 'lasso') {
    $('#lasso polyline').setAttribute('points', '');
    const seen = ui.frontOnly.lasso! || ui.panel === 'raise';
    if (d.points.length > 2) applyFaces(viewport.facesInPolygon(d.points, seen), d.mode, lassoMark(d.points, seen));
    return;
  }
  if (ui.pointer === 'rect') {
    $('#lasso polyline').setAttribute('points', '');
    const seen = ui.frontOnly.rect !== false;
    if (d.points.length === 4) applyFaces(viewport.facesInPolygon(d.points, seen), d.mode, lassoMark(d.points, seen));
    return;
  }
  if (ui.pointer === 'paint') {
    (viewport.brushRing as (hit: null) => void)(null);
    if (d.strokes?.length) addStrokes(d.strokes as WallStroke[]);
    return;
  }
  if (ui.pointer === 'hammer') {
    (viewport.brushRing as (hit: null) => void)(null);
    if (d.moveAt && d.moveBy && Math.hypot(...d.moveBy) > 0.005) {
      const o = hammerOptions();
      const at = d.moveAt, by = d.moveBy;
      // With Mirror on, the other side is carried the mirrored way, as one move.
      const blows: HammerBlow[] = [{ at, radius: o.radius, depth: 0, kind: 'move', move: by, ...(project!.mirror ? { mirror: true } : {}) }];
      viewport.endMove();
      addBlows(blows, []);
      return;
    }
    if (d.moveAt) viewport.previewMove(d.moveAt, 0, null);
    if (d.lineFrom) {
      // The straight crease: blows along the surface under the line, a little apart.
      $('#lasso polyline').setAttribute('points', '');
      const o = hammerOptions();
      const kind = (o.crease ?? 'ridge') as HammerBlow['kind'];
      const pts: Vec3[] = [];
      const steps = Math.max(2, Math.round(Math.hypot(e.clientX - d.lineFrom.x, e.clientY - d.lineFrom.y) / 3));
      for (let i = 0; i <= steps; i++) {
        const h = viewport.pick({ clientX: d.lineFrom.x + ((e.clientX - d.lineFrom.x) * i) / steps, clientY: d.lineFrom.y + ((e.clientY - d.lineFrom.y) * i) / steps });
        if (!h) continue;
        const p = h.point.toArray().map((x) => round(x, 3)) as Vec3;
        const last = pts.at(-1);
        if (!last || Math.hypot(p[0] - last[0], p[1] - last[1], p[2] - last[2]) >= o.radius * 0.4) pts.push(p);
      }
      const blows: HammerBlow[] = [];
      for (const p of pts) {
        blows.push({ at: p, radius: o.radius, depth: o.force, kind });
        if (project!.mirror && Math.abs(p[1]) > o.radius * 0.25) blows.push({ at: [p[0], -p[1], p[2]], radius: o.radius, depth: o.force, kind });
      }
      // Mirrored blows go after the line's own, so each line stays in order (the crease follows its neighbours).
      blows.sort((a, b) => Number(a.at[1] < 0 && project!.mirror) - Number(b.at[1] < 0 && project!.mirror));
      if (blows.length) addBlows(blows, []);
      return;
    }
    if (d.blows?.length || d.dollies?.length) addBlows(d.blows!, d.dollies!);
    return;
  }
  if (ui.pointer === 'smooth') {
    (viewport.brushRing as (hit: null) => void)(null);
    viewport.clearOverlay();
    if (d.strokes?.length) addSmooth({ strokes: d.strokes });
    return;
  }
  if (ui.pointer === 'round') {
    (viewport.brushRing as (hit: null) => void)(null);
    viewport.clearOverlay();
    if (d.strokes?.length) addRound(d.strokes as RoundStroke[]);
    return;
  }
  if (ui.pointer === 'tape') {
    (viewport.brushRing as (hit: null) => void)(null);
    viewport.clearOverlay();
    const mode = tapeOptions().mode;
    if (mode === 'lasso') {
      $('#lasso polyline').setAttribute('points', '');
      if (d.points.length > 2) {
        const area = viewport.lassoArea(d.points, true);
        tapeFaces(area.faces, d.peel!, area.inside);
      }
    } else if (mode === 'part') {
      const hit = d.moved ? null : viewport.pick(e);
      if (hit) {
        const part = connectedFaces(hit.face);
        // The body itself is one piece: taping all of it would keep nothing from being cut.
        if (part.length > (result!.indices.length / 3) * 0.5) toast('That is the body itself, not a part of its own. Use Lasso or Brush to tape some of it.');
        else tapeFaces(part, d.peel!);
      }
    } else if (d.spots?.length) (d.peel ? peelTape : addTape)(d.spots);
    return;
  }
  if (ui.pointer === 'bppull' && d.pullDrag) {
    const at = bpPullAt!;
    bpPullAt = null;
    if (d.moved && d.pullBy && Math.hypot(...d.pullBy) > 0.01) {
      viewport.endMove();
      addBlows([{ at, radius: bpPullHead(), depth: 0, kind: 'move', move: d.pullBy, ...(project!.mirror ? { mirror: true } : {}) }], []);
      return;
    }
    viewport.previewMove(at, 0, null);
    // A click without a drag: the spot is taken, and the next click says where it goes.
    if (!d.moved) {
      bpPullAt = at;
      viewport.marker({ x: at[0], y: at[1], z: at[2] }, 0xf2b705);
      renderPanel();
    }
    return;
  }
  if (d.moved) return;
  const hit = viewport.pick(e);
  if (ui.pointer === 'face') {
    if (hit) applyFaces([hit.face], d.mode === 'replace' ? 'add' : d.mode);
  } else if (ui.pointer === 'connected') {
    if (hit) applyFaces(connectedFaces(hit.face, ui.panelAngle, ui.frontOnly.connected ? viewport.screenAxes().into : null, ui.shutLines ? shutLineFaces() : null), d.mode);
    else if (d.mode === 'replace') applyFaces([], 'replace');
  } else if ((ui.pointer === 'distance' || ui.pointer === 'wall' || ui.pointer === 'along' || ui.pointer === 'thinwall') && hit) measureClick(hit);
  else if (ui.pointer === 'post' && hit) placePost(hit);
  else if (ui.pointer === 'tab' && hit) placeTab(hit);
  else if (ui.pointer === 'textplace' && hit) placeText(hit);
  else if (ui.pointer === 'cutplace' && hit) placeCut(hit);
  else if (ui.pointer === 'cutneck' && hit) void findNeckAt(hit);
  else if (ui.pointer === 'unpost' && hit) unpostClick(hit);
  else if (ui.pointer === 'warpfrom' || ui.pointer === 'warpto') warpClick(e, hit);
  else if (ui.pointer === 'bpwheel') blueprintMark(e);
  else if (ui.pointer === 'cutline') lineCutClick(e);
  else if (ui.pointer === 'shapeplace' && hit) placeShape(hit);
  else if (ui.pointer === 'tubeline') tubeClick(e);
  else if (ui.pointer === 'stampplace' && hit) placeStamp(hit);
  else if (ui.pointer === 'bppull' && bpPullAt) blueprintPull(e, hit);
});

// Size by the car: two clicks on the picture, matched to the body's wheel
// centres (or its width from the front or rear). The picture is sized round
// its middle and moved so the middle of the two clicks meets the body's.
// Line up by itself: the car is found in the picture, the picture sized so
// the car is as long (side, top) or wide (front, rear) as the body, and moved
// so their middles meet, the roof on the roof. Then the two top edges are
// compared, to show where the body differs from the picture.
async function blueprintAuto() {
  const v = blueprintView,
    b = project!.blueprints?.[v];
  if (!b || !result) return;
  let bmp: ImageBitmap;
  try {
    bmp = await createImageBitmap(new Blob([b.bytes], { type: b.type }));
  } catch {
    return toast('Anvil could not read that picture.', 'bad');
  }
  const k = Math.min(1, 900 / bmp.width);
  const W = Math.max(8, Math.round(bmp.width * k)),
    H = Math.max(8, Math.round(bmp.height * k));
  const cv = new OffscreenCanvas(W, H),
    g = cv.getContext('2d')!;
  g.drawImage(bmp, 0, 0, W, H);
  const car = carInPicture(g.getImageData(0, 0, W, H).data, W, H);
  if (!car) return toast('Anvil could not find the car in that picture. Size it by the wheels instead.', 'bad'), renderPanel();
  const bins = 200;
  const body = bodyTopEdge(result.positions, v, bins);
  const span = body.hi - body.lo,
    uc = (body.ulo + body.uhi) / 2;
  const carW = car.right - car.left + 1;
  const size = W / carW,
    wWorld = span * size,
    hWorld = (wWorld * H) / W,
    f = b.flip ? -1 : 1;
  const dx = -(((car.left + car.right + 1) / 2) / W - 0.5) * wWorld * f;
  const dy = v === 'top' ? -(0.5 - (car.top + car.bottom + 1) / 2 / H) * hWorld : body.uhi - uc - (0.5 - car.top / H) * hWorld;
  // The top edges compared, leaving out the steep ends (5% each).
  let worst = 0,
    worstAt = 0,
    sum = 0,
    n = 0;
  for (let x = car.left; x <= car.right; x++) {
    const row = car.topRow[x]!;
    if (row < 0) continue;
    const across = (body.lo + body.hi) / 2 + dx + ((x + 0.5) / W - 0.5) * wWorld * f;
    const t = (across - body.lo) / span;
    if (t < 0.05 || t > 0.95) continue;
    const top = body.top[Math.min(bins - 1, Math.max(0, Math.floor(t * bins)))]!;
    if (!Number.isFinite(top)) continue;
    const pic = uc + dy + (0.5 - row / H) * hWorld;
    const d = top - pic;
    sum += Math.abs(d);
    n++;
    if (Math.abs(d) > Math.abs(worst)) (worst = d), (worstAt = across);
  }
  setBlueprint({ size: round(size, 4), dx: round(dx, 2), dy: round(dy, 2) });
  const u = project!.units;
  const where = v === 'side' || v === 'top' ? `${fmtLen(Math.abs(worstAt - body.lo), u, 1)} from the ${BLUEPRINT_AXES[v]!.right[0] > 0 ? 'front' : 'end'}` : `${fmtLen(Math.abs(worstAt - (body.lo + body.hi) / 2), u, 1)} ${worstAt > (body.lo + body.hi) / 2 ? 'right' : 'left'} of the middle`;
  const picH = ((car.bottom - car.top + 1) / H) * hWorld;
  bpFitNote[v] = n
    ? `Lined up: the car in the picture is as ${v === 'front' || v === 'rear' ? 'wide' : 'long'} as the body, ${v === 'top' ? 'their middles meeting' : 'roof on roof'}. Along the top edge the body is ${fmtLen(sum / n, u, 2)} off the picture on average, most ${fmtLen(Math.abs(worst), u, 2)} ${worst > 0 ? 'higher' : 'lower'} at ${where}.${v !== 'top' ? ` The car in the picture is ${fmtLen(picH, u, 1)} high (with its wheels, if drawn), the body ${fmtLen(body.uhi - body.ulo, u, 1)}.` : ''}`
    : 'Lined up by the size of the car in the picture.';
  renderAll();
}

function blueprintMark(e: PointerEvent) {
  const v = blueprintView,
    b = project!.blueprints?.[v],
    t = bpTarget(v);
  const q = viewport.onBlueprint(e, v);
  if (!b || !t || !q) return;
  bpMarks.push(q);
  viewport.marker(markAt(v, q), 0xf2b705);
  if (bpMarks.length < 2) return renderPanel();
  const [p, r] = bpMarks as [{ across: number; up: number }, { across: number; up: number }];
  bpMarks = [];
  viewport.clearOverlay();
  setPointer('look');
  const d = Math.abs(r.across - p.across);
  if (d < 0.5) return toast('Those two clicks are too close together. Mark them again.', 'bad'), renderAll();
  // Positions on the picture scale round its middle (dx along, dy up).
  const k = t.length / d;
  const um = (p.across + r.across) / 2 - b.dx;
  const vm = (p.up + r.up) / 2 - b.dy;
  // From the side or the rear: the wheel centres meet the axles' height, when a chassis says where that is.
  const c = project!.chassis;
  const bz = result!.stats.bounds;
  const axleUp = c && v !== 'top' ? groundZ() + c.front.diameter / 2 - (bz.min[2]! + bz.max[2]!) / 2 : null;
  const dy = axleUp != null && v === 'side' ? axleUp - k * vm : b.dy + vm * (1 - k);
  setBlueprint({ size: round(b.size * k, 4), dx: round(t.mid - k * um, 2), dy: round(dy, 2) });
  toast(`The picture is sized to the body: ${Math.round(b.size * k * 100)}%.${axleUp != null && v === 'side' ? ' Its wheel centres are at the chassis axles.' : ' Use Move up to set its height (with a chassis set, the wheel centres go to the axles).'}`);
  renderAll();
}
// Where a mark on the picture is, in the scene (on the plane through the body's middle, as the view shows it).
function markAt(v: BlueprintView, q: { across: number; up: number }) {
  const b = result!.stats.bounds,
    c = [0, 1, 2].map((k) => (b.min[k]! + b.max[k]!) / 2);
  const right = { side: [1, 0, 0], top: [1, 0, 0], front: [0, -1, 0], rear: [0, 1, 0] }[v],
    up = v === 'top' ? [0, 1, 0] : [0, 0, 1];
  const [x, y, z] = [0, 1, 2].map((k) => c[k]! + right[k]! * q.across + up[k]! * q.up);
  return { x, y, z };
}

// Pull to the picture: a spot on the body, then where it is on the picture;
// that area is moved there as one Hammer move (mirrored with Mirror on).
function blueprintPull(e: PointerEvent, hit: PickHit | null) {
  if (!bpPullAt) {
    if (!hit) return;
    bpPullAt = hit.point.toArray().map((x) => round(x, 3)) as Vec3;
    viewport.marker(hit.point, 0xf2b705);
    return renderPanel();
  }
  const at = bpPullAt;
  const q = viewport.onViewPlane(e, at);
  bpPullAt = null;
  viewport.clearOverlay();
  if (!q) return renderPanel();
  const by = q.map((x, k) => round(x - at[k]!, 3)) as Vec3;
  if (Math.hypot(...by) < 0.01) return renderPanel();
  addBlows([{ at, radius: bpPullHead(), depth: 0, kind: 'move', move: by, ...(project!.mirror ? { mirror: true } : {}) }], []);
}

// The square eraser: a square on screen, Brush size wide (in mm at the body), under the mouse.
function squareAt(e: PointerEvent) {
  const hit = viewport.pick(e);
  if (!hit) return;
  const p = hit.point.toArray() as Vec3;
  const { right } = viewport.screenAxes();
  const a = viewport.screenOf(p), b = viewport.screenOf(p.map((x, k) => x + right[k]! * ui.brush) as Vec3);
  const h = Math.max(2, Math.hypot(b.x - a.x, b.y - a.y));
  const pts: [number, number][] = [[e.clientX - h, e.clientY - h], [e.clientX + h, e.clientY - h], [e.clientX + h, e.clientY + h], [e.clientX - h, e.clientY + h]];
  // (Swept from where it was: a quick drag leaves no gaps.)
  const last = drag!.last ?? { clientX: drag!.x, clientY: drag!.y };
  if (drag!.square && Math.hypot(e.clientX - last.clientX, e.clientY - last.clientY) < Math.max(1, h * 0.1)) return;
  const all = drag!.square ? hullOf([...drag!.square, ...pts]) : pts, seen = ui.frontOnly.square !== false;
  (drag!.square = pts), (drag!.last = { clientX: e.clientX, clientY: e.clientY });
  applyFaces(viewport.facesInPolygon(all, seen), drag!.mode, lassoMark(all, seen), drag);
}
/** The outline round some points on the screen. */
function hullOf(points: [number, number][]): [number, number][] {
  const all = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const half = (l: [number, number][]) => {
    const out: [number, number][] = [];
    for (const p of l) {
      while (out.length > 1 && (out.at(-1)![0] - out.at(-2)![0]) * (p[1] - out.at(-2)![1]) - (out.at(-1)![1] - out.at(-2)![1]) * (p[0] - out.at(-2)![0]) <= 0) out.pop();
      out.push(p);
    }
    return out.slice(0, -1);
  };
  return [...half(all), ...half(all.reverse())];
}
/** Where a stroke went since the last event: places every half brush radius, so that a quick one has no gaps. */
function strokeTo(e: { clientX: number; clientY: number }, radius: number, hit: PickHit | null): PickHit[] {
  const from = drag!.last ?? { clientX: drag!.x, clientY: drag!.y };
  drag!.last = { clientX: e.clientX, clientY: e.clientY };
  return viewport.between(from, e, radius / 2, hit);
}

function brushAt(e: PointerEvent, hit = viewport.pick(e)) {
  const front = ui.frontOnly.brush! || ui.panel === 'raise', places = strokeTo(e, ui.brush, hit);
  if (!places.length) return;
  const faces = new Set<number>();
  for (const h of places) {
    const some = viewport.facesInSphere(h.point, ui.brush, front);
    // (A brush smaller than the triangle it is on: that one.)
    for (const f of some.length ? some : [h.face]) faces.add(f);
  }
  applyFaces(faces, drag!.mode, { at: places.flatMap((h) => h.point.toArray()), r: ui.brush, ...viewMark(front) }, drag);
}

// ------------------------------------------------------------ actions

// Help & Guides (src/help.js): the window, and the drawer with the article for the tool in use.
const help = createHelp({
  openTool: (tool) => (tool === 'final' ? actions.final() : actions['final-go'](tool)),
  toolName: (tool) => MENUS.flatMap((m) => m.tools).find(([id]) => id === tool)?.[2] ?? (tool === 'final' ? 'Final check' : tool),
  top: () => $('.pb')?.getBoundingClientRect().bottom ?? 0,
  done: () => {
    if (!project) return null;
    const has = (...types: string[]) => project!.steps.some((st) => st.enabled !== false && types.includes(st.type));
    return [true, has('scale'), !!project!.chassis, has('hollow', 'solid'), false];
  },
});
const helpHere = () => (result ? topicOfTool(secPanel) : '') || 'first-body';

/** The body as an STL or 3MF. (Only when it is built: see whenReady.) */
async function exportBody() {
  const name = fileName('stl');
  const pr = printOf();
  const joinedMesh = await call('solidMesh').catch((e: Error) => {
    if (e.message === STOPPED) throw Error('Stopped: nothing was exported.');
    toast(`Exported without joining: ${e.message}`, 'bad');
    return result!;
  });
  const car = project!.id, mark = carMark();
  // Placed for printing as asked: as modelled, roof down (resin), or open side down on the bed (FDM).
  const mesh = placeForPrint({ positions: joinedMesh.positions, indices: joinedMesh.indices }, pr.place ?? 'model');
  const file = pr.format === '3mf' ? download(name.replace(/\.stl$/i, '.3mf'), await encode3MFPacked(mesh, `SlotForge Anvil · ${project!.name}`), 'model/3mf') : download(name, encodeSTL(mesh, `SlotForge Anvil · ${project!.name}`), 'model/stl');
  // (Not waited for: with the save window open the rest goes on.)
  void file.then((f) => {
    if (!isSaved(f) || project?.id !== car) return;
    carSavedAs = mark;
    if (lampsPanel.open) renderPanel();
  });
}
const actions: Record<string, Action> = {
  'stop-work': () => stopWork(),
  help() {
    help.open(help.drawerOpen ? '' : 'home', result ? topicOfTool(secPanel) : '');
  },
  'help-here'() {
    help.openDrawer(helpHere());
  },
  // Open or fold a section of the panel, without drawing the panel again.
  sec(key: string) {
    const box = [...document.querySelectorAll<HTMLElement>('#panel [data-act="sec"]')].find((b) => b.dataset.v === key)?.closest('.sec');
    if (!box) return;
    secOpen[key] = !box.classList.contains('open');
    box.classList.toggle('open', secOpen[key]);
  },
  // Back to Home. The body is kept on this device, with its picture.
  async home() {
    if (ui.busy) return toast('Wait until Anvil has finished working.', 'bad');
    const from = project;
    if (from) await saveNow(true);
    // (A file was dropped meanwhile: that car opens.)
    if (project !== from || ui.busy) return;
    project = result = selection = null;
    selectedCount = 0;
    history.clear();
    viewport.clear();
    clearMeasure();
    renderAll();
    await showHome();
  },
  open: () => pickFile(),
  // Start over: the body as it was when its model was opened. Its name, units
  // and print settings stay; Undo brings every step back.
  async startover() {
    setFileMenu(false);
    if (!project) return;
    if (ui.busy) return toast('Wait until Anvil has finished working.', 'bad');
    if (!confirm('Start over with the original model? Every step goes, the chassis too, and the body is as it was when you opened it. Undo (Ctrl+Z) brings it all back.')) return;
    try {
      setBusy(true);
      const info = await call('load', { bytes: project.source.bytes });
      loaded = true;
      aroundSent = null;
      sourceTriangles = info.triangles;
      partsSent.clear();
      const fresh = newProject(project.source.fileName, project.source.bytes, info.guess!);
      editor.reset();
      resetTools('check');
      viewport.clear();
      commit(() => Object.assign(project!, { mirror: fresh.mirror, protect: fresh.protect, chassis: null, glass: null, windows: null, lamps: null, variants: [], steps: fresh.steps }));
      toast('Started over with the original model. Undo (Ctrl+Z) brings your steps back.');
    } catch (e) {
      setBusy(false);
      toast((e as Error).message, 'bad');
    }
  },
  async save() {
    if (!project) return;
    if (isSaved(await download(fileName('anvil'), encodeProjectFile(project), 'application/json'))) toast('Project saved as a file. It holds the original model and all your steps.');
  },
  // The STL is the body joined into one solid: posts, parts and the like
  // merged in by the native engine (engine-native/join.ts) where it runs.
  export() {
    return result ? whenReady(`The ${printOf().format === '3mf' ? '3MF' : 'STL'}`, exportBody) : undefined;
  },
  undo() {
    if (winPanel.undo() || lampsPanel.undo()) return;
    const snap = history.undo(snapshot(project!));
    if (snap) goTo(snap, 'redo');
  },
  redo() {
    if (winPanel.redo() || lampsPanel.redo()) return;
    const snap = history.redo(snapshot(project!));
    if (snap) goTo(snap, 'undo');
  },
  // The guided setup: its steps, and Guided or Free.
  gstep(v: string) {
    const [i, how] = v.split('|');
    if (guided()) guideGo(+i!, how === 'return' ? 'return' : 'jump');
  },
  gnext() {
    if (guided()) guideGo(project!.guide!.step + 1, 'next');
  },
  gback() {
    if (guided()) guideGo(project!.guide!.step - 1, 'back');
  },
  gmode(v: string) {
    if (!project || (v === 'on') === guided()) return;
    if (v === 'on') {
      if (project.guide) project.guide.on = true;
      else project.guide = newGuide(false, guideStart(project));
      guideGo(project.guide.step, 'jump');
    } else {
      project.guide!.on = false;
      if (ui.panel === 'extras') ui.panel = 'home';
      scheduleSave();
      renderAll();
    }
  },
  menu(v: string) {
    ui.menu = v;
    renderTools();
  },
  // The File menu under the three dots: closes on Escape or a click anywhere else.
  filemenu() {
    setFileMenu($('#filemenu').hidden === true);
  },
  // The stage strip in the top bar: each stage opens the tool that does it.
  stage(v: string) {
    if (v === 'final') return actions.final();
    const menu = MENUS.find((m) => m.tools.some(([id]) => id === v));
    if (menu) ui.menu = menu.id;
    actions.tool(v);
  },
  // The right column: the tool in use, or the steps the body is made of.
  side(v: string) {
    ui.side = v === 'steps' ? 'steps' : 'tool';
    renderSide();
  },

  tool(v: string) {
    editor.stopPreview();
    lookAgain();
    masterFrom = false;
    ui.panel = v;
    // (Chop opens the Chop that is there: a second one is asked for in its panel.)
    ui.editStep = (v === 'chop' && result && chopStep()?.id) || null;
    ui.chopAgain = false;
    if (ui.editStep) ui.chop = undefined;
    if (v === 'parts') ui.partsDrop = null;
    if (v === 'openings') ui.closeLoops = new Set();
    if (v === 'fix') ui.fixOpts = null;
    if (v === 'solid') ui.solid = null;
    if (['chassis', 'tyres', 'clearance', 'arches', 'archflare', 'stretch'].includes(v) && project!.chassis) ui.look.chassis = true;
    if (v === 'select' && !['brush', 'lasso', 'connected'].includes(ui.pointer)) setPointer('brush');
    else if (v === 'hammer') setPointer('hammer');
    else if (v === 'tape') setPointer('tape');
    else if (v === 'posts') setPointer('post');
    else if (v === 'posteditor') ui.postDraft = null;
    else if (v === 'unpost') setPointer('unpost');
    else if (v === 'paint') {
      setPointer('paint');
      if (!ui.look.thickness) actions.look('thickness');
    }
    if (!['select', 'paint', 'hammer', 'posts', 'tabs', 'tape', 'unpost'].includes(v) && ui.pointer !== 'look' && !['distance', 'wall', 'along', 'thinwall'].includes(ui.pointer)) setPointer('look');
    if (v === 'tabs' && ui.pointer !== 'tab') setPointer('look');
    if (v === 'cutoff' && !ui.cutoff.cuts.length) setPointer('cutplace');
    if ((v === 'select' || v === 'smooth') && protectActive()) lookup('skins');
    if (v === 'posts' && project!.chassis) ui.look.chassis = true;
    applyGuide();
    renderAll();
  },
  pointer(v: string): void {
    // Add a window: its page in the Windows panel.
    if (v === 'line') {
      ui.menu = 'windows';
      actions.tool('windows');
      return winPanel.add();
    }
    setPointer(v);
    applyGuide();
    renderAll();
  },
  look(v: string) {
    ui.look[v] = !ui.look[v];
    if (v === 'original') viewport.setShowOriginal(ui.look.original);
    if (v === 'thickness') lookAgain(), applyHeat();
    if (v === 'chassis') {
      drawGhost();
      renderFitBar(ui.panel === 'chassis' || ui.panel === 'tyres');
    }
    if (v === 'section') applySection();
    renderViewChrome();
  },
  mirror() {
    commit(() => (project!.mirror = !project!.mirror), false);
    viewport.setShowCentre(project!.mirror);
  },
  units(v: string) {
    commit(() => (project!.units = v as Units), false);
  },
  view(v: string) {
    ui.lastView = v;
    viewport.view(v);
    renderViewChrome();
  },
  persp(v: string) {
    ui.perspective = v === '1';
    viewport.setPerspective(ui.perspective);
    renderViewChrome();
  },
  'section-axis'(v: string) {
    ui.section.axis = v as Axis;
    const [lo, hi] = axisRange(v);
    ui.section.at = (lo + hi) / 2;
    applySection();
    renderSectionBar();
  },
  'section-flip'() {
    ui.section.flip = !ui.section.flip;
    applySection();
  },
  // Another axis for the front or roof: the fine angles belonged to the old one.
  'orient-front'(v: string) {
    setOrient({ front: v, turn: 0, tilt: 0, lean: 0 });
  },
  'orient-up'(v: string) {
    setOrient({ up: v, turn: 0, tilt: 0, lean: 0 });
  },
  // Turned round or rolled over, a car that was square stays square.
  'orient-turn'() {
    const p = orientStep()?.params ?? { front: '+x', up: '+z' };
    setOrient({ front: (p.front[0] === '+' ? '-' : '+') + p.front[1], tilt: -(p.tilt ?? 0) || 0, lean: -(p.lean ?? 0) || 0 });
  },
  'orient-flip'() {
    const p = orientStep()?.params ?? { front: '+x', up: '+z' };
    setOrient({ up: (p.up[0] === '+' ? '-' : '+') + p.up[1], turn: -(p.turn ?? 0) || 0, tilt: -(p.tilt ?? 0) || 0 });
  },
  'orient-mirror'() {
    setOrient({ mirror: !orientStep()?.params.mirror });
  },
  'orient-angle'(v: string) {
    const [k, d] = v.split(':'),
      p: OrientParams | Record<string, never> = orientStep()?.params ?? {};
    const next = Math.round((((p as Record<string, number | undefined>)[k!] ?? 0) + Number(d)) * 10) / 10;
    if (Math.abs(next) <= 180) setOrient({ [k!]: next });
  },
  'orient-level'() {
    setOrient({ turn: 0, tilt: 0, lean: 0 });
  },
  async 'orient-straighten'() {
    try {
      const a = await call('straighten', { params: orientStep()?.params ?? { front: '+x', up: '+z' }, level: ui.orientLevel ?? 'resting' });
      setOrient(a);
      toast(a.turn || a.tilt || a.lean ? `Squared up: turn ${a.turn}°, tilt ${a.tilt}°, lean ${a.lean}°.` : 'The car already sits square.');
    } catch (e) {
      toast((e as Error).message, 'bad');
    }
  },
  'orient-levelon'(v: string) {
    ui.orientLevel = v === 'keep' ? 'keep' : 'resting';
    renderPanel();
  },
  'scale-mode'(v: string) {
    ui.scale.mode = v;
    if (v === 'length' && !ui.scale.length) ui.scale.length = scaleDimSize(ui.scale.dim ?? 0) || null;
    renderPanel();
  },
  'scale-dim'(v: string) {
    ui.scale.dim = Number(v);
    ui.scale.length = scaleDimSize(ui.scale.dim) || null;
    renderPanel();
  },
  'scale-real'(v: string) {
    ui.scale.byReal = v === '1';
    renderPanel();
  },
  'scale-real-at'(v: string) {
    ui.scale.realAt = Number(v);
    renderPanel();
  },
  'scale-to'(v: string) {
    ui.scale.to = Number(v);
    renderPanel();
  },
  'scale-one-dim'(v: string) {
    ui.scale.oneDim = Number(v);
    ui.scale.oneTo = null;
    renderPanel();
  },
  'scale-one-chassis'() {
    ui.scale.oneTo = project!.chassis!.wheelbase;
    renderPanel();
  },
  'scale-one-apply'() {
    const plan = oneWayPlan();
    if (!plan) return;
    if (plan.type === 'scale') (ui.scale.withWall ? addOrUpdateStep : addBeforeHollow)('scale', plan.params);
    else addBeforeHollow('stretch', plan.params);
    ui.scale.oneTo = null;
  },
  'scale-with-wall'() {
    ui.scale.withWall = !ui.scale.withWall;
    renderPanel();
  },
  'scale-apply'() {
    const f = scaleFactor();
    if (!(f > 0)) return;
    const editing = project!.steps.find((s) => s.id === ui.editStep && s.type === 'scale');
    const params = editing?.params.along ? { factor: f, along: editing.params.along } : { factor: f };
    // (changing a Scale step: the steps after it follow the new size too, in addBeforeHollow)
    if (editing) addBeforeHollow('scale', params);
    else if (ui.scale.withWall) addOrUpdateStep('scale', params);
    else addBeforeHollow('scale', params);
    if (ui.scale.mode === 'length') ui.scale.length = null;
    ui.scale.wheelbase = null; // a wheelbase typed in was the old size's
  },
  'slice-axis'(v: string) {
    ui.slice.axis = v;
    ui.slice.at = null;
    ui.slice.lean = SLICE_LEAN[v];
    ui.slice.pivot = null;
    renderPanel();
    applyGuide();
  },
  'slice-tilt'(v: string) {
    const d = Number(v);
    ui.slice.tilt = d === 0 ? 0 : Math.max(-80, Math.min(80, round((ui.slice.tilt ?? 0) + d, 2)));
    renderPanel();
    applyGuide();
  },
  'slice-lean'(v: string) {
    ui.slice.lean = v;
    ui.slice.pivot = null;
    renderPanel();
    applyGuide();
  },
  'cut-place'() {
    setPointer('cutplace');
    renderPanel();
  },
  'cut-place-stop'() {
    setPointer('look');
    renderPanel();
  },
  'cut-pick'(v: string) {
    ui.cutoff.active = Number(v);
    renderPanel();
    applyGuide();
  },
  'cut-remove'() {
    const gone = ui.cutoff.active;
    ui.cutoff.cuts.splice(gone, 1);
    // Glue tabs on that plane go with it; those on later planes move up a number.
    const g = ui.cutoff.split?.glue;
    if (g) g.tabs = g.tabs!.filter((t) => (t.k ?? 0) !== gone).map((t) => ((t.k ?? 0) > gone ? { ...t, k: t.k! - 1 } : t));
    ui.cutoff.active = Math.max(0, ui.cutoff.active - 1);
    renderPanel();
    applyGuide();
  },
  'cut-mode'(v: string) {
    ui.cutoff.mode = v as CutoffUi['mode'];
    renderPanel();
    applyGuide();
  },
  'cut-flip'() {
    const c = ui.cutoff.cuts[ui.cutoff.active];
    c.normal = c.normal.map((x) => -x);
    renderPanel();
    applyGuide();
  },
  'cut-push'(v: string) {
    const c = ui.cutoff.cuts[ui.cutoff.active];
    const l = Math.hypot(...c.normal);
    c.at = c.at.map((x, i) => round(x + (Number(v) * c.normal[i]) / l, 4));
    renderPanel();
    applyGuide();
  },
  'glue-side'(v: string) {
    const [owner, side] = v.split('|');
    const g = glueOf(owner);
    if (g) g.on = side;
    renderPanel();
  },
  'glue-spread'(owner: string) {
    const g = glueOf(owner);
    if (!g) return;
    const n = Math.min(24, Math.max(1, Math.round(g.count ?? 4)));
    if (owner === 'cut') {
      const k = ui.cutoff.active;
      g.tabs = [...g.tabs.filter((t) => (t.k ?? 0) !== k), ...spreadTabs(n).map((t) => ({ ...t, k }))];
    } else g.tabs = spreadTabs(n);
    renderPanel();
  },
  'glue-add'(owner: string) {
    const g = glueOf(owner);
    if (!g) return;
    const k = owner === 'cut' ? ui.cutoff.active : undefined;
    // In the middle of the biggest gap between the tabs (round the cut).
    const ss = g.tabs.filter((t) => owner !== 'cut' || (t.k ?? 0) === k).map((t) => t.s).sort((a, b) => a - b);
    let s = 0.5;
    if (ss.length) {
      let best = -1;
      ss.forEach((a, i) => {
        const b = i + 1 < ss.length ? ss[i + 1] : ss[0] + 1;
        if (b - a > best) (best = b - a), (s = ((a + b) / 2) % 1);
      });
    }
    g.tabs.push({ s: round(s, 4), ...(k != null ? { k } : {}) });
    renderPanel();
  },
  'glue-remove'(v: string) {
    const [owner, i] = v.split('|');
    const g = glueOf(owner);
    if (g) g.tabs.splice(Number(i), 1);
    renderPanel();
  },
  'cut-action'(v: string) {
    const s = ui.cutoff;
    if (v === 'split') s.split = s.splitLast ?? { ...PIN_DEFAULTS };
    else {
      if (s.split) s.splitLast = s.split;
      s.split = null;
    }
    renderPanel();
  },
  'cut-pins'(v: string) {
    if (ui.cutoff.split) ui.cutoff.split.count = Number(v);
    renderPanel();
  },
  'cut-pin-on'(v: string) {
    if (ui.cutoff.split) ui.cutoff.split.on = v as SplitOptions['on'];
    renderPanel();
  },
  'cut-apply'() {
    if (!ui.cutoff.cuts.length) return;
    addOrUpdateStep('cutoff', cutoffParams());
  },
  'slice-keep'(v: string) {
    ui.slice.keep = v;
    renderPanel();
  },
  'warp-view'(v: string) {
    warpOptions().view = v === 'top' || v === 'front' ? v : 'side';
    viewport.view(warpOptions().view);
    ui.lastView = warpOptions().view;
    renderAll();
  },
  'warp-pick'() {
    viewport.view(warpOptions().view);
    ui.lastView = warpOptions().view;
    setPointer('warpfrom');
    renderAll();
  },
  'warp-remove'(v: string) {
    warpOptions().handles.splice(Number(v), 1);
    renderPanel();
  },
  'warp-apply'() {
    const o = warpOptions();
    if (!o.handles.length || !result) return;
    const b = result.stats.bounds;
    // A shaping step with no % change: the bend alone.
    const params: BodyShapeParams & BendParams = { from: round(b.min[0]!, 3), to: round(b.max[0]!, 3), blend: 0.05, base: round(b.min[2]!, 3), front: 0, rear: 0, height: 0, handles: structuredClone(o.handles), reach: o.reach, ...(o.keep ? { keep: true } : {}) };
    commit(() => (project!.steps = shapeSteps(project!.steps, params)));
    o.handles = [];
    setPointer('look');
    toast('The body is bent. The shaping step is in the Steps list.');
  },
  'cut-find'() {
    setPointer('cutneck');
    renderPanel();
  },
  'slice-joint'(v: string) {
    ui.slice.joint = v === 'lap' || v === 'pins' || v === 'plain' ? v : 'tabs';
    renderPanel();
  },
  async 'slice-best'() {
    const s = ui.slice;
    const key = `${buildToken}|${s.axis}`;
    const r = await call('engineQuery', { name: 'slicebest', params: { axisIndex: 'xyz'.indexOf(s.axis) } }).catch((e: Error) => (toast(e.message, 'bad'), null));
    const v = r?.value as { best?: { at: number; area: number; rings: number }[]; lo: number; hi: number; error?: string } | undefined;
    s.best = { key, list: v?.best ?? [], lo: v?.lo ?? 0, hi: v?.hi ?? 0, ...(v?.error ? { error: v.error } : !r ? { error: 'Best place to slice needs the engine.' } : {}) };
    renderPanel();
  },
  'slice-use'(v: string) {
    ui.slice.at = round(Number(v), 3);
    renderPanel();
    applyGuide();
  },
  'slice-apply'() {
    addOrUpdateStep('slice', sliceParams());
  },
  'fix-apply'() {
    addOrUpdateStep('repair', { ...fixOptions() });
  },
  'fix-now'() {
    ui.editStep = null;
    addOrUpdateStep('repair', { clean: true, slivers: true, stitch: true, untangle: true, winding: true, specks: true, holes: true });
  },
  'part-keep'(v: string) {
    const id = Number(v);
    if (ui.partsDrop!.has(id)) ui.partsDrop!.delete(id);
    else ui.partsDrop!.add(id);
    renderPanel();
  },
  'parts-apply'() {
    const c = lookup('check');
    if (!c || !ui.partsDrop?.size) return;
    const pieces = partPlaces(result!, c.partOf, ui.partsDrop), parts = pieces.length;
    ui.editStep = null;
    commit(() => project!.steps.push({ id: newId(), type: 'delete', enabled: true, params: { pieces, label: 'parts', parts } as unknown as StepParams }));
    ui.partsDrop = null;
  },
  'loop-close'(v: string) {
    const id = Number(v);
    if (ui.closeLoops!.has(id)) ui.closeLoops!.delete(id);
    else ui.closeLoops!.add(id);
    renderPanel();
  },
  'loops-small'() {
    for (const o of lookup('openings') ?? []) if (o.small) ui.closeLoops!.add(o.id);
    renderPanel();
  },
  'fill-density'(v: string) {
    ui.fillDensity = v;
    renderPanel();
  },
  'fill-mode'(v: string) {
    ui.fillMode = v;
    renderPanel();
  },
  'fill-apply'() {
    const list = lookup('openings');
    if (!list || !ui.closeLoops!.size) return;
    addOrUpdateStep('fill', { openings: openingPlaces(list, ui.closeLoops!), mode: ui.fillMode, density: ui.fillDensity ?? 'match' });
    ui.closeLoops = new Set();
  },
  'var-add'() {
    const n = (project!.variants ?? []).length + 1;
    commit(() => (project!.variants = [...(project!.variants ?? []), { id: newId(), name: n === 1 ? '1-24' : `Variant ${n}`, from: n === 1 ? 32 : null, to: n === 1 ? 24 : null, off: [] }]), false);
  },
  'var-remove'(v: string) {
    commit(() => (project!.variants = (project!.variants ?? []).filter((_, i) => i !== Number(v))), false);
  },
  'var-export': () => exportVariants(),
  'in-mount'(v: string) {
    interiorOptions().mount = v as InteriorUi['mount'];
    ui.interiorTouched = true;
    renderPanel();
  },
  'in-side'(v: string) {
    interiorOptions().side = v as InteriorUi['side'];
    ui.interiorTouched = true;
    renderPanel();
  },
  'in-apply'() {
    addOrUpdateStep('interior', structuredClone(interiorOptions()));
  },
  'pl-apply'() {
    const o = lineOptions();
    const editing = project!.steps.find((s) => s.id === ui.editStep && s.type === 'panellines');
    // (Changed without a new selection: the step keeps the area it has.)
    const { marks, faces, facesOf } = (editing?.params ?? {}) as { marks?: AreaMark[]; faces?: number[]; facesOf?: number };
    const area = !o.onlySel ? {} : selectedCount ? { marks: pickedArea() } : marks ? { marks } : faces ? { faces, facesOf } : {};
    const params = { depth: round(o.depth, 3), radius: round(o.radius, 3), min: round(o.min, 4), ...area, profile: o.profile, width: round(o.width, 3), shortest: round(o.shortest, 2), backing: true, minWall: PRINT_WALLS[printOf().process].min };
    if (editing) return addOrUpdateStep('panellines', params);
    commit(() => {
      const step = { id: newId(), type: 'panellines', enabled: true, params: params as StepParams };
      insertDetailStep(step, project!.steps.findIndex((s) => s.type === 'hollow' && s.enabled));
      ui.editStep = step.id;
    });
  },
  'pl-look'() {
    grooveView = { key: null, value: null, busy: false };
    if (loaded) renderPanel();
    else void rebuild();
  },
  'pl-profile'(v: string) {
    lineOptions().profile = v === 'u' ? 'u' : 'v';
    renderPanel();
  },
  'tx-edges'(v: string) {
    const e = v === 'chamfer' || v === 'round' ? v : 'sharp';
    ui.textEdges = { ...textEdges(), edges: e };
    // (into the step itself: the step's own value is what textEdges reads first)
    const st = textStep();
    if (st) commit(() => void (st.params = { ...st.params, edges: e }));
    else renderPanel();
  },
  'tx-mode'(v: string) {
    textOptions().mode = v;
    renderPanel();
  },
  'tx-remove'(v: string) {
    setTexts(currentTexts().filter((_, i) => i !== Number(v)));
  },
  'sym-keep'(v: string) {
    symOptions().keep = v as SymmetrySide;
    renderPanel();
  },
  'sym-best'() {
    const r = lookup('symmetry');
    if (!r) return;
    Object.assign(symOptions(), { at: round(r.best, 3), turn: round(r.turn ?? 0, 3), tilt: round(r.tilt ?? 0, 3) });
    renderPanel();
  },
  'sym-apply'() {
    const o = symOptions();
    addOrUpdateStep('symmetrize', { keep: o.keep, at: round(o.at, 4), ...(o.turn || o.tilt ? { turn: round(o.turn, 4), tilt: round(o.tilt, 4) } : {}) });
  },
  'rebuild-detail'(v: string) {
    rebuildOptions().detail = v;
    renderPanel();
  },
  'rebuild-tris'(v: string) {
    rebuildOptions().triangles = v;
    renderPanel();
  },
  'rebuild-smooth'(v: string) {
    rebuildOptions().smooth = Number(v);
    renderPanel();
  },
  'rebuild-apply'() {
    const editing = project!.steps.find((s) => s.id === ui.editStep && s.type === 'rebuild');
    // The grid from the model's size where the step goes (before any shaping).
    const o = rebuildOptions(editing as Step<RebuildParams> | undefined);
    const b = result!.stats.bounds;
    const cell = round(o.detail === 'custom' && o.cell ? o.cell : rebuildGridFor(b, o.detail), 4);
    const params = { cell, gap: round(o.gap, 4), thin: round(o.thin ?? cell, 4), snap: o.snap, triangles: o.triangles, smooth: o.smooth, drop: round(o.drop ?? Math.hypot(...b.size) * 0.01, 4) };
    if (editing) return addOrUpdateStep('rebuild', params);
    commit(() => {
      const early = ['orient', 'scale', 'repair', 'fill', 'delete', 'reduce'];
      let at = 0;
      while (at < project!.steps.length && early.includes(project!.steps[at].type)) at++;
      const step = { id: newId(), type: 'rebuild', enabled: true, params };
      project!.steps.splice(at, 0, step);
      ui.editStep = step.id;
    });
    toast('Rebuilding the model… this can take a while on fine detail.');
  },
  'solid-apply'() {
    const s = ui.solid;
    addOrUpdateStep('solid', { bottom: s?.flat ? round(s.bottom, 4) : null });
  },
  'scan-apply'() {
    const o = ui.scan!,
      params = { strength: o.strength, tolerance: o.tolerance, rim: o.rim, edges: o.edges };
    const editing = project!.steps.find((s) => s.id === ui.editStep && s.type === 'scansmooth');
    if (editing) return addOrUpdateStep('scansmooth', params);
    // After the early repairs, before anything is fitted to the body.
    commit(() => {
      const early = ['orient', 'scale', 'repair', 'fill', 'delete', 'reduce', 'rebuild', 'symmetrize', 'scansmooth'];
      let at = 0;
      while (at < project!.steps.length && early.includes(project!.steps[at].type)) at++;
      const step = { id: newId(), type: 'scansmooth', enabled: true, params };
      project!.steps.splice(at, 0, step);
      ui.editStep = step.id;
    });
  },
  'reduce-apply'() {
    const r = ui.reduce!;
    addOrUpdateStep('reduce', { target: r.keep / 100, ...(r.count ? { count: r.count } : {}), tolerance: reduceTolerance(), sharp: r.sharp !== false, angle: r.angle ?? 35 });
  },
  'floor-chassis'() {
    const ch = project!.chassis;
    if (!ch) return;
    const lo = result!.stats.bounds.min[2];
    ui.floor!.at = round(lo - ch.clearance + ch.deck + (ch.gap ?? 0.5), 2);
    ui.floor!.atRear = ui.floor!.at;
    renderPanel();
  },
  'floor-mode'(v: string) {
    ui.floor!.mode = v;
    renderPanel();
  },
  'floor-apply'() {
    const { mode, at, blend, rake, atRear, keepLip, lip, openTo } = ui.floor!;
    addOrUpdateStep('floor', { mode, at: round(at!, 4), blend, ...(mode === 'cut' && rake && atRear != null ? { atRear: round(atRear, 4) } : {}), ...(mode === 'cut' && keepLip ? { lip: lip ?? 2, openTo: round(openTo ?? at! + 3, 4) } : {}) });
  },
  'print-format'(v: string) {
    commit(() => (project!.print = { ...project!.print, format: v === '3mf' ? '3mf' : 'stl' }), false);
    renderPanel();
  },
  'print-place'(v: string) {
    commit(() => (project!.print = { ...project!.print, place: v === 'roofdown' || v === 'opendown' ? v : 'model' }), false);
    renderPanel();
  },
  'print-process'(v: string) {
    const material = v === 'resin' ? 'resin' : 'pla';
    const old = masterStart().wall;
    commit(() => {
      project!.print = { ...project!.print, process: v, material };
      // (The Master Hollow's wall follows the way of printing, unless you set your own.)
      if (ui.master && ui.master.wall === old) ui.master.wall = masterStart().wall;
    }, false);
    ui.hollow = null;
  },
  'top-toggle'() {
    hollowOptions().lighten = !hollowOptions().lighten;
    renderPanel();
  },
  'clean-toggle'() {
    const o = hollowOptions();
    o.clean = !o.clean;
    renderPanel();
  },
  'sh-stage'(v: string) {
    const o = steppedOptions();
    o.stage = v as SteppedUi['stage'];
    if ((v === 'outside' || v === 'openings') && (!o.preview || o.key !== steppedKey(o)) && !o.busy) void findSteppedNow();
    renderPanel();
  },
  'sh-find'() {
    void findSteppedNow();
  },
  'sh-goes'() {
    const o = steppedOptions();
    o.showGoes = !o.showGoes;
    renderPanel();
  },
  'sh-cut'(v: string) {
    const o = steppedOptions();
    const c = { ...(o.choices[v] ?? {}) };
    if (c.off) delete c.off;
    else c.off = true;
    o.choices = { ...o.choices, [v]: c };
    // The preview stays: only the air fill depends on the choices, and only a little.
    o.key = steppedKey(o);
    renderPanel();
  },
  'sh-detail'(v: string) {
    const o = steppedOptions();
    o.tune = tuneOf({ ...o.tune, detail: v as HollowDetail });
    renderPanel();
  },
  'sh-smooth'(v: string) {
    const o = steppedOptions();
    o.tune = tuneOf({ ...o.tune, smooth: Number(v) });
    renderPanel();
  },
  'sh-floor'() {
    const o = steppedOptions();
    o.tune = tuneOf({ ...o.tune, floor: o.tune.floor === false });
    renderPanel();
  },
  'sh-tune-reset'() {
    steppedOptions().tune = {};
    renderPanel();
  },
  'hl-detail'(v: string) {
    hollowOptions().detail = v as HollowDetail;
    renderPanel();
  },
  'hl-smooth'(v: string) {
    hollowOptions().smooth = Number(v);
    renderPanel();
  },
  'hl-tune-reset'() {
    Object.assign(hollowOptions(), { detail: 'normal', smooth: 0 });
    renderPanel();
  },
  'sh-kind'(v: string) {
    steppedOptions().kind = v as HollowKind;
    renderPanel();
  },
  'cl-detail'(v: string) {
    clayOptions().detail = v as HollowDetail;
    renderPanel();
  },
  'cl-smooth'(v: string) {
    clayOptions().smooth = Number(v);
    renderPanel();
  },
  'cl-arches'() {
    const o = clayOptions();
    o.arches = !o.arches;
    renderPanel();
  },
  'cl-tune-reset'() {
    Object.assign(clayOptions(), { detail: 'normal', clay: CLAY_USUAL, smooth: 0, arches: true });
    renderPanel();
  },
  'ms-find'() {
    masterFind.key = null;
    winPanel.act('look');
    renderPanel();
  },
  'ms-tick'(v: string) {
    const [kind, id] = v.split('|') as ['windows' | 'arches', string];
    const x = masterFind.value?.[kind].find((q) => q.id === id);
    if (x) tickOpening(masterOptions(), kind, x);
    renderPanel();
  },
  'ms-windows'() {
    const o = masterOptions();
    o.openWindows = !o.openWindows;
    renderPanel();
  },
  'ms-arches'() {
    const o = masterOptions();
    o.openArches = !o.openArches;
    renderPanel();
  },
  'ms-edge'(v: string) {
    masterOptions().edge = v === 'keep' ? 'keep' : 'flat';
    renderPanel();
  },
  'ms-edgeown'() {
    const o = masterOptions();
    o.edgeAt = o.edgeAt != null ? null : round(masterFind.value?.edge?.z ?? 0, 3);
    renderPanel();
  },
  'ms-reset'() {
    Object.assign(masterOptions(), { own: {}, edgeAt: null, pockets: 0, strip: null, keepStrips: [], seat: null });
    masterFind.now = '';
    renderPanel();
  },
  'ms-seat'() {
    const o = masterOptions();
    o.seat = o.seat ? null : usualEdge(result!.stats.bounds.size[0]!);
    renderPanel();
  },
  'ms-pockets'() {
    const o = masterOptions();
    o.pockets = o.pockets ? 0 : masterPocket(o.wall);
    renderPanel();
  },
  'ms-floors'() {
    const o = masterOptions();
    o.pockets = masterPocket(o.wall);
    actions['ms-apply']!('');
  },
  async 'ms-set-save'() {
    const o = masterOptions();
    try {
      await changeLibrary((db) => saveHollowSet(db, o.name, o));
      masterSets.list = listHollowSets(await library());
      masterSets.error = null;
      toast(`${o.name.trim()} is saved.`);
      o.name = '';
    } catch (e) {
      toast((e as Error).message, 'bad');
    }
    renderPanel();
  },
  async 'ms-set-delete'() {
    const s = masterSetList().find((x) => x.id === masterSetNow(masterOptions()));
    if (!s || !confirm(`Delete the saved settings ${s.name}? Bodies made with them stay as they are.`)) return;
    try {
      await changeLibrary((db) => deleteHollowSet(db, s.id));
      masterSets.list = listHollowSets(await library());
    } catch (e) {
      toast((e as Error).message, 'bad');
    }
    renderPanel();
  },
  'ms-thinnest'() {
    const at = (result!.results.find((r) => r.id === ui.editStep)?.info as unknown as MasterInfo | undefined)?.thinnestAt;
    if (!at) return;
    viewport.clearOverlay();
    viewport.lookAtSpot(at, 8);
    viewport.marker({ x: at[0], y: at[1], z: at[2] }, 0xe5484d);
  },
  async 'ms-apply'() {
    if (ui.busy || masterWaits) return;
    const editing = masterEditing(), from = project, at = ui.editStep, stopped = stops;
    // The user's answers in Windows first: a tick here that has not heard them says nothing.
    masterWaits = true;
    renderPanel();
    // (And its windows on a body that has just changed: they go along first.)
    if (windowsFollow()) await carBuilt();
    const heard = winPanel.list() ?? (await winPanel.known(undefined, true));
    masterWaits = false;
    if (project !== from) return;
    if (stops !== stopped) return renderPanel();  // (Stop ended the search: no Hollow either)
    if (ui.busy || ui.editStep !== at || !masterOpen()) return renderPanel(), toast('Master Hollow was not started, for you went on to something else.');
    const o = masterOptions();
    if (heard) hearWindows(o, heard);
    const params = masterParams(o, { chassis: shellChassis(), strokes: editing?.params.strokes ?? [], detail: editing?.params.detail });
    // The windows are one list, here and in Windows: the ticks go back to it, and the Windows step gets the rest.
    masterWaits = true;
    const first = await winPanel.known({ ...(project!.windows ?? newChoices()), strip: params.strip ?? null, keepStrips: params.keepStrips ?? [] }, true);
    masterWaits = false;
    if (project !== from) return;
    if (stops !== stopped) return renderPanel();
    if (ui.busy || ui.editStep !== at || !masterOpen()) return renderPanel(), toast('Master Hollow was not started, for you went on to something else.');
    const said = first && readMaster(first, params), list = said && winPanel.listWith(said);
    addOrUpdateStep('hollow', { ...params, ...(list && params.openWindows ? masterWindows(list) : {}) }, () => {
      if (!said || !list) return;
      project!.windows = said;
      // (Windows not opened here wait for the Windows panel.)
      // (Those cut in Windows after this Hollow stay cut.)
      const cutThere = !params.openWindows && ((windowsStep()?.params.windows ?? []) as StepWindow[]).some((w) => w.state === 'open' && !w.openedBy);
      setWindowsStep(cutThere ? stepWindows({ ...list, body: { ...list.body, hollow: true } }) : stepWithMaster(list, params.openWindows));
    });
    o.for = ui.editStep;
    masterTold = windowsSay();
    showWall();
  },
  'scanh-detail'(v: string) {
    scanHollowOptions().detail = v === 'fine' ? 'fine' : 'normal';
    renderPanel();
  },
  'scanh-apply'() {
    const o = scanHollowOptions();
    const editing = project!.steps.find((s) => s.id === ui.editStep && s.type === 'hollow');
    addOrUpdateStep('hollow', { method: 'scan', wall: o.wall, chassis: shellChassis(), ...(o.closeThin ? { closeThin: round(o.wall * 0.6, 3) } : {}), detail: o.detail === 'fine' ? o.wall / 10 : o.wall / 6, strokes: editing?.params.strokes ?? [], ...(editing?.params.top != null ? { top: editing.params.top } : {}) });
    o.for = ui.editStep;
    showWall();
  },
  'wrap-detail'(v: string) {
    wrapOptions().detail = v as WrapUi['detail'];
    renderPanel();
  },
  'wrap-shell'(v: string) {
    wrapOptions().shell = v === 'wrap' || v === 'scan' ? v : 'auto';
    renderPanel();
  },
  'wrap-thin'(v: string) {
    wrapOptions().thin = v === 'thicken' ? 'thicken' : 'model';
    renderPanel();
  },
  'wrap-apply'() {
    const o = wrapOptions();
    const editing = project!.steps.find((s) => s.id === ui.editStep && s.type === 'hollow');
    addOrUpdateStep('hollow', { method: 'field', wall: o.wall, chassis: shellChassis(), ...(o.detail === 'fine' ? { detail: o.wall / 16 } : {}), ...(o.thin === 'thicken' ? { thinParts: 'thicken' } : {}), ...(o.shell !== 'auto' ? { thinShell: o.shell } : {}), strokes: editing?.params.strokes ?? [], ...(editing?.params.top != null ? { top: editing.params.top } : {}) });
    o.for = ui.editStep;
    showWall();
  },
  'shell-apply'() {
    const o = shellOptions();
    const editing = project!.steps.find((s) => s.id === ui.editStep && s.type === 'hollow');
    addOrUpdateStep('hollow', { method: 'shell', wall: o.wall, chassis: shellChassis(), strokes: editing?.params.strokes ?? [], ...(editing?.params.top != null ? { top: editing.params.top } : {}) });
    o.for = ui.editStep;
    showWall();
  },
  'clay-apply'() {
    const o = clayOptions();
    const editing = project!.steps.find((s) => s.id === ui.editStep && s.type === 'hollow');
    addOrUpdateStep('hollow', { method: 'clay', wall: o.wall, ...(o.clay !== CLAY_USUAL ? { clay: o.clay } : {}), ...(o.detail !== 'normal' ? { detail: o.detail } : {}), ...(o.smooth ? { smooth: o.smooth } : {}), ...(o.arches ? {} : { arches: false }), strokes: editing?.params.strokes ?? [], ...(editing?.params.top != null ? { top: editing.params.top } : {}) });
    o.for = ui.editStep;
    showWall();
  },
  'sh-apply'() {
    const o = steppedOptions();
    const editing = steppedEditing();
    const choices = Object.fromEntries(Object.entries(o.choices).filter(([, c]) => c.off || c.depth));
    addOrUpdateStep('hollow', { method: 'stepped', wall: o.wall, ...(Object.keys(choices).length ? { openings: choices } : {}), ...tuneOf(o.tune), strokes: editing?.params.strokes ?? [], ...(editing?.params.top != null ? { top: editing.params.top } : {}) });
    o.stage = 'check';
    o.for = ui.editStep;
    showWall();
  },
  'hollow-apply'() {
    const o = hollowOptions();
    const editing = project!.steps.find((s) => s.id === ui.editStep && s.type === 'hollow');
    addOrUpdateStep('hollow', { wall: o.wall, top: o.lighten ? o.top : null, strokes: editing?.params.strokes ?? [], ...(o.clean ? { clean: true } : {}), ...(o.detail !== 'normal' ? { detail: o.detail } : {}), ...(o.smooth ? { smooth: o.smooth } : {}) });
    showWall();
  },
  async 'fit-largest'(v?: string) {
    const c = project!.chassis;
    if (!c) return;
    const ask = chassisNow();
    const r = ask && (await call('tyrefit', { mode: 'largest', chassis: ask }).catch((e: Error) => (toast(e.message, 'bad'), null)));
    if (!r?.front || !r.rear || !project?.chassis) return;
    const keys: ('front' | 'rear')[] = v === 'front' || v === 'rear' ? [v] : ['front', 'rear'];
    const u = project!.units;
    const was = keys.map((k) => `${fmtLen(c[k].diameter, u, 1)} × ${fmtLen(c[k].width, u, 1)}`);
    commit(() => {
      for (const k of keys) project!.chassis![k] = { ...project!.chassis![k], diameter: downTenth(r[k]!.diameter) };
    }, false);
    toast(`${keys.map((k, i) => `${k === 'front' ? 'Front' : 'Rear'} tyres ${was[i]} → ${fmtLen(downTenth(r[k]!.diameter), u, 1)} × ${fmtLen(c[k].width, u, 1)}`).join('; ')}: the largest that keep ${fmtLen(clearGap(), u)} from the body.`);
  },
  async 'fit-lowest'() {
    const c = project!.chassis;
    if (!c) return;
    const ask = chassisNow();
    const r = ask && (await call('tyrefit', { mode: 'lowest', chassis: ask, down: c.clearance - LOWEST_RIDE }).catch((e: Error) => (toast(e.message, 'bad'), null)));
    if (r?.up == null || !project?.chassis) return;
    const ride = upTo(c.clearance + r.up);
    commit(() => (project!.chassis = { ...project!.chassis!, clearance: ride }), false);
    toast(`The body ${fmtLen(ride, project!.units, 2)} above the track: the lowest at which all four tyres keep ${fmtLen(clearGap(), project!.units)} from it.`);
  },
  'chassis-new'() {
    const a = lookup('arches');
    if (!a) return;
    void newFittingChassis(a);
  },
  'chassis-remove'() {
    commit(() => (project!.chassis = null), false);
    ui.look.chassis = false;
    drawGhost();
  },
  'fit-wheelbase'() {
    const a = lookup('arches');
    if (!a || a.arches.length < 2) return;
    commit(() => {
      project!.chassis = { ...project!.chassis!, frontX: round(a.arches[0].x, 2), wheelbase: round(a.arches[1].x - a.arches[0].x, 2) };
    }, false);
  },
  'fit-front'() {
    const a = lookup('arches');
    const f = a && frontRear(a)[0];
    if (!f) return;
    commit(() => (project!.chassis = { ...project!.chassis!, frontX: round(f.x, 2) }), false);
  },
  'fit-in'(v: 'front' | 'rear') {
    commit(() => {
      const t = project!.chassis![v];
      const out = fitReport(project!.chassis!, lookup('arches')!, tyresNow())[v].stickOut;
      if (out != null) project!.chassis = { ...project!.chassis!, [v]: { ...t, inOut: round(t.inOut - out - 0.1, 2) } };
    }, false);
  },
  'lib-save'() {
    const c = project!.chassis;
    if (!c) return;
    libraryChange((db) => saveChassis(db, c, c.stl ? project!.chassisMesh?.bytes : null, c.libId ?? null), c.libId ? 'Chassis updated in your library.' : 'Chassis saved to your library.').then((id) => {
      if (id && id !== c.libId) commit(() => (project!.chassis = { ...project!.chassis!, libId: id }), false);
    });
  },
  'lib-save-new'() {
    const c = project!.chassis!;
    libraryChange((db) => saveChassis(db, { ...c, name: `${c.name} (copy)` }, c.stl ? project!.chassisMesh?.bytes : null), 'Saved as a new chassis.').then((id) => {
      if (id) commit(() => (project!.chassis = { ...project!.chassis!, name: `${c.name} (copy)`, libId: id }), false);
    });
  },
  async 'lib-use'(id: string) {
    const db = await library();
    const row = listChassis(db).find((r) => r.id === id);
    if (!row) return;
    const stl = row.stlName ? readChassisStl(db, id) : null;
    useChassis({ ...row.data, libId: id }, stl, row.stlName);
    toast(`Using ${row.name}.`);
  },
  'lib-delete'(id: string) {
    const row = lib.list?.find((r) => r.id === id);
    if (!row || !confirm(`Remove "${row.name}" from your library? This cannot be undone.`)) return;
    libraryChange((db) => deleteChassis(db, id), 'Removed from your library.');
    if (project!.chassis?.libId === id) commit(() => (project!.chassis = { ...project!.chassis!, libId: undefined }), false);
  },
  async 'lib-share'(id: string) {
    const db = await library();
    const row = listChassis(db).find((r) => r.id === id);
    if (row) download(`${row.name.replace(/[\\/:*?"<>|]+/g, '-')}.anvilchassis`, encodeChassisFile(row.data, readChassisStl(db, id)), 'application/json');
  },
  'chassis-share': () => whenReady('The chassis file', () => {
    const chassis = project!.chassis;
    // With the posts as they are now, so nothing needs keeping first. A chassis
    // from Frame has its spots follow every post already, and keeps its mounts
    // when all posts are removed.
    const c = chassis && !chassis.frame && currentPosts().length ? { ...chassis, posts: spotsOfPosts(chassis) } : chassis;
    // From a project: it says where it sits on this body, for the next one who opens it on it.
    if (c) download(`${c.name.replace(/[\\/:*?"<>|]+/g, '-')}.anvilchassis`, encodeChassisFile(c, c.stl ? project!.chassisMesh?.bytes : null, { frontFromNose: round(c.frontX - result!.stats.bounds.min[0], 3), bodyLength: round(result!.stats.bounds.max[0] - result!.stats.bounds.min[0], 3) }), 'application/json');
  }),
  'chassis-import'() {
    $('#chassis-file').click();
  },
  'stl-load'() {
    $('#chassis-stl').click();
  },
  'ch-nudge'(v: string) {
    const [path, by] = v.split('|');
    const d = Number(by);
    moveChassis((c) => {
      if (path === 'frontFromNose') c.frontX = round(c.frontX + d, 3);
      else if (path === 'clearance') c.clearance = round(Math.max(0, c.clearance + d), 3);
      else if (path === 'guideAhead') c.guideAhead = round(c.guideAhead + d, 3);
      else if (path === 'stl.along' && c.stl) c.stl.along = round((c.stl.along ?? 0) + d, 3);
      else if (path === 'stl.height' && c.stl) c.stl.height = round((c.stl.height ?? stlHeight(c.stl)) + d, 3);
    });
  },
  'ch-to-arch'() {
    const a = lookup('arches');
    const f = a && frontRear(a)[0];
    if (f) moveChassis((c) => (c.frontX = round(f.x, 2)));
  },
  'stl-flip'() {
    moveChassis((c) => (c.stl = { ...c.stl!, flip: !c.stl!.flip }));
  },
  'lib-fold'(key: string) {
    if (ui.libShut.has(key)) ui.libShut.delete(key);
    else ui.libShut.add(key);
    renderPanel();
  },
  'lib-folder-new'(v: string) {
    const [kind, root, path] = v.split('|');
    ui.libEdit = { mode: 'new', kind, root, path };
    if (path) ui.libShut.delete(`${root}\n${path}`);
    renderPanel();
    $('[data-field="lib-folder-name"]')?.focus();
  },
  'lib-folder-rename'(v: string) {
    const [kind, root, path] = v.split('|');
    ui.libEdit = { mode: 'rename', kind, root, path };
    renderPanel();
    $<HTMLInputElement>('[data-field="lib-folder-name"]')?.select();
  },
  'lib-folder-ok'() {
    finishFolderEdit($<HTMLInputElement>('[data-field="lib-folder-name"]')?.value);
  },
  'lib-folder-cancel'() {
    ui.libEdit = null;
    renderPanel();
  },
  'lib-folder-remove'(v: string) {
    const [, root, path] = v.split('|');
    const name = path.slice(path.lastIndexOf('/') + 1);
    if (!confirm(`Remove the folder "${name}"? What is in it moves up one level; nothing is removed from the library.`)) return;
    libraryChange((db) => removeFolder(db, root, path), `Folder ${name} removed.`);
  },
  'lib-move'(v: string) {
    ui.libMove = ui.libMove === v ? null : v;
    renderPanel();
  },
  async 'lib-disk'(v: string) {
    const [action, root] = v.split('|');
    try {
      const done = await changeLibraryFolders(action, root ? { root } : undefined);
      if (done && action !== 'show') {
        readLibrary(await library());
        if (diskState.error) toast(`The library folder could not be used: ${diskState.error}`, 'bad');
        else toast(action === 'choose-main' ? 'Your library is kept in that folder now.' : action === 'inside' ? 'Your library is kept inside Anvil again. The files in the folder stay there.' : action === 'forget' ? 'That folder is no longer shown in the library. Its files stay where they are.' : 'The chassis and parts in that folder show in your library.');
      }
    } catch (e) {
      toast((e as Error).message, 'bad');
    }
    renderLibrarySettings();
    renderPanel();
  },
  'tape-mode'(v: string) {
    tapeOptions().mode = v;
    if (ui.pointer !== 'tape') setPointer('tape');
    renderPanel();
  },
  'tape-clear'() {
    const step = tapeStep();
    if (step) commit(() => (project!.steps = project!.steps.filter((s: Step<object>) => s !== step)));
  },
  // The Tape step moved to just before the first step that cuts or smooths.
  'tape-first'() {
    const step = tapeStep();
    if (!step) return;
    commit(() => {
      const rest = project!.steps.filter((s: Step<object>) => s !== step);
      const at = rest.findIndex((s) => s.enabled && TAPE_AWARE.includes(s.type));
      rest.splice(at < 0 ? rest.length : at, 0, step);
      project!.steps = rest;
    });
  },
  'cpart-add'() {
    $('#chassis-part-file').click();
  },
  'cpart-on'(id: string) {
    commit(() => (project!.chassis = { ...project!.chassis!, parts: project!.chassis!.parts!.map((p) => (p.id === id ? { ...p, on: p.on === false } : p)) }), false);
  },
  'cpart-mount'(v: string) {
    const [id, m] = v.split(':');
    commit(() => (project!.chassis = { ...project!.chassis!, parts: project!.chassis!.parts!.map((p) => (p.id === id ? { ...p, mount: m === '1' } : p)) }), false);
  },
  async 'cpart-next'(id: string) {
    await chassisStands();
    commit(() => (project!.chassis = { ...project!.chassis!, parts: project!.chassis!.parts!.map((p) => (p.id === id ? fitChassisPart(p, (p.fitNo ?? 0) + 1) : p)) }), false);
  },
  'cpart-remove'(id: string) {
    commit(() => (project!.chassis = { ...project!.chassis!, parts: project!.chassis!.parts!.filter((p) => p.id !== id) }), false);
  },
  async 'chassis-export'() {
    const c = project!.chassis;
    if (!c?.stl || !project!.chassisMesh) return;
    try {
      const parts = (c.parts ?? []).filter((p) => p.on !== false).map((p) => partFile(p).raw).filter(Boolean) as Mesh[];
      const mesh = joinMeshes(printLayout(readSTLMesh(project!.chassisMesh.bytes), parts));
      if (isSaved(await download(`${c.name.replace(/[\\/:*?"<>|]+/g, '-')}${parts.length ? ' with parts' : ''}.stl`, encodeSTL(mesh), 'model/stl'))) toast(parts.length ? `Chassis exported with ${parts.length} part${parts.length === 1 ? '' : 's'} beside it, ready to print.` : 'Chassis exported.');
    } catch (e) {
      toast(`The chassis could not be exported: ${(e as Error).message}`, 'bad');
    }
  },
  'stl-remove'() {
    commit(() => {
      const { stl, parts, frame, ...rest } = project!.chassis!;
      project!.chassis = rest;
      project!.chassisMesh = null;
    }, false);
  },
  'stretch-match'() {
    const a = lookup('arches');
    const r = a && fitReport(project!.chassis!, a);
    if (!r?.bodyWheelbase) return toast('Both wheel arches are needed to stretch between them.', 'bad');
    addBeforeHollow('stretch', { axis: 'x', amount: round(-r.wheelbaseOff!, 3), ...stretchZone(a!), where: stretchOptions().where });
  },
  'widen-fit'() {
    const a = lookup('arches');
    const r = a && fitReport(project!.chassis!, a, tyresNow());
    if (!r?.measured) return;
    const out = Math.max(r.front.stickOut ?? 0, r.rear.stickOut ?? 0, 0);
    addBeforeHollow('stretch', widenParams(round(out * 2 + 0.2, 2), stretchOptions().widen, a));
  },
  'stretch-apply'(v: string) {
    const a = lookup('arches');
    const o = stretchOptions();
    if (v === 'x') {
      if (!a || a.arches.length < 2) return toast('Both wheel arches are needed to stretch between them.', 'bad');
      addBeforeHollow('stretch', { axis: 'x', amount: o.length, ...stretchZone(a), where: o.where });
    } else addBeforeHollow('stretch', widenParams(o.width, o.widen, a));
  },
  'fit-wb'(v: string) {
    ui.fit!.wb = v === 'scale' || v === 'leave' ? v : 'stretch';
    renderPanel();
  },
  'fit-widen'(v: string) {
    ui.fit!.widen = v === 'whole' || v === 'middle' || v === 'leave' ? v : 'wings';
    renderPanel();
  },
  'fit-chassis'() {
    const p = fitPlan();
    if (!p) return toast('Both wheel arches and a chassis are needed to fit the body to it.', 'bad');
    commit(() => {
      for (const st of p.steps) {
        const at = project!.steps.findIndex((s) => s.type === 'hollow' && s.enabled);
        const step = { id: newId(), type: st.type, enabled: true, params: st.params as StepParams };
        if (at < 0) project!.steps.push(step);
        else {
          project!.steps.splice(at, 0, step);
          project!.steps = scaleStepsAfter(project!.steps, at + 1, evenFactor(st.type, st.params));
        }
        scaleWindows(evenFactor(st.type, st.params));
      }
      if (p.moveChassis) project!.chassis = { ...project!.chassis!, frontX: p.frontX };
    });
    toast(`Fitted to the chassis: ${p.steps.length} step${p.steps.length === 1 ? '' : 's'} added before Hollow${p.moveChassis ? ', the chassis lined up with the front arch' : ''}. Undo takes it all back.`);
  },
  'stretch-where'(v: string) {
    stretchOptions().where = v === 'even' ? 'even' : 'plain';
    renderPanel();
  },
  'stretch-widen'(v: string) {
    stretchOptions().widen = v === 'middle' || v === 'wings' ? v : 'whole';
    renderPanel();
  },
  'stretch-fill'(v: string) {
    const a = lookup('arches');
    const r = a && project!.chassis && fitReport(project!.chassis!, a, tyresNow());
    if (!r) return;
    if (v === 'y' && !r.measured) return toast('Anvil is still measuring the tyres against the body.');
    const o = stretchOptions();
    if (v === 'x' && r.bodyWheelbase!) o.length = round(-r.wheelbaseOff!, 2);
    if (v === 'y') o.width = round(Math.max(r.front.stickOut ?? 0, r.rear.stickOut ?? 0, 0) * 2 + 0.2, 2);
    renderPanel();
  },
  'arch-pick'(v: 'front' | 'rear') {
    const o = archOptions();
    o[v] = !o[v];
    renderPanel();
  },
  'flare-pick'(v: 'front' | 'rear') {
    const q = flareOptions()[v];
    q.on = !q.on;
    renderPanel();
  },
  'flare-style'(v: FlareStyle) {
    const d = FLARE_DESIGNS[v];
    if (!d) return;
    const o = flareOptions(), [f, q] = flareSizes(v, result!.stats.bounds.size[0]);
    Object.assign(o, { style: v, foot: d.foot, shoulder: d.shoulder });
    Object.assign(o.front, f, { left: f.out, cover: null });
    Object.assign(o.rear, q, { left: q.out, cover: null });
    renderPanel();
  },
  'flare-flag'(v: 'apart' | 'open' | 'clear' | 'tyres') {
    const o = flareOptions();
    o[v] = !o[v];
    if (v === 'apart' && o.apart) o.front.left = o.front.out, o.rear.left = o.rear.out;
    renderPanel();
  },
  'flare-cover'() {
    const o = flareOptions();
    for (const k of ['front', 'rear'] as const) {
      const need = coverTyres(k), c = project!.chassis;
      if (need == null || !c) continue;
      o[k].out = o[k].left = Math.max(0.3, need);
      o[k].cover = c[k].inOut + c[k].width / 2 + 0.3;
    }
    renderPanel();
  },
  'flare-apply': () => applyFlare(),
  'arch-cut'(v?: 'front' | 'rear') {
    const o = archOptions();
    const which = v ? [v] : (['front', 'rear'] as const).filter((k) => o[k]);
    if (!which.length) return;
    addBeforeHollow('arches', { cuts: which.map((k) => archCircle(k, o.gap)), which, fine: true });
  },
  'clear-arch'(v: string) {
    ui.editStep = null;
    actions['arch-cut']!(v);
    // Stay on the check, to see the result.
    ui.editStep = null;
  },
  'clear-guide'() {
    const c = project!.chassis;
    if (!c) return;
    const g = guideZone(c, groundZ()),
      gap = clearGap();
    const params = { x: round(g.x, 3), y: 0, r: round(g.r + gap, 3), top: round(g.top + gap, 3) };
    // One guide room: an existing step is updated, not joined by a second.
    const existing = project!.steps.find((s) => s.type === 'guidecut');
    if (existing) commit(() => (existing.params = params));
    else {
      ui.editStep = null;
      addBeforeHollow('guidecut', params);
    }
    ui.editStep = null;
    toast(existing ? 'Updated the room for the guide.' : 'Cut room for the guide.');
  },
  // The inside taken away where the chassis needs it: one step, always the last, made for the chassis as it stands now.
  async 'make-room'() {
    if (!project?.chassis || ui.busy) return;
    const from = project;
    try {
      await sendChassis();
    } catch (e) {
      return cutShort(e) ? undefined : toast((e as Error).message, 'bad');
    }
    const params = project === from ? roomParams() : null, file = chassisFile();
    if (!params) return;
    // (That chassis stays with the project: the room can always be made again, also when another one is set by then.)
    if (params.file && file) project!.parts = { ...project!.parts, [roomFile(file.id)]: { fileName: 'chassis.stl', bytes: encodeSTL(file.mesh).buffer as ArrayBuffer } };
    ui.editStep = null;
    roomAsked = true;
    commit(() => {
      const was = roomStep(), step = { id: was?.id ?? newId(), type: 'makeroom', enabled: true, params: params as unknown as StepParams };
      project!.steps = [...project!.steps.filter((s) => s.type !== 'makeroom'), step];
    });
  },
  'arch-flare'() {
    const o = archOptions();
    const a = lookup('arches');
    if (!a) return;
    const blows: HammerBlow[] = [];
    for (const k of (['front', 'rear'] as const).filter((k) => o[k])) {
      const c = archCircle(k, o.gap);
      const side = frontRear(a)[k === 'front' ? 0 : 1]?.halfWidth ?? result!.stats.bounds.size[1] / 2;
      blows.push(...flareBlows({ ...c, side, amount: o.flare, head: o.head }));
    }
    if (blows.length) addBlows(blows, []);
  },
  protect() {
    commit(() => (project!.protect = project!.protect === false), false);
    toast(project!.protect !== false ? 'Protect the outside is on: after Hollow, selecting and smoothing only touch the inside.' : 'Protect the outside is off: tools can change the outside too.');
    if (project!.protect !== false) lookup('skins');
    renderViewChrome();
  },
  final() {
    ui.menu = null;
    actions.tool('final');
  },
  settings() {
    const d = settingsDialog();
    if (!d.open) d.showModal();
    renderEngineSettings();
  },
  'final-go'(v: string) {
    if (v === 'printable') {
      // Make printable: the crossing skins joined into one clean surface (Rebuild's
      // field), the outside put back on the original, as a step at the end.
      const wall = hollowStep()?.params.wall ?? 1;
      // (never finer than 0.08 mm: a thin wall's eighth would need gigabytes for a whole car)
      const cell = round(Math.max(0.08, Math.min(0.12, wall / 8)), 3);
      ui.editStep = null;
      addOrUpdateStep('printable', { cell, snap: true, thin: cell, triangles: 'normal' } as unknown as ParamsOf);
      ui.editStep = null;
      return toast('Make printable added at the end of the steps: the crossing skins are joined, the outside kept.');
    }
    if (v === 'scanhollow') return openHollow('scan'), renderAll();
    if (TOOL_MENU[v]) ui.menu = TOOL_MENU[v];
    actions.tool(v);
  },
  'smooth-sel'() {
    if (!selectedCount) return;
    addSmooth({ marks: pickedArea() });
    toast('Smoothing the area…');
  },
  'ap-load'() {
    $('#part-file').click();
  },
  // Seat it on the body: the part comes straight down until it touches.
  'ap-seat'(id: string) {
    const s = project!.steps.find((x) => x.id === id) as Step<PartParams> | undefined;
    const src = s && partMesh(s.params.part);
    if (!s || !src || !result) return;
    const placed = partPieces(src, s.params.place ?? {})[0]!;
    // (Rays start just under the part, so the part itself, joined to the body, is not met.)
    const cast = rayCaster(result.positions, result.indices);
    let zmin = Infinity;
    for (let i = 2; i < placed.positions.length; i += 3) zmin = Math.min(zmin, placed.positions[i]!);
    let drop = Infinity;
    const n = placed.positions.length / 3, every = Math.max(1, Math.floor(n / 3000));
    for (let v = 0; v < n; v += every) {
      const x = placed.positions[v * 3]!, y = placed.positions[v * 3 + 1]!, z = placed.positions[v * 3 + 2]!;
      const t = cast([x, y, zmin - 0.01], [0, 0, -1]);
      if (Number.isFinite(t)) drop = Math.min(drop, z - (zmin - 0.01 - t));
    }
    if (!Number.isFinite(drop)) return toast('There is no body under the part.', 'bad');
    commit(() => (s.params = { ...s.params, place: { ...s.params.place, z: round((s.params.place?.z ?? 0) - drop + 0.05, 4) } }));
    toast(`The part came down ${fmtLen(drop - 0.05, project!.units, 2)} onto the body.`);
  },
  'ap-join'(v: string) {
    const [id, j] = v.split('|');
    const s = project!.steps.find((x) => x.id === id);
    if (s) commit(() => (s.params = { ...s.params, join: j === '1' }));
  },
  'ap-export'(id: string) {
    const s = project!.steps.find((x) => x.id === id) as Step<PartParams> | undefined;
    const m = s && partMesh(s.params.part);
    if (!m) return toast('The file of this part is missing.', 'bad');
    let pos: number[] = [], idx: number[] = [];
    for (const p of partPieces(m, s!.params.place)) {
      const off = pos.length / 3;
      pos = pos.concat(Array.from(p.positions));
      for (const v of p.indices) idx.push(v + off);
    }
    download(`${s!.params.name.replace(/[\\/:*?"<>|]+/g, '-')}.stl`, encodeSTL({ positions: Float32Array.from(pos), indices: Uint32Array.from(idx) }, `SlotForge Anvil · ${s!.params.name}`), 'model/stl');
  },
  async 'ap-save'(id: string) {
    const s = project!.steps.find((x) => x.id === id) as Step<PartParams> | undefined;
    const f = s && project!.parts?.[s.params.part];
    if (!f) return;
    await changeLibrary((db) => savePart(db, { name: s!.params.name, fileName: f.fileName, bytes: f.bytes, place: s!.params.place as Record<string, unknown> })).catch((e: Error) => toast(e.message, 'bad'));
    readLibrary(await library());
    toast(`${s.params.name} is in your library.`);
    renderPanel();
  },
  async 'ap-lib-use'(id: string) {
    const db = await library();
    const row = partLib.list?.find((r) => r.id === id);
    const stl = readPartStl(db, id);
    if (!row || !stl) return toast('That part could not be read from the library.', 'bad');
    loadPart(row.stlName, row.name, stl.slice().buffer, row.data.place);
  },
  async 'ap-lib-delete'(id: string) {
    const row = partLib.list?.find((r) => r.id === id);
    if (!row || !confirm(`Remove ${row.name} from your library? Bodies that use it keep their copy.`)) return;
    await changeLibrary((db) => deletePart(db, id)).catch((e: Error) => toast(e.message, 'bad'));
    readLibrary(await library());
    renderPanel();
  },
  // Everything in the Windows panel (windowspanel.ts).
  wn: (v: string) => winPanel.act(v),
  // Everything in the Lamps panel (lampspanel.ts).
  lm(v: string) {
    lampsPanel.act(v);
    if (v !== 'look' || !lampsPanel.lookAgain()) return;
    winPanelApi.again();
    renderPanel();
    void followWindows();
  },
  // Everything in the Glass panel (glasspanel.ts); a file waits for the car.
  gl: (v: string) => (v === 'export' ? whenReady('The glass', () => glassPanel.exportAll()) : glassPanel.act(v)),
  'post-fixed'(v: string) {
    postOptions().fixed = v === '1';
    refreshPosts();
  },
  'post-gussets'(v: string) {
    postOptions().gussets = Number(v);
    refreshPosts();
  },
  'post-follow': () => refreshPosts(),
  'post-snap'() {
    const off = new Map(offMounts());
    if (off.size) setPosts(currentPosts().map((p, n) => (off.has(n) ? { ...p, ...off.get(n)! } : p)));
  },
  'tab-kind'(v: string) {
    tabOptions().kind = v as TabsUi['kind'];
    renderPanel();
  },
  'tab-remove'(v: string) {
    setTabs(currentTabs().filter((_, i) => i !== Number(v)));
  },
  'tab-clear'() {
    setTabs([]);
  },
  'tab-follow': () => refreshTabs(),
  // A post on a mount of a chassis from Frame goes with its mount (and its twin).
  'post-remove'(v: string) {
    const posts = currentPosts(),
      p = posts[Number(v)];
    const c = project!.chassis;
    const k = c?.frame && p ? savedSpotOf(c, p) : -1;
    if (k < 0) return setPosts(posts.filter((_, i) => i !== Number(v)));
    const spot = c!.posts![k]!;
    const onIt = (q: PostSpot) => Math.abs(q.x - (c!.frontX + spot.along)) < 0.05 && Math.abs(Math.abs(q.y) - spot.side) < 0.05;
    commit(() => {
      project!.chassis = { ...c!, posts: c!.posts!.filter((_, i) => i !== k) };
      putPosts(posts.filter((q) => !onIt(q)));
    });
  },
  unaxle() {
    const found = axleArches(lookup('arches')).map((q) => ({ x: round(q.x, 3), width: round(q.width, 3), top: round(q.top, 3) }));
    if (!found.length) return;
    commit(() => {
      const made = { id: newId(), type: 'unaxle', enabled: true, params: { arches: found } } as unknown as Step;
      const at = project!.steps.findIndex((s) => ['archflare', 'posts', 'mounts', 'interior'].includes(s.type));
      if (at < 0) project!.steps.push(made);
      else project!.steps.splice(at, 0, made);
    });
  },
  'unpost-del'(v: string) {
    const [id, i] = v.split('|');
    const step = project!.steps.find((s) => s.id === id) as Step<UnpostParams> | undefined;
    if (!step) return;
    const k = Number(i), n = step.params.spots[k + 1]?.maybe ? 2 : 1;
    setUnpost(step.params.spots.filter((_, j) => j < k || j >= k + n), step);
  },
  'post-clear'() {
    setPosts([]);
  },
  'post-spots'() {
    const t = postTypeById(postOptions().type);
    const posts = currentPosts();
    const add = chassisSpots().filter((p) => !posts.some((q) => Math.hypot(p.x - q.x, p.y - q.y) < t.outer));
    if (!add.length) return toast('The chassis spots already have posts.');
    setPosts([...posts, ...add]);
    toast(`${add.length} post${add.length === 1 ? '' : 's'} made over the chassis's mounts${add.some((p) => p.base != null) ? ', each reaching down to its mount' : ''}.`);
  },
  // Moves a post a little, with its mirror twin and the mount on the chassis
  // it stands on, as one: v = "index|along|out".
  'post-move'(v: string) {
    const [i, dx, dy] = v.split('|').map(Number) as [number, number, number];
    const posts = currentPosts().map((p) => ({ ...p }));
    const p = posts[i];
    if (!p) return;
    const c = project!.chassis;
    const k = c ? savedSpotOf(c, p) : -1;
    if (c && k < 0 && chassisSpots().some((s) => Math.hypot(s.x - p.x, s.y - p.y) < 0.05))
      return toast('This post stands on a part screwed to the chassis STL: it stays over its screw holes. Move the part, or remove it and place the post by hand.', 'bad');
    const twin = p.y !== 0 ? posts.find((q) => q !== p && Math.abs(q.x - p.x) < 0.05 && Math.abs(q.y + p.y) < 0.05) : null;
    const out = Math.sign(p.y);
    p.x = round(p.x + dx, 2);
    if (out) p.y = round(out * Math.max(0, Math.abs(p.y) + dy), 2);
    if (twin) Object.assign(twin, { x: p.x, y: -p.y });
    commit(() => {
      if (c && k >= 0) {
        const spots = c.posts!.map((s) => ({ ...s }));
        spots[k] = { ...spots[k]!, along: round(p.x - c.frontX, 2), side: round(Math.abs(p.y), 2) };
        project!.chassis = { ...c, posts: spots };
      }
      const step = postsStep();
      if (step) step.params = postParams(posts);
    });
  },
  'post-save-spots'() {
    const c = project!.chassis!;
    const posts = spotsOfPosts(c);
    commit(() => (project!.chassis = { ...c, posts } as BodyChassis), false);
    toast(`${posts.length} post spot${posts.length === 1 ? '' : 's'} kept with ${c.name}. Save it to the library to use them on your next body.`);
  },
  'pe-kind'(v: string) {
    postDraft().kind = v as PostDraft['kind'];
    renderPanel();
  },
  async 'pe-save'(asNew?: string | boolean) {
    const d = postDraft();
    try {
      checkPostType(d);
    } catch (e) {
      return toast((e as Error).message, 'bad');
    }
    const id = await changeLibrary((db) => savePostType(db, d, asNew === true ? null : d.id)).catch((e: Error) => toast(e.message, 'bad'));
    if (!id) return;
    postLib.list = listPostTypes(await library());
    d.id = id;
    postOptions().type = id;
    toast(`${d.name} is in your library.`);
    refreshPosts();
  },
  'pe-save-new'() {
    actions['pe-save']!(true);
  },
  async 'pe-delete'() {
    const d = postDraft();
    if (!d.id || !confirm(`Remove ${d.name} from your library? Posts already on a body keep their sizes.`)) return;
    await changeLibrary((db) => deletePostType(db, d.id!)).catch((e: Error) => toast(e.message, 'bad'));
    postLib.list = listPostTypes(await library());
    if (postOptions().type === d.id) postOptions().type = 'screw';
    d.id = null;
    renderPanel();
  },
  'pe-fit'() {
    const d = postDraft();
    try {
      const m = fitTestPiece(d, ui.postTest!.wall, ui.postTest!.length);
      download(`${d.name.replace(/[\\/:*?"<>|]+/g, '-')} fit test.stl`, encodeSTL(m, `SlotForge Anvil · fit test · ${d.name}`), 'model/stl');
    } catch (e) {
      toast((e as Error).message, 'bad');
    }
  },
  async 'pe-range'() {
    const d = postDraft();
    try {
      const m = fitRangePiece(d, ui.postTest!.wall, ui.postTest!.length);
      if (isSaved(await download(`${d.name.replace(/[\\/:*?"<>|]+/g, '-')} fit range.stl`, encodeSTL(m, `SlotForge Anvil · fit range · ${d.name}`), 'model/stl'))) toast(`Five posts, holes ${FIT_STEPS.map((s) => fmtLen(Math.max(0.3, d.hole + s), project!.units, 2)).join(', ')}: one notch for the smallest.`);
    } catch (e) {
      toast((e as Error).message, 'bad');
    }
  },
  'pe-loose'() {
    const d = postDraft();
    try {
      const m = loosePost(d, ui.postTest!.length);
      download(`${d.name.replace(/[\\/:*?"<>|]+/g, '-')} post.stl`, encodeSTL(m, `SlotForge Anvil · post · ${d.name}`), 'model/stl');
    } catch (e) {
      toast((e as Error).message, 'bad');
    }
  },
  'hammer-mode'(v: string) {
    hammerOptions().mode = v;
    renderPanel();
  },
  'hammer-lock'(v: string) {
    hammerOptions().lock = v as HammerUi['lock'];
    renderPanel();
  },
  'hammer-straight'(v: string) {
    hammerOptions().straight = v === '1';
    renderPanel();
  },
  'hammer-crease'(v: string) {
    hammerOptions().crease = v === 'groove' ? 'groove' : 'ridge';
    renderPanel();
  },
  'hammer-side'(v: string) {
    hammerOptions().side = v;
    renderPanel();
  },
  'dolly-clear'() {
    const steps = (project!.steps as Step<object>[] as Step<HammerOptions>[]).filter((s) => s.type === 'hammer' && s.params.dollies?.length);
    if (steps.length) commit(() => steps.forEach((s) => (s.params = { ...s.params, dollies: [] })));
  },
  'paint-dir'(v: string) {
    ui.paint!.dir = v;
    renderPanel();
  },
  'thin-go'(v: string) {
    const s = wallStats()?.spots[Number(v)];
    if (!s) return;
    viewport.clearOverlay();
    viewport.lookAtSpot(s.at, Math.max(...s.hi.map((x, k) => x - s.lo[k]!), 6));
    viewport.marker({ x: s.at[0], y: s.at[1], z: s.at[2] }, 0xe5484d);
  },
  'thin-fix'() {
    const w = wallStats();
    if (!w?.count) return;
    viewport.clearOverlay();
    // (last, so it also thickens what windows, lines and pockets made thin)
    commit(() => project!.steps.push({ id: newId(), type: 'thicken', enabled: true, params: { min: w.min, wall: thickenTo() } } as unknown as Step));
  },
  'paint-clear'() {
    const step = hollowStep();
    if (!step?.params.strokes?.length) return;
    commit(() => (step.params = { ...step.params, strokes: [] }));
  },
  'sel-clear'() {
    selection?.fill(0);
    selectionChanged();
  },
  'bp-view'(v: string) {
    blueprintView = v as BlueprintView;
    viewport.view(v);
    ui.lastView = v;
    renderPanel();
    renderViewChrome();
  },
  'bp-auto'() {
    void blueprintAuto();
  },
  'bp-wheels'() {
    bpMarks = [];
    viewport.view(blueprintView);
    ui.lastView = blueprintView;
    setPointer('bpwheel');
    renderAll();
  },
  'bp-pull'() {
    bpPullAt = null;
    viewport.view(blueprintView);
    ui.lastView = blueprintView;
    setPointer('bppull');
    renderAll();
  },
  'bp-load'() {
    $('#blueprint-file').click();
  },
  'bp-remove'() {
    setBlueprint(null);
    renderPanel();
  },
  'raise-way'(v: string) {
    raiseOptions().out = v !== 'in';
    renderPanel();
  },
  'erase-shape'(v: string) {
    if (v === 'connected') ui.panelAngle ||= 25;
    setPointer(v);
    renderAll();
  },
  'raise-pick'(v: string) {
    if (v === 'connected') ui.panelAngle ||= 25;
    setPointer(v);
    renderAll();
  },
  'round-update'() {
    const step = project!.steps.find((s) => s.id === ui.editStep && s.type === 'round') as Step<RoundParams> | undefined;
    if (!step || !ui.round) return;
    const o = ui.round;
    commit(() => void (step.params = { ...step.params, size: o.size, angle: o.angle, profile: o.profile === 'chamfer' ? 'chamfer' : undefined } as RoundParams));
  },
  'round-profile'(v: string) {
    roundOptions().profile = v === 'chamfer' ? 'chamfer' : 'round';
    renderPanel();
  },
  'stamp-kind'(v: string) {
    const o = ui.stamp!;
    if (o.kind !== v) Object.assign(o, { height: undefined, count: undefined, rows: undefined, gap: undefined }, STAMP_DEFAULTS[v as StampKind], { kind: v as StampKind });
    renderPanel();
  },
  'stamp-mode'(v: string) {
    ui.stamp!.mode = v as 'raise' | 'cut';
    renderPanel();
  },
  'stamp-place'() {
    setPointer('stampplace');
    renderAll();
  },
  'stamp-edges'(v: string) {
    ui.stamp!.edges = v === 'chamfer' || v === 'round' ? v : 'sharp';
    renderPanel();
  },
  'stamp-apply'() {
    stampApply();
  },
  'tube-view'(v: string) {
    const o = ui.tube!;
    if (o.view !== v) {
      o.points = [];
      o.view = v as LineView;
      o.depth = tubeMiddle(o.view);
    }
    viewport.view(v);
    ui.lastView = v;
    if (o.drawing) setPointer('tubeline');
    renderAll();
  },
  'tube-mode'(v: string) {
    ui.tube!.mode = v as 'add' | 'cut';
    renderPanel();
  },
  'tube-draw'() {
    const o = ui.tube!;
    o.points = [];
    o.drawing = true;
    viewport.view(o.view);
    ui.lastView = o.view;
    setPointer('tubeline');
    renderAll();
  },
  'tube-finish'() {
    const o = ui.tube!;
    if (o.points.length < 2) return toast('A tube needs a line of at least 2 points.');
    o.drawing = false;
    setPointer('look');
    renderAll();
  },
  'tube-undo'() {
    ui.tube!.points.pop();
    renderPanel();
  },
  'tube-cancel'() {
    const o = ui.tube!;
    o.drawing = false;
    o.points = [];
    setPointer('look');
    renderAll();
  },
  'tube-apply'() {
    tubeApply();
  },
  'shape-kind'(v: string) {
    ui.shape!.kind = v as ShapeKind;
    renderPanel();
  },
  'shape-seat'(v: string) {
    ui.shape!.seat = v === 'half' ? 'half' : 'surface';
    renderPanel();
  },
  'shape-cut'(v: string) {
    ui.shape!.cut = v === 'pocket' ? 'pocket' : 'through';
    renderPanel();
  },
  'shape-mode'(v: string) {
    ui.shape!.mode = v as 'add' | 'cut';
    renderPanel();
  },
  'shape-place'() {
    setPointer('shapeplace');
    renderAll();
  },
  'shape-straight'() {
    ui.shape!.turn = [0, 0, 0];
    renderPanel();
  },
  'shape-apply'() {
    shapeApply();
  },
  'lc-view'(v: string) {
    const o = ui.linecut!;
    if (o.view !== v) o.points = [];
    o.view = v as LineView;
    viewport.view(v);
    ui.lastView = v;
    if (o.drawing) setPointer('cutline');
    renderAll();
  },
  'lc-draw'() {
    const o = ui.linecut!;
    o.points = [];
    o.drawing = true;
    viewport.view(o.view);
    ui.lastView = o.view;
    setPointer('cutline');
    renderAll();
  },
  'lc-finish'() {
    lineCutFinish();
  },
  'lc-undo'() {
    ui.linecut!.points.pop();
    renderPanel();
  },
  'lc-cancel'() {
    const o = ui.linecut!;
    o.drawing = false;
    o.points = [];
    setPointer('look');
    renderAll();
  },
  'lc-flip'() {
    ui.linecut!.flip = !ui.linecut!.flip;
    renderPanel();
  },
  'lc-apply'() {
    lineCutApply();
  },
  'chop-apply': () => chopApply(),
  'chop-again'() {
    ui.editStep = null;
    ui.chopAgain = true;
    ui.chop = undefined;
    renderAll();
  },
  async 'chop-find'() {
    windowsInView();
    if (backed.run) await backed.run;
    if (!result || !ui.chop) return;
    const f = chopFindLines();
    if (!f) return toast('No side windows found to set the lines by: set them by eye, or open Windows first, which looks for them.', 'bad');
    Object.assign(ui.chop!, f);
    renderPanel();
    toast('The window line and roof edge are set just under and over the side windows.');
  },
  'chop-same'() {
    ui.chop!.rear = ui.chop!.front;
    renderPanel();
  },
  'raise-apply'() {
    raiseSelected();
  },
  'sel-grow'() {
    growSelection(true);
  },
  'sel-shrink'() {
    growSelection(false);
  },
  'sel-invert'() {
    for (let i = 0; i < selection!.length; i++) selection![i] ^= 1;
    selectionChanged();
  },
  'sel-delete': deleteSelected,
  'measure-scale'() {
    const input = document.querySelector<HTMLInputElement>('[data-field="measure-real"]');
    const real = fromUnits(Number(input?.value), project!.units);
    const [a, b] = ui.measure;
    if (!(real > 0) || !a || !b) return toast('Enter how long this distance should be.', 'bad');
    const factor = real / a.point.distanceTo(b.point);
    ui.editStep = null;
    addOrUpdateStep('scale', { factor });
    toast(`Scaled the body by ×${round(factor, 4)}.`);
  },
  'edit-step'(v: string) {
    editor.stopPreview();
    const step = project!.steps.find((s) => s.id === v);
    if (!step) return;
    // (The Chop that is open, pressed again: Chop closes.)
    if (ui.editStep === v && step.type === 'chop') return actions['stop-edit']!('');
    ui.chopAgain = false;
    ui.editStep = ui.editStep === v ? null : v;
    if (ui.editStep) ui.side = 'tool';
    if (ui.editStep && step.type === 'slice') ui.slice.editingId = null;
    if (ui.editStep && step.type === 'orient') ui.menu = 'scale';
    if (ui.pointer !== 'look') setPointer('look');
    if (ui.editStep) ui.panel = STEP_PANEL[step.type];
    if (ui.editStep && STEP_MENU[step.type]) ui.menu = STEP_MENU[step.type];
    applyGuide();
    renderAll();
  },
  'stop-edit'() {
    ui.editStep = null;
    ui.panel = 'home';
    applyGuide();
    renderAll();
  },
  'toggle-step'(v: string) {
    turning(() => {
      const s = project!.steps.find((x) => x.id === v);
      if (s) s.enabled = !s.enabled;
    });
  },
  'remove-step'(v: string) {
    turning(() => {
      project!.steps = project!.steps.filter((x) => x.id !== v);
      if (ui.editStep === v) ui.editStep = null;
      chopStays();
    });
  },
};

function setOrient(change: Partial<OrientParams>) {
  turning(() => {
    let s = orientStep();
    if (!s) {
      s = { id: newId(), type: 'orient', enabled: true, params: { front: '+x', up: '+z' } };
      project!.steps.unshift(s as Step<object> as Step);
    }
    const next = { ...s.params, ...change };
    if (next.front[1] === next.up[1]) {
      // Choosing the other axis's letter: swap them, so both stay valid.
      if (change.front) next.up = s.params.front;
      else next.front = s.params.up;
    }
    // (Mirrored twice is the same car again, and known as that.)
    if (!next.mirror) delete next.mirror;
    s.params = next;
    s.enabled = true;
  });
}
/** A change that may lay the car another way: what was put on it turns with it. */
function turning(change: () => void) {
  let words = '';
  commit(() => {
    const was = structuredClone(project!.steps), lay = poseOf(was);
    change();
    if (poseOf(project!.steps) !== lay) words = turnAlong(was);
  });
  if (words) toast(words, 'bad');
}
const poseOf = (steps: readonly Step[]) => JSON.stringify(steps.filter((s) => s.enabled && s.type === 'orient').map((s) => s.params));
/** The car was turned: what was put on it before, and the windows and lamps that were only chosen, turn with it. Inside commit. was: the steps before. Gives what to tell the user. */
function turnAlong(was: readonly Step[]): string {
  const p = project!, turned = turnCar(fileBox(p.source.bytes), was, p.steps, !!p.chassis, CUTTING_STEPS), { turn } = turned;
  p.steps = turned.steps;
  if (result) tabsWere ??= tabsMade(result);
  placesTurned();
  // (Those that were made go along by themselves as soon as the body is there, with all that was said: follow.)
  const from = winPanel.markOf(was), mark = winPanel.markOf(p.steps), follows = (type: string) => was.some((s) => s.type === type && s.enabled && !!(s.params as WindowsParams).on);
  const windows = !!p.windows?.windows.length && !follows('windows'), lamps = !!p.lamps?.lamps.length && !follows('lamps') && !lampsPanel.keptFrom();
  if (turn) {
    if (windows) p.windows = cleanChoices(movedWindows(p.windows!, turnedPlaces(choicesToCarry(p.windows!), turn), from, mark));
    if (lamps) p.lamps = movedLamps(p.lamps!, turnedPlaces(lampsToCarry(p.lamps!), turn)).choices;
    // (Made, but switched off now: when they are switched on again they are on this body already.)
    p.steps = p.steps.map((s) => ((s.type === 'windows' || s.type === 'lamps') && !s.enabled && (s.params as WindowsParams).on === from ? turnedStep(s, turn, mark) : s));
  } else for (const [there, name] of [[windows, 'Windows'], [lamps, 'Lamps']] as const) if (there && !turned.doubt.includes(name)) turned.doubt.push(name);
  return turnWords(turned);
}
// The glue tabs of each cut before the car was turned. They turn with it, but how each fits is found again: one that
// is lost is told as soon as the turned car is built.
let tabsWere: Map<string, number> | null = null;
const tabsMade = (r: Build) => new Map(r.results.flatMap((s) => { const n = (s.info as { glue?: number } | undefined)?.glue; return n === undefined ? [] : [[s.id, n] as const]; }));
function tabsLost(r: Build) {
  if (!tabsWere || builtKey !== 'false:') return;
  const now = tabsMade(r), lost = [...tabsWere].filter(([id, n]) => now.has(id) && now.get(id)! < n);
  tabsWere = null;
  for (const [id, n] of lost) toast(`On the turned car ${STEP_NAMES[project!.steps.find((s) => s.id === id)?.type ?? 'slice']} has ${now.get(id) || 'none'} of its ${n} glue tab${n === 1 ? '' : 's'} left: look at it in Steps.`, 'bad');
}
/** What the panels hold of a step, or of one that is being set, was for the car as it lay before: they read it again. */
function placesTurned() {
  for (const o of [ui.linecut, ui.shape, ui.tube, ui.stamp]) if (o) o.editingId = 'turned';
  Object.assign(ui.cutoff, { cuts: [], active: 0, editingId: null });
  Object.assign(ui.slice, { at: null, pivot: null, editingId: null });
  if (ui.floor) Object.assign(ui.floor, { at: null, atRear: null, openTo: null, editingId: null });
  ui.interior = ui.interiorFor = ui.interiorTouched = null;
  ui.sym = ui.symFor = null;
  ui.stretchFor = null;
  delete ui.flareOpts;
}

document.addEventListener('click', (e) => {
  // The File menu closes on any click but its own button and the theme switch.
  if (!$('#filemenu').hidden && !(e.target as Element).closest('[data-act="filemenu"], #filemenu .tone-switch')) setFileMenu(false);
  const el = (e.target as Element).closest<HTMLButtonElement>('[data-act]');
  if (!el || el.disabled) return;
  const act = actions[el.dataset.act!];
  if (!act) return;
  e.stopPropagation();
  act(el.dataset.v);
});

// Fields: range sliders update as they move, number fields when changed.
document.addEventListener('input', (e) => {
  const f = (e.target as HTMLInputElement).dataset?.field;
  if (!f) return;
  const v = Number((e.target as HTMLInputElement).value);
  // Sliding a glue tab: it moves in the view as you go.
  if (/^glue-(slice|cut)-pos-\d+$/.test(f)) {
    const [, owner, , i] = f.split('-');
    const g = glueOf(owner);
    if (g?.tabs[Number(i)]) g.tabs[Number(i)].s = v / 1000;
    return applyGuide();
  }
  if (f === 'section-at') {
    ui.section.at = v;
    $('#section-val').textContent = fmtLen(v, project!.units);
    applySection();
  } else if (f === 'slice-range') {
    ui.slice.at = v;
    const num = document.querySelector<HTMLInputElement>('[data-field="slice-at"]');
    if (num) num.value = round(toUnits(v, project!.units)) as unknown as string; // the field shows it as text
    applyGuide();
  } else if (f === 'floor-range') {
    ui.floor!.at = v;
    const num = document.querySelector<HTMLInputElement>('[data-field="floor-at"]');
    if (num) num.value = round(toUnits(v, project!.units)) as unknown as string;
    floorGuide();
  } else if (f.startsWith('ch-')) {
    return;
  } else if (f === 'hammer-radius') {
    hammerOptions().radius = v;
    const el = $('#hammer-radius-val');
    if (el) el.textContent = fmtLen(v, project!.units, 1);
  } else if (f === 'hammer-force') {
    hammerOptions().force = v;
    const el = $('#hammer-force-val');
    if (el) el.textContent = fmtLen(v, project!.units, 2);
  } else if (f === 'smooth-radius') {
    smoothOptions().radius = v;
    const el = $('#smooth-radius-val');
    if (el) el.textContent = fmtLen(v, project!.units, 1);
  } else if (f === 'smooth-strength') {
    smoothOptions().strength = v;
    const el = $('#smooth-strength-val');
    if (el) el.textContent = v as unknown as string;
  } else if (f === 'tape-radius') {
    tapeOptions().radius = v;
    const el = $('#tape-radius-val');
    if (el) el.textContent = fmtLen(v * 2, project!.units, 1);
  } else if (f === 'paint-radius') {
    ui.paint!.radius = v;
    const el = $('#paint-radius-val');
    if (el) el.textContent = fmtLen(v, project!.units, 1);
  } else if (f === 'scan-strength') {
    ui.scan!.strength = v;
    const el = $('#scan-strength-val');
    if (el) el.textContent = v as unknown as string;
  } else if (f === 'reduce-keep-range') {
    ui.reduce!.keep = v;
    const el = $('#reduce-keep-val');
    const edited = result!.results.find((r) => r.id === ui.editStep)?.info;
    if (el) el.textContent = `${v}% · about ${Math.round(((edited?.before ?? result!.stats.triangles) * v) / 100).toLocaleString()} triangles`;
  } else if (f === 'brush') {
    ui.brush = v;
    $('#brush-val').textContent = fmtLen(v, project!.units, 1);
  } else if (f === 'bp-size' || f === 'bp-dx' || f === 'bp-dy' || f === 'bp-opacity') {
    const key = f.slice(3) as 'size' | 'dx' | 'dy' | 'opacity';
    setBlueprint({ [key]: v });
    $(`#${f}-val`).textContent = key === 'size' || key === 'opacity' ? `${Math.round(v * 100)}%` : fmtLen(v, project!.units, 1);
  } else if (f === 'bp-pull-radius') {
    bpPullRadius = v;
    $('#bp-pull-radius-val').textContent = fmtLen(v, project!.units, 1);
  } else if ((f === 'round-radius' || f === 'round-size' || f === 'round-angle') && ui.round) {
    const k = f.slice(6) as 'radius' | 'size' | 'angle';
    ui.round[k] = k === 'angle' ? Math.round(v) : v;
    $(`#${f}-val`).textContent = k === 'angle' ? `${Math.round(v)}°` : fmtLen(v, project!.units, k === 'size' ? 2 : 1);
    if (k === 'angle') applyGuide();
  } else if (f.startsWith('stamp-') && f !== 'stamp-pair' && ui.stamp) {
    const k = f.slice(6) as 'size' | 'height' | 'count' | 'rows' | 'gap' | 'depth' | 'angle';
    const whole = k === 'count' || k === 'rows';
    ui.stamp[k] = whole ? Math.round(v) : v;
    $(`#${f}-val`).textContent = whole ? String(Math.round(v)) : k === 'angle' ? `${v}°` : fmtLen(v, project!.units, 2);
    applyGuide();
  } else if ((f === 'tube-diameter' || f === 'tube-depth') && ui.tube) {
    ui.tube[f === 'tube-diameter' ? 'diameter' : 'depth'] = v;
    $(`#${f}-val`).textContent = fmtLen(v, project!.units, 1);
    if (ui.tube.drawing) applyGuide();
    else tubePreview();
  } else if (f.startsWith('shape-') && ui.shape && /^shape-(size|at|turn)-\d$/.test(f)) {
    const [, k, i] = f.split('-') as [string, 'size' | 'at' | 'turn', string];
    const arr = k === 'turn' ? (ui.shape.turn ??= [0, 0, 0]) : ui.shape[k];
    arr[+i] = v;
    $(`#${f}-val`).textContent = k === 'turn' ? `${v}°` : fmtLen(v, project!.units, 1);
    shapePreview();
  } else if (f.startsWith('chop-') && f !== 'chop-keeprake' && ui.chop) {
    const k = f.slice(5) as 'belt' | 'top' | 'front' | 'rear' | 'rake';
    ui.chop[k] = v;
    $(`#${f}-val`).textContent = fmtLen(v, project!.units, 2);
    chopPreview();
    // The band sets how far the roof can come down: draw the panel again when it is let go.
  } else if (f === 'raise-by' || f === 'raise-soft') {
    raiseOptions()[f === 'raise-by' ? 'by' : 'soft'] = v;
    $(`#${f}-val`).textContent = raiseLen(v, f === 'raise-by' ? 2 : 1);
  } else if (f === 'panel-angle') {
    ui.panelAngle = v;
    $('#panel-angle-val').textContent = `${v}°`;
  }
});
document.addEventListener('change', (e) => {
  const f = (e.target as HTMLInputElement).dataset?.field;
  if (!f) return;
  if (f === 'lib-folder-name') return finishFolderEdit((e.target as HTMLInputElement).value);
  // Chop top: when a slider is let go, the panel's limits and summaries follow.
  if (f.startsWith('chop-') && ui.chop) {
    if (f === 'chop-keeprake') ui.chop.keepRake = (e.target as HTMLInputElement).checked;
    const o = ui.chop,
      room = Math.max(0, o.top - o.belt - 0.5);
    if (o.top < o.belt + 1) o.top = o.belt + 1;
    o.front = Math.min(o.front, room);
    o.rear = Math.min(o.rear, room);
    return renderPanel();
  }
  if (f === 'lib-move') {
    const { kind, id } = (e.target as HTMLInputElement).dataset;
    ui.libMove = null;
    return libraryChange((db) => moveToFolder(db, kind as ItemKind, id!, (e.target as HTMLInputElement).value));
  }
  if (f.startsWith('ch-')) return setChassisField(f.slice(3), (e.target as HTMLInputElement).value);
  if (f.startsWith('ap-')) {
    const [, id, key] = f.split('-') as [string, string, string];
    const s = project!.steps.find((x) => x.id === id) as Step<PartParams> | undefined;
    if (!s) return;
    let v;
    if (key === 'fill' || key === 'fillet') {
      const v2 = fromUnits(Number((e.target as HTMLInputElement).value), project!.units);
      if (!(v2 >= 0)) return renderPanel();
      commit(() => (s.params = { ...s.params, [key]: round(v2, 3) }));
      return;
    }
    if (key === 'pair' || key === 'mirror') v = (e.target as HTMLInputElement).checked;
    else {
      v = Number((e.target as HTMLInputElement).value);
      if (!Number.isFinite(v) || (key === 'scale' && !(v > 0))) return renderPanel();
      if (['x', 'y', 'z'].includes(key)) v = fromUnits(v, project!.units) + (key === 'x' ? result!.stats.bounds.min[0] : 0);
      v = round(v, 4);
    }
    commit(() => (s.params = { ...s.params, place: { ...s.params.place, [key]: v } }));
    return;
  }
  if (f === 'sh-depth') {
    const o = steppedOptions();
    const key = (e.target as HTMLSelectElement).dataset.key!;
    o.choices = { ...o.choices, [key]: { ...(o.choices[key] ?? {}), depth: (e.target as HTMLSelectElement).value as OpeningDepth } };
    o.key = steppedKey(o);
    return renderPanel();
  }
  if (f.startsWith('wn-')) return winPanel.field(f, (e.target as HTMLInputElement).value);
  if (f === 'ms-strip') {
    // (Empty: as usual. 0: every strip stays.)
    const raw = (e.target as HTMLInputElement).value.trim();
    const v = raw ? round(fromUnits(Number(raw), project!.units), 3) : null;
    if (v != null && !(v >= 0)) return renderPanel();
    masterOptions().strip = v;
    masterFind.now = '';
    return renderPanel();
  }
  if (f.startsWith('lm-')) return lampsPanel.field(f, (e.target as HTMLInputElement).value, (e.target as HTMLInputElement).checked);
  if (f.startsWith('gl-')) return glassPanel.field(f, (e.target as HTMLInputElement).value, (e.target as HTMLInputElement).checked);
  if (f === 'post-type') {
    postOptions().type = (e.target as HTMLInputElement).value;
    return refreshPosts();
  }
  if (f === 'pe-from') {
    const val = (e.target as HTMLInputElement).value;
    const fast = val.startsWith('fastener:') ? FASTENERS.find((x) => x.id === val.slice(9)) : null;
    if (fast) {
      ui.postDraft = { id: null, name: `My ${fast.type.name}`, kind: fast.type.kind, outer: fast.type.outer, hole: fast.type.hole, depth: fast.type.depth, fillet: fast.type.fillet };
      return renderPanel();
    }
    const t = postTypeById(val);
    ui.postDraft = { ...typeSizes(t), id: t.builtin ? null : t.id, name: t.builtin ? `My ${t.name}` : t.name };
    return renderPanel();
  }
  if (f === 'pe-name') {
    postDraft().name = (e.target as HTMLInputElement).value.trim() || 'My post';
    return;
  }
  if (f.startsWith('pe-') || f.startsWith('pt-') || ['post-length', 'post-float', 'post-base'].includes(f)) {
    const v = fromUnits(Number((e.target as HTMLInputElement).value), project!.units);
    if (!Number.isFinite(v) || v < 0) return renderPanel();
    if (f.startsWith('pe-')) (postDraft() as object as Record<string, unknown>)[f.slice(3)] = v;
    else if (f.startsWith('pt-')) {
      postDraft();
      if (v > 0) ui.postTest![f.slice(3)] = v;
    } else {
      const o = postOptions();
      if (f === 'post-length' && v > 0) o.length = v;
      if (f === 'post-float') o.float = v;
      if (f === 'post-base') o.base = v;
      if (f === 'post-keep' && v >= 0.2) o.keep = v;
      return refreshPosts();
    }
    return renderPanel();
  }
  if (f.startsWith('fl-')) {
    const v = Number((e.target as HTMLInputElement).value), o = flareOptions(), [, k, sub] = f.split('-');
    if (!Number.isFinite(v)) return;
    if (k === 'foot' || k === 'shoulder') o[k] = Math.min(100, Math.max(0, v));
    else if (k === 'thick') o.thick = Math.max(0.3, fromUnits(v, project!.units));
    else if ((k === 'front' || k === 'rear') && (sub === 'slide' || sub === 'lift')) o[k][sub] = fromUnits(v, project!.units);
    else if ((k === 'front' || k === 'rear') && (sub === 'out' || sub === 'left' || sub === 'band') && v > 0) {
      o[k][sub] = fromUnits(v, project!.units);
      if (sub !== 'band') o[k].cover = null;
    }
    return renderPanel();
  }
  if (f.startsWith('st-') || f.startsWith('ar-')) {
    const v = Number((e.target as HTMLInputElement).value);
    if (!Number.isFinite(v)) return;
    ((f.startsWith('st-') ? stretchOptions() : archOptions()) as object as Record<string, unknown>)[f.slice(3)] = fromUnits(v, project!.units);
    return renderPanel();
  }
  const v = Number((e.target as HTMLInputElement).value);
  const u = project?.units as Units; // every field below is on a panel, so there is a project
  if (f === 'scale-from') ui.scale.from = v;
  else if (f === 'scale-to') ui.scale.to = v;
  else if (f === 'scale-factor') ui.scale.factor = v;
  else if (f === 'scale-length') ui.scale.length = fromUnits(v, u);
  else if (f === 'scale-real-size') ui.scale.real[ui.scale.dim ?? 0] = v > 0 ? fromUnits(v, u) : null;
  else if (f.startsWith('scale-real-other-')) ui.scale.real[Number(f.slice(17))] = v > 0 ? fromUnits(v, u) : null;
  else if (f === 'scale-real-at') ui.scale.realAt = v;
  else if (f === 'scale-wheelbase') ui.scale.wheelbase = v > 0 ? fromUnits(v, u) : null;
  else if (f === 'scale-one-to') ui.scale.oneTo = v > 0 ? fromUnits(v, u) : null;
  else if (f === 'slice-at') {
    ui.slice.at = fromUnits(v, u);
    applyGuide();
  } else if (f === 'floor-at') {
    ui.floor!.at = fromUnits(v, u);
    return renderPanel();
  } else if (f === 'bed-x' || f === 'bed-y' || f === 'bed-z') {
    if (!(v > 0)) return;
    const b = [...(project!.print.bed ?? [200, 200, 200])] as [number, number, number];
    b['xyz'.indexOf(f.slice(4))] = round(v, 1);
    commit(() => (project!.print = { ...project!.print, bed: b }), false);
    return renderPanel();
  } else if (f === 'floor-rear') {
    ui.floor!.atRear = fromUnits(v, u);
    return renderPanel();
  } else if (f === 'floor-lip') {
    if (v > 0) ui.floor!.lip = fromUnits(v, u);
    return renderPanel();
  } else if (f === 'floor-opento') {
    ui.floor!.openTo = fromUnits(v, u);
    return renderPanel();
  } else if (f === 'floor-blend') {
    if (v > 0) ui.floor!.blend = fromUnits(v, u);
    return renderPanel();
  } else if (f === 'ms-name') {
    // (No new panel here: the Save button being clicked must stay where it is.)
    masterOptions().name = (e.target as HTMLInputElement).value;
    return;
  } else if (f === 'ms-set') {
    const id = (e.target as HTMLSelectElement).value;
    const s = id === 'usual' ? masterStart() : masterSetList().find((x) => x.id === id);
    if (s) Object.assign(masterOptions(), { wall: s.wall, own: { ...s.own }, edge: s.edge, pockets: s.pockets, strip: s.strip ?? null, seat: s.seat ?? null });
    masterFind.now = '';
    return renderPanel();
  } else if (f === 'ms-wall') {
    if (v > 0) masterOptions().wall = snapWall(fromUnits(v, u));
    return renderPanel();
  } else if (f === 'ms-edgeat') {
    if (v >= 0) masterOptions().edgeAt = round(fromUnits(v, u) + (masterFind.value?.edge?.lowest ?? 0), 3);
    return renderPanel();
  } else if (f === 'ms-pocketat') {
    if (v > 0) masterOptions().pockets = round(fromUnits(v, u), 3);
    return renderPanel();
  } else if (f.startsWith('ms-seat-')) {
    const o = masterOptions(), k = f.slice(8), seat = readEdge({ ...o.seat, [k]: v > 0 ? round(fromUnits(v, u), 3) : undefined });
    if (seat) o.seat = seat;
    else toast('That size does not work for a level edge.', 'bad');
    return renderPanel();
  } else if (f.startsWith('ms-')) {
    if (v > 0) setMasterSize(masterOptions(), f.slice(3) as MasterSize, fromUnits(v, u));
    return renderPanel();
  } else if (f === 'scanh-wall') {
    if (v > 0) scanHollowOptions().wall = snapWall(fromUnits(v, u));
    return renderPanel();
  } else if (f === 'wrap-wall') {
    if (v > 0) wrapOptions().wall = snapWall(fromUnits(v, u));
    return renderPanel();
  } else if (f === 'shell-wall') {
    if (v > 0) shellOptions().wall = snapWall(fromUnits(v, u));
    return renderPanel();
  } else if (f === 'clay-wall') {
    if (v > 0) clayOptions().wall = snapWall(fromUnits(v, u));
    return renderPanel();
  } else if (f === 'clay-size') {
    if (v > 0) clayOptions().clay = Math.max(1, round(fromUnits(v, u), 2));
    return renderPanel();
  } else if (f === 'sh-wall') {
    if (v > 0) steppedOptions().wall = snapWall(fromUnits(v, u));
    return renderPanel();
  } else if (f === 'hollow-wall') {
    if (v > 0) hollowOptions().wall = snapWall(fromUnits(v, u));
    return renderPanel();
  } else if (f === 'hollow-top') {
    if (v > 0) hollowOptions().top = snapWall(fromUnits(v, u));
    return renderPanel();
  } else if (f === 'paint-wall') {
    if (v > 0) ui.paint!.wall = snapWall(fromUnits(v, u));
    return renderPanel();
  } else if (f === 'material') {
    commit(() => (project!.print = { ...project!.print, material: (e.target as HTMLInputElement).value }), false);
    return;
  } else if (f === 'nozzle') {
    if (v > 0) commit(() => (project!.print = { ...project!.print, nozzle: v }), false);
    ui.hollow = null;
    return;
  } else if (f === 'fix-size-stitchWidth' || f === 'fix-size-speckSize' || f === 'fix-size-holeSize') {
    if (v >= 0) fixOptions()[f.slice(9)] = round(fromUnits(v, u), 4);
    return renderPanel();
  } else if (f.startsWith('fix-')) {
    fixOptions()[f.slice(4)] = (e.target as HTMLInputElement).checked;
    return renderPanel();
  } else if (f === 'reduce-keep') {
    ui.reduce!.keep = Math.min(95, Math.max(5, v));
    return renderPanel();
  } else if (f === 'rebuild-cell') {
    if (v > 0) Object.assign(rebuildOptions(), { detail: 'custom', cell: fromUnits(v, u) });
    return renderPanel();
  } else if (f === 'rebuild-gap') {
    if (v >= 0) rebuildOptions().gap = fromUnits(v, u);
    return renderPanel();
  } else if (f === 'rebuild-thin') {
    if (v >= 0) rebuildOptions().thin = fromUnits(v, u);
    return renderPanel();
  } else if (f === 'rebuild-drop') {
    if (v >= 0) rebuildOptions().drop = fromUnits(v, u);
    return renderPanel();
  } else if (f === 'rebuild-snap') {
    rebuildOptions().snap = (e.target as HTMLInputElement).checked;
    return renderPanel();
  } else if (f === 'scan-tol') {
    if (v > 0) ui.scan!.tolerance = round(fromUnits(v, u), 4);
    return;
  } else if (f === 'scan-rim') {
    if (v > 0) ui.scan!.rim = round(fromUnits(v, u), 4);
    return;
  } else if (f === 'scan-edges') {
    ui.scan!.edges = (e.target as HTMLInputElement).checked;
    return renderPanel();
  } else if (f === 'reduce-count') {
    ui.reduce!.count = v > 0 ? Math.round(v) : null;
    return renderPanel();
  } else if (f === 'reduce-angle') {
    if (v > 0 && v < 180) ui.reduce!.angle = v;
    return renderPanel();
  } else if (f === 'reduce-sharp') {
    ui.reduce!.sharp = (e.target as HTMLInputElement).checked;
    return renderPanel();
  } else if (f === 'reduce-tol') {
    if (v > 0) ui.reduce!.tolerance = fromUnits(v, u);
    return renderPanel();
  } else if (f === 'orient-turn' || f === 'orient-tilt' || f === 'orient-lean') {
    if (Number.isFinite(v) && Math.abs(v) <= 180) setOrient({ [f.slice(7)]: v });
    return;
  } else if (f === 'slice-cap') {
    ui.slice.cap = (e.target as HTMLInputElement).checked;
    return;
  } else if (f === 'slice-gap') {
    if (v >= 0) ui.slice.gap = fromUnits(v, u);
    return;
  } else if (f === 'slice-lapdepth' || f === 'slice-clearance' || f === 'slice-pindia' || f === 'slice-pinlen') {
    if (v > 0) ui.slice[f === 'slice-lapdepth' ? 'lapDepth' : f === 'slice-clearance' ? 'clearance' : f === 'slice-pindia' ? 'pinDiameter' : 'pinLength'] = fromUnits(v, u);
    return;
  } else if (f === 'slice-pins') {
    if (v >= 1) ui.slice.pins = Math.round(v);
    return;
  } else if (f === 'cut-w' || f === 'cut-h') {
    const c = ui.cutoff.cuts[ui.cutoff.active];
    if (c && v > 0) c[f === 'cut-w' ? 'w' : 'h'] = round(fromUnits(v, u), 4);
    renderPanel();
    return applyGuide();
  } else if (f.startsWith('var-')) {
    const [, i, key, id] = f.split('-');
    const vs = structuredClone(project!.variants ?? []);
    const v = vs[Number(i)];
    if (!v) return;
    if (key === 'name') v.name = (e.target as HTMLInputElement).value.trim() || v.name;
    else if (key === 'from' || key === 'to') {
      const n = parseFloat((e.target as HTMLInputElement).value);
      v[key] = n > 0 ? n : null;
    } else if (key === 'off') {
      const off = new Set(v.off ?? []);
      if ((e.target as HTMLInputElement).checked) off.add(id);
      else off.delete(id);
      v.off = [...off];
    }
    commit(() => (project!.variants = vs), false);
    return;
  } else if (f.startsWith('in-')) {
    const o = interiorOptions();
    ui.interiorTouched = true;
    const key = f.slice(3);
    if (key === 'driver' || key === 'wheel') o[key] = (e.target as HTMLInputElement).checked;
    else {
      const raw = parseFloat((e.target as HTMLInputElement).value);
      if (!Number.isFinite(raw)) return;
      const nose = result!.stats.bounds.min[0];
      if (key === 'seat') o.seat = Math.min(1, Math.max(0, raw / 100));
      else if (key === 'x0' || key === 'x1') o[key] = round(nose + fromUnits(raw, project!.units), 3);
      else {
        const v = fromUnits(raw, project!.units);
        if (key !== 'z' && !(v > 0) && !((key === 'gap' || key === 'tub') && v === 0)) return;
        (o as object as Record<string, unknown>)[key] = v;
      }
    }
    return renderPanel();
  } else if (f.startsWith('pl-')) {
    const o = lineOptions();
    if (f === 'pl-sel') o.onlySel = (e.target as HTMLInputElement).checked;
    else {
      const v = fromUnits(parseFloat((e.target as HTMLInputElement).value), project!.units);
      if (!(v > 0)) return;
      if (f === 'pl-depth') o.depth = v;
      if (f === 'pl-width') o.radius = v / 2;
      if (f === 'pl-min') o.min = v;
      if (f === 'pl-gwidth') o.width = v;
      if (f === 'pl-shortest') o.shortest = v;
    }
    return renderPanel();
  } else if (f === 'edge-tx' || f === 'edge-stamp') {
    const v = fromUnits(parseFloat((e.target as HTMLInputElement).value), project!.units);
    if (!(v > 0)) return;
    if (f === 'edge-stamp' && ui.stamp) ui.stamp.edgeSize = v;
    if (f === 'edge-tx') {
      ui.textEdges = { ...textEdges(), edgeSize: v };
      const st = textStep();
      if (st) commit(() => void (st.params = { ...st.params, edgeSize: v }));
    }
    return renderPanel();
  } else if (f.startsWith('tx-')) {
    const o = textOptions();
    if (f === 'tx-value') o.value = (e.target as HTMLInputElement).value;
    else if (f === 'tx-font') o.font = (e.target as HTMLInputElement).value;
    else if (f === 'tx-angle') {
      const v = Number((e.target as HTMLInputElement).value);
      if (Number.isFinite(v)) o.angle = v;
    } else {
      const v = fromUnits(parseFloat((e.target as HTMLInputElement).value), project!.units);
      if (!(v > 0)) return;
      if (f === 'tx-height') o.height = v;
      if (f === 'tx-depth') o.depth = v;
    }
    return;
  } else if (f.startsWith('glue-')) {
    const [, owner, key, i] = f.split('-');
    if (key === 'on') {
      setGlue(owner, (e.target as HTMLInputElement).checked ? { on: owner === 'slice' ? 'below' : 'body', ...GLUE_DEFAULTS, count: 4, tabs: spreadTabs(4).map((t) => (owner === 'cut' ? { ...t, k: ui.cutoff.active } : t)) } : null);
      return renderPanel();
    }
    const g = glueOf(owner);
    if (!g) return;
    if (key === 'pos') {
      g.tabs[Number(i)].s = Number((e.target as HTMLInputElement).value) / 1000;
      return renderPanel();
    }
    const v = key === 'count' ? Number((e.target as HTMLInputElement).value) : fromUnits(parseFloat((e.target as HTMLInputElement).value), project!.units);
    if (!Number.isFinite(v) || v < 0 || (v === 0 && key !== 'clearance')) return;
    (g as object as Record<string, unknown>)[key!] = v;
    return renderPanel();
  } else if (f.startsWith('cut-pin-')) {
    const v = fromUnits(parseFloat((e.target as HTMLInputElement).value), project!.units);
    const key = f.slice(8);
    if (!ui.cutoff.split || !Number.isFinite(v) || v < 0 || (v === 0 && key !== 'clearance' && key !== 'gap')) return;
    (ui.cutoff.split as object as Record<string, unknown>)[key] = v;
    return;
  } else if (f === 'sym-turn') {
    if (Number.isFinite(v) && Math.abs(v) <= 20) symOptions().turn = v;
    return renderPanel();
  } else if (f === 'sym-tilt') {
    if (Number.isFinite(v) && Math.abs(v) <= 20) symOptions().tilt = v;
    return renderPanel();
  } else if (f === 'sym-at') {
    const v = fromUnits(parseFloat((e.target as HTMLInputElement).value), project!.units);
    if (Number.isFinite(v)) symOptions().at = v;
    return applyGuide();
  } else if (f.startsWith('tb-')) {
    const o = tabOptions();
    const v = fromUnits(parseFloat((e.target as HTMLInputElement).value), project!.units);
    if (!Number.isFinite(v)) return;
    if (f === 'tb-edge') o.edge = v;
    else if (f === 'tb-catch') o.catchZ = v;
    else {
      const [, kind, key] = f.split('-');
      if (v < 0 || (v === 0 && key !== 'rib' && key !== 'hole' && key !== 'gap')) return;
      (o[kind as keyof TabSizes] as object as Record<string, unknown>)[key!] = v;
    }
    // Tabs already placed follow the new sizes.
    return refreshTabs();
  } else if (f === 'solid-flat') {
    ui.solid!.flat = (e.target as HTMLInputElement).checked;
    renderPanel();
    return;
  } else if (f === 'solid-bottom') {
    const v = fromUnits(parseFloat((e.target as HTMLInputElement).value), project!.units);
    if (Number.isFinite(v)) ui.solid!.bottom = v;
    return applyGuide();
  } else if (f === 'bp-flip' || f === 'bp-over' || f === 'bp-outline') {
    setBlueprint({ [f.slice(3)]: (e.target as HTMLInputElement).checked });
    return;
  } else if (f === 'hammer-curve') {
    hammerOptions().curve = (e.target as HTMLInputElement).checked;
    renderPanel();
    return;
  } else if (f === 'stamp-pair' && ui.stamp) {
    ui.stamp.pair = (e.target as HTMLInputElement).checked;
    renderPanel();
    return;
  } else if (f === 'tube-reach' && ui.tube) {
    ui.tube.reach = (e.target as HTMLInputElement).checked;
    renderPanel();
    return;
  } else if (f === 'tube-fillet' && ui.tube) {
    const v2 = fromUnits(parseFloat((e.target as HTMLInputElement).value), project!.units);
    if (v2 >= 0) ui.tube.fillet = v2;
    renderPanel();
    return;
  } else if ((f === 'tube-smooth' || f === 'tube-round' || f === 'tube-pair') && ui.tube) {
    ui.tube[f === 'tube-smooth' ? 'smooth' : f === 'tube-round' ? 'round' : 'pair'] = (e.target as HTMLInputElement).checked;
    renderPanel();
    return;
  } else if ((f === 'shape-radius' || f === 'shape-fillet' || f === 'shape-depth') && ui.shape) {
    const v2 = fromUnits(parseFloat((e.target as HTMLInputElement).value), project!.units);
    if (v2 >= 0) ui.shape[f === 'shape-radius' ? 'radius' : f === 'shape-fillet' ? 'fillet' : 'depth'] = v2;
    renderPanel();
    return;
  } else if (f === 'shape-pair' && ui.shape) {
    ui.shape.pair = (e.target as HTMLInputElement).checked;
    renderPanel();
    return;
  } else if (f === 'warp-keep') {
    warpOptions().keep = (e.target as HTMLInputElement).checked;
    return;
  } else if (f === 'warp-reach') {
    const v2 = fromUnits(parseFloat((e.target as HTMLInputElement).value), project!.units);
    if (v2 > 0) warpOptions().reach = round(v2, 2);
    return;
  } else if (f === 'bed-preset') {
    const v2 = (e.target as HTMLSelectElement).value;
    const pick = BEDS.find(([n]) => n === v2)?.[1];
    commit(() => (project!.print = { ...project!.print, bed: v2 === '' ? null : pick ? [...pick] as [number, number, number] : project!.print.bed ?? [200, 200, 200] }), false);
    return renderPanel();
  } else if (f === 'scanh-closethin') {
    scanHollowOptions().closeThin = (e.target as HTMLInputElement).checked;
    return renderPanel();
  } else if (f === 'floor-rake') {
    ui.floor!.rake = (e.target as HTMLInputElement).checked;
    if (ui.floor!.rake && ui.floor!.atRear == null) ui.floor!.atRear = ui.floor!.at;
    return renderPanel();
  } else if (f === 'floor-keeplip') {
    ui.floor!.keepLip = (e.target as HTMLInputElement).checked;
    return renderPanel();
  } else if (f === 'shut-lines') {
    ui.shutLines = (e.target as HTMLInputElement).checked;
    if (ui.shutLines) (shutLines.stopped = -1), shutLineFaces();
    return renderPanel();
  } else if (f === 'lc-follow') {
    lcFollow = (e.target as HTMLInputElement).checked;
    if (lcFollow) snapPoints();
    renderPanel();
    return;
  } else if ((f === 'lc-closed' || f === 'lc-mirror' || f === 'lc-rim' || f === 'lc-smooth') && ui.linecut) {
    ui.linecut[f === 'lc-closed' ? 'closed' : f === 'lc-mirror' ? 'mirror' : f === 'lc-smooth' ? 'smooth' : 'rim'] = (e.target as HTMLInputElement).checked;
    renderPanel();
    return;
  } else if (f === 'cut-mirror' || f === 'cut-open') {
    ui.cutoff[f === 'cut-mirror' ? 'mirror' : 'open'] = (e.target as HTMLInputElement).checked;
    renderPanel();
    return applyGuide();
  } else if (f === 'slice-tilt') {
    if (Number.isFinite(v) && Math.abs(v) <= 80) ui.slice.tilt = v;
    renderPanel();
    return applyGuide();
  } else if (f === 'smooth-edges') {
    smoothOptions().keepEdges = (e.target as HTMLInputElement).checked;
    return;
  } else if (f === 'erase-wall') {
    ui.eraseWall = (e.target as HTMLInputElement).checked;
    renderPanel();
    return;
  } else if (f === 'erase-wall-max' || f === 'step-wall-max') {
    const most = fromUnits(v, project!.units), step = project!.steps.find((s) => s.id === ui.editStep && s.type === 'delete') as Step<DeleteParams> | undefined;
    if (!(most > 0) || most > 200) toast(`Enter how thick a wall it may go through: up to ${fmtLen(200, project!.units, 0)}.`, 'bad');
    else if (f === 'erase-wall-max') ui.eraseWallMax = most;
    else if (step) return commit(() => (step.params.wallMax = most));
    return renderPanel();
  } else if (f === 'front-only') ui.frontOnly[ui.pointer] = (e.target as HTMLInputElement).checked;
  else if (f === 'panel-only') {
    ui.panelAngle = (e.target as HTMLInputElement).checked ? 25 : 0;
    renderPanel();
  }
  else return;
  if (f.startsWith('scale') || f === 'slice-at') renderPanel();
});

// Pointing at a part or an opening in a list shows it on the car.
document.addEventListener('mouseover', (e) => {
  const partRow = (e.target as Element).closest?.<HTMLElement>('[data-part]');
  const loopRow = (e.target as Element).closest?.<HTMLElement>('[data-loop]');
  if (partRow) {
    const c = lookups.check.value;
    if (!c || lookups.check.token !== buildToken) return;
    const id = Number(partRow.dataset.part);
    const mask = new Uint8Array(c.partOf.length);
    for (let f = 0; f < mask.length; f++) mask[f] = c.partOf[f] === id ? 1 : 0;
    viewport.paintSelection(mask, [0.23, 0.61, 1]);
  } else if (loopRow) {
    hoverLoop = Number(loopRow.dataset.loop);
    drawOpenings(true);
  }
});
document.addEventListener('mouseout', (e) => {
  if ((e.target as Element).closest?.('[data-part]') && !(e.relatedTarget as Element | null)?.closest?.('[data-part]')) viewport.paintSelection(selection);
  if ((e.target as Element).closest?.('[data-loop]') && !(e.relatedTarget as Element | null)?.closest?.('[data-loop]')) {
    hoverLoop = null;
    drawOpenings(ui.panel === 'openings' && !ui.editStep);
  }
});

// Put a chassis (from the library or a file) on this body.
function useChassis(data: Chassis, stlBytes: Uint8Array | ArrayBuffer | null, stlName?: string | null, placement: ChassisPlacement | null = null) {
  commit(() => {
    const c = { ...data };
    // A file made for this body (by Frame) says where the front axle is;
    // otherwise keep the axles where the arches are.
    const a = lookups.arches.token === buildToken ? lookups.arches.value : null;
    if (placement) c.frontX = round(result!.stats.bounds.min[0] + placement.frontFromNose, 3);
    else if (a && frontRear(a)[0]) c.frontX = round(frontRear(a)[0]!.x, 2);
    if (stlBytes) {
      const origin = data.stl?.origin === 'axle' ? { origin: 'axle' as const } : {};
      c.stl = { fileName: stlName ?? data.stl?.fileName ?? 'chassis.stl', flip: !!data.stl?.flip, along: data.stl?.along ?? 0, height: data.stl?.height ?? stlHeight({ fileName: '', ...origin }), ...origin };
      // A Uint8Array from the library (copied out of its buffer), or a file's ArrayBuffer.
      project!.chassisMesh = { fileName: c.stl.fileName, bytes: ((stlBytes as Uint8Array).buffer ? (stlBytes as Uint8Array).buffer.slice((stlBytes as Uint8Array).byteOffset, (stlBytes as Uint8Array).byteOffset + (stlBytes as Uint8Array).byteLength) : stlBytes) as ArrayBuffer };
      // From Frame: the model in the file is the chassis built for these spots already.
      if (c.frame) project!.chassisMesh.builtFor = frameKey(c);
    } else {
      delete c.stl;
      project!.chassisMesh = null;
    }
    project!.chassis = c;
  }, false);
  ui.look.chassis = true;
  drawGhost();
}

$('#chassis-file').addEventListener('change', async (e) => {
  const file = (e.target as HTMLInputElement).files![0];
  (e.target as HTMLInputElement).value = '';
  if (!file) return;
  try {
    const { chassis, stl, placement } = decodeChassisFile(await file.text());
    // Made for a body this long: within half a millimetre, or 0.5 %, it is this body.
    const b = result!.stats.bounds,
      length = b.max[0] - b.min[0];
    const fits = placement && (placement.bodyLength == null || Math.abs(placement.bodyLength - length) <= Math.max(0.5, length * 0.005));
    useChassis(chassis, stl, chassis.stl?.fileName, fits ? placement : null);
    if (fits) toast(`${chassis.name} is placed where it was made for this body.`);
    else if (placement) toast(`${chassis.name} was made for a body ${fmtLen(placement.bodyLength!, project!.units, 1)} long; this one is ${fmtLen(length, project!.units, 1)}. Its front axle is put at the front arch instead.`);
    const id = await libraryChange((db) => saveChassis(db, chassis, stl), `${chassis.name} added to your library.`);
    if (id) commit(() => (project!.chassis = { ...project!.chassis!, libId: id }), false);
  } catch (err) {
    toast((err as Error).message, 'bad');
  }
});

$('#chassis-stl').addEventListener('change', async (e) => {
  const file = (e.target as HTMLInputElement).files![0];
  (e.target as HTMLInputElement).value = '';
  if (!file) return;
  try {
    const bytes = await file.arrayBuffer();
    readSTLMesh(bytes); // refuse a broken file before keeping it
    // (Not turned: then it is not loaded either. What was wrong with it is said already.)
    const s = await standChassis(bytes);
    if (!s) return toast('The chassis was not loaded: it was stopped.');
    if (!s.base) return;
    commit(() => {
      if (!project!.chassis) project!.chassis = suggestChassis(lookups.arches.value!);
      project!.chassis = { ...project!.chassis!, stl: { fileName: file.name, flip: false, along: 0, height: 0.5 } };
      project!.chassisMesh = { fileName: file.name, bytes };
    }, false);
    // Parts kept from before are fitted to this chassis afresh.
    if (project!.chassis!.parts?.length) {
      await chassisStands();
      if (project?.chassisMesh?.bytes !== bytes) return;
      project!.chassis = { ...project!.chassis!, parts: project!.chassis!.parts!.map((p) => fitChassisPart(p)) };
      scheduleSave();
      renderPanel();
    }
    ui.look.chassis = true;
    drawGhost();
    toast('Chassis STL loaded. If it faces the wrong way, use "Turn it around".');
  } catch (err) {
    toast(`That chassis file could not be read: ${(err as Error).message}`, 'bad');
  }
});

$('#chassis-part-file').addEventListener('change', async (e) => {
  const files = [...(e.target as HTMLInputElement).files!];
  (e.target as HTMLInputElement).value = '';
  if (!files.length) return;
  await chassisStands();
  if (!chassisBase()) return;
  const added: ChassisPart[] = [];
  for (const file of files) {
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      readSTLMesh(bytes.buffer); // refuse a broken file before keeping it
      const name = file.name.replace(/\.stl$/i, '');
      const part: ChassisPart = { id: newId(), name, fileName: file.name, stl: bytesBase64(bytes), on: true, mount: /post|pillar|mount|body/i.test(name) };
      await turnPart(part);
      added.push(fitChassisPart(part));
    } catch (err) {
      toast(`${file.name} could not be read: ${(err as Error).message}`, 'bad');
    }
  }
  if (!added.length) return;
  commit(() => (project!.chassis = { ...project!.chassis!, parts: [...(project!.chassis!.parts ?? []), ...added] }), false);
  const loose = added.filter((p) => !p.fit).length;
  toast(
    loose
      ? `${added.length - loose} of ${added.length} fitted by their screw holes. ${loose === 1 ? 'One matches' : `${loose} match`} none of the chassis's holes.`
      : `${added.length === 1 ? 'Fitted by its' : `All ${added.length} fitted by their`} screw holes.`,
    loose ? 'bad' : undefined,
  );
});

$('#name').addEventListener('change', (e) => {
  const name = (e.target as HTMLInputElement).value.trim() || 'Body';
  if (name !== project!.name) commit(() => (project!.name = name), false);
});
$('#name').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
});

$('#blueprint-file').addEventListener('change', async (e) => {
  const file = (e.target as HTMLInputElement).files![0];
  (e.target as HTMLInputElement).value = '';
  if (!file || !project) return;
  const type = ['image/png', 'image/jpeg', 'image/webp'].includes(file.type) ? file.type : '';
  if (!type) return toast('Use a PNG, JPG or WebP picture.', 'bad');
  const old = project.blueprints?.[blueprintView];
  delete bpFitNote[blueprintView];
  setBlueprint({ fileName: file.name, type, bytes: await file.arrayBuffer(), size: old?.size ?? 1, dx: old?.dx ?? 0, dy: old?.dy ?? 0, opacity: old?.opacity ?? 0.6, flip: old?.flip ?? false });
  viewport.view(blueprintView);
  ui.lastView = blueprintView;
  renderViewChrome();
  renderPanel();
});

$('#part-file').addEventListener('change', async (e) => {
  const file = (e.target as HTMLInputElement).files![0];
  (e.target as HTMLInputElement).value = '';
  if (!file || !project) return;
  try {
    await loadPart(file.name, file.name.replace(/\.stl$/i, ''), await file.arrayBuffer());
  } catch (err) {
    toast((err as Error).message, 'bad');
  }
});

$('#file').addEventListener('change', (e) => {
  const file = (e.target as HTMLInputElement).files![0];
  (e.target as HTMLInputElement).value = '';
  if (file) openFile(file, openGuided);
});

// Drop a file anywhere on the window.
const view = $('#view');
window.addEventListener('dragover', (e) => {
  e.preventDefault();
  view.classList.add('drag');
  $('#home').classList.add('drag');
});
window.addEventListener('dragleave', (e) => {
  if (!e.relatedTarget) view.classList.remove('drag'), $('#home').classList.remove('drag');
});
window.addEventListener('drop', (e) => {
  e.preventDefault();
  view.classList.remove('drag');
  $('#home').classList.remove('drag');
  const file = e.dataTransfer?.files?.[0];
  if (file) openFile(file);
});

document.addEventListener('keydown', (e) => {
  const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName as string);
  const ctrl = e.ctrlKey || e.metaKey;
  const key = e.key.toLowerCase();
  if (e.key === 'F1') return e.preventDefault(), help.windowOpen || help.toggleDrawer(helpHere());
  if (e.key === 'Escape' && !$('#filemenu').hidden) return setFileMenu(false);
  if (e.key === 'Escape' && help.drawerOpen && !document.querySelector('dialog[open]')) return help.closeDrawer();
  if (ctrl && key === 'z' && !e.shiftKey && !typing) return e.preventDefault(), actions.undo();
  if (ctrl && (key === 'y' || (key === 'z' && e.shiftKey)) && !typing) return e.preventDefault(), actions.redo();
  if (ctrl && key === 's') return e.preventDefault(), actions.save();
  if (ctrl && key === 'o') return e.preventDefault(), actions.open();
  if (typing || !result) return;
  if (winPanel.key(e) || lampsPanel.key(e)) return e.preventDefault();
  if (ui.tube?.drawing && tubeOpen()) {
    if (e.key === 'Backspace' || e.key === 'Delete') return e.preventDefault(), actions['tube-undo']();
    if (e.key === 'Enter') return actions['tube-finish']();
    if (e.key === 'Escape') return actions['tube-cancel']();
  }
  if (ui.linecut?.drawing && lineCutOpen()) {
    if (e.key === 'Backspace' || e.key === 'Delete') return e.preventDefault(), actions['lc-undo']();
    if (e.key === 'Enter') return actions['lc-finish']();
    if (e.key === 'Escape') return actions['lc-cancel']();
  }
  if (e.key === 'Delete' || e.key === 'Backspace') return deleteSelected();
  if (selectedCount && (e.key === '+' || e.key === '=')) return growSelection(true);
  if (selectedCount && (e.key === '-' || e.key === '_')) return growSelection(false);
  if (e.key === 'Escape') {
    if (ui.measure.length || ui.measure.wall) clearMeasure(), renderPanel();
    else if (selectedCount) actions['sel-clear']();
    else actions.pointer('look');
  }
  if (key === 'f') viewport.view(ui.lastView || '3d');
  if (ctrl || e.altKey) return;
  // 1 to 8 open the menus in their order; the rail's letters pick its tools.
  const menu = /^[1-8]$/.test(e.key) ? MENUS[Number(e.key) - 1] : undefined;
  if (menu) return actions.menu(menu.id);
  const rail = RAIL.flatMap(([, t]) => t).find(([, , , k]) => k.toLowerCase() === key);
  if (rail) actions.pointer(rail[0]);
});

// ------------------------------------------------------------ messages

function toast(text: string, kind = '') {
  if (kind === 'bad' && text === STOPPED) return;
  // (Said twice is shown once.)
  for (const old of $('#toasts').children) if (old.textContent === text) old.remove();
  const el = document.createElement('div');
  el.className = `toast ${kind}`;
  el.textContent = text;
  $('#toasts').append(el);
  setTimeout(() => el.remove(), kind === 'bad' ? 7000 : 4500);
}

// ------------------------------------------------------------ theme

// The SlotForge app theme, shared with the other apps on this computer
// (src/app-theme.js, as in Foundry). index.html applies it before the first paint.
let themeState = loadTheme();
function syncTheme() {
  applyThemeState(themeState);
  for (const b of document.querySelectorAll('[data-act^="theme-"]'))
    b.setAttribute('aria-pressed', String((b as HTMLElement).dataset.act === 'theme-' + themeState.theme));
  viewport.retheme();
}
function chooseTheme(theme: ThemeKey) {
  themeState = { ...themeState, theme };
  saveTheme(themeState);
  syncTheme();
}
syncTheme();
// Another SlotForge app (or window) changed the shared theme.
addEventListener('storage', (e) => {
  if (e.key !== THEME_STORAGE_KEY || !e.newValue) return;
  themeState = readTheme(e.newValue);
  syncTheme();
});
actions['theme-light'] = () => chooseTheme('light');
actions['theme-dark'] = () => chooseTheme('dark');

// ------------------------------------------------------------ settings

// Settings (desktop app): Updates, the shared SlotForge update card (update-ui.js).
// The update window itself opens by itself when a newer version is published.
let settingsBox: HTMLDialogElement | null = null;
function settingsDialog() {
  if (settingsBox) return settingsBox;
  settingsBox = document.createElement('dialog');
  settingsBox.className = 'update-dialog settings-dialog';
  settingsBox.setAttribute('aria-labelledby', 'settings-title');
  settingsBox.innerHTML = `<div class="dialog-heading"><div><p class="help-crumb">SlotForge Anvil</p><h2 id="settings-title">Settings</h2></div>
    <button type="button" class="btn quiet" aria-label="Close">✕</button></div><div class="settings-body"></div>`;
  settingsBox.querySelector<HTMLButtonElement>('.btn.quiet')!.onclick = () => settingsBox!.close();
  settingsBox.querySelector('.settings-body')!.append(updatesHolder);
  if (libraryOnDisk) settingsBox.querySelector('.settings-body')!.append(librarySettings);
  settingsBox.querySelector('.settings-body')!.append(engineSettings);
  library()
    .then(() => renderLibrarySettings())
    .catch(() => {});
  document.body.append(settingsBox);
  return settingsBox;
}
// Settings → Library (desktop app): where the library is kept.
const librarySettings = document.createElement('section');
librarySettings.className = 'update-card ss-section';
function renderLibrarySettings() {
  if (!libraryOnDisk) return;
  const f = libraryFolders() ?? { main: null, extra: [] };
  const row = (name: string, desc: string, controls: string) => `<div class="ss-row"><div class="ss-t"><b>${name}</b>${desc ? `<span class="ss-desc">${desc}</span>` : ''}</div><div class="ss-ctl">${controls}</div></div>`;
  const extra = f.extra
    .map((d) => row(esc(rootLabel(d)), esc(d), `<button type="button" class="btn ghost" data-act="lib-disk" data-v="show|${esc(d)}">Show</button><button type="button" class="btn ghost" data-act="lib-disk" data-v="forget|${esc(d)}">Remove</button>`))
    .join('');
  librarySettings.innerHTML = `<h2>Library</h2><div class="ss-sheet">
    ${row('Kept in', f.main ? esc(f.main) : 'Inside Anvil, on this computer.', f.main ? `<button type="button" class="btn ghost" data-act="lib-disk" data-v="show|${esc(f.main)}">Show</button><button type="button" class="btn ghost" data-act="lib-disk" data-v="choose-main">Change…</button><button type="button" class="btn ghost" data-act="lib-disk" data-v="inside">Keep inside Anvil</button>` : '<button type="button" class="btn" data-act="lib-disk" data-v="choose-main">Keep it in a folder…</button>')}
    ${extra}
    ${row('Extra folders', 'Show the chassis and parts in another folder too, such as a club\'s shared folder.', '<button type="button" class="btn ghost" data-act="lib-disk" data-v="choose-extra">Add a folder…</button>')}
    </div>
    ${diskState.error ? `<p class="ss-note warn">${esc(diskState.error)}</p>` : ''}
    ${diskState.unreadable.length ? `<p class="ss-note warn">Not chassis files Anvil can read: ${diskState.unreadable.map(esc).join(', ')}.</p>` : ''}
    <p class="ss-note">In a folder, each chassis is its own .anvilchassis file and each part its own STL, in sub-folders like the library's folders. Back it up, sync it with Dropbox or OneDrive, or put files in by hand: Anvil reads the folders again whenever you come back to it.</p>`;
}
// Settings → Engine: the native geometry engine (Anvil 2.0) and whether it runs.
const engineSettings = document.createElement('section');
engineSettings.className = 'update-card ss-section';
function renderEngineSettings() {
  const show = (what: string, desc: string) =>
    (engineSettings.innerHTML = `<h2>Engine</h2><div class="ss-sheet"><div class="ss-row"><div class="ss-t"><b>${what}</b><span class="ss-desc">${desc}</span></div></div></div>`);
  show('Checking…', '');
  call('engineInfo').then(
    (e) =>
      e.running
        ? show(`Anvil engine ${esc(e.version)}`, `Manifold ${esc(e.manifold)} · ${e.cores} cores · ${(e.peakMemory / 2 ** 20).toFixed(0)} MB used at most`)
        : show('Not running', esc(e.why)),
    (err: Error) => show('Not running', esc(err.message)),
  );
}

// Back in Anvil: the library folders may have changed meanwhile.
let lastLook = 0;
window.addEventListener('focus', () => {
  if (!libraryOnDisk || !libraryFolders() || Date.now() - lastLook < 3000) return;
  lastLook = Date.now();
  syncLibrary().then(async (changed) => {
    if (!changed) return;
    readLibrary(await library());
    renderPanel();
  });
});

const updatesHolder = document.createElement('div');
updatesHolder.className = 'st-updates';
(globalThis as { UpdateUI?: UpdateUIApi }).UpdateUI?.start({
  settings: updatesHolder,
  say: (message, bad) => toast(message, bad ? 'bad' : ''),
  appName: 'Anvil',
  keeps: 'your projects, library and settings stay where they are',
});

// ------------------------------------------------------------ start

// Anvil 2.0 runs as a desktop app only (Windows, macOS, Linux): its geometry is a
// native program the app starts. Opened anywhere else, the page says so and stops.
if (!(globalThis as { slotforgeDesktop?: DesktopBridge }).slotforgeDesktop) {
  document.body.innerHTML = `<div style="max-width:520px;margin:18vh auto;padding:0 24px;font:15px/1.5 system-ui,sans-serif;color:#d6dae0">
    <h1 style="font-size:22px;margin:0 0 12px">SlotForge Anvil runs as a desktop app</h1>
    <p>Anvil's geometry engine is a program on your computer, so Anvil no longer runs in a web browser. Download Anvil for Windows, macOS or Linux and open it from there.</p></div>`;
} else {
  renderAll();
  showHome();
}
