import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { EditorCache, localPage } from './editor-cache.js';
import { pythonExecutable } from './python-executable.js';

test('persists editor state and found pages without accepting external paths', (t) => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'dlns-editor-cache-'));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const directory = path.join(base, 'appdata');
  const cache = new EditorCache(directory, base);
  cache.save({ lastPath: '/match/42?tab=timeline', lastKey: 'content.test', queueActive: true });
  cache.rememberPage('content.test', '/match/42?tab=timeline');
  cache.rememberPage('content.external', 'https://example.com');
  assert.equal(localPage('//example.com'), null);
  assert.equal(localPage('/match/42?tab=timeline'), '/match/42?tab=timeline');
  const next = new EditorCache(directory, base);
  assert.equal(next.state.lastPath, '/match/42?tab=timeline');
  assert.equal(next.state.lastKey, 'content.test');
  assert.equal(next.state.queueActive, true);
  assert.equal(next.state.pages['content.test'].path, '/match/42?tab=timeline');
  assert.equal(next.state.pages['content.external'], undefined);
});

test('finds real example IDs and reuses them for an unchanged database', (t) => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'dlns-editor-examples-'));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const data = path.join(base, 'data');
  fs.mkdirSync(data);
  const database = path.join(data, 'dlns.sqlite3');
  const script = `import sqlite3,sys; c=sqlite3.connect(sys.argv[1]); c.executescript("CREATE TABLE matches(match_id,event_week,event_team_a,start_time,match_vod); CREATE TABLE players(match_id,account_id,hero_id,raw_items_json); CREATE TABLE match_bans(match_id,team,hero_id); INSERT INTO matches VALUES(42,66,'Team', '2026-01-01','https://example.test'); INSERT INTO players VALUES(42,7,12,'[]'); INSERT INTO players VALUES(42,8,13,'[]'); INSERT INTO match_bans VALUES(42,'team_a',12);"); c.commit()`;
  const python = spawnSync(pythonExecutable(process.cwd()), ['-c', script, database], { encoding: 'utf8' });
  assert.equal(python.status, 0, python.stderr);
  const cache = new EditorCache(path.join(base, 'cache'), base);
  assert.deepEqual(cache.examples(), { match: 42, matchBans: 42, matchBansPages: [42], matchVod: 42, matchVodPages: [42], player: 7, hero: 12, playerHero: { player: 7, hero: 12 }, week: 66, team: 'Team' });
  const saved = fs.readFileSync(cache.filename, 'utf8');
  const reopened = new EditorCache(path.join(base, 'cache'), base);
  assert.deepEqual(reopened.examples(), cache.state.examples);
  assert.equal(fs.readFileSync(cache.filename, 'utf8'), saved);
});
