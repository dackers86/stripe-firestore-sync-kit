// The tools an agent may use in its working copy: read a file, write a file, list a folder, and run one of three fixed commands. Nothing else: no
// shell, no git, no network, no path outside the working copy. Every tool answers { ok, ... } and never throws, so a model can read what went wrong.
import { execFile } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  writeFileSync,
} from 'node:fs';
import { dirname, isAbsolute, join, resolve, sep } from 'node:path';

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

/** The tools for one working copy. `exec(file, args, { cwd, env, timeout })` is injected so that tests start nothing. */
export function createTools({ dir, exec = defaultExec }) {
  const root = realpathSync(dir);

  /** The absolute path of a relative path inside the working copy, or undefined when it is not allowed. */
  const safe = (rel) => {
    if (typeof rel !== 'string' || rel === '' || rel.includes('\0') || isAbsolute(rel))
      return undefined;
    const full = resolve(root, rel);
    if (full !== root && !full.startsWith(root + sep)) return undefined;
    const inside = full.slice(root.length + 1).split(sep);
    if (inside.some((part) => HIDDEN_NAMES.has(part))) return undefined;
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
      if (typeof content !== 'string' || content.length > MAX_FILE)
        return refuse(`content must be text of at most ${MAX_FILE} characters`);
      try {
        mkdirSync(dirname(full), { recursive: true });
        writeFileSync(full, content);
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
      const result = await exec(
        command[0] === 'node' ? process.execPath : join(root, command[0]),
        command[1],
        {
          cwd: root,
          env: { PATH: process.env['PATH'] ?? '', HOME: root, CI: '1', NODE_ENV: 'test' },
          timeout: TIMEOUT_MS,
        },
      );
      return { ok: true, exitCode: result.code, output: cut(result.output, MAX_OUTPUT) };
    },
  };
}
