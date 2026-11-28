/** How often one handler fetches and tries to write before it gives up. */
export const WRITE_ATTEMPTS = 5;

/** Every attempt found the record changed since just before its fetch. Thrown, so the delivery fails and is sent again. */
export class WriteConflictError extends Error {
  override readonly name = 'WriteConflictError';

  constructor() {
    super('the record kept changing while its state was fetched');
  }
}

/**
 * Runs `attempt` until it answers something other than `conflict`. One attempt reads the record's revision, fetches from Stripe and writes only
 * if the revision is unchanged, so every try starts over with a new fetch.
 */
export async function retryOnConflict<T>(
  attempt: () => Promise<T>,
  attempts: number = WRITE_ATTEMPTS,
): Promise<Exclude<T, 'conflict'>> {
  for (let tried = 0; tried < attempts; tried += 1) {
    const answer = await attempt();
    if (answer !== 'conflict') return answer as Exclude<T, 'conflict'>;
  }
  throw new WriteConflictError();
}
