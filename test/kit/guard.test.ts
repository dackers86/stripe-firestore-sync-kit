// The two settings of the callable functions: App Check enforcement (off by default) and the cap on running instances.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { admit } from '../../src/kit/callable.js';

afterEach(() => {
  vi.unstubAllEnvs();
});

const user = { uid: 'user_test_1' };
const app = { appId: 'made-up' };

function refusal(request: Parameters<typeof admit>[0]) {
  const logs: unknown[] = [];
  try {
    admit(request, (entry) => logs.push(entry));
  } catch (error) {
    const { code, message, details } = error as {
      code: string;
      message: string;
      details?: unknown;
    };
    return { answer: [code, message, details], logs };
  }
  return { answer: 'admitted', logs };
}

function stub(appCheck: string | undefined, instances?: string) {
  vi.stubEnv('ENFORCE_APP_CHECK', appCheck);
  vi.stubEnv('CALLABLE_MAX_INSTANCES', instances);
}

describe('who a callable function lets in', () => {
  it.each([undefined, '', 'off'])('does not ask for App Check when it is %j', (value) => {
    stub(value);
    expect(admit({ data: null, auth: user }, () => undefined)).toBe('user_test_1');
  });

  it('with App Check on, refuses a call without a verified App Check token and logs a code only', () => {
    stub('on');
    expect(refusal({ data: null, auth: user })).toEqual({
      answer: ['unauthenticated', 'unauthenticated', undefined],
      logs: [{ code: 'app_check_refused' }],
    });
  });

  it('with App Check on, lets a call with a verified token in', () => {
    stub('on');
    expect(admit({ data: null, auth: user, app }, () => undefined)).toBe('user_test_1');
  });

  it('refuses a caller who is not signed in first, whatever the settings are', () => {
    stub('MARKER9f2c', 'MARKER9f2c');
    expect(refusal({ data: null, app })).toEqual({
      answer: ['unauthenticated', 'unauthenticated', undefined],
      logs: [],
    });
  });

  it.each(['On', 'ON', 'true', 'false', 'yes', '1', ' on', 'enforce'])(
    'refuses everything when App Check is set to %j, and names the setting in the log only',
    (value) => {
      stub(value);
      expect(refusal({ data: null, auth: user, app })).toEqual({
        answer: ['failed-precondition', 'misconfigured', undefined],
        logs: [{ code: 'misconfigured', setting: 'ENFORCE_APP_CHECK' }],
      });
    },
  );

  it.each([undefined, '1', '10', '999'])('takes %j as the cap on instances', (value) => {
    stub('off', value);
    expect(refusal({ data: null, auth: user }).answer).toBe('admitted');
  });

  it.each(['', '0', '-1', '1.5', '1000', '010', 'ten', '1e2', ' 5'])(
    'refuses everything when the cap is %j',
    (value) => {
      stub('off', value);
      expect(refusal({ data: null, auth: user })).toEqual({
        answer: ['failed-precondition', 'misconfigured', undefined],
        logs: [{ code: 'misconfigured', setting: 'CALLABLE_MAX_INSTANCES' }],
      });
    },
  );

  it('asks for App Check before it says that the cap is wrong', () => {
    stub('on', 'ten');
    expect(refusal({ data: null, auth: user }).logs).toEqual([{ code: 'app_check_refused' }]);
  });
});
