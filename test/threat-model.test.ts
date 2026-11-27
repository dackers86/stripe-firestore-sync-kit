import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const root = new URL('..', import.meta.url);
const read = (path: string): string => readFileSync(new URL(path, root), 'utf8');
const page = read('docs/threat-model.md');

describe('the threat model page', () => {
  it('covers each area that a review before a release looks at', () => {
    for (const heading of [
      'Keys and logs',
      'Webhook forgery and replay',
      'One user acting as another',
      'Security rules',
      'Paying twice',
      'Test and live mixed up',
      'Many calls by one attacker',
      'A deleted or erased user',
      'Dependencies, the package and the repository',
      'What this does not cover',
    ]) {
      expect(page, heading).toContain(heading);
    }
    // every area says what stops the threat and what stays possible
    const areas = page.split('\n### ').slice(1);
    expect(areas.length).toBeGreaterThanOrEqual(9);
    for (const area of areas) {
      expect(area, area.split('\n')[0]).toMatch(/Controls/);
      expect(area, area.split('\n')[0]).toMatch(/Limits/);
    }
  });

  it('names only files that exist', () => {
    const named = [...page.matchAll(/`((?:src|function-kit)\/[^`]*|firestore\.rules)`/g)].map(
      (match) => match[1] ?? '',
    );
    const linked = [...page.matchAll(/\]\(([a-z-]+\.md)\)/g)].map((m) => `docs/${m[1] ?? ''}`);
    expect(named.length).toBeGreaterThan(0);
    for (const path of [...named, ...linked]) {
      expect(existsSync(fileURLToPath(new URL(path, root))), path).toBe(true);
    }
  });

  it('says what the rules and the function kit settings really do', () => {
    const rules = read('firestore.rules');
    expect(read('function-kit/rules/firestore.rules')).toBe(rules);
    const readable = [...rules.matchAll(/match \/(\w+)\/\{id\} \{\n\s+allow read: if request/g)];
    expect(readable.map((m) => m[1]).sort()).toEqual([
      'stripeCustomerRecords',
      'stripeInvoices',
      'stripePayments',
      'stripeSubscriptions',
    ]);
    expect(rules).not.toMatch(/allow (?:[a-z, ]*write[a-z, ]*): if (?!false)/);
    const params = read('function-kit/src/params.ts');
    expect(params).toMatch(/defineString\('ENFORCE_APP_CHECK', \{\n\s+default: 'off'/);
    expect(params).toMatch(/defineInt\('CALLABLE_MAX_INSTANCES', \{\n\s+default: 10,/);
    expect(page).toContain('App Check is **off by default**');
    expect(read('src/webhook/handler.ts')).toContain("'toleranceSeconds'");
    expect(read('src/webhook/handler.ts')).toContain('input.toleranceSeconds, 300,');
    expect(read('src/webhook/handler.ts')).toContain('input.ttlDays, 30,');
  });
});
