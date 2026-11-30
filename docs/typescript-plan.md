# TypeScript

Anvil moves from JavaScript to TypeScript in phases, like Livery, Circuit, Telemetry and Decals. The app keeps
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
  `require('../src/….ts') as typeof import('../src/….ts')`, so they see the real types.
- **Class fields** that are only types are written `declare x: T;`, so no field set to `undefined` appears
  at run time.

## Configs

| Config                 | Checks                                              |
| ---------------------- | --------------------------------------------------- |
| `tsconfig.json`        | the page: `src/**/*.ts` (not the worker)            |
| `tsconfig.worker.json` | the geometry worker and the modules it loads        |
| `tsconfig.desktop.json`| `desktop/*.cts` (main, preload, update check, library folders); writes the preload |
| `tsconfig.tools.json`  | the tests and scripts                               |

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

## JavaScript that stays

Filled in at the end of phase 7.
