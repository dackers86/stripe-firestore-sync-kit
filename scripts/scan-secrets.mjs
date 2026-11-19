// Secret scan (standard library only). Fails on any high-signal secret pattern in a tracked text file.
// Prints only the file, the line number and the pattern id: never the matched text.
// Obviously fake test values are allowed ONLY by an exact entry in scripts/secret-allowlist.txt.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const PATTERNS = [
  { id: 'stripe-key', re: /\b(?:sk|rk|pk)_(?:live|test)_[A-Za-z0-9]{10,}/g },
  { id: 'stripe-webhook-secret', re: /\bwhsec_[A-Za-z0-9]{10,}/g },
  { id: 'private-key-block', re: /-----BEGIN (?:[A-Z]+ )*PRIVATE KEY-----/g },
  { id: 'aws-access-key', re: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g },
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
    if (buf.length > MAX_BYTES || isBinary(buf)) continue;
    for (const f of scanText(buf.toString('utf8'), allow)) out.push({ file, ...f });
  }
  return out;
}

export function trackedFiles(root) {
  const raw = execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8' });
  return raw.split('\0').filter(Boolean);
}

function main() {
  const root = join(fileURLToPath(new URL('.', import.meta.url)), '..');
  let files;
  try {
    files = trackedFiles(root);
  } catch {
    console.error('scan:secrets: not a git repository or git is missing');
    return 2;
  }
  let allow = new Set();
  try {
    allow = parseAllowlist(readFileSync(join(root, 'scripts', 'secret-allowlist.txt'), 'utf8'));
  } catch {
    /* no allowlist file: nothing is allowed */
  }
  const hits = scanFiles(root, files, allow);
  for (const h of hits) console.error(`${h.file}:${String(h.line)} ${h.id}`);
  console.log(
    `scan:secrets: ${String(files.length)} tracked files, ${String(hits.length)} finding(s)`,
  );
  return hits.length ? 1 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = main();
}
