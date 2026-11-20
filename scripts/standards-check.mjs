#!/usr/bin/env node
// standards-check: deterministic checks for the engineering standards (standard library only, no network, no model, writes nothing).
//   node scripts/standards-check.mjs commit  "<message>" | @file     semantic commit message
//   node scripts/standards-check.mjs branch  <name> [--usernames a,b]   branch name rule (main exempt)
//   node scripts/standards-check.mjs pr      <file> [--require-ticked]  pull request body: three parts, criteria are checkboxes
//   node scripts/standards-check.mjs terms   <file...> [--terms FILE] [--hash-terms FILE]   internal notes that must not appear on GitHub
//   node scripts/standards-check.mjs secrets <file...>                  high-signal secret patterns (same list as scan-secrets.mjs)
//   node scripts/standards-check.mjs repo    <dir>                      the files every repository has
//   node scripts/standards-check.mjs commits <git range> [--max-files N] [--max-lines N]   every commit in a range: message, atomic size, tests with code, no wip or fixup
//   node scripts/standards-check.mjs squash  <title-file> <body-file>   the squash merge title and body
// Exit 0 = no violations, 1 = violations, 2 = usage error. Output never prints a matched secret, only the rule id.
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { withoutGitEnv } from './git-env.mjs';
import { isMain } from './is-main.mjs';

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

// Generic internal-note patterns. Specific names (people, agents, teams, employers) are NOT in this file: pass them with --terms or as hashes with --hash-terms.
export const INTERNAL_PATTERNS = [
  { id: 'slice-or-sprint-label', re: /\b(?:slice|sprint|iteration|milestone)\s*#?\d+[a-z]?\b/i },
  {
    id: 'review-chatter',
    re: /\b(?:cleared|approved|signed[- ]off|reviewed)\s+by\b|\bsign-?off from\b|\bper (?:the )?(?:review|approval)\b|\bsee (?:the )?review comment\b|\bas agreed with\b/i,
  },
  {
    id: 'internal-path',
    re: /(?:\/Users\/[^\s/]+\/|\/home\/[^\s/]+\/|[A-Za-z]:\\Users\\|~\/)/i,
  },
  {
    id: 'tool-or-model-name',
    re: /\b(?:claude|anthropic|chatgpt|gpt-?\d|openai|gemini|copilot|llm|ai[- ]generated|generated (?:with|by))\b/i,
  },
  { id: 'bot-attribution', re: /co-authored-by\s*:/i },
];
export const SECRET_PATTERNS = [
  { id: 'stripe-key', re: /\b(?:sk|rk|pk)_(?:live|test)_[A-Za-z0-9]{10,}/ },
  { id: 'stripe-webhook-secret', re: /\bwhsec_[A-Za-z0-9]{10,}/ },
  { id: 'private-key-block', re: /-----BEGIN (?:[A-Z]+ )*PRIVATE KEY-----/ },
  { id: 'aws-access-key', re: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/ },
  { id: 'google-api-key', re: /\bAIza[0-9A-Za-z_-]{35}\b/ },
  { id: 'github-token', re: /\bgh[pousr]_[A-Za-z0-9]{20,}/ },
  { id: 'generic-bearer', re: /\bBearer\s+[A-Za-z0-9._-]{30,}/ },
];
export const REQUIRED_FILES = [
  ['README', ['README.md', 'README']],
  ['CONTRIBUTING', ['CONTRIBUTING.md', '.github/CONTRIBUTING.md']],
  ['issue template', ['.github/ISSUE_TEMPLATE']],
  ['LICENSE', ['LICENSE', 'LICENSE.md', 'LICENSE.txt']],
  ['code of conduct', ['CODE_OF_CONDUCT.md', '.github/CODE_OF_CONDUCT.md']],
  ['security policy', ['SECURITY.md', '.github/SECURITY.md']],
  [
    'PR template',
    [
      '.github/pull_request_template.md',
      '.github/PULL_REQUEST_TEMPLATE.md',
      'pull_request_template.md',
    ],
  ],
  ['AGENTS.md', ['AGENTS.md']],
  ['code owners', ['CODEOWNERS', '.github/CODEOWNERS', 'docs/CODEOWNERS']],
  [
    'dependency updates',
    ['.github/dependabot.yml', '.github/dependabot.yaml', 'renovate.json', '.github/renovate.json'],
  ],
  [
    'lint and format config',
    [
      'eslint.config.js',
      'eslint.config.mjs',
      '.eslintrc.json',
      '.eslintrc.cjs',
      '.prettierrc',
      '.prettierrc.json',
      '.editorconfig',
      '.markdownlint.json',
      '.markdownlint.yaml',
      '.markdownlint-cli2.yaml',
      'ruff.toml',
      'pyproject.toml',
    ],
  ],
  ['changelog', ['CHANGELOG.md']],
  ['.env.example', ['.env.example']],
];

const v = (rule, message) => ({ rule, message });
const sha = (s) => createHash('sha256').update(s).digest('hex');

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
  for (const p of INTERNAL_PATTERNS)
    if (p.re.test(message))
      out.push(v(p.id, 'internal note, tool or model name, or attribution in a commit message'));
  for (const p of SECRET_PATTERNS)
    if (p.re.test(message)) out.push(v('secret:' + p.id, 'secret pattern in a commit message'));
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
  const tg = sect('testing');
  if (tg !== null) out.push(...checkTesting(tg));
  for (const p of INTERNAL_PATTERNS)
    if (p.re.test(text))
      out.push(v(p.id, 'internal note, tool or model name, or attribution in a pull request'));
  for (const p of SECRET_PATTERNS)
    if (p.re.test(text)) out.push(v('secret:' + p.id, 'secret pattern in a pull request'));
  return out;
}

// The Testing section holds only notes a reviewer can use: how to run it, what was checked in plain words, what was NOT tested, and an image or capture only where it helps.
// No process jargon (head hashes, floors, scan or script names, mutation counts, coverage numbers).
export const TESTING_JARGON = [
  {
    id: 'head-hash',
    re: /\b(?:head|commit|sha)\s*[:=]?\s*[0-9a-f]{7,40}\b|\b(?=[0-9a-f]*\d)(?=[0-9a-f]*[a-f])[0-9a-f]{9,40}\b/i,
  },
  { id: 'floor', re: /\bfloors?\b/i },
  {
    id: 'gate-or-scan-name',
    re: /\b(?:okf:check|scan:[a-z-]+|gate|scans?)\b/i,
  },
  {
    id: 'mutation-or-deliberate-break',
    re: /\bmutation|deliberate(?:ly)? break|breaks? (?:were|was) (?:each )?caught\b/i,
  },
  {
    id: 'coverage-number',
    re: /\bcoverage\b[^.\n]{0,30}\d|\d+(?:\.\d+)?\s*(?:%|percent)[^.\n]{0,20}coverage/i,
  },
  {
    id: 'test-count-summary',
    re: /\b\d{2,}\s+tests?\b[^.\n]{0,40}\b(?:passed|passing)\b|\btest output summary\b/i,
  },
];
export function checkTesting(text) {
  const out = [];
  const s = stripComments(String(text)).trim();
  if (s.length < 8) return [v('pr-testing-empty', 'the Testing section is empty')];
  if (/^not applicable\b[:,.\s-]*(.*)$/i.test(s)) {
    const reason = s.replace(/^not applicable[:,.\s-]*/i, '');
    if (reason.length < 10)
      out.push(
        v(
          'pr-testing-reason',
          'write "not applicable" with a reason, for example "not applicable: documentation only change"',
        ),
      );
    return out;
  }
  if (s.length > 900)
    out.push(
      v(
        'pr-testing-too-long',
        'keep Testing short: the commands, 3 to 6 plain behaviours, and what was not tested',
      ),
    );
  if (!(
    /\b(?:npm|npx|node|pnpm|yarn|pytest|vitest|jest|tsc|python3?|pip|make|go test|cargo test|git|curl)\b/i.test(
      s,
    ) || /\bruns?\b[^.\n]{0,20}`[^`\n]{3,}`/i.test(s)
  ))
    out.push(v('pr-testing-no-command', 'say how to run it: give the exact command'));
  const bullets = s.split('\n').filter((l) => /^\s*[-*+]\s+\S/.test(l)).length;
  const checkedLine = /\bchecked\b[:\s]+([^\n]+)/i.exec(s);
  const items = Math.max(
    bullets,
    checkedLine ? checkedLine[1].split(/;|\.\s/).filter((x) => x.trim().length > 6).length : 0,
  );
  if (items < 3)
    out.push(
      v(
        'pr-testing-few-checks',
        'list at least three behaviours that were checked, in plain words',
      ),
    );
  if (items > 8)
    out.push(
      v('pr-testing-too-many-checks', 'keep it to the behaviours a reviewer needs (3 to 6)'),
    );
  if (!/\bnot (?:tested|run|checked|exercised)\b|\bnothing (?:was )?left untested\b/i.test(s))
    out.push(
      v(
        'pr-testing-no-untested-line',
        'state what was not tested, as a fact, for example "Not tested against the real service."',
      ),
    );
  for (const j of TESTING_JARGON)
    if (j.re.test(s))
      out.push(v('pr-testing-jargon:' + j.id, 'process jargon or a number a reviewer cannot use'));
  return out;
}

export function checkTerms(text, { terms = [], hashTerms = new Set() } = {}) {
  const out = [];
  const lines = String(text).split('\n');
  lines.forEach((line, i) => {
    for (const p of INTERNAL_PATTERNS)
      if (p.re.test(line)) out.push({ ...v(p.id, 'internal note'), line: i + 1 });
    for (const t of terms)
      if (
        t &&
        new RegExp('(?<![\\w])' + t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(?![\\w])', 'i').test(
          line,
        )
      )
        out.push({ ...v('private-term', 'a term from the private list'), line: i + 1 });
    if (hashTerms.size) {
      const w = line.toLowerCase().match(/[a-z0-9][a-z0-9'-]*/g) ?? [];
      for (let n = 1; n <= 3; n++)
        for (let k = 0; k + n <= w.length; k++)
          if (hashTerms.has(sha(w.slice(k, k + n).join(' '))))
            out.push({ ...v('hashed-term', 'a term from the hashed list'), line: i + 1 });
    }
  });
  return out;
}
export function checkSecrets(text) {
  const out = [];
  String(text)
    .split('\n')
    .forEach((l, i) => {
      for (const p of SECRET_PATTERNS)
        if (p.re.test(l)) out.push({ ...v('secret:' + p.id, 'secret pattern'), line: i + 1 });
    });
  return out;
}
export function checkRepo(dir) {
  const out = [];
  for (const [label, paths] of REQUIRED_FILES) {
    const ok = paths.some((p) => {
      const f = join(dir, p);
      if (!existsSync(f)) return false;
      return statSync(f).isDirectory() ? readdirSync(f).length > 0 : true;
    });
    if (!ok) out.push(v('repo-missing-file', `missing: ${label} (${paths[0]})`));
  }
  return out;
}

// ---- small atomic commits, squash merges (heuristics: file and line counts cannot prove "one logical change", they catch the common failures) ----
export const WIP =
  /^(?:(?:wip|tmp|temp|todo|oops|asdf|checkpoint|save|fix up|more changes|updates?|changes?|misc)\b|(?:fixup|squash|amend)!)|\bwip\b/i;
const isTest = (p) =>
  /(?:^|\/)(?:tests?|__tests__|spec)\//i.test(p) || /\.(?:test|spec)\.[a-z]+$/i.test(p);
const isDocs = (p) =>
  /\.(?:md|mdx|txt|rst)$/i.test(p) || /(?:^|\/)docs?\//i.test(p) || /^okf\//.test(p);
const isCi = (p) =>
  /^\.github\//.test(p) ||
  /(?:^|\/)(?:Dockerfile|Makefile)$/.test(p) ||
  (/\.ya?ml$/.test(p) && /ci|workflow|pipeline/i.test(p));
const isConfig = (p) =>
  /(?:^|\/)(?:package(?:-lock)?\.json|tsconfig[^/]*\.json|\.[a-z]*rc[^/]*|[^/]*\.config\.[a-z]+|\.editorconfig|\.gitignore|dependabot\.ya?ml)$/i.test(
    p,
  );
export const fileKind = (p) =>
  isTest(p) ? 'test' : isDocs(p) ? 'docs' : isCi(p) ? 'ci' : isConfig(p) ? 'config' : 'code';
export function checkAtomic(commit, { maxFiles = 12, maxLines = 400 } = {}) {
  const out = [];
  const subject = String(commit.message).split('\n')[0];
  const m = SUBJECT.exec(subject);
  const type = m ? m[1] : null;
  const files = commit.files ?? [];
  if (WIP.test(subject))
    out.push(v('commit-wip', 'a wip, fixup or placeholder commit does not belong in the history'));
  if (
    /;|\s\+\s|\s&\s/.test(m ? m[5] : subject) ||
    (m && SUBJECT.test(m[5].split(/\s(?:and|then)\s/)[1] ?? ''))
  )
    out.push(
      v(
        'commit-multiple-changes',
        'the subject describes more than one change; make one commit per logical change',
      ),
    );
  const kinds = new Set(files.map((f) => fileKind(f.path)));
  const lines = files.reduce((n, f) => n + (f.added ?? 0) + (f.deleted ?? 0), 0);
  if (files.length > maxFiles)
    out.push(
      v('commit-too-many-files', `${files.length} files changed (cap ${maxFiles}); split it`),
    );
  if (lines > maxLines)
    out.push(v('commit-too-many-lines', `${lines} lines changed (cap ${maxLines}); split it`));
  if (type === 'docs' && files.some((f) => ['code', 'test', 'ci'].includes(fileKind(f.path))))
    out.push(v('commit-type-mismatch', 'a docs commit changes code, tests or CI'));
  if (type === 'test' && files.some((f) => fileKind(f.path) !== 'test'))
    out.push(v('commit-type-mismatch', 'a test commit changes files that are not tests'));
  if (type === 'ci' && files.some((f) => ['code', 'test'].includes(fileKind(f.path))))
    out.push(v('commit-type-mismatch', 'a ci commit changes code or tests'));
  if (
    (type === 'feat' || type === 'fix') &&
    files.some((f) => fileKind(f.path) === 'code') &&
    !files.some((f) => fileKind(f.path) === 'test')
  )
    out.push(v('commit-tests-with-code', 'code changed without a test change in the same commit'));
  if (kinds.has('ci') && kinds.has('code') && type && type !== 'ci' && type !== 'build')
    out.push(v('commit-mixed-concerns', 'CI files and code changed together'));
  return out;
}
export function checkSquash(title, body) {
  const out = [];
  const t = String(title).trim();
  const stripped = t.replace(/\s\(#\d+\)$/, '');
  const m = SUBJECT.exec(stripped);
  if (!m)
    out.push(
      v(
        'squash-title-format',
        'the squash title must be a conventional commit subject, optionally ending with (#number)',
      ),
    );
  if (stripped.length > 72)
    out.push(v('squash-title-length', 'the squash title is longer than 72 characters'));
  if (WIP.test(stripped))
    out.push(v('squash-title-wip', 'the squash title is a wip or placeholder'));
  const b = String(body ?? '').trim();
  if (b.length < 20)
    out.push(v('squash-body-empty', 'the squash body must say what changed and why'));
  if (
    /^[*-]\s*(?:wip|fixup|squash|merge branch|oops)/im.test(b) ||
    /^(?:wip|fixup!|squash!)/im.test(b)
  )
    out.push(
      v(
        'squash-body-intermediate-commits',
        'the body lists intermediate wip or fixup commits; write one clean description',
      ),
    );
  for (const p of INTERNAL_PATTERNS)
    if (p.re.test(t + '\n' + b))
      out.push(v(p.id, 'internal note, tool or model name, or attribution in the squash message'));
  for (const p of SECRET_PATTERNS)
    if (p.re.test(t + '\n' + b))
      out.push(v('secret:' + p.id, 'secret pattern in the squash message'));
  return out;
}
export function readRange(range, cwd = process.cwd()) {
  // the GIT_* variables of a running git command are dropped: the range is read from the repository at `cwd`
  const git = (...a) =>
    execFileSync('git', a, { cwd, encoding: 'utf8', maxBuffer: 50e6, env: withoutGitEnv() });
  return git('rev-list', '--reverse', range)
    .split('\n')
    .filter(Boolean)
    .map((sha) => ({
      sha: sha.slice(0, 8),
      message: git('log', '-1', '--format=%B', sha).trim(),
      files: git('show', '--numstat', '--format=', sha)
        .split('\n')
        .filter(Boolean)
        .map((l) => {
          const [a, d, ...p] = l.split('\t');
          return { path: p.join('\t'), added: Number(a) || 0, deleted: Number(d) || 0 };
        }),
    }));
}

function main(argv) {
  const [cmd, ...rest] = argv;
  const opt = (n) => {
    const i = rest.indexOf(n);
    return i >= 0 ? rest[i + 1] : null;
  };
  const pos = rest.filter(
    (x, i) =>
      !x.startsWith('--') &&
      !['--usernames', '--terms', '--hash-terms', '--max-files', '--max-lines'].includes(
        rest[i - 1],
      ),
  );
  let res = [];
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
    else if (cmd === 'terms') {
      const terms = opt('--terms')
        ? readFileSync(opt('--terms'), 'utf8')
            .split('\n')
            .map((s) => s.trim())
            .filter((s) => s && !s.startsWith('#'))
        : [];
      const ht = new Set(
        opt('--hash-terms')
          ? readFileSync(opt('--hash-terms'), 'utf8')
              .split('\n')
              .map((s) => s.trim())
              .filter((s) => /^[0-9a-f]{64}$/.test(s))
          : [],
      );
      for (const f of pos)
        for (const r of checkTerms(readFileSync(f, 'utf8'), { terms, hashTerms: ht }))
          res.push({ ...r, message: `${f}:${r.line}: ${r.message}` });
    } else if (cmd === 'secrets')
      for (const f of pos)
        for (const r of checkSecrets(readFileSync(f, 'utf8')))
          res.push({ ...r, message: `${f}:${r.line}: ${r.message}` });
    else if (cmd === 'repo') res = checkRepo(pos[0] ?? '.');
    else if (cmd === 'commits') {
      const o = {
        maxFiles: Number(opt('--max-files') ?? 12),
        maxLines: Number(opt('--max-lines') ?? 400),
      };
      const cs = readRange(pos[0]);
      for (const c of cs)
        for (const r of [...checkCommit(c.message), ...checkAtomic(c, o)])
          res.push({ ...r, message: `${c.sha}: ${r.message}` });
      const files = new Set(cs.flatMap((c) => c.files.map((f) => f.path))).size;
      if (cs.length > 15 || files > 40)
        res.push(
          v(
            'pr-too-large',
            `${cs.length} commits and ${files} files in one range: a pull request is one change; split it`,
          ),
        );
    } else if (cmd === 'squash')
      res = checkSquash(readFileSync(pos[0], 'utf8'), readFileSync(pos[1], 'utf8'));
    else {
      console.error(
        'usage: standards-check <commit|branch|pr|terms|secrets|repo|commits|squash> ...',
      );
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
if (isMain(import.meta.url)) process.exit(main(process.argv.slice(2)));
