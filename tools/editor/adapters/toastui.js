// Toast UI Editor adapter - true MD/WYSIWYG split with toggle.
// The editor is bundled into vendor/toastui-editor.js by `npm run vendor`
// (it has no single-file browser build), so nothing is fetched from a CDN.
import { load } from '../../../shared/deps.js';

export default {
  id: 'toastui',
  label: 'Toast UI (WYSIWYG)',
  size: '~570 KB',

  async load() {
    // The dark sheet is scoped to .toastui-editor-dark, so loading it is harmless in light mode.
    const [, , bundle] = await load('toastuiCss', 'toastuiCssDark', 'toastui');
    if (!bundle?.Editor) throw new Error('Toast UI Editor bundle is missing its Editor export');
  },

  async mount(container, initialMd, onChange) {
    container.innerHTML = '';
    const host = document.createElement('div');
    host.style.height = '100%';
    container.appendChild(host);

    const isDark = document.documentElement.getAttribute('data-theme') === 'dark';
    const editor = new window.toastui.Editor({
      el: host,
      initialEditType: 'wysiwyg',
      previewStyle: 'tab',
      height: '100%',
      initialValue: initialMd || '',
      usageStatistics: false, // no analytics ping
      hideModeSwitch: false,
      theme: isDark ? 'dark' : 'light',
    });
    editor.on('change', () => onChange(editor.getMarkdown()));
    return { editor };
  },

  getValue(inst) { return inst?.editor ? inst.editor.getMarkdown() : ''; },
  setValue(inst, md) { inst?.editor?.setMarkdown(md || '', false); },
  destroy(inst) {
    if (!inst?.editor) return;
    try { inst.editor.off('change'); } catch {}
    try { inst.editor.destroy(); } catch {}
  },
};
