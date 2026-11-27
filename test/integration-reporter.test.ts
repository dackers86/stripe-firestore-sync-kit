import type { TestModule } from 'vitest/node';
import { describe, expect, it, vi } from 'vitest';
import QuietReporter, { describeError } from './integration/quiet-reporter.js';

const EVENT = '{\n  "id": "evt_madeup_1",\n  "object": "event",\n  "data": "madeup-body"\n}';

const failure = (over: object = {}) => ({
  name: 'AssertionError',
  message: `expected ${EVENT} to equal {}`,
  diff: EVENT,
  actual: EVENT,
  stacks: [{ file: '/somewhere/kit/test/integration/payment.test.ts', line: 7 }],
  ...over,
});

/** A module with one test per state, as the runner reports it. */
function module(state: 'passed' | 'failed', errors: object[], hookErrors: object[] = []) {
  const test = {
    fullName: 'a flow writes its document',
    result: () => ({ state, errors }),
  };
  return {
    relativeModuleId: 'test/integration/payment.test.ts',
    state: () => state,
    errors: () => hookErrors,
    children: { allTests: () => [test], allSuites: () => [] },
  } as unknown as TestModule;
}

function output(modules: TestModule[], unhandled: object[] = []): string {
  const lines: string[] = [];
  const reporter = new QuietReporter((line: string) => lines.push(line));
  for (const m of modules) reporter.onTestModuleEnd(m);
  reporter.onTestRunEnd(modules, unhandled as never);
  return lines.join('\n');
}

describe('the output of the integration tests', () => {
  it('works when Vitest makes the reporter with its options object', () => {
    const written = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    try {
      new QuietReporter({}).onTestRunEnd([], []);
      expect(written).toHaveBeenCalled();
    } finally {
      written.mockRestore();
    }
  });

  it('writes no line of a value: not from a failed test, a failed hook or an unhandled error', () => {
    const text = output([module('failed', [failure()], [failure({ name: 'Error' })])], [failure()]);
    for (const part of ['evt_madeup', 'madeup-body', '"object"', 'expected'])
      expect(text, part).not.toContain(part);
    expect(text).toContain('× test/integration/payment.test.ts > a flow writes its document');
    expect(text).toContain(
      'AssertionError [message not shown] at test/integration/payment.test.ts:7',
    );
    expect(text).toContain('Test Files  1 failed (1)');
    expect(text).toContain('Tests  1 failed (1)');
  });

  it('shows the harness’s own messages and a plain error code, and nothing that only starts like them', () => {
    expect(
      describeError({ name: 'Error', message: 'timed out waiting for the payment document' }),
    ).toBe('Error timed out waiting for the payment document');
    expect(
      describeError({ name: 'Error', code: 'resource_missing', message: 'No such thing' }),
    ).toBe('Error (resource_missing) [message not shown]');
    for (const message of [`timed out waiting for ${EVENT}`, 'timed out waiting for x\n"object"'])
      expect(describeError({ name: 'Error', message })).toBe('Error [message not shown]');
    expect(describeError({ name: EVENT, code: EVENT })).toBe('Error [message not shown]');
  });

  it('counts passed files and tests', () => {
    expect(output([module('passed', [])])).toContain('Tests  1 passed (1)');
  });
});
