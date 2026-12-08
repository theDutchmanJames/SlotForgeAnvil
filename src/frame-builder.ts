// SlotForge Frame's own chassis builder, shared, not copied: Anvil builds
// Frame's source as it is, from the Frame project beside this one
// (../Chassis). Everything Anvil uses of it comes through this file, so the
// link is in one place. Nothing here touches the page: it runs in a worker.
//
// A chassis from Frame carries its design; when a body post moves in Anvil,
// the design's body mounts move onto the posts and the chassis is built again,
// plate, beams, holes and all.
export { createEngine } from '../../Chassis/src/geometry/engine.ts';
export { cleanDesign, find, moveRear, newDesign, on, postsOffTongue, VERSION as FRAME_DESIGN_VERSION } from '../../Chassis/src/model.ts';
export { moveRearAxle } from '../../Chassis/src/onepiece.ts';
export { syncReferences } from '../../Chassis/src/feature-tools.ts';
export { anvilChassis, applyAnvilSpots } from '../../Chassis/src/anvil.ts';
