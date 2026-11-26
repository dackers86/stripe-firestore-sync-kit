// What the saved runs of a block study allow to say about the lines of AGENTS.md. A list of candidates is given only when the runs are large and
// sound enough to tell arms apart; otherwise the answer is the reasons why there is no list. A candidate is a block that was not shown to matter,
// which is not the same as a block that is useless.
import { isDeepStrictEqual } from 'node:util';

/** What is counted of each run. The steps of a run are shown nowhere in the verdict. */
export const COUNTED = ['hidden', 'suite', 'standards', 'scope', 'finished'];
export const MIN_REPEATS = 5;
const NAMES = { hidden: 'fixed', standards: 'commit check', scope: 'in scope' };
/** The facts that every file of one study must share; a count of runs made under different ones means nothing. */
const SHARED = ['model', 'modelDigest', 'temperature', 'harnessSha', 'guidanceSha', 'study'];

const fail = (why) => {
  throw new Error(`verdict: ${why}`);
};

/** The saved runs of several files as one study. Throws when they are no block study, differ in a setting, or hold a run twice. */
export function combineRuns(files) {
  if (!Array.isArray(files) || files.length === 0) fail('no saved run was given');
  for (const file of files) {
    const study = file?.study;
    if (study?.kind !== 'blocks' || !Array.isArray(study.blocks) || study.blocks.length === 0)
      fail('every file must be a saved run of a block study');
    if (!Array.isArray(file.results)) fail('a file holds no runs');
    for (const key of SHARED) {
      if (!isDeepStrictEqual(file[key], files[0][key]))
        fail(`the files differ in ${key}: runs of different settings are not counted together`);
    }
  }
  const rows = files.flatMap((file) => file.results);
  const seen = new Set();
  for (const row of rows) {
    if (typeof row?.task !== 'string' || typeof row.arm !== 'string')
      fail('a run lacks its task or arm');
    const text = JSON.stringify(row);
    if (seen.has(text)) fail('the same run is there twice');
    seen.add(text);
  }
  const { model, modelDigest, temperature, study } = files[0];
  return { model, modelDigest, temperature, blocks: study.blocks, rows };
}

/** { runs, hidden, .. } of the runs of one task in one arm; a run in which the agent failed to run is not one. */
function cell(rows, task, arm) {
  const own = rows.filter((r) => r.task === task && r.arm === arm && r.error === undefined);
  const out = { runs: own.length };
  for (const key of COUNTED) out[key] = own.filter((r) => r[key] === true).length;
  return out;
}

/** The differences between two arms, as `task: check 3 of 5 against 5 of 5`. */
function differences(counts, tasks, arm, against) {
  return tasks.flatMap((task) =>
    COUNTED.filter((key) => counts[task][arm][key] !== counts[task][against][key]).map(
      (key) =>
        `${task}: ${NAMES[key] ?? key} ${String(counts[task][arm][key])} of ${String(counts[task][arm].runs)} against ${String(counts[task][against][key])} of ${String(counts[task][against].runs)}`,
    ),
  );
}

/**
 * The verdict on a study: { listed: false, reasons } or { listed: true, blocks: [{ id, from, to, text, candidate, differs }] }. `tasks` are the ids
 * of every task of the set: a study of a part of them gives no list.
 */
export function verdict({ files, tasks }) {
  const study = combineRuns(files);
  if (!Array.isArray(tasks) || tasks.length === 0) fail('the tasks of the set are needed');
  const arms = ['guided', 'plain', ...study.blocks.map((b) => `minus-${b.id}`)];
  const unknown = study.rows.filter((r) => !tasks.includes(r.task) || !arms.includes(r.arm));
  if (unknown.length > 0) fail('a run is of a task or an arm that the study does not have');
  const counts = Object.fromEntries(
    tasks.map((task) => [
      task,
      Object.fromEntries(arms.map((arm) => [arm, cell(study.rows, task, arm)])),
    ]),
  );
  const sizes = tasks.flatMap((task) => arms.map((arm) => counts[task][arm].runs));
  const reasons = [];
  if (!(study.temperature > 0))
    reasons.push('the temperature is 0, so the repeats of a task and arm are the same run');
  const short = sizes.filter((n) => n < MIN_REPEATS).length;
  if (short > 0)
    reasons.push(
      `${String(short)} of ${String(sizes.length)} pairs of task and arm have fewer than ${String(MIN_REPEATS)} runs without an error`,
    );
  if (new Set(sizes).size > 1)
    reasons.push('the pairs of task and arm do not all have the same number of runs');
  if (study.rows.some((r) => r.error === undefined && !(r.replies?.length > 0)))
    reasons.push('a run was saved without the replies of the model');
  const fixed = tasks.filter(
    (task) => counts[task].guided.hidden * 2 > counts[task].guided.runs,
  ).length;
  if (fixed * 2 < tasks.length)
    reasons.push(
      `the full guidance arm fixes ${String(fixed)} of ${String(tasks.length)} tasks in most of its runs, fewer than half`,
    );
  if (reasons.length === 0 && differences(counts, tasks, 'plain', 'guided').length === 0)
    reasons.push(
      'the arms with and without the guidance never differ, so these tasks cannot show that any block matters',
    );
  if (reasons.length > 0) return { listed: false, reasons };
  return {
    listed: true,
    runs: sizes[0],
    blocks: study.blocks.map(({ id, from, to, text }) => {
      const differs = differences(counts, tasks, `minus-${id}`, 'guided');
      return { id, from, to, text, candidate: differs.length === 0, differs };
    }),
  };
}

/** The verdict as text. */
export function formatVerdict(result) {
  if (!result.listed) {
    return ['No list of lines to remove:', ...result.reasons.map((r) => `- ${r}`)].join('\n');
  }
  const where = (b) => `${b.id}, lines ${String(b.from)} to ${String(b.to)} of AGENTS.md`;
  const candidates = result.blocks.filter((b) => b.candidate);
  const kept = result.blocks.filter((b) => !b.candidate);
  return [
    `Runs of each task and arm: ${String(result.runs)}.`,
    '',
    'Candidates for removal (the counts without the block equal those with all guidance, in every task and check).',
    'A candidate was not shown to matter; that does not prove that it is useless.',
    ...(candidates.length === 0
      ? ['- none']
      : candidates.map((b) => `- ${where(b)}: ${b.text.split('\n')[0]}`)),
    '',
    'Blocks whose removal changed a count:',
    ...(kept.length === 0 ? ['- none'] : kept.map((b) => `- ${where(b)}: ${b.differs.join('; ')}`)),
  ].join('\n');
}
