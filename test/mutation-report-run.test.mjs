import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { REPORT_PATH, changedFiles, run } from '../scripts/mutation-report.mjs';

const report = JSON.parse(
  readFileSync(new URL('./fixtures/mutation/mutants.json', import.meta.url), 'utf8'),
);

describe('changedFiles', () => {
  it('lists what differs from the base since the common ancestor and what is changed but not committed', async () => {
    const calls = [];
    const git = async (args) => {
      calls.push(args);
      return args.includes('origin/main...HEAD') ? 'src/a.ts\nsrc/b.ts\n' : 'src/c.ts\n';
    };
    expect(await changedFiles('origin/main', git)).toEqual(['src/a.ts', 'src/b.ts', 'src/c.ts']);
    expect(calls).toEqual([
      ['diff', '--name-only', '--diff-filter=d', 'origin/main...HEAD'],
      ['diff', '--name-only', '--diff-filter=d', 'HEAD'],
    ]);
  });
});

describe('run', () => {
  const harness = (over = {}) => {
    const log = [];
    const stryker = [];
    const cleaned = [];
    const deps = {
      git: async () => 'src/webhook/signature.ts\ntest/x.test.ts\ndocs/a.md\n',
      runStryker: async (args, env) => stryker.push({ args, env }),
      readReport: async () => JSON.stringify(report),
      cleanTemp: async () => cleaned.push(true),
      writeText: async () => undefined,
      log: (line) => log.push(line),
      ...over,
    };
    return { deps, log, stryker, cleaned };
  };

  it('mutates the changed source files only, tells the tool it is a mutation run, and prints the summary', async () => {
    const h = harness();
    expect(await run({ base: 'origin/main' }, h.deps)).toBe(0);
    expect(h.stryker).toEqual([
      { args: ['run', '--mutate', 'src/webhook/signature.ts'], env: { KIT_MUTATION_RUN: '1' } },
    ]);
    expect(h.log[0]).toBe('Mutating 1 file(s): src/webhook/signature.ts');
    expect(h.log.join('\n')).toContain('Survivors (2):');
  });

  it('removes the temporary copy of the project after a run, also after a failed run, and not when nothing was run', async () => {
    const ok = harness();
    await run({ base: 'origin/main' }, ok.deps);
    expect(ok.cleaned).toHaveLength(1);
    const failed = harness({
      runStryker: async () => {
        throw new Error('boom');
      },
    });
    await run({ base: 'origin/main' }, failed.deps);
    expect(failed.cleaned).toHaveLength(1);
    const none = harness({ git: async () => 'docs/a.md\n' });
    await run({ base: 'origin/main' }, none.deps);
    expect(none.cleaned).toHaveLength(0);
    const broken = harness({
      cleanTemp: async () => {
        throw new Error('locked');
      },
    });
    expect(await run({ base: 'origin/main' }, broken.deps)).toBe(0); // a failed clean-up changes nothing
  });

  it('writes the summary as markdown to the file it is given, after the run, and writes nothing when it is not asked to', async () => {
    const written = [];
    const h = harness({ writeText: async (path, text) => written.push([path, text]) });
    expect(await run({ base: 'origin/main', markdown: 'out.md' }, h.deps)).toBe(0);
    expect(written).toHaveLength(1);
    expect(written[0][0]).toBe('out.md');
    expect(written[0][1]).toContain('### Mutation report');
    expect(written[0][1]).toContain('`src/webhook/signature.ts`');
    const quiet = harness({ writeText: async (path, text) => written.push([path, text]) });
    await run({ base: 'origin/main' }, quiet.deps);
    expect(written).toHaveLength(1);
  });

  it('writes the markdown also when there was nothing to mutate, and a failed run still exits 1 with nothing written', async () => {
    const written = [];
    const none = harness({
      git: async () => 'docs/a.md\n',
      writeText: async (p, t) => written.push([p, t]),
    });
    expect(await run({ base: 'origin/main', markdown: 'out.md' }, none.deps)).toBe(0);
    expect(written[0][1]).toContain('No changed source files');
    const failed = harness({
      runStryker: async () => {
        throw new Error('boom');
      },
      writeText: async (p, t) => written.push([p, t]),
    });
    expect(await run({ base: 'origin/main', markdown: 'out.md' }, failed.deps)).toBe(1);
    expect(written).toHaveLength(1);
  });

  it('reports only the files that it mutated, even when the report also holds results of other files', async () => {
    const h = harness();
    expect(
      await run(
        { base: 'origin/main', files: ['src/webhook/signature.ts'], markdown: 'o.md' },
        h.deps,
      ),
    ).toBe(0);
    const text = h.log.join('\n');
    expect(text).toContain('src/webhook/signature.ts');
    expect(text).not.toContain('src/checkout/memory-store.ts');
    expect(text).not.toContain('src/subscriptions/order.ts');
  });

  it('succeeds with survivors: it only reports', async () => {
    expect(await run({ base: 'origin/main' }, harness().deps)).toBe(0);
  });

  it('does not start the tool when no source file changed', async () => {
    const h = harness({ git: async () => 'docs/a.md\ntest/x.test.ts\n' });
    expect(await run({ base: 'origin/main' }, h.deps)).toBe(0);
    expect(h.stryker).toEqual([]);
    expect(h.log[0]).toContain('nothing to mutate');
  });

  it('mutates exactly the files it is given, without asking git', async () => {
    const h = harness({
      git: async () => {
        throw new Error('git must not be called');
      },
    });
    expect(
      await run({ base: 'origin/main', files: ['src/b.ts', 'src/a.ts', 'test/x.ts'] }, h.deps),
    ).toBe(0);
    expect(h.stryker[0].args).toEqual(['run', '--mutate', 'src/a.ts,src/b.ts']);
  });

  it('exits 1, with a plain line, when the tool fails or leaves no report', async () => {
    const failed = harness({
      runStryker: async () => {
        throw new Error('boom');
      },
    });
    expect(await run({ base: 'origin/main' }, failed.deps)).toBe(1);
    expect(failed.log.at(-1)).toContain('the mutation tool failed');
    const missing = harness({
      readReport: async () => {
        throw new Error('no file');
      },
    });
    expect(await run({ base: 'origin/main' }, missing.deps)).toBe(1);
    expect(missing.log.at(-1)).toContain(`no report at ${REPORT_PATH}`);
    const odd = harness({ readReport: async () => 'not json' });
    expect(await run({ base: 'origin/main' }, odd.deps)).toBe(1);
  });

  it('prints the summary of an existing report and runs nothing', async () => {
    const h = harness();
    expect(await run({ base: 'origin/main', fromReport: 'r.json' }, h.deps)).toBe(0);
    expect(h.stryker).toEqual([]);
    expect(h.log[0]).toBe('Mutants: 10 in total');
    const bad = harness({ readReport: async () => '{' });
    expect(await run({ fromReport: 'r.json' }, bad.deps)).toBe(1);
  });
});

describe('the script', () => {
  it('starts nothing but git and the mutation tool, with argument lists and no shell', () => {
    const text = readFileSync(new URL('../scripts/mutation-report.mjs', import.meta.url), 'utf8');
    expect(text).not.toMatch(/shell:\s*true|exec\(|execSync|spawnSync|\bsh -c\b/);
    expect(
      [...text.matchAll(/execFile\(\s*(?:'([a-z]+)'|join\()/g)].map((m) => m[1] ?? 'tool'),
    ).toEqual(['git', 'tool']);
    expect(text).not.toMatch(/fetch\(|https?:\/\//);
  });
});
