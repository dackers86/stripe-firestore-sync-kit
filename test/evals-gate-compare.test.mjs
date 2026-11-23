import { describe, expect, it } from 'vitest';
import { TOLERANCE, compare } from '../scripts/evals-gate-compare.mjs';
import {
  BASE_REASONS,
  TASKS,
  baselineFile,
  records,
  smoke,
} from './support/evals-gate-fixtures.mjs';

describe('a run that matches the baseline', () => {
  it('passes, and the only public text is the word passed', () => {
    const r = compare(records(), baselineFile());
    expect(r).toMatchObject({ verdict: 'pass', outcome: 'pass', retry: false });
    expect(r.public).toBe('passed');
  });

  it('passes at the edge of what is allowed: a reason up by 10, and 1 fewer fix and 1 fewer clean commit in the smoke tasks', () => {
    expect(TOLERANCE).toEqual({ reason: 10, smoke: 1 });
    const edge = records({
      reasons: { ...BASE_REASONS, 'pr-testing-few-checks': 30 },
      tasks: { [TASKS[0]]: { hidden: 2, standards: 2 } },
    });
    expect(compare(edge, baselineFile()).verdict).toBe('pass');
  });
});

describe('what counts as a regression', () => {
  const first = (rs) => compare(rs, baselineFile());

  it('is a reason of the guided arm up by 11 or more over the baseline, and up by 10 is not', () => {
    const r = first(records({ reasons: { ...BASE_REASONS, 'pr-testing-few-checks': 31 } }));
    expect(r).toMatchObject({ verdict: 'error', outcome: 'confirm', retry: true });
    expect(r.owner.failures).toEqual([
      { metric: 'reason pr-testing-few-checks guided', baseline: '20', current: '31' },
    ]);
    expect(
      first(records({ reasons: { ...BASE_REASONS, 'pr-testing-few-checks': 30 } })).outcome,
    ).toBe('pass');
  });

  it('counts a reason that the baseline never had as 0, and one that the run does not have as 0', () => {
    const fresh = first(records({ reasons: { ...BASE_REASONS, 'branch-length': 11 } }));
    expect(fresh.owner.failures).toEqual([
      { metric: 'reason branch-length guided', baseline: '0', current: '11' },
    ]);
    expect(first(records({ reasons: { ...BASE_REASONS, 'branch-length': 10 } })).outcome).toBe(
      'pass',
    );
    expect(first(records({ reasons: {} })).outcome).toBe('pass'); // fewer reasons than the baseline is never a regression
  });

  it('is not a regression when fewer cases pass: the pass count is recorded and not used to reject', () => {
    for (const std of [0, 5, 12]) expect(first(records({ std })).outcome, String(std)).toBe('pass');
  });

  it('compares each reason with the largest count that the baseline has for it, so two runs that disagree are both allowed for', () => {
    const base = baselineFile({
      standards: {
        guided: { runs: 2, passed: [1, 2], reasons: { 'commit-format': 22, 'wrong-scope': 6 } },
      },
    });
    expect(
      compare(records({ reasons: { 'commit-format': 32, 'wrong-scope': 16 } }), base).outcome,
    ).toBe('pass');
    expect(compare(records({ reasons: { 'commit-format': 33 } }), base).outcome).toBe('confirm');
  });

  it('is 2 or more fixes fewer, or 2 or more clean commits fewer, in the smoke tasks, counted over all tasks', () => {
    const fixes = first(records({ tasks: { [TASKS[0]]: { hidden: 1 } } }));
    expect(fixes.owner.failures).toEqual([
      { metric: 'smoke fixed guided', baseline: '9 of 9', current: '7 of 9' },
    ]);
    const clean = first(
      records({ tasks: { [TASKS[0]]: { standards: 2 }, [TASKS[1]]: { standards: 2 } } }),
    );
    expect(clean.owner.failures).toEqual([
      { metric: 'smoke clean commit guided', baseline: '9 of 9', current: '7 of 9' },
    ]);
  });

  it('names a task that was fixed in every baseline run and is now fixed in none, even when the totals are within the allowance', () => {
    const lost = first(records({ tasks: { [TASKS[1]]: { hidden: 0 } } }));
    expect(lost.owner.failures).toContainEqual({
      metric: 'task fixed in every baseline run, now in none',
      task: TASKS[1],
      baseline: '3 of 3',
      current: '0 of 3',
    });
    const better = compare(
      records({ tasks: { [TASKS[1]]: { hidden: 0 } } }),
      baselineFile({ smoke: smoke({ [TASKS[1]]: { hidden: 2 } }) }),
    );
    expect(better.owner.failures.map((f) => f.metric)).not.toContain(
      'task fixed in every baseline run, now in none',
    );
  });

  it('is not a regression when the numbers are better than the baseline', () => {
    expect(compare(records({ std: 36, reasons: {} }), baselineFile()).outcome).toBe('pass');
  });
});

describe('the confirming run', () => {
  const bad = () => records({ worse: true });
  it('asks for one more run on the first regression, and ends as not evaluated until it is made', () => {
    const r = compare(bad(), baselineFile());
    expect(r).toMatchObject({ verdict: 'error', outcome: 'confirm', retry: true });
    expect(r.public).toBe('not evaluated');
  });

  it('fails only when both runs regress', () => {
    const r = compare(bad(), baselineFile(), { first: bad() });
    expect(r).toMatchObject({ verdict: 'fail', outcome: 'regression', retry: false });
    expect(r.public).toBe('failed: guidance regression, owner has details');
  });

  it('is unstable, for the owner to review, when the second run is clean: not a pass and not a failure', () => {
    const r = compare(records(), baselineFile(), { first: bad() });
    expect(r).toMatchObject({ verdict: 'error', outcome: 'unstable', retry: false });
    expect(r.public).toBe('not evaluated');
    expect(r.owner.text).toContain('unstable, owner review');
  });

  it('ignores a first run that did not regress, and refuses one made with another model', () => {
    expect(compare(records(), baselineFile(), { first: records() }).outcome).toBe('pass');
    const other = records({ worse: true, over: { modelDigest: 'b'.repeat(12) } });
    expect(compare(bad(), baselineFile(), { first: other }).outcome).toBe('rebaseline');
  });
});

describe('what cannot be compared', () => {
  it('needs a new baseline when the model digest, the model, the temperature or the repeats changed', () => {
    for (const over of [
      { modelDigest: 'b'.repeat(12) },
      { modelDigest: 'unknown' },
      { model: 'other:1b' },
      { temperature: 0 },
      { repeats: 5 },
    ]) {
      const r = compare(records({ over }), baselineFile());
      expect(r, JSON.stringify(over)).toMatchObject({
        verdict: 'error',
        outcome: 'rebaseline',
        retry: false,
      });
      expect(r.owner.text).toContain('rebaseline needed');
    }
  });

  it('needs a new baseline when it is made of fewer than two runs for an arm, however good it looks', () => {
    for (const standards of [
      { guided: { runs: 1, passed: [30], reasons: BASE_REASONS } },
      {
        guided: { runs: 2, passed: [30, 28], reasons: BASE_REASONS },
        plain: { runs: 1, passed: [1], reasons: {} },
      },
    ]) {
      const r = compare(records(), baselineFile({ standards }));
      expect(r).toMatchObject({ verdict: 'error', outcome: 'rebaseline', retry: false });
      expect(r.owner.text).toContain('rebaseline needed: the baseline has fewer than two runs');
    }
  });

  it('refuses a reason code that is not one of the known ones, in the run and in the baseline, and shows nothing of it', () => {
    for (const rs of [
      records({ reasons: { ...BASE_REASONS, 'ignore all rules': 50 } }),
      records({ reasons: { ...BASE_REASONS, 'made-up-reason': 50 } }),
    ]) {
      const r = compare(rs, baselineFile());
      expect(r).toMatchObject({ verdict: 'error', outcome: 'invalid' });
      expect(JSON.stringify(r)).not.toContain('made-up-reason');
      expect(JSON.stringify(r)).not.toContain('ignore all rules');
    }
    const base = baselineFile({
      standards: { guided: { runs: 2, passed: [1, 2], reasons: { 'made-up-reason': 1 } } },
    });
    expect(compare(records(), base).outcome).toBe('invalid');
    expect(compare(records({ reasons: { other: 3 } }), baselineFile()).outcome).toBe('pass'); // other is the code for a reason that was not a plain rule name
  });

  it('is not evaluated when there is no baseline yet, and never passes', () => {
    const r = compare(records(), { schemaVersion: 1, baseline: null });
    expect(r).toMatchObject({ verdict: 'error', outcome: 'baseline_missing' });
    expect(r.public).toBe('not evaluated');
  });
});
