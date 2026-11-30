// What the desktop app's preload (desktop/preload.cts) puts on the page as
// `window.slotforgeDesktop`. Absent in a browser. Type-only: nothing here runs.

/** An answer from the desktop side: a value, or an error message (and its code). */
export type BridgeAnswer<T = unknown> = { ok: true; value: T } | { ok?: undefined; error: string; code?: string };

export interface DesktopBridge {
  desktop: true;
  platform: string;
  /** Update check: status, check, enable, skip, download, cancel, show, open. */
  updateCheck(action: string, payload?: unknown): Promise<BridgeAnswer>;
  onUpdateChange(callback: () => void): void;
  /** Library folders: get, choose-main, choose-extra, inside, forget, show, scan, read, write, remove, mkdir, rmdir. */
  library(action: string, payload?: unknown): Promise<BridgeAnswer>;
}
