import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { deleteApp, getApps } from 'firebase-admin/app';
import { afterAll, afterEach, describe, expect, it } from 'vitest';

// A sample that exports functions is a module of the reader's own: it must load by itself, and beside the others in any order, because
// Firebase loads the whole code base at once. Loading makes no request.
const root = resolve(import.meta.dirname, '..');
const dir = join(root, 'test', '.sample-loads');
const read = (path: string): string => readFileSync(resolve(root, path), 'utf8');
const blocks = (path: string): string[] =>
  [...read(path).matchAll(/^```ts\n([\s\S]*?)\n```/gm)].map((m) => m[1] ?? '');

const MODULES = ['README.md', 'docs/installation-guide.md', 'docs/user-erasure.md']
  .flatMap((path) => blocks(path).map((code, i) => ({ name: `${path} block ${String(i)}`, code })))
  .filter((sample) => /^export const /m.test(sample.code) && /from 'firebase-/.test(sample.code));

let loaded = 0;
async function load(code: string): Promise<Record<string, unknown>> {
  loaded += 1;
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `sample${String(loaded)}.ts`);
  writeFileSync(
    file,
    code.replaceAll("'@dacks_developer/stripe-firestore-sync-kit/lib'", "'../../src/index.js'"),
  );
  return (await import(/* @vite-ignore */ file)) as Record<string, unknown>;
}

describe('the samples that export functions load as modules', () => {
  afterEach(async () => {
    for (const app of getApps()) await deleteApp(app);
  });
  afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('finds them, the erasure sample among them', () => {
    expect(MODULES.length).toBeGreaterThanOrEqual(5);
    expect(MODULES.some((sample) => sample.code.includes('eraseOnUserDeleted'))).toBe(true);
  });

  it.each(MODULES)('$name loads by itself', async ({ code }) => {
    expect(Object.keys(await load(code)).length).toBeGreaterThan(0);
  });

  it('all load into one process, the erasure sample first', async () => {
    const ordered = [...MODULES].sort(
      (a, b) =>
        Number(b.code.includes('eraseOnUserDeleted')) -
        Number(a.code.includes('eraseOnUserDeleted')),
    );
    for (const sample of ordered) await load(sample.code);
  });
});
