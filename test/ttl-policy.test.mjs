import { describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { ttlCommand, ttlStatus, run } from '../scripts/ttl-policy.mjs';

const field = (collection, name, ttlConfig) => ({
  name: `projects/demo-project/databases/(default)/collectionGroups/${collection}/fields/${name}`,
  ...(ttlConfig === undefined ? {} : { ttlConfig }),
});

describe('ttlCommand', () => {
  it('builds the gcloud command that enables the policy on expiresAt for the event collection', () => {
    expect(
      ttlCommand({ collection: 'stripeEvents', database: '(default)', project: 'demo-project' }),
    ).toBe(
      "gcloud firestore fields ttls update expiresAt --collection-group=stripeEvents --enable-ttl --database='(default)' --project=demo-project",
    );
  });
  it('refuses values that are not a collection, database or project name', () => {
    for (const bad of ['a b', 'x;y', '$(id)', '', 'a/b', '-x']) {
      expect(() =>
        ttlCommand({ collection: bad, database: '(default)', project: 'demo-project' }),
      ).toThrow(TypeError);
      expect(() =>
        ttlCommand({ collection: 'stripeEvents', database: '(default)', project: bad }),
      ).toThrow(TypeError);
    }
  });
});

describe('ttlStatus', () => {
  it('reports active when the field has a policy in the active state', () => {
    expect(
      ttlStatus([field('stripeEvents', 'expiresAt', { state: 'ACTIVE' })], 'stripeEvents'),
    ).toBe('active');
  });
  it('reports the state of a policy that is not active yet, or needs repair', () => {
    expect(
      ttlStatus([field('stripeEvents', 'expiresAt', { state: 'CREATING' })], 'stripeEvents'),
    ).toBe('creating');
    expect(
      ttlStatus([field('stripeEvents', 'expiresAt', { state: 'NEEDS_REPAIR' })], 'stripeEvents'),
    ).toBe('needs_repair');
  });
  it('reports a policy without a state as unknown_state, and a weird state as unknown_state', () => {
    expect(ttlStatus([field('stripeEvents', 'expiresAt', {})], 'stripeEvents')).toBe(
      'unknown_state',
    );
    expect(
      ttlStatus([field('stripeEvents', 'expiresAt', { state: 'rm -rf' })], 'stripeEvents'),
    ).toBe('unknown_state');
  });
  it('reports missing when the list is empty or holds only other fields or other collections', () => {
    expect(ttlStatus([], 'stripeEvents')).toBe('missing');
    expect(ttlStatus([field('stripeEvents', 'other', { state: 'ACTIVE' })], 'stripeEvents')).toBe(
      'missing',
    );
    expect(
      ttlStatus([field('otherEvents', 'expiresAt', { state: 'ACTIVE' })], 'stripeEvents'),
    ).toBe('missing');
    expect(ttlStatus([field('stripeEvents', 'expiresAt')], 'stripeEvents')).toBe('missing');
  });
  it('reports unreadable for anything that is not a list of objects', () => {
    for (const bad of [null, {}, 'x', 7, [null], [7]])
      expect(ttlStatus(bad, 'stripeEvents')).toBe('unreadable');
  });
});

describe('run', () => {
  const base = ['check', '--project', 'demo-project'];
  function io(listing, fail) {
    const calls = [];
    const lines = [];
    return {
      calls,
      lines,
      deps: {
        exec: (cmd, args) => {
          calls.push([cmd, ...args]);
          if (fail) throw new Error('gcloud: credentials for secret-value');
          return typeof listing === 'string' ? listing : JSON.stringify(listing);
        },
        out: (l) => lines.push(l),
      },
    };
  }

  it('prints the command for `command` and runs nothing', async () => {
    const t = io([]);
    expect(await run({ args: ['command', '--project', 'demo-project'], ...t.deps })).toBe(0);
    expect(t.calls).toEqual([]);
    expect(t.lines).toEqual([
      "gcloud firestore fields ttls update expiresAt --collection-group=stripeEvents --enable-ttl --database='(default)' --project=demo-project",
    ]);
  });
  it('lists the policies with gcloud, without a shell, and exits 0 for an active policy', async () => {
    const t = io([field('stripeEvents', 'expiresAt', { state: 'ACTIVE' })]);
    expect(await run({ args: base, ...t.deps })).toBe(0);
    expect(t.calls).toEqual([
      [
        'gcloud',
        'firestore',
        'fields',
        'ttls',
        'list',
        '--collection-group=stripeEvents',
        '--database=(default)',
        '--project=demo-project',
        '--format=json',
      ],
    ]);
    expect(t.lines).toEqual(['ttl: expiresAt policy on stripeEvents: active']);
  });
  it('exits 1 and says so when there is no policy', async () => {
    const t = io([]);
    expect(await run({ args: base, ...t.deps })).toBe(1);
    expect(t.lines).toEqual(['ttl: expiresAt policy on stripeEvents: missing']);
  });
  it('takes another collection and database', async () => {
    const t = io([field('myEvents', 'expiresAt', { state: 'ACTIVE' })]);
    expect(
      await run({
        args: [...base, '--collection', 'myEvents', '--database', 'named-db'],
        ...t.deps,
      }),
    ).toBe(0);
    expect(t.calls[0]).toContain('--database=named-db');
  });
  it('prints a fixed line when gcloud fails or answers something unreadable, never its message', async () => {
    const failing = io([], true);
    expect(await run({ args: base, ...failing.deps })).toBe(1);
    expect(failing.lines).toEqual(['ttl: could not read the policies']);
    const junk = io('not json');
    expect(await run({ args: base, ...junk.deps })).toBe(1);
    expect(junk.lines).toEqual(['ttl: could not read the policies']);
  });
  it('refuses a missing or unusable project, an unknown action and a bad name, running nothing', async () => {
    for (const args of [
      [],
      ['check'],
      ['check', '--project', 'a b'],
      ['drop', '--project', 'p-1234'],
      ['check', '--project', 'demo-project', '--collection', 'a;b'],
    ]) {
      const t = io([]);
      expect(await run({ args, ...t.deps })).toBe(2);
      expect(t.calls).toEqual([]);
      expect(t.lines).toHaveLength(1);
    }
  });
});

describe('the default command runner', () => {
  it("ignores the child's error output: a project id printed there never reaches this process's stderr", () => {
    const module = pathToFileURL(
      new URL('../scripts/ttl-policy.mjs', import.meta.url).pathname,
    ).href;
    const program = `import(${JSON.stringify(module)}).then((m) => { const out = m.defaultExec(process.execPath, ['-e', "console.error('PROJECT-ID-IN-STDERR'); console.log('[]')"]); process.stdout.write('got:' + out.trim()); });`;
    const result = spawnSync(process.execPath, ['--input-type=module', '-e', program], {
      encoding: 'utf8',
    });
    expect(result.status).toBe(0);
    expect(result.stdout).toBe('got:[]');
    expect(result.stderr).toBe('');
  });
});

describe('when gcloud is missing', () => {
  it('prints its own fixed line, and nothing about the environment', async () => {
    const lines = [];
    const exec = () => {
      throw Object.assign(new Error('spawn gcloud ENOENT /usr/bin:/secret/path'), {
        code: 'ENOENT',
      });
    };
    expect(
      await run({ args: ['check', '--project', 'demo-project'], exec, out: (l) => lines.push(l) }),
    ).toBe(1);
    expect(lines).toEqual(['ttl: gcloud is not installed or not on PATH']);
  });
});

// The output of `gcloud firestore fields ttls list --format=json` as a real project answered it, recorded on 23 Nov 2026 in a project with the policy on
// `stripeEvents` and a second policy on `stripeQueuedEvents` that was created, left to finish and then disabled (project id replaced by `demo-project`).
describe('ttlStatus on recorded gcloud output', () => {
  const recorded = (name) =>
    JSON.parse(readFileSync(new URL(`./fixtures/gcloud-ttl/${name}`, import.meta.url), 'utf8'));
  it('reads the state of a policy that is being created, active, or gone again', () => {
    const creating = recorded('list-one-active-one-creating.json');
    expect(ttlStatus(creating, 'stripeEvents')).toBe('active');
    expect(ttlStatus(creating, 'stripeQueuedEvents')).toBe('creating');
    const active = recorded('list-two-active.json');
    expect(ttlStatus(active, 'stripeQueuedEvents')).toBe('active');
    expect(ttlStatus(recorded('list-after-disable.json'), 'stripeQueuedEvents')).toBe('missing');
  });
  it('reports missing for a collection that has no policy while another has one', () => {
    const only = recorded('list-active-for-events-nothing-for-queued.json');
    expect(ttlStatus(only, 'stripeEvents')).toBe('active');
    expect(ttlStatus(only, 'stripeQueuedEvents')).toBe('missing');
  });
  it('never reports active for a recorded listing whose state word was changed', () => {
    const text = readFileSync(
      new URL('./fixtures/gcloud-ttl/list-two-active.json', import.meta.url),
      'utf8',
    );
    expect(ttlStatus(JSON.parse(text.replace('"ACTIVE"', '"ACTIVE_SOON"')), 'stripeEvents')).toBe(
      'active_soon',
    );
  });
});
