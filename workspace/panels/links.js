// Links: every link and image in the document, to check, copy or export.
import { extractLinks, sanitizeUrl, csvCell, downloadFile } from '../../shared/utils.js';

const TYPES = [['all', 'All'], ['inline', 'Links'], ['reference', 'References'], ['image', 'Images']];
const truncate = (s, n) => (s.length > n ? s.slice(0, n) + '…' : s);

export default {
  mount(host, ctx) {
    const { signal } = ctx;
    host.innerHTML = `
<div class="panel">
  <div class="panel-bar">
    <div class="seg" role="group" aria-label="Show">
      ${TYPES.map(([id, label], i) => `<button class="seg-btn${i ? '' : ' active'}" type="button" data-filter="${id}" aria-pressed="${!i}">${label}</button>`).join('')}
    </div>
    <span class="spacer"></span>
    <button class="btn btn-sm" type="button" id="links-md">Download .md</button>
    <button class="btn btn-sm" type="button" id="links-csv">Download .csv</button>
    <button class="btn btn-sm btn-primary" type="button" id="links-copy">Copy addresses</button>
  </div>
  <div class="panel-scroll">
    <table class="data-table">
      <thead><tr><th class="col-type">Type</th><th>Text</th><th>Address</th><th class="col-act"><span class="visually-hidden">Actions</span></th></tr></thead>
      <tbody id="links-body"></tbody>
    </table>
  </div>
</div>`;
    const q = sel => host.querySelector(sel);
    let links = [];
    let filter = 'all';
    const shown = () => (filter === 'all' ? links : links.filter(l => l.type === filter));

    function cell(...children) {
      const td = document.createElement('td');
      td.append(...children);
      return td;
    }

    function render() {
      const body = q('#links-body');
      const rows = shown();
      for (const id of ['#links-md', '#links-csv', '#links-copy']) q(id).disabled = !links.length;
      if (!rows.length) {
        const td = cell(links.length ? 'No links of this kind.' : 'No links in this document.');
        td.colSpan = 4;
        td.className = 'empty-cell';
        const tr = document.createElement('tr');
        tr.append(td);
        body.replaceChildren(tr);
        return;
      }
      // Built with DOM methods: link text and addresses come from the document.
      body.replaceChildren(...rows.map(link => {
        const tr = document.createElement('tr');
        const type = Object.assign(document.createElement('span'), { className: `tag tag-${link.type}`, textContent: link.type === 'inline' ? 'link' : link.type });

        const text = Object.assign(document.createElement('button'), { type: 'button', className: 'link-btn cell-btn', textContent: link.text || '(no text)', title: 'Show in the editor' });
        text.addEventListener('click', () => ctx.select(link.offset, link.offset + link.raw.length), { signal });

        const safe = sanitizeUrl(link.url);
        let address;
        if (safe && /^(https?:|mailto:|tel:|ftp:)/i.test(safe)) {
          address = Object.assign(document.createElement('a'), { href: safe, target: '_blank', rel: 'noopener noreferrer', className: 'url', textContent: truncate(safe, 90), title: safe });
        } else {
          address = Object.assign(document.createElement('span'), { className: 'url', textContent: truncate(link.url, 90) });
          address.title = safe ? link.url : 'Blocked: this kind of address is not opened from here';
          if (!safe) address.classList.add('url-blocked');
        }

        const copy = Object.assign(document.createElement('button'), { type: 'button', className: 'btn btn-quiet btn-sm', textContent: 'Copy' });
        copy.setAttribute('aria-label', `Copy ${link.url}`);
        copy.addEventListener('click', () => ctx.copy(link.url, 'Address copied'), { signal });

        tr.append(cell(type), cell(text), cell(address), cell(copy));
        return tr;
      }));
    }

    host.querySelectorAll('[data-filter]').forEach(btn => btn.addEventListener('click', () => {
      filter = btn.dataset.filter;
      host.querySelectorAll('[data-filter]').forEach(b => {
        b.classList.toggle('active', b === btn);
        b.setAttribute('aria-pressed', String(b === btn));
      });
      render();
    }, { signal }));

    q('#links-copy').addEventListener('click', () => {
      const text = shown().map(l => l.url).filter(Boolean).join('\n');
      if (text) ctx.copy(text, 'Addresses copied');
    }, { signal });

    q('#links-csv').addEventListener('click', () => {
      // csvCell also defuses cells a spreadsheet would run as formulas (=, +, -, @).
      const rows = [['Type', 'Text', 'URL'], ...links.map(l => [l.type, l.text || '', l.url || ''])];
      downloadFile('links.csv', rows.map(r => r.map(csvCell).join(',')).join('\r\n'), 'text/csv;charset=utf-8');
    }, { signal });

    q('#links-md').addEventListener('click', () => {
      const lines = links.map(l => {
        const url = /[\s()]/.test(l.url || '') ? `<${l.url}>` : (l.url || '');
        if (l.type === 'image') return `![${l.text || ''}](${url})`;
        if (l.type === 'reference') return `[${l.text || ''}]: ${url}`;
        return l.text ? `[${l.text}](${url})` : `<${l.url}>`;
      });
      downloadFile('links.md', lines.join('\n') + '\n');
    }, { signal });

    return {
      update(text) { links = extractLinks(text); render(); },
    };
  },
};
