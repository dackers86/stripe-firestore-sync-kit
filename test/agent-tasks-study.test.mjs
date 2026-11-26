// The block study of the runner: its arms, its gate and what it saves. No model: recorded replies stand in for one.
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { runAgent } from '../evals/agent-tasks/lib/agent.mjs';
import { parseBlocks } from '../evals/agent-tasks/lib/blocks.mjs';
import { suiteExcludes } from '../evals/agent-tasks/lib/grade.mjs';
import { loadTasks } from '../evals/agent-tasks/lib/tasks.mjs';
import {
  armsFor,
  check,
  parseArgs,
  runEvaluation,
  runFacts,
  runOne,
  studyAgents,
  studyBlocks,
} from '../evals/agent-tasks/run.mjs';

const repo = fileURLToPath(new URL('..', import.meta.url));
const tasks = loadTasks(join(repo, 'evals', 'agent-tasks', 'tasks'));
const [task] = tasks;

/** Five blocks: a paragraph, three rules and a closing paragraph. */
const SAMPLE = '# T\n\nOne.\n\n## Rules\n\n1. Two.\n2. Three.\n3. Four.\n\nFive.\n';

describe('a block study', () => {
  const file = { path: 'AGENTS.md', data: Buffer.from(SAMPLE) };

  it('reads the blocks from the guidance commit, or from the one start of its tasks', async () => {
    const asked = [];
    const read = async (job) => (asked.push([job.sha, job.paths]), [file]);
    const own = await studyBlocks({ tasks, read });
    const given = await studyBlocks({ tasks, guidanceFrom: 'a'.repeat(40), read });
    expect(own.commit).toBe(task.start);
    expect(given.blocks).toHaveLength(5);
    expect(asked).toEqual([
      [task.start, ['AGENTS.md']],
      ['a'.repeat(40), ['AGENTS.md']],
    ]);
  });

  it('is refused for tasks with two starts, and without an AGENTS.md', async () => {
    const two = [task, { ...task, start: 'b'.repeat(40) }];
    await expect(studyBlocks({ tasks: two, read: async () => [file] })).rejects.toThrow(
      'a block study needs one AGENTS.md',
    );
    await expect(studyBlocks({ tasks, read: async () => [] })).rejects.toThrow('no AGENTS.md');
  });

  it('has the arms guided, plain and one for each block, or the one asked for', () => {
    const blocks = parseBlocks(SAMPLE);
    expect(armsFor({ arm: 'both', blocks })).toEqual([
      'guided',
      'plain',
      'minus-b01',
      'minus-b02',
      'minus-b03',
      'minus-b04',
      'minus-b05',
    ]);
    expect(armsFor({ arm: 'both' })).toEqual(['guided', 'plain']);
    expect(armsFor({ arm: 'minus-b05', blocks })).toEqual(['minus-b05']);
    expect(() => armsFor({ arm: 'minus-b06', blocks })).toThrow('no such arm');
    expect(() => parseArgs(['--check', '--arm', 'minus-b01'])).toThrow(/usage/);
    expect(parseArgs(['--check', '--blocks', '--arm', 'minus-b01'])).toMatchObject({
      blocks: true,
      arm: 'minus-b01',
    });
  });

  it('grades every arm with the same tests left out, and runs recorded replies through it', async () => {
    const graded = [];
    const prompts = [];
    const agent = ({ task: one, arm }) =>
      runAgent({
        task: one,
        arm,
        tools: {},
        chat: async (messages) => {
          prompts.push(messages[1].content);
          return '{"tool":"finish","commit":"fix: recorded"}';
        },
      });
    const { results } = await runEvaluation({
      tasks: [task],
      arms: armsFor({ arm: 'both', blocks: parseBlocks(SAMPLE) }),
      repeats: 1,
      limitMs: 60_000,
      run: (job) =>
        runOne(job, {
          agent,
          suiteAs: 'plain',
          make: async () => ({ dir: '/w', base: 'b', cleanup: async () => {} }),
          gradeRun: async (o) => {
            graded.push([o.arm, o.suiteAs]);
            return { hidden: true, suite: true, standards: true, scope: true };
          },
        }),
    });
    expect(results.map((r) => r.commitMessage)).toEqual(Array(7).fill('fix: recorded'));
    expect(graded.map(([, as]) => as)).toEqual(Array(7).fill('plain'));
    expect(new Set(prompts).size).toBe(2); // with an AGENTS.md, and without one
    expect(suiteExcludes('plain')).toEqual(expect.arrayContaining(suiteExcludes('guided')));
  });

  it('checks the reference fix in every arm, and names the arm of a problem', async () => {
    const agents = studyAgents(['guided', 'plain', 'minus-b01']);
    expect(agents.map(([name, , arm]) => [name, arm])).toEqual([
      ['null', 'guided'],
      ['reference', 'guided'],
      ['reference-plain', 'plain'],
      ['reference-minus-b01', 'minus-b01'],
    ]);
    const problems = await check({
      tasks: [task],
      suiteAs: 'plain',
      agents: agents.map(([name, , arm]) => [name, async () => ({ commitMessage: 'fix: x' }), arm]),
      make: async () => ({ dir: '/w', base: 'b', cleanup: async () => {} }),
      gradeRun: async (o) => {
        expect(o.suiteAs).toBe('plain');
        return {
          hidden: o.arm !== 'guided' || o.commitMessage !== '',
          suite: o.arm !== 'minus-b01',
          standards: true,
          scope: true,
        };
      },
    });
    expect(problems).toContain(
      `${task.id}: the reference fix fails the suite check in the minus-b01 arm`,
    );
  });

  it('saves its settings and the text of its blocks with the results', () => {
    const study = { commit: task.start, blocks: parseBlocks(SAMPLE) };
    const options = { model: 'm', repeats: 5, temperature: 0.7 };
    const facts = runFacts({
      options,
      tasks: [task],
      arms: ['guided'],
      study,
      harness: 'c'.repeat(40),
    });
    expect(facts).toEqual({
      model: 'm',
      modelDigest: 'unknown',
      repeats: 5,
      temperature: 0.7,
      tasks: [task.id],
      arms: ['guided'],
      harnessSha: 'c'.repeat(40),
      guidanceSha: null,
      study: { kind: 'blocks', commit: task.start, blocks: study.blocks },
    });
    expect(runFacts({ options, tasks: [task], arms: [], harness: 'x' })).not.toHaveProperty(
      'study',
    );
  });
});
