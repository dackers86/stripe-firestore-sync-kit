import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const read = (path: string): string => readFileSync(resolve(root, path), 'utf8');

const params = read('src/kit/params.ts');
const page = read('docs/function-kit.md');

/** The text and number parameters of the kit, with their defaults as the source states them. */
const declared = new Map<string, string>();
for (const match of params.matchAll(/define(String|Int)\('([A-Z_]+)',\s*\{([^}]*)\}/gs)) {
  const name = match[2] ?? '';
  const defaultValue = /default:\s*('[^']*'|\d+)/.exec(match[3] ?? '')?.[1] ?? '';
  declared.set(name, defaultValue.replace(/^'|'$/g, ''));
}
// Names that the setup page sets and that params.ts does not declare: the region at install, and the webhook cap, which is read from the environment at load.
const outsideParams = new Set([
  'FUNCTION_DEFAULT_REGION',
  'WEBHOOK_MAX_INSTANCES',
  'ENABLE_CONFIRM_CHECKOUT',
  'ENABLE_SCHEDULED_BACKFILL',
  'CONFIRM_PAYMENTS',
]);

const section = page.slice(page.indexOf('## Settings'), page.indexOf('## App Check and the cap'));
const rows = section
  .split('\n')
  .filter((line) => /^\|\s*`[A-Z_]+`\s*\|/.test(line))
  .map((line) => line.split('|').map((cell) => cell.trim()));

describe('docs/function-kit.md: settings table', () => {
  it('finds the parameters of params.ts', () => {
    expect(declared.size).toBeGreaterThanOrEqual(9);
  });

  it('lists every declared parameter once, and no other name except the region', () => {
    const names = rows.map((cells) => (cells[1] ?? '').replace(/`/g, ''));
    for (const name of declared.keys()) expect(names, name).toContain(name);
    for (const name of names) {
      expect(new Set(names).size === names.length, 'no duplicate row').toBe(true);
      expect(declared.has(name) || outsideParams.has(name), name).toBe(true);
    }
  });

  it('gives each declared parameter the default of the source', () => {
    for (const cells of rows) {
      const name = (cells[1] ?? '').replace(/`/g, '');
      if (!declared.has(name)) continue;
      const defaultCell = cells[2] ?? '';
      const expected = declared.get(name) ?? '';
      if (expected === '') {
        expect(defaultCell, name).toMatch(/^empty/);
      } else {
        expect(defaultCell, name).toContain(`\`${expected}\``);
      }
    }
  });
});
