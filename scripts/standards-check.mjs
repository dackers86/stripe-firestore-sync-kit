#!/usr/bin/env node
// standards-check: deterministic checks for the engineering standards (standard library only, no network, no model, writes nothing).
//   node scripts/standards-check.mjs commit  "<message>" | @file     semantic commit message
//   node scripts/standards-check.mjs branch  <name> [--usernames a,b]   branch name rule (main exempt)
//   node scripts/standards-check.mjs pr      <file> [--require-ticked]  pull request body: three parts, criteria are checkboxes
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

export function checkBranch(name, usernames = []) {
  const out = [];
  if (name === 'main') return out; // main is exempt
  const m = /^([a-z0-9]+(?:-[a-z0-9]+)*)\/([a-z0-9]+(?:-[a-z0-9]+)*)$/.exec(name);
  if (!m) {
    out.push(
      v(
        'branch-format',
        'use username/short-name or feature-name/short-description: lower case, dashes, one slash',
      ),
    );
    return out;
  }
  for (const [label, part] of [
    ['first part', m[1]],
    ['second part', m[2]],
  ])
    if (part.split('-').length > 3)
      out.push(
        v(
          'branch-length',
          `${label} has ${part.split('-').length} words (at most three, joined by dashes)`,
        ),
      );
  if (name.length > 50) out.push(v('branch-length', 'branch name is longer than 50 characters'));
  if (
    usernames.length &&
    !usernames.includes(m[1]) &&
    /^(?:fix|feat|docs|chore|test|ci|refactor)$/.test(m[1])
  )
    out.push(v('branch-kind', 'a commit type is not a feature name or a username'));
  return out;
}

const stripComments = (s) => s.replace(/<!--[\s\S]*?-->/g, '');
export function checkPr(body, { requireTicked = false } = {}) {
  const out = [];
  const text = String(body).replace(/\r/g, '');
  const heads = [...text.matchAll(/^##\s+(.+?)\s*$/gm)].map((m) => ({
    title: m[1].trim().toLowerCase(),
    at: m.index,
    end: m.index + m[0].length,
  }));
  const need = ['description', 'acceptance criteria', 'testing'];
  const order = need.map((n) => heads.findIndex((h) => h.title === n));
  need.forEach((n, i) => {
    if (order[i] < 0)
      out.push(
        v(
          'pr-section-missing',
          `missing the "## ${n === 'acceptance criteria' ? 'Acceptance criteria' : n.charAt(0).toUpperCase() + n.slice(1)}" section`,
        ),
      );
  });
  if (order.every((i) => i >= 0) && !(order[0] < order[1] && order[1] < order[2]))
    out.push(
      v(
        'pr-section-order',
        'sections must be Description, Acceptance criteria, Testing in that order',
      ),
    );
  const sect = (n) => {
    const i = heads.findIndex((h) => h.title === n);
    if (i < 0) return null;
    const next = heads.find((h, j) => j > i);
    return stripComments(text.slice(heads[i].end, next ? next.at : undefined)).trim();
  };
  const desc = sect('description');
  if (desc !== null && desc.length < 15)
    out.push(
      v(
        'pr-description-empty',
        'the Description section is empty or too short to say what and why',
      ),
    );
  const ac = sect('acceptance criteria');
  if (ac !== null) {
    const items = ac.split('\n').filter((l) => /^\s*(?:[-*+]|\d+[.)])\s+/.test(l));
    const boxes = items.filter((l) => /^\s*[-*+]\s+\[[ xX]\]\s+\S/.test(l));
    if (!items.length) out.push(v('pr-criteria-empty', 'Acceptance criteria has no list items'));
    else if (boxes.length !== items.length)
      out.push(
        v(
          'pr-criteria-not-checkboxes',
          `${items.length - boxes.length} criteria item(s) are not checkboxes ("- [ ] ...")`,
        ),
      );
    if (boxes.length && boxes.length < 2)
      out.push(v('pr-criteria-few', 'list at least two checkable criteria'));
    if (requireTicked && boxes.some((l) => /\[ \]/.test(l)))
      out.push(v('pr-criteria-unticked', 'an acceptance criterion is not ticked'));
  }
  return out;
}

function main(argv) {
  const [cmd, ...rest] = argv;
  const opt = (n) => {
    const i = rest.indexOf(n);
    return i >= 0 ? rest[i + 1] : null;
  };
  const pos = rest.filter((x, i) => !x.startsWith('--') && !['--usernames'].includes(rest[i - 1]));
  let res;
  try {
    if (cmd === 'commit')
      res = checkCommit(
        pos[0]?.startsWith('@') ? readFileSync(pos[0].slice(1), 'utf8') : (pos[0] ?? ''),
      );
    else if (cmd === 'branch')
      res = checkBranch(pos[0] ?? '', (opt('--usernames') ?? '').split(',').filter(Boolean));
    else if (cmd === 'pr')
      res = checkPr(readFileSync(pos[0], 'utf8'), {
        requireTicked: rest.includes('--require-ticked'),
      });
    else {
      console.error('usage: standards-check <commit|branch|pr> ...');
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
