// The package.json of the published package (standard library only). This repository's scripts run files that the package does not ship, so
// the published manifest carries none. The release packs with npm's lifecycle scripts off, so the manifest is rewritten in place just before
// the pack and the repository's own file is kept beside it until it is put back.
import { execFileSync } from 'node:child_process';
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** Where the repository's own package.json is kept while the published one is in place. */
export const KEPT = 'package.json.full';

/** -> the manifest as it is published: `pkg` without its scripts. */
export function publishedManifest(pkg) {
  const published = { ...pkg };
  delete published.scripts;
  return published;
}

/** A word of a command that names a file or folder of the package: it holds a slash, or ends like a source or settings file. */
const namesFile = (word) =>
  !/^[-@$]|:\/\//.test(word) && (word.includes('/') || /\.(?:[cm]?[jt]s|json|sh)$/.test(word));

/** -> [problem strings]: every file that a script of the packed manifest names must be among the packed `paths`. */
export function scriptProblems(pkg, paths) {
  const problems = [];
  for (const [name, command] of Object.entries(pkg.scripts ?? {})) {
    for (const word of command.split(/[\s"'=;&|()<>]+/)) {
      if (!namesFile(word)) continue;
      const file = word.replace(/^\.\//, '');
      const folder = `${file.replace(/\/$/, '')}/`;
      if (!paths.some((path) => path === file || path.startsWith(folder)))
        problems.push(`the packed script ${name} names ${file}, which is not in the package`);
    }
  }
  return problems;
}

/** Puts the published manifest in place of `root`'s package.json. A manifest that is already the published one is left as it is. */
export function preparePublishedManifest(root) {
  const path = join(root, 'package.json');
  const pkg = JSON.parse(readFileSync(path, 'utf8'));
  if (pkg.scripts === undefined) return;
  copyFileSync(path, join(root, KEPT));
  writeFileSync(path, `${JSON.stringify(publishedManifest(pkg), null, 2)}\n`);
}

/** Puts the repository's own package.json back; -> false when there is none to put back. */
export function restoreManifest(root) {
  if (!existsSync(join(root, KEPT))) return false;
  renameSync(join(root, KEPT), join(root, 'package.json'));
  return true;
}

/**
 * -> {file, manifest, paths}: the tarball's file name (copied into `keepTo` when that is given), the package.json inside the tarball that would ship, and the paths packed with it. The files that `root` publishes are
 * copied aside, `prepare` readies that copy as the release does, and the copy is packed, so `root` itself is not touched.
 */
export function shippedPackage(root, prepare = preparePublishedManifest, keepTo) {
  const work = mkdtempSync(join(tmpdir(), 'shipped-package-'));
  const run = (cmd, args) =>
    execFileSync(cmd, args, { cwd: work, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  try {
    const { files } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
    for (const path of ['package.json', 'package-lock.json', 'README.md', 'LICENSE', ...files]) {
      if (existsSync(join(root, path)))
        cpSync(join(root, path), join(work, path), { recursive: true });
    }
    prepare(work);
    const [packed] = JSON.parse(run('npm', ['pack', '--json', '--ignore-scripts']));
    if (keepTo) copyFileSync(join(work, packed.filename), join(keepTo, packed.filename));
    return {
      file: packed.filename,
      manifest: JSON.parse(run('tar', ['-xzOf', packed.filename, 'package/package.json'])),
      paths: packed.files.map((f) => f.path),
    };
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}
