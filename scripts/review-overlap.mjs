// The review overlap of a change of money or erasure paths. A reviewer lists the commits that the reviewer wrote (arguments or a file, one
// per line); the script lists which of them touched a money or erasure path that the change also touches. The path list is
// MONEY_OR_ERASURE in pr-checks.mjs, the list the state-table check uses. Renames are followed in both diffs, so a path the reviewer wrote
// still counts after the change moves it. Commits share one author, so the list is given, not looked up.
// Exit codes: 0 no overlap; 1 overlap; 2 bad input (no commits, an unreadable commits file, an unknown commit, or no base or head).
// Read only: git and no network.
// Usage: node scripts/review-overlap.mjs --base <ref> --head <ref> (--commit <sha> ... | --commits <file>)
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { isMain } from './is-main.mjs';
import { MONEY_OR_ERASURE } from './pr-checks.mjs';

/** Parses `git diff --name-status -M` output into the names it touches and the rename pairs `[old, new]`. */
export function parseNameStatus(text) {
  const names = [];
  const pairs = [];
  for (const line of text.split('\n')) {
    if (line === '') continue;
    const [status = '', first = '', second = ''] = line.split('\t');
    if (status.startsWith('R') || status.startsWith('C')) {
      names.push(first, second);
      pairs.push([first, second]);
    } else if (first !== '') {
      names.push(first);
    }
  }
  return { names, pairs };
}

/**
 * The commits with a money or erasure path that the change also touches, through renames:
 * `[{ sha, files }]`, with the commit's names that belong to a touched file.
 * `commits` is `[{ sha, names, pairs }]`, `change` is `{ names, pairs }`.
 */
export function overlapOf({ commits, change }) {
  const parent = new Map();
  const find = (name) => {
    if (!parent.has(name)) parent.set(name, name);
    let root = name;
    while (parent.get(root) !== root) root = parent.get(root);
    parent.set(name, root);
    return root;
  };
  const join = (a, b) => parent.set(find(a), find(b));
  for (const pair of [...change.pairs, ...commits.flatMap((c) => c.pairs)]) join(pair[0], pair[1]);
  const changed = new Set(change.names.map(find));
  // a file counts when it is a money path in the commit or in the change, so a reviewer's code the change moves into a money path counts
  const changedMoney = new Set(
    change.names.filter((name) => MONEY_OR_ERASURE.test(name)).map(find),
  );
  return commits.flatMap(({ sha, names }) => {
    const commitMoney = new Set(names.filter((name) => MONEY_OR_ERASURE.test(name)).map(find));
    const shared = [...new Set(names)].filter((name) => {
      const root = find(name);
      return changed.has(root) && (commitMoney.has(root) || changedMoney.has(root));
    });
    return shared.length > 0 ? [{ sha, files: [...new Set(shared)].sort() }] : [];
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
  let fromFile = [];
  if (file !== undefined) {
    try {
      fromFile = readFileSync(file, 'utf8')
        .split('\n')
        .map((line) => line.trim())
        .filter((line) => line && !line.startsWith('#'));
    } catch (error) {
      return bad(`cannot read the commits file ${file}: ${error.code ?? 'unreadable'}`);
    }
  }
  const listed = [...all('--commit'), ...fromFile];
  if (listed.length === 0) return bad('no reviewer commits given: an empty list is not no overlap');
  let change;
  try {
    git(['rev-parse', '--verify', '--quiet', `${base}^{commit}`]);
    git(['rev-parse', '--verify', '--quiet', `${head}^{commit}`]);
    change = parseNameStatus(git(['diff', '--name-status', '-M', `${base}...${head}`]));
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
    const parsed = parseNameStatus(git(['show', '--name-status', '-M', '--format=', sha]));
    commits.push({ sha, ...parsed, subject: git(['log', '-1', '--format=%s', sha]) });
  }
  const found = overlapOf({ commits, change });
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
