import { describe, expect, it, vi } from 'vitest';
import { run, tagCustomers, wantedEntries, type TagStore } from '../scripts/tag-customers.mjs';
import { checkedCustomerMetadata } from '../src/customers/extra-metadata.js';

const WANTED = { app: 'mine', tier: 'a' };
const KEY = `sk_test_${'x'.repeat(24)}`;

function store(ids: readonly string[]): TagStore {
  return {
    async *listMappings(options) {
      const from = options?.startAfter === undefined ? 0 : ids.indexOf(options.startAfter) + 1;
      for (const id of ids.slice(from)) {
        await Promise.resolve();
        yield { uid: `user_${id}`, customerId: id, cursor: id };
      }
    },
  };
}

const failure = (fields: object) => Object.assign(new Error('secret detail cus_x'), fields);

function client(customers: Record<string, unknown>) {
  return {
    customers: {
      retrieve: vi.fn((id: string) => {
        const found = customers[id];
        return found instanceof Error ? Promise.reject(found) : Promise.resolve(found);
      }),
      update: vi.fn(() => Promise.resolve({})),
    },
  };
}

const customers = {
  cus_none: { metadata: { firebaseUid: 'u' } },
  cus_half: { metadata: { app: 'mine' } },
  cus_done: { metadata: { ...WANTED, other: 'kept' } },
  cus_differs: { metadata: { app: 'theirs' } },
  cus_deleted: { deleted: true },
  cus_missing: failure({ code: 'resource_missing', statusCode: 404 }),
};
const ids = Object.keys(customers);
const counted = { mapped: 6, tagged: 1, change: 3, gone: 2, differing: 1, errors: 0 };

describe('tagging the mapped customers', () => {
  it('only reads in a dry run', async () => {
    const stripe = client(customers);
    await expect(tagCustomers({ store: store(ids), stripe, metadata: WANTED })).resolves.toEqual({
      ...counted,
      changed: 0,
    });
    expect(stripe.customers.update).not.toHaveBeenCalled();
  });

  it('sends only the missing keys, and never a value that is there', async () => {
    const stripe = client(customers);
    await expect(
      tagCustomers({ store: store(ids), stripe, metadata: WANTED, write: true }),
    ).resolves.toEqual({ ...counted, changed: 3 });
    const sent = stripe.customers.update.mock.calls as unknown as [
      string,
      unknown,
      { idempotencyKey: string },
    ][];
    expect(sent.map(([id, params]) => [id, params])).toEqual([
      ['cus_none', { metadata: WANTED }],
      ['cus_half', { metadata: { tier: 'a' } }],
      ['cus_differs', { metadata: { tier: 'a' } }],
    ]);
    expect(new Set(sent.map(([, , options]) => options.idempotencyKey)).size).toBe(3);
  });

  it('reads no customer that the mapping does not hold', async () => {
    const stripe = client(customers);
    await tagCustomers({ store: store(['cus_none']), stripe, metadata: WANTED });
    expect(stripe.customers.retrieve.mock.calls).toEqual([['cus_none']]);
  });

  it('stops at the first rate limit answer and says where to go on', async () => {
    const stripe = client({ ...customers, cus_half: failure({ type: 'StripeRateLimitError' }) });
    await expect(
      tagCustomers({ store: store(ids), stripe, metadata: WANTED }),
    ).resolves.toMatchObject({ mapped: 1, stopped: 'rate_limit', next: 'cus_none' });
    expect(stripe.customers.retrieve).toHaveBeenCalledTimes(2);
    const later = client(customers);
    await tagCustomers({
      store: store(ids),
      stripe: later,
      metadata: WANTED,
      startAfter: 'cus_none',
    });
    expect(later.customers.retrieve.mock.calls[0]).toEqual(['cus_half']);
  });

  /** A mapping listing that fails after it has given `ids`. */
  const failing = (given: readonly string[]): TagStore => ({
    async *listMappings() {
      yield* store(given).listMappings();
      throw new Error('secret detail cus_x');
    },
  });

  it('keeps the counts and the cursor when the mapping fails part-way', async () => {
    await expect(
      tagCustomers({
        store: failing(['cus_none', 'cus_half']),
        stripe: client(customers),
        metadata: WANTED,
        write: true,
      }),
    ).resolves.toMatchObject({
      mapped: 2,
      changed: 2,
      stopped: 'mapping_failed',
      next: 'cus_half',
    });
  });

  it('prints them and exits non-zero, with no id or message', async () => {
    const lines: string[] = [];
    const code = await run({
      args: ['--project', 'demo', '--metadata', JSON.stringify(WANTED), '--write'],
      env: { STRIPE_API_KEY: KEY },
      out: (line) => lines.push(line),
      open: () =>
        Promise.resolve({ store: failing(['cus_none', 'cus_half']), stripe: client(customers) }),
    });
    expect(code).toBe(1);
    expect(lines).toContain('changed 2');
    expect(lines).toContain('stopped early: mapping_failed. Run again with --start-after cus_half');
    expect(lines.join('\n')).not.toMatch(/user_|secret detail|cus_x|cus_none/);
  });

  it('says the mapping could not be read when it gave nothing', async () => {
    await expect(
      tagCustomers({ store: failing([]), stripe: client(customers), metadata: WANTED }),
    ).rejects.toThrow();
  });

  it('counts another failure and goes on', async () => {
    const stripe = client({ ...customers, cus_none: failure({ type: 'StripeAPIError' }) });
    await expect(
      tagCustomers({ store: store(ids), stripe, metadata: WANTED }),
    ).resolves.toMatchObject({ mapped: 6, errors: 1 });
  });
});

describe('the command line', () => {
  const args = ['--project', 'demo', '--metadata', JSON.stringify(WANTED)];
  const rig = async (given: readonly string[], key: string | undefined = KEY) => {
    const lines: string[] = [];
    const stripe = client(customers);
    const open = vi.fn(() => Promise.resolve({ store: store(ids), stripe }));
    const code = await run({
      args: given,
      env: { STRIPE_API_KEY: key },
      out: (line) => lines.push(line),
      open,
    });
    return { code, text: lines.join('\n'), stripe, open };
  };

  it('is a dry run by default and prints counts only', async () => {
    const { code, text, stripe } = await rig(args);
    expect(code).toBe(0);
    expect(text).toContain('dry run, nothing changed (test mode)');
    expect(text).toContain('would change 3');
    expect(text).not.toMatch(/cus_|user_|secret detail/);
    expect(stripe.customers.update).not.toHaveBeenCalled();
  });

  it('writes with --write', async () => {
    const { text, stripe } = await rig([...args, '--write']);
    expect(text).toContain('changed 3');
    expect(stripe.customers.update).toHaveBeenCalledTimes(3);
  });

  it.each([
    ['invalid metadata', ['--project', 'demo', '--metadata', '{"firebaseUid":"x"}'], KEY],
    ['empty metadata', ['--project', 'demo', '--metadata', '{}'], KEY],
    ['no project', ['--metadata', '{"app":"mine"}'], KEY],
    ['an unknown flag', [...args, '--wirte'], KEY],
    ['no key', args, ''],
    ['a live key without the second flag', args, KEY.replace('test', 'live')],
  ])('refuses %s before any call', async (_, given, key) => {
    const { code, text, open } = await rig(given, key);
    expect(code).toBe(2);
    expect(open).not.toHaveBeenCalled();
    expect(text).not.toContain('xxxx');
  });

  it('takes a live key with --allow-live', async () => {
    const { code, text } = await rig([...args, '--allow-live'], KEY.replace('test', 'live'));
    expect(code).toBe(0);
    expect(text).toContain('(live mode)');
    expect(text).not.toContain('xxxx');
  });
});

it("accepts and refuses the same values as the kit's setting", () => {
  const values: unknown[] = [
    { app: 'mine' },
    { ['k'.repeat(40)]: 'v'.repeat(500) },
    { ['k'.repeat(41)]: 'v' },
    { app: 'v'.repeat(501) },
    { app: '' },
    { '': 'v' },
    { 'a[0]': 'v' },
    { firebaseUid: 'v' },
    { app: 1 },
    Object.fromEntries(Array.from({ length: 49 }, (_, i) => [`k${String(i)}`, 'v'])),
    Object.fromEntries(Array.from({ length: 50 }, (_, i) => [`k${String(i)}`, 'v'])),
    ['v'],
    'v',
    null,
  ];
  const accepts = (check: (value: unknown) => unknown, value: unknown) => {
    try {
      check(value);
      return true;
    } catch {
      return false;
    }
  };
  for (const value of values)
    expect(accepts(wantedEntries, value)).toBe(accepts(checkedCustomerMetadata, value));
});
