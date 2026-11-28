// The block study: arms that leave one block of AGENTS.md out of the working copy. No model: recorded replies stand in for one.
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { userPrompt } from '../evals/agent-tasks/lib/agent.mjs';
import { blockOfArm, parseBlocks, removeBlock } from '../evals/agent-tasks/lib/blocks.mjs';
import { loadTasks } from '../evals/agent-tasks/lib/tasks.mjs';
import { createWorkdir } from '../evals/agent-tasks/lib/workdir.mjs';
import { withoutGitEnv } from '../scripts/git-env.mjs';

const repo = fileURLToPath(new URL('..', import.meta.url));
const tasks = loadTasks(join(repo, 'evals', 'agent-tasks', 'tasks'));
const [task] = tasks;
const real = readFileSync(join(repo, 'AGENTS.md'), 'utf8');

const SAMPLE = `# Title

First paragraph
on two lines.

<!-- standards:start -->

## Rules

1. One rule.
2. Another rule
   that goes on.
   \`\`\`
   # no heading in a fence

   2. no rule in a fence
   \`\`\`
3. Last.

Closing paragraph.

<!-- standards:end -->
`;

describe('the blocks of a text', () => {
  it('are its paragraphs and numbered rules, without headings and comment markers', () => {
    expect(parseBlocks(SAMPLE).map((b) => [b.id, b.from, b.to])).toEqual([
      ['b01', 3, 4],
      ['b02', 10, 10],
      ['b03', 11, 17],
      ['b04', 18, 18],
      ['b05', 20, 20],
    ]);
  });

  it('cover every line of the AGENTS.md of the repository that is not blank, a heading or a marker', () => {
    const blocks = parseBlocks(real);
    const covered = blocks.flatMap((b) => b.text.split('\n'));
    const rest = real
      .split('\n')
      .filter((l) => l.trim() !== '' && !/^#{1,6}\s|^<!--.*-->\s*$/.test(l));
    expect(covered.filter((l) => l.trim() !== '')).toEqual(rest);
    expect(blocks.filter((b) => /^\d+\. /.test(b.text)).length).toBeGreaterThanOrEqual(9);
    expect(new Set(blocks.map((b) => b.hash)).size).toBe(blocks.length);
  });

  it('are removed one at a time, and nothing else is', () => {
    for (const block of parseBlocks(SAMPLE)) {
      const left = removeBlock(SAMPLE, block.id);
      expect(left, block.id).not.toContain(block.text);
      expect(left, block.id).not.toContain('\n\n\n');
      const others = parseBlocks(SAMPLE).filter((b) => b.id !== block.id);
      for (const other of others) expect(left).toContain(other.text);
      expect(left).toContain('## Rules');
      expect(left).toContain('<!-- standards:end -->');
    }
    expect(() => removeBlock(SAMPLE, 'b06')).toThrow('there is no block b06');
  });

  it('are named by the arms of a study only', () => {
    expect(blockOfArm('minus-b07')).toBe('b07');
    for (const arm of ['guided', 'plain', 'minus-', 'minus-b7', 'minus-b07x', '../minus-b07']) {
      expect(blockOfArm(arm), arm).toBeUndefined();
    }
  });
});

describe('the working copy of a block arm', () => {
  // A repository of its own holding the guidance of this one: the pinned starting commit of a task is not in a shallow checkout.
  let fixture;
  beforeAll(() => {
    const root = mkdtempSync(join(tmpdir(), 'blocks-fixture-'));
    const git = (...args) =>
      execFileSync('git', args, { cwd: root, encoding: 'utf8', env: withoutGitEnv() }).trim();
    git('init', '-q');
    git('config', 'user.name', 't');
    git('config', 'user.email', 't@example.invalid');
    for (const [path, text] of Object.entries({
      'AGENTS.md': real,
      'okf/index.md': readFileSync(join(repo, 'okf', 'index.md'), 'utf8'),
      'src/a.txt': 'one\n',
    })) {
      mkdirSync(dirname(join(root, path)), { recursive: true });
      writeFileSync(join(root, path), text);
    }
    git('add', '-A');
    git('commit', '-q', '-m', 'start');
    const patchPath = `${root}.patch`;
    writeFileSync(
      patchPath,
      'diff --git a/src/a.txt b/src/a.txt\n--- a/src/a.txt\n+++ b/src/a.txt\n@@ -1 +1 @@\n-one\n+two\n',
    );
    fixture = { repoRoot: root, start: git('rev-parse', 'HEAD'), patchPath };
  });
  afterAll(() => {
    rmSync(fixture.repoRoot, { recursive: true, force: true });
    rmSync(fixture.patchPath, { force: true });
  });

  // Builds two working copies, which can pass the default limit of 5 seconds on a loaded machine.
  it('leaves the block out of its own AGENTS.md and keeps the rest of the guidance; the repository keeps its file', async () => {
    const guided = await createWorkdir({ ...fixture, arm: 'guided' });
    const minus = await createWorkdir({ ...fixture, arm: 'minus-b02' });
    try {
      const full = readFileSync(join(guided.dir, 'AGENTS.md'), 'utf8');
      expect(readFileSync(join(minus.dir, 'AGENTS.md'), 'utf8')).toBe(removeBlock(full, 'b02'));
      expect(readFileSync(join(minus.dir, 'okf', 'index.md'), 'utf8')).toBe(
        readFileSync(join(guided.dir, 'okf', 'index.md'), 'utf8'),
      );
      expect(full).toBe(real);
      expect(readFileSync(join(fixture.repoRoot, 'AGENTS.md'), 'utf8')).toBe(real);
      expect(readFileSync(join(repo, 'AGENTS.md'), 'utf8')).toBe(real);
    } finally {
      await guided.cleanup();
      await minus.cleanup();
    }
  }, 30_000);

  it('is refused for a block that is not there, and for another arm name', async () => {
    for (const [arm, why] of [
      ['minus-b99', 'there is no block b99'],
      ['minus-all', 'arm must be guided, plain or minus-bNN'],
    ]) {
      await expect(createWorkdir({ ...fixture, arm })).rejects.toThrow(why);
    }
  });

  it('is introduced to the model like the guided arm', () => {
    expect(userPrompt(task, 'minus-b03')).toBe(userPrompt(task, 'guided'));
    expect(userPrompt(task, 'plain')).not.toBe(userPrompt(task, 'guided'));
  });
});
