import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { withoutGitEnv } from '../scripts/git-env.mjs';

const dir = new URL('../.github/workflows/', import.meta.url);
const names = readdirSync(dir)
  .filter((f) => f.endsWith('.yml'))
  .sort();
const text = Object.fromEntries(names.map((n) => [n, readFileSync(new URL(n, dir), 'utf8')]));
const wf = Object.fromEntries(names.map((n) => [n, parse(text[n])]));
// the YAML key `on` is read as the boolean true by some parsers, so read both
const triggers = (n) => Object.keys(wf[n].on ?? wf[n][true] ?? {}).sort();
const steps = (n, job) => wf[n].jobs[job].steps;
const runText = (n) =>
  Object.values(wf[n].jobs)
    .flatMap((j) => j.steps.map((s) => s.run ?? ''))
    .join('\n');

describe('every workflow', () => {
  it('is one of the five that exist, so a new one is looked at here too', () => {
    expect(names).toEqual([
      'ci.yml',
      'integration-tests.yml',
      'mutation.yml',
      'release.yml',
      'upstream-watch.yml',
    ]);
  });

  it('gives the token read access to the contents and nothing else at the top, and a time limit to every job', () => {
    for (const n of names) {
      // the upstream watch opens issues, and has no other permission
      const allowed =
        n === 'upstream-watch.yml' ? { contents: 'read', issues: 'write' } : { contents: 'read' };
      expect(wf[n].permissions, n).toEqual(allowed);
      for (const [job, def] of Object.entries(wf[n].jobs)) {
        expect(def['timeout-minutes'], `${n} ${job}`).toBeGreaterThan(0);
        expect(def['timeout-minutes'], `${n} ${job}`).toBeLessThanOrEqual(60);
      }
    }
  });

  it('never runs on pull_request_target, and never puts text of a pull request or a branch name into a command', () => {
    for (const n of names) {
      expect(triggers(n), n).not.toContain('pull_request_target');
      expect(runText(n), n).not.toMatch(
        /\$\{\{\s*github\.(event\.(pull_request|issue|comment|head_commit)|head_ref|ref_name)/,
      );
    }
  });

  it('pins every action by a full commit hash and says which version in a comment on the same line', () => {
    for (const n of names) {
      const uses = text[n].split('\n').filter((l) => /^\s*(?:-\s+)?uses:/.test(l));
      expect(uses.length, n).toBeGreaterThan(0);
      for (const line of uses)
        expect(line, `${n}: ${line.trim()}`).toMatch(
          /uses: [\w.-]+\/[\w.-]+@[0-9a-f]{40} # v\d+\.\d+\.\d+$/,
        );
    }
  });

  it('prints neither the environment nor the secrets: no dump of the environment, no trace of commands, no debug switch', () => {
    for (const n of names) {
      expect(text[n], n).not.toMatch(
        /\bprintenv\b|\benv\s*\||^\s*env\s*$|\bset\s+-[a-z]*x|\b(?:ba)?sh\s+-[a-z]*x|toJSON\(\s*(secrets|env)|ACTIONS_(STEP|RUNNER)_DEBUG|\bexport -p\b/m,
      );
    }
  });

  it('uses a secret in one workflow only, the integration one', () => {
    for (const n of names) {
      if (n === 'integration-tests.yml') continue;
      expect(text[n], n).not.toMatch(/\bsecrets\./);
    }
  });
});

describe('the weekly secret scan of the history', () => {
  const job = wf['ci.yml'].jobs['history-scan'];

  it('runs on the weekly schedule only, with the whole history and no installed dependency', () => {
    expect(triggers('ci.yml')).toContain('schedule');
    expect(job.if).toBe("${{ github.event_name == 'schedule' }}");
    const checkout = job.steps.find((s) => String(s.uses).startsWith('actions/checkout'));
    expect(checkout.with['fetch-depth']).toBe(0);
    expect(job.steps.flatMap((s) => s.run ?? [])).toEqual(['npm run scan:history']);
  });
});

describe('the upstream watch', () => {
  it('runs on main only', () => {
    const watch = text['upstream-watch.yml'];
    expect(watch).toMatch(/\n\s{4}if: github\.ref == 'refs\/heads\/main'\n\s{4}runs-on:/);
  });
});

describe('integration-tests.yml', () => {
  const n = 'integration-tests.yml';

  it('starts only on a weekly schedule or by hand, never on a push or a pull request, and runs one at a time', () => {
    expect(triggers(n)).toEqual(['schedule', 'workflow_dispatch']);
    expect(wf[n].on.schedule).toHaveLength(1);
    expect(wf[n].concurrency.group).toBe('integration-tests');
    expect(wf[n].concurrency['cancel-in-progress']).toBe(false);
  });

  it('is switched off by a repository variable, and runs only for the main branch', () => {
    const condition = wf[n].jobs.integration.if;
    expect(condition).toContain("vars.INTEGRATION_CI_ENABLED == 'true'");
    expect(condition).toContain("github.ref == 'refs/heads/main'");
    expect(wf[n].jobs.integration['timeout-minutes']).toBe(45);
  });

  it('checks out main only, without keeping the token, and holds the secret in one step only: the last one, not the job and not the workflow', () => {
    const all = steps(n, 'integration');
    const checkout = all.find((s) => String(s.uses).startsWith('actions/checkout'));
    expect(checkout.with['persist-credentials']).toBe(false);
    expect(checkout.with.ref).toBe('${{ github.event.repository.default_branch }}');
    expect(wf[n].env).toBeUndefined();
    expect(wf[n].jobs.integration.env).toBeUndefined();
    const holders = all.filter((s) => JSON.stringify(s.env ?? {}).includes('secrets.'));
    expect(holders).toHaveLength(1);
    expect(holders[0].run).toContain('npm run test:integration');
    expect(holders[0].env).toEqual({
      STRIPE_TEST_SECRET_KEY: '${{ secrets.STRIPE_TEST_SECRET_KEY }}',
    });
    expect(text[n].match(/secrets\./g)).toHaveLength(1);
  });

  it('refuses a key of the wrong shape before any Stripe call, without printing it, and then runs the suite', () => {
    const last = steps(n, 'integration').find((s) => /test:integration/.test(s.run ?? '')).run;
    expect(last).toMatch(/case "\$STRIPE_TEST_SECRET_KEY" in/);
    expect(last).toMatch(/sk_test_\?\*/);
    expect(last).not.toMatch(/echo[^\n]*\$STRIPE_TEST_SECRET_KEY|echo[^\n]*\$\{STRIPE/);
    expect(last.indexOf('exit 1')).toBeLessThan(last.indexOf('npm run test:integration'));
    expect(last).not.toMatch(/\brk_/); // only the secret test key shape; the restricted shape is a separate, optional change
  });

  it('installs the Stripe CLI at a pinned version and refuses it if its checksum differs', () => {
    const install = steps(n, 'integration').find((s) => /stripe-cli/.test(s.run ?? ''));
    expect(install.run).toMatch(/^version=\d+\.\d+\.\d+$/m);
    expect(install.run).toContain('releases/download/v${version}/');
    expect(install.run).toMatch(/sha256sum -c|sha256sum --check/);
    expect(install.run).toMatch(/[0-9a-f]{64}/);
    expect(install.env).toBeUndefined();
  });

  it('opens or updates one issue when the run fails, from a separate job that holds no secret and can only write issues', () => {
    const report = wf[n].jobs.report;
    expect(report.needs).toBe('integration');
    expect(report.if).toContain("needs.integration.result == 'failure'");
    expect(report.permissions).toEqual({ issues: 'write' });
    const body = report.steps.map((s) => s.run ?? '').join('\n');
    expect(body).toMatch(/gh issue list/);
    expect(body).toMatch(/gh issue comment/);
    expect(body).toMatch(/gh issue create/);
    expect(JSON.stringify(report)).not.toMatch(/secrets\.(?!GITHUB_TOKEN)/);
    expect(body).not.toMatch(/\bgh run view\b|--log|STRIPE/);
  });

  it('keeps the small result file as an artefact, also after a failure, and uploads nothing else', () => {
    const uploads = steps(n, 'integration').filter((s) => /upload-artifact/.test(s.uses ?? ''));
    expect(uploads).toHaveLength(1);
    const [upload] = uploads;
    expect(upload.if).toBe('${{ always() }}');
    expect(upload.uses).toMatch(/^actions\/upload-artifact@[0-9a-f]{40}$/);
    expect(upload.with).toEqual({
      name: 'integration-result',
      path: 'reports/integration-result.json',
      'retention-days': 90,
      'if-no-files-found': 'warn',
    });
    expect(steps(n, 'integration').at(-1)).toBe(upload);
  });
});

describe('ci.yml', () => {
  const n = 'ci.yml';

  it('starts on pushes to main, on pull requests and weekly, so a pull request runs once and not once for its branch and once for the pull request', () => {
    expect(triggers(n)).toEqual(['pull_request', 'push', 'schedule']);
    const on = wf[n].on ?? wf[n][true];
    expect(on.push.branches).toEqual(['main']);
    expect(on.schedule).toHaveLength(1);
  });

  it('cancels the older run of the same ref when a newer one starts', () => {
    expect(wf[n].concurrency).toEqual({
      group: 'ci-${{ github.ref }}',
      'cancel-in-progress': true,
    });
  });

  it('runs the gates on Node 22 and Node 24, both to the end, and writes the health summary and the artifact on every run', () => {
    expect(wf[n].jobs.gates.strategy).toEqual({ 'fail-fast': false, matrix: { node: [22, 24] } });
    const setup = steps(n, 'gates').find((s) => String(s.uses).startsWith('actions/setup-node@'));
    expect(setup.with['node-version']).toBe('${{ matrix.node }}');
    // the branch rule of main requires a check named `gates`: the Node 22 run keeps that name
    expect(wf[n].jobs.gates.name).toBe(
      "${{ matrix.node == 22 && 'gates' || format('gates (Node {0})', matrix.node) }}",
    );
    const upload = steps(n, 'gates').find((s) => s.name === 'Coverage report');
    expect(upload.with.name).toBe('coverage-node-${{ matrix.node }}');
    for (const name of ['Health summary', 'Coverage report']) {
      const step = steps(n, 'gates').find((s) => s.name === name);
      expect(step.if, name).toBe('${{ !cancelled() }}');
    }
  });

  it('checks stale pages on the weekly run only, and the pull request checks on pull requests only, never for Dependabot', () => {
    const stale = steps(n, 'gates').find((s) => s.run === 'npm run okf:check:stale');
    expect(stale.if).toContain("github.event_name == 'schedule'");
    const job = wf[n].jobs['pr-checks'];
    expect(job.if).toContain("github.event_name == 'pull_request'");
    expect(job.if).toContain("github.actor != 'dependabot[bot]'");
    const check = job.steps.at(-1);
    expect(check.run).toBe('node scripts/pr-checks.mjs --base "$BASE_SHA" --head "$HEAD_SHA"');
    expect(Object.keys(check.env).sort()).toEqual([
      'BASE_SHA',
      'EXPECTED_AUTHOR',
      'HEAD_SHA',
      'PR_BODY',
    ]);
  });
});

describe('mutation.yml', () => {
  const n = 'mutation.yml';

  it('runs only on a pull request that changes the source or the tests', () => {
    expect(triggers(n)).toEqual(['pull_request']);
    expect(wf[n].on.pull_request.paths).toEqual(['src/**', 'test/**']);
  });

  it('only reports: the run of the tool cannot fail the job, and stops within its time limit', () => {
    const job = wf[n].jobs.report;
    expect(job['timeout-minutes']).toBeLessThanOrEqual(10);
    const run = job.steps.find((s) => s.id === 'mutation');
    expect(run['continue-on-error']).toBe(true);
    expect(run['timeout-minutes']).toBeLessThan(job['timeout-minutes']);
    expect(run.run).toMatch(/^npm run test:mutation -- --base "\$BASE_SHA" /);
    expect(job.steps.some((s) => String(s.uses).startsWith('actions/upload-artifact'))).toBe(true);
  });

  it('leaves every folder that holds a tracked link out of the copy the tool works in, which it cannot copy', () => {
    const root = new URL('..', import.meta.url);
    const links = execFileSync('git', ['ls-files', '-s'], {
      cwd: root,
      encoding: 'utf8',
      env: withoutGitEnv(),
    })
      .split('\n')
      .filter((line) => line.startsWith('120000'))
      .map((line) => line.split('\t')[1].split('/')[0]);
    const config = JSON.parse(readFileSync(new URL('stryker.config.json', root), 'utf8'));
    expect(links.length).toBeGreaterThan(0);
    for (const folder of links) expect(config.ignorePatterns).toContain(folder);
  });
});
