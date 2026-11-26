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

describe('the erasure sample on the user-erasure page', () => {
  it('type-checks against the kit source and the Firebase packages', { timeout: 60_000 }, () => {
    const code = sampleUnder(page, '## Set it up').replace(
      "'stripe-firestore-sync-kit'",
      "'../../src/index.js'",
    );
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
