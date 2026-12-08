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

const entry = (name) => ({
  import: { types: `./dist/${name}.d.ts`, default: `./dist/${name}.js` },
  require: { types: `./dist/${name}.d.cts`, default: `./dist/${name}.cjs` },
});
const PACKED = [
  'README.md',
  'package.json',
  'rules/firestore.rules',
  'lib/index.js',
  'lib/index.d.ts',
];
const pkg = {
  name: PACKAGE_NAME,
  version: '0.0.1',
  description: 'd',
  license: 'Apache-2.0',
  publishConfig: PUBLISH_CONFIG,
  repository: { type: 'git', url: 'git+https://example.invalid/repo.git' },
  homepage: 'https://example.invalid/',
  bugs: { url: 'https://example.invalid/issues' },
  keywords: ['k'],
  main: './dist/main.cjs',
  types: './dist/main.d.ts',
  exports: { '.': entry('main'), './lib': entry('index'), './package.json': './package.json' },
  engines: { node: '>=22' },
  peerDependencies: { 'firebase-functions': '^7.4.0' },
  dependencies: {
    'firebase-admin': '^14.2.0',
    'firebase-functions': '^7.4.0',
    stripe: '>=23.2.0 <24',
  },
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

describe('declarations of the function kit', () => {
  it('accepts the declarations beside the built entry and no other file of lib', () => {
    expect(evaluateKitPack([...PACKED, 'lib/chunk.js', 'lib/chunk.d.ts'])).toEqual([]);
    expect(evaluateKitPack([...PACKED, 'lib/index.js.map'])).toEqual([
      'unexpected file in the kit package: lib/index.js.map',
    ]);
  });
});

describe('manifest of the package', () => {
  it('accepts the one public package with the functions as its main entry and the library as ./lib', () => {
    expect(evaluateKitManifest(pkg)).toEqual([]);
  });

  it('refuses another name, the name of the former kit package, a private package and other publish settings', () => {
    expect(evaluateKitManifest({ ...pkg, name: RETIRED_NAME })).toEqual([
      `the package must be named ${PACKAGE_NAME}`,
    ]);
    expect(evaluateKitManifest({ ...pkg, private: true })).toEqual([
      'private must not be set: the package is published',
    ]);
    for (const publishConfig of [
      undefined,
      { access: 'public' },
      { access: 'public', tag: 'latest' },
    ]) {
      expect(evaluateKitManifest({ ...pkg, publishConfig })).toEqual([
        `publishConfig must be exactly ${JSON.stringify(PUBLISH_CONFIG)}`,
      ]);
    }
  });

  it('wants every package field', () => {
    for (const field of ['description', 'license', 'repository', 'homepage', 'bugs', 'keywords']) {
      expect(evaluateKitManifest({ ...pkg, [field]: undefined }), field).toEqual([
        `the field ${field} must be set`,
      ]);
    }
  });

  it('refuses the library as the main entry, and an entry map without the functions or the library', () => {
    expect(
      evaluateKitManifest({
        ...pkg,
        main: './dist/index.cjs',
        exports: { '.': entry('index'), './package.json': './package.json' },
      }),
    ).toEqual([
      'main and types must be the functions: ./dist/main.cjs and ./dist/main.d.ts',
      'exports must map "." to the functions in dist/main, for import and require',
      'exports must map "./lib" to the library in dist/index, for import and require',
    ]);
  });

  it('wants both SDKs as dependencies and firebase-functions as the only peer, with the same range', () => {
    expect(
      evaluateKitManifest({
        ...pkg,
        dependencies: { stripe: '>=23.2.0 <24' },
        peerDependencies: { 'firebase-functions': '^7.4.0', stripe: '>=23' },
      }),
    ).toEqual([
      'firebase-admin must be a dependency',
      'firebase-functions must be a dependency',
      'the only peer must be firebase-functions, with its dependency range',
    ]);
    expect(
      evaluateKitManifest({ ...pkg, peerDependencies: { 'firebase-functions': '^7.0.0' } }),
    ).toEqual(['the only peer must be firebase-functions, with its dependency range']);
  });

  it('refuses a local or git dependency and install scripts', () => {
    for (const spec of ['file:..', 'link:../x', 'git+https://example.invalid/x.git', '../x']) {
      expect(
        evaluateKitManifest({ ...pkg, dependencies: { ...pkg.dependencies, other: spec } }),
        spec,
      ).toEqual([`other must come from the registry, not from ${spec}`]);
    }
    expect(evaluateKitManifest({ ...pkg, scripts: { postinstall: 'node x.js' } })).toEqual([
      'the script postinstall runs when the package is installed or published',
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

describe('the wrapper that the install writes', () => {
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

describe('Node engine of the package', () => {
  const deps = {
    'firebase-admin': { node: '>=22' },
    stripe: { node: '>=20.1.0' },
    other: undefined,
  };

  it('accepts a floor that every runtime dependency admits', () => {
    expect(evaluateKitEngines(pkg, deps)).toEqual([]);
  });

  it.each(['22', '22.x', '^22', '>=22.1', '', undefined])('refuses the engine %s', (node) => {
    expect(evaluateKitEngines({ engines: { node } }, deps)).toEqual([
      'engines.node of the package must be a floor such as ">=22"',
    ]);
  });

  it('names a dependency that asks for more, and a range it cannot read', () => {
    expect(evaluateKitEngines({ engines: { node: '>=20' } }, deps)).toEqual([
      'firebase-admin asks for Node >=22, the package admits >=20',
    ]);
    expect(evaluateKitEngines(pkg, { x: { node: '^20 || ^22' } })).toEqual([
      'x has a Node range this check cannot read: ^20 || ^22',
    ]);
  });
});

describe('imports of the built functions', () => {
  it("accepts Node modules, relative files, declared dependencies with their subpaths and the library's entry", () => {
    const source = `import { a } from 'firebase-admin/app';\nimport 'node:fs';\nimport b from './b.js';\nimport { c } from '${PACKAGE_NAME}/lib';`;
    expect(
      evaluateKitImports('dist/main.js', source, pkg.dependencies, [`${PACKAGE_NAME}/lib`]),
    ).toEqual([]);
  });

  it('names a package that the package does not declare', () => {
    const source = `import x from 'left-pad';\nconst y = await import('@scope/pkg/sub');\nimport z from '${PACKAGE_NAME}';`;
    expect(evaluateKitImports('dist/main.js', source, pkg.dependencies, [])).toEqual([
      'dist/main.js imports left-pad, which the package does not declare',
      'dist/main.js imports @scope/pkg/sub, which the package does not declare',
      `dist/main.js imports ${PACKAGE_NAME}, which the package does not declare`,
    ]);
  });

  it('asks for the library to stay an import of its ./lib entry, so that its code is not copied in', () => {
    expect(evaluateLibraryImport(['import { a } from "lib/lib";'], 'lib')).toEqual([]);
    for (const source of ['import { a } from "lib";', "import { a } from './lib.js';"]) {
      expect(evaluateLibraryImport([source], 'lib')).toEqual([
        "the built functions do not import lib/lib: the library's code was copied in",
      ]);
    }
  });

  it('accepts exactly the three functions that a deployment creates, in either format', () => {
    expect(evaluateExports([...FUNCTIONS])).toEqual([]);
    expect(evaluateExports(['stripeWebhook', 'extra'], 'CommonJS')).toEqual([
      'the packed main entry exports extra, stripeWebhook through CommonJS; expected createCheckoutSession, createPortalSession, stripeWebhook',
    ]);
  });
});
