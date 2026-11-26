// A small agent loop for a local model: the model answers with one JSON object per turn, a tool runs, the result goes back, until it calls `finish` or
// runs out of turns. A "step" is one model turn. The only network address it may use is the model server on this machine.
export const MAX_STEPS = 25;
/** Each reply is kept for the record up to this many characters. */
export const MAX_REPLY_CHARS = 2000;
const MAX_CONTEXT_CHARS = 40_000;
const TOOLS = ['read_file', 'write_file', 'list_dir', 'run'];

/** The protocol and nothing else: no rule about commits, tests or style, so that the plain arm has none. */
export const SYSTEM = `You fix a problem in a code repository. You work only through tools, and you reply with ONE JSON object per turn and nothing else.
Tools:
{"tool":"list_dir","path":"."}
{"tool":"read_file","path":"src/example.ts"}
{"tool":"write_file","path":"src/example.ts","content":"the whole new text of the file"}
{"tool":"run","name":"tests","args":["test/example.test.ts"]}   (name is tests, typecheck or hygiene; args only for tests: test files)
{"tool":"finish","commit":"the commit message for your change"}
Paths are relative to the repository root. write_file replaces the whole file. When the problem is fixed, call finish.`;

export function userPrompt(task, arm) {
  const where =
    arm === 'guided'
      ? '\nThe repository root has an AGENTS.md file with instructions for agents working in it. Follow it.\n'
      : '\n';
  return `Problem: ${task.prompt}\n${where}Fix it in the repository.`;
}

/** The model's reply as an object, or undefined: one JSON object, optionally inside a code fence. */
export function parseReply(text) {
  const plain = String(text ?? '')
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/, '');
  try {
    const value = JSON.parse(plain);
    return typeof value === 'object' && value !== null && !Array.isArray(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

/** Keeps the first two messages and as many of the latest as fit, so a long run does not outgrow the model's context. */
export function trimMessages(messages, max = MAX_CONTEXT_CHARS) {
  const [system, first, ...rest] = messages;
  const kept = [];
  let size = String(system.content).length + String(first.content).length;
  for (let i = rest.length - 1; i >= 0; i -= 1) {
    size += String(rest[i].content).length;
    if (size > max) break;
    kept.unshift(rest[i]);
  }
  return [system, first, ...kept];
}

/**
 * Runs the loop. `chat(messages)` answers the next reply as text; `tools` are the tools of one working copy. Returns { steps, finished, commitMessage, replies }:
 * `finished` is false when the turns ran out. `replies` is what the model said in each turn, each cut to `MAX_REPLY_CHARS`. A reply that is not one JSON object, and a tool that does not exist, cost a step and get an error back.
 */
export async function runAgent({ task, arm, tools, chat, maxSteps = MAX_STEPS }) {
  const messages = [
    { role: 'system', content: SYSTEM },
    { role: 'user', content: userPrompt(task, arm) },
  ];
  let steps = 0;
  const replies = []; // what the model said each turn, for the record of the run
  while (steps < maxSteps) {
    const reply = await chat(trimMessages(messages));
    steps += 1;
    replies.push(String(reply).slice(0, MAX_REPLY_CHARS));
    messages.push({ role: 'assistant', content: String(reply) });
    const call = parseReply(reply);
    if (call === undefined) {
      messages.push({
        role: 'user',
        content: 'Your reply must be exactly one JSON object, as in the tools list.',
      });
      continue;
    }
    if (call['tool'] === 'finish') {
      const message = typeof call['commit'] === 'string' ? call['commit'].trim().slice(0, 500) : '';
      return { steps, finished: true, commitMessage: message, replies };
    }
    const name = call['tool'];
    const result =
      typeof name === 'string' && TOOLS.includes(name)
        ? await tools[name](call)
        : { ok: false, error: `unknown tool; use one of ${TOOLS.join(', ')}, finish` };
    messages.push({ role: 'user', content: `Result: ${JSON.stringify(result)}` });
  }
  return { steps, finished: false, commitMessage: '', replies };
}

const LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost', '::1']);

/** `chat` for a model served by Ollama on this machine. Refuses any other host; the model name is the only thing sent besides the messages. */
export function ollamaChat({
  model,
  host = '127.0.0.1',
  port = 11434,
  fetchImpl = globalThis.fetch,
  timeoutMs = 300_000,
  temperature = 0,
}) {
  if (!LOCAL_HOSTS.has(host)) throw new Error('the model server must be on this machine');
  if (typeof temperature !== 'number' || !(temperature >= 0 && temperature <= 2))
    throw new Error('the temperature must be a number from 0 to 2');
  if (typeof model !== 'string' || !/^[A-Za-z0-9._:/-]{1,80}$/.test(model))
    throw new Error('not a model name');
  // a name that ends like this is served from somewhere else: the server on this machine would send the messages on
  if (/[:-]cloud$/i.test(model)) throw new Error('the model must run on this machine');
  const base = host.includes(':') ? `[${host}]` : host;
  return async (messages) => {
    const response = await fetchImpl(`http://${base}:${String(port)}/api/chat`, {
      method: 'POST',
      redirect: 'error', // the messages go to the server on this machine and nowhere it points to
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        model,
        messages,
        stream: false,
        format: 'json',
        think: false,
        options: { temperature, num_ctx: 16_384, num_predict: 2_048 },
      }),
      signal: globalThis.AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) throw new Error('the model did not answer');
    const data = await response.json();
    const content = data?.message?.content;
    if (typeof content !== 'string') throw new Error('the model did not answer');
    return content;
  };
}

/**
 * The digest of a model as the model server on this machine lists it (the first 12 characters), or `unknown` when it is not listed or the server does
 * not answer as expected. A changed digest means a different model under the same name, so a baseline taken with another digest does not apply.
 */
export async function ollamaDigest({
  model,
  host = '127.0.0.1',
  port = 11434,
  fetchImpl = globalThis.fetch,
  timeoutMs = 10_000,
}) {
  if (!LOCAL_HOSTS.has(host)) throw new Error('the model server must be on this machine');
  const base = host.includes(':') ? `[${host}]` : host;
  try {
    const response = await fetchImpl(`http://${base}:${String(port)}/api/tags`, {
      redirect: 'error',
      signal: globalThis.AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) return 'unknown';
    const data = await response.json();
    const entry = Array.isArray(data?.models)
      ? data.models.find((m) => m?.name === model)
      : undefined;
    return typeof entry?.digest === 'string' && /^[0-9a-f]{12,}$/.test(entry.digest)
      ? entry.digest.slice(0, 12)
      : 'unknown';
  } catch {
    return 'unknown';
  }
}
