// The output of the integration tests: names, results and places, never a value. A failing assertion, an error of Stripe or a console line can
// print a whole event or a secret, so only an error's name, its plain code, its place and the message of this harness's own errors are written.
import { appendFileSync } from 'node:fs';
import type { Reporter, SerializedError, TestModule } from 'vitest/node';

/** Where the main process keeps the path of the report, once it is taken out of the environment the test files get. */
const REPORT = Symbol.for('kit.integration.report');
const kept = globalThis as { [REPORT]?: string };

/** The report file of the command, if this process was given one. Taken once, so that no test worker inherits it. */
function reportFile(): string | undefined {
  const given = process.env['KIT_IT_REPORT'];
  if (given !== undefined && given !== '') {
    kept[REPORT] = given;
    Reflect.deleteProperty(process.env, 'KIT_IT_REPORT');
  }
  return kept[REPORT];
}

/** Writes one line of the main process: into the report of the command, which prints nothing else of the run. */
export function say(line: string): void {
  const report = reportFile();
  if (report === undefined) process.stdout.write(`${line}\n`);
  else appendFileSync(report, `${line}\n`);
}

/** The messages the harness itself throws: fixed words around names of what was waited for or cleaned up. */
const OWN =
  /^(?:timed out waiting for [A-Za-z0-9 ,'-]{1,120}|cleanup failed for: [A-Za-z0-9 ,'-]{1,200}|stripe (?:listen|trigger) [A-Za-z0-9 ._-]{1,80}failed|left without the run tag [A-Za-z0-9_]{1,200}|no signing secret|the Stripe CLI (?:did not become ready|stopped)|failure forced [A-Za-z0-9 ,'-]{1,120})$/;
const TOKEN = /^[A-Za-z][A-Za-z0-9_]{0,60}$/;

/** One line for an error, from its name, code, place and, only for the harness's own errors, message. */
export function describeError(error: unknown): string {
  const e = (error ?? {}) as {
    name?: unknown;
    code?: unknown;
    message?: unknown;
    stacks?: readonly { file?: unknown; line?: unknown }[];
  };
  const word = (value: unknown) =>
    typeof value === 'string' && TOKEN.test(value) ? value : undefined;
  const place = e.stacks?.find((s) => typeof s.file === 'string' && s.file.includes('/test/'));
  return [
    word(e.name) ?? 'Error',
    ...(word(e.code) === undefined ? [] : [`(${word(e.code) ?? ''})`]),
    typeof e.message === 'string' && OWN.test(e.message) ? e.message : '[message not shown]',
    ...(place === undefined
      ? []
      : [`at ${String(place.file).replace(/^.*\/test\//, 'test/')}:${String(place.line)}`]),
  ].join(' ');
}

const counted = (counts: Record<string, number>): string => {
  const total = Object.values(counts).reduce((a, b) => a + b, 0);
  const parts = ['failed', 'passed', 'skipped']
    .filter((state) => (counts[state] ?? 0) > 0)
    .map((state) => `${String(counts[state])} ${state}`);
  return `${parts.join(' | ')} (${String(total)})`;
};

export default class QuietReporter implements Reporter {
  private readonly write: (line: string) => void;

  /** Vitest makes the reporter with its options, which are not used; a test gives a function that takes the lines. */
  constructor(sink?: unknown) {
    reportFile(); // before any test worker starts
    this.write = typeof sink === 'function' ? (sink as (line: string) => void) : say;
  }

  onTestModuleEnd(module: TestModule): void {
    const file = module.relativeModuleId;
    for (const test of module.children.allTests()) {
      const result = test.result();
      const mark = result.state === 'passed' ? '✓' : result.state === 'failed' ? '×' : '↓';
      this.write(`${mark} ${file} > ${test.fullName}`);
      for (const error of result.errors ?? []) this.write(`    ${describeError(error)}`);
    }
    const outside = [module, ...module.children.allSuites()].flatMap((part) => [...part.errors()]);
    for (const error of outside) this.write(`× ${file}: ${describeError(error)}`);
  }

  onTestRunEnd(
    modules: ReadonlyArray<TestModule>,
    unhandled: ReadonlyArray<SerializedError>,
  ): void {
    for (const error of unhandled) this.write(`× unhandled: ${describeError(error)}`);
    const files: Record<string, number> = {};
    const tests: Record<string, number> = {};
    for (const module of modules) {
      const state = module.state() === 'failed' ? 'failed' : module.state();
      files[state] = (files[state] ?? 0) + 1;
      for (const test of module.children.allTests()) {
        const outcome = test.result().state;
        tests[outcome] = (tests[outcome] ?? 0) + 1;
      }
    }
    this.write(` Test Files  ${counted(files)}`);
    this.write(`      Tests  ${counted(tests)}`);
  }
}
