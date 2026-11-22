import { describe, expect, it } from 'vitest';
import { createCleanup, isLeftover, runTag, TAG_KEY } from './integration/support.js';

describe('createCleanup', () => {
  it('runs every registered step newest first, also when one fails, and then reports the failures', async () => {
    const order: string[] = [];
    const cleanup = createCleanup();
    cleanup.add('first', () => {
      order.push('first');
      return Promise.resolve();
    });
    cleanup.add('second', () => Promise.reject(new Error('boom')));
    cleanup.add('third', () => {
      order.push('third');
      return Promise.resolve();
    });
    await expect(cleanup.run()).rejects.toThrow(/second/);
    expect(order).toEqual(['third', 'first']);
  });

  it('runs nothing twice', async () => {
    let count = 0;
    const cleanup = createCleanup();
    cleanup.add('one', () => {
      count += 1;
      return Promise.resolve();
    });
    await cleanup.run();
    await cleanup.run();
    expect(count).toBe(1);
  });

  it('never puts the message of a failed step in the report, only its name', async () => {
    const cleanup = createCleanup();
    cleanup.add('delete customer', () => Promise.reject(new Error('secret sk_test_value')));
    await expect(cleanup.run()).rejects.toThrow(/^(?!.*sk_test_value).*delete customer/s);
  });
});

describe('runTag and isLeftover', () => {
  it('makes a tag that is different on every call and says it is a kit test object', () => {
    expect(runTag()).not.toBe(runTag());
    expect(runTag()).toMatch(/^kit-it-[a-f0-9]{12}$/);
  });

  it('calls an object a leftover only when it carries the tag and is older than an hour', () => {
    const nowS = 1_800_000_000;
    const tagged = { metadata: { [TAG_KEY]: 'kit-it-aaaaaaaaaaaa' } };
    expect(isLeftover({ ...tagged, created: nowS - 3_601 }, nowS)).toBe(true);
    expect(isLeftover({ ...tagged, created: nowS - 3_599 }, nowS)).toBe(false);
    expect(isLeftover({ metadata: {}, created: nowS - 99_999 }, nowS)).toBe(false);
    expect(isLeftover({ metadata: null, created: nowS - 99_999 }, nowS)).toBe(false);
  });
});
