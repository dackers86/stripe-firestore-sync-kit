import { describe, expect, it } from 'vitest';
import {
  checkPrerequisites,
  cleanup,
  emulatorEnv,
  runNotices,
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

  it('takes a restricted test-mode key', () => {
    const out = checkPrerequisites({
      ...ok,
      env: { STRIPE_TEST_SECRET_KEY: 'rk_test_' + 'c'.repeat(24) },
    });
    expect(out.run).toBe(true);
  });

  it('refuses a live key, a live restricted key and anything else, with exit code 2 and without the value', () => {
    for (const value of ['sk_live_' + 'b'.repeat(24), 'rk_live_' + 'c'.repeat(24), 'nonsense']) {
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

describe('the clean-up command', () => {
  const state = (pending, running = [], unreadable = []) => ({ pending, running, unreadable });
  const call = async (env, states, code = 0) => {
    const said = [];
    const ran = [];
    const exit = await cleanup('/kit', env, {
      tidy: () => states.shift(),
      run: (...args) => {
        ran.push(args);
        return Promise.resolve(code);
      },
      say: (line) => said.push(line),
    });
    return { exit, said: said.join('\n'), ran };
  };

  it('starts nothing when no ended run has anything left, and names a running one', async () => {
    const out = await call(ok.env, [state([], [{ id: 'cccccc', pids: [7] }])]);
    expect(out).toMatchObject({ exit: 0, ran: [] });
    expect(out.said).toMatch(/run cccccc still has processes \(7;.*left alone/);
  });

  it('refuses without a test key, before anything starts, and never prints a value', async () => {
    for (const key of [undefined, 'sk_live_' + 'b'.repeat(24)]) {
      const out = await call({ STRIPE_TEST_SECRET_KEY: key }, [state(['aaaaaa'])]);
      expect(out).toMatchObject({ exit: 2, ran: [] });
      expect(out.said).not.toContain('sk_live_b');
    }
  });

  it('runs with the output rules and succeeds only when nothing stays pending', async () => {
    const out = await call(ok.env, [state(['aaaaaa']), state([])]);
    expect(out.exit).toBe(0);
    const [, args, options] = out.ran[0];
    expect(args).toEqual(['run', '--config', 'vitest.cleanup.config.ts']);
    expect(options.env.KIT_IT_FILTERED).toBe('1');
    const kept = await call(ok.env, [state(['aaaaaa']), state(['aaaaaa'])]);
    expect(kept.exit).toBe(1);
    expect(kept.said).toContain('test:integration:cleanup');
  });

  it('names a record it cannot read, which is kept', async () => {
    const out = await call(ok.env, [state([], [], ['dddddd'])]);
    expect(out.said).toMatch(/dddddd.*cannot be read.*kept/);
  });

  it('says nothing when there is nothing to say', () => {
    expect(runNotices(state([]))).toEqual([]);
  });
});
