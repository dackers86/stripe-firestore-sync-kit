import { readFileSync, readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { loadLimits } from '../scripts/mutation-limits.mjs';

describe('mutation-limits.json', () => {
  const text = readFileSync(new URL('../mutation-limits.json', import.meta.url), 'utf8');
  const file = JSON.parse(text);

  it('holds the approved limit of each folder, as counts', () => {
    expect(loadLimits(text)).toEqual({
      'src/webhook': 130,
      'src/subscriptions': 100,
      'src/payments': 150,
      'src/catalogue': 120,
      'src/checkout': 100,
      'src/customers': 80,
      'src/payment-sheet': 80,
      'src/claims': 50,
      'src/erasure': 50,
      'src/entitlements': 40,
      'src/invoices': 40,
      'src/backfill': 30,
      'src/auth': 20,
      'src/portal': 20,
      'src/kit': 50,
    });
  });

  it('has a limit for every folder of src that has source files, and writes the rule down', () => {
    const folders = readdirSync(new URL('../src', import.meta.url), { withFileTypes: true })
      .filter((e) => e.isDirectory())
      .map((e) => `src/${e.name}`)
      .sort();
    expect(Object.keys(file.limits).sort()).toEqual(folders);
    expect(file.rule).toMatch(/survivors/);
    expect(file.rule).toMatch(/\+ 3|plus 3/);
    expect(file.rule).toMatch(/next 10|ten/);
    expect(file.rule).toMatch(/report only/i);
  });
});
