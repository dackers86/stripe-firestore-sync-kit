// The installable function kit (standard library only). `node scripts/kit-bundle.mjs <new folder>` writes the source folder that
// `firebase functions:kits:install --package` writes into `function-kits/<kit>/source`, for this repository's build instead of a published
// version: the wrapper from the templates of the pinned firebase-tools (its package.json, tsconfig.json and src/index.ts, with the Firebase SDKs
// the install would save), the packed package beside it as a local file, npm settings with the audit and funding requests off, and a lock file
// taken from this repository's own. It installs with `npm ci --no-audit --no-fund` and needs no edit. `--check` makes such a folder in a scratch
// place, installs it with `--offline`, builds the wrapper and loads it. Nothing is published, and the package is never looked up in a registry.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { createRequire } from 'node:module';
import { basename, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { FUNCTIONS, wrapperIndex } from './check-kit.mjs';
import { isMain } from './is-main.mjs';

const json = (path) => JSON.parse(readFileSync(path, 'utf8'));
const write = (path, value) => writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);

/** The names a lock entry needs: its dependencies, and its peer dependencies that are not optional. */
function needs(entry) {
  const peers = Object.keys(entry.peerDependencies ?? {}).filter(
    (name) => entry.peerDependenciesMeta?.[name]?.optional !== true,
  );
  return {
    required: [...Object.keys(entry.dependencies ?? {}), ...peers],
    optional: Object.keys(entry.optionalDependencies ?? {}),
  };
}

/** Where `name` is installed as seen from the lock path `from`: the nearest `node_modules` upwards, as Node resolves it. */
function find(packages, from, name) {
  for (let base = from; ; base = base.slice(0, Math.max(0, base.lastIndexOf('/node_modules/')))) {
    const path = `${base === '' ? '' : `${base}/`}node_modules/${name}`;
    if (packages[path] !== undefined) return path;
    if (base === '') return undefined;
  }
}

/**
 * The lock file for the manifest `kit`: the entries of `rootLock` that its dependencies and development dependencies need, without their
 * development marks, and, when `libraryName` is given, that package as the local file `libraryEntry` describes. A required package that the
 * root lock does not hold throws.
 */
export function bundleLock(rootLock, kit, libraryName, libraryEntry) {
  const source = rootLock.packages;
  const packages = {
    '': {
      name: kit.name,
      version: kit.version,
      dependencies: kit.dependencies,
      devDependencies: kit.devDependencies,
      peerDependencies: kit.peerDependencies,
      engines: kit.engines,
    },
  };
  const queue = [...Object.keys(kit.dependencies ?? {}), ...Object.keys(kit.devDependencies ?? {})]
    .filter((name) => name !== libraryName)
    .map((name) => ['', name, true]);
  if (libraryName !== undefined) {
    packages[`node_modules/${libraryName}`] = libraryEntry;
    queue.push(...needs(libraryEntry).required.map((name) => ['', name, true]));
  }
  while (queue.length > 0) {
    const [from, name, required] = queue.shift();
    if (name === libraryName) continue;
    const path = find(source, from, name);
    if (path === undefined) {
      if (required)
        throw new Error(`the lock file holds no ${name}, which ${from || 'the kit'} needs`);
      continue;
    }
    if (packages[path] !== undefined) continue;
    const entry = { ...source[path] };
    delete entry.dev;
    delete entry.devOptional;
    delete entry.peer;
    packages[path] = entry;
    const next = needs(entry);
    queue.push(...next.required.map((n) => [path, n, true]));
    queue.push(...next.optional.map((n) => [path, n, false]));
  }
  return {
    name: kit.name,
    version: kit.version,
    lockfileVersion: rootLock.lockfileVersion,
    requires: true,
    packages,
  };
}

/** -> [problem strings] for a folder with this manifest: every local dependency must be a file inside the folder, or it needs an edit. */
export function editProblems(manifest, folder, exists = existsSync) {
  return Object.entries(manifest.dependencies ?? {})
    .filter(([, spec]) => spec.startsWith('file:'))
    .filter(([, spec]) => {
      const target = resolve(folder, spec.slice('file:'.length));
      const inside = relative(resolve(folder), target);
      return inside === '' || inside.startsWith('..') || !exists(target);
    })
    .map(
      ([name, spec]) =>
        `${name} points at ${spec}, which is not a file in the folder: it needs an edit before it installs`,
    );
}

const run = (cmd, args, cwd) =>
  execFileSync(cmd, args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

/** Packs the package in `folder` into `into`; returns the file's path. */
function pack(folder, into) {
  const [packed] = JSON.parse(
    run('npm', ['pack', '--json', '--ignore-scripts', '--pack-destination', into], folder),
  );
  return join(into, packed.filename);
}

/** The folder of the pinned firebase-tools templates for a kit's source folder. */
const templates = (root) =>
  join(root, 'node_modules', 'firebase-tools', 'templates', 'init', 'functions', 'typescript');

/** The newest Node runtime of the pinned firebase-tools, which its install writes into the wrapper's engines, as in "24". */
export function wrapperRuntime(root) {
  const require = createRequire(join(root, 'package.json'));
  const supported = require('firebase-tools/lib/deploy/functions/runtimes/supported');
  return supported.latest('nodejs').replace('nodejs', '');
}

/**
 * The wrapper's manifest as the install writes it: the template with its runtime, the package, and the Firebase SDKs at the versions this
 * repository installs (the install saves `firebase-functions` and `firebase-admin` with a caret on the versions it installed).
 */
export function wrapperManifest(template, runtime, name, file, installed) {
  const manifest = JSON.parse(template.replace(/{{RUNTIME}}/g, runtime));
  manifest.dependencies = {
    [name]: `file:${file}`,
    'firebase-admin': `^${installed['firebase-admin']}`,
    'firebase-functions': `^${installed['firebase-functions']}`,
  };
  return manifest;
}

/** Writes the installable folder. `work` is a scratch folder for the packed file. */
export function writeBundle(root, work, into) {
  if (existsSync(into) && readdirSync(into).length > 0) throw new Error(`${into} is not empty`);
  const pkg = json(join(root, 'package.json'));
  const rootLock = json(join(root, 'package-lock.json'));
  const packed = pack(root, work);
  const file = basename(packed);
  mkdirSync(join(into, 'src'), { recursive: true });
  cpSync(packed, join(into, file));
  const installed = Object.fromEntries(
    ['firebase-admin', 'firebase-functions'].map((n) => [
      n,
      rootLock.packages[`node_modules/${n}`].version,
    ]),
  );
  const manifest = wrapperManifest(
    readFileSync(join(templates(root), 'package-kit.json'), 'utf8'),
    wrapperRuntime(root),
    pkg.name,
    file,
    installed,
  );
  write(join(into, 'package.json'), manifest);
  cpSync(join(templates(root), 'tsconfig.json'), join(into, 'tsconfig.json'));
  writeFileSync(
    join(into, 'src', 'index.ts'),
    wrapperIndex(readFileSync(join(templates(root), 'index-kit.ts'), 'utf8'), pkg.name),
  );
  writeFileSync(join(into, '.npmrc'), 'audit=false\nfund=false\n');
  const integrity = `sha512-${createHash('sha512').update(readFileSync(packed)).digest('base64')}`;
  const entry = {
    version: pkg.version,
    resolved: `file:${file}`,
    integrity,
    license: pkg.license,
    dependencies: pkg.dependencies,
    engines: pkg.engines,
    peerDependencies: pkg.peerDependencies,
  };
  write(join(into, 'package-lock.json'), bundleLock(rootLock, manifest, pkg.name, entry));
}

/** -> [problem strings] after installing a copy of `folder` in a clean place without the network and loading its entry. */
export function installProblems(folder, work) {
  const manifest = json(join(folder, 'package.json'));
  const edits = editProblems(manifest, folder);
  if (edits.length > 0) return edits;
  const clean = join(mkdtempSync(join(work, 'clean-')), 'kit');
  cpSync(folder, clean, { recursive: true });
  try {
    run('npm', ['ci', '--offline', '--no-audit', '--no-fund', '--ignore-scripts'], clean);
    run('npm', ['run', 'build'], clean);
    const loaded = JSON.parse(
      run(
        'node',
        ['-e', "console.log(JSON.stringify(Object.keys(require('./lib/index.js'))))"],
        clean,
      ),
    );
    return FUNCTIONS.filter((name) => !loaded.includes(name)).map((name) => `no export ${name}`);
  } catch (error) {
    const text = String(error.stderr ?? error.message);
    return [
      `the install without the network, or the build, failed: ${text.split('\n').slice(0, 4).join(' ')}`,
    ];
  }
}

export function main(argv = process.argv.slice(2)) {
  const root = join(fileURLToPath(new URL('.', import.meta.url)), '..');
  const check = argv[0] === '--check';
  if (!check && (argv.length !== 1 || argv[0].startsWith('-'))) {
    console.error('usage: kit-bundle <new folder> | --check');
    return 2;
  }
  const work = mkdtempSync(join(tmpdir(), 'kit-bundle-'));
  try {
    const into = check ? join(work, 'bundle') : resolve(argv[0]);
    writeBundle(root, work, into);
    if (!check) {
      console.log(`wrote ${into}: install there with \`npm ci --no-audit --no-fund\``);
      return 0;
    }
    const problems = installProblems(into, work);
    for (const p of problems) console.error(p);
    console.log(
      `kit:install-check: installed without the network, built and loaded, with no edit: ${problems.length ? 'FAILED' : 'ok'}`,
    );
    return problems.length ? 1 : 0;
  } catch (error) {
    console.error(
      `kit-bundle: ${String(error.stderr ?? error.message)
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
