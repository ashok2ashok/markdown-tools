// Front matter: the YAML block at the top of the document, as fields.
import {
  parseFrontMatterEntries, serializeFrontMatterEntries, frontMatterLength, isRawYaml, escapeHtml,
} from '../../shared/utils.js';

const esc = escapeHtml;
const typeOf = v => (isRawYaml(v) ? 'raw' : Array.isArray(v) ? 'array' : typeof v === 'boolean' ? 'boolean' : typeof v === 'number' ? 'number' : 'string');
const defaultFor = type => ({ boolean: false, number: 0, array: [] }[type] ?? '');

export default {
  mount(host, ctx) {
    const { signal } = ctx;
    host.innerHTML = `
<div class="panel panel-split">
  <div class="panel-main">
    <div class="panel-bar">
      <button class="btn btn-sm" type="button" id="fm-add">+ Field</button>
      <span class="bar-hint" id="fm-state"></span>
      <span class="spacer"></span>
      <button class="btn btn-sm btn-quiet" type="button" id="fm-remove">Remove front matter</button>
      <button class="btn btn-sm btn-primary" type="button" id="fm-apply">Add to document</button>
    </div>
    <div class="panel-scroll fm-fields" id="fm-fields"></div>
  </div>
  <div class="panel-side panel-side-wide">
    <pre class="code-preview" id="fm-yaml" aria-label="The front matter as it will be written"></pre>
  </div>
</div>`;
    const q = sel => host.querySelector(sel);

    // Every line of the block, in order. A field is `{ key, value, type, raw }`;
    // anything else (a comment, a blank line) is `{ raw }` and is only carried
    // through. `raw` is the field's source: while it is there the field is
    // written back exactly as it was, so only what was edited ever changes.
    let entries = [];
    let dirty = false; // the fields hold edits not yet applied
    let has = false;   // the document has front matter
    let first = true;

    const fields = () => entries.filter(e => e.key !== undefined);
    const yaml = () => serializeFrontMatterEntries(entries);

    function renderYaml() {
      const named = fields().some(f => f.key.trim());
      q('#fm-yaml').textContent = named ? yaml() : '';
      q('#fm-apply').disabled = !named || (!dirty && has);
      q('#fm-apply').textContent = has ? 'Update in document' : 'Add to document';
      q('#fm-remove').hidden = !has;
      q('#fm-state').textContent = has || fields().length ? '' : 'This document has no front matter yet.';
    }

    // An edited field is no longer its source text: it is written from its value.
    const changed = f => { delete f.raw; dirty = true; renderYaml(); };

    function valueControl(f, i) {
      if (f.type === 'raw') {
        // A nested structure this editor has no fields for: kept exactly as written.
        const text = f.value.__yaml;
        return `<textarea class="input fm-raw" rows="${Math.min(8, text.split('\n').length)}" spellcheck="false" aria-label="YAML of field ${i + 1}">${esc(text)}</textarea>`;
      }
      if (f.type === 'boolean') {
        return `<label class="check fm-bool"><input type="checkbox" class="fm-bool-inp"${f.value ? ' checked' : ''}> <span>${f.value ? 'true' : 'false'}</span></label>`;
      }
      if (f.type === 'array') {
        const items = Array.isArray(f.value) ? f.value : [];
        return `<div class="fm-array">${items.map((v, j) =>
          `<span class="fm-array-item"><input class="input fm-item" data-j="${j}" value="${esc(String(v))}" aria-label="Item ${j + 1} of field ${i + 1}"><button class="btn btn-quiet btn-sm fm-item-del" type="button" data-j="${j}" aria-label="Remove item ${j + 1}">−</button></span>`).join('')}
          <button class="btn btn-quiet btn-sm fm-item-add" type="button">+ Item</button></div>`;
      }
      if (f.type === 'number') {
        return `<input class="input fm-value" type="number" step="any" value="${esc(String(f.value ?? 0))}" aria-label="Value of field ${i + 1}">`;
      }
      const text = String(f.value ?? '');
      return text.includes('\n')
        ? `<textarea class="input fm-value" rows="${Math.min(8, text.split('\n').length)}" aria-label="Value of field ${i + 1}">${esc(text)}</textarea>`
        : `<input class="input fm-value" value="${esc(text)}" placeholder="value" aria-label="Value of field ${i + 1}">`;
    }

    function renderFields() {
      const list = q('#fm-fields');
      list.replaceChildren(...fields().map((f, i) => {
        const row = document.createElement('div');
        row.className = 'fm-row';
        row.innerHTML = `
          <input class="input fm-key" value="${esc(f.key)}" placeholder="name" aria-label="Name of field ${i + 1}">
          <select class="select fm-type" aria-label="Type of field ${i + 1}">
            ${['string', 'number', 'boolean', 'array'].map(t => `<option value="${t}"${f.type === t ? ' selected' : ''}>${t === 'string' ? 'text' : t === 'boolean' ? 'yes / no' : t === 'array' ? 'list' : t}</option>`).join('')}
            ${f.type === 'raw' ? '<option value="raw" selected>YAML</option>' : ''}
          </select>
          <div class="fm-value-cell">${valueControl(f, i)}</div>
          <button class="btn btn-quiet btn-sm fm-del" type="button" aria-label="Delete field ${i + 1}">Delete</button>`;
        const on = (sel, type, fn) => row.querySelectorAll(sel).forEach(el => el.addEventListener(type, e => fn(el, e), { signal }));

        on('.fm-key', 'input', el => { f.key = el.value; changed(f); });
        on('.fm-type', 'change', el => { f.type = el.value; f.value = defaultFor(el.value); changed(f); renderFields(); });
        on('.fm-del', 'click', () => { entries.splice(entries.indexOf(f), 1); dirty = true; renderFields(); });
        on('.fm-raw', 'input', el => { f.value = { __yaml: el.value }; changed(f); });
        on('.fm-bool-inp', 'change', el => { f.value = el.checked; el.nextElementSibling.textContent = String(el.checked); changed(f); });
        on('.fm-value', 'input', el => {
          const n = Number(el.value);
          f.value = f.type === 'number' ? (Number.isFinite(n) ? n : 0) : el.value;
          changed(f);
        });
        on('.fm-item', 'input', el => { f.value[+el.dataset.j] = el.value; changed(f); });
        on('.fm-item-del', 'click', el => { f.value.splice(+el.dataset.j, 1); changed(f); renderFields(); });
        on('.fm-item-add', 'click', () => {
          if (!Array.isArray(f.value)) f.value = [];
          f.value.push('');
          changed(f);
          renderFields();
          list.children[i]?.querySelector('.fm-array-item:last-of-type .fm-item')?.focus();
        });
        return row;
      }));
      renderYaml();
    }

    function loadFromDocument(text) {
      entries = parseFrontMatterEntries(text).entries
        .map(e => (e.key === undefined ? e : { ...e, type: typeOf(e.value) }));
      dirty = false;
      renderFields();
    }

    q('#fm-add').addEventListener('click', () => {
      entries.push({ key: '', value: '', type: 'string' });
      renderFields();
      q('#fm-fields').lastElementChild?.querySelector('.fm-key')?.focus();
    }, { signal });

    q('#fm-apply').addEventListener('click', () => {
      const text = ctx.text();
      const length = frontMatterLength(text);
      const block = yaml() + '\n';
      dirty = false;
      // Only the block itself is replaced: the body, and the caret in it, stay put.
      ctx.replaceRange(length ? block : block + (text && !text.startsWith('\n') ? '\n' : ''), 0, length);
      ctx.toast(length ? 'Front matter updated' : 'Front matter added');
    }, { signal });

    q('#fm-remove').addEventListener('click', () => {
      const text = ctx.text();
      const length = frontMatterLength(text);
      if (!length) return;
      const blank = text.slice(length).match(/^\n*/)[0].length;
      dirty = false;
      ctx.replaceRange('', 0, length + blank);
      ctx.toast('Front matter removed');
    }, { signal });

    return {
      update(text) {
        has = frontMatterLength(text) > 0;
        // Edits in progress stay; otherwise the fields follow the document.
        if (first || !dirty) loadFromDocument(text);
        else renderYaml();
        first = false;
      },
    };
  },
};
