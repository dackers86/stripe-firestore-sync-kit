import type { LogEntry } from '../../src/webhook/handler.js';

/** The Firestore status of an aborted transaction: two runs met on one document, and the queue's retry runs the job again. */
const ABORTED = '10';

/** Splits the failed runs of a log into those with an aborted transaction, counted, and every other failure, which a test must not accept. */
export function failedRuns(logs: readonly LogEntry[]): { aborted: number; other: LogEntry[] } {
  const failed = logs.filter((entry) => entry.code === 'processing_failed');
  const other = failed.filter((entry) => entry.errorCode !== ABORTED);
  return { aborted: failed.length - other.length, other };
}
