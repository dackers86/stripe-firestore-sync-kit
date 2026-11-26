import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { withoutGitEnv } from '../scripts/git-env.mjs';
import { installHooks } from '../scripts/install-hooks.mjs';

const made = [];
afterAll(() => {
  for (const dir of made) rmSync(dir, { recursive: true, force: true });
});
const git = (cwd, ...args) =>
  spawnSync('git', args, { cwd, encoding: 'utf8', env: withoutGitEnv() });
const must = (cwd, ...args) =>
  execFileSync('git', args, { cwd, encoding: 'utf8', env: withoutGitEnv() }).trim();

/** A bare remote and a clone of it with one commit on main, already pushed. */
function setup() {
  const base = mkdtempSync(join(tmpdir(), 'main-guard-'));
  made.push(base);
  must(base, 'init', '-q', '--bare', '-b', 'main', 'remote.git');
  must(base, 'clone', '-q', 'remote.git', 'work');
  const work = join(base, 'work');
  must(work, 'config', 'user.email', 'a@example.test');
  must(work, 'config', 'user.name', 'A');
  commit(work, 'one');
  must(work, 'push', '-q', 'origin', 'HEAD:main');
  return { base, work, hooks: join(work, '.git', 'hooks') };
}
function commit(work, name) {
  writeFileSync(join(work, `${name}.txt`), name);
  must(work, 'add', '-A');
  must(work, 'commit', '-q', '-m', `docs: ${name}`);
}
const remoteHead = (s, ref) => git(join(s.base, 'remote.git'), 'rev-parse', ref).stdout.trim();

describe('the pre-push guard for main', () => {
  it('refuses a push to main, whatever the local branch, and leaves the remote unchanged', () => {
    const s = setup();
    installHooks({ root: s.work });
    const before = remoteHead(s, 'main');
    commit(s.work, 'two');
    for (const spec of ['HEAD:main', 'HEAD:refs/heads/main', 'main']) {
      const r = git(s.work, 'push', 'origin', spec);
      expect(r.status, spec).not.toBe(0);
      expect(r.stderr, spec).toContain('refused: a push to main');
    }
    expect(remoteHead(s, 'main')).toBe(before);
  });

  it('refuses deleting main, and a push of several branches when one of them is main', () => {
    const s = setup();
    installHooks({ root: s.work });
    commit(s.work, 'two');
    expect(git(s.work, 'push', 'origin', ':main').status).not.toBe(0);
    expect(git(s.work, 'push', 'origin', 'HEAD:side', 'HEAD:main').status).not.toBe(0);
    expect(git(join(s.base, 'remote.git'), 'rev-parse', '--verify', 'side').status).not.toBe(0);
  });

  it('allows a push of any other branch, also one whose name only begins like main', () => {
    const s = setup();
    installHooks({ root: s.work });
    commit(s.work, 'two');
    for (const spec of ['HEAD:feature/x', 'HEAD:main-notes', 'HEAD:release/main'])
      expect(git(s.work, 'push', '-q', 'origin', spec).status, spec).toBe(0);
  });

  it('keeps an existing pre-push hook: it still runs, gets the same input and arguments, and can still refuse', () => {
    const s = setup();
    const seen = join(s.base, 'seen.txt');
    writeFileSync(
      join(s.hooks, 'pre-push'),
      `#!/bin/sh\necho "args:$1" >> '${seen}'\ncat >> '${seen}'\ngrep -q blocked '${seen}' && exit 7\nexit 0\n`,
    );
    chmodSync(join(s.hooks, 'pre-push'), 0o755);
    installHooks({ root: s.work });
    commit(s.work, 'two');
    expect(git(s.work, 'push', '-q', 'origin', 'HEAD:side').status).toBe(0);
    const text = readFileSync(seen, 'utf8');
    expect(text).toContain('args:origin');
    expect(text).toContain('refs/heads/side');
    expect(git(s.work, 'push', 'origin', 'HEAD:blocked').status).not.toBe(0);
  });

  it('can be installed again without losing the earlier hook, and writes an executable file', () => {
    const s = setup();
    writeFileSync(join(s.hooks, 'pre-push'), '#!/bin/sh\nexit 0\n');
    chmodSync(join(s.hooks, 'pre-push'), 0o755);
    installHooks({ root: s.work });
    installHooks({ root: s.work });
    expect(readFileSync(join(s.hooks, 'pre-push.previous'), 'utf8')).toBe('#!/bin/sh\nexit 0\n');
    expect(statSync(join(s.hooks, 'pre-push')).mode & 0o111).not.toBe(0);
  });

  it('refuses to install over a second foreign hook, so that no hook is lost', () => {
    const s = setup();
    writeFileSync(join(s.hooks, 'pre-push'), '#!/bin/sh\nexit 0\n');
    installHooks({ root: s.work });
    writeFileSync(join(s.hooks, 'pre-push'), '#!/bin/sh\necho another\n');
    expect(() => installHooks({ root: s.work })).toThrow(/pre-push\.previous/);
    expect(readFileSync(join(s.hooks, 'pre-push'), 'utf8')).toContain('another');
  });

  it('installs into the hooks folder that git is configured to use', () => {
    const s = setup();
    const custom = join(s.base, 'custom-hooks');
    must(s.work, 'config', 'core.hooksPath', custom);
    installHooks({ root: s.work });
    commit(s.work, 'two');
    expect(git(s.work, 'push', 'origin', 'HEAD:main').status).not.toBe(0);
  });

  it('is a local convention only: --no-verify pushes past it', () => {
    const s = setup();
    installHooks({ root: s.work });
    commit(s.work, 'two');
    expect(git(s.work, 'push', '-q', '--no-verify', 'origin', 'HEAD:main').status).toBe(0);
  });
});
