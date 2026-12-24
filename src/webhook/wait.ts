/**
 * What a handler of the queued flow throws when the work cannot be done yet and doing it later is expected to work: a refund for a payment whose document
 * is not written yet, for example. The event is delivered again like any failed one (the queue retries the job), but the worker logs it as `event_waiting`
 * instead of `processing_failed`, and the record is marked as waiting, so the replay does not count the replay it puts on the queue towards
 * `REPLAY_ATTEMPT_LIMIT`. The handler itself decides when to stop waiting, as the flag handlers do after a week. The message is never logged.
 */
export class EventWaitError extends Error {
  constructor(message = 'the event has to wait') {
    super(message);
    this.name = 'EventWaitError';
  }
}

/** True when the error is an `EventWaitError`. */
export function isEventWait(error: unknown): boolean {
  return error instanceof EventWaitError;
}
