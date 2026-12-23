const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('textEditor', {
  inventory: () => ipcRenderer.invoke('inventory'),
  editorState: () => ipcRenderer.invoke('editor-state'),
  rememberState: (patch) => ipcRenderer.invoke('remember-state', patch),
  rememberPage: (key, path) => ipcRenderer.invoke('remember-page', key, path),
  updateText: (key, oldValue, newValue) => ipcRenderer.invoke('update-text', key, oldValue, newValue),
  updateContent: (candidate, value) => ipcRenderer.invoke('update-content', candidate, value),
  migrateText: (candidate, key, value, section) => ipcRenderer.invoke('migrate-text', candidate, key, value, section),
  setVerification: (key, value, verified) => ipcRenderer.invoke('set-verification', key, value, verified),
  acceptVerification: (key, original, value) => ipcRenderer.invoke('accept-verification', key, original, value),
  previewDraft: (key, original, value) => ipcRenderer.invoke('preview-draft', key, original, value),
  reloadPreview: () => ipcRenderer.invoke('reload-preview'),
  openSource: (candidate) => ipcRenderer.invoke('open-source', candidate),
  startPreview: (path) => ipcRenderer.invoke('start-preview', path),
  navigatePreview: (path) => ipcRenderer.invoke('navigate-preview', path),
  highlightPreview: (target) => ipcRenderer.invoke('highlight-preview', target),
  setInspectMode: (enabled) => ipcRenderer.invoke('inspect-mode', enabled),
  onPreviewError: (callback) => ipcRenderer.on('preview-error', (_event, message) => callback(message)),
  onPreviewLocation: (callback) => ipcRenderer.on('preview-location', (_event, path) => callback(path)),
  onPreviewText: (callback) => ipcRenderer.on('preview-text-picked', (_event, text) => callback(text)),
  onPreviewHighlight: (callback) => ipcRenderer.on('preview-highlight-result', (_event, result) => callback(result)),
});
