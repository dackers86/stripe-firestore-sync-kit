import { describe, expect, it } from 'vitest';
import { ollamaAsk } from '../evals/standards/agents.mjs';

describe('ollamaAsk', () => {
  const fake = (body, ok = true) => {
    const calls = [];
    return {
      calls,
      fetchImpl: async (url, init) => (calls.push({ url, init }), { ok, json: async () => body }),
    };
  };

  it('asks the model server on this machine for prose, with the temperature it is given', async () => {
    const f = fake({ message: { content: 'the reply' } });
    const ask = ollamaAsk({ model: 'qwen3.5:9b', temperature: 0.7, fetchImpl: f.fetchImpl });
    expect(await ask('the prompt')).toEqual({ text: 'the reply' });
    expect(f.calls[0].url).toBe('http://127.0.0.1:11434/api/chat');
    const body = JSON.parse(f.calls[0].init.body);
    expect(body).toMatchObject({
      model: 'qwen3.5:9b',
      stream: false,
      think: false,
      messages: [{ role: 'user', content: 'the prompt' }],
    });
    expect(body.options.temperature).toBe(0.7);
    expect(body).not.toHaveProperty('format');
    expect(f.calls[0].init.signal).toBeDefined();
    expect(f.calls[0].init.redirect).toBe('error'); // a local server cannot send the prompt on to another address
  });

  it('needs an explicit temperature from 0 to 2, a model name, and a server on this machine', () => {
    expect(() => ollamaAsk({ model: 'm' })).toThrow(/temperature/);
    for (const temperature of [-1, 2.5, Number.NaN, '0.5']) {
      expect(() => ollamaAsk({ model: 'm', temperature }), String(temperature)).toThrow(
        /temperature/,
      );
    }
    for (const model of ['', 'a b', 'a;b', 5, undefined]) {
      expect(() => ollamaAsk({ model, temperature: 0 }), String(model)).toThrow(/model name/);
    }
    for (const host of ['example.com', '192.168.1.5', '0.0.0.0']) {
      expect(() => ollamaAsk({ model: 'm', temperature: 0, host }), host).toThrow(/this machine/);
    }
  });

  it('fails without echoing anything when the server does not answer or answers something else', async () => {
    await expect(
      ollamaAsk({ model: 'm', temperature: 0, fetchImpl: fake({}, false).fetchImpl })('p'),
    ).rejects.toThrow('the model did not answer');
    await expect(
      ollamaAsk({ model: 'm', temperature: 0, fetchImpl: fake({ message: {} }).fetchImpl })('p'),
    ).rejects.toThrow('the model did not answer');
  });
});
