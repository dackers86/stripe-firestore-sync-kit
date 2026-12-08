// The shrinkwrap of the published package (standard library only). `node scripts/kit-shrinkwrap.mjs` writes `npm-shrinkwrap.json` at the
// root just before the package is packed for publication: the entries of this repository's lock file that the package's runtime dependencies
// need, with no development package and no development mark (those can fail an install with EBADPLATFORM). `firebase functions:kits:install`
// warns about, and asks every user to confirm, a kit without one. The file is not committed (it is ignored), and it is removed after the pack:
// while it is there, npm reads it instead of package-lock.json. `--check` writes it, checks it, confirms that `npm pack` would carry it and
// removes it again. No registry is asked for anything.
import { execFileSync } from 'node:child_process';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { bundleLock } from './kit-bundle.mjs';
import { isMain } from './is-main.mjs';

const json = (path) => JSON.parse(readFileSync(path, 'utf8'));

/** The shrinkwrap for the package `pkg`, taken from `rootLock`: its runtime dependencies only. */
export function shrinkwrapFor(rootLock, pkg) {
  const { name, version, dependencies, peerDependencies, engines } = pkg;
  return bundleLock(rootLock, { name, version, dependencies, peerDependencies, engines });
}

/** -> [problem strings] for a shrinkwrap: no development package or mark, no local or git source, the package's own dependency list. */
export function shrinkwrapProblems(lock, pkg) {
  const problems = [];
  if (lock.lockfileVersion !== 3) problems.push('the shrinkwrap must be lockfileVersion 3');
  const root = lock.packages?.[''];
  if (JSON.stringify(root?.dependencies) !== JSON.stringify(pkg.dependencies))
    problems.push('the shrinkwrap lists other dependencies than the package');
  if (root?.devDependencies !== undefined)
    problems.push('the shrinkwrap lists development dependencies');
  for (const [path, value] of Object.entries(lock.packages ?? {})) {
    if (path === '') continue;
    for (const mark of ['dev', 'devOptional', 'peer'])
      if (value[mark] !== undefined) problems.push(`${path} carries the ${mark} mark`);
    if (value.link === true || /^(file|git|github|link):|^git\+/.test(value.resolved ?? ''))
      problems.push(`${path} comes from a local or git source`);
  }
  return problems;
}

/** Writes the shrinkwrap at the root; -> its path. */
export function writeShrinkwrap(root) {
  const lock = shrinkwrapFor(
    json(join(root, 'package-lock.json')),
    json(join(root, 'package.json')),
  );
  const path = join(root, 'npm-shrinkwrap.json');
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
  const check = argv[0] === '--check';
  if (argv.length > 1 || (argv.length === 1 && !check)) {
    console.error('usage: kit-shrinkwrap [--check]');
    return 2;
  }
  try {
    const path = writeShrinkwrap(root);
    const problems = shrinkwrapProblems(json(path), json(join(root, 'package.json')));
    if (check) problems.push(...packProblems(root));
    for (const p of problems) console.error(p);
    console.log(
      `kit:shrinkwrap: ${check ? 'checked and removed' : `wrote ${path}`}: ${problems.length ? 'FAILED' : 'ok'}`,
    );
    return problems.length ? 1 : 0;
  } catch (error) {
    console.error(`kit:shrinkwrap: ${String(error.stderr ?? error.message)}`);
    return 2;
  } finally {
    if (check) rmSync(join(root, 'npm-shrinkwrap.json'), { force: true });
  }
}

if (isMain(import.meta.url)) process.exitCode = main();
