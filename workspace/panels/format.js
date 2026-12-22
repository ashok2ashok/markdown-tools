// Format: tidy the Markdown (what will change is shown first) and style hints.
import { formatMarkdown, lintMarkdown, diffLines, FORMAT_DEFAULTS } from '../../shared/utils.js';
import { renderDiff, diffStats } from './diff-view.js';

const OPTIONS = [
  ['normalize',    'Space around headings'],
  ['blanks',       'Collapse blank lines'],
  ['trailing',     'Trim trailing spaces'],
  ['listMarkers',  'Use - for bullets'],
  ['ascii',        'ASCII quotes and dashes'],
  ['finalNewline', 'End with a newline'],
];

export default {
  mount(host, ctx) {
    const { signal, store } = ctx;
    const saved = { ...FORMAT_DEFAULTS, ...store.get('formatOptions', {}) };

    host.innerHTML = `
<div class="panel">
  <div class="panel-bar">
    ${OPTIONS.map(([id, label]) => `<label class="check"><input type="checkbox" data-opt="${id}"${saved[id] ? ' checked' : ''}> ${label}</label>`).join('')}
    <span class="spacer"></span>
    <span class="bar-hint" id="fmt-summary" role="status"></span>
    <button class="btn btn-sm btn-primary" type="button" id="fmt-apply">Format document</button>
  </div>
  <div class="panel-split panel-fill">
    <div class="panel-side panel-side-wide">
      <div class="hint-list" id="fmt-hints"></div>
    </div>
    <div class="panel-main panel-scroll" id="fmt-diff"></div>
  </div>
</div>`;
    const q = sel => host.querySelector(sel);
    let text = '';
    let formatted = '';

    const options = () => Object.fromEntries(OPTIONS.map(([id]) => [id, q(`[data-opt="${id}"]`).checked]));

    function render() {
      formatted = formatMarkdown(text, options());
      const diff = diffLines(text, formatted);
      const { added, removed } = diffStats(diff.ops);
      const changed = Math.max(added, removed);
      q('#fmt-apply').disabled = formatted === text;
      q('#fmt-summary').textContent = formatted === text ? 'Already tidy' : `${changed} ${changed === 1 ? 'line' : 'lines'} will change`;
      if (formatted === text) q('#fmt-diff').innerHTML = '<p class="panel-note">Nothing to change with these options.</p>';
      else renderDiff(q('#fmt-diff'), diff, 'unified');

      const hints = lintMarkdown(text);
      const list = q('#fmt-hints');
      if (!hints.length) {
        list.replaceChildren(Object.assign(document.createElement('p'), { className: 'panel-note', textContent: text.trim() ? 'No style hints.' : 'Nothing to check yet.' }));
        return;
      }
      // Hint text can quote the document: set as text, never as HTML.
      list.replaceChildren(...hints.map(h => {
        const item = document.createElement('button');
        item.type = 'button';
        item.className = 'hint-item';
        const where = Object.assign(document.createElement('span'), { className: 'hint-line', textContent: `Line ${h.line}` });
        item.append(where, document.createTextNode(h.msg));
        item.addEventListener('click', () => ctx.selectLine(h.line - 1), { signal });
        return item;
      }));
    }

    host.querySelectorAll('[data-opt]').forEach(box => box.addEventListener('change', () => {
      store.set('formatOptions', options());
      render();
    }, { signal }));

    q('#fmt-apply').addEventListener('click', () => {
      // From the text as it is this instant, not as of the last refresh.
      const now = ctx.text();
      const result = formatMarkdown(now, options());
      if (result === now) return;
      ctx.replaceAll(result);
      ctx.toast('Formatted - undo with ' + (/Mac|iPhone|iPad/.test(navigator.platform) ? '⌘Z' : 'Ctrl+Z'));
    }, { signal });

    return {
      update(next) { text = next; render(); },
    };
  },
};
