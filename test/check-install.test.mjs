import { describe, expect, it } from 'vitest';
import { compareExports } from '../scripts/check-install.mjs';

describe('compareExports', () => {
  it('accepts the same names through ESM, through CommonJS and in the build', () => {
    expect(compareExports(['a', 'b'], ['a', 'b'], ['a', 'b'])).toEqual([]);
  });

  it('names a missing and an extra export in either format', () => {
    expect(compareExports(['a', 'b'], ['a'], ['a', 'b', 'c'])).toEqual([
      'ESM exports differ from the build: missing b',
      'CommonJS exports differ from the build: extra c',
    ]);
  });

  it('rejects a build that exports nothing', () => {
    expect(compareExports([], [], [])).toEqual(['the build exports nothing']);
  });
});
