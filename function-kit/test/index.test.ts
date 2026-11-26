import { afterEach, describe, expect, it, vi } from 'vitest';

afterEach(() => {
  for (const module of [
    'firebase-admin/app',
    'firebase-admin/firestore',
    'firebase-functions/logger',
    'firebase-functions/v2/https',
    '../src/webhook.js',
  ]) {
    vi.doUnmock(module);
  }
  vi.resetModules();
});

interface Deps {
  database: () => unknown;
  log: (entry: unknown) => void;
}

describe('the entry of the kit', () => {
  it('hands a request on, starts the app once and only when the database is asked for, and logs entries', async () => {
    const apps: unknown[] = [];
    const initializeApp = vi.fn(() => apps.push({}));
    const info = vi.fn();
    const db = {};
    const answerWebhook = vi.fn<(request: unknown, response: unknown, deps: Deps) => unknown>();
    vi.resetModules();
    vi.doMock('firebase-admin/app', () => ({ getApps: () => apps, initializeApp }));
    vi.doMock('firebase-admin/firestore', () => ({ getFirestore: () => db }));
    vi.doMock('firebase-functions/logger', () => ({ info }));
    vi.doMock('firebase-functions/v2/https', () => ({
      onRequest: (_options: unknown, handler: unknown) => handler,
    }));
    vi.doMock('../src/webhook.js', () => ({ answerWebhook }));
    const entry = await import('../src/index.js');
    const handler = entry.stripeWebhook as unknown as (request: object, response: object) => void;
    const request = {};
    const response = {};
    handler(request, response);
    expect(answerWebhook).toHaveBeenCalledWith(request, response, expect.anything());
    expect(initializeApp).not.toHaveBeenCalled();
    const deps = answerWebhook.mock.calls[0]?.[2] as Deps;
    expect(deps.database()).toBe(db);
    expect(deps.database()).toBe(db);
    expect(initializeApp).toHaveBeenCalledTimes(1);
    deps.log({ code: 'misconfigured' });
    expect(info).toHaveBeenCalledWith({ code: 'misconfigured' });
  });
});
