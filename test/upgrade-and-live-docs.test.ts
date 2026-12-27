import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const read = (path: string): string => readFileSync(resolve(root, path), 'utf8');

const operations = read('docs/operations.md');
const live = read('docs/live-setup.md');

describe('the upgrade, rollback and gone-id sections', () => {
  it('has the upgrade and rollback section and the gone-ids section', () => {
    expect(operations).toContain('## Upgrade and roll back');
    expect(operations).toContain('### What to do with the lists of gone ids');
  });

  it('names the two lists as the source reports them', () => {
    expect(read('src/catalogue/sync.ts')).toContain('goneIds');
    expect(operations).toContain('`reconciled.goneIds`');
    expect(read('src/auth/check-deleted-users.ts')).toMatch(/gone:/);
    expect(operations).toContain('`gone` from the deleted-users check');
  });

  it('gives the test and live settings with the file layout and the project flag', () => {
    expect(live).toContain('## Settings for test and live projects');
    expect(live).toContain('`.env.<test-project-id>`');
    expect(live).toContain('`.env.<live-project-id>`');
    expect(live).toContain('--project <test-project-id>');
    expect(live).toContain('function-kits/stripe/config-stripe/.env');
  });

  it('links only to files that exist, and to headings that exist', () => {
    for (const [page, text] of [
      ['docs/operations.md', operations],
      ['docs/live-setup.md', live],
    ] as const) {
      for (const [, target] of text.matchAll(/\]\(([^)\s]+)\)/g)) {
        if (target === undefined || /^[a-z]+:/i.test(target)) continue;
        const [file = '', anchor] = target.split('#');
        const path = file === '' ? page : resolve(dirname(page), file);
        expect(existsSync(resolve(root, path)), target).toBe(true);
        if (anchor !== undefined && file !== '') {
          const headings = read(path)
            .split('\n')
            .filter((line) => line.startsWith('#'));
          const slugs = headings.map((h) =>
            h
              .replace(/^#+\s*/, '')
              .toLowerCase()
              .replace(/[^\w\s-]/g, '')
              .trim()
              .replace(/\s+/g, '-'),
          );
          expect(slugs, target).toContain(anchor);
        }
      }
    }
  });
});
