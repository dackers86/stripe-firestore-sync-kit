// Manual smoke run for the checkout function against Stripe's TEST mode. NOT part of `npm run ci`, not in any workflow,
// not in the published package. It needs the built package (`npm run build`), the explicit --run flag and a Stripe
// TEST secret key in the STRIPE_SECRET_KEY environment variable, supplied by whoever runs it (never stored in the repo).
//
//   STRIPE_SECRET_KEY=<test key> node scripts/smoke-checkout.mjs --run --price price_... [--mode payment|subscription]
//   STRIPE_SECRET_KEY=<test key> node scripts/smoke-checkout.mjs --run --create-test-price
//
// The second form creates one test product and one one-off test price in the test sandbox and prints only the price id. Creating them
// needs no card and charges nothing.
//
// It makes two simultaneous first checkout calls for one throwaway user id, so it shows whether both end on one customer.
// It prints only fixed lines: whether both calls worked, the fixed result code of each call, the host of the session url, and whether one customer was used.
// It never prints the key, a header, a body, an id or an error message.
import { randomBytes } from 'node:crypto';
import { isMain } from './is-main.mjs';

const TEST_KEY = /^sk_test_[A-Za-z0-9]{8,200}$/;
const PRICE_ID = /^price_[A-Za-z0-9_]{1,200}$/;

function looksLikeCi(env) {
  const flag = (v) => typeof v === 'string' && v !== '' && v !== '0' && v.toLowerCase() !== 'false';
  return flag(env.CI) || flag(env.GITHUB_ACTIONS);
}

function parseArgs(args) {
  const value = (flag) => {
    const i = args.indexOf(flag);
    return i >= 0 ? args[i + 1] : undefined;
  };
  return {
    run: args.includes('--run'),
    createPrice: args.includes('--create-test-price'),
    price: value('--price'),
    mode: value('--mode') ?? 'payment',
  };
}

function hostOf(url) {
  try {
    const u = new URL(url);
    return u.protocol === 'https:' ? u.hostname : undefined;
  } catch {
    return undefined;
  }
}

/** Runs the smoke test. `importKit` and `out` are injected so the guards can be tested without Stripe or a key. */
async function makeStripeFromPackage(key) {
  const { default: Stripe } = await import('stripe');
  const { STRIPE_API_VERSION } = await import('../dist/index.js');
  return new Stripe(key, { apiVersion: STRIPE_API_VERSION, maxNetworkRetries: 2 });
}

export async function run({
  args,
  env,
  out,
  importKit = () => import('../dist/index.js'),
  makeStripe = makeStripeFromPackage,
}) {
  const refuse = (code) => {
    out(`smoke: refused (${code})`);
    return 2;
  };
  if (looksLikeCi(env)) return refuse('ci');
  const parsed = parseArgs(args);
  if (!parsed.run) return refuse('no_run_flag');
  if (
    !parsed.createPrice &&
    (typeof parsed.price !== 'string' ||
      !PRICE_ID.test(parsed.price) ||
      (parsed.mode !== 'payment' && parsed.mode !== 'subscription'))
  ) {
    return refuse('bad_arguments');
  }
  const key = env.STRIPE_SECRET_KEY;
  if (typeof key !== 'string' || key === '') return refuse('no_key');
  if (!TEST_KEY.test(key)) return refuse('not_test_key');

  if (parsed.createPrice) {
    try {
      const stripe = await makeStripe(key);
      const product = await stripe.products.create({ name: 'Checkout smoke test product' });
      const price = await stripe.prices.create({
        product: product.id,
        unit_amount: 100,
        currency: 'gbp',
      });
      if (typeof price.id !== 'string' || !PRICE_ID.test(price.id)) {
        out('smoke: test price: unexpected answer');
        return 1;
      }
      out(`smoke: test price: ${price.id}`);
      return 0;
    } catch {
      out('smoke: test price: failed');
      return 1;
    }
  }

  let kit;
  let client;
  try {
    kit = await importKit();
    client = kit.createStripeClient(key);
  } catch {
    return refuse('key');
  }

  try {
    const customersUsed = new Set();
    // the whole client, with the one call that is watched replaced
    const watched = {
      ...client,
      checkout: {
        sessions: {
          ...client.checkout.sessions,
          create: (params, options) => {
            customersUsed.add(params.customer);
            return client.checkout.sessions.create(params, options);
          },
        },
      },
    };
    const checkout = kit.createCheckoutSession({
      stripe: watched,
      store: kit.createMemoryCustomerStore(),
      prices: { [parsed.price]: parsed.mode },
      successUrls: ['https://example.com/smoke/success'],
      cancelUrls: ['https://example.com/smoke/cancel'],
    });
    const uid = `smoke-${randomBytes(6).toString('hex')}`;
    const results = await Promise.all([
      checkout({ uid, priceId: parsed.price }),
      checkout({ uid, priceId: parsed.price }),
    ]);
    const codes = results.map((r) =>
      r.ok ? 'ok' : /^[a-z_]{1,40}$/.test(String(r.code)) ? r.code : 'unknown',
    );
    if (!results.every((r) => r.ok)) {
      out('smoke: both calls ok: no');
      out(`smoke: call results: ${codes.join(', ')}`);
      return 1;
    }
    const hosts = [...new Set(results.map((r) => hostOf(r.url)))];
    const host = hosts.length === 1 && hosts[0] !== undefined ? hosts[0] : 'none';
    out('smoke: both calls ok: yes');
    out(`smoke: url host: ${host}`);
    out(`smoke: same customer for both calls: ${customersUsed.size === 1 ? 'yes' : 'no'}`);
    return host === 'none' ? 1 : 0;
  } catch {
    out('smoke: both calls ok: no');
    return 1;
  }
}

if (isMain(import.meta.url)) {
  process.exitCode = await run({ args: process.argv.slice(2), env: process.env, out: console.log });
}
