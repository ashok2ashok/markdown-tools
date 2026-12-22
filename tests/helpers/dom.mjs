// Test harness: the HTML → Markdown engine on jsdom + the pinned Turndown build.
import { JSDOM } from 'jsdom';
import TurndownService from 'turndown';
import { createHtmlConverter } from '../../shared/html-to-md.js';

const { window } = new JSDOM('<!doctype html><html><body></body></html>');
const parser = new window.DOMParser();

export const converter = createHtmlConverter(TurndownService, {
  parseHtml: html => parser.parseFromString(html, 'text/html'),
});

/** convert(html, flavor | options) */
export function convert(html, opts = {}) {
  return converter.convert(html, typeof opts === 'string' ? { flavor: opts } : opts);
}
