# TypeScript

Anvil moved from JavaScript to TypeScript in phases (all done), like Livery, Circuit, Telemetry and Decals. The app keeps
working, and `npm test` and `npm run test:desktop` pass, after every batch. Each batch is committed locally.

The end state: TypeScript 7.0.2 (exact). `"strict": true` in every config, with nothing switched off, plus
`noUnusedLocals`, `noUnusedParameters`, `noImplicitReturns` and `noFallthroughCasesInSwitch`.
`npm run typecheck` reports 0 errors. `any` is used only for untrusted input, with a comment saying so.

## How it runs

- **The page** (`src/**/*.ts`): ES modules that Vite builds into the one offline page, as it built the
  JavaScript. Imports name the `.ts` files. Only erasable TypeScript is used (`erasableSyntaxOnly`), so
  Node can run the same files by stripping the types.
- **The geometry worker** (`src/geometry/engine.worker.ts`): checked on its own, with the worker's globals
  (`tsconfig.worker.json`), because a worker has no `document` or `window`.
- **The desktop side** (`desktop/*.cts`): CommonJS TypeScript that Electron 45 (Node 24) runs directly, as
  in Circuit. The preload runs in a sandbox that cannot strip types, so `npm run build` writes
  `desktop/preload.cjs` from `desktop/preload.cts` (generated, not in git).
- **Tests and scripts** (`tests/*.cts`, `desktop/*.test.cts`, `desktop/smoke.cts`, `desktop/make-icons.cts`):
  run by Node 24 directly. They load the page modules with
  `const { x }: typeof import('../src/….ts') = require('../src/….ts')`, so they see the real types
  (their own helpers export a module type, such as `ShapesModule`, as Circuit's do).
- **Class fields** that are only types are written `declare x: T;`, so no field set to `undefined` appears
  at run time.

## Configs

| Config                 | Checks                                              |
| ---------------------- | --------------------------------------------------- |
| `tsconfig.base.json`   | shared: strict mode, the four extra checks, erasable syntax only |
| `tsconfig.json`        | the page: `src/**/*.ts` (not the worker)            |
| `tsconfig.worker.json` | the geometry worker and the modules it loads        |
| `tsconfig.desktop.json`| `desktop/*.cts` (main, preload, update check, library folders) |
| `tsconfig.tools.json`  | the tests, the start-up check, the scripts and `vite.config.ts` |

`npm run typecheck` runs all four.

## Phases

| Phase | What                                                                                              |
| ----- | ------------------------------------------------------------------------------------------------- |
| 1     | Tooling: TypeScript 7.0.2, the type packages, the four configs. Every page file renamed to `.ts` with its imports, each marked `// @ts-nocheck` until it is typed, so the check passes from the start |
| 2     | The geometry modules typed, from the ones that import nothing upward (`src/geometry/*`), and the worker |
| 3     | The project, library, help, Home, theme and update window modules typed                            |
| 4     | The viewport, the editor tools and `main.ts` typed                                                 |
| 5     | The desktop side to `.cts`: main, preload, update check, library folders                           |
| 6     | The tests and scripts to `.cts`, checked by `tsconfig.tools.json`                                  |
| 7     | No `@ts-nocheck` and no `allowJs` left; the JavaScript that stays is listed below with its reason  |

Every phase is done: `npm run typecheck` reports 0 errors. Each typed file was checked with
`node scripts/same-code.cts <file>`, which strips the types and compares what is left with the JavaScript
it came from: only types, casts and non-null assertions were added, apart from a few unused names that
`noUnusedLocals` / `noUnusedParameters` flag (removed, or renamed with a leading `_`), none with a side effect.

Shared shapes: `src/geometry/types.ts` (Vec2, Vec3, Mesh), `src/project.ts` (Project, Step), the
geometry modules' own params and results, `src/geometry/engine-messages.ts` (page and worker), and
`src/desktop-bridge.ts` (`window.slotforgeDesktop`). `any` is used only for untrusted input (project,
chassis and settings files, what is kept on the device, GitHub's answers, the page's requests to the
desktop side, a step's params), each with an `untrusted:` comment.

## JavaScript that stays

- `tests/editor-browser.mjs`: an optional browser test run by hand. It needs `playwright-core`, which
  Anvil does not install (it is not added without asking), so it cannot be type-checked. It moves to
  `.cts` if that package is added.
- Generated, not in git: `desktop/preload.cjs` (from `preload.cts`, by `npm run build`) and the build in
  `dist/`.
