import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { pythonExecutable } from './python-executable.js';

const examplesScript = fileURLToPath(new URL('./page_examples.py', import.meta.url));

export function localPage(value) {
  if (typeof value !== 'string' || !value.startsWith('/') || value.startsWith('//') || value.includes('\\')) return null;
  try {
    const url = new URL(value, 'http://127.0.0.1');
    return url.pathname + url.search;
  } catch {
    return null;
  }
}

export class EditorCache {
  constructor(directory, root) {
    this.directory = directory;
    this.root = root;
    this.filename = path.join(directory, 'editor-cache.json');
    this.state = { version: 1, lastPath: '/', lastKey: null, queueActive: false, pages: {} };
    if (fs.existsSync(this.filename)) {
      const data = JSON.parse(fs.readFileSync(this.filename, 'utf8'));
      if (data.version !== 1 || typeof data.pages !== 'object' || !data.pages) throw new Error('Unsupported text editor cache format.');
      this.state = { ...this.state, ...data };
    }
  }

  save(patch) {
    const state = { ...this.state, ...patch };
    if (state.lastPath !== undefined) state.lastPath = localPage(state.lastPath) || '/';
    fs.mkdirSync(this.directory, { recursive: true });
    const temporary = `${this.filename}.tmp`;
    fs.writeFileSync(temporary, `${JSON.stringify(state, null, 2)}\n`, 'utf8');
    fs.renameSync(temporary, this.filename);
    this.state = state;
    return state;
  }

  rememberPage(key, page) {
    const route = localPage(page);
    if (typeof key !== 'string' || !route) return;
    this.save({ pages: { ...this.state.pages, [key]: { path: route, foundAt: new Date().toISOString() } } });
  }

  examples() {
    const database = path.join(this.root, 'data', 'dlns.sqlite3');
    if (!fs.existsSync(database)) return {};
    const stat = fs.statSync(database);
    const signature = `${stat.size}:${stat.mtimeMs}`;
    if (this.state.databaseSignature === signature && this.state.examples && this.state.examplesVersion === 3) return this.state.examples;
    const result = spawnSync(pythonExecutable(this.root), [examplesScript, database], {
      encoding: 'utf8', windowsHide: true,
    });
    if (result.error || result.status !== 0) throw new Error(`Could not find example pages: ${result.error?.message || result.stderr.trim()}`);
    const examples = JSON.parse(result.stdout);
    this.save({ databaseSignature: signature, examplesVersion: 3, examples });
    return examples;
  }
}
