// Outline: the document's headings, to jump by - and the table of contents
// they make, to insert or keep up to date.
import { extractHeadings, buildToc, mapLines } from '../../shared/utils.js';

/**
 * Where the table of contents sits: `{ start, end }` character offsets of
 * the `<!-- toc -->` … `<!-- /toc -->` block (or of a lone opening marker).
 * Markers inside code blocks are examples, not the real thing.
 */
function findTocBlock(md) {
  let offset = 0;
  let open = null;
  let found = null;
  mapLines(md, (line, inCode) => {
    const start = offset;
    offset += line.length + 1;
    if (inCode || found) return;
    const at = line.indexOf('<!-- toc -->');
    if (open === null && at >= 0) open = start + at;
    const close = line.indexOf('<!-- /toc -->');
    if (open !== null && close >= 0 && start + close > open) found = { start: open, end: start + close + '<!-- /toc -->'.length };
  });
  return found ?? (open === null ? null : { start: open, end: open + '<!-- toc -->'.length });
}

export default {
  mount(host, ctx) {
    const { signal, store } = ctx;
    const saved = { minDepth: 1, maxDepth: 6, links: true, numbered: false, indent: 'spaces', ...store.get('tocOptions', {}) };

    host.innerHTML = `
<div class="panel panel-split">
  <div class="panel-side">
    <div class="outline-list" id="ol-list" role="list"></div>
  </div>
  <div class="panel-main">
    <div class="panel-bar">
      <label class="field-inline">Levels
        <select id="toc-min" class="select" aria-label="Highest heading level">
          <option value="1">H1</option><option value="2">H2</option><option value="3">H3</option>
        </select>
        <span>to</span>
        <select id="toc-max" class="select" aria-label="Lowest heading level">
          <option value="2">H2</option><option value="3">H3</option><option value="4">H4</option><option value="5">H5</option><option value="6">H6</option>
        </select>
      </label>
      <label class="check"><input type="checkbox" id="toc-links"> Links</label>
      <label class="check"><input type="checkbox" id="toc-numbered"> Numbered</label>
      <label class="field-inline">Indent
        <select id="toc-indent" class="select"><option value="spaces">Spaces</option><option value="tab">Tab</option></select>
      </label>
      <span class="spacer"></span>
      <button class="btn btn-sm" type="button" id="toc-copy">Copy</button>
      <button class="btn btn-sm btn-primary" type="button" id="toc-insert">Insert into document</button>
    </div>
    <textarea class="code-editor code-sm" id="toc-output" readonly spellcheck="false" aria-label="Table of contents" placeholder="Add a heading (# Title) and its table of contents appears here."></textarea>
  </div>
</div>`;
    const q = sel => host.querySelector(sel);
    q('#toc-min').value = String(saved.minDepth);
    q('#toc-max').value = String(saved.maxDepth);
    q('#toc-links').checked = saved.links;
    q('#toc-numbered').checked = saved.numbered;
    q('#toc-indent').value = saved.indent;

    let headings = [];

    const options = () => ({
      minDepth: +q('#toc-min').value,
      maxDepth: Math.max(+q('#toc-min').value, +q('#toc-max').value),
      links: q('#toc-links').checked,
      numbered: q('#toc-numbered').checked,
      indent: q('#toc-indent').value,
    });

    function render() {
      const opts = options();
      store.set('tocOptions', opts);
      const toc = buildToc(headings, { ...opts, indent: opts.indent === 'tab' ? '\t' : '  ' });
      q('#toc-output').value = toc;
      q('#toc-copy').disabled = q('#toc-insert').disabled = !toc;
      q('#toc-insert').textContent = findTocBlock(ctx.text()) ? 'Update in document' : 'Insert into document';

      const list = q('#ol-list');
      if (!headings.length) {
        list.replaceChildren(Object.assign(document.createElement('p'), { className: 'panel-note', textContent: 'No headings yet.' }));
        return;
      }
      const top = Math.min(...headings.map(h => h.level));
      list.replaceChildren(...headings.map((h, i) => {
        const item = document.createElement('button');
        item.type = 'button';
        item.className = 'outline-item';
        item.style.paddingLeft = 8 + (h.level - top) * 16 + 'px';
        item.textContent = h.text;
        item.title = `Go to "${h.text}"`;
        const nth = headings.slice(0, i).filter(x => x.level === h.level && x.text === h.text).length;
        item.addEventListener('click', () => {
          ctx.selectLine(h.line);
          ctx.scrollPreviewToHeading({ level: h.level, text: h.text, nth });
        }, { signal });
        return item;
      }));
    }

    host.querySelectorAll('select, input').forEach(c => c.addEventListener('change', render, { signal }));

    q('#toc-copy').addEventListener('click', () => ctx.copy(q('#toc-output').value, 'Table of contents copied'), { signal });

    q('#toc-insert').addEventListener('click', () => {
      // From the text as it is this instant, not as of the last refresh.
      const md = ctx.text();
      headings = extractHeadings(md);
      render();
      const toc = q('#toc-output').value;
      if (!toc) return;
      const block = `<!-- toc -->\n${toc}\n<!-- /toc -->`;
      const existing = findTocBlock(md);
      let result;
      if (existing) result = md.slice(0, existing.start) + block + md.slice(existing.end);
      else {
        // After the first top-level heading, or else at the top.
        const first = headings.find(h => h.level === 1);
        if (first) {
          const lines = md.split('\n');
          // A setext heading ("Title" over "=====") ends on its underline.
          const after = first.line + (/^ {0,3}(=+|-+)\s*$/.test(lines[first.line + 1] ?? '') ? 2 : 1);
          lines.splice(after, 0, '', ...block.split('\n'));
          result = lines.join('\n');
        } else {
          result = `${block}\n\n${md}`;
        }
      }
      ctx.replaceAll(result);
      ctx.toast('Table of contents is in the document');
    }, { signal });

    return {
      update(text) { headings = extractHeadings(text); render(); },
    };
  },
};
