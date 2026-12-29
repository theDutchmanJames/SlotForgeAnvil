'use strict';
import type { SavedFile } from '../src/desktop-bridge.ts';
import type { SavedFilesModule } from './saved-files.cts';
const { test }: typeof import('node:test') = require('node:test');
const assert: typeof import('node:assert/strict') = require('node:assert/strict');
const { EventEmitter }: typeof import('node:events') = require('node:events');
const { followSave }: SavedFilesModule = require('./saved-files.cts');

function saving() {
  const events = new EventEmitter(), told: SavedFile[] = [];
  const item = Object.assign(events, {
    getURL: () => 'blob:file:///1',
    getFilename: () => 'car.stl',
    getSavePath: () => (process.platform === 'win32' ? 'D:\\prints\\my car.stl' : '/prints/my car.stl'),
    setSaveDialogOptions: () => {},
    // (Electron says "cancelled" for a file that is stopped from here too.)
    cancel: () => void events.emit('done', {}, 'cancelled'),
  });
  followSave(item, (f) => told.push(f));
  return { item, told };
}

test('a file is told as saved only when it is written, by the name it was given', () => {
  const { item, told } = saving();
  item.emit('updated', {}, 'progressing');
  assert.deepEqual(told, []);
  item.emit('done', {}, 'completed');
  assert.deepEqual(told, [{ url: 'blob:file:///1', state: 'saved', name: 'my car.stl' }]);
});

test('the save window closed without saving: cancelled', () => {
  const { item, told } = saving();
  item.emit('done', {}, 'cancelled');
  assert.deepEqual(told.map((f) => [f.state, f.name]), [['cancelled', 'car.stl']]);
});

test('a file that could not be written is told as failed, once', () => {
  for (const end of ['updated', 'done']) {
    const { item, told } = saving();
    item.emit(end, {}, 'interrupted');
    assert.deepEqual(told.map((f) => f.state), ['failed'], end);
  }
});
