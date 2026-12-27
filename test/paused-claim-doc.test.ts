import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const read = (path: string) => readFileSync(resolve(root, path), 'utf8').replace(/\s+/g, ' ');
const concept = read('okf/concepts/claims-and-entitlements.md');
const guide = read('docs/installation-guide.md');
const changelog = read('CHANGELOG.md');
const source = read('src/claims/subscription-claims.ts');

describe('the pages on a paused payment collection and the claim', () => {
  it('name the option, both values, the default, and that the status stays as it was', () => {
    for (const text of [concept, guide]) {
      expect(text).toContain('pausedCollection');
      expect(text).toContain('not_entitled');
      expect(text).toContain('entitled');
    }
    expect(concept).toContain('leaves its status as it was');
    expect(concept).toContain('keeps the claim');
    expect(guide).toContain('keeps its status in Stripe');
  });

  it('tell a custom store how to report a pause, and that a store without it is read as not paused', () => {
    expect(concept).toContain('`paused: true`');
    expect(concept).toContain('read as not paused');
  });

  it('cite the Stripe page on pausing collection, and the changelog says what changed', () => {
    expect(concept).toContain('https://docs.stripe.com/billing/subscriptions/pause-payment');
    expect(changelog).toContain('`pausedCollection` (#766)');
    expect(changelog).toContain('behaviour unchanged');
  });

  it('match the code: the default is entitled and the option is checked', () => {
    expect(source).toContain("input.pausedCollection ?? 'entitled'");
    expect(source).toContain('Default `entitled`');
  });
});
