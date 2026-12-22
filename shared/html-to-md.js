// HTML → Markdown engine shared by the web app and the browser extension.
//
// Turndown does the tree walk; this module supplies everything around it:
//
//   1. DOM clean-up before conversion (what word processors and web apps
//      really put on the clipboard: styled spans instead of <b>/<i>, Word
//      lists that are paragraphs, lists nested the wrong way, layout tables…)
//   2. Rules: pipe tables with col/rowspans, code blocks, links, images,
//      line breaks, task lists, per-flavor syntax
//   3. Escaping that keeps the output faithful (and inert as HTML)
//
// The bold/italic-from-styles pass and the pipe-table approach (first row is
// the header, <br> for breaks in a cell) are ported from upstream
// clipboard2markdown v2 (github.com/euangoddard/clipboard2markdown, MIT).
//
// The module is pure: the caller passes Turndown in, so it runs in the page,
// in the extension bundle and under Node (jsdom) alike.

import { prettifyMarkdown, toAsciiPunctuation, urlScheme } from './utils.js';

export const FLAVORS = [
  { id: 'gfm',           label: 'GitHub (GFM)' },
  { id: 'commonmark',    label: 'CommonMark' },
  { id: 'pandoc',        label: 'Pandoc' },
  { id: 'rmarkdown',     label: 'R Markdown' },
  { id: 'multimarkdown', label: 'MultiMarkdown' },
];

// tables: 'pipe' | 'html'   strike/sup/sub: delimiter, or 'html' to keep the tag
// br: what a hard line break is written as      tilde/caret: escape literal ~ and ^
const FLAVOR_OPTS = {
  gfm:           { tables: 'pipe', strike: '~~',   sup: 'html', sub: 'html', br: '\\', defList: false, tilde: true,  caret: false },
  commonmark:    { tables: 'html', strike: 'html', sup: 'html', sub: 'html', br: '\\', defList: false, tilde: false, caret: false },
  pandoc:        { tables: 'pipe', strike: '~~',   sup: '^',    sub: '~',    br: '\\', defList: true,  tilde: true,  caret: true  },
  rmarkdown:     { tables: 'pipe', strike: '~~',   sup: '^',    sub: '~',    br: '\\', defList: true,  tilde: true,  caret: true  },
  multimarkdown: { tables: 'pipe', strike: 'html', sup: '^',    sub: '~',    br: '  ', defList: true,  tilde: true,  caret: true  },
};

const TEXT_NODE = 3;
const COMMENT_NODE = 8;

const BLOCK_TAGS = new Set([
  'ADDRESS', 'ARTICLE', 'ASIDE', 'BLOCKQUOTE', 'BODY', 'CENTER', 'DD', 'DETAILS', 'DIR', 'DIV', 'DL', 'DT',
  'FIELDSET', 'FIGCAPTION', 'FIGURE', 'FOOTER', 'FORM', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'HEADER',
  'HGROUP', 'HR', 'LI', 'MAIN', 'MENU', 'NAV', 'OL', 'P', 'PRE', 'SECTION', 'SUMMARY', 'TABLE', 'TBODY',
  'TD', 'TFOOT', 'TH', 'THEAD', 'TR', 'UL',
]);
const isBlock = node => BLOCK_TAGS.has(node.nodeName);
const BLOCK_SELECTOR = Array.from(BLOCK_TAGS).join(',').toLowerCase();

const unwrap = el => el.replaceWith(...el.childNodes);

// ───────────────────────────── 1. DOM clean-up ─────────────────────────────

// Never content. (<head> is already gone: only <body> is converted.)
const JUNK = [
  'script', 'style', 'noscript', 'template', 'title', 'meta', 'link', 'base', 'object', 'embed', 'applet',
  'iframe', 'frame', 'frameset', 'svg', 'canvas', 'input[type=hidden]', '[hidden]',
  // line-number gutters of highlighted code
  'td.gutter', 'td.lineno', 'td.linenos', 'td.blob-num', 'td.hljs-ln-numbers', 'td.rouge-gutter',
  'pre .lineno', 'pre .linenos', '.line-numbers-rows',
  // "copy" buttons and permalink anchors that sites put next to code and headings
  'pre button', 'h1 a.anchor', 'h2 a.anchor', 'h3 a.anchor', 'h4 a.anchor', 'h5 a.anchor', 'h6 a.anchor',
  'a.headerlink', 'a.header-anchor', 'a.hash-link', 'a.anchorjs-link', 'a.heading-anchor',
].join(',');

function removeJunk(root) {
  root.querySelectorAll(JUNK).forEach(el => el.remove());
  // <md-math> is this module's own marker for TeX: one that arrives in the input is just markup.
  root.querySelectorAll('md-math').forEach(unwrap);
  root.querySelectorAll('[style]').forEach(el => {
    if (el.style.display === 'none' || el.style.visibility === 'hidden') el.remove();
  });
  // Tracking pixels
  root.querySelectorAll('img[width][height]').forEach(img => {
    if (Number(img.getAttribute('width')) <= 1 && Number(img.getAttribute('height')) <= 1) img.remove();
  });
}

/** KaTeX renders each formula twice (MathML + HTML); keep the TeX source it carries instead. */
function convertMath(root) {
  const doc = root.ownerDocument;
  root.querySelectorAll('.katex, math').forEach(el => {
    if (!el.isConnected) return;
    const tex = el.querySelector('annotation[encoding="application/x-tex"]')?.textContent.trim();
    if (!tex) return;
    const display = el.closest('.katex-display') ?? (el.getAttribute('display') === 'block' ? el : null);
    const math = doc.createElement('md-math');
    math.setAttribute('data-display', display ? 'block' : 'inline');
    math.textContent = tex;
    (display ?? el).replaceWith(math);
  });
}

// "Roboto Mono", "ui-monospace", "SFMono-Regular"… but not "Monotype Corsiva".
const RE_MONO = /monospace|\bmono\b|sfmono|courier|consolas|menlo|monaco|source code|fira code/i;

function normalizeCodeBlocks(root) {
  const doc = root.ownerDocument;
  // Editors (VS Code) copy code as a <div style="white-space: pre"> with one <div> per line.
  root.querySelectorAll('div[style*="white-space"]').forEach(div => {
    if (!div.isConnected || div.closest('pre')) return;
    if (!/^pre/.test(div.style.whiteSpace) || !RE_MONO.test(div.style.fontFamily)) return;
    const lines = Array.from(div.children).every(c => c.nodeName === 'DIV' || c.nodeName === 'BR')
      ? Array.from(div.children).map(c => (c.nodeName === 'BR' ? '' : c.textContent))
      : [div.textContent];
    const pre = doc.createElement('pre');
    pre.textContent = lines.join('\n');
    div.replaceWith(pre);
  });
  // The code is read with textContent, which knows nothing of <br> or of
  // one-element-per-line markup (Prism, highlight.js, prettify): make every
  // line end a real newline first.
  root.querySelectorAll('pre br, code br').forEach(br => br.replaceWith(doc.createTextNode('\n')));
  const LINE = 'div, p, li, tr';
  root.querySelectorAll('pre').forEach(pre => {
    const lines = Array.from(pre.querySelectorAll(LINE + ', span[style*="display"]'))
      .filter(el => (el.nodeName !== 'SPAN' || el.style.display === 'block') && !el.querySelector(LINE));
    for (const line of lines) {
      if (!line.textContent.endsWith('\n')) line.append(doc.createTextNode('\n'));
    }
  });
  // Inline code cannot hold a line break: code with several lines is a block.
  root.querySelectorAll('code').forEach(code => {
    if (code.closest('pre') || !/\n/.test(code.textContent.trim())) return;
    const pre = doc.createElement('pre');
    code.replaceWith(pre);
    pre.append(code);
  });
}

/**
 * Text styled `white-space: pre-wrap` (and the like) shows its newlines as
 * line breaks; ordinary HTML text does not, so make them explicit.
 */
function keepStyledLineBreaks(root) {
  const doc = root.ownerDocument;
  for (const el of Array.from(root.querySelectorAll('[style*="white-space"]'))) {
    if (!/^(pre|pre-wrap|pre-line|break-spaces)$/.test(el.style.whiteSpace) || el.closest('pre, code, textarea')) continue;
    const walker = doc.createTreeWalker(el, 4 /* SHOW_TEXT */);
    const texts = [];
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      if (n.data.includes('\n') && !n.parentElement.closest('pre, code')) texts.push(n);
    }
    for (const text of texts) {
      const parts = text.data.split(/\r?\n/);
      const nodes = parts.flatMap((part, i) => (i ? [doc.createElement('br'), doc.createTextNode(part)] : [doc.createTextNode(part)]));
      text.replaceWith(...nodes);
    }
  }
}

// ── Word lists ──
// Word copies a list as paragraphs: <p class=MsoListParagraph style="mso-list:l0 level2 lfo1">
// with the bullet or number typed into the text.
const wordListLevel = p => {
  const m = (p.getAttribute('style') || '').match(/mso-list:[^;"']*level(\d+)/i);
  return m ? Number(m[1]) : 0;
};
const isWordListItem = el => el?.nodeName === 'P' && wordListLevel(el) > 0;

function takeWordListMarker(p) {
  let marker = '';
  // The marker sits between <!--[if !supportLists]--> and <!--[endif]-->.
  const walker = p.ownerDocument.createTreeWalker(p, 128 /* SHOW_COMMENT */);
  const comments = [];
  for (let n = walker.nextNode(); n; n = walker.nextNode()) comments.push(n);
  const isEnd = n => n.nodeType === COMMENT_NODE && /\[endif\]/i.test(n.data);
  const open = comments.find(c => /\[if !supportLists\]/i.test(c.data));
  const between = [];
  let closed = false;
  for (let n = open?.nextSibling; n; n = n.nextSibling) {
    if (isEnd(n)) { closed = true; break; }
    between.push(n);
  }
  if (closed) between.forEach(n => { marker += n.textContent; n.remove(); });
  p.querySelectorAll('[style*="mso-list"]').forEach(span => {
    if (/mso-list:\s*ignore/i.test(span.getAttribute('style'))) {
      marker += span.textContent;
      span.remove();
    }
  });
  return marker.trim();
}

function convertWordLists(root) {
  const doc = root.ownerDocument;
  for (const first of Array.from(root.querySelectorAll('p[style*="mso-list"]'))) {
    if (!first.isConnected || !isWordListItem(first)) continue;
    const run = [];
    for (let el = first; isWordListItem(el); el = el.nextElementSibling) run.push(el);

    const anchor = doc.createComment('');
    first.before(anchor);
    const stack = []; // open lists, outermost first: { list, level, ordered }
    for (const p of run) {
      const level = wordListLevel(p);
      const ordered = /^(?:\d+|[a-zA-Z]|[ivxlcdm]+)[.)]/i.test(takeWordListMarker(p));
      while (stack.length && stack[stack.length - 1].level > level) stack.pop();
      let top = stack[stack.length - 1];
      if (top && top.level === level && top.ordered !== ordered) { stack.pop(); top = stack[stack.length - 1]; }
      if (!top || top.level < level) {
        const list = doc.createElement(ordered ? 'ol' : 'ul');
        const parentItem = top?.list.lastElementChild;
        if (parentItem) parentItem.append(list);
        else anchor.before(list);
        top = { list, level, ordered };
        stack.push(top);
      }
      const li = doc.createElement('li');
      li.append(...p.childNodes);
      top.list.append(li);
      p.remove();
    }
    anchor.remove();
  }
}

/** Google Docs (and old HTML) nest a sub-list as a sibling of the items; it belongs inside the item before it. */
function fixNestedLists(root) {
  const doc = root.ownerDocument;
  for (const list of Array.from(root.querySelectorAll('ul > ul, ul > ol, ol > ul, ol > ol'))) {
    let item = list.previousElementSibling;
    if (item?.nodeName !== 'LI') {
      item = doc.createElement('li');
      list.before(item);
    }
    item.append(list);
  }
}

function markTaskItems(root) {
  const doc = root.ownerDocument;
  root.querySelectorAll('li[role="checkbox"]').forEach(li => {
    if (li.querySelector('input[type=checkbox]')) return;
    const box = doc.createElement('input');
    box.setAttribute('type', 'checkbox');
    if (li.getAttribute('aria-checked') === 'true') box.setAttribute('checked', '');
    li.prepend(box, doc.createTextNode(' '));
  });
}

const SAFE_LINK_SCHEMES = new Set(['http', 'https', 'mailto', 'tel', 'ftp', 'sftp', 'sms']);

function resolveUrl(url, baseUrl) {
  if (!baseUrl || urlScheme(url) || url.startsWith('#')) return url;
  try { return new URL(url, baseUrl).href; } catch { return url; }
}

/**
 * Drops link and image targets that must not survive into the Markdown:
 * javascript:/vbscript:/data: links, and image sources that only exist on the
 * machine the content was copied from (file:, blob:, cid:).
 */
function sanitizeUrls(root, baseUrl) {
  root.querySelectorAll('a[href]').forEach(a => {
    const href = a.getAttribute('href').trim();
    const scheme = urlScheme(href);
    if (scheme && !SAFE_LINK_SCHEMES.has(scheme)) a.removeAttribute('href');
    else a.setAttribute('href', resolveUrl(href, baseUrl));
  });
  root.querySelectorAll('img').forEach(img => {
    let src = (img.getAttribute('src') || '').trim();
    // Lazy-loaded images keep the real address in a data attribute or srcset.
    if (!src || /^data:image\/(?:gif|svg)/i.test(src)) {
      const lazy = img.getAttribute('data-src') || img.getAttribute('data-original') ||
        img.getAttribute('data-lazy-src') || (img.getAttribute('srcset') || '').trim().split(/[\s,]+/)[0];
      if (lazy) src = lazy.trim();
    }
    const scheme = urlScheme(src);
    const ok = !scheme || scheme === 'http' || scheme === 'https' ||
      (scheme === 'data' && /^data:image\//i.test(src));
    if (ok && src) img.setAttribute('src', resolveUrl(src, baseUrl));
    else img.removeAttribute('src');
  });
}

// ── Formatting set with inline styles (ported from upstream, extended) ──
const MIN_BOLD_FONT_WEIGHT = 600;

function parseFontWeight(style) {
  const w = style.fontWeight;
  if (w === 'bold' || w === 'bolder') return 'on';
  if (w === 'normal' || w === 'lighter') return 'off';
  if (!/^\d+(\.\d+)?$/.test(w)) return undefined;
  return Number(w) >= MIN_BOLD_FONT_WEIGHT ? 'on' : 'off';
}
function parseFontStyle(style) {
  const s = style.fontStyle;
  if (/^(italic|oblique)\b/.test(s)) return 'on';
  if (s === 'normal') return 'off';
  return undefined;
}
function parseLineThrough(style) {
  const d = style.getPropertyValue('text-decoration-line') || style.getPropertyValue('text-decoration') || '';
  return /line-through/.test(d) ? 'on' : undefined;
}
const parseVerticalAlign = value => style => (style.verticalAlign === value ? 'on' : undefined);

// Outermost first: a bold run and an adjacent bold-italic one then merge into **a*b***.
const FORMATTINGS = [
  { tags: ['DEL', 'S', 'STRIKE'], wrapper: 'del',    parse: parseLineThrough },
  { tags: ['B', 'STRONG'],        wrapper: 'strong', parse: parseFontWeight },
  { tags: ['EM', 'I'],            wrapper: 'em',     parse: parseFontStyle },
  { tags: ['SUP'],                wrapper: 'sup',    parse: parseVerticalAlign('super') },
  { tags: ['SUB'],                wrapper: 'sub',    parse: parseVerticalAlign('sub') },
];

/** <b style="font-weight:normal"> is not bold: Google Docs wraps every paste in one. */
function replaceCancelledFormatting(el) {
  const cancelled = FORMATTINGS.some(f => f.tags.includes(el.nodeName) && f.parse(el.style) === 'off');
  if (!cancelled) return el;
  const span = el.ownerDocument.createElement('span');
  span.setAttribute('style', el.getAttribute('style'));
  span.append(...el.childNodes);
  el.replaceWith(span);
  return span;
}

/**
 * Rewrites bold, italic, strikethrough, superscript and subscript that are
 * set through inline styles (as Google Docs, Word, OneNote and Apple Notes
 * do) as real elements, so the Markdown rules see them. Only inline elements
 * are considered - Markdown emphasis cannot span blocks - and preformatted
 * text is left alone.
 */
function convertStyledFormatting(root) {
  const doc = root.ownerDocument;
  const blockText = new Map(); // a block's text, read once however many spans it holds
  for (const original of Array.from(root.querySelectorAll('[style]'))) {
    if (!original.isConnected || isBlock(original) || original.closest('pre')) continue;
    const el = replaceCancelledFormatting(original);
    if (!el.textContent.trim()) continue;
    let outermost = el;
    for (const f of [...FORMATTINGS].reverse()) {
      if (f.parse(el.style) !== 'on' || el.closest(f.tags.join(','))) continue;
      const wrapper = doc.createElement(f.wrapper);
      outermost.replaceWith(wrapper);
      wrapper.append(outermost);
      outermost = wrapper;
    }
    // A run in a monospace font inside otherwise proportional text is inline code.
    if (el.nodeName === 'SPAN' && RE_MONO.test(el.style.fontFamily) && !el.closest('code, kbd, samp, tt')) {
      const block = el.closest(BLOCK_SELECTOR);
      if (block && !blockText.has(block)) blockText.set(block, block.textContent.trim());
      if (block && blockText.get(block) !== el.textContent.trim()) {
        const code = doc.createElement('code');
        el.replaceWith(code);
        code.append(el);
      }
    }
  }
}

const FORMAT_KIND = { B: 'strong', STRONG: 'strong', I: 'em', EM: 'em', DEL: 'del', S: 'del', STRIKE: 'del', SUP: 'sup', SUB: 'sub' };
const FORMAT_SELECTOR = 'b,strong,i,em,del,s,strike,sup,sub';
const INLINE_WRAPPERS = new Set(['B', 'STRONG', 'I', 'EM', 'DEL', 'S', 'STRIKE', 'U', 'SPAN', 'FONT', 'A', 'SUP', 'SUB', 'MARK', 'INS']);

/** Shapes inline formatting so that it survives as Markdown emphasis. */
function normalizeFormatting(root) {
  // A heading is bold already.
  root.querySelectorAll('h1,h2,h3,h4,h5,h6').forEach(h => h.querySelectorAll('b,strong').forEach(unwrap));

  // Emphasis cannot span blocks: `**` around two paragraphs is literal asterisks.
  root.querySelectorAll(FORMAT_SELECTOR).forEach(el => {
    if (el.isConnected && el.querySelector(BLOCK_SELECTOR)) unwrap(el);
  });

  // <b><b>x</b></b> would become ****x****.
  root.querySelectorAll(FORMAT_SELECTOR).forEach(el => {
    const kind = FORMAT_KIND[el.nodeName];
    for (let p = el.parentElement; p && p !== root; p = p.parentElement) {
      if (FORMAT_KIND[p.nodeName] === kind) { unwrap(el); return; }
    }
  });

  // Editors split a run whenever any other style changes: <b>a</b><b>b</b>
  // must read **ab**, not **a****b**.
  for (let pass = 0, changed = true; changed && pass < 8; pass++) {
    changed = false;
    for (const el of Array.from(root.querySelectorAll(FORMAT_SELECTOR))) {
      const prev = el.previousSibling;
      if (!el.isConnected || !prev || FORMAT_KIND[prev.nodeName] !== FORMAT_KIND[el.nodeName]) continue;
      prev.append(...el.childNodes);
      el.remove();
      changed = true;
    }
  }

  // A <br> at the edge of an inline element would put the closing delimiter
  // on its own line, where it no longer closes anything.
  for (let pass = 0, changed = true; changed && pass < 8; pass++) {
    changed = false;
    for (const br of Array.from(root.querySelectorAll('br'))) {
      const parent = br.parentElement;
      if (!parent || !INLINE_WRAPPERS.has(parent.nodeName) || br.closest('pre')) continue;
      if (!br.nextSibling) { parent.after(br); changed = true; }
      else if (!br.previousSibling) { parent.before(br); changed = true; }
    }
  }
}

const isList = el => el.nodeName === 'UL' || el.nodeName === 'OL';

/** <li><p>text</p></li> (Google Docs, Word Online) is a tight list, not one with blank lines between items. */
function tightenLists(root) {
  // An item is simple when its only content is one paragraph, optionally
  // followed by sub-lists. Anything inline beside the paragraph (other than a
  // task checkbox) relies on the paragraph to stay apart from it.
  const simple = li => {
    const blocks = Array.from(li.children).filter(isBlock);
    if (!blocks.every((b, i) => (i === 0 && b.nodeName === 'P') || isList(b))) return false;
    if (blocks[0]?.nodeName !== 'P') return true;
    return Array.from(li.childNodes).every(n =>
      blocks.includes(n) || n.nodeType === COMMENT_NODE || (n.nodeType === TEXT_NODE && !n.data.trim()) ||
      (n.nodeName === 'INPUT' && n.getAttribute('type') === 'checkbox'));
  };
  root.querySelectorAll('ul, ol').forEach(list => {
    const items = Array.from(list.children).filter(c => c.nodeName === 'LI');
    if (!items.every(simple)) return;
    items.forEach(li => Array.from(li.children).filter(c => c.nodeName === 'P').forEach(unwrap));
  });
}

const significantSibling = (node, direction) => {
  let n = node[direction];
  while (n && ((n.nodeType === TEXT_NODE && !n.data.trim()) || n.nodeType === COMMENT_NODE)) n = n[direction];
  return n;
};

/**
 * A <br> at the edge of a block, or next to another block, breaks nothing:
 * the blocks are separate already. Left in, it would end a paragraph with a
 * stray hard-break marker and turn tight lists into loose ones.
 */
function trimBlockEdgeBreaks(root) {
  for (let pass = 0, changed = true; changed && pass < 8; pass++) {
    changed = false;
    for (const br of Array.from(root.querySelectorAll('br'))) {
      if (!br.isConnected || br.closest('pre')) continue;
      const inBlock = br.parentNode === root || isBlock(br.parentNode);
      const next = significantSibling(br, 'nextSibling');
      const prev = significantSibling(br, 'previousSibling');
      if ((inBlock && (!next || !prev)) || (next && isBlock(next)) || (prev && isBlock(prev))) {
        br.remove();
        changed = true;
      }
    }
  }
}

const RE_INVISIBLE = /[​﻿]/g;
const RE_NBSP = /[  ]/g;

function cleanText(root, ascii) {
  const walker = root.ownerDocument.createTreeWalker(root, 4 /* SHOW_TEXT */);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const inCode = node.parentElement?.closest('pre, code, kbd, samp, tt, md-math');
    if (inCode) {
      // A no-break space in code is an artefact of how the page indented it.
      if (node.parentElement.closest('pre')) node.data = node.data.replace(RE_NBSP, ' ');
      continue;
    }
    let data = node.data.replace(RE_INVISIBLE, '');
    // Done on the text, not on the finished Markdown, so that link and image
    // addresses are never rewritten. No-break spaces become ordinary ones,
    // which Turndown then collapses and trims like any other whitespace.
    if (ascii) data = toAsciiPunctuation(data);
    if (data !== node.data) node.data = data;
  }
}

function cleanDom(body, { ascii, baseUrl }) {
  removeJunk(body);
  convertMath(body);
  normalizeCodeBlocks(body);
  keepStyledLineBreaks(body);
  convertWordLists(body);
  fixNestedLists(body);
  markTaskItems(body);
  sanitizeUrls(body, baseUrl);
  convertStyledFormatting(body);
  normalizeFormatting(body);
  trimBlockEdgeBreaks(body);
  tightenLists(body);
  cleanText(body, ascii);
}

// ─────────────────────────────── 2. Escaping ───────────────────────────────

const isWordChar = c => c !== undefined && /[\p{L}\p{N}]/u.test(c);

function makeEscape(flavor) {
  return text => {
    let s = text
      .replace(/\\/g, '\\\\')
      .replace(/\*/g, '\\*')
      .replace(/^-/g, '\\-')
      .replace(/^\+ /g, '\\+ ')
      .replace(/^(=+)/g, '\\$1')
      .replace(/^(#{1,6})( |$)/g, '\\$1$2')
      .replace(/^\+$/g, '\\+')
      .replace(/`/g, '\\`')
      .replace(/\[/g, '\\[')
      .replace(/\]/g, '\\]')
      .replace(/^>/g, '\\>')
      .replace(/^(\d+)([.)]) /g, '$1\\$2 ')
      // An underscore inside a word (snake_case) never starts emphasis.
      .replace(/_/g, (m, i, str) => (isWordChar(str[i - 1]) && isWordChar(str[i + 1]) ? '_' : '\\_'))
      // Text that looks like a tag or an entity must stay text.
      .replace(/<(?=[A-Za-z/!?])/g, '\\<')
      .replace(/&(?=#?[A-Za-z0-9]+;)/g, '\\&');
    if (flavor.tilde) s = s.replace(/~/g, '\\~');
    else s = s.replace(/^~~~/g, '\\~~~');
    if (flavor.caret) s = s.replace(/\^/g, '\\^');
    return s;
  };
}

const escapeLinkDestination = url => {
  const escaped = url.replace(/[\n\r\t]/g, '').replace(/([<>()])/g, '\\$1');
  return /\s/.test(escaped) ? '<' + escaped + '>' : escaped;
};
const titlePart = title => {
  const t = (title || '').replace(/\s*\n\s*/g, ' ').trim();
  return t ? ' "' + t.replace(/([\\"<])/g, '\\$1') + '"' : '';
};

const RE_PUNCT = /[\p{P}\p{S}]/u;
const lastChar = node => { const t = node?.textContent ?? ''; return Array.from(t).pop(); };
const firstChar = node => Array.from(node?.textContent ?? '')[0];

/**
 * A delimiter run only opens or closes emphasis when it is "flanking":
 * `**“重要”**的` and `**Section 2.**Then` render with literal asterisks,
 * because punctuation inside meets a letter outside. Where that would
 * happen the HTML tag is written instead.
 */
function needsHtmlEmphasis(content, node) {
  const inner = Array.from(content);
  const opens = RE_PUNCT.test(inner[0] ?? '') && isWordChar(lastChar(node.previousSibling));
  const closes = RE_PUNCT.test(inner[inner.length - 1] ?? '') && isWordChar(firstChar(node.nextSibling));
  return opens || closes;
}

const codeSpan = code => {
  let delimiter = '`';
  const runs = code.match(/`+/g) || [];
  while (runs.includes(delimiter)) delimiter += '`';
  const pad = /^`|`$|^ .*[^ ].* $/.test(code) ? ' ' : '';
  return delimiter + pad + code + pad + delimiter;
};

// ──────────────────────────────── 3. Tables ────────────────────────────────

const ALIGNMENT = { left: ':--', right: '--:', center: ':-:' };

const isCell = el => el.nodeName === 'TD' || el.nodeName === 'TH';

const SECTION_ORDER = { THEAD: 0, TFOOT: 2 };

// Rows of this table (not of a table nested in it) that have cells: head
// first and foot last, wherever the source put those sections.
const ownRows = table => Array.from(table.querySelectorAll('tr'))
  .filter(tr => tr.closest('table') === table && Array.from(tr.children).some(isCell))
  .map((tr, i) => ({ tr, i, rank: SECTION_ORDER[tr.parentNode.nodeName] ?? 1 }))
  .sort((a, b) => a.rank - b.rank || a.i - b.i)
  .map(({ tr }) => tr);

const span = (cell, attr) => Math.max(1, Math.min(1000, parseInt(cell.getAttribute(attr), 10) || 1));

/**
 * Lays the cells out on a grid, honouring colspan and rowspan. `grid` holds
 * each cell once, at its top-left slot (null elsewhere); `owner` holds the
 * cell that covers each slot.
 */
function tableGrid(rows) {
  const owner = rows.map(() => []);
  const grid = rows.map(() => []);
  // Spans multiply: a few cells claiming colspan=1000 rowspan=1000 would
  // allocate gigabytes. Past this many slots, spans are no longer honoured.
  let budget = 200_000;
  rows.forEach((row, r) => {
    let c = 0;
    for (const cell of Array.from(row.children).filter(isCell)) {
      while (owner[r][c] !== undefined) c++;
      let colspan = span(cell, 'colspan');
      let rowspan = Math.min(span(cell, 'rowspan'), rows.length - r);
      if (colspan * rowspan > budget) colspan = rowspan = 1;
      budget -= colspan * rowspan;
      for (let dr = 0; dr < rowspan; dr++) {
        for (let dc = 0; dc < colspan; dc++) owner[r + dr][c + dc] = cell;
      }
      grid[r][c] = cell;
      c += colspan;
    }
  });
  const fullWidth = owner.reduce((w, row) => Math.max(w, row.length), 0);
  // A column in which no cell starts exists only because something spans it
  // (colspan="100" on a "No results" row): it holds nothing, so drop it.
  const columns = [];
  for (let c = 0; c < fullWidth; c++) if (grid.some(row => row[c])) columns.push(c);
  const square = rowsOf => rowsOf.map(row => columns.map(c => row[c] ?? null));
  return { grid: square(grid), owner: square(owner), width: columns.length };
}

function cellAlignment(cell) {
  const align = (cell?.getAttribute('align') || cell?.style.textAlign || '').toLowerCase();
  return ALIGNMENT[align] || '---';
}

// A table that only positions things (e-mail layouts, code with a gutter
// column) is not data: a pipe table would mangle it.
function isLayoutTable(table, grid, width) {
  if (/^(presentation|none)$/.test(table.getAttribute('role') || '')) return true;
  if (table.querySelector('table') !== null || grid.length === 0) return true;
  if (width > 1) return false;
  // One column: a wrapper if it is a single cell or its cells hold blocks.
  return grid.length === 1 || grid.some(row => row[0]?.querySelector(BLOCK_SELECTOR));
}

// ───────────────────────────── 4. The converter ─────────────────────────────

/** Picks a private-use character that does not occur in `text`, for use as a placeholder. */
function unusedPrivateUseCharacter(text) {
  for (let code = 0xe000; code <= 0xf8ff; code++) {
    const candidate = String.fromCharCode(code);
    if (!text.includes(candidate)) return candidate;
  }
  throw new Error('No free placeholder character available');
}

const LANGUAGE_PATTERNS = [
  /(?:^|\s)(?:language|lang)-([\w+#.-]+)/, /(?:^|\s)highlight-(?:source|text)-([\w+#.-]+)/,
  /(?:^|\s)brush:\s*([\w+#.-]+)/, /(?:^|\s)sourceCode\s+([\w+#.-]+)/,
];

function codeLanguage(pre, code) {
  for (const el of [code, pre, pre.parentElement, pre.parentElement?.parentElement]) {
    if (!el?.getAttribute) continue;
    const attr = el.getAttribute('data-lang') || el.getAttribute('data-language');
    if (attr && /^[\w+#.-]+$/.test(attr)) return attr;
    const cls = el.getAttribute('class') || '';
    for (const re of LANGUAGE_PATTERNS) {
      const m = cls.match(re);
      if (m) return m[1];
    }
  }
  return '';
}

const fenceFor = code => {
  let size = 3;
  for (const m of code.matchAll(/^\s*(`{3,})/gm)) size = Math.max(size, m[1].length + 1);
  return '`'.repeat(size);
};

const HTML_ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' };
const escHtml = s => String(s).replace(/[&<>"]/g, c => HTML_ESCAPES[c]);

// What a table kept as HTML (CommonMark has no table syntax) may contain.
const HTML_TABLE_INLINE = new Set(['A', 'B', 'STRONG', 'I', 'EM', 'CODE', 'BR', 'IMG', 'SUP', 'SUB', 'DEL', 'S', 'KBD', 'UL', 'OL', 'LI']);
const HTML_TABLE_ATTRS = { A: ['href', 'title'], IMG: ['src', 'alt', 'title'] };

function cleanInlineHtml(node) {
  let out = '';
  for (const child of node.childNodes) {
    if (child.nodeType === TEXT_NODE) out += escHtml(child.data.replace(/\s+/g, ' '));
    else if (child.nodeType !== 1) continue;
    else if (!HTML_TABLE_INLINE.has(child.nodeName)) {
      // Blocks are unwrapped; a break keeps one apart from what follows it.
      out += cleanInlineHtml(child) + (isBlock(child) && significantSibling(child, 'nextSibling') ? '<br>' : '');
    }
    else {
      const tag = child.nodeName.toLowerCase();
      const attrs = (HTML_TABLE_ATTRS[child.nodeName] || [])
        .filter(a => child.getAttribute(a))
        .map(a => ` ${a}="${escHtml(child.getAttribute(a))}"`).join('');
      out += tag === 'br' || tag === 'img' ? `<${tag}${attrs}>` : `<${tag}${attrs}>${cleanInlineHtml(child)}</${tag}>`;
    }
  }
  return out;
}

/**
 * Builds a converter around a Turndown constructor.
 *
 *   const { convert } = createHtmlConverter(TurndownService);
 *   convert(html, { flavor: 'gfm', asciiPunctuation: false, baseUrl: '' })
 */
export function createHtmlConverter(TurndownService, { parseHtml } = {}) {
  const parse = parseHtml || (html => new DOMParser().parseFromString(html, 'text/html'));
  const services = new Map();
  // State of the conversion in progress, shared with the rules.
  const ctx = { br: '', cells: new WeakMap(), captions: new WeakMap() };

  function buildService(flavorId) {
    const flavor = FLAVOR_OPTS[flavorId];
    const td = new TurndownService({
      headingStyle: 'atx', hr: '---', bulletListMarker: '-', codeBlockStyle: 'fenced',
      fence: '```', emDelimiter: '*', strongDelimiter: '**', linkStyle: 'inlined',
    });
    td.escape = makeEscape(flavor);

    const inline = s => s.replaceAll(ctx.br, ' ').replace(/\s*\n\s*/g, ' ').trim();
    const wrap = (style, tag) => (content, node) => {
      if (!content.trim()) return content;
      if (style === 'html' || needsHtmlEmphasis(content, node)) return `<${tag}>${content}</${tag}>`;
      // Pandoc's ^super^ and ~sub~ end at the first unescaped space.
      const inner = style === '^' || style === '~' ? content.replace(/ /g, '\\ ') : content;
      return style + inner + style;
    };

    // A hard break is emitted as a placeholder and written in the flavor's
    // syntax at the very end: only then is it known whether it trails a block
    // (where it must vanish) or stacks up (where it means a paragraph break).
    td.addRule('lineBreak', { filter: 'br', replacement: () => ctx.br + '\n' });

    td.addRule('heading', {
      filter: ['h1', 'h2', 'h3', 'h4', 'h5', 'h6'],
      replacement(content, node) {
        const text = inline(content).replace(/(\s)(#+)$/, '$1\\$2');
        return text ? `\n\n${'#'.repeat(Number(node.nodeName[1]))} ${text}\n\n` : '';
      },
    });

    td.addRule('listItem', {
      filter: 'li',
      replacement(content, node, options) {
        const parent = node.parentNode;
        let prefix = options.bulletListMarker + ' ';
        if (parent.nodeName === 'OL') {
          const start = parseInt(parent.getAttribute('start'), 10);
          const index = Array.prototype.indexOf.call(parent.children, node);
          prefix = `${(Number.isFinite(start) ? start : 1) + index}. `;
        }
        const isParagraph = /\n$/.test(content);
        const body = content.replace(/^\n+/, '').replace(/\n+$/, '').replace(/^(\[[ x]\])\s+/, '$1 ') +
          (isParagraph ? '\n' : '');
        return prefix + body.replace(/\n/g, '\n' + ' '.repeat(prefix.length)) + (node.nextSibling ? '\n' : '');
      },
    });

    td.addRule('taskCheckbox', {
      filter: node => node.nodeName === 'INPUT' && node.getAttribute('type') === 'checkbox' && !!node.closest('li'),
      replacement: (_c, node) => (node.hasAttribute('checked') ? '[x] ' : '[ ] '),
    });

    td.addRule('codeBlock', {
      filter: 'pre',
      replacement(_content, node) {
        const codes = node.querySelectorAll('code');
        const source = codes.length === 1 ? codes[0] : node;
        const code = source.textContent.replace(/\r\n?/g, '\n').replace(/^\n+|\s+$/g, '');
        if (!code) return '';
        const fence = fenceFor(code);
        return `\n\n${fence}${codeLanguage(node, codes[0])}\n${code}\n${fence}\n\n`;
      },
    });

    td.addRule('inlineCode', {
      filter: node => ['CODE', 'TT', 'SAMP'].includes(node.nodeName) && !node.closest('pre'),
      replacement(_content, node) {
        const code = node.textContent.replace(/\s*\n\s*/g, ' ');
        return code.trim() ? codeSpan(code) : '';
      },
    });

    td.addRule('math', {
      filter: 'md-math',
      replacement(_content, node) {
        // `a<b` must not read as the start of a tag; TeX ignores the added space.
        const tex = node.textContent.trim().replace(/<(?=[A-Za-z/!?])/g, '< ');
        return node.getAttribute('data-display') === 'block' ? `\n\n$$\n${tex}\n$$\n\n` : `$${tex}$`;
      },
    });

    td.addRule('link', {
      filter: 'a',
      replacement(content, node) {
        const href = node.getAttribute('href');
        // A link around blocks (a card) cannot span them: keep the words.
        const text = /\n/.test(content.trim())
          ? inline(content.replace(/^[ \t]*#{1,6}[ \t]+/gm, ''))
          : content.replaceAll(ctx.br, ' ').trim();
        if (!href) return content;
        if (!text) return '';
        const plain = node.textContent.trim();
        if (!node.getAttribute('title') && /^[^\s<>]+$/.test(href)) {
          if (plain === href && /^(?:https?|ftp):\/\//i.test(href)) return `<${href}>`;
          if ('mailto:' + plain === href) return `<${plain}>`;
        }
        return `[${text}](${escapeLinkDestination(href)}${titlePart(node.getAttribute('title'))})`;
      },
    });

    td.addRule('image', {
      filter: 'img',
      replacement(_content, node) {
        // Escaped like any other text: an alt must not smuggle Markdown or a tag.
        const alt = td.escape((node.getAttribute('alt') || '').replace(/\s+/g, ' ').trim());
        const src = node.getAttribute('src') || '';
        if (!src) return alt ? `![${alt}]()` : '';
        return `![${alt}](${escapeLinkDestination(src)}${titlePart(node.getAttribute('title'))})`;
      },
    });

    td.addRule('strong', { filter: ['strong', 'b'], replacement: wrap('**', 'strong') });
    td.addRule('emphasis', { filter: ['em', 'i'], replacement: wrap('*', 'em') });
    td.addRule('strikethrough', { filter: ['del', 's', 'strike'], replacement: wrap(flavor.strike, 'del') });
    td.addRule('superscript', { filter: 'sup', replacement: wrap(flavor.sup, 'sup') });
    td.addRule('subscript', { filter: 'sub', replacement: wrap(flavor.sub, 'sub') });
    td.addRule('keyboard', { filter: 'kbd', replacement: wrap('html', 'kbd') });

    if (flavor.defList) {
      td.addRule('definitionTerm', { filter: 'dt', replacement: c => `\n\n${inline(c)}\n` });
      td.addRule('definitionDescription', {
        filter: 'dd',
        replacement: c => `\n:   ${c.trim().replace(/\n/g, '\n    ')}\n\n`,
      });
    } else {
      td.addRule('definitionTerm', { filter: 'dt', replacement: c => (c.trim() ? `\n\n**${inline(c)}**\n\n` : '') });
    }

    // Cells hand their Markdown to the table rule, which lays the table out
    // once it has seen all of it.
    td.addRule('tableCell', {
      filter: ['th', 'td'],
      replacement(content, node) { ctx.cells.set(node, content); return ''; },
    });
    td.addRule('tableCaption', {
      filter: 'caption',
      replacement(content, node) { ctx.captions.set(node.parentNode, inline(content)); return ''; },
    });

    // A cell is one line. Breaks become <br>; a code block becomes one code
    // span per line; heading and quote markers, which mean nothing mid-row, go.
    const cellLine = content => content.replaceAll(ctx.br, '')
      .replace(/^[ \t]*(`{3,})[^\n]*\n([\s\S]*?)\n[ \t]*\1[ \t]*$/gm,
        (_m, _fence, code) => code.split('\n').map(line => (line.trim() ? codeSpan(line) : '')).join('\n'))
      .split('\n')
      .map(line => line.trim().replace(/^(?:>\s?)+/, '').replace(/^#{1,6}\s+(.+)$/, '**$1**'))
      .filter(Boolean).join('<br>')
      .replace(/\|/g, '\\|');

    td.addRule('table', {
      filter: 'table',
      replacement(_content, table) {
        const rows = ownRows(table);
        const { grid, owner, width } = tableGrid(rows);
        const text = cell => (cell ? ctx.cells.get(cell) ?? '' : '');
        const caption = ctx.captions.get(table);
        const lead = caption ? caption + '\n\n' : '';

        if (isLayoutTable(table, grid, width)) {
          const blocks = grid.flat().map(cell => text(cell).trim()).filter(Boolean);
          return '\n\n' + lead + blocks.join('\n\n') + '\n\n';
        }

        if (flavor.tables === 'html') {
          const lines = grid.map(row => '<tr>' + row.filter(Boolean).map(cell => {
            const tag = cell.nodeName.toLowerCase();
            const attrs = ['colspan', 'rowspan'].filter(a => span(cell, a) > 1).map(a => ` ${a}="${span(cell, a)}"`).join('');
            return `<${tag}${attrs}>${cleanInlineHtml(cell).trim()}</${tag}>`;
          }).join('') + '</tr>');
          return '\n\n' + lead + '<table>\n' + lines.join('\n') + '\n</table>\n\n';
        }

        // The first row is the header, whether or not it was marked up as one:
        // a pipe table cannot do without.
        const lines = grid
          .map(row => row.map(cell => cellLine(text(cell))))
          .filter((cells, i) => i === 0 || cells.some(Boolean))
          .map(cells => '| ' + cells.map(c => c || ' ').join(' | ') + ' |');
        const aligns = owner[0].map(cellAlignment);
        lines.splice(1, 0, '| ' + aligns.join(' | ') + ' |');
        return '\n\n' + lead + lines.join('\n') + '\n\n';
      },
    });

    return td;
  }

  /** Writes the hard-break placeholders in the flavor's syntax, dropping those that would render as stray characters. */
  function finishLineBreaks(md, marker) {
    const br = ctx.br;
    // Blank apart from quote markers and placeholders.
    const blankish = line => line === undefined || /^[\s>]*$/.test(line.replaceAll(br, ''));
    const lines = md.split('\n');
    return lines.map((line, i) => {
      if (!line.includes(br)) return line;
      const text = line.replaceAll(br, '').trimEnd();
      // A break that only separates blocks, or two stacked into a blank line, is a paragraph break.
      if (blankish(line) || blankish(lines[i + 1]) || !line.endsWith(br)) return text;
      return text + marker;
    }).join('\n');
  }

  function convert(html, { flavor: flavorId = 'gfm', asciiPunctuation = false, baseUrl = '' } = {}) {
    const source = String(html ?? '');
    if (!source.trim()) return '';
    const id = FLAVOR_OPTS[flavorId] ? flavorId : 'gfm';
    if (!services.has(id)) services.set(id, buildService(id));

    const body = parse(source).body;
    cleanDom(body, { ascii: asciiPunctuation, baseUrl });

    // Checked against the parsed text too: `&#xE000;` is not in the source as a character.
    ctx.br = unusedPrivateUseCharacter(source + body.textContent);
    ctx.cells = new WeakMap();
    ctx.captions = new WeakMap();
    let md = services.get(id).turndown(body);
    md = finishLineBreaks(md, FLAVOR_OPTS[id].br);
    return prettifyMarkdown(md);
  }

  return { convert };
}
