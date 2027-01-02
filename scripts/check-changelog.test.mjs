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

test('a generated version section above Unreleased notes fails', () => {
  const text =
    '# Changelog\n\n## [0.0.3](https://example.test/compare) (2026-01-01)\n\n### Features\n\n- x\n\n## [Unreleased]\n\n### Added\n\n- real note\n';
  const problems = checkChangelog(text);
  assert.equal(problems.length, 1);
  assert.match(problems[0], /above/);
});

test('a version section above an empty Unreleased section passes', () => {
  const text = '# Changelog\n\n## [Unreleased]\n\n## [0.0.3] - 2026-01-01\n\n- x\n';
  assert.deepEqual(checkChangelog(text), []);
  const empty = '# Changelog\n\n## 0.0.3\n\n- x\n\n## [Unreleased]\n';
  assert.deepEqual(checkChangelog(empty), []);
});

test('Unreleased notes under a version section that sits below them pass', () => {
  assert.deepEqual(
    checkChangelog('## [Unreleased]\n\n- note\n\n## [0.0.2] - 2026-01-01\n\n- old\n'),
    [],
  );
});

test('a Breaking entry in Unreleased without an Upgrade notes block fails', () => {
  const text =
    '# Changelog\n\n## [Unreleased]\n\n### Changed\n\n- **Breaking for a custom store:** x\n\n## [0.0.2]\n';
  const problems = checkChangelog(text);
  assert.equal(problems.length, 1);
  assert.match(problems[0], /Upgrade notes/);
});

test('a Breaking entry with an Upgrade notes block passes', () => {
  const text =
    '# Changelog\n\n## [Unreleased]\n\n### Changed\n\n- **Breaking for a custom store:** x\n\n### Upgrade notes\n\n- y\n\n## [0.0.2]\n';
  assert.deepEqual(checkChangelog(text), []);
});

test('an Upgrade notes block is not needed when nothing is marked Breaking', () => {
  assert.deepEqual(checkChangelog('## [Unreleased]\n\n- note\n\n## [0.0.2]\n'), []);
});

test('a Breaking entry of an earlier version needs nothing in Unreleased', () => {
  assert.deepEqual(
    checkChangelog('## [Unreleased]\n\n- note\n\n## [0.0.2]\n\n- **Breaking for x:** y\n'),
    [],
  );
});
