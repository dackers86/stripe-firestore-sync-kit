// Function kit check (standard library only). After the build: the package is one package, which is the installable kit and the library.
// `npm pack` of the root must carry the built functions (dist/main.*) and the library (dist/index.*) with their declarations, the rules, the
// readme and the manifest; the manifest names the package, is public under the next tag, maps the main entry to the functions and ./lib to
// the library, declares firebase-functions as a dependency and a peer with the same range, and runs nothing at install; engines.node is a
// ">=N" range that every runtime dependency admits; the built functions import only Node's own modules, declared dependencies and the
// library's ./lib entry. No other package in the repository can be published: every other manifest is private, none carries the name of
// the former separate kit package, and release-please releases the root only. Then the package is packed, unpacked with tar into a scratch
// folder beside links to this repository's node_modules, and its main entry is loaded there through ESM and CommonJS. Last, the wrapper
// that `firebase functions:kits:install --package` writes (the template files of the pinned firebase-tools: its tsconfig and `index.ts`) is
// built against the packed package, which needs the declarations. No package is installed and no registry is asked for anything.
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
  'firestore.rules',
  'dist/main.js',
  'dist/main.cjs',
  'dist/main.d.ts',
  'dist/main.d.cts',
  'dist/index.js',
  'dist/index.cjs',
  'dist/index.d.ts',
  'dist/index.d.cts',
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

/** -> [problem strings] for the list of packed paths: what the kit needs. Every other file is the business of check-pack. */
export function evaluateKitPack(paths) {
  return REQUIRED.filter((p) => !paths.includes(p)).map((p) => `missing from the package: ${p}`);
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
  // The optional functions are exported as empty names unless `ENABLE_CONFIRM_CHECKOUT` or `ENABLE_SCHEDULED_BACKFILL` is `on`; an empty name deploys nothing.
  const found = [...names]
    .filter((name) => name !== 'confirmCheckoutSession' && name !== 'recoverMissedEvents')
    .sort()
    .join(', ');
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
    `the wrapper that firebase-tools writes does not build against the packed package: ${message ?? 'no message'}`,
  ];
}

/** The wrapper's `index.ts` as firebase-tools writes it for a kit installed from npm. */
export function wrapperIndex(template, packageName) {
  return template.replace(/{{PACKAGE_NAME}}/g, packageName);
}

const run = (cmd, args, cwd) =>
  execFileSync(cmd, args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
const json = (path) => JSON.parse(readFileSync(path, 'utf8'));

function main() {
  const root = join(fileURLToPath(new URL('.', import.meta.url)), '..');
  const work = mkdtempSync(join(tmpdir(), 'kit-check-'));
  try {
    const pkg = json(join(root, 'package.json'));
    const engines = Object.fromEntries(
      Object.keys(pkg.dependencies ?? {}).map((n) => [
        n,
        json(join(root, 'node_modules', n, 'package.json')).engines,
      ]),
    );
    const manifests = run('git', ['ls-files', '*package.json'], root)
      .split('\n')
      .filter((p) => p !== '' && !p.includes('node_modules/'))
      .map((p) => [p, json(join(root, p))]);

    const [packed] = JSON.parse(
      run('npm', ['pack', '--json', '--ignore-scripts', '--pack-destination', work], root),
    );
    const paths = packed.files.map((f) => f.path);
    const project = join(work, 'project');
    const modules = join(project, 'node_modules');
    const unpacked = join(modules, pkg.name);
    mkdirSync(unpacked, { recursive: true });
    run('tar', ['-xzf', join(work, packed.filename), '--strip-components=1', '-C', unpacked], work);

    const problems = [
      ...evaluateKitPack(paths),
      ...evaluateKitManifest(pkg),
      ...evaluateKitEngines(pkg, engines),
      ...evaluatePackages(manifests),
      ...evaluateReleaseConfig(json(join(root, 'release-please-config.json'))),
    ];
    const sources = [];
    for (const path of paths.filter((p) => /^dist\/main\.c?js$/.test(p))) {
      const source = readFileSync(join(unpacked, path), 'utf8');
      sources.push(source);
      problems.push(
        ...evaluateKitImports(path, source, pkg.dependencies ?? {}, [`${pkg.name}/lib`]),
      );
    }
    problems.push(...evaluateLibraryImport(sources, pkg.name));

    for (const entry of readdirSync(join(root, 'node_modules'))) {
      if (!entry.startsWith('.') && !pkg.name.startsWith(`${entry}/`))
        symlinkSync(join(root, 'node_modules', entry), join(modules, entry));
    }
    // the package's own scope holds only the package itself
    const esm = run(
      'node',
      [
        '--input-type=module',
        '-e',
        `console.log(JSON.stringify(Object.keys(await import('${pkg.name}'))))`,
      ],
      project,
    );
    problems.push(...evaluateExports(JSON.parse(esm), 'ESM'));
    const cjs = run(
      'node',
      ['-e', `console.log(JSON.stringify(Object.keys(require('${pkg.name}'))))`],
      project,
    );
    problems.push(...evaluateExports(JSON.parse(cjs), 'CommonJS'));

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
      wrapperIndex(readFileSync(join(templates, 'index-kit.ts'), 'utf8'), pkg.name),
    );
    mkdirSync(dirname(join(wrapper, 'node_modules', pkg.name)), { recursive: true });
    symlinkSync(unpacked, join(wrapper, 'node_modules', pkg.name));
    for (const sdk of ['firebase-functions', 'firebase-admin'])
      symlinkSync(join(root, 'node_modules', sdk), join(wrapper, 'node_modules', sdk));
    const build = spawnSync(join(root, 'node_modules', '.bin', 'tsc'), ['-p', wrapper], {
      encoding: 'utf8',
    });
    problems.push(...evaluateWrapperBuild(build.status, `${build.stdout}${build.stderr}`));

    for (const p of problems) console.error(p);
    console.log(
      `kit:check: ${String(paths.length)} packed files, Node ${String(pkg.engines?.node)}, ${String(manifests.length)} manifests, functions loaded from the packed package through ESM and CommonJS, wrapper built: ${problems.length ? 'FAILED' : 'ok'}`,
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
