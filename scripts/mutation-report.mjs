// Runs the mutation testing tool (Stryker) on the source files a change touches and prints a plain summary. It is a development tool and needs
// Node 22 or later; the package itself keeps supporting Node 20 or later. It only reports: surviving mutants do not fail the command.
//
// Usage: node scripts/mutation-report.mjs [--base <ref>] [--files a.ts,b.ts] [--from-report <file>]
//   --base <ref>         changed files are those that differ from this ref (default origin/main), plus uncommitted changes
//   --files <list>       mutate exactly these files, comma separated (they must be under src/)
//   --from-report <file> print the summary of an existing report and run nothing
//   --markdown <file>    also append the summary as markdown to this file (a CI step summary); counts only, never a percentage
// The summary gives counts of killed, survived and not covered mutants, and each surviving mutant by file and line.
import { execFile } from 'node:child_process';
import { appendFile, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { isMain } from './is-main.mjs';

export const REPORT_PATH = 'reports/mutation/mutation.json';
const DEFAULT_BASE = 'origin/main';
const MAX_REPLACEMENT = 60;

/** The source files worth mutating among some paths: `src/**.ts`, not declaration files, not the index that only re-exports. Sorted, once each. */
export function selectFiles(paths) {
  const keep = (p) =>
    /^src\/.+\.ts$/.test(p) && !p.endsWith('.d.ts') && p !== 'src/index.ts' && !p.includes('..');
  return [...new Set(paths.map((p) => String(p).trim()).filter(keep))].sort();
}

export function parseArgs(argv) {
  const out = { base: DEFAULT_BASE };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (
      a === '--base' &&
      /^[\w./-]{1,100}$/.test(argv[i + 1] ?? '') &&
      !argv[i + 1].startsWith('-')
    )
      out.base = argv[++i];
    else if (a === '--files' && argv[i + 1])
      out.files = argv[++i]
        .split(',')
        .map((f) => f.trim())
        .filter(Boolean);
    else if (a === '--from-report' && argv[i + 1]) out.fromReport = argv[++i];
    else if (a === '--markdown' && argv[i + 1] && !argv[i + 1].startsWith('-'))
      out.markdown = argv[++i];
    else
      throw new Error(
        'usage: mutation-report [--base <ref>] [--files a.ts,b.ts] [--from-report <file>] [--markdown <file>]',
      );
  }
  return out;
}

/** Counts and survivors from a mutation report (the format of the mutation-testing-report-schema), of the files in `only` when it is given. */
export function summarise(report, only) {
  const counts = {
    killed: 0,
    timeout: 0,
    survived: 0,
    noCoverage: 0,
    compileError: 0,
    runtimeError: 0,
    ignored: 0,
    pending: 0,
    total: 0,
  };
  const survivors = [];
  const names = {
    Killed: 'killed',
    Timeout: 'timeout',
    Survived: 'survived',
    NoCoverage: 'noCoverage',
    CompileError: 'compileError',
    RuntimeError: 'runtimeError',
    Ignored: 'ignored',
    Pending: 'pending',
  };
  const wanted = Array.isArray(only) && only.length > 0 ? new Set(only) : undefined;
  for (const [file, result] of Object.entries(report?.files ?? {})) {
    if (wanted !== undefined && !wanted.has(file)) continue;
    for (const mutant of result?.mutants ?? []) {
      const key = names[mutant.status];
      if (key === undefined) continue;
      counts[key] += 1;
      counts.total += 1;
      if (mutant.status === 'Survived' || mutant.status === 'NoCoverage') {
        survivors.push({
          file,
          line: mutant.location?.start?.line ?? 0,
          column: mutant.location?.start?.column ?? 0,
          mutator: String(mutant.mutatorName ?? ''),
          replacement: String(mutant.replacement ?? ''),
          covered: mutant.status === 'Survived',
        });
      }
    }
  }
  survivors.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line || a.column - b.column);
  const detected = counts.killed + counts.timeout;
  const valid = detected + counts.survived + counts.noCoverage; // errors and ignored mutants are not counted for or against the tests
  return { counts, survivors, detected, valid };
}

/** A replacement on one line, cut short, with control characters turned into spaces. */
const oneLine = (text) => {
  const plain = Array.from(text, (ch) =>
    ch.codePointAt(0) < 32 || ch.codePointAt(0) === 127 ? ' ' : ch,
  )
    .join('')
    .replace(/\s+/g, ' ')
    .trim();
  return plain.length > MAX_REPLACEMENT ? `${plain.slice(0, MAX_REPLACEMENT)}…` : plain;
};

/** The lines to print: counts first, then the survivors by file and line, then the score as a count of the valid mutants (never alone). */
export function formatSummary({ counts, survivors, detected, valid }) {
  const lines = [
    `Mutants: ${counts.total} in total`,
    `  killed: ${counts.killed}`,
    `  timed out (counted as caught): ${counts.timeout}`,
    `  survived: ${counts.survived}`,
    `  no test covers them: ${counts.noCoverage}`,
    `  could not run (compile or runtime error): ${counts.compileError + counts.runtimeError}`,
    `  ignored: ${counts.ignored}`,
  ];
  if (survivors.length === 0) {
    lines.push('', 'No survivors: every mutant that could run was caught.');
  } else {
    lines.push('', `Survivors (${survivors.length}):`);
    let file = '';
    for (const s of survivors) {
      if (s.file !== file) {
        file = s.file;
        lines.push(`  ${file}`);
      }
      const how = s.covered ? 'survived' : 'no test covers it';
      lines.push(
        `    line ${s.line}, column ${s.column}: ${s.mutator} -> ${oneLine(s.replacement)} (${how})`,
      );
    }
  }
  lines.push('', `Caught ${detected} of ${valid} mutants that could run.`);
  return lines;
}

const MARKDOWN_FILES = 30;

/**
 * The summary as markdown for a CI step summary: the counts in a table, the files that were mutated, and the survivors by file with their lines (at most
 * 30 files). Counts only, never a percentage, and never the text a mutation put in the code. `summary` is the result of `summarise`; without one, nothing was mutated.
 */
export function formatMarkdown(summary, files) {
  const lines = ['### Mutation report (report only)', ''];
  if (summary === undefined) {
    lines.push('No changed source files under `src/`: nothing to mutate.');
    return `${lines.join('\n')}\n`;
  }
  const { counts, survivors, detected, valid } = summary;
  lines.push(
    '| Mutants | Killed | Timed out | Survived | Not covered | Could not run | Ignored |',
    '| --- | --- | --- | --- | --- | --- | --- |',
    `| ${String(counts.total)} | ${String(counts.killed)} | ${String(counts.timeout)} | ${String(counts.survived)} | ${String(counts.noCoverage)} | ${String(counts.compileError + counts.runtimeError)} | ${String(counts.ignored)} |`,
    '',
  );
  if (files.length > 0) lines.push(`Mutated: ${files.map((f) => `\`${f}\``).join(', ')}`, '');
  lines.push(`Caught ${String(detected)} of ${String(valid)} mutants that could run.`, '');
  if (survivors.length === 0) {
    lines.push('No survivors: every mutant that could run was caught.');
  } else {
    const byFile = new Map();
    for (const s of survivors) byFile.set(s.file, [...(byFile.get(s.file) ?? []), s.line]);
    lines.push(`Survivors (${String(survivors.length)}) by file and line:`, '');
    for (const [file, at] of [...byFile].slice(0, MARKDOWN_FILES)) {
      lines.push(`- \`${file}\`: ${String(at.length)} (lines ${[...new Set(at)].join(', ')})`);
    }
    if (byFile.size > MARKDOWN_FILES)
      lines.push('', `and ${String(byFile.size - MARKDOWN_FILES)} more files`);
  }
  return `${lines.join('\n')}\n`;
}

function defaultGit(args) {
  return new Promise((resolve, reject) => {
    execFile('git', args, { maxBuffer: 20_000_000 }, (error, stdout) =>
      error ? reject(new Error('git failed')) : resolve(stdout),
    );
  });
}

/** The files that differ from `base` (committed since the common ancestor, staged or not) as a list of paths. */
export async function changedFiles(base, git = defaultGit) {
  const committed = await git(['diff', '--name-only', '--diff-filter=d', `${base}...HEAD`]);
  const working = await git(['diff', '--name-only', '--diff-filter=d', 'HEAD']);
  return `${committed}\n${working}`.split('\n').filter(Boolean);
}

function defaultRunStryker(args, env) {
  return new Promise((resolve, reject) => {
    const child = execFile(
      join('node_modules', '.bin', 'stryker'),
      args,
      { env: { ...process.env, ...env }, maxBuffer: 50_000_000 },
      (error) => (error ? reject(new Error('the mutation tool failed')) : resolve()),
    );
    child.stdout?.pipe(process.stdout);
    child.stderr?.pipe(process.stderr);
  });
}

/**
 * One run. `git`, `runStryker(args, env)` and `readReport(path)` are injected so that tests need no tool and no repository. Returns the exit code:
 * 0 after a summary (also with survivors: this only reports), 1 when the tool failed or left no report.
 */
export async function run(
  options,
  {
    git = defaultGit,
    runStryker = defaultRunStryker,
    readReport = (p) => readFile(p, 'utf8'),
    cleanTemp = () => rm('.stryker-tmp', { recursive: true, force: true }),
    writeText = (path, text) => appendFile(path, text),
    log = console.log,
  } = {},
) {
  if (options.fromReport) {
    try {
      const summary = summarise(JSON.parse(await readReport(options.fromReport)));
      for (const line of formatSummary(summary)) log(line);
      if (options.markdown) await writeText(options.markdown, formatMarkdown(summary, []));
      return 0;
    } catch {
      log('mutation-report: could not read the report');
      return 1;
    }
  }
  const paths = options.files ?? (await changedFiles(options.base, git));
  const files = selectFiles(paths);
  if (files.length === 0) {
    log(
      `No changed source files under src/ (against ${options.files ? 'the list' : options.base}): nothing to mutate.`,
    );
    if (options.markdown) await writeText(options.markdown, formatMarkdown(undefined, []));
    return 0;
  }
  log(`Mutating ${files.length} file(s): ${files.join(', ')}`);
  try {
    await runStryker(['run', '--mutate', files.join(',')], { KIT_MUTATION_RUN: '1' });
  } catch {
    log('mutation-report: the mutation tool failed; see its output above');
    return 1;
  } finally {
    await cleanTemp().catch(() => undefined); // the tool leaves its copy of the project behind when a run fails
  }
  let report;
  try {
    report = JSON.parse(await readReport(REPORT_PATH));
  } catch {
    log(`mutation-report: the tool left no report at ${REPORT_PATH}`);
    return 1;
  }
  const summary = summarise(report, files);
  for (const line of formatSummary(summary)) log(line);
  if (options.markdown) await writeText(options.markdown, formatMarkdown(summary, files));
  return 0;
}

if (isMain(import.meta.url)) {
  let options;
  try {
    options = parseArgs(process.argv.slice(2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 2;
  }
  if (options) process.exitCode = await run(options);
}
