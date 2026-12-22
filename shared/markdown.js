// Markdown → sanitized DOM, for every preview and print-out in the app.
//
// Whatever is pasted or opened from a share link is untrusted, so the HTML
// that marked produces always passes through DOMPurify with a config that is
// stricter than its default: no <style>, no forms, no inline styles, no ids
// that could shadow the app's own, and only syntax-highlighting class names.
// Callers must `await loadPreviewDeps()` (shared/deps.js) first.

import { frontMatterLength, isRawYaml, parseFrontMatter, slugify, urlScheme } from './utils.js';

const PURIFY_CONFIG = {
  USE_PROFILES: { html: true }, // HTML only: no SVG, no MathML
  FORBID_TAGS: [
    'style', 'form', 'button', 'textarea', 'select', 'option', 'optgroup', 'fieldset', 'legend', 'label',
    'dialog', 'audio', 'video', 'source', 'track', 'picture', 'map', 'area', 'nav', 'template', 'slot',
  ],
  FORBID_ATTR: ['style', 'srcset', 'sizes', 'ping', 'action', 'formaction', 'background', 'poster', 'contenteditable', 'draggable', 'tabindex', 'autofocus'],
  ALLOW_DATA_ATTR: false,
  ALLOW_ARIA_ATTR: false,
  // Prefix id/name so previewed content can never shadow an element the app looks up.
  SANITIZE_NAMED_PROPS: true,
};

const SAFE_CLASS = /^(?:language-|lang-|hljs|contains-task-list$|task-list-item)/;

let configured = false;

function configure() {
  if (configured) return;
  configured = true;
  window.marked.use({ gfm: true, breaks: true });

  window.DOMPurify.addHook('uponSanitizeAttribute', (node, data) => {
    if (data.attrName === 'class') {
      data.attrValue = data.attrValue.split(/\s+/).filter(c => SAFE_CLASS.test(c)).join(' ');
      if (!data.attrValue) data.keepAttr = false;
    }
  });

  window.DOMPurify.addHook('afterSanitizeAttributes', node => {
    // A link must never navigate this tab away from the user's document.
    if (node.nodeName === 'A' && node.hasAttribute('href') && !node.getAttribute('href').startsWith('#')) {
      node.setAttribute('target', '_blank');
      node.setAttribute('rel', 'noopener noreferrer nofollow');
    }
  });
}

/**
 * Untrusted HTML → sanitized DocumentFragment.
 *
 * Images are not fetched: loading them would tell a third-party server that
 * (and from where) the document is being read - the tracking pixel of a
 * pasted e-mail, say. Unless the image is embedded in the document itself, a
 * labelled placeholder stands in for it.
 */
function sanitizeToFragment(html) {
  configure();
  const template = document.createElement('template');
  template.innerHTML = window.DOMPurify.sanitize(html, PURIFY_CONFIG);
  // The only form control a document may show is the read-only checkbox of a task list.
  for (const input of template.content.querySelectorAll('input')) {
    if (input.getAttribute('type') !== 'checkbox') { input.remove(); continue; }
    input.disabled = true;
    // The classes GitHub's stylesheet keys on to drop the bullet of a task item.
    const item = input.closest('li');
    if (item) {
      item.classList.add('task-list-item');
      item.parentElement?.classList.add('contains-task-list');
    }
  }
  for (const img of template.content.querySelectorAll('img')) {
    const src = img.getAttribute('src') || '';
    const scheme = urlScheme(src);
    if (scheme === 'data' || scheme === 'blob') continue; // embedded: nothing is fetched
    const placeholder = document.createElement('span');
    placeholder.className = 'img-placeholder';
    placeholder.textContent = img.getAttribute('alt') || 'image';
    placeholder.title = src ? `Image not loaded: ${src}` : 'Image without a source';
    img.replaceWith(placeholder);
  }
  return template.content;
}

/** Sanitizes an HTML string with the app's preview policy (for editors that render their own preview). */
export function sanitizeHtml(html) {
  const holder = document.createElement('div');
  holder.append(sanitizeToFragment(html));
  return holder.innerHTML;
}

// YAML front matter is metadata, not Markdown: marked would render it as a
// rule and a run-on paragraph. It is left out of the HTML and shown, as
// GitHub does, as a small table above the document.
const bodyOf = md => md.slice(frontMatterLength(md));

function frontMatterTable(md) {
  const entries = Object.entries(parseFrontMatter(md).data);
  if (!entries.length) return null;
  const table = document.createElement('table');
  table.className = 'front-matter';
  const show = v => (isRawYaml(v) ? v.__yaml.trim() : Array.isArray(v) ? v.join(', ') : String(v));
  const row = (tag, values) => {
    const tr = document.createElement('tr');
    tr.append(...values.map(v => Object.assign(document.createElement(tag), { textContent: v })));
    return tr;
  };
  // Built with textContent: keys and values are document text.
  table.createTHead().append(row('th', entries.map(([key]) => key)));
  table.createTBody().append(row('td', entries.map(([, value]) => show(value))));
  return table;
}

/** Markdown → HTML exactly as marked writes it. Unsanitized: for display as source text only. */
export function markdownToHtml(md) {
  configure();
  return window.marked.parse(bodyOf(md));
}

/** Markdown → sanitized DocumentFragment. */
export function renderMarkdown(md) {
  configure();
  const fragment = sanitizeToFragment(window.marked.parse(bodyOf(md)));
  const meta = frontMatterLength(md) ? frontMatterTable(md) : null;
  if (meta) fragment.prepend(meta);
  return fragment;
}

/** Renders Markdown into `target`, keeping the scroll position of `scroller`. */
export function renderPreview(target, md, scroller = target.parentElement) {
  const top = scroller?.scrollTop ?? 0;
  target.replaceChildren(renderMarkdown(md));
  if (scroller) scroller.scrollTop = top;
}

/**
 * Makes in-document anchors work inside a preview without touching the
 * app's own hash routing.
 */
export function handlePreviewClick(event) {
  const link = event.target.closest?.('a[href^="#"]');
  if (!link) return;
  event.preventDefault();
  let id = link.getAttribute('href').slice(1);
  try { id = decodeURIComponent(id); } catch { /* keep it as written */ }
  const root = link.closest('.markdown-body');
  if (!id || !root) return;
  // An explicit id/name from raw HTML (prefixed by the sanitizer), or else the
  // heading GitHub would give that slug: marked itself writes no heading ids.
  const target =
    root.querySelector(`[id="user-content-${CSS.escape(id)}"], [name="user-content-${CSS.escape(id)}"]`) ??
    Array.from(root.querySelectorAll('h1,h2,h3,h4,h5,h6')).find(h => slugify(h.textContent) === id.toLowerCase());
  target?.scrollIntoView({ block: 'start', behavior: 'smooth' });
}
