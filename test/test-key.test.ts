import { describe, expect, it } from 'vitest';
import { assertTestModeKey } from '../src/test-key.js';

/** Key-shaped fakes built at run time, so no key-shaped literal sits in the repository for the secret scan to flag. */
const fake = (mode: string, tail = 'abcdefgh12345678'): string => ['sk', mode, tail].join('_');

describe('assertTestModeKey', () => {
  it('accepts a test-mode secret key', () => {
    expect(() => {
      assertTestModeKey(fake('test'));
    }).not.toThrow();
  });

  it('refuses a live key without echoing it', () => {
    const live = fake('live', 'zzzzzzzz99999999');
    let message = '';
    try {
      assertTestModeKey(live);
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toContain('test-mode');
    expect(message).not.toContain(live);
    expect(message).not.toContain('zzzzzzzz');
  });

  it('refuses restricted keys, publishable keys, webhook secrets, empty and non-string values', () => {
    for (const bad of [
      fake('test').replace('sk_', 'rk_'),
      fake('test').replace('sk_', 'pk_'),
      ['whsec', 'abcdefgh12345678'].join('_'),
      '',
      ' ',
      fake('test', 'short'),
      ` ${fake('test')}`,
      `${fake('test')}\n`,
      null,
      undefined,
      5,
      {},
    ]) {
      expect(() => {
        assertTestModeKey(bad);
      }, JSON.stringify(bad)).toThrow('test-mode');
    }
  });

  it('never puts the offending value in the error, whatever it is', () => {
    const odd = 'sk_live_' + 'q'.repeat(40);
    expect(() => {
      assertTestModeKey(odd);
    }).toThrow(/^(?!.*qqqq)/s);
  });
});
