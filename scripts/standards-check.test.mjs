import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkCommit, checkBranch } from './standards-check.mjs';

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
