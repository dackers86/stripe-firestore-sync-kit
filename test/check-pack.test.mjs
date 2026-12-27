import { describe, expect, it } from 'vitest';
import {
  PUBLISH_CONFIG,
  evaluateImports,
  evaluateLinks,
  evaluateManifest,
  evaluatePack,
  evaluateWorkflow,
} from '../scripts/check-pack.mjs';

const pkg = {
  exports: {
    '.': {
      import: { types: './dist/main.d.ts', default: './dist/main.js' },
      require: { types: './dist/main.d.cts', default: './dist/main.cjs' },
    },
    './lib': {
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
  'firestore.catalogue-display.rules',
  'package.json',
  'dist/index.js',
  'dist/index.cjs',
  'dist/index.d.ts',
  'dist/index.d.cts',
  'dist/main.js',
  'dist/main.cjs',
  'dist/main.d.ts',
  'dist/main.d.cts',
  'docs/installation-guide.md',
  'docs/first-payment-test-mode.md',
  'docs/features.md',
  'docs/client-readable-catalogue.md',
  'docs/user-erasure.md',
  'docs/mobile-payment-sheet.md',
  'docs/operations.md',
  'docs/SOURCES.md',
  'docs/function-kit.md',
  'docs/function-kit-setup.md',
  'okf/concepts/auth-customer.md',
  'okf/concepts/data-model.md',
  'okf/playbooks/uninstall-and-clean-up.md',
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
      'docs/extra.md',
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
  name: 'x',
  version: '0.0.1',
  publishConfig: PUBLISH_CONFIG,
  description: 'd',
  license: 'Apache-2.0',
  repository: { type: 'git', url: 'u' },
  homepage: 'h',
  bugs: { url: 'u' },
  keywords: ['k'],
  engines: { node: '>=22' },
  dependencies: { 'firebase-admin': '^14.2.0', 'firebase-functions': '^7.4.0', stripe: '>=23 <24' },
  peerDependencies: { 'firebase-functions': '^7.4.0' },
  scripts: { build: 'tsup', test: 'vitest run' },
};

describe('evaluateManifest', () => {
  it('accepts the runtime dependencies of a function kit, with firebase-functions also the one peer', () => {
    expect(evaluateManifest(manifest)).toEqual([]);
  });

  it('rejects other runtime dependencies of any kind', () => {
    for (const field of ['optionalDependencies', 'bundledDependencies', 'bundleDependencies']) {
      expect(evaluateManifest({ ...manifest, [field]: { x: '1' } }), field).toEqual([
        `the package must have no ${field}`,
      ]);
    }
    const extra = { ...manifest, dependencies: { ...manifest.dependencies, express: '4' } };
    expect(evaluateManifest(extra)).toEqual([
      'dependencies must be exactly firebase-admin, firebase-functions, stripe',
    ]);
    expect(evaluateManifest({ ...manifest, dependencies: undefined })).toEqual([
      'dependencies must be exactly firebase-admin, firebase-functions, stripe',
      'peerDependencies must be exactly firebase-functions, with its dependency range',
    ]);
  });

  it('wants firebase-functions as the only peer, with its dependency range, and no optional peer', () => {
    for (const peerDependencies of [
      { 'firebase-functions': '^7.0.0' },
      { 'firebase-functions': '^7.4.0', stripe: '>=23 <24' },
      undefined,
    ]) {
      expect(evaluateManifest({ ...manifest, peerDependencies })).toEqual([
        'peerDependencies must be exactly firebase-functions, with its dependency range',
      ]);
    }
    expect(evaluateManifest({ ...manifest, peerDependenciesMeta: {} })).toEqual([
      'the package must have no peerDependenciesMeta: no peer is optional',
    ]);
  });

  it('rejects scripts that run on install or publish', () => {
    for (const name of ['postinstall', 'prepublishOnly', 'prepack']) {
      expect(evaluateManifest({ ...manifest, scripts: { [name]: 'node x.js' } })).toEqual([
        `the script ${name} runs when the package is installed or published`,
      ]);
    }
  });

  it('wants a published library: not private, public access under the next tag and no other publish setting', () => {
    expect(evaluateManifest({ ...manifest, private: true })).toEqual([
      'private must not be set: the library is published',
    ]);
    for (const publishConfig of [
      undefined,
      {},
      { access: 'restricted' },
      { access: 'public' },
      { access: 'public', tag: 'latest' },
      { ...PUBLISH_CONFIG, provenance: true },
      { ...PUBLISH_CONFIG, provenance: false },
      { ...PUBLISH_CONFIG, registry: 'https://registry.example.invalid/' },
    ]) {
      expect(evaluateManifest({ ...manifest, publishConfig })).toEqual([
        `publishConfig must be exactly ${JSON.stringify(PUBLISH_CONFIG)}`,
      ]);
    }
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

describe('evaluateImports for the functions of the kit', () => {
  it('accepts the Firebase SDKs and the library entry in the main entry, and nothing more', () => {
    const src =
      'import { onCall } from "firebase-functions/v2/https";\nconst a = require("firebase-admin/app");\nimport { x } from "@dacks_developer/stripe-firestore-sync-kit/lib";';
    expect(evaluateImports('dist/main.js', src)).toEqual([]);
    expect(evaluateImports('dist/main.cjs', src)).toEqual([]);
    expect(
      evaluateImports(
        'dist/main.js',
        'import "@dacks_developer/stripe-firestore-sync-kit";\nimport "firebase-tools";\nimport "express";',
      ),
    ).toEqual([
      'dist/main.js imports @dacks_developer/stripe-firestore-sync-kit, which is not a declared dependency',
      'dist/main.js imports firebase-tools, which is not a declared dependency',
      'dist/main.js imports express, which is not a declared dependency',
    ]);
  });

  it('keeps the library free of them', () => {
    expect(
      evaluateImports(
        'dist/index.js',
        'import { x } from "@dacks_developer/stripe-firestore-sync-kit/lib";',
      ),
    ).toEqual([
      'dist/index.js imports @dacks_developer/stripe-firestore-sync-kit/lib, which is not a declared dependency',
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

describe('check-pack: documents and their links', () => {
  const packed = ['README.md', 'docs/guide.md', 'okf/concepts/a.md', 'okf/playbooks/b.md'];
  const md = (links) => links.map((l) => `see [x](${l})`).join('\n');

  it('accepts links that resolve to packaged files, including okf bundle paths from the bundle root and fragments', () => {
    const files = {
      'README.md': md(['docs/guide.md#top', 'okf/concepts/a.md']),
      'docs/guide.md': md(['../okf/playbooks/b.md', '../README.md']),
      'okf/concepts/a.md': md([
        '/playbooks/b.md',
        'https://example.test/x',
        '#local',
        'mailto:a@example.test',
      ]),
      'okf/playbooks/b.md': 'no links',
    };
    expect(evaluateLinks(files, packed)).toEqual([]);
  });

  it('reports a relative link whose target is not in the package, naming the file and the link', () => {
    const files = {
      'README.md': md(['docs/missing.md', 'okf/concepts/a.md']),
      'okf/concepts/a.md': '',
    };
    expect(evaluateLinks(files, ['README.md', 'okf/concepts/a.md'])).toEqual([
      'README.md: link to docs/missing.md is not in the package',
    ]);
  });

  it('reports a link that is in the repository but not packaged, and a bundle link from the root', () => {
    const files = {
      'docs/guide.md': md(['../scripts/x.mjs']),
      'okf/concepts/a.md': md(['/concepts/gone.md']),
    };
    expect(evaluateLinks(files, ['docs/guide.md', 'okf/concepts/a.md']).sort()).toEqual([
      'docs/guide.md: link to scripts/x.mjs is not in the package',
      'okf/concepts/a.md: link to okf/concepts/gone.md is not in the package',
    ]);
  });

  it('ignores a link inside an inline code span, single or multi backtick, and still checks a real link next to one', () => {
    const files = {
      'README.md':
        'Write `[x](docs/nope.md)` or ``[y](docs/also-nope.md) with a ` inside`` as code, and [real](docs/missing.md) as a link.',
    };
    expect(evaluateLinks(files, ['README.md'])).toEqual([
      'README.md: link to docs/missing.md is not in the package',
    ]);
    expect(
      evaluateLinks({ 'README.md': 'a `code` then [ok](README.md) and `more [z](gone.md)`' }, [
        'README.md',
      ]),
    ).toEqual([]);
  });

  it('checks a link that has a title, in double quotes, single quotes or parentheses', () => {
    const files = {
      'README.md': [
        '[a](docs/missing.md "a title")',
        "[b](docs/also-missing.md 'a title')",
        '[c](docs/third-missing.md (a title))',
        '[d](docs/guide.md "ok title") [e](docs/guide.md#x \'ok\') [f]( docs/guide.md  "spaced" )',
      ].join('\n'),
      'docs/guide.md': '',
    };
    expect(evaluateLinks(files, ['README.md', 'docs/guide.md'])).toEqual([
      'README.md: link to docs/missing.md is not in the package',
      'README.md: link to docs/also-missing.md is not in the package',
      'README.md: link to docs/third-missing.md is not in the package',
    ]);
  });

  it('checks an angle-bracket target, which may contain spaces, and a percent-encoded space', () => {
    const files = {
      'README.md':
        '[a](<docs/some file.md>) [b](<docs/missing one.md> "t") [c](docs/some%20file.md) [d](docs/gone%20too.md)',
      'docs/some file.md': '',
    };
    expect(evaluateLinks(files, ['README.md', 'docs/some file.md'])).toEqual([
      'README.md: link to docs/missing one.md is not in the package',
      'README.md: link to docs/gone too.md is not in the package',
    ]);
  });

  it('checks reference-style definitions, with or without a title or angle brackets, whether or not they are used', () => {
    const files = {
      'README.md': [
        'See [the guide][g] and [x][] and [y].',
        '',
        '[g]: docs/guide.md "Guide"',
        '[x]: docs/missing.md',
        "[y]: <docs/other missing.md> 't'",
        '   [unused]: docs/unused-missing.md (title)',
        '[web]: https://example.test/x',
      ].join('\n'),
      'docs/guide.md': '',
    };
    expect(evaluateLinks(files, ['README.md', 'docs/guide.md'])).toEqual([
      'README.md: link to docs/missing.md is not in the package',
      'README.md: link to docs/other missing.md is not in the package',
      'README.md: link to docs/unused-missing.md is not in the package',
    ]);
  });

  it('does not treat a reference use without a definition, or text in a code span, as a link', () => {
    const files = {
      'README.md':
        'A [text][nowhere] and `[code]: docs/nope.md` and a footnote[^1].\n\n[^1]: A note: docs/nope.md is not a link.',
    };
    expect(evaluateLinks(files, ['README.md'])).toEqual([]);
  });

  it('ignores links in fenced code', () => {
    const files = { 'README.md': '```\n[x](docs/nope.md)\n```\n' };
    expect(evaluateLinks(files, ['README.md'])).toEqual([]);
  });

  it('reports an HTML link or image whose target is not in the package, and accepts a packed one', () => {
    const files = {
      'README.md':
        '<a href="docs/missing.md">doc</a>\n<img src="docs/pic.png" alt="">\n<a href="docs/a.md">ok</a>\n',
      'docs/a.md': '',
    };
    expect(evaluateLinks(files, ['README.md', 'docs/a.md'])).toEqual([
      'README.md: link to docs/missing.md is not in the package',
      'README.md: link to docs/pic.png is not in the package',
    ]);
  });

  it('packs only the listed documents: another document, even a markdown one, is a stray until it is listed', () => {
    for (const extra of ['docs/other.md', 'okf/index.md', 'docs/x.mjs']) {
      expect(evaluatePack([...good, extra], pkg), extra).toEqual([
        `unexpected file in the package: ${extra}`,
      ]);
    }
  });

  it('requires the installation guide and the pages it links to be packed', () => {
    const without = good.filter((p) => p !== 'docs/installation-guide.md');
    expect(evaluatePack(without, pkg)).toEqual([
      'missing from the package: docs/installation-guide.md',
    ]);
  });
});
