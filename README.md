# Markdown Tools

> Paste rich text, get clean Markdown - and everything else you do to a Markdown document, on the same screen. Entirely client-side.

**[Live app →](https://ashok2ashok.github.io/markdown-tools/)**

---

## One screen

The app opens on nothing but the paste. Once there is a document you get the Markdown, its preview, and one strip of tools under them. A tool opens above the strip, on the same screen, working on the same text. The strip also says what the document holds (3 headings, 2 links, 1 table…).

| Where | What it does |
|-------|--------------|
| **Paste** (anywhere) | Rich text (HTML) → clean Markdown. Handles Google Docs, Word, OneNote, web pages, tables, code, chat assistants. Plain text and dropped `.html` / `.md` / `.txt` files too. |
| **Markdown** pane | The editor. One control sets the Markdown flavor, ASCII punctuation and the editor itself: plain text, EasyMDE (toolbar) or Toast UI (WYSIWYG). |
| **Preview** pane | Live, sanitized rendering; text size; either pane can be expanded. |
| **Outline** | Headings to jump by, and the table of contents they make - insert it or keep it up to date. |
| **Links** | Every link and image: jump to it, copy addresses, export CSV or Markdown. Unsafe schemes are not opened. |
| **Table** | Edit any table of the document as a grid (rows, columns, alignment), or build a new one. |
| **Front matter** | The YAML block as fields: add, type, remove. Nested YAML is kept verbatim. |
| **Format** | Tidy the Markdown (the changes are shown first) and style hints that jump to their line. Code blocks are never touched. |
| **Compare** | What changed against the paste as converted, an earlier paste, or any text. Side by side or inline; copy or download the patch. |
| **HTML** | The document as HTML, the HTML that was pasted, and HTML source back to Markdown. |
| Top bar | Copy, download, share via link, print / save as PDF, history, clear. |
| ⓘ | Shortcuts and the browser extension (copy a selection, table or page as Markdown from the right-click menu). |

---

## Usage

1. Copy formatted text from anywhere (`Ctrl+C` / `⌘C`)
2. Paste into the app (`Ctrl+V` / `⌘V`) - or click **Paste from clipboard**, or drop a file
3. Copy the Markdown, download it, share it as a link, or print it to PDF

Pasting again replaces the document. Pasting rich text *inside* the editor converts it and inserts it at the cursor (plain text pastes as it is). Change the flavor or **ASCII punctuation** to convert the same paste again.

What the converter takes care of:

- **Bold, italic, strikethrough, super/subscript set with styles** rather than tags, as Google Docs, Word, OneNote and Apple Notes do - and Google Docs' "everything is bold" wrapper is ignored
- **Lists**: Word's paragraph-lists become real nested lists; Google Docs' sub-lists nest properly; checklists become task lists
- **Tables** become pipe tables GitHub and Pandoc both read: the first row is the header, cell line breaks are `<br>`, `|` is escaped, col/rowspans keep columns aligned. Layout tables (e-mails) are unwrapped instead. CommonMark gets a clean HTML table
- **Code**: fenced blocks with the language, from `<pre>`, highlighted pages, VS Code selections and chat assistants; never altered
- **Math**: KaTeX formulas keep their TeX source (`$…$`, `$$…$$`)
- **Line breaks**: hard breaks are kept, stray trailing ones dropped, double breaks become paragraphs
- **Escaping**: text that looks like Markdown, HTML tags or entities stays text; `snake_case` is left alone
- **Typographic punctuation** (curly quotes, dashes, …) and no-break spaces are kept as pasted; **ASCII punctuation** writes them the way Pandoc's `smart` extension expects
- **Links and images**: `javascript:` and `data:` links are dropped, local `file:` image paths are not leaked, tracking pixels are removed

**Keyboard:** `Ctrl/⌘+Enter` copy, `Ctrl/⌘+S` download, `Ctrl+H` history (Windows/Linux), `Esc` closes the open panel. Format, Clear, table and front matter changes and re-conversion can all be undone.

**Phones and tablets:** tap and hold the paste area and choose **Paste**, or tap **Paste from clipboard**.

Addresses of the former separate tool pages (`#toc`, `#links`, `#tables`, `#frontmatter`, `#format`, `#diff`, `#convert`, `#editor`) still work: they open the matching tool on this screen.

### Browser extension

Copy web content as Markdown without leaving the page:

- **Right-click selected text** → Copy as Markdown
- **Right-click inside a table** → Copy table as Markdown
- **Right-click anywhere** → Copy page as Markdown
- **Click toolbar icon** → open full editor

Download the latest extension zip from the [Releases page](https://github.com/ashok2ashok/markdown-tools/releases).

**Chrome / Edge:** Extensions → Enable Developer mode → Load unpacked → extract the zip and select the folder.

**Firefox:** `about:debugging` → This Firefox → Load Temporary Add-on → select `manifest.json` from the extracted folder.

**Safari:** Requires Xcode. Run `xcrun safari-web-extension-converter <extracted-folder>/`, open the generated Xcode project, and run on macOS target.

---

## Features

- **5 Markdown flavors** - GitHub (GFM), CommonMark, Pandoc, R Markdown, MultiMarkdown
- **One screen** - every tool works on the document in front of you; nothing is a separate page
- **Switchable editors** - plain textarea, EasyMDE, Toast UI WYSIWYG (lazy-loaded)
- **Print to PDF** - native browser print, selectable text, smart page breaks
- **Resizable** - drag the editor/preview divider or the tool panel, with mouse, touch or keyboard; expand either pane
- **Live preview** - rendered with [marked](https://github.com/markedjs/marked) + [github-markdown-css](https://github.com/sindresorhus/github-markdown-css), following the app's light/dark theme
- **Paste history** - last 50 pastes stored locally (can be switched off), browse and restore
- **Share via URL** - compressed markdown embedded in the URL hash; it never reaches a server
- **Dark mode** - follows system preference, toggle in the top bar
- **Keyboard navigation** - skip-to-content link, focusable split handles with arrow-key resize, ARIA roles
- **No server** - runs entirely in the browser, no data leaves your machine

---

## Security & privacy

- **Nothing is fetched from third parties.** Every library is self-hosted under `vendor/`; the Content-Security-Policy is `default-src 'none'; script-src 'self'` - no CDN, no inline script, no network calls.
- **Pasted and shared content is untrusted.** Previews go through DOMPurify with a config stricter than its default (no `<style>`, forms, inline styles or app-shadowing ids), links open in a new tab with `noopener`, and remote images are not loaded (no tracking pixels) - a placeholder shows their alt text.
- **Share links** are size-capped when opened (no decompression bombs) and fail safely when malformed.
- **Local storage only.** History and settings stay in this browser; history can be cleared or turned off.
- **Supply chain.** Versions are pinned in `package-lock.json`; `npm run vendor` builds `vendor/` from them and CI fails if the two differ. GitHub Actions are pinned to commit SHAs; Dependabot proposes updates.

---

## Tech stack

| Library | Version | Role |
|---------|---------|------|
| [Turndown](https://github.com/mixmark-io/turndown) | 7.2.5 | HTML → Markdown tree walk (rules live in `shared/html-to-md.js`) |
| [marked](https://github.com/markedjs/marked) | 18.4.4 | Markdown → HTML preview |
| [DOMPurify](https://github.com/cure53/DOMPurify) | 3.5.2 | Sanitize preview HTML |
| [github-markdown-css](https://github.com/sindresorhus/github-markdown-css) | 5.9.0 | Preview styling |
| [EasyMDE](https://github.com/Ionaru/easy-markdown-editor) | 2.21.0 | MD editor (optional, lazy-loaded) |
| [Toast UI Editor](https://github.com/nhn/tui.editor) | 3.2.3 | WYSIWYG editor (optional, lazy-loaded; bundled locally with DOMPurify 3.5.2). Deprecated upstream - a candidate for replacement |
| [Font Awesome](https://fontawesome.com) | 4.7.0 | EasyMDE toolbar icons |
| [esbuild](https://esbuild.github.io) | 0.28.2 | Bundles Toast UI and the browser extension |
| [sharp](https://sharp.pixelplumbing.com) | 0.35.6 | Generate extension PNG icons from SVG |

The web app has no build step: it is plain ES modules plus the files in `vendor/`. Extension requires `npm run build` in `extensions/`.

---

## Development

```bash
npm ci                 # dev dependencies (tests, vendoring)

# Serve the web app (any static server works)
npm run serve          # http://localhost:8080

# Run unit tests (converter on jsdom, utilities)
npm test

# Update a library: bump it in package.json, then rebuild vendor/
npm install <package>@<version> --save-dev --save-exact
npm run vendor         # regenerate vendor/ from node_modules
npm run vendor:check   # what CI runs: vendor/ must match the lockfile

# Build browser extension
cd extensions
npm ci
npm run build          # → extensions/dist/
npm run dev            # watch mode
```

### Layout

- `shared/html-to-md.js` - the HTML → Markdown engine (DOM clean-up, rules, tables, escaping), shared by the web app and the extension
- `shared/markdown.js` - Markdown → sanitized preview, used by every tool and by printing
- `shared/utils.js` - pure helpers (prettify, diff, slugs, links, YAML front matter, share links, pipe tables)
- `shared/store.js` - settings and history in `localStorage`
- `workspace/index.js` - the one screen: paste, editor, preview, tool strip
- `workspace/panels/*` - one module per tool panel, loaded when its tab is first opened
- `workspace/editors/*` - EasyMDE and Toast UI in the textarea's place
- `scripts/vendor.mjs` - builds `vendor/`
- `tests/` - `node --test`; `tests/html-to-md.test.mjs` specifies the converter

---

## License

Released under the [MIT License](LICENSE).

Originally forked from [euangoddard/clipboard2markdown](https://github.com/euangoddard/clipboard2markdown). Now a full markdown suite.

Upstream has since been rewritten (v2: Solid + TypeScript on Turndown), so its commits no longer merge here. Its converter improvements are ported into `shared/html-to-md.js` instead: bold and italic set with inline styles, valid GFM/Pandoc pipe tables, typographic punctuation kept by default with an ASCII switch, no-break space handling, the touch paste area, and plain-text pastes.
