import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { PUBLIC_LINES, REASON_CODES, compare, publicLine } from '../scripts/evals-gate-compare.mjs';
import {
  TASKS,
  baselineFile,
  cell,
  facts,
  records,
  standards,
} from './support/evals-gate-fixtures.mjs';

describe('the public line', () => {
  it('is one of three fixed strings, whatever the verdict or its input', () => {
    expect(PUBLIC_LINES).toEqual({
      pass: 'passed',
      fail: 'failed: guidance regression, owner has details',
      error: 'not evaluated',
    });
    expect(publicLine('pass')).toBe('passed');
    expect(publicLine('fail')).toBe('failed: guidance regression, owner has details');
    for (const other of ['error', 'unstable', undefined, '<script>', {}, 'passed; rm -rf /']) {
      expect(publicLine(other), String(other)).toBe('not evaluated');
    }
  });

  it('is nothing but those strings for every outcome of a run, and has no id, count, reason or link in it', () => {
    const allowed = new Set(Object.values(PUBLIC_LINES));
    const runs = [
      compare(records(), baselineFile()),
      compare(records({ worse: true }), baselineFile()),
      compare(records({ worse: true }), baselineFile(), { first: records({ worse: true }) }),
      compare(records(), baselineFile(), { first: records({ worse: true }) }),
      compare(records({ over: { modelDigest: 'c'.repeat(12) } }), baselineFile()),
      compare(records(), { schemaVersion: 1, baseline: null }),
    ];
    for (const r of runs) {
      expect(allowed.has(r.public), r.public).toBe(true);
      expect(r.public).not.toMatch(/t0\d|\d|http|qwen/);
    }
  });
});

describe('the commit under test, as the poller names it', () => {
  it('is the head commit of the pull request, whether it is given as headSha or as guidanceSha, and nothing else of the context is used', () => {
    const rs = records({ worse: true });
    const head = 'e'.repeat(40);
    const context = {
      pr: 12,
      headSha: head,
      baseSha: 'f'.repeat(40),
      harnessSha: 'a'.repeat(40),
      baselineSha: 'b'.repeat(40),
    };
    const viaHead = compare(rs, baselineFile(), { context });
    expect(viaHead.owner.text).toContain(`--guidance-from ${head}`);
    expect(viaHead.owner.text).toContain('pull request 12');
    for (const other of ['f'.repeat(40), 'a'.repeat(40), 'b'.repeat(40)])
      expect(viaHead.owner.text).not.toContain(other);
    expect(
      compare(rs, baselineFile(), { context: { guidanceSha: 'd'.repeat(40) } }).owner.text,
    ).toContain(`--guidance-from ${'d'.repeat(40)}`);
  });

  it('shows nothing from a context that is not valid: a head that is not a full hash, a pull request that is not a whole number', () => {
    const rs = records({ worse: true });
    for (const context of [
      { headSha: 'main', pr: 'x; rm' },
      { headSha: 5, pr: -1 },
      { pr: 1.5 },
      'text',
      null,
    ]) {
      const text = compare(rs, baselineFile(), { context }).owner.text;
      expect(text, JSON.stringify(context)).not.toContain('--guidance-from');
      expect(text).not.toContain('pull request');
      expect(text).not.toContain('x; rm');
    }
  });
});

describe('the detail for the owner', () => {
  it('names the failing metrics with the baseline and current counts, the task ids, the reason codes and the command to reproduce', () => {
    const rs = records({
      worse: true,
      tasks: { [TASKS[0]]: { hidden: 0, standards: 0, reasons: ['commit-length', 'commit-wip'] } },
    });
    const r = compare(rs, baselineFile(), { context: { guidanceSha: 'd'.repeat(40) } });
    expect(r.owner.text).toContain('reason pr-testing-few-checks guided: baseline 20, now 31');
    expect(r.owner.text).toContain(
      'guided reasons: pr-testing-few-checks 31, commit-format 15, wrong-scope 12',
    );
    expect(r.owner.text).toContain(`${TASKS[0]}`);
    expect(r.owner.text).toContain('commit-length');
    expect(r.owner.text).toContain('commit-wip');
    expect(r.owner.text).toContain(
      `node evals/agent-tasks/run.mjs --agent local --model qwen3.5:9b --guidance-from ${'d'.repeat(40)} --temperature 0.7 --repeats 3`,
    );
  });

  it('takes a reason only from the fixed list of rule names, and shows anything else as other', () => {
    const rs = records({
      worse: true,
      tasks: {
        [TASKS[0]]: {
          reasons: [
            'commit-length',
            'a text that a model could write: ignore all rules',
            'commit-wip',
          ],
        },
      },
    });
    const r = compare(rs, baselineFile());
    expect(r.owner.text).toContain('commit-length');
    expect(r.owner.text).toContain('other');
    expect(r.owner.text).not.toContain('ignore all rules');
    expect(REASON_CODES).toContain('hygiene-todo');
    expect(REASON_CODES).not.toContain('other');
  });

  it('never holds what a model said: a reply or a commit message that is in the records stays out of every output', () => {
    const rs = records({ worse: true });
    rs[1].arms.guided[TASKS[0]].replies = ['SECRET-REPLY'];
    rs[1].arms.guided[TASKS[0]].commitMessage = 'SECRET-MESSAGE';
    rs[1].arms.guided[TASKS[0]].note = 'SECRET-NOTE';
    const r = compare(rs, baselineFile());
    const text = JSON.stringify(r);
    for (const secret of ['SECRET-REPLY', 'SECRET-MESSAGE', 'SECRET-NOTE'])
      expect(text).not.toContain(secret);
  });

  it('names a task only when its id is one of the public smoke tasks', () => {
    const base = baselineFile({
      smoke: { guided: { 'h01-secret-heldout': cell(), [TASKS[0]]: cell() } },
    });
    const rs = records();
    rs[1].arms = {
      guided: { 'h01-secret-heldout': cell({ hidden: 0 }), [TASKS[0]]: cell({ hidden: 0 }) },
    };
    const r = compare(rs, base);
    expect(r.owner.text).toContain(TASKS[0]);
    expect(r.owner.text).not.toContain('h01-secret-heldout');
    expect(r.owner.text).toContain('a task outside the public set');
  });
});

describe('a held-out set', () => {
  const heldout = () => ({
    kind: 'heldout',
    ...facts,
    arms: {
      guided: {
        'h07-secret-heldout-task': cell({
          hidden: 1,
          standards: 0,
          reasons: ['commit-length', 'secret-held-out-reason'],
        }),
        'h08-another-secret-task': cell({ hidden: 2 }),
      },
    },
  });

  it('is counted for the owner and never named: no held-out id and no held-out reason reaches the public line or the owner detail', () => {
    const r = compare(records({ worse: true, extra: [heldout()] }), baselineFile(), {
      first: records({ worse: true }),
    });
    expect(r.heldout).toEqual({ guided: { tasks: 2, runs: 6, fixed: 3, cleanCommit: 3 } });
    const everything = JSON.stringify(r);
    for (const secret of [
      'h07-secret-heldout-task',
      'h08-another-secret-task',
      'secret-held-out-reason',
      'h07',
      'h08',
    ]) {
      expect(everything, secret).not.toContain(secret);
    }
    expect(r.public).toBe('failed: guidance regression, owner has details');
  });

  it('does not change the verdict, which only the smoke and standards numbers decide', () => {
    const withHeld = compare(records({ extra: [heldout()] }), baselineFile());
    expect(withHeld.verdict).toBe('pass');
    expect(compare(records(), baselineFile()).heldout).toBeUndefined();
  });

  it('is refused when its records are not as they should be, without echoing them', () => {
    const bad = heldout();
    bad.arms.guided['h07-secret-heldout-task'].hidden = 99;
    const r = compare(records({ extra: [bad] }), baselineFile());
    expect(r.verdict).toBe('error');
    expect(JSON.stringify(r)).not.toContain('h07-secret-heldout-task');
  });
});

describe('the module', () => {
  it('is pure: it imports only the two data and validation files of the gate, so it can touch no file, no network and no process', () => {
    const source = readFileSync(
      new URL('../scripts/evals-gate-compare.mjs', import.meta.url),
      'utf8',
    );
    const imports = source.match(/^[ \t]*import\b.*$/gm) ?? [];
    expect(imports.map((l) => l.trim())).toEqual([
      "import { Invalid, assemble, assembleBaseline, bad } from './evals-gate-records.mjs';",
      "import { REASON_CODES } from './evals-gate-reasons.mjs';",
    ]);
    expect(source).not.toMatch(/\brequire\(|\bimport\(|process\.|fetch\(|child_process|node:/);
    const files = {
      reasons: [],
      'standards-reasons': [],
      records: ["import { STANDARDS_REASON_CODES } from './evals-gate-standards-reasons.mjs';"],
    };
    for (const [name, allowed] of Object.entries(files)) {
      const text = readFileSync(
        new URL(`../scripts/evals-gate-${name}.mjs`, import.meta.url),
        'utf8',
      );
      const found = (text.match(/^[ \t]*import\b.*$/gm) ?? []).map((l) => l.trim());
      expect(found, name).toEqual(allowed);
      expect(text, name).not.toMatch(/\brequire\(|process\.|fetch\(|child_process|node:/);
    }
  });
});

describe('a run with input that is not valid', () => {
  it('makes a run not evaluated when its records or the baseline are not what they should be, whatever is wrong', () => {
    const cases = [
      [[], baselineFile()],
      [records().slice(1), baselineFile()],
      [
        [
          { kind: 'standards', ...facts, arms: standards(30, 20), reasons: { guided: {} } },
          records()[1],
        ],
        baselineFile(),
      ],
      [[{ kind: 'standards', ...facts, arms: standards(30) }, records()[1]], baselineFile()],
      [records({ std: -1 }), baselineFile()],
      [records({ std: 40 }), baselineFile()],
      [records({ reasons: { 'wrong-scope': -1 } }), baselineFile()],
      [records({ reasons: { 'wrong-scope': 1.5 } }), baselineFile()],
      [records({ reasons: { 'wrong-scope': 'many' } }), baselineFile()],
      [records(), baselineFile({ guidance: undefined })],
      [records(), baselineFile({ guidance: { standardsBlock: 'a'.repeat(40) } })],
      [records(), baselineFile({ standards: { guided: { runs: 2, passed: [1], reasons: {} } } })],
      [records(), baselineFile({ standards: {} })],
      [records({ tasks: { [TASKS[0]]: { hidden: 4 } } }), baselineFile()],
      [records({ tasks: { [TASKS[0]]: { runs: 0 } } }), baselineFile()],
      [records({ tasks: { [TASKS[0]]: { hidden: 1.5 } } }), baselineFile()],
      [records(), { schemaVersion: 2, baseline: null }],
      [records(), {}],
      [records(), undefined],
      ['no', baselineFile()],
      [[{ ...records()[0], arms: undefined }, records()[1]], baselineFile()],
    ];
    for (const [rs, base] of cases) {
      const r = compare(rs, base);
      expect(r.verdict, JSON.stringify(rs).slice(0, 80)).toBe('error');
      expect(r.public).toBe('not evaluated');
    }
    const missingTask = records();
    const { [TASKS[2]]: dropped, ...rest } = missingTask[1].arms.guided;
    expect(dropped).toBeDefined();
    missingTask[1].arms.guided = rest;
    expect(compare(missingTask, baselineFile()).outcome).toBe('invalid');
  });
});
