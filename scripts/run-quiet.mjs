// Runs a test command that prints nothing of its own (standard library only). Both output streams of the child are discarded: a test can write
// any part of an event or a secret there, which no filter can be sure to know. What is printed is the report file alone, which only the
// integration reporter writes, passed through the removal of secrets as a second check.
import { spawn } from 'node:child_process';
import {
  closeSync,
  existsSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { clearInterval, setInterval } from 'node:timers';
import { redactedLines } from './redact-output.mjs';

/** Resolves the exit code of the command, or 1 when it could not run or was stopped. `KIT_IT_REPORT` in its environment names the report. */
export function runQuiet(
  command,
  args,
  options,
  { secrets = [], out, pollMs = 500, onSpawn } = {},
) {
  const write = out ?? ((text) => process.stdout.write(text));
  const folder = mkdtempSync(join(tmpdir(), 'kit-report-'));
  const report = join(folder, 'report.txt');
  writeFileSync(report, '');
  const lines = redactedLines(write, secrets);
  let read = 0;
  const follow = () => {
    const size = statSync(report).size;
    if (size <= read) return;
    const chunk = Buffer.alloc(size - read);
    const file = openSync(report, 'r');
    try {
      read += readSync(file, chunk, 0, chunk.length, read);
    } finally {
      closeSync(file);
    }
    lines.push(chunk);
  };
  return new Promise((resolve) => {
    const child = spawn(command, args, {
      ...options,
      env: { ...(options.env ?? process.env), KIT_IT_REPORT: report },
      stdio: 'ignore',
    });
    if (child.pid !== undefined) onSpawn?.(child.pid);
    const timer = setInterval(follow, pollMs);
    let done = false;
    const end = (code) => {
      if (done) return;
      done = true;
      clearInterval(timer);
      follow();
      lines.end();
      if (read === 0) {
        write(
          `test:integration: the tests ended without a report (exit code ${String(code)}); their own output is not shown.\n`,
        );
      }
      rmSync(folder, { recursive: true, force: true });
      resolve(code);
    };
    child.on('error', () => end(1));
    child.on('close', (code) => end(code ?? 1));
  });
}

/** Runs `cleanup` once and ends the process when it is asked to stop, so that a stopped run does not leave the emulators' logs behind. */
export function onStop(cleanup, target = process) {
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
    target.once(signal, () => {
      cleanup();
      target.exit(1);
    });
  }
}

/** Removes the debug logs the emulators wrote into the folder since `sinceMs`; they can hold what was sent to them. Returns their names. */
export function removeDebugLogs(folder, sinceMs) {
  if (!existsSync(folder)) return [];
  return readdirSync(folder)
    .filter((name) =>
      /^(?:firebase|firestore|ui|pubsub|database|auth)-debug(?:\.\d+)?\.log$/.test(name),
    )
    .filter((name) => statSync(join(folder, name)).mtimeMs >= sinceMs)
    .map((name) => {
      rmSync(join(folder, name), { force: true });
      return name;
    });
}
