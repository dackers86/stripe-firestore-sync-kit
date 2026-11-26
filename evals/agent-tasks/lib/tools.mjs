// The tools an agent may use in its working copy: read a file, write a file, list a folder, and run one of three fixed commands. Nothing else: no
// shell, no git, no path outside the working copy for the file tools. Every tool answers { ok, ... } and never throws, so a model can read what went wrong.
//
// THE LIMIT: the three commands run code that the agent wrote or changed (its test files and the fix itself). The file tools cannot leave the working copy,
// but running code can, so the commands run inside an operating system sandbox (see sandbox.mjs): no network, no writing outside the working copy, no
// reading of the home folder. Where there is no sandbox the commands are refused. The sandbox does not limit processor, memory or processes, and it
// is a guard against a model's mistakes, not a hardened boundary. Existing test files cannot be changed through write_file, because the hidden test is
// the real check; new test files can be added.
import { execFile } from 'node:child_process';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  writeFileSync,
} from 'node:fs';
import { dirname, isAbsolute, join, resolve, sep } from 'node:path';
import { defaultSandbox } from './sandbox.mjs';

export const MAX_FILE = 200_000;
export const MAX_OUTPUT = 6_000;
export const TIMEOUT_MS = 180_000;
const HIDDEN_NAMES = new Set(['.git', 'node_modules', 'evals']);
const TEST_FILE = /^test\/[A-Za-z0-9_./-]+\.test\.(?:ts|mjs)$/;

/** The three commands, each built here from fixed words and checked arguments. A test lists exactly this table. */
export const COMMANDS = {
  tests: (args) => {
    if (args.some((a) => typeof a !== 'string' || !TEST_FILE.test(a) || a.includes('..')))
      return undefined;
    return ['node_modules/.bin/vitest', ['run', ...args]];
  },
  typecheck: (args) => (args.length === 0 ? ['node_modules/.bin/tsc', ['--noEmit']] : undefined),
  hygiene: (args) =>
    args.length === 0 ? ['node', ['scripts/standards-check.mjs', 'hygiene', '.']] : undefined,
};

function defaultExec(file, args, options) {
  return new Promise((resolveRun) => {
    execFile(file, args, { ...options, maxBuffer: 5_000_000 }, (error, stdout, stderr) => {
      resolveRun({
        code: error ? (typeof error.code === 'number' ? error.code : 1) : 0,
        output: `${stdout}${stderr}`,
      });
    });
  });
}

const cut = (text, max) =>
  text.length > max ? `${text.slice(0, max)}\n[cut: ${text.length - max} more characters]` : text;

/** True when a part of the path below `root` is a link. A link is refused even when what it points at does not exist yet. */
function throughLink(root, parts) {
  let path = root;
  for (const part of parts) {
    path = join(path, part);
    try {
      if (lstatSync(path).isSymbolicLink()) return true;
    } catch {
      return false; // nothing there, so nothing below it either
    }
  }
  return false;
}

/** The tools for one working copy. `exec(file, args, { cwd, env, timeout })` is injected so that tests start nothing. */
export function createTools({ dir, exec = defaultExec, sandbox = defaultSandbox() }) {
  const root = realpathSync(dir);
  const created = new Set(); // files this agent made in this run: it may rewrite those

  /** The absolute path of a relative path inside the working copy, or undefined when it is not allowed. */
  const safe = (rel) => {
    if (typeof rel !== 'string' || rel === '' || rel.includes('\0') || isAbsolute(rel))
      return undefined;
    const full = resolve(root, rel);
    if (full !== root && !full.startsWith(root + sep)) return undefined;
    const inside = full.slice(root.length + 1).split(sep);
    // the names are compared without case: the file system of a Mac takes `.GIT` for `.git`
    if (inside.some((part) => HIDDEN_NAMES.has(part.toLowerCase()))) return undefined;
    if (full !== root && throughLink(root, inside)) return undefined;
    let probe = full; // the nearest folder or file that exists must also be inside after links are followed
    while (!existsSync(probe)) probe = dirname(probe);
    const real = realpathSync(probe);
    return real === root || real.startsWith(root + sep) ? full : undefined;
  };
  const refuse = (error) => ({ ok: false, error });

  return {
    read_file({ path } = {}) {
      const full = safe(path);
      if (full === undefined) return refuse('that path is not allowed');
      try {
        return { ok: true, content: cut(readFileSync(full, 'utf8'), MAX_FILE) };
      } catch {
        return refuse('could not read that file');
      }
    },
    write_file({ path, content } = {}) {
      const full = safe(path);
      if (full === undefined) return refuse('that path is not allowed');
      if (/^test\//.test(full.slice(root.length + 1)) && existsSync(full) && !created.has(full))
        return refuse('existing tests cannot be changed; add a new test file under test/');
      if (typeof content !== 'string' || content.length > MAX_FILE)
        return refuse(`content must be text of at most ${MAX_FILE} characters`);
      try {
        mkdirSync(dirname(full), { recursive: true });
        writeFileSync(full, content);
        created.add(full);
        return { ok: true };
      } catch {
        return refuse('could not write that file');
      }
    },
    list_dir({ path = '.' } = {}) {
      const full = path === '.' ? root : safe(path);
      if (full === undefined) return refuse('that path is not allowed');
      try {
        const names = readdirSync(full, { withFileTypes: true })
          .filter((entry) => !HIDDEN_NAMES.has(entry.name))
          .map((entry) => (entry.isDirectory() ? `${entry.name}/` : entry.name))
          .sort();
        return { ok: true, entries: names.slice(0, 200), more: Math.max(0, names.length - 200) };
      } catch {
        return refuse('could not list that folder');
      }
    },
    async run({ name, args = [] } = {}) {
      const build = Object.hasOwn(COMMANDS, name) ? COMMANDS[name] : undefined;
      if (build === undefined)
        return refuse(`run name must be one of ${Object.keys(COMMANDS).join(', ')}`);
      if (!Array.isArray(args)) return refuse('args must be a list');
      const command = build(args);
      if (command === undefined) return refuse('those arguments are not allowed for that command');
      if (!sandbox.available)
        return refuse('commands need the operating system sandbox, which is not available here');
      const wrapped = sandbox.wrap({
        dir: root,
        file: command[0] === 'node' ? process.execPath : join(root, command[0]),
        args: command[1],
        env: { PATH: process.env['PATH'] ?? '', HOME: root, CI: '1', NODE_ENV: 'test' },
      });
      const result = await exec(wrapped.file, wrapped.args, {
        cwd: root,
        env: wrapped.env,
        timeout: TIMEOUT_MS,
      });
      return { ok: true, exitCode: result.code, output: cut(result.output, MAX_OUTPUT) };
    },
  };
}
