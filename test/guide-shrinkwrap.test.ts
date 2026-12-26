import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const guide = readFileSync(resolve(root, 'docs/installation-guide.md'), 'utf8');

describe('the installation guide on the shrinkwrap file of the package', () => {
  it('no longer promises one copy of the runtime packages', () => {
    expect(guide).not.toContain('keeps one copy');
    expect(guide).not.toContain('installs a second copy without an error');
  });

  it('says what the file means for npm, yarn and pnpm and for a fix in a dependency', () => {
    const section = guide.slice(guide.indexOf('### What the shrinkwrap file means'));
    expect(section).toContain('**npm** installs the pinned versions inside the kit');
    expect(section).toContain('**Yarn and pnpm** ignore the file');
    expect(section).toContain('only when the kit publishes again');
  });
});
