// The one screen: paste → Markdown + preview, with every tool for that
// document one click away in the strip under it.
//
//   start screen   nothing but the paste
//   document       editor | preview, and the tool strip (Outline, Links, Table,
//                  Front matter, Format, Compare, HTML) whose panels open
//                  above it, on the same screen, working on the same text

import { store } from '../shared/store.js';
import { loadConverter, loadPreviewDeps } from '../shared/deps.js';
import { FLAVORS } from '../shared/html-to-md.js';
import { renderPreview, handlePreviewClick } from '../shared/markdown.js';
import { printMarkdown } from '../shared/print.js';
import {
  debounce, downloadFile, compressToURL, decompressFromURL, wordCount, copyText, toast, relTime,
  extractHeadings, extractLinks, findPipeTables, frontMatterLength, lintMarkdown, slugify, decodeText,
  offsetOfLine,
} from '../shared/utils.js';

const MAX_INPUT_CHARS = 10_000_000;   // refuse to convert more than this at once
const PREVIEW_CHAR_LIMIT = 200_000;   // live preview pauses above this
const ANALYSIS_CHAR_LIMIT = 1_000_000; // the tool strip stops counting above this
const UNDOABLE_CHAR_LIMIT = 400_000;  // edits above this skip the (slow) native undo stack
const SHARE_URL_LIMIT = 100_000;
const SHARE_URL_COMFORT = 8_000;

const isTouch = () => window.matchMedia('(hover: none) and (pointer: coarse)').matches;
const isMac = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
const MOD = isMac ? '⌘' : 'Ctrl+';
const nextFrame = () => new Promise(resolve => requestAnimationFrame(() => setTimeout(resolve, 0)));
const $ = id => document.getElementById(id);

const EDITORS = [
  { id: 'plain',   label: 'Plain text',          hint: 'Fast, nothing to load' },
  { id: 'easymde', label: 'EasyMDE',             hint: 'Toolbar and syntax colours', load: () => import('./editors/easymde.js') },
  { id: 'toastui', label: 'Toast UI (WYSIWYG)',  hint: 'Edit the formatted text',    load: () => import('./editors/toastui.js') },
];

const PANELS = {
  outline:     () => import('./panels/outline.js'),
  links:       () => import('./panels/links.js'),
  table:       () => import('./panels/table.js'),
  frontmatter: () => import('./panels/frontmatter.js'),
  format:      () => import('./panels/format.js'),
  compare:     () => import('./panels/compare.js'),
  html:        () => import('./panels/html.js'),
};

// Addresses of the separate tool pages this screen replaced still work.
const LEGACY_ROUTES = {
  toc: 'outline', links: 'links', tables: 'table', frontmatter: 'frontmatter',
  format: 'format', diff: 'compare', convert: 'html', editor: '', plugins: 'about',
};

export function start({ openAbout }) {
  const output      = $('md-output');
  const editorHost  = $('editor-host');
  const previewEl   = $('md-preview');
  const pasteArea   = $('paste-area');
  const panes       = $('panes');
  const drawer      = $('drawer');
  const drawerBody  = $('drawer-body');

  // `html` is the source of the current Markdown, kept so that another flavor
  // can be produced from it; `original` is the Markdown as it was converted
  // or opened (what Compare measures against); `dirty` says it was edited by
  // hand since - such edits are never replaced without a way back.
  const session = { html: '', markdown: '', original: '', active: false, dirty: false };

  let flavor = FLAVORS.some(f => f.id === store.get('flavor')) ? store.get('flavor') : 'gfm';
  let zoom = Number(store.get('previewZoom', 100)) || 100;
  let view = ['split', 'editor', 'preview'].includes(store.get('view')) ? store.get('view') : 'split';
  let converter = null;
  let applying = false;   // a programmatic change to the document is in progress
  let historyOpen = false;
  let job = 0;            // only the latest conversion may land
  let alt = null;         // { kind, inst } while an editor other than the textarea is in use
  let editorKind = 'plain';
  let editorJob = 0;
  let panel = null;       // { id, api, ctrl } while a tool panel is open
  let panelJob = 0;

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
    ensureConverter().catch(() => {});
    ensurePreview().catch(() => {});
  });

  const convertHtml = html => converter.convert(html, {
    flavor,
    asciiPunctuation: !!store.get('pasteOptions', {}).smartTypo,
  });

  // ══════════════════════════ The document ══════════════════════════

  const getText = () => (alt ? alt.inst.getValue() : output.value);

  function afterChange() {
    session.markdown = getText();
    store.set('currentMarkdown', session.markdown);
    schedulePreview();
    scheduleStatus();
    scheduleTools();
  }

  /** Replaces the whole document. Resets the editor's undo stack: use for a fresh document. */
  function setValue(md) {
    applying = true;
    if (alt) alt.inst.setValue(md);
    else output.value = md;
    applying = false;
    session.markdown = md;
    store.set('currentMarkdown', md);
  }

  /** Replaces a range of the document so that Ctrl+Z brings the old text back. */
  function replaceText(text, start = 0, end = getText().length) {
    if (!text && start === end) return; // nothing to insert, nothing to remove
    applying = true;
    if (alt) {
      if (!alt.inst.replaceRange?.(text, start, end)) {
        const current = alt.inst.getValue();
        alt.inst.setValue(current.slice(0, start) + text + current.slice(end));
      }
    } else {
      let done = false;
      if (!isTouch() && text.length + (end - start) < UNDOABLE_CHAR_LIMIT) {
        output.focus();
        output.setSelectionRange(start, end);
        try {
          done = text ? document.execCommand('insertText', false, text) : document.execCommand('delete');
        } catch { done = false; }
      }
      if (!done) output.setRangeText(text, start, end, 'end');
    }
    applying = false;
    afterChange();
  }

  /** Where the caret or selection is, or null when the editor cannot say. */
  function getSelection() {
    if (alt) return alt.inst.getSelection?.() ?? null;
    return { start: output.selectionStart, end: output.selectionEnd };
  }

  /** Selects a range in the editor and brings it into view. */
  function select(start, end = start) {
    if (view === 'preview') setView(narrow.matches ? 'editor' : 'split');
    if (alt) {
      if (alt.inst.select) alt.inst.select(start, end);
      else toast('This editor cannot jump to a place in the Markdown - use the plain editor or EasyMDE for that.', 'default', 4500);
      return;
    }
    output.focus({ preventScroll: true });
    output.setSelectionRange(start, end);
    // A textarea does not scroll to its selection by itself: estimate from the line.
    const before = output.value.slice(0, start).split('\n').length - 1;
    const total = Math.max(1, output.value.split('\n').length);
    output.scrollTop = Math.max(0, (before / total) * output.scrollHeight - output.clientHeight / 3);
  }

  function selectLine(line) {
    const text = getText();
    const start = offsetOfLine(text, line);
    const end = text.indexOf('\n', start);
    select(start, end === -1 ? text.length : end);
  }

  const titleOf = md => {
    const words = md.trim().slice(0, 200).split(/\s+/);
    return words.slice(0, 6).join(' ') + (words.length > 6 ? '…' : '');
  };

  // ══════════════════════════ Views ══════════════════════════

  function setMessage(text) { $('landing-msg').textContent = text; }

  function showWarning(text = 'Nothing to paste - copy some text first.') {
    if (session.active) { toast(text, 'warn', 3500); return; }
    const warn = $('paste-warning');
    warn.textContent = text;
    warn.hidden = false;
    clearTimeout(warn._timer);
    warn._timer = setTimeout(() => { warn.hidden = true; }, 5000);
  }

  function showApp() {
    session.active = true;
    $('landing').hidden = true;
    $('document').hidden = false;
    $('doc-actions').hidden = false;
    applyEditorChoice();
    alt?.inst.refresh?.();
  }

  function showLanding() {
    session.active = false;
    setHistoryOpen(false);
    setOptionsOpen(false);
    $('document').hidden = true;
    $('doc-actions').hidden = true;
    $('landing').hidden = false;
    $('paste-warning').hidden = true;
    setMessage('');
    const saved = session.markdown || store.get('currentMarkdown', '');
    const resume = $('btn-resume');
    resume.hidden = !saved.trim();
    if (saved.trim()) {
      resume.textContent = `Resume last document (${wordCount(saved).words.toLocaleString()} words)`;
    }
    $('btn-landing-history').hidden = store.getHistory().length === 0;
  }

  /**
   * Shows `md` as the document. `html` is its source, when it has one;
   * `dirty` says it already carries hand-made edits; `keep: false` is for
   * putting the session's own document back on screen.
   */
  function showDocument(md, { html = '', record = true, dirty = false, keep = true, focus = true } = {}) {
    // Hand-made edits are about to be replaced: keep them reachable - in
    // history, or, when history is off or the text too large for it, behind
    // an Undo.
    if (keep && session.dirty && session.markdown.trim() && session.markdown !== md) {
      const edited = { markdown: session.markdown, html: session.html, original: session.original };
      if (!store.pushHistory({ title: titleOf(edited.markdown), markdown: edited.markdown })) {
        toast('Your edited document was replaced.', 'warn', 10000, {
          label: 'Undo',
          onClick: () => {
            showDocument(edited.markdown, { html: edited.html, dirty: true, record: false, keep: false });
            session.original = edited.original;
          },
        });
      }
    }
    session.html = html;
    if (keep) session.original = md;
    showApp();
    setValue(md);
    alt?.inst.refresh?.();
    session.dirty = dirty;
    setMessage('');
    updatePreview();
    updateStatus();
    // A tool panel may hold unsaved edits made against the document that is
    // leaving: it starts again on the new one rather than write them into it.
    if (panel) reopenPanel();
    else updateTools();
    if (!alt) {
      output.scrollTop = 0;
      if (!focus || isTouch()) {
        // Focusing would bring up the on-screen keyboard over the result.
        output.setSelectionRange(0, 0);
      } else {
        output.focus();
        output.select();
      }
    }
    if (record) store.pushHistory({ title: titleOf(md), markdown: md, html });
    if (location.hash.startsWith('#share/')) history.replaceState(null, '', location.pathname);
  }

  function startBlank() {
    ++job;
    showDocument('', { record: false });
    output.focus();
  }

  function resume() {
    const saved = session.markdown || store.get('currentMarkdown', '');
    if (!saved.trim()) return false;
    const same = saved === session.markdown;
    showDocument(saved, { html: same ? session.html : '', dirty: same ? session.dirty : false, record: false, keep: false });
    if (!session.original) session.original = saved;
    if (!alt && !isTouch()) output.setSelectionRange(0, 0);
    return true;
  }

  // ══════════════════════════ Conversion ══════════════════════════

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
      if (mine === job) {
        setMessage('');
        showWarning('Could not load the converter - check your connection and paste again.');
      }
      return;
    }
    if (mine !== job) return;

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

  // Plain text that is really HTML source: offer to convert it rather than guess.
  const looksLikeHtmlSource = text =>
    /^\s*(<!doctype html|<html[\s>]|<(?:div|p|table|ul|ol|h[1-6]|section|article|body|span)[\s>])/i.test(text) &&
    /<\/[a-z][a-z0-9]*>\s*$/i.test(text.trim());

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
    if (looksLikeHtmlSource(md)) {
      toast('This looks like HTML source.', 'default', 9000, {
        label: 'Convert to Markdown',
        onClick: () => processHtml(md, { fallbackText: md }),
      });
    }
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
    if (!session.active || !getText()) return;
    if (!session.html) {
      toast(`${label} applies from the next paste - this document has no rich source to convert again.`, 'default', 4500);
      return;
    }
    ensureConverter().then(() => {
      if (!session.html) return;
      let md;
      try { md = convertHtml(session.html); } catch (err) { console.error('[paste] conversion failed:', err); return; }
      if (md === getText()) return;
      if (session.dirty) {
        const edited = getText();
        const original = session.original;
        replaceText(md);
        session.dirty = false;
        session.original = md;
        toast('Converted again from the pasted source - your edits were replaced.', 'warn', 8000, {
          label: 'Undo',
          onClick: () => { replaceText(edited); session.dirty = true; session.original = original; },
        });
      } else {
        setValue(md);
        session.original = md;
        updatePreview();
        updateStatus();
        updateTools();
      }
    }).catch(() => toast('Could not load the converter - check your connection.', 'error'));
  }

  // ══════════════════════════ Preview, status, tool strip ══════════════════════════

  function previewNote(text) {
    const note = document.createElement('p');
    note.className = 'preview-note';
    note.textContent = text;
    previewEl.replaceChildren(note);
  }

  function updatePreview() {
    const md = getText();
    if (md.length > PREVIEW_CHAR_LIMIT) {
      previewNote(`Preview paused - the document is very large (${Math.round(md.length / 1000)}K characters).`);
      return;
    }
    ensurePreview().then(() => {
      if (md === getText()) renderPreview(previewEl, md, $('preview-scroller'));
    }).catch(() => previewNote('Preview unavailable - the renderer could not be loaded.'));
  }
  const schedulePreview = debounce(updatePreview, 250);

  function updateStatus() {
    const { words, chars, lines } = wordCount(getText());
    $('status-words').textContent = `${words.toLocaleString()} ${words === 1 ? 'word' : 'words'}`;
    $('status-chars').textContent = `${chars.toLocaleString()} ${chars === 1 ? 'character' : 'characters'}`;
    $('status-lines').textContent = `${lines.toLocaleString()} ${lines === 1 ? 'line' : 'lines'}`;
  }
  const scheduleStatus = debounce(updateStatus, 250);

  /** The strip says what the document holds, and the open panel follows the text. */
  function updateTools() {
    const text = getText();
    const counts = text.length > ANALYSIS_CHAR_LIMIT ? {} : {
      outline: extractHeadings(text).length,
      links: extractLinks(text).length,
      table: findPipeTables(text).length,
      frontmatter: frontMatterLength(text) ? '•' : 0,
      format: lintMarkdown(text).length,
    };
    document.querySelectorAll('#tool-tabs [data-count]').forEach(el => {
      const n = counts[el.dataset.count];
      el.textContent = n ? String(n) : '';
    });
    try { panel?.api.update?.(text); } catch (err) { console.error('[panel] update failed:', err); }
  }
  const scheduleTools = debounce(updateTools, 300);

  function applyZoom(value) {
    zoom = Math.min(200, Math.max(50, Math.round(value / 10) * 10));
    store.set('previewZoom', zoom);
    previewEl.style.fontSize = (16 * zoom / 100) + 'px';
    $('preview-zoom-label').textContent = zoom + '%';
    $('btn-zoom-out').disabled = zoom <= 50;
    $('btn-zoom-in').disabled = zoom >= 200;
  }

  // ── Editor | Preview: side by side, or one of them expanded ──
  const narrow = window.matchMedia('(max-width: 768px)');

  function setView(mode) {
    view = mode;
    store.set('view', mode);
    // A narrow screen has room for one pane: there, "split" shows the editor.
    const shown = mode === 'split' && narrow.matches ? 'editor' : mode;
    panes.classList.remove('view-split', 'view-editor', 'view-preview');
    panes.classList.add('view-' + shown);
    document.querySelectorAll('[data-expand]').forEach(btn => {
      const pane = btn.dataset.expand;
      const name = pane === 'editor' ? 'Markdown editor' : 'preview';
      const other = pane === 'editor' ? 'preview' : 'Markdown';
      const expanded = shown === pane;
      const label = narrow.matches ? `Show the ${other}` : expanded ? 'Show editor and preview side by side' : `Expand the ${name}`;
      btn.setAttribute('aria-label', label);
      btn.title = label;
      btn.querySelector('use').setAttribute('href', narrow.matches ? '#icon-swap' : expanded ? '#icon-columns' : '#icon-expand');
    });
    if (shown !== 'preview') alt?.inst.refresh?.();
  }

  document.querySelectorAll('[data-expand]').forEach(btn => {
    btn.addEventListener('click', () => {
      const pane = btn.dataset.expand;
      const other = pane === 'editor' ? 'preview' : 'editor';
      if (narrow.matches) setView(other);
      else setView(view === pane ? 'split' : pane);
    });
  });
  narrow.addEventListener('change', () => setView(view));

  // ── Resizing: editor | preview, and the tool panel ──
  function dragHandle(handle, onMove, onDone) {
    handle.addEventListener('pointerdown', e => {
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      e.preventDefault();
      handle.classList.add('dragging');
      handle.setPointerCapture?.(e.pointerId);
      document.body.classList.add('is-resizing');
      const move = ev => onMove(ev);
      const up = () => {
        handle.removeEventListener('pointermove', move);
        handle.removeEventListener('pointerup', up);
        handle.removeEventListener('pointercancel', up);
        handle.classList.remove('dragging');
        document.body.classList.remove('is-resizing');
        onDone();
      };
      handle.addEventListener('pointermove', move);
      handle.addEventListener('pointerup', up);
      handle.addEventListener('pointercancel', up);
    });
  }

  const editorPane = panes.querySelector('.pane-editor');
  let paneSplit = Number(store.get('paneSplit')) || 50;
  function applyPaneSplit(pct) {
    paneSplit = Math.max(15, Math.min(85, pct));
    editorPane.style.flex = `0 0 ${paneSplit}%`;
  }
  dragHandle($('pane-handle'), e => {
    const rect = panes.getBoundingClientRect();
    if (rect.width) applyPaneSplit(((e.clientX - rect.left) / rect.width) * 100);
  }, () => store.set('paneSplit', +paneSplit.toFixed(2)));
  $('pane-handle').addEventListener('keydown', e => {
    const step = { ArrowLeft: -5, ArrowRight: 5 }[e.key];
    if (!step && e.key !== 'Home' && e.key !== 'End') return;
    e.preventDefault();
    applyPaneSplit(e.key === 'Home' ? 15 : e.key === 'End' ? 85 : paneSplit + step);
    store.set('paneSplit', +paneSplit.toFixed(2));
  });

  let drawerHeight = Number(store.get('drawerHeight')) || 0;
  function applyDrawerHeight(px) {
    const room = $('document').getBoundingClientRect().height;
    const max = Math.max(160, room - 180);
    drawerHeight = Math.max(140, Math.min(max, px || Math.round(room * 0.42)));
    drawer.style.flexBasis = drawerHeight + 'px';
  }
  dragHandle($('drawer-handle'), e => {
    const bottom = drawer.getBoundingClientRect().bottom;
    applyDrawerHeight(bottom - e.clientY);
  }, () => store.set('drawerHeight', drawerHeight));
  $('drawer-handle').addEventListener('keydown', e => {
    const step = { ArrowUp: 40, ArrowDown: -40 }[e.key];
    if (!step) return;
    e.preventDefault();
    applyDrawerHeight(drawerHeight + step);
    store.set('drawerHeight', drawerHeight);
  });
  window.addEventListener('resize', () => { if (panel) applyDrawerHeight(drawerHeight); });

  // ══════════════════════════ Tool panels ══════════════════════════

  /** What a panel may do: read the document, change it (undoably), point at places in it. */
  const panelContext = signal => ({
    signal,
    text: getText,
    replaceAll: md => { replaceText(md); session.dirty = true; },
    replaceRange: (text, start, end) => { replaceText(text, start, end); session.dirty = true; },
    selection: getSelection,
    select,
    selectLine,
    /** The `nth` heading of this level and text - the preview may hold headings the outline leaves out. */
    scrollPreviewToHeading({ level, text, nth }) {
      const same = Array.from(previewEl.querySelectorAll('h' + level))
        .filter(h => !h.closest('blockquote, li') && h.textContent.trim() === text);
      (same[nth] ?? same[0])?.scrollIntoView({ block: 'start', behavior: 'smooth' });
    },
    convert: async html => { await ensureConverter(); return convertHtml(html); },
    flavor: () => flavor,
    session,
    store,
    toast,
    async copy(text, done = 'Copied') {
      toast((await copyText(text)) ? done : 'Copying was blocked by the browser', 'default');
    },
  });

  function markTabs(id) {
    document.querySelectorAll('#tool-tabs .tool-tab').forEach(tab => {
      const on = tab.dataset.panel === id;
      tab.setAttribute('aria-selected', String(on));
      tab.tabIndex = on || (!id && tab === tab.parentElement.firstElementChild) ? 0 : -1;
    });
  }

  function closePanel() {
    ++panelJob;
    if (panel) {
      panel.ctrl.abort();
      try { panel.api.destroy?.(); } catch { /* already gone */ }
      panel = null;
    }
    drawerBody.replaceChildren();
    drawer.hidden = true;
    $('drawer-handle').hidden = true;
    $('drawer-close').hidden = true;
    markTabs(null);
  }

  function reopenPanel() {
    const id = panel.id;
    panel.ctrl.abort();
    try { panel.api.destroy?.(); } catch { /* already gone */ }
    panel = null;
    updateTools();
    openPanel(id);
  }

  async function openPanel(id) {
    if (!PANELS[id]) return;
    if (panel?.id === id) return;
    if (!session.active) { if (!resume()) startBlank(); }
    const mine = ++panelJob;
    if (panel) {
      panel.ctrl.abort();
      try { panel.api.destroy?.(); } catch { /* already gone */ }
      panel = null;
    }
    drawer.hidden = false;
    $('drawer-handle').hidden = false;
    $('drawer-close').hidden = false;
    applyDrawerHeight(drawerHeight);
    markTabs(id);
    drawerBody.replaceChildren(Object.assign(document.createElement('p'), { className: 'panel-note', textContent: 'Loading…' }));
    try {
      const mod = await PANELS[id]();
      if (mine !== panelJob) return;
      const ctrl = new AbortController();
      drawerBody.replaceChildren();
      drawerBody.dataset.panel = id;
      const api = mod.default.mount(drawerBody, panelContext(ctrl.signal)) || {};
      panel = { id, api, ctrl };
      api.update?.(getText());
    } catch (err) {
      if (mine !== panelJob) return;
      console.error('[panel] failed to open:', err);
      drawerBody.replaceChildren(Object.assign(document.createElement('p'), {
        className: 'panel-note', textContent: 'This tool could not be loaded - check your connection and try again.',
      }));
    }
  }

  $('tool-tabs').addEventListener('click', e => {
    const tab = e.target.closest('.tool-tab');
    if (!tab) return;
    if (panel?.id === tab.dataset.panel) closePanel();
    else openPanel(tab.dataset.panel);
  });
  // Arrow keys move between the tabs, as in any tab list.
  $('tool-tabs').addEventListener('keydown', e => {
    const step = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
    if (!step) return;
    const tabs = Array.from(document.querySelectorAll('#tool-tabs .tool-tab'));
    const next = tabs[(tabs.indexOf(document.activeElement) + step + tabs.length) % tabs.length];
    next?.focus();
    e.preventDefault();
  });
  $('drawer-close').addEventListener('click', closePanel);

  // ══════════════════════════ Options: flavor, punctuation, editor ══════════════════════════

  const optionsPopover = $('options-popover');

  function radioList(host, name, items, current, onPick) {
    host.replaceChildren(...items.map(item => {
      const label = document.createElement('label');
      label.className = 'option-radio';
      const input = Object.assign(document.createElement('input'), { type: 'radio', name, value: item.id, checked: item.id === current });
      input.addEventListener('change', () => onPick(item.id));
      const text = document.createElement('span');
      text.textContent = item.label;
      if (item.hint) text.append(Object.assign(document.createElement('small'), { textContent: item.hint }));
      label.append(input, text);
      return label;
    }));
  }

  function updateOptionsLabel() {
    $('options-label').textContent = FLAVORS.find(f => f.id === flavor)?.label ?? 'Markdown';
  }

  function setOptionsOpen(open) {
    optionsPopover.hidden = !open;
    $('btn-options').setAttribute('aria-expanded', String(open));
    if (open) optionsPopover.querySelector('input:checked, input')?.focus();
  }

  $('btn-options').addEventListener('click', () => setOptionsOpen(optionsPopover.hidden));
  document.addEventListener('pointerdown', e => {
    if (!optionsPopover.hidden && !optionsPopover.contains(e.target) && !$('btn-options').contains(e.target)) setOptionsOpen(false);
  });

  radioList($('flavor-options'), 'flavor', FLAVORS, flavor, id => {
    flavor = id;
    store.set('flavor', flavor);
    updateOptionsLabel();
    reconvert('The flavor');
  });

  $('opt-ascii').addEventListener('change', e => {
    store.set('pasteOptions', { ...store.get('pasteOptions', {}), smartTypo: e.target.checked });
    reconvert('ASCII punctuation');
  });

  // ── The editor itself: the plain textarea, or a richer one in its place ──
  function onAltChange() {
    if (applying) return;
    session.dirty = true;
    afterChange();
  }

  function destroyAlt() {
    if (!alt) return;
    try { alt.inst.destroy(); } catch { /* already gone */ }
    alt = null;
    editorHost.replaceChildren();
  }

  async function setEditor(kind, { persist = true } = {}) {
    const choice = EDITORS.find(e => e.id === kind) ?? EDITORS[0];
    if (persist) store.set('editor', choice.id);
    // Counted before the early return: choosing the current editor again must
    // still call off a different one that is on its way.
    const mine = ++editorJob;
    if (choice.id === editorKind) return;
    // The text is read from the editor that is leaving, at the moment it leaves:
    // while another editor is in use the textarea's own value is out of date.
    const usePlain = () => {
      const value = getText();
      destroyAlt();
      editorKind = 'plain';
      editorHost.hidden = true;
      output.hidden = false;
      output.value = value;
      afterChange();
    };
    if (choice.id === 'plain') { usePlain(); return; }
    try {
      const adapter = (await choice.load()).default;
      await adapter.load();
      if (mine !== editorJob) return;
      const value = getText();
      destroyAlt();
      output.value = value;
      output.hidden = true;
      editorHost.hidden = false;
      const inst = await adapter.mount(editorHost, value, onAltChange);
      if (mine !== editorJob) { inst.destroy(); return; }
      alt = { kind: choice.id, inst };
      editorKind = choice.id;
      // An editor may normalise the text it is given (a WYSIWYG one does):
      // the preview, the counts and any open panel must see what it now holds.
      afterChange();
    } catch (err) {
      if (mine !== editorJob) return;
      console.error('[editor] failed to load:', err);
      usePlain();
      store.set('editor', 'plain');
      $('editor-options').querySelector('input[value="plain"]').checked = true;
      toast(`${choice.label} could not be loaded - using the plain editor.`, 'error', 4000);
    }
  }

  // The chosen editor loads when a document is first shown, not on the start screen.
  function applyEditorChoice() {
    const saved = store.get('editor', 'plain');
    if (saved !== editorKind) setEditor(saved, { persist: false });
  }

  radioList($('editor-options'), 'editor', EDITORS, EDITORS.some(e => e.id === store.get('editor')) ? store.get('editor') : 'plain', id => setEditor(id));

  // ══════════════════════════ History ══════════════════════════

  function setHistoryOpen(open) {
    historyOpen = open;
    $('history-panel').classList.toggle('open', open);
    $('btn-history').setAttribute('aria-expanded', String(open));
    if (open) renderHistory();
  }

  function renderHistory() {
    const list = $('history-list');
    const entries = store.getHistory();
    if (!entries.length) {
      const empty = document.createElement('p');
      empty.className = 'history-empty';
      empty.textContent = store.get('historyEnabled', true) ? 'Nothing pasted yet' : 'History is off';
      list.replaceChildren(empty);
      return;
    }
    // Titles come from pasted content: built with textContent, never as HTML.
    list.replaceChildren(...entries.map(h => {
      const item = document.createElement('button');
      item.type = 'button';
      item.className = 'history-item';
      const title = document.createElement('span');
      title.className = 'history-item-title';
      title.textContent = h.title || 'Untitled';
      const meta = document.createElement('span');
      meta.className = 'history-item-meta';
      meta.textContent = `${relTime(h.ts)}, ${h.markdown.length.toLocaleString()} characters`;
      item.append(title, meta);
      item.addEventListener('click', () => {
        setHistoryOpen(false);
        if (h.html) processHtml(h.html, { fallbackText: h.markdown, record: false });
        else processText(h.markdown, { record: false });
      });
      return item;
    }));
  }

  // ══════════════════════════ Paste ══════════════════════════
  // Anywhere on the page. Inside the editor, rich text is converted and
  // lands at the caret; plain text is left to the browser. Capture phase:
  // CodeMirror (EasyMDE) would otherwise paste the plain text before we see it.
  document.addEventListener('paste', e => {
    const data = e.clipboardData;
    if (!data) return;
    const target = e.target instanceof Element ? e.target : null;
    const inEditor = target === output || (!!alt && !!target && editorHost.contains(target));
    // Other fields (a tool panel's inputs, a dialog) keep their own paste.
    if (!inEditor && target && !pasteArea.contains(target) &&
        target.closest('input, textarea, select, dialog, [contenteditable]:not([contenteditable="false"])')) return;

    const html = data.getData('text/html');
    const text = data.getData('text/plain');
    const codeLanguage = editorCodeLanguage(data);

    if (inEditor) {
      if (!html || codeLanguage !== null) return; // plain text or code: the editor pastes it
      const sel = getSelection();
      if (!sel) return; // a WYSIWYG editor takes rich text as it is
      const all = sel.start === 0 && sel.end === getText().length;
      e.preventDefault();
      e.stopPropagation();
      if (all) { processHtml(html, { fallbackText: text }); return; }
      const insert = insertion => {
        if (!insertion) { toast('Nothing to convert in what was pasted.', 'warn', 3500); return; }
        replaceText(insertion, sel.start, sel.end);
        // No longer the conversion of one source: it cannot be converted again.
        session.html = '';
        session.dirty = true;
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
  }, true);

  // The touch paste area is only a target: nothing may stay in it. Some
  // keyboards insert their clipboard without a paste event; take that too.
  pasteArea.addEventListener('input', () => {
    setTimeout(() => {
      const html = pasteArea.innerHTML;
      pasteArea.replaceChildren();
      pasteArea.blur();
      if (html.replace(/<br\s*\/?>/gi, '').trim()) processHtml(html);
    }, 0);
  });

  async function pasteFromClipboard() {
    const clip = navigator.clipboard;
    const how = isTouch() ? 'tap and hold the paste area, then choose Paste' : `press ${MOD}V`;
    try {
      if (clip?.read) {
        let html = '';
        let text = '';
        for (const item of await clip.read()) {
          if (!html && item.types.includes('text/html')) html = await (await item.getType('text/html')).text();
          if (!text && item.types.includes('text/plain')) text = await (await item.getType('text/plain')).text();
        }
        if (html) processHtml(html, { fallbackText: text });
        else if (text) processText(text);
        else showWarning('The clipboard holds no text - copy some first.');
      } else if (clip?.readText) {
        const text = await clip.readText();
        if (text) processText(text);
        else showWarning();
      } else {
        showWarning(`This browser does not let pages read the clipboard - ${how}.`);
      }
    } catch (err) {
      showWarning(err?.name === 'NotAllowedError'
        ? `Clipboard access was not allowed - ${how} instead.`
        : 'The clipboard could not be read - paste with the keyboard instead.');
    }
  }
  $('btn-clipboard').addEventListener('click', pasteFromClipboard);
  $('btn-resume').addEventListener('click', resume);
  $('btn-blank').addEventListener('click', startBlank);
  $('btn-landing-history').addEventListener('click', () => setHistoryOpen(true));

  // ── Drag & drop: files, or rich text dragged in from another window ──
  const workspace = $('workspace');
  let internalDrag = false;
  document.addEventListener('dragstart', () => { internalDrag = true; });
  document.addEventListener('dragend', () => { internalDrag = false; });
  const droppable = e => {
    if (internalDrag || !e.dataTransfer) return false;
    const types = Array.from(e.dataTransfer.types || []);
    return types.includes('Files') || types.includes('text/html');
  };
  workspace.addEventListener('dragover', e => {
    if (!droppable(e)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
    $('drag-overlay').classList.add('active');
  });
  workspace.addEventListener('dragleave', e => {
    if (!workspace.contains(e.relatedTarget)) $('drag-overlay').classList.remove('active');
  });
  workspace.addEventListener('drop', e => {
    $('drag-overlay').classList.remove('active');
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
      const content = decodeText(buffer);
      if (isHtml) processHtml(content);
      else processText(content);
    }).catch(() => toast('The file could not be read.', 'error'));
  });

  // ══════════════════════════ Editing & actions ══════════════════════════

  output.addEventListener('input', () => {
    if (!applying) session.dirty = true;
    afterChange();
  });

  previewEl.addEventListener('click', handlePreviewClick);

  $('btn-zoom-in').addEventListener('click', () => applyZoom(zoom + 10));
  $('btn-zoom-out').addEventListener('click', () => applyZoom(zoom - 10));

  async function copyOutput() {
    const text = getText();
    if (!text) return;
    const btn = $('btn-copy');
    const label = btn.querySelector('.btn-label');
    if (!(await copyText(text))) { toast('Copying was blocked - select the text and copy it yourself.', 'error', 4000); return; }
    btn.classList.add('btn-copied');
    label.textContent = 'Copied';
    clearTimeout(btn._timer);
    btn._timer = setTimeout(() => { btn.classList.remove('btn-copied'); label.textContent = 'Copy'; }, 1500);
  }
  $('btn-copy').addEventListener('click', copyOutput);

  function downloadOutput() {
    const text = getText();
    if (!text) return;
    const heading = extractHeadings(text)[0];
    const base = heading ? slugify(heading.text).replace(/-+/g, '-').replace(/^-|-$/g, '').slice(0, 60) : '';
    const name = (base || 'document') + '.md';
    downloadFile(name, text.endsWith('\n') ? text : text + '\n');
    toast(`Downloaded ${name}`);
  }
  $('btn-download').addEventListener('click', downloadOutput);

  $('btn-print').addEventListener('click', () => {
    if (!getText()) return;
    printMarkdown(getText()).catch(() => toast('Could not prepare the print view - check your connection.', 'error'));
  });

  $('btn-share').addEventListener('click', async () => {
    const text = getText();
    if (!text) return;
    const url = location.origin + location.pathname + await compressToURL(text);
    if (url.length > SHARE_URL_LIMIT) {
      toast('This document is too large for a link - download it and share the file.', 'warn', 5000);
      return;
    }
    if (!(await copyText(url))) { toast('The link could not be copied.', 'error'); return; }
    if (url.length > SHARE_URL_COMFORT) toast('Share link copied - it is long, and some apps may cut it short.', 'warn', 5000);
    else toast('Share link copied - the document travels inside the link itself.', 'default', 3500);
  });

  $('btn-clear').addEventListener('click', () => {
    const before = { markdown: getText(), html: session.html, original: session.original, dirty: session.dirty };
    ++job;
    session.html = '';
    session.original = '';
    setValue('');
    session.dirty = false;
    previewEl.replaceChildren();
    closePanel();
    showLanding();
    if (location.hash.startsWith('#share/')) history.replaceState(null, '', location.pathname);
    if (before.markdown.trim()) {
      toast('Cleared', 'default', 6000, {
        label: 'Undo',
        onClick: () => {
          showDocument(before.markdown, { html: before.html, dirty: before.dirty, record: false, keep: false });
          session.original = before.original;
        },
      });
    }
  });

  $('btn-history').addEventListener('click', () => setHistoryOpen(!historyOpen));
  $('btn-history-close').addEventListener('click', () => setHistoryOpen(false));
  $('btn-history-clear').addEventListener('click', () => { store.clearHistory(); renderHistory(); });
  $('opt-history').addEventListener('change', e => {
    store.set('historyEnabled', e.target.checked);
    renderHistory();
  });
  store.subscribe('history', () => {
    if (historyOpen) renderHistory();
    if (!session.active) $('btn-landing-history').hidden = store.getHistory().length === 0;
  });

  $('brand').addEventListener('click', e => { e.preventDefault(); showLanding(); });

  // ── Keyboard: ⌘ on a Mac, Ctrl elsewhere ──
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape') {
      if (!optionsPopover.hidden) { setOptionsOpen(false); $('btn-options').focus(); }
      else if (historyOpen) setHistoryOpen(false);
      else if (panel && !e.target.closest?.('dialog, input, textarea, select')) closePanel();
      return;
    }
    const mod = isMac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
    if (!mod || e.altKey || e.shiftKey || !session.active) return;
    const key = e.key.toLowerCase();
    if (key === 'enter') { e.preventDefault(); copyOutput(); }
    else if (key === 's') { e.preventDefault(); downloadOutput(); }
    else if (key === 'h' && !isMac) { e.preventDefault(); setHistoryOpen(!historyOpen); }
  });

  // The keys on the start screen go down with the real ones.
  const pressKeys = e => {
    const down = e.type === 'keydown';
    if (e.key === 'Control' || e.key === 'Meta') $('key-mod').classList.toggle('pressed', down);
    else if (e.key.toLowerCase?.() === 'v') document.querySelector('.key-hot').classList.toggle('pressed', down && (e.ctrlKey || e.metaKey));
  };
  document.addEventListener('keydown', pressKeys);
  document.addEventListener('keyup', pressKeys);
  window.addEventListener('blur', () => document.querySelectorAll('.key.pressed').forEach(k => k.classList.remove('pressed')));

  // ══════════════════════════ Start ══════════════════════════

  $('btn-history').title = `History${isMac ? '' : ' (Ctrl+H)'}`;
  $('btn-download').title = `Download as a .md file (${MOD}S)`;
  $('btn-copy').title = `Copy the Markdown (${MOD}Enter)`;
  $('opt-ascii').checked = !!store.get('pasteOptions', {}).smartTypo;
  $('opt-history').checked = !!store.get('historyEnabled', true);
  updateOptionsLabel();
  applyPaneSplit(paneSplit);
  applyZoom(zoom);
  setView(view);
  markTabs(null);

  function route() {
    const hash = location.hash.replace(/^#/, '');
    if (hash.startsWith('share/')) {
      // A shared document arrives in the link. It is untrusted: it is shown
      // as text and its preview is sanitized like any other.
      showLanding();
      setMessage('Opening shared document…');
      decompressFromURL(location.hash).then(md => {
        if (md.trim()) showDocument(md, { record: false });
        else { setMessage(''); showWarning('That share link is empty.'); }
      }).catch(err => {
        setMessage('');
        showWarning(err instanceof RangeError
          ? 'That shared document is too large to open.'
          : 'That share link is damaged or incomplete.');
      });
      return true;
    }
    if (Object.hasOwn(LEGACY_ROUTES, hash)) {
      history.replaceState(null, '', location.pathname);
      const target = LEGACY_ROUTES[hash];
      if (target === 'about') openAbout();
      else {
        if (!session.active && !resume()) startBlank();
        if (target) openPanel(target);
      }
      return true;
    }
    return false;
  }

  window.addEventListener('hashchange', route);
  if (!route()) showLanding();
}
