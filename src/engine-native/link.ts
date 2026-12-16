// The geometry worker's line to the native engine (Anvil 2.0). The desktop
// side hands each new geometry worker a message port that leads to its own
// engine program; the engine stops when the worker does (Stop, or a crash).
import { EngineClient } from './client.ts';

let client: EngineClient | null = null;
// The steps the engine runs itself (its hello), as Anvil moves over.
let ported: ReadonlySet<string> = new Set();
let portedQueries: ReadonlySet<string> = new Set();
let ready: Promise<void> = Promise.resolve();
let state: { running: boolean; why: string } = { running: false, why: 'Not connected yet.' };

/** Takes the port the page passed on from the desktop side. */
export function attachEnginePort(port: MessagePort) {
  const c = new EngineClient({
    // Copied, not transferred: Electron's side of the port drops transferred buffers.
    send: (bytes) => port.postMessage(bytes),
  });
  port.onmessage = ({ data }: MessageEvent<Uint8Array | { closed: string }>) => {
    if (data instanceof Uint8Array) c.receive(data);
    else if (data && typeof data === 'object' && 'closed' in data) {
      c.closed(data.closed);
      if (client === c) {
        client = null;
        state = { running: false, why: data.closed };
      }
    }
  };
  port.start();
  client = c;
  state = { running: true, why: '' };
  ready = c.hello().then(
    (h) => void ((ported = new Set(h.steps ?? [])), (portedQueries = new Set(h.queries ?? []))),
    () => void ((ported = new Set()), (portedQueries = new Set())),
  );
}

/** The engine, or null when there is none (not in the desktop app, or it stopped). */
export function nativeEngine(): EngineClient | null {
  return client;
}

/** The steps the engine runs itself; waits for its first answer. */
export async function nativeSteps(): Promise<ReadonlySet<string>> {
  await ready;
  return client ? ported : new Set();
}

/** The engine, if it answers this question itself (queries.cpp); waits for its first answer. */
export async function engineFor(query: string): Promise<EngineClient | null> {
  await ready;
  return client && portedQueries.has(query) ? client : null;
}

export function engineState() {
  return state;
}
