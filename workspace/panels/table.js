// Table: edit a pipe table of the document as a grid, or build a new one.
import { findPipeTables, parsePipeTable, rowsToMarkdown } from '../../shared/utils.js';

const NEW = 'new';
const blankTable = () => ({ rows: [['Column 1', 'Column 2', 'Column 3'], ['', '', ''], ['', '', '']], alignments: ['left', 'left', 'left'] });
const ALIGN_LABEL = { left: 'L', center: 'C', right: 'R' };
const NEXT_ALIGN = { left: 'center', center: 'right', right: 'left' };

// A table inside a list item or a block quote carries that indentation or
// `>` on every line: it is taken off to read the table and put back to write it.
const RE_PREFIX = /^[ \t]*(?:>[ \t]?)*/;
const prefixOf = text => text.match(RE_PREFIX)[0];
const withoutPrefix = (text, prefix) =>
  text.split('\n').map(l => (l.startsWith(prefix) ? l.slice(prefix.length) : l.replace(RE_PREFIX, ''))).join('\n');

export default {
  mount(host, ctx) {
    const { signal } = ctx;
    host.innerHTML = `
<div class="panel">
  <div class="panel-bar">
    <select class="select" id="tbl-pick" aria-label="Which table"></select>
    <span class="bar-group" role="group" aria-label="Rows and columns">
      <button class="btn btn-sm" type="button" id="tbl-add-row">+ Row</button>
      <button class="btn btn-sm" type="button" id="tbl-del-row">− Row</button>
      <button class="btn btn-sm" type="button" id="tbl-add-col">+ Column</button>
      <button class="btn btn-sm" type="button" id="tbl-del-col">− Column</button>
    </span>
    <span class="bar-hint">Tab moves on, Enter moves down, Shift+Enter breaks the line</span>
    <span class="spacer"></span>
    <button class="btn btn-sm" type="button" id="tbl-copy">Copy</button>
    <button class="btn btn-sm btn-primary" type="button" id="tbl-apply">Insert into document</button>
  </div>
  <div class="panel-scroll table-grid-wrap" id="tbl-grid"></div>
</div>`;
    const q = sel => host.querySelector(sel);

    let tables = [];        // the document's tables, as found on the last look
    let current = NEW;      // index into `tables`, or NEW
    let loadedText = null;  // source of the table in the grid: how it is found again when the document moves
    let prefix = '';        // indentation / quote markers of that table
    let rows = [];
    let alignments = [];
    let dirty = false;      // the grid holds edits not yet applied
    let first = true;
    let pendingStart = -1;  // where a table was just inserted: select it once it is found
    let busy = false;       // a write is on its way to the document: no second one meanwhile

    const markdown = () => rowsToMarkdown(rows, alignments).split('\n').map(l => prefix + l).join('\n');
    const cols = () => (rows[0] ? rows[0].length : 0);

    function loadCurrent() {
      const source = current === NEW ? null : tables[current];
      loadedText = source ? source.text : null;
      prefix = source ? prefixOf(source.text) : '';
      const parsed = source ? parsePipeTable(withoutPrefix(source.text, prefix)) : blankTable();
      const width = Math.max(1, ...parsed.rows.map(r => r.length));
      rows = parsed.rows.length ? parsed.rows.map(r => Array.from({ length: width }, (_, i) => r[i] ?? '')) : blankTable().rows;
      alignments = Array.from({ length: rows[0].length }, (_, i) => parsed.alignments[i] || 'left');
      dirty = false;
      buildGrid();
    }

    /**
     * Finds the table in the grid again after the document changed. Tables
     * are known by their text, not their position: deleting the one above
     * must not make the grid overwrite its neighbour.
     */
    function relocate() {
      if (current === NEW) return true;
      if (tables[current]?.text === loadedText) return true;
      const found = tables.findIndex(t => t.text === loadedText);
      if (found >= 0) { current = found; return true; }
      return false;
    }

    function renderPicker() {
      const pick = q('#tbl-pick');
      pick.replaceChildren(
        ...tables.map((t, i) => {
          const header = parsePipeTable(withoutPrefix(t.text, prefixOf(t.text))).rows[0] || [];
          const label = header.filter(Boolean).join(', ');
          return Object.assign(document.createElement('option'), { value: String(i), textContent: `Table ${i + 1}${label ? ': ' + (label.length > 40 ? label.slice(0, 40) + '…' : label) : ''}` });
        }),
        Object.assign(document.createElement('option'), { value: NEW, textContent: 'New table' }),
      );
      pick.value = String(current);
      q('#tbl-apply').textContent = current === NEW ? 'Insert into document' : 'Update in document';
    }

    function buildGrid() {
      const table = document.createElement('table');
      table.className = 'grid-table';
      const inputs = [];
      const width = cols();
      rows.forEach((row, ri) => {
        const tr = document.createElement('tr');
        row.forEach((value, ci) => {
          const cell = document.createElement(ri === 0 ? 'th' : 'td');
          const input = document.createElement('textarea');
          input.className = 'cell-input';
          input.rows = 1;
          input.value = value;
          input.setAttribute('aria-label', ri === 0 ? `Header ${ci + 1}` : `Row ${ri}, column ${ci + 1}`);
          inputs[ri * width + ci] = input;
          const fit = () => { input.style.height = 'auto'; input.style.height = input.scrollHeight + 'px'; };
          input.addEventListener('input', () => { rows[ri][ci] = input.value; dirty = true; fit(); }, { signal });
          input.addEventListener('keydown', e => {
            if (e.key === 'Tab') {
              const target = inputs[ri * width + ci + (e.shiftKey ? -1 : 1)];
              if (target) { e.preventDefault(); target.focus(); }
            } else if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              inputs[(ri + 1) * width + ci]?.focus();
            }
          }, { signal });
          cell.appendChild(input);
          if (ri === 0) {
            const align = document.createElement('button');
            align.type = 'button';
            align.className = 'col-align';
            const show = () => {
              align.textContent = ALIGN_LABEL[alignments[ci]];
              align.setAttribute('aria-label', `Column ${ci + 1} is ${alignments[ci]}-aligned. Change alignment.`);
              align.title = `Aligned ${alignments[ci]} - click to change`;
            };
            show();
            align.addEventListener('click', () => { alignments[ci] = NEXT_ALIGN[alignments[ci]]; dirty = true; show(); }, { signal });
            cell.appendChild(align);
          }
          tr.appendChild(cell);
        });
        table.appendChild(tr);
      });
      q('#tbl-grid').replaceChildren(table);
      inputs.forEach(input => { input.style.height = input.scrollHeight + 'px'; });
      q('#tbl-del-row').disabled = rows.length <= 1;
      q('#tbl-del-col').disabled = width <= 1;
    }

    const change = fn => () => { fn(); dirty = true; buildGrid(); };
    q('#tbl-add-row').addEventListener('click', change(() => rows.push(Array(cols()).fill(''))), { signal });
    q('#tbl-del-row').addEventListener('click', change(() => { if (rows.length > 1) rows.pop(); }), { signal });
    q('#tbl-add-col').addEventListener('click', change(() => { rows.forEach(r => r.push('')); alignments.push('left'); }), { signal });
    q('#tbl-del-col').addEventListener('click', change(() => { if (cols() > 1) { rows.forEach(r => r.pop()); alignments.pop(); } }), { signal });

    q('#tbl-pick').addEventListener('change', e => {
      // Edits not yet in the document are set aside, not lost.
      const aside = dirty ? { current, loadedText, prefix, rows, alignments } : null;
      current = e.target.value === NEW ? NEW : +e.target.value;
      renderPicker();
      loadCurrent();
      if (aside) {
        ctx.toast('The edits to the other table were not applied.', 'warn', 8000, {
          label: 'Bring them back',
          onClick: () => {
            if (signal.aborted) return;
            ({ current, loadedText, prefix, rows, alignments } = aside);
            dirty = true;
            if (!relocate()) { current = NEW; loadedText = null; }
            renderPicker();
            buildGrid();
          },
        });
      }
    }, { signal });

    q('#tbl-copy').addEventListener('click', () => ctx.copy(markdown(), 'Table copied'), { signal });

    q('#tbl-apply').addEventListener('click', () => {
      if (busy) return;
      // Against the document as it is this instant, not as of the last refresh.
      const text = ctx.text();
      tables = findPipeTables(text);
      if (!relocate()) { current = NEW; loadedText = null; prefix = ''; }
      const md = markdown();
      busy = true;
      dirty = false;
      if (current === NEW) {
        // At the caret, on lines of its own; at the end when the editor cannot say where.
        const at = ctx.selection()?.end ?? text.length;
        const before = text.slice(0, at);
        const after = text.slice(at);
        const lead = !before ? '' : before.endsWith('\n\n') ? '' : before.endsWith('\n') ? '\n' : '\n\n';
        const tail = !after ? '\n' : after.startsWith('\n\n') ? '' : after.startsWith('\n') ? '\n' : '\n\n';
        pendingStart = at + lead.length;
        loadedText = md;
        ctx.replaceRange(lead + md + tail, at, at);
        ctx.toast('Table inserted');
      } else {
        const t = tables[current];
        loadedText = md;
        ctx.replaceRange(md, t.start, t.end);
        ctx.toast('Table updated');
      }
    }, { signal });

    return {
      update(text) {
        busy = false;
        tables = findPipeTables(text);
        let reload = first || !dirty;
        if (pendingStart >= 0) {
          const inserted = tables.findIndex(t => t.start === pendingStart);
          pendingStart = -1;
          if (inserted >= 0) current = inserted;
        } else if (first) {
          // Open on the table the caret is in, else the first one, else a new one.
          const at = ctx.selection()?.start ?? -1;
          const under = tables.findIndex(t => at >= t.start && at <= t.end);
          current = under >= 0 ? under : tables.length ? 0 : NEW;
        } else if (!relocate()) {
          // The table in the grid is no longer in the document as it was loaded.
          if (dirty) { current = NEW; loadedText = null; prefix = ''; }       // keep the edits; they can be inserted
          else current = tables.length ? Math.min(current, tables.length - 1) : NEW; // follow the document
        }
        renderPicker();
        if (reload) loadCurrent();
        first = false;
      },
    };
  },
};
