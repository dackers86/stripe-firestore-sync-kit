// The sensors of the scorecard: each one reads an existing source (a file that the test run wrote, or the output of a check that the repository already
// has, or `gh` and the audit script) and gives `{ ok: true, value, note? }`, or `{ ok: false, reason }` when it cannot read its source. A sensor never invents
// a value: no file, no output that can be understood, a command that could not start, and `--offline` all give `ok: false`. `run(file, args)` and
// `readText(path)` are injected, so the tests start nothing and read no real file.
import { parseCoverage, parseJunit } from './health-report.mjs';

const DAY_MS = 86_400_000;
/** How many open items `gh` is asked for. It lists the newest first, so a list that is full may leave the oldest item out. */
export const LIST_LIMIT = 500;
const unknown = (reason) => ({ ok: false, reason });

/** The number in the last `N violation(s)` line of a standards check, or undefined when the output has none. */
export function parseViolations(output) {
  const all = [...String(output).matchAll(/(\d+) violation\(s\)/g)];
  return all.length === 0 ? undefined : Number(all.at(-1)[1]);
}

/** The number in the last `N failure(s)` of the licence check, or undefined. */
export function parseLicenceFailures(output) {
  const all = [...String(output).matchAll(/(\d+) failure\(s\)/g)];
  return all.length === 0 ? undefined : Number(all.at(-1)[1]);
}

/** The total of vulnerabilities in the JSON of an audit report, or undefined when it is not an audit report (for example an error because the network is down). */
export function parseAudit(text) {
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    return undefined;
  }
  const total = data?.metadata?.vulnerabilities?.total;
  return data?.error === undefined && Number.isInteger(total) && total >= 0 ? total : undefined;
}

/** The age in whole days of the oldest item of a `gh ... list --json number,createdAt` answer, with its number and the count of items; none open is 0 days. Undefined when the answer is not that. */
export function oldestAge(text, nowMs) {
  let items;
  try {
    items = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (!Array.isArray(items)) return undefined;
  let oldest;
  for (const item of items) {
    const created = Date.parse(item?.createdAt);
    if (!Number.isFinite(created) || !Number.isInteger(item?.number)) return undefined;
    if (oldest === undefined || created < oldest.created) oldest = { created, number: item.number };
  }
  if (oldest === undefined) return { days: 0, note: 'none open', count: 0 };
  return {
    days: Math.max(0, Math.floor((nowMs - oldest.created) / DAY_MS)),
    note: `#${String(oldest.number)}`,
    count: items.length,
  };
}

async function attempt(run, file, args) {
  try {
    return await run(file, args);
  } catch {
    return undefined;
  }
}

/** All readings, by dimension id. `offline` skips the sensors that need the network or GitHub. */
export async function readSensors({ run, readText, now = Date.now(), offline = false }) {
  const readings = {};
  const text = (path) => {
    try {
      return readText(path);
    } catch {
      return undefined;
    }
  };

  const junit = text('coverage/junit.xml');
  try {
    readings['tests'] =
      junit === undefined
        ? unknown('no test results: run npm run test:coverage first')
        : { ok: true, value: parseJunit(junit).failed };
  } catch (error) {
    readings['tests'] = unknown(
      error instanceof Error ? error.message : 'the test results are not readable',
    );
  }

  const summary = text('coverage/coverage-summary.json');
  try {
    if (summary === undefined)
      readings['coverage'] = unknown('no coverage summary: run npm run test:coverage first');
    else {
      const coverage = parseCoverage(summary);
      const lowest = Object.entries(coverage).reduce((a, b) => (b[1] < a[1] ? b : a));
      readings['coverage'] = { ok: true, value: lowest[1], note: lowest[0] };
    }
  } catch (error) {
    readings['coverage'] = unknown(
      error instanceof Error ? error.message : 'the coverage summary is not readable',
    );
  }

  const checks = [
    [
      'commits',
      'node',
      ['scripts/standards-check.mjs', 'commits', 'origin/main..HEAD'],
      parseViolations,
      'the commit check gave no count (is origin/main fetched?)',
    ],
    [
      'hygiene',
      'node',
      ['scripts/standards-check.mjs', 'hygiene', '.'],
      parseViolations,
      'the hygiene check gave no count',
    ],
    [
      'licences',
      'node',
      ['scripts/check-licences.mjs'],
      parseLicenceFailures,
      'the licence check gave no count (is npm ci done?)',
    ],
  ];
  for (const [id, file, args, parse, reason] of checks) {
    const result = await attempt(run, file, args);
    const value = result === undefined ? undefined : parse(result.output);
    readings[id] =
      value === undefined
        ? unknown(result === undefined ? 'the command could not be started' : reason)
        : { ok: true, value };
  }

  if (offline) {
    for (const id of ['audit', 'issues', 'prs']) readings[id] = unknown('skipped (--offline)');
    return readings;
  }

  const audit = await attempt(run, 'node', ['scripts/audit.mjs', '--omit=dev', '--json']);
  const total = audit === undefined ? undefined : parseAudit(audit.output);
  readings['audit'] =
    total === undefined
      ? unknown(
          audit === undefined
            ? 'npm could not be started'
            : 'npm audit gave no report (is the network up?)',
        )
      : { ok: true, value: total };

  for (const [id, noun] of [
    ['issues', 'issue'],
    ['prs', 'pr'],
  ]) {
    const listed = await attempt(run, 'gh', [
      noun,
      'list',
      '--state',
      'open',
      '--limit',
      String(LIST_LIMIT),
      '--json',
      'number,createdAt',
    ]);
    const age =
      listed === undefined || listed.code !== 0 ? undefined : oldestAge(listed.output, now);
    readings[id] =
      age === undefined
        ? unknown(listed === undefined ? 'gh could not be started' : 'gh gave no list (signed in?)')
        : age.count >= LIST_LIMIT
          ? unknown(
              `the list is full (${String(LIST_LIMIT)} open): the oldest open ${noun} is not known`,
            )
          : { ok: true, value: age.days, note: age.note };
  }
  return readings;
}
