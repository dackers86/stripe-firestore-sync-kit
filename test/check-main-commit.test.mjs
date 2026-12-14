import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { run } from '../scripts/check-main-commit.mjs';
import { withoutGitEnv } from '../scripts/git-env.mjs';

const scratch = mkdtempSync(join(tmpdir(), 'main-commit-'));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

const PLAIN = 'feat: x\n\nWhy it changed.';
// hygiene-allow: H4 the test commits the line that the check looks for, so the word is needed
const WITH_LINE = `${PLAIN}\n\nCo-authored-by: Someone <someone@example.invalid>`;

/** A repository on `branch` whose commits have the given messages, oldest first. */
function repository(messages, branch = 'main') {
  const root = mkdtempSync(join(scratch, 'repo-'));
  const git = (...args) => execFileSync('git', args, { cwd: root, env: withoutGitEnv() });
  git('init', '-q', '-b', branch);
  for (const message of messages) {
    git(
      '-c',
      'user.name=t',
      '-c',
      'user.email=t@example.invalid',
      '-c',
      'commit.gpgsign=false',
      'commit',
      '-q',
      '--allow-empty',
      '--no-verify',
      '-m',
      message,
    );
  }
  return root;
}

/** The exit code, with the output kept out of the test report. */
function check(root, env = {}) {
  const quiet = ['log', 'error'].map((name) =>
    vi.spyOn(console, name).mockImplementation(() => {}),
  );
  try {
    return run({ root, env: { PATH: process.env.PATH, ...env } });
  } finally {
    for (const spy of quiet) spy.mockRestore();
  }
}

const actions = (ref) => ({ GITHUB_ACTIONS: 'true', GITHUB_REF: ref });

describe('the newest commit on main', () => {
  it('fails with a co-author line and passes without it', () => {
    expect(check(repository([PLAIN, WITH_LINE]))).toBe(1);
    expect(check(repository([PLAIN]))).toBe(0);
  });

  it('is the only one read', () => {
    expect(check(repository([WITH_LINE, PLAIN]))).toBe(0);
  });

  it('is read in a shallow checkout', () => {
    const origin = repository([PLAIN, WITH_LINE]);
    const clone = join(scratch, 'shallow');
    execFileSync('git', ['clone', '-q', '--depth', '1', `file://${origin}`, clone], {
      env: withoutGitEnv(),
    });
    expect(check(clone, actions('refs/heads/main'))).toBe(1);
  });

  it('is not looked for on another branch or in a pull request run', () => {
    expect(check(repository([WITH_LINE], 'work'))).toBe(0);
    expect(check(repository([WITH_LINE]), actions('refs/pull/1/merge'))).toBe(0);
  });

  it('cannot pass when the history cannot be read', () => {
    expect(check(scratch, actions('refs/heads/main'))).toBe(2);
  });
});
