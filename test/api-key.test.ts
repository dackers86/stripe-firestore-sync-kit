import { describe, expect, it } from 'vitest';
import { assertStripeApiKey, stripeKeyMode, withKeyMode } from '../src/api-key.js';
import * as kit from '../src/index.js';

/** Key-shaped fakes built at run time, so no key-shaped literal sits in the repository. */
const fake = (kind: string, mode: string, tail = 'A1b2C3d4E5f6G7h8I9j0K1l2'): string =>
  [kind, mode, tail].join('_');

const ACCEPTED = [
  { key: fake('sk', 'test'), mode: 'test' },
  { key: fake('sk', 'live'), mode: 'live' },
  { key: fake('rk', 'test'), mode: 'test' },
  { key: fake('rk', 'live'), mode: 'live' },
] as const;

const REFUSED: unknown[] = [
  fake('pk', 'test'),
  fake('pk', 'live'),
  fake('sk', 'prod'),
  fake('sk', 'TEST'),
  fake('whsec', 'live'),
  fake('sk', 'live', 'short'),
  fake('rk', 'test', 'x'.repeat(201)),
  fake('sk', 'live', 'has-a-dash-1234'),
  `${fake('sk', 'live')}\n`,
  ` ${fake('rk', 'live')}`,
  ['sk', 'live', ''].join('_'),
  '',
  null,
  undefined,
  42,
  { toString: () => fake('sk', 'test') },
];

describe('stripeKeyMode', () => {
  it('reads the mode of a secret or restricted key from the key itself', () => {
    for (const { key, mode } of ACCEPTED) {
      expect(stripeKeyMode(key), mode).toBe(mode);
      expect(() => {
        assertStripeApiKey(key);
      }).not.toThrow();
    }
  });

  it('refuses everything else with one fixed message that holds no part of the value', () => {
    const messages = new Set<string>();
    for (const bad of REFUSED) {
      let thrown: unknown;
      try {
        stripeKeyMode(bad);
      } catch (error) {
        thrown = error;
      }
      expect(thrown, String(bad)).toBeInstanceOf(TypeError);
      messages.add((thrown as TypeError).message);
      expect(() => {
        assertStripeApiKey(bad);
      }).toThrow(TypeError);
    }
    expect([...messages]).toEqual([
      'the Stripe API key must be a secret or restricted key; a publishable or malformed key is refused',
    ]);
  });
});

describe('withKeyMode', () => {
  it('adds a mode that nothing can change afterwards, over any mode the client already had', () => {
    for (const client of [{}, { mode: 'live' }]) {
      const keyed = withKeyMode(fake('sk', 'test'), client);
      expect(keyed.mode).toBe('test');
      expect(Reflect.set(keyed, 'mode', 'live')).toBe(false);
      expect(Reflect.deleteProperty(keyed, 'mode')).toBe(false);
      expect(() => Object.defineProperty(keyed, 'mode', { value: 'live' })).toThrow(TypeError);
      expect(keyed.mode).toBe('test');
    }
  });

  it('is exported from the package with the two checks', () => {
    expect(kit.stripeKeyMode).toBe(stripeKeyMode);
    expect(kit.assertStripeApiKey).toBe(assertStripeApiKey);
  });
});
