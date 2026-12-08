import { describe, expect, it } from 'vitest';
import { PUBLISH_CONFIG } from '../scripts/check-pack.mjs';
import {
  FUNCTIONS,
  PACKAGE_NAME,
  RETIRED_NAME,
  evaluateExports,
  evaluateKitEngines,
  evaluateKitImports,
  evaluateKitManifest,
  evaluateKitPack,
  evaluateLibraryImport,
  evaluatePackages,
  evaluateReleaseConfig,
  evaluateWrapperBuild,
  wrapperIndex,
} from '../scripts/check-kit.mjs';

const LIBRARY = '@dacks_developer/stripe-firestore-sync-kit';
const PACKED = [
  'README.md',
  'package.json',
  'rules/firestore.rules',
  'lib/index.js',
  'lib/index.d.ts',
];
const kit = {
  name: '@dacks_developer/stripe-firestore-sync-function-kit',
  version: '0.0.1',
  description: 'd',
  license: 'Apache-2.0',
  publishConfig: PUBLISH_CONFIG,
  repository: {
    type: 'git',
    url: 'git+https://example.invalid/repo.git',
    directory: 'function-kit',
  },
  homepage: 'https://example.invalid/',
  bugs: { url: 'https://example.invalid/issues' },
  keywords: ['k'],
  main: 'lib/index.js',
  types: 'lib/index.d.ts',
  exports: { '.': { types: './lib/index.d.ts', default: './lib/index.js' } },
  engines: { node: '22' },
  peerDependencies: { 'firebase-functions': '^7.4.0' },
  dependencies: {
    'firebase-admin': '^14.2.0',
    'firebase-functions': '^7.4.0',
    [LIBRARY]: '0.0.1',
  },
};
const library = {
  name: LIBRARY,
  version: '0.0.1',
  repository: kit.repository,
  bugs: kit.bugs,
  engines: { node: '>=22' },
};

describe('contents of the packed function kit', () => {
  it('accepts the built entry, the rules, the guide and the manifest', () => {
    expect(evaluateKitPack(PACKED)).toEqual([]);
  });

  it('names a file that does not belong, and each one that is missing', () => {
    expect(evaluateKitPack([...PACKED, 'src/index.ts', '.secret.local'])).toEqual([
      'unexpected file in the kit package: src/index.ts',
      'unexpected file in the kit package: .secret.local',
    ]);
    expect(evaluateKitPack([])).toEqual(PACKED.map((p) => `missing from the kit package: ${p}`));
  });
});

describe('manifest of the function kit', () => {
  it('accepts the public package that depends on the library by its exact version', () => {
    expect(evaluateKitManifest(kit, library)).toEqual([]);
  });

  it("refuses a private kit, other publish settings, a wrong directory and a version that is not the library's", () => {
    expect(evaluateKitManifest({ ...kit, private: true }, library)).toEqual([
      'private must not be set: the kit is published',
    ]);
    for (const publishConfig of [
      undefined,
      { access: 'public' },
      { access: 'public', tag: 'latest' },
      { ...PUBLISH_CONFIG, provenance: true },
    ]) {
      expect(evaluateKitManifest({ ...kit, publishConfig }, library)).toEqual([
        `publishConfig must be exactly ${JSON.stringify(PUBLISH_CONFIG)}`,
      ]);
    }
    expect(
      evaluateKitManifest({ ...kit, repository: { ...kit.repository, directory: 'x' } }, library),
    ).toEqual(['repository.directory must be function-kit']);
    expect(evaluateKitManifest({ ...kit, version: '0.0.2' }, library)).toEqual([
      'the kit version must equal the library version 0.0.1',
    ]);
  });

  it('wants every package field, and the addresses of the library', () => {
    for (const field of ['name', 'description', 'license', 'homepage', 'bugs', 'keywords']) {
      expect(evaluateKitManifest({ ...kit, [field]: undefined }, library), field).toContain(
        `the field ${field} must be set`,
      );
    }
    expect(evaluateKitManifest({ ...kit, bugs: { url: 'https://x.invalid/' } }, library)).toEqual([
      'the repository and bugs addresses must be those of the library',
    ]);
  });

  it('refuses another entry, a library range or path, and install scripts', () => {
    const problems = evaluateKitManifest(
      {
        ...kit,
        main: 'index.js',
        dependencies: { [LIBRARY]: '^0.0.1' },
        scripts: { postinstall: 'node x.js' },
      },
      library,
    );
    expect(problems).toEqual([
      'main must be lib/index.js',
      `the peer range of firebase-functions must equal its dependency range`,
      `${LIBRARY} must be the exact library version 0.0.1`,
      'the script postinstall runs when the package is installed or published',
    ]);
    for (const spec of ['file:..', 'link:../x', 'git+https://example.invalid/x.git', '../x']) {
      expect(
        evaluateKitManifest(
          { ...kit, dependencies: { ...kit.dependencies, other: spec } },
          library,
        ),
        spec,
      ).toEqual([`other must come from the registry, not from ${spec}`]);
    }
  });
});

describe('declarations of the function kit', () => {
  it('accepts the declarations beside the built entry and no other file of lib', () => {
    expect(evaluateKitPack([...PACKED, 'lib/chunk.js', 'lib/chunk.d.ts'])).toEqual([]);
    expect(evaluateKitPack([...PACKED, 'lib/index.js.map'])).toEqual([
      'unexpected file in the kit package: lib/index.js.map',
    ]);
  });

  it('wants the types entry and the exports map of the manifest', () => {
    const without = { ...kit, types: undefined, exports: undefined };
    expect(evaluateKitManifest(without, library)).toEqual([
      'types must be lib/index.d.ts',
      'exports must map "." to ./lib/index.d.ts and ./lib/index.js',
    ]);
    expect(
      evaluateKitManifest({ ...kit, exports: { '.': { default: './lib/index.js' } } }, library),
    ).toEqual(['exports must map "." to ./lib/index.d.ts and ./lib/index.js']);
  });

  it('accepts a wrapper that builds and names the first error of one that does not', () => {
    expect(evaluateWrapperBuild(0, '')).toEqual([]);
    const output = [
      "/tmp/x/wrapper/src/index.ts(36,15): error TS7016: Could not find a declaration file for module 'kit'.",
      'Found 1 error.',
    ].join('\n');
    expect(evaluateWrapperBuild(2, output)).toEqual([
      "the wrapper that firebase-tools writes does not build against the packed kit: TS7016: Could not find a declaration file for module 'kit'.",
    ]);
    expect(evaluateWrapperBuild(1, '')).toEqual([
      'the wrapper that firebase-tools writes does not build against the packed kit: no message',
    ]);
  });

  it('writes the package name into the wrapper template', () => {
    expect(wrapperIndex('export * from "{{PACKAGE_NAME}}"; // {{PACKAGE_NAME}}', 'a-kit')).toBe(
      'export * from "a-kit"; // a-kit',
    );
  });
});

describe('the SDK peer range of the function kit', () => {
  it('equals the dependency range of firebase-functions, and is wanted', () => {
    expect(
      evaluateKitManifest(
        { ...kit, peerDependencies: { 'firebase-functions': '^7.0.0' } },
        library,
      ),
    ).toEqual(['the peer range of firebase-functions must equal its dependency range']);
    expect(evaluateKitManifest({ ...kit, peerDependencies: undefined }, library)).toEqual([
      'the peer range of firebase-functions must equal its dependency range',
    ]);
  });
});

describe('Node engine of the function kit', () => {
  const deps = {
    'firebase-admin': { node: '>=22' },
    stripe: { node: '>=20.1.0' },
    other: undefined,
  };

  it('accepts one exact major that the library and every dependency admit', () => {
    expect(evaluateKitEngines(kit, library, deps)).toEqual([]);
  });

  it.each(['>=22', '22.x', '^22', '', undefined])('refuses the engine %s', (node) => {
    expect(evaluateKitEngines({ engines: { node } }, library, deps)).toEqual([
      'engines.node of the kit must be one exact major such as "22"',
    ]);
  });

  it('names whoever does not admit that major', () => {
    expect(
      evaluateKitEngines({ engines: { node: '20' } }, library, {
        'firebase-admin': { node: '>=22' },
      }),
    ).toEqual([
      'the library asks for Node >=22, the kit runs on 20',
      'firebase-admin asks for Node >=22, the kit runs on 20',
    ]);
  });

  it('refuses a range that it cannot read', () => {
    expect(evaluateKitEngines(kit, library, { x: { node: '^20 || ^22' } })).toEqual([
      'x has a Node range this check cannot read: ^20 || ^22',
    ]);
    expect(evaluateKitEngines(kit, { name: 'l' }, {})).toEqual(['the library names no Node range']);
  });
});

describe('imports of the built kit', () => {
  it('accepts Node modules, relative files and declared dependencies with their subpaths', () => {
    const source = `import { a } from 'firebase-admin/app';\nimport 'node:fs';\nimport b from './b.js';`;
    expect(evaluateKitImports('lib/index.js', source, kit.dependencies)).toEqual([]);
  });

  it('names a package that the kit does not declare', () => {
    const source = `import x from 'left-pad';\nconst y = await import('@scope/pkg/sub');`;
    expect(evaluateKitImports('lib/index.js', source, kit.dependencies)).toEqual([
      'lib/index.js imports left-pad, which the kit does not declare',
      'lib/index.js imports @scope/pkg/sub, which the kit does not declare',
    ]);
  });

  it('asks for the library to stay an import, so that its code is not copied in', () => {
    expect(evaluateLibraryImport(['import { a } from "lib/lib";'], 'lib')).toEqual([]);
    expect(evaluateLibraryImport(['import { a } from "lib";'], 'lib')).toEqual([
      'the built kit does not import lib/lib: its code was copied in',
    ]);
    expect(evaluateLibraryImport(["import { a } from './lib.js';"], 'lib')).toEqual([
      'the built kit does not import lib/lib: its code was copied in',
    ]);
  });

  it('accepts exactly the three functions that a deployment creates', () => {
    expect(evaluateExports([...FUNCTIONS])).toEqual([]);
    expect(evaluateExports(['stripeWebhook', 'extra'])).toEqual([
      'the packed kit exports extra, stripeWebhook; expected createCheckoutSession, createPortalSession, stripeWebhook',
    ]);
  });
});

describe('the packages of the repository', () => {
  const root = ['package.json', { name: PACKAGE_NAME }];

  it('accepts the root and private manifests', () => {
    expect(
      evaluatePackages([root, ['test-app/package.json', { name: 'app', private: true }]]),
    ).toEqual([]);
  });

  it('refuses a second package that could be published, and the name of the former kit package anywhere', () => {
    expect(
      evaluatePackages([
        root,
        ['function-kit/package.json', { name: RETIRED_NAME, publishConfig: PUBLISH_CONFIG }],
        ['other/package.json', { name: 'other' }],
      ]),
    ).toEqual([
      `function-kit/package.json is named ${RETIRED_NAME}, which must never be published`,
      'function-kit/package.json is a second package that could be published: it must be private',
      'function-kit/package.json has publishConfig: only the root package is published',
      'other/package.json is a second package that could be published: it must be private',
    ]);
    expect(evaluatePackages([['package.json', { name: RETIRED_NAME }]])).toEqual([
      `package.json is named ${RETIRED_NAME}, which must never be published`,
    ]);
  });

  it('wants release-please to release the root only and to write no other manifest', () => {
    const one = {
      packages: { '.': { 'extra-files': [{ type: 'generic', path: 'src/index.ts' }] } },
    };
    expect(evaluateReleaseConfig(one)).toEqual([]);
    expect(
      evaluateReleaseConfig({
        packages: {
          '.': { 'extra-files': [{ type: 'json', path: 'function-kit/package.json' }] },
          'function-kit': {},
        },
      }),
    ).toEqual([
      'release-please must release the root package only',
      'release-please writes a version into function-kit/package.json: a second package',
    ]);
  });
});
