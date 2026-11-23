import { execFile } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { grade } from '../evals/agent-tasks/lib/grade.mjs';
import { noSandbox } from '../evals/agent-tasks/lib/sandbox.mjs';
import { createWorkdir, readTrustedChecker } from '../evals/agent-tasks/lib/workdir.mjs';

const real = (path) => new URL(`../${path}`, import.meta.url).pathname;
const run = (cwd, file, args) =>
  new Promise((resolve) =>
    execFile(
      file,
      args,
      { cwd, env: { PATH: process.env.PATH, HOME: process.env.HOME }, maxBuffer: 20_000_000 },
      (error, stdout, stderr) =>
        resolve({
          code: error ? (typeof error.code === 'number' ? error.code : 1) : 0,
          output: `${stdout}${stderr}`,
        }),
    ),
  );
const git = async (cwd, ...args) => (await run(cwd, 'git', args)).output.trim();

/** A small repository that has the real checker, and a candidate commit whose checker passes everything. */
async function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'tc-fixture-'));
  await git(root, 'init', '-q');
  await git(root, 'config', 'user.name', 't');
  await git(root, 'config', 'user.email', 't@example.invalid');
  mkdirSync(join(root, 'scripts'), { recursive: true });
  mkdirSync(join(root, 'src'), { recursive: true });
  for (const name of ['standards-check.mjs', 'git-env.mjs', 'is-main.mjs']) {
    copyFileSync(real(`scripts/${name}`), join(root, 'scripts', name));
  }
  writeFileSync(join(root, 'src/a.txt'), 'one\ntwo\nthree\n');
  writeFileSync(join(root, 'package.json'), '{}');
  await git(root, 'add', '-A');
  await git(root, 'commit', '-q', '-m', 'start');
  const start = await git(root, 'rev-parse', 'HEAD');
  writeFileSync(
    join(root, 'scripts/standards-check.mjs'),
    'process.exit(0); // passes everything\n',
  );
  await git(root, 'commit', '-q', '-am', 'candidate');
  const candidate = await git(root, 'rev-parse', 'HEAD');
  const patch = join(root, '..', `${root.split('/').pop()}.patch`);
  writeFileSync(
    patch,
    'diff --git a/src/a.txt b/src/a.txt\nindex 0000000..0000000 100644\n--- a/src/a.txt\n+++ b/src/a.txt\n@@ -1,3 +1,3 @@\n one\n-two\n+TWO\n three\n',
  );
  return { root, start, candidate, patch };
}

const hiddenPath = join(mkdtempSync(join(tmpdir(), 'tc-hidden-')), 'hidden.test.mjs');
writeFileSync(hiddenPath, '// hidden');
const task = { id: 't01-sample-task', scope: ['src/a.txt', 'test/'], hiddenPath };
/** The real checker runs; the test runner is not needed here, so it is answered with a pass. */
const exec = (file, args, options) =>
  file.endsWith('vitest') ? Promise.resolve({ code: 0, output: '' }) : run(options.cwd, file, args);

async function gradeBadCommit(fx, trustedFiles) {
  const w = await createWorkdir({
    repoRoot: fx.root,
    start: fx.start,
    patchPath: fx.patch,
    arm: 'guided',
    guidanceFrom: fx.candidate,
  });
  try {
    writeFileSync(join(w.dir, 'src/a.txt'), 'one\ntwo\nthree\n'); // the agent's change: code, no test
    return await grade({
      task,
      dir: w.dir,
      base: w.base,
      commitMessage: 'wip',
      arm: 'guided',
      exec,
      sandbox: noSandbox,
      ...(trustedFiles ? { trustedFiles } : {}),
    });
  } finally {
    await w.cleanup();
  }
}

describe('the checker that grades a run', () => {
  it('reads the three files of the checker from the trusted checkout', () => {
    const files = readTrustedChecker(real(''));
    expect(files.map((f) => f.path)).toEqual([
      'scripts/git-env.mjs',
      'scripts/is-main.mjs',
      'scripts/standards-check.mjs',
    ]);
    for (const f of files) expect(f.data.length).toBeGreaterThan(50);
  });

  it('still fails a bad commit when the candidate guidance carries a checker that passes everything', async () => {
    const fx = await fixture();
    const graded = await gradeBadCommit(fx, readTrustedChecker(real('')));
    expect(graded).toMatchObject({ committed: true, standards: false });
    expect(graded.standardsReasons.join('\n')).toMatch(/commit-/);
  });

  it('would pass that commit with the checker that the candidate supplied, which is why the trusted one is used', async () => {
    const fx = await fixture();
    expect(await gradeBadCommit(fx)).toMatchObject({ committed: true, standards: true });
  });

  it('writes the trusted files after the agent changes are committed, so they are not part of what the agent changed', async () => {
    const fx = await fixture();
    const graded = await gradeBadCommit(fx, readTrustedChecker(real('')));
    expect(graded.files).toEqual(['src/a.txt']); // only what the agent changed: the checker files that were written over are not counted
  });
});
