// Every workflow other than the release workflow is held to a short list, so that none of them can publish. A search for a publish command is
// not enough: a script can publish, and a token can have any name. So such a workflow may run only the commands listed here, use only the
// listed GitHub actions, set only the listed environment names, hold no write permission but `issues`, and read no secret but the test-mode key
// of the integration run. To add a command, add it here in the same pull request, where it is reviewed.
// What this cannot see: what a listed command's script does. Such a script still cannot publish, because the workflow that runs it can get no
// credential for a package registry.
import { createHash } from 'node:crypto';
import { posix } from 'node:path';
import { parseDocument } from 'yaml';

const RUNS = new Set([
  'npm ci',
  'npm run lint',
  'npm run format:check',
  'npm run typecheck',
  'npm run okf:check',
  'npm run okf:check:stale',
  'npm run test:okf',
  'npm run test:coverage',
  'node scripts/health-report.mjs >> "$GITHUB_STEP_SUMMARY"',
  'npm run build',
  'SMOKE_WEBHOOK_SECRET="whsec_$(openssl rand -hex 16)" npm run doctor -- --no-integration',
  'npm run pack:check',
  'npm run pack:install',
  'npm run audit',
  'npm run licence:check',
  'npm run scan:secrets',
  'npm run scan:history',
  'npm run check:empty-files',
  'npm run check:changelog',
  'npm run test:changelog',
  'npm run hygiene',
  'npm run test:standards',
  'npm run test:evals',
  'npm run test:merge-helper',
  'npm run eval:standards',
  'npm run test:emulator',
  'npm run test:mutation -- --base "$BASE_SHA" --markdown "$GITHUB_STEP_SUMMARY"',
  'echo "The mutation run did not finish (tool failure or time limit), so there is no report for this change." >> "$GITHUB_STEP_SUMMARY"',
  'node scripts/pr-checks.mjs --base "$BASE_SHA" --head "$HEAD_SHA"',
]);

/** Commands of several lines, by the SHA-256 of their trimmed text: the upstream watch, and the steps of the integration run and its report. */
const BLOCKS = new Set([
  '456a85856254735cad7c4c74bc61a6a240f1913a4cb6967d2f6f84e017d633e0',
  'e357a28cc5bc0f725db1e978b7d5cea76df932853782d513ca542d8dee19afb1',
  '2d32b11b6bacc5581f23cb2dcb17a1d9cd4b07d69ff82331caef9051c16c2d04',
  'f9aa1e228e7ea33e8980c32c002c612cdf03298ef9a3bcd0844e1379007601f0',
]);

const ACTIONS = /^actions\/(?:checkout|setup-node|setup-java|upload-artifact|download-artifact)@/;
const ENVIRONMENT_NAMES = new Set([
  'BASE_SHA',
  'EVENT',
  'EXPECTED_AUTHOR',
  'GH_TOKEN',
  'HEAD_SHA',
  'LIVE',
  'MANUAL_DRY_RUN',
  'PR_BODY',
  'RUN_URL',
  'STRIPE_TEST_SECRET_KEY',
]);
/** Keys that change what runs a command, or hand a job a protected environment or the secrets. */
const FORBIDDEN_KEYS = new Set([
  '<<',
  'container',
  'defaults',
  'environment',
  'secrets',
  'services',
  'shell',
]);
const TEST_KEY = { file: 'integration-tests.yml', value: '${{ secrets.STRIPE_TEST_SECRET_KEY }}' };

const short = (text) => JSON.stringify(String(text).split('\n')[0].slice(0, 60));

/** -> [problem strings] for the text of a workflow that is not the release workflow. */
export function evaluateOtherWorkflow(file, text) {
  const document = parseDocument(text);
  if (document.errors.length > 0) return [`${file} cannot be read as YAML`];
  const problems = [];
  const refuse = (what) => problems.push(`${file} ${what}: only the release workflow may publish`);
  const walk = (node, key) => {
    if (Array.isArray(node)) {
      for (const item of node) walk(item, key);
      return;
    }
    if (node !== null && typeof node === 'object') {
      for (const [name, value] of Object.entries(node)) {
        if (FORBIDDEN_KEYS.has(name)) refuse(`has the key ${short(name)}`);
        if (name === 'permissions') {
          const entries =
            value !== null && typeof value === 'object' ? Object.entries(value) : null;
          const allowed = ([scope, level]) =>
            level === 'read' || level === 'none' || (scope === 'issues' && level === 'write');
          if (entries === null || !entries.every(allowed))
            refuse('asks for more than read access and issues');
        }
        if (name === 'env') {
          const names = value !== null && typeof value === 'object' ? Object.keys(value) : null;
          if (names === null || !names.every((n) => ENVIRONMENT_NAMES.has(n)))
            refuse('sets an environment name that is not listed');
        }
        if (name === 'run') {
          const command = String(value).trim();
          if (!RUNS.has(command) && !BLOCKS.has(createHash('sha256').update(command).digest('hex')))
            refuse(`runs a command that is not listed (${short(command)})`);
        }
        if (name === 'uses' && !ACTIONS.test(String(value)))
          refuse(`uses ${short(value)}, which is not listed`);
        walk(value, name);
      }
      return;
    }
    if (typeof node !== 'string' || key === 'run') return;
    const expression = key === 'if' || node.includes('${{');
    const allowedKey = posix.basename(file) === TEST_KEY.file && node === TEST_KEY.value;
    if (expression && /\bsecrets\b/i.test(node) && !allowedKey) refuse('reads a secret');
  };
  walk(document.toJS(), '');
  return problems;
}
