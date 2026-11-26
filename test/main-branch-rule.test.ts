import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const read = (path: string): string =>
  readFileSync(resolve(import.meta.dirname, '..', path), 'utf8');
const guide = read('CONTRIBUTING.md');
const template = read('.github/pull_request_template.md');

describe('the rule for changes to main', () => {
  it('is in the contributing guide: pull requests only, no merge on red, and what applies with the workflows off', () => {
    expect(guide).toContain('pull requests only');
    expect(guide).toMatch(/nothing is pushed directly to `main`/);
    expect(guide).toMatch(/nothing is merged while a check fails or is pending/);
    expect(guide).toMatch(/recorded passing `npm run ci` on that head/);
  });

  it('says plainly that it is not enforced by the platform, how to set up the hook and what gets past it', () => {
    expect(guide).toMatch(/the platform does not enforce it/);
    expect(guide).toContain('npm run hooks:install');
    for (const way of ['--no-verify', 'a clone without the hook', 'the web interface', 'the API'])
      expect(guide).toContain(way);
  });

  it('is a checkbox of the pull request template', () => {
    const boxes = template.split('\n').filter((line) => line.startsWith('- [ ] '));
    expect(boxes.some((line) => /reaches `main` only through this pull request/.test(line))).toBe(
      true,
    );
  });

  it('names scripts that exist', () => {
    const { scripts } = JSON.parse(read('package.json')) as { scripts: Record<string, string> };
    for (const name of ['hooks:install', 'check:pr']) expect(scripts[name]).toBeDefined();
  });
});
