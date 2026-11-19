/** What is kept about each delivered event: identifiers and a status, never the event body (no card or personal data). */
export interface EventRecord {
  readonly id: string;
  readonly type: string;
  /** ISO 8601 time the delivery was received. */
  readonly receivedAt: string;
  /** ISO 8601 time after which a time-to-live policy may delete the record. */
  readonly expiresAt: string;
  readonly outcome: 'applied' | 'skipped';
  /** Why a handler skipped the event: a fixed code of lower case letters and underscores, at most 40 long. Only on a skipped record whose handler gave a code. */
  readonly skipCode?: string;
}

/**
 * Where event records live. The one operation is "do this work once for this event id":
 * the record and the work succeed together or not at all, so a failure leaves nothing behind and Stripe's retry runs again.
 * A Firestore store does this inside a transaction that creates the record document; the in-memory store is for tests.
 */
export interface EventStore {
  /**
   * Resolves true when this call recorded the event and `work` completed (the first delivery), or false when the event id
   * was already recorded (or is being processed right now): in that case `work` is not run. Rejects, recording nothing,
   * when `work` or the store fails.
   */
  runOnce(record: EventRecord, work: () => Promise<void>): Promise<boolean>;
}
