// A short, factual weekly digest, printed to standard output. It writes nothing into the repository: redirect it to a log if you want to keep it.
//   node scripts/weekly-digest.mjs [--github] [--previous <file>]
// It joins four readings:
//   1. the scorecard in offline mode (scripts/scorecard.mjs, not copied here): each dimension's result, and every `unknown` with its reason;
//   2. the latest run of the upstream-watch workflow (id, conclusion, date) and how many open issues carry the label upstream-change: counts and ids only;
//   3. the saved mutation report (reports/mutation/mutation.json): killed, survived and not covered counts and the date of the report;
//   4. the retro issues: the open ones by number and title, and how many are closed.
// Then the review log: for each of the three inputs (scorecard, upstream watch, mutation survivor count) the date it last produced output, and
// `review: unused` for an input that has not produced output for more than four weeks. The digest only flags: it never archives or deletes.
// A reading that cannot be had is shown as not read or unknown, never as zero. GitHub is asked only with --github (through `gh`, read calls only);
// without it nothing touches the network. `--previous <file>` is an earlier digest, read only, which supplies the last date of an input that gave
// nothing this time. Exit codes: 0 printed, 2 a bad option.
import { execFile } from 'node:child_process';
import { readFileSync, statSync } from 'node:fs';
import { isMain } from './is-main.mjs';
import { summarise, REPORT_PATH } from './mutation-report.mjs';
import { formatScorecard, scoreAll } from './scorecard.mjs';
import { readSensors } from './scorecard-sensors.mjs';

/** An input that produced no output for more than this many days is flagged for review. */
export const STALE_DAYS = 28;
const DAY_MS = 86_400_000;
const LIST_LIMIT = 200;
const TITLE_MAX = 100;
const INPUTS = [
  ['scorecard', 'scorecard'],
  ['watch', 'upstream watch'],
  ['mutation', 'mutation survivor count'],
];

const dayOf = (ms) => new Date(ms).toISOString().slice(0, 10);
const startOfDay = (ms) => Date.parse(`${dayOf(ms)}T00:00:00Z`);

/** Plain public text: control characters become spaces, white space collapses, and the text is cut. */
function plain(value) {
  const text = Array.from(String(value ?? ''), (ch) => {
    const code = ch.codePointAt(0) ?? 0;
    return code < 32 || (code >= 127 && code <= 159) ? ' ' : ch;
  })
    .join('')
    .replace(/\s+/g, ' ')
    .trim();
  return text.length > TITLE_MAX ? text.slice(0, TITLE_MAX) : text;
}

/** Calls `gh` and reads JSON. Resolves `{ ok: true, data }` or `{ ok: false, reason }`. */
async function readGithub(gh, args) {
  if (gh === undefined) return { ok: false, reason: 'GitHub was not asked (use --github)' };
  try {
    const text = await gh(args);
    const data = JSON.parse(text);
    return Array.isArray(data)
      ? { ok: true, data }
      : { ok: false, reason: 'GitHub gave an answer that could not be used' };
  } catch (error) {
    return error instanceof SyntaxError
      ? { ok: false, reason: 'GitHub gave an answer that could not be used' }
      : { ok: false, reason: 'GitHub could not be read' };
  }
}

function watcherSection(runs, labelled) {
  const lines = ['== Upstream watch =='];
  let date;
  if (!runs.ok) lines.push(`Last run: not read: ${runs.reason}`);
  else {
    const run = runs.data[0];
    const time = Date.parse(String(run?.createdAt ?? ''));
    if (run === undefined) lines.push('Last run: none found');
    else if (!Number.isInteger(run.databaseId) || Number.isNaN(time)) {
      lines.push('Last run: not read: GitHub gave an answer that could not be used');
    } else {
      const conclusion =
        typeof run.conclusion === 'string' && /^[a-z_]{1,30}$/.test(run.conclusion)
          ? run.conclusion
          : 'not finished';
      date = dayOf(time);
      lines.push(`Last run: run ${String(run.databaseId)}, conclusion ${conclusion}, ${date}`);
    }
  }
  if (!labelled.ok)
    lines.push(`Open issues labelled upstream-change: not read: ${labelled.reason}`);
  else {
    const n = labelled.data.length;
    lines.push(
      `Open issues labelled upstream-change: ${n >= LIST_LIMIT ? `${String(LIST_LIMIT)} or more` : String(n)}`,
    );
  }
  return { lines, date };
}

function mutationSection(readText, statMs) {
  const lines = ['== Mutation survivors =='];
  let report;
  try {
    report = readText(REPORT_PATH);
  } catch {
    lines.push('no report yet');
    return { lines };
  }
  let counts;
  try {
    counts = summarise(JSON.parse(report)).counts;
  } catch {
    counts = undefined;
  }
  if (counts === undefined || counts.total === 0) {
    lines.push('report unreadable: it has no mutants that could be counted');
    return { lines };
  }
  let date;
  try {
    date = dayOf(statMs(REPORT_PATH));
  } catch {
    date = undefined;
  }
  lines.push(
    `killed ${String(counts.killed + counts.timeout)}, survived ${String(counts.survived)}, not covered ${String(counts.noCoverage)}, ${date === undefined ? 'date unknown' : `report of ${date}`}`,
  );
  return { lines, date };
}

function retroSection(retro) {
  const lines = ['== Retro issues =='];
  if (!retro.ok) {
    lines.push(`Open retro issues: not read: ${retro.reason}`);
    return lines;
  }
  const items = retro.data.filter(
    (i) => Number.isInteger(i?.number) && typeof i.state === 'string',
  );
  const open = items.filter((i) => i.state === 'OPEN').sort((a, b) => b.number - a.number);
  lines.push(`Open (${String(open.length)}):`);
  for (const issue of open) lines.push(`  #${String(issue.number)} ${plain(issue.title)}`);
  lines.push(`Closed: ${String(items.filter((i) => i.state === 'CLOSED').length)}`);
  return lines;
}

/** The date an input gave output in an earlier digest, from its review-log line, or undefined. */
function previousDate(previous, label) {
  if (typeof previous !== 'string') return undefined;
  const match = new RegExp(`^${label}: last output (\\d{4}-\\d{2}-\\d{2})`, 'm').exec(previous);
  return match === null ? undefined : match[1];
}

function reviewLines(dates, previous, now) {
  const lines = ['== Review log =='];
  for (const [id, label] of INPUTS) {
    const date = dates[id] ?? previousDate(previous, label);
    if (date === undefined) {
      lines.push(`${label}: no output seen yet`);
      continue;
    }
    const age = Math.floor((startOfDay(now) - Date.parse(`${date}T00:00:00Z`)) / DAY_MS);
    lines.push(`${label}: last output ${date}${age > STALE_DAYS ? ', review: unused' : ''}`);
  }
  return lines;
}

/**
 * The digest as lines. `run` and `readText` read the scorecard's local sensors; `statMs(path)` gives the time a file was written; `gh(args)` is the only
 * way to reach GitHub (absent means no network); `previous` is the text of an earlier digest. Nothing here writes.
 */
export async function buildDigest({ run, readText, statMs, gh, previous, now = Date.now() }) {
  const readings = await readSensors({ run, readText, now, offline: true });
  const dimensions = scoreAll(readings);
  const dates = {};
  if (dimensions.some((d) => d.status !== 'unknown')) dates.scorecard = dayOf(now);

  const runs = await readGithub(gh, [
    'run',
    'list',
    '--workflow',
    'upstream-watch',
    '--limit',
    '1',
    '--json',
    'databaseId,conclusion,createdAt',
  ]);
  const labelled = await readGithub(gh, [
    'issue',
    'list',
    '--label',
    'upstream-change',
    '--state',
    'open',
    '--limit',
    String(LIST_LIMIT),
    '--json',
    'number',
  ]);
  const retro = await readGithub(gh, [
    'issue',
    'list',
    '--label',
    'retro',
    '--state',
    'all',
    '--limit',
    String(LIST_LIMIT),
    '--json',
    'number,title,state',
  ]);
  const watcher = watcherSection(runs, labelled);
  const mutation = mutationSection(readText, statMs);
  if (watcher.date !== undefined) dates.watch = watcher.date;
  if (mutation.date !== undefined) dates.mutation = mutation.date;

  return [
    `Weekly digest, ${dayOf(now)}`,
    '',
    '== Scorecard (offline) ==',
    ...formatScorecard(dimensions),
    '',
    ...watcher.lines,
    '',
    ...mutation.lines,
    '',
    ...retroSection(retro),
    '',
    ...reviewLines(dates, previous, now),
  ];
}

export function parseArgs(argv) {
  const out = { github: false };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--github') out.github = true;
    else if (a === '--previous' && argv[i + 1] && !argv[i + 1].startsWith('--'))
      out.previous = argv[++i];
    else throw new Error('usage: weekly-digest [--github] [--previous <file>]');
  }
  return out;
}

function defaultRun(file, args) {
  return new Promise((resolve, reject) => {
    execFile(file, args, { maxBuffer: 20_000_000, timeout: 120_000 }, (error, stdout, stderr) => {
      if (error !== null && typeof error.code !== 'number') reject(new Error('could not start'));
      else resolve({ code: error === null ? 0 : error.code, output: `${stdout}${stderr}` });
    });
  });
}

/** `gh` with an argument list and no shell: the only way the digest reaches GitHub, and only with --github. */
function defaultGh(args) {
  return new Promise((resolve, reject) => {
    execFile('gh', args, { maxBuffer: 20_000_000, timeout: 60_000 }, (error, stdout) => {
      if (error !== null) reject(new Error('gh failed'));
      else resolve(stdout);
    });
  });
}

/** -> exit code. Everything it touches can be replaced for tests. */
export async function main(
  argv,
  {
    run = defaultRun,
    readText = (path) => readFileSync(path, 'utf8'),
    statMs = (path) => statSync(path).mtimeMs,
    gh = defaultGh,
    now = Date.now(),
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
  let previous;
  if (options.previous !== undefined) {
    try {
      previous = readText(options.previous);
    } catch {
      previous = undefined;
    }
  }
  const lines = await buildDigest({
    run,
    readText,
    statMs,
    gh: options.github ? gh : undefined,
    previous,
    now,
  });
  for (const line of lines) out(line);
  return 0;
}

if (isMain(import.meta.url)) process.exitCode = await main(process.argv.slice(2));
