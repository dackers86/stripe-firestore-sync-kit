// The security audit of `npm run audit`. npm names the package it audits when its first request fails and it sends a second one, so the
// audit runs on a temporary copy of the manifest and the lock file under a placeholder name. The private names never reach the registry.
//
//
// `--shipped`, which `npm run audit` passes, also fails on an advisory of any severity in a package that the published npm-shrinkwrap.json
// installs, so that a risk left in a development tool cannot become a shipped one unnoticed.
//
// Usage: node scripts/audit.mjs [--audit-level=<level>] [--omit=dev] [--json] [--shipped]
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isMain } from './is-main.mjs';
import { shrinkwrapFor } from './kit-shrinkwrap.mjs';

export const PLACEHOLDER = 'audit-copy';
const PRIVATE_NAMES = ['@dacks_developer/stripe-firestore-sync-kit', 'function-kit'];
/** What the audit needs of the manifest. Everything else, such as the repository address, stays behind. */
const KEPT = [
  'dependencies',
  'devDependencies',
  'optionalDependencies',
  'peerDependencies',
  'peerDependenciesMeta',
  'overrides',
  'engines',
];
const ARGUMENT = /^(--json|--omit=dev|--shipped|--audit-level=(info|low|moderate|high|critical))$/;

/** -> `{ pkg, lock }` under the placeholder name. Throws, before npm is started, when a private name is still anywhere in them. */
export function auditCopy(manifest, lockFile) {
  const own = { name: PLACEHOLDER, version: '0.0.0' };
  const pkg = { ...own, private: true };
  for (const field of KEPT) if (manifest[field] !== undefined) pkg[field] = manifest[field];
  const lock = {
    ...lockFile,
    ...own,
    packages: { ...lockFile.packages, '': { ...lockFile.packages?.[''], ...own } },
  };
  const text = JSON.stringify([pkg, lock]);
  if (PRIVATE_NAMES.some((name) => text.includes(name))) {
    throw new Error('a private name is still in the copy to be audited: nothing was sent');
  }
  return { pkg, lock };
}

/** The environment for the audit: without what `npm run` adds about this package, and without the setting that turns audits off. */
function auditEnvironment(env) {
  return Object.fromEntries(
    Object.entries(env).filter(
      ([name]) => !/^npm_(package_|lifecycle_|config_(audit|local_prefix|workspace))/i.test(name),
    ),
  );
}

/**
 * -> [problem strings]: every advisory of `report` (the JSON of the audit) on a copy of a package that the shrinkwrap `lock` installs.
 * An entry that only names what it depends on is not an advisory of its own. Throws on a report without a list, such as an error answer.
 */
export function shippedAdvisories(report, lock) {
  if (typeof report?.vulnerabilities !== 'object') throw new Error('the audit gave no report');
  const shipped = new Set(Object.keys(lock.packages));
  const problems = [];
  for (const { via, nodes, severity } of Object.values(report.vulnerabilities)) {
    const urls = via.filter((cause) => typeof cause === 'object').map((cause) => cause.url);
    if (urls.length === 0) continue;
    for (const path of nodes.filter((node) => shipped.has(node)))
      problems.push(`${path} is shipped and has a ${severity} advisory: ${urls.join(' ')}`);
  }
  return problems;
}

/** Reports the advisories of the shipped packages from the audit's JSON; -> the exit code. */
function shippedStatus(json, manifest, lockFile) {
  try {
    const problems = shippedAdvisories(JSON.parse(json), shrinkwrapFor(lockFile, manifest));
    for (const problem of problems) console.error(problem);
    console.error(`audit: shipped packages: ${problems.length ? 'FAILED' : 'no advisory'}`);
    return problems.length ? 1 : 0;
  } catch (error) {
    console.error(`audit: shipped packages: not checked: ${error.message}`);
    return 2;
  }
}

export function run({ root, args, env = process.env }) {
  if (!args.every((argument) => ARGUMENT.test(argument))) {
    console.error(
      'usage: node scripts/audit.mjs [--audit-level=<level>] [--omit=dev] [--json] [--shipped]',
    );
    return 2;
  }
  const read = (name) => JSON.parse(readFileSync(join(root, name), 'utf8'));
  const manifest = read('package.json');
  const lockFile = read('package-lock.json');
  const { pkg, lock } = auditCopy(manifest, lockFile);
  const folder = mkdtempSync(join(tmpdir(), 'audit-copy-'));
  try {
    writeFileSync(join(folder, 'package.json'), JSON.stringify(pkg));
    writeFileSync(join(folder, 'package-lock.json'), JSON.stringify(lock));
    const options = { cwd: folder, env: auditEnvironment(env) };
    const passed = args.filter((argument) => argument !== '--shipped');
    const result = spawnSync('npm', ['audit', '--audit=true', ...passed], {
      ...options,
      stdio: 'inherit',
    });
    const status = result.status ?? 1;
    if (status !== 0 || !args.includes('--shipped')) return status;
    // a second request, read here: its exit code says nothing about which packages are shipped
    const report = spawnSync('npm', ['audit', '--audit=true', '--json'], {
      ...options,
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
    });
    return shippedStatus(report.stdout, manifest, lockFile);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

if (isMain(import.meta.url)) {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
  process.exitCode = run({ root, args: process.argv.slice(2) });
}
