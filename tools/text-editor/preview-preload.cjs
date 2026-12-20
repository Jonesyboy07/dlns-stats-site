const { ipcRenderer } = require('electron');

let inspecting = false;
let outline;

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
