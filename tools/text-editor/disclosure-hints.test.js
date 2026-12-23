import assert from 'node:assert/strict';
import test from 'node:test';
import { disclosureHints } from './disclosure-hints.js';

test('locates submenu items and settings content behind their controls', () => {
  assert.deepEqual(disclosureHints({ type: 'catalog', key: 'navigation.heroes' }), [{
    selectors: ['button[aria-controls="nav-desktop-stats"]', 'button[aria-controls="nav-mobile-stats"]'],
  }]);
  assert.deepEqual(disclosureHints({ type: 'catalog', key: 'navigation.stats' }), []);
  assert.deepEqual(disclosureHints({
    type: 'catalog', key: 'frontend_components.SettingsMenu_Darker_theme',
    origin: { file: 'frontend/src/components/SettingsMenu.jsx' },
  }), [{ selectors: ['button[aria-controls="settings-desktop"]', 'button[aria-controls="settings-mobile"]'] }]);
});

test('opens component tabs and scoped accordions without inventing controls for unknown text', () => {
  assert.deepEqual(disclosureHints({
    type: 'catalog', key: 'frontend_components_player.DamageProfile_title',
    origin: { file: 'frontend/src/components/player/DamageProfile.jsx' },
  }), [{ tab: 'Profile' }]);
  assert.deepEqual(disclosureHints({
    type: 'catalog', key: 'frontend_components_player.HeroPool_No_result',
    origin: { file: 'frontend/src/components/player/HeroPool.jsx' },
  }), [{ selector: '[role="button"][aria-expanded="false"]', scope: 'Hero pool' }]);
  assert.deepEqual(disclosureHints({ type: 'catalog', key: 'content.other' }), []);
});
