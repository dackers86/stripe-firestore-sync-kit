// The review overlap of a change of money or erasure paths. A reviewer lists the commits that the reviewer wrote (arguments or a file, one
// per line); the script lists which of them touched a money or erasure path that the change also touches. The path list is
// MONEY_OR_ERASURE in pr-checks.mjs, the list the state-table check uses. Commits share one author, so the list is given, not looked up.
// Exit codes: 0 no overlap; 1 overlap; 2 bad input (no commits, an unknown commit, or no base or head). Read only: git and no network.
// Usage: node scripts/review-overlap.mjs --base <ref> --head <ref> (--commit <sha> ... | --commits <file>)
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { isMain } from './is-main.mjs';
import { MONEY_OR_ERASURE } from './pr-checks.mjs';

/** The commits with a money or erasure path that the change also touches: `[{ sha, files }]`, the shared paths only. */
export function overlapOf({ commits, changeFiles }) {
  const changed = changeFiles.filter((file) => MONEY_OR_ERASURE.test(file));
  return commits.flatMap(({ sha, files }) => {
    const shared = files.filter((file) => MONEY_OR_ERASURE.test(file) && changed.includes(file));
    return shared.length > 0 ? [{ sha, files: shared }] : [];
  });
}

function git(args) {
  return execFileSync('git', args, {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
  }).trim();
}

function main(argv) {
  const value = (flag) => {
    const at = argv.indexOf(flag);
    return at === -1 ? undefined : argv[at + 1];
  };
  const all = (flag) =>
    argv.flatMap((arg, i) => (arg === flag && argv[i + 1] ? [argv[i + 1]] : []));
  const base = value('--base');
  const head = value('--head');
  const file = value('--commits');
  if (!base || !head) return bad('give --base and --head');
  const listed = [
    ...all('--commit'),
    ...(file === undefined
      ? []
      : readFileSync(file, 'utf8')
          .split('\n')
          .map((l) => l.trim())
          .filter((l) => l && !l.startsWith('#'))),
  ];
  if (listed.length === 0) return bad('no reviewer commits given: an empty list is not no overlap');
  let changeFiles;
  try {
    git(['rev-parse', '--verify', '--quiet', `${base}^{commit}`]);
    git(['rev-parse', '--verify', '--quiet', `${head}^{commit}`]);
    changeFiles = git(['diff', '--name-only', `${base}...${head}`])
      .split('\n')
      .filter(Boolean);
  } catch {
    return bad(`base or head does not resolve: ${base} ${head}`);
  }
  const commits = [];
  for (const ref of listed) {
    let sha;
    try {
      sha = git(['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]);
    } catch {
      return bad(`unknown commit: ${ref}`);
    }
    const files = git(['show', '--name-only', '--format=', sha]).split('\n').filter(Boolean);
    commits.push({ sha, files, subject: git(['log', '-1', '--format=%s', sha]) });
  }
  const found = overlapOf({ commits, changeFiles });
  if (found.length === 0) {
    console.log(`review-overlap: no overlap among ${commits.length} reviewer commit(s)`);
    return 0;
  }
  for (const { sha, files } of found) {
    const subject = commits.find((c) => c.sha === sha)?.subject ?? '';
    console.log(`overlap: ${sha.slice(0, 7)} ${subject} touches ${files.join(', ')}`);
  }
  console.log(
    `review-overlap: ${found.length} reviewer commit(s) overlap; a further reader reviews before merge`,
  );
  return 1;
}

function bad(reason) {
  console.error(`review-overlap: bad input: ${reason}`);
  return 2;
}

if (isMain(import.meta.url)) process.exitCode = main(process.argv.slice(2));
