import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { SOURCES, extractEntries, parseAtom, parseRss } from '../scripts/upstream-sources.mjs';

const fx = (name) => readFileSync(new URL(`./fixtures/upstream/${name}`, import.meta.url), 'utf8');
const source = (id) => SOURCES.find((s) => s.id === id);

describe('the source list', () => {
  it('has the five feeds and the six pages, each with an https address, a label and a part of the kit it may affect', () => {
    expect(SOURCES.map((s) => s.id)).toEqual([
      'stripe-node',
      'firebase-functions',
      'firebase-tools',
      'firebase-admin-node',
      'firebase-blog',
      'stripe-changelog',
      'cloud-functions-runtime',
      'stripe-upgrades',
      'firestore-release-notes',
      'firebase-releases',
      'firebase-extensions',
    ]);
    for (const s of SOURCES) {
      expect(s.url, s.id).toMatch(/^https:\/\//);
      expect(s.label.length, s.id).toBeGreaterThan(3);
      expect(s.affects.length, s.id).toBeGreaterThan(3);
    }
    expect(SOURCES.filter((s) => s.kind === 'atom')).toHaveLength(4);
    expect(SOURCES.filter((s) => s.kind === 'page')).toHaveLength(6);
  });
});

describe('the parsers, one per kind of source, on saved fixtures', () => {
  it('reads the entries of a GitHub releases feed: id, title, date and a plain-text summary', () => {
    const entries = parseAtom(fx('stripe-node.atom'));
    expect(entries.map((e) => e.title)).toEqual([
      'v23.3.0-beta.1',
      'v23.3.0-alpha.1',
      'v23.2.0',
      'v23.1.0',
    ]);
    expect(entries[2]).toMatchObject({
      id: expect.stringContaining('v23.2.0'),
      date: '2026-11-19',
    });
    expect(entries[3].date).toBe('2026-10-29');
    expect(typeof entries[0].text).toBe('string');
  });
  it('reads a second feed the same way', () => {
    expect(parseAtom(fx('firebase-tools.atom')).map((e) => e.title)).toEqual([
      'v15.37.0',
      'v15.36.0',
    ]);
  });
  it('reads the items of the Firebase blog feed', () => {
    const items = parseRss(fx('firebase-blog.rss'));
    expect(items).toHaveLength(3);
    expect(items[0]).toMatchObject({
      title: 'Crashlytics for web is now in public preview',
      date: '2026-11-19',
    });
    expect(items[0].id).toContain('firebase.blog');
  });
  it('reads the dated headings of the Stripe API changelog as one entry per version', () => {
    const entries = extractEntries(source('stripe-changelog'), fx('stripe-changelog.html'));
    expect(entries.map((e) => [e.id, e.date])).toEqual([
      ['2026-10-28.endive', '2026-10-28'],
      ['2026-09-30.endive', '2026-09-30'],
    ]);
  });
  it('reads the dated headings of the Firestore release notes and of the Firebase release notes', () => {
    expect(
      extractEntries(source('firestore-release-notes'), fx('firestore-release-notes.html')).map(
        (e) => e.date,
      ),
    ).toEqual(['2026-10-22', '2026-10-19', '2026-09-04']);
    expect(
      extractEntries(source('firebase-releases'), fx('firebase-releases.html')).map((e) => e.date),
    ).toEqual(['2026-11-18', '2026-11-17', '2026-11-12']);
  });
  it('turns a page without dates into one entry whose id is the hash of its headings only', () => {
    const [a] = extractEntries(source('stripe-upgrades'), fx('stripe-upgrades.html'));
    const [sameHeadings] = extractEntries(
      source('stripe-upgrades'),
      fx('stripe-upgrades-text-only.html'),
    );
    const [changed] = extractEntries(source('stripe-upgrades'), fx('stripe-upgrades-changed.html'));
    expect(a.id).toMatch(/^headings:[0-9a-f]{12}$/);
    expect(sameHeadings.id).toBe(a.id); // text outside the headings does not count
    expect(changed.id).not.toBe(a.id);
    expect(a.date).toBeNull();
    const [e1] = extractEntries(source('firebase-extensions'), fx('firebase-extensions.html'));
    const [e2] = extractEntries(
      source('firebase-extensions'),
      fx('firebase-extensions-changed.html'),
    );
    expect(e1.id).not.toBe(e2.id);
  });
  it('returns nothing, without throwing, for text that is not the expected shape', () => {
    for (const junk of ['', 'not xml', '<html></html>', '\u0000\u0001', '<entry><id>x</id>']) {
      expect(parseAtom(junk)).toEqual([]);
      expect(parseRss(junk)).toEqual([]);
      for (const s of SOURCES.filter((x) => x.kind === 'page'))
        expect(Array.isArray(extractEntries(s, junk))).toBe(true);
    }
  });
});
