import { chmodSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type Stripe from 'stripe';
import { describe, expect, it } from 'vitest';
import {
  createCleanup,
  isLeftover,
  runTag,
  startForwarding,
  sweepClocks,
  sweepLeftovers,
  taggedCustomers,
  withRedelivery,
  TAG_KEY,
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

  it('deletes only customers with an exact kit tag that are older than an hour', async () => {
    const { stripe, deleted } = fake();
    expect(await sweepLeftovers(stripe)).toBe(1);
    expect(deleted).toEqual(['cus_old_tagged']);
  });

  it('deletes only test clocks named with an exact kit tag that are older than an hour', async () => {
    const { stripe, deleted } = fake();
    expect(await sweepClocks(stripe)).toBe(1);
    expect(deleted).toEqual(['clock_old_tagged']);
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
