// Client-side print-to-PDF via the native print dialog.

import { loadPreviewDeps } from './deps.js';
import { renderMarkdown } from './markdown.js';

const CLASS_TARGET = 'print-target';
const CLASS_PRINTING = 'is-printing';

let activeNode = null;
let restore = null;

function cleanup() {
  activeNode?.remove();
  activeNode = null;
  restore?.();
  restore = null;
  document.documentElement.classList.remove(CLASS_PRINTING);
}

/** Prints Markdown, rendered and sanitized like every preview in the app. */
export async function printMarkdown(md, { title } = {}) {
  await loadPreviewDeps();
  cleanup(); // clear anything left over from an aborted print

  const wrap = document.createElement('article');
  wrap.className = `markdown-body ${CLASS_TARGET}`;
  wrap.append(renderMarkdown(md));
  if (title) {
    const h = document.createElement('h1');
    h.textContent = title;
    h.className = 'print-title';
    wrap.prepend(h);
  }
  document.body.appendChild(wrap);
  activeNode = wrap;

  // The browser offers the document title as the PDF's file name.
  const originalTitle = document.title;
  if (title) document.title = title;
  restore = () => { document.title = originalTitle; };
  document.documentElement.classList.add(CLASS_PRINTING);

  const finish = () => {
    window.removeEventListener('afterprint', finish);
    cleanup();
  };
  window.addEventListener('afterprint', finish);
  // Fallback if afterprint never fires (some mobile browsers)
  setTimeout(() => { if (activeNode === wrap) finish(); }, 60_000);

  // Let layout settle before the dialog opens.
  requestAnimationFrame(() => window.print());
}
