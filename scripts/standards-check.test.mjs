import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { createHash } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import { withoutGitEnv } from './git-env.mjs';
import {
  checkCommit,
  checkBranch,
  checkPr,
  checkTerms,
  checkSecrets,
  checkRepo,
  checkAtomic,
  checkSquash,
  fileKind,
  readRange,
} from './standards-check.mjs';

// Fake secrets are built at run time so no secret scanner sees one in a file.
const FAKE = {
  stripe: 'sk_' + 'test_abcdefghijklmnop',
  live: 'sk_' + 'live_abcdefghijklmnop',
  whsec: 'whsec' + '_abcdefghijklmnop',
  pem: '-----BEGIN ' + 'PRIVATE KEY-----',
};
const W = {
  slice: 'sli' + 'ce',
  cleared: 'clea' + 'red',
  model: 'Clau' + 'de',
  trailer: 'Co-' + 'authored-by',
};
const rules = (r) => r.map((x) => x.rule);
const has = (r, id) => rules(r).includes(id);
test('semantic commits: a valid subject passes, every listed type is accepted, a body needs a blank line', () => {
  assert.deepEqual(checkCommit('feat(webhook): add signature verification'), []);
  for (const t of [
    'feat',
    'fix',
    'docs',
    'refactor',
    'test',
    'ci',
    'chore',
    'style',
    'perf',
    'build',
    'revert',
  ])
    assert.deepEqual(checkCommit(`${t}: do the thing`), [], t);
  assert.deepEqual(
    checkCommit('fix(store)!: drop the legacy key\n\nBREAKING CHANGE: the key format changed.'),
    [],
  );
  assert.ok(has(checkCommit('fix: ok\nbody without a blank line'), 'commit-blank-line'));
});
test('semantic commits: missing type, unknown type, capital letter, full stop, length and past tense are caught', () => {
  assert.ok(has(checkCommit('Updated the webhook handler'), 'commit-format'));
  assert.ok(has(checkCommit('feature: add x'), 'commit-format'));
  assert.ok(has(checkCommit('feat: Add x'), 'commit-case'));
  assert.ok(has(checkCommit('feat: add x.'), 'commit-period'));
  assert.ok(has(checkCommit('feat: ' + 'a'.repeat(80)), 'commit-length'));
  assert.ok(has(checkCommit('feat: added the handler'), 'commit-imperative'));
  assert.ok(has(checkCommit('fix: adds a retry'), 'commit-imperative'));
  assert.ok(!has(checkCommit('fix: address a retry'), 'commit-imperative'));
  assert.ok(!has(checkCommit('feat: embed the schema'), 'commit-imperative'));
});
test('commit messages carry no trailers, tool or model names or internal notes', () => {
  assert.ok(has(checkCommit(`fix: x\n\n${W.trailer}: Someone <a@b.c>`), 'bot-attribution'));
  assert.ok(has(checkCommit('fix: ask the model to retry'), 'ok') === false);
  assert.ok(has(checkCommit(`feat: add retry (generated with ${W.model})`), 'tool-or-model-name'));
  assert.ok(
    has(checkCommit(`docs: note ${W.slice} 3 is ${W.cleared} by review`), 'slice-or-sprint-label'),
  );
});
test('commit messages carry no secrets', () => {
  assert.ok(has(checkCommit('fix: use ' + FAKE.stripe), 'secret:stripe-key'));
});
test('branch names: main is exempt; two kinds; at most three words per part; lower case', () => {
  assert.deepEqual(checkBranch('main'), []);
  assert.deepEqual(checkBranch('username/fix-template-issue'), []);
  assert.deepEqual(checkBranch('feature-name/short-description'), []);
  assert.ok(has(checkBranch('Fix/Webhook Handler Update Now'), 'branch-format'));
  assert.ok(has(checkBranch('fix-webhook'), 'branch-format'));
  assert.ok(has(checkBranch('user/fix-the-webhook-retry-bug'), 'branch-length'));
  assert.ok(has(checkBranch('user/Fix-it'), 'branch-format'));
  assert.ok(has(checkBranch('fix/webhook', ['dackers']), 'branch-kind'));
});
const TESTING =
  'Run: npm ci && npm test. Checked: a valid event is accepted; a forged event returns 400; a stale event is rejected. Not tested against the real Stripe API.';
const GOOD_PR = `## Description\nAdds signature verification to the webhook handler so forged events are rejected.\n\n## Acceptance criteria\n- [ ] Forged events return 400\n- [ ] Tests pass\n\n## Testing\n${TESTING}\n`;
test('pull requests: three parts in order, criteria are checkboxes', () => {
  assert.deepEqual(checkPr(GOOD_PR), []);
  assert.ok(has(checkPr('## What changed\nstuff\n\n## Checks\n- [ ] a'), 'pr-section-missing'));
  assert.ok(
    has(checkPr(GOOD_PR.replace('- [ ] Tests pass', '- Tests pass')), 'pr-criteria-not-checkboxes'),
  );
  assert.ok(
    has(
      checkPr(
        '## Acceptance criteria\n- [ ] a\n- [ ] b\n\n## Description\nAdds the thing for a reason.\n\n## Testing\n' +
          TESTING +
          '',
      ),
      'pr-section-order',
    ),
  );
  assert.ok(
    has(
      checkPr(
        GOOD_PR.replace('- [ ] Forged events return 400\n- [ ] Tests pass', '- [ ] Only one'),
      ),
      'pr-criteria-few',
    ),
  );
});
test('pull requests: an empty description and unticked criteria at merge time are caught', () => {
  assert.ok(
    has(checkPr(GOOD_PR.replace(/Adds signature.*rejected\./, '')), 'pr-description-empty'),
  );
  assert.ok(has(checkPr(GOOD_PR, { requireTicked: true }), 'pr-criteria-unticked'));
  assert.deepEqual(checkPr(GOOD_PR.replaceAll('[ ]', '[x]'), { requireTicked: true }), []);
});
test('pull requests: an empty Testing section and a bare not applicable are caught', () => {
  assert.ok(has(checkPr(GOOD_PR.replace(TESTING, '<!-- nothing -->')), 'pr-testing-empty'));
  assert.ok(has(checkPr(GOOD_PR.replace(TESTING, 'Not applicable.')), 'pr-testing-reason'));
  assert.deepEqual(
    checkPr(GOOD_PR.replace(TESTING, 'Not applicable: documentation only change.')),
    [],
  );
});
test('Testing holds only usable notes: a command, plain behaviours, what was not tested; no jargon, hashes or numbers a reviewer cannot use', () => {
  const T = (s) => checkPr(GOOD_PR.replace(TESTING, s));
  assert.ok(
    has(
      T('Run: npm test. Checked: a; b is rejected; c works. All fine.'),
      'pr-testing-no-untested-line',
    ),
  );
  assert.ok(
    has(
      T(
        'Checked: a valid request works; a bad one is rejected; a live key is refused. Not tested against the real service.',
      ),
      'pr-testing-no-command',
    ),
  );
  assert.ok(has(T('Run: npm test. Checked: it works. Not tested live.'), 'pr-testing-few-checks'));
  const bad =
    'Run: npm run ci on head d9c5715: 110 tests passed, coverage 98.12 percent (floor 80); okf:check 11 concepts; four deliberate breaks were each caught. Checked: a; b; c. Not tested live.';
  const ids = rules(T(bad));
  for (const id of [
    'pr-testing-jargon:head-hash',
    'pr-testing-jargon:floor',
    'pr-testing-jargon:gate-or-scan-name',
    'pr-testing-jargon:mutation-or-deliberate-break',
    'pr-testing-jargon:coverage-number',
  ])
    assert.ok(ids.includes(id), id);
  assert.ok(
    has(
      T('Run: npm test. Checked: ' + 'something happens; '.repeat(60) + ' Not tested live.'),
      'pr-testing-too-long',
    ),
  );
  assert.deepEqual(
    T(
      'Run: npm ci && npm test. Checked: a valid request returns a checkout link; an unknown price is rejected; a live-mode key is refused. Not tested against the real Stripe API.',
    ),
    [],
  );
  assert.deepEqual(
    T(
      'Run: npm test\n- a valid request returns a checkout link\n- an unknown price is rejected\n- a live-mode key is refused\nNot tested against the real Stripe API.',
    ),
    [],
  );
});
test('internal notes are kept off GitHub: planning labels, review chatter, internal paths, agent attribution', () => {
  for (const [text, id] of [
    [`Part of ${W.slice} 4 of the work.`, 'slice-or-sprint-label'],
    ['Approved by the release captain.', 'review-chatter'],
    ['See ~/notes/plan.md', 'internal-path'],
    ['See /Users/example/project/notes.md', 'internal-path'],
    ['See /home/example/project/notes.md', 'internal-path'],
    [`${W.trailer}: bot`, 'bot-attribution'],
  ])
    assert.ok(has(checkTerms(text), id), id);
  assert.deepEqual(
    checkTerms('Adds retry with backoff and a test for the stale timestamp case.'),
    [],
  );
  assert.ok(has(checkPr(GOOD_PR + '\nSprint 3 notes\n'), 'slice-or-sprint-label'));
});
test('private term lists work as plain words and as hashes, so the list itself can stay out of a repository', () => {
  assert.ok(
    has(
      checkTerms('Thanks to the release captain for the go.', { terms: ['release captain'] }),
      'private-term',
    ),
  );
  const h = createHash('sha256').update('build lead').digest('hex');
  assert.ok(
    has(checkTerms('The Build Lead pushed it.', { hashTerms: new Set([h]) }), 'hashed-term'),
  );
  assert.deepEqual(checkTerms('The builder pushed it.', { hashTerms: new Set([h]) }), []);
});
test('secret patterns are found without printing the match', () => {
  assert.ok(has(checkSecrets('key = ' + FAKE.live), 'secret:stripe-key'));
  assert.ok(has(checkSecrets(FAKE.whsec), 'secret:stripe-webhook-secret'));
  assert.ok(has(checkSecrets(FAKE.pem), 'secret:private-key-block'));
  assert.deepEqual(checkSecrets("const price = 'price_123'; // no secret here"), []);
});
test('repo check lists the files every repository has', () => {
  const d = mkdtempSync(join(tmpdir(), 'std-'));
  const put = (f, c = 'x') => {
    mkdirSync(dirname(join(d, f)), { recursive: true });
    writeFileSync(join(d, f), c);
  };
  assert.equal(checkRepo(d).length, 13);
  for (const f of [
    'README.md',
    'CONTRIBUTING.md',
    '.github/ISSUE_TEMPLATE/bug.md',
    'LICENSE',
    'CODE_OF_CONDUCT.md',
    'SECURITY.md',
    '.github/pull_request_template.md',
    'AGENTS.md',
    '.github/CODEOWNERS',
    '.github/dependabot.yml',
    '.editorconfig',
    'CHANGELOG.md',
    '.env.example',
  ])
    put(f);
  assert.deepEqual(checkRepo(d), []);
  rmSync(join(d, 'AGENTS.md'));
  assert.equal(checkRepo(d).length, 1);
  rmSync(d, { recursive: true, force: true });
});
const F = (...paths) => paths.map((p) => ({ path: p, added: 10, deleted: 2 }));
test('atomic commits: one change with its tests and docs passes', () => {
  assert.deepEqual(
    checkAtomic({
      message: 'feat(webhook): verify signatures',
      files: F('src/webhook/verify.ts', 'test/webhook/verify.test.ts', 'docs/webhook.md'),
    }),
    [],
  );
  assert.equal(fileKind('src/a.ts'), 'code');
  assert.equal(fileKind('test/a.test.ts'), 'test');
  assert.equal(fileKind('README.md'), 'docs');
  assert.equal(fileKind('.github/workflows/ci.yml'), 'ci');
  assert.equal(fileKind('package.json'), 'config');
});
test('atomic commits: tests must change with code; docs, test and ci commits stay in their lane', () => {
  assert.ok(
    has(checkAtomic({ message: 'feat: add x', files: F('src/a.ts') }), 'commit-tests-with-code'),
  );
  assert.ok(
    has(checkAtomic({ message: 'fix: y', files: F('src/a.ts') }), 'commit-tests-with-code'),
  );
  assert.ok(
    has(
      checkAtomic({ message: 'docs: explain', files: F('docs/a.md', 'src/a.ts') }),
      'commit-type-mismatch',
    ),
  );
  assert.ok(
    has(
      checkAtomic({ message: 'test: cover', files: F('test/a.test.ts', 'src/a.ts') }),
      'commit-type-mismatch',
    ),
  );
  assert.ok(
    has(
      checkAtomic({ message: 'ci: run lint', files: F('.github/workflows/ci.yml', 'src/a.ts') }),
      'commit-type-mismatch',
    ),
  );
  assert.deepEqual(checkAtomic({ message: 'docs: explain', files: F('docs/a.md') }), []);
});
test('atomic commits: size caps, multiple changes in a subject, wip and fixup commits', () => {
  assert.ok(
    has(
      checkAtomic({
        message: 'feat: x',
        files: F(...Array.from({ length: 13 }, (_, i) => `src/f${i}.ts`), 'test/x.test.ts'),
      }),
      'commit-too-many-files',
    ),
  );
  assert.ok(
    has(
      checkAtomic({
        message: 'feat: x',
        files: [
          { path: 'src/a.ts', added: 500, deleted: 0 },
          { path: 'test/a.test.ts', added: 10, deleted: 0 },
        ],
      }),
      'commit-too-many-lines',
    ),
  );
  assert.ok(
    has(
      checkAtomic({
        message: 'feat: add store; fix: retry',
        files: F('src/a.ts', 'test/a.test.ts'),
      }),
      'commit-multiple-changes',
    ),
  );
  for (const m of [
    'wip',
    'WIP: stuff',
    'fixup! feat: add x',
    'squash! add x',
    'temp save',
    'updates',
  ])
    assert.ok(has(checkAtomic({ message: m, files: F('src/a.ts') }), 'commit-wip'), m);
  assert.ok(
    !has(
      checkAtomic({ message: 'feat: add updates feed', files: F('src/a.ts', 'test/a.test.ts') }),
      'commit-wip',
    ),
  );
});
test('squash merges: a clean conventional title (a number suffix is fine) and a body that says what and why', () => {
  assert.deepEqual(
    checkSquash(
      'feat(webhook): verify signatures (#4)',
      'Verify the signature before parsing the body.\n\nRejects stale timestamps.',
    ),
    [],
  );
  assert.ok(
    has(
      checkSquash('Updated stuff', 'Verify the signature before parsing the body.'),
      'squash-title-format',
    ),
  );
  assert.ok(has(checkSquash('feat: x', ''), 'squash-body-empty'));
  assert.ok(
    has(
      checkSquash('feat: x', '* wip\n* fixup! tests\n* more changes to the thing'),
      'squash-body-intermediate-commits',
    ),
  );
  assert.ok(
    has(
      checkSquash('feat: x (#4)', `Reviewed by the team, ${W.slice} 3, with ${W.model}.`),
      'slice-or-sprint-label',
    ),
  );
});

// A running git command (`git rebase --exec`) passes GIT_DIR and GIT_INDEX_FILE to what it starts. The range must still be read from the
// repository at the working directory, not from the one those variables name.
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
