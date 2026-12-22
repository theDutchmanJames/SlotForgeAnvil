# Developing SlotForge Anvil

## Run it

Needs Node.js 24 or newer: it runs Anvil's TypeScript directly. Install once; this also fetches the Electron desktop runtime:

```
npm install
```

- `npm run engine` builds Anvil's native geometry engine (`engine/`, see below) and puts it in `engine/bin/<platform>-<arch>/`. Run it once, and again after changing `engine/`.
- `npm start` builds the page and opens the Anvil window. Anvil runs as a desktop app only: opened in a web browser, the page just says so (its geometry engine is a native program the app starts). It does not build the engine: on a fresh checkout run `npm run engine` first, or every step that needs the engine says it is not running.
- `npm test` runs the unit tests, including the update check's.
- `npm run typecheck` checks every TypeScript file (see `docs/typescript-plan.md`); it reports 0 errors.
- `npm run test:desktop` starts the built desktop app twice on a throwaway data folder and checks that it opens on Home with its top bar, menus, 3D view, update check and library, and that nothing outside the app (a browser, folder, file or dialog) was opened.

## The native engine

Anvil 2.0's geometry runs in a native program, `anvil-engine` (`engine/`, C++), on every core and with all of the computer's memory. The desktop app starts one for each geometry worker and stops it with the worker; Settings › Engine shows whether it runs. The messages are in `engine/PROTOCOL.md`; Anvil's side is `src/engine-native/` and `desktop/engine-process.cts`.

Building it needs CMake and a C++ compiler: on Windows, Visual Studio Build Tools 2022 with its C++ workload; on macOS, Xcode's command line tools; on Linux, `build-essential`. The libraries (Manifold, OpenVDB, oneTBB, nlohmann/json) are fetched from their own sources at fixed versions and linked in, so the program needs nothing else installed. The `dist:` scripts build it first, and packaging puts it in the app's `resources/engine/`. The engine's tests (`tests/engine-native.test.cts` and every test that builds a body) are skipped when it has not been built, and `npm test` warns when the engine program is missing or older than `engine/src`.

## Downloads and builds

| | Installer | Portable |
|---|---|---|
| Windows | `SlotForgeAnvil-<version>-Setup-x64.exe` | `SlotForgeAnvil-<version>-Portable-x64.exe`, or `…-Windows-x64.zip` (unzip anywhere, run `SlotForgeAnvil.exe`) |
| macOS (Intel and Apple silicon) | `SlotForgeAnvil-<version>-mac-universal.dmg` | `…-mac-universal.zip` |
| Linux (x64 and arm64) | `SlotForgeAnvil-<version>-linux-<arch>.deb` | `…-linux-<arch>.AppImage` |

- Windows: `npm run dist:win` builds all three into `dist/desktop/v<version>/`; `npm run dist:zip` builds only the zip.
- macOS and Linux are built by GitHub (`.github/workflows/native-release.yml`) when a release is published. They are tested on each system and attached to the same release. `npm run dist:mac` and `npm run dist:linux` work on those systems too.
- `npx electron desktop/make-icons.cts` redraws `desktop/build/icon.png` and `icon.ico` from `src/assets/slotforge-anvil.svg`.

## Releases

1. Set the version in `package.json` and run `npm run dist:win`.
2. Commit, tag `v<version>` and push the tag.
3. Publish a GitHub release for the tag with the Windows files and `SHA256SUMS-win-x64.txt` attached. The macOS and Linux files follow.

Release notes need a `## What's new` section with `- **Title:** text` lines: the update window in the app shows them.

## Updates and theme

Updates work as in the other SlotForge apps: `desktop/update-check.cts` and `src/update-ui.ts` work as Circuit's (the same code, typed). An installed or portable copy asks GitHub for the newest release a few seconds after it starts; a development copy only checks when asked in Settings.

The Light / Dark theme is `src/app-theme.ts`, also from Foundry. It is saved under the shared SlotForge key, so the apps on one computer follow the same choice.

## Test models

- Car models used for testing are never added to this project or to a build.
- `anvil.local.json` (not committed) may name folders of test models: `{ "testModels": ["C:/path/to/models"] }`. The tests that need them look there and are skipped without them. The dev page can open one with `?open=/@fs/C:/path/to/models/car.stl`.

## Planning documents

[research.md](../research.md), [features.md](../features.md), [foundry-reuse.md](../foundry-reuse.md) and [plan.md](../plan.md), which also lists every milestone.
