import { chmodSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type Stripe from 'stripe';
import { describe, expect, it } from 'vitest';
import {
  createCleanup,
  findSession,
  fixtureMarks,
  isLeftover,
  isOfRun,
  RUN_ID_ENV,
  runId,
  runLeftovers,
  runTag,
  startForwarding,
  oldClocks,
  oldCustomers,
  taggedCustomers,
  withRedelivery,
  TAG_KEY,
  unprintable,
} from './integration/support.js';

describe('createCleanup', () => {
  it('runs every registered step newest first, also when one fails, and then reports the failures', async () => {
    const order: string[] = [];
    const cleanup = createCleanup();
    cleanup.add('first', () => {
      order.push('first');
      return Promise.resolve();
    });
    cleanup.add('second', () => Promise.reject(new Error('boom')));
    cleanup.add('third', () => {
      order.push('third');
      return Promise.resolve();
    });
    await expect(cleanup.run()).rejects.toThrow(/second/);
    expect(order).toEqual(['third', 'first']);
  });

  it('runs nothing twice', async () => {
    let count = 0;
    const cleanup = createCleanup();
    cleanup.add('one', () => {
      count += 1;
      return Promise.resolve();
    });
    await cleanup.run();
    await cleanup.run();
    expect(count).toBe(1);
  });

  it('never puts the message of a failed step in the report, only its name', async () => {
    const cleanup = createCleanup();
    cleanup.add('delete customer', () => Promise.reject(new Error('secret sk_test_value')));
    await expect(cleanup.run()).rejects.toThrow(/^(?!.*sk_test_value).*delete customer/s);
  });
});

describe('the run id in a tag', () => {
  const saved = process.env[RUN_ID_ENV];
  const restore = (): void => {
    if (saved === undefined) Reflect.deleteProperty(process.env, RUN_ID_ENV);
    else process.env[RUN_ID_ENV] = saved;
  };

  it('puts the run id from the environment first in every tag, and keeps the exact tag shape the sweep needs', () => {
    process.env[RUN_ID_ENV] = 'abc123';
    try {
      const tag = runTag();
      expect(tag).toMatch(/^kit-it-abc123[a-f0-9]{6}$/);
      expect(tag).toMatch(/^kit-it-[a-f0-9]{12}$/);
      expect(runTag()).not.toBe(tag);
      expect(isOfRun(tag, 'abc123')).toBe(true);
      expect(isOfRun(tag, 'abc124')).toBe(false);
    } finally {
      restore();
    }
  });

  it('ignores a run id that is not six hex characters, and keeps one id for the process', () => {
    for (const bad of ['', 'ABC123', 'abc12', 'abc1234', 'abc12g']) {
      process.env[RUN_ID_ENV] = bad;
      try {
        expect(runId()).toMatch(/^[a-f0-9]{6}$/);
        expect(runId()).not.toBe(bad);
        expect(runId()).toBe(runId());
      } finally {
        restore();
      }
    }
  });

  it('claims no object for a run unless its tag has the exact kit shape', () => {
    expect(isOfRun('kit-it-abc123def456', 'abc123')).toBe(true);
    expect(isOfRun('kit-it-abc123', 'abc123')).toBe(false); // too short
    expect(isOfRun('xkit-it-abc123def456', 'abc123')).toBe(false);
    expect(isOfRun('kit-it-abc123def456-extra', 'abc123')).toBe(false);
    expect(isOfRun(undefined, 'abc123')).toBe(false);
    expect(isOfRun(null, 'abc123')).toBe(false);
  });
});

describe('runLeftovers', () => {
  const list = (items: unknown[]) => ({ autoPagingToArray: () => Promise.resolve(items) });
  const fake = (customers: unknown[], clocks: unknown[]) =>
    ({
      customers: { list: () => list(customers) },
      testHelpers: { testClocks: { list: () => list(clocks) } },
    }) as unknown as Stripe;
  const mine = 'kit-it-abc123def456';
  const theirs = 'kit-it-111111222222';

  it("fails nothing for objects of other runs and counts them; names this run's own", async () => {
    const stripe = fake(
      [
        { id: 'cus_mine', created: 1, metadata: { [TAG_KEY]: mine } },
        { id: 'cus_theirs', created: 1, metadata: { [TAG_KEY]: theirs } },
        { id: 'cus_odd', created: 1, metadata: { [TAG_KEY]: 'someone-else' } },
        { id: 'cus_plain', created: 1, metadata: {} },
      ],
      [
        { id: 'clock_mine', created: 1, name: mine },
        { id: 'clock_theirs', created: 1, name: theirs },
        { id: 'clock_unnamed', created: 1 },
      ],
    );
    expect(await runLeftovers(stripe, 'abc123')).toEqual({
      customers: ['cus_mine'],
      clocks: ['clock_mine'],
      foreign: 3, // cus_theirs, cus_odd (carries the tag key) and clock_theirs
    });
  });

  it("is clean when only other runs' objects exist, and when nothing exists", async () => {
    const foreign = fake([{ id: 'cus_theirs', created: 1, metadata: { [TAG_KEY]: theirs } }], []);
    expect(await runLeftovers(foreign, 'abc123')).toEqual({
      customers: [],
      clocks: [],
      foreign: 1,
    });
    expect(await runLeftovers(fake([], []), 'abc123')).toEqual({
      customers: [],
      clocks: [],
      foreign: 0,
    });
  });
});

describe('runTag and isLeftover', () => {
  it('makes a tag that is different on every call and says it is a kit test object', () => {
    expect(runTag()).not.toBe(runTag());
    expect(runTag()).toMatch(/^kit-it-[a-f0-9]{12}$/);
  });

  it('calls an object a leftover only when it carries the tag and is older than an hour', () => {
    const nowS = 1_800_000_000;
    const tagged = { metadata: { [TAG_KEY]: 'kit-it-aaaaaaaaaaaa' } };
    expect(isLeftover({ ...tagged, created: nowS - 3_601 }, nowS)).toBe(true);
    expect(isLeftover({ ...tagged, created: nowS - 3_599 }, nowS)).toBe(false);
    expect(isLeftover({ metadata: {}, created: nowS - 99_999 }, nowS)).toBe(false);
    expect(isLeftover({ metadata: null, created: nowS - 99_999 }, nowS)).toBe(false);
    // a tag that is not exactly the shape runTag makes is never swept
    for (const other of [
      'x',
      'kit-it-aaaaaaaaaaaa-extra',
      'KIT-IT-AAAAAAAAAAAA',
      'kit-it-gggggggggggg',
    ]) {
      expect(isLeftover({ metadata: { [TAG_KEY]: other }, created: nowS - 99_999 }, nowS)).toBe(
        false,
      );
    }
  });
});

describe('startForwarding failures', () => {
  it('never puts the key or a signing secret from the CLI output into its error', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'fake-stripe-'));
    const fake = join(dir, 'stripe');
    writeFileSync(
      fake,
      '#!/bin/sh\necho "$FAKE_SECRET $STRIPE_API_KEY" >&2\necho "$FAKE_SECRET"\nexit 1\n',
    );
    chmodSync(fake, 0o755);
    process.env['FAKE_SECRET'] = 'whsec_' + 'f'.repeat(24);
    const saved = process.env['PATH'];
    process.env['PATH'] = `${dir}:${saved ?? ''}`;
    try {
      const key = 'sk_test_' + 'z'.repeat(24);
      const error = await startForwarding(key, 'http://127.0.0.1:1/x', ['a']).catch(
        (e: unknown) => e as Error,
      );
      expect(error).toBeInstanceOf(Error);
      expect((error as Error).message).not.toMatch(/whsec_|sk_test_|zzzz/);
      expect((error as Error).message).toMatch(/failed/);
    } finally {
      process.env['PATH'] = saved;
    }
  });
});

describe('the sweep helpers', () => {
  const nowS = Math.floor(Date.now() / 1000);
  const old = nowS - 7_200;
  const tag = 'kit-it-aaaaaaaaaaaa';
  function fake() {
    const deleted: string[] = [];
    const calls: unknown[] = [];
    const list = (items: unknown[]) => ({
      autoPagingToArray: (options: unknown) => {
        calls.push(options);
        return Promise.resolve(items);
      },
    });
    const stripe = {
      customers: {
        list: () =>
          list([
            { id: 'cus_old_tagged', created: old, metadata: { [TAG_KEY]: tag } },
            { id: 'cus_new_tagged', created: nowS - 60, metadata: { [TAG_KEY]: tag } },
            { id: 'cus_old_other', created: old, metadata: { [TAG_KEY]: 'someone-else' } },
            { id: 'cus_old_untagged', created: old, metadata: {} },
          ]),
        del: (id: string) => {
          deleted.push(id);
          return Promise.resolve({});
        },
      },
      testHelpers: {
        testClocks: {
          list: () =>
            list([
              { id: 'clock_old_tagged', created: old, name: tag },
              { id: 'clock_new_tagged', created: nowS - 60, name: tag },
              { id: 'clock_old_other', created: old, name: 'mine' },
              { id: 'clock_old_unnamed', created: old },
            ]),
          del: (id: string) => {
            deleted.push(id);
            return Promise.resolve({});
          },
        },
      },
    };
    return { stripe: stripe as unknown as Stripe, deleted, calls };
  }

  it('reads every page of customers, not only the first 100', async () => {
    const { stripe, calls } = fake();
    expect((await taggedCustomers(stripe)).map((c) => c.id)).toContain('cus_old_other');
    expect(calls).toHaveLength(1);
    expect((calls[0] as { limit: number }).limit).toBeGreaterThan(100);
  });

  it('lists customers with an exact kit tag that are older than an hour, and deletes nothing', async () => {
    const { stripe, deleted } = fake();
    expect(await oldCustomers(stripe)).toEqual(['cus_old_tagged']);
    expect(deleted).toEqual([]);
  });

  it('lists test clocks named with an exact kit tag that are older than an hour, and deletes nothing', async () => {
    const { stripe, deleted } = fake();
    expect(await oldClocks(stripe)).toEqual(['clock_old_tagged']);
    expect(deleted).toEqual([]);
  });
});

describe('withRedelivery', () => {
  const request = { method: 'POST', headers: {}, rawBody: 'x' };
  const ok = { status: 200, body: {} };
  const fail = { status: 500, body: {} };

  it('answers the first delivery at once and delivers the same request again after a server error until it succeeds', async () => {
    const seen: string[] = [];
    let calls = 0;
    const wrapped = withRedelivery(
      (req) => {
        calls += 1;
        seen.push(String(req.rawBody));
        return Promise.resolve(calls < 3 ? fail : ok);
      },
      { times: 5, delayMs: 10 },
    );
    expect(await wrapped.handle(request)).toEqual(fail);
    await new Promise((resolve) => setTimeout(resolve, 120));
    expect(calls).toBe(3);
    expect(seen).toEqual(['x', 'x', 'x']);
    expect(wrapped.deliveries()).toBe(3);
  });

  it('does not deliver again after a success or a client error, and stops after the given number of retries', async () => {
    for (const status of [200, 400]) {
      const wrapped = withRedelivery(() => Promise.resolve({ status, body: {} }), {
        times: 3,
        delayMs: 5,
      });
      await wrapped.handle(request);
      await new Promise((resolve) => setTimeout(resolve, 40));
      expect(wrapped.deliveries()).toBe(1);
    }
    const always = withRedelivery(() => Promise.resolve(fail), { times: 2, delayMs: 5 });
    await always.handle(request);
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(always.deliveries()).toBe(3);
  });

  it('treats a throwing handler as a server error, and cancel stops the pending retries', async () => {
    const wrapped = withRedelivery(() => Promise.reject(new Error('boom')), {
      times: 5,
      delayMs: 30,
    });
    expect((await wrapped.handle(request)).status).toBe(500);
    wrapped.cancel();
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(wrapped.deliveries()).toBe(1);
  });
});

describe('findSession', () => {
  const sessions = (count: number) =>
    Array.from({ length: count }, (_, i) => ({
      id: `cs_${String(i)}`,
      metadata: { n: String(i) },
    }));
  const fakeStripe = (items: unknown[]) =>
    ({
      checkout: {
        sessions: {
          list: () =>
            (async function* () {
              await Promise.resolve();
              for (const item of items) yield item;
            })(),
        },
      },
    }) as unknown as Stripe;

  it('finds a session far beyond the first page of 20', async () => {
    const found = await findSession(fakeStripe(sessions(300)), (s) => s.metadata?.['n'] === '230');
    expect(found?.id).toBe('cs_230');
  });

  it('throws when the maximum is reached with no match (and stops reading there); answers undefined only when the whole list had no match', async () => {
    let read = 0;
    const counting = (async function* () {
      await Promise.resolve();
      for (const item of sessions(500)) {
        read += 1;
        yield item;
      }
    })();
    const stripe = { checkout: { sessions: { list: () => counting } } } as unknown as Stripe;
    await expect(findSession(stripe, () => false, 120)).rejects.toThrow(
      /no matching Checkout session among the newest 120/,
    );
    expect(read).toBeLessThanOrEqual(121);
    expect(
      await findSession(fakeStripe(sessions(10)), () => false),
      'a whole list with no match is undefined, not an error',
    ).toBeUndefined();
  });
});

describe('unprintable', () => {
  it('gives the handler the headers and the body, and keeps both out of every printed form of the request', async () => {
    const { inspect } = await import('node:util');
    const request = unprintable(
      'POST',
      { 'stripe-signature': 't=1,v1=aa' },
      Buffer.from('{"m":1}'),
    );
    expect(request.headers['stripe-signature']).toBe('t=1,v1=aa');
    expect(String(request.rawBody)).toBe('{"m":1}');
    for (const shown of [inspect(request), JSON.stringify(request)]) {
      expect(shown).toContain('POST');
      expect(shown).not.toMatch(/stripe-signature|rawBody|v1=aa/);
    }
    expect(() => {
      expect(request).toEqual({ method: 'GET' });
    }).toThrow();
  });
});

describe('fixtureMarks', () => {
  it('tags every object the trigger’s fixture creates, and lets its session make no customer of its own', () => {
    const tag = runTag();
    expect(fixtureMarks('checkout.session.completed', tag)).toEqual([
      `product:metadata[kit_integration]=${tag}`,
      `price:metadata[kit_integration]=${tag}`,
      `checkout_session:metadata[kit_integration]=${tag}`,
      `payment_method:metadata[kit_integration]=${tag}`,
      `checkout_session:payment_intent_data[metadata][kit_integration]=${tag}`,
      'checkout_session:customer_creation=if_required',
    ]);
  });

  it('refuses an event whose fixture is not listed, and a tag of another shape', () => {
    expect(() => fixtureMarks('charge.refunded', runTag())).toThrow('has no tags');
    expect(() => fixtureMarks('checkout.session.completed', 'someone else')).toThrow(TypeError);
  });
});
