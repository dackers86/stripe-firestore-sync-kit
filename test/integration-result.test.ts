import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TestModule } from 'vitest/node';
import { afterAll, describe, expect, it } from 'vitest';
import { finishResult, removeResult, safeName } from '../scripts/integration-result.mjs';
import QuietReporter from './integration/quiet-reporter.js';

const dir = mkdtempSync(join(tmpdir(), 'integration-result-'));
afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

// made up, and split so that no scanner takes them for real ones
const PRIVATE = [
  'sk_' + 'test_51MadeUpMadeUp',
  'wh' + 'sec_MadeUpMadeUp1',
  'cus_' + 'MadeUp12345678',
  'evt_' + '1MadeUp2345678',
  'pi_MadeUp123456_secret_' + 'MadeUp',
  'someone@example.com',
];

const failing = {
  name: 'Error',
  message: PRIVATE.join(' '),
  stack: PRIVATE.join('\n'),
  actual: { object: 'event' },
};

const fakeModule = (states: readonly (readonly [string, string])[]) =>
  ({
    relativeModuleId: 'test/integration/made-up.test.ts',
    state: () => (states.some(([, s]) => s === 'failed') ? 'failed' : 'passed'),
    errors: () => [failing],
    children: {
      allSuites: () => [],
      allTests: () =>
        states.map(([fullName, state]) => ({
          fullName,
          result: () => ({ state, errors: state === 'failed' ? [failing] : [] }),
        })),
    },
  }) as unknown as TestModule;

const commit = 'a'.repeat(40);
const date = '2000-01-01T00:00:00.000Z';

function report(name: string, states: readonly (readonly [string, string])[], exitCode: number) {
  const path = join(dir, name);
  process.env['KIT_IT_SUMMARY'] = path;
  new QuietReporter(() => undefined).onTestRunEnd([fakeModule(states)], []);
  finishResult(path, { exitCode, commit, date });
  return readFileSync(path, 'utf8');
}

describe('the result file of an integration run', () => {
  it('holds names, results, counts, the commit and the date, and nothing from an error or a private-looking name', () => {
    const text = report(
      'failed.json',
      [
        ['creates a checkout session', 'passed'],
        [`finds ${PRIVATE[2] ?? ''}`, 'failed'],
        ...PRIVATE.map((value) => [`reads ${value}`, 'skipped'] as const),
      ],
      1,
    );
    for (const value of [...PRIVATE, 'MadeUp', 'object', 'Error']) {
      expect(text).not.toContain(value);
    }
    const result = JSON.parse(text) as { files: { tests: unknown[] }[] };
    expect(Object.keys(result)).toEqual(['result', 'commit', 'date', 'counts', 'files']);
    expect(result).toMatchObject({
      result: 'failed',
      commit,
      date,
      counts: {
        files: { passed: 0, failed: 1, skipped: 0 },
        tests: { passed: 1, failed: 1, skipped: PRIVATE.length },
      },
    });
    expect(result.files[0]?.tests[0]).toEqual({
      name: 'creates a checkout session',
      result: 'passed',
    });
  });

  it('says passed only when the tests passed and the whole run exited with 0', () => {
    const states = [['a flow', 'passed']] as const;
    expect(JSON.parse(report('ok.json', states, 0))).toMatchObject({ result: 'passed' });
    // the clean-up after the last file failed
    expect(JSON.parse(report('late.json', states, 1))).toMatchObject({ result: 'failed' });
  });

  it('records a run that ended without a report as failed, and drops the file of an earlier run', () => {
    const path = join(dir, 'none.json');
    writeFileSync(path, 'left over');
    removeResult(path);
    finishResult(path, { exitCode: 0, commit: 'not a commit', date });
    expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual({
      result: 'failed',
      commit: 'unknown',
      date,
      counts: null,
      files: [],
    });
  });

  it('keeps ordinary names, also with Stripe event types in them', () => {
    for (const name of [
      'handles customer.subscription.updated',
      'keeps payment_intent.succeeded and subscription_schedule events',
      'test/integration/portal.test.ts',
    ]) {
      expect(safeName(name)).toBe(name);
    }
  });
});
