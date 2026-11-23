// The sources the upstream watcher reads, and one parser per kind of source. Parsers use plain string rules on untrusted text; they
// never run it and they return [] for anything that is not the shape they expect.
import { createHash } from 'node:crypto';
import { decode, stripMarkup, words } from './upstream-text.mjs';

/** The sources. `affects` is a fixed sentence about the part of the kit a change may touch; nothing from a fetched page goes into it. */
export const SOURCES = [
  {
    id: 'stripe-node',
    kind: 'atom',
    label: 'stripe-node',
    url: 'https://github.com/stripe/stripe-node/releases.atom',
    affects: 'the Stripe clients',
  },
  {
    id: 'firebase-functions',
    kind: 'atom',
    label: 'firebase-functions',
    url: 'https://github.com/firebase/firebase-functions/releases.atom',
    affects: 'the function wrapper',
  },
  {
    id: 'firebase-tools',
    kind: 'atom',
    label: 'firebase-tools',
    url: 'https://github.com/firebase/firebase-tools/releases.atom',
    affects: 'the emulator tests',
  },
  {
    id: 'firebase-admin-node',
    kind: 'atom',
    label: 'firebase-admin',
    url: 'https://github.com/firebase/firebase-admin-node/releases.atom',
    affects: 'the function wrapper and the Firestore stores',
  },
  {
    id: 'firebase-blog',
    kind: 'rss',
    label: 'Firebase blog',
    url: 'https://firebase.blog/rss.xml',
    affects:
      'any Firebase part: check whether the post concerns functions, Firestore or the emulator',
  },
  {
    id: 'stripe-changelog',
    kind: 'page',
    label: 'Stripe API changelog',
    url: 'https://docs.stripe.com/changelog',
    affects: 'the pinned Stripe API version',
  },
  {
    id: 'cloud-functions-runtime',
    kind: 'page',
    label: 'Cloud Functions runtime support',
    url: 'https://docs.cloud.google.com/functions/docs/concepts/exec',
    affects: 'the Node engine range and the Node versions the checks run on',
  },
  {
    id: 'stripe-upgrades',
    kind: 'page',
    label: 'Stripe upgrade notes',
    url: 'https://docs.stripe.com/upgrades',
    affects: 'the pinned Stripe API version',
  },
  {
    id: 'firestore-release-notes',
    kind: 'page',
    label: 'Firestore release notes',
    url: 'https://cloud.google.com/firestore/docs/release-notes',
    affects: 'the Firestore stores',
  },
  {
    id: 'firebase-releases',
    kind: 'page',
    label: 'Firebase release notes',
    url: 'https://firebase.google.com/support/releases',
    affects: 'the function wrapper, the Firestore stores and the emulator tests',
  },
  {
    id: 'firebase-extensions',
    kind: 'page',
    label: 'Firebase Extensions docs',
    url: 'https://firebase.google.com/docs/extensions',
    affects: 'the kit packaging: look for a new migration or function kit page',
  },
];

export const PRERELEASE = /-(alpha|beta|rc|preview|canary|next|dev)(?:[.\d-]|$)/i;

const MONTHS = [
  'january',
  'february',
  'march',
  'april',
  'may',
  'june',
  'july',
  'august',
  'september',
  'october',
  'november',
  'december',
];

function isoDate(value) {
  const ms = Date.parse(String(value).trim());
  return Number.isNaN(ms) ? null : new Date(ms).toISOString().slice(0, 10);
}
function tag(block, name) {
  const m = new RegExp(`<${name}\\b[^>]*>([\\s\\S]*?)</${name}>`, 'i').exec(block);
  return m ? decode(m[1]) : '';
}

/** The entries of a GitHub releases feed: { id, title, date, text }. Anything that is not that shape gives []. */
export function parseAtom(xml) {
  const out = [];
  for (const m of String(xml).matchAll(/<entry\b[^>]*>([\s\S]*?)<\/entry>/gi)) {
    const block = m[1];
    const id = words(tag(block, 'id'));
    const title = words(stripMarkup(tag(block, 'title')));
    if (!id || !title) continue;
    out.push({
      id,
      title,
      date: isoDate(tag(block, 'updated') || tag(block, 'published')),
      text: words(stripMarkup(decode(tag(block, 'content') || tag(block, 'summary')))),
    });
  }
  return out;
}

/** The items of an RSS feed: { id, title, date, text }. */
export function parseRss(xml) {
  const out = [];
  for (const m of String(xml).matchAll(/<item\b[^>]*>([\s\S]*?)<\/item>/gi)) {
    const block = m[1];
    const id = words(tag(block, 'guid') || tag(block, 'link'));
    const title = words(stripMarkup(tag(block, 'title')));
    if (!id || !title) continue;
    out.push({
      id,
      title,
      date: isoDate(tag(block, 'pubDate')),
      text: words(stripMarkup(decode(tag(block, 'description')))),
    });
  }
  return out;
}

const headings = (html, level) =>
  [...String(html).matchAll(new RegExp(`<h${level}\\b[^>]*>([\\s\\S]*?)</h${level}>`, 'gi'))].map(
    (m) => words(decode(stripMarkup(m[1]))),
  );

function monthDay(text) {
  const m = /^([A-Z][a-z]+) (\d{1,2}), (\d{4})$/.exec(text);
  const month = m ? MONTHS.indexOf(m[1].toLowerCase()) : -1;
  if (!m || month < 0) return null;
  return `${m[3]}-${String(month + 1).padStart(2, '0')}-${m[2].padStart(2, '0')}`;
}

/** Dated headings (h2) with the headings and first paragraph under each. */
function datedSections(html) {
  const parts = String(html).split(/(?=<h2\b)/i);
  const out = [];
  for (const part of parts) {
    const head = /^<h2\b[^>]*>([\s\S]*?)<\/h2>/i.exec(part);
    const date = head ? monthDay(words(decode(stripMarkup(head[1])))) : null;
    if (!date) continue;
    const body = part.slice(head[0].length).split(/<h2\b/i)[0];
    const sub = headings(body, 3).filter(Boolean);
    const para = /<p\b[^>]*>([\s\S]*?)<\/p>/i.exec(body);
    out.push({
      id: date,
      title: date,
      date,
      text: words(stripMarkup(decode(sub.length ? sub.join('; ') : para ? para[1] : ''))),
    });
  }
  return out;
}

/** The entries of one source, from the text of its address. Pages give one entry per dated heading, or one entry for the headings as a whole. */
export function extractEntries(source, text) {
  if (source.kind === 'atom') return parseAtom(text);
  if (source.kind === 'rss') return parseRss(text);
  if (source.id === 'stripe-changelog') {
    return headings(text, 3)
      .filter((h) => /^\d{4}-\d{2}-\d{2}\.[a-z]+$/.test(h))
      .map((h) => ({ id: h, title: h, date: h.slice(0, 10), text: '' }));
  }
  if (source.id === 'firestore-release-notes' || source.id === 'firebase-releases')
    return datedSections(text);
  const list = headings(text, 2).filter(Boolean);
  if (list.length === 0) return [];
  const hash = createHash('sha256').update(list.join('\n')).digest('hex').slice(0, 12);
  return [{ id: `headings:${hash}`, title: 'headings', date: null, text: list.join('; ') }];
}
