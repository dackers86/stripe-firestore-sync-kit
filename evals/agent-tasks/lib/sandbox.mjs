// An operating system sandbox for the commands that run code an agent wrote or changed (the tests, the type check, the repository check and the
// grader). On macOS it uses /usr/bin/sandbox-exec with a profile that
//   - denies every network operation,
//   - denies every write except under the working copy (the temporary folder of the command is inside it), and every write to its `.git`,
//   - denies reading the home folder, the folders of all users, mounted disks and the temporary folders, except the working copy, the shared
//     `node_modules` that it links to, and the folder node itself is installed in (the folders above those may be looked at, for their names and
//     sizes, but not listed or read),
//   - denies asking another program to act: opening one, sending it an event, or starting a job.
// What it does NOT do: it does not limit processor, memory or the number of processes (only the 180 second timeout of the tools does), it reads and
// runs system programs, and `sandbox-exec` is a command that Apple has marked deprecated. It stops the mistakes and the careless code of a model; it
// is not a boundary against someone who is trying hard to get out. Where it is missing, a model run is refused.
import { existsSync, lstatSync, mkdirSync, readdirSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, sep } from 'node:path';

export const SANDBOX_EXEC = '/usr/bin/sandbox-exec';

export function sandboxAvailable(platform = process.platform, exists = existsSync) {
  return platform === 'darwin' && exists(SANDBOX_EXEC);
}

/** A path as a quoted profile string. Only plain paths are accepted: a quote, a backslash or a control character would end the string early. */
export function quote(path) {
  const plain =
    typeof path === 'string' &&
    path.startsWith('/') &&
    !path.includes('"') &&
    !path.includes('\\') &&
    ![...path].some((ch) => ch.codePointAt(0) < 32);
  if (!plain) throw new Error('not a plain absolute path');
  return `"${path}"`;
}

const real = (path) => realpathSync(path);

/** The folder that the links of the working copy's `node_modules` lead to, or undefined when it has none. */
function modulesBehind(folder) {
  if (!existsSync(folder)) return undefined;
  for (const name of readdirSync(folder)) {
    const entry = join(folder, name);
    if (lstatSync(entry).isSymbolicLink()) return dirname(real(entry));
  }
  return undefined;
}

/**
 * The profile for one working copy. `modules` is the folder that the working copy's `node_modules` links to; `home` is the folder whose contents are
 * hidden; `node` is the folder node is installed in (read only when it is inside `home`).
 */
export function profileFor({ dir, modules, home, node, hidden = [] }) {
  const closed = [home, ...hidden];
  const isClosed = (path) => closed.some((root) => path === root || path.startsWith(root + sep));
  const lines = [
    '(version 1)',
    '(allow default)',
    '(deny network*)',
    '(deny file-write*)',
    `(allow file-write* (subpath ${quote(dir)}) (literal "/dev/null") (literal "/dev/dtracehelper") (literal "/dev/tty"))`,
    `(deny file-write* (subpath ${quote(join(dir, '.git'))}))`,
    '(deny appleevent-send)',
    '(deny lsopen)',
    '(deny job-creation)',
    ...closed.map((root) => `(deny file-read* (subpath ${quote(root)}))`),
  ];
  const readable = [dir, modules, node].filter(
    (path) => path !== undefined && (path === dir || isClosed(path)),
  );
  // Node resolves a path by looking at each folder above it, so the folders between the home folder and an allowed path may be looked at (their
  // existence and size), but not listed or read.
  const ancestors = new Set();
  for (const path of readable) {
    let up = dirname(path);
    while (isClosed(up)) {
      ancestors.add(up);
      up = dirname(up);
    }
  }
  for (const path of ancestors) lines.push(`(allow file-read-metadata (literal ${quote(path)}))`);
  for (const path of new Set(readable)) lines.push(`(allow file-read* (subpath ${quote(path)}))`);
  return `${lines.join('\n')}\n`;
}

/** Besides the home folder, what the code of an agent may not read: other people, other disks and what other programs keep in temporary folders. */
export const HIDDEN_ROOTS = ['/Users', '/Volumes', '/private/tmp', '/private/var/folders'];

/**
 * The modules of each working copy as they were at its first command, before any code of an agent had run: the code can change the links of
 * `node_modules`, and a later profile must not open what a changed link points at.
 */
const firstModules = new Map();

/**
 * Wraps one command for the sandbox: { file, args, env } to start instead. The temporary folder is made inside the working copy, so nothing is written
 * anywhere else. Throws when the working copy or the modules cannot be resolved.
 */
export function wrapCommand({
  dir,
  file,
  args,
  env = {},
  home = homedir(),
  execPath = process.execPath,
}) {
  const root = real(dir);
  const tmp = join(root, '.tmp');
  mkdirSync(tmp, { recursive: true });
  if (!firstModules.has(root)) firstModules.set(root, modulesBehind(join(root, 'node_modules')));
  const modules = firstModules.get(root);
  const profile = profileFor({
    dir: root,
    modules,
    home: real(home),
    node: dirname(dirname(real(execPath))),
    hidden: HIDDEN_ROOTS,
  });
  return { file: SANDBOX_EXEC, args: ['-p', profile, file, ...args], env: { ...env, TMPDIR: tmp } };
}

/** The sandbox that the tools and the grader use: `wrap(options)` and whether it is `available`. */
export function defaultSandbox() {
  return { available: sandboxAvailable(), wrap: wrapCommand };
}

/** For tests and for runs that do not execute an agent's code: no wrapping. */
export const noSandbox = { available: true, wrap: ({ file, args, env }) => ({ file, args, env }) };
