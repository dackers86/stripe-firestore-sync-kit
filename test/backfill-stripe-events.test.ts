import { describe, expect, it } from 'vitest';
import { createEventsApi, createStripeEventsApi } from '../src/backfill/stripe-events.js';

const TEST_KEY = 'sk_' + 'test_' + 'A1b2C3d4E5f6G7h8I9j0K1l2';
const PUBLISHABLE_KEY = 'pk_' + 'live_' + 'A1b2C3d4E5f6G7h8I9j0K1l2';

describe('createEventsApi', () => {
  it('passes the types, the creation time, the delivery filter, the cursor and the page size to events.list and returns the page', async () => {
    const calls: unknown[] = [];
    const api = createEventsApi({
      events: {
        list: (params) => {
          calls.push(params);
          return Promise.resolve({ data: [{ id: 'evt_1' }], has_more: true });
        },
      },
    });
    const page = await api.list({
      types: ['a.b', 'c.d'],
      created: { gte: 100 },
      delivery_success: false,
      starting_after: 'evt_0',
      limit: 50,
    });
    expect(page).toEqual({ data: [{ id: 'evt_1' }], has_more: true });
    expect(calls).toEqual([
      {
        types: ['a.b', 'c.d'],
        created: { gte: 100 },
        delivery_success: false,
        starting_after: 'evt_0',
        limit: 50,
      },
    ]);
  });

  it('leaves out the delivery filter and the cursor when they are not given', async () => {
    const calls: Record<string, unknown>[] = [];
    const api = createEventsApi({
      events: {
        list: (params) => {
          calls.push(params);
          return Promise.resolve({ data: [], has_more: false });
        },
      },
    });
    await api.list({ types: ['a.b'], created: { gte: 1 }, limit: 10 });
    expect(Object.keys(calls[0] ?? {}).sort()).toEqual(['created', 'limit', 'types']);
  });
});

describe('createStripeEventsApi', () => {
  it('refuses a publishable or malformed key without echoing it, and accepts a test key without any request', () => {
    for (const key of [PUBLISHABLE_KEY, '', undefined, 42]) {
      let message = '';
      try {
        createStripeEventsApi(key);
      } catch (e) {
        message = e instanceof Error ? e.message : '';
      }
      expect(message, String(key)).toContain('secret or restricted key');
      if (typeof key === 'string' && key.length > 8) expect(message).not.toContain(key);
    }
    expect(typeof createStripeEventsApi(TEST_KEY).list).toBe('function');
  });
});
