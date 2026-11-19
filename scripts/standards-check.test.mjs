import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { createHash } from 'node:crypto';
import {
  checkCommit,
  checkBranch,
  checkPr,
  checkTerms,
  checkSecrets,
  checkRepo,
} from './standards-check.mjs';

// Fake secrets are built at run time so no secret scanner sees one in a file.
const FAKE = {
  stripe: 'sk_' + 'test_abcdefghijklmnop',
  live: 'sk_' + 'live_abcdefghijklmnop',
  whsec: 'whsec' + '_abcdefghijklmnop',
  pem: '-----BEGIN ' + 'PRIVATE KEY-----',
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
  assert.ok(has(checkCommit('fix: x\n\nCo-authored-by: Someone <a@b.c>'), 'bot-attribution'));
  assert.ok(has(checkCommit('fix: ask the model to retry'), 'ok') === false);
  assert.ok(has(checkCommit('feat: add retry (generated with Claude)'), 'tool-or-model-name'));
  assert.ok(has(checkCommit('docs: note slice 3 is cleared by review'), 'slice-or-sprint-label'));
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
test('internal notes are kept off GitHub: slice labels, review chatter, internal paths, agent attribution', () => {
  for (const [text, id] of [
    ['Part of slice 4 of the work.', 'slice-or-sprint-label'],
    ['Cleared by the quality review.', 'review-chatter'],
    ['See ~/OpenBot/Shared/JobSearch/ops/x.md', 'internal-path'],
    ['Co-authored-by: bot', 'bot-attribution'],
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
      checkTerms('Thanks to the Chief of Staff for the go.', { terms: ['chief of staff'] }),
      'private-term',
    ),
  );
  const h = createHash('sha256').update('lead developer').digest('hex');
  assert.ok(
    has(checkTerms('The Lead Developer pushed it.', { hashTerms: new Set([h]) }), 'hashed-term'),
  );
  assert.deepEqual(checkTerms('The developer pushed it.', { hashTerms: new Set([h]) }), []);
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
