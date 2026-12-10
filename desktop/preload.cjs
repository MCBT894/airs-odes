const { contextBridge, ipcRenderer } = require('electron');
const ai = (channel, ...args) => ipcRenderer.invoke('airs:ai:' + channel, ...args);
contextBridge.exposeInMainWorld('airsDesktop', {
  openReleases: () => ipcRenderer.invoke('airs:releases'),
  exportFile: (name, bytes, extension) => ipcRenderer.invoke('airs:export', name, bytes, extension),
  pdfGuide: {
    platform: process.platform,
    action: () => ipcRenderer.invoke('airs:pdf-guide-action'),
  },
  onOpenPdf(callback) {
    ipcRenderer.on('airs:open-pdf', (_event, file) => callback(file));
    return ipcRenderer.invoke('airs:reader-ready');
  },
  discardPdf: (id) => ipcRenderer.invoke('airs:discard-pdf', id),
  ai: {
    settings: () => ai('settings'),
    save: (provider, draft) => ai('save', provider, draft),
    reveal: (provider) => ai('reveal', provider),
    docs: (provider) => ai('docs', provider),
    models: (provider, draft) => ai('models', provider, draft),
    test: (provider, draft, model) => ai('test', provider, draft, model),
    chat: (request) => ai('chat', request),
    stop: (id) => ai('stop', id),
    onDelta(callback) {
      ipcRenderer.on('airs:ai:delta', (_event, id, text) => callback(id, text));
    },
  },
});
