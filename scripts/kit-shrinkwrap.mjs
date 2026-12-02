// The shrinkwrap of the published function kit (standard library only). `node scripts/kit-shrinkwrap.mjs` writes
// `function-kit/npm-shrinkwrap.json` just before the kit is packed for publication: the entries of this repository's lock file that the
// kit's dependencies need, with no development entry (those can fail an install with EBADPLATFORM) and with the library as the exact version
// the kit names, which a registry serves. `firebase functions:kits:install` warns about, and asks every user to confirm, a kit without one.
// The file is not committed (it is ignored). `--check` writes it, checks it, confirms that `npm pack` would carry it and removes it again.
// No registry is asked for anything.
import { execFileSync } from 'node:child_process';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { bundleLock } from './kit-bundle.mjs';
import { isMain } from './is-main.mjs';

const json = (path) => JSON.parse(readFileSync(path, 'utf8'));

/** The shrinkwrap for `kit`, taken from `rootLock`. The library entry has no `resolved` or `integrity`: its registry address and hash are not known before it is published. */
export function shrinkwrapFor(rootLock, kit, library) {
  const entry = {
    version: library.version,
    license: library.license,
    engines: library.engines,
    peerDependencies: library.peerDependencies,
    peerDependenciesMeta: library.peerDependenciesMeta,
  };
  return bundleLock(rootLock, kit, library.name, entry);
}

/** -> [problem strings] for a shrinkwrap: no development entry, no local or git source, the kit's own dependency list, the exact library version. */
export function shrinkwrapProblems(lock, kit, library) {
  const problems = [];
  if (lock.lockfileVersion !== 3) problems.push('the shrinkwrap must be lockfileVersion 3');
  const root = lock.packages?.[''];
  if (JSON.stringify(root?.dependencies) !== JSON.stringify(kit.dependencies))
    problems.push('the shrinkwrap lists other dependencies than the kit');
  const entry = lock.packages?.[`node_modules/${library.name}`];
  if (entry?.version !== library.version)
    problems.push(`the shrinkwrap must hold ${library.name} at ${library.version}`);
  for (const [path, value] of Object.entries(lock.packages ?? {})) {
    if (path === '') continue;
    for (const mark of ['dev', 'devOptional', 'peer'])
      if (value[mark] !== undefined) problems.push(`${path} carries the ${mark} mark`);
    if (value.link === true || /^(file|git|github|link):|^git\+/.test(value.resolved ?? ''))
      problems.push(`${path} comes from a local or git source`);
  }
  return problems;
}

/** Writes the shrinkwrap into `folder`; -> its path. */
export function writeShrinkwrap(root, folder) {
  const kit = json(join(folder, 'package.json'));
  const lock = shrinkwrapFor(
    json(join(root, 'package-lock.json')),
    kit,
    json(join(root, 'package.json')),
  );
  const path = join(folder, 'npm-shrinkwrap.json');
  writeFileSync(path, `${JSON.stringify(lock, null, 2)}\n`);
  return path;
}

/** -> [problem strings]: the folder packs with the shrinkwrap in it. */
function packProblems(folder) {
  const [packed] = JSON.parse(
    execFileSync('npm', ['pack', '--dry-run', '--json', '--ignore-scripts'], {
      cwd: folder,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }),
  );
  return packed.files.some((f) => f.path === 'npm-shrinkwrap.json')
    ? []
    : ['npm pack does not carry npm-shrinkwrap.json'];
}

export function main(argv = process.argv.slice(2)) {
  const root = join(fileURLToPath(new URL('.', import.meta.url)), '..');
  const folder = join(root, 'function-kit');
  const check = argv[0] === '--check';
  if (argv.length > 1 || (argv.length === 1 && !check)) {
    console.error('usage: kit-shrinkwrap [--check]');
    return 2;
  }
  try {
    const path = writeShrinkwrap(root, folder);
    const kit = json(join(folder, 'package.json'));
    const problems = shrinkwrapProblems(json(path), kit, json(join(root, 'package.json')));
    if (check) problems.push(...packProblems(folder));
    for (const p of problems) console.error(p);
    console.log(
      `kit:shrinkwrap: ${check ? 'checked and removed' : `wrote ${path}`}: ${problems.length ? 'FAILED' : 'ok'}`,
    );
    return problems.length ? 1 : 0;
  } catch (error) {
    console.error(`kit:shrinkwrap: ${String(error.stderr ?? error.message)}`);
    return 2;
  } finally {
    if (check) rmSync(join(folder, 'npm-shrinkwrap.json'), { force: true });
  }
}

if (isMain(import.meta.url)) process.exitCode = main();
