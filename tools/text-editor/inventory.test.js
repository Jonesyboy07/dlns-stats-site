import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { migrateText, scanInventory, setVerification, updateCatalog, updateContent } from './inventory.js';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dlns-text-test-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, 'localisation', 'en'), { recursive: true });
  fs.mkdirSync(path.join(root, 'frontend', 'src'), { recursive: true });
  fs.mkdirSync(path.join(root, 'templates'), { recursive: true });
  fs.writeFileSync(path.join(root, 'localisation', 'en', 'navigation.json'),
    JSON.stringify({ home: 'Home' }));
  fs.writeFileSync(path.join(root, 'localisation', 'en', 'content.json'), '{}');
  fs.writeFileSync(path.join(root, 'frontend', 'src', 'page.jsx'),
    'export default () => <div><h1>Hello world</h1><input placeholder="Find things" /></div>;\n');
  fs.writeFileSync(path.join(root, 'templates', 'page.html'),
    '<h1>Template heading</h1><input placeholder="Search">');
  return root;
}

test('finds catalog entries, JSX text, attributes and template text', (t) => {
  const root = fixture(t);
  const { items, warnings } = scanInventory(root);
  assert.deepEqual(warnings, []);
  assert.ok(items.some((item) => item.key === 'navigation.home'));
  assert.ok(items.some((item) => item.text === 'Hello world' && item.migratable));
  assert.ok(items.some((item) => item.text === 'Find things' && item.migratable));
  assert.ok(items.some((item) => item.text === 'Template heading' && item.migratable));
});

test('finds other JavaScript strings for manual review', (t) => {
  const root = fixture(t);
  fs.writeFileSync(path.join(root, 'frontend', 'src', 'page.jsx'),
    `const caption = 'Text stored in a variable';\nexport default () => <div>{caption}</div>;\n`);
  const item = scanInventory(root).items.find((entry) => entry.text === 'Text stored in a variable');
  assert.equal(item.kind, 'JavaScript string (review)');
  assert.equal(item.migratable, false);
});

test('finds and migrates literal display props without treating identifiers as text', (t) => {
  const root = fixture(t);
  const filename = path.join(root, 'frontend', 'src', 'page.jsx');
  fs.writeFileSync(filename, 'export default () => <Card subtitle="A helpful caption" id="card-id" />;');
  const items = scanInventory(root).items;
  const subtitle = items.find((item) => item.text === 'A helpful caption');
  assert.equal(subtitle.kind, 'JSX subtitle');
  assert.equal(subtitle.migratable, true);
  assert.ok(!items.some((item) => item.text === 'card-id' && item.migratable));
  migrateText(root, subtitle, 'caption');
  assert.match(fs.readFileSync(filename, 'utf8'), /subtitle=\{__dlnsSiteText\("content.caption"\)\}/);
});

test('edits catalog values with stale-write protection and permits empty text', (t) => {
  const root = fixture(t);
  updateCatalog(root, 'navigation.home', 'Home', '');
  assert.equal(JSON.parse(fs.readFileSync(path.join(root, 'localisation', 'en', 'navigation.json'))).home, '');
  assert.throws(() => updateCatalog(root, 'navigation.home', 'Home', 'Changed'), /changed on disk/);
});

test('verification persists per key and changed text returns to the queue', (t) => {
  const root = fixture(t);
  const entry = () => scanInventory(root).items.find((item) => item.key === 'navigation.home');
  assert.equal(entry().verified, false);
  setVerification(root, 'navigation.home', 'Home', true);
  assert.equal(entry().verified, true);
  assert.throws(() => setVerification(root, 'navigation.home', 'Outdated', true), /changed on disk/);
  updateCatalog(root, 'navigation.home', 'Home', 'Start');
  assert.equal(entry().verified, false);
  setVerification(root, 'navigation.home', 'Start', true);
  setVerification(root, 'navigation.home', 'Start', false);
  assert.equal(entry().verified, false);
});

test('migrates to a source-specific catalog without changing other sections', (t) => {
  const root = fixture(t);
  const item = scanInventory(root).items.find((candidate) => candidate.text === 'Template heading');
  assert.equal(item.section, 'templates');
  assert.equal(migrateText(root, item, 'heading', item.text, item.section), 'templates.heading');
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(root, 'localisation', 'en', 'templates.json'))),
    { heading: 'Template heading' });
  const migrated = scanInventory(root).items.find((candidate) => candidate.key === 'templates.heading');
  assert.equal(migrated.verified, false);
  assert.equal(migrated.origin.file, 'templates/page.html');
  assert.equal(JSON.parse(fs.readFileSync(path.join(root, 'localisation', 'en', 'navigation.json'))).home, 'Home');
});

test('migrates multiple JSX values in one file without duplicating imports', (t) => {
  const root = fixture(t);
  let items = scanInventory(root).items;
  migrateText(root, items.find((item) => item.text === 'Hello world'), 'heading');
  items = scanInventory(root).items;
  migrateText(root, items.find((item) => item.text === 'Find things'), 'searchHint');
  const source = fs.readFileSync(path.join(root, 'frontend', 'src', 'page.jsx'), 'utf8');
  assert.equal((source.match(/import \{ siteText as __dlnsSiteText \}/g) || []).length, 1);
  assert.match(source, /<h1>\{__dlnsSiteText\("content.heading"\)\}<\/h1>/);
  assert.match(source, /placeholder=\{__dlnsSiteText\("content.searchHint"\)\}/);
  const catalog = JSON.parse(fs.readFileSync(path.join(root, 'localisation', 'en', 'content.json')));
  assert.deepEqual(catalog, { heading: 'Hello world', searchHint: 'Find things' });
});

test('refuses stale source and duplicate catalog keys', (t) => {
  const root = fixture(t);
  const candidate = scanInventory(root).items.find((item) => item.text === 'Hello world');
  fs.appendFileSync(path.join(root, 'frontend', 'src', 'page.jsx'), '\n');
  assert.throws(() => migrateText(root, candidate, 'heading'), /source changed/i);
  migrateText(root, scanInventory(root).items.find((item) => item.text === 'Hello world'), 'heading');
  assert.throws(() => migrateText(root,
    scanInventory(root).items.find((item) => item.text === 'Find things'), 'heading'), /already exists/);
});

test('migrates template text and attributes while preserving surrounding markup', (t) => {
  const root = fixture(t);
  let items = scanInventory(root).items;
  migrateText(root, items.find((item) => item.text === 'Template heading'), 'templateHeading');
  items = scanInventory(root).items;
  migrateText(root, items.find((item) => item.text === 'Search' && item.kind === 'Template placeholder'), 'templateSearch');
  const source = fs.readFileSync(path.join(root, 'templates', 'page.html'), 'utf8');
  assert.equal(source, `<h1>{{ site_text['content']['templateHeading'] }}</h1><input placeholder="{{ site_text['content']['templateSearch'] }}">`);
});

test('migrates CRLF template text while preserving surrounding whitespace', (t) => {
  const root = fixture(t);
  const filename = path.join(root, 'templates', 'page.html');
  fs.writeFileSync(filename, '<p>\r\n  First line\r\n  second line\r\n</p>');
  const item = scanInventory(root).items.find((entry) => entry.kind === 'Template text');
  assert.equal(item.migratable, true);
  assert.equal(item.text, 'First line\n  second line');
  migrateText(root, item, 'multiline');
  assert.equal(fs.readFileSync(filename, 'utf8'),
    "<p>\r\n  {{ site_text['content']['multiline'] }}\r\n</p>");
  const catalog = JSON.parse(fs.readFileSync(path.join(root, 'localisation', 'en', 'content.json')));
  assert.equal(catalog.multiline, 'First line\n  second line');
});

test('migrates decoded HTML entities without changing displayed text', (t) => {
  const root = fixture(t);
  fs.writeFileSync(path.join(root, 'templates', 'page.html'), '<p>Tea &amp; coffee</p>');
  fs.writeFileSync(path.join(root, 'frontend', 'src', 'page.jsx'),
    `export default () => <p>Tea &amp; coffee</p>;\n`);
  let items = scanInventory(root).items;
  const template = items.find((item) => item.text === 'Tea & coffee' && item.kind === 'Template text');
  migrateText(root, template, 'templateDrink');
  items = scanInventory(root).items;
  const jsx = items.find((item) => item.text === 'Tea & coffee' && item.kind === 'JSX text');
  migrateText(root, jsx, 'jsxDrink');
  const catalog = JSON.parse(fs.readFileSync(path.join(root, 'localisation', 'en', 'content.json')));
  assert.equal(catalog.templateDrink, 'Tea & coffee');
  assert.equal(catalog.jsxDrink, 'Tea & coffee');
});

test('does not migrate markup inside Jinja raw blocks or comments', (t) => {
  const root = fixture(t);
  fs.writeFileSync(path.join(root, 'templates', 'page.html'),
    '{% raw %}<p>Raw example</p>{% endraw %}{# <p>Comment example</p> #}');
  const items = scanInventory(root).items;
  assert.ok(items.some((item) => item.text === 'Raw example' && !item.migratable));
  assert.ok(items.some((item) => item.text === 'Comment example' && !item.migratable));
});

test('does not migrate text that controls implicit option values or raw content', (t) => {
  const root = fixture(t);
  fs.writeFileSync(path.join(root, 'frontend', 'src', 'page.jsx'),
    `export default () => <><option>Automatic value</option><option value="x">Display label</option><style>raw css text</style></>;\n`);
  fs.writeFileSync(path.join(root, 'templates', 'page.html'),
    '<select><option>Automatic value</option><option value="x">Display label</option></select><textarea>Initial value</textarea>');
  const items = scanInventory(root).items;
  assert.ok(items.filter((item) => item.text === 'Automatic value').every((item) => !item.migratable));
  assert.equal(items.filter((item) => item.text === 'Display label' && item.migratable).length, 2);
  assert.ok(items.filter((item) => item.text.includes('Initial value')).every((item) => !item.migratable));
});

test('preserves React whitespace around multiline and inline text', (t) => {
  const root = fixture(t);
  fs.writeFileSync(path.join(root, 'frontend', 'src', 'page.jsx'),
    `export default ({ count }) => <><p>\n  Hello\n  world\n</p><p>{count} wins and {count} losses</p></>;\n`);
  const items = scanInventory(root).items;
  assert.ok(items.some((item) => item.text === 'Hello world' && item.migratable));
  assert.ok(items.some((item) => item.text === ' wins and ' && item.migratable));
  assert.ok(items.some((item) => item.text === ' losses' && item.migratable));
  migrateText(root, items.find((item) => item.text === ' wins and '), 'wins');
  const catalog = JSON.parse(fs.readFileSync(path.join(root, 'localisation', 'en', 'content.json')));
  assert.equal(catalog.wins, ' wins and ');
});

test('migrates displayed conditional branches but not comparison literals', (t) => {
  const root = fixture(t);
  fs.writeFileSync(path.join(root, 'frontend', 'src', 'page.jsx'),
    `export default ({ status }) => <p>{status === 'Ready' ? 'Available' : 'Unavailable'}</p>;\n`);
  const items = scanInventory(root).items;
  assert.ok(!items.some((item) => item.text === 'Ready' && item.migratable));
  migrateText(root, items.find((item) => item.text === 'Available'), 'available');
  const source = fs.readFileSync(path.join(root, 'frontend', 'src', 'page.jsx'), 'utf8');
  assert.match(source, /status === 'Ready' \? __dlnsSiteText\("content.available"\) : 'Unavailable'/);
});

test('distinguishes rendered child expressions from component attributes', (t) => {
  const root = fixture(t);
  fs.writeFileSync(path.join(root, 'frontend', 'src', 'page.jsx'),
    `export default ({ ok, name }) => <Card title={ok ? 'Attribute text' : 'Other attribute'}>{ok ? 'Child text' : \`Hello \${name}\`}</Card>;\n`);
  const items = scanInventory(root).items;
  assert.equal(items.find((item) => item.text === 'Attribute text').childText, false);
  assert.equal(items.find((item) => item.text === 'Child text').childText, true);
  assert.equal(items.find((item) => item.text === 'Hello {{value1}}').childText, true);
});

test('saves edited JavaScript label text directly into the catalog', (t) => {
  const root = fixture(t);
  fs.writeFileSync(path.join(root, 'frontend', 'src', 'page.jsx'),
    `export const item = { label: 'Old label', to: '/' };\n`);
  const item = scanInventory(root).items.find((entry) => entry.text === 'Old label');
  assert.equal(item.migratable, true);
  migrateText(root, item, 'newLabel', 'New label');
  const source = fs.readFileSync(path.join(root, 'frontend', 'src', 'page.jsx'), 'utf8');
  assert.match(source, /label: __dlnsSiteText\("content.newLabel"\)/);
  const catalog = JSON.parse(fs.readFileSync(path.join(root, 'localisation', 'en', 'content.json')));
  assert.equal(catalog.newLabel, 'New label');
});

test('finds short choice labels but does not offer CSS classes as text', (t) => {
  const root = fixture(t);
  fs.writeFileSync(path.join(root, 'frontend', 'src', 'page.jsx'),
    `export const columns = [{ short: 'Wins' }];\nexport const style = { title: 'text-warning' };\n`);
  const items = scanInventory(root).items;
  assert.ok(items.some((item) => item.text === 'Wins' && item.migratable));
  assert.ok(items.some((item) => item.text === 'text-warning' && !item.migratable));
});

test('migrates dynamic templates while retaining each expression', (t) => {
  const root = fixture(t);
  const filename = path.join(root, 'frontend', 'src', 'page.jsx');
  fs.writeFileSync(filename,
    'export default ({ name, count }) => <p>{`${name} has ${count} wins`}</p>;\n');
  const item = scanInventory(root).items.find((entry) => entry.kind === 'Dynamic JavaScript template');
  assert.equal(item.text, '{{value1}} has {{value2}} wins');
  assert.equal(item.migratable, true);
  migrateText(root, item, 'wins', '{{value2}} wins for {{value1}}');
  const source = fs.readFileSync(filename, 'utf8');
  assert.ok(source.includes('__dlnsSiteText("content.wins", { value1: `${name}`, value2: `${count}` })'));
  const catalog = JSON.parse(fs.readFileSync(path.join(root, 'localisation', 'en', 'content.json')));
  assert.equal(catalog.wins, '{{value2}} wins for {{value1}}');
});

test('edits specific dynamic content while preserving unrelated JSON formatting', (t) => {
  const root = fixture(t);
  fs.mkdirSync(path.join(root, 'data'));
  const filename = path.join(root, 'data', 'help_config.json');
  fs.writeFileSync(filename, '{\n  "sections": [{ "title": "Original", "url": "/help" }]\n}\n');
  const item = scanInventory(root).items.find((entry) => entry.type === 'data' && entry.text === 'Original');
  updateContent(root, item, 'Changed "title"');
  assert.equal(fs.readFileSync(filename, 'utf8'),
    '{\n  "sections": [{ "title": "Changed \\"title\\"", "url": "/help" }]\n}\n');
  assert.throws(() => updateContent(root, item, 'Outdated'), /changed on disk/);
  assert.throws(() => updateContent(root, { ...item, dataPath: ['sections', 0, 'url'], text: '/help' }, 'bad'),
    /not editable/);
});

test('edits the updates markdown as one content document', (t) => {
  const root = fixture(t);
  fs.mkdirSync(path.join(root, 'data'));
  const filename = path.join(root, 'data', 'update.md');
  fs.writeFileSync(filename, '# Updates\n\nOriginal\n');
  const item = scanInventory(root).items.find((entry) => entry.kind === 'Markdown content');
  updateContent(root, item, '# Updates\n\nChanged\n');
  assert.equal(fs.readFileSync(filename, 'utf8'), '# Updates\n\nChanged\n');
});

test('finds backend messages and migrates literal text after future imports', (t) => {
  const root = fixture(t);
  fs.mkdirSync(path.join(root, 'backend', 'app'), { recursive: true });
  const filename = path.join(root, 'backend', 'app', 'api.py');
  fs.writeFileSync(filename,
    `\ufeff"""Module."""\nfrom __future__ import annotations\n# Emoji: 🟣\ndef response(name):\n    return {"message": f"Hello {name}", "error": "Not found"}\n`);
  const { items, warnings } = scanInventory(root);
  assert.deepEqual(warnings, []);
  assert.ok(items.some((item) => item.kind === 'Dynamic Python text' && item.file === 'backend/app/api.py'));
  const item = items.find((entry) => entry.text === 'Not found');
  assert.equal(item.migratable, true);
  migrateText(root, item, 'notFound', 'Missing');
  const source = fs.readFileSync(filename, 'utf8');
  assert.match(source, /from __future__ import annotations\nfrom backend\.app\.localisation import site_text as __dlns_site_text/);
  assert.match(source, /"error": __dlns_site_text\("content.notFound"\)/);
  const checked = spawnSync('python', ['-c', 'import ast,sys; ast.parse(open(sys.argv[1], encoding="utf-8-sig").read())', filename]);
  assert.equal(checked.status, 0, checked.stderr.toString());
});

test('migrates Python f-strings while preserving formatting and conversions', (t) => {
  const root = fixture(t);
  const directory = path.join(root, 'backend', 'app');
  fs.mkdirSync(directory, { recursive: true });
  fs.writeFileSync(path.join(root, 'backend', '__init__.py'), '');
  fs.writeFileSync(path.join(directory, '__init__.py'), '');
  fs.copyFileSync(fileURLToPath(new URL('../../backend/app/localisation.py', import.meta.url)),
    path.join(directory, 'localisation.py'));
  fs.writeFileSync(path.join(directory, 'api.py'),
    `def response(name, count):\n    return {"message": f"{name!r} has {count:03d} wins"}\n`);
  const item = scanInventory(root).items.find((entry) =>
    entry.file === 'backend/app/api.py' && entry.kind === 'Dynamic Python text');
  assert.equal(item.text, '{{value1}} has {{value2}} wins');
  assert.equal(item.migratable, true);
  migrateText(root, item, 'pythonWins', '{{value2}} wins for {{value1}}');
  const result = spawnSync('python', ['-c',
    `from backend.app.api import response; print(response('A', 7)['message'])`],
  { cwd: root, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout.trim(), "007 wins for 'A'");
});
