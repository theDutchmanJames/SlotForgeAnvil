'use strict';
// npm run engine: builds Anvil's native geometry engine (engine/) with CMake
// and puts the program in engine/bin/<platform>-<arch>/, where the desktop
// side and the tests look for it, and where packaging picks it up.
// Needs CMake and a C++ compiler (Windows: Visual Studio Build Tools with C++).
// Pass --arch=x64 or --arch=arm64 on macOS to build for the other processor.
const { execFileSync }: typeof import('node:child_process') = require('node:child_process');
const fs: typeof import('node:fs') = require('node:fs');
const os: typeof import('node:os') = require('node:os');
const path: typeof import('node:path') = require('node:path');

const root = path.join(__dirname, '..', 'engine');
const arch = process.argv.find(a => a.startsWith('--arch='))?.slice(7) ?? process.arch;
const build = path.join(root, 'build', `${process.platform}-${arch}`);
const exe = process.platform === 'win32' ? 'anvil-engine.exe' : 'anvil-engine';

function cmake(args: string[]) {
  const winCmake = 'C:\\Program Files\\CMake\\bin\\cmake.exe';
  const bin = process.platform === 'win32' && fs.existsSync(winCmake) ? winCmake : 'cmake';
  execFileSync(bin, args, { stdio: 'inherit' });
}

const configure = ['-S', root, '-B', build, '-DCMAKE_BUILD_TYPE=Release'];
if (process.platform === 'darwin') configure.push(`-DCMAKE_OSX_ARCHITECTURES=${arch === 'x64' ? 'x86_64' : 'arm64'}`, '-DCMAKE_OSX_DEPLOYMENT_TARGET=12.0');
if (process.platform === 'win32') configure.push('-A', arch === 'arm64' ? 'ARM64' : 'x64');
cmake(configure);
// A number, or make starts every file at once; about 3 GB for each.
const jobs = Math.max(1, Math.min(os.cpus().length, Math.floor(os.totalmem() / 3e9)));
cmake(['--build', build, '--config', 'Release', '--parallel', String(jobs)]);

const built = [path.join(build, 'Release', exe), path.join(build, exe)].find(p => fs.existsSync(p));
if (!built) throw new Error(`The engine build finished but ${exe} was not found in ${build}.`);
const out = path.join(root, 'bin', `${process.platform}-${arch}`);
fs.mkdirSync(out, { recursive: true });
// Windows keeps a program that is running locked against writing, but lets it be renamed:
// an engine still in use (the app, a test) moves aside and is cleared away by a later build.
for (const f of fs.readdirSync(build))
  if (f.startsWith(`${exe}.old-`)) {
    try {
      fs.unlinkSync(path.join(build, f));
    } catch {
      // (still running)
    }
  }
const target = path.join(out, exe);
try {
  fs.copyFileSync(built, target);
} catch (e) {
  if (process.platform !== 'win32' || !fs.existsSync(target)) throw e;
  fs.renameSync(target, path.join(build, `${exe}.old-${process.pid}`));
  fs.copyFileSync(built, target);
}
console.log(`Anvil engine: ${path.join(out, exe)}`);
