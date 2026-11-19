// Package contents check (standard library only): `npm pack --dry-run` must list only dist, LICENSE, NOTICE, README.md
// and package.json, the built entry points must be present, and every target of the exports map must be packed.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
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
  const problems = evaluatePack(
    paths,
    JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')),
  );
  for (const p of problems) console.error(p);
  console.log(`pack:check: ${String(paths.length)} files: ${paths.join(', ')}`);
  return problems.length ? 1 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = main();
}
