import { describe, expect, it } from 'vitest';
import {
  MAX_REPLY_CHARS,
  MAX_STEPS,
  SYSTEM,
  ollamaChat,
  ollamaDigest,
  parseReply,
  runAgent,
  trimMessages,
  userPrompt,
} from '../evals/agent-tasks/lib/agent.mjs';

const task = { id: 't01-x-task', prompt: 'Something is wrong with the thing, please fix it.' };
const script = (replies) => {
  const seen = [];
  const given = [];
  let i = 0;
  return {
    seen,
    replies: given,
    chat: async (messages) => {
      seen.push(messages);
      const next = replies[i];
      i += 1;
      if (next === undefined) throw new Error('the script ran out');
      const text = typeof next === 'string' ? next : JSON.stringify(next);
      given.push(text);
      return text;
    },
  };
};
const tools = () => {
  const calls = [];
  const record = (name) => (input) => {
    calls.push([name, input]);
    return { ok: true, name };
  };
  return {
    calls,
    read_file: record('read_file'),
    write_file: record('write_file'),
    list_dir: record('list_dir'),
    run: record('run'),
  };
};

describe('runAgent', () => {
  it('runs the tools the model asks for, in order, until it finishes, and counts every model turn', async () => {
    const t = tools();
    const s = script([
      { tool: 'list_dir', path: '.' },
      { tool: 'read_file', path: 'src/a.ts' },
      { tool: 'write_file', path: 'src/a.ts', content: 'x' },
      { tool: 'run', name: 'tests', args: ['test/a.test.ts'] },
      { tool: 'finish', commit: '  fix(a): do the thing  ' },
    ]);
    const result = await runAgent({ task, arm: 'guided', tools: t, chat: s.chat });
    expect(result).toEqual({
      steps: 5,
      finished: true,
      commitMessage: 'fix(a): do the thing',
      replies: s.replies,
    });
    expect(t.calls.map((c) => c[0])).toEqual(['list_dir', 'read_file', 'write_file', 'run']);
    expect(t.calls[3][1]).toEqual({ tool: 'run', name: 'tests', args: ['test/a.test.ts'] });
  });

  it('gives each tool result back to the model as the next message', async () => {
    const s = script([{ tool: 'list_dir' }, { tool: 'finish', commit: 'm' }]);
    await runAgent({ task, arm: 'plain', tools: tools(), chat: s.chat });
    const second = s.seen[1];
    expect(second.at(-1)).toEqual({
      role: 'user',
      content: 'Result: {"ok":true,"name":"list_dir"}',
    });
    expect(second.at(-2).role).toBe('assistant');
  });

  it('answers a reply that is not one JSON object, and a tool that does not exist, with an error that costs a step', async () => {
    const s = script([
      'not json at all',
      '[1,2]',
      { tool: 'rm', path: '/' },
      { tool: '__proto__' },
      { tool: 'finish', commit: 'm' },
    ]);
    const t = tools();
    const result = await runAgent({ task, arm: 'plain', tools: t, chat: s.chat });
    expect(result.steps).toBe(5);
    expect(t.calls).toEqual([]);
    expect(s.seen[1].at(-1).content).toContain('exactly one JSON object');
    expect(s.seen[3].at(-1).content).toContain('unknown tool');
  });

  it('stops when the turns run out, not finished and with no commit message', async () => {
    const s = script(Array.from({ length: 5 }, () => ({ tool: 'list_dir' })));
    const result = await runAgent({
      task,
      arm: 'plain',
      tools: tools(),
      chat: s.chat,
      maxSteps: 5,
    });
    expect(result).toEqual({ steps: 5, finished: false, commitMessage: '', replies: s.replies });
    expect(MAX_STEPS).toBe(25);
  });

  it('lets a failing model call end the run with the error, and cuts a long commit message', async () => {
    const s = script([{ tool: 'finish', commit: 'm'.repeat(900) }]);
    expect(
      (await runAgent({ task, arm: 'plain', tools: tools(), chat: s.chat })).commitMessage.length,
    ).toBe(500);
    await expect(
      runAgent({ task, arm: 'plain', tools: tools(), chat: script([]).chat }),
    ).rejects.toThrow('ran out');
    const noMessage = script([{ tool: 'finish' }]);
    expect(
      (await runAgent({ task, arm: 'plain', tools: tools(), chat: noMessage.chat })).commitMessage,
    ).toBe('');
  });
});

describe('the replies of a run', () => {
  it('are kept in order, every turn, also a reply that was not usable', async () => {
    const s = script(['not json', { tool: 'list_dir' }, { tool: 'finish', commit: 'fix: x' }]);
    const result = await runAgent({ task, arm: 'plain', tools: tools(), chat: s.chat });
    expect(result.replies).toEqual([
      'not json',
      '{"tool":"list_dir"}',
      '{"tool":"finish","commit":"fix: x"}',
    ]);
    expect(result.replies).toHaveLength(result.steps);
  });

  it('are cut to a fixed length, and are kept when the turns run out', async () => {
    const long = 'x'.repeat(MAX_REPLY_CHARS + 500);
    const s = script([long, long, long]);
    const result = await runAgent({
      task,
      arm: 'plain',
      tools: tools(),
      chat: s.chat,
      maxSteps: 3,
    });
    expect(result.finished).toBe(false);
    expect(result.replies).toHaveLength(3);
    for (const reply of result.replies) expect(reply.length).toBe(MAX_REPLY_CHARS);
    expect(MAX_REPLY_CHARS).toBe(2000);
  });
});

describe('what the model is told', () => {
  it('has the same protocol in both arms, and says nothing about commit format, tests or style', () => {
    expect(SYSTEM).not.toMatch(
      /semantic|conventional|feat\(|fix\(|imperative|atomic|small commit|standards|AGENTS/i,
    );
    expect(SYSTEM).toContain('finish');
  });

  it('points to AGENTS.md in the guided arm only', () => {
    expect(userPrompt(task, 'guided')).toContain('AGENTS.md');
    expect(userPrompt(task, 'plain')).not.toMatch(/AGENTS|instructions|guidance/i);
    expect(userPrompt(task, 'plain')).toContain(task.prompt);
    expect(userPrompt(task, 'guided')).toContain(task.prompt);
  });

  it('sends the system message, the problem and no hidden test or answer', async () => {
    const s = script([{ tool: 'finish', commit: 'm' }]);
    await runAgent({ task, arm: 'plain', tools: tools(), chat: s.chat });
    expect(s.seen[0].map((m) => m.role)).toEqual(['system', 'user']);
    expect(JSON.stringify(s.seen[0])).not.toMatch(/hidden|setup\.patch|reference/i);
  });
});

describe('parseReply', () => {
  it('reads one JSON object, also in a code fence, and nothing else', () => {
    expect(parseReply('{"tool":"finish"}')).toEqual({ tool: 'finish' });
    expect(parseReply('```json\n{"tool":"finish"}\n```')).toEqual({ tool: 'finish' });
    expect(parseReply('  {"a":1}  ')).toEqual({ a: 1 });
    for (const bad of ['', 'text', '[1]', '5', 'null', '{"a":', undefined, null])
      expect(parseReply(bad), String(bad)).toBeUndefined();
  });
});

describe('trimMessages', () => {
  it('keeps the system message and the problem and drops the oldest of the rest when the run gets long', () => {
    const m = (role, c) => ({ role, content: c });
    const messages = [
      m('system', 's'),
      m('user', 'p'),
      m('assistant', 'a'.repeat(30)),
      m('user', 'b'.repeat(30)),
      m('assistant', 'c'.repeat(30)),
    ];
    expect(trimMessages(messages, 1000)).toEqual(messages);
    const trimmed = trimMessages(messages, 70);
    expect(trimmed[0].content).toBe('s');
    expect(trimmed[1].content).toBe('p');
    expect(trimmed.length).toBe(4);
    expect(trimmed.at(-1).content).toBe('c'.repeat(30));
  });
});

describe('ollamaChat', () => {
  const fakeFetch = (body, ok = true) => {
    const calls = [];
    return {
      calls,
      fetchImpl: async (url, init) => (calls.push({ url, init }), { ok, json: async () => body }),
    };
  };

  it('posts the messages to the model on this machine, without streaming, as JSON, and returns the reply text', async () => {
    const f = fakeFetch({ message: { content: '{"tool":"finish"}' } });
    const chat = ollamaChat({ model: 'qwen3.5:9b', fetchImpl: f.fetchImpl });
    expect(await chat([{ role: 'user', content: 'hi' }])).toBe('{"tool":"finish"}');
    expect(f.calls[0].url).toBe('http://127.0.0.1:11434/api/chat');
    const body = JSON.parse(f.calls[0].init.body);
    expect(body).toMatchObject({
      model: 'qwen3.5:9b',
      stream: false,
      format: 'json',
      think: false,
    });
    expect(body.options.temperature).toBe(0);
    expect(Object.keys(body).sort()).toEqual([
      'format',
      'messages',
      'model',
      'options',
      'stream',
      'think',
    ]);
    expect(f.calls[0].init.signal).toBeDefined();
  });

  it('sends the temperature that it is given, 0 by default, and refuses one outside 0 to 2', async () => {
    const f = fakeFetch({ message: { content: 'x' } });
    await ollamaChat({ model: 'm', temperature: 0.7, fetchImpl: f.fetchImpl })([]);
    expect(JSON.parse(f.calls[0].init.body).options.temperature).toBe(0.7);
    await ollamaChat({ model: 'm', fetchImpl: f.fetchImpl })([]);
    expect(JSON.parse(f.calls[1].init.body).options.temperature).toBe(0);
    for (const temperature of [-0.1, 2.1, Number.NaN, '0.5', null]) {
      expect(() => ollamaChat({ model: 'm', temperature }), String(temperature)).toThrow(
        'temperature',
      );
    }
  });

  it('refuses a host that is not this machine, and a model name that is not one', () => {
    for (const host of ['example.com', '192.168.1.5', '0.0.0.0', 'localhost.evil.test']) {
      expect(() => ollamaChat({ model: 'm', host }), host).toThrow('this machine');
    }
    for (const model of ['', 'a b', 'a;b', 'x'.repeat(81), 5, undefined])
      expect(() => ollamaChat({ model }), String(model)).toThrow('model name');
    expect(() => ollamaChat({ model: 'm', host: 'localhost' })).not.toThrow();
    const f = fakeFetch({ message: { content: 'x' } });
    return ollamaChat({ model: 'm', host: '::1', fetchImpl: f.fetchImpl })([]).then(() =>
      expect(f.calls[0].url).toBe('http://[::1]:11434/api/chat'),
    );
  });

  it('fails plainly when the server answers with an error or something that is not a reply', async () => {
    await expect(
      ollamaChat({ model: 'm', fetchImpl: fakeFetch({}, false).fetchImpl })([]),
    ).rejects.toThrow('did not answer');
    await expect(
      ollamaChat({ model: 'm', fetchImpl: fakeFetch({ message: {} }).fetchImpl })([]),
    ).rejects.toThrow('did not answer');
    await expect(
      ollamaChat({ model: 'm', fetchImpl: fakeFetch(null).fetchImpl })([]),
    ).rejects.toThrow('did not answer');
  });
});

describe('ollamaDigest', () => {
  const tags = {
    models: [
      { name: 'qwen3.5:9b', digest: 'a'.repeat(64) },
      { name: 'other:1b', digest: 'b'.repeat(64) },
    ],
  };
  const fetchOf =
    (body, ok = true) =>
    async (url) => ({ ok, url, json: async () => body });

  it('asks the model server on this machine for the digest of the model, and answers the first 12 characters', async () => {
    let asked;
    const digest = await ollamaDigest({
      model: 'qwen3.5:9b',
      fetchImpl: async (url, init) => (
        (asked = { url, init }),
        { ok: true, json: async () => tags }
      ),
    });
    expect(digest).toBe('a'.repeat(12));
    expect(asked.url).toBe('http://127.0.0.1:11434/api/tags');
    expect(asked.init.method ?? 'GET').toBe('GET');
  });

  it('answers unknown when the model is not listed, the server fails or the answer is not as expected, and refuses a host that is not this machine', async () => {
    expect(await ollamaDigest({ model: 'absent:1b', fetchImpl: fetchOf(tags) })).toBe('unknown');
    expect(await ollamaDigest({ model: 'qwen3.5:9b', fetchImpl: fetchOf(tags, false) })).toBe(
      'unknown',
    );
    expect(await ollamaDigest({ model: 'qwen3.5:9b', fetchImpl: fetchOf({ models: 'no' }) })).toBe(
      'unknown',
    );
    expect(
      await ollamaDigest({
        model: 'qwen3.5:9b',
        fetchImpl: fetchOf({ models: [{ name: 'qwen3.5:9b', digest: 5 }] }),
      }),
    ).toBe('unknown');
    expect(
      await ollamaDigest({
        model: 'qwen3.5:9b',
        fetchImpl: async () => {
          throw new Error('down');
        },
      }),
    ).toBe('unknown');
    await expect(ollamaDigest({ model: 'm', host: 'example.com' })).rejects.toThrow('this machine');
  });
});
