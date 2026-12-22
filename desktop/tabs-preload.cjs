const { contextBridge, ipcRenderer } = require('electron');

const call = (channel, ...args) => ipcRenderer.invoke('airs:tabs:' + channel, ...args);
contextBridge.exposeInMainWorld('airsTabs', {
  onTabs: (callback) => { ipcRenderer.on('airs:tabs', (_event, tabs) => callback(tabs)); },
  onUpdateProgress: (callback) => { ipcRenderer.on('airs:update-progress', (_event, label) => callback(label)); },
  select: (id, keepFocus) => call('select', id, keepFocus),
  close: (id) => call('close', id),
  detach: (id, atCursor) => call('detach', id, atCursor),
  newWindow: () => call('new-window'),
});
