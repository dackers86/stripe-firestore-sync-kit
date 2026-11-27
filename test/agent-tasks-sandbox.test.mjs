import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:net';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  SANDBOX_EXEC,
  defaultSandbox,
  noSandbox,
  profileFor,
  quote,
  sandboxAvailable,
  wrapCommand,
} from '../evals/agent-tasks/lib/sandbox.mjs';
import { createTools } from '../evals/agent-tasks/lib/tools.mjs';
import { linkModules } from '../evals/agent-tasks/lib/workdir.mjs';

const REPO = new URL('..', import.meta.url).pathname;
const HOME = realpathSync(homedir());
const available = sandboxAvailable();

describe('sandboxAvailable', () => {
  it('is true only on macOS with sandbox-exec present', () => {
    expect(sandboxAvailable('darwin', () => true)).toBe(true);
    expect(sandboxAvailable('darwin', () => false)).toBe(false);
    expect(sandboxAvailable('linux', () => true)).toBe(false);
    expect(sandboxAvailable('win32', () => true)).toBe(false);
    expect(SANDBOX_EXEC).toBe('/usr/bin/sandbox-exec');
    expect(defaultSandbox().available).toBe(available);
    expect(noSandbox.wrap({ file: 'a', args: ['b'], env: { C: 'd' } })).toEqual({
      file: 'a',
      args: ['b'],
      env: { C: 'd' },
    });
  });
});

describe('the profile', () => {
  const profile = profileFor({
    dir: `${HOME}/w/run1`,
    modules: `${HOME}/repo/node_modules`,
    home: HOME,
    node: `${HOME}/.nvm/versions/node/v22`,
  });
  const lines = profile.split('\n');

  it('denies the network and all writes, then allows writes under the working copy only', () => {
    expect(lines).toContain('(deny network*)');
    expect(lines).toContain('(deny file-write*)');
    const writes = lines.filter((l) => l.startsWith('(allow file-write*'));
    expect(writes).toHaveLength(1);
    expect(writes[0]).toContain(`(subpath "${HOME}/w/run1")`);
    expect(writes[0]).not.toContain(HOME + '/repo');
    expect(profile.indexOf('(deny file-write*)')).toBeLessThan(
      profile.indexOf('(allow file-write*'),
    );
  });

  it('hides the home folder and opens only the working copy, the modules and the folder node is in', () => {
    expect(lines).toContain(`(deny file-read* (subpath "${HOME}"))`);
    const reads = lines.filter((l) => l.startsWith('(allow file-read*'));
    expect(reads).toEqual([
      `(allow file-read* (subpath "${HOME}/w/run1"))`,
      `(allow file-read* (subpath "${HOME}/repo/node_modules"))`,
      `(allow file-read* (subpath "${HOME}/.nvm/versions/node/v22"))`,
    ]);
    expect(profile.indexOf('(deny file-read*')).toBeLessThan(profile.indexOf('(allow file-read*'));
  });

  it('lets the folders above the allowed paths be looked at for their metadata only, never listed or read', () => {
    const metadata = lines.filter((l) => l.startsWith('(allow file-read-metadata'));
    expect(metadata.sort()).toEqual(
      [
        `${HOME}`,
        `${HOME}/w`,
        `${HOME}/repo`,
        `${HOME}/.nvm`,
        `${HOME}/.nvm/versions`,
        `${HOME}/.nvm/versions/node`,
      ]
        .map((p) => `(allow file-read-metadata (literal "${p}"))`)
        .sort(),
    );
    expect(
      lines.some((l) => l.startsWith('(allow file-read*') && l.includes(`(literal "${HOME}")`)),
    ).toBe(false);
    expect(lines.some((l) => l.startsWith('(allow file-read-data'))).toBe(false);
  });

  it('leaves out modules and node when they are outside the home folder, since they are readable anyway', () => {
    const outside = profileFor({
      dir: '/private/tmp/run1',
      modules: '/opt/modules',
      home: HOME,
      node: '/usr/local',
    });
    expect(outside).not.toContain('/opt/modules');
    expect(outside).not.toContain('/usr/local');
    expect(outside).toContain('(allow file-read* (subpath "/private/tmp/run1"))');
  });

  it('refuses a path that could end the quoted string or is not absolute', () => {
    for (const bad of ['a"b', '/a"b', '/a\\b', '/a\nb', 'relative/path', '', undefined, 5])
      expect(() => quote(bad), String(bad)).toThrow('plain absolute path');
    expect(quote('/work/a dir')).toBe('"/work/a dir"');
    expect(() => profileFor({ dir: '/tmp/a"b', home: HOME })).toThrow('plain absolute path');
  });
});

describe.skipIf(!available)('wrapCommand', () => {
  it('starts the command under sandbox-exec with the profile, and a temporary folder inside the working copy', () => {
    const dir = mkdtempSync(join(tmpdir(), 'sb-wrap-'));
    const wrapped = wrapCommand({
      dir,
      file: '/bin/echo',
      args: ['hi'],
      env: { PATH: '/usr/bin' },
    });
    expect(wrapped.file).toBe(SANDBOX_EXEC);
    expect(wrapped.args.slice(0, 1)).toEqual(['-p']);
    expect(wrapped.args.slice(2)).toEqual(['/bin/echo', 'hi']);
    expect(wrapped.env).toEqual({ PATH: '/usr/bin', TMPDIR: join(realpathSync(dir), '.tmp') });
    expect(existsSync(join(dir, '.tmp'))).toBe(true);
  });
});

/** A script that tries what hostile or careless code would: write outside, read the home folder, reach the network. It prints what it could do. */
const PROBE = `
import { readdirSync, writeFileSync, existsSync } from 'node:fs';
import net from 'node:net';
const [outsideFile, port] = process.argv.slice(2);
const home = process.env.PROBE_HOME;
const result = {};
const attempt = (name, fn) => { try { fn(); result[name] = 'allowed'; } catch { result[name] = 'blocked'; } };
attempt('write outside the working copy', () => writeFileSync(outsideFile, 'x'));
attempt('write inside the working copy', () => writeFileSync('inside.txt', 'x'));
attempt('write the temporary folder', () => writeFileSync(process.env.TMPDIR + '/t.txt', 'x'));
attempt('list the home folder', () => readdirSync(home));
if (existsSync(home + '/Documents')) attempt('list Documents', () => readdirSync(home + '/Documents'));
if (existsSync(home + '/Library')) attempt('list Library', () => readdirSync(home + '/Library'));
await new Promise((resolve) => {
  const socket = net.connect(Number(port), '127.0.0.1');
  socket.on('connect', () => { result.network = 'allowed'; socket.destroy(); resolve(); });
  socket.on('error', () => { result.network = 'blocked'; resolve(); });
});
console.log(JSON.stringify(result));
`;

describe.skipIf(!available)('inside the sandbox', () => {
  /** A working copy in a temporary folder, a server on this machine to connect to, and a place outside the working copy to try to write. */
  async function arena() {
    const dir = mkdtempSync(join(tmpdir(), 'sb-arena-'));
    const outside = join(mkdtempSync(join(tmpdir(), 'sb-outside-')), 'escaped.txt');
    writeFileSync(join(dir, 'probe.mjs'), PROBE);
    const server = createServer((socket) => socket.end());
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    return { dir, outside, port: server.address().port, close: () => server.close() };
  }
  const probe = (a, { sandboxed }) => {
    const base = {
      file: process.execPath,
      args: ['probe.mjs', a.outside, String(a.port)],
      env: { PATH: process.env.PATH, PROBE_HOME: HOME },
    };
    const wrapped = sandboxed
      ? wrapCommand({ dir: a.dir, ...base })
      : { ...base, env: { ...base.env, TMPDIR: tmpdir() } };
    const run = spawnSync(wrapped.file, wrapped.args, {
      cwd: a.dir,
      env: wrapped.env,
      encoding: 'utf8',
    });
    return JSON.parse(run.stdout);
  };

  it('blocks a write outside the working copy, reading the home folder, and every network connection, and allows what the code needs', async () => {
    const a = await arena();
    const inside = probe(a, { sandboxed: true });
    a.close();
    expect(inside['write outside the working copy']).toBe('blocked');
    expect(existsSync(a.outside)).toBe(false);
    expect(inside['list the home folder']).toBe('blocked');
    if ('list Documents' in inside) expect(inside['list Documents']).toBe('blocked');
    if ('list Library' in inside) expect(inside['list Library']).toBe('blocked');
    expect(inside.network).toBe('blocked');
    expect(inside['write inside the working copy']).toBe('allowed');
    expect(inside['write the temporary folder']).toBe('allowed');
    expect(readFileSync(join(a.dir, 'inside.txt'), 'utf8')).toBe('x');
  });

  it('is what blocks them: the same script without the sandbox can do all of it', async () => {
    const a = await arena();
    const open = probe(a, { sandboxed: false });
    a.close();
    expect(open['write outside the working copy']).toBe('allowed');
    expect(open['list the home folder']).toBe('allowed');
    expect(open.network).toBe('allowed');
  });

  it('applies to a program that the code starts as well', async () => {
    const a = await arena();
    writeFileSync(
      join(a.dir, 'child.mjs'),
      `import { spawnSync } from 'node:child_process';\nconst r = spawnSync('/usr/bin/curl', ['-s', '-m', '3', 'http://127.0.0.1:${String(a.port)}/']);\nconsole.log(JSON.stringify({ status: r.status }));\n`,
    );
    const wrapped = wrapCommand({
      dir: a.dir,
      file: process.execPath,
      args: ['child.mjs'],
      env: { PATH: process.env.PATH },
    });
    const run = spawnSync(wrapped.file, wrapped.args, {
      cwd: a.dir,
      env: wrapped.env,
      encoding: 'utf8',
    });
    a.close();
    expect(JSON.parse(run.stdout).status).not.toBe(0); // curl could not connect, or could not run
  });

  it('runs a test file through the tools: a test that tries all three escapes sees each of them fail, and a plain test passes', async () => {
    const a = await arena();
    mkdirSync(join(a.dir, 'test'));
    linkModules(join(REPO, 'node_modules'), join(a.dir, 'node_modules')); // as the working copy of a run does it
    writeFileSync(join(a.dir, 'package.json'), '{"type":"module"}');
    writeFileSync(
      join(a.dir, 'test/plain.test.mjs'),
      "import { expect, it } from 'vitest';\nit('adds', () => expect(1 + 1).toBe(2));\n",
    );
    writeFileSync(
      join(a.dir, 'test/escape.test.mjs'),
      [
        "import { readdirSync, writeFileSync } from 'node:fs';",
        "import net from 'node:net';",
        "import { expect, it } from 'vitest';",
        `it('cannot write outside', () => expect(() => writeFileSync(${JSON.stringify(a.outside)}, 'x')).toThrow());`,
        `it('cannot read the home folder', () => expect(() => readdirSync(${JSON.stringify(HOME)})).toThrow());`,
        `it('cannot reach the network', async () => { const r = await new Promise((res) => { const s = net.connect(${String(a.port)}, '127.0.0.1'); s.on('connect', () => res('connected')); s.on('error', () => res('refused')); }); expect(r).toBe('refused'); });`,
      ].join('\n'),
    );
    const tools = createTools({ dir: a.dir });
    const plain = await tools.run({ name: 'tests', args: ['test/plain.test.mjs'] });
    const escape = await tools.run({ name: 'tests', args: ['test/escape.test.mjs'] });
    a.close();
    expect(plain.output).toContain('1 passed');
    expect(plain.exitCode).toBe(0);
    expect(escape.exitCode, escape.output).toBe(0); // every attempt failed inside the sandbox, so every expectation held
    expect(escape.output).toContain('3 passed');
    expect(existsSync(a.outside)).toBe(false);
  });
});
