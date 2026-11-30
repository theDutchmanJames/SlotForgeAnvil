'use strict';
// The library kept in folders on disk (Settings → Library). The page names
// a folder only by its full path, and only folders the user picked are used:
// every path the page sends is checked to lie inside one of them. Only
// chassis files (.anvilchassis) and STL files are read, written or removed.
import type { Dirent } from 'node:fs';
const fs: typeof import('node:fs/promises') = require('node:fs/promises');
const path: typeof import('node:path') = require('node:path');

const KINDS = ['.anvilchassis', '.stl'];
const MAX_FILES = 5000;

/** Where the library is kept: the main folder (null: inside Anvil) and extra folders. */
export interface FolderConfig {
  main: string | null;
  extra: string[];
}
/** A file or folder in a library folder: its folder, and its path inside it ("/" between folders). */
export interface LibraryEntry {
  root: string;
  rel: string;
}

class LibraryFolders {
  declare file: string;
  declare config: FolderConfig;
  constructor(profile: string) {
    this.file = path.join(profile, 'library-folders.json');
    this.config = { main: null, extra: [] };
  }

  async load() {
    try {
      const c = JSON.parse(await fs.readFile(this.file, 'utf8')); // untrusted: a file on disk, checked below
      this.config = {
        main: typeof c.main === 'string' ? c.main : null,
        extra: Array.isArray(c.extra) ? c.extra.filter((p: unknown) => typeof p === 'string') : [],
      };
    } catch {}
    return this.config;
  }

  async save() {
    await fs.mkdir(path.dirname(this.file), { recursive: true });
    await fs.writeFile(this.file, JSON.stringify(this.config, null, 2));
    return this.config;
  }

  get() {
    return this.config;
  }

  async setMain(dir: string | null) {
    this.config.main = dir ? path.resolve(dir) : null;
    this.config.extra = this.config.extra.filter((p) => p !== this.config.main);
    return this.save();
  }

  async addExtra(dir: string) {
    const d = path.resolve(dir);
    if (d !== this.config.main && !this.config.extra.includes(d)) this.config.extra.push(d);
    return this.save();
  }

  async forget(dir: string) {
    this.config.extra = this.config.extra.filter((p) => p !== dir);
    return this.save();
  }

  roots(): string[] {
    return [this.config.main, ...this.config.extra].filter((p): p is string => Boolean(p));
  }

  // The full path of rel inside root, or an error: root must be a folder the
  // user picked, and rel must stay inside it.
  // root and rel come from the page: untrusted, so both are checked here.
  inside(root: unknown, rel: unknown, file = true) {
    if (typeof root !== 'string' || !this.roots().includes(root)) throw Error('That folder is not one of the library folders.');
    if (typeof rel !== 'string' || rel.includes('\0') || path.isAbsolute(rel) || /^[a-z]:/i.test(rel)) throw Error('Not a path in the library.');
    const full = path.resolve(root, rel);
    const back = path.relative(root, full);
    if (!back || back.startsWith('..') || path.isAbsolute(back)) throw Error('Not a path in the library.');
    if (file && !KINDS.includes(path.extname(full).toLowerCase())) throw Error('Only chassis and STL files are kept in the library.');
    return full;
  }

  // Every chassis and STL file in the folders, and every folder, with paths
  // relative to their library folder ("/" between folders).
  async scan() {
    const files: (LibraryEntry & { mtime: number })[] = [], dirs: LibraryEntry[] = [], missing: string[] = [];
    for (const root of this.roots()) {
      try {
        await fs.access(root);
      } catch {
        missing.push(root);
        continue;
      }
      const walk = async (dir: string, rel: string, depth: number): Promise<void> => {
        if (depth > 8 || files.length > MAX_FILES) return;
        let list: Dirent[];
        try {
          list = await fs.readdir(dir, { withFileTypes: true });
        } catch {
          return;
        }
        for (const e of list) {
          if (e.name.startsWith('.')) continue;
          const r = rel ? `${rel}/${e.name}` : e.name;
          const full = path.join(dir, e.name);
          if (e.isDirectory()) {
            dirs.push({ root, rel: r });
            await walk(full, r, depth + 1);
          } else if (e.isFile() && KINDS.includes(path.extname(e.name).toLowerCase())) {
            try {
              files.push({ root, rel: r, mtime: (await fs.stat(full)).mtimeMs });
            } catch {}
          }
        }
      };
      await walk(root, '', 0);
    }
    return { files, dirs, missing };
  }

  async read(root: unknown, rel: unknown) {
    return new Uint8Array(await fs.readFile(this.inside(root, rel)));
  }

  // Writes a file; unless it replaces its own earlier file, a name already
  // taken gets " (2)" and so on. Returns where it went and its time.
  async write(root: unknown, rel: unknown, bytes: Uint8Array, replace = false) {
    let full = this.inside(root, rel);
    await fs.mkdir(path.dirname(full), { recursive: true });
    if (!replace) {
      const ext = path.extname(full), base = full.slice(0, -ext.length);
      for (let n = 2; n < 1000; n++) {
        try {
          await fs.access(full);
        } catch {
          break;
        }
        full = `${base} (${n})${ext}`;
      }
    }
    const temp = `${full}.${process.pid}.part`;
    await fs.writeFile(temp, bytes);
    await fs.rename(temp, full);
    return { rel: path.relative(root as string, full).split(path.sep).join('/'), mtime: (await fs.stat(full)).mtimeMs };
  }

  async remove(root: unknown, rel: unknown) {
    try {
      await fs.unlink(this.inside(root, rel));
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
    }
  }

  async mkdir(root: unknown, rel: unknown) {
    await fs.mkdir(this.inside(root, rel, false), { recursive: true });
  }

  // A folder goes only when nothing is left in it but empty folders.
  async removeDir(root: unknown, rel: unknown) {
    const full = this.inside(root, rel, false);
    const empty = async (dir: string): Promise<boolean> => {
      let list: Dirent[];
      try {
        list = await fs.readdir(dir, { withFileTypes: true });
      } catch {
        return false;
      }
      for (const e of list) if (!e.isDirectory() || !(await empty(path.join(dir, e.name)))) return false;
      await fs.rmdir(dir);
      return true;
    };
    return empty(full);
  }
}

/** What `require('./library-folders.cts')` returns. */
export type LibraryFoldersModule = { LibraryFolders: typeof LibraryFolders };
module.exports = { LibraryFolders };
