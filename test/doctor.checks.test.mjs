import { describe, expect, it } from 'vitest';
import { createMemoryEventStore, createWebhookHandler } from '../src/index.js';
import {
  NODE_MIN,
  checkApiKey,
  checkBuild,
  checkConfig,
  checkFirestoreHost,
  checkJava,
  checkNode,
  checkQuickstart,
  checkTools,
  checkWebhookSecret,
} from '../scripts/doctor.mjs';
import { startSmokeServer } from '../scripts/smoke-server.mjs';
import { join } from 'node:path';

// Fake values only. They are assembled from parts so no scanner mistakes them for real ones.
const SECRET = ['whsec', 'doctortest', 'abcdefghijklmnop'].join('_');
const KEY = ['sk', 'test', 'abcdefghijklmnopqrstuvwx'].join('_');
const LIVE = ['sk', 'live', 'abcdefghijklmnopqrstuvwx'].join('_');
const factory = { createWebhookHandler, createMemoryEventStore };
const everything = () => true;
const nothing = () => false;

describe('checkNode', () => {
  it('passes at the minimum and above, and says the version', () => {
    for (const v of [`v${String(NODE_MIN)}.0.0`, 'v22.4.1', 'v100.0.0']) {
      const r = checkNode(v);
      expect(r.ok, v).toBe(true);
      expect(r.text).toContain(v);
    }
  });
  it('fails below the minimum, with one next step', () => {
    for (const v of ['v19.9.9', 'v18.0.0', 'v8.0.0']) {
      const r = checkNode(v);
      expect(r.ok, v).toBe(false);
      expect(r.step).toMatch(/Install Node\.js 20 or later/);
    }
  });
  it('fails on a version it cannot read', () => {
    for (const v of ['', 'nonsense', undefined]) expect(checkNode(v).ok).toBe(false);
  });
});

describe('checkBuild and checkTools', () => {
  it('fail with the exact command when the build or the tools are missing', () => {
    const b = checkBuild('/p', nothing);
    expect(b.ok).toBe(false);
    expect(b.step).toBe('Run: npm run build');
    const t = checkTools('/p', nothing);
    expect(t.ok).toBe(false);
    expect(t.step).toBe('Run: npm ci');
  });
  it('pass when the files exist, and look at the right paths', () => {
    const seen = [];
    const spy = (p) => {
      seen.push(p);
      return true;
    };
    expect(checkBuild('/p', spy).ok).toBe(true);
    expect(checkTools('/p', spy).ok).toBe(true);
    expect(seen).toEqual([
      join('/p', 'dist', 'index.js'),
      join('/p', 'node_modules', '.bin', 'firebase'),
    ]);
  });
});

describe('checkJava', () => {
  it('passes with JAVA_HOME set and never prints the path value', () => {
    const r = checkJava({ JAVA_HOME: '/opt/private-folder-name' }, nothing);
    expect(r.ok).toBe(true);
    expect(r.text).not.toContain('private-folder-name');
  });
  it('passes with the Homebrew fallback and fails with neither', () => {
    expect(checkJava({}, everything).ok).toBe(true);
    const r = checkJava({}, nothing);
    expect(r.ok).toBe(false);
    expect(r.step).toMatch(/Set JAVA_HOME to a JDK 21 folder/);
  });
});

describe('checkApiKey', () => {
  it('fails when the variable is not set or empty, naming the variable only', () => {
    for (const env of [{}, { STRIPE_TEST_SECRET_KEY: '' }, { STRIPE_TEST_SECRET_KEY: '   ' }]) {
      const r = checkApiKey(env);
      expect(r.ok).toBe(false);
      expect(r.text).toContain('STRIPE_TEST_SECRET_KEY');
      expect(r.step).toMatch(/export STRIPE_TEST_SECRET_KEY/);
    }
  });
  it('refuses a live-mode key and any other shape, without printing a value', () => {
    const liveRestricted = ['rk', 'live', 'abcdefghijklmnopqrstuvwx'].join('_');
    const tooLong = `${KEY}${'x'.repeat(200)}`;
    for (const value of [
      LIVE,
      liveRestricted,
      tooLong,
      'not-a-key',
      'sk_test_',
      `${KEY} extra`,
      ` ${KEY}`,
    ]) {
      const r = checkApiKey({ STRIPE_TEST_SECRET_KEY: value });
      expect(r.ok, value).toBe(false);
      expect(`${r.text} ${r.step}`).not.toContain(value.trim());
    }
    expect(checkApiKey({ STRIPE_TEST_SECRET_KEY: LIVE }).text).toMatch(/live-mode/);
    expect(checkApiKey({ STRIPE_TEST_SECRET_KEY: LIVE }).step).toMatch(/test-mode key/);
  });
  it('passes a restricted test-mode key and says that the run needs its permissions', () => {
    const restricted = ['rk', 'test', 'abcdefghijklmnopqrstuvwx'].join('_');
    const r = checkApiKey({ STRIPE_TEST_SECRET_KEY: restricted });
    expect(r.ok).toBe(true);
    expect(r.text).toMatch(/restricted test-mode key; the run needs its permissions/);
    expect(r.text).not.toContain(restricted);
  });
  it('passes a test-mode secret key and says only the name', () => {
    const r = checkApiKey({ STRIPE_TEST_SECRET_KEY: KEY });
    expect(r.ok).toBe(true);
    expect(r.text).not.toContain(KEY);
  });
});

describe('checkWebhookSecret', () => {
  it('fails when neither variable is set', () => {
    const r = checkWebhookSecret({});
    expect(r.ok).toBe(false);
    expect(r.text).toMatch(/STRIPE_WEBHOOK_SECRET or SMOKE_WEBHOOK_SECRET/);
    expect(r.step).toMatch(/stripe listen --print-secret/);
  });
  it('fails on a value that is not a webhook signing secret and never shows it', () => {
    for (const value of ['abc', 'whsec_', 'whsec_short', ` ${SECRET}`, KEY]) {
      const r = checkWebhookSecret({ SMOKE_WEBHOOK_SECRET: value });
      expect(r.ok, value).toBe(false);
      expect(`${r.text} ${r.step}`).not.toContain(value.trim());
      expect(r.text).toContain('SMOKE_WEBHOOK_SECRET');
    }
  });
  it('passes with either variable and names the one it used', () => {
    expect(checkWebhookSecret({ STRIPE_WEBHOOK_SECRET: SECRET }).text).toContain(
      'STRIPE_WEBHOOK_SECRET',
    );
    const r = checkWebhookSecret({ SMOKE_WEBHOOK_SECRET: SECRET });
    expect(r.ok).toBe(true);
    expect(r.text).toContain('SMOKE_WEBHOOK_SECRET');
    expect(r.text).not.toContain(SECRET);
  });
});

describe('checkWebhookSecret: blank variables', () => {
  it('skips a blank variable and uses the next one', () => {
    const r = checkWebhookSecret({ STRIPE_WEBHOOK_SECRET: '', SMOKE_WEBHOOK_SECRET: SECRET });
    expect(r.ok).toBe(true);
    expect(r.text).toContain('SMOKE_WEBHOOK_SECRET');
    expect(
      checkWebhookSecret({ STRIPE_WEBHOOK_SECRET: '   ', SMOKE_WEBHOOK_SECRET: SECRET }).ok,
    ).toBe(true);
  });
});

describe('checkFirestoreHost', () => {
  it('passes when no emulator host is set (the emulator script starts its own)', async () => {
    const r = await checkFirestoreHost({}, () => Promise.reject(new Error('never called')));
    expect(r.ok).toBe(true);
  });
  it('fails on a malformed host and never calls the network', async () => {
    let calls = 0;
    for (const value of [
      'nope',
      'host:',
      ':8080',
      'a b:80',
      'host:99999',
      'http://127.0.0.1:8080',
    ]) {
      const r = await checkFirestoreHost({ FIRESTORE_EMULATOR_HOST: value }, () => {
        calls += 1;
        return Promise.resolve(true);
      });
      expect(r.ok, value).toBe(false);
      expect(r.step).toMatch(/host:port/);
    }
    expect(calls).toBe(0);
  });
  it('accepts port 65535 and refuses 65536 and 0', async () => {
    const up = () => Promise.resolve(true);
    expect((await checkFirestoreHost({ FIRESTORE_EMULATOR_HOST: 'localhost:65535' }, up)).ok).toBe(
      true,
    );
    expect((await checkFirestoreHost({ FIRESTORE_EMULATOR_HOST: 'localhost:65536' }, up)).ok).toBe(
      false,
    );
    expect((await checkFirestoreHost({ FIRESTORE_EMULATOR_HOST: 'localhost:0' }, up)).ok).toBe(
      false,
    );
    expect((await checkFirestoreHost({ FIRESTORE_EMULATOR_HOST: 'localhost:1' }, up)).ok).toBe(
      true,
    );
  });
  it('checks that the emulator answers, once, with the host and port it was given', async () => {
    const seen = [];
    const ok = await checkFirestoreHost({ FIRESTORE_EMULATOR_HOST: '127.0.0.1:8187' }, (h, p) => {
      seen.push([h, p]);
      return Promise.resolve(true);
    });
    expect(ok.ok).toBe(true);
    expect(seen).toEqual([['127.0.0.1', 8187]]);
    const down = await checkFirestoreHost({ FIRESTORE_EMULATOR_HOST: '127.0.0.1:8187' }, () =>
      Promise.resolve(false),
    );
    expect(down.ok).toBe(false);
    expect(down.step).toMatch(/Start the Firestore emulator/);
    const broken = await checkFirestoreHost({ FIRESTORE_EMULATOR_HOST: '127.0.0.1:8187' }, () =>
      Promise.reject(new Error('boom')),
    );
    expect(broken.ok).toBe(false);
  });
});

describe('checkConfig', () => {
  const files = (map) => (p) => {
    const key = Object.keys(map).find((k) => p.endsWith(k));
    if (key === undefined) throw new Error('missing');
    return map[key];
  };
  const goodFirebase = JSON.stringify({
    emulators: { firestore: { host: '127.0.0.1', port: 8187 } },
  });
  const goodPackage = JSON.stringify({ name: 'x', engines: { node: '>=20' } });
  it('passes with a readable firebase.json that names a Firestore emulator port', () => {
    expect(
      checkConfig('/p', files({ 'firebase.json': goodFirebase, 'package.json': goodPackage })).ok,
    ).toBe(true);
  });
  it('fails with a clear step for each broken file', () => {
    const missing = checkConfig('/p', files({ 'package.json': goodPackage }));
    expect(missing.ok).toBe(false);
    expect(missing.step).toMatch(/firebase\.json/);
    const notJson = checkConfig(
      '/p',
      files({ 'firebase.json': '{oops', 'package.json': goodPackage }),
    );
    expect(notJson.ok).toBe(false);
    expect(notJson.step).toMatch(/valid JSON/);
    for (const bad of [
      '{}',
      JSON.stringify({ emulators: {} }),
      JSON.stringify({ emulators: { firestore: { port: 'eight' } } }),
      JSON.stringify({ emulators: { firestore: { port: 0 } } }),
      JSON.stringify({ emulators: { firestore: { port: 70000 } } }),
      '[]',
      'null',
    ]) {
      const r = checkConfig('/p', files({ 'firebase.json': bad, 'package.json': goodPackage }));
      expect(r.ok, bad).toBe(false);
      expect(r.step).toMatch(/emulators\.firestore\.port/);
    }
    const noPkg = checkConfig('/p', files({ 'firebase.json': goodFirebase }));
    expect(noPkg.ok).toBe(false);
    expect(noPkg.step).toMatch(/package\.json/);
  });
});

describe('checkQuickstart', () => {
  it('starts the webhook server with a secret made here, sends a signed test event and a bad one, and stops', async () => {
    const r = await checkQuickstart({ factory });
    expect(r.ok).toBe(true);
    expect(r.text).toMatch(/200 applied/);
    expect(r.text).toMatch(/400/);
  });
  it('fails with a next step when the handler does not answer as expected', async () => {
    const wrong = {
      createMemoryEventStore,
      createWebhookHandler: () => () => Promise.resolve({ status: 500, body: { error: 'boom' } }),
    };
    const r = await checkQuickstart({ factory: wrong });
    expect(r.ok).toBe(false);
    expect(r.step).toMatch(/npm run build/);
  });
  it('fails when the package cannot be loaded', async () => {
    const r = await checkQuickstart({ load: () => Promise.reject(new Error('no build')) });
    expect(r.ok).toBe(false);
    expect(r.step).toBe('Run: npm run build');
  });
  it('stops the server it started, on success and on failure', async () => {
    let closed = 0;
    const start = (options) => {
      const real = startSmokeServer(options);
      return real.then((r) => ({
        ...r,
        close: () => {
          closed += 1;
          return r.close();
        },
      }));
    };
    expect((await checkQuickstart({ factory, start })).ok).toBe(true);
    expect(closed).toBe(1);
    const brokenSend = async () => ({
      port: 1,
      summary: () => ({ byCode: {} }),
      close: () => {
        closed += 1;
        return Promise.resolve();
      },
    });
    expect((await checkQuickstart({ factory, start: brokenSend })).ok).toBe(false);
    expect(closed).toBe(2);
  });
  it('uses a signing secret made for the check, not the one in the environment', async () => {
    const seen = [];
    const old = process.env['SMOKE_WEBHOOK_SECRET'];
    process.env['SMOKE_WEBHOOK_SECRET'] = SECRET;
    try {
      const start = (options) => {
        seen.push(options.secret);
        return startSmokeServer(options);
      };
      await checkQuickstart({ factory, start });
      await checkQuickstart({ factory, start });
    } finally {
      if (old === undefined) delete process.env['SMOKE_WEBHOOK_SECRET'];
      else process.env['SMOKE_WEBHOOK_SECRET'] = old;
    }
    expect(seen).toHaveLength(2);
    for (const v of seen) expect(v).toMatch(/^whsec_[0-9a-f]{32}$/);
    expect(seen[0]).not.toBe(seen[1]);
    expect(seen).not.toContain(SECRET);
  });
  it('never uses or prints the secret of the environment', async () => {
    const lines = [];
    const r = await checkQuickstart({ factory, out: (l) => lines.push(l) });
    expect(r.ok).toBe(true);
    expect(lines.join('\n')).not.toMatch(/whsec_/);
  });
});
