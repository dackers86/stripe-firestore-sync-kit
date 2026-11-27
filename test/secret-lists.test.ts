import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

// Every place that tells a reader which secrets to set must name every secret that the code beside it declares.
const root = resolve(import.meta.dirname, '..');
const read = (path: string): string => readFileSync(resolve(root, path), 'utf8');

const declared = (code: string): string[] => [
  ...new Set([...code.matchAll(/defineSecret\('([A-Z0-9_]+)'\)/g)].map((m) => m[1] as string)),
];
const between = (text: string, from: string, to: string): string => {
  const start = text.indexOf(from);
  const end = text.indexOf(to, start);
  expect(start, from).toBeGreaterThanOrEqual(0);
  expect(end, to).toBeGreaterThan(start);
  return text.slice(start, end);
};
const guide = read('docs/installation-guide.md');
const PAGES = ['README.md', 'docs/installation-guide.md', 'docs/user-erasure.md'];
const EXAMPLES = ['checkout-and-portal', 'entitlement-claims'];

describe('every list of secrets names every secret the samples declare', () => {
  it('finds the secrets the samples declare', () => {
    expect(declared(guide).sort()).toEqual([
      'ERASED_MARK_KEY',
      'STRIPE_KEY',
      'STRIPE_WEBHOOK_SECRET',
    ]);
  });

  it('in the commands of the installation guide that store them', () => {
    const section = between(guide, '## 2. Secrets', '## 3.');
    for (const name of declared(guide))
      expect(section, name).toContain(`firebase functions:secrets:set ${name}\n`);
  });

  it('in the local secrets file of the emulator walkthrough, for the sample it runs', () => {
    const sample = between(guide, '## 5. Wiring', '## 6.');
    const walk = between(guide, '## 8. Run it on the local emulators', '## 9. Check it');
    const command = walk.split('\n').find((line) => line.startsWith("printf '")) ?? '';
    expect(declared(sample).length).toBeGreaterThanOrEqual(3);
    for (const name of declared(sample)) expect(command, name).toContain(`${name}=`);
  });

  it('in the example environment file', () => {
    const file = read('.env.example');
    const all = [...PAGES, ...EXAMPLES.map((name) => `examples/${name}/index.ts`)].flatMap((path) =>
      declared(read(path)),
    );
    for (const name of new Set(all)) expect(file, name).toMatch(new RegExp(`^${name}=`, 'm'));
  });

  it.each(EXAMPLES)('in the README of the %s example', (name) => {
    const page = read(`examples/${name}/README.md`);
    for (const secret of declared(read(`examples/${name}/index.ts`)))
      expect(page, secret).toContain(`\`${secret}\``);
  });

  it('in the local secrets file of the function kit setup page', () => {
    const page = read('docs/function-kit-setup.md');
    const file = between(page, '.secret.local` with the plain names', '\n6. ');
    const names = declared(read('function-kit/src/params.ts'));
    expect(names).toContain('ERASED_MARK_KEY');
    for (const name of names) expect(file, name).toMatch(new RegExp(`^\\s*${name}=`, 'm'));
  });
});
