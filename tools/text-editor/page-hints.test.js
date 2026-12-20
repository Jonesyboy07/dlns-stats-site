import assert from 'node:assert/strict';
import test from 'node:test';
import { suggestedPage } from './page-hints.js';

test('suggests a page for known sources without inventing parameterized routes', () => {
  assert.equal(suggestedPage({ type: 'catalog', key: 'navigation.home' }), '/');
  assert.equal(suggestedPage({ type: 'catalog', key: 'content.x', origin: { file: 'frontend/src/pages/Community.jsx' } }), '/community');
  assert.equal(suggestedPage({ type: 'catalog', key: 'content.x', origin: { file: 'frontend/src/components/heroes/HeroPanels.jsx' } }), '/hero/1');
  assert.equal(suggestedPage({ type: 'catalog', key: 'content.x', origin: { file: 'frontend/src/pages/PlayerDetail.jsx' } }), null);
});
