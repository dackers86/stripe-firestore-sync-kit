import type { DisplayDatabase } from '../../src/catalogue/display.js';
import type {
  PaymentDocumentRef,
  PaymentSnapshot,
  PaymentTransaction,
} from '../../src/payments/firestore-payment-store.js';

export interface FakePaymentDb extends DisplayDatabase {
  /** Every stored document as `collection/id` to its data. */
  readonly docs: Map<string, Record<string, unknown>>;
  transactions: number;
  /** The reads made outside a transaction, with `get` on a document reference. */
  reads: number;
  /** When set, the next commit fails with this error and nothing is written. */
  failNextCommit?: Error | undefined;
}

/** A small fake of a Firestore database: transactions run one after another, writes are staged until the function returns. */
export function createFakePaymentDb(): FakePaymentDb {
  const docs = new Map<string, Record<string, unknown>>();
  let queue: Promise<unknown> = Promise.resolve();
  const pathOf = (ref: PaymentDocumentRef): string => (ref as unknown as { path: string }).path;
  const fake: FakePaymentDb = {
    docs,
    transactions: 0,
    reads: 0,
    collection(path: string) {
      const rows = (field?: string, value?: unknown) =>
        [...docs.entries()]
          .filter(
            ([key, data]) =>
              key.startsWith(`${path}/`) && (field === undefined || data[field] === value),
          )
          .map(([key, data]) => ({ id: key.slice(path.length + 1), data: () => data }));
      return {
        doc: (id: string) =>
          ({
            id,
            path: `${path}/${id}`,
            get: () => {
              fake.reads += 1;
              const data = docs.get(`${path}/${id}`);
              return Promise.resolve({ exists: data !== undefined, data: () => data });
            },
          }) as PaymentDocumentRef,
        where: (field: string, _op: '==', value: string) => {
          const query = (found: ReturnType<typeof rows>) => ({
            where: (next: string, _nextOp: '==', equal: unknown) =>
              query(found.filter((row) => row.data()[next] === equal)),
            limit: (count: number) => ({
              get: () => Promise.resolve({ docs: found.slice(0, count) }),
            }),
          });
          return query(rows(field, value));
        },
        limit: (count: number) => ({
          get: () => Promise.resolve({ docs: rows().slice(0, count) }),
        }),
        /** Orders by document id, as `orderBy('__name__')` does in Firestore; `startAfter` skips the ids up to and including the given one. */
        orderBy: () => {
          const query = (after?: string) => ({
            startAfter: (id: string) => query(id),
            limit: (count: number) => ({
              get: () =>
                Promise.resolve({
                  docs: rows()
                    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
                    .filter((d) => after === undefined || d.id > after)
                    .slice(0, count),
                }),
            }),
          });
          return query();
        },
      };
    },
    runTransaction<T>(update: (transaction: PaymentTransaction) => Promise<T>): Promise<T> {
      const run = async (): Promise<T> => {
        fake.transactions += 1;
        const staged: [string, Record<string, unknown> | undefined, boolean][] = [];
        const transaction: PaymentTransaction = {
          get: (ref): Promise<PaymentSnapshot> => {
            const data = docs.get(pathOf(ref));
            return Promise.resolve({ exists: data !== undefined, data: () => data });
          },
          set: (ref, data, options) => {
            staged.push([pathOf(ref), data, options?.merge === true]);
          },
          delete: (ref) => {
            staged.push([pathOf(ref), undefined, false]);
          },
        };
        const result = await update(transaction);
        if (fake.failNextCommit !== undefined) {
          const error = fake.failNextCommit;
          fake.failNextCommit = undefined;
          throw error;
        }
        for (const [path, data, merge] of staged) {
          if (data === undefined) docs.delete(path);
          else docs.set(path, merge ? { ...docs.get(path), ...data } : { ...data });
        } // like Firestore: set replaces the document unless merge is asked for
        return result;
      };
      const next = queue.then(run, run);
      queue = next.catch(() => undefined);
      return next;
    },
  };
  return fake;
}
