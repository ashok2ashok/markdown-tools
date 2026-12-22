// The extension converts with the same engine as the web app (shared/html-to-md.js);
// only the Turndown build differs: bundled from npm here, self-hosted there.
import TurndownService from 'turndown';
import { createHtmlConverter } from '../../../shared/html-to-md.js';

const converter = createHtmlConverter(TurndownService);

/**
 * HTML → Markdown.
 *   flavor            'gfm' | 'commonmark' | 'pandoc' | 'rmarkdown' | 'multimarkdown'
 *   asciiPunctuation  write “quotes”, dashes and … in ASCII
 *   baseUrl           resolves relative links and images (pass the page's address)
 */
export function htmlToMarkdown(html, { flavor = 'gfm', asciiPunctuation = false, baseUrl = '' } = {}) {
  return converter.convert(html, { flavor, asciiPunctuation, baseUrl });
}
