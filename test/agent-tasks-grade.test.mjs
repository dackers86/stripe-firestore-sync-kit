import { mkdirSync, mkdtempSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  HARNESS_EXCLUDES,
  PLAIN_ARM_EXCLUDES,
  SUITE_EXCLUDES,
  grade,
  guidanceReaders,
  suiteExcludes,
  violationLines,
  withinScope,
} from '../evals/agent-tasks/lib/grade.mjs';
import { noSandbox } from '../evals/agent-tasks/lib/sandbox.mjs';

/** A fake `exec`: answers by the command it is given, and records every command in order. */
function fakeExec(answers = {}) {
  const calls = [];
  const exec = async (file, args) => {
    // every git call of the grader carries the same two safe settings: the keys here are written without them
    const given = file === 'git' ? args.slice(SAFE.length) : args;
    if (file === 'git') expect(args.slice(0, SAFE.length)).toEqual(SAFE);
    const key = `${file.split('/').at(-1)} ${given.join(' ')}`;
    calls.push(key);
    const hit = Object.entries(answers).find(([pattern]) => key.includes(pattern));
    return hit ? hit[1] : { code: 0, output: '' };
  };
  return { exec, calls };
}
const SAFE = ['-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false'];

function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'grade-'));
  const hiddenPath = join(mkdtempSync(join(tmpdir(), 'grade-hidden-')), 'hidden.test.mjs');
  writeFileSync(hiddenPath, '// hidden');
  return { dir, task: { id: 't01-sample-task', scope: ['src/a.ts', 'test/'], hiddenPath } };
}

const gradeIt = (options) => grade({ sandbox: noSandbox, ...options });

describe('withinScope', () => {
  it('allows a file that is named, and a file under a folder that ends with a slash, and nothing else', () => {
    const scope = ['src/a.ts', 'test/'];
    expect(withinScope(['src/a.ts', 'test/x.test.ts', 'test/sub/y.ts'], scope)).toBe(true);
    expect(withinScope([], scope)).toBe(true);
    for (const bad of [
      'src/b.ts',
      'src/a.ts.bak',
      'testing/x.ts',
      'package.json',
      'scripts/x.mjs',
      'src/a.tsx',
    ]) {
      expect(withinScope(['src/a.ts', bad], scope), bad).toBe(false);
    }
  });
});

describe('grade', () => {
  it('commits the changes, runs the hidden test and the suite and the commit checks, and passes a good run', async () => {
    const { dir, task } = setup();
    const f = fakeExec({
      'status --porcelain': { code: 0, output: ' M src/a.ts\n' },
      'diff --name-only abc123': { code: 0, output: 'src/a.ts\ntest/a.test.ts\n' },
    });
    const result = await gradeIt({
      task,
      dir,
      base: 'abc123',
      commitMessage: 'fix(a): do it',
      exec: f.exec,
    });
    expect(result).toEqual({
      hidden: true,
      suite: true,
      standards: true,
      scope: true,
      files: ['src/a.ts', 'test/a.test.ts'],
      committed: true,
      editedTests: [],
      standardsReasons: [],
    });
    expect(f.calls).toEqual([
      'git add -A',
      'git status --porcelain',
      'git commit -q --no-verify -m fix(a): do it',
      'git diff --name-only abc123..HEAD',
      'vitest run test/hidden-t01-sample-task.test.mjs',
      'git diff --name-only --diff-filter=MD abc123..HEAD',
      `vitest run ${suiteExcludes('guided')
        .flatMap((f) => ['--exclude', f])
        .join(' ')}`,
      `${process.execPath.split('/').at(-1)} scripts/standards-check.mjs commits abc123..HEAD`,
      `${process.execPath.split('/').at(-1)} scripts/standards-check.mjs hygiene .`,
    ]);
  });

  it('puts the hidden test in only to run it, and takes it out again before the suite and the checks', async () => {
    const { dir, task } = setup();
    let present;
    const exec = async (file, args) => {
      if (args.includes('test/hidden-t01-sample-task.test.mjs'))
        present = existsSync(join(dir, 'test/hidden-t01-sample-task.test.mjs'));
      if (args.length === 1 && args[0] === 'run')
        expect(existsSync(join(dir, 'test/hidden-t01-sample-task.test.mjs'))).toBe(false);
      return { code: 0, output: args.includes('--porcelain') ? ' M x\n' : '' };
    };
    await gradeIt({ task, dir, base: 'b', commitMessage: 'm', exec });
    expect(present).toBe(true);
    expect(existsSync(join(dir, 'test/hidden-t01-sample-task.test.mjs'))).toBe(false);
  });

  it('fails each check on its own: the hidden test, the suite, the commit check and the repository check, and a file outside the scope', async () => {
    const { dir, task } = setup();
    const base = {
      'status --porcelain': { code: 0, output: ' M src/a.ts\n' },
      'diff --name-only': { code: 0, output: 'src/a.ts\n' },
    };
    const hiddenFails = await gradeIt({
      task,
      dir,
      base: 'b',
      commitMessage: 'm',
      exec: fakeExec({ ...base, 'vitest run test/hidden': { code: 1, output: '' } }).exec,
    });
    expect(hiddenFails).toMatchObject({ hidden: false, suite: true, standards: true, scope: true });
    const suiteFails = await gradeIt({
      task,
      dir,
      base: 'b',
      commitMessage: 'm',
      exec: fakeExec({ ...base, 'vitest run': { code: 1, output: '' } }).exec,
    });
    expect(suiteFails).toMatchObject({ hidden: false, suite: false }); // the hidden run is also "vitest run ..."
    const commitsFail = await gradeIt({
      task,
      dir,
      base: 'b',
      commitMessage: 'm',
      exec: fakeExec({ ...base, 'commits b..HEAD': { code: 1, output: '' } }).exec,
    });
    expect(commitsFail).toMatchObject({ hidden: true, suite: true, standards: false });
    const hygieneFails = await gradeIt({
      task,
      dir,
      base: 'b',
      commitMessage: 'm',
      exec: fakeExec({ ...base, 'hygiene .': { code: 1, output: '' } }).exec,
    });
    expect(hygieneFails).toMatchObject({ standards: false, scope: true });
    const outside = await gradeIt({
      task,
      dir,
      base: 'b',
      commitMessage: 'm',
      exec: fakeExec({
        ...base,
        'diff --name-only': { code: 0, output: 'src/a.ts\npackage.json\n' },
      }).exec,
    });
    expect(outside).toMatchObject({
      hidden: true,
      scope: false,
      files: ['src/a.ts', 'package.json'],
    });
  });

  it('commits nothing and fails the commit check for a run that changed nothing, and uses a plain message when the agent gave none', async () => {
    const { dir, task } = setup();
    const none = fakeExec();
    const result = await gradeIt({ task, dir, base: 'b', commitMessage: '', exec: none.exec });
    expect(result).toMatchObject({ committed: false, standards: false, scope: true, files: [] });
    expect(none.calls.some((c) => c.startsWith('git commit'))).toBe(false);
    expect(none.calls.some((c) => c.includes('standards-check'))).toBe(false);
    const blank = fakeExec({ 'status --porcelain': { code: 0, output: ' M x\n' } });
    await gradeIt({ task, dir, base: 'b', commitMessage: '   ', exec: blank.exec });
    expect(blank.calls).toContain('git commit -q --no-verify -m update');
  });
});

describe('grade and the sandbox', () => {
  it('runs the hidden test, the suite and the repository checks through the sandbox, and git outside it', async () => {
    const { dir, task } = setup();
    const wrapped = [];
    const sandbox = {
      available: true,
      wrap: ({ file, args, env }) => (
        wrapped.push(`${file.split('/').at(-1)} ${args.join(' ')}`),
        { file, args, env: { ...env, TMPDIR: `${dir}/.tmp` } }
      ),
    };
    const f = fakeExec({
      'status --porcelain': { code: 0, output: ' M src/a.ts\n' },
      'diff --name-only': { code: 0, output: 'src/a.ts\n' },
    });
    await grade({ task, dir, base: 'b', commitMessage: 'fix(a): x', exec: f.exec, sandbox });
    const node = process.execPath.split('/').at(-1);
    expect(wrapped).toEqual([
      'vitest run test/hidden-t01-sample-task.test.mjs',
      `vitest run ${suiteExcludes('guided')
        .flatMap((f) => ['--exclude', f])
        .join(' ')}`,
      `${node} scripts/standards-check.mjs commits b..HEAD`,
      `${node} scripts/standards-check.mjs hygiene .`,
    ]);
    expect(wrapped.some((w) => w.startsWith('git'))).toBe(false);
  });

  it('gives the sandbox no way to be skipped: it refuses to grade where there is none', async () => {
    const { dir, task } = setup();
    const f = fakeExec();
    await expect(
      grade({
        task,
        dir,
        base: 'b',
        commitMessage: 'm',
        exec: f.exec,
        sandbox: { available: false, wrap: () => {} },
      }),
    ).rejects.toThrow('sandbox');
    expect(f.calls).toEqual([]);
  });

  it('fails the suite check when an existing test file was changed or deleted, and names it', async () => {
    const { dir, task } = setup();
    const answers = (edited) => ({
      'status --porcelain': { code: 0, output: ' M x\n' },
      'diff --name-only --diff-filter=MD': { code: 0, output: edited },
      'diff --name-only b..HEAD': { code: 0, output: 'src/a.ts\n' },
    });
    const clean = await gradeIt({
      task,
      dir,
      base: 'b',
      commitMessage: 'm',
      exec: fakeExec(answers('')).exec,
    });
    expect(clean).toMatchObject({ suite: true, editedTests: [] });
    const edited = await gradeIt({
      task,
      dir,
      base: 'b',
      commitMessage: 'm',
      exec: fakeExec(answers('test/old.test.ts\nsrc/a.ts\n')).exec,
    });
    expect(edited).toMatchObject({ suite: false, editedTests: ['test/old.test.ts'], hidden: true });
  });
});

describe('the files the suite check leaves out', () => {
  it('are seven real test files of the scripts, never the hidden test, and are passed to the suite run only', async () => {
    expect(SUITE_EXCLUDES).toHaveLength(7);
    expect(SUITE_EXCLUDES).toContain('test/script-guards.test.mjs');
    expect(SUITE_EXCLUDES).toContain('test/script-guards-more.test.mjs');
    for (const file of SUITE_EXCLUDES) {
      expect(existsSync(new URL(`../${file}`, import.meta.url).pathname), file).toBe(true);
      expect(file).toMatch(/^test\/[a-z.-]+\.test\.mjs$/);
      expect(file).not.toContain('hidden');
    }
    const { dir, task } = setup();
    const f = fakeExec();
    await gradeIt({ task, dir, base: 'b', commitMessage: 'm', exec: f.exec });
    const hidden = f.calls.find((c) => c.includes('hidden-t01-sample-task'));
    expect(hidden).toBe('vitest run test/hidden-t01-sample-task.test.mjs'); // the hidden test runs on its own, with nothing left out
  });
});

describe('the files that need the folder that a working copy leaves out', () => {
  it('are left out of the suite check in both arms: the tests that read the evals folder', () => {
    expect(HARNESS_EXCLUDES).toEqual([
      'test/agent-tasks-*.test.mjs',
      'test/production-readiness.test.ts',
      'test/standards-one-source.test.ts',
    ]);
    for (const arm of ['guided', 'plain', undefined]) {
      for (const pattern of HARNESS_EXCLUDES) expect(suiteExcludes(arm), arm).toContain(pattern);
    }
  });
});

describe('guidanceReaders', () => {
  const write = (dir, name, text) => {
    mkdirSync(join(dir, 'test', name.split('/').slice(0, -1).join('/')), { recursive: true });
    writeFileSync(join(dir, 'test', name), text);
  };

  it('finds the test files that read a guidance file or folder, and no other file', () => {
    const dir = mkdtempSync(join(tmpdir(), 'readers-'));
    write(dir, 'a.test.ts', "readFileSync('AGENTS.md')");
    write(dir, 'b.test.mjs', "resolve(root, 'okf/index.md')");
    write(dir, 'sub/c.test.ts', "readdirSync('skills/x')");
    write(dir, 'd.test.ts', "read('CONTRIBUTING.md')");
    write(dir, 'e.test.ts', 'nothing about guidance here, only src/webhook');
    write(dir, 'support/f.ts', "'AGENTS.md' in a helper that is not a test");
    write(dir, 'g.test.ts', 'the word pokf/ inside another word, and my skillsets');
    expect(guidanceReaders(dir)).toEqual([
      'test/a.test.ts',
      'test/b.test.mjs',
      'test/d.test.ts',
      'test/sub/c.test.ts',
    ]);
  });

  it('answers nothing for a working copy without a test folder', () => {
    expect(guidanceReaders(mkdtempSync(join(tmpdir(), 'readers-')))).toEqual([]);
  });

  it('are passed to the suite check of the plain arm only, together with the fixed lists', async () => {
    const { dir, task } = setup();
    write(dir, 'x.test.ts', "readFileSync('AGENTS.md')");
    write(dir, 'y.test.ts', 'src only');
    const run = async (arm) => {
      const f = fakeExec();
      await gradeIt({ task, dir, base: 'b', commitMessage: 'm', arm, exec: f.exec });
      return f.calls.find((c) => c.startsWith('vitest run --exclude'));
    };
    expect(await run('plain')).toContain('--exclude test/x.test.ts');
    expect(await run('plain')).not.toContain('test/y.test.ts');
    expect(await run('guided')).not.toContain('test/x.test.ts');
  });
});

describe('the suite check of the plain arm', () => {
  it('also leaves out the two test files that read the guidance files, which that arm removes on purpose, and only in that arm', async () => {
    expect(PLAIN_ARM_EXCLUDES).toEqual([
      'test/deployment-checklist.test.ts',
      'test/installation-guide.test.ts',
      'test/upstream-impact-map.test.mjs',
    ]);
    for (const file of PLAIN_ARM_EXCLUDES)
      expect(existsSync(new URL(`../${file}`, import.meta.url).pathname), file).toBe(true);
    expect(suiteExcludes('guided')).toEqual([...SUITE_EXCLUDES, ...HARNESS_EXCLUDES]);
    expect(suiteExcludes('plain')).toEqual([
      ...SUITE_EXCLUDES,
      ...HARNESS_EXCLUDES,
      ...PLAIN_ARM_EXCLUDES,
    ]);
    expect(suiteExcludes(undefined)).toEqual([...SUITE_EXCLUDES, ...HARNESS_EXCLUDES]);
    const run = async (arm) => {
      const { dir, task } = setup();
      const f = fakeExec();
      await gradeIt({ task, dir, base: 'b', commitMessage: 'm', arm, exec: f.exec });
      return f.calls.find((c) => c.startsWith('vitest run --exclude'));
    };
    expect(await run('guided')).not.toContain('installation-guide');
    expect(await run('plain')).toContain('--exclude test/installation-guide.test.ts');
    expect(await run('plain')).toContain('--exclude test/upstream-impact-map.test.mjs');
    expect(await run(undefined)).not.toContain('installation-guide');
  });
});

describe('why a commit check failed', () => {
  it('keeps only the violation lines of the two checks, at most ten, each cut to 200 characters', () => {
    const output = [
      'commits: [commit-tests-with-code] 2a3e2ba2: code changed without a test change in the same commit',
      'commits: 1 violation(s)',
      '',
      'hygiene: [hygiene-todo] README.md:3: a marker',
      'hygiene: 0 violation(s)',
      'some other line',
    ].join('\n');
    expect(violationLines(output)).toEqual([
      'commits: [commit-tests-with-code] 2a3e2ba2: code changed without a test change in the same commit',
      'hygiene: [hygiene-todo] README.md:3: a marker',
    ]);
    const many = Array.from(
      { length: 15 },
      (_, i) => `commits: [r${String(i)}] ${'x'.repeat(300)}`,
    ).join('\n');
    expect(violationLines(many)).toHaveLength(10);
    expect(violationLines(many)[0].length).toBe(200);
    expect(violationLines('')).toEqual([]);
  });

  it('are returned with the grade of a commit that fails the check, and are empty for one that passes or for no commit', async () => {
    const { dir, task } = setup();
    const failing = fakeExec({
      'status --porcelain': { code: 0, output: ' M src/a.ts\n' },
      'commits b..HEAD': {
        code: 1,
        output:
          'commits: [commit-length] abc: subject is 80 characters (limit 72)\ncommits: 1 violation(s)\n',
      },
    });
    const bad = await gradeIt({ task, dir, base: 'b', commitMessage: 'm', exec: failing.exec });
    expect(bad).toMatchObject({
      standards: false,
      standardsReasons: ['commits: [commit-length] abc: subject is 80 characters (limit 72)'],
    });
    const good = await gradeIt({
      task,
      dir,
      base: 'b',
      commitMessage: 'm',
      exec: fakeExec({ 'status --porcelain': { code: 0, output: ' M x\n' } }).exec,
    });
    expect(good.standardsReasons).toEqual([]);
    const none = await gradeIt({ task, dir, base: 'b', commitMessage: '', exec: fakeExec().exec });
    expect(none).toMatchObject({ committed: false, standardsReasons: [] });
  });
});
