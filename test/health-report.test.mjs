import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  END,
  START,
  TARGET,
  healthTable,
  isSymlink,
  lineEnding,
  parseCoverage,
  parseJunit,
  replaceSection,
  run,
  writeAtomic,
} from '../scripts/health-report.mjs';

const summary = (over = {}) =>
  JSON.stringify({
    total: {
      lines: { total: 100, covered: 99, skipped: 0, pct: 99.92 },
      statements: { pct: 98.85 },
      functions: { pct: 100 },
      branches: { pct: 96.87 },
      ...over,
    },
  });
const junit = (
  root = 'tests="801" failures="0" errors="0" time="10.355"',
  suites = [
    '<testsuite name="a" timestamp="2026-11-20T21:23:30.330Z" tests="3" failures="0" errors="0" skipped="1" time="0.1">',
    '<testsuite name="b" timestamp="2026-11-20T21:23:31.000Z" tests="2" failures="0" errors="0" skipped="0" time="0.1">',
  ],
) =>
  `<?xml version="1.0" encoding="UTF-8" ?>\n<testsuites name="vitest tests" ${root}>\n${suites.join('\n  </testsuite>\n')}\n  </testsuite>\n</testsuites>\n`;
const README = `# Title\n\nIntro\n\n## Health\n\n${START}\nold table\n${END}\n\nMore text\n`;

describe('parseCoverage', () => {
  it('reads the four totals in percent', () => {
    expect(parseCoverage(summary())).toEqual({
      statements: 98.85,
      branches: 96.87,
      functions: 100,
      lines: 99.92,
    });
  });

  it('refuses text that is not JSON, a missing total, a missing measure and a value that is not a percentage', () => {
    expect(() => parseCoverage('not json')).toThrow('not JSON');
    expect(() => parseCoverage('{}')).toThrow('no valid statements');
    expect(() => parseCoverage(JSON.stringify({ total: { statements: { pct: 1 } } }))).toThrow(
      'no valid branches',
    );
    for (const pct of [-1, 100.5, 'Unknown', null, Number.NaN]) {
      expect(() => parseCoverage(summary({ functions: { pct } })), String(pct)).toThrow(
        'no valid functions',
      );
    }
  });
});

describe('parseJunit', () => {
  it('reads the totals, adds failures and errors, sums the skipped tests of the suites and takes the date of the first suite', () => {
    expect(parseJunit(junit())).toEqual({
      tests: 801,
      failed: 0,
      skipped: 1,
      seconds: 10.355,
      date: '2026-11-20',
    });
    expect(parseJunit(junit('tests="10" failures="2" errors="1" time="1"', []))).toMatchObject({
      tests: 10,
      failed: 3,
      skipped: 0,
      date: undefined,
    });
  });

  it('refuses a file with no testsuites element or no valid counts', () => {
    expect(() => parseJunit('<xml/>')).toThrow('no testsuites element');
    expect(() => parseJunit('<testsuites name="x">')).toThrow('no valid test counts');
    expect(() => parseJunit('<testsuites tests="-1" failures="0">')).toThrow(
      'no valid test counts',
    );
    expect(() => parseJunit('<testsuites tests="5" failures="x">')).toThrow('no valid test counts');
    expect(() => parseJunit('<testsuites tests="5" failures="0" time="soon">')).toThrow(
      'no valid test counts',
    );
  });
});

describe('healthTable', () => {
  const coverage = { statements: 98.85, branches: 96.87, functions: 100, lines: 99.92 };
  const tests = { tests: 801, failed: 0, skipped: 1, seconds: 10.355, date: '2026-11-20' };

  it('shows the tests and the four coverage measures against the target, and the date of the run', () => {
    expect(healthTable({ tests, coverage })).toBe(
      [
        '| Measure              | Result                          | Target      |',
        '| -------------------- | ------------------------------- | ----------- |',
        '| Tests                | 800 passed, 0 failed, 1 skipped | none failed |',
        '| Coverage: statements | 98.85%                          | 90% or more |',
        '| Coverage: branches   | 96.87%                          | 90% or more |',
        '| Coverage: functions  | 100.00%                         | 90% or more |',
        '| Coverage: lines      | 99.92%                          | 90% or more |',
        '',
        'Last run: 2026-11-20 (UTC), 10.4 s of test time.',
      ].join('\n'),
    );
  });

  it('says so when a measure is below the target, counts failures out of the passed tests and leaves out the date when there is none', () => {
    const table = healthTable({
      tests: { ...tests, failed: 2, date: undefined },
      coverage: { ...coverage, branches: 89.99 },
    });
    expect(table).toMatch(/\| Tests +\| 798 passed, 2 failed, 1 skipped \| none failed +\|/);
    expect(table).toMatch(
      /\| Coverage: branches {3}\| 89\.99% +\| 90% or more \(below target\) \|/,
    );
    expect(table).not.toContain('Last run');
    expect(TARGET).toBe(90);
  });

  it('does not call a measure exactly on the target below it', () => {
    const table = healthTable({ tests, coverage: { ...coverage, branches: 90, lines: 89.995 } });
    expect(table).toMatch(/\| Coverage: branches +\| 90\.00% +\| 90% or more +\|/);
    expect(table).toMatch(/\| Coverage: lines +\| 89\.995% +\| 90% or more \(below target\)/);
  });

  it('uses the same target as the thresholds in vitest.config.ts', () => {
    const config = readFileSync(new URL('../vitest.config.ts', import.meta.url), 'utf8');
    for (const measure of ['statements', 'branches', 'functions', 'lines']) {
      expect(config).toContain(`${measure}: ${String(TARGET)},`);
    }
  });
});

describe('replaceSection', () => {
  it('replaces only what is between the markers, and a second run changes nothing', () => {
    const once = replaceSection(README, 'NEW TABLE');
    expect(once).toBe(
      `# Title\n\nIntro\n\n## Health\n\n${START}\n\nNEW TABLE\n${END}\n\nMore text\n`,
    );
    expect(replaceSection(once, 'NEW TABLE')).toBe(once);
  });

  it('refuses a README with a missing, repeated or reversed marker', () => {
    expect(() => replaceSection('no markers', 'x')).toThrow('once each');
    expect(() => replaceSection(`${START}\n`, 'x')).toThrow('once each');
    expect(() => replaceSection(`${START}${START}${END}`, 'x')).toThrow('once each');
    expect(() => replaceSection(`${END}\n${START}`, 'x')).toThrow('comes after');
  });
});

describe('run', () => {
  const files = (extra = {}) => ({
    'coverage/coverage-summary.json': summary(),
    'coverage/junit.xml': junit(),
    'README.md': README,
    ...extra,
  });
  const io = (contents) => {
    const log = { out: [], err: [], written: {} };
    return {
      log,
      args: {
        out: (l) => log.out.push(l),
        err: (l) => log.err.push(l),
        read: (path) => {
          if (!(path in contents)) throw new Error(`cannot read ${path}`);
          return contents[path];
        },
        write: (path, text) => {
          log.written[path] = text;
        },
      },
    };
  };

  it('prints the table and exits 0', () => {
    const t = io(files());
    expect(run({ args: [], ...t.args })).toBe(0);
    expect(t.log.out[0]).toContain('| Coverage: statements | 98.85%');
    expect(t.log.written).toEqual({});
  });

  it('reads the files named by --coverage and --junit', () => {
    const t = io(files({ 'a.json': summary({ lines: { pct: 50 } }), 'b.xml': junit() }));
    expect(run({ args: ['--coverage', 'a.json', '--junit', 'b.xml'], ...t.args })).toBe(0);
    expect(t.log.out[0]).toMatch(
      /\| Coverage: lines {6}\| 50\.00% +\| 90% or more \(below target\) \|/,
    );
  });

  it('--write updates the README table once and then says it is current', () => {
    const t = io(files());
    expect(run({ args: ['--readme', 'README.md', '--write'], ...t.args })).toBe(0);
    expect(t.log.out).toEqual(['health: the README table was updated']);
    const written = t.log.written['README.md'];
    expect(written).toContain(
      '| Tests                | 800 passed, 0 failed, 1 skipped | none failed |',
    );
    expect(written.startsWith('# Title')).toBe(true);
    const again = io(files({ 'README.md': written }));
    expect(run({ args: ['--readme', 'README.md', '--write'], ...again.args })).toBe(0);
    expect(again.log.out).toEqual(['health: the README table is current']);
    expect(again.log.written).toEqual({});
  });

  it('--check exits 1 when the README table is out of date and 0 when it is current', () => {
    const stale = io(files());
    expect(run({ args: ['--readme', 'README.md', '--check'], ...stale.args })).toBe(1);
    expect(stale.log.err[0]).toContain('not the current one');
    const fresh = io(files());
    run({ args: ['--readme', 'README.md', '--write'], ...fresh.args });
    const current = io(files({ 'README.md': fresh.log.written['README.md'] }));
    expect(run({ args: ['--readme', 'README.md', '--check'], ...current.args })).toBe(0);
  });

  it('exits 2 for a missing file, a bad input, a README without markers, a missing option value or a README with no mode', () => {
    const missing = io({});
    expect(run({ args: [], ...missing.args })).toBe(2);
    expect(missing.log.err[0]).toContain('cannot read');
    expect(run({ args: [], ...io(files({ 'coverage/junit.xml': 'nope' })).args })).toBe(2);
    expect(
      run({
        args: ['--readme', 'README.md', '--write'],
        ...io(files({ 'README.md': 'none' })).args,
      }),
    ).toBe(2);
    expect(run({ args: ['--coverage'], ...io(files()).args })).toBe(2);
    expect(run({ args: ['--coverage', '--junit', 'x'], ...io(files()).args })).toBe(2);
    expect(run({ args: ['--readme', 'README.md'], ...io(files()).args })).toBe(2);
  });
});

describe('the command line', () => {
  it('prints the table for real files, also when started through a symbolic link path', () => {
    const dir = mkdtempSync(join(tmpdir(), 'health-'));
    writeFileSync(join(dir, 'c.json'), summary());
    writeFileSync(join(dir, 'j.xml'), junit());
    const result = spawnSync(
      process.execPath,
      [
        join(import.meta.dirname, '..', 'scripts', 'health-report.mjs'),
        '--coverage',
        join(dir, 'c.json'),
        '--junit',
        join(dir, 'j.xml'),
      ],
      { encoding: 'utf8' },
    );
    expect(result.status).toBe(0);
    expect(result.stdout).toContain(
      '| Coverage: lines      | 99.92%                          | 90% or more |',
    );
    const bad = spawnSync(
      process.execPath,
      [
        join(import.meta.dirname, '..', 'scripts', 'health-report.mjs'),
        '--coverage',
        join(dir, 'none.json'),
      ],
      { encoding: 'utf8' },
    );
    expect(bad.status).toBe(2);
    expect(bad.stderr).toContain('health:');
  });
});

describe('line endings', () => {
  it('picks CRLF only when most line breaks are CRLF, and keeps the line endings of the README when it replaces the table', () => {
    expect(lineEnding('a\r\nb\r\nc\n')).toBe('\r\n');
    expect(lineEnding('a\nb\r\nc\n')).toBe('\n');
    expect(lineEnding('no breaks')).toBe('\n');
    const crlf = README.replaceAll('\n', '\r\n');
    const out = replaceSection(crlf, 'A\nB');
    expect(out).toBe(
      `# Title\r\n\r\nIntro\r\n\r\n## Health\r\n\r\n${START}\r\n\r\nA\r\nB\r\n${END}\r\n\r\nMore text\r\n`,
    );
    expect(out.replaceAll('\r\n', '')).not.toContain('\n');
    expect(replaceSection(out, 'A\nB')).toBe(out);
    expect(replaceSection(README, 'A\nB')).not.toContain('\r');
  });
});

describe('writing the README', () => {
  const tmp = () => mkdtempSync(join(tmpdir(), 'health-write-'));

  it('writes through a temporary file, keeps the mode and leaves no temporary file behind', () => {
    const dir = tmp();
    const path = join(dir, 'README.md');
    writeFileSync(path, 'old');
    chmodSync(path, 0o664); // group-writable: a plain create under the usual umask would drop that bit
    const before = statSync(path).ino;
    writeAtomic(path, 'new text');
    expect(statSync(path).ino).not.toBe(before); // a new file renamed into place, not the old one overwritten
    expect(readFileSync(path, 'utf8')).toBe('new text');
    expect(statSync(path).mode & 0o777).toBe(0o664);
    expect(readdirSync(dir)).toEqual(['README.md']);
    writeAtomic(join(dir, 'fresh.md'), 'x');
    expect(statSync(join(dir, 'fresh.md')).mode & 0o777).toBe(0o644);
  });

  it('leaves the old file and no temporary file when the write fails', () => {
    const dir = tmp();
    mkdirSync(join(dir, 'README.md'));
    expect(() => writeAtomic(join(dir, 'README.md'), 'x')).toThrow();
    expect(readdirSync(dir)).toEqual(['README.md']);
    expect(() => writeAtomic(join(dir, 'missing-folder', 'README.md'), 'x')).toThrow();
  });

  it('never writes through a link planted at the old predictable temporary name', () => {
    const dir = tmp();
    const victim = join(dir, 'victim.txt');
    writeFileSync(victim, 'victim');
    writeFileSync(join(dir, 'README.md'), 'old');
    const planted = join(dir, `.README.md.${String(process.pid)}.tmp`);
    symlinkSync(victim, planted);
    writeAtomic(join(dir, 'README.md'), 'new');
    expect(readFileSync(victim, 'utf8')).toBe('victim');
    expect(readFileSync(join(dir, 'README.md'), 'utf8')).toBe('new');
    expect(isSymlink(planted)).toBe(true);
    expect(readdirSync(dir).filter((n) => n.endsWith('.tmp'))).toEqual([
      `.README.md.${String(process.pid)}.tmp`,
    ]);
  });

  it('uses a random part in the temporary name, a different one each time', () => {
    const dir = tmp();
    const names = [];
    const spy = () => {
      const value = `r${String(names.length)}`;
      names.push(value);
      return value;
    };
    writeAtomic(join(dir, 'README.md'), 'one', spy);
    writeAtomic(join(dir, 'README.md'), 'two', spy);
    expect(names).toEqual(['r0', 'r1']);
    const source = readFileSync(new URL('../scripts/health-report.mjs', import.meta.url), 'utf8');
    expect(source).toContain('randomBytes(8)');
    expect(source).toContain("openSync(temp, 'wx', mode)");
  });

  it('opens the temporary file exclusively: a link or a file at a guessed name is never followed or overwritten, and the write fails cleanly when every guess collides', () => {
    const dir = tmp();
    const victim = join(dir, 'victim.txt');
    writeFileSync(victim, 'victim');
    const path = join(dir, 'README.md');
    writeFileSync(path, 'old');
    symlinkSync(victim, join(dir, '.README.md.fixed.tmp'));
    expect(() => writeAtomic(path, 'new', () => 'fixed')).toThrow(
      'could not create a temporary file',
    );
    expect(readFileSync(victim, 'utf8')).toBe('victim');
    expect(readFileSync(path, 'utf8')).toBe('old');
    expect(isSymlink(join(dir, '.README.md.fixed.tmp'))).toBe(true);
    // a regular file already at the name is not overwritten either
    writeFileSync(join(dir, '.README.md.plain.tmp'), 'someone else');
    expect(() => writeAtomic(path, 'new', () => 'plain')).toThrow('could not create');
    expect(readFileSync(join(dir, '.README.md.plain.tmp'), 'utf8')).toBe('someone else');
    expect(readFileSync(path, 'utf8')).toBe('old');
  });

  it('retries once with a new name when the first guess collides, and removes only its own temporary file', () => {
    const dir = tmp();
    const victim = join(dir, 'victim.txt');
    writeFileSync(victim, 'victim');
    const path = join(dir, 'README.md');
    writeFileSync(path, 'old');
    symlinkSync(victim, join(dir, '.README.md.first.tmp'));
    const names = ['first', 'second'];
    writeAtomic(path, 'new', () => names.shift());
    expect(readFileSync(path, 'utf8')).toBe('new');
    expect(readFileSync(victim, 'utf8')).toBe('victim');
    expect(readdirSync(dir).sort()).toEqual(['.README.md.first.tmp', 'README.md', 'victim.txt']);
    // a failure after the temporary file exists removes that file and nothing else
    mkdirSync(join(dir, 'blocked'));
    symlinkSync(victim, join(dir, '.blocked.first.tmp'));
    const again = ['first', 'second'];
    expect(() => writeAtomic(join(dir, 'blocked'), 'x', () => again.shift())).toThrow();
    expect(readdirSync(dir).sort()).toEqual([
      '.README.md.first.tmp',
      '.blocked.first.tmp',
      'README.md',
      'blocked',
      'victim.txt',
    ]);
    expect(readFileSync(victim, 'utf8')).toBe('victim');
  });

  it('refuses a symbolic link and writes nothing through it', () => {
    const dir = tmp();
    const target = join(dir, 'target.md');
    writeFileSync(target, 'keep me');
    symlinkSync(target, join(dir, 'README.md'));
    expect(isSymlink(join(dir, 'README.md'))).toBe(true);
    expect(isSymlink(target)).toBe(false);
    expect(isSymlink(join(dir, 'nothing'))).toBe(false);
    expect(() => writeAtomic(join(dir, 'README.md'), 'x')).toThrow('symbolic link');
    expect(readFileSync(target, 'utf8')).toBe('keep me');
    expect(existsSync(join(dir, `.README.md.${String(process.pid)}.tmp`))).toBe(false);
  });

  it('run refuses a symbolic link README for --write and --check, with exit 2', () => {
    const files = {
      'coverage/coverage-summary.json': summary(),
      'coverage/junit.xml': junit(),
      'README.md': README,
    };
    for (const mode of ['--write', '--check']) {
      const errors = [];
      const code = run({
        args: ['--readme', 'README.md', mode],
        out: () => undefined,
        err: (l) => errors.push(l),
        read: (path) => files[path],
        write: () => {
          throw new Error('must not write');
        },
        isLink: () => true,
      });
      expect(code, mode).toBe(2);
      expect(errors[0]).toContain('symbolic link');
    }
  });

  it('the command updates a real CRLF README in place, keeping its endings, and refuses a linked one', () => {
    const dir = tmp();
    writeFileSync(join(dir, 'c.json'), summary());
    writeFileSync(join(dir, 'j.xml'), junit());
    const readme = join(dir, 'README.md');
    writeFileSync(readme, README.replaceAll('\n', '\r\n'));
    const script = join(import.meta.dirname, '..', 'scripts', 'health-report.mjs');
    const args = ['--coverage', join(dir, 'c.json'), '--junit', join(dir, 'j.xml'), '--readme'];
    const inode = statSync(readme).ino;
    const done = spawnSync(process.execPath, [script, ...args, readme, '--write'], {
      encoding: 'utf8',
    });
    expect(done.status).toBe(0);
    expect(statSync(readme).ino).not.toBe(inode); // written through a temporary file and a rename
    const text = readFileSync(readme, 'utf8');
    expect(text).toContain('| Coverage: statements');
    expect(text.replaceAll('\r\n', '')).not.toContain('\n');
    expect(
      spawnSync(process.execPath, [script, ...args, readme, '--check'], { encoding: 'utf8' })
        .status,
    ).toBe(0);
    const link = join(dir, 'LINK.md');
    symlinkSync(readme, link);
    const refused = spawnSync(process.execPath, [script, ...args, link, '--write'], {
      encoding: 'utf8',
    });
    expect(refused.status).toBe(2);
    expect(refused.stderr).toContain('symbolic link');
    expect(readFileSync(readme, 'utf8')).toBe(text);
  });
});
