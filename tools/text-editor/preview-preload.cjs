const { ipcRenderer } = require('electron');

let inspecting = false;
let outline;
let highlightTarget = null;
let highlightTimer;
let highlightObserver;
let highlightVersion = 0;
let highlightNodes = [];
let highlightScrolled = false;
let tabObserver;
let tabUrl = null;
let tabOpened = false;
let openedControls = new WeakSet();
let openedHints = new Set();

function openRequestedTab() {
  const route = location.pathname;
  const tab = new URLSearchParams(location.search).get('tab');
  if (!/^\/(?:match|matches)\/\d+\/?$/.test(route) || !['timeline', 'laning', 'build', 'graphs'].includes(tab)) return;
  if (tabUrl !== location.href) { tabUrl = location.href; tabOpened = false; }
  if (tabOpened) return;
  const button = [...document.querySelectorAll('button')].find((element) =>
    element.textContent.trim().toLocaleLowerCase() === tab);
  if (!button) return;
  if (!button.classList.contains('border-transparent')) { tabOpened = true; return; }
  button.click();
  tabOpened = true;
}

function normalize(value) {
  return value.replace(/\s+/g, ' ').trim().toLocaleLowerCase();
}

function textPattern(value) {
  const parts = value.split(/\{\{[A-Za-z][A-Za-z0-9_]*\}\}/g);
  if (parts.length === 1) return null;
  const literal = parts.join('').replace(/\s/g, '');
  if (literal.length < 3) return null;
  const escape = (part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/ +/g, '\\s+');
  return new RegExp(parts.map((part) => escape(normalize(part))).join('[\\s\\S]*?'), 'i');
}

function rangeAt(node, value, pattern) {
  const content = node.textContent || '';
  if (!content.trim() || !value.trim()) return null;
  const normalized = normalize(value);
  const match = pattern ? pattern.exec(content) : null;
  if (pattern && !match) return null;
  const index = pattern ? match.index : content.toLocaleLowerCase().indexOf(normalized);
  if (index < 0) {
    const folded = normalize(content);
    if (folded === normalized) {
      const start = content.search(/\S/);
      const end = content.trimEnd().length;
      if (start >= 0 && end > start) return [start, end];
    }
    return null;
  }
  if (!pattern && /^[a-z0-9]+$/i.test(normalized) && normalized.length < 4 &&
      ((index > 0 && /[a-z0-9]/i.test(content[index - 1])) ||
       (index + normalized.length < content.length && /[a-z0-9]/i.test(content[index + normalized.length])))) return null;
  return [index, index + (pattern ? match[0].length : normalized.length)];
}

function visible(element) {
  if (!(element instanceof Element) || !element.isConnected) return false;
  if (element.closest('script, style, [hidden], [aria-hidden="true"]')) return false;
  for (let parent = element.parentElement; parent; parent = parent.parentElement) {
    if (parent.tagName === 'DETAILS' && !parent.open && element.closest('summary')?.parentElement !== parent) return false;
  }
  const style = getComputedStyle(element);
  if (style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse') return false;
  const rect = element.getBoundingClientRect();
  return rect.width > 0 && rect.height > 0;
}

function controlsFor(container) {
  const controls = [];
  if (container.tagName === 'DETAILS') {
    const summary = container.querySelector('summary');
    if (summary) controls.push(summary);
  }
  if (container.id) {
    controls.push(...document.querySelectorAll(`[aria-controls="${CSS.escape(container.id)}"]`));
    controls.push(...document.querySelectorAll(`[data-open-modal="#${CSS.escape(container.id)}"]`));
  }
  const parent = container.parentElement;
  if (parent) {
    const sibling = parent.querySelector(':scope > button[aria-expanded="false"], :scope > [role="button"][aria-expanded="false"]');
    if (sibling) controls.push(sibling);
  }
  return controls.filter((element) => visible(element) || element.closest('details'));
}

function openControl(control) {
  if (!control || openedControls.has(control)) return false;
  if (control.getAttribute('aria-expanded') === 'true' || control.getAttribute('aria-selected') === 'true') return false;
  if (control.tagName === 'SUMMARY' && control.parentElement.open) return false;
  openedControls.add(control);
  control.click();
  return true;
}

function containsText(container, value) {
  if (!/[A-Za-z0-9]/.test(value)) return false;
  for (const element of [container, ...container.querySelectorAll('[aria-label], [title], [placeholder], [alt]')]) {
    for (const name of ['aria-label', 'title', 'placeholder', 'alt']) {
      if (normalize(element.getAttribute(name) || '') === normalize(value)) return true;
    }
  }
  const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
  const pattern = textPattern(value);
  let node;
  while ((node = walker.nextNode())) {
    if (node.parentElement?.closest('script, style')) continue;
    const text = node.textContent || '';
    if (normalize(text) === normalize(value) || (normalize(value).length >= 4 && rangeAt(node, value, pattern))) return true;
  }
  return false;
}

function revealHidden(value) {
  for (const container of document.querySelectorAll('[hidden], [aria-hidden="true"], details:not([open])')) {
    if (container.closest('script, style') || !containsText(container, value)) continue;
    for (const control of controlsFor(container)) if (openControl(control)) return true;
  }
  return false;
}

function applyHints(hints) {
  let changed = false;
  for (const [index, hint] of (hints || []).entries()) {
    if (openedHints.has(index)) continue;
    if (hint.tab) {
      const buttons = [...document.querySelectorAll('[role="tab"], button')].filter((element) =>
        visible(element) && normalize(element.textContent) === normalize(hint.tab));
      if (buttons.length) {
        openedHints.add(index);
        changed = openControl(buttons[0]) || changed;
      }
      continue;
    }
    let scope = document;
    if (hint.scope) {
      const heading = [...document.querySelectorAll('h1, h2, h3, h4, summary')].find((element) =>
        visible(element) && normalize(element.textContent) === normalize(hint.scope));
      if (!heading) continue;
      scope = heading.closest('section, article, [role="region"]') || heading.parentElement;
    }
    for (const selector of hint.selectors || [hint.selector]) {
      if (!selector) continue;
      const controls = [...scope.querySelectorAll(selector)].filter((element) =>
        visible(element) && (!hint.label || normalize(element.textContent) === normalize(hint.label)));
      if (controls.length) {
        openedHints.add(index);
        changed = openControl(controls[0]) || changed;
        break;
      }
    }
  }
  return changed;
}

function findTargets(value) {
  if (!value.trim()) return [];
  const normalized = normalize(value);
  const pattern = textPattern(value);
  const targets = [];
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  let node;
  while ((node = walker.nextNode())) {
    const parent = node.parentElement;
    if (!parent || !visible(parent)) continue;
    const content = node.textContent || '';
    if (normalize(content) === normalized || pattern?.test(content)) {
      const position = rangeAt(node, value, pattern);
      if (position) {
        const range = document.createRange();
        range.setStart(node, position[0]);
        range.setEnd(node, position[1]);
        const rects = [...range.getClientRects()].filter((rect) => rect.width && rect.height);
        if (rects.length) targets.push({ range, rects, parent, exact: true });
      }
    } else if (!pattern) {
      const position = rangeAt(node, value, null);
      if (position) {
        const range = document.createRange();
        range.setStart(node, position[0]);
        range.setEnd(node, position[1]);
        const rects = [...range.getClientRects()].filter((rect) => rect.width && rect.height);
        if (rects.length) targets.push({ range, rects, parent, exact: false });
      }
    }
  }
  for (const element of document.querySelectorAll('[placeholder], [aria-label], [title], [alt]')) {
    if (!visible(element)) continue;
    for (const name of ['placeholder', 'aria-label', 'title', 'alt']) {
      const attr = element.getAttribute(name);
      if (attr && (normalize(attr) === normalized || pattern?.test(attr))) {
        targets.push({ element, rects: [element.getBoundingClientRect()], exact: true });
        break;
      }
    }
  }
  const exact = targets.filter((target) => target.exact);
  if (highlightTarget?.exact) return exact;
  return exact.length ? exact : targets;
}

function clearHighlight() {
  for (const node of highlightNodes) node.remove();
  highlightNodes = [];
}

function drawHighlight(targets) {
  clearHighlight();
  const boxes = new Set();
  for (const target of targets) {
    for (const rect of target.rects) {
      const coordinates = [rect.left, rect.top, rect.width, rect.height].map(Math.round).join(',');
      if (boxes.has(coordinates)) continue;
      boxes.add(coordinates);
      const box = document.createElement('div');
      box.dataset.dlnsTextHighlight = '';
      box.setAttribute('aria-hidden', 'true');
      Object.assign(box.style, {
        position: 'fixed', zIndex: '2147483646', pointerEvents: 'none',
        border: '2px solid #35bd78', borderRadius: '3px', background: 'rgba(53, 189, 120, .15)',
        left: `${rect.left - 2}px`, top: `${rect.top - 2}px`,
        width: `${rect.width + 4}px`, height: `${rect.height + 4}px`,
      });
      document.documentElement.appendChild(box);
      highlightNodes.push(box);
    }
  }
}

function refreshHighlight(scroll = false) {
  if (!highlightTarget || !document.body) return;
  applyHints(highlightTarget.hints);
  const targets = findTargets(highlightTarget.text);
  if (!targets.some((target) => target.exact) && revealHidden(highlightTarget.text)) return;
  if (scroll && targets.length && !highlightScrolled) {
    const first = targets.find((target) => target.rects.some((rect) =>
      rect.bottom > 0 && rect.top < innerHeight)) || targets[0];
    const rect = first.rects[0];
    const header = [...document.querySelectorAll('header')].find((element) =>
      ['sticky', 'fixed'].includes(getComputedStyle(element).position));
    const headerBottom = header && !(first.element || first.parent).closest('header') ?
      header.getBoundingClientRect().bottom : 0;
    if (rect.top < Math.max(0, headerBottom) || rect.bottom > innerHeight) {
      (first.element || first.parent).scrollIntoView({ block: 'center', inline: 'nearest' });
    }
    highlightScrolled = true;
  }
  const current = scroll ? findTargets(highlightTarget.text) : targets;
  drawHighlight(current);
  ipcRenderer.send('preview-highlight-result', {
    id: highlightTarget.id, key: highlightTarget.key, count: current.length,
  });
}

ipcRenderer.on('preview-highlight', (_event, target) => {
  clearHighlight();
  clearTimeout(highlightTimer);
  if (highlightObserver) highlightObserver.disconnect();
  highlightScrolled = false;
  openedControls = new WeakSet();
  openedHints = new Set();
  const version = ++highlightVersion;
  highlightTarget = target;
  if (!target) return;
  const refresh = () => {
    if (version !== highlightVersion) return;
    clearTimeout(highlightTimer);
    refreshHighlight(true);
    highlightTimer = setTimeout(() => refreshHighlight(false), 100);
  };
  if (document.body) {
    refresh();
    highlightObserver = new MutationObserver(refresh);
    highlightObserver.observe(document.body, {
      childList: true, subtree: true, characterData: true, attributes: true,
      attributeFilter: ['hidden', 'aria-hidden', 'aria-expanded', 'aria-selected', 'open', 'class', 'style'],
    });
  } else {
    document.addEventListener('DOMContentLoaded', refresh, { once: true });
  }
});

window.addEventListener('scroll', () => refreshHighlight(false), true);
window.addEventListener('resize', () => refreshHighlight(false));

function watchRequestedTab() {
  if (tabObserver) tabObserver.disconnect();
  if (!document.body) return;
  openRequestedTab();
  tabObserver = new MutationObserver(openRequestedTab);
  tabObserver.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['class'] });
}

ipcRenderer.on('inspect-mode', () => {
  if (document.body) watchRequestedTab();
  else document.addEventListener('DOMContentLoaded', watchRequestedTab, { once: true });
});

function hideOutline() {
  if (outline) outline.style.display = 'none';
}

function showOutline(target) {
  if (!outline) {
    outline = document.createElement('div');
    Object.assign(outline.style, {
      position: 'fixed',
      zIndex: '2147483647',
      pointerEvents: 'none',
      border: '2px solid #b98aff',
      background: 'rgba(185, 138, 255, .12)',
    });
    document.documentElement.appendChild(outline);
  }
  const rect = target.getBoundingClientRect();
  Object.assign(outline.style, {
    display: 'block',
    left: `${rect.left}px`,
    top: `${rect.top}px`,
    width: `${rect.width}px`,
    height: `${rect.height}px`,
  });
}

ipcRenderer.on('inspect-mode', (_event, enabled, requestId) => {
  inspecting = enabled === true;
  if (!inspecting) hideOutline();
  if (Number.isSafeInteger(requestId)) ipcRenderer.send('inspect-mode-ready', requestId);
});

document.addEventListener('pointermove', (event) => {
  if (inspecting && event.isTrusted && event.target instanceof Element) showOutline(event.target);
}, true);

document.addEventListener('click', (event) => {
  if (!inspecting || !event.isTrusted || !(event.target instanceof Element)) return;
  event.preventDefault();
  event.stopImmediatePropagation();
  let text = '';
  if (event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement) {
    text = event.target.placeholder || event.target.value;
  } else {
    const caret = document.caretRangeFromPoint?.(event.clientX, event.clientY);
    if (caret?.startContainer?.nodeType === Node.TEXT_NODE) {
      text = caret.startContainer.textContent || '';
    }
    if (!text.trim()) text = event.target.innerText || event.target.getAttribute('aria-label') || '';
  }
  hideOutline();
  ipcRenderer.send('preview-text-picked', text.trim().slice(0, 2000));
}, true);
