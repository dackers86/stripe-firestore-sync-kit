import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { SOURCES } from '../scripts/upstream-sources.mjs';

// The version ranges in package.json and the installation guide must agree: the guide is what a reader installs from.
const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
const guide = readFileSync(new URL('../docs/installation-guide.md', import.meta.url), 'utf8');

describe('the version ranges', () => {
  it('require firebase-functions 7.4.0 or later, where the identity triggers exist', () => {
    expect(pkg.peerDependencies['firebase-functions']).toBe('>=7.4.0');
    expect(guide).toContain('`firebase-functions` 7.4.0 or later');
  });

  it('require Node 22 or later, which firebase-admin 14 requires', () => {
    expect(pkg.engines.node).toBe('>=22');
    expect(guide).toMatch(/\| Node\.js\s+\| 22 or later/);
  });

  it('watches the Cloud Functions runtime schedule as a source', () => {
    const source = SOURCES.find((s) => s.id === 'cloud-functions-runtime');
    expect(source?.url).toBe('https://docs.cloud.google.com/functions/docs/concepts/exec');
    expect(source?.kind).toBe('page');
  });
});
