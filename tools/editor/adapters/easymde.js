// EasyMDE adapter - lightweight MD editor with toolbar + side preview
import { load, loadPreviewDeps } from '../../../shared/deps.js';
import { sanitizeHtml } from '../../../shared/markdown.js';

export default {
  id: 'easymde',
  label: 'EasyMDE',
  size: '~320 KB',

  async load() {
    // All assets self-hosted under vendor/. Font Awesome first so EasyMDE
    // toolbar glyphs have their classes/glyphs available immediately.
    // githubCss styles `.markdown-body` preview class.
    await Promise.all([load('fontAwesome', 'easymde', 'easymdeCss'), loadPreviewDeps()]);
  },

  async mount(container, initialMd, onChange) {
    container.innerHTML = '';
    const ta = document.createElement('textarea');
    container.appendChild(ta);
    const editor = new window.EasyMDE({
      element: ta,
      initialValue: initialMd || '',
      autofocus: false,
      spellChecker: false,          // would fetch dictionaries from a CDN
      autoDownloadFontAwesome: false, // self-hosted under vendor/
      // EasyMDE's own preview renders raw HTML: sanitize it like every other preview.
      renderingConfig: { sanitizerFunction: sanitizeHtml },
      status: ['lines', 'words', 'cursor'],
      toolbar: [
        'bold', 'italic', 'strikethrough', 'heading', '|',
        'code', 'quote', 'unordered-list', 'ordered-list', '|',
        'link', 'image', 'table', 'horizontal-rule', '|',
        'preview', 'side-by-side', 'fullscreen',
      ],
      previewClass: ['editor-preview', 'markdown-body'],
    });
    editor.codemirror.on('change', () => onChange(editor.value()));
    return { editor };
  },

  getValue(inst) { return inst.editor.value(); },
  setValue(inst, md) { inst.editor.value(md || ''); },
  destroy(inst) {
    try { inst.editor.toTextArea(); } catch {}
    inst.editor.cleanup?.();
  },
};
