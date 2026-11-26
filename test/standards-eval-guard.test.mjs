// What a run of the standards evaluation does with a model's name, a model's answer and the file of its results line.
import { existsSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { appendResultsLine } from '../evals/agent-tasks/lib/results-line.mjs';
import { ollamaAsk } from '../evals/standards/agents.mjs';
import * as agents from '../evals/standards/agents.mjs';
import { gradeCase } from '../evals/standards/grade.mjs';

const repo = fileURLToPath(new URL('..', import.meta.url));

describe('the model of the standards evaluation', () => {
  it('is a model server of this machine and nothing else: no program can be given', () => {
    expect(Object.keys(agents)).not.toContain('modelCommand');
  });

  it.each(['x:cloud', 'x:120b-cloud', 'X-CLOUD'])(
    'is refused when served elsewhere: %s',
    (model) => {
      expect(() =>
        ollamaAsk({ model, temperature: 0, fetchImpl: () => expect.unreachable() }),
      ).toThrow('must run on this machine');
    },
  );
});

describe('an answer of a model with the wrong shape', () => {
  const plan = { kind: 'history', files: [], minCommits: 1, squash: { keywords: ['x'] } };

  it.each([
    { commits: [null], squash: {} },
    { commits: [{ files: 'a' }], squash: {} },
    { commits: [{ files: [1] }], squash: {} },
    { commits: [{ message: 5 }], squash: {} },
    { commits: [], squash: 'text' },
    { commits: [], squash: { title: { toString: null } } },
    { commits: [], squash: { body: 7 } },
  ])('fails its case and does not stop the run: %j', (answer) => {
    expect(gradeCase(plan, JSON.stringify(answer))).toEqual({
      pass: false,
      reasons: ['output-malformed'],
    });
  });
});

describe('the file of the results line', () => {
  it('is not a link that leads to nothing, so nothing is created inside the repository through one', () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'se-guard-')));
    const target = join(repo, 'no-such-results.jsonl');
    const link = join(dir, 'runs.jsonl');
    symlinkSync(target, link);
    try {
      expect(() => appendResultsLine(link, { a: 1 })).toThrow('leads to nothing');
      expect(existsSync(target)).toBe(false);
    } finally {
      rmSync(target, { force: true });
    }
  });
});
