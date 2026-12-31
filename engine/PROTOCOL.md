# anvil-engine messages

Anvil and `anvil-engine` talk over the engine's standard input (requests) and
standard output (replies). The engine writes nothing else to standard output;
its log goes to standard error.

## A message

Every request and reply is one frame, all numbers little-endian:

| Bytes | What |
|---|---|
| 4 | `h`: length of the JSON header in bytes |
| 4 | `n`: number of binary buffers |
| 8 × n | length of each buffer in bytes |
| h, padded to 8 | the JSON header (UTF-8), then zero bytes up to a multiple of 8 |
| each buffer, padded to 8 | the buffer's bytes, then zero bytes up to a multiple of 8 |

Every buffer starts on a multiple of 8 from the start of the frame, so the
receiver can read 64-bit numbers in place.

## Requests and replies

A request header is `{"id": <number>, "op": "<name>", ...}`. The reply carries
the same `id`, and either the op's result or `{"error": "<text>"}`.

There are two lanes. The work (steps, long questions, solids) is done one
request after the other, in the order it arrives. Small requests are answered
beside that, so they never wait for a build or a long search: `hello`, `stats`,
`keep`, `about`, `drop`, `limit`, and the questions `hello` lists under
`quick`. An answer can therefore come before that of an earlier request.

## Bodies

A body is a mesh the engine keeps under a number. It is sent once; every step
and question after that names it: `"body": <number>` instead of the two
buffers. The body a step makes is kept as well, and its reply says its number.
The same mesh sent twice is one body with one number. A step or question can
name more bodies in its settings, as `"params": {"<setting>": {"body": <number>}}`.

Kept bodies, and what tools worked out about them, take memory up to a limit
(an eighth of the computer's, 1 to 4 GB, unless `limit` says otherwise). Over
it the ones used longest ago go; the last four always stay. A request that
names a body that went answers `{"error": ..., "gone": <number>}`: send the
mesh again. A number is never used for another body.

A body's positions are 32-bit floats (x, y, z per corner), as Anvil keeps
them. Triangles are 32-bit corner numbers, three per triangle.

| op | Request | Reply |
|---|---|---|
| `keep` | buffers: positions (f32), triangles | `body` |
| `about` | `body` (or buffers as `keep`) | `body`, `triangles`, `vertices`, `bounds` {`min`, `max`, `size`}, `openEdges`, `faultyEdges`, `parts`, and of a closed body `volume` (mm³) and `centre` (of weight). Buffer: per half-edge its partner (i32; -1 none, -2 more than one) |
| `step` | `type`, `params`, `tape`, `body` (or buffers) | `info`, `body`: the new one. Buffers: its positions and triangles |
| `query` | `name`, `params`, `body` (or buffers) | `value`, and buffers of its own |
| `drop` | buffer: numbers (u32), or `all: true` | `dropped` |
| `limit` | `bytes` | `bytes`: what is kept now |

## Stop, and the newest question

A `step` or `query` may carry `job`, the asker's own number for what it belongs
to. `{"op": "cancel", "job": <number>}` gets no answer: requests of that job
that still wait are not begun and answer at once, also while another job is at
work; the one that runs ends at its next stop point (`src/stopjob.h`). A tool
that has none on its way works on to its end.
What was stopped answers `{"error": "Stopped.", "stopped": true}`. The engine
and its bodies stay.

It may also carry `live`, a name. Of all requests with that name only the newest
counts: one that comes stops those before it in the same way, and they answer
`{"error": ..., "stopped": true, "newer": true}`.

## Solids

Solids stay inside the engine too, named by a handle (a whole number of its own
kind). Free handles that are no longer needed. Their positions are 64-bit
floats. Nothing is rounded on the way.

| op | Request | Reply |
|---|---|---|
| `hello` | | `version`, `manifold`, `cores`, `steps`, `queries`, `quick`, `cancel: true`, `keeps: true` |
| `solid` | buffers: positions, triangles | `handle`, `tris`; error if the mesh is not a closed solid |
| `hulls` | buffers: points (f64 xyz), starts (u32, one per hull, into the points) | buffer: handles (u32), one per hull |
| `union` | buffer: handles | `handle` |
| `subtract` | `a`; buffer: handles to take away | `handle` |
| `intersect` | buffer: handles | `handle` |
| `mesh` | `handle` | buffers: positions, triangles |
| `info` | `handle` | `tris`, `verts`, `volume`, `area`, `genus`, `empty` |
| `free` | buffer: handles | `freed` |
| `stats` | | `solids`, `memory`, `peakMemory` (bytes), `bodies`, `bodyBytes`, `bodyLimit` |
| `quit` | | the engine replies `{}` and exits |
