// HTML: the document as HTML, the HTML it was pasted from, and the way back
// (HTML source typed or pasted into the editor → Markdown).
import { loadPreviewDeps } from '../../shared/deps.js';
import { markdownToHtml } from '../../shared/markdown.js';
import { downloadFile } from '../../shared/utils.js';

export default {
  mount(host, ctx) {
    const { signal, session } = ctx;
    host.innerHTML = `
<div class="panel">
  <div class="panel-bar">
    <div class="seg" role="group" aria-label="Show">
      <button class="seg-btn active" type="button" data-show="rendered" aria-pressed="true">Document as HTML</button>
      <button class="seg-btn" type="button" data-show="pasted" aria-pressed="false">Pasted HTML</button>
    </div>
    <span class="bar-hint" id="html-note"></span>
    <span class="spacer"></span>
    <button class="btn btn-sm" type="button" id="html-convert" title="Treat the editor's text as HTML source and convert it to Markdown">Convert editor from HTML</button>
    <button class="btn btn-sm" type="button" id="html-download">Download .html</button>
    <button class="btn btn-sm btn-primary" type="button" id="html-copy">Copy HTML</button>
  </div>
  <textarea class="code-editor code-sm panel-fill" id="html-out" readonly spellcheck="false" aria-label="HTML"></textarea>
</div>`;
    const q = sel => host.querySelector(sel);
    let show = 'rendered';
    let text = '';
    let ready = false;

    function render() {
      const out = q('#html-out');
      const pastedBtn = host.querySelector('[data-show="pasted"]');
      pastedBtn.disabled = !session.html;
      if (show === 'pasted' && !session.html) show = 'rendered';
      host.querySelectorAll('[data-show]').forEach(b => {
        b.classList.toggle('active', b.dataset.show === show);
        b.setAttribute('aria-pressed', String(b.dataset.show === show));
      });
      if (show === 'pasted') {
        out.value = session.html;
        q('#html-note').textContent = 'What the clipboard held, before conversion';
      } else {
        // Exactly what marked writes. It is shown as text, so it needs no sanitizing here.
        out.value = ready && text.trim() ? markdownToHtml(text).trim() : '';
        q('#html-note').textContent = ready ? '' : 'Loading…';
      }
      q('#html-copy').disabled = q('#html-download').disabled = !out.value;
      q('#html-convert').disabled = !text.trim();
    }

    loadPreviewDeps().then(() => { ready = true; if (!signal.aborted) render(); })
      .catch(() => { if (!signal.aborted) q('#html-note').textContent = 'The HTML renderer could not be loaded.'; });

    host.querySelectorAll('[data-show]').forEach(btn => btn.addEventListener('click', () => { show = btn.dataset.show; render(); }, { signal }));
    q('#html-copy').addEventListener('click', () => ctx.copy(q('#html-out').value, 'HTML copied'), { signal });
    q('#html-download').addEventListener('click', () => {
      downloadFile(show === 'pasted' ? 'pasted.html' : 'document.html', q('#html-out').value + '\n', 'text/html;charset=utf-8');
    }, { signal });

    q('#html-convert').addEventListener('click', async () => {
      const source = ctx.text();
      if (!source.trim()) return;
      try {
        const md = await ctx.convert(source);
        if (signal.aborted) return;
        if (!md.trim() || md === source) { ctx.toast('The editor does not hold HTML to convert.', 'warn', 3500); return; }
        ctx.replaceAll(md);
        ctx.toast('Converted from HTML - undo brings the source back');
      } catch {
        ctx.toast('The converter could not be loaded - check your connection.', 'error');
      }
    }, { signal });

    return {
      update(next) { text = next; render(); },
    };
  },
};
