import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const root = fileURLToPath(new URL('..', import.meta.url));
const read = (path: string) => readFileSync(join(root, path), 'utf8');

type Owners = Record<string, string>;

/** -> each collection the rules name, with the field that owns a readable document, or `none`. */
const inRules = (rules: string): Owners =>
  Object.fromEntries(
    [...rules.matchAll(/match \/(\w+)\/\{id\} \{([^}]*)\}/g)].map((match) => [
      String(match[1]),
      /resource\.data\.(\w+) == request\.auth\.uid/.exec(String(match[2]))?.[1] ?? 'none',
    ]),
  );

/** -> the same from the table of the guide: one row for each collection, its owner field last. */
const inTable = (guide: string): Owners =>
  Object.fromEntries(
    [...guide.matchAll(/^\| `(\w+)`\s*\|[^|]*\|\s*`?(\w+)`?\s*\|$/gm)].map((match) => [
      String(match[1]),
      String(match[2]),
    ]),
  );

describe('the table of the security rules guide', () => {
  const rules = read('firestore.rules');
  const guide = read('okf/concepts/security-rules.md');

  it('lists every collection of the rules file, and no other, with its owner field', () => {
    expect(inTable(guide)).toEqual(inRules(rules));
  });

  it('reads every block of the rules file', () => {
    // every `match` but the database one and the catch-all is a collection
    expect(Object.keys(inRules(rules))).toHaveLength((rules.match(/\bmatch \//g)?.length ?? 0) - 2);
  });

  it('would find a missing row', () => {
    const without = guide.replace(/^\| `stripeTrials`.*\n/m, '');
    expect(without).not.toBe(guide);
    expect(inTable(without)).not.toEqual(inRules(rules));
  });
});
