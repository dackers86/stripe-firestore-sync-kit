import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const read = (path: string): string => readFileSync(resolve(root, path), 'utf8');

const page = read('docs/first-payment-test-mode.md');
const readme = read('README.md');
const checkout = read('src/kit/checkout.ts');

describe('the first-payment page', () => {
  it('names the callable the kit deploys and the request fields it reads', () => {
    expect(page).toContain("'kit-<instance>-createCheckoutSession'");
    for (const field of ['priceId', 'successUrl', 'cancelUrl']) {
      expect(checkout).toContain(`data['${field}']`);
      expect(page).toContain(`${field}:`);
    }
  });

  it('passes the region the instance deploys to, not the default', () => {
    expect(page).toContain("getFunctions(getApp(), 'us-central1')");
    expect(page).toContain('FUNCTION_DEFAULT_REGION');
    expect(read('docs/function-kit.md')).toContain('`FUNCTION_DEFAULT_REGION`');
  });

  it('names the collections with the defaults the source uses', () => {
    expect(read('src/subscriptions/firestore-store.ts')).toContain("'stripeSubscriptions'");
    expect(read('src/payments/firestore-payment-store.ts')).toContain("'stripePayments'");
    expect(page).toContain('`stripeSubscriptions`');
    expect(page).toContain('`stripePayments`');
  });

  it('gives the user field the code reads for each collection', () => {
    expect(read('src/subscriptions/firestore-store.ts')).toContain("data?.['uid']");
    expect(read('src/payments/payment-state.ts')).toContain('firebaseUid: uid');
    expect(read('src/payments/handlers.ts')).toContain("'firebaseUid'");
    expect(page).toContain('`firebaseUid`');
  });

  it('says that stripe trigger events are skipped, with the code each handler uses', () => {
    expect(read('src/subscriptions/sync.ts')).toContain('`no_uid`');
    expect(page).toContain('`no_uid`');
    expect(page).toContain('`no_user_id`');
    expect(read('src/payments/handlers.ts')).toContain("skipped: 'no_user_id'");
  });

  it('is linked from the README', () => {
    expect(readme).toContain('(docs/first-payment-test-mode.md)');
  });
});
