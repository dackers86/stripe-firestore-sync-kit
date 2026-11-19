import { describe, expect, it } from 'vitest';
import {
  evaluateImports,
  evaluateManifest,
  evaluatePack,
  evaluateWorkflow,
} from '../scripts/check-pack.mjs';

const pkg = {
  exports: {
    '.': {
      import: { types: './dist/index.d.ts', default: './dist/index.js' },
      require: { types: './dist/index.d.cts', default: './dist/index.cjs' },
    },
    './package.json': './package.json',
  },
};
const good = [
  'LICENSE',
  'NOTICE',
  'README.md',
  'firestore.rules',
  'package.json',
  'dist/index.js',
  'dist/index.cjs',
  'dist/index.d.ts',
  'dist/index.d.cts',
];

describe('check-pack', () => {
  it('accepts exactly dist, LICENSE, NOTICE, README and package.json', () => {
    expect(evaluatePack(good, pkg)).toEqual([]);
  });

  it('rejects stray files such as sources, tests, scripts, env files and maps', () => {
    for (const extra of [
      'src/index.ts',
      'test/a.test.ts',
      'scripts/x.mjs',
      '.env',
      'dist/index.js.map',
      'dist/sub/x.js',
      'NOTICE.txt',
      'package-lock.json',
      'firebase.json',
      'docs/releasing.md',
    ]) {
      expect(evaluatePack([...good, extra], pkg), extra).toEqual([
        `unexpected file in the package: ${extra}`,
      ]);
    }
  });

  it('requires the entry points and every exports target', () => {
    expect(
      evaluatePack(
        good.filter((p) => p !== 'dist/index.cjs'),
        pkg,
      ),
    ).toEqual([
      'missing from the package: dist/index.cjs',
      'exports target not packed: dist/index.cjs',
    ]);
    expect(
      evaluatePack(
        good.filter((p) => p !== 'LICENSE'),
        pkg,
      ),
    ).toEqual(['missing from the package: LICENSE']);
    expect(
      evaluatePack(
        good.filter((p) => p !== 'NOTICE'),
        pkg,
      ),
    ).toEqual(['missing from the package: NOTICE']);
    expect(
      evaluatePack(
        good.filter((p) => p !== 'firestore.rules'),
        pkg,
      ),
    ).toEqual(['missing from the package: firestore.rules']);
  });
});

const manifest = {
  peerDependencies: { 'firebase-admin': '>=12', 'firebase-functions': '>=6', stripe: '>=23 <24' },
  peerDependenciesMeta: {
    'firebase-admin': { optional: true },
    'firebase-functions': { optional: true },
  },
  scripts: { build: 'tsup', test: 'vitest run' },
};

describe('evaluateManifest', () => {
  it('accepts three peer dependencies, the two Firebase ones optional, and no runtime dependencies', () => {
    expect(evaluateManifest(manifest)).toEqual([]);
  });

  it('rejects runtime dependencies of any kind and a changed set of peer dependencies', () => {
    for (const field of [
      'dependencies',
      'optionalDependencies',
      'bundledDependencies',
      'bundleDependencies',
    ]) {
      expect(evaluateManifest({ ...manifest, [field]: { x: '1' } }), field).toEqual([
        `the package must have no ${field}`,
      ]);
    }
    const extra = { ...manifest, peerDependencies: { ...manifest.peerDependencies, express: '4' } };
    expect(evaluateManifest(extra)).toEqual([
      'peerDependencies must be exactly firebase-admin, firebase-functions, stripe',
    ]);
  });

  it('requires the Firebase peers to be optional and stripe not to be', () => {
    expect(evaluateManifest({ ...manifest, peerDependenciesMeta: {} })).toEqual([
      'firebase-admin must be an optional peer dependency',
      'firebase-functions must be an optional peer dependency',
    ]);
    const meta = { ...manifest.peerDependenciesMeta, stripe: { optional: true } };
    expect(evaluateManifest({ ...manifest, peerDependenciesMeta: meta })).toEqual([
      'stripe must not be an optional peer dependency',
    ]);
  });

  it('rejects scripts that run on install or publish, and a publishConfig', () => {
    for (const name of ['postinstall', 'prepublishOnly', 'prepack']) {
      expect(evaluateManifest({ ...manifest, scripts: { [name]: 'node x.js' } })).toEqual([
        `the script ${name} runs when the package is installed or published`,
      ]);
    }
    expect(evaluateManifest({ ...manifest, publishConfig: { access: 'public' } })).toEqual([
      'publishConfig must not be set',
    ]);
  });
});

describe('evaluateImports', () => {
  it('accepts Node modules and stripe in import and require forms', () => {
    const src =
      'import { createHmac } from "crypto";\nimport Stripe from "stripe";\nconst a = require("node:fs"); const b = require("stripe");';
    expect(evaluateImports('dist/index.js', src)).toEqual([]);
  });

  it('rejects an import of anything else, including the optional peers', () => {
    const src =
      'import { getFirestore } from "firebase-admin/firestore";\nconst x = require("express");\nawait import("firebase-functions");';
    expect(evaluateImports('dist/index.js', src)).toEqual([
      'dist/index.js imports firebase-admin/firestore, which is not a declared dependency',
      'dist/index.js imports express, which is not a declared dependency',
      'dist/index.js imports firebase-functions, which is not a declared dependency',
    ]);
  });
});

describe('evaluateWorkflow', () => {
  it('accepts a workflow that only runs checks', () => {
    expect(
      evaluateWorkflow(
        '.github/workflows/ci.yml',
        'permissions:\n  contents: read\nsteps:\n  - run: npm ci\n  - run: npm run build',
      ),
    ).toEqual([]);
  });

  it('rejects a publish command, a registry token and the id-token permission', () => {
    for (const [text, what] of [
      ['- run: npm publish --provenance', 'a publish command'],
      ['- run: pnpm publish', 'a publish command'],
      ['env:\n  NODE_AUTH_TOKEN: x', 'a registry token'],
      ['permissions:\n  id-token: write', 'the id-token write permission'],
    ]) {
      expect(evaluateWorkflow('w.yml', text), text).toEqual([
        `w.yml contains ${what}: no workflow may publish`,
      ]);
    }
  });
});
