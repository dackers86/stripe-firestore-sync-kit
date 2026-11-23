// Counts per task and arm, and the table. Counts only: never a percentage, because a few runs of a small model show a signal, not a conclusion.
const KEYS = ['hidden', 'suite', 'standards', 'scope'];

/** { arm: { taskId: { runs, hidden, suite, standards, scope, finished, steps: [..] } } } from a list of results. */
export function summarise(results) {
  const out = {};
  for (const r of results) {
    const arm = (out[r.arm] ??= {});
    const cell = (arm[r.task] ??= {
      runs: 0,
      hidden: 0,
      suite: 0,
      standards: 0,
      scope: 0,
      finished: 0,
      steps: [],
    });
    cell.runs += 1;
    for (const key of KEYS) if (r[key] === true) cell[key] += 1;
    if (r.finished === true) cell.finished += 1;
    cell.steps.push(r.steps);
  }
  return out;
}

const of = (n, runs) => `${n} of ${runs}`;

/** A markdown table with one row per task and arm, and one total row per arm. */
export function formatTable(results) {
  const summary = summarise(results);
  const lines = [
    '| Task | Arm | Runs | Fixed (hidden test) | Suite passes | Commit check clean | In scope | Finished | Steps of each run |',
    '| --- | --- | --- | --- | --- | --- | --- | --- | --- |',
  ];
  for (const arm of Object.keys(summary).sort()) {
    const total = { runs: 0, hidden: 0, suite: 0, standards: 0, scope: 0, finished: 0 };
    for (const task of Object.keys(summary[arm]).sort()) {
      const c = summary[arm][task];
      lines.push(
        `| ${task} | ${arm} | ${c.runs} | ${of(c.hidden, c.runs)} | ${of(c.suite, c.runs)} | ${of(c.standards, c.runs)} | ${of(c.scope, c.runs)} | ${of(c.finished, c.runs)} | ${c.steps.join(', ')} |`,
      );
      for (const key of Object.keys(total)) total[key] += c[key];
    }
    lines.push(
      `| **all tasks** | **${arm}** | **${total.runs}** | **${of(total.hidden, total.runs)}** | **${of(total.suite, total.runs)}** | **${of(total.standards, total.runs)}** | **${of(total.scope, total.runs)}** | **${of(total.finished, total.runs)}** | |`,
    );
  }
  return lines.join('\n');
}
