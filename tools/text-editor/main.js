import { app, BrowserWindow, WebContentsView, ipcMain, session, shell } from 'electron';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { migrateText, scanInventory, setVerification, updateCatalog, updateContent } from './inventory.js';
import { PreviewManager } from './preview-manager.js';
import { isPreviewUrl as matchesPreviewUrl, isCdnAsset, removePrivateHeaders } from './network-policy.js';
import { suggestedPage } from './page-hints.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..', '..');
const SIDEBAR_WIDTH = 500;
const TOOLBAR_HEIGHT = 62;
let window;
let previewView;
let previewOrigin = null;
let previewToken = null;
let inspectMode = false;
let inspectRequestId = 0;
let quitting = false;

const preview = new PreviewManager(root, (message) => {
  previewOrigin = null;
  previewToken = null;
  if (previewView) previewView.setVisible(false);
  if (window && !window.isDestroyed()) window.webContents.send('preview-error', message);
});

function isPreviewUrl(value) {
  return matchesPreviewUrl(value, previewOrigin);
}

function layoutPreview() {
  if (!window || !previewView) return;
  const [width, height] = window.getContentSize();
  previewView.setBounds({
    x: SIDEBAR_WIDTH,
    y: TOOLBAR_HEIGHT,
    width: Math.max(0, width - SIDEBAR_WIDTH),
    height: Math.max(0, height - TOOLBAR_HEIGHT),
  });
}

function setPreviewInspectMode(enabled) {
  const contents = previewView.webContents;
  const requestId = ++inspectRequestId;
  const previous = inspectMode;
  inspectMode = enabled;
  return new Promise((resolve, reject) => {
    const cleanup = () => {
      clearTimeout(timer);
      ipcMain.removeListener('inspect-mode-ready', onReady);
    };
    const onReady = (event, id) => {
      if (event.sender !== contents || event.senderFrame !== contents.mainFrame || id !== requestId) return;
      cleanup();
      resolve();
    };
    const timer = setTimeout(() => {
      cleanup();
      inspectMode = previous;
      if (!contents.isDestroyed()) contents.send('inspect-mode', previous);
      reject(new Error('Could not change text selection mode in the preview. Try again.'));
    }, 5000);
    ipcMain.on('inspect-mode-ready', onReady);
    try {
      contents.send('inspect-mode', enabled, requestId);
    } catch (error) {
      cleanup();
      inspectMode = previous;
      reject(error);
    }
  });
}

async function loadPreview(url) {
  const contents = previewView.webContents;
  let onReady;
  const ready = new Promise((resolve) => {
    onReady = resolve;
    contents.once('dom-ready', onReady);
  });
  const loading = contents.loadURL(url);
  try {
    await Promise.race([ready, loading]);
  } finally {
    contents.removeListener('dom-ready', onReady);
  }
  loading.catch((error) => {
    if (!error.message.includes('ERR_ABORTED') && window && !window.isDestroyed()) {
      window.webContents.send('preview-error', `Preview navigation failed: ${error.message}`);
    }
  });
}

function installHandlers() {
  const handle = (name, callback) => ipcMain.handle(name, (event, ...args) => {
    if (!window || event.sender !== window.webContents || event.senderFrame !== window.webContents.mainFrame) {
      throw new Error('Untrusted editor request.');
    }
    return callback(...args);
  });
  handle('inventory', () => {
    const result = scanInventory(root);
    result.items = result.items.map((item) => ({ ...item, page: suggestedPage(item) }));
    return result;
  });
  handle('update-text', (key, oldValue, newValue) => updateCatalog(root, key, oldValue, newValue));
  handle('update-content', (candidate, value) => updateContent(root, candidate, value));
  handle('migrate-text', (candidate, key, value, section) => migrateText(root, candidate, key, value, section));
  handle('set-verification', (key, value, verified) => setVerification(root, key, value, verified));
  handle('accept-verification', (key, original, value) => {
    updateCatalog(root, key, original, value);
    preview.commitDraft(key, value);
    try {
      setVerification(root, key, value, true);
    } catch (error) {
      throw new Error(`Text was saved but could not be marked verified: ${error.message}`);
    }
  });
  handle('preview-draft', (key, original, value) => {
    if (typeof key !== 'string' || typeof original !== 'string' || typeof value !== 'string' ||
        value.length > 100000) throw new Error('Invalid preview draft.');
    return preview.updateDraft(key, original, value);
  });
  handle('reload-preview', async () => {
    const url = previewView.webContents.getURL();
    if (!isPreviewUrl(url)) throw new Error('The preview is not on a local site page.');
    await previewView.webContents.session.clearCache();
    await loadPreview(url);
  });
  handle('open-source', async (candidate) => {
    const current = scanInventory(root).items.find((item) =>
      item.type === candidate?.type && (item.type === 'catalog' ?
        item.key === candidate?.key : item.file === candidate?.file && item.line === candidate?.line));
    if (!current) throw new Error('Source location no longer exists in the inventory.');
    const relative = current.type === 'catalog' ? current.origin?.file : current.file;
    if (typeof relative !== 'string' || relative.split('/').some((part) => !part || part === '.' || part === '..') ||
        relative.includes('\\')) throw new Error('Invalid source location.');
    const error = await shell.openPath(path.join(root, ...relative.split('/')));
    if (error) throw new Error(error);
  });
  handle('start-preview', async (requestedPath = '/') => {
    inspectMode = false;
    previewView.setVisible(false);
    previewOrigin = null;
    previewToken = null;
    await preview.stop();
    await previewView.webContents.session.clearStorageData();
    const { port, token, cdnAssetCount, warnings } = await preview.start();
    previewOrigin = `http://127.0.0.1:${port}`;
    previewToken = token;
    const url = new URL(requestedPath, previewOrigin);
    if (!isPreviewUrl(url.href)) throw new Error('Preview navigation must remain on the local site.');
    await loadPreview(url.href);
    previewView.setVisible(true);
    return { path: url.pathname + url.search, cdnAssetCount, warnings };
  });
  handle('navigate-preview', async (requestedPath) => {
    if (!previewOrigin) throw new Error('Start the preview first.');
    if (typeof requestedPath !== 'string') throw new Error('Enter a local path.');
    const url = new URL(requestedPath, previewOrigin);
    if (!isPreviewUrl(url.href)) throw new Error('Preview navigation must remain on the local site.');
    await loadPreview(url.href);
    return { path: url.pathname + url.search };
  });
  handle('inspect-mode', (enabled) => {
    if (typeof enabled !== 'boolean') throw new Error('Invalid inspect mode.');
    if (!previewOrigin) throw new Error('Start the preview first.');
    return setPreviewInspectMode(enabled);
  });
  ipcMain.on('preview-text-picked', (event, text) => {
    if (!previewView || event.sender !== previewView.webContents ||
        event.senderFrame !== previewView.webContents.mainFrame ||
        typeof text !== 'string' || text.length > 2000) return;
    window.webContents.send('preview-text-picked', text);
  });
}

async function createWindow() {
  window = new BrowserWindow({
    width: 1500,
    height: 900,
    minWidth: 950,
    minHeight: 650,
    title: 'DLNS Text Editor',
    webPreferences: {
      preload: path.join(here, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  const previewSession = session.fromPartition('dlns-text-preview');
  previewSession.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  previewSession.on('will-download', (event) => event.preventDefault());
  previewSession.webRequest.onBeforeRequest((details, callback) => {
    const allowed = isPreviewUrl(details.url) || isCdnAsset(details) ||
      details.url.startsWith('data:') || details.url.startsWith('blob:');
    callback({ cancel: !allowed });
  });
  previewSession.webRequest.onBeforeSendHeaders((details, callback) => {
    if (isPreviewUrl(details.url) && previewToken) {
      details.requestHeaders['X-DLNS-Preview-Token'] = previewToken;
    } else if (isCdnAsset(details)) {
      removePrivateHeaders(details.requestHeaders);
    }
    callback({ requestHeaders: details.requestHeaders });
  });
  previewView = new WebContentsView({
    webPreferences: {
      session: previewSession,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      preload: path.join(here, 'preview-preload.cjs'),
    },
  });
  previewView.setVisible(false);
  previewView.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  previewView.webContents.on('dom-ready', () => {
    previewView.webContents.send('inspect-mode', inspectMode);
  });
  previewView.webContents.on('will-navigate', (event, url) => {
    if (!isPreviewUrl(url)) event.preventDefault();
  });
  previewView.webContents.on('did-navigate', (_event, url) => {
    if (isPreviewUrl(url)) {
      const location = new URL(url);
      window.webContents.send('preview-location', location.pathname + location.search);
    }
  });
  previewView.webContents.on('did-navigate-in-page', (_event, url) => {
    if (isPreviewUrl(url)) {
      const location = new URL(url);
      window.webContents.send('preview-location', location.pathname + location.search);
    }
  });
  window.contentView.addChildView(previewView);
  window.on('resize', layoutPreview);
  layoutPreview();
  await window.loadFile(path.join(here, 'index.html'));
}

app.whenReady().then(async () => {
  installHandlers();
  await createWindow();
});

app.on('window-all-closed', () => app.quit());
app.on('before-quit', (event) => {
  if (quitting) return;
  event.preventDefault();
  quitting = true;
  preview.stop().then(() => app.quit()).catch((error) => {
    console.error(`Could not clean up preview: ${error.message}`);
    app.exit(1);
  });
});
