import { decideRevision } from '../revision.js';
import type { WriteResult } from './types.js';

export { NO_RECORD, revisionOf } from '../revision.js';

/**
 * The rule of `decideRevision` for a subscription. A canceled subscription stays canceled: Stripe never revives one (a new subscription is
 * created instead). A canceled state replaces a record that is not canceled whatever its revision; between two canceled states the revision
 * decides.
 */
export function decideWrite(
  stored: { readonly status: string; readonly revision: string } | undefined,
  incoming: { readonly status: string },
  expected: string,
): WriteResult {
  const result = decideRevision(
    stored && { final: stored.status === 'canceled', revision: stored.revision },
    incoming.status === 'canceled',
    expected,
  );
  return result === 'final' ? 'skipped_terminal' : result;
}
