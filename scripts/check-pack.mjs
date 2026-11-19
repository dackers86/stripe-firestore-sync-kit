// Package contents check (standard library only): `npm pack --dry-run` must list only dist, LICENSE, NOTICE, README.md
// and package.json, the built entry points must be present, and every target of the exports map must be packed.
// It also checks the manifest (no runtime dependencies, the three peer dependencies, no install-time scripts, no publishConfig) and that
// the built files import only Node's own modules and stripe.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { builtinModules } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const REQUIRED = [
  'LICENSE',
  'NOTICE',
  'README.md',
  'package.json',
  'dist/index.js',
  'dist/index.cjs',
  'dist/index.d.ts',
  'dist/index.d.cts',
];

function exportTargets(node, out = []) {
  if (typeof node === 'string') out.push(node.replace(/^\.\//, ''));
  else if (node && typeof node === 'object')
    for (const v of Object.values(node)) exportTargets(v, out);
  return out;
}

/** -> [problem strings] for a list of packed paths and the parsed package.json. */
export function evaluatePack(paths, pkg) {
  const problems = [];
  for (const p of paths) {
    if (!(
      p === 'LICENSE' ||
      p === 'NOTICE' ||
      p === 'README.md' ||
      p === 'package.json' ||
      /^dist\/[^/]+\.(?:js|cjs|d\.ts|d\.cts)$/.test(p)
    )) {
      problems.push(`unexpected file in the package: ${p}`);
    }
  }
  for (const r of REQUIRED) if (!paths.includes(r)) problems.push(`missing from the package: ${r}`);
  for (const t of exportTargets(pkg.exports ?? {})) {
    if (!paths.includes(t)) problems.push(`exports target not packed: ${t}`);
  }
  return problems;
}

const PEERS = ['firebase-admin', 'firebase-functions', 'stripe'];
const OPTIONAL_PEERS = ['firebase-admin', 'firebase-functions'];
const INSTALL_SCRIPTS = [
  'preinstall',
  'install',
  'postinstall',
  'prepublish',
  'prepublishOnly',
  'prepack',
  'postpack',
  'publish',
  'postpublish',
];

/** -> [problem strings] for a parsed package.json: what a consumer installs and what could run when it is installed or published. */
export function evaluateManifest(pkg) {
  const problems = [];
  for (const field of [
    'dependencies',
    'optionalDependencies',
    'bundledDependencies',
    'bundleDependencies',
  ]) {
    if (pkg[field] !== undefined) problems.push(`the package must have no ${field}`);
  }
  const peers = Object.keys(pkg.peerDependencies ?? {}).sort();
  if (peers.join() !== PEERS.join())
    problems.push(`peerDependencies must be exactly ${PEERS.join(', ')}`);
  for (const name of PEERS) {
    const optional = pkg.peerDependenciesMeta?.[name]?.optional === true;
    if (OPTIONAL_PEERS.includes(name) && !optional)
      problems.push(`${name} must be an optional peer dependency`);
    if (!OPTIONAL_PEERS.includes(name) && optional)
      problems.push(`${name} must not be an optional peer dependency`);
  }
  for (const name of INSTALL_SCRIPTS) {
    if (pkg.scripts?.[name] !== undefined)
      problems.push(`the script ${name} runs when the package is installed or published`);
  }
  if (pkg.publishConfig !== undefined) problems.push('publishConfig must not be set');
  return problems;
}

/** -> [problem strings] for the text of a built file: it may import only Node's own modules and stripe. */
export function evaluateImports(file, source) {
  const problems = [];
  const specifiers = new Set();
  for (const m of source.matchAll(
    /(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire\(\s*)["']([^"']+)["']/g,
  ))
    specifiers.add(m[1]);
  for (const spec of specifiers) {
    const node = spec.startsWith('node:') || builtinModules.includes(spec.split('/')[0]);
    if (!node && spec !== 'stripe')
      problems.push(`${file} imports ${spec}, which is not a declared dependency`);
  }
  return problems;
}

function main() {
  const root = join(fileURLToPath(new URL('.', import.meta.url)), '..');
  let out;
  try {
    out = execFileSync('npm', ['pack', '--dry-run', '--json', '--ignore-scripts'], {
      cwd: root,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
  } catch {
    console.error('pack:check: npm pack failed (run the build first)');
    return 2;
  }
  const paths = JSON.parse(out)[0].files.map((f) => f.path);
  const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  const problems = [...evaluatePack(paths, manifest), ...evaluateManifest(manifest)];
  for (const f of paths.filter((p) => /^dist\/[^/]+\.c?js$/.test(p))) {
    problems.push(...evaluateImports(f, readFileSync(join(root, f), 'utf8')));
  }
  for (const p of problems) console.error(p);
  console.log(`pack:check: ${String(paths.length)} files: ${paths.join(', ')}`);
  return problems.length ? 1 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = main();
}
