// EasyMDE in place of the plain textarea: a toolbar and syntax colours.
// Its own preview and side-by-side buttons are left out - the preview pane
// next to it does that job.
import { load, loadPreviewDeps } from '../../shared/deps.js';
import { sanitizeHtml } from '../../shared/markdown.js';

export default {
  async load() {
    // Font Awesome supplies the toolbar glyphs. All of it is self-hosted under vendor/.
    await Promise.all([load('fontAwesome', 'easymde', 'easymdeCss'), loadPreviewDeps()]);
  },

  mount(host, value, onChange) {
    host.replaceChildren();
    const ta = document.createElement('textarea');
    host.appendChild(ta);
    const editor = new window.EasyMDE({
      element: ta,
      initialValue: value || '',
      autofocus: false,
      spellChecker: false,            // would fetch dictionaries from a CDN
      autoDownloadFontAwesome: false, // self-hosted under vendor/
      status: false,                  // the app's own status line counts words
      // Should EasyMDE ever render HTML itself, sanitize it like every other preview.
      renderingConfig: { sanitizerFunction: sanitizeHtml },
      toolbar: [
        'bold', 'italic', 'strikethrough', 'heading', '|',
        'code', 'quote', 'unordered-list', 'ordered-list', '|',
        'link', 'image', 'table', 'horizontal-rule', '|', 'undo', 'redo',
      ],
    });
    const cm = editor.codemirror;
    cm.on('change', (_cm, change) => { if (change.origin !== 'setValue') onChange(); });

    return {
      getValue: () => editor.value(),
      setValue: md => editor.value(md || ''),
      getSelection: () => ({ start: cm.indexFromPos(cm.getCursor('from')), end: cm.indexFromPos(cm.getCursor('to')) }),
      // Through CodeMirror, so that its own undo brings the old text back.
      replaceRange(text, start, end) {
        cm.replaceRange(text, cm.posFromIndex(start), cm.posFromIndex(end));
        return true;
      },
      select(start, end) {
        cm.focus();
        cm.setSelection(cm.posFromIndex(start), cm.posFromIndex(end));
        cm.scrollIntoView({ from: cm.posFromIndex(start), to: cm.posFromIndex(end) }, 80);
      },
      // CodeMirror measures itself when shown: after its pane was hidden it
      // must be told to look again, or it paints nothing (or the old text).
      refresh: () => cm.refresh(),
      destroy() {
        try { editor.toTextArea(); } catch { /* already detached */ }
        editor.cleanup?.();
      },
    };
  },
};
