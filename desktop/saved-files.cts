'use strict';
// Files the page saves (an STL, a project file) go through Electron's own save
// window. The page cannot see that window: this tells it how each one ended,
// so that it says "saved" only when the file is on the disk.
import type { DownloadItem } from 'electron';
import type { SavedFile } from '../src/desktop-bridge.ts';
const path: typeof import('node:path') = require('node:path');

/** What is used of a DownloadItem. */
type Item = Pick<DownloadItem, 'getURL' | 'getFilename' | 'getSavePath' | 'setSaveDialogOptions' | 'cancel'> & {
  on(event: 'updated', listener: (event: unknown, state: 'progressing' | 'interrupted') => void): unknown;
  once(event: 'done', listener: (event: unknown, state: 'completed' | 'cancelled' | 'interrupted') => void): unknown;
};

/** Follows one file from its save window until it is written or not, and then tells it, once. */
function followSave(item: Item, tell: (file: SavedFile) => void): void {
  const url = item.getURL(),
    name = item.getFilename();
  let broken = false;
  // (Without a title the window is named after the page's own address for the file.)
  item.setSaveDialogOptions({ title: 'Save the file' });
  item.on('updated', (_event, state) => {
    // The disk is full, the stick was pulled out: it does not come right by itself.
    if (state !== 'interrupted' || broken) return;
    broken = true;
    item.cancel();
  });
  item.once('done', (_event, state) => {
    if (state === 'completed') tell({ url, state: 'saved', name: path.basename(item.getSavePath()) || name });
    else tell({ url, state: state === 'cancelled' && !broken ? 'cancelled' : 'failed', name });
  });
}

export type SavedFilesModule = { followSave: typeof followSave };
module.exports = { followSave } satisfies SavedFilesModule;
