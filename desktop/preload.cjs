const { contextBridge, ipcRenderer, webUtils } = require('electron');
const ai = (channel, ...args) => ipcRenderer.invoke('airs:ai:' + channel, ...args);
contextBridge.exposeInMainWorld('airsDesktop', {
  onPageAction: (callback) => { ipcRenderer.on('airs:page-action', (_event, action) => callback(action)); },
  onPreferences: (callback) => { ipcRenderer.on('airs:preferences', (_event, panel) => callback(panel)); },
  savePdf: (bytes) => ipcRenderer.invoke('airs:save-pdf', bytes),
  exportFile: (name, bytes, extension) => ipcRenderer.invoke('airs:export', name, bytes, extension),
  pdfGuide: {
    platform: process.platform,
    action: () => ipcRenderer.invoke('airs:pdf-guide-action'),
    onOffer: (callback) => { ipcRenderer.on('airs:offer-pdf-guide', () => callback()); },
  },
  openPdfs: () => ipcRenderer.invoke('airs:choose-pdfs'),
  dropPdfs: (files) => ipcRenderer.invoke('airs:drop-pdfs', files.map((file) => webUtils.getPathForFile(file)).filter(Boolean)),
  reportReaderState: (dirty, busy) => { ipcRenderer.send('airs:reader-state', dirty, busy); },
  pageClipboard: {
    copy: (copied) => ipcRenderer.invoke('airs:copy-pages', copied),
    paste: () => ipcRenderer.invoke('airs:paste-pages'),
    onSize: (callback) => { ipcRenderer.on('airs:page-clipboard-size', (_event, size) => callback(size)); },
  },
  onOpenPdf(callback) {
    ipcRenderer.on('airs:open-pdf', (_event, file) => callback(file));
    return ipcRenderer.invoke('airs:reader-ready');
  },
  discardPdf: (id) => ipcRenderer.invoke('airs:discard-pdf', id),
  ai: {
    settings: () => ai('settings'),
    onSettingsChanged: (callback) => { ipcRenderer.on('airs:ai:settings-changed', () => callback()); },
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
