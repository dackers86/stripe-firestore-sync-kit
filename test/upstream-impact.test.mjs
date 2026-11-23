import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { IMPACT_MAP } from '../scripts/upstream-impact-map.mjs';
import { buildDraft, matchRows, readItems } from '../scripts/upstream-impact.mjs';
import { SOURCES } from '../scripts/upstream-sources.mjs';

const TODAY = '2026-11-23';
const FIXTURE = new URL('./fixtures/upstream-items/last-five.json', import.meta.url);
const items = readItems(JSON.parse(readFileSync(FIXTURE, 'utf8')));
const draftOf = (sourceId) => {
  const item = items.find((i) => i.source.id === sourceId);
  return buildDraft(item.source, item.entry, { today: TODAY });
};
const source = (id) => SOURCES.find((s) => s.id === id);
const entry = (title, text = '') => ({ id: `id-${title}`, title, date: '2026-11-20', text });

describe('the last five watcher items (a saved copy)', () => {
  it('is five items from five sources', () => {
    expect(items.map((i) => i.source.id)).toEqual([
      'stripe-node',
      'firebase-tools',
      'firebase-blog',
      'firebase-releases',
      'stripe-upgrades',
    ]);
  });

  it('gives each a draft that names the right module', () => {
    expect(draftOf('stripe-node').areas).toEqual(['stripe-clients']);
    expect(draftOf('stripe-node').text).toContain('`src/checkout/stripe-client.ts`');
    expect(draftOf('firebase-tools').areas[0]).toBe('emulator');
    expect(draftOf('firebase-tools').text).toContain('`scripts/test-emulator.mjs`');
    expect(draftOf('firebase-releases').areas).toEqual(
      expect.arrayContaining(['function-wrapper', 'firestore', 'emulator']),
    );
    expect(draftOf('firebase-releases').text).toContain('`src/webhook/function.ts`');
    expect(draftOf('stripe-upgrades').areas[0]).toBe('api-version');
    expect(draftOf('stripe-upgrades').text).toContain('`src/checkout/stripe-client.ts`');
  });

  it('gives the change that matches nothing a draft that says so, with low severity and no files', () => {
    const draft = draftOf('firebase-blog');
    expect(draft.mapped).toBe(false);
    expect(draft.severity).toBe('low');
    expect(draft.text).toContain('No mapping: this change matches no area');
    expect(draft.text).not.toContain('## Files to look at');
    expect(draft.text).not.toContain('## Suggested test');
  });

  it('puts impact, files, a suggested test and a severity in every mapped draft', () => {
    for (const id of ['stripe-node', 'firebase-tools', 'firebase-releases', 'stripe-upgrades']) {
      const { text, severity } = draftOf(id);
      for (const part of ['## Impact', '## Files to look at', '## Suggested test', '- Severity:']) {
        expect(text, `${id} ${part}`).toContain(part);
      }
      expect(['high', 'medium']).toContain(severity);
    }
  });
});

describe('matchRows', () => {
  it('puts the rows of the source first, then rows whose words the change contains, at most four', () => {
    const rows = matchRows(
      source('stripe-node'),
      entry('v1.0', 'webhook invoice subscription payment intent'),
    );
    expect(rows[0].row.id).toBe('stripe-clients');
    expect(rows[0].bySource).toBe(true);
    expect(rows.length).toBeLessThanOrEqual(4);
    expect(rows.slice(1).every((r) => !r.bySource)).toBe(true);
  });

  it('matches whole words only, in any case, and not a word that merely contains one', () => {
    const none = matchRows(
      source('firebase-blog'),
      entry('Repriced', 'a priced item and an invoiced note and productive'),
    );
    expect(none).toEqual([]);
    const some = matchRows(source('firebase-blog'), entry('New INVOICE rules', ''));
    expect(some.map((r) => r.row.id)).toEqual(['invoices']);
    const hyphen = matchRows(source('firebase-blog'), entry('firebase-functions gets a new flag'));
    expect(hyphen.map((r) => r.row.id)).toEqual(['function-wrapper']);
  });

  it('uses the table it is given', () => {
    const map = [
      {
        id: 'x',
        area: 'x area',
        sources: [],
        keywords: ['zebra'],
        src: [],
        concepts: [],
        tests: [],
        suggest: '',
      },
    ];
    expect(matchRows(source('firebase-blog'), entry('a zebra'), map).map((r) => r.row.id)).toEqual([
      'x',
    ]);
    expect(matchRows(source('firebase-blog'), entry('a lion'), map)).toEqual([]);
    expect(IMPACT_MAP.length).toBeGreaterThan(10);
  });
});

describe('a draft', () => {
  it('has a safe, stable file name made of the date, the source and the key of the change', () => {
    const a = draftOf('stripe-node');
    expect(a.name).toMatch(/^2026-11-23-stripe-node-[0-9a-f]{12}\.md$/);
    expect(draftOf('stripe-node').name).toBe(a.name);
    expect(
      new Set(['stripe-node', 'firebase-tools', 'firebase-blog'].map((id) => draftOf(id).name))
        .size,
    ).toBe(3);
  });

  it('carries no markup, mention, link, reference or backtick from hostile fetched text', () => {
    const hostile = entry(
      '<script>alert(1)</script> @octocat see https://evil.example/x #123 `rm -rf`',
      'Click [here](https://evil.example) <img src=x onerror=1> @everyone #9 ```fence``` www.evil.example',
    );
    const { text } = buildDraft(source('stripe-node'), hostile, { today: TODAY });
    const excerpt = text.split('## What changed')[1].split('## Impact')[0];
    for (const bad of [
      '<',
      '>',
      '@octocat',
      '@everyone',
      'http',
      'www.',
      '#123',
      '#9',
      'rm -rf`',
    ]) {
      expect(excerpt, bad).not.toContain(bad);
    }
    expect(excerpt.match(/```/g)).toHaveLength(2); // only the two fences of the template
    expect(text.split('\n')[0]).toMatch(/^# Impact note \(draft\): [A-Za-z0-9 .,:;_+/-]+$/);
  });

  it('says that it is a draft and that nothing was filed', () => {
    expect(draftOf('stripe-node').text).toContain('Status: draft.');
    expect(draftOf('stripe-node').text).toContain('Nothing was filed and no code was changed.');
  });
});
