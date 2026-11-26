import { describe, expect, it } from 'vitest';
import { run } from '../scripts/smoke-checkout.mjs';

// Key-shaped values are built at run time so that this file never contains one.
const TEST_KEY = 'sk_' + 'test_' + 'A1b2C3d4E5f6G7h8I9j0K1l2';
const LIVE_KEY = 'sk_' + 'live_' + 'A1b2C3d4E5f6G7h8I9j0K1l2';
const RESTRICTED = 'rk_' + 'test_' + 'A1b2C3d4E5f6G7h8I9j0K1l2';
const PRICE = 'price_fakeSmoke1';

/** A fake kit: records what the script does; never touches the network. */
function fakeKit(options = {}) {
  const calls = { keys: [], customers: 0, sessions: 0 };
  let n = 0;
  const kit = {
    createStripeClient(key) {
      calls.keys.push(key);
      if (options.rejectKey) throw new TypeError(`bad key ${String(key)}`);
      return {
        customers: {
          create: (_p, o) => {
            calls.customers += 1;
            return Promise.resolve({ id: `cus_${o.idempotencyKey}` });
          },
        },
        checkout: {
          sessions: {
            create: () => {
              calls.sessions += 1;
              if (options.failSession) return Promise.reject(new Error(`secret ${TEST_KEY} body`));
              n += 1;
              return Promise.resolve({
                id: `cs_${String(n)}`,
                url: options.url ?? 'https://checkout.stripe.com/c/pay/cs_test_x#frag',
                livemode: false,
              });
            },
          },
        },
      };
    },
    createMemoryCustomerStore() {
      const m = new Map();
      return {
        get: (u) => Promise.resolve(m.get(u)),
        putIfAbsent: (u, id) => {
          if (!m.has(u)) m.set(u, id);
          return Promise.resolve(m.get(u));
        },
      };
    },
    createCheckoutSession(config) {
      return async ({ uid, priceId }) => {
        try {
          let c = await config.store.get(uid);
          if (c === undefined) {
            const made = await config.stripe.customers.create(
              { metadata: { firebaseUid: uid } },
              { idempotencyKey: `kit-customer-${uid}` },
            );
            c = await config.store.putIfAbsent(uid, made.id);
          }
          const s = await config.stripe.checkout.sessions.create({ customer: c, priceId });
          return { ok: true, url: s.url };
        } catch {
          return { ok: false, code: 'upstream_error' };
        }
      };
    },
  };
  return { kit, calls };
}

async function go(args, env, kitOptions) {
  const { kit, calls } = fakeKit(kitOptions);
  const lines = [];
  const code = await run({
    args,
    env,
    out: (l) => lines.push(l),
    importKit: () => Promise.resolve(kit),
  });
  return { code, text: lines.join('\n'), calls };
}

const GOOD_ARGS = ['--run', '--price', PRICE];

describe('smoke-checkout guards (the script itself is never run in CI or by these tests)', () => {
  it('does nothing without the explicit --run flag', async () => {
    const r = await go(['--price', PRICE], { STRIPE_SECRET_KEY: TEST_KEY });
    expect(r.code).toBe(2);
    expect(r.text).toBe('smoke: refused (no_run_flag)');
    expect(r.calls.keys).toEqual([]);
  });

  it('refuses to run when it looks like CI', async () => {
    for (const CI of ['true', '1', 'yes']) {
      const r = await go(GOOD_ARGS, { STRIPE_SECRET_KEY: TEST_KEY, CI });
      expect([r.code, r.text, r.calls.keys]).toEqual([2, 'smoke: refused (ci)', []]);
    }
  });

  it('refuses a missing key, and a key that is not an sk_test_ secret key, without printing it and before the kit is used', async () => {
    for (const key of [
      undefined,
      '',
      LIVE_KEY,
      RESTRICTED,
      'sk_test_',
      TEST_KEY + ' ',
      'whatever',
    ]) {
      const r = await go(GOOD_ARGS, key === undefined ? {} : { STRIPE_SECRET_KEY: key });
      expect(r.code, String(key)).toBe(2);
      expect(r.text).toMatch(/^smoke: refused \((no_key|not_test_key)\)$/);
      if (key && key.length > 6) expect(r.text).not.toContain(key);
      expect(r.calls.keys).toEqual([]);
    }
  });

  it('refuses a missing or malformed price id or mode', async () => {
    for (const args of [
      ['--run'],
      ['--run', '--price', 'prod_x'],
      ['--run', '--price', PRICE, '--mode', 'setup'],
    ]) {
      const r = await go(args, { STRIPE_SECRET_KEY: TEST_KEY });
      expect([r.code, r.text, r.calls.keys]).toEqual([2, 'smoke: refused (bad_arguments)', []]);
    }
  });

  it('answers a fixed refusal when the kit rejects the key, never the kit message', async () => {
    const r = await go(GOOD_ARGS, { STRIPE_SECRET_KEY: TEST_KEY }, { rejectKey: true });
    expect([r.code, r.text]).toEqual([2, 'smoke: refused (key)']);
    expect(r.text).not.toContain(TEST_KEY);
  });
});

describe('smoke-checkout output', () => {
  it('runs two simultaneous first calls and prints only booleans, counts and the url host', async () => {
    const r = await go(GOOD_ARGS, { STRIPE_SECRET_KEY: TEST_KEY });
    expect(r.code).toBe(0);
    expect(r.text.split('\n')).toEqual([
      'smoke: both calls ok: yes',
      'smoke: url host: checkout.stripe.com',
      'smoke: same customer for both calls: yes',
    ]);
    expect(r.calls.keys).toEqual([TEST_KEY]);
    for (const secret of [TEST_KEY, 'cus_', 'cs_', 'kit-customer', '#frag', '/c/pay'])
      expect(r.text).not.toContain(secret);
  });

  it('passes every call of the client on to the kit, so that a subscription price can be sold', async () => {
    const { kit } = fakeKit();
    const make = kit.createStripeClient;
    kit.createStripeClient = (key) => {
      const client = make(key);
      client.subscriptions = { list: () => Promise.resolve([]) };
      client.checkout.sessions.list = () => Promise.resolve([]);
      return client;
    };
    let given;
    const checkout = kit.createCheckoutSession;
    kit.createCheckoutSession = (config) => {
      given = config.stripe;
      return checkout(config);
    };
    await run({
      args: GOOD_ARGS,
      env: { STRIPE_SECRET_KEY: TEST_KEY },
      out: () => undefined,
      importKit: () => Promise.resolve(kit),
    });
    expect(typeof given.subscriptions.list).toBe('function');
    expect(typeof given.checkout.sessions.list).toBe('function');
  });

  it('prints a fixed failure line and exit 1 when a call fails, never an error message, header or body', async () => {
    const r = await go(GOOD_ARGS, { STRIPE_SECRET_KEY: TEST_KEY }, { failSession: true });
    expect(r.code).toBe(1);
    expect(r.text.split('\n')).toEqual([
      'smoke: both calls ok: no',
      'smoke: call results: upstream_error, upstream_error',
    ]);
    expect(r.text).not.toContain(TEST_KEY);
  });

  it('prints only a fixed code for a call that failed, even when the code is not one of the usual words', async () => {
    const { kit } = fakeKit();
    kit.createCheckoutSession = () => () => Promise.resolve({ ok: false, code: `bad ${TEST_KEY}` });
    const lines = [];
    const code = await run({
      args: GOOD_ARGS,
      env: { STRIPE_SECRET_KEY: TEST_KEY },
      out: (l) => lines.push(l),
      importKit: () => Promise.resolve(kit),
    });
    expect(code).toBe(1);
    expect(lines).toEqual(['smoke: both calls ok: no', 'smoke: call results: unknown, unknown']);
  });

  it('prints no host when the url is not https', async () => {
    const r = await go(GOOD_ARGS, { STRIPE_SECRET_KEY: TEST_KEY }, { url: 'http://x.example/y' });
    expect(r.text).toContain('smoke: url host: none');
  });

  it('is not wired into the CI scripts or the published package', async () => {
    const { readFileSync } = await import('node:fs');
    const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
    expect(pkg.scripts.ci).not.toContain('smoke');
    expect(pkg.files).not.toContain('scripts');
    expect(pkg.files).toContain('dist');
    const ci = readFileSync(new URL('../.github/workflows/ci.yml', import.meta.url), 'utf8');
    expect(ci).not.toContain('smoke');
  });
});

describe('smoke-checkout --create-test-price', () => {
  function fakeStripe(options = {}) {
    const calls = { keys: [], products: [], prices: [] };
    const make = (key) => {
      calls.keys.push(key);
      return Promise.resolve({
        products: {
          create: (p) => {
            calls.products.push(p);
            if (options.fail) return Promise.reject(new Error(`secret ${TEST_KEY}`));
            return Promise.resolve({ id: 'prod_fake1' });
          },
        },
        prices: {
          create: (p) => {
            calls.prices.push(p);
            return Promise.resolve({ id: options.priceId ?? 'price_fakeCreated1' });
          },
        },
      });
    };
    return { calls, make };
  }
  async function create(args, env, options) {
    const { calls, make } = fakeStripe(options);
    const lines = [];
    const code = await run({
      args,
      env,
      out: (l) => lines.push(l),
      importKit: () => Promise.reject(new Error('not used')),
      makeStripe: make,
    });
    return { code, text: lines.join('\n'), calls };
  }

  it('creates one test product and one one-off price and prints only the price id', async () => {
    const r = await create(['--run', '--create-test-price'], { STRIPE_SECRET_KEY: TEST_KEY });
    expect([r.code, r.text]).toEqual([0, 'smoke: test price: price_fakeCreated1']);
    expect(r.calls.keys).toEqual([TEST_KEY]);
    expect(r.calls.products).toEqual([{ name: 'Checkout smoke test product' }]);
    expect(r.calls.prices).toEqual([{ product: 'prod_fake1', unit_amount: 100, currency: 'gbp' }]);
    expect(r.text).not.toContain('prod_');
  });

  it('refuses without --run, in CI, and for a key that is not an sk_test_ key, without echoing it or creating anything', async () => {
    for (const [args, env, text] of [
      [['--create-test-price'], { STRIPE_SECRET_KEY: TEST_KEY }, 'smoke: refused (no_run_flag)'],
      [
        ['--run', '--create-test-price'],
        { STRIPE_SECRET_KEY: TEST_KEY, CI: 'true' },
        'smoke: refused (ci)',
      ],
      [
        ['--run', '--create-test-price'],
        { STRIPE_SECRET_KEY: LIVE_KEY },
        'smoke: refused (not_test_key)',
      ],
      [
        ['--run', '--create-test-price'],
        { STRIPE_SECRET_KEY: RESTRICTED },
        'smoke: refused (not_test_key)',
      ],
      [['--run', '--create-test-price'], {}, 'smoke: refused (no_key)'],
    ]) {
      const r = await create(args, env);
      expect([r.code, r.text, r.calls.keys, r.calls.products]).toEqual([2, text, [], []]);
      expect(r.text).not.toContain(LIVE_KEY);
    }
  });

  it('prints a fixed line when Stripe fails or answers with something unexpected, never the message', async () => {
    const failed = await create(
      ['--run', '--create-test-price'],
      { STRIPE_SECRET_KEY: TEST_KEY },
      { fail: true },
    );
    expect([failed.code, failed.text]).toEqual([1, 'smoke: test price: failed']);
    const odd = await create(
      ['--run', '--create-test-price'],
      { STRIPE_SECRET_KEY: TEST_KEY },
      { priceId: 'x y z' },
    );
    expect([odd.code, odd.text]).toEqual([1, 'smoke: test price: unexpected answer']);
  });
});
