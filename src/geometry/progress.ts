// How far the work in hand has got, for the progress bar. The worker listens
// (onProgress) and passes it on to the page; long work says where it is
// (progress) and splits itself into parts (part), each a share of the bar.
// With nobody listening (the tests, the tools) it costs nothing.

/** Where the work is: done, 0 to 1 of the whole; label, what it is doing. */
export interface Progress {
  done: number;
  label: string;
}
type Sink = (p: Progress) => void;

let sink: Sink | null = null;
// The share of the bar the current part fills, and its name.
let from = 0,
  to = 1,
  prefix = '';

/** Listen to the progress of the work that follows (null: stop listening). */
/** The sink now set, so a job can clear only its own. */
export function progressSink(): Sink | null {
  return sink;
}

export function onProgress(fn: Sink | null) {
  sink = fn;
  from = 0;
  to = 1;
  prefix = '';
}

/** The work in hand is this far (0 to 1) through the current part, doing this. */
export function progress(done: number, label = '') {
  if (!sink) return;
  const d = Math.max(0, Math.min(1, done));
  sink({ done: from + (to - from) * d, label: [prefix, label].filter(Boolean).join(': ') });
}

/** Run a part of the work, filling the share of the current part from a to b (0 to 1), under a name of its own. */
export function part<T>(a: number, b: number, name: string | null, run: () => T): T {
  if (!sink) return run();
  const was = [from, to, prefix] as const;
  const span = to - from;
  from = was[0] + span * a;
  to = was[0] + span * b;
  if (name != null) prefix = name;
  progress(0);
  try {
    return run();
  } finally {
    [from, to, prefix] = was;
  }
}
