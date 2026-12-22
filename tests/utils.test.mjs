// Run with: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  smartTypography, prettifyMarkdown, slugify, extractHeadings, stripInlineMarkdown,
  extractLinks, parseFrontMatter, serializeFrontMatter, isRawYaml, wordCount, diffLines,
  sanitizeUrl, urlScheme, escapeHtml, compressToURL, decompressFromURL,
  rowsToMarkdown, parsePipeTable, transformOutsideCode, csvCell, decodeText,
  findPipeTables, formatMarkdown, lintMarkdown, buildToc, offsetOfLine, frontMatterLength,
  parseFrontMatterEntries, serializeFrontMatterEntries,
} from '../shared/utils.js';

// ── Punctuation ──

test('smartTypography converts unicode punctuation', () => {
  assert.equal(smartTypography('“hello” — ’world’ …'), '"hello" --- \'world\' ...');
});

test('smartTypography leaves code blocks and code spans alone', () => {
  const md = '“a” `“b”`\n\n```\n“c” — d\n```\n\n“e”';
  assert.equal(smartTypography(md), '"a" `“b”`\n\n```\n“c” — d\n```\n\n"e"');
});

test('transformOutsideCode: an escaped backtick does not open a code span', () => {
  assert.equal(transformOutsideCode('a \\` b ` c', s => s.toUpperCase()), 'A \\` B ` C');
});

test('transformOutsideCode handles fences inside lists, quotes and with tildes', () => {
  const md = '- x\n  ```js\n  keep me\n  ```\n> ~~~\n> keep too\n> ~~~\nshout';
  assert.equal(
    transformOutsideCode(md, s => s.toUpperCase()),
    '- X\n  ```js\n  keep me\n  ```\n> ~~~\n> keep too\n> ~~~\nSHOUT',
  );
});

// ── Prettify ──

test('prettifyMarkdown collapses blanks and pads around headings', () => {
  assert.equal(prettifyMarkdown('text\n# Heading\ncontent\n'), 'text\n\n# Heading\n\ncontent');
  assert.equal(prettifyMarkdown('\n\na\n\n\n\nb\n\n'), 'a\n\nb');
});

test('prettifyMarkdown never touches fenced code', () => {
  const md = 'a\n\n```sh\n# a comment, not a heading\n\n\n\nx = 1   \n```\nb';
  assert.equal(prettifyMarkdown(md), md);
});

test('prettifyMarkdown keeps a two-space hard break but trims other trailing whitespace', () => {
  assert.equal(prettifyMarkdown('a   \nb  \n\nc \t\n'), 'a  \nb\n\nc');
});

test('prettifyMarkdown normalises line endings', () => {
  assert.equal(prettifyMarkdown('a\r\nb\rc'), 'a\nb\nc');
});

// ── Slugs and headings ──

test('slugify matches GitHub', () => {
  assert.equal(slugify('Hello World!'), 'hello-world');
  assert.equal(slugify('  Multiple   Spaces  '), 'multiple---spaces');
  assert.equal(slugify('Über uns & Co.'), 'über-uns--co');
  assert.equal(slugify('日本語 の見出し'), '日本語-の見出し');
  assert.equal(slugify('snake_case-name'), 'snake_case-name');
});

test('extractHeadings dedupes slugs', () => {
  const h = extractHeadings('# Foo\n# Foo\n# Foo');
  assert.deepEqual(h.map(x => x.slug), ['foo', 'foo-1', 'foo-2']);
});

test('extractHeadings ignores code blocks and front matter, reads setext headings', () => {
  const md = '---\ntitle: x\ntags: y\n---\n# Real\n\n```sh\n# comment\n```\n\nSetext One\n===\n\nSetext Two\n---\n\n---\n\n## Closed ##';
  assert.deepEqual(
    extractHeadings(md).map(h => [h.level, h.text]),
    [[1, 'Real'], [1, 'Setext One'], [2, 'Setext Two'], [2, 'Closed']],
  );
});

test('extractHeadings uses the rendered text for the heading and its slug', () => {
  const [h] = extractHeadings('## The [API](https://e.com/x) for `my_fn` **now**');
  assert.equal(h.text, 'The API for my_fn now');
  assert.equal(h.slug, 'the-api-for-my_fn-now');
});

test('stripInlineMarkdown', () => {
  assert.equal(stripInlineMarkdown('![alt](i.png) *a* __b__ ~~c~~ <b>d</b> \\*e\\*'), 'alt a b c d *e*');
});

// ── Links ──

test('extractLinks separates inline / reference / image', () => {
  const md = '[a](u1) ![b](u2)\n[c][r1]\n\n[r1]: u3';
  const links = extractLinks(md);
  assert.deepEqual(links.map(l => [l.type, l.url]), [['inline', 'u1'], ['image', 'u2'], ['reference', 'u3']]);
  // Each link knows where its source sits, so the editor can select it.
  for (const l of links) assert.equal(md.slice(l.offset, l.offset + l.raw.length), l.raw);
});

test('extractLinks handles titles, parentheses, angle brackets and nested images', () => {
  const md = '[t](https://e.com/a "Title") [w](https://en.wikipedia.org/wiki/A_(b)) [s](<https://e.com/a b>)\n' +
    '[![badge](https://img/b.svg)](https://ci/run)';
  assert.deepEqual(extractLinks(md).map(l => [l.type, l.url]), [
    ['inline', 'https://e.com/a'],
    ['inline', 'https://en.wikipedia.org/wiki/A_(b)'],
    ['inline', 'https://e.com/a b'],
    ['inline', 'https://ci/run'],
    ['image', 'https://img/b.svg'],
  ]);
});

test('extractLinks finds autolinks and bare URLs, and skips code', () => {
  const md = 'See <https://a.example/x> and https://b.example/y.\n\n`[no](https://code.example)`\n\n```\n[no](https://fenced.example)\n```';
  assert.deepEqual(extractLinks(md).map(l => l.url), ['https://a.example/x', 'https://b.example/y']);
});

// ── Front matter ──

test('parseFrontMatter handles inline arrays and quoted strings', () => {
  const { data, body } = parseFrontMatter(`---
title: "Hello: World"
tags: [a, b, "c d"]
draft: false
count: 42
---
body content`);
  assert.equal(data.title, 'Hello: World');
  assert.deepEqual(data.tags, ['a', 'b', 'c d']);
  assert.equal(data.draft, false);
  assert.equal(data.count, 42);
  assert.equal(body, 'body content');
});

test('parseFrontMatter handles block arrays, indented or not', () => {
  assert.deepEqual(parseFrontMatter('---\ntags:\n  - one\n  - two\n---\n').data.tags, ['one', 'two']);
  assert.deepEqual(parseFrontMatter('---\ntags:\n- one\n- "two: 2"\nnext: x\n---\n').data, { tags: ['one', 'two: 2'], next: 'x' });
});

test('parseFrontMatter handles block scalars with chomping indicators', () => {
  const { data } = parseFrontMatter('---\nkeep: |\n  line one\n  line two\nstrip: |-\n  only\nfold: >-\n  a\n  b\nafter: 1\n---\n');
  assert.equal(data.keep, 'line one\nline two\n');
  assert.equal(data.strip, 'only');
  assert.equal(data.fold, 'a b');
  assert.equal(data.after, 1);
});

test('parseFrontMatter ignores comments', () => {
  const { data } = parseFrontMatter('---\n# a comment\ntitle: Post # trailing\nurl: http://e.com/#frag\n---\n');
  assert.deepEqual(data, { title: 'Post', url: 'http://e.com/#frag' });
});

test('nested YAML is kept verbatim instead of being flattened or dropped', () => {
  const src = '---\ntitle: T\nauthor:\n  name: Ann\n  links:\n    - a\nitems:\n  - name: x\n    qty: 2\nmap: {a: 1}\n---\nbody';
  const { data, body } = parseFrontMatter(src);
  assert.ok(isRawYaml(data.author) && isRawYaml(data.items) && isRawYaml(data.map));
  assert.equal(data.name, undefined);
  assert.equal(serializeFrontMatter(data) + '\n' + body, src);
});

test('serializeFrontMatter round-trips strings with special chars', () => {
  const data = { title: 'Has "quotes" and: colon', n: 5, list: ['x', 'y'] };
  const round = parseFrontMatter(serializeFrontMatter(data) + '\nbody').data;
  assert.deepEqual(round, data);
});

test('serializeFrontMatter quotes strings that would otherwise change type or meaning', () => {
  const data = {
    a: 'true', b: '123', c: 'null', d: '', e: '- dash', f: '#hash', g: ' padded ', h: 'multi\nline',
    i: 'two\nlines\n', j: [], k: ['1', 'no'], l: '[x]', m: 'tab\there', n: 'a # b', o: 'yes',
  };
  assert.deepEqual(parseFrontMatter(serializeFrontMatter(data) + '\n').data, data);
});

// ── Counting ──

test('wordCount counts words and chars', () => {
  const r = wordCount('hello world');
  assert.equal(r.words, 2);
  assert.equal(r.chars, 11);
});

// ── URLs and HTML ──

test('sanitizeUrl blocks dangerous schemes', () => {
  assert.equal(sanitizeUrl('javascript:alert(1)'), '');
  assert.equal(sanitizeUrl('JaVaScRiPt:alert(1)'), '');
  assert.equal(sanitizeUrl('data:text/html,<script>'), '');
  assert.equal(sanitizeUrl('vbscript:msgbox'), '');
  assert.equal(sanitizeUrl('file:///etc/passwd'), '');
});

test('sanitizeUrl sees through whitespace and control characters in the scheme', () => {
  assert.equal(sanitizeUrl('java\tscript:alert(1)'), '');
  assert.equal(sanitizeUrl(' \n javascript:alert(1)'), '');
  assert.equal(sanitizeUrl('java\u0000script:alert(1)'), '');
  assert.equal(urlScheme('JAVA\nSCRIPT:x'), 'javascript');
});

test('sanitizeUrl allows safe schemes and relative paths', () => {
  assert.equal(sanitizeUrl('https://example.com'), 'https://example.com');
  assert.equal(sanitizeUrl('http://example.com'), 'http://example.com');
  assert.equal(sanitizeUrl('mailto:a@b.c'), 'mailto:a@b.c');
  assert.equal(sanitizeUrl('/path/to/page'), '/path/to/page');
  assert.equal(sanitizeUrl('#anchor'), '#anchor');
  assert.equal(sanitizeUrl('./rel'), './rel');
  assert.equal(sanitizeUrl('plain-path'), 'plain-path');
});

test('escapeHtml escapes text and attribute values', () => {
  assert.equal(escapeHtml(`<img src=x onerror="a('b')">&`), '&lt;img src=x onerror=&quot;a(&#39;b&#39;)&quot;&gt;&amp;');
  assert.equal(escapeHtml(null), '');
});

test('csvCell quotes cells and defuses spreadsheet formulas', () => {
  assert.equal(csvCell('a "b"'), '"a ""b"""');
  assert.equal(csvCell('=HYPERLINK("http://evil")'), '"\'=HYPERLINK(""http://evil"")"');
  assert.equal(csvCell('+1'), '"\'+1"');
  assert.equal(csvCell('@x'), '"\'@x"');
});

// ── Share links ──

test('share link round-trips, including text large enough to overflow a naive base64 step', async () => {
  for (const text of ['# Hi\n\n“unicode” ✓ 日本語', 'x'.repeat(10), Array.from({ length: 40_000 }, (_, i) => 'line ' + i * 7919).join('\n')]) {
    const hash = await compressToURL(text);
    assert.match(hash, /^#share\/[A-Za-z0-9_-]+$/);
    assert.equal(await decompressFromURL(hash), text);
  }
});

test('share link: legacy uncompressed links still open', async () => {
  assert.equal(await decompressFromURL('#share/' + encodeURIComponent('# Old & plain')), '# Old & plain');
  assert.equal(await decompressFromURL('#share/t:' + encodeURIComponent('Marked plain')), 'Marked plain');
  assert.equal(await decompressFromURL('#share/'), '');
});

test('share link: a link cut short is reported as damaged, never shown as text', async () => {
  const hash = await compressToURL('# A document\n\nwith enough text to make the link long enough to be cut short by an app.');
  for (const cut of [1, 5, 15, 40]) {
    await assert.rejects(decompressFromURL(hash.slice(0, -cut)), /damaged/);
  }
  await assert.rejects(decompressFromURL('#share/Hello'), /damaged/);
  await assert.rejects(decompressFromURL('#share/not base64!'), /damaged/);
});

test('decodeText honours BOMs, a declared charset, and falls back to windows-1252', () => {
  const bytes = (...b) => new Uint8Array(b).buffer;
  assert.equal(decodeText(new TextEncoder().encode('café — ok').buffer), 'café — ok');
  assert.equal(decodeText(bytes(0xef, 0xbb, 0xbf, 0x68, 0x69)), 'hi');
  assert.equal(decodeText(bytes(0xff, 0xfe, 0x68, 0x00, 0x69, 0x00)), 'hi');
  // Word's "Save as Web Page": windows-1252 with a meta tag (0x92 = ’, 0xe9 = é)
  const word = [...'<meta http-equiv=Content-Type content="text/html; charset=windows-1252">It'].map(c => c.charCodeAt(0));
  assert.equal(decodeText(bytes(...word, 0x92, 0x73, 0x20, 0x63, 0x61, 0x66, 0xe9)).slice(-9), 'It’s café');
  // No declaration, not valid UTF-8
  assert.equal(decodeText(bytes(0x63, 0x61, 0x66, 0xe9)), 'café');
});

test('share link: a malformed link rejects instead of crashing the page', async () => {
  await assert.rejects(decompressFromURL('#share/%E0%A4%A'), URIError);
});

test('share link: a decompression bomb is refused', async () => {
  const hash = await compressToURL('a'.repeat(3_000_000));
  assert.ok(hash.length < 10_000);
  await assert.rejects(decompressFromURL(hash, 1_000_000), RangeError);
});

// ── Tables ──

test('rowsToMarkdown pads columns and escapes pipes and newlines', () => {
  assert.equal(
    rowsToMarkdown([['Name', 'Note'], ['a|b', 'two\nlines']], ['left', 'right']),
    '| Name | Note         |\n| ---- | -----------: |\n| a\\|b | two<br>lines |',
  );
});

test('parsePipeTable reads alignments, escaped pipes and rows without outer pipes', () => {
  const { rows, alignments } = parsePipeTable('| A | B | C |  \n|:--|:-:|--:|\n| a\\|b | x<br>y | 1 |\nplain | row | here\n\nnot a row');
  assert.deepEqual(alignments, ['left', 'center', 'right']);
  assert.deepEqual(rows, [['A', 'B', 'C'], ['a|b', 'x\ny', '1'], ['plain', 'row', 'here']]);
});

test('a table survives rowsToMarkdown → parsePipeTable', () => {
  const data = [['H|1', 'H2'], ['a\nb', '']];
  const { rows, alignments } = parsePipeTable(rowsToMarkdown(data, ['center', 'right']));
  assert.deepEqual(rows, data);
  assert.deepEqual(alignments, ['center', 'right']);
});

// ── Diff ──

const applyOps = ({ ops, aLines, bLines }) => ({
  a: ops.filter(o => o.type !== 'ins').map(o => aLines[o.a]).join('\n'),
  b: ops.filter(o => o.type !== 'del').map(o => bLines[o.b]).join('\n'),
});

test('diffLines reports insertions and deletions', () => {
  const { ops } = diffLines('a\nb\nc', 'a\nB\nc');
  assert.deepEqual(ops.map(o => o.type), ['eq', 'del', 'ins', 'eq']);
});

test('diffLines finds a minimal edit for an insertion in the middle', () => {
  const { ops } = diffLines('1\n2\n3\n4', '1\n2\nnew\n3\n4');
  assert.deepEqual(ops.map(o => o.type), ['eq', 'eq', 'ins', 'eq', 'eq']);
});

test('diffLines output always reproduces both inputs', () => {
  let seed = 42;
  const rnd = n => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) % n;
  for (let round = 0; round < 60; round++) {
    const make = () => Array.from({ length: rnd(40) }, () => 'l' + rnd(6)).join('\n');
    const a = make();
    const b = make();
    assert.deepEqual(applyOps(diffLines(a, b)), { a, b });
    assert.deepEqual(applyOps(diffLines(a, b, { maxEdits: 2 })), { a, b }); // fallback path
  }
});

test('diffLines stays bounded on large, unrelated inputs', () => {
  const a = Array.from({ length: 20_000 }, (_, i) => 'a' + i).join('\n');
  const b = Array.from({ length: 20_000 }, (_, i) => 'b' + i).join('\n');
  const started = Date.now();
  const result = diffLines(a, b);
  assert.deepEqual(applyOps(result), { a, b });
  assert.ok(Date.now() - started < 10_000);
});

// ── What the one-screen workspace reads from a document ──

test('headings know their line, with front matter and setext headings', () => {
  const md = '---\ntitle: x\n---\n# One\n\ntext\n\nTwo\n---\n\n```\n# no\n```\n### Three';
  const lines = md.split('\n');
  const headings = extractHeadings(md);
  assert.deepEqual(headings.map(h => h.text), ['One', 'Two', 'Three']);
  assert.deepEqual(headings.map(h => lines[h.line]), ['# One', 'Two', '### Three']);
  assert.equal(md.slice(offsetOfLine(md, headings[2].line)), '### Three');
  assert.equal(offsetOfLine(md, 0), 0);
  assert.equal(offsetOfLine('a\nb', 9), 3);
});

test('buildToc nests by level, escapes brackets, numbers per level', () => {
  const headings = extractHeadings('# A [x]\n## B\n## C\n### D\n# E');
  assert.equal(buildToc(headings), '- [A \\[x\\]](#a-x)\n  - [B](#b)\n  - [C](#c)\n    - [D](#d)\n- [E](#e)');
  assert.equal(buildToc(headings, { minDepth: 2, links: false, numbered: true, indent: '\t' }), '1. B\n2. C\n\t1. D');
  assert.equal(buildToc([]), '');
});

test('findPipeTables locates tables by offset and skips code and lone pipes', () => {
  const md = 'intro a | b\n\n| A | B |\n|---|:-:|\n| 1 | 2 |\n\n```\n| X |\n|---|\n```\n\nh1 | h2\n--- | ---\nc | d\ntail';
  const tables = findPipeTables(md);
  assert.deepEqual(tables.map(t => t.text), ['| A | B |\n|---|:-:|\n| 1 | 2 |', 'h1 | h2\n--- | ---\nc | d']);
  for (const t of tables) assert.equal(md.slice(t.start, t.end), t.text);
  assert.deepEqual(findPipeTables('no | table\nhere'), []);
});

test('frontMatterLength', () => {
  assert.equal(frontMatterLength('---\na: 1\n---\nbody'), 13);
  assert.equal(frontMatterLength('body\n---\na: 1\n---'), 0);
});

test('formatMarkdown applies only the chosen clean-ups and never touches code', () => {
  const md = '# T\ntext   \n\n\n\n* item  \nnext “q”\n```\n* raw   \n\n\n\n```';
  assert.equal(formatMarkdown(md), '# T\n\ntext\n\n* item  \nnext “q”\n```\n* raw   \n\n\n\n```\n');
  assert.equal(
    formatMarkdown(md, { normalize: false, blanks: false, trailing: false, finalNewline: false, listMarkers: true, ascii: true }),
    '# T\ntext   \n\n\n\n- item  \nnext "q"\n```\n* raw   \n\n\n\n```',
  );
  assert.equal(formatMarkdown(''), '');
});

test('lintMarkdown reports style hints outside code', () => {
  const md = '# A\n#B\n# A\nsee https://e.com \n[ok](https://e.com) <https://e.com>\n```\n#C https://x.y  \n```\nbreak  \nnext';
  assert.deepEqual(lintMarkdown(md).map(h => [h.line, h.msg.split(/[:\s-]/)[0]]), [
    [2, 'Heading'], [3, 'Duplicate'], [4, 'Bare'], [4, 'Trailing'],
  ]);
});

// ── Regressions found in review of the one-screen workspace ──

test('two horizontal rules with prose between them are not front matter', () => {
  const md = '---\n\n# Intro\n\nImportant first section\n\n---\n\n## Rest\n\nmore';
  assert.equal(frontMatterLength(md), 0);
  assert.deepEqual(parseFrontMatter(md), { data: {}, body: md });
  assert.deepEqual(extractHeadings(md).map(h => h.text), ['Intro', 'Rest']);
  assert.equal(frontMatterLength('---\nJust a sentence here.\n---\nbody'), 0);
  assert.equal(frontMatterLength('---\ntitle: x\nSome prose line\n---\nbody'), 0);
  // …while real front matter in its usual shapes still is.
  for (const fm of ['title: x', '# note\ntitle: x\ntags:\n- a\n  - b\n\nnested:\n  k: v', '"quoted key": 1', 'a:\n  b']) {
    assert.ok(frontMatterLength(`---\n${fm}\n---\nbody`) > 0, fm);
  }
});

test('front matter entries keep their source, so untouched fields are written back untouched', () => {
  const block = '# site settings\ntitle: Old\nversion: 1.0\nbuild: 12345678901234567890\ndraft: null\ntags: [a,\n  b]\n\ntitle: again';
  const src = `---\n${block}\n---\n\nBody\n`;
  const { entries, body } = parseFrontMatterEntries(src);
  assert.equal(body, '\nBody\n');
  assert.equal(serializeFrontMatterEntries(entries), `---\n${block}\n---`);
  assert.deepEqual(entries.filter(e => e.key).map(e => e.key), ['title', 'version', 'build', 'draft', 'tags', 'title']);
  // Numbers that would not survive a round trip stay text.
  assert.equal(entries.find(e => e.key === 'version').value, '1.0');
  assert.equal(entries.find(e => e.key === 'build').value, '12345678901234567890');
  // Editing one field rewrites that field only.
  const edited = entries.map(e => (e.key === 'title' && e.value === 'Old' ? { key: 'title', value: 'New' } : e));
  assert.equal(serializeFrontMatterEntries(edited), `---\n${block.replace('title: Old', 'title: New')}\n---`);
  // A new field without a name is left out; a named one is serialized.
  assert.equal(serializeFrontMatterEntries([{ key: '', value: 'x' }, { key: 'n', value: 3 }]), '---\nn: 3\n---');
});

test('parsePipeTable keeps a body row of dashes', () => {
  const { rows, alignments } = parsePipeTable('| metric | value |\n| --- | --: |\n| - | - |\n| speed | 5 |');
  assert.deepEqual(rows, [['metric', 'value'], ['-', '-'], ['speed', '5']]);
  assert.deepEqual(alignments, ['left', 'right']);
  assert.deepEqual(parsePipeTable(rowsToMarkdown(rows, alignments)).rows, rows);
});

test('formatMarkdown and lintMarkdown leave front matter alone', () => {
  const md = '---\n# comment\ndesc: |\n  a\n\n\n  b   \n---\n\n\n# T\ntext   \n';
  assert.equal(formatMarkdown(md), '---\n# comment\ndesc: |\n  a\n\n\n  b   \n---\n\n# T\n\ntext\n');
  assert.deepEqual(lintMarkdown(md).map(h => h.line), [12]);
});
