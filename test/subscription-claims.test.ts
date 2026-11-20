import { describe, expect, it } from 'vitest';
import { defineClaimsConfig } from '../src/claims/subscription-claims.js';
import type { ClaimsAuth } from '../src/claims/types.js';

/** A fake Firebase Auth: one claims object per user, every write recorded. It never touches the network. */
function fakeAuth(initial: Record<string, Record<string, unknown>> = {}) {
  const users = new Map<string, Record<string, unknown> | undefined>(Object.entries(initial));
  const writes: [string, Record<string, unknown> | null][] = [];
  const reads: string[] = [];
  const auth: ClaimsAuth = {
    getUser(uid) {
      reads.push(uid);
      if (!users.has(uid))
        return Promise.reject(Object.assign(new Error('no user'), { code: 'auth/user-not-found' }));
      return Promise.resolve({ customClaims: users.get(uid) });
    },
    setCustomUserClaims(uid, claims) {
      writes.push([uid, claims]);
      users.set(uid, claims ?? undefined);
      return Promise.resolve();
    },
  };
  return { auth, users, writes, reads };
}

describe('defineClaimsConfig', () => {
  it('fills the defaults and refuses a bad claim name, a reserved name and a bad auth client', () => {
    expect(defineClaimsConfig({ auth: fakeAuth().auth })).toMatchObject({
      claimName: 'subscription',
      activeStatuses: ['active', 'trialing'],
    });
    for (const claimName of [
      '',
      'Has Space',
      '1abc',
      'a'.repeat(40),
      'sub',
      'iss',
      'exp',
      'aud',
      'iat',
      'nbf',
      'firebase',
      'admin-x',
    ]) {
      expect(() => defineClaimsConfig({ auth: fakeAuth().auth, claimName }), claimName).toThrow(
        TypeError,
      );
    }
    expect(() => defineClaimsConfig({ auth: {} as never })).toThrow(TypeError);
    expect(() => defineClaimsConfig({ auth: fakeAuth().auth, activeStatuses: [] })).toThrow(
      TypeError,
    );
    expect(() =>
      defineClaimsConfig({ auth: fakeAuth().auth, plans: { price_a: 'x'.repeat(100) } }),
    ).toThrow(TypeError);
  });
});
