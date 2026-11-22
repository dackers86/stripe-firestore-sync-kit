import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkChangelog, run } from './check-changelog.mjs';

test('one Unreleased heading passes, in either form', () => {
  assert.deepEqual(checkChangelog('# Changelog\n\n## [Unreleased]\n\n### Added\n\n- x\n'), []);
  assert.deepEqual(checkChangelog('# Changelog\n\n## Unreleased\n'), []);
  assert.deepEqual(checkChangelog('# Changelog\r\n\r\n## [Unreleased]\r\n'), []);
});

test('a changelog with no Unreleased heading fails', () => {
  const problems = checkChangelog('# Changelog\n\n## 1.0.0\n\n- x\n');
  assert.equal(problems.length, 1);
  assert.match(problems[0], /no "## \[Unreleased\]" heading/);
});

test('a heading that is not at level two does not count', () => {
  assert.equal(checkChangelog('# Unreleased\n\n### Unreleased\n').length, 1);
});

test('two Unreleased headings fail', () => {
  const problems = checkChangelog('## [Unreleased]\n\n## Unreleased\n');
  assert.equal(problems.length, 1);
  assert.match(problems[0], /2 Unreleased headings/);
});

test('run returns 0 for a good file and 1 for a bad or missing file', () => {
  const dir = mkdtempSync(join(tmpdir(), 'changelog-'));
  const lines = [];
  const out = (line) => lines.push(line);
  const err = (line) => lines.push(line);
  try {
    assert.equal(run({ root: dir, out, err }), 1, 'a missing file fails');
    writeFileSync(join(dir, 'CHANGELOG.md'), '## [Unreleased]\n');
    assert.equal(run({ root: dir, out, err }), 0);
    writeFileSync(join(dir, 'CHANGELOG.md'), '## 1.0.0\n');
    assert.equal(run({ root: dir, out, err }), 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  assert.ok(lines.some((line) => line.includes('check:changelog: CHANGELOG.md is missing')));
});
