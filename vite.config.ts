import { defineConfig, searchForWorkspaceRoot } from 'vite';
import { viteSingleFile } from 'vite-plugin-singlefile';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

// Development only: anvil.local.json (never committed) may name folders of
// test car models (one path or a list), so the dev page can open one with ?open=/@fs/<path>.
// Test models are never copied into the project or into a build.
// untrusted: a local file, read as it is.
function localSettings(): { testModels?: string | string[] } {
  try {
    return existsSync('anvil.local.json')
      ? JSON.parse(readFileSync('anvil.local.json', 'utf8'))
      : {};
  } catch {
    return {};
  }
}
const local = localSettings();

const pkg = JSON.parse(readFileSync('package.json', 'utf8'));
const version: string = pkg.version;

// A build for release uses SlotForge Frame's chassis builder at the commit
// package.json pins (slotforgeFrame), as the macOS and Linux builds on GitHub
// do: Frame's folder beside Anvil must be at that commit, with no changes.
function checkFrame() {
  const want: string = pkg.slotforgeFrame?.commit ?? '';
  const git = (...args: string[]) => execFileSync('git', ['-C', '../Chassis', ...args], { encoding: 'utf8' }).trim();
  let head = '', dirty = '';
  try {
    head = git('rev-parse', 'HEAD');
    dirty = git('status', '--porcelain', '--', 'src');
  } catch {
    throw Error("SlotForge Frame was not found beside Anvil (../Chassis). Anvil builds Frame's chassis builder from it.");
  }
  if (!want || !head.startsWith(want)) throw Error(`SlotForge Frame beside Anvil is at ${head.slice(0, 7)}; package.json pins ${want.slice(0, 7) || 'nothing'}. Check out the pinned commit, or pin this one.`);
  if (dirty) throw Error(`SlotForge Frame beside Anvil has changes in src that are not committed: ${dirty}`);
}

export default defineConfig(({ command }) => {
  if (command === 'build') checkFrame();
  return {
    define: { __ANVIL_VERSION__: JSON.stringify(version) },
    // One offline page (dist/index.html) that the desktop shell shows.
    plugins: [viteSingleFile({ removeViteModuleLoader: true })],
    worker: { format: 'iife' },
    // Frame's builder and Anvil use one copy of the geometry library: Anvil's own.
    // Jivko Design's wheel inserts, which Frame includes with the designer's
    // permission, are left out of Anvil: Anvil never builds inserts.
    resolve: {
      dedupe: ['manifold-3d'],
      alias: [
        { find: /^\.\/jivko-meshes\.js$/, replacement: fileURLToPath(new URL('./src/frame-stand-ins/jivko-meshes.js', import.meta.url)) },
        { find: /^\.\/jivko\.js$/, replacement: fileURLToPath(new URL('./src/frame-stand-ins/jivko.js', import.meta.url)) },
      ],
    },
    build: { target: 'es2022', chunkSizeWarningLimit: 12000 },
    server: {
      fs: {
        allow: [
          searchForWorkspaceRoot(process.cwd()),
          // SlotForge Frame's chassis builder, shared from the project beside this one (src/frame-builder.ts).
          '../Chassis/src',
          ...[local.testModels ?? []].flat(),
        ],
      },
    },
  };
});
