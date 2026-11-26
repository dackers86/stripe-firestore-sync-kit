import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const root = fileURLToPath(new URL('..', import.meta.url));

/** A table row whose cells are all empty: what a row looks like when its text was lost. */
const BLANK_ROW = /^\s*\|(?:\s*\|)+\s*$/;

const markdown = (dir: string, deep: boolean): string[] =>
  readdirSync(join(root, dir), { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return deep ? markdown(path, deep) : [];
    return entry.name.endsWith('.md') ? [path] : [];
  });

describe('the tables of the documents', () => {
  const files = [
    ...markdown('.', false),
    ...markdown('docs', true),
    ...markdown('okf', true),
    join('function-kit', 'README.md'),
  ];

  it('have no blank row', () => {
    expect(files).toContain(join('docs', 'SOURCES.md'));
    const blank = files.flatMap((file) =>
      readFileSync(join(root, file), 'utf8')
        .split('\n')
        .flatMap((line, i) => (BLANK_ROW.test(line) ? [`${file}:${String(i + 1)}`] : [])),
    );
    expect(blank).toEqual([]);
  });

  it('would find one', () => {
    for (const row of ['|   |      |', '| | | |', '  |  |']) {
      expect(BLANK_ROW.test(row), row).toBe(true);
    }
    for (const row of ['| a |   |', '| --- | --- |', '|', '']) {
      expect(BLANK_ROW.test(row), row).toBe(false);
    }
  });
});
