import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { ensureCustomer } from '../src/checkout/create-session.js';
import { createMemoryCustomerStore } from '../src/checkout/memory-store.js';

const page = readFileSync(new URL('../docs/troubleshooting.md', import.meta.url), 'utf8');

describe('the troubleshooting entry for a refused customer creation', () => {
  it('rests on what the code does: one key for each user, and the user id in `firebaseUid`', async () => {
    const calls: { metadata: Record<string, string>; key: string }[] = [];
    const deps = {
      store: createMemoryCustomerStore(),
      stripe: {
        customers: {
          create: (
            params: { metadata: Record<string, string> },
            options: { idempotencyKey: string },
          ) => {
            calls.push({ metadata: params.metadata, key: options.idempotencyKey });
            return Promise.reject(new Error('Stripe answered 500'));
          },
        },
      },
    };
    await expect(ensureCustomer(deps, 'user_1')).rejects.toThrow();
    await expect(ensureCustomer(deps, 'user_1')).rejects.toThrow();
    await expect(ensureCustomer(deps, 'user_2')).rejects.toThrow();
    expect(calls[0]?.key).toBe(calls[1]?.key);
    expect(calls[2]?.key).not.toBe(calls[0]?.key);
    expect(calls[0]?.metadata).toEqual({ firebaseUid: 'user_1' });
    expect(calls[0]?.key).not.toContain('user_1');
  });

  it('says what to do: look the customer up by `firebaseUid`, create one if none, then record it', () => {
    const entry = page.slice(page.indexOf('**One user keeps getting `upstream_error`'));
    expect(entry).toContain("metadata['firebaseUid']");
    expect(entry).toContain('store.putIfAbsent(uid, customerId)');
    expect(entry).toContain('https://docs.stripe.com/api/idempotent_requests');
    expect(entry).toContain('Never match a customer by email address');
    expect(entry).toContain('The key is not changed');
  });
});
