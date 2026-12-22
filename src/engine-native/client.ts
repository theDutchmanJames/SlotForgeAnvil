// Anvil's side of the native engine (Anvil 2.0): frames requests for
// anvil-engine and matches its replies, over any byte pipe. The message
// format is in engine/PROTOCOL.md. Solids stay in the engine as handles.

export type Header = Record<string, unknown>;
export interface Reply {
  header: Header;
  buffers: ArrayBuffer[];
}

/** A byte pipe to the engine: send writes bytes, and the pipe calls receive with each chunk it reads. */
export interface Pipe {
  send(bytes: Uint8Array): void;
}

const pad8 = (n: number) => (n + 7) & ~7;

/** One frame: header length, buffer count, buffer lengths, header, buffers (each padded to 8 bytes). */
export function encodeFrame(header: Header, buffers: ArrayBufferView[] = []): Uint8Array {
  const json = new TextEncoder().encode(JSON.stringify(header));
  let size = 8 + 8 * buffers.length + pad8(json.length);
  for (const b of buffers) size += pad8(b.byteLength);
  const out = new Uint8Array(size);
  const view = new DataView(out.buffer);
  view.setUint32(0, json.length, true);
  view.setUint32(4, buffers.length, true);
  buffers.forEach((b, i) => view.setBigUint64(8 + 8 * i, BigInt(b.byteLength), true));
  let at = 8 + 8 * buffers.length;
  out.set(json, at);
  at += pad8(json.length);
  for (const b of buffers) {
    out.set(new Uint8Array(b.buffer, b.byteOffset, b.byteLength), at);
    at += pad8(b.byteLength);
  }
  return out;
}

/** Collects bytes as they arrive and hands back each complete frame. */
export class FrameReader {
  private chunks: Uint8Array[] = [];
  private have = 0;

  push(chunk: Uint8Array, onFrame: (reply: Reply) => void) {
    this.chunks.push(chunk);
    this.have += chunk.byteLength;
    for (;;) {
      const size = this.frameSize();
      if (size === null || this.have < size) return;
      const bytes = this.take(size);
      onFrame(decodeFrame(bytes));
    }
  }

  private peek(n: number): DataView | null {
    if (this.have < n) return null;
    if (this.chunks[0].byteLength < n) {
      const all = this.take(this.have);
      this.chunks = [all];
      this.have = all.byteLength;
    }
    const c = this.chunks[0];
    return new DataView(c.buffer, c.byteOffset, n);
  }

  private frameSize(): number | null {
    const head = this.peek(8);
    if (!head) return null;
    const h = head.getUint32(0, true);
    const n = head.getUint32(4, true);
    const lens = this.peek(8 + 8 * n);
    if (!lens) return null;
    let size = 8 + 8 * n + pad8(h);
    for (let i = 0; i < n; i++) size += pad8(Number(lens.getBigUint64(8 + 8 * i, true)));
    return size;
  }

  private take(n: number): Uint8Array {
    const out = new Uint8Array(n);
    let at = 0;
    while (at < n) {
      const c = this.chunks[0];
      const use = Math.min(c.byteLength, n - at);
      out.set(c.subarray(0, use), at);
      at += use;
      if (use === c.byteLength) this.chunks.shift();
      else this.chunks[0] = c.subarray(use);
    }
    this.have -= n;
    return out;
  }
}

/** Reads one whole frame. Each buffer comes back as its own ArrayBuffer (8-byte aligned, ready for Float64Array). */
export function decodeFrame(bytes: Uint8Array): Reply {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const h = view.getUint32(0, true);
  const n = view.getUint32(4, true);
  const lens: number[] = [];
  for (let i = 0; i < n; i++) lens.push(Number(view.getBigUint64(8 + 8 * i, true)));
  let at = 8 + 8 * n;
  const header = JSON.parse(new TextDecoder().decode(bytes.subarray(at, at + h))) as Header;
  at += pad8(h);
  const buffers = lens.map(len => {
    const b = bytes.slice(at, at + len).buffer;
    at += pad8(len);
    return b;
  });
  return { header, buffers };
}

export class EngineError extends Error {
  /** The engine has stopped (not a step that failed): such an error must not be remembered. */
  gone = false;
}
function goneError(why: string) {
  const e = new EngineError(why);
  e.gone = true;
  return e;
}

/** Talks to one running engine. Requests are answered in order. */
export class EngineClient {
  private nextId = 1;
  private waiting = new Map<number, { resolve: (r: Reply) => void; reject: (e: Error) => void }>();
  private reader = new FrameReader();
  // Why the engine stopped, once it has: every later request fails at once with it.
  private gone: string | null = null;

  private pipe: Pipe;

  constructor(pipe: Pipe) {
    this.pipe = pipe;
  }

  /** Give the client every chunk of bytes the engine writes. */
  receive(chunk: Uint8Array) {
    this.reader.push(chunk, reply => {
      const id = Number(reply.header.id);
      const w = this.waiting.get(id);
      if (!w) return;
      this.waiting.delete(id);
      if (typeof reply.header.error === 'string') w.reject(new EngineError(reply.header.error));
      else w.resolve(reply);
    });
  }

  /** The engine stopped: every request still waiting fails. */
  closed(why: string) {
    this.gone = why;
    for (const w of this.waiting.values()) w.reject(goneError(why));
    this.waiting.clear();
  }

  request(op: string, args: Header = {}, buffers: ArrayBufferView[] = []): Promise<Reply> {
    if (this.gone !== null) return Promise.reject(goneError(this.gone));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.waiting.set(id, { resolve, reject });
      this.pipe.send(encodeFrame({ ...args, id, op }, buffers));
    });
  }

  async hello() {
    return (await this.request('hello')).header as { version: string; manifold: string; cores: number; steps: string[]; queries: string[] };
  }

  /** One of Anvil's steps, run in the engine: the mesh in, the new mesh and the step's info out. */
  async step(type: string, params: unknown, tape: unknown, mesh: { positions: Float32Array; indices: Uint32Array }) {
    const r = await this.request('step', { type, params, tape: tape ?? [] }, [mesh.positions, mesh.indices]);
    const info = r.header.info as object | null | undefined;
    return { positions: new Float32Array(r.buffers[0]), indices: new Uint32Array(r.buffers[1]), ...(info ? { info } : {}) };
  }

  /** A closed solid from 64-bit positions and triangles; fails if it is not closed. */
  async solid(positions: Float64Array, triangles: Uint32Array) {
    const r = await this.request('solid', {}, [positions, triangles]);
    return r.header.handle as number;
  }

  /** One convex hull per run of points (starts: the first point of each). */
  async hulls(points: Float64Array, starts: Uint32Array) {
    const r = await this.request('hulls', {}, [points, starts]);
    return new Uint32Array(r.buffers[0]);
  }

  /** A question about a body (engine/src/queries.cpp): its answer, and any buffers that come with it. */
  async query(name: string, mesh: { positions: Float32Array; indices: Uint32Array }, params: object = {}) {
    const r = await this.request('query', { name, params }, [mesh.positions, mesh.indices]);
    return { value: r.header.value as unknown, buffers: r.buffers };
  }

  async union(handles: ArrayLike<number>) {
    return (await this.request('union', {}, [Uint32Array.from(handles)])).header.handle as number;
  }

  async subtract(a: number, handles: ArrayLike<number>) {
    return (await this.request('subtract', { a }, [Uint32Array.from(handles)])).header.handle as number;
  }

  async intersect(handles: ArrayLike<number>) {
    return (await this.request('intersect', {}, [Uint32Array.from(handles)])).header.handle as number;
  }

  async mesh(handle: number) {
    const r = await this.request('mesh', { handle });
    return { positions: new Float64Array(r.buffers[0]), triangles: new Uint32Array(r.buffers[1]) };
  }

  async info(handle: number) {
    return (await this.request('info', { handle })).header as {
      tris: number;
      verts: number;
      volume: number;
      area: number;
      genus: number;
      empty: boolean;
    };
  }

  async free(handles: ArrayLike<number>) {
    if (handles.length) await this.request('free', {}, [Uint32Array.from(handles)]);
  }

  async stats() {
    return (await this.request('stats')).header as { solids: number; memory: number; peakMemory: number };
  }

  async quit() {
    await this.request('quit');
  }
}
