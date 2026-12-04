// The record of a test deployment (standard library only): `node scripts/deploy-manifest.mjs <functions folder> <new manifest file>` writes which
// commit of this repository the deployment was made from, the packed kit it holds and how its code wires the kit. Only hashes, file names and the
// names of the kit's functions are kept: no file content, and no secret or environment file is read.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { withoutGitEnv } from './git-env.mjs';
import { isMain } from './is-main.mjs';

const CODE = /^[A-Za-z0-9][A-Za-z0-9._-]*\.(?:js|cjs|mjs|ts)$/;
const OTHER = new Set(['package.json', 'package-lock.json']);
const sha256 = (path) => createHash('sha256').update(readFileSync(path)).digest('hex');

/** The kit functions a source file calls, each with whether the text of its call names `erased`. */
export function wiringOf(source) {
  const found = [];
  for (const match of source.matchAll(/\bkit\.(create\w+)\s*\(|(?<![.\w])(create\w+)\s*\(\s*\{/g)) {
    const name = match[1] ?? match[2];
    const from = match.index + match[0].indexOf('(');
    let depth = 0;
    let end = from;
    for (; end < source.length; end += 1) {
      if (source[end] === '(') depth += 1;
      else if (source[end] === ')' && (depth -= 1) === 0) break;
    }
    found.push({ call: name, namesErased: /\berased\b/.test(source.slice(from, end)) });
  }
  return found;
}

/** The manifest of the functions folder. `repository` answers git questions about this repository. */
export function manifest(folder, repository, now = new Date()) {
  const names = readdirSync(folder, { withFileTypes: true })
    .filter((entry) => entry.isFile() && (CODE.test(entry.name) || OTHER.has(entry.name)))
    .map((entry) => entry.name)
    .sort();
  if (!names.includes('package.json')) throw new Error('the folder holds no package.json');
  const dependencies = JSON.parse(readFileSync(join(folder, 'package.json'), 'utf8')).dependencies;
  const spec = dependencies?.['@dacks_developer/stripe-firestore-sync-kit'];
  if (typeof spec !== 'string' || !spec.startsWith('file:'))
    throw new Error('the folder does not depend on a packed kit (a file: path)');
  const packed = resolve(folder, spec.slice('file:'.length));
  return {
    writtenAt: now.toISOString(),
    commit: repository(['rev-parse', 'HEAD']).trim(),
    clean: repository(['status', '--porcelain']).trim() === '',
    kit: { spec, sha256: sha256(packed) },
    files: Object.fromEntries(names.map((name) => [name, sha256(join(folder, name))])),
    wiring: Object.fromEntries(
      names
        .filter((name) => CODE.test(name))
        .map((name) => [name, wiringOf(readFileSync(join(folder, name), 'utf8'))]),
    ),
  };
}

export function main(argv = process.argv.slice(2)) {
  if (argv.length !== 2) {
    console.error('usage: deploy-manifest <functions folder> <new manifest file>');
    return 2;
  }
  const root = join(fileURLToPath(new URL('.', import.meta.url)), '..');
  const git = (args) =>
    execFileSync('git', args, { cwd: root, encoding: 'utf8', env: withoutGitEnv() });
  try {
    const record = manifest(resolve(argv[0]), git);
    writeFileSync(resolve(argv[1]), `${JSON.stringify(record, null, 2)}\n`, { flag: 'wx' });
    console.log(`deploy-manifest: ${record.commit}${record.clean ? '' : ' with local changes'}`);
    return 0;
  } catch (error) {
    console.error(`deploy-manifest: ${error.message}`);
    return 1;
  }
}

if (isMain(import.meta.url)) process.exitCode = main();
