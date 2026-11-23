// One line of JSON for one run of the standards evaluation, for a file outside the repository: the record of kind `standards` that the evaluation gate
// reads. It holds numbers, the names of the rules that were broken, and the facts of the run, and nothing a model wrote: no output, no case id, no text.
const FULL = /^[a-z][a-z0-9-]{1,60}$/;
const MODEL = /^[A-Za-z0-9._:/-]{1,80}$/;
const DIGEST = /^[A-Za-z0-9]{1,64}$/;

/** The rule name of a reason such as `pr: pr-testing-few-checks` or `commit: wrong-type (a instead of b)`; anything that is not a plain rule name is `other`. */
export function reasonCode(reason) {
  if (typeof reason !== 'string') return 'other';
  const named =
    /^[a-z]+(?: \d+)?: (\S+)/.exec(reason)?.[1] ?? (/^\S+$/.test(reason) ? reason : undefined);
  const code = named?.replace(/[^a-z0-9-]/g, '-');
  return code !== undefined && FULL.test(code) ? code : 'other';
}

const bad = (why) => {
  throw new Error(`results line: ${why}`);
};

/**
 * The line for one run. `arms` is { guided?, plain? }, each { per: passes of each repeat, reasonCount: { reason: times }, cases: cases in a repeat }.
 * `guidance`, when given, is { standardsBlock, template, skill }, the fingerprints of the guidance that the guided arm was given.
 * Answers { schemaVersion, kind: 'standards', date, model, modelDigest, temperature, repeats, arms: { <arm>: { passed, total } }, perRepeat, reasons, guidance? }.
 */
export function standardsLine({ arms, model, modelDigest, temperature, repeats, date, guidance }) {
  if (typeof model !== 'string' || !MODEL.test(model)) bad('not a model name');
  if (typeof modelDigest !== 'string' || !DIGEST.test(modelDigest)) bad('not a digest');
  if (typeof temperature !== 'number' || !(temperature >= 0 && temperature <= 2))
    bad('the temperature is out of range');
  if (!Number.isInteger(repeats) || repeats < 1 || repeats > 5) bad('the repeats are out of range');
  if (
    typeof date !== 'string' ||
    !/^\d{4}-\d{2}-\d{2}T/.test(date) ||
    Number.isNaN(Date.parse(date))
  )
    bad('the date is not a date');
  if (guidance !== undefined) {
    const keys = ['skill', 'standardsBlock', 'template'];
    const given =
      guidance !== null && typeof guidance === 'object' && !Array.isArray(guidance)
        ? Object.keys(guidance).sort()
        : [];
    if (
      JSON.stringify(given) !== JSON.stringify(keys) ||
      keys.some((k) => !/^[0-9a-f]{40}$/.test(guidance[k]))
    )
      bad('the guidance must be three full hashes');
  }
  const names = Object.keys(arms ?? {});
  if (names.length === 0 || names.some((n) => n !== 'guided' && n !== 'plain'))
    bad('the arms must be guided and plain');
  const out = {
    schemaVersion: 1,
    kind: 'standards',
    date,
    model,
    modelDigest,
    temperature,
    repeats,
    arms: {},
    perRepeat: {},
    reasons: {},
    ...(guidance === undefined ? {} : { guidance: { ...guidance } }),
  };
  for (const name of names) {
    const { per, reasonCount, cases } = arms[name];
    if (!Number.isInteger(cases) || cases < 1) bad('the number of cases is not valid');
    if (!Array.isArray(per) || per.length !== repeats)
      bad('the passes of each repeat are not valid');
    for (const n of per)
      if (!Number.isInteger(n) || n < 0 || n > cases) bad('a count of passes is not valid');
    out.arms[name] = { passed: per.reduce((a, b) => a + b, 0), total: cases * repeats };
    out.perRepeat[name] = [...per];
    const counts = {};
    for (const [reason, times] of Object.entries(reasonCount ?? {})) {
      if (!Number.isInteger(times) || times < 1) continue;
      const code = reasonCode(reason);
      counts[code] = (counts[code] ?? 0) + times;
    }
    out.reasons[name] = counts;
  }
  return out;
}
