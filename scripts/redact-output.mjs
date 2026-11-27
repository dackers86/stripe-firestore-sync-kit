// Takes secrets out of the output of a test run (standard library only): API keys of both modes in full or in the masked form Stripe's errors
// print, signing secrets, ephemeral keys, client secrets, webhook signatures and lines that hold an event body. The output is changed line by
// line, so a value split between two writes is still found.
import { spawn } from 'node:child_process';
import { StringDecoder } from 'node:string_decoder';

const EVENT_BODY = /["']?object["']?\s*:\s*["']event["']/;
const RULES = [
  [/\b(?:sk|rk|pk|ek)_(?:test|live)_[A-Za-z0-9*]+/g, '[removed]'],
  [/\*{4,}[A-Za-z0-9]*/g, '[removed]'],
  [/\bwhsec_[A-Za-z0-9_+/=-]+/g, '[removed]'],
  [/(_secret_)[A-Za-z0-9]+/g, '$1[removed]'],
  [/\bv[01]=[0-9a-f]{16,}/g, '[removed]'],
];

/** One line without secrets. `secrets` are exact values to remove, whole or by their last four characters after dots or asterisks. */
export function redact(line, secrets = []) {
  if (EVENT_BODY.test(line)) return '[removed: event body]';
  const given = secrets.filter((s) => typeof s === 'string' && s.length >= 8);
  let out = line;
  for (const secret of given) out = out.split(secret).join('[removed]');
  // the patterns come first, so that a masked key goes whole, with its prefix
  for (const [pattern, replacement] of RULES) out = out.replace(pattern, replacement);
  for (const secret of given) {
    const end = secret.slice(-4).replace(/[^A-Za-z0-9]/g, '\\$&');
    out = out.replace(new RegExp(`(?:\\.{3}|…|\\*)+${end}`, 'g'), '[removed]');
  }
  return out;
}

/** Collects text into whole lines and writes each redacted; `end` writes what is left. */
function lines(write, secrets) {
  const decoder = new StringDecoder('utf8');
  let rest = '';
  return {
    push(chunk) {
      const parts = (rest + decoder.write(chunk)).split('\n');
      rest = parts.pop();
      for (const part of parts) write(`${redact(part, secrets)}\n`);
    },
    end() {
      rest += decoder.end();
      if (rest !== '') write(redact(rest, secrets));
      rest = '';
    },
  };
}

/** Runs the command with both output streams redacted; resolves its exit code, or 1 when it could not run or was stopped by a signal. */
export function runRedacted(command, args, options, { secrets = [], out, err } = {}) {
  const streams = [
    lines(out ?? ((text) => process.stdout.write(text)), secrets),
    lines(err ?? ((text) => process.stderr.write(text)), secrets),
  ];
  return new Promise((resolve) => {
    const child = spawn(command, args, { ...options, stdio: ['inherit', 'pipe', 'pipe'] });
    child.stdout?.on('data', (chunk) => streams[0].push(chunk));
    child.stderr?.on('data', (chunk) => streams[1].push(chunk));
    child.on('error', () => resolve(1));
    child.on('close', (code) => {
      for (const stream of streams) stream.end();
      resolve(code ?? 1);
    });
  });
}
