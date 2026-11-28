import { describe, expect, it } from 'vitest';
import { retryOnConflict, WRITE_ATTEMPTS } from '../src/retry-on-conflict.js';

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
});
