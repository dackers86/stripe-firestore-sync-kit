import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const read = (path: string) => readFileSync(resolve(root, path), 'utf8');

describe('the pages on the user-deleted trigger', () => {
  it('show the trigger with retry and say that a dropped event leaves the user billed', () => {
    const guide = read('docs/installation-guide.md');
    expect(guide).toContain('onUserDeleted({ retry: true }, createCustomerOnUserDeleted(');
    expect(guide).toContain('the deleted user stays billed');
    expect(guide).toContain('`deleteUsers`');
    const page = read('okf/concepts/auth-customer.md');
    expect(page).toContain('onUserDeleted({ retry: true }, ...)');
    expect(page).toContain('goes on being billed');
  });

  it('no longer say that a dropped event never affects correctness for the deleted trigger', () => {
    const page = read('okf/concepts/auth-customer.md');
    expect(page).not.toContain('None of this affects correctness');
    expect(page).toContain('For the user-created trigger none of this affects correctness');
  });
});
