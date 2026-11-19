// Standards eval runner. node evals/standards/run.mjs --agent reference|sloppy [--cases r1,h2] [--check] [--regrade FILE]
// reference and sloppy are deterministic and free; --check gates the two baselines against baselines/baseline.json (exit 1 on regression).
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { reference, sloppy } from './agents.mjs';
import { gradeCase } from './grade.mjs';
const here = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const opt = (n, d) => {
  const i = args.indexOf(`--${n}`);
  return i >= 0 ? args[i + 1] : d;
};
const all = JSON.parse(readFileSync(join(here, 'cases.json'), 'utf8')).cases;
const only = opt('cases', null)?.split(',');
const cases = all.filter((c) => !only || only.includes(c.id));

function runDeterministic(fn) {
  return cases.map((c, i) => ({ c, ...gradeCase(c, fn(c, i)) }));
}
if (args.includes('--check')) {
  const base = JSON.parse(readFileSync(join(here, 'baselines', 'baseline.json'), 'utf8'));
  const ref = runDeterministic(reference).filter((r) => r.pass).length,
    slo = runDeterministic(sloppy).filter((r) => r.pass).length;
  console.log(
    `reference ${ref}/${cases.length} (baseline ${base.reference}); sloppy ${slo}/${cases.length} (baseline ${base.sloppy})`,
  );
  const bad = ref < base.reference || slo > base.sloppy;
  console.log(
    bad
      ? 'REGRESSION: the reference agent must pass its baseline and the sloppy agent must not pass more than its baseline'
      : 'baseline gate: PASS',
  );
  process.exit(bad ? 1 : 0);
}
if (opt('regrade', null)) {
  // re-apply the CURRENT grader to saved outputs: no model call
  const d = JSON.parse(readFileSync(opt('regrade'), 'utf8'));
  const byId = Object.fromEntries(all.map((c) => [c.id, c]));
  const per = {};
  const reasons = {};
  for (const x of d.detail) {
    if (x.output === undefined) {
      console.error('this file has no saved outputs (run with --save-outputs)');
      process.exit(2);
    }
    const g = gradeCase(byId[x.case], x.output);
    per[x.rep] = (per[x.rep] ?? 0) + (g.pass ? 1 : 0);
    for (const r of g.reasons) reasons[r] = (reasons[r] ?? 0) + 1;
  }
  console.log(
    `regraded ${opt('regrade')}: passes per repeat ${Object.values(per).join(', ')} of ${all.length} (was ${d.per.join(', ')}); reasons: ${JSON.stringify(reasons)}`,
  );
  process.exit(0);
}
const agent = opt('agent', 'reference');
if (agent !== 'real') {
  const res = runDeterministic(agent === 'sloppy' ? sloppy : reference);
  for (const r of res)
    console.log(`${r.pass ? 'PASS' : 'FAIL'} ${r.c.id} ${r.pass ? '' : r.reasons.join('; ')}`);
  console.log(`${agent}: ${res.filter((r) => r.pass).length}/${res.length} passed`);
  process.exit(0);
}
