import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { PreviewManager, removeSnapshotEntry } from './preview-manager.js';

test('snapshot cleanup removes directory links without touching their targets', (t) => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'dlns-link-test-'));
  const original = path.join(base, 'original');
  const snapshot = path.join(base, 'snapshot');
  fs.mkdirSync(original);
  fs.mkdirSync(snapshot);
  fs.writeFileSync(path.join(original, 'sentinel'), 'keep');
  fs.symlinkSync(original, path.join(snapshot, 'linked-dependencies'),
    process.platform === 'win32' ? 'junction' : 'dir');
  t.after(() => {
    if (fs.existsSync(snapshot)) removeSnapshotEntry(snapshot);
    if (fs.existsSync(original)) removeSnapshotEntry(original);
    fs.rmdirSync(base);
  });
  removeSnapshotEntry(snapshot);
  assert.equal(fs.readFileSync(path.join(original, 'sentinel'), 'utf8'), 'keep');
});

test('drafts stay in the snapshot, replace previous drafts, and roll back failed builds', async (t) => {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'dlns-draft-test-'));
    t.after(() => removeSnapshotEntry(base));
    const root = path.join(base, 'root');
    const snapshot = path.join(base, 'snapshot');
    for (const directory of [root, snapshot]) {
      fs.mkdirSync(path.join(directory, 'localisation', 'en'), { recursive: true });
      fs.writeFileSync(path.join(directory, 'localisation', 'en', 'sample.json'),
        JSON.stringify({ first: 'Original', second: 'Another' }));
    }
    const read = (directory) => JSON.parse(fs.readFileSync(
      path.join(directory, 'localisation', 'en', 'sample.json'), 'utf8'));
    const preview = new PreviewManager(root, () => {});
    preview.snapshot = snapshot;
    preview.child = {};
    preview.buildDraft = async () => {};
    await preview.updateDraft('sample.first', 'Original', 'Draft');
    assert.equal(read(root).first, 'Original');
    assert.equal(read(snapshot).first, 'Draft');
    await preview.updateDraft('sample.second', 'Another', 'Second draft');
    assert.deepEqual(read(snapshot), { first: 'Original', second: 'Second draft' });
    preview.buildDraft = async () => { throw new Error('build failed'); };
    await assert.rejects(preview.updateDraft('sample.first', 'Original', 'Bad draft'), /build failed/);
    assert.deepEqual(read(snapshot), { first: 'Original', second: 'Second draft' });
    preview.buildDraft = async () => {};
    await preview.updateDraft('sample.second', 'Another', 'Another');
    assert.deepEqual(read(snapshot), read(root));
});
