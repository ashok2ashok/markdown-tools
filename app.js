// App shell: theme, the About dialog, and the one-screen workspace.

import { store } from './shared/store.js';

// A page that shows what you paste must not run inside someone else's frame
// (clickjacking). GitHub Pages cannot send frame-ancestors, so check here.
if (window.top !== window.self) {
  let sameOrigin = false;
  try { sameOrigin = window.top.location.origin === window.location.origin; } catch { sameOrigin = false; }
  if (!sameOrigin) {
    document.documentElement.replaceChildren();
    throw new Error('Markdown Tools does not run inside a frame on another site.');
  }
}

// ── Theme: follows the system until the user chooses ──
const themeToggle = document.getElementById('themeToggle');
const themeIcon = document.getElementById('themeIcon');
const systemDark = window.matchMedia('(prefers-color-scheme: dark)');

function applyTheme(theme) {
  const dark = theme === 'dark' || (theme == null && systemDark.matches);
  document.documentElement.setAttribute('data-theme', dark ? 'dark' : 'light');
  themeIcon.setAttribute('href', dark ? '#icon-sun' : '#icon-moon');
  themeToggle.setAttribute('aria-pressed', String(dark));
}

themeToggle.addEventListener('click', () => {
  const next = document.documentElement.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
  store.set('theme', next);
  applyTheme(next);
});
systemDark.addEventListener('change', () => { if (store.get('theme') == null) applyTheme(null); });
store.subscribe('theme', applyTheme); // another tab changed it
applyTheme(store.get('theme', null));

// ── About: what this is, shortcuts, the browser extension ──
const about = document.getElementById('about-dialog');
const isMac = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
if (isMac) {
  about.querySelectorAll('.mod-key').forEach(k => { k.textContent = '⌘'; });
  document.getElementById('key-mod').textContent = '⌘';
}
function openAbout() {
  if (!about.open) about.showModal();
}
document.getElementById('btn-about').addEventListener('click', openAbout);
// A click on the backdrop closes it.
about.addEventListener('click', e => { if (e.target === about) about.close(); });

// ── The workspace ──
import('./workspace/index.js')
  .then(({ start }) => start({ openAbout }))
  .catch(err => {
    console.error('[mdtools] failed to start:', err);
    document.getElementById('landing-msg').textContent =
      'The app could not start - check your connection and reload the page.';
  });

// The service worker of early versions caused stale-cache traps. sw.js is now
// a tombstone that unregisters itself; clear anything a past visit left behind.
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.getRegistrations()
    .then(regs => regs.forEach(r => r.unregister()))
    .catch(() => {});
  if ('caches' in self) {
    caches.keys().then(keys => keys.forEach(k => caches.delete(k))).catch(() => {});
  }
}
