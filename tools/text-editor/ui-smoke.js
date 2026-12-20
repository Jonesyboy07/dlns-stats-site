import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import electron from 'electron';
import { _electron as driver } from 'playwright-core';
import { removeSnapshotEntry } from './preview-manager.js';
import { pythonExecutable } from './python-executable.js';

const editor = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(editor, '..', '..');
const fixture = fs.mkdtempSync(path.join(os.tmpdir(), 'dlns-editor-ui-test-'));
const fixtureEditor = path.join(fixture, 'tools', 'text-editor');
const vite = path.join(root, 'frontend', 'node_modules', 'vite', 'bin', 'vite.js');
let app;

try {
  const python = pythonExecutable(root);
  const prepare = spawnSync(python, ['-c', `
import importlib.util, pathlib, sys
spec = importlib.util.spec_from_file_location("preview", sys.argv[1])
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)
module.prepare_snapshot(pathlib.Path(sys.argv[2]), pathlib.Path(sys.argv[3]))
`, path.join(editor, 'preview.py'), root, fixture], { encoding: 'utf8' });
  if (prepare.status !== 0) throw new Error(prepare.stderr || prepare.error?.message);

  fs.mkdirSync(path.dirname(fixtureEditor), { recursive: true });
  fs.cpSync(editor, fixtureEditor, {
    recursive: true,
    filter: (source) => path.basename(source) !== 'node_modules',
  });
  const linkType = process.platform === 'win32' ? 'junction' : 'dir';
  if (python !== 'python') {
    fs.symlinkSync(path.dirname(path.dirname(python)), path.join(fixture, '.venv'), linkType);
  }
  fs.symlinkSync(path.join(editor, 'node_modules'), path.join(fixtureEditor, 'node_modules'), linkType);
  fs.symlinkSync(path.join(root, 'frontend', 'node_modules'),
    path.join(fixture, 'frontend', 'node_modules'), linkType);
  const fixtureHeader = path.join(fixture, 'frontend', 'src', 'components', 'DLNS_Header.jsx');
  const originalHeader = fs.readFileSync(fixtureHeader, 'utf8');
  const wordmark = '>{__dlnsSiteText("frontend_components.DLNS_Header_DLNS_Stats")}</span>';
  assert.ok(originalHeader.includes(wordmark));
  fs.writeFileSync(fixtureHeader,
    originalHeader.replace(wordmark, ">{`DLNS ${'Stats'}`}</span>"));

  app = await driver.launch({ executablePath: electron, args: [fixtureEditor], timeout: 60000 });
  await app.firstWindow();
  let page;
  const deadline = Date.now() + 30000;
  while (!page && Date.now() < deadline) {
    page = app.windows().find((candidate) => candidate.url().startsWith('file:'));
    if (!page) await new Promise((resolve) => setTimeout(resolve, 100));
  }
  if (!page) throw new Error(`Editor window not found: ${app.windows().map((candidate) => candidate.url()).join(', ')}`);
  const pageErrors = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));
  try {
    await page.waitForFunction(() => document.querySelector('#preview-status')?.textContent === 'Preview ready.',
      null, { timeout: 90000 });
  } catch (error) {
    const status = await page.locator('#preview-status').count() ? await page.locator('#preview-status').textContent() : `Missing status on ${page.url()}`;
    const message = await page.locator('#message').count() ? await page.locator('#message').textContent() : '';
    throw new Error(`Preview did not start: ${status}\n${message}`, { cause: error });
  }
  await page.locator('#inspect').click();
  await page.waitForFunction(() => document.querySelector('#inspect')?.getAttribute('aria-pressed') === 'true');
  await page.locator('#inspect').click();
  await page.waitForFunction(() => document.querySelector('#inspect')?.getAttribute('aria-pressed') === 'false');
  await page.locator('#inspect').click();
  await page.waitForFunction(() => document.querySelector('#inspect')?.getAttribute('aria-pressed') === 'true');
  await app.evaluate(async ({ BrowserWindow }) => {
    const view = BrowserWindow.getAllWindows()[0].contentView.children[0];
    const point = await view.webContents.executeJavaScript(`new Promise((resolve, reject) => {
      const end = Date.now() + 10000;
      function check() {
        const element = [...document.querySelectorAll('header nav a, header nav button')].find((item) => {
          const box = item.getBoundingClientRect();
          return item.textContent.trim() === 'Community' && box.width > 0 && box.top >= 0 && box.bottom <= innerHeight;
        });
        if (element) {
          const box = element.getBoundingClientRect();
          resolve({ x: Math.round(box.left + box.width / 2), y: Math.round(box.top + box.height / 2) });
        } else if (Date.now() > end) reject(new Error('Community link not found'));
        else setTimeout(check, 100);
      }
      check();
    })`);
    view.webContents.focus();
    view.webContents.sendInputEvent({ type: 'mouseMove', ...point });
    view.webContents.sendInputEvent({ type: 'mouseDown', button: 'left', clickCount: 1, ...point });
    view.webContents.sendInputEvent({ type: 'mouseUp', button: 'left', clickCount: 1, ...point });
  });
  try {
    await page.waitForFunction(() => document.querySelector('#search')?.value.includes('Community'),
      null, { timeout: 10000 });
  } catch (error) {
    const state = {
      search: await page.locator('#search').inputValue(),
      message: await page.locator('#message').textContent(),
      inspect: await page.locator('#inspect').getAttribute('aria-pressed'),
      errors: pageErrors,
      url: await app.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows()[0].contentView.children[0].webContents.getURL()),
    };
    throw new Error(`Preview selection failed: ${JSON.stringify(state)}`, { cause: error });
  }
  await page.locator('.result').filter({ hasText: 'Catalog: navigation.community' }).first().click();
  await page.locator('#verify').click();
  await page.waitForFunction(() => document.querySelector('#verify')?.textContent === 'Mark need verifying');
  await page.locator('#value').fill('Community test copy');
  await page.locator('#save').click();
  await page.waitForFunction(() => document.querySelector('#save')?.disabled, null, { timeout: 10000 });
  await page.waitForFunction(() => !document.querySelector('#save')?.disabled &&
    document.querySelector('#preview-status')?.textContent === 'Preview ready.', null, { timeout: 120000 });
  const catalog = JSON.parse(fs.readFileSync(path.join(fixture, 'localisation', 'en', 'navigation.json'), 'utf8'));
  assert.equal(catalog.community, 'Community test copy');
  await page.locator('#verification-queue').click();
  assert.equal(await page.locator('.result').count(), 300);
  await page.locator('#load-more').click();
  assert.equal(await page.locator('.result').count(), 600);
  await page.locator('#search').fill('navigation.community');
  assert.equal(await page.locator('.result').filter({ hasText: 'Catalog: navigation.community' }).count(), 1);
  const waitForPreviewText = (text) => app.evaluate(async ({ BrowserWindow }, expected) => {
    const view = BrowserWindow.getAllWindows()[0].contentView.children[0];
    return view.webContents.executeJavaScript(`new Promise((resolve) => {
      const end = Date.now() + 15000;
      function check() {
        if (document.body.innerText.includes(${JSON.stringify(expected)})) resolve(true);
        else if (Date.now() > end) resolve(false);
        else setTimeout(check, 100);
      }
      check();
    })`);
  }, text);
  const waitForDraft = () => page.waitForFunction(() =>
    !document.querySelector('#accept')?.disabled, null, { timeout: 120000 });
  await page.locator('.result').filter({ hasText: 'Catalog: navigation.community' }).click();
  await waitForDraft();
  assert.equal(await page.locator('#path').inputValue(), '/');
  await page.locator('#value').fill('Queue draft copy');
  await waitForDraft();
  assert.equal(await waitForPreviewText('Queue draft copy'), true);
  assert.equal(JSON.parse(fs.readFileSync(path.join(fixture, 'localisation', 'en', 'navigation.json'), 'utf8')).community,
    'Community test copy');
  await page.locator('#search').fill('navigation.home');
  await page.locator('.result').filter({ hasText: 'Catalog: navigation.home' }).click();
  await waitForDraft();
  assert.equal(await waitForPreviewText('Community test copy'), true, 'Switching should discard the old draft');
  await page.locator('#search').fill('navigation.community');
  await page.locator('.result').filter({ hasText: 'Catalog: navigation.community' }).click();
  await waitForDraft();
  await page.locator('#value').fill('Discarded queue copy');
  await waitForDraft();
  await page.locator('#filter').selectOption('all');
  await page.waitForFunction(() => !document.querySelector('#go')?.disabled, null, { timeout: 120000 });
  assert.equal(await waitForPreviewText('Community test copy'), true, 'Leaving the queue should discard the draft');
  await page.locator('#verification-queue').click();
  await page.locator('#search').fill('navigation.community');
  await page.locator('.result').filter({ hasText: 'Catalog: navigation.community' }).click();
  await waitForDraft();
  await page.locator('#value').fill('Accepted queue copy');
  await waitForDraft();
  await page.locator('#accept').click();
  await page.waitForFunction(() => !document.querySelector('#search')?.disabled, null, { timeout: 120000 });
  const accepted = JSON.parse(fs.readFileSync(path.join(fixture, 'localisation', 'en', 'navigation.json'), 'utf8'));
  const verification = JSON.parse(fs.readFileSync(path.join(fixture, 'localisation', 'verification.json'), 'utf8'));
  assert.equal(accepted.community, 'Accepted queue copy');
  assert.ok(verification.verified['navigation.community']);
  await page.locator('#filter').selectOption('all');
  const rendered = await app.evaluate(async ({ BrowserWindow }) => {
    const view = BrowserWindow.getAllWindows()[0].contentView.children[0];
    return view.webContents.executeJavaScript(`new Promise((resolve) => {
      const end = Date.now() + 10000;
      function check() {
        if (document.body.innerText.includes('Accepted queue copy')) resolve(true);
        else if (Date.now() > end) resolve(false);
        else setTimeout(check, 100);
      }
      check();
    })`);
  });
  assert.equal(rendered, true, 'Edited text did not appear in the rebuilt preview');

  await page.locator('#inspect').click();
  await page.waitForFunction(() => document.querySelector('#inspect')?.getAttribute('aria-pressed') === 'true');
  await app.evaluate(async ({ BrowserWindow }) => {
    const view = BrowserWindow.getAllWindows()[0].contentView.children[0];
    const point = await view.webContents.executeJavaScript(`new Promise((resolve, reject) => {
      const end = Date.now() + 10000;
      function check() {
        const element = [...document.querySelectorAll('header a span')].find((item) => {
          const box = item.getBoundingClientRect();
          return item.textContent.trim() === 'DLNS Stats' && box.width > 0 && box.top >= 0 && box.bottom <= innerHeight;
        });
        if (element) {
          const box = element.getBoundingClientRect();
          resolve({ x: Math.round(box.left + box.width / 2), y: Math.round(box.top + box.height / 2) });
        } else if (Date.now() > end) reject(new Error('Wordmark not found'));
        else setTimeout(check, 100);
      }
      check();
    })`);
    view.webContents.focus();
    view.webContents.sendInputEvent({ type: 'mouseMove', ...point });
    view.webContents.sendInputEvent({ type: 'mouseDown', button: 'left', clickCount: 1, ...point });
    view.webContents.sendInputEvent({ type: 'mouseUp', button: 'left', clickCount: 1, ...point });
  });
  await page.waitForFunction(() => document.querySelector('#search')?.value.includes('DLNS Stats'),
    null, { timeout: 10000 });
  await page.locator('.result').filter({ hasText: 'frontend/src/components/DLNS_Header.jsx' }).first().click();
  const key = await page.locator('#key').inputValue();
  await page.locator('#value').fill('Test {{value1}}');
  await page.locator('#migrate').click();
  await page.waitForFunction(() => document.querySelector('#migrate')?.disabled, null, { timeout: 10000 });
  await page.waitForFunction(() => !document.querySelector('#save')?.disabled &&
    document.querySelector('#preview-status')?.textContent === 'Preview ready.', null, { timeout: 120000 });
  const updated = JSON.parse(fs.readFileSync(path.join(fixture, 'localisation', 'en', 'frontend_components.json'), 'utf8'));
  assert.equal(updated[key], 'Test {{value1}}');
  const source = fs.readFileSync(fixtureHeader, 'utf8');
  assert.ok(source.includes(`__dlnsSiteText("frontend_components.${key}",`));
  const dynamicRendered = await app.evaluate(async ({ BrowserWindow }) => {
    const view = BrowserWindow.getAllWindows()[0].contentView.children[0];
    return view.webContents.executeJavaScript(`new Promise((resolve) => {
      const end = Date.now() + 10000;
      function check() {
        if (document.body.innerText.includes('Test Stats')) resolve(true);
        else if (Date.now() > end) resolve(false);
        else setTimeout(check, 100);
      }
      check();
    })`);
  });
  assert.equal(dynamicRendered, true, 'Edited dynamic text did not appear in the preview');
  await page.locator('#inspect').click();
  await page.waitForFunction(() => document.querySelector('#inspect')?.getAttribute('aria-pressed') === 'true');
  await app.evaluate(async ({ BrowserWindow }) => {
    const view = BrowserWindow.getAllWindows()[0].contentView.children[0];
    const point = await view.webContents.executeJavaScript(`(() => {
      const element = [...document.querySelectorAll('header a span')].find((item) => item.textContent.trim() === 'Test Stats');
      if (!element) throw new Error('Edited wordmark not found');
      const box = element.getBoundingClientRect();
      return { x: Math.round(box.left + box.width / 2), y: Math.round(box.top + box.height / 2) };
    })()`);
    view.webContents.focus();
    view.webContents.sendInputEvent({ type: 'mouseMove', ...point });
    view.webContents.sendInputEvent({ type: 'mouseDown', button: 'left', clickCount: 1, ...point });
    view.webContents.sendInputEvent({ type: 'mouseUp', button: 'left', clickCount: 1, ...point });
  });
  await page.waitForFunction(() => document.querySelector('#search')?.value.includes('Test Stats'),
    null, { timeout: 10000 });
  assert.equal(await page.locator('.result').filter({ hasText: `Catalog: frontend_components.${key}` }).count(), 1);
  await page.locator('#verification-queue').click();
  await page.locator('#search').fill(`frontend_components.${key}`);
  await page.locator('.result').filter({ hasText: `Catalog: frontend_components.${key}` }).click();
  await waitForDraft();
  await page.locator('#value').fill('Live {{value1}}');
  await waitForDraft();
  assert.equal(await waitForPreviewText('Live Stats'), true, 'Dynamic draft should interpolate in the preview');
  assert.equal(JSON.parse(fs.readFileSync(path.join(fixture, 'localisation', 'en', 'frontend_components.json'), 'utf8'))[key],
    'Test {{value1}}');
  await page.locator('#accept').click();
  await page.waitForFunction(() => !document.querySelector('#search')?.disabled, null, { timeout: 120000 });
  assert.equal(JSON.parse(fs.readFileSync(path.join(fixture, 'localisation', 'en', 'frontend_components.json'), 'utf8'))[key],
    'Live {{value1}}');
  console.log('Preview selection, catalog editing, dynamic migration and rebuild passed.');
} finally {
  if (app) await app.close();
  if (fs.existsSync(fixture)) removeSnapshotEntry(fixture);
  assert.equal(fs.existsSync(vite), true, 'Original frontend dependencies were not preserved');
}
