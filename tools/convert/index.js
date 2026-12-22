import { loadConverter, loadPreviewDeps } from '../../shared/deps.js';
import { FLAVORS } from '../../shared/html-to-md.js';
import { markdownToHtml, renderPreview, handlePreviewClick } from '../../shared/markdown.js';
import { store } from '../../shared/store.js';
import { copyText, downloadFile, toast, debounce, wordCount } from '../../shared/utils.js';
import { printMarkdown } from '../../shared/print.js';

let ctrl = null;

export default {
  id: 'convert',
  title: 'MD ↔ HTML',

  mount(container) {
    ctrl = new AbortController();
    const { signal } = ctrl;
    let direction = 'md-to-html'; // or 'html-to-md'
    let flavor = FLAVORS.some(f => f.id === store.get('flavor')) ? store.get('flavor') : 'gfm';
    let depsReady = false;
    let converter = null;

    container.innerHTML = TEMPLATE(flavor);
    const el = s => container.querySelector(s);

    const statsEl = () => el('#conv-stats');

    // Lazy: load deps only when there's actual input to convert
    let depsLoading = null;
    function ensureDeps() {
      if (depsReady) return Promise.resolve();
      if (depsLoading) return depsLoading;
      if (statsEl()) statsEl().textContent = 'Loading converter…';
      depsLoading = Promise.all([loadConverter(), loadPreviewDeps()]).then(([c]) => {
        converter = c;
        depsReady = true;
        if (statsEl()) statsEl().textContent = '';
      }).catch(err => {
        console.error('[convert] dep load failed:', err);
        if (statsEl()) statsEl().textContent = 'Converter unavailable - check connection';
        depsLoading = null;
        throw err;
      });
      return depsLoading;
    }

    function convert() {
      if (!depsReady) {
        ensureDeps().then(() => { if (!signal.aborted) convert(); }).catch(() => {});
        return;
      }
      const input = el('#conv-input').value;
      if (!input.trim()) {
        el('#conv-output').value = '';
        el('#conv-preview').replaceChildren();
        updateStats('');
        return;
      }
      try {
        if (direction === 'md-to-html') {
          // The source is shown exactly as marked writes it (it is text in a
          // textarea); only the rendered preview needs sanitizing.
          el('#conv-output').value = markdownToHtml(input).trim();
          renderPreview(el('#conv-preview'), input, el('#conv-preview-row'));
        } else {
          el('#conv-output').value = converter.convert(input, { flavor });
        }
        updateStats(el('#conv-output').value);
      } catch (e) {
        console.error('[convert] failed:', e);
        el('#conv-output').value = '';
        el('#conv-stats').textContent = 'Could not convert this input';
      }
    }

    function updateStats(text) {
      const { words, chars, lines } = wordCount(text);
      el('#conv-stats').textContent = `${words} words · ${chars} chars · ${lines} lines`;
    }

    function setDirection(dir) {
      direction = dir;
      const isHtml = dir === 'md-to-html';
      el('#conv-dir-btn').textContent = isHtml ? 'MD → HTML' : 'HTML → MD';
      el('#conv-input-label').textContent  = isHtml ? 'Markdown' : 'HTML';
      el('#conv-output-label').textContent = isHtml ? 'HTML Source' : 'Markdown';
      el('#conv-input').placeholder = isHtml ? '# Hello World\n\nPaste **markdown** here…' : '<h1>Hello World</h1>\n<p>Paste <strong>HTML</strong> here…';
      el('#flavor-row').style.display = isHtml ? 'none' : '';
      const previewSection = el('#conv-preview-row');
      const previewHandle  = el('#conv-preview-handle');
      if (previewSection) previewSection.style.display = isHtml ? '' : 'none';
      if (previewHandle)  previewHandle.style.display  = isHtml ? '' : 'none';
      el('#conv-preview').replaceChildren();
      convert();
    }

    const schedConvert = debounce(convert, 300);
    el('#conv-input').addEventListener('input', e => {
      if (direction === 'md-to-html') store.set('currentMarkdown', e.target.value);
      schedConvert();
    }, { signal });

    el('#conv-dir-btn').addEventListener('click', () => {
      // Swap direction. Move output to input only if output has content;
      // otherwise just flip direction so existing input becomes new mode's source.
      const outVal = el('#conv-output').value;
      if (outVal) el('#conv-input').value = outVal;
      setDirection(direction === 'md-to-html' ? 'html-to-md' : 'md-to-html');
    }, { signal });

    container.querySelectorAll('.flavor-opt').forEach(btn => {
      btn.addEventListener('click', () => {
        flavor = btn.dataset.flavor;
        store.set('flavor', flavor);
        container.querySelectorAll('.flavor-opt').forEach(b => b.classList.toggle('active', b.dataset.flavor === flavor));
        if (direction === 'html-to-md') convert();
      }, { signal });
    });

    el('#btn-conv-copy').addEventListener('click', async () => {
      const v = el('#conv-output').value;
      if (!v) return;
      if (!(await copyText(v))) { toast('Copying was blocked by the browser', 'error'); return; }
      const btn = el('#btn-conv-copy');
      const label = btn.querySelector('.btn-label');
      label.textContent = 'Copied!';
      btn.classList.add('btn-copied');
      clearTimeout(btn._timer);
      btn._timer = setTimeout(() => { label.textContent = 'Copy'; btn.classList.remove('btn-copied'); }, 1500);
    }, { signal });

    el('#btn-conv-download').addEventListener('click', () => {
      const v = el('#conv-output').value;
      if (!v) return;
      const ext = direction === 'md-to-html' ? 'html' : 'md';
      downloadFile(`converted.${ext}`, v, direction === 'md-to-html' ? 'text/html' : 'text/markdown');
    }, { signal });

    el('#btn-conv-print').addEventListener('click', () => {
      const md = direction === 'md-to-html' ? el('#conv-input').value : el('#conv-output').value;
      if (!md.trim()) return;
      printMarkdown(md).catch(() => toast('Could not prepare the print view', 'error'));
    }, { signal });

    el('#btn-conv-clear').addEventListener('click', () => {
      el('#conv-input').value = '';
      el('#conv-output').value = '';
      el('#conv-preview').replaceChildren();
      updateStats('');
    }, { signal });

    // Init
    setDirection('md-to-html');
    container.querySelectorAll('.flavor-opt').forEach(b => b.classList.toggle('active', b.dataset.flavor === flavor));
    const shared = store.get('currentMarkdown', '');
    if (shared && !el('#conv-input').value) { el('#conv-input').value = shared; convert(); }
    el('#conv-preview').addEventListener('click', handlePreviewClick, { signal });
  },

  unmount() { ctrl?.abort(); ctrl = null; },
};

function TEMPLATE(flavor) {
  const flavorBtns = FLAVORS.map(f =>
    `<button class="seg-btn flavor-opt${f.id === flavor ? ' active' : ''}" data-flavor="${f.id}">${f.label}</button>`
  ).join('');
  return `
<div class="tool-shell">
  <div class="tool-header">
    <button class="menu-btn" aria-label="Open menu"><svg class="icon"><use href="#icon-menu"/></svg></button>
    <span class="tool-title">MD ↔ HTML</span>
    <span class="tool-desc">Bidirectional Markdown/HTML converter</span>
    <div class="header-spacer"></div>
    <div class="tool-actions">
      <button class="btn btn-secondary btn-sm" id="btn-conv-clear">Clear</button>
      <button class="btn btn-secondary btn-sm" id="btn-conv-download" title="Download"><svg class="icon"><use href="#icon-download"/></svg></button>
      <button class="btn btn-secondary btn-sm" id="btn-conv-print" title="Print / Save as PDF"><svg class="icon"><use href="#icon-print"/></svg></button>
      <button class="btn btn-primary btn-sm" id="btn-conv-copy"><svg class="icon"><use href="#icon-copy"/></svg><span class="btn-label">Copy</span></button>
    </div>
  </div>
  <div class="tool-body split-2">
    <!-- Input -->
    <div class="panel panel-editor">
      <div class="panel-header">
        <span class="panel-label" id="conv-input-label">Markdown</span>
        <button class="btn btn-secondary btn-sm" id="conv-dir-btn" title="Swap direction" style="margin-left:auto">MD → HTML</button>
      </div>
      <div id="flavor-row" style="display:none;padding:var(--sp-2) var(--sp-3);border-bottom:1px solid var(--border);background:var(--surface-2);flex-shrink:0">
        <div class="seg-ctrl">${flavorBtns}</div>
      </div>
      <textarea id="conv-input" class="code-editor" spellcheck="false" placeholder="# Hello World&#10;&#10;Paste **markdown** here…" aria-label="Input"></textarea>
    </div>
    <!-- Horizontal handle -->
    <div class="split-handle" data-dir="h"></div>
    <!-- Output - vertical split: HTML source on top, rendered preview below -->
    <div class="panel panel-preview">
      <div class="panel-header">
        <span class="panel-label" id="conv-output-label">HTML Source</span>
        <span class="text-xs text-muted" id="conv-stats" style="margin-left:auto"></span>
      </div>
      <textarea id="conv-output" class="code-editor" spellcheck="false" readonly aria-label="HTML output"></textarea>
      <div class="split-handle" id="conv-preview-handle" data-dir="v"></div>
      <div id="conv-preview-row" class="scroll-region">
        <article id="conv-preview" class="markdown-body preview-pane"></article>
      </div>
    </div>
  </div>
</div>`; }
