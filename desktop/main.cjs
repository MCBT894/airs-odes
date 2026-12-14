const { app, dialog, ipcMain, net, protocol, shell } = require('electron');
const { stat, writeFile } = require('node:fs/promises');
const { resolve, sep } = require('node:path');
const { pathToFileURL } = require('node:url');
const { registerAi } = require('./ai.cjs');
const { guideAction, pdfPaths } = require('./pdf-association.cjs');
const { registerWorkspaces, ownerFor, takePdf, notifyReaders } = require('./workspaces.cjs');

const root = resolve(__dirname, '../dist');
const releases = 'https://github.com/MCBT894/airs-odes/releases';
app.setName('风雅颂');

let workspaces;
const pendingFiles = [];
const launchFiles = pdfPaths(process.argv.slice(process.defaultApp ? 2 : 1));
const primary = app.requestSingleInstanceLock({ files: launchFiles });
if (!primary) app.quit();

function openFromSystem(files) {
  if (workspaces) workspaces.open(files);
  else pendingFiles.push(...files);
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

registerAi(ownerFor, (senderId) => notifyReaders('airs:ai:settings-changed', undefined, senderId));

ipcMain.handle('airs:pdf-guide-action', (event) => guideAction(ownerFor(event)));

ipcMain.handle('airs:releases', (event) => {
  ownerFor(event);
  return shell.openExternal(releases);
});

ipcMain.handle('airs:export', async (event, name, bytes, extension) => {
  const window = ownerFor(event);
  const formats = { pdf: 'PDF', txt: '纯文本', md: 'Markdown' };
  if (!Object.hasOwn(formats, extension) || typeof name !== 'string' ||
      /[\\/\u0000-\u001f]/.test(name) || !ArrayBuffer.isView(bytes) ||
      bytes.byteLength === 0 || bytes.byteLength > 512 * 1024 * 1024) {
    throw new Error('无效的导出文件');
  }
  const { canceled, filePath } = await dialog.showSaveDialog(window, {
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
      const file = takePdf(id);
      if (!file) return new Response(null, { status: 404 });
      try {
        if (!(await stat(file)).isFile()) return new Response(null, { status: 404 });
        const response = await net.fetch(pathToFileURL(file).href);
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
  workspaces = registerWorkspaces(root);
  workspaces.open(pendingFiles.splice(0));
  app.on('activate', () => workspaces.open([]));
});
app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
