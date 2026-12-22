// Reactive localStorage store.
//
// Settings (and the working document) live under one key, paste history
// under another: history can be megabytes, and re-serialising it on every
// keystroke of the editor would make typing stutter.

const STORAGE_KEY = 'mdtools_v1';
const HISTORY_KEY = 'mdtools_history_v1';
const MAX_HISTORY = 50;
const MAX_ENTRY_CHARS = 300_000;      // markdown + html of one history entry
const MAX_HISTORY_CHARS = 2_500_000;  // whole history; localStorage holds ~5 MB per origin
const MAX_DOCUMENT_CHARS = 1_000_000; // currentMarkdown above this is kept in memory only
const SAVE_DELAY_MS = 300;

const defaults = {
  sidebarCollapsed: false,
  theme: null, // null = follow system
  flavor: 'gfm',
  pasteOptions: { smartTypo: false },
  splitView: 'split', // 'split' | 'left' | 'right'
  historyEnabled: true,
};

let _data = { ...defaults };
let _history = [];
const _listeners = new Map();
const _dirty = new Set(); // 'data' | 'history'
let _timer = 0;

const storage = () => {
  try { return globalThis.localStorage ?? null; } catch { return null; } // access itself can throw
};

const isPlainObject = v => v !== null && typeof v === 'object' && !Array.isArray(v);

function readJson(key) {
  try { return JSON.parse(storage()?.getItem(key) ?? 'null'); } catch { return null; }
}

function write(key, value) {
  try { storage()?.setItem(key, JSON.stringify(value)); return true; } catch { return false; }
}

const entrySize = h => (h.markdown?.length ?? 0) + (h.html?.length ?? 0);

function validHistory(list) {
  if (!Array.isArray(list)) return [];
  return list.filter(h => isPlainObject(h) && typeof h.markdown === 'string' && typeof h.ts === 'number')
    .map(h => ({
      title: String(h.title ?? ''),
      markdown: h.markdown,
      ...(typeof h.html === 'string' ? { html: h.html } : {}),
      hash: String(h.hash ?? ''),
      ts: h.ts,
    }));
}

function _flush() {
  clearTimeout(_timer);
  _timer = 0;
  if (_dirty.has('data')) {
    const doc = _data.currentMarkdown;
    const persisted = typeof doc === 'string' && doc.length > MAX_DOCUMENT_CHARS
      ? { ..._data, currentMarkdown: '' }
      : _data;
    // Out of space: the settings matter more than the working document.
    if (!write(STORAGE_KEY, persisted)) write(STORAGE_KEY, { ..._data, currentMarkdown: '' });
  }
  if (_dirty.has('history')) {
    // Out of space: let go of the oldest entries until it fits.
    while (!write(HISTORY_KEY, _history) && _history.length) _history = _history.slice(0, -1);
  }
  _dirty.clear();
}

function _save(what) {
  _dirty.add(what);
  if (!_timer) _timer = setTimeout(_flush, SAVE_DELAY_MS);
}

function _load() {
  const saved = readJson(STORAGE_KEY);
  _data = { ...defaults, ...(isPlainObject(saved) ? saved : {}) };
  const history = readJson(HISTORY_KEY);
  if (Array.isArray(history)) {
    _history = validHistory(history);
  } else if (Array.isArray(_data.history)) {
    _history = validHistory(_data.history); // migrate: history used to live in the settings blob
    _dirty.add('history');
  }
  if ('history' in _data) {
    delete _data.history;
    _dirty.add('data');
  }
  if (_dirty.size) _save([..._dirty][0]);
}

function _notify(key) {
  _listeners.get(key)?.forEach(fn => { try { fn(_data[key]); } catch {} });
  _listeners.get('*')?.forEach(fn => { try { fn(key, _data[key]); } catch {} });
}

_load();

if (typeof window !== 'undefined') {
  // Nothing may be lost when the tab is closed or put in the background.
  window.addEventListener('pagehide', _flush);
  document.addEventListener('visibilitychange', () => { if (document.hidden) _flush(); });
  // Another tab changed the store: adopt its state rather than overwrite it later.
  window.addEventListener('storage', e => {
    if (e.key === STORAGE_KEY) {
      const saved = readJson(STORAGE_KEY);
      if (!isPlainObject(saved)) return;
      const before = _data;
      // Settings are shared between tabs; the working document is not. Each
      // tab keeps its own, or one tab's paste would replace another's text.
      _data = { ...defaults, ...saved, currentMarkdown: before.currentMarkdown };
      for (const key of new Set([...Object.keys(before), ...Object.keys(_data)])) {
        if (JSON.stringify(before[key]) !== JSON.stringify(_data[key])) _notify(key);
      }
    } else if (e.key === HISTORY_KEY) {
      _history = validHistory(readJson(HISTORY_KEY));
      _notify('history');
    }
  });
}

export const store = {
  get(key, def) {
    const v = _data[key];
    return v === undefined ? def : v;
  },

  set(key, value) {
    _data[key] = value;
    _save('data');
    _notify(key);
  },

  subscribe(key, fn) {
    if (!_listeners.has(key)) _listeners.set(key, []);
    _listeners.get(key).push(fn);
    return () => {
      const arr = _listeners.get(key);
      if (arr) { const i = arr.indexOf(fn); if (i > -1) arr.splice(i, 1); }
    };
  },

  // ── Paste history ──
  /** Returns whether the entry was kept (history may be off, or the text too large). */
  pushHistory(entry) {
    if (!this.get('historyEnabled', true)) return false;
    const markdown = String(entry.markdown ?? '');
    if (!markdown.trim() || markdown.length > MAX_ENTRY_CHARS) return false;
    const item = { title: String(entry.title ?? ''), markdown, hash: fnv1a(markdown), ts: Date.now() };
    // The source HTML allows re-converting in another flavor; drop it when it is too big to keep.
    if (typeof entry.html === 'string' && markdown.length + entry.html.length <= MAX_ENTRY_CHARS) item.html = entry.html;

    let history = [item, ..._history.filter(h => h.hash !== item.hash)].slice(0, MAX_HISTORY);
    let total = history.reduce((n, h) => n + entrySize(h), 0);
    while (total > MAX_HISTORY_CHARS && history.length > 1) total -= entrySize(history.pop());
    _history = history;
    _save('history');
    _notify('history');
    return true;
  },

  getHistory() {
    return _history.slice().sort((a, b) => b.ts - a.ts);
  },

  clearHistory() {
    _history = [];
    _save('history');
    _flush(); // a request to forget should not wait
    _notify('history');
  },
};

function fnv1a(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = (h * 16777619) >>> 0;
  }
  return h.toString(16);
}
