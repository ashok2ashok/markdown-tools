import { htmlToMarkdown } from '../utils/converter.js';
import { marked } from 'marked';
import DOMPurify from 'dompurify';
import { renderPreview } from '../../../shared/markdown.js';
import { downloadFile, wordCount, debounce } from '../../../shared/utils.js';

// shared/markdown.js (the web app's sanitizing renderer) looks these up as globals.
window.marked = marked;
window.DOMPurify = DOMPurify;

const PREVIEW_CHAR_LIMIT = 200_000;

let md = '';
let lastHtml = '';
let flavor  = localStorage.getItem('c2md-ext-flavor')  || 'gfm';
let smartTypo = localStorage.getItem('c2md-ext-smart') === 'true';
let view = 'split';

document.addEventListener('DOMContentLoaded', () => {
  const output    = document.getElementById('output');
  const preview   = document.getElementById('preview');
  const stats     = document.getElementById('stats');
  const pasteHint = document.getElementById('pasteHint');
  const pasteBtn  = document.getElementById('pasteBtn');
  const copyBtn   = document.getElementById('copyBtn');
  const dlBtn     = document.getElementById('dlBtn');
  const flavorSel = document.getElementById('flavor');
  const smartChk  = document.getElementById('smartTypo');
  const viewBtns  = document.querySelectorAll('[data-view]');
  const themeBtn  = document.getElementById('themeBtn');

  // Init
  flavorSel.value = flavor;
  smartChk.checked  = smartTypo;
  applyTheme();
  applyView();

  // Paste anywhere on the page. Inside the editor, rich text is converted and
  // lands at the caret (unless everything is selected); plain text is left to the browser.
  document.addEventListener('paste', e => {
    const data = e.clipboardData;
    if (!data) return;
    const html = data.getData('text/html');
    const text = data.getData('text/plain');
    if (e.target === output) {
      if (!html) return;
      e.preventDefault();
      const all = output.selectionStart === 0 && output.selectionEnd === output.value.length;
      if (all) { convert(html); return; }
      output.setRangeText(htmlToMarkdown(html, { flavor, asciiPunctuation: smartTypo }) || text,
        output.selectionStart, output.selectionEnd, 'end');
      lastHtml = '';
      output.dispatchEvent(new Event('input'));
      return;
    }
    if (html) { e.preventDefault(); convert(html); }
    else if (text) { e.preventDefault(); lastHtml = ''; setMd(text); }
  });

  // Drag & drop HTML file or HTML data
  document.addEventListener('dragover', e => e.preventDefault());
  document.addEventListener('drop', e => {
    e.preventDefault();
    const file = e.dataTransfer.files[0];
    if (file) {
      const reader = new FileReader();
      reader.onload = ev => {
        const isHtml = file.type === 'text/html' || file.name.endsWith('.html') || file.name.endsWith('.htm');
        isHtml ? convert(ev.target.result) : setMd(ev.target.result);
      };
      reader.readAsText(file);
      return;
    }
    const html = e.dataTransfer.getData('text/html');
    if (html) convert(html);
  });

  // Paste from clipboard button (uses Clipboard API read())
  pasteBtn.addEventListener('click', async () => {
    try {
      const items = await navigator.clipboard.read();
      for (const item of items) {
        if (item.types.includes('text/html')) {
          convert(await (await item.getType('text/html')).text());
          return;
        }
        if (item.types.includes('text/plain')) {
          setMd(await (await item.getType('text/plain')).text());
          return;
        }
      }
    } catch {
      output.focus();
      stats.textContent = 'Clipboard access was not allowed - paste with Ctrl+V / ⌘V instead.';
    }
  });

  const schedPreview = debounce(updatePreview, 250);
  const schedStats   = debounce(updateStats, 250);

  output.addEventListener('input', () => {
    md = output.value;
    schedPreview();
    schedStats();
    pasteHint.style.display = md ? 'none' : 'flex';
  });

  copyBtn.addEventListener('click', async () => {
    if (!md) return;
    try { await navigator.clipboard.writeText(md); } catch { return; }
    copyBtn.textContent = 'Copied!';
    setTimeout(() => { copyBtn.textContent = 'Copy'; }, 1500);
  });

  dlBtn.addEventListener('click', () => { if (md) downloadFile('output.md', md); });

  flavorSel.addEventListener('change', () => {
    flavor = flavorSel.value;
    localStorage.setItem('c2md-ext-flavor', flavor);
    if (lastHtml) convert(lastHtml);
  });
  smartChk.addEventListener('change', () => {
    smartTypo = smartChk.checked;
    localStorage.setItem('c2md-ext-smart', smartTypo);
    if (lastHtml) convert(lastHtml);
  });
  viewBtns.forEach(btn => {
    btn.addEventListener('click', () => {
      view = btn.dataset.view;
      viewBtns.forEach(b => b.classList.toggle('active', b.dataset.view === view));
      applyView();
    });
  });

  themeBtn.addEventListener('click', () => {
    const dark = document.documentElement.dataset.theme !== 'dark';
    document.documentElement.dataset.theme = dark ? 'dark' : 'light';
    localStorage.setItem('c2md-ext-theme', dark ? 'dark' : 'light');
    themeBtn.textContent = dark ? '☀' : '☾';
  });

  function convert(html) {
    lastHtml = html;
    setMd(htmlToMarkdown(html, { flavor, asciiPunctuation: smartTypo }));
  }

  function setMd(text) {
    md = text;
    output.value = text;
    pasteHint.style.display = text ? 'none' : 'flex';
    updatePreview();
    updateStats();
    if (text) output.focus();
  }

  function updatePreview() {
    const src = md || '';
    if (src.length > PREVIEW_CHAR_LIMIT) {
      const note = document.createElement('p');
      note.style.cssText = 'opacity:.7;font-style:italic';
      note.textContent = `Preview paused - document is very large (${Math.round(src.length / 1000)}K chars).`;
      preview.replaceChildren(note);
      return;
    }
    renderPreview(preview, src, preview);
  }

  function updateStats() {
    const { words, chars, lines } = wordCount(md);
    stats.textContent = `${words.toLocaleString()} words · ${chars.toLocaleString()} chars · ${lines.toLocaleString()} lines`;
  }
});

function applyTheme() {
  const stored = localStorage.getItem('c2md-ext-theme');
  const dark = stored ? stored === 'dark' : window.matchMedia('(prefers-color-scheme:dark)').matches;
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  const btn = document.getElementById('themeBtn');
  if (btn) btn.textContent = dark ? '☀' : '☾';
}

function applyView() {
  const edPane = document.getElementById('editorPane');
  const prPane = document.getElementById('previewPane');
  if (!edPane || !prPane) return;
  edPane.classList.toggle('hidden', view === 'preview');
  prPane.classList.toggle('hidden', view === 'editor');
}
