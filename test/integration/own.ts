// The only way a test step changes, archives or deletes something at Stripe: the object must carry the key `kit_integration` with a tag of this
// run (a test clock: in its name). An object without it is left as it is. One that the test made through its own call, with proof, may be
// tagged first. The kit's own erasure and cancellation calls are not made through that check on each object: they get their customer from the
// store and the client below, which give them only customers a test of this run created.
import type Stripe from 'stripe';
import { createMemoryCustomerStore } from '../../src/checkout/memory-store.js';
import type { BillingStripeClient, ErasureStripeClient } from '../../src/erasure/types.js';
import { TAG_KEY, isOfRun, runId, runTag } from './support.js';

/** The ids shown to be this run's, kept so that a customer deleted since is still known. */
const verified = new Set<string>();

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
  verified.add(id);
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
  if (carriesRun(object)) {
    verified.add(id);
    return id;
  }
  if (object.metadata?.[TAG_KEY] !== undefined || !proof(object))
    throw new Error(`refused ${id} not shown to be made by this test`);
  await resource.update(id, { metadata: { [TAG_KEY]: runTag() } });
  verified.add(id);
  return id;
}

/**
 * The customer id, when a test of this run created that customer: it carries the run's tag, or the kit made it for a user id that holds the run's
 * mark. Any other id is refused.
 */
export async function ofThisRun(stripe: Stripe, id: string): Promise<string> {
  if (verified.has(id)) return id;
  const customer = await read(stripe.customers, id);
  const madeByKit = customer.metadata?.['firebaseUid']?.includes(`kit-it-${runId()}`) === true;
  const otherTag = customer.metadata?.[TAG_KEY] !== undefined && !carriesRun(customer);
  if (!carriesRun(customer) && (otherTag || !madeByKit))
    throw new Error(`refused ${id} not created by this run`);
  verified.add(id);
  return id;
}

/** The customer store a test gives the kit: a mapping can hold, and answers, only a customer this run created. */
export function runCustomerStore(stripe: () => Stripe) {
  const inner = createMemoryCustomerStore();
  return {
    async get(uid: string) {
      const id = await inner.get(uid);
      return id === undefined ? undefined : ofThisRun(stripe(), id);
    },
    async putIfAbsent(uid: string, customerId: string) {
      return inner.putIfAbsent(uid, await ofThisRun(stripe(), customerId));
    },
    remove: (uid: string) => inner.remove(uid),
  };
}

/**
 * The erasure client a test gives the kit: it lists and deletes only for a customer this run created, and cancels or expires only what such a
 * list gave.
 */
export function runErasureClient<Client extends ErasureStripeClient & BillingStripeClient>(
  stripe: () => Stripe,
  client: Client,
): Client {
  const listed = new Set<string>();
  const customer = (id: string) => ofThisRun(stripe(), id);
  const list =
    <Found extends readonly { readonly id: string }[]>(
      read: (input: { readonly customer: string }) => Promise<Found>,
    ) =>
    async (input: { readonly customer: string }): Promise<Found> => {
      await customer(input.customer);
      const found = await read(input);
      for (const one of found) listed.add(one.id);
      return found;
    };
  const only =
    <Answer>(act: (id: string) => Promise<Answer>) =>
    (id: string): Promise<Answer> =>
      listed.has(id)
        ? act(id)
        : Promise.reject(new Error(`refused ${id} not listed for a customer of this run`));
  const { sessions } = client.checkout;
  return {
    ...client,
    customers: {
      retrieve: async (id: string) => client.customers.retrieve(await customer(id)),
      del: async (id: string) => client.customers.del(await customer(id)),
    },
    checkout: {
      sessions: {
        list: list((input) => sessions.list(input)),
        expire: only((id) => sessions.expire(id)),
      },
    },
    subscriptionSchedules: {
      list: list((input) => client.subscriptionSchedules.list(input)),
      cancel: only((id) => client.subscriptionSchedules.cancel(id)),
    },
    subscriptions: {
      list: list((input) => client.subscriptions.list(input)),
      cancel: only((id) => client.subscriptions.cancel(id)),
    },
  };
}

interface MakesSessions {
  readonly checkout: {
    readonly sessions: { create(...args: never[]): Promise<unknown> };
  };
}

/**
 * The Checkout client a test gives the kit, which keeps the id of every session that one of its own create calls answered: the proof that the
 * test made it. The kit takes no metadata for a session, so the sessions it makes carry no tag.
 */
export function recordingSessions<Client extends MakesSessions>(
  client: Client,
): { client: Client; made: Set<string> } {
  const made = new Set<string>();
  const { sessions } = client.checkout;
  const create = async (...args: never[]) => {
    const answer = await sessions.create(...args);
    const id = (answer as { id?: unknown }).id;
    if (typeof id === 'string') made.add(id);
    return answer;
  };
  return {
    client: { ...client, checkout: { ...client.checkout, sessions: { ...sessions, create } } },
    made,
  };
}

/**
 * Expires the open sessions among exactly the recorded ones, each tagged first on its proof: its id was answered to this test's own call, and it
 * was made for the test's user id. Nothing is looked up in the account.
 */
export async function expireRecorded(
  stripe: Stripe,
  made: ReadonlySet<string>,
  uid: string,
): Promise<void> {
  for (const id of made) {
    const found = await stripe.checkout.sessions.retrieve(id);
    if (found.status !== 'open') continue;
    await stripe.checkout.sessions.expire(await claim(stripe.checkout.sessions, id, madeFor(uid)));
  }
}
