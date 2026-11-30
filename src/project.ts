// @ts-nocheck (typed in a later phase, see docs/typescript-plan.md)
// A project is the imported file plus the list of steps taken on it.
// Everything else (the shape you see) is rebuilt from these.

export const FORMAT = 'slotforge-anvil-project';
// The newest project format this Anvil reads. Version 2 adds body shaping: an
// older Anvil refuses such a file instead of skipping the step and exporting
// the wrong shape. Projects without it are still written as version 1, so
// older Anvils keep opening them.
// Version 3 adds tilt, lean and mirror to Orient, which an older Anvil would
// skip without a word; version 4 adds Smooth scan; version 5 adds where a
// window's glass sits (outside, set in, set back, its own thickness);
// version 6 adds Hollow's Clean out the inside.
export const VERSION = 9;
const glassUsed = (s) => s.type === 'windows' && (s.params.windows ?? []).some((w) => (w.glass && w.glass !== 'inside') || w.depth > 0 || w.thick > 0);
export const fileVersion = (p) =>
  p.steps.some((s) => s.type === 'mounts' && (s.params.tabs ?? []).some((t) => t.kind === 'afx'))
    ? 9
    : p.steps.some((s) => s.type === 'scale' && s.params.along)
    ? 8
    : p.steps.some((s) => s.type === 'tape')
    ? 7
    : p.steps.some((s) => s.type === 'hollow' && s.params.clean)
    ? 6
    : p.steps.some(glassUsed)
    ? 5
    : p.steps.some((s) => s.type === 'scansmooth')
    ? 4
    : p.steps.some((s) => s.type === 'orient' && (s.params.tilt || s.params.lean || s.params.mirror))
      ? 3
      : p.steps.some((s) => s.type === 'bodyshape')
        ? 2
        : 1;

let counter = 0;
export const newId = () => `s${Date.now().toString(36)}${(counter++).toString(36)}`;

export function newProject(fileName, bytes, guess) {
  return {
    name: fileName.replace(/\.stl$/i, '') || 'New body',
    units: 'mm',
    mirror: true,
    protect: true, // Protect the outside
    print: { ...DEFAULT_PRINT },
    chassis: null,
    chassisMesh: null, // { fileName, bytes }: a chassis STL shown as the ghost
    parts: {}, // added parts' files: { [id]: { fileName, bytes } }
    buck: null, // buck settings (the buck itself is made on request, never stored)
    lenses: null, // light lens settings (the same)
    source: { fileName, bytes },
    steps: [{ id: newId(), type: 'orient', enabled: true, params: { front: guess.front, up: guess.up, turn: guess.turn ?? 0, tilt: guess.tilt ?? 0, lean: guess.lean ?? 0 } }],
  };
}

// How the body will be printed: sets default walls and the weight estimate.
export const DEFAULT_PRINT = { process: 'resin', material: 'resin', nozzle: 0.4 };
export const MATERIALS = {
  resin: { name: 'Resin (standard)', density: 1.15, process: 'resin' },
  tough: { name: 'Resin (tough / ABS-like)', density: 1.12, process: 'resin' },
  pla: { name: 'PLA', density: 1.24, process: 'fdm' },
  petg: { name: 'PETG', density: 1.27, process: 'fdm' },
  abs: { name: 'ABS / ASA', density: 1.05, process: 'fdm' },
};
export const PRINT_WALLS = {
  resin: { wall: 1.0, top: 0.7, min: 0.6 },
  fdm: { wall: 1.2, top: 0.8, min: 0.8 },
};

export const STEP_NAMES = {
  bodyshape: 'Body shaping',
  orient: 'Orient',
  scale: 'Scale',
  slice: 'Slice',
  cutoff: 'Cut off',
  delete: 'Delete selection',
  floor: 'Floor line',
  hollow: 'Hollow',
  hammer: 'Hammer',
  stretch: 'Stretch',
  arches: 'Wheel arches',
  guidecut: 'Guide room',
  posts: 'Posts',
  mounts: 'Tabs',
  windows: 'Windows',
  smooth: 'Smooth',
  addpart: 'Add part',
  tape: 'Masking tape',
  repair: 'Light fix',
  fill: 'Close openings',
  solid: 'Make solid',
  rebuild: 'Rebuild',
  symmetrize: 'Symmetrize',
  panellines: 'Panel lines',
  text: 'Text',
  interior: 'Interior',
  lights: 'LED lights',
  reduce: 'Reduce',
  scansmooth: 'Smooth scan',
};

// ------------------------------------------------------------ units

export function fmtLen(mm, units, digits) {
  if (!Number.isFinite(mm)) return '–';
  if (units === 'in') return `${(mm / 25.4).toFixed(digits ?? 3)} in`;
  return `${mm.toFixed(digits ?? (Math.abs(mm) >= 100 ? 1 : 2))} mm`;
}
export const toUnits = (mm, units) => (units === 'in' ? mm / 25.4 : mm);
export const fromUnits = (v, units) => (units === 'in' ? v * 25.4 : v);

// ------------------------------------------------------------ undo / redo

export function createHistory(limit = 60) {
  const past = [],
    future = [];
  return {
    push(state) {
      past.push(state);
      if (past.length > limit) past.shift();
      future.length = 0;
    },
    undo(current) {
      if (!past.length) return null;
      future.push(current);
      return past.pop();
    },
    redo(current) {
      if (!future.length) return null;
      past.push(current);
      return future.pop();
    },
    clear() {
      past.length = future.length = 0;
    },
    get canUndo() {
      return past.length > 0;
    },
    get canRedo() {
      return future.length > 0;
    },
  };
}

// What undo restores: everything except the imported file.
export const snapshot = (p) =>
  JSON.stringify({ name: p.name, units: p.units, mirror: p.mirror, protect: p.protect !== false, print: p.print, chassis: p.chassis ?? null, buck: p.buck ?? null, lenses: p.lenses ?? null, variants: p.variants ?? [], steps: p.steps });
export function restore(project, snap) {
  const s = JSON.parse(snap);
  return { ...project, name: s.name, units: s.units, mirror: s.mirror, protect: s.protect !== false, print: s.print ?? { ...DEFAULT_PRINT }, chassis: s.chassis ?? null, buck: s.buck ?? null, lenses: s.lenses ?? null, variants: s.variants ?? [], steps: s.steps };
}

// ------------------------------------------------------------ project files

function toBase64(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000)
    s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(s);
}
function fromBase64(text) {
  const s = atob(text);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

export function encodeProjectFile(p) {
  return JSON.stringify({
    format: FORMAT,
    version: fileVersion(p),
    name: p.name,
    units: p.units,
    mirror: p.mirror,
    protect: p.protect !== false,
    print: p.print,
    chassis: p.chassis ?? null,
    buck: p.buck ?? null,
    lenses: p.lenses ?? null,
    variants: p.variants ?? [],
    parts: Object.fromEntries(Object.entries(p.parts ?? {}).map(([id, f]) => [id, { fileName: f.fileName, stl: toBase64(new Uint8Array(f.bytes)) }])),
    chassisMesh: p.chassisMesh ? { fileName: p.chassisMesh.fileName, stl: toBase64(new Uint8Array(p.chassisMesh.bytes)) } : null,
    source: { fileName: p.source.fileName, stl: toBase64(new Uint8Array(p.source.bytes)) },
    steps: p.steps,
  });
}

export function decodeProjectFile(text) {
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw Error('This is not an Anvil project file.');
  }
  if (data?.format !== FORMAT) throw Error('This is not an Anvil project file.');
  if (!(data.version <= VERSION)) throw Error('This project was made by a newer Anvil. Update Anvil to open it.');
  if (!Array.isArray(data.steps) || typeof data.source?.stl !== 'string')
    throw Error('This project file is damaged.');
  return {
    name: String(data.name || 'Body'),
    units: data.units === 'in' ? 'in' : 'mm',
    mirror: data.mirror !== false,
    protect: data.protect !== false,
    print: { ...DEFAULT_PRINT, ...(data.print ?? {}) },
    chassis: data.chassis ?? null,
    buck: data.buck ?? null,
    lenses: data.lenses ?? null,
    variants: Array.isArray(data.variants) ? data.variants : [],
    parts: Object.fromEntries(Object.entries(data.parts ?? {}).map(([id, f]) => [id, { fileName: String(f.fileName || 'part.stl'), bytes: fromBase64(f.stl).buffer }])),
    chassisMesh: data.chassisMesh?.stl ? { fileName: String(data.chassisMesh.fileName || 'chassis.stl'), bytes: fromBase64(data.chassisMesh.stl).buffer } : null,
    source: { fileName: String(data.source.fileName || 'model.stl'), bytes: fromBase64(data.source.stl).buffer },
    steps: data.steps,
  };
}

// ------------------------------------------------------------ autosave (this device)
// Every body you work on is kept here under its own id: the whole project in
// "bodies", and a light record (name, picture, facts) in "list" for Home.
// They have a database of their own. The library shares "slotforge-anvil"
// (store "projects", key "library"), which before Home also held the one last
// body under "current": that body moves over once, and that store and the
// library's key are never touched here.

const DB = 'slotforge-anvil-bodies',
  BODIES = 'bodies',
  LIST = 'list';
export const bodyId = () => `b${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
const record = (p) => ({ name: p.name, units: p.units, mirror: p.mirror, protect: p.protect !== false, print: p.print, chassis: p.chassis ?? null, chassisMesh: p.chassisMesh ?? null, buck: p.buck ?? null, lenses: p.lenses ?? null, variants: p.variants ?? [], parts: p.parts ?? {}, source: p.source, steps: p.steps });
const sizeOf = (p) => (p.source?.bytes?.byteLength ?? 0) + Object.values(p.parts ?? {}).reduce((n, f) => n + (f.bytes?.byteLength ?? 0), 0) + (p.chassisMesh?.bytes?.byteLength ?? 0);
// The light record Home shows.
export function listing(id, p, extra = {}) {
  return {
    id,
    name: p.name || 'Body',
    fileName: p.source?.fileName ?? '',
    steps: p.steps.length,
    chassis: p.chassis?.name ?? null,
    size: sizeOf(p),
    saved: Date.now(),
    ...extra,
  };
}
function openDB() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => {
      req.result.createObjectStore(BODIES);
      req.result.createObjectStore(LIST);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}
// The last body from before Home, read from the shared database the way the
// library opens it (same version, same store), then its key alone removed.
function oldStore(mode, fn) {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open('slotforge-anvil', 1);
    req.onupgradeneeded = () => req.result.createObjectStore('projects');
    req.onerror = () => reject(req.error);
    req.onsuccess = () => {
      const db = req.result;
      const tx = db.transaction('projects', mode);
      const r = fn(tx.objectStore('projects'));
      tx.oncomplete = () => (db.close(), resolve(r?.result));
      tx.onerror = tx.onabort = () => (db.close(), reject(tx.error));
    };
  });
}
let moved = null;
function moveOld() {
  moved ??= (async () => {
    const old = await oldStore('readonly', (s) => s.get('current'));
    if (!old?.source?.bytes || !Array.isArray(old.steps)) return;
    const id = bodyId();
    await run([BODIES, LIST], 'readwrite', (tx) => {
      tx.objectStore(BODIES).put(record(old), id);
      tx.objectStore(LIST).put({ ...listing(id, old), saved: old.saved ?? Date.now(), opened: old.saved ?? Date.now() }, id);
    });
    await oldStore('readwrite', (s) => s.delete('current'));
  })().catch(() => {});
  return moved;
}
async function run(stores, mode, fn) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(stores, mode);
    const req = fn(tx);
    tx.oncomplete = () => {
      db.close();
      resolve(req?.result);
    };
    tx.onerror = tx.onabort = () => {
      db.close();
      reject(tx.error);
    };
  });
}
// Keep a body (p.id must be set). extra: { thumb } and the like, kept in its
// listing; unchanged: true keeps the time it was last changed.
export async function saveLocal(p, { unchanged = false, ...extra } = {}) {
  const old = (await run([LIST], 'readonly', (tx) => tx.objectStore(LIST).get(p.id))) ?? {};
  const saved = unchanged && old.saved ? old.saved : Date.now();
  return run([BODIES, LIST], 'readwrite', (tx) => {
    tx.objectStore(BODIES).put(record(p), p.id);
    tx.objectStore(LIST).put({ ...old, ...listing(p.id, p), saved, opened: old.opened ?? Date.now(), ...extra }, p.id);
  });
}
// Every kept body, last changed first (light records, no model files).
export async function listLocal() {
  await moveOld();
  const l = await run([LIST], 'readonly', (tx) => tx.objectStore(LIST).getAll());
  return (l ?? []).sort((a, b) => b.saved - a.saved);
}
export async function loadLocal(id) {
  const p = await run([BODIES], 'readonly', (tx) => tx.objectStore(BODIES).get(id));
  return p?.source?.bytes && Array.isArray(p.steps) ? { ...p, id } : null;
}
export const touchLocal = (id) =>
  run([LIST], 'readwrite', (tx) => {
    const s = tx.objectStore(LIST), g = s.get(id);
    g.onsuccess = () => g.result && s.put({ ...g.result, opened: Date.now() }, id);
  });
export const removeLocal = (id) =>
  run([BODIES, LIST], 'readwrite', (tx) => {
    tx.objectStore(BODIES).delete(id);
    tx.objectStore(LIST).delete(id);
  });
