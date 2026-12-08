import { describe, expect, it } from 'vitest';
import { shrinkwrapFor, shrinkwrapProblems } from '../scripts/kit-shrinkwrap.mjs';

const PACKAGE = {
  name: 'kit',
  version: '1.0.0',
  license: 'Apache-2.0',
  engines: { node: '>=22' },
  dependencies: { a: '^1', p: '^1' },
  peerDependencies: { p: '^1' },
  devDependencies: { t: '^1' },
  scripts: { build: 'x' },
};
const ROOT = {
  lockfileVersion: 3,
  packages: {
    '': { name: 'root' },
    'node_modules/a': {
      version: '1.0.0',
      dev: true,
      dependencies: { b: '^2' },
      resolved: 'https://registry.example.invalid/a.tgz',
    },
    'node_modules/b': { version: '2.0.0', devOptional: true },
    'node_modules/p': { version: '1.0.0', peer: true },
    'node_modules/t': { version: '1.0.0', dev: true },
    'node_modules/unused': { version: '1.0.0' },
  },
};

describe('the shrinkwrap of the published package', () => {
  it('holds what the runtime dependencies need, no development package and no development mark', () => {
    const lock = shrinkwrapFor(ROOT, PACKAGE);
    expect(Object.keys(lock.packages).sort()).toEqual([
      '',
      'node_modules/a',
      'node_modules/b',
      'node_modules/p',
    ]);
    expect(lock.packages['']).toEqual({
      name: 'kit',
      version: '1.0.0',
      dependencies: { a: '^1', p: '^1' },
      peerDependencies: { p: '^1' },
      engines: { node: '>=22' },
    });
    expect(shrinkwrapProblems(lock, PACKAGE)).toEqual([]);
  });

  it('is refused with a development mark or package, a local source, or another dependency list', () => {
    const bad = JSON.parse(JSON.stringify(shrinkwrapFor(ROOT, PACKAGE)));
    bad.packages['node_modules/a'].dev = true;
    bad.packages['node_modules/b'].resolved = 'file:../b';
    bad.packages[''].dependencies = { a: '^1' };
    bad.packages[''].devDependencies = { t: '^1' };
    expect(shrinkwrapProblems(bad, PACKAGE)).toEqual([
      'the shrinkwrap lists other dependencies than the package',
      'the shrinkwrap lists development dependencies',
      'node_modules/a carries the dev mark',
      'node_modules/b comes from a local or git source',
    ]);
    expect(shrinkwrapProblems({ ...bad, lockfileVersion: 2 }, PACKAGE)[0]).toBe(
      'the shrinkwrap must be lockfileVersion 3',
    );
  });

  it('refuses a package that the root lock does not hold', () => {
    expect(() => shrinkwrapFor(ROOT, { ...PACKAGE, dependencies: { z: '^1' } })).toThrow(
      'holds no z',
    );
  });
});
