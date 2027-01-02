/** How serious a log entry of the kit is: a failure is an error, a refusal a warning, and a normal answer stays at info. */
export type Severity = 'error' | 'warn' | 'info';

/** Something went wrong that the operator has to look at: a handler, a queue or a replay failed, a secret is missing, or Stripe failed or refused the kit. */
const FAILURES: ReadonlySet<string> = new Set([
  'processing_failed',
  'misconfigured',
  'enqueue_failed',
  'replay_failed',
  'replay_given_up',
  'upstream_error',
  'upstream_rejected',
]);

/**
 * Refused: a request or event of the wrong mode, version or shape, or one that failed the signature check. Anyone can send such a request to the
 * public endpoint, so these stay below error.
 */
const REFUSALS: ReadonlySet<string> = new Set([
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
  'malformed_header',
  'missing_header',
  'stale',
  'invalid_body',
  'invalid_event',
  'missing_raw_body',
  'method_not_allowed',
  'body_too_large',
  'unknown_setting_value',
  // Checkout could not read or cancel an abandoned sheet subscription (a missing key permission, or a payment that began meanwhile)
  'abandoned_cancel_failed',
  // The kit could not end an unpaid payment sheet subscription (a missing key permission, or a payment that began meanwhile)
  'unpaid_end_failed',
]);

/** Every code that is logged as an error or a warning, for the tests that keep the troubleshooting page complete. */
export const SEVERE_CODES: {
  readonly errors: readonly string[];
  readonly warnings: readonly string[];
} = {
  errors: [...FAILURES],
  warnings: [...REFUSALS, 'backfill'],
};

/** The severity of an entry, from its fixed code. An entry with no known code stays at info. */
export function severityOf(entry: {
  readonly code?: unknown;
  readonly failed?: unknown;
}): Severity {
  const { code } = entry;
  if (typeof code !== 'string') return 'info';
  // the summary of a backfill run is a warning when some listed event could not be applied
  if (code === 'backfill')
    return typeof entry.failed === 'number' && entry.failed > 0 ? 'warn' : 'info';
  if (FAILURES.has(code)) return 'error';
  return REFUSALS.has(code) ? 'warn' : 'info';
}
