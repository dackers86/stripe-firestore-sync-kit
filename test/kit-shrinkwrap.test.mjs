import { describe, expect, it } from 'vitest';
import { shrinkwrapFor, shrinkwrapProblems } from '../scripts/kit-shrinkwrap.mjs';

const LIBRARY = {
  name: 'lib',
  version: '1.0.0',
  license: 'Apache-2.0',
  engines: { node: '>=22' },
  peerDependencies: { p: '^1' },
};
const KIT = {
  name: 'kit',
  version: '1.0.0',
  engines: { node: '22' },
  dependencies: { a: '^1', lib: '1.0.0' },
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
    'node_modules/unused': { version: '1.0.0' },
  },
};

describe('the shrinkwrap of the published function kit', () => {
  it('holds what the kit needs, no development mark, and the library at its exact version', () => {
    const lock = shrinkwrapFor(ROOT, KIT, LIBRARY);
    expect(Object.keys(lock.packages).sort()).toEqual([
      '',
      'node_modules/a',
      'node_modules/b',
      'node_modules/lib',
      'node_modules/p',
    ]);
    expect(lock.packages['node_modules/lib']).toMatchObject({ version: '1.0.0' });
    expect(lock.packages['node_modules/lib']).not.toHaveProperty('resolved');
    expect(lock.packages['node_modules/lib']).not.toHaveProperty('integrity');
    expect(shrinkwrapProblems(lock, KIT, LIBRARY)).toEqual([]);
  });

  it('is refused with a development mark, a local source, another dependency list or another library version', () => {
    const lock = shrinkwrapFor(ROOT, KIT, LIBRARY);
    const bad = JSON.parse(JSON.stringify(lock));
    bad.packages['node_modules/a'].dev = true;
    bad.packages['node_modules/b'].resolved = 'file:../b';
    bad.packages[''].dependencies = { a: '^1' };
    bad.packages['node_modules/lib'].version = '2.0.0';
    expect(shrinkwrapProblems(bad, KIT, LIBRARY)).toEqual([
      'the shrinkwrap lists other dependencies than the kit',
      'the shrinkwrap must hold lib at 1.0.0',
      'node_modules/a carries the dev mark',
      'node_modules/b comes from a local or git source',
    ]);
    expect(shrinkwrapProblems({ ...lock, lockfileVersion: 2 }, KIT, LIBRARY)).toEqual([
      'the shrinkwrap must be lockfileVersion 3',
    ]);
  });

  it('refuses a package that the root lock does not hold', () => {
    expect(() => shrinkwrapFor(ROOT, { ...KIT, dependencies: { z: '^1' } }, LIBRARY)).toThrow(
      'holds no z',
    );
  });
});
