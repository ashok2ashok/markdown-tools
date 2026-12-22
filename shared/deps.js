// Lazy dependency loader. Every asset is self-hosted under vendor/ (built by
// `npm run vendor` from the versions pinned in package-lock.json), so loads
// are same-origin: no CDN, no third-party code, and the CSP stays script-src 'self'.
// Each dependency loads once, on demand, and resolves to its window global.

import { createHtmlConverter } from './html-to-md.js';

const cache = new Map();

const REGISTRY = {
  turndown:       { url: 'vendor/turndown.js', global: 'TurndownService' },
  marked:         { url: 'vendor/marked.umd.js', global: 'marked' },
  dompurify:      { url: 'vendor/purify.min.js', global: 'DOMPurify' },
  easymde:        { url: 'vendor/easymde.min.js', global: 'EasyMDE' },
  toastui:        { url: 'vendor/toastui-editor.js', global: 'toastui' },
  githubCss:      { url: 'vendor/github-markdown.css', type: 'css' },
  fontAwesome:    { url: 'vendor/font-awesome.min.css', type: 'css' },
  easymdeCss:     { url: 'vendor/easymde.min.css', type: 'css' },
  toastuiCss:     { url: 'vendor/toastui-editor.css', type: 'css' },
  toastuiCssDark: { url: 'vendor/toastui-editor-dark.css', type: 'css' },
};

function loadScript(name) {
  const reg = REGISTRY[name];
  return new Promise((resolve, reject) => {
    if (window[reg.global]) return resolve(window[reg.global]);
    const s = document.createElement('script');
    s.src = reg.url;
    s.onload = () => (window[reg.global]
      ? resolve(window[reg.global])
      : reject(new Error(`${name} loaded but did not define ${reg.global}`)));
    s.onerror = () => { s.remove(); reject(new Error(`Failed to load ${name}`)); };
    document.head.appendChild(s);
  });
}

function loadCSS(name) {
  const reg = REGISTRY[name];
  return new Promise((resolve, reject) => {
    if (document.querySelector(`link[rel="stylesheet"][href="${reg.url}"]`)) return resolve();
    const l = document.createElement('link');
    l.rel = 'stylesheet';
    l.href = reg.url;
    l.onload = () => resolve();
    l.onerror = () => { l.remove(); reject(new Error(`Failed to load ${name} CSS`)); };
    document.head.appendChild(l);
  });
}

export function load(...names) {
  return Promise.all(names.map(name => {
    if (!cache.has(name)) {
      const reg = REGISTRY[name];
      if (!reg) return Promise.reject(new Error(`Unknown dep: ${name}`));
      const pending = reg.type === 'css' ? loadCSS(name) : loadScript(name);
      // A failed load must not be remembered, or one network blip breaks the
      // tool until the page is reloaded.
      pending.catch(() => cache.delete(name));
      cache.set(name, pending);
    }
    return cache.get(name);
  }));
}

// ── HTML → Markdown ──
let converter = null;

/** Loads Turndown and returns the shared converter: `convert(html, { flavor, asciiPunctuation })`. */
export async function loadConverter() {
  await load('turndown');
  converter ??= createHtmlConverter(window.TurndownService);
  return converter;
}

// ── Markdown → HTML ──
/** Loads what `shared/markdown.js` needs to render and sanitize a preview. */
export function loadPreviewDeps() {
  return load('marked', 'dompurify', 'githubCss');
}
