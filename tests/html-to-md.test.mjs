// HTML → Markdown engine. Run with: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { convert } from './helpers/dom.mjs';

/** Runs a table of [name, html, expected markdown, options?]. */
function cases(group, rows) {
  for (const [name, html, expected, opts] of rows) {
    test(`${group}: ${name}`, () => assert.equal(convert(html, opts), expected));
  }
}

// ── What editors really put on the clipboard ──

test('Google Docs: styled spans, and no bold from its font-weight:normal <b> wrapper', () => {
  const span = (style, text) =>
    `<span style="font-size:11pt;font-family:Arial,sans-serif;color:#000000;${style}">${text}</span>`;
  const html =
    '<meta charset="utf-8"><b style="font-weight:normal;" id="docs-internal-guid-1a2b3c4d">' +
    '<p dir="ltr" style="line-height:1.38;">' +
    span('font-weight:400;font-style:normal', 'details ') + span('font-weight:400;font-style:italic', 'for') +
    span('font-weight:700;font-style:normal', ' bold') + span('font-weight:400;font-style:normal', ' the writer') +
    '</p><br><p dir="ltr">' + span('font-weight:700;font-style:italic', 'Both') +
    span('font-weight:400;font-style:normal', ' plain') + '</p></b>';
  assert.equal(convert(html), 'details *for* **bold** the writer\n\n***Both*** plain');
});

test('Google Docs: a sub-list that is a sibling of the items is nested, and the list stays tight', () => {
  const html = '<ul><li><p>one</p></li><ul><li><p>nested</p></li></ul><li><p>two</p></li></ul>';
  assert.equal(convert(html), '- one\n  - nested\n- two');
});

test('Google Docs: checklist items become task list items', () => {
  const html = '<ul><li role="checkbox" aria-checked="true"><p>done</p></li><li role="checkbox" aria-checked="false"><p>todo</p></li></ul>';
  assert.equal(convert(html), '- [x] done\n- [ ] todo');
});

test('Google Docs: strikethrough and superscript set with styles', () => {
  assert.equal(
    convert('<p><span style="text-decoration:line-through">old</span> x<span style="vertical-align:super">2</span></p>'),
    '~~old~~ x<sup>2</sup>',
  );
});

test('Word: a bold run with a bidi style, and a styled one', () => {
  const html =
    '<p class="MsoNormal"><span lang="EN-GB">A </span>' +
    '<b style="mso-bidi-font-weight:normal"><span lang="EN-GB">bold</span></b>' +
    '<span lang="EN-GB"> and <span style="font-weight:bold;mso-bidi-font-weight:normal">styled</span> word</span></p>';
  assert.equal(convert(html), 'A **bold** and **styled** word');
});

test('Word: list paragraphs become real, nested lists without the typed bullets', () => {
  const item = (level, marker, text) =>
    `<p class=MsoListParagraph style='text-indent:-.25in;mso-list:l0 level${level} lfo1'>` +
    `<![if !supportLists]><span style='font-family:Symbol;mso-list:Ignore'>${marker}<span style='font:7.0pt "Times New Roman"'>&nbsp;&nbsp;&nbsp; </span></span><![endif]>` +
    `${text}<o:p></o:p></p>`;
  const html = '<p class=MsoNormal>Intro</p>' + item(1, '·', 'First') + item(2, 'o', 'Child') + item(1, '·', 'Second') +
    '<p class=MsoNormal>Outro</p>' + item(1, '1.', 'One') + item(1, '2.', 'Two');
  assert.equal(convert(html), 'Intro\n\n- First\n  - Child\n- Second\n\nOutro\n\n1. One\n2. Two');
});

test('OneNote: bold italic span inside a list item', () => {
  const html =
    "<ul type=disc><li style='margin-top:0'><span style='font-family:Calibri'>they think it can solve </span>" +
    "<span style='font-weight:bold;font-style:italic;font-family:Calibri'>their</span>" +
    "<span style='font-family:Calibri'> problems. </span></li></ul>";
  assert.equal(convert(html), '- they think it can solve ***their*** problems.');
});

test('VS Code: a code selection becomes a fenced block', () => {
  const html =
    '<meta charset="utf-8"><div style="color: #cccccc;background-color: #1f1f1f;font-family: Menlo, Monaco, \'Courier New\', monospace;font-size: 12px;white-space: pre;">' +
    '<div><span style="color: #569cd6;">const</span><span> a_b = </span><span>1</span>;</div><br>' +
    '<div><span>  return *a_b*;</span></div></div>';
  assert.equal(convert(html), '```\nconst a_b = 1;\n\n  return *a_b*;\n```');
});

test('KaTeX (ChatGPT, Claude): the TeX source is kept, not the rendered formula twice', () => {
  const katex = (tex, rendered) =>
    `<span class="katex"><span class="katex-mathml"><math><semantics><mrow><mi>${rendered}</mi></mrow>` +
    `<annotation encoding="application/x-tex">${tex}</annotation></semantics></math></span>` +
    `<span class="katex-html" aria-hidden="true">${rendered}</span></span>`;
  assert.equal(
    convert(`<p>Energy ${katex('E = mc^2', 'E=mc2')} here</p><span class="katex-display">${katex('\\frac{a_1}{b}', 'a1b')}</span>`),
    'Energy $E = mc^2$ here\n\n$$\n\\frac{a_1}{b}\n$$',
  );
});

test('ChatGPT code block: the toolbar inside <pre> is not part of the code', () => {
  const html = '<pre><div><div>python</div><div><button>Copy code</button></div></div>' +
    '<div><code class="hljs language-python">print(<span class="hljs-string">"hi"</span>)\n</code></div></pre>';
  assert.equal(convert(html), '```python\nprint("hi")\n```');
});

test('GitHub: rendered task list', () => {
  const html = '<ul class="contains-task-list"><li class="task-list-item"><input type="checkbox" disabled checked> shipped</li>' +
    '<li class="task-list-item"><input type="checkbox" disabled> pending</li></ul>';
  assert.equal(convert(html), '- [x] shipped\n- [ ] pending');
});

// ── Inline styles (ported from upstream clipboard2markdown) ──

cases('font-weight', [
  ['bold', '<span style="font-weight: bold">x</span>', '**x**'],
  ['bolder', '<span style="font-weight: bolder">x</span>', '**x**'],
  ['600', '<span style="font-weight: 600">x</span>', '**x**'],
  ['900', '<span style="font-weight: 900">x</span>', '**x**'],
  ['500', '<span style="font-weight: 500">x</span>', 'x'],
  ['normal', '<span style="font-weight: normal">x</span>', 'x'],
  ['inherit', '<span style="font-weight: inherit">x</span>', 'x'],
  ['<b> cancelled by its own style', '<b style="font-weight: normal">x</b>', 'x'],
  ['<strong> cancelled by 500', '<strong style="font-weight: 500">x</strong>', 'x'],
  ['<b> with another style', '<b style="color: red">x</b>', '**x**'],
]);

cases('font-style', [
  ['italic', '<span style="font-style: italic">x</span>', '*x*'],
  ['oblique', '<span style="font-style: oblique">x</span>', '*x*'],
  ['normal', '<span style="font-style: normal">x</span>', 'x'],
  ['<i> cancelled by its own style', '<i style="font-style: normal">x</i>', 'x'],
]);

cases('combined formatting', [
  ['both styles on one element', '<span style="font-weight: bold; font-style: italic">x</span>', '***x***'],
  ['italic style on <b>', '<b style="font-style: italic">x</b>', '***x***'],
  ['bold style on <i>', '<i style="font-weight: bold">x</i>', '***x***'],
  ['<b> cancelled, italic kept', '<b style="font-weight: normal; font-style: italic">x</b>', '*x*'],
  ['styled bold link', '<a href="https://example.com/" style="font-weight: bold">link</a>', '**[link](https://example.com/)**'],
]);

cases('no duplicate markers', [
  ['styled bold inside <b>', '<b><span style="font-weight: bold">x</span></b>', '**x**'],
  ['styled bold inside styled bold', '<span style="font-weight: bold">a <span style="font-weight: 700">b</span></span>', '**a b**'],
  ['<b> inside <strong>', '<strong>a <b>b</b></strong>', '**a b**'],
  ['adjacent bold runs', '<span style="font-weight: 700">foo</span><span style="font-weight: 700; color: red">bar</span>', '**foobar**'],
  ['adjacent <b> elements', '<b>foo</b><b>bar</b>', '**foobar**'],
  ['bold then bold italic', '<span style="font-weight: 700">foo</span><span style="font-weight: 700; font-style: italic">bar</span>', '**foo*bar***'],
  ['runs separated by text stay apart', '<span style="font-weight: 700">foo</span> <span style="font-weight: 700">bar</span>', '**foo** **bar**'],
]);

cases('whitespace at the edges of formatting', [
  ['leading and trailing spaces', 'a<span style="font-weight: bold"> b </span>c', 'a **b** c'],
  ['trailing space', 'a<span style="font-style: italic">b </span>c', 'a*b* c'],
  ['whitespace only', 'a<span style="font-weight: bold"> </span>b', 'a b'],
]);

cases('formatting that is not converted', [
  ['inside preformatted text', '<pre><code><span style="font-weight: bold">x</span></code></pre>', '```\nx\n```'],
  ['on a block element', '<p style="font-weight: bold">x</p>', 'x'],
  ['bold in a heading', '<h2><b>Title</b> <span style="font-weight:700">here</span></h2>', '## Title here'],
  ['bold around blocks', '<b><p>one</p><p>two</p></b>', 'one\n\ntwo'],
]);

test('a monospace run inside proportional text is inline code; a wholly monospace paragraph is not', () => {
  assert.equal(
    convert('<p>Run <span style="font-family:\'Courier New\'">npm_test</span> now</p><p><span style="font-family:Consolas">All mono</span></p>'),
    'Run `npm_test` now\n\nAll mono',
  );
});

// ── Blocks ──

cases('blocks', [
  ['headings', '<h1>One</h1><h3>Three</h3><p>text</p>', '# One\n\n### Three\n\ntext'],
  ['a heading keeps to one line', '<h2>Line<br>break</h2>', '## Line break'],
  ['a heading ending in " #"', '<h2>Issue #</h2>', '## Issue \\#'],
  ['an empty heading is dropped', '<h2> </h2><p>x</p>', 'x'],
  ['blockquote', '<blockquote><p>a</p><p>b</p></blockquote>', '> a\n>\n> b'],
  ['horizontal rule', '<p>a</p><hr><p>b</p>', 'a\n\n---\n\nb'],
  ['ordered list honours start', '<ol start="3"><li>c</li><li>d</li></ol>', '3. c\n4. d'],
  ['nested ordered in unordered', '<ul><li>a<ol><li>x</li><li>y</li></ol></li><li>b</li></ul>', '- a\n  1. x\n  2. y\n- b'],
  ['a list item with two paragraphs stays loose', '<ul><li><p>a</p><p>b</p></li><li><p>c</p></li></ul>', '- a\n\n  b\n\n- c'],
  ['definition list (GFM)', '<dl><dt>Term</dt><dd>Meaning</dd></dl>', '**Term**\n\nMeaning'],
  ['definition list (Pandoc)', '<dl><dt>Term</dt><dd>Meaning</dd></dl>', 'Term\n:   Meaning', 'pandoc'],
]);

cases('code', [
  ['fenced with language', '<pre><code class="language-js">let a_b = 1;\n</code></pre>', '```js\nlet a_b = 1;\n```'],
  ['<pre> without <code>', '<pre>plain *text*\n  indented</pre>', '```\nplain *text*\n  indented\n```'],
  ['<br> inside <pre>', '<pre>one<br>two</pre>', '```\none\ntwo\n```'],
  ['GitHub highlight wrapper', '<div class="highlight highlight-source-shell"><pre>npm test</pre></div>', '```shell\nnpm test\n```'],
  ['a fence longer than any in the code', '<pre><code>```\ninner\n```</code></pre>', '````\n```\ninner\n```\n````'],
  ['a comment line is not turned into a heading', '<pre><code># setup\nx = 1</code></pre>', '```\n# setup\nx = 1\n```'],
  ['no-break spaces used as indentation', '<pre><code>if x:\n\u00a0\u00a0y()</code></pre>', '```\nif x:\n  y()\n```'],
  ['inline code is not escaped', '<p>Use <code>a_b*c</code></p>', 'Use `a_b*c`'],
  ['inline code containing a backtick', '<p><code>a`b</code></p>', '``a`b``'],
  ['a line-number gutter is dropped', '<table class="highlighttable"><tr><td class="linenos"><pre>1\n2</pre></td><td class="code"><pre>a\nb</pre></td></tr></table>', '```\na\nb\n```'],
]);

// ── Line breaks ──

cases('line breaks', [
  ['a hard break (GFM)', '<p>a<br>b</p>', 'a\\\nb'],
  ['a hard break (MultiMarkdown)', '<p>a<br>b</p>', 'a  \nb', 'multimarkdown'],
  ['a trailing break is dropped', '<p>a<br></p><p>b</p>', 'a\n\nb'],
  ['a trailing break inside bold', '<p><b>a<br></b>b</p>', '**a**\\\nb'],
  ['two breaks make a paragraph', '<p>a<br><br>b</p>', 'a\n\nb'],
  ['a break before a block is dropped', '<div>a<br><ul><li>b</li></ul></div>', 'a\n\n- b'],
  ['a trailing break does not loosen a list', '<ul><li>a<br></li><li>b</li></ul>', '- a\n- b'],
  ['a break inside a list item', '<ul><li>a<br>b</li></ul>', '- a\\\n  b'],
  ['an empty paragraph', '<p>a</p><p><br></p><p>&nbsp;</p><p>b</p>', 'a\n\nb'],
]);

// ── Escaping: text stays text ──

cases('escaping', [
  ['text that looks like a tag', '<p>&lt;script&gt;alert(1)&lt;/script&gt; and a &lt; b</p>', '\\<script>alert(1)\\</script> and a < b'],
  ['text that looks like an entity', '<p>write &amp;amp; for &amp;</p>', 'write \\&amp; for &'],
  ['snake_case is left alone', '<p>my_var_name and _lead_</p>', 'my_var_name and \\_lead\\_'],
  ['emphasis characters', '<p>2 * 3 [x] `y`</p>', '2 \\* 3 \\[x\\] \\`y\\`'],
  ['a tilde would strike through on GitHub', '<p>~5 min, ~10 min</p>', '\\~5 min, \\~10 min'],
  ['a tilde is plain in CommonMark', '<p>~5 min</p>', '~5 min', 'commonmark'],
  ['a caret is superscript in Pandoc', '<p>2^10</p>', '2\\^10', 'pandoc'],
  ['list and heading markers at the start', '<p>1. not a list</p><p># not a heading</p><p>- not a bullet</p>', '1\\. not a list\n\n\\# not a heading\n\n\\- not a bullet'],
]);

// ── Links and images ──

cases('links', [
  ['inline', '<a href="https://e.com/a_b">text</a>', '[text](https://e.com/a_b)'],
  ['with a title', '<a href="https://e.com" title="The &quot;site&quot;">t</a>', '[t](https://e.com "The \\"site\\"")'],
  ['autolink', '<a href="https://e.com/x">https://e.com/x</a>', '<https://e.com/x>'],
  ['mailto autolink', '<a href="mailto:a@b.co">a@b.co</a>', '<a@b.co>'],
  ['parentheses in the address', '<a href="https://e.com/a_(b)">t</a>', '[t](https://e.com/a_\\(b\\))'],
  ['javascript: is dropped, the text kept', '<a href="javascript:alert(1)">click</a>', 'click'],
  ['an obfuscated scheme is dropped too', '<a href="java&#9;script:alert(1)">click</a>', 'click'],
  ['data: is dropped', '<a href="data:text/html,<script>1</script>">x</a>', 'x'],
  ['an empty link is dropped', '<p>a<a href="https://e.com"></a>b</p>', 'ab'],
  ['an anchor without href keeps its text', '<a name="top">Top</a>', 'Top'],
  ['a link around blocks', '<a href="https://e.com"><div><h3>Title</h3><p>More</p></div></a>', '[Title More](https://e.com)'],
  ['a permalink anchor in a heading is dropped', '<h2>Setup<a class="anchor" href="#setup">#</a></h2>', '## Setup'],
  ['relative links resolve against the page', '<a href="/docs?a=1">d</a>', '[d](https://e.com/docs?a=1)', { baseUrl: 'https://e.com/x/y' }],
]);

cases('images', [
  ['with alt and title', '<img src="https://e.com/a.png" alt="An [image]" title="T">', '![An \\[image\\]](https://e.com/a.png "T")'],
  ['inside a link', '<a href="https://e.com"><img src="https://e.com/a.png" alt="a"></a>', '[![a](https://e.com/a.png)](https://e.com)'],
  ['a file: source is not kept (it names a local path)', '<img src="file:///C:/Users/me/AppData/clip_image001.png" alt="Chart">', '![Chart]()'],
  ['a file: source without alt is dropped', '<p>a<img src="file:///C:/x.png">b</p>', 'ab'],
  ['an embedded image is kept', '<img src="data:image/png;base64,iVBORw0KGgo=" alt="dot">', '![dot](data:image/png;base64,iVBORw0KGgo=)'],
  ['a lazy-loaded image', '<img src="data:image/gif;base64,R0lGOD" data-src="https://e.com/real.jpg" alt="r">', '![r](https://e.com/real.jpg)'],
  ['a tracking pixel is dropped', '<p>hi<img src="https://t.co/p.gif" width="1" height="1"></p>', 'hi'],
]);

// ── Tables ──

cases('table header row', [
  ['the first row of a table without a <thead>', '<table><tr><td>time</td><td>ip</td></tr><tr><td>5/23/18</td><td>69.75</td></tr></table>', '| time | ip |\n| --- | --- |\n| 5/23/18 | 69.75 |'],
  ['<th> cells in a <tbody>', '<table><tbody><tr><th>A</th><th>B</th></tr><tr><td>1</td><td>2</td></tr></tbody></table>', '| A | B |\n| --- | --- |\n| 1 | 2 |'],
  ['only the first row of a <thead> with several', '<table><thead><tr><th>A</th></tr><tr><th>B</th></tr></thead><tbody><tr><td>1</td></tr></tbody></table>', '| A |\n| --- |\n| B |\n| 1 |'],
  ['the first row with cells, skipping empty rows', '<table><tr></tr><tr><td>A</td><td>B</td></tr><tr><td>1</td><td>2</td></tr></table>', '| A | B |\n| --- | --- |\n| 1 | 2 |'],
  ['a first row of empty cells', '<table><tr><td></td><td></td></tr><tr><td>1</td><td>2</td></tr></table>', '|   |   |\n| --- | --- |\n| 1 | 2 |'],
  ['the only row of a table', '<table><tr><td>A</td><td>B</td></tr></table>', '| A | B |\n| --- | --- |'],
  ['whatever the markup between the tags', '<table>\n  <tr>\n    <td>A</td>\n    <td>B</td>\n  </tr>\n  <tr>\n    <td>1</td>\n    <td>2</td>\n  </tr>\n</table>', '| A | B |\n| --- | --- |\n| 1 | 2 |'],
  ['alignment from the align attribute', '<table><tr><td align="right">A</td><td align="center">B</td></tr><tr><td>1</td><td>2</td></tr></table>', '| A | B |\n| --: | :-: |\n| 1 | 2 |'],
  ['alignment from text-align', '<table><tr><th style="text-align:right">A</th><th>B</th></tr><tr><td>1</td><td>2</td></tr></table>', '| A | B |\n| --: | --- |\n| 1 | 2 |'],
  ['chosen for each table separately', '<table><tr><td>A</td><td>x</td></tr><tr><td>1</td><td>y</td></tr></table><table><tr><td>B</td><td>C</td></tr></table>', '| A | x |\n| --- | --- |\n| 1 | y |\n\n| B | C |\n| --- | --- |'],
]);

const tableOf = cell => `<table><tr><td>${cell}</td><td>z</td></tr></table>`;
const rowOf = cell => `| ${cell} | z |\n| --- | --- |`;

cases('table cell content', [
  ['a single paragraph', '<p>1</p>', '1'],
  ['paragraphs, joined with <br>', '<p>a</p><p>b</p>', 'a<br>b'],
  ['line breaks, as <br>', 'a<br>b', 'a<br>b'],
  ['consecutive line breaks, as a single <br>', 'a<br><br>b', 'a<br>b'],
  ['line breaks at the edges, dropped', '<br>a<br>', 'a'],
  ['a list, one item per line', '<ul><li>one</li><li>two</li></ul>', '- one<br>- two'],
  ['nested divs', '<div><div>a</div><div><strong>b</strong></div></div>', 'a<br>**b**'],
  ['inline formatting and links', '<b>bold</b> <a href="https://e.com">link</a>', '**bold** [link](https://e.com)'],
  ['a dollar pattern is not a replacement pattern', '$$ and $&amp; and $1', '$$ and $& and $1'],
  ['a pipe in text', 'x | y', 'x \\| y'],
  ['a pipe in a link', '<a href="http://e.com/?a|b">l</a>', '[l](http://e.com/?a\\|b)'],
  ['a pipe in inline code', '<code>a|b</code>', '`a\\|b`'],
].map(([name, cell, md]) => [name, tableOf(cell), rowOf(md)]));

cases('table shape', [
  ['a body row shorter than the header', '<table><tr><td>A</td><td>B</td></tr><tr><td>1</td></tr></table>', '| A | B |\n| --- | --- |\n| 1 |   |'],
  ['a header shorter than a body row', '<table><tr><td>A</td></tr><tr><td>1</td><td>2</td><td>3</td></tr></table>', '| A |   |   |\n| --- | --- | --- |\n| 1 | 2 | 3 |'],
  ['a cell spanning columns', '<table><tr><td colspan="2">A</td><td>B</td></tr><tr><td>1</td><td>2</td><td>3</td></tr></table>', '| A |   | B |\n| --- | --- | --- |\n| 1 | 2 | 3 |'],
  ['the alignment of a spanning header cell repeats', '<table><tr><th colspan="2" align="center">A</th></tr><tr><td>1</td><td>2</td></tr></table>', '| A |   |\n| :-: | :-: |\n| 1 | 2 |'],
  ['a cell spanning rows keeps the columns below it aligned', '<table><tr><td rowspan="2">A</td><td>B</td></tr><tr><td>C</td></tr><tr><td>1</td><td>2</td></tr></table>', '| A | B |\n| --- | --- |\n|   | C |\n| 1 | 2 |'],
  ['an empty body row is dropped', '<table><tr><td>A</td><td>B</td></tr><tr><td></td><td> </td></tr><tr><td>1</td><td>2</td></tr></table>', '| A | B |\n| --- | --- |\n| 1 | 2 |'],
  ['a caption goes above the table', '<table><caption>Results</caption><tr><td>A</td><td>B</td></tr></table>', 'Results\n\n| A | B |\n| --- | --- |'],
]);

cases('layout tables are unwrapped, not written as pipe tables', [
  ['a single cell', '<table><tr><td><p>Hello</p><p>World</p></td></tr></table>', 'Hello\n\nWorld'],
  ['role=presentation', '<table role="presentation"><tr><td>Left</td><td>Right</td></tr></table>', 'Left\n\nRight'],
  ['a table holding a table', '<table><tr><td>out<table><tr><td>in</td><td>x</td></tr></table></td></tr></table>', 'out\n\n| in | x |\n| --- | --- |'],
  ['one column of blocks', '<table><tr><td><h2>News</h2></td></tr><tr><td><p>Story</p></td></tr></table>', '## News\n\nStory'],
]);

test('CommonMark has no tables: a clean HTML table is written instead', () => {
  const html = '<table class="x" style="width:100%"><tr><th style="color:red" colspan="2">A <b>b</b></th></tr>' +
    '<tr><td><p>1</p><p>2</p></td><td><a href="https://e.com" onclick="x()">l</a> &lt;i&gt;</td></tr></table>';
  assert.equal(
    convert(html, 'commonmark'),
    '<table>\n<tr><th colspan="2">A <b>b</b></th></tr>\n<tr><td>1<br>2</td><td><a href="https://e.com">l</a> &lt;i&gt;</td></tr>\n</table>',
  );
});

// ── Flavors ──

cases('flavors', [
  ['GFM keeps <sub>/<sup> as HTML', '<p>H<sub>2</sub>O x<sup>2</sup> <s>no</s></p>', 'H<sub>2</sub>O x<sup>2</sup> ~~no~~', 'gfm'],
  ['Pandoc writes them natively', '<p>H<sub>2</sub>O x<sup>2</sup> <s>no</s></p>', 'H~2~O x^2^ ~~no~~', 'pandoc'],
  ['R Markdown follows Pandoc', '<p>H<sub>2</sub>O</p>', 'H~2~O', 'rmarkdown'],
  ['MultiMarkdown has no strikethrough', '<p><del>no</del> x<sup>2</sup></p>', '<del>no</del> x^2^', 'multimarkdown'],
  ['CommonMark keeps strikethrough as HTML', '<p><del>no</del></p>', '<del>no</del>', 'commonmark'],
  ['an unknown flavor falls back to GFM', '<p><s>no</s></p>', '~~no~~', 'nope'],
  ['<kbd> is kept', '<p>Press <kbd>Ctrl</kbd></p>', 'Press <kbd>Ctrl</kbd>'],
]);

// ── Punctuation ──

test('typographic punctuation and no-break spaces are kept by default', () => {
  assert.equal(convert('<p>“Quotes” – and — dash…&nbsp;end</p>'), '“Quotes” – and — dash…\u00a0end');
});

test('ASCII punctuation rewrites prose but never code', () => {
  assert.equal(
    convert('<p>“Quotes” — it’s…&nbsp;ok <code>“raw”</code></p><pre><code>s = “x” — y</code></pre>', { asciiPunctuation: true }),
    '"Quotes" --- it\'s... ok `“raw”`\n\n```\ns = “x” — y\n```',
  );
});

test('a paragraph indented with no-break spaces does not become a code block', () => {
  assert.equal(convert('<p>&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;text</p>', { asciiPunctuation: true }), 'text');
});

test('zero-width spaces are removed', () => {
  assert.equal(convert('<p>a\u200bb\ufeffc</p>'), 'abc');
});

// ── Never content ──

cases('removed', [
  ['script, style and friends', '<style>p{color:red}</style><script>alert(1)</script><p>ok</p><noscript>no</noscript><template>t</template>', 'ok'],
  ['hidden elements', '<p>seen</p><p hidden>no</p><div style="display:none">no</div><span style="visibility:hidden">no</span>', 'seen'],
  ['svg icons', '<p><svg><title>icon</title><path d="M0 0"/></svg>Label</p>', 'Label'],
  ['copy buttons in code', '<pre><button>Copy</button><code>x</code></pre>', '```\nx\n```'],
]);

// ── Regressions found in review ──

cases('list items with inline content beside a paragraph keep them apart', [
  ['bold then paragraph', '<ul><li><strong>Title</strong><p>Description here</p></li></ul>', '- **Title**\n\n  Description here'],
  ['link then paragraph', '<ul><li><a href="https://e.com">Link</a><p>Desc</p></li></ul>', '- [Link](https://e.com)\n\n  Desc'],
  ['paragraph then text', '<ul><li><p>Para</p>tail text</li></ul>', '- Para\n\n  tail text'],
]);

cases('code whose lines are elements keeps its lines', [
  ['Prism token lines', '<pre class="prism-code language-js"><div class="token-line">const a = 1;</div><div class="token-line">let b = 2;</div></pre>', '```js\nconst a = 1;\nlet b = 2;\n```'],
  ['prettify line list', '<pre><ol class="linenums"><li>one</li><li>two</li></ol></pre>', '```\none\ntwo\n```'],
  ['highlight.js line table', '<pre><code><table class="hljs-ln"><tr><td class="hljs-ln-numbers">1</td><td class="hljs-ln-code">a</td></tr><tr><td class="hljs-ln-numbers">2</td><td class="hljs-ln-code">b</td></tr></table></code></pre>', '```\na\nb\n```'],
  ['block spans', '<pre><span style="display:block">x</span><span style="display:block">y</span></pre>', '```\nx\ny\n```'],
  ['lines already ending in a newline are not doubled', '<pre><div>a\n</div><div>b\n</div></pre>', '```\na\nb\n```'],
  ['<br> inside inline code makes it a block', '<p>Run:</p><code>foo();<br>bar();</code>', 'Run:\n\n```\nfoo();\nbar();\n```'],
]);

cases('pre-wrap text keeps its line breaks', [
  ['newlines become breaks and paragraphs', '<div style="white-space: pre-wrap">First line\nSecond line\n\nNew paragraph</div>', 'First line\\\nSecond line\n\nNew paragraph'],
  ['without the style they are just spaces', '<div>First line\nSecond line</div>', 'First line Second line'],
]);

cases('emphasis that would not close is written as HTML', [
  ['CJK punctuation inside, letter outside', '<p>这是<b>“重要”</b>的内容</p>', '这是<strong>“重要”</strong>的内容'],
  ['full stop inside', '<p>See <b>Section 2.</b>Then</p>', 'See <strong>Section 2.</strong>Then'],
  ['a link inside', '<p><b><a href="http://e.com">x</a></b>y</p>', '<strong>[x](http://e.com)</strong>y'],
  ['italic', '<p>a<i>(b)</i>c</p>', 'a<em>(b)</em>c'],
  ['followed by a space it is plain Markdown', '<p>See <b>Section 2.</b> Then</p>', 'See **Section 2.** Then'],
]);

cases('tables: spans and sections', [
  ['a colspan wider than the table adds no columns', '<table><tr><th>A</th><th>B</th><th>C</th></tr><tr><td colspan="100">No results</td></tr></table>', '| A | B | C |\n| --- | --- | --- |\n| No results |   |   |'],
  ['a header spanning 99 columns over two', '<table><tr><th colspan="99">Title</th></tr><tr><td>1</td><td>2</td></tr></table>', '| Title |   |\n| --- | --- |\n| 1 | 2 |'],
  ['tfoot written before tbody still comes last', '<table><tfoot><tr><td>Total</td><td>3</td></tr></tfoot><thead><tr><th>K</th><th>V</th></tr></thead><tbody><tr><td>a</td><td>1</td></tr></tbody></table>', '| K | V |\n| --- | --- |\n| a | 1 |\n| Total | 3 |'],
  ['a code block in a cell', '<table><tr><td><pre>a\nb|c</pre></td><td>z</td></tr></table>', '| `a`<br>`b\\|c` | z |\n| --- | --- |'],
  ['a heading and a quote in a cell', '<table><tr><td><h3>T</h3><blockquote>q</blockquote></td><td>z</td></tr></table>', '| **T**<br>q | z |\n| --- | --- |'],
]);

test('a hostile table of huge spans stays small and fast', () => {
  const html = '<table>' + '<tr><td colspan="1000" rowspan="1000">x</td></tr>'.repeat(400) + '</table>';
  const started = Date.now();
  const md = convert(html);
  assert.ok(md.length < 200_000, `output is ${md.length} chars`);
  assert.ok(Date.now() - started < 5000);
});

cases('the output stays inert as HTML', [
  ['a pasted <md-math> is not trusted', '<p>hi <md-math>&lt;img src=x onerror=alert(1)&gt;</md-math></p>', 'hi \\<img src=x onerror=alert(1)>'],
  ['TeX that looks like a tag', '<span class="katex"><math><annotation encoding="application/x-tex">a&lt;b \\text{ and } &lt;img src=x&gt;</annotation></math></span>', '$a< b \\text{ and } < img src=x>$'],
  ['an image alt carrying a tag', `<img alt='<img src=x onerror=alert(1) title="' src="http://e.com/a.png" title='>'>`, '![\\<img src=x onerror=alert(1) title="](http://e.com/a.png ">")'],
  ['a link title ending in a backslash', '<a href="http://e.com" title="C:\\">x</a>', '[x](http://e.com "C:\\\\")'],
]);

test('ASCII punctuation never rewrites link or image addresses', () => {
  assert.equal(
    convert('<p><a href="http://e.com/a–b…">x—y</a> <img src="http://e.com/“a”.png" alt="“q”"></p>', { asciiPunctuation: true }),
    '[x---y](http://e.com/a–b…) ![“q”](http://e.com/“a”.png)',
  );
});

cases('review: small things', [
  ['a private-use character written as an entity survives', '<p>&#xE000;a<br>b&#xE000;</p>', '\ue000a\\\nb\ue000'],
  ['a lone # is not a heading', '<p>#</p><p>+</p>', '\\#\n\n\\+'],
  ['Monotype Corsiva is not a code font', '<p>Dear <span style="font-family:\'Monotype Corsiva\'">John</span></p>', 'Dear John'],
  ['Pandoc subscript with a space', '<p>H<sub>2 3</sub></p>', 'H~2\\ 3~', 'pandoc'],
]);

test('many monospace runs in one block convert in linear time', () => {
  const html = '<p>' + 'text <span style="font-family:Consolas">code</span> '.repeat(8000) + '</p>';
  const started = Date.now();
  assert.ok(convert(html).includes('`code`'));
  assert.ok(Date.now() - started < 10_000, `took ${Date.now() - started} ms`);
});

test('empty and whitespace-only input', () => {
  assert.equal(convert(''), '');
  assert.equal(convert('   \n '), '');
  assert.equal(convert('<p> </p><br>'), '');
});

test('private-use characters in the input survive (the break placeholder is chosen around them)', () => {
  assert.equal(convert('<p>\ue000a<br>\ue001b</p>'), '\ue000a\\\n\ue001b');
});

test('a large document converts in reasonable time', () => {
  const html = '<p>Paragraph with <b>bold</b>, <i>italic</i> and a <a href="https://e.com">link</a>.</p>'.repeat(4000);
  const started = Date.now();
  const md = convert(html);
  assert.ok(md.length > 100_000);
  assert.ok(Date.now() - started < 15_000, `took ${Date.now() - started} ms`);
});
