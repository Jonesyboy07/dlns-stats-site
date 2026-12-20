import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { pythonExecutable } from './python-executable.js';
import { updateCatalog } from './inventory.js';

const here = path.dirname(fileURLToPath(import.meta.url));

function previewEnvironment() {
  const env = {};
  for (const key of ['PATH', 'Path', 'SYSTEMROOT', 'SystemRoot', 'WINDIR', 'TEMP',
    'TMP', 'APPDATA', 'LOCALAPPDATA', 'USERPROFILE', 'HOME']) {
    if (process.env[key] !== undefined) env[key] = process.env[key];
  }
  return env;
}

export function removeSnapshotEntry(target) {
  const info = fs.lstatSync(target);
  if (info.isSymbolicLink() || !info.isDirectory()) {
    fs.unlinkSync(target);
    return;
  }
  for (const entry of fs.readdirSync(target)) {
    removeSnapshotEntry(path.join(target, entry));
  }
  fs.rmdirSync(target);
}

export class PreviewManager {
  constructor(root, onExit) {
    this.root = root;
    this.onExit = onExit;
    this.child = null;
    this.snapshot = null;
    this.stopping = false;
    this.draft = null;
    this.draftBuild = null;
  }

  async start() {
    if (this.child) throw new Error('The preview is already running.');
    this.snapshot = fs.mkdtempSync(path.join(os.tmpdir(), 'dlns-text-preview-'));
    const token = randomBytes(32).toString('hex');
    const env = previewEnvironment();
    env.DLNS_PREVIEW_TOKEN = token;
    env.PYTHONDONTWRITEBYTECODE = '1';
    const child = spawn(pythonExecutable(this.root), [path.join(here, 'preview.py'), this.root, this.snapshot], {
      cwd: this.snapshot,
      env,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    this.child = child;

    return new Promise((resolve, reject) => {
      let output = '';
      let errorOutput = '';
      let ready = false;
      let settled = false;
      const timer = setTimeout(() => {
        child.kill();
        if (!settled) {
          settled = true;
          reject(new Error('Preview startup timed out.'));
        }
      }, 120000);
      child.stdout.setEncoding('utf8');
      child.stderr.setEncoding('utf8');
      child.stdout.on('data', (data) => {
        output = (output + data).slice(-200000);
        const match = output.match(/DLNS_PREVIEW_READY=(\{[^\n]+\})/);
        if (!ready && match) {
          ready = true;
          clearTimeout(timer);
          const { port, cdnAssetCount, warnings } = JSON.parse(match[1]);
          settled = true;
          resolve({ port, token, cdnAssetCount, warnings });
        }
      });
      child.stderr.on('data', (data) => { errorOutput = (errorOutput + data).slice(-200000); });
      child.on('error', (error) => {
        clearTimeout(timer);
        if (!settled) {
          settled = true;
          reject(new Error(`Unable to start Python: ${error.message}`));
        }
      });
      child.on('close', async (code) => {
        clearTimeout(timer);
        const unexpected = !this.stopping;
        this.child = null;
        if (this.draftBuild) {
          try {
            await this.draftBuild;
          } catch (error) {
            this.onExit(`Preview update failed while stopping: ${error.message}`);
          }
        }
        try {
          this.cleanup();
        } catch (error) {
          this.onExit(`Could not remove the preview copy: ${error.message}`);
        }
        if (!settled) {
          settled = true;
          reject(new Error(`Preview failed (exit ${code}).\n${errorOutput || output}`));
        } else if (ready && unexpected) {
          this.onExit(`Preview stopped unexpectedly (exit ${code}).\n${errorOutput}`);
        }
      });
    });
  }

  async stop() {
    let buildError;
    if (this.draftBuild) {
      try { await this.draftBuild; } catch (error) { buildError = error; }
    }
    const child = this.child;
    if (!child) {
      this.cleanup();
      if (buildError) throw buildError;
      return;
    }
    this.stopping = true;
    await new Promise((resolve, reject) => {
      child.once('close', resolve);
      if (!child.kill()) reject(new Error('Unable to stop the preview process.'));
    });
    this.stopping = false;
    if (buildError) throw buildError;
  }

  cleanup() {
    if (!this.snapshot) return;
    if (fs.existsSync(this.snapshot)) removeSnapshotEntry(this.snapshot);
    this.snapshot = null;
    this.draft = null;
  }

  async updateDraft(key, original, value) {
    if (!this.child || !this.snapshot) throw new Error('Start the preview first.');
    if (this.draftBuild) throw new Error('A preview update is already running.');
    const previous = this.draft;
    if (previous?.key === key && previous.value === value) return false;
    if (!previous && original === value) return false;
    if (previous) updateCatalog(this.snapshot, previous.key, previous.value, previous.original);
    try {
      if (original !== value) updateCatalog(this.snapshot, key, original, value);
    } catch (error) {
      if (previous) updateCatalog(this.snapshot, previous.key, previous.original, previous.value);
      throw error;
    }
    this.draft = original === value ? null : { key, original, value };
    const build = this.buildDraft();
    this.draftBuild = build;
    try {
      await build;
    } catch (error) {
      if (this.draft) updateCatalog(this.snapshot, key, value, original);
      if (previous) updateCatalog(this.snapshot, previous.key, previous.original, previous.value);
      this.draft = previous;
      throw error;
    } finally {
      this.draftBuild = null;
    }
    return true;
  }

  commitDraft(key, value) {
    if (this.draft?.key === key && this.draft.value === value) this.draft = null;
  }

  async buildDraft() {
    const output = fs.mkdtempSync(path.join(this.snapshot, '.draft-build-'));
    const vite = path.join(this.root, 'frontend', 'node_modules', 'vite', 'bin', 'vite.js');
    try {
      await new Promise((resolve, reject) => {
        const child = spawn(process.execPath, [vite, 'build', '--configLoader', 'runner', '--outDir', output], {
          cwd: path.join(this.snapshot, 'frontend'),
          env: { ...previewEnvironment(), ELECTRON_RUN_AS_NODE: '1' },
          windowsHide: true,
          stdio: ['ignore', 'pipe', 'pipe'],
        });
        let outputText = '';
        child.stdout.on('data', (data) => { outputText = (outputText + data).slice(-200000); });
        child.stderr.on('data', (data) => { outputText = (outputText + data).slice(-200000); });
        child.on('error', reject);
        child.on('close', (code) => code === 0 ? resolve() :
          reject(new Error(`Preview update failed (exit ${code}):\n${outputText}`)));
      });
      fs.cpSync(output, path.join(this.snapshot, 'public', 'react-app'), { recursive: true, force: true });
    } finally {
      if (fs.existsSync(output)) removeSnapshotEntry(output);
    }
  }
}
