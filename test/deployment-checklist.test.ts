import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const root = resolve(import.meta.dirname, '..');
const file = resolve(root, 'docs/deployment-checklist.md');
const doc = existsSync(file) ? readFileSync(file, 'utf8') : '';
const pkg = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8')) as {
  scripts: Record<string, string>;
};
const spans = [...doc.matchAll(/`([^`]+)`/g)].map((m) => m[1] ?? '');

describe('docs/deployment-checklist.md', () => {
  it('exists and has one section for each thing a user checks before deploying', () => {
    expect(doc.length).toBeGreaterThan(1000);
    for (const heading of [
      '## Modes and projects',
      '## 1. Keys',
      '## 2. The webhook signing secret',
      '## 3. Restricted keys',
      '## 4. Event record expiry',
      '## 5. Repeated and missed events',
      '## 6. Monitoring',
      '## 7. Security rules',
      '## 8. Rolling back and uninstalling',
      '## What is verified, and what is not',
    ]) {
      expect(doc, heading).toContain(`\n${heading}\n`);
    }
  });

  it('links only to files that exist', () => {
    const links = [...doc.matchAll(/\]\((?!https?:|#|mailto:)([^)#]+)/g)].map((m) => m[1] ?? '');
    expect(links.length).toBeGreaterThan(3);
    for (const link of links) {
      expect(existsSync(resolve(dirname(file), link)), link).toBe(true);
    }
  });

  it('names an npm script that exists for every `npm run <script>`', () => {
    const named = new Set(
      spans.flatMap((s) => [...s.matchAll(/npm run ([a-z][a-z0-9:-]*)/g)].map((m) => m[1] ?? '')),
    );
    expect(named.size).toBeGreaterThan(1);
    for (const script of named) expect(pkg.scripts, script).toHaveProperty(script);
  });

  it('names a file or folder that exists for every path in a code span', () => {
    const paths = spans
      .flatMap((s) => s.split(/[\s;,]+/))
      .filter((s) => /^(docs|src|test|scripts|okf|\.github)\/[A-Za-z0-9_./-]+$/.test(s))
      .filter((s) => !s.includes('*'));
    expect(paths.length).toBeGreaterThan(5);
    for (const path of new Set(paths)) expect(existsSync(resolve(root, path)), path).toBe(true);
  });

  it('claims nothing the kit does not do: no live mode, no restricted key scopes, no shipped alerting', () => {
    expect(doc).toContain('uses only events and sessions in that mode');
    expect(doc).toContain('names no scopes');
    expect(doc).toMatch(/ships no (alerts|alerting)/);
    expect(doc).not.toMatch(
      /ready for production|production[- ]ready|safe to go live|go live with/i,
    );
  });

  it('says in every numbered section what was checked on a real project or what was not', () => {
    for (let n = 1; n <= 8; n += 1) {
      const start = doc.indexOf(`\n## ${String(n)}. `);
      expect(start, `section ${String(n)}`).toBeGreaterThan(0);
      const end = doc.indexOf('\n## ', start + 1);
      const body = doc.slice(start, end);
      expect(body, `section ${String(n)} has no checked line`).toMatch(
        /^(Checked on a real project|Checked:|Not checked)/m,
      );
      expect(body, `section ${String(n)} has no Not checked`).toMatch(/Not checked/);
    }
  });

  it('keeps the marker wording and the unverified list in the closing section', () => {
    const tail = doc.slice(doc.indexOf('\n## What is verified, and what is not\n'));
    expect(tail).toMatch(/^Verified, in every pull request:/m);
    expect(tail).toMatch(/^Verified on a real test project, in one run:/m);
    const notVerified = /^Not verified on a real project: (.+)$/m.exec(tail)?.[1] ?? '';
    for (const word of ['checkout', 'claims', 'queue', 'backfill', 'rolled signing secret']) {
      expect(notVerified, word).toContain(word.replace('queue', 'delivery retried'));
    }
  });

  it('is linked from the readiness page', () => {
    expect(readFileSync(resolve(root, 'docs/production-readiness.md'), 'utf8')).toContain(
      '(deployment-checklist.md)',
    );
  });
});
