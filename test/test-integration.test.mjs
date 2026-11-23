import { describe, expect, it } from 'vitest';
import {
  checkPrerequisites,
  emulatorEnv,
  withRunId,
  withoutKey,
} from '../scripts/test-integration.mjs';

const GOOD_KEY = 'sk_test_' + 'a'.repeat(24);
const ok = { env: { STRIPE_TEST_SECRET_KEY: GOOD_KEY }, stripeCli: true, java: true };

describe('checkPrerequisites', () => {
  it('runs when the key, the Stripe CLI and Java are all there', () => {
    expect(checkPrerequisites(ok)).toEqual({ run: true });
  });

  it('skips with one plain line per missing prerequisite, and never fails the run', () => {
    const out = checkPrerequisites({ env: {}, stripeCli: false, java: false });
    expect(out.run).toBe(false);
    expect(out.exitCode).toBe(0);
    expect(out.messages).toHaveLength(3);
    expect(out.messages.join('\n')).toMatch(/STRIPE_TEST_SECRET_KEY/);
    expect(out.messages.join('\n')).toMatch(/Stripe CLI/);
    expect(out.messages.join('\n')).toMatch(/Java/);
  });

  it('refuses a live key, a restricted key and anything else, with exit code 2 and without the value', () => {
    for (const value of ['sk_live_' + 'b'.repeat(24), 'rk_test_' + 'c'.repeat(24), 'nonsense']) {
      const out = checkPrerequisites({ ...ok, env: { STRIPE_TEST_SECRET_KEY: value } });
      expect(out.run).toBe(false);
      expect(out.exitCode).toBe(2);
      expect(JSON.stringify(out)).not.toContain(value);
    }
  });

  it('refuses a bad key even when other prerequisites are missing', () => {
    const out = checkPrerequisites({
      env: { STRIPE_TEST_SECRET_KEY: 'sk_live_' + 'd'.repeat(24) },
      stripeCli: false,
      java: false,
    });
    expect(out.exitCode).toBe(2);
  });
});

describe('withRunId', () => {
  it('adds a six-character hex run id, a new one each time, and keeps the rest of the environment', () => {
    const env = { PATH: '/usr/bin' };
    const a = withRunId(env);
    expect(a.KIT_IT_RUN_ID).toMatch(/^[a-f0-9]{6}$/);
    expect(a.PATH).toBe('/usr/bin');
    expect(withRunId(env).KIT_IT_RUN_ID).not.toBe(a.KIT_IT_RUN_ID);
    expect(env).toEqual({ PATH: '/usr/bin' });
    expect(withRunId(env, 'abc123').KIT_IT_RUN_ID).toBe('abc123');
  });
});

describe('withoutKey', () => {
  it('drops the Stripe key and keeps everything else, without changing the original', () => {
    const env = { STRIPE_TEST_SECRET_KEY: GOOD_KEY, PATH: '/usr/bin', JAVA_HOME: '/jdk' };
    expect(withoutKey(env)).toEqual({ PATH: '/usr/bin', JAVA_HOME: '/jdk' });
    const other = { STRIPE_API_KEY: GOOD_KEY, STRIPE_CLI_TELEMETRY_OPTOUT: '1', PATH: '/usr/bin' };
    expect(withoutKey(other)).toEqual({ PATH: '/usr/bin' }); // any name that starts with STRIPE_ goes
    expect(env.STRIPE_TEST_SECRET_KEY).toBe(GOOD_KEY);
  });
});

describe('emulatorEnv', () => {
  it('gives the emulators the run id, so the functions fixture can scope what it writes, and never the Stripe key', () => {
    const env = { STRIPE_TEST_SECRET_KEY: GOOD_KEY, PATH: '/usr/bin' };
    expect(emulatorEnv(env, 'abc123')).toEqual({ PATH: '/usr/bin', KIT_IT_RUN_ID: 'abc123' });
    const more = {
      ...env,
      STRIPE_API_KEY: GOOD_KEY,
      STRIPE_WEBHOOK_SECRET: 'x',
      KIT_IT_RUN_ID: 'ffffff',
    };
    expect(emulatorEnv(more, 'a1b2c3')).toEqual({ PATH: '/usr/bin', KIT_IT_RUN_ID: 'a1b2c3' });
    expect(env.STRIPE_TEST_SECRET_KEY).toBe(GOOD_KEY);
  });
});
