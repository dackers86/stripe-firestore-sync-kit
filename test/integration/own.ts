// The only way a test step changes, archives or deletes something at Stripe: the object must carry the key `kit_integration` with a tag of this
// run (a test clock: in its name). An object without it is left as it is. One that the test made through its own call, with proof, may be
// tagged first.
import { TAG_KEY, isOfRun, runId, runTag } from './support.js';

interface Tagged {
  readonly metadata?: Readonly<Record<string, string>> | null;
  readonly name?: string | null;
  readonly object?: string;
  readonly deleted?: unknown;
  readonly customer?: unknown;
}

interface Readable {
  retrieve(id: string): PromiseLike<unknown>;
}
interface Writable extends Readable {
  update(id: string, params: { metadata: Record<string, string> }): PromiseLike<unknown>;
}

/** True for an object that carries this run's tag under the tag key, or, for a test clock, as its name. */
export function carriesRun(value: unknown): boolean {
  const object = (value ?? {}) as Tagged;
  const tag =
    object.object === 'test_helpers.test_clock' ? object.name : object.metadata?.[TAG_KEY];
  return isOfRun(tag, runId());
}

const read = async (resource: Readable, id: string) => (await resource.retrieve(id)) as Tagged;

/** The id, when the object it names carries this run's tag; throws otherwise, so the change is not made. */
export async function owned(resource: Readable, id: string): Promise<string> {
  if (!carriesRun(await read(resource, id))) throw new Error(`refused ${id} without the run tag`);
  return id;
}

/**
 * For a step of the clean-up: runs `act` on an object that carries this run's tag, does nothing for one that is already deleted, and leaves any
 * other as it is, naming it in the output.
 */
export async function ifOwned(
  resource: Readable,
  id: string,
  act: (one: string) => PromiseLike<unknown>,
  say: (line: string) => void = (line) => {
    process.stdout.write(`${line}\n`);
  },
): Promise<void> {
  const object = await read(resource, id);
  if (object.deleted === true) return;
  if (!carriesRun(object)) {
    say(`left as it is, without the run tag: ${id}`);
    return;
  }
  await act(id);
}

/** Proof that this test made the object: it was made for the user id the test passed, which holds this run's mark. */
export const madeFor =
  (uid: string) =>
  (object: Tagged): boolean =>
    uid.includes(`kit-it-${runId()}`) && object.metadata?.['firebaseUid'] === uid;

/** Proof that this test made the object: it belongs to a customer that carries this run's tag, checked with `owned` first. */
export const belongsTo =
  (customer: string) =>
  (object: Tagged): boolean =>
    object.customer === customer;

/**
 * The id of an object the test made through its own call: when it has no tag yet and the proof holds, it gets this run's tag. An object with
 * another tag, or without proof, is refused and not changed.
 */
export async function claim(
  resource: Writable,
  id: string,
  proof: (object: Tagged) => boolean,
): Promise<string> {
  const object = await read(resource, id);
  if (carriesRun(object)) return id;
  if (object.metadata?.[TAG_KEY] !== undefined || !proof(object))
    throw new Error(`refused ${id} not shown to be made by this test`);
  await resource.update(id, { metadata: { [TAG_KEY]: runTag() } });
  return id;
}
