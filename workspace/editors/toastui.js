// Toast UI Editor in place of the plain textarea: edit the formatted text
// (WYSIWYG) or the Markdown, with its own switch between the two.
// The editor is bundled into vendor/toastui-editor.js by `npm run vendor`
// (it has no single-file browser build), so nothing is fetched from a CDN.
import { load } from '../../shared/deps.js';

export default {
  async load() {
    // The dark sheet is scoped to .toastui-editor-dark, so loading it is harmless in light mode.
    const [, , bundle] = await load('toastuiCss', 'toastuiCssDark', 'toastui');
    if (!bundle?.Editor) throw new Error('Toast UI Editor bundle is missing its Editor export');
  },

  mount(host, value, onChange) {
    host.replaceChildren();
    const el = document.createElement('div');
    el.style.height = '100%';
    host.appendChild(el);

    let silent = false; // setMarkdown fires "change" too
    const editor = new window.toastui.Editor({
      el,
      initialEditType: 'wysiwyg',
      previewStyle: 'tab',
      height: '100%',
      initialValue: value || '',
      usageStatistics: false, // no analytics ping
      frontMatter: true,      // keep a YAML block as it is instead of reading it as Markdown
      hideModeSwitch: false,
      theme: document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light',
    });
    editor.on('change', () => { if (!silent) onChange(); });

    // No getSelection / replaceRange: positions in formatted text do not map
    // to offsets in the Markdown, so tools replace the whole document here,
    // and rich text pasted into the editor is left to the editor.
    return {
      getValue: () => editor.getMarkdown(),
      setValue(md) {
        silent = true;
        try { editor.setMarkdown(md || '', false); } finally { silent = false; }
      },
      destroy() {
        try { editor.off('change'); } catch { /* already gone */ }
        try { editor.destroy(); } catch { /* already gone */ }
      },
    };
  },
};
