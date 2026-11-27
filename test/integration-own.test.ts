import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { belongsTo, claim, ifOwned, madeFor, owned } from './integration/own.js';
import { RUN_ID_ENV, runId, runTag } from './integration/support.js';

process.env[RUN_ID_ENV] = 'abc123';

const OTHER = 'kit-it-ffffff000001';
/** A pretend resource: what it holds, and every change made to it. */
function resource(object: object) {
  const changes: unknown[] = [];
  return {
    changes,
    retrieve: () => Promise.resolve(object),
    update: (id: string, params: object) => Promise.resolve(void changes.push([id, params])),
  };
}
const NOT_OURS: object[] = [
  {},
  { metadata: {} },
  { metadata: { firebaseUid: `user_kit-it-${runId()}000002` } },
  { metadata: { note: `kit-it-${runId()}000002` } },
  { metadata: { kit_integration: OTHER } },
  { object: 'test_helpers.test_clock', name: OTHER },
];

describe('a test step changes only what carries this run’s tag', () => {
  it('gives the id of a tagged object or clock, and refuses every other', async () => {
    const tag = runTag();
    for (const mine of [
      { metadata: { kit_integration: tag } },
      { object: 'test_helpers.test_clock', name: tag },
    ])
      expect(await owned(resource(mine), 'cus_1')).toBe('cus_1');
    for (const other of NOT_OURS)
      await expect(owned(resource(other), 'cus_1'), JSON.stringify(other)).rejects.toThrow(
        'refused cus_1',
      );
  });

  it('leaves an untagged object alone in the clean-up and names it; a deleted one needs nothing', async () => {
    const said: string[] = [];
    let acted = 0;
    const act = () => Promise.resolve(void (acted += 1));
    for (const other of NOT_OURS)
      await ifOwned(resource(other), 'prod_1', act, (line) => said.push(line));
    await ifOwned(resource({ deleted: true }), 'cus_2', act, (line) => said.push(line));
    expect(acted).toBe(0);
    expect(said).toHaveLength(NOT_OURS.length);
    expect(said[0]).toContain('prod_1');
    await ifOwned(resource({ metadata: { kit_integration: runTag() } }), 'prod_3', act);
    expect(acted).toBe(1);
  });

  it('tags an object only with proof that this test made it', async () => {
    const uid = `user_kit-it-${runId()}000003`;
    const made = resource({ metadata: { firebaseUid: uid } });
    expect(await claim(made, 'cus_1', madeFor(uid))).toBe('cus_1');
    expect(made.changes).toHaveLength(1);
    const child = resource({ customer: 'cus_1' });
    await claim(child, 'in_1', belongsTo('cus_1'));
    expect(child.changes).toHaveLength(1);
    for (const [object, proof] of [
      [{ metadata: { firebaseUid: 'someone' } }, madeFor(uid)],
      [{ metadata: { firebaseUid: 'someone' } }, madeFor('someone')],
      [{ customer: 'cus_2' }, belongsTo('cus_1')],
      [{ metadata: { kit_integration: OTHER, firebaseUid: uid } }, madeFor(uid)],
    ] as const) {
      const target = resource(object);
      await expect(claim(target, 'x_1', proof)).rejects.toThrow('refused x_1');
      expect(target.changes).toEqual([]);
    }
  });

  it('is the only way an integration file changes anything at Stripe', () => {
    const folder = join(import.meta.dirname, 'integration');
    const changing =
      /stripe\s*\.\s*(?:[a-zA-Z]+\s*\.\s*)+(?:update|del|cancel|expire|confirm|pay|resume|voidInvoice|createTaxId|deleteTaxId|advance|detach)\(\s*(?!\s|await (?:owned|claim)\(|one\b)/g;
    const attaching =
      /paymentMethods\s*\.\s*attach\([^;]*?\{(?![^}]*customer: await (?:owned|claim)\()/g;
    const bare: string[] = [];
    for (const name of readdirSync(folder).filter((file) => file.endsWith('.ts'))) {
      const code = readFileSync(join(folder, name), 'utf8');
      for (const match of [...code.matchAll(changing), ...code.matchAll(attaching)])
        bare.push(`${name}:${String(code.slice(0, match.index).split('\n').length)}`);
    }
    expect(bare).toEqual([]);
  });
});
