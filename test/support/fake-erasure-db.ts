import type { ErasureDatabase } from '../../src/erasure/types.js';

export interface FakeErasureDb extends ErasureDatabase {
  /** Every stored document as `collection/id` to its data. */
  readonly docs: Map<string, Record<string, unknown>>;
  /** Every call that changed or read a collection, in order: `delete collection`, `query collection`. */
  readonly calls: string[];
  /** Make every delete in this collection reject with this error (until cleared). */
  readonly failDelete: Map<string, Error>;
  /** Make every query in this collection reject with this error (until cleared). */
  readonly failQuery: Map<string, Error>;
  put(path: string, data: Record<string, unknown>): void;
  count(collection: string): number;
}

/** A small fake of the Firestore reads and deletes the erasure function makes. It never touches a network. */
export function createFakeErasureDb(): FakeErasureDb {
  const docs = new Map<string, Record<string, unknown>>();
  const calls: string[] = [];
  const failDelete = new Map<string, Error>();
  const failQuery = new Map<string, Error>();
  const db: FakeErasureDb = {
    docs,
    calls,
    failDelete,
    failQuery,
    put: (path, data) => {
      docs.set(path, data);
    },
    count: (collection) => [...docs.keys()].filter((k) => k.startsWith(`${collection}/`)).length,
    collection(path: string) {
      return {
        doc: (id: string) => ({
          update: (data: Record<string, unknown>) => {
            calls.push(`update ${path}`);
            const current = docs.get(`${path}/${id}`);
            if (current === undefined) return Promise.reject(new Error('no document'));
            docs.set(`${path}/${id}`, { ...current, ...data });
            return Promise.resolve();
          },
          delete: () => {
            calls.push(`delete ${path}`);
            const failure = failDelete.get(path);
            if (failure !== undefined) return Promise.reject(failure);
            docs.delete(`${path}/${id}`);
            return Promise.resolve();
          },
          get: () =>
            Promise.resolve({
              exists: docs.has(`${path}/${id}`),
              data: () => docs.get(`${path}/${id}`),
            }),
        }),
        where: (field: string, op: '==' | 'array-contains', value: string) => ({
          limit: (count: number) => ({
            get: () => {
              calls.push(`query ${path}`);
              const failure = failQuery.get(path);
              if (failure !== undefined) return Promise.reject(failure);
              return Promise.resolve({
                docs: [...docs.entries()]
                  .filter(
                    ([key, data]) =>
                      key.startsWith(`${path}/`) &&
                      (op === 'array-contains'
                        ? Array.isArray(data[field]) && (data[field] as unknown[]).includes(value)
                        : data[field] === value),
                  )
                  .slice(0, count)
                  .map(([key, data]) => ({ id: key.slice(path.length + 1), data: () => data })),
              });
            },
          }),
        }),
      };
    },
  };
  return db;
}
