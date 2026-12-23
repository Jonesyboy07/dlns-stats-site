import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { buildPageIndex, resolvePage, suggestedPage } from './page-hints.js';

test('suggests a page for known sources without inventing parameterized routes', () => {
  assert.equal(suggestedPage({ type: 'catalog', key: 'navigation.home' }), '/');
  assert.equal(suggestedPage({ type: 'catalog', key: 'content.x', origin: { file: 'frontend/src/pages/Community.jsx' } }), '/community');
  assert.equal(suggestedPage({ type: 'catalog', key: 'content.x', origin: { file: 'frontend/src/components/heroes/HeroPanels.jsx' } }), null);
  assert.equal(suggestedPage({ type: 'catalog', key: 'content.x', origin: { file: 'frontend/src/components/heroes/HeroPanels.jsx' } }, { hero: 23 }), '/hero/23');
  assert.equal(suggestedPage({ type: 'catalog', key: 'content.x', origin: { file: 'frontend/src/pages/PlayerDetail.jsx' } }), null);
  assert.equal(resolvePage('/player/{player}/hero/{hero}', { player: 7, hero: 8, playerHero: { player: 7, hero: 9 } }), '/player/7/hero/9');
  assert.equal(resolvePage('/team/{team}', { team: 'A & B' }), '/team/A%20%26%20B');
  assert.equal(resolvePage('/match/{match}?tab=timeline', { match: 123 }), '/match/123?tab=timeline');
  assert.equal(resolvePage('/player/{player}/hero/{hero}', { player: 7, hero: 8 }), null);
  assert.equal(suggestedPage({ type: 'catalog', key: 'content.x', origin: { file: 'frontend/src/components/items/ItemsTable.jsx' } }), '/items');
  assert.equal(suggestedPage({ type: 'catalog', key: 'templates.match_Filter_Players', origin: { file: 'templates/match.html' } }, { match: 42 }),
    '/__text-editor/template/match/42');
  const index = buildPageIndex(process.cwd(), { match: 1, matchBans: 42, matchVod: 43 });
  assert.equal(index({ type: 'catalog', key: 'frontend_components.MatchHeader_Bans', origin: { file: 'frontend/src/components/MatchHeader.jsx' } }).page, '/match/42');
  assert.equal(index({ type: 'catalog', key: 'frontend_components.MatchHeader_Watch_the_match_VOD', origin: { file: 'frontend/src/components/MatchHeader.jsx' } }).page, '/match/43');
  const alternatives = buildPageIndex(process.cwd(), { match: 1, matchBans: 42, matchBansPages: [42, 43, 44] });
  assert.deepEqual(alternatives({ type: 'catalog', key: 'frontend_components.MatchHeader_Bans', origin: { file: 'frontend/src/components/MatchHeader.jsx' } }).pages,
    ['/match/42', '/match/43', '/match/44']);
  assert.equal(suggestedPage({ type: 'catalog', key: 'frontend_components.MatchHeader_Bans', origin: { file: 'frontend/src/components/MatchHeader.jsx' } }, { match: 1 }), null);
});

test('indexes component imports and catalog origins to find multiple example pages', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dlns-page-index-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const write = (file, source) => {
    const filename = path.join(root, ...file.split('/'));
    fs.mkdirSync(path.dirname(filename), { recursive: true });
    fs.writeFileSync(filename, source);
  };
  write('frontend/src/pages/MatchDetail.jsx', 'import Shared from "../components/Shared";');
  write('frontend/src/pages/PlayerDetail.jsx', 'import Shared from "../components/Shared";');
  write('frontend/src/components/Shared.jsx', '__dlnsSiteText("content.shared")');
  const index = buildPageIndex(root, { match: 100, player: 200 });
  assert.deepEqual(index({ type: 'catalog', key: 'content.shared' }).pages, ['/match/100', '/player/200']);
  assert.equal(index({ type: 'catalog', key: 'content.shared' }).origin.file, 'frontend/src/components/Shared.jsx');
});
