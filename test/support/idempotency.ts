/**
 * The check Stripe makes on an idempotency key: a key used before may be sent again with the same
 * parameters, and is refused with other parameters. One ledger holds the keys of one kind of call.
 */
export function createIdempotencyLedger() {
  const sent = new Map<string, string>();
  return {
    /** Undefined when the key is new or repeats the same parameters; an error when the parameters changed. */
    check(key: string, params: unknown): Error | undefined {
      const now = JSON.stringify(params);
      const before = sent.get(key);
      if (before === undefined) {
        sent.set(key, now);
        return undefined;
      }
      return before === now ? undefined : new Error('idempotency key reused with other parameters');
    },
  };
}
