import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { createFirestoreCatalogueStore } from '../src/catalogue/firestore-catalogue-store.js';
import { createFirestoreCustomerRecordStore } from '../src/customers/firestore-record-store.js';
import { createFakePaymentDb } from './support/fake-payment-db.js';

/*
 * The limits of 0.0.1 that docs/operations.md states: what the stores ordered by instance clocks do, and what an app does with a queued event
 * whose job ran out of attempts.
 */
const operations = readFileSync(new URL('../docs/operations.md', import.meta.url), 'utf8');
const section = operations.slice(
  operations.indexOf('## Order of stored state'),
  operations.indexOf('### Repair a stale subscription record'),
);
const AHEAD = 3_600_000;

describe('the 0.0.1 limits in docs/operations.md', () => {
  it('names the stores that are ordered by instance clocks and how a record is corrected', () => {
    expect(section).toContain(
      '**Customer records and the catalogue: ordered by instance clocks.**',
    );
    expect(section).toContain('**Entitlements** follow the same rule.');
    expect(section).toContain('run `syncCatalogue` again');
    expect(section).toContain('compare it with the object in Stripe');
  });

  it('says that a queued job out of attempts stays queued until the replay puts it back on the queue', () => {
    expect(section).toContain('**Queued flow: a job that runs out of attempts.**');
    expect(section).toContain('The record stays `queued`');
    expect(section).toContain('send the event again');
    expect(section).toContain('Run `createQueuedEventReplay` on a schedule');
    expect(section).not.toContain('nothing sweeps it');
  });
});

describe('what the stated clock limit means', () => {
  it('skips a later deletion of a customer record when the stored fetch time is ahead', async () => {
    const db = createFakePaymentDb();
    const store = createFirestoreCustomerRecordStore(db);
    await store.apply('cus_test_1', {
      firebaseUid: 'user_1',
      deleted: false,
      taxExempt: 'none',
      created: 1,
      observedAt: AHEAD,
    });
    expect(await store.markDeleted('cus_test_1', 1_000)).toBe('stale');
    expect(db.docs.get('stripeCustomerRecords/cus_test_1')).toMatchObject({ deleted: false });
  });

  it('skips a later deletion of a product the same way, until a write with a later time', async () => {
    const db = createFakePaymentDb();
    const store = createFirestoreCatalogueStore(db);
    const gone = (observedAt: number) => ({ active: false, deleted: true, observedAt }) as const;
    await store.applyProduct('prod_1', {
      name: 'Plan',
      description: null,
      images: [],
      active: true,
      defaultPriceId: null,
      created: 1,
      deleted: false,
      observedAt: AHEAD,
    });
    expect(await store.applyProduct('prod_1', gone(1_000))).toBe('stale');
    expect(await store.applyProduct('prod_1', gone(AHEAD + 1))).toBe('written');
  });
});
