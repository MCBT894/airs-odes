const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('airsDesktop', {
  openReleases: () => ipcRenderer.invoke('airs:releases'),
  exportFile: (name, bytes, extension) => ipcRenderer.invoke('airs:export', name, bytes, extension),
});
