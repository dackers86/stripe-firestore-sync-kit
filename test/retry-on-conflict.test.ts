import { describe, expect, it } from 'vitest';
import {
  backoffMs,
  BACKOFF_CAP_MS,
  retryOnConflict,
  WRITE_ATTEMPTS,
} from '../src/retry-on-conflict.js';

describe('retryOnConflict', () => {
  const answers = (...list: string[]) => {
    let calls = 0;
    return {
      attempt: () => Promise.resolve(list[calls++] ?? 'conflict'),
      calls: () => calls,
    };
  };

  it('runs the whole attempt again after a conflict and gives the first other answer', async () => {
    for (const last of ['written', 'skipped_terminal', 'not_found']) {
      const w = answers('conflict', 'conflict', last);
      expect(await retryOnConflict(w.attempt)).toBe(last);
      expect(w.calls()).toBe(3);
    }
  });

  it('throws after its attempts, so that the delivery fails and is sent again', async () => {
    const w = answers();
    await expect(retryOnConflict(w.attempt)).rejects.toMatchObject({
      name: 'WriteConflictError',
      constructor: expect.objectContaining({ name: 'WriteConflictError' }) as unknown,
    });
    expect(w.calls()).toBe(WRITE_ATTEMPTS);
    expect(WRITE_ATTEMPTS).toBe(5);
  });

  it('does not run again after an error', async () => {
    let calls = 0;
    await expect(
      retryOnConflict(() => {
        calls += 1;
        return Promise.reject(new Error('fetch failed'));
      }),
    ).rejects.toThrow('fetch failed');
    expect(calls).toBe(1);
  });

  it('waits a random, growing time between two tries, and not after the last', async () => {
    const waits: number[] = [];
    const w = answers();
    await expect(
      retryOnConflict(w.attempt, WRITE_ATTEMPTS, (ms) => {
        waits.push(ms);
        return Promise.resolve();
      }),
    ).rejects.toMatchObject({ name: 'WriteConflictError' });
    expect(waits).toHaveLength(WRITE_ATTEMPTS - 1);
    expect(backoffMs(0, () => 0.999)).toBeLessThan(20);
    expect(backoffMs(1, () => 0.999)).toBeLessThan(40);
    expect(backoffMs(0, () => 0)).toBe(0);
    for (const tried of [4, 10, 50]) {
      expect(backoffMs(tried, () => 0.999)).toBeLessThan(BACKOFF_CAP_MS);
    }
  });

  it('does not wait when the first try is answered', async () => {
    const w = answers('written');
    await retryOnConflict(w.attempt, WRITE_ATTEMPTS, () => Promise.reject(new Error('waited')));
    expect(w.calls()).toBe(1);
  });
});
