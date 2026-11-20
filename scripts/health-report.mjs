// Health report (standard library only): reads the coverage summary and the JUnit test results that `npm run test:coverage` writes and prints a
// Markdown table of them. It reads files and prints; it never runs the tests and never calls a service. The table is used for the job summary of a
// run (`node scripts/health-report.mjs >> "$GITHUB_STEP_SUMMARY"`) and for the Health section of the README, between two marker comments:
//   node scripts/health-report.mjs --readme README.md --write   updates the table between the markers
//   node scripts/health-report.mjs --readme README.md --check   exits 1 when the table there is not the current one
// The README is written through a temporary file and a rename, keeps its mode and its line endings, and a symbolic link in its place is refused.
// Exit codes: 0 done, 1 `--check` found a different table, 2 an input is missing or not what it should be.
import {
  closeSync,
  fchmodSync,
  fsyncSync,
  lstatSync,
  openSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { randomBytes } from 'node:crypto';
import { basename, dirname, join } from 'node:path';
import { isMain } from './is-main.mjs';

/** The coverage target in percent for statements, branches, functions and lines. It equals the thresholds in vitest.config.ts (a test keeps the two together). */
export const TARGET = 90;
export const START = '<!-- health:start -->';
export const END = '<!-- health:end -->';
const MEASURES = ['statements', 'branches', 'functions', 'lines'];

function fail(message) {
  throw new Error(message);
}

/** -> { statements, branches, functions, lines } in percent, from the `total` entry of a coverage-summary.json text. */
export function parseCoverage(text) {
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    return fail('the coverage summary is not JSON');
  }
  const total = data?.total;
  const out = {};
  for (const measure of MEASURES) {
    const pct = total?.[measure]?.pct;
    if (typeof pct !== 'number' || pct < 0 || pct > 100) {
      return fail(`the coverage summary has no valid ${measure} percentage`);
    }
    out[measure] = pct;
  }
  return out;
}

const attribute = (tag, name) => {
  const match = new RegExp(`\\b${name}="([^"]*)"`).exec(tag);
  return match === null ? undefined : match[1];
};
const count = (value) => {
  const n = Number(value);
  return Number.isInteger(n) && n >= 0 ? n : undefined;
};

/** -> { tests, failed, skipped, seconds, date } from a JUnit XML text written by Vitest: totals from the `testsuites` element, skipped from the suites, the date (UTC) of the first suite. */
export function parseJunit(text) {
  const root = /<testsuites\b[^>]*>/.exec(text);
  if (root === null) return fail('the JUnit file has no testsuites element');
  const tests = count(attribute(root[0], 'tests'));
  const failures = count(attribute(root[0], 'failures'));
  const errors = count(attribute(root[0], 'errors') ?? '0');
  const seconds = Number(attribute(root[0], 'time') ?? '0');
  if (
    tests === undefined ||
    failures === undefined ||
    errors === undefined ||
    !Number.isFinite(seconds)
  ) {
    return fail('the JUnit file has no valid test counts');
  }
  let skipped = 0;
  for (const suite of text.matchAll(/<testsuite\b[^>]*>/g))
    skipped += count(attribute(suite[0], 'skipped') ?? '0') ?? 0;
  const stamp = /<testsuite\b[^>]*\btimestamp="(\d{4}-\d{2}-\d{2})T/.exec(text);
  return {
    tests,
    failed: failures + errors,
    skipped,
    seconds,
    date: stamp === null ? undefined : stamp[1],
  };
}

/** Two decimals; three when two would round a value below the target up onto it. */
const pct = (n, target) =>
  `${Number(n.toFixed(2)) >= target && n < target ? n.toFixed(3) : n.toFixed(2)}%`;

/** -> the Markdown table (no trailing newline). */
export function healthTable({ tests, coverage, target = TARGET }) {
  const passed = tests.tests - tests.failed - tests.skipped;
  const rows = [
    [
      'Tests',
      `${String(passed)} passed, ${String(tests.failed)} failed, ${String(tests.skipped)} skipped`,
      'none failed',
    ],
    ...MEASURES.map((measure) => [
      `Coverage: ${measure}`,
      pct(coverage[measure], target),
      `${String(target)}% or more${coverage[measure] >= target ? '' : ' (below target)'}`,
    ]),
  ];
  // Laid out the way Prettier lays out a Markdown table (cells padded to the widest cell of their column), so that the README passes the format check.
  const all = [['Measure', 'Result', 'Target'], ...rows];
  const widths = [0, 1, 2].map((i) => Math.max(...all.map((r) => r[i].length)));
  const line = (cells) => `| ${cells.map((c, i) => c.padEnd(widths[i])).join(' | ')} |`;
  const lines = [line(all[0]), line(widths.map((w) => '-'.repeat(w))), ...all.slice(1).map(line)];
  if (tests.date !== undefined)
    lines.push('', `Last run: ${tests.date} (UTC), ${tests.seconds.toFixed(1)} s of test time.`);
  return lines.join('\n');
}

/** -> the README text with the block between the markers replaced by `table`. The two markers must each appear once, start before end. */
/** -> '\r\n' when most of the line breaks of the text are CRLF, else '\n'. */
export function lineEnding(text) {
  const crlf = text.split('\r\n').length - 1;
  const lf = text.split('\n').length - 1 - crlf;
  return crlf > lf ? '\r\n' : '\n';
}

export function replaceSection(readme, table, eol = lineEnding(readme)) {
  const starts = readme.split(START).length - 1;
  const ends = readme.split(END).length - 1;
  if (starts !== 1 || ends !== 1) return fail(`the README must hold ${START} and ${END} once each`);
  const from = readme.indexOf(START);
  const to = readme.indexOf(END);
  if (from > to) return fail('the health start marker comes after the end marker');
  return `${readme.slice(0, from + START.length)}${eol}${eol}${table.split('\n').join(eol)}${eol}${readme.slice(to)}`;
}

/** True when `path` is a symbolic link. A path that does not exist is not one. */
export function isSymlink(path) {
  try {
    return lstatSync(path).isSymbolicLink();
  } catch {
    return false;
  }
}

const randomSuffix = () => randomBytes(8).toString('hex');

/** Creates a NEW temporary file next to `path` and returns its descriptor and name. The name has a random part and the file is opened with `wx` (O_EXCL): the open fails if anything, a link included, is already at that name, so it can never follow a link. One retry with a new name on EEXIST, then a clean failure. */
function createTemp(path, mode, random) {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const temp = join(dirname(path), `.${basename(path)}.${random()}.tmp`);
    try {
      return { fd: openSync(temp, 'wx', mode), temp };
    } catch (error) {
      if (error?.code !== 'EEXIST') throw error;
    }
  }
  return fail('could not create a temporary file for the README');
}

/** Writes `text` to `path` through a new temporary file in the same folder and a rename, so a reader never sees half a file and a failure leaves the old file. The file keeps its mode. Refuses a symbolic link in place of `path`, and never writes through a link planted at the temporary name. `random` is replaceable for tests. */
export function writeAtomic(path, text, random = randomSuffix) {
  if (isSymlink(path)) return fail('the README is a symbolic link; refusing to write it');
  let mode = 0o644;
  try {
    mode = statSync(path).mode & 0o777;
  } catch {
    /* a new file: the default mode */
  }
  const { fd, temp } = createTemp(path, mode, random);
  try {
    try {
      fchmodSync(fd, mode);
      writeFileSync(fd, text);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    renameSync(temp, path);
  } catch (error) {
    try {
      unlinkSync(temp);
    } catch {
      /* nothing to remove */
    }
    throw error;
  }
}

function option(args, name) {
  const i = args.indexOf(name);
  if (i === -1) return undefined;
  const value = args[i + 1];
  if (value === undefined) return fail(`${name} needs a value`);
  return value;
}

/** -> exit code. `read` and `write` are replaceable for tests. */
export function run({
  args,
  out = console.log,
  err = console.error,
  read = (path) => readFileSync(path, 'utf8'),
  write = writeAtomic,
  isLink = isSymlink,
}) {
  try {
    const coverage = parseCoverage(
      read(option(args, '--coverage') ?? 'coverage/coverage-summary.json'),
    );
    const tests = parseJunit(read(option(args, '--junit') ?? 'coverage/junit.xml'));
    const table = healthTable({ tests, coverage });
    const readmePath = option(args, '--readme');
    if (readmePath === undefined) {
      out(table);
      return 0;
    }
    if (isLink(readmePath))
      return fail('the README is a symbolic link; refusing to read or write it');
    const current = read(readmePath);
    const next = replaceSection(current, table);
    if (args.includes('--write')) {
      if (next !== current) write(readmePath, next);
      out(
        next === current
          ? 'health: the README table is current'
          : 'health: the README table was updated',
      );
      return 0;
    }
    if (args.includes('--check')) {
      if (next === current) {
        out('health: the README table is current');
        return 0;
      }
      err(
        'health: the README table is not the current one; run `npm run health -- --readme README.md --write`',
      );
      return 1;
    }
    return fail('with --readme, give --write or --check');
  } catch (error) {
    err(`health: ${error instanceof Error ? error.message : 'failed'}`);
    return 2;
  }
}

if (isMain(import.meta.url)) process.exitCode = run({ args: process.argv.slice(2) });
