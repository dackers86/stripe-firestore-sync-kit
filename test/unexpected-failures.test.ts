import { describe, expect, it } from 'vitest';
import type { LogEntry } from '../src/webhook/handler.js';
import { failedRuns } from './support/unexpected-failures.js';

const failed = (over: Partial<LogEntry> = {}): LogEntry => ({
  code: 'processing_failed',
  errorClass: 'Error',
  ...over,
});

describe('the failed runs the burst test accepts', () => {
  it('counts an aborted transaction (error 10) apart', () => {
    const logs = [failed({ errorCode: '10' }), { code: 'applied' }, failed({ errorCode: '10' })];
    expect(failedRuns(logs)).toEqual({ aborted: 2, other: [] });
  });

  it('keeps every other failure, also one with another code or none', () => {
    const others = [
      failed({ errorCode: '4' }),
      failed({ errorCode: 'resource_missing' }),
      failed({ errorCode: '100' }),
      failed(),
      failed({ errorClass: 'StripeInvalidRequestError' }),
    ];
    expect(failedRuns([failed({ errorCode: '10' }), ...others])).toEqual({
      aborted: 1,
      other: others,
    });
  });
});
