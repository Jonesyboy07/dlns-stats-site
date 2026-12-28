export const SCORE_SESSION_KEY = "dlns.overlay.score.session";
export const SCORE_DRAFT_KEY = "dlns.overlay.score.draft";
export const STUDIO_MODE_KEY = "dlns.overlay.studio.mode";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
let memorySession = null;
let memoryDraft = null;
let memoryMode = null;
let storageAvailable = true;

function read(key) {
  try { return typeof window !== "undefined" ? window.localStorage.getItem(key) : null; }
  catch { storageAvailable = false; return null; }
}

function write(key, value) {
  try {
    if (typeof window !== "undefined") {
      if (value == null) window.localStorage.removeItem(key);
      else window.localStorage.setItem(key, value);
    }
  } catch { storageAvailable = false; }
}

export function newScoreUuid() {
  if (typeof crypto === "undefined" || !crypto.getRandomValues) throw new Error("This browser cannot create a secure score session.");
  if (crypto.randomUUID) return crypto.randomUUID();
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 15) | 64;
  bytes[8] = (bytes[8] & 63) | 128;
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export function scoreSession() {
  const stored = read(SCORE_SESSION_KEY);
  if (stored && UUID.test(stored)) { memorySession = stored; return stored; }
  if (!memorySession) memorySession = newScoreUuid();
  write(SCORE_SESSION_KEY, memorySession);
  return memorySession;
}

export function scoreStorageAvailable() { return storageAvailable; }

export function readScoreDraft() {
  const raw = read(SCORE_DRAFT_KEY);
  if (raw) {
    try {
      const draft = JSON.parse(raw);
      if (UUID.test(draft?.uuid || "") && draft.config?.mode === "score") { memoryDraft = draft; return draft; }
    } catch { /* an invalid draft must not block a new score */ }
  }
  return memoryDraft;
}

export function writeScoreDraft(draft) {
  memoryDraft = draft;
  write(SCORE_DRAFT_KEY, draft ? JSON.stringify(draft) : null);
}

export function readStudioMode() { return read(STUDIO_MODE_KEY) || memoryMode; }
export function writeStudioMode(mode) { memoryMode = mode; write(STUDIO_MODE_KEY, mode); }

export function scoreHeaders(session) { return { "Content-Type": "application/json", "X-Overlay-Session": session }; }
