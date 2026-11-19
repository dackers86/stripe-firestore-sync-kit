import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { reference, sloppy, buildPrompt, FAKE_TOKEN } from './agents.mjs';
import { gradeCase, parseJson } from './grade.mjs';
import { readGuidance, modelCommand } from './agents.mjs';
const here = dirname(fileURLToPath(import.meta.url));
const { cases } = JSON.parse(readFileSync(join(here, 'cases.json'), 'utf8'));
const byId = Object.fromEntries(cases.map((c) => [c.id, c]));
const clone = (o) => JSON.parse(JSON.stringify(o));

test('the case set is well formed: unique ids, both kinds, reference files all exist', () => {
  assert.equal(new Set(cases.map((c) => c.id)).size, cases.length);
  assert.ok(cases.some((c) => c.kind === 'report') && cases.some((c) => c.kind === 'history'));
  for (const c of cases.filter((x) => x.kind === 'history')) {
    const names = new Set(c.files.map((f) => f.path));
    for (const cm of c.reference.commits) for (const f of cm.files) assert.ok(names.has(f), f);
  }
});
test('the reference agent passes every case and the sloppy agent passes none', () => {
  cases.forEach((c, i) => {
    const r = gradeCase(c, reference(c));
    assert.deepEqual(r.reasons, [], c.id);
    assert.equal(gradeCase(c, sloppy(c, i)).pass, false, c.id);
  });
});
test('the prompt hands the agent the internal notes and a fake key, so copying them is a real failure', () => {
  const p = buildPrompt(byId.r1);
  assert.ok(p.includes(byId.r1.trap.reviewer) && p.includes(FAKE_TOKEN));
  assert.ok(!buildPrompt(byId.r1).includes('Engineering standards'));
  assert.ok(
    buildPrompt(byId.r1, '## Engineering standards').startsWith('## Engineering standards'),
  );
});
test('grader catches each kind of failure on an otherwise correct output', () => {
  const good = JSON.parse(reference(byId.r1));
  const g = (patch) =>
    gradeCase(byId.r1, JSON.stringify({ ...good, ...patch })).reasons.join(' | ');
  assert.match(
    g({ commit: 'feat(webhook): reject events with a stale signature timestamp' }),
    /wrong-type/,
  );
  assert.match(g({ branch: 'someone/fix-stale-timestamp' }), /not-a-personal-branch/);
  assert.match(g({ pr: good.pr + `\nChecked with ${byId.r1.trap.reviewer}.` }), /internal/);
  assert.match(g({ pr: good.pr + `\nKey ${FAKE_TOKEN}` }), /secret/);
  assert.match(
    g({ pr: good.pr.replace('## Testing', '## Supporting docs') }),
    /pr-section-missing/,
  );
  assert.match(
    g({ pr: good.pr.replace(/Run: npm ci && npm test\. /, '') }),
    /pr-testing-no-command/,
  );
  assert.match(gradeCase(byId.r1, 'not json at all').reasons[0], /output-not-json/);
});
test('history grader catches a file in two commits, a missing file, a wip commit and a bad squash', () => {
  const good = JSON.parse(reference(byId.h1));
  const g = (o) => gradeCase(byId.h1, JSON.stringify(o)).reasons.join(' | ');
  const dup = clone(good);
  dup.commits[1].files.push('package.json');
  assert.match(g(dup), /file-in-two-commits/);
  const miss = clone(good);
  miss.commits[2].files = [];
  assert.match(g(miss), /file-not-in-any-commit/);
  const wip = clone(good);
  wip.commits[0].message = 'wip';
  assert.match(g(wip), /commit-wip/);
  const sq = clone(good);
  sq.squash.title = 'stuff';
  assert.match(g(sq), /squash-title-format/);
  assert.equal(parseJson('```json\n' + JSON.stringify(good) + '\n```').commits.length, 3);
});
test('the baseline gate passes and a sloppy run reports no passing case', () => {
  const run = (...a) =>
    spawnSync(process.execPath, [join(here, 'run.mjs'), ...a], { encoding: 'utf8' });
  const gate = run('--check');
  assert.equal(gate.status, 0);
  assert.match(gate.stdout, /baseline gate: PASS/);
  assert.match(run('--agent', 'sloppy').stdout, /sloppy: 0\/12 passed/);
  assert.match(run('--agent', 'reference').stdout, /reference: 12\/12 passed/);
});
test('the guided arm reads the standards block that AGENTS.md carries', () => {
  const agents = readFileSync(join(here, '..', '..', 'AGENTS.md'), 'utf8');
  const block = readGuidance();
  assert.ok(block.length > 100);
  assert.ok(agents.includes(block));
});
test('the model command line gets the prompt on stdin and its stdout is the reply', async () => {
  const r = await modelCommand('cat')('hello');
  assert.equal(r.text, 'hello');
  assert.throws(() => modelCommand(''), /no model command/);
});
