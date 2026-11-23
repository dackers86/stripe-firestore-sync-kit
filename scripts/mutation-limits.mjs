// Prints, for each folder of src, the survivors of a mutation report against the limit written in mutation-limits.json. It is a report and nothing more:
// it reads two files, writes nothing, starts nothing and always exits 0 (except for a wrong option). An enforcing check is the owner's later choice and
// is not built. A survivor is a mutant that survived or that no test covers. A limit means something only for a run of the WHOLE folder: a report of a few
// files shows the folder with the few files that it has, and a folder with no file in the report is printed as not in this report, never as 0.
//
// Usage: node scripts/mutation-limits.mjs [--report <file>] [--limits <file>]
import { readFile } from 'node:fs/promises';
import { isMain } from './is-main.mjs';

const DEFAULT_REPORT = 'reports/mutation/mutation.json';
const DEFAULT_LIMITS = 'mutation-limits.json';
const USAGE = 'usage: mutation-limits [--report <file>] [--limits <file>]';

/** The folder of a path under src, such as `src/webhook`, or undefined for any other path (the index of src and files outside it have none). */
export function folderOf(path) {
  const m = typeof path === 'string' ? /^(src\/[A-Za-z0-9._-]+)\/.+/.exec(path) : null;
  return m?.[1];
}

/** The limits of the file as { folder: count }. Throws when the file is not what it should be. */
export function loadLimits(text) {
  const file = JSON.parse(text);
  if (typeof file !== 'object' || file === null || Array.isArray(file))
    throw new Error('not an object');
  if (typeof file.rule !== 'string' || file.rule.length < 20)
    throw new Error('the rule is not written down');
  const limits = file.limits;
  if (
    typeof limits !== 'object' ||
    limits === null ||
    Array.isArray(limits) ||
    Object.keys(limits).length === 0
  )
    throw new Error('there are no limits');
  for (const [folder, limit] of Object.entries(limits)) {
    if (!/^src\/[A-Za-z0-9._-]+$/.test(folder))
      throw new Error('a limit is not for a folder of src');
    if (!Number.isInteger(limit) || limit < 0) throw new Error('a limit is not a count');
  }
  return { ...limits };
}

/**
 * One row for each folder of the limits, in their order, then one for each other folder of the report: { folder, survivors, limit, files, status }.
 * `survivors` is null when the report has no file of the folder, so it is never taken for 0.
 */
export function compareLimits(report, limits) {
  const seen = new Map();
  for (const [file, result] of Object.entries(report?.files ?? {})) {
    const folder = folderOf(file);
    if (folder === undefined) continue;
    const entry = seen.get(folder) ?? { survivors: 0, files: 0 };
    entry.files += 1;
    for (const mutant of result?.mutants ?? []) {
      if (mutant?.status === 'Survived' || mutant?.status === 'NoCoverage') entry.survivors += 1;
    }
    seen.set(folder, entry);
  }
  const rows = Object.entries(limits).map(([folder, limit]) => {
    const entry = seen.get(folder);
    if (entry === undefined)
      return { folder, survivors: null, limit, files: 0, status: 'not in this report' };
    const status =
      entry.survivors > limit
        ? 'over limit'
        : entry.survivors === limit
          ? 'at the limit'
          : 'under the limit';
    return { folder, survivors: entry.survivors, limit, files: entry.files, status };
  });
  for (const [folder, entry] of seen) {
    if (!(folder in limits))
      rows.push({
        folder,
        survivors: entry.survivors,
        limit: null,
        files: entry.files,
        status: 'no limit',
      });
  }
  return rows;
}

/** The table to print: each folder, its survivors of its limit, the number of files of the report that it has, and the status. */
export function formatRows(rows) {
  const width = Math.max(...rows.map((r) => r.folder.length), 6);
  const lines = rows.map((r) => {
    const count =
      r.survivors === null
        ? '-'
        : r.limit === null
          ? `${String(r.survivors)}`
          : `${String(r.survivors)} of ${String(r.limit)}`;
    const files = r.files === 0 ? '' : `(${String(r.files)} file${r.files === 1 ? '' : 's'})`;
    return `${r.folder.padEnd(width)}  ${count.padEnd(10)}  ${r.status}${files === '' ? '' : ` ${files}`}`;
  });
  return [
    ...lines,
    '',
    'Survivors are mutants that survived or that no test covers; a limit means something for a run of the whole folder. Counts, report only.',
  ];
}

export function parseArgs(argv) {
  const out = { report: DEFAULT_REPORT, limits: DEFAULT_LIMITS };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    const next = argv[i + 1];
    if (a === '--enforce') {
      throw new Error(
        "mutation-limits: there is no --enforce: whether this ever fails a check is the owner's later choice",
      );
    }
    if ((a === '--report' || a === '--limits') && next !== undefined && !next.startsWith('-')) {
      out[a.slice(2)] = next;
      i += 1;
    } else {
      throw new Error(USAGE);
    }
  }
  return out;
}

/** One run. `readFile(path)` and `log(line)` are injected. Answers 0 always: it reports, and a report or limits file that cannot be read is said so. */
export async function run(
  options,
  { readFile: read = (p) => readFile(p, 'utf8'), log = console.log } = {},
) {
  let limits;
  let report;
  try {
    limits = loadLimits(await read(options.limits));
  } catch {
    log(`mutation-limits: could not read the limits from ${options.limits}`);
    return 0;
  }
  try {
    report = JSON.parse(await read(options.report));
  } catch {
    log(`mutation-limits: could not read the report at ${options.report}`);
    return 0;
  }
  for (const line of formatRows(compareLimits(report, limits))) log(line);
  return 0;
}

if (isMain(import.meta.url)) {
  try {
    process.exitCode = await run(parseArgs(process.argv.slice(2)));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 2;
  }
}
