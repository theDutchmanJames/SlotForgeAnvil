// Make solid: a hollow body, or one single skin, made one solid. The engine does
// it and works out the preview (engine/src/solid.cpp); here is what goes to it and
// what comes back.
import type { Mesh } from './types.ts';

/** For the panel: which triangles go (faces[f] = 1), how many, their share of the area and the wall found (0: no inside, only openings to close). Or what is wrong. */
export type SolidPreview =
  | { faces: Uint8Array; wall: number; gone: number; share: number; error?: undefined }
  | { error: string; faces?: undefined; wall?: undefined; gone?: undefined; share?: undefined };
/** bottom: a height to cut the underside off flat at, or null to close it at the lowest point of its edge. */
export interface SolidParams {
  bottom?: number | null;
}
/** What Make solid did: triangles removed, the wall, openings closed, loose pieces taken up into it, pockets of air filled. */
export interface SolidInfo {
  removed: number;
  wall: number;
  closed: number;
  inside: number;
  pocketsFilled: number;
  /** 'rebuilt': the closed surface was too torn to be one solid as it stood. */
  how: 'exact' | 'rebuilt';
  /** It was inside out. */
  turned?: boolean;
}
export interface SolidResult extends Mesh {
  info: SolidInfo;
}
