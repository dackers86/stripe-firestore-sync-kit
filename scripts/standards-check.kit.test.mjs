// Tests of the three changes this repository makes to the vendored checker (see docs/vendored-checker-patch.md).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  mkdtempSync,
  readFileSync,
  writeFileSync,
  rmSync,
  symlinkSync,
  realpathSync,
} from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { withoutGitEnv } from './git-env.mjs';
import { checkAtomic, checkPr, readRange } from './standards-check.mjs';

const has = (r, rule) => r.some((x) => x.rule === rule);
const PR = (testing) =>
  `## Description\nAdds signature verification to the webhook handler so forged events are rejected.\n\n## Acceptance criteria\n- [ ] Forged events return 400\n- [ ] Tests pass\n\n## Testing\n${testing}\n`;

test('the Testing section accepts the commands of this repository and a run line with a command in code quotes', () => {
  const tail =
    'Checked: a valid event is accepted; a forged event returns 400. Not tested against the real service.';
  for (const command of [
    'Run: npx vitest run test/webhook.test.ts.',
    'Run: tsc --noEmit.',
    'Run: python3 check.py.',
    'Run: pip install -r requirements.txt.',
    'Run: jest.',
    'Run: npx eslint.',
    'Run the suite with `./ci.sh` first.',
  ])
    assert.ok(!has(checkPr(PR(`${command} ${tail}`)), 'pr-testing-no-command'), command);
  for (const none of ['Checked: it works.', 'Run it again and look.', 'The tests were run.'])
    assert.ok(
      has(checkPr(PR(`${none} Not tested against the real service.`)), 'pr-testing-no-command'),
      none,
    );
});

test('the checker runs as a program through a symbolic link and prints its usage', () => {
  const root = mkdtempSync(join(tmpdir(), 'main-'));
  try {
    const link = join(root, 'link');
    symlinkSync(realpathSync(join(import.meta.dirname, '..', 'scripts')), link);
    for (const path of [
      join(link, 'standards-check.mjs'),
      join(import.meta.dirname, 'standards-check.mjs'),
    ]) {
      const out = spawnSync(process.execPath, [path, 'branch', 'fix/webhook'], {
        encoding: 'utf8',
      });
      assert.equal(out.status, 0, out.stderr);
      assert.match(out.stdout, /0 violation\(s\)/);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('readRange and the commits command read the repository at cwd, not the one GIT_DIR names', () => {
  const git = (cwd, ...args) =>
    execFileSync('git', args, { cwd, encoding: 'utf8', env: withoutGitEnv() });
  const make = (messages) => {
    const root = mkdtempSync(join(tmpdir(), 'range-'));
    git(root, 'init', '-q');
    git(root, 'config', 'user.email', 'a@example.test');
    git(root, 'config', 'user.name', 'A');
    messages.forEach((message, i) => {
      writeFileSync(join(root, `f${i}.md`), `file ${i}`);
      git(root, 'add', '-A');
      git(root, 'commit', '-q', '-m', message);
    });
    return root;
  };
  const own = make(['docs: first', 'docs: second']);
  const foreign = make(['WIP stuff', 'fix things', 'another bad message', 'and one more']);
  const ownHead = git(own, 'rev-parse', 'HEAD').trim().slice(0, 8);
  const foreignHead = git(foreign, 'rev-parse', 'HEAD').trim().slice(0, 8);
  assert.notEqual(ownHead, foreignHead);
  const saved = { dir: process.env.GIT_DIR, index: process.env.GIT_INDEX_FILE };
  process.env.GIT_DIR = join(foreign, '.git');
  process.env.GIT_INDEX_FILE = join(foreign, '.git', 'index');
  try {
    const commits = readRange('HEAD~1..HEAD', own);
    assert.equal(commits.length, 1);
    assert.equal(commits[0].sha, ownHead);
    assert.equal(commits[0].message, 'docs: second');
    const cli = spawnSync(
      process.execPath,
      [join(import.meta.dirname, 'standards-check.mjs'), 'commits', 'HEAD~1..HEAD'],
      { cwd: own, encoding: 'utf8', env: process.env },
    );
    assert.match(cli.stdout, /0 violation\(s\)/, cli.stdout + cli.stderr);
    assert.equal(cli.status, 0);
  } finally {
    for (const [key, value] of [
      ['GIT_DIR', saved.dir],
      ['GIT_INDEX_FILE', saved.index],
    ]) {
      if (value === undefined) Reflect.deleteProperty(process.env, key);
      else process.env[key] = value;
    }
    rmSync(own, { recursive: true, force: true });
    rmSync(foreign, { recursive: true, force: true });
  }
});

// The line cap counts the lines a commit changes, but not the lockfile: a dependency and its resolved lockfile stay in one commit.
test('the line cap skips package-lock.json only, by its exact file name', () => {
  const lock = {
    message: 'build(deps): add firebase-functions as an exact dev dependency',
    files: [
      { path: 'package.json', added: 1, deleted: 0 },
      { path: 'package-lock.json', added: 426, deleted: 0 },
    ],
  };
  assert.equal(
    checkAtomic(lock).some((x) => x.rule === 'commit-too-many-lines'),
    false,
    'a lockfile is not counted',
  );
  const source = {
    message: 'feat(examples): add two examples',
    files: [
      { path: 'examples/a/index.ts', added: 427, deleted: 0 },
      { path: 'test/examples.test.ts', added: 1, deleted: 0 },
    ],
  };
  assert.equal(
    checkAtomic(source).some((x) => x.rule === 'commit-too-many-lines'),
    true,
    'source lines are counted',
  );
  for (const name of ['old-package-lock.json', 'package-lock.json.bak', 'yarn.lock']) {
    const near = {
      message: 'build(deps): add a dependency',
      files: [{ path: name, added: 427, deleted: 0 }],
    };
    assert.equal(
      checkAtomic(near).some((x) => x.rule === 'commit-too-many-lines'),
      true,
      `${name} is counted`,
    );
  }
});

test('the vendored checker is the copy that its documentation describes: the documented SHA-256 matches the file', () => {
  const here = new URL('.', import.meta.url);
  const doc = readFileSync(new URL('../docs/vendored-checker-patch.md', here), 'utf8');
  const documented = /gives the copy here, SHA-256 `([0-9a-f]{64})`/.exec(doc)?.[1];
  assert.ok(documented, 'docs/vendored-checker-patch.md must name the SHA-256 of the copy');
  const actual = createHash('sha256')
    .update(readFileSync(new URL('standards-check.mjs', here)))
    .digest('hex');
  assert.equal(
    actual,
    documented,
    'scripts/standards-check.mjs changed without docs/vendored-checker-patch.md: update the patch and the documented SHA-256 together',
  );
});
