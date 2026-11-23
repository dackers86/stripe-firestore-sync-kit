// Standards eval runner. node evals/standards/run.mjs --agent reference|sloppy|real [--model-cmd 'COMMAND ARGS'] [--label NAME] [--arm plain|guided|both] [--repeats 3] [--ollama MODEL] [--temperature 0-2] [--results-line FILE] [--cases r1,h2] [--check]
// reference and sloppy are deterministic and free; real runs the model command line you supply (--model-cmd or EVAL_MODEL_CMD); --check gates the two baselines against baselines/baseline.json (exit 1 on regression).
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import {
  reference,
  sloppy,
  buildPrompt,
  modelCommand,
  ollamaAsk,
  guidedGuidance,
  guidanceShas,
} from './agents.mjs';
import { ollamaDigest } from '../agent-tasks/lib/agent.mjs';
import { appendResultsLine, assertOutsideRepository } from '../agent-tasks/lib/results-line.mjs';
import { standardsLine } from './results.mjs';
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
const label = opt('label', 'model');
const armOption = opt('arm', 'plain');
const repeats = Number(opt('repeats', 3));
const resultsLine = opt('results-line', undefined);
const ollama = opt('ollama', undefined);
const temperatureText = opt('temperature', undefined);
const stop = (message) => {
  console.error(message);
  process.exit(2);
};
const temperature = temperatureText === undefined ? undefined : Number(temperatureText);
if (!['plain', 'guided', 'both'].includes(armOption)) stop('--arm must be plain, guided or both');
if (temperature !== undefined && !(temperature >= 0 && temperature <= 2))
  stop('--temperature must be a number from 0 to 2');
if (ollama !== undefined && opt('model-cmd', undefined) !== undefined)
  stop('use --ollama or --model-cmd, not both');
if (ollama !== undefined && temperature === undefined)
  stop('--ollama needs --temperature, so that the run states it');
if (resultsLine !== undefined && temperature === undefined)
  stop('--results-line needs --temperature, the temperature that the run used');
if (resultsLine !== undefined) {
  try {
    assertOutsideRepository(resultsLine, { repo: join(here, '..', '..') });
  } catch (error) {
    stop(error.message);
  }
}
let ask;
try {
  ask =
    ollama === undefined
      ? modelCommand(opt('model-cmd', process.env.EVAL_MODEL_CMD))
      : ollamaAsk({ model: ollama, temperature });
} catch (error) {
  stop(error.message);
}
const model = ollama ?? label;
const guidance = guidedGuidance;
const fingerprints = armOption === 'plain' ? undefined : guidanceShas();
const outDir = join(tmpdir(), 'standards-eval-results');
const measured = {};
for (const arm of armOption === 'both' ? ['guided', 'plain'] : [armOption]) {
  const text = arm === 'guided' ? guidance() : '';
  const per = [];
  const reasonCount = {};
  const detail = [];
  for (let k = 1; k <= repeats; k++) {
    let pass = 0;
    await Promise.all(
      cases.map(async (c) => {
        const r = await ask(buildPrompt(c, text)).catch((e) => ({
          text: '',
          error: e.message,
        }));
        const g = gradeCase(c, r.text);
        if (g.pass) pass++;
        for (const x of g.reasons) reasonCount[x] = (reasonCount[x] ?? 0) + 1;
        detail.push({
          rep: k,
          case: c.id,
          pass: g.pass,
          reasons: g.reasons,
          ...(args.includes('--save-outputs') ? { output: r.text } : {}),
        });
      }),
    );
    per.push(pass);
    console.log(`repeat ${k}: ${pass}/${cases.length}`);
  }
  console.log(
    `${model} (${arm}): passes per repeat ${per.join(', ')} of ${cases.length}; top failure reasons:`,
  );
  for (const [r, n] of Object.entries(reasonCount)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 8))
    console.log(`  ${n} x ${r}`);
  mkdirSync(outDir, { recursive: true });
  const outFile = join(
    outDir,
    `${model.replace(/[^A-Za-z0-9._-]/g, '-')}-${arm}-${opt('tag', 'run')}-${new Date().toISOString().slice(0, 10)}.json`,
  );
  writeFileSync(
    outFile,
    JSON.stringify({ model, arm, repeats, per, reasonCount, detail }, null, 1),
  );
  console.log(`saved ${outFile}`);
  measured[arm] = { per, reasonCount, cases: cases.length };
}
if (resultsLine !== undefined) {
  try {
    const modelDigest = ollama === undefined ? 'unknown' : await ollamaDigest({ model: ollama });
    appendResultsLine(
      resultsLine,
      standardsLine({
        arms: measured,
        ...(fingerprints === undefined ? {} : { guidance: fingerprints }),
        model,
        modelDigest,
        temperature,
        repeats,
        date: new Date().toISOString(),
      }),
    );
  } catch (error) {
    stop(error.message);
  }
}
