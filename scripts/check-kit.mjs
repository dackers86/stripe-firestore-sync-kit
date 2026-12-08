// Function kit package check (standard library only). After the build: `npm pack --dry-run` of function-kit/ must list only the built
// code and its declarations, the rules, the guide and the manifest; the manifest is public under the next tag, depends on the library by its exact version and runs nothing at install;
// engines.node is one exact major that the library and the kit's dependencies admit; the built code imports only declared packages.
// Then both packages are packed, unpacked with tar into a scratch folder beside links to this repository's node_modules, and the kit's
// entry is loaded there. Last, the wrapper that `firebase functions:kits:install --package` writes (the template files of the pinned
// firebase-tools: its tsconfig and `index.ts`) is built against the packed kit, which needs the declarations. No package is installed and no
// registry is asked for anything.
import { execFileSync, spawnSync } from 'node:child_process';
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { builtinModules } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PUBLISH_CONFIG } from './check-pack.mjs';
import { isMain } from './is-main.mjs';

/** The one published package. */
export const PACKAGE_NAME = '@dacks_developer/stripe-firestore-sync-kit';

/** The name of the former separate kit package, which must never be a package of this repository again. */
export const RETIRED_NAME = '@dacks_developer/stripe-firestore-sync-function-kit';

const REQUIRED = [
  'README.md',
  'package.json',
  'rules/firestore.rules',
  'lib/index.js',
  'lib/index.d.ts',
];

/** The functions that deploying the kit creates. */
export const FUNCTIONS = ['createCheckoutSession', 'createPortalSession', 'stripeWebhook'];

const INSTALL_SCRIPTS = [
  'preinstall',
  'install',
  'postinstall',
  'prepare',
  'prepublish',
  'prepublishOnly',
  'prepack',
  'postpack',
  'publish',
  'postpublish',
];

/** -> [problem strings] for the list of packed paths. */
export function evaluateKitPack(paths) {
  return [
    ...paths
      .filter(
        (p) =>
          !REQUIRED.includes(p) &&
          p !== 'npm-shrinkwrap.json' &&
          !/^lib\/[^/]+\.(js|d\.ts)$/.test(p),
      )
      .map((p) => `unexpected file in the kit package: ${p}`),
    ...REQUIRED.filter((p) => !paths.includes(p)).map((p) => `missing from the kit package: ${p}`),
  ];
}

const entry = (name) => ({
  import: { types: `./dist/${name}.d.ts`, default: `./dist/${name}.js` },
  require: { types: `./dist/${name}.d.cts`, default: `./dist/${name}.cjs` },
});

/** -> [problem strings] for the parsed package.json. */
export function evaluateKitManifest(pkg) {
  const problems = [];
  if (pkg.name !== PACKAGE_NAME) problems.push(`the package must be named ${PACKAGE_NAME}`);
  if (pkg.private !== undefined) problems.push('private must not be set: the package is published');
  if (JSON.stringify(pkg.publishConfig) !== JSON.stringify(PUBLISH_CONFIG))
    problems.push(`publishConfig must be exactly ${JSON.stringify(PUBLISH_CONFIG)}`);
  for (const field of ['description', 'license', 'repository', 'homepage', 'bugs', 'keywords']) {
    if (pkg[field] === undefined || pkg[field] === '')
      problems.push(`the field ${field} must be set`);
  }
  if (pkg.main !== './dist/main.cjs' || pkg.types !== './dist/main.d.ts')
    problems.push('main and types must be the functions: ./dist/main.cjs and ./dist/main.d.ts');
  if (JSON.stringify(pkg.exports?.['.']) !== JSON.stringify(entry('main')))
    problems.push('exports must map "." to the functions in dist/main, for import and require');
  if (JSON.stringify(pkg.exports?.['./lib']) !== JSON.stringify(entry('index')))
    problems.push('exports must map "./lib" to the library in dist/index, for import and require');
  for (const sdk of ['firebase-admin', 'firebase-functions']) {
    if (pkg.dependencies?.[sdk] === undefined) problems.push(`${sdk} must be a dependency`);
  }
  if (
    Object.keys(pkg.peerDependencies ?? {}).join() !== 'firebase-functions' ||
    pkg.peerDependencies['firebase-functions'] !== pkg.dependencies?.['firebase-functions']
  )
    problems.push('the only peer must be firebase-functions, with its dependency range');
  for (const [name, spec] of Object.entries(pkg.dependencies ?? {})) {
    if (/^(file|link|git|github|https?)[+:]|^\.{1,2}\//.test(spec))
      problems.push(`${name} must come from the registry, not from ${spec}`);
  }
  for (const name of INSTALL_SCRIPTS) {
    if (pkg.scripts?.[name] !== undefined)
      problems.push(`the script ${name} runs when the package is installed or published`);
  }
  return problems;
}

/**
 * -> [problem strings]. The package names a Node floor (">=N"), which every runtime dependency must admit; `dependencies` maps a package
 * name to its `engines`, and only ranges of the form ">=N[.N[.N]]" are read. The exact runtime of a deployment is the one the install
 * wrapper's own manifest names.
 */
export function evaluateKitEngines(pkg, dependencies) {
  const floor = /^>=\s*(\d+)$/.exec(pkg.engines?.node ?? '');
  if (!floor) return ['engines.node of the package must be a floor such as ">=22"'];
  const problems = [];
  for (const [name, engines] of Object.entries(dependencies)) {
    const range = engines?.node;
    if (range === undefined) continue;
    const asks = /^>=\s*(\d+)(?:\.\d+){0,2}$/.exec(range);
    if (!asks) problems.push(`${name} has a Node range this check cannot read: ${range}`);
    else if (Number(floor[1]) < Number(asks[1]))
      problems.push(`${name} asks for Node ${range}, the package admits ${pkg.engines.node}`);
  }
  return problems;
}

/** -> [problem strings] for the text of a built file of the functions: Node's own modules, relative files, declared dependencies and `allowed`. */
export function evaluateKitImports(file, source, dependencies, allowed = []) {
  const specifiers = new Set();
  for (const m of source.matchAll(
    /(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire\(\s*)["']([^"']+)["']/g,
  ))
    specifiers.add(m[1]);
  return [...specifiers]
    .filter((spec) => {
      if (spec.startsWith('.') || spec.startsWith('node:') || allowed.includes(spec)) return false;
      const parts = spec.split('/');
      const name = spec.startsWith('@') ? parts.slice(0, 2).join('/') : parts[0];
      return !builtinModules.includes(name) && !Object.hasOwn(dependencies, name);
    })
    .map((spec) => `${file} imports ${spec}, which the package does not declare`);
}

/** -> [problem strings]: the functions import the library's `./lib` entry, so both entries load the same library code. */
export function evaluateLibraryImport(sources, name) {
  const lib = `${name}/lib`;
  const imported = sources.some((s) => s.includes(`from "${lib}"`) || s.includes(`from '${lib}'`));
  return imported
    ? []
    : [`the built functions do not import ${lib}: the library's code was copied in`];
}

/** -> [problem strings] for the names that the packed main entry exports, through `format`. */
export function evaluateExports(names, format = 'ESM') {
  const found = [...names].sort().join(', ');
  const expected = FUNCTIONS.join(', ');
  return found === expected
    ? []
    : [`the packed main entry exports ${found} through ${format}; expected ${expected}`];
}

/**
 * -> [problem strings] for the manifests of the repository, as [path, manifest] pairs: only the root may be published, and the name of the
 * former separate kit package is never used again.
 */
export function evaluatePackages(manifests) {
  const problems = [];
  for (const [path, manifest] of manifests) {
    if (manifest.name === RETIRED_NAME)
      problems.push(`${path} is named ${RETIRED_NAME}, which must never be published`);
    if (path === 'package.json') continue;
    if (manifest.private !== true)
      problems.push(`${path} is a second package that could be published: it must be private`);
    if (manifest.publishConfig !== undefined)
      problems.push(`${path} has publishConfig: only the root package is published`);
  }
  return problems;
}

/** -> [problem strings] for release-please-config.json: it releases the root package only, and writes its version into no other manifest. */
export function evaluateReleaseConfig(config) {
  const problems = [];
  const packages = Object.keys(config.packages ?? {});
  if (packages.join() !== '.') problems.push('release-please must release the root package only');
  for (const file of Object.values(config.packages ?? {}).flatMap((p) => p['extra-files'] ?? [])) {
    const path = typeof file === 'string' ? file : file.path;
    if (/(^|\/)package\.json$/.test(path ?? ''))
      problems.push(`release-please writes a version into ${path}: a second package`);
  }
  return problems;
}

/** -> [problem strings] for the compiler output of the wrapper build: a build with any error stops the installer, so none is accepted. */
export function evaluateWrapperBuild(status, output) {
  if (status === 0) return [];
  const message = /error (TS\d+: .*)/.exec(output)?.[1];
  return [
    `the wrapper that firebase-tools writes does not build against the packed kit: ${message ?? 'no message'}`,
  ];
}

/** The wrapper's `index.ts` as firebase-tools writes it for a kit installed from npm. */
export function wrapperIndex(template, packageName) {
  return template.replace(/{{PACKAGE_NAME}}/g, packageName);
}

const run = (cmd, args, cwd) =>
  execFileSync(cmd, args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
const json = (path) => JSON.parse(readFileSync(path, 'utf8'));

/** Packs the folder and unpacks it into `into`. -> the packed paths */
function unpack(folder, work, into) {
  const [packed] = JSON.parse(
    run('npm', ['pack', '--json', '--ignore-scripts', '--pack-destination', work], folder),
  );
  mkdirSync(into, { recursive: true });
  run('tar', ['-xzf', join(work, packed.filename), '--strip-components=1', '-C', into], work);
  return packed.files.map((f) => f.path);
}

function main() {
  const root = join(fileURLToPath(new URL('.', import.meta.url)), '..');
  const folder = join(root, 'function-kit');
  const work = mkdtempSync(join(tmpdir(), 'kit-check-'));
  try {
    const library = json(join(root, 'package.json'));
    const kit = json(join(folder, 'package.json'));
    const names = Object.keys(kit.dependencies ?? {});
    const installed = names.filter((n) => n !== library.name);
    const engines = Object.fromEntries(
      installed.map((n) => [n, json(join(root, 'node_modules', n, 'package.json')).engines]),
    );

    const project = join(work, 'kit');
    const paths = unpack(folder, work, project);
    const problems = [
      ...evaluateKitPack(paths),
      ...evaluateKitManifest(library),
      ...evaluateKitEngines(kit, { ...engines, [library.name]: library.engines }),
    ];
    const sources = [];
    for (const path of paths.filter((p) => p.startsWith('lib/'))) {
      const source = readFileSync(join(project, path), 'utf8');
      sources.push(source);
      problems.push(...evaluateKitImports(path, source, kit.dependencies ?? {}));
    }
    problems.push(...evaluateLibraryImport(sources, library.name));

    const modules = join(project, 'node_modules');
    mkdirSync(modules);
    for (const entry of readdirSync(join(root, 'node_modules'))) {
      if (entry !== library.name)
        symlinkSync(join(root, 'node_modules', entry), join(modules, entry));
    }
    unpack(root, work, join(modules, library.name));
    const loaded = run(
      'node',
      [
        '--input-type=module',
        '-e',
        "console.log(JSON.stringify(Object.keys(await import('./lib/index.js'))))",
      ],
      project,
    );
    problems.push(...evaluateExports(JSON.parse(loaded)));

    // The wrapper: the kit's source folder as the CLI writes it, built with its own tsconfig and the compiler of this repository.
    const templates = join(
      root,
      'node_modules',
      'firebase-tools',
      'templates',
      'init',
      'functions',
      'typescript',
    );
    const wrapper = join(work, 'wrapper');
    mkdirSync(join(wrapper, 'src'), { recursive: true });
    mkdirSync(join(wrapper, 'node_modules'));
    copyFileSync(join(templates, 'tsconfig.json'), join(wrapper, 'tsconfig.json'));
    writeFileSync(
      join(wrapper, 'src', 'index.ts'),
      wrapperIndex(readFileSync(join(templates, 'index-kit.ts'), 'utf8'), kit.name),
    );
    mkdirSync(dirname(join(wrapper, 'node_modules', kit.name)), { recursive: true });
    symlinkSync(project, join(wrapper, 'node_modules', kit.name));
    for (const sdk of ['firebase-functions', 'firebase-admin'])
      symlinkSync(join(root, 'node_modules', sdk), join(wrapper, 'node_modules', sdk));
    const build = spawnSync(join(root, 'node_modules', '.bin', 'tsc'), ['-p', wrapper], {
      encoding: 'utf8',
    });
    problems.push(...evaluateWrapperBuild(build.status, `${build.stdout}${build.stderr}`));

    for (const p of problems) console.error(p);
    console.log(
      `kit:check: ${String(paths.length)} packed files, Node ${String(kit.engines?.node)}, entry loaded from the packed kit and library, wrapper built: ${problems.length ? 'FAILED' : 'ok'}`,
    );
    return problems.length ? 1 : 0;
  } catch (error) {
    console.error(
      `kit:check: ${String(error.stderr ?? error.message)
        .split('\n')
        .slice(0, 5)
        .join('\n')} (run the build first)`,
    );
    return 2;
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

if (isMain(import.meta.url)) process.exitCode = main();
