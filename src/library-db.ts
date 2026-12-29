// Anvil's library: one SQLite database. It holds chassis and your own post
// types; tyres, presets and rule sets join it later. These functions take an open
// sql.js database, so the same code runs in the app and in Node tests.

import type { Database, SqlJsStatic } from 'sql.js';
import { readGlassSet } from './geometry/glass.ts';
import type { GlassSetData } from './geometry/glass.ts';
import { readLampSet } from './geometry/lamplist.ts';
import { readSizes } from './geometry/windowlist.ts';
import type { WindowSizes } from './geometry/windowlist.ts';
import type { LampSizeSet } from './geometry/lamplist.ts';
import { readMeasures } from './geometry/masterhollow.ts';
import type { MasterMeasures } from './geometry/masterhollow.ts';
import type { Chassis } from './project.ts';

/** A chassis as the library lists it. */
export interface ChassisRow {
  id: string;
  name: string;
  data: Chassis;
  stlName: string | null;
  updated: number;
  root: string;
  folder: string;
}
/** One of your own post types. */
export interface PostType {
  name: string;
  kind?: string;
  outer?: number;
  hole?: number;
  depth?: number;
  fillet?: number;
}
/** Where an add-on part was last placed. */
export type PartPlace = Record<string, unknown>;
/** An add-on part as the library lists it. */
export interface PartRow {
  id: string;
  name: string;
  stlName: string;
  data: { place?: PartPlace };
  root: string;
  folder: string;
}
/** A folder: root '' is the library itself, or an extra folder on disk. */
export interface Folder {
  root: string;
  path: string;
}
/** Model bytes as they come in: a file's ArrayBuffer, or bytes already read. */
export type StlBytes = ArrayBuffer | Uint8Array;

export const LIBRARY_VERSION = 1;
export const CHASSIS_FORMAT = 'slotforge-anvil-chassis';

const SCHEMA = [
  'CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY NOT NULL, value TEXT NOT NULL)',
  // data: the chassis numbers as JSON. stl: the chassis's own file, if it has one.
  'CREATE TABLE IF NOT EXISTS chassis (id TEXT PRIMARY KEY NOT NULL, name TEXT NOT NULL, data TEXT NOT NULL, stl BLOB, stl_name TEXT, updated INTEGER NOT NULL)',
  // Your own post types (the post editor). data: the sizes as JSON.
  'CREATE TABLE IF NOT EXISTS post_types (id TEXT PRIMARY KEY NOT NULL, name TEXT NOT NULL, data TEXT NOT NULL, updated INTEGER NOT NULL)',
  // Your own measurements for the Master Hollow, under a name. data: MasterMeasures as JSON.
  'CREATE TABLE IF NOT EXISTS hollow_sets (id TEXT PRIMARY KEY NOT NULL, name TEXT NOT NULL, data TEXT NOT NULL, updated INTEGER NOT NULL)',
  // Your own sizes for the glass, under a name. data: GlassSetData as JSON.
  'CREATE TABLE IF NOT EXISTS glass_sets (id TEXT PRIMARY KEY NOT NULL, name TEXT NOT NULL, data TEXT NOT NULL, updated INTEGER NOT NULL)',
  // Your own sizes for the lamps and LEDs, under a name. data: LampSizeSet as JSON.
  'CREATE TABLE IF NOT EXISTS lamp_sets (id TEXT PRIMARY KEY NOT NULL, name TEXT NOT NULL, data TEXT NOT NULL, updated INTEGER NOT NULL)',
  // Your own sizes for the windows, under a name. data: WindowSizes as JSON.
  'CREATE TABLE IF NOT EXISTS window_sets (id TEXT PRIMARY KEY NOT NULL, name TEXT NOT NULL, data TEXT NOT NULL, updated INTEGER NOT NULL)',
  // Add-on parts (wings, scoops, drivers): their STL and how they were last placed.
  'CREATE TABLE IF NOT EXISTS parts (id TEXT PRIMARY KEY NOT NULL, name TEXT NOT NULL, stl BLOB NOT NULL, stl_name TEXT NOT NULL, data TEXT NOT NULL, updated INTEGER NOT NULL)',
  // Folders, also empty ones. root: '' for the library itself (inside Anvil,
  // or the folder on disk it is kept in), or an extra folder on disk.
  'CREATE TABLE IF NOT EXISTS folders (root TEXT NOT NULL, path TEXT NOT NULL, PRIMARY KEY (root, path))',
  // Files and folders on disk to take away at the next write (removed or moved).
  'CREATE TABLE IF NOT EXISTS gone (root TEXT NOT NULL, rel TEXT NOT NULL, dir INTEGER NOT NULL, PRIMARY KEY (root, rel))',
];

// Where each chassis and part is: root and folder (see folders); file: its
// file on disk ("root" + newline + path), fstamp: that file's time when last
// read or written; dirty: changed since it was last written to disk.
const PLACE_COLUMNS = [
  ['root', "TEXT NOT NULL DEFAULT ''"],
  ['folder', "TEXT NOT NULL DEFAULT ''"],
  ['file', 'TEXT'],
  ['fstamp', 'REAL'],
  ['dirty', 'INTEGER NOT NULL DEFAULT 1'],
];
export const ITEM_TABLES = { chassis: 'chassis', parts: 'parts' } as const;
export type ItemKind = keyof typeof ITEM_TABLES;

export function openLibrary(SQL: SqlJsStatic, bytes?: ArrayLike<number> | null): Database {
  const db = bytes ? new SQL.Database(bytes) : new SQL.Database();
  for (const s of SCHEMA) db.run(s);
  // Libraries from before folders: their chassis and parts get the columns.
  for (const table of Object.values(ITEM_TABLES)) {
    const have = new Set((db.exec(`PRAGMA table_info(${table})`)[0]?.values ?? []).map((r) => r[1]));
    for (const [name, type] of PLACE_COLUMNS) if (!have.has(name)) db.run(`ALTER TABLE ${table} ADD COLUMN ${name} ${type}`);
  }
  const v = db.exec("SELECT value FROM meta WHERE key = 'version'")[0]?.values[0]?.[0];
  if (v && Number(v) > LIBRARY_VERSION) {
    db.close();
    throw Error('This library was made by a newer Anvil. Update Anvil to use it.');
  }
  db.run("INSERT OR REPLACE INTO meta (key, value) VALUES ('version', ?)", [String(LIBRARY_VERSION)]);
  return db;
}

const newId = () => `c${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;

// The numbers of a chassis, without where it sits in one particular body.
export function chassisData(c: Chassis) {
  const { stl, libId, libRoot, libFolder, ...rest } = c;
  return { ...rest, stl: stl ? { fileName: stl.fileName, flip: !!stl.flip, ...(stl.origin === 'axle' ? { origin: 'axle' as const } : {}) } : undefined };
}

export function listChassis(db: Database): ChassisRow[] {
  const rows = db.exec('SELECT id, name, data, stl_name, updated, root, folder FROM chassis ORDER BY name COLLATE NOCASE')[0];
  return ((rows?.values ?? []) as [string, string, string, string | null, number, string, string][]).map(([id, name, data, stlName, updated, root, folder]) => ({
    id,
    name,
    data: JSON.parse(data),
    stlName: stlName ?? null,
    updated,
    root,
    folder,
  }));
}

export function readChassisStl(db: Database, id: string) {
  const r = db.exec('SELECT stl FROM chassis WHERE id = ?', [id])[0];
  return (r?.values[0]?.[0] ?? null) as Uint8Array | null;
}

// Saves a new chassis, or replaces the one with this id.
export function saveChassis(db: Database, chassis: Chassis, stlBytes: StlBytes | null = null, id: string | null = null) {
  const data = chassisData(chassis);
  const name = String(chassis.name || 'My chassis').trim() || 'My chassis';
  const key = id ?? newId();
  // A chassis saved again stays where it is.
  const [root, folder, file, fstamp] = (id && db.exec('SELECT root, folder, file, fstamp FROM chassis WHERE id = ?', [id])[0]?.values[0]) || [chassis.libRoot ?? '', chassis.libFolder ?? '', null, null];
  db.run('INSERT OR REPLACE INTO chassis (id, name, data, stl, stl_name, updated, root, folder, file, fstamp, dirty) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)', [
    key,
    name,
    JSON.stringify({ ...data, name }),
    stlBytes ? new Uint8Array(stlBytes) : null,
    stlBytes ? (chassis.stl?.fileName ?? 'chassis.stl') : null,
    Date.now(),
    root,
    folder,
    file,
    fstamp,
  ]);
  return key;
}

export function renameChassis(db: Database, id: string, name: string) {
  const row = listChassis(db).find((c) => c.id === id);
  if (!row) return;
  db.run('UPDATE chassis SET name = ?, data = ?, updated = ?, dirty = 1 WHERE id = ?', [name, JSON.stringify({ ...row.data, name }), Date.now(), id]);
}

export function deleteChassis(db: Database, id: string) {
  forget(db, 'chassis', id);
  db.run('DELETE FROM chassis WHERE id = ?', [id]);
}

// ------------------------------------------------------------ post types

const POST_FIELDS = ['kind', 'outer', 'hole', 'depth', 'fillet'] as const;
export function listPostTypes(db: Database): (PostType & { id: string })[] {
  const rows = db.exec('SELECT id, name, data FROM post_types ORDER BY name COLLATE NOCASE')[0];
  return ((rows?.values ?? []) as [string, string, string][]).map(([id, name, data]) => ({ id, ...JSON.parse(data), name }));
}
export function savePostType(db: Database, t: PostType, id: string | null = null) {
  const name = String(t.name || 'My post').trim() || 'My post';
  const data = Object.fromEntries(POST_FIELDS.map((k) => [k, t[k]]));
  const key = id ?? `p${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
  db.run('INSERT OR REPLACE INTO post_types (id, name, data, updated) VALUES (?, ?, ?, ?)', [key, name, JSON.stringify(data), Date.now()]);
  return key;
}
export function deletePostType(db: Database, id: string) {
  db.run('DELETE FROM post_types WHERE id = ?', [id]);
}

// ------------------------------------------------------------ saved measurements (Master Hollow)

export type HollowSet = MasterMeasures & { id: string; name: string };
export function listHollowSets(db: Database): HollowSet[] {
  const rows = db.exec('SELECT id, name, data FROM hollow_sets ORDER BY name COLLATE NOCASE')[0];
  return ((rows?.values ?? []) as [string, string, string][]).flatMap(([id, name, data]) => {
    let d: unknown = null;
    try {
      d = JSON.parse(data);
    } catch {
      // (a damaged row is left out, the others stay)
    }
    const m = readMeasures(d);
    return m ? [{ ...m, id, name }] : [];
  });
}
const setName = (name: string) => {
  const n = name.trim().replace(/\s+/g, ' ');
  if (!n) throw Error('Give the settings a name.');
  if (n.toLowerCase() === 'usual') throw Error('Usual is the name of the settings Anvil starts with. Choose another name.');
  if (n.length > 60) throw Error('That name is too long.');
  return n;
};
// Saved again under a name that is there already, it replaces that one.
export function saveHollowSet(db: Database, name: string, { wall, own, edge, pockets, strip, seat }: MasterMeasures) {
  const n = setName(name);
  const id = listHollowSets(db).find((s) => s.name.toLowerCase() === n.toLowerCase())?.id ?? `h${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
  db.run('INSERT OR REPLACE INTO hollow_sets (id, name, data, updated) VALUES (?, ?, ?, ?)', [id, n, JSON.stringify({ wall, own, edge, pockets, ...(strip != null ? { strip } : {}), ...(seat ? { seat } : {}) }), Date.now()]);
  return id;
}
export function deleteHollowSet(db: Database, id: string) {
  db.run('DELETE FROM hollow_sets WHERE id = ?', [id]);
}

// ------------------------------------------------------------ saved sets (Glass)

export type GlassSet = GlassSetData & { id: string; name: string };
export function listGlassSets(db: Database): GlassSet[] {
  const rows = db.exec('SELECT id, name, data FROM glass_sets ORDER BY name COLLATE NOCASE')[0];
  return ((rows?.values ?? []) as [string, string, string][]).flatMap(([id, name, data]) => {
    let d: unknown = null;
    try {
      d = JSON.parse(data);
    } catch {
      // (a damaged row is left out, the others stay)
    }
    const s = readGlassSet(d);
    return s ? [{ ...s, id, name }] : [];
  });
}
// Saved again under a name that is there already, it replaces that one.
export function saveGlassSet(db: Database, name: string, set: GlassSetData) {
  const n = setName(name);
  const id = listGlassSets(db).find((s) => s.name.toLowerCase() === n.toLowerCase())?.id ?? `g${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
  db.run('INSERT OR REPLACE INTO glass_sets (id, name, data, updated) VALUES (?, ?, ?, ?)', [id, n, JSON.stringify(readGlassSet(set)), Date.now()]);
  return id;
}
export function deleteGlassSet(db: Database, id: string) {
  db.run('DELETE FROM glass_sets WHERE id = ?', [id]);
}

// ------------------------------------------------------------ saved sets (Lamps)

export type LampSet = LampSizeSet & { id: string; name: string };
export function listLampSets(db: Database): LampSet[] {
  const rows = db.exec('SELECT id, name, data FROM lamp_sets ORDER BY name COLLATE NOCASE')[0];
  return ((rows?.values ?? []) as [string, string, string][]).flatMap(([id, name, data]) => {
    let d: unknown = null;
    try {
      d = JSON.parse(data);
    } catch {
      // (a damaged row is left out, the others stay)
    }
    const s = readLampSet(d);
    return s ? [{ ...s, id, name }] : [];
  });
}
// Saved again under a name that is there already, it replaces that one.
export function saveLampSet(db: Database, name: string, set: LampSizeSet) {
  const n = setName(name);
  const id = listLampSets(db).find((s) => s.name.toLowerCase() === n.toLowerCase())?.id ?? `l${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
  db.run('INSERT OR REPLACE INTO lamp_sets (id, name, data, updated) VALUES (?, ?, ?, ?)', [id, n, JSON.stringify(readLampSet(set)), Date.now()]);
  return id;
}
export function deleteLampSet(db: Database, id: string) {
  db.run('DELETE FROM lamp_sets WHERE id = ?', [id]);
}

export type WindowSizesSet = WindowSizes & { id: string; name: string };
export function listWindowSets(db: Database): WindowSizesSet[] {
  const rows = db.exec('SELECT id, name, data FROM window_sets ORDER BY name COLLATE NOCASE')[0];
  return ((rows?.values ?? []) as [string, string, string][]).flatMap(([id, name, data]) => {
    let d: unknown = null;
    try {
      d = JSON.parse(data);
    } catch {
      // (a damaged row is left out, the others stay)
    }
    const s = readSizes(d);
    return s ? [{ ...s, id, name }] : [];
  });
}
// Saved again under a name that is there already, it replaces that one.
export function saveWindowSet(db: Database, name: string, set: WindowSizes) {
  const n = setName(name);
  const id = listWindowSets(db).find((s) => s.name.toLowerCase() === n.toLowerCase())?.id ?? `w${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
  db.run('INSERT OR REPLACE INTO window_sets (id, name, data, updated) VALUES (?, ?, ?, ?)', [id, n, JSON.stringify(readSizes(set)), Date.now()]);
  return id;
}
export function deleteWindowSet(db: Database, id: string) {
  db.run('DELETE FROM window_sets WHERE id = ?', [id]);
}

// ------------------------------------------------------------ add-on parts

export function listParts(db: Database): PartRow[] {
  const rows = db.exec('SELECT id, name, stl_name, data, root, folder FROM parts ORDER BY name COLLATE NOCASE')[0];
  return ((rows?.values ?? []) as [string, string, string, string, string, string][]).map(([id, name, stlName, data, root, folder]) => ({ id, name, stlName, data: JSON.parse(data), root, folder }));
}
export function readPartStl(db: Database, id: string) {
  return (db.exec('SELECT stl FROM parts WHERE id = ?', [id])[0]?.values[0]?.[0] ?? null) as Uint8Array | null;
}
export function savePart(db: Database, { name, fileName, bytes, place = {}, root = '', folder = '' }: { name?: string; fileName?: string; bytes: StlBytes; place?: PartPlace; root?: string; folder?: string }) {
  const id = `a${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
  db.run('INSERT INTO parts (id, name, stl, stl_name, data, updated, root, folder, dirty) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1)', [
    id,
    String(name || 'Part').trim() || 'Part',
    new Uint8Array(bytes),
    fileName || 'part.stl',
    JSON.stringify({ place }),
    Date.now(),
    root,
    folder,
  ]);
  return id;
}
export function deletePart(db: Database, id: string) {
  forget(db, 'parts', id);
  db.run('DELETE FROM parts WHERE id = ?', [id]);
}

// ------------------------------------------------------------ folders

// A file kept on disk goes from there too, at the next write.
function forget(db: Database, kind: ItemKind, id: string) {
  const file = db.exec(`SELECT file FROM ${ITEM_TABLES[kind]} WHERE id = ?`, [id])[0]?.values[0]?.[0] as string | null | undefined;
  if (file) {
    const [root, rel] = file.split('\n');
    db.run('INSERT OR REPLACE INTO gone (root, rel, dir) VALUES (?, ?, 0)', [root, rel]);
  }
}

// A folder's name as typed: one level, no characters a file system refuses.
export function folderName(name: unknown) {
  const n = String(name ?? '').trim().replace(/\s+/g, ' ');
  if (!n) throw Error('Give the folder a name.');
  if (/[\\/:*?"<>|]/.test(n) || n === '.' || n === '..' || /^[. ]|[. ]$/.test(n)) throw Error('A folder name cannot have \\ / : * ? " < > | in it, or start or end with a dot.');
  if (n.length > 80) throw Error('That folder name is too long.');
  return n;
}
const joinPath = (a: string, b: string) => (a ? `${a}/${b}` : b);
const parentOf = (p: string) => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '');

// Every folder: the empty ones and those things are in, with the folders round them.
export function listFolders(db: Database): Folder[] {
  const seen = new Map<string, Folder>();
  const add = (root: string, path: string) => {
    for (let p = path; p; p = parentOf(p)) seen.set(`${root}\n${p}`, { root, path: p });
  };
  for (const [root, path] of (db.exec('SELECT root, path FROM folders')[0]?.values ?? []) as [string, string][]) add(root, path);
  for (const table of Object.values(ITEM_TABLES)) for (const [root, folder] of (db.exec(`SELECT DISTINCT root, folder FROM ${table}`)[0]?.values ?? []) as [string, string][]) add(root, folder);
  return [...seen.values()].sort((a, b) => a.root.localeCompare(b.root) || a.path.localeCompare(b.path, undefined, { sensitivity: 'base' }));
}

export function addFolder(db: Database, root: string, parent: string, name: string) {
  const path = joinPath(parent, folderName(name));
  db.run('INSERT OR IGNORE INTO folders (root, path) VALUES (?, ?)', [root, path]);
  return path;
}

export function moveToFolder(db: Database, kind: ItemKind, id: string, folder: string) {
  db.run(`UPDATE ${ITEM_TABLES[kind]} SET folder = ?, dirty = 1 WHERE id = ?`, [folder, id]);
}

// Everything in folder `from` and below it moves to `to` (merging with what
// is there). Its folder on disk is taken away once empty.
function moveFolder(db: Database, root: string, from: string, to: string) {
  const under = `folder = ? OR substr(folder, 1, ?) = ?`;
  const args = [from, from.length + 1, `${from}/`];
  const re = (p: string) => to + p.slice(from.length);
  for (const table of Object.values(ITEM_TABLES)) {
    const rows = (db.exec(`SELECT id, folder FROM ${table} WHERE root = ? AND (${under})`, [root, ...args])[0]?.values ?? []) as [string, string][];
    for (const [id, folder] of rows) db.run(`UPDATE ${table} SET folder = ?, dirty = 1 WHERE id = ?`, [re(folder).replace(/^\//, ''), id]);
  }
  const dirs = db.exec(`SELECT path FROM folders WHERE root = ? AND (path = ? OR substr(path, 1, ?) = ?)`, [root, ...args])[0]?.values.map((r) => r[0] as string) ?? [];
  for (const d of dirs) {
    db.run('DELETE FROM folders WHERE root = ? AND path = ?', [root, d]);
    const n = re(d).replace(/^\//, '');
    if (n) db.run('INSERT OR IGNORE INTO folders (root, path) VALUES (?, ?)', [root, n]);
  }
  db.run('INSERT OR REPLACE INTO gone (root, rel, dir) VALUES (?, ?, 1)', [root, from]);
}

export function renameFolder(db: Database, root: string, path: string, name: string) {
  const to = joinPath(parentOf(path), folderName(name));
  if (to !== path) moveFolder(db, root, path, to);
  return to;
}

// Removing a folder keeps what is in it: that moves up one level.
export function removeFolder(db: Database, root: string, path: string) {
  moveFolder(db, root, path, parentOf(path));
}

// ------------------------------------------------------------ sharing one chassis as a file

const toBase64 = (bytes: Uint8Array) => {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000) as unknown as number[]);
  return btoa(s);
};
const fromBase64 = (text: string) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));

/**
 * Where the chassis sits under one body, for a file made for that body (by
 * Frame, or shared from a project). frontFromNose: the front axle behind the
 * body's front-most point, mm. The height is the chassis's own clearance
 * (body above the track). Anvil uses it in place of the arches it found.
 */
export interface ChassisPlacement {
  frontFromNose: number;
  /** The body's length, nose to tail, mm: on a body of another length the placement is not used. */
  bodyLength?: number;
}

export function encodeChassisFile(chassis: Chassis, stlBytes: StlBytes | null = null, placement: ChassisPlacement | null = null) {
  return JSON.stringify({
    format: CHASSIS_FORMAT,
    version: 1,
    chassis: chassisData(chassis),
    stl: stlBytes ? toBase64(new Uint8Array(stlBytes)) : null,
    ...(placement ? { placement: { frontFromNose: placement.frontFromNose, ...(placement.bodyLength != null ? { bodyLength: placement.bodyLength } : {}) } } : {}),
  });
}

export function decodeChassisFile(text: string): { chassis: Chassis; stl: Uint8Array | null; placement: ChassisPlacement | null } {
  // untrusted: a chassis file from disk, checked below as far as Anvil checks it.
  let d: any;
  try {
    d = JSON.parse(text);
  } catch {
    throw Error('This is not an Anvil chassis file.');
  }
  if (d?.format !== CHASSIS_FORMAT || typeof d.chassis !== 'object') throw Error('This is not an Anvil chassis file.');
  if (!(d.version <= 1)) throw Error('This chassis was made by a newer Anvil. Update Anvil to open it.');
  const c = d.chassis;
  for (const k of ['wheelbase', 'clearance']) if (!Number.isFinite(c[k])) throw Error('This chassis file is damaged.');
  for (const k of ['front', 'rear'])
    if (!['diameter', 'width', 'inOut'].every((f) => Number.isFinite(c[k]?.[f]))) throw Error('This chassis file is damaged.');
  if (c.stl && c.stl.origin !== 'axle') delete c.stl.origin;
  // Frame's design: kept only as Frame's own data, which Frame's builder checks
  // before it builds. Without a number for its version, it is left out.
  if (c.frame != null && !(typeof c.frame === 'object' && Number.isFinite(c.frame.version) && c.frame.design && typeof c.frame.design === 'object' && !Array.isArray(c.frame.design)))
    delete c.frame;
  // Post spots (from Frame): a spot Anvil cannot read is left out.
  if (c.posts != null)
    c.posts = Array.isArray(c.posts)
      ? c.posts
          .filter((p: any) => Number.isFinite(p?.along) && Number.isFinite(p?.side) && (p.top == null || Number.isFinite(p.top)))
          .map((p: any) => ({ along: p.along, side: Math.abs(p.side), ...(p.top != null ? { top: p.top } : {}) }))
      : [];
  const p = d.placement;
  if (p != null && (!Number.isFinite(p.frontFromNose) || (p.bodyLength != null && !(p.bodyLength > 0)))) throw Error('This chassis file is damaged.');
  const placement = p != null ? { frontFromNose: p.frontFromNose, ...(p.bodyLength != null ? { bodyLength: p.bodyLength } : {}) } : null;
  return { chassis: c, stl: d.stl ? fromBase64(d.stl) : null, placement };
}
