// The 3D view: the car, the original for comparison, the section cut,
// measuring and picking. Z is up; the car stands on Z = 0 with its front at low X.
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { TransformControls } from 'three/addons/controls/TransformControls.js';
import { Line2 } from 'three/addons/lines/Line2.js';
import { LineGeometry } from 'three/addons/lines/LineGeometry.js';
import { LineMaterial } from 'three/addons/lines/LineMaterial.js';
import { toCreasedNormals } from 'three/addons/utils/BufferGeometryUtils.js';
import { acceleratedRaycast, computeBoundsTree, disposeBoundsTree } from 'three-mesh-bvh';
import type { MeshBVH } from 'three-mesh-bvh';
import { guideZone } from './geometry/clearance.ts';
import type { ClearanceChassis } from './geometry/clearance.ts';
import { hiddenAlong } from './geometry/drawnarea.ts';
import { mirrorTwins } from './geometry/mirrormap.ts';
import type { Opening } from './geometry/repair.ts';
import type { Mesh, Vec2, Vec3 } from './geometry/types.ts';

/** An axis of the car frame. */
export type Axis = 'x' | 'y' | 'z';
/** What the model to show carries: the mesh, and the original to compare with. */
export interface ViewModel extends Mesh {
  original?: Mesh | null;
}
/** A point picked on the car: where, which face, and that face's facing. */
export interface PickHit {
  point: THREE.Vector3;
  face: number;
  normal: THREE.Vector3;
}
/** The wall behind a picked point: how thick, and where the inner surface is. */
export interface Thickness {
  distance: number;
  end: THREE.Vector3;
}
/** The section cut: along which axis, where, and which side stays. */
export interface SectionCut {
  axis: Axis;
  at: number;
  flip?: boolean;
  /** The cut in grey, as part of a picture, instead of the red of the section tool. */
  plain?: boolean;
  /** The cut wall in one light colour, as a drawing shows it (the Lamps panel). */
  white?: boolean;
}
/** The colour scale of wall thickness. */
export interface HeatScale {
  min: number;
  mid: number;
  max: number;
}
/** A tilted plane guide: the tilt in degrees, the axis it leans along, and where it turns. */
export interface GuideTilt {
  tilt: number;
  lean: Axis;
  pivot: number;
}
/** A piece about to be added (glue tabs), as plain arrays. */
export interface PieceMesh {
  positions: ArrayLike<number>;
  indices: number[];
  /** Its colour and how solid it shows (amber, 0.85 to start). */
  color?: number;
  opacity?: number;
}
/** One cutting plane of Cut off. */
export interface CutterPlane {
  at: Vec3;
  normal: Vec3;
  up?: Vec3 | null;
  w: number;
  h: number;
}
/** The cutting planes and which one has handles. */
export interface CutterState {
  cuts: CutterPlane[];
  active: number;
  mirror?: boolean;
  mode?: 'translate' | 'rotate' | 'scale';
}
/** One window's glass as shown on the car (showPanes). */
export interface PaneItem {
  key: string;
  side?: string;
  mesh?: { v: number[]; t: number[] } | null;
  /** Closed lines round it. */
  lines?: Vec3[][];
  /** The lines are stretches, not closed. */
  open?: boolean;
  /** How wide the lines are drawn (px); 2 when not given. */
  wide?: number;
  color: number;
  opacity: number;
  /** The outline's colour, when it is another. */
  line?: number;
  dashed?: boolean;
  /** Over the other glass (a strip). */
  above?: boolean;
  /** Not hidden by what sticks out of the body there. */
  front?: boolean;
}
/** A piece of the Glass panel in the view (setGlass). */
export interface GlassItem {
  key: string;
  mesh: Mesh;
  color: number;
  /** Below 1: seen through, and only its nearest face is drawn. */
  opacity: number;
  /** The windows it is glass of, to click on; none: it cannot be clicked. */
  pick?: boolean;
  /** Cut open where the body is. */
  cut?: boolean;
  /** Hidden by nothing (a buck inside the body). */
  front?: boolean;
  /** Moved: 3 × 4 by rows. */
  pose?: number[];
  /** With cut: the colour of its cut face. */
  face?: number;
}
/** One half of a view that shows the car twice (setSplit): the middle, the way it is looked at from, and half of what shows from top to bottom (mm). */
export interface HalfView {
  to: Vec3;
  eye: Vec3;
  half: number;
}
/** A line of the line tool, with its handles. */
export interface CurveItem {
  points: Vec3[];
  color: number;
  closed?: boolean;
  active?: boolean;
  handles?: Vec3[];
  first?: boolean;
}
/** Where a point is on screen, in page pixels, and whether it is behind the camera. */
export interface ScreenPoint {
  x: number;
  y: number;
  behind: boolean;
}
interface Label {
  el: HTMLDivElement;
  point: THREE.Vector3;
}
// An object in the scene whose geometry and material may be freed.
type Disposable = THREE.Object3D & { geometry?: THREE.BufferGeometry; material?: THREE.Material };

THREE.BufferGeometry.prototype.computeBoundsTree = computeBoundsTree;
THREE.BufferGeometry.prototype.disposeBoundsTree = disposeBoundsTree;
THREE.Mesh.prototype.raycast = acceleratedRaycast;

const css = (name: string, fallback: string) =>
  getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback;

// The camera's up stays Z, so turning the view always feels the same.
// Top and under lean a hair off vertical to keep the front on the left.
/** A blueprint to show: its picture and how it sits (see Blueprint in project.ts). */
export interface BlueprintShow {
  view: 'side' | 'top' | 'front' | 'rear';
  bytes: ArrayBuffer;
  type: string;
  size: number;
  dx: number;
  dy: number;
  opacity: number;
  flip: boolean;
  over?: boolean;
  /** Show the body only as its outline in this view, over the picture. */
  outline?: boolean;
}

const VIEWS: Record<string, Vec3> = {
  side: [0, -1, 0],
  top: [0, -1e-4, 1],
  front: [-1, 0, 0],
  rear: [1, 0, 0],
  under: [0, -1e-4, -1],
  '3d': [-0.9, -1.25, 0.75],
};

export class Viewport {
  declare host: HTMLElement;
  declare renderer: THREE.WebGLRenderer;
  declare canvas: HTMLCanvasElement;
  declare scene: THREE.Scene;
  declare perspective: THREE.PerspectiveCamera;
  declare ortho: THREE.OrthographicCamera;
  declare camera: THREE.PerspectiveCamera | THREE.OrthographicCamera;
  declare controls: OrbitControls;
  declare orbitButton: 'left' | 'right';
  declare orthoHalf: number;
  declare key: THREE.DirectionalLight;
  declare clip: THREE.Plane;
  declare clipping: THREE.Plane[];
  declare groundGroup: THREE.Group;
  declare overlay: THREE.Group;
  declare ray: THREE.Raycaster;
  declare labels: Label[];
  declare size: number;
  declare needsRender: boolean;
  declare box: THREE.Box3 | null;
  declare indices: Uint32Array;
  declare positions: Float32Array;
  declare faceCount: number;
  declare base: Float32Array | null;
  declare lastMask: ArrayLike<number | boolean> | null;
  declare lastSel: number[];
  declare geometry: THREE.BufferGeometry | null;
  declare bodyMaterial: THREE.MeshStandardMaterial;
  declare insideMaterial: THREE.MeshStandardMaterial;
  declare body: THREE.Mesh | null;
  declare inside: THREE.Mesh | null;
  declare centres: Float32Array;
  declare normals: Float32Array;
  declare mirrorMap: ((face: number) => number) | null;
  private turnedBody: boolean | null = null;
  declare original: THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial> | null;
  declare showOriginal: boolean;
  declare showCentre: boolean;
  declare centreLine: THREE.Line;
  declare guide: THREE.Mesh | null;
  declare pieceGroup: THREE.Group;
  declare cutterChange: ((cut: CutterPlane) => void) | undefined;
  declare cutterMoved: ((cut: CutterPlane) => void) | undefined;
  declare cutterDragging: boolean;
  declare cutters: THREE.Group;
  declare transform: TransformControls;
  declare ghost: THREE.Group | null;
  declare loopGroup: THREE.Group | null;
  declare curveGroup: THREE.Group | null;
  declare extras: THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial> | null;
  declare hollowGroup: THREE.Group | null;
  declare ring: THREE.Mesh;
  /** The windows' glass and outlines (the Windows panel). */
  private panes: THREE.Group | null = null;
  /** Only the glass and its bucks show, not the car. */
  private glassAlone = false;
  /** The glass, its bucks and templates (the Glass panel). */
  private glassGroup: THREE.Group | null = null;
  /** Called after each time the view is drawn: for what is laid over it. */
  readonly onDrawn: (() => void)[] = [];

  constructor(host: HTMLElement) {
    this.host = host;
    this.renderer = new THREE.WebGLRenderer({ antialias: true });
    this.renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    this.renderer.localClippingEnabled = true;
    host.prepend(this.renderer.domElement);
    this.canvas = this.renderer.domElement;

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(css('--canvas', '#191d23'));
    this.perspective = new THREE.PerspectiveCamera(30, 1, 0.5, 20000);
    this.ortho = new THREE.OrthographicCamera(-1, 1, 1, -1, -20000, 20000);
    for (const c of [this.perspective, this.ortho]) c.up.set(0, 0, 1);
    this.camera = this.ortho;
    this.makeControls();

    this.scene.add(new THREE.HemisphereLight(0xffffff, 0x30343a, 1.6));
    this.key = new THREE.DirectionalLight(0xffffff, 1.6);
    this.scene.add(this.key);

    this.clip = new THREE.Plane(new THREE.Vector3(0, -1, 0), 0);
    this.clipping = [];
    this.groundGroup = new THREE.Group();
    this.scene.add(this.groundGroup);
    this.overlay = new THREE.Group();
    this.scene.add(this.overlay);

    this.ray = new THREE.Raycaster();
    this.ray.firstHitOnly = true;
    this.labels = [];
    this.size = 200;
    this.needsRender = true;

    new ResizeObserver(() => this.resize()).observe(host);
    this.resize();
    const loop = () => {
      requestAnimationFrame(loop);
      if (!this.needsRender) return;
      this.needsRender = false;
      this.key.position.copy(this.camera.position).add(new THREE.Vector3(0, 0, this.size));
      this.showBlueprints();
      if (this.halves) this.drawHalves();
      else this.renderer.render(this.scene, this.camera);
      for (const l of this.labels) this.placeLabel(l);
      for (const f of this.onDrawn) f();
    };
    loop();
  }

  render() {
    this.needsRender = true;
  }

  // ------------------------------------------------------------ the car twice, side by side

  // One scene, two cameras. The mouse turns, moves and zooms the half it is over.
  private halves: { cam: THREE.OrthographicCamera; to: THREE.Vector3; half: number }[] | null = null;
  private inHalf = 0;
  /** Show two sides of the car next to each other; null: one view again, as it stood. */
  setSplit(views: [HalfView, HalfView] | null) {
    if (!views && !this.halves) return;
    const first = !this.halves;
    this.halves = views && views.map((v) => {
      const cam = new THREE.OrthographicCamera(-1, 1, 1, -1, -20000, 20000), to = new THREE.Vector3(...v.to);
      cam.up.set(0, 0, 1);
      cam.position.copy(to).addScaledVector(new THREE.Vector3(...v.eye).normalize(), this.size * 4);
      cam.lookAt(to);
      cam.updateMatrixWorld();
      return { cam, to, half: v.half };
    });
    if (this.halves) {
      this.fitHalves();
      this.inHalf = 0;
      if (first) this.halvesFrom = this.controls.target;
      if (first) for (const e of ['pointermove', 'pointerdown', 'wheel'] as const) this.canvas.addEventListener(e, this.overHalf, { capture: true, passive: true });
      this.controls.zoomToCursor = false;
      this.controls.object = this.halves[0]!.cam;
      this.controls.target = this.halves[0]!.to;
      this.controls.update();
    } else {
      for (const e of ['pointermove', 'pointerdown', 'wheel'] as const) this.canvas.removeEventListener(e, this.overHalf, { capture: true });
      if (this.halvesFrom) this.controls.target = this.halvesFrom;
      this.halvesFrom = null;
      this.makeControls();
    }
    this.render();
  }
  get split() {
    return !!this.halves;
  }
  private halvesFrom: THREE.Vector3 | null = null;
  private halfAt(clientX: number): number {
    const r = this.canvas.getBoundingClientRect();
    return this.halves && clientX - r.left > r.width / 2 ? 1 : 0;
  }
  private readonly overHalf = (e: PointerEvent | WheelEvent) => {
    if (!this.halves || (e.type === 'pointermove' && e.buttons)) return;
    const k = this.halfAt(e.clientX);
    if (k === this.inHalf) return;
    this.inHalf = k;
    this.controls.object = this.halves[k]!.cam;
    this.controls.target = this.halves[k]!.to;
    this.controls.update();
  };
  private fitHalves() {
    const w = (this.host.clientWidth || 2) / 2, h = this.host.clientHeight || 1;
    for (const { cam, half } of this.halves ?? []) {
      cam.left = (-half * w) / h;
      cam.right = (half * w) / h;
      cam.top = half;
      cam.bottom = -half;
      cam.updateProjectionMatrix();
    }
  }
  private drawHalves() {
    const w = this.host.clientWidth || 2, h = this.host.clientHeight || 1, half = Math.round(w / 2);
    this.renderer.setScissorTest(true);
    this.halves!.forEach(({ cam }, k) => {
      const x = k ? half : 0, wide = k ? w - half : half;
      this.renderer.setViewport(x, 0, wide, h);
      this.renderer.setScissor(x, 0, wide, h);
      this.key.position.copy(cam.position).add(new THREE.Vector3(0, 0, this.size));
      this.renderer.render(this.scene, cam);
    });
    this.renderer.setScissorTest(false);
    this.renderer.setViewport(0, 0, w, h);
  }
  /** The camera under a spot of the screen, and where in its own picture that spot is. */
  private lookFrom(event: { clientX: number; clientY: number }): { cam: THREE.Camera; at: THREE.Vector2 } {
    const r = this.canvas.getBoundingClientRect(), y = -((event.clientY - r.top) / r.height) * 2 + 1, x = (event.clientX - r.left) / r.width;
    if (!this.halves) return { cam: this.camera, at: new THREE.Vector2(x * 2 - 1, y) };
    const k = this.halfAt(event.clientX);
    return { cam: this.halves[k]!.cam, at: new THREE.Vector2((x * 2 - k) * 2 - 1, y) };
  }

  // ------------------------------------------------------------ blueprints

  // A picture of the real car behind the body, for each view it was given
  // for, sized to the body. Each shows only while the view looks its way.
  private blueprintGroup = new THREE.Group();
  private blueprintTextures = new Map<ArrayBuffer, { url: string; tex: THREE.Texture; aspect: number }>();
  private blueprintList: BlueprintShow[] = [];
  setBlueprints(list: BlueprintShow[]) {
    if (!this.blueprintGroup.parent) this.scene.add(this.blueprintGroup);
    this.blueprintList = list;
    // Pictures no longer used are let go.
    for (const [bytes, t] of this.blueprintTextures)
      if (!list.some((b) => b.bytes === bytes)) {
        t.tex.dispose();
        URL.revokeObjectURL(t.url);
        this.blueprintTextures.delete(bytes);
      }
    this.placeBlueprints();
  }
  private placeBlueprints() {
    for (const m of [...this.blueprintGroup.children] as THREE.Mesh[]) {
      this.blueprintGroup.remove(m);
      m.geometry.dispose();
      (m.material as THREE.Material).dispose();
    }
    if (!this.box) return;
    const box = this.box,
      size = box.getSize(new THREE.Vector3()),
      c = box.getCenter(new THREE.Vector3());
    for (const b of this.blueprintList) {
      let t = this.blueprintTextures.get(b.bytes);
      if (!t) {
        const url = URL.createObjectURL(new Blob([b.bytes], { type: b.type }));
        const entry = { url, tex: null as unknown as THREE.Texture, aspect: 1 };
        entry.tex = new THREE.TextureLoader().load(url, (tex) => {
          const img = tex.image as { width: number; height: number };
          entry.aspect = img.height / img.width || 1;
          this.placeBlueprints();
          this.render();
        });
        entry.tex.colorSpace = THREE.SRGBColorSpace;
        this.blueprintTextures.set(b.bytes, entry);
        t = entry;
      }
      // Across the screen in this view (as view() turns the camera), up, and towards the camera.
      const eye = new THREE.Vector3(...VIEWS[b.view]).normalize();
      const right = new THREE.Vector3().crossVectors(new THREE.Vector3(0, 0, 1), eye).normalize();
      const up = new THREE.Vector3().crossVectors(eye, right).normalize();
      const across = Math.abs(right.x) * size.x + Math.abs(right.y) * size.y + Math.abs(right.z) * size.z;
      const depth = Math.abs(eye.x) * size.x + Math.abs(eye.y) * size.y + Math.abs(eye.z) * size.z;
      const w = across * b.size,
        h = w * t.aspect;
      const geo = new THREE.PlaneGeometry(w, h);
      const mat = new THREE.MeshBasicMaterial({ map: t.tex, transparent: true, opacity: b.opacity, depthWrite: false, depthTest: !b.over, side: THREE.DoubleSide, toneMapped: false });
      const mesh = new THREE.Mesh(geo, mat);
      mesh.matrixAutoUpdate = false;
      const flipX = right.clone().multiplyScalar(b.flip ? -1 : 1);
      // Behind the body, a little past its far side.
      const at = c.clone().addScaledVector(eye, -(depth / 2 + this.size * 0.02)).addScaledVector(right, b.dx).addScaledVector(up, b.dy);
      mesh.matrix.makeBasis(flipX, up, eye.clone().multiplyScalar(b.flip ? -1 : 1)).setPosition(at);
      mesh.userData.view = eye;
      mesh.userData.name = b.view;
      mesh.userData.outline = !!b.outline;
      // Over the body: drawn last, through it; behind: drawn first.
      mesh.renderOrder = b.over ? 10 : -1;
      mesh.raycast = () => {};
      this.blueprintGroup.add(mesh);
    }
    this.render();
  }
  /** Where a click lands on the plane through the body's middle, square to a named view (Side, Top, Front, Rear), whichever way the camera has turned. */
  onAxisPlane(event: { clientX: number; clientY: number }, view: string): Vec3 | null {
    if (!this.box || !VIEWS[view]) return null;
    const r = this.canvas.getBoundingClientRect();
    const ndc = new THREE.Vector2(((event.clientX - r.left) / r.width) * 2 - 1, -((event.clientY - r.top) / r.height) * 2 + 1);
    this.ray.setFromCamera(ndc, this.camera);
    const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(new THREE.Vector3(...VIEWS[view]).normalize(), this.box.getCenter(new THREE.Vector3()));
    const q = this.ray.ray.intersectPlane(plane, new THREE.Vector3());
    return q ? (q.toArray() as Vec3) : null;
  }
  /** Where a click lands on a view's picture: across and up from the body's middle, in mm (as the view shows them). */
  onBlueprint(event: { clientX: number; clientY: number }, view: BlueprintShow['view']): { across: number; up: number } | null {
    if (!this.box) return null;
    const r = this.canvas.getBoundingClientRect();
    const ndc = new THREE.Vector2(((event.clientX - r.left) / r.width) * 2 - 1, -((event.clientY - r.top) / r.height) * 2 + 1);
    this.ray.setFromCamera(ndc, this.camera);
    const c = this.box.getCenter(new THREE.Vector3());
    const eye = new THREE.Vector3(...VIEWS[view]).normalize();
    const right = new THREE.Vector3().crossVectors(new THREE.Vector3(0, 0, 1), eye).normalize();
    const up = new THREE.Vector3().crossVectors(eye, right).normalize();
    const q = this.ray.ray.intersectPlane(new THREE.Plane().setFromNormalAndCoplanarPoint(eye, c), new THREE.Vector3());
    if (!q) return null;
    q.sub(c);
    return { across: q.dot(right), up: q.dot(up) };
  }

  private showBlueprints() {
    const look = new THREE.Vector3();
    this.camera.getWorldDirection(look);
    let outline: BlueprintShow['view'] | null = null;
    for (const m of this.blueprintGroup.children) {
      m.visible = -look.dot(m.userData.view as THREE.Vector3) > 0.97;
      if (m.visible && m.userData.outline) outline = m.userData.name;
    }
    // Outline only: the body hidden, its outline as seen from this view drawn instead.
    if (outline && this.outlineFor !== outline) this.buildOutline(outline);
    if (this.outlineLines) this.outlineLines.visible = !!outline;
    if (this.body) this.body.visible = !outline && !this.glassAlone;
    if (this.inside) this.inside.visible = !outline && !this.glassAlone;
  }
  private outlineFor: string | null = null;
  private outlineLines: THREE.LineSegments | null = null;
  // The body's outline from one view: edges between a triangle facing the
  // view and one facing away, and open edges.
  private buildOutline(view: BlueprintShow['view']) {
    if (this.outlineLines) {
      this.scene.remove(this.outlineLines);
      this.outlineLines.geometry.dispose();
      (this.outlineLines.material as THREE.Material).dispose();
      this.outlineLines = null;
    }
    this.outlineFor = view;
    if (!this.indices) return;
    const eye = new THREE.Vector3(...VIEWS[view]).normalize();
    const I = this.indices, P = this.positions, N = this.normals, F = I.length / 3, V = P.length / 3;
    const facing = (f: number) => N[f * 3] * eye.x + N[f * 3 + 1] * eye.y + N[f * 3 + 2] * eye.z > 0;
    const edges = new Map<number, number>();
    const out: number[] = [];
    const push = (a: number, b: number) => out.push(P[a * 3], P[a * 3 + 1], P[a * 3 + 2], P[b * 3], P[b * 3 + 1], P[b * 3 + 2]);
    for (let f = 0; f < F; f++)
      for (let k = 0; k < 3; k++) {
        const a = I[f * 3 + k], b = I[f * 3 + ((k + 1) % 3)];
        const key = a < b ? a * V + b : b * V + a;
        const g = edges.get(key);
        if (g === undefined) edges.set(key, f);
        else {
          if (facing(f) !== facing(g)) push(a, b);
          edges.delete(key);
        }
      }
    for (const [key, f] of edges) if (facing(f)) push(Math.floor(key / V), key % V);
    // Only the outer outline: an edge with empty space right beside it, as
    // seen from this view (fold edges inside the car's shape are left out).
    const kept: number[] = [];
    if (this.body) {
      const ray = new THREE.Raycaster();
      (ray as THREE.Raycaster & { firstHitOnly?: boolean }).firstHitOnly = true;
      const eps = this.size * 0.003, far = this.size * 4;
      const empty = (q: THREE.Vector3) => {
        ray.set(q.clone().addScaledVector(eye, far), eye.clone().negate());
        return !this.bothSides(() => ray.intersectObject(this.body!, false)).length;
      };
      const a = new THREE.Vector3(), b = new THREE.Vector3(), m = new THREE.Vector3(), side = new THREE.Vector3();
      for (let i = 0; i < out.length; i += 6) {
        a.set(out[i], out[i + 1], out[i + 2]);
        b.set(out[i + 3], out[i + 4], out[i + 5]);
        m.addVectors(a, b).multiplyScalar(0.5);
        side.subVectors(b, a).cross(eye);
        if (side.lengthSq() < 1e-18) continue;
        side.normalize().multiplyScalar(eps);
        if (empty(m.clone().add(side)) || empty(m.clone().sub(side))) kept.push(...out.slice(i, i + 6));
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(this.body ? kept : out, 3));
    this.outlineLines = new THREE.LineSegments(geo, new THREE.LineBasicMaterial({ color: 0xe5484d, depthTest: false, transparent: true }));
    this.outlineLines.renderOrder = 20;
    this.outlineLines.raycast = () => {};
    this.scene.add(this.outlineLines);
  }

  // Edges to point out (Round an edge: the sharp ones), as lines on the body:
  // pairs of corners, x y z x y z. Hidden behind the body where it is in front.
  private markedEdges: THREE.LineSegments | null = null;
  markEdges(segs: Float32Array | null, color = 0xf59e0b) {
    if (this.markedEdges) {
      this.scene.remove(this.markedEdges);
      this.markedEdges.geometry.dispose();
      (this.markedEdges.material as THREE.Material).dispose();
      this.markedEdges = null;
    }
    if (!segs?.length) return;
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(segs, 3));
    const mat = new THREE.LineBasicMaterial({ color, polygonOffset: true });
    // Drawn a hair in front of the surface, so lines on it are not hidden by it.
    mat.onBeforeCompile = (sh) => {
      sh.vertexShader = sh.vertexShader.replace('#include <project_vertex>', '#include <project_vertex>\n  gl_Position.z -= 0.0005 * gl_Position.w;');
    };
    this.markedEdges = new THREE.LineSegments(geo, mat);
    this.markedEdges.renderOrder = 12;
    this.markedEdges.raycast = () => {};
    this.scene.add(this.markedEdges);
  }

  // The theme changed: the 3D view takes the canvas colour its box shows.
  retheme() {
    const c = getComputedStyle(this.host).backgroundColor;
    if (c && c !== 'rgba(0, 0, 0, 0)') this.scene.background = new THREE.Color(c);
    if (this.box) this.drawGround();
    this.render();
  }

  makeControls() {
    const target = this.controls?.target.clone();
    this.controls?.dispose();
    this.controls = new OrbitControls(this.camera, this.canvas);
    this.controls.enableDamping = false;
    this.controls.zoomToCursor = true;
    if (target) this.controls.target.copy(target);
    this.controls.addEventListener('change', () => this.render());
    this.setOrbitButton(this.orbitButton ?? 'left');
    if (this.transform) this.transform.camera = this.camera;
  }

  // Which mouse button turns the view: left in look mode, right while a tool uses the left.
  setOrbitButton(which: 'left' | 'right') {
    this.orbitButton = which;
    const M = THREE.MOUSE;
    this.controls.mouseButtons =
      which === 'left'
        ? { LEFT: M.ROTATE, MIDDLE: M.PAN, RIGHT: M.PAN }
        : { LEFT: null, MIDDLE: M.PAN, RIGHT: M.ROTATE };
  }

  resize() {
    const w = this.host.clientWidth || 1,
      h = this.host.clientHeight || 1;
    this.renderer.setSize(w, h, false);
    this.canvas.style.width = '100%';
    this.canvas.style.height = '100%';
    this.perspective.aspect = w / h;
    this.perspective.updateProjectionMatrix();
    this.fitOrtho();
    this.fitHalves();
    this.render();
  }

  fitOrtho() {
    const w = this.host.clientWidth || 1,
      h = this.host.clientHeight || 1;
    const half = this.orthoHalf ?? 100;
    this.ortho.left = (-half * w) / h;
    this.ortho.right = (half * w) / h;
    this.ortho.top = half;
    this.ortho.bottom = -half;
    this.ortho.updateProjectionMatrix();
  }

  setPerspective(on: boolean) {
    this.setSplit(null);
    const from = this.camera,
      to = on ? this.perspective : this.ortho;
    if (from === to) return;
    const target = this.controls.target.clone();
    const dir = from.position.clone().sub(target).normalize();
    if (on) {
      // Same framing: distance that shows the ortho height.
      const visible = (this.ortho.top - this.ortho.bottom) / this.ortho.zoom;
      const dist = visible / 2 / Math.tan(THREE.MathUtils.degToRad(this.perspective.fov / 2));
      to.position.copy(target).addScaledVector(dir, dist);
    } else {
      const dist = from.position.distanceTo(target);
      this.orthoHalf = dist * Math.tan(THREE.MathUtils.degToRad(this.perspective.fov / 2));
      this.ortho.zoom = 1;
      this.fitOrtho();
      to.position.copy(target).addScaledVector(dir, this.size * 4);
    }
    to.up.copy(from.up);
    this.camera = to;
    this.makeControls();
    this.controls.target.copy(target);
    this.controls.update();
    this.render();
  }

  /** Bring one place on the body to the middle, close enough to see `across` mm of it, from the side it is on. */
  lookAtSpot(at: [number, number, number], across: number) {
    if (!this.box) return;
    const to = new THREE.Vector3(...at), centre = this.box.getCenter(new THREE.Vector3());
    const eye = to.clone().sub(centre);
    eye.x *= 0.5; // (a long car: more from the side than along it)
    if (eye.lengthSq() < 1e-6) eye.set(0, 0, 1);
    eye.normalize();
    if (Math.abs(eye.z) > 0.98) eye.x -= 0.2;
    this.camera.up.set(0, 0, 1);
    const half = Math.max(across * 1.5, this.size * 0.08);
    this.orthoHalf = half;
    this.ortho.zoom = 1;
    this.fitOrtho();
    this.camera.position.copy(to).addScaledVector(eye.normalize(), this.camera === this.ortho ? this.size * 4 : half / Math.tan(THREE.MathUtils.degToRad(this.perspective.fov / 2)));
    this.camera.lookAt(to);
    this.makeControls();
    this.controls.target.copy(to);
    this.controls.update();
    this.render();
  }

  view(name: string) {
    const v = VIEWS[name];
    if (!v || !this.box) return;
    this.setSplit(null);
    const center = this.box.getCenter(new THREE.Vector3());
    const size = this.box.getSize(new THREE.Vector3());
    const eye = new THREE.Vector3(...v).normalize();
    this.camera.up.set(0, 0, 1);
    // Frame the car: extent across the screen for this direction.
    const right = new THREE.Vector3().crossVectors(this.camera.up, eye).normalize();
    const up = new THREE.Vector3().crossVectors(eye, right).normalize();
    const extent = (axis: THREE.Vector3) =>
      Math.abs(axis.x) * size.x + Math.abs(axis.y) * size.y + Math.abs(axis.z) * size.z;
    const w = this.host.clientWidth || 1,
      h = this.host.clientHeight || 1;
    const half = Math.max(extent(up) / 2, (extent(right) / 2) * (h / w)) * 1.18;
    this.orthoHalf = half;
    this.ortho.zoom = 1;
    this.fitOrtho();
    const dist = half / Math.tan(THREE.MathUtils.degToRad(this.perspective.fov / 2));
    this.camera.position.copy(center).addScaledVector(eye, this.camera === this.ortho ? this.size * 4 : dist);
    this.camera.lookAt(center);
    this.makeControls();
    this.controls.target.copy(center);
    this.controls.update();
    this.render();
  }

  // ------------------------------------------------------------ the car

  setModel(result: ViewModel) {
    const { positions, indices } = result;
    this.disposeModel();
    this.indices = indices;
    this.positions = positions;
    this.faceCount = indices.length / 3;

    const indexed = new THREE.BufferGeometry();
    indexed.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    indexed.setIndex(new THREE.BufferAttribute(indices, 1));
    // Smooth where the surface is smooth, sharp at panel edges. Face i of the
    // result is still face i of the model.
    const geo = toCreasedNormals(indexed, THREE.MathUtils.degToRad(32));
    indexed.dispose();
    this.base = null;
    this.lastMask = null;
    const colors = new Float32Array(geo.attributes.position.count * 3).fill(1);
    geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    // indirect: keep the triangle order, so BVH face numbers are model face numbers.
    geo.computeBoundsTree({ indirect: true });
    this.geometry = geo;

    this.bodyMaterial = new THREE.MeshStandardMaterial({
      color: 0xc9ced6,
      roughness: 0.55,
      metalness: 0.05,
      vertexColors: true,
      side: THREE.FrontSide,
      clippingPlanes: this.clipping,
      polygonOffset: true,
      polygonOffsetFactor: 1,
      polygonOffsetUnits: 1,
    });
    this.insideMaterial = new THREE.MeshStandardMaterial({
      color: 0x5d6570,
      roughness: 0.8,
      side: THREE.BackSide,
      clippingPlanes: this.clipping,
    });
    this.body = new THREE.Mesh(geo, this.bodyMaterial);
    this.inside = new THREE.Mesh(geo, this.insideMaterial);
    this.inside.raycast = () => {};
    this.scene.add(this.body, this.inside);

    // Per-face centres and normals, for lasso and mirrored selection.
    const n = this.faceCount;
    this.centres = new Float32Array(n * 3);
    this.normals = new Float32Array(n * 3);
    for (let f = 0; f < n; f++) {
      const a = indices[f * 3] * 3, b = indices[f * 3 + 1] * 3, c = indices[f * 3 + 2] * 3;
      for (let k = 0; k < 3; k++)
        this.centres[f * 3 + k] = (positions[a + k] + positions[b + k] + positions[c + k]) / 3;
      const ux = positions[b] - positions[a], uy = positions[b + 1] - positions[a + 1], uz = positions[b + 2] - positions[a + 2];
      const vx = positions[c] - positions[a], vy = positions[c + 1] - positions[a + 1], vz = positions[c + 2] - positions[a + 2];
      const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
      const l = Math.hypot(nx, ny, nz) || 1;
      this.normals[f * 3] = nx / l;
      this.normals[f * 3 + 1] = ny / l;
      this.normals[f * 3 + 2] = nz / l;
    }
    this.mirrorMap = null;
    this.turnedBody = null;

    const first = !this.box;
    this.box = new THREE.Box3().setFromBufferAttribute(geo.attributes.position as THREE.BufferAttribute);
    this.outlineFor = null;
    if (this.blueprintList.length) this.placeBlueprints();
    this.size = Math.max(1, this.box.getSize(new THREE.Vector3()).length());
    this.drawGround();
    if (result.original) this.setOriginal(result.original);
    if (first) this.view('3d');
    this.render();
  }

  // A small picture of the body for Home: from the front corner, on a clear
  // background, without the ground, guides or anything else in the view.
  // Drawn off screen, so the view itself does not change. Returns a data URL.
  thumbnail(w = 360, h = 220): string | null {
    if (!this.body || !this.box) return null;
    const center = this.box.getCenter(new THREE.Vector3());
    const size = this.box.getSize(new THREE.Vector3());
    const cam = new THREE.PerspectiveCamera(24, w / h, 0.5, 20000);
    cam.up.set(0, 0, 1);
    const eye = new THREE.Vector3(-1.1, -1.35, 0.62).normalize();
    const radius = size.length() / 2;
    const dist = (radius / Math.sin(THREE.MathUtils.degToRad(cam.fov / 2))) * 0.82;
    cam.position.copy(center).addScaledVector(eye, dist);
    cam.lookAt(center);
    const target = new THREE.WebGLRenderTarget(w * 2, h * 2, { samples: 4, type: THREE.FloatType });
    const hidden = this.scene.children.filter((o) => o.visible && o !== this.body && o !== this.inside && !(o as THREE.Object3D & { isLight?: boolean }).isLight);
    for (const o of hidden) o.visible = false;
    const background = this.scene.background;
    const keyAt = this.key.position.clone();
    const colors = this.geometry!.attributes.color as THREE.BufferAttribute;
    const painted = colors.array.slice();
    colors.array.fill(1);
    colors.needsUpdate = true;
    this.scene.background = null;
    this.key.position.copy(cam.position).add(new THREE.Vector3(0, 0, this.size));
    const clear = this.renderer.getClearAlpha();
    this.renderer.setClearAlpha(0);
    this.renderer.setRenderTarget(target);
    this.renderer.clear();
    this.renderer.render(this.scene, cam);
    const lin = new Float32Array(w * 2 * h * 2 * 4);
    this.renderer.readRenderTargetPixels(target, 0, 0, w * 2, h * 2, lin);
    // A render target holds linear light: back to screen colours, and not premultiplied.
    const px = new Uint8ClampedArray(lin.length);
    const srgb = (l: number) => 255 * (l <= 0.0031308 ? 12.92 * l : 1.055 * Math.pow(l, 1 / 2.4) - 0.055);
    for (let i = 0; i < lin.length; i += 4) {
      const a = Math.min(1, lin[i + 3]);
      if (a <= 0) continue;
      for (let k = 0; k < 3; k++) px[i + k] = srgb(Math.max(0, lin[i + k] / a));
      px[i + 3] = a * 255;
    }
    this.renderer.setRenderTarget(null);
    this.renderer.setClearAlpha(clear);
    target.dispose();
    this.scene.background = background;
    this.key.position.copy(keyAt);
    colors.array.set(painted);
    colors.needsUpdate = true;
    for (const o of hidden) o.visible = true;
    this.render();
    // Upside down from WebGL; halve it for smooth edges.
    const big = document.createElement('canvas');
    big.width = w * 2;
    big.height = h * 2;
    const img = new ImageData(px, w * 2, h * 2);
    big.getContext('2d')!.putImageData(img, 0, 0);
    const out = document.createElement('canvas');
    out.width = w;
    out.height = h;
    const g = out.getContext('2d')!;
    g.translate(0, h);
    g.scale(1, -1);
    g.drawImage(big, 0, 0, w, h);
    return out.toDataURL('image/webp', 0.85);
  }

  disposeModel() {
    for (const m of [this.body, this.inside]) if (m) this.scene.remove(m);
    this.geometry?.disposeBoundsTree();
    this.geometry?.dispose();
    this.bodyMaterial?.dispose();
    this.insideMaterial?.dispose();
    this.body = this.inside = this.geometry = null;
  }

  clear() {
    this.disposeModel();
    this.setOriginal(null);
    this.box = null;
    this.groundGroup.clear();
    this.clearOverlay();
    this.render();
  }

  setOriginal(mesh: Mesh | null | undefined) {
    if (this.original) {
      this.scene.remove(this.original);
      this.original.geometry.dispose();
      this.original.material.dispose();
      this.original = null;
    }
    if (!mesh) return;
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(mesh.positions, 3));
    geo.setIndex(new THREE.BufferAttribute(mesh.indices, 1));
    this.original = new THREE.Mesh(
      geo,
      new THREE.MeshBasicMaterial({
        color: 0x3b9cff,
        transparent: true,
        opacity: 0.22,
        depthWrite: false,
        side: THREE.DoubleSide,
        clippingPlanes: this.clipping,
      }),
    );
    this.original.raycast = () => {};
    this.original.visible = !!this.showOriginal;
    this.original.renderOrder = 2;
    this.scene.add(this.original);
  }

  setShowOriginal(on: boolean) {
    this.showOriginal = on;
    if (this.original) this.original.visible = on;
    this.render();
  }

  drawGround() {
    this.groundGroup.clear();
    if (!this.box) return;
    const size = this.box.getSize(new THREE.Vector3());
    const span = Math.ceil((Math.max(size.x, size.y) * 1.6) / 10) * 10;
    // Grid lines a little towards the text colour from the canvas, so they suit either theme.
    const base = (this.scene.background as THREE.Color).clone(), ink = new THREE.Color(css('--ink', '#e8e6e1'));
    const grid = new THREE.GridHelper(span, span / 10, base.clone().lerp(ink, 0.16), base.clone().lerp(ink, 0.07));
    grid.rotation.x = Math.PI / 2;
    grid.position.set(0, 0, -0.01);
    this.groundGroup.add(grid);
    // The centre line the mirror works across.
    const x = size.x / 2 + 12;
    const line = new THREE.Line(
      new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(-x, 0, 0.02), new THREE.Vector3(x, 0, 0.02)]),
      new THREE.LineDashedMaterial({ color: 0x98a0ab, dashSize: 3, gapSize: 2 }),
    );
    line.computeLineDistances();
    line.visible = !!this.showCentre;
    this.centreLine = line;
    this.groundGroup.add(line);
  }

  setShowCentre(on: boolean) {
    this.showCentre = on;
    if (this.centreLine) this.centreLine.visible = on;
    this.render();
  }

  // ------------------------------------------------------------ section

  setSection(section: SectionCut | null) {
    this.clipping.length = 0;
    if (section) {
      const k = 'xyz'.indexOf(section.axis);
      const normal = new THREE.Vector3();
      normal.setComponent(k, section.flip ? 1 : -1);
      this.clip.set(normal, section.flip ? -section.at : section.at);
      this.clipping.push(this.clip);
      if (this.insideMaterial) {
        // (White: one flat colour, whatever way what is seen of it lies. So the cut wall looks filled.)
        this.insideMaterial.color.set(section.white ? 0x000000 : section.plain ? 0x8a929d : 0xd6383e);
        this.insideMaterial.emissive.set(section.white ? 0xe4e8ee : 0x000000);
      }
    } else if (this.insideMaterial) this.insideMaterial.color.set(0x5d6570), this.insideMaterial.emissive.set(0x000000);
    for (const m of [this.bodyMaterial, this.insideMaterial, this.original?.material])
      if (m) m.needsUpdate = true;
    this.render();
  }

  // ------------------------------------------------------------ selection colours

  paintSelection(mask: ArrayLike<number | boolean> | null, sel: number[] = [0.93, 0.36, 0.38]) {
    if (!this.geometry) return;
    this.lastMask = mask;
    this.lastSel = sel;
    const color = this.geometry.attributes.color as THREE.BufferAttribute;
    const arr = color.array;
    const base = this.base;
    for (let f = 0; f < this.faceCount; f++) {
      const on = mask && mask[f];
      for (let v = 0; v < 3; v++) {
        const o = (f * 3 + v) * 3;
        arr[o] = on ? sel[0] : base ? base[o] : 1;
        arr[o + 1] = on ? sel[1] : base ? base[o + 1] : 1;
        arr[o + 2] = on ? sel[2] : base ? base[o + 2] : 1;
      }
    }
    color.needsUpdate = true;
    this.render();
  }

  // Colour the car by wall thickness. values: one per vertex of the model.
  // Red below min, then blue (thin) – green (the wall asked for) – amber (thick).
  setHeat(values: ArrayLike<number> | null, { min, mid, max }: HeatScale = {} as HeatScale) {
    if (!this.geometry) return;
    if (!values) {
      this.base = null;
      this.bodyMaterial.color.set(0xc9ced6);
    } else {
      const stops = [
        [0.23, 0.61, 1],
        [0.37, 0.82, 0.41],
        [0.95, 0.72, 0.29],
      ];
      const red = [0.9, 0.28, 0.3],
        grey = [0.55, 0.58, 0.62];
      const colorOf = (t: number): number[] => {
        if (!Number.isFinite(t)) return grey;
        if (t < min) return red;
        const u = t <= mid ? (0.5 * (t - min)) / Math.max(mid - min, 1e-6) : 0.5 + (0.5 * (t - mid)) / Math.max(max - mid, 1e-6);
        const s = Math.min(1, Math.max(0, u));
        const [a, b, k]: [number[], number[], number] = s <= 0.5 ? [stops[0], stops[1], s / 0.5] : [stops[1], stops[2], (s - 0.5) / 0.5];
        return a.map((x, i) => x + (b[i] - x) * k);
      };
      this.base = new Float32Array(this.faceCount * 9);
      for (let f = 0; f < this.faceCount; f++)
        for (let v = 0; v < 3; v++) {
          const c = colorOf(values[this.indices[f * 3 + v]]);
          this.base.set(c, (f * 3 + v) * 3);
        }
      this.bodyMaterial.color.set(0xffffff);
    }
    this.paintSelection(this.lastMask, this.lastSel);
  }

  // ------------------------------------------------------------ picking

  pick(event: { clientX: number; clientY: number }): PickHit | null {
    if (!this.body) return null;
    const { cam, at } = this.lookFrom(event);
    this.ray.setFromCamera(at, cam);
    this.ray.firstHitOnly = !this.clipping.length;
    const hits = this.bothSides(() => this.ray.intersectObject(this.body!, false));
    // Respect the section cut: ignore what it hides.
    const hit = hits.find((h) => !this.clipping.length || this.clip.distanceToPoint(h.point) >= 0);
    if (!hit) return null;
    const normal = new THREE.Vector3(...(this.normals.subarray(hit.faceIndex! * 3, hit.faceIndex! * 3 + 3) as unknown as Vec3));
    return { point: hit.point.clone(), face: hit.faceIndex!, normal };
  }

  // The pointer's own ray, whether it meets the body or not (a click through an open window).
  rayOf(event: { clientX: number; clientY: number }): { from: Vec3; dir: Vec3 } {
    const { cam, at } = this.lookFrom(event);
    this.ray.setFromCamera(at, cam);
    const { origin, direction } = this.ray.ray;
    // Seen without perspective the ray starts far away: from just outside the body instead.
    const c = this.body?.geometry.boundingSphere?.center;
    const back = c ? c.clone().sub(origin).dot(direction) - this.size * 1.5 : 0;
    return { from: origin.clone().addScaledVector(direction, Math.max(0, back)).toArray(), dir: direction.toArray() };
  }

  // Wall thickness at a picked point: shoot inwards and find the inner surface.
  thicknessAt(hit: PickHit): Thickness | null {
    const dir = hit.normal.clone().negate();
    const origin = hit.point.clone().addScaledVector(dir, 1e-3);
    const ray = new THREE.Raycaster(origin, dir, 0, this.size);
    ray.firstHitOnly = true;
    const back = this.bothSides(() => ray.intersectObject(this.body!, false))[0];
    if (!back) return null;
    return { distance: back.distance + 1e-3, end: back.point.clone() };
  }

  // Hits on the inside of a shell count too.
  bothSides<T>(fn: () => T): T {
    const side = this.bodyMaterial.side;
    this.bodyMaterial.side = THREE.DoubleSide;
    try {
      return fn();
    } finally {
      this.bodyMaterial.side = side;
    }
  }

  /** The body is inside out: its triangles face the other way than they say. (Of an open one only when its volume is less than nothing wherever it is measured from, as in the engine.) */
  private insideOut(): boolean {
    if (this.turnedBody === null) {
      const P = this.positions, I = this.indices, x = P[0], y = P[1], z = P[2];
      const way = [0, 0, 0], lo = [0, 0, 0], hi = [0, 0, 0];
      let v = 0;
      for (let i = 0; i < I.length; i += 3) {
        const a = I[i] * 3, b = I[i + 1] * 3, c = I[i + 2] * 3;
        const ax = P[a] - x, ay = P[a + 1] - y, az = P[a + 2] - z, bx = P[b] - x, by = P[b + 1] - y, bz = P[b + 2] - z, cx = P[c] - x, cy = P[c + 1] - y, cz = P[c + 2] - z;
        v += ax * (by * cz - bz * cy) - ay * (bx * cz - bz * cx) + az * (bx * cy - by * cx);
        way[0]! += (by - ay) * (cz - az) - (bz - az) * (cy - ay), way[1]! += (bz - az) * (cx - ax) - (bx - ax) * (cz - az), way[2]! += (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
        lo[0] = Math.min(lo[0]!, ax, bx, cx), lo[1] = Math.min(lo[1]!, ay, by, cy), lo[2] = Math.min(lo[2]!, az, bz, cz);
        hi[0] = Math.max(hi[0]!, ax, bx, cx), hi[1] = Math.max(hi[1]!, ay, by, cy), hi[2] = Math.max(hi[2]!, az, bz, cz);
      }
      for (let k = 0; k < 3; k++) v -= Math.min(lo[k]! * way[k]!, hi[k]! * way[k]!);
      this.turnedBody = v < 0;
    }
    return this.turnedBody;
  }

  /** Of triangles that look at the user, those he can really see, and small hidden bits between them (hiddenAlong). */
  private onlySeen(faces: number[]): number[] {
    const tree = this.geometry!.boundsTree as MeshBVH, c = this.centres, n = this.normals, side = this.insideOut() ? -1 : 1;
    const eye = this.camera === this.perspective ? this.camera.position : null, back = this.viewDirection().negate(), ray = new THREE.Ray(), p = new THREE.Vector3();
    const seen: number[] = [], hidden: number[] = [];
    for (const f of faces) {
      p.set(c[f * 3], c[f * 3 + 1], c[f * 3 + 2]);
      ray.direction.copy(eye ? p.clone().sub(eye).negate().normalize() : back);
      ray.origin.copy(p).addScaledVector(ray.direction, 0.03).add(new THREE.Vector3(n[f * 3], n[f * 3 + 1], n[f * 3 + 2]).multiplyScalar(0.03 * side));
      const far = eye ? ray.origin.distanceTo(eye) : Infinity;
      // (What the section view leaves out hides nothing.)
      const shut = this.clipping.length ? tree.raycast(ray, THREE.DoubleSide, 0, far).some((h) => this.clip.distanceToPoint(h.point) >= 0) : !!tree.raycastFirst(ray, THREE.DoubleSide, 0, far);
      (shut ? hidden : seen).push(f);
    }
    return seen.concat(hiddenAlong({ positions: this.positions, indices: this.indices }, seen, hidden));
  }

  /** Where a drag of the mouse went over the body between two events: places no further apart than `step`, the last one where it is now. */
  between(from: { clientX: number; clientY: number }, to: { clientX: number; clientY: number }, step: number, hit = this.pick(to)): PickHit[] {
    const start = this.pick(from), px = Math.hypot(to.clientX - from.clientX, to.clientY - from.clientY);
    if (!px) return hit ? [hit] : [];
    // (Off the body at one end it is as far as on the plane through the other.)
    const at = start ?? hit, way = start && hit ? start.point.distanceTo(hit.point) : at ? new THREE.Vector3(...(this.onViewPlane(from, at.point.toArray() as Vec3) ?? [0, 0, 0])).distanceTo(new THREE.Vector3(...(this.onViewPlane(to, at.point.toArray() as Vec3) ?? [0, 0, 0]))) : 0;
    const n = Math.min(200, Math.ceil(way / step), Math.ceil(px)), out: PickHit[] = [];
    for (let i = 1; i < n; i++) {
      const q = this.pick({ clientX: from.clientX + ((to.clientX - from.clientX) * i) / n, clientY: from.clientY + ((to.clientY - from.clientY) * i) / n });
      if (q) out.push(q);
    }
    if (hit) out.push(hit);
    return out;
  }

  // Faces inside a sphere (brush).
  facesInSphere(center: THREE.Vector3, radius: number, frontOnly: boolean): number[] {
    const out: number[] = [];
    const sphere = new THREE.Sphere(center, radius);
    const view = this.viewDirection().multiplyScalar(this.insideOut() ? -1 : 1);
    const c = this.centres, n = this.normals;
    (this.geometry!.boundsTree as MeshBVH).shapecast({
      intersectsBounds: (box) => sphere.intersectsBox(box),
      intersectsTriangle: (_tri, i) => {
        const dx = c[i * 3] - center.x, dy = c[i * 3 + 1] - center.y, dz = c[i * 3 + 2] - center.z;
        if (dx * dx + dy * dy + dz * dz > radius * radius) return false;
        if (frontOnly && n[i * 3] * view.x + n[i * 3 + 1] * view.y + n[i * 3 + 2] * view.z > 0.05) return false;
        if (this.clipping.length && this.clip.distanceToPoint(new THREE.Vector3(c[i * 3], c[i * 3 + 1], c[i * 3 + 2])) < 0) return false;
        out.push(i);
        return false;
      },
    });
    return frontOnly ? this.onlySeen(out) : out;
  }

  viewDirection() {
    return this.controls.target.clone().sub(this.camera.position).normalize();
  }

  // Faces whose centre falls inside a screen polygon (lasso). Drawn so small that there are none: those it touches.
  facesInPolygon(points: Vec2[], frontOnly: boolean): number[] {
    const r = this.canvas.getBoundingClientRect();
    const m = new THREE.Matrix4().multiplyMatrices(this.camera.projectionMatrix, this.camera.matrixWorldInverse);
    const e = m.elements;
    const poly = points.map(([x, y]): Vec2 => [((x - r.left) / r.width) * 2 - 1, -((y - r.top) / r.height) * 2 + 1]);
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (const [x, y] of poly) {
      minX = Math.min(minX, x); maxX = Math.max(maxX, x);
      minY = Math.min(minY, y); maxY = Math.max(maxY, y);
    }
    const view = this.viewDirection(), side = this.insideOut() ? -1 : 1;
    const camPos = this.camera.position;
    const persp = this.camera === this.perspective;
    const out: number[] = [];
    const c = this.centres, n = this.normals;
    const p = new THREE.Vector3();
    for (let f = 0; f < this.faceCount; f++) {
      const x = c[f * 3], y = c[f * 3 + 1], z = c[f * 3 + 2];
      const w = e[3] * x + e[7] * y + e[11] * z + e[15];
      const sx = (e[0] * x + e[4] * y + e[8] * z + e[12]) / w;
      const sy = (e[1] * x + e[5] * y + e[9] * z + e[13]) / w;
      if (sx < minX || sx > maxX || sy < minY || sy > maxY) continue;
      if (frontOnly) {
        const vx = persp ? x - camPos.x : view.x, vy = persp ? y - camPos.y : view.y, vz = persp ? z - camPos.z : view.z;
        if ((n[f * 3] * vx + n[f * 3 + 1] * vy + n[f * 3 + 2] * vz) * side > 0) continue;
      }
      if (this.clipping.length && this.clip.distanceToPoint(p.set(x, y, z)) < 0) continue;
      if (inside(sx, sy, poly)) out.push(f);
    }
    const all = frontOnly ? this.onlySeen(out) : out;
    if (all.length) return all;
    const touched = new Set<number>(), step = Math.max(1, Math.floor(points.length / 24)), mid = [0, 1].map((k) => points.reduce((s, q) => s + q[k]!, 0) / points.length) as Vec2;
    for (const [clientX, clientY] of [mid, ...points.filter((_, i) => i % step === 0)]) {
      const hit = this.pick({ clientX, clientY });
      if (hit) touched.add(hit.face);
    }
    return [...touched];
  }

  // A lasso for masking tape, exact on big triangles too: the faces that may
  // reach into the screen polygon (any part of them inside its box, facing the
  // viewer if asked), and a test for a point on the body: inside the line?
  lassoArea(points: Vec2[], frontOnly: boolean): { faces: number[]; inside: (x: number, y: number, z: number) => boolean } {
    const r = this.canvas.getBoundingClientRect();
    const m = new THREE.Matrix4().multiplyMatrices(this.camera.projectionMatrix, this.camera.matrixWorldInverse);
    const e = m.elements;
    const poly = points.map(([x, y]): Vec2 => [((x - r.left) / r.width) * 2 - 1, -((y - r.top) / r.height) * 2 + 1]);
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (const [x, y] of poly) {
      minX = Math.min(minX, x); maxX = Math.max(maxX, x);
      minY = Math.min(minY, y); maxY = Math.max(maxY, y);
    }
    const screen = (x: number, y: number, z: number): Vec2 => {
      const w = e[3] * x + e[7] * y + e[11] * z + e[15];
      return [(e[0] * x + e[4] * y + e[8] * z + e[12]) / w, (e[1] * x + e[5] * y + e[9] * z + e[13]) / w];
    };
    const view = this.viewDirection();
    const camPos = this.camera.position;
    const persp = this.camera === this.perspective;
    const P = this.positions, I = this.indices, c = this.centres, n = this.normals;
    const pt = new THREE.Vector3();
    const faces: number[] = [];
    for (let f = 0; f < this.faceCount; f++) {
      let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
      for (let k = 0; k < 3; k++) {
        const v = I[f * 3 + k] * 3;
        const [sx, sy] = screen(P[v], P[v + 1], P[v + 2]);
        x0 = Math.min(x0, sx); x1 = Math.max(x1, sx); y0 = Math.min(y0, sy); y1 = Math.max(y1, sy);
      }
      if (x1 < minX || x0 > maxX || y1 < minY || y0 > maxY) continue;
      if (frontOnly) {
        const x = c[f * 3], y = c[f * 3 + 1], z = c[f * 3 + 2];
        const vx = persp ? x - camPos.x : view.x, vy = persp ? y - camPos.y : view.y, vz = persp ? z - camPos.z : view.z;
        if (n[f * 3] * vx + n[f * 3 + 1] * vy + n[f * 3 + 2] * vz > 0) continue;
      }
      faces.push(f);
    }
    return {
      faces,
      inside: (x, y, z) => {
        if (this.clipping.length && this.clip.distanceToPoint(pt.set(x, y, z)) < 0) return false;
        const [sx, sy] = screen(x, y, z);
        return sx >= minX && sx <= maxX && sy >= minY && sy <= maxY && inside(sx, sy, poly);
      },
    };
  }

  // Face across the centre line, for mirrored selection.
  mirrorOf(face: number): number {
    if (!this.mirrorMap) {
      const size = this.box!.getSize(new THREE.Vector3()).toArray(), usual = Math.cbrt(size.reduce((a, b) => a * Math.max(b, 1), 1) / this.faceCount);
      this.mirrorMap = mirrorTwins(this.centres, this.normals, 1.5 * Math.max(0.2, 2 * usual));
    }
    return this.mirrorMap(face);
  }

  // ------------------------------------------------------------ overlays

  clearOverlay() {
    this.overlay.clear();
    for (const l of this.labels) l.el.remove();
    this.labels = [];
    this.render();
  }

  marker(point: THREE.Vector3Like, color = 0xffffff) {
    const s = this.size * 0.006;
    const m = new THREE.Mesh(
      new THREE.SphereGeometry(s, 16, 12),
      new THREE.MeshBasicMaterial({ color, depthTest: false }),
    );
    m.position.copy(point);
    m.renderOrder = 10;
    this.overlay.add(m);
    this.render();
  }

  segment(a: THREE.Vector3Like, b: THREE.Vector3Like, color = 0xffffff) {
    const line = new THREE.Line(
      new THREE.BufferGeometry().setFromPoints([a, b] as THREE.Vector3[]),
      new THREE.LineBasicMaterial({ color, depthTest: false }),
    );
    line.renderOrder = 10;
    this.overlay.add(line);
    this.render();
  }

  label(point: THREE.Vector3, text: string) {
    const el = document.createElement('div');
    el.className = 'vp-label';
    el.textContent = text;
    this.host.append(el);
    const l: Label = { el, point: point.clone() };
    this.labels.push(l);
    this.placeLabel(l);
    return el;
  }

  placeLabel(l: Label) {
    const p = l.point.clone().project(this.camera);
    l.el.style.left = `${((p.x + 1) / 2) * this.host.clientWidth}px`;
    l.el.style.top = `${((1 - p.y) / 2) * this.host.clientHeight}px`;
    l.el.hidden = p.z > 1;
  }

  // Chop top: the window band, as two see-through levels (window line in
  // blue, roof edge in red). null hides them.
  private band: THREE.Group | null = null;
  bandGuide(levels: [number, number] | null) {
    if (this.band) {
      this.scene.remove(this.band);
      this.band.traverse((o) => {
        const m = o as THREE.Mesh;
        m.geometry?.dispose();
        (m.material as THREE.Material | undefined)?.dispose();
      });
      this.band = null;
    }
    if (!levels || !this.box) return this.render();
    const size = this.box.getSize(new THREE.Vector3()).multiplyScalar(1.15);
    const center = this.box.getCenter(new THREE.Vector3());
    this.band = new THREE.Group();
    levels.forEach((z, k) => {
      const color = k ? 0xe5484d : 0x3b9cff;
      const geo = new THREE.PlaneGeometry(size.x, size.y);
      const m = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.12, side: THREE.DoubleSide, depthWrite: false }));
      m.add(new THREE.LineSegments(new THREE.EdgesGeometry(geo), new THREE.LineBasicMaterial({ color })));
      m.position.set(center.x, center.y, z);
      m.renderOrder = 3;
      this.band!.add(m);
    });
    this.scene.add(this.band);
    this.render();
  }

  // A see-through plane, for the slice tool and the section.
  // tilt: { tilt (degrees), lean, pivot } turns it as the slice step does.
  planeGuide(axis: Axis | null, at?: number, color = 0xe5484d, tilt: GuideTilt | null = null) {
    if (this.guide) {
      this.scene.remove(this.guide);
      this.guide.geometry.dispose();
      this.guide = null;
    }
    if (axis == null || !this.box) return this.render();
    const size = this.box.getSize(new THREE.Vector3()).multiplyScalar(1.15);
    const center = this.box.getCenter(new THREE.Vector3());
    if (tilt?.tilt) return this.tiltedGuide(axis, at!, color, tilt, size, center);
    const dims = { x: [size.y, size.z], y: [size.x, size.z], z: [size.x, size.y] }[axis];
    const geo = new THREE.PlaneGeometry(dims[0], dims[1]);
    const mesh = new THREE.Mesh(
      geo,
      new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.16, side: THREE.DoubleSide, depthWrite: false }),
    );
    const edge = new THREE.LineSegments(new THREE.EdgesGeometry(geo), new THREE.LineBasicMaterial({ color }));
    mesh.add(edge);
    if (axis === 'x') mesh.rotation.set(Math.PI / 2, Math.PI / 2, 0);
    if (axis === 'y') mesh.rotation.set(Math.PI / 2, 0, 0);
    mesh.position.copy(center).setComponent('xyz'.indexOf(axis), at!);
    mesh.renderOrder = 3;
    this.guide = mesh;
    this.scene.add(mesh);
    this.render();
  }

  // ------------------------------------------------------------ cut off

  // The cutting planes of Cut off. state: { cuts, active, mirror, mode
  // ('translate' | 'rotate' | 'scale') } or null. The active plane gets
  // handles; onChange(cut) gets it back after each drag, as
  // { at, normal, up, w, h }. Mirror copies show as outlines.
  // Pieces about to be added (glue tabs): drawn in amber, seen through the body.
  showPieces(list: PieceMesh[] | null) {
    if (!this.pieceGroup) {
      this.pieceGroup = new THREE.Group();
      this.scene.add(this.pieceGroup);
    }
    for (const o of this.pieceGroup.children as Disposable[]) {
      o.geometry?.dispose();
      o.material?.dispose();
    }
    this.pieceGroup.clear();
    for (const p of list ?? []) {
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(Float32Array.from(p.positions), 3));
      geo.setIndex(p.indices);
      geo.computeVertexNormals();
      const m = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ color: p.color ?? 0xf2a33a, transparent: true, opacity: p.opacity ?? 0.85, depthTest: false }));
      m.renderOrder = 22;
      this.pieceGroup.add(m);
      if (p.color !== undefined) {
        // Its edges, so its shape reads through the body.
        const e = new THREE.LineSegments(new THREE.EdgesGeometry(geo, 30), new THREE.LineBasicMaterial({ color: p.color, depthTest: false }));
        e.renderOrder = 23;
        this.pieceGroup.add(e);
      }
    }
    this.render();
  }

  setCutter(state: CutterState | null, onChange: (cut: CutterPlane) => void) {
    this.cutterChange = onChange;
    if (!this.cutters) {
      this.cutters = new THREE.Group();
      this.scene.add(this.cutters);
    }
    for (const c of this.cutters.children) c.traverse((o) => (o as Disposable).geometry?.dispose());
    this.cutters.clear();
    if (!state?.cuts?.length) {
      if (this.transform) {
        this.transform.detach();
        this.transform.enabled = false;
        this.transform.getHelper().visible = false;
      }
      return this.render();
    }
    const make = (cut: CutterPlane, kind: 'active' | 'other' | 'copy') => {
      const g = new THREE.Group();
      const n = new THREE.Vector3(...cut.normal).normalize();
      let up = new THREE.Vector3(...(cut.up ?? [0, 0, 1]));
      up.addScaledVector(n, -up.dot(n));
      if (up.lengthSq() < 1e-9) up = new THREE.Vector3().crossVectors(n, Math.abs(n.x) < 0.9 ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 1, 0));
      up.normalize();
      const v = new THREE.Vector3().crossVectors(n, up);
      g.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(up, v, n));
      g.position.set(...cut.at);
      g.scale.set(cut.w, cut.h, Math.min(cut.w, cut.h));
      const color = kind === 'active' ? 0xe5484d : kind === 'copy' ? 0xf0a0a3 : 0xc0646a;
      const geo = new THREE.PlaneGeometry(1, 1);
      const face = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ color, transparent: true, opacity: kind === 'active' ? 0.28 : 0.14, side: THREE.DoubleSide, depthWrite: false }));
      face.add(new THREE.LineSegments(new THREE.EdgesGeometry(geo), new THREE.LineBasicMaterial({ color })));
      face.renderOrder = 4;
      g.add(face);
      // An arrow towards the side that goes.
      const arrow = new THREE.ArrowHelper(new THREE.Vector3(0, 0, 1), new THREE.Vector3(), 0.7, color, 0.22, 0.14);
      g.add(arrow);
      this.cutters.add(g);
      return g;
    };
    let active: THREE.Group | null = null;
    state.cuts.forEach((cut, i) => {
      const g = make(cut, i === state.active ? 'active' : 'other');
      if (i === state.active) active = g;
      if (state.mirror) make({ ...cut, at: [cut.at[0], -cut.at[1], cut.at[2]], normal: [cut.normal[0], -cut.normal[1], cut.normal[2]], up: cut.up && [cut.up[0], -cut.up[1], cut.up[2]] }, 'copy');
    });
    if (!this.transform) {
      this.transform = new TransformControls(this.camera, this.canvas);
      this.transform.setSpace('local');
      this.transform.addEventListener('change', () => this.render());
      this.transform.addEventListener('dragging-changed', (e) => {
        this.controls.enabled = !e.value;
        this.cutterDragging = e.value as boolean;
        if (!e.value && this.transform.object) this.cutterChange?.(this.cutOf(this.transform.object));
      });
      this.transform.addEventListener('objectChange', () => {
        const o = this.transform.object;
        if (!o) return;
        // Keep the arrow and the depth in step with the smaller side.
        o.scale.z = Math.min(o.scale.x, o.scale.y);
        this.cutterMoved?.(this.cutOf(o));
      });
      this.scene.add(this.transform.getHelper());
    }
    this.transform.camera = this.camera;
    this.transform.enabled = !!active;
    this.transform.getHelper().visible = !!active;
    this.transform.setMode(state.mode ?? 'translate');
    this.transform.showZ = state.mode !== 'scale';
    if (active) this.transform.attach(active);
    else this.transform.detach();
    this.render();
  }

  cutOf(o: THREE.Object3D): CutterPlane {
    const q = o.quaternion;
    const u = new THREE.Vector3(1, 0, 0).applyQuaternion(q);
    const n = new THREE.Vector3(0, 0, 1).applyQuaternion(q);
    const r = (x: number) => Math.round(x * 1e4) / 1e4;
    return { at: o.position.toArray().map(r) as Vec3, normal: n.toArray().map(r) as Vec3, up: u.toArray().map(r) as Vec3, w: r(Math.abs(o.scale.x)), h: r(Math.abs(o.scale.y)) };
  }

  tiltedGuide(axis: Axis, at: number, color: number, { tilt, lean, pivot }: GuideTilt, size: THREE.Vector3, center: THREE.Vector3) {
    const k = 'xyz'.indexOf(axis),
      i = 'xyz'.indexOf(lean),
      j = 3 - k - i;
    const a = (tilt * Math.PI) / 180;
    // Along the slope, along the line it turns about, and the facing.
    const ex = new THREE.Vector3().setComponent(i, Math.cos(a)).setComponent(k, Math.sin(a));
    const ey = new THREE.Vector3().setComponent(j, 1);
    const ez = new THREE.Vector3().crossVectors(ex, ey);
    const along = size.getComponent(i) / Math.max(0.2, Math.cos(a));
    const geo = new THREE.PlaneGeometry(along, size.getComponent(j));
    const mesh = new THREE.Mesh(
      geo,
      new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.16, side: THREE.DoubleSide, depthWrite: false }),
    );
    mesh.add(new THREE.LineSegments(new THREE.EdgesGeometry(geo), new THREE.LineBasicMaterial({ color })));
    mesh.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(ex, ey, ez));
    const c = center.clone().setComponent(k, at).setComponent(i, pivot);
    // Centre it over the model along the slope.
    const shift = center.getComponent(i) - pivot;
    mesh.position.copy(c).addScaledVector(ex, shift / Math.cos(a));
    mesh.renderOrder = 3;
    this.guide = mesh;
    this.scene.add(mesh);
    this.render();
  }

  // Quick preview of a hammer blow on the shape on screen, until the real
  // rebuild arrives. Moves everything within the head along the surface's facing.
  /** The view's own directions in the scene: across the screen, up it, and into it. */
  screenAxes(): { right: Vec3; up: Vec3; into: Vec3 } {
    const into = new THREE.Vector3();
    this.camera.getWorldDirection(into);
    const up = this.camera.up.clone().projectOnPlane(into).normalize();
    const right = new THREE.Vector3().crossVectors(into, up).normalize();
    return { right: right.toArray() as Vec3, up: up.toArray() as Vec3, into: into.toArray() as Vec3 };
  }

  /** Where the mouse is on the plane through a point, square to the view (for dragging a point about). */
  onViewPlane(event: { clientX: number; clientY: number }, through: Vec3): Vec3 | null {
    const r = this.canvas.getBoundingClientRect();
    const ndc = new THREE.Vector2(((event.clientX - r.left) / r.width) * 2 - 1, -((event.clientY - r.top) / r.height) * 2 + 1);
    this.ray.setFromCamera(ndc, this.camera);
    const facing = new THREE.Vector3();
    this.camera.getWorldDirection(facing);
    const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(facing, new THREE.Vector3(...through));
    const q = this.ray.ray.intersectPlane(plane, new THREE.Vector3());
    return q ? (q.toArray() as Vec3) : null;
  }

  /** Soft move, while dragging: the shown body as it was when the drag began, with the area under the head carried by the offset. */
  private moveFrom: Float32Array | null = null;
  /** The drag is over and the change goes into a step: keep the shown body as it is until it is built again. */
  endMove() {
    this.moveFrom = null;
  }
  previewMove(at: Vec3, radius: number, offset: Vec3 | null, mirror = false) {
    if (!this.geometry) return;
    const pos = this.geometry.attributes.position;
    const p = pos.array as Float32Array;
    if (!offset) {
      if (this.moveFrom) p.set(this.moveFrom), (this.moveFrom = null);
    } else {
      this.moveFrom ??= p.slice();
      const o = this.moveFrom, r2 = radius * radius;
      for (let i = 0; i < p.length; i += 3) {
        const d2 = (o[i] - at[0]) ** 2 + (o[i + 1] - at[1]) ** 2 + (o[i + 2] - at[2]) ** 2;
        const e2 = mirror ? (o[i] - at[0]) ** 2 + (o[i + 1] + at[1]) ** 2 + (o[i + 2] - at[2]) ** 2 : Infinity;
        const other = e2 < d2;
        const q2 = Math.min(d2, e2);
        const w = q2 >= r2 ? 0 : (1 - q2 / r2) ** 2;
        p[i] = o[i] + offset[0] * w;
        p[i + 1] = o[i + 1] + (other ? -offset[1] : offset[1]) * w;
        p[i + 2] = o[i + 2] + offset[2] * w;
      }
    }
    pos.needsUpdate = true;
    this.geometry.computeVertexNormals();
    this.geometry.boundsTree?.refit();
    this.render();
  }

  /**
   * Every point of the shown body moved by `move` (which changes out[i..i+2]
   * in place), from where they were before the first call; null puts them
   * back. For a tool whose step moves points only (Chop top), so the view
   * shows exactly what Apply will build.
   */
  private warpFrom: { geo: THREE.BufferGeometry; from: Float32Array } | null = null;
  previewWarp(move: ((out: Float32Array, i: number) => void) | null) {
    if (!this.geometry) return;
    const pos = this.geometry.attributes.position;
    const p = pos.array as Float32Array;
    if (this.warpFrom?.geo !== this.geometry) this.warpFrom = null;
    if (!move) {
      if (!this.warpFrom) return;
      p.set(this.warpFrom.from);
      this.warpFrom = null;
    } else {
      this.warpFrom ??= { geo: this.geometry, from: p.slice() };
      p.set(this.warpFrom.from);
      for (let i = 0; i < p.length; i += 3) move(p, i);
    }
    pos.needsUpdate = true;
    this.geometry.computeVertexNormals();
    this.geometry.computeBoundingBox();
    this.geometry.boundsTree?.refit();
    this.render();
  }

  /** Flatten or crease, while dragging: a quick likeness on the shown body (the step itself is exact). */
  previewShape(kind: 'flatten' | 'ridge' | 'groove', at: Vec3, radius: number, amount: number) {
    if (!this.geometry) return;
    const pos = this.geometry.attributes.position;
    const nor = this.geometry.attributes.normal;
    const p = pos.array as Float32Array, n = nor.array as Float32Array;
    const r2 = radius * radius;
    // Facing and middle under the head.
    const f = [0, 0, 0], m = [0, 0, 0];
    let ws = 0;
    for (let i = 0; i < p.length; i += 3) {
      const d2 = (p[i] - at[0]) ** 2 + (p[i + 1] - at[1]) ** 2 + (p[i + 2] - at[2]) ** 2;
      if (d2 >= r2) continue;
      if (d2 < r2 * 0.25) for (let c = 0; c < 3; c++) f[c] += n[i + c];
      const w = (1 - d2 / r2) ** 2;
      for (let c = 0; c < 3; c++) m[c] += p[i + c] * w;
      ws += w;
    }
    const fl = Math.hypot(f[0], f[1], f[2]);
    if (!fl || !ws) return;
    for (let c = 0; c < 3; c++) (f[c] /= fl), (m[c] /= ws);
    for (let i = 0; i < p.length; i += 3) {
      const d2 = (p[i] - at[0]) ** 2 + (p[i + 1] - at[1]) ** 2 + (p[i + 2] - at[2]) ** 2;
      if (d2 >= r2) continue;
      if (n[i] * f[0] + n[i + 1] * f[1] + n[i + 2] * f[2] < 0.3) continue;
      const w = (1 - d2 / r2) ** 2;
      // Flatten: towards the plane through the middle; crease: lifted (or sunk) with a tight fall-off.
      const move = kind === 'flatten' ? -((p[i] - m[0]) * f[0] + (p[i + 1] - m[1]) * f[1] + (p[i + 2] - m[2]) * f[2]) * w * Math.min(1, amount) : w * w * w * amount * (kind === 'ridge' ? 1 : -1);
      for (let c = 0; c < 3; c++) p[i + c] += f[c] * move;
    }
    pos.needsUpdate = true;
    this.geometry.boundsTree?.refit();
    this.render();
  }

  previewBlow(at: Vec3, radius: number, depth: number) {
    if (!this.geometry) return;
    const pos = this.geometry.attributes.position;
    const nor = this.geometry.attributes.normal;
    const p = pos.array, n = nor.array;
    // Facing under the head.
    const f = [0, 0, 0];
    const r2 = radius * radius;
    for (let i = 0; i < p.length; i += 3) {
      const d2 = (p[i] - at[0]) ** 2 + (p[i + 1] - at[1]) ** 2 + (p[i + 2] - at[2]) ** 2;
      if (d2 < r2 * 0.25) for (let c = 0; c < 3; c++) f[c] += n[i + c];
    }
    const fl = Math.hypot(...f);
    if (!fl) return;
    for (let c = 0; c < 3; c++) f[c] /= fl;
    for (let i = 0; i < p.length; i += 3) {
      const d2 = (p[i] - at[0]) ** 2 + (p[i + 1] - at[1]) ** 2 + (p[i + 2] - at[2]) ** 2;
      if (d2 >= r2) continue;
      if (n[i] * f[0] + n[i + 1] * f[1] + n[i + 2] * f[2] < 0) continue;
      const w = (1 - d2 / r2) ** 2 * depth;
      for (let c = 0; c < 3; c++) p[i + c] += f[c] * w;
    }
    pos.needsUpdate = true;
    this.geometry.boundsTree?.refit();
    this.render();
  }

  // The chassis as a see-through blue ghost: tyres, axles, deck and guide.
  setGhost(c: ClearanceChassis | null, ground: number, mesh: Mesh | null = null) {
    if (this.ghost) {
      this.scene.remove(this.ghost);
      this.ghost.traverse((o: Disposable) => {
        o.geometry?.dispose();
        o.material?.dispose();
      });
      this.ghost = null;
    }
    if (!c) return this.render();
    const g = new THREE.Group();
    const fill = () => new THREE.MeshBasicMaterial({ color: 0x3b9cff, transparent: true, opacity: 0.18, depthTest: false, depthWrite: false });
    const line = () => new THREE.LineBasicMaterial({ color: 0x6fb6ff, transparent: true, opacity: 0.9, depthTest: false });
    const add = (geo: THREE.BufferGeometry, x: number, y: number, z: number, edges = true) => {
      const m = new THREE.Mesh(geo, fill());
      m.position.set(x, y, z);
      m.renderOrder = 20;
      g.add(m);
      if (edges) {
        const e = new THREE.LineSegments(new THREE.EdgesGeometry(geo, 30), line());
        e.position.copy(m.position);
        e.renderOrder = 21;
        g.add(e);
      }
      return m;
    };
    const axles: [number, ClearanceChassis['front']][] = [
      [c.frontX, c.front],
      [c.frontX + c.wheelbase, c.rear],
    ];
    for (const [x, t] of axles) {
      const z = ground + t.diameter / 2;
      for (const side of [-1, 1]) add(new THREE.CylinderGeometry(t.diameter / 2, t.diameter / 2, t.width, 40, 1), x, side * t.inOut, z);
      add(new THREE.CylinderGeometry(t.diameter * 0.04, t.diameter * 0.04, t.inOut * 2, 8), x, 0, z, false);
    }
    if (mesh) {
      // The chassis's own file, as a see-through ghost.
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(mesh.positions, 3));
      geo.setIndex(new THREE.BufferAttribute(mesh.indices, 1));
      const m = new THREE.Mesh(geo, fill());
      m.material.opacity = 0.22;
      m.renderOrder = 20;
      g.add(m);
      const e = new THREE.LineSegments(new THREE.EdgesGeometry(geo, 35), line());
      e.material.opacity = 0.55;
      e.renderOrder = 21;
      g.add(e);
    }
    // Deck: between the axles, inside the tyres (not needed with a chassis file).
    const inner = Math.min(c.front.inOut - c.front.width / 2, c.rear.inOut - c.rear.width / 2) * 2 * 0.9;
    const len = c.wheelbase + c.front.diameter * 0.6;
    if (!mesh) add(new THREE.BoxGeometry(len, Math.max(inner, 1), Math.max(c.deck * 0.15, 0.5)), c.frontX + c.wheelbase / 2, 0, ground + c.deck);
    // Guide blade ahead of the front axle, down in the slot.
    const blade = c.front.diameter * 0.35;
    if (!mesh) add(new THREE.BoxGeometry(blade, Math.max(c.front.diameter * 0.05, 0.4), blade * 0.7), c.frontX - c.guideAhead, 0, ground + blade * 0.15);
    // The room the guide swings in: a faint round zone round the guide post.
    {
      const gz = guideZone(c, ground);
      // With the chassis's own file, the zone starts at the underside of its plate round the guide,
      // so it does not hang below the chassis (the guide's flag below it is in the slot).
      let bottom = ground;
      if (mesh) {
        const P = mesh.positions;
        let low = Infinity;
        for (let i = 0; i < P.length; i += 3)
          if (Math.abs(P[i] - gz.x) <= gz.r && Math.abs(P[i + 1] - gz.y) <= gz.r) low = Math.min(low, P[i + 2]);
        if (low > ground && low < gz.top) bottom = low;
      }
      const h = Math.max(gz.top - bottom, 0.5);
      const zone = add(new THREE.CylinderGeometry(gz.r, gz.r, h, 40, 1, true), gz.x, gz.y, bottom + h / 2, false);
      zone.rotation.x = Math.PI / 2;
      zone.material.opacity = 0.08;
      zone.material.side = THREE.DoubleSide;
      const ring = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.CylinderGeometry(gz.r, gz.r, h, 40, 1), 30), line());
      ring.position.copy(zone.position);
      ring.rotation.x = Math.PI / 2;
      ring.material.opacity = 0.5;
      ring.renderOrder = 21;
      g.add(ring);
    }
    // The track surface.
    const track = new THREE.Mesh(
      new THREE.PlaneGeometry(len * 1.6, (c.rear.inOut + c.rear.width) * 2.4),
      new THREE.MeshBasicMaterial({ color: 0x3b9cff, transparent: true, opacity: 0.07, depthWrite: false, side: THREE.DoubleSide }),
    );
    track.position.set(c.frontX + c.wheelbase / 2, 0, ground);
    g.add(track);
    this.ghost = g;
    this.scene.add(g);
    this.render();
  }

  // Outlines of openings: amber, red when chosen, white under the pointer.
  outlines(list: Opening[] | null, hover: number | null = null, chosen: Set<number> = new Set()) {
    if (this.loopGroup) {
      this.scene.remove(this.loopGroup);
      this.loopGroup.traverse((o: Disposable) => o.geometry?.dispose());
      this.loopGroup = null;
    }
    if (list) {
      this.loopGroup = new THREE.Group();
      for (const o of list) {
        const geo = new THREE.BufferGeometry();
        geo.setAttribute('position', new THREE.BufferAttribute(o.points, 3));
        const color = hover === o.id ? 0xffffff : chosen.has(o.id) ? 0xe5484d : 0xf2b705;
        const line = new THREE.LineLoop(geo, new THREE.LineBasicMaterial({ color, depthTest: hover !== o.id, transparent: true }));
        line.renderOrder = hover === o.id ? 13 : 12;
        this.loopGroup.add(line);
      }
      this.scene.add(this.loopGroup);
    }
    this.render();
  }

  // Lines on the car. list: [{ points: [[x,y,z]...], color, closed, handles: [[x,y,z]...], active }]
  curves(list: CurveItem[] | null) {
    if (this.curveGroup) {
      this.scene.remove(this.curveGroup);
      this.curveGroup.traverse((o: Disposable) => {
        o.geometry?.dispose();
        o.material?.dispose();
      });
      this.curveGroup = null;
    }
    if (list?.length) {
      const g = new THREE.Group();
      const s = this.size * 0.005;
      for (const c of list) {
        if (c.points.length >= 2) {
          const geo = new THREE.BufferGeometry().setFromPoints(c.points.map((p) => new THREE.Vector3(...p)));
          const Line = c.closed ? THREE.LineLoop : THREE.Line;
          const line = new Line(geo, new THREE.LineBasicMaterial({ color: c.color, depthTest: false, transparent: true, opacity: c.active ? 1 : 0.85 }));
          line.renderOrder = 14;
          g.add(line);
        }
        (c.handles ?? []).forEach((p, i) => {
          const geo = new THREE.SphereGeometry(s, 12, 8);
          const m = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ color: i === 0 && c.first ? 0x3ddc84 : 0xffffff, depthTest: false }));
          m.position.set(...p);
          m.renderOrder = 15;
          g.add(m);
        });
      }
      this.curveGroup = g;
      this.scene.add(g);
    }
    this.render();
  }

  /** The windows as see-through glass on the car, with their outlines. The body hides what is behind it. */
  showPanes(list: PaneItem[] | null) {
    if (this.panes) {
      this.scene.remove(this.panes);
      this.panes.traverse((o: Disposable) => {
        o.geometry?.dispose();
        o.material?.dispose();
      });
      this.panes = null;
    }
    if (list?.length) {
      const g = new THREE.Group();
      for (const p of list) {
        if (p.mesh?.t.length) {
          const geo = new THREE.BufferGeometry();
          geo.setAttribute('position', new THREE.Float32BufferAttribute(p.mesh.v, 3));
          geo.setIndex(p.mesh.t);
          const m = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ color: p.color, transparent: true, opacity: p.opacity, depthWrite: false, depthTest: !p.front, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -4 }));
          m.renderOrder = p.above ? 13 : 12;
          m.userData.pane = p.key;
          m.userData.side = p.side;
          g.add(m);
        }
        for (const l of p.lines ?? []) {
          if (l.length < 2) continue;
          const geo = new LineGeometry().setPositions((p.open ? l : [...l, l[0]!]).flat());
          // (A dark edge under it, so it shows on any colour.)
          for (const [color, width, opacity, order] of [[0x10151c, (p.wide ?? 2) + 2, 0.5, 14], [p.line ?? p.color, p.wide ?? 2, 1, 15]] as const) {
            const dark = order === 14;
            const m = new Line2(dark ? geo : geo.clone(), new LineMaterial({ color, linewidth: width, transparent: true, opacity, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -40, dashed: !!p.dashed, dashSize: this.size * 0.009, gapSize: this.size * 0.006 }));
            if (p.dashed) m.computeLineDistances();
            m.renderOrder = order;
            m.raycast = () => {};
            g.add(m);
          }
        }
      }
      this.panes = g;
      this.scene.add(g);
    }
    this.render();
  }

  /** The glass and what it is made with. alone: the car itself is not shown (a buck on its plate). */
  setGlass(list: GlassItem[] | null, alone = false) {
    if (this.glassGroup) {
      this.scene.remove(this.glassGroup);
      this.glassGroup.traverse((o: Disposable) => {
        o.geometry?.dispose();
        o.material?.dispose();
      });
      this.glassGroup = null;
    }
    this.glassAlone = alone;
    for (const m of [this.body, this.inside]) if (m) m.visible = !alone;
    if (list?.length) {
      const g = new THREE.Group();
      for (const it of list) {
        const flat = new THREE.BufferGeometry();
        flat.setAttribute('position', new THREE.BufferAttribute(it.mesh.positions, 3));
        flat.setIndex(new THREE.BufferAttribute(it.mesh.indices, 1));
        const geo = toCreasedNormals(flat, THREE.MathUtils.degToRad(32)), clear = it.opacity < 1, clippingPlanes = it.cut ? this.clipping : null;
        flat.dispose();
        const one = new THREE.Group();
        one.name = it.key;
        one.matrixAutoUpdate = false;
        // (Its depth first: of clear glass only the face nearest the eye is drawn, once.)
        if (clear && !it.front && it.face == null) {
          const depth = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ colorWrite: false, side: THREE.DoubleSide, clippingPlanes }));
          depth.renderOrder = 16;
          depth.raycast = () => {};
          one.add(depth);
        }
        const m = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ color: it.color, roughness: clear ? 0.25 : 0.7, transparent: clear, opacity: it.opacity, depthWrite: !clear, depthTest: !it.front, side: it.face == null ? THREE.DoubleSide : THREE.FrontSide, clippingPlanes }));
        m.renderOrder = it.front ? 18 : 17;
        if (it.face != null) {
          const face = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ color: it.face, side: THREE.BackSide, clippingPlanes }));
          face.renderOrder = 18;
          face.raycast = () => {};
          one.add(face);
        }
        if (it.pick) m.userData.glass = it.key;
        else m.raycast = () => {};
        one.add(m);
        g.add(one);
        if (it.pose) this.placeGlass(one, it.pose);
      }
      this.glassGroup = g;
      this.scene.add(g);
    }
    this.render();
  }
  private placeGlass(o: THREE.Object3D, m: readonly number[]) {
    o.matrix.set(...([...m, 0, 0, 0, 1] as Parameters<THREE.Matrix4['set']>));
    o.matrixWorldNeedsUpdate = true;
  }
  /** One piece moved: 3 × 4 by rows. */
  poseGlass(key: string, m: readonly number[]) {
    const o = this.glassGroup?.children.find((c) => c.name === key);
    if (o) this.placeGlass(o, m), this.render();
  }
  /** Everything setGlass shows, in view: its middle, square on to a side when asked. */
  frameGlass(eye: Vec3) {
    if (!this.glassGroup) return;
    const box = new THREE.Box3().setFromObject(this.glassGroup), size = box.getSize(new THREE.Vector3());
    const across = this.canvas.clientHeight / Math.max(1, this.canvas.clientWidth);
    this.setCamera(box.getCenter(new THREE.Vector3()), new THREE.Vector3(...eye).normalize(), Math.max(size.length() * 0.42, size.length() * 0.62 * across));
  }
  /** The glass under the mouse, if the body is not in front of it. */
  pickGlass(event: { clientX: number; clientY: number }): { key: string; at: Vec3 } | null {
    if (!this.glassGroup) return null;
    const hit = this.pick(event);
    this.ray.firstHitOnly = false;
    const o = this.ray.ray.origin, glass = this.ray.intersectObjects(this.glassGroup.children, true).find((h) => h.object.userData.glass);
    if (!glass || (hit && hit.point.distanceTo(o) < glass.distance - 0.01)) return null;
    return { key: glass.object.userData.glass, at: glass.point.toArray() as Vec3 };
  }

  /** The glass under the mouse, if the body is not in front of it. */
  pickPane(event: { clientX: number; clientY: number }): { key: string; side: string; at: Vec3 } | null {
    if (!this.panes) return null;
    const hit = this.pick(event);
    this.ray.firstHitOnly = false;
    const o = this.ray.ray.origin;
    const pane = this.ray.intersectObjects(this.panes.children, false).find((h) => h.object.userData.pane);
    if (!pane || (hit && hit.point.distanceTo(o) < pane.distance - this.size * 0.004)) return null;
    return { key: pane.object.userData.pane, side: pane.object.userData.side ?? '', at: pane.point.toArray() as Vec3 };
  }

  /** Can this spot on the outside be seen: it faces the view, and nothing of the body is in front. */
  sees(p: Vec3, normal: Vec3, least = 0.1, half = 0): boolean {
    const n = new THREE.Vector3(...normal).normalize(), at = new THREE.Vector3(...p);
    const to = new THREE.Vector3(), cam = this.halves?.[half]?.cam ?? this.camera;
    if (cam !== this.perspective) cam.getWorldDirection(to).negate();
    else to.copy(cam.position).sub(at).normalize();
    if (n.dot(to) < least || !this.body) return n.dot(to) >= least;
    const off = this.size * 0.007;
    this.ray.set(at.addScaledVector(n, off * 0.7).addScaledVector(to, off * 0.5), to);
    this.ray.firstHitOnly = true;
    return !this.bothSides(() => this.ray.intersectObject(this.body!, false)).length;
  }

  /** The view square on to a place: half is what shows from the middle to the top (mm). */
  squareOn(at: Vec3, normal: Vec3, half: number) {
    const n = new THREE.Vector3(...normal).normalize(), to = new THREE.Vector3(...at);
    if (Math.abs(n.z) > 0.995) n.set(-0.1, 0, Math.sign(n.z)).normalize();
    this.setCamera(to, n, half);
  }
  private setCamera(to: THREE.Vector3, eye: THREE.Vector3, half: number) {
    this.setSplit(null);
    this.camera.up.set(0, 0, 1);
    this.orthoHalf = half;
    this.ortho.zoom = 1;
    this.fitOrtho();
    this.camera.position.copy(to).addScaledVector(eye, this.camera === this.ortho ? this.size * 4 : half / Math.tan(THREE.MathUtils.degToRad(this.perspective.fov / 2)));
    this.camera.lookAt(to);
    this.makeControls();
    this.controls.target.copy(to);
    this.controls.update();
    this.render();
  }
  /** The view from here: the middle, the way it is looked at from, and half of what shows from top to bottom (mm). */
  look(v: HalfView) {
    this.setCamera(new THREE.Vector3(...v.to), new THREE.Vector3(...v.eye).normalize(), v.half);
  }
  /** Where the view stands, to come back to with goBack. */
  standing() {
    if (this.halves) {
      const { cam, to, half } = this.halves[this.inHalf]!;
      return { to: to.clone(), eye: cam.position.clone().sub(to).normalize(), half: half / cam.zoom };
    }
    const half = this.camera === this.ortho ? this.orthoHalf / this.ortho.zoom : this.camera.position.distanceTo(this.controls.target) * Math.tan(THREE.MathUtils.degToRad(this.perspective.fov / 2));
    return { to: this.controls.target.clone(), eye: this.camera.position.clone().sub(this.controls.target).normalize(), half };
  }
  goBack(v: { to: THREE.Vector3; eye: THREE.Vector3; half: number }) {
    this.setCamera(v.to, v.eye, v.half);
  }
  /** Turn the car so that this way of facing shows, unless it does already. */
  turnTo(facing: Vec3) {
    const f = new THREE.Vector3(...facing).normalize(), v = this.standing();
    if (f.dot(v.eye) > 0.35 || !this.box) return;
    this.view('3d');
    const now = this.standing();
    this.setCamera(now.to, f, now.half);
  }

  // Where a point in the scene is on screen, in page pixels.
  screenOf(p: Vec3, half = 0): ScreenPoint {
    const r = this.canvas.getBoundingClientRect(), h = this.halves?.[half];
    if (h) {
      const v = new THREE.Vector3(...p).project(h.cam);
      return { x: r.left + ((v.x + 1) / 4 + half / 2) * r.width, y: r.top + ((1 - v.y) / 2) * r.height, behind: false };
    }
    const v = new THREE.Vector3(...p).project(this.camera);
    return { x: r.left + ((v.x + 1) / 2) * r.width, y: r.top + ((1 - v.y) / 2) * r.height, behind: v.z > 1 };
  }

  // Added parts printed on their own: see-through violet, where they go.
  setExtras(mesh: Mesh | null) {
    if (this.extras) {
      this.scene.remove(this.extras);
      this.extras.geometry.dispose();
      this.extras.material.dispose();
      this.extras = null;
    }
    if (mesh) {
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(mesh.positions, 3));
      geo.setIndex(new THREE.BufferAttribute(mesh.indices, 1));
      geo.computeVertexNormals();
      this.extras = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ color: 0x9b8cff, transparent: true, opacity: 0.6, roughness: 0.6, depthWrite: false }));
      this.extras.renderOrder = 17;
      this.scene.add(this.extras);
    }
    this.render();
  }

  // The stepped Hollow's preview: what of the body goes (orange, seen through
  // the outside), and each opening's block (see-through, in its own colour).
  showHollow(goes: Mesh | null, blocks: { mesh: Mesh; color: number }[] | null) {
    if (!this.hollowGroup) {
      this.hollowGroup = new THREE.Group();
      this.scene.add(this.hollowGroup);
    }
    for (const o of this.hollowGroup.children as Disposable[]) {
      o.geometry?.dispose();
      o.material?.dispose();
    }
    this.hollowGroup.clear();
    const add = (m: Mesh, material: THREE.Material, order: number) => {
      if (!m.indices.length) return;
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(m.positions, 3));
      geo.setIndex(new THREE.BufferAttribute(m.indices, 1));
      geo.computeVertexNormals();
      const mesh = new THREE.Mesh(geo, material);
      mesh.renderOrder = order;
      this.hollowGroup!.add(mesh);
    };
    if (goes) add(goes, new THREE.MeshBasicMaterial({ color: 0xf08a2c, transparent: true, opacity: 0.55, depthTest: false, depthWrite: false, side: THREE.DoubleSide }), 21);
    for (const b of blocks ?? []) add(b.mesh, new THREE.MeshStandardMaterial({ color: b.color, transparent: true, opacity: 0.45, roughness: 0.7, depthWrite: false, side: THREE.DoubleSide }), 18);
    this.render();
  }

  // Brush outline at the cursor.
  brushRing(hit: PickHit | null, radius: number) {
    if (!this.ring) {
      this.ring = new THREE.Mesh(
        new THREE.RingGeometry(0.92, 1, 48),
        new THREE.MeshBasicMaterial({ color: 0xffffff, side: THREE.DoubleSide, depthTest: false, transparent: true, opacity: 0.9 }),
      );
      this.ring.renderOrder = 11;
      this.scene.add(this.ring);
    }
    this.ring.visible = !!hit;
    if (hit) {
      this.ring.position.copy(hit.point);
      this.ring.scale.setScalar(radius);
      this.ring.lookAt(hit.point.clone().add(hit.normal));
    }
    this.render();
  }
}

function inside(x: number, y: number, poly: Vec2[]) {
  let hit = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i], [xj, yj] = poly[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) hit = !hit;
  }
  return hit;
}
