import { describe, expect, it } from 'vitest';
import { redact, runRedacted } from '../scripts/redact-output.mjs';

// Made-up values built at run time: no key or secret is written in the repository.
const body = 'A1b2C3d4E5f6G7h8';
const KEY = ['sk', 'test', body].join('_');
const hidden = (text, secrets) => {
  const out = redact(text, secrets);
  for (const part of [body, body.slice(-4), 'sk_test', 'rk_live', 'whsec_', 'ek_test'])
    expect(out, `${part} in: ${out}`).not.toContain(part);
  return out;
};

describe('the output of an integration run holds no key or part of one', () => {
  it('removes a key, the masked form Stripe prints in its error, and the other secrets', () => {
    for (const line of [
      `STRIPE_TEST_SECRET_KEY=${KEY}`,
      `Error: Invalid API Key provided: sk_test_********************${body.slice(-4)}`,
      `message: 'Invalid API Key provided: ****${body.slice(-4)}'`,
      `restricted ${['rk', 'live', body].join('_')} and ${['ek', 'test', body].join('_')}`,
      `signing ${['whsec', body + '+/='].join('_')}`,
    ])
      expect(hidden(line)).toContain('[removed');
  });

  it('removes the prefix of a masked key too, also when it was given the key', () => {
    hidden(`Invalid API Key provided: sk_test_********************${body.slice(-4)}`, [KEY]);
  });

  it('removes the key it was given wherever it stands, and its end after other text', () => {
    expect(hidden(`x${KEY}y`, [KEY])).not.toContain(KEY);
    expect(hidden(`ends with ...${body.slice(-4)}`, [KEY])).toContain('[removed');
  });

  it('removes a client secret, a webhook signature and a line that holds an event body', () => {
    const secret = `pi_3Abc_secret_${body}`;
    expect(redact(`got '${secret}'`)).toBe("got 'pi_3Abc_secret_[removed]'");
    const v1 = 'ab12'.repeat(16);
    expect(redact(`'stripe-signature': 't=1798790000,v1=${v1},v0=${v1}'`)).not.toContain('ab12');
    for (const line of [
      '{"id":"evt_1","object":"event","data":{"object":{}}}',
      "  object: 'event',",
    ])
      expect(redact(line)).toBe('[removed: event body]');
  });

  it('leaves ordinary lines as they are', () => {
    for (const line of ['✓ test/integration/payment.test.ts (3 tests)', 'status: canceled', ''])
      expect(redact(line, [KEY])).toBe(line);
  });
});

describe('runRedacted', () => {
  it('passes both streams through the redaction, also for a value split between two writes, and gives the exit code', async () => {
    const script = `
      const k = process.env.MADE_UP;
      process.stdout.write('one ' + k.slice(0, 9));
      setTimeout(() => {
        process.stdout.write(k.slice(9) + ' two\\nlast ' + k);
        process.stderr.write('error ****' + k.slice(-4) + '\\n');
        process.exitCode = 3;
      }, 50);`;
    const seen = { out: '', err: '' };
    const code = await runRedacted(
      process.execPath,
      ['-e', script],
      { env: { ...process.env, MADE_UP: KEY } },
      { secrets: [KEY], out: (t) => (seen.out += t), err: (t) => (seen.err += t) },
    );
    expect(code).toBe(3);
    expect(seen.out).toBe('one [removed] two\nlast [removed]');
    expect(seen.err).toBe('error [removed]\n');
  });

  it('answers 1 when the command cannot be started', async () => {
    expect(await runRedacted('/no/such/command', [], {}, { out: () => {}, err: () => {} })).toBe(1);
  });
});
