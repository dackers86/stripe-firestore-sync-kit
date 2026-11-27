import { describe, expect, it } from 'vitest';
import {
  breakingProblems,
  findStaleStatements,
  isBreakingChange,
} from '../scripts/breaking-check.mjs';

describe('a breaking change', () => {
  it('is marked by a BREAKING CHANGE footer in one of its commit messages', () => {
    expect(isBreakingChange(['fix: a thing\n\nthe body\n'])).toBe(false);
    expect(isBreakingChange(['feat: a thing\n\nBREAKING CHANGE: the setting is renamed\n'])).toBe(
      true,
    );
  });

  it('finds a statement that the change makes untrue, with its file and line, in a product page', () => {
    const files = {
      'README.md': 'Intro.\nOnly test mode is used.\n',
      'docs/other.md': 'Nothing here.\n',
    };
    expect(
      findStaleStatements(files, [
        { statement: 'Only test mode is used.', reason: 'live is now accepted' },
      ]),
    ).toEqual([{ file: 'README.md', line: 2, statement: 'Only test mode is used.' }]);
  });

  it('is an error when it has no list of the statements it makes untrue', () => {
    expect(
      breakingProblems({ bodies: ['feat: x\n\nBREAKING CHANGE: y\n'], statements: [], files: {} }),
    ).toEqual([
      'a breaking change must list the statements it makes untrue in scripts/breaking-statements.json',
    ]);
  });

  it('is an error when a listed statement is still in a product page', () => {
    expect(
      breakingProblems({
        bodies: ['feat: x\n\nBREAKING CHANGE: y\n'],
        statements: [{ statement: 'old claim', reason: 'replaced' }],
        files: { 'docs/a.md': 'the old claim is here\n' },
      }),
    ).toEqual(['docs/a.md:1 still says: old claim (replaced)']);
  });

  it('passes when the change is not breaking, whatever the list holds', () => {
    expect(breakingProblems({ bodies: ['fix: x\n'], statements: [], files: {} })).toEqual([]);
  });
});
