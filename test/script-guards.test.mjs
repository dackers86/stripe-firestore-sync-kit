import { spawnSync } from 'node:child_process';
import { symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { withoutGitEnv } from '../scripts/check-empty-files.mjs';
import { isMain } from '../scripts/is-main.mjs';
import { cleanUp, run, twoPaths } from './support/two-paths.mjs';

afterAll(cleanUp);

describe('isMain', () => {
  it('is true for the file named by argv, by a resolved path or through a symbolic link, and false otherwise', () => {
    const { real, link } = twoPaths();
    const file = join(real, 'scripts', 'is-main.mjs');
    const url = pathToFileURL(file).href;
    expect(isMain(url, file)).toBe(true);
    expect(isMain(url, join(link, 'scripts', 'is-main.mjs'))).toBe(true);
    expect(isMain(url, join(link, 'scripts', '..', 'scripts', 'is-main.mjs'))).toBe(true);
    expect(isMain(url, join(real, 'scripts', 'other.mjs'))).toBe(false);
    expect(isMain(url, undefined)).toBe(false);
    expect(isMain(url, '')).toBe(false);
  });
});

describe('scripts started through a symbolic link do what they do from the real path', () => {
  const secret = ['sk', 'live', 'A1b2C3d4E5f6G7h8I9j0K1l2'].join('_');
  const cases = [
    ['check-empty-files.mjs', [], { 'okf/log.md': '', 'a.md': 'x' }, 1, 'okf/log.md is empty'],
    ['scan-secrets.mjs', [], { 'leak.txt': `key ${secret}\n` }, 1, 'leak.txt:1 stripe-key'],
    ['ttl-policy.mjs', [], { 'a.md': 'x' }, 2, 'usage: ttl-policy.mjs'],
    [
      'ttl-policy.mjs',
      ['command', '--project', 'demo-project'],
      { 'a.md': 'x' },
      0,
      'gcloud firestore fields ttls update',
    ],
    ['smoke-checkout.mjs', [], { 'a.md': 'x' }, null, 'smoke'],
    ['check-pack.mjs', [], { 'a.md': 'x' }, 2, 'pack:check'],
    ['check-licences.mjs', [], { 'a.md': 'x' }, null, ''],
  ];
  it.each(cases)(
    '%s %j',
    (script, args, files, code, expected) => {
      const { real, link } = twoPaths(files);
      const direct = run(real, script, args);
      const linked = run(link, script, args);
      expect(
        `${direct.out}${direct.err}`,
        'the script prints something from the real path',
      ).toContain(expected);
      expect(linked).toEqual(direct);
      if (code !== null) expect(linked.code).toBe(code);
    },
    180_000,
  );
});

describe('an entry point that works however the script is named', () => {
  it('runs the empty-file check by a relative path, an absolute path, a symbolic link to the repository and a symbolic link to the scripts directory', () => {
    const { real, link } = twoPaths({ 'okf/log.md': '' });
    const scriptsLink = join(real, '..', 'scripts-link');
    symlinkSync(join(real, 'scripts'), scriptsLink);
    const expected = { code: 1, text: 'okf/log.md is empty' };
    const attempts = [
      ['relative', real, ['scripts/check-empty-files.mjs']],
      ['absolute', real, [join(real, 'scripts', 'check-empty-files.mjs')]],
      ['link to the repository', link, [join(link, 'scripts', 'check-empty-files.mjs')]],
      ['relative through the link', link, ['scripts/check-empty-files.mjs']],
      ['link to the scripts directory', real, [join(scriptsLink, 'check-empty-files.mjs')]],
    ];
    for (const [label, cwd, argv] of attempts) {
      const r = spawnSync(process.execPath, argv, { cwd, encoding: 'utf8', env: withoutGitEnv() });
      expect(r.status, label).toBe(expected.code);
      expect(r.stderr, label).toContain(expected.text);
    }
  });
});
