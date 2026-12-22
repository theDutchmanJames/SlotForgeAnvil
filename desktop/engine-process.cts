'use strict';
// Starts SlotForge Anvil's native geometry engine (engine/, Anvil 2.0) and
// keeps it running: the desktop side and the tests both use this. The engine
// talks over its standard input and output (engine/PROTOCOL.md); its log, on
// standard error, is passed to onLog.
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
const { spawn }: typeof import('node:child_process') = require('node:child_process');
const fs: typeof import('node:fs') = require('node:fs');
const path: typeof import('node:path') = require('node:path');

const EXE = process.platform === 'win32' ? 'anvil-engine.exe' : 'anvil-engine';

/**
 * Where the engine program is: in a packaged app, resources/engine; while
 * developing, engine/bin/<platform>-<arch> (written by npm run engine).
 */
function enginePath(resourcesPath?: string): string {
  const tried: string[] = [];
  const places = [
    ...(resourcesPath ? [path.join(resourcesPath, 'engine', EXE)] : []),
    path.join(__dirname, '..', 'engine', 'bin', `${process.platform}-${process.arch}`, EXE),
  ];
  for (const p of places) {
    tried.push(p);
    if (fs.existsSync(p)) return p;
  }
  throw new Error(`Anvil's engine was not found. Looked in:\n${tried.join('\n')}\nBuild it with npm run engine.`);
}

interface EngineProcessOptions {
  /** The packaged app's resources folder (process.resourcesPath), when packaged. */
  resourcesPath?: string;
  /** Each chunk of bytes the engine writes. */
  onData: (chunk: Uint8Array) => void;
  /** The engine stopped (crashed, or was stopped); the reason in words. */
  onExit?: (why: string) => void;
  onLog?: (line: string) => void;
}

/** One running engine program. */
class EngineProcess {
  private child: ChildProcessWithoutNullStreams;
  readonly exe: string;
  private stopping = false;

  constructor(opts: EngineProcessOptions) {
    this.exe = enginePath(opts.resourcesPath);
    this.child = spawn(this.exe, [], { stdio: 'pipe', windowsHide: true });
    this.child.stdout.on('data', (chunk: Buffer) => opts.onData(new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength)));
    let log = '';
    this.child.stderr.setEncoding('utf8');
    this.child.stderr.on('data', (text: string) => {
      log += text;
      let nl: number;
      while ((nl = log.indexOf('\n')) >= 0) {
        opts.onLog?.(log.slice(0, nl).trimEnd());
        log = log.slice(nl + 1);
      }
    });
    this.child.stdin.on('error', () => {}); // reported through 'close'
    this.child.on('error', e => opts.onExit?.(`The engine could not start: ${e.message}`));
    // 'close', not 'exit': its last answer has been read by then.
    this.child.on('close', (code, signal) => {
      if (this.stopping) opts.onExit?.('The engine was stopped.');
      else opts.onExit?.(`The engine stopped unexpectedly (${signal ?? `exit code ${code}`}).`);
    });
  }

  send(bytes: Uint8Array) {
    this.child.stdin.write(bytes);
  }

  get pid() {
    return this.child.pid;
  }

  /** Ends it at once (Anvil quitting): a long step would not notice its input closing. */
  kill() {
    this.stopping = true;
    if (this.child.exitCode === null) this.child.kill();
  }

  /** Stops the engine (it is also stopped when Anvil quits). */
  stop() {
    this.stopping = true;
    this.child.stdin.end();
    setTimeout(() => this.child.exitCode === null && this.child.kill(), 2000).unref();
  }
}

module.exports = { EngineProcess, enginePath };
export type EngineProcessModule = { EngineProcess: typeof EngineProcess; enginePath: typeof enginePath };
