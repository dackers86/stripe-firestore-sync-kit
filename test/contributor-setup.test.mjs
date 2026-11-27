import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// The outsider setup section must tell a contributor what the scripts and the templates need from them, on any system.
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const text = readFileSync(join(root, 'CONTRIBUTING.md'), 'utf8');
const section = text.slice(
  text.indexOf('## Setting up as an outside contributor'),
  text.indexOf('## Merging'),
);

describe('the outsider setup section', () => {
  it('says how to set JAVA_HOME on a system other than macOS, not only the Homebrew folder', () => {
    expect(section).toContain('JAVA_HOME');
    expect(section).toMatch(/on (?:another|other) system/i);
  });

  it('names the command that checks the commit messages before the pull request', () => {
    expect(section).toContain('node scripts/standards-check.mjs commits origin/main..HEAD');
  });

  it('says that a change to money or erasure behaviour needs a State table in the description', () => {
    expect(section).toContain('State table');
  });

  it('keeps every step free of a closing word for an issue', () => {
    expect(section).not.toMatch(/\b(?:close|closes|fix|fixes|resolve|resolves)\s+#\d+/i);
  });
});
