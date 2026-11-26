// Function kit package check (standard library only). After the build: `npm pack --dry-run` of function-kit/ must list only the built
// code, the rules, the guide and the manifest; the manifest stays private, depends on the library by path and runs nothing at install;
// engines.node is one exact major that the library and the kit's dependencies admit; the built code imports only declared packages.
// Then both packages are packed, unpacked with tar into a scratch folder beside links to this repository's node_modules, and the kit's
// entry is loaded there. No package is installed and no registry is asked for anything.
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync } from 'node:fs';
import { builtinModules } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isMain } from './is-main.mjs';

const REQUIRED = ['README.md', 'package.json', 'rules/firestore.rules', 'lib/index.js'];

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
      .filter((p) => !REQUIRED.includes(p) && !/^lib\/[^/]+\.js$/.test(p))
      .map((p) => `unexpected file in the kit package: ${p}`),
    ...REQUIRED.filter((p) => !paths.includes(p)).map((p) => `missing from the kit package: ${p}`),
  ];
}

/** -> [problem strings] for the parsed package.json of the kit and of the library. */
export function evaluateKitManifest(kit, library) {
  const problems = [];
  if (kit.private !== true) problems.push('the kit package must be private until publication');
  if (kit.main !== 'lib/index.js') problems.push('main must be lib/index.js');
  if (kit.dependencies?.[library.name] !== 'file:..')
    problems.push(`${library.name} must be a path to this repository (file:..)`);
  for (const name of INSTALL_SCRIPTS) {
    if (kit.scripts?.[name] !== undefined)
      problems.push(`the script ${name} runs when the package is installed or published`);
  }
  if (kit.publishConfig !== undefined) problems.push('publishConfig must not be set');
  return problems;
}

/** -> [problem strings]. `dependencies` maps a package name to its `engines`; only ranges of the form ">=N[.N[.N]]" are read. */
export function evaluateKitEngines(kit, library, dependencies) {
  const node = kit.engines?.node;
  if (!/^\d+$/.test(node ?? ''))
    return ['engines.node of the kit must be one exact major such as "22"'];
  if (library.engines?.node === undefined) return ['the library names no Node range'];
  const asks = [
    ['the library', library.engines.node],
    ...Object.entries(dependencies).map(([name, engines]) => [name, engines?.node]),
  ];
  const problems = [];
  for (const [name, range] of asks) {
    if (range === undefined) continue;
    const floor = /^>=\s*(\d+)(?:\.\d+){0,2}$/.exec(range);
    if (!floor) problems.push(`${name} has a Node range this check cannot read: ${range}`);
    else if (Number(node) < Number(floor[1]))
      problems.push(`${name} asks for Node ${range}, the kit runs on ${node}`);
  }
  return problems;
}

/** -> [problem strings] for the text of a built file: Node's own modules, relative files and declared dependencies only. */
export function evaluateKitImports(file, source, dependencies) {
  const specifiers = new Set();
  for (const m of source.matchAll(
    /(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire\(\s*)["']([^"']+)["']/g,
  ))
    specifiers.add(m[1]);
  return [...specifiers]
    .filter((spec) => {
      if (spec.startsWith('.') || spec.startsWith('node:')) return false;
      const parts = spec.split('/');
      const name = spec.startsWith('@') ? parts.slice(0, 2).join('/') : parts[0];
      return !builtinModules.includes(name) && !Object.hasOwn(dependencies, name);
    })
    .map((spec) => `${file} imports ${spec}, which the kit does not declare`);
}

/** -> [problem strings]: the library stays an import of the built code, so that a fix reaches the kit through its dependency. */
export function evaluateLibraryImport(sources, name) {
  const imported = sources.some(
    (s) => s.includes(`from "${name}"`) || s.includes(`from '${name}'`),
  );
  return imported ? [] : [`the built kit does not import ${name}: its code was copied in`];
}

/** -> [problem strings] for the names that the packed entry exports. */
export function evaluateExports(names) {
  const found = [...names].sort().join(', ');
  const expected = FUNCTIONS.join(', ');
  return found === expected ? [] : [`the packed kit exports ${found}; expected ${expected}`];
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
      ...evaluateKitManifest(kit, library),
      ...evaluateKitEngines(kit, library, engines),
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

    for (const p of problems) console.error(p);
    console.log(
      `kit:check: ${String(paths.length)} packed files, Node ${String(kit.engines?.node)}, entry loaded from the packed kit and library: ${problems.length ? 'FAILED' : 'ok'}`,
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
