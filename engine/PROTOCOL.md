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
Requests are answered in the order they arrive.

Solids stay inside the engine and are named by a handle (a whole number), so a
long job sends its model once and works on handles after that. Free handles
that are no longer needed.

Positions are always 64-bit floats (x, y, z per vertex); triangles are 32-bit
vertex numbers (three per triangle). Nothing is rounded on the way.

| op | Request | Reply |
|---|---|---|
| `hello` | | `version`, `manifold`, `cores`, `cancel: true` |
| `cancel` | `job` | no answer. A `step` or `query` with the same `job` number that still waits is not begun; one that runs ends at its next stop point, and a tool without stop points works on to its end. What was stopped answers `{"error": "Stopped.", "stopped": true}`; the engine keeps its bodies |
| `solid` | buffers: positions, triangles | `handle`, `tris`; error if the mesh is not a closed solid |
| `hulls` | buffers: points (f64 xyz), starts (u32, one per hull, into the points) | buffer: handles (u32), one per hull |
| `union` | buffer: handles | `handle` |
| `subtract` | `a`; buffer: handles to take away | `handle` |
| `intersect` | buffer: handles | `handle` |
| `mesh` | `handle` | buffers: positions, triangles |
| `info` | `handle` | `tris`, `verts`, `volume`, `area`, `genus`, `empty` |
| `free` | buffer: handles | `freed` |
| `stats` | | `solids`, `memory`, `peakMemory` (bytes) |
| `quit` | | the engine replies `{}` and exits |
