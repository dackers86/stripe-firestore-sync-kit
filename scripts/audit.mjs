// The security audit of `npm run audit`. npm names the package it audits when its first request fails and it sends a second one, so the
// audit runs on a temporary copy of the manifest and the lock file under a placeholder name. The private names never reach the registry.
//
// Usage: node scripts/audit.mjs [--audit-level=<level>] [--omit=dev] [--json]
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isMain } from './is-main.mjs';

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
const ARGUMENT = /^(--json|--omit=dev|--audit-level=(info|low|moderate|high|critical))$/;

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

export function run({ root, args, env = process.env }) {
  if (!args.every((argument) => ARGUMENT.test(argument))) {
    console.error('usage: node scripts/audit.mjs [--audit-level=<level>] [--omit=dev] [--json]');
    return 2;
  }
  const read = (name) => JSON.parse(readFileSync(join(root, name), 'utf8'));
  const { pkg, lock } = auditCopy(read('package.json'), read('package-lock.json'));
  const folder = mkdtempSync(join(tmpdir(), 'audit-copy-'));
  try {
    writeFileSync(join(folder, 'package.json'), JSON.stringify(pkg));
    writeFileSync(join(folder, 'package-lock.json'), JSON.stringify(lock));
    const result = spawnSync('npm', ['audit', '--audit=true', ...args], {
      cwd: folder,
      env: auditEnvironment(env),
      stdio: 'inherit',
    });
    return result.status ?? 1;
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

if (isMain(import.meta.url)) {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
  process.exitCode = run({ root, args: process.argv.slice(2) });
}
