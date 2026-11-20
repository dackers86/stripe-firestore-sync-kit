// Text handling for the upstream watcher: everything fetched is untrusted, so every piece of it is stripped of markup, links,
// mentions and references and cut to a fixed length before it can reach an issue. Nothing here runs, opens or fetches anything.
import { createHash } from 'node:crypto';

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
export function decode(text) {
  return String(text)
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
      if (e[0] === '#') {
        const code =
          e[1] === 'x' || e[1] === 'X'
            ? Number.parseInt(e.slice(2), 16)
            : Number.parseInt(e.slice(1), 10);
        return Number.isInteger(code) && code > 31 && code < 0x110000
          ? String.fromCodePoint(code)
          : ' ';
      }
      return ENTITIES[e.toLowerCase()] ?? m;
    });
}

/** Removes comments, script and style blocks and every tag, then any stray angle bracket. */
export function stripMarkup(text) {
  return String(text)
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(script|style)\b[\s\S]*?<\/\1\s*>/gi, ' ')
    .replace(/<[^>]*>/g, ' ')
    .replace(/[<>]/g, ' ');
}

/** Control characters, invisible and text-direction characters are what hostile text hides behind: each becomes a space. */
function isHidden(code) {
  return (
    code < 32 ||
    (code >= 127 && code <= 159) ||
    (code >= 0x200b && code <= 0x200f) ||
    (code >= 0x202a && code <= 0x202e) ||
    (code >= 0x2066 && code <= 0x2069) ||
    code === 0xfeff
  );
}
const URL_TEXT = /\b(?:https?:\/\/|www\.)\S*/gi;

export function words(text) {
  return Array.from(String(text), (ch) => (isHidden(ch.codePointAt(0)) ? ' ' : ch))
    .join('')
    .replace(/\s+/g, ' ')
    .trim();
}
function cap(text, max, ellipsis = '…') {
  return text.length > max ? `${text.slice(0, max).trimEnd()}${ellipsis}` : text;
}

/**
 * Untrusted text made safe for an issue body: markup, links, backticks, brackets, mentions and references are removed or
 * spelled out, control and direction characters become spaces, and the result is cut to `max` characters.
 */
export function clean(text, max) {
  const plain = words(stripMarkup(text))
    .replace(URL_TEXT, ' ')
    .replace(/[`\\[\]()!|~]/g, ' ')
    .replace(/@/g, '(at)')
    .replace(/#/g, '(num)');
  return cap(words(plain), max);
}

/** A title of plain characters only, so a title can never carry a mention, a reference, a link or markup. */
export function safeTitle(text) {
  const plain = words(stripMarkup(text))
    .replace(URL_TEXT, ' ')
    .replace(/[^A-Za-z0-9 .,:;_+/-]/g, ' ');
  return cap(words(plain), 80, '');
}

export function keyOf(sourceId, entryId) {
  return createHash('sha256').update(`${sourceId}\n${entryId}`).digest('hex').slice(0, 12);
}
export const marker = (key) => `<!-- upstream:${key} -->`;
export const sourceMarker = (id) => `<!-- upstream-source:${id} -->`;
export const failureMarker = (id) => `<!-- upstream-failure:${id} -->`;
