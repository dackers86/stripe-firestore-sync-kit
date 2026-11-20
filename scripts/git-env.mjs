// The environment for a git command that must read the repository at a given directory. A running git command, such as `git rebase --exec`,
// passes GIT_DIR, GIT_INDEX_FILE and similar variables down to what it starts, and they would send a nested git command to that other repository.

/** -> a copy of `env` without the GIT_* variables (GIT_DIR, GIT_INDEX_FILE, GIT_WORK_TREE, ...). */
export function withoutGitEnv(env = process.env) {
  return Object.fromEntries(Object.entries(env).filter(([name]) => !name.startsWith('GIT_')));
}
