// Checks that only a pull request can be held to, for the pull request job of the workflow: no acceptance box left unticked in the description, a filled
// state table for a change of money or erasure behaviour, every commit
// by the expected author, no trailer on any commit message (any line such as a co-author line), and no symbolic link and no path under node_modules or dist in the
// diff. For a change of money or erasure behaviour it also lists the integration test files that mention what the change touches (it informs, it never fails). It reads the commits and the diff with git, takes the description and the expected author from the environment (never from an argument, so a
// description cannot reach a shell), writes nothing, and prints a plain reason for each violation, never an address or the description.
//
// Usage: PR_BODY=... EXPECTED_AUTHOR='Name <address>' node scripts/pr-checks.mjs --base <40 hex> --head <40 hex>
// The expected author is a repository variable of the owner; without it the author check says it was skipped and the rest still runs.
import { execFile } from 'node:child_process';
import { isMain } from './is-main.mjs';

const SHA = /^[0-9a-f]{40}$/;
const USAGE = 'usage: pr-checks --base <full commit hash> --head <full commit hash>';
const short = (sha) => String(sha).slice(0, 12);

/** One line when some acceptance boxes of the description are not ticked. A description without the section is left to the standards check. */
export function checkBoxes(body) {
  const text = typeof body === 'string' ? body.replace(/<!--[\s\S]*?-->/g, '') : '';
  const start = /^##\s+Acceptance criteria\s*$/im.exec(text);
  if (start === null) return [];
  const rest = text.slice(start.index + start[0].length);
  const end = /^##\s/m.exec(rest);
  const section = end === null ? rest : rest.slice(0, end.index);
  const open = section.split('\n').filter((l) => /^\s*[-*+]\s+\[ \]\s+\S/.test(l)).length;
  return open === 0
    ? []
    : [
        `pr-box-unticked: ${String(open)} ${open === 1 ? 'acceptance box is' : 'acceptance boxes are'} not ticked`,
      ];
}

/** The files whose change is a change of money or erasure behaviour. */
export const MONEY_OR_ERASURE =
  /^(?:src\/(?:checkout|payment-sheet|payments|subscriptions|invoices|erasure|auth)\/|src\/kit\/(?:checkout|wire)\.ts$)/;
const PROOF = /^(?:simulated client|stripe test clock|not proven)$/i;

/**
 * For a change of money or erasure behaviour, the description needs a `## State table`: one row for each subscription or payment state, with how it
 * was proven (`simulated client`, `Stripe test clock` or `not proven`). A missing or empty table, and a row that does not say, are violations.
 */
export function checkStateTable(body, entries) {
  if (!(entries ?? []).some((entry) => MONEY_OR_ERASURE.test(entry.path))) return [];
  const text = typeof body === 'string' ? body.replace(/<!--[\s\S]*?-->/g, '') : '';
  const start = /^##\s+State table\s*$/im.exec(text);
  const rest = start === null ? '' : text.slice(start.index + start[0].length);
  const end = /^##\s/m.exec(rest);
  const rows = (end === null ? rest : rest.slice(0, end.index))
    .split('\n')
    .filter((line) => line.trim().startsWith('|'))
    .slice(2) // the header and the line under it
    .map((line) =>
      line
        .trim()
        .replace(/^\||\|$/g, '')
        .split('|')
        .map((cell) => cell.trim()),
    );
  if (rows.length === 0)
    return [
      'state-table-missing: a change of money or erasure behaviour needs a "## State table" with at least one state',
    ];
  const bad = rows.filter((cells) => cells[0] === '' || !PROOF.test(cells[1] ?? '')).length;
  return bad === 0
    ? []
    : [
        `state-table-row: ${String(bad)} row(s) of the state table do not name a state and "simulated client", "Stripe test clock" or "not proven"`,
      ];
}

const MAX_TOKENS = 30;

/**
 * The names that a change of money or erasure behaviour touches, read from the added and removed code lines of its diff (`git diff -U0`): exported
 * names, snake_case field names and quoted error codes. Comment lines and every other file are skipped, so that a common word does not match the whole
 * folder. An empty list means the diff names nothing that can be looked for.
 */
export function changeTokens(patch) {
  const found = new Set();
  let money = false;
  for (const line of String(patch ?? '').split('\n')) {
    const header = /^diff --git a\/(\S+) b\//.exec(line);
    if (header !== null) {
      money = MONEY_OR_ERASURE.test(header[1] ?? '');
      continue;
    }
    if (!money || !/^[+-][^+-]/.test(line)) continue;
    for (const m of line.matchAll(
      /\bexport\s+(?:async\s+)?(?:function|const|class|interface|type|enum)\s+([A-Za-z_]\w+)/g,
    ))
      found.add(m[1]);
    if (/^[+-]\s*(?:\/?\*|\/\/)/.test(line)) continue;
    for (const m of line.matchAll(/\b([a-z]+(?:_[a-z]+)+)\b/g)) found.add(m[1]);
    for (const m of line.matchAll(/'([a-z]+(?:[/.-][a-z_-]+)+)'/g)) found.add(m[1]);
  }
  return [...found].slice(0, MAX_TOKENS);
}

/** The lines that tell the author which integration test files mention what the change touches. It only informs. */
export function integrationNotes(tokens, files) {
  if (tokens.length === 0) return [];
  const names = tokens.join(', ');
  if (files.length === 0)
    return [
      `integration-tests: no file in test/integration/ mentions ${names}; say in the Testing section, in one line, what proves this change against Stripe`,
    ];
  return [
    `integration-tests: ${String(files.length)} ${files.length === 1 ? 'file mentions' : 'files mention'} ${names}; say in the Testing section, in one line, what ${files.length === 1 ? 'it shows' : 'they show'} about this change`,
    ...files.map((f) => `  ${f}`),
  ];
}

/** The commits by someone other than the expected author. No expected author means no check. The identity itself is never printed. */
export function checkAuthors(commits, expected) {
  if (typeof expected !== 'string' || expected === '') return [];
  return commits
    .filter((c) => c.author !== expected)
    .map((c) => `commit-author: ${short(c.sha)} is not by the expected author`);
}

/** Whether the last paragraph of a message is a block of trailers (`Token: value` lines), other than a breaking change footer. */
function endsWithTrailer(message) {
  const paragraphs = String(message)
    .replace(/\s+$/, '')
    .split(/\n\s*\n/);
  if (paragraphs.length < 2) return false;
  const lines = (paragraphs.at(-1) ?? '').split('\n').filter((l) => l.trim() !== '');
  const trailer = /^[A-Za-z][A-Za-z0-9-]*:\s+\S/;
  const continued = /^\s+\S/;
  if (lines.length === 0 || !trailer.test(lines[0] ?? '')) return false;
  return (
    lines.every((l) => trailer.test(l) || continued.test(l)) &&
    lines.some((l) => trailer.test(l) && !/^BREAKING[- ]CHANGE:/i.test(l))
  );
}

/** The commits whose message ends with a trailer. */
export function checkTrailers(commits) {
  return commits
    .filter((c) => endsWithTrailer(c.message))
    .map((c) => `commit-trailer: ${short(c.sha)} ends with a trailer`);
}

/** The paths of the diff that are a symbolic link, or under node_modules or dist. A removed file (mode 000000) is not looked at. */
export function checkPaths(entries) {
  const out = [];
  for (const { path, mode } of entries) {
    if (mode === '000000') continue;
    if (mode === '120000') out.push(`tracked-path: ${path} is a symbolic link`);
    const parts = path.split('/');
    if (parts.includes('node_modules')) out.push(`tracked-path: ${path} is under node_modules`);
    else if (parts.includes('dist')) out.push(`tracked-path: ${path} is under dist`);
  }
  return out;
}

export function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    const next = argv[i + 1];
    if ((a === '--base' || a === '--head') && SHA.test(next ?? '')) {
      out[a.slice(2)] = next;
      i += 1;
    } else {
      throw new Error(USAGE);
    }
  }
  if (out.base === undefined || out.head === undefined) throw new Error(USAGE);
  return out;
}

function defaultGit(args) {
  return new Promise((resolve, reject) => {
    execFile('git', args, { maxBuffer: 20_000_000 }, (error, stdout) =>
      // `git grep` answers 1 when nothing matches, which is an answer and not a failure
      error && !(args[0] === 'grep' && error.code === 1)
        ? reject(new Error('git failed'))
        : resolve(stdout),
    );
  });
}

function parseLog(text) {
  return text
    .split('\u0002')
    .map((record) => record.replace(/^\n/, ''))
    .filter((record) => record.trim() !== '')
    .map((record) => {
      const [sha = '', author = '', ...message] = record.split('\u0001');
      return { sha: sha.trim(), author, message: message.join('\u0001') };
    });
}

function parseDiff(text) {
  const fields = text.split('\u0000');
  const out = [];
  for (let i = 0; i + 1 < fields.length; i += 2) {
    const meta = /^:\d{6} (\d{6}) /.exec(fields[i] ?? '');
    if (meta !== null) out.push({ mode: meta[1], path: fields[i + 1] ?? '' });
  }
  return out;
}

/** The integration test files of the head that mention the names of a money change. A failure here never fails the check. */
async function integrationLines(options, git) {
  try {
    const patch = await git([
      'diff',
      '-U0',
      '--no-renames',
      `${options.base}..${options.head}`,
      '--',
      'src',
    ]);
    const tokens = changeTokens(patch);
    if (tokens.length === 0) return [];
    const out = await git([
      'grep',
      '-l',
      '-w',
      '-F',
      ...tokens.flatMap((t) => ['-e', t]),
      options.head,
      '--',
      'test/integration',
    ]);
    const files = out
      .split('\n')
      .map((l) => l.replace(/^[0-9a-f]{40}:/, '').trim())
      .filter((l) => l !== '');
    return integrationNotes(tokens, files);
  } catch {
    return ['integration-tests: could not look for the integration tests of this change'];
  }
}

/** One run. `git(args)` is injected for tests; `env` holds PR_BODY and EXPECTED_AUTHOR. Answers 0 when there is no violation and 1 otherwise. */
export async function run(
  options,
  { git = defaultGit, env = process.env, log = console.log } = {},
) {
  let commits;
  let entries;
  try {
    const range = `${options.base}..${options.head}`;
    commits = parseLog(await git(['log', '--format=%H%x01%an <%ae>%x01%B%x02', range]));
    entries = parseDiff(await git(['diff', '--raw', '-z', '--no-renames', range]));
  } catch {
    log('pr-checks: could not read the commits and the diff of the pull request');
    return 1;
  }
  const expected = env['EXPECTED_AUTHOR'];
  if (typeof expected !== 'string' || expected === '')
    log('pr-checks: author check skipped: EXPECTED_AUTHOR is not set');
  const violations = [
    ...checkBoxes(env['PR_BODY']),
    ...checkStateTable(env['PR_BODY'], entries),
    ...checkAuthors(commits, expected),
    ...checkTrailers(commits),
    ...checkPaths(entries),
  ];
  for (const v of violations) log(`pr-checks: ${v}`);
  if (entries.some((entry) => MONEY_OR_ERASURE.test(entry.path)))
    for (const note of await integrationLines(options, git)) log(`pr-checks: ${note}`);
  log(`pr-checks: ${String(violations.length)} violation(s)`);
  return violations.length === 0 ? 0 : 1;
}

if (isMain(import.meta.url)) {
  try {
    process.exitCode = await run(parseArgs(process.argv.slice(2)));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 2;
  }
}
