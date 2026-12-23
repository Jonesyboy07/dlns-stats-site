import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';
import { createPreviewNavigation } from './preview-navigation.js';

class Contents extends EventEmitter {
  constructor() { super(); this.url = 'about:blank'; this.loading = false; this.requests = []; }
  getURL() { return this.url; }
  isLoading() { return this.loading; }
  loadURL(url) {
    this.loading = true;
    return new Promise((resolve, reject) => this.requests.push({ url, resolve, reject }));
  }
  ready(index) {
    const request = this.requests[index];
    this.url = request.url;
    this.loading = false;
    this.emit('dom-ready');
    request.resolve();
  }
}

test('superseded navigation waits for the latest page without surfacing ERR_ABORTED', async () => {
  const contents = new Contents();
  const navigate = createPreviewNavigation(contents);
  const first = navigate('http://local/first');
  const second = navigate('http://local/second');
  contents.requests[0].reject(Object.assign(new Error('ERR_ABORTED (-3)'), { code: 'ERR_ABORTED' }));
  contents.ready(1);
  assert.deepEqual(await Promise.all([first, second]), ['http://local/second', 'http://local/second']);
});

test('an aborted navigation keeps the currently loaded page and real errors still surface', async () => {
  const contents = new Contents();
  const navigate = createPreviewNavigation(contents);
  contents.url = 'http://local/current';
  const aborted = navigate('http://local/next');
  contents.requests[0].reject(Object.assign(new Error('ERR_ABORTED (-3)'), { errno: -3 }));
  assert.equal(await aborted, 'http://local/current');
  const failed = navigate('http://local/fail');
  contents.requests[1].reject(new Error('network failure'));
  await assert.rejects(failed, /network failure/);
});

test('an unchanged page is reused unless a forced reload is requested', async () => {
  const contents = new Contents();
  const navigate = createPreviewNavigation(contents);
  contents.url = 'http://local/current';
  assert.equal(await navigate('http://local/current'), 'http://local/current');
  const forced = navigate('http://local/current', { force: true });
  contents.ready(0);
  assert.equal(await forced, 'http://local/current');
});
