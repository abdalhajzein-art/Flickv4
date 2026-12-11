/**
 * Shared HTML parsing helpers for providers.
 *
 * `node-html-parser` exports a class literally named `HTMLElement`, which
 * collides with the DOM lib's global type of the same name and confuses
 * TypeScript. Every provider imports the element type from HERE instead.
 */

import { parse } from 'node-html-parser';
import type { HTMLElement as ParserElement } from 'node-html-parser';

export { parse };
/** A parsed HTML element (node-html-parser's HTMLElement, renamed). */
export type ParsedElement = ParserElement;

/** Decode HTML entities the way Jsoup does (the subset the sites use). */
export const decodeEntities = (text: string): string =>
  text
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;|&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>');
