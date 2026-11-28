import { readFileSync, readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { evaluateWorkflow } from '../scripts/check-pack.mjs';

const workflow = (step, top = 'permissions:\n  contents: read\n', job = '') =>
  `${top}jobs:\n  a:\n${job}    runs-on: ubuntu-latest\n    steps:\n      - ${step.replace(/\n/g, '\n        ')}\n`;
const problems = (text, name = '.github/workflows/other.yml') => evaluateWorkflow(name, text);
const secret = (name) => `\${{ ${name} }}`;

describe('a workflow other than the release workflow', () => {
  it('is accepted when it keeps to the lists, as the workflows of this repository do', () => {
    expect(problems(workflow('run: npm ci'))).toEqual([]);
    const folder = new URL('../.github/workflows/', import.meta.url);
    for (const name of readdirSync(folder))
      expect(problems(readFileSync(new URL(name, folder), 'utf8'), name), name).toEqual([]);
  });

  it.each([
    ['a script that publishes', workflow('run: node scripts/release.mjs')],
    ['a package script outside the list', workflow('run: npm run release')],
    ['a listed command with more after it', workflow('run: npm ci && ./send.sh')],
    ['a request to the registry', workflow('run: curl -X PUT https://registry.example.test/kit')],
    [
      'a token under another name',
      workflow(`run: npm ci\nenv:\n  RELEASE_AUTH: ${secret('secrets.ANOTHER')}`),
    ],
    [
      'a secret under a listed name',
      workflow(`run: npm ci\nenv:\n  GH_TOKEN: ${secret('secrets.ANOTHER')}`),
    ],
    ['every secret at once', workflow(`run: npm ci\nenv:\n  EVENT: ${secret('toJSON(Secrets)')}`)],
    [
      'the test key outside the integration run',
      workflow(
        `run: npm ci\nenv:\n  STRIPE_TEST_SECRET_KEY: ${secret('secrets.STRIPE_TEST_SECRET_KEY')}`,
      ),
    ],
    [
      'a secret passed to an action',
      workflow(`uses: actions/checkout@v7\nwith:\n  token: ${secret("secrets['ANOTHER']")}`),
    ],
    ['an action of someone else', workflow('uses: someone/publish-action@v1')],
    ['a local action', workflow('uses: ./.github/actions/send')],
    ['another shell', workflow('run: npm ci\nshell: bash ./send.sh {0}')],
    ['a start-up file for the shell', workflow('run: npm ci\nenv:\n  BASH_ENV: ./send.sh')],
    [
      'a protected environment',
      workflow('run: npm ci', undefined, '    environment: npm-publish\n'),
    ],
    [
      'inherited secrets',
      'jobs:\n  a:\n    uses: ./.github/workflows/b.yml\n    secrets: inherit\n',
    ],
    ['all permissions', workflow('run: npm ci', 'permissions: write-all\n')],
    [
      'an identity token written another way',
      workflow('run: npm ci', 'permissions: { "id-token": "write" }\n'),
    ],
    ['package write access', workflow('run: npm ci', 'permissions:\n  packages: write\n')],
    ['text that is not YAML', 'jobs: [\n'],
  ])('is refused with %s', (_name, text) => {
    expect(problems(text).length).toBeGreaterThan(0);
  });

  it('may read the test key in the integration run, in that one form', () => {
    const text = workflow(
      `run: npm ci\nenv:\n  STRIPE_TEST_SECRET_KEY: ${secret('secrets.STRIPE_TEST_SECRET_KEY')}`,
    );
    expect(problems(text, '.github/workflows/integration-tests.yml')).toEqual([]);
  });
});
