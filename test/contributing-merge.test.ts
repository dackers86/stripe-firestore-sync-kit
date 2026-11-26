import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const text = readFileSync(resolve(import.meta.dirname, '..', 'CONTRIBUTING.md'), 'utf8');

describe('CONTRIBUTING.md on merging', () => {
  it('says merges are squash-only, with the pull request title and body as the commit message', () => {
    expect(text).toMatch(/squash/i);
    expect(text).toMatch(/pull request title/i);
    expect(text).toMatch(/pull request body/i);
  });

  it('records the verification with the two merged pull requests and names the case that is untested', () => {
    expect(text).toContain('#308');
    expect(text).toContain('#311');
    expect(text).toMatch(/no co-author trailer/i);
    expect(text).toMatch(/untested/i);
  });
});
