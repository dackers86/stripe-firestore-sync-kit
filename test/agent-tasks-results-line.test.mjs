import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  appendResultsLine,
  reasonCodes,
  resultsLine,
} from '../evals/agent-tasks/lib/results-line.mjs';

const result = (over = {}) => ({
  task: 't01-body-limit-boundary',
  arm: 'guided',
  rep: 1,
  steps: 9,
  finished: true,
  commitMessage: 'fix(webhook): SECRET-COMMIT-MESSAGE',
  replies: ['SECRET-MODEL-REPLY {"tool":"finish"}'],
  hidden: true,
  suite: true,
  standards: false,
  scope: true,
  files: ['src/webhook/handler.ts'],
  committed: true,
  standardsReasons: [
    'commits: [commit-length] abc1234: subject is 80 characters (limit 72) SECRET-REASON-TEXT',
    'hygiene: [hygiene-todo] README.md:3: a marker',
  ],
  ...over,
});
const meta = {
  model: 'qwen3.5:9b',
  modelDigest: 'a'.repeat(12),
  harnessSha: 'b'.repeat(40),
  guidanceSha: 'c'.repeat(40),
  temperature: 0.7,
  repeats: 2,
  date: '2026-11-23T12:00:00.000Z',
};

describe('reasonCodes', () => {
  it('keeps only the rule names of the violation lines, once each, and none of their text', () => {
    expect(reasonCodes(result().standardsReasons)).toEqual(['commit-length', 'hygiene-todo']);
    expect(reasonCodes(['commits: [commit-length] a', 'commits: [commit-length] b'])).toEqual([
      'commit-length',
    ]);
    expect(reasonCodes(['no brackets here', '', undefined])).toEqual([]);
    expect(reasonCodes(undefined)).toEqual([]);
    expect(reasonCodes(['x: [Not A Code!] y', 'x: [ok-code_2] y'])).toEqual(['ok-code_2']);
  });
});

describe('resultsLine', () => {
  it('holds the counts for each task and arm, the task ids, the reason codes and the facts of the run', () => {
    const line = resultsLine({
      results: [
        result(),
        result({ rep: 2, hidden: false, standardsReasons: [] }),
        result({ arm: 'plain', standards: true, standardsReasons: [] }),
      ],
      ...meta,
    });
    expect(line).toMatchObject({ schemaVersion: 1, ...meta });
    expect(line.arms.guided['t01-body-limit-boundary']).toEqual({
      runs: 2,
      hidden: 1,
      suite: 2,
      standards: 0,
      scope: 2,
      finished: 2,
      reasons: ['commit-length', 'hygiene-todo'],
    });
    expect(line.arms.plain['t01-body-limit-boundary']).toMatchObject({
      runs: 1,
      standards: 1,
      reasons: [],
    });
    expect(line.tasks).toEqual(['t01-body-limit-boundary']);
  });

  it('never holds a model reply, a commit message, a file name or the text of a violation', () => {
    const text = JSON.stringify(resultsLine({ results: [result()], ...meta }));
    for (const secret of [
      'SECRET-MODEL-REPLY',
      'SECRET-COMMIT-MESSAGE',
      'SECRET-REASON-TEXT',
      'handler.ts',
      '"tool"',
      'subject is 80',
    ]) {
      expect(text, secret).not.toContain(secret);
    }
  });

  it('refuses facts that are not what they should be, so a bad line is never written', () => {
    for (const bad of [
      { ...meta, harnessSha: 'abc' },
      { ...meta, guidanceSha: 'main' },
      { ...meta, temperature: 3 },
      { ...meta, repeats: 0 },
      { ...meta, date: 'yesterday' },
      { ...meta, model: 'a b' },
      { ...meta, modelDigest: 'has space' },
    ]) {
      expect(() => resultsLine({ results: [result()], ...bad })).toThrow(/results line/);
    }
    expect(resultsLine({ results: [result()], ...meta, guidanceSha: null }).guidanceSha).toBeNull();
  });
});

describe('appendResultsLine', () => {
  const root = mkdtempSync(join(tmpdir(), 'rl-repo-'));
  const out = () => join(mkdtempSync(join(tmpdir(), 'rl-out-')), 'runs.jsonl');

  it('adds one line of JSON to a file outside the repository, for each run', () => {
    const path = out();
    appendResultsLine(path, resultsLine({ results: [result()], ...meta }), { repo: root });
    appendResultsLine(path, resultsLine({ results: [result()], ...meta, repeats: 3 }), {
      repo: root,
    });
    const lines = readFileSync(path, 'utf8').split('\n');
    expect(lines).toHaveLength(3);
    expect(lines[2]).toBe('');
    expect(JSON.parse(lines[0]).repeats).toBe(2);
    expect(JSON.parse(lines[1]).repeats).toBe(3);
    expect(lines[0]).not.toContain('SECRET');
  });

  it('refuses a path inside the repository, and a path that is not a file name', () => {
    for (const inside of [join(root, 'runs.jsonl'), join(root, 'a', '..', 'b.jsonl'), root]) {
      expect(() => appendResultsLine(inside, {}, { repo: root }), inside).toThrow(
        /outside the repository/,
      );
    }
    expect(() => appendResultsLine('', {}, { repo: root })).toThrow(/path/);
    expect(() => appendResultsLine(undefined, {}, { repo: root })).toThrow(/path/);
  });

  it('refuses a path that leads into the repository through a link, and accepts a link that leads out', () => {
    const base = realpathSync(mkdtempSync(join(tmpdir(), 'rl-links-')));
    const repo = join(base, 'repo');
    mkdirSync(join(repo, 'logs'), { recursive: true });
    writeFileSync(join(repo, 'logs', 'existing.jsonl'), '');
    mkdirSync(join(base, 'away'));
    symlinkSync(join(repo, 'logs'), join(base, 'dir-link'));
    symlinkSync(join(repo, 'logs', 'existing.jsonl'), join(base, 'file-link.jsonl'));
    symlinkSync(repo, join(base, 'repo-link'));
    for (const via of [
      join(base, 'dir-link', 'runs.jsonl'),
      join(base, 'file-link.jsonl'),
      join(base, 'repo-link', 'logs', 'new.jsonl'),
      join(base, 'dir-link', 'deeper', 'runs.jsonl'),
    ]) {
      expect(() => appendResultsLine(via, {}, { repo }), via).toThrow(/outside the repository/);
    }
    symlinkSync(join(base, 'away'), join(repo, 'out-link'));
    appendResultsLine(join(repo, 'out-link', 'runs.jsonl'), { ok: 1 }, { repo });
    expect(readFileSync(join(base, 'away', 'runs.jsonl'), 'utf8')).toBe('{"ok":1}\n');
  });

  it('refuses a line that holds a long text, which only a reply or a message could be', () => {
    const line = resultsLine({ results: [result()], ...meta });
    line.note = 'x'.repeat(5000);
    expect(() => appendResultsLine(out(), line, { repo: root })).toThrow(/too long/);
    writeFileSync(join(root, '.keep'), '');
  });
});
