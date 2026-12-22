// Shared utilities. Everything except the DOM helpers at the bottom
// (downloadFile, copyText, toast) is pure and runs under Node for the tests.

// ── Debounce ──
export function debounce(fn, ms) {
  let t;
  const debounced = (...args) => { clearTimeout(t); t = setTimeout(() => fn(...args), ms); };
  debounced.cancel = () => clearTimeout(t);
  return debounced;
}

// ── Escape HTML (text and attribute values) ──
export function escapeHtml(s) {
  return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

// ── URL scheme allowlist (blocks javascript:, data:, vbscript:, file:, …) ──
const SAFE_URL_SCHEMES = new Set(['http', 'https', 'mailto', 'tel', 'ftp', 'sftp']);
// Browsers ignore tabs, newlines and other control characters inside a URL's
// scheme ("java\tscript:"), so they are removed before the scheme is tested.
const RE_URL_IGNORED = /[\u0000- \u007f-\u009f​﻿]/g;

export function urlScheme(url) {
  const m = String(url ?? '').replace(RE_URL_IGNORED, '').match(/^([a-zA-Z][a-zA-Z0-9+.-]*):/);
  return m ? m[1].toLowerCase() : '';
}

export function sanitizeUrl(url) {
  if (!url) return '';
  const trimmed = String(url).trim();
  const scheme = urlScheme(trimmed);
  if (!scheme) return trimmed; // relative path, anchor or protocol-relative
  return SAFE_URL_SCHEMES.has(scheme) ? trimmed : '';
}

// ── URL share (compress markdown → URL hash) ──
const SHARE_PREFIX = '#share/';
const SHARE_PLAIN = 't:'; // marks the uncompressed form (browsers without CompressionStream)
export const SHARE_MAX_BYTES = 5 * 1024 * 1024;

function bytesToBase64Url(bytes) {
  let bin = '';
  // Chunked: spreading a large array into String.fromCharCode overflows the stack.
  for (let i = 0; i < bytes.length; i += 0x8000) {
    bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  }
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export async function compressToURL(text) {
  if (typeof CompressionStream === 'function') {
    try {
      const stream = new Blob([text]).stream().pipeThrough(new CompressionStream('deflate-raw'));
      const bytes = new Uint8Array(await new Response(stream).arrayBuffer());
      return SHARE_PREFIX + bytesToBase64Url(bytes);
    } catch { /* fall through to the uncompressed form */ }
  }
  return SHARE_PREFIX + SHARE_PLAIN + encodeURIComponent(text);
}

/**
 * Decodes a share link. Throws when the link is malformed, or when it would
 * inflate past `maxBytes` (a few KB of URL can expand to gigabytes).
 */
export async function decompressFromURL(hash, maxBytes = SHARE_MAX_BYTES) {
  const data = String(hash).replace(/^#share\//, '');
  if (!data) return '';
  let text;
  if (data.startsWith(SHARE_PLAIN)) {
    text = decodeURIComponent(data.slice(SHARE_PLAIN.length));
  } else if (data.includes('%')) {
    text = decodeURIComponent(data); // links made before the marker existed
  } else {
    // Compressed. Anything that does not inflate is a damaged link (cut short
    // by a chat app, say), never a document: showing it would be gibberish.
    if (!/^[A-Za-z0-9_-]+$/.test(data) || typeof DecompressionStream !== 'function') {
      throw new Error('Share link is damaged');
    }
    let bytes;
    try {
      bytes = Uint8Array.from(atob(data.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
    } catch {
      throw new Error('Share link is damaged');
    }
    const reader = new Blob([bytes]).stream()
      .pipeThrough(new DecompressionStream('deflate-raw')).getReader();
    const chunks = [];
    let total = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.length;
        if (total > maxBytes) {
          reader.cancel().catch(() => {});
          throw new RangeError('Shared document is too large');
        }
        chunks.push(value);
      }
    } catch (err) {
      if (err instanceof RangeError) throw err;
      throw new Error('Share link is damaged');
    }
    const out = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) { out.set(chunk, offset); offset += chunk.length; }
    return new TextDecoder().decode(out);
  }
  if (text.length > maxBytes) throw new RangeError('Shared document is too large');
  return text;
}

// ── Decode a file of unknown encoding ──
/**
 * Bytes → text. Honours a byte-order mark, then an HTML `<meta charset>`
 * (Word saves web pages as windows-1252), then UTF-8, and falls back to
 * windows-1252 when the bytes are not valid UTF-8.
 */
export function decodeText(buffer) {
  const bytes = new Uint8Array(buffer);
  const decode = (label, fatal = false) => new TextDecoder(label, { fatal }).decode(bytes);
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) return decode('utf-8');
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return decode('utf-16le');
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return decode('utf-16be');
  const head = new TextDecoder('windows-1252').decode(bytes.subarray(0, 4096));
  const declared = head.match(/<meta[^>]+charset\s*=\s*["']?\s*([\w-]+)/i)?.[1];
  if (declared && !/^utf-?8$/i.test(declared)) {
    try { return decode(declared); } catch { /* unknown label: fall through */ }
  }
  try { return decode('utf-8', true); } catch { return decode('windows-1252'); }
}

// ── Word / char count ──
export function wordCount(text) {
  if (!text.trim()) return { words: 0, chars: 0, lines: 0 };
  return {
    words: text.trim().split(/\s+/).length,
    chars: text.length,
    lines: text.split('\n').length,
  };
}

// ── Code-aware line walking ──
// A fence may sit inside a list item or block quote, so leading whitespace
// and `>` markers are allowed in front of it.
const RE_FENCE = /^[\s>]*(`{3,}|~{3,})(.*)$/;

/**
 * Calls `visit(line, inCode, index)` for every line, where `inCode` is true
 * for fenced code blocks, fences included. Returns the mapped lines.
 */
export function mapLines(md, visit) {
  let fence = null;
  return md.split('\n').map((line, index) => {
    const m = line.match(RE_FENCE);
    if (fence) {
      const closes = m && m[1][0] === fence[0] && m[1].length >= fence.length && !m[2].trim();
      if (closes) fence = null;
      return visit(line, true, index);
    }
    if (m && !(m[1][0] === '`' && m[2].includes('`'))) {
      fence = m[1];
      return visit(line, true, index);
    }
    return visit(line, false, index);
  });
}

// An inline code span: a backtick run closed by a run of the same length.
// Backslash-escaped characters are consumed first so `\`` never opens a span.
const RE_INLINE_CODE = /\\[\s\S]|(?<!`)(`+)(?!`)[\s\S]*?(?<!`)\1(?!`)/g;

function transformProse(text, fn) {
  let out = '';
  let last = 0;
  for (const m of text.matchAll(RE_INLINE_CODE)) {
    if (!m[1]) continue; // an escaped character: part of the prose
    out += fn(text.slice(last, m.index)) + m[0];
    last = m.index + m[0].length;
  }
  return out + fn(text.slice(last));
}

/** Applies `fn` to the prose of a Markdown document, leaving code blocks and code spans alone. */
export function transformOutsideCode(md, fn) {
  const out = [];
  let prose = [];
  const flush = () => {
    if (prose.length) { out.push(transformProse(prose.join('\n'), fn)); prose = []; }
  };
  mapLines(md, (line, inCode) => {
    if (inCode) { flush(); out.push(line); } else prose.push(line);
  });
  flush();
  return out.join('\n');
}

// ── ASCII punctuation (what Pandoc's `smart` extension turns back into typography) ──
const ASCII_PUNCTUATION = [
  [/[‘’´]/g, "'"],
  [/[“”″]/g, '"'],
  [/[−•·▪]/g, '-'],
  [/[–―]/g, '--'],
  [/—/g, '---'],
  [/…/g, '...'],
  [/[  ]/g, ' '], // no-break spaces: LaTeX may reject them
];

/** Replaces typographic punctuation in a piece of plain text. */
export function toAsciiPunctuation(str) {
  return ASCII_PUNCTUATION.reduce((s, [re, to]) => s.replace(re, to), str);
}

/** Replaces typographic punctuation with ASCII in a Markdown document, outside code. */
export function smartTypography(md) {
  return transformOutsideCode(md, toAsciiPunctuation);
}

// ── Prettify markdown ──
const RE_ATX = /^#{1,6}(?: |$)/;

/**
 * Normalises spacing: one blank line at most, a blank line around ATX
 * headings, no trailing whitespace. Code blocks are left untouched and a
 * two-space hard line break is kept (as exactly two spaces).
 */
export function prettifyMarkdown(md) {
  const lines = mapLines(md.replace(/\r\n?/g, '\n'), (line, inCode) => ({ line, inCode }));
  const out = [];
  const lastIsBlank = () => out.length === 0 || out[out.length - 1] === '';
  lines.forEach(({ line, inCode }, i) => {
    if (inCode) { out.push(line); return; }
    const next = lines[i + 1];
    const hardBreak = / {2,}$/.test(line) && line.trim() !== '' && next && !next.inCode && next.line.trim() !== '';
    const cur = line.trimEnd() + (hardBreak ? '  ' : '');
    if (cur === '') {
      if (!lastIsBlank()) out.push('');
      return;
    }
    const isHeading = RE_ATX.test(cur);
    if (isHeading && !lastIsBlank()) out.push('');
    out.push(cur);
    if (isHeading && next && (next.inCode || next.line.trim() !== '')) out.push('');
  });
  while (out.length && out[out.length - 1] === '') out.pop();
  return out.join('\n');
}

// ── Pipe tables ──
const escapeCell = s => String(s ?? '').replace(/\r?\n/g, '<br>').replace(/\|/g, '\\|');

/** Rows (first row is the header) → an aligned pipe table. */
export function rowsToMarkdown(data, alignments = []) {
  if (!data.length) return '';
  const maxCols = Math.max(...data.map(r => r.length));
  const rows = data.map(r => Array.from({ length: maxCols }, (_, ci) => escapeCell(r[ci])));
  const colW = Array.from({ length: maxCols }, (_, ci) => Math.max(3, ...rows.map(r => r[ci].length)));
  const pad = (s, w) => s + ' '.repeat(Math.max(0, w - s.length));
  const lines = rows.map(row => '| ' + row.map((c, ci) => pad(c, colW[ci])).join(' | ') + ' |');
  const seps = colW.map((w, ci) => {
    const a = alignments[ci] || 'left';
    const d = '-'.repeat(w);
    return a === 'right' ? d.slice(0, -1) + ':' : a === 'center' ? ':' + d.slice(1, -1) + ':' : d;
  });
  lines.splice(1, 0, '| ' + seps.join(' | ') + ' |');
  return lines.join('\n');
}

function splitTableRow(line) {
  let s = line.trim();
  if (s.startsWith('|')) s = s.slice(1);
  if (s.endsWith('|') && !s.endsWith('\\|')) s = s.slice(0, -1);
  const cells = [];
  let cur = '';
  for (let i = 0; i < s.length; i++) {
    if (s[i] === '\\' && s[i + 1] === '|') { cur += '|'; i++; }
    else if (s[i] === '|') { cells.push(cur.trim()); cur = ''; }
    else cur += s[i];
  }
  cells.push(cur.trim());
  return cells.map(c => c.replace(/<br\s*\/?>/gi, '\n'));
}

/** A pipe table → `{ rows, alignments }`. The delimiter row sets the alignments. */
export function parsePipeTable(text) {
  const rows = [];
  let alignments = [];
  for (const line of String(text).split('\n')) {
    if (!line.includes('|')) continue;
    const cells = splitTableRow(line);
    if (cells.length && cells.every(c => /^:?-+:?$/.test(c))) {
      // Only the row under the header is the delimiter: a body row of dashes is data.
      if (rows.length <= 1 && !alignments.length) {
        alignments = cells.map(c =>
          c.startsWith(':') && c.endsWith(':') ? 'center' : c.endsWith(':') ? 'right' : 'left');
        continue;
      }
    }
    rows.push(cells);
  }
  return { rows, alignments };
}

/**
 * Finds the pipe tables of a document: `{ start, end, text }` per table, as
 * character offsets. A table is a header row directly followed by a
 * delimiter row, plus the rows after it. Code blocks are skipped.
 */
export function findPipeTables(md) {
  const lines = [];
  let offset = 0;
  mapLines(md, (line, inCode) => {
    lines.push({ line, inCode, start: offset });
    offset += line.length + 1;
  });
  const isRow = l => l && !l.inCode && l.line.includes('|') && l.line.trim() !== '';
  const isDelimiter = l => isRow(l) && splitTableRow(l.line).every(c => /^:?-+:?$/.test(c));
  const tables = [];
  for (let i = 0; i + 1 < lines.length; i++) {
    if (!isRow(lines[i]) || isDelimiter(lines[i]) || !isDelimiter(lines[i + 1])) continue;
    let last = i + 1;
    while (isRow(lines[last + 1])) last++;
    const start = lines[i].start;
    const end = lines[last].start + lines[last].line.length;
    tables.push({ start, end, text: md.slice(start, end) });
    i = last;
  }
  return tables;
}

// ── Formatter ──
// Two trailing spaces are a hard line break, not stray whitespace.
const trimTrailing = line => {
  const trimmed = line.trimEnd();
  return trimmed && line.length - trimmed.length === 2 && line.endsWith('  ') ? line : trimmed;
};
const outsideCode = (md, fn) => mapLines(md, (line, inCode) => (inCode ? line : fn(line))).join('\n');

export const FORMAT_DEFAULTS = {
  normalize: true, blanks: true, trailing: true, listMarkers: false, ascii: false, finalNewline: true,
};

/** Applies the chosen clean-ups. Fenced code is never touched. */
export function formatMarkdown(md, options = {}) {
  const opts = { ...FORMAT_DEFAULTS, ...options };
  // Front matter is YAML, with its own rules for blank lines and `#`: only the body is formatted.
  const head = md.slice(0, frontMatterLength(md));
  if (head) {
    const body = md.slice(head.length);
    const formatted = formatMarkdown(body, options);
    return head + (/^\r?\n/.test(body) && formatted.trim() ? '\n' : '') + formatted;
  }
  let out = md;
  if (opts.trailing) out = outsideCode(out, trimTrailing);
  if (opts.normalize) out = prettifyMarkdown(out);
  if (opts.blanks) {
    const kept = [];
    let prevBlank = false;
    mapLines(out, (line, inCode) => {
      const blank = !inCode && line.trim() === '';
      if (!(blank && prevBlank)) kept.push(line);
      prevBlank = blank;
    });
    out = kept.join('\n');
  }
  if (opts.listMarkers) out = outsideCode(out, line => line.replace(/^(\s*)[*+](\s)/, '$1-$2'));
  if (opts.ascii) out = smartTypography(out);
  if (opts.finalNewline && out && !out.endsWith('\n')) out += '\n';
  return out;
}

/** Style hints: `{ line (1-based), msg }`. Fenced code is skipped. */
export function lintMarkdown(md) {
  const hints = [];
  const headings = new Set();
  const skip = md.slice(0, frontMatterLength(md)).split('\n').length - 1; // front matter is not Markdown
  mapLines(md, (l, inCode, i) => {
    if (inCode || i < skip) return;
    const heading = l.match(/^(#{1,6})\s+(.+)/);
    if (heading) {
      const text = heading[2].trim();
      if (headings.has(text)) hints.push({ line: i + 1, msg: `Duplicate heading: "${text}"` });
      headings.add(text);
    }
    if (/https?:\/\/[^\s)>]+/.test(l) && !/\]\(<?https?:|<https?:|^ {0,3}\[[^\]]+\]:/.test(l) && !/^(?: {4}|\t)/.test(l)) {
      hints.push({ line: i + 1, msg: 'Bare URL - wrap it in <…> or [text](url)' });
    }
    if (trimTrailing(l) !== l) hints.push({ line: i + 1, msg: 'Trailing whitespace' });
    if (/^#{1,6}[^#\s]/.test(l)) hints.push({ line: i + 1, msg: 'Heading needs a space after #' });
  });
  return hints;
}

// ── Inline Markdown → plain text (for heading text and slugs) ──
export function stripInlineMarkdown(s) {
  // Park backslash escapes so an escaped `\*` is not read as emphasis.
  const escaped = [];
  const parked = String(s).replace(/\\([\\`*_{}[\]()#+\-.!<>~|])/g, (_, c) => {
    escaped.push(c);
    return `\ue000${escaped.length - 1}\ue001`;
  });
  return parked
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]*)\]\[[^\]]*\]/g, '$1')
    .replace(/<\/?[a-zA-Z][^>]*>/g, '')
    .replace(/(`+)(.+?)\1/g, '$2')
    .replace(/(\*\*|__)(.+?)\1/g, '$2')
    .replace(/\*(.+?)\*/g, '$1')
    .replace(/(?<![\p{L}\p{N}])_(.+?)_(?![\p{L}\p{N}])/gu, '$1')
    .replace(/~~(.+?)~~/g, '$1')
    .replace(/\ue000(\d+)\ue001/g, (_, i) => escaped[Number(i)])
    .trim();
}

// ── GitHub heading slug (as github-slugger does it) ──
export function slugify(text) {
  return String(text).trim().toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}\p{Pc}\- ]/gu, '')
    .replace(/ /g, '-');
}

// ── Extract headings from markdown ──
const RE_FRONT_MATTER = /^﻿?---\r?\n([\s\S]*?)\r?\n(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/;

/**
 * The front matter block at the top of a document, or null.
 *
 * `---` is also a horizontal rule, so two rules with prose between them look
 * just like a front matter block. It only is one when what it holds reads as
 * YAML: it starts at once, has at least one `key:` line, and every other
 * line is a list item, a comment, or indented under one.
 */
function matchFrontMatter(md) {
  const match = String(md).match(RE_FRONT_MATTER);
  if (!match) return null;
  const lines = match[1].split(/\r?\n/);
  if (!lines[0].trim()) return null;
  const isKey = l => /^[^\s#:-][^:]*:(\s|$)/.test(l) || /^(["']).+\1\s*:(\s|$)/.test(l);
  const fits = l => !l.trim() || isKey(l) || /^\s/.test(l) || /^-(\s|$)/.test(l) || l.startsWith('#');
  return lines.some(isKey) && lines.every(fits) ? match : null;
}

export function extractHeadings(md) {
  const headings = [];
  const seen = new Map();
  const add = (level, raw) => {
    const text = stripInlineMarkdown(raw);
    if (!text) return;
    const base = slugify(text);
    let slug = base;
    let n = seen.get(base) ?? 0;
    while (seen.has(slug)) slug = base + '-' + ++n;
    seen.set(base, n);
    seen.set(slug, seen.get(slug) ?? 0);
    headings.push({ level, text, slug, line });
  };
  const fm = matchFrontMatter(md);
  const body = fm ? md.slice(fm[0].length) : md;
  // `line` is the heading's line in the whole document (0-based), front matter included.
  const firstLine = fm ? fm[0].split('\n').length - 1 : 0;
  let line = 0;
  let prev = '';
  mapLines(body.replace(/\r\n?/g, '\n'), (text, inCode, index) => {
    line = firstLine + index;
    if (inCode) { prev = ''; return; }
    const atx = text.match(/^ {0,3}(#{1,6})[ \t]+(.*?)(?:[ \t]+#+)?[ \t]*$/);
    if (atx) { add(atx[1].length, atx[2]); prev = ''; return; }
    const setext = text.match(/^ {0,3}(=+|-+)[ \t]*$/);
    if (setext && prev.trim() && !/^\s*([>|#]|[-*+] |\d+[.)] )/.test(prev)) {
      line -= 1; // the heading is the line above its underline
      add(setext[1][0] === '=' ? 1 : 2, prev.trim());
      prev = '';
      return;
    }
    prev = text;
  });
  return headings;
}

/** Character offset at which line `line` (0-based) starts. */
export function offsetOfLine(text, line) {
  let offset = 0;
  for (let i = 0; i < line; i++) {
    const next = text.indexOf('\n', offset);
    if (next === -1) return text.length;
    offset = next + 1;
  }
  return offset;
}

/** Headings → a nested Markdown list. */
export function buildToc(headings, { minDepth = 1, maxDepth = 6, indent = '  ', links = true, numbered = false } = {}) {
  const shown = headings.filter(h => h.level >= minDepth && h.level <= maxDepth);
  if (!shown.length) return '';
  const top = Math.min(...shown.map(h => h.level));
  const counters = {};
  return shown.map(h => {
    let marker = '- ';
    if (numbered) {
      counters[h.level] = (counters[h.level] || 0) + 1;
      for (const k of Object.keys(counters)) if (+k > h.level) delete counters[k];
      marker = counters[h.level] + '. ';
    }
    // Heading text is plain text here: brackets must not end the link early.
    const label = h.text.replace(/([\\[\]])/g, '\\$1');
    return indent.repeat(h.level - top) + marker + (links ? `[${label}](#${h.slug})` : label);
  }).join('\n');
}

/** Length of the front matter block at the top of `md` (0 when there is none). */
export function frontMatterLength(md) {
  return matchFrontMatter(md)?.[0].length ?? 0;
}

// ── Parse links from markdown ──
const LINK_TEXT = String.raw`((?:[^\[\]\\]|\\.|\[[^\]]*\](?:\([^)]*\))?)*)`;
const LINK_DEST = String.raw`\(\s*(<[^>\n]*>|(?:[^\s()\\]|\\.|\([^\s()]*\))*)(?:\s+(?:"[^"]*"|'[^']*'|\([^)]*\)))?\s*\)`;
const RE_IMG_LINK = new RegExp('!\\[' + LINK_TEXT + '\\]' + LINK_DEST, 'g');
const RE_INLINE_LINK = new RegExp('(?<!!)\\[' + LINK_TEXT + '\\]' + LINK_DEST, 'g');
const RE_REF_LINK = /^ {0,3}\[((?!\^)[^\]]+)\]:[ \t]*<?([^\s>]+)>?(?:[ \t]+(?:"[^"]*"|'[^']*'|\([^)]*\)))?[ \t]*$/gm;
const RE_AUTOLINK = /<((?:https?|ftp|mailto):[^\s<>]+)>/g;
const RE_BARE_URL = /(?<![\w/:.@-])https?:\/\/[^\s<>()[\]"'`]*[^\s<>()[\]"'`.,;:!?]/g;

const cleanDest = url => url.trim().replace(/^<|>$/g, '').replace(/\\([()\\])/g, '$1');

export function extractLinks(md) {
  // Code is not prose: blank it out, keeping every other character in place.
  const blank = s => s.replace(/[^\n]/g, ' ');
  let text = mapLines(String(md), (line, inCode) => (inCode ? blank(line) : line)).join('\n');
  text = text.replace(RE_INLINE_CODE, m => (m[0] === '\\' ? m : blank(m)));

  const found = [];
  const collect = (re, make, mask = true) => {
    text = text.replace(re, (...args) => {
      const offset = args[args.length - 2];
      found.push({ offset, ...make(args) });
      return mask ? blank(args[0]) : args[0];
    });
  };
  // Images are not masked: an image may sit inside a link's text.
  collect(RE_IMG_LINK, m => ({ text: m[1], url: cleanDest(m[2]), type: 'image', raw: m[0] }), false);
  collect(RE_INLINE_LINK, m => ({ text: m[1], url: cleanDest(m[2]), type: 'inline', raw: m[0] }));
  text = text.replace(RE_IMG_LINK, blank);
  collect(RE_REF_LINK, m => ({ text: m[1], url: m[2], type: 'reference', raw: m[0] }));
  collect(RE_AUTOLINK, m => ({ text: '', url: m[1], type: 'inline', raw: m[0] }));
  collect(RE_BARE_URL, m => ({ text: '', url: m[0], type: 'inline', raw: m[0] }));
  // `offset` is where the link's source (`raw`) starts in the document.
  return found.sort((a, b) => a.offset - b.offset);
}

// ── YAML front matter (the flat subset static-site front matter uses) ──
// Nested maps and other structures this editor cannot represent are kept
// verbatim as `{ __yaml: '<indented block>' }` so a round trip never loses them.
export const isRawYaml = v => v !== null && typeof v === 'object' && !Array.isArray(v) && typeof v.__yaml === 'string';

const RE_NUMBER = /^-?(?:0|[1-9]\d*)(?:\.\d+)?$/;

function stripComment(raw) {
  // An unquoted scalar's comment starts at " #".
  const i = raw.search(/\s#/);
  return i === -1 ? raw : raw.slice(0, i);
}

function parseScalar(raw) {
  let v = raw.trim();
  if (v.startsWith('"')) {
    const m = v.match(/^"((?:[^"\\]|\\.)*)"/);
    if (m) {
      return m[1].replace(/\\(.)/g, (_, c) => ({ n: '\n', t: '\t', r: '\r', 0: '\0' }[c] ?? c));
    }
  }
  if (v.startsWith("'")) {
    const m = v.match(/^'((?:[^']|'')*)'/);
    if (m) return m[1].replace(/''/g, "'");
  }
  v = stripComment(v).trim();
  if (v === '' || v === '~' || v === 'null') return '';
  if (v === 'true') return true;
  if (v === 'false') return false;
  // Only when writing the number back gives the same text: 1.0 and
  // 12345678901234567890 would otherwise come out as 1 and …000.
  if (RE_NUMBER.test(v) && String(Number(v)) === v) return Number(v);
  return v;
}

function parseInlineArray(raw) {
  const inner = raw.slice(1, -1).trim();
  if (!inner) return [];
  const items = [];
  let buf = '';
  let quote = null;
  for (let i = 0; i < inner.length; i++) {
    const c = inner[i];
    if (quote) {
      if (c === quote && inner[i - 1] !== '\\') quote = null;
      buf += c;
    } else if (c === '"' || c === "'") {
      quote = c;
      buf += c;
    } else if (c === ',') {
      items.push(parseScalar(buf));
      buf = '';
    } else {
      buf += c;
    }
  }
  if (buf.trim()) items.push(parseScalar(buf));
  return items;
}

const isIndented = line => /^[ \t]+\S/.test(line);
const isBlankLine = line => line.trim() === '';

/**
 * Front matter as an ordered list of entries, each with the exact source it
 * came from: `{ key, value, raw }` for a field, `{ raw }` for a comment or
 * any other line. Keeping `raw` lets an editor write back, untouched, every
 * field the user did not change.
 */
export function parseFrontMatterEntries(content) {
  const match = matchFrontMatter(content);
  if (!match) return { entries: [], body: content };
  const body = content.slice(match[0].length);
  const entries = [];
  const lines = match[1].split(/\r?\n/);
  let i = 0;

  /** Collects the block that belongs to the key on the line before `i`. */
  const takeBlock = (allowFlushItems) => {
    const block = [];
    while (i < lines.length) {
      const l = lines[i];
      const belongs = isIndented(l) || (allowFlushItems && /^-(\s|$)/.test(l)) ||
        (isBlankLine(l) && block.length > 0);
      if (!belongs) break;
      block.push(l);
      i++;
    }
    while (block.length && isBlankLine(block[block.length - 1])) { block.pop(); i--; }
    return block;
  };

  const unclosed = (val, open, close) => val.startsWith(open) && !stripComment(val).trim().endsWith(close);

  while (i < lines.length) {
    const first = i;
    const line = lines[i];
    const kv = line.match(/^([^\s#:][^:]*?)\s*:(?:\s+(.*))?$/);
    if (!kv) { entries.push({ raw: line }); i++; continue; }
    const key = kv[1].trim().replace(/^(["'])(.*)\1$/, '$2');
    const val = (kv[2] ?? '').trim();
    i++;
    let value;

    const blockScalar = val.match(/^([|>])([+-]?)\d*\s*(?:#.*)?$/);
    if (blockScalar) {
      const block = takeBlock(false);
      const indent = Math.min(...block.filter(l => !isBlankLine(l)).map(l => l.match(/^[ \t]*/)[0].length));
      const text = block.map(l => l.slice(Number.isFinite(indent) ? indent : 0));
      value = blockScalar[1] === '|'
        ? text.join('\n')
        : text.join('\n').replace(/([^\n])\n(?!\n)/g, '$1 ').replace(/\n\n/g, '\n');
      if (blockScalar[2] !== '-' && value) value += '\n';
    } else if (val === '' || val.startsWith('#')) {
      const block = takeBlock(true);
      if (!block.length) value = '';
      else {
        const content = block.filter(l => !isBlankLine(l) && !/^\s*#/.test(l));
        const items = content.map(l => l.match(/^\s*-\s+(.*)$|^\s*-$/));
        const flatList = items.every(Boolean) &&
          items.every(m => !/^[^"'[{][^:]*:(\s|$)/.test(m[1] ?? '') && !/^[[{|>]/.test(m[1] ?? ''));
        value = flatList ? items.map(m => parseScalar(m[1] ?? '')) : { __yaml: block.join('\n') };
      }
    } else if (unclosed(val, '[', ']') || unclosed(val, '{', '}') ||
               (/^["']/.test(val) && !new RegExp(`^${val[0]}.*${val[0]}\\s*(#.*)?$`).test(val))) {
      // A value that runs on over the next lines: kept as written.
      const block = takeBlock(false);
      value = { __yaml: [val, ...block].join('\n') };
    } else if (val.startsWith('[')) {
      value = parseInlineArray(stripComment(val).trim());
    } else if (val.startsWith('{')) {
      value = { __yaml: val };
    } else {
      value = parseScalar(val);
    }
    entries.push({ key, value, raw: lines.slice(first, i).join('\n') });
  }
  return { entries, body };
}

export function parseFrontMatter(content) {
  const { entries, body } = parseFrontMatterEntries(content);
  const data = {};
  for (const entry of entries) if (entry.key !== undefined) data[entry.key] = entry.value;
  return { data, body };
}

// A plain (unquoted) scalar would be misread if it looks like another type or
// starts with / contains YAML syntax.
const RE_AMBIGUOUS = /^(?:true|false|null|~|yes|no|on|off|-?(?:0|[1-9]\d*)(?:\.\d+)?|[-+]?\.(?:inf|nan)|0[xo][0-9a-f]+)$/i;
const RE_NEEDS_QUOTE = /^[\s[\]{},&*!|>'"%@`#?-]|^:|:(\s|$)|\s#|[\n\r\t\\"]|\s$/;

function quoteString(s) {
  return '"' + s.replace(/\\/g, '\\\\').replace(/"/g, '\\"')
    .replace(/\n/g, '\\n').replace(/\r/g, '\\r').replace(/\t/g, '\\t') + '"';
}

function serializeScalar(v) {
  if (v === null || v === undefined) return '';
  if (typeof v === 'boolean') return String(v);
  if (typeof v === 'number') return Number.isFinite(v) ? String(v) : quoteString(String(v));
  const s = String(v);
  if (s === '' || RE_AMBIGUOUS.test(s) || RE_NEEDS_QUOTE.test(s)) return quoteString(s);
  return s;
}

const serializeKey = k => (/^[\w.-]+$/.test(k) ? k : quoteString(k));

/** One field as YAML lines. */
function serializeField(k, v) {
  const key = serializeKey(k);
  if (isRawYaml(v)) {
    return [/^\s/.test(v.__yaml) || v.__yaml.startsWith('-') ? `${key}:\n${v.__yaml}` : `${key}: ${v.__yaml}`];
  }
  if (Array.isArray(v)) {
    return v.length ? [`${key}:`, ...v.map(item => `  - ${serializeScalar(item)}`)] : [`${key}: []`];
  }
  if (typeof v === 'string' && v.includes('\n') && !/^\s|[ \t]\n|[ \t]$|\r|\n\n$/.test(v)) {
    // A literal block keeps multi-line text readable.
    const keep = v.endsWith('\n');
    const text = keep ? v.slice(0, -1) : v;
    return [`${key}: |${keep ? '' : '-'}`, ...text.split('\n').map(l => (l ? '  ' + l : ''))];
  }
  return [`${key}: ${serializeScalar(v)}`];
}

export function serializeFrontMatter(data) {
  return ['---', ...Object.entries(data).flatMap(([k, v]) => serializeField(k, v)), '---'].join('\n');
}

/**
 * Entries (see parseFrontMatterEntries) → a front matter block. An entry
 * that still has its `raw` source is written back exactly as it was; one
 * without (new, or edited) is serialized from its value.
 */
export function serializeFrontMatterEntries(entries) {
  const lines = entries.flatMap(e => {
    if (e.raw !== undefined) return [e.raw];
    return e.key?.trim() ? serializeField(e.key.trim(), e.value) : [];
  });
  return ['---', ...lines, '---'].join('\n');
}

// ── Myers diff (line-level) ──
/**
 * Returns `{ ops, aLines, bLines }` where each op is `{ type: 'eq'|'del'|'ins', a?, b? }`.
 * Memory and time are bounded: the common head and tail are skipped, and a
 * middle that needs more than `maxEdits` edits falls back to a positional
 * comparison instead of exhausting the tab's memory.
 */
export function diffLines(a, b, { maxEdits } = {}) {
  const aLines = a.split('\n');
  const bLines = b.split('\n');

  let head = 0;
  while (head < aLines.length && head < bLines.length && aLines[head] === bLines[head]) head++;
  let endA = aLines.length;
  let endB = bLines.length;
  while (endA > head && endB > head && aLines[endA - 1] === bLines[endB - 1]) { endA--; endB--; }

  const ops = [];
  for (let i = 0; i < head; i++) ops.push({ type: 'eq', a: i, b: i });
  const size = (endA - head) + (endB - head);
  const limit = maxEdits ?? Math.min(3000, Math.max(200, Math.floor(3e7 / (size + 1))));
  const middle = myers(aLines, bLines, head, endA, head, endB, limit) ??
    positionalDiff(aLines, bLines, head, endA, head, endB);
  for (const op of middle) ops.push(op);
  for (let i = 0; endA + i < aLines.length; i++) ops.push({ type: 'eq', a: endA + i, b: endB + i });
  return { ops, aLines, bLines };
}

function myers(aLines, bLines, a0, a1, b0, b1, limit) {
  const n = a1 - a0;
  const m = b1 - b0;
  if (n === 0 && m === 0) return [];
  const max = Math.min(n + m, limit);
  const size = 2 * max + 3;
  const offset = max + 1;
  const v = new Int32Array(size);
  const trace = [];

  for (let d = 0; d <= max; d++) {
    // Only diagonals -d-1 … d+1 are read at step d, so snapshot just that window.
    trace.push(v.slice(offset - d - 1, offset + d + 2));
    for (let k = -d; k <= d; k += 2) {
      let x = (k === -d || (k !== d && v[offset + k - 1] < v[offset + k + 1]))
        ? v[offset + k + 1]
        : v[offset + k - 1] + 1;
      let y = x - k;
      while (x < n && y < m && aLines[a0 + x] === bLines[b0 + y]) { x++; y++; }
      v[offset + k] = x;
      if (x >= n && y >= m) return backtrack(trace, n, m, a0, b0);
    }
  }
  return null; // more than `limit` edits
}

function backtrack(trace, n, m, a0, b0) {
  const ops = [];
  let x = n;
  let y = m;
  for (let d = trace.length - 1; d >= 0; d--) {
    const snap = trace[d];
    const at = k => snap[k + d + 1];
    const k = x - y;
    const prevK = (k === -d || (k !== d && at(k - 1) < at(k + 1))) ? k + 1 : k - 1;
    const prevX = at(prevK);
    const prevY = prevX - prevK;
    while (x > prevX && y > prevY) { x--; y--; ops.push({ type: 'eq', a: a0 + x, b: b0 + y }); }
    if (d > 0) {
      if (x > prevX) { x--; ops.push({ type: 'del', a: a0 + x }); }
      else { y--; ops.push({ type: 'ins', b: b0 + y }); }
    }
  }
  return ops.reverse();
}

function positionalDiff(aLines, bLines, a0, a1, b0, b1) {
  const ops = [];
  const len = Math.max(a1 - a0, b1 - b0);
  for (let i = 0; i < len; i++) {
    const ai = a0 + i;
    const bi = b0 + i;
    if (ai < a1 && bi < b1) {
      if (aLines[ai] === bLines[bi]) ops.push({ type: 'eq', a: ai, b: bi });
      else { ops.push({ type: 'del', a: ai }); ops.push({ type: 'ins', b: bi }); }
    } else if (ai < a1) ops.push({ type: 'del', a: ai });
    else ops.push({ type: 'ins', b: bi });
  }
  return ops;
}

// ── CSV cell (quoted; neutralises spreadsheet formula injection) ──
export function csvCell(value) {
  let s = String(value ?? '');
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
  return '"' + s.replace(/"/g, '""') + '"';
}

// ── Format relative time ──
export function relTime(ts) {
  const s = Math.round((Date.now() - ts) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return Math.floor(s / 60) + 'm ago';
  if (s < 86400) return Math.floor(s / 3600) + 'h ago';
  return Math.floor(s / 86400) + 'd ago';
}

// ════════════════════════════ DOM helpers ════════════════════════════

// ── Download file ──
export function downloadFile(filename, content, mime = 'text/markdown;charset=utf-8') {
  const url = URL.createObjectURL(new Blob([content], { type: mime }));
  const a = Object.assign(document.createElement('a'), { href: url, download: filename });
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

// ── Copy to clipboard with fallback. Resolves to whether the copy worked. ──
export async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const ta = Object.assign(document.createElement('textarea'), { value: text });
    ta.setAttribute('readonly', '');
    ta.style.cssText = 'position:fixed;top:0;left:0;opacity:0';
    document.body.appendChild(ta);
    ta.select();
    let ok = false;
    try { ok = document.execCommand('copy'); } catch { ok = false; }
    ta.remove();
    return ok;
  }
}

// ── Toast helper. `action` = { label, onClick } adds a button (e.g. Undo). ──
export function toast(message, type = 'default', duration = 2500, action = null) {
  const container = document.getElementById('toastContainer');
  if (!container) return;
  const el = document.createElement('div');
  el.className = 'toast toast-' + type;
  el.setAttribute('role', type === 'error' ? 'alert' : 'status');
  const text = document.createElement('span');
  text.textContent = message;
  el.appendChild(text);
  if (type === 'success') el.style.setProperty('--toast-accent', 'var(--success)');
  else if (type === 'warn') el.style.setProperty('--toast-accent', 'var(--warning)');
  else if (type === 'error') el.style.setProperty('--toast-accent', 'var(--danger)');

  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    el.style.animation = 'toast-out 200ms var(--ease-io) both';
    setTimeout(() => el.remove(), 210);
  };
  if (action) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'toast-action';
    btn.textContent = action.label;
    btn.addEventListener('click', () => { close(); action.onClick(); });
    el.appendChild(btn);
  }
  container.appendChild(el);
  setTimeout(close, duration);
}
