import { readFileSync, readFileSync as read } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';

// Safety: a test must never start the real gh command. Any attempt fails the test.
vi.mock('node:child_process', () => ({
  execFile: () => {
    throw new Error('a test tried to start a real command');
  },
}));
import {
  FAILURES_BEFORE_ISSUE,
  INSTALL_DATE,
  MAX_NEW,
  makeFetchText,
  languageOf,
  makeGh,
  parseArgs,
  run,
} from '../scripts/upstream-watch.mjs';

const fx = (name) => readFileSync(new URL(`./fixtures/upstream/${name}`, import.meta.url), 'utf8');
const TODAY = '2026-11-20';
const NOW = Date.parse(`${TODAY}T07:00:00Z`);

describe('the limits', () => {
  it('has an install date that is a plain date, and the limits the design names', () => {
    expect(INSTALL_DATE).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(MAX_NEW).toBe(5);
    expect(FAILURES_BEFORE_ISSUE).toBe(3);
  });
});

/** A fake of the `gh` calls the script uses. It records every write; nothing here reaches GitHub. */
function fakeGh(existing = [], status = null) {
  const calls = [];
  let n = 100;
  return {
    calls,
    issues: existing,
    status,
    ensureLabel: async () => {
      calls.push(['ensureLabel']);
    },
    listIssues: async () => existing,
    createIssue: async (issue) => {
      calls.push(['createIssue', issue.title]);
      n += 1;
      existing.push({ number: n, title: issue.title, body: issue.body, state: 'open' });
      return n;
    },
    findStatus: async () => status,
    saveStatus: async (body) => {
      calls.push(['saveStatus', body]);
      status = { number: 900, body };
    },
  };
}
const fixtureFetch =
  (overrides = {}) =>
  async (url) => {
    const files = {
      'https://github.com/stripe/stripe-node/releases.atom': 'stripe-node.atom',
      'https://github.com/firebase/firebase-functions/releases.atom': 'firebase-tools.atom',
      'https://github.com/firebase/firebase-tools/releases.atom': 'firebase-tools.atom',
      'https://github.com/firebase/firebase-admin-node/releases.atom': 'firebase-tools.atom',
      'https://firebase.blog/rss.xml': 'firebase-blog.rss',
      'https://docs.stripe.com/changelog': 'stripe-changelog.html',
      'https://docs.stripe.com/upgrades': 'stripe-upgrades.html',
      'https://cloud.google.com/firestore/docs/release-notes': 'firestore-release-notes.html',
      'https://firebase.google.com/support/releases': 'firebase-releases.html',
      'https://firebase.google.com/docs/extensions': 'firebase-extensions.html',
      'https://docs.cloud.google.com/functions/docs/concepts/exec': 'cloud-functions-runtime.html',
    };
    if (url in overrides) {
      const v = overrides[url];
      if (v instanceof Error) throw v;
      return v;
    }
    return fx(files[url]);
  };
const quiet = () => {};
const go = (gh, over = {}) =>
  run({ fetchText: fixtureFetch(), gh, now: NOW, installDate: '2026-11-01', log: quiet, ...over });

describe('a run', () => {
  it('opens one issue per new change, each with the label applied by the gh layer, and skips prereleases', async () => {
    const gh = fakeGh();
    const result = await go(gh, { installDate: '2026-10-01', cap: 100 });
    const titles = gh.calls.filter((c) => c[0] === 'createIssue').map((c) => c[1]);
    expect(titles).toContain('stripe-node v23.2.0 released');
    expect(titles.some((t) => /beta|alpha/.test(t))).toBe(false);
    expect(result.prereleasesSkipped).toBeGreaterThanOrEqual(2);
    expect(new Set(titles).size).toBe(titles.length);
  });

  it('does not open an issue twice: a second run finds the markers of the first, open or closed', async () => {
    const gh = fakeGh();
    await go(gh, { cap: 100 });
    const opened = gh.calls.filter((c) => c[0] === 'createIssue').length;
    expect(opened).toBeGreaterThan(0);
    gh.issues.forEach((i, k) => {
      if (k % 2) i.state = 'closed';
    }); // closed ones count as seen too
    const again = await go(gh, { cap: 100 });
    expect(gh.calls.filter((c) => c[0] === 'createIssue')).toHaveLength(opened);
    expect(again.opened).toBe(0);
    expect(again.alreadySeen).toBeGreaterThan(0);
  });

  it('reports only entries from the install date on (the baseline rule)', async () => {
    const gh = fakeGh();
    const result = await go(gh, { installDate: '2026-11-19', cap: 100 });
    const titles = gh.calls.filter((c) => c[0] === 'createIssue').map((c) => c[1]);
    expect(titles).not.toContain('stripe-node v23.1.0 released'); // dated 2026-10-29
    expect(titles).toContain('stripe-node v23.2.0 released'); // dated 2026-11-19, the install date itself
    expect(result.beforeInstall).toBeGreaterThan(0);
  });

  it('opens at most 5 issues in a run, oldest first, with one summary line, and leaves the rest for the next run', async () => {
    const gh = fakeGh();
    const lines = [];
    const result = await go(gh, { installDate: '2026-01-01', log: (l) => lines.push(l) });
    expect(gh.calls.filter((c) => c[0] === 'createIssue')).toHaveLength(MAX_NEW);
    expect(result.opened).toBe(MAX_NEW);
    expect(result.leftForNextRun).toBeGreaterThan(0);
    expect(lines.filter((l) => /left for the next run/.test(l))).toHaveLength(1);
    const next = await go(gh, { installDate: '2026-01-01' });
    expect(next.opened).toBe(MAX_NEW); // the rest, five at a time, nothing opened twice
    const all = gh.issues.map((i) => i.title);
    expect(new Set(all).size).toBe(all.length);
  });

  it('records a page without dates once, and opens another only when its headings change', async () => {
    const gh = fakeGh();
    await go(gh, { cap: 100 });
    const first = gh.issues.filter((i) => i.title.startsWith('Stripe upgrade notes'));
    expect(first.map((i) => i.title)).toEqual(['Stripe upgrade notes: headings recorded']);
    await go(gh, { cap: 100 });
    expect(gh.issues.filter((i) => i.title.startsWith('Stripe upgrade notes'))).toHaveLength(1);
    await go(gh, {
      cap: 100,
      fetchText: fixtureFetch({
        'https://docs.stripe.com/upgrades': fx('stripe-upgrades-changed.html'),
      }),
    });
    expect(
      gh.issues.filter((i) => i.title.startsWith('Stripe upgrade notes')).map((i) => i.title),
    ).toEqual([
      'Stripe upgrade notes: headings recorded',
      'Stripe upgrade notes: headings changed',
    ]);
    await go(gh, {
      cap: 100,
      fetchText: fixtureFetch({
        'https://docs.stripe.com/upgrades': fx('stripe-upgrades-text-only.html'),
      }),
    });
    expect(gh.issues.filter((i) => i.title.startsWith('Stripe upgrade notes'))).toHaveLength(2); // text outside the headings is not a change
  });

  it('dry run prints what it would open and writes nothing: no issue, no label, no status', async () => {
    const gh = fakeGh();
    const lines = [];
    const result = await go(gh, {
      dryRun: true,
      cap: 100,
      log: (l) => lines.push(l),
      fetchText: fixtureFetch({ 'https://docs.stripe.com/changelog': new Error('down') }),
    });
    expect(gh.calls).toEqual([]);
    expect(result.opened).toBe(0);
    expect(result.wouldOpen).toBeGreaterThan(0);
    expect(lines.some((l) => l.startsWith('would open: stripe-node v23.2.0 released'))).toBe(true);
  });

  it('keeps going when one source cannot be read, and says which', async () => {
    const gh = fakeGh();
    const result = await go(gh, {
      cap: 100,
      fetchText: fixtureFetch({ 'https://firebase.blog/rss.xml': new Error('HTTP 500') }),
    });
    expect(result.failed).toEqual(['firebase-blog']);
    expect(gh.calls.filter((c) => c[0] === 'createIssue').length).toBeGreaterThan(0);
  });

  it('treats a body that parses to nothing as a failed read, so a changed layout is noticed', async () => {
    const gh = fakeGh();
    const result = await go(gh, {
      cap: 100,
      fetchText: fixtureFetch({
        'https://docs.stripe.com/changelog': '<html><body>Moved</body></html>',
      }),
    });
    expect(result.failed).toContain('stripe-changelog');
  });
});

describe('a page whose language changed', () => {
  const EXT = 'https://firebase.google.com/docs/extensions';
  const page = (...h) => `<html><body>${h.map((t) => `<h2>${t}</h2>`).join('')}</body></html>`;
  const FA = [
    '\u0642\u0627\u0628\u0644\u06cc\u062a',
    '\u0645\u0631\u0627\u062d\u0644 \u0628\u0639\u062f\u06cc',
  ];
  const baselineBody = (lines) =>
    [
      'The headings of Firebase Extensions docs as of this reading, recorded as the starting point.',
      '',
      '```',
      'headings',
      lines.join('; '),
      '```',
      '',
      '<!-- upstream:06135f22a2d1 -->',
      '<!-- upstream-source:firebase-extensions -->',
    ].join('\n');
  const seeded = (lines) => [
    {
      number: 201,
      title: 'Firebase Extensions docs: headings recorded',
      body: baselineBody(lines),
      state: 'open',
    },
  ];
  const extensions = (gh) => gh.issues.filter((i) => i.title.startsWith('Firebase Extensions'));

  it('does not open an issue for English headings when the recorded headings are in another script, and says so', async () => {
    const gh = fakeGh(seeded(FA));
    const lines = [];
    const result = await go(gh, {
      cap: 100,
      log: (l) => lines.push(l),
      fetchText: fixtureFetch({ [EXT]: page('Key features', 'How it works', 'Next steps') }),
    });
    expect(extensions(gh)).toHaveLength(1);
    expect(result.languageChanged).toEqual(['firebase-extensions']);
    expect(lines.join('\n')).toMatch(/firebase-extensions.*another language.*not compared/);
  });

  it('still opens an issue when the headings really change inside the same language', async () => {
    const english = seeded(['Key features', 'How it works']);
    const gh = fakeGh(english);
    const result = await go(gh, {
      cap: 100,
      fetchText: fixtureFetch({ [EXT]: page('Key features', 'How it works', 'Migration') }),
    });
    expect(extensions(gh).map((i) => i.title)).toEqual([
      'Firebase Extensions docs: headings recorded',
      'Firebase Extensions docs: headings changed',
    ]);
    expect(result.languageChanged).toEqual([]);
    const persian = fakeGh(seeded(FA));
    await go(persian, {
      cap: 100,
      fetchText: fixtureFetch({ [EXT]: page(FA[0], FA[1], '\u062c\u062f\u06cc\u062f') }),
    });
    expect(extensions(persian)).toHaveLength(2);
  });

  it('records a first baseline in any language, and compares only headings pages', async () => {
    const gh = fakeGh();
    await go(gh, { cap: 100, fetchText: fixtureFetch({ [EXT]: page(...FA) }) });
    expect(extensions(gh).map((i) => i.title)).toEqual([
      'Firebase Extensions docs: headings recorded',
    ]);
  });

  it('compares scripts only when both texts have letters, and reads a mostly Latin text as Latin', () => {
    expect(languageOf('Key features; How it works')).toBe('latin');
    expect(languageOf(FA.join('; '))).toBe('other');
    expect(languageOf('2026; 11; 19')).toBe('none');
    expect(languageOf('')).toBe('none');
    expect(languageOf('Fi \u0641\u0627\u0631\u0633\u06cc')).toBe('other');
  });

  it('a recorded text with no letters in it is not a language flip either', async () => {
    const gh = fakeGh(seeded(['2026', '11']));
    const result = await go(gh, {
      cap: 100,
      fetchText: fixtureFetch({ [EXT]: page('Key features', 'How it works') }),
    });
    expect(result.languageChanged).toEqual([]);
    expect(gh.issues.filter((i) => i.title.endsWith('headings changed'))).toHaveLength(1);
  });

  it('a recorded issue with no headings text is not a language flip', async () => {
    const gh = fakeGh([
      {
        number: 201,
        title: 'x',
        body: '<!-- upstream-source:firebase-extensions -->',
        state: 'closed',
      },
    ]);
    const result = await go(gh, {
      cap: 100,
      fetchText: fixtureFetch({ [EXT]: page('Key features', 'How it works') }),
    });
    expect(result.languageChanged).toEqual([]);
    expect(gh.issues.filter((i) => i.title.endsWith('headings changed'))).toHaveLength(1);
  });
});

describe('failure counter', () => {
  const failing = { 'https://firebase.blog/rss.xml': new Error('HTTP 500') };
  const failIssues = (gh) =>
    gh.issues.filter((i) => i.title === 'Upstream watcher cannot read Firebase blog');
  it('opens one issue after the third failed run in a row, and not before', async () => {
    const gh = fakeGh();
    for (let i = 1; i < FAILURES_BEFORE_ISSUE; i += 1) {
      await go(gh, { fetchText: fixtureFetch(failing) });
      expect(failIssues(gh)).toHaveLength(0);
    }
    await go(gh, { fetchText: fixtureFetch(failing) });
    expect(failIssues(gh)).toHaveLength(1);
    expect(failIssues(gh)[0].body).toContain('<!-- upstream-failure:firebase-blog -->');
    await go(gh, { fetchText: fixtureFetch(failing) });
    await go(gh, { fetchText: fixtureFetch(failing) });
    expect(failIssues(gh)).toHaveLength(1); // one, while it is open
  });
  it('starts again after a good read', async () => {
    const gh = fakeGh();
    await go(gh, { fetchText: fixtureFetch(failing) });
    await go(gh, { fetchText: fixtureFetch(failing) });
    await go(gh, {}); // a good run clears the count
    await go(gh, { fetchText: fixtureFetch(failing) });
    await go(gh, { fetchText: fixtureFetch(failing) });
    expect(failIssues(gh)).toHaveLength(0);
  });
  it('counts each source on its own', async () => {
    const gh = fakeGh();
    const a = { 'https://firebase.blog/rss.xml': new Error('x') },
      b = { 'https://docs.stripe.com/upgrades': new Error('x') };
    await go(gh, { fetchText: fixtureFetch(a) });
    await go(gh, { fetchText: fixtureFetch(b) });
    await go(gh, { fetchText: fixtureFetch(a) });
    expect(
      gh.issues.filter((i) => i.title.startsWith('Upstream watcher cannot read')),
    ).toHaveLength(0);
  });
  it('writes nothing about failures in a dry run', async () => {
    const gh = fakeGh();
    for (let i = 0; i < 4; i += 1) await go(gh, { dryRun: true, fetchText: fixtureFetch(failing) });
    expect(gh.calls).toEqual([]);
  });
  it('keeps the counts only in a status issue that holds source ids and numbers', async () => {
    const gh = fakeGh();
    await go(gh, { fetchText: fixtureFetch(failing) });
    const saved = gh.calls.find((c) => c[0] === 'saveStatus')[1];
    expect(saved).toContain('<!-- upstream-failures:{"firebase-blog":1} -->');
    expect(saved).not.toMatch(/HTTP 500|down/);
  });
});

describe('the fetch layer', () => {
  const response = (body, init = {}) => ({
    ok: true,
    status: 200,
    url: 'https://example.test/x',
    text: async () => body,
    ...init,
  });
  it('returns the text of a successful https response and sends a plain user agent', async () => {
    let seen;
    const fetchText = makeFetchText(async (url, options) => {
      seen = { url, options };
      return response('hello');
    });
    expect(await fetchText('https://example.test/x')).toBe('hello');
    expect(seen.options.headers['user-agent']).toMatch(/^[a-z-]+\/\d/);
    expect(seen.options.signal).toBeDefined();
  });
  it('asks for English on every read, so a page is not served in the language of the runner', async () => {
    const headers = [];
    const fetchText = makeFetchText(async (url, options) => {
      headers.push(options.headers);
      return response('x');
    });
    for (const url of ['https://example.test/a', 'https://example.test/b']) await fetchText(url);
    expect(headers).toHaveLength(2);
    for (const h of headers) expect(h['accept-language']).toMatch(/^en(-[A-Z]{2})?\b/);
  });
  it('refuses a non-https address, a failing status and a body over the size limit', async () => {
    await expect(makeFetchText(async () => response('x'))('http://example.test/x')).rejects.toThrow(
      /https/,
    );
    await expect(
      makeFetchText(async () => response('x', { ok: false, status: 503 }))(
        'https://example.test/x',
      ),
    ).rejects.toThrow('HTTP 503');
    await expect(
      makeFetchText(async () => response('x'.repeat(9_000_000)))('https://example.test/x'),
    ).rejects.toThrow(/too large/);
    await expect(
      makeFetchText(async () => response('x', { url: 'http://elsewhere.test/x' }))(
        'https://example.test/x',
      ),
    ).rejects.toThrow(/https/);
  });
});

describe('the gh layer', () => {
  it('runs gh with an argument list and no shell, lists issues of the label in every state, and applies the label on create', async () => {
    const calls = [];
    const gh = makeGh({
      runGh: async (args, input) => {
        calls.push({ args, input });
        return args.includes('list')
          ? JSON.stringify([{ number: 4, title: 't', body: 'b', state: 'OPEN' }])
          : 'https://github.com/o/r/issues/7\n';
      },
    });
    expect(await gh.listIssues()).toEqual([{ number: 4, title: 't', body: 'b', state: 'open' }]);
    expect(calls[0].args).toEqual(
      expect.arrayContaining([
        'issue',
        'list',
        '--label',
        'upstream-change',
        '--state',
        'all',
        '--json',
      ]),
    );
    expect(await gh.createIssue({ title: 'T', body: 'B' })).toBe(7);
    const create = calls.at(-1);
    expect(create.args).toEqual(
      expect.arrayContaining([
        'issue',
        'create',
        '--title',
        'T',
        '--label',
        'upstream-change',
        '--body-file',
        '-',
      ]),
    );
    expect(create.input).toBe('B');
    for (const c of calls) expect(c.args.every((a) => typeof a === 'string')).toBe(true);
  });
  it('finds and saves the status issue by its title, and gives it no label', async () => {
    const calls = [];
    const gh = makeGh({
      runGh: async (args, input) => {
        calls.push({ args, input });
        return args.includes('list')
          ? JSON.stringify([
              { number: 9, title: 'Upstream watcher status', body: 'old', state: 'OPEN' },
            ])
          : '';
      },
    });
    expect(await gh.findStatus()).toMatchObject({ number: 9, body: 'old' });
    await gh.saveStatus('new');
    expect(calls.at(-1).args).toEqual(
      expect.arrayContaining(['issue', 'edit', '9', '--body-file', '-']),
    );
    expect(calls.flatMap((c) => c.args)).not.toContain('--label');
  });
  it('creates the status issue when there is none, and the label when it is missing', async () => {
    const calls = [];
    const gh = makeGh({
      runGh: async (args) => {
        calls.push(args);
        return args.includes('list') ? '[]' : 'https://github.com/o/r/issues/5\n';
      },
    });
    await gh.saveStatus('first');
    expect(
      calls.some(
        (a) =>
          a.includes('create') && a.includes('Upstream watcher status') && !a.includes('--label'),
      ),
    ).toBe(true);
    await gh.ensureLabel();
    expect(
      calls.some(
        (a) =>
          a.includes('label') &&
          a.includes('create') &&
          a.includes('upstream-change') &&
          a.includes('--force'),
      ),
    ).toBe(true);
  });
  it('passes --repo only when one is given', async () => {
    const seen = [];
    await makeGh({
      repo: 'owner/name',
      runGh: async (args) => {
        seen.push(args);
        return '[]';
      },
    }).listIssues();
    await makeGh({
      runGh: async (args) => {
        seen.push(args);
        return '[]';
      },
    }).listIssues();
    expect(seen[0]).toEqual(expect.arrayContaining(['--repo', 'owner/name']));
    expect(seen[1]).not.toContain('--repo');
  });
});

describe('onItem', () => {
  it('is called once for each change the run chose, with its source, entry and issue, in a dry run too, and not for a change that is already seen', async () => {
    const seen = [];
    const onItem = (item) => seen.push(item);
    const dry = await go(fakeGh(), { installDate: '2026-10-01', cap: 100, dryRun: true, onItem });
    expect(seen).toHaveLength(dry.wouldOpen);
    expect(seen.length).toBeGreaterThan(2);
    for (const item of seen) {
      expect(typeof item.source.id).toBe('string');
      expect(typeof item.entry.title).toBe('string');
      expect(item.issue.title.length).toBeGreaterThan(3);
    }
    const gh = fakeGh();
    await go(gh, { installDate: '2026-10-01', cap: 100 }); // opens everything, so the issues now carry their markers
    const again = [];
    await go(gh, { installDate: '2026-10-01', cap: 100, onItem: (item) => again.push(item) });
    expect(again).toEqual([]);
  });

  it('is not needed: a run without it works as before, and a throw from it ends the run', async () => {
    const gh = fakeGh();
    await expect(
      go(gh, { installDate: '2026-10-01', onItem: () => Promise.reject(new Error('stop')) }),
    ).rejects.toThrow('stop');
    expect((await go(fakeGh(), { installDate: '2026-10-01' })).opened).toBeGreaterThan(0);
  });
});

describe('the command line and the source', () => {
  it('reads --drafts with a folder, and refuses it without one', () => {
    expect(parseArgs(['--drafts', 'notes'])).toEqual({ dryRun: false, drafts: 'notes' });
    expect(parseArgs(['--dry-run', '--drafts', 'a/b'])).toEqual({ dryRun: true, drafts: 'a/b' });
    for (const bad of [['--drafts'], ['--drafts', '--dry-run']])
      expect(() => parseArgs(bad)).toThrow(/usage/);
  });

  it('reads --dry-run, --repo and --since, and refuses anything else', () => {
    expect(parseArgs([])).toEqual({ dryRun: false });
    expect(parseArgs(['--dry-run', '--repo', 'o/r', '--since', '2026-11-19'])).toEqual({
      dryRun: true,
      repo: 'o/r',
      installDate: '2026-11-19',
    });
    for (const bad of [
      ['--nope'],
      ['--repo'],
      ['--repo', 'bad repo'],
      ['--since', 'yesterday'],
      ['extra'],
    ])
      expect(() => parseArgs(bad)).toThrow(/usage/);
  });
  it('never runs fetched text and starts nothing but the gh command', () => {
    const src = ['text', 'sources', 'issue', 'watch']
      .map((name) => read(new URL(`../scripts/upstream-${name}.mjs`, import.meta.url), 'utf8'))
      .join('\n');
    expect(src).not.toMatch(/\beval\s*\(|new Function|node:vm|\bimport\s*\(|require\(/);
    expect(src).not.toMatch(/(?<![\w.])exec\s*\(|execSync|spawnSync|shell\s*:\s*true/);
    expect((src.match(/execFile\(/g) ?? []).length).toBe(1);
    expect(src).not.toMatch(/writeFile|appendFile|mkdir|rmSync|unlink|process\.env/);
  });
});
