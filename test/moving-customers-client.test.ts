import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';
import { describe, expect, it, vi } from 'vitest';
import { createMemoryCustomerStore } from '../src/checkout/memory-store.js';
import { createMemoryErasedStore } from '../src/erasure/erased-memory-store.js';
import { createStripeClient } from '../src/checkout/stripe-client.js';

// The library is replaced by a class with one customer, so the kit's own client is built for real and no request leaves the test.
vi.mock('stripe', () => ({
  default: class {
    static readonly API_VERSION = '2026-12-16.endive';
    customers = {
      create: () => Promise.resolve({ id: 'cus_test_1' }),
      retrieve: () =>
        Promise.resolve({ id: 'cus_test_1', metadata: { firebaseUid: 'someone_else' } }),
    };
  },
}));

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const guide = readFileSync(resolve(root, 'docs/installation-guide.md'), 'utf8');
const section = guide.slice(
  guide.indexOf('### Moving existing customers'),
  guide.indexOf('## 4. Firestore rules'),
);
const script = /```js\n([\s\S]*?)\n```/.exec(section)?.[1] ?? '';
const KEY = 'sk_' + 'test_' + 'A1b2C3d4E5f6G7h8I9j0K1l2';

describe('the moving script given the kit client by mistake', () => {
  it('sees the kit client answer {deleted} and the email, and offer an update that sets only the email', async () => {
    const client = createStripeClient(KEY);
    expect(await client.customers.retrieve?.('cus_test_1')).toMatchObject({ deleted: false });
    expect(typeof client.customers.update).toBe('function');
  });

  it('stops the pair instead of writing a link or failing half way', async () => {
    const store = createMemoryCustomerStore();
    const handlerCalls: string[] = [];
    const counts = (await runInNewContext(`(async () => {\n${script}\nreturn counts;\n})()`, {
      pairs: [{ uid: 'user_1', customerId: 'cus_test_1' }],
      console: { log: () => undefined },
      store,
      erased: createMemoryErasedStore(),
      stripe: createStripeClient(KEY),
      handlers: {
        'customer.subscription.updated': (e: { id: string }) => {
          handlerCalls.push(e.id);
          return Promise.resolve();
        },
      },
    })) as { moved: number; stopped: number; subscriptions: number };
    expect(counts).toEqual({ moved: 0, stopped: 1, subscriptions: 0 });
    expect(await store.get('user_1')).toBeUndefined();
    expect(handlerCalls).toEqual([]);
  });
});
