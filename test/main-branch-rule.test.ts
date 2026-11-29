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

  it('says plainly what the platform enforces and what it does not, how to set up the hook and what gets past it', () => {
    expect(guide).toMatch(
      /GitHub requires a pull request for `main` with a successful `gates` check, and blocks force pushes/,
    );
    expect(guide).toMatch(/The platform does not enforce the other checks or the security check/);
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

  it('says in both places that a merge needs a clearance and the security check, and local runs only while the workflows are off', () => {
    expect(guide).toMatch(
      /Every merge needs a clearance and a security pass for the exact head, with the workflows on or off/,
    );
    expect(guide).toMatch(/local run records are needed only while the workflows are off/);
    expect(template).toMatch(
      /recorded clearance and the maintainer's security check of this exact head/,
    );
    expect(template).toMatch(/while the workflows are off, passing local runs of this exact head/);
  });

  it('says that every merge needs an approval posted on the pull request for the exact head', () => {
    expect(guide).toMatch(
      /every merge needs an approval posted on the pull request for its exact head/,
    );
    expect(guide).toContain('`Approved at <full sha>`');
    expect(guide).toMatch(/Plain comments do not count/);
    expect(template).toMatch(/an approval posted on this pull request for the exact head/);
  });

  it('names scripts that exist', () => {
    const { scripts } = JSON.parse(read('package.json')) as { scripts: Record<string, string> };
    for (const name of ['hooks:install', 'check:pr']) expect(scripts[name]).toBeDefined();
  });
});
