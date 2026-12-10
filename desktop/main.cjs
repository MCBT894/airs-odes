const { app, BrowserWindow, dialog, ipcMain, net, protocol, shell } = require('electron');
const { stat, writeFile } = require('node:fs/promises');
const { basename, join, resolve, sep } = require('node:path');
const { randomUUID } = require('node:crypto');
const { pathToFileURL } = require('node:url');
const { registerAi } = require('./ai.cjs');
const { guideAction, pdfPaths } = require('./pdf-association.cjs');

const root = resolve(__dirname, '../dist');
const entryUrl = 'airs://reader/index.html';
const releases = 'https://github.com/MCBT894/airs-odes/releases';
app.setName('风雅颂');

let reader;
let rendererReady = false;
const pendingFiles = new Map();
const launchFiles = pdfPaths(process.argv.slice(process.defaultApp ? 2 : 1));
const primary = app.requestSingleInstanceLock({ files: launchFiles });
if (!primary) app.quit();

function deliverFiles() {
  if (!rendererReady || !reader || reader.isDestroyed()) return;
  for (const [id, file] of pendingFiles) {
    if (file.delivered) continue;
    file.delivered = true;
    reader.webContents.send('airs:open-pdf', { id, name: basename(file.path) });
  }
}

function openFromSystem(files) {
  for (const path of files) {
    if (![...pendingFiles.values()].some((file) => file.path === path)) {
      pendingFiles.set(randomUUID(), { path, delivered: false });
    }
  }
  if (!app.isReady()) return;
  if (!reader || reader.isDestroyed()) createWindow();
  if (reader.isMinimized()) reader.restore();
  reader.focus();
  deliverFiles();
}

if (primary) {
  openFromSystem(launchFiles);
  app.on('open-file', (event, path) => {
    event.preventDefault();
    const files = pdfPaths([path]);
    if (files.length) openFromSystem(files);
  });
  app.on('second-instance', (_event, argv, cwd, data) => {
    const files = Array.isArray(data?.files) ? pdfPaths(data.files, cwd)
      : pdfPaths(argv.slice(process.defaultApp ? 2 : 1), cwd);
    openFromSystem(files);
  });
}

protocol.registerSchemesAsPrivileged([{
  scheme: 'airs',
  privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true },
}]);

function createWindow() {
  const window = new BrowserWindow({
    width: 1320,
    height: 900,
    minWidth: 720,
    minHeight: 540,
    backgroundColor: '#f5f2eb',
    icon: join(root, 'brand', 'airs-odes.png'),
    webPreferences: {
      preload: join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
    },
  });
  reader = window;
  window.webContents.on('did-start-loading', () => {
    rendererReady = false;
    for (const file of pendingFiles.values()) file.delivered = false;
  });
  window.on('closed', () => {
    reader = undefined;
    rendererReady = false;
    pendingFiles.clear();
  });
  window.webContents.setZoomMode('disabled');
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', (event) => event.preventDefault());
  window.webContents.on('will-attach-webview', (event) => event.preventDefault());
  window.webContents.on('will-prevent-unload', (event) => {
    const choice = dialog.showMessageBoxSync(window, {
      type: 'question',
      message: '关闭前还有未导出的改动。',
      buttons: ['继续阅读', '关闭文档'],
      defaultId: 0,
      cancelId: 0,
    });
    if (choice === 1) event.preventDefault();
  });
  window.webContents.session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  void window.loadURL(entryUrl);
}

function assertReader(event) {
  if (event.senderFrame?.url !== entryUrl || event.senderFrame.parent) {
    throw new Error('Untrusted window');
  }
}

registerAi(assertReader);

ipcMain.handle('airs:reader-ready', (event) => {
  assertReader(event);
  rendererReady = true;
  deliverFiles();
});
ipcMain.handle('airs:discard-pdf', (event, id) => {
  assertReader(event);
  pendingFiles.delete(id);
});
ipcMain.handle('airs:pdf-guide-action', (event) => {
  assertReader(event);
  return guideAction(BrowserWindow.fromWebContents(event.sender));
});

ipcMain.handle('airs:releases', (event) => {
  assertReader(event);
  return shell.openExternal(releases);
});

ipcMain.handle('airs:export', async (event, name, bytes, extension) => {
  assertReader(event);
  const formats = { pdf: 'PDF', txt: '纯文本', md: 'Markdown' };
  if (!Object.hasOwn(formats, extension) || typeof name !== 'string' ||
      /[\\/\u0000-\u001f]/.test(name) || !ArrayBuffer.isView(bytes) ||
      bytes.byteLength === 0 || bytes.byteLength > 512 * 1024 * 1024) {
    throw new Error('无效的导出文件');
  }
  const { canceled, filePath } = await dialog.showSaveDialog(BrowserWindow.fromWebContents(event.sender), {
    defaultPath: name,
    filters: [{ name: formats[extension], extensions: [extension] }],
  });
  if (canceled) return false;
  await writeFile(filePath, bytes, { flag: 'wx' }).catch((error) => {
    if (error.code === 'EEXIST') throw new Error('文件已存在，请使用新文件名，以保留原文件。');
    throw error;
  });
  return true;
});

if (primary) app.whenReady().then(() => {
  protocol.handle('airs', async (request) => {
    const url = new URL(request.url);
    if (url.hostname !== 'reader' || request.method !== 'GET') return new Response(null, { status: 404 });
    if (url.pathname.startsWith('/incoming-pdf/')) {
      const id = url.pathname.slice('/incoming-pdf/'.length);
      const file = pendingFiles.get(id);
      if (!file?.delivered) return new Response(null, { status: 404 });
      pendingFiles.delete(id);
      try {
        if (!(await stat(file.path)).isFile()) return new Response(null, { status: 404 });
        const response = await net.fetch(pathToFileURL(file.path).href);
        return new Response(response.body, {
          status: response.status, headers: { 'Content-Type': 'application/pdf', 'Cache-Control': 'no-store' },
        });
      } catch {
        return new Response(null, { status: 404 });
      }
    }
    try {
      const path = resolve(root, '.' + decodeURIComponent(url.pathname));
      if (!path.startsWith(root + sep)) return new Response(null, { status: 404 });
      return net.fetch(pathToFileURL(path).href);
    } catch {
      return new Response(null, { status: 400 });
    }
  });
  createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});
app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
