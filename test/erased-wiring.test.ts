import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import * as kit from '../src/index.js';
import { ERASED_AWARE } from '../src/erasure/is-erased.js';

const root = fileURLToPath(new URL('..', import.meta.url));

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sources(path);
    return path.endsWith('.ts') ? [path] : [];
  });
}

describe('every part of the kit that writes a record for a user takes the erased-user store', () => {
  it('lists, in one place, the handlers and the sync that take it, and each one is exported', () => {
    expect([...ERASED_AWARE].sort()).toEqual([
      'createCustomerRecordHandlers',
      'createEntitlementHandlers',
      'createFlagHandlers',
      'createInvoiceHandlers',
      'createPaymentHandlers',
      'createSessionHandlers',
      'createSubscriptionHandlers',
    ]);
    for (const name of ERASED_AWARE)
      expect(typeof (kit as Record<string, unknown>)[name], name).toBe('function');
  });

  it('finds no source file that reads a user id from Stripe data and skips without the check: each takes `erased` and calls the check', () => {
    const files = sources(join(root, 'src')).filter((file) => {
      const text = readFileSync(file, 'utf8');
      return text.includes("skipped: 'no_user_id'") || text.includes("code: 'no_uid'");
    });
    expect(files.map((f) => relative(root, f)).sort()).toEqual([
      'src/customers/handlers.ts',
      'src/entitlements/handlers.ts',
      'src/invoices/handlers.ts',
      'src/payments/flag-handlers.ts',
      'src/payments/handlers.ts',
      'src/payments/session-handlers.ts',
      'src/subscriptions/sync.ts',
    ]);
    for (const file of files) {
      const text = readFileSync(file, 'utf8');
      expect(text, file).toContain('erased: ErasedUserStore | false');
      expect(text, file).toContain('isErased(');
    }
  });

  it('is described in the erasure guide: every name on the list appears there', () => {
    const guide = readFileSync(join(root, 'docs/user-erasure.md'), 'utf8');
    for (const name of ERASED_AWARE) expect(guide, name).toContain(name);
  });
});
