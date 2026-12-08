import { createRequire } from 'node:module';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

// The "Set it up" sample in the erasure page must type-check with the Firebase packages it names and the kit's source.
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const page = readFileSync(join(root, 'docs', 'user-erasure.md'), 'utf8');

function sampleUnder(text, heading) {
  const start = text.indexOf(heading);
  if (start < 0) throw new Error(`heading not found: ${heading}`);
  const open = text.indexOf('```ts\n', start);
  const close = text.indexOf('\n```', open + 6);
  return text.slice(open + 6, close);
}

const requireFromRoot = createRequire(join(root, 'package.json'));

/** The packages the sample and the kit's source import, that this folder cannot resolve. An empty list means the test can run. */
function missingPackages(code) {
  const names = new Set(['stripe']);
  for (const [, name] of code.matchAll(/from '([^'.][^']*)'/g)) names.add(name);
  return [...names].filter((name) => {
    try {
      requireFromRoot.resolve(name);
      return false;
    } catch {
      return true;
    }
  });
}

describe('the erasure sample on the user-erasure page', () => {
  const code = sampleUnder(page, '## Set it up').replace(
    "'@dacks_developer/stripe-firestore-sync-kit/lib'",
    "'../../src/index.js'",
  );
  const missing = missingPackages(code);
  const title =
    missing.length === 0
      ? 'type-checks against the kit source and the Firebase packages'
      : `skipped, not run: ${missing.length} package(s) not installed (${missing.join(', ')})`;

  it.skipIf(missing.length > 0)(title, { timeout: 60_000 }, () => {
    const dir = join(root, 'test', '.erasure');
    mkdirSync(dir, { recursive: true });
    const file = join(dir, 'set-it-up.ts');
    writeFileSync(file, code);
    try {
      const cfg = ts.readConfigFile(join(root, 'tsconfig.json'), ts.sys.readFile);
      const parsed = ts.parseJsonConfigFileContent(cfg.config, ts.sys, root);
      const program = ts.createProgram([file], { ...parsed.options, noEmit: true });
      const diagnostics = ts
        .getPreEmitDiagnostics(program)
        .map((d) => ts.flattenDiagnosticMessageText(d.messageText, '\n'));
      expect(diagnostics).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
