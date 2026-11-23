import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { checkPr, checkTesting } from '../scripts/standards-check.mjs';

const template = readFileSync(
  new URL('../.github/pull_request_template.md', import.meta.url),
  'utf8',
);
const withoutComments = template.replace(/<!--[\s\S]*?-->/g, '');
const testingOf = (text) => /^## Testing\s*$([\s\S]*)$/m.exec(text)?.[1] ?? '';
const rules = (violations) => violations.map((x) => x.rule);

/** The template as an author would fill it in, with each skeleton line completed. */
const filled = withoutComments
  .replace(/^Run:\s*$/m, 'Run: `npm run ci`')
  .replace(/^Checked:\s*$/m, 'Checked:')
  .replace(
    /^-\s*$/gm,
    (_m, offset) => `- a plain statement of what was checked (${String(offset % 97)})`,
  )
  .replace(/^Not tested:\s*$/m, 'Not tested: a run against the real service.')
  .replace(
    /^## Description\s*$/m,
    '## Description\n\nAdds a thing so that a reader can do a useful thing.',
  )
  .replace(/- \[ \]/g, '- [x]');

describe('the Testing section of the pull request template', () => {
  it('is a visible skeleton of three labelled lines, which the checker looks for, not a comment', () => {
    const section = testingOf(withoutComments);
    expect(section).toMatch(/^Run:\s*$/m);
    expect(section).toMatch(/^Checked:\s*$/m);
    expect(section).toMatch(/^Not tested:\s*$/m);
    expect(section.match(/^-\s*$/gm)?.length).toBeGreaterThanOrEqual(3);
  });

  it('fails the checker while it is empty: an unfilled skeleton is not a pass', () => {
    const empty = rules(checkTesting(testingOf(withoutComments)));
    expect(empty).toContain('pr-testing-no-command');
    expect(empty).toContain('pr-testing-few-checks');
    const whole = rules(checkPr(withoutComments, { requireTicked: true }));
    expect(whole).toContain('pr-testing-no-command');
    expect(whole).toContain('pr-testing-few-checks');
    expect(whole).toContain('pr-criteria-unticked');
    expect(whole).toContain('pr-description-empty');
  });

  it('passes the checker once each line is filled in', () => {
    expect(rules(checkTesting(testingOf(filled)))).toEqual([]);
    expect(rules(checkPr(filled, { requireTicked: true }))).toEqual([]);
  });

  it('does not pass with one line filled and the rest left empty, and still has its hints in a comment', () => {
    const onlyCommand = withoutComments.replace(/^Run:\s*$/m, 'Run: `npm run ci`');
    expect(rules(checkTesting(testingOf(onlyCommand)))).toContain('pr-testing-few-checks');
    expect(template).toMatch(/<!--[\s\S]*Not tested[\s\S]*-->/);
  });
});
