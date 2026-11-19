import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  ALLOWED,
  allowedExpression,
  checkLicences,
  declaredLicence,
} from '../scripts/check-licences.mjs';

function pkg(root, name, json) {
  const dir = join(root, ...name.split('/'));
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name, version: '1.0.0', ...json }));
}

describe('check-licences', () => {
  it('allows exactly the agreed licences', () => {
    expect(ALLOWED).toEqual([
      'MIT',
      'ISC',
      'BSD-2-Clause',
      'BSD-3-Clause',
      'Apache-2.0',
      '0BSD',
      'BlueOak-1.0.0',
      'Python-2.0',
    ]);
  });

  it('evaluates SPDX expressions', () => {
    expect(allowedExpression('MIT')).toBe(true);
    expect(allowedExpression('(MIT OR GPL-3.0-only)')).toBe(true);
    expect(allowedExpression('MIT AND ISC')).toBe(true);
    expect(allowedExpression('MIT AND GPL-3.0-only')).toBe(false);
    expect(allowedExpression('GPL-3.0-only')).toBe(false);
    expect(allowedExpression('NONE')).toBe(false);
    expect(allowedExpression('MIT OR')).toBe(false);
  });

  it('reads the declared licence from the three package.json forms', () => {
    expect(declaredLicence({ license: 'MIT' })).toBe('MIT');
    expect(declaredLicence({ license: { type: 'ISC' } })).toBe('ISC');
    expect(declaredLicence({ licenses: [{ type: 'MIT' }, { type: 'Apache-2.0' }] })).toBe(
      'MIT OR Apache-2.0',
    );
    expect(declaredLicence({})).toBe('NONE');
  });

  it('fails a package outside the list, a missing licence and UNLICENSED, including nested and scoped ones', () => {
    const nm = mkdtempSync(join(tmpdir(), 'lic-'));
    pkg(nm, 'good', { license: 'MIT' });
    pkg(nm, '@scope/good', { license: 'ISC' });
    pkg(nm, 'bad-copyleft', { license: 'GPL-3.0-only' });
    pkg(nm, 'no-licence', {});
    pkg(nm, 'unlicensed', { license: 'UNLICENSED' });
    pkg(join(nm, 'good', 'node_modules'), 'nested-bad', { license: 'AGPL-3.0-only' });
    const r = checkLicences(nm);
    expect(r.checked).toBe(6);
    expect(r.failures.map((f) => f.name).sort()).toEqual([
      'bad-copyleft',
      'nested-bad',
      'no-licence',
      'unlicensed',
    ]);
  });

  it('allows an exception only for the named package and the exact licence', () => {
    const nm = mkdtempSync(join(tmpdir(), 'lic-'));
    pkg(nm, 'tool-a', { license: 'MPL-2.0' });
    pkg(nm, 'tool-a-linux', { license: 'MPL-2.0' });
    pkg(nm, 'other', { license: 'MPL-2.0' });
    pkg(nm, 'tool-b', { license: 'GPL-3.0-only' });
    const ex = [
      { package: 'tool-a*', licence: 'MPL-2.0', reason: 'dev only' },
      { package: 'tool-b', licence: 'MPL-2.0', reason: 'wrong licence' },
    ];
    const r = checkLicences(nm, ALLOWED, ex);
    expect(r.excepted.map((e) => e.name).sort()).toEqual(['tool-a', 'tool-a-linux']);
    expect(r.failures.map((f) => f.name).sort()).toEqual(['other', 'tool-b']);
  });
});
