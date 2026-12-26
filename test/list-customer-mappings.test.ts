// Both customer stores list every mapping in a fixed order, across more than one page.
import { describe, expect, it } from 'vitest';
import { createFirestoreCustomerStore, createMemoryCustomerStore } from '../src/index.js';
import { createFakePaymentDb } from './support/fake-payment-db.js';

describe.each([
  ['memory', () => createMemoryCustomerStore()],
  ['firestore', () => createFirestoreCustomerStore(createFakePaymentDb())],
] as const)('listing the mappings of the %s customer store', (_name, makeStore) => {
  it('lists nothing for an empty store', async () => {
    const seen: unknown[] = [];
    for await (const entry of makeStore().listMappings()) seen.push(entry);
    expect(seen).toEqual([]);
  });

  it('lists every mapping once, 650 of them, each with its customer', async () => {
    const store = makeStore();
    for (let n = 0; n < 650; n += 1)
      await store.putIfAbsent(`uid-${String(n)}`, `cus_${String(n)}`);
    const seen = new Map<string, string>();
    for await (const entry of store.listMappings()) {
      expect(seen.has(entry.uid)).toBe(false);
      seen.set(entry.uid, entry.customerId);
    }
    expect(seen.size).toBe(650);
    expect(seen.get('uid-649')).toBe('cus_649');
  });

  it('does not list a mapping that was removed', async () => {
    const store = makeStore();
    await store.putIfAbsent('a', 'cus_a');
    await store.putIfAbsent('b', 'cus_b');
    await store.remove('a');
    const seen: string[] = [];
    for await (const entry of store.listMappings()) seen.push(entry.uid);
    expect(seen).toEqual(['b']);
  });

  it('resumes after the cursor of a mapping, across pages, and lists each mapping once', async () => {
    const store = makeStore();
    for (let n = 0; n < 650; n += 1)
      await store.putIfAbsent(`uid-${String(n)}`, `cus_${String(n)}`);
    const all: { uid: string; cursor: string }[] = [];
    for await (const entry of store.listMappings()) all.push(entry);
    expect(all.every((entry) => entry.cursor !== '')).toBe(true);
    const rest: string[] = [];
    for await (const entry of store.listMappings({ startAfter: all[310]?.cursor ?? '' }))
      rest.push(entry.uid);
    expect(rest).toEqual(all.slice(311).map((entry) => entry.uid));
    const none: string[] = [];
    for await (const entry of store.listMappings({ startAfter: all[649]?.cursor ?? '' }))
      none.push(entry.uid);
    expect(none).toEqual([]);
  });
});
