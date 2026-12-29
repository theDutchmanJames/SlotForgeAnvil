'use strict';
// Runs in the sandboxed page before Anvil's own code. It offers the update
// check (Settings → Updates and the update window) and the library folders
// (Settings → Library): chassis and STL files inside folders the user picked,
// nothing else, and the line to Anvil's native geometry engine. Other files are opened and saved through the browser's own
// file handling.
// The sandbox cannot strip types: npm run build writes desktop/preload.cjs from this file.
import type { DesktopBridge } from '../src/desktop-bridge.ts';
const { contextBridge, ipcRenderer }: typeof import('electron') = require('electron');

contextBridge.exposeInMainWorld(
  'slotforgeDesktop',
  Object.freeze({
    desktop: true,
    platform: process.platform,
    // Update check; resolves to { ok, value } or { error }.
    updateCheck: (action, payload) => ipcRenderer.invoke('update:action', String(action), payload),
    onUpdateChange: callback => ipcRenderer.on('update:changed', () => callback()),
    // Library folders; resolves to { ok, value } or { error }.
    library: (action, payload) => ipcRenderer.invoke('library:action', String(action), payload),
    // What became of a file the page saved.
    onFileSaved: callback => ipcRenderer.on('file:saved', (_event, file) => callback(file)),
    // The native engine: the port comes back below, as a window message.
    engineConnect: token => ipcRenderer.send('engine:connect', Number(token)),
  } satisfies DesktopBridge),
);

// A message port to a native engine (desktop/main.cts) goes to the page as a
// window message; the page hands it to its geometry worker.
// (The desktop typecheck has no DOM types, hence the cast.)
const page = globalThis as unknown as { postMessage(message: unknown, origin: string, transfer: unknown[]): void };
ipcRenderer.on('engine:port', (event, token: number) => page.postMessage({ slotforgeEnginePort: token }, '*', event.ports));
