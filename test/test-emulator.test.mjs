import { describe, expect, it } from 'vitest';
import { FALLBACK_JAVA_HOME, javaEnv } from '../scripts/test-emulator.mjs';

describe('javaEnv', () => {
  it('uses JAVA_HOME when it is set and puts its bin first on the PATH of the child only', () => {
    const env = { JAVA_HOME: '/opt/jdk', PATH: '/usr/bin' };
    const out = javaEnv(env, () => false);
    expect(out?.['JAVA_HOME']).toBe('/opt/jdk');
    expect(out?.['PATH']).toBe('/opt/jdk/bin:/usr/bin');
    expect(env.PATH).toBe('/usr/bin');
  });

  it('falls back to the Homebrew openjdk@25 folder when it has a java binary', () => {
    expect(FALLBACK_JAVA_HOME).toBe('/opt/homebrew/opt/openjdk@25');
    const out = javaEnv({ PATH: '/usr/bin' }, (p) => p === `${FALLBACK_JAVA_HOME}/bin/java`);
    expect(out?.['JAVA_HOME']).toBe(FALLBACK_JAVA_HOME);
  });

  it('answers null when no Java runtime can be found', () => {
    expect(javaEnv({ PATH: '/usr/bin' }, () => false)).toBeNull();
  });
});
