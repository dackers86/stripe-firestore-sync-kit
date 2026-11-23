// Reading the records of a gate run and a baseline file: every number and every name is checked before anything is compared, and anything that is not
// as it should be throws Invalid with a message that this code wrote, never text from the input.

import { STANDARDS_REASON_CODES } from './evals-gate-standards-reasons.mjs';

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

function checkReasons(reasons) {
  if (!isObject(reasons)) bad('the reasons are missing');
  const out = {};
  for (const [code, count] of Object.entries(reasons)) {
    if (code !== 'other' && !STANDARDS_REASON_CODES.includes(code))
      bad('a reason code is not known');
    if (!isCount(count) || count > 100_000) bad('a reason count is not valid');
    out[code] = count;
  }
  return out;
}

function checkStandards(rec) {
  const guided = isObject(rec.arms) ? rec.arms.guided : undefined;
  if (
    !isObject(guided) ||
    !isCount(guided.passed) ||
    !Number.isInteger(guided.total) ||
    guided.total < 1 ||
    guided.passed > guided.total
  )
    bad('the standards counts are not valid');
  const reasons = isObject(rec.reasons) ? rec.reasons.guided : undefined;
  return { passed: guided.passed, total: guided.total, reasons: checkReasons(reasons) };
}

/** One arm of the standards numbers of a baseline: how many runs, the passes of each, and for each reason the largest count of any of the runs. */
function checkBaselineArm(arm) {
  if (!isObject(arm) || !Number.isInteger(arm.runs) || arm.runs < 1 || arm.runs > 50)
    bad('the baseline standards have no valid runs');
  if (!Array.isArray(arm.passed) || arm.passed.length !== arm.runs || !arm.passed.every(isCount))
    bad('the baseline passes are not valid');
  return { runs: arm.runs, passed: [...arm.passed], reasons: checkReasons(arm.reasons) };
}

function checkBaselineStandards(standards) {
  if (!isObject(standards)) bad('the baseline standards are missing');
  return {
    guided: checkBaselineArm(standards.guided),
    ...(standards.plain === undefined ? {} : { plain: checkBaselineArm(standards.plain) }),
  };
}

const HASH = /^[0-9a-f]{40}$/;
function checkGuidance(guidance) {
  const keys = ['skill', 'standardsBlock', 'template'];
  if (!isObject(guidance) || JSON.stringify(Object.keys(guidance).sort()) !== JSON.stringify(keys))
    bad('the baseline guidance is not valid');
  if (keys.some((k) => typeof guidance[k] !== 'string' || !HASH.test(guidance[k])))
    bad('the baseline guidance is not valid');
  return {
    skill: guidance.skill,
    standardsBlock: guidance.standardsBlock,
    template: guidance.template,
  };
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
    standards: checkStandards(by.standards),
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
    guidance: checkGuidance(b.guidance),
    standards: checkBaselineStandards(b.standards),
    smoke: checkTasks(b.smoke),
  };
}
