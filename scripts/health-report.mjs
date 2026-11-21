// Health report (standard library only): reads the coverage summary and the JUnit test results that `npm run test:coverage` writes and prints a
// Markdown table of the test counts and the four coverage measures against the target. It reads files and prints; it never runs the tests, never
// writes a file and never calls a service. It is meant for the job summary of a run (`node scripts/health-report.mjs >> "$GITHUB_STEP_SUMMARY"`).
//   node scripts/health-report.mjs [--coverage FILE] [--junit FILE]
// Exit codes: 0 done, 2 an input is missing or not what it should be.
import { readFileSync } from 'node:fs';
import { isMain } from './is-main.mjs';

/** The coverage target in percent for statements, branches, functions and lines. It equals the thresholds in vitest.config.ts (a test keeps the two together). */
export const TARGET = 90;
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
  const all = [['Measure', 'Result', 'Target'], ...rows];
  const widths = [0, 1, 2].map((i) => Math.max(...all.map((r) => r[i].length)));
  const line = (cells) => `| ${cells.map((c, i) => c.padEnd(widths[i])).join(' | ')} |`;
  const lines = [line(all[0]), line(widths.map((w) => '-'.repeat(w))), ...all.slice(1).map(line)];
  if (tests.date !== undefined)
    lines.push('', `Last run: ${tests.date} (UTC), ${tests.seconds.toFixed(1)} s of test time.`);
  return lines.join('\n');
}

function option(args, name) {
  const i = args.indexOf(name);
  if (i === -1) return undefined;
  const value = args[i + 1];
  if (value === undefined) return fail(`${name} needs a value`);
  return value;
}

/** -> exit code. `read` is replaceable for tests. */
export function run({
  args,
  out = console.log,
  err = console.error,
  read = (path) => readFileSync(path, 'utf8'),
}) {
  try {
    const coverage = parseCoverage(
      read(option(args, '--coverage') ?? 'coverage/coverage-summary.json'),
    );
    const tests = parseJunit(read(option(args, '--junit') ?? 'coverage/junit.xml'));
    out(healthTable({ tests, coverage }));
    return 0;
  } catch (error) {
    err(`health: ${error instanceof Error ? error.message : 'failed'}`);
    return 2;
  }
}

if (isMain(import.meta.url)) process.exitCode = run({ args: process.argv.slice(2) });
