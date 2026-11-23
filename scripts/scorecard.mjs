// Repository scorecard: one number per dimension (tests, coverage, commit standards, hygiene, licences, audit, issue and pull request ages) built from
// the sensors that already exist, and a ranked list of the dimensions that are furthest from their target. A dimension whose sensor cannot be read
// is `unknown`: it is never scored as zero and never ranked as if it were good or bad. The script reads and prints; it never writes a file.
//   node scripts/scorecard.mjs [--offline]
// Exit codes: 0 printed, 2 a bad option.
// With --offline the audit and the GitHub sensors are not started and show as unknown.
import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { isMain } from './is-main.mjs';
import { readSensors } from './scorecard-sensors.mjs';

/**
 * The dimensions, in the order used to break ties. `kind` says how the distance from the target is measured, as a gap from 0 (at the target) to 1:
 *   count   a count that should be 0: the gap is count / cap, at most 1 (`cap` failures or more is the worst);
 *   percent a percentage that should reach the target: the gap is (target - value) / target;
 *   age     days that should stay at or under the target: the gap is (value - target) / target, at most 1 (twice the target or more is the worst).
 */
export const DIMENSIONS = [
  { id: 'tests', label: 'Tests', unit: 'failing tests', kind: 'count', target: 0, cap: 10 },
  {
    id: 'coverage',
    label: 'Coverage (lowest of the four measures)',
    unit: '%',
    kind: 'percent',
    target: 90,
  },
  {
    id: 'commits',
    label: 'Commit standards (changes since origin/main)',
    unit: 'violations',
    kind: 'count',
    target: 0,
    cap: 10,
  },
  {
    id: 'hygiene',
    label: 'Repository hygiene',
    unit: 'violations',
    kind: 'count',
    target: 0,
    cap: 10,
  },
  { id: 'licences', label: 'Licence check', unit: 'failures', kind: 'count', target: 0, cap: 5 },
  {
    id: 'audit',
    label: 'Dependency audit (what the package ships)',
    unit: 'vulnerabilities',
    kind: 'count',
    target: 0,
    cap: 5,
  },
  { id: 'issues', label: 'Oldest open issue', unit: 'days', kind: 'age', target: 30 },
  { id: 'prs', label: 'Oldest open pull request', unit: 'days', kind: 'age', target: 7 },
];

const clamp = (n) => Math.min(1, Math.max(0, n));

/** The gap of a value from the target of a dimension: 0 when the target is met, up to 1. */
export function gapOf(spec, value) {
  if (!Number.isFinite(value) || value < 0)
    throw new RangeError('a reading must be a number of at least 0');
  if (spec.kind === 'count') return clamp(value / spec.cap);
  if (spec.kind === 'percent') return clamp((spec.target - value) / spec.target);
  return clamp((value - spec.target) / spec.target);
}

/**
 * One dimension from its reading: `{ ok: true, value, note? }` or `{ ok: false, reason }`. A reading that cannot be used (not a number, below 0, no
 * reading at all) is unknown, with the reason; it is never turned into a number.
 */
export function scoreDimension(spec, reading) {
  const base = {
    id: spec.id,
    label: spec.label,
    unit: spec.unit,
    kind: spec.kind,
    target: spec.target,
  };
  if (reading?.ok !== true) {
    return {
      ...base,
      status: 'unknown',
      reason:
        typeof reading?.reason === 'string' && reading.reason !== ''
          ? reading.reason
          : 'no reading',
    };
  }
  let gap;
  try {
    gap = gapOf(spec, reading.value);
  } catch {
    return {
      ...base,
      status: 'unknown',
      reason: 'the sensor gave a value that is not a number of at least 0',
    };
  }
  return {
    ...base,
    status: gap === 0 ? 'met' : 'short',
    value: reading.value,
    gap,
    score: Math.round((1 - gap) * 100),
    ...(typeof reading.note === 'string' && reading.note !== '' ? { note: reading.note } : {}),
  };
}

/** All dimensions, from readings keyed by id. A dimension with no reading is unknown. */
export function scoreAll(readings, specs = DIMENSIONS) {
  return specs.map((spec) => scoreDimension(spec, readings[spec.id]));
}

/**
 * The improvement list: the dimensions that are short of their target, furthest first; a tie keeps the order of the dimensions. Dimensions that meet
 * their target are not listed, and unknown ones are not ranked (they are listed apart, as what could not be read).
 */
export function rank(dimensions) {
  const order = new Map(dimensions.map((d, i) => [d.id, i]));
  return dimensions
    .filter((d) => d.status === 'short')
    .sort((a, b) => b.gap - a.gap || order.get(a.id) - order.get(b.id));
}

const SINGULAR = {
  violations: 'violation',
  failures: 'failure',
  vulnerabilities: 'vulnerability',
  'failing tests': 'failing test',
  days: 'day',
};
/** `5 violations`, `1 violation`: the unit in the singular for exactly one. */
const counted = (value, unit) =>
  `${String(value)} ${value === 1 ? (SINGULAR[unit] ?? unit) : unit}`;

const shown = (d) => {
  if (d.status === 'unknown') return 'unknown';
  const value = d.unit === '%' ? `${d.value.toFixed(2)}%` : counted(d.value, d.unit);
  return d.note ? `${value} (${d.note})` : value;
};
const goal = (d) =>
  d.kind === 'percent'
    ? `${String(d.target)}% or more`
    : d.kind === 'age'
      ? `${String(d.target)} days or fewer`
      : `${String(d.target)} ${d.unit}`;

/** The scorecard as Markdown lines: the table, the ranked list and what could not be read. Numbers only: no date and no run stamp. */
export function formatScorecard(dimensions) {
  const lines = ['| Dimension | Result | Target | Score |', '| --- | --- | --- | --- |'];
  for (const d of dimensions) {
    lines.push(
      `| ${d.label} | ${shown(d)} | ${goal(d)} | ${d.status === 'unknown' ? 'unknown' : `${String(d.score)} of 100`} |`,
    );
  }
  const ranked = rank(dimensions);
  lines.push('', 'Improvement list, furthest from the target first:');
  if (ranked.length === 0)
    lines.push('  nothing: every dimension that could be read meets its target');
  ranked.forEach((d, i) =>
    lines.push(`  ${String(i + 1)}. ${d.label}: ${shown(d)}, target ${goal(d)}`),
  );
  const unknown = dimensions.filter((d) => d.status === 'unknown');
  if (unknown.length > 0) {
    lines.push('', 'Could not be read, so not scored and not ranked:');
    for (const d of unknown) lines.push(`  - ${d.label}: ${d.reason}`);
  }
  return lines;
}

function defaultRun(file, args) {
  return new Promise((resolve, reject) => {
    execFile(file, args, { maxBuffer: 20_000_000, timeout: 120_000 }, (error, stdout, stderr) => {
      if (error !== null && typeof error.code !== 'number') reject(new Error('could not start'));
      else resolve({ code: error === null ? 0 : error.code, output: `${stdout}${stderr}` });
    });
  });
}

export function parseArgs(argv) {
  const out = { offline: false };
  for (const a of argv) {
    if (a === '--offline') out.offline = true;
    else throw new Error('usage: scorecard [--offline]');
  }
  return out;
}

/** -> exit code. `run`, `readText` and `out` are replaceable for tests. */
export async function main(
  argv,
  {
    run = defaultRun,
    readText = (path) => readFileSync(path, 'utf8'),
    out = console.log,
    err = console.error,
  } = {},
) {
  let options;
  try {
    options = parseArgs(argv);
  } catch (error) {
    err(error.message);
    return 2;
  }
  const readings = await readSensors({ run, readText, offline: options.offline });
  for (const line of formatScorecard(scoreAll(readings))) out(line);
  return 0;
}

if (isMain(import.meta.url)) process.exitCode = await main(process.argv.slice(2));
