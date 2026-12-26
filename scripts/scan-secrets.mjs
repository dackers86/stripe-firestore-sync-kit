// Secret scan (standard library only). Fails on any high-signal secret pattern in a tracked text file.
// Prints only the file, the line number and the pattern id: never the matched text.
// Obviously fake test values are allowed ONLY by an exact entry in scripts/secret-allowlist.txt.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { withoutGitEnv } from './git-env.mjs';
import { isMain } from './is-main.mjs';

export const PATTERNS = [
  { id: 'stripe-key', re: /\b(?:sk|rk|pk)_(?:live|test)_[A-Za-z0-9]{10,}/g },
  { id: 'stripe-webhook-secret', re: /\bwhsec_[A-Za-z0-9]{10,}/g },
  { id: 'private-key-block', re: /-----BEGIN (?:[A-Z]+ )*PRIVATE KEY-----/g },
  { id: 'aws-access-key', re: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g },
  { id: 'github-token', re: /\bgh[pousr]_[A-Za-z0-9]{36,}/g },
  { id: 'github-token', re: /\bgithub_pat_[A-Za-z0-9_]{50,}/g },
  { id: 'npm-token', re: /\bnpm_[A-Za-z0-9]{36}\b/g },
  { id: 'google-api-key', re: /\bAIza[0-9A-Za-z_-]{35}\b/g },
];

const MAX_BYTES = 1_000_000;

export function parseAllowlist(text) {
  return new Set(
    text
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => l && !l.startsWith('#')),
  );
}

/** -> [{ line, id }] for every pattern match that is not on the allowlist. */
export function scanText(text, allow = new Set()) {
  const out = [];
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i += 1) {
    for (const { id, re } of PATTERNS) {
      for (const m of lines[i].matchAll(re)) {
        if (!allow.has(m[0])) out.push({ line: i + 1, id });
      }
    }
  }
  return out;
}

export function isBinary(buf) {
  return buf.subarray(0, 8000).includes(0);
}

/** -> [{ file, line, id }] */
export function scanFiles(root, files, allow = new Set()) {
  const out = [];
  for (const file of files) {
    let buf;
    try {
      buf = readFileSync(join(root, file));
    } catch {
      continue;
    }
    if (buf.length > MAX_BYTES) {
      // A file that is too big to scan is a finding, not a silent skip: it could hold anything.
      out.push({ file, line: 0, id: 'file-too-large-to-scan' });
      continue;
    }
    if (isBinary(buf)) continue;
    for (const f of scanText(buf.toString('utf8'), allow)) out.push({ file, ...f });
  }
  return out;
}

export function trackedFiles(root) {
  const raw = execFileSync('git', ['ls-files', '-z'], {
    cwd: root,
    encoding: 'utf8',
    env: withoutGitEnv(),
  });
  return raw.split('\0').filter(Boolean);
}

/**
 * -> exit code: 0 nothing found, 1 a finding or no tracked file at all (a scan of nothing must not pass), 2 not a git repository.
 * The GIT_* variables of a running git command are ignored, so the scan always reads the repository at `root`.
 */
export function run({ root, out = console.log, err = console.error }) {
  let files;
  try {
    files = trackedFiles(root);
  } catch {
    err('scan:secrets: not a git repository or git is missing');
    return 2;
  }
  if (files.length === 0) {
    err('scan:secrets: 0 tracked files: nothing was scanned');
    out('scan:secrets: 0 tracked files, 0 finding(s)');
    return 1;
  }
  let allow = new Set();
  try {
    allow = parseAllowlist(readFileSync(join(root, 'scripts', 'secret-allowlist.txt'), 'utf8'));
  } catch {
    /* no allowlist file: nothing is allowed */
  }
  const hits = scanFiles(root, files, allow);
  for (const h of hits) err(`${h.file}:${String(h.line)} ${h.id}`);
  out(`scan:secrets: ${String(files.length)} tracked files, ${String(hits.length)} finding(s)`);
  return hits.length ? 1 : 0;
}

/**
 * -> [{ commit, file, line, id }] for every pattern match on a line that a commit ADDED, in the output of `git log -p -U0` with the format
 * `@@commit <short sha>`. A secret that a later commit removed is still found, in the commit that introduced it. The line is the line number in the new file.
 */
export function scanHistoryText(log, allow = new Set()) {
  const out = [];
  let commit = '';
  let file = '';
  let line = 0;
  let inHunk = false;
  for (const text of log.split('\n')) {
    if (text.startsWith('@@commit ')) {
      commit = text.slice('@@commit '.length).trim();
      inHunk = false;
    } else if (text.startsWith('diff --git ')) {
      inHunk = false;
      file = '';
    } else if (!inHunk && text.startsWith('+++ ')) {
      file = text.slice(4).replace(/^b\//, '').replace(/\t$/, '');
    } else if (text.startsWith('@@ ')) {
      const m = /^@@ -\d+(?:,\d+)? \+(\d+)/.exec(text);
      line = m ? Number(m[1]) : 0;
      inHunk = true;
    } else if (inHunk && text.startsWith('+')) {
      for (const { id } of scanText(text.slice(1), allow)) out.push({ commit, file, line, id });
      line += 1;
    }
  }
  return out;
}

/**
 * The same patterns over the history: every commit reachable from any branch or tag. -> exit code: 0 nothing found, 1 a finding or no commit at all, 2 not a
 * git repository. Prints the short commit, the file, the line and the pattern name, never the value.
 */
export function runHistory({ root, out = console.log, err = console.error }) {
  const git = (...args) =>
    execFileSync('git', ['-c', 'core.quotepath=off', ...args], {
      cwd: root,
      encoding: 'utf8',
      env: withoutGitEnv(),
      maxBuffer: 1 << 30,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
  let commits;
  let log;
  try {
    commits = Number(git('rev-list', '--all', '--count').trim());
    log =
      commits === 0
        ? ''
        : git('log', '--all', '-p', '-U0', '--no-color', '--no-ext-diff', '--format=@@commit %h');
  } catch {
    err('scan:history: not a git repository or git is missing');
    return 2;
  }
  if (commits === 0) {
    err('scan:history: 0 commits: nothing was scanned');
    out('scan:history: 0 commits, 0 finding(s)');
    return 1;
  }
  let allow = new Set();
  try {
    allow = parseAllowlist(readFileSync(join(root, 'scripts', 'secret-allowlist.txt'), 'utf8'));
  } catch {
    /* no allowlist file: nothing is allowed */
  }
  const hits = scanHistoryText(log, allow);
  for (const h of hits) err(`${h.commit} ${h.file}:${String(h.line)} ${h.id}`);
  out(`scan:history: ${String(commits)} commits, ${String(hits.length)} finding(s)`);
  return hits.length ? 1 : 0;
}

if (isMain(import.meta.url)) {
  const root = join(fileURLToPath(new URL('.', import.meta.url)), '..');
  process.exitCode = process.argv.includes('--history') ? runHistory({ root }) : run({ root });
}
