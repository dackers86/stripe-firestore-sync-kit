/** One fake database for every store the webhook uses: create fails on an existing document, set replaces unless merge is asked for. */
export function createFakeDb() {
  const docs = new Map<string, Record<string, unknown>>();
  interface Ref {
    readonly path: string;
    readonly id: string;
  }
  const query = (prefix: string, field?: string, value?: string) => ({
    limit: (count: number) => ({
      get: () =>
        Promise.resolve({
          docs: [...docs.entries()]
            .filter(([key, data]) => key.startsWith(prefix) && data[field ?? ''] === value)
            .slice(0, count)
            .map(([key, data]) => ({ id: key.slice(prefix.length), data: () => data })),
        }),
    }),
  });
  return {
    docs,
    collection: (name: string) => ({
      doc: (id: string): Ref => ({ id, path: `${name}/${id}` }),
      where: (field: string, _op: '==', value: string) => query(`${name}/`, field, value),
    }),
    runTransaction<T>(update: (transaction: never) => Promise<T>): Promise<T> {
      // Not queued: the event store runs the handlers inside its own transaction, and they open further ones.
      const run = async (): Promise<T> => {
        const writes: (() => void)[] = [];
        const transaction = {
          get: (ref: Ref) =>
            Promise.resolve({ exists: docs.has(ref.path), data: () => docs.get(ref.path) }),
          create: (ref: Ref, data: Record<string, unknown>) => {
            if (docs.has(ref.path)) {
              throw Object.assign(new Error('document already exists'), { code: 6 });
            }
            writes.push(() => docs.set(ref.path, { ...data }));
          },
          set: (ref: Ref, data: Record<string, unknown>, options?: { merge?: boolean }) => {
            writes.push(() =>
              docs.set(ref.path, options?.merge ? { ...docs.get(ref.path), ...data } : { ...data }),
            );
          },
          delete: (ref: Ref) => {
            writes.push(() => docs.delete(ref.path));
          },
        };
        const result = await update(transaction as never);
        for (const write of writes) write();
        return result;
      };
      return run();
    },
  };
}
