// Reading the records of a gate run and a baseline file: every number and every name is checked before anything is compared, and anything that is not
// as it should be throws Invalid with a message that this code wrote, never text from the input.

export const MODEL = /^[A-Za-z0-9._:/-]{1,80}$/;
export const DIGEST = /^[A-Za-z0-9]{1,64}$/;

export class Invalid extends Error {}
export const bad = (why) => {
  throw new Invalid(why);
};
const isCount = (n) => Number.isInteger(n) && n >= 0;
const isObject = (o) => typeof o === 'object' && o !== null && !Array.isArray(o);

function checkFacts(f) {
  if (!isObject(f)) bad('the facts of a run are missing');
  if (typeof f.model !== 'string' || !MODEL.test(f.model)) bad('the model name is not valid');
  if (typeof f.modelDigest !== 'string' || !DIGEST.test(f.modelDigest))
    bad('the model digest is not valid');
  if (typeof f.temperature !== 'number' || !(f.temperature >= 0 && f.temperature <= 2))
    bad('the temperature is not valid');
  if (!Number.isInteger(f.repeats) || f.repeats < 1 || f.repeats > 5)
    bad('the repeats are not valid');
  return {
    model: f.model,
    modelDigest: f.modelDigest,
    temperature: f.temperature,
    repeats: f.repeats,
  };
}

function checkCell(c) {
  if (!isObject(c) || !Number.isInteger(c.runs) || c.runs < 1 || c.runs > 50)
    bad('a task has no valid runs');
  for (const key of ['hidden', 'suite', 'standards', 'scope', 'finished']) {
    if (!isCount(c[key]) || c[key] > c.runs) bad('a task count is not valid');
  }
  const reasons = Array.isArray(c.reasons)
    ? c.reasons.filter((r) => typeof r === 'string').slice(0, 20)
    : [];
  return {
    runs: c.runs,
    hidden: c.hidden,
    suite: c.suite,
    standards: c.standards,
    scope: c.scope,
    finished: c.finished,
    reasons,
  };
}

function checkTasks(arms) {
  const guided = isObject(arms) ? arms.guided : undefined;
  if (!isObject(guided) || Object.keys(guided).length === 0) bad('the guided arm has no tasks');
  return Object.fromEntries(Object.entries(guided).map(([id, cell]) => [id, checkCell(cell)]));
}

function checkStandards(arms) {
  const guided = isObject(arms) ? arms.guided : undefined;
  if (
    !isObject(guided) ||
    !isCount(guided.passed) ||
    !Number.isInteger(guided.total) ||
    guided.total < 1 ||
    guided.passed > guided.total
  )
    bad('the standards counts are not valid');
  return { passed: guided.passed, total: guided.total };
}

/** The numbers of one gate run, from its records: { facts, standards, smoke, heldout? }. Throws Invalid for anything that is not as it should be. */
export function assemble(recs) {
  if (!Array.isArray(recs) || recs.length === 0) bad('there are no records');
  const by = {};
  for (const rec of recs) {
    if (!isObject(rec) || !['standards', 'smoke', 'heldout'].includes(rec.kind))
      bad('a record has no valid kind');
    if (by[rec.kind] !== undefined) bad('a kind of record is given twice');
    by[rec.kind] = rec;
  }
  if (by.standards === undefined || by.smoke === undefined)
    bad('the standards or the smoke records are missing');
  const facts = checkFacts(by.standards);
  for (const rec of Object.values(by)) {
    const f = checkFacts(rec);
    if (JSON.stringify(f) !== JSON.stringify(facts))
      bad('the records were not made with the same setup');
  }
  const out = {
    facts,
    standards: checkStandards(by.standards.arms),
    smoke: checkTasks(by.smoke.arms),
  };
  if (by.heldout !== undefined) out.heldout = checkTasks(by.heldout.arms);
  return out;
}

export function assembleBaseline(file) {
  if (!isObject(file) || file.schemaVersion !== 1) bad('the baseline file is not version 1');
  if (file.baseline === null) return null;
  const b = file.baseline;
  if (!isObject(b)) bad('the baseline is not valid');
  return {
    facts: checkFacts(b),
    standards: checkStandards(b.standards),
    smoke: checkTasks(b.smoke),
  };
}
