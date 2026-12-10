import type { SubscriptionDatabase } from '../../src/subscriptions/firestore-store.js';
import type {
  FirestoreDocumentRef,
  FirestoreTransaction,
} from '../../src/webhook/firestore-store.js';

export interface FakeFirestore extends SubscriptionDatabase {
  /** Every stored document as `collection/id` to its data. */
  readonly docs: Map<string, Record<string, unknown>>;
  /** Called after a transaction has read and before it commits: a test uses it to make a competing writer create the document. */
  beforeCommit?: ((paths: readonly string[]) => void) | undefined;
  /** When set, the next commit fails with this error. */
  failNextCommit?: Error | undefined;
  transactions: number;
}

/**
 * A small fake of the Firestore transaction behaviour the store relies on: transactions run one after another, `create` fails at
 * commit when the document already exists, and a failing function or commit leaves nothing written.
 */
export function createFakeFirestore(): FakeFirestore {
  const docs = new Map<string, Record<string, unknown>>();
  let queue: Promise<unknown> = Promise.resolve();
  const fake: FakeFirestore = {
    docs,
    transactions: 0,
    collection(path: string) {
      return {
        // Like Firestore, a query with only an equality filter answers in document id order, and a document cursor starts after that document.
        where: (field: string, _op: '==', value: string) => {
          const query = (after?: { readonly id: string }) => ({
            startAfter: (cursor: { readonly id: string }) => query(cursor),
            limit: (count: number) => ({
              get: () =>
                Promise.resolve({
                  docs: [...docs.entries()]
                    .filter(([key, data]) => key.startsWith(`${path}/`) && data[field] === value)
                    .map(([key, data]) => ({ id: key.slice(path.length + 1), data: () => data }))
                    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
                    .filter((doc) => after === undefined || doc.id > after.id)
                    .slice(0, count),
                }),
            }),
          });
          return query();
        },
        doc: (id: string): FirestoreDocumentRef =>
          ({ id, path: `${path}/${id}` }) as FirestoreDocumentRef,
      };
    },
    runTransaction<T>(update: (transaction: FirestoreTransaction) => Promise<T>): Promise<T> {
      const run = async (): Promise<T> => {
        fake.transactions += 1;
        const staged: [string, Record<string, unknown>][] = [];
        const overwrites: [string, Record<string, unknown>][] = [];
        const pathOf = (ref: FirestoreDocumentRef): string =>
          (ref as unknown as { path: string }).path;
        const transaction: FirestoreTransaction = {
          get: (ref) =>
            Promise.resolve({
              exists: docs.has(pathOf(ref)),
              data: () => docs.get(pathOf(ref)),
            }),
          create: (ref, data) => {
            staged.push([pathOf(ref), data]);
          },
          set: (ref, data) => {
            overwrites.push([pathOf(ref), data]);
          },
        };
        const result = await update(transaction);
        fake.beforeCommit?.(staged.map(([p]) => p));
        if (fake.failNextCommit !== undefined) {
          const error = fake.failNextCommit;
          fake.failNextCommit = undefined;
          throw error;
        }
        for (const [path] of staged) {
          if (docs.has(path))
            throw Object.assign(new Error('document already exists'), { code: 6 });
        }
        for (const [path, data] of [...staged, ...overwrites]) docs.set(path, data);
        return result;
      };
      const next = queue.then(run, run);
      queue = next.catch(() => undefined);
      return next;
    },
  };
  return fake;
}
