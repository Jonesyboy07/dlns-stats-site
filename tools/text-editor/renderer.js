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
let highlightId = 0;
let routeTimer;
let routeAuto = false;
let routeCandidates = [];
let routeAttempt = 0;
let lastRememberedPath = '/';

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
  $('example').disabled = value || !selected?.page || selected?.protected;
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
          if (version !== draftVersion) return;
          $('path').value = result.path;
        }
      }
      const changed = await window.textEditor.previewDraft(item.key, item.text, value);
      if (version !== draftVersion) return;
      if (changed) await window.textEditor.reloadPreview();
      if (version !== draftVersion) return;
      if (item.key === 'frontend_components.MatchHeader_Bans' && !item.page) {
        $('draft-status').textContent = 'No match with recorded bans is available in this database.';
        draftPending = false;
        draftError = null;
        setBusy(busy);
        return;
      }
      if (item.protected) {
        $('draft-status').textContent = `Suggested page: ${item.page}. Admin pages are blocked in the isolated preview; open the source to review.`;
        draftPending = false;
        draftError = null;
        setBusy(busy);
        return;
      }
      $('draft-status').textContent = value.trim() ? 'Looking for this text on the page...' :
        'This entry is empty; there is nothing to highlight.';
      await window.textEditor.highlightPreview({ id: ++highlightId, key: item.key, text: value, hints: item.hints, viewport: item.viewport, exact: item.exact });
      draftPending = false;
      draftError = null;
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
  if (navigate) pendingPage = selected.protected ? null : selected.page;
  if (navigate) {
    routeAuto = true;
    routeCandidates = selected.pages || (selected.page ? [selected.page] : []);
    routeAttempt = Math.max(0, routeCandidates.indexOf(selected.page));
    clearTimeout(routeTimer);
    routeTimer = null;
  }
  draftPending = true;
  draftError = null;
  $('draft-status').textContent = 'Updating live preview...';
  setBusy(busy);
  const item = selected;
  const value = $('value').value;
  if (!value.trim()) $('draft-status').textContent = 'This entry is empty; there is nothing to highlight.';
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
    await window.textEditor.highlightPreview(null);
  }
}

function remember(patch) {
  window.textEditor.rememberState(patch).catch((error) => message(error.message || String(error)));
}

function selectItem(item, navigate = true) {
  selected = item;
  clearTimeout(routeTimer);
  routeTimer = null;
  if (item.type === 'catalog') remember({ lastKey: item.key });
  renderList();
  renderSelection();
  if ($('filter').value === 'verification' && item.type === 'catalog') {
    if (previewReady) window.textEditor.highlightPreview(null).catch((error) => message(error.message));
    scheduleDraft(navigate);
  }
  else if (previewReady) window.textEditor.highlightPreview(null).catch((error) => message(error.message));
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
  const active = $('results').querySelector('.selected');
  if (active) active.scrollIntoView({ block: 'nearest' });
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
  $('example').hidden = !verifying;
  $('example').disabled = !selected.page || selected.protected;
  $('draft-status').hidden = !verifying;
  if (verifying) $('draft-status').textContent = 'Select this entry to find it in the preview.';
  $('verify').textContent = isCatalog && selected.verified ? 'Mark need verifying' : 'Mark verified';
  $('open').hidden = isCatalog && !selected.origin;
  $('hint').textContent = verifying ?
    'Edits appear in the preview. Verify saves this text, marks it verified and opens the next entry.' :
    isCatalog ?
    'Save an empty value to hide this text. Referenced keys should not be deleted.' :
    isData ? 'Saved to the original content file; the preview uses a separate copy.' :
    selected.migratable ?
      selected.templateParts ?
        'Edit the wording; keep placeholders such as {{value1}} where the dynamic values should appear.' :
        'Edit the text and save. It will be moved into the shared catalog automatically.' :
      'This may contain markup, logic or dynamic data. Open its source to review it manually.';
  if (verifying && selected.protected) {
    $('draft-status').textContent = `Suggested page: ${selected.page}. Admin pages are blocked in the isolated preview; open the source to review.`;
  }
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
    `Verification queue (${inventory.filter((item) => item.type === 'catalog' && !item.verified).length})`;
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
  if (queueActive && selected?.type === 'catalog' && !selected.verified) scheduleDraft(true);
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
  remember({ queueActive });
  clearTimeout(routeTimer);
  routeTimer = null;
  routeAuto = false;
  visibleLimit = 300;
  renderList();
  renderSelection();
  if (wasQueue && !queueActive) {
    const item = selected;
    routeAuto = false;
    run(() => discardDraft(item));
  } else if (queueActive && selected?.type === 'catalog' && !selected.verified) {
    scheduleDraft(true);
  } else if (queueActive && !selected) {
    const first = inventory.find((item) => item.type === 'catalog' && !item.verified);
    if (first) selectItem(first);
  }
});
$('load-more').addEventListener('click', () => { visibleLimit += 300; renderList(); });
$('verification-queue').addEventListener('click', () => {
  visibleLimit = 300;
  $('search').value = '';
  $('filter').value = 'verification';
  queueActive = true;
  remember({ queueActive });
  renderList();
  const first = inventory.find((item) => item.type === 'catalog' && !item.verified);
  if (first) selectItem(first);
  else {
    selected = null;
    renderSelection();
    window.textEditor.highlightPreview(null).catch((error) => message(error.message));
  }
});
$('value').addEventListener('input', () => scheduleDraft());
$('example').addEventListener('click', () => run(async () => {
  if (!selected?.page) return;
  await flushDraft();
  clearTimeout(routeTimer);
  routeTimer = null;
  routeCandidates = selected.pages || [selected.page];
  routeAttempt = 0;
  routeAuto = true;
  const result = await window.textEditor.navigatePreview(selected.page);
  $('path').value = result.path;
  await window.textEditor.highlightPreview({ id: ++highlightId, key: selected.key, text: $('value').value, hints: selected.hints, viewport: selected.viewport, exact: selected.exact });
}));
$('accept').addEventListener('click', () => run(async () => {
  await flushDraft();
  const item = selected;
  const index = inventory.findIndex((entry) => entry.key === item.key);
  try {
    await window.textEditor.acceptVerification(item.key, item.text, $('value').value);
  } catch (error) {
    await rescan(item.key);
    throw error;
  }
  $('search').value = '';
  visibleLimit = 300;
  await rescan();
  const next = inventory.slice(index + 1).find((entry) => entry.type === 'catalog' && !entry.verified) ||
    inventory.find((entry) => entry.type === 'catalog' && !entry.verified);
  if (next) selectItem(next);
  else {
    await window.textEditor.highlightPreview(null);
    message('All catalog entries have been verified.');
  }
}));
$('refresh').addEventListener('click', () => run(async () => {
  if (queueActive) await discardDraft(selected);
  await rescan();
  if (queueActive) {
    const next = inventory.find((entry) => entry.type === 'catalog' && !entry.verified);
    if (next) selectItem(next);
  }
}));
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
  clearTimeout(routeTimer);
  routeTimer = null;
  routeAuto = false;
  pendingPage = null;
  const result = await window.textEditor.navigatePreview($('path').value);
  $('path').value = result.path;
  if (queueActive && selected?.type === 'catalog') {
    await window.textEditor.highlightPreview({ id: ++highlightId, key: selected.key, text: $('value').value, hints: selected.hints, viewport: selected.viewport, exact: selected.exact });
  }
}));
$('path').addEventListener('keydown', (event) => {
  if (event.key === 'Enter') $('go').click();
});
window.textEditor.onPreviewError((error) => {
  previewReady = false;
  $('preview-status').textContent = 'Preview stopped.';
  message(error);
});
window.textEditor.onPreviewHighlight((result) => {
  if (!queueActive || !selected || result.id !== highlightId || result.key !== selected.key) return;
  if (!$('value').value.trim()) {
    $('draft-status').textContent = 'This entry is empty; there is nothing to highlight.';
  } else if (result.count) {
    clearTimeout(routeTimer);
    routeTimer = null;
    if (result.path) window.textEditor.rememberPage(result.key, result.path).catch((error) => message(error.message));
    $('draft-status').textContent = result.count === 1 ? (selected.exact ? 'Exact text highlighted on this page.' : 'Highlighted on this page.') :
      `Highlighted ${result.count} matching blocks on this page (the wording is repeated).`;
  } else {
    if (routeAuto && routeAttempt + 1 < routeCandidates.length && selected.text === $('value').value && !routeTimer) {
      routeTimer = setTimeout(() => {
        routeTimer = null;
        if (!queueActive || !selected || selected.key !== result.key || !routeAuto) return;
        const next = routeCandidates[++routeAttempt];
        if (next === $('path').value) return;
        $('draft-status').textContent = `Trying another example page: ${next}`;
        window.textEditor.navigatePreview(next).then((page) => {
          if (!queueActive || selected?.key !== result.key) return;
          $('path').value = page.path;
          return window.textEditor.highlightPreview({ id: ++highlightId, key: selected.key, text: $('value').value, hints: selected.hints, viewport: selected.viewport, exact: selected.exact });
        }).catch((error) => message(error.message || String(error)));
      }, 900);
    }
    $('draft-status').textContent = selected.page ?
      `Not found on this page (${selected.page}). It may need data, a tab or a filter; use the path above if needed.` :
      'Not found on this page. No page is known for this source; enter a path above or open the source.';
  }
});
window.textEditor.onPreviewLocation((path) => {
  $('path').value = path;
  if (path !== lastRememberedPath) {
    lastRememberedPath = path;
    remember({ lastPath: path });
  }
});
window.textEditor.onPreviewText((text) => {
  if (!text) {
    message('No text was found at that point. Try clicking the wording itself.');
    return;
  }
  run(async () => {
    if (queueActive) await discardDraft(selected);
    queueActive = false;
    remember({ queueActive });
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
  const state = await window.textEditor.editorState();
  lastRememberedPath = state.lastPath || '/';
  $('path').value = lastRememberedPath;
  $('cache-status').textContent = state.examples ? 'Cached example pages ready.' : 'Finding example pages from the local database...';
  $('cache-status').title = state.cachePath;
  await rescan();
  const updated = await window.textEditor.editorState();
  $('cache-status').textContent = Object.keys(updated.examples || {}).length ?
    'Example pages ready; last page and found locations are cached in AppData.' :
    'No database examples found; last page and found locations are cached in AppData.';
  await startPreview();
  if (state.queueActive) {
    $('filter').value = 'verification';
    queueActive = true;
    const item = inventory.find((entry) => entry.type === 'catalog' && !entry.verified && entry.key === state.lastKey) ||
      inventory.find((entry) => entry.type === 'catalog' && !entry.verified);
    if (item) selectItem(item, !state.lastKey);
  } else if (state.lastKey) {
    const item = inventory.find((entry) => entry.key === state.lastKey);
    if (item) selectItem(item);
  }
});
