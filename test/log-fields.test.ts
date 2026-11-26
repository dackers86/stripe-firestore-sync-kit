import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const root = resolve(import.meta.dirname, '..');
const read = (path: string): string => readFileSync(resolve(root, path), 'utf8');

// The fields that a log line of these modules may carry. The operations page lists the Stripe identifiers among them.
const ALLOWED = new Set([
  'code',
  'eventId',
  'type',
  'reason',
  'errorClass',
  'errorCode',
  'apiVersion',
  'expectedApiVersion',
  'subscriptionId',
  'unlinkedCount',
]);
const FILES = [
  'src/webhook/handler.ts',
  'src/webhook/worker.ts',
  'src/webhook/queued.ts',
  'src/subscriptions/sync.ts',
];

/** The text of each `log({ ... })` call of a module, read to its matching closing brace, so no field after an inner brace is missed. */
function logCalls(source: string): string[] {
  const calls: string[] = [];
  let at = source.indexOf('log({');
  while (at !== -1) {
    let depth = 0;
    let end = at + 'log'.length;
    for (let i = end; i < source.length; i += 1) {
      const ch = source[i];
      if (ch === '{') depth += 1;
      else if (ch === '}') {
        depth -= 1;
        if (depth === 0) {
          end = i + 1;
          break;
        }
      }
    }
    calls.push(source.slice(at, end));
    at = source.indexOf('log({', end);
  }
  return calls;
}

/** The object keys written inside each log call of a module, including those inside a spread or a ternary. */
function logKeys(source: string): string[] {
  return logCalls(source).flatMap((call) =>
    [...call.matchAll(/([A-Za-z_]+)\s*:/g)].map((k) => k[1] ?? ''),
  );
}

describe('the fields of the log lines', () => {
  for (const file of FILES) {
    it(`${file} logs only the fields that the operations page lists`, () => {
      const keys = logKeys(read(file));
      expect(keys.length).toBeGreaterThan(0);
      expect(keys.filter((k) => !ALLOWED.has(k))).toEqual([]);
    });
  }

  it('the operations page lists the identifiers the log lines carry', () => {
    const ops = read('docs/operations.md');
    expect(ops).toContain('## Logs');
    expect(ops).toContain('the event id and the event type');
    expect(ops).toContain('the subscription id');
    expect(ops).toMatch(
      /No key, secret, signature, request body, email, name or card data is logged/,
    );
  });

  it('the handler comment no longer says that it logs fixed codes only', () => {
    expect(read('src/webhook/handler.ts')).not.toContain('Logs fixed codes only.');
  });
});
