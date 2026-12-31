// The geometry worker's line to the native engine (Anvil 2.0). The desktop
// side hands each new geometry worker a message port that leads to its own
// engine program; the engine stops when the worker does (Stop, or a crash).
import { EngineClient, encodeFrame } from './client.ts';

let client: EngineClient | null = null;
// Writes to the engine past the client: a cancel, which gets no answer.
let post: (bytes: Uint8Array) => void = () => {};
// The steps the engine runs itself (its hello), as Anvil moves over.
let ported: ReadonlySet<string> = new Set();
let portedQueries: ReadonlySet<string> = new Set();
// Anvil runs only as a desktop app, so a port always comes: the first jobs wait
// for it (and the engine's hello), at most half a minute.
let portCame: () => void = () => {};
let ready: Promise<void> = new Promise<void>((res) => {
  portCame = res;
  const t = setTimeout(() => {
    if (!client) state = { running: false, why: 'Anvil\'s engine did not start. Restart Anvil.' };
    res();
  }, 30_000);
  (t as { unref?: () => void }).unref?.();
});
let state: { running: boolean; why: string } = { running: false, why: 'Not connected yet.' };
// Told when the engine stops on its own (a crash), so the page can start a new one.
let onClosed: (why: string) => void = () => {};
export function whenEngineCloses(fn: (why: string) => void) {
  onClosed = fn;
}

/** No engine comes (the page could not start one): jobs stop waiting. */
export function noEnginePort(why: string) {
  state = { running: false, why };
  portCame();
}

/** Takes the port the page passed on from the desktop side. */
export function attachEnginePort(port: MessagePort) {
  // Copied, not transferred: Electron's side of the port drops transferred buffers.
  const send = (bytes: Uint8Array) => port.postMessage(bytes), c = new EngineClient({ send });
  port.onmessage = ({ data }: MessageEvent<Uint8Array | { closed: string }>) => {
    if (data instanceof Uint8Array) c.receive(data);
    else if (data && typeof data === 'object' && 'closed' in data) {
      c.closed(data.closed);
      if (client === c) {
        client = null;
        state = { running: false, why: data.closed };
        onClosed(data.closed);
      }
    }
  };
  port.start();
  client = c;
  post = send;
  state = { running: true, why: '' };
  const hello = c.hello().then(
    (h) => void ((ported = new Set(h.steps ?? [])), (portedQueries = new Set(h.queries ?? []))),
    () => void ((ported = new Set()), (portedQueries = new Set())),
  );
  ready = hello;
  void hello.then(portCame);
}

// ------------------------------------------------------------ Stop, for one job

/** What the engine was asked: a step's kind, or a question's name. */
export interface Asked {
  op: 'step' | 'query';
  name: string;
  /** The page's number of the job it was for. */
  job: number;
}
/** One job of the page, by its number (the worker's own message id). */
interface Job {
  id: number;
  stopped: boolean;
  /** What of it the engine has not answered yet. */
  open: Set<Asked>;
  /** Its answer is given at once: it was stopped. */
  end(): void;
}
const jobs = new Map<number, Job>();
// The job whose method starts right now: the engine it takes is its own.
let starting: Job | null = null;

/** It was stopped. gone: nobody may remember it as this step's own fault (geometry/engine.ts, replaySteps). */
export class StoppedError extends Error {
  gone = true;
  stopped = true;
  constructor() {
    super('Stopped.');
  }
}

// A stopped job that the engine still works on, as the tool has not come to a place where it can stop: told after a moment.
const LATE = 2000;
const late = new Set<Asked>();
let onLate: (what: Asked | null) => void = () => {};
export function whenEngineLate(fn: (what: Asked | null) => void) {
  onLate = fn;
}
const tellLate = () => onLate([...late][0] ?? null);

/** The engine for one job: its steps and questions carry the job's number, and none is asked once it was stopped. */
function engineOf(c: EngineClient, job: Job | null): EngineClient {
  if (!job) return c;
  const own = Object.create(c) as EngineClient;
  // (What only takes a moment, or lets go of a solid, is always done.)
  own.request = async (op, args = {}, buffers = []) => {
    if (op !== 'step' && op !== 'query') {
      const r = await c.request(op, args, buffers);
      // (The figures of a body end a build: a stopped one must not go on to its end.)
      if (job.stopped && op === 'about') throw new StoppedError();
      return r;
    }
    if (job.stopped) throw new StoppedError();
    const asked: Asked = { op, name: String(op === 'step' ? args.type : args.name), job: job.id };
    job.open.add(asked);
    try {
      // (A step that was done all the same is kept: it need not be done again.)
      return await c.request(op, { ...args, job: job.id }, buffers);
    } catch (e) {
      throw job.stopped ? new StoppedError() : e;
    } finally {
      job.open.delete(asked);
      if (late.delete(asked)) tellLate();
    }
  };
  return own;
}

/**
 * Runs one job so that stopJob can end it. start takes its engine (nativeEngine, engineFor) before it
 * waits for anything: what is asked of that engine belongs to the job.
 */
export function asJob<T>(id: number, start: () => T | Promise<T>): Promise<T> {
  const job: Job = { id, stopped: false, open: new Set(), end: () => {} };
  const ended = new Promise<never>((_, no) => (job.end = () => no(new StoppedError())));
  jobs.set(id, job);
  starting = job;
  let work: Promise<T>;
  try {
    work = Promise.resolve(start());
  } catch (e) {
    work = Promise.reject(e);
  } finally {
    starting = null;
  }
  return Promise.race([work, ended]).finally(() => jobs.delete(id));
}

/**
 * Ends one job; the engine and the bodies in it stay. The job answers at once that it was stopped. The
 * engine ends its part at the next stopPoint of that tool (engine/src/stopjob.h); a tool without one
 * works on to its end, and the next step or long question waits for that (whenEngineLate says so).
 */
export function stopJob(id: number) {
  const job = jobs.get(id);
  if (!job) return;
  job.stopped = true;
  if (client) post(encodeFrame({ op: 'cancel', job: id }));
  job.end();
  const t = setTimeout(() => {
    if (!job.open.size) return;
    for (const asked of job.open) late.add(asked);
    tellLate();
  }, LATE);
  (t as { unref?: () => void }).unref?.();
}

/** The engine, or null when there is none (not in the desktop app, or it stopped). */
export function nativeEngine(): EngineClient | null {
  return client && engineOf(client, starting);
}

/** The steps the engine runs itself; waits for its first answer. */
export async function nativeSteps(): Promise<ReadonlySet<string>> {
  await ready;
  return client ? ported : new Set();
}

/** The engine, if it answers this question itself (queries.cpp); waits for its first answer. */
export async function engineFor(query: string): Promise<EngineClient | null> {
  const job = starting;
  await ready;
  return client && portedQueries.has(query) ? engineOf(client, job) : null;
}

export function engineState() {
  return state;
}
