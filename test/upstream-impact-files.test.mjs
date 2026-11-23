import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { IMPACT_MAP } from '../scripts/upstream-impact-map.mjs';
import {
  buildDraft,
  parseArgs,
  readItems,
  severityOf,
  writeDrafts,
} from '../scripts/upstream-impact.mjs';

const TODAY = '2026-11-23';
const FIXTURE = new URL('./fixtures/upstream-items/last-five.json', import.meta.url);
const entry = (title, text = '') => ({ id: `id-${title}`, title, date: '2026-11-20', text });
const items = readItems(JSON.parse(readFileSync(FIXTURE, 'utf8')));

describe('severityOf', () => {
  const hit = [{ row: IMPACT_MAP[0] }];
  it('is low when nothing maps, high when the text says something goes away or the version is major, else medium', () => {
    expect(severityOf(entry('x'), []).level).toBe('low');
    for (const word of [
      'breaking change',
      'removed',
      'removal',
      'deprecated',
      'deprecation',
      'end of life',
      'sunset',
      'no longer supported',
    ]) {
      expect(severityOf(entry('v1.2.3', `this is a ${word}`), hit).level, word).toBe('high');
    }
    expect(severityOf(entry('v24.0.0'), hit).level).toBe('high');
    expect(severityOf(entry('24.0.0 released'), hit).level).toBe('high');
    expect(severityOf(entry('v24.1.0'), hit).level).toBe('medium');
    expect(severityOf(entry('v24.0.1'), hit).level).toBe('medium');
    expect(severityOf(entry('a new post', 'it adds a feature'), hit).level).toBe('medium');
  });
});

describe('writeDrafts and the command', () => {
  it('saves each draft as a file in the folder it is given and returns the names, and refuses an unsafe name', async () => {
    const dir = join(mkdtempSync(join(tmpdir(), 'impact-')), 'drafts');
    const drafts = items.map((i) => buildDraft(i.source, i.entry, { today: TODAY }));
    const names = await writeDrafts(dir, drafts);
    expect(readdirSync(dir).sort()).toEqual(names.sort());
    expect(readFileSync(join(dir, drafts[0].name), 'utf8')).toBe(drafts[0].text);
    for (const name of [
      '../x.md',
      'a/b.md',
      '2026-11-23-x-zzzzzzzzzzzz.md',
      'x.md',
      '2026-11-23-stripe-node-abcdef.md',
    ]) {
      await expect(writeDrafts(dir, [{ name, text: 'x' }]), name).rejects.toThrow(
        'unsafe draft name',
      );
    }
    expect(existsSync(join(dir, '..', 'x.md'))).toBe(false);
  });

  it('reads --items, --out and --today, and refuses anything else', () => {
    expect(parseArgs(['--items', 'a.json', '--out', 'd', '--today', '2026-11-23'])).toEqual({
      items: 'a.json',
      out: 'd',
      today: '2026-11-23',
    });
    for (const bad of [
      [],
      ['--items', 'a.json'],
      ['--out', 'd'],
      ['--items', 'a', '--out'],
      ['--today', 'soon', '--items', 'a', '--out', 'd'],
      ['--nope'],
      ['extra'],
    ]) {
      expect(() => parseArgs(bad), JSON.stringify(bad)).toThrow(/usage/);
    }
  });

  it('refuses an items file whose item names an unknown source or has no entry', () => {
    expect(() => readItems({})).toThrow(/list/);
    expect(() => readItems([{ source: 'nope', entry: { id: 'a', title: 'b' } }])).toThrow(
      /known source/,
    );
    expect(() => readItems([{ source: 'stripe-node' }])).toThrow(/known source/);
    expect(() => readItems([{ source: 'stripe-node', entry: { id: 1, title: 'b' } }])).toThrow(
      /known source/,
    );
    expect(readItems([{ source: 'stripe-node', entry: { id: 'a', title: 'b' } }])[0].entry).toEqual(
      { id: 'a', title: 'b', date: null, text: '' },
    );
  });

  it('runs from the command line on the saved copy: five files, one with no mapping, exit 0, and a bad call exits 2 or 1', () => {
    const out = join(mkdtempSync(join(tmpdir(), 'impact-cli-')), 'drafts');
    const run = (args) =>
      spawnSync(process.execPath, ['scripts/upstream-impact.mjs', ...args], { encoding: 'utf8' });
    const ok = run(['--items', FIXTURE.pathname, '--out', out, '--today', TODAY]);
    expect(ok.status).toBe(0);
    expect(ok.stdout).toContain('5 draft(s) written');
    expect(ok.stdout).toContain('1 with no mapping');
    expect(readdirSync(out)).toHaveLength(5);
    expect(run([]).status).toBe(2);
    expect(run(['--items', '/nonexistent.json', '--out', out]).status).toBe(1);
  });

  it('writes only through writeDrafts and starts no command and makes no request', () => {
    const text = readFileSync(new URL('../scripts/upstream-impact.mjs', import.meta.url), 'utf8');
    expect(text).not.toMatch(
      /child_process|execFile|spawn|fetch\(|https?\.request|XMLHttpRequest|createIssue|\bgh\b/,
    );
    expect(text.match(/writeFile\(/g)).toHaveLength(1);
  });
});
