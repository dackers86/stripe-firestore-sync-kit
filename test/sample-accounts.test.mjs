import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// Sample data in the tests, the fixtures and the evaluation cases uses a made-up account name, never the repository owner's account.
// The repository addresses, the code owner and the licence name are not sample data and are left as they are.
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const OWNER_ACCOUNT = ['dackers', '86'].join('');

describe('the sample data of the tests and the evaluation cases', () => {
  it('uses no made-up-looking owner account in the evaluation cases', () => {
    const cases = readFileSync(join(root, 'evals', 'standards', 'cases.json'), 'utf8');
    expect(cases).not.toContain(OWNER_ACCOUNT);
    expect(cases).toContain('example-author');
  });
});
