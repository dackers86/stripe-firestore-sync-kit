import { afterEach, describe, expect, it, vi } from 'vitest';

afterEach(() => {
  for (const module of [
    'firebase-admin/app',
    'firebase-admin/firestore',
    'firebase-functions/logger',
    'firebase-functions/v2/https',
    '../../src/kit/webhook.js',
    '../../src/kit/checkout.js',
    '../../src/kit/portal.js',
  ]) {
    vi.doUnmock(module);
  }
  vi.resetModules();
});

interface Options {
  secrets: { name: string }[];
  maxInstances: { name: string };
}

interface Deps {
  database: () => unknown;
  log: (entry: unknown) => void;
}

describe('the entry of the kit', () => {
  it('hands a request on, starts the app once and only when the database is asked for, and logs entries', async () => {
    const apps: { name: string }[] = [];
    const initializeApp = vi.fn(() => apps.push({ name: '[DEFAULT]' }));
    const info = vi.fn();
    const warn = vi.fn();
    const error = vi.fn();
    const db = {};
    const answerWebhook = vi.fn<(request: unknown, response: unknown, deps: Deps) => unknown>();
    vi.resetModules();
    vi.doMock('firebase-admin/app', () => ({ getApps: () => apps, initializeApp }));
    vi.doMock('firebase-admin/firestore', () => ({ getFirestore: () => db }));
    vi.doMock('firebase-functions/logger', () => ({ info, warn, error }));
    vi.doMock('firebase-functions/v2/https', () => ({
      onRequest: (options: unknown, handler: unknown) =>
        Object.assign(handler as object, { options }),
      onCall: (options: unknown, handler: unknown) => Object.assign(handler as object, { options }),
    }));
    const answerCheckout = vi.fn<(request: unknown, deps: Deps) => unknown>();
    vi.doMock('../../src/kit/checkout.js', () => ({ answerCheckout }));
    const answerPortal = vi.fn<(request: unknown, deps: Deps) => unknown>();
    vi.doMock('../../src/kit/portal.js', () => ({ answerPortal }));
    vi.doMock('../../src/kit/webhook.js', () => ({ answerWebhook }));
    const entry = await import('../../src/kit/index.js');
    const handler = entry.stripeWebhook as unknown as (request: object, response: object) => void;
    const request = {};
    const response = {};
    expect(entry.stripeWebhook).not.toHaveProperty('options.maxInstances');
    handler(request, response);
    expect(answerWebhook).toHaveBeenCalledWith(request, response, expect.anything());
    expect(initializeApp).not.toHaveBeenCalled();
    const deps = answerWebhook.mock.calls[0]?.[2] as Deps;
    expect(deps.database()).toBe(db);
    expect(deps.database()).toBe(db);
    expect(initializeApp).toHaveBeenCalledTimes(1);
    deps.log({ code: 'misconfigured' });
    expect(error).toHaveBeenCalledWith({ code: 'misconfigured' });
    deps.log({ code: 'no_match' });
    expect(warn).toHaveBeenCalledWith({ code: 'no_match' });
    deps.log({ code: 'applied' });
    expect(info).toHaveBeenCalledWith({ code: 'applied' });
    expect(info).not.toHaveBeenCalledWith({ code: 'misconfigured' });
    const callable = entry.createCheckoutSession as unknown as ((request: object) => void) & {
      options: Options;
    };
    expect(callable.options.maxInstances.name).toBe('CALLABLE_MAX_INSTANCES');
    expect(callable.options).not.toHaveProperty('enforceAppCheck');
    expect(callable.options.secrets.map((secret) => secret.name)).toEqual(['STRIPE_API_KEY']);
    callable(request);
    const checkoutDeps = answerCheckout.mock.calls[0]?.[1] as Deps;
    expect(checkoutDeps.database()).toBe(db);
    checkoutDeps.log({ code: 'session_created' });
    expect(info).toHaveBeenCalledWith({ code: 'session_created' });
    const portal = entry.createPortalSession as unknown as ((request: object) => void) & {
      options: Options;
    };
    expect(portal.options.maxInstances.name).toBe('CALLABLE_MAX_INSTANCES');
    expect(portal.options.secrets.map((secret) => secret.name)).toEqual(['STRIPE_API_KEY']);
    portal(request);
    const portalDeps = answerPortal.mock.calls[0]?.[1] as Deps;
    expect(portalDeps.database()).toBe(db);
    portalDeps.log({ code: 'no_customer' });
    expect(info).toHaveBeenCalledWith({ code: 'no_customer' });
  });
});

describe('the default app of the kit', () => {
  it('is started although firebase-functions already started an app of its own to check a caller', async () => {
    const apps: { name: string }[] = [{ name: '__FIREBASE_FUNCTIONS_SDK__' }];
    const initializeApp = vi.fn(() => apps.push({ name: '[DEFAULT]' }));
    const db = {};
    const answerPortal = vi.fn<(request: unknown, deps: Deps) => unknown>();
    vi.resetModules();
    vi.doMock('firebase-admin/app', () => ({ getApps: () => apps, initializeApp }));
    vi.doMock('firebase-admin/firestore', () => ({ getFirestore: () => db }));
    vi.doMock('firebase-functions/v2/https', () => ({
      onRequest: (options: unknown, handler: unknown) =>
        Object.assign(handler as object, { options }),
      onCall: (options: unknown, handler: unknown) => Object.assign(handler as object, { options }),
    }));
    vi.doMock('../../src/kit/portal.js', () => ({ answerPortal }));
    const entry = await import('../../src/kit/index.js');
    (entry.createPortalSession as unknown as (request: object) => void)({});
    const deps = answerPortal.mock.calls[0]?.[1] as Deps;
    expect(deps.database()).toBe(db);
    expect(deps.database()).toBe(db);
    expect(initializeApp).toHaveBeenCalledTimes(1);
    expect(initializeApp).toHaveBeenCalledWith();
    expect(apps.map((app) => app.name)).toEqual(['__FIREBASE_FUNCTIONS_SDK__', '[DEFAULT]']);
  });
});

describe('what a deployment of the kit is told', () => {
  it('caps the instances of both callable functions with the setting, and not those of the webhook', async () => {
    vi.resetModules();
    const entry = await import('../../src/kit/index.js');
    const cap = (fn: unknown) =>
      String((fn as { __endpoint: { maxInstances?: unknown } }).__endpoint.maxInstances);
    expect(cap(entry.createCheckoutSession)).toBe('params.CALLABLE_MAX_INSTANCES');
    expect(cap(entry.createPortalSession)).toBe('params.CALLABLE_MAX_INSTANCES');
    expect(cap(entry.stripeWebhook)).not.toContain('CALLABLE_MAX_INSTANCES');
  });

  it.each([
    [undefined, undefined],
    ['', undefined],
    ['0', undefined],
    ['1000', undefined],
    ['many', undefined],
    ['2.5', undefined],
    ['7', 7],
    [' 25 ', 25],
    ['999', 999],
  ])('reads WEBHOOK_MAX_INSTANCES=%j as a cap of %j on the webhook only', async (value, cap) => {
    vi.resetModules();
    if (value === undefined) vi.stubEnv('WEBHOOK_MAX_INSTANCES', undefined as unknown as string);
    else vi.stubEnv('WEBHOOK_MAX_INSTANCES', value);
    const entry = await import('../../src/kit/index.js');
    const endpoint = (fn: unknown) =>
      (fn as { __endpoint: { maxInstances?: unknown } }).__endpoint.maxInstances;
    // Without a cap the manifest holds firebase-functions' own "not set" marker, never a number.
    if (cap === undefined) expect(typeof endpoint(entry.stripeWebhook)).not.toBe('number');
    else expect(endpoint(entry.stripeWebhook)).toBe(cap);
    expect(String(endpoint(entry.createCheckoutSession))).toBe('params.CALLABLE_MAX_INSTANCES');
    vi.unstubAllEnvs();
  });

  it.each([undefined, '', 'off', 'yes', 'true', '1', 'ON please'])(
    'adds no confirm function when ENABLE_CONFIRM_CHECKOUT is %j',
    async (value) => {
      vi.resetModules();
      if (value === undefined)
        vi.stubEnv('ENABLE_CONFIRM_CHECKOUT', undefined as unknown as string);
      else vi.stubEnv('ENABLE_CONFIRM_CHECKOUT', value);
      const entry = await import('../../src/kit/index.js');
      expect(entry.confirmCheckoutSession).toBeUndefined();
      // The three functions of every install are the same as before.
      const deployed = Object.entries(entry)
        .filter(([, fn]) => (fn as { __endpoint?: unknown } | undefined)?.__endpoint !== undefined)
        .map(([name]) => name)
        .sort();
      expect(deployed).toEqual(['createCheckoutSession', 'createPortalSession', 'stripeWebhook']);
      vi.unstubAllEnvs();
    },
  );

  it.each(['on', ' ON '])(
    'adds the confirm function, with the API key and the erasure key and no signing secret, when ENABLE_CONFIRM_CHECKOUT is %j',
    async (value) => {
      vi.resetModules();
      vi.stubEnv('ENABLE_CONFIRM_CHECKOUT', value);
      const entry = await import('../../src/kit/index.js');
      const endpoint = entry.confirmCheckoutSession as unknown as {
        __endpoint: { secretEnvironmentVariables?: { key: string }[]; maxInstances?: unknown };
      };
      expect(
        endpoint.__endpoint.secretEnvironmentVariables?.map((secret) => secret.key).sort(),
      ).toEqual(['ERASED_MARK_KEY', 'STRIPE_API_KEY']);
      expect(String(endpoint.__endpoint.maxInstances)).toBe('params.CALLABLE_MAX_INSTANCES');
      vi.unstubAllEnvs();
    },
  );

  it.each([undefined, '', 'off', 'yes', 'true', '1', 'ON please'])(
    'adds no scheduled backfill, and so no Cloud Scheduler job, when ENABLE_SCHEDULED_BACKFILL is %j',
    async (value) => {
      vi.resetModules();
      if (value === undefined)
        vi.stubEnv('ENABLE_SCHEDULED_BACKFILL', undefined as unknown as string);
      else vi.stubEnv('ENABLE_SCHEDULED_BACKFILL', value);
      const entry = await import('../../src/kit/index.js');
      expect(entry.recoverMissedEvents).toBeUndefined();
      const deployed = Object.entries(entry)
        .filter(([, fn]) => (fn as { __endpoint?: unknown } | undefined)?.__endpoint !== undefined)
        .map(([name]) => name)
        .sort();
      expect(deployed).toEqual(['createCheckoutSession', 'createPortalSession', 'stripeWebhook']);
      vi.unstubAllEnvs();
    },
  );

  it.each(['on', ' ON '])(
    'adds the scheduled backfill, every six hours on one instance with the webhook secrets, when ENABLE_SCHEDULED_BACKFILL is %j',
    async (value) => {
      vi.resetModules();
      vi.stubEnv('ENABLE_SCHEDULED_BACKFILL', value);
      const entry = await import('../../src/kit/index.js');
      const endpoint = entry.recoverMissedEvents as unknown as {
        __endpoint: {
          scheduleTrigger?: { schedule?: string };
          secretEnvironmentVariables?: { key: string }[];
          maxInstances?: unknown;
        };
      };
      expect(endpoint.__endpoint.scheduleTrigger?.schedule).toBe('every 6 hours');
      expect(endpoint.__endpoint.maxInstances).toBe(1);
      expect(
        endpoint.__endpoint.secretEnvironmentVariables?.map((secret) => secret.key).sort(),
      ).toEqual(['ERASED_MARK_KEY', 'STRIPE_API_KEY', 'STRIPE_WEBHOOK_SECRET']);
      vi.unstubAllEnvs();
    },
  );
});
