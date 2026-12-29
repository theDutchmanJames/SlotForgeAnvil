'use strict';
// SlotForge Anvil desktop shell. Anvil is a single offline page
// (dist/index.html, built by Vite); this shows it in its own window.
// Based on SlotForge Foundry's shell, with the SlotForge update check
// (desktop/update-check.cts). Electron runs this TypeScript directly (type stripping).
import type { BrowserWindow as Window, IpcMainInvokeEvent, MenuItemConstructorOptions } from 'electron';
import type { UpdateCheckModule } from './update-check.cts';
import type { LibraryFoldersModule } from './library-folders.cts';
import type { EngineProcessModule } from './engine-process.cts';
import type { SavedFilesModule } from './saved-files.cts';
const { app, BrowserWindow, Menu, dialog, shell, session, ipcMain, net, MessageChannelMain }: typeof import('electron') = require('electron');
const fs: typeof import('node:fs') = require('node:fs');
const path: typeof import('node:path') = require('node:path');

const { UpdateCheck }: UpdateCheckModule = require('./update-check.cts');
const { LibraryFolders }: LibraryFoldersModule = require('./library-folders.cts');
const { EngineProcess }: EngineProcessModule = require('./engine-process.cts');
const { followSave }: SavedFilesModule = require('./saved-files.cts');

const ROOT = path.resolve(__dirname, '..');
const HOMEPAGE: string = require('../package.json').homepage;
const PAGE = path.join(ROOT, 'dist', 'index.html');

app.setAppUserModelId('nl.slotforge.anvil');

// Start-up test (desktop/smoke.cts): SLOTFORGE_DESKTOP_SMOKE names a file to
// write what the page showed to, then the app quits. --portable-data-dir keeps
// the test's data in a throwaway folder.
const SMOKE = process.env.SLOTFORGE_DESKTOP_SMOKE || '';
const dataDir = process.argv.find(a => a.startsWith('--portable-data-dir='))?.slice(20);
if (dataDir) app.setPath('userData', path.resolve(dataDir, 'app-profile'));
// A test never reaches the user's own things: no browser, folder or file is
// opened and no dialog is shown; each is noted in the test's result instead.
const reached: string[] = [];
if (SMOKE) {
  const note = (what: string) => (...args: unknown[]) => {
    reached.push(what + ' ' + args.filter(a => typeof a === 'string').join(' '));
  };
  shell.openExternal = async (...a) => note('openExternal')(...a);
  shell.openPath = async (...a) => (note('openPath')(...a), '');
  shell.showItemInFolder = (...a) => note('showItemInFolder')(...a);
  dialog.showOpenDialog = (async (...a: unknown[]) => (note('showOpenDialog')(...a), { canceled: true, filePaths: [] })) as typeof dialog.showOpenDialog;
  dialog.showSaveDialog = (async (...a: unknown[]) => (note('showSaveDialog')(...a), { canceled: true })) as typeof dialog.showSaveDialog;
  dialog.showMessageBox = (async (...a: unknown[]) => (note('showMessageBox')(...a), { response: 0, checkboxChecked: false })) as typeof dialog.showMessageBox;
  dialog.showErrorBox = (...a) => note('showErrorBox')(...a);
}

function smokeTest(win: Window) {
  const errors: string[] = [];
  win.webContents.on('console-message', e => {
    if (e.level === 'error') errors.push(e.message);
  });
  const write = (data: object) => {
    fs.writeFileSync(SMOKE, JSON.stringify({ version: app.getVersion(), profile: app.getPath('userData'), errors, reached, ...data }));
    app.exit(0);
  };
  const fail = (e: unknown) => write({ failed: true, message: String((e as Error | undefined)?.stack || e) });
  setTimeout(() => fail('The page did not finish loading within 60 s.'), 60_000);
  win.webContents.once('did-finish-load', () =>
    setTimeout(
      () =>
        win.webContents
          .executeJavaScript(
            `(async () => ({ href: location.href, brand: document.querySelector('.brand')?.getAttribute('aria-label'),
                wordmark: [...document.querySelectorAll('.brand img, .sf-footer-brand img')].filter(i => i.complete && i.naturalWidth > 0).length, menus: document.querySelectorAll('#menus [data-act=menu]').length,
                home: !!document.querySelector('#home [data-home="stl"]'), canvas: !!document.querySelector('#view canvas'),
                desktop: window.slotforgeDesktop?.desktop === true, updates: !!window.UpdateUI && typeof window.slotforgeDesktop?.updateCheck === 'function',
                library: await (async () => {
                  document.querySelector('[data-act=settings]')?.click();
                  await new Promise(r => setTimeout(r, 2500));
                  const card = [...document.querySelectorAll('.settings-dialog section')].find(s => s.querySelector('h2')?.textContent === 'Library');
                  return { card: card?.innerText ?? null, folders: (await window.slotforgeDesktop?.library?.('get'))?.value ?? null };
                })() }))()`,
          )
          .then(page => write({ page }), fail),
      3000,
    ),
  );
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  let win: Window | null = null;
  const pageUrl = new URL('file:' + (process.platform === 'win32' ? '///' : '//') + PAGE.replaceAll('\\', '/'));
  const sameFile = (url: string) => {
    try {
      const u = new URL(url);
      return u.protocol === 'file:' && decodeURIComponent(u.pathname) === decodeURIComponent(pageUrl.pathname);
    } catch {
      return false;
    }
  };
  const external = (url: string) => {
    try {
      if (['https:', 'http:', 'mailto:'].includes(new URL(url).protocol)) shell.openExternal(url);
    } catch {}
  };

  // "A new version is available": installed and portable apps ask GitHub once,
  // a few seconds after start; a newer version opens a window with What's new,
  // Skip and Download. Development copies, automated runs and
  // SLOTFORGE_NO_UPDATE_CHECK only check when asked in Settings.
  const automated = !!SMOKE;
  const updateCheck = new UpdateCheck({
    profile: app.getPath('userData'),
    current: app.getVersion(),
    homepage: HOMEPAGE,
    appName: 'Anvil',
    artifactPrefix: 'SlotForgeAnvil',
    userAgent: 'SlotForge-Anvil',
    fetch: (url, init) => net.fetch(url, init),
    automatic: app.isPackaged && !automated && !process.env.SLOTFORGE_NO_UPDATE_CHECK,
    // Which file replaces this copy: the portable app and an AppImage say so through these.
    edition: {
      platform: process.platform,
      arch: process.arch,
      portable: !!process.env.PORTABLE_EXECUTABLE_FILE,
      appImage: !!process.env.APPIMAGE,
    },
    downloads: app.getPath('downloads'),
    onChange: () => {
      if (win && !win.isDestroyed()) win.webContents.send('update:changed');
    },
  });
  let updateTimer = setTimeout(() => void updateCheck.startupCheck(), 5 * 1000);
  updateTimer.unref();
  // Only Anvil's own page may ask: the page is a file, so the sender must be
  // the main frame of Anvil's window showing that file.
  const ownPage = (event: IpcMainInvokeEvent) =>
    !!win &&
    event.sender === win.webContents &&
    event.senderFrame === win.webContents.mainFrame &&
    sameFile(event.senderFrame.url);
  // action and payload come from the page: untrusted, checked by each action.
  ipcMain.handle('update:action', async (event, action: string, payload: any) => {
    if (!ownPage(event)) return { error: 'Unknown page.' };
    try {
      if (action === 'status') return { ok: true, value: updateCheck.status() };
      if (action === 'check') return { ok: true, value: await updateCheck.check() };
      if (action === 'enable') return { ok: true, value: updateCheck.setEnabled(payload?.enabled) };
      if (action === 'skip') return { ok: true, value: updateCheck.skip(payload?.version) };
      if (action === 'download') {
        // Not awaited: progress and the result reach the window through update:changed.
        updateCheck.startDownload().catch(() => {});
        return { ok: true, value: updateCheck.status() };
      }
      if (action === 'cancel') return { ok: true, value: updateCheck.cancelDownload() };
      if (action === 'show') {
        shell.showItemInFolder(updateCheck.downloadedFile());
        return { ok: true, value: { shown: true } };
      }
      if (action === 'open') {
        await shell.openExternal(updateCheck.releaseUrl());
        return { ok: true, value: { opened: true } };
      }
      throw Error('Unknown update action.');
    } catch (e) {
      return { error: (e as Error).message, code: (e as Error & { code?: string }).code };
    }
  });

  // Settings → Library: the library kept in folders the user picks.
  const libraryFolders = new LibraryFolders(app.getPath('userData'));
  const foldersLoaded = libraryFolders.load();
  const pickFolder = async (title: string) => {
    const r = await dialog.showOpenDialog(win!, {
      title,
      defaultPath: path.join(app.getPath('documents'), 'SlotForge Anvil', 'Library'),
      properties: ['openDirectory', 'createDirectory', 'promptToCreate'],
    });
    if (r.canceled || !r.filePaths[0]) return null;
    fs.mkdirSync(r.filePaths[0], { recursive: true });
    return r.filePaths[0];
  };
  // action and its arguments come from the page: untrusted, checked by LibraryFolders.
  // The native geometry engine (engine/, Anvil 2.0): each geometry worker of
  // the page gets a message port to an engine program of its own. Bytes pass
  // straight through; the engine stops when the worker's port closes (Stop,
  // a new worker, the window closing).
  // Every running engine, so quitting Anvil ends them too (mid-step they would run on).
  const engines = new Set<InstanceType<typeof EngineProcess>>();
  ipcMain.on('engine:connect', (event, token: unknown) => {
    if (!ownPage(event as unknown as IpcMainInvokeEvent) || typeof token !== 'number') return;
    const { port1, port2 } = new MessageChannelMain();
    let engine: InstanceType<typeof EngineProcess> | null = null;
    try {
      engine = new EngineProcess({
        resourcesPath: app.isPackaged ? process.resourcesPath : undefined,
        onData: chunk => port1.postMessage(chunk),
        onExit: why => {
          if (engine) engines.delete(engine);
          engine = null;
          port1.postMessage({ closed: why });
        },
        onLog: line => console.log('[engine]', line),
      });
      engines.add(engine);
    } catch (e) {
      port1.postMessage({ closed: (e as Error).message });
    }
    port1.on('message', ({ data }) => {
      if (engine && data instanceof Uint8Array) engine.send(data);
    });
    port1.on('close', () => engine?.stop());
    port1.start();
    event.sender.postMessage('engine:port', token, [port2]);
  });
  ipcMain.handle('library:action', async (event, action: string, a: any = {}) => {
    if (!ownPage(event)) return { error: 'Unknown page.' };
    try {
      await foldersLoaded;
      const L = libraryFolders;
      const value = await (async () => {
        if (action === 'get') return L.get();
        if (action === 'choose-main') {
          const dir = await pickFolder('Keep the Anvil library in this folder');
          return dir ? L.setMain(dir) : null;
        }
        if (action === 'choose-extra') {
          const dir = await pickFolder('Show the chassis and parts in this folder in the library');
          return dir ? L.addExtra(dir) : null;
        }
        if (action === 'inside') return L.setMain(null);
        if (action === 'forget') return L.forget(String(a.root));
        if (action === 'show') {
          if (!L.roots().includes(a.root)) throw Error('That folder is not one of the library folders.');
          return shell.openPath(a.root);
        }
        if (action === 'scan') return L.scan();
        if (action === 'read') return L.read(a.root, a.rel);
        if (action === 'write') return L.write(a.root, a.rel, a.bytes, !!a.replace);
        if (action === 'remove') return L.remove(a.root, a.rel);
        if (action === 'mkdir') return L.mkdir(a.root, a.rel);
        if (action === 'rmdir') return L.removeDir(a.root, a.rel);
        throw Error('Unknown library action.');
      })();
      return { ok: true, value };
    } catch (e) {
      return { error: (e as Error).message };
    }
  });

  app.on('second-instance', () => {
    if (!win) return;
    if (win.isMinimized()) win.restore();
    win.focus();
  });
  app.on('before-quit', () => {
    for (const e of engines) e.kill();
    engines.clear();
    clearTimeout(updateTimer);
    updateCheck.stop(); // abandons a check or download in progress
  });
  app.on('window-all-closed', () => app.quit());

  // The page says "saved" only when its file is: it hears here how each one ended.
  const followSaves = () =>
    session.defaultSession.on('will-download', (_event, item) =>
      followSave(item, file => {
        if (win && !win.isDestroyed()) win.webContents.send('file:saved', file);
      }),
    );

  function openWindow() {
    session.defaultSession.setPermissionRequestHandler((_wc, permission, callback) =>
      callback(permission === 'clipboard-sanitized-write'),
    );
    win = new BrowserWindow({
      width: 1440,
      height: 900,
      minWidth: 1000,
      minHeight: 640,
      show: false,
      title: 'SlotForge Anvil',
      backgroundColor: '#171b21',
      icon: path.join(ROOT, 'desktop', 'build', process.platform === 'win32' ? 'icon.ico' : 'icon.png'),
      autoHideMenuBar: true,
      webPreferences: {
        preload: path.join(__dirname, 'preload.cjs'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        spellcheck: false,
      },
    });
    win.webContents.setWindowOpenHandler(({ url }) => {
      external(url);
      return { action: 'deny' };
    });
    win.webContents.on('will-navigate', (event, url) => {
      if (!sameFile(url)) {
        event.preventDefault();
        external(url);
      }
    });
    if (SMOKE) smokeTest(win);
    win.once('ready-to-show', () => win!.show());
    win.on('closed', () => {
      win = null;
    });
    win.loadFile(PAGE);
  }

  function menu() {
    const mac = process.platform === 'darwin';
    Menu.setApplicationMenu(
      Menu.buildFromTemplate([
        ...((mac ? [{ role: 'appMenu' }] : [{ label: 'File', submenu: [{ role: 'quit' }] }]) as MenuItemConstructorOptions[]),
        { role: 'editMenu' },
        {
          label: 'View',
          submenu: [
            { role: 'reload' },
            { type: 'separator' },
            { role: 'resetZoom' },
            { role: 'zoomIn' },
            { role: 'zoomOut' },
            { type: 'separator' },
            { role: 'togglefullscreen' },
            { role: 'toggleDevTools' },
          ],
        },
        { role: 'windowMenu' },
        {
          label: 'Help',
          submenu: [
            { label: 'SlotForge Anvil on GitHub', click: () => shell.openExternal(HOMEPAGE) },
            { label: 'Report a problem', click: () => shell.openExternal(HOMEPAGE + '/issues') },
            { type: 'separator' },
            { label: 'Show data folder', click: () => shell.openPath(app.getPath('userData')) },
          ],
        },
      ]),
    );
  }

  app
    .whenReady()
    .then(() => {
      if (!fs.existsSync(PAGE)) {
        dialog.showErrorBox('SlotForge Anvil is incomplete', 'The app page is missing:\n' + PAGE + '\n\nRun npm run build first.');
        return app.exit(1);
      }
      menu();
      followSaves();
      openWindow();
    })
    .catch(e => {
      dialog.showErrorBox('SlotForge Anvil could not start', (e as Error).stack || (e as Error).message);
      app.exit(1);
    });
}
