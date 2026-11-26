// No model is started without the flag of the owner, and none that runs elsewhere.
import { spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ollamaChat, ollamaDigest } from '../evals/agent-tasks/lib/agent.mjs';
import { APPROVAL_FLAG, parseArgs, requireOwnerApproval } from '../evals/agent-tasks/run.mjs';
import { temp } from './support/agent-tasks-workdir.mjs';

describe('starting a model', () => {
  const runner = new URL('../evals/agent-tasks/run.mjs', import.meta.url).pathname;
  /** Starts the runner with every network call recorded, and answered by nobody. */
  const start = (...args) => {
    const spy = join(temp('guard-spy-'), 'spy.mjs');
    writeFileSync(
      spy,
      "globalThis.fetch = async (url) => { console.log('FETCH ' + url); throw new Error('no network in this test'); };\n",
    );
    return spawnSync(process.execPath, ['--import', spy, runner, ...args], { encoding: 'utf8' });
  };

  it.each([
    [['--agent', 'local', '--model', 'm']],
    [['--agent', 'local', '--model', 'm', '--arm', 'plain', '--tasks', 't07-list-limit-one']],
  ])('is refused without the flag of the owner: %j', (args) => {
    const done = start(...args);
    expect(done.status).toBe(2);
    expect(done.stderr).toContain('refused without --owner-approved-model-run');
    expect(done.stdout).toBe('');
  });

  it('is refused for a hosted model, with and without the flag', () => {
    expect(start('--agent', 'hosted', '--model', 'm', APPROVAL_FLAG).status).toBe(2);
    expect(() => requireOwnerApproval({ agent: 'local' })).toThrow('approval');
    expect(() => requireOwnerApproval({ approved: 'yes' })).toThrow('approval');
    expect(() => requireOwnerApproval({ approved: true })).not.toThrow();
    expect(parseArgs(['--agent', 'local', '--model', 'm']).approved).toBeUndefined();
    expect(parseArgs(['--agent', 'local', '--model', 'm', APPROVAL_FLAG]).approved).toBe(true);
  });

  it.each(['big:cloud', 'big:120b-cloud', 'BIG-CLOUD'])(
    'is refused for a model served from elsewhere: %s',
    (model) => {
      expect(() => ollamaChat({ model, fetchImpl: () => expect.unreachable() })).toThrow(
        'must run on this machine',
      );
    },
  );

  it('follows no redirect of the model server', async () => {
    const seen = [];
    const fetchImpl = (url, options) => {
      seen.push(options.redirect);
      return Promise.resolve({ ok: true, json: () => ({ message: { content: '{}' } }) });
    };
    await ollamaChat({ model: 'local-model', fetchImpl })([]);
    await ollamaDigest({ model: 'local-model', fetchImpl });
    expect(seen).toEqual(['error', 'error']);
  });
});
