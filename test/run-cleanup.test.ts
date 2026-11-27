import type Stripe from 'stripe';
import { describe, expect, it } from 'vitest';
import { describeLeft, removeRun, runObjects } from './integration/run-cleanup.js';

const RUN = 'abc123';
const tag = { kit_integration: `kit-it-${RUN}000001` };
const other = { kit_integration: 'kit-it-ffffff000001' };

type Row = {
  id: string;
  metadata?: Record<string, string>;
  name?: string;
  status?: string;
  active?: boolean;
};

/** A pretend account: each list shows what is still there; `refuse` names calls that fail. */
function account(refuse: string[] = [], change: (row: Row) => Row = (row) => row) {
  const rows: Record<string, Row[]> = {
    sessions: [
      { id: 'cs_1', metadata: { firebaseUid: `user_kit-it-${RUN}000002` } },
      { id: 'cs_2', metadata: other },
    ],
    intents: [
      { id: 'pi_open', metadata: tag, status: 'requires_payment_method' },
      { id: 'pi_done', metadata: tag, status: 'succeeded' },
    ],
    endpoints: [{ id: 'we_1', metadata: tag }],
    clocks: [
      { id: 'clock_1', name: `kit-it-${RUN}000003` },
      { id: 'clock_2', name: 'someone else' },
    ],
    customers: [
      { id: 'cus_1', metadata: tag },
      { id: 'cus_untagged', metadata: {} },
    ],
    prices: [{ id: 'price_1', metadata: tag }],
    products: [
      { id: 'prod_priced', metadata: tag },
      { id: 'prod_bare', metadata: tag },
      { id: 'prod_other', metadata: other },
    ],
  };
  for (const kind of Object.keys(rows)) rows[kind] = (rows[kind] ?? []).map(change);
  const calls: string[] = [];
  const list = (kind: string) => () => ({
    autoPagingToArray: () => Promise.resolve([...(rows[kind] ?? [])]),
  });
  const gone = (kind: string, call: string) => (id: string) => {
    calls.push(`${call} ${id}`);
    if (refuse.includes(`${call} ${id}`)) return Promise.reject(new Error('refused'));
    rows[kind] = (rows[kind] ?? []).filter((row) => row.id !== id);
    return Promise.resolve({});
  };
  const stripe = {
    checkout: { sessions: { list: list('sessions'), expire: gone('sessions', 'expire') } },
    paymentIntents: { list: list('intents'), cancel: gone('intents', 'cancel') },
    webhookEndpoints: { list: list('endpoints'), del: gone('endpoints', 'delete') },
    testHelpers: { testClocks: { list: list('clocks'), del: gone('clocks', 'delete') } },
    customers: { list: list('customers'), del: gone('customers', 'delete') },
    prices: { list: list('prices'), update: gone('prices', 'archive') },
    products: {
      list: list('products'),
      del: (id: string) =>
        id === 'prod_priced'
          ? Promise.reject(new Error('has prices'))
          : gone('products', 'delete')(id),
      update: gone('products', 'archive'),
    },
  };
  return { stripe: stripe as unknown as Stripe, calls };
}

describe('the clean-up of a whole run', () => {
  it('changes nothing in an account whose objects do not carry the run’s tag', async () => {
    const t = account([], (row) => ({
      ...row,
      metadata: { firebaseUid: `kit-it-${RUN}000009` },
      name: 'x',
    }));
    const done = await removeRun(t.stripe, RUN, 0);
    expect(t.calls).toEqual([]);
    expect(done.acted).toBe(0);
    expect(done.untagged.length).toBeGreaterThan(0);
  });

  it('finds only the run’s own objects that can still be acted on', async () => {
    expect(await runObjects(account().stripe, RUN, 0)).toEqual({
      sessions: [],
      intents: ['pi_open'],
      endpoints: ['we_1'],
      clocks: ['clock_1'],
      customers: ['cus_1'],
      prices: ['price_1'],
      products: ['prod_priced', 'prod_bare'],
    });
  });

  it('deletes what can be deleted, ends or archives the rest, and leaves other runs and untagged objects alone', async () => {
    const t = account();
    const done = await removeRun(t.stripe, RUN, 0);
    expect(t.calls).toEqual([
      'cancel pi_open',
      'delete we_1',
      'delete clock_1',
      'delete cus_1',
      'archive price_1',
      'archive prod_priced',
      'delete prod_bare',
    ]);
    expect(done.acted).toBe(7);
    // the session names the run in its metadata only: listed, never touched
    expect(done.untagged).toEqual(['cs_1']);
    expect(describeLeft(done.left)).toBe('');
  });

  it('goes on after a step that fails and names what is left', async () => {
    const t = account(['delete cus_1']);
    const done = await removeRun(t.stripe, RUN, 0);
    expect(t.calls).toContain('archive price_1');
    expect(describeLeft(done.left)).toBe('customers cus_1');
  });
});
