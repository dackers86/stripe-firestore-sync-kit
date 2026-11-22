/** One document, as the erasure function uses it. A `DocumentReference` of `firebase-admin` fits. */
export interface ErasureDocumentRef {
  delete(): Promise<unknown>;
  get(): Promise<{ readonly exists: boolean; data(): Record<string, unknown> | undefined }>;
}

export interface ErasureQuerySnapshot {
  readonly docs: readonly { readonly id: string; data(): Record<string, unknown> }[];
}

/**
 * The Firestore reads and deletes the erasure function makes: documents by id, and the documents of a collection whose field equals a value. The
 * `Firestore` of `firebase-admin` has this shape, so the package never imports `firebase-admin` itself.
 */
export interface ErasureDatabase {
  collection(path: string): {
    doc(id: string): ErasureDocumentRef;
    where(
      field: string,
      op: '==',
      value: string,
    ): { limit(count: number): { get(): Promise<ErasureQuerySnapshot> } };
  };
}

/**
 * The one Stripe call the optional customer deletion makes. The real client (see `createErasureStripeClient`) and the fakes in the tests both fit it.
 * A customer that Stripe no longer has counts as deleted.
 */
export interface ErasureStripeClient {
  readonly customers: {
    del(id: string): Promise<{ readonly id?: string; readonly deleted?: boolean }>;
  };
}
