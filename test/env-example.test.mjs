import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

// Every environment name that the scripts and the tests read must be listed in .env.example, with a fake value and a note on the line above.
// The operating system and git names below are set or read by the tests for their own sake; they are not configuration of the kit.
const SYSTEM = new Set(['PATH', 'HOME', 'TMPDIR', 'GIT_DIR', 'GIT_INDEX_FILE']);
const root = new URL('..', import.meta.url).pathname;
const example = readFileSync(join(root, '.env.example'), 'utf8');
const lines = example.split('\n');

function files(dir) {
  const out = [];
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) out.push(...files(path));
    else if (/\.(mjs|cjs|js|ts)$/.test(name)) out.push(path);
  }
  return out;
}

function readNames() {
  const names = new Set();
  // process.env names, and names read from a local env object by dot or bracket access, which scripts use for the process environment.
  const patterns = [
    /process\.env(?:\.([A-Za-z_][A-Za-z0-9_]*)|\[['"]([A-Za-z_][A-Za-z0-9_]*)['"]\])/g,
    /\benv(?:\.([A-Z][A-Z0-9_]*)\b|\[['"]([A-Z][A-Z0-9_]*)['"]\])/g,
  ];
  for (const dir of ['scripts', 'test', 'evals']) {
    for (const file of files(join(root, dir))) {
      const text = readFileSync(file, 'utf8');
      for (const pattern of patterns)
        for (const m of text.matchAll(pattern)) names.add(m[1] ?? m[2]);
    }
  }
  return [...names].filter((n) => !SYSTEM.has(n)).sort();
}

describe('.env.example', () => {
  it('lists every environment name the scripts and tests read', () => {
    const listed = new Set(lines.map((l) => /^([A-Z][A-Z0-9_]*)=/.exec(l)?.[1]).filter(Boolean));
    const missing = readNames().filter((n) => !listed.has(n));
    expect(missing).toEqual([]);
  });

  it('gives each listed name a fake value and a one-line note above it', () => {
    for (let i = 0; i < lines.length; i++) {
      const m = /^([A-Z][A-Z0-9_]*)=(.*)$/.exec(lines[i]);
      if (!m) continue;
      expect(m[2], m[1]).toMatch(/FAKE|fake|127\.0\.0\.1|^\w+$/);
      expect(lines[i - 1] ?? '', m[1]).toMatch(/^# /);
    }
  });

  it('lists the two names that the test-mode scripts read', () => {
    expect(example).toMatch(/^STRIPE_TEST_SECRET_KEY=FAKE/m);
    expect(example).toMatch(/^SMOKE_WEBHOOK_SECRET=FAKE/m);
  });
});
