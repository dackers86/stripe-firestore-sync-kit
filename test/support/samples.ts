// Every TypeScript sample of the shipped pages and the examples, by id. The emulator test runs each id; a unit test fails for a sample that
// has none. An id is the file and, for a page, the number of its `ts` block, counted from 0.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export const root = join(import.meta.dirname, '..', '..');

/** Id to code, for every sample found. */
export function findSamples(): Map<string, string> {
  const found = new Map<string, string>();
  const pages = [
    'README.md',
    'docs/function-kit.md',
    ...readdirSync(join(root, 'docs'))
      .filter((name) => name.endsWith('.md'))
      .map((name) => `docs/${name}`),
  ];
  for (const page of pages) {
    const text = readFileSync(join(root, page), 'utf8');
    [...text.matchAll(/^```(?:ts|typescript)\n([\s\S]*?)\n```/gm)].forEach((match, index) => {
      found.set(`${page}#${String(index)}`, match[1] ?? '');
    });
  }
  for (const name of readdirSync(join(root, 'examples'))) {
    const file = `examples/${name}/index.ts`;
    if (existsSync(join(root, file))) found.set(file, readFileSync(join(root, file), 'utf8'));
  }
  return found;
}

/** The ids that have a run in `test/emulator/samples-run.test.ts`. */
export const RUN_SAMPLES = [
  'README.md#0',
  'docs/client-readable-catalogue.md#0',
  'docs/client-readable-catalogue.md#1',
  'docs/client-readable-catalogue.md#2',
  'docs/installation-guide.md#0',
  'docs/installation-guide.md#1',
  'docs/installation-guide.md#2',
  'docs/installation-guide.md#3',
  'docs/installation-guide.md#4',
  'docs/installation-guide.md#5',
  'docs/mobile-payment-sheet.md#0',
  'docs/mobile-payment-sheet.md#1',
  'docs/mobile-payment-sheet.md#2',
  'docs/mobile-payment-sheet.md#3',
  'docs/operations.md#0',
  'docs/operations.md#1',
  'docs/user-erasure.md#0',
  'docs/user-erasure.md#1',
  'docs/user-erasure.md#2',
  'examples/checkout-and-portal/index.ts',
  'examples/entitlement-claims/index.ts',
  'examples/scheduled-backfill/index.ts',
] as const;

export type SampleId = (typeof RUN_SAMPLES)[number];
