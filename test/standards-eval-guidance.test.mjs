import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  buildPrompt,
  guidedGuidance,
  readGuidance,
  blobSha,
  guidanceShas,
  readSkill,
  readTemplate,
} from '../evals/standards/agents.mjs';

const root = new URL('..', import.meta.url).pathname;
const template = readFileSync(`${root}.github/pull_request_template.md`, 'utf8');
const cases = JSON.parse(readFileSync(`${root}evals/standards/cases.json`, 'utf8')).cases;

describe('the guidance of the guided arm', () => {
  it('is the standards block of AGENTS.md followed by the text of the pull request template, as an author sees it', () => {
    const text = guidedGuidance();
    expect(text).toContain(readGuidance());
    expect(text).toContain(readTemplate());
    expect(readTemplate()).toBe(template.trim());
    expect(text.indexOf(readGuidance())).toBeLessThan(text.indexOf(readTemplate()));
  });

  it('holds the skeleton of the Testing section: Run, Checked with its dashes, and Not tested', () => {
    const text = guidedGuidance();
    expect(text).toMatch(/^Run:\s*$/m);
    expect(text).toMatch(/^Checked:\s*$/m);
    expect(text).toMatch(/^Not tested:\s*$/m);
    expect(text).toContain('## Description');
    expect(text).toContain('## Acceptance criteria');
  });

  it('also holds the skill that ships a change, with its example commit message, after the template', () => {
    const text = guidedGuidance();
    const skill = readSkill();
    expect(skill).toContain('name: kit-ship-a-change');
    expect(text).toContain(skill);
    expect(text.indexOf(readTemplate())).toBeLessThan(text.indexOf(skill));
    expect(skill).toMatch(/For example: `[a-z]+\([a-z-]+\): [^`]+`/);
    expect(() => readSkill('/no/such/skill.md')).toThrow(/skill/);
  });

  it('reaches the guided prompt of every case and no plain prompt', () => {
    for (const c of cases) {
      const guided = buildPrompt(c, guidedGuidance());
      const plain = buildPrompt(c, '');
      expect(guided, c.id).toContain('Not tested:');
      expect(guided, c.id).toContain(readGuidance());
      expect(plain, c.id).not.toContain('Not tested:');
      expect(plain, c.id).not.toContain('## Acceptance criteria\n\n<!--');
      expect(plain, c.id).not.toContain(readGuidance().slice(0, 60));
      expect(guided.endsWith(plain), c.id).toBe(true); // the case text is the same in both arms
    }
  });

  it('refuses to run when the template is missing, instead of quietly giving less guidance', () => {
    expect(() => readTemplate('/no/such/template.md')).toThrow(/pull request template/);
  });
});

describe('the fingerprints of the guidance', () => {
  const gitBlob = (path) =>
    execFileSync('git', ['hash-object', path], { cwd: root, encoding: 'utf8' }).trim();

  it('are the git blob ids of the template and the skill, so a result names the exact files it measured', () => {
    const shas = guidanceShas();
    expect(shas.template).toBe(gitBlob('.github/pull_request_template.md'));
    // hygiene-allow: H4 the folder name that agent clients discover skills in
    expect(shas.skill).toBe(gitBlob('.agents/skills/kit-ship-a-change/SKILL.md'));
    expect(Object.keys(shas).sort()).toEqual(['skill', 'standardsBlock', 'template']);
    for (const sha of Object.values(shas)) expect(sha).toMatch(/^[0-9a-f]{40}$/);
  });

  it('give the standards block the id of its own text, and change when the text changes by one character', () => {
    expect(guidanceShas().standardsBlock).toBe(blobSha(readGuidance()));
    expect(blobSha('abc')).toBe('f2ba8f84ab5c1bce84a7b441cb1959cfc7093b7f'); // what git hash-object gives for abc without a newline
    expect(blobSha('abc ')).not.toBe(blobSha('abc'));
  });

  it('follow the files that they are given: another template gives another id', () => {
    const dir = mkdtempSync(join(tmpdir(), 'gs-'));
    const other = join(dir, 'template.md');
    writeFileSync(other, '## Description\n\nsomething else\n');
    const shas = guidanceShas({ templatePath: other });
    expect(shas.template).not.toBe(guidanceShas().template);
    expect(shas.skill).toBe(guidanceShas().skill);
    expect(() => guidanceShas({ templatePath: join(dir, 'missing.md') })).toThrow(/template/);
  });
});
