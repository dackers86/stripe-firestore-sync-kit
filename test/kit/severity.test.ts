import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { SEVERE_CODES, severityOf } from '../../src/kit/severity.js';

describe('the severity of a log entry of the kit', () => {
  it('logs the backfill summary as a warning when some event failed, and as info otherwise', () => {
    expect(severityOf({ code: 'backfill', failed: 2 })).toBe('warn');
    expect(severityOf({ code: 'backfill', failed: 0 })).toBe('info');
    expect(severityOf({ code: 'backfill' })).toBe('info');
  });

  it('logs a switch with an unknown value as a warning', () => {
    expect(severityOf({ code: 'unknown_setting_value' })).toBe('warn');
  });

  it.each([
    'processing_failed',
    'misconfigured',
    'enqueue_failed',
    'replay_failed',
    'replay_given_up',
    'upstream_error',
    'upstream_rejected',
  ])('logs the failure %s as an error', (code) => {
    expect(severityOf({ code })).toBe('error');
  });

  it.each([
    'api_version_mismatch',
    'live_event_refused',
    'test_event_refused',
    'mode_mismatch',
    'live_mode_refused',
    'replay_refused',
    'replay_unavailable',
    'replay_give_up_held',
    'backfill_gave_up',
    'invalid_job',
    'app_check_refused',
    'no_match',
    'abandoned_cancel_failed',
    'unpaid_end_failed',
    'malformed_header',
    'missing_header',
    'stale',
    'invalid_body',
    'invalid_event',
    'missing_raw_body',
    'method_not_allowed',
    'body_too_large',
  ])('logs the refusal %s as a warning', (code) => {
    expect(severityOf({ code })).toBe('warn');
  });

  it.each([
    'applied',
    'duplicate',
    'handler_skipped',
    'session_created',
    'session_reused',
    'session_confirmed',
    'unauthenticated',
    'invalid_request',
    'price_not_allowed',
    'already_subscribed',
    'session_conflict',
    'payment_pending',
    'url_not_allowed',
    'no_customer',
    'user_erased',
    'replay_enqueued',
  ])('keeps %s, a normal answer to a request, at info', (code) => {
    expect(severityOf({ code })).toBe('info');
  });

  it('never goes above a warning for what any visitor of the public endpoint can cause', () => {
    for (const code of [
      'no_match',
      'malformed_header',
      'missing_header',
      'stale',
      'body_too_large',
    ])
      expect(severityOf({ code })).not.toBe('error');
  });

  it('keeps an entry with no known code at info', () => {
    expect(severityOf({})).toBe('info');
    expect(severityOf({ code: 'something_new' })).toBe('info');
    expect(severityOf({ code: 7 })).toBe('info');
  });

  it('is described in the live setup guide, with an example filter', () => {
    const guide = readFileSync('docs/live-setup.md', 'utf8');
    expect(guide).toContain('severity>=ERROR');
    expect(guide).toContain('severity=WARNING');
  });

  it('has a row in the troubleshooting page for every code logged as a warning or an error', () => {
    const page = readFileSync('docs/troubleshooting.md', 'utf8');
    const rows = page.split('\n').filter((line) => line.startsWith('|'));
    const missing = [...SEVERE_CODES.errors, ...SEVERE_CODES.warnings].filter(
      (code) => !rows.some((row) => new RegExp('`(?:\\d{3} )?' + code + '`').test(row)),
    );
    expect(missing).toEqual([]);
  });
});
