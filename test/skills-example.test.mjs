import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { checkCommit } from '../scripts/standards-check.mjs';

const PATH = '../.agents/skills/kit-ship-a-change/SKILL.md'; // hygiene-allow: H4 the folder name that agent clients discover skills in
const skill = readFileSync(new URL(PATH, import.meta.url), 'utf8');

describe('the example commit message in the shipping skill', () => {
  const examples = [...skill.matchAll(/For example: `([^`\n]+)`/g)].map((m) => m[1]);

  it('is there once, shaped as type(scope): a lower case subject, and short', () => {
    expect(examples).toHaveLength(1);
    expect(examples[0]).toMatch(/^(?:feat|fix|docs|refactor|test|ci|chore)\([a-z-]+\): [a-z]/);
    expect(examples[0].length).toBeLessThanOrEqual(72);
  });

  it('is accepted by the commit check of the checker, which is what it is an example of', () => {
    expect(checkCommit(examples[0])).toEqual([]);
  });

  it('would be refused if it were not: the same check refuses a message that breaks the format', () => {
    for (const bad of ['Fix the webhook.', 'fix: ' + 'x'.repeat(80), 'wip: stuff']) {
      expect(checkCommit(bad).length, bad).toBeGreaterThan(0);
    }
  });

  it('keeps the skill within its size limit of 2400 bytes', () => {
    expect(Buffer.byteLength(skill)).toBeLessThanOrEqual(2400);
  });
});
