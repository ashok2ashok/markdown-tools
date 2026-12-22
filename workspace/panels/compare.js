// Compare: what differs between the document and another version of it -
// the paste as it was converted, an earlier paste, or any text.
import { diffLines, downloadFile, relTime, debounce } from '../../shared/utils.js';
import { renderDiff, diffStats, toPatch } from './diff-view.js';

export default {
  mount(host, ctx) {
    const { signal, store, session } = ctx;
    host.innerHTML = `
<div class="panel">
  <div class="panel-bar">
    <label class="field-inline">Compare with
      <select class="select" id="cmp-source"></select>
    </label>
    <div class="seg" role="group" aria-label="Layout">
      <button class="seg-btn active" type="button" data-mode="split" aria-pressed="true">Side by side</button>
      <button class="seg-btn" type="button" data-mode="unified" aria-pressed="false">Inline</button>
    </div>
    <span class="bar-hint" id="cmp-stats" role="status"></span>
    <span class="spacer"></span>
    <button class="btn btn-sm" type="button" id="cmp-download">Download .patch</button>
    <button class="btn btn-sm btn-primary" type="button" id="cmp-copy">Copy patch</button>
  </div>
  <div class="panel-split panel-fill">
    <div class="panel-side panel-side-wide" id="cmp-other-wrap" hidden>
      <textarea class="code-editor code-sm" id="cmp-other" spellcheck="false" aria-label="Text to compare with" placeholder="Paste the other version here…"></textarea>
    </div>
    <div class="panel-main panel-scroll" id="cmp-diff"></div>
  </div>
</div>`;
    const q = sel => host.querySelector(sel);
    let mode = store.get('diffMode') === 'unified' ? 'unified' : 'split';
    let text = '';
    let diff = null;
    let otherLabel = 'original';

    function fillSources() {
      const select = q('#cmp-source');
      const keep = select.value;
      const options = [];
      if (session.original && session.original !== text) options.push(['original', 'How it was pasted']);
      store.getHistory().slice(0, 15).forEach((h, i) => {
        if (h.markdown !== text) options.push([`history:${i}`, `Earlier: ${h.title || 'Untitled'} (${relTime(h.ts)})`]);
      });
      options.push(['custom', 'Other text…']);
      select.replaceChildren(...options.map(([value, label]) => Object.assign(document.createElement('option'), { value, textContent: label })));
      select.value = options.some(([v]) => v === keep) ? keep : options[0][0];
    }

    function other() {
      const source = q('#cmp-source').value;
      q('#cmp-other-wrap').hidden = source !== 'custom';
      if (source === 'original') { otherLabel = 'as pasted'; return session.original; }
      if (source.startsWith('history:')) {
        const entry = store.getHistory()[+source.slice(8)];
        otherLabel = 'earlier paste';
        return entry?.markdown ?? '';
      }
      otherLabel = 'other';
      return q('#cmp-other').value;
    }

    function render() {
      const base = other();
      const custom = q('#cmp-source').value === 'custom';
      if (custom && !base) {
        diff = null;
        q('#cmp-diff').innerHTML = '<p class="panel-note">Paste the other version on the left to see what differs.</p>';
        q('#cmp-stats').textContent = '';
      } else {
        diff = diffLines(base, text);
        const { added, removed } = diffStats(diff.ops);
        q('#cmp-stats').textContent = added || removed ? `${added} added, ${removed} removed` : '';
        renderDiff(q('#cmp-diff'), diff, mode);
      }
      const none = !diff || !diff.ops.some(op => op.type !== 'eq');
      q('#cmp-copy').disabled = q('#cmp-download').disabled = none;
      host.querySelectorAll('[data-mode]').forEach(b => {
        b.classList.toggle('active', b.dataset.mode === mode);
        b.setAttribute('aria-pressed', String(b.dataset.mode === mode));
      });
    }

    q('#cmp-source').addEventListener('change', render, { signal });
    const renderSoon = debounce(render, 250);
    signal.addEventListener('abort', () => renderSoon.cancel());
    q('#cmp-other').addEventListener('input', renderSoon, { signal });
    host.querySelectorAll('[data-mode]').forEach(btn => btn.addEventListener('click', () => {
      mode = btn.dataset.mode;
      store.set('diffMode', mode);
      render();
    }, { signal }));

    q('#cmp-copy').addEventListener('click', () => { if (diff) ctx.copy(toPatch(diff, otherLabel, 'document'), 'Patch copied'); }, { signal });
    q('#cmp-download').addEventListener('click', () => { if (diff) downloadFile('changes.patch', toPatch(diff, otherLabel, 'document'), 'text/x-diff;charset=utf-8'); }, { signal });

    return {
      update(next) { text = next; fillSources(); render(); },
    };
  },
};
