// Runs the mutation testing tool (Stryker) on the source files a change touches and prints a plain summary. It is a development tool and needs
// Node 22 or later; the package itself keeps supporting Node 20 or later. It only reports: surviving mutants do not fail the command.
//
// Usage: node scripts/mutation-report.mjs [--base <ref>] [--files a.ts,b.ts] [--from-report <file>]
//   --base <ref>         changed files are those that differ from this ref (default origin/main), plus uncommitted changes
//   --files <list>       mutate exactly these files, comma separated (they must be under src/)
//   --from-report <file> print the summary of an existing report and run nothing
// The summary gives counts of killed, survived and not covered mutants, and each surviving mutant by file and line.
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
    else
      throw new Error(
        'usage: mutation-report [--base <ref>] [--files a.ts,b.ts] [--from-report <file>]',
      );
  }
  return out;
}

/** Counts and survivors from a mutation report (the format of the mutation-testing-report-schema). */
export function summarise(report) {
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
  for (const [file, result] of Object.entries(report?.files ?? {})) {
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
