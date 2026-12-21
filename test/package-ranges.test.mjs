import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { SOURCES } from '../scripts/upstream-sources.mjs';

// The version ranges in package.json and the installation guide must agree: the guide is what a reader installs from.
const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
const guide = readFileSync(new URL('../docs/installation-guide.md', import.meta.url), 'utf8');

describe('the version ranges', () => {
  it('require firebase-functions 7.4.1 or later, where the identity triggers exist', () => {
    expect(pkg.dependencies['firebase-functions']).toBe('^7.4.1');
    expect(pkg.peerDependencies['firebase-functions']).toBe('^7.4.1');
    expect(guide).toContain('`firebase-functions` 7.4.1 or later');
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

// The README is the first page a reader sees: its ranges must match package.json, and Node 26 may only be described as Preview.
const readme = readFileSync(new URL('../README.md', import.meta.url), 'utf8');
describe('the README and the guide', () => {
  it('state Node 22 and the firebase-functions 7.4.1 range, as package.json does', () => {
    expect(readme).toContain('Node.js 22 or later');
    expect(readme).toContain('`firebase-functions` 7.4.1 or later');
    expect(readme).not.toMatch(/Node\.js 20/);
  });

  it('describe Node 26 only as Preview, on the line that names it', () => {
    const lines = guide.split('\n').filter((l) => /Node\.js 26/.test(l));
    expect(lines.length).toBeGreaterThan(0);
    for (const l of lines) expect(l).toMatch(/Preview/);
  });
});

describe('the quickstart', () => {
  it('states the same Node version as package.json', () => {
    const quickstart = readFileSync(new URL('../docs/quickstart.md', import.meta.url), 'utf8');
    expect(quickstart).toContain('Node.js 22 or later');
    expect(quickstart).not.toMatch(/Node\.js 20/);
  });
});

describe('the minimum-instances note in the guide', () => {
  it('says what the setting does, that it costs, and that the kit does not set it', () => {
    const guideText = readFileSync(
      new URL('../docs/installation-guide.md', import.meta.url),
      'utf8',
    );
    expect(guideText).toContain('Setting a minimum number of instances reduces cold starts');
    expect(guideText).toContain(
      'A minimum number of instances kept running incur billing costs at idle rates.',
    );
    expect(guideText).toMatch(/kit does not set/);
  });
});
