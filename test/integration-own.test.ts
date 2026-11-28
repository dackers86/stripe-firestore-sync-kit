import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type Stripe from 'stripe';
import { describe, expect, it } from 'vitest';
import type { BillingStripeClient, ErasureStripeClient } from '../src/erasure/types.js';
import {
  belongsTo,
  claim,
  expireRecorded,
  ifOwned,
  madeFor,
  owned,
  recordingSessions,
  runCustomerStore,
  runErasureClient,
} from './integration/own.js';
import { RUN_ID_ENV, runId, runTag } from './integration/support.js';

process.env[RUN_ID_ENV] = 'abc123';

const OTHER = 'kit-it-ffffff000001';
/** A pretend resource: what it holds, and every change made to it. */
function resource(object: object) {
  const changes: unknown[] = [];
  return {
    changes,
    retrieve: () => Promise.resolve(object),
    update: (id: string, params: object) => Promise.resolve(void changes.push([id, params])),
  };
}
const NOT_OURS: object[] = [
  {},
  { metadata: {} },
  { metadata: { firebaseUid: `user_kit-it-${runId()}000002` } },
  { metadata: { note: `kit-it-${runId()}000002` } },
  { metadata: { kit_integration: OTHER } },
  { object: 'test_helpers.test_clock', name: OTHER },
];

describe('a test step changes only what carries this run’s tag', () => {
  it('gives the id of a tagged object or clock, and refuses every other', async () => {
    const tag = runTag();
    for (const mine of [
      { metadata: { kit_integration: tag } },
      { object: 'test_helpers.test_clock', name: tag },
    ])
      expect(await owned(resource(mine), 'cus_1')).toBe('cus_1');
    for (const other of NOT_OURS)
      await expect(owned(resource(other), 'cus_1'), JSON.stringify(other)).rejects.toThrow(
        'refused cus_1',
      );
  });

  it('leaves an untagged object alone in a clean-up step, which fails with its id; a deleted one needs nothing', async () => {
    let acted = 0;
    const act = () => Promise.resolve(void (acted += 1));
    for (const other of NOT_OURS)
      await expect(ifOwned(resource(other), 'prod_1', act)).rejects.toThrow(
        'left without the run tag prod_1',
      );
    await ifOwned(resource({ deleted: true }), 'cus_2', act);
    expect(acted).toBe(0);
    await ifOwned(resource({ metadata: { kit_integration: runTag() } }), 'prod_3', act);
    expect(acted).toBe(1);
  });

  it('tags an object only with proof that this test made it', async () => {
    const uid = `user_kit-it-${runId()}000003`;
    const made = resource({ metadata: { firebaseUid: uid } });
    expect(await claim(made, 'cus_1', madeFor(uid))).toBe('cus_1');
    expect(made.changes).toHaveLength(1);
    const child = resource({ customer: 'cus_1' });
    await claim(child, 'in_1', belongsTo('cus_1'));
    expect(child.changes).toHaveLength(1);
    for (const [object, proof] of [
      [{ metadata: { firebaseUid: 'someone' } }, madeFor(uid)],
      [{ metadata: { firebaseUid: 'someone' } }, madeFor('someone')],
      [{ customer: 'cus_2' }, belongsTo('cus_1')],
      [{ metadata: { kit_integration: OTHER, firebaseUid: uid } }, madeFor(uid)],
    ] as const) {
      const target = resource(object);
      await expect(claim(target, 'x_1', proof)).rejects.toThrow('refused x_1');
      expect(target.changes).toEqual([]);
    }
  });

  it('no integration file writes a file of its own, which could keep an event or a secret', () => {
    const folder = join(import.meta.dirname, 'integration');
    const writing = readdirSync(folder)
      .filter((file) => file.endsWith('.ts') && file !== 'quiet-reporter.ts')
      .filter((file) =>
        /\b(?:writeFile|appendFile|createWriteStream|writeSync|openSync)(?:Sync)?\b/.test(
          readFileSync(join(folder, file), 'utf8'),
        ),
      );
    expect(writing).toEqual([]);
  });

  it('is the only way an integration file changes anything at Stripe', () => {
    const folder = join(import.meta.dirname, 'integration');
    const changing =
      /stripe\s*\.\s*(?:[a-zA-Z]+\s*\.\s*)+(?:update|del|cancel|expire|confirm|pay|resume|voidInvoice|createTaxId|deleteTaxId|advance|detach)\(\s*(?!\s|await (?:owned|claim)\(|one\b)/g;
    const attaching =
      /paymentMethods\s*\.\s*attach\([^;]*?\{(?![^}]*customer: await (?:owned|claim)\()/g;
    const bare: string[] = [];
    for (const name of readdirSync(folder).filter((file) => file.endsWith('.ts'))) {
      const code = readFileSync(join(folder, name), 'utf8');
      for (const match of [...code.matchAll(changing), ...code.matchAll(attaching)])
        bare.push(`${name}:${String(code.slice(0, match.index).split('\n').length)}`);
    }
    expect(bare).toEqual([]);
  });
});

describe('the kit’s own erasure and cancellation calls get only what this run created', () => {
  /** A pretend account with customers by id, and every call that reached the kit's client. */
  function account() {
    const customers: Record<string, object> = {
      cus_tagged: { metadata: { kit_integration: runTag() } },
      cus_made: { metadata: { firebaseUid: `user_kit-it-${runId()}000004` } },
      cus_other_run: { metadata: { kit_integration: OTHER } },
      cus_untagged: { metadata: { firebaseUid: 'someone' } },
      cus_marked_other: {
        metadata: { kit_integration: OTHER, firebaseUid: `user_kit-it-${runId()}000004` },
      },
    };
    const stripe = () =>
      ({
        customers: { retrieve: (id: string) => Promise.resolve(customers[id] ?? {}) },
      }) as unknown as Stripe;
    const calls: string[] = [];
    const say =
      <T>(name: string, answer: T) =>
      (input: unknown) => {
        calls.push(`${name} ${typeof input === 'string' ? input : JSON.stringify(input)}`);
        return Promise.resolve(answer);
      };
    const kind = (name: string, end: string) => ({
      list: say(`${name}.list`, [{ id: `${name}_1`, status: 'active' }]),
      [end]: say(`${name}.${end}`, {}),
    });
    const client = {
      customers: {
        retrieve: say('customer.retrieve', { deleted: false }),
        del: say('customer.del', { id: 'x', deleted: true }),
      },
      checkout: { sessions: kind('session', 'expire') },
      subscriptionSchedules: kind('schedule', 'cancel'),
      subscriptions: kind('subscription', 'cancel'),
    } as unknown as ErasureStripeClient & BillingStripeClient;
    return { stripe, calls, client };
  }
  const FOREIGN = ['cus_other_run', 'cus_untagged', 'cus_marked_other', 'cus_unknown'];

  it('the store holds and answers only a customer of this run', async () => {
    const t = account();
    const store = runCustomerStore(t.stripe);
    for (const id of ['cus_tagged', 'cus_made']) {
      await store.putIfAbsent(`user_${id}`, id);
      expect(await store.get(`user_${id}`)).toBe(id);
    }
    for (const id of FOREIGN) {
      await expect(store.putIfAbsent(`user_${id}`, id), id).rejects.toThrow(`refused ${id}`);
      expect(await store.get(`user_${id}`)).toBeUndefined();
    }
  });

  it('the erasure client lists and deletes nothing for any other customer', async () => {
    const t = account();
    const client = runErasureClient(t.stripe, t.client);
    for (const id of FOREIGN) {
      for (const call of [
        () => client.customers.retrieve(id),
        () => client.customers.del(id),
        () => client.checkout.sessions.list({ customer: id }),
        () => client.subscriptionSchedules.list({ customer: id }),
        () => client.subscriptions.list({ customer: id }),
      ])
        await expect(call(), id).rejects.toThrow(`refused ${id}`);
    }
    expect(t.calls).toEqual([]);
  });

  it('the erasure client cancels and expires only what a list for such a customer gave', async () => {
    const t = account();
    const client = runErasureClient(t.stripe, t.client);
    const ends = {
      session_1: (id: string) => client.checkout.sessions.expire(id),
      schedule_1: (id: string) => client.subscriptionSchedules.cancel(id),
      subscription_1: (id: string) => client.subscriptions.cancel(id),
    };
    for (const [id, end] of Object.entries(ends))
      await expect(end(id)).rejects.toThrow(`refused ${id}`);
    expect(t.calls).toEqual([]);
    await client.checkout.sessions.list({ customer: 'cus_tagged' });
    await client.subscriptionSchedules.list({ customer: 'cus_tagged' });
    await client.subscriptions.list({ customer: 'cus_made' });
    for (const [id, end] of Object.entries(ends)) await end(id);
    expect(t.calls).toHaveLength(6);
  });

  it('is the only store and erasure client an integration file or the functions fixture gives the kit', () => {
    const folder = join(import.meta.dirname, 'integration');
    const bare: string[] = [];
    for (const name of readdirSync(folder).filter((file) => file.endsWith('.ts'))) {
      if (name === 'own.ts') continue;
      const code = readFileSync(join(folder, name), 'utf8');
      if (/createMemoryCustomerStore/.test(code)) bare.push(`${name}: memory store`);
      for (const match of code.matchAll(/createErasureStripeClient\(/g)) {
        const before = code.slice(0, match.index);
        if (!/runErasureClient\(\s*\(\) => stripe,\s*$/.test(before)) bare.push(`${name}: client`);
      }
    }
    expect(bare).toEqual([]);
    // the functions fixture answers its triggers from a pretend Stripe: it builds no client of its own
    const fixture = readFileSync(join(folder, '..', 'functions-fixture', 'index.cjs'), 'utf8');
    expect(fixture).not.toMatch(/require\('stripe'\)|create\w*StripeClient/);
  });
});

describe('the sessions the kit makes for a test', () => {
  const uid = `user_kit-it-${runId()}000005_race`;
  /** A pretend account of Checkout sessions, and every change made to them. */
  function sessions() {
    const rows: Record<string, { status: string; metadata: Record<string, string> }> = {
      cs_own: { status: 'open', metadata: { firebaseUid: uid } },
      cs_done: { status: 'expired', metadata: { firebaseUid: uid } },
      cs_foreign: { status: 'open', metadata: { firebaseUid: 'someone' } },
    };
    const changes: string[] = [];
    let next = 0;
    const resource = {
      retrieve: (id: string) => Promise.resolve(rows[id]),
      update: (id: string, params: { metadata: Record<string, string> }) => {
        changes.push(`update ${id}`);
        Object.assign(rows[id]?.metadata ?? {}, params.metadata);
        return Promise.resolve({});
      },
      expire: (id: string) => Promise.resolve(void changes.push(`expire ${id}`)),
      create: () => Promise.resolve({ id: ['cs_own', 'cs_done'][next++] }),
    };
    const stripe = { checkout: { sessions: resource } };
    return { stripe: stripe as unknown as Stripe, client: stripe, changes };
  }

  it('keeps the ids its own create calls answered, and expires exactly the open ones', async () => {
    const t = sessions();
    const recorded = recordingSessions(t.client);
    await recorded.client.checkout.sessions.create();
    await recorded.client.checkout.sessions.create();
    expect([...recorded.made]).toEqual(['cs_own', 'cs_done']);
    await expireRecorded(t.stripe, recorded.made, uid);
    expect(t.changes).toEqual(['update cs_own', 'expire cs_own']);
  });

  it('refuses a recorded id that was not made for the test’s user, and changes nothing', async () => {
    const t = sessions();
    await expect(expireRecorded(t.stripe, new Set(['cs_foreign']), uid)).rejects.toThrow(
      'refused cs_foreign',
    );
    expect(t.changes).toEqual([]);
  });
});
