import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  buildPrompt,
  guidedGuidance,
  readGuidance,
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
