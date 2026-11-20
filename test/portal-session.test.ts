import { describe, expect, it } from 'vitest';
import {
  createPortalSession,
  definePortalConfig,
  type PortalConfigInput,
  type PortalLogEntry,
} from '../src/portal/create-session.js';
import type { PortalCustomerStore } from '../src/portal/types.js';
import { createMemoryCustomerStore } from '../src/checkout/memory-store.js';
import { createFakePortalStripe, type FakePortalOptions } from './support/fake-portal-stripe.js';

const UID = 'uid-fake-001';
const OTHER_UID = 'uid-fake-002';
const CUSTOMER = 'cus_fake1';
const OTHER_CUSTOMER = 'cus_fake2';
const BACK = 'https://app.example.test/account';
const BACK_2 = 'https://app.example.test/billing';

/** A readable name for a value in a failure message. */
const label = (value: unknown): string =>
  value === undefined ? 'undefined' : JSON.stringify(value);

async function setup(
  stripeOptions: FakePortalOptions = {},
  overrides: Partial<PortalConfigInput> = {},
) {
  const fake = createFakePortalStripe(stripeOptions);
  const store = createMemoryCustomerStore();
  await store.putIfAbsent(UID, CUSTOMER);
  await store.putIfAbsent(OTHER_UID, OTHER_CUSTOMER);
  const logs: PortalLogEntry[] = [];
  const config: PortalConfigInput = {
    stripe: fake.client,
    store,
    returnUrls: [BACK, BACK_2],
    log: (e) => logs.push(e),
    ...overrides,
  };
  return { ...fake, store, logs, portal: createPortalSession(config) };
}

describe('createPortalSession: success paths', () => {
  it("creates a portal session for the signed-in user's own customer and returns only the url", async () => {
    const s = await setup();
    const result = await s.portal({ uid: UID });
    expect(result).toEqual({ ok: true, url: 'https://billing.stripe.com/p/session/test_fake1' });
    expect(s.sessionCalls).toEqual([{ customer: CUSTOMER, return_url: BACK }]);
    expect(s.logs).toEqual([{ code: 'session_created' }]);
  });

  it("uses the caller's own customer, not another user's", async () => {
    const s = await setup();
    await s.portal({ uid: OTHER_UID });
    expect(s.sessionCalls).toEqual([{ customer: OTHER_CUSTOMER, return_url: BACK }]);
  });

  it('accepts a return url that is an exact entry of the allowlist', async () => {
    const s = await setup();
    await s.portal({ uid: UID, returnUrl: BACK_2 });
    expect(s.sessionCalls[0]?.return_url).toBe(BACK_2);
  });

  it('sends the portal configuration from the config when one is set, and none otherwise', async () => {
    const withConfig = await setup({}, { configuration: 'bpc_fakeConfig1' });
    await withConfig.portal({ uid: UID });
    expect(withConfig.sessionCalls[0]).toEqual({
      customer: CUSTOMER,
      return_url: BACK,
      configuration: 'bpc_fakeConfig1',
    });
    const without = await setup();
    await without.portal({ uid: UID });
    expect(Object.keys(without.sessionCalls[0] ?? {})).toEqual(['customer', 'return_url']);
  });
});

describe('createPortalSession: authentication', () => {
  it('refuses a call with no user, an empty user id, a long one and a non-string, before anything is touched', async () => {
    const s = await setup();
    for (const uid of [undefined, '', 'a b', 'x'.repeat(129), 'bad\u0000id', 42, null, {}]) {
      const result = await s.portal({ uid: uid as string | undefined });
      expect(result, label(uid)).toEqual({
        ok: false,
        code: 'unauthenticated',
      });
    }
    expect(s.sessionCalls).toEqual([]);
  });

  it('never reads the user or the customer from the request data', async () => {
    const s = await setup();
    const request = {
      uid: UID,
      customer: OTHER_CUSTOMER,
      customerId: OTHER_CUSTOMER,
      userId: OTHER_UID,
    };
    await s.portal(request);
    expect(s.sessionCalls).toEqual([{ customer: CUSTOMER, return_url: BACK }]);
  });
});

describe('createPortalSession: the return url allowlist', () => {
  it('refuses a url that is not an exact entry, without touching the store or Stripe', async () => {
    const lookups: string[] = [];
    const store: PortalCustomerStore = {
      get(uid) {
        lookups.push(uid);
        return Promise.resolve(CUSTOMER);
      },
    };
    const s = await setup({}, { store });
    for (const url of [
      'https://evil.example.test/account',
      'https://app.example.test/account/',
      'https://app.example.test/account?x=1',
      'https://app.example.test.evil.test/account',
      'http://app.example.test/account',
      'https://app.example.test/account#frag',
      'javascript:alert(1)',
      '',
      'HTTPS://APP.EXAMPLE.TEST/account',
    ]) {
      expect(await s.portal({ uid: UID, returnUrl: url }), url).toEqual({
        ok: false,
        code: 'url_not_allowed',
      });
    }
    expect(lookups).toEqual([]);
    expect(s.sessionCalls).toEqual([]);
  });

  it('refuses a return url that is not a string', async () => {
    const s = await setup();
    for (const url of [42, null, {}, ['https://app.example.test/account'], true]) {
      expect(await s.portal({ uid: UID, returnUrl: url }), label(url)).toEqual({
        ok: false,
        code: 'invalid_request',
      });
    }
    expect(s.sessionCalls).toEqual([]);
  });

  it('copies the allowlist when the config is defined, so editing the list later cannot widen it', async () => {
    const list = [BACK];
    const s = await setup({}, { returnUrls: list });
    list.push('https://evil.example.test/');
    expect(await s.portal({ uid: UID, returnUrl: 'https://evil.example.test/' })).toEqual({
      ok: false,
      code: 'url_not_allowed',
    });
  });
});

describe('createPortalSession: a user with no customer', () => {
  it('is refused with a clear code, and nothing is created at Stripe', async () => {
    const s = await setup();
    const result = await s.portal({ uid: 'uid-without-customer' });
    expect(result).toEqual({ ok: false, code: 'no_customer' });
    expect(s.sessionCalls).toEqual([]);
    expect(await s.store.get('uid-without-customer')).toBeUndefined();
    expect(s.logs).toEqual([{ code: 'no_customer' }]);
  });
});

describe('createPortalSession: upstream failures and test mode', () => {
  it('answers upstream_error when the store or Stripe fails, with no message', async () => {
    const failing: PortalCustomerStore = {
      get: () => Promise.reject(new Error('secret store text')),
    };
    const a = await setup({}, { store: failing });
    expect(await a.portal({ uid: UID })).toEqual({ ok: false, code: 'upstream_error' });
    const b = await setup({ failSession: new Error('sk_test_hidden detail') });
    const result = await b.portal({ uid: UID });
    expect(result).toEqual({ ok: false, code: 'upstream_error' });
    expect(JSON.stringify([result, b.logs])).not.toContain('hidden');
  });

  it('refuses a session in live mode and a session with no https url', async () => {
    const live = await setup({
      session: { url: 'https://billing.stripe.com/p/session/live_1', livemode: true },
    });
    expect(await live.portal({ uid: UID })).toEqual({ ok: false, code: 'live_mode_refused' });
    for (const url of [null, 'http://billing.stripe.com/p/session/x', 'not a url']) {
      const s = await setup({ session: { url, livemode: false } });
      expect(await s.portal({ uid: UID }), String(url)).toEqual({
        ok: false,
        code: 'upstream_error',
      });
    }
  });

  it('treats a session whose livemode is missing or not exactly false as live, and refuses it', async () => {
    for (const livemode of [undefined, null, 'false', 0, 'true', {}]) {
      const s = await setup({
        session: { url: 'https://billing.stripe.com/p/session/test_1', livemode },
      });
      expect(await s.portal({ uid: UID }), label(livemode)).toEqual({
        ok: false,
        code: 'live_mode_refused',
      });
      expect(s.logs).toEqual([{ code: 'live_mode_refused' }]);
    }
  });

  it('keeps answering when the logger throws, and logs only fixed codes', async () => {
    const s = await setup(
      {},
      {
        log: () => {
          throw new Error('logger down');
        },
      },
    );
    expect(await s.portal({ uid: UID })).toEqual({
      ok: true,
      url: 'https://billing.stripe.com/p/session/test_fake1',
    });
    const t = await setup();
    await t.portal({ uid: undefined });
    await t.portal({ uid: UID });
    expect(JSON.stringify(t.logs)).not.toContain(UID);
    expect(JSON.stringify(t.logs)).not.toContain(CUSTOMER);
    expect(JSON.stringify(t.logs)).not.toContain(BACK);
  });
});

describe('definePortalConfig', () => {
  it('refuses a config without the calls it needs, or with a bad allowlist or configuration id', async () => {
    const s = await setup();
    const ok = { stripe: s.client, store: s.store, returnUrls: [BACK] };
    expect(() => definePortalConfig(ok)).not.toThrow();
    expect(() => definePortalConfig({ ...ok, stripe: {} as never })).toThrow(
      'billingPortal.sessions.create',
    );
    expect(() => definePortalConfig({ ...ok, stripe: undefined as never })).toThrow(
      'billingPortal.sessions.create',
    );
    expect(() => definePortalConfig({ ...ok, store: {} as never })).toThrow(
      'store must provide get',
    );
    expect(() => definePortalConfig({ ...ok, returnUrls: [] })).toThrow('returnUrls');
    for (const bad of [
      ['http://app.example.test/'],
      ['https://user:pw@app.example.test/'],
      ['https://app.example.test/#x'],
      ['nope'],
      [42 as never],
    ]) {
      expect(() => definePortalConfig({ ...ok, returnUrls: bad }), String(bad)).toThrow(
        'returnUrls',
      );
    }
    expect(() =>
      definePortalConfig({ ...ok, returnUrls: ['http://localhost:3000/account'] }),
    ).not.toThrow();
    for (const bad of ['', 'price_x', 'bpc_', 'bpc_a b', 5]) {
      expect(() => definePortalConfig({ ...ok, configuration: bad as never }), String(bad)).toThrow(
        'configuration',
      );
    }
    expect(() => definePortalConfig({ ...ok, configuration: 'bpc_abc123' })).not.toThrow();
  });
});
