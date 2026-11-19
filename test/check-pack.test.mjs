import { describe, expect, it } from 'vitest';
import { evaluatePack } from '../scripts/check-pack.mjs';

const pkg = {
  exports: {
    '.': {
      import: { types: './dist/index.d.ts', default: './dist/index.js' },
      require: { types: './dist/index.d.cts', default: './dist/index.cjs' },
    },
    './package.json': './package.json',
  },
};
const good = [
  'LICENSE',
  'NOTICE',
  'README.md',
  'package.json',
  'dist/index.js',
  'dist/index.cjs',
  'dist/index.d.ts',
  'dist/index.d.cts',
];

describe('check-pack', () => {
  it('accepts exactly dist, LICENSE, NOTICE, README and package.json', () => {
    expect(evaluatePack(good, pkg)).toEqual([]);
  });

  it('rejects stray files such as sources, tests, scripts, env files and maps', () => {
    for (const extra of [
      'src/index.ts',
      'test/a.test.ts',
      'scripts/x.mjs',
      '.env',
      'dist/index.js.map',
      'dist/sub/x.js',
      'NOTICE.txt',
      'package-lock.json',
      'firebase.json',
      'docs/releasing.md',
    ]) {
      expect(evaluatePack([...good, extra], pkg), extra).toEqual([
        `unexpected file in the package: ${extra}`,
      ]);
    }
  });

  it('requires the entry points and every exports target', () => {
    expect(
      evaluatePack(
        good.filter((p) => p !== 'dist/index.cjs'),
        pkg,
      ),
    ).toEqual([
      'missing from the package: dist/index.cjs',
      'exports target not packed: dist/index.cjs',
    ]);
    expect(
      evaluatePack(
        good.filter((p) => p !== 'LICENSE'),
        pkg,
      ),
    ).toEqual(['missing from the package: LICENSE']);
    expect(
      evaluatePack(
        good.filter((p) => p !== 'NOTICE'),
        pkg,
      ),
    ).toEqual(['missing from the package: NOTICE']);
  });
});
