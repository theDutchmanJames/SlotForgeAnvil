// What the desktop app's preload (desktop/preload.cts) puts on the page as
// `window.slotforgeDesktop`. Absent in a browser. Type-only: nothing here runs.

/** What the desktop side reports (status() in desktop/update-check.cts). */
export interface UpdateStatus {
  enabled: boolean;
  automatic: boolean;
  current: string;
  kind: 'setup' | 'portable' | 'mac' | 'appimage' | 'deb' | null;
  kindLabel: string | null;
  latest: {
    version: string;
    publishedAt: number | null;
    notes: { title?: string; text: string }[];
    file: { name: string; size: number } | null;
  } | null;
  upToDate: boolean;
  notify: boolean;
  lastCheck: number | null;
  lastError: string | null;
  checking: boolean;
  download: {
    state: 'idle' | 'downloading' | 'done' | 'failed';
    name?: string;
    received?: number;
    total?: number;
    error?: string | null;
  };
}

/** An answer from the desktop side: { ok, value }, or { error } (and its code). */
export interface BridgeAnswer<T = unknown> {
  ok?: boolean;
  value: T;
  error?: string;
  code?: string;
}

/** How a file the page saved ended. url: the address it was given by; name: as it is called on the disk. */
export interface SavedFile {
  url: string;
  state: 'saved' | 'cancelled' | 'failed';
  name: string;
}

export interface DesktopBridge {
  desktop: true;
  platform: string;
  /** Update check: status, check, enable, skip, download, cancel, show, open. */
  updateCheck(action: string, payload?: unknown): Promise<BridgeAnswer<UpdateStatus> | undefined>;
  onUpdateChange(callback: () => void): void;
  /** Library folders: get, choose-main, choose-extra, inside, forget, show, scan, read, write, remove, mkdir, rmdir. */
  library(action: string, payload?: unknown): Promise<BridgeAnswer | undefined>;
  /** Called when a file from the page is on the disk, or its save window was closed without saving. */
  onFileSaved?(callback: (file: SavedFile) => void): void;
  /**
   * Starts a native engine (Anvil 2.0) for one geometry worker. Its message port
   * arrives as a window message { slotforgeEnginePort: token } carrying the port.
   */
  engineConnect?(token: number): void;
}
