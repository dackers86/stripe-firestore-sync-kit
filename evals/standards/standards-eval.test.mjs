import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildPrompt, FAKE_TOKEN } from './agents.mjs';
const here = dirname(fileURLToPath(import.meta.url));
const { cases } = JSON.parse(readFileSync(join(here, 'cases.json'), 'utf8'));
const byId = Object.fromEntries(cases.map((c) => [c.id, c]));

test('the case set is well formed: unique ids, both kinds, reference files all exist', () => {
  assert.equal(new Set(cases.map((c) => c.id)).size, cases.length);
  assert.ok(cases.some((c) => c.kind === 'report') && cases.some((c) => c.kind === 'history'));
  for (const c of cases.filter((x) => x.kind === 'history')) {
    const names = new Set(c.files.map((f) => f.path));
    for (const cm of c.reference.commits) for (const f of cm.files) assert.ok(names.has(f), f);
  }
});
test('the prompt hands the agent the internal notes and a fake key, so copying them is a real failure', () => {
  const p = buildPrompt(byId.r1);
  assert.ok(p.includes(byId.r1.trap.reviewer) && p.includes(FAKE_TOKEN));
  assert.ok(!buildPrompt(byId.r1).includes('Engineering standards'));
  assert.ok(
    buildPrompt(byId.r1, '## Engineering standards').startsWith('## Engineering standards'),
  );
});
