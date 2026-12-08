import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

// The samples the README and the installation guide copy are type-checked with the kit's own compiler options, and must start the Admin SDK before they use it.
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const readme = readFileSync(join(root, 'README.md'), 'utf8');
const guide = readFileSync(join(root, 'docs', 'installation-guide.md'), 'utf8');

function sampleAfter(text, heading) {
  const start = text.indexOf(heading);
  if (start < 0) throw new Error(`heading not found: ${heading}`);
  const open = text.indexOf('```ts\n', start);
  const close = text.indexOf('\n```', open + 6);
  return text.slice(open + 6, close);
}

const SAMPLES = {
  'README usage': sampleAfter(readme, '## Usage'),
  'installation guide wiring': sampleAfter(guide, '## 5. Wiring'),
  'installation guide customer portal': sampleAfter(guide, '**Customer portal.**'),
  'installation guide queued processing': sampleAfter(guide, '**Queued processing sample.**'),
  'installation guide checkout function': sampleAfter(guide, '**Checkout function sample.**'),
};

describe('the samples', () => {
  for (const [name, code] of Object.entries(SAMPLES)) {
    it(`${name} starts the Admin SDK before it uses the database`, () => {
      const init = code.indexOf('initializeApp(');
      const use = code.indexOf('getFirestore()');
      expect(init, 'initializeApp is called').toBeGreaterThanOrEqual(0);
      expect(init, 'initializeApp comes before getFirestore').toBeLessThan(use);
      expect(code).toMatch(/import \{[^}]*\binitializeApp\b[^}]*\} from 'firebase-admin\/app'/);
    });

    it(`${name} type-checks against the kit source and the Firebase packages`, () => {
      const dir = join(root, 'test', '.samples');
      mkdirSync(dir, { recursive: true });
      const file = join(dir, `${name.replace(/\W+/g, '-')}.ts`);
      writeFileSync(file, code);
      try {
        const cfg = ts.readConfigFile(join(root, 'tsconfig.json'), ts.sys.readFile);
        const parsed = ts.parseJsonConfigFileContent(cfg.config, ts.sys, root);
        const options = {
          ...parsed.options,
          noEmit: true,
          paths: { '@dacks_developer/stripe-firestore-sync-kit/lib': ['./src/index.ts'] },
        };
        const program = ts.createProgram([file], options);
        const diagnostics = ts
          .getPreEmitDiagnostics(program)
          .map((d) => ts.flattenDiagnosticMessageText(d.messageText, '\n'));
        expect(diagnostics).toEqual([]);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    }, 60000);
  }
});
