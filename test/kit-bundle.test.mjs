import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { bundleLock, editProblems, installProblems, main } from '../scripts/kit-bundle.mjs';

const dir = mkdtempSync(join(tmpdir(), 'kit-bundle-test-'));
afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

const KIT = {
  name: 'kit',
  version: '1.0.0',
  engines: { node: '22' },
  peerDependencies: { p: '^1' },
  dependencies: { a: '^1', lib: 'file:lib.tgz' },
};
const LIBRARY = {
  version: '1.0.0',
  resolved: 'file:lib.tgz',
  peerDependencies: { p: '^1', q: '^1' },
  peerDependenciesMeta: { q: { optional: true } },
};
const ROOT = {
  lockfileVersion: 3,
  packages: {
    '': { name: 'root' },
    'node_modules/a': {
      version: '1.0.0',
      dev: true,
      dependencies: { b: '^2' },
      optionalDependencies: { missing: '^1' },
    },
    'node_modules/a/node_modules/b': { version: '2.0.0', peer: true },
    'node_modules/b': { version: '1.0.0' },
    'node_modules/p': { version: '1.0.0', devOptional: true },
    'node_modules/q': { version: '1.0.0' },
    'node_modules/unused': { version: '1.0.0' },
  },
};

describe('the lock file of the installable function kit', () => {
  it('holds what the kit and the library need, resolved as Node does, without development marks', () => {
    const lock = bundleLock(ROOT, KIT, 'lib', LIBRARY);
    expect(Object.keys(lock.packages).sort()).toEqual([
      '',
      'node_modules/a',
      'node_modules/a/node_modules/b',
      'node_modules/lib',
      'node_modules/p',
    ]);
    expect(JSON.stringify(lock)).not.toMatch(/"(dev|devOptional|peer)":/);
    expect(lock.packages['node_modules/lib']).toEqual(LIBRARY);
    expect(lock.packages['']).toMatchObject({ peerDependencies: { p: '^1' } });
  });

  it('refuses a required package that the root lock does not hold', () => {
    expect(() => bundleLock(ROOT, { ...KIT, dependencies: { z: '^1' } }, 'lib', LIBRARY)).toThrow(
      'holds no z',
    );
  });
});

describe('a function kit that needs an edit before it installs', () => {
  it('is reported for a path that leaves the folder or names no file, and not for a file inside', () => {
    writeFileSync(join(dir, 'lib.tgz'), 'x');
    expect(editProblems(KIT, dir)).toEqual([]);
    for (const spec of ['file:..', 'file:../lib.tgz', 'file:.', 'file:absent.tgz']) {
      expect(editProblems({ dependencies: { lib: spec } }, dir), spec).toHaveLength(1);
    }
  });

  it('fails the install check, so the kit as packed from the repository does not pass it', () => {
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ dependencies: { lib: 'file:..' } }));
    expect(installProblems(dir, dir)[0]).toContain('needs an edit');
  });

  it('answers 2 with the usage for a call it does not understand', () => {
    expect(main([])).toBe(2);
    expect(main(['--wrong'])).toBe(2);
  });
});
