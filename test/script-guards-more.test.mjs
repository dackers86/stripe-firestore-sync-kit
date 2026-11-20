import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { cleanUp, repoScripts, run, twoPaths } from './support/two-paths.mjs';

afterAll(cleanUp);

describe('the other scripts started through a symbolic link', () => {
  it('standards-check prints its usage and exits 2 through a link, as from the real path', () => {
    const { real, link } = twoPaths({ 'a.md': 'x' });
    const direct = run(real, 'standards-check.mjs');
    expect(`${direct.out}${direct.err}`).toContain('usage: standards-check');
    expect(direct.code).toBe(2);
    expect(run(link, 'standards-check.mjs')).toEqual(direct);
  });

  it('okf-check starts through a link and reports the same errors for a bad bundle', () => {
    const { real, link } = twoPaths({ 'okf/concepts/x.md': 'no front matter' });
    const direct = run(real, 'okf-check.mjs', ['okf']);
    expect(`${direct.out}${direct.err}`).toContain('error ');
    expect(run(link, 'okf-check.mjs', ['okf'])).toEqual(direct);
  });
});

describe('every script with a main block uses the shared guard', () => {
  it('has no comparison of process.argv[1] with its own URL', () => {
    for (const name of readdirSync(repoScripts).filter(
      (n) => n.endsWith('.mjs') && n !== 'is-main.mjs',
    )) {
      const text = readFileSync(join(repoScripts, name), 'utf8');
      expect(
        /process\.argv\[1\][^\n]*import\.meta\.url|import\.meta\.url[^\n]*process\.argv\[1\]/.test(
          text,
        ),
        name,
      ).toBe(false);
      if (/\bisMain\(/.test(text)) expect(text, name).toContain("from './is-main.mjs'");
    }
  });
});
