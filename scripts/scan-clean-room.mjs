// Clean-room check (standard library only). Reads every tracked text file (and every tracked path),
// lower-cases it, takes WORDS and DASH-JOINED RUNS of 2 to 4 adjacent words, hashes each candidate with
// SHA-256 and fails if one equals a line of scripts/clean-room-denylist.sha256.
// Prints only the file, the line number and a hash prefix: a hit never writes an excluded name into a log.
// Words are taken from the text as written (split on non-alphanumerics) and, in addition, after a camelCase
// split, so that an identifier such as AbcDefGhi is seen as the run abc-def-ghi.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const MAX_BYTES = 2_000_000;
const MAX_RUN = 4;
const HASH_FILE = 'scripts/clean-room-denylist.sha256';

export function sha256(s) {
  return createHash('sha256').update(s).digest('hex');
}

/** Parse a hash file: blank lines and # comments are ignored; every other line must be 64 lowercase hex digits. */
export function parseHashes(text) {
  const out = new Set();
  for (const raw of text.split('\n')) {
    const l = raw.trim();
    if (!l || l.startsWith('#')) continue;
    if (!/^[0-9a-f]{64}$/.test(l))
      throw new Error('the hash file has a line that is not 64 hex digits');
    out.add(l);
  }
  return out;
}

function tokens(text, camel) {
  const src = camel
    ? text.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    : text;
  const out = [];
  let line = 1;
  const re = /[A-Za-z0-9]+|\n/g;
  for (const m of src.matchAll(re)) {
    if (m[0] === '\n') line += 1;
    else out.push({ w: m[0].toLowerCase(), line });
  }
  return out;
}

/** -> [{ line, prefix }]: one entry per candidate (word or run of 2 to 4 adjacent words) whose hash is on the list. */
export function scanText(text, hashes) {
  const hits = new Map();
  for (const camel of [false, true]) {
    const t = tokens(text, camel);
    for (let i = 0; i < t.length; i += 1) {
      for (let n = 1; n <= MAX_RUN && i + n <= t.length; n += 1) {
        const cand = t
          .slice(i, i + n)
          .map((x) => x.w)
          .join('-');
        const h = sha256(cand);
        if (hashes.has(h))
          hits.set(`${String(t[i].line)}:${h}`, { line: t[i].line, prefix: h.slice(0, 8) });
      }
    }
  }
  return [...hits.values()].sort((a, b) => a.line - b.line || a.prefix.localeCompare(b.prefix));
}

/** -> [{ file, line, prefix }]; the path of each file is scanned too (line 0). */
export function scanFiles(root, files, hashes, skip = new Set([HASH_FILE])) {
  const out = [];
  for (const file of files) {
    if (skip.has(file)) continue;
    for (const h of scanText(file, hashes)) out.push({ file, line: 0, prefix: h.prefix });
    let buf;
    try {
      buf = readFileSync(join(root, file));
    } catch {
      continue;
    }
    if (buf.length > MAX_BYTES || buf.subarray(0, 8000).includes(0)) continue;
    for (const h of scanText(buf.toString('utf8'), hashes)) out.push({ file, ...h });
  }
  return out;
}

export function trackedFiles(root) {
  const raw = execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8' });
  return raw.split('\0').filter(Boolean);
}

function main() {
  const root = join(fileURLToPath(new URL('.', import.meta.url)), '..');
  let hashes;
  try {
    hashes = parseHashes(readFileSync(join(root, HASH_FILE), 'utf8'));
  } catch (e) {
    console.error(
      `scan:clean-room: ${e instanceof Error ? e.message : 'cannot read the hash file'}`,
    );
    return 2;
  }
  if (hashes.size === 0) {
    console.error('scan:clean-room: the hash file is empty');
    return 2;
  }
  let files;
  try {
    files = trackedFiles(root);
  } catch {
    console.error('scan:clean-room: not a git repository or git is missing');
    return 2;
  }
  const hits = scanFiles(root, files, hashes);
  for (const h of hits) console.error(`${h.file}:${String(h.line)} hash ${h.prefix}`);
  console.log(
    `scan:clean-room: ${String(files.length)} tracked files, ${String(hashes.size)} denylist hashes, ${String(hits.length)} hit(s)`,
  );
  return hits.length ? 1 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = main();
}
