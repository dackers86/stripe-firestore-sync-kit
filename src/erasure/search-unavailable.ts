/**
 * What `customers.findByFirebaseUid` rejects with when Stripe refuses the customer search for good, for example where Stripe does not offer the search
 * or the key may not read customers. The erasure then goes on with the customers that the mapping and the records prove, and reports it. Any other
 * failure is a temporary fault and stops the run, so that a retry finishes. A client of your own may throw it too.
 */
export class CustomerSearchUnavailableError extends Error {
  constructor() {
    super('the customer search is not available');
    this.name = 'CustomerSearchUnavailableError';
  }
}

/** The status codes of a request that Stripe refuses and that a retry cannot change: a request it rejects (400), a key without permission (403), no such route (404). */
const PERMANENT = new Set([400, 403, 404]);

/** True for an error of the Stripe library whose status code is one of those. Everything else, a rate limit (429), a server fault, no answer, is temporary. */
export function isPermanentRefusal(error: unknown): boolean {
  const status = (error as { statusCode?: unknown } | null | undefined)?.statusCode;
  return typeof status === 'number' && PERMANENT.has(status);
}
