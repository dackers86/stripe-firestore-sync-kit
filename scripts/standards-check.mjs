#!/usr/bin/env node
// standards-check: deterministic checks for the engineering standards (standard library only, no network, no model, writes nothing).
//   node scripts/standards-check.mjs commit  "<message>" | @file     semantic commit message
// Exit 0 = no violations, 1 = violations, 2 = usage error. Output never prints a matched secret, only the rule id.
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

export const COMMIT_TYPES = [
  'feat',
  'fix',
  'docs',
  'refactor',
  'test',
  'ci',
  'chore',
  'style',
  'perf',
  'build',
  'revert',
];
const SUBJECT = new RegExp(
  `^(${COMMIT_TYPES.join('|')})(\\(([a-z0-9]+(?:[-/][a-z0-9]+)*)\\))?(!)?: (\\S.*)$`,
);
const NOT_IMPERATIVE_OK = new Set([
  'embed',
  'need',
  'speed',
  'feed',
  'seed',
  'proceed',
  'exceed',
  'succeed',
  'bed',
  'shed',
  'bleed',
  'breed',
  'spread',
  'thread',
  'read',
  'add',
  'build',
  'bring',
]);
const THIRD_PERSON_OK = new Set([
  'access',
  'address',
  'process',
  'pass',
  'class',
  'status',
  'canvas',
  'alias',
  'focus',
  'bonus',
  'nexus',
  'redis',
  'dismiss',
  'miss',
  'press',
  'express',
  'compress',
  'assess',
  'bypass',
  'cross',
  'discuss',
  'stress',
  'less',
  'mess',
  'witness',
]);

const v = (rule, message) => ({ rule, message });

export function checkCommit(message) {
  const out = [];
  const lines = String(message).replace(/\r/g, '').split('\n');
  const subject = lines[0] ?? '';
  const m = SUBJECT.exec(subject);
  if (!m)
    out.push(
      v(
        'commit-format',
        'subject must be type(optional scope): summary, with type one of ' +
          COMMIT_TYPES.join(', '),
      ),
    );
  if (subject.length > 72)
    out.push(v('commit-length', `subject is ${subject.length} characters (limit 72)`));
  if (m) {
    const summary = m[5];
    const first = summary
      .split(/\s+/)[0]
      .toLowerCase()
      .replace(/[^a-z]/g, '');
    if (/[A-Z]/.test(summary[0]))
      out.push(v('commit-case', 'summary starts with a capital letter; use lower case'));
    if (summary.endsWith('.')) out.push(v('commit-period', 'summary ends with a full stop'));
    if (/(?:ed|ing)$/.test(first) && !NOT_IMPERATIVE_OK.has(first))
      out.push(
        v(
          'commit-imperative',
          `summary starts with "${first}": use the imperative (add, fix, remove)`,
        ),
      );
    if (/s$/.test(first) && !/ss$/.test(first) && !THIRD_PERSON_OK.has(first) && first.length > 3)
      out.push(
        v(
          'commit-imperative',
          `summary starts with "${first}": use the imperative (add, not adds)`,
        ),
      );
  }
  if (lines.length > 1 && lines[1].trim() !== '')
    out.push(v('commit-blank-line', 'leave a blank line between the subject and the body'));
  return out;
}

function main(argv) {
  const [cmd, ...rest] = argv;
  const pos = rest.filter((x) => !x.startsWith('--'));
  let res;
  try {
    if (cmd === 'commit')
      res = checkCommit(
        pos[0]?.startsWith('@') ? readFileSync(pos[0].slice(1), 'utf8') : (pos[0] ?? ''),
      );
    else {
      console.error('usage: standards-check <commit> ...');
      return 2;
    }
  } catch (e) {
    console.error('error: ' + e.message);
    return 2;
  }
  for (const r of res) console.log(`${cmd}: [${r.rule}] ${r.message}`);
  console.log(`${cmd}: ${res.length} violation(s)`);
  return res.length ? 1 : 0;
}
if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href)
  process.exit(main(process.argv.slice(2)));
