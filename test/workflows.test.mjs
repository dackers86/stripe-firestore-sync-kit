import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// Every action in a workflow file is pinned by its full commit hash, with the version in a comment, and the upstream watch runs on main only.
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const dir = join(root, '.github', 'workflows');
const files = readdirSync(dir).filter((name) => name.endsWith('.yml'));
const text = (name) => readFileSync(join(dir, name), 'utf8');

describe('the workflow files', () => {
  it('pin every action by a full commit hash, with its version in a comment', () => {
    for (const name of files) {
      const uses = [...text(name).matchAll(/uses:\s*(\S+)(.*)$/gm)];
      for (const [, action = '', rest = ''] of uses) {
        expect(action, `${name}: ${action}`).toMatch(/^[\w.-]+\/[\w.-]+@[0-9a-f]{40}$/);
        expect(rest, `${name}: ${action}`).toMatch(/#\s*v\d+\.\d+\.\d+/);
      }
    }
  });

  it('run the upstream watch on main only', () => {
    const watch = text('upstream-watch.yml');
    expect(watch).toMatch(/\n\s{4}if: github\.ref == 'refs\/heads\/main'\n\s{4}runs-on:/);
  });

  it('keep every workflow file free of a dump of the environment or the secrets', () => {
    for (const name of files)
      expect(text(name), name).not.toMatch(/toJSON\(secrets\)|env\s*\n\s*run:\s*env\s*$/m);
  });
});
