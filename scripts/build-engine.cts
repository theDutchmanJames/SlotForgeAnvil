'use strict';
// npm run engine: builds Anvil's native geometry engine (engine/) with CMake
// and puts the program in engine/bin/<platform>-<arch>/, where the desktop
// side and the tests look for it, and where packaging picks it up.
// Needs CMake and a C++ compiler (Windows: Visual Studio Build Tools with C++).
// Pass --arch=x64 or --arch=arm64 on macOS to build for the other processor.
const { execFileSync }: typeof import('node:child_process') = require('node:child_process');
const fs: typeof import('node:fs') = require('node:fs');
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
cmake(['--build', build, '--config', 'Release', '--parallel']);

const built = [path.join(build, 'Release', exe), path.join(build, exe)].find(p => fs.existsSync(p));
if (!built) throw new Error(`The engine build finished but ${exe} was not found in ${build}.`);
const out = path.join(root, 'bin', `${process.platform}-${arch}`);
fs.mkdirSync(out, { recursive: true });
fs.copyFileSync(built, path.join(out, exe));
console.log(`Anvil engine: ${path.join(out, exe)}`);
