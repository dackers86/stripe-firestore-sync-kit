// The one rule that keeps stored state in order, without comparing clocks. A writer reads the record's revision, then fetches the object from
// Stripe, then writes. A write is accepted when the record still has the revision read before the fetch, so its fetch began after the write it
// replaces. Else the writer starts over with a new fetch.

/** The revision of a record that does not exist. */
export const NO_RECORD = 'absent';

/**
 * The revision of a stored record: the mark its last write gave it together with its fetch time, so that a write that set no mark, made by an
 * earlier version of the kit, changes it too. Compared only for equality.
 */
export function revisionOf(mark: unknown, fetchedAtMs: number): string {
  return `${typeof mark === 'string' ? mark : ''}@${String(fetchedAtMs)}`;
}

/**
 * What to do with a write. A record in a final state is never replaced by one that is not (`final`). A final state replaces a record that is not
 * final whatever its revision. Everything else, also one final state over another, needs the revision read before the fetch, else `conflict`.
 */
export function decideRevision(
  stored: { readonly final: boolean; readonly revision: string } | undefined,
  incomingFinal: boolean,
  expected: string,
): 'written' | 'conflict' | 'final' {
  if (stored?.final === true && !incomingFinal) return 'final';
  if (stored?.final === false && incomingFinal) return 'written';
  return (stored?.revision ?? NO_RECORD) === expected ? 'written' : 'conflict';
}
