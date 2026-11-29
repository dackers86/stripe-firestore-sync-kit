import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { securityCheckedFor } from '../scripts/merge-helper.mjs';
import { checkPr } from '../scripts/standards-check.mjs';

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const template = read('.github/pull_request_template.md');
const guide = read('CONTRIBUTING.md');
const section = /^## Security checklist$([\s\S]*?)^## /m.exec(template)?.[1] ?? '';

describe('the security checklist of the pull request template', () => {
  it('stands between the acceptance criteria and the testing notes', () => {
    const heads = [...template.matchAll(/^## (.+)$/gm)].map((m) => m[1]);
    expect(heads.slice(0, 4)).toEqual([
      'Description',
      'Acceptance criteria',
      'Security checklist',
      'Testing',
    ]);
  });

  it('has six items without boxes, so that an author cannot tick them, and says who checks', () => {
    expect(section.match(/^- /gm)).toHaveLength(6);
    expect(section).not.toMatch(/\[[ xX]\]/);
    expect(section).toMatch(/maintainer checks each item against the diff/i);
    expect(section).toMatch(/nothing written here counts/i);
  });

  it.each([
    [
      'workflows, scripts and dependencies',
      /Workflows.*`package\.json` scripts.*lockfile.*dependencies/,
    ],
    ['network, telemetry and hidden code', /network call.*telemetry.*`eval`.*obfuscated.*binary/],
    ['agent instruction files', /`AGENTS\.md`.*`\.agents\/`.*line by line/],
    [
      'sensitive paths',
      /Signature verification.*authentication.*erasure.*security rules.*money paths.*tests/,
    ],
    ['secrets and identifiers', /No secret.*real identifier/],
    ['running the code', /fork was read and never run.*any other was read before it was run/],
  ])('covers %s', (_name, pattern) => {
    expect(section).toMatch(pattern);
  });

  it('adds nothing that the pull request checker refuses', () => {
    const found = checkPr(template).map((v) => v.rule);
    const without = checkPr(template.replace(/^## Security checklist$[\s\S]*?(?=^## )/m, '')).map(
      (v) => v.rule,
    );
    expect(found).toEqual(without);
  });
});

describe('the contributing guide and the agent instructions', () => {
  it('give the record line in the form that the merge helper reads', () => {
    const form = /`(PR <number> sha <40 hex> security pass)`/.exec(guide)?.[1] ?? '';
    const line = form.replace('<number>', '7').replace('<40 hex>', 'a'.repeat(40));
    expect(securityCheckedFor(line, 7, 'a'.repeat(40))).toBe(true);
    expect(guide).toMatch(/clean checkout of `main`, never from the branch of the pull request/);
  });

  it('say that code from a fork is read and not run, and that local records are not for it', () => {
    expect(guide).toMatch(/from a fork is read, never run on a maintainer's machine/);
    expect(guide).toMatch(/`--ci-off`\) are only for branches of this repository/);
    expect(guide).toMatch(/While the workflows are off it cannot be merged/);
    expect(guide).toMatch(/`gates` and `emulator` jobs of the `ci` workflow/);
    expect(template).toMatch(
      /recorded clearance and the maintainer's security check of this exact head/,
    );
    expect(read('AGENTS.md')).toMatch(/Maintainers never run a fork's code; read its diff\./);
  });
});
