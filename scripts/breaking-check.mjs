// The stale-statement check of a breaking change. A change is breaking when one of its commit messages has a `BREAKING CHANGE:` footer.
// Such a change lists, in scripts/breaking-statements.json, each statement in the product pages that it makes untrue, with the reason.
// The check fails while any listed statement is still in a product page, so the page is corrected in the same change.
// Usage: node scripts/breaking-check.mjs --base <ref>   (reads the commits of <ref>..HEAD and the working tree)
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { dirname } from 'node:path';
import { isMain } from './is-main.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const LIST = join(root, 'scripts', 'breaking-statements.json');

/** True when one of the commit messages has a `BREAKING CHANGE:` footer. */
export function isBreakingChange(bodies) {
  return bodies.some((body) => /^BREAKING CHANGE:/m.test(body));
}

/** Each line of a product page that contains a listed statement: `{ file, line, statement }`. */
export function findStaleStatements(files, statements) {
  const found = [];
  for (const [file, text] of Object.entries(files)) {
    text.split('\n').forEach((line, index) => {
      for (const { statement } of statements) {
        if (line.includes(statement)) found.push({ file, line: index + 1, statement });
      }
    });
  }
  return found;
}

/** -> [problem strings] for a set of commit messages and the product pages. */
export function breakingProblems({ bodies, statements, files }) {
  if (!isBreakingChange(bodies)) return [];
  if (statements.length === 0) {
    return [
      'a breaking change must list the statements it makes untrue in scripts/breaking-statements.json',
    ];
  }
  return findStaleStatements(files, statements).map(({ file, line, statement }) => {
    const reason = statements.find((s) => s.statement === statement)?.reason ?? '';
    return `${file}:${line} still says: ${statement} (${reason})`;
  });
}

/** The product pages the check reads: the README, the security and contributing pages, and the docs and knowledge bundle. */
function productPages() {
  const pages = {};
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!['node_modules', '.git', 'dist', 'coverage', 'reports'].includes(entry.name))
          walk(path);
      } else if (entry.name.endsWith('.md') && entry.name !== 'CHANGELOG.md') {
        pages[relative(root, path)] = readFileSync(path, 'utf8');
      }
    }
  };
  walk(join(root, 'docs'));
  walk(join(root, 'okf'));
  for (const name of [
    'README.md',
    'SECURITY.md',
    'CONTRIBUTING.md',
    join('function-kit', 'README.md'),
  ]) {
    if (existsSync(join(root, name))) pages[name] = readFileSync(join(root, name), 'utf8');
  }
  return pages;
}

function main(argv) {
  const base = argv[argv.indexOf('--base') + 1];
  if (!base || base.startsWith('--')) {
    console.error('usage: node scripts/breaking-check.mjs --base <ref>');
    return 2;
  }
  const bodies = execFileSync('git', ['log', '--format=%B', `${base}..HEAD`], {
    cwd: root,
    encoding: 'utf8',
  })
    .split('\n\n')
    .filter(Boolean);
  const statements = existsSync(LIST) ? JSON.parse(readFileSync(LIST, 'utf8')) : [];
  const problems = breakingProblems({ bodies, statements, files: productPages() });
  if (!isBreakingChange(bodies)) {
    console.log('breaking-check: not a breaking change; nothing to check');
    return 0;
  }
  for (const problem of problems) console.error(`breaking-check: ${problem}`);
  console.log(
    problems.length === 0
      ? `breaking-check: 0 violation(s), ${statements.length} listed statement(s)`
      : `breaking-check: ${problems.length} violation(s)`,
  );
  return problems.length === 0 ? 0 : 1;
}

if (isMain(import.meta.url)) process.exitCode = main(process.argv.slice(2));
