import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const root = resolve(import.meta.dirname, '..');

/** Steps that only the workflow has: installing the dependencies and writing the weekly health summary into the run page. */
const WORKFLOW_ONLY: readonly string[] = [
  'npm ci',
  'npm run okf:check:stale', // scheduled run only: a page past its date fails the weekly run, not a pull request
  'node scripts/health-report.mjs >> "$GITHUB_STEP_SUMMARY"',
];

/** The commands of `npm run ci`, in order. */
export function scriptSteps(pkg: { scripts: Record<string, string> }): string[] {
  return (pkg.scripts['ci'] ?? '').split(' && ').map((s) => s.trim());
}

/** The commands of the `run:` lines of the gates job, in order, without the steps only the workflow has. */
export function workflowSteps(workflow: string): string[] {
  const start = workflow.indexOf('\n  gates:');
  const end = workflow.indexOf('\n  emulator:');
  const job = workflow.slice(start, end);
  return [...job.matchAll(/^\s+(?:- )?run: (.+)$/gm)]
    .map((m) => (m[1] ?? '').trim())
    .filter((s) => !WORKFLOW_ONLY.includes(s));
}

/** The steps that one list has and the other lacks, each named with the list it is missing from. */
export function differences(script: readonly string[], workflow: readonly string[]): string[] {
  return [
    ...script.filter((s) => !workflow.includes(s)).map((s) => `missing from the workflow: ${s}`),
    ...workflow.filter((s) => !script.includes(s)).map((s) => `missing from npm run ci: ${s}`),
  ];
}

const pkg = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8')) as {
  scripts: Record<string, string>;
};
const workflow = readFileSync(resolve(root, '.github/workflows/ci.yml'), 'utf8');

describe('npm run ci and the gates job of ci.yml run the same steps', () => {
  it('have no step that the other lacks, and run them in the same order', () => {
    const script = scriptSteps(pkg);
    const flow = workflowSteps(workflow);
    expect(script.length).toBeGreaterThan(15);
    expect(differences(script, flow)).toEqual([]);
    expect(flow).toEqual(script);
  });

  it('runs the doctor after the build, as the workflow does', () => {
    const script = scriptSteps(pkg);
    const doctor = script.findIndex((s) => s.includes('npm run doctor'));
    expect(doctor).toBeGreaterThan(script.indexOf('npm run build'));
    expect(script[doctor]).toContain('--no-integration');
  });

  it('names a step on either side that is added or removed', () => {
    const script = scriptSteps(pkg);
    const flow = workflowSteps(workflow);
    expect(differences([...script, 'npm run extra'], flow)).toEqual([
      'missing from the workflow: npm run extra',
    ]);
    expect(differences(script, [...flow, 'npm run extra'])).toEqual([
      'missing from npm run ci: npm run extra',
    ]);
    expect(differences(script.slice(1), flow)).toEqual([
      `missing from npm run ci: ${script[0] ?? ''}`,
    ]);
  });

  it('keeps the steps that only the workflow has out of npm run ci', () => {
    for (const step of WORKFLOW_ONLY) expect(scriptSteps(pkg)).not.toContain(step);
  });
});
