import { readFileSync, readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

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
  it('is one of the files that exist, so a new one is looked at here too', () => {
    expect(names).toEqual(['ci.yml', 'upstream-watch.yml']);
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

  it('uses no secret in any workflow yet: the one secret comes with the integration run', () => {
    for (const n of names) expect(text[n], n).not.toMatch(/\bsecrets\./);
  });
});

describe('the upstream watch', () => {
  it('runs on main only', () => {
    const watch = text['upstream-watch.yml'];
    expect(watch).toMatch(/\n\s{4}if: github\.ref == 'refs\/heads\/main'\n\s{4}runs-on:/);
  });
});
