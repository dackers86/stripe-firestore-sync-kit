import { Timestamp } from 'firebase-admin/firestore';
import { describe, expect, it } from 'vitest';
import { createFirestoreEventStore } from '../../src/webhook/firestore-store.js';
import { createWebhookHandler } from '../../src/webhook/handler.js';
import type { EventRecord } from '../../src/webhook/store.js';
import { FAKE_SECRET, eventBody, header } from '../support/sign.js';
import { emulatorDb, uniqueCollection } from './support.js';

const record = (id: string): EventRecord => ({
  id,
  type: 'customer.subscription.updated',
  receivedAt: '2026-11-19T12:00:00.000Z',
  expiresAt: '2026-12-19T12:00:00.000Z',
  outcome: 'applied',
});

describe('Firestore event store on the emulator', () => {
  it('accepts the real Firestore database, records the event once and stores the expiry as a timestamp', async () => {
    const db = emulatorDb();
    const collection = uniqueCollection('events');
    const store = createFirestoreEventStore(db, { collection });
    let runs = 0;
    const work = (): Promise<void> => {
      runs += 1;
      return Promise.resolve();
    };
    expect(await store.runOnce(record('evt_test_1'), work)).toBe(true);
    expect(await store.runOnce(record('evt_test_1'), work)).toBe(false);
    expect(runs).toBe(1);
    const stored = (await db.collection(collection).doc('evt_test_1').get()).data();
    expect(Object.keys(stored ?? {}).sort()).toEqual([
      'expiresAt',
      'outcome',
      'receivedAt',
      'type',
    ]);
    expect(stored?.['expiresAt']).toBeInstanceOf(Timestamp);
    expect((stored?.['expiresAt'] as Timestamp).toDate().toISOString()).toBe(
      '2026-12-19T12:00:00.000Z',
    );
  });

  it('records nothing when the work fails and runs the work again on the retry', async () => {
    const db = emulatorDb();
    const collection = uniqueCollection('events');
    const store = createFirestoreEventStore(db, { collection });
    await expect(
      store.runOnce(record('evt_test_2'), () => Promise.reject(new Error('boom'))),
    ).rejects.toThrow('boom');
    expect((await db.collection(collection).doc('evt_test_2').get()).exists).toBe(false);
    expect(await store.runOnce(record('evt_test_2'), () => Promise.resolve())).toBe(true);
    expect((await db.collection(collection).doc('evt_test_2').get()).exists).toBe(true);
  });

  it('runs the work once when it fails with a code the Firestore client retries, and rejects with that error', async () => {
    const db = emulatorDb();
    const collection = uniqueCollection('events');
    const store = createFirestoreEventStore(db, { collection });
    const failure = Object.assign(new Error('handler failed'), { code: 14 });
    let runs = 0;
    await expect(
      store.runOnce(record('evt_test_retry'), () => {
        runs += 1;
        return Promise.reject(failure);
      }),
    ).rejects.toBe(failure);
    expect(runs).toBe(1);
    expect((await db.collection(collection).doc('evt_test_retry').get()).exists).toBe(false);
  });

  it('records the event once when two deliveries arrive at the same time (the work may be tried twice and so must be repeat-safe)', async () => {
    const db = emulatorDb();
    const collection = uniqueCollection('events');
    const store = createFirestoreEventStore(db, { collection });
    let runs = 0;
    const work = async (): Promise<void> => {
      runs += 1;
      await new Promise((r) => setTimeout(r, 50));
    };
    const results = await Promise.all([
      store.runOnce(record('evt_test_3'), work),
      store.runOnce(record('evt_test_3'), work),
    ]);
    expect(results.filter(Boolean)).toHaveLength(1);
    expect(runs).toBeGreaterThanOrEqual(1);
    expect((await db.collection(collection).get()).size).toBe(1);
  });

  it('stores the skip code of a skipped record as one more field, and none on an applied record', async () => {
    const db = emulatorDb();
    const collection = uniqueCollection('events');
    const store = createFirestoreEventStore(db, { collection });
    await store.runOnce(
      { ...record('evt_test_4'), outcome: 'skipped', skipCode: 'no_user_id' },
      () => Promise.resolve(),
    );
    await store.runOnce(record('evt_test_5'), () => Promise.resolve());
    const skipped = (await db.collection(collection).doc('evt_test_4').get()).data();
    const applied = (await db.collection(collection).doc('evt_test_5').get()).data();
    expect(Object.keys(skipped ?? {}).sort()).toEqual([
      'expiresAt',
      'outcome',
      'receivedAt',
      'skipCode',
      'type',
    ]);
    expect(skipped?.['skipCode']).toBe('no_user_id');
    expect(Object.keys(applied ?? {})).not.toContain('skipCode');
  });

  it('keeps the code a handler gave, end to end through the webhook handler, and still answers a repeat from the record', async () => {
    const db = emulatorDb();
    const collection = uniqueCollection('events');
    const nowMs = Date.parse('2026-11-19T12:00:00Z');
    const handle = createWebhookHandler({
      endpointSecret: FAKE_SECRET,
      store: createFirestoreEventStore(db, { collection }),
      now: () => nowMs,
      handlers: { 'customer.subscription.updated': () => Promise.resolve({ skipped: 'no_uid' }) },
    });
    const body = eventBody({ id: 'evt_test_6' });
    const request = {
      method: 'POST',
      headers: { 'stripe-signature': header(FAKE_SECRET, Math.floor(nowMs / 1000), body) },
      rawBody: body,
    };
    expect((await handle(request)).body).toEqual({ received: true, outcome: 'skipped' });
    expect((await handle(request)).body).toEqual({ received: true, duplicate: true });
    const stored = (await db.collection(collection).doc('evt_test_6').get()).data();
    expect(stored).toMatchObject({ outcome: 'skipped', skipCode: 'no_uid' });
    expect((await db.collection(collection).get()).size).toBe(1);
  });
});
