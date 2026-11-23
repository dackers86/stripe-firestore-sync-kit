// The comparison of a gate run with its baseline: pure, with no file, no network and nothing started. It answers a verdict, one public line, and a
// detail for the owner. Only the verdict and the public line may leave the host: the public line is one of three fixed strings, and nothing from a
// record, an id, a count, a reason or a link is in it. The detail for the owner names the failing metrics with their counts, the public task ids
// and the names of the rules a commit broke (from a fixed list), and the command to reproduce; it never holds what a model said.
//
// A gate run is a list of records, each { kind, model, modelDigest, temperature, repeats, arms, reasons? }:
//   kind 'standards'  arms.guided = { passed, total }, reasons.guided = { <reason code>: count }   the standards evaluation (12 cases, 3 repeats)
//   kind 'smoke'      arms.guided = { <task id>: cell }                                              the nine public tasks
//   kind 'heldout'    arms.guided = { <task id>: cell }                                              optional; counted for the owner only, never named
// where cell = { runs, hidden, suite, standards, scope, finished, reasons } is the counts line of one task, as the results file of a run has it.
// The baseline file is { schemaVersion: 1, baseline: null | { model, modelDigest, temperature, repeats, guidance, standards, smoke } }; null means no baseline
// yet. baseline.standards.<arm> = { runs, passed, reasons } holds at least two runs, and for each reason the largest count of any of them.
//
// Rules: a reason of the guided arm may not rise by more than 10 over the baseline's count for it (a reason that is not there counts as 0, and a reason
// that is not on the list of known codes is refused); the number of cases that pass is recorded and never used to reject, because it moves by a case or two
// between identical runs; the smoke fixes and the smoke clean commits are each at least the baseline's minus 1, counted over all tasks; and a task that was
// fixed in every baseline run and is now fixed in none is a named failure. The first regression asks for one more run (verdict error, retry true); it fails
// only if that run regresses too; a clean second run is unstable, for the owner to review. A changed model, model digest, temperature or number of
// repeats, or a baseline of fewer than two runs for an arm, needs a new baseline. Only a clean run passes.

import { Invalid, assemble, assembleBaseline, bad } from './evals-gate-records.mjs';
import { REASON_CODES } from './evals-gate-reasons.mjs';

export { REASON_CODES };

export const TOLERANCE = { reason: 10, smoke: 1 };

export const PUBLIC_LINES = {
  pass: 'passed',
  fail: 'failed: guidance regression, owner has details',
  error: 'not evaluated',
};

/** The one public line for a verdict: anything that is not exactly `pass` or `fail` is not evaluated. */
export const publicLine = (verdict) =>
  verdict === 'pass'
    ? PUBLIC_LINES.pass
    : verdict === 'fail'
      ? PUBLIC_LINES.fail
      : PUBLIC_LINES.error;

const PUBLIC_TASK = /^t0[1-9]-[a-z0-9-]{3,50}$/;
const SHA = /^[0-9a-f]{40}$/;
const OUTSIDE = 'a task outside the public set';

const sum = (tasks, ids, key) => ids.reduce((n, id) => n + tasks[id][key], 0);
const ofTotal = (a, b) => `${String(a)} of ${String(b)}`;
const publicOrOutside = (id) => (PUBLIC_TASK.test(id) ? id : OUTSIDE);

/** What got worse than the baseline allows. Throws Invalid when the two cannot be compared for lack of a task or an unequal count of runs. */
function failures(cur, base) {
  const ids = Object.keys(base.smoke);
  for (const id of ids) {
    if (cur.smoke[id] === undefined) bad('a baseline task is missing from the run');
    if (cur.smoke[id].runs !== base.smoke[id].runs) bad('a task has another number of runs');
  }
  const out = [];
  const reasons = new Set([
    ...Object.keys(cur.standards.reasons),
    ...Object.keys(base.standards.guided.reasons),
  ]);
  for (const code of [...reasons].sort()) {
    const was = base.standards.guided.reasons[code] ?? 0;
    const now = cur.standards.reasons[code] ?? 0;
    if (now - was > TOLERANCE.reason) {
      out.push({ metric: `reason ${code} guided`, baseline: String(was), current: String(now) });
    }
  }
  const runs = sum(base.smoke, ids, 'runs');
  for (const [metric, key] of [
    ['smoke fixed guided', 'hidden'],
    ['smoke clean commit guided', 'standards'],
  ]) {
    const b = sum(base.smoke, ids, key);
    const c = sum(cur.smoke, ids, key);
    if (c < b - TOLERANCE.smoke)
      out.push({ metric, baseline: ofTotal(b, runs), current: ofTotal(c, runs) });
  }
  for (const id of ids) {
    const b = base.smoke[id];
    const c = cur.smoke[id];
    if (b.hidden === b.runs && c.hidden === 0) {
      out.push({
        metric: 'task fixed in every baseline run, now in none',
        task: publicOrOutside(id),
        baseline: ofTotal(b.hidden, b.runs),
        current: ofTotal(c.hidden, c.runs),
      });
    }
  }
  return out;
}

const sameSetup = (a, b) =>
  a.model === b.model &&
  a.modelDigest === b.modelDigest &&
  a.modelDigest !== 'unknown' &&
  a.temperature === b.temperature &&
  a.repeats === b.repeats;

function changedSetup(a, b) {
  const names = [];
  if (a.model !== b.model) names.push('the model');
  if (a.modelDigest !== b.modelDigest || a.modelDigest === 'unknown')
    names.push('the model digest');
  if (a.temperature !== b.temperature) names.push('the temperature');
  if (a.repeats !== b.repeats) names.push('the repeats');
  return names;
}

const codeOf = (reason) => (REASON_CODES.includes(reason) ? reason : 'other');

function reproduce(facts, context) {
  const head = context?.headSha ?? context?.guidanceSha;
  const sha = typeof head === 'string' && SHA.test(head) ? ` --guidance-from ${head}` : '';
  return `node evals/agent-tasks/run.mjs --agent local --model ${facts.model}${sha} --temperature ${String(facts.temperature)} --repeats ${String(facts.repeats)}`;
}

function taskLines(cur, base) {
  const lines = [];
  for (const id of Object.keys(base.smoke)) {
    const b = base.smoke[id];
    const c = cur.smoke[id];
    if (c.hidden >= b.hidden && c.standards >= b.standards && c.reasons.length === 0) continue;
    const codes = [...new Set(c.reasons.map(codeOf))];
    lines.push(
      `task ${publicOrOutside(id)}: fixed ${ofTotal(c.hidden, c.runs)} (baseline ${ofTotal(b.hidden, b.runs)}), clean commit ${ofTotal(c.standards, c.runs)} (baseline ${ofTotal(b.standards, b.runs)})${codes.length > 0 ? `; reasons: ${codes.join(', ')}` : ''}`,
    );
  }
  return lines;
}

/** The reasons of the guided arm with their counts, the most frequent first, for the owner. */
function reasonLine(cur) {
  const listed = Object.entries(cur.standards.reasons)
    .filter(([, n]) => n > 0)
    .sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1));
  return listed.length === 0
    ? []
    : [`guided reasons: ${listed.map(([code, n]) => `${code} ${String(n)}`).join(', ')}`];
}

function heldoutCounts(heldout) {
  const cells = Object.values(heldout);
  return {
    guided: {
      tasks: cells.length,
      runs: cells.reduce((n, c) => n + c.runs, 0),
      fixed: cells.reduce((n, c) => n + c.hidden, 0),
      cleanCommit: cells.reduce((n, c) => n + c.standards, 0),
    },
  };
}

function finish(verdict, outcome, retry, owner, heldout) {
  return {
    verdict,
    outcome,
    retry,
    public: publicLine(verdict),
    owner,
    ...(heldout === undefined ? {} : { heldout }),
  };
}

const ownerOf = (outcome, lines, fails = []) => ({
  text: [`evals gate: ${outcome}`, ...lines].join('\n'),
  failures: fails,
});

/**
 * Compares a gate run with the baseline. `first` is the records of an earlier run of the same guidance that regressed (the confirming run is this
 * one); `context.headSha` (or `guidanceSha`) is the commit under test, and `context.pr` its pull request number, for the owner's text; the rest of the context is not used. Answers
 * { verdict: pass | fail | error, outcome, retry, public, owner: { text, failures }, heldout? }.
 */
export function compare(records, baselineFile, { first, context } = {}) {
  let cur;
  let base;
  let firstRun;
  try {
    cur = assemble(records);
    base = assembleBaseline(baselineFile);
    if (first !== undefined) firstRun = assemble(first);
  } catch (error) {
    if (!(error instanceof Invalid)) throw error;
    return finish(
      'error',
      'invalid',
      false,
      ownerOf('invalid', [`the gate input is not valid: ${error.message}`]),
    );
  }
  const heldout = cur.heldout === undefined ? undefined : heldoutCounts(cur.heldout);
  const heldoutLine =
    heldout === undefined
      ? []
      : [
          `held-out guided: ${ofTotal(heldout.guided.fixed, heldout.guided.runs)} fixed, ${ofTotal(heldout.guided.cleanCommit, heldout.guided.runs)} clean commits, ${String(heldout.guided.tasks)} tasks`,
        ];
  if (base === null) {
    return finish(
      'error',
      'baseline_missing',
      false,
      ownerOf('baseline_missing', [
        'no baseline yet: take one from two runs on main and change evals/gate/baseline.json in a pull request that says why',
        ...heldoutLine,
      ]),
      heldout,
    );
  }
  if (Object.values(base.standards).some((arm) => arm.runs < 2)) {
    return finish(
      'error',
      'rebaseline',
      false,
      ownerOf('rebaseline', [
        'rebaseline needed: the baseline has fewer than two runs for an arm, so the size of the noise is not known',
        ...heldoutLine,
      ]),
      heldout,
    );
  }
  for (const run of [cur, ...(firstRun === undefined ? [] : [firstRun])]) {
    if (!sameSetup(run.facts, base.facts)) {
      return finish(
        'error',
        'rebaseline',
        false,
        ownerOf('rebaseline', [
          `rebaseline needed: ${changedSetup(run.facts, base.facts).join(', ')} changed since the baseline`,
          ...heldoutLine,
        ]),
        heldout,
      );
    }
  }
  let now;
  let before;
  try {
    now = failures(cur, base);
    before = firstRun === undefined ? [] : failures(firstRun, base);
  } catch (error) {
    if (!(error instanceof Invalid)) throw error;
    return finish(
      'error',
      'invalid',
      false,
      ownerOf('invalid', [`the gate input is not valid: ${error.message}`]),
    );
  }
  const prLine =
    Number.isInteger(context?.pr) && context.pr > 0 ? [`pull request ${String(context.pr)}`] : [];
  const detail = (fails) => [
    ...prLine,
    ...fails.map(
      (f) =>
        `${f.metric}${f.task === undefined ? '' : ` (${f.task})`}: baseline ${f.baseline}, now ${f.current}`,
    ),
    ...reasonLine(cur),
    ...taskLines(cur, base),
    ...heldoutLine,
    `to reproduce: ${reproduce(cur.facts, context)}`,
  ];
  if (now.length === 0 && before.length === 0) {
    return finish('pass', 'pass', false, ownerOf('pass', heldoutLine), heldout);
  }
  if (now.length === 0) {
    return finish(
      'error',
      'unstable',
      false,
      ownerOf('unstable', [
        'unstable, owner review: the first run regressed and the confirming run did not',
        ...before.map((f) => `first run: ${f.metric}: baseline ${f.baseline}, now ${f.current}`),
        ...heldoutLine,
      ]),
      heldout,
    );
  }
  if (before.length === 0) {
    return finish(
      'error',
      'confirm',
      true,
      ownerOf(
        'confirm',
        ['regression on the first run: one confirming run is needed', ...detail(now)],
        now,
      ),
      heldout,
    );
  }
  return finish(
    'fail',
    'regression',
    false,
    ownerOf('regression', ['regression on two runs', ...detail(now)], now),
    heldout,
  );
}
