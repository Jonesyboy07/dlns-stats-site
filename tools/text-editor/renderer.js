const $ = (id) => document.getElementById(id);
let inventory = [];
let selected = null;
let previewReady = false;
let busy = false;
let inspecting = false;
let visibleLimit = 300;
let draftVersion = 0;
let draftTimer;
let draftWork = Promise.resolve();
let draftPending = false;
let draftError = null;
let pendingPage = null;
let queueActive = false;

function message(text = '') {
  $('message').textContent = text;
}

function setBusy(value) {
  busy = value;
  for (const id of ['refresh', 'save', 'migrate', 'verify', 'accept', 'verification-queue', 'load-more', 'open', 'go', 'inspect', 'restart']) {
    $(id).disabled = value;
  }
  $('accept').disabled = value || draftPending || Boolean(draftError) || !previewReady;
  for (const id of ['go', 'inspect', 'restart', 'refresh']) {
    $(id).disabled = value || draftPending;
  }
  for (const id of ['filter', 'search', 'value']) $(id).disabled = value;
}

function dispatchDraft(version, item, value) {
  draftTimer = null;
  draftWork = draftWork.then(async () => {
    if (version !== draftVersion) return;
    try {
      if (pendingPage) {
        const page = pendingPage;
        pendingPage = null;
        if ($('path').value !== page) {
          const result = await window.textEditor.navigatePreview(page);
          $('path').value = result.path;
        }
      }
      const changed = await window.textEditor.previewDraft(item.key, item.text, value);
      if (version !== draftVersion) return;
      if (changed) await window.textEditor.reloadPreview();
      if (version !== draftVersion) return;
      draftPending = false;
      draftError = null;
      $('draft-status').textContent = item.page ?
        `Preview updated. Suggested page: ${item.page}. Text may depend on data or filters.` :
        'Preview updated. Choose a page using the path above; this source has no known page.';
      setBusy(busy);
    } catch (error) {
      if (version !== draftVersion) {
        console.error('An earlier preview update failed:', error);
        return;
      }
      draftPending = false;
      draftError = error;
      $('draft-status').textContent = 'Preview update failed. Edit the text or reselect the entry to retry.';
      message(error.message || String(error));
      setBusy(busy);
    }
  });
}

function scheduleDraft(navigate = false) {
  if (!previewReady || selected?.type !== 'catalog' || $('filter').value !== 'verification') return;
  const version = ++draftVersion;
  if (draftTimer) clearTimeout(draftTimer);
  if (navigate) pendingPage = selected.page;
  draftPending = true;
  draftError = null;
  $('draft-status').textContent = 'Updating live preview...';
  setBusy(busy);
  const item = selected;
  const value = $('value').value;
  draftTimer = setTimeout(() => dispatchDraft(version, item, value), navigate ? 0 : 350);
}

async function flushDraft() {
  if (draftTimer) {
    clearTimeout(draftTimer);
    dispatchDraft(draftVersion, selected, $('value').value);
  }
  await draftWork;
  if (draftError) throw draftError;
}

async function discardDraft(item) {
  ++draftVersion;
  if (draftTimer) clearTimeout(draftTimer);
  draftTimer = null;
  pendingPage = null;
  await draftWork;
  try {
    if (item?.type === 'catalog' && previewReady) {
      const changed = await window.textEditor.previewDraft(item.key, item.text, item.text);
      if (changed) await window.textEditor.reloadPreview();
    }
  } catch (error) {
    previewReady = false;
    $('preview-status').textContent = 'Preview needs restarting.';
    throw new Error(`Could not discard the preview draft. Restart the preview: ${error.message}`);
  } finally {
    draftPending = false;
    draftError = null;
  }
}

function selectItem(item) {
  selected = item;
  renderList();
  renderSelection();
  if ($('filter').value === 'verification' && item.type === 'catalog') scheduleDraft(true);
}

function renderList() {
  const query = $('search').value.toLocaleLowerCase().trim();
  const filter = $('filter').value;
  const matches = inventory.filter((item) => {
    if (filter === 'catalog' && item.type !== 'catalog') return false;
    if (filter === 'verification' && (item.type !== 'catalog' || item.verified)) return false;
    if (filter === 'data' && item.type !== 'data') return false;
    if (filter === 'migratable' && !item.migratable) return false;
    if (filter === 'manual' && (item.type !== 'source' || item.migratable)) return false;
    return [item.text, item.key, item.file, item.kind].some((value) =>
      (value || '').toLocaleLowerCase().includes(query)) || matchesDynamic(item, query);
  });
  $('count').textContent = `${matches.length} results${matches.length > visibleLimit ? ` (showing ${visibleLimit})` : ''}`;
  $('load-more').hidden = matches.length <= visibleLimit;
  const fragment = document.createDocumentFragment();
  for (const item of matches.slice(0, visibleLimit)) {
    const button = document.createElement('button');
    button.className = `result${item === selected ? ' selected' : ''}`;
    const text = document.createElement('strong');
    text.textContent = item.text || '(empty text)';
    const location = document.createElement('small');
    location.textContent = item.type === 'catalog' ? `Catalog: ${item.key} · ${item.verified ? 'Verified' : 'Need verifying'}` :
      item.type === 'data' ? `Content: ${item.file} · ${item.dataPath.join('.') || 'document'}` :
        `${item.file}:${item.line} · ${item.migratable ? 'Can move' : 'Review source'}`;
    button.append(text, location);
    button.addEventListener('click', () => {
      if (busy) return;
      selectItem(item);
    });
    fragment.append(button);
  }
  $('results').replaceChildren(fragment);
}

function renderSelection() {
  $('edit-fields').hidden = !selected;
  if (!selected) {
    $('selection').textContent = 'Select an item above to get started.';
    return;
  }
  const isCatalog = selected.type === 'catalog';
  const isData = selected.type === 'data';
  const directEdit = isCatalog || isData;
  const verifying = isCatalog && $('filter').value === 'verification';
  $('selection').textContent = isCatalog ? `Catalog: ${selected.key}` : selected.kind;
  $('value').value = selected.text;
  $('value').readOnly = !directEdit && !selected.migratable;
  $('detail').textContent = isCatalog ? `${selected.file}${selected.origin ? ` · from ${selected.origin.file}:${selected.origin.line}` : ''}` :
    isData ? `${selected.file} · ${selected.dataPath.join('.') || 'document'}` :
      `${selected.file}:${selected.line}`;
  $('key-row').hidden = directEdit || !selected.migratable;
  $('key-section').textContent = !directEdit && selected.migratable ? `${selected.section}.` : '';
  $('key').value = !directEdit && selected.migratable ? suggestedKey(selected) : '';
  $('save').hidden = !directEdit || verifying;
  $('migrate').hidden = directEdit || !selected.migratable;
  $('verify').hidden = !isCatalog || verifying;
  $('accept').hidden = !verifying;
  $('draft-status').hidden = !verifying;
  $('verify').textContent = isCatalog && selected.verified ? 'Mark need verifying' : 'Mark verified';
  $('open').hidden = isCatalog && !selected.origin;
  $('hint').textContent = verifying ?
    'Changes are previewed in the temporary copy. Accept saves this text and marks it verified.' :
    isCatalog ?
    'Save an empty value to hide this text. Referenced keys should not be deleted.' :
    isData ? 'Saved to the original content file; the preview uses a separate copy.' :
    selected.migratable ?
      selected.templateParts ?
        'Edit the wording; keep placeholders such as {{value1}} where the dynamic values should appear.' :
        'Edit the text and save. It will be moved into the shared catalog automatically.' :
      'This may contain markup, logic or dynamic data. Open its source to review it manually.';
}

function suggestedKey(item) {
  const file = item.file.split('/').pop().replace(/\.[^.]+$/, '');
  const words = `${file}_${item.text}`.replace(/[^A-Za-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 60);
  const base = /^[A-Za-z]/.test(words) ? words : `text_${words}`;
  let name = base || 'text';
  let number = 2;
  while (inventory.some((entry) => entry.key === `${item.section}.${name}`)) {
    name = `${base}_${number++}`;
  }
  return name;
}

function matchesDynamic(item, text) {
  const templateParts = item.templateParts || (item.type === 'catalog' ?
    item.text.split(/\{\{[A-Za-z][A-Za-z0-9_]*\}\}/g) : null);
  if (!templateParts || templateParts.length < 2 || !text) return false;
  const normalize = (value) => value.replace(/\s+/g, ' ').toLocaleLowerCase();
  const parts = templateParts.map(normalize);
  if (parts.join('').replace(/\s/g, '').length < 3) return false;
  parts[0] = parts[0].trimStart();
  parts[parts.length - 1] = parts.at(-1).trimEnd();
  const actual = normalize(text).trim();
  const last = parts.at(-1);
  if (!actual.startsWith(parts[0]) || !actual.endsWith(last)) return false;
  const end = actual.length - last.length;
  let position = parts[0].length;
  for (const part of parts.slice(1, -1)) {
    const index = actual.indexOf(part, position);
    if (index < 0 || index + part.length > end) return false;
    position = index + part.length;
  }
  return position <= end;
}

async function rescan(selection) {
  const result = await window.textEditor.inventory();
  inventory = result.items;
  $('verification-queue').textContent =
    `Need verifying (${inventory.filter((item) => item.type === 'catalog' && !item.verified).length})`;
  selected = typeof selection === 'string' ? inventory.find((item) => item.key === selection) || null :
    selection?.type === 'data' ? inventory.find((item) => item.type === 'data' &&
      item.file === selection.file && JSON.stringify(item.dataPath) === JSON.stringify(selection.dataPath)) || null : null;
  renderList();
  renderSelection();
  if (result.warnings.length) {
    message(`Some files could not be scanned:\n${result.warnings.join('\n')}`);
  }
}

async function startPreview() {
  previewReady = false;
  inspecting = false;
  $('inspect').setAttribute('aria-pressed', 'false');
  $('inspect').textContent = 'Select text';
  $('preview-status').textContent = 'Building an isolated copy of the site and database...';
  const result = await window.textEditor.startPreview($('path').value);
  $('path').value = result.path;
  $('cdn-status').textContent = result.cdnAssetCount ? 'Live CDN' : 'CDN lookup failed';
  if (result.warnings.length) message(result.warnings.join('\n'));
  previewReady = true;
  $('preview-status').textContent = 'Preview ready.';
}

async function run(action) {
  if (busy) return;
  message();
  setBusy(true);
  try {
    await action();
  } catch (error) {
    message(error.message || String(error));
    if (!previewReady) $('preview-status').textContent = 'Preview unavailable. See the error on the left.';
  } finally {
    setBusy(false);
  }
}

$('search').addEventListener('input', () => { visibleLimit = 300; renderList(); });
$('filter').addEventListener('change', () => {
  const wasQueue = queueActive;
  queueActive = $('filter').value === 'verification';
  visibleLimit = 300;
  renderList();
  renderSelection();
  if (wasQueue && !queueActive) {
    const item = selected;
    run(() => discardDraft(item));
  } else if (queueActive && selected?.type === 'catalog' && !selected.verified) {
    scheduleDraft(true);
  }
});
$('load-more').addEventListener('click', () => { visibleLimit += 300; renderList(); });
$('verification-queue').addEventListener('click', () => {
  visibleLimit = 300;
  $('search').value = '';
  $('filter').value = 'verification';
  queueActive = true;
  renderList();
  const first = inventory.find((item) => item.type === 'catalog' && !item.verified);
  if (first) selectItem(first);
});
$('value').addEventListener('input', () => scheduleDraft());
$('accept').addEventListener('click', () => run(async () => {
  await flushDraft();
  const item = selected;
  try {
    await window.textEditor.acceptVerification(item.key, item.text, $('value').value);
  } catch (error) {
    await rescan(item.key);
    throw error;
  }
  $('search').value = '';
  visibleLimit = 300;
  await rescan();
  const next = inventory.find((entry) => entry.type === 'catalog' && !entry.verified);
  if (next) selectItem(next);
  else message('All catalog entries have been verified.');
}));
$('refresh').addEventListener('click', () => run(() => rescan()));
$('save').addEventListener('click', () => run(async () => {
  if (selected.type === 'data') {
    const item = selected;
    await window.textEditor.updateContent(item, $('value').value);
    $('search').value = item.file;
    $('filter').value = 'data';
    await rescan(item);
    if (previewReady) await startPreview();
    return;
  }
  const key = selected.key;
  await window.textEditor.updateText(key, selected.text, $('value').value);
  $('search').value = key;
  $('filter').value = 'all';
  await rescan(key);
  if (previewReady) await startPreview();
}));
$('migrate').addEventListener('click', () => run(async () => {
  const key = $('key').value.trim();
  const fullKey = await window.textEditor.migrateText(selected, key, $('value').value, selected.section);
  $('search').value = fullKey;
  $('filter').value = 'all';
  await rescan(fullKey);
  if (previewReady) await startPreview();
}));
$('verify').addEventListener('click', () => run(async () => {
  if ($('value').value !== selected.text) throw new Error('Save your text changes before verifying.');
  const key = selected.key;
  await window.textEditor.setVerification(key, selected.text, !selected.verified);
  await rescan($('filter').value === 'verification' && !selected.verified ? null : key);
}));
$('open').addEventListener('click', () => run(() => window.textEditor.openSource(selected)));
$('restart').addEventListener('click', () => run(async () => {
  await flushDraft();
  await startPreview();
  scheduleDraft();
}));
$('inspect').addEventListener('click', () => run(async () => {
  const enabled = !inspecting;
  await window.textEditor.setInspectMode(enabled);
  inspecting = enabled;
  $('inspect').setAttribute('aria-pressed', String(enabled));
  $('inspect').textContent = enabled ? 'Done selecting' : 'Select text';
}));
$('go').addEventListener('click', () => run(async () => {
  await flushDraft();
  pendingPage = null;
  const result = await window.textEditor.navigatePreview($('path').value);
  $('path').value = result.path;
}));
$('path').addEventListener('keydown', (event) => {
  if (event.key === 'Enter') $('go').click();
});
window.textEditor.onPreviewError((error) => {
  previewReady = false;
  $('preview-status').textContent = 'Preview stopped.';
  message(error);
});
window.textEditor.onPreviewLocation((path) => { $('path').value = path; });
window.textEditor.onPreviewText((text) => {
  if (!text) {
    message('No text was found at that point. Try clicking the wording itself.');
    return;
  }
  run(async () => {
    if (queueActive) await discardDraft(selected);
    queueActive = false;
    const normalized = (value) => value.replace(/\s+/g, ' ').trim().toLocaleLowerCase();
    const matches = inventory.filter((item) =>
      normalized(item.text) === normalized(text) || matchesDynamic(item, text));
    $('search').value = text;
    visibleLimit = 300;
    $('filter').value = 'all';
    selected = matches.length === 1 ? matches[0] : null;
    renderList();
    renderSelection();
    message(matches.length === 1 ? '' :
      matches.length ? `${matches.length} matching entries found. Select the one you want to edit.` :
        'No exact source match found. This may be dynamic data or combined text; review the search results.');
  });
});

run(async () => {
  await rescan();
  await startPreview();
});
