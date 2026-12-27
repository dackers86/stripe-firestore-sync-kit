import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import * as kit from '../src/index.js';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const read = (path: string) => readFileSync(resolve(root, path), 'utf8').replace(/\s+/g, ' ');
const page = read('docs/operations.md');
const section = page.slice(
  page.indexOf('## Set claims for existing subscribers'),
  page.indexOf('## Find deleted users that are still billed'),
);
const concept = read('okf/concepts/claims-and-entitlements.md');
const changelog = read('CHANGELOG.md');

describe('the page on setting claims for existing subscribers', () => {
  it('names the function the package exports, and each outcome it can give', () => {
    expect(typeof kit.createUserClaimsRefresh).toBe('function');
    expect(section).toContain('createUserClaimsRefresh');
    for (const outcome of [
      'written',
      'unchanged',
      'user_not_found',
      'claims_too_large',
      'subscriptions_truncated',
    ]) {
      expect(section, outcome).toContain(outcome);
    }
  });

  it('says to use the configuration of the hook, what oldClaimName must be, and that other claims are kept', () => {
    expect(section).toContain('Use the same configuration as the hook');
    expect(section).toContain('`oldClaimName` is checked like `claimName`');
    expect(section).toContain('may not be the current `claimName`');
    expect(section).toContain('Other claims are kept');
    expect(section).toContain('Nothing is written when the claims already match');
  });

  it('says to load the stored subscriptions first, and that any value under claimName is removed', () => {
    expect(section).toContain('Load the subscriptions first');
    expect(section).toContain('(installation-guide.md#moving-existing-customers)');
    expect(section).toContain('Then try the function on a few known subscribers');
    expect(section).toContain('A user with nothing stored loses the claim');
    expect(section).toContain('Any value under `claimName` is removed, whoever set it');
    expect(section).toContain(
      "import { createSubscriptionClaims, createUserClaimsRefresh, } from '@dacks_developer/stripe-firestore-sync-kit/lib';",
    );
    expect(section).not.toContain('loses the claim the kit set earlier');
  });

  it('is named in the concept page and the changelog', () => {
    expect(concept).toContain('`createUserClaimsRefresh`');
    expect(concept).toContain('no subscription write');
    expect(changelog).toContain('`createUserClaimsRefresh` (#767)');
  });
});
