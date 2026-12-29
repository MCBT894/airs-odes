const { app, BrowserWindow, Menu, WebContentsView, dialog, ipcMain, screen, shell } = require('electron');
const { randomUUID } = require('node:crypto');
const { basename, join } = require('node:path');
const { pdfPaths } = require('./pdf-association.cjs');

const { pdfTarget, saveOriginal } = require('./pdf-save.cjs');

const readerUrl = 'airs://reader/index.html';
const tabsUrl = 'airs://reader/tabs.html';
const tabHeight = 44;
const background = '#f5f2eb';
const workspaces = new Map();
const readers = new Map();
const incoming = new Map();
let lastWorkspace;
let guideOffered = false;
let pageClipboard;

function trusted(event, url) {
  return event.senderFrame?.url === url && !event.senderFrame.parent;
}

function readerFor(event) {
  const tab = trusted(event, readerUrl) && readers.get(event.sender.id);
  if (!tab) throw new Error('Untrusted reader');
  return tab;
}

function ownerFor(event) {
  return readerFor(event).workspace.window;
}

function notifyReaders(channel, value, except) {
  for (const tab of readers.values()) {
    if (tab.ready && tab.id !== except) tab.view.webContents.send(channel, value);
  }
}

function webPreferences(preload = 'preload.cjs') {
  return { preload: join(__dirname, preload), contextIsolation: true, sandbox: true, nodeIntegration: false };
}

function secure(contents) {
  contents.setZoomMode('disabled');
  contents.setWindowOpenHandler(() => ({ action: 'deny' }));
  contents.on('will-navigate', (event) => event.preventDefault());
  contents.on('will-attach-webview', (event) => event.preventDefault());
  contents.session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
}

function focusedWorkspace() {
  return workspaces.get(BrowserWindow.getFocusedWindow()?.id) ?? lastWorkspace ?? workspaces.values().next().value;
}

function publish(workspace) {
  if (!workspace.ready || workspace.window.isDestroyed()) return;
  workspace.window.webContents.send('airs:tabs', {
    tabs: workspace.tabs.map(({ id, name, dirty }) => ({ id, name, dirty })),
    selected: workspace.active?.id,
  });
}

function sizeReader(workspace) {
  if (!workspace.active) return;
  const [width, height] = workspace.window.getContentSize();
  workspace.active.view.setBounds({ x: 0, y: tabHeight, width, height: Math.max(0, height - tabHeight) });
}

function offerGuide(tab) {
  if (guideOffered || !tab.ready || tab.workspace.active !== tab) return;
  guideOffered = true;
  tab.view.webContents.send('airs:offer-pdf-guide');
}

function selectTab(workspace, tab, keepStripFocus = false) {
  if (workspace.active !== tab) {
    workspace.active?.view.setVisible(false);
    workspace.active = tab;
    sizeReader(workspace);
    tab.view.setVisible(true);
    workspace.window.setTitle(tab.name ? tab.name + ' · 风雅颂' : '风雅颂');
    publish(workspace);
  }
  if (!keepStripFocus) tab.view.webContents.focus();
  offerGuide(tab);
}

function confirmClose(workspace, tabs, closingWindow = false) {
  const dirty = tabs.some((tab) => tab.dirty);
  const busy = tabs.some((tab) => tab.busy);
  if (!dirty && !busy) return true;
  const detail = tabs.filter((tab) => tab.dirty || tab.busy).map((tab) => tab.name).filter(Boolean).join('\n');
  return dialog.showMessageBoxSync(workspace.window, {
    type: 'question', message: dirty ? '关闭前还有未保存的改动。' : '文档操作仍在进行。', detail,
    buttons: ['继续阅读', closingWindow ? '关闭窗口' : '关闭标签页'], defaultId: 0, cancelId: 0,
  }) === 1;
}

function dispose(tab) {
  readers.delete(tab.id);
  incoming.delete(tab.file?.id);
  if (!tab.view.webContents.isDestroyed()) tab.view.webContents.close();
}

function deliver(tab) {
  const file = tab.file;
  if (!tab.ready || !file || file.delivered) return;
  file.delivered = true;
  tab.view.webContents.send('airs:open-pdf', { id: file.id, name: tab.name });
}

function loadFile(tab, path) {
  const file = { id: randomUUID(), path, tab, delivered: false };
  tab.name = basename(path);
  tab.file = file;
  if (tab.workspace.active === tab) tab.workspace.window.setTitle(tab.name + ' · 风雅颂');
  incoming.set(file.id, file);
  deliver(tab);
}

function createTab(workspace, path) {
  const view = new WebContentsView({ webPreferences: webPreferences() });
  const contents = view.webContents;
  const tab = { id: contents.id, view, workspace, name: '', ready: false, dirty: false, busy: false };
  readers.set(tab.id, tab);
  workspace.tabs.push(tab);
  workspace.window.contentView.addChildView(view);
  view.setBackgroundColor(background);
  view.setVisible(false);
  secure(contents);
  installTabShortcut(contents, () => tab.workspace);
  contents.on('will-prevent-unload', (event) => {
    if (confirmClose(tab.workspace, [tab])) event.preventDefault();
  });
  if (path) loadFile(tab, path);
  void contents.loadURL(readerUrl).catch((error) => {
    if (readers.has(tab.id)) console.error(error);
  });
  return tab;
}

function removeTab(tab) {
  const { workspace, view } = tab;
  const index = workspace.tabs.indexOf(tab);
  workspace.window.contentView.removeChildView(view);
  workspace.tabs.splice(index, 1);
  if (workspace.active === tab) {
    workspace.active = undefined;
    selectTab(workspace, workspace.tabs[index] ?? workspace.tabs.at(-1) ?? createTab(workspace));
  } else publish(workspace);
}

function closeTab(tab) {
  if (!tab || !confirmClose(tab.workspace, [tab])) return;
  if (tab.workspace.tabs.length === 1 && !tab.name) {
    tab.workspace.window.close();
    return;
  }
  removeTab(tab);
  dispose(tab);
}

function installTabShortcut(contents, workspaceFor) {
  contents.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown' || input.key !== 'Tab' || !input.control || input.alt || input.meta) return;
    const workspace = workspaceFor();
    if (workspace.tabs.length < 2 || !workspace.active) return;
    event.preventDefault();
    const index = workspace.tabs.indexOf(workspace.active);
    const count = workspace.tabs.length;
    selectTab(workspace, workspace.tabs[(index + (input.shift ? count - 1 : 1)) % count]);
  });
}

function createWorkspace(root, position, tab) {
  const window = new BrowserWindow({
    width: 1320, height: 900, minWidth: 720, minHeight: 540, ...position,
    backgroundColor: background, icon: join(root, 'brand', 'airs-odes.png'), webPreferences: webPreferences('tabs-preload.cjs'),
  });
  const workspace = { window, tabs: [], active: undefined, ready: false };
  const id = window.id;
  workspaces.set(id, workspace);
  lastWorkspace = workspace;
  secure(window.webContents);
  installTabShortcut(window.webContents, () => workspace);
  window.on('page-title-updated', (event) => event.preventDefault());
  window.webContents.on('did-start-loading', () => { workspace.ready = false; });
  window.webContents.on('did-finish-load', () => {
    workspace.ready = true;
    publish(workspace);
    workspace.active?.view.webContents.focus();
  });
  window.on('focus', () => { lastWorkspace = workspace; });
  window.on('resize', () => sizeReader(workspace));
  window.on('close', (event) => {
    if (!confirmClose(workspace, workspace.tabs, true)) event.preventDefault();
  });
  window.on('closed', () => {
    workspaces.delete(id);
    if (lastWorkspace === workspace) lastWorkspace = undefined;
    workspace.tabs.forEach(dispose);
  });
  void window.loadURL(tabsUrl).catch((error) => {
    if (!window.isDestroyed()) console.error(error);
  });
  if (tab) {
    // Move the live reader so editing, zoom and in-flight work stay with the tab.
    removeTab(tab);
    tab.workspace = workspace;
    workspace.tabs.push(tab);
    window.contentView.addChildView(tab.view);
    selectTab(workspace, tab);
  } else selectTab(workspace, createTab(workspace));
  return workspace;
}

function openFiles(workspace, files) {
  let selected;
  for (const path of files) {
    selected = workspace.tabs.find((tab) => !tab.name);
    if (selected) loadFile(selected, path);
    else selected = createTab(workspace, path);
  }
  if (selected) selectTab(workspace, selected);
  publish(workspace);
  return files.length;
}

async function chooseFiles(workspace) {
  const { canceled, filePaths } = await dialog.showOpenDialog(workspace.window, {
    title: '打开 PDF', properties: ['openFile', 'multiSelections'], filters: [{ name: 'PDF', extensions: ['pdf'] }],
  });
  return !canceled && !workspace.window.isDestroyed() ? openFiles(workspace, pdfPaths(filePaths)) : 0;
}

async function takePdf(id) {
  const file = incoming.get(id);
  if (!file?.delivered) return;
  incoming.delete(id);
  file.tab.target = await pdfTarget(file.path);
  return file.tab.target.path;
}

function registerWorkspaces(root) {
  const create = () => createWorkspace(root);
  function detachTab(tab, atCursor) {
    if (!tab?.name) return;
    const parent = tab.workspace.window.getBounds();
    const cursor = atCursor ? screen.getCursorScreenPoint() : null;
    const { workArea } = cursor ? screen.getDisplayNearestPoint(cursor) : screen.getDisplayMatching(parent);
    const width = Math.max(720, Math.min(parent.width, workArea.width));
    const height = Math.max(540, Math.min(parent.height, workArea.height));
    const x = Math.max(workArea.x, Math.min(cursor ? cursor.x - 50 : parent.x + 34, workArea.x + workArea.width - width));
    const y = Math.max(workArea.y, Math.min(cursor ? cursor.y - 38 : parent.y + 34, workArea.y + workArea.height - height));
    createWorkspace(root, { x, y, width, height }, tab);
  }

  ipcMain.handle('airs:reader-ready', (event) => {
    const tab = readerFor(event);
    tab.ready = true;
    tab.view.webContents.send('airs:page-clipboard-size', pageClipboard?.ocr.length ?? 0);
    deliver(tab);
    if (tab.pendingPanel) {
      showPreferences(tab, tab.pendingPanel);
      delete tab.pendingPanel;
    } else offerGuide(tab);
  });
  ipcMain.on('airs:reader-state', (event, dirty, busy) => {
    if (!trusted(event, readerUrl) || !readers.has(event.sender.id)) return;
    const tab = readers.get(event.sender.id);
    if (tab.dirty === Boolean(dirty) && tab.busy === Boolean(busy)) return;
    tab.dirty = Boolean(dirty);
    tab.busy = Boolean(busy);
    publish(tab.workspace);
  });
  ipcMain.handle('airs:discard-pdf', (event, id) => {
    const tab = readerFor(event);
    if (tab.file?.id !== id) return;
    incoming.delete(id);
    tab.file = undefined;
  });
  ipcMain.handle('airs:save-pdf', (event, bytes) => saveOriginal(readerFor(event).target, bytes));
  ipcMain.handle('airs:choose-pdfs', (event) => chooseFiles(readerFor(event).workspace));
  ipcMain.handle('airs:drop-pdfs', (event, paths) => openFiles(readerFor(event).workspace, pdfPaths(paths)));
  ipcMain.handle('airs:copy-pages', (event, copied) => {
    readerFor(event);
    if (!(copied?.bytes instanceof Uint8Array) || !copied.bytes.length || !Array.isArray(copied.ocr) || !copied.ocr.length) {
      throw new Error('无效的页面副本。');
    }
    pageClipboard = copied;
    notifyReaders('airs:page-clipboard-size', copied.ocr.length);
  });
  ipcMain.handle('airs:paste-pages', (event) => {
    readerFor(event);
    return pageClipboard;
  });

  function tabAction(channel, action) {
    ipcMain.handle('airs:tabs:' + channel, (event, id, flag) => {
      const workspace = trusted(event, tabsUrl) && workspaces.get(BrowserWindow.fromWebContents(event.sender)?.id);
      if (!workspace) throw new Error('Untrusted tab strip');
      action(workspace, workspace.tabs.find((tab) => tab.id === id), flag === true);
    });
  }
  tabAction('new-window', create);
  tabAction('select', (workspace, tab, keepFocus) => { if (tab) selectTab(workspace, tab, keepFocus); });
  tabAction('close', (_workspace, tab) => closeTab(tab));
  tabAction('detach', (_workspace, tab, atCursor) => detachTab(tab, atCursor));

  function showPreferences(tab, panel) {
    if (!tab.ready) {
      tab.pendingPanel = panel;
      return;
    }
    tab.view.webContents.focus();
    tab.view.webContents.send('airs:preferences', panel);
  }

  function downloads() {
    const url = 'https://github.com/MCBT894/airs-odes/releases';
    void shell.openExternal(url).catch(() => dialog.showErrorBox('无法打开下载页', '请在浏览器中打开 ' + url));
  }

  const checkUpdates = require('./updates.cjs').createUpdates({
    updater: require('electron-updater').autoUpdater,
    version: app.getVersion(), platform: process.platform, arch: process.arch,
    downloads, reveal: path => shell.showItemInFolder(path),
    blocked: () => [...readers.values()].filter(tab => tab.dirty || tab.busy || tab.file)
      .map(tab => tab.name || 'PDF 工作台'),
    async prompt(message, detail, buttons) {
      const options = { message, detail, buttons, defaultId: 0, cancelId: buttons.length - 1, noLink: true };
      const window = focusedWorkspace()?.window;
      const result = await (window ? dialog.showMessageBox(window, options) : dialog.showMessageBox(options));
      return result.response;
    },
    async chooseZip(version) {
      const result = await dialog.showOpenDialog({
        title: '选择风雅颂 v' + version + ' 的原始 ZIP', properties: ['openFile'],
        filters: [{ name: 'ZIP', extensions: ['zip'] }],
      });
      return result.filePaths[0];
    },
    progress(label, fraction) {
      for (const { window, ready } of workspaces.values()) {
        if (window.isDestroyed()) continue;
        window.setProgressBar(label ? fraction ?? 2 : -1);
        if (ready) window.webContents.send('airs:update-progress', label);
      }
    },
  });
  if (app.isPackaged) {
    setTimeout(() => {
      if (workspaces.size) void checkUpdates(true);
    }, 12_000).unref();
  }
  const template = require('./menu.cjs').applicationMenu(process.platform, {
    create,
    open: () => { void chooseFiles(focusedWorkspace() ?? create()).catch(console.error); },
    closeTab: () => closeTab(focusedWorkspace()?.active),
    closeWindow: () => focusedWorkspace()?.window.close(),
    page: (action) => {
      const tab = focusedWorkspace()?.active;
      if (tab?.ready) tab.view.webContents.send('airs:page-action', action);
    },
    preferences: (panel) => showPreferences((focusedWorkspace() ?? create()).active, panel),
    downloads, checkUpdates,
  });
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));

  return {
    open(files) {
      const workspace = focusedWorkspace() ?? create();
      if (workspace.window.isMinimized()) workspace.window.restore();
      workspace.window.focus();
      openFiles(workspace, files);
    },
  };
}

module.exports = { registerWorkspaces, ownerFor, takePdf, notifyReaders };
