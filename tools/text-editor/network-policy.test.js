import assert from 'node:assert/strict';
import test from 'node:test';
import { isCdnAsset, isPreviewUrl, removePrivateHeaders } from './network-policy.js';

test('allows only local preview and the site CDN asset requests', () => {
  const asset = {
    url: 'https://cdn.dlns-stats.co.uk/public/images/logo.png',
    method: 'GET',
    resourceType: 'image',
  };
  assert.equal(isCdnAsset(asset), true);
  assert.equal(isCdnAsset({ ...asset, method: 'POST' }), false);
  assert.equal(isCdnAsset({ ...asset, resourceType: 'script' }), false);
  assert.equal(isCdnAsset({ ...asset, url: 'https://cdn.dlns-stats.co.uk.evil.test/public/images/a' }), false);
  assert.equal(isCdnAsset({ ...asset, url: 'https://cdn.dlns-stats.co.uk/admin/a' }), false);
  assert.equal(isPreviewUrl('http://127.0.0.1:1234/page', 'http://127.0.0.1:1234'), true);
  assert.equal(isPreviewUrl('http://127.0.0.1:5678/page', 'http://127.0.0.1:1234'), false);
});

test('removes private headers from CDN requests', () => {
  const headers = {
    'X-DLNS-Preview-Token': 'secret',
    Cookie: 'private',
    Referer: 'http://127.0.0.1:1234/users/123',
    Authorization: 'secret',
    Accept: 'image/*',
  };
  assert.deepEqual(removePrivateHeaders(headers), { Accept: 'image/*' });
});
