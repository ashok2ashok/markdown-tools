import { store } from '../../shared/store.js';
import { loadConverter, loadPreviewDeps } from '../../shared/deps.js';
import { FLAVORS } from '../../shared/html-to-md.js';
import { renderPreview, handlePreviewClick } from '../../shared/markdown.js';
import { printMarkdown } from '../../shared/print.js';
import {
  debounce, downloadFile, compressToURL, decompressFromURL, wordCount,
  prettifyMarkdown, copyText, toast, relTime, extractHeadings, slugify, decodeText,
} from '../../shared/utils.js';

const MAX_INPUT_CHARS = 10_000_000;   // refuse to convert more than this at once
const PREVIEW_CHAR_LIMIT = 200_000;   // live preview pauses above this
const UNDOABLE_CHAR_LIMIT = 400_000;  // edits above this skip the (slow) native undo stack
const SHARE_URL_LIMIT = 100_000;
const SHARE_URL_COMFORT = 8_000;

const isTouch = () => window.matchMedia('(hover: none) and (pointer: coarse)').matches;
const isMac = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
const nextFrame = () => new Promise(resolve => requestAnimationFrame(() => setTimeout(resolve, 0)));

// What is on screen survives a visit to another tool and back.
// `html` is the source of the current Markdown, kept so that another flavor
// can be produced from it; it is cleared once the document stops being one conversion.
// `dirty` says the Markdown was edited by hand since it was converted: such
// edits must never be replaced without a way back, on this visit or a later one.
const session = { html: '', markdown: '', active: false, dirty: false };

let ctrl = null;

export default {
  id: 'paste',
  title: 'Paste to Markdown',
  icon: 'paste',

  mount(container) {
    ctrl = new AbortController();
    const { signal } = ctrl;
    const alive = () => !signal.aborted;

    let flavor = FLAVORS.some(f => f.id === store.get('flavor')) ? store.get('flavor') : 'gfm';
    let splitMode = ['split', 'left', 'right'].includes(store.get('splitView')) ? store.get('splitView') : 'split';
    let zoom = Number(store.get('previewZoom', 100)) || 100;
    let converter = null;
    let applying = false;   // a programmatic change to the output is in progress
    let historyOpen = false;
    let job = 0;            // only the latest conversion may land

    container.innerHTML = TEMPLATE(flavor);
    const el = id => container.querySelector('#' + id);

    const output     = el('md-output');
    const previewEl  = el('md-preview');
    const htmlSource = el('html-source');
    const pasteArea  = el('paste-area');

    // ── Dependencies: loaded on first use, warmed up while the page is idle ──
    // The converter and the preview load separately: a preview asset that
    // fails to load must not stop a paste from converting.
    let converterPromise = null;
    function ensureConverter() {
      converterPromise ??= loadConverter()
        .then(c => { converter = c; })
        .catch(err => { converterPromise = null; throw err; });
      return converterPromise;
    }
    let previewPromise = null;
    function ensurePreview() {
      previewPromise ??= loadPreviewDeps().catch(err => { previewPromise = null; throw err; });
      return previewPromise;
    }
    (window.requestIdleCallback || (fn => setTimeout(fn, 1500)))(() => {
      if (!alive()) return;
      ensureConverter().catch(() => {});
      ensurePreview().catch(() => {});
    });

    const convertHtml = html => converter.convert(html, {
      flavor,
      asciiPunctuation: !!store.get('pasteOptions', {}).smartTypo,
    });

    // ── Views ──
    function showApp() {
      session.active = true;
      el('landing').classList.add('d-none');
      el('app-body').classList.remove('d-none');
    }

    function showLanding() {
      session.active = false;
      el('app-body').classList.add('d-none');
      el('landing').classList.remove('d-none');
      el('paste-warning').classList.add('d-none');
      setMessage('');
      const saved = output.value || store.get('currentMarkdown', '');
      const resume = el('btn-resume');
      resume.classList.toggle('d-none', !saved.trim());
      if (saved.trim()) {
        resume.textContent = `Resume last document (${wordCount(saved).words.toLocaleString()} words)`;
      }
    }

    function setMessage(text) { el('landing-msg').textContent = text; }

    function showWarning(text = 'Nothing to paste - copy some text first.') {
      if (session.active) { toast(text, 'warn', 3500); return; }
      const warn = el('paste-warning');
      warn.textContent = text;
      warn.classList.remove('d-none');
      clearTimeout(warn._timer);
      warn._timer = setTimeout(() => warn.classList.add('d-none'), 5000);
    }

    // ── Output ──
    function afterChange() {
      session.markdown = output.value;
      store.set('currentMarkdown', output.value);
      schedulePreview();
      scheduleStatus();
    }

    /** Replaces the whole output. Resets the editor's undo stack: use for a fresh document. */
    function setValue(md) {
      applying = true;
      output.value = md;
      applying = false;
      session.markdown = md;
      store.set('currentMarkdown', md);
    }

    /** Replaces a range of the output so that Ctrl+Z brings the old text back. */
    function replaceText(text, start = 0, end = output.value.length) {
      if (!text && start === end) return; // nothing to insert, nothing to remove
      applying = true;
      let done = false;
      if (!isTouch() && text.length + (end - start) < UNDOABLE_CHAR_LIMIT) {
        output.focus();
        output.setSelectionRange(start, end);
        try {
          done = text ? document.execCommand('insertText', false, text) : document.execCommand('delete');
        } catch { done = false; }
      }
      if (!done) output.setRangeText(text, start, end, 'end');
      applying = false;
      afterChange();
    }

    const titleOf = md => {
      const words = md.trim().slice(0, 200).split(/\s+/);
      return words.slice(0, 6).join(' ') + (words.length > 6 ? '…' : '');
    };

    /**
     * Shows `md` as the document. `html` is its source, when it has one;
     * `dirty` says it already carries hand-made edits; `keep: false` is for
     * putting the session's own document back on screen.
     */
    function showDocument(md, { html = '', record = true, dirty = false, keep = true } = {}) {
      // Hand-made edits are about to be replaced: keep them reachable. The
      // session is asked, not the textarea, which is empty after a re-mount.
      if (keep && session.dirty && session.markdown.trim() && session.markdown !== md) {
        store.pushHistory({ title: titleOf(session.markdown), markdown: session.markdown });
      }
      session.html = html;
      setValue(md);
      session.dirty = dirty;
      htmlSource.textContent = html;
      el('html-accordion').classList.toggle('d-none', !html);
      if (!html) el('html-accordion').removeAttribute('open');
      setMessage('');
      showApp();
      updatePreview();
      updateStatus();
      output.scrollTop = 0;
      if (isTouch()) {
        // Focusing would bring up the on-screen keyboard over the result.
        output.setSelectionRange(0, 0);
      } else {
        output.focus();
        output.select();
      }
      if (record) store.pushHistory({ title: titleOf(md), markdown: md, html });
      if (location.hash.startsWith('#share/')) history.replaceState(null, '', '#paste');
    }

    async function processHtml(html, { fallbackText = '', record = true } = {}) {
      if (!html || !html.trim()) { showWarning(); return; }
      if (html.length > MAX_INPUT_CHARS) {
        toast('That is too much to convert at once (over 10 MB).', 'error', 5000);
        return;
      }
      const mine = ++job;
      setMessage('Converting…');
      try {
        await ensureConverter();
        await nextFrame(); // let "Converting…" paint before a long conversion blocks the page
      } catch (err) {
        console.error('[paste] dependencies failed to load:', err);
        if (alive() && mine === job) {
          setMessage('');
          showWarning('Could not load the converter - check your connection and paste again.');
        }
        return;
      }
      if (!alive() || mine !== job) return;

      let md = '';
      let failed = false;
      try {
        md = convertHtml(html);
      } catch (err) {
        console.error('[paste] conversion failed:', err);
        failed = true;
      }
      setMessage('');
      if (md.trim()) {
        showDocument(md, { html, record });
      } else if (fallbackText.trim()) {
        processText(fallbackText, { record });
        if (failed) toast('The formatting could not be converted - pasted as plain text.', 'warn', 4000);
      } else if (failed) {
        toast('This content could not be converted.', 'error', 4000);
      } else {
        showWarning('Nothing to convert in what was pasted.');
      }
    }

    /** Plain text is taken as it is: it may well be Markdown already. */
    function processText(text, { record = true } = {}) {
      const md = String(text ?? '').replace(/\r\n?/g, '\n');
      if (!md.trim()) { showWarning(); return; }
      if (md.length > MAX_INPUT_CHARS) {
        toast('That is too much to open at once (over 10 MB).', 'error', 5000);
        return;
      }
      ++job;
      showDocument(md, { record });
    }

    /** A selection copied from a code editor: fence it rather than convert its syntax colouring. */
    function processCode(text, language) {
      // Prose copied from the editor is the document itself, not a code sample.
      if (language === 'markdown' || language === 'plaintext') { processText(text); return; }
      const code = String(text).replace(/\r\n?/g, '\n').replace(/\n+$/, '');
      let fence = '```';
      for (const m of code.matchAll(/^\s*(`{3,})/gm)) if (m[1].length >= fence.length) fence = m[1] + '`';
      const lang = /^[\w+#.-]+$/.test(language || '') ? language : '';
      processText(`${fence}${lang}\n${code}\n${fence}`);
    }

    const editorCodeLanguage = data => {
      if (!Array.from(data.types || []).includes('vscode-editor-data')) return null;
      try { return JSON.parse(data.getData('vscode-editor-data')).mode || ''; } catch { return ''; }
    };

    /** Flavor or punctuation changed: produce the document again from its source. */
    function reconvert(label) {
      if (!session.active || !output.value) return;
      if (!session.html) {
        toast(`${label} applies from the next paste - this document has no rich source to convert again.`, 'default', 4500);
        return;
      }
      ensureConverter().then(() => {
        if (!alive() || !session.html) return;
        let md;
        try { md = convertHtml(session.html); } catch (err) { console.error('[paste] conversion failed:', err); return; }
        if (md === output.value) return;
        if (session.dirty) {
          const edited = output.value;
          replaceText(md);
          session.dirty = false;
          toast('Converted again from the pasted source - your edits were replaced.', 'warn', 8000, {
            label: 'Undo',
            onClick: () => {
              if (!alive()) return; // the tool was left: its editor is gone
              replaceText(edited);
              session.dirty = true;
            },
          });
        } else {
          setValue(md);
          updatePreview();
          updateStatus();
        }
      }).catch(() => toast('Could not load the converter - check your connection.', 'error'));
    }

    // ── Preview & status ──
    function updatePreview() {
      const md = output.value || '';
      if (md.length > PREVIEW_CHAR_LIMIT) {
        const note = document.createElement('p');
        note.className = 'preview-note';
        note.textContent = `Preview paused - the document is very large (${Math.round(md.length / 1000)}K characters).`;
        previewEl.replaceChildren(note);
        return;
      }
      ensurePreview().then(() => {
        if (alive() && md === (output.value || '')) renderPreview(previewEl, md);
      }).catch(() => {
        if (!alive()) return;
        const note = document.createElement('p');
        note.className = 'preview-note';
        note.textContent = 'Preview unavailable - the renderer could not be loaded.';
        previewEl.replaceChildren(note);
      });
    }
    const schedulePreview = debounce(updatePreview, 250);
    signal.addEventListener('abort', () => { schedulePreview.cancel(); scheduleStatus.cancel(); });

    function updateStatus() {
      const { words, chars, lines } = wordCount(output.value);
      el('status-words').textContent = `${words.toLocaleString()} ${words === 1 ? 'word' : 'words'}`;
      el('status-chars').textContent = `${chars.toLocaleString()} ${chars === 1 ? 'character' : 'characters'}`;
      el('status-lines').textContent = `${lines.toLocaleString()} ${lines === 1 ? 'line' : 'lines'}`;
    }
    const scheduleStatus = debounce(updateStatus, 250);

    function applyZoom(value) {
      zoom = Math.min(200, Math.max(50, Math.round(value / 10) * 10));
      store.set('previewZoom', zoom);
      previewEl.style.fontSize = (16 * zoom / 100) + 'px';
      el('preview-zoom-label').textContent = zoom + '%';
      el('btn-zoom-out').disabled = zoom <= 50;
      el('btn-zoom-in').disabled = zoom >= 200;
    }

    const narrow = window.matchMedia('(max-width: 768px)');
    narrow.addEventListener('change', () => applySplit(splitMode), { signal });

    function applySplit(mode) {
      splitMode = mode;
      store.set('splitView', mode);
      const body = el('tool-body');
      body.classList.remove('split-2', 'split-left', 'split-right');
      body.classList.add(mode === 'split' ? 'split-2' : mode === 'left' ? 'split-left' : 'split-right');
      // A narrow screen has room for one panel: there, "split" shows the editor.
      const shown = mode === 'split' && narrow.matches ? 'left' : mode;
      container.querySelectorAll('.seg-btn[data-split]').forEach(b => {
        const on = b.dataset.split === shown;
        b.classList.toggle('active', on);
        b.setAttribute('aria-pressed', String(on));
      });
    }

    // ── History ──
    function setHistoryOpen(open) {
      historyOpen = open;
      el('history-panel').classList.toggle('open', open);
      el('btn-history').setAttribute('aria-expanded', String(open));
      if (open) renderHistory();
    }

    function renderHistory() {
      const list = el('history-list');
      const history = store.getHistory();
      if (!history.length) {
        const empty = document.createElement('p');
        empty.className = 'history-empty';
        empty.textContent = store.get('historyEnabled', true) ? 'No history yet' : 'History is off';
        list.replaceChildren(empty);
        return;
      }
      // Titles come from pasted content: built with textContent, never as HTML.
      list.replaceChildren(...history.map(h => {
        const item = document.createElement('button');
        item.type = 'button';
        item.className = 'history-item';
        const title = document.createElement('span');
        title.className = 'history-item-title';
        title.textContent = h.title || 'Untitled';
        const meta = document.createElement('span');
        meta.className = 'history-item-meta';
        meta.textContent = `${relTime(h.ts)} · ${h.markdown.length.toLocaleString()} chars`;
        item.append(title, meta);
        item.addEventListener('click', () => {
          setHistoryOpen(false);
          if (h.html) processHtml(h.html, { fallbackText: h.markdown, record: false });
          else processText(h.markdown, { record: false });
        }, { signal });
        return item;
      }));
    }

    // ── Paste ──
    // Anywhere on the page. Inside the editor, rich text is converted and
    // lands at the caret; plain text is left to the browser.
    document.addEventListener('paste', e => {
      const data = e.clipboardData;
      if (!data) return;
      const target = e.target instanceof Element ? e.target : null;
      const inOutput = target === output;
      // Other fields keep their own paste.
      if (!inOutput && target && !pasteArea.contains(target) &&
          target.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"])')) return;

      const html = data.getData('text/html');
      const text = data.getData('text/plain');
      const codeLanguage = editorCodeLanguage(data);

      if (inOutput) {
        if (!html || codeLanguage !== null) return; // plain text or code: the browser pastes it
        const start = output.selectionStart;
        const end = output.selectionEnd;
        const all = start === 0 && end === output.value.length;
        e.preventDefault();
        if (all) { processHtml(html, { fallbackText: text }); return; }
        const insert = insertion => {
          if (!alive()) return;
          if (!insertion) { toast('Nothing to convert in what was pasted.', 'warn', 3500); return; }
          replaceText(insertion, start, end);
          // No longer the conversion of one source: it cannot be converted again.
          session.html = '';
          session.dirty = true;
          htmlSource.textContent = '';
          el('html-accordion').classList.add('d-none');
          el('html-accordion').removeAttribute('open');
        };
        ensureConverter().then(() => {
          let md = '';
          try { md = convertHtml(html); } catch (err) { console.error('[paste] conversion failed:', err); }
          insert(md.trim() ? md : text);
        }).catch(() => insert(text));
        return;
      }

      e.preventDefault();
      if (codeLanguage !== null && text) processCode(text, codeLanguage);
      else if (html) processHtml(html, { fallbackText: text });
      else if (text) processText(text);
      else if (data.files?.length) showWarning('The clipboard holds a file or an image - copy the text itself.');
      else showWarning();
    }, { signal });

    // The touch paste area is only a target: nothing may stay in it. Some
    // keyboards insert their clipboard without a paste event; take that too.
    pasteArea.addEventListener('input', () => {
      setTimeout(() => {
        const html = pasteArea.innerHTML;
        pasteArea.replaceChildren();
        pasteArea.blur();
        if (alive() && html.replace(/<br\s*\/?>/gi, '').trim()) processHtml(html);
      }, 0);
    }, { signal });

    async function pasteFromClipboard() {
      const clip = navigator.clipboard;
      try {
        if (clip?.read) {
          let html = '';
          let text = '';
          for (const item of await clip.read()) {
            if (!html && item.types.includes('text/html')) html = await (await item.getType('text/html')).text();
            if (!text && item.types.includes('text/plain')) text = await (await item.getType('text/plain')).text();
          }
          if (!alive()) return;
          if (html) processHtml(html, { fallbackText: text });
          else if (text) processText(text);
          else showWarning('The clipboard holds no text - copy some first.');
        } else if (clip?.readText) {
          const text = await clip.readText();
          if (!alive()) return;
          if (text) processText(text);
          else showWarning();
        } else {
          showWarning(`This browser does not let pages read the clipboard - ${isTouch() ? 'tap and hold the paste area, then choose Paste' : 'press Ctrl+V / ⌘V'}.`);
        }
      } catch (err) {
        if (!alive()) return;
        showWarning(err?.name === 'NotAllowedError'
          ? `Clipboard access was not allowed - ${isTouch() ? 'tap and hold the paste area, then choose Paste' : 'press Ctrl+V / ⌘V instead'}.`
          : 'The clipboard could not be read - paste with the keyboard instead.');
      }
    }
    el('btn-clipboard').addEventListener('click', pasteFromClipboard, { signal });
    el('btn-resume').addEventListener('click', () => {
      const saved = output.value || store.get('currentMarkdown', '');
      if (!saved.trim()) return;
      const same = saved === session.markdown;
      showDocument(saved, { html: same ? session.html : '', dirty: same ? session.dirty : true, record: false, keep: false });
    }, { signal });

    // ── Drag & drop: files, or rich text dragged in from another window ──
    let internalDrag = false;
    document.addEventListener('dragstart', () => { internalDrag = true; }, { signal });
    document.addEventListener('dragend', () => { internalDrag = false; }, { signal });
    const droppable = e => {
      if (internalDrag || !e.dataTransfer) return false;
      const types = Array.from(e.dataTransfer.types || []);
      return types.includes('Files') || types.includes('text/html');
    };
    container.addEventListener('dragover', e => {
      if (!droppable(e)) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'copy';
      el('drag-overlay').classList.add('active');
    }, { signal });
    container.addEventListener('dragleave', e => {
      if (!container.contains(e.relatedTarget)) el('drag-overlay').classList.remove('active');
    }, { signal });
    container.addEventListener('drop', e => {
      el('drag-overlay').classList.remove('active');
      if (!droppable(e)) return;
      e.preventDefault();
      const file = e.dataTransfer.files?.[0];
      if (!file) {
        const html = e.dataTransfer.getData('text/html');
        if (html) processHtml(html, { fallbackText: e.dataTransfer.getData('text/plain') });
        return;
      }
      const isHtml = /\.x?html?$/i.test(file.name) || file.type === 'text/html';
      const isText = /\.(md|markdown|mdown|txt|text)$/i.test(file.name) || file.type.startsWith('text/');
      if (!isHtml && !isText) { toast('Drop an .html, .md or .txt file.', 'warn', 3500); return; }
      if (file.size > MAX_INPUT_CHARS) { toast('That file is too large (over 10 MB).', 'error', 4000); return; }
      // Not file.text(): that assumes UTF-8, and Word saves web pages as windows-1252.
      file.arrayBuffer().then(buffer => {
        if (!alive()) return;
        const content = decodeText(buffer);
        if (isHtml) processHtml(content);
        else processText(content);
      }).catch(() => toast('The file could not be read.', 'error'));
    }, { signal });

    // ── Editing ──
    output.addEventListener('input', () => {
      if (!applying) session.dirty = true;
      afterChange();
    }, { signal });

    previewEl.addEventListener('click', handlePreviewClick, { signal });

    el('opt-flavor').addEventListener('change', e => {
      flavor = FLAVORS.some(f => f.id === e.target.value) ? e.target.value : 'gfm';
      store.set('flavor', flavor);
      reconvert('The flavor');
    }, { signal });

    el('opt-ascii').addEventListener('change', e => {
      store.set('pasteOptions', { ...store.get('pasteOptions', {}), smartTypo: e.target.checked });
      reconvert('ASCII punctuation');
    }, { signal });

    container.querySelectorAll('.seg-btn[data-split]').forEach(btn => {
      btn.addEventListener('click', () => applySplit(btn.dataset.split), { signal });
    });

    el('btn-zoom-in').addEventListener('click', () => applyZoom(zoom + 10), { signal });
    el('btn-zoom-out').addEventListener('click', () => applyZoom(zoom - 10), { signal });

    // ── Actions ──
    async function copyOutput() {
      if (!output.value) return;
      const btn = el('btn-copy');
      const label = btn.querySelector('.btn-label');
      if (!(await copyText(output.value))) { toast('Copying was blocked - select the text and copy it yourself.', 'error', 4000); return; }
      btn.classList.add('btn-copied');
      label.textContent = 'Copied!';
      clearTimeout(btn._timer);
      btn._timer = setTimeout(() => { btn.classList.remove('btn-copied'); label.textContent = 'Copy'; }, 1500);
    }
    el('btn-copy').addEventListener('click', copyOutput, { signal });

    function downloadOutput() {
      if (!output.value) return;
      const heading = extractHeadings(output.value)[0];
      const base = heading ? slugify(heading.text).replace(/-+/g, '-').replace(/^-|-$/g, '').slice(0, 60) : '';
      const name = (base || 'document') + '.md';
      downloadFile(name, output.value.endsWith('\n') ? output.value : output.value + '\n');
      toast(`Downloaded ${name}`);
    }
    el('btn-download').addEventListener('click', downloadOutput, { signal });

    el('btn-print').addEventListener('click', () => {
      if (!output.value) return;
      printMarkdown(output.value).catch(() => toast('Could not prepare the print view - check your connection.', 'error'));
    }, { signal });

    el('btn-share').addEventListener('click', async () => {
      if (!output.value) return;
      const url = location.origin + location.pathname + await compressToURL(output.value);
      if (url.length > SHARE_URL_LIMIT) {
        toast('This document is too large for a link - download it and share the file.', 'warn', 5000);
        return;
      }
      if (!(await copyText(url))) { toast('The link could not be copied.', 'error'); return; }
      if (url.length > SHARE_URL_COMFORT) toast('Share link copied - it is long, and some apps may cut it short.', 'warn', 5000);
      else toast('Share link copied - the document travels inside the link itself.', 'default', 3500);
    }, { signal });

    el('btn-prettify').addEventListener('click', () => {
      if (!output.value) return;
      const pretty = prettifyMarkdown(output.value);
      if (pretty === output.value) { toast('Already tidy'); return; }
      replaceText(pretty);
      session.dirty = true;
      toast('Prettified');
    }, { signal });

    el('btn-clear').addEventListener('click', () => {
      const before = { markdown: output.value, html: session.html, dirty: session.dirty };
      ++job;
      session.html = '';
      setValue('');
      session.dirty = false;
      previewEl.replaceChildren();
      htmlSource.textContent = '';
      el('html-accordion').removeAttribute('open');
      setHistoryOpen(false);
      showLanding();
      if (location.hash.startsWith('#share/')) history.replaceState(null, '', '#paste');
      if (before.markdown.trim()) {
        toast('Cleared', 'default', 6000, {
          label: 'Undo',
          onClick: () => {
            if (!alive()) return;
            showDocument(before.markdown, { html: before.html, dirty: before.dirty, record: false });
          },
        });
      }
    }, { signal });

    el('btn-history').addEventListener('click', () => setHistoryOpen(!historyOpen), { signal });
    el('btn-history-close').addEventListener('click', () => setHistoryOpen(false), { signal });
    el('btn-history-clear').addEventListener('click', () => { store.clearHistory(); renderHistory(); }, { signal });
    el('opt-history').addEventListener('change', e => {
      store.set('historyEnabled', e.target.checked);
      renderHistory();
    }, { signal });

    // Brand: back to the start (the app shell sends this when its logo is clicked)
    el('btn-brand').addEventListener('click', showLanding, { signal });
    document.addEventListener('mdtools:showLanding', showLanding, { signal });

    // ── Keyboard: ⌘ on a Mac, Ctrl elsewhere ──
    document.addEventListener('keydown', e => {
      if (e.key === 'Escape' && historyOpen) { setHistoryOpen(false); return; }
      const mod = isMac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
      if (!mod || e.altKey || e.shiftKey || !session.active) return;
      const key = e.key.toLowerCase();
      if (key === 'enter') { e.preventDefault(); copyOutput(); }
      else if (key === 's') { e.preventDefault(); downloadOutput(); }
      else if (key === 'h' && !isMac) { e.preventDefault(); setHistoryOpen(!historyOpen); }
    }, { signal });

    // ── Init ──
    applySplit(splitMode);
    applyZoom(zoom);
    el('opt-ascii').checked = !!store.get('pasteOptions', {}).smartTypo;
    el('opt-history').checked = !!store.get('historyEnabled', true);

    if (location.hash.startsWith('#share/')) {
      // A shared document arrives in the link. It is untrusted: it is shown
      // as text and its preview is sanitized like any other.
      showLanding();
      setMessage('Opening shared document…');
      decompressFromURL(location.hash).then(md => {
        if (!alive()) return;
        if (md.trim()) showDocument(md, { record: false });
        else { setMessage(''); showWarning('That share link is empty.'); }
      }).catch(err => {
        if (!alive()) return;
        setMessage('');
        showWarning(err instanceof RangeError
          ? 'That shared document is too large to open.'
          : 'That share link is damaged or incomplete.');
      });
    } else if (session.active && session.markdown.trim()) {
      // Back from another tool: pick up the document, including edits made there.
      const current = store.get('currentMarkdown', session.markdown);
      const same = current === session.markdown;
      showDocument(current, { html: same ? session.html : '', dirty: same ? session.dirty : true, record: false, keep: false });
      if (!isTouch()) output.setSelectionRange(0, 0);
    } else {
      showLanding();
    }
  },

  unmount() {
    ctrl?.abort();
    ctrl = null;
  },
};

// ── Template ──
function TEMPLATE(flavor) {
  const flavorOptions = FLAVORS.map(f =>
    `<option value="${f.id}"${f.id === flavor ? ' selected' : ''}>${f.label}</option>`).join('');

  return `
<div class="tool-shell" id="tool-shell">
  <div class="drag-over-overlay" id="drag-overlay">
    <svg width="48" height="48" aria-hidden="true"><use href="#icon-paste"/></svg>
    Drop to convert
  </div>

  <div class="tool-header">
    <button class="menu-btn" type="button" aria-label="Open menu"><svg class="icon" aria-hidden="true"><use href="#icon-menu"/></svg></button>
    <button class="btn btn-ghost btn-sm tool-home" type="button" id="btn-brand" title="Back to the start">Paste to Markdown</button>
    <span class="tool-desc">Rich text in, clean Markdown out</span>
    <div class="header-spacer"></div>
    <div class="tool-actions">
      <div class="seg-ctrl" role="group" aria-label="View">
        <button class="seg-btn" type="button" data-split="left">Editor</button>
        <button class="seg-btn seg-wide-only" type="button" data-split="split">Split</button>
        <button class="seg-btn" type="button" data-split="right">Preview</button>
      </div>
      <button class="btn btn-ghost btn-sm btn-icon" type="button" id="btn-history" title="Paste history${isMac ? '' : ' (Ctrl+H)'}" aria-label="History" aria-expanded="false" aria-controls="history-panel">
        <svg class="icon" aria-hidden="true"><use href="#icon-history"/></svg>
      </button>
      <button class="btn btn-ghost btn-sm btn-icon" type="button" id="btn-share" title="Copy a link that contains this document" aria-label="Share">
        <svg class="icon" aria-hidden="true"><use href="#icon-share"/></svg>
      </button>
      <button class="btn btn-ghost btn-sm btn-icon" type="button" id="btn-download" title="Download .md (${isMac ? '⌘' : 'Ctrl+'}S)" aria-label="Download">
        <svg class="icon" aria-hidden="true"><use href="#icon-download"/></svg>
      </button>
      <button class="btn btn-ghost btn-sm btn-icon" type="button" id="btn-print" title="Print / Save as PDF" aria-label="Print">
        <svg class="icon" aria-hidden="true"><use href="#icon-print"/></svg>
      </button>
      <button class="btn btn-ghost btn-sm" type="button" id="btn-prettify" title="Normalize spacing (undo with ${isMac ? '⌘' : 'Ctrl+'}Z)">Prettify</button>
      <button class="btn btn-primary btn-sm" type="button" id="btn-copy" title="Copy the Markdown (${isMac ? '⌘' : 'Ctrl+'}Enter)">
        <svg class="icon" aria-hidden="true"><use href="#icon-copy"/></svg><span class="btn-label">Copy</span>
      </button>
      <button class="btn btn-danger btn-sm" type="button" id="btn-clear">Clear</button>
    </div>
  </div>

  <div id="landing" class="empty-state landing">
    <svg class="empty-icon" width="64" height="64" aria-hidden="true"><use href="#icon-paste"/></svg>
    <h3>Paste rich text to convert</h3>
    <p>Copy anything - a web page, a Google Doc, a Word file, a table - then paste it here.</p>
    <div class="empty-kbd for-keyboard">
      <kbd>Ctrl</kbd>+<kbd>V</kbd> <span class="text-muted">or</span> <kbd>⌘</kbd>+<kbd>V</kbd>
      <span class="text-muted text-xs">anywhere in this window</span>
    </div>
    <div class="paste-area for-touch" id="paste-area" contenteditable="true" inputmode="none" role="textbox"
         aria-label="Paste area. Tap and hold, then choose Paste." spellcheck="false" autocapitalize="off"></div>
    <button class="btn btn-primary" type="button" id="btn-clipboard">
      <svg class="icon" aria-hidden="true"><use href="#icon-paste"/></svg>Paste from clipboard
    </button>
    <p id="landing-msg" class="landing-msg" role="status"></p>
    <div id="paste-warning" class="paste-warning d-none" role="alert"></div>
    <button class="btn btn-ghost btn-sm d-none" type="button" id="btn-resume"></button>
    <div class="divider landing-divider"></div>
    <p class="text-xs text-muted">Or drop an <strong>.html</strong>, <strong>.md</strong> or <strong>.txt</strong> file.
      Everything is converted in your browser - nothing is uploaded.</p>
  </div>

  <div id="app-body" class="d-none">
  <div class="tool-body" id="tool-body">
    <div class="panel panel-editor">
      <div class="panel-header">
        <span class="panel-label">Markdown</span>
        <select class="select select-sm" id="opt-flavor" aria-label="Markdown flavor" title="Markdown flavor">${flavorOptions}</select>
        <label class="checkbox-wrap text-xs" title="Write “quotes”, dashes and … as &quot;, --, --- and ..., and no-break spaces as ordinary spaces">
          <input type="checkbox" id="opt-ascii"> <span>ASCII punctuation</span>
        </label>
      </div>
      <div class="panel-body">
        <textarea class="code-editor" id="md-output" spellcheck="false" autocapitalize="off" autocomplete="off"
                  aria-label="Markdown output" placeholder="Your Markdown will appear here…"></textarea>
      </div>
      <details class="accordion" id="html-accordion">
        <summary><svg class="acc-arrow" width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="m9 18 6-6-6-6"/></svg>Pasted HTML</summary>
        <pre class="accordion-body" id="html-source" tabindex="0" aria-label="Pasted HTML source"></pre>
      </details>
    </div>

    <div class="split-handle" data-dir="h"></div>

    <div class="panel panel-preview">
      <div class="panel-header">
        <span class="panel-label">Preview</span>
        <div class="zoom-ctrl">
          <button class="btn btn-ghost btn-sm btn-icon zoom-btn" type="button" id="btn-zoom-out" title="Smaller text" aria-label="Smaller preview text">A−</button>
          <span id="preview-zoom-label" class="zoom-label" aria-live="polite">100%</span>
          <button class="btn btn-ghost btn-sm btn-icon zoom-btn zoom-btn-lg" type="button" id="btn-zoom-in" title="Larger text" aria-label="Larger preview text">A+</button>
        </div>
      </div>
      <div class="panel-body scrollable">
        <div class="preview-pane">
          <article id="md-preview" class="markdown-body" aria-label="Markdown preview"></article>
        </div>
      </div>
    </div>

    <aside class="history-panel" id="history-panel" aria-label="Paste history">
      <div class="history-header">
        <span>History</span>
        <div class="history-actions">
          <button class="btn btn-ghost btn-sm" type="button" id="btn-history-clear">Clear</button>
          <button class="btn-icon" type="button" id="btn-history-close" aria-label="Close history">
            <svg class="icon" aria-hidden="true"><use href="#icon-x"/></svg>
          </button>
        </div>
      </div>
      <div class="history-list" id="history-list"></div>
      <label class="checkbox-wrap history-footer text-xs" title="Pastes are kept in this browser's storage only">
        <input type="checkbox" id="opt-history"> <span>Keep history in this browser</span>
      </label>
    </aside>
  </div>
  <div class="status-bar" role="status">
    <span id="status-words">0 words</span>
    <span id="status-chars">0 characters</span>
    <span id="status-lines">0 lines</span>
  </div>
  </div>
</div>`;
}
