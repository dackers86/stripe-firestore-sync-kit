/** How often one handler fetches and tries to write before it gives up. */
export const WRITE_ATTEMPTS = 5;

/** Every attempt found the record changed since just before its fetch. Thrown, so the delivery fails and is sent again. */
export class WriteConflictError extends Error {
  override readonly name = 'WriteConflictError';

  constructor() {
    super('the record kept changing while its state was fetched');
  }
}

/** The longest a handler waits before its first new try, in milliseconds. Each further try may wait twice as long, up to the cap. */
export const BACKOFF_BASE_MS = 20;
export const BACKOFF_CAP_MS = 200;

/** How long to wait before the try after `tried` tries: a random time up to the base doubled per try, so that jobs that met do not meet again. */
export function backoffMs(tried: number, random: () => number = Math.random): number {
  return Math.floor(random() * Math.min(BACKOFF_BASE_MS * 2 ** tried, BACKOFF_CAP_MS));
}

const sleep = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));

/**
 * Runs `attempt` until it answers something other than `conflict`. One attempt reads the record's revision, fetches from Stripe and writes only
 * if the revision is unchanged, so every try starts over with a new fetch. Between two tries it waits a random, growing time, so that many jobs
 * for one record do not all read and write it again at the same moment.
 */
export async function retryOnConflict<T>(
  attempt: () => Promise<T>,
  attempts: number = WRITE_ATTEMPTS,
  wait: (ms: number) => Promise<void> = sleep,
): Promise<Exclude<T, 'conflict'>> {
  for (let tried = 0; tried < attempts; tried += 1) {
    const answer = await attempt();
    if (answer !== 'conflict') return answer as Exclude<T, 'conflict'>;
    if (tried + 1 < attempts) await wait(backoffMs(tried));
  }
  throw new WriteConflictError();
}
