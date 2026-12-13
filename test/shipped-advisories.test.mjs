import { describe, expect, it } from 'vitest';
import { shippedAdvisories } from '../scripts/audit.mjs';
import { shrinkwrapFor } from '../scripts/kit-shrinkwrap.mjs';

const PACKAGE = {
  name: 'kit',
  version: '1.0.0',
  dependencies: { a: '^1' },
  devDependencies: { tool: '^1' },
};
const ROOT = {
  lockfileVersion: 3,
  packages: {
    '': { name: 'root' },
    'node_modules/a': { version: '1.0.0', dependencies: { b: '^2' } },
    'node_modules/b': { version: '2.0.0' },
    'node_modules/tool': { version: '1.0.0', dev: true, dependencies: { old: '^1' } },
    'node_modules/old': { version: '1.0.0', dev: true },
    'node_modules/tool/node_modules/b': { version: '1.0.0', dev: true },
  },
};
const advisory = { url: 'https://example.invalid/advisory' };
const REPORT = {
  vulnerabilities: {
    old: { severity: 'moderate', via: [advisory], nodes: ['node_modules/old'] },
    tool: { severity: 'moderate', via: ['old'], nodes: ['node_modules/tool'] },
    b: { severity: 'low', via: [advisory], nodes: ['node_modules/tool/node_modules/b'] },
  },
};

describe('advisories of the shipped packages', () => {
  it('passes while every package with an advisory stays out of the shrinkwrap', () => {
    expect(shippedAdvisories(REPORT, shrinkwrapFor(ROOT, PACKAGE))).toEqual([]);
  });

  it('fails when a package with an advisory is added to the shrinkwrap', () => {
    const added = { ...PACKAGE, dependencies: { a: '^1', old: '^1' } };
    expect(shippedAdvisories(REPORT, shrinkwrapFor(ROOT, added))).toEqual([
      'node_modules/old is shipped and has a moderate advisory: https://example.invalid/advisory',
    ]);
  });

  it('counts an advisory of the package itself, not one that only names a dependency', () => {
    const added = { ...PACKAGE, dependencies: { a: '^1', tool: '^1' } };
    expect(shippedAdvisories(REPORT, shrinkwrapFor(ROOT, added))).toEqual([
      'node_modules/old is shipped and has a moderate advisory: https://example.invalid/advisory',
    ]);
  });

  it('refuses an answer that holds no report', () => {
    const lock = shrinkwrapFor(ROOT, PACKAGE);
    expect(() => shippedAdvisories({ error: { code: 'E500' } }, lock)).toThrow('no report');
  });
});
