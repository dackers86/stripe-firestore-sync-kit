import { describe, expect, it } from 'vitest';
import {
  checkAuthors,
  checkBoxes,
  checkStateTable,
  checkPaths,
  checkTrailers,
  parseArgs,
  run,
} from '../scripts/pr-checks.mjs';

const body = (boxes) =>
  `## Description\n\nwhat and why\n\n## Acceptance criteria\n\n${boxes}\n\n## Testing\n\nRun: \`npm run ci\`\n`;
// built at run time, so that no file of the repository holds the trailer words that the hygiene check looks for
const CO = 'Co-';
const OWNER = 'Example Owner <owner@example.test>';
const commit = (over = {}) => ({
  sha: 'a'.repeat(40),
  author: OWNER,
  message: 'fix(webhook): accept a body of exactly the limit\n\nthe body says why\n',
  ...over,
});

describe('checkBoxes', () => {
  it('passes when every acceptance box is ticked, and names an unticked one', () => {
    expect(checkBoxes(body('- [x] one\n- [X] two'))).toEqual([]);
    expect(checkBoxes(body('- [x] one\n- [ ] two\n- [ ] three'))).toEqual([
      'pr-box-unticked: 2 acceptance boxes are not ticked',
    ]);
    expect(checkBoxes(body('- [ ] only'))).toEqual([
      'pr-box-unticked: 1 acceptance box is not ticked',
    ]);
  });

  it('reads only the acceptance section: an unticked box elsewhere is not its business, and a missing section is left to the standards check', () => {
    const elsewhere = `## Description\n\n- [ ] a todo in the description\n\n## Acceptance criteria\n\n- [x] done\n\n## Testing\n\n- [ ] not here\n`;
    expect(checkBoxes(elsewhere)).toEqual([]);
    for (const none of ['', undefined, null, '## Description\n\nno criteria here']) {
      expect(checkBoxes(none), String(none)).toEqual([]);
    }
  });

  it('ignores a box that is inside a comment', () => {
    expect(checkBoxes(body('<!-- - [ ] hidden -->\n- [x] real'))).toEqual([]);
  });
});

describe('checkAuthors', () => {
  it('passes when every commit is by the expected author, and names the commit that is not', () => {
    expect(checkAuthors([commit(), commit({ sha: 'b'.repeat(40) })], OWNER)).toEqual([]);
    const other = commit({ sha: 'c'.repeat(40), author: 'Someone Else <else@example.test>' });
    expect(checkAuthors([commit(), other], OWNER)).toEqual([
      `commit-author: ${'c'.repeat(12)} is not by the expected author`,
    ]);
  });

  it('compares the whole identity, case-sensitive on the address, and never prints it', () => {
    const near = commit({ author: 'Example Owner <OWNER@example.test>' });
    const out = checkAuthors([near], OWNER).join('\n');
    expect(out).toContain('commit-author');
    expect(out).not.toContain('example.test');
    expect(out).not.toContain('Example Owner');
  });

  it('says that the check was skipped, and does not fail, when no expected author is set', () => {
    expect(checkAuthors([commit({ author: 'x <y@z.test>' })], undefined)).toEqual([]);
    expect(checkAuthors([commit()], '')).toEqual([]);
  });
});

describe('checkTrailers', () => {
  it('names a commit whose message ends with a trailer, such as a co-author line or a sign line', () => {
    for (const trailer of [
      `${CO}authored-by: A Bot <bot@example.test>`,
      'Signed-off-by: A <a@example.test>',
      'Reviewed-by: A <a@example.test>',
      'Generated-by: a tool',
    ]) {
      const c = commit({ message: `fix: do it\n\nthe body says why\n\n${trailer}\n` });
      expect(checkTrailers([c]), trailer).toEqual([
        `commit-trailer: ${'a'.repeat(12)} ends with a trailer`,
      ]);
    }
  });

  it('allows a message without a trailer, a breaking change footer, and a colon in the body', () => {
    expect(checkTrailers([commit()])).toEqual([]);
    expect(
      checkTrailers([
        commit({ message: 'feat: x\n\nwhy\n\nBREAKING CHANGE: the old call is gone\n' }),
      ]),
    ).toEqual([]);
    expect(
      checkTrailers([
        commit({
          message:
            'fix: x\n\nThe reason: it was wrong.\nAnother: line in the body.\n\nMore text.\n',
        }),
      ]),
    ).toEqual([]);
  });
});

describe('checkPaths', () => {
  const entry = (path, mode = '100644') => ({ path, mode });

  it('names a symbolic link, and a path that is under node_modules or dist, in the diff', () => {
    expect(checkPaths([entry('src/a.ts'), entry('docs/x.md')])).toEqual([]);
    expect(checkPaths([entry('src/link.ts', '120000')])).toEqual([
      'tracked-path: src/link.ts is a symbolic link',
    ]);
    expect(checkPaths([entry('node_modules/pkg/index.js')])).toEqual([
      'tracked-path: node_modules/pkg/index.js is under node_modules',
    ]);
    expect(checkPaths([entry('packages/a/dist/index.js')])).toEqual([
      'tracked-path: packages/a/dist/index.js is under dist',
    ]);
  });

  it('does not take a name that only contains the words, and shows nothing for a removed file', () => {
    expect(
      checkPaths([
        entry('src/distance.ts'),
        entry('docs/node_modules_note.md'),
        entry('src/mydist/a.ts'),
      ]),
    ).toEqual([]);
    expect(checkPaths([{ path: 'dist/old.js', mode: '000000' }])).toEqual([]);
  });
});

describe('parseArgs', () => {
  const sha = 'd'.repeat(40);
  it('reads the base and the head as full hashes, and refuses anything else', () => {
    expect(parseArgs(['--base', sha, '--head', sha])).toEqual({ base: sha, head: sha });
    for (const bad of [
      [],
      ['--base', sha],
      ['--base', 'main', '--head', sha],
      ['--base', sha, '--head', 'x;rm'],
      ['--nope'],
    ]) {
      expect(() => parseArgs(bad), bad.join(' ')).toThrow(/usage/);
    }
  });
});

describe('checkStateTable', () => {
  const entry = (path) => [{ path, mode: '100644' }];
  const table = (rows) =>
    `${body('- [x] one')}\n## State table\n\n| Subscription or payment state | Proven with |\n| --- | --- |\n${rows}\n`;
  const money = entry('src/erasure/erase-user.ts');

  it('asks nothing of a change outside money and erasure', () => {
    for (const path of ['README.md', 'src/catalogue/sync.ts', 'test/checkout.test.ts'])
      expect(checkStateTable(body('- [x] one'), entry(path)), path).toEqual([]);
  });

  it('refuses a missing or empty table on each money or erasure path, also for a removed file', () => {
    for (const path of [
      'src/checkout/a.ts',
      'src/payment-sheet/a.ts',
      'src/payments/a.ts',
      'src/subscriptions/a.ts',
      'src/invoices/a.ts',
      'src/erasure/a.ts',
      'src/auth/a.ts',
      'function-kit/src/checkout.ts',
      'function-kit/src/wire.ts',
    ]) {
      for (const text of [body('- [x] one'), table(''), table('<!-- | a | simulated client | -->')])
        expect(checkStateTable(text, entry(path)), path).toEqual([
          expect.stringContaining('state-table-missing'),
        ]);
    }
    expect(checkStateTable(undefined, [{ path: 'src/auth/a.ts', mode: '000000' }])).toHaveLength(1);
  });

  it('takes rows that say how each state was proven, and names a row that does not', () => {
    const rows =
      '| active | Stripe test clock |\n| past due | simulated client |\n| unpaid | not proven |';
    expect(checkStateTable(table(rows), money)).toEqual([]);
    for (const bad of ['| active | |', '| active | yes |', '| | simulated client |'])
      expect(checkStateTable(table(`${rows}\n${bad}`), money), bad).toEqual([
        expect.stringContaining('state-table-row'),
      ]);
  });
});

describe('run', () => {
  const sha = 'd'.repeat(40);
  const options = { base: sha, head: sha };
  const git =
    (overrides = {}) =>
    async (args) => {
      const key = args[0];
      if (key in overrides) return overrides[key];
      if (key === 'log') return `${'a'.repeat(40)}\u0001${OWNER}\u0001fix: x\n\nwhy\n\u0002`;
      if (key === 'diff') return ':100644 100644 aaa bbb M\u0000src/a.ts\u0000';
      return '';
    };
  const env = (e = {}) => ({ PR_BODY: body('- [x] ok'), EXPECTED_AUTHOR: OWNER, ...e });
  const go = async (e, g) => {
    const lines = [];
    const code = await run(options, { git: g ?? git(), env: env(e), log: (l) => lines.push(l) });
    return { code, text: lines.join('\n') };
  };

  it('exits 0 for a clean pull request, and says what it checked', async () => {
    const r = await go();
    expect(r.code).toBe(0);
    expect(r.text).toContain('pr-checks: 0 violation(s)');
  });

  it('exits 1 and names every violation, with a plain reason, for a pull request that breaks several rules', async () => {
    const r = await go(
      { PR_BODY: body('- [ ] not done'), EXPECTED_AUTHOR: 'Other <o@example.test>' },
      git({
        log: `${'a'.repeat(40)}\u0001${OWNER}\u0001fix: x\n\nwhy\n\n${CO}authored-by: B <b@example.test>\n\u0002`,
        diff: ':100644 120000 aaa bbb M\u0000src/link.ts\u0000:000000 100644 aaa bbb A\u0000node_modules/x.js\u0000',
      }),
    );
    expect(r.code).toBe(1);
    for (const reason of [
      'pr-box-unticked',
      'commit-author',
      'commit-trailer',
      'tracked-path: src/link.ts',
      'tracked-path: node_modules/x.js',
    ]) {
      expect(r.text, reason).toContain(reason);
    }
    expect(r.text).toContain('pr-checks: 5 violation(s)');
  });

  it('says that the author check is skipped when no author is set, and still checks the rest', async () => {
    const r = await go({ EXPECTED_AUTHOR: undefined, PR_BODY: body('- [ ] x') });
    expect(r.text).toContain('author check skipped');
    expect(r.code).toBe(1);
  });

  it('exits 1 with a plain line, not a stack, when git fails, and never shows the body or an address', async () => {
    const r = await go({}, async () => {
      throw new Error('git failed: secret-detail-in-error');
    });
    expect(r.code).toBe(1);
    expect(r.text).toContain('pr-checks: could not read the commits');
    expect(r.text).not.toContain('secret-detail-in-error');
  });
});
