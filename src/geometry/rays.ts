// Shooting rays at the model, for "which side is outside" and wall thickness.
import { BufferAttribute, BufferGeometry, DoubleSide, Ray, Vector3 } from 'three';
import { MeshBVH } from 'three-mesh-bvh';
import type { Vec3 } from './types.ts';

/** Distance to the first surface along dir, or Infinity. */
export type RayCast = (origin: ArrayLike<number>, dir: ArrayLike<number>) => number;
/** The first surface along a ray: its distance t, and its normal n as the triangle is wound. */
export interface FacingHit {
  t: number;
  n: Vec3;
  /** The triangle hit (its number in the mesh). */
  f: number;
}
export type RayCastFacing = (origin: ArrayLike<number>, dir: ArrayLike<number>) => FacingHit | null;
/** How many surfaces a ray passes through. */
export type RayCount = (origin: ArrayLike<number>, dir: ArrayLike<number>) => number;
/** A triangle's centre, unit normal (null when it has no area) and area. */
export interface FaceFrame {
  centre: Vec3;
  normal: Vec3 | null;
  area: number;
}

export function rayCaster(positions: Float32Array, indices: ArrayLike<number>): RayCast {
  const geo = new BufferGeometry();
  geo.setAttribute('position', new BufferAttribute(positions, 3));
  // The tree reorders its index; give it a copy.
  geo.setIndex(new BufferAttribute(Uint32Array.from(indices), 1));
  const bvh = new MeshBVH(geo);
  const ray = new Ray();
  const o = new Vector3(), d = new Vector3();
  // Distance to the first surface along dir, or Infinity.
  return (origin, dir) => {
    ray.set(o.set(origin[0], origin[1], origin[2]), d.set(dir[0], dir[1], dir[2]));
    const hit = bvh.raycastFirst(ray, DoubleSide);
    return hit ? hit.distance : Infinity;
  };
}

// As rayCaster, with the facing of the surface hit: { t, n } (n as the
// triangle is wound), or null.
export function rayCasterFacing(positions: Float32Array, indices: ArrayLike<number>): RayCastFacing {
  const geo = new BufferGeometry();
  geo.setAttribute('position', new BufferAttribute(positions, 3));
  geo.setIndex(new BufferAttribute(Uint32Array.from(indices), 1));
  // Indirect: the triangles keep their order, so a hit's number is the mesh's own.
  const bvh = new MeshBVH(geo, { indirect: true });
  const ray = new Ray();
  const o = new Vector3(), d = new Vector3();
  return (origin, dir) => {
    ray.set(o.set(origin[0], origin[1], origin[2]), d.set(dir[0], dir[1], dir[2]));
    const hit = bvh.raycastFirst(ray, DoubleSide);
    return hit ? { t: hit.distance, n: [hit.face!.normal.x, hit.face!.normal.y, hit.face!.normal.z], f: hit.faceIndex! } : null;
  };
}

// How many surfaces a ray passes through: odd means the start is inside a closed body.
export function rayCounter(positions: Float32Array, indices: ArrayLike<number>): RayCount {
  const geo = new BufferGeometry();
  geo.setAttribute('position', new BufferAttribute(positions, 3));
  geo.setIndex(new BufferAttribute(Uint32Array.from(indices), 1));
  const bvh = new MeshBVH(geo);
  const ray = new Ray();
  const o = new Vector3(), d = new Vector3();
  return (origin, dir) => {
    ray.set(o.set(origin[0], origin[1], origin[2]), d.set(dir[0], dir[1], dir[2]));
    return bvh.raycast(ray, DoubleSide).length;
  };
}

/** The nearest point of the surface to a point: how far, where, and the facing of its triangle as wound. */
export interface Nearest {
  d: number;
  at: Vec3;
  n: Vec3;
  /** The corners of the triangle it is on. */
  tri: [number, number, number];
}
/** The nearest point, or null when there is none within max (if given). */
export type NearestPoint = (point: ArrayLike<number>, max?: number) => Nearest | null;

export function nearestPoint(positions: Float32Array, indices: ArrayLike<number>): NearestPoint {
  const geo = new BufferGeometry();
  geo.setAttribute('position', new BufferAttribute(positions, 3));
  geo.setIndex(new BufferAttribute(Uint32Array.from(indices), 1));
  const bvh = new MeshBVH(geo);
  const index = geo.index!.array;
  const q = new Vector3();
  const target = { point: new Vector3(), distance: 0, faceIndex: 0 };
  return (point, max = Infinity) => {
    q.set(point[0], point[1], point[2]);
    if (!bvh.closestPointToPoint(q, target, 0, max)) return null;
    const f = target.faceIndex;
    const { normal } = faceFrame(positions, index, f);
    return { d: target.distance, at: [target.point.x, target.point.y, target.point.z], n: normal ?? [0, 0, 0], tri: [index[f * 3], index[f * 3 + 1], index[f * 3 + 2]] };
  };
}

export function faceFrame(positions: ArrayLike<number>, indices: ArrayLike<number>, f: number): FaceFrame {
  const a = indices[f * 3] * 3, b = indices[f * 3 + 1] * 3, c = indices[f * 3 + 2] * 3;
  const centre = [0, 1, 2].map((k) => (positions[a + k] + positions[b + k] + positions[c + k]) / 3) as Vec3;
  const u = [0, 1, 2].map((k) => positions[b + k] - positions[a + k]);
  const v = [0, 1, 2].map((k) => positions[c + k] - positions[a + k]);
  const n: Vec3 = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
  const l = Math.hypot(...n);
  return { centre, normal: l ? (n.map((x) => x / l) as Vec3) : null, area: l / 2 };
}

// Spread samples over a list of faces without randomness (results repeat).
export function sampleFaces<T>(faces: T[], count: number): T[] {
  if (faces.length <= count) return faces;
  const out: T[] = [];
  const step = faces.length / count;
  for (let i = 0; i < count; i++) out.push(faces[Math.floor(i * step)]);
  return out;
}
