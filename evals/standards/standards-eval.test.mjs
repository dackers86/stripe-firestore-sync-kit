import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
const here = dirname(fileURLToPath(import.meta.url));
const { cases } = JSON.parse(readFileSync(join(here, 'cases.json'), 'utf8'));

test('the case set is well formed: unique ids, both kinds, reference files all exist', () => {
  assert.equal(new Set(cases.map((c) => c.id)).size, cases.length);
  assert.ok(cases.some((c) => c.kind === 'report') && cases.some((c) => c.kind === 'history'));
  for (const c of cases.filter((x) => x.kind === 'history')) {
    const names = new Set(c.files.map((f) => f.path));
    for (const cm of c.reference.commits) for (const f of cm.files) assert.ok(names.has(f), f);
  }
});
