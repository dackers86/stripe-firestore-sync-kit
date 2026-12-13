import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { evaluateShipped } from '../scripts/check-pack.mjs';
import { main } from '../scripts/kit-shrinkwrap.mjs';
import {
  preparePublishedManifest,
  publishedManifest,
  restoreManifest,
  scriptProblems,
} from '../scripts/published-manifest.mjs';

const PACKAGE = {
  name: 'kit',
  version: '1.0.0',
  files: ['dist'],
  scripts: { lint: 'eslint .', health: 'node scripts/health-report.mjs' },
};

const folders = [];
function folder() {
  const root = mkdtempSync(join(tmpdir(), 'published-manifest-'));
  folders.push(root);
  mkdirSync(join(root, 'dist'));
  writeFileSync(join(root, 'dist', 'index.js'), 'export {};\n');
  writeFileSync(join(root, 'package.json'), `${JSON.stringify(PACKAGE, null, 4)}\n`);
  return root;
}
afterEach(() => {
  for (const root of folders.splice(0)) rmSync(root, { recursive: true, force: true });
});

/** The manifest inside the tarball that npm packs from `root`, and the packed paths. */
function packed(root) {
  const run = (cmd, args) => execFileSync(cmd, args, { cwd: root, encoding: 'utf8' });
  const [result] = JSON.parse(run('npm', ['pack', '--json', '--ignore-scripts']));
  return {
    manifest: JSON.parse(run('tar', ['-xzOf', result.filename, 'package/package.json'])),
    paths: result.files.map((f) => f.path),
  };
}

describe('the published package.json', () => {
  it('has no script, and every other field', () => {
    const { scripts, ...rest } = PACKAGE;
    expect(scripts).toBeDefined();
    expect(publishedManifest(PACKAGE)).toEqual(rest);
    expect(PACKAGE.scripts).toBeDefined();
  });

  it('is refused when a script names a file or folder that is not packed', () => {
    const paths = ['package.json', 'dist/index.js', 'docs/features.md'];
    const scripts = {
      ok: 'node ./dist/index.js --from=docs/ && tsc --noEmit && eslint .',
      missing: 'node scripts/health-report.mjs',
      chained: 'npm run ok && node --test "evals/standards/standards-eval.test.mjs"',
      config: 'vitest run --config=vitest.emulator.config.ts',
    };
    expect(scriptProblems({ scripts }, paths)).toEqual([
      'the packed script missing names scripts/health-report.mjs, which is not in the package',
      'the packed script chained names evals/standards/standards-eval.test.mjs, which is not in the package',
      'the packed script config names vitest.emulator.config.ts, which is not in the package',
    ]);
    expect(scriptProblems({}, paths)).toEqual([]);
  });

  it('is what a tarball holds once prepared, and the repository file comes back byte for byte', () => {
    const root = folder();
    const original = readFileSync(join(root, 'package.json'), 'utf8');
    preparePublishedManifest(root);
    preparePublishedManifest(root);
    const { manifest, paths } = packed(root);
    expect(manifest.scripts).toBeUndefined();
    expect(scriptProblems(manifest, paths)).toEqual([]);
    expect(restoreManifest(root)).toBe(true);
    expect(readFileSync(join(root, 'package.json'), 'utf8')).toBe(original);
    expect(restoreManifest(root)).toBe(false);
  });

  it('fails the package check when the tarball holds a script that names a missing file', () => {
    const root = folder();
    const original = readFileSync(join(root, 'package.json'), 'utf8');
    const keepsScripts = () => {};
    expect(evaluateShipped(root, keepsScripts)).toEqual([
      'the packed script health names scripts/health-report.mjs, which is not in the package',
    ]);
    expect(evaluateShipped(root)).toEqual([]);
    expect(readFileSync(join(root, 'package.json'), 'utf8')).toBe(original);
  });

  it('is prepared by the step that the release runs before it packs', () => {
    const own = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
    expect(own.scripts['kit:shrinkwrap']).toBe('node scripts/kit-shrinkwrap.mjs --prepare');
  });

  it('is left alone by an unknown or doubled option', () => {
    expect(main(['--prepare', '--check'])).toBe(2);
    expect(main(['--publish'])).toBe(2);
  });
});
