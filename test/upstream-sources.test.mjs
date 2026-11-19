import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { SOURCES, parseAtom, parseRss } from '../scripts/upstream-sources.mjs';

const fx = (name) => readFileSync(new URL(`./fixtures/upstream/${name}`, import.meta.url), 'utf8');

describe('the source list', () => {
  it('has the five feeds and the five pages, each with an https address, a label and a part of the kit it may affect', () => {
    expect(SOURCES.map((s) => s.id)).toEqual([
      'stripe-node',
      'firebase-functions',
      'firebase-tools',
      'firebase-admin-node',
      'firebase-blog',
      'stripe-changelog',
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
    expect(SOURCES.filter((s) => s.kind === 'page')).toHaveLength(5);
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
  it('returns nothing, without throwing, for text that is not the expected shape', () => {
    for (const junk of ['', 'not xml', '<html></html>', '\u0000\u0001', '<entry><id>x</id>']) {
      expect(parseAtom(junk)).toEqual([]);
      expect(parseRss(junk)).toEqual([]);
    }
  });
});
